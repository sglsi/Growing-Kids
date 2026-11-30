import Taro from '@tarojs/taro'
import {
  EDITOR_BACKEND_EXPORT_KEY,
  EDITOR_BACKEND_EXPORT_DEFAULT,
  resolveBackendExportFlag,
} from '@/lib/highres-export'

/**
 * P-073 §五/§七 灰度开关 `editorBackendExport` 的读写胶水。
 *
 * 为什么要单独一层：纯判据 `resolveBackendExportFlag` 放在零依赖的
 * `highres-export.ts` 里供 verify 真跑；真正碰 Taro storage 的只有本文件。
 * 分层口径与 `src/lib/filter-memory.ts` + `src/utils/filter-memory.ts` 一致。
 *
 * 【默认 on】提案 §五/§七 明确写「默认 on」，关闭才回到现状；不要改成默认关，
 *   否则 S2/S3 等于没发货。读取异常/脏值一律回落默认值，不阻断编辑器。
 *
 * 【怎么关（免发版回滚）】
 *   微信开发者工具 → Storage 面板 → 把 `gk_flag_editor_backend_export` 设为布尔 `false`；
 *   或调用 {@link setEditorBackendExport}(false)。仅本机生效、不上传、不跨设备、不进数据库，
 *   属于设备级调试开关，不是用户可配置项（面客不加开关 UI）。
 *   关闭后：旋转/裁剪回本地 Canvas、基础模式确认仍是本地预览即成品；因为本地加工
 *   会把 `currentRef.key` 置空，保存/确认自然走重新上传 ⇒ 行为完全等价于 S2/S3 之前。
 *
 * ⚠️ 只管「本提案新引入的后端导出链路」（S2 旋转/裁剪 + S3 基础模式确认）。
 *    已发货的 S1a/S1b「复用 key 归档/回传」不受它控制——那条链路有独立的
 *    `fresh` 幂等守卫且经生产真 API 实测，绑进来会让「关开关」语义混杂。
 */

/** 读取开关；storage 异常（配额/隐私限制）按默认值处理，不阻断页面 */
export function readEditorBackendExport(): boolean {
  try {
    return resolveBackendExportFlag(
      Taro.getStorageSync(EDITOR_BACKEND_EXPORT_KEY),
      EDITOR_BACKEND_EXPORT_DEFAULT,
    )
  } catch (e) {
    console.warn('[editor] 读取后端导出开关失败，按默认开启', e)
    return EDITOR_BACKEND_EXPORT_DEFAULT
  }
}

/** 仅供调试/灰度设置（best-effort：写失败不影响本次编辑，只是不持久） */
export function setEditorBackendExport(enabled: boolean): void {
  try {
    Taro.setStorageSync(EDITOR_BACKEND_EXPORT_KEY, !!enabled)
  } catch (e) {
    console.warn('[editor] 保存后端导出开关失败（不影响本次使用）', e)
  }
}
