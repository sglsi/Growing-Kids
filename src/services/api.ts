// ============================================================
// v4 API 层
// 依据：server-v4/src/auth/auth.controller.ts
//
// 关键点（务必遵守微信规范）：
//  - 前端只用 wx.login() 拿 code，绝不直接调 api.weixin.qq.com（该域名不可加入
//    request 合法域名，且 AppSecret 必须仅存服务端）
//  - code 一次性、5 分钟有效，拿到后立刻 POST 给 /api/auth/login
//  - 登录成功后后端返回正式用户 user.id，覆盖本地 X-User-Id（原匿名 id 失效之
//    前已在后端完成数据迁移）
// ============================================================

import Taro from '@tarojs/taro'
import { Network } from '@/network'
import { isRemoteImageUrl } from '@/utils/url'
import { buildHeaders, captureUserId } from '@/services/net'
import { ensureAuthToken } from '@/services/auth-bootstrap'
import { invalidateDomain } from '@/services/cache'
import { runJob } from '@/services/jobs'
// 🔴 D-229：`getImageInfo` 读不出 webp ⇒ 上传压缩判断改用能解码 webp 的测量模块
import { tryMeasureImageSize } from '@/lib/image-measure'
// D-278：整卷识别结果补来源图 key（纯函数，Node 门禁可单编直跑）
import { attachSourceImageKeys } from '@/lib/recognize-image-keys'
import { collapseAutoSplitItems } from '@/lib/question-box-groups'
import type {
  ApiEnvelope, Paged, TimelineItem, Subject, LibraryDoc, DocItem, Overview, GradeScope,
  SimilarItem, ReviewPlan, ReviewSummary, AnswerAttachment, AnswerSource, ErrorAnalysis, DocumentFolder,
} from '@/types'
// P-028 / D-045：知识点讲解标签只读字典（Q1② 独立端点，主 result 零改动）
import type { CurriculumTopicsPayload, CurriculumTopicRow } from '@/lib/curriculum-tags'
// P-075 / D-198：微信 60s 硬顶下的显式超时 + OCR 守门快速通道硬闸（零依赖纯函数）
import {
  IMAGE_TIMEOUT_MESSAGE,
  resolveImageRequestTimeout,
  resolveVerifyOcrFlag,
} from '@/lib/image-request-policy'

export type {
  TimelineItem, Subject, LibraryDoc, DocItem, DocumentFolder, Overview, Paged, ReviewSummary, ReviewPlan, GradeScope,
}
export type { CurriculumTopicsPayload, CurriculumTopicRow }
export { getUserId } from '@/services/net'

/** 构造带身份头的请求头（首次为匿名，后端回传 X-User-Id 后续用） */
function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return buildHeaders(extra)
}

type ReqResult = Taro.request.SuccessCallbackResult<any>

// 统一解包：res.data 是 HTTP body，业务数据在 data 字段
/** 带业务码/HTTP 状态的错误：供上层按 code 做差异化提示（如 SR 限流降级）。 */
export class ApiError extends Error {
  code?: string
  status: number
  data?: Record<string, unknown>
  constructor(msg: string, status: number, code?: string, data?: Record<string, unknown>) {
    super(msg)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.data = data
  }
}

async function unwrap<T>(p: Promise<ReqResult>): Promise<T> {
  const res = await p
  captureUserId(res)
  console.log('[API Response]', res.statusCode, res.data)
  const body = res.data as ApiEnvelope<T>
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new ApiError(body?.msg || `请求失败(${res.statusCode})`, res.statusCode, (body as any)?.code, (body as any)?.data)
  }
  if (body?.code !== undefined && body.code !== 200) {
    throw new Error(body.msg || '请求失败')
  }
  return body.data
}

/**
 * 写操作收口：请求**成功**后才按域失效本地缓存（SWR 方案的一环）。
 *
 * 用法：return invalidateAfter(unwrap<T>(Network.request({...})), 'tl')
 *   - 'tl'   timeline 域（列表/详情/概览）——题目任何写操作
 *   - 'subj' 学科域；'lib' 资料库域；'doc' 文档域
 *   - 多域可传多个：invalidateAfter(p, 'subj', 'tl')
 *
 * 失败不清：请求 reject 时缓存原样保留（仍反映服务端现状，页面回退显示缓存）。
 * 对应思傅 2026-10-21「没触发数据库操作时只读缓存；触发了就让缓存失效」。
 */
function invalidateAfter<T>(p: Promise<T>, ...domains: string[]): Promise<T> {
  if (!domains.length) return p
  return p.then(
    (v) => {
      for (const d of domains) invalidateDomain(d)
      return v
    },
    (e) => {
      throw e
    },
  )
}

// 校验并解包识别类接口响应（不允许静默失败）
async function unwrapResponse<T>(p: Promise<ReqResult>): Promise<T> {
  const res = await p
  captureUserId(res)
  console.log('[API Response]', res.statusCode, res.data)
  const body = res.data as ApiEnvelope<T>
  if (res.statusCode < 200 || res.statusCode >= 300) {
    if (res.statusCode === 413) throw new ApiError('图片过大（超过限制），请裁剪或压缩后再识别', 413, (body as any)?.code, (body as any)?.data)
    throw new ApiError(body?.msg || `识别服务异常(${res.statusCode})`, res.statusCode, (body as any)?.code, (body as any)?.data)
  }
  if (body?.code !== undefined && body.code !== 200) {
    throw new Error(body.msg || '识别失败，请重试')
  }
  return body.data as T
}

/**
 * 给一个 Promise 加超时：超时则 reject（附带友好文案），避免智能处理/网络请求无限转圈。
 *
 * ⚠️ P-075 / D-198：**这是纯 JS `setTimeout`，管不了底层 socket**。
 * 调用方必须同时给 `Taro.request` 传同一个 `timeout`，否则微信 `wx.request`
 * 会在 60s 先掐断，而这里还假装能等更久（历史上就是 180s 假保险丝）。
 * `processImage()` 已把两者统一为 `resolveImageRequestTimeout()` 的同一个值。
 */
function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(msg)), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })
}

// ============================================================
// 文件上传
//   purpose='save'  → 让后端把图片/文档归档进「最近题目 / 资料库」
//   purpose='temp' 或省略 → 仅返回可访问 URL，不落库（用于 AI 处理前的中间上传）
//   purpose='memory' → 归档进「成长记忆」（2026-10-01 远端新增）
// ============================================================
export interface UploadOpts {
  /**
   * 上传用途（后端 upload.controller 的 purpose 语义表）：
   *  - 'save'   ：归档——图片建一条 timeline(kind=image)、文档建一条 library 条目
   *  - 'temp'   ：临时——ref_count=0，24h 后由孤儿 GC 回收（用完即弃的中间态）
   *  - 'memory' ：持久化但不建条目（成长记忆，key 由 memory_media 关联）
   *  - 'attach' ：持久化但**不建条目**——作为附件被别处引用（例：错题提取的裁剪图，
   *               key 由题目的 content.question_images 引用）
   * ⚠️ 附件类（attach）写错成 save 会在上传时就多出一条「最近题目」，
   *    与随后保存的题目重复 ⇒ 首页同一题显示两行（2026-10-21 复测分家真因）。
   */
  purpose?: 'save' | 'temp' | 'memory' | 'attach'
  /**
   * 归档目标（思傅 2026-10-24：资料库导入图片；D-286 新增 'source' 母卷）：
   *  - 不传    ：默认分流——图片进 timeline 收件箱、文档进 library
   *  - 'library'：图片也归档到资料库（library 条目而非 timeline 条目）
   *  - 'source' ：整图存为「母卷/来源图」（资料库条目 source=paper_source/tag=母卷），
   *               ⛔ 不建 timeline 条目（不算题、不进最近题目/复习本/汇总）
   */
  archiveTo?: 'library' | 'source'
  /**
   * 原始文件名（思傅 2026-10-23 修「资料库文档中文名不显示」）：
   * 微信 uploadFile 的 multipart filename 取的是**临时文件路径名**（tmp_xxx.pdf），
   * 后端拿不到用户选文件的真实名字 ⇒ 资料库里显示一串随机名。
   * 这里把真实文件名走 formData.original_name 上传（表单字段值是 UTF-8 安全的，
   * 不像 Content-Disposition 的 filename 头会被按 latin1 读成乱码），
   * 后端优先读它来命名 library 条目 / timeline 标题。
   */
  fileName?: string
  /** D-068：归档到指定资料库文件夹（仅 purpose='save' 时有效）；不传 = 根目录 */
  folderId?: string
}

// ============================================================
// 上传前客户端粗压（复习本与项目设计.md §11.3 策略 1）
//
// 作用：省**上传流量**与时间。服务端仍会用 sharp 精压一遍（权威压缩点），
// 所以这里即使失败/被跳过，最终存储体积依然受控 —— 是「优化」不是「依赖」。
// 参数与 image-editor.tsx 的 PRINT_MAX_SIDE/COMPRESS_QUALITY 保持一致。
//
// 🔴 P0-1（2026-11-30）：1600 → **2400**。旧值把「打印/二次裁剪」这条轨的上限
//   钉在 1600，而 A4 整页 216dpi 需要长边 ≈2525，1600 只有 ~136dpi，打印发虚。
//   2400 是折中：够 300dpi 的 A5 / 216dpi 的 A4 局部，又不至于单张常超 2MB 触发二次降质。
//   仅放宽「尺寸上限」不影响识别轨：识别轨的源已由入口归一（P-079 / D-202：
//   `src/lib/image-entry.ts#ENTRY_MAX_SIDE = 1600`，取原图后一次性压到 1600，
//   与服务端 display 档 `displayMaxEdge=1600` 对齐），这里 2400 对它不构成任何缩放
//   （`compressForUpload` 只缩不放）。
// ============================================================
const UPLOAD_MAX_SIDE = 2400
const UPLOAD_COMPRESS_QUALITY = 80
/**
 * 超过它就一定要压，即使长边没超 2400（大图省流量，也躲 60s 硬超时）。
 * ⚠️ 注意这里的压缩是 `ratio = min(1, 2400/longSide)`：长边本来 ≤2400 时
 *    只降 quality、**不缩尺寸**，所以放宽上限不会让「本来就够小的大文件」被砍短边。
 */
const UPLOAD_SOFT_BYTES = 2 * 1024 * 1024
/**
 * 服务端 `/api/upload` 的 multer 硬上限是 **20MB**（upload.controller.ts 的
 * `limits.fileSize`），超了直接 413 File too large，请求体根本进不了业务层。
 * 这里留 1MB 余量给 multipart 头/表单字段，本地先拦一道并给中文原因，
 * 免得用户只看到一句英文 "File too large"（2026-11-23 iOS 真机实测）。
 */
const UPLOAD_HARD_LIMIT = 19 * 1024 * 1024

/**
 * 读本地文件字节数。取不到返回 0（＝未知，调用方按「不拦」处理）。
 * 走原生 `wx.getFileSystemManager`：Taro 4.x 没给 getFileInfo 的运行时实现，
 * 直接用 Taro.getFileSystemManager() 在真机上会拿到 undefined。
 */
function fileSizeOf(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    try {
      const g = globalThis as unknown as {
        wx?: {
          getFileSystemManager?: () => {
            getFileInfo?: (opt: {
              filePath: string
              success?: (r: { size?: number }) => void
              fail?: () => void
            }) => void
          }
        }
      }
      const fs = g.wx?.getFileSystemManager?.()
      if (fs?.getFileInfo) {
        fs.getFileInfo({
          filePath,
          success: (r) => resolve(Number(r?.size) || 0),
          fail: () => resolve(0),
        })
        return
      }
    } catch {
      /* 回落为未知 */
    }
    resolve(0)
  })
}

/**
 * 把本地图片压到长边 ≤2400 / q80；非图片、已足够小、或压缩失败时原样返回。
 *
 * 🔴 2026-11-23 修复（iOS 记忆页图片上传 413）：
 * 旧实现**只按扩展名**判断「是不是图片」（`/\.(jpe?g|png|...)$/`）。iOS 的
 * `chooseMedia` 临时路径经常没有扩展名（`wxfile://tmp_xxx`、`http://tmp/xxx`），
 * 于是整段压缩被跳过 ⇒ iPhone 原图（HEIC/48MP JPEG）二三十 MB 直接上传 ⇒
 * 服务端 multer 20MB 上限返回 **413 File too large**，八连拍里只有小的那几张成功。
 * 现在改成**先问 `getImageInfo` 能否读出尺寸**：能读就是图片，必须过压缩；
 * 读不出（PDF/docx/视频）才原样交给后端按魔数判定。体积超 2MB 也强制压。
 */
async function compressForUpload(filePath: string): Promise<string> {
  if (!filePath || isRemoteImageUrl(filePath)) return filePath
  const size = await fileSizeOf(filePath)
  // 🔴 D-229：`getImageInfo` 读不出 webp ⇒ 旧实现会把 webp 当「不是图片」跳过压缩，
  // 直接把大体积 webp 传上去（413 风险）。统一走能解码 webp 的测量模块。
  const info = await tryMeasureImageSize(filePath)
  const w = Number(info?.width) || 0
  const h = Number(info?.height) || 0
  if (!w || !h) return filePath

  const longSide = Math.max(w, h)
  const needBySide = longSide > UPLOAD_MAX_SIDE
  const needBySize = size > UPLOAD_SOFT_BYTES
  if (!needBySide && !needBySize) return filePath

  const ratio = Math.min(1, UPLOAD_MAX_SIDE / longSide)
  const compressedWidth = Math.max(1, Math.round(w * ratio))
  const compressedHeight = Math.max(1, Math.round(h * ratio))
  // 两轮：常规 q80；压完仍偏大就再降到 q60（有的机型忽略 quality，第二轮纯粹兜底）
  for (const quality of [UPLOAD_COMPRESS_QUALITY, 60]) {
    try {
      const res = await Taro.compressImage({
        src: filePath,
        quality,
        compressedWidth,
        compressedHeight,
      })
      const out = res.tempFilePath || ''
      if (!out || out === filePath) continue
      const outSize = await fileSizeOf(out)
      // 压完还超过软阈值 4 倍（≈8MB）且不是最后一轮 ⇒ 换更低质量再试
      if (outSize > UPLOAD_SOFT_BYTES * 4 && quality !== 60) continue
      return out
    } catch {
      /* 换下一轮；都失败就回退原图 */
    }
  }
  // 任何异常都回退原路径：压缩是优化，不能因为它让上传彻底不可用
  return filePath
}

/** `/api/upload` 成功体（提到外面是为了让 413/配额的错误分支也能共用同一类型） */
export interface UploadFileResult {
  key: string
  url: string
  thumb_key?: string
  thumb_url?: string
  type: 'image' | 'document'
  timeline_id?: string
  library_id?: string
  deduped?: boolean
  /** #121 业务条目层去重：命中已有条目，本次未新建（不要当成"新增成功"来提示） */
  duplicated?: boolean
  /** D-156 起项目无回收站：删除即物理删除，本字段恒为 false（仅为老服务端兼容保留） */
  restored?: boolean
}

