import { hooks } from '@tarojs/shared'

/**
 * Taro 4.1.9 `removeAttribute` 序列化默认把被移除的属性值写成 `''`（空字符串）下发原生组件。
 * 对 `<textarea>` 的规范属性造成确定性破坏：
 * - `cursor`：移除时下发 `cursor: ''` → iOS 解析为 0，光标被拨到文本开头；D-355 曾直接丢掉这次
 *   移除，结果原生保留上一次定位值同样会在下次聚焦生效 —— 正确做法是回落到官方默认 `-1`
 *   （`cursor` 文档默认 -1 = 不指定 focus 时的光标位置），既清掉旧定位又不产生空串；
 * - `focus`：移除时下发 `focus: ''` → 非标准布尔值，iOS 原生 focus 状态机紊乱，回焦边沿不可靠。
 *   `hold-keyboard` 同理，统一改成布尔 `false`。
 */

export function normalizeAttrName(name: string): string {
  return String(name || '').toLowerCase().replace(/-/g, '')
}

/** 对移除时默认下发空串的属性，返回应下发的规范值；不处理则返回 undefined */
export function normalizeRemoveAttrValue(attrName: string, currentValue: unknown): unknown {
  const norm = normalizeAttrName(attrName)
  if (norm === 'cursor' && currentValue === '') return -1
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
  hooks.tap('modifyRmAttrPayload', (_element: unknown, attrName: string, payload: { path?: string; value?: unknown }) => {
    const nextVal = normalizeRemoveAttrValue(attrName, payload?.value)
    if (nextVal !== undefined && payload) payload.value = nextVal
  })
}
