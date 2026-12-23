// 模块 128：题答分传 Word 来源页 + 题号输入光标同层（P-067 / D-175）
//
// 静态契约：真机上「Word 内嵌图是否裁得准、光标是否不再压背景字」由思傅验收。
// 本模块只锁住接线与不出货就会回退的纪律：用户隔离、只读、格式分流、同层渲染。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M128', '题答分传 Word 来源页与题号输入光标（P-067）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const RECOG = 'src/pages/recognize/index.tsx'
const API = 'src/services/api.ts'
const DOCX = 'server/src/document/ooxml-docx-edit.ts'
const SVC = 'server/src/library/library-docx-edit.service.ts'
const CTRL = 'server/src/library/library.controller.ts'

m.test('A1 服务端：从 docx 只读抽内嵌图片，按 user_id 隔离', (c) => {
  const d = read(DOCX)
  c.ok(/export interface DocImageBytes/.test(d), '须导出图片字节结构，供服务层上传')
  c.ok(/export async function extractDocxImageBytes\(buf: Buffer, maxImages = 30\)/.test(d), '须有独立抽图函数')
  c.ok(/parseDocxStructure\(buf\)/.test(d), '图片顺序必须与既有 docx 结构解析同源（不拿相邻图顶替）')
  c.ok(/zip\.file\(resolveDocxImagePath\(img\.target\)\)/.test(d), '必须按 rels target 取真实 zip 条目')
  c.ok(!/from 'child_process'/.test(d) && !/spawn\(|exec\(/.test(d), '禁止起外部进程渲染整页重走生产 soffice 红线')

  const s = read(SVC)
  const shared = read('server/src/library/doc-edit-owner.ts')
  c.ok(/async imagePages\(\s*userId: string,/.test(s), '服务入口必须接 userId')
  c.ok(/await loadEditOwner\(this\.ownerDeps, userId, source, id\)/.test(s),
    'file_key 只能从 getForEdit(user_id) 拿，不信前端（D-312 收口 doc-edit-owner）')
  c.ok(shared.includes('deps.documents.getForEdit(userId, id)') && shared.includes('deps.library.getForEdit(userId, id)')
    && s.includes("from './doc-edit-owner'"), '归属读取须走共用 loadEditOwner 且按 source 分表（library/docx 共用）')
  c.ok(/extractDocxImageBytes\(buf, 100\)/.test(s), '必须调用同源抽图（P-068 起整篇最多 100 张）')
  c.ok(/sharp\(img\.data\)\.metadata\(\)/.test(s), '用 sharp 读真实尺寸，尺寸读不出就跳过而不是给 0×0')
  c.ok(/if \(!meta\?\.width \|\| !meta\?\.height\) continue/.test(s), '解析不了的图片必须跳过，不许拿相邻图顶替')
  c.ok(/storage\.uploadBuffer\(img\.data/.test(s), '图片上传为独立对象，供前端作来源页')
  c.ok(!/editDocx\(/.test(s.slice(s.indexOf('async imagePages'), s.indexOf('/** 保真改写'))), '只读链路不得改写原 docx')
})

m.test('A2 接口：静态路由在参数路由之前，错误提示说人话', (c) => {
  const ctrl = read(CTRL)
  const at = ctrl.indexOf("@Post('docx-image-pages')")
  const paramAt = ctrl.indexOf("@Post(':id/index-text')")
  c.ok(at > 0 && paramAt > at, '静态路由必须声明在 :id/index-text 之前，否则会被参数路由吃掉')
  c.ok(/requireUserId\(req\)/.test(ctrl.slice(at, at + 700)), '接口必须取 user_id')
  c.ok(/if \(!body\?\.doc_id\) throw new BadRequestException\('doc_id 必填'\)/.test(ctrl.slice(at, at + 700)), 'doc_id 必填')
  c.ok(/Math\.min\(9, Math\.max\(1, Math\.floor\(Number\(body\.max_pages\) \|\| 9\)\)\)/.test(ctrl), '单次批次最多 9 张，防上传洪峰')
  const svc = read(SVC)
  c.ok(/没有可裁剪的图片，请改用「导入文档」/.test(svc), '纯文字 Word 要说明去哪条路，不给空白页')
})

m.test('A3 前端：题答分传选中 Word → 图片页；TXT 仍拒绝', (c) => {
  const rec = read(RECOG)
  c.ok(/fetchDocxImagePages,/.test(rec), '必须引入新接口')
  c.ok(rec.includes("const isWord = /\\.docx?$/i.test(d.name"), 'Word 判定在 TXT 拒绝之前')
  c.ok(/await fetchDocxImagePages\(d\.id, batch, offset\)/.test(rec), '必须按批次+偏移取图片页（P-068）')
  c.ok(/url: p\.url,[\s\S]{0,60}w: p\.width,[\s\S]{0,40}h: p\.height/.test(rec), '图片页尺寸用服务端 sharp 结果')
  c.ok(/TXT 没有页图/.test(rec), 'TXT 仍明确拒绝')
  c.ok(/Word 提取内嵌图片/.test(rec), '界面文案须说明 Word 现在可用')
  c.ok(/MAX_WORD_BOARD_PAGES = 60/.test(rec), 'Word 来源页走 60 张上限，可分批续加')
  c.ok(/最多添加 \$\{cap\} 页/.test(rec), '上限提示按来源走 cap，不再写死 9')

  const api = read(API)
  c.ok(/export function fetchDocxImagePages\(docId: string, maxPages = 9, offset = 0\)/.test(api), '前端接口只传 doc_id/分页参数（不传 file_key）')
  c.ok(/url: '\/api\/library\/docx-image-pages'/.test(api), '路径与后端路由一致')
  // D-313 / P-152：请求改走统一工厂 callApi；鉴权头由工厂单点注入（仍强制写接口带鉴权头）
  const docxImgBlock = api.slice(api.indexOf('export function fetchDocxImagePages'), api.indexOf('export function fetchDocxImagePages') + 500)
  c.ok(/return callApi<\{ total: number; pages: DocxImagePage\[\] \}>/.test(docxImgBlock), 'service 走 callApi 自己 unwrap 返业务数据，禁止调用方 .data.data')
  const factory = api.slice(api.indexOf('function callApi'), api.indexOf('function callApi') + 1200)
  c.ok(/header: authHeaders\(\)/.test(factory), '写接口必带鉴权头（callApi 工厂统一注入 header: authHeaders()）')
})

m.test('A4 题号输入框：共享 FramedInput 框内渲染（D-307）+ 条件 focus + 光标纪律不回退', (c) => {
  const s = read(RECOG)
  const cardStart = s.indexOf('D-303：按题号提取 ——')
  const cardEnd = s.indexOf('D-303：区域看板', cardStart)
  const card = s.slice(cardStart, cardEnd)
  c.ok(/<FramedInput[\s\S]{0,400}id="seq-inline-input"/.test(card), 'D-307：题号输入须走共享 FramedInput 且保留容器 id')
  c.ok(!/import \{[^}]*\bInput\b[^}]*\} from '@tarojs\/components'/.test(s), 'D-307：页面不得再直接引入原生 Input')
  c.ok(!/alwaysEmbed/.test(s), 'D-305/D-307：禁止 alwaysEmbed——同层渲染下占位/输入文字会脱离边框')
  c.ok(/\{\.\.\.\(seqTopFocus \? \{ focus: true \} : \{\}\)\}/.test(card), 'focus 只在 true 时下发；微信里 focus={false} 是强制失焦')
  c.ok(!/focus=\{seqTopFocus\}/.test(card), '不许再无条件下发布尔 focus')
  c.ok(/onFocus=\{\(\) => \{ setSeqTopFocus\(true\); kb\.reveal\('#seq-inline-input'\) \}\}/.test(card), 'D-132 键盘避让不能丢')
  c.ok(/onBlur=\{\(\) => setSeqTopFocus\(false\)\}/.test(card), '失焦仍复位状态（属性本身不再下发 false）')
  c.ok(/flushSync\(\(\) => setSeqInput\(next\)\)/.test(s), '受控上抛必须当场 flushSync，否则光标甩末尾')
  c.ok(/value=\{seqInput\}/.test(card), '受控 value 必传')
  c.ok(!/defaultValue\s*=/.test(card), '不许 defaultValue')

  // D-307：共享输入组件本体的框内渲染契约
  const framed = read('src/components/ui/framed-input.tsx')
  c.ok(/export function FramedInput\(/.test(framed), 'D-307：共享输入组件须导出 FramedInput')
  c.ok(/overflow: 'hidden'/.test(framed) && /alignItems: 'center'/.test(framed), 'D-307：外壳须 overflow:hidden + 垂直居中')
  c.ok(/<TaroInput[\s\S]{0,700}style=\{\{/.test(framed), 'D-307：内层原生输入由组件统一渲染')
  const inner = framed.slice(framed.indexOf('<TaroInput'), framed.indexOf('export default'))
  c.ok(!/lineHeight/.test(inner), 'D-307：内层原生输入不得写死 lineHeight（原生层不按外壳裁剪 ⇒ 文字偏移）')
  c.ok(!/\bheight:\s*['\d]/.test(inner), 'D-307：内层原生输入不得写死 height（走原生自带宽高，由外壳垂直居中）')
})

export default m