export async function uploadFile(
  filePath: string,
  opts: UploadOpts = {},
): Promise<UploadFileResult> {
  // 上传前先在本机粗压（省流量）；服务端还会再精压一次
  const srcPath = await compressForUpload(filePath)
  // D-139：本地先量体积。服务端 multer 是 20MB 硬上限，超了直接 413，
  // 用户只会看到英文 "File too large"；这里提前拦住并说清原因与办法。
  const finalSize = await fileSizeOf(srcPath)
  if (finalSize > UPLOAD_HARD_LIMIT) {
    const mb = (finalSize / 1024 / 1024).toFixed(1)
    throw new Error(`文件太大（${mb}MB，上限 20MB），请裁剪或重新选择`)
  }
  // purpose / archive_to 同时放进 query（url）与 multipart 表单字段（formData），双保险：
  // 部分容器/中间层会丢弃 query，部分会丢弃表单字段，两端都读即可确保后端拿到。
  const qs: string[] = []
  if (opts.purpose) qs.push(`purpose=${opts.purpose}`)
  if (opts.archiveTo) qs.push(`archive_to=${opts.archiveTo}`)
  if (opts.folderId) qs.push(`folder_id=${encodeURIComponent(opts.folderId)}`)
  const url = `/api/upload${qs.length ? `?${qs.join('&')}` : ''}`
  const formData: Record<string, string> = {}
  if (opts.purpose) formData.purpose = opts.purpose
  if (opts.archiveTo) formData.archive_to = opts.archiveTo
  // D-068：与 purpose 同样双写 query + formData，防中间层丢参数
  if (opts.folderId) formData.folder_id = opts.folderId
  // 原始文件名随表单上传（UTF-8 安全；见 UploadOpts.fileName 注释）
  if (opts.fileName) formData.original_name = encodeURIComponent(opts.fileName)
  // D-135：项目允许「未登录可用」，但业务请求实际靠匿名令牌鉴权。
  // 冷启动后第一个动作就是上传（题答分传/导入文档）时，本地可能还没有令牌；
  // 先换好再发，避免几 MB 的文件白传一次再吃 401 重来（微信上传硬超时 60s）。
  await ensureAuthToken()
  const res = await Network.uploadFile({
    url,
    filePath: srcPath,
    name: 'file',
    header: authHeaders(),
    formData,
    // ⚠️ 微信 request / uploadFile 的 **默认与最大超时都是 60s**（官方服务市场文档），
    //    写 60000 是「真实生效的最大值」；写更大的值不会有任何效果。
    //    背景：后端冷启动 ~17s + 跨境延迟 + 慢网上传几 MB 卷子照片，逼近 60s
    //    天花板时前端必然被掐断，表现为「图片上传失败」。
    //    这条路**没有前端解法**（超时不可调、上传不可异步化），只能减少上传体积：
    //    选图时已走压缩（image-editor.tsx 的 compressImage），这里是最后一道兜底。
    //    ⚠️ 上传失败时提示「请换一张小一些的图」，不要提示「网络不好」——
    //       那是把硬限制说成偶发故障，用户会一直重试。
    timeout: 60000,
  })
  captureUserId(res)
  console.log('[Upload Response]', res.statusCode, res.data)
  // 413/502 之类可能返回纯文本或 HTML，JSON.parse 会抛 SyntaxError 把真实原因盖掉
  let body: ApiEnvelope<UploadFileResult> | undefined
  try {
    body = typeof res.data === 'string' ? JSON.parse(res.data) : (res.data as typeof body)
  } catch {
    body = undefined
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    // 配额超限（413）会带业务 code；multipart 体积超限（20MB）只有英文 "File too large"。
    // D-139：后者原来原样透给用户，看起来像「功能坏了」，现在给可操作的中文。
    const raw = (body ?? {}) as { code?: unknown; msg?: unknown; data?: unknown }
    const quotaCode =
      raw.code === 'QUOTA_BYTES' || raw.code === 'QUOTA_COUNT' ? String(raw.code) : ''
    const msgText = typeof raw.msg === 'string' ? raw.msg : ''
    const tooLarge = res.statusCode === 413 || /too large|entity too large/i.test(msgText)
    const err = new Error(
      quotaCode
        ? (msgText || '上传失败')
        : tooLarge
          ? '文件太大（超出 20MB 上限），请裁剪或重新选择'
          : (msgText || '上传失败'),
    ) as Error & { quotaCode?: string; quota?: unknown; statusCode?: number; reason?: string }
    if (quotaCode) {
      err.quotaCode = quotaCode
      err.quota = raw.data
    }
    // D-145：把 HTTP 状态码与 reason 挂到错误上。页面要据此区分
    // 「令牌失效」（401 + NEED_AUTH_TOKEN/TOKEN_INVALID）与「换不到新身份」
    // （401 后 auth-bootstrap 记录 429/网络失败），否则一律笼统一句
    // 「身份校验没通过」，真机排查只能靠猜。
    err.statusCode = res.statusCode
    err.reason = ((raw as { data?: { reason?: string } }).data?.reason) || ''
    throw err
  }
  // 上传即建条目的 purpose（save/memory）要失效对应缓存域；
  // temp/attach 不建条目，无需失效。
  if (opts.purpose === 'save') {
    // archive_to=library 的图片只建 library 条目，tl 域其实无变化，
    // 但 tl 一并失效成本极低（下次拉取即刷新），换来的是「绝不会漏刷新」。
    invalidateDomain('tl')
    invalidateDomain('lib')
  } else if (opts.purpose === 'memory') {
    invalidateDomain('mem')
  }
  return (body as ApiEnvelope<UploadFileResult>).data
}

/**
 * 上传图片并返回可访问 URL / key。
 *
 * ⚠️ 关键修复：当入参是远程 URL（例如「智能高清 / 去手写」处理后的结果图）时，
 * 若 purpose='save' 需要落库，则必须先把它下载成本地临时文件再真正上传，
 * 否则直接返回原 URL 会导致后端完全没有收到上传请求 → 永不落库，
 * 表现为「提示已保存，但最近题目/资料库无记录」。
 * 对 purpose!=='save'（仅取 URL 作中间态）仍可沿用原 URL，无需重复上传。
 */
export async function uploadImage(
  filePathOrUrl: string,
  opts: UploadOpts = {},
): Promise<{ key: string; url: string; thumb_key?: string; thumb_url?: string; timeline_id?: string; library_id?: string }> {
  // ⚠️ 必须用 isRemoteImageUrl：开发者工具的 tempFilePath 是 `http://tmp/…`，
  // 若当成远程 URL 复用 → 根本不上传 → 后端拿到 `http://tmp/…` →
  // `getaddrinfo ENOTFOUND tmp`（全页 OCR / 智能高清全线失败的元凶）。
  const isRemote = isRemoteImageUrl(filePathOrUrl)
  if (!isRemote) {
    const up = await uploadFile(filePathOrUrl, opts)
    return { key: up.key, url: up.url, thumb_key: up.thumb_key, thumb_url: up.thumb_url, timeline_id: up.timeline_id, library_id: up.library_id }
  }

  // 远程图：只有在需要落库（save）时才下载再上传；否则直接复用 URL
  if (opts.purpose !== 'save') {
    return { key: '', url: filePathOrUrl }
  }
  // ⚠️ 显式 timeout 30s：微信默认 60s，慢网下干等太久（2026-10-21 真机教训）
  // 🔴 只有打到自家后端才需要身份头：`/api/storage/files/*` 不在 PUBLIC_ROUTES，
  // 缺 X-Auth-Token 必 401；而对象存储签名直链带自定义头反而可能被拒 ⇒ 按目标判定。
  const needAuth = /\/api\//.test(filePathOrUrl)
    || (typeof PROJECT_DOMAIN === 'string' && !!PROJECT_DOMAIN && filePathOrUrl.startsWith(PROJECT_DOMAIN))
  const dl = await Network.downloadFile({
    url: filePathOrUrl,
    ...(needAuth ? { header: authHeaders() } : null),
    timeout: 30000,
  })
  const localPath = (dl as any)?.tempFilePath
  if (!localPath) throw new Error('处理结果下载失败，无法保存')
  const up = await uploadFile(localPath, opts)
  return { key: up.key, url: up.url, thumb_key: up.thumb_key, thumb_url: up.thumb_url, timeline_id: up.timeline_id, library_id: up.library_id }
}

// ============================================================
// 学科
// ============================================================
export function fetchSubjects() {
  return unwrap<Subject[]>(Network.request({ url: '/api/subjects', method: 'GET', header: authHeaders() }))
}

/**
 * P-028 / D-045 · Q1②：拉取国家课标维度表字典（只读）。
 *
 * 🔴 只在用户打开「知识点提示」开关时才调用；主检索 result 结构零改动，
 *    `CACHE_VERSION` 保持 v14。服务端表未上生产时返回 `available:false`，
 *    前端据此不渲染标签，不抛错、不 toast 打扰。
 * 🔴 请求走 `authHeaders()` ⇒ 带 `X-Auth-Token`；端点**刻意不在 PUBLIC_ROUTES**。
 */
export function fetchCurriculumTopics() {
  return unwrap<CurriculumTopicsPayload>(
    Network.request({ url: '/api/curriculum/topics', method: 'GET', header: authHeaders() }),
  )
}

export function createSubject(payload: { name: string; color?: string; sort_order?: number }) {
  return invalidateAfter(
    unwrap<Subject>(Network.request({ url: '/api/subjects', method: 'POST', data: payload, header: authHeaders() })),
    'subj', 'tl',
  )
}

export function updateSubject(id: string, payload: { name?: string; color?: string; sort_order?: number }) {
  return invalidateAfter(
    unwrap<Subject>(Network.request({ url: `/api/subjects/${id}`, method: 'PUT', data: payload, header: authHeaders() })),
    'subj', 'tl',
  )
}

export function deleteSubject(id: string) {
  return invalidateAfter(
    unwrap<{ id: string }>(Network.request({ url: `/api/subjects/${id}`, method: 'DELETE', header: authHeaders() })),
    'subj', 'tl',
  )
}

/**
 * 把 LLM 识别出的学科名（中文，可能不规范，如「初中物理」「数学题」）匹配到用户已有的某个学科，返回 subject_id。
 * 匹配不到返回 null，调用方再回退到默认学科。
 */
export function matchSubject(name: string, subjects: Subject[]): string | null {
  if (!name || !subjects?.length) return null
  const lower = name.trim().toLowerCase()
  if (!lower) return null
  // 1. 精确匹配
  let hit = subjects.find((s) => s.name.toLowerCase() === lower)
  if (hit) return hit.id
  // 2. 互相包含
  hit = subjects.find((s) => {
    const sn = s.name.toLowerCase()
    return sn.includes(lower) || lower.includes(sn)
  })
  if (hit) return hit.id
  // 3. 常见别名归一
  const aliases: Record<string, string[]> = {
    语文: ['语文', '中文', '汉语', '文言文', '作文'],
    数学: ['数学', '代数', '几何', '数学校'],
    英语: ['英语', '英文'],
    物理: ['物理'],
    化学: ['化学'],
    生物: ['生物'],
    历史: ['历史'],
    地理: ['地理'],
    道法: ['道法', '政治', '思想品德', '道德与法治', '法治'],
    生活: ['生活', '生活常识', '常识', '其他', '其它', '综合', '通用', '未分类'],
  }
  for (const canon of Object.keys(aliases)) {
    if (aliases[canon].some((k) => lower.includes(k))) {
      hit = subjects.find((s) => s.name === canon)
      if (hit) return hit.id
    }
  }
  return null
}

// ============================================================
// 统一收件箱 timeline（最近题目 / 复习本）
// ============================================================
export interface TimelineQuery {
  /** recent=最近全部（图+题）；review=复习本 */
  scope?: 'recent' | 'review'
  subjectId?: string
  tag?: string
  keyword?: string
  /** ISO 时间，过滤 created_at >= since（review 模式下按 added_to_review_at） */
  since?: string
  /** 只看今天该复习（含逾期）；置 true 时后端自动按复习本语义过滤 */
  due?: boolean
  /** 复习本排序：due（默认，按到期）/ added（按加入时间） */
  sort?: 'due' | 'added'
  /**
   * 按年级检索（`P-005`）：本年级优先，**本年级 0 命中**才向相邻年级扩散（最多 2 级）。
   * 不传 = 不按年级过滤（未选年级的用户照常全量返回，不做任何拦截）。
   */
  grade?: number
  page?: number
  pageSize?: number
}

export function fetchTimeline(q: TimelineQuery = {}) {
  const data: Record<string, unknown> = {}
  data.scope = q.scope || 'recent'
  if (q.subjectId) data.subject_id = q.subjectId
  if (q.tag) data.tag = q.tag
  if (q.keyword) data.keyword = q.keyword
  if (q.since) data.since = q.since
  if (q.due) data.due = '1'
  if (q.sort && q.sort !== 'due') data.sort = q.sort
  // ⚠️ 用真值判断即可：0 不是合法年级，不需要 `!== undefined` 的写法
  if (q.grade) data.grade = q.grade
  if (q.page !== undefined) data.page = q.page
  if (q.pageSize !== undefined) data.page_size = q.pageSize
  return unwrap<Paged<TimelineItem>>(
    Network.request({ url: '/api/timeline', method: 'GET', data, header: authHeaders() }),
  )
}

/** 复习排程汇总：今日该复习 / 未排程 / 已毕业 */
export function fetchReviewSummary() {
  return unwrap<ReviewSummary>(
    Network.request({ url: '/api/timeline/review/summary', method: 'GET', header: authHeaders() }),
  )
}

export function fetchTimelineDetail(id: string) {
  return unwrap<TimelineItem>(
    Network.request({ url: `/api/timeline/${id}`, method: 'GET', header: authHeaders() }),
  )
}

/**
 * D-285：取题目隐藏 OCR 文本（自动分题按框入库时随题保存）。
 * 详情页点图片「识别」时先取它直接展示；返回空串再回退到实时 OCR。
 * 常规列表/详情不返回 ocr_text（后端 withUrls 剥离）。
 */
export async function fetchQuestionOcrText(id: string): Promise<string> {
  const data = await unwrap<{ text?: string }>(
    Network.request({ url: `/api/timeline/${id}/ocr-text`, method: 'GET', header: authHeaders() }),
  )
  return typeof data?.text === 'string' ? data.text : ''
}

