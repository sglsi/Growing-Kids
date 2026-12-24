/**
 * D-288 / P-129：录入页「功能切换」的纯决策（零依赖，可离线实证）。
 *
 * 场景（思傅 2026-12-20）：用户从首页进录入页默认停在「快速录入」，拍照进到
 * 「裁剪与调整」才发现其实想用的是「自动分题」；旧流程要退出编辑器 → 切功能 →
 * 重新拍照/重选图。现在两个入口都按「同一张图跟着走」处理：
 *
 * 1) 编辑器里的功能切换条（显式切换）：语义是**带走**——来源功能的图与未保存的
 *    识别结果清掉，同一张图只保留在目标功能里（避免两个功能各存一遍）；
 * 2) 页面顶部分段 Tab（浏览切换）：语义是**借用**——只在目标功能还没图时把当前图
 *    接上去，目标功能已有内容不动（⛔ 覆盖已有工作）；来源功能保留（切 Tab 是浏览
 *    意图，不丢用户已有内容）。
 *
 * 这里只做「该不该带、带哪张、清哪边」的判定，不碰 React 状态 / Taro / 网络。
 */

/** 三个可切换的录入功能（与 recognize 页 paper / auto / split 同值；导入文档不参与"带图"）。 */
export type FlowMode = 'paper' | 'auto' | 'split'

/** 会打开「裁剪与调整」整图编辑器的两个来源功能（题答同传的选图不走整图编辑器）。 */
export type EditorFlowSlot = 'paper' | 'auto'

/** 编辑器内显式切换：同功能返回 null（点了不做事、不发请求）；否则给出要清哪边的图。 */
export function planEditorFlowSwitch(
  from: EditorFlowSlot,
  next: FlowMode,
): { clearPaper: boolean; clearAuto: boolean } | null {
  if (from === next) return null
  return { clearPaper: from === 'paper', clearAuto: from === 'auto' }
}

/** 页面顶部 Tab 切换时「借用」当前图的结果（null = 不借用，只切页面）。 */
export type ModeTabCarry =
  | { kind: 'auto-from-paper'; source: 'paper' }
  | { kind: 'split-from-paper'; source: 'paper' }
  | { kind: 'split-from-auto'; source: 'auto' }
  | { kind: 'paper-from-auto'; source: 'auto' }
  | null

export interface ModeTabCarryState {
  /** 当前所在模式（切之前） */
  mode: string
  /** 目标模式（要切到哪） */
  next: string
  /** 快速录入已选的图（本地路径；空 = 没图） */
  paperImage: string
  /** 自动分题已有来源页数（0 = 没图） */
  autoPages: number
  /** 题答同传已有来源页数（0 = 没图） */
  boardPages: number
  /** 自动分题当前页本机图（本地路径；空 = 没图） */
  autoImage: string
}

/**
 * 顶部 Tab 切换时是否需要把当前图借给目标功能（严格按「从哪个功能切到哪个功能」判定）：
 *  - 快速录入有图 → 自动分题（且自动分题还没图）：沿用并直接开始分题；
 *  - 快速录入有图 → 题答同传（且题答同传还没有来源页）：上传作为来源页；
 *  - 自动分题有图 → 快速录入（且快速录入还没图）：沿用当前页图；
 *  - 自动分题有图 → 题答同传（且题答同传还没有来源页）：上传当前页图作为来源页。
 * 目标功能已有内容、或来源没图、或其它方向（导入文档、题答同传的云端来源页）⇒ null（只切页面）。
 */
export function planModeTabCarry(s: ModeTabCarryState): ModeTabCarry {
  if (s.mode === s.next) return null
  if (s.mode === 'paper' && s.next === 'auto' && s.autoPages === 0 && !!s.paperImage) {
    return { kind: 'auto-from-paper', source: 'paper' }
  }
  if (s.mode === 'paper' && s.next === 'split' && s.boardPages === 0 && !!s.paperImage) {
    return { kind: 'split-from-paper', source: 'paper' }
  }
  if (s.mode === 'auto' && s.next === 'paper' && !s.paperImage && s.autoPages > 0 && !!s.autoImage) {
    return { kind: 'paper-from-auto', source: 'auto' }
  }
  if (s.mode === 'auto' && s.next === 'split' && s.boardPages === 0 && !!s.autoImage) {
    return { kind: 'split-from-auto', source: 'auto' }
  }
  return null
}
