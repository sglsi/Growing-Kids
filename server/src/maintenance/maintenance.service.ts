import { Injectable, Logger } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import * as fs from 'fs'
import * as path from 'path'
import { getSupabaseClient } from '../storage/database/supabase-client'
import { UsersService } from '../users/users.service'
import { StorageService } from '../storage/storage.service'
import { BlobService } from '../storage/blob.service'

/** 软删残留清理的兜底宽限期（天）：宽限期外的行只删行不释放引用，理由见 0044 迁移头部 */
const SOFT_DELETE_GRACE_DAYS = Number(process.env.SOFT_DELETE_GRACE_DAYS ?? 7)
/** blob ref_count 归零后静止多久才回收（防止上传中途的短暂 0） */
const BLOB_GRACE_MS = 24 * 3600 * 1000

/**
 * 周级缓存/孤儿 GC 参数（与 answer-search.service.ts / ocr-cache.service.ts 的读取口径一致）。
 * ⚠️ 这些只影响缓存与派生数据，绝不改「匿名 30 天 / 正式长期存储」的用户留存口径。
 */
const posNum = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw ?? fallback)
  return Number.isFinite(n) && n > 0 ? n : fallback
}
const ANSWER_NEG_TTL_HOURS = posNum(process.env.ANSWER_CACHE_NEG_TTL_HOURS, 12)
/** 0 = 成功结果永久保留（默认），与 answer-search.service.ts 的 CACHE_PERSIST_DAYS 一致 */
const answerPosDaysRaw = Number(process.env.ANSWER_CACHE_TTL_DAYS ?? 0)
const ANSWER_POS_TTL_DAYS = Number.isFinite(answerPosDaysRaw) && answerPosDaysRaw >= 0 ? answerPosDaysRaw : 0
const OCR_CACHE_IDLE_DAYS = posNum(process.env.OCR_CACHE_GC_IDLE_DAYS, 180)

/**
 * P2-1：周 GC 心跳文件。
 * 只凭 cron 表达式「配了」不能证明它真的跑成功——进程重启、0040 未应用、
 * RPC 报错都会让清理静默跳过。这里把最后一次执行结果落到 logs/ 供 health-probe 判活。
 * 原子 rename，避免巡检读到写了一半的 JSON。
 */
const GC_HEARTBEAT_FILE = path.join(process.cwd(), 'logs', 'maintenance-heartbeat.json')

/**
 * 定时维护（复习本与项目设计.md §11.3 策略 5：临时/孤儿文件连带清理）
 *
 * 四类任务：
 *  1) cleanupExpiredAnonymous —— 过期匿名用户，走**引用计数释放**（不再直接删文件，
 *     避免误删与其他用户共享的 blob）；匿名 30 天，正式用户长期存储
 *  2) purgeSoftDeleted —— 历史软删残留的**物理删除**（D-156：应用层已改真删，
 *     这里每天 03:00 兜底清残留，且排在 03:30 备份之前，备份不含垃圾）
 *  3) collectOrphanBlobs —— 回收 ref_count=0 且已静止的 blob（真删对象存储 + 清登记）
 *  4) weeklyCacheAndDerivedGc —— 周级缓存/派生表孤儿 GC + ANALYZE（0040 迁移的 SQL 函数）
 *
 * ⚠️ 安全阀（2026-11-25 P2-5 调整）：默认 **真回收**（dry-run=false）。
 *    此前默认 true 导致清理只记日志不删文件，垃圾持续堆积（answer_cache 164MB）。
 *    需要临时只记账时显式设 `STORAGE_GC_DRY_RUN=true`；排障/演练必须显式打开，
 *    不允许再靠默认值「以为在清理、其实没删」。
 */