export interface TimelineContentPayload {
  question?: string
  answer?: string
  solution?: string
  wrong_answer?: string
  images?: string[]
  status?: 'answered' | 'pending'
  /** 题面图 file_key（与答题卡图区分存储） */
  question_images?: string[]
  /** 题干内嵌图（P-034 图文混排；slot 与题干 [图N] 对应） */
  question_inline_figures?: import('@/types').QuestionInlineFigure[]
  /** 答题卡/答案图 file_key */
  answer_images?: string[]
  /** 层级：1=大题/父题，2=小题/子题 */
  level?: number
  /** 所属父题下标；顶层为 null */
  parent_index?: number | null
  /** 所属大题完整题干（子题携带，独立可读） */
  stem?: string
  /** P3：规范题号标签（如 "预习案·Ⅱ.汉译英 18"），收件箱唯一指认题目 */
  question_label?: string
  /** D-155 / P1：出卷定档（inline=文字+原位图 / whole=整题图 / none=纯文字） */
  figure_mode?: 'inline' | 'whole' | 'none' | 'page'
  /** D-155 / P2：首次识别原文快照（不被编辑覆盖，可一键恢复） */
  raw_ocr_text?: string
  /** D-285：隐藏 OCR 文本（自动分题按框入库时随题保存；不展示，供检索/「识别」直接取回） */
  ocr_text?: string
  /** D-286：来源母卷引用（旧数据：资料库 mother 条目 id；D-300 起新保存路径不再写） */
  source_doc_id?: string
  /** D-300：母卷随题保存——母卷原图 key（只存一张，同一母卷拆出的多题共用；不建资料库条目） */
  source_image_key?: string
  /** D-300：本题涉及的全部母卷来源页 key（按页序去重；跨页题链接多页，单页题仅一项） */
  source_image_keys?: string[]
  /** P-034 §3.4：家长/孩子在「做错了」后选的错因（写入由 recordMistakeReason 负责） */
  error_analysis?: ErrorAnalysis
  /** P-034 §3.4：当时有多确信（可选，高信心错误优先纠正 M4） */
  confidence?: 'high' | 'low'
}

export interface CreateTimelinePayload {
  kind: 'image' | 'question'
  subject_id?: string | null
  title?: string
  source?: string
  tags?: string[]
  // question
  content?: TimelineContentPayload
  // image
  file_key?: string
  thumb_key?: string
  mime_type?: string
  size_bytes?: number
  file_hash?: string
  /** P-073：复用库内对象归档时一并写入（列表排版 / 用量统计要用） */
  width?: number
  height?: number
}

export function createTimeline(payload: CreateTimelinePayload) {
  return invalidateAfter(
    unwrap<TimelineItem>(
      Network.request({ url: '/api/timeline', method: 'POST', data: payload, header: authHeaders() }),
    ),
    'tl',
  )
}

/** 批量创建多条 timeline 条目（一次提取多道题时替代循环单条，一次落库） */
export function createTimelineBatch(payloads: CreateTimelinePayload[]) {
  return invalidateAfter(
    unwrap<{ list: TimelineItem[] }>(
      Network.request({ url: '/api/timeline/batch', method: 'POST', data: { items: payloads }, header: authHeaders() }),
    ),
    'tl',
  )
}

export function updateTimeline(
  id: string,
  payload: {
    title?: string
    subject_id?: string | null
    tags?: string[]
    mastered?: boolean
    content?: TimelineContentPayload
    /** kind=image 的原位替换：直接更新条目指向的文件 key（列表顺序不变） */
    file_key?: string
    /**
     * 缩略图 key。与 file_key 是**两个独立存储位置**，换主图必须同步换它，
     * 否则列表仍渲染旧 thumb_url（思傅 2026-10-21 反馈）。
     * 传 null = 显式清空，让列表回退用 file_key 对应的主图。
     */
    thumb_key?: string | null
  },
) {
  return invalidateAfter(
    unwrap<TimelineItem>(
      Network.request({ url: `/api/timeline/${id}`, method: 'PUT', data: payload, header: authHeaders() }),
    ),
    'tl',
  )
}

/** 兼容旧签名：updateQuestion → 更新题目内容 */
export function updateQuestion(
  id: string,
  payload: {
    /** null = 显式清空为「未分类」。⚠️ 绝不能传 ''（会撞 timeline_items 的学科外键） */
    subject_id?: string | null
    question_content?: string
    answer_content?: string
    solution?: string
    wrong_answer?: string
    status?: 'answered' | 'pending'
    mastered?: boolean
    tags?: string[]
    /** 题面图 file_key 全量替换（详情页「编辑图片」后原位替换；后端按 content 合并） */
    question_images?: string[]
    /** 题干内嵌图全量替换（P-034 图文混排；slot 与题干 [图N] 对应） */
    question_inline_figures?: import('@/types').QuestionInlineFigure[]
    /** D-155：出卷定档切换（整题原图 ↔ 文字+原位图）；不传＝沿用当前档位 */
    figure_mode?: 'inline' | 'whole' | 'none' | 'page'
    /** 答题卡/答案图 file_key 全量替换（思傅 2026-10-23：详情页支持删除答案图） */
    answer_images?: string[]
    /** 旧版图片 file_key 全量替换（content.images 兜底渲染路径，思傅 2026-10-23） */
    images?: string[]
    /** 答案附件全量替换（思傅 2026-10-21：图片 / 文档 / 文本） */
    answer_attachments?: AnswerAttachment[]
    /** 答案来源：manual 手填 / search 联网搜索 / ocr / mixed */
    answer_source?: AnswerSource | 'mixed'
    /** 参考来源；知识库条目没有外链，url 可空 */
    answer_refs?: { title: string; url?: string }[]
    /** 最近一次联网搜答案时间 */
    answer_searched_at?: string
  },
) {
  const patch: Parameters<typeof updateTimeline>[1] = {}
  if (payload.subject_id !== undefined) patch.subject_id = payload.subject_id
  if (payload.mastered !== undefined) patch.mastered = payload.mastered
  if (payload.tags !== undefined) patch.tags = payload.tags
  if (
    payload.question_content !== undefined ||
    payload.answer_content !== undefined ||
    payload.solution !== undefined ||
    payload.wrong_answer !== undefined ||
    payload.status !== undefined ||
    payload.question_images !== undefined ||
    payload.question_inline_figures !== undefined ||
    payload.figure_mode !== undefined ||
    payload.answer_images !== undefined ||
    payload.images !== undefined ||
    payload.answer_attachments !== undefined ||
    payload.answer_source !== undefined ||
    payload.answer_refs !== undefined ||
    payload.answer_searched_at !== undefined
  ) {
    patch.content = {
      question: payload.question_content,
      answer: payload.answer_content,
      solution: payload.solution,
      wrong_answer: payload.wrong_answer,
      status: payload.status,
      ...(payload.question_images !== undefined ? { question_images: payload.question_images } : {}),
      ...(payload.question_inline_figures !== undefined ? { question_inline_figures: payload.question_inline_figures } : {}),
      ...(payload.figure_mode !== undefined ? { figure_mode: payload.figure_mode } : {}),
      // 答题卡/答案图、旧版图片的全量替换（后端按 content 字段合并，未传的字段不受影响）
      ...(payload.answer_images !== undefined ? { answer_images: payload.answer_images } : {}),
      ...(payload.images !== undefined ? { images: payload.images } : {}),
      // 答案：附件 / 来源 / 参考链接（后端按 content 字段合并，未传的字段不受影响）
      ...(payload.answer_attachments !== undefined ? { answer_attachments: payload.answer_attachments } : {}),
      ...(payload.answer_source !== undefined ? { answer_source: payload.answer_source } : {}),
      ...(payload.answer_refs !== undefined ? { answer_refs: payload.answer_refs } : {}),
      ...(payload.answer_searched_at !== undefined ? { answer_searched_at: payload.answer_searched_at } : {}),
    } as NonNullable<Parameters<typeof updateTimeline>[1]>['content']
  }
  return updateTimeline(id, patch)
}

export function deleteTimeline(id: string) {
  return invalidateAfter(
    unwrap<{ id: string }>(
      Network.request({ url: `/api/timeline/${id}`, method: 'DELETE', header: authHeaders() }),
    ),
    'tl',
  )
}

/** 批量软删 */
export function batchDeleteTimeline(ids: string[]) {
  return invalidateAfter(
    unwrap<{ removed: number }>(
      Network.request({ url: '/api/timeline/batch-delete', method: 'POST', data: { ids }, header: authHeaders() }),
    ),
    'tl',
  )
}

/**
 * 用「编辑后的图片」替换「最近题目」里的一条已有图片条目。
 *
 * 场景（用户反馈 #3）：首页点开已加入最近题目的图片，再做裁剪 / 智能高清 / 去手写。
 *
 * ⚠️ 必须用「原位替换」（PUT file_key/thumb_key），不能用「新建条目+软删旧条目」：
 *   旧方案的"新建"会让新条目插到列表最前、"软删"失败时旧条目残留 → 列表顺序每编辑一次变一次，
 *   用户按记忆位置点「更多」会打开**别的题目的图**（正是「编辑 A 后操作 B，看到的却是 A」的根因）。
 *   原位替换后条目 id 不变、位置不变、学科/复习本等属性全部保留。
 *
 * 做法：编辑结果以 purpose='attach' 上传（持久化、不建条目）→
 *       PUT /api/timeline/:id 更新 file_key/thumb_key。
 *
 * ⚠️ 两处历史坑（2026-10-21 思傅反馈修复）：
 *   1) 旧代码只 PUT `file_key` 不 PUT `thumb_key`。列表卡片渲染的是
 *      `item.thumb_url || item.url`，而 thumb_url 来自**另一列** thumb_key
 *      ⇒ 主图换了、缩略图还指向旧文件 ⇒ 列表/点开仍显示「未修改的图片」
 *      （这不是缓存问题，是两张图分别存在 DB 的不同位置）。
 *   2) 旧代码用 purpose='temp' 上传：temp 走 ingestTemp，ref_count=0，
 *      24h 后就被孤儿 GC 真删 ⇒ 换过的图第二天裂掉。改用 'attach'
 *      （走正式 ingest、登记引用计数、但不建条目）。
 *
 * @returns 原条目 id（位置不变）
 */
/**
 * P-073 / S1b：**已入库**的编辑结果（后端 crop-box / enhance 产出的 key）原位替换条目。
 *
 * 与 `replaceTimelineImage` 的唯一差别是不做那次 `uploadImage`：调用方已经持有一个
 * 含 original 高分的库内对象，再上传只会用 display 档覆盖掉它。
 * 刻意抽成公用出口，让「本地路径」与「已入库 key」两条链路共用同一段写库逻辑，
 * 免得将来加字段（缩略图 / 元数据）时只改一边。
 */
export async function replaceTimelineImageByKey(
  oldItem: { id: string; subject_id?: string | null },
  up: { key: string; thumb_key?: string | null },
): Promise<{ id: string }> {
  if (!up?.key) throw new Error('编辑结果缺少对象 key，请重试')
  // thumb_key 同步换新；没给就显式置 null，让列表回退用主图（绝不留旧缩略图）
  await updateTimeline(oldItem.id, { file_key: up.key, thumb_key: up.thumb_key || null })
  return { id: oldItem.id }
}

export async function replaceTimelineImage(
  oldItem: { id: string; subject_id?: string | null },
  editedFileOrUrl: string,
): Promise<{ id: string }> {
  const up = await uploadImage(editedFileOrUrl, { purpose: 'attach' })
  return replaceTimelineImageByKey(oldItem, up)
}

/** 线上后端图像能力自检（GET /api/image/capabilities）。
 *  404 = 线上是旧版后端（没有本地 straighten/enhance/erase_v2 管线）；
 *  200 = 新版，data.version ≥ 3。前端在图像功能失败时据此区分「服务未更新」与「处理失败」。 */
export async function fetchImageCapabilities(): Promise<{
  supported: boolean
  version?: number
  pipeline_mode?: string
  /** true = 请求根本没发出去/超时（通道问题，与服务版本无关） */
  networkError?: boolean
}> {
  try {
    const data = await unwrap<{ version: number; pipeline_mode: string }>(
      Network.request({ url: '/api/image/capabilities', method: 'GET', header: authHeaders() }),
    )
    return { supported: true, version: data?.version, pipeline_mode: data?.pipeline_mode }
  } catch (e) {
    // 区分两类失败（修复「未包含所需的处理模块」误报）：
    //  - 服务端有响应但路由不存在（ApiError 带 HTTP 状态码，如 404）= 旧版后端 → supported:false
    //  - 请求未发出/超时（Taro request:fail，无状态码）= 通道问题 → networkError:true
    //    此前一律按「服务版本过旧」提示，把真机调试断链/局域网不通误报成后端缺模块。
    const status = e instanceof ApiError ? e.status : 0
    const isNetworkFail = !status || /request:fail|time ?out|超时|aborted/i.test((e as Error)?.message || '')
    console.warn(
      `[capabilities] 能力自检失败（${isNetworkFail ? '网络/通道错误' : `服务端响应 ${status}`}）:`,
      e,
    )
    return { supported: false, networkError: isNetworkFail }
  }
}

/** OCR 诊断（GET /api/image/ocr-diagnose）。
 *  逐项实测快速/精准两条识别路径与侧车状态，返回结构化报告，
 *  用于定位「本页未检测到文本」这类静默空结果的根因。
 *  失败（如 404 旧版后端无此路由）时 rejected，调用方提示「请先更新后端」。 */
export async function diagnoseOcr(): Promise<Record<string, unknown>> {
  return unwrap<Record<string, unknown>>(
    Network.request({ url: '/api/image/ocr-diagnose', method: 'GET', header: authHeaders() }),
  )
}

/** 加入复习本 */
export function addToReviewBook(ids: string[]) {
  return invalidateAfter(
    unwrap<{ updated: number }>(
      Network.request({ url: '/api/timeline/review-book', method: 'POST', data: { ids }, header: authHeaders() }),
    ),
    'tl',
  )
}

/** 移出复习本 */
export function removeFromReviewBook(ids: string[]) {
  return invalidateAfter(
    unwrap<{ updated: number }>(
      Network.request({ url: '/api/timeline/review-book', method: 'DELETE', data: { ids }, header: authHeaders() }),
    ),
    'tl',
  )
}

/** P-034 §3.1：暂停（临时移出复习本，保留排程、可恢复） */
export function pauseFromReviewBook(ids: string[]) {
  return invalidateAfter(
    unwrap<{ updated: number }>(
      Network.request({ url: '/api/timeline/review/paused', method: 'POST', data: { ids }, header: authHeaders() }),
    ),
    'tl',
  )
}

/** P-034 §3.1：恢复暂停的题（原排程继续） */
export function restorePaused(ids: string[]) {
  return invalidateAfter(
    unwrap<{ updated: number; rescheduled: number }>(
      Network.request({ url: '/api/timeline/review/paused', method: 'DELETE', data: { ids }, header: authHeaders() }),
    ),
    'tl',
  )
}

/** P-034 §3.1：列出暂停的题 */
export function fetchPaused() {
  return unwrap<TimelineItem[]>(
    Network.request({ url: '/api/timeline/review/paused', method: 'GET', header: authHeaders() }),
  )
}

/** P-034 §3.2：读毕业档数（2 快节奏 / 5 标准） */
export function fetchGraduateStages() {
  return unwrap<{ stages: 2 | 5 }>(
    Network.request({ url: '/api/timeline/review/stages', method: 'GET', header: authHeaders() }),
  )
}

/** P-034 §3.2：设毕业档数 */
export function setGraduateStages(stages: 2 | 5) {
  return invalidateAfter(
    unwrap<{ stages: 2 | 5 }>(
      Network.request({ url: '/api/timeline/review/stages', method: 'PUT', data: { stages }, header: authHeaders() }),
    ),
    'tl',
  )
}

/** P2-17 相似题推荐：基于用户自建错题历史（文本+标签相似） */
export function fetchSimilar(id: string, limit = 5) {
  return unwrap<SimilarItem[]>(
    Network.request({ url: `/api/timeline/${id}/similar`, method: 'POST', data: { limit }, header: authHeaders() }),
  )
}

