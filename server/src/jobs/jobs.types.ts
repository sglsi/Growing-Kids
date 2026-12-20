/**
 * 异步任务的类型定义
 *
 * 存在理由：微信 `wx.request` / `wx.uploadFile` 的超时**默认与最大都是 60s**
 * （官方服务市场文档），前端写大数值完全不生效。本项目三条链路实测必超：
 * 精准 OCR ≈ 67s、联网搜答案 ≈ 110~135s、AI 解题 ≈ 60~90s。
 * 在小程序端表现为「点了没反应」，且与网络好坏无关。
 *
 * ⚠️ 上面这组秒数是 **OPS-18 时期的历史实测**。其中 `answer-search` / `search-solve`
 *    两类任务的**用户入口已于 2026-11-14 下线**（`answer-editor.tsx:979`），代码作为
 *    存量保留、不可当作「现在跑通四条链路」的举例。**现役**只有 `ocr-page` /
 *    `doc-recognize` / `image-enhance`（后者 2026-11-30 / P-076 / D-199 新增，
 *    服务 x2 高清扩展与自动调正——这两条的处理预算本身就可能超过 60s：
 *    侧车唤醒 45s + OCR 校验 45s，auto 的朝向子进程 `OCR_TOOL_TIMEOUT_MS` 更是 120s）。
 *
 * 解法不是调超时（天花板在那），而是**提交即回 ticket、用短请求轮询**。
 * 轮询请求是毫秒级，永远不会撞 60s。
 *
 * 边界（必须知道，否则会误用）：
 *   - 任务**只在提交它的进程内存里执行**，没有队列中间件；
 *   - ⇒ 进程重启 = 未完成任务全部失效（启动时统一标记 failed 并写明原因）；
 *   - ⇒ 只适合单机部署。若将来多实例，须把执行器换成真正的队列。
 */

export type JobType = 'ocr-page' | 'doc-recognize' | 'answer-search' | 'search-solve' | 'image-enhance' | 'library-process'

export type JobStatus = 'pending' | 'running' | 'done' | 'failed'

/** 每种任务的超时上限（毫秒）。超过即判失败——否则客户端会永远轮询下去。 */
export const JOB_TTL_MS: Record<JobType, number> = {
  // 摆正 ~17s + PP-StructureV3 ~50s，实测 67s；留一倍余量给慢机
  'ocr-page': 180_000,
  // 多页 PDF/Word：文字层提取 + 扫描页逐页 OCR，页数越多越久（GK-23-21 的根因）
  'doc-recognize': 300_000,
  // 扣子 bot 跑检索插件 ~100~115s + 提炼 ~10~60s，实测最长 135s
  'answer-search': 260_000,
  // 联网检索 + 大模型，实测 60~90s
  'search-solve': 150_000,
  /**
   * P-076 / D-199：x2 高清扩展与自动调正。
   * 预算来源（都允许单次超过微信 60s，所以才必须异步）：
   *   - 侧车唤醒 `IMG_OCR_WAKE_MS` 45s + OCR 一致性校验 `IMG_OCR_TIMEOUT_MS` 45s
   *     + 重任务排队 `IMG_SR_QUEUE_TIMEOUT_MS` 20s + 增强本体（十几秒）；
   *   - auto 额外有朝向判定子进程 `OCR_TOOL_TIMEOUT_MS` 默认 **120s**（image-orient.ts:223）
   *     + UVDoc 侧车矫正。
   * ⇒ 理论最坏约 200s，取 240s 作 TTL（这是**兜底上限**，不是正常耗时；
   *   正常 x2 热态 ~20s、冷态 ~37s，见 P-074）。
   * ⛔ 不要因为「用户等不了」把它调小：调小等于在真机上把慢机判失败。
   */
  'image-enhance': 240_000,
  /**
   * D-261 / P-106：资料库批量处理（最多 20 张图片或 20 页 PDF）。
   * 逐张像素处理（百毫秒级/张）+ PDF 逐页渲染 + 合成上传；最坏约十几到几十秒，
   * 取 300s 作兜底上限（正常远用不到；⛔ 不要调小成「看起来快」——那会在慢机判失败）。
   */
  'library-process': 300_000,
}

/** 提交时的阶段文案（面向用户；只给文字，不做假进度百分比） */
export const JOB_STAGE: Record<JobType, { queue: string; run: string }> = {
  'ocr-page': { queue: '排队中', run: '识别中，精准模式较慢（约 1 分钟）' },
  'doc-recognize': { queue: '排队中', run: '正在识别文档（多页较慢，可离开本页稍后回来）' },
  'answer-search': { queue: '排队中', run: '正在联网检索答案（约 1~2 分钟）' },
  'search-solve': { queue: '排队中', run: '正在检索并解题（约 1 分钟）' },
  /**
   * P-076 / D-199：只说「在做什么 + 大概多久」，不给百分比（后端不知道走到了第几步）。
   * ⚠️ 不写具体秒数上限：D-131 禁止向用户暴露内部阈值，且真机耗时未实测。
   */
  'image-enhance': { queue: '排队中', run: '正在处理图片（高清扩展较慢，请稍等）' },
  /**
   * D-261 / P-106：资料库批量图片处理。文案由 `jobRunStage` 按 kind 细分（图片 / PDF）。
   * 只给「在做什么」，不给假百分比。
   */
  'library-process': { queue: '排队中', run: '正在处理资料（最多 20 张/页，请稍等）' },
}

