import { Module } from '@nestjs/common'
import { DocumentController } from './document.controller'
import { DocumentService } from './document.service'
import { StorageModule } from '../storage/storage.module'
import { DocumentsModule } from '../documents/documents.module'
import { PdfModule } from '../pdf/pdf.module'

/**
 * 职责正名：export-composer（导出合成器）。
 * 负责「把条目/资料合成产出 PDF/DOCX」的生成动作与版式；产物记录由 DocumentsModule（export-archive）落库。
 * 🔴 目录名、class 名、@Controller('document') 路由均为历史契约且被 method-gates H3 / 前端依赖，故只在此正名、不重命名（D-108）。
 */
@Module({
  imports: [StorageModule, DocumentsModule, PdfModule],
  controllers: [DocumentController],
  providers: [DocumentService],
})
export class DocumentModule {}
