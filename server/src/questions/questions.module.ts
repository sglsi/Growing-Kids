import { Module } from '@nestjs/common'
import { QuestionsController } from './questions.controller'
import { QuestionsService } from './questions.service'
import { SecurityModule } from '../security/security.module'

/**
 * ⚠️ DEPRECATED（D-108 / 方案 A3，2026-11-20 只读核查后保留）。
 * v3 遗留题目模块，前端已零调用、新数据在 timeline_items。生产 public.questions 尚有 45 行 / 15 用户（2026-10-28~30 停止写入），
 * 为避免不可逆数据丢失**保留模块与数据**，仅标注废弃。🔴 禁止删除表/模块；新功能一律走 timeline。
 */
@Module({
  imports: [SecurityModule],
  controllers: [QuestionsController],
  providers: [QuestionsService],
  exports: [QuestionsService],
})
export class QuestionsModule {}
