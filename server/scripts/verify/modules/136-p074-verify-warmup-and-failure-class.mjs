// 模块 136：智能高清一致性校验——冷启不占预算 + 失败原因分级（P-074 R1/R2）
//
// 背景（2026-11-29 生产实测，报告 `docs/reports/智能高清连续回退诊断-20261129.md`）：
//   · `enhance x2` 对真实文档图**连续三次** ocrFallback=true 返回原图，三个原因互不相干：
//     ① 侧车冷启：端口就绪 2s + 预热 14643ms **落在 45s 校验预算内**，再加冷态首发推理 19.2s
//        ⇒ 报「超时」。7 天启动 30 次（空闲 15min 就回收，家长使用稀疏 ⇒ 几乎每次冷启）。
//     ② 侧车内存贴顶（MemoryCurrent 1960 / High 2200MB）抛 std::exception
//        ⇒ 日志与弹窗都写成「这张图片不适合」，服务端自己的故障被讲成用户照片的问题。
//     ③ 指标判罚（双向 Jaccard 惩罚「多认字」）→ 属 R3，已由 D-187 改为多重集召回，
//        判定口径由 M137 负责，**本模块不锁**。
//
// 本模块只锁 R1/R2 两条：
//   R1 计时器必须在「唤醒+预热」之后才创建（预热不计入预算）；
//   R2 三类失败必须可分（low-score / timeout / unavailable），且**只有 low-score** 允许暗示图片有问题。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M136', '智能高清校验：冷启不占预算 + 失败原因分级（P-074 R1/R2）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const SERVICE = 'server/src/image/image.service.ts'
const TYPES = 'server/src/image/image.types.ts'
const EDITOR = 'src/components/image-editor.tsx'

/** 取 `verifyOcrConsistency` 的函数体（按花括号配平，避免截到别处） */
function verifyBody(src) {
  const at = src.indexOf('private async verifyOcrConsistency(')
  if (at < 0) return ''
  const open = src.indexOf('{', src.indexOf('> {', at) >= 0 ? src.indexOf('> {', at) : at)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(at, i + 1)
    }
  }
  return src.slice(at)
}

/**
 * 取出「notice: ocrFallback ... 」到「// 限流诊断」之间的提示分支，并抽取**用户可见字符串**。
 * 只取字符串字面量（注释里的阈值/分数说明不算），再剔掉 status 类的枚举字面量，
 * 这样「不得出现 score」这类断言才不会被 `'low-score'` 自己绊倒。
 */
function noticeStrings(svc) {
  const start = svc.indexOf('notice: ocrFallback')
  const end = svc.indexOf('// 限流诊断', start)
  const block = start >= 0 && end > start ? svc.slice(start, end) : ''
  const lits = (block.match(/'(?:[^'\\]|\\.)*'/g) || []).filter(
    (s) => !/^'(low-score|timeout|unavailable|warn|info)'$/.test(s),
  )
  return { block, text: lits.join('|') }
}

