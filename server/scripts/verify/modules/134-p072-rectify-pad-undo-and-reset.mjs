// 模块 134：UVDoc 矫正不许裁边 + 多步回退 + 重置不重跑（P-072 / D-184）
//
// 思傅 2026-11-29 真机（第二次报同一现象 + 新需求）：
//   ① 「自动调正测试后图片还是被裁剪」—— 真机图是**纸面占满画面**（没有纸张外框），
//      四角检测恒不命中 ⇒ 走 UVDoc 侧车矫正，而 D-183 的 keepFullCanvas 只作用于
//      「四角命中 / 手动四角」的 dewarp 分支，对真实照片其实是空转。
//      生产同图实测：直接送侧车 → 输出内容边距 t6/**b0**/**l0**r15（底部两行、左侧
//      行首被推出画布）；先加 4% 白边再送 → t60/b39/l13/r67（内容完整）。
//   ② 「增加一个回退按钮，可以回退到上一次的操作，继续点就回退到上上次」。
//   ③ 「重置后又自动调正一次，不是请求在路上的问题」—— 需要比字符串令牌更硬的代次守卫。
//
// 本模块为静态契约（源码级），数值证据见 .tmp/p071b/rectify-probe.cjs 与会话记录。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M134', 'UVDoc 不裁边 + 多步回退 + 重置不重跑（P-072）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const RECTIFY = 'server/src/image/image-rectify.ts'
const EDITOR = 'src/components/image-editor.tsx'

