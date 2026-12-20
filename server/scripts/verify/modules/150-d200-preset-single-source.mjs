// 模块 150：D-200 / P-077 图片编辑「预览 = 成品」——单一真源 / 滑杆分档 / 黑白改算法
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// 2026-12-01 真机取证（两份题库记录 + 像素指纹）证实三件事：
//   ① 同一档「增亮」，前端预览与后端成品是两套算法：预览去色且背景纯白（亮 90.96%、彩度 0），
//      后端保色、保留纸张黄（亮 86.20%、彩度 16.8），暗像素反升到 3 倍
//      ⇒ 用户看到「点确定后图变成另一个效果、有文字的地方背景变黑」。
//   ② 前端 `activeMode` 是死状态（全文件无 setActiveMode），恒为 'original'，
//      而「点确定」读的正是它 ⇒ 面板里选什么都写不进去。
//   ③ 四档共用一根滑杆（单一 `presetSlider`），切档不换值，重置四档一起归 0.5。
//
// 本模块锁住修复后的四条不发生回退：
//   Q1 全套做完再发版 → 单一真源 + 滑杆分档 + 后端同源 + 黑白改算法
//   Q2 滑杆透传后端 + 后端同口径落地（shared 引擎，可回滚到 legacy）
//   Q3 黑白按「文档最清晰」改效果（不再硬二值化）
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// 这里锁的是**代码契约 + 本地真跑**（真实函数、真实像素），不是真机结论。
// ⛔ 不得据 M150 通过宣称「真机已验证」「60s 已解决」「所有图都最清晰」。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M150', 'D-200 图片编辑预览=成品：单一真源 / 滑杆分档 / 后端同源 / 黑白改算法')

const ROOT = path.resolve(process.cwd(), '..')
const OUT = path.join(process.cwd(), '.tmp', 'verify-150')

const EDITOR = 'src/components/image-editor.tsx'
const FE_ENGINE = 'src/lib/preset-pixels.ts'
const FE_API = 'src/services/api.ts'
const BE_ENGINE = 'server/src/shared/preset-pixels.ts'
const BE_TYPES = 'server/src/image/image.types.ts'
const BE_SERVICE = 'server/src/image/image.service.ts'
const BE_COMPAT = 'server/src/image/image-compat.ts'
const BE_SR = 'server/src/image/image-superres.ts'
const SYNC = 'scripts/sync-preset-pixels.mjs'
const PROPOSAL = 'docs/design/method/proposals/P-077-图片编辑预览等于成品-单一像素引擎与滑杆分档.md'
const DECISION = 'docs/design/method/decision-log.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** 剥掉注释行，避免负向断言被「⛔ 不要写成 xxx」这类说明文字自己判红 */
const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

/** 现场转译 TS → CJS 以真跑纯函数（不依赖 dist 是否 build 过） */
function loadTs(rel, fileName) {
  const ts = createRequire(path.join(ROOT, 'package.json'))('typescript')
  const src = read(rel)
  const js = ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, fileName)
  fs.writeFileSync(file, js)
  return createRequire(path.join(ROOT, 'package.json'))(file)
}