/**
 * C4 复习排程：记录一次复习结果。
 *
 * ⚠️ 必须传对错（'correct' | 'wrong'）：
 *   旧签名只发空 body = 「今天复习了 ✓」，做对做错一样推进档位，
 *   等于把「是否真的记住」从数据里抹掉了 —— 分散练习因此拿不到效应量。
 *   做错归零并次日再来，做对推进一档，走完所选档数毕业（默认 2 快节奏，可切 5 标准）。
 */
export function markReviewed(id: string, result: 'correct' | 'wrong' = 'correct') {
  return invalidateAfter(
    unwrap<{
      review_count: number
      review_lapses: number
      last_reviewed_at: string
      next_review_at: string | null
      plan: ReviewPlan
    }>(
      Network.request({
        url: `/api/timeline/${id}/review`,
        method: 'POST',
        data: { result },
        header: authHeaders(),
      }),
    ),
    'tl',
  )
}

/**
 * P-034 §3.4：记录错因 + 信心（点「做错了」后、只对错题问一次）。
 *
 * 纪律：① 走既有 updateTimeline content patch，不另开写入路径（避免埋点/校验分叉）；
 * ② 错因是用户自己选的，不是系统推断——文案不得说"系统识别"；
 * ③ 可跳过（调用方在没选时不调本函数），跳过也能记对错，不阻塞作答。
 */
export function recordMistakeReason(
  id: string,
  reason: { type: ErrorAnalysis['type']; confidence?: 'high' | 'low' },
) {
  const error_analysis: ErrorAnalysis = {
    type: reason.type,
    label: MISTAKE_LABELS[reason.type] ?? '错因待判定',
    reason: '',       // 家长选的是分类，不是自由文本；留空由展示层只显示 label
    suggestion: '',   // 不生成建议（K1：个人主体无 AI；建议字段留给已有规则引擎产物）
  }
  return updateTimeline(id, {
    content: { error_analysis, ...(reason.confidence ? { confidence: reason.confidence } : {}) },
  })
}

/** 错因四选一 + 两个兜底项的展示名（与 server/src/ocr/ocr-error.ts TYPE_META 对齐） */
export const MISTAKE_LABELS: Partial<Record<ErrorAnalysis['type'], string>> = {
  'concept-mix': '概念没弄清',
  'method-step': '方法/步骤不会',
  'careless-calc': '计算或抄写出错',
  misread: '看错题/漏条件',
  'careless-sign': '符号写反',
  'no-answer': '当时没做出来',
}

// ============================================================
// 资料库 library（外部文档）
// ============================================================
/** D-068：资料库文件夹（无限层级，parent_id 自引用） */
export interface LibraryFolder {
  id: string
  user_id: string
  parent_id: string | null
  name: string
  created_at: string
}

export interface LibraryQuery {
  subjectId?: string
  keyword?: string
  /** 按年级检索（`P-005`）：与题目同口径，不传 = 不按年级过滤 */
  grade?: number
  /**
   * D-068：按文件夹过滤。不传 = 全量（旧口径）；'root' = 未归类；具体 id = 该文件夹直属资料。
   * ⚠️ 缓存 key 必须带它，否则切换文件夹会命中上一个目录的缓存（与 grade 同坑）。
   */
  folderId?: string
  page?: number
  pageSize?: number
}

export function fetchLibrary(q: LibraryQuery = {}) {
  const data: Record<string, unknown> = {}
  if (q.subjectId) data.subject_id = q.subjectId
  if (q.keyword) data.keyword = q.keyword
  if (q.grade) data.grade = q.grade
  if (q.folderId) data.folder_id = q.folderId
  data.page = q.page ?? 1
  data.page_size = q.pageSize ?? 20
  return unwrap<Paged<LibraryDoc>>(
    Network.request({ url: '/api/library', method: 'GET', data, header: authHeaders() }),
  )
}

export function createLibraryDoc(payload: {
  name: string
  file_key: string
  subject_id?: string | null
  mime_type?: string
  size_bytes?: number
  source?: string
  tags?: string[]
}) {
  return invalidateAfter(
    unwrap<LibraryDoc>(
      Network.request({ url: '/api/library', method: 'POST', data: payload, header: authHeaders() }),
    ),
    'lib',
  )
}

/**
 * D-286：把已上传的整图登记为「母卷/来源图」（资料库条目，source=paper_source、tag=母卷）。
 * ⛔ 不建 timeline 条目 ⇒ 不算题、不进最近题目/复习本/汇总；拆出的题目只引用它。
 * 幂等：同一 file_key 重复登记由后端复用已有母卷。失效 'lib' 缓存域。
 */
export function createLibrarySource(payload: {
  file_key: string
  thumb_key?: string
  mime_type?: string
  width?: number
  height?: number
  size_bytes?: number
  file_hash?: string
  name?: string
  folder_id?: string | null
}) {
  return invalidateAfter(
    unwrap<LibraryDoc>(
      Network.request({ url: '/api/library/source', method: 'POST', data: payload, header: authHeaders() }),
    ),
    'lib',
  )
}

/**
 * D-063：多张图片按 `keys` 数组顺序合成**一份一图一页 PDF**，只归档成品到资料库。
 * 原图走 `purpose=temp` 上传（不建条目、由孤儿 GC 回收），故这里只需提交 key 列表。
 * 成功后失效 `lib` 缓存域，页面 `load({silent:true})` 才能拉到新条目。
 */
export function combineLibraryImages(keys: string[], name: string, folderId?: string) {
  return invalidateAfter(
    unwrap<LibraryDoc & { pages: number; images: number }>(
      Network.request({
        url: '/api/library/combine-images',
        method: 'POST',
        data: { keys, name, ...(folderId ? { folder_id: folderId } : {}) },
        header: authHeaders(),
      }),
    ),
    'lib',
  )
}

// ============================================================
// P-042 资料文件内容编辑（PDF 加删页 / Word 保真改写）
// source='library' 资料库条目；'document' 导出产物（documents 表）。
// 编辑成功后失效 lib + doc 两个缓存域。
// ============================================================

export type EditSource = 'library' | 'document'

export function editPdfFile(payload: {
  source: EditSource
  doc_id: string
  /** D-263：`preset` = 批量编辑（整份 PDF 逐页套同一预设，上限 20 页，成品为图片页）
   *  D-301：`arrange` = 页面管理保存（按 pages 顺序重排原页 / 删页 / 插入新图） */
  op: 'append' | 'remove' | 'preset' | 'arrange'
  keys?: string[]
  page_indexes?: number[]
  preset?: 'brighten' | 'enhance' | 'gray' | 'bw'
  /** D-280：预览里手动调整过的单页（0 基页序 → 已上传成品页 key）；覆盖该页、其余按 preset */
  page_keys?: Array<{ index: number; key: string }>
  /** D-301：页面管理——成品页顺序；原页 {page:0基}，新加图片 {key} */
  pages?: Array<{ page?: number; key?: string }>
}) {
  return invalidateAfter(
    unwrap<{ id: string; before: number; after: number }>(
      Network.request({ url: '/api/library/edit-pdf', method: 'POST', data: payload, header: authHeaders() }),
    ),
    'lib', 'doc',
  )
}

/**
 * D-262：PDF 删除页缩略图（只读）。返回 1 基页码 + 公网 URL；
 * start_page 是 0 基起始页（「加载后续页面」时传已加载的最大页码）。
 * D-263：带 `preset` 时作为编辑页「批量编辑」预览——服务端把渲染页套同一预设后返回（仍只读）。
 */
export function fetchPdfPageThumbs(payload: {
  source: EditSource
  doc_id: string
  start_page?: number
  max_pages?: number
  preset?: 'brighten' | 'enhance' | 'gray' | 'bw'
}) {
  return unwrap<{ page_count: number; pages: { page: number; url: string; width: number; height: number }[] }>(
    Network.request({
      url: '/api/library/pdf-page-thumbs',
      method: 'POST',
      data: payload,
      header: authHeaders(),
      timeout: 55000,
    }),
  )
}

/**
 * D-263：多选图片合成预览（只读，不落库、不改原图）。
 * 服务端按 `doc_ids` 顺序取前 5 张套预设并渲染前 5 页，返回合成后总页数 `page_count` 与缩略图 URL。
 */
export function fetchBatchImagesPreview(payload: {
  doc_ids: string[]
  preset?: 'brighten' | 'enhance' | 'gray' | 'bw'
}) {
  return unwrap<{ page_count: number; pages: { page: number; url: string; width: number; height: number }[] }>(
    Network.request({
      url: '/api/library/batch-preview',
      method: 'POST',
      data: payload,
      header: authHeaders(),
      timeout: 55000,
    }),
  )
}

export interface DocStructurePayload {
  paragraphs: Array<{ id: string; text: string; imageIds: string[] }>
  images: Array<{ id: string; rId: string; target: string; ext: string }>
}

export function fetchDocxStructure(source: EditSource, docId: string) {
  return unwrap<DocStructurePayload>(
    Network.request({ url: '/api/library/docx-structure', method: 'POST', data: { source, doc_id: docId }, header: authHeaders() }),
  )
}

/** P-067：Word 内嵌图片作为题答分传来源页（服务端按 user_id 取文件，前端只传 doc_id） */
export interface DocxImagePage {
  index: number
  url: string
  width: number
  height: number
  ext: string
}

export function fetchDocxImagePages(docId: string, maxPages = 9, offset = 0) {
  return unwrap<{ total: number; pages: DocxImagePage[] }>(
    Network.request({
      url: '/api/library/docx-image-pages',
      method: 'POST',
      data: { source: 'library', doc_id: docId, max_pages: maxPages, offset },
      header: authHeaders(),
    }),
  )
}

export type DocEditOpPayload =
  | { op: 'replace_text'; paragraph_id: string; text: string }
  | { op: 'add_text'; text: string }
  | { op: 'remove_image'; image_id: string }
  | { op: 'add_image'; key: string }

export function editDocxFile(payload: { source: EditSource; doc_id: string; ops: DocEditOpPayload[] }) {
  return invalidateAfter(
    unwrap<{ id: string; applied: number; paragraphs: number; images: number }>(
      Network.request({ url: '/api/library/edit-docx', method: 'POST', data: payload, header: authHeaders() }),
    ),
    'lib', 'doc',
  )
}

// ============================================================
// D-068 资料库文件夹（无限层级）
// ============================================================
/**
 * D-133/P-046 Q4①：识别功能里用户校对接受后，把校对文本回写为可信检索层。
 * 只传用户确认后的文本；机器 OCR 文本没有接口能写出或读回前端。
 */
export function markLibraryOcrReviewed(id: string, text: string) {
  return invalidateAfter(
    unwrap<{ id: string }>(
      Network.request({
        url: `/api/library/${encodeURIComponent(id)}/ocr-reviewed`,
        method: 'POST',
        data: { text },
        header: authHeaders(),
      }),
    ),
    'lib',
  )
}

/**
 * P-065 / D-172：单条资料「现在建索引」。
 *
 * 后端会先同步抽文字层；抽不到（扫描件 / 图片）才转夜间 OCR 队列，
 * 并回 `window`（如 `22:00–06:00`）——文案必须用后端给的窗口，不在前端写死。
 */
export type LibraryIndexStatus =
  | 'already' | 'ok' | 'queued' | 'none' | 'skipped' | 'too_big' | 'pending'

export function reindexLibraryDoc(id: string) {
  return invalidateAfter(
    unwrap<{ status: LibraryIndexStatus; ocr_queued: boolean; window: string }>(
      Network.request({
        url: `/api/library/${encodeURIComponent(id)}/index-text`,
        method: 'POST',
        header: authHeaders(),
      }),
    ),
    'lib',
  )
}

export function fetchLibraryFolders() {
  return unwrap<LibraryFolder[]>(
    Network.request({ url: '/api/library/folders', method: 'GET', header: authHeaders() }),
  )
}

export function createLibraryFolder(name: string, parentId?: string | null) {
  return unwrap<LibraryFolder>(
    Network.request({
      url: '/api/library/folders', method: 'POST',
      data: { name, parent_id: parentId ?? null }, header: authHeaders(),
    }),
  )
}

export function renameLibraryFolder(id: string, name: string) {
  return unwrap<LibraryFolder>(
    Network.request({
      url: `/api/library/folders/${id}`, method: 'PATCH',
      data: { name }, header: authHeaders(),
    }),
  )
}

export function moveLibraryFolder(id: string, parentId: string | null) {
  return unwrap<LibraryFolder>(
    Network.request({
      url: `/api/library/folders/${id}`, method: 'PATCH',
      data: { parent_id: parentId }, header: authHeaders(),
    }),
  )
}

export function deleteLibraryFolder(id: string) {
  return invalidateAfter(
    unwrap<{ id: string; promoted_docs: number; promoted_folders: number }>(
      Network.request({ url: `/api/library/folders/${id}`, method: 'DELETE', header: authHeaders() }),
    ),
    'lib',
  )
}

/** 把资料移入文件夹；null / 'root' = 移回根目录（未归类） */
export function moveLibraryDocToFolder(id: string, folderId: string | null) {
  return invalidateAfter(
    unwrap<{ id: string; folder_id: string | null }>(
      Network.request({
        url: `/api/library/${id}`, method: 'PATCH',
        data: { folder_id: folderId }, header: authHeaders(),
      }),
    ),
    'lib',
  )
}

export function deleteLibraryDoc(id: string) {
  return invalidateAfter(
    unwrap<{ id: string }>(
      Network.request({ url: `/api/library/${id}`, method: 'DELETE', header: authHeaders() }),
    ),
    'lib',
  )
}

export function batchDeleteLibrary(ids: string[]) {
  return invalidateAfter(
    unwrap<{ removed: number }>(
      Network.request({ url: '/api/library/batch-delete', method: 'POST', data: { ids }, header: authHeaders() }),
    ),
    'lib',
  )
}

/** 重命名资料库条目（思傅 2026-10-24） */
export function renameLibraryDoc(id: string, name: string) {
  return invalidateAfter(
    unwrap<{ id: string; name: string }>(
      Network.request({ url: `/api/library/${id}`, method: 'PATCH', data: { name }, header: authHeaders() }),
    ),
    'lib',
  )
}

/**
 * 更新资料库条目（思傅 2026-10-24：重命名 + 归属学科二合一）。
 * subject_id 传 null = 未分类；只传需要改的字段即可。
 */
export function updateLibraryDoc(id: string, patch: { name?: string; subject_id?: string | null }) {
  return invalidateAfter(
    unwrap<{ id: string; name: string; subject_id: string | null }>(
      Network.request({ url: `/api/library/${id}`, method: 'PATCH', data: patch, header: authHeaders() }),
    ),
    'lib',
  )
}

// ============================================================
// 首页概览
// ============================================================
export function fetchOverview() {
  return unwrap<Overview>(
    Network.request({ url: '/api/timeline/overview', method: 'GET', header: authHeaders() }),
  )
}

// ============================================================
// 存储配额（策略 6）
// ============================================================

export interface StorageUsage {
  used_bytes: number
  used_count: number
  quota_bytes: number
  quota_count: number
  tier: string
  pct: number
}

