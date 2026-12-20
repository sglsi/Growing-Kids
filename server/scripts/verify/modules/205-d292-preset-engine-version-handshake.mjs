// 模块 205：D-292 像素引擎版本握手（后端回报版本 + 前端校验不一致回退本机）
//
// ── 触发（思傅 2026-12-20 21:08）────────────────────────────────────────────
//   12-20 晚实测：编辑器预览是好的，点「确定」后系统又处理一次、效果变差（与预览
//   不是一套算法），拖一下强度又恢复（回到本地重算）。根因是 D-291 只发了前端、
//   生产后端 dist/shared/preset-pixels.js 仍是旧引擎；请求没有版本声明 ⇒ 前端无从
//   察觉，只能采用旧算法成品。思傅要求：给后端加像素引擎版本号，前端校验不一致
//   提示或回退。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 引擎版本常量（PRESET_ENGINE_VERSION）双端同源 + 纯函数握手判定真跑
//   B1 前端握手接线：请求带版本（api 双层 + 编辑器两处）、返回校验、不一致回退本机
//   B2 前端回退顺序：校验必须发生在下载/采用后端成品之前；回退用本机 renderLocalPreset
//   C1 后端如实回报：DTO 字段、enhance debug 四字段、jobs 透传 preset_slider/engine/version
//   D1 文档闭环：P-133 六栏 / 台账 D-292 / 报告 / 规则 04 / 项目 MEMORY

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M205', 'D-292 像素引擎版本握手（后端回报 + 前端校验不一致回退本机）')

const ROOT = path.resolve(process.cwd(), '..')
const OUT = path.join(process.cwd(), '.tmp', 'verify-205')
const TRUTH = 'server/src/shared/preset-pixels.ts'
const FRONT_PIXELS = 'src/lib/preset-pixels.ts'
const SYNC = 'scripts/sync-preset-pixels.mjs'
const HANDSHAKE = 'src/lib/preset-engine-handshake.ts'
const EDITOR = 'src/components/image-editor.tsx'
const API = 'src/services/api.ts'
const DTO = 'server/src/image/image.types.ts'
const SVC = 'server/src/image/image.service.ts'
const JOB_TYPES = 'server/src/jobs/jobs.types.ts'
const JOB_SVC = 'server/src/jobs/jobs.service.ts'
const PROPOSAL = 'docs/design/method/proposals/P-133-像素引擎版本握手-前后端版本校验与回退-D292.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-292-像素引擎版本握手-20261220.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//')
      return i >= 0 ? l.slice(0, i) : l
    })
    .join('\n')

function loadTs(rel, fileName) {
  const ts = createRequire(path.join(ROOT, 'package.json'))('typescript')
  const js = ts.transpileModule(read(rel), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, fileName)
  fs.writeFileSync(file, js)
  return createRequire(path.join(ROOT, 'package.json'))(file)
}

m.test('A1 引擎版本常量双端同源 + 握手纯函数真跑（一致才 true，缺字段/旧引擎/异版全 false）', (c) => {
  const s = stripComments(read(TRUTH))
  c.ok(/export const PRESET_ENGINE_VERSION = '[a-z0-9][a-z0-9._-]{1,32}'/.test(s),
    '真源必须导出 PRESET_ENGINE_VERSION（非空版本串，改算法须 bump）')
  const front = stripComments(read(FRONT_PIXELS))
  c.ok(/export const PRESET_ENGINE_VERSION = '[a-z0-9][a-z0-9._-]{1,32}'/.test(front),
    '前端副本必须含同一 PRESET_ENGINE_VERSION')
  try {
    execFileSync(process.execPath, [path.join(ROOT, SYNC), '--check'], { stdio: 'pipe' })
  } catch (e) {
    c.ok(false, `preset-pixels 双端不一致：${String(e.stderr || e.message).slice(0, 200)}（修复：pnpm preset:sync）`)
  }
  const P = loadTs(TRUTH, 'preset-pixels.cjs')
  const H = loadTs(HANDSHAKE, 'handshake.cjs')
  const v = P.PRESET_ENGINE_VERSION
  c.ok(typeof v === 'string' && v.length >= 3 && /^[a-z0-9._-]+$/.test(v), `版本号须为可见版本串（实测 ${String(v)}）`)
  c.eq(H.isPresetEngineMatch({ presetEngine: 'shared', presetEngineVersion: v }, v), true,
    '后端回报 shared + 同版本 ⇒ 必须判一致')
  c.eq(H.isPresetEngineMatch(undefined, v), false, '旧后端无 debug ⇒ 必须判不一致（⛔ 缺字段≠一致）')
  c.eq(H.isPresetEngineMatch({}, v), false, '缺少引擎/版本字段 ⇒ 不一致')
  c.eq(H.isPresetEngineMatch({ presetEngine: 'shared' }, v), false, '旧后端缺 presetEngineVersion ⇒ 不一致')
  c.eq(H.isPresetEngineMatch({ presetEngineVersion: v }, v), false, '缺 presetEngine 字段 ⇒ 不一致')
  c.eq(H.isPresetEngineMatch({ presetEngine: 'legacy', presetEngineVersion: v }, v), false,
    '后端实际跑 legacy 管线 ⇒ 不一致（防 12-20 事故重演）')
  c.eq(H.isPresetEngineMatch({ presetEngine: 'shared', presetEngineVersion: v + '.old' }, v), false,
    '版本号不同（一端未更新）⇒ 不一致')
  c.ok(/本机处理/.test(H.fallbackNoticeFor(false)) && !/版本号|d291|算法/.test(H.fallbackNoticeFor(false)),
    '普通档回退文案须说明「已改用本机处理」且不露内部版本/算法词')
  c.ok(/未放大/.test(H.fallbackNoticeFor(true)), '高清扩展回退文案须注明「未放大」')
})

