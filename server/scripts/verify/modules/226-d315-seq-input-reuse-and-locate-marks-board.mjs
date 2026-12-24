// 模块 226：D-315 题号提取输入框复用成熟组件 + 定位即标注（P-154）
//
// ── 触发（思傅 2026-12-23，第三次反馈同一组问题）────────────────────────────
//   ① 题号提取输入框打字，文字仍不显示在该输入框内（第 2 次已要求「复用其他成熟的输入框模块」）；
//   ② 占位「输入题号：如 3,5,8-12 或分节 一6,二5」显示在输入框上部、与框不贴合，同一段文字还叠在
//      上方来源页图片上；
//   ③ 题号输入并定位后，已识别出的题目没有在图上标出选框区域。
//
// ── 归因 ────────────────────────────────────────────────────────────────────
//   ① ②：微信原生 input 默认非同层渲染，键盘避让（kb.reveal）用 JS 写 ScrollView.scrollTop 后，
//        非同层原生输入层停在旧屏幕坐标（D-175 实证）→ 占位/文字「飘」到框上方甚至叠到来源页图上。
//        D-305 / D-307 反而删掉了 always-embed，并把原因误归为「同层渲染几何失配」。
//   ③：D-307 的 FramedInput 仍是手写第二个「外壳 + 原生 TaroInput」，没复用成熟 ui/input 的 Input。
//   定位：D-303 只把结果写进「待存入」列表，图上要再点「存入区域（N）」才出现框；改「定位即标注」。
//
// ── 本模块锁什么 ────────────────────────────────────────────────────────────
//   A1 成熟输入框 ui/input 扩展壳/内层样式入口（不传 = 既有调用不变）
//   A2 FramedInput 退化为 ui/input 的样式适配层（不渲染原生输入、透传 alwaysEmbed、受控纪律保留）
//   A3 识别页两处输入 alwaysEmbed + 受控 / 键盘避让纪律保留
//   A4 定位即标注：定位成功立刻写区域看板 + 滚到看板；旧「存入区域」两步按钮下线；补图同样回写
//   B1 旧门禁同步：M53 / M60 / M62 / M128 / M215 / M216 / M218 改按 D-315 口径
//   C1 文档闭环：P-154 / 台账 D-315 / 报告 / 规则 04 / MEMORY / 日志 / 帮助主题 / 说明书 md+html

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M226', 'D-315 题号提取输入框复用成熟组件与定位即标注（P-154）')

const ROOT = path.resolve(process.cwd(), '..')
const RECOG = 'src/pages/recognize/index.tsx'
const FRAMED = 'src/components/ui/framed-input.tsx'
const UI_INPUT = 'src/components/ui/input.tsx'
const FILTER = 'src/components/filter-header.tsx'
const HELP = 'src/constants/help-content.ts'
const PROPOSAL = 'docs/design/method/proposals/P-154-题号输入框复用成熟组件与定位即标注-D315.md'
const DECISION = 'docs/design/method/decision-log.md'
const REPORT = 'docs/reports/D-315-题号输入框复用成熟组件与定位即标注-20261223.md'
const RULE04 = '.workbuddy/memory/rules/04-接口与前端.md'
const MEMORY = '.workbuddy/memory/MEMORY.md'
const LOG = '.workbuddy/memory/2026-12-23.md'
const SRS03 = 'docs/design/GK-SRS-03-用户使用手册.md'
const MANUAL_MD = 'docs/用户使用操作说明书.md'
const MANUAL_HTML = 'docs/用户使用操作说明书.html'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')

