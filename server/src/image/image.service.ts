import { Injectable, BadRequestException, HttpException, HttpStatus } from '@nestjs/common'
import {
  ImageGenerationClient,
  Config,
  HeaderUtils,
} from '../ai/llm-provider'
import * as http from 'http'
import * as https from 'https'
import sharp from 'sharp'
import { StorageService } from '../storage/storage.service'
import { IngestService } from '../storage/ingest.service'
import type { IngestResult } from '../storage/ingest.service'
import { resolveHdDisplayMaxEdge } from '../storage/image-pipeline'
import { assertSafeHttpUrl } from '../shared/ssrf-guard'
import { PRESET_ENGINE_VERSION } from '../shared/preset-pixels'
import { TimelineService } from '../timeline/timeline.service'
import type { ImageAction, ProcessImageDto, ImageProcessResult, ExtractWrongDto, ExtractWrongResult, WrongqBlockSource, RecropWrongDto, RecropWrongResult, BoxFeedback, PageBox, PageTextSegment, OcrPageDto, OcrPageResult, CropBoxDto, CropBoxResult, ImageNotice } from './image.types'
import {
  fitSizeToRatio,
  isSizeValid,
  measureTone,
  matchTone,
  readMeta,
  verifyResult,
  conformSize,
  RATIO_TOLERANCE,
} from './image-preprocess'
import { buildHandwritingMask } from './handwriting-segmenter'
import { buildEraseMask } from './erase-mask-policy'
import {
  inpaint,
  blendWithMask,
  unmodifiedRegionSimilarity,
  type InpaintStrategy,
} from './handwriting-mask'
import { straightenImage, type Corner } from './image-dewarp'
import { enhanceImage, enhanceImageModes } from './image-superres'
import { detectMonoSource, type EnhancePreset, type MonoSourceResult } from './image-doc-enhance'
import {
  compareRecognized,
  OCR_CONSISTENCY_THRESHOLD,
  resolveVerifyAnchor,
  VERIFY_MIN_ANCHOR,
  type OcrConsistency,
} from './image-quality'
// P-074 R9：图像域指标（对比度/锐度/截断/平坦块）。**只观测，不参与判定**。
import { measureImageDomain, formatImageMetrics, type ImageDomainMetrics } from './image-domain-quality'
import { normalizeSrScale, normalizePresetSlider } from './image-compat'
import { classifySr, srGate, srUserQuota, srGateEnabled } from './sr-gate'
import { OcrService } from '../ocr/ocr.service'
import { OcrCacheService, contentHashFromRef } from '../ocr/ocr-cache.service'
import { extractWrongQuestions } from './wrongq'
import { buildLayoutContext, type LayoutContext } from './wrongq-layout'
import { assessOcrCoverage, coverageThresholdsFor } from './ocr-coverage-check'
import { renderBlockAssets } from './wrongq-render'
import { splitBlocksByNumber, type RowSplitContext } from './wrongq-pureblock'
import { estimateSharpness, sharpnessHint } from './image-sharpness'
import type { WrongqBlock } from './wrongq.types'
import { structureLocalItems } from '../ocr/ocr-struct'
import { buildSegments, extractFigures, type SegmentFigure } from '../ocr/ocr-segment'
import { planFigureInline, isFormulaBlockType } from '../shared/figure-inline-layout'
import type { Ppsv3Block } from '../ocr/ppsv3.client'
import { parseQuestionNumber, inferHierarchy, linkHierarchy } from '../ocr/ocr-hierarchy'
import { attachKeywordTags, dedupItems } from '../ocr/ocr-dedup'
import { attachErrorAnalysis } from '../ocr/ocr-error'
import { buildColorEvidenceSource, splitBlockRegions } from '../ocr/ocr-semantic'
import { guardExtractQuota, MAX_EXTRACT_BLOCKS } from './extract-wrong-quota'
import { mapWithConcurrency } from './concurrency'
import { localVlmPolicy } from '../ocr/local-vlm.client'
import type { RecognizedItem, LocalOcrTextRegion, LocalOcrLayoutBlock, OcrBox } from '../ocr/ocr.types'
import { QuotaService } from '../quota/quota.service'

/**
 * P2：用户框 vs 系统框差集度量（设计文档 §4.7「判定准确率的真实数据源」）。
 * 两个框均为页图像素坐标；系统框缺失/退化时不应调用（由调用方守卫）。
 */
function boxFeedback(sys: PageBox, user: PageBox): BoxFeedback {
  const inter = (a: PageBox, b: PageBox) =>
    Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1) *
    Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + 1)
  const area = (a: PageBox) => Math.max(1, (a.x1 - a.x0 + 1) * (a.y1 - a.y0 + 1))
  const i = inter(sys, user)
  const union = area(sys) + area(user) - i
  const cx = (a: PageBox) => (a.x0 + a.x1) / 2
  const cy = (a: PageBox) => (a.y0 + a.y1) / 2
  return {
    iou: union > 0 ? Math.round((i / union) * 1000) / 1000 : 0,
    area_delta_pct: Math.round(((area(user) - area(sys)) / area(sys)) * 1000) / 10,
    offset: { dx: Math.round(cx(user) - cx(sys)), dy: Math.round(cy(user) - cy(sys)) },
  }
}

/**
 * 提示词：一律加上"锁版式"约束。
 *
 * 关键认知：当前走的是**图生图（整图重绘）**，生成模型天生倾向于"重新排版"。
 * 所以提示词里必须**显式、反复**禁止重排/改尺寸/改色调，把漂移压到最小。
 * 这只治标；根治要靠 mask + 局部修复（阶段二）。
 */
const STYLE_LOCK =
  '严格要求：严格保持原图的版式、字体、字号、行距、页面边距、图片尺寸与长宽比完全不变；' +
  '不得重新排版、不得移动或缩放任何原有内容、不得裁切画面边缘、不得改变图片的尺寸比例；' +
  '严禁新增、删改、编造任何文字内容。'

const TONE_LOCK =
  '同时严格保持原图的纸张底色、墨色深浅与整体色调、对比度一致，不要提亮或调色，保持真实自然的纸张质感。'

/**
 * 「去手写」未检出时的**可操作**提示文案。
 *
 * ⭐ 为什么要按失败原因分分支（第八轮）：
 *   笼统一句"没检测到手写"等于没告诉用户任何信息——他不知道下一步该改什么，
 *   只会反复点按钮（这正是"点了没反应"投诉的来源）。手写分割有多种**性质完全不同**
 *   的失败原因，各自对应不同的补救动作，必须分别给出。
 *
 * @param segDebug buildHandwritingMask 返回的 debug（含深色路径的 reason）
 */
/**
 * ⭐ v20.9 框选补擦的用户提示。
 *
 * 背景：框选补擦的机制已从「整块矩形并入mask」改为「框内笔迹像素并入mask」
 *   （见 handwriting-segmenter.ts mergeManualRects）。
 *   副作用：若用户框到了**整幅偏暗的照片**，框内像素会 100% 被判为笔迹 →
 *   该区域被整体重绘 → 图片内容被摧毁。
 *   这类区域与「大面积手写涂抹」在像素层面确实无法区分（实测所有统计判据
 *   AUC 均不成立，见 probe-graphic-guard4.ts），所以**不在后端静默拒擦**，
 *   而是如实上报比例，由前端弹窗告知用户「可能框到了照片」。
 *
 * 与 notice 的既有约定一致（image.types.ts §「凡是没改动的返回都必须带 notice」）：
 *   即使有改动，只要结果可能不符合用户预期，也必须说清楚。
 */
function manualNotice(
  segDebug?: Record<string, unknown>,
  maskDebug?: Record<string, unknown>,
): Record<string, unknown> {
  const src = (maskDebug ?? segDebug ?? {}) as Record<string, unknown>
  const merged = Number(src.manualRects ?? 0)
  if (!merged) return {}
  const ratio = Number(src.manualStrokeRatio ?? 0)
  const detail = typeof src.manualRejectDetail === 'string' ? src.manualRejectDetail : ''
  const out: Record<string, unknown> = {
    manualRects: merged,
    manualStrokeRatio: ratio,
  }
  if (detail) out.manualRectDetail = detail
  // ① 笔迹占比接近 1 = 框内几乎每个像素都要被重绘。
  //    实测：文字区 3%~70%（框越大越低），**整幅偏暗的照片必然接近 1**。
  if (ratio >= 0.95) {
    out.notice = {
      level: 'warn',
      title: '这个框几乎整块都会被擦除',
      message:
        '框内 95% 以上的像素都被判为笔迹。\n' +
        '如果框的是**照片或深色插图**，该区域内容会被整体重绘而丢失。\n' +
        '建议只框需要清理的手写所在的小范围。',
    }
    return out
  }
  // ② 笔迹占比中等 = 大概率框到了印刷体为主的正文区。
  //    实测（probe-print-damage.ts + G3 目检）：框纯印刷体区块时，
  //    框内暗像素**100% 会被擦除** —— 框里没有手写，印刷字却全没了。
  //    这是框选补擦的**固有代价**（用户指令即命令），只能提示，不能静默。
  if (ratio >= 0.15) {
    out.notice = {
      level: 'info',
      title: '框选区域将被整块清除',
      message:
        `框内约 ${(ratio * 100).toFixed(0)}% 的像素（深色笔画）会被清除。\n` +
        '如果这个框里主要是**印刷文字**而不是手写，\n' +
        '请把框缩小到只覆盖手写的那几行。',
    }
  }
  return out
}

function eraseHint(segDebug?: Record<string, unknown>): string {
  const dark = (segDebug?.darkDebug ?? {}) as Record<string, unknown>
  const reason = String(dark.reason ?? '')
  const tail =
    '\n\n可以这样做：\n' +
    '· 把答案写在题目之间的空白处，字写得比印刷字大一些；\n' +
    '· 改用蓝色/红色笔书写后重新拍照；\n' +
    '· 或用「编辑裁剪」把含手写的区域裁掉。'

  // 行级判据找到"高行"但被基线护栏判为印刷 → 几乎可以肯定是大号印刷标题/加粗字。
  // ⚠️ reason 名随判据改名同步更新（第八轮）：判据从「墨迹密度」换成「基线众数」
  //    后，这里若还写 density_guard 就会永远匹配不上，用户又拿不到原因了 ——
  //    判据与提示文案必须一起改，否则反馈闭环会被静默切断。
  if (reason === 'baseline_guard') {
    return (
      '页面上比正文大的文字都被判定为**印刷体**（字符底边严格对齐同一条基线，' +
      '是排版特征），不是手写。\n' +
      '这通常发生在试卷有**大号标题/加粗字**时——自动识别宁可不擦，也不能把题目擦掉。' +
      tail
    )
  }
  // 手写与印刷体处在同一行（压字）→ 行高被印刷行主导，无法分离
  if (reason === 'no_tall_row') {
    return (
      '没有找到明显高于印刷正文的手写行。常见原因：\n' +
      '· 答案直接**压在题目文字上**（擦除会连带毁掉被压住的印刷内容，因此主动放弃）；\n' +
      '· 用黑色中性笔/铅笔写得和印刷字差不多大——同为黑色、同样大小，几何与颜色上都无法区分。' +
      tail
    )
  }
  return (
    '自动识别支持：① 蓝/红等彩色笔迹；② 写在空白处、明显大于印刷字号的手写（铅笔/黑色中性笔）。\n' +
    '若用黑色中性笔或铅笔、且写得和印刷字差不多大，笔迹与印刷体同为黑色，几何与颜色上都无法区分，\n' +
    '自动识别会主动放弃（宁可不擦，也不能把题目一起擦掉）。' +
    tail
  )
}

// erase_v2 不走提示词（本地 mask + 修复），因此这里只对"图生图"动作要求完整
const PROMPTS: Record<Exclude<ImageAction, 'erase_v2'>, { prompt: string; desc: string }> = {
  auto: {
    prompt:
      '自动校准这张照片：将倾斜/透视变形的文字内容扶正拉平，使文本行保持水平、边缘规整，' +
      '同时完整保留画面中的所有印刷文字与手写内容，不改变文字内容与颜色，保持清晰。' +
      STYLE_LOCK,
    desc: '自动调正',
  },
  enhance: {
    prompt:
      '智能高清增强：提升这张图片的分辨率与清晰度，锐化文字笔画、增强细节，' +
      '使印刷文字与手写内容更清晰易读，不改变内容与排版。' +
      STYLE_LOCK +
      TONE_LOCK,
    desc: '智能高清',
  },
  erase: {
    prompt:
      '去除图片中的手写笔迹：擦除学生的手写答案、笔痕与涂改痕迹，只保留印刷的题目内容与印出的选项/原文；' +
      '被手写遮挡的印刷文字按原样重建补全，输出干净的纯题目图片，不添加任何新内容。' +
      STYLE_LOCK +
      TONE_LOCK,
    desc: '去手写',
  },
}

/**
 * 【P1 多模式】归一化输出模式。
 * 非法/未知值一律落回 'enhance' —— 宁可走通用默认，也不要因为一个拼错的枚举值
 * 让整条管线静默退化（这是本项目"点了没反应"类反馈的老教训）。
 */
function normalizeEnhancePreset(v?: string): EnhancePreset {
  const s = (v || '').toLowerCase()
  if (s === 'original' || s === 'bw' || s === 'brighten' || s === 'gray') return s
  return 'enhance'
}

/** 【P1 强度档位】归一化，未知值落回 'medium' */
function normalizeEnhanceStrength(v?: string): 'weak' | 'medium' | 'strong' {
  const s = (v || '').toLowerCase()
  return s === 'weak' || s === 'strong' ? s : 'medium'
}

@Injectable()
export class ImageService {
  constructor(
    private readonly storageService: StorageService,
    private readonly ingestService: IngestService,
    private readonly timelineService: TimelineService,
    private readonly ocrService: OcrService,
    private readonly quotaService: QuotaService,
    private readonly ocrCache: OcrCacheService,
  ) {}

