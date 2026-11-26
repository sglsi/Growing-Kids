import { Controller, Body, Post, Req, HttpCode } from '@nestjs/common'
import { DocumentService } from './document.service'
import { PdfService } from '../pdf/pdf.service'
import { StorageService } from '../storage/storage.service'
import { DocumentsService } from '../documents/documents.service'
import { requireUserId, type RequestWithUser } from '../shared/user-context'

interface ExportBody {
  subject_id?: string
  start_date?: string
  end_date?: string
  title?: string
  include_mastered?: boolean
  /** 指定题目 id 白名单（详情页「导出打印」只导本题）；提供时忽略学科/时间/掌握筛选 */
  ids?: string[]
  /**
   * true = 答疑解惑（含答案/解析/错答/错因）；**不传 = 打印练习卷（不含答案）**。
   * 2026-10-28 与 `pdf/combine` 统一默认口径（GK-OPS-18 R-技术-13 关闭）。
   */
  include_answers?: boolean
  /**
   * P-036 D1：导出格式。pdf = 逐题清晰版式（委托 PdfService.combine）；
   * docx = 富文本汇总（DocumentService.exportDocx）。**不传 = docx**（兼容既有调用）。
   * 两种格式共用同一份 queryRows 选题，保证"同一条件两份卷题目一致"。
   */
  format?: 'pdf' | 'docx'
}

@Controller('document')
export class DocumentController {
  constructor(
    private readonly documentService: DocumentService,
    private readonly pdfService: PdfService,
    private readonly storageService: StorageService,
    private readonly documentsService: DocumentsService,
  ) {}

  @Post('export')
  @HttpCode(200)
  async exportDocx(@Req() req: RequestWithUser, @Body() body: ExportBody) {
    const userId = requireUserId(req)
    const title = body.title || '成长学童·题目汇总'
    const withAnswers = body.include_answers === true
    const format: 'pdf' | 'docx' = body.format === 'pdf' ? 'pdf' : 'docx'
    const params = {
      subject_id: body.subject_id,
      start_date: body.start_date,
      end_date: body.end_date,
      title,
      include_mastered: body.include_mastered,
      ids: Array.isArray(body.ids) ? body.ids : undefined,
      include_answers: withAnswers,
    }

    // ---------- P-036 D1：PDF 分支，委托 PdfService 智能拼页 ----------
    // 复用同一份选题（resolveIdsByParams 走与 DOCX 相同的 queryRows），
    // 再按用户选题顺序排成 D-087 逐题清晰版式；归档也由 PdfService.archive 完成
    // （会写 source_ids + 学科归属），此处不重复入库。
    if (format === 'pdf') {
      const ids = await this.documentService.resolveIdsByParams(userId, params)
      if (!ids.length) {
        // 与 DOCX 空态一致：不抛 500，交给前端提示"当前条件没有题目"
        return { code: 200, msg: 'success', data: { url: '', file_key: '', title, empty: true } }
      }
      // D-139：把**原始** body.title 传下去（不是上面带默认值的 title），
      // 让归档名跟用户在页面上点的用途一致（「练习卷 · 日期」而不是「复习资料-日期」），
      // 否则家长在我的文档里按「练习卷」翻不到刚生成的文件。
      const combined = await this.pdfService.combine(userId, ids, 'pdf', withAnswers, body.title)
      const url = await this.storageService.getPublicUrl(combined.key)
      return { code: 200, msg: 'success', data: { url, file_key: combined.key, title } }
    }

    // ---------- DOCX 分支（原逻辑 + D2 归属归档） ----------
    const buffer = await this.documentService.exportDocx(userId, params)
    const fileName = `${Date.now()}.docx`
    const fileKey = await this.storageService.uploadBuffer(buffer, fileName, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    const url = await this.storageService.getPublicUrl(fileKey)
    console.log('[document/export] 已生成并上传', { userId, title, fileKey, bytes: buffer.length })

    try {
      // P-036 D2：按本卷实际题目 ids（或条件收题的学科）反查归属，写 subject_id/scope；
      // 时间窗存 meta.time_scope（生成参数，非独立列）。
      const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string' && !!x) : []
      let scope = await this.documentsService.resolveSubjectScopeByQuestionIds(userId, ids)
      // ids 模式由反查决定；条件收题（body.ids 空）且指定单一学科时归属该科，
      // 未指定学科（全部）视为跨科 mixed。
      if (!ids.length) {
        const sid = (body.subject_id || '').trim()
        scope = sid
          ? { subject_id: sid, subject_scope: 'single' }
          : { subject_id: null, subject_scope: 'mixed' }
      }
      const meta: Record<string, unknown> = { time_scope: { start: body.start_date || null, end: body.end_date || null } }
      await this.documentsService.create(userId, {
        title,
        type: 'docx',
        file_key: fileKey,
        mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size_bytes: buffer.length,
        meta,
        subject_id: scope.subject_id,
        subject_scope: scope.subject_scope,
      })
    } catch (e) {
      console.error('[document/export] 文档记录入库失败（不影响返回）', e)
    }

    return { code: 200, msg: 'success', data: { url, file_key: fileKey, title } }
  }
}
