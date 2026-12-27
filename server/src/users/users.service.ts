// ============================================================
// 身份契约（P-007 / D-010）：`X-Auth-Token` 唯一信任根 + `openid` 唯一身份
//   + `device_id` 临时锚点。`device_id` 只用于 bootstrap 换令牌与登录时合并
//   匿名数据，绝不是跨设备找回数据的依据（找回靠 openid，见 findOrCreateByOpenId）。
//
// ⚠️ 建号闸门：`findOrCreateByDeviceId()` 的 insert 分支必须过
//    `anon-bootstrap-guard.ts`；find 分支（已存在的 device_id）零改动，
//    保证现有用户零影响（P-007 ④②）。
// ============================================================
import { BadRequestException, Injectable } from '@nestjs/common'
import { getSupabaseClient } from '../storage/database/supabase-client'
import { normalizeGrade } from '../shared/grade'
import {
  AnonymousCreationRejectedError,
  anonymousCreationGate,
  type GateDecision,
} from '../shared/anon-bootstrap-guard'
import { ANONYMOUS_TTL_MS, type User } from './users.types'
import { cacheDel } from '../shared/mem-cache'

const TABLE = 'users'
const SELECT_COLS = 'id, open_id, device_id, nickname, avatar_url, is_anonymous, expire_at, created_at'

/** PG 23505 = unique_violation；只看约束名，避免把原始错误文案透给用户 */
function isUniqueViolation(error: unknown, constraint: string): boolean {
  const e = error as { code?: string; message?: string } | null
  if (!e) return false
  return e.code === '23505' && (e.message || '').includes(constraint)
}

@Injectable()
export class UsersService {
  async findById(id: string): Promise<User | null> {
    if (!id) return null
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .select(SELECT_COLS)
      .eq('id', id)
      .maybeSingle()
    if (error) throw new Error(error.message)
    return (data as unknown as User) || null
  }

  /**
   * 读用户令牌版本号（0041）。**不并入 SELECT_COLS**：未应用 0041 的环境里
   * 该列不存在，并进去会让所有 findById 整条查询失败（连带登录全挂）。
   * 这里单独查、失败按 0 降级——等价于「尚未启用版本号」，存量令牌照旧。
   */
  async getTokenVersion(id: string): Promise<number> {
    if (!id) return 0
    try {
      const { data, error } = await getSupabaseClient()
        .from(TABLE)
        .select('token_version')
        .eq('id', id)
        .maybeSingle()
      if (error) return 0
      const v = Number((data as { token_version?: number } | null)?.token_version ?? 0)
      return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0
    } catch {
      return 0
    }
  }

  /**
   * 退出登录：原子自增令牌版本号，使旧令牌立即失效（D-152）。
   * 优先调 0041 的 gk_bump_token_version RPC（并发安全）；迁移未应用时
   * 降级为读-改-写（单用户退出并发极低，可接受）。两种路径都清内存缓存，
   * 保证下一个请求 loadUser 拿到新版本——即使另一台设备还在用旧令牌。
   * @returns 新版本号（失败回退 0，不阻断退出）
   */
  async bumpTokenVersion(id: string): Promise<number> {
    if (!id) return 0
    const client = getSupabaseClient()
    let next = 0
    try {
      const { data, error } = await client.rpc('gk_bump_token_version', { p_user_id: id })
      if (!error && data !== null && data !== undefined) {
        next = Number(data)
      }
    } catch {
      /* RPC 不存在（迁移未应用）→ 走降级 */
    }
    if (!Number.isFinite(next) || next <= 0) {
      try {
        const cur = await this.getTokenVersion(id)
        next = cur + 1
        const { error } = await client.from(TABLE).update({ token_version: next }).eq('id', id)
        if (error) return 0
      } catch {
        return 0
      }
    }
    // 直接清缓存键，不 import user-context 的 invalidateUserFlags（那边 import 了本文件，会成环）
    await cacheDel(`user:${id}`)
    await cacheDel(`flags:${id}`)
    return next
  }

