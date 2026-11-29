// 模块 91（D-129 / D-130）：侧车推理自愈 + 高清校验同尺度 + 学科更名 + 详情页资料入口合并
//
// 🔴 只守静态契约与配置口径。真机「高清能不能过」必须由思傅实测，静态断言不构成已过证据。
//
// 背景（2026-11-21 生产实测）：
//   · 侧车 `gk-ppsv3` 出现过「/healthz 一直 200、/ppsv3 从某刻起全 500（std::exception）」的半死态；
//     supervisor 只探 /healthz ⇒ 自愈永不触发 ⇒ 用户侧表现为「高清每次都不通过内容校验」。
//   · 该半死态的物理成因是大图推理内存贴顶（MemoryPeak 2.15G / Max 2.4G），
//     而校验偏偏会再拿 2x 处理图（2560）去跑一次 OCR ⇒ 峰值更高、更容易坏。
//     ⇒ 治本 2：校验前把两张图归一到同一长边（默认 1280）再 OCR。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M91', '侧车推理自愈 + 高清校验同尺度 + 学科更名 + 资料入口合并（D-129/D-130）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

m.test('A1 侧车半死态自愈：/healthz 与 /ppsv3 两条信号分开判', (c) => {
  const sup = read('server/src/ocr/sidecar.supervisor.ts')
  c.ok(/inferFailThreshold/.test(sup), '须有「推理连续失败」阈值配置')
  c.ok(/reportInferenceFailure\(reason: string\)/.test(sup), '须提供推理失败上报入口（由客户端调用）')
  c.ok(/reportInferenceSuccess\(\)/.test(sup), '须提供推理成功复位（偶发单次失败不得累积成重启）')
  c.ok(/healStalledInference/.test(sup), '达阈值须立即自愈（不等 monitor tick）')
  c.ok(
    /private async selfCheck\(\)[\s\S]{0,600}inferenceStalled\(\)/.test(sup),
    'selfCheck 须把「推理已坏」并入不健康判定（只探 /healthz 正是本次漏掉的缺口）',
  )
  c.ok(/runUnit\('restart', this\.cfg\.unit\)/.test(sup), '单元模式自愈须重启 systemd 单元')

  const cli = read('server/src/ocr/ppsv3.client.ts')
  c.ok(/if \(res\.status >= 500\) this\.onInferenceFailure/.test(cli), '5xx 须上报推理失败（4xx 是请求问题，不计）')
  c.ok(/onInferenceSuccess\?\.\(\)/.test(cli), '2xx 且结构正常须复位计数')
  c.ok(/timedOut/.test(cli) && /TimeoutError/.test(cli), '超时/中断同样算推理坏（推理卡死时 healthz 仍 200）')
  c.ok(/wired = sup\.baseUrl === this\.baseUrl/.test(cli), '只回报给指向同一 baseUrl 的 supervisor（别误触发别的实例）')
})

