import {
  Controller, Get, Post, Patch, Delete, Body, Param, Query, Req, HttpCode, BadRequestException,
} from '@nestjs/common'
import { LibraryService } from './library.service'
import { LibraryImageCombineService } from './library-image-combine.service'
import { LibraryFileEditService } from './library-file-edit.service'
import { LibraryDocxEditService } from './library-docx-edit.service'
import { LibraryBatchProcessService } from './library-batch-process.service'
import { requireUserId, type RequestWithUser } from '../shared/user-context'
import type { CreateLibraryDocDto, CreateLibrarySourceDto } from './library.types'
import type { DocEditOp } from '../document/ooxml-docx-edit'

interface IdsBody { ids?: string[] }

@Controller('library')
export class LibraryController {
  constructor(
    private readonly libraryService: LibraryService,
    private readonly imageCombineService: LibraryImageCombineService,
    private readonly fileEditService: LibraryFileEditService,
    private readonly docxEditService: LibraryDocxEditService,
    private readonly batchProcessService: LibraryBatchProcessService,
  ) {}

  @Get()
  @HttpCode(200)
  async list(
    @Req() req: RequestWithUser,
    @Query('subject_id') subjectId?: string,
    @Query('keyword') keyword?: string,
    /** 按年级检索（`P-005`）：本年级优先，0 命中才扩散；不传 = 不按年级过滤 */
    @Query('grade') grade?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string,
    /** D-068：不传 = 全量（旧口径）；'root' = 未归类；具体 id = 该文件夹直属资料 */
    @Query('folder_id') folderId?: string,
  ) {
    const userId = requireUserId(req)
    const data = await this.libraryService.list(userId, {
      subject_id: subjectId, keyword,
      grade: grade ? Number(grade) : undefined,
      folder_id: folderId,
      page: page ? Number(page) : 1,
      page_size: pageSize ? Number(pageSize) : 20,
    })
    data.list = await this.libraryService.withUrls(data.list)
    return { code: 200, msg: 'success', data }
  }

  /**
   * D-286：整图登记为「母卷/来源图」（资料库条目，不算题、不进最近题目/复习本/汇总）。
   * 用于自动分题已上传的来源图（`uploadFile` 不带 purpose）登记母卷并由拆题引用。
   */
  @Post('source')
  @HttpCode(200)
  async createSource(@Req() req: RequestWithUser, @Body() dto: CreateLibrarySourceDto) {
    const userId = requireUserId(req)
    const doc = await this.libraryService.createSource(userId, dto)
    const [withUrl] = await this.libraryService.withUrls([doc])
    return { code: 200, msg: 'success', data: withUrl }
  }

  @Post()
  @HttpCode(200)
  async create(@Req() req: RequestWithUser, @Body() dto: CreateLibraryDocDto) {
    const userId = requireUserId(req)
    const doc = await this.libraryService.create(userId, dto)
    const [withUrl] = await this.libraryService.withUrls([doc])
    return { code: 200, msg: 'success', data: withUrl }
  }

  /**
   * D-063：多张图片按给定顺序合成**一份一图一页的 PDF**，只归档成品到资料库。
   *
   * `keys` 必须是本链路 `purpose=temp` 上传返回的对象 key，**数组顺序就是 PDF 页序**；
   * 临时图不建条目、由孤儿 GC 回收，不会在资料库/收件箱多出 N 条原图。
   */
  @Post('combine-images')
  @HttpCode(200)
  async combineImages(
    @Req() req: RequestWithUser,
    @Body() body: { keys?: string[]; name?: string; folder_id?: string | null },
  ) {
    const userId = requireUserId(req)
    if (!body || !Array.isArray(body.keys)) throw new BadRequestException('keys 必须是数组')
    const data = await this.imageCombineService.combine(userId, body.keys, body.name, body.folder_id)
    return { code: 200, msg: 'success', data }
  }

  /**
   * P-042：PDF 内容编辑（追加图片页 / 删页）。source=library|document，覆盖原文件写回。
   */
  @Post('edit-pdf')
  @HttpCode(200)
  async editPdf(
    @Req() req: RequestWithUser,
    @Body() body: {
      source?: 'library' | 'document'
      doc_id?: string
      op?: string
      keys?: string[]
      page_indexes?: number[]
      preset?: string
      /** D-280：预览里手动调整过的单页（0 基页序 → 已上传成品页 key） */
      page_keys?: Array<{ index: number; key: string }>
      /** D-301：页面管理（按顺序重排/删页/插入新图；原页 0 基 page，新图 key） */
      pages?: Array<{ page?: number; key?: string }>
    },
  ) {
    const userId = requireUserId(req)
    const data = await this.fileEditService.editPdf(userId, body)
    return { code: 200, msg: 'success', data }
  }

  /**
   * D-263：多选图片合成预览（只读）：处理并渲染前 5 页，返回总页数与前 5 页缩略图 URL。
   * 不落库、不改原图、不删原图；最终替换仍走异步任务 `library-process`。
   */
  @Post('batch-preview')
  @HttpCode(200)
  async batchPreview(
    @Req() req: RequestWithUser,
    @Body() body: { doc_ids?: string[]; preset?: string },
  ) {
    const userId = requireUserId(req)
    const data = await this.batchProcessService.previewImages(userId, body?.doc_ids, body?.preset)
    return { code: 200, msg: 'success', data }
  }

