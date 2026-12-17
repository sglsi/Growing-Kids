import { Injectable } from '@nestjs/common'
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel,
  AlignmentType, Footer, PageNumber, BorderStyle, ImageRun,
} from 'docx'
import sharp from 'sharp'
import { getSupabaseClient } from '../storage/database/supabase-client'
import { StorageService } from '../storage/storage.service'
import { cleanStr, cleanDate } from '../shared/query-param'
import { splitQuestionRuns } from '../shared/inline-figure-runs'
import { resolveFigureMode } from '../shared/question-figure-mode'
import { latexToReadable } from '../pdf/latex'
import { reviewHintFor } from '../shared/review-hint'

/**
 * export-composer（导出合成器，D-108 正名）：把条目/资料合成 PDF/DOCX 的生成逻辑。
 * 与 DocumentsService（export-archive，只管 documents 表产物记录）职责分离；二者不是重复实现，不合并。
 * 同仓库还有 pdf.service / ocr.service 两处 DOCX：面向不同数据源与版式，亦不合并。
 */

/** 单题最多嵌入的图片数：防止一份汇总卷被几十张原图撑到打不开 */
const MAX_IMAGES_PER_QUESTION = 6
/** 单图字节上限（与 OcrService.fetchDocxImage 对齐） */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
/** docx 正文可用宽度（px @96dpi，A4 扣边距后约 600） */
const DOCX_IMAGE_MAX_W = 600

type DocxImage = { data: Buffer; width: number; height: number; type: 'jpg' | 'png' | 'gif' | 'bmp' }

interface ExportParams {
  subject_id?: string
  start_date?: string
  end_date?: string
  title: string
  /** 是否包含已掌握题目；默认 false（已掌握题目不进入汇总） */
  include_mastered?: boolean
  /**
   * 指定题目 id 白名单（详情页「导出打印」用）：只导出这几条，忽略时间/掌握筛选。
   * 思傅 2026-10-26 修「详情页导出打印带出其他题目」——旧端点只有 subject 维度筛选，
   * 详情页传 subject_id 会把整科题目全导出来。
   */
  ids?: string[]
  /**
   * 是否包含答案/解析/错误作答区块。
   *
   * ⚠️ 语义已于 2026-10-28 统一（GK-OPS-18 `R-技术-13` 关闭）：
   * **不传 / undefined = 不含答案**（与 `pdf/combine` 一致）。
   *
   * 旧实现是 `!== false` ⇒ 不传就含答案，而汇总页恰好不传，于是同一个产品里
   * 「汇总导出」和「复习本合成」对"默认给什么"给出相反答案。产品口径裁定为：
   * **本产品的主用途是打给孩子做练习**（打印练习），答案属于"对答案/讲解"的
   * 第二用途，必须明示索取 —— 默认给答案等于把练习卷变成答案纸。
   */
  include_answers?: boolean
}

interface RawRow {
  id: string
  content: {
    question?: string
    answer?: string
    solution?: string
    wrong_answer?: string
    /**
     * 题面图 / 题目附图的 storage key。识别页 OCR 后题块照片就存在这里，
     * 题干里的几何图、图表、示意图都在这张图里 —— 导出时若不嵌入，
     * 打印出来只剩文字，孩子根本没法作答（本次修复的直接对象）。
     */
    question_images?: string[]
    images?: string[]
    /**
     * 题干内嵌图（P-034 / D-075）：`[图N]` 与 slot 一一对应，导出时原位交错插图，
     * 而不是像 question_images 那样统一堆在题干之后。
     */
    question_inline_figures?: Array<{ slot: number; file_key: string }>
    /** D-155：出卷定档（inline/whole/none/page）；老数据缺失按 resolveFigureMode 推断 */
    figure_mode?: string
    /** 答案图只在 include_answers=true 时导出，避免练习卷泄答案 */
    answer_images?: string[]
    error_analysis?: { type?: string; label?: string; reason?: string; suggestion?: string } | null
    review_count?: number
  }
  /**
   * C4（0019 迁移）后复习档位是**列**，不再在 content 里。
   * 旧导出只读 content.review_count ⇒ 迁移后「复习进度」一行静默消失。
   * 这里同时保留 content 兜底，兼容迁移前遗留数据。
   */
  review_count?: number | null
  source: string | null
  created_at: string
  subjects: { id: string; name: string } | null
}

