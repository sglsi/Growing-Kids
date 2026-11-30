import Taro from '@tarojs/taro'
import {
  IMAGE_JOBS_FLAG_KEY,
  IMAGE_JOBS_DEFAULT,
  resolveImageJobsFlag,
} from '@/lib/image-jobs-policy'

/**
 * P-076 / D-199 灰度开关 `imageJobs` 的读写胶水。
 *
 * 分层口径与 `src/lib/editor-export-flag.ts` 一致：纯判据放零依赖文件供 verify
 * 真跑，真正碰 Taro storage 的只有本文件。
 *
 * 【默认 on】发版即生效；关闭即回同步 `processImage()`（含 P-075 的 55s 止血）。
 *
 * 【怎么关（免发版回滚）】
 *   微信开发者工具 → Storage 面板 → 把 `gk_flag_image_jobs` 设为布尔 `false`；
 *   或调用 {@link setImageJobs}(false)。仅本机生效、不上传、不跨设备、不进数据库。
 *   关闭后：x2 高清扩展与自动调正立刻回到「一次长请求」，行为等价于 D-199 之前。
 *
 * ⚠️ 只管「等待方式」（jobs 轮询 vs 同步请求）。⛔ 不影响 S3 四档、裁剪、旋转、
 *    去手写；⛔ 也不影响后端处理逻辑与 `verify_ocr` 守门。
 */

/** 读取开关；storage 异常（配额/隐私限制）按默认值处理，不阻断编辑器 */
export function readImageJobs(): boolean {
  try {
    return resolveImageJobsFlag(Taro.getStorageSync(IMAGE_JOBS_FLAG_KEY), IMAGE_JOBS_DEFAULT)
  } catch (e) {
    console.warn('[editor] 读取异步等待开关失败，按默认开启', e)
    return IMAGE_JOBS_DEFAULT
  }
}

/** 仅供调试/灰度设置（best-effort：写失败不影响本次编辑，只是不持久） */
export function setImageJobs(enabled: boolean): void {
  try {
    Taro.setStorageSync(IMAGE_JOBS_FLAG_KEY, !!enabled)
  } catch (e) {
    console.warn('[editor] 保存异步等待开关失败（不影响本次使用）', e)
  }
}
