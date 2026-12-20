export type ImageAction = 'auto' | 'enhance' | 'erase' | 'erase_v2'

/**
 * 错题提取（切块→逐块识别→题号关联）请求体：POST /api/image/extract-wrong
 * 与 recognize-pair 的区别：本接口先本地切块，再对每块单独 OCR，落库的是"题块图+区域文本"而非整图。
 */
export interface ExtractWrongDto {
  /** 题面图（带红笔批改痕迹）的公网可访问 URL */
  image_url: string
  /** 答题卡/答案图 key（可选）；提供则按题号把答案文本关联到每道错题块 */
  answer_image_keys?: string[]
}

/** 切块依据来源（诊断用，便于排查"为什么切得不对"） */
export type WrongqBlockSource = 'red' | 'layout' | 'local-vlm' | 'none'

/** 页面像素框（与 wrongq 引擎同口径：flatBuf 像素空间） */
export interface PageBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** 系统切出的题块摘要（P2 叠加视图用：全部块，含非错题块） */
export interface WrongBlockSummary {
  id: number
  box: PageBox
  verdict: import('./wrongq.types').WrongqVerdict
  /** P1 规范题号标签（如 "预习案·Ⅱ.汉译英 18"） */
  question_label?: string
}

/** `POST /api/image/extract-wrong` 的响应体 */
export interface ExtractWrongResult {
  items: import('../ocr/ocr.types').RecognizedItem[]
  unmatched_questions: string[]
  answer_image_keys: string[]
  /** P1-8：拍摄清晰度门禁（仅提示，不阻断） */
  quality?: { sharpness: number; sharp: boolean; hint?: string | null; sample_size?: number }
  /** 本次切块走了哪条路：red=红笔锚定 / layout=纯版面兜底 / local-vlm=自托管 VLM 升级 */
  block_source?: WrongqBlockSource
  /** P1-13：被判定为近重复而合并掉的题数 */
  deduped?: number
  /** P2：全部系统题块（叠加视图渲染 + 用户改框的基线）；verdict/box/label 与 items 内字段一致 */
  blocks?: WrongBlockSummary[]
  /** P2：页面像素尺寸（叠加视图坐标换算用） */
  page?: { w: number; h: number }
  /** P2：题面图 URL（用户改框后重切重识的输入源） */
  question_url?: string
  /**
   * P3：全页 OCR 文本片段（阅读序：分栏 → 行序）。
   * 侧车全页 regions 平铺展示，供「选择粘贴」面板补全题干/答案（设计 §4.8）。
   */
  page_text?: PageTextSegment[]
  /** 诊断信息（块数、各分支计数等） */
  debug?: Record<string, unknown>
}

/**
 * 全页 OCR 文本片段（一个**段落**，不是一行）。
 *
 * 分段由 server/src/ocr/ocr-segment.ts 产出：
 *  - 精准（PP-StructureV3）：直接取引擎版面块（已含阅读序 + 区内行合并成段）；
 *  - 快速（RapidOCR，无版面能力）：行级 → 递归 XY-Cut 定序 + 间隙/缩进/题号断段。
 */
export interface PageTextSegment {
  text: string
  /** 页图像素框（与 blocks[].box 同口径） */
  box: PageBox
  /** 所属栏索引（0 起；单栏页恒 0） */
  col: number
  /** 段落语义类型（标题/正文/表格/公式） */
  kind?: 'text' | 'title' | 'table' | 'formula' | 'other'
  /** 本段由几行合并而来（1 = 单行） */
  lines?: number
  /** 分段来源：layout=引擎版面块｜xycut=行级 XY-Cut 聚类 */
  source?: 'layout' | 'xycut'
}

/**
 * #150 人工辅助错题整理：全页 OCR 文本栏请求。
 * 与 ExtractWrongDto 的本质区别：**不做红笔检测/切块**，只「摆正 + 全页 OCR + 阅读序平铺」，
 * 把"机器判错题"降级为"机器给全文、人工来挑选"（自动检测效果不达标的过渡方案）。
 */
