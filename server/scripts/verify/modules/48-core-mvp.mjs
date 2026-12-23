// 模块 48：核心功能回归守卫（D-054）
//
// 守 2026-11-14「先给用户一个能用的小程序」这轮的五类改动，都是改完容易
// 被后续迭代悄悄盖掉的点：
//
// ① 导出带图：OCR 只把题干转成文字，几何图/图表/示意图留在题块照片里。
//    document.service.ts 原先 100% 纯文本（连 ImageRun 都没 import），
//    ocr.service.ts 只认公网 URL，识别页草稿传的是 storage key ⇒ 三条导出
//    路线全部「只有文字」，打印出来孩子没法作答。
// ② 智能高清：默认档是「黑白」且点开即前端整图硬二值化，彩色插图/照片
//    灰阶全丢；结果一键覆盖原图、无对比无撤销。本轮只加护栏不动算法。
// ③ 去手写（功能不完善）入口收起、实现保留。
// ④ 学习手册页注册与入口（原拟名「功能一览」，按内容实质改名）。
// ⑤ D-055：资料库搜题按 B 保留 + 常驻声明 + 「不判定用户自录答案」口径。
//
// 🔴 本模块只守静态契约，不碰判定层、不宣称任何效果。
//    资料库搜题的三道门（T0／第二层准入／G8）仍未过，保留入口是产品裁决，不是签核。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M48', '核心功能回归守卫：导出带图 / 高清护栏 / 入口收敛 / 学习手册 / 资料库口径（D-054+D-055）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const DOC_SVC = 'server/src/document/document.service.ts'
const PDF_SVC = 'server/src/pdf/pdf.service.ts'
const OCR_SVC = 'server/src/ocr/ocr.service.ts'
const IMG_SVC = 'server/src/image/image.service.ts'
const IMG_CTRL = 'server/src/image/image.controller.ts'
const EDITOR = 'src/components/image-editor.tsx'
const ANSWER_EDITOR = 'src/components/answer-editor.tsx'
const INDEX = 'src/pages/index/index.tsx'
const SUBJECT = 'src/pages/subject/index.tsx'
const RECOGNIZE = 'src/pages/recognize/index.tsx'
const PROFILE = 'src/pages/profile/index.tsx'
const CONFIG = 'src/app.config.ts'
const GUIDE = 'src/pages/guide/index.tsx'
const ANSWER_SVC = 'server/src/answer-search/answer-search.service.ts'

// ---------- A 导出必须带图 ----------
m.test('A1 汇总 Word 导出嵌入题面图（不再 100% 纯文本）', (c) => {
  const d = read(DOC_SVC)
  c.ok(d.includes('ImageRun'), 'document.service.ts 必须 import ImageRun')
  c.ok(d.includes('imageParagraphs'), '必须调用图片段落生成')
  c.ok(d.includes('question_images') && d.includes('answer_images'), 'RawRow 必须声明两类图片字段')
  c.ok(d.includes('StorageService') && d.includes('readObject'), '必须走服务端直读，避免回环地址 404')
  c.ok(d.includes('type: img.type'), 'ImageRun 必须显式传 type，否则 Word 里图裂')
})

m.test('A2 答案图只在 include_answers 卷里出现', (c) => {
  const d = read(DOC_SVC)
  const withAnswers = d.indexOf('const withAnswers = params.include_answers === true')
  const answerImages = d.indexOf('const answerImageKeys')
  c.ok(withAnswers > 0 && answerImages > withAnswers, '答案图读取必须在 withAnswers 判定之后')
  c.ok(d.indexOf('questionImageKeys') < withAnswers, '题面图须在 withAnswers 之前，不受 include_answers 影响')
})

