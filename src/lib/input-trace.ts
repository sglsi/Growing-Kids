import Taro from '@tarojs/taro'
import { BUILD_META } from '@/build-meta'

/**
 * 临时诊断模块（D-371 黑匣子，随下一开发版交付，诊断完成即撤）：
 * 之前 D-362~D-370 九轮真机「回车跳屏 / 切回键盘落点」修正全部只在源码因果链与模拟器层面成立，
 * 拿不到真机内部事件序列 ⇒ 盲改记盲改。本模块把关键事件以毫秒相对时间戳写入内存环形缓冲：
 *   - use-keyboard-avoid：真实 onScroll 序列、每一次 scrollTo/scrollBy 指令、reveal 计算、键盘高/占位；
 *   - use-symbol-dock：面板开/切回、切换单次校正每一拍、占位释放、聚焦/失焦/输入；
 *   - detail 页：原生输入框 focus/blur/input/linechange、页面 setData 的路径与大小、windowResize。
 * 约束：
 *   - 只 push 到内存数组，不写 storage、不设定时器、不触发 React state（悬浮面板自己按需轮询）；
 *   - 任何异常都静默吞掉，⛔ 不得影响业务逻辑与性能（单条 JSON 序列化失败即忽略）；
 *   - trace 面板按钮由详情页挂载，打开后显示文本并可一键复制（思傅真机回传用）。
 */
const MAX_EVENTS = 800
const events: string[] = []
let epoch = Date.now()

export function traceReset(): void {
  events.length = 0
  epoch = Date.now()
}

export function trace(tag: string, data?: unknown): void {
  try {
    if (events.length >= MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS + 1)
    const dt = Date.now() - epoch
    let payload = ''
    if (data !== undefined) {
      try {
        payload = ' ' + JSON.stringify(data)
      } catch {
        payload = ' [unserializable]'
      }
      if (payload.length > 360) payload = payload.slice(0, 360) + '…'
    }
    events.push(`${dt} ${tag}${payload}`)
  } catch {
    /* 诊断失败绝不抛 */
  }
}

export function traceCopyText(): string {
  let head = `# gk-trace ${BUILD_META.label} | events=${events.length}`
  try {
    const sys = Taro.getSystemInfoSync() as { platform?: string; SDKVersion?: string; model?: string }
    const wi = Taro.getWindowInfo?.() as { windowHeight?: number; screenHeight?: number } | undefined
    head = `# gk-trace ${BUILD_META.label} | ${sys?.platform || ''}/${sys?.model || ''} | SDK ${sys?.SDKVersion || ''} | wh=${Number(wi?.windowHeight) || 0}/${Number(wi?.screenHeight) || 0} | events=${events.length}`
  } catch { /* 忽略 */ }
  return head + '\n' + events.join('\n')
}