  /**
   * 退出登录解绑设备锚点（D-338 / P-105 P0-01 真机隐私缺陷）：
   *
   * `logout` 只 bump token_version 时，正式账号仍占着 users.device_id。
   * 本机保留的 X-Device-Id 在下次请求经 `ensureAuthToken()` →
   * `/api/auth/anonymous` → `findOrCreateByDeviceId()` 又查回这个正式账号
   * 并签发新令牌 ⇒ UI 显示「未登录」，数据却仍是登录账号的（题目/复习本/
   * 资料库全可见、新录入也写进正式账号）——隐私越权 + 数据串号。
   *
   * 条件更新 `.eq('id', userId).eq('device_id', deviceId)` 防并发误清别人
   * 刚接管的设备（同 transferDevice 口径）。只清 device_id 锚点，openid 与
   * 全部业务数据不动：重新微信登录时按 openid 找回正式账号、transferDevice
   * 重新绑定，退出期间新建的匿名号数据由 migrateAnonymousData 迁移回去，
   * 与前端退出弹窗「原有记录保留在账号里，重新登录即可恢复」一致。
   */
  async unbindDevice(userId: string, deviceId?: string): Promise<void> {
    if (!userId || !deviceId) return
    const client = getSupabaseClient()
    const { error } = await client
      .from(TABLE)
      .update({ device_id: null })
      .eq('id', userId)
      .eq('device_id', deviceId)
    if (error) {
      console.warn('[users] 退出解绑 device_id 失败（不阻断退出）', error.message)
    }
  }

  /**
   * 用 openid 找用户；不存在则创建（已注册用户）。
   *
   * D-137：同设备首次微信登录不能再裸 insert 带 device_id。
   * 冷启动已经用 X-Device-Id 建了一行 `(is_anonymous=true, open_id=NULL, device_id=D)`，
   * 0011 的部分唯一索引 `users_device_id_key` 不区分匿名/正式 ⇒ 新 openid insert 必撞。
   * 现在先按 device_id 找占用者：
   *   - 匿名空壳（open_id 为空）⇒ **原地升级**为正式用户，user_id 不变、数据天然不丢；
   *   - 正式账号（已有 open_id）⇒ 拒绝并给中文提示，绝不改绑别人的 openid（防串号）。
   * 裸 insert 仍保留，但冲突时按 open_id 重查或做一次设备解析，且对外不露 PG 原文。
   */
  async findOrCreateByOpenId(openId: string, deviceId?: string): Promise<User> {
    const client = getSupabaseClient()
    const existing = await this.findByOpenId(openId)
    if (existing) {
      // 老账号：能补绑就补绑（占用者是匿名壳时等迁移删壳后由 auth.service 再补）
      if (deviceId && !existing.device_id) await this.bindDevice(existing.id, deviceId)
      return existing
    }

    // 设备已被占用：匿名壳原地升级 / 正式号拒绝改绑
    const fromDevice = deviceId ? await this.resolveLoginByDevice(openId, deviceId) : null
    if (fromDevice) return fromDevice

    const { data, error } = await client
      .from(TABLE)
      .insert({ open_id: openId, is_anonymous: false, device_id: deviceId ?? null })
      .select(SELECT_COLS)
      .single()
    if (error) {
      if (isUniqueViolation(error, 'users_open_id_key')) {
        const raced = await this.findByOpenId(openId)
        if (raced) return raced
      }
      if (deviceId && isUniqueViolation(error, 'users_device_id_key')) {
        const raced = await this.resolveLoginByDevice(openId, deviceId)
        if (raced) return raced
      }
      console.error('[users] 微信登录建号失败', (error as { code?: string })?.code, (error as { message?: string })?.message)
      // 🔴 不把 PG 唯一约束原文透给用户（旧版弹窗直接显示 duplicate key...）
      throw new BadRequestException('微信登录失败：暂时无法创建账号，请稍后重试')
    }
    return data as unknown as User
  }

  private async findByOpenId(openId: string): Promise<User | null> {
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .select(SELECT_COLS)
      .eq('open_id', openId)
      .maybeSingle()
    if (error) {
      console.error('[users] 按 open_id 查用户失败', error.message)
      throw new BadRequestException('微信登录失败：账号查询失败，请稍后重试')
    }
    return (data as unknown as User) || null
  }

  private async findByDeviceId(deviceId: string): Promise<User | null> {
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .select(SELECT_COLS)
      .eq('device_id', deviceId)
      .maybeSingle()
    if (error) {
      console.error('[users] 按 device_id 查用户失败', error.message)
      throw new BadRequestException('微信登录失败：设备身份查询失败，请稍后重试')
    }
    return (data as unknown as User) || null
  }

