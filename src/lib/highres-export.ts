/**
 * P0-3 / P-073 S2：像素导出（旋转 / 裁剪）走本地 Canvas 还是后端 `crop-box`。
 *
 * 为什么需要这个决策：
 * 微信 Canvas 2D 的**单边硬上限是 1365px**（官方 Bug & Tip 07：最大 1365×1365，
 * 安卓设大了会 crash / `set width out of range`）。本地导出必然把长边钳到 1365，
 * 一张 2400px 的图转 90° 出来就只剩 1365px —— 这不是"参数保守"，是渲染器硬限，
 * **改不了，只能绕开**。后端 `POST /api/image/crop-box` 用 sharp 在同一张图上
 * 先 rotate 再 extract，输出 PNG 直出并 ingest（存 original + display），不受此限。
 *
 * 但也不是一律走后端：本地临时图 ≤1365 时，本地 Canvas 既快又没有质量损失，
 * 反而走后端要多一次上传。所以按「源在不在库里」「源有没有越过墙」分三支。
 *
 * ⚠️ 本模块零依赖、纯函数，供 `server/scripts/verify/` 直接跑（不是只做正则匹配）。
 */

/** 微信 Canvas 2D 单边硬上限（官方 Bug & Tip 07），与 image-editor 的 MAX_CANVAS_SIDE 同源 */
export const CANVAS_MAX_SIDE = 1365

export type ExportOp = 'rotate' | 'crop'

export interface ExportPlanInput {
  /** 本次要做的操作（只影响日志/原因文案，不影响分支条件） */
  op: ExportOp
  /**
   * 当前图是否已在库里（`currentRef.key` 非空）。
   *
   * 🔴 有 key 就必须走后端，**不能用前端看到的尺寸判断**：前端 `naturalW/H` 是
   *   `currentSrc` 的显示尺寸（display 档，≤1600），而库里 original 往往大得多
   *   （后端处理输出 2400/3200，或 P0-1 放宽后的原图）。拿显示尺寸判断会把
   *   「display 800px / original 2400px」这种图误判成小图，白白丢掉高分。
   */
  hasKey: boolean
  /** 当前图长边（px）。仅在没有 key（本地临时文件）时用于判断是否越过 Canvas 墙 */
  longSide: number
  /** 覆盖 Canvas 上限（测试用），缺省/非法回落 {@link CANVAS_MAX_SIDE} */
  canvasMaxSide?: number
  /**
   * P-073 §五/§七 灰度开关 `editorBackendExport`。
   * `false` = 强制回到本地 Canvas 导出（真机出 R1/R5 类问题时免发版回滚）。
   * 缺省/`true` = 按下面三支规则正常决策。
   */
  backendEnabled?: boolean
}

export interface ExportPlan {
  mode: 'local' | 'backend'
  /** 走后端前是否需要先把本地文件上传入库（后端读不到手机本地文件） */
  needUpload: boolean
  /** 归一化后的长边，便于日志 */
  longSide: number
  reason: string
}

/**
 * 决定这一次旋转/裁剪该走哪条路。
 *
 * 分支（与 P-073 §3.3 一致）：
 * ```
 * 有 key                          → backend（源是 original，保真；结果也带 key）
 * 无 key 且 longSide ≤ 1365       → local  （无收益损失，省一次上传）
 * 无 key 且 longSide >  1365      → backend + 先上传（否则被 Canvas 截到 1365）
 * ```
 */