export interface OcrPageDto {
  /** 页面图公网 URL */
  image_url: string
  /**
   * OCR 模式（#150 人工辅助，用户手动触发，默认精准）：
   *  - precise = 精准（PaddleOCR PP-StructureV3 全链路，15~20s/页，识别率最高）
   *  - fast    = 快速（RapidOCR 轻量通道，1~3s/页，引擎未部署时明确报错）
   */
  mode?: 'precise' | 'fast'
  /**
   * 是否先做几何摆正（dewarp/纠偏），默认 true。
   *
   * ⭐ 新流程「先裁剪题目 → 再对裁剪图 OCR」必须传 false：
   *    裁剪图本身已是「摆正后页面图」上切下来的正矩形，再跑一次摆正
   *    不但无收益，还可能把小图二次透视/塌缩（历史上 37×39 裂图即由此而来）。
   */
  rectify?: boolean
  /**
   * #121：true = 忽略缓存强制重跑识别（结果不对时手动「重新识别」）。
   * 不影响缓存写入 — 重跑结果会覆盖旧条目，下次仍是新的。
   */
  force?: boolean
}

export interface OcrPageResult {
  /** 摆正后的页面像素尺寸（与 image_url 同图） */
  page: { w: number; h: number }
  /** 全页 OCR 文本片段（阅读序：分栏 → 行序），OCR 不可用时为空数组 */
  page_text: PageTextSegment[]
  /**
   * P-031 r4：图形块（版面分析给出的图/图表外接框 + 图注归属题号）。
   *
   * ⚠️ **图上没有文字**：文字分段里一块几何图等于空白，前端按题号定位必然把图切在外
   *    （真机第 20 题平行四边形下半截被切掉即此）。这里单独下发，前端只在「补图」
   *    阶段并入候选框。快速模式（RapidOCR 无版面能力）恒为空数组，前端按空降级。
   */
  page_figures?: { box: { x0: number; y0: number; x1: number; y1: number }; label: number | null }[]
  /**
   * 摆正后的页面图 URL。前端展示与「页内裁剪」均基于此图——
   * 与 OCR 文本同一坐标系，裁剪入题的图即用户看到的图。
   */
  image_url: string
  /**
   * 朝向未经 OCR 消歧（侧车缺席时几何保守不转）：true = 本页可能侧躺，
   * 识别结果仅供参考，前端可提示用户手动旋转后重试。
   */
  orient_suspect?: boolean
  /**
   * 🔴 D-235：本页**未能自动摆平**（UVDoc 已重试仍失败，只走了轻量几何）。
   *
   * 轻量几何治不了弯曲/透视（实测同一张弯曲试卷：完全摆正 378 字符 / 10 锚点，
   * deskew 兜底 119 字符 / 4 锚点，输出尺寸一字未变）。因此 true ⇒ 结果**可能缺行**，
   * 前端必须据 `notice` 明确告知，⛔ 不许静默当成功。
   * ⚠️ `OCR_RECTIFY=0` 之类的主动关闭不会置 true。
   */
  rectify_failed?: boolean
  /**
   * D-235：给用户看的降级提示（沿用「凡是没改动/有降级都必须带 notice」的既有约定）。
   * ⛔ 文案里不得出现侧车、HTTP、字符数、阈值等内部细节（D-131）。
   */
  notice?: ImageNotice
  /**
   * D-236 P1：识别后**覆盖自检**数值（灰度期只观测，前端暂不消费）。
   *
   * 回答的是「页面上看得见的墨迹，有多少没有被任何文字框认领」——即**漏识别**，
   * 不是「识别成了错字」（后者需要人工逐字真值，无法在线算）。
   * ⛔ 用户侧不得出现任何阈值/数值（D-131）；`suspect` 的阈值尚未用样本标定，
   *   在完成 ROC 标定前**只允许写日志**，不许弹提示（误报会耗尽提示信任）。
   */
  quality?: OcrPageQuality
}

