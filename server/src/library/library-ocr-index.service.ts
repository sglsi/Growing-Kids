/**
 * D-133 / P-046 Q5①：自有资料「低峰、并发 1、独立侧车」OCR 补索引worker。
 *
 * 边界（思傅 2026-11-22 拍板）：
 *   · 只处理 library_docs 中本用户自己的图片 / 无文字层扫描 PDF；netdisk_files 一行不碰；
 *   · 机器识别文本写 ocr_text，**只进资料库检索、前端不展示、不进判定层**；
 *   · 用户校对接受后由 markOcrReviewed 覆盖为 reviewed 文本，本 worker 不再覆盖；
 *   · 独立侧车（默认 :9302），夜间窗口、每小时页数上限、单次 60s、失败 2 次即停。
 *
 * 任务落 `library_ocr_jobs`，进程重启不丢；默认关闭（迁移 0039 + 侧车就位后开 env）。
 */
import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common'
import { randomUUID } from 'crypto'
import { exec } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import sharp from 'sharp'
import { getSupabaseClient } from '../storage/database/supabase-client'
import { StorageService } from '../storage/storage.service'
import { extractDocContent } from '../ocr/pdf-tool'

const JOBS = 'library_ocr_jobs'
const DOCS = 'library_docs'
const ENABLED = process.env.LIBRARY_OCR_INDEX_ENABLED === '1'
const SIDECAR = process.env.LIBRARY_OCR_SIDECAR_URL || 'http://127.0.0.1:9302'
const TIMEOUT_MS = Number(process.env.LIBRARY_OCR_TIMEOUT_MS ?? 60_000)
const EDGE = Number(process.env.IMG_OCR_VERIFY_EDGE ?? 1280)
const HOUR_BUDGET = Number(process.env.LIBRARY_OCR_PAGES_PER_HOUR ?? 100)
const MAX_PAGES = Number(process.env.LIBRARY_OCR_MAX_PAGES ?? 20)
const WINDOW_START = Number(process.env.LIBRARY_OCR_WINDOW_START ?? 22)
const WINDOW_END = Number(process.env.LIBRARY_OCR_WINDOW_END ?? 6)
const TICK_MS = Number(process.env.LIBRARY_OCR_TICK_MS ?? 60_000)
/** 独立侧车单元名（生产 gk-libocr.service）；为空表示外部常驻侧车，本 worker 不启停 */
const SIDECAR_UNIT = process.env.LIBRARY_OCR_UNIT || ''
const START_TIMEOUT_MS = Number(process.env.LIBRARY_OCR_START_TIMEOUT_MS ?? 120_000)
const SIDECAR_IDLE_MS = Number(process.env.LIBRARY_OCR_SIDECAR_IDLE_MS ?? 10 * 60 * 1000)
/**
 * gk-api 带 PrivateTmp=yes ⇒ /tmp 与侧车单元不共享。临时图必须落在两边都看得到的目录，
 * 否则侧车按 image_path 找不到文件，所有任务都会「失败两次即停」。
 */
const TMP_DIR = process.env.LIBRARY_OCR_TMP_DIR || path.join(process.cwd(), '.tmp-libocr')
const MAX_ATTEMPTS = 2

interface JobRow {
  id: string
  user_id: string
  library_doc_id: string
  attempts: number
}