m.test('B1 前端握手接线：请求带版本号（双层），编辑器两处调用 + 返回校验 + 回退本机', (c) => {
  const api = stripComments(read(API))
  c.ok(/preset_engine_version\?: string/.test(api), 'ProcessImageOpts 须有 preset_engine_version')
  c.ok(/if \(opts\.preset_engine === 'shared' && opts\.preset_engine_version\)/.test(api),
    'buildProcessImageBody 仅 shared 时带版本号')
  c.ok(/extra\.preset_engine_version = opts\.preset_engine_version/.test(api), 'buildProcessImageBody 须透传版本号')

  const rawEditor = read(EDITOR)
  const ed = stripComments(rawEditor)
  c.ok(/from '@\/lib\/preset-pixels'/.test(ed) && /PRESET_ENGINE_VERSION/.test(ed),
    '编辑器须导入 PRESET_ENGINE_VERSION')
  c.ok(/from '@\/lib\/preset-engine-handshake'/.test(ed) && /isPresetEngineMatch/.test(ed) && /fallbackNoticeFor/.test(ed),
    '编辑器须使用握手纯函数（isPresetEngineMatch / fallbackNoticeFor）')
  c.ok(/preset_engine_version\?: string/.test(ed), 'handleAi opts 类型须含 preset_engine_version')
  const nVer = (ed.match(/preset_engine_version: PRESET_ENGINE_VERSION/g) || []).length
  c.eq(nVer, 2, '两处 shared 请求（S3 四档确认 + 高清扩展）都必须带 preset_engine_version')
  c.ok(/if \(opts\?\.preset_engine === 'shared' && action === 'enhance'\)/.test(ed),
    '握手校验须限定在 shared + enhance 请求')
  c.ok(/if \(!isPresetEngineMatch\(\(data as any\)\?\.debug, PRESET_ENGINE_VERSION\)\)/.test(ed),
    '必须用 isPresetEngineMatch 校验后端 debug（缺字段同样判不一致）')
  c.ok(/已改用本机处理结果/.test(ed) && /fallbackNoticeFor\(opts\.sr_scale === 2\)/.test(ed),
    '不一致时须弹窗提示「已改用本机处理结果」（高清扩展注明未放大）')
})

