// 模块 108：D-150 / P-062 拍照增亮（两端统一 · 单图 · 不放大 · 保色 · 质量二选一）
//
// 思傅 2026-11-24 二次定调，撤销 D-149 的三处方向：
//   ① iOS 分叉 → 两端统一（若两端效果不一致则两边都不做）；
//   ② multi_modes 一次五图 → 单图（用户增长后算力吃紧，不可取）；
//   ③ 系统主动放大 → scale=1 原尺寸（缩图是行业共识，2/3/4 不主动进行）。
// 参考扫描 App / 国标只是提升图片质量与体验的手段，不是要完成指标本身。
//
// 本模块锁八条不变量：
//   C1 camera-enhance.ts 两端统一、无平台判断（已从 M102 台账移除）；
//   C2 两端进效果面板都默认增亮且自动出本地预览；
//   C3 两端增亮「确定」走后端单图 enhance_preset=brighten + sr_scale=1，不走五图/不放大；
//   C4 后端契约 sr_scale 接受 1，scale=1 不放大且 brighten 保色；
//   C5 原图副本保留 + 可见切回入口（GB/T 33870 保留原始图像）；
//   C6 主图回填用 data.url 单图，不再从 modes 五图里挑；
//   C7 Q2 质量不达标（ocrFallback）弹「重新录入 / 保持现状」二选一，不露数字；
//   C8 P0 不宣称红线：面客源码无「符合国标 / 误判归零 / 命中提升」等表述。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M108', 'D-150 两端统一增亮 / 单图不放大 / 质量二选一')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

m.test('C1 增亮默认档两端统一，camera-enhance.ts 无平台判断', (c) => {
  const helper = read('src/lib/camera-enhance.ts')
  c.ok(/export const CAMERA_DEFAULT_PRESET = 'brighten' as const/.test(helper), '两端统一默认档必须是 brighten')
  c.ok(/export function cameraDefaultPreset\(\): 'brighten'/.test(helper), '默认档函数两端一致返回 brighten')
  c.ok(!/getPlatform|platform|TARO_ENV|getEnv|IOS_CAMERA|ANDROID_CAMERA/.test(helper),
    '不得残留任何平台分叉或 iOS/安卓双常量')
  const editor = read('src/components/image-editor.tsx')
  c.ok(editor.includes("from '@/lib/camera-enhance'"), '编辑器必须引用集中 helper')
  c.ok(!/platform === 'ios'|platform === 'android'/.test(editor), '编辑器不许出现裸平台判断（M103 C5 同口径）')
  const m102 = read('server/scripts/verify/modules/102-d143-cross-platform-gates.mjs')
  c.ok(!m102.includes("'src/lib/camera-enhance.ts',"), '增亮已非平台分叉，须从 M102 台账移除')
})

m.test('C2 两端进效果面板都默认增亮 + 自动预览', (c) => {
  const editor = read('src/components/image-editor.tsx')
  const dispatch = editor.slice(editor.indexOf('const dispatchAi'), editor.indexOf('const pickEnhanceModeLocal'))
  c.ok(/const defaultPreset = cameraDefaultPreset\(\)/.test(dispatch), '打开面板先取统一默认档')
  c.ok(/if \(shouldUseBrightenFullRes\(defaultPreset\)\)/.test(dispatch), '增亮档走默认分支')
  c.ok(/setActivePreset\('brighten'\)/.test(dispatch) && /setSrPanelOpen\(true\)/.test(dispatch),
    '面板默认高亮增亮档')
  c.ok(/setTimeout\(\(\) => \{ void pickEnhanceModeLocal\(defaultPreset\) \}, 0\)/.test(dispatch),
    '必须自动生成洁净预览（两端用户一进来就看到效果）')
  c.ok(/useState<string>\(cameraDefaultPreset\(\)\)/.test(editor), '组件初始档位也按统一默认')
})

