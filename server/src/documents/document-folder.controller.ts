import {
  Controller, Get, Post, Patch, Delete, Body, Param, Req, HttpCode, BadRequestException,
} from '@nestjs/common'
import { DocumentFolderService } from './document-folder.service'
import { requireUserId, type RequestWithUser } from '../shared/user-context'
import type { DocumentFolder } from './document-folder.types'

/**
 * P-036 D2：导出成品文件夹 CRUD。
 *
 * 🔴 独立挂在 `/api/document-folders` 前缀，与 `/api/documents/:id` 分开，
 *    避免单段 :id 吃掉 'folders'；与 `/api/library/folders`（原料文件夹）也完全独立。
 * 🔴 不进 PUBLIC_ROUTES：全部要求登录态，requireUserId() fail-closed。
 */
@Controller('document-folders')
export class DocumentFolderController {
  constructor(private readonly folders: DocumentFolderService) {}

  @Get()
  @HttpCode(200)
  async list(@Req() req: RequestWithUser) {
    const userId = requireUserId(req)
    return { code: 200, msg: 'success', data: await this.folders.list(userId) }
  }

  @Post()
  @HttpCode(200)
  async create(@Req() req: RequestWithUser, @Body() body: { name?: string; parent_id?: string | null }) {
    const userId = requireUserId(req)
    if (!body || typeof body.name !== 'string') throw new BadRequestException('缺少文件夹名称')
    return { code: 200, msg: 'success', data: await this.folders.create(userId, body.name, body.parent_id) }
  }

  @Patch(':id')
  @HttpCode(200)
  async update(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Body() body: { name?: string; parent_id?: string | null },
  ) {
    const userId = requireUserId(req)
    if (!body) throw new BadRequestException('缺少参数')
    if (body.name === undefined && body.parent_id === undefined) {
      throw new BadRequestException('没有需要更新的字段')
    }
    let data: DocumentFolder | null = null
    if (body.name !== undefined) data = await this.folders.rename(userId, id, body.name)
    if (body.parent_id !== undefined) data = await this.folders.move(userId, id, body.parent_id)
    return { code: 200, msg: 'success', data }
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@Req() req: RequestWithUser, @Param('id') id: string) {
    const userId = requireUserId(req)
    return { code: 200, msg: 'success', data: await this.folders.remove(userId, id) }
  }

  /** 把成品移入/移出文件夹 */
  @Patch('docs/:docId')
  @HttpCode(200)
  async moveDoc(
    @Req() req: RequestWithUser,
    @Param('docId') docId: string,
    @Body() body: { folder_id?: string | null },
  ) {
    const userId = requireUserId(req)
    if (!body) throw new BadRequestException('缺少参数')
    return { code: 200, msg: 'success', data: await this.folders.moveDoc(userId, docId, body.folder_id) }
  }
}