export function planHighResExport(input: ExportPlanInput): ExportPlan {
  const rawMax = Number(input?.canvasMaxSide)
  const maxSide = Number.isFinite(rawMax) && rawMax > 0 ? Math.round(rawMax) : CANVAS_MAX_SIDE
  const rawLong = Number(input?.longSide)
  const longSide = Number.isFinite(rawLong) && rawLong > 0 ? Math.round(rawLong) : 0
  const hasKey = input?.hasKey === true

  // 🔴 灰度开关否决优先于所有分支：关掉就是「完全回到现有本地导出」，
  //    连「有 key 必须走后端」这条铁律也让位（回滚场景下本来就不该再产出新 key）。
  if (input?.backendEnabled === false) {
    return {
      mode: 'local',
      needUpload: false,
      longSide,
      reason: '灰度开关 editorBackendExport=false：回到本地 Canvas 导出（回滚口径）',
    }
  }
  if (hasKey) {
    return {
      mode: 'backend',
      needUpload: false,
      longSide,
      reason: '图已在库：后端读 original，保真且结果带 key',
    }
  }
  if (!longSide) {
    // 尺寸未知：不冒险多传一次，按本地处理。调用方本应在导出前先 getImageInfo。
    return {
      mode: 'local',
      needUpload: false,
      longSide: 0,
      reason: '尺寸未知（调用方应先取尺寸）：按本地处理，不增加上传',
    }
  }
  if (longSide <= maxSide) {
    return {
      mode: 'local',
      needUpload: false,
      longSide,
      reason: `本地图 ${longSide}px ≤ Canvas 上限 ${maxSide}px：本地更快且无质量损失`,
    }
  }
  return {
    mode: 'backend',
    needUpload: true,
    longSide,
    reason: `本地图 ${longSide}px > Canvas 上限 ${maxSide}px：本地会被截断，须先上传再走后端`,
  }
}

// ============================================================
// P-073 / S1b：底部「确认回传」走「复用库内 key」还是「本地路径」
// ============================================================

export interface ConfirmReturnInput {
  /** 调用页是否提供了 onConfirmUploaded（没提供就只能回传本地路径） */
  hasCallback: boolean
  /** 当前图在库里的 key 是否非空 */
  hasKey: boolean
  /** 该 key 是否本次处理新产出（打开已有图 / 后端原样返回均为 false） */
  fresh: boolean
  /** currentRef.src === currentSrc：漏走 applyImage 的写法会被这条挡下 */
  srcMatches: boolean
  /** cropOnly 且实时框尚未应用（底部按钮本身要按框裁一刀） */
  pendingCrop: boolean
}

export interface ConfirmReturnPlan {
  mode: 'reuse-key' | 'local-path'
  reason: string
}

/**
 * 决定 handleConfirm 的出口。
 *
 * 旧实现一律 `onConfirm(本地路径)`，调用页再 `uploadImage` 二次上传 —— 上传的是
 * display 档（≤1600）甚至 1365 的本地 Canvas 重绘，后端刚产出的高分 original
 * 当场被覆盖。S1a 只修好「保存图片」，这条出口得单独补（P-073 R8）。
 *
 * ⚠️ 五条串联否决，**任何一条不满足都退回老路径**：宁可多传一次，也绝不
 *    「旧 key 配新图」或「把用户画的裁剪框丢掉」。
 */
export function planConfirmReturn(input: ConfirmReturnInput): ConfirmReturnPlan {
  const v = input || ({} as ConfirmReturnInput)
  if (v.pendingCrop) {
    return { mode: 'local-path', reason: 'cropOnly 还有未应用的实时框：必须按框导出，不能回传整图 key' }
  }
  if (!v.hasCallback) {
    return { mode: 'local-path', reason: '调用页未提供 onConfirmUploaded（如本地合成页需要可上传的本地文件）' }
  }
  if (!v.hasKey) {
    return { mode: 'local-path', reason: '当前图不在库里（本地图 / 已被本地 Canvas 加工）' }
  }
  if (!v.fresh) {
    return { mode: 'local-path', reason: 'key 不是本次新产出的成品（打开已有图 / 原样返回）' }
  }
  if (!v.srcMatches) {
    return { mode: 'local-path', reason: 'src 与 ref 不一致：key 可能配错图，退回重传' }
  }
  return { mode: 'reuse-key', reason: '后端本次新产出的图已在库：直接回传 key，调用页不再二次上传' }
}

// ============================================================
// P-073 §五/§七：灰度开关 editorBackendExport（默认 on）
// P-073 §3.4：S3 基础模式确认走后端还是留在本地
// ============================================================

/** storage key。集中在这里，避免组件与运维文档各写一遍拼错（拼错只会「关不掉」，很难发现） */
export const EDITOR_BACKEND_EXPORT_KEY = 'gk_flag_editor_backend_export'

