// ============================================================================
// 🔴 D-292：像素引擎版本握手（前端判定，纯函数）
//
// 背景（2026-12-20 思傅实测）：图片编辑器预览用的是新统一引擎（本地 Canvas），
// 点「确定」后后端用生产 `dist/shared/preset-pixels.js`（仍是旧引擎）重算，
// 预览好、成品差；拖一下强度走本地重算又恢复。根因是前端无法知道后端用的是哪版引擎。
//
// 约定：
//  · 前端 shared 请求带 `preset_engine_version = PRESET_ENGINE_VERSION`
//  · 后端 `enhance` 在 `debug` 里回报 `presetEngine`（shared/legacy）与
//    `presetEngineVersion`（本端 PRESET_ENGINE_VERSION）
//  · 只有**两者都与本机一致**才采用后端成品；不一致（含旧后端缺字段）⇒ 丢弃成品、
//    回退本机同一份引擎重算并提示用户（见 image-editor.tsx）。
//
// ⛔ 不得把「缺字段」当成一致（旧后端正是缺字段的情形）；⛔ 不得静默采用版本不明的成品。
// ============================================================================

export interface PresetEngineDebugLike {
  presetEngine?: unknown
  presetEngineVersion?: unknown
}

/**
 * 后端返回的 debug 是否与前端当前像素引擎同版（必须 shared + 版本号逐字相等）。
 * @param debug 后端 `ImageProcessResult.debug`
 * @param expected 前端 `PRESET_ENGINE_VERSION`
 */
export function isPresetEngineMatch(
  debug: PresetEngineDebugLike | undefined | null,
  expected: string,
): boolean {
  return debug?.presetEngine === 'shared' && debug?.presetEngineVersion === expected
}

/** 版本不一致回退本机处理时的提示文案（面客口径，不露算法/版本号/阈值） */
export function fallbackNoticeFor(isHd: boolean): string {
  return isHd
    ? '服务端的图片处理组件与当前版本不一致，高清扩展未完成，已改用本机处理结果（未放大）。'
    : '服务端的图片处理组件与当前版本不一致，为保持与预览效果一致，已改用本机处理结果。'
}
