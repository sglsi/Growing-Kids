// 模块 60：题号输入层 / 加入题目位置 / 错题提取从资料库选文件（D-080）
//
// 🔴 只守静态契约：真机打字光标是否还会跑、资料库选 PDF 后页图是否正确，
//    必须由思傅真机验收。静态断言不构成「真机已过」证据。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M60', '题号输入层 / 加入题目位置 / 资料库选来源文件（D-080）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const REC = 'src/pages/recognize/index.tsx'
const PICKER = 'src/components/material-picker.tsx'

// ⚠️ D-081（同日）撤销了 D-080 的弹层方案：弹层里打字看不到内容，且用户要边看原图边输入。
// ⚠️ D-130（2026-11-21 思傅）：页顶那张「题号提取 · 在这里输入题号」卡片与「按题号提取」卡片
//    是同一个功能的两张脸（一个真输入、一个假输入点了跳回顶部）⇒ 只保留一张，
//    输入框并入「题号提取」卡片本体。这里改为守「只有一个题号输入」的新契约。
m.test('A1 题号输入：只有一处原生输入，不再有重复卡片', (c) => {
  const s = read(REC)
  c.ok(!/id="seq-top-input"/.test(s), 'D-130：页顶重复的「题号提取」卡片须已删除')
  c.ok(!/题号提取 · 在这里输入题号<\/Text>/.test(s), 'D-130：旧卡片标题不得回流（同名两张卡=用户无法分辨）')
  c.ok(!/SeqSpecInputSheet/.test(s), 'D-080 的弹层组件必须撤销（打字时看不到已输入内容）')
  c.ok(!/fixed inset-0/.test(s), '不许再盖一层全屏弹层')
  c.ok(/当前题号：\{seqInput\}/.test(s), '须有回显，已输入内容看得见')
  c.ok(/adjustPosition=\{false\}/.test(s), '不许微信再上推页面')
  c.ok(/cursorSpacing=\{24\}/.test(s), '光标与键盘之间须留空隙')

  const cardStart = s.indexOf('D-303：按题号提取 ——')
  const cardEnd = s.indexOf('D-303：区域看板', cardStart)
  const card = s.slice(cardStart, cardEnd)
  c.ok(/<FramedInput[\s\S]{0,1200}value=\{seqInput\}/.test(card), 'D-307：题号输入走共享 FramedInput，且在「题号提取」卡片内（唯一打字处）')
  c.ok(/placeholder="输入题号/.test(card), '输入框须自带占位说明')
  c.ok(!/scrollTo\(0\)/.test(card), 'D-130：不再「跳回页顶再输入」，输入框就在本卡')
  c.ok(/id="seq-inline-input"/.test(card), '须有稳定的容器 id 供键盘避让测量（量容器不量原生 input）')
  c.ok(!/<FramedInput[\s\S]{0,400}\balwaysEmbed\b/.test(card),
    'D-316：题号输入不下发 alwaysEmbed（D-305 真机：同层渲染下占位/输入文字脱离边框）')
  c.ok(!/id="seq-quick-input"[\s\S]{0,300}\balwaysEmbed\b/.test(s),
    'D-316：序号快选同样不下发 alwaysEmbed')
  c.ok(read('src/components/ui/framed-input.tsx').includes('height: innerHeight') && read('src/components/ui/framed-input.tsx').includes('lineHeight: `${innerHeight}px`'),
    'D-316：框内几何由 FramedInput 内层显式 height/lineHeight 定死')
  c.ok(/onFocus=\{\(\) => \{ setSeqTopFocus\(true\); kb\.reveal\('#seq-inline-input'\) \}\}/.test(card),
    '聚焦时须调 kb.reveal，把输入框滚到键盘上方')
  c.ok(/onClick=\{\(\) => \{ setSeqTopFocus\(true\); kb\.reveal\('#seq-inline-input'\) \}\}/.test(card),
    '点外层容器聚焦时同样要 reveal（focus 受控走这条路径）')
  c.ok(/id="seq-quick-input"/.test(s) && /onFocus=\{\(\) => kb\.reveal\('#seq-quick-input'\)\}/.test(s),
    '序号快选同在 ScrollView 下方，也须接同一套键盘避让')
  c.ok(!/defaultValue\s*=/.test(s), '不许下发 defaultValue 属性（会覆盖原生当前文本、光标甩末尾）')
  const pagesAt = s.indexOf('>来源页<')
  c.ok(pagesAt > 0 && cardStart > pagesAt, '「题号提取」卡片须在来源页之后（打字时原图仍在上方可见）')
  // D-307：来源页只有一个统一入口「添加图片」，点开菜单承接拍照/相册 与 从资料库选择 两条路径
  const emptyStart = s.indexOf('{!curPage ? (')
  const emptyEnd = s.indexOf(') : (', emptyStart)
  c.ok(emptyStart > 0 && emptyEnd > emptyStart, '须能找到来源页空态分支')
  const empty = s.slice(emptyStart, emptyEnd)
  c.ok((empty.match(/w-full h-36 rounded-xl/g) || []).length === 1,
    'D-307：来源页空态只保留一个「添加图片」卡片（两条来源收进同一菜单，不再并排两块）')
  c.ok(/onClick=\{\(\) => setAddSourceSheet\(true\)\}/.test(empty), 'D-307：空态卡片点击打开「添加图片」菜单')
  c.ok(/添加图片/.test(empty), 'D-307：入口文案统一为「添加图片」')
  c.ok(!/mt-2 rounded-lg border border-border px-3 py-1/.test(empty),
    'D-305：不得再把「从资料库选择文件」做成嵌在拍照框里的小按钮')
  c.ok(!/从资料库选择文件/.test(empty), 'D-307：旧的并列来源卡片文案须已收口')
  c.ok(/<ActionSheet[\s\S]{0,500}拍照 \/ 相册选择[\s\S]{0,400}从资料库选择/.test(s),
    'D-307：添加图片菜单须包含拍照/相册 与 从资料库选择 两条路径')
  c.ok(/from '@\/components\/action-sheet'/.test(s), 'D-307：复用页内 ActionSheet（不用原生 showActionSheet）')
})

m.test('A2 输入光标纪律：同步上抛 + flushSync + 丢非字符串回抛', (c) => {
  const s = read(REC)
  c.ok(/import \{ flushSync \} from '@tarojs\/react'/.test(s), '必须用 Taro 的 flushSync（不是 react-dom 的）')
  c.ok(
    /const handleSeqInput = \(e: \{ detail\?: \{ value\?: string \} \}\) => \{[\s\S]{0,200}if \(typeof next !== 'string'\) return/.test(s),
    'detail.value 不是字符串的回抛事件须丢掉（否则会把刚打的字清空）',
  )
  c.ok(
    /flushSync\(\(\) => setSeqInput\(next\)\)/.test(s),
    'input 事件里当场同步刷新，让 Taro 恢复受控值时看到的值等于本拍文本',
  )
  c.ok(/value=\{seqInput\}/.test(s), '受控 value 必须传（不传时微信打不进字）')
  c.ok(!/setTimeout[\s\S]{0,80}setSeqInput/.test(s), '不许延迟上抛（实测会把文本改回上一拍）')
})

m.test('A3 定位即标注：旧「存入区域」两步按钮下线（D-315）', (c) => {
  const s = read(REC)
  c.ok(!/handleSeqApply/.test(s), 'D-315：旧「存入区域」两步按钮与处理函数须已下线（定位成功即按题号写入区域看板）')
  c.ok(!/存入区域（\{seqRows/.test(s), 'D-315：不得保留「存入区域（N）」按钮')
  const cardStart = s.indexOf('D-303：按题号提取 ——')
  const cardEnd = s.indexOf('D-303：区域看板', cardStart)
  const card = s.slice(cardStart, cardEnd)
  c.ok(card.includes('已标注：题目区'), 'D-315：逐题状态须显示已标注（不再写待存入）')
  c.ok(!card.includes('待存入'), 'D-315：题号提取卡片不得再出现「待存入」')
  c.ok(s.includes('<View id="split-region-board">') && s.includes("revealRecognitionResult('#split-region-board')"),
    'D-315：看板须有稳定锚点 id 并在定位标注后滚到看板（选框标上就看得见）')
})

m.test('A4 错题提取从资料库选文件：PDF 出页图 / 图片直用 / 其它格式不静默跳过', (c) => {
  const s = read(REC)
  c.ok(/const addBoardPagesFromLibraryDoc = async \(d: LibraryDoc, offset = 0\)/.test(s), '须有资料库文件 → 来源页的处理函数（带续加偏移）')
  c.ok(/await appendDocPageImages\(d\.url, room\)/.test(s), '资料库 PDF 须走与本地 PDF 相同的页图渲染链')
  c.ok(/const isPdf = [\s\S]{0,160}appendDocPageImages/.test(s), 'PDF 判定须在渲染前完成')
  c.ok(/const isImage = \/\^image\\\/\//.test(s), '图片按 mime 判定')
  c.ok(/url: d\.url,[\s\S]{0,80}w: d\.width \|\| 0/.test(s), '资料库图片直接用云端 URL 作来源页，不再二次上传')
  // P-067 / D-175：Word 已支持（抽内嵌图片作来源页），TXT 仍明确拒绝
  c.ok(s.includes("const isWord = /\\.docx?$/i"), 'Word 须单独判定，不再和 TXT 一起拒绝')
  c.ok(/fetchDocxImagePages\(d\.id, batch, offset\)/.test(s), 'Word 须走服务端抽图接口（分批+偏移），不能静默跳过')
  c.ok(/TXT 没有页图/.test(s), 'TXT 仍须明确告知不支持，不能静默跳过')
  c.ok(/const cap = wordDoc \? MAX_WORD_BOARD_PAGES : MAX_BOARD_PAGES/.test(s), '资料库导入按来源走页数上限（Word 可续加）')

  const picker = read(PICKER)
  c.ok(/export default function MaterialPicker\(/.test(picker), '复用现有资料库选择器，不另造一套')
  c.ok(/fetchLibrary\(\{\s*pageSize: 100,/.test(picker), '选择器须从 /api/library 拉真实资料')
  c.ok(/pickerForBoard \? '从资料库选择来源文件' : '从资料库选择文档'/.test(s), '同一弹窗按场景切换标题')
  c.ok(/if \(pickerForBoard\) void addBoardPagesFromLibraryDoc\(d\)/.test(s), '选中后须按场景分派到错题提取')
  const entries = (s.match(/setPickerForBoard\(true\); setPicker\(true\)/g) || []).length
  c.ok(entries >= 1, `D-307：来源页「添加图片」菜单须能打开资料库（实际 ${entries} 处）`)
  c.ok(!/从资料库选择<\/Text>/.test(s) && !/从 PDF 取页图<\/Text>/.test(s),
    'D-307：题号提取不再重复放从 PDF 取页图 / 从资料库选择两个来源输入入口')
})

export default m