  /**
   * 同设备首次登录的「匿名号原地升级」。
   * 条件更新带 is_anonymous + open_id IS NULL 双闸：并发时最多一个请求成功，
   * 另一个重查 openid 拿同一行，不会把两张表的数据挂到不同用户上。
   */
  private async resolveLoginByDevice(openId: string, deviceId: string): Promise<User | null> {
    const client = getSupabaseClient()
    const holder = await this.findByDeviceId(deviceId)
    if (!holder) return null
    if (!holder.is_anonymous || holder.open_id) {
      // 思傅 2026-11-22 拍板「支持自动换绑」：只清旧账号的 device_id，
      // 绝不覆盖它的 openid / 用户 id / 任何业务数据（A 仍可按 openid 找回）。
      const { error: unbindErr } = await client
        .from(TABLE)
        .update({ device_id: null })
        .eq('id', holder.id)
        .eq('device_id', deviceId)
      if (unbindErr) {
        console.error('[users] 设备换绑：解绑旧账号失败', unbindErr.message)
        throw new BadRequestException('微信登录失败：设备换绑失败，请稍后重试')
      }
      console.log('[users] 设备换绑：旧账号已解绑 device_id（openid/数据不动）', holder.id)
      // 设备已空出来 ⇒ 主流程继续 insert 新 openid 并绑定该设备
      return null
    }
    const { data, error } = await client
      .from(TABLE)
      .update({ open_id: openId, is_anonymous: false, expire_at: null })
      .eq('id', holder.id)
      .eq('is_anonymous', true)
      .is('open_id', null)
      .select(SELECT_COLS)
      .maybeSingle()
    if (!error && data) return data as unknown as User
    // 并发：另一个请求先把壳升级了 ⇒ 按 openid 重查，拿同一行
    const raced = await this.findByOpenId(openId)
    if (raced) return raced
    console.error('[users] 匿名号原地升级失败', error?.message)
    throw new BadRequestException('微信登录失败：账号正在创建，请稍后重试')
  }

  /**
   * 匿名壳迁移/删除后，把设备补绑到目标用户。
   * 占用者是别人时返回 null（不抢设备、不改绑 openid），调用方继续用原用户。
   */
  async bindDevice(userId: string, deviceId?: string): Promise<User | null> {
    if (!deviceId) return null
    const client = getSupabaseClient()
    const holder = await this.findByDeviceId(deviceId)
    if (holder && holder.id !== userId) return null
    const { data, error } = await client
      .from(TABLE)
      .update({ device_id: deviceId })
      .eq('id', userId)
      .is('device_id', null)
      .select(SELECT_COLS)
      .maybeSingle()
    if (error) {
      console.warn('[users] 补绑设备失败（不影响登录）', error.message)
      return null
    }
    return (data as unknown as User) || null
  }

  /**
   * 设备换绑（思傅 2026-11-22 拍板）：旧账号只丢 device_id 锚点，openid 与数据保留；
   * 目标账号随后接管设备。用于「同一设备换微信账号登录」。
   * 条件更新 `.eq('device_id', deviceId)` 保证并发下不会误清别人刚绑的设备。
   */
  async transferDevice(userId: string, deviceId?: string): Promise<User | null> {
    if (!deviceId) return null
    const client = getSupabaseClient()
    const holder = await this.findByDeviceId(deviceId)
    if (holder && holder.id !== userId) {
      const { error } = await client
        .from(TABLE)
        .update({ device_id: null })
        .eq('id', holder.id)
        .eq('device_id', deviceId)
      if (error) {
        console.warn('[users] 设备换绑：解绑旧账号失败（保留现状）', error.message)
        return null
      }
      console.log('[users] 设备换绑：旧账号已解绑（openid/数据不动）', holder.id)
    }
    return this.bindDevice(userId, deviceId)
  }