  /**
   * D-262：PDF 删除页缩略图（只读）。按 source + doc_id 取原文件渲染指定页范围，
   * 返回 1 基页码 + 公网 URL；start_page 为 0 基起点，供「加载后续页面」增量拉取。
   * D-263：可选 `preset` 时对渲染页套同一批量预设再返回（编辑页「批量编辑」预览）。
   */
  @Post('pdf-page-thumbs')
  @HttpCode(200)
  async pdfPageThumbs(
    @Req() req: RequestWithUser,
    @Body() body: { source?: 'library' | 'document'; doc_id?: string; start_page?: number; max_pages?: number; preset?: string },
  ) {
    const userId = requireUserId(req)
    const data = await this.fileEditService.pdfPageThumbs(userId, body)
    return { code: 200, msg: 'success', data }
  }

  /**
   * P-042：Word(docx) 保真编辑——只读解析段落与图片结构。
   */
  @Post('docx-structure')
  @HttpCode(200)
  async docxStructure(
    @Req() req: RequestWithUser,
    @Body() body: { source?: 'library' | 'document'; doc_id?: string },
  ) {
    const userId = requireUserId(req)
    if (!body?.doc_id) throw new BadRequestException('doc_id 必填')
    const source = body.source === 'document' ? 'document' : 'library'
    const data = await this.docxEditService.structure(userId, source, body.doc_id)
    return { code: 200, msg: 'success', data }
  }

  /**
   * P-042：Word(docx) 保真改写（增删文字/图片）并覆盖原文件写回。
   */
  @Post('edit-docx')
  @HttpCode(200)
  async editDocx(
    @Req() req: RequestWithUser,
    @Body() body: { source?: 'library' | 'document'; doc_id?: string; ops?: DocEditOp[] },
  ) {
    const userId = requireUserId(req)
    const data = await this.docxEditService.edit(userId, body)
    return { code: 200, msg: 'success', data }
  }

  /**
   * P-067：Word(docx) 内嵌图片 → 题答分传的来源页（只读，不改写原文件）。
   * 静态路由必须声明在 `:id/index-text` 之前，否则会被参数路由吃掉。
   */
  @Post('docx-image-pages')
  @HttpCode(200)
  async docxImagePages(
    @Req() req: RequestWithUser,
    @Body() body: { source?: 'library' | 'document'; doc_id?: string; max_pages?: number; offset?: number },
  ) {
    const userId = requireUserId(req)
    if (!body?.doc_id) throw new BadRequestException('doc_id 必填')
    const source = body.source === 'document' ? 'document' : 'library'
    // P-068：分批续加——一次最多 9 张（防上传洪峰），整篇最多 100 张由服务端抽图上限兜住。
    const maxPages = Math.min(9, Math.max(1, Math.floor(Number(body.max_pages) || 9)))
    const offset = Math.min(100, Math.max(0, Math.floor(Number(body.offset) || 0)))
    const data = await this.docxEditService.imagePages(userId, source, body.doc_id, maxPages, offset)
    return { code: 200, msg: 'success', data }
  }

  @Post('index-text')
  @HttpCode(200)
  async indexText(
    @Req() req: RequestWithUser,
    @Body() body: { force?: boolean; limit?: number },
  ) {
    const userId = requireUserId(req)
    const data = await this.libraryService.reindexText(userId, {
      force: body?.force === true,
      limit: Math.min(200, Number(body?.limit) || 50),
    })
    return { code: 200, msg: 'success', data }
  }

  /**
   * P-065 / D-172：单条资料「现在建索引」。
   *
   * 与上面批量 `index-text` 的分工：批量是运维补历史存量（一次 50 条、只补 pending），
   * 这个是**用户在列表上按的那一下**——必须带 docId、必须 force（用户不接受「上次判过了」）。
   * 扫描件/图片不会在这里硬跑 OCR，只入夜间队列并返回窗口，让前端能说清「什么时候能好」。
   */
  @Post(':id/index-text')
  @HttpCode(200)
  async reindexOne(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
  ) {
    const userId = requireUserId(req)
    const data = await this.libraryService.reindexOne(userId, id)
    return { code: 200, msg: 'success', data }
  }

  /**
   * D-133 / P-046 Q4①：识别功能里用户校对接受后回写隐藏检索层。
   * 只写用户自己的 library_docs；传的是**用户校对后的文本**，不是机器 OCR。
   */
  @Post(':id/ocr-reviewed')
  @HttpCode(200)
  async markOcrReviewed(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Body() body: { text?: string },
  ) {
    const userId = requireUserId(req)
    await this.libraryService.markOcrReviewed(userId, id, body?.text ?? '')
    return { code: 200, msg: 'success', data: { id } }
  }

  @Patch(':id')
  @HttpCode(200)
  async update(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Body() body: { name?: string; subject_id?: string | null; grade?: number | null; folder_id?: string | null },
  ) {
    const userId = requireUserId(req)
    const data = await this.libraryService.update(userId, id, {
      name: body?.name,
      subject_id: body?.subject_id,
      grade: body?.grade,
      folder_id: body?.folder_id,
    })
    return { code: 200, msg: 'success', data }
  }

  @Post('batch-delete')
  @HttpCode(200)
  async batchDelete(@Req() req: RequestWithUser, @Body() body: IdsBody) {
    const userId = requireUserId(req)
    if (!body || !Array.isArray(body.ids)) throw new BadRequestException('ids 必须是数组')
    const data = await this.libraryService.removeMany(userId, body.ids)
    return { code: 200, msg: 'success', data }
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@Req() req: RequestWithUser, @Param('id') id: string) {
    const userId = requireUserId(req)
    const data = await this.libraryService.remove(userId, id)
    return { code: 200, msg: 'success', data }
  }
}
