/**
 * 「离开前确认」—— 思傅 2026-11-21 14:24：裁剪时左滑被系统判成返回，正在做的事被中断。
 *
 * 🔴 平台事实（别指望更多，也别对用户过度承诺）：
 *   1. 页面配置 `disableSwipeBack` 自微信 **7.0.5 起失效**（官方 2019-05-31 公告），
 *      现在只在「多端应用」里还有效 ⇒ 纯小程序**没有**任何配置能关掉边缘返回手势。
 *   2. `wx.enableAlertBeforeUnload` **仅 Android 生效**，且只拦「点左上角返回」，
 *      iOS 侧滑返回完全绕过它（社区与文档一致）；
 *      弹窗样式/按钮文案都不可定制，回调里也不能跑业务逻辑。
 *
 * 所以本模块的定位是「**能拦的那一端就拦一刀**」，拦住 Android 的返回误触；
 * iOS 那一端由 `op-draft.ts` 的草稿续接兜底（回来还在），不假装拦得住。
 */

import Taro from '@tarojs/taro'

type AnyTaro = typeof Taro & {
  enableAlertBeforeUnload?: (o: { message: string }) => void
  disableAlertBeforeUnload?: () => void
}

/** 当前是否已挂上拦截（避免重复 enable 造成弹窗叠加） */
let guarded = false

/**
 * 开关离开前确认。
 * @param on      是否有"离开会丢"的未保存内容
 * @param message 弹窗正文（系统样式，不能定制按钮）
 */
export function setLeaveGuard(on: boolean, message = '还有没保存的内容，确定离开？'): void {
  const t = Taro as AnyTaro
  try {
    if (on) {
      if (guarded) return
      if (typeof t.enableAlertBeforeUnload !== 'function') return
      t.enableAlertBeforeUnload({ message })
      guarded = true
    } else {
      if (!guarded) return
      if (typeof t.disableAlertBeforeUnload !== 'function') return
      t.disableAlertBeforeUnload()
      guarded = false
    }
  } catch (e) {
    // 老基础库/其它端没有这个 API：静默跳过，绝不能让守卫本身把页面搞崩
    console.warn('[leave-guard] 离开确认不可用（已忽略）', e)
  }
}

/** 平台能力自述（给文档/调试用，不参与判断） */
export function leaveGuardCapability(): 'android-only' {
  return 'android-only'
}