m.test('A3 复习本合成：纯文字题不再 400，题干作为文本块入列', (c) => {
  const p = read(PDF_SVC)
  c.ok(p.includes('#t-stem'), '无题面图时必须有题干文本块')
  // 🔴 D-155 起「文字 or 整题图」由 resolveFigureMode 档位互斥决定，PDF 不再写
  //   「有图就整题用图」（那样会丢用户改过的题干）。旧断言要字面量 qImages.length，
  //   实现改成 forEach 后该字面量消失 ⇒ 改守语义：档位驱动 + 题面图逐张入列。
  //   档位本身的行为由 M114（tsc 单编真执行）守，这里只守 PDF 侧的接线。
  c.ok(/if \(decision\.withStem && stem\)/.test(p), '题干文字须受 withStem 档控制才进卷')
  c.ok(/if \(decision\.withWhole\)/.test(p), '整题裁块须受 withWhole 档控制才进卷')
  c.ok(/qImages\.forEach/.test(p), '整题裁块档须把题面图逐张入列')
  c.ok(p.includes('aImages'), '含答案卷须带答案图')
  c.ok(p.includes('练习卷不带') || p.includes('答疑解惑'), '答案图不得进纯练习卷')
})

m.test('A4 识别页「另存 Word」把题面图 key 传给后端', (c) => {
  const r = read(RECOGNIZE)
  const o = read(OCR_SVC)
  // D-278 起统一走 collectDocxImages（纯函数：题面图在前/答案图在后 + 同 key 全卷只嵌一次）
  const lib = read('src/lib/recognize-image-keys.ts')
  c.ok(r.includes('collectDocxImages(src)') && r.includes('images: docxImages[i]'), '识别页必须把 question_image_keys 填进 images（collectDocxImages）')
  c.ok(lib.includes('question_image_keys') && lib.includes('answer_image_keys'), 'collectDocxImages 必须合并两类图片 key')
  c.ok(o.includes('readObject(u)') || o.includes('readObject('), '后端 fetchDocxImage 必须支持 storage key')
  c.ok(o.includes('isUrl'), '公网 URL 分支仍须保留（#150 手动裁剪图）')
})

// ---------- B 智能高清护栏 ----------
m.test('B1 默认档不得是黑白（D-234 起相机两端统一默认增亮），且不会自动出黑白预览', (c) => {
  const e = read(EDITOR)
  const cam = read('src/lib/camera-enhance.ts')
  c.ok(/CAMERA_DEFAULT_PRESET = 'brighten'/.test(cam), '相机默认档须为增亮（两端统一），不得回退到黑白')
  c.ok(/useState<string>\(cameraDefaultPreset\(\)\)/.test(e), 'activePreset 初值须取 cameraDefaultPreset()')
  c.ok(!/pickEnhanceModeLocal\('bw'\)/.test(e), '不得再自动出黑白预览（黑白必须用户显式选择）')
})

m.test('B2 预览/成品输出为 PNG，避免二值图 JPEG 振铃', (c) => {
  const e = read(EDITOR)
  c.ok(e.includes("fileType: 'png'"), '本地预览须无损输出')
  c.ok(e.includes('PNG 无损'), '改动理由须写在代码里')
  // 裁剪/旋转的 exportEdited() 仍用 jpg q0.95（有意修改、与本轮无关），
  // 故只允许存在 1 处；若预览输出再加回 jpg 就会变成 2 处而被拦下。
  c.eq((e.match(/quality: 0\.95/g) || []).length, 1, '仅裁剪导出保留 jpg q0.95')
})

m.test('B3 破坏性参数已收敛（统一像素引擎护栏常量仍在，放宽即拦）', (c) => {
  const p = read('src/lib/preset-pixels.ts')
  c.ok(p.includes('PRESET_LUT_SIZE = 2048'), '色阶 LUT 须为 2048 项（降到 256 有量化误差）')
  c.ok(p.includes('PRESET_PAPER_LO = 0.75'), '纸面峰搜索下沿 0.75（防墨峰误判洗白）')
  c.ok(p.includes('PRESET_INK_PCT = 0.01'), '黑场取 p1（不得吃掉画面最暗 2% 当黑场）')
  c.ok(p.includes('PRESET_MIN_SPAN = 0.08'), '黑场最小跨度防低对比除零过冲')
  c.ok(p.includes('PRESET_SHARPEN_MAX = 0.45'), '锐化上限 0.45（D-231 克制原则）')
  c.ok(p.includes('brighten: [0.95, 0.95]') && p.includes('bw: [1.25, 1.30]'), '四档 gamma 表须保留')
})

