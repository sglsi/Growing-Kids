// 模块 129：裁剪上下手势 + Word 分批续加 + 图片编辑器纸感布局（P-068 / D-176）
//
// 真机效果由思傅验收；本模块锁住「不会再退回旧行为」的静态契约：
//   ① 裁剪触摸层必须吞掉纵向手势，且窄图中间带仍能抓到上/下边；
//   ② Word 每批 9 张 + offset 续加，前后端上限对齐，前端真有续加按钮；
//   ③ 编辑器外壳回到项目纸感令牌（浅底卡面/墨字/品牌强调），暗色只留图片舞台。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M129', '裁剪上下拖动、Word 续加与编辑器布局（P-068）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const EDITOR = 'src/components/image-editor.tsx'
const RECOG = 'src/pages/recognize/index.tsx'
const API = 'src/services/api.ts'
const CTRL = 'server/src/library/library.controller.ts'
const SVC = 'server/src/library/library-docx-edit.service.ts'

m.test('A1 裁剪：纵向手势不被 ScrollView 吞，窄图也能抓上/下边', (c) => {
  const s = read(EDITOR)
  const layerAt = s.indexOf('id="cropTouchLayer"')
  c.ok(layerAt > 0, '裁剪触摸层必须存在')
  const layer = s.slice(layerAt, layerAt + 700)
  c.ok(/\bcatchMove\b/.test(layer), '必须用 Taro View 的 catchMove prop 拦触摸层，catchTouchMove 布尔值 Taro 4 不认、纵向会被 ScrollView 吞')
  c.ok(!/catchTouchMove:\s*true/.test(layer), '不得再用 catchTouchMove: true（错误写法）')
  c.ok(/onTouchMove=\{onTouchMove\}/.test(layer), '拖动回调仍在')
  c.ok(/onTouchCancel=\{onTouchEnd\}/.test(layer), '触摸被系统打断要复位 dragRef，不能留下幽灵拖拽')
  const eraseAt = s.indexOf('id="eraseTouchLayer"')
  c.ok(/\bcatchMove\b/.test(s.slice(eraseAt, eraseAt + 600)), '框选补擦层同口径')

  // D-181：命中判定改为「四角优先 + 边按各自跨度独立 + 最小 24px 半径」，
  // 取代旧的 midBand 特例（旧断言锁 midBand，已随算法重写更新）。
  c.ok(/const MIN_HIT = 24/.test(s), '命中半径下限 24px，小图上下边也要点得中')
  c.ok(/inSpanX/.test(s) && /inSpanY/.test(s), '上下边只在横向跨度内、左右边只在纵向跨度内参与命中')
  c.ok(/if \(inSpanX\) \{ edges\.push\(\{ key: 't', d: dyT \}, \{ key: 'b', d: dyB \}\) \}/.test(s), '上下边须作为独立候选，且在框横向跨度内即可命中')
  c.ok(/case 't':[\s\S]{0,90}case 'b':/.test(s), 'applyDrag 仍必须支持上下边拖动')
  c.ok(/const DEFAULT_CROP: Rect = \{ x: 0, y: 0, w: 1, h: 1 \}/.test(s), 'D-084 默认全图不得回退')
})