m.test('A 单一真源：面板档位只有一个写入点', (c) => {
  const src = stripComments(read(EDITOR))
  c.ok(!/\bactiveMode\b/.test(src), 'image-editor 里不得再有 activeMode（它曾是恒为 original 的死状态）')
  c.ok(/activePreset/.test(src), 'activePreset 须为唯一当前档')
  // 旧的单值滑杆 state 必须消失，否则「拖一档四档全变」会回来
  c.ok(
    !/useState<[^>]*>\s*\(\s*PRESET_SLIDER_DEFAULT\s*\)/.test(src),
    '不得再有单一 presetSlider state（四档共用一根滑杆的根因）',
  )
  c.ok(/presetSliderByMode/.test(src), '滑杆须按档存储（presetSliderByMode）')
  c.ok(/const sliderFor\s*=/.test(src), '须有 sliderFor(preset) 取值函数')
  // 确认时按当前档取值，而不是笼统读一个全局值
  c.ok(/preset_slider:\s*sliderFor\(/.test(src), '确认请求的 preset_slider 须按当前档取值')
})

m.test('B 单一真源：前端不再自带一套像素实现', (c) => {
  const src = stripComments(read(EDITOR))
  c.ok(/from '@\/lib\/preset-pixels'/.test(src), 'image-editor 须引用 @/lib/preset-pixels')
  for (const fn of ['binarizeWhiteBgBlackInk', 'normalizeIllumination', 'applyDocumentCurve', 'sharpen3x3']) {
    c.ok(!new RegExp(`function ${fn}\\s*\\(`).test(src), `image-editor 不得再本地定义 ${fn}（两套实现必然漂移）`)
  }
  const fe = read(FE_ENGINE)
  c.ok(/sync-preset-pixels\.mjs 从/.test(fe) && /请勿手改/.test(fe), '前端副本须标注「生成，勿手改」')
  c.ok(/export function applyPresetPixels\s*\(/.test(fe) && /export const PRESET_GAMMA\b/.test(fe),
    'D-291：前端副本须含统一预设引擎 applyPresetPixels 与 PRESET_GAMMA 表（旧分叉函数已退场）')
})

m.test('C 双端零漂移：真源与副本逐字节一致', (c) => {
  try {
    execFileSync(process.execPath, [path.join(ROOT, SYNC), '--check'], { stdio: 'pipe' })
  } catch (e) {
    c.ok(false, `preset-pixels 双端不一致：${String(e.stderr || e.message).slice(0, 200)}（修复：pnpm preset:sync）`)
  }
  c.ok(fs.existsSync(path.join(ROOT, BE_ENGINE)), '真源 server/src/shared/preset-pixels.ts 须存在')
  c.ok(
    !/from '\.\.\/\.\.\/src/.test(read(BE_ENGINE)),
    '真源不得反向 import 前端代码（后端编译会越界）',
  )
})

m.test('D 请求契约：滑杆与引擎都要送到后端', (c) => {
  const api = read(FE_API)
  c.ok(/preset_slider\?: number/.test(api), 'ProcessImageOpts 须有 preset_slider')
  c.ok(/preset_engine\?: 'shared'/.test(api), "ProcessImageOpts 须有 preset_engine: 'shared'")
  c.ok(/extra\.preset_slider = opts\.preset_slider/.test(api), 'buildProcessImageBody 须透传 preset_slider')
  c.ok(/extra\.preset_engine = opts\.preset_engine/.test(api), 'buildProcessImageBody 须透传 preset_engine')
  const editor = stripComments(read(EDITOR))
  const n = (editor.match(/preset_engine: 'shared'/g) || []).length
  c.eq(n, 2, 'S3 四档确认与高清扩展两处都要声明 shared 引擎')
})

m.test('E 后端承接：DTO → service → 超分引擎贯通', (c) => {
  const types = read(BE_TYPES)
  c.ok(/preset_slider\?: number/.test(types), 'DTO 须有 preset_slider')
  c.ok(/preset_engine\?: 'shared'/.test(types), "DTO 须有 preset_engine: 'shared'")
  const svc = read(BE_SERVICE)
  c.ok(/dto\.preset_engine === 'shared'/.test(svc), 'service 须按 dto 决定 engine')
  c.ok(/normalizePresetSlider\(dto\.preset_slider\)/.test(svc), 'service 须归一 slider（脏值会静默毁图）')
  const sr = read(BE_SR)
  c.ok(/po\.engine === 'shared'/.test(sr), '超分引擎须有 shared 分支')
  c.ok(/renderPresetShared/.test(sr), '须有 renderPresetShared 实现')
  // shared 分支必须吃原始图（scale=1 时），否则等于叠了两遍归一化
  c.ok(/const sameSize =/.test(sr), 'shared 须在目标尺寸等于原图时直接吃原图')
})

m.test('F 归一函数真跑：非法滑块值不得静默毁图', (c) => {
  const P = loadTs(BE_COMPAT, 'image-compat.cjs')
  c.eq(typeof P.normalizePresetSlider, 'function', 'normalizePresetSlider 须可真跑')
  c.eq(P.normalizePresetSlider(undefined), 0.5, '旧包不传该字段 ⇒ 0.5（与历史行为一致）')
  c.eq(P.normalizePresetSlider(null), 0.5, 'null ⇒ 0.5')
  c.eq(P.normalizePresetSlider(NaN), 0.5, 'NaN ⇒ 0.5（NaN 会让曲线退化成全白）')
  c.eq(P.normalizePresetSlider('0.7'), 0.7, '数字字符串须可接受')
  c.eq(P.normalizePresetSlider('abc'), 0.5, '非数字串 ⇒ 0.5')
  c.eq(P.normalizePresetSlider(-1), 0, '下越界夹到 0')
  c.eq(P.normalizePresetSlider(5), 1, '上越界夹到 1')
  c.eq(P.normalizePresetSlider(0.25), 0.25, '合法值原样返回')
})

m.test('G 黑白不再硬二值化，且真的「背景白、墨更深」（D-291 统一引擎）', (c) => {
  const eng = stripComments(read(BE_ENGINE))
  c.ok(/export const PRESET_GAMMA[\s\S]*?bw:\s*\[1\.25,\s*1\.30\]/.test(eng),
    'bw 须走统一色阶表的 bw gamma 行（[1.25,1.30]），与其余三档同一管线')
  c.ok(!/binarizeWhiteBgBlackInk/.test(eng),
    '⛔ 硬二值化（Sauvola/去斑/反相）已随 D-291 统一引擎彻底退场：实测硬二值化把锚点召回从 100% 打到 69%')
  c.ok(!/applyDocumentBwPixels|applyLowContrastDocTone|applyReflectanceBrighten|normalizeIllumination|applyDocumentCurve|lowContrastFactor/.test(eng),
    '⛔ 旧分叉函数/固定灰阶曲线/低对比门控不得回到真源（D-291：四档一条管线）')

  const P = loadTs(BE_ENGINE, 'preset-pixels.cjs')
  c.eq(typeof P.applyPresetPixels, 'function', 'applyPresetPixels 须可真跑')

  // 合成一张「灰底 + 深色墨块」的图，验证黑白档输出：去色 + 背景推白 + 墨仍深
  const w = 32, h = 32, n = w * h
  const d = new Uint8ClampedArray(n * 4)
  for (let i = 0; i < n; i++) {
    const x = i % w, y = Math.floor(i / w)
    const isInk = x > 10 && x < 20 && y > 8 && y < 24
    const v = isInk ? 60 : 170 // 纸面偏灰（模拟阴影/纸黄）
    d[4 * i] = v; d[4 * i + 1] = v; d[4 * i + 2] = v; d[4 * i + 3] = 255
  }
  P.applyPresetPixels(d, n, w, h, 'bw', 'medium', 0.5)

  let bg = 0, bgN = 0, ink = 0, inkN = 0, color = 0
  for (let i = 0; i < n; i++) {
    const r = d[4 * i], g = d[4 * i + 1], b = d[4 * i + 2]
    color += Math.abs(r - g) + Math.abs(g - b)
    const x = i % w, y = Math.floor(i / w)
    if (x > 10 && x < 20 && y > 8 && y < 24) { ink += r; inkN++ } else { bg += r; bgN++ }
  }
  c.eq(color, 0, '黑白档必须去色（三通道同值）')
  c.ok(bg / bgN > 240, `纸面须被推到接近纯白（实测 ${(bg / bgN).toFixed(1)}，应 >240）`)
  c.ok(ink / inkN < 140, `墨迹须明显深于纸面（实测 ${(ink / inkN).toFixed(1)}，应 <140）`)
  c.ok(bg / bgN - ink / inkN > 120, '纸墨对比须足够（<120 会被 OCR 判为糊）')
})

m.test('H 文档：提案与台账都在', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), 'P-077 提案须存在')
  const p = read(PROPOSAL)
  for (const kw of ['单一真源', '滑杆', '预览', '黑白']) {
    c.ok(p.includes(kw), `P-077 须写清「${kw}」`)
  }
  const log = read(DECISION)
  c.ok(/## D-200/.test(log), '台账须有 D-200')
})

export default m
