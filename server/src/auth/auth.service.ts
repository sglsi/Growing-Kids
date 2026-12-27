import { BadRequestException, Injectable, Logger } from '@nestjs/common'
import { getSupabaseClient } from '../storage/database/supabase-client'
import { UsersService } from '../users/users.service'
import { UgcTextGuard } from '../security/ugc-text-guard.service'
import type { User } from '../users/users.types'
import { code2Session } from './wechat-session'
import { mergeAnonSubjects } from './subject-merge'
import { errText } from '../shared/err-text'
import type { LoginResult, WechatSession } from './auth.types'
import {
  MIGRATION_TABLES,
  emptyMigrationCounts,
  isCoreMigrationTable,
  type MigrationCounts,
} from './migration-tables'

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name)

  constructor(
    private readonly usersService: UsersService,
    private readonly ugc: UgcTextGuard,
  ) {}

  /**
   * 微信登录：code → openid → 找/建正式用户 → 迁移匿名数据 → 返回身份
   *
   * @param code          wx.login() 拿到的临时凭证（5 分钟有效，一次性）
   * @param anonymousId   当前设备上的匿名 user_id（可选）；有则把它的数据改挂到正式账号
   * @param profile       昵称 / 头像（可选，来自 wx.getUserProfile 或用户手动填）
   * @param deviceId      当前设备标识（X-Device-Id，可选）——① 正式账号绑定设备，
   *                      本地 gk_user_id 丢失后凭设备找回微信账号；② 该设备历史上
   *                      的其它匿名号也一并迁移（丢过身份会留下多个匿名号）
   */
  async login(
    code: string,
    anonymousId?: string,
    profile?: { nickname?: string; avatar_url?: string },
    deviceId?: string,
  ): Promise<LoginResult> {
    if (!code) throw new BadRequestException('code 不能为空')

    let session: WechatSession
    try {
      session = await code2Session(code)
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : '微信登录失败')
    }
    if (!session.openid) {
      throw new BadRequestException(`微信登录失败：${session.errmsg || '未返回 openid'}`)
    }

    // 1) 找/建正式用户（带设备绑定：设备以后能直接找回该微信账号）
    const user = await this.usersService.findOrCreateByOpenId(session.openid, deviceId)

    // 2) 补资料（首次有值才写）
    let finalUser = user
    if (profile && (profile.nickname || profile.avatar_url)) {
      finalUser = await this.updateProfile(user.id, profile)
    }

    // 3) 匿名数据迁移（当前号 + 该设备历史遗留的全部匿名号）
    const migrated = await this.migrateAnonymousData(user.id, anonymousId, deviceId)

    // 4) D-137：迁移删完匿名壳后再补绑设备；若设备还被另一个正式账号占着，
    //    按思傅 2026-11-22 拍板自动换绑（只解旧账号 device_id，openid/数据不动）。
    if (deviceId && !finalUser.device_id) {
      const bound = await this.usersService.transferDevice(finalUser.id, deviceId)
      if (bound) finalUser = bound
    }

    this.logger.log(
      `[auth] 登录成功 userId=${user.id} 迁移=${JSON.stringify(migrated)}`,
    )

    return { user: finalUser, migrated }
  }

  /** 调微信 code2session 已提取至 wechat-session.ts（扫码登录共用同一 openid 口径） */

  /**
   * 把匿名用户的数据整体迁移到正式账号。
   * 策略：直接 update user_id（保留原 id，数据不丢、外键不破）。
   *       迁移后删除匿名用户记录（其数据已全部改挂）。
   *
   * 迁移范围：① 前端显式传来的 anonymous_id；② 该 device_id 名下所有
   * 匿名号（真机重连/重编译丢过 gk_user_id 时会留下多个，只迁一个会漏）。
   * ③ P-059/D-147：表清单统一到 migration-tables.ts，补齐记忆/复习/文件夹等。
   */
  private async migrateAnonymousData(
    targetUserId: string,
    anonymousId?: string,
    deviceId?: string,
  ): Promise<LoginResult['migrated']> {
    const empty = emptyMigrationCounts()

    const anonIds = new Set<string>()
    if (anonymousId) anonIds.add(anonymousId)
    if (deviceId) {
      try {
        const devAnons = await this.usersService.listAnonymousByDeviceId(deviceId)
        for (const u of devAnons) anonIds.add(u.id)
      } catch (e) {
        this.logger.warn(`[auth] 查设备匿名号失败（不影响主迁移）: ${(e as Error).message}`)
      }
    }
    anonIds.delete(targetUserId)
    if (!anonIds.size) return empty

    const migrated: MigrationCounts = { ...empty }
    const client = getSupabaseClient()
    // 🔴 核心表只要有一张失败，就**不能删匿名号**：旧实现失败也继续删，
    // 等于把没迁走的数据永久丢掉（P-059/D-147 的根因之一）。
    let coreFailed = false
    for (const anonId of anonIds) {
      const anon = await this.usersService.findById(anonId)
      if (!anon || !anon.is_anonymous) continue

      // 🔴 D-230：`subjects` 必须先单独「合并」，⛔ 不能用批量 update 改 user_id。
      //    它有 UNIQUE (user_id, name)，而匿名号与正式号几乎必然各有一批**同名默认学科**
      //    ⇒ 批量改挂必撞 `subjects_user_id_name_key` ⇒ 登录 400 且重试永远失败。
      //    顺序也必须在其它表之前：合并时要按 `.eq('user_id', anonId)` 改挂引用。
      const sub = await mergeAnonSubjects(client, targetUserId, anonId)
      for (const msg of sub.errors) this.logger.error(`[auth] ${msg}`)
      migrated.subjects += sub.moved
      if (sub.merged) {
        this.logger.log(`[auth] 合并同名学科 ${sub.merged} 条（匿名 ${anonId} → ${targetUserId}）`)
      }
      if (sub.failed) coreFailed = true

      for (const table of MIGRATION_TABLES) {
        if (table === 'subjects') continue // 已在上面按行合并
        const { data, error } = await client
          .from(table)
          .update({ user_id: targetUserId })
          .eq('user_id', anonId)
          .select('id')
        if (error) {
          this.logger.error(`[auth] 迁移 ${table}（${anonId}）失败`, errText(error))
          if (isCoreMigrationTable(table)) coreFailed = true
          continue
        }
        migrated[table] += (data || []).length
      }
    }

    if (coreFailed) {
      // update 是幂等的（已迁走的行不再匹配 .eq('user_id', anonId)），
      // 所以下次重试只会补没迁完的表；匿名号保留 ⇒ 数据不会丢。
      throw new BadRequestException('数据迁移未完成，原数据已保留，请稍后重新登录重试')
    }

    // 学科可能撞唯一约束（user_id, name）；撞了就删掉匿名那份重复的
    if (migrated.subjects) {
      await this.dedupeSubjects(targetUserId)
    }

    // 匿名账号本身已空壳，删除（其 expire_at 也无意义了）
    await this.usersService.removeByIds([...anonIds])

    return migrated
  }

  /** 迁移后：同名学科只留一条（保留最早创建的） */
  private async dedupeSubjects(userId: string) {
    const client = getSupabaseClient()
    const { data, error } = await client
      .from('subjects')
      .select('id, name, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
    if (error) return

    const seen = new Set<string>()
    const dupIds: string[] = []
    for (const row of (data || []) as { id: string; name: string }[]) {
      if (seen.has(row.name)) dupIds.push(row.id)
      else seen.add(row.name)
    }
    if (dupIds.length) {
      // check-isolation-ignore: dupIds 取自上方同一 user_id 的学科查询结果（去重残留），
      // 按 id 删除不会越权；若将来改成跨用户清理，必须先加 user_id 条件。
      await client.from('subjects').delete().in('id', dupIds)
      this.logger.log(`[auth] 清理重复学科 ${dupIds.length} 条`)
    }
  }

  /**
   * 更新昵称 / 头像。
   *
   * D-059：昵称是 UGC「用户资料」场景，入库前过内容安全检测。
   * 登录时带 profile 也走这里（`login()` 内部调用），一处收口两条入口。
   * 头像只是 URL / storage key，不送文本检测。
   */
  async updateProfile(
    userId: string,
    patch: { nickname?: string; avatar_url?: string },
  ): Promise<User> {
    if (patch.nickname !== undefined) {
      await this.ugc.assertAllowed(userId, [patch.nickname], { scene: 1, tag: 'nickname' })
    }
    return this.usersService.updateProfile(userId, patch)
  }

  /** 当前登录用户信息 */
  async me(userId: string): Promise<User> {
    const user = await this.usersService.findById(userId)
    if (!user) throw new BadRequestException('用户不存在')
    // GK-23-23：前端要按角色收起「管理」入口。role 不并进 SELECT_COLS（未跑 0017 的
    // 环境会整条查询报错），这里单独取、单独降级，取不到按 `user`（fail-closed）。
    // 这只是**体验层**收敛，真正的权限判定仍在服务端 requireAdmin。
    const role = await this.usersService.findRole(userId)
    return { ...user, role }
  }

  /**
   * 退出登录（D-152）：服务端把该用户 token_version +1，使手上所有旧令牌立即失效。
   * 前端仍照旧清本地存储；双保险——即使本地清理失败或被恶意重放，旧令牌也进不来了。
   * userId 为空（公开路由无身份，例如老版本前端没带令牌）时只返回成功，保持兼容。
   */
  async logout(userId?: string, deviceId?: string): Promise<{ ok: boolean; token_version?: number }> {
    if (!userId) return { ok: true }
    const version = await this.usersService.bumpTokenVersion(userId)
    // D-338：同时解绑本机 device_id 锚点，否则下次匿名引导会凭 device_id
    // 把正式账号签回来（UI 未登录但数据仍是登录账号的，隐私越权）。
    // openid/数据保留，重新微信登录按 openid 找回并重新绑定。
    await this.usersService.unbindDevice(userId, deviceId)
    return { ok: true, token_version: version }
  }
}
