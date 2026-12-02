/**
 * 旧请求兼容层（零依赖纯函数，可被验证模块直接单编运行）。
 *
 * 存在理由：这里的两条规则都是「**收敛用户/旧包发来的非法请求**」，属于入口守门，
 * 不是业务算法。抽成纯函数有两个好处：
 *   ① 验证模块能跑真实逻辑，而不是用正则去猜源码写了什么；
 *   ② 规则只有一处真源，controller / service 不会各写一份然后慢慢漂移。
 */

/** `multi_modes` 守门结果 */
export interface MultiModesGuardResult {
  ok: boolean
  /** ok=false 时的面客/日志原因 */
  reason?: string
  /** ok=false 时的排查提示（写给开发者，不是用户） */
  hint?: string
}

/**
 * `multi_modes`（P1 多模式并列预览）已弃用 —— 非调试环境一律拒绝。
 *
 * 为什么不是「留着不用」：一旦有调用方误传 `true`，服务端会走
 * `enhanceImageModes(scale:1)` 分支，代价是实打实的：
 *   ① 一次 **ingest 5 张图入库**（存储与用量都算实账）；
 *   ② 该分支提前 `return`，请求里的 `sr_scale` **完全不执行**
 *      —— 用户点「高清扩展」拿到的是 5 张 1600px 预览，这是当初
 *      「高清扩展不可用」的根因之一（思傅 2026-10-19 实测）。
 *
 * 前端早已改成本地 Canvas 实时预览、从不传该字段；保留能力只为本地排查，
 * 需显式设置 `GK_ALLOW_DEBUG_MULTI_MODES=1` 才放行（默认关闭 = fail-closed）。
 */
export function guardMultiModes(
  dto: { multi_modes?: boolean } | null | undefined,
  env: Record<string, string | undefined> = process.env,
): MultiModesGuardResult {
  // 只有**显式 true** 才算请求；false / undefined / 缺省一律放行（正常路径）
  if (dto?.multi_modes !== true) return { ok: true }
  if (String(env?.GK_ALLOW_DEBUG_MULTI_MODES || '') === '1') return { ok: true }
  return {
    ok: false,
    reason: 'multi_modes 会一次产出并入库 5 张预览图、且跳过超分，已停止对外提供',
    hint: '需要预览请在前端本地渲染；服务端调试需显式设置 GK_ALLOW_DEBUG_MULTI_MODES=1',
  }
}

/**
 * `sr_scale` 归一：**缺省 = 1（不放大）**，只有显式的 2（或旧包发的 3/4）才放大。
 *
 * 口径反转（D-204 / P-080，2026-12-02）：旧实现是「非 1 一律 2」，等于
 * **漏传参数就静默 x2** —— 耗时约 ×2.2、体积 ×4，日志里完全看不出来。
 * 现改为「不显式要求就不放大」，与 `conformSize` 的只缩不放、前端 5 处显式传参
 * 构成同一条「系统不主动放大」的原则。
 *
 * x3/x4 已于 2026-11-30 取消（思傅决定），理由三条都实测过：
 *   ① 对 OCR 零收益 —— 一致性校验把两侧归一到同一锚点（≤1280），多认的字被抹平；
 *   ② 对打印也不解决问题 —— 小源放大仍是插值（不增加信息量）；
 *   ③ 成本实打实 —— x3 约 x2 的 2.2 倍耗时、x4 约 4 倍，曾把侧车顶到 MemoryHigh。
 *
 * ⚠️ 旧版小程序包（未更新）仍可能发 3/4：这里**静默降为 2**而不是抛 400，
 *    避免旧包用户当场处理失败。降级只影响清晰度档位，不改变「有没有结果」。
 * ⚠️ 字符串 '1'/'2' 按数字处理（部分外部客户端会把数字塞进字符串）；
 *    其余（undefined / null / 0 / 负数 / 乱码）一律 **1 = 不放大**。
 */
export function normalizeSrScale(v: unknown): 1 | 2 {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (n === 1) return 1
  if (n === 2) return 2
  // 旧包 x3/x4：静默降 x2（保留历史兼容，不抛 400）
  if (n === 3 || n === 4) return 2
  // 缺省与非法值：不放大
  return 1
}

/**
 * `preset_slider` 归一：画面强度滑杆（0~1），非法值一律回落到 **0.5**。
 *
 * 为什么要归一而不是直接透传（D-200 / P-077，2026-12-01）：
 * 这个值直接喂给像素引擎，脏数据会造成静默画质事故——
 *   `NaN` ⇒ 所有比较为 false，曲线退化成「全白」；
 *   `-1 / 5 / '0.7'` ⇒ 输出过曝或全黑，用户只看到「图坏了」，日志里什么都没有。
 * 旧包（未更新前端）根本不传该字段 ⇒ 缺省 0.5，与历史行为一致。
 */
export function normalizePresetSlider(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  if (!Number.isFinite(n)) return 0.5
  if (n < 0) return 0
  if (n > 1) return 1
  return n
}