@Injectable()
export class LibraryOcrIndexService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LibraryOcrIndexService.name)
  private timer?: ReturnType<typeof setInterval>
  private processing = false
  private budgetHour = -1
  private budgetPages = 0
  private sidecarOwned = false
  /**
   * 最后一次使用侧车的时间。**初值给 `Date.now()`**（P-074 R6b）：进程刚起来时不该
   * 立刻把继承来的侧车停掉——窗口内很可能马上就有任务，停掉再起要多付 ~17s 冷启。
   * 给满一个 `SIDECAR_IDLE_MS` 宽限，之后仍没人用才回收。
   */
  private lastSidecarUseAt = Date.now()

  constructor(private readonly storage: StorageService) {}

  onModuleInit(): void {
    if (!ENABLED) {
      this.logger.log('[lib-ocr] 关闭（LIBRARY_OCR_INDEX_ENABLED≠1）')
      return
    }
    this.timer = setInterval(() => void this.tick(), TICK_MS)
    this.timer.unref?.()
    // 启动后先等一个 tick，避免开机高峰和 gk-api 抢资源
    this.logger.log(`[lib-ocr] 低峰补索引已启用：${SIDECAR}，窗口 ${WINDOW_START}:00–${WINDOW_END}:00，${HOUR_BUDGET} 页/小时`)
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer)
  }

  private inWindow(): boolean {
    const h = new Date().getHours()
    return WINDOW_START > WINDOW_END
      ? h >= WINDOW_START || h < WINDOW_END
      : h >= WINDOW_START && h < WINDOW_END
  }

  /** 以「整份资料」为单位守预算：单份最多 MAX_PAGES，超一点也比把一份扫描件切两半强。 */
  private budgetFull(): boolean {
    const h = new Date().getHours()
    if (h !== this.budgetHour) { this.budgetHour = h; this.budgetPages = 0 }
    return this.budgetPages >= HOUR_BUDGET
  }

  /** 单步：认领一条任务 → 跑完/失败即返回；并发永远为 1。 */
  private async tick(): Promise<void> {
    if (this.processing) return
    this.processing = true
    try {
      // 空闲回收优先级最高：没有任务也要检查，否则侧车会一直占着 1.6G
      await this.releaseIdleSidecar()
      if (!this.inWindow()) return
      const job = await this.claim()
      if (!job) return
      if (!(await this.ensureSidecar())) {
        await this.setJob(job.id, 'pending', 0, '独立侧车未就绪')
        return
      }
      this.lastSidecarUseAt = Date.now()
      await this.runJob(job)
    } catch (e) {
      this.logger.warn(`[lib-ocr] tick 异常：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      this.processing = false
    }
  }

  /** 只启停命名的独立单元（polkit 放行 gk 用户）；不复用 :9301，避免挤占生产主 OCR。 */
  private async unitAction(action: 'start' | 'stop'): Promise<boolean> {
    if (!SIDECAR_UNIT) return false
    return new Promise((resolve) => {
      exec(`systemctl ${action} ${SIDECAR_UNIT}`, { timeout: 60_000, windowsHide: true }, (err) => {
        if (err) this.logger.warn(`[lib-ocr] systemctl ${action} ${SIDECAR_UNIT} 失败：${err.message}`)
        resolve(!err)
      })
    })
  }

  private async sidecarHealthy(): Promise<boolean> {
    const ac = new AbortController()
    const t = setTimeout(() => ac.abort(), 3000)
    try {
      const r = await fetch(`${SIDECAR}/healthz`, { signal: ac.signal })
      return r.ok
    } catch { return false } finally { clearTimeout(t) }
  }

  private async ensureSidecar(): Promise<boolean> {
    if (await this.sidecarHealthy()) return true
    if (!SIDECAR_UNIT) return false
    if (!(await this.unitAction('start'))) return false
    const deadline = Date.now() + START_TIMEOUT_MS
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3000))
      if (await this.sidecarHealthy()) {
        this.sidecarOwned = true
        this.logger.log(`[lib-ocr] 独立侧车已就绪：${SIDECAR}`)
        return true
      }
    }
    this.logger.warn('[lib-ocr] 独立侧车启动超时')
    return false
  }

  /**
   * 空闲回收。🔴 P-074 R6b：**不能只看 `sidecarOwned`**。
   *
   * 旧实现第一行 `if (!this.sidecarOwned) return`，而 `sidecarOwned` 只在「本进程亲手
   * start 过」时才置 true；`ensureSidecar()` 发现侧车**已经健康**时是直接 `return true`、
   * 不改 owned ⇒ 进程一旦重启，继承来的那个侧车就再也进不了回收分支。
   * 生产后果（2026-11-29 排查）：11/22 22:00 启动的 gk-libocr 连续 **7 天没停过**，
   * 模型 1.6GB 全被换出到 swap（占全机已用 swap 的 60%），把 gk-ppsv3 的换出头寸挤没，
   * 而它的窗口只是 22:00–06:00。
   *
   * 现在：只要配了单元名，就按「有人用就留、空闲超时就停」处理，**谁启动的不重要**；
   * 端口不通说明本来就停了，顺手把 owned 复位。
   */
  private async releaseIdleSidecar(): Promise<void> {
    if (!SIDECAR_UNIT) return
    if (!(await this.sidecarHealthy())) {
      this.sidecarOwned = false
      return
    }
    if (Date.now() - this.lastSidecarUseAt < SIDECAR_IDLE_MS) return
    const ok = await this.unitAction('stop')
    if (ok) {
      this.sidecarOwned = false
      this.logger.log('[lib-ocr] 空闲回收：独立侧车已停止')
    }
  }

  private async setJob(id: string, status: 'pending' | 'done' | 'failed', pages: number, error?: string): Promise<void> {
    // check-isolation-ignore: 全局 OCR 任务队列按主键回写状态，不读用户内容；归属在领取时落到 job.user_id
    await getSupabaseClient().from(JOBS).update({
      status, pages, error: error ?? null, updated_at: new Date().toISOString(),
    }).eq('id', id)
  }

  private async claim(): Promise<JobRow | null> {
    const client = getSupabaseClient()
    // check-isolation-ignore: 全局运维领取，只改 status/updated_at，不读取任何用户内容；
    // 真正处理时再按 job.user_id 校验归属。
    const { data, error } = await client
      .from(JOBS)
      .update({ status: 'running', updated_at: new Date().toISOString() })
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(1)
      .select('id,user_id,library_doc_id,attempts')
    if (error) { this.logger.warn(`[lib-ocr] 领取任务失败：${error.message}`); return null }
    return (data?.[0] as JobRow) || null
  }

  private async runJob(job: JobRow): Promise<void> {
    const client = getSupabaseClient()
    const finish = async (status: 'done' | 'failed' | 'pending', pages: number, error?: string) => {
      // check-isolation-ignore: 与 setJob 同一条链——按主键回写自己的任务状态
      await client.from(JOBS).update({
        status,
        pages,
        attempts: status === 'pending' ? (job.attempts || 0) + 1 : job.attempts || 0,
        error: error ?? null,
        updated_at: new Date().toISOString(),
      }).eq('id', job.id)
      /**
       * D-172：彻底失败要把 doc 的 ocr_status 标成 failed。
       *
       * 原来只改 job 表，doc 永远停在 `pending`——前端看到的是「还没处理」，
       * 实际是「已经放弃了」，用户一直等一个不会来的索引。
       * 用户校对过的（reviewed）不能盖：那是可信层。
       */
      if (status === 'failed') {
        await client.from(DOCS).update({ ocr_status: 'failed' })
          .eq('id', job.library_doc_id)
          .eq('user_id', job.user_id)
          .or('ocr_source.is.null,ocr_source.neq.reviewed')
      }
    }

    const { data: doc, error: docErr } = await client
      .from(DOCS)
      .select('id,user_id,file_key,mime_type,name,text_status,ocr_source')
      .eq('id', job.library_doc_id)
      .eq('user_id', job.user_id) // 🔴 无 RLS：必须按归属过滤
      .is('deleted_at', null)
      .maybeSingle()
    if (docErr) { await finish('failed', 0, docErr.message); return }
    if (!doc) { await finish('done', 0); return }

    // 已被用户校对 / 已有文字层 PDF / 非图片非 PDF ⇒ 不跑，避免覆盖或白跑
    if (doc.ocr_source === 'reviewed' || doc.text_status === 'ok') { await finish('done', 0); return }
    const mime = String(doc.mime_type || '').toLowerCase()
    const isImage = mime.startsWith('image/')
    const isPdf = mime.includes('pdf') || /\.pdf$/i.test(doc.name || '')
    if (!isImage && !isPdf) { await finish('done', 0); return }
    // 本小时页数用完 ⇒ 把已认领任务放回 pending，下个窗口再跑（不能留在 running）。
    if (this.budgetFull()) { await finish('pending', 0); return }

    const buf = await this.storage.readObject(doc.file_key)
    if (!buf?.length) { await finish((job.attempts || 0) + 1 >= MAX_ATTEMPTS ? 'failed' : 'pending', 0, '文件读取为空'); return }

    const images: Buffer[] = []
    try {
      if (isImage) {
        images.push(buf)
      } else {
        const out = await extractDocContent({
          kind: 'pdf', content: buf, textOnly: false, maxPages: MAX_PAGES, timeoutMs: 120_000,
        })
        if (!out.ok || !out.data) throw new Error(`PDF 渲染失败：${out.reason || 'unknown'}`)
        for (const p of out.data.pages) {
          if (p.image_base64) images.push(Buffer.from(p.image_base64, 'base64'))
        }
      }
      if (!images.length) { await finish('done', 0); return }

      const parts: string[] = []
      for (const raw of images.slice(0, MAX_PAGES)) {
        const norm = await sharp(raw)
          .resize({ width: EDGE, height: EDGE, fit: 'inside', kernel: 'lanczos3' })
          .png().toBuffer()
        fs.mkdirSync(TMP_DIR, { recursive: true })
        const tmp = path.join(TMP_DIR, `gk-libocr-${randomUUID()}.png`)
        fs.writeFileSync(tmp, norm)
        try {
          const text = await this.recognize(tmp)
          if (text) parts.push(text)
        } finally {
          try { fs.unlinkSync(tmp) } catch { /* 临时文件清不掉不影响主流程 */ }
        }
      }
      if (!parts.length) throw new Error('未识别到任何文字')

      // 🔴 machine 只写隐藏检索层；前端不展示。若用户中途校对，ocr_source='reviewed' 不能再被覆盖。
      const { error: updErr } = await client.from(DOCS).update({
        ocr_text: parts.join('\n').slice(0, 200_000).replace(/\0/g, ''),
        ocr_status: 'indexed',
        ocr_source: 'machine',
        ocr_updated_at: new Date().toISOString(),
      })
        // ⚠️ 不能只写 neq('ocr_source','reviewed')：存量行该列是 NULL，SQL 的 NULL<>'reviewed' 不成立，
        //    会静默更新 0 行却记 done。必须显式放行 NULL。
        .eq('id', doc.id).eq('user_id', job.user_id)
        .or('ocr_source.is.null,ocr_source.neq.reviewed')
      if (updErr) throw new Error(updErr.message)
      await finish('done', parts.length)
      this.budgetPages += parts.length
      this.logger.log(`[lib-ocr] 完成 ${doc.name}（${parts.length} 页）`)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const attempts = (job.attempts || 0) + 1
      await finish(attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', 0, msg)
      this.logger.warn(`[lib-ocr] ${doc.name} 失败（${attempts}/${MAX_ATTEMPTS}）：${msg}`)
    }
  }

  /** 独立侧车 :9302；/healthz 200 不代表能推理，直接打 /ppsv3，失败就交给重试。 */
  private async recognize(imagePath: string): Promise<string> {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), TIMEOUT_MS)
    try {
      const res = await fetch(`${SIDECAR}/ppsv3`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ image_path: imagePath, return_image: false }),
        signal: ac.signal,
      })
      if (!res.ok) throw new Error(`侧车 HTTP ${res.status}`)
      const j = await res.json() as { text_regions?: { text?: string }[] }
      return (j.text_regions || []).map((r) => String(r.text || '').trim()).filter(Boolean).join('\n')
    } finally {
      clearTimeout(timer)
    }
  }
}