/** 当前存储用量与档位；失败返回 null（前端降级为不展示，不阻断页面） */
export async function fetchStorageUsage(): Promise<StorageUsage | null> {
  try {
    return await unwrap<StorageUsage>(
      Network.request({ url: '/api/quota/usage', method: 'GET', header: authHeaders() }),
    )
  } catch {
    return null
  }
}

/** 把字节格式化成人类可读（MB/GB） */
export function formatBytes(bytes: number): string {
  const b = Number(bytes) || 0
  if (b >= 1024 * 1024 * 1024) return `${(b / 1024 / 1024 / 1024).toFixed(1)} GB`
  if (b >= 1024 * 1024) return `${(b / 1024 / 1024).toFixed(0)} MB`
  return `${Math.round(b / 1024)} KB`
}

// ============================================================
// OCR 识别
// ============================================================
export interface RecognizeResult {
  question_content: string
  wrong_answer: string
  answer_content: string
  solution: string
  source: string
  has_answer: boolean
  question_image_keys?: string[]
  /** LLM 自动识别出的学科名称（中文，可能不规范），用于自动归类 */
  subject?: string
  /** 层级：1=大题/父题，2=小题/子题 */
  level?: number
  /** 所属父题下标；顶层为 null */
  parent_index?: number | null
  /** 所属大题的完整题干（子题已自动携带/前置到 question_content） */
  stem?: string
  /** 答题卡/答案图 file_key（与题面图区分） */
  answer_image_keys?: string[]
  /** P2：该题在题面页上的像素框（叠加视图 + 用户改框基线） */
  box?: { x0: number; y0: number; x1: number; y1: number }
  /** D-283 / P-124（多图/多页）：该题框所在页下标（0 起，对应返回的 pages[i]）；单图缺省 0 */
  page_index?: number
  /**
   * D-293：跨栏/跨页题的分段框（按阅读顺序；坐标属各自 page_index；单段题不下发）。
   */
  box_segments?: Array<{ x0: number; y0: number; x1: number; y1: number; page_index?: number }>
  /** P2：系统判定（wrong=错题；叠加视图颜色编码） */
  verdict?: 'wrong' | 'correct' | 'blank' | 'unknown'
  /** P1：规范题号标签（如 "预习案·Ⅱ.汉译英 18"） */
  question_label?: string
  /** D-155 / P1：出卷定档（inline=文字+原位图 / whole=整题图 / none=纯文字） */
  figure_mode?: 'inline' | 'whole' | 'none'
  /** D-155 / P1：只裁图形本身的内嵌图，与题干 [图N] 按 slot 对应 */
  question_inline_figures?: Array<{
    slot: number
    file_key: string
    width?: number
    height?: number
    kind?: 'figure' | 'formula'
  }>
  /** D-155 / P2：首次识别原文快照（不被编辑覆盖，可一键恢复） */
  raw_ocr_text?: string
}

function normalizeItem(raw: RecognizeResult): RecognizeResult {
  return {
    question_content: raw.question_content || '',
    wrong_answer: raw.wrong_answer || '',
    answer_content: raw.answer_content || '',
    solution: raw.solution || '',
    source: raw.source || '',
    has_answer: !!raw.answer_content,
    question_image_keys: raw.question_image_keys || [],
    /** 切块流程：每道错题块都自带其答案图 key（按题号关联后的结果） */
    answer_image_keys: raw.answer_image_keys || [],
    subject: raw.subject || '',
    level: typeof raw.level === 'number' ? raw.level : 1,
    parent_index: raw.parent_index ?? null,
    stem: raw.stem || '',
    box: raw.box,
    page_index: typeof raw.page_index === 'number' ? raw.page_index : undefined,
    box_segments: Array.isArray(raw.box_segments) ? raw.box_segments : undefined,
    verdict: raw.verdict,
    question_label: raw.question_label,
    figure_mode: raw.figure_mode,
    question_inline_figures: raw.question_inline_figures,
    raw_ocr_text: raw.raw_ocr_text,
  }
}

// 整卷识别：上传图片，返回结构化题目
export async function recognizePaper(filePath: string, subjectId: string) {
  const { key } = await uploadFile(filePath)
  const data = await unwrapResponse<{ items: RecognizeResult[] }>(
    Network.request({
      url: '/api/ocr/recognize-exam',
      method: 'POST',
      data: { subject_id: subjectId, image_keys: [key] },
      header: authHeaders(),
    }),
  )
  const items = (data?.items || []).map(normalizeItem)
  if (items.length === 0) {
    throw new Error('未识别到题目，请确认图片清晰、内容为题目，或裁剪后重试')
  }
  // D-278（思傅 2026-12-18 平板新用户实测报障）：整卷识别只回文字，后端对
  // `question_image_keys` 恒返回空数组 ⇒ 「存入收件箱」后只有题干、没有原图，
  // 详情页「＋ 从题面图裁图」会报「本题没有题面图」，后续没法从原图裁插图。
  // 题面图就是本次上传的这张图（已含裁剪/灰度等编辑结果）；仅在后端未给 key 时补。
  return attachSourceImageKeys(items, key)
}

// D-281 / P-122：「自动分题」页专用 —— 与 recognizePaper 同一识别接口，但带回
// 页面尺寸 page（单图本地结构化时后端同趟下发）与来源图 key/url（供叠加框定位与「裁出本题题图」）。
// D-283 / P-124（多图/多页 R5）：可一次传多张图；后端回 pages[]（每页尺寸）+ items[].page_index，
// 前端按上传顺序保留 sourceKeys / sourceUrls（下标 = page_index）。
/** D-294：自动分题同趟下发的 OCR 文本行（页像素框；供调框/手动补题后按框重划隐藏文字） */
export interface AutoSplitRegion {
  text: string
  box: { x0: number; y0: number; x1: number; y1: number }
  page_index: number
}

export interface AutoSplitResult {
  items: RecognizeResult[]
  /** D-294：OCR 文本行（可能为空数组；缺省不改变框与文字行为） */
  regions: AutoSplitRegion[]
  /** 单图页尺寸（仅单图识别时携带） */
  page?: { w: number; h: number }
  /** 多图每页尺寸（下标 = page_index；仅多图且每页尺寸齐全时携带） */
  pages?: Array<{ w: number; h: number }>
  /** 单图来源（兼容旧调用方；多图时为第 0 页） */
  sourceKey: string
  sourceUrl: string
  /** 全部上传来源（下标 = page_index） */
  sourceKeys: string[]
  sourceUrls: string[]
}

export async function recognizeAutoSplit(fileOrFiles: string | string[], subjectId: string): Promise<AutoSplitResult> {
  const files = (Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles]).filter((f) => !!f)
  if (!files.length) throw new Error('请先拍照或选择图片')
  // 多图：串行上传，按上传顺序作为 page_index 对应的来源页
  const ups: Array<{ key: string; url: string }> = []
  for (const f of files) {
    const up = await uploadFile(f)
    ups.push({ key: up.key, url: up.url })
  }
  const keys = ups.map((u) => u.key)
  const urls = ups.map((u) => u.url)
  const data = await unwrapResponse<{
    items: RecognizeResult[]
    page?: { w: number; h: number }
    pages?: Array<{ w: number; h: number }>
    regions?: unknown
  }>(
    Network.request({
      url: '/api/ocr/recognize-exam',
      method: 'POST',
      data: { subject_id: subjectId, image_keys: keys },
      header: authHeaders(),
    }),
  )
  const items = (data?.items || []).map(normalizeItem)
  if (items.length === 0) {
    throw new Error('未识别到题目，请确认图片清晰、内容为题目，或裁剪后重试')
  }
  const toDim = (p: unknown): { w: number; h: number } | undefined => {
    const o = p as { w?: unknown; h?: unknown } | null
    return o && Number(o.w) > 0 && Number(o.h) > 0 ? { w: Number(o.w), h: Number(o.h) } : undefined
  }
  const page = toDim(data?.page)
  const rawPages = Array.isArray(data?.pages) ? data.pages.map(toDim) : []
  const pages = rawPages.length === ups.length && rawPages.every(Boolean)
    ? (rawPages as Array<{ w: number; h: number }>)
    : undefined
  // D-283 口径沿用：未裁出本题题图前，题面图默认挂本次上传的来源图；多图按 page_index 各挂各页
  const withKeys = pages ? attachSourceImageKeys(items, keys) : attachSourceImageKeys(items, ups[0].key)
  // D-284：自动分题按框归并 —— 同一框（含大题与小题）合并为一个 item、丢掉无框短噪点，
  // 让「识别结果 N 题」与框/序号一一对应（快速录入走 recognizePaper，不受影响）。
  // D-294：OCR 文本行（region 中心点落在用户框内即归本题；这里只做形状校验，空/异常给空数组）
  const regions: AutoSplitRegion[] = Array.isArray(data?.regions)
    ? (data!.regions as Array<Record<string, unknown>>)
        .map((r) => {
          const b = (r?.box && typeof r.box === 'object' ? r.box : null) as Record<string, unknown> | null
          if (!r || typeof r.text !== 'string' || !b) return null
          const x0 = Number(b.x0); const y0 = Number(b.y0); const x1 = Number(b.x1); const y1 = Number(b.y1)
          if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) return null
          const text = r.text.trim()
          if (!text) return null
          const pi = Number(r.page_index ?? 0)
          return { text, box: { x0, y0, x1, y1 }, page_index: Number.isFinite(pi) && pi >= 0 ? Math.floor(pi) : 0 }
        })
        .filter((v): v is AutoSplitRegion => !!v)
    : []
  const collapsed = collapseAutoSplitItems(withKeys)
  return {
    items: collapsed,
    regions,
    page,
    pages,
    sourceKeys: keys,
    sourceUrls: urls,
    sourceKey: ups[0].key,
    sourceUrl: ups[0].url,
  }
}

// 题目/答案分传：题目图（带红笔批改）+ 答案图，切块→逐块识别→按题号关联成多道题
//
// ⚠️ 已切到新的 /api/image/extract-wrong 接口（落实"切块 + 逐块识别"原始意图）：
//   后端先本地切块（红笔锚定，allowVlm=false）、再对每块单独跑本地 OCR 侧车，
//   返回的是"切出的题块图 key + 该区域 OCR 文本"（而非整图），并回传每题的 answer_image_keys。
// P2：响应另带 blocks（全部系统题块，供叠加视图）/page（页尺寸）/question_url（改框重切源）。
export async function recognizeSeparate(questionFile: string, answerFile: string) {
  const [q, a] = await Promise.all([uploadFile(questionFile), uploadFile(answerFile)])
  const data = await unwrapResponse<{
    items: RecognizeResult[]
    answer_image_keys?: string[]
    unmatched_questions?: string[]
    blocks?: WrongBlockSummary[]
    page?: { w: number; h: number }
    question_url?: string
    page_text?: PageTextSegment[]
  }>(
    Network.request({
      url: '/api/image/extract-wrong',
      method: 'POST',
      data: { image_url: q.url, answer_image_keys: [a.key] },
      header: authHeaders(),
    }),
  )
  const items = (data?.items || []).map(normalizeItem)
  if (!items.length || !items.some((it) => it.question_content)) {
    throw new Error('未能从图片中切出错题区域，请确认图片清晰、有红笔批改痕迹')
  }
  return {
    matched: items,
    unmatched_questions: data?.unmatched_questions || [],
    answer_image_keys: data?.answer_image_keys || [a.key],
    blocks: data?.blocks || [],
    page: data?.page || { w: 0, h: 0 },
    question_url: data?.question_url || q.url,
    page_text: data?.page_text || [],
  }
}

/** P2：系统切出的题块摘要（叠加视图渲染 + 改框基线） */
export interface WrongBlockSummary {
  id: number
  box: { x0: number; y0: number; x1: number; y1: number }
  verdict: 'wrong' | 'correct' | 'blank' | 'unknown'
  question_label?: string
}

/**
 * OCR 文本片段（一个**段落**，不是一行）。
 * 分段在后端完成：精准走 PP-StructureV3 版面块，快速走行级递归 XY-Cut（见 ocr-segment.ts）。
 */
export interface PageTextSegment {
  text: string
  box: { x0: number; y0: number; x1: number; y1: number }
  /** 所属栏索引（0 起；单栏页恒 0） */
  col: number
  /** 段落语义类型 */
  kind?: 'text' | 'title' | 'table' | 'formula' | 'other'
  /** 本段由几行合并而来（1 = 单行） */
  lines?: number
  /** 分段来源：layout=引擎版面块｜xycut=行级 XY-Cut */
  source?: 'layout' | 'xycut'
}

/**
 * P-031 r4：版面分析给出的图形块（图/图表外接框）。
 *
 * ⚠️ **图上没有文字**：文字分段里一块几何图等于空白，所以「按题号定位」只看文字时
 *    必然把图切在外面（真机第 20 题的平行四边形下半截就是这样丢的）。
 *    `label` 是图注（`第N题图`）声明的归属题号；无图注时为 null，只能按 y 区间归。
 */
export interface PageFigure {
  box: { x0: number; y0: number; x1: number; y1: number }
  label: number | null
}

/** P2：用户改框后的重切重识（与 extract-wrong 同链路，保存以用户框为准） */
export async function recropWrongBlock(params: {
  image_url: string
  box: { x0: number; y0: number; x1: number; y1: number }
  system_box?: { x0: number; y0: number; x1: number; y1: number }
  question_label?: string
  answer_content?: string
  answer_image_keys?: string[]
}) {
  const data = await unwrapResponse<{
    item: RecognizeResult
    box: { x0: number; y0: number; x1: number; y1: number }
    feedback?: { iou: number; area_delta_pct: number; offset: { dx: number; dy: number } }
  }>(
    Network.request({
      url: '/api/image/extract-wrong-recrop',
      method: 'POST',
      data: params,
      header: authHeaders(),
    }),
  )
  return {
    item: normalizeItem(data.item),
    box: data.box,
    feedback: data.feedback,
  }
}

/** P-032：后端高分直裁已入库的结果（与 uploadImage 返回兼容，调用方直接用、不再二次上传） */
export interface CropUploaded {
  key: string
  url: string
  thumb_key?: string
  thumb_url?: string
}

/**
 * P-032：后端高分直裁。只传来源图 URL + 归一化框，后端从原始高分图用 sharp 裁，
 * 绕开微信 Canvas 2D 的 1365px 硬墙。返回与 uploadImage 兼容的 {key,url,thumb_*}，
 * 调用方可直接当「已上传」结果用（无需再 uploadImage 二次上传）。
 */
export async function cropBoxHighRes(params: {
  /** 单框裁剪的来源图 URL；分段裁剪（segments）时可省略 */
  image_url?: string
  /** 单框裁剪的归一化框；分段裁剪（segments）时可省略 */
  box?: { x: number; y: number; w: number; h: number }
  rotation?: number
  /**
   * D-293：跨栏/跨页题的分段裁剪。按数组顺序逐段裁出，后端纵向拼接为一张图；
   * 每段可带自己的 image_url（多页分数来自各页来源图），缺省回退外层 image_url。
   */
  segments?: Array<{
    image_url?: string
    box: { x: number; y: number; w: number; h: number }
    rotation?: number
  }>
  /** D-282（R8）：true = 临时对象（未保存 24h 回收），保存题目时后端自动转正；缺省沿用正式入库 */
  temp?: boolean
}): Promise<CropUploaded & { width: number; height: number }> {
  const data = await unwrapResponse<CropUploaded & { width: number; height: number }>(
    Network.request({
      url: '/api/image/crop-box',
      method: 'POST',
      data: params,
      header: authHeaders(),
    }),
  )
  return data
}

