// 模块 78：裁剪确认存入「全图而非所选裁剪区」修复（D-106）
//
// 用户真机反馈：「进行裁剪后，存入答案中的图片依然为全图，而不是选择的裁剪图片」。
// 根因：cropOnly + highResCrop 流程里，用户先点「确定裁剪」(handleConfirmCrop)，
//   该函数把 currentSrc 换成**本地裁块**、并把 crop 状态重置为**全图** {0,0,1,1}；
//   随后底部「用作答案图」(handleConfirm) 的后端高分直裁用 `crop` 当框、
//   sourceUrl 回退到 src 原图 ⇒ 后端按「原图 + 全框」裁出整页，答案存进全图。
// 修复：引入相对原图的有效框 highResBoxRef，历次裁剪/换框都叠加进去；
//   确认时用它（而非被重置的 crop）送后端，且框无法映射回原图时（null）跳过后端走本地成品。
//
// 本模块锁住：
//   A1 存在相对原图的有效框 ref，且换图/重开时复位；
//   A2 「确定裁剪」记录应用的框（含二次裁剪叠加），再重置 crop；
//   A3 确认时送后端的是有效框、不是被重置的 crop；无法映射时跳过后端；
//   A4 旋转等会破坏坐标系的操作把有效框置 null；
//   A5 后端端点 / 调用方 / 不宣称边界未被破坏（回归护栏）。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M78', '裁剪确认框修复：不再把全图当答案（D-106）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const EDITOR = 'src/components/image-editor.tsx'
const ANSWER = 'src/components/answer-editor.tsx'
const RECOG = 'src/pages/recognize/index.tsx'
const SERVICE = 'server/src/image/image.service.ts'

m.test('A1 相对原图的有效框 ref 存在，且换图/重开复位为 undefined', async (c) => {
  const ed = read(EDITOR)
  c.ok(/highResBoxRef\s*=\s*useRef<Rect \| null \| undefined>\(undefined\)/.test(ed),
    '须有 highResBoxRef 三态 ref（undefined=原图 / Rect=有效框 / null=不可映射）')
  const resetAt = ed.indexOf('highResBoxRef.current = undefined')
  c.ok(resetAt >= 0, '换图时须把有效框复位 undefined')
  c.ok(/composeCrop\s*\(/.test(ed), '须有把换框叠加回原图坐标的 composeCrop 纯函数')
})

m.test('A2 确定裁剪：先记录应用框（含叠加），再重置 crop 为全图', async (c) => {
  const ed = read(EDITOR)
  const at = ed.indexOf('const handleConfirmCrop = async () =>')
  c.ok(at >= 0, '须有 handleConfirmCrop')
  const body = ed.slice(at, at + 3000)
  const recordAt = body.indexOf('highResBoxRef.current =')
  const resetAt = body.indexOf('setCrop({ x: 0, y: 0, w: 1, h: 1 })')
  c.ok(recordAt >= 0, '确定裁剪须记录本次应用的框')
  c.ok(resetAt >= 0 && recordAt < resetAt, '必须先记录框、再重置 crop（顺序反了就会丢框存全图）')
  c.ok(/prev \? composeCrop\(prev, applied\) : applied/.test(body), '二次裁剪须叠加到已有有效框')
})

m.test('A3 确认时送后端的是有效框，不是被重置的全图 crop', async (c) => {
  const ed = read(EDITOR)
  const at = ed.indexOf('const handleConfirm = async () =>')
  c.ok(at >= 0, '须有 handleConfirm')
  const body = ed.slice(at, at + 2400)
  c.ok(/const baseBox = highResBoxRef.current/.test(body), '确认时须读有效框')
  c.ok(/baseBox !== null/.test(body), '有效框为 null（不可映射回原图）时须跳过后端高分直裁')
  c.ok(/const box = baseBox \? composeCrop\(baseBox, live\) : live/.test(body),
    '送后端的框须是有效框叠加实时框，不能直接用 crop')
  c.ok(!/box:\s*\{\s*x:\s*crop\.x,\s*y:\s*crop\.y,\s*w:\s*crop\.w,\s*h:\s*crop\.h\s*\}/.test(body),
    '确认处不得再直接把 crop 状态当框送后端（这正是全图 bug 根因）')
})

m.test('A4 旋转破坏坐标系：有效框置 null，回退本地成品', async (c) => {
  const ed = read(EDITOR)
  const at = ed.indexOf('const handleRotate = async')
  c.ok(at >= 0, '须有 handleRotate')
  const body = ed.slice(at, at + 1400)
  c.ok(/highResBoxRef.current = null/.test(body), '旋转后须把有效框置 null（不能拿旧框裁原图）')
})

m.test('A5 回归护栏：后端端点与三处调用方仍在，判定层未动', async (c) => {
  const svc = read(SERVICE)
  c.ok(svc.indexOf('async cropByBox(') >= 0, '后端 crop-box 端点仍在')
  const answer = read(ANSWER)
  c.ok(/highResCrop/.test(answer) && /onConfirmUploaded=/.test(answer), 'answer-editor 仍接高分裁剪')
  const recog = read(RECOG)
  c.ok((recog.match(/cropBoxHighRes\(/g) || []).length >= 3, 'recognize 区域保存/加图形/自动分题仍接高分裁剪（D-303）')
  c.ok(/segments: rects\.map\(\(r\) => \(\{ image_url: pageUrls\[r\.page_index\], box: r\.rect \}\)\)/.test(recog),
    '跨页多段仍按段高分裁剪并拼接')
  const match = read('server/src/shared/question-match.ts')
  c.ok(match.length > 1000 && /export /.test(match), '判定层真相源未删未改结构')
})

export default m