/** D-236：覆盖自检结果（字段名为返回体口径，避免前端再转换一层） */
export interface OcrPageQuality {
  /** false = 条件不足（无版面上下文 / 近乎白页），此时其余数值无意义 */
  checked: boolean
  /** 主判据：未被任何行框（按字高膨胀）覆盖的墨迹 / 纳入统计的墨迹 */
  uncov_ink: number
  /** 辅助：最大未覆盖竖带高度 / 页高（丢段多于「一整条横带」形态） */
  band_max: number
  /** 辅助：该带内未覆盖墨迹 / 全页墨迹（防细碎噪声凑成一条带） */
  band_ink: number
  /** 参考：版面行中被任一框纵向重叠 ≥50% 的占比（受公式行/图表行干扰，不作主判据） */
  row_coverage: number
  /** 参考：去空白字符数 /（墨迹像素数 / 1000）。⛔ 只能页内自比 */
  char_density: number
  /** 是否可疑（漏识别）。⚠️ 标定前只写日志 */
  suspect: boolean
  /** 触发的条件名（'uncov-ink' / 'band'），便于日志聚合 */
  verdicts: string[]
}

/**
 * P2：用户手动改框后的「重切重识」请求体：POST /api/image/extract-wrong-recrop
 *
 * 与 extract-wrong 共享同一条块内链路（裁图 → ingest → 块 OCR → 语义分离），
 * 只是输入框从「系统框」换成「用户框」——保证改框前后识别质量一致。
 */
export interface RecropWrongDto {
  /** 题面图公网 URL（与 extract-wrong 的 image_url 一致） */
  image_url: string
  /** 用户框（页图像素坐标，与 blocks[].box 同口径） */
  box: PageBox
  /** 系统原框（提供则回传 IoU/差集，作为判定准确率的真实数据源） */
  system_box?: PageBox
  /** 题号指认标签（反馈归因用；框变更不重跑结构分析，标签原样带回） */
  question_label?: string
  /** 已知答案文本（框变更不重跑答案图 OCR，由前端透传） */
  answer_content?: string
  /** 答案图 key（同上，原样挂回） */
  answer_image_keys?: string[]
}

/**
 * P-032：后端高分直裁请求体：POST /api/image/crop-box
 *
 * 前端只传「来源图 URL + 归一化框」，后端从原始高分图（不经微信 Canvas 1365 墙）
 * 用 sharp 按框裁 → ingest 入库 → 回 key/url。归一化框与 scale 无关，同一框
 * 前端按 1365 裁、后端可按页图原生分辨率（A4@3 ≈1786px）裁，绕开墙提清晰度。
 */
export interface CropBoxDto {
  /** 来源图公网 URL（单框裁剪必填；分段裁剪可省略，由各分段自带 image_url） */
  image_url?: string
  /** 归一化裁剪框（相对整图宽高，0~1；与 image-editor 的 crop 同口径）；单框裁剪必填 */
  box?: { x: number; y: number; w: number; h: number }
  /** 顺时针旋转角度（0/90/180/270）；源图若已烘焙旋转则为 0 */
  rotation?: number
  /**
   * D-293：跨栏 / 跨页题的分段裁剪。给了非空数组时按数组顺序逐段裁出，并在后端
   * 纵向拼接为一张图（阅读顺序 = 数组顺序）；`image_url` 可缺省（单段用各段自己的）。
   * 每段 `image_url` 缺省回退外层 `image_url`；单段框超过外层限制/无效整单失败。
   */
  segments?: Array<{
    image_url?: string
    box: { x: number; y: number; w: number; h: number }
    rotation?: number
  }>
  /**
   * D-282 / P-123（R8 风险处理）：true = 本次裁图只作「预览 / 待保存草稿」，
   * 走 `ingestTemp`（tmp/ 前缀、ref_count=0，24h 未被保存转正即由既有孤儿 GC 回收），
   * 不再像正式 ingest 那样永久占一份引用计数（未保存时留下收不回的孤儿 blob）。
   * 保存题目时 timeline 写路径会把 content 里的 tmp/ key 自动转正为常驻资产。
   * 缺省 false = 沿用原正式入库（详情页「从题面图裁图」等已保存链路不变）。
   */
  temp?: boolean
}

/** `POST /api/image/crop-box` 的响应体 */
export interface CropBoxResult {
  /** 入库后的展示图 key（uploadImage 返回结构兼容） */
  key: string
  url: string
  thumb_key?: string
  thumb_url?: string
  /** 裁块实际像素尺寸（验证「>1365」用） */
  width: number
  height: number
}

