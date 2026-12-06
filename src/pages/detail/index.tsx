import { View, Text, Picker, Image, RichText } from '@tarojs/components'
import { KeyboardScrollView } from '@/components/ui/keyboard-scroll-view'
import Taro, { useRouter } from '@tarojs/taro'
import { useState, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import {
  fetchTimelineDetail, fetchSubjects, updateQuestion, updateTimeline, exportDocument,
  addToReviewBook, removeFromReviewBook, deleteTimeline,
  fetchSimilar, markReviewed, uploadImage, ocrPage, warmupQuiet,
  type Subject, type TimelineItem, type PageTextSegment, type CropUploaded,
} from '@/services/api'
import { cacheGet, cacheSet } from '@/services/cache'
import ImageEditor, { PRINT_MAX_SIDE } from '@/components/image-editor'
import { logImageEntry } from '@/lib/image-entry-log'
import WrongqOcrPanel from '@/components/wrongq-ocr-panel'
import AnswerEditor from '@/components/answer-editor'
import AnswerSolutionEditor from '@/components/answer-solution-editor'
import MathSymbolBar from '@/components/math-symbol-bar'
import MathSymbolDock from '@/components/math-symbol-dock'
import { latexToReadable, readableToLatex } from '@/utils/latex'
import { splitAnswerSolution, joinAnswerSolution } from '@/utils/answer-merge'
import { useCaret } from '@/utils/use-caret'
import { questionRichHtml, removeFigureMarker } from '@/lib/question-inline-figure'
import { confirmDelete } from '@/lib/use-selection'
import { HelpEntry } from '@/components/help-entry'
import { useKeyboardAvoid } from '@/lib/use-keyboard-avoid'
// D-144：贴底固定条要让开 iOS 安全区（Home Indicator / 圆角），安卓上恒为 0
import { bottomBarPadding, getSafeAreaInsets } from '@/lib/safe-area'
import { getSubjectColor, formatTime, truncate, type SimilarItem, type ReviewPlan, type QuestionInlineFigure } from '@/types'
import { openStorageFile } from '@/services/net'
import { BRAND, BRAND_TEXT, BRAND_FOREGROUND, DANGER } from '@/lib/theme'
import { guardPrivacy } from '@/utils/privacy'
import { useFontScaleClass } from '@/services/font-scale'

/**
 * 复习排程计划**由后端现算**（GET /api/timeline/:id 返回 review_plan）。
 *
 * 为什么删掉这里原本的 computePlan：
 *   它按 `created_at + 累计间隔` 在本地算了一份"艾宾浩斯计划"，与后端各算一遍，
 *   基准（创建时间而非上次复习）和档位都不同 ⇒ 两端显示必然打架，改规则要改两处。
 *   C4 改造后档位真相在后端（timeline/review.ts），前端只负责展示。
 */

/**
 * 「下次什么时候复习」文案。
 * 不直接显示日期：孩子/家长关心的是「还有几天」，日期只在括号里做参照。
 */
function planTextOf(plan: ReviewPlan | null): string {
  if (!plan) return ''
  // P-035：档数跟随用户设置（2 快节奏 / 5 标准），不再写死「五档」
  if (plan.completed) return `${plan.total_stages} 档已走完`
  if (plan.status === 'graduated') return `${plan.total_stages} 档已走完`
  if (!plan.next_review_at) return '未排程'
  const d = new Date(plan.next_review_at)
  const days = plan.days_until_due ?? 0
  if (days <= 0) return `今天该复习（${d.getMonth() + 1}/${d.getDate()}）`
  return `${days} 天后（${d.getMonth() + 1}/${d.getDate()}）`
}

/** P-034：题干内嵌图视图态，_url 是刚上传还没落库的临时签名 URL（落库前剥掉） */
type InlineFigView = QuestionInlineFigure & { _url?: string }

export default function DetailPage() {
  const fontClass = useFontScaleClass()
  const router = useRouter()
  const id = router.params.id || ''
  const [item, setItem] = useState<TimelineItem | null>(null)
  const [subjects, setSubjects] = useState<Subject[]>([])
  const [subjectId, setSubjectId] = useState('')
  const [qContent, setQContent] = useState('')
  /**
   * 答案 + 解题过程合并后的编辑文本（可读形式，非 LaTeX）（思傅 2026-10-26）
   *
   * 为什么合并成一个框：
   *   ① 家长写题解本来就是「答案写完接着写过程」，两个框各有一套预览态/保存按钮，
   *      很容易在有未提交编辑时点底部「保存修改」，结果写进库的是旧值（存不上）；
   *   ② 答案框原先没设 maxlength，微信 textarea 默认 140 字截断，长答案被静默吞掉。
   * 库里仍是 content.answer / content.solution 两个字段：保存时按「解析：」小标题切回去，
   * 导出 Word/PDF 的「正确答案」「解析」两段标题不受影响。
   */
  const [answerDraft, setAnswerDraft] = useState('')
  /**
   * 键盘避让（思傅 2026-11-02：手机弹出输入法后「答案与解题过程」被整片盖住）。
   *
   * 本页内容是 ScrollView 内部滚动（`h-full`），微信 textarea 的 `adjustPosition`
   * 只上推**页面**、对 scroll-view 无效 ⇒ 靠近底部的输入框必然被键盘遮挡。
   * 这里改成：聚焦时量一次位置，把越界高度加进 scrollTop，并给内容留出键盘等高的底部空白
   * （否则滚到底也差一截）。详见 lib/use-keyboard-avoid.ts。
   *
   * `128` = 原本的 `pb-32`（128px），保留它再加键盘高度。
   */
  const kb = useKeyboardAvoid(128)
  /**
   * 输入的**实时真相**（思傅 2026-10-31 第十轮，见 工程教训录 L29）
   *
   * 为什么打字时不能 setState：
   *   Taro 对表单元素有 `isFormElement && i === 'value'` 这条无条件规则 —— 组件只要
   *   发生一次 commit，`value` 就一定进 setData；而微信 textarea 是原生组件，页面
   *   setData 时它会按虚拟 DOM 的 `value` 重新应用文本、**光标落到末尾**。
   *   ⇒ 在 onInput 里 setState = 每打一个字把光标重置一次。这是**页面**的行为，
   *     改输入框组件永远治不到（前九轮全栽在这里）。
   *
   * 所以：打字期间只写 ref（不触发任何渲染、不产生任何 setData），
   * 到**失焦 / 程序化写入（插符号、识别回填、采纳搜题）/ 保存**时才同步进 state。
   * state 仍然保留，负责预览、导出、保存这些"需要值"的地方。
   */
  const qDraftRef = useRef('')
  const aDraftRef = useRef('')
  const [saving, setSaving] = useState(false)
  const [mastered, setMastered] = useState(false)
  // P2-18 复习计划
  const [plan, setPlan] = useState<ReviewPlan | null>(null)
  const [reviewing, setReviewing] = useState(false)
  // P2-17 相似题
  const [similar, setSimilar] = useState<SimilarItem[]>([])
  const [similarOpen, setSimilarOpen] = useState(false)
  const [similarLoading, setSimilarLoading] = useState(false)
  // 题面图操作（思傅 2026-10-21：详情页支持对图片做模式转换/裁剪/旋转/黑白/高清 + 文字识别）
  const [editorImg, setEditorImg] = useState('')           // 正在编辑的图片签名 URL
  /**
   * D-165：编辑目标区。题面图与解答图共用同一个 ImageEditor，必须记住点「编辑」时
   * 是哪一边的图，确认后原位替换对应的数组——否则编辑答题卡会误改题目区图片。
   */
  const [editorTarget, setEditorTarget] = useState<'question' | 'answer'>('question')
  const [editorBusy, setEditorBusy] = useState(false)      // 编辑结果上传/替换中
  const [ocrBusy, setOcrBusy] = useState(false)            // 图片文字识别中
  /** D-165：识别目标区——题面图进题干，解答图（答题卡）进答案与解题过程 */
  const [ocrTarget, setOcrTarget] = useState<'question' | 'answer'>('question')
  /**
   * D4（P-036）：识别结果不再存"一整段纯文本 + 详情页自建弹层"，改为**段落列表**，
   * 复用识别页那个 `wrongq-ocr-panel`（勾选 / 复制 / 追加 / 替换同一套交互）。
   * 之前两页各写一套：识别页能勾选段落、详情页只能整段看，同一件事两种行为。
   */
  const [ocrSegments, setOcrSegments] = useState<PageTextSegment[]>([])
  const [ocrError, setOcrError] = useState('')             // 识别失败原因（面板空态展示）
  const ocrOpen = ocrSegments.length > 0 || !!ocrError
  // P-034（图文混排）：题干内嵌图。题干里 `[图N]` 是可见占位锚点，这里按 slot 存图片。
  //  展示态把 `[图N]` 换成真图（RichText），编辑态保留标记原文可见——微信 textarea 是原生
  //  组件，框内插不了真图，这是唯一不动光标补丁又能图文穿插的做法。
  const [inlineFigures, setInlineFigures] = useState<InlineFigView[]>([])
  const [figEditorSrc, setFigEditorSrc] = useState('')     // 「从题面图裁图」正在编辑的源图 URL
  const [figAdding, setFigAdding] = useState(false)        // 加图上传中
  /**
   * D-155 / P2：重框与新增共用同一个 ImageEditor。非 null = 正在重框该 slot
   * （确认后原位替换 file_key，不新增标记）；null = 新增内嵌图（插新 [图N]）。
   */
  const [reframeSlot, setReframeSlot] = useState<number | null>(null)
  /** D-155：出卷定档。null = 沿用库里/推断值，用户显式切换后才随保存覆盖。 */
  const [figureMode, setFigureMode] = useState<'inline' | 'whole' | 'none' | 'page' | null>(null)
  /**
   * P-040/D-124（思傅 2026-11-21 14:05 反馈）：详情页「图在前、文字可选」。
   *
   * 问题实况：首屏被一个 **minHeight 128 的空题干框**占满，真正的题目原图是 144px 缩略
   * 缩在下面；再往下「答案与解题过程」又是 128px 的空框，而图片形态的答案（答题卡图）
   * 在几十行之前 ⇒ 看起来像要求家长把图片内容手写一遍。
   *
   * 定法：**有内容就不收起**。`null` = 跟随内容自动判断（空 → 收起，有字 → 展开），
   * 用户手动点过「展开/收起」后以用户为准。这样 OCR 回填、采纳搜题、老数据带字
   * 都不会出现「明明存了却看不见」的假丢失。
   */
  const [qTextOpen, setQTextOpen] = useState<boolean | null>(null)
  const [aTextOpen, setATextOpen] = useState<boolean | null>(null)
  /**
   * D-164（思傅 2026-11-27 更正）：恢复 D-161 之前那套题干显示/编辑/数学符号栏——
   * 那套编辑器经过多轮光标调试（useCaret / 符号插入后回焦 / 键盘避让），功能完备，
   * 不再另造预览内编辑器。规则回到 D-124「有字就展开、无字收成入口」，
   * 用户手动点过「收起/展开」后仍以用户为准。
   * 「两套题干」的根因是下方带图预览把 OCR 文字又渲染了一遍：
   * D-164 让 figureSection 的 RichText 只渲染切出的图形，文字由 Textarea 独占。
   */
  const qTextVisible = qTextOpen === null ? qContent.trim().length > 0 : qTextOpen
  const aTextVisible = aTextOpen === null ? answerDraft.trim().length > 0 : aTextOpen

  // 输入框光标庇护所（思傅 2026-10-26 修「光标跳到末尾」）：位置记在 ref 里，
  // 只有程序化插入符号时才一次性定位，绝不逐字干预原生光标（详见 utils/use-caret.ts）
  const qCaret = useCaret()
  const aCaret = useCaret()

  /* ------------------------------------------------------------------ */
  /* 数学符号「键盘位面板」（D-223，思傅 2026-12-06）                      */
  /* ------------------------------------------------------------------ */

  /**
   * `null` = 收起；`'question'` / `'answer'` = 在**键盘那个位置**展开。
   *
   * 为什么不是「键盘上方再加一条」：思傅原话「键盘已经占屏幕 1/2，再移到其上方，
   * 可显示区域就更小」⇒ 面板必须**占键盘的位置**，与键盘互相切换。
   * 详见 `components/math-symbol-dock.tsx` 顶部（含三个现象同一个病根的分析）。
   */
  const [symPanel, setSymPanel] = useState<null | 'question' | 'answer'>(null)
  /** 插入回调里要用最新值（决定「插完要不要重新聚焦」），ref 避免闭包读到旧的 */
  const symPanelRef = useRef<null | 'question' | 'answer'>(null)
  symPanelRef.current = symPanel
  /**
   * 最后一次已知的键盘高度 —— 面板展开时键盘会**收起**、`kb.keyboardHeight` 归零，
   * 面板高度只能用缓存值。没有缓存（还没弹过键盘）时按屏高 42% 估（与
   * `use-keyboard-avoid.ts` 的兜底同口径）。
   */
  const kbHRef = useRef(0)
  if (kb.keyboardHeight > 0) kbHRef.current = kb.keyboardHeight
  /** 屏高只取一次（渲染期反复调 getWindowInfo 有开销） */
  const winHRef = useRef(0)
  if (!winHRef.current) winHRef.current = Number(Taro.getWindowInfo?.()?.windowHeight) || 0
  /**
   * 面板高度 = 键盘高度。**这是「切换不跳」的全部秘密**：
   * 面板占的位置正好是键盘原本的位置 ⇒ 可见区一像素不变 ⇒ 框高不用重算 ⇒ 页面不跳。
   */
  const symPanelH = Math.max(
    240,
    kbHRef.current || Math.round((winHRef.current || 667) * 0.42),
  )
  /**
   * 文本框可用的可见高度 = 可见区 − **符号工具条**（收起态那条 `Σ 数学符号`，约 40px）。
   *
   * 工具条紧贴框下方、也在可见区里，所以必须从框的预算里扣掉它 ——
   * 否则「框整块可见」会把工具条挤出屏幕：用户又得滑一下才能找到符号入口，
   * 就退回了「滑到上面」的老问题。
   */
  const textVisibleH = kb.visibleHeight > 0 ? Math.max(120, kb.visibleHeight - 40) : kb.visibleHeight

  /** 用户是否已经动过输入框：SWR 的网络回包不得覆盖正在编辑的内容 */
  const dirtyRef = useRef(false)

  /**
   * 聚焦时把**光标所在那一行**顶进可见区（2026-12-03 思傅报的 BUG）。
   *
   * ## 病症
   * 把光标点到题干中间某处，屏幕却跳到别的位置（主要是**跳到文本框结尾**），
   * 还得自己上下滑回来找光标。连续在同一个位置插入/删除反而正常。
   *
   * ## 病根在 `reveal` 的滚动量口径，而且「按光标算」在真机上拿不到光标
   *
   * ① 旧口径按「让容器**底边**浮到键盘上沿之上」算位移（`rect.bottom − 可见区底 + 16`）。
   *    题干框是 `autoHeight`：1028 字已 448px、超长题干几千 px，于是溢出量也是天文数字，
   *    一次聚焦把框的**末尾**顶到键盘上沿 ⇒ 看起来就是「跳到文本结尾」。
   * ② D-207 第一版想改成「只露出光标那一行」，但微信 WebView 的 `textarea`
   *    **focus 事件里没有 cursor**（`detail` 只有 `{value, height}`）。实测：同一位置
   *    点第 19 字与第 186 字，滚出来的位移一模一样（476px），与光标无关。
   *
   * ## 治法
   * 兜底口径改成**「拿不到光标就不许盲滚」**（详见 `lib/scroll-reveal.ts`）：
   * 长文本框（比可见区还高）聚焦时**一 px 都不滚** —— 用户能点到那一行，说明它本来
   * 就在视口里，此刻滚多少都是把他正在看的行推走；只有「整块塞得进可见区」的短输入框
   * 才顶到键盘上方（滚完整块仍在屏幕内，绝对安全）。
   *
   * `cursor` 参数仍保留并透传：真机拿不到，H5 等运行时能拿到时按「光标行」精算。
   */
  const revealQuestionBox = (cursor?: number) => {
    /**
     * 🔴 聚焦即钉住「展开」：题干框的可见性由 `qTextOpen === null ? 有字 : qTextOpen` 决定，
     * 用户把内容**删空**时 `trim()` 变 0 ⇒ 整个 Textarea 被换成占位卡 ⇒ 输入框消失、键盘收起、
     * 下面内容整片上移（同属「编辑时界面跳」）。既然人已经在里面打字，就不许再自动收起。
     */
    setQTextOpen(true)
    /**
     * 键盘避让 + iOS 光标摆位已交给 `ui/Textarea` 的 `revealBox`（D-213）：
     * 组件那边拿得到「点击坐标 → 字符索引 → 行底比例」，这里拿不到（真机 focus 事件
     * 连 cursor 都没有）。⛔ 这里再调一次 `kb.reveal` 会滚两下。
     */
    void cursor
  }
  /** 答案与解题过程同一个口径（那里也是 autoHeight 长文本） */
  const revealAnswerBox = (cursor?: number) => {
    // 同上：删空答案时不许把框换成「＋ 补充答案」占位
    setATextOpen(true)
    void cursor
  }

  /** 把一条题目数据铺进页面 state（缓存首帧与网络刷新共用） */
  const applyItem = (it: TimelineItem) => {
    setItem(it)
    setSubjectId(it.subject_id || '')
    const q = it.content?.question || ''
    const a = joinAnswerSolution(
      latexToReadable(it.content?.answer || ''),
      latexToReadable(it.content?.solution || ''),
    )
    qDraftRef.current = q
    aDraftRef.current = a
    setQContent(q)
    setAnswerDraft(a)
    // P-034：载入题干内嵌图（老数据无此字段 ⇒ 空数组 ⇒ 纯文本渲染）。
    // 后端补的签名 URL 与 figures 同序，合并进视图态的 _url 供展示态插图。
    const figs = Array.isArray(it.content?.question_inline_figures) ? it.content!.question_inline_figures! : []
    const urls = it.question_inline_figure_urls || []
    setInlineFigures(figs.map((f, i) => ({ ...f, _url: urls[i] })))
    // D-155：载入出卷档位（老数据无此字段 ⇒ null ⇒ 出卷侧按 resolveFigureMode 推断）
    setFigureMode(it.content?.figure_mode ?? null)
    setReframeSlot(null)
    setMastered(it.mastered)
    setPlan(it.review_plan || null)
  }

  const load = async () => {
    // SWR（思傅 2026-10-21）：先同步读缓存铺首帧，再后台刷新。
    // 本页写操作（保存/改图/识别入库/复习本）都走 api.ts，成功后已失效 tl 域，
    // 因此这里的 load() 缓存必然已空，拿到的是最新数据。
    const itemKey = `tl:item:${id}`
    const cached = cacheGet<TimelineItem>(itemKey)
    if (cached) applyItem(cached)
    const cachedSubs = cacheGet<Subject[]>('subj:list')
    if (cachedSubs) setSubjects(cachedSubs)
    try {
      const [it, subs] = await Promise.all([fetchTimelineDetail(id), fetchSubjects()])
      // ⚠️ 用户已经开始编辑时只更新条目元数据（图片/学科/复习态），不碰正在输入的文本：
      //    否则后台回包（或缓存→网络的第二次铺数据）会把刚敲的字和光标位置一起冲掉。
      if (dirtyRef.current) setItem(it)
      else applyItem(it)
      setSubjects(subs)
      cacheSet(itemKey, it)
      if (subs.length) cacheSet('subj:list', subs)
    } catch (e) {
      console.error('加载题目失败', e)
      if (!cached) Taro.showToast({ title: '加载失败，请稍后重试', icon: 'none' })
    }
  }

  useEffect(() => {
    load()
  }, [])

  /**
   * 保存修改：题干 + 答案与解题过程 + 学科 + 掌握状态**一次提交**。
   *
   * 思傅 2026-10-26 修「答案/解题过程点了保存没存上」：旧实现读的是 aContent / solution
   * 两个独立 state，而真正的编辑内容躺在子组件（AnswerEditor 的 editing）和
   * solutionEditing 里，只有点它们各自的「保存/完成」才回写——直接点底部的
   * 「保存修改」写进库的是编辑前的旧值。现在页面只有一份草案（answerDraft），
   * 保存时按「解析：」切分回 answer / solution 两个字段，所见即所存。
   */
  const handleSave = async () => {
    // 条目还没加载完就点保存：subjectId 仍是初始 ''，写回去会撞学科外键（历史事故见下），
    // 而且会把空题干写进库。直接不动作更安全。
    if (!item) {
      Taro.showToast({ title: '内容还在加载，请稍候再保存', icon: 'none' })
      return
    }
    setSaving(true)
    try {
      // ⚠️ 读 ref 而不是 state：输入期间 state 是**故意不跟手**的（见 qDraftRef 的说明），
      //    点「保存修改」会先让输入框失焦（触发一次同步），但抢在渲染前读 ref 才是稳的。
      const parts = splitAnswerSolution(aDraftRef.current)
      // 没动过的那一段直接沿用库里的 LaTeX，不做「可读形式 → LaTeX」回转：
      // 回转对分数/根号/幂是等价的，但 cases/aligned 这类结构只能近似成纯文本，
      // 用户没改它就不该被降级（保存两次也能保持幂等）。
      const baseAnswer = latexToReadable(item?.content?.answer || '').trim()
      const baseSolution = latexToReadable(item?.content?.solution || '').trim()
      const answerLatex = parts.answer === baseAnswer
        ? (item?.content?.answer || '')
        : readableToLatex(parts.answer)
      const solutionLatex = parts.solution === baseSolution
        ? (item?.content?.solution || '')
        : readableToLatex(parts.solution)
      const stemNow = qDraftRef.current
      // 🔴 D-158/D-160（2026-11-27 事故）：**绝不能按 [图N] 标记过滤要保存的图**。
      //   补跑脚本按 D-155「只存图不改文字」把切图写进 question_inline_figures，
      //   但**不往题干里写标记**；前端 questionRichHtml 会把未消费的图追加到预览末尾。
      //   旧代码在这里用 `usedSlots` 过滤 ⇒ 只要用户「识别文字 → 追加到题干 → 保存修改」
      //   或手工改一下题干，全部切图就被写成 []（生产 3b30d2e5 / b410966d 已实际丢失）。
      //   图的删除只有一条入口：图下方「移除」按钮（handleRemoveInlineFigure 同步删 state）。
      const figsToSave = inlineFigures
      const updated = await updateQuestion(id, {
        /**
         * ⚠️ 必须是 null 而不是 ''（思傅 2026-10-29 修「保存失败：
         * timeline_items_subject_id_fkey」）：
         * 未分类条目的 subject_id 是 NULL，applyItem 把它铺成 `''` 显示用；
         * 直接发 `''` 出去，Postgres 会当成一个不存在的学科 id ⇒ 外键约束 500，
         * 用户刚改的题干/答案全丢。空串在这里一律翻译成「未分类」。
         */
        subject_id: subjectId || null,
        question_content: stemNow,
        // P-034：图文一次事务提交——题干文本（含 [图N] 标记）与内嵌图字段同时写。
        // 剥掉视图态的 _url（临时签名，不入 content；重新加载时后端按 file_key 补）。
        question_inline_figures: figsToSave.map(({ slot, file_key, width, height }) => ({
          slot, file_key, width, height,
        })),
        ...(figureMode ? { figure_mode: figureMode } : {}),
        answer_content: answerLatex,
        solution: solutionLatex,
        status: answerLatex || solutionLatex ? 'answered' : 'pending',
        mastered,
      })
      setItem(updated)
      // 后端可能把无效学科降级成 null，这里跟库对齐，避免界面还显示旧学科
      setSubjectId(updated.subject_id || '')
      dirtyRef.current = false
      Taro.showToast({ title: '已保存', icon: 'success' })
    } catch (e) {
      console.error('保存失败', e)
      // 把后端的具体原因带出来（配额满 / 学科失效 / 网络），比干巴巴的「保存失败」可查得多
      const msg = e instanceof Error && e.message ? e.message : '保存失败，请重试'
      Taro.showToast({ title: msg.slice(0, 40), icon: 'none' })
    } finally {
      setSaving(false)
    }
  }

  // 「联网搜答案」已由 AnswerEditor 接管（带来源标注 + 采纳才入库），
  // 旧的 handleSearch（直接填文本框、无来源标注）已移除，避免两套搜题入口。

  /**
   * 数学符号/模板插入「答案与解题过程」框：`|` 为插入后光标停留位（模板用）。
   * 光标位置取最近一次真实输入/失焦事件（caret.position），插入后一次性定位——
   * 不再每次输入都改 cursor 属性（那是光标跳末尾的元凶）。
   *
   * ⚠️ 插入必须**延迟一拍**（思傅 2026-10-29「符号插到上一次编辑的位置」）：
   * 点 chip 会让 textarea 先失焦，而带真实 cursor 的 blur 事件常常晚于 chip 的
   * tap 回调落地。抢在 blur 之前插入，用的就是上一次打字的光标位置。
   * 等 60ms（手指无感）再读位置，插入点才等于用户当前光标。
   *
   * 🔴 **D-224：插入完 ⛔ 不再 `refocus()`（原来那套已删除）。**
   *
   * 失效链条（思傅 2026-12-06 报的第①条「插完符号光标自己跑到结尾或别处」）：
   * ```
   * 点符号 → textarea 失焦、键盘收起（动画 250~300ms）
   *   → setState(value+cursor) → 90ms 后 refocus()     ← 正好撞在收起动画中间
   *   → iOS 对「失焦后重聚焦」不保证光标落点（社区报至 iOS 18/26 仍未修）
   *   → 光标出现在结尾 / 别处
   * ```
   * 也就是说：`refocus()` 本身就在赌一个不保证的行为。**删掉它，这条链就不存在了。**
   * 代价是插入后要再点一次框才能接着打字 —— 但 iOS 原生**点击**定位本来就是准的
   * （D-218 的确证：「光标第一次点击落在正确位置」）。宁可多点一次，不可落错位置。
   */
  /**
   * 展开符号面板（D-223）：**不动页面、不动光标**。
   *
   * 三件事的顺序是关键，⛔ 别改：
   * ① **先把面板高度当作键盘高度上报** ⇒ 底部留白 / 可见区 / 框高全部按「键盘还在」算；
   * ② 再收起键盘（`bindblur` 会把真实光标写进 caret，插入位置就靠它）；
   * ③ 最后开面板。
   *
   * 若先收键盘再上报，中间会有一帧 `bottomPadding` 归零（`Textarea.handleBlur` 无条件上报 0）
   * ⇒ `maxScroll` 收缩 ⇒ `scrollTop` 被钳制 ⇒ **页面往上跳一下**——那正是思傅说的「页面有时会乱跳」。
   */
  const openSymbolPanel = (target: 'question' | 'answer') => {
    kb.reportKeyboardHeight(symPanelH)
    setSymPanel(target)
    try {
      Taro.hideKeyboard({})
    } catch {
      /* 某些环境没有这个 API：面板照样开，只是键盘不会立刻收（不影响使用） */
    }
    // 失焦上报的 0 会盖掉上一行，这里补回来（0ms 排在 bindblur 之后）
    setTimeout(() => kb.reportKeyboardHeight(symPanelH), 0)
  }

  /**
   * 「⌨ 返回键盘」：收起面板后聚焦**一次**。
   *
   * ⚠️ 不主动把面板高度归零：真实键盘弹起时 `bindfocus` 的 `detail.height` 会重新上报，
   *    两者数值几乎相等 ⇒ 底部留白无缝衔接。若这里先归零，聚焦前那一帧又会让页面跳。
   */
  const backToKeyboard = () => {
    const target = symPanel
    setSymPanel(null)
    setTimeout(() => {
      if (target === 'question') qCaret.refocus()
      else if (target === 'answer') aCaret.refocus()
    }, 120)
  }

  /**
   * 符号插入的统一执行器（D-224）：**先收键盘 → 纯文本插入 → ⛔ 不重聚焦**。
   *
   * 为什么「先收键盘」是硬要求（不是体验优化）：
   *   `setState(value)` 一旦落在**仍聚焦**的原生 textarea 上，就是文件顶部记过的
   *   「下发的值与原生当前文本不一致 ⇒ 光标跳末尾」。插入必须发生在**失焦之后**，
   *   这样它只是一次纯文本改动，光标根本不存在，也就无从「跳」。
   * - 面板态：本来就已经失焦（`openSymbolPanel` 先收了键盘）⇒ 没有竞态，立即执行；
   * - 页内符号栏：点它会先失焦，但 blur 事件可能晚于 tap 回调 ⇒ 等一拍再插。
   */
  const runSymbolInsert = (apply: () => void) => {
    if (symPanelRef.current) {
      apply()
      return
    }
    try {
      Taro.hideKeyboard({})
    } catch {
      /* 某些环境没有这个 API：照样插，只是键盘可能还开着 */
    }
    setTimeout(apply, 60)
  }

  const insertAnswerSymbol = (snippet: string) => {
    runSymbolInsert(() => {
      const cur = aDraftRef.current
      const pos = aCaret.position(cur.length)
      const marker = snippet.indexOf('|')
      const plain = snippet.replace('|', '')
      const next = cur.slice(0, pos) + plain + cur.slice(pos)
      aDraftRef.current = next
      setAnswerDraft(next)
      dirtyRef.current = true
      // 第二个参数是插入后的文本长度：万一输入法没在 onInput 里给 cursor，
      // useCaret 用「长度差」也能把光标跟到正确位置（而不是落回 -1 甩到末尾）
      aCaret.request(marker >= 0 ? pos + marker : pos + plain.length, next)
      // 🔴 D-224：⛔ 这里不许再 refocus()（理由见函数上方长注释）
    })
  }

  /**
   * 数学符号/模板插入题目栏（思傅 2026-10-23：题目栏也支持数学符号输入）。
   * 题干是纯文本编辑（不转 LaTeX），符号与模板的可读片段直接插入。
   * 执行器、延迟一拍、不重聚焦的道理同 insertAnswerSymbol（D-224）。
   */
  const insertQuestionSymbol = (snippet: string) => {
    runSymbolInsert(() => {
      const pos = qCaret.position(qDraftRef.current.length)
      const marker = snippet.indexOf('|')
      const plain = snippet.replace('|', '')
      const next = qDraftRef.current.slice(0, pos) + plain + qDraftRef.current.slice(pos)
      qDraftRef.current = next
      setQContent(next)
      dirtyRef.current = true
      qCaret.request(marker >= 0 ? pos + marker : pos + plain.length, next)
      // 🔴 D-224：⛔ 不许 refocus()
    })
  }

  /**
   * 「导出打印」（思傅 2026-10-26 修两点）：
   *  ① 范围：只导出**本题**（ids 白名单）——旧实现传 subject_id 会把整科题目全导出来，
   *     打印一道题却附赠全科内容；
   *  ② 答案：默认不含答案/解析（打给孩子练），需要时选「含答案」。
   */
  const handlePrint = async () => {
    if (!item) return
    Taro.showActionSheet({
      itemList: ['打印练习卷（本题·不含答案）', '答疑解惑（本题·含答案与解析）'],
      success: async (r) => {
        const withAnswers = r.tapIndex === 1
        try {
          const res = await exportDocument({
            ids: [id],
            include_answers: withAnswers,
            title: `${withAnswers ? '答疑解惑' : '练习卷'} · ${new Date().toLocaleDateString('zh-CN')}`,
          })
          openStorageFile(res.url, false, res.file_key)
        } catch (e) {
          console.error('导出失败', e)
          Taro.showToast({ title: '导出失败', icon: 'none' })
        }
      },
      fail: () => { /* 取消 */ },
    })
  }

  // ---------- 题面图操作（思傅 2026-10-21） ----------

  /** 「编辑」：打开 ImageEditor——裁剪 / 旋转 / 黑白灰度 / 智能高清 / 去手写全在里面 */
  const handleEditImage = (url: string, target: 'question' | 'answer' = 'question') => {
    setEditorTarget(target)
    setEditorImg(url)
  }

  /**
   * 编辑完成：结果以 attach 上传（持久化、不建条目）→ 原位替换。
   *  - kind=image 条目：替换条目自身的 file_key（PUT /timeline/:id）
   *  - 题目条目 + editorTarget=question：替换 content.question_images[index]
   *  - 题目条目 + editorTarget=answer：替换 content.answer_images[index]（D-165 答题卡编辑）
   * 🔴 两个区共用同一个 ImageEditor，靠 editorTarget 分流，绝不按图片内容猜测归属。
   */
  /**
   * 题面图 / 解答图 / 图片条目编辑器返回：原位替换 file_key，不新建条目。
   * 🔴 P-073 / S1b：入参为 CropUploaded 时说明编辑器里已产出库内成品（含高分 original），
   *    直接复用 key；老路径传本地临时文件才走 attach 上传。
   */
  const handleEditorConfirm = async (result: string | CropUploaded) => {
    if (!item || !editorImg) { setEditorImg(''); return }
    setEditorBusy(true)
    try {
      const up = typeof result === 'string'
        ? await uploadImage(result, { purpose: 'attach' })
        : { key: result.key, thumb_key: result.thumb_key }
      if (!up.key) throw new Error('编辑结果上传失败，请重试')
      if (item.kind === 'image') {
        // ⚠️ thumb_key 必须同步换：列表卡片渲染 thumb_url || url，而 thumb_url 来自
        //    另一列 thumb_key。只换 file_key 会让列表/点开仍显示旧图（思傅 2026-10-21 反馈）。
        await updateTimeline(item.id, { file_key: up.key, thumb_key: up.thumb_key || null })
      } else if (editorTarget === 'answer') {
        const urls = item.answer_image_urls || []
        const keys = item.content?.answer_images || []
        const idx = urls.indexOf(editorImg)
        if (idx < 0 || idx >= keys.length) throw new Error('未找到要替换的解答图')
        const nextKeys = keys.map((k, i) => (i === idx ? up.key : k))
        await updateQuestion(item.id, { answer_images: nextKeys })
      } else {
        const urls = item.question_image_urls || []
        const keys = item.content?.question_images || []
        const idx = urls.indexOf(editorImg)
        if (idx < 0 || idx >= keys.length) throw new Error('未找到要替换的题面图')
        const nextKeys = keys.map((k, i) => (i === idx ? up.key : k))
        await updateQuestion(item.id, { question_images: nextKeys })
      }
      setEditorImg('')
      Taro.showToast({ title: '图片已更新', icon: 'success' })
      await load()
    } catch (e) {
      console.error('图片替换失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '替换失败，请重试', icon: 'none' })
    } finally {
      setEditorBusy(false)
    }
  }

  /**
   * 「识别文字」：对该图跑快速 OCR（小图局部识别，快 1~3s），结果进面板供追加/替换。
   * D-165：题面图 target=question（写题干），解答图 target=answer（写答案与解题过程）。
   */
  const handleOcrImage = async (url: string, target: 'question' | 'answer' = 'question') => {
    setOcrTarget(target)
    setOcrBusy(true)
    setOcrError('')
    setOcrSegments([])
    try {
      // D-079：统一先烘热 OCR 侧车（冷启动 ~15s，别算进识别请求的 60s 预算）
      await warmupQuiet()
      const r = await ocrPage(url, 'fast', { rectify: false })
      const segs = (r.page_text || []).filter((s) => (s.text || '').trim())
      if (!segs.length) {
        // 不弹 toast 就完事：面板空态会把「没认到字」和「怎么继续」一起说清楚
        setOcrError('文字不易识别，已保留原图；可手动输入，或把图片裁清晰后再试')
        return
      }
      setOcrSegments(segs)
    } catch (e) {
      console.error('图片识别失败', e)
      // P-063 P1-B：错误面板只说「发生了什么 + 你可以怎么做」，
      // 不把底层错误（阈值 / 一致性 / 分数）暴露给家长（D-131）。
      setOcrError('文字不易识别，已保留原图；可手动输入，或把图片裁清晰后再试')
    } finally {
      setOcrBusy(false)
    }
  }

  /**
   * 把识别文字写进本题正文：mode=append 追加 / replace 替换。
   * 🔴 目标永远是本页这一题，绝不写进别的题（D4 falsifier：防串写）。
   *    ocrTarget=question → qDraftRef（题干）；=answer → aDraftRef（答案与解题过程）。
   *    两条都走各自的 caret 庇护所：整段写入后一次性定位末尾，之后打字不干预原生光标。
   */
  const applyOcrText = (text: string, mode: 'append' | 'replace') => {
    const t = (text || '').trim()
    if (!t) return
    if (ocrTarget === 'answer') {
      const cur = aDraftRef.current
      const next = mode === 'replace' ? t : cur.trim() ? `${cur.trim()}\n${t}` : t
      aDraftRef.current = next
      setAnswerDraft(next)
      // 文字框默认收起 ⇒ 写进去必须同时展开，否则「识别成功」却看不到字
      setATextOpen(true)
      aCaret.request(next.length, next)
      dirtyRef.current = true
      setOcrSegments([])
      setOcrError('')
      Taro.showToast({ title: mode === 'replace' ? '已替换答案' : '已追加到答案', icon: 'success' })
      return
    }
    const cur = qDraftRef.current
    const next = mode === 'replace' ? t : cur.trim() ? `${cur.trim()}\n${t}` : t
    qDraftRef.current = next
    setQContent(next)
    // P-040/D-124：文字框默认收起 ⇒ 写进去必须同时展开，否则"识别成功"却看不到字
    setQTextOpen(true)
    // 整段写入后光标自然落在末尾（一次性定位；之后打字不再干预）
    qCaret.request(next.length, next)
    dirtyRef.current = true
    setOcrSegments([])
    setOcrError('')
    Taro.showToast({ title: mode === 'replace' ? '已替换题干' : '已追加到题干', icon: 'success' })
  }

  /**
   * D4：题面图识别结果面板（图片条目分支与题目分支共用一份渲染）。
   * 两处各写一遍曾导致"图片条目识别后没面板"（2026-10-23 补挂过一次），
   * 现在只有一份，改一次两处同时生效。
   */
  const renderOcrSheet = () =>
    ocrOpen ? (
      // ⚠️ z-index 200 压过底部「保存修改」悬浮条（zIndex:100），否则面板被盖住只能点关闭
      <View
        style={{ position: 'fixed', left: 0, top: 0, right: 0, bottom: 0, zIndex: 200, background: 'rgba(0,0,0,0.4)' }}
        onClick={() => { setOcrSegments([]); setOcrError('') }}
      >
        <View
          className="bg-background rounded-t-2xl"
          style={{
            position: 'absolute', left: 0, right: 0, bottom: 0, height: '68vh',
            display: 'flex', flexDirection: 'column', overflow: 'hidden',
            // D-144：面板主体贴到屏幕底边，操作条（全选/已选）会落进 iPhone 的
            // Home Indicator 区，左下角还被屏幕圆角切掉半个字 ⇒ 预留安全区。
            // 安卓 safeArea.bottom === windowHeight，这里恒为 0，布局逐像素不变。
            paddingBottom: getSafeAreaInsets().bottom,
          }}
          onClick={(e) => e.stopPropagation?.()}
        >
          <View className="flex flex-row items-center justify-between px-4 pt-3 pb-1">
            <Text className="block text-base font-semibold text-foreground">
              {ocrTarget === 'answer' ? '识别文字（解答图）' : '识别文字（本题）'}
            </Text>
            <View className="block text-xs text-muted-foreground" onClick={() => { setOcrSegments([]); setOcrError('') }}>
              关闭
            </View>
          </View>
          <View className="flex-1" style={{ minHeight: 0 }}>
            <WrongqOcrPanel
              segments={ocrSegments}
              title={ocrTarget === 'answer' ? '解答图文字' : '本题文字'}
              busy={ocrBusy}
              error={ocrError || undefined}
              saveLabel={ocrTarget === 'answer' ? '追加到答案' : '追加到题干'}
              replaceLabel={ocrTarget === 'answer' ? '替换答案' : '替换'}
              onPasteToEntry={(t) => applyOcrText(t, 'append')}
              onReplaceToEntry={(t) => applyOcrText(t, 'replace')}
            />
          </View>
        </View>
      </View>
    ) : null

  // ---------- P-034：题干内嵌图（图文混排） ----------

  /** 下一个可用 slot：取现有最大 +1；删除后留空洞不复用，避免旧 [图N] 指向新图 */
  const nextFigSlot = () => inlineFigures.reduce((mx, f) => Math.max(mx, f.slot), 0) + 1

  /**
   * 把一个已上传的图片登记为题干内嵌图，并在题干当前光标处插入 `[图N]` 占位符。
   * - 用 qCaret（与插符号同款）：程序化写入、一次性定位、不逐字干预原生光标（红线）。
   * - 只登记 state，不落库：由底部「保存修改」统一提交，图文一次事务，不会存了文丢了图。
   */
  const attachInlineFigure = (key: string, url: string, width?: number, height?: number) => {
    const slot = nextFigSlot()
    const marker = `[图${slot}]`
    setTimeout(() => {
      const pos = qCaret.position(qDraftRef.current.length)
      const next = qDraftRef.current.slice(0, pos) + marker + qDraftRef.current.slice(pos)
      qDraftRef.current = next
      setQContent(next)
      setInlineFigures((prev) => [...prev, { slot, file_key: key, width, height, _url: url }])
      // P-040/D-124：[图N] 标记写进了题干，题干框若收起则看不到插入结果
      setQTextOpen(true)
      dirtyRef.current = true
      qCaret.request(pos + marker.length, next)
      qCaret.refocus()
      Taro.showToast({ title: `已插入 [图${slot}]，记得点保存`, icon: 'none' })
    }, 60)
  }

  /**
   * 来源①：从相册 / 拍照选一张图 → ImageEditor 裁剪 → attach 上传 → 插入占位符。
   * 选图先过隐私闸门（与识别页 chooseImage 同口径）。
   */
  const handleAddFigureFromCamera = async () => {
    const { guardPolicy } = await import('@/services/policy-gate')
    // 两道闸门串行（recognize 同款）：监护人同意（业务）→ 平台授权（基础库）。
    // 未授权时 chooseMedia 会被基础库挂起，表现为「点了没反应」⇒ 必须前置。
    if (!(await guardPolicy('选择图片'))) return
    if (!(await guardPrivacy('选择图片'))) return
    try {
      // P0-1：错题图会被打印/二次裁剪 ⇒ 必须向微信要**原图**。
      // 不传 sizeType 时微信默认给压缩图（长边常在 1280 上下），后面的 2400 上限就无从谈起。
      const res = await Taro.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: ['camera', 'album'],
        sizeType: ['original'],
      })
      // B-1：打印轨入口尺寸取证——验证 original 在真机上真的给到 2400 档，不是被 iOS 再压一次
      void logImageEntry('print', 'detail/内嵌图', res.tempFiles || [], 'original')
      const path = res.tempFiles?.[0]?.tempFilePath
      if (path) { setReframeSlot(null); setFigEditorSrc(path) }
    } catch (e) {
      console.error('选图失败', e)
    }
  }

  /** 来源②：从本题已有的题面图里选一张作为裁图源。多张时让用户点选。 */
  const handleAddFigureFromQuestionImage = () => {
    const urls = item?.question_image_urls || []
    if (!urls.length) {
      Taro.showToast({ title: '本题没有题面图，请用相册/拍照加图', icon: 'none', duration: 2500 })
      return
    }
    if (urls.length === 1) { setReframeSlot(null); setFigEditorSrc(urls[0]); return }
    Taro.showActionSheet({
      itemList: urls.map((_, i) => `题面图 ${i + 1}`),
      success: (r) => { const u = urls[r.tapIndex]; if (u) { setReframeSlot(null); setFigEditorSrc(u) } },
      fail: () => {},
    })
  }

  /**
   * 裁剪结果统一登记（D-155 / P2）：
   * - reframeSlot 非空 = 重框，原位替换 file_key、题干标记不动；
   * - 否则 = 新增，插一个新 [图N]。
   * onConfirmUploaded（后端高分直裁）与 onConfirm（本地 Canvas 回退）都汇到这里，
   * 避免两条裁剪路径又分出两套登记逻辑。
   */
  const handleFigureUploaded = (up: CropUploaded) => {
    setFigEditorSrc('')
    const slot = reframeSlot
    setReframeSlot(null)
    if (slot !== null) {
      setInlineFigures((prev) => prev.map((f) => (f.slot === slot ? { ...f, file_key: up.key, _url: up.url } : f)))
      Taro.showToast({ title: `已重框 [图${slot}]，记得点保存`, icon: 'none' })
    } else {
      attachInlineFigure(up.key, up.url)
    }
    dirtyRef.current = true
  }

  /** 本地 Canvas 回退路径：先 attach 上传，再走统一登记。 */
  const handleFigureCropConfirm = async (tempPath: string) => {
    setFigAdding(true)
    try {
      const up = await uploadImage(tempPath, { purpose: 'attach' })
      handleFigureUploaded({ key: up.key, url: up.url, thumb_key: up.thumb_key, thumb_url: up.thumb_url })
    } catch (e) {
      setFigEditorSrc('')
      setReframeSlot(null)
      console.error('内嵌图上传失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '加图失败，请重试', icon: 'none', duration: 2500 })
    } finally {
      setFigAdding(false)
    }
  }

  /** 「重框这张图」：拿已入库图的签名 URL 作源，走后端高分直裁（绕开 Canvas 1365 墙）。 */
  const handleReframeInlineFigure = (f: InlineFigView) => {
    if (!f._url) {
      Taro.showToast({ title: '图片链接尚未就绪，请稍后再试', icon: 'none' })
      return
    }
    setReframeSlot(f.slot)
    setFigEditorSrc(f._url)
  }

  /** 删除一个内嵌图槽位：从 state 移除 + 从题干文本移除对应 `[图N]` 标记（图文一起删，不留孤儿标记） */
  const handleRemoveInlineFigure = (slot: number) => {
    const next = removeFigureMarker(qDraftRef.current, slot)
    qDraftRef.current = next
    setQContent(next)
    setInlineFigures((prev) => prev.filter((f) => f.slot !== slot))
    dirtyRef.current = true
    Taro.showToast({ title: `已移除 [图${slot}]，记得点保存`, icon: 'none' })
  }

  /**
   * 删除详情页里的某张图（思傅 2026-10-23）：
   * 题面图 / 答题卡图 / 旧版 images 兜底图均可删。
   * 前端拿到的是一签名 URL，按 URL 反查下标后**全量替换**对应 key 数组
   * （后端 content 局部合并，未传字段不受影响）。删除只解引用、不物理删文件，
   * 与「编辑替换」同一语义，存储由孤儿 GC 兜底回收。
   */
  const handleDeleteImage = async (which: 'question' | 'answer' | 'legacy', url: string) => {
    if (!item) return
    const ok = await confirmDelete(1, '张图片', {
      labels: ['这道题里的图片'],
      detail: '图片会从这道题移除。',
    })
    if (!ok) return
    const urls = which === 'question' ? item.question_image_urls || []
      : which === 'answer' ? item.answer_image_urls || []
        : item.image_urls || []
    const keys = which === 'question' ? item.content?.question_images || []
      : which === 'answer' ? item.content?.answer_images || []
        : item.content?.images || []
    const idx = urls.indexOf(url)
    if (idx < 0 || idx >= keys.length) {
      Taro.showToast({ title: '未找到该图片，请刷新后重试', icon: 'none' })
      return
    }
    const nextKeys = keys.filter((_, i) => i !== idx)
    try {
      if (which === 'question') await updateQuestion(item.id, { question_images: nextKeys })
      else if (which === 'answer') await updateQuestion(item.id, { answer_images: nextKeys })
      else await updateQuestion(item.id, { images: nextKeys })
      Taro.showToast({ title: '图片已删除', icon: 'success' })
      await load()
    } catch (e) {
      console.error('删除图片失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '删除失败，请重试', icon: 'none' })
    }
  }

  /**
   * 图片转存：题目原图 ↔ 解答图（答题卡）。
   *
   * 思傅 2026-11-27：「11.17 上传的数学16，菱形ABCD 那道题，之前把题目中的图形
   * 上传到答案中了，现在没有从答案里直接转存到题目的功能。」
   * 识别时把题面图错传进答案区是常见误操作，以前只能删掉重传 —— 重传会生成新 blob、
   * 丢掉原图，还会让「题目原图」空着。这里原地搬家：**同一次请求提交两个数组**，
   * 不做「先删后加」，避免中途失败造成两边都没有。
   */
  const handleMoveImage = async (from: 'question' | 'answer', url: string) => {
    if (!item) return
    const to = from === 'question' ? 'answer' : 'question'
    const srcUrls = from === 'question' ? item.question_image_urls || [] : item.answer_image_urls || []
    const srcKeys = from === 'question' ? item.content?.question_images || [] : item.content?.answer_images || []
    const dstKeys = to === 'question' ? item.content?.question_images || [] : item.content?.answer_images || []
    const idx = srcUrls.indexOf(url)
    if (idx < 0 || idx >= srcKeys.length) {
      Taro.showToast({ title: '未找到该图片，请刷新后重试', icon: 'none' })
      return
    }
    const key = srcKeys[idx]!
    if (dstKeys.includes(key)) {
      Taro.showToast({ title: to === 'question' ? '题目里已有这张图' : '解答里已有这张图', icon: 'none' })
      return
    }
    const nextSrc = srcKeys.filter((_, i) => i !== idx)
    const nextDst = [...dstKeys, key]
    try {
      await updateQuestion(
        item.id,
        from === 'question'
          ? { question_images: nextSrc, answer_images: nextDst }
          : { answer_images: nextSrc, question_images: nextDst },
      )
      Taro.showToast({ title: to === 'question' ? '已转到题目原图' : '已转到解答图', icon: 'success' })
      await load()
    } catch (e) {
      console.error('转存图片失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '转存失败，请重试', icon: 'none' })
    }
  }

  // 加入 / 移出复习本
  const toggleReviewBook = async () => {
    if (!item) return
    try {
      if (item.in_review_book) {
        await removeFromReviewBook([item.id])
      } else {
        await addToReviewBook([item.id])
      }
      await load()
      Taro.showToast({ title: item.in_review_book ? '已移出复习本' : '已加入复习本', icon: 'success' })
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '操作失败', icon: 'none' })
    }
  }

  const handleDelete = async () => {
    const ok = await confirmDelete(1, '条', {
      labels: [item?.title || (item?.content?.question || '').slice(0, 24) || '这条记录'],
    })
    if (!ok) return
    try {
      await deleteTimeline(id)
      Taro.showToast({ title: '已删除', icon: 'success' })
      setTimeout(() => Taro.navigateBack(), 700)
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '删除失败', icon: 'none' })
    }
  }

  /**
   * C4 记录一次复习结果。
   *
   * 必须分「做对 / 做错」两个按钮：分散练习的收益前提是**成功提取**，
   * 做错说明这次提取失败、间隔必须回到最短档位（次日再来），
   * 做对才推进一档。合成一个「今天复习了 ✓」等于让数据无法区分两者。
   */
  const handleReview = async (result: 'correct' | 'wrong') => {
    if (!item) return
    setReviewing(true)
    try {
      const res = await markReviewed(item.id, result)
      setPlan(res.plan)
      setItem({
        ...item,
        in_review_book: true,
        review_count: res.review_count,
        review_lapses: res.review_lapses,
        last_reviewed_at: res.last_reviewed_at,
        next_review_at: res.next_review_at,
        review_plan: res.plan,
      })
      Taro.showToast({
        title: result === 'correct' ? `做对了，下次 ${planTextOf(res.plan)}` : '做错了，明天再来',
        icon: 'none',
      })
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '操作失败', icon: 'none' })
    } finally {
      setReviewing(false)
    }
  }

  // P2-17 展开相似题：按需拉取（基于用户自建错题历史）
  const toggleSimilar = async () => {
    const next = !similarOpen
    setSimilarOpen(next)
    if (next && !similar.length && item) {
      setSimilarLoading(true)
      try {
        const list = await fetchSimilar(item.id, 5)
        setSimilar(list)
      } catch (e) {
        console.error(e)
        Taro.showToast({ title: '相似题加载失败', icon: 'none' })
      } finally {
        setSimilarLoading(false)
      }
    }
  }

  // 思傅 2026-10-26 修「切换学科后左上角科目不变」：徽标改为跟随 subjectId 实时解析——
  // Picker 只 setSubjectId（切换即显示），点底部「保存修改」才真正落库（updateQuestion）。
  // subjects 未就绪时回退 item.subjects（服务端真相）。
  const curSubject = subjects.find((s) => s.id === subjectId) || item?.subjects || null
  const color = getSubjectColor(curSubject?.color)

  // P-034（图文混排）：题干内嵌图区——展示态（RichText 把 [图N] 换成真图）+ 加图/删图入口。
  // 两个分支（图片条目 / 题目条目）共用同一段 JSX，避免图文能力只在一处生效。
  const figureSection = (
    <View className="mb-4">
      {inlineFigures.length > 0 ? (
        <View className="rounded-2xl border border-border p-3 mb-3" style={{ backgroundColor: '#FCFBF8' }}>
          <Text className="block text-xs text-muted-foreground mb-2">题干配图（文字在上方输入框校对）</Text>
          {/* D-164：这里只渲染切出的图形，不再渲染 OCR 题干文字——
              题干文字由上方那套经过光标调试的 Textarea + 数学符号栏独占，
              避免同一段文字在 Textarea 与 RichText 里各出现一遍。 */}
          <RichText nodes={questionRichHtml('', inlineFigures.map((f) => ({ slot: f.slot, url: f._url })))} />
        </View>
      ) : null}
      <View className="flex flex-row items-center justify-between mb-2">
        <Text className="block text-xs text-muted-foreground">
          题里有图形？加进来后正文会出现 [图N]，预览里显示真图
        </Text>
      </View>
      <View className="flex flex-row flex-wrap gap-2">
        <View
          className="px-3 rounded-lg"
          style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', opacity: figAdding ? 0.6 : 1 }}
          onClick={() => { if (!figAdding) void handleAddFigureFromCamera() }}
        >
          <Text className="block text-xs" style={{ color: BRAND_TEXT }}>{figAdding ? '上传中…' : '＋ 从相册/拍照加图'}</Text>
        </View>
        <View
          className="px-3 rounded-lg"
          style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', opacity: figAdding ? 0.6 : 1 }}
          onClick={() => { if (!figAdding) handleAddFigureFromQuestionImage() }}
        >
          <Text className="block text-xs" style={{ color: BRAND_TEXT }}>＋ 从题面图裁图</Text>
        </View>
        {item?.content?.raw_ocr_text && item.content.raw_ocr_text !== qContent ? (
          <View
            className="px-3 rounded-lg"
            style={{ backgroundColor: 'rgba(16, 185, 129,0.08)' }}
            onClick={() => {
              const raw = item.content!.raw_ocr_text!
              Taro.showModal({
                title: '恢复识别原文',
                content: '用首次识别的文字替换当前题干。已插入的内嵌图会一并移除，确定吗？',
                success: (r) => {
                  if (!r.confirm) return
                  qDraftRef.current = raw
                  setQContent(raw)
                  setInlineFigures([])
                  dirtyRef.current = true
                  Taro.showToast({ title: '已恢复原文，记得点保存', icon: 'none' })
                },
              })
            }}
          >
            <Text className="block text-sm" style={{ color: BRAND_TEXT }}>↺ 恢复识别原文</Text>
          </View>
        ) : null}
      </View>
      {/* D-155 / P2：出卷档位人工兜底。定位切坏、图被裁歪时一键退回整题原图。 */}
      <View className="flex flex-row flex-wrap gap-2 mt-2">
        <View
          className="px-3 rounded-lg"
          style={{ backgroundColor: figureMode === 'whole' ? 'rgba(16,185,129,0.22)' : 'rgba(16,185,129,0.08)' }}
          onClick={() => { if (figureMode !== 'whole') { setFigureMode('whole'); dirtyRef.current = true } }}
        >
          <Text className="block text-xs" style={{ color: BRAND_TEXT }}>
            {figureMode === 'whole' ? '✓ ' : ''}出卷用整题原图
          </Text>
        </View>
        <View
          className="px-3 rounded-lg"
          style={{ backgroundColor: figureMode === 'inline' ? 'rgba(16,185,129,0.22)' : 'rgba(16,185,129,0.08)' }}
          onClick={() => {
            if (figureMode === 'inline') return
            if (!inlineFigures.length) {
              Taro.showToast({ title: '还没有内嵌图，请先加图，否则打印会缺图', icon: 'none', duration: 2500 })
              return
            }
            setFigureMode('inline')
            dirtyRef.current = true
          }}
        >
          <Text className="block text-xs" style={{ color: BRAND_TEXT }}>
            {figureMode === 'inline' ? '✓ ' : ''}出卷用文字＋内嵌图
          </Text>
        </View>
      </View>
      {inlineFigures.length > 0 ? (
        <View className="flex flex-row flex-wrap gap-3 mt-3">
          {inlineFigures.map((f) => (
            <View key={f.slot} className="flex flex-col items-center" style={{ width: 96 }}>
              {f._url ? (
                <Image src={f._url} mode="aspectFit" style={{ width: 72, height: 72 }} onClick={() => Taro.previewImage({ current: f._url!, urls: inlineFigures.map((x) => x._url).filter(Boolean) as string[] })} />
              ) : (
                <View className="w-[72px] h-[72px] rounded-lg border border-border flex items-center justify-center">
                  <Text className="block text-xs text-muted-foreground">[图{f.slot}]</Text>
                </View>
              )}
              <View className="mt-1" onClick={() => handleReframeInlineFigure(f)}>
                <Text className="block text-sm" style={{ color: BRAND_TEXT }}>重框图{f.slot}</Text>
              </View>
              <View className="mt-1" onClick={() => handleRemoveInlineFigure(f.slot)}>
                <Text className="block text-xs" style={{ color: DANGER }}>移除图{f.slot}</Text>
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  )

  // 图片资料（kind=image）：只展示图片 + 归属学科，不做题目编辑
  if (item && item.kind === 'image') {
    return (
      <KeyboardScrollView kb={kb} className="h-full bg-background" contentClassName="px-4 pt-4 pb-32">
          {/* P-063 P1：页内问号直达「编辑与校对」帮助（题干/答案/图在同一页） */}
          <View className="flex flex-row justify-end mb-2"><HelpEntry topic="edit" compact /></View>
          <View className="flex flex-row items-center gap-2 mb-4">
              <View className={`flex flex-row items-center gap-2 rounded-full border px-3 py-1 ${color.badge}`}>
                <View className={`w-2 h-2 rounded-full ${color.dot}`} />
                <Text className="block text-xs">{curSubject?.name || '未分类'}</Text>
              </View>
              <Text className="block text-xs text-muted-foreground">{formatTime(item.created_at)}</Text>
          </View>

          {/* D-162：图片条目也按「题目区 → 解答区」分段，和其他题目同一套读法 */}
          <View className="flex flex-row items-center justify-between mb-2">
            <Text className="block text-base font-semibold text-foreground">题目区</Text>
            <Text className="block text-sm text-muted-foreground">图片 / 文字 / 切图</Text>
          </View>

          <Card className="rounded-2xl border-border overflow-hidden mb-4">
            <Image
              src={item.url || ''}
              mode="widthFix"
              style={{ width: '100%' }}
              onClick={() => Taro.previewImage({ current: item.url || '', urls: [item.url || ''] })}
            />
          </Card>

          {/* 图片条目详情也要能编辑（思傅 2026-10-21 规则：点开图片可编辑）：
              编辑结果 attach 上传 → 原位替换该条目的 file_key（与首页一致，不新建条目）。
              思傅 2026-10-23：图片条目删除 = 删整条（图即条目），确认后走 handleDelete；
              再加「识别」——图片条目（只有图片的题目）也能 OCR 提取文字存进题干。 */}
          <View className="flex flex-row items-center justify-between mb-4">
            <Text className="block text-xs text-muted-foreground">点图看大图 ·「编辑」裁剪/旋转/黑白/高清 ·「识别」提取文字</Text>
            <View className="flex flex-row items-center gap-2">
              <View
                className="px-3 rounded-lg"
                style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', paddingTop: 6, paddingBottom: 6 }}
                onClick={() => handleEditImage(item.url || item.thumb_url || '')}
              >
                <Text className="block text-xs" style={{ color: BRAND_TEXT }}>编辑</Text>
              </View>
              <View
                className="px-3 rounded-lg"
                style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', paddingTop: 6, paddingBottom: 6 }}
                onClick={() => { if (!ocrBusy) void handleOcrImage(item.url || item.thumb_url || '') }}
              >
                <Text className="block text-xs" style={{ color: BRAND_TEXT }}>{ocrBusy ? '识别中' : '识别'}</Text>
              </View>
              <View
                className="px-3 rounded-lg"
                style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', paddingTop: 6, paddingBottom: 6 }}
                onClick={handleDelete}
              >
                <Text className="block text-xs" style={{ color: BRAND_TEXT }}>删除</Text>
              </View>
            </View>
          </View>

          {/* 题干（思傅 2026-10-23）：图片条目此前没有题干区——识别出的文字无处可存。
              这里补上题目编辑卡片（与题目条目同款：符号栏 + Textarea），
              识别结果面板「追加/替换」写入 qContent，底部「保存修改」统一入库
              （handleSave 早已带 question_content）。
              🔴 D-164：两个分支统一走 qTextVisible，恢复 D-124「有字就展开」；
              文字只在这套 Textarea 里出现一遍，下方配图区只显示图。 */}
          {qTextVisible ? (
            <>
              <View className="flex flex-row items-center justify-between mb-2">
                <Text className="block text-sm font-medium text-foreground">题干文字</Text>
                <View className="block text-sm" style={{ color: BRAND_TEXT }} onClick={() => setQTextOpen(false)}>收起</View>
              </View>
              <MathSymbolBar onInsert={insertQuestionSymbol} />
              <Card className="rounded-2xl border-border p-4 mb-4" id="question-box">
                <Textarea
                  className="border-0 ring-0 focus-within:ring-0 rounded-xl"
                  // autoHeight + 同一个 minHeight 写给内层：框随内容长高（长按选文字不用在
                  // 小框里内部滚动），内容少时也不会塌成一行（见 ui/textarea.tsx 注释）
                  autoHeight
                  style={{ minHeight: 96 }}
                  value={qContent}
                  placeholder="题目内容（可点「识别」从图片提取）"
                  maxlength={-1}
                  cursor={qCaret.cursor}
                  focus={qCaret.focus}
                  // 键盘避让 + iOS 光标摆位（D-213）：由 Textarea 统一调，带「光标行」比例
                  revealBox={{ selector: '#question-box', reveal: kb.reveal, reportKeyboardHeight: kb.reportKeyboardHeight, visibleHeight: textVisibleH }}
                  // ⚠️ 必须当场 setState（2026-10-31 第十一轮实测结论）：
                  //    下发的 value 只要等于原生文本，微信就不会重建文本、不会动光标；
                  //    藏进 ref 反而会让 state 滞后 ⇒ 下一次 commit 下发旧值 ⇒ 覆盖用户输入。
                  onInput={(e) => { setQContent(e.detail.value); qDraftRef.current = e.detail.value; qCaret.track(e.detail.cursor, e.detail.value); dirtyRef.current = true }}
                  // 失焦/聚焦补记光标：手指点选位置没有 input 事件，只有 blur/focus 的
                  // detail 带 cursor（否则符号会插到上一次打字的位置，思傅 2026-10-29）
                  // ⚠️ 2026-12-03 实测更正：微信 WebView 的 **focus 事件 detail 只有
                  //   {value, height}，没有 cursor**（只有 blur / input 带）。所以下面
                  //   聚焦这一路在真机拿到的 `c` 是 undefined —— 「插符号插到上次位置」
                  //   仍靠 blur 记下的位置兜底，而不是靠 focus。别再把「focus 带 cursor」
                  //   当成前提去改 `reveal` 的口径（D-207 第一版就栽在这里）。
                  // 失焦还要把受控 focus 一起落下，否则状态与原生不一致，用户会收不起键盘
                  onBlur={(e) => { setQContent(qDraftRef.current); qCaret.blur((e.detail as { cursor?: number } | undefined)?.cursor) }}
                  onFocus={(e) => { const c = (e.detail as { cursor?: number } | undefined)?.cursor; qCaret.track(c); revealQuestionBox(c) }}
                />
                <MathSymbolDock
                  open={symPanel === 'question'}
                  onOpen={() => openSymbolPanel('question')}
                  onBackToKeyboard={backToKeyboard}
                  onInsert={insertQuestionSymbol}
                  height={symPanelH}
                />
              </Card>
            </>
          ) : (
            <View
              className="rounded-2xl border border-dashed border-border px-4 py-3 mb-4"
              id="question-box"
              onClick={() => setQTextOpen(true)}
            >
              <Text className="block text-sm text-muted-foreground">＋ 补充/校对题干文字（可选）· 图上点「识别」可直接提取</Text>
            </View>
          )}

          {figureSection}

          <View className="flex flex-row items-center justify-between bg-muted rounded-xl px-4 py-3 mb-4">
            <View className="flex-1">
              <Text className="block text-sm font-medium text-foreground">归属学科</Text>
              <Text className="block text-xs text-muted-foreground">用于归档与筛选</Text>
            </View>
            <Picker
              mode="selector"
              range={subjects}
              rangeKey="name"
              value={Math.max(0, subjects.findIndex((s) => s.id === subjectId))}
              onChange={async (e) => {
                const sid = subjects[Number(e.detail.value)]?.id || subjectId
                setSubjectId(sid)
                try {
                  await updateQuestion(id, { subject_id: sid })
                } catch (err) {
                  console.error(err)
                }
              }}
            >
              <View className="px-3 py-1 rounded-lg" style={{ backgroundColor: 'rgba(16, 185, 129,0.08)' }}>
                <Text className="block text-sm text-brand-text">
                  {subjects.find((s) => s.id === subjectId)?.name || '选择学科'}
                </Text>
              </View>
            </Picker>
          </View>

          <View className="flex flex-row gap-3">
            <Button variant="outline" className="flex-1 h-11 rounded-xl" onClick={toggleReviewBook}>
              <Text className="block text-sm">{item.in_review_book ? '移出复习本' : '加入复习本'}</Text>
            </Button>
            <Button variant="outline" className="flex-1 h-11 rounded-xl" onClick={handleDelete}>
              <Text className="block text-sm" style={{ color: BRAND_TEXT }}>删除</Text>
            </Button>
          </View>

          <View className="flex flex-row items-center justify-between mb-2">
            <Text className="block text-base font-semibold text-foreground">解答区</Text>
            <Text className="block text-sm text-muted-foreground">图片或文字，可同时存在</Text>
          </View>

          {/* 思傅 2026-10-22 / 2026-10-26：图片类题目也要支持答案输入与联网搜题。
              答案与解题过程合并成一个框（页面统管，底部「保存修改」一次写 answer+solution），
              AnswerEditor 只留附件/搜题能力；后端 update() 对 content 做局部合并、不校验 kind。 */}
          <AnswerSolutionEditor
            value={answerDraft}
            cursor={aCaret.cursor}
            focus={aCaret.focus}
            // ⚠️ 同上：实时同步 state，别藏 ref
            onInput={(v, c) => { setAnswerDraft(v); aDraftRef.current = v; aCaret.track(c, v); dirtyRef.current = true }}
            onCaret={(c) => aCaret.track(c)}
            onBlurCaret={(c) => { setAnswerDraft(aDraftRef.current); aCaret.blur(c) }}
            onInsert={insertAnswerSymbol}
            revealBox={{ selector: '#answer-box', reveal: kb.reveal, reportKeyboardHeight: kb.reportKeyboardHeight, visibleHeight: textVisibleH }}
          />
          <MathSymbolDock
            open={symPanel === 'answer'}
            onOpen={() => openSymbolPanel('answer')}
            onBackToKeyboard={backToKeyboard}
            onInsert={insertAnswerSymbol}
            height={symPanelH}
          />

          <AnswerEditor
            item={item}
            hideTextBox
            onSaved={(updated) => setItem(updated)}
            onAdopt={(a, s) => {
              // 采纳搜题/AI 结果：刷进合并编辑框（用户再点「保存修改」才真正入库）
              const merged = joinAnswerSolution(latexToReadable(a), latexToReadable(s))
              aDraftRef.current = merged
              setAnswerDraft(merged)
              dirtyRef.current = true
            }}
          />

        <View style={{
          position: 'fixed', bottom: 0, left: 0, right: 0,
          display: 'flex', flexDirection: 'row', gap: '12px',
          paddingTop: '12px', paddingLeft: '16px', paddingRight: '16px',
          // D-144：贴底按钮避开 iPhone 安全区（安卓 bottomBarPadding() 就是 12）
          paddingBottom: `${bottomBarPadding()}px`,
          backgroundColor: '#fff', borderTop: '1px solid #ece8e0', zIndex: 100,
        }}
        >
          <Button className="flex-1 h-11 rounded-xl" disabled={saving} onClick={handleSave}>
            <Text className="block text-sm">{saving ? '保存中…' : '保存修改'}</Text>
          </Button>
        </View>

        {/* ⭐ 思傅 2026-10-21 修：kind=image 分支此前早 return，没挂载 ImageEditor，
            「编辑」点了没反应。此处补挂载，点编辑/保存即替换该条目的 file_key。 */}
        <ImageEditor
          visible={!!editorImg}
          src={editorImg}
          maxSide={PRINT_MAX_SIDE}
          enableSaveToInbox={false}
          confirmText="保存并替换原图"
          onCancel={() => { setEditorImg(''); setEditorTarget('question') }}
          onConfirm={(p) => void handleEditorConfirm(p)}
          // P-073 / S1b：后端成品已入库 ⇒ 直接换 file_key，不再二次上传
          onConfirmUploaded={(r) => void handleEditorConfirm(r)}
        />

        {/* P-034 / D-155：内嵌图新增与重框共用。远程图（题面图/已入库内嵌图）走后端高分直裁，
            本地拍照图自动回退 Canvas；两条结果都汇入 handleFigureUploaded 统一登记。 */}
        <ImageEditor
          visible={!!figEditorSrc}
          src={figEditorSrc}
          maxSide={PRINT_MAX_SIDE}
          cropOnly
          highResCrop
          enableSaveToInbox={false}
          confirmText={reframeSlot !== null ? '确认重框' : '插入题干'}
          onCancel={() => { setFigEditorSrc(''); setReframeSlot(null) }}
          onConfirm={(p) => void handleFigureCropConfirm(p)}
          onConfirmUploaded={(r) => handleFigureUploaded(r)}
        />

        {/* 识别结果面板（D4 收敛：与识别页同一个 OCR 面板；图片条目分支同样挂载，
            写入目标仍是本题题干，由底部「保存修改」统一入库） */}
        {renderOcrSheet()}

        {editorBusy ? (
          <View style={{ position: 'fixed', left: 0, top: 0, right: 0, bottom: 0, zIndex: 300 }} />
        ) : null}
      </KeyboardScrollView>
    )
  }

  return (
    <>
    <KeyboardScrollView kb={kb} className={`h-full bg-background ${fontClass}`} contentClassName="px-4 pt-4 pb-32">
        {item && (
          <View className="flex flex-row items-center justify-between mb-4">
            <View className="flex flex-row items-center gap-2">
              <View className={`flex flex-row items-center gap-2 rounded-full border px-3 py-1 ${color.badge}`}>
                <View className={`w-2 h-2 rounded-full ${color.dot}`} />
                <Text className="block text-xs">{curSubject?.name || '未分类'}</Text>
              </View>
              <Picker
                mode="selector"
                range={subjects}
                rangeKey="name"
                value={Math.max(0, subjects.findIndex((s) => s.id === subjectId))}
                onChange={(e) => setSubjectId(subjects[Number(e.detail.value)]?.id || subjectId)}
              >
                <View className="px-3 py-1 rounded-full" style={{ backgroundColor: 'rgba(16, 185, 129,0.08)' }}>
                  <Text className="block text-xs text-brand-text">切换学科</Text>
                </View>
              </Picker>
            </View>
            <View
              className="block text-xs text-primary"
              onClick={toggleReviewBook}
            >
              {item.in_review_book ? '★ 已加入复习本' : '☆ 加入复习本'}
            </View>
          </View>
        )}

        {/* D-112：开关回到本义「已掌握」——家长手标，决定汇总导出是否纳入这题。
            它**不写回系统掌握判定**：出本仍由连续做对走完档数决定（M7：做成的次数 > 夸出来的信心感）。
            两权分治、不打架：手标管"进不进卷"，系统判定管"出不出本"。文案讲清边界，
            避免家长以为点一下就等于系统认定学会了。 */}
        <View className="flex flex-row items-center justify-between bg-muted rounded-xl px-4 py-3 mb-2">
          <View className="flex-1">
            <Text className="block text-sm font-medium text-foreground">已掌握</Text>
            <Text className="block text-xs text-muted-foreground">你手动标记这题已掌握，汇总导出默认不含它；这只影响是否进卷，不影响复习。系统按所选档数连续做对后会自动移出复习本。</Text>
          </View>
          <Switch checked={mastered} onCheckedChange={(v) => setMastered(v)} />
        </View>
        {/* 手标已掌握 ≠ 出本：仍在复习本里会照常到期，明说一句免得家长以为标过就不再提醒 */}
        {mastered && item?.in_review_book && (
          <Text className="block text-xs text-muted-foreground mb-4">
            这题已手标「已掌握」，默认不进汇总，但仍在复习本中、会照常提醒。若不想再复习它，点上方「★ 已加入复习本」暂停。
          </Text>
        )}

        {/* D-162：三段式第一段。原图 + 题干文字 + 切图预览都归题目区，
            解答图/文字解析一律不插在这一段里。 */}
        <View className="flex flex-row items-center justify-between mb-2">
          <Text className="block text-base font-semibold text-foreground">题目区</Text>
          {item?.content?.question_label ? (
            <View style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', borderRadius: 6, paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}>
              <Text className="block text-xs" style={{ color: BRAND_TEXT }}>{item.content.question_label}</Text>
            </View>
          ) : null}
        </View>
        {item?.question_image_urls?.length ? (
          <View className="mb-4">
            <View className="flex flex-row items-center justify-between mb-2">
              <Text className="block text-sm font-medium text-foreground">题目原图</Text>
              <Text className="block text-xs text-muted-foreground">点图看大图 ·「编辑」裁剪/黑白/高清 ·「识别」提文字</Text>
            </View>
            {item.question_image_urls.map((u) => (
              <View key={u} className="mb-2">
                {/* P-040/D-124：缩略图 → 全宽。旧版 144px 方框既看不清题面、又用 aspectFill 裁掉边缘，
                    家长必须点开大图才能确认"存对了没"——主视觉等于不存在。 */}
                <View className="rounded-2xl border border-border overflow-hidden" style={{ backgroundColor: '#FCFBF8' }}>
                  <Image
                    src={u}
                    mode="widthFix"
                    style={{ width: '100%' }}
                    onClick={() => Taro.previewImage({ current: u, urls: item.question_image_urls || [u] })}
                  />
                </View>
                <View className="flex flex-row items-center justify-end gap-2 mt-2">
                  <View
                    className="px-3 rounded-lg"
                    style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', paddingTop: 4, paddingBottom: 4 }}
                    onClick={() => handleEditImage(u)}
                  >
                    <Text className="block text-xs" style={{ color: BRAND_TEXT }}>编辑</Text>
                  </View>
                  <View
                    className="px-3 rounded-lg"
                    style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', paddingTop: 4, paddingBottom: 4 }}
                    onClick={() => void handleMoveImage('question', u)}
                  >
                    <Text className="block text-xs" style={{ color: BRAND_TEXT }}>转到解答</Text>
                  </View>
                  <View
                    className="px-3 rounded-lg"
                    style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', paddingTop: 4, paddingBottom: 4 }}
                    onClick={() => { if (!ocrBusy) void handleOcrImage(u) }}
                  >
                    <Text className="block text-xs" style={{ color: BRAND_TEXT }}>{ocrBusy ? '识别中' : '识别'}</Text>
                  </View>
                  <View
                    className="px-3 rounded-lg"
                    style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', paddingTop: 4, paddingBottom: 4 }}
                    onClick={() => void handleDeleteImage('question', u)}
                  >
                    <Text className="block text-xs" style={{ color: BRAND_TEXT }}>删除</Text>
                  </View>
                </View>
              </View>
            ))}
          </View>
        ) : null}

        {!item?.question_image_urls?.length && !item?.answer_image_urls?.length && item?.image_urls?.length ? (
          <View className="mb-4">
            <View className="flex flex-row items-center justify-between mb-2">
              <Text className="block text-xs text-muted-foreground">图片</Text>
              <Text className="block text-xs text-muted-foreground">点图看大图 ·「删除」移除该图</Text>
            </View>
            <View className="flex flex-row flex-wrap gap-3">
              {item.image_urls.map((u) => (
                <View key={u} className="flex flex-col items-center" style={{ width: 96 }}>
                  <View className="w-24 h-24 rounded-lg overflow-hidden border border-border">
                    <Image
                      src={u}
                      mode="aspectFill"
                      style={{ width: '100%', height: '100%' }}
                      onClick={() => Taro.previewImage({ current: u, urls: item.image_urls || [u] })}
                    />
                  </View>
                  <View
                    className="px-[6px] rounded mt-1"
                    style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', paddingTop: 2, paddingBottom: 2 }}
                    onClick={() => void handleDeleteImage('legacy', u)}
                  >
                    <Text className="block text-xs" style={{ color: BRAND_TEXT }}>删除</Text>
                  </View>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {/* P-040/D-124（思傅 2026-11-21 14:05）：题干文字挪到图片之后、默认收起成一行入口。
            产品主路径是拍照存题 ⇒ 图片是正身、文字是可选增强；原先把一个 minHeight 128 的
            空框摆在首屏第一屏位，真正的题目原图压到下面，等于主视觉缺位
            （P-040 §4.4「detail 文字区默认收起」没做完的那一半）。
            功能一个不删：展开后就是原来的符号栏 + Textarea。 */}
        {qTextVisible ? (
          <>
            <View className="flex flex-row items-center justify-between mb-2">
              <Text className="block text-sm font-medium text-foreground">题干文字</Text>
              <View className="block text-sm" style={{ color: BRAND_TEXT }} onClick={() => setQTextOpen(false)}>收起</View>
            </View>
            <MathSymbolBar onInsert={insertQuestionSymbol} />
            <Card className="rounded-2xl border-border p-4 mb-4" id="question-box">
              <Textarea
                className="border-0 ring-0 focus-within:ring-0 rounded-xl"
                autoHeight
                style={{ minHeight: 128 }}
                value={qContent}
                placeholder="题目内容（点上方图片的「识别」可直接提取）"
                maxlength={-1}
                cursor={qCaret.cursor}
                focus={qCaret.focus}
                // 键盘避让 + iOS 光标摆位（D-213）：由 Textarea 统一调，带「光标行」比例
                revealBox={{ selector: '#question-box', reveal: kb.reveal, reportKeyboardHeight: kb.reportKeyboardHeight, visibleHeight: textVisibleH }}
                // ⚠️ 必须当场 setState（2026-10-31 第十一轮实测结论）：
                //    下发的 value 只要等于原生文本，微信就不会重建文本、不会动光标；
                //    藏进 ref 反而会让 state 滞后 ⇒ 下一次 commit 下发旧值 ⇒ 覆盖用户输入。
                onInput={(e) => { setQContent(e.detail.value); qDraftRef.current = e.detail.value; qCaret.track(e.detail.cursor, e.detail.value); dirtyRef.current = true }}
                onBlur={(e) => { setQContent(qDraftRef.current); qCaret.blur((e.detail as { cursor?: number } | undefined)?.cursor) }}
                onFocus={(e) => { const c = (e.detail as { cursor?: number } | undefined)?.cursor; qCaret.track(c); revealQuestionBox(c) }}
              />
            <MathSymbolDock
              open={symPanel === 'question'}
              onOpen={() => openSymbolPanel('question')}
              onBackToKeyboard={backToKeyboard}
              onInsert={insertQuestionSymbol}
              height={symPanelH}
            />
            </Card>
          </>
        ) : (
          <View
            className="rounded-2xl border border-dashed border-border px-4 py-3 mb-4"
            id="question-box"
            onClick={() => setQTextOpen(true)}
          >
            <Text className="block text-sm text-muted-foreground">
              ＋ 补充题干文字（可选）· 图上点「识别」可直接提取
            </Text>
          </View>
        )}

        {figureSection}

        {/* P2-16 错因分析 */}
        {item?.content?.error_analysis?.label && (
          <Card className="rounded-2xl border p-4 mb-4" style={{ borderColor: 'rgba(16, 185, 129,0.25)', backgroundColor: 'rgba(16, 185, 129, 0.08)' }}>
            <Text className="block text-base font-semibold mb-1" style={{ color: BRAND_TEXT }}>错因分析</Text>
            <Text className="block text-sm font-medium text-foreground mb-1">{item.content.error_analysis.label}</Text>
            {item.content.error_analysis.reason && (
              <Text className="block text-xs text-muted-foreground mb-1">{item.content.error_analysis.reason}</Text>
            )}
            {item.content.error_analysis.suggestion && (
              <Text className="block text-xs text-muted-foreground">{item.content.error_analysis.suggestion}</Text>
            )}
          </Card>
        )}

        {/* C4 复习排程（分散练习 d = 0.85；plan 由后端现算下发）
            ⚠️ 只在「已在复习本」时显示：不在本里的题还没有排程，
            显示「第 1/5 档 + 做对了」会让人以为排程已经开始工作。
            P-033（C）：毕业题已自动出本，但**必须照样显示**这块——
            否则家长只看到「不在复习本」，无法区分「我暂停了它」和「系统判定我掌握了」。 */}
        {item && plan && (plan.in_review_book || plan.status === 'graduated') && (
          <Card className="rounded-2xl border-border p-4 mb-4">
            <View className="flex flex-row items-center justify-between mb-1">
              <Text className="block text-base font-semibold text-foreground">复习排程</Text>
              <Text className="block text-xs text-muted-foreground">
                {plan.status === 'graduated'
                  ? `已走完 ${plan.total_stages} 档`
                  : `第 ${Math.min(plan.review_count + 1, plan.total_stages)}/${plan.total_stages} 档`}
              </Text>
            </View>
            <Text className="block text-xs text-muted-foreground mb-2">
              {plan.status === 'graduated'
                ? `${plan.total_stages} 档都做对了，系统判定已掌握，已自动移出复习本${plan.review_lapses > 0 ? ` · 曾做错 ${plan.review_lapses} 次` : ''}`
                : plan.status === 'due'
                  ? (plan.overdue_days > 0 ? `已逾期 ${plan.overdue_days} 天，今天补上` : '今天就该复习')
                  : plan.status === 'unscheduled'
                    ? '未排程（移出复习本会取消排程）'
                    : `下次：${planTextOf(plan)}${plan.review_lapses > 0 ? ` · 曾做错 ${plan.review_lapses} 次` : ''}`}
            </Text>
            <View className="flex flex-row items-center gap-1 flex-wrap mb-3">
              {plan.schedule.map((s) => (
                <View key={s.stage} className="flex flex-col items-center px-1">
                  <View
                    className={`w-6 h-6 rounded-full flex items-center justify-center ${s.done ? 'border-0' : s.current ? 'border-2' : 'bg-muted border border-border'}`}
                    style={s.done ? { backgroundColor: BRAND } : s.current ? { borderColor: BRAND } : undefined}
                  >
                    <Text
                      className="text-xs"
                      style={s.done ? { color: BRAND_FOREGROUND } : s.current ? { color: BRAND_TEXT } : undefined}
                    >
                      {s.done ? '✓' : s.stage}
                    </Text>
                  </View>
                  <Text className="block text-xs text-muted-foreground mt-1">{s.interval_days}天</Text>
                </View>
              ))}
            </View>
            {plan.status !== 'graduated' && (
              <View className="flex flex-row items-center gap-2">
                <Button
                  variant="outline"
                  className="h-9 rounded-lg px-3 flex-1"
                  onClick={() => handleReview('wrong')}
                  disabled={reviewing}
                >
                  <Text className="block text-xs" style={{ color: DANGER }}>
                    {reviewing ? '记录中…' : '做错了'}
                  </Text>
                </Button>
                <Button className="h-9 rounded-lg px-3 flex-1" onClick={() => handleReview('correct')} disabled={reviewing}>
                  <Text className="block text-xs" style={{ color: BRAND_FOREGROUND }}>
                    {reviewing ? '记录中…' : '做对了'}
                  </Text>
                </Button>
              </View>
            )}
            <Text className="block text-xs text-muted-foreground mt-2">
              做对推进一档、做错回到第 1 档明天再来；走完所选档数即自动移出复习本。分几次复习，比一次做三遍记得更久。
            </Text>
          </Card>
        )}

        {/* D-162（思傅 2026-11-27）：详情页三段式「题目区 → 解答区 → 相似/变式题区」。
            解答图就是答案的图片形态（content.answer_images），必须排在题干与切图之后；
            D-124 早期把它插在题目原图和题干文字之间，家长读到一半突然出现解题过程，
            下一屏又是空题干，误以为那张图是题目的一部分。 */}
        <View className="flex flex-row items-center justify-between mb-2">
          <Text className="block text-base font-semibold text-foreground">解答区</Text>
          <Text className="block text-sm text-muted-foreground">图片或文字，可同时存在</Text>
        </View>

        {item?.answer_image_urls?.length ? (
          <View className="mb-4">
            <View className="flex flex-row items-center justify-between mb-2">
              <Text className="block text-sm font-medium text-foreground">解答图（答题卡）</Text>
              <Text className="block text-xs text-muted-foreground">点图看大图 ·「编辑」裁剪/旋转/黑白/高清 ·「识别」提取文字 ·「删除」移除</Text>
            </View>
            {item.answer_image_urls.map((u) => (
              <View key={u} className="mb-2">
                <View className="rounded-2xl border border-border overflow-hidden" style={{ backgroundColor: '#FCFBF8' }}>
                  <Image
                    src={u}
                    mode="widthFix"
                    style={{ width: '100%' }}
                    onClick={() => Taro.previewImage({ current: u, urls: item.answer_image_urls || [u] })}
                  />
                </View>
                <View className="flex flex-row items-center justify-end gap-2 mt-2">
                  {/* D-165：解答图与题面图同款编辑/识别能力——编辑原位替换 answer_images[index]，
                      识别结果进「答案与解题过程」（不是题干）。显式传 target，不靠图片内容猜归属。 */}
                  <View
                    className="px-3 rounded-lg"
                    style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', paddingTop: 4, paddingBottom: 4 }}
                    onClick={() => handleEditImage(u, 'answer')}
                  >
                    <Text className="block text-sm" style={{ color: BRAND_TEXT }}>编辑</Text>
                  </View>
                  <View
                    className="px-3 rounded-lg"
                    style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', paddingTop: 4, paddingBottom: 4 }}
                    onClick={() => void handleOcrImage(u, 'answer')}
                  >
                    <Text className="block text-sm" style={{ color: BRAND_TEXT }}>识别</Text>
                  </View>
                  <View
                    className="px-3 rounded-lg"
                    style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', paddingTop: 4, paddingBottom: 4 }}
                    onClick={() => void handleMoveImage('answer', u)}
                  >
                    <Text className="block text-xs" style={{ color: BRAND_TEXT }}>转到题目</Text>
                  </View>
                  <View
                    className="px-3 rounded-lg"
                    style={{ backgroundColor: 'rgba(16, 185, 129,0.08)', paddingTop: 4, paddingBottom: 4 }}
                    onClick={() => void handleDeleteImage('answer', u)}
                  >
                    <Text className="block text-xs" style={{ color: BRAND_TEXT }}>删除</Text>
                  </View>
                </View>
              </View>
            ))}
          </View>
        ) : null}

        {/* 答案区（思傅 2026-10-21 / 2026-10-26）：答案与解题过程合并成一个框，
            内容由页面 state（answerDraft）统管，底部「保存修改」一次写入 answer+solution；
            AnswerEditor 只负责附件（图片/文档/资料库）与联网搜题/AI 解题。
            ⚠️ 必须等 item 到位再挂载：AnswerEditor 的 useState 初值取 item.content，
            首帧 item=null 时渲染会 TypeError 崩整页（2026-10-22 详情页打不开根因，
            回归引入于 d3e4e98）。 */}
        {/* P-040/D-124：文字答案默认收起（本题已有解答图时）。
            图片形态的答案（答题卡图）已经在上面全宽展示，这里再给一个 128px 的空框，
            会被读成"还得把图里的答案手抄一遍"。有字 / 采纳搜题结果 → 自动展开，
            所以不会出现"搜了却看不见"。 */}
        {aTextVisible ? (
          <>
          <AnswerSolutionEditor
            value={answerDraft}
            onBoxFocus={(c) => revealAnswerBox(c)}
            cursor={aCaret.cursor}
            // ⚠️ 同上：实时同步 state，别藏 ref
            onInput={(v, c) => { setAnswerDraft(v); aDraftRef.current = v; aCaret.track(c, v); dirtyRef.current = true }}
            onCaret={(c) => aCaret.track(c)}
            onBlurCaret={(c) => { setAnswerDraft(aDraftRef.current); aCaret.blur(c) }}
            onInsert={insertAnswerSymbol}
            onCollapse={() => setATextOpen(false)}
            revealBox={{ selector: '#answer-box', reveal: kb.reveal, reportKeyboardHeight: kb.reportKeyboardHeight, visibleHeight: textVisibleH }}
          />
          <MathSymbolDock
            open={symPanel === 'answer'}
            onOpen={() => openSymbolPanel('answer')}
            onBackToKeyboard={backToKeyboard}
            onInsert={insertAnswerSymbol}
            height={symPanelH}
          />
          </>
        ) : (
          <View
            className="mt-4 rounded-2xl border border-dashed border-border px-4 py-3 mb-2"
            onClick={() => setATextOpen(true)}
          >
            <Text className="block text-sm font-semibold text-foreground mb-1">答案与解题过程</Text>
            <Text className="block text-sm text-muted-foreground">
              ＋ 用文字补充答案 / 解析（可选）
              {item?.answer_image_urls?.length ? ' · 本题已有解答图，导出时与文字一起带出' : ''}
            </Text>
          </View>
        )}

        {item && (
          <AnswerEditor
            item={item}
            hideTextBox
            onSaved={(updated) => setItem(updated)}
            onAdopt={(a, s) => {
              // 采纳搜题/AI 结果：刷进合并编辑框（用户再点「保存修改」才真正入库）
              const merged = joinAnswerSolution(latexToReadable(a), latexToReadable(s))
              aDraftRef.current = merged
              setAnswerDraft(merged)
              // P-040/D-124：采纳后必须展开，否则结果写进了一个收起的框 = 用户以为搜题失败
              setATextOpen(true)
              dirtyRef.current = true
            }}
          />
        )}

        {/* D-162：相似/变式题移到整页最末（仍默认收起、按需拉取）。
            思傅 2026-11-27 确认保留：算法只搜 kind=question，当前命中质量一般，
            但零成本且题库攒够后仍有用；关键是别让它把「答案与解题过程」挤到视觉子项。 */}
        <View className="mb-4">
          <View className="flex flex-row items-center justify-between mb-2" onClick={toggleSimilar}>
            <Text className="block text-base font-semibold text-foreground">相似 / 变式题</Text>
            <Text className="block text-xs text-muted-foreground">{similarOpen ? '收起 ▾' : '展开 ▸'}</Text>
          </View>
          {similarOpen && (
            similarLoading ? (
              <Text className="block text-xs text-muted-foreground">加载中…</Text>
            ) : similar.length ? (
              <View className="flex flex-col gap-2">
                {similar.map((s) => (
                  <View key={s.id} className="rounded-xl border border-border p-3">
                    <Text className="block text-sm text-foreground mb-1">{truncate(latexToReadable(s.question || '（无题面文本）'), 80)}</Text>
                    <View className="flex flex-row items-center justify-between">
                      <View className="flex flex-row gap-1 flex-wrap">
                        {s.shared_tags.map((t) => (
                          <Text key={t} className="block text-xs" style={{ color: BRAND_TEXT, backgroundColor: 'rgba(16, 185, 129, 0.08)' }}>
                            {t}
                          </Text>
                        ))}
                      </View>
                      <Text className="block text-xs text-muted-foreground">相似度 {Math.round(s.score * 100)}%</Text>
                    </View>
                  </View>
                ))}
              </View>
            ) : (
              <Text className="block text-xs text-muted-foreground">暂无相似错题（多在「最近题目」里多攒几道同知识点题后会显现）</Text>
            )
          )}
        </View>

        <View className="mt-6">
          <View className="block text-xs text-muted-foreground" onClick={handleDelete} style={{ color: BRAND_TEXT }}>
            删除这条记录
          </View>
      </View>

      <View style={{
        position: 'fixed', bottom: 0, left: 0, right: 0,
        display: 'flex', flexDirection: 'row', gap: '12px',
        paddingTop: '12px', paddingLeft: '16px', paddingRight: '16px',
        // D-144：同上，避开 iPhone 安全区（安卓恒 12px）
        paddingBottom: `${bottomBarPadding()}px`,
        backgroundColor: '#fff', borderTop: '1px solid #ece8e0', zIndex: 100,
      }}
      >
        <Button variant="outline" className="flex-1 h-11 rounded-xl" onClick={handlePrint}>
          <Text className="block text-sm">导出打印</Text>
        </Button>
        <Button className="flex-1 h-11 rounded-xl" disabled={saving} onClick={handleSave}>
          <Text className="block text-sm">{saving ? '保存中…' : '保存修改'}</Text>
        </Button>
      </View>
    </KeyboardScrollView>

      {/* 识别结果面板（D4：与识别页共用同一个 OCR 面板，勾选段落 → 追加/替换题干） */}
      {renderOcrSheet()}

      {/* 题面图编辑器：裁剪/旋转/黑白灰度/智能高清/去手写；点「保存并替换原图」才原位替换该图，不新建条目 */}
      <ImageEditor
        visible={!!editorImg}
        src={editorImg}
        maxSide={PRINT_MAX_SIDE}
        enableSaveToInbox={false}
        confirmText="保存并替换原图"
        onCancel={() => setEditorImg('')}
        onConfirm={(p) => void handleEditorConfirm(p)}
        // P-073 / S1b：后端成品已入库 ⇒ 直接换 file_key，不再二次上传
        onConfirmUploaded={(r) => void handleEditorConfirm(r)}
      />
      {/* P-034：题干内嵌图裁剪（相册/题面图来源共用） */}
      <ImageEditor
        visible={!!figEditorSrc}
        src={figEditorSrc}
        maxSide={PRINT_MAX_SIDE}
        cropOnly
        enableSaveToInbox={false}
        confirmText="插入题干"
        onCancel={() => setFigEditorSrc('')}
        onConfirm={(p) => void handleFigureCropConfirm(p)}
      />
      {editorBusy ? (
        <View style={{ position: 'fixed', left: 0, top: 0, right: 0, bottom: 0, zIndex: 300 }} />
      ) : null}
    </>
  )
}
