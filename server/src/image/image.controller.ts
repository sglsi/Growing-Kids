import { Controller, Post, Get, Body, HttpCode, HttpException, Req } from '@nestjs/common'
import { ImageService } from './image.service'
import { OcrService } from '../ocr/ocr.service'
import { requireUserId, type RequestWithUser } from '../shared/user-context'
import type { ProcessImageDto, ExtractWrongDto, RecropWrongDto, OcrPageDto, CropBoxDto } from './image.types'
import { guardMultiModes } from './image-compat'

/** 后端图像能力版本号：前端据此判断线上服务是否包含本地处理管线 */
const IMAGE_CAPABILITIES_VERSION = 3

@Controller('image')
export class ImageController {
  constructor(
    private readonly imageService: ImageService,
    private readonly ocrService: OcrService,
  ) {}

  // ⭐ 能力自检端点（无需登录也可访问的轻量 GET）：
  //   GET /api/image/capabilities → 200 = 新版后端（含本地 straighten/enhance/erase_v2）；
  //   404 = 旧版后端（没有本路由，auto/enhance 会落 Coze 兜底且大概率失败）。
  //   用途：前端在图像功能失败时先查此端点，把「服务未更新」与「处理失败」区分开，
  //   彻底终结「点了不能用但看不到原因」的循环反馈。
  @Get('capabilities')
  @HttpCode(200)
  capabilities() {
    const MODE = (process.env.IMG_PIPELINE_MODE || 'hybrid').toLowerCase()
    return {
      code: 200,
      msg: 'success',
      data: {
        version: IMAGE_CAPABILITIES_VERSION,
        pipeline_mode: MODE,
        // 以下三项都是**本地自有功能**（不依赖外部 AI 服务）：
        straighten: true,   // 自动调正：本地几何纠偏（透视压平，100% 保真）
        enhance: true,      // 智能高清：本地超分/锐化（CPU 推理）
        erase_v2: false,    // 去手写本版不接入（功能不完善），入口与能力声明一并收起
        external_fallback: MODE === 'hybrid' || MODE === 'gen', // 仅兜底用（需 COZE_API_TOKEN）
      },
    }
  }

  // ⭐ OCR 诊断端点（无需登录也可访问的轻量 GET）：
  //   GET /api/image/ocr-diagnose → 逐项实测快速/精准两条识别路径与侧车状态，
  //   返回结构化报告，用于定位「本页未检测到文本」这类静默空结果的根因。
  //   2026-10 用户报障：小程序端 OCR 返回空、前端只提示「未识别到文字」无任何线索，
  //   故新增该端点，让部署方自查引擎/侧车/端口是否就绪。
  @Get('ocr-diagnose')
  @HttpCode(200)
  async ocrDiagnose() {
    const report = await this.ocrService.diagnose()
    return { code: 200, msg: 'success', data: report }
  }