m.test('A2 高清校验同尺度：两张图归一到同一长边再 OCR', (c) => {
  const svc = read('server/src/image/image.service.ts')
  c.ok(/IMG_OCR_VERIFY_EDGE/.test(svc), '须有校验归一长边配置（默认 1280）')
  // P-074 R12：normalizeEdge（只缩不放）已改为 normalizeToOne（统一锚点），断言随之改函数名，语义不变
  c.ok(/const normalizeToOne = async \(buf: Buffer, from: number\)/.test(svc), '须有归一函数（R12 后名为 normalizeToOne，须接收目标长边锚点）')
  c.ok(/fit: 'inside'[\s\S]{0,80}kernel: 'lanczos3'/.test(svc), '等比缩放（不得拉伸变形）')
  c.ok(
    /verifyOcrConsistency\(\s*srcBuffer,/.test(svc),
    '原图 buffer 须直接传入（不重复下载），否则无法归一',
  )
  c.ok(
    !/verifyOcrConsistency\(\s*dto\.image_url,/.test(svc),
    '⛔ 不得再传 URL 进校验（P-074 R7：URL 通道必经 WebP q80，会把零增强的图压到 0.750 误杀）',
  )
  c.ok(/OCR 一致性校验输入归一/.test(svc), '须在日志里明示归一了多少（便于回看 2560 峰值是否消失）')
  // 归一后仍走 fail-closed：校验失败/超时一律回退原图（D-054 口径不得回退成放行）
  // 跨行匹配：R9 给 catch 的 return 加了 imageMetrics 观测字段，格式变了、语义没变。
  c.ok(/accept: false,[\s\S]{0,120}?verified: false,[\s\S]{0,200}?reason: `一致性校验未完成/.test(svc), '校验异常须 fail-closed 回退原图')
})

m.test('A3 学科更名：政治 → 道法（只改名字，不动 id/归属）', (c) => {
  const types = read('server/src/subjects/subjects.types.ts')
  c.ok(/\{ name: '道法', color: 'pink-500', sort_order: 9 \}/.test(types), '默认学科须为「道法」')
  c.ok(!/\{ name: '政治'/.test(types), '默认学科不得再有「政治」（否则新用户两套并存）')

  const api = read('src/services/api.ts')
  c.ok(/道法: \['道法', '政治',/.test(api), '识别结果归科须以「道法」为 canon，「政治」作别名')

  const cur = read('server/src/shared/curriculum-topics.ts')
  c.ok(/politics:\s*\{ projectName: '道法'/.test(cur), '课标映射 projectName 须与 DEFAULT_SUBJECTS 逐字一致')

  const mig = read('migrations/0038_rename_subject_politics_to_daofa.sql')
  c.ok(/update subjects/i.test(mig) && /set name = '道法'/.test(mig), '须有存量数据更名迁移')
  c.ok(/where s\.name = '政治'/.test(mig), '迁移只改名为「政治」的行（幂等）')
  c.ok(/not exists/i.test(mig), '须防 unique(user_id,name) 冲撞（个别用户已自建「道法」时跳过而不是整体失败）')
  c.ok(!/delete\s+from/i.test(mig), '禁止用删行实现更名（会连带丢 subject_id 归属）')
})

m.test('A4 详情页答案区入口合并：资料库 / 裁剪资料库 → 一个入口', (c) => {
  const a = read('src/components/answer-editor.tsx')
  // 只禁「按钮文案」；注释里保留历史说明是允许的（记录为什么要合并）
  c.ok(!/>裁剪资料库</.test(a), '「裁剪资料库」按钮须已下线')
  c.ok(/handlePickLibraryUnified/.test(a), '须有「选完再问整份/裁剪」的统一入口')
  c.ok(/showActionSheet\(\{[\s\S]{0,160}整份加入答案（原件）/.test(a), '图片/PDF 选完须给两个动作，而不是提前分成两个按钮')
  c.ok(/if \(!croppable\)[\s\S]{0,120}handlePickLibrary\(d\)/.test(a), 'Word/TXT 无从裁起 ⇒ 不问，直接整份加入')
  c.ok(!/pickerCrop/.test(a), '旧的二选一开关须彻底移除（留着就会有第二套分流逻辑）')
  // 「资料」（微信聊天文件）与「资料库」（云端）来源不同，必须仍是两个键
  c.ok(/<Text className="block text-xs">文件<\/Text>/.test(a), '微信聊天文件入口须改叫「文件」（与「资料库」区分来源）')
  c.ok(/<Text className="block text-xs">资料库<\/Text>/.test(a), '资料库入口保留')
  c.ok(/KB_SEARCH_ENABLED && \(/.test(a), '「资料库搜题」是纯检索，按 B 保留')
})

m.test('A5 回退提示说人话：不露阈值/分数/算法名词（D-131／P-074 R2 起分两套）', (c) => {
  const svc = read('server/src/image/image.service.ts')
  const start = svc.indexOf('notice: ocrFallback')
  const end = svc.indexOf('// 限流诊断', start)
  const block = start >= 0 && end > start ? svc.slice(start, end) : ''
  c.ok(block.length > 0, '回退分支仍须弹提示（否则用户只看到「点了没反应」）')
  // 只检查真正会弹给用户看的字符串；注释里的分数说明不算。
  // ⚠️ 剔掉 `'low-score'` 这类枚举字面量，否则「不得出现 score」会被它自己绊倒
  //    （P-074 R2 把 reasonCode 写进了同一个表达式）。
  const lits = (block.match(/'(?:[^'\\]|\\.)*'/g) || []).filter(
    (s) => !/^'(low-score|timeout|unavailable|warn|info)'$/.test(s),
  )
  const text = lits.join('|')
  // ① 图片确实退化（low-score）：原 D-131 口径不变
  c.ok(/这次处理不适合这张图片，已保留原图/.test(text), '标题须说清「这张图不适合 + 原图还在」')
  c.ok(/文字变得不容易识别/.test(text), '正文须说清后果：处理影响了文字识别')
  c.ok(/已经保留原来的图片/.test(text), '正文须说清结果：已回退原图，没有白点')
  c.ok(/降低处理强度/.test(text) && /放大倍数/.test(text), '须给出用户能操作的替代方案')
  // ② 服务侧没做成（timeout / unavailable）：P-074 R2 新增，不得指控图片
  const farAt = text.indexOf('这次没能核对处理效果')
  c.ok(farAt > 0, '超时/服务不可用须有独立文案，不得沿用「这张图片不适合」')
  c.ok(
    !/不适合这张图片|文字变得不容易识别/.test(text.slice(farAt)),
    '服务侧文案不得暗示图片有问题（18:24 侧车内存贴顶被讲成图片问题的原形）',
  )
  // 两套文案都受同一条红线约束
  c.ok(
    !/阈值|一致性|识别率|OCR|toFixed|score/.test(text),
    '用户提示不得出现阈值/一致性分数/算法名词（家长看不懂，正是本次反馈）',
  )
  // 诊断信息不能一起丢：仍留在 debug 字段供排查看分数
  c.ok(/ocrScore: verifyInfo\?\.consistency\?\.score/.test(svc), '分数仍须留在 debug.ocrScore 供排查')
  c.ok(/ocrReason: verifyInfo\?\.reason/.test(svc), '原因仍须留在 debug.ocrReason 供排查')
})

export default m