@Injectable()
export class DocumentService {
  constructor(private readonly storageService: StorageService) {}

  /**
   * storage key → docx 可嵌入的图片。
   *
   * 走 StorageService.readObject() 直读（local 读盘 / supabase download），
   * 不走 HTTP 回自己的公开读端点：getPublicUrl() 在 local 驱动下给的是
   * 127.0.0.1 回环地址，容器里下载常 404（storage.service.ts:163 已记录同一坑）。
   *
   * docx 的 ImageRun 必须显式给 type，否则媒体扩展名是 .undefined、Word 里图裂。
   * 非 PNG/JPEG/GIF/BMP 的格式统一用 sharp 转 PNG。
   */
  private async loadImage(key: string): Promise<DocxImage | null> {
    if (!key || typeof key !== 'string') return null
    try {
      let buf = await this.storageService.readObject(key)
      if (!buf || !buf.length) return null
      if (buf.length > MAX_IMAGE_BYTES) {
        console.warn('[document/export] 图片超过 8MB，跳过', key)
        return null
      }
      let meta = await sharp(buf).metadata()
      const width = meta.width ?? 0
      const height = meta.height ?? 0
      if (!width || !height) return null
      let type: DocxImage['type'] = 'png'
      if (meta.format === 'jpeg') type = 'jpg'
      else if (meta.format === 'gif') type = 'gif'
      else if (meta.format !== 'png') {
        buf = await sharp(buf).png().toBuffer()
        meta = await sharp(buf).metadata()
      }
      return { data: buf, width: meta.width ?? width, height: meta.height ?? height, type }
    } catch (e) {
      console.warn('[document/export] 图片读取/解析失败，跳过', key, (e as Error)?.message ?? e)
      return null
    }
  }