m.test('B2 前端回退顺序与安全：校验在下载后端成品之前，回退用本机引擎 + key 置空', (c) => {
  const ed = stripComments(read(EDITOR))
  const start = ed.indexOf('const handleAi = async (')
  const end = ed.indexOf('const showAiErrorDetail', start)
  c.ok(start > 0 && end > start, '必须存在 handleAi 函数区间')
  const fn = ed.slice(start, end)
  const iFetch = fn.indexOf('const data = viaJob')
  const iVerify = fn.indexOf('isPresetEngineMatch((data as any)?.debug, PRESET_ENGINE_VERSION)')
  const iDownload = fn.indexOf('downloadWithTimeout(data.url', iFetch)
  c.ok(iFetch > 0 && iVerify > iFetch, '握手校验必须在拿到 data 之后')
  c.ok(iDownload > iVerify, '🔴 握手校验必须在下载/采用后端成品之前（不一致不得先落图）')
  const iFallback = fn.indexOf('renderLocalPreset(baseSrc, preset, sliderVal)', iVerify)
  c.ok(iFallback > iVerify, '不一致分支须调用本机同一份引擎 recalc（renderLocalPreset）')
  const seg = fn.slice(iVerify, iDownload)
  c.ok(/discard|回退本机处理/.test(fn.slice(iVerify - 400, iVerify + 200)) || /回退本机处理/.test(fn),
    '不一致分支须标明回退本机处理')
  c.ok(/applyImage\(out, null\)/.test(seg), '回退本机结果 key 必须置空（保存时按本地图重新上传）')
  c.ok(/sourceOverride \|\| srcBefore/.test(seg), '回退必须从原始底稿重算（不能用后端成品或低分预览当源）')
  c.ok(/setActivePreset\(preset\)/.test(seg) && /commitHistory\(before\)/.test(seg) && /setEnhanceBase\(baseSrc\)/.test(seg),
    '回退成功后须同步档位/历史/底稿，保证可撤销、可切回原图')
  c.ok(/if \(myRun !== aiSeqRef\.current\)/.test(seg), '回退渲染完成后须校验代次（防退出后覆盖）')
  c.ok(/throw new Error\('图片处理组件版本不一致/.test(seg),
    '无法本机回退时绝不采用后端成品（走失败提示）')
})

m.test('C1 后端如实回报：DTO 字段 + enhance debug 四字段 + jobs 透传滑杆/引擎/版本', (c) => {
  const types = stripComments(read(DTO))
  c.ok(/preset_engine_version\?: string/.test(types), 'ProcessImageDto 须有 preset_engine_version')
  const svc = stripComments(read(SVC))
  c.ok(/import \{ PRESET_ENGINE_VERSION \} from '\.\.\/shared\/preset-pixels'/.test(svc),
    'image.service 须从共享真源导入 PRESET_ENGINE_VERSION')
  c.ok(/const wantShared = dto\.preset_engine === 'shared'/.test(svc), 'enhance 须统一 wantShared 判定')
  c.ok(/engine: wantShared \? 'shared' : 'legacy'/.test(svc), 'enhanceImage 引擎须按 wantShared 传入')
  c.ok(/presetEngine: wantShared \? 'shared' : 'legacy'/.test(svc), 'debug 须回报实际引擎 presetEngine')
  c.ok(/presetEngineVersion: wantShared \? PRESET_ENGINE_VERSION : undefined/.test(svc),
    'debug 须回报本端 PRESET_ENGINE_VERSION')
  c.ok(/presetEngineRequested: requestedEngineVersion/.test(svc), 'debug 须回显请求版本便于排查')
  c.ok(/presetEngineMatch:/.test(svc), 'debug 须回报预设引擎版本匹配标记')

  const jt = stripComments(read(JOB_TYPES))
  c.ok(/preset_slider\?: number/.test(jt) && /preset_engine\?: 'shared'/.test(jt) && /preset_engine_version\?: string/.test(jt),
    'ImageEnhanceJobParams 须含滑杆/引擎/版本（x2 高清扩展也走 shared 握手）')
  const js = stripComments(read(JOB_SVC))
  c.ok(/if \(typeof p\.preset_slider === 'number'\) dto\.preset_slider = p\.preset_slider/.test(js),
    'jobs 执行器须透传 preset_slider（此前漏挑 ⇒ 高清扩展滑杆不到后端）')
  c.ok(/if \(p\.preset_engine === 'shared'\) dto\.preset_engine = 'shared'/.test(js),
    'jobs 执行器须透传 preset_engine=shared（此前漏挑 ⇒ 高清扩展跑 legacy 管线）')
  c.ok(/dto\.preset_engine_version = p\.preset_engine_version/.test(js),
    'jobs 执行器须透传 preset_engine_version')
})

m.test('D1 文档闭环：提案 P-133 六栏 / 台账 D-292 / 报告 / 规则 04 / 项目 MEMORY', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '缺少提案 P-133')
  if (fs.existsSync(path.join(ROOT, PROPOSAL))) {
    const p = read(PROPOSAL)
    for (const mark of ['①', '②', '③', '④', '⑤', '⑥']) {
      c.ok(new RegExp(`^###\\s*${mark}`, 'm').test(p), `提案 P-133 缺六栏 ${mark}`)
    }
    c.ok(/关联决策：D-292/.test(p) && /关联缺口：/.test(p), '提案头缺关联决策/关联缺口')
  }
  c.ok(/^## D-292/m.test(read(DECISION)), '决策台账缺 D-292')
  c.ok(fs.existsSync(path.join(ROOT, REPORT)), '缺少 D-292 报告')
  if (fs.existsSync(path.join(ROOT, REPORT))) {
    const rep = read(REPORT)
    for (const kw of ['d291.1', 'preset_engine_version', 'presetEngineVersion', '未真机']) {
      c.ok(rep.includes(kw), `D-292 报告缺关键证据「${kw}」`)
    }
  }
  c.ok(/D-292/.test(read(RULE04)), '规则 04 须记录 D-292')
  c.ok(/D-292/.test(read(MEMORY)), '项目 MEMORY 须记录 D-292')
})

export default m