  /**
   * 【Phase 3 · 交付 3】处理前后 OCR 一致性校验。
   *
   * 对「原图」与「处理后的图」各跑一次 OCR，用字符集 Jaccard + 题数比 + 字数比
   * 计算一致性分数。分数低于阈值 → 判定处理劣化了可识别内容 → 返回 `accept=false`，
   * 调用方据此**回退原图**（宁可不增强，也不交付识别不出来的图）。
   *
   * 关键约束（方案 §4）：
   *  - **整体 try/catch**：校验本身失败（网络/超时/侧车坏）一律 `accept=false`（D-054 改的
   *    fail-closed：旧实现默认放行，等于校验挂了就把「未经验证的处理图」交给用户）。
   *  - 有超时保护，避免侧车抖动把整条 enhance 链路拖死。
   *  - 关闭开关：`IMG_OCR_VERIFY=off` 或 dto.verify_ocr=false（在 enhance 里判断）。
   *
   * D-129（治本 2）：两张图先归一到**同一长边**（`IMG_OCR_VERIFY_EDGE`，默认 1280）再 OCR。
   *   旧实现拿「原图 1280」比「处理图 2x=2560」，尺度不同本身就会造成版面切分/字符集漂移，
   *   分数里混着尺度差；而且 2560 图正是侧车内存峰值主因（生产 MemoryPeak 2.15G / Max 2.4G，
   *   贴顶后 Paddle 抛 std::exception 进入半死态）。归一后差异只剩增强本身，峰值也回落到 1280 水平。
   *
   * P-074 R1：**侧车唤醒与预热不计入校验预算**。
   *   计时器是在「归一 + 上传」之后才创建的，而侧车空闲 15min 就被回收（家长使用稀疏 ⇒ 几乎
   *   每次都冷启）：生产实测「端口就绪 2s + 预热 14643ms」完整落在 45s 预算内，再加上冷态首发
   *   推理 19.2s，本来能通过的校验被记成「超时」（7 天启动 30 次，不是偶发）。
   *   ⇒ 计时前先 `warmupSidecar()`（D-079 既有入口，已含「端口 → 探针预热 → 模型驻留」），
   *   热态走 `/healthz` 探活毫秒级返回，冷态才付那 15s，且不计入预算。
   *   ⚠️ 唤醒上限用独立变量 `IMG_OCR_WAKE_MS`：它和 `IMG_OCR_TIMEOUT_MS` 语义不同
   *   （前者＝机器起不来，后者＝这张图比不完），混用会让下一次排查又分不清是谁超时。
   */
  private async verifyOcrConsistency(
    srcBuffer: Buffer,
    processedBuffer: Buffer,
  ): Promise<{
    accept: boolean
    verified: boolean
    consistency?: OcrConsistency
    reason?: string
    /** P-074 R2：失败归因。low-score＝图片退化；timeout/unavailable＝服务侧没做成（不得指控图片） */
    reasonCode?: 'low-score' | 'timeout' | 'unavailable'
    /** P-074 R9：图像域指标。**只观测**，任何判定都不读它 */
    imageMetrics?: ImageDomainMetrics
    /** P-074 R9：图像域指标算失败的原因（同样不影响判定） */
    imageMetricsError?: string
  }> {
    const timeoutMs = Number(process.env.IMG_OCR_TIMEOUT_MS || 45000)
    let timer: NodeJS.Timeout | undefined

    // ─────────────────────────────────────────────────────────────────────────
    // P-074 R9：图像域指标采集（**只记录，不判定**）
    //
    // 位置刻意放在 OCR 之外：它不依赖识别结果，纯本地 CPU（sharp 解码 + 一次扫描）。
    // 三条硬约束：
    //   ① ⛔ 任何异常都只写 `imageMetricsError`，**绝不向上抛**——诊断不许拖垮主链路；
    //   ② 成功路径与失败路径**都要采**：OCR 失败时更需要看「是不是图本身就烂」；
    //   ③ 只有 `IMG_DOMAIN_METRICS=off` 才跳过（给排查/压测留一个开关）。
    //
    // ⚠️ 它**不在** OCR 的 45s 预算里：一张图多花 ~100-300ms，比让校验预算语义变混浊划算。
    // ─────────────────────────────────────────────────────────────────────────
    let domainMetrics: ImageDomainMetrics | undefined
    let domainError: string | undefined
    const collectDomainMetrics = async (): Promise<void> => {
      if ((process.env.IMG_DOMAIN_METRICS || 'on').toLowerCase() === 'off') return
      const t0 = Date.now()
      try {
        domainMetrics = await measureImageDomain(srcBuffer, processedBuffer)
      } catch (err) {
        domainError = (err as Error)?.message || String(err)
      }
      const cost = Date.now() - t0
      if (domainMetrics) {
        console.log(
          `[image] 图像域指标（仅观测，不参与判定）：${formatImageMetrics(domainMetrics)}` +
            `（${cost}ms，同尺度长边 ${domainMetrics.detail.edge}）`,
        )
      } else {
        console.warn(`[image] 图像域指标计算失败（不影响判定）：${domainError}`)
      }
    }

    try {
      // ⓪ 先把侧车唤醒并预热（模型驻留），**在计时器之外**——见上方 P-074 R1 说明。
      //    唤醒失败不提前中断：VLM 兜底可能仍可用，真正的兜底是下面 45s 计时 + fail-closed。
      const wake = await this.ocrService.warmupSidecar(Number(process.env.IMG_OCR_WAKE_MS || 45000))
      if (wake.elapsedMs > 200) {
        console.log(
          `[image] OCR 一致性校验：侧车唤醒+预热 ${wake.elapsedMs}ms` +
            `（${wake.disabled ? '外部侧车模式' : wake.ready ? '就绪' : '⚠️未就绪'}），不计入校验预算`,
        )
      }

      // ① 同尺度归一：两侧落到**同一个长边锚点**（P-074 R12）。
      //
      //    🔴 旧实现「只缩不放」（`if (longEdge <= verifyEdge) return buf`）不是同尺度归一，
      //    只是一个上限截断。828×1061 的真机照就是反例：
      //      · 原图长边 1061 ≤ 1280 ⇒ **不缩放**，仍是 828×1061；
      //      · 处理图 ×2 = 1656×2122 > 1280 ⇒ 缩到 999×1280。
      //    两张图**尺度差 1.21 倍**，而 D-129 的初衷正是「归一到同一长边、把尺度差从
      //    分数里拿掉」。这也是 R10 标定里该样本真 SR 只有 0.874（大图 0.911）的部分原因。
      //
      //    新口径：`anchor = clamp(min(verifyEdge, 原图长边, 处理图长边), MIN_ANCHOR, verifyEdge)`
      //      · 大图（2028×2560 + ×2）⇒ anchor=1280，两侧都缩到 1280 —— **与旧行为完全一致**，
      //        生产现有的 0.887 不受影响（重标定已验证）；
      //      · 小图（828×1061 + ×2）⇒ anchor=1061，原图原样、处理图缩到 1061 —— 尺度差归零；
      //      · 极小图（长边 < MIN_ANCHOR=512）⇒ anchor 抬到 512，两侧都放大到 512。这是
      //        唯一允许放大的情形：原图长边 300 时直接 OCR 两侧都几乎不可用，分数无意义。
      const verifyEdge = Number(process.env.IMG_OCR_VERIFY_EDGE || 1280)
      const minAnchor = Number(process.env.IMG_OCR_MIN_ANCHOR || VERIFY_MIN_ANCHOR)
      const [srcMeta, procMeta] = await Promise.all([sharp(srcBuffer).metadata(), sharp(processedBuffer).metadata()])
      const longEdgeOf = (m: { width?: number; height?: number }): number =>
        Math.max(m.width || 0, m.height || 0)
      const srcLong = longEdgeOf(srcMeta)
      const procLong = longEdgeOf(procMeta)
      const anchor = resolveVerifyAnchor(srcLong, procLong, verifyEdge, minAnchor)
      const normalizeToOne = async (buf: Buffer, from: number): Promise<{ buf: Buffer; from: number; to: number; resized: boolean }> => {
        if (!from || from === anchor) return { buf, from, to: from, resized: false }
        const out = await sharp(buf)
          .resize({ width: anchor, height: anchor, fit: 'inside', kernel: 'lanczos3' })
          .png()
          .toBuffer()
        return { buf: out, from, to: anchor, resized: true }
      }
      const [srcN, procN] = await Promise.all([
        normalizeToOne(srcBuffer, srcLong),
        normalizeToOne(processedBuffer, procLong),
      ])

      // ② P-074 R7：**不落存储**，两张归一图直接走侧车 base64 无损通道。
      //    旧实现（R5）把它们 ingestTemp 进存储、再以 URL 送侧车，而落存储必经
      //    `preprocessImage` → **WebP q80** ⇒ 两张校验图各被有损重压一次。
      //    实测同一批变体、同一套判定口径，只换通道：
      //      PNG  通道：SR 0.887 / BICUBIC 0.907 / JPEG45 0.812（拦住）→ 窗口 +0.075
      //      WebP 通道：SR 0.838 / BICUBIC **0.750（误杀）** / JPEG45 **0.840（漏放）** → 窗口 -0.091
      //    生产日志的 0.838 正是 WebP 通道值 ⇒ 余量只剩 0.008 **不是阈值定高了，是通道在损图**。
      //    顺带：省两次上传 + 两次下载，且不再产生任何 tmp/ 对象（R5 由「临时通道」升级为「不落存储」）。
      console.log(
        `[image] OCR 一致性校验输入归一（同尺度锚点 R12）：锚点长边 ${anchor}；` +
          `原图 ${srcN.from}${srcN.resized ? '→' + anchor : '（即锚点）'} / ` +
          `处理图 ${procN.from}${procN.resized ? '→' + anchor : '（即锚点）'}（无损直传，不落存储）`,
      )

      // ③ 原图与处理图**串行**识别（P-074 R4；旧实现是 Promise.all 并行）。
      //    `recognizeLocalByUrls` 自己的注释就写着「3.x 推理在侧车内已串行化（_INFER_LOCK），
      //    并行发请求只会在服务端排队，让后发的请求先在客户端超时」——本处却并行，等于
      //    绕过那条例外说明：两个请求抢同一把锁，第二个白等（生产实测排队 8298ms）。
      //    并行还有两个额外代价：
      //      · 超时语义混浊——45s 预算里含「排队」，分不清是这张图慢还是被前面堵着；
      //      · 故障面变大——侧车抛 std::exception 时两个请求同时撞上，失败计数一次 +2，
      //        直接触发自愈重启（生产日志 `推理失败 1/2` `2/2` 相邻两条就是同一时刻的两个请求）。
      //    串行后：第一个失败若抛错，第二个根本不发（天然短路，不必再空打一次坏服务）。
      const startedAt = Date.now()
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`OCR 一致性校验超时(${timeoutMs}ms)`)), timeoutMs)
      })
      const runOcrSerialOnce = async (): Promise<[RecognizedItem[], RecognizedItem[]]> => {
        const a = await this.ocrService.recognizeConsistencyItems([srcN.buf])
        const b = await this.ocrService.recognizeConsistencyItems([procN.buf])
        return [a, b]
      }
      /**
       * P-074 R6c：**偶发失败重试一次**。
       *
       * 侧车抛 `std::exception` 是「同一张图时好时坏」——不是稳定故障，隔一两秒再打一次
       * 大概率就过（R4 生产实测：紧接的两轮，前一轮 16.7s 归 unavailable 回退、下一轮
       * 19.6s 正常通过）。而 `inferFailThreshold=2`（D-129）会把连续两次失败升级成
       * **重启侧车**，代价是 20~40s 冷启——先重试一次，比直接重启划算得多。
       *
       * 三条硬约束：
       *   · 只重试「非超时」失败：超时说明预算已经烧掉，再试只会让用户更晚拿到回退；
       *   · 只在预算还剩 ≥ `IMG_OCR_RETRY_MIN_LEFT_MS`（默认 15s，够两次识别）时重试；
       *   · 只重试一次，仍失败照旧回退原图并归因 `unavailable`（R2 口径不变）。
       *
       * 重试发生在**同一个 45s 计时器之内**，所以总墙钟不变，不会拖成 90s。
       */
      const runOcrSerial = async (): Promise<[RecognizedItem[], RecognizedItem[]]> => {
        try {
          return await runOcrSerialOnce()
        } catch (err) {
          const msg = String((err as Error)?.message || err)
          if (/超时/.test(msg)) throw err
          const left = timeoutMs - (Date.now() - startedAt)
          const minLeft = Number(process.env.IMG_OCR_RETRY_MIN_LEFT_MS || 15000)
          if (left < minLeft) {
            console.warn(`[image] OCR 一致性校验失败，且预算不足重试（剩 ${left}ms < ${minLeft}ms）：${msg}`)
            throw err
          }
          const delayMs = Number(process.env.IMG_OCR_RETRY_DELAY_MS || 1200)
          console.warn(`[image] OCR 一致性校验首次失败（预算剩 ${left}ms），${delayMs}ms 后重试一次：${msg}`)
          await new Promise((r) => setTimeout(r, delayMs))
          const out = await runOcrSerialOnce()
          console.log('[image] OCR 一致性校验重试成功（首次失败属侧车偶发，不归因图片）')
          return out
        }
      }
      const [srcItems, procItems] = await Promise.race([runOcrSerial(), timeout])

      // ③ 一致性度量（D-187 新口径：score = min(多重集召回, 题数单向保留)）
      const threshold = Number(process.env.IMG_OCR_MIN_SCORE || OCR_CONSISTENCY_THRESHOLD)
      const consistency = compareRecognized(srcItems, procItems, threshold)
      // 卡在哪一条要一眼可见：msRecall 低 = 字丢了；countKeep 低 = 整块题丢了。
      // 旧指标（Jaccard/length）一并记，便于与改口径前的日志横向对比。
      const bottleneck = consistency.msRecall <= consistency.countKeep ? 'msRecall' : 'countKeep'
      console.log(
        `[image] OCR 一致性校验：score=${consistency.score.toFixed(3)} ` +
          `(msRecall=${consistency.msRecall.toFixed(3)} countKeep=${consistency.countKeep.toFixed(3)} ` +
          `[旧]Jaccard=${consistency.charOverlap.toFixed(3)} length=${consistency.lengthRatio.toFixed(3)} ` +
          `prec=${consistency.precision.toFixed(3)}) ` +
          `阈值 ${threshold} → ${consistency.similar ? '接受处理图' : `回退原图(${bottleneck})`}`,
      )
      await collectDomainMetrics()
      return {
        accept: consistency.similar,
        verified: true,
        consistency,
        reason: consistency.similar
          ? undefined
          : `识别一致性偏低(${bottleneck} ${consistency.score.toFixed(2)} < ${threshold})`,
        // P-074 R2：只有「比拼做完了、分不够」才算图片退化；其余归服务侧。
        reasonCode: consistency.similar ? undefined : 'low-score',
        imageMetrics: domainMetrics,
        imageMetricsError: domainError,
      }
    } catch (e) {
      // 校验本身失败时回退原图，而不是把「未经验证的处理图」直接交给用户。
      // 全项目红线「宁可不处理，不能处理坏」（智能高清方法论 §4）：
      // 旧实现 catch 默认 accept:true，等于校验挂了就放行，正好会把处理坏的图发出去。
      const msg = (e as Error).message
      // P-074 R2：把「校验没做成」与「图片退化」分开记账——这两种失败面向用户必须说不同的话。
      //   超时：45s 内两张图没比完（侧车排队/半死）；其余（侧车 5xx、推理 std::exception、
      //   无结果）统一归「服务不可用」。两类都仍然回退原图，变的只是归因与文案。
      const reasonCode: 'timeout' | 'unavailable' = /超时/.test(msg) ? 'timeout' : 'unavailable'
      console.warn(`[image] OCR 一致性校验失败，回退原图（${reasonCode}，服务侧）：`, msg)
      // R9：OCR 失败时**更**需要图像域指标——用来区分「图本身就烂」与「侧车坏了」。
      await collectDomainMetrics()
      return {
        accept: false,
        verified: false,
        reason: `一致性校验未完成：${msg}`,
        reasonCode,
        imageMetrics: domainMetrics,
        imageMetricsError: domainError,
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /**
   * 仅对「同源/同组织」域名透传鉴权头，避免把运行时令牌泄露给任意第三方 CDN。
   * 覆盖 Coze / 火山引擎 / 字节系回传域名；其余一律不带头（也足够，公网图无需鉴权）。
   */
  private static SAFE_FORWARD_HOSTS = ['coze', 'volcengine', 'byteimg', 'bytedance', 'volces']

  private static allowForwardHeaders(url: string): boolean {
    try {
      const host = new URL(url).hostname.toLowerCase()
      return ImageService.SAFE_FORWARD_HOSTS.some((h) => host.includes(h))
    } catch {
      return false
    }
  }

  private async download(url: string, forwardHeaders?: Record<string, string>): Promise<Buffer> {
    // SSRF 防护：拦截指向内网 / 链路本地 / 回环的地址（含每一跳重定向）
    await assertSafeHttpUrl(url)
    return new Promise((resolve, reject) => {
      // 地址形态预检：历史上有调用方把对象 key（`tmp/…`）或开发者工具临时路径
      // （`http://tmp/wx…`）当图片 URL 传进来，此时会被当成主机名去 DNS 解析，
      // 报 `getaddrinfo ENOTFOUND tmp` 这种完全看不出根因的错误。
      // 这里先拦一道，给出能直接定位的文案。
      const host = (() => {
        try {
          return new URL(url).hostname
        } catch {
          return ''
        }
      })()
      if (!host || (host !== 'localhost' && !host.includes('.'))) {
        reject(
          new Error(
            `图片地址不是可访问的网络地址（${String(url).slice(0, 80)}）。` +
              `请确认图片已成功上传，不要把对象 key 或本地临时路径当 URL 使用`,
          ),
        )
        return
      }
      const mod = url.startsWith('https:') ? https : http
      const reqHeaders =
        forwardHeaders && ImageService.allowForwardHeaders(url) ? { ...forwardHeaders } : {}
      const req = mod.get(url, reqHeaders, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          this.download(res.headers.location, forwardHeaders).then(resolve, reject)
          res.resume()
          return
        }
        if (res.statusCode !== 200) {
          res.resume()
          reject(new Error(`下载处理图失败(status ${res.statusCode})`))
          return
        }
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve(Buffer.concat(chunks)))
        res.on('error', reject)
      })
      req.setTimeout(60000, () => req.destroy(new Error('下载处理图超时')))
      req.on('error', reject)
    })
  }

  /**
   * 从 `http(s)://127.0.0.1:<port>/api/storage/files/<key>` 解析出 `<key>`。
   * 非「本机 local storage 读取路由」一律返回 null，交给正常 HTTP 下载。
   */
  private static localFileKey(url: string): string | null {
    try {
      const u = new URL(url)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
      const host = u.hostname.toLowerCase()
      if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return null
      const m = u.pathname.match(/^\/api\/storage\/files\/(.+)$/)
      return m ? decodeURIComponent(m[1]) : null
    } catch {
      return null
    }
  }

  /**
   * 识别调用方误传的**裸对象 key**（如 `tmp/d4/abc.webp`、`blobs/xx/…/original.webp`）。
   *
   * 背景（思傅 2026-10-19 实测）：前端曾把微信开发者工具的临时文件路径
   * `http://tmp/wx1a2b3c.png` 当成「远程图片 URL」直接复用、根本没上传。
   * 后端拿到后 `http.get()` 把 `tmp` 当主机名解析 → `getaddrinfo ENOTFOUND tmp`，
   * 前端只显示「全页 OCR 失败」，看不出是地址根本没上传。
   * 这里把裸 key 兜底成「按 key 取对象」，并给出**可读**的错误文案。
   */
  private static asStorageKey(maybeKey: string): string | null {
    const s = (maybeKey || '').trim()
    if (!s || /^https?:\/\//i.test(s)) return null
    if (!/^(tmp|blobs)\/[^\s]+\.[a-z0-9]+$/i.test(s)) return null
    return s
  }

  /**
   * 取图入口：**优先识别自家 local storage 的回环 URL 直接读盘**，其余走 HTTP。
   *
   * 背景（思傅 2026-10-19 实测）：线上容器未配 Supabase 时退回 local 驱动，
   * 对外给出的 image_url 是 `http://127.0.0.1:<port>/api/storage/files/…`，
   * 后续处理再拿这个 URL 去 HTTP 下载 → 404 → 前端弹「智能高清失败」。
   * 直读绕开该问题，且不改变 supabase 驱动下的任何行为。
   */
  private async fetchImage(
    url: string,
    forwardHeaders?: Record<string, string>,
  ): Promise<Buffer> {
    const key = ImageService.localFileKey(url)
    if (key) {
      // D-091（思傅 2026-11-18，打印清晰度治本）：裁剪取图优先读同 hash 目录的
      // original 原图（display 是 1600px + WebP q80 有损，切出来的块再合成会糊）。
      // 读不到原图回退 display 本身，绝不阻断裁剪/识别。
      const original = await this.storageService.readOriginalFor(key)
      if (original) return original.buffer
      const buf = await this.storageService.readLocalObject(key)
      if (buf) return buf
    }
    // 兜底：裸对象 key —— 直接按 key 取，别再拿去当主机名解析
    const bare = ImageService.asStorageKey(url)
    if (bare) {
      // 裸对象 key 直接按 key 读盘/读对象存储（local 读盘、supabase 服务端 download），
      // 不再绕一圈 HTTP 回 127.0.0.1：既修「容器回环地址打不通」的故障，也消除 SSRF 面
      //（download 从此只接真正的公网地址，loopback 由 assertSafeHttpUrl 一并拦截）。
      const buf = await this.storageService.readObject(bare)
      if (!buf) throw new Error(`读取对象失败（${bare}）`)
      return buf
    }
    return this.download(url, forwardHeaders)
  }

  /**
   * 【阶段二】去手写 V2：mask + 局部修复 + blend
   *
   * 与 `process()`（图生图重绘）的本质区别：
   *
   *   旧路径：把整图交给生成模型**重画一张** → 必然重排、必丢边缘、必变色。
   *   本方法：① 分割出手写 mask → ② 只修复 mask 区域 → ③ **非 mask 像素原样保留**。
   *
   * 第 ③ 步的 blend 公式 `out = inpainted*(1-mask) + original*mask`
   * 是"**绝不重排**"的数学保证 —— 非手写区域的像素根本没被替换过。
   *
   * 验收指标：`unmodifiedRegionSimilarity` 必须接近 1。
   */
  async eraseV2(
    userId: string,
    dto: ProcessImageDto,
    forwardHeaders: Record<string, string>,
  ): Promise<ImageProcessResult & { debug?: Record<string, unknown> }> {
    if (!dto.image_url) throw new BadRequestException('image_url 不能为空')

    // 原图
    const fwd = HeaderUtils.extractForwardHeaders(forwardHeaders)
    const srcBuffer = await this.fetchImage(dto.image_url, fwd)
    const srcMeta = await readMeta(srcBuffer)

    // ① 分割：拿到手写 mask（VLM 优先，失败降级色域阈值；manual_regions 无条件并入）
    //    erase_mode='color'：红/蓝笔批改卷走「仅色域+印刷保护」，避免深色/槽位通道吞印刷（v18.2）
    //    ⭐ v20.2 默认 'hybrid'：色域红笔 + 红笔空间先验黑笔（教师只批改学生写过的地方）。
    //       实测 4 张英语灰报：黑笔去除 0.60~0.64（此前 0.003~0.013），印刷误删 ≤0.001。
    //       无红笔卷自动回退 union（segmenter 内自适应，debug.mode=union(hybrid-fallback)），
    //       因此默认值从 union 升级为 hybrid 是安全的——两种场景都覆盖。
    //       显式传 erase_mode='union' 可强制旧三通道并集。
    // ⭐ v21.5 合成策略：默认 'word'（只擦确信手写，疑罪从无）；'union_generic' 为备选。
    //    旧模式 'color' / 'union' 保持原语义，不经词通道。
    //    base mask 对 word / union_generic 统一取 hybrid（词通道在其之上做门控）。
    // ⭐ v21.7 确认：缺省（含显式 'word'）→ 'word'。最终 mask 由 discriminateWords 逐词疑罪从无裁定，
    //    red-ink-prior 的 hybrid 黑笔路径**不**进入 word 路径（仅 'union'/'union_generic' 模式才并入）。
    //    因此"红笔压印刷"的修复（minDomainRatio / 几何过滤）主要发生在 union 路径；word 路径靠
    //    逐词判别器二次把关，天然不受红对勾误判影响。
    const policy: 'word' | 'union_generic' | null =
      dto.erase_mode === 'union_generic' ? 'union_generic'
        : dto.erase_mode === 'union' || dto.erase_mode === 'color' ? null
          : 'word'   // 缺省（含显式 'word'）→ 只擦确信手写
    const seg = await buildHandwritingMask(srcBuffer, dto.image_url, forwardHeaders, {
      allowVlm: dto.use_vlm !== false,
      manualRects: dto.manual_regions,
      // ⭐ 基础分割默认**仍为 hybrid**（E3 门禁语义不变）；'word' / 'union_generic'
      //   是在这个基础 mask 之上叠加的「合成策略」，不是另一套分割模式。
      eraseMode: dto.erase_mode === 'color' ? 'color' : dto.erase_mode === 'union' ? 'union' : 'hybrid',
    })
    let mask = seg.mask
    if (policy) {
      try {
        mask = await buildEraseMask(srcBuffer, mask, policy)
      } catch (e) {
        // 词通道失败必须**降级到基础 mask**，绝不让用户拿不到结果
        console.warn(`[image] 去手写V2：合成策略 ${policy} 失败，降级为基础 mask（${String(e)}）`)
        mask = seg.mask
      }
    }

    // 没有手写 → 直接返回原图，不做任何改动（对用户最安全）
    if (mask.coverage <= 0.0001) {
      // 仍走存储优化管线：压缩 + 去重（原图未改动，但没必要原样存 PNG）
      const ing = await this.ingestService.ingest(srcBuffer, 'image/png')
      const key = ing.key
      const url = await this.storageService.getPublicUrl(key)
      console.log('[image] 去手写V2：未检测到手写区域，原样返回')
      return {
        url,
        key,
        ...this.ingestMeta(ing),
        timeline_id:
          dto.save === true
            ? await this.archive(userId, key, ing.sizeBytes, ing.thumbKey, ing.width, ing.height, ing.hash)
            : '',
        debug: {
          coverage: 0,
          usedVlm: seg.usedVlm,
          segDebug: seg.debug,
          note: '未检测到手写，原图返回',
          // ⭐ 必须带 notice：此前这里静默返回原图，前端当成功处理 → 用户看到「点了没反应」。
          // ⭐ 文案按**具体失败原因**定制（第八轮）：不同原因对应不同的可操作建议，
          //    笼统一句"没检测到"等于没说 —— 用户不知道下一步该改什么。
          notice: {
            level: 'info',
            title: '未检测到可擦除的手写',
            message: eraseHint(seg.debug),
          },
        },
      }
    }

    // 覆盖过大时保护：超过 70% 说明分割可能失效，避免把整页涂掉
    if (mask.coverage > 0.7) {
      throw new BadRequestException(
        `检测到的手写区域占比过高（${(mask.coverage * 100).toFixed(0)}%），为避免误擦整页已中止。请重试或改用「编辑裁剪」缩小范围。`,
      )
    }

    // ② 局部修复：只对 mask 区域重建
    //    默认用 'adaptive'（区域分类 + 差异化填充，方案A）：
    //      · 空白答题区 → 纸张底色填充（抹干净大面积手写）
    //      · 压在印刷体/横线上的区域 → 沿邻域结构把被截断的线/笔画延拓接回，
    //        而不是留一个底色缺口。
    //    'masked'/'median'/'blur'/'edge' 保留供特殊场景选择。
    const strategy: InpaintStrategy = dto.strategy || 'adaptive'
    const inpainted = await inpaint(srcBuffer, strategy, mask)

    // ③ Blend：只替换 mask 区域，其余像素取自原图
    const merged = await blendWithMask(srcBuffer, inpainted, mask)

    // 验收：非手写区域一致性（越接近 1 越说明"没重排"）
    const sim = await unmodifiedRegionSimilarity(srcBuffer, merged, mask)

    // 存储优化：结果图（AI 输出常为 2000px+ PNG）统一压缩转 WebP + 去重
    const ing = await this.ingestService.ingest(merged, 'image/png')
    const key = ing.key
    const url = await this.storageService.getPublicUrl(key)

    console.log(
      `[image] 去手写V2 完成：${srcMeta.width}x${srcMeta.height}；` +
        `mask 来源 ${seg.usedVlm ? 'VLM' : '色域阈值'}，覆盖 ${(mask.coverage * 100).toFixed(2)}%，` +
        `区域数 ${seg.rects.length}；修复策略 ${strategy}；` +
        `非手写区域一致性 ${(sim.similarity * 100).toFixed(2)}%（采样 ${sim.sampled} 像素）；` +
        `存储 ${(merged.length / 1024).toFixed(0)}KB → ${(ing.sizeBytes / 1024).toFixed(0)}KB`,
    )

    return {
      url,
      key,
      ...this.ingestMeta(ing),
      timeline_id:
        dto.save === true
          ? await this.archive(userId, key, ing.sizeBytes, ing.thumbKey, ing.width, ing.height, ing.hash)
          : '',
      debug: {
        coverage: mask.coverage,
        usedVlm: seg.usedVlm,
        regions: seg.rects.length,
        strategy,
        unmodifiedSimilarity: sim.similarity,
        srcSize: `${srcMeta.width}x${srcMeta.height}`,
        ...manualNotice(seg.debug, mask.debug),
      },
    }
  }

  /**
   * 【阶段三 / Phase 1】自动调正 = 几何纠偏（透视变换）。
   *
   * 与 `process()`（auto 走图生图重绘）的本质区别：
   *   旧路径：把整图交给生成模型**重画** → 必重排、必丢边缘、必变色。
   *   本方法：① 拿到文档四角 → ② 仅做透视变换把斜拍压平成正面矩形。
   *   像素未被重画，**内容 100% 保真** —— 这是它优于图生图的根本。
   *
   * 四角来源：
   *   - manual_corners（前端拉框，优先）：100% 精准、即时可用；
   *   - auto 自动检测：本期 detectDocumentCorners 返回 null（精准检测需 OpenCV 绑定，后续增强）。
   *   两者皆无 → 返回**原图**（不重画）+ debug.needManual 提示前端拉框（方案 §2.3 降级，绝不静默存坏图）。
   *
   * 灰度开关见 image.controller.ts：仅当 IMG_PIPELINE_MODE ∈ {new, hybrid} 时 auto 才进入本方法，
   * 否则回落到 process() 图生图兜底。
   */
  /**
   * 错题区域提取（路径 B：VLM 出题块粗框 + 本地红笔证据校验/收紧）。
   *
   * ⚠️ VLM 状态：本环境 COZE_API_TOKEN 未配置，VLM 调用 fail-open，
   *    全流程由本地证据层独立产出（blocks.source='local'，置信度刻意压低），
   *    debug.vlmError 写明原因，**绝不阻塞、绝不伪装成 VLM 结果**。
   *    配置凭证后传 imageUrl 即自动启用融合（blocks.source 变 'fused'）。
   */
  async wrongq(
    userId: string,
    dto: ProcessImageDto,
    forwardHeaders: Record<string, string>,
  ): Promise<{ blocks: WrongqBlock[]; debug: Record<string, unknown> }> {
    if (!dto.image_url) throw new BadRequestException('image_url 不能为空')
    const fwd = HeaderUtils.extractForwardHeaders(forwardHeaders)
    const srcBuffer = await this.fetchImage(dto.image_url, fwd)

    // 版面上下文单独构建一次：产裁图时要复用同一份（避免重复 straighten）
    const ctx = await buildLayoutContext(srcBuffer)
    // 阶段 A/B：对摆正后的 flatBuf 做全页 OCR，提供题号定界的题目单元（失败静默降级为紧框）
    let pageRegions: LocalOcrTextRegion[] = []
    try {
      pageRegions = await this.ocrService.recognizePageRegions(ctx.flatBuf)
    } catch {
      pageRegions = []
    }
    const result = await extractWrongQuestions(srcBuffer, {
      chromaMin: dto.wrongq_chroma_min ?? 14,
      allowVlm: dto.wrongq_allow_vlm === true,
      imageUrl: dto.image_url, // VLM 仅接受公网 URL
    }, ctx, pageRegions)

    const debug: Record<string, unknown> = {
      ...result.debug,
      medH: result.medH,
      cols: result.cols.map(([a, b]) => b - a),
      vlmUsed: result.vlmUsed,
    }
    if (result.vlmError) debug.vlmError = result.vlmError
    void userId

    // 可选：为每个题块产出 raw / enhanced / clean 三份裁图
    if (dto.wrongq_assets === true) {
      const assets: Array<Record<string, unknown>> = []
      for (const b of result.blocks) {
        try {
          const a = await renderBlockAssets(ctx.flatBuf, b, ctx)
          const rawIng = await this.ingestService.ingest(a.raw, 'image/png')
          const item: Record<string, unknown> = {
            id: b.id,
            verdict: b.verdict,
            raw: await this.storageService.getPublicUrl(rawIng.key),
            notes: a.notes,
          }
          if (a.enhanced) {
            const g = await this.ingestService.ingest(a.enhanced, 'image/png')
            item.enhanced = await this.storageService.getPublicUrl(g.key)
          }
          if (a.clean) {
            const g2 = await this.ingestService.ingest(a.clean, 'image/png')
            item.clean = await this.storageService.getPublicUrl(g2.key)
          }
          assets.push(item)
        } catch (e) {
          assets.push({ id: b.id, error: String((e as Error)?.message ?? e).slice(0, 120) })
        }
      }
      debug.assets = assets
    }

    return { blocks: result.blocks, debug }
  }

  /**
   * 错题提取（切块 → 逐块识别 → 题号关联）：POST /api/image/extract-wrong
   *
   * 落实《错题提取-技术文档.md》方案 v2 的 P0 核心：从"整图关联"纠正为"切块 + 逐块识别"。
   *
   * 流程（全程本地优先，零 VLM 依赖）：
   *  ① 本地切块：wrongq 引擎以红笔为锚点切出单道错题区域（allowVlm=false，绝不调用大模型）；
   *  ② 逐块识别：每块 → 裁 raw 图 → 入库拿 key/URL → 本地 OCR 侧车识别该区域文本；
   *  ③ 题号关联：从题面块区域文本与答案图文本各解析题号，按题号把"题面块"与"答案块"配对；
   *  ④ 返回切块级 items：question_image_keys=切块裁图 key、question_content=该区域 OCR 文本、
   *     answer_image_keys=整张答案图 key（按题号匹配到的答案文本填入 answer_content）。
   *
   * ⚠️ 与 recognize-pair 的本质区别：存的是"切出的题块图 + 区域文本"，而非整图。
   * 切块与逐块识别全程本地优先（wrongq 本地红线 + 本地 OCR 侧车），满足"尽量不依赖大模型"。
   */
  async extractWrong(
    userId: string,
    dto: ExtractWrongDto,
    forwardHeaders: Record<string, string>,
  ): Promise<ExtractWrongResult> {
    if (!dto.image_url) throw new BadRequestException('image_url 不能为空')
    const answerKeys = Array.isArray(dto.answer_image_keys) ? dto.answer_image_keys.filter(Boolean) : []
    const fwd = HeaderUtils.extractForwardHeaders(forwardHeaders)
    const srcBuffer = await this.fetchImage(dto.image_url, fwd)

    // P1-8 清晰度门禁：入口只算一次（拉普拉斯方差），低于阈值只是提示、不拦截（见 image-sharpness.ts）
    const quality = await estimateSharpness(srcBuffer)
    const qualityWarn = sharpnessHint(quality)

    // P1-14 自托管 VLM 升级层策略：默认关闭（OCR_LOCAL_VLM_MODE=off），外部依赖恒为 0；
    // 未配置模型时 enabled=false，下面不会发起任何外部请求。
    const vlmPolicy = localVlmPolicy()

    // ① 本地切块（红笔锚定 + 版面 + decideLocal），绝不调用 VLM
    const ctx = await buildLayoutContext(srcBuffer)

    // P2：叠加视图与改框重切必须基于【同一张】版面图——ctx.flatBuf 是 dewarp/摆正后的
    // 度量基准（blocks 坐标即它的像素空间），若让前端显示旋转前的原图会整体错位。
    // 故把 flatBuf 入库，以其 URL 作为 question_url 回传（ingest 带 sha256 去重，重复提取不增容）。
    const pageIng = await this.ingestService.ingest(ctx.flatBuf, 'image/png')
    const pageUrl = await this.storageService.getPublicUrl(pageIng.key)

    // 阶段 A 输入：全页 OCR 一次（侧车不可用时返回空，不阻断）。
    // regions 既供阶段 B（红笔锚点→题号定界的整题满框），也复用于下方 P1-12 纯版面兜底，避免重复 OCR；
    // layout（3.x 版面标题块）供 ②（#141）结构增强——补出文本规则识别不了的节标题。
    let pageRegions: LocalOcrTextRegion[] = []
    let pageLayout: LocalOcrLayoutBlock[] = []
    try {
      const page = await this.ocrService.recognizePage(ctx.flatBuf)
      pageRegions = page.regions
      pageLayout = page.layout
    } catch (e) {
      console.warn('[extract-wrong] 全页 OCR 不可用，阶段 A/B 回落紧框：', (e as Error)?.message ?? e)
    }

    const result = await extractWrongQuestions(
      srcBuffer,
      { chromaMin: 14, allowVlm: false },
      ctx,
      pageRegions,
      pageLayout,
    )

    // P1-12 纯版面兜底：红笔锚定未切出任何错题块（空白卷/打印卷/答案图等无红笔场景），
    // 改以"全页 OCR + 版面 + 题号"切块，解除"必须红笔"的硬前提（技术文档 §2.7 局限④）。
    let blocks = result.blocks
    let blockSource: WrongqBlockSource = blocks.length ? 'red' : 'none'
    if (!blocks.length && pageRegions.length) {
      try {
        const splitCtx: RowSplitContext = { w: ctx.w, h: ctx.h, medH: ctx.medH, cols: ctx.cols }
        const split = splitBlocksByNumber(pageRegions, splitCtx)
        if (split.blocks.length) {
          blocks = split.blocks
          blockSource = 'layout'
        }
      } catch (e) {
        console.warn('[extract-wrong] 纯版面兜底失败，按无切块处理：', (e as Error)?.message ?? e)
      }
    }

    // ③ 题号关联准备：先对答案图做本地 OCR + 结构化，建「题号 → 答案文本」映射
    const answerMap = new Map<number, string>()
    if (answerKeys.length) {
      try {
        const aUrls = await Promise.all(answerKeys.map((k) => this.storageService.getPublicUrl(k)))
        const parts: string[] = []
        for (const u of aUrls) {
          const t = await this.ocrService.recognizeBlockText(u)
          if (t) parts.push(t)
        }
        if (parts.length) {
          const struct = structureLocalItems(parts.join('\n\n'), {})
          for (const it of struct.items) {
            const p = parseQuestionNumber(it.question_content || '')
            if (p.num != null) answerMap.set(p.num, it.question_content)
          }
        }
      } catch (e) {
        console.warn('[extract-wrong] 答案图识别失败，跳过题号关联：', (e as Error)?.message ?? e)
      }
    }

    // P1-11 答案侧对称化：对答案图也按题号切块，让每道错题块挂「对应的答案块裁图」
    // 而非整张答案图（技术文档 §2.7 局限 ③）。仅在切块成功时生效；任何失败都回退为整张
    // 答案图（P0 行为），不阻断主链路。
    const answerBlockMap = new Map<number, string[]>()
    if (answerKeys.length) {
      try {
        // ⑧ 答案侧切块同样走 ingest，受同一上限守卫（与错题块共用 MAX_EXTRACT_BLOCKS）
        let answerIngested = 0
        answerLoop: for (const ak of answerKeys) {
          const aUrl = await this.storageService.getPublicUrl(ak)
          const aBuf = await this.fetchImage(aUrl, fwd)
          const aCtx = await buildLayoutContext(aBuf)
          const aRegions = await this.ocrService.recognizePageRegions(aCtx.flatBuf)
          if (!aRegions.length) continue
          const aSplitCtx: RowSplitContext = { w: aCtx.w, h: aCtx.h, medH: aCtx.medH, cols: aCtx.cols }
          const aBlocks = splitBlocksByNumber(aRegions, aSplitCtx).blocks
          for (const ab of aBlocks) {
            if (answerIngested >= MAX_EXTRACT_BLOCKS) {
              console.warn(`[extract-wrong] 答案侧切块已达上限 ${MAX_EXTRACT_BLOCKS}，停止切块`)
              break answerLoop
            }
            answerIngested++
            const { x0: ax0, y0: ay0, x1: ax1, y1: ay1 } = ab.box
            const aCrop = await sharp(aCtx.flatBuf)
              .extract({ left: ax0, top: ay0, width: Math.max(1, ax1 - ax0 + 1), height: Math.max(1, ay1 - ay0 + 1) })
              .png()
              .toBuffer()
            const aIng = await this.ingestService.ingest(aCrop, 'image/png')
            const aCropUrl = await this.storageService.getPublicUrl(aIng.key)
            const aText = await this.ocrService.recognizeBlockText(aCropUrl)
            const ap = parseQuestionNumber(aText)
            if (ap.num != null) {
              const arr = answerBlockMap.get(ap.num) ?? []
              arr.push(aIng.key)
              answerBlockMap.set(ap.num, arr)
            }
          }
        }
      } catch (e) {
        console.warn('[extract-wrong] 答案侧切块失败，回退整张答案图：', (e as Error)?.message ?? e)
      }
    }

    // ② 逐块识别：只取被标记（非"对"）的区域作为错题；若全为"对"则回退取全部块
    const wrongBlocks = blocks.filter((b) => b.verdict !== 'correct')
    const blocksToUse = wrongBlocks.length ? wrongBlocks : blocks

    // ⑧ 配额预检 + 切块数上限（技术文档 §2.7 ⑧）：
    // 此前逐块 ingest 绕过 upload 层 checkUpload，QUOTA_MODE=block 时不拦截；
    // 此处入库前补预检，仅 block 模式且超限才真正拦截（其余模式只记日志，与上传一致）。
    const quotaDecision = await guardExtractQuota({
      blocksToUse,
      srcBuffer,
      ctx,
      userId,
      quotaService: this.quotaService,
    })

    const items: RecognizedItem[] = []
    const unmatched: string[] = []

    // ⑨ 逐块 OCR 有限并发（技术文档 §2.7 ⑨）：
    // 原串行 for 循环下 N 块 = N 次顺序 IO 往返（ingest→取URL→OCR→分离），主链路被拉慢。
    // 改为块内链路顺序不变（OCR 依赖落库后的公开 URL）、块间限 OCR_CONCURRENCY 路并发，
    // 既提速主链路又不打爆本地 OCR 侧车。worker 内保留原「块失败仅 warn+跳过」容错，
    // 单块异常不连坐其余块；结果按原顺序收集，后续层级合并/查重语义不变。
    const OCR_CONCURRENCY = 4
    const blockResults = await mapWithConcurrency(
      blocksToUse,
      async (b) => {
        try {
          const item = await this.recognizeBlockRegion({
            ctx,
            box: b.box,
            answerMap,
            answerBlockMap,
            answerKeys,
            onUnmatched: (tag) => unmatched.push(tag),
            blockId: b.id,
          })
          if (!item) return null
          return { ...item, box: b.box, verdict: b.verdict, question_label: b.questionLabel }
        } catch (e) {
          console.warn(`[extract-wrong] 块#${b.id} 处理失败，跳过：`, (e as Error)?.message ?? e)
          return null
        }
      },
      OCR_CONCURRENCY,
    )
    for (const r of blockResults) {
      if (r) items.push(r)
    }

    // P1-10 层级合并：大题含小题时，子题继承大题题干、补 level/parent_index（解决"无本之木"）
    const hier = inferHierarchy(items)
    const mergedItems = hier.items
    linkHierarchy(mergedItems)

    // P1-13 知识点关键词候选（本地轻量抽取，非分类器结论；存到 timeline_items.tags）
    attachKeywordTags(mergedItems)

    // P1-13 题目查重：批内近重复合并（SimHash 汉明距离 ≤3；题面过短不查重，避免误并相似但不同的题）
    const dedup = dedupItems(mergedItems, { threshold: 3, minLen: 8 })
    const finalItems = dedup.items

    // P2-16 错因分析：基于已分离的 stem/wrong_answer/solution 做本地规则引擎分类（SBERT 仅可选升级钩子）
    await attachErrorAnalysis(finalItems)

    return {
      items: finalItems,
      unmatched_questions: unmatched,
      answer_image_keys: answerKeys,
      // P3：全页 OCR 文本（分段）——与 items 同源 regions，供选择粘贴面板补全题干/答案
      page_text: buildSegments({ regions: pageRegions }).map((s) => ({
        text: s.text,
        box: { x0: s.box.x0, y0: s.box.y0, x1: s.box.x1, y1: s.box.y1 },
        col: s.col,
        kind: s.kind,
        lines: s.lines,
        source: s.source,
      })),
      quality: {
        sharpness: quality.score,
        sharp: quality.sharp,
        hint: qualityWarn,
        sample_size: quality.sampleSize,
      },
      block_source: blockSource,
      deduped: dedup.removed,
      debug: {
        blockSource,
        vlmMode: vlmPolicy.mode,
        vlmEnabled: vlmPolicy.enabled,
        vlmReason: vlmPolicy.reason,
        quotaMode: quotaDecision.mode,
        quotaAllowed: quotaDecision.allowed,
        estIngestBytes: quotaDecision.estIngestBytes,
        blocksTotal: blocks.length,
        itemsBeforeDedup: mergedItems.length,
        redCoverage: result.debug?.redCoverage,
        inferredHierarchy: hier.inferred,
        // D-235：本页是否摆正失败（true ⇒ 框/文字可能缺行；排查「错题少了几道」先看这里）
        rectifyFailed: ctx.rectifyFailed === true,
      },
      // P2 叠加视图：全部系统块（含非错题块，供用户改框/补捞）+ 页面尺寸 + 题面图 URL
      blocks: blocks.map((b) => ({ id: b.id, box: b.box, verdict: b.verdict, question_label: b.questionLabel })),
      page: { w: ctx.w, h: ctx.h },
      question_url: pageUrl,
    }
  }

  /**
   * #150 人工辅助错题整理：全页 OCR 文本栏（POST /api/image/ocr-page）。
   *
   * 摆正（dewarp/纠偏）→ 全页 OCR（侧车）→ 阅读序平铺。
   * 不做红笔检测、不切块、不落库 items——用户在右侧文本栏自行选择拷贝，
   * 再把文字/裁剪图粘进底部粘贴栏（人工完成"哪题是错题"的判断）。
   * OCR 由用户手动触发（快速/精准二选一，见 OcrPageDto.mode），不再选图后自动跑。
   *
   * 服务不可用（侧车未启动/引擎未部署）显式抛 BadRequest，前端提示重试或手动输入；
   * 侧车可达但本次无文字 → 返回空文本栏（正常）。
   */
  /**
   * #121：同一份页面图重复识别（用户在编辑器里反复触发/再次打开）不必重跑引擎 ——
   * precise 全链路单页 ~17s(dewarp)+~50s(PP-StructureV3)，fast 也 1~3s，缓存收益明显。
   * 键 = 图内容指纹 + mode + rectify（rectify 会改输入并影响结果，必须进键）。
   * 命中时**连摆正图的暂存都省掉**（不再 ingest 一份重复对象）。
   */
  async ocrPage(
    dto: OcrPageDto,
    forwardHeaders: Record<string, string>,
  ): Promise<OcrPageResult> {
    const hash = contentHashFromRef(dto.image_url || '')
    const ref: Parameters<OcrCacheService['get']>[0] | null = hash
      ? {
          contentHashes: [hash],
          kind: 'page',
          mode: dto.mode === 'fast' ? 'fast' : 'precise',
          // ⚠️ `fig-v1`：P-031 r4 起结果里多了 page_figures。不把它写进缓存键，
          //    旧的精确模式缓存会继续命中「没有图块」的旧结果 ⇒ 补图永远拿不到东西，
          //    且用户会觉得「改了跟没改一样」。改结果结构就要让它自然失效。
          // `fig-v2-topgap`（D-205）：开启顶部漏检补检后，旧缓存里**缺首行**的结果必须失效，
          //    否则用户重试同一张图仍拿到旧结果，等于修复没生效。
          extra: `${dto.rectify === false ? 'no-rectify' : 'rectify'}|fig-v2-topgap`,
        }
      : null
    if (ref) {
      const hit = await this.ocrCache.get<OcrPageResult>(ref, { force: dto.force })
      if (hit) return hit
    }
    const out = await this.ocrPageInner(dto, forwardHeaders)
    // 🔴 D-235：**降级结果不许进缓存**。摆正失败时结果是「可能缺行」的次品，
    // 一旦写进缓存，用户点「重新识别」（不 force 的入口）仍会拿到同一份缺页结果，
    // 等于修复没生效；也挡住「换一侧车恢复后仍命中旧次品」。
    if (ref && out.rectify_failed !== true) await this.ocrCache.set(ref, out)
    return out
  }

  /**
   * OCR 侧车预热（D-079）：前端在「点识别之前」先调一次，把侧车冷启动
   * （systemctl start + 探针预热约 15s）从识别请求的 60s 预算里挪出来。
   * 永不抛错，只回报状态。
   */
  async warmupOcrSidecar(): Promise<{ ready: boolean; disabled: boolean; sleeping: boolean; elapsedMs: number }> {
    return this.ocrService.warmupSidecar()
  }

  private async ocrPageInner(
    dto: OcrPageDto,
    forwardHeaders: Record<string, string>,
  ): Promise<OcrPageResult> {
    if (!dto.image_url) throw new BadRequestException('image_url 不能为空')
    const fwd = HeaderUtils.extractForwardHeaders(forwardHeaders)

    // 下载 → 版面 → 暂存 三段各自兜底：这些环节历史上都是裸抛，
    // 一旦失败（URL 失效/侧车超时/sharp 处理异常）直接变 500
    // "Internal server error"，用户与排查者都无从下手。
    // 典型场景：上传拿到的是 temp 对象（24h 回收），隔天再点识别即 404 → 500。
    // 现在统一转成 400 + 可读文案，前端 toast 能直接显示原因。
    const brief = (e: unknown): string => {
      const m = (e as Error)?.message ?? String(e)
      return m.length > 120 ? m.slice(0, 120) + '…' : m
    }

    let srcBuffer: Buffer
    try {
      srcBuffer = await this.fetchImage(dto.image_url, fwd)
    } catch (e) {
      const reason = brief(e)
      console.error(`[ocr-page] 页面图下载失败 url=${dto.image_url}:`, reason)
      throw new BadRequestException(
        /404|410|status 4/.test(reason)
          ? `页面图已失效（${reason}）。临时图片有保管期限，请重新选择图片后再试`
          : `页面图下载失败（${reason}），请检查网络后重试`,
      )
    }

    // ⭐ 摆正开关（dto.rectify，默认 true）：
    //   整页拍照图 → 需要几何摆正（歪斜/透视），摆正图同时作为前端展示与裁剪的基准
    //   （OCR box 坐标都在它的像素空间）；
    //   「已裁好的小题图」→ 本身就是在摆正图上切出的正矩形，再摆一次不但无收益，
    //   还会二次透视把小图拉塌（历史故障：37×39 裂图）。故支持 rectify=false 跳过。
    const rectify = dto.rectify !== false
    let flatBuf = srcBuffer
    let pageW = 0
    let pageH = 0
    let orientSuspect = false
    // 🔴 D-235：摆正降级必须让用户知道（弯曲/拍歪图上轻量几何完全无效，会漏行）
    let rectifyFailed = false
    let rectifyNotice: OcrPageResult['notice'] | undefined
    // D-236：留一份版面上下文给「识别后质量自检」用（只有摆正路径才有 ink；
    // rectify=false 的裁图 OCR 没有 ctx，自检直接跳过——小图本来也不该有版面级缺行）
    let layoutCtx: LayoutContext | null = null
    if (rectify) {
      let ctx: LayoutContext
      try {
        ctx = await buildLayoutContext(srcBuffer)
      } catch (e) {
        const reason = brief(e)
        console.error('[ocr-page] 版面分析失败:', reason)
        throw new BadRequestException(`版面分析失败（${reason}），请重新选择图片或稍后重试`)
      }
      flatBuf = ctx.flatBuf
      pageW = ctx.w
      pageH = ctx.h
      orientSuspect = ctx.orientSuspect === true
      rectifyFailed = ctx.rectifyFailed === true
      layoutCtx = ctx
      if (rectifyFailed) {
        console.warn(
          `[ocr-page] 本页未能自动摆正（${ctx.rectifyErrorCode ?? 'unknown'}，尝试 ${ctx.rectifyAttempts ?? 0} 次）：` +
            `${ctx.rectifyReason ?? ''} ⇒ 已按轻量几何兜底，结果可能缺行，随结果下发 notice`,
        )
        rectifyNotice = {
          // 用户可见文案：只说「没摆平 / 可能缺行 / 可以怎么做」，⛔ 不露侧车、HTTP、字符数
          level: 'warn',
          title: '页面未能自动摆正',
          message:
            '这张图有弯曲或拍歪，本次没能自动摆平，识别结果可能漏掉部分内容。' +
            '可以点开这张图的「编辑 → 自动调正」手动摆平后再识别，或换个角度重拍一张。',
        }
      }
    } else {
      try {
        // 不做几何摆正，仅统一通道/去掉 alpha（PNG 带透明会让 OCR 侧车出怪结果）
        flatBuf = await sharp(srcBuffer).removeAlpha().toColourspace('srgb').png().toBuffer()
        const meta = await sharp(flatBuf).metadata()
        pageW = meta.width ?? 0
        pageH = meta.height ?? 0
      } catch (e) {
        const reason = brief(e)
        console.error('[ocr-page] 页面图预处理失败:', reason)
        throw new BadRequestException(`页面图预处理失败（${reason}），请重新选择图片`)
      }
    }

    // 未摆正时不重新暂存：原 URL 即可用，省一次对象存储写入（裁图 OCR 走此路）
    let pageUrl = dto.image_url
    if (rectify) {
      try {
        const pageIng = await this.ingestService.ingest(flatBuf, 'image/png')
        pageUrl = await this.storageService.getPublicUrl(pageIng.key)
      } catch (e) {
        const reason = brief(e)
        console.error('[ocr-page] 摆正图暂存失败:', reason)
        throw new BadRequestException(`页面图暂存失败（${reason}），请稍后重试`)
      }
    }

    const mode = dto.mode === 'fast' ? 'fast' : 'precise'
    let pageRegions: LocalOcrTextRegion[] = []
    let pageBlocks: Ppsv3Block[] = []
    try {
      const page =
        mode === 'fast'
          ? await this.ocrService.recognizePageFast(flatBuf)
          : await this.ocrService.recognizePageForPanel(flatBuf)
      pageRegions = page.regions
      pageBlocks = page.blocks
    } catch (e) {
      // 透传真实错误（含 stderr 摘录/侧车不可达原因），不再换成泛化文案——
      // 否则前端只能看到「识别失败，请重试」，用户与排查者都无从下手。
      const reason = (e as Error)?.message ?? String(e)
      console.warn(`[ocr-page] ${mode} 模式识别失败:`, reason)
      throw new BadRequestException(`${mode === 'fast' ? '快速' : '精准'}识别失败：${reason}`)
    }

    // ⭐ 分段（不再是「一行一段」）：
    //   精准路径直接取 PP-StructureV3 的版面块（引擎已完成阅读序 + 区内行合并成段）；
    //   快速路径（RapidOCR 无版面能力）走行级递归 XY-Cut + 间隙/缩进/题号断段。
    //   排序是 OCR 成功后的收尾，同样兜底：它抛错会把一次成功的识别整个变成 500。
    let pageText: PageTextSegment[]
    try {
      pageText = buildSegments({ regions: pageRegions, blocks: pageBlocks }).map((s) => ({
        text: s.text,
        box: { x0: s.box.x0, y0: s.box.y0, x1: s.box.x1, y1: s.box.y1 },
        col: s.col,
        kind: s.kind,
        lines: s.lines,
        source: s.source,
      }))
    } catch (e) {
      const reason = brief(e)
      console.error('[ocr-page] 识别结果整理失败:', reason)
      throw new BadRequestException(`识别结果整理失败（${reason}），请重试或改用手动输入`)
    }

    // P-031 r4：图形块（版面分析给出）。**图上没有文字**，文字分段里它等于空白，
    // 前端按题号定位就会把图切在外面（真机第 20 题的平行四边形下半截被切掉）。
    // 这里单独下发，前端只在「补图」阶段消费；拿不到（快速模式 / 侧车缺席）就是空数组，
    // 前端必须按空数组降级，结果与不补图时逐像素一致。
    let pageFigures: SegmentFigure[] = []
    try {
      pageFigures = extractFigures(pageBlocks)
    } catch (e) {
      console.warn('[ocr-page] 图形块提取失败:', brief(e))
    }

    // D-236 P1：识别后质量自检 —— 「页面上看得见的墨迹，有多少没有被任何文字框认领」。
    // 全部复用已有产出（`ctx.ink` + 本次 `regions/blocks`），无额外 OCR / 网络 / 存储；
    // 单页增量只有一次 O(w×h) 的 mask 写入与一次求交。
    // ⚠️ 当前是**灰度期（文档 S6 第一步）**：只写日志 + 下发数值，
    // ⛔ 前端不得据此弹提示 —— 阈值尚未用样本标定，误报会耗尽提示信任（D-150/Q2 已踩过一次）。
    let quality: OcrPageResult['quality'] | undefined
    if (layoutCtx) {
      try {
        const a = assessOcrCoverage(layoutCtx, pageRegions, pageBlocks, coverageThresholdsFor(mode))
        quality = {
          checked: a.checked,
          uncov_ink: a.uncovInk,
          band_max: a.bandMax,
          band_ink: a.bandInk,
          row_coverage: a.rowCoverage,
          char_density: a.charDensity,
          suspect: a.suspect,
          verdicts: a.verdicts,
        }
        // 灰度观测口径：一行日志就能统计真实 suspect 率（复核定标用）
        console.log(
          `[ocr-page] 覆盖自检 mode=${mode} checked=${a.checked}` +
            `${a.skipReason ? `（${a.skipReason}）` : ''} ` +
            `uncovInk=${a.uncovInk} bandMax=${a.bandMax} bandInk=${a.bandInk} ` +
            `rowCov=${a.rowCoverage} chars=${a.chars} ink=${a.inkTotal} ` +
            `exempt=${a.exemptRatio} regions=${a.regionCount} ` +
            `suspect=${a.suspect}${a.verdicts.length ? `(${a.verdicts.join(',')})` : ''}`,
        )
      } catch (e) {
        // 自检是旁路观测：⛔ 绝不能因为它抛错把一次成功的识别变成 500
        console.warn('[ocr-page] 覆盖自检失败（已忽略）:', brief(e))
      }
    }

    return {
      page: { w: pageW, h: pageH },
      page_text: pageText,
      page_figures: pageFigures,
      image_url: pageUrl,
      // 朝向未经 OCR 消歧（侧车缺席）：前端可提示"本页可能侧躺，识别结果供参考"
      orient_suspect: orientSuspect,
      // D-235：摆正失败（已重试）⇒ 结果可能缺行，必须让用户看见
      ...(rectifyFailed ? { rectify_failed: true } : {}),
      ...(rectifyNotice ? { notice: rectifyNotice } : {}),
      // D-236：覆盖自检数值（灰度期只观测，前端暂不消费）
      ...(quality ? { quality } : {}),
    }
  }

  /**
   * P2：单块「裁图 → ingest → 块 OCR → 题号扫描 → 答案解析 → 语义分离」链路。
   *
   * extract-wrong（系统框批量）与 extract-wrong-recrop（用户框单个）共用——
   * 改框前后识别质量一致，避免两套逻辑漂移。答案解析两条路径：
   *  - presetAnswer：前端透传（recrop；框变更不重跑整张答案图 OCR）；
   *  - answerMap/answerBlockMap：按区域扫出的题号现查（extract-wrong 批量）。
   */
  private async recognizeBlockRegion(opts: {
    ctx: LayoutContext
    box: PageBox
    presetAnswer?: { content: string; imageKeys: string[] }
    answerMap?: Map<number, string>
    answerBlockMap?: Map<number, string[]>
    answerKeys?: string[]
    onUnmatched?: (tag: string) => void
    blockId?: number
  }): Promise<RecognizedItem | null> {
    const { ctx, box } = opts
    const { x0, y0, x1, y1 } = box
    const cropW = Math.max(1, x1 - x0 + 1)
    const cropH = Math.max(1, y1 - y0 + 1)
    // 只取裁图，不复用 renderBlockAssets：后者会无条件重算 enhanced(2x 超分) 与
    // clean(去手写 mask+inpainting)，而本流程只用 raw —— 用它会让每块白跑两轮重计算。
    const cropBuf = await sharp(ctx.flatBuf)
      .extract({ left: x0, top: y0, width: cropW, height: cropH })
      .png()
      .toBuffer()
    const ing = await this.ingestService.ingest(cropBuf, 'image/png')
    const cropKey = ing.key
    const cropUrl = await this.storageService.getPublicUrl(cropKey)

    // 一次本地 OCR 同时取回「整块文本 + 带坐标区域」：文本作 full text，区域用于 P1-9 语义分离。
    // D-206：把裁图 buffer 一起传下去做贴边补检（块顶那行常是题号行，漏了题号定界会错位）
    const local = await this.ocrService.recognizeBlockFull(cropUrl, cropBuf)
    let regionText = local?.raw_text?.trim() ?? ''

    // D-155 / P3：纯公式题块（例：一整块只有 "x²+1=0"）在 PP-OCRv5 下 raw_text
    // 可能为空，但 ppsv3 layout 里带着公式元素及其 text。旧实现在这里直接 return null，
    // 整道题被静默丢掉。只取**本块 layout** 的公式元素文本按阅读序拼回，
    // 不跨块借字、不拿邻题顶替；仍取不到才跳过。
    if (!regionText) {
      const formulaText = (local?.layout ?? [])
        .filter((b) => isFormulaBlockType(b?.type) && typeof b?.text === 'string' && b.text.trim())
        .sort((a, b) => (a.box?.[1] ?? 0) - (b.box?.[1] ?? 0) || (a.box?.[0] ?? 0) - (b.box?.[0] ?? 0))
        .map((b) => b.text.trim())
        .join('\n')
      if (formulaText) {
        regionText = formulaText
        console.warn(`[recognize-block] 块#${opts.blockId ?? '-'} raw_text 为空，改用本块 layout 公式文本`)
      }
    }

    // 区域无文字（OCR 侧车不可用/切块为空）：返回 null，调用方跳过该块
    if (!regionText) {
      console.warn(`[recognize-block] 块#${opts.blockId ?? '-'} 区域文本为空，跳过`)
      return null
    }

    // D-155 / P1 元素级图文：local.layout 里就有图形块（ppsv3ToLocal 不过滤无文字块），
    // 旧实现只取了 raw_text / text_regions，图形坐标在手里没被用。现在只裁图形那一小块、
    // 按阅读序插回题干 [图N]，并给出 figure_mode。裁图/规划任何异常一律降 whole
    // （整题裁块 cropKey 还在，绝不丢图、绝不把图插到错误位置、绝不拿邻图顶）。
    let questionText = regionText
    let figureMode: 'inline' | 'whole' | 'none' = 'none'
    let inlineFigures: Array<{ slot: number; file_key: string; width?: number; height?: number; kind?: 'figure' }> = []
    try {
      const plan = planFigureInline({
        rawText: regionText,
        textRegions: local?.text_regions ?? [],
        layoutBlocks: local?.layout ?? [],
        cropW,
        cropH,
      })
      if (plan.figureMode === 'inline' && plan.figures.length) {
        const built: typeof inlineFigures = []
        for (const f of plan.figures) {
          // 框坐标是裁块局部坐标（recognizeBlockFull 直接把 cropUrl 送侧车，不缩放），
          // 因此这里 extract 不需要再加 x0/y0 页图偏移。
          const figBuf = await sharp(cropBuf)
            .extract({ left: f.box[0], top: f.box[1], width: f.width, height: f.height })
            .png()
            .toBuffer()
          const figIng = await this.ingestService.ingest(figBuf, 'image/png')
          // 🔴 落盘回读校验（2026-11-26 实拍：生产有一张内嵌图的 blob 登记还在、
          //    文件目录已经不存在，用户看到的是一张裂图）。ingest 返回 key 不等于文件真能读，
          //    这里读回一次；读不到就抛错 → 整题降 whole（整题裁块一定在，图不会丢）。
          const back = await this.storageService.readLocalObject(figIng.key)
          // 仅 local 驱动做这一步（readLocalObject 在其它驱动恒返回 null，不能当失败）
          if (String(process.env.STORAGE_DRIVER || 'local') === 'local' && (!back || back.length === 0)) {
            throw new Error(`内嵌图落盘校验失败：${figIng.key}`)
          }
          built.push({ slot: f.slot, file_key: figIng.key, width: f.width, height: f.height, kind: 'figure' })
        }
        if (built.length === plan.figures.length) {
          questionText = plan.questionText
          figureMode = 'inline'
          inlineFigures = built
        }
      } else {
        figureMode = plan.figureMode
      }
    } catch (e) {
      console.warn(`[recognize-block] 块#${opts.blockId ?? '-'} 图形内联规划失败，降整题图：`, (e as Error)?.message ?? e)
      figureMode = 'whole'
      questionText = regionText
      inlineFigures = []
    }

    // 题号扫描式取号（P1-16 实测定序）：
    //  · parseQuestionNumber 行首优先；兜底扫全文取**最后一个**（离订正最近）；
    //  · 过滤 >100：年份/数量会被误当题号（实测 "961年以来" 被取成题号 961 ❌）。
    const scanLast = (t: string): number | null => {
      const hits = [...t.matchAll(/(\d{1,3})\s*[.、．](?![0-9])/g)]
        .map((m) => Number(m[1]))
        .filter((v) => v > 0 && v <= 100)
      return hits.length ? hits[hits.length - 1] : null
    }
    let num = parseQuestionNumber(regionText).num
    if (num == null || num > 100) num = scanLast(regionText)

    // 答案解析：preset（recrop 透传）优先；否则按题号现查映射
    let answerContent = ''
    let ansImgKeys = opts.answerKeys ?? []
    if (opts.presetAnswer) {
      answerContent = opts.presetAnswer.content
      ansImgKeys = opts.presetAnswer.imageKeys.length ? opts.presetAnswer.imageKeys : ansImgKeys
    } else if (num != null && opts.answerMap?.has(num)) {
      answerContent = opts.answerMap.get(num)!
      // P1-11：命中答案块裁图时，挂对应答案块而非整张答案图
      if (opts.answerBlockMap?.has(num)) ansImgKeys = opts.answerBlockMap.get(num)!
    } else if ((opts.answerKeys?.length ?? 0) > 0) {
      // 本题面块有答案图但按题号未匹配上 → 计入未匹配反馈
      opts.onUnmatched?.(num != null ? String(num) : `#${opts.blockId ?? '?'}`)
    }

    // P1-9 区域语义分离（题干 / 学生错答 / 教师批改）：仅在真的分出东西时覆盖字段，
    // 否则保持 P0 行为（stem=全文），绝不因分离失败而丢信息。
    let stem = regionText
    let wrongAnswer = ''
    let solution = ''
    try {
      const colorSrc = await buildColorEvidenceSource(cropBuf)
      const sem = splitBlockRegions(colorSrc, local?.text_regions ?? [])
      if (sem.separated) {
        stem = sem.stem || regionText
        wrongAnswer = sem.wrongAnswer
        solution = sem.correction
      }
    } catch {
      // 分离失败退回全文，不阻断主链路
    }

    // ④（#143）PaddleOCR-VL 手写答案识别增强（OCR_VL_HANDWRITE=1 才跑）：
    // PP-OCRv5 印刷优化，学生手写答案（used to do sth. 类）是识别短板；VL 对混合
    // 内容更强但 CPU 慢（几十秒/块）且有 >8GB 内存门槛，故默认关、限量、失败静默。
    // 策略：VL 全文存 vl_full_text（人工核对材料）；仅当 v5 链路没分离出手写答案时
    // 兜底填 wrong_answer（有 P1-9 颜色证据的分离结果更准，不被覆盖——零回归）。
    let vlFullText: string | undefined
    try {
      const vlText = await this.ocrService.recognizeHandwrite(cropBuf)
      if (vlText) {
        vlFullText = vlText
        if (!wrongAnswer) wrongAnswer = vlText
      }
    } catch {
      // VL 失败不回落影响主链路（recognizeHandwrite 内部已兜底返回 null）
    }

    return {
      // D-155：inline 档题干带 [图N]（用户改字才进卷），whole/none 档保持 OCR 原文。
      question_content: questionText,
      wrong_answer: wrongAnswer,
      answer_content: answerContent,
      solution,
      source: '',
      // 匹配到答案即视为"已作答/有正确答案"，否则待用户联网搜题
      status: answerContent ? 'answered' : 'pending',
      // 整题裁块始终保留（whole 档出卷用它；inline 档不进卷但留作人工切换兜底）
      question_image_keys: [cropKey],
      answer_image_keys: ansImgKeys,
      level: 1,
      parent_index: null,
      stem,
      figure_mode: figureMode,
      question_inline_figures: inlineFigures,
      // P2：原始识别快照（questionText 可能已插入 [图N]，这里必须存未改写的 regionText）
      raw_ocr_text: regionText,
      ...(vlFullText ? { vl_full_text: vlFullText } : {}),
    } as RecognizedItem
  }

  /**
   * P-032：后端高分直裁：POST /api/image/crop-box
   *
   * 前端只传来源图 URL + 归一化框，后端从**原始高分图**用 sharp 按框裁 → ingest。
   * 与前端 Canvas 2D 裁剪的本质差别：不受微信 `MAX_CANVAS_SIDE=1365` 硬墙限制，
   * 页图是 docPages 按 GK_PDF_RENDER_SCALE（默认 3，A4≈1786px）渲染的 PNG，
   * 裁块可保留原生分辨率（合成链路 D-091 的 downloadOriginalPreferred 会读 original）。
   *
   * 归一化框与 scale 无关 ⇒ 前端展示/拖拽仍可用低分辨率预览，裁剪精度不丢。
   * 旋转在后端用 sharp 烘焙（前端 cropOnly 模式 rotation 恒 0，此分支是通用兜底）。
   */
  async cropByBox(
    userId: string,
    dto: CropBoxDto,
    forwardHeaders: Record<string, string>,
  ): Promise<CropBoxResult> {
    if (!dto) throw new BadRequestException('参数不能为空')
    const segs = Array.isArray(dto.segments) ? dto.segments.filter(Boolean) : []
    if (segs.length > 1) return this.cropByBoxSegments(userId, dto, segs, forwardHeaders)

    // 单段（旧调用 / segments 只传 1 段）：沿用 P-032 高分直裁原有路径
    const only = segs.length === 1 ? segs[0] : null
    const imageUrl = only?.image_url || dto.image_url || ''
    const box = only?.box || dto.box
    if (!imageUrl) throw new BadRequestException('image_url 不能为空')
    if (!box) throw new BadRequestException('box 不能为空')
    const fwd = HeaderUtils.extractForwardHeaders(forwardHeaders)
    const srcBuffer = await this.fetchImage(imageUrl, fwd)

    // 旋转烘焙（通用兜底）：先把整图按 rotation 转好，再在其上按框裁。
    // 注意：前端 cropOnly 的框是相对「已烘焙旋转的当前图」，故 rotation 传 0；
    // 这里只在调用方显式给非 0 时才转，避免二次旋转。
    const rotRaw = Number(only?.rotation ?? dto.rotation ?? 0)
    const rot = ((rotRaw % 360) + 360) % 360
    const oriented = rot === 0
      ? srcBuffer
      : await sharp(srcBuffer).rotate(rot).png().toBuffer()
    const meta = await sharp(oriented).metadata()
    const W = meta.width || 0
    const H = meta.height || 0
    if (!W || !H) throw new BadRequestException('来源图尺寸无效')

    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)))
    // 归一化框 → 像素框；夹紧到整图范围并保证至少 1px（防越界/退化框打翻 sharp）
    const left = clamp(box.x * W, 0, W - 1)
    const top = clamp(box.y * H, 0, H - 1)
    const right = clamp((box.x + box.w) * W, 0, W - 1)
    const bottom = clamp((box.y + box.h) * H, 0, H - 1)
    const width = Math.max(1, right - left + 1)
    const height = Math.max(1, bottom - top + 1)
    if (width < 2 || height < 2) throw new BadRequestException('框选范围过小，请重新框选')

    // 无压缩直出 PNG（保原生分辨率）；ingest 会存 originalKey 原图 + display 1600px，
    // 合成端读 original ⇒ 清晰度不被 ingest 的 display 档吃掉。
    const cropBuf = await sharp(oriented)
      .extract({ left, top, width, height })
      .png()
      .toBuffer()
    // D-282（R8）：temp=true ⇒ 临时对象（tmp/、ref_count=0，未保存 24h 后由孤儿 GC 回收），
    // 默认仍正式 ingest（已保存链路不变）
    const ing = dto.temp === true
      ? await this.ingestService.ingestTemp(cropBuf, 'image/png')
      : await this.ingestService.ingest(cropBuf, 'image/png')
    const url = await this.storageService.getPublicUrl(ing.key)
    const thumbUrl = ing.thumbKey ? await this.storageService.getPublicUrl(ing.thumbKey) : undefined
    console.log(
      `[crop-box] uid=${userId} src=${W}x${H} box=(${left},${top},${width},${height}) ` +
        `n=${width}x${height} key=${ing.key}${dto.temp === true ? ' temp' : ''}${width > 1365 ? ' (越过Canvas墙)' : ''}`,
    )
    return {
      key: ing.key,
      url,
      thumb_key: ing.thumbKey,
      thumb_url: thumbUrl,
      width,
      height,
    }
  }

  /**
   * D-293：跨栏 / 跨页题的**分段框选拼接**：按数组顺序逐段裁出（每段可来自不同来源图，
   * 如多页分页的各自照片），水平居中、纵向拼接为一张题图（段间留 16px 白隙），再按
   * `temp` 走既有 ingestTemp / ingest 入库。片段 URL 相同只拉一次。
   */
  private async cropByBoxSegments(
    userId: string,
    dto: CropBoxDto,
    segments: NonNullable<CropBoxDto['segments']>,
    forwardHeaders: Record<string, string>,
  ): Promise<CropBoxResult> {
    const MAX_SEGMENTS = 8
    if (segments.length > MAX_SEGMENTS) throw new BadRequestException('分段数量过多')
    const fwd = HeaderUtils.extractForwardHeaders(forwardHeaders)
    const cache = new Map<string, Buffer>()
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)))
    const crops: Array<{ buf: Buffer; width: number; height: number }> = []
    for (const seg of segments) {
      const imageUrl = seg.image_url || dto.image_url || ''
      if (!imageUrl) throw new BadRequestException('image_url 不能为空')
      if (!seg.box) throw new BadRequestException('box 不能为空')
      let raw = cache.get(imageUrl)
      if (!raw) {
        raw = await this.fetchImage(imageUrl, fwd)
        cache.set(imageUrl, raw)
      }
      const rotRaw = Number(seg.rotation ?? dto.rotation ?? 0)
      const rot = ((rotRaw % 360) + 360) % 360
      const oriented = rot === 0 ? raw : await sharp(raw).rotate(rot).png().toBuffer()
      const meta = await sharp(oriented).metadata()
      const W = meta.width || 0
      const H = meta.height || 0
      if (!W || !H) throw new BadRequestException('来源图尺寸无效')
      const left = clamp(seg.box.x * W, 0, W - 1)
      const top = clamp(seg.box.y * H, 0, H - 1)
      const right = clamp((seg.box.x + seg.box.w) * W, 0, W - 1)
      const bottom = clamp((seg.box.y + seg.box.h) * H, 0, H - 1)
      const width = Math.max(1, right - left + 1)
      const height = Math.max(1, bottom - top + 1)
      if (width < 2 || height < 2) throw new BadRequestException('框选范围过小，请重新框选')
      const buf = await sharp(oriented)
        .extract({ left, top, width, height })
        .png()
        .toBuffer()
      crops.push({ buf, width, height })
    }
    const SEGMENT_GAP = 16
    const outW = Math.max(...crops.map((c) => c.width))
    const outH = crops.reduce((s, c) => s + c.height, 0) + SEGMENT_GAP * (crops.length - 1)
    let top = 0
    const layers = crops.map((c) => {
      const layer = { input: c.buf, left: Math.floor((outW - c.width) / 2), top }
      top += c.height + SEGMENT_GAP
      return layer
    })
    const stitched = await sharp({
      create: { width: outW, height: outH, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
    })
      .composite(layers)
      .png()
      .toBuffer()
    const ing = dto.temp === true
      ? await this.ingestService.ingestTemp(stitched, 'image/png')
      : await this.ingestService.ingest(stitched, 'image/png')
    const url = await this.storageService.getPublicUrl(ing.key)
    const thumbUrl = ing.thumbKey ? await this.storageService.getPublicUrl(ing.thumbKey) : undefined
    console.log(
      `[crop-box] uid=${userId} segments=${crops.length} ` +
        `sizes=${crops.map((c) => `${c.width}x${c.height}`).join('+')} n=${outW}x${outH} ` +
        `key=${ing.key}${dto.temp === true ? ' temp' : ''}${outW > 1365 ? ' (越过Canvas墙)' : ''}`,
    )
    return {
      key: ing.key,
      url,
      thumb_key: ing.thumbKey,
      thumb_url: thumbUrl,
      width: outW,
      height: outH,
    }
  }

  /**
   * P2：用户手动改框后的重切重识：POST /api/image/extract-wrong-recrop
   *
   * 输入用户框（页图像素）→ 与 extract-wrong 共用 recognizeBlockRegion 链路 →
   * 回传按新框裁图/OCR 的题目；系统框存在时计算 IoU/差集并记录，
   * 作为「系统框 vs 用户框」判定准确率的真实数据源（设计文档 §4.7）。
   */
  async recropWrongBlock(
    userId: string,
    dto: RecropWrongDto,
    forwardHeaders: Record<string, string>,
  ): Promise<RecropWrongResult> {
    if (!dto.image_url) throw new BadRequestException('image_url 不能为空')
    if (!dto.box) throw new BadRequestException('box 不能为空')
    const fwd = HeaderUtils.extractForwardHeaders(forwardHeaders)
    const srcBuffer = await this.fetchImage(dto.image_url, fwd)
    const ctx = await buildLayoutContext(srcBuffer)

    // 夹紧到页面范围并保证至少 1px（防越界/退化框把 sharp extract 打翻）
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)))
    const box: PageBox = {
      x0: clamp(dto.box.x0, 0, ctx.w - 1),
      y0: clamp(dto.box.y0, 0, ctx.h - 1),
      x1: clamp(dto.box.x1, 0, ctx.w - 1),
      y1: clamp(dto.box.y1, 0, ctx.h - 1),
    }
    if (box.x1 < box.x0) [box.x0, box.x1] = [box.x1, box.x0]
    if (box.y1 < box.y0) [box.y0, box.y1] = [box.y1, box.y0]
    if (box.x1 - box.x0 < 1 || box.y1 - box.y0 < 1) {
      throw new BadRequestException('框选范围过小，请重新框选')
    }

    const item = await this.recognizeBlockRegion({
      ctx,
      box,
      presetAnswer: {
        content: dto.answer_content || '',
        imageKeys: dto.answer_image_keys ?? [],
      },
    })
    if (!item) {
      throw new BadRequestException('该区域未识别到文字，请调整框选范围后重试')
    }

    // 用户框 vs 系统框差集（判定准确率数据源）：结构化日志 + 响应回传
    let feedback: BoxFeedback | undefined
    if (dto.system_box) {
      feedback = boxFeedback(dto.system_box, box)
      console.log(
        `[extract-wrong-recrop] 框修正 label=${dto.question_label ?? '-'} iou=${feedback.iou.toFixed(3)} ` +
          `areaΔ=${feedback.area_delta_pct}% offset=(${feedback.offset.dx},${feedback.offset.dy})`,
      )
    }

    return {
      // 结构级 label 原样带回（框变更不重跑整页结构分析，节/小类归属不变）；
      // verdict 按错题提取场景固定为 wrong（本接口只服务错题圈定修正）。
      item: { ...item, box, verdict: 'wrong', question_label: dto.question_label },
      box,
      feedback,
    }
  }

  async straighten(
    userId: string,
    dto: ProcessImageDto,
    forwardHeaders: Record<string, string>,
  ): Promise<ImageProcessResult & { debug?: Record<string, unknown> }> {
    if (!dto.image_url) throw new BadRequestException('image_url 不能为空')

    const fwd = HeaderUtils.extractForwardHeaders(forwardHeaders)
    const srcBuffer = await this.fetchImage(dto.image_url, fwd)
    const srcMeta = await readMeta(srcBuffer)

    // 手动四角：前端以**归一化 [0,1]** 坐标提交（相对于原图）。
    // 兼容性：若任一坐标 > 1，则判定调用方已按**像素**提交，不再乘尺寸——
    // 依据「坐标是否超出 [0,1]」自动区分口径，避免破坏既有像素调用方。
    const manualCorners = dto.manual_corners?.map(([x, y]): Corner => [x, y])
    if (manualCorners && manualCorners.some(([x, y]) => x > 1 || y > 1)) {
      // 已是像素坐标，原样使用
    } else if (manualCorners) {
      // 归一化 → 像素
      for (const p of manualCorners) {
        p[0] *= srcMeta.width
        p[1] *= srcMeta.height
      }
    }

    /**
     * 🔴 D-183：自动调正「不许裁边」。
     *
     * 事故（思傅 2026-11-29 真机）：自动调正完成后**边框和边上文字被裁掉一部分**。
     * 根因：`straightenImage` 的 `keepFullCanvas` 默认 false ⇒ `dewarpBuffer` 走
     * 「以内容包络四角定输出尺寸」分支（image-dewarp.ts:196-200），把画布严格裁到
     * 检测到的四边形——自动检测出的四角只要比纸面**内缩几个像素**（Canny 边缘常落在
     * 墨线内侧），页边框与贴边文字就被切掉，而且丢失不可逆。
     *
     * 口径区分（与 wrongq-layout.ts:462 的 OCR 链路同源原则）：
     *  - **自动检测**（无手动四角）：四角是机器猜的 ⇒ `keepFullCanvas: true`，只做几何
     *    摆正、保留原图全部像素（含页边留白），宁可多留背景也不切字；
     *  - **手动四角**（用户自己拉的框）：框是用户意图 ⇒ 仍按框裁（保持默认 false）。
     */
    const result = await straightenImage(srcBuffer, {
      manualCorners,
      auto: true,
      curved: dto.dewarp_curved === true,
      keepFullCanvas: !manualCorners,
    })

    // 未命中自动检测且无手动四角 → 原样返回（不重画），提示前端拉框
    if (result.needManual) {
      const ing = await this.ingestService.ingest(srcBuffer, 'image/png')
      const url = await this.storageService.getPublicUrl(ing.key)
      console.log('[image] 自动调正：无四角/自动检测未命中，原样返回，提示手动拉框')
      return {
        url,
        key: ing.key,
        ...this.ingestMeta(ing),
        timeline_id:
          dto.save === true
            ? await this.archive(userId, ing.key, ing.sizeBytes, ing.thumbKey, ing.width, ing.height, ing.hash)
            : '',
        debug: {
          method: 'geometric-dewarp',
          needManual: true,
          note: '请前端拉出试卷四角后提交 auto',
          notice: {
            level: 'info',
            title: '未能自动识别到歪斜',
            message:
              '这张图里既没找到可用于纠偏的纸张边缘（通常是纸面占满了整个画面），\n' +
              '也没检测到明显的文字行倾斜 —— 说明它可能本来就是正的。\n\n' +
              '如果确实拍歪了，请改用「四角拉框」手动框出试卷四角，再点「确认四角」。',
          },
        },
      }
    }

    // 几何纠偏成功：内容保真，仅透视压平
    const ing = await this.ingestService.ingest(result.buffer!, 'image/png')
    const key = ing.key
    const url = await this.storageService.getPublicUrl(key)
    console.log(
      `[image] 自动调正(几何纠偏) 完成：${srcMeta.width}x${srcMeta.height} → ` +
        `${result.width}x${result.height}；路径 ${result.method}；排序后四角 ${JSON.stringify(result.orderedCorners)}`,
    )
    return {
      url,
      key,
      ...this.ingestMeta(ing),
      timeline_id:
        dto.save === true
          ? await this.archive(userId, key, ing.sizeBytes, ing.thumbKey, ing.width, ing.height, ing.hash)
          : '',
      debug: {
        method: 'geometric-dewarp',
        path: result.method,
        width: result.width,
        height: result.height,
        orderedCorners: result.orderedCorners,
        // skew 路径：实际施加的旋转角，便于排查「转多了/转反了」
        rotateDeg: result.rotateDeg,
        confidence: result.confidence,
        // perspective 路径：行不平行度的前后值，便于排查「该修没修 / 越修越歪」
        parallelBefore: result.parallelBefore,
        parallelAfter: result.parallelAfter,
        ...(result.rectifyFailed ? { rectifyFailed: true } : {}),
        /**
         * 🔴 D-235：UVDoc 摆平失败也必须在这里说。
         *
         * 这条链路（编辑器「自动调正」）此前只在 `needManual` 时提示；UVDoc 失败会
         * 落到 skew/orient 兜底并**照样返回"完成"** —— 用户点完自动调正，图看起来几乎没变，
         * 与「点了没反应」同型（五轮历史反馈的老坑）。带 notice 后前端弹窗说明并给出下一步。
         */
        ...(result.rectifyFailed
          ? {
              notice: {
                level: 'warn',
                title: '未能摆平这张图',
                message:
                  '这张图有弯曲或明显的透视，本次没能自动摆平（只做了轻微的旋转校正）。\n\n' +
                  '可以用「四角拉框」手动框出试卷四角后点「确认四角」，或换一张更平整的图重试。',
              } as ImageNotice,
            }
          : {}),
      },
    }
  }

  /**
   * P-073 / S1a：结果对象的**归档元数据**。
   *
   * 前端「保存」改为直接拿 `key` 建 timeline（不再把结果下载回来重传——那一传会用
   * 本地 display 档覆盖 original 高分）。而 timeline 的 width/height/size_bytes/
   * file_hash 直接参与列表排版与**用量统计**，缺了就是「数据看着正常、用量少算」。
   * 这里与上传路径（`upload.controller` 归档时写入的字段）保持同一口径。
   */
  private ingestMeta(ing: IngestResult) {
    return {
      thumb_key: ing.thumbKey,
      width: ing.width,
      height: ing.height,
      size_bytes: ing.sizeBytes,
      file_hash: ing.hash,
      mime_type: ing.mimeType,
    }
  }

  /**
   * 归档进「最近题目」（供 process / eraseV2 复用）。
   *
   * ⚠️ 存储优化：这里的结果图此前是**未压缩的 PNG**，而 AI 输出普遍是
   * 2000px+ 的大图，是存储的最大户。现在统一走 IngestService：
   * 压缩成 WebP + 生成缩略图 + 内容去重，并回写 thumb_key/width/height，
   * 使列表能走缩略图而非原图。
   */
  private async archive(
    userId: string,
    key: string,
    size: number,
    thumbKey?: string,
    width?: number,
    height?: number,
    hash?: string,
  ): Promise<string> {
    try {
      const item = await this.timelineService.create(userId, {
        kind: 'image',
        title: `去手写-${Date.now()}.webp`,
        file_key: key,
        thumb_key: thumbKey,
        mime_type: 'image/webp',
        width,
        height,
        size_bytes: size,
        file_hash: hash ?? '',
        source: 'album',
      })
      return item.id
    } catch (e) {
      console.error('[image] 归档进 timeline 失败（不影响处理）', e)
      return ''
    }
  }

  /**
   * 【阶段三 / Phase 2】智能高清 = 轻量超分辨率（进程内 CPU 推理，零外部模型服务）。
   *
   * 与 `process()`（enhance 走图生图重绘）的本质区别：
   *   旧路径：把整图交给生成模型**重画**放大 → 必重排、必变色、必丢手写字迹。
   *   本方法：① 亮度通道走 SR（ESPCN 引擎 / 经典 Lanczos+unsharp）→ ② 色度走 Lanczos
   *     升采样 → ③ 重组回 RGB。像素级处理、内容保真、CPU 可跑。
   *
   * 默认 mode='classical'（零权重、离线可用、对文档文字最稳）；置 SR_MODE=espcn 并经
   * ESPCN_WEIGHTS_URL 提供真·学习权重时切换为 ESPCN 神经网络推理（同接口、同引擎）。
   *
   * 灰度开关见 image.controller.ts：仅当 IMG_PIPELINE_MODE ∈ {new, hybrid} 时 enhance 进入本方法，
   * 否则回落到 process() 图生图兜底。
   */
  async enhance(
    userId: string,
    dto: ProcessImageDto,
    forwardHeaders: Record<string, string>,
  ): Promise<ImageProcessResult & { debug?: Record<string, unknown> }> {
    if (!dto.image_url) throw new BadRequestException('image_url 不能为空')

    // 🔴 D-292：像素引擎版本握手（不拒旧版请求 —— 旧前端不带版本号必须仍可用）。
    // 后端只负责**如实回报**：实际用哪个引擎 + 本端 `PRESET_ENGINE_VERSION` + 请求声明值；
    // 新前端比对不一致（含旧后端缺字段）即丢弃本次成品并回退本机处理 + 提示。
    const wantShared = dto.preset_engine === 'shared'
    const requestedEngineVersion =
      typeof dto.preset_engine_version === 'string' && dto.preset_engine_version.trim()
        ? dto.preset_engine_version.trim()
        : undefined

    const fwd = HeaderUtils.extractForwardHeaders(forwardHeaders)
    const srcBuffer = await this.fetchImage(dto.image_url, fwd)
    const srcMeta = await readMeta(srcBuffer)

    const mode: 'classical' | 'espcn' =
      dto.sr_mode === 'espcn' || (process.env.SR_MODE || 'classical').toLowerCase() === 'espcn'
        ? 'espcn'
        : 'classical'
    // D-150：scale=1 = 不放大（原尺寸只做增亮/增强），两端拍照默认档走这条；
    // 系统不主动放大，2 只在用户显式点「高清扩展」时由前端传入。
    // 🔴 2026-11-30：x3/x4 已取消 ⇒ 只接受 1/2，其余（含旧包发的 3/4）静默降为 2。
    //    规则真源在 image-compat.ts（纯函数，可被 M143 直接跑）。
    const scale = normalizeSrScale(dto.sr_scale)
    // —— P1 多模式 / 强度档位（方案 §P1）——
    // ⭐ 智能默认档（P1 后续）：调用方**未显式指定** preset 时，用单色源检测自动选：
    //    纯黑白打印件 → 默认「黑白」（方案 §P1 实测：黑白源走彩色模式会带色偏格子 28.2%）；
    //    否则 → 默认「增强并锐化」。用户仍可手动切换，不剥夺选择权。
    const explicitPreset = dto.enhance_preset ?? process.env.IMG_ENHANCE_PRESET
    let mono: MonoSourceResult | undefined
    let autoPreset: EnhancePreset | undefined
    let preset: EnhancePreset
    if (explicitPreset) {
      preset = normalizeEnhancePreset(explicitPreset)
    } else {
      try {
        mono = await detectMonoSource(srcBuffer)
        autoPreset = mono.isMono ? 'bw' : 'enhance'
      } catch (e: unknown) {
        console.warn(`[image] 单色源检测失败，回落默认 enhance：${String((e as Error)?.message ?? e)}`)
      }
      preset = autoPreset ?? 'enhance'
    }
    const strength = normalizeEnhanceStrength(dto.enhance_strength ?? process.env.IMG_ENHANCE_STRENGTH)

    // ESPCN_WEIGHTS_URL 支持 {scale} 占位符，便于一份配置加载分倍率权重
    // （如 ESPCN_WEIGHTS_URL=/weights/espcn_x{scale}.json → 实际请求 espcn_x2.json ...）
    const weightsUrl = process.env.ESPCN_WEIGHTS_URL
      ? process.env.ESPCN_WEIGHTS_URL.replace(/\{scale\}/g, String(scale))
      : undefined

    // —— P1 后续：多模式并列输出（预览自选，方案 §P1）——
    //    一次性产出五种模式的**轻量预览**（内部 scale=1，不做高清扩展），供前端
    //    并列渲染缩略图让用户挑；用户选定后再按该模式请求最终画质（scale=2 + OCR 校验）。
    if (dto.multi_modes === true) {
      const mr = await enhanceImageModes(srcBuffer, { scale: 1, mode, weightsUrl, strength })
      const modes: Record<string, { url: string; key: string; width: number; height: number; sizeBytes: number }> = {}
      for (const [name, buf] of Object.entries(mr.modes)) {
        const g = await this.ingestService.ingest(buf, 'image/png')
        modes[name] = {
          url: await this.storageService.getPublicUrl(g.key),
          key: g.key,
          width: g.width,
          height: g.height,
          sizeBytes: g.sizeBytes,
        }
      }
      const main = modes[preset] ?? modes.enhance
      console.log(
        `[image] 智能高清·多模式预览：五模式已产出，默认档=${preset}` +
          (autoPreset ? `（自动判定：单色源=${mono?.isMono}）` : '（调用方指定）'),
      )
      return {
        url: main.url,
        key: main.key,
        // P-073：预览路径也带归档元数据（前端若以它保存，用量统计才不会少算）
        width: main.width,
        height: main.height,
        size_bytes: main.sizeBytes,
        mime_type: 'image/webp',
        timeline_id: '',
        modes: modes as ImageProcessResult['modes'],
        debug: {
          method: 'super-resolution',
          stage: 'multi-modes-preview',
          mode,
          preset,
          autoPreset,
          mono,
          scale: 1,
          modes: Object.keys(modes),
        },
      }
    }

    // —— 服务端限流 / 排队（依据 Phase 2 压测结论）——
    // 重任务 = espcn（任意倍率）；x2-classical 为轻任务（不占闸）。
    // 🔴 2026-11-30：x3/x4 已取消，`classifySr` 里 scale>=3 的分支保留但**不可达**
    //   （白名单已收为 [1,2]）；成本表原样留着，万一日后要恢复档位不必重建。
    // 两道防线：① 用户级配额（防滥用，429）② 全局并发闸（防 CPU 雪崩，排队/超时 503）。
    const cls = classifySr(scale, mode)
    const gateOn = srGateEnabled()
    const useGate = gateOn && cls.heavy
    let quotaHeld = false
    let acquired = false

    if (useGate) {
      const q = srUserQuota.check(userId)
      if (!q.ok) {
        // 重任务被用户级配额拦截 → 429
        throw new HttpException(
          {
            code: q.code,
            msg: q.msg,
            data: { retry_after_ms: q.retryAfterMs, suggest: { scale: 2, mode: 'classical' } as const },
          },
          HttpStatus.TOO_MANY_REQUESTS,
        )
      }
      quotaHeld = true

      const acq = await srGate.acquire(cls.cost, cls.lane, {
        timeoutMs: Number(process.env.IMG_SR_QUEUE_TIMEOUT_MS || 20000),
      })
      if (!acq.ok) {
        srUserQuota.releaseUser(userId)
        // 排队超时 / 队列满 → 503 + 降级建议（引导改选 x2 轻任务）
        const msg =
          acq.reason === 'queue_full'
            ? '当前高清处理排队已满，请稍后再试，或改选 x2 快速模式'
            : '当前高清处理排队较多（等待超时），请稍后再试，或改选 x2 快速模式'
        throw new HttpException(
          {
            code: 'SR_QUEUE_TIMEOUT',
            msg,
            data: { reason: acq.reason, waited_ms: acq.waitedMs, suggest: { scale: 2, mode: 'classical' } as const },
          },
          HttpStatus.SERVICE_UNAVAILABLE,
        )
      }
      acquired = true
    }

    let result: Awaited<ReturnType<typeof enhanceImage>>
    try {
      result = await enhanceImage(srcBuffer, {
        scale,
        mode,
        weightsUrl,
        preset,
        strength,
        // D-200/P-077：前端声明 shared 时走与预览同源的像素引擎，并带上用户拖到的强度
        engine: wantShared ? 'shared' : 'legacy',
        slider: normalizePresetSlider(dto.preset_slider),
      })
    } finally {
      // 额度必须归还（异常路径也不能泄漏）
      if (acquired) srGate.release(cls.cost, cls.lane)
      if (quotaHeld) srUserQuota.releaseUser(userId)
    }

    // —— 处理前后 OCR 一致性自动回退（Phase 3 交付 3）——
    // 默认仅 enhance 开启；IMG_OCR_VERIFY=off 或 dto.verify_ocr=false 可关。
    // 「原图」模式一步未动，一致性恒为 1，校验纯属浪费 → 跳过。
    const ocrVerifyEnabled =
      (process.env.IMG_OCR_VERIFY || 'on').toLowerCase() !== 'off' &&
      dto.verify_ocr !== false &&
      preset !== 'original'
    let ocrFallback = false
    let verifyInfo:
      | {
          verified: boolean
          consistency?: OcrConsistency
          reason?: string
          reasonCode?: 'low-score' | 'timeout' | 'unavailable'
          imageMetrics?: ImageDomainMetrics
          imageMetricsError?: string
        }
      | undefined
    let outputBuffer = result.buffer
    if (ocrVerifyEnabled) {
      // D-129：把原图 buffer 一并传入——校验需要把两张图归一到同一长边，
      // 不重新下载（srcBuffer 就是本次 enhance 的输入）。
      const v = await this.verifyOcrConsistency(srcBuffer, result.buffer)
      verifyInfo = {
        verified: v.verified,
        consistency: v.consistency,
        reason: v.reason,
        reasonCode: v.reasonCode,
        imageMetrics: v.imageMetrics,
        imageMetricsError: v.imageMetricsError,
      }
      if (!v.accept) {
        // 回退原图：清晰度未提升，但保证内容可识别（绝不交付劣化图）
        ocrFallback = true
        outputBuffer = srcBuffer
        // P-074 R2：日志也要分清「图不行」与「服务没做成」——旧文案把服务故障写成了图片问题，
        // 排查时第一眼就被误导（18:24 那次侧车内存贴顶，日志却像在说图片）。
        const why = v.reasonCode === 'low-score' ? '内容一致性不达标' : '校验未能完成（服务侧，非图片问题）'
        console.warn(`[image] 智能高清：${why}，回退原图。原因：${v.reason}`)
      }
    }

    // D-204/P-080：用户**主动**点「高清扩展」（scale=2）时，display 档放宽到 2400（HD_DISPLAY_MAX_EDGE）。
    // 否则 x2 的成品会被日常 1600 档直接砍回去 —— 用户拿到的文件与没放大时一样大。
    // scale=1、以及 OCR 一致性回退原图（outputBuffer=srcBuffer，本来就 ≤1600）都不放宽。
    const hdKeepFullRes = scale === 2 && !ocrFallback
    const ing = await this.ingestService.ingest(
      outputBuffer,
      'image/png',
      hdKeepFullRes ? { displayMaxEdge: resolveHdDisplayMaxEdge() } : undefined,
    )
    const url = await this.storageService.getPublicUrl(ing.key)
    console.log(
      `[image] 智能高清(SR) 完成：${srcMeta.width}x${srcMeta.height} → ` +
        `${result.width}x${result.height}；模式 ${result.mode} 倍率 x${scale}` +
        (hdKeepFullRes ? '；存储保放大尺寸(display≤' + resolveHdDisplayMaxEdge() + ')' : '') +
        (useGate ? `；闸 lane=${cls.lane} cost=${cls.cost}` : '；轻任务(未过闸)') +
        (ocrVerifyEnabled
          ? `；OCR一致性${
              ocrFallback ? `★回退原图(${verifyInfo?.reasonCode ?? '?'})` : verifyInfo?.verified ? '通过' : '跳过(校验失败)'
            }`
          : ''),
    )
    return {
      url,
      key: ing.key,
      ...this.ingestMeta(ing),
      timeline_id:
        dto.save === true
          ? await this.archive(userId, ing.key, ing.sizeBytes, ing.thumbKey, ing.width, ing.height, ing.hash)
          : '',
      debug: {
        method: 'super-resolution',
        mode: result.mode,
        preset,
        strength,
        // 🔴 D-292：像素引擎版本握手字段（前端据此判定后端是否与预览同版）
        presetEngine: wantShared ? 'shared' : 'legacy',
        presetEngineVersion: wantShared ? PRESET_ENGINE_VERSION : undefined,
        presetEngineRequested: requestedEngineVersion,
        presetEngineMatch: wantShared
          ? requestedEngineVersion === undefined || requestedEngineVersion === PRESET_ENGINE_VERSION
          : undefined,
        // ⭐ 智能默认档（P1 后续）：前端可据此提示「已按黑白件自动选了黑白模式」
        autoPreset,
        mono,
        // 文档增强诊断：字高 / 窗口 / 版面保护块数 / 各环节耗时（方案 §六 可观测性）
        enhance: result.debug,
        scale,
        width: ocrFallback ? srcMeta.width : result.width,
        height: ocrFallback ? srcMeta.height : result.height,
        ocrVerify: ocrVerifyEnabled,
        ocrVerified: verifyInfo?.verified ?? false,
        ocrFallback,
        ocrScore: verifyInfo?.consistency?.score,
        ocrReason: verifyInfo?.reason,
        // P-074 R2：回退的**归因**单独一个字段。`ocrFallback` 只表示「回退了原图」，
        // 不表示「这张图不行」——前端据本字段决定是否劝用户重拍（只有 low-score 才劝）。
        ocrFailure: ocrFallback ? verifyInfo?.reasonCode : undefined,
        // P-074 R9：图像域指标（**观测快照**，不是判据）。文本域对「字没少但图变难看」免疫
        // （褪色 0.997 / 过锐化 0.996），这几个数是补那个盲区的第一批数据。
        // ⚠️ 当前**不参与任何放行/回退判断**——等日志分布攒够再谈阈值（一次只动一个变量）。
        imageMetrics: verifyInfo?.imageMetrics
          ? {
              contrastRatio: Number(verifyInfo.imageMetrics.contrastRatio.toFixed(4)),
              sharpnessGain: Number(verifyInfo.imageMetrics.sharpnessGain.toFixed(4)),
              clipRatioDelta: Number(verifyInfo.imageMetrics.clipRatioDelta.toFixed(5)),
              flatBlockDelta: Number(verifyInfo.imageMetrics.flatBlockDelta.toFixed(5)),
              edge: verifyInfo.imageMetrics.detail.edge,
            }
          : undefined,
        imageMetricsError: verifyInfo?.imageMetricsError,
        // ⭐ OCR 一致性不达标已回退原图：必须告知，否则用户只看到「点了没反应」。
        // D-131：面向家长的说法，不露阈值/一致性分数/算法名词（用户看不懂）。
        // 分数与原因仍留在 debug.ocrScore / debug.ocrReason 供排查，只是不弹给人看。
        // P-074 R2：文案分流——只有在「比拼做完了、图片确实退化」时才允许暗示图片有问题；
        //   超时/服务不可用属于服务端自己的事，此时说「这张图片不适合」是误归因（18:24 事故原话）。
        notice: ocrFallback
          ? verifyInfo?.reasonCode === 'low-score'
            ? {
                level: 'warn',
                title: '这次处理不适合这张图片，已保留原图',
                message:
                  '刚才的处理让图片里的文字变得不容易识别了。\n' +
                  '为了避免影响后面的搜题和整理，这次没有采用处理后的图片，已经保留原来的图片。\n\n' +
                  '可以换个更轻的处理方式再试一次：降低处理强度，或者用更小的放大倍数。',
              }
            : {
                level: 'info',
                title: '这次没能核对处理效果，已保留原图',
                message:
                  '核对处理效果时服务比较忙，没能在预期时间内完成。\n' +
                  '为了不把没核对过的图片交给你，这次保留原来的图片。\n\n' +
                  '稍等一会儿再点一次就好，也可以直接用原图。',
              }
          : undefined,
        // 限流诊断：heavy 任务过闸，light 任务不过闸
        gate: { enabled: gateOn, heavy: cls.heavy, lane: cls.lane, cost: cls.cost },
      },
    }
  }

  /**
   * 图生图处理（自动调正 / 智能高清 / 去手写），结果转存并返回可访问 URL。
   *
   * 阶段一增强（保比例 / 锁版式 / 色调一致性 / 结果校验）：
   *  1. 先读原图尺寸 → `fitSizeToRatio` 算出**与原图同比例**的合法尺寸，传给模型
   *     （替掉写死的 '2K'，这是"左右吞字"的直接原因）；
   *  2. 处理前统计原图**色调**，处理用 `matchTone` 把 AI 结果**拉回**原图色调
   *     （对齐"纸张底色 / 墨色 / 对比度"，消除重绘导致的整体偏色）；
   *  3. `verifyResult` 校验结果长宽比偏差，超阈值**直接判失败**（不再静默存坏图）；
   *  4. `conformSize` 只把**偏大**的结果等比缩回原图尺寸，偏小的一律原样保留（绝不放大，
   *     见 D-204/P-080）；旧行为是无条件 `fill` 到原尺寸，属假放大。
   *
   * 关于落库（最近题目）：
   *  - 默认【不】写入 timeline，仅返回 url/key 供前端预览；
   *  - 仅当 dto.save === true（用户显式点「保存图片」时）才归档进最近题目。
   *
   * userId 由控制器从请求上下文传入（service_role 下必须显式隔离）。
   */
  async process(
    userId: string,
    dto: ProcessImageDto,
    forwardHeaders: Record<string, string>,
  ): Promise<ImageProcessResult> {
    const action: ImageAction = dto.action || 'enhance'
    const cfg = PROMPTS[action]
    if (!cfg) throw new BadRequestException('action 仅支持 auto / enhance / erase')
    if (!dto.image_url) throw new BadRequestException('image_url 不能为空')

    // —— 下载原图，拿到真实尺寸与色调基准 ——
    const srcBuffer = await this.fetchImage(dto.image_url)
    const srcMeta = await readMeta(srcBuffer)
    const srcTone = await measureTone(srcBuffer)

    // —— ① 保比例：算出与原图同比例的合法目标尺寸 ——
    const target = fitSizeToRatio(srcMeta.width, srcMeta.height)
    const sizeCheck = isSizeValid(target.width, target.height)
    if (!sizeCheck.ok) {
      throw new BadRequestException(`无法为原图计算合法尺寸：${sizeCheck.reason}`)
    }

    const headers = HeaderUtils.extractForwardHeaders(forwardHeaders)
    const client = new ImageGenerationClient(new Config(), headers)
    const response = await client.generate({
      prompt: cfg.prompt,
      image: dto.image_url,
      // ② 用同比例自定义尺寸替代写死的 '2K'，避免模型为适配档位而裁掉左右内容
      size: target.size,
      watermark: false,
      // 显式要求 URL 回传（SDK 默认也是 url，但显式声明可消除模型端的不确定性）
      responseFormat: 'url',
    })

    const helper = client.getResponseHelper(response)
    // 诊断日志：记录 generate 究竟返回了 url 还是 b64，便于部署侧快速定位「未返回图片」类问题
    const b64Count = (response.data || []).filter((d) => d.b64_json).length
    console.log(
      `[image] ${cfg.desc} generate 返回：success=${helper.success} urlCount=${helper.imageUrls.length} b64Count=${b64Count}` +
        (helper.success ? '' : ` err=${helper.errorMessages.join('；')}`),
    )
    if (!helper.success) {
      throw new BadRequestException(helper.errorMessages.join('；') || `${cfg.desc}处理失败`)
    }

    // 结果可能以 URL 或 base64 返回：优先用 URL，缺失时回退到 base64，
    // 避免「模型返回 b64 → imageUrls 为空 → 三功能全抛『未返回图片』」的系统性失效。
    const resultUrl = helper.imageUrls[0]
    let rawBuffer: Buffer
    if (resultUrl) {
      rawBuffer = await this.fetchImage(resultUrl, headers)
    } else {
      const b64 = response.data?.find((d) => d.b64_json)?.b64_json
      if (!b64) throw new BadRequestException('处理服务未返回图片')
      rawBuffer = Buffer.from(b64, 'base64')
      console.log(`[image] ${cfg.desc}：模型以 base64 回传，已本地解码`)
    }
    const rawMeta = await readMeta(rawBuffer)

    // —— ③ 结果校验：长宽比偏差超阈值直接判失败 ——
    const verify = verifyResult(srcMeta, rawMeta, { tolerance: RATIO_TOLERANCE })
    if (!verify.ok) {
      throw new BadRequestException(
        `${cfg.desc}结果异常：${verify.reason}。原图 ${verify.srcSize} → 结果 ${verify.outSize}。请重试或改用「编辑裁剪」缩小范围后再试。`,
      )
    }

    // —— ④ 色调一致性：把 AI 结果拉回原图色调（对齐纸张底色与墨色）——
    const tone = await matchTone(rawBuffer, srcTone, { strength: 0.85 })

    // —— ⑤ 尺寸对齐：**只缩不放**（D-204/P-080）——
    //    模型输出比源大 ⇒ 等比缩回源尺寸；比源小 ⇒ 原样保留，绝不插值放大。
    //    旧实现无条件 fill 到源尺寸，等于给小输出做假放大、给大输出丢细节。
    const aligned = await conformSize(tone.buffer, srcMeta)

    // 存储优化：结果图统一压缩转 WebP + 生成缩略图 + 内容去重
    const ing = await this.ingestService.ingest(aligned.buffer, 'image/png')
    const key = ing.key
    const url = await this.storageService.getPublicUrl(key)

    console.log(
      `[image] ${cfg.desc} 完成：原图 ${verify.srcSize} → 模型 ${verify.outSize} → 输出 ${aligned.width}x${aligned.height}` +
        `${aligned.action === 'down' ? '（已等比缩回源尺寸）' : '（未放大）'}；` +
        `比例偏差 ${(verify.ratioDeviation * 100).toFixed(2)}%；` +
        `色调校正 ${tone.applied ? `已应用（偏差 ${tone.deltaBefore.toFixed(1)} → ${tone.deltaAfter.toFixed(1)}）` : '无需（偏差已很小）'}；` +
        `存储 ${(aligned.buffer.length / 1024).toFixed(0)}KB → ${(ing.sizeBytes / 1024).toFixed(0)}KB`,
    )

    // 仅在用户显式保存时才归档进 timeline（最近题目）
    let timelineId = ''
    if (dto.save === true) {
      try {
        const item = await this.timelineService.create(userId, {
          kind: 'image',
          title: `${cfg.desc}-${Date.now()}.webp`,
          file_key: key,
          thumb_key: ing.thumbKey,
          mime_type: 'image/webp',
          width: ing.width,
          height: ing.height,
          size_bytes: ing.sizeBytes,
          file_hash: ing.hash,
          source: 'album',
        })
        timelineId = item.id
      } catch (e) {
        console.error('[image] 归档进 timeline 失败（不影响处理）', e)
      }
    }

    return { url, key, ...this.ingestMeta(ing), timeline_id: timelineId }
  }
}