  /**
   * 业务请求路径上的匿名身份滑续期（P-059 / D-147）。
   *
   * 🔴 为什么必须有这个方法：过去只有 `/api/auth/anonymous` 的 find 分支续期，
   * 而日常请求都带有效令牌，走的是 `UserContextMiddleware.loadUser()` —— 那里
   * 只 findById、不写 expire_at。于是「天天在用」的匿名号到了第 30 天照样被
   * `isExpiredAnonymous()` 判失效 → 401 → 前端换牌时账号可能已被 maintenance
   * 清掉 ⇒ 数据永久丢失。这正是「新号用两三天还好、后来突然不可用」的根因。
   *
   * 只在剩余不足 7 天（或已过期但尚未被清理）时才写库：正常用户约 30 天写一次，
   * 不会给每次请求增加数据库写压力。失败只记日志、不阻断本次请求。
   */
  async renewAnonymousExpiry(userId: string, thresholdMs = 7 * 24 * 3600_000): Promise<User | null> {
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .select(SELECT_COLS)
      .eq('id', userId)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) return null
    const u = data as unknown as User
    if (!u.is_anonymous || !u.expire_at) return u

    const exp = new Date(u.expire_at).getTime()
    if (!Number.isFinite(exp) || exp > Date.now() + thresholdMs) return u

