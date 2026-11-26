// D-150 / P-062 · 拍照后默认画面档（两端统一，无平台分叉）
//
// 思傅 2026-11-24 定调：参考扫描 App / 国标只是「提升图片质量与体验」的手段，
// 不是要完成指标本身。拍照后画面质量的处理要求 **iOS 与安卓必须一致**——
// 之前只在 iOS 试，是因为当时还没衡量安卓的增亮效果；最终统一到两端一致。
//
// 因此本文件 **不再做任何平台判断**（已从 D-143 平台分叉台账移除）：
// 两端进效果面板都默认增亮预览、都走同一条「单图 / 不放大 / 保色」确认路径。
// 若将来两端效果确实无法一致，按思傅口径「两边都不做」——删除这里的默认增亮即可。
//
// ⚠️ 只决定「默认档」和「确认时是否走保色原尺寸路径」，不改共享保存 payload、
//    时间解析、判定层或阈值。

/** 两端统一的默认画面档：增亮（背景白、文字黑的洁净观感） */
export const CAMERA_DEFAULT_PRESET = 'brighten' as const

/** 进编辑器/效果面板时的默认档：两端一致 = 增亮 */
export function cameraDefaultPreset(): 'brighten' {
  return CAMERA_DEFAULT_PRESET
}

/**
 * 确认时是否走「增亮保色原尺寸」路径。
 * 两端一致，只看当前档是否为 brighten，不再看平台。
 */
export function shouldUseBrightenFullRes(preset: string): boolean {
  return preset === CAMERA_DEFAULT_PRESET
}