m.test('A1 冷启预热在预算之外：计时器在唤醒之后才创建', (c) => {
  const body = verifyBody(read(SERVICE))
  c.ok(body.length > 0, '需要 verifyOcrConsistency')
  c.ok(/await this\.ocrService\.warmupSidecar\(/.test(body), '须复用既有 warmupSidecar（D-079 已含「端口→探针预热→模型驻留」）')
  c.ok(/IMG_OCR_WAKE_MS/.test(body), '唤醒上限须独立变量：它（机器起不来）与 IMG_OCR_TIMEOUT_MS（这张图比不完）语义不同')
  const warmAt = body.indexOf('warmupSidecar(')
  const timerAt = body.indexOf('timer = setTimeout(')
  c.ok(timerAt > 0, '仍须保留校验超时计时器')
  c.ok(
    warmAt > 0 && warmAt < timerAt,
    '唤醒+预热必须在**创建计时器之前**——顺序一反，14.6s 预热又会被算进 45s 预算（本次事故原形）',
  )
  // 归一/上传也必须在计时器之后（否则计时起点又漂移）
  c.ok(body.indexOf('normalizeEdge') < timerAt, '归一在计时器内（属于「比不完」的合理耗时）')
  c.ok(/不计入校验预算/.test(body), '须在日志里明示预热不算进预算，便于回看「45s 到底花在哪」')
  // 不许靠抬阈值糊过去：这是本模块最想防的「顺手调大」
  c.ok(/process\.env\.IMG_OCR_TIMEOUT_MS \|\| 45000/.test(body), 'IMG_OCR_TIMEOUT_MS 默认仍须是 45000（热态两次 OCR 实测仅 12s，抬阈值＝把问题藏起来）')
})

m.test('A2 三态分级：low-score / timeout / unavailable，回退仍 fail-closed', (c) => {
  const body = verifyBody(read(SERVICE))
  c.ok(
    /reasonCode\?: 'low-score' \| 'timeout' \| 'unavailable'/.test(body),
    '返回类型须声明三态归因',
  )
  c.ok(/reasonCode: consistency\.similar \? undefined : 'low-score'/.test(body), '比拼做完但分不够 ⇒ low-score')
  c.ok(
    /\/超时\/\.test\(msg\) \? 'timeout' : 'unavailable'/.test(body),
    '异常须按「超时」分流；其余（侧车 5xx / std::exception / 无结果）归 unavailable',
  )
  // fail-closed 不得因为分级被动摇（D-054 红线）
  // 注：R9 之后 catch 分支的 return 改成多行（多了 imageMetrics 观测字段），
  // 所以用跨行匹配，而不是锁死单行格式——语义要求不变：accept 必须为 false。
  c.ok(/accept: false,[\s\S]{0,120}?verified: false,[\s\S]{0,200}?reason: `一致性校验未完成/.test(body), '异常分支仍须 accept:false 回退原图（不得改成「校验挂了就放行」）')
  c.ok(/accept: consistency\.similar/.test(body), '分数分支仍按 similar 决定 accept')
})

m.test('A3 文案分流：服务侧失败不得指控用户的图片', (c) => {
  const { text } = noticeStrings(read(SERVICE))
  c.ok(text.length > 0, '回退仍须弹提示（否则用户只看到「点了没反应」）')
  // ① 图片确实退化（原 D-131 文案保留）
  c.ok(/这次处理不适合这张图片，已保留原图/.test(text), 'low-score 仍须说清「这张图不适合 + 原图还在」')
  c.ok(/文字变得不容易识别/.test(text), 'low-score 正文须说清后果')
  c.ok(/降低处理强度/.test(text) && /放大倍数/.test(text), 'low-score 须给出可操作替代方案')
  // ② 服务侧没做成（P-074 R2 新增）
  c.ok(/这次没能核对处理效果，已保留原图/.test(text), '超时/不可用须有独立文案：说「没核对成」而不是「图不行」')
  c.ok(/已经保留原来的图片|保留原来的图片/.test(text), '服务侧文案也要说清结果：没白点')
  c.ok(/再点一次/.test(text), '服务侧须给出用户能做的动作：稍后重试')
  // 反向锁：服务侧那一段绝不能出现「指控图片」的两句话
  const farIdx = text.indexOf('这次没能核对处理效果，已保留原图')
  const lowIdx = text.indexOf('这次处理不适合这张图片，已保留原图')
  c.ok(farIdx >= 0 && lowIdx >= 0, '两套文案都须在')
  const farSeg = text.slice(farIdx)
  c.ok(
    !/不适合这张图片|文字变得不容易识别/.test(farSeg),
    '服务侧文案**不得**含「不适合这张图片 / 文字变得不容易识别」——18:24 那次侧车内存不足就是这么被误归因的',
  )
  // D-131 全局红线：用户可见文案不露阈值/分数/算法名词
  c.ok(
    !/阈值|一致性|识别率|OCR|toFixed|score/.test(text),
    '两套文案都不得出现阈值/一致性分数/算法名词（家长看不懂）',
  )
})

m.test('A4 可诊断：归因进 debug，分数与原因仍留排查', (c) => {
  const svc = read(SERVICE)
  c.ok(/ocrFailure: ocrFallback \? verifyInfo\?\.reasonCode : undefined/.test(svc), 'debug.ocrFailure 须只在回退时给值')
  c.ok(/ocrScore: verifyInfo\?\.consistency\?\.score/.test(svc), '分数仍须留在 debug.ocrScore')
  c.ok(/ocrReason: verifyInfo\?\.reason/.test(svc), '原因仍须留在 debug.ocrReason')
  c.ok(/★回退原图\(\$\{verifyInfo\?\.reasonCode/.test(svc), '完成日志须带归因，排查时不用再猜是「图不行」还是「服务没做成」')
  const t = read(TYPES)
  c.ok(/debug\.ocrFailure/.test(t), '类型注释须写明回退归因字段（否则下一个人只会看到 ocrFallback）')
})

m.test('A5 前端门控：只有 low-score 才劝「重新录入」', (c) => {
  const s = read(EDITOR)
  c.ok(/debug\?\.ocrFailure/.test(s), '前端须读 debug.ocrFailure')
  c.ok(
    /const qualityFallback =\s*\n?\s*\(data as any\)\?\.debug\?\.ocrFallback === true && \(!failureCode \|\| failureCode === 'low-score'\)/.test(s),
    '二选一弹窗须以「回退了原图 **且** 归因是 low-score」为条件',
  )
  c.ok(
    !/const qualityFallback = \(data as any\)\?\.debug\?\.ocrFallback === true\s*$/m.test(s),
    '旧的「只看 ocrFallback」判据须已移除：它会把服务端故障也变成劝用户重拍',
  )
  c.ok(/cancelText: '重新录入'/.test(s), 'low-score 仍保留「重新录入」（对这张图确实是有效动作）')
  c.ok(/confirmText: '知道了'/.test(s), '服务侧失败走单按钮，不诱导用户重拍')
})

export default m
