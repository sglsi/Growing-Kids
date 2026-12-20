import { View, Text, ScrollView } from '@tarojs/components'
import Taro, { useDidShow } from '@tarojs/taro'
import { useEffect, useState, useRef } from 'react'
import { FileSearch, FileText, Trash2, FolderMinus, FolderInput, Pencil, BookmarkMinus, Crop, Wand, Sparkles, Tag, Ellipsis, CirclePause, CircleAlert, RefreshCw } from 'lucide-react-taro'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/ui/feedback/empty-state'
import { HelpEntry } from '@/components/help-entry'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import ReviewItemCard from '@/components/review-item-card'
import ReviewQueue from '@/components/review-queue'
import ImageEditor from '@/components/image-editor'
import AnswerSheet from '@/components/answer-sheet'
import FilterHeader, {
  TagFilterBar, EmptyCard, BottomActionBar, ActionBtn,
} from '@/components/filter-header'
import SelectionBar, { CheckDot } from '@/components/selection-bar'
import SubjectBadge from '@/components/subject-badge'
import SegmentedTabs from '@/components/segmented-tabs'
import RenameDialog from '@/components/rename-dialog'
import BatchRenameDialog from '@/components/batch-rename-dialog'
import FolderPickerSheet from '@/components/folder-picker-sheet'
import ActionSheet, { type ActionSheetItem } from '@/components/action-sheet'
import { Input } from '@/components/ui/input'
// D-274 / GK-SRS-26：与资料库共用同一份目录树纯函数（面包屑 / 子文件夹 / 选择器）
import { folderPathOf, childFolders } from '@/lib/folder-tree'
import RangePicker, { getSinceFromRange, RANGE_VALUES, type RangeValue } from '@/components/range-picker'
import { confirmDelete, useSelection } from '@/lib/use-selection'
// P-063 P3（D-171）：记住上次筛选——只记学科与时间段，不记关键词/标签
import { FILTER_KEYS, recallFilter, rememberFilter } from '@/lib/filter-memory'
import {
  fetchSubjects, fetchTimeline, batchDeleteTimeline, removeFromReviewBook,
  updateTimeline, updateQuestion, uploadImage, replaceTimelineImage, replaceTimelineImageByKey, fetchReviewSummary, createLibrarySource,
  fetchDocuments, batchDeleteDocuments, deleteDocument, renameDocument,
  fetchDocumentFolders, createDocumentFolder, renameDocumentFolder, moveDocumentFolder, deleteDocumentFolder, moveDocumentToFolder,
  fetchPaused, restorePaused, fetchGraduateStages, setGraduateStages, pauseFromReviewBook,
  type Subject, type TimelineItem, type Paged, type ImageAction, type ReviewSummary, type DocItem, type DocumentFolder, type CropUploaded,
} from '@/services/api'
import { cacheGet, cacheSet, cacheListKey } from '@/services/cache'
import { openStorageFile, isPdfFile } from '@/services/net'
import { DANGER, INK, BRAND, BRAND_TEXT, BRAND_FOREGROUND, INK_FAINT } from '@/lib/theme'
import { formatDate, formatTime } from '@/types'
import { stageLabel } from '@/constants/labels'
import { hideLoadingSafe } from '@/lib/loading'
// D-144：底部抽屉最后一个操作项要让开 iOS 安全区（安卓恒 0）
import { getSafeAreaInsets } from '@/lib/safe-area'
import { askImportIntent, routeImportIntent } from '@/utils/import-intent'
import { useFontScaleClass } from '@/services/font-scale'

const PAGE_SIZE = 20

/**
 * P-033（D）单次复习队列上限。
 * GK-SRS-24 §4.2 建议一次 5–8 题；上限设 50 只为防止「攒了两个月」时
 * 一次拉太多卡住首帧，超出的题下次点「开始复习」再来（不丢，仍在本里到期）。
 */
const QUEUE_MAX = 50

/** 「更多操作」里可对图片执行的 AI 动作（与首页同一套，思傅 2026-10-23 对齐） */
const IMAGE_ACTIONS: { action: ImageAction | 'crop'; label: string; icon: any }[] = [
  { action: 'crop', label: '裁剪', icon: Crop },
  { action: 'auto', label: '自动调正', icon: Wand },
  { action: 'enhance', label: '智能高清', icon: Sparkles },
  // 去手写本版暂不接入（功能不完善），入口收起，实现保留
]

