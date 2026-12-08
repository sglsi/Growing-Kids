// ============================================================
// 图片尺寸测量 —— 唯一实现（D-229）
//
// ## 为什么需要这个模块（2026-12-07 取证 · 2026-12-08 范围修正）
//
// 🔴 **范围必须说准（D-229 §七）**：`getImageInfo` 读不出 WebP 是**电脑端微信开发者工具**
// （PC 内核，`platform: devtools`）的行为 —— 两者媒体实现并不等价。
// 思傅 2026-12-08 实测：「这个现象**不是安卓和 iOS 手机端出现的**，是我在电脑端微信开发者工具
// 中使用时出现的」⇒ **真机的 `getImageInfo` 能读 WebP，真机一直是好的**。
//
// 但这条缺陷在工具里是**真故障**（验收全在工具里做，看不到就等于没验），
// 且「拿单一 API 判格式」本身不可靠：同一张合法 WebP（RIFF/WEBP，245KB，922×1280）
// 在工具逻辑层为 `getImageInfo:fail invalid`，同尺寸 PNG 正常；
// 而本项目的**库内图、后端成品、display/thumb 派生物全是 WebP**。
//
// 后果（思傅 2026-12-07 报障的三条现象全由这一条引起）：
//   ① 点「确定」后后端已 200 返回成品（生产日志有 `智能高清(SR) 完成`），
//      前端却拿 `getImageInfo` 校验成品 → 判「不是有效图片」→ 保留原图；
//   ② 保存因此只能存回原图；
//   ③ 再次编辑这张库内 WebP 时 `openImage` 同样在 `getImageInfo` 处失败
//      → `previewError` → 「图片加载失败，请退出重试」。
//
// ## 回退为什么是离屏画布
//
// Canvas2D 的 `canvas.createImage()` 与本地预览用的是**同一个解码器**，
// 实测（工具逻辑层）能正确解出 WebP（922×1280，与后端 debug 完全一致）；
// `image` 组件也一直能正常显示 WebP（题库/资料图都是 WebP）。
// 所以「getImageInfo 优先、离屏画布兜底」是唯一不需要改后端存储格式的解法。
//
// ⛔ 不要再写第二个实现：编辑器 / 入口归一 / 上传压缩 / 识别页全部走这里。
// ⛔ 不要改成「按扩展名猜」：iOS 的 chooseMedia 临时路径经常没有扩展名。
// ============================================================

import Taro from '@tarojs/taro'
import { Network } from '@/network'

export interface ImageSize {
  width: number
  height: number
}

/**
 * 离屏画布兜底的最长等待。
 *
 * 非图片（PDF/docx/视频）走 `createImage` 会**立即** onerror，不会等满；
 * 这里只是防止某个基础库在异常输入上既不 onload 也不 onerror，把上传链路挂住。
 */
const CANVAS_MEASURE_TIMEOUT_MS = 2500

let cachedCanvas: any = null
let canvasUnavailable = false

/** 复用同一个离屏画布（每次新建在低端机上是可见的耗时） */
function offscreen2d(): any {
  if (cachedCanvas || canvasUnavailable) return cachedCanvas
  const api = (Taro as any).createOffscreenCanvas
  if (typeof api !== 'function') {
    canvasUnavailable = true
    return null
  }
  try {
    cachedCanvas = api({ type: '2d', width: 1, height: 1 })
  } catch {
    canvasUnavailable = true
    cachedCanvas = null
  }
  return cachedCanvas
}

/**
 * 远程地址先落到本地再解码。
 *
 * 为什么需要：`createImage()` 解远程地址依赖 downloadFile 白名单与网络，
 * 真机上这一跳的失败方式（跨域/鉴权/超时）与我们真正想诊断的「格式」混在一起。
 * 先 downloadFile 再解本地文件，只保留「能不能解码」这一个变量。
 * 下载失败仍原样交给 `createImage` 试一次（个别基础库能吃网络图）。
 */
async function toLocalForCanvas(src: string): Promise<string> {
  if (!/^https?:\/\//i.test(src)) return src
  try {
    const dl: any = await (Network.downloadFile as any)({ url: src, timeout: 8000 })
    const local = dl?.tempFilePath || ''
    return local || src
  } catch {
    return src
  }
}

/** 用 Canvas2D 的 Image 解码取宽高（WebP 走这条） */
async function measureByCanvas(src: string): Promise<ImageSize | null> {
  const canvas = offscreen2d()
  if (!canvas || typeof canvas.createImage !== 'function') return null
  let img: any
  try {
    img = canvas.createImage()
  } catch {
    return null
  }
  const decodable = await toLocalForCanvas(src)
  const ok = await new Promise<boolean>((resolve) => {
    let done = false
    const fin = (v: boolean) => {
      if (done) return
      done = true
      resolve(v)
    }
    img.onload = () => fin(true)
    img.onerror = () => fin(false)
    setTimeout(() => fin(false), CANVAS_MEASURE_TIMEOUT_MS)
    try {
      img.src = decodable
    } catch {
      fin(false)
    }
  })
  if (!ok) return null
  const width = Number(img.width) || 0
  const height = Number(img.height) || 0
  return width > 0 && height > 0 ? { width, height } : null
}

/**
 * 读取图片尺寸；读不出返回 `null`（不抛错）。
 *
 * 供「先问一句这是不是图片」的调用点使用（入口归一、上传压缩）：
 * PDF / 文档 / 视频一律返回 `null`，调用方按原来的「非图片」分支处理。
 */
export async function tryMeasureImageSize(src: string): Promise<ImageSize | null> {
  if (!src) return null
  try {
    const info = await Taro.getImageInfo({ src })
    const width = Number(info?.width) || 0
    const height = Number(info?.height) || 0
    if (width > 0 && height > 0) return { width, height }
  } catch {
    /* 落到离屏画布：这条就是 WebP 的必经之路 */
  }
  return measureByCanvas(src)
}

/**
 * 读取图片尺寸；读不出直接抛错。
 *
 * 供「必须拿到尺寸才能继续」的调用点使用（编辑器开图、AI 结果落地、裁切）。
 * ⛔ 别在这里 `catch { return null }` —— 调用方会把「读不出」当成图片损坏，
 *    那正是 D-229 要终止的误判链。
 */
export async function measureImageSize(src: string): Promise<ImageSize> {
  const size = await tryMeasureImageSize(src)
  if (!size) throw new Error('图片读取失败')
  return size
}
