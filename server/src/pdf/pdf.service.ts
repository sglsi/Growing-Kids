import { Injectable, BadRequestException } from '@nestjs/common'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import {
  Document, Packer, Paragraph, TextRun, ImageRun,
  AlignmentType, HeadingLevel, Table, TableRow, TableCell, TableBorders, WidthType,
} from 'docx'
import * as http from 'http'
import * as https from 'https'
import { StorageService } from '../storage/storage.service'
import { TimelineService } from '../timeline/timeline.service'
import { DocumentsService } from '../documents/documents.service'
import { layoutQuestionBlocks, planImageRow, canJoinFigureRow, MIN_IMAGE_ROW_HEIGHT_PT, type BlockInput, type RowInput, type ImageRowPlan } from './question-block-layout'
import { computeUniformScales } from './uniform-scale'
import { practiceSpacePoints } from './question-space'
// D-063：A4 / 页边距提到共用模块（一图一页与智能拼页同一套版面常量）
import { A4_PT, PAGE_MARGIN } from './one-image-per-page'
import { normalizeImageSource } from './image-normalize'
import { splitQuestionRuns } from '../shared/inline-figure-runs'
import { resolveFigureMode } from '../shared/question-figure-mode'
import { reviewHintFor } from '../shared/review-hint'
// D-089：库存的是 LaTeX 源码（前端 view 态转可读显示），PDF 文本块也必须先转可读，
// 否则 \sqrt{3}/\frac{1}{2} 会被原样画成「代码符号」。复用前端同一份零依赖转换器。
import { latexToReadable } from './latex'

// 图与图之间保留 12pt 空隙，便于剪裁/批注（智能拼页专用）。
const IMAGE_GAP = 12

// Word 版面：docx 的 page.size / margin 单位是 twips（1pt = 20twips），
// ImageRun 的 transformation 单位是像素（docx 内部按 96dpi 换算）。
const A4_TWIP = { width: 11906, height: 16838 }
const DOCX_MARGIN_TWIP = PAGE_MARGIN * 20
/** 正文可用区（px @96dpi）：A4 扣掉四周页边距 */
const DOCX_MAX_W = Math.round(((A4_TWIP.width - DOCX_MARGIN_TWIP * 2) / 20) * (96 / 72))
const DOCX_MAX_H = Math.round(((A4_TWIP.height - DOCX_MARGIN_TWIP * 2) / 20) * (96 / 72))

/** 合成目标格式：pdf（图片拼页）与 docx（图片顺排入 Word） */
export type CombineFormat = 'pdf' | 'docx'

/** 纯文本块（带答案模式）：docx 走原生段落；PDF 渲染成白底位图后与图片一起拼页 */
export interface TextBlock {
  heading?: string
  lines: string[]
}

/** D-087：每个合成单元都带题目归属，版式才能「一题一区块」而不是把图打散重排 */
interface SourceMeta {
  groupKey: string
  role: 'question' | 'answer'
  label: string
  /** D-088：本题要留的做题空白高度（pt），应用题多、填空选择少 */
  spacePt: number
  /**
   * D-329：母卷统一缩放参考（同卷裁图共用同一 key 与母卷 display 尺寸）。
   * 有值时该图按母卷算出的统一 k 缩放；无值则作为孤立图按自身尺寸定 k。
   */
  scaleRef?: { key: string; refWidth: number; refHeight: number }
  /**
   * D-332：是否为「题目图形」（题干内嵌切图，如 `#inline-N`）。
   * 只有同一题目的图形可并排（Word 无边框表格 / PDF 视觉行）；题干整题裁图与答案图都不是图形。
   * Word 对齐：图形居中，其余（题干裁图/答案图）左对齐。
   */
  figure?: boolean
}

interface ImageSource extends SourceMeta {
  id: string
  buffer: Buffer
  isPng: boolean
  width: number
  height: number
}

interface TextSource extends SourceMeta {
  id: string
  text: TextBlock
}

type SourceUnit = ImageSource | TextSource

const isTextUnit = (u: SourceUnit): u is TextSource => 'text' in u

export interface CombineResult {
  url: string
  key: string
  doc_id: string
  /** PDF：实际页数；DOCX：按图高估算的页数 */
  pages: number
  /** PDF：版面填充率；DOCX 恒为 0（不适用） */
  fillRatio: number
  /** 参与合成的图片张数 */
  images: number
}

@Injectable()
export class PdfService {
  constructor(
    private readonly storageService: StorageService,
    private readonly timelineService: TimelineService,
    private readonly documentsService: DocumentsService,
  ) {}

