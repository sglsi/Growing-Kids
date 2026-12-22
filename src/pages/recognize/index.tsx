// 例外说明：「序号快选」那个输入框外面已经套了自绘胶囊容器（h-9 rounded-xl border border-border），
// 而 ui/input 内建 h-10 + border + px-3，套进去会变成双层边框、高度也对不上。
// 该处只需要一个无装饰的原生输入体，故保留 Taro 原生 Input。
// eslint-disable-next-line no-restricted-syntax
import { View, Text, ScrollView, Input, Image as TaroImage, Picker } from '@tarojs/components'
import { flushSync } from '@tarojs/react'
import Taro from '@tarojs/taro'
import { useState, useEffect, useRef } from 'react'
import { Crop, Wand, Sparkles, Camera } from 'lucide-react-taro'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { HelpEntry, InlineHelpLink } from '@/components/help-entry'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import SegmentedTabs from '@/components/segmented-tabs'
import ImageEditor from '@/components/image-editor'
import MaterialPicker from '@/components/material-picker'
import { useKeyboardAvoid } from '@/lib/use-keyboard-avoid'
// D-125：操作草稿续接 + 离开前确认（思傅 2026-11-21「左滑误退要重做一遍」）
import { saveDraft, loadDraft, clearDraft, draftAgeText } from '@/lib/op-draft'
import { setLeaveGuard } from '@/lib/leave-guard'
// D-144：正常退出（左上角返回/确认离开）不恢复草稿；只有误滑与进程被杀才恢复
import { useEdgeSwipeGuard } from '@/lib/edge-swipe'
import { bottomBarPadding } from '@/lib/safe-area'
import { logImageEntry } from '@/lib/image-entry-log'
// P-079 / D-202：入口取原图后一次性归一到 1600，全流程共用这一份副本
import { normalizeEntryImage, ENTRY_MAX_SIDE } from '@/lib/image-entry'
// 🔴 D-229：webp 尺寸测量唯一实现（getImageInfo 读不出 webp）
import { measureImageSize } from '@/lib/image-measure'
// D-278：整卷识别「图片随文字入库」——另存 Word 图片去重 + 合并题图片 key 去重（纯函数）
import { collectDocxImages, dedupeImageKeys } from '@/lib/recognize-image-keys'
// D-288 / P-129：录入页功能切换（裁剪与调整内切换 / 顶部 Tab 切功能）「图跟着走」的纯决策
import { planEditorFlowSwitch, planModeTabCarry, type FlowMode, type EditorFlowSlot } from '@/lib/recognize-mode-handoff'
// D-281：「自动分题」页分题框分组（纯函数）；D-283：叠加层坐标/换算统一到同一真源；D-293：分段框
import {
  buildDraftBoxGroups, segmentsCropKey, segmentsToCropRects, rect01ToBox, boxToRect01, circledNumber,
  ocrTextForSegments, fitAdjustedBox, boxToCropRect,
  type AutoFigure, type BoxRect, type DraftBoxGroup, type BoxSegment,
} from '@/lib/question-box-groups'
import { CheckDot } from '@/components/selection-bar'
import AutoSplitBoard, { type AutoGroupAction } from '@/components/auto-split-board'
import WrongqBoxEditor, { type BoxEditorItem, type PageBox } from '@/components/wrongq-box-editor'
import WrongqTextPanel, { type TextPanelDraft } from '@/components/wrongq-text-panel'
import WrongqOcrPanel from '@/components/wrongq-ocr-panel'
import {
  fetchSubjects, recognizePaper, recognizeAutoSplit, recognizeSeparate,
  recognizeDocumentByUrl, uploadFile, uploadImage, saveQuestionAsImage, exportRecognizedDocx, createTimelineBatch, markLibraryOcrReviewed,
  recropWrongBlock, ocrPage, exportBoardDocx, diagnoseOcr, fetchDocPages, fetchDocxImagePages,
  cropBoxHighRes,
  warmupOcr, warmupQuiet,
  type Subject, type RecognizeResult, type LibraryDoc, type ImageAction, type WrongBlockSummary, type PageTextSegment, type BoardExportItem, type CreateTimelinePayload, type PageFigure, type CropUploaded, type AutoSplitRegion,
} from '@/services/api'
import { openStorageFile } from '@/services/net'
import { isJobAborted } from '@/services/jobs'
import { nudgeLoginIfAnonymous } from '@/services/auth'
import { BRAND, BRAND_TEXT, BRAND_FOREGROUND, INK } from '@/lib/theme'
import { guardPrivacy, reportChooseFail } from '@/utils/privacy'
import { guardPolicy } from '@/services/policy-gate'
// P-014 / D-017：录入侧引导（前端镜像，与 server/src/shared/input-guard.ts 逐字一致）
import { guardQuestionInput } from '@/constants/input-guard'
// P-031：按题号定位候选框（零依赖纯函数，可离线实证）
import {
  parseSeqSpec,
  locateQuestions,
  detectedLabels,
  parseSectionedSpec,
  locateSectionedQuestions,
  type Rect01,
  type FigureSeg,
  type SectionedRef,
} from '@/lib/question-locate'
import { hideLoadingSafe } from '@/lib/loading'
import { useFontScaleClass } from '@/services/font-scale'

/**
 * P-063 P1-B：识别失败只说「发生了什么 + 你可以怎么做」。
 * ⛔ 不把底层错误（阈值 / 一致性 / 分数 / error code）暴露给家长（D-131）。
 */
const OCR_FAIL_HINT = '文字不易识别，已保留原图；可只存图，或重拍一张更清楚的再试'
const OCR_FAIL_TOAST = '文字不易识别，可只存图或重拍'

// D-281：新增 auto = 「自动分题」（拍照后直接分题出框；快速录入 paper 流程/功能不变）
type Mode = 'paper' | 'split' | 'doc' | 'auto'

interface Draft extends RecognizeResult {
  subject_id: string
  /** 题面图 file_key（保存时挂 question_images） */
  question_image_keys?: string[]
  /** 答题卡/答案图 file_key（保存时挂 answer_images） */
  answer_image_keys?: string[]
  /** P2：系统块 id（叠加视图指认；负值=无对应系统块；paper/doc 模式无此字段） */
  block_id?: number
  /** P2：系统原框（用户改框基线，回传 IoU 用） */
  system_box?: PageBox
  /** #109：是否勾选「存入收件箱」（undefined 视为选中——识别结果默认全选） */
  selected?: boolean
  /** D-298：自动分题「给题目加图形」手绘框选裁出的图形（存在题组代表成员上，保存时追加到 question_images） */
  auto_figures?: AutoFigure[]
}

// ---------- #150 人工辅助错题整理（替代 split 自动识别的主流程） ----------

/**
 * 题目卡片的一道题：文本 + 裁剪图 + **该题自己的 OCR 段落**。
 *
 * ⭐ 思傅 2026-10-20 定的流程：**先裁剪题目，再对裁剪出的内容做 OCR**。
 *   文本与图片同挂在「这一道题」上——文字不再是整页流水账里摘出来的孤儿，
 *   选文字即选本题，从根上消灭「图文分家」。
 */
interface BoardEntry {
  id: number
  text: string
  images: { url: string; key: string }[]
  /**
   * P-031：解答区裁剪图（保存时挂 `content.answer_images`）。
   * 可选：既有构造点不必全部改，读取侧一律 `?? []`。
   */
  answerImages?: { url: string; key: string }[]
  /**
   * 印刷题号（D-085）：按题号提取时用户输入的号，入库写 `content.question_label`。
   * 没有它，详情页「答案添加」的按题号定位找不到号，只能靠缩略图手工找页。
   * 分节模式存「一6」这样的组合，与文档导入的题号口径一致。
   */
  questionLabel?: string
  /** 本题（首图）OCR 出的段落 */
  segments: PageTextSegment[]
  /** idle=未识别 | busy=识别中 | done=已识别 | error=识别失败 */
  ocr: 'idle' | 'busy' | 'done' | 'error'
  /** 识别失败原因 */
  err?: string
  /** 上次使用的识别模式（失败重试沿用） */
  lastMode?: 'fast' | 'precise'
}

/** 一个来源页：上传的页面图（整页识别后 url 换成摆正图，作为展示/裁剪基准） */
interface BoardPage {
  id: number
  url: string
  w: number
  h: number
  /** 整页识别（次要入口）产出的段落 */
  segments: PageTextSegment[]
  /** idle=未识别 | busy=识别中 | done=已识别 | error=识别失败 */
  ocr: 'idle' | 'busy' | 'done' | 'error'
  /** 识别失败原因 */
  err?: string
  /** 上次使用的识别模式（失败重试沿用） */
  lastMode?: 'fast' | 'precise'
  /** 朝向未经 OCR 消歧（侧车缺席时几何保守不转，本页可能侧躺） */
  suspect?: boolean
  /**
   * P-031 r4：版面分析给出的图形块（只有精准模式才有，快速模式恒空）。
   * 用途只有一个——定位时把图并进题目框（图上没文字，纯文本链路里它等于空白）。
   */
  figures?: PageFigure[]
  /** 图形块是否已尝试补全（避免用户反复点） */
  figTried?: boolean
}

/** P-031：按题号提取的一行——题号、是否定位到、候选框、已裁出的图 */
interface SeqRow {
  label: number
  /** 方案 A 分节号（'一'~'十'）；null/缺省 = 无分节普通题 */
  section?: string | null
  located: boolean
  stemRect: Rect01
  answerRect: Rect01 | null
  stem?: { key: string; url: string }
  answer?: { key: string; url: string }
  /**
   * 补充裁剪图（思傅 2026-11-17）：跨 2~3 栏 / 跨 2 页的题，一个矩形框不住，
   * 需要再裁几块补进同一题。这些图与 stem 一起进 `content.question_images`，顺序即裁剪顺序。
   * 存在这里而不是把 stem 改成数组，是为了老逻辑（stem 单张、解答单张）逐字不变。
   */
  extra?: { key: string; url: string }[]
}

/** 人工整理流程的上限（防滥用 + 控导出体积） */
const MAX_BOARD_PAGES = 9
/** D-283 / P-124：自动分题一次最多选的来源页数（多图/多页 page_index） */
const MAX_AUTO_PAGES = 9
/**
 * P-068：Word 来源页不受 9 张「一次导入」上限约束——整篇截图 Word 常有几十张，
 * 每批仍只取 9 张（上传洪峰可控），但可以点「续加」直到 60 张。
 */
const MAX_WORD_BOARD_PAGES = 60
const WORD_BATCH_SIZE = 9
const MAX_BOARD_ENTRIES = 30
const MAX_ENTRY_IMAGES = 9

/** D-125 操作草稿：字段一改必须 bump 版本（旧草稿自动作废，避免半新半旧的数据打崩页面） */
const RECOG_DRAFT_KEY = 'recognize'
const RECOG_DRAFT_V = 1

/**
 * D-283 / P-124（多图/多页 page_index）：自动分题页的一页来源。
 * src = 本机照片（展示 / 重新分题用；重进页面可能失效，同旧 autoImage）；
 * sourceKey/sourceUrl = 上传后的常驻来源（裁图用）；page = 后端下发的该页实际像素尺寸（框坐标系）。
 */
interface AutoSplitPage {
  src: string
  sourceKey: string
  sourceUrl: string
  page?: { w: number; h: number }
}

/**
 * 写进本地的「这次没做完的活」（D-125 · 思傅 2026-11-21）。
 *
 * 为什么只存这几样：都是**重做代价高**且**已经在云端有落点**的中间态——
 *   来源页/裁剪图/接受识别的文字，背后都有 file_key（生产 local 驱动下 URL 是
 *   `https://deep-root.cn/api/storage/files/<key>`，不带签名、不会过期）；
 *   OCR 段落、题号、学科都是纯数据。
 * 为什么不存识别/合成的本机临时文件：`wxfile://tmp_*` 跨进程大概率已失效，
 *   存了只会恢复出一堆裂图，等于骗人。
 */
interface RecogDraft {
  mode: Mode
  paperImage: string
  drafts: Draft[]
  docName: string
  docUrl: string
  boardPages: BoardPage[]
  board: BoardEntry[]
  activePage: number
  /** D-281：自动分题页的本机照片 / 页尺寸 / 来源图 URL（可选，兼容旧草稿） */
  autoImage?: string
  autoPage?: { w: number; h: number }
  autoSourceUrl?: string
  /** D-283：多图/多页来源列表 + 当前页（可选；缺省时由旧 autoImage 单页兜底恢复） */
  autoPages?: AutoSplitPage[]
  autoActivePage?: number
  /** D-294：OCR 文本行（调框/手动补题后按当前框重划隐藏文字；缺省时保持原文字） */
  autoRegions?: AutoSplitRegion[]
}

/** 草稿里有没有"值得恢复"的实质内容（空壳不恢复，免得每次进来都弹提示条） */
function draftHasContent(d: RecogDraft): boolean {
  if (d.paperImage || d.docUrl || d.autoImage || (d.autoPages || []).length) return true
  if ((d.drafts || []).length > 0) return true
  if ((d.boardPages || []).length > 0) return true
  return (d.board || []).some((e) => !!e.text?.trim() || (e.images?.length ?? 0) > 0 || (e.answerImages?.length ?? 0) > 0)
}