// 文档导入识别
/**
 * 文档（多页 PDF / Word / TXT）识别。
 *
 * ⚠️ GK-23-21：原先走**同步** `/api/ocr/recognize-doc` + `withTimeout(240s)`。
 *    那是自欺——微信 `wx.request` 的超时上限就是 60s，写 240s 请求照样在 60s 被掐断，
 *    所以「多页 PDF 必失败」不是后端慢，是**这条链路从设计上就跑不完**。
 *    现在与精准 OCR 一样走 `POST /api/jobs` 202 + 轮询，每次请求都是毫秒级。
 */
export async function recognizeDocument(
  filePath: string,
  subjectId: string,
  opts?: { shouldAbort?: () => boolean; onProgress?: (info: { stage: string; waitedMs: number }) => void },
) {
  const { url } = await uploadFile(filePath)
  const data = await runJob<{ items: RecognizeResult[]; rawText?: string }>(
    'doc-recognize',
    // subject_id 后端 recognizeDoc 不消费（归类由用户在结果页选），保留字段只为兼容旧报文
    { file_url: url, subject_id: subjectId },
    {
      ...(opts?.onProgress ? { onProgress: opts.onProgress } : {}),
      ...(opts?.shouldAbort ? { shouldAbort: opts.shouldAbort } : {}),
    },
  )
  const items = (data?.items || []).map(normalizeItem)
  if (items.length === 0) {
    throw new Error('未识别到题目，请确认文档内容为文字（扫描件 PDF 请用「快速录入」）')
  }
  return items
}

// 直接用对象存储 URL 走整卷识别（供资料图片复用）
export async function recognizePaperByUrl(url: string, subjectId: string) {
  const data = await unwrapResponse<{ items: RecognizeResult[] }>(
    Network.request({
      url: '/api/ocr/recognize-exam-url',
      method: 'POST',
      data: { subject_id: subjectId, urls: [url] },
      header: authHeaders(),
    }),
  )
  const items = (data?.items || []).map(normalizeItem)
  if (items.length === 0) throw new Error('未识别到题目，请确认素材内容清晰')
  return items
}

// 直接用对象存储 URL 走文档识别
export async function recognizeDocumentByUrl(
  url: string,
  subjectId: string,
  opts?: { shouldAbort?: () => boolean; onProgress?: (info: { stage: string; waitedMs: number }) => void },
) {
  // 同上（GK-23-21）：同步端点必撞 60s 天花板，改异步任务
  const data = await runJob<{ items: RecognizeResult[]; rawText?: string }>(
    'doc-recognize',
    { file_url: url, subject_id: subjectId },
    {
      ...(opts?.onProgress ? { onProgress: opts.onProgress } : {}),
      ...(opts?.shouldAbort ? { shouldAbort: opts.shouldAbort } : {}),
    },
  )
  const items = (data?.items || []).map(normalizeItem)
  if (items.length === 0) throw new Error('未识别到题目，请确认文档内容为文字')
  return items
}

/**
 * 把「识别结果」直接导出为一个 Word 文档。
 * 后端生成 docx → 上传存储 → 写入 documents 记录（复习本 →「我的文档」可见），返回可直接打开的地址。
 */
export async function exportRecognizedDocx(
  items: Array<RecognizeResult & { images?: string[] }>,
  title?: string,
) {
  const data = await unwrapResponse<{ url: string; file_key: string; title: string }>(
    Network.request({
      url: '/api/ocr/export-docx',
      method: 'POST',
      data: { items, title: title || '' },
      header: authHeaders(),
    }),
  )
  return data
}

// ---------- #150 人工辅助错题整理（OCR 文本栏 + 粘贴栏） ----------

/**
 * 全页 OCR 文本栏：摆正 + 全页 OCR + 阅读序平铺。
 * 不做红笔检测/切块——文本供用户在右侧栏复制，粘进底部粘贴栏。
 * 返回摆正后的页面图 URL：前端展示与「页内裁剪」都用它（与 OCR 同一坐标系）。
 * @param mode fast=快速（RapidOCR 1~3s/页）| precise=精准（PaddleOCR 全链路 15~20s/页，默认）
 */
/**
 * P-031：把 PDF 逐页渲染成图片 URL（含纯文字层页面）。
 * 供「错题提取 · 按题号裁剪」——只有拿到页图，才能在该页跑 OCR 拿段落框、再按框裁图。
 * Word/TXT 没有页概念（零 LO 提取），后端直接 400 并提示改用 PDF 或图片。
 */
export async function fetchDocPages(fileUrl: string, maxPages = 10, startPage = 0) {
  const res = await unwrap<{
    page_count: number
    pages: { index: number; url: string; width: number; height: number }[]
  }>(
    Network.request({
      url: '/api/ocr/doc-pages',
      method: 'POST',
      // startPage 是 0 基源文件页号；后端据此只渲染增量页（D-087）
      data: { file_url: fileUrl, max_pages: maxPages, start_page: startPage },
      header: authHeaders(),
    }),
  )
  /**
   * 🔴 页码基准收口（思傅 2026-11-18，D-086）：后端 `ocr-engine/pdf_tool.py:84`
   *   返回的 `index` 是 **0 基**（`{"index": i}`，i 从 0 起），而界面一律按
   *   「第 1 页」给人看。之前各调用点自己写 `p.index || i + 1`——0 是假值 ⇒
   *   第 1 页被兜成 1、第 2 页（index=1）原样取 1，于是列表里出现**两个「第 1 页」**，
   *   后面整体错位一位。不是微信 showActionSheet 的问题，是我们混了两个基准。
   *
   * 唯一真相：这里 +1 一次，前端所有 `index` 都当 1 基页码用（含 locate 命中表的 key）。
   * 页面被跳过（无图页 `continue`）时页码仍取自源文件，不会因为数组下标而错位。
   */
  return {
    ...res,
    pages: (res.pages || []).map((p) => ({ ...p, index: Number(p.index) + 1 })),
  }
}

/**
 * D-235：OCR 页级降级提示（与后端 `ImageNotice` 同口径）。
 *
 * ⭐ 为什么单列一个类型：`ocr-page` 的返回体没有 `debug` 对象，notice 直接放在顶层。
 *   后端只会在**确实发生降级**（如 UVDoc 摆正失败已重试仍不成）时下发，
 *   前端收到就必须弹窗说清「哪一步没成、结果可能怎么不完整、下一步做什么」。
 */
export interface OcrPageNotice {
  level: 'info' | 'warn'
  title: string
  message: string
}

export async function ocrPage(
  imageUrl: string,
  mode: 'fast' | 'precise' = 'precise',
  opts?: {
    /**
     * 是否先几何摆正，默认 true（整页拍照图需要）。
     * ⭐「先裁剪 → 再对裁剪图 OCR」必须传 false：裁剪图已是正矩形，
     *    再摆正只会二次透视把小图拉塌（历史故障：识别后图被换成 37×39 裂图）。
     */
    rectify?: boolean
    /** 进度回调（仅精准模式有：该模式慢到必须给用户反馈） */
    onProgress?: (info: { stage: string; waitedMs: number }) => void
    /** 取消探针（页面卸载时置为 true，立刻停止轮询；见 services/jobs.ts GK-23-19） */
    shouldAbort?: () => boolean
  },
) {
  const params = { image_url: imageUrl, mode, rectify: opts?.rectify !== false }

  // ⚠️ 精准模式走**异步任务**：全链路（摆正 ~17s + PP-StructureV3 ~50s）实测 ~67s，
  //    而微信 request 的超时上限就是 60s —— 同步请求在小程序端**必然**被掐断，
  //    与网络好坏无关（OPS-18 `R-上线-01`）。改成「提交 + 轮询」后每次请求都是毫秒级。
  const data = mode === 'precise'
    ? await runJob<{
        page: { w: number; h: number }
        page_text: PageTextSegment[]
        page_figures?: PageFigure[]
        image_url: string
        orient_suspect?: boolean
        rectify_failed?: boolean
        notice?: OcrPageNotice
      }>('ocr-page', params, {
        ...(opts?.onProgress ? { onProgress: opts.onProgress } : {}),
        ...(opts?.shouldAbort ? { shouldAbort: opts.shouldAbort } : {}),
      })
    : await unwrapResponse<{
        page: { w: number; h: number }
        page_text: PageTextSegment[]
        page_figures?: PageFigure[]
        image_url: string
        orient_suspect?: boolean
        rectify_failed?: boolean
        notice?: OcrPageNotice
      }>(
        Network.request({
          url: '/api/image/ocr-page',
          method: 'POST',
          data: params,
          header: authHeaders(),
          // 快速模式 1~3s/页；上限写 55s —— 必须 **小于 60s**，
          // 写再大也不会生效（微信的默认是 60s，最大值也是 60s）
          timeout: 55000,
        }),
      )

  return {
    page: data?.page || { w: 0, h: 0 },
    page_text: data?.page_text || [],
    // 快速模式恒为空（RapidOCR 没版面能力）；拿不到就是空数组，调用方必须按空降级
    page_figures: data?.page_figures || [],
    image_url: data?.image_url || imageUrl,
    orient_suspect: data?.orient_suspect === true,
    // 🔴 D-235：摆正失败（已重试）⇒ 结果可能缺行。调用方**必须**展示 notice，
    //  ⛔ 不许当成功静默返回（这正是「识别突然缺了中段却毫无提示」的修复点）。
    rectify_failed: data?.rectify_failed === true,
    notice: data?.notice,
  }
}

/** 粘贴栏条目：文本 + 手动裁剪的错题图片 URL 列表 */
export interface BoardExportItem {
  question_content: string
  images?: string[]
}

/**
 * 预热 OCR 侧车（D-079）。`POST /api/image/ocr-warmup`
 *
 * 为什么需要：侧车空闲 15 分钟会被回收，下次冷启动要 `systemctl start` + **探针预热约 15s**
 * （`/healthz` 200 ≠ 模型就绪，首次 `/ppsv3` 才加载模型）。这段成本若算进识别请求，
 * 会顶到微信 60s 上限 ⇒ 表现为「识别失败」，而侧车其实刚起来——用户换个入口再点又成功了
 * （思傅 2026-11-17 实测：直接识别失败、按题号提取却能拉起侧车）。
 *
 * 用法：
 *  - 进页面先 `void warmupOcr().catch(() => {})` 后台烘热（不挡用户）；
 *  - 点识别前 `await warmupQuiet()`（已热则立即返回）。
 *
 * 结果按 10 分钟 TTL 缓存：侧车空闲回收窗口是 15 分钟，10 分钟后允许重新预热，
 * 避免「一次预热过就再也不管」，也避免每点一次都打一次启动检查。
 */
const OCR_WARM_TTL_MS = 10 * 60 * 1000
let ocrWarmPromise: Promise<{ ready: boolean; disabled: boolean; sleeping: boolean; elapsedMs: number }> | null = null
let ocrWarmAt = 0

export function warmupOcr(): Promise<{ ready: boolean; disabled: boolean; sleeping: boolean; elapsedMs: number }> {
  if (ocrWarmPromise && Date.now() - ocrWarmAt < OCR_WARM_TTL_MS) return ocrWarmPromise
  ocrWarmAt = Date.now()
  ocrWarmPromise = unwrapResponse<{ ready: boolean; disabled: boolean; sleeping: boolean; elapsedMs: number }>(
    Network.request({
      url: '/api/image/ocr-warmup',
      method: 'POST',
      data: {},
      header: authHeaders(),
      // 服务端预热上限 45s；这里留到 55s（必须 < 60s，微信 request 硬上限）
      timeout: 55000,
    }),
  ).catch((e) => {
    // 失败不缓存：下次仍要能重试（否则一次网络抖动就永久放弃预热）
    ocrWarmPromise = null
    ocrWarmAt = 0
    throw e
  })
  return ocrWarmPromise
}

/**
 * 预热但**永不抛错**：识别入口统一先 await 它。
 * 预热失败不该挡住识别本身（侧车也可能已被别处拉起来），交给真正的请求去判定。
 */
export async function warmupQuiet(): Promise<void> {
  try {
    await warmupOcr()
  } catch {
    /* ignore */
  }
}

/**
 * 粘贴栏导出 Word（#150）：与 exportRecognizedDocx 同一端点，
 * items 带 images 时服务端把裁剪图嵌入 docx（题干之后，宽度自适应）。
 */
export async function exportBoardDocx(items: BoardExportItem[], title?: string) {
  const data = await unwrapResponse<{ url: string; file_key: string; title: string }>(
    Network.request({
      url: '/api/ocr/export-docx',
      method: 'POST',
      data: { items, title: title || '' },
      header: authHeaders(),
    }),
  )
  return data
}

// ============================================================
// 联网搜题
// ============================================================
/**
 * 联网搜题（AI 解题）。
 *
 * ⚠️ 走**异步任务**：联网检索 + 大模型实测 60~90s，超过微信 request 的 60s
 *    超时天花板（OPS-18 `R-上线-01`）。
 *
 * ⚠️ 返回字段以**后端为准**：`answer_content` / `solution` / `references`。
 *    旧签名写的是 `answer`（前端从未有调用方，故未被发现），已一并订正。
 */
export function searchSolution(question: string) {
  return runJob<{ answer_content: string; solution: string; references: { title: string; url: string; site_name?: string }[] }>(
    'search-solve',
    { question_content: question },
  )
}

// ============================================================
// 题目答案：联网搜答案（思傅 2026-10-21）
// ============================================================

/**
 * P-015 / D-018：参考例题（题目不完全一致、但解题思路可借鉴的库内原题）。
 * 与后端 `server/src/shared/question-reference.ts` 的 ReferenceExample 字段对齐；
 * 按项目惯例不跨端 import。🔴 stem 与 solution 来自同一道题，绝不拼接。
 */
export interface ReferenceExample {
  stem: string
  solution: string
  sourceId: string
  sourceName: string
  objectIndex: number
  label: string
  charStart: number
  charEnd: number
  sharedSignals: string[]
  solutionChars: number
  /**
   * P-017 / D-020：原题快照（含图形与公式）的公开 URL。
   * 缺失 = 这道题没有快照（转换失败 / 题干定位不到），前端不得用别的题顶替。
   */
  figureUrl?: string
  figureWidth?: number
  figureHeight?: number
  figurePage?: number
  /**
   * P-018 / D-021：题干**原位**图片（公式 / 几何图），按 `charOffset` 升序。
   * 与 `figureUrl`（整题块级快照）不同：这些图要按偏移插回题干文字中间。
   * 🔴 缺失 = 这道题没抠到图，按纯文本渲染；**不得拿相邻题目的图顶替**。
   */
  inlineFigures?: InlineFigure[]
}

/** P-018 / D-021：题干原位图片（与后端 `question-reference.ts` 对齐，不跨端 import）。 */
export interface InlineFigure {
  /** 相对 `stem` 的 UTF-16 索引：`stem.slice(0, charOffset)` + 图 + `stem.slice(charOffset)` */
  charOffset: number
  /** formula＝行内公式；figure＝几何图/图片 */
  kind: 'formula' | 'figure'
  url: string
  width: number
  height: number
}

