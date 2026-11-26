/**
 * 边缘返回手势识别（D-144）—— 用来区分「主动退出」与「误滑退出」。
 *
 * 背景（思傅 2026-11-23）：
 *   「点左上角退出、或点提示里的确定之后，再次进入还会显示上次的处理内容；
 *    只有非正常退出、或正在编辑时被中断，才需要恢复」。
 *
 * 平台事实（与 lib/leave-guard.ts 同一套结论，别重复查）：
 *   1. iOS 侧滑返回没有任何 JS 回调，`enableAlertBeforeUnload` 只在安卓生效；
 *   2. 页面卸载（组件 unmount）能同时覆盖「点左上角返回」「安卓确认离开」「iOS 侧滑」，
 *      但**无法**从卸载事件本身看出是哪一种；
 *   3. 崩溃/进程被杀 **不会**触发卸载 ⇒ 「有草稿但没卸载过」就是非正常退出。
 *
 * 所以在页面根节点上被动记录「贴着左边缘滑动」的痕迹：
 *   - 卸载时 1.5s 内存在这种痕迹 ⇒ 判为误滑（保留草稿，回到 D-125 的兜底）；
 *   - 否则 ⇒ 判为主动退出（清草稿，下次进来干净）。
 *
 * 判错的方向是「保留」而不是「清掉」：点左上角是原生导航栏，页面收不到触摸事件，
 * 不会被误判成滑动；反过来，极少数正常退出前刚好蹭到左边缘，最多是多恢复一次，
 * 不会丢用户已经做过的活。
 */

import { useRef } from 'react'

/** 起手判定：距屏幕左边 ≤ 24px（与 image-editor 的边缘安全带同一口径） */
const EDGE_PX = 24
/** 右移 ≥ 8px 且以水平位移为主 ⇒ 认为是在做返回手势 */
const DRAG_PX = 8
/** 卸载前多久内出现边缘手势才算误滑 */
const WINDOW_MS = 1500

/**
 * 只取需要的字段，避免和 Taro 事件类型版本耦合。
 * 入参声明成 `unknown`：Taro 的 ScrollView 把触摸回调声明为 `CommonEventFunction`，
 * 用具体形状（只有可选字段）去接会撞 TS 的 weak-type 检查；在函数内部再narrow。
 */
interface TouchPoint {
  clientX?: number
  clientY?: number
}
interface TouchEventLike {
  touches?: TouchPoint[]
}

const touchesOf = (e: unknown): TouchPoint[] => {
  const t = (e as TouchEventLike | null | undefined)?.touches
  return Array.isArray(t) ? t : []
}

export interface EdgeSwipeGuard {
  onTouchStart: (e: unknown) => void
  onTouchMove: (e: unknown) => void
  onTouchEnd: () => void
  /** 卸载时调用：刚才是否发生了边缘滑动（true ⇒ 判为误滑，不要清草稿） */
  isAccidentalExit: (windowMs?: number) => boolean
}

export function useEdgeSwipeGuard(): EdgeSwipeGuard {
  const startRef = useRef<{ x: number; y: number } | null>(null)
  const lastGestureAtRef = useRef(0)

  const onTouchStart = (e: unknown) => {
    const t = touchesOf(e)[0]
    if (!t || typeof t.clientX !== 'number') return
    startRef.current = { x: t.clientX, y: t.clientY || 0 }
    // 贴边按下本身就记一笔：原生手势可能在 JS 收到 touchmove 之前就接管，
    // 只靠 move 会漏判（漏判＝清掉草稿，那是会丢用户活的方向）。
    if (t.clientX <= EDGE_PX) lastGestureAtRef.current = Date.now()
  }

  const onTouchMove = (e: unknown) => {
    const s = startRef.current
    const t = touchesOf(e)[0]
    if (!s || !t || typeof t.clientX !== 'number') return
    if (s.x > EDGE_PX) return
    const dx = t.clientX - s.x
    const dy = Math.abs((t.clientY || 0) - s.y)
    if (dx >= DRAG_PX && dx > dy) lastGestureAtRef.current = Date.now()
  }

  const onTouchEnd = () => {
    startRef.current = null
  }

  const isAccidentalExit = (windowMs = WINDOW_MS) => Date.now() - lastGestureAtRef.current <= windowMs

  return { onTouchStart, onTouchMove, onTouchEnd, isAccidentalExit }
}