    const next = new Date(Date.now() + ANONYMOUS_TTL_MS).toISOString()
    const { data: renewed, error: upErr } = await client
      .from(TABLE)
      .update({ expire_at: next })
      .eq('id', userId)
      .eq('is_anonymous', true)
      .select(SELECT_COLS)
      .maybeSingle()
    if (upErr || !renewed) {
      console.warn('[users] 匿名滑续期失败（保留原值，不阻断请求）', upErr?.message)
      return u
    }
    return renewed as unknown as User
  }

  /**
   * 用 device_id 找匿名用户；不存在则创建，找到则滑动续期。
   * 「同一设备 = 同一身份」的核心（0011 migration + 思傅 2026-10-20 拍板方案 A）：
   * 前端一次生成 deviceId 永存 storage，此后请求都带 X-Device-Id，
   * 即使本地 gk_user_id 丢失/后端匿名 id 失效，也能找回同一身份，数据不漂移。
   */
  async findOrCreateByDeviceId(deviceId: string): Promise<User> {
    const client = getSupabaseClient()
    const { data: existing, error: findErr } = await client
      .from(TABLE)
      .select(SELECT_COLS)
      .eq('device_id', deviceId)
      .maybeSingle()
    if (findErr) throw new Error(findErr.message)
    if (existing) {
      const u = existing as unknown as User
      // 匿名身份滑动续期：仍在用就顺延 30 天，避免「放着几天没用数据就被清」
      if (u.is_anonymous) {
        const expireAt = new Date(Date.now() + ANONYMOUS_TTL_MS).toISOString()
        if (!u.expire_at || new Date(u.expire_at) < new Date(expireAt)) {
          const { data: renewed, error: upErr } = await client
            .from(TABLE)
            .update({ expire_at: expireAt })
            .eq('id', u.id)
            .select(SELECT_COLS)
            .maybeSingle()
          if (!upErr && renewed) return renewed as unknown as User
        }
      }
      return u
    }

    // ---- P-007 / D-010：陌生 device_id 不再无条件落一行 users ----
    // 闸门只拦「新建」：上面的 find 分支（已存在 device_id）零改动，
    // 老用户的查找 / 滑动续期 / 签令牌完全不受影响（只增不减、现有用户零影响）。
    // 拒绝时抛专用错误，由 /api/auth/anonymous 如实回报 429，不伪装成「缺参数」。
    const decision: GateDecision = anonymousCreationGate.allow(deviceId)
    if (!decision.allowed) {
      console.warn('[users] 拒绝新建匿名号（P-007 建号闸门）:', decision.reason, deviceId.slice(0, 24))
      throw new AnonymousCreationRejectedError(decision.reason ?? 'RATE_LIMITED')
    }

    const expireAt = new Date(Date.now() + ANONYMOUS_TTL_MS).toISOString()
    const { data, error } = await client
      .from(TABLE)
      .insert({ is_anonymous: true, expire_at: expireAt, device_id: deviceId })
      .select(SELECT_COLS)
      .single()
    if (error) throw new Error(error.message)
    return data as unknown as User
  }

  /** 创建一个匿名用户（30 天后过期，由 maintenance 清理） */
  async createAnonymous(): Promise<User> {
    const client = getSupabaseClient()
    const expireAt = new Date(Date.now() + ANONYMOUS_TTL_MS).toISOString()
    const { data, error } = await client
      .from(TABLE)
      .insert({ is_anonymous: true, expire_at: expireAt })
      .select(SELECT_COLS)
      .single()
    if (error) throw new Error(error.message)
    return data as unknown as User
  }

  /**
   * 列出某设备名下的所有匿名用户。
   * 登录迁移用：设备历史上丢过 gk_user_id（真机重连/重编译）会留下多个
   * 匿名号，只迁当前一个会漏数据——这里一次性找出全部，保证旧数据都
   * 并到正式账号。
   */
  async listAnonymousByDeviceId(deviceId: string): Promise<User[]> {
    if (!deviceId) return []
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .select(SELECT_COLS)
      .eq('device_id', deviceId)
      .eq('is_anonymous', true)
    if (error) throw new Error(error.message)
    return (data || []) as unknown as User[]
  }

  /** 列出所有已过期的匿名用户（供清理任务用） */
  async listExpiredAnonymous(): Promise<User[]> {
    const client = getSupabaseClient()
    const nowIso = new Date().toISOString()
    const { data, error } = await client
      .from(TABLE)
      .select(SELECT_COLS)
      .eq('is_anonymous', true)
      .lt('expire_at', nowIso)
    if (error) throw new Error(error.message)
    return (data || []) as unknown as User[]
  }

  /**
   * 读取角色（0017 `users.role`）。
   *
   * 为什么不并进 `SELECT_COLS`：没跑 0017 的环境里 select role 会整条查询报错，
   * 那会把「所有接口」一起打死。这里单独取、单独失败：取不到（列不存在）就
   * 一律按 `user` 处理（fail-closed，管理员最多暂时写不了知识库，不会越权）。
   */
  async findRole(id: string): Promise<'user' | 'admin'> {
    if (!id) return 'user'
    try {
      const client = getSupabaseClient()
      const { data, error } = await client.from(TABLE).select('role').eq('id', id).maybeSingle()
      if (error) {
        console.warn('[users] 读取 role 失败（0017 迁移可能未执行），按 user 处理：', error.message)
        return 'user'
      }
      return (data as { role?: string } | null)?.role === 'admin' ? 'admin' : 'user'
    } catch (e) {
      console.warn('[users] 读取 role 异常，按 user 处理：', e)
      return 'user'
    }
  }

  /**
   * 一次性取「角色 + AI 开关」两个标志位（OPS-18 R-技术-08 / R-合规-02）。
   *
   * ⚠️ 为什么不并进常规 `SELECT_COLS`：
   *   `role` 来自 0017、`ai_enabled` 来自 0018。任何一处迁移没跑，整条用户查询都会报错，
   *   连带登录一起挂。所以这里单独查，并且**逐级降级**：
   *     两列都查 → 只查 role → 全默认。
   *   降级方向是 fail-closed：取不到 role 按 `user`，取不到 ai_enabled 按 `false`（仅本地）。
   */
  async findFlags(id: string): Promise<{ role: 'user' | 'admin'; aiEnabled: boolean }> {
    if (!id) return { role: 'user', aiEnabled: false }
    const client = getSupabaseClient()
    try {
      const { data, error } = await client.from(TABLE).select('role, ai_enabled').eq('id', id).maybeSingle()
      if (!error && data) {
        const row = data as { role?: string; ai_enabled?: boolean }
        return { role: row.role === 'admin' ? 'admin' : 'user', aiEnabled: row.ai_enabled === true }
      }
      if (error) console.warn('[users] 读取 role/ai_enabled 失败（0017/0018 可能未执行），降级查询：', error.message)
    } catch (e) {
      console.warn('[users] 读取 role/ai_enabled 异常，降级查询：', e)
    }
    try {
      const { data, error } = await client.from(TABLE).select('role').eq('id', id).maybeSingle()
      if (!error && data) {
        return { role: (data as { role?: string }).role === 'admin' ? 'admin' : 'user', aiEnabled: false }
      }
    } catch {
      /* 忽略，落到全默认 */
    }
    return { role: 'user', aiEnabled: false }
  }

  /** 设置 AI 开关（用户意愿，不是权限） */
  async setAiEnabled(userId: string, enabled: boolean): Promise<boolean> {
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .update({ ai_enabled: enabled })
      .eq('id', userId)
      .select('id, ai_enabled')
    if (error) {
      // 0018 未执行时给出可操作的提示，而不是一句 500
      throw new Error(
        `保存 AI 开关失败：${error.message}（若提示列不存在，请先执行 migrations/0018_user_ai_toggle.sql）`,
      )
    }
    if (!data || !data.length) throw new Error('保存 AI 开关失败：未匹配到用户')
    return (data[0] as { ai_enabled?: boolean }).ai_enabled === true
  }

  /**
   * 读取年级（`P-005` / `D-008`）。
   *
   * 与 `findFlags` 同一套降级思路：0025 迁移没跑时**不能让设置页 500**，
   * 取不到就按「未选年级」处理 —— 检索仍然工作（不按年级过滤），只是没有默认归并。
   */
  async findGrade(id: string): Promise<{ grade: number | null; confirmedYear: number | null }> {
    if (!id) return { grade: null, confirmedYear: null }
    try {
      const client = getSupabaseClient()
      const { data, error } = await client
        .from(TABLE)
        .select('grade, grade_confirmed_year')
        .eq('id', id)
        .maybeSingle()
      if (error) {
        console.warn('[users] 读取 grade 失败（0025 迁移可能未执行），按未设置处理：', error.message)
        return { grade: null, confirmedYear: null }
      }
      const row = data as { grade?: number | null; grade_confirmed_year?: number | null } | null
      const confirmed = row?.grade_confirmed_year
      return {
        grade: normalizeGrade(row?.grade ?? null),
        confirmedYear: typeof confirmed === 'number' ? confirmed : null,
      }
    } catch (e) {
      console.warn('[users] 读取 grade 异常，按未设置处理：', e)
      return { grade: null, confirmedYear: null }
    }
  }

  /**
   * 写入年级，并记录「这次确认属于哪个学年」。
   *
   * ⚠️ `grade=null`（清空）时把 `grade_confirmed_year` 一并清掉：
   * 留着会造成「用户明明没选年级，系统却认为本学年已确认过」，
   * 下次设置时升年级提示不出现。
   */
  async setGrade(
    userId: string,
    grade: number | null,
    confirmedYear: number,
  ): Promise<{ grade: number | null; confirmedYear: number | null }> {
    const client = getSupabaseClient()
    const { data, error } = await client
      .from(TABLE)
      .update({
        grade,
        grade_confirmed_year: grade === null ? null : confirmedYear,
      })
      .eq('id', userId)
      .select('id, grade, grade_confirmed_year')
    if (error) {
      throw new Error(
        `保存年级失败：${error.message}（若提示列不存在，请先执行 migrations/0025_grade.sql）`,
      )
    }
    if (!data || !data.length) throw new Error('保存年级失败：未匹配到用户')
    const row = data[0] as { grade?: number | null; grade_confirmed_year?: number | null }
    return {
      grade: normalizeGrade(row.grade ?? null),
      confirmedYear: typeof row.grade_confirmed_year === 'number' ? row.grade_confirmed_year : null,
    }
  }

  /** 更新昵称 / 头像 */
  async updateProfile(
    userId: string,
    patch: { nickname?: string; avatar_url?: string },
  ): Promise<User> {
    const client = getSupabaseClient()
    const payload: Record<string, unknown> = {}
    if (patch.nickname !== undefined) payload.nickname = patch.nickname
    if (patch.avatar_url !== undefined) payload.avatar_url = patch.avatar_url
    if (!Object.keys(payload).length) {
      const current = await this.findById(userId)
      if (!current) throw new Error('用户不存在')
      return current
    }
    const { data, error } = await client
      .from(TABLE)
      .update(payload)
      .eq('id', userId)
      .select(SELECT_COLS)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new Error('用户不存在')
    return data as unknown as User
  }

  /** 删除若干用户（级联清 subjects/timeline_items/library_docs/documents） */
  async removeByIds(ids: string[]): Promise<number> {
    if (!ids.length) return 0
    const client = getSupabaseClient()
    const { data, error } = await client.from(TABLE).delete().in('id', ids).select('id')
    if (error) throw new Error(error.message)
    return (data || []).length
  }
}