  /** 把一组 storage key 转成居中的图片段落；单图失败写一行诚实提示，不阻断整份导出 */
  private async imageParagraphs(keys: string[]): Promise<Paragraph[]> {
    const out: Paragraph[] = []
    const seen = new Set<string>()
    let embedded = 0
    for (const key of keys) {
      if (embedded >= MAX_IMAGES_PER_QUESTION) break
      if (!key || seen.has(key)) continue
      seen.add(key)
      const img = await this.loadImage(key)
      if (!img) {
        out.push(
          new Paragraph({
            spacing: { after: 60 },
            children: [new TextRun({ text: '（本题图片未能嵌入，请回原流程查看）', size: 18, color: '9A948A', italics: true })],
          }),
        )
        continue
      }
      const w = Math.min(DOCX_IMAGE_MAX_W, img.width)
      const h = Math.max(1, Math.round((img.height * w) / img.width))
      out.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 80, after: 160 },
          children: [new ImageRun({ data: img.data, type: img.type, transformation: { width: w, height: h } })],
        }),
      )
      embedded += 1
    }
    return out
  }

  /**
   * 单张内嵌图段落：复用 loadImage 的 storage key 直读与同一套缩放护栏。
   * 读不到就写一行诚实提示，不阻断整卷、也不拿别的图顶替（D-020 fail-closed）。
   */
  private async inlineFigureParagraph(key: string): Promise<Paragraph> {
    const img = await this.loadImage(key)
    if (!img) {
      return new Paragraph({
        spacing: { after: 60 },
        children: [new TextRun({ text: '（本题内嵌图未能嵌入，请回原流程查看）', size: 18, color: '9A948A', italics: true })],
      })
    }
    const w = Math.min(DOCX_IMAGE_MAX_W, img.width)
    const h = Math.max(1, Math.round((img.height * w) / img.width))
    return new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 80, after: 160 },
      children: [new ImageRun({ data: img.data, type: img.type, transformation: { width: w, height: h } })],
    })
  }

  /**
   * 题干段落：把 `[图N]` 切成文字段 + 内嵌图段，原位交错输出。
   * 没有标记时仍输出文字段，并把无锚点的内嵌切图按 slot 升序追加在题干后（D-270，
   * 与前端 questionRichHtml / PDF 链同口径）；同一 slot 只取第一张、超过上限降级为文字。
   */
  private async questionParagraphs(question: string, figs: Array<{ slot: number; file_key: string }>): Promise<Paragraph[]> {
    const keyBySlot = new Map<number, string>()
    for (const f of figs || []) {
      if (f && typeof f.slot === 'number' && f.file_key && !keyBySlot.has(f.slot)) keyBySlot.set(f.slot, f.file_key)
    }
    const runs = splitQuestionRuns(question, (slot) => keyBySlot.get(slot))
    const out: Paragraph[] = []
    let embedded = 0
    const consumed = new Set<number>()
    for (const run of runs) {
      if (run.kind === 'text') {
        out.push(...this.textParagraphs(run.text, { size: 22 }))
      } else if (embedded >= MAX_IMAGES_PER_QUESTION) {
        out.push(...this.textParagraphs(`[图${run.slot}]`, { size: 22 })) // 超上限：降级为文字
      } else {
        consumed.add(run.slot)
        out.push(await this.inlineFigureParagraph(run.ref))
        embedded += 1
      }
    }
    // 🔴 D-270：没有 [图N] 锚点的内嵌切图（历史回填/用户删了标记）按 slot 升序追加到题干后，
    //   否则这类题切到 inline 档后切图整张丢失（只剩文字）。与前端 D-158 / PDF 链同口径。
    const rest = [...keyBySlot.entries()].filter(([slot]) => !consumed.has(slot)).sort((a, b) => a[0] - b[0])
    for (const [slot, key] of rest) {
      if (embedded >= MAX_IMAGES_PER_QUESTION) {
        out.push(...this.textParagraphs(`[图${slot}]`, { size: 22 })) // 超上限：降级为文字
        continue
      }
      out.push(await this.inlineFigureParagraph(key))
      embedded += 1
    }
    return out
  }

  /**
   * 数据源：timeline_items 中 kind=question 的条目（content jsonb）
   *
   * 🔴 D-112 筛选口径（与前端 summary/index.tsx preview 必须逐字一致）：
   *   · 范围**恒为复习本内**（in_review_book=true）——毕业/暂停移出的题不进汇总，
   *     除非重新移入复习本（届时 in_review_book 回到 true 自然进范围）；
   *   · `mastered` 恢复为详情页「已掌握」的家长手标语义；`include_mastered`
   *     （参数名保留兼容）筛的正是它：默认排除手标已掌握，开启才纳入。
   *   · ids 白名单（详情页指定导出）不叠加任何主观/范围筛选。
   * D-111 的「按在复习本/已出本分流」已被本口径取代。
   */
  private async queryRows(userId: string, params: ExportParams): Promise<RawRow[]> {
    const client = getSupabaseClient()
    let q = client
      .from('timeline_items')
      .select('id, content, review_count, source, created_at, subjects:subject_id(id, name)')
      .eq('user_id', userId)
      .eq('kind', 'question')
      .is('deleted_at', null)

    // 脏参数防御：'undefined'/'null' 这类字符串当真值过滤会静默查不到数据，
    // 喂给日期列更会让 Postgres 解析失败直接 500
    const ids = (params.ids || []).filter((x) => typeof x === 'string' && x)
    const subjectId = cleanStr(params.subject_id)
    const startDate = cleanDate(params.start_date)
    const endDate = cleanDate(params.end_date)
    if (ids.length) {
      // 指定 id 白名单：精确导出这几条（详情页「导出打印」），不再叠加学科/时间/掌握筛选
      q = q.in('id', ids)
    } else {
      // ids 白名单（详情页导出打印）不叠加任何主观/范围筛选：用户明确点了哪题就导哪题。
      // D-112：范围恒为复习本内（毕业/暂停移出不算，除非重新移入）；开关筛家长手标已掌握。
      q = q.eq('in_review_book', true)
      if (subjectId) q = q.eq('subject_id', subjectId)
      if (startDate) q = q.gte('created_at', startDate)
      if (endDate) q = q.lte('created_at', endDate)
      if (!params.include_mastered) q = q.eq('mastered', false)
    }
    q = q.order('created_at', { ascending: true })

    const { data, error } = await q
    if (error) throw new Error(error.message)
    return (data || []) as unknown as RawRow[]
  }

  /**
   * P-036 D1：把「条件收题 / ids 白名单」解析为实际题目 id 列表，供 PDF 分支委托 PdfService.combine。
   * 与 exportDocx 共用 queryRows，使 DOCX/PDF 两种格式选题取自同一份结果（不出现"同一条件两份卷题目不同"）。
   */
  async resolveIdsByParams(userId: string, params: ExportParams): Promise<string[]> {
    const rows = await this.queryRows(userId, params)
    return rows.map((r) => r.id)
  }

  private textParagraphs(text: string, opts: { bold?: boolean; color?: string; size?: number; spacing?: number } = {}) {
    // D-155 / P3：与 PDF 链（pdf.service.ts renderTextPng 的 readable）同源。
    // 库存的是 LaTeX 源码，Word 里必须输出认识的符号（1/2、√3、x²），不是 \frac{1}{2}。
    // latexToReadable 会把 $$…$$ 行间公式展开成 \n，整体转换后再按行切段，
    // 不能先按原文本 \n 切——否则跨行公式会被拦腰截断。
    const readable = latexToReadable(text || '')
    const lines = readable ? readable.split('\n') : ['']
    return lines.map(
      (line) =>
        new Paragraph({
          spacing: { after: opts.spacing ?? 60 },
          children: [
            new TextRun({
              text: line || ' ',
              bold: opts.bold,
              color: opts.color,
              size: opts.size ?? 22,
              font: '宋体',
            }),
          ],
        }),
    )
  }

  async exportDocx(userId: string, params: ExportParams): Promise<Buffer> {
    const rows = await this.queryRows(userId, params)

    const groupMap = new Map<string, { name: string; rows: RawRow[] }>()
    rows.forEach((row) => {
      const sid = row.subjects?.id || 'none'
      const name = row.subjects?.name || '未分类'
      if (!groupMap.has(sid)) groupMap.set(sid, { name, rows: [] })
      groupMap.get(sid)!.rows.push(row)
    })

    const children: Paragraph[] = []

    children.push(
      new Paragraph({
        heading: HeadingLevel.TITLE,
        alignment: AlignmentType.CENTER,
        spacing: { after: 120 },
        children: [new TextRun({ text: params.title, bold: true, size: 40, font: '黑体' })],
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 360 },
        border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '2E6F4E' } },
        children: [
          new TextRun({
            // 「练习卷 / 答疑解惑」写进副标题：两份 Word 打出来长得几乎一样，
            // 不标版本就只能靠翻到答案那一页才知道手里拿的是哪一份。
            text: `共 ${rows.length} 题 · ${params.include_answers === true ? '答疑解惑（含答案与解析）' : '练习卷（不含答案）'} · 生成于 ${new Date().toLocaleDateString('zh-CN')}`,
            size: 20, color: '6B655D', font: '宋体',
          }),
        ],
      }),
    )

    // P-034 §3.9：打印卷页眉——只陈述做法，不承诺效果（M11 边界）；答疑卷不需要。
    if (params.include_answers !== true) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 240 },
          children: [new TextRun({ text: '先独立做，做完再对答案', size: 20, color: '6B655D', font: '宋体' })],
        }),
      )
    }

    let questionNo = 0
    for (const group of groupMap.values()) {
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 240, after: 160 },
          children: [new TextRun({ text: group.name, bold: true, size: 30, color: '2E6F4E', font: '黑体' })],
        }),
      )

      for (const row of group.rows) {
        questionNo += 1
        const c = row.content || {}
        children.push(
          new Paragraph({
            spacing: { before: 120, after: 80 },
            children: [new TextRun({ text: `${questionNo}. `, bold: true, size: 24, font: '宋体' })],
          }),
        )
        // D-155 / P0：与 pdf.service 共用同一份定档判据。
        // 旧实现这里无条件「题干文字 + 题面图后置全放」⇒ 同一段话印两遍；
        // 现按档位二选一：inline/none 用文字（含 [图N] 原位图），whole/page 用整题裁块。
        const decision = resolveFigureMode(c)
        if (decision.withStem) {
          children.push(...(await this.questionParagraphs(c.question || '', Array.isArray(c.question_inline_figures) ? c.question_inline_figures : [])))
        }

        // B/D 档才输出整题裁块，且此时题干文字不进卷（避免重复）。
        // 兼收 content.images（历史条目把附图放在这个字段）。
        if (decision.withWhole) {
          const questionImageKeys = [
            ...(Array.isArray(c.question_images) ? c.question_images : []),
            ...(Array.isArray(c.images) ? c.images : []),
          ]
          children.push(...(await this.imageParagraphs(questionImageKeys)))
        }

        // 答案区块（2026-10-28 语义统一）：只有显式 include_answers === true 才输出，
        // 不传 = 打印练习卷。与 pdf/combine 保持一致，避免同一产品两种默认。
        const withAnswers = params.include_answers === true

        // B2 / P-034 §3.5：练习卷按复习档位附辅助（0 纯题 / 1–2 提示 / ≥3 错因详解）。
        // 真相源是列 review_count；content 里的同名字段只作迁移前兜底。
        // 只在练习卷分支调用——答疑卷恒为完整详解，绝不做成四档。
        const reviewCount =
          typeof row.review_count === 'number' ? row.review_count : (typeof c.review_count === 'number' ? c.review_count : 0)
        const hint = withAnswers ? null : reviewHintFor(reviewCount, c.error_analysis)
        if (hint) {
          children.push(
            new Paragraph({
              spacing: { before: 40, after: 20 },
              children: [new TextRun({ text: hint.heading, bold: true, size: 20, color: '2E6F4E', font: '宋体' })],
            }),
          )
          children.push(...this.textParagraphs(hint.lines.join('\n'), { size: 20 }))
        }

        if (withAnswers && c.wrong_answer) {
          children.push(
            new Paragraph({ spacing: { before: 40, after: 40 }, children: [new TextRun({ text: '我的错误作答：', size: 20, color: '9A948A', font: '宋体' })] }),
          )
          children.push(...this.textParagraphs(c.wrong_answer, { size: 20, color: '9A948A' }))
        }

        if (withAnswers) {
          children.push(
            new Paragraph({ spacing: { before: 40, after: 40 }, children: [new TextRun({ text: '正确答案：', bold: true, size: 22, color: '2E6F4E', font: '宋体' })] }),
          )
          children.push(...this.textParagraphs(c.answer || '（暂无答案，待补充）', { size: 22 }))

          if (c.solution) {
            children.push(
              new Paragraph({ spacing: { before: 40, after: 40 }, children: [new TextRun({ text: '解析：', bold: true, size: 22, font: '宋体' })] }),
            )
            children.push(...this.textParagraphs(c.solution, { size: 22 }))
          }

          // 答案图只在「答疑解惑」卷里出现：练习卷带答案图等于提前给答案。
          const answerImageKeys = Array.isArray(c.answer_images) ? c.answer_images : []
          children.push(...(await this.imageParagraphs(answerImageKeys)))
        }

        // P2-16 错因分析（本地规则引擎结论；无则跳过；纯题目卷不输出）
        if (withAnswers && c.error_analysis?.label) {
          children.push(
            new Paragraph({
              spacing: { before: 40, after: 20 },
              children: [new TextRun({ text: `错因分析：${c.error_analysis.label}`, bold: true, size: 20, color: '2E6F4E', font: '宋体' })],
            }),
          )
          if (c.error_analysis.reason) {
            children.push(...this.textParagraphs(`原因：${c.error_analysis.reason}`, { size: 20, color: '9A948A' }))
          }
          if (c.error_analysis.suggestion) {
            children.push(...this.textParagraphs(`建议：${c.error_analysis.suggestion}`, { size: 20 }))
          }
        }

        // P2-18 复习进度（C4 后档位在列上；只有打印练习卷才写）
        if (reviewCount > 0) {
          children.push(
            new Paragraph({
              spacing: { before: 20, after: 20 },
              children: [new TextRun({ text: `复习进度：已复习 ${reviewCount} 次`, size: 18, color: '6B655D', italics: true, font: '宋体' })],
            }),
          )
        }

        if (row.source) {
          children.push(
            new Paragraph({
              spacing: { before: 40, after: 120 },
              children: [new TextRun({ text: `来源：${row.source}`, size: 18, color: '9A948A', italics: true, font: '宋体' })],
            }),
          )
        }
      }
    }

    if (!rows.length) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 1200 },
          children: [new TextRun({ text: '所选条件下暂无题目', size: 24, color: '9A948A', font: '宋体' })],
        }),
      )
    }

    const doc = new Document({
      styles: { default: { document: { run: { font: '宋体', size: 22 } } } },
      sections: [
        {
          properties: {},
          footers: {
            default: new Footer({
              children: [
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [
                    new TextRun({ children: ['第 ', PageNumber.CURRENT, ' 页 / 共 ', PageNumber.TOTAL_PAGES, ' 页'], size: 18, color: '9A948A', font: '宋体' }),
                  ],
                }),
              ],
            }),
          },
          children,
        },
      ],
    })

    return Packer.toBuffer(doc)
  }
}