export default function RecognizePage() {
  const fontClass = useFontScaleClass()
  /**
   * 键盘避让（思傅 2026-11-02）：本页固定高度 ScrollView 内部滚动，
   * 微信 textarea 的 adjustPosition 只上推页面 ⇒ 识别结果卡片靠下时被输入法盖住。
   * 见 lib/use-keyboard-avoid.ts。`160` = 原有的 pb-40。
   */
  const kb = useKeyboardAvoid(160)
  /**
   * D-136：识别成功后把结果「送进眼睛」，不只是一闪而过的 toast。
   * 本页是固定高度 ScrollView（页面本身不滚），所以必须量容器相对
   * ScrollView 的位置再写受控 scrollTop；量晚了 DOM 还没挂载，量早了被
   * 下一次 setState 打回，故统一延迟一帧 + 用 kb.scrollTo。
   */
  const revealRecognitionResult = (selector: string) => {
    setTimeout(() => {
      const q = Taro.createSelectorQuery()
      q.select('#recognize-scroll').scrollOffset()
      q.select('#recognize-scroll').boundingClientRect()
      q.select(selector).boundingClientRect()
      q.exec((res: unknown[]) => {
        const so = res?.[0] as { scrollTop?: number } | null
        const sv = res?.[1] as { top?: number } | null
        const el = res?.[2] as { top?: number } | null
        if (!so || typeof sv?.top !== 'number' || typeof el?.top !== 'number') return
        const target = Math.max(0, (so.scrollTop || 0) + (el.top - sv.top) - 16)
        kb.scrollTo(target)
      })
    }, 80)
  }
  /**
   * 「按题号提取」缺段落时的自动 OCR 是内部步骤，用户正在题号流程里；
   * 这时不要抢滚动/展开整页面板，否则刚点的定位框会被推走（M53 A12 行为不变）。
   */
  const suppressOcrRevealRef = useRef(false)
  /**
   * 页面是否已卸载（GK-23-19）。
   * 精准 OCR 是「提交任务 + 轮询」，最长 190s；用户识别一页就返回上一页时，
   * 轮询会继续跑到底——白烧后端配额、并在已卸载的页面上 setState。
   * 卸载瞬间置 true，runJob 每轮探一次即退出。
   */
  const unmountedRef = useRef(false)
  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
    }
  }, [])
  const [mode, setMode] = useState<Mode>(() => (Taro.getStorageSync('recog_mode') || 'paper') as Mode)
  /** D-125：本次进来是否恢复了上次的草稿（0 = 没有）。有值就渲染顶部恢复提示条 */
  const [restoredAt, setRestoredAt] = useState(0)
  const [subjects, setSubjects] = useState<Subject[]>([])
  const [defaultSubject, setDefaultSubject] = useState('')
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [loading, setLoading] = useState(false)
  /** D-276（GK-SRS-25 §7.3）：快速录入识别失败/无结果时就地给「识别不准怎么办」帮助入口 */
  const [paperOcrFailed, setPaperOcrFailed] = useState(false)
  /** D-276：导入文档失败时就地给「支持哪些文件、怎么导入」帮助入口 */
  const [docError, setDocError] = useState('')
  const [paperImage, setPaperImage] = useState('')
  // ── D-281 / P-122：自动分题页状态（与快速录入的 paperImage 完全隔离，快速录入流程不变）──
  /**
   * D-283 / P-124（多图/多页）：自动分题页来源页列表（单图也是长度 1）。
   * 当前页由 autoActivePage 指定，下面 autoImage/autoPage/autoSourceUrl 均为当前页的派生值。
   */
  const [autoPages, setAutoPages] = useState<AutoSplitPage[]>([])
  const [autoActivePage, setAutoActivePage] = useState(0)
  /** D-294：本次自动分题下发的 OCR 文本行（按当前框重新划分隐藏文字；空 = 无数据，保留原文字） */
  const [autoRegions, setAutoRegions] = useState<AutoSplitRegion[]>([])
  /** 自动分题请求进行中（独立于 loading，网络慢时可单独提示） */
  const [autoSplitting, setAutoSplitting] = useState(false)
  /** 当前选中的分题框组（0 起，对应「当前页」buildDraftBoxGroups 顺序；null = 未选） */
  const [autoGroupIdx, setAutoGroupIdx] = useState<number | null>(null)
  /** 本次图片的裁图缓存（同组重复「看大图 / 裁出题图」不重复裁；key 含页下标） */
  const autoCropCacheRef = useRef<Map<string, { key: string; url: string }>>(new Map())
  /** D-298：加图形裁图防重入（同一时刻只裁一张） */
  const autoFigureBusyRef = useRef(false)
  // D-299：图形框拖动 / 调边后按新框重裁 —— 同一张图形连续调整按序号只认最后一次裁图结果；
  // committed 记每张图形最后一次已裁成的框 + 图（裁图失败时回退到两者配套的状态）
  const figureAdjustSeqRef = useRef<Record<string, number>>({})
  const figureCommittedRef = useRef<Record<string, { box: BoxRect; key: string; url: string }>>({})
  /** D-283：完整 ImageEditor 精修本题图（先裁出本题图 → 编辑器调整 → 写回题图） */
  const [autoEditImg, setAutoEditImg] = useState<{
    members: number[]
    gi: number
    page: number
    cacheKey: string
    url: string
  } | null>(null)
  /** 当前页来源（越界时夹回合法下标） */
  const autoCurPage = autoPages.length
    ? autoPages[Math.max(0, Math.min(autoPages.length - 1, autoActivePage))]
    : undefined
  /** 自动分题页当前页本机照片（叠加框/分题用） */
  const autoImage = autoCurPage?.src || ''
  /** 后端下发的当前页 OCR 输入图实际像素尺寸（框坐标的页尺寸；无框时为空） */
  const autoPage = autoCurPage?.page
  /** 当前页上传后得到的来源图公网 URL（裁出本题题图 / 看大图调用 crop-box 用） */
  const autoSourceUrl = autoCurPage?.sourceUrl || ''
  /** P-040/D-119：文字/解答降为次要——OCR 面板默认收起，用户主动展开才占屏 */
  const [expandedOcrEntries, setExpandedOcrEntries] = useState<Record<number, boolean>>({})
  const [pageOcrExpanded, setPageOcrExpanded] = useState(false)
  const [questionImage, setQuestionImage] = useState('')
  const [answerImage, setAnswerImage] = useState('')
  const [docFile, setDocFile] = useState('')
  // 导入文档（思傅 2026-10-21：「导入并识别」拆两步）——先「导入」上传文档拿 URL，
  // 再「识别题目」提取内容；识别结果不自动入库，由用户点底部「存入收件箱」自选。
  const [docName, setDocName] = useState('')     // 展示名（文件名）
  const [docUrl, setDocUrl] = useState('')       // 已导入的云端 URL（识别用）
  // D-133/P-046 Q4①：从资料库选来的文档 id，仅用于校对后回写隐藏检索层（不展示机器 OCR）
  const [recognizedLibraryId, setRecognizedLibraryId] = useState('')
  const [docImporting, setDocImporting] = useState(false)
  const [unmatched, setUnmatched] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [exporting, setExporting] = useState(false)
  // #109 部分序号识别：序号输入框（如 "3,5,8-12"）+ 勾选态存 Draft.selected
  const [seqInput, setSeqInput] = useState('')
  // ── P-031 按题号提取：输入题号 → 系统给候选框 → 逐题确认裁图（只存图片）──
  /**
   * 思傅 2026-11-17 二修：弹层输入看不到已输入内容，且打字时还要看原图 ⇒
   * 撤销弹层，改为**当前页顶部的常驻输入框**。这个 state 只用于从下方
   * 「按题号提取」卡片一键回到顶部并聚焦，不再代表弹层开关。
   */
  const [seqTopFocus, setSeqTopFocus] = useState(false)
  const [seqRows, setSeqRows] = useState<SeqRow[]>([])
  /** 本次定位时本页实际识别到的题号（用于解释「为什么第 N 题没定位」） */
  const [seqDetected, setSeqDetected] = useState<number[]>([])
  const [seqCropping, setSeqCropping] = useState<{ idx: number; kind: 'stem' | 'answer' | 'extra' } | null>(null)
  const [seqBusy, setSeqBusy] = useState(false)
  /** P-031 r4：正在补全图形（精准模式跑版面分析，较慢，独立于定位本身的忙碌态） */
  const [figBusy, setFigBusy] = useState(false)
  /**
   * 上一次定位用的输入（段落 + 尺寸 + 图形块）。
   * 补图时**必须用同一份段落**重算：若换成精准识别的分段，文字框也会跟着变，
   * 用户会看到「点了个补图，结果所有框都挪了」——那不是补图，是换了另一套结果。
   */
  const lastLocateRef = useRef<{
    pageId: number
    seqs: number[]
    /** 方案 A：分节输入；null = 老路径（纯数字题号） */
    refs: SectionedRef[] | null
    segs: PageTextSegment[]
    pw: number
    ph: number
    figs: FigureSeg[]
  } | null>(null)

  // 图片编辑器：{ slot, src, autoAction }（auto = 自动分题页照片）
  const [editor, setEditor] = useState<{ slot: 'paper' | 'question' | 'answer' | 'auto'; src: string; autoAction?: ImageAction | null } | null>(null)

  const [picker, setPicker] = useState(false)
  /** 资料库弹窗这次是给「导入文档」选，还是给「错题提取」选来源文件 */
  const [pickerForBoard, setPickerForBoard] = useState(false)

  // P2 叠加视图：页面尺寸 / 题面图 URL / 全部系统块 / 编辑器开关 / 重切中
  const [pageSize, setPageSize] = useState({ w: 0, h: 0 })
  const [questionUrl, setQuestionUrl] = useState('')
  const [sysBlocks, setSysBlocks] = useState<WrongBlockSummary[]>([])
  const [showEditor, setShowEditor] = useState(false)
  const [recropBusy, setRecropBusy] = useState(false)
  // P3 全页 OCR 文本（阅读序）：选择粘贴面板数据源
  const [pageText, setPageText] = useState<PageTextSegment[]>([])
  const [textBusy, setTextBusy] = useState(false)
  /** 新画框草稿的合成 id（单调递减，避开系统块正 id 与删除后的序号复用） */
  const synthIdRef = useRef(0)

  // ---------- #150 人工辅助错题整理状态 ----------
  const [boardPages, setBoardPages] = useState<BoardPage[]>([])
  const [activePage, setActivePage] = useState(0)
  /**
   * 来源页切换条的受控横向偏移（D-181）。
   * ⛔ 不要再改回 `scrollIntoView` + `scrollIntoViewAlignment="center"`：微信小程序的
   * scroll-view **只支持 `scroll-into-view`（滚到可见）**，没有 alignment 这个属性，
   * 所以旧写法最多把选中页滚进视野、永远不会居中，用户仍要往后划。
   * 这里按「缩略图宽 46 + 间距 8」手算目标偏移，再用受控 scrollLeft 精确居中。
   */
  const [boardScrollLeft, setBoardScrollLeft] = useState(0)
  const BOARD_THUMB_W = 46
  const BOARD_THUMB_GAP = 8

  /** 把第 i 个页缩略图滚到切换条水平正中 */
  const centerPageThumb = (i: number) => {
    const q = Taro.createSelectorQuery()
    q.select('#boardPageStrip').boundingClientRect()
    q.select('#boardPageStrip').scrollOffset()
    q.exec((res: any[]) => {
      const rect = res && res[0]
      const off = res && res[1]
      const cw = (rect && rect.width) || 0
      if (!cw) return
      // 内容宽 = 所有缩略图 + 末尾「＋」+ 各项间距
      const count = boardPages.length + 1
      const contentW = count * BOARD_THUMB_W + (count - 1) * BOARD_THUMB_GAP
      const max = Math.max(0, contentW - cw)
      const raw = i * (BOARD_THUMB_W + BOARD_THUMB_GAP) + BOARD_THUMB_W / 2 - cw / 2
      const want = Math.max(0, Math.min(max, raw))
      const cur = (off && off.scrollLeft) || 0
      // 受控 scrollLeft 写入同值不会触发滚动；差不到 1px 说明已在位，不必再动
      if (Math.abs(want - cur) < 1) return
      setBoardScrollLeft(want)
    })
  }
  const [board, setBoard] = useState<BoardEntry[]>([])
  const [boardBusy, setBoardBusy] = useState(false)
  /** P-068：Word 分批续加游标（doc + 下一张序号）；其它来源/保存后清空 */
  const [wordBatch, setWordBatch] = useState<{ doc: LibraryDoc; total: number; next: number } | null>(null)
  /**
   * 页内裁剪编辑器（D-082）：
   *  - `entryIdx >= 0`：裁出的图进指定题（补图 / 裁答案）；
   *  - `entryIdx < 0`：**新建一题**再放图——思傅 2026-11-17 报「多图时后一张裁完
   *    把前面裁的题覆盖」，根因就是所有页都往同一道题里塞。现在一次裁剪任务默认一题。
   */
  const [cropEditor, setCropEditor] = useState<{
    src: string
    entryIdx: number
    kind: 'stem' | 'answer' | 'extra'
  } | null>(null)
  // 题目卡里点开已裁剪的图 → 编辑器（思傅 2026-10-21：支持裁剪/旋转/灰度/高清等）
  const [editImg, setEditImg] = useState<{ entryIdx: number; imgIdx: number; url: string } | null>(null)
  // 来源页点开大图 → 编辑器（思傅 2026-10-21：来源页同样「点图片 = 打开并编辑」，与「＋裁剪题目」分开）
  const [pageEditImg, setPageEditImg] = useState<{ pageIdx: number; url: string } | null>(null)
  /** D-125：保存成功后 state 会清空，但「另存 Word」还要用到这批识别结果 */
  const savedDraftsRef = useRef<Draft[] | null>(null)
  const boardIdRef = useRef(0)

  // #150 诊断：OCR 自检弹层（定位「未检测到文本」根因）
  const [diagLoading, setDiagLoading] = useState(false)
  const [diagText, setDiagText] = useState<string | null>(null)
  const [diagError, setDiagError] = useState<string | null>(null)

  /**
   * D-125 ①：进页面先铺上次的草稿（思傅 2026-11-21）。
   *
   * 场景：裁剪时手指贴屏幕左边起手，被系统当成「返回」直接弹出去，再进来全没了。
   * 平台侧禁止不了（`disableSwipeBack` 自微信 7.0.5 起失效），所以这里做兜底：
   * 恢复来源页/已裁好的题/识别结果，并在顶部明说「恢复了什么、什么时候的」，
   * 用户不想接着做可以一键丢弃 —— 不搞"悄悄恢复"那种让人怀疑数据来源的体验。
   *
   * ⚠️ 必须放在下面「split 模式补一条空题」的 effect **之前**：
   *    那个 effect 见 board 为空就塞一条空题目，先恢复再渲染才不会多出一条。
   */
  const draftRestoredRef = useRef(false)
  useEffect(() => {
    if (draftRestoredRef.current) return
    draftRestoredRef.current = true
    const box = loadDraft<RecogDraft>(RECOG_DRAFT_KEY, RECOG_DRAFT_V)
    if (!box || !draftHasContent(box.data)) {
      clearDraft(RECOG_DRAFT_KEY)
      return
    }
    const d = box.data
    setMode(d.mode || 'paper')
    setPaperImage(d.paperImage || '')
    // D-283：优先恢复多页列表；旧草稿只有 autoImage 时兜底成单页（向后兼容，不 bump 草稿版本）
    const restoredAutoPages: AutoSplitPage[] = Array.isArray(d.autoPages) && d.autoPages.length
      ? d.autoPages
      : d.autoImage
        ? [{
            src: d.autoImage,
            sourceKey: '',
            sourceUrl: d.autoSourceUrl || '',
            page: d.autoPage && d.autoPage.w > 0 && d.autoPage.h > 0 ? d.autoPage : undefined,
          }]
        : []
    setAutoPages(restoredAutoPages)
    setAutoActivePage(
      Math.min(Math.max(0, Number(d.autoActivePage) || 0), Math.max(0, restoredAutoPages.length - 1)),
    )
    setDrafts(Array.isArray(d.drafts) ? d.drafts : [])
    setAutoRegions(Array.isArray(d.autoRegions) ? d.autoRegions : [])
    setDocName(d.docName || '')
    setDocUrl(d.docUrl || '')
    // 草稿不保存来源资料 id ⇒ 恢复的批次不能回写到当前文档，避免写错资料
    setRecognizedLibraryId('')
    const pages = Array.isArray(d.boardPages) ? d.boardPages : []
    const entries = Array.isArray(d.board) ? d.board : []
    setBoardPages(pages)
    setBoard(entries)
    setActivePage(Math.min(d.activePage || 0, Math.max(0, pages.length - 1)))
    // id 游标必须推到已恢复条目的最大值之后再 ++，否则新增会撞 key（列表错乱/覆盖）
    boardIdRef.current = entries.reduce((m, e) => Math.max(m, e.id || 0), 0)
    setRestoredAt(box.at)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** 恢复后的实质内容计数（提示条文案用，同时决定要不要挂离开确认） */
  const draftCount = drafts.length + boardPages.length
    + board.reduce((n, e) => n + ((e.text?.trim() ? 1 : 0) + (e.images?.length ?? 0) + (e.answerImages?.length ?? 0)), 0)

  /**
   * D-125 ②：自动存草稿（防抖 400ms）。
   * 只在有实质内容时写；存成功保存流程清空后再进来不会"诈尸"。
   * 写失败（Storage 满/超限）由 op-draft 静默吞掉 —— 不能因为存草稿把录入搞崩。
   */
  useEffect(() => {
    const snap: RecogDraft = {
      mode,
      paperImage,
      drafts,
      docName,
      docUrl,
      boardPages,
      board,
      activePage,
      autoImage,
      autoPage,
      autoSourceUrl,
      // D-283：多页来源列表 + 当前页（同时保留旧字段 autoImage/autoPage/autoSourceUrl 兼容）
      autoPages,
      autoActivePage,
      // D-294：OCR 文本行（供恢复后调框/补题仍能按框重划隐藏文字）
      autoRegions,
    }
    const timer = setTimeout(() => {
      if (!draftHasContent(snap)) {
        clearDraft(RECOG_DRAFT_KEY)
        return
      }
      saveDraft(RECOG_DRAFT_KEY, RECOG_DRAFT_V, snap)
    }, 400)
    return () => clearTimeout(timer)
  }, [mode, paperImage, drafts, docName, docUrl, boardPages, board, activePage, autoImage, autoPage, autoSourceUrl, autoPages, autoActivePage, autoRegions])

  /**
   * D-125 ③：离开前确认。**只对 Android 生效**（平台限制，见 lib/leave-guard.ts 注释）；
   * iOS 侧滑返回绕不过去（`disableSwipeBack` 自微信 7.0.5 起失效），靠上面的草稿兜底。
   * 卸载时必须关掉，否则提示会串到别的页面。
   */
  const draftDirty = !!restoredAt || draftCount > 0
  useEffect(() => {
    setLeaveGuard(draftDirty, '本次录入还没存入收件箱，确定离开？')
    return () => setLeaveGuard(false)
  }, [draftDirty])

  /**
   * D-142：把「这次活干完了」的工作台一次清干净。
   *
   * 旧代码保存成功只清 drafts（或只清 paperImage），boardPages / board / pageText 还留着，
   * `draftCount` 立刻又 >0 ⇒ 离开确认弹「本次录入还没存入收件箱」——可题已经入库了。
   * 这里所有会算进草稿计数的状态一起清；`savedDraftsRef` 是「另存 Word」的快照，不动。
   */
  const clearWorkspaceAfterSave = () => {
    clearDraft(RECOG_DRAFT_KEY)
    setRestoredAt(0)
    setPaperImage('')
    // D-283：多页来源列表与当前页一并清空（旧单页字段均为派生值，无需单独重置）
    setAutoPages([])
    setAutoActivePage(0)
    setAutoRegions([])
    setAutoEditImg(null)
    setAutoSplitting(false)
    setAutoGroupIdx(null)
    autoCropCacheRef.current.clear()
    setDrafts([])
    setDocName('')
    setDocUrl('')
    setBoardPages([])
    setBoard([])
    setActivePage(0)
    setPageText([])
    setRecognizedLibraryId('')
    setWordBatch(null)
  }

  /**
   * D-144（思傅 2026-11-23）：「再次进入还显示上次的处理内容」——恢复规则收紧。
   *
   * 旧行为：只要 Storage 里有草稿，下次进页面就恢复。于是用户**主动**点左上角返回、
   * 或点系统提示里的「确定」离开之后，回来还是那堆旧内容，像"没退干净"。
   * 新规则只有两种退出算「值得恢复」：
   *   ① 进程被杀/崩溃/断电 —— 组件不会卸载，草稿天然留着；
   *   ② 正在编辑时被边缘手势误滑退出 —— 卸载前 1.5s 内有贴左边缘的滑动（D-125 的原始场景）。
   * 其余卸载（左上角返回、安卓「确定离开」）一律清草稿，下次进来是干净的空白页。
   *
   * ⚠️ 依赖平台事实（见 lib/edge-swipe.ts）：点左上角是原生导航栏，页面收不到触摸，
   *    不会被误判成滑动；判断不出来时倾向"保留"，宁可多恢复一次也不丢用户的活。
   */
  const edgeSwipe = useEdgeSwipeGuard()
  useEffect(() => {
    return () => {
      if (edgeSwipe.isAccidentalExit()) return
      clearDraft(RECOG_DRAFT_KEY)
    }
    // 卸载只跑一次；isAccidentalExit 读的是 ref，不受闭包过期影响
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** D-125：丢弃上次的草稿（提示条右侧按钮）——清本地快照 + 清当前内容，不碰任何已入库数据 */
  const handleDiscardDraft = () => {
    clearWorkspaceAfterSave()
    Taro.showToast({ title: '已丢弃上次的草稿', icon: 'none' })
  }

  // 进入错题提取模式时给一条空题目，降低「从哪开始」的迷茫（用户删光后不补）
  useEffect(() => {
    if (mode === 'split' && board.length === 0) {
      setBoard([{ id: ++boardIdRef.current, text: '', images: [], segments: [], ocr: 'idle' }])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  // #111 doc 模式的「默认归类学科」Picker 也依赖 subjects：改为挂载即拉（原来只在
  // split 模式拉，doc 用户先点 Picker 时 subjects 恒为空数组 → 弹出空白页）
  useEffect(() => {
    if (subjects.length > 0) return
    void ensureSubjects()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    Taro.removeStorageSync('recog_mode')
  }, [])

  /**
   * ⭐ 思傅 2026-11-17（D-079）：进页面就在后台把 OCR 侧车烘热。
   *
   * 侧车空闲 15 分钟会被回收，冷启动要 `systemctl start` + 探针预热约 15s。
   * 这段以前是算在「第一次识别」的请求里的，加上摆正/推理就顶到微信 60s 上限
   * ⇒ 用户看到「识别失败」，而侧车其实刚起来（换个入口再点又成功了）。
   *
   * 这里 fire-and-forget：不挡界面、失败静默（真正的识别请求还有一层兜底）；
   * 用户真正点识别时 `warmupQuiet()` 复用同一个 promise，已热则秒回。
   */
  useEffect(() => {
    void warmupOcr().catch(() => undefined)
  }, [])

  /** 确保学科列表已加载（#111：失败不抛、返回空数组，由调用方做 sid 守卫） */
  const ensureSubjects = async (): Promise<Subject[]> => {
    if (subjects.length > 0) return subjects
    try {
      const list = await fetchSubjects()
      setSubjects(list)
      setDefaultSubject((prev) => prev || list[1]?.id || list[0]?.id || '')
      return list
    } catch (e) {
      console.error('拉取学科列表失败', e)
      return []
    }
  }

  const chooseImage = async (slot: 'paper' | 'question' | 'answer' | 'auto') => {
    // 先过隐私闸门：未授权时 chooseMedia 会被基础库挂起（既不成功也不失败），
    // 表现为「点了没反应」。闸门会把这种情况变成明确提示。
    // GK-23-24：监护人同意（业务）→ 平台授权（基础库），两道闸门都要过
    if (!(await guardPolicy('选择图片'))) return
    if (!(await guardPrivacy('选择图片'))) return
    try {
      // 🔴 P-079 / D-202（思傅 2026-12-02 拍板方案 B）：**取原图**，再在本页一次性压到 1600。
      // 旧写法不传 sizeType ⇒ 微信给默认压缩档（真机整页 ≈828×1061，A4 ≈100dpi），
      // 而几何纠偏只重采样不放大 ⇒ 摆正后仍是 828 宽，屏上拉伸发虚（D-201 取证）。
      // 现在预览 / 几何动作 / OCR / 保存**共用这一份 1600** 的副本，零坐标分裂风险。
      const multi = slot === 'auto'
      const res = await Taro.chooseMedia({
        // D-283 / P-124（多图/多页）：自动分题页可一次选多张（最多 9 页）；其它入口仍单张
        count: multi ? MAX_AUTO_PAGES : 1,
        mediaType: ['image'],
        sourceType: ['camera', 'album'],
        sizeType: ['original'],
      })
      const pickedList = (res.tempFiles || []).map((f) => f?.tempFilePath || '').filter(Boolean)
      const picked = pickedList[0] || ''
      if (!picked) throw new Error('empty tempFilePath')
      const entry = await normalizeEntryImage(picked, ENTRY_MAX_SIDE, `recognize:${slot}`)
      // B-1 取证：这里记的是**归一后**的最终路径与尺寸（P-079 之后这就是全流程的源）
      void logImageEntry(
        'recognize',
        `slot=${slot}`,
        [{ tempFilePath: entry.path, size: res.tempFiles?.[0]?.size }],
        `original→${ENTRY_MAX_SIDE}`,
      )
      if (!multi || pickedList.length === 1) {
        setEditor({ slot, src: entry.path })
        return
      }
      // D-283：一次选了多张 → 不再逐张过单图编辑器，逐张归一到 1600 后直接多页自动分题
      const entries: string[] = [entry.path]
      for (let i = 1; i < pickedList.length; i++) {
        const e = await normalizeEntryImage(pickedList[i], ENTRY_MAX_SIDE, 'recognize:auto')
        entries.push(e.path)
      }
      setAutoPages(entries.map((src) => ({ src, sourceKey: '', sourceUrl: '' })))
      setAutoActivePage(0)
      setAutoGroupIdx(null)
      autoCropCacheRef.current.clear()
      void runAutoSplit(entries)
    } catch (e) {
      reportChooseFail(e, '选择图片')
    }
  }

  const openEditorWithAction = (slot: 'paper' | 'question' | 'answer', action: ImageAction) => {
    if (slot === 'paper' && paperImage) setEditor({ slot, src: paperImage, autoAction: action })
    else if (slot === 'question' && questionImage) setEditor({ slot, src: questionImage, autoAction: action })
    else if (slot === 'answer' && answerImage) setEditor({ slot, src: answerImage, autoAction: action })
    else Taro.showToast({ title: '请先选择图片', icon: 'none' })
  }

  const handleEditorConfirm = (path: string) => {
    const slot = editor?.slot
    setEditor(null)
    if (!slot) return
    // 回填到对应 slot，供后续「识别文字 / 直接保存」复用编辑结果（不在此落库）
    if (slot === 'paper') setPaperImage(path)
    else if (slot === 'question') setQuestionImage(path)
    else if (slot === 'answer') setAnswerImage(path)
    else if (slot === 'auto') {
      // D-281：自动分题页 —— 选图/编辑确认后直接自动分题，无需再点「识别文字」
      // D-283：多页时编辑器只改「当前页」的图，其余页保持不变，再整批重新分题
      if (autoPages.length > 1) {
        const idx = Math.max(0, Math.min(autoPages.length - 1, autoActivePage))
        const nextPages = autoPages.map((p, i) =>
          i === idx ? { ...p, src: path, sourceKey: '', sourceUrl: '', page: undefined } : p,
        )
        setAutoPages(nextPages)
        setAutoGroupIdx(null)
        autoCropCacheRef.current.clear()
        void runAutoSplit(nextPages.map((p) => p.src))
        return
      }
      setAutoPages([{ src: path, sourceKey: '', sourceUrl: '' }])
      setAutoActivePage(0)
      setAutoGroupIdx(null)
      autoCropCacheRef.current.clear()
      void runAutoSplit(path)
    }
  }

  const handleRecognizePaper = async () => {
    if (!paperImage) {
      Taro.showToast({ title: '请先拍照或选择图片', icon: 'none' })
      return
    }
    const subs = await ensureSubjects()
    const sid = defaultSubject || subs[1]?.id || subs[0]?.id
    if (!sid) {
      Taro.showToast({ title: '学科列表未就绪，请确认后端已启动后重试', icon: 'none' })
      return
    }
    setLoading(true)
    setPaperOcrFailed(false)
    setDrafts([])
    setSeqInput('')
    setUnmatched([])
    try {
      // D-079：先确保 OCR 侧车已烘热（冷启动 ~15s），别把这段时间算进识别请求
      await warmupQuiet()
      const result = await recognizePaper(paperImage, sid)
      // D-278：question_image_keys 已由 recognizePaper 挂上本次上传的照片 key ⇒ 存入收件箱时
      // 原图随题干一起落库（question_images），详情页可「从题面图裁图」。
      // 出卷档位显式 none：这张是整页原图（常含多道题），只作裁图源，不自动当「整题原图」
      // 印进汇总/导出（否则 N 道题会各印一整页原图）；裁出内嵌切图后 D-270 按 inline 出卷。
      setDrafts(result.map((r) => ({ ...r, subject_id: sid, figure_mode: r.figure_mode ?? 'none' })))
      // D-136：结果卡片在长 ScrollView 底部，不滚过去用户会以为「点了没反应」
      if (result.length) revealRecognitionResult('#recognition-results')
      else setPaperOcrFailed(true)
      Taro.showToast({ title: `识别到 ${result.length} 道题`, icon: 'none' })
    } catch (e) {
      console.error('识别失败', e)
      setPaperOcrFailed(true)
      Taro.showToast({ title: OCR_FAIL_TOAST, icon: 'none' })
    } finally {
      setLoading(false)
    }
  }

  /**
   * D-281 / P-122：「自动分题」页 —— 选图/拍照确认后直接分题（无需再点「识别文字」）。
   * 一次 recognizeAutoSplit 同时拿回：题目 items（带每题目框）+ page/pages 页尺寸 + 来源图 URL；
   * 失败时保留照片可重拍；无框时退回文字列表（下方草稿卡片照旧可编辑保存）。
   * D-283 / P-124（多图/多页）：可传单张或多张路径；不传则沿用当前 autoPages 的图重新分题。
   */
  const runAutoSplit = async (pathOrPaths?: string | string[]) => {
    const list = Array.isArray(pathOrPaths)
      ? pathOrPaths.filter(Boolean)
      : pathOrPaths
        ? [pathOrPaths]
        : (autoPages.length ? autoPages.map((p) => p.src) : autoImage ? [autoImage] : [])
    if (!list.length) {
      Taro.showToast({ title: '请先拍照或选择图片', icon: 'none' })
      return
    }
    const subs = await ensureSubjects()
    const sid = defaultSubject || subs[1]?.id || subs[0]?.id
    if (!sid) {
      Taro.showToast({ title: '学科列表未就绪，请确认后端已启动后重试', icon: 'none' })
      return
    }
    setAutoSplitting(true)
    setLoading(true)
    setAutoGroupIdx(null)
    setAutoEditImg(null)
    autoCropCacheRef.current.clear()
    setAutoRegions([])
    setDrafts([])
    setSeqInput('')
    setUnmatched([])
    try {
      await warmupQuiet()
      const result = await recognizeAutoSplit(list.length === 1 ? list[0] : list, sid)
      // D-294：同趟下发 OCR 文本行（调框/手动补题后按当前框重划隐藏文字）
      setAutoRegions(Array.isArray(result.regions) ? result.regions : [])
      // D-283：按上传顺序重建来源页（每页带自己的 page 尺寸与来源 URL；下标 = page_index）
      const nextPages: AutoSplitPage[] = list.map((src, i) => ({
        src,
        sourceKey: result.sourceKeys[i] || '',
        sourceUrl: result.sourceUrls[i] || '',
        page: (result.pages && result.pages[i]) || (list.length === 1 ? result.page : undefined),
      }))
      setAutoPages(nextPages)
      setAutoActivePage(0)
      const next: Draft[] = result.items.map((r) => ({
        ...r,
        subject_id: sid,
        figure_mode: r.figure_mode ?? 'none',
      }))
      setDrafts(next)
      const boxed = buildDraftBoxGroups(next).length
      Taro.showToast({
        title: boxed ? `已分出 ${boxed} 题` : `识别到 ${next.length} 题，未定位到题目框`,
        icon: 'none',
      })
      if (!boxed) revealRecognitionResult('#recognition-results')
    } catch (e) {
      console.error('自动分题失败', e)
      Taro.showToast({ title: '自动分题失败，请重试或换一张更清楚的图片', icon: 'none' })
    } finally {
      setAutoSplitting(false)
      setLoading(false)
    }
  }

  /** D-281：点分题框 / 序号选中本题（gi = 当前页 buildDraftBoxGroups 顺序） */
  const handleAutoSelectGroup = (gi: number) => {
    setAutoGroupIdx(gi)
  }

  /** D-283 / P-124：切换自动分题页（多页时只显示当前页的图与框；切页清掉选中态） */
  const handleSwitchAutoPage = (i: number) => {
    if (i < 0 || i >= autoPages.length || i === autoActivePage) return
    setAutoActivePage(i)
    setAutoGroupIdx(null)
  }

  /**
   * D-293：自动分题按本题分段框裁图（一次请求）——单段沿用旧单框裁图（同页来源 URL），
   * 跨栏/跨页多段则把各段归一化框 + 各自页来源 URL 交后端逐段裁剪并纵向拼接；
   * 同组分段结果走内存缓存（key 含页下标与各段框），看大图/裁出题图/存入共用。
   * D-282（R8）：裁图一律 temp: true（临时对象，未保存 24h 孤儿回收），未保存前不留永久孤儿。
   */
  const cropAutoGroupOnce = async (
    group: Pick<DraftBoxGroup, 'box' | 'segments'>,
  ): Promise<{ crop: { key: string; url: string }; cacheKey: string }> => {
    const segments: BoxSegment[] = Array.isArray(group.segments) && group.segments.length
      ? group.segments
      : [{ box: group.box, page_index: 0 }]
    const cacheKey = segmentsCropKey(segments)
    const cached = autoCropCacheRef.current.get(cacheKey)
    if (cached) return { crop: cached, cacheKey }
    const dims = segments.map((s) => autoPages[s.page_index]?.page || (s.page_index === 0 ? autoPage : undefined))
    const urls = segments.map((s) => autoPages[s.page_index]?.sourceUrl || (s.page_index === 0 ? autoSourceUrl : ''))
    const rects = segmentsToCropRects(segments, dims)
    if (!rects) throw new Error('本题框位置不完整，暂不能裁图，请重新分题')
    if (rects.some((_, i) => !urls[i])) throw new Error('来源图未就绪，请重新分题后再试')
    const res = rects.length === 1
      ? await cropBoxHighRes({ image_url: urls[0], box: rects[0].rect, temp: true })
      : await cropBoxHighRes({
          segments: rects.map((r, i) => ({ image_url: urls[i], box: r.rect })),
          temp: true,
        })
    if (!res?.key || !res?.url) throw new Error('裁图失败，请重试')
    const crop = { key: res.key, url: res.url }
    autoCropCacheRef.current.set(cacheKey, crop)
    return { crop, cacheKey }
  }

  /**
   * D-282 / P-123（P2 手动拖拽纠框）：把手动调整后的框写回同组全部成员（保持相同坐标 = 仍同框同序号），
   * 清掉旧框的裁图缓存；「看大图 / 调整题图」按新框裁图。
   * D-293 / D-295：跨栏/跨页分段题按段（segIndex）单独调整 —— 只替换被拖的那一段，其它段原样保留、
   * 段序（阅读序）不变；兼容字段 box 同步（同页多段取并集、跨页取首段）。
   * D-294：调框后按新分段框重新划分隐藏 OCR 文字（`ocrTextForSegments`，框内文本行按阅读序；无 regions 数据时保留原文字）。
   */
  const handleAutoAdjustBox = (gi: number, box: BoxRect, segIndex = 0) => {
    const groups = buildDraftBoxGroups(drafts, autoActivePage)
    const group = groups[gi]
    if (!group) return
    const oldSegs = group.segments
    const segAt = Number.isInteger(segIndex) && segIndex >= 0 && segIndex < oldSegs.length ? segIndex : 0
    const targetSeg = oldSegs[segAt]
    if (!targetSeg) return
    const next: BoxRect = {
      x0: Math.round(box.x0),
      y0: Math.round(box.y0),
      x1: Math.round(box.x1),
      y1: Math.round(box.y1),
    }
    if (!(next.x1 > next.x0 && next.y1 > next.y0)) return
    const segPageRaw = Number(targetSeg.page_index)
    const segPage = Number.isFinite(segPageRaw) && segPageRaw >= 0 ? Math.floor(segPageRaw) : autoActivePage
    const dim = autoPages[segPage]?.page || (segPage === autoActivePage ? autoPage : undefined)
    if (dim && dim.w > 0 && dim.h > 0) {
      if (!(next.x0 >= 0 && next.y0 >= 0 && next.x1 <= dim.w && next.y1 <= dim.h)) return
    }
    const nextSegs: BoxSegment[] = oldSegs.map((sg, i) => (
      i === segAt ? { box: next, page_index: sg.page_index } : { box: { ...sg.box }, page_index: sg.page_index }
    ))
    const oldKey = segmentsCropKey(oldSegs)
    const newKey = segmentsCropKey(nextSegs)
    const clash = groups.some((g, i) => i !== gi && segmentsCropKey(g.segments) === newKey)
    if (clash) {
      // 与另一组分段完全重合会合并成一组：不静默吞并，提示往回挪一点
      Taro.showToast({ title: '调整后的框与另一题完全重合，请挪开一点', icon: 'none' })
      return
    }
    autoCropCacheRef.current.delete(oldKey)
    // 兼容字段 box：同页多段取并集、跨页取首段（与 buildDraftBoxGroups 同口径；绘制/裁图一律用 segments）
    const samePage = nextSegs.every((sg) => sg.page_index === nextSegs[0].page_index)
    const compat: BoxRect = { ...nextSegs[0].box }
    if (samePage) {
      for (const sg of nextSegs) {
        if (sg.box.x0 < compat.x0) compat.x0 = sg.box.x0
        if (sg.box.y0 < compat.y0) compat.y0 = sg.box.y0
        if (sg.box.x1 > compat.x1) compat.x1 = sg.box.x1
        if (sg.box.y1 > compat.y1) compat.y1 = sg.box.y1
      }
    }
    const flat = nextSegs.map((sg) => ({
      x0: sg.box.x0, y0: sg.box.y0, x1: sg.box.x1, y1: sg.box.y1, page_index: sg.page_index,
    }))
    // D-294：按新分段框重划隐藏文字（框内没行 ⇒ ''；无 regions 数据 ⇒ null，保留原文字）
    const reassigned = ocrTextForSegments(autoRegions, nextSegs)
    const idxSet = new Set(group.members)
    setDrafts((prev) => prev.map((d, i) => {
      if (!idxSet.has(i)) return d
      const nextDraft: Draft = {
        ...d,
        box: { ...compat },
        box_segments: nextSegs.length > 1 ? flat : undefined,
      }
      if (reassigned !== null) {
        // 同组多成员的文字统一收进代表题，避免保存时旧文字又被拼回来
        nextDraft.question_content = i === group.root ? reassigned : ''
      }
      return nextDraft
    }))
    setAutoGroupIdx(gi)
  }

  /**
   * D-294：手动加题 —— 看板手绘的新框（页像素）追加成一道新题（同页单段框），
   * 文字按新框内的 OCR 文本行重新取（无 regions 数据时留空），可再拖框角微调。
   */
  const handleAutoAddBox = (raw: BoxRect) => {
    const pi = autoActivePage
    const dim = autoPages[pi]?.page || autoPage
    const box: BoxRect = dim && dim.w > 0 && dim.h > 0
      ? fitAdjustedBox(raw, dim, 12)
      : { x0: Math.round(raw.x0), y0: Math.round(raw.y0), x1: Math.round(raw.x1), y1: Math.round(raw.y1) }
    if (!(box.x1 - box.x0 >= 12 && box.y1 - box.y0 >= 12)) return
    const segs: BoxSegment[] = [{ box, page_index: pi }]
    const existing = buildDraftBoxGroups(drafts, pi)
    if (existing.some((g) => segmentsCropKey(g.segments) === segmentsCropKey(segs))) {
      Taro.showToast({ title: '这个框和已有题目完全重合，请拖到别处或调整已有框', icon: 'none' })
      return
    }
    // 新框与已有题框有重叠（常见：原框把两题框成一题）⇒ 提示把原框拖角缩小，避免两题文字重复
    const hitOld = existing.some((g) =>
      g.segments.some((s) =>
        s.page_index === pi
        && Math.min(s.box.x1, box.x1) > Math.max(s.box.x0, box.x0)
        && Math.min(s.box.y1, box.y1) > Math.max(s.box.y0, box.y0),
      ),
    )
    const text = ocrTextForSegments(autoRegions, segs) ?? ''
    const sid = drafts[0]?.subject_id || defaultSubject || subjects[1]?.id || subjects[0]?.id || ''
    const newDraft: Draft = {
      question_content: text,
      wrong_answer: '',
      answer_content: '',
      solution: '',
      source: drafts[0]?.source || '',
      has_answer: false,
      question_image_keys: [],
      answer_image_keys: [],
      subject: '',
      level: 1,
      parent_index: null,
      stem: '',
      box,
      page_index: pi,
      figure_mode: 'none',
      subject_id: sid,
      selected: true,
    }
    const nextDrafts = [...drafts, newDraft]
    const nextGroups = buildDraftBoxGroups(nextDrafts, pi)
    const gi = nextGroups.findIndex((g) => g.members.includes(nextDrafts.length - 1))
    setDrafts(nextDrafts)
    setAutoGroupIdx(gi >= 0 ? gi : null)
    Taro.showToast({
      title: hitOld
        ? '已添加一题；原框如把新题也框进去了，请拖四角缩小原框'
        : text
          ? '已手动添加一题，可拖框角微调'
          : '已手动添加一题（框内没取到文字，可拖框调整）',
      icon: 'none',
      duration: hitOld ? 3000 : 2000,
    })
  }

  /**
   * D-298：给选中题目加图形 —— 看板手绘的图形框（页像素）按当前页来源图高分裁出（temp），
   * 追加到本题（代表成员）的 auto_figures；存入收件箱时随题追加到 content.question_images。
   * 只裁图 / 存图，不改题目框、不改隐藏文字、不重跑识别（多题共用图组时手动框出本题对应的图）。
   */
  const handleAutoAddFigure = async (gi: number, raw: BoxRect) => {
    const pi = autoActivePage
    const groups = buildDraftBoxGroups(drafts, pi)
    const group = groups[gi]
    if (!group) return
    const dim = autoPages[pi]?.page || (pi === autoActivePage ? autoPage : undefined)
    const srcUrl = autoPages[pi]?.sourceUrl || (pi === autoActivePage ? autoSourceUrl : '')
    if (!dim || !(dim.w > 0) || !(dim.h > 0) || !srcUrl) {
      Taro.showToast({ title: '来源图未就绪，请重新分题后再试', icon: 'none' })
      return
    }
    const box = fitAdjustedBox(raw, dim, 12)
    if (!(box.x1 - box.x0 >= 12 && box.y1 - box.y0 >= 12)) return
    const rect = boxToCropRect(box, dim)
    if (!rect) {
      Taro.showToast({ title: '图形范围无效，请重新框选', icon: 'none' })
      return
    }
    const rootDraft = drafts[group.root]
    const existed = (rootDraft?.auto_figures || []).some(
      (f) => f && f.page_index === pi
        && f.box.x0 === box.x0 && f.box.y0 === box.y0 && f.box.x1 === box.x1 && f.box.y1 === box.y1,
    )
    if (existed) {
      Taro.showToast({ title: '这个范围已加为本题图形，无需重复添加', icon: 'none' })
      return
    }
    if (autoFigureBusyRef.current) return
    autoFigureBusyRef.current = true
    try {
      const res = await cropBoxHighRes({ image_url: srcUrl, box: rect, temp: true })
      if (!res?.key || !res?.url) throw new Error('裁图失败，请重试')
      const fig: AutoFigure = { key: res.key, url: res.url, box, page_index: pi }
      setDrafts((prev) => prev.map((d, i) => (
        i === group.root ? { ...d, auto_figures: [...(d.auto_figures || []), fig] } : d
      )))
      setAutoGroupIdx(gi)
      Taro.showToast({ title: '已给本题添加图形，存入收件箱时随题保存', icon: 'none' })
    } catch (e) {
      console.error('加图形裁图失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message.slice(0, 40) : '添加图形失败，请重试', icon: 'none' })
    } finally {
      autoFigureBusyRef.current = false
    }
  }

  /**
   * D-299：图形框拖动 / 拖角边调整 —— 新框按页尺寸夹紧（最小边 12）、同题同页另一张图形已占用的范围拒绝；
   * 先乐观写回新框（松手后框立即停在新位置），再按新框高分裁图（temp）替换该图形的 key/url；
   * 同一张图形连续调整用序号只认最后一次裁图；裁图失败回退到上次已裁成的框与图。
   * 只动这张图形的框与图，不改题目框、不改隐藏文字、不重跑识别。
   */
  const handleAutoAdjustFigure = (gi: number, figureIndex: number, raw: BoxRect) => {
    const pi = autoActivePage
    const groups = buildDraftBoxGroups(drafts, pi)
    const group = groups[gi]
    if (!group) return
    const rootDraft = drafts[group.root]
    const list = rootDraft?.auto_figures || []
    const cur = list[figureIndex]
    if (!cur || cur.page_index !== pi) return
    const dim = autoPages[pi]?.page || (pi === autoActivePage ? autoPage : undefined)
    const srcUrl = autoPages[pi]?.sourceUrl || (pi === autoActivePage ? autoSourceUrl : '')
    if (!dim || !(dim.w > 0) || !(dim.h > 0) || !srcUrl) {
      Taro.showToast({ title: '来源图未就绪，请重新分题后再试', icon: 'none' })
      return
    }
    const box = fitAdjustedBox(raw, dim, 12)
    if (!(box.x1 - box.x0 >= 12 && box.y1 - box.y0 >= 12)) return
    const sameBox = (a: BoxRect, b: BoxRect) => (
      a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1
    )
    if (sameBox(box, cur.box)) return
    const dup = list.some((f, k) => k !== figureIndex && !!f && f.page_index === pi && sameBox(f.box, box))
    if (dup) {
      Taro.showToast({ title: '这个范围和本题另一张图形重合了，请挪开一点', icon: 'none' })
      return
    }
    const rect = boxToCropRect(box, dim)
    if (!rect) return
    const commitKey = `${group.root}:${figureIndex}`
    const seq = (figureAdjustSeqRef.current[commitKey] || 0) + 1
    figureAdjustSeqRef.current[commitKey] = seq
    setAutoGroupIdx(gi)
    // 乐观写回新框：松手后框立即停在新位置（裁图回来后替换成新裁出的图）
    setDrafts((prev) => prev.map((d, i) => (
      i === group.root
        ? {
            ...d,
            auto_figures: (d.auto_figures || []).map((f, k) => (
              k === figureIndex && !!f && sameBox(f.box, cur.box) ? { ...f, box } : f
            )),
          }
        : d
    )))
    void (async () => {
      try {
        const res = await cropBoxHighRes({ image_url: srcUrl, box: rect, temp: true })
        if (!res?.key || !res?.url) throw new Error('裁图失败，请重试')
        if (figureAdjustSeqRef.current[commitKey] !== seq) return
        figureCommittedRef.current[commitKey] = { box, key: res.key, url: res.url }
        setDrafts((prev) => prev.map((d, i) => (
          i === group.root
            ? {
                ...d,
                auto_figures: (d.auto_figures || []).map((f, k) => (
                  k === figureIndex && !!f && sameBox(f.box, box)
                    ? { ...f, box, key: res.key, url: res.url }
                    : f
                )),
              }
            : d
        )))
      } catch (e) {
        console.error('调整图形裁图失败', e)
        if (figureAdjustSeqRef.current[commitKey] !== seq) return
        // 裁图失败：回退到上一次已裁成的框与图（框与图始终配套），避免缩略图 / 入库图与框错位
        const committed = figureCommittedRef.current[commitKey]
        const fallback = committed && committed.key === cur.key ? committed : { box: cur.box, key: cur.key, url: cur.url }
        setDrafts((prev) => prev.map((d, i) => (
          i === group.root
            ? {
                ...d,
                auto_figures: (d.auto_figures || []).map((f, k) => (
                  k === figureIndex && !!f && sameBox(f.box, box)
                    ? { ...f, box: fallback.box, key: fallback.key, url: fallback.url }
                    : f
                )),
              }
            : d
        )))
        Taro.showToast({ title: '调整后的图形裁图失败，请再拖一次重试', icon: 'none' })
      }
    })()
  }

  /** D-298：移除选中题目的第 figureIndex 张图形（只清草稿；已裁临时图由孤儿回收兜底） */
  const handleAutoRemoveFigure = (gi: number, figureIndex: number) => {
    const groups = buildDraftBoxGroups(drafts, autoActivePage)
    const group = groups[gi]
    if (!group) return
    const list = drafts[group.root]?.auto_figures || []
    if (figureIndex < 0 || figureIndex >= list.length) return
    setDrafts((prev) => prev.map((d, i) => (
      i === group.root
        ? { ...d, auto_figures: (d.auto_figures || []).filter((_, k) => k !== figureIndex) }
        : d
    )))
    // D-299：移除后图形下标整体前移，旧的按序号记的裁图结果全部作废
    figureAdjustSeqRef.current = {}
    figureCommittedRef.current = {}
    setAutoGroupIdx(gi)
    Taro.showToast({ title: '已移除本题图形', icon: 'none' })
  }

  /**
   * D-283 / P-124（完整 ImageEditor 精修本题图）：编辑器结果写回同组全部成员的题图。
   * 只改题图（question_image_keys），不动框、不动 OCR 文字；存入收件箱时随题一起落库。
   */
  const handleAutoEditConfirm = async (result: string | CropUploaded) => {
    const t = autoEditImg
    setAutoEditImg(null)
    if (!t || !result) return
    try {
      const up = await resolveCropResult(result)
      const idxSet = new Set(t.members)
      setDrafts((prev) => prev.map((d, i) => (idxSet.has(i) ? { ...d, question_image_keys: [up.key] } : d)))
      // 本题框的裁图缓存也换成精修后的成品：再点「看大图 / 裁出题图」看到的是调整后的图
      autoCropCacheRef.current.set(t.cacheKey, { key: up.key, url: up.url })
      setAutoActivePage(t.page)
      setAutoGroupIdx(t.gi)
      Taro.showToast({ title: '已用调整后的图作为本题题图，存入收件箱时一并保存', icon: 'none' })
    } catch (e) {
      console.error('本题题图调整保存失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '保存失败，请重试', icon: 'none' })
    }
  }

  /** D-281：对选中框（一道题，含同框小题）执行操作 */
  const handleAutoAction = async (action: AutoGroupAction, gi: number) => {
    const groups = buildDraftBoxGroups(drafts, autoActivePage)
    const group = groups[gi]
    if (!group) return
    if (action === 'edit') {
      // 滚动到本题第一张文字卡片（与下方文字列表对齐）
      revealRecognitionResult(`#ocr-q-${group.root}`)
      return
    }
    if (action === 'toggle') {
      const idxSet = new Set(group.members)
      const allSelected = group.members.every((i) => drafts[i] && isDraftSelected(drafts[i]))
      setDrafts((prev) => prev.map((d, i) => (idxSet.has(i) ? { ...d, selected: !allSelected } : d)))
      return
    }
    if (action === 'delete') {
      const count = group.members.length
      Taro.showModal({
        title: count > 1 ? `删除这 ${count} 道小题？` : '删除这道题？',
        content: '删除后本题文字与题图不再保留（未存入收件箱）。',
        confirmText: '删除',
        confirmColor: '#A8321F',
        success: (m) => {
          if (!m.confirm) return
          const targets = [...group.members].sort((a, b) => b - a)
          setDrafts((prev) => {
            let next = prev.slice()
            for (const idx of targets) {
              if (idx < 0 || idx >= next.length) continue
              next = next.filter((_, i) => i !== idx).map((d) => {
                if (d.parent_index == null) return d
                if (d.parent_index === idx) return { ...d, parent_index: null, level: 1 }
                return d.parent_index > idx ? { ...d, parent_index: d.parent_index - 1 } : d
              })
            }
            return next
          })
          setAutoGroupIdx(null)
          Taro.showToast({ title: '已删除本题', icon: 'none' })
        },
      })
      return
    }
    // D-294：preview / refine（「裁出题图」已并入「调整题图」）按各段页像素框归一化 → 后端高分裁图（跨栏/跨页分段逐段裁后纵向拼接）
    if (!autoPage || !autoSourceUrl) {
      Taro.showToast({ title: '来源图未就绪，请重新分题后再试', icon: 'none' })
      return
    }
    try {
      // D-293：分段题由各段自带页下标与框（单段题行为不变）；失败时给出框/来源图提示
      const { crop, cacheKey } = await cropAutoGroupOnce(group)
      if (action === 'preview') {
        void Taro.previewImage({ urls: [crop.url], current: crop.url })
        return
      }
      if (action === 'refine') {
        // D-283 / P-124 + D-294：「调整题图」= 先按当前框裁出本题图，再用完整 ImageEditor（裁剪 / 旋转 / 灰度 / 高清）精修，确认后写回题图
        setAutoEditImg({ members: group.members.slice(), gi, page: autoActivePage, cacheKey, url: crop.url })
        return
      }
    } catch (e) {
      console.error('看大图 / 调整题图失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '看大图 / 调整题图失败，请重试', icon: 'none' })
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // #150 暂停区：「双图自动识别」链路（handleLink 及下方改框/选择粘贴相关 handler）。
  // 用户决策（2026-10）：自动错题检测的查准率不达标（四页作业实测大量误报/漏报/
  // 位置错），自动提取推迟到项目后期实现；人工辅助流程（OCR 文本栏 + 粘贴栏）
  // 已替代为主入口。以下代码保留、无 UI 调用，待检测效果达标后在 split 模式恢复。
  // ════════════════════════════════════════════════════════════════════════

  const handleLink = async () => {
    if (!questionImage || !answerImage) {
      Taro.showToast({ title: '题目图和答案图都需上传', icon: 'none' })
      return
    }
    const subs = await ensureSubjects()
    const sid = defaultSubject || subs[1]?.id || subs[0]?.id
    setLoading(true)
    setDrafts([])
    setUnmatched([])
    try {
      const res = await recognizeSeparate(questionImage, answerImage)
      // P2：item ↔ 系统块按框配对（同一次响应的两块列表，框一致即同一块）
      const blockIdOf = (r: RecognizeResult): number => {
        if (!r.box) return -1
        const hit = (res.blocks || []).find(
          (b) => b.box.x0 === r.box!.x0 && b.box.y0 === r.box!.y0 && b.box.x1 === r.box!.x1 && b.box.y1 === r.box!.y1,
        )
        return hit?.id ?? -1
      }
      setDrafts(
        res.matched.map((r) => ({
          ...r,
          subject_id: sid,
          question_image_keys: r.question_image_keys,
          // 切块流程：每题自带 answer_image_keys（按题号关联后的答案图）；缺省回退整份答案图
          answer_image_keys: r.answer_image_keys && r.answer_image_keys.length ? r.answer_image_keys : res.answer_image_keys,
          block_id: blockIdOf(r),
          system_box: r.box,
        })),
      )
      setUnmatched(res.unmatched_questions)
      setPageSize(res.page)
      setQuestionUrl(res.question_url)
      setSysBlocks(res.blocks)
      setPageText(res.page_text || [])
      setShowEditor(true)
      Taro.showToast({ title: `已关联 ${res.matched.length} 题`, icon: 'none' })
    } catch (e) {
      console.error('关联失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '关联失败，请重试', icon: 'none' })
    } finally {
      setLoading(false)
    }
  }
  // 保留 handler 供后续恢复（当前无 UI 调用，占位以通过 noUnusedLocals 检查）
  void handleLink

  // 从资料库选择后：仅「导入」（文档已在云端，直接拿 URL）；
  // 识别由用户点「识别题目」触发（思傅 2026-10-21：导入/识别拆两步）
  const handleSelectDoc = (d: LibraryDoc) => {
    setDocFile('')
    setDocName(d.name)
    setDocUrl(d.url || '')
    setRecognizedLibraryId(d.id || '')
    setDrafts([])
    setSeqInput('')
    setUnmatched([])
    if (!d.url) {
      Taro.showToast({ title: '该文档暂无可用文件链接', icon: 'none' })
    }
  }

  // 最近题目里的图片 → 按 URL 整卷识别（供未来从收件箱直接识别复用）
  // 目前入口：资料库选文档；图片识别走拍照/相册

  const pickDoc = async (cb: (path: string, name: string) => void) => {
    // GK-23-24：监护人同意（业务）→ 平台授权（基础库），两道闸门都要过
    if (!(await guardPolicy('选择文档'))) return
    if (!(await guardPrivacy('选择文档'))) return
    try {
      const res = await Taro.chooseMessageFile({
        count: 1,
        type: 'file',
        extension: ['pdf', 'doc', 'docx', 'txt'],
      })
      const f = res.tempFiles[0]
      cb(f.path, f.name || '')
    } catch (e) {
      reportChooseFail(e, '选择文档', '请在微信小程序中从聊天/文件中选择文档')
    }
  }

  /** 选择本地文档：记路径与展示名；换文件即作废上次导入与识别结果 */
  const chooseDocFile = () => {
    pickDoc((path, name) => {
      setDocFile(path)
      setDocName(name || path)
      setDocUrl('')
      setDocError('')
      setRecognizedLibraryId('')
      setDrafts([])
      setSeqInput('')
      setUnmatched([])
    })
  }

  /**
   * 「导入」（思傅 2026-10-21：与「识别」拆为两步）：
   * 仅上传文档拿云端 URL，不识别、不入库——文档先落定，用户准备好了再点「识别题目」。
   */
  const handleImportDoc = async () => {
    if (!docFile) {
      Taro.showToast({ title: '请先选择文档文件', icon: 'none' })
      return
    }
    if (docImporting) return
    setDocImporting(true)
    setDocError('')
    try {
      const up = await uploadFile(docFile)
      setDocUrl(up.url)
      Taro.showToast({ title: '已导入，可点「识别题目」', icon: 'success' })
    } catch (e) {
      console.error('文档导入失败', e)
      // D-276：失败态不只一闪而过的 toast，留在卡片里并挂「支持哪些文件、怎么导入」帮助链接
      setDocError('这份文件没有导入成功：确认是 PDF / Word(.docx) / TXT，文件能正常打开后再试。')
      Taro.showToast({ title: e instanceof Error ? e.message : '导入失败，请重试', icon: 'none' })
    } finally {
      setDocImporting(false)
    }
  }

  /**
   * 「识别题目」：对已导入文档跑 OCR/题目提取（原「导入并识别」的后半段）。
   * 结果只进 drafts 供修改，**不自动入库**——底部操作条由用户自选是否存入收件箱。
   */
  const handleRecognizeDoc = async () => {
    if (!docUrl) {
      Taro.showToast({ title: '请先点「导入」上传文档', icon: 'none' })
      return
    }
    const subs = await ensureSubjects()
    const sid = defaultSubject || subs[1]?.id || subs[0]?.id
    if (!sid) {
      Taro.showToast({ title: '学科列表未就绪，请确认后端已启动后重试', icon: 'none' })
      return
    }
    setLoading(true)
    setDocError('')
    setDrafts([])
    setSeqInput('')
    setUnmatched([])
    // 多页文档现在走异步任务（GK-23-21），分钟级必须有等待反馈，否则用户以为卡死
    Taro.showLoading({ title: '正在识别文档…', mask: true })
    let docShownAt = 0
    try {
      // D-079：文档链路同样先烘热侧车（页图 OCR 依赖它）
      await warmupQuiet()
      const result = await recognizeDocumentByUrl(docUrl, sid, {
        shouldAbort: () => unmountedRef.current,
        onProgress: ({ waitedMs }) => {
          const sec = Math.round(waitedMs / 1000)
          if (sec >= docShownAt + 10) {
            docShownAt = sec
            Taro.showLoading({ title: `识别文档中…已等待 ${sec}s`, mask: true })
          }
        },
      })
      setDrafts(result.map((r) => ({ ...r, subject_id: sid })))
      if (result.length) revealRecognitionResult('#recognition-results')
      else setDocError('没有从这份文档里识别出题目：确认文件不是空文档，或换一份更清晰的扫描件再试。')
      // D-086：先关 loading 再提示，否则 toast 顶掉 loading 实例，
      // 紧接着的 hideLoading 会报 `toast can't be found`，提示也会被抢关。
      hideLoadingSafe()
      Taro.showToast({ title: `识别到 ${result.length} 道题`, icon: 'none' })
    } catch (e) {
      if (isJobAborted(e) || unmountedRef.current) return
      console.error('文档识别失败', e)
      hideLoadingSafe()
      setDocError('这份文档没有识别成功：可重选文件再导入，或换一份清晰些的 PDF / Word。')
      Taro.showToast({
        title: OCR_FAIL_TOAST,
        icon: 'none',
      })
    } finally {
      hideLoadingSafe()
      setLoading(false)
    }
  }

  const updateDraft = (idx: number, patch: Partial<Draft>) => {
    setDrafts((prev) => prev.map((d, i) => (i === idx ? { ...d, ...patch } : d)))
  }

  const removeDraft = (idx: number) => {
    setDrafts((prev) => {
      const next = prev.filter((_, i) => i !== idx)
      // #109：parent_index 是「同批次数组下标」——删除后下标错位，必须重映射：
      //   指向被删父题的子题升为顶层（题干已随 stem 携带，数据自洽）；下标大于被删项的递减
      return next.map((d) => {
        if (d.parent_index == null) return d
        if (d.parent_index === idx) return { ...d, parent_index: null, level: 1 }
        return d.parent_index > idx ? { ...d, parent_index: d.parent_index - 1 } : d
      })
    })
  }

  // ---- #109：按序号部分识别（只勾选要入库的题；导出 Word 仍全量） ----

  /** 勾选态读取：undefined 视为选中（识别结果默认全选） */
  const isDraftSelected = (d: Draft) => d.selected !== false

  /** 序号串 → 1-based 序号集合。支持 "3,5,8-12"（容忍全角逗号/空格/重复）；非法或越界返回 null */
  function parseSeqInput(raw: string, total: number): Set<number> | null {
    const s = raw.replace(/，/g, ',').replace(/\s+/g, '')
    if (!s) return null
    const out = new Set<number>()
    for (const part of s.split(',')) {
      const m = /^(\d+)(?:-(\d+))?$/.exec(part)
      if (!m) return null
      const a = Number(m[1])
      const b = m[2] ? Number(m[2]) : a
      if (a < 1 || b > total || a > b) return null
      for (let i = a; i <= b; i++) out.add(i)
    }
    return out
  }

  /** 勾选/取消某题；父题（level=1）联动全部子题（parent_index 指向它），避免子题成「无本之木」 */
  const toggleDraftSelected = (idx: number) => {
    setDrafts((prev) => {
      const next = prev.map((d, i) => (i === idx ? { ...d, selected: !isDraftSelected(d) } : d))
      const want = next[idx].selected === true
      if (next[idx].level === 1) {
        for (let i = 0; i < next.length; i++) {
          if (i !== idx && next[i].parent_index === idx) next[i] = { ...next[i], selected: want }
        }
      }
      return next
    })
  }

  /** 应用序号输入：只改勾选态，不碰题目内容 */
  const applySeqSelection = () => {
    const picked = parseSeqInput(seqInput, drafts.length)
    if (!picked) {
      Taro.showToast({ title: '序号格式有误或超出范围（如 3,5,8-12）', icon: 'none' })
      return
    }
    // 思傅 2026-10-26 修「存入的内容不是输入的错题序号」：
    // 输入的题号优先按**文档印刷题号**（question_label 里的数字，如 "预习案·Ⅱ 18" → 18）
    // 匹配——列表显示序号 ≠ 印刷题号（识别可能漏题/并题导致错位）。
    // 仅当输入的每个数字都能在题号里找到时才按题号选；否则回落到列表显示序号（旧行为）。
    const byLabel = new Map<number, number[]>()
    drafts.forEach((d, i) => {
      const nums = (d.question_label || '').match(/\d+/g)
      if (nums) nums.forEach((n) => {
        const k = Number(n)
        const list = byLabel.get(k) || []
        list.push(i)
        byLabel.set(k, list)
      })
    })
    let idxSet: Set<number> | null = null
    if (byLabel.size > 0) {
      const allHit = [...picked].every((n) => byLabel.has(n))
      if (allHit) {
        idxSet = new Set([...picked].flatMap((n) => byLabel.get(n) || []))
      }
    }
    if (!idxSet) {
      // 位置匹配：picked 是 1-based 显示序号，统一折算成 0-based
      idxSet = new Set([...picked].map((n) => n - 1))
    }
    // 🔴 两条分支的基准必须一致（2026-10-29 分模块测试发现并修复，缺陷 P1-F）：
    // byLabel 存的是 0-based 下标，而下面原写 `idxSet.has(i + 1)`（1-based）⇒
    // 按印刷题号勾选时整体错位一位，存入收件箱的题不是用户点的那道。
    setDrafts((prev) => prev.map((d, i) => ({ ...d, selected: idxSet!.has(i) })))
    Taro.showToast({ title: `已选 ${idxSet.size} 题`, icon: 'success' })
  }

  const selectAllDrafts = () => setDrafts((prev) => prev.map((d) => ({ ...d, selected: true })))
  const clearDraftSelection = () => setDrafts((prev) => prev.map((d) => ({ ...d, selected: false })))
  const invertDraftSelection = () =>
    setDrafts((prev) => prev.map((d) => ({ ...d, selected: !isDraftSelected(d) }))
    )

  /**
   * 思傅 2026-10-26：把勾选的多题合并为 1 题（仅相同学科）——
   * 题干/答案/解析按顺序拼接，题面图与答案图并入并集；合并后作为一道题存入收件箱。
   * 场景：文档把一道大题切成了多题，或用户想把一组小题归到一道题里复习。
   */
  const mergeSelectedDrafts = () => {
    const idxs = drafts.map((d, i) => (isDraftSelected(d) ? i : -1)).filter((i) => i >= 0)
    if (idxs.length < 2) {
      Taro.showToast({ title: '请先勾选至少两道题', icon: 'none' })
      return
    }
    if (new Set(idxs.map((i) => drafts[i].subject_id)).size > 1) {
      Taro.showToast({ title: '仅支持合并相同学科的题目', icon: 'none' })
      return
    }
    Taro.showModal({
      title: `合并 ${idxs.length} 题为 1 题？`,
      content: '题干/答案按顺序拼接，题面图与答案图全部并入，合并后不可撤销。',
      confirmText: '合并',
      success: (m) => {
        if (!m.confirm) return
        const parts = idxs.map((i) => drafts[i])
        const first = idxs[0]
        const join = (arr: string[]) => arr.map((p) => (p || '').trim()).filter(Boolean).join('\n\n')
        const merged: Draft = {
          ...parts[0],
          question_content: join(parts.map((d) => d.question_content)),
          answer_content: join(parts.map((d) => d.answer_content)),
          solution: join(parts.map((d) => d.solution)),
          wrong_answer: join(parts.map((d) => d.wrong_answer)),
          has_answer: parts.some((d) => d.has_answer || (d.answer_content || '').trim()),
          // D-278：整卷识别每题都挂同一张来源照片 ⇒ 合并同源题后 key 去重，别把同一张图存两遍
          question_image_keys: dedupeImageKeys(parts.flatMap((d) => d.question_image_keys || [])),
          answer_image_keys: dedupeImageKeys(parts.flatMap((d) => d.answer_image_keys || [])),
          // 合并题以首题的印刷题号作锚（内容已含多题，不再唯一指认某题号）
          question_label: parts[0].question_label,
          level: 1,
          parent_index: null,
          stem: '',
          selected: true,
        }
        setDrafts((prev) => {
          const next = prev.filter((_, i) => !idxs.includes(i))
          next.splice(Math.min(first, next.length), 0, merged)
          return next
        })
        setSeqInput('')
        Taro.showToast({ title: `已合并 ${parts.length} 题为 1 题`, icon: 'success' })
      },
    })
  }

  // ---- P2：叠加视图改框 ----

  /** 拖动/缩放过程：只同步框（视觉），不触发请求 */
  const handleBoxPreview = (id: number, box: PageBox) => {
    setDrafts((prev) => prev.map((d) => (d.block_id === id ? { ...d, box } : d)))
  }

  /**
   * 手势结束：按用户框重切重识（后端与 extract-wrong 同一链路）。
   *  - id 命中已有草稿 → 更新该题（system_box 回传 IoU）；
   *  - id 命中系统未收录块 / id=null 新框 → 识别后追加为新草稿。
   * 保存以用户框为准：草稿的 question_content/question_image_keys 均换成新框结果。
   */
  const handleBoxCommit = async (id: number | null, box: PageBox) => {
    if (!questionUrl || recropBusy) return
    const existing = id != null ? drafts.find((d) => d.block_id === id) : undefined
    const sysBox = existing?.system_box ?? (id != null ? sysBlocks.find((b) => b.id === id)?.box : undefined)
    const label = existing?.question_label ?? sysBlocks.find((b) => b.id === id)?.question_label
    setRecropBusy(true)
    try {
      // D-079：改框重切内部还要跑 OCR，先烘热侧车
      await warmupQuiet()
      const rc = await recropWrongBlock({
        image_url: questionUrl,
        box,
        system_box: sysBox,
        question_label: label,
        answer_content: existing?.answer_content || '',
        answer_image_keys: existing?.answer_image_keys || [],
      })
      if (existing) {
        setDrafts((prev) =>
          prev.map((d) =>
            d.block_id === id
              ? {
                  ...d,
                  question_content: rc.item.question_content,
                  question_image_keys: rc.item.question_image_keys,
                  // D-155：改框重识会重新定档/重新裁图，图文必须一起换，不能只换题干留旧图。
                  figure_mode: rc.item.figure_mode,
                  question_inline_figures: rc.item.question_inline_figures || [],
                  wrong_answer: rc.item.wrong_answer || d.wrong_answer,
                  solution: rc.item.solution || d.solution,
                  stem: rc.item.stem || d.stem,
                  answer_content: rc.item.answer_content || d.answer_content,
                  has_answer: !!rc.item.answer_content,
                  answer_image_keys: rc.item.answer_image_keys?.length ? rc.item.answer_image_keys : d.answer_image_keys,
                  box,
                }
              : d,
          ),
        )
        Taro.showToast({ title: '已按新框重新识别', icon: 'success' })
      } else {
        const subs = await ensureSubjects()
        const sid = defaultSubject || subs[1]?.id || subs[0]?.id
        setDrafts((prev) => [
          ...prev,
          {
            ...rc.item,
            subject_id: sid,
            question_image_keys: rc.item.question_image_keys,
            answer_image_keys: rc.item.answer_image_keys || [],
            block_id: id ?? --synthIdRef.current,
            system_box: sysBox,
          },
        ])
        Taro.showToast({ title: '已添加这道题', icon: 'success' })
      }
    } catch (e) {
      console.error('改框重识失败', e)
      Taro.showToast({ title: OCR_FAIL_TOAST, icon: 'none' })
    } finally {
      setRecropBusy(false)
    }
  }

  /** 长按删除：移除草稿（系统块仍在叠加视图显示为「未收录」，可再次长按添加） */
  const handleBoxDelete = (id: number) => {
    setDrafts((prev) => {
      const idx = prev.findIndex((d) => d.block_id === id)
      const next = prev.filter((d) => d.block_id !== id)
      if (idx < 0) return next
      // #109：与 removeDraft 同款 parent_index 重映射（删除使数组下标错位）
      return next.map((d) => {
        if (d.parent_index == null) return d
        if (d.parent_index === idx) return { ...d, parent_index: null, level: 1 }
        return d.parent_index > idx ? { ...d, parent_index: d.parent_index - 1 } : d
      })
    })
    Taro.showToast({ title: '已删除，可长按原框重新添加', icon: 'none' })
  }

  // ---- P3：全页 OCR 文本面板（选择粘贴 / 导出所选） ----

  /** 所选片段粘贴到某题题干/答案（追加在末尾，空行分隔） */
  const handleTextPaste = (draftIdx: number, field: 'question' | 'answer', text: string) => {
    const d = drafts[draftIdx]
    if (!d || !text.trim()) return
    const prev = field === 'question' ? d.question_content : d.answer_content
    const next = prev.trim() ? `${prev.trim()}\n${text.trim()}` : text.trim()
    if (field === 'question') {
      updateDraft(draftIdx, { question_content: next })
    } else {
      updateDraft(draftIdx, { answer_content: next, has_answer: true })
    }
    Taro.showToast({ title: `已粘贴到${field === 'question' ? '题干' : '答案'}`, icon: 'success' })
  }

  /** 仅导出所选片段：合成一条草稿走既有导出链路（不入库，只出 Word） */
  const handleExportSelected = async (text: string) => {
    if (!text.trim()) return
    setTextBusy(true)
    try {
      const synth: RecognizeResult = {
        question_content: text.trim(),
        wrong_answer: '',
        answer_content: '',
        solution: '',
        source: '',
        has_answer: false,
      }
      const res = await exportRecognizedDocx([synth], `OCR 片段导出 · ${new Date().toLocaleDateString('zh-CN')}`)
      Taro.showToast({ title: 'Word 已生成', icon: 'success' })
      if (res?.url) openStorageFile(res.url, false, res.file_key)
    } catch (e) {
      console.error('导出所选失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '导出失败，请重试', icon: 'none' })
    } finally {
      setTextBusy(false)
    }
  }

  // ---------- #150 人工辅助错题整理：页面 / OCR / 粘贴栏 ----------

  /** 选择（可多选）作业页图片：上传 → 追加页（不自动 OCR，等用户点「快速/精准」手动触发） */
  const addBoardPages = async () => {
    if (boardBusy) return
    const room = MAX_BOARD_PAGES - boardPages.length
    if (room <= 0) {
      // D-181：别只说「最多 9 页」——Word/PDF 来源上限是 60，用户会以为彻底加不了
      Taro.showToast({ title: `拍照/相册最多 ${MAX_BOARD_PAGES} 页，Word/PDF 可从资料库继续导入`, icon: 'none' })
      return
    }
    let files: { tempFilePath: string }[] = []
    // GK-23-24：监护人同意（业务）→ 平台授权（基础库），两道闸门都要过
    if (!(await guardPolicy('选择图片'))) return
    if (!(await guardPrivacy('选择图片'))) return
    try {
      const res = await Taro.chooseMedia({ count: room, mediaType: ['image'], sourceType: ['camera', 'album'] })
      files = res.tempFiles || []
    } catch (e) {
      reportChooseFail(e, '选择图片')
      return
    }
    if (!files.length) return
    setBoardBusy(true)
    // ⚠️ 必须有可见反馈（2026-10-29 分模块测试发现并修复，缺陷 P1-G）：
    // 多选（最多 9 张）是串行上传，每次 `uploadFile` 上限 60s ⇒ 最坏要等 9 分钟；
    // 原来只有 `boardBusy` 控制 opacity，界面看起来「点了没反应」，用户会反复点。
    if (files.length > 1) Taro.showLoading({ title: `上传 ${files.length} 张图片…`, mask: true })
    const added: BoardPage[] = []
    try {
      for (const f of files) {
        const up = await uploadImage(f.tempFilePath)
        added.push({ id: ++boardIdRef.current, url: up.url, w: 0, h: 0, segments: [], ocr: 'idle' })
      }
    } catch (e) {
      console.error('页面图上传失败', e)
      hideLoadingSafe()
      Taro.showToast({ title: '图片上传失败，请重试', icon: 'none' })
      setBoardBusy(false)
      return
    } finally {
      if (files.length > 1) hideLoadingSafe()
    }
    const firstNew = boardPages.length
    setBoardPages((prev) => [...prev, ...added])
    setActivePage(firstNew)
    // #150 双模式：默认不自动识别——由用户按需点「快速」（RapidOCR 1~3s/页）
    // 或「精准」（PaddleOCR 全链路 15~20s/页），避免选图后长时间无反馈的自动等待。
    setBoardBusy(false)
  }

  /**
   * D-288 / P-129：把一张本地图（裁剪与调整里的当前成品）上传并作为「题答分传」的来源页。
   * 供编辑器内切换功能 / 顶部切到题答分传时沿用当前图（⛔ 让用户重新拍照/重选）。
   * 与 addBoardPages 的区别：不弹选图，图片已定；上传成功后提示语由调用方给。
   */
  const addBoardPageFromPath = async (path: string, toastText?: string) => {
    const room = MAX_BOARD_PAGES - boardPages.length
    if (room <= 0) {
      // D-181：别只说「最多 9 页」——Word/PDF 来源上限是 60，用户会以为彻底加不了
      Taro.showToast({ title: `拍照/相册最多 ${MAX_BOARD_PAGES} 页，Word/PDF 可从资料库继续导入`, icon: 'none' })
      return
    }
    setBoardBusy(true)
    Taro.showLoading({ title: '正在加入来源页…', mask: true })
    try {
      const up = await uploadImage(path)
      const added: BoardPage = { id: ++boardIdRef.current, url: up.url, w: 0, h: 0, segments: [], ocr: 'idle' }
      const firstNew = boardPages.length
      setBoardPages((prev) => [...prev, added])
      setActivePage(firstNew)
      // D-086：先关 loading 再 toast（否则 toast 顶掉 loading，finally 里的 hideLoading 会报错）
      hideLoadingSafe()
      if (toastText) Taro.showToast({ title: toastText, icon: 'none' })
    } catch (e) {
      console.error('页面图上传失败', e)
      hideLoadingSafe()
      Taro.showToast({ title: '图片上传失败，请重试', icon: 'none' })
    } finally {
      hideLoadingSafe()
      setBoardBusy(false)
    }
  }

  /**
   * D-288 / P-129：在「裁剪与调整」里直接切换功能（快速录入 / 自动分题 / 题答分传）。
   * 把当前预览成品原样移交给目标功能并立即进入该功能流程（自动分题直接开始分题、
   * 题答分传上传为来源页、快速录入回到拍照存题卡片），⛔ 退出重选功能/重新拍照。
   * 语义是「带走」：来源模式的图与未保存的识别结果清掉，同一张图只留在目标功能里。
   */
  const handleFlowModeChange = async (next: FlowMode, path: string) => {
    const cur = editor?.slot
    if ((cur !== 'paper' && cur !== 'auto') || !path) return
    const plan = planEditorFlowSwitch(cur as EditorFlowSlot, next)
    if (!plan) return
    setEditor(null)
    if (plan.clearPaper) {
      setPaperImage('')
      setPaperOcrFailed(false)
    }
    if (plan.clearAuto) {
      setAutoPages([])
      setAutoActivePage(0)
      setAutoGroupIdx(null)
      setAutoEditImg(null)
      autoCropCacheRef.current.clear()
    }
    setDrafts([])
    setSeqInput('')
    setUnmatched([])
    setMode(next)
    if (next === 'paper') {
      setPaperImage(path)
      Taro.showToast({ title: '已切到快速录入，沿用当前图片', icon: 'none' })
      return
    }
    if (next === 'auto') {
      setAutoPages([{ src: path, sourceKey: '', sourceUrl: '' }])
      setAutoActivePage(0)
      void runAutoSplit(path)
      return
    }
    await addBoardPageFromPath(path, '已切到题答分传，沿用当前图片')
  }

  /**
   * D-288 / P-129：顶部分段 Tab 切功能时也把当前这张整图借给还没图的目标功能
   * （判定在 `planModeTabCarry`）：快速录入 → 自动分题（直接开始分题）、
   * 快速录入/自动分题 → 题答分传（上传为来源页）、自动分题 → 快速录入（沿用当前页图）。
   * 目标功能已有内容不动（⛔ 覆盖已有工作）；来源功能的图保留（切 Tab 是浏览意图，不丢内容）。
   */
  const handleModeTabChange = (v: Mode) => {
    if (v === mode) return
    const carry = planModeTabCarry({
      mode,
      next: v,
      paperImage,
      autoPages: autoPages.length,
      boardPages: boardPages.length,
      autoImage,
    })
    setMode(v)
    if (!carry) return
    if (carry.kind === 'auto-from-paper') {
      setAutoGroupIdx(null)
      setAutoEditImg(null)
      autoCropCacheRef.current.clear()
      setAutoPages([{ src: paperImage, sourceKey: '', sourceUrl: '' }])
      setAutoActivePage(0)
      void runAutoSplit(paperImage)
      return
    }
    if (carry.kind === 'paper-from-auto') {
      setPaperImage(autoImage)
      return
    }
    const src = carry.source === 'paper' ? paperImage : autoImage
    void addBoardPageFromPath(src, '已切到题答分传，沿用当前图片')
  }

  /**
   * P-031：导入 PDF → 逐页图（含文字层页面）加入来源页。
   * 加入后仍要用户先点「识别」，才有段落框可供按题号定位——不自动跑，避免选完文件长时间无反馈。
   */
  const addBoardPagesFromPdf = async () => {
    if (boardBusy) return
    const room = MAX_BOARD_PAGES - boardPages.length
    if (room <= 0) {
      // D-181：别只说「最多 9 页」——Word/PDF 来源上限是 60，用户会以为彻底加不了
      Taro.showToast({ title: `拍照/相册最多 ${MAX_BOARD_PAGES} 页，Word/PDF 可从资料库继续导入`, icon: 'none' })
      return
    }
    let picked = ''
    let pickedName = ''
    await pickDoc((p, name) => { picked = p; pickedName = name })
    if (!picked) return
    if (!/\.pdf$/i.test(pickedName || picked)) {
      Taro.showToast({ title: '按题号裁剪只支持 PDF；Word/TXT 没有页图', icon: 'none' })
      return
    }
    const up = await uploadFile(picked)
    await appendDocPageImages(up.url || '', room)
  }

  /** 已有云端 URL 的 PDF → 页图，本地 PDF 与资料库 PDF 共用同一条渲染链 */
  const appendDocPageImages = async (fileUrl: string, room: number) => {
    if (!fileUrl) {
      Taro.showToast({ title: '该文档暂无可用文件链接', icon: 'none' })
      return
    }
    setBoardBusy(true)
    Taro.showLoading({ title: '正在生成页图…', mask: true })
    try {
      const r = await fetchDocPages(fileUrl, room)
      if (!r.pages.length) throw new Error('没有渲染出页图')
      const added: BoardPage[] = r.pages.map((p) => ({
        id: ++boardIdRef.current,
        url: p.url,
        w: p.width,
        h: p.height,
        segments: [],
        ocr: 'idle' as const,
      }))
      const firstNew = boardPages.length
      setBoardPages((prev) => [...prev, ...added])
      setActivePage(firstNew)
      // D-086：先关 loading 再 toast（否则 toast 顶掉 loading，finally 里的
      // hideLoading 会报 `hideLoading:fail:toast can't be found` 并把提示抢关）
      hideLoadingSafe()
      Taro.showToast({ title: `已加入 ${added.length} 页，请先识别再按题号定位`, icon: 'none' })
    } catch (e) {
      console.error('PDF 页图生成失败', e)
      hideLoadingSafe()
      Taro.showToast({ title: e instanceof Error ? e.message : '生成页图失败，请改用图片', icon: 'none' })
    } finally {
      hideLoadingSafe()
      setBoardBusy(false)
    }
  }

  /**
   * 思傅 2026-11-17：题答分传支持从资料库选文件。
   * PDF → 走同一条 `/api/ocr/doc-pages` 出页图；图片 → 资料库已有云端 URL，
   * 直接作为来源页（不再二次上传）；
   * P-067（2026-11-28）：Word(.docx) → 服务端抽出内嵌图片作为来源页——像
   * 「数学改错题集」这种整篇截图 Word 终于能逐图裁剪；TXT 确无页图，明确拒绝。
   */
  const addBoardPagesFromLibraryDoc = async (d: LibraryDoc, offset = 0) => {
    if (boardBusy) return
    const wordDoc = /\.docx?$/i.test(d.name || '') || /wordprocessingml|docx/i.test(d.mime_type || '')
    const cap = wordDoc ? MAX_WORD_BOARD_PAGES : MAX_BOARD_PAGES
    const room = cap - boardPages.length
    if (room <= 0) {
      Taro.showToast({ title: `最多添加 ${cap} 页`, icon: 'none' })
      return
    }
    // 换了别的来源，旧的 Word 续加游标不再对应当前来源页，直接清掉。
    if (!wordDoc) setWordBatch(null)
    if (!d.url) {
      Taro.showToast({ title: '该文档暂无可用文件链接', icon: 'none' })
      return
    }
    const isPdf = /\.pdf$/i.test(d.name || '') || /\/pdf$/i.test(d.mime_type || '')
    if (isPdf) {
      await appendDocPageImages(d.url, room)
      return
    }
    const isImage = /^image\//i.test(d.mime_type || '') || /\.(png|jpe?g|webp|bmp)$/i.test(d.name || '')
    if (isImage) {
      const added: BoardPage[] = [{
        id: ++boardIdRef.current,
        url: d.url,
        w: d.width || 0,
        h: d.height || 0,
        segments: [],
        ocr: 'idle' as const,
      }]
      setBoardPages((prev) => [...prev, ...added])
      setActivePage(boardPages.length)
      Taro.showToast({ title: '已从资料库加入 1 页，请先识别再按题号定位', icon: 'none' })
      return
    }
    const isWord = /\.docx?$/i.test(d.name || '') || /wordprocessingml|docx/i.test(d.mime_type || '')
    if (isWord) {
      if (!d.id) {
        Taro.showToast({ title: '该文档缺少资料 id，无法提取图片', icon: 'none' })
        return
      }
      setBoardBusy(true)
      Taro.showLoading({ title: offset ? '正在提取后续图片…' : '正在提取 Word 图片…', mask: true })
      try {
        // P-068：每批固定 9 张；offset 由上次返回的 total/next 驱动，绝不重复塞前面的图。
        const batch = Math.min(WORD_BATCH_SIZE, room)
        const r = await fetchDocxImagePages(d.id, batch, offset)
        const added: BoardPage[] = r.pages.map((p) => ({
          id: ++boardIdRef.current,
          url: p.url,
          w: p.width,
          h: p.height,
          segments: [],
          ocr: 'idle' as const,
        }))
        if (!added.length) throw new Error(offset ? '没有更多图片了' : '这份 Word 里没有可裁剪的图片')
        setBoardPages((prev) => [...prev, ...added])
        setActivePage(boardPages.length)
        const next = offset + added.length
        const wordCap = Math.min(r.total, MAX_WORD_BOARD_PAGES)
        /**
         * D-182：加到最后一批时**不要**把游标置 null。
         * 置 null 会让「＋」退回拍照入口，撞上 MAX_BOARD_PAGES=9 就报
         * 「拍照/相册最多 9 页」——可实际原因是这份 Word 已经取完了，提示内容完全不对。
         * 保留 next === total 的游标，handleAddSource 才能区分「还有后续」与「已加完」。
         * （wordBatch 只被 handleAddSource 读取，换非 Word 来源时仍会清空，不影响其它逻辑。）
         */
        setWordBatch({ doc: d, total: wordCap, next })
        hideLoadingSafe()
        Taro.showToast({
          title: next < wordCap
            ? `已加入第 ${offset + 1}-${next} 张（共 ${r.total} 张），点「＋」继续加`
            : `已加入 ${added.length} 张图片，请先识别再按题号定位`,
          icon: 'none',
          duration: 2500,
        })
      } catch (e) {
        console.error('Word 图片提取失败', e)
        hideLoadingSafe()
        Taro.showToast({ title: e instanceof Error ? e.message : 'Word 图片提取失败', icon: 'none' })
      } finally {
        hideLoadingSafe()
        setBoardBusy(false)
      }
      return
    }
    Taro.showToast({ title: 'TXT 没有页图，请先转成 PDF 再从资料库选择', icon: 'none' })
  }

  /**
   * 来源页切换条最右边的「＋」统一入口（思傅 2026-11-29）。
   * 旧行为：Word 已导入 9 张后点「＋」只提示「最多添加 9 页」，但下方另有「续加 Word 图」
   * 能继续加到 60——两个键做同一件事、且「＋」给出错误暗示。现在「＋」直接承接续加：
   * 有 Word 后续图就续加，没有才走原来的拍照/选图（满 9 页仍照常提示）。
   */
  const handleAddSource = () => {
    // Word 来源：只要还有后续图就续加——上限是 60 张，不受「拍照 9 页」的限制。
    // （旧包这里直接进 addBoardPages，撞 MAX_BOARD_PAGES=9 就提示「最多添加 9 页」，
    //  思傅反馈的正是这个误导。）
    if (wordBatch && wordBatch.next < wordBatch.total) {
      if (boardPages.length >= MAX_WORD_BOARD_PAGES) {
        Taro.showToast({ title: `这份 Word 最多加入 ${MAX_WORD_BOARD_PAGES} 页`, icon: 'none' })
        return
      }
      void addBoardPagesFromLibraryDoc(wordBatch.doc, wordBatch.next)
      return
    }
    // Word 图片已全部加完：满页时要说清真实原因（这份 Word 取完了），别再报「最多 9 页」。
    // 但还有空位时不要拦——用户可能就是想改用相机再补一页。
    if (wordBatch && wordBatch.next >= wordBatch.total && boardPages.length >= MAX_BOARD_PAGES) {
      /**
       * 文案不再写「9 页」：这一支在 Word 加到 10/32 页时也会命中（拍照上限 9、Word 上限 60），
       * 写死 9 会再次变成错误信息。真实原因是「这份文档已经取完」，说清它即可。
       */
      Taro.showToast({
        title: `这份 Word 的图已全部加入（共 ${wordBatch.total} 张），无法再添加`,
        icon: 'none',
        duration: 2600,
      })
      return
    }
    void addBoardPages()
  }

  /**
   * 单页全页 OCR（用户点「整页识别」，或按题号定位时自动触发）；失败置 error 态并记录原因，不抛。
   * 返回值给调用方直接用：setState 是异步的，定位需要"刚识别出的段落"而不是上一帧的 boardPages。
   */
  const runPageOcr = async (
    p: BoardPage,
    ocrMode: 'fast' | 'precise',
  ): Promise<{ segments: PageTextSegment[]; w: number; h: number; figures: PageFigure[] } | null> => {
    setBoardPages((prev) => prev.map((x) => (x.id === p.id ? { ...x, ocr: 'busy', err: undefined, lastMode: ocrMode } : x)))
    // ⚠️ 精准模式实测 ~67s（R-上线-01），必须给等待反馈：
    //    页面上的转圈太小，用户不知道是「在跑」还是「卡死了」，只会反复点。
    const precise = ocrMode === 'precise'
    if (precise) Taro.showLoading({ title: '精准识别中，约需 1 分钟', mask: true })
    let shownAt = 0
    try {
      // D-079：先把侧车烘热再发识别请求（冷启动 15s 不该算进 60s 预算）
      await warmupQuiet()
      const r = await ocrPage(p.url, ocrMode, {
        onProgress: ({ waitedMs }) => {
          const sec = Math.round(waitedMs / 1000)
          if (sec >= shownAt + 10) {
            shownAt = sec
            Taro.showLoading({ title: `精准识别中…已等待 ${sec}s`, mask: true })
          }
        },
        shouldAbort: () => unmountedRef.current,
      })
      setBoardPages((prev) =>
        prev.map((x) =>
          x.id === p.id
            ? {
                ...x,
                url: r.image_url || x.url,
                w: r.page.w,
                h: r.page.h,
                segments: r.page_text,
                // P-031 r4：精准模式才有图形块（快速模式恒空 ⇒ 定位行为与旧版完全一致）
                figures: r.page_figures || [],
                figTried: (r.page_figures || []).length > 0,
                ocr: 'done' as const,
                err: undefined,
                lastMode: ocrMode,
                suspect: r.orient_suspect,
              }
            : x,
        ),
      )
      // D-136：识别成功就把整页文字展开并滚到结果，别让用户只看到一闪而过的 toast
      // 再自己猜「到底成没成功」；题号定位内部的自动 OCR 除外（用户还在题号流程里）
      if (r.page_text.length && !suppressOcrRevealRef.current) {
        setPageOcrExpanded(true)
        revealRecognitionResult('#page-ocr-result')
      }
      // D-086：precise 有 mask loading，先关再提示（否则提示被抢关且报 toast can't be found）
      if (precise) hideLoadingSafe()
      if (r.orient_suspect) {
        Taro.showToast({ title: '本页可能侧躺，识别结果仅供参考', icon: 'none' })
      } else if (!r.page_text.length) {
        Taro.showToast({ title: '本页未识别到文字，可手动输入', icon: 'none' })
      } else {
        Taro.showToast({ title: `识别到 ${r.page_text.length} 段文字`, icon: 'success' })
      }
      // 🔴 D-235：本页摆正失败（已重试）⇒ 结果可能缺行。必须**弹窗**说清，
      //   不能只在控制台留痕——用户看到的就是「识别突然少了一大段」，
      //   而这条正是历史上最危险的静默降级（弯曲图上轻量几何完全无效）。
      if (r.notice?.title) {
        hideLoadingSafe()
        void Taro.showModal({
          title: r.notice.title,
          content: r.notice.message,
          showCancel: false,
          confirmText: '知道了',
        })
      }
      return { segments: r.page_text, w: r.page.w, h: r.page.h, figures: r.page_figures || [] }
    } catch (e) {
      // 用户已离开本页：不是失败，别把它写成 error 态（也没人看得见）
      if (isJobAborted(e) || unmountedRef.current) return null
      const msg = OCR_FAIL_HINT
      console.error('全页 OCR 失败', e)
      setBoardPages((prev) => prev.map((x) => (x.id === p.id ? { ...x, ocr: 'error' as const, err: msg, lastMode: ocrMode } : x)))
      return null
    } finally {
      if (precise) hideLoadingSafe()
    }
  }

  /** 重新识别某一页（OCR 失败重试，沿用上次模式） */
  const retryPageOcr = async (idx: number) => {
    const p = boardPages[idx]
    if (!p || boardBusy) return
    setBoardBusy(true)
    await runPageOcr(p, p.lastMode ?? 'precise')
    setBoardBusy(false)
  }

  const switchPage = (i: number) => {
    if (boardBusy) return
    if (i !== activePage) setActivePage(i)
    // 点当前页也重新居中：用户可能刚手动滑走，想把它拉回视野中间
    centerPageThumb(i)
  }

  const addEntry = () => {
    if (board.length >= MAX_BOARD_ENTRIES) {
      Taro.showToast({ title: `最多 ${MAX_BOARD_ENTRIES} 题`, icon: 'none' })
      return
    }
    setBoard((prev) => [...prev, { id: ++boardIdRef.current, text: '', images: [], segments: [], ocr: 'idle' }])
  }

  const removeEntry = (idx: number) => {
    /**
     * 思傅 2026-11-17：删除后列表跳到顶部，应该停在「被删那题的上一个」位置。
     * 受控 ScrollView 在 children 变化时会把 scrollTop 打回 0，所以先量被删
     * 卡片高度，删完显式把滚动位置回退这一段（相当于上一题顶到被删题原位）。
     */
    if (idx < 0 || idx >= board.length) return
    Taro.createSelectorQuery().select(`#board-entry-${idx}`).boundingClientRect().exec((res) => {
      const rect = res?.[0] as { height?: number } | null
      const shift = (rect?.height || 0) + 12 // 卡片 mb-3
      const keepAt = Math.max(0, kb.scrollTop - shift)
      setBoard((prev) => prev.filter((_, i) => i !== idx))
      // 等新列表渲染完再写 scrollTop，否则会被下一次受控更新覆盖
      setTimeout(() => kb.scrollTo(keepAt), 30)
    })
  }

  const moveEntry = (idx: number, dir: -1 | 1) => {
    setBoard((prev) => {
      const j = idx + dir
      if (j < 0 || j >= prev.length) return prev
      const next = [...prev]
      const tmp = next[idx]
      next[idx] = next[j]
      next[j] = tmp
      return next
    })
  }

  const setEntryText = (idx: number, text: string) => {
    setBoard((prev) => prev.map((e, i) => (i === idx ? { ...e, text } : e)))
  }

  /** 把文本追加进指定题题干（「存入题目」与「加入题干」共用） */
  const appendTextToEntry = (idx: number, t: string) => {
    setBoard((prev) =>
      prev.map((e, i) => (i === idx ? { ...e, text: e.text.trim() ? `${e.text.trim()}\n${t}` : t } : e)),
    )
    Taro.showToast({ title: `已存入第 ${idx + 1} 题`, icon: 'success' })
  }

  /**
   * OCR 面板「存入题目」直通：弹题目选择器，把所选文本追加进指定题的题干。
   * 思傅 2026-10-20 决策：文字与裁剪图必须绑定同一题——复制粘贴靠用户心记
   * 「哪段文字属于哪题」极易错配，保存后同题图文"分家"成两道题；此按钮把
   * 「选文字 → 定题目」变成一步显式操作。
   * ⚠️ 防分家三重加固（思傅 2026-10-21 复测仍分家后）：
   *    ① 选项带「·有图」标记——文字要存回已有裁剪图的那道题；
   *    ② 选「＋存入新题目」时若存在「有图无文字」的题，弹确认引导并入
   *       （这正是 10-21 复测的分家路径：整页选文字 → 新建文字题 →
   *        裁剪图在另一题 → 存成两道）；
   *    ③ 主流程（本题 OCR →「加入题干」）不经过此选择器，结构上不会分家。
   */
  const handlePasteToEntry = (text: string) => {
    const t = text.trim()
    if (!t) return
    const items = board.map((e, i) => {
      const prev = e.text.trim()
      const img = e.images.length ? '·有图' : ''
      return prev
        ? `第 ${i + 1} 题${img}：${prev.slice(0, 12)}${prev.length > 12 ? '…' : ''}`
        : `第 ${i + 1} 题${img}（空）`
    })
    const canAdd = board.length < MAX_BOARD_ENTRIES
    if (canAdd) items.push('＋ 存入新题目')
    const createNewEntry = () => {
      setBoard((prev) => [...prev, { id: ++boardIdRef.current, text: t, images: [], segments: [], ocr: 'idle' }])
      Taro.showToast({ title: `已存入新题（第 ${board.length + 1} 题）`, icon: 'success' })
    }
    Taro.showActionSheet({
      itemList: items,
      success: (res) => {
        const idx = res.tapIndex
        if (idx < board.length) {
          appendTextToEntry(idx, t)
          return
        }
        if (!canAdd) return
        // ② 分家守护：新建纯文字题前，若已有「有图无文字」的题，极可能是同题文字存丢了
        const imgOnly = board.findIndex((e) => e.images.length && !e.text.trim())
        if (imgOnly >= 0) {
          Taro.showModal({
            title: '可能存错题了',
            content: `第 ${imgOnly + 1} 题有裁剪图但还没有文字。要把这段文字并入第 ${imgOnly + 1} 题吗？选「仍然新建」会多出一道只有文字的题。`,
            confirmText: `并入第 ${imgOnly + 1} 题`,
            cancelText: '仍然新建',
            success: (m) => {
              if (m.confirm) appendTextToEntry(imgOnly, t)
              else createNewEntry()
            },
          })
        } else {
          createNewEntry()
        }
      },
    })
  }

  /**
   * ⭐ 新流程核心：对「已裁剪好的题目图」单独 OCR（快速 1~3s / 精准 15~20s）。
   *
   * 为什么先裁剪再识别（思傅 2026-10-20 定）：
   *  - 整页 OCR 得到的是流水账，用户要在几十段里凭记忆找「哪几段是这一题」；
   *  - 先裁出题目区域再识别，返回的段落天然属于本题，勾选即可，不必再认亲；
   *  - 小图识别本身也更准（版面简单、字更大）。
   *
   * rectify=false：裁剪图已在摆正页图上切出，再摆正只会二次透视（37×39 裂图教训）。
   */
  const runEntryOcr = async (entryIdx: number, ocrMode: 'fast' | 'precise', imageUrl?: string) => {
    const e = board[entryIdx]
    // imageUrl：裁剪刚完成时用它（此时 board 状态还没更新出这张图）
    const src = imageUrl || e?.images[0]?.url
    if (!e || !src) return
    // ⭐ 思傅 2026-10-21：切到**精准识别时先清空上次的段落**。
    //    换精准本就是因为快速识别效果不理想，若不清空：识别中旧内容还摊在那里、
    //    完成后新旧段落混在一起，用户分不清哪份是新的（快速重识别则保留，便于对比）。
    //    注意只清「识别框」的段落，不动用户已编辑的题干。
    setBoard((prev) =>
      prev.map((x, i) =>
        i === entryIdx
          ? { ...x, segments: ocrMode === 'precise' ? [] : x.segments, ocr: 'busy', err: undefined, lastMode: ocrMode }
          : x,
      ),
    )
    const precise = ocrMode === 'precise'
    if (precise) Taro.showLoading({ title: '精准识别中，约需 1 分钟', mask: true })
    let shownAt = 0
    try {
      // D-079：同上，先烘热侧车
      await warmupQuiet()
      const r = await ocrPage(src, ocrMode, {
        rectify: false,
        onProgress: ({ waitedMs }) => {
          const sec = Math.round(waitedMs / 1000)
          if (sec >= shownAt + 10) {
            shownAt = sec
            Taro.showLoading({ title: `精准识别中…已等待 ${sec}s`, mask: true })
          }
        },
        shouldAbort: () => unmountedRef.current,
      })
      setBoard((prev) =>
        prev.map((x, i) =>
          i === entryIdx
            ? { ...x, segments: r.page_text, ocr: 'done', err: undefined, lastMode: ocrMode }
            : x,
        ),
      )
      // D-136：本题识别成功必须当场展开文字面板并滚到结果——否则结果写进了一个
      // 收起的框，用户只看到 toast 和原来的空题干，跟详情页 D-124 的假丢失同型。
      if (r.page_text.length) {
        setExpandedOcrEntries((m) => ({ ...m, [entryIdx]: true }))
        revealRecognitionResult(`#ocr-entry-result-${entryIdx}`)
      }
      if (precise) hideLoadingSafe()
      if (!r.page_text.length) {
        Taro.showToast({ title: '本图未识别到文字，可手动输入', icon: 'none' })
      } else {
        Taro.showToast({ title: `识别到 ${r.page_text.length} 段`, icon: 'success' })
      }
    } catch (err) {
      if (isJobAborted(err) || unmountedRef.current) return
      const msg = OCR_FAIL_HINT
      console.error('题目图 OCR 失败', err)
      setBoard((prev) => prev.map((x, i) => (i === entryIdx ? { ...x, ocr: 'error', err: msg, lastMode: ocrMode } : x)))
      if (precise) hideLoadingSafe()
      Taro.showToast({ title: OCR_FAIL_TOAST, icon: 'none', duration: 2500 })
    } finally {
      if (precise) hideLoadingSafe()
    }
  }

  /** 把本题勾选的段落追加进本题题干（一步到位，不再靠剪贴板中转） */
  const appendSegmentsToEntry = (entryIdx: number, text: string) => {
    const t = text.trim()
    if (!t) return
    setBoard((prev) =>
      prev.map((e, i) => (i === entryIdx ? { ...e, text: e.text.trim() ? `${e.text.trim()}\n${t}` : t } : e)),
    )
    Taro.showToast({ title: `已加入第 ${entryIdx + 1} 题`, icon: 'success' })
  }

  const removeEntryImage = (idx: number, imgIdx: number) => {
    setBoard((prev) =>
      prev.map((e, i) => (i === idx ? { ...e, images: e.images.filter((_, j) => j !== imgIdx) } : e)),
    )
  }

  /**
   * 题目图「编辑」完成（思傅 2026-10-21：点开已裁剪的图支持裁剪/旋转/灰度/高清）：
   * 编辑器结果以 attach 上传（持久化、不建条目）→ 原位替换该题这张图。
   * ⚠️ 换图后旧 OCR 段落作废（图都换了，文字不再是这张图的）→ 清空等用户重新识别。
   */
  const handleEntryImgEdited = async (result: string | CropUploaded) => {
    const t = editImg
    setEditImg(null)
    if (!t || !result) return
    setBoardBusy(true)
    try {
      // P-073 / S1b：CropUploaded = 编辑器里后端刚产出的库内成品 ⇒ 直接复用 key，不再上传
      const up = typeof result === 'string'
        ? await uploadImage(result, { purpose: 'attach' })
        : { key: result.key, url: result.url }
      setBoard((prev) =>
        prev.map((e, i) =>
          i === t.entryIdx
            ? {
                ...e,
                images: e.images.map((im, j) => (j === t.imgIdx ? { url: up.url, key: up.key } : im)),
                segments: [],
                ocr: 'idle',
                err: undefined,
              }
            : e,
        ),
      )
      Taro.showToast({ title: '图片已替换，可重新「识别本题」', icon: 'success' })
    } catch (e) {
      console.error('题目图替换失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '替换失败，请重试', icon: 'none' })
    } finally {
      setBoardBusy(false)
    }
  }

  /**
   * 来源页「点开图片 → 编辑」完成（思傅 2026-10-21）：编辑器结果以 attach 上传（持久化、不建条目）
   * → 原位替换该来源页的图，后续「＋裁剪题目」以新图为基准。
   * ⚠️ 换图后本页旧 OCR 段落作废（文字不再是这张图的）→ 清空等用户重新识别。
   */
  const handlePageImgEdited = async (result: string | CropUploaded) => {
    const t = pageEditImg
    setPageEditImg(null)
    if (!t || !result) return
    setBoardBusy(true)
    try {
      // P-073 / S1b：同上，已入库成品复用 key；老路径本地文件才 attach 上传
      const up = typeof result === 'string'
        ? await uploadImage(result, { purpose: 'attach' })
        : { key: result.key, url: result.url }
      let w = 0
      let h = 0
      try {
        // key 路径用回传的展示 URL 量尺寸；本地路径直接量本地文件
        const info = await measureImageSize(typeof result === 'string' ? result : up.url)
        w = info.width
        h = info.height
      } catch {
        /* 拿不到尺寸就沿用旧值，不影响主流程 */
      }
      setBoardPages((prev) =>
        prev.map((p, i) =>
          i === t.pageIdx
            ? { ...p, url: up.url, w: w || p.w, h: h || p.h, segments: [], ocr: 'idle', err: undefined }
            : p,
        ),
      )
      Taro.showToast({ title: '来源页已更新', icon: 'success' })
    } catch (e) {
      console.error('来源页替换失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '替换失败，请重试', icon: 'none' })
    } finally {
      setBoardBusy(false)
    }
  }

  /**
   * 打开页内裁剪编辑器（D-082）。
   *  - entryIdx='new'：一次裁剪 = 一道新题（默认入口，跨页连裁不再互相覆盖）；
   *  - entryIdx=数字 + kind='extra'：把另一块补进同一题（跨栏/跨页的同一道题）；
   *  - entryIdx=数字 + kind='answer'：裁这道题的解答图。
   */
  const startCrop = (entryIdx: number | 'new', kind: 'stem' | 'answer' | 'extra' = 'stem') => {
    const page = boardPages[activePage]
    if (!page) {
      Taro.showToast({ title: '请先选择页面图片', icon: 'none' })
      return
    }
    if (entryIdx === 'new') {
      if (board.length >= MAX_BOARD_ENTRIES) {
        Taro.showToast({ title: `最多 ${MAX_BOARD_ENTRIES} 题`, icon: 'none' })
        return
      }
      setCropEditor({ src: page.url, entryIdx: -1, kind: 'stem' })
      return
    }
    const e = board[entryIdx]
    if (!e) return
    const list = kind === 'answer' ? (e.answerImages ?? []) : e.images
    if (list.length >= MAX_ENTRY_IMAGES) {
      Taro.showToast({ title: `每题最多 ${MAX_ENTRY_IMAGES} 张图`, icon: 'none' })
      return
    }
    setCropEditor({ src: page.url, entryIdx, kind })
  }

  /**
   * 裁剪确认：上传裁剪图 → 新建一题或追加到指定题的题干图 / 解答图。
   * ⚠️ 新题在**确认之后**才建（不是打开编辑器时就建）：中途退出不会留下空题。
   */
  /**
   * P-032：裁剪结果归一。老路径传本地 path（要 uploadImage），
   * 后端高分直裁传已入库的 CropUploaded（直接用，不二次上传）。
   */
  const resolveCropResult = async (
    input: string | CropUploaded,
  ): Promise<{ key: string; url: string; thumb_key?: string; thumb_url?: string }> => {
    if (typeof input !== 'string') return input
    const up = await uploadImage(input, { purpose: 'attach' })
    return { key: up.key, url: up.url, thumb_key: up.thumb_key, thumb_url: up.thumb_url }
  }

  const handleCropConfirm = async (path: string | CropUploaded) => {
    const task = cropEditor
    setCropEditor(null)
    if (!task || !path) return
    setBoardBusy(true)
    try {
      // ⭐⚠️ purpose='attach'（思傅 2026-10-21 复测修复，勿改回 'save'）：
      //    裁剪图是「挂到题目上」的附件，**不能**再单独建一条记录——
      //    purpose='save' 会让后端 upload.controller 在上传时就建一条 kind='image'
      //    的 timeline 记录（archive=true 分支），之后「存入收件箱」又建一条
      //    kind='question' ⇒ **首页出现两道题**（图一条、题一条），即分家的真正根因。
      //    'attach' 在后端属于「非 archive、非 temp」：走 ingest() 正式存储
      //    （引用计数 +1，永久保留，不会被 24h 孤儿 GC 回收），且不建任何条目，
      //    只返回 key/url，由本题保存时写进 content.question_images。
      //    对照：handleSaveImageDirect（整卷图直存）确需 'save'，那是要单独成条目的。
      const up = await resolveCropResult(path)
      const img = { url: up.url, key: up.key }
      if (task.entryIdx < 0) {
        // 一次裁剪任务 = 一道新题；空题在退出时不会建，只有确认成图才落进清单
        setBoard((prev) => [
          ...prev,
          { id: ++boardIdRef.current, text: '', images: [img], segments: [], ocr: 'idle' },
        ])
      } else {
        setBoard((prev) =>
          prev.map((e, i) => {
            if (i !== task.entryIdx) return e
            return task.kind === 'answer'
              ? { ...e, answerImages: [...(e.answerImages ?? []), img] }
              : { ...e, images: [...e.images, img] }
          }),
        )
      }
      // ⚠️ 思傅 2026-10-21：裁剪后**不再自动识别**——识别与否交给用户点「识别本题」决定。
      //    （旧行为裁完自动跑快速 OCR：不想要文字的题白等 1~3s，想精准识别的还要先清一遍）
      //    不识别也能直接存入收件箱（只存图），后端已放宽「无题干但有题面图」的校验。
      Taro.showToast({
        title: task.kind === 'answer'
          ? '已裁剪解答图，随本题一起存入'
          : '已作为新题加入，需要文字请点「识别本题」',
        icon: 'success',
      })
    } catch (e) {
      console.error('裁剪图上传失败', e)
      Taro.showToast({ title: '裁剪图上传失败，请重试', icon: 'none' })
    } finally {
      setBoardBusy(false)
    }
  }

  /** 粘贴栏导出 Word：空条目（无文字且无图）跳过 */  const handleBoardExport = async () => {
    const items: BoardExportItem[] = board
      .map((e) => ({ question_content: e.text.trim(), images: e.images.map((i) => i.url) }))
      .filter((it) => it.question_content || (it.images && it.images.length))
    if (!items.length) {
      Taro.showToast({ title: '请先输入文字或裁剪入图', icon: 'none' })
      return
    }
    setExporting(true)
    try {
      const res = await exportBoardDocx(items, `错题整理 · ${new Date().toLocaleDateString('zh-CN')}`)
      Taro.showToast({ title: 'Word 已生成', icon: 'success' })
      if (res?.url) openStorageFile(res.url, false, res.file_key)
    } catch (e) {
      console.error('导出 Word 失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '导出失败，请重试', icon: 'none' })
    } finally {
      setExporting(false)
    }
  }

  /** 粘贴栏有效条目（有文字或有图） */
  const boardValidItems = () =>
    board.filter((e) => e.text.trim() || e.images.length || (e.answerImages?.length ?? 0) > 0)

  /**
   * 粘贴栏存入收件箱（#150）：条目 → kind=question timeline 批量落库。
   * 文字进 content.question，手动裁剪图进 content.question_images（file_key）。
   * ⚠️ 分家守护（思傅 2026-10-21 复测：同题图文仍被存成两道）：
   *    「恰好 1 个只有图 + 1 个只有文字」是经典分家签名（文字存进了另一题/新题）。
   *    落库前弹一次确认给合并机会；合法场景（本来就是两道题）点「仍然存两道」不拦截。
   */
  const handleBoardSave = async () => {
    const items = boardValidItems()
    if (!items.length) {
      Taro.showToast({ title: '请先输入文字或裁剪入图', icon: 'none' })
      return
    }
    const subs = await ensureSubjects()
    const sid = defaultSubject || subs[1]?.id || subs[0]?.id
    if (!sid) {
      Taro.showToast({ title: '请先选择学科', icon: 'none' })
      return
    }
    // ── 分家守护：1 图 + 1 文字 → 确认是否合并 ──
    // ⚠️ 「只有图」必须限定为**跑过识别却没有文字**（e.segments.length>0）：
    //    思傅 2026-10-21 起允许「只裁剪、不识别」（图片题），那是有意为之，
    //    此时若还弹合并提示就是误报，白打扰。
    let list = items
    const imgOnlyIdx = board.findIndex((e) => e.images.length && !e.text.trim() && e.segments.length > 0)
    const textOnlyIdx = board.findIndex((e) => !e.images.length && e.text.trim())
    if (imgOnlyIdx >= 0 && textOnlyIdx >= 0) {
      const merge = await new Promise<boolean>((resolve) => {
        Taro.showModal({
          title: '确认题目数量',
          content: `第 ${imgOnlyIdx + 1} 题只有裁剪图、第 ${textOnlyIdx + 1} 题只有文字——这样会存成两道题。如果是同一题，建议合并为一道。`,
          confirmText: '合并为一道',
          cancelText: '仍然存两道',
          success: (m) => resolve(m.confirm),
          fail: () => resolve(false),
        })
      })
      if (merge) {
        const t = board[textOnlyIdx].text.trim()
        list = board
          .map((e, i) => {
            if (i === textOnlyIdx) return null
            if (i === imgOnlyIdx) return { ...e, text: e.text.trim() ? `${e.text.trim()}\n${t}` : t }
            return e
          })
          .filter((e): e is BoardEntry => e !== null && (!!e.text.trim() || e.images.length > 0))
      }
    }
    setSaving(true)
    try {
      const payloads: CreateTimelinePayload[] = list.map((e) => ({
        kind: 'question' as const,
        subject_id: sid,
        source: '人工整理',
        content: {
          question: e.text.trim(),
          answer: '',
          solution: '',
          wrong_answer: '',
          status: 'pending' as const,
          // D-085：题号入库（详情页按题号定位解答页的来源之一；空串不写，保持老行为）
          ...(e.questionLabel ? { question_label: e.questionLabel } : {}),
          question_images: e.images.map((i) => i.key),
          // P-031：解答区裁剪图单独落 answer_images（Q2=A 只存图片，不解文本）
          ...((e.answerImages?.length ?? 0) > 0 ? { answer_images: e.answerImages!.map((i) => i.key) } : {}),
        },
      }))
      await createTimelineBatch(payloads)
      Taro.showToast({ title: `已存入收件箱 ${payloads.length} 题`, icon: 'success' })
      // ⚠️ 成功必须清空粘贴栏（2026-10-29 分模块测试发现并修复，缺陷 P2-H）：
      // 原来只置 saving=false，内容仍在、按钮立刻可再点 ⇒ 同一批题被重复存两遍。
      // D-142：连来源页/识别文本一起清，否则离开确认仍按旧草稿计数误报。
      clearWorkspaceAfterSave()
      nudgeLoginIfAnonymous()
    } catch (e) {
      console.error('存入收件箱失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '保存失败，请重试', icon: 'none' })
    } finally {
      setSaving(false)
    }
  }

  /**
   * 打印（#150）：
   *  - H5：新开窗口写打印视图（题目文字 + 裁剪图）→ window.print()，走浏览器打印；
   *  - 小程序/tt：无打印 API，引导「导出 Word」后在微信内打印/转发。
   */
  const handleBoardPrint = () => {
    const items = boardValidItems()
    if (!items.length) {
      Taro.showToast({ title: '请先输入文字或裁剪入图', icon: 'none' })
      return
    }
    if (Taro.getEnv() !== Taro.ENV_TYPE.WEB) {
      Taro.showToast({ title: '小程序端请「导出 Word」后打印/转发', icon: 'none' })
      return
    }
    const w = (globalThis as { window?: Window }).window
    if (!w) return
    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br/>')
    const html =
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>错题打印</title>` +
      `<style>body{font-family:-apple-system,"PingFang SC",sans-serif;padding:24px;color:#1a1a1a}` +
      `h1{font-size:18px;margin:0 0 16px}.q{margin-bottom:22px;page-break-inside:avoid}` +
      `.q .no{font-weight:600;font-size:14px;margin-bottom:6px}` +
      `.q .tx{font-size:14px;line-height:1.7;white-space:pre-wrap}` +
      `.q img{max-width:100%;margin-top:8px;border:1px solid #eee;border-radius:4px}</style></head>` +
      `<body><h1>错题整理 · ${new Date().toLocaleDateString('zh-CN')}</h1>` +
      items
        .map(
          (e, i) =>
            `<div class="q"><div class="no">第 ${i + 1} 题</div>` +
            `<div class="tx">${esc(e.text.trim())}</div>` +
            e.images.map((im) => `<img src="${im.url}"/>`).join('') +
            `</div>`,
        )
        .join('') +
      `</body></html>`
    const pw = w.open('', '_blank')
    if (!pw) {
      Taro.showToast({ title: '请允许弹出窗口后重试', icon: 'none' })
      return
    }
    pw.document.write(html)
    pw.document.close()
    pw.focus()
    setTimeout(() => pw.print(), 400)
  }

  /**
   * OCR 诊断（#150）：拉取后端 /api/image/ocr-diagnose 的结构化报告并格式化展示，
   * 帮助定位「本页未检测到文本」这类静默空结果的根因——端口/侧车/引擎缺哪环一目了然。
   */
  const handleDiagnose = async () => {
    setDiagLoading(true)
    setDiagError(null)
    setDiagText(null)
    try {
      const r = await diagnoseOcr()
      const lines: string[] = []
      const env = (r.env ?? {}) as Record<string, unknown>
      const py = (r.pythonVersions ?? {}) as Record<string, unknown>
      const side = (r.sidecar ?? {}) as Record<string, unknown>
      const fast = (r.fastEngine ?? {}) as Record<string, unknown>
      const precise = (r.preciseEngine ?? {}) as Record<string, unknown>
      lines.push('— 环境与端口 —')
      lines.push(`快速引擎 python: ${env.fastPython ?? '?'} → ${py.fast ?? '未知'}`)
      lines.push(`精准侧车 python: ${env.precisePython ?? '?'} → ${py.precise ?? '未知'}`)
      lines.push(`PPSV3 侧车地址: ${env.ppsv3Url ?? '?'}`)
      lines.push(`2.x 引擎地址: ${env.ocrEngineUrl ?? '?'}`)
      lines.push(`侧车托管(supervise): ${env.supervise ?? '?'}`)
      lines.push('')
      lines.push('— 侧车状态 —')
      lines.push(`disabled: ${side.disabled === false ? '否（已启用）' : '是'}`)
      if (side.disabledReason && side.disabledReason !== '(已启用)') lines.push(`未启用原因: ${side.disabledReason}`)
      lines.push('')
      lines.push('— 快速引擎（RapidOCR 探针实测） —')
      lines.push(`状态: ${fast.status ?? '?'}` + (fast.regionCount != null ? `（识别到 ${fast.regionCount} 段文本）` : ''))
      if (fast.sample && (fast.sample as string[]).length) lines.push(`样例: ${(fast.sample as string[]).join(' / ')}`)
      if (fast.stderr) lines.push(`stderr: ${String(fast.stderr).slice(0, 160)}`)
      if (fast.reason) lines.push(`原因: ${String(fast.reason)}`)
      lines.push('')
      lines.push('— 精准引擎（PaddleOCR 侧车探针实测） —')
      lines.push(`状态: ${precise.status ?? '?'}`)
      if (precise.healthz != null) lines.push(`healthz: ${precise.healthz ? '通过' : '不通'}`)
      if (precise.blockCount != null) lines.push(`blocks: ${precise.blockCount}`)
      if (precise.sample && (precise.sample as string[]).length) lines.push(`样例: ${(precise.sample as string[]).join(' / ')}`)
      if (precise.lastParseError) lines.push(`最近解析错误: ${String(precise.lastParseError).slice(0, 200)}`)
      lines.push('')
      const verdict = verdictOf(fast.status as string, precise.status as string)
      lines.push(`结论: ${verdict}`)
      setDiagText(lines.join('\n'))
    } catch (e) {
      setDiagError(`诊断失败（后端可能未更新或无此接口）: ${String((e as Error)?.message ?? e)}`)
    } finally {
      setDiagLoading(false)
    }
  }

  /** 根据两引擎状态给出一句话结论 */
  const verdictOf = (fastStatus?: string, preciseStatus?: string): string => {
    const bothOk = fastStatus === 'OK' && preciseStatus === 'OK'
    if (bothOk) return '两条识别路径均正常——若你仍看到空结果，多半是上传图本身无文字/太模糊，或识别模式未点。'
    if (fastStatus === 'FAIL' || fastStatus === 'ERROR')
      return '快速引擎已失败——检查系统 python3 是否已装 rapidocr_onnxruntime 与 main.py 是否随部署落地。'
    if (preciseStatus === 'UNREACHABLE' || preciseStatus === 'FAIL' || preciseStatus === 'ERROR')
      return '精准侧车不可达/失败——检查 PPSV3 侧车是否启动、端口 9301 是否被占用、venv 是否就绪。'
    if (fastStatus === 'OK')
      return '快速引擎正常、精准侧车异常——可先用「快速识别」应急，并修复精准侧车。'
    return '两条路径均异常——优先按上方端口/侧车/引擎逐项排查部署环境。'
  }

  /** 面板草稿选择器数据：题号标签 + 序号 */
  const textPanelDrafts: TextPanelDraft[] = drafts.map((d, idx) => ({
    idx,
    label: `${d.question_label ? `${d.question_label} · ` : ''}第 ${idx + 1} 题`,
  }))
  /** 叠加视图数据：已收录草稿（active）+ 系统未收录块 */
  const editorItems: BoxEditorItem[] = [
    ...drafts.map((d) => ({
      // split 模式草稿必带 block_id（blockIdOf 兜底 -1）；paper/doc 草稿不进编辑器，
      // 此处 ?? -9999 仅满足类型，避免与系统块正 id / 合成负 id 相撞
      id: d.block_id ?? -9999,
      box: d.box ?? { x0: 0, y0: 0, x1: 0, y1: 0 },
      verdict: d.verdict ?? ('wrong' as const),
      question_label: d.question_label,
      active: true,
    })),
    ...sysBlocks
      .filter((b) => !drafts.some((d) => d.block_id === b.id))
      .map((b) => ({ id: b.id, box: b.box, verdict: b.verdict, question_label: b.question_label, active: false })),
  ]

  const handleSave = async () => {
    // D-285：自动分题页按「框」入库——每题用框内高清裁图作为题面图（question_images），
    // OCR 文字只放进隐藏字段 ocr_text 随题保存（不展示、供检索、详情页「识别」直接取回）。
    // 无框时（框定位整体降级）仍走下方原文字卡片保存路径，不丢用户内容。
    if (mode === 'auto') {
      const boxGroups = buildDraftBoxGroups(drafts)
      if (boxGroups.length) {
        const pickedGroups = boxGroups.filter((g) => g.members.some((i) => drafts[i] && isDraftSelected(drafts[i])))
        if (!pickedGroups.length) {
          Taro.showToast({ title: '请先勾选要存入收件箱的题目', icon: 'none' })
          return
        }
        if (!(await guardPolicy('存入收件箱'))) return
        setSaving(true)
        try {
          const cropKeys: string[] = []
          // 🔴 D-300（思傅 2026-12-22）：母卷不再存成资料库条目——本意是母卷随分题保存（强关联），
          //    一道母卷拆出的多题共用同一张原图 key（只存一张，其余题目引用它），方便后期核对原卷。
          //    这里只收来源页的 file_key（同一页一次保存只记一个 key，多题复用）；
          //    不再 createLibrarySource / 不再写 source_doc_id（资料库不出现母卷）。
          const sourceKeysByPage = new Map<number, string>()
          for (const g of pickedGroups) {
            // D-293：本题涉及的全部来源页（跨栏 1 页 / 跨页多页；按分段顺序去重）都核对来源就绪并记 key，
            // 题图按分段框逐段裁出并纵向拼接；来源引用按分段页序记录到 source_image_keys。
            const segPages: number[] = []
            for (const s of g.segments) if (!segPages.includes(s.page_index)) segPages.push(s.page_index)
            if (!segPages.length) segPages.push(0)
            for (const pageNo of segPages) {
              const pageInfo = autoPages[pageNo]
              const pageDim = pageInfo?.page || (pageNo === 0 ? autoPage : undefined)
              const srcUrl = pageInfo?.sourceUrl || (pageNo === 0 ? autoSourceUrl : '')
              const srcKey = pageInfo?.sourceKey || ''
              if (!pageDim || !srcUrl) throw new Error('来源图未就绪，请重新分题后再试')
              if (srcKey && !sourceKeysByPage.has(pageNo)) sourceKeysByPage.set(pageNo, srcKey)
            }
            const { crop } = await cropAutoGroupOnce(g)
            cropKeys.push(crop.key)
          }
          const payloads: CreateTimelinePayload[] = pickedGroups.map((g, gi) => {
            const d = drafts[g.root]
            // D-294：按当前框（用户拖框/手动补题后的分段框）重新划分隐藏 OCR 文字；无 regions 数据时回退成员文字
            const reassigned = ocrTextForSegments(autoRegions, g.segments)
            const ocrText = reassigned !== null
              ? reassigned
              : [...new Set(
                  g.members.map((i) => String(drafts[i]?.question_content || '').trim()).filter(Boolean),
                )].join('\n')
            // D-300：本题全部来源页的母卷 key（按分段顺序去重；跨页题链接多页，单页题只一个）
            const srcKeys: string[] = []
            for (const s of g.segments) {
              const k = sourceKeysByPage.get(s.page_index)
              if (k && !srcKeys.includes(k)) srcKeys.push(k)
            }
            if (!srcKeys.length) {
              const pageNoRaw = Number(g.segments[0]?.page_index ?? d?.page_index ?? 0)
              const pageNo = Number.isFinite(pageNoRaw) && pageNoRaw >= 0 ? Math.floor(pageNoRaw) : 0
              const k = sourceKeysByPage.get(pageNo)
              if (k) srcKeys.push(k)
            }
            // D-298：本题手绘框选的图形追加在题图之后（题图在前、图形按添加顺序在后）
            const figureKeys = (d?.auto_figures || [])
              .map((f) => f?.key)
              .filter((k): k is string => !!k && k !== cropKeys[gi])
            return {
              kind: 'question' as const,
              subject_id: d.subject_id,
              source: d.source,
              content: {
                // D-285：题面用框内裁图保存；OCR 文字不展示，只作隐藏检索层 + 「识别」直接取回
                question: '',
                answer: '',
                solution: '',
                wrong_answer: '',
                status: 'pending' as const,
                question_images: [cropKeys[gi], ...figureKeys],
                answer_images: [],
                figure_mode: 'whole' as const,
                question_inline_figures: [],
                ocr_text: ocrText,
                // D-300：母卷随题（同一母卷只存一张原图，拆出的题都链接到它；不建资料库条目）
                ...(srcKeys.length ? { source_image_key: srcKeys[0], source_image_keys: srcKeys } : {}),
                level: 1,
                parent_index: null,
                stem: '',
                question_label: d.question_label,
              },
            }
          })
          await createTimelineBatch(payloads)
          nudgeLoginIfAnonymous()
          setSaving(false)
          clearWorkspaceAfterSave()
          Taro.showToast({ title: `已存入收件箱 ${payloads.length} 题`, icon: 'success' })
          setTimeout(() => Taro.navigateBack(), 700)
        } catch (e) {
          console.error('自动分题按框保存失败', e)
          Taro.showToast({ title: e instanceof Error ? e.message.slice(0, 40) : '保存失败，请重试', icon: 'none' })
          setSaving(false)
        }
        return
      }
    }
    // #109：只存勾选题（默认全选）。一张卷子只录有错题的题——序号/勾选两种入口都汇到这里
    const picked = drafts.filter((d) => isDraftSelected(d))
    if (!picked.length) {
      Taro.showToast({ title: '请先勾选要存入收件箱的题目', icon: 'none' })
      return
    }
    // GK-23-24：写入前必须已同意隐私政策（纯文本也是孩子的学习内容）
    if (!(await guardPolicy('存入收件箱'))) return
    setSaving(true)
    try {
      // parent_index 是「同批次内的数组下标」——部分保存时按选中子集重映射，
      // 父题未勾选的子题升为顶层（题干已随 stem 携带，落库数据自洽）
      const remap = new Map<number, number>()
      drafts.forEach((d, i) => {
        if (isDraftSelected(d)) remap.set(i, picked.indexOf(d))
      })
      // 一次提取多道题 → 批量落库（POST /api/timeline/batch），不再循环单条请求
      const payloads = picked.map((d) => ({
        kind: 'question' as const,
        subject_id: d.subject_id,
        source: d.source,
        content: {
          question: d.question_content,
          answer: d.answer_content || '',
          solution: d.solution || '',
          wrong_answer: d.wrong_answer || '',
          status: (d.has_answer || d.answer_content ? 'answered' : 'pending') as 'answered' | 'pending',
          // 题面图 / 答题卡图区分存储，并落地层级（子题携带大题题干）。
          // 不再双写 images[]（P1-15：前端只读 question_images/answer_images，images[] 已无消费者）。
          question_images: d.question_image_keys || [],
          answer_images: d.answer_image_keys || [],
          // D-155 / P1：定档 + 元素级内嵌图一起落库；老识别结果无此字段时留空，
          // 出卷侧 resolveFigureMode 会按「有整题图 → whole」推断，不会重复、不会丢图。
          figure_mode: d.figure_mode,
          question_inline_figures: d.question_inline_figures || [],
          // P2：首次识别原文只随入库写一次，后续用户编辑不覆盖（详情页可一键恢复）
          raw_ocr_text: d.raw_ocr_text,
          level: typeof d.level === 'number' ? d.level : undefined,
          parent_index: d.parent_index != null && remap.has(d.parent_index) ? remap.get(d.parent_index)! : null,
          stem: d.stem || '',
          // P3：规范题号标签随保存落库（收件箱唯一指认「节·小类 题号」）
          question_label: d.question_label,
        },
      }))
      await createTimelineBatch(payloads)
      // D-133/P-046 Q4①：用户已在界面校对这些题 ⇒ 把校对文本回写为资料的可信检索层。
      // best-effort：回写失败不影响题目已入库；机器 OCR 仍只用于检索、不展示。
      if (recognizedLibraryId) {
        const reviewed = picked
          .map((d) => [d.question_content, d.answer_content, d.solution].filter(Boolean).join('\n'))
          .join('\n\n')
          .trim()
        if (reviewed) {
          try {
            await markLibraryOcrReviewed(recognizedLibraryId, reviewed)
          } catch (e) {
            console.warn('[lib-ocr] 校对文本回写失败（题目已入库）', e)
          }
        }
      }
      nudgeLoginIfAnonymous()
      setSaving(false)
      /**
       * D-125：存成功 = 这批活做完了 ⇒ 清本地草稿并清空当前识别结果。
       * 不清的话下次进来会「恢复」出一批已经入库的题，用户再点一次就是重复入库。
       * 「另存 Word」还要用这批内容，所以先钉进 ref 再清 state。
       */
      const totalCount = drafts.length
      savedDraftsRef.current = drafts
      clearWorkspaceAfterSave()
      // 思傅 2026-10-26：保存后不再直接返回——继续支持把**整篇识别内容**另存为 Word
      // （含未勾选的全部题目）；不导出则回上一页。
      Taro.showModal({
        title: `已存入收件箱 ${picked.length} 题`,
        content: `可将整篇识别内容（共 ${totalCount} 题）另存为 Word 文档`,
        confirmText: '另存 Word',
        cancelText: '完成',
        success: (m) => {
          if (m.confirm) void handleExportDocx()
          else setTimeout(() => Taro.navigateBack(), 200)
        },
      })
    } catch (e) {
      console.error('保存失败', e)
      Taro.showToast({ title: '保存失败', icon: 'none' })
      setSaving(false)
    }
  }

  // 把识别结果直接存成一个 Word 文档，并立刻打开（后端同时写入「文档」页，可再次打开）
  const handleExportDocx = async () => {
    // D-125：保存成功后 drafts 已清空，此时用保存前钉住的快照（否则「另存 Word」点不动）
    const src = drafts.length ? drafts : (savedDraftsRef.current || [])
    if (!src.length) return
    setExporting(true)
    try {
      // 识别结果里题干中的几何图/图表留在题块照片（question_image_keys）里。
      // 旧实现把 drafts 原样传给后端，而后端只认 items[].images ⇒ Word 里只有文字，
      // 孩子打印出来看不到图就没法作答。这里把两类图片 key 按序填进 images。
      // D-278：整卷识别把同一张来源照片挂给每道题（供详情页裁图）——另存 Word 时同一 key
      // 只嵌首个出现位置，避免 N 道题把整页原图重复印 N 遍（split 每题各自 key 不受影响）。
      const docxImages = collectDocxImages(src)
      const withImages = src.map((d, i) => ({ ...d, images: docxImages[i] || [] }))
      const res = await exportRecognizedDocx(withImages, `识别结果 · ${new Date().toLocaleDateString('zh-CN')}`)
      Taro.showToast({ title: 'Word 已生成', icon: 'success' })
      if (res?.url) openStorageFile(res.url, false, res.file_key)
    } catch (e) {
      console.error('导出 Word 失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '导出失败，请重试', icon: 'none' })
    } finally {
      setExporting(false)
    }
  }

  const handleSaveImageDirect = async () => {
    if (!paperImage) {
      Taro.showToast({ title: '请先拍照或选择图片', icon: 'none' })
      return
    }
    // 🔴 D-290（思傅 2026-12-20）：**只有整卷/自动分题才存母卷，快速录入必须入最近题目。**
    //    D-286 把「以图片形式保存」（原图直存 / 编辑优化后回填再存）一并改成母卷（资料库
    //    paper_source 条目）⇒ 不建 timeline(kind=image) ⇒ 最近题目列表不显示录入的图，
    //    而且 toast 误报「已存为母卷」。自动分题按框保存（拆出多道题，母卷不单独显示）
    //    才按母卷处理（见上方 mode === 'auto' 分支），快速录入整图本身就是要存的那道题。
    //    purpose 必须是 save：正式归档并计入引用计数，否则 24h 后被临时 GC 回收 ⇒ 已存图裂掉。
    const subs = await ensureSubjects()
    const sid = defaultSubject || subs[1]?.id || subs[0]?.id
    setSaving(true)
    try {
      const up = await uploadImage(paperImage, { purpose: 'save' })
      if (!up || (!up.timeline_id && !up.key)) throw new Error('保存未生效，请重试')
      // 后端 /api/upload 已为图片自动建立 timeline(kind=image) 条目，直接用其 id 补学科
      await saveQuestionAsImage(sid, up.key, up.url, up.timeline_id)
      Taro.showToast({ title: '已保存到最近题目', icon: 'success' })
      nudgeLoginIfAnonymous()
      // D-125/D-142：这张图已正式归档 ⇒ 工作台整体清空。
      // 只清 paperImage 时，拍完图又点过「识别文字」的 boardPages/drafts 仍在，
      // 离开确认会误报「本次录入还没存入收件箱」；下次进来还会「恢复」出已存过的图。
      clearWorkspaceAfterSave()
      setTimeout(() => Taro.navigateBack(), 800)
    } catch (e) {
      console.error('图片直存失败', e)
      Taro.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      setSaving(false)
    }
  }

  const subjectIndex = (id: string) => Math.max(0, subjects.findIndex((s) => s.id === id))
  const subjectName = (id: string) => subjects.find((s) => s.id === id)?.name || '选择学科'
  /** #150 人工整理：当前展示/裁剪的来源页 */
  const curPage = boardPages[activePage]

  // ── P-031 按题号提取：定位 → 逐题确认裁图 → 加入题目清单 ──
  /**
   * 题号输入框的受控上抛（D-081）。
   * 与 ui/Textarea 同一套光标纪律：非字符串回抛丢掉；当场 setState +
   * Taro flushSync，让 Taro 恢复受控值时看到的值等于本拍事件里的文本。
   */
  const handleSeqInput = (e: { detail?: { value?: string } }) => {
    const next = e?.detail?.value
    if (typeof next !== 'string') return
    try {
      flushSync(() => setSeqInput(next))
    } catch {
      setSeqInput(next)
    }
  }

  /**
   * 只在「错题提取」模式使用。
   * 用户只输题号、点定位：**识别是系统内部步骤，不要求用户先点 OCR**（D-069 r1）。
   * 本页还没有文字段落时自动跑一次快速识别，再拿刚返回的段落定位；
   * 识别本身失败/无文字则明确告知，仍可手工「裁题目图」——绝不猜坐标、绝不拿相邻题区间顶替（D-020）。
   */
  const handleLocateBySeq = async () => {
    // 方案 A：分节写法（一6,二5,二6）优先；否则回落纯数字老路径
    const sectioned = parseSectionedSpec(seqInput)
    const seqs = sectioned ? sectioned.map((r) => r.label) : parseSeqSpec(seqInput)
    if (!seqs) {
      Taro.showToast({ title: '题号格式如 3,5,8-12，或分节 一6,二5', icon: 'none' })
      return
    }
    const page = boardPages[activePage]
    if (!page) {
      Taro.showToast({ title: '请先添加来源页图片', icon: 'none' })
      return
    }
    if (seqBusy) return
    let segs = page.segments
    let pw = page.w
    let ph = page.h
    // 本页若已经跑过精准识别，图形块直接拿来用；快速识别拿不到（图上没文字）
    let figs: FigureSeg[] = (page.figures || []).map((f) => ({ box: f.box, label: f.label }))
    if (!segs.length) {
      setSeqBusy(true)
      Taro.showLoading({ title: '正在识别页面文字…', mask: true })
      suppressOcrRevealRef.current = true
      try {
        const r = await runPageOcr(page, 'fast')
        segs = r?.segments ?? []
        pw = r?.w || pw
        ph = r?.h || ph
        if (r?.figures?.length) figs = r.figures.map((f) => ({ box: f.box, label: f.label }))
      } finally {
        suppressOcrRevealRef.current = false
        hideLoadingSafe()
        setSeqBusy(false)
      }
      if (!segs.length) {
        Taro.showToast({ title: '本页没识别到文字，可直接「裁题目图」手工框', icon: 'none', duration: 2500 })
        return
      }
    }
    // 分节走逐节定位（节尾收口不跨节）；纯数字走已验证的老路径，逐字不变
    const got = sectioned ? locateSectionedQuestions(segs, pw, ph, sectioned, figs) : locateQuestions(segs, pw, ph, seqs, figs)
    // 记住这次定位的输入：用户点「补全图形」时要用同一份段落重算（不能换成精准分段，
    // 否则文字框会跟着变，等于偷偷换了另一套结果）
    lastLocateRef.current = { pageId: page.id, seqs, refs: sectioned, segs, pw, ph, figs }
    setSeqDetected(detectedLabels(segs, seqs))
    // ⭐ D-082：换页/换题号重新定位时，先把上一批**已裁好但还没加入**的题收编进清单，
    //    否则 setSeqRows 直接覆盖，上一页的裁剪成果全丢（思傅报的「被后一张图覆盖」）。
    //    没有已裁题目图时原样替换，不弹空题、不打扰。
    const carried = appendSeqRowsToBoard(seqRows)
    setSeqRows(
      got.map((g, i) => ({
        label: g.label,
        section: sectioned ? sectioned[i]?.section ?? null : null,
        located: g.located,
        stemRect: g.stemRect,
        answerRect: g.answerRect,
      })),
    )
    const miss = got.filter((g) => !g.located).map((g) => g.label)
    const prefix = carried ? `上一批 ${carried} 题已先加入清单；` : ''
    Taro.showToast({
      title: miss.length
        ? `${prefix}第 ${miss.join('、')} 题未定位，可手工框`
        : `${prefix}已定位 ${got.length} 题`,
      icon: 'none',
      duration: carried ? 2500 : 1500,
    })
  }

  /**
   * P-031 r4「补全图形」：用精准模式的版面分析找出图形块，把图并进题目候选框。
   *
   * 为什么单独一步：**图上没有文字**，快速识别（1~3s）根本不知道那里有图，定位
   * 必然把图切在外面（真机第 20 题的平行四边形下半截就是这么丢的）。图形块只有
   * 版面分析给得出，而精准模式单页要几十秒（走异步任务轮询）——所以做成
   * 「先看文字框，需要时再等」。
   * 失败时**一律不改任何框**（fail-closed）：宁可维持文字框，不能给出更差的结果。
   */
  const handleFillFigures = async () => {
    const task = lastLocateRef.current
    if (!task || figBusy) return
    const page = boardPages.find((p) => p.id === task.pageId)
    if (!page) return
    if (task.figs.length) {
      Taro.showToast({ title: '图形已补全', icon: 'none' })
      return
    }
    setFigBusy(true)
    Taro.showLoading({ title: '正在检测图形…', mask: true })
    let shownAt = 0
    try {
      // D-079：补图走精准模式，同样先烘热侧车
      await warmupQuiet()
      const r = await ocrPage(page.url, 'precise', {
        onProgress: ({ waitedMs }) => {
          const sec = Math.round(waitedMs / 1000)
          if (sec >= shownAt + 10) {
            shownAt = sec
            Taro.showLoading({ title: `正在检测图形…已等待 ${sec}s`, mask: true })
          }
        },
      })
      const figs: FigureSeg[] = (r.page_figures || []).map((f) => ({ box: f.box, label: f.label }))
      setBoardPages((prev) => prev.map((x) => (x.id === page.id ? { ...x, figures: r.page_figures || [] } : x)))
      // D-086：mask loading 未关就弹 toast ⇒ 提示被 finally 的 hideLoading 抢关
      hideLoadingSafe()
      if (!figs.length) {
        Taro.showToast({ title: '本页没检测到图形，按文字框即可', icon: 'none', duration: 2500 })
        return
      }
      // 用**同一次定位的段落**重算，只把图形块加进去；文字框只会外扩，不会挪位
      // 分节任务必须用同一份 refs 重算，否则节区间丢了、框会跨节
      const got = task.refs
        ? locateSectionedQuestions(task.segs, task.pw, task.ph, task.refs, figs)
        : locateQuestions(task.segs, task.pw, task.ph, task.seqs, figs)
      lastLocateRef.current = { ...task, figs }
      setSeqRows((prev) => {
        if (!prev.length) {
          return got.map((g, i) => ({
            label: g.label,
            section: task.refs ? task.refs[i]?.section ?? null : null,
            located: g.located,
            stemRect: g.stemRect,
            answerRect: g.answerRect,
          }))
        }
        // ⚠️ 按 index 而非 label 合并：方案 A 下同号不同节（（一）6 /（二）6）是两行，
        //    用 label 建 Map 会互相覆盖。got 与 prev 都来自同一份输入，顺序严格一致。
        return prev.map((row, i) => {
          const g = got[i]
          // 只更新候选框，保留用户已经裁好的图（补图不该抹掉人工成果）
          return g ? { ...row, located: g.located, stemRect: g.stemRect, answerRect: g.answerRect } : row
        })
      })
      Taro.showToast({ title: `已把 ${figs.length} 处图形并入题目框`, icon: 'none', duration: 2500 })
    } catch (e) {
      if (isJobAborted(e)) return
      console.error('补全图形失败', e)
      hideLoadingSafe()
      Taro.showToast({ title: '图形检测失败，可用手工框', icon: 'none', duration: 2500 })
    } finally {
      hideLoadingSafe()
      setFigBusy(false)
    }
  }

  /** 编辑器确认：先把裁好的图传成附件（不建条目，避免首页多出重复行），再回填该行 */
  const handleSeqCropConfirm = async (tempPath: string | CropUploaded) => {
    const task = seqCropping
    setSeqCropping(null)
    if (!task) return
    setSeqBusy(true)
    try {
      const up = await resolveCropResult(tempPath)
      setSeqRows((prev) =>
        prev.map((r, i) => {
          if (i !== task.idx) return r
          if (task.kind === 'extra') {
            // 跨栏/跨页补齐：追加到本题图组，与主图一起入库；与主图合计不超上限
            const cur = r.extra || []
            if (cur.length >= MAX_ENTRY_IMAGES - 1) return r
            return { ...r, extra: [...cur, { key: up.key, url: up.url }] }
          }
          return task.kind === 'stem'
            ? { ...r, stem: { key: up.key, url: up.url } }
            : { ...r, answer: { key: up.key, url: up.url } }
        }),
      )
      if (task.kind === 'extra') {
        Taro.showToast({ title: '已补充一块，可继续补', icon: 'success' })
      }
    } catch (e) {
      console.error('按题号裁剪上传失败', e)
      Taro.showToast({ title: '上传失败，请重试', icon: 'none' })
    } finally {
      setSeqBusy(false)
    }
  }

  /**
   * 已裁好的题追加进题目清单：一题一条，题目图→question_images、解答图→answer_images。
   * 返回真正加入的条数，供「换页重新定位」先收编上一页成果（D-082：多页裁剪不互相覆盖）。
   */
  const appendSeqRowsToBoard = (rows: SeqRow[]): number => {
    // 题目区是必需的：只有解答图没有题面的条目，后端「题干或题面图至少有一个」也会拒，
    // 且复习时无法作答。解答可以没有（Q「无解答时只存题目区」）。
    const usable = rows.filter((r) => r.stem)
    if (!usable.length) return 0
    setBoard((prev) => [
      ...prev,
      ...usable.map((r) => ({
        id: ++boardIdRef.current,
        // Q2=A：只存图片，题干文本留空（后端已放宽为「有题面图即可」）
        text: '',
        // D-085：把用户输入的题号带到题库里，详情页「按题号定位解答页」才找得到
        questionLabel: r.section ? `${r.section}${r.label}` : String(r.label),
        // 跨栏/跨页补的图跟在主裁图之后，顺序即用户的裁剪顺序
        images: r.stem ? [r.stem, ...(r.extra || [])] : [...(r.extra || [])],
        answerImages: r.answer ? [r.answer] : [],
        segments: [] as PageTextSegment[],
        ocr: 'idle' as const,
      })),
    ])
    return usable.length
  }

  const handleSeqApply = () => {
    const n = appendSeqRowsToBoard(seqRows)
    if (!n) {
      Taro.showToast({ title: '请先裁剪题目图', icon: 'none' })
      return
    }
    setSeqRows([])
    Taro.showToast({ title: `已加入 ${n} 题`, icon: 'success' })
  }

  /** 当前待裁行（给编辑器预置候选框；kind 决定用题目区还是解答区） */
  const seqCropRow = seqCropping ? seqRows[seqCropping.idx] : undefined
  /**
   * D-283 / P-124（R9 三处叠加口径统一）：题号提取候选框是 Rect01，喂给裁剪器前走共享
   * rect01ToBox → boxToRect01 夹紧到页内（与自动分题的 boxToRect01 同一真源；页尺寸缺失时原样返回）。
   */
  const seqCropInitialRect = (r: Rect01 | null | undefined): Rect01 | undefined => {
    if (!r) return undefined
    const page = { w: curPage?.w || 0, h: curPage?.h || 0 }
    const b = rect01ToBox(r, page)
    if (!b) return r
    return boxToRect01(b, page) ?? r
  }
  // D-281：自动分题页派生状态 —— 分题框组（按相同 box 归组）与当前选中组是否全部勾选
  // D-283（多图/多页）：autoAllGroups 用于全局序号与卡片标签；autoPageGroups 只取当前页（画框/选中用）
  const autoAllGroups = buildDraftBoxGroups(drafts)
  const autoPageGroups = buildDraftBoxGroups(drafts, autoActivePage)
  const autoGroupNumbers = autoPageGroups.map((g) => autoAllGroups.findIndex((ag) => ag.root === g.root) + 1)
  const autoActiveGroup = autoGroupIdx !== null ? autoPageGroups[autoGroupIdx] : undefined
  const autoActiveAllSelected =
    !!autoActiveGroup && autoActiveGroup.members.every((i) => drafts[i] && isDraftSelected(drafts[i]))
  /** D-298 / D-299：全部题目已添加的图形（gi 所属题组、fi 该题 auto_figures 下标）——看板按页常显蓝框 + 题号，可拖动 / 拖角边调整 */
  const autoBoardFigures = autoPageGroups.flatMap((g, gi) => {
    const list = drafts[g.root]?.auto_figures || []
    return list.map((figure, fi) => ({ gi, fi, figure }))
  })
  /** D-281：自动分题页选中框的成员卡片高亮；其他模式/未选中返回 undefined */
  const autoCardStyle = (idx: number): { borderColor: string; borderWidth: number } | undefined => {
    if (mode !== 'auto' || !autoActiveGroup) return undefined
    return autoActiveGroup.members.includes(idx) ? { borderColor: BRAND_TEXT, borderWidth: 1.5 } : undefined
  }
  /** D-281：自动分题页卡片上的同框序号（与框/序号条一致；无框返回空串）；D-283：多页带页前缀 */
  const autoBoxLabel = (idx: number): string => {
    if (mode !== 'auto') return ''
    const gi = autoAllGroups.findIndex((g) => g.members.includes(idx))
    if (gi < 0) return ''
    const seq = circledNumber(gi + 1)
    if (autoPages.length <= 1) return seq
    const pageNo = Number(drafts[idx]?.page_index ?? 0)
    return `第 ${Number.isFinite(pageNo) && pageNo >= 0 ? pageNo + 1 : 1} 页 ${seq}`
  }

  // D-144：根节点被动记录贴左边缘的滑动 —— 用来区分「误滑退出」与「主动退出」
  // （点左上角是原生导航栏，事件不会传进页面，所以不会误判）
  return (
    <ScrollView
      id="recognize-scroll"
      scrollY
      className={`h-full bg-background ${fontClass}`}
      scrollTop={kb.scrollTop}
      onScroll={kb.onScroll}
      onTouchStart={edgeSwipe.onTouchStart}
      onTouchMove={edgeSwipe.onTouchMove}
      onTouchEnd={edgeSwipe.onTouchEnd}
    >
      <View className="px-4 pt-4 pb-40" style={{ paddingBottom: kb.bottomPadding }}>
        {/* P-063 P1：页内问号直达录入帮助；识别失败就地给「只存图 / 重拍」两条路 */}
        {/* P-114（D-273）：录入页随模式直达 —— 快速录入 input / 题答分传 split / 导入文档 import-doc */}
        {/* D-125：恢复了上次未完成的录入。明说「恢复了什么、什么时候的」，不搞悄悄恢复；
            不想接着做就点「丢弃」——一键清本地快照，不影响任何已入库的数据。 */}
        {restoredAt ? (
          <View
            className="rounded-2xl px-4 py-3 mb-4 flex flex-row items-center justify-between"
            style={{ backgroundColor: 'rgba(16, 185, 129,0.10)', border: '1px solid rgba(16, 185, 129,0.28)' }}
          >
            <View className="flex-1 pr-3">
              <Text className="block text-sm font-medium" style={{ color: BRAND_TEXT }}>已恢复上次未完成的录入</Text>
              <Text className="block text-sm text-muted-foreground mt-1">
                {draftCount > 0 ? `${draftCount} 项在上次的操作里 · ` : ''}{draftAgeText(restoredAt)} · 没做完可以接着做
              </Text>
            </View>
            <View
              className="px-3 rounded-lg"
              style={{ backgroundColor: '#fff', paddingTop: 8, paddingBottom: 8 }}
              onClick={handleDiscardDraft}
            >
              <Text className="block text-sm" style={{ color: BRAND_TEXT }}>丢弃</Text>
            </View>
          </View>
        ) : null}
        {/* 模式切换 + 帮助（D-275：帮助并入模式切换行右侧，不单独占行） */}
        <View className="flex flex-row items-center gap-2 mb-4">
          <View className="flex-1">
            <SegmentedTabs<Mode>
              value={mode}
              onValueChange={handleModeTabChange}
              options={[
                // D-127（思傅 2026-11-21 拍板）：术语统一 —— 「错题提取」在系统里并无独立功能，
                // 它就是这个页面的 split 模式，名字与首页旧入口「题答分传」打架，现统一为**题答分传**；
                // paper 模式改叫**快速录入**（产品主路径：拍一张就存，不强制识别）。
                // D-288（思傅 2026-12-20）：自动分题提到题答分传前（与说明书/用户心智一致：
                // 先「拍完直接分题」再「一图题答分开」），顺序＝快速录入 / 自动分题 / 题答分传 / 导入文档。
                { value: 'paper', label: '快速录入' },
                { value: 'auto', label: '自动分题' },
                { value: 'split', label: '题答分传' },
                { value: 'doc', label: '导入文档' },
              ]}
            />
          </View>
          <HelpEntry topic={mode === 'split' ? 'split' : mode === 'doc' ? 'import-doc' : 'input'} compact />
        </View>

        {/* D-130（思傅 2026-11-21）：原来这里还有一张「题号提取 · 在这里输入题号」卡片，
            与下面「按题号提取」卡片是**同一个功能的两张脸**——一个真输入、一个假输入（点了跳回顶部）。
            两张同名卡片并排出现，用户无从判断区别。现在只保留一张：
            输入框并入「按题号提取」卡片（那里本就紧跟着「定位」按钮与逐题列表），
            真正打字的地方与按钮在同一屏，不再需要「跳回页顶」。
            ⚠️ 卡片仍在来源页图的**下方**，打字时图片在上方可见，D-081 的「边看原图边输入」并没有丢。 */}

        {/* 学科选择（人工整理的粘贴栏内容也要入收件箱，故 split 模式同样需要学科） */}
        <View className="flex flex-row items-center justify-between mb-4">
          <Text className="block text-sm text-muted-foreground">默认归类学科</Text>
          <Picker
            mode="selector"
            range={subjects}
            rangeKey="name"
            value={subjectIndex(defaultSubject)}
            onChange={(e) => setDefaultSubject(subjects[Number(e.detail.value)]?.id || '')}
          >
            <View className="bg-muted rounded-lg px-4 py-2">
              <Text className="block text-sm text-primary">{subjects.find((s) => s.id === defaultSubject)?.name || '点击选择'}</Text>
            </View>
          </Picker>
        </View>

        {mode === 'paper' ? (
          <Card className="rounded-2xl border-border p-4 mb-4">
            {/* P-040/D-119（思傅 11-21 拍板 A）：拍照存题是本产品主路径 ⇒ 图片区升为首屏主视觉，
                存图为主按钮、识别文字降为次要。此处只改显示层级，功能入口一个不删。 */}
            <Text className="block text-sm font-medium text-foreground mb-3">拍照存题 · 拍下试卷或作业，直接保存题目图片</Text>
            {paperImage ? (
              <View onClick={() => chooseImage('paper')}>
                <TaroImage src={paperImage} mode="widthFix" className="w-full rounded-xl" />
                <Text className="block text-center text-sm text-primary mt-2">点图片可重新拍照 / 换图</Text>
              </View>
            ) : (
              <View
                className="w-full h-56 rounded-xl flex flex-col items-center justify-center mb-1"
                style={{ backgroundColor: 'var(--brand-soft)', border: '1.5px solid var(--brand-line)' }}
                onClick={() => chooseImage('paper')}
              >
                <Camera size={40} color="var(--brand-text)" />
                <Text className="block text-base font-medium mt-3" style={{ color: 'var(--brand-text)' }}>点击拍照</Text>
                <Text className="block text-sm text-muted-foreground mt-1">或从相册选择 · 含批改痕迹效果最佳</Text>
              </View>
            )}
            <View className="flex flex-row items-center justify-between gap-1 my-3">
              <ImgActionBtn icon={Crop} label="编辑裁剪" onClick={() => { if (paperImage) setEditor({ slot: 'paper', src: paperImage }); else chooseImage('paper') }} />
              <ImgActionBtn icon={Wand} label="自动调正" onClick={() => openEditorWithAction('paper', 'auto')} />
              <ImgActionBtn icon={Sparkles} label="智能高清" onClick={() => openEditorWithAction('paper', 'enhance')} />
              {/* D-128（思傅 2026-11-21）：去手写入口彻底下线——功能不完善，D-054 已在首页/复习本
                  收起，此处是最后一处漏网的实心按钮。实现（erase_v2 框选补擦/对比/撤销）保留在
                  image-editor 内待成熟后再开，但不给入口，避免用户点进半成品。 */}
            </View>
            <View className="flex flex-row gap-3">
              <Button className="flex-1 h-11 rounded-xl" onClick={() => handleSaveImageDirect()}>
                <Text className="block text-sm text-brand-foreground">以图片形式保存</Text>
              </Button>
              <Button className="flex-1 h-11 rounded-xl" variant="outline" disabled={loading} onClick={handleRecognizePaper}>
                <Text className="block text-sm">{loading ? '识别中…' : '识别文字'}</Text>
              </Button>
            </View>
            <Text className="block text-sm text-muted-foreground text-center mt-2">文字识别是可选增强，不影响先存图</Text>
            {paperOcrFailed ? (
              <View className="mt-2 flex flex-row items-center justify-center">
                <InlineHelpLink topic="input" label="识别不准怎么办" />
              </View>
            ) : null}
          </Card>
        ) : mode === 'split' ? (
          <>
            {/* ⭐ 新流程（思傅 2026-10-20 定）：选图 → 在题目卡片「＋裁剪题目」框出本题 → 对该裁剪图 OCR → 勾选段落入题干。
                整页识别降级为次要入口（不裁剪、直接看全页文字时用）。 */}
            <Card className="rounded-2xl border-border p-4 mb-4">
              <View className="flex flex-row items-center justify-between mb-3">
                <Text className="block text-sm font-semibold text-foreground">来源页</Text>
                <Text className="block text-xs text-muted-foreground">先选图，再到下方题目里「＋裁剪题目」</Text>
              </View>
              {!curPage ? (
                <View className="w-full h-40 border-2 border-dashed border-border rounded-xl flex items-center justify-center" onClick={() => void addBoardPages()}>
                  <View className="flex flex-col items-center">
                    <Text className="block text-sm text-muted-foreground">点击拍照 / 选择作业图片</Text>
                    <Text className="block text-xs text-muted-foreground mt-1">支持一次多选，再从图里逐题裁剪</Text>
                    {/* 思傅 2026-11-17：错题提取也能从资料库直接选 PDF / 图片 */}
                    <View
                      className="mt-2 rounded-lg border border-border px-3 py-1"
                      onClick={(e) => { e.stopPropagation(); setPickerForBoard(true); setPicker(true) }}
                    >
                      <Text className="block text-xs text-primary">从资料库选择文件</Text>
                    </View>
                  </View>
                </View>
              ) : (
                <>
                  {/* 来源图：点击 = 打开这张图并可编辑（思傅 2026-10-21 定）。
                      看大图（多页连续预览）保留为下方独立入口；「＋裁剪题目」仍在下方题目卡片。 */}
                  <View className="rounded-xl overflow-hidden bg-muted mb-2" style={{ height: 260, position: 'relative' }}>
                    <TaroImage
                      src={curPage.url}
                      mode="aspectFit"
                      style={{ width: '100%', height: '100%' }}
                      onClick={() => setPageEditImg({ pageIdx: activePage, url: curPage.url })}
                    />
                    <View
                      onClick={() => setPageEditImg({ pageIdx: activePage, url: curPage.url })}
                      style={{
                        position: 'absolute', right: 8, bottom: 8,
                        paddingLeft: 8, paddingRight: 8, paddingTop: 4, paddingBottom: 4, borderRadius: 999,
                        backgroundColor: 'rgba(0,0,0,0.55)',
                      }}
                    >
                      <Text style={{ color: '#fff', fontSize: 12 }}>编辑</Text>
                    </View>
                  </View>

                  {/* 多图切换条：当前选中页自动滚到视图水平正中（思傅 2026-11-29）。
                      ⛔ 微信 scroll-view 没有 scroll-into-view-alignment，用 scrollIntoView
                      只能「滚到可见」无法居中；这里用受控 scrollLeft 手算偏移（见 centerPageThumb）。 */}
                  <ScrollView
                    id="boardPageStrip"
                    scrollX
                    className="w-full"
                    style={{ whiteSpace: 'nowrap' }}
                    scrollLeft={boardScrollLeft}
                    scrollWithAnimation
                  >
                    <View className="flex flex-row items-center gap-2 py-1">
                      {boardPages.map((p, i) => (
                        <View
                          key={p.id}
                          id={`board-page-thumb-${i}`}
                          onClick={() => switchPage(i)}
                          style={{
                            width: 46, height: 46, borderRadius: 8, overflow: 'hidden', flexShrink: 0, position: 'relative',
                            border: `2px solid ${i === activePage ? BRAND : '#ece8e0'}`,
                          }}
                        >
                          <TaroImage src={p.url} mode="aspectFill" style={{ width: '100%', height: '100%' }} />
                          {p.ocr === 'busy' ? (
                            <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center' }}>
                              <Text style={{ fontSize: 8, color: '#fff' }}>识别中</Text>
                            </View>
                          ) : null}
                          {p.ocr === 'error' ? (
                            <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(16, 185, 129,0.75)', alignItems: 'center' }}>
                              <Text style={{ fontSize: 8, color: BRAND_FOREGROUND }}>识别失败</Text>
                            </View>
                          ) : null}
                        </View>
                      ))}
                      {/* P-070b：「＋」同时承接 Word 续加——不必再单独放一个「续加 Word 图」键 */}
                      <View
                        onClick={handleAddSource}
                        style={{
                          width: 46, height: 46, borderRadius: 8, flexShrink: 0,
                          border: '1px dashed #C9C2B8', display: 'flex', alignItems: 'center', justifyContent: 'center',
                        }}
                      >
                        <Text style={{ fontSize: 16, color: '#9A948A' }}>＋</Text>
                      </View>
                    </View>
                  </ScrollView>
                  <View className="flex flex-row items-center justify-between mt-2">
                    <Text className="block text-xs text-muted-foreground">点图片可编辑 · 共 {boardPages.length} 页</Text>
                    <View className="flex flex-row items-center gap-3">
                      <View
                        className="rounded-lg border border-border px-2 py-1"
                        onClick={() => Taro.previewImage({ urls: boardPages.map((p) => p.url), current: curPage.url })}
                      >
                        <Text className="block text-xs text-primary">看大图</Text>
                      </View>
                      {curPage.ocr === 'error' ? (
                        <View className="block text-xs" style={{ color: BRAND_TEXT }} onClick={() => void retryPageOcr(activePage)}>
                          重新识别本页
                        </View>
                      ) : null}
                      <View className="rounded-lg border border-border px-2 py-1" onClick={() => void addBoardPages()}>
                        <Text className="block text-xs text-primary">添加图片</Text>
                      </View>
                      <View
                        className="rounded-lg border border-border px-2 py-1"
                        onClick={() => { setPickerForBoard(true); setPicker(true) }}
                      >
                        <Text className="block text-xs text-primary">资料库</Text>
                      </View>
                    </View>
                  </View>

                  {/* OCR 诊断入口：识别异常时一键自查端口·侧车·引擎是否就绪（显眼样式，避免找不到） */}
                  <View
                    className="flex-row items-center justify-center mt-2 py-2 px-3 rounded-lg"
                    style={{
                      backgroundColor: 'rgba(16, 185, 129,0.08)',
                      borderWidth: 1,
                      borderColor: 'rgba(16, 185, 129, 0.25)',
                    }}
                    onClick={() => { if (!diagLoading) void handleDiagnose() }}
                  >
                    <Text
                      className="block text-xs"
                      style={{ color: diagLoading ? '#B08D84' : BRAND_TEXT, fontWeight: '500' }}
                    >
                      {diagLoading ? '诊断中…（约 30 秒）' : 'OCR 识别异常？点此「一键诊断」'}
                    </Text>
                  </View>
                  {curPage.ocr === 'error' ? (
                    <View className="mt-1 flex flex-row items-center justify-center">
                      <InlineHelpLink topic="input" label="识别不准怎么办" />
                    </View>
                  ) : null}

                </>
              )}
            </Card>

            {/* P-031：按题号提取 —— 输入题号 → 系统给候选框 → 逐题确认裁图（Q2=A 只存图片） */}
            <Card className="rounded-2xl border-border p-4 mb-4">
              <View className="flex flex-row items-center justify-between mb-2">
                <Text className="block text-sm font-semibold text-foreground">题号提取</Text>
                <Text className="block text-xs text-muted-foreground">只存图片，不写题干文字</Text>
              </View>
              <Text className="block text-xs text-muted-foreground mb-2">
                输入题号后点「定位」，系统会自动识别本页文字并算出每题候选框；定位不到的题会给整页框，由你手工圈定
              </Text>
              <View className="flex flex-row items-center gap-2 mb-2">
                <View className="px-3 py-1 rounded-lg border border-border" onClick={() => void addBoardPagesFromPdf()}>
                  <Text className="block text-xs text-primary">从 PDF 取页图</Text>
                </View>
                <View
                  className="px-3 py-1 rounded-lg border border-border"
                  onClick={() => { setPickerForBoard(true); setPicker(true) }}
                >
                  <Text className="block text-xs text-primary">从资料库选择</Text>
                </View>
              </View>
              <Text className="block text-xs text-muted-foreground mb-3">
                资料库里 PDF 生成页图、Word 提取内嵌图片（点上方「＋」续加）、图片直接作来源页；TXT 没有页图
              </Text>
              {/*
                思傅 2026-11-17 二修：这里只做展示与「回到顶部输入框」的快捷入口，
                真正打字在当前页顶部的常驻输入框（不弹层，能边看原图边输入）。
              */}
              {/* D-130：真输入框（原在页顶那张重复卡片里）。点了直接聚焦本框，
                  不再「滚回页顶再聚焦」——输入与「定位」在同一屏，少一次跳转。 */}
              {/* D-132：D-130 把输入框从页顶搬进这张靠下的卡片后，键盘避让没跟着搬——
                  `adjustPosition={false}` 关掉了原生上推，而 ScrollView 本身不随页面上推，
                  结果键盘一起来就把输入框整片盖住。这里补回 kb.reveal（量**包裹容器**的
                  位置，不是原生 input 自身），和页面其它三处输入框同一套做法。 */}
              <View
                id="seq-inline-input"
                className="mb-3"
                style={{
                  width: '100%', height: 44, borderRadius: 12,
                  border: `1px solid ${BRAND}`, backgroundColor: '#fff',
                  display: 'flex', flexDirection: 'row', alignItems: 'center',
                  paddingLeft: 12, paddingRight: 12, boxSizing: 'border-box',
                }}
                onClick={() => { setSeqTopFocus(true); kb.reveal('#seq-inline-input') }}
              >
                <Input
                  // P-067 / D-175：iOS 上 input 聚焦会切成非同层，受控 ScrollView 一滚，
                  // 原生光标就留在旧屏幕坐标、压到背景文字上（思傅复现）。同层渲染根治。
                  alwaysEmbed
                  // 聚焦属性只在 true 时下发：微信里 `focus={false}` 是「强制失焦」，
                  // 不是「不指定」（工程教训录 L29 / fce5703）。
                  {...(seqTopFocus ? { focus: true } : {})}
                  adjustPosition={false}
                  cursorSpacing={24}
                  style={{ flex: 1, width: '100%', height: 42, fontSize: 16, lineHeight: '42px', padding: 0, margin: 0, color: INK }}
                  value={seqInput}
                  placeholder="输入题号：如 3,5,8-12 或分节 一6,二5"
                  placeholderClass="text-muted-foreground"
                  onInput={handleSeqInput}
                  onFocus={() => { setSeqTopFocus(true); kb.reveal('#seq-inline-input') }}
                  onBlur={() => setSeqTopFocus(false)}
                  onConfirm={() => void handleLocateBySeq()}
                />
              </View>
              {seqInput ? (
                <Text className="block text-xs mb-2" style={{ color: BRAND_TEXT }}>当前题号：{seqInput}</Text>
              ) : null}
              <View className="flex flex-row items-center gap-2 mb-3">
                <View className="h-9 px-4 rounded-xl bg-muted flex items-center justify-center" onClick={() => void handleLocateBySeq()}>
                  <Text className="block text-xs font-medium" style={{ color: BRAND_TEXT }}>{seqBusy ? '识别中…' : '定位'}</Text>
                </View>
                <Text className="block text-xs text-muted-foreground">打完题号点「定位」，系统按本页文字算出每题候选框</Text>
              </View>
              {seqRows.length > 0 && !(curPage?.figures?.length) ? (
                <View className="flex flex-row items-center gap-2 mb-2">
                  <View
                    className="h-7 px-2 rounded-lg flex items-center justify-center"
                    style={{ backgroundColor: '#F4F1EA', opacity: figBusy ? 0.6 : 1 }}
                    onClick={() => { if (!figBusy) void handleFillFigures() }}
                  >
                    <Text className="block text-xs font-medium" style={{ color: BRAND_TEXT }}>
                      {figBusy ? '检测中…' : '补全图形'}
                    </Text>
                  </View>
                  <Text className="block text-xs" style={{ color: '#8A7F72' }}>
                    题里有几何图？把图也框进来（要等十几秒）
                  </Text>
                </View>
              ) : null}
              {seqRows.some((r) => !r.located) ? (
                <Text className="block text-xs leading-4 mb-2" style={{ color: '#8A7F72' }}>
                  {seqDetected.length
                    ? `本页 OCR 只认出题号 ${seqDetected.join('、')}；未列出的题号没被认出，可手工框或换清晰图重试`
                    : '本页没认出任何题号，可手工框，或换更清晰/正对拍摄的图'}
                </Text>
              ) : null}
              {seqRows.map((r, i) => (
                <View
                  key={`seq-${r.section || 'n'}-${r.label}-${i}`}
                  className="rounded-xl p-3 mb-2"
                  style={{ backgroundColor: '#fff', border: '1px solid #ece8e0' }}
                >
                  <View className="flex flex-row items-center justify-between mb-2">
                    <Text className="block text-xs font-medium text-foreground">
                      {r.section ? `（${r.section}）第 ${r.label} 题` : `第 ${r.label} 题`}
                    </Text>
                    <Text className="block text-xs" style={{ color: r.located ? BRAND_TEXT : '#B08D84' }}>
                      {r.located ? (r.answerRect ? '含解答区候选' : '无解答，只存题目区') : '未定位，请手工框'}
                    </Text>
                  </View>
                  <View className="flex flex-row gap-2">
                    <View
                      className="flex-1 rounded-lg border border-border px-2 py-2"
                      onClick={() => setSeqCropping({ idx: i, kind: 'stem' })}
                    >
                      <Text className="block text-xs text-center" style={{ color: r.stem ? BRAND_TEXT : INK }}>
                        {r.stem ? '✓ 题目图已裁（点击重裁）' : '裁题目图'}
                      </Text>
                    </View>
                    {r.answerRect || r.answer ? (
                      <View
                        className="flex-1 rounded-lg border border-border px-2 py-2"
                        onClick={() => setSeqCropping({ idx: i, kind: 'answer' })}
                      >
                        <Text className="block text-xs text-center" style={{ color: r.answer ? BRAND_TEXT : INK }}>
                          {r.answer ? '✓ 解答图已裁（点击重裁）' : '裁解答图'}
                        </Text>
                      </View>
                    ) : null}
                    {/* 思傅 2026-11-17：跨 2~3 栏 / 跨 2 页的题，一个框框不住 ⇒ 补裁一块追加到本题 */}
                    <View
                      className="flex-1 rounded-lg px-2 py-2"
                      style={{ border: `1px dashed ${BRAND}`, backgroundColor: '#FFF9F4' }}
                      onClick={() => setSeqCropping({ idx: i, kind: 'extra' })}
                    >
                      <Text className="block text-xs text-center" style={{ color: BRAND_TEXT }}>
                        ＋补一块{(r.extra && r.extra.length) ? `（已${r.extra.length}）` : ''}
                      </Text>
                    </View>
                  </View>
                  {r.stem || r.answer || (r.extra && r.extra.length) ? (
                    <View className="flex flex-row gap-2 mt-2" style={{ flexWrap: 'wrap' }}>
                      {r.stem ? (
                        <TaroImage
                          src={r.stem.url}
                          mode="aspectFit"
                          style={{ width: 72, height: 72, borderRadius: 6, backgroundColor: '#f6f2ea' }}
                        />
                      ) : null}
                      {/* 补充裁剪块：跨栏/跨页的另一段，和主图一起入库 */}
                      {(r.extra || []).map((ex, j) => (
                        <TaroImage
                          key={`ex-${j}`}
                          src={ex.url}
                          mode="aspectFit"
                          style={{ width: 72, height: 72, borderRadius: 6, backgroundColor: '#f6f2ea', border: `1px dashed ${BRAND}` }}
                        />
                      ))}
                      {r.answer ? (
                        <TaroImage
                          src={r.answer.url}
                          mode="aspectFit"
                          style={{ width: 72, height: 72, borderRadius: 6, backgroundColor: '#f6f2ea' }}
                        />
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ))}
              {/* 思傅 2026-11-17：「加入题目」放到按题号提取区最下方，逐题确认完再统一加入 */}
              {seqRows.length > 0 ? (
                <View
                  className="w-full h-11 rounded-xl flex items-center justify-center mt-1"
                  style={{ backgroundColor: BRAND, opacity: seqBusy ? 0.6 : 1 }}
                  onClick={() => { if (!seqBusy) handleSeqApply() }}
                >
                  <Text className="block text-sm font-medium" style={{ color: BRAND_FOREGROUND }}>
                    加入题目（{seqRows.filter((r) => r.stem).length}）
                  </Text>
                </View>
              ) : null}
            </Card>

            {/* 题目清单：每题 = 裁剪图 + 本题 OCR 段落 + 题干（① 裁剪 ② 识别 ③ 勾选入题干） */}
            <Card className="rounded-2xl border-border p-4 mb-4">
              <View className="flex flex-row items-center justify-between mb-2">
                <Text className="block text-sm font-semibold text-foreground">题目（{board.length} 题）</Text>
                <Text className="block text-xs text-muted-foreground">① 裁剪题目 ② 识别本题（可选）③ 勾选入题干 · 点图=打开编辑</Text>
              </View>
              {board.map((e, idx) => (
                <View key={e.id} id={`board-entry-${idx}`} className="rounded-xl p-3 mb-3" style={{ backgroundColor: '#fff', border: `1px solid ${cropEditor?.entryIdx === idx ? BRAND : '#ece8e0'}` }}>
                  <View className="flex flex-row items-center justify-between mb-2">
                    <View className="flex flex-row items-center gap-2">
                      <Text className="block text-xs font-medium text-foreground">第 {idx + 1} 题</Text>
                      {cropEditor?.entryIdx === idx ? (
                        <Text className="block text-xs" style={{ color: BRAND_TEXT }}>裁剪中…</Text>
                      ) : e.ocr === 'busy' ? (
                        <Text className="block text-xs" style={{ color: BRAND_TEXT }}>识别中…</Text>
                      ) : null}
                    </View>
                    <View className="flex flex-row items-center gap-3">
                      <View className="block text-xs text-muted-foreground" onClick={() => moveEntry(idx, -1)}>上移</View>
                      <View className="block text-xs text-muted-foreground" onClick={() => moveEntry(idx, 1)}>下移</View>
                      <View className="block text-xs" style={{ color: BRAND_TEXT }} onClick={() => removeEntry(idx)}>删除</View>
                    </View>
                  </View>

                  {/* ① 裁剪图组 + 裁剪入口 */}
                  <View className="flex flex-row items-center flex-wrap gap-2 mb-2">
                    {e.images.map((img, j) => (
                      <View key={j} style={{ width: 80, height: 80, borderRadius: 8, overflow: 'hidden', position: 'relative', border: `1px solid ${j === 0 ? BRAND : '#ece8e0'}` }}>
                        <TaroImage
                          src={img.url}
                          mode="aspectFill"
                          style={{ width: '100%', height: '100%' }}
                          onClick={() => setEditImg({ entryIdx: idx, imgIdx: j, url: img.url })}
                        />
                        <View
                          onClick={() => removeEntryImage(idx, j)}
                          style={{
                            position: 'absolute', top: 2, right: 2, width: 28, height: 28, borderRadius: 999,
                            backgroundColor: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                          }}
                        >
                          <Text style={{ color: '#fff', fontSize: 16, lineHeight: '16px' }}>×</Text>
                        </View>
                      </View>
                    ))}
                    {/* P-031：解答区裁剪图（与题目图同排展示，左下角标「解答」以免混淆） */}
                    {(e.answerImages ?? []).map((img, j) => (
                      <View
                        key={`ans-${j}`}
                        style={{ width: 80, height: 80, borderRadius: 8, overflow: 'hidden', position: 'relative', border: '1.5px solid #cfe3d8' }}
                      >
                        <TaroImage src={img.url} mode="aspectFill" style={{ width: '100%', height: '100%' }} />
                        <View
                          style={{
                            position: 'absolute', left: 0, bottom: 0, paddingLeft: 6, paddingRight: 6, paddingTop: 2, paddingBottom: 2,
                            borderTopRightRadius: 6, backgroundColor: 'rgba(0,0,0,0.62)',
                          }}
                        >
                          <Text style={{ color: '#fff', fontSize: 11, lineHeight: '14px' }}>解答图</Text>
                        </View>
                      </View>
                    ))}
                    {/*
                      D-082：一次裁剪 = 一道题。默认入口「＋新题」不往当前题里塞图，
                      跨页/跨栏属于同一道题时用「补图」；解答另走「裁答案」。
                    */}
                    <View
                      onClick={() => startCrop('new', 'stem')}
                      className="flex flex-col items-center justify-center"
                      style={{ width: 64, height: 64, borderRadius: 8, border: '1px dashed #C9C2B8' }}
                    >
                      <Text style={{ fontSize: 14, color: BRAND_TEXT, lineHeight: '16px' }}>＋</Text>
                      <Text className="block text-xs" style={{ color: BRAND_TEXT }}>新题</Text>
                    </View>
                    <View
                      onClick={() => startCrop(idx, 'extra')}
                      className="flex flex-col items-center justify-center"
                      style={{ width: 64, height: 64, borderRadius: 8, border: `1px solid ${BRAND}`, backgroundColor: '#FFF9F4' }}
                    >
                      <Text className="block text-xs" style={{ color: BRAND_TEXT }}>补图</Text>
                      <Text className="block text-xs" style={{ color: '#8A7F72' }}>同一题</Text>
                    </View>
                    <View
                      onClick={() => startCrop(idx, 'answer')}
                      className="flex flex-col items-center justify-center"
                      style={{ width: 64, height: 64, borderRadius: 8, border: `1px solid ${BRAND}`, backgroundColor: '#F4F9F6' }}
                    >
                      <Text className="block text-xs" style={{ color: BRAND_TEXT }}>裁答案</Text>
                      <Text className="block text-xs" style={{ color: '#8A7F72' }}>解答图</Text>
                    </View>
                  </View>

                  {/* ② 对裁剪出的题目图做 OCR（有图才出现；裁完会自动跑一次快速识别） */}
                  {e.images.length ? (
                    <View className="flex flex-row items-center gap-2 mb-2">
                      <View
                        className="flex-1 rounded-xl flex flex-col items-center justify-center py-2"
                        style={{
                          backgroundColor: '#FFF7F0',
                          border: '1px solid rgba(16, 185, 129, 0.25)',
                          opacity: e.ocr === 'busy' ? 0.5 : 1,
                        }}
                        onClick={() => {
                          if (e.ocr === 'busy') return
                          void runEntryOcr(idx, 'fast')
                        }}
                      >
                        <Text className="block text-xs font-medium" style={{ color: BRAND_TEXT }}>
                          {e.ocr === 'busy' && e.lastMode === 'fast' ? '识别中…' : '识别本题（快速）'}
                        </Text>
                      </View>
                      <View
                        className="flex-1 rounded-xl flex flex-col items-center justify-center py-2"
                        style={{ backgroundColor: BRAND, opacity: e.ocr === 'busy' ? 0.5 : 1 }}
                        onClick={() => {
                          if (e.ocr === 'busy') return
                          void runEntryOcr(idx, 'precise')
                        }}
                      >
                        <Text className="block text-xs font-medium text-brand-foreground">
                          {e.ocr === 'busy' && e.lastMode !== 'fast' ? '识别中…' : '识别本题（精准）'}
                        </Text>
                      </View>
                    </View>
                  ) : (
                    <Text className="block text-xs text-muted-foreground mb-2">
                      「＋新题」从当前来源页框一道题（多页连裁互不覆盖）；同一道题跨页/跨栏用「补图」，有解答用「裁答案」
                    </Text>
                  )}

                  {/* ③ 本题 OCR 段落：P-040/D-119 初始收起（文字是可选增强，不抢图片主位）；
                      D-136：识别成功即自动展开 + 滚到结果，用户自己再点「收起」才收起。
                      展开后功能不变：勾选 → 直接进本题题干（不经剪贴板中转）。 */}
                  {e.segments.length ? (
                    <View className="mb-2" id={`ocr-entry-result-${idx}`}>
                      <View
                        className="flex flex-row items-center justify-between py-1"
                        onClick={() => setExpandedOcrEntries((m) => ({ ...m, [idx]: !m[idx] }))}
                      >
                        <Text className="block text-sm text-muted-foreground">
                          {e.ocr === 'done' ? '已识别 · ' : ''}本题文字（{e.segments.length} 段，可选）· {expandedOcrEntries[idx] ? '收起' : '展开'}
                        </Text>
                      </View>
                      {expandedOcrEntries[idx] ? (
                        <View className="rounded-xl overflow-hidden" style={{ height: 200, border: '1px solid #ece8e0' }}>
                          <WrongqOcrPanel
                            segments={e.segments}
                            title="本题文字"
                            busy={e.ocr === 'busy'}
                            error={e.ocr === 'error' ? e.err : undefined}
                            saveLabel="加入题干"
                            onPasteToEntry={(t) => appendSegmentsToEntry(idx, t)}
                          />
                        </View>
                      ) : null}
                    </View>
                  ) : null}

                  <View className="bg-muted rounded-xl p-2" id={`ocr-entry-${idx}`}>
                    <Textarea
                      className="min-h-20 border-0 ring-0 focus-within:ring-0 rounded-lg"
                      onFocus={() => kb.reveal(`#ocr-entry-${idx}`)}
                      value={e.text}
                      placeholder="点上方段落的「加入题干」自动填入，也可手动输入 / 长按粘贴"
                      maxlength={-1}
                      // ⚠️ 必须当场 setState：下发的 value 只有等于原生文本，微信才不动光标
                      onInput={(ev) => setEntryText(idx, ev.detail.value)}
                    />
                  </View>
                  {/* P-014 / D-017：只提示、不拦截保存；整页 / 多小问 / 非题目文本
                      拿去搜答案会撞出「题干 A＋别人解析」的假 exact（20a M10/M11） */}
                  {e.text.trim() && !guardQuestionInput(e.text).ok ? (
                    <Text className="block text-xs mt-2" style={{ color: '#B45309' }}>
                      提示：{guardQuestionInput(e.text).message}
                    </Text>
                  ) : null}
                </View>
              ))}
              <View onClick={addEntry} className="w-full h-10 rounded-xl flex items-center justify-center" style={{ border: '1px dashed #C9C2B8' }}>
                <Text className="block text-xs text-primary">＋ 添加题目</Text>
              </View>

              {/* ⭐ 整页识别 = 次要入口（思傅 2026-10-21 要求移到「＋添加题目」下方）：
                  主流程是上方的「裁剪题目 → 识别本题 → 加入题干」——文字天然属于本题，不会图文分家；
                  只有不想裁剪、直接看全页文字时才用这里，存文字时务必选「·有图」的同一道题。 */}
              {curPage ? (
                <View className="w-full mt-3 pt-3" style={{ borderTopWidth: 0.5, borderTopColor: '#f0ece4', borderTopStyle: 'solid' }}>
                  <View className="flex flex-row items-center gap-2">
                    <View
                      className="flex-1 rounded-xl flex flex-col items-center justify-center py-2"
                      style={{
                        backgroundColor: '#FFF7F0',
                        border: '1px solid rgba(16, 185, 129, 0.25)',
                        opacity: boardBusy || curPage.ocr === 'busy' ? 0.5 : 1,
                      }}
                      onClick={() => {
                        if (boardBusy || curPage.ocr === 'busy') return
                        void runPageOcr(curPage, 'fast')
                      }}
                    >
                      <Text className="block text-xs font-medium" style={{ color: BRAND_TEXT }}>
                        {curPage.ocr === 'busy' && curPage.lastMode === 'fast' ? '整页快速识别中…' : '整页快速识别'}
                      </Text>
                    </View>
                    <View
                      className="flex-1 rounded-xl flex flex-col items-center justify-center py-2"
                      style={{
                        backgroundColor: BRAND,
                        opacity: boardBusy || curPage.ocr === 'busy' ? 0.5 : 1,
                      }}
                      onClick={() => {
                        if (boardBusy || curPage.ocr === 'busy') return
                        void runPageOcr(curPage, 'precise')
                      }}
                    >
                      <Text className="block text-xs font-medium text-brand-foreground">
                        {curPage.ocr === 'busy' && curPage.lastMode !== 'fast' ? '整页精准识别中…' : '整页精准识别'}
                      </Text>
                    </View>
                  </View>
                  <Text className="block text-xs text-muted-foreground mt-1">
                    次要入口：整页识别会把本页换成摆正后的图；文字请存入「·有图」的同一道题，避免图文分家
                  </Text>
                  {curPage.segments.length ? (
                    <View className="mt-2" id="page-ocr-result">
                      <View
                        className="flex flex-row items-center justify-between py-1"
                        onClick={() => setPageOcrExpanded((v) => !v)}
                      >
                        <Text className="block text-xs text-muted-foreground">
                          {curPage.ocr === 'done' ? '已识别 · ' : ''}整页文字（{curPage.segments.length} 段，可选）· {pageOcrExpanded ? '收起' : '展开'}
                        </Text>
                      </View>
                      {pageOcrExpanded ? (
                        <View className="rounded-xl overflow-hidden" style={{ height: 220, border: '1px solid #ece8e0' }}>
                          <WrongqOcrPanel
                            segments={curPage.segments}
                            title="整页文字"
                            pageLabel={`第 ${activePage + 1}/${boardPages.length} 页`}
                            busy={curPage.ocr === 'busy'}
                            error={curPage.err}
                            onPasteToEntry={handlePasteToEntry}
                          />
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ) : null}
            </Card>
          </>
        ) : mode === 'auto' ? (
          /* D-281 / P-122：「自动分题」页 —— 拍照/选图确认后直接分题，框 + 序号 + 单题操作 */
          <>
            {/* D-283 / P-124（多图/多页）：多页时显示页切换条（每页一个缩略图块，点选切到该页的框） */}
            {autoPages.length > 1 ? (
              <ScrollView scrollX className="w-full mb-2" style={{ whiteSpace: 'nowrap' }}>
                <View style={{ display: 'inline-flex', flexDirection: 'row', paddingTop: 4, paddingBottom: 4 }}>
                  {autoPages.map((_, i) => {
                    const isAct = i === autoActivePage
                    return (
                      <View
                        key={`auto-page-${i}`}
                        onClick={() => handleSwitchAutoPage(i)}
                        style={{
                          marginRight: 8,
                          paddingLeft: 12,
                          paddingRight: 12,
                          height: 32,
                          borderRadius: 10,
                          display: 'flex',
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: isAct ? BRAND : '#fff',
                          borderWidth: 1,
                          borderStyle: 'solid',
                          borderColor: isAct ? BRAND : '#ece8e0',
                        }}
                      >
                        <Text
                          className="block text-xs whitespace-nowrap"
                          style={{ color: isAct ? BRAND_FOREGROUND : BRAND_TEXT, fontWeight: isAct ? 600 : 400 }}
                        >
                          第 {i + 1} 页
                        </Text>
                      </View>
                    )
                  })}
                </View>
              </ScrollView>
            ) : null}
            <AutoSplitBoard
              imageSrc={autoImage}
              page={autoPage}
              pageIndex={autoActivePage}
              groups={autoPage ? autoPageGroups : []}
              groupNumbers={autoGroupNumbers}
              activeGroup={autoGroupIdx}
              busy={autoSplitting}
              hasDrafts={drafts.length > 0}
              textHidden={autoAllGroups.length > 0}
              activeAllSelected={autoActiveAllSelected}
              onPick={() => {
                void chooseImage('auto')
              }}
              onEditImage={() => {
                if (autoImage) setEditor({ slot: 'auto', src: autoImage })
                else void chooseImage('auto')
              }}
              onReload={() => {
                void runAutoSplit()
              }}
              onSelectGroup={handleAutoSelectGroup}
              onAction={(action, gi) => {
                void handleAutoAction(action, gi)
              }}
              onAdjustBox={handleAutoAdjustBox}
              onAddBox={handleAutoAddBox}
              figures={autoBoardFigures}
              onAddFigure={(gi, box) => {
                void handleAutoAddFigure(gi, box)
              }}
              onAdjustFigure={handleAutoAdjustFigure}
              onRemoveFigure={handleAutoRemoveFigure}
            />
            {autoAllGroups.length > 0 ? (
              <Text className="block text-xs text-muted-foreground mt-2 mb-2">
                已按框自动分题：点「存入收件箱」把每题框内图片存为一道题；识别文字随题保存、不在此展示，详情页点图片「识别」可直接查看
              </Text>
            ) : null}
          </>
        ) : (
          <Card className="rounded-2xl border-border p-4 mb-4">
            <Text className="block text-xs text-muted-foreground mb-3">
              支持 PDF / Word(.docx) / TXT：先「导入」文档，再「识别题目」；识别结果自行确认后，自选是否存入收件箱
            </Text>
            {/* 页数上限提醒（2026-10-31）：PDF 链路固定走 PP-StructureV3（paddle），单页约 26 秒，
                受 300s 任务时长与 OCR_PDF_MAX_*_PAGES 双重约束，超出的页会被截断且不报错——
                用户不提前知道就会以为"识别漏了"。文字层不耗 OCR，额度 50 页；扫描页额度 8 页。 */}
            <Text className="block text-xs text-muted-foreground mb-3">
              PDF 页数上限：有文字层的页最多 50 页（直接读文字，很快）；扫描页需逐页识别，约 26 秒/页，最多处理前 8 页，超出部分不会识别
            </Text>
            {docName ? (
              <View className="w-full bg-muted rounded-xl px-4 py-4 mb-3" onClick={chooseDocFile}>
                <Text className="block text-sm text-primary break-all">{docName}</Text>
                <Text className="block text-xs text-muted-foreground mt-1">
                  {docUrl ? '已导入 ✓ 可点「识别题目」' : docFile ? '已选择，点「导入」上传' : ''}
                </Text>
              </View>
            ) : (
              <View className="w-full h-28 border-2 border-dashed border-border rounded-xl flex items-center justify-center mb-3" onClick={chooseDocFile}>
                <Text className="block text-sm text-muted-foreground">点击选择文档文件（PDF/Word/TXT）</Text>
              </View>
            )}
            <View className="flex flex-row items-center gap-2">
              <Button
                className="flex-1 h-11 rounded-xl"
                variant="outline"
                disabled={docImporting || !docFile}
                onClick={handleImportDoc}
              >
                <Text className="block text-sm">{docImporting ? '导入中…' : docUrl ? '重新导入' : '导入'}</Text>
              </Button>
              <Button className="flex-1 h-11 rounded-xl" disabled={loading || !docUrl} onClick={handleRecognizeDoc}>
                <Text className="block text-sm">{loading ? '识别中…' : '识别题目'}</Text>
              </Button>
            </View>
            {/* #112 置灰原因动态提示：原来「识别题目」灰着没有任何说明，用户找不到入口 */}
            {!docUrl ? (
              <Text className="block text-xs text-muted-foreground mt-2 text-center">
                {docFile ? '已选择文件：请先点「导入」上传，再点「识别题目」' : '请先选择文档文件（或从资料库选择），点「导入」后再识别题目'}
              </Text>
            ) : null}
            {docError ? (
              <View className="mt-2 rounded-xl border border-border px-3 py-2">
                <Text className="block text-xs leading-5 text-foreground">{docError}</Text>
                <InlineHelpLink topic="import-doc" label="支持哪些文件、怎么导入" />
              </View>
            ) : null}
            <View className="flex items-center justify-center mt-3" onClick={() => { setPickerForBoard(false); setPicker(true) }}>
              <Text className="block text-xs text-primary rounded-lg border border-border px-3 py-1">从资料库选择文档</Text>
            </View>
          </Card>
        )}

        {/* #150 暂停：以下两块（改框编辑器 / 选择粘贴面板）属「双图自动识别」链路，
            人工辅助流程已替代为主入口；代码保留，待后期检测效果达标后恢复渲染。
            因 split 模式不再设置 showEditor/pageText，这两块当前不会出现。 */}
        {mode === 'split' && drafts.length > 0 && showEditor && (questionUrl || questionImage) ? (
          <WrongqBoxEditor
            visible
            imageSrc={questionUrl || questionImage}
            page={pageSize}
            items={editorItems}
            busy={recropBusy}
            onPreview={handleBoxPreview}
            onCommit={(id, box) => void handleBoxCommit(id, box)}
            onDelete={handleBoxDelete}
            onClose={() => setShowEditor(false)}
          />
        ) : null}

        {/* P3：全页 OCR 文本面板（选择粘贴 / 导出所选；与改框编辑器互补） */}
        {mode === 'split' && pageText.length > 0 ? (
          <WrongqTextPanel
            visible
            segments={pageText}
            drafts={textPanelDrafts}
            busy={textBusy || saving || exporting}
            onPaste={handleTextPaste}
            onExportSelected={(t) => void handleExportSelected(t)}
          />
        ) : null}

        {loading && (
          <View className="space-y-3">
            <Skeleton className="h-32 w-full rounded-2xl" />
            <Skeleton className="h-32 w-full rounded-2xl" />
          </View>
        )}

        {unmatched.length > 0 && (
          <Card className="rounded-2xl border-border p-3 mb-3 bg-amber-50 border-amber-200">
            <Text className="block text-xs text-amber-700">有 {unmatched.length} 道题目还没填答案，保存后可在详情页用「资料库搜题」找参考</Text>
          </Card>
        )}

        {/* D-285：自动分题有框时不再展示/核对 OCR 文字卡片（按框裁图入库，文字隐藏随题保存） */}
        {drafts.length > 0 && !(mode === 'auto' && autoAllGroups.length > 0) && (
          <>
            <View className="mb-3 flex flex-row items-center justify-between" id="recognition-results">
              <Text className="block text-sm font-semibold text-foreground">
                识别结果（{drafts.length} 题，已选 {drafts.filter(isDraftSelected).length} 题）
              </Text>
              {mode === 'split' && !showEditor && (questionUrl || questionImage) ? (
                <View className="rounded-lg border border-border px-2 py-1" onClick={() => setShowEditor(true)}>
                  <Text className="block text-xs text-primary">校对圈定范围</Text>
                </View>
              ) : null}
            </View>
            <Text className="block text-xs text-muted-foreground mb-2">
              序号按文档印刷题号匹配（无题号时按列表顺序）；导出 Word 不受勾选影响，仍为全部 {drafts.length} 题
            </Text>

            {/* #109 序号快选：题号 = 列表显示顺序「第 N 题」，支持 3,5,8-12 */}
            <View className="flex flex-row items-center gap-2 mb-3" style={{ flexWrap: 'wrap' }}>
              {/* 同「按题号提取」：原生 input 默认宽度按整行解析，必须显式约束，否则文字压到右侧按钮上 */}
              {/* D-132：同一类键盘遮挡（这里在 ScrollView 更下方）。原生 adjustPosition
                  只推页面、推不动 ScrollView，统一接 kb.reveal。 */}
              <View
                id="seq-quick-input"
                style={{
                  flex: '1 1 120px', minWidth: 0, height: 36, borderRadius: 12,
                  border: '1px solid #ece8e0', backgroundColor: '#fff',
                  display: 'flex', flexDirection: 'row', alignItems: 'center',
                  paddingLeft: 12, paddingRight: 12, overflow: 'hidden',
                }}
              >
                <Input
                  style={{ width: '100%', height: 34, minHeight: 34, fontSize: 14, lineHeight: '34px', padding: 0, margin: 0, color: INK }}
                  value={seqInput}
                  placeholder="如 3,5,8-12"
                  placeholderClass="text-muted-foreground"
                  onInput={(e) => setSeqInput(e.detail.value)}
                  onFocus={() => kb.reveal('#seq-quick-input')}
                  onConfirm={() => applySeqSelection()}
                />
              </View>
              <View className="h-9 px-3 rounded-xl bg-muted flex items-center justify-center" onClick={() => applySeqSelection()}>
                <Text className="block text-xs font-medium" style={{ color: BRAND_TEXT }}>应用</Text>
              </View>
              <View className="h-9 px-3 rounded-xl bg-muted flex items-center justify-center" onClick={selectAllDrafts}>
                <Text className="block text-xs text-primary">全选</Text>
              </View>
              <View className="h-9 px-3 rounded-xl bg-muted flex items-center justify-center" onClick={clearDraftSelection}>
                <Text className="block text-xs text-primary">清空</Text>
              </View>
              <View className="h-9 px-3 rounded-xl bg-muted flex items-center justify-center" onClick={invertDraftSelection}>
                <Text className="block text-xs text-primary">反选</Text>
              </View>
              {/* 思傅 2026-10-26：勾选 ≥2 题（相同学科）可合并为一题 */}
              {drafts.filter(isDraftSelected).length >= 2 && (
                <View className="h-9 px-3 rounded-xl bg-muted flex items-center justify-center" onClick={mergeSelectedDrafts}>
                  <Text className="block text-xs text-primary">合并</Text>
                </View>
              )}
            </View>
            {drafts.map((d, idx) => (
              <Card key={idx} className="rounded-2xl border-border p-4 mb-3" style={autoCardStyle(idx)}>
                <View className="flex flex-row items-center justify-between mb-3">
                  <View className="flex flex-row items-center gap-2">
                    {/* #109：勾选存入收件箱（父题勾选联动子题）；负 margin 保持与原文字对齐 */}
                    <View
                      onClick={() => toggleDraftSelected(idx)}
                      style={{ padding: 6, marginLeft: -6, marginTop: -6, marginBottom: -6 }}
                      className="flex items-center justify-center"
                    >
                      <CheckDot checked={isDraftSelected(d)} />
                    </View>
                    {autoBoxLabel(idx) ? (
                      <Text className="block text-xs font-medium" style={{ color: BRAND_TEXT }}>{autoBoxLabel(idx)}</Text>
                    ) : null}
                    <Text className="block text-xs text-muted-foreground">第 {idx + 1} 题</Text>
                    {d.question_label ? (
                      <Text className="block text-xs" style={{ color: BRAND_TEXT }}>{d.question_label}</Text>
                    ) : null}
                    {d.level === 2 ? (
                      <Text className="block text-xs" style={{ color: BRAND_TEXT }}>小题（已含大题题干）</Text>
                    ) : null}
                  </View>
                  <View className="flex flex-row gap-3">
                    <Picker
                      mode="selector"
                      range={subjects}
                      rangeKey="name"
                      value={subjectIndex(d.subject_id)}
                      onChange={(e) => updateDraft(idx, { subject_id: subjects[Number(e.detail.value)]?.id || d.subject_id })}
                    >
                      <View className="rounded-lg border border-border px-2 py-1">
                        <Text className="block text-xs text-primary">{subjectName(d.subject_id)}</Text>
                      </View>
                    </Picker>
                    <View className="block text-xs text-muted-foreground" onClick={() => removeDraft(idx)}>删除</View>
                  </View>
                </View>

                <View className="bg-muted rounded-xl p-3 mb-2" id={`ocr-q-${idx}`}>
                  <Textarea
                    className="min-h-24 border-0 ring-0 focus-within:ring-0 rounded-lg"
                    onFocus={() => kb.reveal(`#ocr-q-${idx}`)}
                    value={d.question_content}
                    placeholder="题目内容（可手动修改）"
                    maxlength={-1}
                    // 同上：实时同步 state
                    onInput={(e) => updateDraft(idx, { question_content: e.detail.value })}
                  />
                </View>

                {d.wrong_answer ? (
                  <Text className="block text-xs text-muted-foreground mb-2 line-through">原错答：{d.wrong_answer}</Text>
                ) : null}

                <View className="rounded-xl p-3 mb-1 border" id={`ocr-a-${idx}`} style={{ borderColor: 'rgba(16, 185, 129,0.25)', backgroundColor: 'rgba(16, 185, 129, 0.08)' }}>
                  <Textarea
                    className="min-h-20 border-0 ring-0 focus-within:ring-0 rounded-lg"
                    onFocus={() => kb.reveal(`#ocr-a-${idx}`)}
                    value={d.answer_content}
                    placeholder="正确答案（可手动修改；留空也没关系）"
                    maxlength={-1}
                    // 同上：实时同步 state
                    onInput={(e) => updateDraft(idx, { answer_content: e.detail.value, has_answer: !!e.detail.value })}
                  />
                </View>
              </Card>
            ))}
          </>
        )}
      </View>

      {drafts.length > 0 && mode !== 'split' && (
        <View style={{
          position: 'fixed', bottom: 0, left: 0, right: 0,
          display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '12px',
          paddingTop: '12px', paddingLeft: '16px', paddingRight: '16px',
          // D-144：贴底操作条避开 iPhone 安全区；安卓恒 12px（safeArea.bottom===windowHeight）
          paddingBottom: `${bottomBarPadding()}px`,
          backgroundColor: '#fff', borderTop: '1px solid #ece8e0', zIndex: 100,
        }}
        >
          <Text className="block text-xs text-muted-foreground shrink-0">
            已选 {drafts.filter(isDraftSelected).length}/{drafts.length} 题
          </Text>
          {!(mode === 'auto' && autoAllGroups.length > 0) ? (
            <Button
              className="flex-1 h-11 rounded-xl"
              variant="outline"
              disabled={exporting || saving}
              onClick={handleExportDocx}
            >
              <Text className="block text-sm">{exporting ? '生成中…' : '导出 Word'}</Text>
            </Button>
          ) : null}
          <Button
            className="flex-1 h-11 rounded-xl"
            disabled={saving || !drafts.some(isDraftSelected)}
            onClick={handleSave}
          >
            <Text className="block text-sm">
              {saving ? '保存中…' : `存入收件箱（${drafts.filter(isDraftSelected).length}）`}
            </Text>
          </Button>
        </View>
      )}

      {/* #150 人工整理：粘贴栏底部操作条（有内容才出现）：入库 / Word / 打印 */}
      {mode === 'split' && board.some((e) => e.text.trim() || e.images.length) ? (
        <View style={{
          position: 'fixed', bottom: 0, left: 0, right: 0,
          display: 'flex', flexDirection: 'column', gap: 8,
          paddingTop: '12px', paddingLeft: '16px', paddingRight: '16px',
          // D-144：贴底操作条避开 iPhone 安全区；安卓恒 12px（safeArea.bottom===windowHeight）
          paddingBottom: `${bottomBarPadding()}px`,
          backgroundColor: '#fff', borderTop: '1px solid #ece8e0', zIndex: 100,
        }}
        >
          <View className="flex flex-row items-center gap-3">
            <Text className="block text-xs text-muted-foreground shrink-0">共 {board.length} 题</Text>
            <Button
              className="flex-1 h-11 rounded-xl"
              disabled={saving || exporting}
              onClick={handleBoardSave}
            >
              <Text className="block text-sm">{saving ? '保存中…' : '存入收件箱'}</Text>
            </Button>
          </View>
          <View className="flex flex-row items-center gap-3">
            <Button
              className="flex-1 h-9 rounded-xl"
              variant="outline"
              disabled={exporting || saving}
              onClick={handleBoardExport}
            >
              <Text className="block text-xs">{exporting ? '生成中…' : '导出 Word'}</Text>
            </Button>
            <Button
              className="flex-1 h-9 rounded-xl"
              variant="outline"
              disabled={exporting || saving}
              onClick={handleBoardPrint}
            >
              <Text className="block text-xs">打印</Text>
            </Button>
          </View>
        </View>
      ) : null}

      {/* #150 OCR 诊断结果弹层 */}
      {(diagText !== null || diagError !== null) ? (
        <View style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          backgroundColor: 'rgba(0,0,0,0.5)', zIndex: 200,
          display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: 16,
        }}
          onClick={() => { setDiagText(null); setDiagError(null) }}
        >
          <View
            style={{
              backgroundColor: '#fff', borderRadius: 12, maxHeight: '80vh',
              display: 'flex', flexDirection: 'column', overflow: 'hidden',
            }}
            onClick={(e) => { e?.stopPropagation?.() }}
          >
            <View style={{ padding: '12px 16px', borderBottom: '1px solid #ece8e0' }}>
              <Text className="block text-sm font-medium">OCR 诊断结果</Text>
            </View>
            <ScrollView scrollY style={{ flex: 1, minHeight: 0, padding: 16, fontSize: 12, lineHeight: '1.7' }}>
              {diagError ? (
                <Text style={{ color: BRAND_TEXT }}>{diagError}</Text>
              ) : (
                <Text style={{ whiteSpace: 'pre-wrap', color: '#333', fontSize: 12 }}>{diagText}</Text>
              )}
            </ScrollView>
            <View style={{ padding: 12, borderTop: '1px solid #ece8e0' }}>
              <Button className="h-9 rounded-xl" variant="outline" onClick={() => { setDiagText(null); setDiagError(null) }}>
                <Text className="block text-xs">关闭</Text>
              </Button>
            </View>
          </View>
        </View>
      ) : null}

      <ImageEditor
        visible={!!editor}
        src={editor?.src || ''}
        autoAction={editor?.autoAction || null}
        // D-288 / P-129：只有快速录入的整图编辑器给功能切换条（裁剪/题图精修等其它用途不传）。
        // D-294：自动分题页「裁剪原图」进编辑器不再带切换条（否则像退回录入界面），确认后重跑当前页分题留在自动分题。
        flowMode={editor && editor.slot === 'paper'
          ? { value: editor.slot, onChange: (next, path) => { void handleFlowModeChange(next, path) } }
          : undefined}
        // 思傅 2026-11-01：这个编辑器里只需要一个出口。
        // ① 工具栏那只「保存图片」是「存进最近题目」，与主按钮的两个「保存」并排出现，
        //    实测中我本人就在这里点错过（点了它以为图会回传，结果页面停在编辑器）；
        //    页面上本来就有「以图片形式保存」的入口，不依赖这只按钮。
        // ② 底部的默认文案「保存并替换原图」与该动作完全不符：handleEditorConfirm
        //    只是把图回填到 slot（不落库、也没有原图可替换），所以改成「用这张图」。
        enableSaveToInbox={false}
        confirmText="用这张图"
        onCancel={() => setEditor(null)}
        onConfirm={handleEditorConfirm}
      />

      {/* #150 人工整理：页内裁剪编辑器（只裁不处理，结果入粘贴栏题目） */}
      {/* P-031 按题号提取：把系统候选框预置进裁剪器，用户确认/微调后才出图（Q3=B / Q4=C） */}
      {seqCropping && seqCropRow ? (
        <ImageEditor
          visible
          cropOnly
          src={curPage?.url || ''}
          initialCrop={
            seqCropping.kind === 'stem'
              ? seqCropInitialRect(seqCropRow.stemRect)
              // 'extra'（跨栏/跨页补块）不从原题框起步：要在整页上另框一块，给满页更省事
              : seqCropping.kind === 'extra'
                ? undefined
                : seqCropInitialRect(seqCropRow.answerRect ?? seqCropRow.stemRect)
          }
          cropKey={`p031-${seqCropRow.label}-${seqCropping.kind}-${(seqCropRow.extra || []).length}`}
          confirmText="用这张图"
          cropTargetLabel={`第 ${seqCropRow.label} 题 · ${seqCropping.kind === 'stem' ? '题目区' : seqCropping.kind === 'extra' ? '补充块（跨栏/跨页）' : '解答区'}`}
          enableSaveToInbox={false}
          highResCrop
          onConfirm={(p) => void handleSeqCropConfirm(p)}
          onConfirmUploaded={(r) => void handleSeqCropConfirm(r)}
          onCancel={() => setSeqCropping(null)}
        />
      ) : null}

      {cropEditor ? (
        <ImageEditor
          visible
          cropOnly
          src={cropEditor.src}
          cropKey={`manual-${cropEditor.entryIdx}-${cropEditor.kind}-${cropEditor.src}`}
          confirmText={cropEditor.kind === 'answer' ? '裁剪答案' : '裁剪入题'}
          cropTargetLabel={cropEditor.entryIdx < 0
            ? '这张图将作为一道新题'
            : cropEditor.kind === 'answer'
              ? `解答图将存入：第 ${cropEditor.entryIdx + 1} 题`
              : `题目图将补进：第 ${cropEditor.entryIdx + 1} 题`}
          enableSaveToInbox={false}
          highResCrop
          onConfirm={(p) => void handleCropConfirm(p)}
          onConfirmUploaded={(r) => void handleCropConfirm(r)}
          onCancel={() => setCropEditor(null)}
        />
      ) : null}

      {/* 题目卡点开已裁剪的图 → 全功能编辑器（思傅 2026-10-21：裁剪/旋转/灰度/高清）。
          点「保存并替换原图」原位替换该题这张图（handleEntryImgEdited），不新建条目。 */}
      {editImg ? (
        <ImageEditor
          visible
          src={editImg.url}
          enableSaveToInbox={false}
          confirmText="保存并替换原图"
          onCancel={() => setEditImg(null)}
          onConfirm={(p) => void handleEntryImgEdited(p)}
          // P-073 / S1b：后端成品已入库 ⇒ 直接复用 key，不再二次上传
          onConfirmUploaded={(r) => void handleEntryImgEdited(r)}
        />
      ) : null}

      {/* 来源页点开图片 → 全功能编辑器（思傅 2026-10-21）：裁剪/旋转/灰度/高清，
          点「保存并替换原图」原位替换该来源页（handlePageImgEdited），不新建条目。 */}
      {/* D-283 / P-124：自动分题「调整题图」= 用完整 ImageEditor（裁剪/旋转/灰度/高清）精修本题图，
          确认后写回该组题目题图（未存入前不落库；存入收件箱时随题一起保存）。 */}
      {autoEditImg ? (
        <ImageEditor
          visible
          src={autoEditImg.url}
          enableSaveToInbox={false}
          confirmText="用这张图"
          onCancel={() => setAutoEditImg(null)}
          onConfirm={(p) => void handleAutoEditConfirm(p)}
          // P-073 / S1b：后端成品已入库 ⇒ 直接复用 key，不再二次上传
          onConfirmUploaded={(r) => void handleAutoEditConfirm(r)}
        />
      ) : null}

      {pageEditImg ? (
        <ImageEditor
          visible
          src={pageEditImg.url}
          enableSaveToInbox={false}
          confirmText="保存并替换原图"
          onCancel={() => setPageEditImg(null)}
          onConfirm={(p) => void handlePageImgEdited(p)}
          // P-073 / S1b：后端成品已入库 ⇒ 直接复用 key，不再二次上传
          onConfirmUploaded={(r) => void handlePageImgEdited(r)}
        />
      ) : null}

      <MaterialPicker
        visible={picker}
        title={pickerForBoard ? '从资料库选择来源文件' : '从资料库选择文档'}
        onClose={() => setPicker(false)}
        onSelect={(d) => {
          setPicker(false)
          if (pickerForBoard) void addBoardPagesFromLibraryDoc(d)
          else handleSelectDoc(d)
        }}
      />
    </ScrollView>
  )
}

function ImgActionBtn({ icon: Icon, label, onClick }: { icon?: any; label: string; onClick: () => void }) {
  return (
    <View className="flex-1 flex flex-row items-center justify-center gap-1 bg-muted rounded-lg py-2" onClick={onClick}>
      {Icon ? <Icon size={14} color={INK} /> : null}
      <Text className="block text-xs text-primary">{label}</Text>
    </View>
  )
}