/**
 * P-073 §五/§七 白纸黑字：**默认 on**。
 * 关闭即回到「本地 Canvas 导出 + 重新上传」，后端无需回滚（无新增接口）。
 */
export const EDITOR_BACKEND_EXPORT_DEFAULT = true

/**
 * 只认真正的 boolean；脏值（字符串 'true' / 数字 1 / 空串）一律回落默认。
 * 与 `src/utils/filter-memory.ts::pickRememberedFlag` 同口径，但单独留一份供 verify 真跑
 * （highres-export.ts 是零依赖单文件，不能反过来 import Taro 侧的工具）。
 */
export function resolveBackendExportFlag(raw: unknown, fallback: boolean = EDITOR_BACKEND_EXPORT_DEFAULT): boolean {
  return typeof raw === 'boolean' ? raw : fallback
}

/** 效果面板里的画面模式（`hd` = 高清扩展，单独走 sr_scale=2） */
export type EnhanceMode = 'original' | 'enhance' | 'brighten' | 'gray' | 'bw' | 'hd'
/** 后端 `enhance_preset` 接受的四个基础档（normalizeEnhancePreset 全部支持） */
export type BackendPreset = 'enhance' | 'brighten' | 'gray' | 'bw'
const BACKEND_PRESETS: readonly string[] = ['enhance', 'brighten', 'gray', 'bw']

export interface PresetConfirmInput {
  /** 面板当前选中的模式 */
  mode: EnhanceMode
  /** 灰度开关；false = 完全回到现状 */
  backendEnabled: boolean
  /**
   * 是否持有「原始底稿」`enhanceBase`。
   * 🔴 没有底稿时绝不能把当前主图送后端：主图是 `pickEnhanceModeLocal` 产出的
   *    **1365 本地预览**，拿它当输入等于把低分永久固化，比不改还糟。
   */
  hasBase: boolean
}

export interface PresetConfirmPlan {
  /** backend = 调后端 enhance；local = 本地预览即成品；none = 本函数不接管 */
  action: 'backend' | 'local' | 'none'
  preset: BackendPreset | null
  reason: string
}

/**
 * S3：效果面板点「确定」时，基础画面模式该走哪条路。
 *
 * 旧实现（S3 之前）：主图就是 `pickEnhanceModeLocal` 的 1365 本地 Canvas 重绘，
 * `applyImage(out, null)` 把 key 置空 ⇒ 保存/确认时重新上传，**落库长边恒 1365**（G4 未达成）。
 * 新实现：`sr_scale=1` + `enhance_preset=<mode>` 送后端，以 `enhanceBase` 原始底稿为源，
 * 后端 ingest 后返回 key，S1a/S1b 直接复用 ⇒ 输出长边 == 输入长边。
 *
 * ⚠️ 四条否决，任何一条不满足都退回现状，绝不让用户「点了确定反而拿到更差的图」。
 */
export function planPresetConfirm(input: PresetConfirmInput): PresetConfirmPlan {
  const v = input || ({} as PresetConfirmInput)
  if (v.mode === 'hd') {
    return { action: 'none', preset: null, reason: '高清扩展：由 runEnhance 走 sr_scale=2 超分路径，不归 S3 管' }
  }
  if (v.mode === 'original') {
    return { action: 'none', preset: null, reason: '原图：只回到底稿，不做任何处理（P0-1「原图不超分」）' }
  }
  if (v.backendEnabled === false) {
    return { action: 'local', preset: null, reason: '灰度开关关闭：本地预览即成品，行为与 S3 之前完全一致' }
  }
  if (!v.hasBase) {
    return { action: 'local', preset: null, reason: '没有原始底稿：送 1365 本地预览当输入会把低分固化，必须退化' }
  }
  if (!BACKEND_PRESETS.includes(v.mode)) {
    return { action: 'local', preset: null, reason: `未知模式 ${String(v.mode)}：fail-closed 退回本地` }
  }
  return {
    action: 'backend',
    preset: v.mode as BackendPreset,
    reason: '基础模式确认走后端 enhance：sr_scale=1 保原尺寸，成品已入库带 key（G4）',
  }
}
