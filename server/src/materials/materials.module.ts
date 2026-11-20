import { Module } from '@nestjs/common'
import { MaterialsController } from './materials.controller'
import { MaterialsService } from './materials.service'

/**
 * ⚠️ DEPRECATED（D-108 / 方案 A3，2026-11-20 只读核查后保留）。
 * v3 遗留素材模块，前端已零调用；生产 public.materials 为 0 行，新数据在 library_docs / timeline_items。
 * 保留模块以避免路由契约与历史数据风险，仅标注废弃。🔴 禁止在此模块新增功能。
 */
@Module({
  controllers: [MaterialsController],
  providers: [MaterialsService],
  exports: [MaterialsService],
})
export class MaterialsModule {}