m.test('A1 成熟输入框 ui/input：开放壳/内层样式入口，不传 = 既有调用不变', (c) => {
  const s = read(UI_INPUT)
  c.ok(s.includes('shellStyle?: React.CSSProperties'), '须开放 shellStyle（壳样式）')
  c.ok(s.includes('shellClassName?: string'), '须开放 shellClassName（壳附加类）')
  c.ok(s.includes('inputClassName?: string') && s.includes('inputStyle?: React.CSSProperties'),
    '须开放内层原生输入 inputClassName / inputStyle')
  c.ok(s.includes('style={shellStyle}') && s.includes('style={inputStyle}'),
    '壳样式须挂到壳 View、内层样式须挂到原生输入')
  c.ok(s.includes('shellClassName,') && s.includes('inputClassName)'),
    '壳/内层附加类须合入 cn(...) 链路')
  const shellM = s.match(/const INPUT_SHELL_CLASS\s*=\s*"([^"]+)"/)
  c.ok(!!shellM, '壳默认类须抽为 INPUT_SHELL_CLASS 常量')
  c.ok(
    !!shellM &&
      shellM[1].includes('h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm') &&
      shellM[1].includes('focus-within:border-ring focus-within:ring-4'),
    '默认壳类保持既有值（资料库搜索/记忆标题等既有调用逐字节不变）',
  )
  const innerM = s.match(/const INPUT_INNER_CLASS\s*=\s*"([^"]+)"/)
  c.ok(!!innerM && innerM[1].includes('w-full flex-1 bg-transparent text-sm text-foreground'), '内层默认类保持既有值')
  c.ok(s.includes('placeholderClass="text-muted-foreground"'), '默认占位类保留')
  const phIdx = s.indexOf('placeholderClass="text-muted-foreground"')
  const propsIdx = s.indexOf('{...props}')
  c.ok(phIdx > 0 && propsIdx > phIdx, '调用方 placeholderClass 须能覆盖默认值（props 在默认值之后展开）')
})