/**
 * 运行中的阶段文案（**按 action 细分**）。
 *
 * 🔴 D-201（思傅 2026-12-01 真机）：`image-enhance` 一个 type 承载两件事——
 *    `action='auto'`（自动调正 / 手动四角）与 `action='enhance'`（智能高清 / 高清扩展）。
 *    旧实现直接取 `JOB_STAGE[type].run`，于是**点「自动调正」时进度条写着「高清扩展较慢」**。
 *    用户据此认定「自动调正偷偷做了超分，是超分把字弄糊的」——实际 auto 全程只做几何
 *    变换（dewarp / UVDoc / deskew / 透视），**不含任何放大**（见 image.service.straighten）。
 *    文案串档属于「说错话」，比不显示进度更糟：它把人引到了错误的方向上。
 *
 * ⛔ 不要再退回「一个 type 一句话」：新增 image-enhance 的 action 时，这里必须同步给文案。
 */
export function jobRunStage(type: JobType, params?: Record<string, unknown> | null): string {
  if (type === 'image-enhance') {
    return params?.action === 'auto'
      ? '正在摆正画面（几何压平，不放大）'
      : JOB_STAGE[type].run
  }
  if (type === 'library-process') {
    return params?.kind === 'pdf'
      ? '正在批量编辑 PDF（最多 20 页，请稍等）'
      : '正在处理图片并合成 PDF（最多 20 张，请稍等）'
  }
  return JOB_STAGE[type].run
}

export interface JobRow {
  id: string
  user_id: string
  type: JobType
  status: JobStatus
  dedupe_key: string | null
  params: Record<string, unknown> | null
  result: Record<string, unknown> | null
  error: string | null
  stage: string | null
  attempts: number
  created_at: string
  updated_at: string
  started_at: string | null
  finished_at: string | null
  expires_at: string
}

/** 对外可见的任务视图（不暴露 params——里面可能有图片 URL 等原始参数） */
export interface JobView {
  id: string
  type: JobType
  status: JobStatus
  stage: string | null
  error: string | null
  result: Record<string, unknown> | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  /** 已等待毫秒数（前端据此显示「已等待 N 秒」，比假进度诚实） */
  waited_ms: number
}

export interface OcrPageJobParams {
  image_url: string
  mode?: 'fast' | 'precise'
  rectify?: boolean
  force?: boolean
}

export interface DocRecognizeJobParams {
  file_url: string
  force?: boolean
}

export interface AnswerSearchJobParams {
  item_id: string
  force?: boolean
  mode?: 'search' | 'ai' | 'kb'
}

export interface SearchSolveJobParams {
  question_content: string
}

/**
 * P-076 / D-199：图像处理任务参数。
 *
 * 与同步端点 `POST /api/image/process` 的请求体**同源**——前端由
 * `buildProcessImageBody()` 一次拼装，两条通道共用，所以字段名与
 * `ProcessImageDto` 严格一致，`execute()` 只做「挑出允许的字段」，不改名不换算。
 *
 * ⛔ 不接收 `multi_modes`：该字段已弃用，同步端点在非调试环境会直接 400；
 *    任务分支若放行，一次任务会 ingest 5 张图且 `sr_scale` 完全不执行。
 * ⛔ `verify_ocr` 只做**原样透传**：缺省即不传（后端按 `IMG_OCR_VERIFY` 默认开），
 *    绝不能在任务分支里把它默认成 false —— 守门默认开，关闭必须由调用点显式声明。
 */
export interface ImageEnhanceJobParams {
  /** 只放行这两类；erase / erase_v2 不归本任务接管 */
  action: 'auto' | 'enhance'
  image_url: string
  /** true=处理完归档进「最近题目」；缺省=仅预览（与同步端点一致） */
  save?: boolean
  sr_scale?: 1 | 2
  sr_mode?: 'classical' | 'espcn'
  enhance_preset?: 'original' | 'enhance' | 'bw' | 'brighten' | 'gray'
  enhance_strength?: 'weak' | 'medium' | 'strong'
  /**
   * 🔴 D-292：x2 高清扩展也走共享像素引擎（与预览同源）+ 版本握手。
   * 此前执行器只挑了 sr_scale / sr_mode / enhance_*，把 preset_slider/preset_engine 丢掉 ⇒ 高清扩展实际
   * 跑的是旧 legacy 管线（与预览不同算法）；现与同步端点同字段透传。
   */
  preset_slider?: number
  preset_engine?: 'shared'
  preset_engine_version?: string
  /** 缺省=不传（后端默认开 OCR 一致性校验） */
  verify_ocr?: boolean
  manual_corners?: [[number, number], [number, number], [number, number], [number, number]]
  dewarp_curved?: boolean
}

/**
 * D-261 / P-106：资料库批量图片处理任务参数。
 *
 * - `kind='images'`：`doc_ids` 顺序就是 PDF 页序；生成新 PDF 后删除所选原图（1B）。
 * - `kind='pdf'`：`doc_id` 指向一份 ≤20 页 PDF；逐页处理并原位替换（1B/4A）。
 * - `preset` 缺省 `brighten`（2B）；可选 enhance / gray / bw。
 * 归属由 `LibraryBatchProcessService` 内按 `user_id` 重新读取校验，前端传的 id 只是入口。
 */
export interface LibraryProcessJobParams {
  kind: 'images' | 'pdf'
  preset?: 'brighten' | 'enhance' | 'gray' | 'bw'
  doc_ids?: string[]
  doc_id?: string
  /** 仅 images：成品名（缺省后端生成「图片处理_时间.pdf」） */
  name?: string
  /** 仅 images：成品归档文件夹（缺省根目录） */
  folder_id?: string | null
  /**
   * D-280 / P-121：预览里手动调整过的单页覆盖。
   * 仅 images：每项 `{ index: 0 基页序, key: 已上传成品页对象 key }`；
   * 该页直接取成品图（不再套 preset），其余页照旧套 preset。
   */
  page_keys?: Array<{ index: number; key: string }>
}