m.test('B4 黑白模式需二次确认，且 OCR 校验失败回退原图', (c) => {
  const e = read(EDITOR)
  const s = read(IMG_SVC)
  c.ok(e.includes('黑白模式会丢失颜色'), '显式选黑白也要说清代价')
  c.ok(s.includes('一致性校验失败，回退原图'), '校验失败不得放行未经验证的处理图')
  c.ok(/return \{\s*accept: false,\s*verified: false/.test(s), 'catch 必须 fail-closed')
})

m.test('B5 高清结果不覆盖原图', (c) => {
  // D-309：首页/复习本共用 useTimelineImageEditor，增强另存规则收口到共享 hook
  const hook = read('src/lib/use-timeline-image-editor.ts')
  c.ok(hook.includes("archiveTo: 'source'") && hook.includes('createLibrarySource'),
    '共享编辑器 hook：增强结果须另存为母卷/来源图（D-286，不再建普通题目条目）')
  c.ok(hook.includes("editorAction === 'enhance' || editorAction === 'auto'"), '共享编辑器 hook：仅增强类动作另存')
  for (const [name, f] of [['首页', INDEX], ['复习本', SUBJECT]]) {
    const s = read(f)
    c.ok(/from '@\/lib\/use-timeline-image-editor'/.test(s), `${name}：须接入共享编辑器 hook（D-309）`)
    c.ok(s.includes("confirmText=\"另存为新图片\""), `${name}：按钮文案不得再承诺替换原图`)
  }
})

// ---------- C 入口收起 ----------
m.test('C1 去手写入口四处收起（实现保留）', (c) => {
  // 断言口径（D-128 收紧）：只看「入口按钮」，不看内部调用。
  // image-editor 内部仍保留 handleAi('erase_v2', '去手写', …) 与框选补擦 UI（实现保留待开放），
  // 所以只能用 label 形态精确匹配入口；早先只查 `{ action: 'erase_v2', label: '去手写'`
  // 这一种对象字面量写法，漏掉了识别页 <ImgActionBtn label="去手写" /> 的实心按钮。
  for (const [name, f] of [['首页', INDEX], ['复习本', SUBJECT], ['图片编辑器', EDITOR], ['识别/录入页', RECOGNIZE]]) {
    const s = read(f)
    c.ok(!s.includes(`label="去手写"`) && !s.includes(`label: '去手写'`) && !s.includes(`label: "去手写"`),
      `${name}：不得渲染去手写入口（label 形态一律禁）`)
  }
  c.ok(read(IMG_CTRL).includes('erase_v2: false'), 'capabilities 不得再声明去手写可用')
  // 去手写的「红/蓝笔卷模式」开关是它的附属交互：没有入口时不该单独露出
  const ed = read(EDITOR)
  c.ok(!/\{!cropOnly && \(\s*<View className="flex flex-row items-center justify-center mb-4" onClick=\{\(\) => setColorPenMode/.test(ed),
    '红/蓝笔卷开关须挂在「真做过去手写」条件下，否则是无意义的死开关')
})

m.test('C2 资料库搜题按 B 保留：入口在 + 常驻声明', (c) => {
  const a = read(ANSWER_EDITOR)
  c.ok(a.includes('const KB_SEARCH_ENABLED = true'), 'D-055 思傅拍板按 B ⇒ 开关必须为 true')
  c.ok(a.includes('{KB_SEARCH_ENABLED && ('), '按钮仍须受开关包裹，实现不得删')
  c.ok(a.includes('const KB_SEARCH_NOTICE'), '必须定义常驻声明文案')
  c.ok(a.includes('{KB_SEARCH_ENABLED ? ('), '声明必须独立于结果卡片常驻渲染')
  c.ok(a.indexOf('{KB_SEARCH_ENABLED ? (') < a.indexOf('{candidate ? ('),
    '常驻声明的渲染位置须排在任何检索结果卡片之前（先给声明、后给内容）')
  c.ok(a.includes('不判定你录入的答案') && a.includes('不需要核对，也不用存疑'),
    '口径须写明：不判定、不核对、不制造疑虑')
  c.ok(a.includes('检索范围包括'), '须如实写检索范围，不得照抄「仅供本人资料检索」这句虚假陈述')
  c.ok(a.includes('T0 硬门') && a.includes('review_events'), '三门未过的事实须留在代码里，避免后人误当签核通过')
})

m.test('C3 检索结果不再出现核对/疑虑话术，且缓存已失效', (c) => {
  const s = read(ANSWER_SVC)
  for (const bad of ['请核对后采纳', '核对后再采纳', '按来源核对后采纳', '自行核对']) {
    c.ok(!s.includes(bad), `服务端 note 仍含旧话术：${bad}`)
  }
  c.ok(s.includes("const CACHE_VERSION = 'v17'"), 'note 文案变了必须 bump，否则老缓存吐旧话术')
  c.ok(s.includes("${CACHE_VERSION}:${question}"), '版本须参与 qHash，bump 才有效')
  const a = read(ANSWER_EDITOR)
  c.ok(!a.includes('请打开文件核对原题与解析后采纳'), '前端来源卡片不得再要求核对后采纳')
  c.ok(!a.includes('找到这道题的参考答案'), '不得把资料库内容摆成与用户自录答案对立的「参考答案」')
})

m.test('C4 覆盖自录答案前须显式确认（D-055 照办②）', (c) => {
  const a = read(ANSWER_EDITOR)
  c.ok(a.includes('hasOwnAnswer'), '须显式判定是否已有自录答案')
  c.ok(a.includes('text.trim() || atts.length || item?.content?.answer?.trim()'),
    '判定须覆盖编辑态文本/附件/已存答案，漏一种就会静默覆盖刚录入未保存的内容')
  c.ok(a.includes("title: '这道题已有你录入的答案'") && a.includes('替换你已录入的内容'),
    '二次确认须如实说明会替换，不得含糊或暗示用户答案有误')
  c.ok((a.match(/void doAdopt\(\)/g) || []).length === 2,
    '写入只能发生在「无自录答案」与「用户已确认」两条路径')
  // 只切 handleAdopt 的函数体：文件里另有两处手动保存也调 saveAnswer，
  // 用全文 indexOf 比对会误报，必须确认「确认门之前」这一段里没有写入。
  const gate = a.slice(a.indexOf('const handleAdopt'), a.indexOf('const doAdopt'))
  c.ok(gate.length > 0 && gate.includes('Taro.showModal({') && !gate.includes('saveAnswer('),
    '二次确认之前不得发生任何写入')
})

// ---------- D 学习手册 ----------
m.test('D1 学习手册页已注册且有入口', (c) => {
  c.ok(read(CONFIG).includes("'pages/guide/index'"), 'app.config.ts 须注册路由')
  c.ok(read(PROFILE).includes("url: '/pages/guide/index'"), '我的页须有入口')
  c.ok(fs.existsSync(path.join(ROOT, GUIDE)), '页面文件须存在')
})

m.test('D2 学习手册内容覆盖四段方法说明与功能一览', (c) => {
  const g = read(GUIDE)
  c.ok(g.includes('学习手册'), '页面标题须为「学习手册」')
  for (const key of ['收拢起来', '过几天再做一次', '错题为什么要改', '记录与回顾', '功能一览']) {
    c.ok(g.includes(key), `缺少章节：${key}`)
  }
  c.ok(g.includes('不对学习效果或成绩作任何承诺'), '必须写明不承诺效果（合规定位）')
  // P-114（D-273）修订：加「去这里」后不再断言无 navigateTo；改为零网络 + 跳转只到已注册路由、tab 走 switchTab
  c.ok(!/Taro\.request\(|wx\.request\(|\bfetch\(/.test(g), '纯静态页：无网络请求')
  c.ok(/TAB_ROUTES\.includes\(t\.go\.route\)/.test(g) && /Taro\.switchTab\(\{ url \}\)/.test(g) && /Taro\.navigateTo\(\{ url \}\)/.test(g),
    '跳转分流：tab 页走 switchTab（不带 query）、非 tab 页走 navigateTo')
  const cfg = read(CONFIG)
  const navUrls = [...g.matchAll(/url:\s*'(\/pages\/[^']+)'/g)].map((x) => x[1].slice(1))
  c.ok(navUrls.length > 0 && navUrls.every((u) => cfg.includes(`'${u}'`)), '字面量跳转只到已注册页面')
  c.ok(g.includes('/pages/profile/index'), '底部反馈入口指向已注册的「我的」页')
})

export default m