m.test('A2 FramedInput 为 ui/input 的样式适配层：不渲染原生输入、内层显式几何、alwaysEmbed 可选项（D-317）', (c) => {
  const s = read(FRAMED)
  c.ok(/import \{ Input \} from '\.\/input'/.test(s), 'FramedInput 须复用 ui/input 的 Input')
  c.ok(/<Input\b/.test(s), '须渲染 <Input>')
  c.ok(!/<TaroInput/.test(s), '不得再直接渲染原生 TaroInput')
  c.ok(/import \{ View \} from '@tarojs\/components'/.test(s) && !/from '@tarojs\/components'/.test(s.replace("import { View } from '@tarojs/components'", '')),
    '只允许引入布局 View，不得再引入原生 Input')
  c.ok(/shellStyle=\{\{[\s\S]{0,500}height[\s\S]{0,500}borderRadius: radius[\s\S]{0,500}border: `1px solid \$\{borderColor\}`[\s\S]{0,500}boxSizing: 'border-box'[\s\S]{0,200}overflow: 'hidden'/.test(s),
    '高度/圆角/边框/底色/盒模型/裁剪须经 shellStyle 交给成熟壳')
  c.ok(s.includes("display: 'flex'") && s.includes("alignItems: 'center'"), '壳须 flex 居中（D-316）')
  c.ok(s.includes('const innerHeight = Math.max(1, height - 2)'), 'D-316：内容区高 = 外壳高 − 2px 边框')
  c.ok(s.includes('height: innerHeight') && s.includes('lineHeight: `${innerHeight}px`') && s.includes("width: '100%'") && s.includes("display: 'block'") && s.includes("flex: '1 1 0%'"),
    'D-316：内层 inputStyle 须显式 display/width/flex/height/lineHeight（原生输入自带行高撑不满内容区）')
  c.ok(s.includes('fontSize') && s.includes('color: textColor'), '字号/字色须经 inputStyle 传给内层')
  c.ok(/alwaysEmbed\?: boolean/.test(s) && s.includes('alwaysEmbed ? { alwaysEmbed: true } : {}'),
    'D-317：恢复 alwaysEmbed 可选项（仅 iOS 生效，Android 无效；由调用方显式开启）')
  c.ok(s.includes('const innerHeight = Math.max(1, height - 2)') && s.includes('height: innerHeight') && s.includes('lineHeight: `${innerHeight}px`'),
    'D-317：保留 D-316 内层显式几何（框内垂直居中）')
  c.ok(s.includes('focus ? { focus: true } : {}'), 'focus 仍只在 true 时下发（微信 focus={false} 是强制失焦）')
  c.ok(s.includes('className="focus-within:ring-0 focus-within:ring-offset-0"'),
    '适配层须压掉成熟壳聚焦环，保持原有外观')
  c.ok(s.includes('id={id}'), '最外层容器保留 id（键盘避让测量锚点）')
  c.ok(s.includes('backgroundColor = \'#fff\'') && s.includes('paddingX = 12'), '底色/左右内边距默认值明确')

  const f = read(FILTER)
  c.ok(f.includes('radius={0}') && f.includes('borderColor="transparent"') && f.includes('backgroundColor="transparent"') && f.includes('paddingX={0}'),
    'filter-header 调用点须改用壳参数表达去边框/透明底（不再塞进 style）')
})

m.test('A3 识别页两处输入下发 alwaysEmbed（D-317）+ 受控 / 键盘避让纪律保留', (c) => {
  const s = read(RECOG)
  c.ok(/from '@\/components\/ui\/framed-input'/.test(s), '页面引入共享 FramedInput')
  c.ok((s.match(/<FramedInput\b/g) || []).length === 2, '题号提取与序号快选两处统一用 FramedInput')
  const cardStart = s.indexOf('D-303：按题号提取 ——')
  const cardEnd = s.indexOf('D-303：区域看板', cardStart)
  c.ok(cardStart > 0 && cardEnd > cardStart, '须能找到题号提取卡片段')
  const card = s.slice(cardStart, cardEnd)
  c.ok(/<FramedInput[\s\S]{0,500}id="seq-inline-input"/.test(card), '题号输入保留容器 id')
  c.ok(/<FramedInput[\s\S]{0,500}id="seq-inline-input"[\s\S]{0,500}\balwaysEmbed\b/.test(card),
    'D-317：题号输入须下发 alwaysEmbed（仅 iOS 强制同层）')
  c.ok(/\.\.\.\(seqTopFocus \? \{ focus: true \} : \{\}\)/.test(card), '条件 focus 保留')
  c.ok(/adjustPosition=\{false\}/.test(card) && /cursorSpacing=\{24\}/.test(card), '键盘避让参数保留')
  c.ok(/value=\{seqInput\}/.test(card) && /onInput=\{handleSeqInput\}/.test(card), '受控 value/onInput 保留')
  c.ok(/flushSync\(\(\) => setSeqInput\(next\)\)/.test(s), '输入 flushSync 保留')
  c.ok(/onFocus=\{\(\) => \{ setSeqTopFocus\(true\); kb\.reveal\('#seq-inline-input'\) \}\}/.test(card), '聚焦 reveal 保留')
  c.ok(/onBlur=\{\(\) => setSeqTopFocus\(false\)\}/.test(card), '失焦复位保留')
  c.ok(/onConfirm=\{\(\) => void handleLocateBySeq\(\)\}/.test(card), '回车定位保留')
  c.ok(/<FramedInput[\s\S]{0,500}id="seq-quick-input"[\s\S]{0,400}\balwaysEmbed\b/.test(s),
    'D-317：序号快选同样下发 alwaysEmbed（仅 iOS 强制同层）')
  c.ok(/placeholder="输入题号：如 3,5,8-12 或分节 一6,二5"/.test(card), '题号占位文案保留')
})

m.test('A4 定位即标注：定位成功立刻写区域看板 + 滚到看板；旧「存入区域」两步下线；补图回写', (c) => {
  const s = read(RECOG)
  c.ok(s.includes('const splitQuestionsRef = useRef<SplitQuestion[]>([])') && s.includes('splitQuestionsRef.current = splitQuestions'),
    '须有 splitQuestionsRef 并在渲染时同步（同拍写入要读最新列表）')
  c.ok(/const nextQs = splitQuestionsRef\.current\.map\(/.test(s) && /splitQuestionsRef\.current = nextQs/.test(s),
    'runPageOcr 写回须先算 nextQs → 写 ref → setSplitQuestions（同拍定位可读到）')
  c.ok(/const pagesBase = boardPagesRef\.current/.test(s), 'storeSeqRowsToRegions 须读 boardPagesRef 最新页尺寸')

  c.ok(/const storeSeqRowsToRegions = \(\s*rows: SeqRow\[\],\s*fresh\?: \{ pageId: number; dim: PageDim; segments\?: PageTextSegment\[\] \},?\s*\): \{ added: number; updated: number \}/.test(s),
    'storeSeqRowsToRegions 须支持 fresh（本次定位刚拿到的页尺寸/段落）')
  c.ok(s.includes('const freshDim = fresh && fresh.pageId === pageNow.id && fresh.dim.w > 0 && fresh.dim.h > 0 ? fresh.dim : null'),
    'fresh 尺寸须校验属于当前页且合法')
  c.ok(/splitQuestionsRef\.current = res\.list[\s\S]{0,120}setSplitQuestions\(res\.list\)/.test(s),
    '写入后须同步 ref 与 state')

  const locateStart = s.indexOf('const handleLocateBySeq = async () => {')
  const locateEnd = s.indexOf('const handleFillFigures = async () => {', locateStart)
  c.ok(locateStart > 0 && locateEnd > locateStart, '须能找到 handleLocateBySeq')
  const locate = s.slice(locateStart, locateEnd)
  c.ok(locate.includes('setSeqRows(rows)'), '定位结果仍写入 seqRows')
  c.ok(/const locatedN = rows\.filter\(\(r\) => r\.located\)\.length/.test(locate), '须统计已定位题数')
  c.ok(locate.includes('storeSeqRowsToRegions(rows, { pageId: page.id, dim: { w: pw, h: ph }, segments: segs })'),
    '定位成功须立刻写入区域看板（带本次页尺寸/段落）')
  c.ok(locate.includes('const storedN = stored.added + stored.updated'), '须统计实际写入题数')
  c.ok(/if \(storedN\) revealRecognitionResult\('#split-region-board'\)/.test(locate),
    '写入后须滚到区域看板')
  c.ok(locate.includes('已标注 ${storedN} 题到区域看板'), '提示须说明已标注到区域看板')
  c.ok(locate.includes('未定位，可在区域看板「＋ 手动加题」手工框'), '全部未定位文案保留')
  c.ok(locate.includes('但页尺寸未就绪'), '页尺寸未就绪兜底文案保留')
  c.ok(!locate.includes('carriedN') && !locate.includes('storeSeqRowsToRegions(seqRows'), '旧「顺带存上一次结果」逻辑须已替换')

  const fillStart = s.indexOf('const handleFillFigures = async () => {')
  const fillEnd = s.indexOf('const storeSeqRowsToRegions = (', fillStart)
  c.ok(fillStart > 0 && fillEnd > fillStart, '须能找到 handleFillFigures')
  const fill = s.slice(fillStart, fillEnd)
  c.ok(fill.includes('setSeqRows(nextRows)'), '补图须更新行状态')
  c.ok(fill.includes('storeSeqRowsToRegions(nextRows, { pageId: task.pageId, dim: { w: task.pw, h: task.ph }, segments: task.segs })'),
    '补图后须回写区域看板（框也要跟着变）')
  c.ok(fill.includes('区域看板已更新'), '补图提示须说明看板已更新')

  c.ok(!s.includes('const handleSeqApply'), '旧 handleSeqApply 须删除（两步并存会再出现「图上没框」）')
  c.ok(!s.includes('存入区域（{') && !s.includes('handleSeqApply'), '旧「存入区域（N）」按钮须下线')
  c.ok(!s.includes('（待存入）'), '行状态不得再出现「待存入」')
  c.ok(s.includes('已标注：题目区 + 答案区') && s.includes('已标注：题目区')
    && s.includes('未定位，请在区域看板手工框'), '行状态文案须为「已标注：…」')
  c.ok(/<View id="split-region-board">[\s\S]{0,200}<SplitRegionBoard/.test(s), '看板须有 id="split-region-board" 滚动锚点')
  c.ok(s.includes('定位后即在图上标出选框，文字隐藏随题保存'), '副标题须说明定位即标注')
  c.ok(s.includes('直接标到下方区域看板图上（题目区 + 可选答案区，可拖动调整）'), '说明文案须写明定位后直接标到看板')
})

m.test('B1 旧门禁同步：M53 / M60 / M62 / M128 / M215 / M216 / M218 按 D-315 口径修订（语义不降级）', (c) => {
  const mod = (f) => read(`server/scripts/verify/modules/${f}`)
  c.ok(mod('215-d303-split-region-board.mjs').includes('D-315')
    && mod('215-d303-split-region-board.mjs').includes('已标注 ${storedN} 题到区域看板'),
    'M215 须同步 D-315（定位即标注）')
  c.ok(mod('60-seq-input-sheet-and-library-source.mjs').includes('D-315')
    && mod('60-seq-input-sheet-and-library-source.mjs').includes('alwaysEmbed'),
    'M60 须同步 D-315（alwaysEmbed + 定位即标注）')
  c.ok(mod('62-one-crop-one-question-and-answer-crop.mjs').includes('D-315')
    && mod('62-one-crop-one-question-and-answer-crop.mjs').includes('handleSeqApply'),
    'M62 须同步 D-315（旧存入两步下线）')
  c.ok(mod('128-p067-word-source-and-caret.mjs').includes('D-315')
    && mod('128-p067-word-source-and-caret.mjs').includes('alwaysEmbed'),
    'M128 须同步 D-315（FramedInput 适配层 + alwaysEmbed）')
  c.ok(mod('216-d305-box-gesture-shared-and-source-entries.mjs').includes('alwaysEmbed'),
    'M216 须恢复 alwaysEmbed 断言（纠正 D-305 误删）')
  c.ok(mod('218-d307-split-source-unify-and-framed-input.mjs').includes('D-315')
    && mod('218-d307-split-source-unify-and-framed-input.mjs').includes('shellStyle'),
    'M218 须同步 D-315（FramedInput 契约改样式适配层）')
  c.ok(mod('53-recognize-seq-crop.mjs').includes('D-315'), 'M53 须同步 D-315（A13 FramedInput 契约）')
})

m.test('C1 文档闭环：P-154 六栏 / 台账 D-315 / 报告 / 规则 04 / MEMORY / 日志 / 帮助主题 / 说明书 md+html', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), `缺少提案 ${PROPOSAL}`)
  const p = read(PROPOSAL)
  c.ok(/提案号：\s*P-154/.test(p) && /状态：\s*已实施/.test(p) && /关联决策：\s*D-315/.test(p), 'P-154 须标已实施并关联 D-315')
  c.ok(/关联缺口：/.test(p), 'P-154 须写关联缺口')
  for (const h of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(h), `P-154 缺少六栏「${h}」`)
  }
  c.ok(/T（共享组件）[\s\S]*D（调用方/i.test(p) && /X（门禁与文档）/.test(p), 'P-154 ④ 须写 T / D / X 算子')
  c.ok(p.includes('M226') && p.includes('alwaysEmbed') && p.includes('定位即标注'), 'P-154 须引用 M226 / alwaysEmbed / 定位即标注')

  const dec = read(DECISION)
  c.ok(dec.includes('## D-315') && dec.includes('P-154'), 'decision-log 须记 D-315（关联 P-154）')
  c.ok(dec.includes('alwaysEmbed') && dec.includes('定位即标注'), 'D-315 台账须写明 two fixes')

  c.ok(fs.existsSync(path.join(ROOT, REPORT)), `缺少报告 ${REPORT}`)
  const rep = read(REPORT)
  c.ok(/未真机/.test(rep) && /alwaysEmbed/.test(rep) && /ui\/input/.test(rep) && /定位即标注/.test(rep),
    '报告须写明 alwaysEmbed / ui/input / 定位即标注 与未真机边界')

  const r4 = read(RULE04)
  c.ok(r4.includes('D-315') && r4.includes('alwaysEmbed') && r4.includes('FramedInput') && r4.includes('定位即标注'),
    '规则 04 须记 D-315（alwaysEmbed / FramedInput / 定位即标注）')
  const mem = read(MEMORY)
  c.ok(mem.includes('D-315') && mem.includes('alwaysEmbed') && mem.includes('定位即标注'), 'MEMORY 须记 D-315')
  const log = read(LOG)
  c.ok(log.includes('D-315') && log.includes('alwaysEmbed') && log.includes('定位即标注'), '当日日志须记 D-315')

  const help = read(HELP)
  c.ok(help.includes('标到区域看板图上'), '帮助 split 主题须写定位后选框标到看板')
  const srs = read(SRS03)
  c.ok(srs.includes('v3.11') && srs.includes('D-315'), 'GK-SRS-03 须升 v3.11 并记 D-315')
  for (const [label, f] of [['说明书 md', MANUAL_MD], ['说明书 HTML', MANUAL_HTML]]) {
    const s = read(f)
    c.ok(s.includes('D-315') && s.includes('按题号定位，选框直接标到区域看板'), `${label} 须写 D-315 定位即标注`)
    c.ok(!s.includes('按题号存入区域'), `${label} 不得残留旧「按题号存入区域」步骤标题`)
  }
})

export default m