/** 联网搜答案的返回（与后端 answer-search.service 对齐） */
export interface AnswerSearchResult {
  /**
   * search = 联网检索到真实来源；netdisk = 命中百度网盘里的自有资料（先于 kb）；
   * kb = 来自资料库；llm = 无检索、纯模型推理；none = 都不可用
   */
  source: 'search' | 'netdisk' | 'kb' | 'llm' | 'none'
  /**
   * P-006 / D-009：原题判定档位（mode=kb 的 netdisk/kb 结果才会带）。
   *  - exact = 找到了这道题 + 定位到答案/解析段 ⇒ 可采纳
   *  - topic = 只找到同主题资料 ⇒ answer 为空、禁止采纳
   *  - none  = 什么都没找到 ⇒ 不渲染结果卡片
   * ⚠️ 只有显式 topic/none 才拦；字段缺失（联网搜题 / AI 解题 / 老缓存）沿用原逻辑。
   */
  match_level?: 'exact' | 'topic' | 'none'
  /** 是否经过核实（检索类=true；纯模型推理=false） */
  verified: boolean
  answer: string
  solution: string
  /** 参考来源；知识库条目没有外链，url 为空（不提供复制） */
  refs: { title: string; url?: string }[]
  confidence: number
  note?: string
  cached?: boolean
  /**
   * P-009 / D-012：exact 的来源位置（出自哪份资料、第几题、原文哪一段）。
   * 只在 match_level='exact' 时出现；topic / none 一律不带。后端字段同名，
   * 前端当前只在 note 里展示题号，结构化字段留给后续「跳原文定位」。
   */
  source_location?: {
    source_id?: string
    source_name?: string
    object_index: number
    label: string
    char_start: number
    char_end: number
  }
  /**
   * P-015 / D-018：没有找到原题答案时，可借鉴解题思路的库内例题。
   * 🔴 只作展示：answer 仍为空、verified 仍为 false、不提供「采纳」。
   *    展示前必须先渲染 reference_disclaimer（缺失时用前端镜像兜底）。
   */
  references?: ReferenceExample[]
  reference_disclaimer?: string
}

/**
 * 为指定题目获取答案。
 *
 * ⚠️ 本接口**不写库** —— 只返回候选答案，用户点「采纳」后才由调用方写入，
 *    杜绝模型幻觉答案静默污染题库（设计方案 §2.3 安全阀）。
 *
 * mode（思傅 2026-10-23 拆分）：
 *   'search' = 联网搜题：只做真实网络检索，直接给来源摘要+链接，不喂给 AI
 *   'kb'     = 资料库：只检索运营者公共资料库（秒级），不喂给 AI
 *   'ai'     = AI 解题：只做模型推理，不检索，明确标注未联网核实
 */
export function searchAnswer(
  itemId: string,
  force = false,
  mode: 'search' | 'ai' | 'kb' = 'search',
  opts?: {
    onProgress?: (info: { stage: string; waitedMs: number }) => void
    /** 取消探针（组件卸载时置 true，立刻停止轮询；见 services/jobs.ts GK-23-19） */
    shouldAbort?: () => boolean
  },
) {
  // ⚠️ 走**异步任务**：扣子联网搜端到端实测 110~135s（bot 跑检索插件 ~100~115s
  //    + 提炼 ~10~60s），而微信 request 超时上限就是 60s —— 同步请求在真机上
  //    **从来就没成功过**（OPS-18 `R-上线-01`）。改成提交 + 轮询后每次请求毫秒级。
  return runJob<AnswerSearchResult>(
    'answer-search',
    { item_id: itemId, force, mode },
    {
      ...(opts?.onProgress ? { onProgress: opts.onProgress } : {}),
      ...(opts?.shouldAbort ? { shouldAbort: opts.shouldAbort } : {}),
    },
  )
}

/** 采纳搜到的答案：写入题目（带来源标记与参考链接） */
export function adoptAnswer(
  itemId: string,
  payload: { answer: string; solution?: string; refs?: { title: string; url?: string }[]; source: AnswerSource | 'mixed' },
) {
  return updateQuestion(itemId, {
    answer_content: payload.answer,
    solution: payload.solution,
    status: payload.answer ? 'answered' : 'pending',
    answer_source: payload.source,
    answer_refs: payload.refs,
    answer_searched_at: new Date().toISOString(),
  })
}

/** 保存答案附件（图片 / 文档 / 文本），与题目同记录存储 */
export function saveAnswerAttachments(itemId: string, attachments: AnswerAttachment[]) {
  return updateQuestion(itemId, {
    answer_attachments: attachments,
    answer_source: 'manual',
    answer_searched_at: new Date().toISOString(),
  })
}

/**
 * 一次性保存答案的**全部字段**（文本 + 附件 + 来源 + 参考链接）。
 *
 * 为什么必须一次调用：后端 `content` 是按字段合并的，分开调用虽不会互相清掉，
 * 但两次写之间用户若改了别的字段（如题干）会被其中一次覆盖，且多一次往返。
 * 统一入口既安全又少一个请求。
 */
export function saveAnswer(
  itemId: string,
  payload: {
    answer?: string
    solution?: string
    attachments?: AnswerAttachment[]
    source?: AnswerSource | 'mixed'
    refs?: { title: string; url?: string }[]
  },
) {
  return updateQuestion(itemId, {
    answer_content: payload.answer,
    solution: payload.solution,
    // ⚠️ 只在确实传了文本答案时才按文本改 status；若这次只加图片附件，
    //    也要把 pending 翻成 answered——否则列表一直挂「待找答案」（D-087）。
    //    附件被清空且不传文本时保持原 status 不动（不动存量文本的已答状态）。
    status: payload.answer !== undefined
      ? (payload.answer ? 'answered' : 'pending')
      : (payload.attachments || []).some((a) => !!(a?.file_key || a?.url)) ? 'answered' : undefined,
    answer_attachments: payload.attachments,
    answer_source: payload.source,
    answer_refs: payload.refs,
    answer_searched_at: new Date().toISOString(),
  })
}

// ============================================================
// 文档导出 / 汇总
// ============================================================
export interface ExportParams {
  subject_id?: string
  start_date?: string
  end_date?: string
  title?: string
  include_mastered?: boolean
  /** 指定题目 id 白名单（详情页「导出打印」只导本题）；提供时后端忽略学科/时间/掌握筛选 */
  ids?: string[]
  /**
   * true = 答疑解惑（含答案/解析）；**不传 = 打印练习卷（不含答案）**。
   * ⚠️ 2026-10-28 起与 combineToPdf 一致：默认不含答案（旧默认是含答案）。
   */
  include_answers?: boolean
  /**
   * P-036 D1：导出格式。pdf=逐题清晰版式；docx=富文本汇总；不传=docx（兼容）。
   */
  format?: 'pdf' | 'docx'
}

export function exportDocument(params: ExportParams) {
  return invalidateAfter(
    unwrap<{ url: string; file_key: string; title: string }>(
      Network.request({ url: '/api/document/export', method: 'POST', data: params, header: authHeaders() }),
    ),
    'doc',
  )
}

export function fetchDocuments(opts: {
  type?: string; keyword?: string; page?: number; pageSize?: number
  /** P-036 D2：学科筛选；'mixed'/'none' 为虚拟值 */
  subjectId?: string
  /** P-036 D2：文件夹筛选；'root'/'null'=未归类 */
  folderId?: string
} = {}) {
  const { type, keyword, page = 1, pageSize = 30, subjectId, folderId } = opts
  const data: Record<string, unknown> = {}
  if (type) data.type = type
  if (keyword) data.keyword = keyword
  if (subjectId) data.subject_id = subjectId
  if (folderId) data.folder_id = folderId
  data.page = page
  data.page_size = pageSize
  return unwrap<{ total: number; list: DocItem[] }>(
    Network.request({ url: '/api/documents', method: 'GET', data, header: authHeaders() }),
  )
}

export function batchDeleteDocuments(ids: string[]) {
  return invalidateAfter(
    unwrap<{ removed: number }>(
      Network.request({ url: '/api/documents/batch-delete', method: 'POST', data: { ids }, header: authHeaders() }),
    ),
    'doc',
  )
}

export function deleteDocument(id: string) {
  return invalidateAfter(
    unwrap<{ id: string }>(
      Network.request({ url: `/api/documents/${id}`, method: 'DELETE', header: authHeaders() }),
    ),
    'doc',
  )
}

/** 重命名导出文档（思傅 2026-10-24） */
export function renameDocument(id: string, title: string) {
  return invalidateAfter(
    unwrap<{ id: string; title: string }>(
      Network.request({ url: `/api/documents/${id}`, method: 'PATCH', data: { title }, header: authHeaders() }),
    ),
    'doc',
  )
}

// ============================================================
// 导出成品文件夹（P-036 D2，与资料库文件夹完全独立）
// ============================================================

/** 列出我的文档文件夹（扁平，前端按 parent_id 组树） */
export function fetchDocumentFolders() {
  return unwrap<DocumentFolder[]>(
    Network.request({ url: '/api/document-folders', method: 'GET', header: authHeaders() }),
  )
}

export function createDocumentFolder(name: string, parentId?: string | null) {
  return invalidateAfter(
    unwrap<DocumentFolder>(
      Network.request({ url: '/api/document-folders', method: 'POST', data: { name, parent_id: parentId ?? null }, header: authHeaders() }),
    ),
    'doc',
  )
}

export function renameDocumentFolder(id: string, name: string) {
  return invalidateAfter(
    unwrap<DocumentFolder>(
      Network.request({ url: `/api/document-folders/${id}`, method: 'PATCH', data: { name }, header: authHeaders() }),
    ),
    'doc',
  )
}

export function moveDocumentFolder(id: string, parentId: string | null) {
  return invalidateAfter(
    unwrap<DocumentFolder>(
      Network.request({ url: `/api/document-folders/${id}`, method: 'PATCH', data: { parent_id: parentId }, header: authHeaders() }),
    ),
    'doc',
  )
}

export function deleteDocumentFolder(id: string) {
  return invalidateAfter(
    unwrap<{ id: string; promoted_docs: number; promoted_folders: number }>(
      Network.request({ url: `/api/document-folders/${id}`, method: 'DELETE', header: authHeaders() }),
    ),
    'doc',
  )
}

/** 把成品移入/移出文件夹 */
export function moveDocumentToFolder(docId: string, folderId: string | null) {
  return invalidateAfter(
    unwrap<{ id: string; folder_id: string | null }>(
      Network.request({ url: `/api/document-folders/docs/${docId}`, method: 'PATCH', data: { folder_id: folderId }, header: authHeaders() }),
    ),
    'doc',
  )
}

// ============================================================
// 图片合成 PDF / Word（素材 id 现指 timeline item id）
// ============================================================

/** 合成格式：pdf=多图拼页省纸；docx=顺排可编辑（家长可加批注再打印） */
export type CombineFormat = 'pdf' | 'docx'

export interface CombineResult {
  url: string
  key: string
  doc_id: string
  /** PDF 为实际页数；DOCX 为按图高估算的页数 */
  pages: number
  /** PDF 为版面填充率；DOCX 恒为 0 */
  fillRatio: number
  images: number
}

export function combineToPdf(
  ids: string[],
  format: CombineFormat = 'pdf',
  includeAnswers = false,
  /** D-166：归档名＝科目 · N题 · 日期；练习卷/答疑解惑只是用途，不再进文件名 */
  title?: string,
) {
  return invalidateAfter(
    unwrap<CombineResult>(
      Network.request({
        url: '/api/pdf/combine',
        method: 'POST',
        data: { ids, format, include_answers: !!includeAnswers, ...(title ? { title } : {}) },
        header: authHeaders(),
      }),
    ),
    'doc',
  )
}

// ============================================================
// 图片处理（AI）：自动调正 / 智能高清 / 去手写
// ============================================================
export type ImageAction = 'auto' | 'enhance' | 'erase' | 'erase_v2'

/**
 * 图片处理结果。
 *
 * ⭐ `debug.notice`：后端在「安全地原样返回原图」时会带上它（未检出手写 /
 *   未识别到歪斜 / 高清未通过内容校验）。前端**必须**据此弹窗告知，
 *   否则用户看到的就是「点了没反应」——这正是连着五轮反馈的根因。
 */
/** 多模式并列输出中的单项（P1 预览自选） */
export interface EnhanceModeAsset {
  url: string
  key: string
  width: number
  height: number
  sizeBytes: number
}

export interface ImageProcessResult {
  url: string
  key: string
  timeline_id: string
  /**
   * P-073 / S1a：结果对象的归档元数据。
   *
   * 「保存」不再把结果下载回来重传（那一传会用本地 display 档覆盖 original 高分），
   * 而是直接以 `key` 建一条 timeline；这些字段供列表排版与用量统计使用。
   */
  thumb_key?: string
  width?: number
  height?: number
  size_bytes?: number
  file_hash?: string
  mime_type?: string
  /** 五模式并列输出（multi_modes=true 时返回）：原图/增强/黑白/增亮/灰度 */
  modes?: Record<'original' | 'enhance' | 'bw' | 'brighten' | 'gray', EnhanceModeAsset>
  debug?: {
    needManual?: boolean
    notice?: { level: 'info' | 'warn'; title: string; message: string }
    /** 智能默认档：后端单色源检测自动选中的模式（未显式指定 preset 时才有） */
    autoPreset?: string
    [k: string]: unknown
  }
}

async function ensureImageUrl(filePathOrUrl: string): Promise<string> {
  if (isRemoteImageUrl(filePathOrUrl)) return filePathOrUrl
  // AI 处理前的中间上传：用 purpose=temp，不要落库（避免自动进「最近题目」）
  const { url } = await uploadFile(filePathOrUrl, { purpose: 'temp' })
  return url
}

