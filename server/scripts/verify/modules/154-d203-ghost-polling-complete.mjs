// 模块 154：D-203 幽灵轮询「完整」收口——提交前判、上传后判、超时/失败统一按代次丢弃、后端软取消
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// 2026-12-01 首轮修复只堵了「轮询循环」：`handleForceExit` 与 `visible→false` 各加一次
// `aiSeqRef++`，`runJob` 的 `shouldAbort` 下一跳就 true。真机仍能留下三条尾巴：
//
//   ① **上传中退出**：`uploadImage` 要 1~5s（入口归一到 1600 后约 300KB）。上传完成后
//      代码照样 `runJob` ⇒ POST /api/jobs 发出去，用户早已离开，后端把 UVDoc / 超分 /
//      OCR 跑满四分钟（配额、存储、侧车内存全白烧）。提交是不可撤销的副作用。
//   ② **同步通道失败**：`catch` 只判 `viaJob && isJobAborted`。S3 四档 / 去手写走的是
//      同步 `processImage`（最长 55s，无法取消），退出后它抛错会落进「失败回退」——
//      把 `lastGoodSrc` 回填 + 弹错误提示，而用户已经退回上一层页面。
//   ③ **后端无人收手**：前端 `abandon()` 会 DELETE 掉 ticket，但进程内 worker 完全不知道，
//      继续把整条图像流水线跑完。
//
// 本模块锁四件事：
//   A `runJob` 必须在 **submitJob 之前**判一次取消（且提交后再判一次删 ticket）
//   B 编辑器必须在 **uploadImage 之后、提交之前**验代次，作废就不提交
//   C `catch` 必须先按代次丢弃（两条通道一致），再谈失败回退
//   D 后端 DELETE 一条 running 记录 = 放弃信号，`execute()` 在进入重活前收手
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// ⛔ 后端只能拦在**阶段边界**：一旦进了 sharp / ONNX 的同步段，Node 无法安全中断，
//    那种情况按 TTL 自然收敛（记录已删，结果写不回，客户端也不再轮询）。
// ⛔ 本模块不宣称「退出后零浪费」——已发出的那一次请求无法撤回。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M154', 'D-203 幽灵轮询收口：提交前判 / 上传后判 / 代次统一 / 后端软取消')

const ROOT = path.resolve(process.cwd(), '..')
const FE_JOBS = 'src/services/jobs.ts'
const FE_EDITOR = 'src/components/image-editor.tsx'
const BE_SERVICE = 'server/src/jobs/jobs.service.ts'
const DECISION = 'docs/design/method/decision-log.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

m.test('A runJob：提交前判取消，提交后二次判并删 ticket', (c) => {
  const src = stripComments(read(FE_JOBS))
  const iSubmit = src.indexOf('await submitJob(type, params)')
  c.ok(iSubmit > 0, 'runJob 必须能定位到 submitJob 调用')

  // A1 提交之前必须有一次 shouldAbort 判定
  const before = src.slice(0, iSubmit)
  const lastAbortBefore = before.lastIndexOf('opts.shouldAbort?.()')
  c.ok(lastAbortBefore > 0, '⛔ submitJob 之前必须有取消判定（否则「点了就退出」照样提交任务）')
  c.ok(
    before.slice(lastAbortBefore).includes('throw new JobAbortedError()'),
    '提交前判定为真时须直接抛 JobAbortedError（不进入提交）',
  )

  // A2 提交之后、进入轮询之前还要再判一次
  const afterSubmit = src.slice(iSubmit, src.indexOf('while (Date.now() < deadline)'))
  c.ok(afterSubmit.includes('opts.shouldAbort?.()'), '提交后须立刻再判一次（提交本身也是几秒的在途请求）')
  c.ok(afterSubmit.includes('removeJob(id)'), '提交后判定为真时须把 ticket 删掉，别留在表里当 running')
  c.ok(afterSubmit.includes('throw new JobAbortedError()'), '提交后判定为真时须抛放弃（不进入轮询）')

  // A3 轮询循环里的两条判据不能丢
  const loop = src.slice(src.indexOf('while (Date.now() < deadline)'))
  c.ok((loop.match(/shouldAbort/g) || []).length >= 2, '轮询循环每轮至少要判两次（sleep 前后各一次）')
})