  // 图片处理：
  //   auto     自动调正
  //   enhance  智能高清
  //   erase    去手写（图生图重绘，阶段一增强）
  //   erase_v2 去手写（mask + 局部修复，阶段二，不重排）
  @Post('process')
  @HttpCode(200)
  async process(@Body() dto: ProcessImageDto, @Req() req: RequestWithUser) {
    const userId = requireUserId(req)
    const headers = (req.headers || {}) as Record<string, string>

    // 🔴 2026-11-30：`multi_modes` 已弃用，**非调试环境直接拒绝**。
    //   为什么不是「留着不用」：一旦有调用方误传 true，服务端会走
    //   `enhanceImageModes(scale:1)` 分支——① 一次 ingest **5 张图进库**（用量/存储都算实账）；
    //   ② 该分支 `return` 掉，前面请求的超分**完全不执行**（用户点高清扩展拿到的是 5 张
    //   1600px 预览）。这是当初「高清扩展不可用」的根因之一，代价太高，不能靠约定兜着。
    //   前端早已改成本地 Canvas 实时预览，从不传；保留只为本地排查时能用。
    //   判定规则的真源在 image-compat.ts（纯函数，M143 直接跑真实逻辑）。
    const mm = guardMultiModes(dto)
    if (!mm.ok) {
      throw new HttpException(
        { code: 400, msg: 'multi_modes 已弃用，仅供调试', data: { reason: mm.reason, hint: mm.hint } },
        400,
      )
    }

    // 阶段二：走 mask + 局部修复路径（不做整图重绘）
    if (dto.action === 'erase_v2') {
      const data = await this.imageService.eraseV2(userId, dto, headers)
      return { code: 200, msg: 'success', data }
    }

    // 阶段三(Phase 1)：auto 走几何纠偏（本地，100% 保真），受 IMG_PIPELINE_MODE 灰度控制。
    // 默认 hybrid：新管线优先，任何异常自动回退到 process() 图生图兜底 —— 既不硬失败，
    // 又保证 Phase 1-3 功能**开箱可用**（旧默认 'gen' 会让新功能静默失效，表现为「点了没反应」）。
    const MODE = (process.env.IMG_PIPELINE_MODE || 'hybrid').toLowerCase()
    if ((MODE === 'new' || MODE === 'hybrid') && dto.action === 'auto') {
      try {
        const data = await this.imageService.straighten(userId, dto, headers)
        return { code: 200, msg: 'success', data }
      } catch (e) {
        if (MODE === 'hybrid') {
          console.warn('[image] auto 几何纠偏失败，回退图生图兜底', e)
        } else {
          throw e
        }
      }
    }

    // 阶段三(Phase 2)：enhance 走智能高清（本地 SR，CPU 推理，保真），同受 IMG_PIPELINE_MODE 灰度控制
    if ((MODE === 'new' || MODE === 'hybrid') && dto.action === 'enhance') {
      try {
        const data = await this.imageService.enhance(userId, dto, headers)
        return { code: 200, msg: 'success', data }
      } catch (e) {
        // ⚠️ 限流类错误（429/503）**绝不能**被 hybrid 兜底吞掉：
        //    否则会把「被闸拦下的重任务」直接推给更贵的图生图，等于绕过保护、放大负载。
        //    这类错误原样抛出，让前端据此提示并降级到 x2。
        if (e instanceof HttpException && this.isRateLimitError(e)) {
          throw e
        }
        if (MODE === 'hybrid') {
          console.warn('[image] 智能高清 SR 失败，回退图生图兜底', e)
        } else {
          throw e
        }
      }
    }

    const data = await this.imageService.process(userId, dto, headers)
    return { code: 200, msg: 'success', data }
  }

  /**
   * 错题区域提取：POST /api/image/wrongq
   *
   * 路径 B：VLM 出题块粗框 + 本地红笔证据校验/收紧。
   * ⚠️ VLM 凭证缺失时自动降级本地证据层（debug.vlmError 写明原因），不阻塞。
   */
  @Post('wrongq')
  @HttpCode(200)
  async wrongq(@Body() dto: ProcessImageDto, @Req() req: RequestWithUser) {
    const userId = requireUserId(req)
    const headers = (req.headers || {}) as Record<string, string>
    const data = await this.imageService.wrongq(userId, dto, headers)
    return { code: 200, msg: 'success', data }
  }

  /**
   * 错题提取（切块→逐块识别→题号关联）：POST /api/image/extract-wrong
   *
   * 与 recognize-pair 的本质区别：先本地切块（wrongq 红线，allowVlm=false），
   * 再对每块单独跑本地 OCR 侧车，落库的是"切出的题块图 + 该区域 OCR 文本"，而非整图。
   * 全程本地优先、零 VLM 依赖（契合"切块引擎尽量不依赖大模型"的约束）。
   */
  @Post('extract-wrong')
  @HttpCode(200)
  async extractWrong(@Body() dto: ExtractWrongDto, @Req() req: RequestWithUser) {
    const userId = requireUserId(req)
    const headers = (req.headers || {}) as Record<string, string>
    const data = await this.imageService.extractWrong(userId, dto, headers)
    return { code: 200, msg: 'success', data }
  }