export interface ProcessImageOpts {
  /** D-200/P-077：画面模式滑杆值（0~1）。不传则后端用默认强度 */
  preset_slider?: number
  /** D-200/P-077：像素引擎。传 shared 表示用与预览同一份实现出图；不传走旧管线（可回滚） */
  preset_engine?: 'shared'
  /** 🔴 D-292：像素引擎版本（= PRESET_ENGINE_VERSION）；后端 debug.presetEngineVersion 须一致 */
  preset_engine_version?: string
  /** true=处理完成后归档进「最近题目」；默认 false=仅预览 */
  save?: boolean
  /**
   * 整体超时（毫秒）。🔴 P-075 / D-198：微信 `wx.request` 默认/最大都是 **60s**
   * （平台硬顶，调不大），本值一律由 `resolveImageRequestTimeout()` 封顶 **55s**，
   * 且同时传给 `Taro.request` 与 JS 层 `withTimeout`。写远大于硬顶的值不会生效。
   */
  timeout?: number
  /**
   * P-075 / D-198：**enhance 快速通道**。后端契约 `ProcessImageDto.verify_ocr?: boolean`
   * 早已存在（`image.types.ts`），置 false 可跳过两次 OCR 一致性校验。
   *
   * 🔴 不是「随便关守门」：`api.ts` 用 `resolveVerifyOcrFlag()` 三条件硬闸
   * （`action==='enhance' && sr_scale===1 && 本字段===false`）才透传，
   * 其余一律不传（fail-closed）。**x2 高清扩展的 OCR 守门一字不动**。
   * 适用面仅限 P-073 S3 四档基础模式确认（不放大、用户已看本地预览并主动选档）。
   */
  verify_ocr?: boolean
  /**
   * 智能高清(enhance)专用：升采样倍率，默认 2，**只支持 1/2**。
   *  - 1 = 不放大（D-150：增亮确认走「原尺寸 + 保色」，不主动增加图片大小）
   *  - 2 = 用户显式选「高清扩展」时的固定倍率
   * 🔴 x3/x4 已于 2026-11-30 取消（思傅决定）：对 OCR 零收益（校验归一到 ≤1280 锚点）、
   *    对打印也不解决问题（小源放大仍是插值），却要 2.2~4 倍耗时。后端白名单同步收为 [1,2]。
   * 仅在后端 IMG_PIPELINE_MODE ∈ {new, hybrid} 时生效；否则后端回落图生图。
   */
  sr_scale?: 1 | 2
  /**
   * 智能高清(enhance)专用：推理模式。
   *  - 'classical'（默认）：轻量零权重 SR，CPU 上快、对文档文字稳
   *  - 'espcn'：ESPCN 神经网络推理（需后端配置真权重，较慢但细节更好）
   */
  sr_mode?: 'classical' | 'espcn'
  /**
   * 智能高清(enhance)专用：⭐ 输出模式（P1，对齐扫描全能王五种模式）。
   *  - 'original' 原图（不做像素增强）
   *  - 'enhance'  增强并锐化（彩色，默认）
   *  - 'bw'       黑白/文档（硬二值化，**纯黑白打印件最优**）
   *  - 'brighten' 增亮（拍摄偏暗/阴影重）
   *  - 'gray'     灰度（去色但保留灰阶层次）
   * 不传则由后端**智能默认档**自动判定（单色源→黑白，否则增强）。
   */
  enhance_preset?: 'original' | 'enhance' | 'bw' | 'brighten' | 'gray'
  /**
   * 智能高清(enhance)专用：⭐ 强度档位 'weak' | 'medium'(默认) | 'strong'。
   * 把"是否过头"的把控权交给用户（方案 §P1）。
   */
  enhance_strength?: 'weak' | 'medium' | 'strong'
  /**
   * 智能高清(enhance)专用：⭐ 一次产出**五种模式的预览图**（multi_modes=true），
   * 结果在 `ImageProcessResult.modes` 返回，用于前端并列渲染缩略图让用户自选
   * （方案 §P1「预览自选 UX」）。预览为轻量档，选定模式后再请求最终高清画质。
   */
  multi_modes?: boolean
  /**
   * 自动调正(auto)专用：前端手动拉出的试卷四角，**归一化 [0,1]**（相对原图），顺序任意。
   * 提供则后端直接做透视压平（100% 保真，不重画）；缺省则走自动检测。
   */
  manual_corners?: [number, number][]
  /**
   * 自动调正(auto)专用：是否尝试曲面展开，默认 false（当前经典法实测不达标，会安全回落平面）。
   */
  dewarp_curved?: boolean
  /**
   * 去手写(erase_v2)专用：**框选补擦**区域数组，归一化坐标（相对原图，取值 0~1）。
   *
   * ⭐ 这是「自动检测不可能 100%」的兜底通道（方案 §5.10）：
   *   用户圈出来的区域在服务端**无条件并入**手写 mask——不参与任何「是否印刷」判据，
   *   实测框选区掩膜内残留 0.0%。前端口径与后端 `ProcessImageDto.manual_regions` 严格一致。
   *
   * ⚠️ 注意：整图 mask 覆盖率 >70% 的兜底保护仍然生效（防止整页被涂白），
   *    正常框选（几块手写区）远达不到该阈值。
   */
  manual_regions?: Array<{ x: number; y: number; w: number; h: number }>
  /**
   * 去手写(erase_v2)专用：⭐ 擦除模式（v18.2）。
   *  - 'union'（默认）：三通道并集，适合**黑笔/铅笔**作答卷；
   *  - 'color'：仅彩色笔迹 + 印刷保护，适合**红/蓝笔批改/作答卷**——
   *    红笔卷上深色/槽位通道会把印刷正文连同红笔一起吞掉（实测 mask 内
   *    被删像素 42.5% 是印刷），color 模式误删降 52%~99%、印刷零误伤。
   */
  erase_mode?: 'union' | 'color'
}

/**
 * P-076 / D-199：同步端点与 jobs 任务**共用**的请求体构造。
 *
 * 为什么抽出来：图像处理有两条通道——同步 `processImage()`（受微信 60s 硬顶）
 * 与异步 `processImageViaJob()`（提交 + 轮询）。若各拼一套 `extra`，两条通道的
 * 参数就会漂移（尤其 `verify_ocr` 三条件硬闸、`manual_corners` 只在 auto 带），
 * 表现为「关掉灰度开关后行为不一样」。M149 B 组锁「两处都调本函数、没有手拼」。
 */
export function buildProcessImageBody(
  action: ImageAction,
  image_url: string,
  opts: ProcessImageOpts = {},
): Record<string, unknown> {
  // 仅按动作携带对应参数，避免污染其它动作的请求体
  const extra: Record<string, unknown> = {}
  if (action === 'enhance') {
    if (opts.sr_scale) extra.sr_scale = opts.sr_scale
    if (opts.sr_mode) extra.sr_mode = opts.sr_mode
    // P1 多模式 / 智能默认档 / 强度档位
    if (opts.enhance_preset) extra.enhance_preset = opts.enhance_preset
    if (opts.enhance_strength) extra.enhance_strength = opts.enhance_strength
    if (opts.multi_modes) extra.multi_modes = true
    // D-200/P-077：滑杆值必须送到后端，否则「成品」用的永远是默认强度，
    // 用户在面板里拖到的位置不会生效（此前后端根本没有承接字段）。
    if (typeof opts.preset_slider === 'number') extra.preset_slider = opts.preset_slider
    // D-200/P-077：声明「按与预览同一份像素代码出图」。
    // 后端据此走 shared 引擎（server/src/shared/preset-pixels.ts），而不是它自己那套；
    // 不传则维持旧行为（可回滚）。
    if (opts.preset_engine) extra.preset_engine = opts.preset_engine
    // 🔴 D-292：仅声明 shared 时同发版本号（后端据此回报是否同版；缺字段=旧后端）
    if (opts.preset_engine === 'shared' && opts.preset_engine_version) {
      extra.preset_engine_version = opts.preset_engine_version
    }
    // 🔴 P-075 D1：只有「enhance + sr_scale=1 + 调用点显式声明」才跳过 OCR 守门。
    //    x2 高清扩展（runEnhance）永不进这个分支；后端无需改动，契约早已存在。
    const skipOcr = resolveVerifyOcrFlag({
      action,
      sr_scale: opts.sr_scale,
      verify_ocr: opts.verify_ocr,
    })
    if (skipOcr === false) extra.verify_ocr = false
  }
  if (action === 'auto') {
    if (opts.manual_corners?.length === 4) extra.manual_corners = opts.manual_corners
    if (opts.dewarp_curved) extra.dewarp_curved = true
  }
  // 去手写框选补擦：用户圈选区域原样透传给后端（仅在有区域时携带）
  if (action === 'erase_v2') {
    if (opts.manual_regions && opts.manual_regions.length > 0) {
      extra.manual_regions = opts.manual_regions
    }
    if (opts.erase_mode) extra.erase_mode = opts.erase_mode
  }
  return { action, image_url, save: opts.save === true, ...extra }
}

export async function processImage(action: ImageAction, filePathOrUrl: string, opts: ProcessImageOpts = {}) {
  const image_url = await ensureImageUrl(filePathOrUrl)
  // P-075 / D-198：底层 socket 与 JS 保险丝共用同一个值，杜绝「60s / 90s / 180s」三口径。
  const requestTimeout = resolveImageRequestTimeout(opts.timeout)
  return withTimeout(
    unwrapResponse<ImageProcessResult>(
      Network.request({
        url: '/api/image/process',
        method: 'POST',
        data: buildProcessImageBody(action, image_url, opts),
        header: authHeaders(),
        // 🔴 必须显式传：`network.ts` 把 option 原样透传 `Taro.request`，不会自动补。
        //    不传 = 微信在 60s 无声掐断 socket，JS 层再等也等不到结果。
        timeout: requestTimeout,
      }),
    ),
    requestTimeout,
    IMAGE_TIMEOUT_MESSAGE,
  )
}

/**
 * P-076 / D-199：图像处理走 **jobs（提交 + 轮询）**，绕开微信 60s 硬顶。
 *
 * 与 `processImage()` 的区别只有「怎么等」：请求体由同一个
 * `buildProcessImageBody()` 拼装，后端执行的也是同一个 `imageService.enhance/straighten`
 * ⇒ 返回结构完全一致，调用方的 OCR 回退提示 / notice / key 复用逻辑零改动。
 *
 * 适用范围（判据在 `@/lib/image-jobs-policy`）：x2 高清扩展（`sr_scale=2`）与自动调正。
 * ⛔ S3 四档（`sr_scale=1`）不走这里——它们在 P-075 后已是秒级，接进来只会白多 1~2s。
 */
export async function processImageViaJob(
  action: ImageAction,
  image_url: string,
  opts: ProcessImageOpts = {},
  runOpts: {
    shouldAbort?: () => boolean
    onProgress?: (info: { stage: string; waitedMs: number }) => void
  } = {},
): Promise<ImageProcessResult> {
  const data = await runJob<ImageProcessResult>('image-enhance', buildProcessImageBody(action, image_url, opts), {
    shouldAbort: runOpts.shouldAbort,
    onProgress: runOpts.onProgress,
  })
  if (!data?.url) throw new Error('处理服务未返回图片')
  return data
}

// ============================================================
// 图片直存
// ============================================================
/**
 * 把一张图片直接保存为「最近题目」条目（不依赖 OCR）。
 */
export async function saveQuestionAsImage(
  subjectId: string,
  imageKey: string,
  imageUrl?: string,
  timelineId?: string,
) {
  // 1) 上传已建档：只补学科归属，不重复插入
  if (timelineId) {
    if (subjectId) return updateTimeline(timelineId, { subject_id: subjectId })
    const it = await fetchTimelineDetail(timelineId)
    return it
  }
  // 2) 兜底：按 key/url 建一个 image 条目（例如网络图无 key 时）
  return createTimeline({
    kind: 'image',
    subject_id: subjectId || null,
    title: '图片资料',
    file_key: imageKey || imageUrl || '',
    source: 'camera',
  })
}

// ============================================================
// 🔴 2026-11-14（D-058）：原「智能客服 / 知识库管理」前端 API 封装整段删除。
//
// 个人主体下 AI 助手对用户完全不可用：
//   ① 资质：办不了「深度合成-AI 问答」类目（需法人 + 算法备案）；
//   ② 前端：AI_PUBLIC_ENTRY = false，D-057 已删净「我的」页与答题页入口；
//   ③ 服务端：POST /api/chat/message、POST /api/chat 均过 requireAiEnabled()
//      fail-closed，真实用户 ai_enabled 全为 false ⇒ 必然 403 AI_DISABLED。
// 两个页面（pages/chat/index、pages/chat/admin）已无任何入口，属死页面；
// 连同页面源码、路由、通用对话 service（src/services/chat.ts）一并删除，
// 避免小程序包里残留大模型话术被审核认定为「提供 AI 服务」。
//
// ⚠️ 服务端 ChatModule / requireAiEnabled() 闸门**刻意保留**：删了才是真的
//    把合规后门打开；M49 A3 专条守此。数据库 chat_* 表与 migrations 亦保留。
// ============================================================

// ------------------------------------------------------------
// 账号注销（OPS-18 R-合规-03）
// ------------------------------------------------------------

export interface PurgeResult {
  userId: string
  dryRun: boolean
  blobsTotal: number
  blobsReleased: number
  blobsKeptForOtherUsers: number
  legacyObjectsDeleted: number
  rowsDeleted: Record<string, number>
  ocrResultsKept: number
  note: string
}

/**
 * 注销账号：删除本人账号与全部业务数据（不可恢复）。
 *
 * @param dryRun true = 只统计「会删什么、留什么」，不真删（用于二次确认页展示）
 *
 * ⚠️ 共享内容不跟着删：同一份文件若其他账号也在引用，只减引用计数；
 *    跨用户共享的识别缓存（ocr_results）不参与账号删除。
 */
// ---------------- 用户设置（OPS-18 R-合规-02：AI 外发开关） ----------------

/** 学年到期的升年级建议（`P-005` 决策 7）。服务端只给建议，绝不自动写入 */
export interface GradeRollover {
  /** 当前年级 */
  from: number
  /** 建议升入的年级 */
  suggested: number
  /** 当前学年起始年（2026 = 2026-09 ~ 2027-08 学年） */
  school_year: number
}

export interface UserSettings {
  /** 是否允许把题目内容发往第三方 AI（联网检索 / 大模型）。false = 仅本地 */
  ai_enabled: boolean
  /** 当前年级 1–12；null = 未选择（检索不按年级过滤） */
  grade?: number | null
  /** 年级展示名（后端给，避免两端各拼一遍） */
  grade_label?: string
  /** 升年级建议；null = 不需要提示 */
  grade_rollover?: GradeRollover | null
  /** 角色（后端一直有返回，这里补上类型） */
  role?: 'user' | 'admin'
}

/** 读取用户设置 */
export function getSettings() {
  return unwrap<UserSettings>(
    Network.request({ url: '/api/settings', method: 'GET', header: authHeaders() }),
  )
}

/**
 * 设置 / 清空年级（`P-005`）。
 *
 * @param grade 1–12；**传 `null` 表示取消年级**（合法意图，不是「不改」）
 *
 * ⚠️ 与 `setAiEnabled` 不同，改年级后**不需要** `invalidateUserFlags`：
 *    年级不参与任何服务端拦截，只在下次新建条目时被读取做快照。
 */
export function setGrade(grade: number | null) {
  return unwrap<{ grade: number | null; grade_label: string; confirmed_year: number | null }>(
    Network.request({
      url: '/api/settings/grade',
      method: 'PUT',
      data: { grade },
      header: authHeaders(),
    }),
  )
}

/**
 * 设置 AI 外发开关。
 * 关掉后后端会在 `/api/chat*` 与 `/api/answer-search/*` 直接 403（AI_DISABLED），
 * 不是只靠前端藏按钮——前端藏按钮只是体验。
 */
export function setAiEnabled(enabled: boolean) {
  return unwrap<{ ai_enabled: boolean }>(
    Network.request({
      url: '/api/settings/ai',
      method: 'PUT',
      data: { enabled },
      header: authHeaders(),
    }),
  )
}

export function purgeAccount(dryRun = false) {
  return unwrap<PurgeResult>(
    Network.request({
      url: `/api/account${dryRun ? '?dry_run=1' : ''}`,
      method: 'DELETE',
      header: authHeaders(),
    }),
  )
}