m.test('A1 UVDoc 矫正：送侧车前必须先加白边（否则纸面占满画面时切边）', (c) => {
  const s = read(RECTIFY)
  c.ok(/async function padForRectify/.test(s), '需要 padForRectify：给 UVDoc 一圈安全余量')
  c.ok(/RECTIFY_PAD_RATIO[\s\S]{0,80}0\.04/.test(s), '默认白边比例 4%——实测 3% 起步才兜住贴底两行，4% 有余量')
  const callAt = s.indexOf('const padded = await padForRectify(buf)')
  const sendAt = s.indexOf('padded.buf.toString(\'base64\')')
  c.ok(callAt > 0 && sendAt > callAt, '必须先 pad 再送侧车：直接送原图会把最外一圈内容推出画布（实测 b0/l0）')
  c.ok(/background:\s*\{\s*r:\s*255,\s*g:\s*255,\s*b:\s*255/.test(s), '白边用纯白，避免模型把深色边当纸面内容')
  c.ok(/D-184/.test(s), '改动须有决策锚点 D-184')
  // 保留 pad 区域、不按比例裁回（UVDoc 会把 pad 一起压缩，按比例裁会把内容裁掉）
  c.ok(!/\.extract\(/.test(s), '不得在 rectify 后按比例裁回：UVDoc 输出与输入非等比，裁回必丢内容')
})

m.test('A2 回退栈：所有改图动作都要入栈，且失败不入栈', (c) => {
  const s = read(EDITOR)
  c.ok(/const historyRef = useRef<EditorSnapshot\[\]>\(\[\]\)/.test(s), '需要 historyRef 保存多步快照')
  c.ok(/const captureSnapshot = \(\): EditorSnapshot =>/.test(s), '动作前 capture')
  c.ok(/const commitHistory = \(snap: EditorSnapshot\) =>/.test(s), '成功后 commit（失败不入栈，回退不会退到不存在的中间态）')
  c.ok(/HISTORY_MAX/.test(s), '栈深要有上限，避免无限增长')
  // 四个调用点：自动调正/智能高清/去手写（都在 handleAi）、旋转、确定裁剪、重置
  const aiAt = s.indexOf('const handleAi = async (')
  // 同 crop 的教训（P0-3）：⛔ 别用固定字符窗口。2026-12-08 实测 handleAi 已长到 ~15.6k 字符，
  // 原来的 8000 窗口把 `commitHistory(before)` 切在窗口外 ⇒ 假失败「AI 处理成功后才入栈」。
  // 改为「用下一个顶层函数做右边界」，判据本身（成功后才入栈）不变。
  const aiEnd = s.indexOf('const showAiErrorDetail', aiAt)
  c.ok(aiEnd > aiAt, 'handleAi 后面应有 showAiErrorDetail（函数边界可定位）')
  const aiBody = s.slice(aiAt, aiEnd > aiAt ? aiEnd : aiAt + 20000)
  c.ok(/const before = captureSnapshot\(\)/.test(aiBody), 'AI 处理要 capture 处理前状态')
  c.ok(/commitHistory\(before\)/.test(aiBody), 'AI 处理成功后才入栈')
  const rotAt = s.indexOf('const handleRotate = async (')
  c.ok(/commitHistory\(before\)/.test(s.slice(rotAt, rotAt + 1600)), '旋转成功后入栈')
  const cropAt = s.indexOf('const handleConfirmCrop = async () => {')
  // 用「下一个函数」做右边界，别用固定字符窗口：P0-3 给裁剪分支补注释后
  // commitHistory 被推到 +1835，原来的 1600 窗口误报「没入栈」（假失败）。
  const cropEnd = s.indexOf('const compressImage', cropAt)
  c.ok(cropEnd > cropAt, '裁剪函数后面应有 compressImage（函数边界可定位）')
  c.ok(/commitHistory\(before\)/.test(s.slice(cropAt, cropEnd)), '确定裁剪成功后入栈')
  const resetAt = s.indexOf('const handleReset = () => {')
  c.ok(/pushHistory\(\)/.test(s.slice(resetAt, resetAt + 900)), '重置也入栈：误点重置要能退回来')
})

m.test('A3 回退语义：逐层弹栈 + 恢复预览/裁剪态 + 作废在途请求', (c) => {
  const s = read(EDITOR)
  const at = s.indexOf('const handleUndo = () => {')
  c.ok(at > 0, '需要 handleUndo')
  const body = s.slice(at, at + 2600)
  c.ok(/historyRef\.current\.pop\(\)/.test(body), '回退 = 弹一层栈（连续点连续退）')
  c.ok(/没有可回退的操作/.test(body), '栈空要有明确提示，不能静默无反应')
  c.ok(/aiSeqRef\.current \+= 1/.test(body), '回退必须作废在途请求，否则旧结果回来又覆盖预览')
  // P-073 / S1a：换图统一走 applyImage（唯一写入口），回退须连「库内身份」一起还原
  c.ok(/applyImage\(snap\.src, snap\.key, snap\.thumbKey/.test(body), '恢复预览图（含库内 key，防旧 key 配新图）')
  c.ok(/setCrop\(snap\.crop\)/.test(body), '恢复裁剪框')
  c.ok(/setRotation\(snap\.rotation\)/.test(body), '恢复旋转角')
  c.ok(/highResBoxRef\.current = null/.test(body), '回退目标已是本地成品，框不能再映射回原图')
  c.ok(/setHistoryLen\(historyRef\.current\.length\)/.test(body), '栈深镜像要同步，按钮置灰靠它')
})

m.test('A4 重置不得再自动跑 autoAction：代次守卫 + 时间锁', (c) => {
  const s = read(EDITOR)
  c.ok(/const openSeqRef = useRef\(0\)/.test(s), '需要打开代次 openSeqRef')
  c.ok(/const autoRanSeqRef = useRef\(-1\)/.test(s), '需要记录已自动执行到哪一次打开')
  c.ok(/const noAutoUntilRef = useRef\(0\)/.test(s), '需要重置后的时间锁')
  const eff = s.slice(s.indexOf('// 打开后自动执行指定 AI 处理'), s.indexOf('}, [visible, autoAction, naturalW, previewError])'))
  c.ok(/if \(autoRanSeqRef\.current === openSeqRef\.current\) return/.test(eff), '同一次打开的 autoAction 只跑一次')
  c.ok(/Date\.now\(\) < noAutoUntilRef\.current/.test(eff), '重置后 2s 内一律不自动执行（父组件异步回填 src 也挡住）')
  const resetAt = s.indexOf('const handleReset = () => {')
  const resetBody = s.slice(resetAt, resetAt + 900)
  c.ok(/noAutoUntilRef\.current = Date\.now\(\) \+ 2000/.test(resetBody), '重置要打时间锁')
  c.ok(/autoRanSeqRef\.current = openSeqRef\.current/.test(resetBody), '重置不是新一次打开：要标记本次已消费')
  const openEff = s.slice(s.indexOf('// 打开/换图：复位所有状态并加载'), s.indexOf('}, [visible, src, cropKey])'))
  c.ok(/openSeqRef\.current \+= 1/.test(openEff), '换图/重新打开要推进代次，否则新图不再自动处理')
  c.ok(/historyRef\.current = \[\]/.test(openEff), '换图必须清空回退栈：上一张图的历史不能用到新图上')
})

m.test('A5 顶部栏：回退按钮可见、栈空置灰', (c) => {
  const s = read(EDITOR)
  const at = s.indexOf('onClick={handleUndo}')
  c.ok(at > 0, '顶部栏要有回退按钮')
  const bar = s.slice(Math.max(0, at - 400), at + 900)
  c.ok(/historyLen > 0 \? '' : 'opacity-40'/.test(bar), '栈空时置灰，用户能看出还能不能退')
  c.ok(/回退/.test(bar) && /重置/.test(bar), '回退与重置并排，语义不同（回退可多步、重置回原图）')
})

export default m