export default function SubjectPage() {
  const fontClass = useFontScaleClass()
  const [subjects, setSubjects] = useState<Subject[]>([])
  const [activeSubject, setActiveSubject] = useState('')
  const [keyword, setKeyword] = useState('')
  const [activeTag, setActiveTag] = useState('')
  const [range, setRange] = useState<RangeValue>('all')
  /**
   * D-268：请求序号（与首页同规则）。连点科目胶囊/搜索会并发多个 load，
   * 先发后到的旧响应会覆盖新筛选的列表 ⇒ 表现为「点了英语却是物理的题/空列表」。
   * 只有最新一发能写回 items/total/page/错误态。
   */
  const loadSeqRef = useRef(0)
  /**
   * D-268：时间段「自动」的锚点（最近一条题的时间）与它所属的筛选上下文。
   * ⛔ 不能跨科目/关键词/标签/到期复用——旧锚点属于别的列表，拿来算 since 会把新列表
   * 整段筛空，而且空结果不回写锚点 ⇒ 永久卡空（要等用户点「今天→自动」清锚点才恢复）。
   * `activeSinceRef` = 当前列表实际使用的 since：同筛选的刷新/翻页必须沿用它，
   * 不能每次按锚点重算（否则第 1 页不带 since、第 2 页带 since，分页对不上）。
   */
  const autoAnchorRef = useRef<{ key: string; ts?: string }>({ key: '', ts: undefined })
  const activeSinceRef = useRef<string | undefined>(undefined)
  const [items, setItems] = useState<TimelineItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  /** P-039/P1：列表加载失败且无缓存可显示时的显式错误态（失败≠「复习本还是空的」） */
  const [loadError, setLoadError] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [busy, setBusy] = useState(false)
  /** 复习排程汇总（今日该复习 / 未排程 / 已毕业）—— C4 */
  const [sum, setSum] = useState<ReviewSummary | null>(null)
  /** 只看今天该复习（含逾期） */
  const [dueOnly, setDueOnly] = useState(false)
  /**
   * P-033（D）复习队列。null = 不在队列里（显示普通列表）；
   * 非 null = 队列快照，覆盖层一次一题作答。
   *
   * 为什么存快照而不是边答边拉：队列是「今天这一批」的概念，中途拉取会让
   * 已答对的题（推进档位后不再到期）从列表里消失、序号错乱。快照期间的写入
   * 已逐条落库，退出时统一刷新（`exitQueue`）。
   */
  const [queueItems, setQueueItems] = useState<TimelineItem[] | null>(null)
  /** P-034 §3.6：队列里每题的「上次错因」label（点错后才显示，作答同屏不持有） */
  const [previousReasonLabels, setPreviousReasonLabels] = useState<Record<string, string>>({})
  /** P-034 §3.1 已暂停列表入口 */
  const [pausedItems, setPausedItems] = useState<TimelineItem[] | null>(null)
  /** P-034 §3.2 毕业档数（2 快节奏 / 5 标准） */
  const [graduateStages, setGraduateStagesState] = useState<2 | 5>(5)
  const sel = useSelection()

  /**
   * 顶部两个可切换的视图（思傅 2026-11-04 要求）。
   *
   * 起因：导出资料原本藏在二级页「汇总导出」的第二个 tab 里，而它本质上是
   * **复习产物的归档**，跟复习本是一件事。要看一份上次打过的卷子，得先点
   * 「汇总导出」再切 tab，路径绕。现在提到复习本顶部，与「科目」并列。
   *
   * ⚠️ 两个视图**各持一套选择态**（sel / selDocs）：共用一套会把「已选 3 道题」
   * 的状态带进资料列表，于是「删除」按钮对着资料执行、却按题目的 id 数确认数量。
   */
  const [view, setView] = useState<'subject' | 'docs'>('subject')
  const [docs, setDocs] = useState<DocItem[]>([])
  const [docsLoading, setDocsLoading] = useState(false)
  const [docsLoaded, setDocsLoaded] = useState(false)
  /**
   * 正在向服务端取最新列表（与 docsLoading 区分：那个只负责骨架屏）。
   * 静默刷新时列表留在屏上，但用户需要知道「我点的那一下确实在干活」，
   * 否则一次慢请求看起来就是「点了没反应」（iOS 真机反馈的观感根源之一）。
   */
  const [docsRefreshing, setDocsRefreshing] = useState(false)
  const [docFilter, setDocFilter] = useState<'all' | 'docx' | 'pdf'>('all')
  const [docsBusy, setDocsBusy] = useState(false)
  /** P-036 D2：我的文档——独立成品文件夹 + 学科筛选（'mixed'/'none' 为虚拟项） */
  const [docFolders, setDocFolders] = useState<DocumentFolder[]>([])
  const [activeFolder, setActiveFolder] = useState<string>('root')
  const [docSubject, setDocSubject] = useState<string>('')
  /** D-274（GK-SRS-26 P1）：我的文档标题搜索词（只按文件名匹配，不搜正文） */
  const [docKeyword, setDocKeyword] = useState('')
  /** D-274（P2/P3）：目录选择抽屉——移动单份成品 / 文件夹 / 批量成品 */
  const [folderPicker, setFolderPicker] = useState<{ kind: 'doc' | 'folder' | 'batch'; id: string; name: string; ids?: string[] } | null>(null)
  /** D-274（P3）：批量命名目标（复用 BatchRenameDialog 模板） */
  const [batchRenameTargets, setBatchRenameTargets] = useState<DocItem[] | null>(null)
  /** D-274（P2）：页内菜单（卡片 ⋯ / 文件夹 ⋯）——不再用原生 actionSheet，杜绝两级原生嵌套被微信吞 */
  const [docMenu, setDocMenu] = useState<DocItem | null>(null)
  const [folderMenu, setFolderMenu] = useState<DocumentFolder | null>(null)
  /** 文件夹新建/重命名弹层（复用 RenameDialog，见其条件渲染约定） */
  const [folderDialog, setFolderDialog] = useState<{ mode: 'create' | 'rename'; id?: string; initial: string } | null>(null)
  const [renameDoc, setRenameDoc] = useState<DocItem | null>(null)
  const selDocs = useSelection()
  /** D-140：文档列表请求序号（并发刷新时只让最新一发写回状态，见 loadDocs） */
  const docsSeqRef = useRef(0)
  /**
   * 固定顶栏高度（实测，不写死）。
   *
   * 顶栏高度会变：①「科目 / 导出资料」两个视图的头不一样高；② 标签行
   * （TagFilterBar）只在 tagPool 非空时渲染。写死一个常量必然出现「要么压住
   * 第一张卡、要么顶上留一条白缝」——2026-11-04 实测同一份代码两次量到
   * 189 与 237 两个值，就是标签行迟到/早退造成的。
   */
  const [headerH, setHeaderH] = useState(192)
  // 图片编辑器状态（思傅 2026-10-22：复习本与首页同一套规则——点图片可直接编辑）
  const [editorItem, setEditorItem] = useState<TimelineItem | null>(null)
  // 答案面板的目标题目（思傅 2026-10-21）
  const [answerItem, setAnswerItem] = useState<TimelineItem | null>(null)
  const [editorSrc, setEditorSrc] = useState('')
  const [editorAction, setEditorAction] = useState<ImageAction | null>(null)
  const [editorTarget, setEditorTarget] = useState<'item' | 'questionImage'>('item')
  const [editorIndex, setEditorIndex] = useState(0)
  const [savingEdit, setSavingEdit] = useState(false)
  // 列表滚动位置（思傅 2026-10-21 / 2026-10-22 增强：与首页同一规则，按 id 锚回原题）
  const [scrollTop, setScrollTop] = useState(0)
  const scrollRef = useRef(0)
  /** D-289：用户滚动后把受控 scrollTop state 同步回原生位置的防抖计时器（与首页同根因修复） */
  const scrollSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (scrollSyncTimerRef.current) { clearTimeout(scrollSyncTimerRef.current); scrollSyncTimerRef.current = null }
  }, [])
  const restoredRef = useRef(false)
  /** 待恢复的题目 id（仅「从详情返回」路径写入；列表内操作不写 → 不会误滚） */
  const pendingRestoreIdRef = useRef<string>('')
  /** 离开本页去详情前，记录点的是哪道题，回来时按 id 锚回原题 */
  const restoreItemIdRef = useRef<string>('')
  // 「更多操作」弹层（思傅 2026-10-23：复习本条目也要有「…」——编辑/改分类/移出复习本/删除）
  const [moreItem, setMoreItem] = useState<TimelineItem | null>(null)
  // 学科选择弹层（「…」→ 修改分类）
  const [pickerItem, setPickerItem] = useState<TimelineItem | null>(null)

  /** 按题目 id 把列表滚到该题顶部附近（Taro 受控 scrollTop：值不变不触发滚动，故先偏移再归位） */
  const scrollToItemById = (id: string, extra = 0) => {
    const q = Taro.createSelectorQuery()
    q.select('#list-scroll').scrollOffset()
    q.select('#list-scroll').boundingClientRect()
    q.select(`#tl-item-${id}`).boundingClientRect()
    q.exec((res: any) => {
      const so = res[0] as { scrollTop: number } | null
      const sv = res[1] as { top: number } | null
      const it = res[2] as { top: number } | null
      if (!so || !sv || !it) return
      const target = Math.max(0, so.scrollTop + (it.top - sv.top) - extra)
      setScrollTop(target - 1)
      setTimeout(() => setScrollTop(target), 40)
    })
  }

  // 从当前页数据里汇总出现过的标签，供筛选
  const tagPool = Array.from(new Set(items.flatMap((it) => it.tags || []))).slice(0, 12)

  /** D-268：筛选上下文指纹（不含时间段/页码）——'auto' 锚点只在这个上下文里有效 */
  const reviewCtxKey = (subjectId: string, kw: string, tag: string, due: boolean) =>
    `${subjectId}|${kw || ''}|${tag || ''}|${due ? 1 : 0}`

  /**
   * D-268：算一次查询的 since。
   * 固定档按档位算；'auto' 只在锚点属于同一筛选上下文时按它取 1/3/7/30 天窗口，
   * 否则不带 since（先把这个筛选的全量拿到、由结果首条重新定锚）。
   */
  const sinceFor = (r: RangeValue, subjectId: string, kw: string, tag: string, due: boolean): string | undefined => {
    if (r !== 'auto') return getSinceFromRange(r)
    const anchor = autoAnchorRef.current
    if (anchor.key !== reviewCtxKey(subjectId, kw, tag, due)) return undefined
    return getSinceFromRange('auto', anchor.ts)
  }

  /**
   * 加载复习本列表。
   * ⚠️ silent（思傅 2026-10-23 修「移出/加入复习本后跳到第 1 题」）：
   * 列表内写操作后缓存已被 api.ts 失效，非 silent 的 load 会 setLoading(true) →
   * 骨架屏替换整个列表 → ScrollView 内容塌缩 → 滚动位置被钳到顶部。
   * silent = 不置 loading、不显骨架，旧列表留屏，后台静默替换（与首页同规则）。
   */
  const load = async (opts: { subjectId: string; keyword: string; tag: string; page: number; since?: string; append?: boolean; silent?: boolean; due?: boolean }) => {
    const { subjectId, keyword: kw, tag, page: p, since, append, silent } = opts
    const due = opts.due ?? dueOnly
    const seq = ++loadSeqRef.current
    if (append) setLoadingMore(true)
    else {
      setLoadingMore(false)
      if (!silent) setLoading(true)
    }
    // 新一轮加载开始：清掉上一轮的失败标记（P-039/P1 错误态）
    if (!append) setLoadError(false)
    // SWR（思傅 2026-10-21）：只对「第一页、非追加」查询读缓存——
    // 分页追加的中间页缓存意义小且 key 会膨胀；写操作已在 api.ts 失效 tl 域。
    const listKey = append
      ? ''
      : cacheListKey('tl', { scope: 'review', subjectId, keyword: kw, tag, since: since || '', due: due ? '1' : '', page: p, pageSize: PAGE_SIZE })
    const cached = listKey ? cacheGet<Paged<TimelineItem>>(listKey) : null
    if (cached && !append) {
      setItems(cached.list)
      setTotal(cached.total)
      setPage(cached.page)
      activeSinceRef.current = since
      if (!silent) setLoading(false)
    }
    try {
      const res = await fetchTimeline({
        scope: 'review',
        subjectId: subjectId || undefined,
        keyword: kw || undefined,
        tag: tag || undefined,
        since,
        due: due || undefined,
        page: p,
        pageSize: PAGE_SIZE,
      })
      // D-268：本次响应已过期（期间切了筛选/搜索/翻页）⇒ 丢弃，别覆盖新结果
      if (seq !== loadSeqRef.current) return
      setItems((prev) => (append ? [...prev, ...res.list] : res.list))
      if (!append) setLoadError(false)
      setTotal(res.total)
      setPage(res.page)
      if (listKey) cacheSet(listKey, res)
      if (!append) {
        // 当前列表实际用的 since（刷新/翻页沿用）
        activeSinceRef.current = since
        // D-268：锚点连同它的筛选上下文一起记；空结果清掉时间戳（不能让旧锚点继续卡空列表）
        const ts = res.list[0] ? (res.list[0].added_to_review_at || res.list[0].created_at) || undefined : undefined
        autoAnchorRef.current = { key: reviewCtxKey(subjectId, kw, tag, due), ts }
      }
    } catch (e) {
      if (seq !== loadSeqRef.current) return
      console.error('加载复习本失败', e)
      // P-039/P1：有缓存或旧列表则静默保留（历史权衡不变）；
      // 完全无数据可显示时升级为显式错误态 + 重试，绝不伪装成「复习本还是空的」。
      if (!append && !cached && !items.length) setLoadError(true)
    } finally {
      // D-268：过期请求不许复位加载态/滚动锚（新请求自己会收尾）
      if (seq === loadSeqRef.current) {
        if (!silent) setLoading(false)
        setLoadingMore(false)
        // 列表已渲染出来（loading 结束）→ 按 id 锚回原题（双帧 + 先偏移再归位强制 Taro 触发滚动）
        const rid = pendingRestoreIdRef.current
        if (rid) {
          pendingRestoreIdRef.current = ''
          setTimeout(() => scrollToItemById(rid, 8), 60)
        }
      }
    }
  }

  const init = async () => {
    // P-063 P3（D-171）：导航带过来的学科（首页点学科进来）是一次性明确意图，
    // 优先于「上次筛选」；没有导航意图才用记忆值。
    const navSubject = Taro.getStorageSync('filter_subject_id') || ''
    if (navSubject) Taro.removeStorageSync('filter_subject_id')
    const preset = navSubject || recallFilter<string>(FILTER_KEYS.reviewSubject, '')
    // 时间段按记忆恢复；关键词与标签**不记**（临时意图 / 标签池随列表变化，记住了只会空页）
    const rememberedRange = recallFilter<RangeValue>(FILTER_KEYS.reviewRange, 'all', RANGE_VALUES)
    setActiveSubject(preset)
    setKeyword('')
    setActiveTag('')
    setRange(rememberedRange)
    // D-268：进入页面重置「自动」锚点（与旧行为一致：首屏的 auto 不带 since，不筛掉老题）
    autoAnchorRef.current = { key: '', ts: undefined }
    activeSinceRef.current = undefined
    sel.exit()

    /**
     * GK-23-20：学科 → 汇总 → 列表 三次网络往返原先**串行**，首屏等于「三段耗时相加」。
     * 三者互不依赖（列表只吃 subjectId 参数，不读 subjects 状态），并行后首屏≈最慢那段。
     * 失败互不影响：学科/汇总只影响胶囊与顶部横幅，列表才是主内容。
     */
    const subsTask = (async () => {
      if (subjects.length > 0) return
      const cachedSubs = cacheGet<Subject[]>('subj:list')
      if (cachedSubs) setSubjects(cachedSubs)
      const subs = await fetchSubjects()
      setSubjects(subs)
      if (subs.length) cacheSet('subj:list', subs)
      /**
       * P-063 P3：上次筛的学科可能已被删除（或换了账号）。
       * 原样恢复 ⇒ 永久空列表，用户只会以为「题目丢了」。这里校验一次：
       * 不在学科列表里就回落「全部」并静默重查，同时把记忆也改掉。
       */
      if (preset && subs.length > 0 && !subs.some((s) => s.id === preset)) {
        rememberFilter(FILTER_KEYS.reviewSubject, '')
        setActiveSubject('')
        void load({ subjectId: '', keyword: '', tag: '', page: 1, since: getSinceFromRange(rememberedRange) })
      }
    })().catch((e) => console.error('加载学科失败', e))
    const sumTask = fetchReviewSummary()
      .then(setSum)
      .catch((e) => console.error('加载复习排程失败', e))
    // P-034 §3.2：读毕业档数设置（失败按标准 5 兜底，不打扰）
    const stagesTask = fetchGraduateStages()
      .then((r) => setGraduateStagesState(r.stages))
      .catch((e) => console.error('加载复习档数失败', e))
    const listTask = load({
      subjectId: preset, keyword: '', tag: '', page: 1,
      // 恢复的时间段必须同步进首屏请求，否则会先按「全部」拉一遍再被筛（列表闪一下）
      since: getSinceFromRange(rememberedRange),
    })
    await Promise.all([subsTask, sumTask, stagesTask, listTask])
  }

  // ---------- 导出资料（2026-11-04 从 /pages/summary 的第二个 tab 迁入）----------

  /**
   * 加载导出资料列表。
   * ⚠️ silent：导出/删除后缓存已失效，非 silent 会把列表换成骨架屏 →
   * ScrollView 内容塌缩 → 滚动位置被钳到顶部（与首页/资料库同一条规则）。
   */
  const loadDocs = async (opts: { silent?: boolean; keyword?: string } = {}) => {
    // D-274：关键词只在确认/清空时落地（输入中不逐字发请求）；未传时沿用当前 state
    const kw = (opts.keyword !== undefined ? opts.keyword : docKeyword).trim()
    // SWR：先读缓存，后台刷新回写。P-036 D2：key 带 folder/subject 隔离筛选结果；D-274 再带 keyword。
    const listKey = cacheListKey('doc', { pageSize: 100, folderId: activeFolder, subjectId: docSubject, keyword: kw })
    const cached = cacheGet<{ total: number; list: DocItem[] }>(listKey)
    /**
     * D-140 请求序号：连点刷新 / 切筛选 / 返回页会并发几个请求，
     * 先发后到的旧响应会把新结果覆盖掉（看起来又是「没刷新」）。
     * 只有最新那一发允许写回状态。
     */
    const seq = ++docsSeqRef.current
    const latest = () => seq === docsSeqRef.current
    setDocsRefreshing(true)
    if (cached && latest()) {
      setDocs(cached.list || [])
      setDocsLoading(false)
    } else if (!opts.silent && latest()) {
      setDocsLoading(true)
    }
    try {
      const res = await fetchDocuments({
        pageSize: 100,
        folderId: activeFolder !== 'root' ? activeFolder : 'root',
        subjectId: docSubject || undefined,
        keyword: kw || undefined,
      })
      if (!latest()) return
      setDocs(res.list)
      setDocsLoaded(true)
      cacheSet(listKey, res)
    } catch (e) {
      console.error('[subject] 加载导出资料失败', e)
      if (!latest()) return
      // ⚠️ 不能静默：后端不通时列表显示「还没有导出过资料」，用户会以为资料丢了。
      // 本页**没有下拉刷新**，所以文案不能承诺下拉；同时复位 loaded，
      // 下次切回本视图会走非静默加载，不会永远停在过期/空列表。
      setDocsLoaded(false)
      Taro.showToast({ title: '资料列表没加载成功，请点「刷新」再试', icon: 'none' })
    } finally {
      if (latest()) {
        setDocsLoading(false)
        setDocsRefreshing(false)
      }
    }
  }

  // ---------- P-036 D2：我的文档文件夹（独立成品文件夹，不共享资料库） ----------
  const loadDocFolders = async () => {
    try {
      const list = await fetchDocumentFolders()
      setDocFolders(list)
      // D-274：当前浏览目录已被删（且无父级）→ 回根目录，避免停在空目录
      setActiveFolder((prev) => (prev !== 'root' && !list.some((f) => f.id === prev) ? 'root' : prev))
    } catch (e) {
      console.error('[subject] 加载成品文件夹失败', e)
    }
  }

  /** D-274：切换/进入目录（清选择态与搜索词；同目录重复点击只清搜索时重拉） */
  const goDocFolder = (id: string) => {
    selDocs.exit()
    const hadKeyword = docKeyword !== ''
    if (hadKeyword) setDocKeyword('')
    if (id === activeFolder) {
      if (hadKeyword) void loadDocs({ keyword: '', silent: true })
      return
    }
    setActiveFolder(id)
  }

  /** D-274 P1：提交/清空标题搜索（只按文件名匹配；与格式/学科/文件夹筛选叠加） */
  const applyDocKeyword = (kw: string) => {
    selDocs.exit()
    const next = kw.trim()
    setDocKeyword(kw)
    void loadDocs({ keyword: next, silent: true })
  }

  /** 文件夹新建/重命名确认（由 RenameDialog 调用） */
  const handleFolderDialogConfirm = async (value: string) => {
    if (!folderDialog) return
    try {
      if (folderDialog.mode === 'create') {
        await createDocumentFolder(value, activeFolder === 'root' ? null : activeFolder)
        Taro.showToast({ title: '已新建文件夹', icon: 'success' })
      } else if (folderDialog.id) {
        await renameDocumentFolder(folderDialog.id, value)
        Taro.showToast({ title: '已重命名', icon: 'success' })
      }
      setFolderDialog(null)
      await loadDocFolders()
    } catch (e) {
      console.error('[subject] 文件夹操作失败', e)
      Taro.showToast({ title: `操作失败：${e instanceof Error ? e.message.slice(0, 20) : '请重试'}`, icon: 'none' })
    }
  }

  /** D-274 P2：文件夹 ⋯ 页内菜单（重命名 / 移动到… / 删除文件夹） */
  const handleFolderActions = (f: DocumentFolder) => {
    setFolderMenu(f)
  }

  const FOLDER_MENU_ITEMS: ActionSheetItem[] = [
    { label: '重命名' },
    { label: '移动到…' },
    { label: '删除文件夹', danger: true },
  ]

  const handleFolderMenuPick = (index: number) => {
    const f = folderMenu
    setFolderMenu(null)
    if (!f) return
    if (index === 0) setFolderDialog({ mode: 'rename', id: f.id, initial: f.name })
    else if (index === 1) setFolderPicker({ kind: 'folder', id: f.id, name: f.name })
    else if (index === 2) void handleFolderDelete(f)
  }

  /** D-274 P2：删除文件夹——确认文案与资料库一致；里面的内容提升到上一级，不删文件 */
  const handleFolderDelete = async (f: DocumentFolder) => {
    const ok = await Taro.showModal({
      title: '删除文件夹',
      content: `「${f.name}」里的资料和子文件夹会移到上一级，不会删除文件。`,
    }).then((r) => !!r.confirm).catch(() => false)
    if (!ok) return
    setDocsBusy(true)
    try {
      const res = await deleteDocumentFolder(f.id)
      await loadDocFolders()
      // 删的是当前浏览目录 ⇒ 回到父级（父级不存在回根目录）
      if (activeFolder === f.id) setActiveFolder(f.parent_id || 'root')
      Taro.showToast({
        title: res.promoted_docs > 0 ? `已删除文件夹（${res.promoted_docs} 份资料移到上一级）` : '已删除文件夹',
        icon: 'success',
      })
      void loadDocs({ silent: true })
    } catch (e) {
      console.error('[subject] 删除文件夹失败', e)
      Taro.showToast({ title: `删除失败：${e instanceof Error ? e.message.slice(0, 20) : '请重试'}`, icon: 'none' })
    } finally {
      setDocsBusy(false)
    }
  }

  /** D-274：目录选择抽屉落地（成品 / 文件夹 / 批量成品逐条移动） */
  const handleFolderPickerPick = async (target: string | null) => {
    const p = folderPicker
    setFolderPicker(null)
    if (!p || docsBusy) return
    setDocsBusy(true)
    try {
      if (p.kind === 'batch') {
        // 后端只有单条 PATCH；逐条调用并统计，个别失败不掩盖已成功项、不回滚
        const ids = p.ids || []
        let ok = 0
        let failed = 0
        for (const id of ids) {
          try {
            await moveDocumentToFolder(id, target)
            ok += 1
          } catch (e) {
            failed += 1
            console.error('[subject] 批量移动单条失败', id, e)
          }
        }
        selDocs.exit()
        Taro.showToast({
          title: failed ? `已移动 ${ok} 份，${failed} 份失败` : `已移动 ${ok} 份`,
          icon: failed ? 'none' : 'success',
        })
        void loadDocs({ silent: true })
        return
      }
      if (p.kind === 'doc') await moveDocumentToFolder(p.id, target)
      else await moveDocumentFolder(p.id, target)
      await loadDocFolders()
      Taro.showToast({ title: '已移动', icon: 'success' })
      void loadDocs({ silent: true })
    } catch (e) {
      console.error('[subject] 移动失败', e)
      Taro.showToast({ title: `移动失败：${e instanceof Error ? e.message.slice(0, 20) : '请重试'}`, icon: 'none' })
    } finally {
      setDocsBusy(false)
    }
  }

  const measureHeader = () => {
    Taro.createSelectorQuery()
      .select('#gk-topbar')
      .boundingClientRect()
      .exec((res) => {
        const r = (res && res[0]) as { height?: number } | null
        if (r && r.height) setHeaderH(Math.ceil(r.height) + 2)
      })
  }

  // 视图切换、标签行出现/消失、条数变化都会改变顶栏高度 ⇒ 每次都重新量
  useEffect(() => {
    const t = setTimeout(measureHeader, 60)
    return () => clearTimeout(t)
  }, [view, tagPool.length, total, docFolders.length])

  /**
   * 切视图：切到「我的文档」时**每次都刷新**；切换时两侧选择态都退掉，避免误删。
   *
   * 🔴 D-139（2026-11-23 iOS 实测「生成了练习卷但我的文档找不到」）：
   * 旧实现用 `if (!docsLoaded) loadDocs()` 当闸门，而 `docsLoaded` 一旦置 true
   * **全仓没有任何地方复位**。于是「先看过一次我的文档 → 回科目勾 3 题 →
   * 汇总页导出 → 返回 → 再点我的文档」这条最自然的路径**一次请求都不发**，
   * 界面还是导出前的内存列表，用户以为导出失败（其实 documents 表里有记录）。
   * 缓存已在 exportDocument 成功后失效，只要重取就能看到。
   */
  const switchView = (v: 'subject' | 'docs') => {
    if (v === view) {
      // D-140：重复点已选中的「我的文档」= 明确的「我要看最新的」意图。
      // 旧实现在这里直接 return ⇒ 用户以为点了刷新，实际一次请求都没发，
      // 于是同一个「找不到刚生成的练习卷」反复被报（iOS 复测时最容易踩）。
      if (v === 'docs') {
        void loadDocFolders()
        void loadDocs({ silent: true })
      }
      return
    }
    sel.exit()
    selDocs.exit()
    setView(v)
    if (v === 'docs') {
      void loadDocFolders()
      // 已加载过 ⇒ 静默刷新（不闪骨架屏、不塌滚动位置）；首次进 ⇒ 正常加载
      void loadDocs({ silent: docsLoaded })
    }
  }

  useDidShow(() => {
    // 从详情页返回：回到「同一道题」（按 id 锚定），只恢复一次
    if (!restoredRef.current && restoreItemIdRef.current) {
      pendingRestoreIdRef.current = restoreItemIdRef.current
      restoredRef.current = true
    }
    selDocs.exit()
    init()
    // D-276：首页首用条「去我的文档」经 switchTab 进来（tab 页不能带 query）时落下的一次性标记
    if (Taro.getStorageSync('subject_docs_pending')) {
      Taro.removeStorageSync('subject_docs_pending')
      if (view !== 'docs') switchView('docs')
    }
    // 停在「导出资料」视图时回来（导出完成/看完文件），静默刷一下列表
    if (view === 'docs') {
      void loadDocs({ silent: true })
      void loadDocFolders()
    }
  })

  // P-036 D2：文件夹/学科筛选变化时重新拉「我的文档」（视图在 docs 才拉）
  useEffect(() => {
    // D-139：不再要求 docsLoaded——首次进入后立刻改筛选也要生效（旧条件会漏掉这一次）
    if (view === 'docs') void loadDocs({ silent: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeFolder, docSubject])

  const resetAndLoad = (patch: Partial<{ subjectId: string; keyword: string; tag: string; range: RangeValue; due: boolean }>) => {
    const nextRange = patch.range !== undefined ? patch.range : range
    const nextDue = patch.due !== undefined ? patch.due : dueOnly
    const next = {
      subjectId: patch.subjectId !== undefined ? patch.subjectId : activeSubject,
      keyword: patch.keyword !== undefined ? patch.keyword : keyword,
      tag: patch.tag !== undefined ? patch.tag : activeTag,
    }
    /**
     * D-268（思傅真机反馈：切科目/搜索无结果后，英语/语文/数学整科不显示）：
     * 'auto' 只在「用户点时间段档位、且筛选上下文没变」时按锚点算窗口；
     * 切科目/关键词/标签/到期一律不带 since——新列表还没有自己的锚点，
     * 借旧列表（比如物理的最新时间）算窗口会把其它科目整段筛空，
     * 而且空结果不回写锚点 ⇒ 永久卡空（此前只能点「今天→自动」清锚点自救）。
     */
    const ctxChanged = patch.subjectId !== undefined || patch.keyword !== undefined || patch.tag !== undefined || patch.due !== undefined
    const since = nextRange === 'auto'
      ? (patch.range !== undefined && !ctxChanged
          ? sinceFor('auto', next.subjectId, next.keyword, next.tag, nextDue)
          : undefined)
      : getSinceFromRange(nextRange)
    if (patch.subjectId !== undefined) setActiveSubject(patch.subjectId)
    if (patch.keyword !== undefined) setKeyword(patch.keyword)
    if (patch.tag !== undefined) setActiveTag(patch.tag)
    if (patch.due !== undefined) setDueOnly(patch.due)
    if (patch.range !== undefined) {
      setRange(patch.range)
      // 切到非自动清掉锚点（下次点「自动」用届时列表首条重新定锚）
      if (patch.range !== 'auto') autoAnchorRef.current = { key: '', ts: undefined }
    }
    /**
     * P-063 P3：只把「容器类」条件写进记忆——学科与时间段。
     * 关键词/标签即便这里变了也不记（见 `lib/filter-memory.ts` 口径说明）。
     */
    if (patch.subjectId !== undefined) rememberFilter(FILTER_KEYS.reviewSubject, patch.subjectId)
    if (patch.range !== undefined) rememberFilter(FILTER_KEYS.reviewRange, patch.range)
    sel.exit()
    load({ ...next, page: 1, since, due: nextDue })
  }

  /**
   * P-033（D）开始今日复习 —— 拉一批到期题进队列，一次一题作答。
   *
   * 为什么要快照：每答一题就写库，实时的「到期列表」会当场变化
   * （做对的推进档位后不再到期、毕业的出本），边答边拉会让序号错乱、
   * 甚至把刚答过的题又排到队首。故开工时取一张快照，答完统一刷新。
   */
  const startQueue = async () => {
    if (busy || queueItems) return
    setBusy(true)
    try {
      const res = await fetchTimeline({ scope: 'review', due: true, page: 1, pageSize: QUEUE_MAX })
      if (!res.list.length) {
        Taro.showToast({ title: '今天没有到期的题', icon: 'none' })
        return
      }
      // P-034 §3.6：投影每题「上次错因」的展示名——队列作答卡不持有提示数据，
      // 只在点「做错了」之后由错因选择器显示（M73 A6 的物理隔离）
      const labels: Record<string, string> = {}
      for (const it of res.list) {
        const ea = (it.content as any)?.error_analysis
        if (ea?.label) labels[it.id] = String(ea.label)
      }
      setPreviousReasonLabels(labels)
      setQueueItems(res.list)
    } catch (e) {
      console.error('加载今日待复习失败', e)
      Taro.showToast({ title: '加载失败，请重试', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  /** 退出队列：作答已逐条落库，这里只把列表与「今天该复习」数字重新对齐 */
  /** P-034 §3.2：切换毕业档数（只陈述"标准/快节奏"事实，不承诺效果） */
  const changeStages = async (v: 2 | 5) => {
    if (busy || v === graduateStages) return
    setBusy(true)
    try {
      const r = await setGraduateStages(v)
      setGraduateStagesState(r.stages)
      fetchReviewSummary().then(setSum).catch((e) => console.error('刷新复习汇总失败', e))
    } catch (e) {
      console.error('设置复习档数失败', e)
      Taro.showToast({ title: '没设上，再试一次', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  /** P-034 §3.1：打开「已暂停」列表 */
  const openPaused = async () => {
    if (busy) return
    setBusy(true)
    try {
      setPausedItems(await fetchPaused())
    } catch (e) {
      console.error('加载暂停题目失败', e)
      Taro.showToast({ title: '加载失败', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  /** P-034 §3.1：恢复暂停的题 */
  const restore = async (ids: string[]) => {
    if (busy || !ids.length) return
    setBusy(true)
    try {
      const r = await restorePaused(ids)
      Taro.showToast({ title: `已恢复 ${r.updated} 题`, icon: 'none' })
      setPausedItems(null)
      fetchReviewSummary().then(setSum).catch((e) => console.error('刷新复习汇总失败', e))
      load({ subjectId: activeSubject, keyword, tag: activeTag, page: 1, silent: true, due: dueOnly, since: activeSinceRef.current })
    } catch (e) {
      console.error('恢复失败', e)
      Taro.showToast({ title: '没恢复，再试一次', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  const exitQueue = () => {
    setQueueItems(null)
    load({ subjectId: activeSubject, keyword, tag: activeTag, page: 1, silent: true, due: dueOnly, since: activeSinceRef.current })
    fetchReviewSummary()
      .then(setSum)
      .catch((e) => console.error('刷新复习汇总失败', e))
  }

  /**
   * 打开图片编辑器（思傅 2026-10-22：与首页同一规则——点图片 = 直接打开并可编辑）。
   * @param target 'item' = 图片条目本身；'questionImage' = 题目条目的题面图
   */
  const openEditor = (
    item: TimelineItem,
    action: ImageAction | 'crop',
    target: 'item' | 'questionImage' = 'item',
    index = 0,
    srcOverride?: string,
  ) => {
    const src = srcOverride || (target === 'questionImage'
      ? (item.question_image_urls || [])[index] || ''
      : (item.url || item.thumb_url || ''))
    setEditorItem(item)
    setEditorSrc(src)
    setEditorAction(action === 'crop' ? null : action)
    setEditorTarget(target)
    setEditorIndex(index)
  }

  /** 点列表里的图片 → 直接打开该图片（可编辑），与首页一致 */
  const handleTapImage = (item: TimelineItem, url: string, index: number, kind: 'item' | 'questionImage') => {
    if (sel.selecting) { sel.toggle(item.id); return }
    openEditor(item, 'crop', kind, index, url)
  }

  // ---------- 「…」更多操作（思傅 2026-10-23：复习本与首页同一套入口） ----------
  const openMore = (item: TimelineItem) => setMoreItem(item)
  const closeMore = () => setMoreItem(null)

  /** 「编辑」：图片条目编辑自身图；题目条目编辑第一张题面图 */
  const handleMoreEdit = () => {
    const item = moreItem
    if (!item) return
    const hasQuestionImg = (item.question_image_urls || []).length > 0
    if (item.kind === 'image') {
      openEditor(item, 'crop', 'item', 0)
      closeMore()
      return
    }
    if (hasQuestionImg) {
      openEditor(item, 'crop', 'questionImage', 0)
      closeMore()
      return
    }
    closeMore()
    Taro.showToast({ title: '该条目没有图片可编辑', icon: 'none' })
  }

  /** 「修改分类」：弹学科选择层 */
  const handleMoreSubject = () => {
    const item = moreItem
    closeMore()
    if (item) setPickerItem(item)
  }
  const closePicker = () => setPickerItem(null)
  const applySubject = async (sub: Subject | null) => {
    const item = pickerItem
    if (!item) return
    closePicker()
    try {
      await updateTimeline(item.id, { subject_id: sub ? sub.id : null })
      Taro.showToast({ title: sub ? `已归为「${sub.name}」` : '已设为未分类', icon: 'none' })
      await load({ subjectId: activeSubject, keyword, tag: activeTag, page: 1, since: activeSinceRef.current, silent: true })
    } catch (e) {
      console.error('改分类失败', e)
      const msg = e instanceof Error && e.message ? e.message : '更新失败，请重试'
      Taro.showToast({ title: msg, icon: 'none' })
    }
  }

  /** 「移出复习本」：复习本列表里逐条移出（与底部批量「移出复习本」同一接口） */
  const handleMoreRemoveReview = async () => {
    const item = moreItem
    closeMore()
    if (!item) return
    setBusy(true)
    try {
      await removeFromReviewBook([item.id])
      Taro.showToast({ title: '已移出复习本', icon: 'success' })
      await load({ subjectId: activeSubject, keyword, tag: activeTag, page: 1, since: activeSinceRef.current, silent: true })
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '操作失败', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  /** P-034 §3.1：暂停这题（保留排程、可恢复，区别于"移出"） */
  const handleMorePause = async () => {
    const item = moreItem
    closeMore()
    if (!item) return
    setBusy(true)
    try {
      await pauseFromReviewBook([item.id])
      Taro.showToast({ title: '已暂停，排程保留', icon: 'none' })
      fetchReviewSummary().then(setSum).catch((e) => console.error('刷新复习汇总失败', e))
      await load({ subjectId: activeSubject, keyword, tag: activeTag, page: 1, since: activeSinceRef.current, silent: true })
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '操作失败', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  const handleMoreDelete = async () => {
    const item = moreItem
    closeMore()
    if (!item) return
    const ok = await confirmDelete(1, '条', {
      labels: [item.title || (item.content?.question || '').slice(0, 24) || '图片条目'],
    })
    if (!ok) return
    setBusy(true)
    try {
      await batchDeleteTimeline([item.id])
      Taro.showToast({ title: '已删除', icon: 'success' })
      await load({ subjectId: activeSubject, keyword, tag: activeTag, page: 1, since: activeSinceRef.current, silent: true })
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '删除失败', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  // ---------- 填答案（思傅 2026-10-21）：与首页同一套规则 ----------
  const openAnswer = (item: TimelineItem) => setAnswerItem(item)
  const closeAnswer = () => setAnswerItem(null)
  const handleAnswerSaved = (updated: TimelineItem) => {
    setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)))
  }

  /**
   * 编辑器返回：保存并原位替换原图（与首页 handleEditorConfirm 同规则）。
   * 🔴 P-073 / S1b：`CropUploaded` = 已入库成品 ⇒ 复用 key，不再二次上传（否则高分 original 被 display 覆盖）。
   */
  const handleEditorConfirm = async (result: string | CropUploaded) => {
    const item = editorItem
    const target = editorTarget
    const index = editorIndex
    setEditorItem(null)
    setEditorSrc('')
    if (!item) return
    setSavingEdit(true)
    Taro.showLoading({ title: '保存中…', mask: true })
    const asUpload = async (purpose: 'attach' | 'save') => (
      typeof result === 'string'
        ? await uploadImage(result, { purpose })
        : { key: result.key, url: result.url, thumb_key: result.thumb_key, timeline_id: undefined }
    )
    try {
      if (target === 'questionImage') {
        const up = await asUpload('attach')
        const keys = item.content?.question_images || []
        const nextKeys = keys.map((k, i) => (i === index ? up.key : k))
        await updateQuestion(item.id, { question_images: nextKeys })
        hideLoadingSafe()
        Taro.showToast({ title: '图片已更新', icon: 'success' })
      } else if (editorAction === 'enhance' || editorAction === 'auto') {
        // 智能高清 / 自动调正：结果另存为新图片，原图保留（见首页同款说明）
        // D-286（Option A）：整图另存为母卷/来源图（资料库条目），⛔ 不建普通题目条目
        if (typeof result === 'string') {
          const up = await uploadImage(result, { purpose: 'save', archiveTo: 'source' })
          if (!up?.key) throw new Error('保存未生效，请重试')
        } else {
          const doc = await createLibrarySource({
            file_key: result.key,
            ...(result.thumb_key ? { thumb_key: result.thumb_key } : {}),
          })
          if (!doc?.id) throw new Error('保存未生效，请重试')
        }
        hideLoadingSafe()
        Taro.showToast({ title: '已另存为母卷（资料库），原图保留', icon: 'success' })
      } else if (typeof result === 'string') {
        // replaceTimelineImage 内部会同步换 thumb_key（否则列表仍显示旧缩略图）
        await replaceTimelineImage({ id: item.id, subject_id: item.subject_id }, result)
        hideLoadingSafe()
        Taro.showToast({ title: '已更新该资料', icon: 'success' })
      } else {
        // S1b：直接用库内对象换 key，跳过那次会把高分压回 display 的重传
        await replaceTimelineImageByKey({ id: item.id, subject_id: item.subject_id }, result)
        hideLoadingSafe()
        Taro.showToast({ title: '已更新该资料', icon: 'success' })
      }
      await load({ subjectId: activeSubject, keyword, tag: activeTag, page: 1, since: activeSinceRef.current, silent: true })
    } catch (e) {
      hideLoadingSafe()
      console.error('保存编辑结果失败', e)
      const msg = e instanceof Error && e.message ? e.message : '保存失败，请重试'
      Taro.showToast({ title: msg, icon: 'none' })
    } finally {
      setSavingEdit(false)
    }
  }

  const handleOpen = (item: TimelineItem) => {
    if (sel.selecting) { sel.toggle(item.id); return }
    // 思傅 2026-10-22：复习本与首页同一规则——点卡片任意区域都进题目详情，
    // 只有点图片才走编辑器（见 handleTapImage）。旧行为「图片条目只预览不进详情」已废弃。
    // 记录点的是哪道题，回来时按 id 锚回原题（而非像素偏移 → 列表重排也不跑偏）
    restoreItemIdRef.current = item.id
    restoredRef.current = false
    Taro.navigateTo({ url: `/pages/detail/index?id=${item.id}` })
  }

  const handleRemoveFromReview = async () => {
    if (sel.isEmpty) return
    setBusy(true)
    try {
      await removeFromReviewBook(Array.from(sel.selected))
      Taro.showToast({ title: '已移出复习本', icon: 'success' })
      sel.exit()
      load({ subjectId: activeSubject, keyword, tag: activeTag, page: 1, since: activeSinceRef.current, silent: true })
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '操作失败', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async () => {
    if (sel.isEmpty) return
    const ok = await confirmDelete(sel.count, '条', {
      labels: items
        .filter((i) => sel.selected.has(i.id))
        .map((i) => i.title || (i.content?.question || '').slice(0, 24) || '图片条目'),
    })
    if (!ok) return
    setBusy(true)
    try {
      await batchDeleteTimeline(Array.from(sel.selected))
      Taro.showToast({ title: '已删除', icon: 'success' })
      sel.exit()
      load({ subjectId: activeSubject, keyword, tag: activeTag, page: 1, since: activeSinceRef.current, silent: true })
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '删除失败', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  /**
   * 合成导出：PDF = 多图拼页省纸，Word = 顺排可编辑（方便家长加批注再打印）。
   * 两者共用同一批选中的素材，由用户在弹层里选目标格式。
   *
   * 思傅 2026-10-26 修 #119：合成对象从「仅图片条目」放宽为
   * 「图片条目 + 带题面图的题目条目」——复习本里批量选题再合成是主用法，
   * 旧逻辑 kind==='image' 一刀切把题目全滤掉，必然误报「请选择图片资料」。
   * 题目条目的题面图由后端展开（pdf.service fetchImages），此处只传 id 并保持列表序。
   *
   * 思傅 2026-10-26：默认不带答案与解题过程（打给孩子做的练习卷）；
   * 「含答案」选项把本题 答案/解析/错误作答 一并合成（对答案用的版本）。
   */
  /**
   * P-036 D1：原「合成 PDF/Word」统一到汇总导出。
   * 不再在本页弹四选项、直调 /api/pdf/combine；改为把勾选题目 ids 存入本地缓存，
   * 跳到汇总页进入「手动选中」模式，由汇总页提供与「条件收题」一致的四选项。
   * 用缓存而非 URL query：ids 可能很多，URL 传参会超长被截断（真机风险）。
   */
  const handleGoSummaryWithSelection = () => {
    // D-142：过去这里按 `items (+ kind==='question')` 再筛一遍 ⇒ 用户明明勾了 3 条，
    // 其中 2 条是「以图片形式保存」的整页图（kind=image），就被静默丢掉：
    // 汇总页只剩 1 题，或者一句「请先勾选要导出的题目」把全部勾选都否掉。
    // 勾选了什么就带什么，图片与题目都允许合成（后端 /api/pdf/combine 两者都支持）。
    const ids = Array.from(sel.selected)
    if (!ids.length) {
      Taro.showToast({ title: '请先勾选要导出的题目或图片', icon: 'none' })
      return
    }
    cacheSet('summary:pendingIds', ids)
    sel.exit()
    Taro.navigateTo({ url: '/pages/summary/index' })
  }

  // ---------- 导出资料的交互（迁自 /pages/summary 的 library tab）----------

  const filteredDocs = docs.filter((d) => docFilter === 'all' || d.type === docFilter)

  /** D-274 P2：当前目录的直属子文件夹（按名称排序；与资料库同一共享纯函数） */
  const currentDocFolder = docFolders.find((f) => f.id === activeFolder) || null
  const docSubFolders = childFolders(docFolders, activeFolder === 'root' ? null : activeFolder)

  const handleDocOpen = (d: DocItem) => {
    if (selDocs.selecting) { selDocs.toggle(d.id); return }
    openStorageFile(d.url || '', isPdfFile(d.mime_type || d.type), d.file_key)
  }

  /** D-274 P2：卡片 ⋯ 菜单项（顺序：编辑内容? / 重命名 / 移动到文件夹… / 删除） */
  const docMenuItems = (d: DocItem): ActionSheetItem[] => {
    const mime = (d.mime_type || '').toLowerCase()
    const editable = isPdfFile(mime || d.type) || mime.includes('word') || /\.docx?$/i.test(d.title)
    return [
      ...(editable ? [{ label: '编辑内容' }] : []),
      { label: '重命名' },
      { label: '移动到文件夹…' },
      { label: '删除', danger: true },
    ]
  }

  /** D-274 P2：打开页内菜单（替代原生 actionSheet，后面只接页内弹层） */
  const handleDocMore = (d: DocItem) => {
    if (selDocs.selecting) return
    setDocMenu(d)
  }

  const handleDocMenuPick = (index: number) => {
    const d = docMenu
    setDocMenu(null)
    if (!d) return
    const item = docMenuItems(d)[index]
    if (!item) return
    if (item.label === '编辑内容') {
      const mime = (d.mime_type || '').toLowerCase()
      const isPdf = isPdfFile(mime || d.type)
      void Taro.navigateTo({
        url: `/pages/doc-editor/index?source=document&doc_id=${d.id}&kind=${isPdf ? 'pdf' : 'docx'}&name=${encodeURIComponent(d.title)}`,
      })
    } else if (item.label === '重命名') setRenameDoc(d)
    else if (item.label === '移动到文件夹…') setFolderPicker({ kind: 'doc', id: d.id, name: d.title })
    else if (item.label === '删除') void handleDocSingleDelete(d)
  }

  /** P-036 D2：文档卡片的学科显示（single=学科名 / mixed=综合 / none=空） */
  const docSubjectLabel = (d: DocItem): string => {
    if (d.subject_scope === 'mixed') return '综合'
    if (d.subject_scope === 'single' && d.subject_id) {
      return subjects.find((s) => s.id === d.subject_id)?.name || '学科'
    }
    return ''
  }
  const docFolderName = (d: DocItem): string => docFolders.find((f) => f.id === d.folder_id)?.name || ''

  const handleDocSingleDelete = async (d: DocItem) => {
    const ok = await confirmDelete(1, '份资料', { labels: [d.title] })
    if (!ok) return
    try {
      await deleteDocument(d.id)
      Taro.showToast({ title: '已删除', icon: 'success' })
      void loadDocs({ silent: true })
    } catch (e) {
      console.error('[subject] 删除资料失败', e)
      Taro.showToast({ title: '删除失败', icon: 'none' })
    }
  }

  const handleDocRename = async (value: string) => {
    if (!renameDoc) return
    // ⚠️ 必须捕获：原 summary 页同类实现曾无 try/catch ⇒ 失败时弹层不关且无提示
    try {
      await renameDocument(renameDoc.id, value)
      setRenameDoc(null)
      Taro.showToast({ title: '已重命名', icon: 'success' })
      void loadDocs({ silent: true })
    } catch (e) {
      console.error('[subject] 重命名失败', e)
      Taro.showToast({ title: `重命名失败：${e instanceof Error ? e.message.slice(0, 30) : '请重试'}`, icon: 'none' })
    }
  }

  const handleDocsBatchDelete = async () => {
    if (selDocs.isEmpty) { Taro.showToast({ title: '请先选择资料', icon: 'none' }); return }
    const ok = await confirmDelete(selDocs.count, '份资料', {
      labels: docs.filter((d) => selDocs.selected.has(d.id)).map((d) => d.title),
    })
    if (!ok) return
    setDocsBusy(true)
    try {
      await batchDeleteDocuments(Array.from(selDocs.selected))
      Taro.showToast({ title: '已删除', icon: 'success' })
      selDocs.exit()
      void loadDocs({ silent: true })
    } catch (e) {
      console.error('[subject] 批量删除资料失败', e)
      Taro.showToast({ title: '删除失败', icon: 'none' })
    } finally {
      setDocsBusy(false)
    }
  }

  /** D-274 P3：批量命名落地——逐条 PATCH、统计 ok/fail、不回滚已成功项（口径同资料库） */
  const handleDocsBatchRenameConfirm = async (template: string, names: string[]) => {
    const targets = batchRenameTargets
    if (!targets || targets.length !== names.length) return
    setDocsBusy(true)
    let ok = 0
    let failed = 0
    for (let i = 0; i < targets.length; i++) {
      try {
        await renameDocument(targets[i].id, names[i])
        ok += 1
      } catch (e) {
        failed += 1
        console.error('[subject] 批量改名单条失败', targets[i].id, template, e)
      }
    }
    setDocsBusy(false)
    setBatchRenameTargets(null)
    selDocs.exit()
    Taro.showToast({
      title: failed ? `已改 ${ok} 份，${failed} 份失败（可再试一次）` : `已改 ${ok} 份名字`,
      icon: 'none',
    })
    void loadDocs({ silent: true })
  }

  /**
   * 汇总生成（2026-11-02 从「文档」tab 移入复习本；2026-11-04 导出资料搬走后，
   * 二级页 /pages/summary 只剩这一件事，因此入口文案由「汇总导出」改为「汇总生成」）。
   *
   * 为什么不把汇总生成也塞成第三个 tab：它是一张「选时间段 + 选学科 + 开关」的
   * 表单，塞进本页会让主列表在顶部被压掉一屏；而且它是一次性动作，不是常驻视图。
   */
  const goSummary = () => Taro.navigateTo({ url: '/pages/summary/index' })

  const canLoadMore = items.length < total
  /**
   * D3（P-036）：复习本空态也给统一「导入」入口——与首页同一套意图（先选"录入题目/存为资料"），
   * 避免同一句"导入"在不同页面落到不同表（收件箱 vs library_docs）。导航细节见 utils/import-intent。
   */
  const handleEmptyImport = async () => {
    routeImportIntent(await askImportIntent())
  }

  return (
    <View className={`bg-background ${fontClass}`} style={{ position: 'relative', height: '100vh' }}>
      {/* 固定顶部：视图切换（科目 / 导出资料）+ 各自的筛选头 */}
      <View id="gk-topbar" style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 50, backgroundColor: '#fff', borderBottom: '1px solid #ecefe3' }}>
        {/* 思傅 2026-11-04：把「导出资料」提到最上，与「科目」成为两个可切换的页面；
            D-275：帮助并入本行右侧（科目 → review / 我的文档 → organize），不单独占一行 */}
        <View className="flex flex-row items-center gap-2" style={{ padding: '8px 16px 4px' }}>
          <View className="flex-1">
            <SegmentedTabs<'subject' | 'docs'>
              value={view}
              onValueChange={switchView}
              options={[
                { value: 'subject', label: '科目' },
                { value: 'docs', label: '我的文档' },
              ]}
            />
          </View>
          {view === 'docs' ? <HelpEntry topic="organize" compact /> : <HelpEntry topic="review" compact />}
        </View>

        {view === 'subject' ? (
          <FilterHeader
            subjects={subjects}
            activeSubject={activeSubject}
            onSubjectChange={(id) => resetAndLoad({ subjectId: id })}
            keyword={keyword}
            onKeywordChange={(kw) => setKeyword(kw)}
            onSearch={() => resetAndLoad({ keyword: keyword })}
            // ⚠️ 清空必须显式传空串：不能复用 onSearch（它拿到的是旧 keyword 闭包值）
            onClear={() => { setKeyword(''); resetAndLoad({ keyword: '' }) }}
            countText={`复习本 · 共 ${total} 条`}
            placeholder="搜索题干 / 答案关键词，回车确认"
            right={(
              <View className="flex flex-row items-center gap-2">
                {!sel.selecting && (
                  <View
                    className="flex flex-row items-center gap-1 rounded-lg px-2 py-1"
                    style={{ border: `1px solid ${BRAND}`, backgroundColor: 'rgba(16, 185, 129, 0.06)' }}
                    onClick={goSummary}
                  >
                    <FileText size={13} color={BRAND_TEXT} />
                    <Text className="block text-sm" style={{ color: BRAND_TEXT }}>汇总生成</Text>
                  </View>
                )}
                <SelectionBar
                  selection={sel}
                  enterLabel="批量选择"
                  countPrefix="已选"
                  onSelectAll={() => sel.selectAll(items.map((x) => x.id))}
                />
              </View>
            )}
          >
            <TagFilterBar tags={tagPool} active={activeTag} onChange={(t) => resetAndLoad({ tag: t })} />
            <View className="mt-2">
              <RangePicker value={range} onChange={(v) => resetAndLoad({ range: v })} />
            </View>
            {/* D-143：把筛选口径写在界面上，避免「近 24 小时跨两天」被当成没筛选。
                复习本按「加入复习本时间」算，与「今天到期」是两件事。 */}
            <Text className="block text-sm text-muted-foreground mt-1">
              时间段按「加入复习本的时间」统计；近 24 小时可能跨两个日期，想看自然日请点「今天」
            </Text>
          </FilterHeader>
        ) : (
          <View style={{ padding: '0 16px 8px' }}>
            <View className="flex flex-row items-center justify-between">
              <Text className="block text-sm text-muted-foreground">
                共 {filteredDocs.length} 份资料{docsRefreshing ? ' · 更新中…' : ''}
              </Text>
              <View className="flex flex-row items-center gap-2">
                {/* D-140：手动刷新兜底。本页没有下拉刷新（页面主体是固定高 ScrollView，
                    下拉手势不触发 onPullDownRefresh），所以任何「列表旧了」的场景都要有一个
                    用户能自己按的出口，不必退页重进。 */}
                <View
                  className="flex flex-row items-center gap-1 rounded-lg px-2 py-1"
                  style={{ border: `1px solid ${BRAND}` }}
                  onClick={() => { void loadDocFolders(); void loadDocs({ silent: true }) }}
                >
                  <RefreshCw size={12} color={BRAND_TEXT} />
                  <Text className="block text-sm" style={{ color: BRAND_TEXT }}>
                    {docsRefreshing ? '刷新中' : '刷新'}
                  </Text>
                </View>
                <SelectionBar
                  selection={selDocs}
                  enterLabel="批量选择"
                  onSelectAll={() => selDocs.selectAll(filteredDocs.map((d) => d.id))}
                />
              </View>
            </View>
            {/* D-274 P1：只按文件名搜索（成品没有正文索引）；回车/🔍 或清空时触发，输入中不逐字发请求 */}
            <View className="flex flex-row items-center gap-2 rounded-xl bg-muted px-3 h-9 mt-2">
              <View className="block text-xs text-muted-foreground" onClick={() => applyDocKeyword(docKeyword)}>🔍</View>
              <Input
                className="flex-1 text-sm bg-transparent"
                value={docKeyword}
                placeholder="搜索文件名"
                placeholderClass="text-muted-foreground"
                confirmType="search"
                onInput={(e) => setDocKeyword(e.detail.value)}
                onConfirm={() => applyDocKeyword(docKeyword)}
              />
              {docKeyword ? (
                <View className="block text-xs text-muted-foreground" onClick={() => applyDocKeyword('')}>清空</View>
              ) : null}
            </View>
            <View className="mt-2">
              <SegmentedTabs<'all' | 'docx' | 'pdf'>
                value={docFilter}
                onValueChange={(v) => { setDocFilter(v); selDocs.exit() }}
                options={[
                  { value: 'all', label: '全部' },
                  { value: 'docx', label: 'Word' },
                  { value: 'pdf', label: 'PDF' },
                ]}
              />
            </View>
            {/* P-036 D2：按学科筛选（含虚拟「综合」/「未分类」） */}
            <ScrollView scrollX className="mt-2">
              <View className="flex flex-row gap-2">
                <SubjectBadge name="全部学科" active={docSubject === ''} onClick={() => { selDocs.exit(); setDocSubject('') }} />
                {subjects.map((s) => (
                  <SubjectBadge key={s.id} name={s.name} color={s.color} active={docSubject === s.id} onClick={() => { selDocs.exit(); setDocSubject(s.id) }} />
                ))}
                <SubjectBadge name="综合" active={docSubject === 'mixed'} onClick={() => { selDocs.exit(); setDocSubject('mixed') }} />
                <SubjectBadge name="未分类" active={docSubject === 'none'} onClick={() => { selDocs.exit(); setDocSubject('none') }} />
              </View>
            </ScrollView>
            {/* D-274 P2：无限层级目录对齐资料库——面包屑（全部资料 › A › B）+ 建/管 + 子文件夹行 */}
            <ScrollView scrollX className="mt-2">
              <View className="flex flex-row items-center">
                <View
                  onClick={() => goDocFolder('root')}
                  className="px-3 py-2 rounded-lg"
                  style={{ backgroundColor: activeFolder === 'root' ? '#e8efe0' : '#f3f4f0' }}
                >
                  <Text className="block text-xs text-foreground">全部资料</Text>
                </View>
                {folderPathOf(docFolders, activeFolder === 'root' ? null : activeFolder).map((f) => (
                  <View key={f.id} className="flex flex-row items-center">
                    <Text className="block text-xs text-muted-foreground" style={{ padding: '0 4px' }}>›</Text>
                    <View
                      onClick={() => goDocFolder(f.id)}
                      className="px-3 py-2 rounded-lg"
                      style={{ backgroundColor: f.id === activeFolder ? '#e8efe0' : '#f3f4f0' }}
                    >
                      <Text className="block text-xs text-foreground">{f.name}</Text>
                    </View>
                  </View>
                ))}
              </View>
            </ScrollView>
            <View className="flex flex-row items-center gap-2 mt-2">
              <View
                className="px-3 py-2 rounded-xl bg-brand-soft"
                onClick={() => setFolderDialog({ mode: 'create', initial: '' })}
              >
                <Text className="block text-xs text-brand-text">＋ 新建文件夹</Text>
              </View>
              {currentDocFolder && (
                <View
                  className="px-3 py-2 rounded-xl bg-muted"
                  onClick={() => handleFolderActions(currentDocFolder)}
                >
                  <Text className="block text-xs text-foreground">管理当前目录</Text>
                </View>
              )}
            </View>
            {docSubFolders.length > 0 && (
              <View className="mt-2 space-y-1">
                {docSubFolders.map((f) => (
                  <View
                    key={f.id}
                    className="flex flex-row items-center gap-2 rounded-xl border border-border px-3 py-2"
                    onClick={() => goDocFolder(f.id)}
                  >
                    <Text style={{ fontSize: 16 }}>📁</Text>
                    <Text className="flex-1 block text-sm text-foreground truncate">{f.name}</Text>
                    <View className="w-8 h-8 flex items-center justify-center rounded-lg" onClick={(e) => { e.stopPropagation?.(); handleFolderActions(f) }}>
                      <Ellipsis size={16} color="#bbb" />
                    </View>
                  </View>
                ))}
              </View>
            )}
            {/* D-140：成品一律先落在「根目录」（归档不写 folder_id），所以在某个文件夹里
                看列表时，刚生成的那份必然不在这里。不写这句，用户会当成「又没保存」。 */}
            {activeFolder !== 'root' && (
              <Text className="block text-xs text-muted-foreground mt-2">
                当前只看这个文件夹；新生成的成品先落在「根目录」，去根目录就能看到。
              </Text>
            )}
          </View>
        )}
      </View>

      {view === 'subject' && (
        <ScrollView
          id="list-scroll"
          scrollY
          scrollTop={scrollTop}
          onScroll={(e) => {
            const v = (e as any)?.detail?.scrollTop || 0
            scrollRef.current = v
            // D-289：受控 scrollTop 跟上用户滚动，避免重渲染把旧的 0 下发给原生 scroll-view（删除后回顶）
            if (scrollSyncTimerRef.current) clearTimeout(scrollSyncTimerRef.current)
            scrollSyncTimerRef.current = setTimeout(() => {
              scrollSyncTimerRef.current = null
              const cur = scrollRef.current
              setScrollTop((prev) => (Math.abs(prev - cur) < 0.5 ? prev : cur))
            }, 80)
          }}
          style={{ height: '100vh', paddingTop: headerH }}
          onScrollToLower={() => {
            if (canLoadMore && !loadingMore && !loading) {
              load({ subjectId: activeSubject, keyword, tag: activeTag, page: page + 1, since: activeSinceRef.current, append: true })
            }
          }}
        >
          <View className="px-4 pb-28 pt-3">
            {/**
              * C4 复习排程横幅：「今天该复习 N 题」是分散练习唯一需要推动用户行动的数字。
              * 只在复习本非空时出现；due_today = 0 时给一句明确的「今天没有到期的题」，
              * 避免用户以为排程坏了（空状态也要有话说）。
              * ⚠️ 点击区用 View 不用 Text —— Taro 4.1.9 下 Text 绑 onClick 不响应。
              */}
            {sum && sum.in_book > 0 && (
              <View
                className="rounded-2xl p-3 mb-3"
                style={{ backgroundColor: sum.due_today > 0 ? 'rgba(16, 185, 129, 0.08)' : '#F7F5EF' }}
              >
                <View className="flex flex-row items-center justify-between">
                  <Text className="block text-sm font-semibold text-foreground">
                    {sum.due_today > 0 ? `今天该复习 ${sum.due_today} 题` : '今天没有到期的题'}
                  </Text>
                  <View
                    className="px-2 py-1 rounded-lg"
                    style={dueOnly
                      ? { backgroundColor: BRAND }
                      : { border: `1px solid ${BRAND}` }}
                    onClick={() => resetAndLoad({ due: !dueOnly })}
                  >
                    <Text className="block text-xs" style={{ color: dueOnly ? BRAND_FOREGROUND : BRAND_TEXT }}>
                      {dueOnly ? '看全部' : '只看今日到期'}
                    </Text>
                  </View>
                </View>
                <Text className="block text-sm text-muted-foreground mt-1">
                  「只看今日到期」按排程算，不等于今天新录入；新录入的题会排到下次复习日
                </Text>
                <Text className="block text-xs text-muted-foreground mt-1">
                  复习本共 {sum.in_book} 题
                  {sum.graduated > 0 ? ` · 走完档数 ${sum.graduated}` : ''}
                  {sum.next_due_at ? ` · 下次 ${formatDate(sum.next_due_at)}` : ''}
                </Text>
                {/**
                  * P-034 §3.3/§3.1：挂起与暂停都是采纳层信号，只陈述事实、不施压（M11）。
                  * 两者都不参与任何"效果"判断——挂起只提醒补记，暂停可一键恢复。
                  */}
                {sum.stale > 0 ? (
                  <Text className="block text-xs text-muted-foreground mt-1">
                    有 {sum.stale} 题到期超过 7 天还没记结果，方便时补一下或先暂停。
                  </Text>
                ) : null}
                {sum.paused > 0 ? (
                  <View className="mt-1" onClick={openPaused}>
                    <Text className="block text-xs" style={{ color: BRAND_TEXT }}>
                      已暂停 {sum.paused} 题 · 查看/恢复
                    </Text>
                  </View>
                ) : null}
                {/* P-034 §3.2 + D-112：毕业档数——精简 2 次排在标准 5 次前（默认档），不承诺效果 */}
                <View className="flex flex-row items-center gap-2 mt-2">
                  <Text className="block text-xs text-muted-foreground">毕业档数</Text>
                  {([2, 5] as const).map((v) => (
                    <View
                      key={v}
                      className="px-2 py-1 rounded"
                      style={graduateStages === v
                        ? { backgroundColor: BRAND }
                        : { border: `1px solid ${BRAND}` }}
                      onClick={() => changeStages(v)}
                    >
                      <Text className="block text-xs" style={{ color: graduateStages === v ? BRAND_FOREGROUND : BRAND_TEXT }}>
                        {stageLabel(v)}
                      </Text>
                    </View>
                  ))}
                </View>
                {/**
                  * P-033（D）「开始复习」：把「今天该复习 N 题」这个数字变成一次点击。
                  * 此前只有数字、没有入口，家长要自己在列表里挑题、点进详情、
                  * 滚到复习区再点按钮——一次复习 5 步，这是执行率的结构性杀手。
                  */}
                {sum.due_today > 0 && (
                  /* P-040/D-119：复习是这页的唯一主行动，提为 BRAND 实心主按钮（原无底小字） */
                  <Button className="h-11 rounded-xl mt-3" onClick={startQueue} disabled={busy}>
                    <Text className="block text-sm text-brand-foreground">
                      开始复习（{Math.min(sum.due_today, QUEUE_MAX)} 题）
                    </Text>
                  </Button>
                )}
              </View>
            )}
            {loading ? (
              <View className="space-y-3">
                <Skeleton className="h-24 w-full rounded-2xl" />
                <Skeleton className="h-24 w-full rounded-2xl" />
                <Skeleton className="h-24 w-full rounded-2xl" />
              </View>
            ) : items.length ? (
              <>
                <View className="space-y-3">
                  {items.map((it) => (
                    <View id={`tl-item-${it.id}`} key={it.id}>
                      <ReviewItemCard
                        item={it}
                        selecting={sel.selecting}
                        checked={sel.selected.has(it.id)}
                        onOpen={handleOpen}
                        onTapImage={handleTapImage}
                        onLongPress={(x) => sel.longPress(x.id)}
                        timeField="added_to_review_at"
                        onMore={openMore}
                        onAnswer={openAnswer}
                      />
                    </View>
                  ))}
                </View>
                <View className="py-4 flex items-center justify-center">
                  <Text className="block text-xs text-muted-foreground">
                    {loadingMore ? '加载中…' : canLoadMore ? `上拉加载更多（${items.length}/${total}）` : '已经到底啦'}
                  </Text>
                </View>
              </>
            ) : loadError ? (
              <Card className="rounded-2xl border-border mt-6">
                <EmptyState
                  error
                  icon={<CircleAlert size={40} color={INK_FAINT} />}
                  title="加载失败"
                  hint="网络或服务暂时不可用，点重试再试一次；你的题目都还在"
                  actionLabel="重试"
                  onAction={() => void load({
                    subjectId: activeSubject, keyword, tag: activeTag, page: 1,
                    since: activeSinceRef.current, due: dueOnly,
                  })}
                />
              </Card>
            ) : (
              dueOnly ? (
                // D-143：到期为空 ≠ 复习本为空。给出下次到期日与回退出口，
                // 旧实现只写「复习本还是空的」，用户以为题目丢了。
                <EmptyCard
                  title="今天没有到期的题"
                  hint={sum?.next_due_at
                    ? `下次到期 ${formatDate(sum.next_due_at)}。题目都还在，点「看全部」可查看整个复习本。`
                    : '题目都还在，只是今天没有排到复习。点「看全部」可查看整个复习本。'}
                  actionLabel="看全部"
                  onAction={() => resetAndLoad({ due: false })}
                  helpLabel="复习是怎么安排的"
                  helpTopic="review"
                />
              ) : (keyword || activeTag) ? (
                // D-276（GK-SRS-25 §7.3）：筛空 ≠ 复习本为空，不说「还是空的」吓人
                <EmptyCard
                  title="没有符合条件的题"
                  hint="题目都还在，只是当前关键词或标签下没匹配到；清空后再看全部，也可以换学科或时间段。"
                  actionLabel="清除筛选"
                  onAction={() => { setKeyword(''); resetAndLoad({ keyword: '', tag: '' }) }}
                  helpLabel="筛选怎么用"
                  helpTopic="organize"
                />
              ) : (
                <EmptyCard
                  title="复习本还是空的"
                  hint="到收件箱长按选择题目，点「加入复习本」即可归档到这里"
                  actionLabel="导入 / 录入题目"
                  onAction={handleEmptyImport}
                />
              )
            )}
          </View>
        </ScrollView>
      )}

      {/**
        * P-033（D）复习队列覆盖层。
        * 用 fixed 覆盖而不是替换列表内容：列表、筛选、选择态、滚动位置全部原样留着，
        * 退出队列即刻回到原处（不然中途退出会丢掉用户的筛选条件，比不进队列更烦）。
        * 列表模式**始终保留为兜底**——队列只是快路径，不是唯一路径。
        */}
      {queueItems && (
        <View
          style={{
            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
            zIndex: 200, backgroundColor: '#FFFFFF',
          }}
        >
          <ScrollView scrollY style={{ height: '100vh', paddingTop: headerH }}>
            <ReviewQueue
              items={queueItems}
              onExit={exitQueue}
              previousReasonLabels={previousReasonLabels}
            />
          </ScrollView>
        </View>
      )}

      {/**
        * P-034 §3.1 已暂停面板：与队列同款 fixed 覆盖，列出暂停的题。
        * 恢复是显式的批量确认（二次点击），避免误点把暂停的题又放回待办。
        */}
      {pausedItems && (
        <View
          style={{
            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
            zIndex: 210, backgroundColor: '#FFFFFF',
          }}
        >
          <ScrollView scrollY style={{ height: '100vh', paddingTop: headerH }}>
            <View className="px-4 pt-2 pb-28">
              <View className="flex flex-row items-center justify-between mb-3">
                <Text className="block text-base font-semibold text-foreground">
                  已暂停（{pausedItems.length} 题）
                </Text>
                <View onClick={() => setPausedItems(null)}>
                  <Text className="block text-xs" style={{ color: BRAND_TEXT }}>关闭</Text>
                </View>
              </View>
              <Text className="block text-xs text-muted-foreground mb-3">
                暂停的题不占今日待办、排程保留；恢复后从原档位继续，不白费之前的复习。
              </Text>
              {pausedItems.length ? (
                <>
                  {pausedItems.map((it) => (
                    <View key={it.id} className="rounded-xl border border-border p-3 mb-2">
                      <Text className="block text-sm text-foreground">
                        {String((it.content as any)?.question || '').slice(0, 60) || it.title || '图片题'}
                      </Text>
                      <Button
                        variant="outline"
                        className="h-8 rounded-lg mt-2"
                        disabled={busy}
                        onClick={() => restore([it.id])}
                      >
                        <Text className="block text-xs" style={{ color: BRAND_TEXT }}>恢复这题</Text>
                      </Button>
                    </View>
                  ))}
                </>
              ) : (
                <Text className="block text-xs text-muted-foreground">没有暂停的题。</Text>
              )}
            </View>
          </ScrollView>
        </View>
      )}

      {view === 'docs' && (
        <ScrollView scrollY style={{ height: '100vh', paddingTop: headerH }}>
          <View className="px-4 pb-28 pt-3">
            {docsLoading ? (
              <View className="space-y-3">
                <Skeleton className="h-16 w-full rounded-2xl" />
                <Skeleton className="h-16 w-full rounded-2xl" />
              </View>
            ) : filteredDocs.length ? (
              <View className="space-y-2">
                {filteredDocs.map((d) => (
                  <View
                    key={d.id}
                    className={`flex flex-row items-center gap-3 rounded-2xl border p-4 ${selDocs.selected.has(d.id) ? 'border-brand-line bg-brand-soft' : 'border-border bg-card'}`}
                    onClick={() => handleDocOpen(d)}
                    onLongPress={() => selDocs.longPress(d.id)}
                  >
                    {selDocs.selecting && (
                      <CheckDot checked={selDocs.selected.has(d.id)} size={20} />
                    )}
                    <View className="w-11 h-11 flex-shrink-0 flex items-center justify-center rounded-lg bg-muted">
                      <FileText size={20} color={INK} />
                    </View>
                    <View className="flex-1 min-w-0">
                      <View className="flex flex-row items-center gap-2">
                        <View className="rounded px-2 py-1 flex-shrink-0 bg-muted">
                          <Text className="block text-xs font-medium text-foreground">
                            {d.type === 'pdf' ? 'PDF' : 'Word'}
                          </Text>
                        </View>
                        <Text className="block text-sm font-medium text-foreground truncate">{d.title}</Text>
                        {docSubjectLabel(d) ? (
                          <View className="rounded px-2 py-1 flex-shrink-0 bg-brand-soft">
                            <Text className="block text-xs text-brand-text">{docSubjectLabel(d)}</Text>
                          </View>
                        ) : null}
                      </View>
                      <Text className="block text-xs text-muted-foreground mt-1">
                        {formatTime(d.created_at)}{docFolderName(d) ? ` · 文件夹：${docFolderName(d)}` : ''}
                        {d.subject_scope === 'mixed' ? ' · 综合' : ''}
                      </Text>
                    </View>
                    {!selDocs.selecting && (
                      <View className="p-2" onClick={(e) => { e.stopPropagation?.(); handleDocMore(d) }}>
                        <Ellipsis size={16} color="#bbb" />
                      </View>
                    )}
                  </View>
                ))}
              </View>
            ) : docKeyword.trim() ? (
              // D-274 P1：搜索/筛选无结果 ≠ 资料丢了；只按文件名匹配
              <EmptyCard
                title="没有匹配的资料"
                hint="只按文件名匹配；换个关键词，或把格式/学科/文件夹切回全部看看。"
                actionLabel="清空搜索"
                onAction={() => applyDocKeyword('')}
              />
            ) : activeFolder !== 'root' ? (
              // D-274 P2：空文件夹——新成品先落根目录，不会自动进当前目录
              <EmptyCard
                title="这个文件夹还是空的"
                hint="新生成的成品先落在根目录，把它移到这个文件夹后才在这里显示；也可以先在这里新建子文件夹。"
                actionLabel="回全部资料"
                onAction={() => goDocFolder('root')}
              />
            ) : (
              <EmptyCard
                title={docFilter === 'all' ? '还没有导出过资料' : `没有 ${docFilter === 'pdf' ? 'PDF' : 'Word'} 资料`}
                hint={docFilter === 'all'
                  // D-140：必须说清账号隔离。真实反馈里「安卓看得到、iOS 看不到」的那份
                  // 复习资料，其实是**另一个微信号**名下的成品——产品按用户隔离数据（无 RLS，
                  // 查询恒带 user_id），空列表是正确结果。不写这句，用户只会以为「没保存/不刷新」。
                  ? '这里只放当前微信账号导出的成品，换微信号登录看到的是另一个账号的资料。生成入口：在「科目」里点「汇总生成」，或勾选题目后「选中后去汇总」。'
                  : '换个格式筛选，或把学科/文件夹切回「全部」看看。'}
                actionLabel={docFilter === 'all' ? '去汇总生成' : undefined}
                onAction={docFilter === 'all' ? goSummary : undefined}
              />
            )}
          </View>
        </ScrollView>
      )}

      {view === 'subject' && sel.selecting && (
        <BottomActionBar>
          <View style={{ flex: 1 }}>
            <ActionBtn
              icon={<FileSearch size={16} color={BRAND_FOREGROUND} />}
              label="选中后去汇总"
              compact
              primary
              disabled={sel.isEmpty || busy}
              onClick={handleGoSummaryWithSelection}
            />
          </View>
          <View style={{ flex: 1 }}>
            <ActionBtn
              icon={<FolderMinus size={16} color={INK} />}
              label="移出复习本"
              disabled={sel.isEmpty || busy}
              onClick={handleRemoveFromReview}
            />
          </View>
          <View style={{ flex: 1 }}>
            <ActionBtn
              icon={<Trash2 size={16} color="#fff" />}
              label="删除"
              danger
              disabled={sel.isEmpty || busy}
              onClick={handleDelete}
            />
          </View>
        </BottomActionBar>
      )}

      {/* 导出资料视图的底部操作条：D-274 P3 对齐资料库三按钮（移动到… / 批量命名 / 删除选中） */}
      {view === 'docs' && selDocs.selecting && (
        <BottomActionBar>
          <View style={{ flex: 1 }}>
            <ActionBtn
              icon={<FolderInput size={16} color="#fff" />}
              label="移动到…"
              primary
              disabled={selDocs.isEmpty || docsBusy}
              onClick={() => setFolderPicker({
                kind: 'batch', id: '', name: `选中的 ${selDocs.count} 份`, ids: Array.from(selDocs.selected),
              })}
            />
          </View>
          <View style={{ flex: 1 }}>
            <ActionBtn
              icon={<Pencil size={16} color="#9A948A" />}
              label="批量命名"
              disabled={selDocs.isEmpty || docsBusy}
              onClick={() => setBatchRenameTargets(docs.filter((d) => selDocs.selected.has(d.id)))}
            />
          </View>
          <View style={{ flex: 1 }}>
            <ActionBtn
              icon={<Trash2 size={16} color="#fff" />}
              label="删除选中"
              danger
              disabled={selDocs.isEmpty || docsBusy}
              onClick={handleDocsBatchDelete}
            />
          </View>
        </BottomActionBar>
      )}

      {/* 重命名资料（迁自 /pages/summary） */}
      {renameDoc && (
        <RenameDialog
          title="重命名资料"
          initialValue={renameDoc.title}
          onCancel={() => setRenameDoc(null)}
          onConfirm={handleDocRename}
        />
      )}

      {/* P-036 D2：成品文件夹新建/重命名（复用 RenameDialog；新建时 initial 为空，须允许空初值） */}
      {folderDialog && (
        <RenameDialog
          title={folderDialog.mode === 'create' ? '新建文件夹' : '重命名文件夹'}
          initialValue={folderDialog.initial}
          maxLength={60}
          onCancel={() => setFolderDialog(null)}
          onConfirm={handleFolderDialogConfirm}
        />
      )}

      {/* D-274 P2：卡片 ⋯ 页内菜单（编辑内容? / 重命名 / 移动到文件夹… / 删除） */}
      {docMenu && (
        <ActionSheet
          title={docMenu.title}
          items={docMenuItems(docMenu)}
          onPick={handleDocMenuPick}
          onCancel={() => setDocMenu(null)}
        />
      )}

      {/* D-274 P2：文件夹 ⋯ 页内菜单（重命名 / 移动到… / 删除文件夹） */}
      {folderMenu && (
        <ActionSheet
          title={folderMenu.name}
          items={FOLDER_MENU_ITEMS}
          onPick={handleFolderMenuPick}
          onCancel={() => setFolderMenu(null)}
        />
      )}

      {/* D-274：目录选择抽屉（移动成品 / 文件夹 / 批量成品；共享组件，与资料库同一份） */}
      {folderPicker && (
        <FolderPickerSheet
          visible
          title={`把「${folderPicker.name}」移动到`}
          folders={docFolders}
          excludeId={folderPicker.kind === 'folder' ? folderPicker.id : null}
          busy={docsBusy}
          onPick={(target) => void handleFolderPickerPick(target)}
          onCancel={() => setFolderPicker(null)}
        />
      )}

      {/* D-274 P3：批量命名（复用 BatchRenameDialog 模板 + 前三条预览） */}
      {batchRenameTargets && batchRenameTargets.length > 0 && (
        <BatchRenameDialog
          items={batchRenameTargets.map((d) => ({ name: d.title, subjectName: docSubjectLabel(d) || '未分类' }))}
          onCancel={() => setBatchRenameTargets(null)}
          onConfirm={handleDocsBatchRenameConfirm}
        />
      )}

      {/* 图片编辑器（思傅 2026-10-22：复习本与首页同一套规则，点图片即可编辑并原位替换） */}
      <ImageEditor
        visible={!!editorSrc}
        src={editorSrc}
        autoAction={editorAction}
        enableSaveToInbox={false}
        confirmText="另存为新图片"
        onCancel={() => { setEditorItem(null); setEditorSrc('') }}
        onConfirm={(p) => void handleEditorConfirm(p)}
        // P-073 / S1b：后端成品已入库 ⇒ 直接用 key 替换，调用页不再二次上传
        onConfirmUploaded={(r) => void handleEditorConfirm(r)}
      />

      {/* 填答案面板（复习本条目旁「＋填答案」拉起，与首页同一套规则） */}
      <AnswerSheet
        visible={!!answerItem}
        item={answerItem}
        onClose={closeAnswer}
        onSaved={handleAnswerSaved}
      />

      {/* 「更多操作」弹层（思傅 2026-10-23：复习本条目「…」——与首页同一套，
          移出复习本替代加入；zIndex 200 压过底部悬浮条与固定头） */}
      {moreItem && (
        <View style={{ position: 'fixed', left: 0, top: 0, right: 0, bottom: 0, zIndex: 200, background: 'rgba(0,0,0,0.4)' }} onClick={closeMore}>
          <View className="bg-background rounded-t-2xl p-4" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '80vh', paddingBottom: 16 + getSafeAreaInsets().bottom }} onClick={(e) => e.stopPropagation?.()}>
            <Text className="block text-base font-semibold text-foreground mb-3">
              {moreItem.kind === 'image' ? '编辑这张图片' : '更多操作'}
            </Text>

            {moreItem.kind === 'image' && (
              <View className="flex flex-row flex-wrap gap-3 mb-4">
                {IMAGE_ACTIONS.map(({ action, label, icon: Icon }) => (
                  <View
                    key={action}
                    className="flex flex-col items-center justify-center rounded-xl border border-border"
                    style={{ width: '22%', paddingTop: 10, paddingBottom: 10 }}
                    onClick={() => { openEditor(moreItem, action); closeMore() }}
                  >
                    <Icon size={20} color={INK} />
                    <Text className="block text-xs text-foreground mt-1">{label}</Text>
                  </View>
                ))}
              </View>
            )}

            <View className="flex flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 mb-2" onClick={handleMoreEdit}>
              <Crop size={18} color={INK} />
              <Text className="block text-sm text-foreground">
                {moreItem.kind === 'image' ? '编辑这张图片' : '编辑题面图'}
              </Text>
            </View>
            <View className="flex flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 mb-2" onClick={handleMoreSubject}>
              <Tag size={18} color={INK} />
              <Text className="block text-sm text-foreground">修改分类</Text>
            </View>
            {/* P-034 §3.1：暂停（排程保留、可恢复）与移出（清排程）是两件事，分开呈现 */}
            <View className="flex flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 mb-2" onClick={handleMorePause}>
              <CirclePause size={18} color={INK} />
              <Text className="block text-sm text-foreground">暂停这题（保留排程）</Text>
            </View>
            <View className="flex flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 mb-2" onClick={handleMoreRemoveReview}>
              <BookmarkMinus size={18} color={INK} />
              <Text className="block text-sm text-foreground">移出复习本</Text>
            </View>
            <View className="flex flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 mb-2" onClick={handleMoreDelete}>
              <Trash2 size={18} color={DANGER} />
              <Text className="block text-sm text-destructive">删除</Text>
            </View>
            <View className="mt-2">
              <Button variant="outline" className="w-full h-11 rounded-xl" onClick={closeMore}>
                <Text className="block text-sm">取消</Text>
              </Button>
            </View>
          </View>
        </View>
      )}

      {/* 学科选择弹层（「…」→ 修改分类） */}
      {pickerItem && (
        <View style={{ position: 'fixed', left: 0, top: 0, right: 0, bottom: 0, zIndex: 200, background: 'rgba(0,0,0,0.4)' }} onClick={closePicker}>
          <View className="bg-background rounded-t-2xl p-4" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '70vh', paddingBottom: 16 + getSafeAreaInsets().bottom }} onClick={(e) => e.stopPropagation?.()}>
            <Text className="block text-base font-semibold text-foreground mb-3">选择分类</Text>
            <View className="overflow-y-auto">
              {subjects.map((s) => (
                <View key={s.id} className="mb-2">
                  <SubjectBadge name={s.name} color={s.color} showArrow onClick={() => applySubject(s)} />
                </View>
              ))}
              <View className="flex flex-row items-center gap-2 rounded-xl border border-dashed border-border px-3 py-3 mb-2" onClick={() => applySubject(null)}>
                <Text className="block text-sm text-muted-foreground">未分类 / 清除</Text>
              </View>
            </View>
            <View className="mt-2">
              <Button variant="outline" className="w-full h-11 rounded-xl" onClick={closePicker}>
                <Text className="block text-sm">取消</Text>
              </Button>
            </View>
          </View>
        </View>
      )}

      {savingEdit ? (
        <View style={{ position: 'fixed', left: 0, top: 0, right: 0, bottom: 0, zIndex: 300 }} />
      ) : null}
    </View>
  )
}