m.test('A2 Word：每批 9 张 + offset 续加，前后端口径一致', (c) => {
  const ctrl = read(CTRL)
  const at = ctrl.indexOf("@Post('docx-image-pages')")
  const route = ctrl.slice(at, at + 900)
  c.ok(/offset\?: number/.test(route), '接口必须收 offset')
  c.ok(/Math\.min\(9, Math\.max\(1, Math\.floor\(Number\(body\.max_pages\) \|\| 9\)\)\)/.test(route), '单次最多 9 张')
  c.ok(/Math\.min\(100, Math\.max\(0, Math\.floor\(Number\(body\.offset\) \|\| 0\)\)\)/.test(route), 'offset 必须夹在 0~100')
  c.ok(/imagePages\(userId, source, body\.doc_id, maxPages, offset\)/.test(route), 'offset 必须真正下传服务层')

  const svc = read(SVC)
  c.ok(/extractDocxImageBytes\(buf, 100\)/.test(svc), '整篇抽图上限 100，覆盖 32 张的真实资料')
  c.ok(/if \(start >= images\.length\) throw new BadRequestException\('没有更多图片了'\)/.test(svc), '越界要明说没有更多，不给空白页')
  c.ok(/images\.slice\(start, start \+ limit\)/.test(svc), '服务层按 offset 切片，不重复上传前面的图')
  c.ok(/index: start \+ i/.test(svc), '页码按真实序号连续')
  c.ok(/docx-image-\$\{Date\.now\(\)\}-\$\{start \+ i\}/.test(svc), '对象名带全局序号，跨批不撞名')

  const api = read(API)
  c.ok(/export function fetchDocxImagePages\(docId: string, maxPages = 9, offset = 0\)/.test(api), '前端接口带 offset')
  c.ok(/max_pages: maxPages, offset/.test(api), '分页参数真的发出去')

  const rec = read(RECOG)
  c.ok(/const MAX_WORD_BOARD_PAGES = 60/.test(rec), 'Word 来源页允许续加到 60 张')
  c.ok(/const WORD_BATCH_SIZE = 9/.test(rec), '每批仍只取 9 张')
  c.ok(/const \[wordBatch, setWordBatch\]/.test(rec), '必须记住续加游标')
  // D-182：最后一批也要保留游标（next===total）——置 null 会让「＋」退回拍照入口，
  // 满 9 页时报「最多 9 页」，而真实原因是这份 Word 已经取完。
  c.ok(/setWordBatch\(\{ doc: d, total: wordCap, next \}\)/.test(rec), '取完最后一批也要保留游标，才能说清「文档已加完」而不是「最多 9 页」')
  // P-070b（2026-11-29）：独立「续加 Word 图」键已删，能力并入来源页切换条「＋」。
  c.ok(/const handleAddSource = \(\) =>/.test(rec), '续加入口须并入统一 handleAddSource（切换条「＋」）')
  c.ok(/addBoardPagesFromLibraryDoc\(wordBatch\.doc, wordBatch\.next\)/.test(rec), '「＋」按游标调同一条导入链路')
  c.ok(/setWordBatch\(null\)/.test(rec), '换来源/保存后清游标，不残留旧 Word')
  c.ok(/if \(!wordDoc\) setWordBatch\(null\)/.test(rec), '非 Word 来源不得挂着旧续加入口')
})

m.test('A3 图片编辑器：外壳回到纸感布局，暗色只留图片舞台', (c) => {
  const s = read(EDITOR)
  const ui = s.slice(s.indexOf('  return ('))
  c.ok(/fixed inset-0 bg-background/.test(ui), '全屏外壳用纸底，不再是纯黑')
  c.ok(/h-14 bg-card border-b border-border/.test(ui), '顶栏是卡片底 + 分隔线')
  c.ok(/id="imgEditorPreview"[\s\S]{0,120}bg-foreground/.test(ui), '只有图片舞台保留墨底，保证裁剪框对比度')
  c.ok(/bg-card rounded-t-2xl border-t border-border/.test(ui), '底部操作区是纸感卡片，不再悬在黑底上')
  c.ok(/border-t border-border/.test(ui.slice(ui.indexOf('主按钮独立钉在最底部'), ui.indexOf('主按钮独立钉在最底部') + 400)), '钉底主按钮要有分隔线')
  c.ok(!/bg-black/.test(ui), '不许整页黑底回退')
  c.ok(!/activeColor="#3b82f6"/.test(ui), '滑块强调色必须走品牌令牌')
  c.ok(!/text-white text-opacity-/.test(ui), '操作区次级文字走 muted-foreground 令牌')
  // 舞台内的「图片加载失败」必须仍是白字，避免浅色文字压在墨底上
  c.ok(/text-white text-sm text-opacity-80">图片加载失败/.test(ui), '墨底舞台上的提示仍用白字')
})

export default m
