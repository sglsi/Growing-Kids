/**
 * D-289 / P-130：首页「最近题目」删除后的滚动保持（纯计算，页面只负责量 rect 与写回）。
 *
 * 🔴 为什么 D-076 的旧补偿会把人送回顶端（三处叠加，2026-12-20 模拟器实测 + 代码复核）：
 *  0. **真根因：受控 `scrollTop` state 长期停在 0**。用户滚动只写 scrollRef、不回写 state；
 *     Taro 的 `scroll-top="{{i.p32}}"` 在页面移除子节点（关操作面板/确认删除/列表项删除）时
 *     会把旧的 0 重新下发给原生 scroll-view ⇒ 删除流程还没走到快照，位置就已经被打回 0
 *     （实测：滚到 150 → 仅点开再取消面板就归 0）。✅ 页面侧 onScroll 防抖同步 state 修复。
 *  1. **受控 `ScrollView` 在 children（列表项）变化时会把 native scrollTop 打回 0**
 *     （D-081 已在识别页记录同一行为；本轮模拟器实测：删除前 scrollTop=700，列表更新瞬间变成 0）。
 *     旧补偿在重渲染后的 `useEffect` 里延时 60ms 才读 `scrollRef.current` 算目标，
 *     此时 `scrollRef` 可能已被重置触发的 `onScroll` 写成 0 ⇒ `target = max(0, 0 - px) = 0`
 *     ⇒ 删除后永远回顶端。
 *  2. **旧公式对每个被删项"一律扣高度"**：删一条当前可见的题也扣（scrollTop < 卡片高时直接 clamp 0），
 *     批量选择时多选高度合计更容易超过 scrollTop ⇒ 同样打回顶端；而且被删项在视口下方时
 *     根本不该扣（扣了反而把视口往上拽）。
 *
 * ✅ 现在的口径（本文件纯函数，可被门禁真值表直跑）：
 *  - 删除前先快照**原生** scrollTop + scroll-view 顶 + 列表各项 rect（不读之后会被重置的 scrollRef）。
 *  - 只扣「顶部已经滚出视口上沿」的被删项（`rect.top < viewportTop`）：只有它们消失才会让
 *    当前视口里的内容整体上移；删可见项/下方项时 scrollTop 保持不动（下方内容自然上移填补）。
 *  - 每个上方被删项带自己的卡片间距（最近题目区 `space-y-3` = 12px；列表首项没有上间距，不扣）。
 *  - 有上方被删项时，优先锚定「删除前视口上沿起第一条幸存项」的视觉偏移（重排后按它的当前位置
 *    回算目标），可吸收批量选择退出后卡片宽度变化带来的换行/高度变化；否则用快照 fallback 目标。
 *  - 写回后必须查询原生 scrollOffset 闭环校验（受控值相同不触发滚动、重置可能后到），
 *    连续稳定才算完；用户一触摸立即让步（页面负责取消）。
 */

/** 最近题目列表 `space-y-3` 的卡片间距（px，实测 0.75rem = 12px） */
export const LIST_ITEM_GAP_PX = 12

/** 视为「已到目标」的容差（px） */
export const SCROLL_FIX_TOLERANCE_PX = 2
/** 连续多少次校验都在容差内才收工（防重置晚到） */
export const SCROLL_FIX_STABLE_ROUNDS = 2
/** 最多重写几次（每次 = 双帧写入 + 校验），兜底防死循环 */
export const SCROLL_FIX_MAX_TRIES = 6

/** 判定「在视口上沿之上」时允许的亚像素误差（px） */
const ABOVE_EPS = 0.5

export interface ScrollItemRect {
  id: string
  /** 相对页面视口 top（boundingClientRect().top，px） */
  top: number
  height: number
}

export interface DeleteScrollPlan {
  /** 视口上沿之上的被删项总高度（含间距；0 = 无需补偿，保持原 scrollTop） */
  removedAbovePx: number
  /** 无锚点时的目标滚动位（max(0, round(scrollTop - removedAbovePx))） */
  fallbackTarget: number
  /** 有上方删除项时锚定的幸存项 id（删除前视口上沿起第一条幸存项）；无则 null */
  anchorId: string | null
  /** 锚定项删除前的视觉偏移（rect.top - viewportTop，px） */
  anchorOffset: number
}