/** 用户框 vs 系统框的差集度量（P2 反馈） */
export interface BoxFeedback {
  /** 交并比 [0,1]；1 = 完全重合 */
  iou: number
  /** 面积变化百分比（正=用户框更大） */
  area_delta_pct: number
  /** 框心偏移（页图像素） */
  offset: { dx: number; dy: number }
}

/** `POST /api/image/extract-wrong-recrop` 的响应体 */
export interface RecropWrongResult {
  /** 按用户框重切重识出的题目（box/verdict/question_label 已按用户框回填） */
  item: import('../ocr/ocr.types').RecognizedItem
  /** 服务端夹紧后的有效用户框 */
  box: PageBox
  /** 系统框存在时的差集度量 */
  feedback?: BoxFeedback
}

export interface ProcessImageDto {
  // 自动调正 auto / 智能高清 enhance / 去手写(图生图) erase / 去手写(局部修复) erase_v2
  action: ImageAction
  // 待处理图片的公网 URL
  image_url: string
  // 是否在处理完成后归档进「最近题目」（默认 false：仅预览，不落库）
  save?: boolean
  // erase_v2 专用：是否允许用 VLM 做手写区域分割（默认 true，false 则只走色域阈值）
  use_vlm?: boolean
  /**
   * erase_v2 专用：⭐ 交互式补擦（扫描王/TextIn 同款兜底交互）。
   * 用户在前端框选"没擦干净"的残留区域（归一化坐标 0~1），服务端**无条件**并入
   * 擦除 mask——自动检测对「黑笔手写 vs 黑色印刷」有理论上限（几何/色彩特征
   * 全面重叠），漏检零容忍场景下这是确定性手段，优先级高于一切自动检测。
   * 格式同 VLM 输出：{x,y,w,h} 均为归一化值，可与 use_vlm/自动检测叠加使用。
   */
  manual_regions?: Array<{ x: number; y: number; w: number; h: number }>
  // erase_v2 专用：局部修复策略（缺省 adaptive：空白区填底色 / 压字区结构延拓）
  strategy?: 'median' | 'blur' | 'masked' | 'edge' | 'adaptive'
  /**
   * erase_v2 专用：⭐ 擦除模式（v18.2 / v21.5）。
   *  - **'word'（缺省默认）**：只擦「确信手写」的词（词级判别器 state===1），
   *    印刷(0) 与 疑虑(2) 一律保留 —— 即「疑罪从无」，宁可少擦也不误伤印刷。
   *    端到端实测 4 卷：擦净 34/44(77%)、插图受损 6/16、框外改动 90,881px（损伤最低）。
   *  - 'union_generic'：hybrid 经**颜色无关印刷保护**后 ∪ 词通道确信手写。
   *    召回更高（84%）、损伤略升（95,783px），适合「更想擦干净」的场景。
   *  - 'union'：旧三通道并集，服务黑笔/铅笔手写卷；
   *  - 'color'：仅彩色笔迹通道 + 印刷保护闸，服务**红/蓝笔批改卷**——
   *    红笔卷上深色/槽位通道对红笔清除零贡献，却会连带吞掉大量印刷正文
   *    （实测 mask 内被删像素 42.5% 是印刷）。color 模式误删降 52%~99%。
   */
  erase_mode?: 'union' | 'color' | 'word' | 'union_generic'
  /**
   * 自动调正(几何纠偏)专用：前端手动拉出的试卷四角，顺序任意
   * [[x,y],[x,y],[x,y],[x,y]]。提供则直接做透视压平（100% 保真，不重画）；
   * 未提供且自动检测未命中时降级返回原图并提示手动拉框（方案 §2.3）。
   *
   * 坐标口径：**归一化 [0,1]（相对原图）优先**——服务端按原图尺寸还原为像素；
   * 兼容旧调用方直接传像素坐标（任一坐标 >1 即判定为像素，不再缩放）。
   */
  manual_corners?: [[number, number], [number, number], [number, number], [number, number]]
  /**
   * 错题区域提取（POST /image/wrongq）专用。
   *  - wrongq_chroma_min：红笔色域彩度阈值，默认 14（v6 实测：22 会漏细对勾）
   *  - wrongq_allow_vlm：是否允许调用 VLM 做语义判错。**本环境 COZE_API_TOKEN 未配置时
   *    自动 fail-open**，改由本地证据层产出，并在 debug.vlmError 中说明原因
   *  - wrongq_assets：是否为每个题块产出 raw/enhanced/clean 三份裁图（默认 false，省时）
   */
  wrongq_chroma_min?: number
  wrongq_allow_vlm?: boolean
  wrongq_assets?: boolean
  /**
   * 智能高清【高清扩展】专用：升采样倍率，默认 2，**只接受 1/2**。
   *  - 1 = 不放大，只做原尺寸的增亮/增强（D-150：两端拍照默认档走这条，图片不增大）
   *  - 2 = 高清扩展的固定倍率，仅当用户显式点「高清扩展」时由前端传入，系统不主动放大
   * 🔴 x3/x4 已于 2026-11-30 取消（思傅决定），服务端白名单同步收为 [1,2]。
   *    旧版小程序包若仍发 3/4，会被**静默降为 2**（不报 400），避免旧用户当场失败。
   * 仅当 IMG_PIPELINE_MODE ∈ {new, hybrid} 时生效；否则回落图生图 enhance。
   */
  sr_scale?: 1 | 2
  /**
   * 智能高清(SR)专用：推理模式，'classical'(默认,零权重) | 'espcn'(需置 ESPCN_WEIGHTS_URL)。
   * 缺省读环境变量 SR_MODE。
   */
  sr_mode?: 'classical' | 'espcn'
  /**
   * 【P1 多模式输出】智能高清专用（对齐扫描全能王，方案 §P1）：
   *  - `original` 原图：不做任何像素改动（保真场景，如已很清晰的印刷件）
   *  - `enhance`  增强（**默认**）：背景归一化 + 局部对比软增强 + 自适应锐化，
   *                保留灰阶，不破坏照片/插图 —— 通用首选
   *  - `bw`       黑白：**D-200 起改为「文档级高对比灰阶」**（去色 + 背景纯白 + 墨迹加深，
   *                保留极窄灰阶），不再做硬二值化 —— 实测硬二值化把 OCR 锚点召回
   *                从 100% 打到 69%，「文档最清晰」反而最差。
   * 缺省读环境变量 IMG_ENHANCE_PRESET。
   */
  enhance_preset?: 'original' | 'enhance' | 'bw' | 'brighten' | 'gray'
  /**
   * 【D-200 / P-077】画面强度滑杆（0~1）。与前端预览共用同一语义，缺省 0.5。
   * 2026-12-01 前**没有这个字段** ⇒ 用户在面板里拖到的强度永远到不了成品。
   */
  preset_slider?: number
  /**
   * 【D-200 / P-077】像素引擎选择：
   *  - `shared`：走 `server/src/shared/preset-pixels.ts`（与前端本地预览**同一份代码**）
   *  - 缺省：走本服务原有的 `enhanceDocumentLuma` 管线（保色、算法不同）
   * 前端默认传 `shared`；不传即回滚到旧行为，便于灰度与对照。
   */
  preset_engine?: 'shared'
  /**
   * 🔴 D-292：前端声明的像素引擎版本（= 请求侧 `PRESET_ENGINE_VERSION`）。
   * 后端在 `debug.presetEngineVersion` 回报自身版本；前端比对不一致（含旧后端缺字段）
   * 即丢弃后端成品并回退本机处理 + 提示。缺省 = 旧前端，按旧行为处理（不拒绝）。
   */
  preset_engine_version?: string
  /**
   * 【P1 后续：多模式并列输出】—— **已弃用，勿用**。
   *
   * @deprecated 2026-11-30（思傅决定）：前端改本地 Canvas 实时预览后从不传本字段。
   *   置 true 时服务端会走 `enhanceImageModes(scale:1)` 分支并**提前 return**：
   *   ① 一次 **ingest 5 张图入库**（存储/用量都算实账）；
   *   ② 请求里的 `sr_scale` **完全不执行**（用户点高清扩展只拿到 5 张 1600px 预览）。
   *   `ImageController.process` 现在会**拒绝**非调试环境的 `multi_modes=true`
   *   （需 `GK_ALLOW_DEBUG_MULTI_MODES=1` 才放行），能力代码保留仅为本地排查。
   *
   * 历史设计（仅供参考）：置 true 时一次产出全部五种模式（原图/增强/黑白/增亮/灰度）
   * 的轻量预览（内部 scale=1），在 `ImageProcessResult.modes` 返回各模式 url，
   * 供前端并列渲染缩略图让用户自选。
   */
  multi_modes?: boolean
  /**
   * 【P1 强度档位】智能高清专用：'weak' | 'medium'(默认) | 'strong'。
   * 存在理由：把"是否过头"的最终把控权交给用户，避免算法自说自话（方案 §P1）。
   * 缺省读环境变量 IMG_ENHANCE_STRENGTH。
   */
  enhance_strength?: 'weak' | 'medium' | 'strong'
  /**
   * 【Phase 3】处理前后 OCR 一致性自动回退。
   * 仅 enhance 默认开启（auto/erase 不启用）；置 false 可关。
   *
   * D-187 判定口径：`score = min(多重集召回, 题数单向保留)`，阈值
   * `IMG_OCR_MIN_SCORE` 默认 **0.85**（D-191：R7 换无损通道后重标；旧 0.83 是 WebP 通道的中点）。
   * 只度量「字还在不在」，**不**度量「图好不好看」（褪色/过锐化/轻压缩在文本域几乎满分，
   * 需图像域指标 R9）。
   *
   * P-074：回退的**归因**见返回 `debug.ocrFailure`（'low-score' | 'timeout' | 'unavailable'）。
   * 只有 low-score 才意味着图片本身退化；超时/服务不可用是服务端没做成，不得暗示图片有问题。
   *
   * P-074 R4/R5（成本与故障面，不改判定）：两次 OCR **串行**（侧车有全局推理锁，并行只会在
   * 服务端排队，且一次故障让失败计数 +2 直接触发自愈重启）；两张校验用图走 `ingestTemp`
   * （tmp/ 前缀、ref_count=0 由孤儿 GC 回收），**不进正式库**——旧实现每校验一次就漏一个
   * 永久孤儿 blob。
   */
  verify_ocr?: boolean
  /**
   * 【Phase 3】自动调正专用：是否尝试曲面展开(dewarping)。
   * 默认 false 走平面透视变换。当前经典曲面法实测不达标，置 true 亦会安全回落平面。
   */
  dewarp_curved?: boolean
}