  private download(url: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const mod = url.startsWith('https:') ? https : http
      const req = mod.get(url, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume()
          this.download(res.headers.location).then(resolve, reject)
          return
        }
        if (res.statusCode !== 200) {
          res.resume()
          reject(new Error(`下载素材失败(status ${res.statusCode})`))
          return
        }
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve(Buffer.concat(chunks)))
        res.on('error', reject)
      })
      req.setTimeout(60000, () => req.destroy(new Error('下载素材超时')))
      req.on('error', reject)
    })
  }

  /**
   * D-091：自家 storage 派生图 URL → 优先读 original 原图，读不到回退原 URL 下载。
   * 只处理 `http(s)://…/api/storage/files/blobs/<2>/<hash>/display|thumb.<ext>`；
   * 外链（网盘/签名 URL）原样下载，避免多一次无用的本地探测。
   */
  private async downloadOriginalPreferred(url: string): Promise<Buffer> {
    let key: string | null = null
    try {
      const u = new URL(url)
      if (['127.0.0.1', 'localhost', '::1'].includes(u.hostname.toLowerCase())) {
        const m = u.pathname.match(/^\/api\/storage\/files\/(blobs\/[^/]+\/[^/]+\/(?:display|thumb)\.[a-z0-9]+)$/i)
        key = m ? decodeURIComponent(m[1]) : null
      }
    } catch {
      key = null
    }
    if (key) {
      const original = await this.storageService.readOriginalFor(key)
      if (original) return original.buffer
    }
    return this.download(url)
  }

  /** 素材 id → 已下载的图片（含二进制、格式与像素尺寸）；带答案模式追加文本块单元 */
  private async fetchImages(userId: string, ids: string[], includeAnswers = false): Promise<SourceUnit[]> {
    if (!ids || !ids.length) throw new BadRequestException('请选择要合成的素材')
    const fetched = await this.timelineService.listByIdsWithUrls(userId, ids)
    if (!fetched.length) throw new BadRequestException('未找到所选素材')

    // 保序：Supabase `.in()` 不保证返回顺序，而 docx 承诺「按选择顺序顺排」——
    // 不修就会出现「Word 里图片顺序和列表选择顺序不一致」的偶发错乱。
    const order = new Map(ids.map((id, i) => [id, i]))
    const items = [...fetched].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))

    // 展开「合成单元」（思傅 2026-10-26 修 #119）：
    //   · kind=image  → 条目自身主图（1 张）
    //   · kind=question → 题面图逐张入列（content.question_images → question_image_urls）
    //     带答案模式（思傅 2026-10-26）：题面图后紧跟本题的 答案/解析/错误作答 文本块，
    //     缺哪块跳哪块——合成里默认只有题面图（不带答案），带答案由用户显式选择。
    // 复习本里「批量选题 → 合成」是主用法：旧逻辑 kind!=='image' 全跳过，
    // 前端误报「请选择图片资料」、后端就算收到也只会抛「没有可合成的图片」。
    // D-329：母卷 display 档尺寸缓存（key = 母卷签名 URL）。同一母卷拆出的多题共享，
    // 只下载一次。⚠️ 走 `download`（display 档）而非 `downloadOriginalPreferred`，
    // 才能与裁图 `cropByBox`（从 display 档裁出）保持同一像素空间。
    const motherSizeCache = new Map<string, { width: number; height: number } | null>()
    const motherScaleRef = async (it: (typeof items)[number]): Promise<SourceMeta['scaleRef']> => {
      const motherUrl = it.source_image_urls?.[0]
      if (!motherUrl) return undefined
      if (!motherSizeCache.has(motherUrl)) {
        let size: { width: number; height: number } | null = null
        try {
          const norm = await normalizeImageSource(await this.download(motherUrl), `母卷 ${it.id}`)
          if (norm && norm.width > 0 && norm.height > 0) size = { width: norm.width, height: norm.height }
        } catch (e) {
          console.warn('[combine] 母卷尺寸读取失败，本题退化为孤立图缩放', it.id, e)
        }
        motherSizeCache.set(motherUrl, size)
      }
      const size = motherSizeCache.get(motherUrl)
      return size ? { key: motherUrl, refWidth: size.width, refHeight: size.height } : undefined
    }

    const units: ({ id: string; url?: string; text?: TextBlock } & SourceMeta)[] = []
    for (const it of items) {
      // D-269：记录本题开始前的单元数——若题面（文字/整题图）一个单元都没产出，
      //   下面的答案块不得单独入卷（否则会变成「多出来的一道答案」）。
      const unitStart = units.length
      const scaleRef = await motherScaleRef(it)
      // D-087：题号标签来自用户录入时的 question_label；没有就用选中序号兜底，
      // 但绝不把「第 N 题」写进存量数据——只用于本次合成的可读标题。
      const groupKey = it.id
      const label = ((it.content as { question_label?: string } | undefined)?.question_label || '').trim()
      // D-088：题型从题号标签/题干判定；纯图片题（无题干文字）默认按应用题留白。
      // 家长若知道题型，在题号里写「选择 3」「填空 7」即可自动少留。
      const stemForType = (() => {
        const c = (it.content || {}) as { question?: string; stem?: string }
        return [c.question, c.stem].filter(Boolean).join(' ') || it.title || ''
      })()
      const spacePt = practiceSpacePoints(label, stemForType)
      if (it.kind === 'image' && it.url) {
        units.push({ id: it.id, url: it.url, groupKey, role: 'question', label, spacePt })
      } else if (it.kind === 'question') {
        // D-155 / P0：PDF 与 DOCX 共用同一份定档判据，不再各自猜「有图就用图」。
        // inline/none ⇒ 题干文字（含 [图N]）进卷；whole/page ⇒ 整题裁块进卷。
        // 两条路径互斥：整题裁块里本来就含题干文字，同时放必然重复。
        const decision = resolveFigureMode(it.content)
        const content = (it.content || {}) as {
          question?: string
          question_inline_figures?: Array<{ slot: number; file_key: string }>
        }
        const stem = (content.question || '').trim()
        if (decision.withStem && stem) {
          // A/C 档：用户修改后的题干必须进卷（旧 PDF 在有整题图时整段丢掉，是本次修复的核心缺陷）。
          const inlineFigs = Array.isArray(content.question_inline_figures) ? content.question_inline_figures : []
          const urls = it.question_inline_figure_urls || []
          const keyBySlot = new Map<number, string>()
          // 槽位 → 签名 URL：按 content 里的顺序对齐（与 withUrls 派生顺序一致）
          inlineFigs.forEach((f, i) => {
            if (f && typeof f.slot === 'number' && urls[i] && !keyBySlot.has(f.slot)) keyBySlot.set(f.slot, urls[i]!)
          })
          // D-075：题干里的 [图N] 原位切成文字块 + 图片单元，避免图统一堆到末尾。
          // 无对应 URL 的标记由 splitQuestionRuns 原样留成文字（fail-closed，不拿邻图顶）。
          const stemRuns = splitQuestionRuns(stem, (slot) => keyBySlot.get(slot))
          const consumedSlots = new Set<number>()
          let textRunIdx = 0
          for (const run of stemRuns) {
            if (run.kind === 'text') {
              if (run.text.trim()) units.push({ id: `${it.id}#t-stem-${textRunIdx++}`, text: { lines: run.text.split('\n') }, groupKey, role: 'question', label, spacePt })
            } else {
              consumedSlots.add(run.slot)
              units.push({ id: `${it.id}#inline-${run.slot}`, url: run.ref, groupKey, role: 'question', label, spacePt, figure: true })
            }
          }
          // 🔴 D-270：没有 [图N] 锚点的内嵌切图（历史回填/用户删了标记）也要显示：
          //   按 slot 升序追加到题干文字之后，与前端 questionRichHtml（D-158）同口径。
          //   否则 D-270 把这类题切到 inline 后，切图会整张丢失（只剩文字）。
          const restSlots = [...keyBySlot.keys()].filter((s) => !consumedSlots.has(s)).sort((a, b) => a - b)
          for (const slot of restSlots) {
            units.push({ id: `${it.id}#inline-${slot}`, url: keyBySlot.get(slot)!, groupKey, role: 'question', label, spacePt, figure: true })
          }
        }
        if (decision.withWhole) {
          // B/D 档：整题裁块是唯一题干载体，绝不叠加 content.question（否则同一段话印两遍）。
          const qImages = (it.question_image_urls || []).filter(Boolean)
          qImages.forEach((u, i) => units.push({ id: `${it.id}#q${i}`, url: u, groupKey, role: 'question', label, spacePt }))
        }

        // B2 / P-034 §3.5：练习卷按复习档位附辅助（0 纯题 / 1–2 提示 / ≥3 错因详解）。
        // 只在练习卷分支加文本块；答疑卷恒为现有详解，避免做成四档。
        // 文本块 role=question 且紧跟题面图 ⇒ 排在做题留白之前，孩子做完才对答案。
        if (!includeAnswers) {
          const c = (it.content || {}) as {
            review_count?: number
            error_analysis?: { label?: string; reason?: string; suggestion?: string } | null
          }
          // 真相源是列 review_count（0019 迁移后），content 同名字段仅兼容遗留数据。
          const rawCount = typeof it.review_count === 'number' ? it.review_count : c.review_count
          const hint = reviewHintFor(rawCount, c.error_analysis)
          if (hint) {
            units.push({
              id: `${it.id}#t-hint`,
              text: { heading: hint.heading, lines: hint.lines },
              groupKey, role: 'question', label, spacePt,
            })
          }
        }

        if (includeAnswers) {
          // D-269：题面一个单元都没产出（空题干 + 无可用图）时跳过答案块，避免孤儿子答案。
          if (units.length === unitStart) continue
          const c = (it.content || {}) as { wrong_answer?: string; answer?: string; solution?: string }
          // 答案图同样只在「答疑解惑」卷出现，练习卷不带
          const aImages = (it.answer_image_urls || []).filter(Boolean)
          aImages.forEach((u, i) => units.push({ id: `${it.id}#a${i}`, url: u, groupKey, role: 'answer', label, spacePt }))
          // D-089：D-082 起「加答案」还能走文件/图片附件（answer_attachments），
          // 这类图片答案不在 answer_images 里，旧合成只读 answer_image_urls ⇒ 漏答案。
          // 这里把 image 类型且有签名 URL 的附件也纳入（doc/text 附件不进图像流，跳过）。
          const aAtt = (it.answer_attachments || []).filter((a: any) => a?.type === 'image' && a?.url)
          aAtt.forEach((a: any, i: number) => units.push({ id: `${it.id}#att${i}`, url: a.url, groupKey, role: 'answer', label, spacePt }))
          if ((c.wrong_answer || '').trim()) {
            units.push({ id: `${it.id}#t-wrong`, text: { heading: '我的错误作答：', lines: (c.wrong_answer || '').split('\n') }, groupKey, role: 'answer', label, spacePt })
          }
          if ((c.answer || '').trim()) {
            units.push({ id: `${it.id}#t-answer`, text: { heading: '答案：', lines: (c.answer || '').split('\n') }, groupKey, role: 'answer', label, spacePt })
          }
          if ((c.solution || '').trim()) {
            units.push({ id: `${it.id}#t-solution`, text: { heading: '解析：', lines: (c.solution || '').split('\n') }, groupKey, role: 'answer', label, spacePt })
          }
        }
      }
      // D-329：把本条目的母卷参考挂到它产出的所有单元上（文本块下游忽略）。
      // 同一母卷拆出的多题共用同一 scaleRef.key ⇒ computeUniformScales 会给它们同一 k。
      if (scaleRef) {
        for (let ui = unitStart; ui < units.length; ui += 1) units[ui].scaleRef = scaleRef
      }
    }
    if (!units.length) throw new BadRequestException('所选素材中没有可合成的图片')

    const out: SourceUnit[] = []
    for (const u of units) {
      // 文本块单元：不下载，直接作为 SourceUnit 交给下游（docx 原生段落 / PDF 位图渲染）
      if (u.text) {
        out.push({ id: u.id, text: u.text, groupKey: u.groupKey, role: u.role, label: u.label, spacePt: u.spacePt, scaleRef: u.scaleRef, figure: u.figure })
        continue
      }
      if (!u.url) continue
      const url = u.url
      let buffer: Buffer
      try {
        // D-091（思傅 2026-11-18，打印清晰度治本）：自家 storage 的 display 图
        // 优先反查同 hash 目录的 original 原图——display 是 1600px + WebP q80 有损，
        // 原图能去掉压缩模糊（存量题立刻受益）。读不到原图回退正常下载，绝不阻断。
        buffer = await this.downloadOriginalPreferred(url)
      } catch (e) {
        console.error('[combine] 素材下载失败，跳过', u.id, e)
        continue
      }

      // 格式归一：pdf-lib 与 docx 都只吃 PNG/JPEG，而素材里存在 WebP/HEIC 等格式
      // （微信侧产出、以及图片管线中间产物）。不归一会出现「PDF 报没有可合成的
      // 图片」「Word 里图片损坏打不开」——两处症状不同，根因同一个。
      // D-063：逻辑抽到共用单元 image-normalize.ts（复习本合成与资料库多图合成
      // 共用一份），此处不再复制第二份，避免两处格式兼容行为漂移。
      const norm = await normalizeImageSource(buffer, u.id)
      if (!norm) {
        console.error('[combine] 无法解析图片，跳过', u.id)
        continue
      }
      out.push({ id: u.id, groupKey: u.groupKey, role: u.role, label: u.label, spacePt: u.spacePt, scaleRef: u.scaleRef, figure: u.figure, ...norm })
    }
    return out
  }

  /**
   * 合成入口：按目标格式分发。
   *
   * - `pdf`：Guillotine-BSSF 智能拼页，多图共用一页，省纸少留白；
   * - `docx`：图片按选择顺序顺排进 Word，家长可继续编辑、加批注后再打印。
   *
   * `includeAnswers`（思傅 2026-10-26）：默认 false——合成的是纯题目卷（只有题面图）；
   * 为 true 时本题的 答案/解析/错误作答 以文本块形式跟在题面图后一并合成。
   */
  async combine(
    userId: string,
    ids: string[],
    format: CombineFormat = 'pdf',
    includeAnswers = false,
    /**
     * D-139：归档标题。不传沿用 `复习资料[-含答案]-日期`。
     * 为什么需要：家长在「我的文档」里按「练习卷」找刚生成的文件，
     * 而归档标题写的是「复习资料-2026/11/23.pdf」——搜/翻都找不到，
     * 看起来像「生成了但没保存」（2026-11-23 iOS 实测即此）。
     */
    title?: string,
  ): Promise<CombineResult> {
    return format === 'docx'
      ? this.combineIntoDocx(userId, ids, includeAnswers, title)
      : this.combineIntoPdf(userId, ids, includeAnswers, title)
  }

  /**
   * 把文本块渲染成白底 PNG——PDF 没法直接嵌 CJK 字体（pdf-lib 标准字体不含中文），
   * 文本块走位图：sharp 的 SVG 渲染（librsvg/Pango，本机有微软雅黑）出图后与普通图片
   * 一样进拼页流程。渲染失败返回 null：调用方跳过该块并留痕，绝不因单个文本块让合成整体失败。
   */
  private async renderTextPng(block: TextBlock): Promise<{ buffer: Buffer; width: number; height: number } | null> {
    const FS = 36 // 正文字号 px
    const LH = Math.round(FS * 1.75)
    const PAD = 30
    const W = 1400 // 画布宽 px：A4 可用宽下约 40 个汉字/行
    const charW = (ch: string) => (ch.charCodeAt(0) > 0x2e80 ? FS : Math.round(FS * 0.55))
    const wrap = (s: string): string[] => {
      const rows: string[] = []
      let line = ''
      let w = 0
      for (const ch of s) {
        const cw = charW(ch)
        if (w + cw > W - PAD * 2 && line) {
          rows.push(line)
          line = ''
          w = 0
        }
        line += ch
        w += cw
      }
      if (line) rows.push(line)
      return rows.length ? rows : [' ']
    }
    const visual: { text: string; bold: boolean; color: string }[] = []
    // D-089：LaTeX → 可读符号（√、分数、上下标、希腊字母…），与前端 view 态一致。
    // 必须在折行前转——latexToReadable 会把 $...$ 转成含 \n 的行间公式。
    const readable = (s: string) => latexToReadable(s)
    if (block.heading) visual.push({ text: readable(block.heading), bold: true, color: '#2E6F4E' })
    for (const l of block.lines) {
      readable(l)
        .split('\n')
        .forEach((seg) => wrap(seg).forEach((t) => visual.push({ text: t, bold: false, color: '#1a1a1a' })))
    }
    const H = PAD * 2 + visual.length * LH
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const body = visual
      .map(
        (v, i) =>
          `<text x="${PAD}" y="${PAD + LH * i + Math.round(FS * 0.9)}" font-family="Microsoft YaHei, SimHei, sans-serif" font-size="${FS}" font-weight="${v.bold ? 'bold' : 'normal'}" fill="${v.color}" xml:space="preserve">${esc(v.text)}</text>`,
      )
      .join('')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="white"/>${body}</svg>`
    try {
      const buffer = await sharp(Buffer.from(svg)).png().toBuffer()
      return { buffer, width: W, height: H }
    } catch (e) {
      console.warn('[combine] 文本块渲染为图片失败，PDF 版跳过该答案区块:', (e as Error)?.message)
      return null
    }
  }

  /**
   * D-087：题号 /「解答」/ 页眉页脚的小型文字标签。
   * 中文仍走 sharp 的 SVG 位图（pdf-lib 标准字体没有 CJK 字形）；
   * 左侧一条 4px 同色细线是唯一的强调元素，其余靠留白与字阶建立层级。
   */
  private async renderLabelPng(
    text: string,
    color: string,
    fontSize = 28,
  ): Promise<{ buffer: Buffer; width: number; height: number } | null> {
    const W = Math.min(500, Math.max(120, [...text].length * fontSize + 44))
    const H = Math.round(fontSize * 1.6)
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="white"/><rect x="0" y="2" width="4" height="${H - 4}" fill="${color}" opacity="0.7"/><text x="16" y="${Math.round(H * 0.72)}" font-family="Microsoft YaHei, SimHei, sans-serif" font-size="${fontSize}" font-weight="bold" fill="${color}" xml:space="preserve">${esc(text)}</text></svg>`
    try {
      const buffer = await sharp(Buffer.from(svg)).png().toBuffer()
      return { buffer, width: W, height: H }
    } catch (e) {
      console.warn('[combine] 标签渲染失败，跳过:', (e as Error)?.message)
      return null
    }
  }

  /**
   * 把选中的素材合成标准 A4 PDF。
   * 素材 = 图片条目自身主图 + 题目条目的题面图（#119 起，见 fetchImages 展开逻辑）。
   *
   * 排版策略（D-087 逐题清晰版式，替代原 Guillotine-BSSF 按图高重排）：
   *  1. 按题目分组，题面图 → 答案图 → 解析保持选中顺序；
   *  2. 每题一区块，带题号标题 /「解答」标签，区块不跨页；
   *  3. 页内纵向流、统一左对齐，行距 10pt / 题距 22pt，页脚标页码；
   *  4. D-088：不画顶部页头，题号缩到 15px，并在题面与答案之间留做题空间
   *     （应用题 96pt / 填空选择 24pt，判据见 question-space.ts）。
   *
   * BSSF 虽省纸，但会打乱题图顺序，导致「题和图不知道哪个是哪个」——已弃用。
   * 结果转存 TOS 并归档进 documents（文档页）。
   */
  async combineIntoPdf(userId: string, ids: string[], includeAnswers = false, titleOverride?: string): Promise<CombineResult> {
    const fetched = await this.fetchImages(userId, ids, includeAnswers)
    if (!fetched.length) throw new BadRequestException('所选素材中没有可合成的图片')

    const pdf = await PDFDocument.create()
    const day = new Date().toLocaleDateString('zh-CN')

    // D-087：按题目分组（Map 保插入顺序 = 用户选题顺序），不再按图高重排。
    // 题面图 → 答案图 → 解析严格相邻；一道题就是一个不可拆的区块。
    const groups = new Map<string, SourceUnit[]>()
    for (const u of fetched) {
      if (!groups.has(u.groupKey)) groups.set(u.groupKey, [])
      groups.get(u.groupKey)!.push(u)
    }

    // 题号 /「解答」标签。中文走 sharp 位图（pdf-lib 标准字体无 CJK 字形）。
    // D-088：题号由 30 缩到 15（用户要求小一半），不再做「顶 header」；
    // 字号：题号 15 / 解答 26 / 页码 20，靠留白与位置而非大标题建立层级。
    type Embedded = { image: any; width: number; height: number }
    const labels = new Map<string, Embedded>()
    let ordinal = 0
    for (const [g, arr] of groups) {
      ordinal += 1
      const title = arr.find((u) => u.label)?.label || `第 ${ordinal} 题`
      const specs: Array<[string, string, string, number]> = [[`${g}:title`, title, '#1F2937', 15]]
      // D-089：去掉「解答（思路与过程）」标签——答案紧跟题面，一个换行即可，不再加大标题。
      for (const [key, text, color, size] of specs) {
        const png = await this.renderLabelPng(text, color, size)
        if (!png) continue
        labels.set(key, { image: await pdf.embedPng(png.buffer), width: png.width, height: png.height })
      }
    }
    // D-088：用户不要顶部「复习资料」页头——整页从第一道题开始，省下的空间留给做题。
    // 页脚页码保留；文档标题仍在 documents.title 里，不靠页眉也能辨认。

    // 内容解码：文本块渲染成白底 PNG；图片格式双向兜底（与旧版一致）
    const decoded: Array<{ key: string; image: any; width: number; height: number; groupKey: string; role: 'question' | 'answer'; scaleRef?: SourceMeta['scaleRef'] }> = []
    for (const unit of fetched) {
      let s: ImageSource
      if (isTextUnit(unit)) {
        const png = await this.renderTextPng(unit.text)
        if (!png) continue
        // 文本块位图不带 scaleRef（D-329）：它不是原卷裁图，按自身尺寸适配，不参与母卷统一缩放
        s = { id: unit.id, buffer: png.buffer, isPng: true, width: png.width, height: png.height, groupKey: unit.groupKey, role: unit.role, label: unit.label, spacePt: unit.spacePt }
      } else s = unit
      let image: any
      try {
        try { image = s.isPng ? await pdf.embedPng(s.buffer) : await pdf.embedJpg(s.buffer) }
        catch { image = s.isPng ? await pdf.embedJpg(s.buffer) : await pdf.embedPng(s.buffer) }
      } catch (e) {
        console.error('[pdf] 图片解码失败，跳过', s.id, e)
        continue
      }
      decoded.push({ key: s.id, image, width: image.width || s.width, height: image.height || s.height, groupKey: s.groupKey, role: s.role, scaleRef: s.scaleRef })
    }
    const byUnit = new Map(decoded.map((d) => [d.key, d]))
    if (!byUnit.size) throw new BadRequestException('所选素材中没有可合成的图片')

    // D-329：按母卷算统一缩放系数 k。bin 依赖下列常量，故在其后计算；
    // 所有图片先乘 k 得到「同卷同比例」的排版尺寸，再交给 layoutQuestionBlocks。
    const binPdf = {
      width: A4_PT.width - PAGE_MARGIN * 2,
      height: A4_PT.height - PAGE_MARGIN * 2 - 0 - 26, // HEADER_H=0 / FOOTER_H=26
    }
    const scalesPdf = computeUniformScales(
      decoded.map((d) => ({
        id: d.key,
        width: d.width,
        height: d.height,
        refKey: d.scaleRef?.key,
        refWidth: d.scaleRef?.refWidth,
        refHeight: d.scaleRef?.refHeight,
      })),
      binPdf,
    )
    const scaledPdf = (d: (typeof decoded)[number]) => scalesPdf.get(d.key) || { k: 1, width: d.width, height: d.height }

    // 一题一区块：题号 → 题面 → 解答标签 → 答案/解析，组间留白 22pt、组内 10pt
    const blocks: BlockInput[] = []
    for (const [g, arr] of groups) {
      const rows: RowInput[] = []
      const title = labels.get(`${g}:title`)
      if (title) rows.push({ key: `__label:${g}:title`, width: title.width, height: title.height, kind: 'label' })
      let answerMarked = false
      for (const u of arr) {
        if (u.role === 'answer' && !answerMarked) {
          answerMarked = true
          const am = labels.get(`${g}:answer`)
          if (am) rows.push({ key: `__label:${g}:answer`, width: am.width, height: am.height, kind: 'label' })
        }
        const d = byUnit.get(u.id)
        // D-272：标 figure=true 的才是真实图片行（文本块渲染的位图不标），同题题干多图可并排（答案不并排）
        // D-329：先乘统一 k（同卷同比例），再交给版式引擎；text 文本块不参与母卷缩放（k 退化为自身适配）
        // D-332：只有「题目图形」（题干内嵌切图 figure=true）可并排；题干整题裁图/答案图不并排
        if (d) {
          const sc = scaledPdf(d)
          rows.push({ key: d.key, width: sc.width, height: sc.height, kind: u.role, figure: u.figure === true })
        }
      }
      // D-088：练习卷在「题面 → 答案」之间留做题空白（选择 24pt / 应用 96pt）。
      // D-089：含答案解析的复习资料不放做题空间——答案紧跟题面，只留一个换行（20pt），
      //        否则每题高度接近整页、一页放不下两题，且答案与题面被空白拉开。
      const rawSpacePt = arr.find((u) => u.role === 'question')?.spacePt ?? 0
      const spacePt = includeAnswers ? Math.min(rawSpacePt, 20) : rawSpacePt
      if (spacePt > 0) {
        const at = rows.findIndex((r) => r.key.startsWith('__label:') && r.key.endsWith(':answer'))
        const spaceRow: RowInput = { key: `__space:${g}`, width: 1, height: spacePt, kind: 'space' }
        if (at >= 0) rows.splice(at, 0, spaceRow)
        else rows.push(spaceRow)
      }
      if (rows.length) blocks.push({ key: g, label: arr.find((u) => u.label)?.label || '', rows })
    }

    const HEADER_H = 0 // D-088：去掉顶部页头
    const FOOTER_H = 26
    const bin = {
      width: A4_PT.width - PAGE_MARGIN * 2,
      height: A4_PT.height - PAGE_MARGIN * 2 - HEADER_H - FOOTER_H,
    }
    const contentTop = A4_PT.height - PAGE_MARGIN - HEADER_H
    // D-089：长解答允许跨两页、短题可合并同页——不再「一题超高就整块压缩到一页」。
    // 练习卷（无答案）仍走旧规则保持每题独立可作答。
    // D-329：高度上限放宽到整页可用高（放得下就不缩，仅超 A4 才等比缩减）
    const packed = layoutQuestionBlocks(blocks, bin, { allowSplit: includeAnswers, maxRowHeightRatio: 1 })
    if (!packed.length) throw new BadRequestException('所选素材中没有可合成的图片')

    // y 向下 → pdf-lib y 向上翻转；同一题的题与答永远相邻、不跨页
    let areaSum = 0
    for (let pi = 0; pi < packed.length; pi += 1) {
      const page = pdf.addPage([A4_PT.width, A4_PT.height])
      for (const b of packed[pi].blocks) {
        for (const r of b.rows) {
          // D-272：多图并排行（r.cells）逐格画；单图/标签/文本块行保持原路径
          const cells = r.cells && r.cells.length
            ? r.cells
            : [{ key: r.key, x: 0, y: 0, width: r.width, height: r.height }]
          for (const c of cells) {
            const img = c.key.startsWith('__label:')
              ? labels.get(c.key.slice(8))?.image
              : byUnit.get(c.key)?.image
            if (!img) continue
            page.drawImage(img, {
              x: PAGE_MARGIN + r.x + c.x,
              y: contentTop - (r.y + c.y + c.height),
              width: c.width,
              height: c.height,
            })
            areaSum += c.width * c.height
          }
        }
      }
      const foot = await this.renderLabelPng(`${pi + 1} / ${packed.length}`, '#8A7F72', 20)
      if (foot) {
        page.drawImage(await pdf.embedPng(foot.buffer), {
          x: A4_PT.width - PAGE_MARGIN - foot.width,
          y: PAGE_MARGIN / 2,
          width: foot.width,
          height: foot.height,
        })
      }
    }

    const pages = pdf.getPageCount()
    if (!pages) throw new BadRequestException('所选素材中没有可合成的图片')

    const pdfBuffer = Buffer.from(await pdf.save())
    // D-139：调用方显式给了标题就用它（例如「练习卷 · 2026/11/23」），否则沿用旧默认名。
    // 用 ?? 而不是 ||：空串也当「没给」，避免前端手抖传 '' 变成无名文档。
    const title = (titleOverride && titleOverride.trim())
      || (includeAnswers ? `复习资料（含答案）-${day}.pdf` : `复习资料-${day}.pdf`)
    // ⚠️ 对象存储的 key 只接受 ASCII（Supabase 会拒「Invalid key」），中文只能出现在
    //    documents.title（展示名）里——此前用中文 key 上传，切到 supabase 驱动后必然失败。
    const key = await this.storageService.uploadBuffer(pdfBuffer, `review-pack-${Date.now()}.pdf`, 'application/pdf')
    const url = await this.storageService.getPublicUrl(key)
    const docId = await this.archive(userId, {
      title,
      type: 'pdf',
      file_key: key,
      mime_type: 'application/pdf',
      size_bytes: pdfBuffer.length,
      // D-089：去解答标签/换行间隙/长题跨页/LaTeX 可读化/附件答案 ⇒ v3
      meta: { source_ids: ids, include_answers: includeAnswers, layout: 'question-blocks-v3' },
    })

    const fillRatio = areaSum > 0 ? Math.min(1, areaSum / (pages * bin.width * bin.height)) : 0
    console.log(`[pdf] 逐题版式合成完成：${groups.size} 题 / ${byUnit.size} 张图 → ${pages} 页，填充率 ${(fillRatio * 100).toFixed(1)}%`)
    return { url, key, doc_id: docId, pages, fillRatio, images: byUnit.size }
  }


  /**
   * 把选中的图片合成 Word（.docx），供家长二次编辑、加批注后再打印。
   *
   * 与 PDF 的差异：PDF 走「多图拼页省纸」，Word 走「一图一段顺排」——
   * docx 的排版引擎无法像 pdf-lib 那样精确控制多图同页布局，
   * 强行拼版会导致图片错位/被切断页，因此这里以「可编辑性」为第一目标：
   *   · 单图宽度不超过正文可用宽，高度不超过可用高（保证一图不跨页）；
   *   · 原图小于可用宽时不放大（避免插值糊图）；
   *   · 标题 + 生成信息置顶，图片居中顺排。
   */
  async combineIntoDocx(userId: string, ids: string[], includeAnswers = false, titleOverride?: string): Promise<CombineResult> {
    const fetched = await this.fetchImages(userId, ids, includeAnswers)
    if (!fetched.length) throw new BadRequestException('所选素材中没有可合成的图片')

    const day = new Date().toLocaleDateString('zh-CN')
    const imageUnits = fetched.filter((u): u is ImageSource => !isTextUnit(u))
    const imageCount = imageUnits.length
    // D-329：Word 与 PDF 同口径——按母卷算统一 k，所有图片先乘 k 再排版。
    // avail 用 DOCX 可用区（px @96dpi），与 PDF bin（pt）宽高比一致，k 无量纲、数值相同。
    const scalesDocx = computeUniformScales(
      imageUnits.map((s) => ({
        id: s.id,
        width: s.width,
        height: s.height,
        refKey: s.scaleRef?.key,
        refWidth: s.scaleRef?.refWidth,
        refHeight: s.scaleRef?.refHeight,
      })),
      { width: DOCX_MAX_W, height: DOCX_MAX_H },
    )
    const scaledDocx = (s: ImageSource) => scalesDocx.get(s.id) || { k: 1, width: s.width, height: s.height }
    const children: Array<Paragraph | Table> = [
      new Paragraph({
        heading: HeadingLevel.TITLE,
        alignment: AlignmentType.CENTER,
        spacing: { after: 120 },
        children: [new TextRun({ text: includeAnswers ? `复习资料（含答案） ${day}` : `复习资料 ${day}`, bold: true, size: 36, font: '黑体' })],
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 240 },
        children: [
          new TextRun({
            text: `共 ${imageCount} 张图片${includeAnswers ? ' · 含答案与解析' : ''} · 生成于 ${day}`,
            size: 20, color: '6B655D', font: '宋体',
          }),
        ],
      }),
    ]

    let heightSum = 0
    // D-272：Word 里同题连续题干多张图片走「无边框表格」并排（答案图/单图仍走原段落竖排）。
    // 判据与 PDF 共用 planImageRow（只差单位：DOCX 为 px @96dpi）；并排缩得太小则回退竖排。
    const DOCX_ROW_GAP = 10 // px
    const DOCX_MIN_ROW_H = Math.round(MIN_IMAGE_ROW_HEIGHT_PT * (96 / 72)) // 72pt → 96px
    const singleImageParagraph = (s: ImageSource): Paragraph | null => {
      // D-329：先乘统一 k（同卷同比例），再兜底等比缩放到正文可用区内（不放大）
      const base = scaledDocx(s)
      const scale = Math.min(1, DOCX_MAX_W / base.width, DOCX_MAX_H / base.height)
      const width = Math.max(1, Math.round(base.width * scale))
      const height = Math.max(1, Math.round(base.height * scale))
      heightSum += height
      try {
        return new Paragraph({
          // D-332：图形居中；题干整题裁图、答案图等文字内容载体一律左对齐（符合常见排版习惯）
          alignment: s.figure ? AlignmentType.CENTER : AlignmentType.LEFT,
          spacing: { before: 120, after: 120 },
          children: [
            new ImageRun({
              type: s.isPng ? 'png' : 'jpg',
              data: s.buffer,
              transformation: { width, height },
            }),
          ],
        })
      } catch (e) {
        console.error('[docx] 图片写入失败，跳过', s.id, e)
        return null
      }
    }
    const pushSingle = (s: ImageSource) => {
      const p = singleImageParagraph(s)
      if (p) children.push(p)
    }
    const imageTable = (group: ImageSource[], plan: ImageRowPlan): Table | null => {
      const TWIP_PER_PX = 15
      const gapTw = Math.round(DOCX_ROW_GAP * TWIP_PER_PX)
      const cols = plan.cells.map((c, idx) => Math.round(c.width * TWIP_PER_PX) + (idx < plan.cells.length - 1 ? gapTw : 0))
      const totalTw = cols.reduce((s, n) => s + n, 0)
      try {
        const cells = plan.cells.map((c, idx) => {
          const src = group[idx]
          const width = Math.max(1, Math.round(c.width))
          const height = Math.max(1, Math.round(c.height))
          return new TableCell({
            width: { size: cols[idx], type: WidthType.DXA },
            margins: { top: 40, bottom: 40, left: 0, right: 0 },
            children: [
              new Paragraph({
                alignment: AlignmentType.LEFT,
                spacing: { before: 0, after: 0 },
                children: [
                  new ImageRun({
                    type: src.isPng ? 'png' : 'jpg',
                    data: src.buffer,
                    transformation: { width, height },
                  }),
                ],
              }),
            ],
          })
        })
        heightSum += Math.round(plan.height) + 8
        return new Table({
          rows: [new TableRow({ children: cells })],
          width: { size: totalTw, type: WidthType.DXA },
          columnWidths: cols,
          borders: TableBorders.NONE,
          alignment: AlignmentType.CENTER,
        })
      } catch (e) {
        console.error('[docx] 并排图片表格写入失败，回退单图', (e as Error)?.message)
        return null
      }
    }
    let pending: ImageSource[] = []
    const flushImages = () => {
      const group = pending
      pending = []
      if (!group.length) return
      let idx = 0
      while (idx < group.length) {
        let plan: ImageRowPlan | null = null
        let end = idx
        for (let k = idx + 1; k < group.length; k += 1) {
          // D-329：并排图先乘统一 k（同卷同比例），再判能否并排；未缩放时保持原口径
          const cand = planImageRow(
            group.slice(idx, k + 1).map((s) => {
              const b = scaledDocx(s)
              return { key: s.id, width: b.width, height: b.height }
            }),
            DOCX_MAX_W, DOCX_MAX_H, DOCX_ROW_GAP, DOCX_MIN_ROW_H,
          )
          if (!cand) break
          plan = cand
          end = k
        }
        if (plan) {
          const table = imageTable(group.slice(idx, end + 1), plan)
          if (table) children.push(table)
          else for (let k = idx; k <= end; k += 1) pushSingle(group[k])
          idx = end + 1
        } else {
          pushSingle(group[idx])
          idx += 1
        }
      }
    }

    for (const unit of fetched) {
      // 文本块（带答案模式）：Word 原生段落——可编辑、可批注，不走位图
      if (isTextUnit(unit)) {
        // 文本块打断图片连续性：先把已缓冲的题面/答案图片冲出去
        flushImages()
        const b = unit.text
        // 🔴 D-269：Word 文本块必须先过 LaTeX 可读化（与 PDF 的 renderTextPng、
        //   document.service 的 textParagraphs 同源）。此前直接写 b.lines 原始字符串，
        //   库里的 \sqrt{13} / \frac{-3±\sqrt{5}}{2} 被原样印进 Word ⇒ 家长看不懂。
        //   latexToReadable 会把 $$…$$ 行间公式展开成 \n，所以先转整体再按行切段，
        //   否则跨行公式会被拦腰截断。
        const heading = latexToReadable(b.heading || '')
        if (heading) {
          children.push(
            new Paragraph({
              spacing: { before: 160, after: 40 },
              children: [new TextRun({ text: heading, bold: true, size: 24, color: '2E6F4E', font: '黑体' })],
            }),
          )
        }
        for (const rawLine of b.lines) {
          const readable = latexToReadable(rawLine || '')
          for (const line of (readable ? readable.split('\n') : [''])) {
            children.push(
              new Paragraph({
                spacing: { after: 60 },
                children: [new TextRun({ text: line || ' ', size: 24, font: '宋体' })],
              }),
            )
          }
        }
        continue
      }
      // D-272：只有题干（question）图片缓冲成组并排；答案/解析图片一律单独一段竖排
      //   （思傅 2026-12-17 修订：答案不用并排，只用将题目中的图片并排即可）
      // D-332：并排行缓冲按「同一道题 + 图形（figure=true）」隔离——换题必先冲刷，
      //   不同题目绝不并排；整题裁图/答案图/文本块直接单图顺排（左对齐）。
      const canJoin = canJoinFigureRow(pending.length ? pending[0].groupKey : null, unit)
      if (!canJoin) {
        flushImages()
        if (unit.role !== 'question' || unit.figure !== true) {
          pushSingle(unit)
          continue
        }
      }
      pending.push(unit)
    }
    flushImages()

    const doc = new Document({
      sections: [
        {
          properties: {
            page: {
              size: { width: A4_TWIP.width, height: A4_TWIP.height },
              margin: {
                top: DOCX_MARGIN_TWIP,
                right: DOCX_MARGIN_TWIP,
                bottom: DOCX_MARGIN_TWIP,
                left: DOCX_MARGIN_TWIP,
              },
            },
          },
          children,
        },
      ],
    })

    const docxBuffer = Buffer.from(await Packer.toBuffer(doc))
    // D-139：与 PDF 分支同口径——显式标题优先
    const title = (titleOverride && titleOverride.trim())
      || (includeAnswers ? `复习资料（含答案）-${day}.docx` : `复习资料-${day}.docx`)
    const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    const key = await this.storageService.uploadBuffer(docxBuffer, `review-pack-${Date.now()}.docx`, mime)
    const url = await this.storageService.getPublicUrl(key)
    const docId = await this.archive(userId, {
      title,
      type: 'docx',
      file_key: key,
      mime_type: mime,
      size_bytes: docxBuffer.length,
      meta: { source_ids: ids, include_answers: includeAnswers },
    })

    // docx 由 Word 排版引擎分页，这里只能按累计图高估算，仅用于前端提示文案
    const pages = Math.max(1, Math.ceil(heightSum / DOCX_MAX_H))
    console.log(`[docx] 合成完成：${imageCount} 张图${includeAnswers ? ' + 答案文本块' : ''}，估算 ${pages} 页`)
    return { url, key, doc_id: docId, pages, fillRatio: 0, images: imageCount }
  }

  /** 归档进文档页。入库失败不影响合成结果返回，但必须打全错（best-effort catch 铁律） */
  private async archive(
    userId: string,
    input: { title: string; type: string; file_key: string; mime_type: string; size_bytes: number; meta?: Record<string, unknown> },
  ): Promise<string> {
    try {
      // P-036 D2：按 source_ids 反查学科归属（单一=该科 / 多科=mixed 虚拟综合 / 无=none）。
      // 反查失败由 service 内部降级 none，不影响归档。
      const sourceIds = Array.isArray(input.meta?.source_ids)
        ? (input.meta!.source_ids as unknown[]).filter((x): x is string => typeof x === 'string')
        : []
      const scope = await this.documentsService.resolveSubjectScopeByQuestionIds(userId, sourceIds)
      const doc = await this.documentsService.create(userId, {
        ...input,
        subject_id: scope.subject_id,
        subject_scope: scope.subject_scope,
        // 时间窗存在 meta.time_scope（由调用方/前端写入）；此处不覆盖既有 meta。
      })
      return doc.id
    } catch (e) {
      console.error('[combine] 文档记录入库失败（不影响返回）', input.title, e)
      return ''
    }
  }
}
