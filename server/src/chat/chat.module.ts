import { Module } from '@nestjs/common'
import { ChatController } from './chat.controller'
import { ChatService } from './chat.service'
import { SecurityModule } from '../security/security.module'

/**
 * ⚠️ DEPRECATED（D-108 / 方案 A4，2026-11-20 只读核查后保留）。
 * 智能客服模块，前端页面已删、零调用；生产 public.chat_messages 47 行 / 20 用户（2026-10-19~29 停止）、
 * knowledge_articles 1 行 —— 有历史数据，且本模块是 requireAiEnabled（D-057 fail-closed 闸门）的守护对象之一。
 * 🔴 **禁止下线**：保留模块/表/闸门，仅标注废弃；个人主体 AI 助手对用户不可用（AI_PUBLIC_ENTRY=false）不变。
 */
@Module({
  imports: [SecurityModule],
  controllers: [ChatController],
  providers: [ChatService],
  exports: [ChatService],
})
export class ChatModule {}
