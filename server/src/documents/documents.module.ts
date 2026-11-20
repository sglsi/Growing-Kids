import { Module } from '@nestjs/common'
import { DocumentsController } from './documents.controller'
import { DocumentsService } from './documents.service'
import { StorageModule } from '../storage/storage.module'

/**
 * 职责正名：export-archive（导出归档）。
 * 负责合成产物（PDF/DOCX）的 documents 表 CRUD 与 blob 引用；合成动作在 DocumentModule（export-composer）。
 * 🔴 目录名、class 名、@Controller('documents') 路由均为历史契约且被前端依赖，故只在此正名、不重命名（D-108）。
 */
@Module({
  imports: [StorageModule],
  controllers: [DocumentsController],
  providers: [DocumentsService],
  exports: [DocumentsService],
})
export class DocumentsModule {}
