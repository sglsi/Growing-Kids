import { Network } from '@/network'
import { buildHeaders } from '@/services/net'
import { ApiError } from '@/services/api'

/**
 * 异步任务：提交 + 轮询
 * ------------------------------------------------------------------
 * 存在理由（OPS-18 `R-上线-01`）：
 *   微信 `wx.request` / `wx.uploadFile` 的超时**默认与最大都是 60s**，
 *   前端写 `timeout: 180000` 完全不生效。历史实测必然超过的链路：
 *     精准 OCR ≈ 67s｜联网搜答案 ≈ 110~135s｜AI 解题 ≈ 60~90s
 *   ⇒ 小程序端与网络好坏无关地被掐断，表现为「点了没反应」。
 *
 * ⚠️ 上面「搜答案 / AI 解题」两组秒数是 **OPS-18 时期的历史实测**，那两类任务的
 *    用户入口已于 2026-11-14 下线（`answer-editor.tsx:979`），代码作为存量保留。
 *    **现役**只有 `ocr-page` / `doc-recognize` / `image-enhance`（后者 P-076 / D-199
 *    新增，服务 x2 高清扩展与自动调正）。⛔ 别拿历史秒数当「现在跑通」的举例。
 *
 * 解法不是调超时（天花板就在那），而是**提交立即回 ticket，再用短请求轮询**。
 * 轮询单次是毫秒级，永远撞不到 60s。
 *
 * 因此本文件里**没有任何一个 timeout 大于 15s**——这是设计约束，不是懒。
 */

export type JobType = 'ocr-page' | 'doc-recognize' | 'answer-search' | 'search-solve' | 'image-enhance' | 'library-process'
export type JobStatus = 'pending' | 'running' | 'done' | 'failed'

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
  /** 服务端算出的已等待毫秒数 */
  waited_ms: number
}

/** 轮询总时长上限：比后端 TTL 略宽，别让前端先放弃 */
const POLL_MAX_MS: Record<JobType, number> = {
  'ocr-page': 190_000,
  // 多页 PDF/Word：页数越多越久，与后端 JOB_TTL_MS 同步放宽（GK-23-21）
  'doc-recognize': 310_000,
  'answer-search': 270_000,
  'search-solve': 160_000,
  /**
   * P-076 / D-199：比后端 `JOB_TTL_MS['image-enhance']`（240s）宽 10s，
   * 让**后端**先判超时并给出可读 error，前端不要抢先放弃。
   * ⚠️ 这个值大不代表用户真的要等 250s：正常 x2 热态 ~20s、冷态 ~37s（P-074）。
   */
  'image-enhance': 250_000,
  /**
   * D-261 / P-106：资料库批量图片处理（最多 20 张/页）。
   * 比后端 `JOB_TTL_MS['library-process']`（300s）宽 10s，让后端先判超时并给出可读原因。
   */
  'library-process': 310_000,
}

/** 单次轮询请求的超时（毫秒级任务，15s 绰绰有余） */
const POLL_TIMEOUT = 15_000

/** 轮询间隔：起步 1.2s，每次 ×1.35，上限 3s */
const POLL_MIN_GAP = 1200
const POLL_MAX_GAP = 3000
const POLL_GAP_FACTOR = 1.35

function authHeaders(): Record<string, string> {
  return buildHeaders()
}

async function request<T>(opts: {
  url: string
  method: 'GET' | 'POST' | 'DELETE'
  data?: Record<string, unknown>
  timeout?: number
}): Promise<T> {
  const res = await Network.request({
    url: opts.url,
    method: opts.method,
    data: opts.data as never,
    header: authHeaders(),
    timeout: opts.timeout ?? POLL_TIMEOUT,
  })
  const body = res.data as { code?: number; msg?: string; data?: T }
  const status = res.statusCode
  if (status < 200 || status >= 300) {
    throw new ApiError(body?.msg || `请求失败(${status})`, status)
  }
  if (body?.code !== undefined && body.code !== 200) {
    throw new Error(body.msg || '请求失败')
  }
  return body.data as T
}

/** 提交任务，拿 ticket（不等待结果） */
export function submitJob(
  type: JobType,
  params: Record<string, unknown>,
): Promise<{ id: string; status: JobStatus; stage: string; deduped: boolean }> {
  return request({ url: '/api/jobs', method: 'POST', data: { type, params } })
}

/** 查一次任务状态 */
export function getJob(id: string): Promise<JobView> {
  return request({ url: `/api/jobs/${encodeURIComponent(id)}`, method: 'GET' })
}

/** 我未完成的任务（页面重载后「接上」） */
export function listActiveJobs(): Promise<JobView[]> {
  return request({ url: '/api/jobs', method: 'GET' })
}

/** 删除任务记录 */
export function removeJob(id: string): Promise<{ deleted: boolean }> {
  return request({ url: `/api/jobs/${encodeURIComponent(id)}`, method: 'DELETE' })
}