m.test('B 编辑器：上传后验代次，作废就不提交', (c) => {
  const src = read(FE_EDITOR)
  const iUpload = src.indexOf("const up = await uploadImage(sourceForProcess")
  c.ok(iUpload > 0, '须能定位到 handleAi 里的上传调用')
  const tail = src.slice(iUpload, iUpload + 1400)
  c.ok(/myRun !== aiSeqRef\.current/.test(tail), '⛔ 上传完成后必须验代次（上传 1~5s 足够用户退出）')
  c.ok(/setAiBusy\(false\)/.test(tail), '作废分支须收掉忙态')
  c.ok(/不再提交任务/.test(tail), '作废分支须留可检索日志（生产取证）')
  // 这里不能抛 JobAbortedError：viaJob 尚未赋值，抛了会落进「失败回退」回填旧图 + 弹错
  c.ok(
    !/myRun !== aiSeqRef\.current[\s\S]{0,200}throw new JobAbortedError/.test(tail),
    '⛔ 此处不得抛 JobAbortedError（viaJob 还没赋值，会被当成普通失败回填旧图 + 弹错）',
  )
})

m.test('C 编辑器：catch 先按代次丢弃，两条通道一致', (c) => {
  const src = read(FE_EDITOR)
  const iCatch = src.indexOf('} catch (rawErr) {')
  c.ok(iCatch > 0, '须能定位 handleAi 的 catch')
  // 窗口要覆盖到「失败回退」那一行（它离 catch 开头约 1.3~1.6k 字符：中间还有 err 归一、限流分支）
  const body = src.slice(iCatch, iCatch + 4000)
  const iSeq = body.indexOf('myRun !== aiSeqRef.current')
  const iAbort = body.indexOf('isJobAborted(rawErr)')
  const iFallback = body.indexOf('applyImage(lastGoodSrc, failKey)')
  c.ok(iSeq > 0, 'catch 开头必须判代次（同步通道退出后失败也要静默）')
  c.ok(iAbort > iSeq, '代次判断须在 isJobAborted 之前（后者只覆盖 jobs 通道）')
  c.ok(iFallback > iSeq, '失败回退必须在代次判断之后（否则作废后仍会回填旧图）')
  // 作废分支不得弹窗
  const seqBranch = body.slice(iSeq, iAbort)
  c.ok(!/showModal|showToast/.test(seqBranch), '⛔ 作废分支不得弹窗（用户已经离开这一页）')
})

m.test('D 后端：DELETE running 记录 = 放弃信号，execute 边界收手', (c) => {
  const src = stripComments(read(BE_SERVICE))

  // D1 内存里有取消集合
  c.ok(/cancelRequested\s*=\s*new Set<string>\(\)/.test(src), '须有 cancelRequested 集合（进程内、只放正在跑的）')

  // D2 remove() 里登记（且必须在 delete 之前登记，否则 runningByUser 可能已被 finally 清掉）
  const iRemove = src.indexOf('async remove(')
  const iDelete = src.indexOf('.delete()', iRemove)
  const iMark = src.indexOf('cancelRequested.add(id)', iRemove > 0 ? iRemove : 0)
  c.ok(iRemove > 0, '须能定位 remove()')
  c.ok(iMark > iRemove && iMark < iDelete, '放弃信号须在 delete 之前登记')
  c.ok(/runningByUser\.get\(userId\)\?\.has\(id\)/.test(src), '只对「本进程正在跑」的任务登记（清理历史记录不该触发）')

  // D3 execute 收口：签名带 jobId，进入重活前判一次
  c.ok(/private async execute\(\s*jobId: string,/.test(src), 'execute 须接收 jobId（否则查不到取消状态）')
  c.ok(/this\.execute\(id, type, userId, params, forwardHeaders\)/.test(src), 'runJob 须把 id 传给 execute')
  const iExec = src.indexOf('private async execute(')
  const iExecBody = src.slice(iExec, iExec + 1400)
  c.ok(/cancelRequested\.has\(jobId\)/.test(iExecBody), 'execute 开头须判取消')
  const iImageSvc = src.indexOf('this.imageService', iExec)
  const iCancel = src.indexOf('cancelRequested.has(jobId)', iExec)
  c.ok(iCancel > 0 && iCancel < iImageSvc, '取消判定须在调用 imageService 之前（那才是几十秒的重活）')

  // D4 finally 必须清理，否则集合会随运行时长无界增长
  c.ok(/cancelRequested\.delete\(id\)/.test(src), 'finally 须清理 cancelRequested（防无界增长）')

  // D5 不得退回「不提供取消」的旧注释口径
  c.ok(!/不提供「取消正在跑的任务」——Node 无法安全中断/.test(read(BE_SERVICE)), '旧注释口径须更新（现在有阶段边界软取消）')
})

m.test('E 文档在场：台账 D-203', (c) => {
  const d = read(DECISION)
  c.ok(/## D-203/.test(d), '台账须有 D-203 条目')
  c.ok(/幽灵轮询|提交前/.test(d), 'D-203 须覆盖幽灵轮询的完整收口（不只是轮询循环）')
})

export default m
