/**
 * P-117（D-276）：新手首用三步条的**本机存储读写**（薄封装；规则全在 `lib/onboarding.ts`）。
 *
 * 只写本地 Storage，不触网、不上报、不随账号同步；Storage 写失败只影响本次新手条，
 * 绝不抛错打断主流程（M11 引导可、门槛禁）。
 */
import Taro from '@tarojs/taro'
import {
  ONBOARDING_KEY,
  normalizeOnboarding,
  withDismissed,
  withDone,
  withReset,
  withSeen,
  type OnboardStepId,
  type OnboardingState,
} from './onboarding'

export function readOnboarding(): OnboardingState {
  try {
    return normalizeOnboarding(Taro.getStorageSync(ONBOARDING_KEY))
  } catch {
    return normalizeOnboarding(null)
  }
}

function save(state: OnboardingState): OnboardingState {
  try {
    Taro.setStorageSync(ONBOARDING_KEY, state)
  } catch {
    /* 存不了只在本页生效，不影响任何主流程 */
  }
  return state
}

/** 记一步完成；已完成且非导出时跳过写入 */
export function markOnboardingDone(step: OnboardStepId): OnboardingState {
  const cur = readOnboarding()
  const next = withDone(cur, step)
  if (next === cur) return cur
  return save(next)
}

export function markOnboardingSeen(): OnboardingState {
  return save(withSeen(readOnboarding()))
}

export function dismissOnboarding(): OnboardingState {
  return save(withDismissed(readOnboarding()))
}

/** 「重新显示新手上路」：清进度 + 解除关闭 + 强制再显示一次 */
export function resetOnboarding(): OnboardingState {
  return save(withReset())
}