  /**
   * 错题圈定·用户改框重切重识：POST /api/image/extract-wrong-recrop
   *
   * P2（设计文档 §4.7）：结果页上用户拖动/缩放/删除/新画框后，按用户框重走
   * 「裁图 → 块 OCR → 语义分离」链路（与 extract-wrong 同一 helper），
   * 保存以用户框为准；系统框存在时回传 IoU/差集作为判定准确率数据源。
   */
  @Post('extract-wrong-recrop')
  @HttpCode(200)
  async extractWrongRecrop(@Body() dto: RecropWrongDto, @Req() req: RequestWithUser) {
    const userId = requireUserId(req)
    const headers = (req.headers || {}) as Record<string, string>
    const data = await this.imageService.recropWrongBlock(userId, dto, headers)
    return { code: 200, msg: 'success', data }
  }

  /**
   * P-032：后端高分直裁。POST /api/image/crop-box
   *
   * 前端只传来源图 URL + 归一化框，后端从原始高分图用 sharp 按框裁 → ingest 入库，
   * 回 {key,url,width,height}（与 uploadImage 返回兼容）。绕开微信 Canvas 1365 墙，
   * 页图按 GK_PDF_RENDER_SCALE=3 渲染时裁块可保留原生分辨率。
   */
  @Post('crop-box')
  @HttpCode(200)
  async cropBox(@Body() dto: CropBoxDto, @Req() req: RequestWithUser) {
    const userId = requireUserId(req)
    const headers = (req.headers || {}) as Record<string, string>
    const data = await this.imageService.cropByBox(userId, dto, headers)
    return { code: 200, msg: 'success', data }
  }

  /**
   * 人工辅助错题整理（#150）：全页 OCR 文本栏。POST /api/image/ocr-page
   *
   * 与 extract-wrong 的区别：不做红笔检测/切块，只「摆正 + 全页 OCR + 阅读序平铺」。
   * 返回摆正后的页面图 URL（前端展示与页内裁剪基准）与 OCR 文本片段
   * （用户在文本栏复制需要的内容，粘进底部粘贴栏——人工判断哪题是错题）。
   */
  @Post('ocr-page')
  @HttpCode(200)
  async ocrPage(@Body() dto: OcrPageDto, @Req() req: RequestWithUser) {
    requireUserId(req)
    const headers = (req.headers || {}) as Record<string, string>
    const data = await this.imageService.ocrPage(dto, headers)
    return { code: 200, msg: 'success', data }
  }

  /**
   * OCR 侧车预热。POST /api/image/ocr-warmup
   *
   * ⭐ 思傅 2026-11-17「直接 OCR 识别时侧车没启动」修复（D-079）：
   *   侧车空闲 15 分钟会被回收，下次冷启动要 `systemctl start` + **探针预热约 15s**。
   *   这段耗时如果算进真正的 OCR 请求里，会顶到微信 request 60s 预算的边缘，
   *   前端就表现为「识别失败」，而侧车其实刚刚才起来（换个入口再点又成功了）。
   *   这里单独给一个「提前把引擎烘热」的轻端点：前端在进页面 / 点识别前先打它，
   *   冷启动成本就从识别请求里挪了出来。
   *
   * 语义：**不抛错**（预热失败不该阻断用户操作），只回报当前状态，调用方据此决定是否等待。
   */
  @Post('ocr-warmup')
  @HttpCode(200)
  async ocrWarmup(@Req() req: RequestWithUser) {
    requireUserId(req)
    const data = await this.imageService.warmupOcrSidecar()
    return { code: 200, msg: 'success', data }
  }

  /** 判断是否为 SR 限流类错误（429 / 503）——用于跳过 hybrid 兜底 */
  private isRateLimitError(e: HttpException): boolean {
    const status = e.getStatus()
    return status === 429 || status === 503
  }
}