/**
 * 删除前快照 → 删除后的滚动计划。
 * @param scrollTop 删除前原生 scrollTop（不是删除后的 scrollRef）
 * @param viewportTop scroll-view 容器的 boundingClientRect().top
 * @param rects 删除前列表各项 rect（按渲染顺序，含将被删的项）
 * @param deletingIds 本次要删除的条目 id
 * @param gap 卡片间距，默认 LIST_ITEM_GAP_PX
 */
export function planDeleteScroll(input: {
  scrollTop: number
  viewportTop: number
  rects: ScrollItemRect[]
  deletingIds: string[]
  gap?: number
}): DeleteScrollPlan {
  const gap = input.gap ?? LIST_ITEM_GAP_PX
  const scrollTop = Number.isFinite(input.scrollTop) ? Math.max(0, input.scrollTop) : 0
  const viewportTop = Number.isFinite(input.viewportTop) ? input.viewportTop : 0
  const deleting = new Set(input.deletingIds)

  let removedAbovePx = 0
  let anchorId: string | null = null
  let anchorOffset = 0
  let anchorFound = false

  for (let i = 0; i < input.rects.length; i++) {
    const r = input.rects[i]
    if (!r || !(r.height > 0) || !Number.isFinite(r.top)) continue
    if (deleting.has(r.id)) {
      if (r.top < viewportTop - ABOVE_EPS) {
        // 列表首项（i === 0）没有 margin-top；其余项的上间距随该项一起消失
        removedAbovePx += r.height + (i === 0 ? 0 : gap)
      }
      continue
    }
    if (!anchorFound && r.top >= viewportTop - ABOVE_EPS) {
      anchorFound = true
      anchorId = r.id
      anchorOffset = r.top - viewportTop
    }
  }

  const fallbackTarget = Math.max(0, Math.round(scrollTop - removedAbovePx))
  return {
    removedAbovePx,
    fallbackTarget,
    // 删除可见项/下方项（removedAbovePx=0）不锚定：保持当前 scrollTop 即标准列表行为
    anchorId: removedAbovePx > 0 && anchorFound ? anchorId : null,
    anchorOffset: removedAbovePx > 0 && anchorFound ? anchorOffset : 0,
  }
}

/**
 * 重排后按锚点回算目标滚动位：
 * 让锚定项保持在删除前的视觉偏移（`anchorOffsetBefore`）。
 * @param curScrollTop 当前原生 scrollTop（可能是 0 = 已被重置，也可能是写入后的值）
 * @param anchorOffsetNow 当前锚定项的视觉偏移（rect.top - viewportTop）
 * @param anchorOffsetBefore 删除前记录的视觉偏移
 */
export function targetFromAnchor(curScrollTop: number, anchorOffsetNow: number, anchorOffsetBefore: number): number {
  const base = Number.isFinite(curScrollTop) ? curScrollTop : 0
  if (!Number.isFinite(anchorOffsetNow) || !Number.isFinite(anchorOffsetBefore)) {
    return Math.max(0, Math.round(base))
  }
  const delta = anchorOffsetNow - anchorOffsetBefore
  return Math.max(0, Math.round(base + delta))
}

export type ScrollFixDecision = 'stay' | 'write' | 'done'

/**
 * 校验一轮后的下一步：
 * - `stay`：已在目标容差内，继续下一轮校验（防重置晚到，连续 STABLE_ROUNDS 轮才收工）
 * - `write`：偏离目标（被重置/未生效），重写目标
 * - `done`：收工（已稳定，或重写次数用尽——尊重现状不跟用户抢）
 */
export function decideScrollFix(actual: number, target: number, stable: number, tries: number): ScrollFixDecision {
  const ok = Number.isFinite(actual) && Math.abs(actual - target) <= SCROLL_FIX_TOLERANCE_PX
  if (ok) {
    if (stable + 1 >= SCROLL_FIX_STABLE_ROUNDS || tries >= SCROLL_FIX_MAX_TRIES) return 'done'
    return 'stay'
  }
  if (tries >= SCROLL_FIX_MAX_TRIES) return 'done'
  return 'write'
}