m.test('C3 增亮「确定」走单图 + 不放大 + 保色，不走五图', (c) => {
  const editor = read('src/components/image-editor.tsx')
  const confirm = editor.slice(editor.indexOf('const onConfirmEnhance'), editor.indexOf('return (\n    <View className="fixed'))
  // P-073 S3 / D-197：确认入口已收口到 planPresetConfirm（按 activeMode 决策）。
  // 旧版把 shouldUseBrightenFullRes(activePreset) 抢在最前面，默认档是 brighten ⇒
  // 点「高清扩展」时 hd 分支永远进不去；这里改为统一决策，brighten 仍是后端单图。
  c.ok(/planPresetConfirm\(\{/.test(confirm) && /mode: activePreset/.test(confirm),
    '确认入口按面板选中的 activePreset 统一决策（D-200 起当前档只有一个真源）')
  c.ok(/enhance_preset: preset/.test(confirm) && /brighten: '增亮'/.test(confirm),
    '后端预设由决策函数给出，增亮档仍是保色单图')
  c.ok(/sr_scale: 1/.test(confirm), '必须传 scale=1：不放大、原尺寸')
  c.ok(!/multi_modes/.test(confirm), '不得走 multi_modes（一次五张太耗算力）')
  c.ok(!/prefer_mode/.test(confirm), '单图不需要从 modes 里挑')
  c.ok(!/skip_editor_compress/.test(confirm), '不再跳过压缩（保持上传链路既有压缩，图片不增大）')
  c.ok(/gentle_fallback: true/.test(confirm), '失败走 D-131 说人话降级')
  c.ok(/enhanceBase \|\| currentSrc/.test(confirm), '必须传原始底稿：主图是 1365 本地预览，拿它当输入会把低分固化')
})

m.test('C4 后端契约 sr_scale 接受 1，scale=1 不放大 + brighten 保色', (c) => {
  const dto = read('server/src/image/image.types.ts')
  // 2026-11-30：x3/x4 取消 ⇒ 契约收窄为 1 | 2。本用例守的是「必须接受 1」，
  // 不是「必须接受 3/4」；上限收窄由 M143 B2 单独守。
  c.ok(/sr_scale\?: 1 \| 2\b/.test(dto), 'DTO 契约须接受 scale=1（且 2026-11-30 起只到 2）')
  const gate = read('server/src/image/sr-gate.ts')
  c.ok(/export type SrScale = 1 \| 2 \| 3 \| 4/.test(gate), 'SrScale 类型须含 1')
  const svc = read('server/src/image/image.service.ts')
  c.ok(/normalizeSrScale\(dto\.sr_scale\)/.test(svc),
    'service 须经 normalizeSrScale 归一（1 原样保留、不会回落成默认 2）')
  const sr = read('server/src/image/image-superres.ts')
  c.ok(/if \(scale === 1\) \{[\s\S]{0,80}lumaUp = Float32Array\.from\(Yn\)/.test(sr), 'scale=1 必须不放大（亮度原尺寸直用）')
  c.ok(/const neutral = preset === 'bw' \|\| preset === 'gray'/.test(sr), 'brighten 不能进中性化名单，否则丢彩色标注')
})

m.test('C5 原图副本保留 + 可见切回入口（GB/T 33870 保留原始图像）', (c) => {
  const editor = read('src/components/image-editor.tsx')
  // P-073 S3 / D-197：四档统一由 planPresetConfirm 决策，label/preset 不再是字面量 '增亮'，
  // 但「传原始底稿当 sourceOverride」这条不能丢（否则拿 1365 预览当输入）。
  const confirm = editor.slice(editor.indexOf('const onConfirmEnhance'), editor.indexOf('return (\n    <View className="fixed'))
  c.ok(/void handleAi\('enhance', label,[\s\S]{0,900}?false, enhanceBase \|\| currentSrc\)/.test(confirm),
    '确认时必须把原始底稿作为 sourceOverride 传入')
  c.ok(/enhance_preset: preset/.test(confirm) && /brighten: '增亮'/.test(confirm),
    '增亮档仍是后端单图保色路径（只是与其它三档共用同一个决策出口）')
  c.ok(/setEnhanceBase\(sourceOverride \|\| srcBefore\)/.test(editor), '底稿不能被本地预览图顶替')
  c.ok(editor.includes('切回原图（原始底稿已保留）'), '效果面板必须有可见的切回入口')
  c.ok(/onClick=\{\(\) => pickEnhanceModeLocal\('original'\)\}/.test(editor), '切回走既有 original 分支')
  const gentle = editor.slice(editor.indexOf('if (opts?.gentle_fallback)'))
  const modalText = (gentle.match(/title: '([^']+)'/)?.[1] || '') + ' '
    + (gentle.match(/content: '([^']+)'/)?.[1] || '')
  c.ok(/文字不易识别/.test(modalText) && /已保留原图/.test(modalText) && /可换更轻的处理/.test(modalText),
    'D-131 三件事齐全：不易识别→保留原图→换更轻处理')
  c.ok(!/阈值|一致性|识别率|OCR|HTTP|statusCode/.test(modalText), '用户可见降级提示不得露技术数字')
})

m.test('C6 主图回填用 data.url 单图，不再从 modes 五图里挑', (c) => {
  const editor = read('src/components/image-editor.tsx')
  c.ok(/const dl: any = await downloadWithTimeout\(data\.url, 30000\)/.test(editor),
    '主图回填必须用 data.url（单图成品）')
  c.ok(!/preferredUrl|opts\?\.prefer_mode/.test(editor), '不得残留 prefer_mode 五图挑选逻辑')
  c.ok(!/setModeThumbs\(modes\)/.test(editor), '确认后不再落地后端五模式缩略图')
})

m.test('C7 Q2 质量不达标弹「重新录入 / 保持现状」二选一，不露数字', (c) => {
  const editor = read('src/components/image-editor.tsx')
  // P-074 R2：判据从「只看 ocrFallback」收紧为「回退了原图 **且** 归因是 low-score」——
  // 超时/服务不可用也走同一个回退出口，那时劝用户重拍属于误归因（把服务端故障甩给照片）。
  c.ok(
    /const qualityFallback =[\s\S]{0,200}\.debug\?\.ocrFallback === true[\s\S]{0,160}'low-score'/.test(editor),
    '须用后端 debug.ocrFallback + 归因（ocrFailure=low-score）作为内部质量判定（不露给用户）',
  )
  c.ok(/debug\?\.ocrFailure/.test(editor), '归因字段须来自后端 debug.ocrFailure')
  c.ok(/notice\?\.title && qualityFallback/.test(editor), '二选一只在质量回退时触发')
  c.ok(/confirmText: '保持现状'/.test(editor) && /cancelText: '重新录入'/.test(editor),
    '必须给「重新录入 / 保持现状」两个选项')
  c.ok(/if \(!r\.confirm\) onCancel\(\)/.test(editor), '「重新录入」要退回上一步重拍/重选')
  const at = editor.indexOf('if (notice?.title && qualityFallback)')
  c.ok(at > 0, '须有二选一分支')
  c.ok(!/阈值|一致性分|识别率|score|0\.\d/.test(editor.slice(at, at + 400)), '用户可见文案不得露质量数字')
})

m.test('C8 P0 不宣称红线：面客源码无违规表述', (c) => {
  const illegal = /符合国标|通过国标|误判归零|命中提升|准确率\s*100\s*%|识别率\s*100\s*%/
  const files = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(tsx?|jsx?)$/.test(e.name)) files.push(p)
    }
  }
  walk(path.join(ROOT, 'src'))
  let hits = 0
  for (const f of files) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      const t = line.trim()
      if (t.startsWith('*') || t.startsWith('/*') || t.startsWith('//') || t.startsWith('{/*')) continue
      if (illegal.test(t)) { hits++; console.error(`  ⛔ ${path.relative(ROOT, f)}: ${t.slice(0, 80)}`) }
    }
  }
  c.ok(hits === 0, `面客源码违规宣称命中 ${hits} 处（应为 0）`)
})

export default m
