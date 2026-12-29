import { hooks } from '@tarojs/shared'

/**
 * Taro 4.1.9 `removeAttribute` 序列化默认把被移除的属性值写成 `''`（空字符串）下发原生组件。
 * 对 `<textarea>` 的两个原生属性造成确定性破坏：
 * - `cursor`：移除时下发 `cursor: ''` → iOS 解析为 0，光标被拨到文本开头（开始位置）；
 * - `focus`：移除时下发 `focus: ''` → 非标准布尔值，iOS 原生 focus 状态机紊乱，回焦边沿不可靠。
 */

export function normalizeAttrName(name: string): string {
  return String(name || '').toLowerCase().replace(/-/g, '')
}

/** 该属性的「移除」是否应当直接中断下发（cursor：绝不让原生收到空串光标，原生保留上次有效值即可） */
export function shouldInterruptRemoveAttr(attrName: string): boolean {
  return normalizeAttrName(attrName) === 'cursor'
}

/** 对移除时默认下发空串的布尔属性，返回应下发的布尔 false；不处理则返回 undefined */
export function normalizeRemoveAttrValue(attrName: string, currentValue: unknown): unknown {
  const norm = normalizeAttrName(attrName)
  if ((norm === 'focus' || norm === 'holdkeyboard') && currentValue === '') {
    return false
  }
  return undefined
}

let installed = false

/** 在应用入口（app.tsx）调用一次：注册 Taro 官方 hooks（模块级幂等，重复调用无副作用） */
export function installTaroAttrGuard(): void {
  if (installed) return
  installed = true
  hooks.tap('onRemoveAttribute', (_element: unknown, attrName: string): boolean => {
    return shouldInterruptRemoveAttr(attrName)
  })
  hooks.tap('modifyRmAttrPayload', (_element: unknown, attrName: string, payload: { path?: string; value?: unknown }) => {
    const nextVal = normalizeRemoveAttrValue(attrName, payload?.value)
    if (nextVal !== undefined && payload) payload.value = nextVal
  })
}