export interface RunJobOptions {
  /**
   * 进度回调。只给**阶段文案 + 已等待毫秒**，不给百分比——
   * 后端无法精确知道 OCR 走到第几步，编一个百分比是假进度，比不显示更糟。
   */
  onProgress?: (info: { stage: string; waitedMs: number }) => void
  /** 轮询总时长上限（默认按 type 取） */
  maxWaitMs?: number
  /**
   * 取消探针（GK-23-19）：返回 true 即立刻停止轮询并释放 ticket。
   *
   * 为什么是回调而不是 AbortSignal：微信基础库对 `AbortController` 的支持
   * 按版本残缺，页面卸载这种场景**不能指望它存在**；一个纯函数在所有端都成立。
   * 识别页返回上一页后轮询仍会继续最长 190s（幽灵请求 + 白烧后端配额），
   * 由页面在卸载时把 ref 置 true 即可。
   */
  shouldAbort?: () => boolean
}

/** 用户/页面主动放弃等待（区别于「超时」——这类不该弹错误提示） */
export class JobAbortedError extends Error {
  constructor() {
    super('任务已取消')
    this.name = 'AbortError'
  }
}

/** 判断异常是否为「主动取消」；页面据此静默返回、不弹 toast */
export function isJobAborted(e: unknown): boolean {
  return e instanceof JobAbortedError || (e as { name?: string })?.name === 'AbortError'
}

/**
 * 提交并等到终态。
 *
 * 语义上等价于原来的「一次慢请求」，但拆成了 N 个短请求——
 * 这是绕开微信 60s 超时天花板的唯一办法。
 */
export async function runJob<T = Record<string, unknown>>(
  type: JobType,
  params: Record<string, unknown>,
  opts: RunJobOptions = {},
): Promise<T> {
  /**
   * 🔴 D-203：**提交之前先判一次「还要不要这个任务」。**
   *
   * 此前只在轮询循环里检查取消探针，于是「点了确定、随即退出编辑器」这条路径
   * 依然会把 POST /api/jobs 发出去：前端已经走了，后端把整条流水线
   * （UVDoc / 超分 / OCR，最长 240s）跑完 —— 配额、存储、侧车内存全部白烧。
   * 提交是不可撤销的副作用，必须在它发生**之前**用同一把尺子量一次。
   */
  if (opts.shouldAbort?.()) throw new JobAbortedError()
  const { id, status, stage, deduped } = await submitJob(type, params)
  /**
   * 提交本身也是一次在途请求（几百毫秒到数秒），期间用户完全可能已经退出。
   * 拿到 ticket 后立刻再判一次：已作废就删 ticket 并直接抛放弃，
   * **不再进入轮询**（否则等于用 N 次请求替一个已经没人要的结果续命）。
   */
  if (opts.shouldAbort?.()) {
    void removeJob(id).catch((e) => console.warn('[jobs] 作废后删除 ticket 失败', id, e))
    throw new JobAbortedError()
  }
  const maxWait = opts.maxWaitMs ?? POLL_MAX_MS[type] ?? 190_000
  const deadline = Date.now() + maxWait

  // 命中幂等（同一件事已在跑）时也照常轮询——复用别人的结果正是幂等的目的
  if (status === 'done') {
    return (await getJob(id)).result as T
  }

  let gap = POLL_MIN_GAP
  let last: JobView = { id, type, status, stage, error: null, result: null, created_at: '', started_at: null, finished_at: null, waited_ms: 0 }
  if (deduped) opts.onProgress?.({ stage: stage || '已在队列中', waitedMs: 0 })

  const abandon = () => {
    // 放弃等待（取消或超时）都把 ticket 删掉，避免表里留一条没人管的 running。
    // best-effort：删不掉不影响本次放弃，但必须留下痕迹（工程规范第 7 章第 2 条）
    void removeJob(id).catch((e) => console.warn('[jobs] 放弃等待后删除 ticket 失败', id, e))
  }

  while (Date.now() < deadline) {
    if (opts.shouldAbort?.()) {
      abandon()
      throw new JobAbortedError()
    }
    await sleep(gap, opts.shouldAbort)
    if (opts.shouldAbort?.()) {
      abandon()
      throw new JobAbortedError()
    }
    last = await getJob(id)
    if (last.status === 'done') return last.result as T
    if (last.status === 'failed') {
      throw new Error(last.error || '任务失败，请重试')
    }
    opts.onProgress?.({
      stage: last.stage || '处理中',
      waitedMs: last.waited_ms,
    })
    gap = Math.min(POLL_MAX_GAP, Math.round(gap * POLL_GAP_FACTOR))
  }

  // 前端先放弃
  abandon()
  throw new Error('处理时间过长，已停止等待，请稍后重试')
}

/**
 * 可中断的 sleep：每 250ms 探一次取消条件。
 * 不用 `setTimeout(ms)` 一次性等待——那样页面卸载后仍要睡满一轮（最长 3s）才退出。
 */
async function sleep(ms: number, shouldAbort?: () => boolean): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (shouldAbort?.()) return
    await new Promise<void>((r) => setTimeout(r, Math.min(250, Math.max(0, end - Date.now()))))
  }
}