@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name)

  constructor(
    private readonly usersService: UsersService,
    private readonly storageService: StorageService,
    private readonly blobService: BlobService,
  ) {
    this.logger.log(
      `[maintenance] 文件回收模式：${this.dryRun ? 'dry-run（只记账不删，STORAGE_GC_DRY_RUN=true）' : 'LIVE（真回收）'}`,
    )
  }

  /** dry-run 开关：默认 false（真清理）；仅显式 STORAGE_GC_DRY_RUN=true 才只记账 */
  private get dryRun(): boolean {
    return String(process.env.STORAGE_GC_DRY_RUN ?? 'false').toLowerCase() === 'true'
  }

  /**
   * 每小时执行一次；匿名用户保留期为 30 天（ANONYMOUS_TTL_MS，见 users.types.ts），
   * 故每小时的清理足够及时。⚠️ 旧注释写「1 天」是错的，曾让人误判新号为何 401。
   *
   * 变更（存储优化）：原来「删用户 → 直接用 key 删文件」。在全局去重下这**会误删**
   * 其他用户还在用的共享 blob。现改为走 BlobService.release()：ref_count 归零的
   * blob 才进入待回收队列，由 collectOrphanBlobs 统一处理。
   */
  @Cron(CronExpression.EVERY_HOUR)
  async cleanupExpiredAnonymous(): Promise<void> {
    try {
      const expired = await this.usersService.listExpiredAnonymous()
      if (!expired.length) return

      const userIds = expired.map((u) => u.id)
      this.logger.log(`[maintenance] 发现 ${userIds.length} 个过期匿名用户，开始清理`)

      // 1) 收集这些用户引用的内容 hash（用于释放引用计数）
      const hashes = await this.collectFileHashes(userIds)
      // 1b) 兼容旧数据：file_hash 为空的条目（本功能上线前的老图）无法走引用计数，
      //     按 key 直接删除，否则历史匿名用户的文件会变成永久孤儿。
      const legacyKeys = await this.collectLegacyKeysWithoutHash(userIds)

      // 2) 删用户（级联删业务行）
      const removed = await this.usersService.removeByIds(userIds)
      this.logger.log(
        `[maintenance] 已删除匿名用户 ${removed} 个，关联内容 ${hashes.length} 个，遗留无 hash 文件 ${legacyKeys.length} 个`,
      )

      // 3) 释放引用（归零的 blob 交由孤儿回收任务真删）
      await this.releaseHashes(hashes, '匿名用户清理')

      // 3b) 旧数据按 key 删（无 hash ⇒ 无共享可能，安全）
      if (legacyKeys.length) {
        if (this.dryRun) {
          this.logger.log(`[maintenance][dry-run] 将删除 ${legacyKeys.length} 个遗留文件`)
        } else {
          for (const key of legacyKeys) {
            await this.storageService.deleteObject(key).catch((e) =>
              this.logger.error(`[maintenance] 删除遗留对象失败 ${key} ${e}`),
            )
          }
        }
      }
    } catch (e) {
      this.logger.error(`[maintenance] 清理任务异常 ${e}`)
    }
  }

  /**
   * 软删残留清理（D-156）：每天 03:00，**排在 03:30 数据库备份之前**。
   *
   * 背景：思傅 2026-11-26 定调「既然用户选择删除，那就从库里真正删除，
   * 或者在每天备份的时候统一进行清理，完成后再备份」。应用层六处 remove/removeMany
   * 已全部改为物理删除，本任务负责清历史遗留的 `deleted_at` 行，
   * 保证「备份里不含垃圾数据、恢复出来就是干净库」。
   *
   * 实现放在 SQL 函数里（0044 `gk_purge_soft_deleted`）而不是在这里拼 JS，原因：
   *   ① `db-backup.mjs` 走裸 pg、不依赖 dist，两边必须是同一套删除+释放逻辑；
   *   ② 释放引用与删行在同一事务内完成，杜绝「行删了引用没释放」（文件永泄漏）
   *      与「释放两次」（ref_count 虚低 ⇒ 别人的图被当孤儿删）两种中间态。
   *
   * ⚠️ 与旧实现的本质区别：旧的 `releaseSoftDeleted` 每天对 `deleted_at < now-7d`
   *    的行**重复**调用 releaseMany（没有已释放标记），同一行的引用会被一天减一次，
   *    与别人共享同一内容的 blob 会因此被误判归零并删文件。新实现删行即消失，
   *    天然只释放一次；宽限期外的行干脆不释放（它们早已被旧任务减到 0）。
   *
   * `STORAGE_GC_DRY_RUN=true` 时以 dry-run 调用：只返回待删清单，不动数据。
   */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgeSoftDeleted(): Promise<void> {
    try {
      const client = getSupabaseClient()
      const { data, error } = await client.rpc('gk_purge_soft_deleted', {
        p_grace_days: SOFT_DELETE_GRACE_DAYS,
        p_dry_run: this.dryRun,
      })
      if (error) {
        this.logger.warn(`[maintenance] 软删残留清理失败：${error.message}（0044 未应用？）`)
        return
      }
      if (this.dryRun) {
        this.logger.log(`[maintenance][dry-run] 软删残留待清理：${JSON.stringify(data ?? {})}`)
        return
      }
      const rows = ((data as { rowsDeleted?: Record<string, number> })?.rowsDeleted || {}) as Record<string, number>
      const total = Object.values(rows).reduce((s, n) => s + (Number(n) || 0), 0)
      if (!total) {
        this.logger.log('[maintenance] 软删残留清理：无残留（应用层已物理删除）')
        return
      }
      this.logger.log(
        `[maintenance] 软删残留清理：共删 ${total} 行 ${JSON.stringify(rows)}` +
          `，释放引用 ${(data as { hashesReleased?: number })?.hashesReleased ?? 0} 个`,
      )
    } catch (e) {
      this.logger.error(`[maintenance] 软删残留清理异常 ${e}`)
    }
  }

  /**
   * 孤儿 blob 回收：ref_count=0 且静止超过宽限期 ⇒ 真删对象存储 + 清登记行。
   * 这是唯一真正删文件的地方，也是 dry-run 的主要保护对象。
   */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async collectOrphanBlobs(): Promise<void> {
    try {
      const candidates = await this.blobService.listCollectable(BLOB_GRACE_MS, 200)
      if (!candidates.length) return

      const totalBytes = candidates.reduce((s, c) => s + (c.size_bytes || 0), 0)
      this.logger.log(
        `[maintenance] 待回收 blob ${candidates.length} 个，约 ${(totalBytes / 1048576).toFixed(2)} MB` +
          (this.dryRun ? '（dry-run，仅记账不删除）' : ''),
      )

      if (this.dryRun) {
        for (const c of candidates.slice(0, 20)) {
          this.logger.log(`[maintenance][dry-run] 将回收 ${c.content_hash.slice(0, 12)}… key=${c.storage_key}`)
        }
        return
      }

      let deleted = 0
      for (const c of candidates) {
        // 删对象存储的**所有派生档**（original/display/thumb）
        const keys = new Set<string>([c.storage_key, ...Object.values((c.variants || {}) as Record<string, string>)])
        let allOk = true
        for (const k of keys) {
          if (!k) continue
          const ok = await this.storageService.deleteObject(k).catch(() => false)
          if (!ok) allOk = false
        }
        // 只有文件删成功（或本就不存在）才清登记行，避免「行没了文件还在」
        if (allOk) {
          await this.blobService.removeRecord(c.content_hash)
          deleted += 1
        } else {
          this.logger.warn(`[maintenance] 文件删除未全部成功，保留登记行待下轮重试：${c.content_hash}`)
        }
      }
      this.logger.log(`[maintenance] 已回收 blob ${deleted}/${candidates.length} 个`)
    } catch (e) {
      this.logger.error(`[maintenance] 孤儿回收异常 ${e}`)
    }
  }

  /** 原子写周 GC 心跳；写失败只记日志，绝不影响清理主流程 */
  private writeGcHeartbeat(payload: Record<string, unknown>): void {
    try {
      fs.mkdirSync(path.dirname(GC_HEARTBEAT_FILE), { recursive: true })
      const tmp = `${GC_HEARTBEAT_FILE}.tmp`
      fs.writeFileSync(
        tmp,
        `${JSON.stringify({ job: 'weekly-cache-derived-gc', at: new Date().toISOString(), ...payload }, null, 2)}\n`,
      )
      fs.renameSync(tmp, GC_HEARTBEAT_FILE)
    } catch (e) {
      this.logger.error(`[maintenance][weekly-gc] 写心跳文件失败：${e}`)
    }
  }

  /**
   * 周级缓存 / 派生表孤儿 GC（周日 06:00，排在 03:30 备份、04:30 演练、04:00 blob 回收之后）。
   *
   * 0040 迁移提供四个 SQL 函数，全部在数据库侧一次执行完，避免把 65 万行派生表拉到 Node：
   *   · gk_gc_answer_cache —— 只清 source='none' 的过期失败缓存；成功缓存默认永久保留；
   *   · gk_gc_ocr_cache    —— 回收长期未命中的共享 OCR 冷行（不按 user_id 删）；
   *   · gk_gc_orphan_derived —— 按 source_type 反查两张源表，清三张派生表孤儿；
   *   · gk_weekly_analyze  —— 删除后刷新大表统计信息。
   *
   * 🔴 不碰用户留存：匿名 30 天由 cleanupExpiredAnonymous 按 users.expire_at 处理，
   *    正式用户长期存储；这里删的全是「可重建的缓存/派生行」，误删最多多算一次。
   *    函数不存在（0040 未应用）时只告警跳过，不影响其它定时任务。
   */
  @Cron('0 6 * * 0', { name: 'weekly-cache-derived-gc' })
  async weeklyCacheAndDerivedGc(): Promise<void> {
    const client = getSupabaseClient()
    const failed: string[] = []
    const call = async <T>(fn: string, args: Record<string, unknown>): Promise<T | null> => {
      const { data, error } = await client.rpc(fn, args)
      if (error) {
        failed.push(fn)
        this.logger.warn(`[maintenance][weekly-gc] ${fn} 调用失败：${error.message}（0040 迁移未应用？）`)
        return null
      }
      return (data ?? null) as T | null
    }
    try {
      const [answerDeleted, ocrDeleted, orphan] = await Promise.all([
        call<number>('gk_gc_answer_cache', {
          p_neg_hours: ANSWER_NEG_TTL_HOURS,
          p_pos_days: ANSWER_POS_TTL_DAYS,
        }),
        call<number>('gk_gc_ocr_cache', { p_idle_days: OCR_CACHE_IDLE_DAYS }),
        call<Record<string, number>>('gk_gc_orphan_derived', {}),
      ])
      this.logger.log(
        `[maintenance][weekly-gc] answer_cache=${answerDeleted ?? 'skip'} ` +
          `ocr_results=${ocrDeleted ?? 'skip'} orphan=${orphan ? JSON.stringify(orphan) : 'skip'}`,
      )
      // ANALYZE 必须在删除之后，否则统计信息仍反映清理前的分布
      await call<void>('gk_weekly_analyze', {})
      this.writeGcHeartbeat({
        ok: failed.length === 0,
        failed,
        answerCacheDeleted: answerDeleted ?? null,
        ocrResultsDeleted: ocrDeleted ?? null,
        orphan: orphan ?? null,
      })
    } catch (e) {
      this.logger.error(`[maintenance][weekly-gc] 异常 ${e}`)
      this.writeGcHeartbeat({ ok: false, failed, error: String((e as Error)?.message ?? e) })
    }
  }

  /** 批量释放引用（内部吞异常，不阻塞主流程） */
  private async releaseHashes(hashes: string[], tag: string): Promise<void> {
    // P2：一次批量 CAS 替代逐条 find+update；releaseMany 内部在 RPC 不可用时自动回退
    const released = await this.blobService.releaseMany(hashes).catch((e) => {
      this.logger.warn(`[maintenance][${tag}] 批量释放引用失败：${e}`)
      return {} as Record<string, { shouldDelete: boolean; remaining: number }>
    })
    for (const h of hashes) {
      const r = released[h]
      if (!r) {
        this.logger.warn(`[maintenance][${tag}] 释放引用未生效 ${h.slice(0, 12)}…（保守保留文件）`)
      } else if (r.shouldDelete) {
        this.logger.log(`[maintenance][${tag}] ${h.slice(0, 12)}… 引用归零，进入待回收队列`)
      } else {
        this.logger.debug(`[maintenance][${tag}] ${h.slice(0, 12)}… 仍有 ${r.remaining} 处引用，保留文件`)
      }
    }
  }

  /** 收集这些用户引用的内容 hash（原为收集 file_key，去重后需按 hash 释放） */
  private async collectFileHashes(userIds: string[]): Promise<string[]> {
    const client = getSupabaseClient()

    const [timeline, library, docs] = await Promise.all([
      client.from('timeline_items').select('file_hash').in('user_id', userIds),
      client.from('library_docs').select('file_hash').in('user_id', userIds),
      client.from('documents').select('file_hash').in('user_id', userIds),
    ])

    const hashes: string[] = []
    for (const row of (timeline.data || []) as { file_hash: string | null }[]) {
      if (row.file_hash) hashes.push(row.file_hash)
    }
    for (const row of (library.data || []) as { file_hash: string | null }[]) {
      if (row.file_hash) hashes.push(row.file_hash)
    }
    for (const row of (docs.data || []) as { file_hash: string | null }[]) {
      if (row.file_hash) hashes.push(row.file_hash)
    }
    return Array.from(new Set(hashes))
  }

  /**
   * 注销账号 / 删除本人全部数据（OPS-18 `R-合规-03` 第 3 点：数据保留期与「注销即删」）。
   *
   * 为什么单独写一套而不是复用 `cleanupExpiredAnonymous`：匿名清理是**批量、按时间**，
   * 注销是**单个、用户主动、且必须给回执**（用户要知道「删了什么、留了什么」）。
   *
   * ⚠️ 两条非重复约束（这是本方法最容易写错的地方）：
   *  1) **文件层**：只 `blobService.release()` 减引用，绝不按 key 直接删。
   *     同一份内容可能被别的用户引用（内容寻址去重），直接删会把别人的题图删掉。
   *     引用归零的 blob 交给 `collectOrphanBlobs` 统一回收。
   *  2) **识别缓存层 `ocr_results` 一律不动**：表里没有 user_id、键是
   *     sha256(内容|类型|模式|引擎版本)，跨用户共享。用户在别的设备/别的账号
   *     传过同一张图，删他的行就等于把那份**别人也在用**的识别结果打掉。
   *     它只能按「引擎版本升级」或「容量治理」回收，不参与账号删除。
   *
   * 级联说明：subjects / timeline_items / library_docs / documents / memories /
   * memory_media / answer_cache 都有 `on delete cascade`，删 users 行即连带删除；
   * `chat_messages`（user_id 可空、无外键）与 `user_quota`（text 主键、无外键）
   * 必须显式删。
   */
  async purgeUserData(
    userId: string,
    opts: { dryRun?: boolean } = {},
  ): Promise<{
    userId: string
    dryRun: boolean
    blobsTotal: number
    blobsReleased: number
    blobsKeptForOtherUsers: number
    legacyObjectsDeleted: number
    rowsDeleted: Record<string, number>
    ocrResultsKept: number
    note: string
  }> {
    const client = getSupabaseClient()
    const dry = !!(opts.dryRun || this.dryRun)
    const rowsDeleted: Record<string, number> = {}

    // 1) 先收集引用（必须在删行之前——删完就查不到 hash 了）
    //
    // ⚠️ 并行化（2026-10-27 分模块验证发现的 P2 性能问题）：
    //   这两步各自内部已并行，但彼此之间原本是**串行**的，加上后面 3 次 count，
    //   整条链路要串 5 轮跨境 DB 往返。早期境外库单程 ~1.5~5s ⇒ 空账号实测
    //   26s，真实账号（有题目/图片/记忆）只会更久，逼近小程序端 60s 超时。
    //   它们之间没有数据依赖，合并成一轮。
    const [hashes, legacyKeys] = await Promise.all([
      this.collectFileHashes([userId]),
      this.collectLegacyKeysWithoutHash([userId]),
    ])

    // 6) ocr_results 的留存数量（只读统计，绝不删）
    //    它不依赖任何前序结果，提前发出、最后回收，又省一轮往返
    const ocrKeptPromise = Promise.resolve(
      client.from('ocr_results').select('cache_key', { count: 'exact', head: true }),
    )
      .then((r) => r.count || 0)
      .catch(() => 0)

    // 2) 显式删无级联的表（有级联的交给删 users 行）
    //    同上：两张表互不依赖，并行发出，省一轮往返
    await Promise.all(
      (['chat_messages', 'user_quota'] as const).map(async (table) => {
      if (dry) {
        const { count } = await client
          .from(table)
          .select('user_id', { count: 'exact', head: true })
          .eq('user_id', userId)
        rowsDeleted[table] = count || 0
        return
      }
      const { data, error } = await client.from(table).delete().eq('user_id', userId).select('user_id')
      if (error) {
        this.logger.error(`[purge] 删除 ${table} 失败: ${error.message}`)
        return
      }
      rowsDeleted[table] = (data || []).length
      }),
    )

    // 3) 删 users 行（级联清业务表）
    if (!dry) {
      const removed = await this.usersService.removeByIds([userId])
      rowsDeleted.users = removed
    } else {
      rowsDeleted.users = 1
    }

    // 4) 释放 blob 引用（归零的进待回收队列，不在这里删文件）
    let released = 0
    let kept = 0
    if (!dry && hashes.length) {
      // P2：批量 CAS 减引用；未返回的 hash 按「未释放」保守处理（不删文件）
      const results = await this.blobService.releaseMany(hashes).catch((e) => {
        this.logger.warn(`[purge] 批量释放引用失败：${e}`)
        return {} as Record<string, { shouldDelete: boolean; remaining: number }>
      })
      for (const h of hashes) {
        const r = results[h]
        if (r?.shouldDelete) released++
        else if ((r?.remaining || 0) > 0) kept++
        else this.logger.warn(`[purge] 释放引用未生效 ${h.slice(0, 12)}…（保守保留文件）`)
      }
    }

    // 5) 旧数据（无 hash）按 key 删——没有共享可能，安全
    let legacyDeleted = 0
    if (!dry) {
      for (const key of legacyKeys) {
        try {
          await this.storageService.deleteObject(key)
          legacyDeleted++
        } catch (e) {
          this.logger.warn(`[purge] 删除遗留对象失败 ${key}: ${e}`)
        }
      }
    }

    // 6) ocr_results 的留存数量（只读统计，绝不删）—— 已在开头并行发起，这里回收
    const ocrKept = await ocrKeptPromise

    const note =
      '账号与本人业务数据已删除；共享文件按引用计数处理（其他用户仍在引用则保留），' +
      '识别结果缓存 ocr_results 为跨用户共享的内容寻址缓存，不随账号删除。'
    this.logger.log(
      `[purge] userId=${userId} dryRun=${dry} blobs=${hashes.length}(释放${released}/他人在用${kept}) ` +
        `legacy=${legacyDeleted}/${legacyKeys.length} rows=${JSON.stringify(rowsDeleted)}`,
    )
    return {
      userId,
      dryRun: dry,
      blobsTotal: hashes.length,
      blobsReleased: released,
      blobsKeptForOtherUsers: kept,
      legacyObjectsDeleted: legacyDeleted,
      rowsDeleted,
      ocrResultsKept: ocrKept,
      note,
    }
  }

  /** 收集「file_hash 为空」的旧数据对象 key —— 这些无法走引用计数，按 key 直接删 */
  private async collectLegacyKeysWithoutHash(userIds: string[]): Promise<string[]> {
    const client = getSupabaseClient()
    const keys: string[] = []
    const [timeline, library, docs] = await Promise.all([
      client.from('timeline_items').select('file_key, thumb_key').in('user_id', userIds).is('file_hash', null),
      client.from('library_docs').select('file_key, thumb_key').in('user_id', userIds).is('file_hash', null),
      client.from('documents').select('file_key').in('user_id', userIds).is('file_hash', null),
    ])
    for (const row of (timeline.data || []) as { file_key: string; thumb_key: string | null }[]) {
      if (row.file_key) keys.push(row.file_key)
      if (row.thumb_key) keys.push(row.thumb_key)
    }
    for (const row of (library.data || []) as { file_key: string; thumb_key: string | null }[]) {
      if (row.file_key) keys.push(row.file_key)
      if (row.thumb_key) keys.push(row.thumb_key)
    }
    for (const row of (docs.data || []) as { file_key: string }[]) {
      if (row.file_key) keys.push(row.file_key)
    }
    return Array.from(new Set(keys))
  }
}