/**
 * 给用户看的「处理结果提示」。
 *
 * ⭐ 存在的理由（五轮「点了不能用」反馈的根因）：
 *   三个功能都存在「安全地原样返回原图」的分支（未检出手写 / 未命中纸张四角 /
 *   OCR 一致性不达标回退）。这些分支在后端是**正确且必要**的（宁可不改也不能改坏），
 *   但此前前端拿到 200 + url 就当成功静默替换 → 用户看到的是「点了没反应」。
 *   因此凡是「没改动」的返回，都必须带 notice，由前端弹窗明确告知原因与下一步。
 */
export interface ImageNotice {
  level: 'info' | 'warn'
  title: string
  message: string
}

/** 单模式产出的图（多模式并列输出中的一项） */
export interface ModeAsset {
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
   * 前端「保存」不再把结果下载回来重传（那会用本地 display 档覆盖 original 高分），
   * 而是直接以 `key` 建一条 timeline。timeline 的 width/height/size_bytes/file_hash
   * 直接参与列表排版与**用量统计**，若不回传就只能存 null/0——条目看起来正常，
   * 用量统计却少算。故与上传路径（`upload.controller` 归档）保持同一套字段口径。
   */
  thumb_key?: string
  width?: number
  height?: number
  size_bytes?: number
  file_hash?: string
  mime_type?: string
  /**
   * 【P1 后续】多模式并列输出：`multi_modes=true` 时返回五种模式各自的图，
   * 键为模式名（original / enhance / bw / brighten / gray）。
   * 前端据此渲染缩略图条，点击即把该模式设为主图（预览自选，方案 §P1）。
   */
  modes?: Record<'original' | 'enhance' | 'bw' | 'brighten' | 'gray', ModeAsset>
  /** erase_v2 会带回处理诊断信息（覆盖比例 / mask 来源 / 一致性等） */
  debug?: Record<string, unknown> & { notice?: ImageNotice }
}

