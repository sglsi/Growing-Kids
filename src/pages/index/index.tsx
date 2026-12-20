import { View, Text, ScrollView, Image } from '@tarojs/components'
import Taro, { useDidShow, useDidHide } from '@tarojs/taro'
import { useState, useRef, useEffect } from 'react'
import { Trash2, BookmarkPlus, BookmarkMinus, CircleUser, Crop, Wand, Sparkles, Tag, Camera, CircleAlert } from 'lucide-react-taro'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/ui/feedback/empty-state'
import { HelpEntry } from '@/components/help-entry'
import { hasAgreedPolicy } from '@/services/policy-gate'
import { resolveOnboardBanner, type OnboardingState } from '@/lib/onboarding'
import { dismissOnboarding, markOnboardingDone, markOnboardingSeen, readOnboarding } from '@/lib/onboarding-store'
import ReviewItemCard from '@/components/review-item-card'
import ImageEditor, { PRINT_MAX_SIDE } from '@/components/image-editor'
import AnswerSheet from '@/components/answer-sheet'
import { ActionBtn, BottomActionBar, EmptyCard } from '@/components/filter-header'
import SubjectBadge from '@/components/subject-badge'
import SelectionBar from '@/components/selection-bar'
import { confirmDelete, useSelection } from '@/lib/use-selection'
import {
  planDeleteScroll, targetFromAnchor, decideScrollFix,
  type ScrollItemRect,
} from '@/lib/list-scroll-fix'
import {
  fetchOverview, fetchTimeline, batchDeleteTimeline, addToReviewBook, removeFromReviewBook,
  fetchSubjects, updateTimeline, replaceTimelineImage, replaceTimelineImageByKey, uploadImage, updateQuestion, getSettings, createLibrarySource,
  type Overview, type TimelineItem, type Subject, type ImageAction, type Paged, type GradeScope, type CropUploaded,
} from '@/services/api'
import { gradeLabel } from '@/constants/grades'
import { cacheGet, cacheSet, cacheListKey } from '@/services/cache'
import { getAuthState, isLoggedIn, promptLogin, type AuthState } from '@/services/auth'
import QrLoginModal from '@/components/qr-login-modal'
import PolicyConsent from '@/components/policy-consent'
import { BUILD_META } from '@/build-meta'
import { BRAND_TEXT, BRAND_FOREGROUND, DANGER, INK, INK_FAINT } from '@/lib/theme'
import { hideLoadingSafe } from '@/lib/loading'
// D-144：底部抽屉最后一个操作项要让开 iOS 安全区（安卓恒 0）
import { getSafeAreaInsets } from '@/lib/safe-area'
import { useFontScaleClass } from '@/services/font-scale'

/** 未选年级提示的关闭状态（本机记住，关掉后不再出现；P-005 决策 8） */
const GRADE_NOTICE_KEY = 'gk_grade_notice_off_v1'

/**
 * 首页头像 src（与「我的」页 `toImageSrc()` / `ensureAvatarLocal()` 同一套规则）。
 *
 * 🔴 `gk_auth_state.avatarUrl` 存的是**对象 key**（`blobs/xx/<hash>/display.webp`），
 *    不是可直接渲染的 URL：`<Image>` 不带身份令牌 ⇒ `/api/storage/files/*` 会 401，
 *    而旧版首页直接把 key 塞进 src ⇒ 微信按「本地资源」解析成
 *    `/pages/index/blobs/...` 并回 500（Console 里唯一的红色错误）。
 *    因此：① 历史数据里的 http(s) 地址可直接用；② 裸 key 优先用
 *    `gk_avatar_local` 里 downloadFile 落地的本机副本；③ 都没有就返回 ''，
 *    回退到 CircleUser 图标，绝不把 key 当 src 渲染。
 */
const AVATAR_LOCAL_KEY = 'gk_avatar_local'
function homeAvatarSrc(avatarUrl?: string): string {
  const raw = (avatarUrl || '').trim()
  if (/^https?:\/\//i.test(raw)) return raw
  try {
    const local = Taro.getStorageSync(AVATAR_LOCAL_KEY) as { key?: string; path?: string } | null
    if (local?.path && (!local.key || local.key === raw)) return local.path
  } catch { /* 读缓存失败按无副本处理 */ }
  return ''
}

/** 「更多操作」里可对图片执行的 AI 动作 */
const IMAGE_ACTIONS: { action: ImageAction | 'crop'; label: string; icon: any }[] = [
  { action: 'crop', label: '裁剪', icon: Crop },
  { action: 'auto', label: '自动调正', icon: Wand },
  { action: 'enhance', label: '智能高清', icon: Sparkles },
  // 去手写本版暂不接入（功能不完善），入口收起，实现保留
]

/**
 * 返回首页时「按 id 锚回原题」的闭环校正参数。
 *
 * ⚠️ 为什么不能"测一次没偏就收工"（思傅 2026-10-31 第三次反馈「返回后还是向上滑」）：
 * 收敛的那一拍只是**当时**没偏。返回首页后布局还在沉降 —— 缩略图在解码、
 * 题面文字在换行重算、在详情页答过的题徽标刚从旧值刷成新值，目标题**上方**的卡片
 * 会继续变高。这些变化都发生在这之后，于是一次性收敛后目标题又被顶出视口，
 * 看上去就是"还是往上滑了将近一个题位"。
 * 所以：**连续稳定 N 轮才收工**，且总窗口拉到 ~4.5s 覆盖慢图解码。
 */
const RESTORE_MAX_ATTEMPTS = 25      // 总窗口 ≈ 25 × 180ms ≈ 4.5s
const RESTORE_STABLE_ROUNDS = 3      // 连续 3 轮偏差 ≤2px 才认为真的稳了
const RESTORE_SETTLE_MS = 180        // 每轮间隔（留足布局沉降 + 一次 setData 落地）

/**
 * D-268（2026-12-17，思傅真机反馈「最近题目只显示前 20 道，后面没有打开方式」）：
 * 列表分页每页 20 条，上拉/点底部加载更多再取下一页（后端 page_size 上限 100，这里固定 20 走 page）。
 */
const INBOX_PAGE_SIZE = 20

export default function IndexPage() {
  const fontClass = useFontScaleClass()
  const [overview, setOverview] = useState<Overview | null>(null)
  const [loading, setLoading] = useState(true)
  /** P-039/P1：列表加载失败且无缓存可显示时的显式错误态（失败≠「暂无」） */
  const [loadError, setLoadError] = useState(false)
  // 最近题目（统一收件箱，图 + 题混排）
  const [inbox, setInbox] = useState<TimelineItem[]>([])
  const [inboxTotal, setInboxTotal] = useState(0)
  /** D-268：「加载更多」在途标记（页数存 ref，避免闭包过期） */
  const [loadingMore, setLoadingMore] = useState(false)
  const inboxPageRef = useRef(1)
  const loadingMoreRef = useRef(false)
  /** D-271：loadMoreInbox 里判断「这一页有没有新增」要用最新已渲染列表（闭包里的 inbox 可能落后） */
  const inboxRef = useRef<TimelineItem[]>([])
  useEffect(() => { inboxRef.current = inbox }, [inbox])
  const [busy, setBusy] = useState(false)
  // 登录态（顶部入口展示）
  const [auth, setAuth] = useState<AuthState | null>(getAuthState())
  // H5 扫码登录弹层（电脑浏览器无 wx.login，思傅 2026-10-20 拍板方案）
  const [qrVisible, setQrVisible] = useState(false)
  // 学科列表（用于「最近题目」里手动改分类）
  const [subjects, setSubjects] = useState<Subject[]>([])
  // 当前正在改分类的条目（弹层状态）
  const [pickerItem, setPickerItem] = useState<TimelineItem | null>(null)
  // 「更多操作」弹层（#3：对已加入最近题目的资料再裁剪 / 高清 / 去手写）
  const [moreItem, setMoreItem] = useState<TimelineItem | null>(null)
  // 学科筛选（思傅 2026-10-21：点学科 = 就地筛选下方「最近题目」，不再跳复习本；
  // '' = 全部。与顶部「全部 ›」的跳转是两回事）
  const [subjectFilter, setSubjectFilter] = useState('')
  /**
   * 年级筛选（`P-005`）：默认取用户设置的年级；null = 显示全部年级。
   * ⚠️ 未设置年级时**不拦截任何功能**，只在列表上方给一次轻提示（M11：引导可、门槛禁）。
   */
  const [gradeFilter, setGradeFilter] = useState<number | null>(null)
  /** 用户设置里的年级（决定默认筛选与提示文案） */
  const [userGrade, setUserGrade] = useState<number | null>(null)
  /** 上一次检索的年级落地情况（是否扩散到相邻年级），用于提示条文案 */
  const [gradeScope, setGradeScope] = useState<GradeScope | null>(null)
  /** 未选年级提示是否已被用户关掉（本机记住，不反复打扰） */
  const [gradeNoticeOff, setGradeNoticeOff] = useState(() => {
    try {
      return Taro.getStorageSync(GRADE_NOTICE_KEY) === 1
    } catch {
      return false
    }
  })
  /**
   * D-276（GK-SRS-25 P2 / §7.1 · §8.4）：L0 首用三步条的本机状态。
   * 只读本机 Storage、不上报；隐私同意前与未处理的年级提示期间不显示（先处理年级提示）。
   */
  const [onboard, setOnboard] = useState<OnboardingState>(() => readOnboarding())
  const [policyOk, setPolicyOk] = useState(() => hasAgreedPolicy())

  const gradeNoticePending = !userGrade && !gradeNoticeOff
  const questionCountForOnboard = overview?.total ?? inboxTotal
  const onboardBanner = !loading && policyOk && !gradeNoticePending
    ? resolveOnboardBanner(onboard, { questionCount: questionCountForOnboard })
    : null
  // 已有题 ⇒ 步骤 1「拍一道题」自然完成（只认本地信号，不额外请求）
  useEffect(() => {
    if (loading || inboxTotal < 1) return
    setOnboard((prev) => (prev.done.includes('input') ? prev : markOnboardingDone('input')))
  }, [loading, inboxTotal])
  // 首次显示时间只记一次
  useEffect(() => {
    if (!onboardBanner || onboard.seenAt) return
    setOnboard((prev) => (prev.seenAt ? prev : markOnboardingSeen()))
  }, [onboardBanner, onboard.seenAt])

  // 图片编辑器状态（复用 ImageEditor）
  const [editorItem, setEditorItem] = useState<TimelineItem | null>(null)
  const [editorSrc, setEditorSrc] = useState('')
  const [editorAction, setEditorAction] = useState<ImageAction | null>(null)
  /**
   * 编辑器编辑的是哪种图（思傅 2026-10-21）：
   *  - 'item'          kind=image 条目本身的图（保存 = 原位替换条目的 file_key）
   *  - 'questionImage' 题目条目的**题面图**（保存 = 原位替换 content.question_images[index]）
   */
  const [editorTarget, setEditorTarget] = useState<'item' | 'questionImage'>('item')
  // 答案面板的目标题目（思傅 2026-10-21）
  const [answerItem, setAnswerItem] = useState<TimelineItem | null>(null)
  const [editorIndex, setEditorIndex] = useState(0)
  // 列表滚动位置（思傅 2026-10-21 / 2026-10-22 增强）：
  // 进详情退出后回到「同一道题」——按 id 锚定（而非像素偏移，列表重排也不再跑偏）；
  // 列表内操作（加入复习本/删除/编辑保存/筛选）一律不触发回滚，停在当前位置。
  const [scrollTop, setScrollTop] = useState(0)
  const scrollRef = useRef(0) // 当前实际滚动位（onScroll 持续更新）
  /** 用户滚动后把受控 scrollTop state 同步回原生位置的防抖计时器（D-289 根因修复） */
  const scrollSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const restoredRef = useRef(false) // 防止每次 show 都被强行拉回旧位置
  /** 离开首页去详情前，记录点的是哪道题，回来时按 id 锚回原题 */
  const restoreItemIdRef = useRef<string>('')
  /** 用户在恢复过程中自己滚了一下 → 立刻放弃自动校正，别跟用户抢滚动条 */
  const restoreCancelledRef = useRef(false)
  /**
   * 离开首页去详情时，被点题目相对列表顶部的偏移（px；-1 = 没量到）。
   * 返回后按同一偏移还原 —— 还原的是"视觉位置"，不是"滚到顶部"（见 handleOpen 注释）。
   * -1 时闭环退化为"保持返回后的位置不再乱跑"（见 scrollToItemById）。
   */
  const restoreAnchorRef = useRef(-1)
  /** 离开首页时的原始 scrollTop（px）。返回时先还原它，再跑闭环精修 */
  const leaveScrollTopRef = useRef(0)
  /**
   * 删除后的滚动保持（D-289 重做，替代 D-076 的「重渲染后读 scrollRef − px」补丁）。
   *
   * 🔴 旧补丁为什么让人回到顶端（三处叠加，2026-12-20 模拟器实测 + 代码复核）：
   *  ① **受控 scrollTop 长期停在 0**（真根因）：用户滚动只写 scrollRef，从不回写
   *     `scrollTop` state。Taro 把 `scroll-top="{{i.p32}}"` 绑定到原生 scroll-view，
   *     页面因关闭操作面板/确认删除等重渲染时把 0 重新下发 ⇒ 原生位置被打回 0
   *     （实测：滚到 150 → 仅点开再取消面板就归 0；与删不删无关）。
   *     旧补偿在重渲染后延时 60ms 才读 `scrollRef.current` 算目标；重置的 onScroll 先到，
   *     ref 已是 0 ⇒ `target = max(0, 0 - px) = 0` ⇒ 永远回顶端。
   *     ✅ 现在 onScroll 防抖把原生位置同步回 `scrollTop` state（见下方 onScroll），
   *        重渲染下发的始终是当前位置而非 0；程序写回期间（pending）不参与同步。
   *  ② 受控 `ScrollView` 在 children（列表项）变化时也会把 native scrollTop 打回 0
   *     （D-081 同源记录；模拟器实测删前 scrollTop=700 → 列表更新瞬间 0）。
   *  ③ 旧公式对被删项**一律扣高度**：删可见项也扣（scrollTop 小于卡片高时 clamp 到 0），
   *     批量多选更容易超过 scrollTop；而删视口下方的项根本不该扣。
   *
   * ✅ 现在（纯计算见 `lib/list-scroll-fix.ts`）：
   *  - 删除前快照**原生 scrollTop + 各项 rect**（绝不读重渲染后的 scrollRef）；
   *  - 只扣「已滚出视口上沿」的被删项高度（含间距）；删可见项/下方项 scrollTop 不动；
   *  - 有上方删除项时锚定首条幸存项的删除前视觉偏移，重排后按它回算目标；
   *  - 重渲染后双帧写回并用原生 scrollOffset 闭环校验（被重置/未生效就重写），
   *    用户一触摸立即让步（见 onTouchStart / useDidHide）。
   */
  const deleteScrollFixRef = useRef<{
    pending: boolean
    seq: number
    target: number
    anchorId: string | null
    anchorOffset: number
    tries: number
    stable: number
    armedAt: number
  }>({ pending: false, seq: 0, target: 0, anchorId: null, anchorOffset: 0, tries: 0, stable: 0, armedAt: 0 })
  /** 删除补偿的过期保险（load 失败/异常时别把旧目标留到下一次列表变化再乱滚） */
  const deleteScrollExpireRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  /**
   * 在途 load 计数（思傅 2026-10-29）：骨架屏由「最后一个请求」解除。
   * 用布尔会在并发（useDidShow 的 fresh 刷新 + 用户点学科筛选）时先返回的那个
   * 提前放行，另一个还没回就拿旧数据渲染。
   */
  const pendingLoadsRef = useRef(0)
  /**
   * 请求序号（GK-23-18）：只有**最新一次** load 有权把结果写回 state。
   * 不加守卫时，连点两个学科胶囊会并发两次请求，谁先返回谁生效——
   * 表现就是「点了数学，列表却是语文的」，且计数与列表对不上。
   */
  const loadSeqRef = useRef(0)
  const sel = useSelection()

  /**
   * 按题目 id 把列表还原到「离开时这道题在屏幕上的位置」（Taro 受控 scrollTop：
   * 值不变不触发滚动，故先偏移再归位）。
   *
   * ⚠️ 锚点为什么是「相对偏移」而不是「滚到顶部」（思傅 2026-10-31 两次反馈）：
   *   第一次报「返回后向上滑了约 2 个题」，修成闭环校正后变成「还滑 1 个题位」——
   *   因为剩下的偏差不是抖动，而是**锚点选错了**：用户点的题通常在屏幕中部，
   *   把它滚到顶部本身就让内容整体上移了"它原来离顶部那段距离"。
   *   现在锚点取离开时的 `it.top - sv.top`（视觉位置），返回后还原同一个值，
   *   用户的感受就是"没动过"。
   *
   * ⚠️ 为什么还要「测量 → 定位 → 隔一会儿再测」的闭环，而不是一次算准：
   *   一次测量算出的 scrollTop 只在「此刻的布局」下正确。而返回首页这一瞬间，列表里的
   *   缩略图还在解码、题面文字还在换行重算、状态徽标（已答/未答）可能刚从旧值刷成新值 ——
   *   目标题**上方**的卡片会继续变高，于是定位完再回头看，视觉位置又偏了。
   *   所以定位后隔 120ms 复测一次，偏差 > 2px 就再修一次，直到收敛或用尽次数。
   *
   * ⚠️ 为什么必须「连续稳定 N 轮」才收工，而不是测一次没偏就撤（思傅 2026-10-31
   * 第三次反馈「返回后还是向上滑」）：
   *   收敛的那一拍只是当时没偏。返回后布局还在沉降：缩略图在解码、题面在换行重算、
   *   徽标（已答/未答）刚从旧值刷成新值，目标题**上方**的卡片会继续变高 ——
   *   等这些变化落地，目标题又被顶出视口，看上去就是"还是往上滑了将近一个题位"。
   *   8 轮 ≈ 1.3s 的旧窗口也盖不住慢图解码，已拉到 25 轮 ≈ 4.5s。
   *
   * 另外三条：节点还没渲染出来（数据刚回、列表正在重建）时**重试**而不是直接放弃；
   * 用户一旦自己动了滚动条就立刻停手（restoreCancelledRef），不能跟用户抢；
   * 锚点没量到时（-1）退化为"保持返回后的位置"，至少不再自己乱跑。
   */
  const scrollToItemById = (id: string, anchor = restoreAnchorRef.current, attempt = 0, stable = 0) => {
    if (restoreCancelledRef.current) return
    const q = Taro.createSelectorQuery()
    q.select('#list-scroll').scrollOffset()
    q.select('#list-scroll').boundingClientRect()
    q.select(`#tl-item-${id}`).boundingClientRect()
    q.exec((res: any) => {
      if (restoreCancelledRef.current) return
      const so = res?.[0] as { scrollTop: number } | null
      const sv = res?.[1] as { top: number; height: number } | null
      const it = res?.[2] as { top: number; height: number } | null
      if (!so || !sv || !it || !(it.height > 0) || !(sv.height > 0)) {
        if (attempt < RESTORE_MAX_ATTEMPTS) {
          setTimeout(() => scrollToItemById(id, anchor, attempt + 1, 0), RESTORE_SETTLE_MS)
        }
        return
      }
      // 锚点没量到（离开时的查询失败/回调迟到）：以返回后第一拍的位置为准，之后只防漂移
      if (anchor < 0) {
        restoreAnchorRef.current = Math.max(0, Math.round(it.top - sv.top))
        setTimeout(() => scrollToItemById(id, restoreAnchorRef.current, attempt + 1, 0), RESTORE_SETTLE_MS)
        return
      }
      // 目标项当前相对容器顶部的偏移 vs 想还原的偏移（离开时的视觉位置）
      const delta = (it.top - sv.top) - anchor
      if (Math.abs(delta) <= 2) {
        // 收敛也不是测一次就撤：布局还在沉降，连续稳定 N 轮才认为真的稳了
        if (stable + 1 >= RESTORE_STABLE_ROUNDS || attempt >= RESTORE_MAX_ATTEMPTS) return
        setTimeout(() => scrollToItemById(id, anchor, attempt + 1, stable + 1), RESTORE_SETTLE_MS)
        return
      }
      const target = Math.max(0, so.scrollTop + delta)
      // 双帧：先偏移 1px 再归位，强制 Taro 认为 scrollTop 变了（值相同不触发滚动）
      setScrollTop(Math.max(0, target - 1))
      setTimeout(() => {
        if (restoreCancelledRef.current) return
        setScrollTop(target)
        setTimeout(() => scrollToItemById(id, anchor, attempt + 1, 0), RESTORE_SETTLE_MS)
      }, 40)
    })
  }

  /**
   * 删除前快照：原生 scrollTop + scroll-view 顶 + 列表各项 rect → 删除后的目标滚动计划。
   * 🔴 必须在列表 DOM 变化（setInbox）之前调用：变化后 ScrollView 会被打回 0，量到的全废。
   */
  const snapshotDeleteScroll = (
    ids: string[],
  ): Promise<{ target: number; anchorId: string | null; anchorOffset: number } | null> =>
    new Promise((resolve) => {
      if (!ids.length) { resolve(null); return }
      const list = inboxRef.current
      const q = Taro.createSelectorQuery()
      q.select('#list-scroll').scrollOffset()
      q.select('#list-scroll').boundingClientRect()
      list.forEach((it) => q.select(`#tl-item-${it.id}`).boundingClientRect())
      q.exec((res: any) => {
        const so = res?.[0] as { scrollTop?: number } | null
        const sv = res?.[1] as { top?: number } | null
        const rects: ScrollItemRect[] = []
        for (let i = 0; i < list.length; i++) {
          const r = res?.[2 + i] as { top?: number; height?: number } | null
          if (r && typeof r.top === 'number' && typeof r.height === 'number' && r.height > 0) {
            rects.push({ id: list[i].id, top: r.top, height: r.height })
          }
        }
        if (!rects.length) { resolve(null); return }
        const nativeTop = typeof so?.scrollTop === 'number' && so.scrollTop >= 0 ? so.scrollTop : scrollRef.current
        const viewportTop = typeof sv?.top === 'number' ? sv.top : 0
        const plan = planDeleteScroll({ scrollTop: nativeTop, viewportTop, rects, deletingIds: ids })
        resolve({ target: plan.fallbackTarget, anchorId: plan.anchorId, anchorOffset: plan.anchorOffset })
      })
    })

  /**
   * 删除成功后、触发列表刷新前调用：把快照目标挂起（arm）。
   * 量不到 rect 时退回「保持当前 scrollRef」——至少也要把被重置到 0 的滚动位写回来。
   */
  const armDeleteScrollFix = async (ids: string[]) => {
    const plan = await snapshotDeleteScroll(ids)
    const seq = deleteScrollFixRef.current.seq + 1
    deleteScrollFixRef.current = {
      pending: true,
      seq,
      target: plan ? plan.target : Math.max(0, Math.round(scrollRef.current)),
      anchorId: plan?.anchorId ?? null,
      anchorOffset: plan?.anchorOffset ?? 0,
      tries: 0,
      stable: 0,
      armedAt: Date.now(),
    }
    if (deleteScrollExpireRef.current) clearTimeout(deleteScrollExpireRef.current)
    deleteScrollExpireRef.current = setTimeout(() => {
      const cur = deleteScrollFixRef.current
      if (cur.seq === seq && cur.pending) cur.pending = false
    }, 8000)
  }

  /**
   * 删除后的滚动写回 + 闭环校验（D-289）：
   * 受控 ScrollView 的 children 一变就回 0（D-081；本轮模拟器实测 700→0、150→0）。
   * 所以不能只写一次：写完查**原生** scrollOffset，偏离目标就重写（双帧防「同值不触发滚动」），
   * 连续稳定两轮才收工；用户一触摸（onTouchStart）或离开页面（useDidHide）立即让步。
   * 删可见项/下方项时计划目标就是原 scrollTop——不额外滚动，只负责把原生重置的 0 钉回去。
   */
  useEffect(() => {
    const fix = deleteScrollFixRef.current
    if (!fix.pending) return
    if (Date.now() - fix.armedAt > 8000) { fix.pending = false; return }
    // 列表都清空了：内容不足一屏会被原生钳到 0，无需补偿
    if (inboxRef.current.length === 0) { fix.pending = false; return }
    const seq = fix.seq
    let stopped = false
    const timers: Array<ReturnType<typeof setTimeout>> = []
    const isStale = () => {
      const cur = deleteScrollFixRef.current
      return cur.seq !== seq || !cur.pending
    }
    const later = (fn: () => void, ms: number) => {
      const t = setTimeout(() => { if (!stopped && !isStale()) fn() }, ms)
      timers.push(t)
    }
    function writeAndVerify(target: number) {
      // 双帧：目标 0 也要先跳 1 再回 0（受控值同值不触发滚动）
      setScrollTop(target <= 0 ? 1 : target - 1)
      later(() => {
        setScrollTop(target)
        later(step, 40)
      }, 40)
    }
    function step() {
      if (stopped || isStale()) return
      const anchorId = deleteScrollFixRef.current.anchorId
      const q = Taro.createSelectorQuery()
      q.select('#list-scroll').scrollOffset()
      q.select('#list-scroll').boundingClientRect()
      if (anchorId) q.select(`#tl-item-${anchorId}`).boundingClientRect()
      q.exec((res: any) => {
        if (stopped || isStale()) return
        const cur = deleteScrollFixRef.current
        const actualRaw = Number((res?.[0] as any)?.scrollTop)
        const actual = Number.isFinite(actualRaw) ? actualRaw : NaN
        let target = cur.target
        if (cur.anchorId) {
          const svTop = Number((res?.[1] as any)?.top)
          const anchorTop = Number((res?.[2] as any)?.top)
          if (Number.isFinite(actual) && Number.isFinite(svTop) && Number.isFinite(anchorTop)) {
            target = targetFromAnchor(actual, anchorTop - svTop, cur.anchorOffset)
            cur.target = target
          }
        }
        const decision = decideScrollFix(actual, target, cur.stable, cur.tries)
        if (decision === 'done') {
          cur.pending = false
          if (deleteScrollExpireRef.current) { clearTimeout(deleteScrollExpireRef.current); deleteScrollExpireRef.current = null }
          if (Number.isFinite(actual)) scrollRef.current = actual
          return
        }
        if (decision === 'stay') {
          cur.stable += 1
          later(step, 120)
          return
        }
        cur.stable = 0
        cur.tries += 1
        writeAndVerify(target)
      })
    }
    // 立刻量一轮：没被重置且已在目标位（删可见项/下方项）⇒ 不写任何 scrollTop，两次校验后收工
    later(step, 0)
    return () => {
      stopped = true
      timers.forEach((t) => clearTimeout(t))
    }
  }, [inbox])

  // 卸载时清掉过期保险与滚动同步计时器
  useEffect(() => () => {
    if (deleteScrollExpireRef.current) { clearTimeout(deleteScrollExpireRef.current); deleteScrollExpireRef.current = null }
    if (scrollSyncTimerRef.current) { clearTimeout(scrollSyncTimerRef.current); scrollSyncTimerRef.current = null }
  }, [])

  /**
   * 加载列表。
   * ⚠️ silent（思傅 2026-10-23 修「加入/移出复习本后跳到第 1 题」）：
   * 列表内写操作（加入/移出复习本、删除、编辑保存）后缓存已被 api.ts 失效，
   * 非 silent 的 load 会走 setLoading(true) → 整页骨架屏 → ScrollView 内容塌缩 →
   * 滚动位置被原生钳到顶部 ⇒ 操作完 visually 跳回第 1 题（已改过两次都没治住，
   * 前两次只修了「从详情返回」的锚回，没治列表内操作这条路径）。
   * silent = 不置 loading、不显骨架，旧列表留在屏上，后台拉新数据静默替换。
   *
   * ⚠️ fresh（思傅 2026-10-29 修「新加题目回首页不刷新」）：
   * 每次页面显示都**跳过本地缓存**直接取服务端。旧实现先拿缓存铺首帧，若网络
   * 请求这一轮失败（304/慢网/后端刚醒），列表就停在缓存上，用户看到的就是
   * 「新加的题没出现」。缓存只用于「首次进页面 0 等待」，不该用于「回到页面」。
   *
   * ⚠️ silent 只表示「**开始时**不要主动把骨架屏顶出来」，**不能**连带把
   * 「结束时解除骨架」也跳过（思傅 2026-10-29 报「首页内容一直不能正常显示」）：
   * 上一版 finally 写的是 `if (!opts.silent) setLoading(false)`，而 useDidShow
   * 又固定传 silent:true ⇒ loading 初值 true 永远没人置回 false ⇒ 统计区、学科
   * 分类、「最近题目」全被 `<View>{loading ? 骨架 : 内容}</View>` 挡住，只剩三块
   * 灰条，而且请求再成功也不显示。现在：缓存命中即解除；请求结束（成功或失败）
   * 由**最后一个**在途请求解除——用计数而非布尔，避免并发时先返回的那个提前放行。
   */
  const load = async (
    sid = subjectFilter,
    opts: { silent?: boolean; fresh?: boolean; grade?: number | null; pages?: number } = {},
  ) => {
    const seq = ++loadSeqRef.current
    pendingLoadsRef.current += 1
    // D-268：新请求接管本轮列表；上一轮在途的「加载更多」靠序号守卫丢弃，标志位在这里复位
    loadingMoreRef.current = false
    setLoadingMore(false)
    const pages = Math.max(1, Math.min(opts.pages ?? 1, 50))
    setAuth(getAuthState())
    // 新一轮加载开始：清掉上一轮的失败标记（P-039/P1 错误态）
    setLoadError(false)
    // 年级：显式传入优先（useDidShow 对齐设置后要立即用新值），否则用当前筛选状态
    const grade = opts.grade === undefined ? gradeFilter : opts.grade
    // SWR（思傅 2026-10-21：没触发数据库操作时只读缓存）：
    // 先同步读本地缓存渲染首帧（0 网络等待），再后台刷新、静默回写。
    // 写操作已在 api.ts 收口失效缓存，这里取到即是最新。
    // ⚠️ 缓存 key 必须带 grade：否则「换年级」会命中上一个年级的缓存，
    //    表现为「点了筛选，列表没变」（静默串数据，最难排查的一类）。
    const listKey = cacheListKey('tl', { scope: 'recent', subjectId: sid || '', grade: grade ?? '', pageSize: INBOX_PAGE_SIZE })
    const cachedOv = opts.fresh ? null : cacheGet<Overview>('tl:ov')
    // D-268：多页刷新（从详情返回时保住已加载的页数）不走只存第一页的 SWR 缓存
    const cachedList = opts.fresh || pages > 1 ? null : cacheGet<Paged<TimelineItem>>(listKey)
    const cachedSubs = opts.fresh ? null : cacheGet<Subject[]>('subj:list')
    if (cachedOv || cachedList || cachedSubs) {
      if (cachedOv) setOverview(cachedOv)
      if (cachedList) {
        setInbox(cachedList.list)
        setInboxTotal(cachedList.total)
        setGradeScope(cachedList.grade_scope ?? null)
        inboxPageRef.current = 1
      }
      if (cachedSubs) setSubjects(cachedSubs)
      // 缓存已经把内容铺上屏了，骨架屏没有继续挡着的理由（哪怕这次是 silent 调用）
      setLoading(false)
    } else if (!opts.silent) {
      setLoading(true)
    }
    try {
      // ⚠️ 不要把 overview 和列表放进同一个 Promise.all（思傅 2026-10-29
      // 「内容一直不能正常显示」的第二个原因）：overview 是聚合统计，
      // 跨境实测 5~8 秒（app 日志里 5777/8107/6678ms 比比皆是），而
      // /api/timeline 常在 1~3 秒内回。绑在一起 ⇒ 三块统计、学科分类、
      // 「最近题目」全要等那个最慢的请求，用户看到的就是「一直空着」。
      // 现在列表先到先渲染，统计后到再填；statistics 失败不影响列表。
      const [listPages, subs] = await Promise.all([
        // 学科与年级筛选都走后端，不是前端过滤——否则只能筛已加载的 20 条
        // D-268：pages>1 时按页并行取回（用于从详情返回等刷新时保住用户已翻到的页数）
        pages === 1
          ? fetchTimeline({
              scope: 'recent',
              subjectId: sid || undefined,
              grade: grade ?? undefined,
              page: 1,
              pageSize: INBOX_PAGE_SIZE,
            }).then((r) => [r])
          : Promise.all(Array.from({ length: pages }, (_, i) => fetchTimeline({
              scope: 'recent',
              subjectId: sid || undefined,
              grade: grade ?? undefined,
              page: i + 1,
              pageSize: INBOX_PAGE_SIZE,
            }))),
        fetchSubjects().catch(() => [] as Subject[]),
      ])
      // 期间用户又切了筛选 ⇒ 本次结果已过期，丢弃（缓存由新的那次负责回写）
      if (seq !== loadSeqRef.current) return
      const seenIds = new Set<string>()
      const merged: TimelineItem[] = []
      for (const r of listPages) {
        for (const it of r.list) {
          if (seenIds.has(it.id)) continue
          seenIds.add(it.id)
          merged.push(it)
        }
      }
      const lastPage = listPages[listPages.length - 1]
      const list: Paged<TimelineItem> = { ...lastPage, list: merged, page: pages }
      setLoadError(false)
      setInbox(list.list)
      setInboxTotal(list.total)
      setGradeScope(list.grade_scope ?? null)
      setSubjects(subs)
      inboxPageRef.current = pages
      // 缓存只存第一页查询（与 SWR 首屏读取的 key 对齐）；多页合并结果不入缓存
      if (pages === 1) cacheSet(listKey, list)
      if (subs.length) cacheSet('subj:list', subs)
      // 列表已经能看了，先把骨架屏撤掉（finally 的计数只做兜底）
      setLoading(false)

      // 统计单独跑，**不 await**：它是聚合查询，跨境 5~8 秒是常态，
      // 放在 try 里会让 finally 迟迟不执行（计数不归零），也会把整段流程拖住。
      // 失败就保留旧值/0，不影响列表——用户要看的是题目，不是三个数字。
      void fetchOverview()
        .then((ov) => {
          // 同上：迟到的统计不能盖掉新筛选的结果
          if (seq !== loadSeqRef.current) return
          setOverview(ov)
          cacheSet('tl:ov', ov)
        })
        .catch((e) => console.error('加载概览失败', e))
    } catch (e) {
      console.error('加载列表失败', e)
      // 过期请求的失败不该打扰当前筛选结果（列表正在被更新的那次接管）
      if (seq !== loadSeqRef.current) return
      // P-039/P1：有缓存则静默保留旧列表（刷新失败不打扰，历史权衡不变）；
      // 完全无缓存且无列表数据时升级为显式错误态 + 重试，
      // 绝不落到「收件箱还是空的」——失败伪装成「暂无」是 D-111 那类困惑的同源问题。
      if (!cachedList) {
        if (!inbox.length) setLoadError(true)
        else Taro.showToast({ title: '加载失败，请稍后重试', icon: 'none' })
      }
    } finally {
      // 解除骨架屏：只由最后一个在途请求做，且**与 silent 无关**。
      // 失败路径同样走这里——宁可显示「暂无内容」也别让用户对着灰条干等。
      pendingLoadsRef.current = Math.max(0, pendingLoadsRef.current - 1)
      if (pendingLoadsRef.current === 0) setLoading(false)
    }
  }

  /** 点学科胶囊：就地筛选下方最近题目（不跳页）；再点一次 / 点「全部」取消 */
  const filterSubject = (sid: string) => {
    setSubjectFilter(sid)
    // D-268：换筛选回到第一页
    inboxPageRef.current = 1
    void load(sid)
  }

  /**
   * D-268：加载下一页最近题目（上拉触底或点底部「加载更多」）。
   * 与 load 共用序号守卫：期间切了学科/年级或重跑了 load，迟到的旧页直接丢弃。
   */
  const loadMoreInbox = async () => {
    if (loadingMoreRef.current) return
    if (inbox.length >= inboxTotal) return
    loadingMoreRef.current = true
    setLoadingMore(true)
    const seq = loadSeqRef.current
    const nextPage = inboxPageRef.current + 1
    try {
      const res = await fetchTimeline({
        scope: 'recent',
        subjectId: subjectFilter || undefined,
        grade: gradeFilter ?? undefined,
        page: nextPage,
        pageSize: INBOX_PAGE_SIZE,
      })
      if (seq !== loadSeqRef.current) return
      const prev = inboxRef.current
      const seen = new Set(prev.map((x) => x.id))
      const fresh = res.list.filter((x) => !seen.has(x.id))
      if (!fresh.length) {
        // D-271：空页/全部与已加载重复 ⇒ 已到末页（或翻页期间数据变动让旧 total 虚高）。
        // 收敛到当前已加载条数，底部切「已经到底啦」；不再停在（n/n+1）反复请求越界页（416）。
        setInboxTotal(prev.length)
        return
      }
      setInbox([...prev, ...fresh])
      setInboxTotal(res.total)
      inboxPageRef.current = nextPage
    } catch (e) {
      if (seq === loadSeqRef.current) {
        console.error('加载更多失败', e)
        Taro.showToast({ title: '加载更多失败，请重试', icon: 'none' })
      }
    } finally {
      if (seq === loadSeqRef.current) {
        loadingMoreRef.current = false
        setLoadingMore(false)
      }
    }
  }

  useDidShow(() => {
    sel.exit()
    // 从详情页返回：回到「同一道题」（按 id 锚定），不回顶部。只恢复一次。
    // 仅靠 restoreItemIdRef 判断（handleOpen 写入）；列表内操作不写它 → 不会误滚。
    if (!restoredRef.current && restoreItemIdRef.current) {
      restoredRef.current = true
      restoreCancelledRef.current = false
      /**
       * 先把离开时的原始滚动位还原（微信 navigateBack 一般会自己保留，这里双保险；
       * 万一只怕不保留，表现为「回来先看到列表顶部再跳回去」）。
       * 只修"scrollTop 没变"这一项 —— 布局漂移交给随后启动的闭环按 id 精修。
       */
      if (leaveScrollTopRef.current > 0) setScrollTop(leaveScrollTopRef.current)
      /**
       * 闭环校正**立刻**启动，不等 fresh 请求返回：返回瞬间布局就开始沉降了
       * （旧代码在 load 的 finally 里才启动，晚一个网络来回）。
       * 节点还没渲染出来时循环自己会重试（列表正在重建/骨架屏），不需要等数据。
       */
      setTimeout(() => scrollToItemById(restoreItemIdRef.current), 60)
    }
    // fresh：回到本页一律以服务端为准（新增题目/识别入库/别处改答案都要立刻可见）
    // D-268：保住已加载的页数，否则翻到第 2 页点进详情再返回就只剩前 20 条、锚点题也不在列表里
    void load(subjectFilter, { silent: true, fresh: true, pages: inboxPageRef.current })
    // 年级（P-005）：设置可能在「我的」页被改过，回来对齐一次。
    // ⚠️ 不 await —— 列表先出来；只有年级真的变了才补一次静默刷新，
    //    避免每次回到首页都白白多发一次列表请求。
    void getSettings()
      .then((s) => {
        const g = s.grade ?? null
        if (g === userGrade) return
        setUserGrade(g)
        setGradeFilter(g)
        inboxPageRef.current = 1
        void load(subjectFilter, { silent: true, fresh: true, grade: g })
      })
      .catch((e) => {
        // 未登录 / 后端暂不可用：按「未选年级」处理，检索照常可用
        console.warn('[index] 读取年级设置失败', e)
      })
  })

  /** 离开首页（再进详情/识别页等）：停掉闭环，别在后台页面里量布局 */
  useDidHide(() => {
    restoreCancelledRef.current = true
    if (deleteScrollFixRef.current.pending) deleteScrollFixRef.current.pending = false
  })

  const goRecognize = () => {
    Taro.setStorageSync('recog_mode', 'paper')
    Taro.navigateTo({ url: '/pages/recognize/index' })
  }
  // D-127（思傅 2026-11-21）：首页旧的「题答分传」/「导入」两个入口函数随三个次操作键一并删除。
  // 需要「题答分传」就走识别页顶部同名 tab（识别页是唯一入口，术语也已统一）。
  // 需要导入文件就进底部 tab「资料」（那里的「导入」落点是 library_docs，语义唯一）。
  const goReviewBook = () => {
    Taro.setStorageSync('filter_subject_id', '')
    Taro.switchTab({ url: '/pages/subject/index' })
  }
  // 2026-11-02：资料库升级为 tab 页（原「文档」tab 改名「资料」）
  // ⇒ 必须 switchTab；navigateTo 到 tabBar 页会被微信直接拒绝（点了没反应）
  // D-127：首页不再放「资料库」键（底部 tab「资料」就是它），goLibrary 一并删除。
  const goProfile = () => Taro.navigateTo({ url: '/pages/profile/index' })

  /** 顶部登录入口：未登录点一下直接微信一键登录；已登录进入「我的」 */
  const handleAuthTap = async () => {
    if (isLoggedIn()) {
      goProfile()
      return
    }
    // H5（电脑浏览器）：没有 wx.login，改走扫码登录弹层
    if (Taro.getEnv() === Taro.ENV_TYPE.WEB) {
      setQrVisible(true)
      return
    }
    const ok = await promptLogin()
    if (ok) load()
  }

  // ---------- 手动改分类 ----------
  const openSubjectPicker = (item: TimelineItem) => setPickerItem(item)
  const closePicker = () => setPickerItem(null)
  const applySubject = async (sub: Subject | null) => {
    const item = pickerItem
    if (!item) return
    const next = sub
      ? { subject_id: sub.id, subjects: { id: sub.id, name: sub.name, color: sub.color } }
      : { subject_id: null as string | null, subjects: null as null }
    // 乐观更新（失败会回滚）
    const prev = inbox
    setInbox((p) => p.map((it) => it.id === item.id ? { ...it, ...next } : it))
    closePicker()
    try {
      await updateTimeline(item.id, { subject_id: sub ? sub.id : null })
      // GK-23-17：学科筛选是**后端按 subjectId** 筛的，改完分类就不再属于当前筛选
      // ⇒ 必须当场移出，否则「筛数学却躺着语文题」，且顶部计数与列表对不上。
      // 未筛选（全部）时保留在原位——那条确实还在列表里，没必要让它跳走。
      const nextSid = sub ? sub.id : ''
      const stillMatches = !subjectFilter || nextSid === subjectFilter
      if (!stillMatches) {
        setInbox((p) => p.filter((it) => it.id !== item.id))
        setInboxTotal((n) => Math.max(0, n - 1))
      }
      Taro.showToast({
        title: `${sub ? `已归为「${sub.name}」` : '已设为未分类'}${stillMatches ? '' : '，已移出当前筛选'}`,
        icon: 'none',
      })
      // 三个统计数字按学科聚合，改分类必须重算，否则停在旧值（GK-23-17 后半句）。
      // 迟到结果用序号守卫挡掉：期间用户切了筛选，就不该被这次改分类的结果覆盖。
      const seqAtCall = loadSeqRef.current
      void fetchOverview()
        .then((ov) => {
          if (seqAtCall !== loadSeqRef.current) return
          setOverview(ov)
          cacheSet('tl:ov', ov)
        })
        .catch((e) => console.error('改分类后刷新统计失败', e))
    } catch (e) {
      // 失败回滚，并把服务端真实原因透出（修复「更新失败，请重试」无信息可查）
      setInbox(prev)
      const msg = e instanceof Error && e.message ? e.message : '更新失败，请重试'
      console.error('改分类失败', e)
      Taro.showToast({ title: msg, icon: 'none' })
    }
  }

  // ---------- 「更多操作」（#3） ----------
  const openMore = (item: TimelineItem) => setMoreItem(item)
  const closeMore = () => setMoreItem(null)

  // ---------- 填答案（思傅 2026-10-21）----------
  // 列表条目旁的「＋填答案」：拉起页内面板（不跳页，保住滚动位置与筛选上下文）。
  // 面板里所有写入都按 item.id 定位，答案内嵌在该题目记录里，不可能存到别的题。
  const openAnswer = (item: TimelineItem) => setAnswerItem(item)
  const closeAnswer = () => setAnswerItem(null)
  /** 答案保存后：就地替换列表中该条，避免整页刷新导致滚动跳变 */
  const handleAnswerSaved = (updated: TimelineItem) => {
    setInbox((prev) => prev.map((x) => (x.id === updated.id ? updated : x)))
  }

  /**
   * 打开图片编辑器（思傅 2026-10-21 规则：点图片 = 直接打开该图片并可编辑）。
   * @param target 'item' = 图片条目本身；'questionImage' = 题目条目的题面图
   * @param index  题面图下标（target='questionImage' 时有效）
   * @param srcOverride 由点击处直接传来的图地址（优先使用，避免再次推导错位）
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
    if (!src) {
      Taro.showToast({ title: '图片地址缺失，请下拉刷新后重试', icon: 'none' })
      return
    }
    setEditorItem(item)
    setEditorSrc(src)
    setEditorAction(action === 'crop' ? null : action)
    setEditorTarget(target)
    setEditorIndex(index)
    closeMore()
  }

  /**
   * 编辑器返回：把编辑结果保存并替换原图。
   *
   * 🔴 P-073 / S1b：入参有两种形态——
   *  · `string` = 本地临时路径（老路径）⇒ 各分支照旧 `uploadImage`；
   *  · `CropUploaded` = 编辑器里后端刚产出、**已入库**的成品（含 original 高分）
   *    ⇒ 直接复用 key，**绝不再上传一次**（重传会用 display 档把高分 original 覆盖掉）。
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
    // 归一：老路径上传；key 路径原样用。三个分支共用，避免漏掉哪一处又二次上传。
    const asUpload = async (purpose: 'attach' | 'save') => (
      typeof result === 'string'
        ? await uploadImage(result, { purpose })
        : { key: result.key, url: result.url, thumb_key: result.thumb_key, timeline_id: undefined }
    )
    try {
      if (target === 'questionImage') {
        // 题目题面图：attach 上传（不建条目）→ 原位替换 question_images[index]
        const up = await asUpload('attach')
        const keys = item.content?.question_images || []
        const nextKeys = keys.map((k, i) => (i === index ? up.key : k))
        await updateQuestion(item.id, { question_images: nextKeys })
        hideLoadingSafe()
        Taro.showToast({ title: '图片已更新', icon: 'success' })
      } else if (editorAction === 'enhance' || editorAction === 'auto') {
        // 智能高清 / 自动调正的结果另存为新图片，原图不覆盖。
        // 设计红线「始终保留原图可回退」（自动调正与智能高清重构方案 §3.4）：
        // 处理可能把图改得不适合阅读，覆盖后用户就再也回不到原图。
        // 🔴 D-286（Option A）：整图另存为「母卷/来源图」（资料库条目）⛔ 不建普通题目条目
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
        await replaceTimelineImage({ id: item.id, subject_id: item.subject_id }, result)
        hideLoadingSafe()
        Taro.showToast({ title: '已更新该资料', icon: 'success' })
      } else {
        // S1b：编辑器已回传库内对象，直接换 file_key / thumb_key，不重传
        await replaceTimelineImageByKey({ id: item.id, subject_id: item.subject_id }, result)
        hideLoadingSafe()
        Taro.showToast({ title: '已更新该资料', icon: 'success' })
      }
      load(subjectFilter, { silent: true, pages: inboxPageRef.current })
    } catch (e) {
      hideLoadingSafe()
      console.error('保存编辑结果失败', e)
      const msg = e instanceof Error && e.message ? e.message : '保存失败，请重试'
      Taro.showToast({ title: msg, icon: 'none' })
    } finally {
      setSavingEdit(false)
    }
  }

  /** 「…」里的「编辑」：图片条目编辑自身图；题目条目编辑第一张题面图 */
  const handleMoreEdit = () => {
    const item = moreItem
    if (!item) return
    const hasQuestionImg = (item.question_image_urls || []).length > 0
    if (item.kind === 'image') {
      openEditor(item, 'crop', 'item', 0)
      return
    }
    if (hasQuestionImg) {
      openEditor(item, 'crop', 'questionImage', 0)
      return
    }
    closeMore()
    Taro.showToast({ title: '该条目没有图片可编辑', icon: 'none' })
  }

  const handleMoreSubject = () => {
    const item = moreItem
    closeMore()
    if (item) openSubjectPicker(item)
  }
  const handleMoreReview = async () => {
    const item = moreItem
    closeMore()
    if (!item) return
    try {
      await addToReviewBook([item.id])
      Taro.showToast({ title: '已加入复习本', icon: 'success' })
      load(subjectFilter, { silent: true, pages: inboxPageRef.current })
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '操作失败', icon: 'none' })
    }
  }
  /** 思傅 2026-10-23：已加入复习本的题目，「…」里要能直接移出（原来只有加入、没有移出） */
  const handleMoreRemoveReview = async () => {
    const item = moreItem
    closeMore()
    if (!item) return
    try {
      await removeFromReviewBook([item.id])
      Taro.showToast({ title: '已移出复习本', icon: 'success' })
      load(subjectFilter, { silent: true, pages: inboxPageRef.current })
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '操作失败', icon: 'none' })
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
    try {
      await batchDeleteTimeline([item.id])
      Taro.showToast({ title: '已删除', icon: 'success' })
      // D-289：先快照（旧列表还在 DOM 里，ScrollView 还没重置）→ 再触发 reload
      await armDeleteScrollFix([item.id])
      load(subjectFilter, { silent: true, pages: inboxPageRef.current })
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '删除失败', icon: 'none' })
    }
  }

  /**
   * 点列表（功能按键以外的区域）→ 进题目详情（思傅 2026-10-21 规则）。
   * 点图**片**的走 openEditor（打开图片并可编辑），不进详情。
   *
   * ⚠️ 返回后要还原的是「这道题当时在屏幕上的**位置**」，不是「滚到它顶部」
   * （思傅 2026-10-31 第二次反馈「返回后还是向上滑了约 1 个题位」）：
   * 用户点的题往往在屏幕中部，若返回时把它滚到顶部，内容整体上移 ——
   * 偏差正好就是"它原来离顶部多远"，看起来就是"滑了 1~2 个题"。
   * 所以离开前先量下它相对列表顶部的偏移，回来按同一个偏移还原。
   */
  const handleOpen = (item: TimelineItem) => {
    if (sel.selecting) { sel.toggle(item.id); return }
    // 记录点的是哪道题，回来时按 id 找回它（列表重排也不会找错题）
    restoreItemIdRef.current = item.id
    restoredRef.current = false
    restoreCancelledRef.current = false
    // 锚点先置"没量到"：量失败了闭环会退化为"保持返回后的位置"，
    // 而不是沿用上一道题的偏移（那会把列表拽到一个错位置）
    restoreAnchorRef.current = -1
    // 原始滚动位同步留下（useDidShow 里先还原它，再跑闭环精修）
    leaveScrollTopRef.current = scrollRef.current

    let navigated = false
    const go = () => {
      if (navigated) return
      navigated = true
      Taro.navigateTo({ url: `/pages/detail/index?id=${item.id}` })
    }
    const q = Taro.createSelectorQuery()
    q.select('#list-scroll').boundingClientRect()
    q.select(`#tl-item-${item.id}`).boundingClientRect()
    q.exec((res: any) => {
      const sv = res?.[0] as { top: number; height: number } | null
      const it = res?.[1] as { top: number; height: number } | null
      if (sv && it && sv.height > 0 && it.height > 0) {
        const offset = it.top - sv.top
        // 合法性守卫：用户刚点过这道题，它必然在视口内 ⇒ 偏移不该超出容器高度。
        // 查询回调晚于兜底跳转落地时（页面已在转场）可能量到无效值，这时宁缺勿错。
        if (offset >= -8 && offset <= sv.height + 50) {
          // 夹到 >=0：点在列表最上面那道题时 it.top 可能略高于容器顶，负数没意义
          restoreAnchorRef.current = Math.max(0, Math.round(offset))
        }
      }
      go()
    })
    // 兜底：查询回调不返回也要能进详情，绝不能让点击失灵
    setTimeout(go, 60)
  }

  /** 点列表里的图片 → 直接打开该图片（可编辑） */
  const handleTapImage = (item: TimelineItem, url: string, index: number, kind: 'item' | 'questionImage') => {
    if (sel.selecting) { sel.toggle(item.id); return }
    openEditor(item, 'crop', kind, index, url)
  }

  const handleDelete = async () => {
    if (sel.isEmpty) return
    const ids = Array.from(sel.selected)
    const ok = await confirmDelete(sel.count, '条', {
      labels: inbox
        .filter((i) => sel.selected.has(i.id))
        .map((i) => i.title || (i.content?.question || '').slice(0, 24) || '图片条目'),
    })
    if (!ok) return
    setBusy(true)
    try {
      await batchDeleteTimeline(ids)
      Taro.showToast({ title: '已删除', icon: 'success' })
      // D-289：先在当前列表布局下快照（此时还没退出选择态/没换列表）→ 再退出选择态并 reload
      await armDeleteScrollFix(ids)
      sel.exit()
      load(subjectFilter, { silent: true, pages: inboxPageRef.current })
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '删除失败', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  const handleAddToReview = async () => {
    if (sel.isEmpty) return
    setBusy(true)
    try {
      await addToReviewBook(Array.from(sel.selected))
      Taro.showToast({ title: '已加入复习本', icon: 'success' })
      sel.exit()
      load(subjectFilter, { silent: true, pages: inboxPageRef.current })
    } catch (e) {
      console.error(e)
      Taro.showToast({ title: '操作失败', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  /** 首用条主行动：拍题 / 看最近一条 / 去复习本 / 去「我的文档」（D-276） */
  const runOnboardAction = () => {
    if (!onboardBanner) return
    if (onboardBanner.action === 'photo') {
      goRecognize()
    } else if (onboardBanner.action === 'open-latest') {
      const first = inbox[0]
      if (first) handleOpen(first)
      else goReviewBook()
    } else if (onboardBanner.action === 'go-review') {
      goReviewBook()
    } else if (onboardBanner.action === 'go-docs') {
      // 复习本是 tab 页（switchTab 不能带参）：用一次性标记让复习本落到「我的文档」视图
      try { Taro.setStorageSync('subject_docs_pending', 1) } catch { /* 存不了就只到复习本 */ }
      Taro.switchTab({ url: '/pages/subject/index' })
    }
  }
  const dismissOnboard = () => {
    setOnboard(dismissOnboarding())
  }

  return (
    <View className={`bg-background ${fontClass}`} style={{ position: 'relative', height: '100vh' }}>
      {/*
        业务级隐私同意弹窗（思傅 2026-11-03）：必须挂在**页面**里，不能挂 App 根
        —— Taro 4.1.9 不渲染 App 的兄弟节点（见 app.tsx 里的说明）。
        首页是启动落地页，放这儿等于「首次进入就问一次」。
      */}
      <PolicyConsent onAgreed={() => { setPolicyOk(true); setOnboard(readOnboarding()) }} />
      <QrLoginModal
        visible={qrVisible}
        onClose={() => setQrVisible(false)}
        onSuccess={() => {
          setQrVisible(false)
          setAuth(getAuthState())
          load()
        }}
      />
      <ScrollView
        id="list-scroll"
        scrollY
        scrollTop={scrollTop}
        // 用户手指一碰就放弃「返回后锚回原题」与「删除后滚动写回」的自动校正：
        // 宁可他停在想看的位置，也不要程序在他滚动时把列表拽回去
        onTouchStart={() => {
          restoreCancelledRef.current = true
          if (deleteScrollFixRef.current.pending) deleteScrollFixRef.current.pending = false
        }}
        onScroll={(e) => {
          const v = (e as any)?.detail?.scrollTop || 0
          scrollRef.current = v
          // D-289 根因修复：受控 scrollTop 必须跟上用户滚动，否则 Taro 重渲染会把
          // 旧的 0 重新下发给原生 scroll-view（关闭浮层/删除前就已被打回顶部）。
          // 防抖 80ms 收敛，避免滚动每帧 setState；关闭浮层等停止滚动后的重渲染拿到的已是新值。
          if (scrollSyncTimerRef.current) clearTimeout(scrollSyncTimerRef.current)
          scrollSyncTimerRef.current = setTimeout(() => {
            scrollSyncTimerRef.current = null
            // 程序写回（删除保持/返回锚定）进行中时由闭环自己写，别被中间值覆盖
            if (deleteScrollFixRef.current.pending) return
            const cur = scrollRef.current
            setScrollTop((prev) => (Math.abs(prev - cur) < 0.5 ? prev : cur))
          }, 80)
        }}
        // D-268：上拉触底加载下一页最近题目（原来只有前 20 条，后面没有任何入口）
        onScrollToLower={() => { void loadMoreInbox() }}
        style={{ height: '100vh' }}
      >
        <View className="px-4 pt-4 pb-32">
          {/* 顶部标题 + 帮助 + 登录入口（D-275：帮助嵌在标题行右侧，不单独占行） */}
          <View className="mb-4">
            <View className="flex flex-row items-center gap-2">
              <Text className="block text-xl font-bold text-foreground">成长学童</Text>
              <View className="flex-1" />
              {/* P-063 P1：页内问号直达「录入题目」帮助，与「我的 → 帮助中心」同源 */}
              <HelpEntry topic="input" compact />
              <View
                className="flex flex-row items-center gap-2 rounded-full border border-border px-3 py-2"
                onClick={handleAuthTap}
              >
                {isLoggedIn() && homeAvatarSrc(auth?.avatarUrl) ? (
                  <Image src={homeAvatarSrc(auth?.avatarUrl)} className="rounded-full" style={{ width: '24px', height: '24px' }} mode="aspectFill" />
                ) : (
                  <CircleUser size={20} color={isLoggedIn() ? BRAND_TEXT : '#9A948A'} />
                )}
                <Text className="block text-xs text-foreground">
                  {isLoggedIn() ? (auth?.nickname || '我的') : '登录'}
                </Text>
              </View>
            </View>
            <Text className="block text-xs text-muted-foreground mt-1">拍照 / 相册录入，把题目整理成属于你的知识地图</Text>
          </View>

          {/* D-276（GK-SRS-25 P2 / §7.1）：L0 首用三步细条 —— 单行、bg-muted、可关、不拦路；
              隐私同意前 / 年级提示未处理时不渲染；题数 ≥5 自动退场（熟手少打扰，M6）。 */}
          {onboardBanner ? (
            <View className="flex flex-row items-center gap-2 rounded-xl bg-muted px-3 py-2 mb-3">
              <Text className="block text-xs text-foreground flex-1 leading-5">
                {`${onboardBanner.step}/3 · ${onboardBanner.hint}`}
              </Text>
              <View
                className="flex items-center justify-center rounded-lg border border-border px-3 h-8 flex-shrink-0"
                onClick={runOnboardAction}
              >
                <Text className="block text-xs" style={{ color: BRAND_TEXT }}>{onboardBanner.actionLabel}</Text>
              </View>
              <View
                className="flex items-center justify-center w-8 h-8 flex-shrink-0"
                onClick={dismissOnboard}
              >
                <Text className="block text-xs text-muted-foreground">✕</Text>
              </View>
            </View>
          ) : null}

          {/* 构建版本角标：真机一眼确认是否最新包（防「改了没生效」之争）。
              样式需在真机上醒目可辨——曾用 10px/50% 透明度被用户当作「不存在」。 */}
          <View
            className="flex flex-row items-center mb-2"
            onClick={() => Taro.showModal({ title: '当前包版本', content: `构建时间：${BUILD_META.time}\ngit：${BUILD_META.commit}\n域名：${(globalThis as any).PROJECT_DOMAIN || '(默认 127.0.0.1:3001)'}`, showCancel: false, confirmText: '知道了' })}
          >
            <View
              style={{
                backgroundColor: 'rgba(16, 185, 129,0.08)',
                borderRadius: 999,
                paddingLeft: 10,
                paddingRight: 10,
                paddingTop: 3,
                paddingBottom: 3,
                borderWidth: 1,
                borderColor: 'rgba(16, 185, 129, 0.25)',
              }}
            >
              <Text className="block text-xs" style={{ color: BRAND_TEXT }}>
                📦 包版本 {BUILD_META.label} · 点我查看后端域名
              </Text>
            </View>
          </View>

          {/* 识别主操作区（D-127 / 思傅 2026-11-21 15:3x：三个次操作键已删，只留主操作）。
              D-173（思傅 2026-11-28）：这是首页第一动作，原来品牌色块只有 ~52px 高，
              比下方统计卡（~82px）矮一截，视觉上像「一个小入口」而不是主操作。
              这里把品牌色块本身提到与统计卡等高（py-4 + 48px 图标 ≈ 80px），
              标题升到 16px、副标题错开一行——不新增入口，只让原来的主操作有自己的分量。 */}
          <Card className="rounded-2xl border-border p-4 mb-4">
            <View
              className="flex flex-row items-center gap-3 rounded-xl bg-brand px-3 py-4"
              onClick={goRecognize}
            >
              {/* 图标与箭头 shrink-0：D-145 的 flex 压缩会让它们在窄屏被挤成竖条 */}
              <View className="flex flex-row items-center justify-center w-12 h-12 rounded-full bg-background flex-shrink-0">
                <Camera size={22} color={INK} />
              </View>
              <View className="flex-1 min-w-0">
                <Text className="block text-base font-semibold text-brand-foreground">拍照 / 相册识别</Text>
                <Text className="block text-xs text-brand-foreground opacity-70 mt-1">拍下一道错题，自动整理到收件箱</Text>
              </View>
              <Text className="block text-brand-foreground opacity-70 text-2xl flex-shrink-0">›</Text>
            </View>
            {/* D-127（思傅 2026-11-21 拍板删）：「题答分传 / 导入 / 资料库」三个次操作键移除。
                · 「导入」与「资料库」都涉及"导入"，落点却不同（识别页→收件箱 vs 资料库→library_docs），
                  用户在点之前无法判断文件会去哪儿，属**入口歧义**；
                · 「资料库」本身已是底部 tab「资料」，首页再放一个是重复入口；
                · 「题答分传」进的正是识别页 `mode=split`，与页内同名 tab 重复，入口只保留在识别页。
                主操作「拍照 / 相册识别」保持一步直达（最高频动作不加步）。 */}
          </Card>

          {loading ? (
            <View className="space-y-3">
              <Skeleton className="h-20 w-full rounded-2xl" />
              <Skeleton className="h-24 w-full rounded-2xl" />
              <Skeleton className="h-40 w-full rounded-2xl" />
            </View>
          ) : (
            <>
              {/* 数据统计：overview 未到时显示「—」而不是 0——本来有 23 条题却写「0」
                  会让人以为数据丢了（思傅 2026-10-29 首页不显示的连带观感问题）。 */}
              <View className="flex flex-row gap-3 mb-6">
                <StatCard label="本周新增" value={overview ? overview.week_total : '—'} highlight />
                <StatCard label="收件箱" value={overview ? overview.total : '—'} />
                <StatCard
                  label="复习本"
                  value={overview ? overview.review_total : '—'}
                  hint={overview?.review_due ? `今日待复习 ${overview.review_due}` : undefined}
                  onTap={goReviewBook}
                />
              </View>

              {/* 学科分类（思傅 2026-10-21：就地筛选下方最近题目，不再跳复习本） */}
              <View className="mb-2 flex flex-row items-center justify-between">
                <Text className="block text-base font-semibold text-foreground">学科分类</Text>
                <Text className="block text-xs text-muted-foreground">点学科只看该科题目</Text>
              </View>
              <View className="flex flex-row flex-wrap gap-2 mb-6">
                {/* 「全部」：清除学科筛选（思傅 2026-10-21 新增） */}
                <SubjectBadge name="全部" active={!subjectFilter} onClick={() => filterSubject('')} />
                {overview?.subject_stats?.map((s) => (
                  <SubjectBadge
                    key={s.subject_id}
                    name={s.name}
                    color={s.color}
                    active={subjectFilter === s.subject_id}
                    trailing={<Text className="block text-xs opacity-70">{s.count}</Text>}
                    onClick={() => filterSubject(s.subject_id)}
                  />
                ))}
                {/* overview 是后台异步填的（5~8s），未到时别急着喊「暂无分类数据」 */}
                {overview && !overview.subject_stats?.length ? (
                  <Text className="block text-xs text-muted-foreground">暂无分类数据</Text>
                ) : null}
              </View>

              {/* 最近题目（统一收件箱） */}
              <View className="mb-2 flex flex-row items-center justify-between">
                <View className="flex flex-col">
                  <Text className="block text-base font-semibold text-foreground">最近题目</Text>
                  <Text className="block text-xs text-muted-foreground mt-1">共 {inboxTotal} 条 · 点学科标签可改分类，点「…」可再编辑</Text>
                </View>
                <SelectionBar
                  selection={sel}
                  enterLabel="批量选择"
                  countPrefix="已选"
                  onSelectAll={() => sel.selectAll(inbox.map((x) => x.id))}
                />
              </View>
              {/* 年级提示条（P-005）：
                  · 有年级 → 说明「优先显示哪个年级」；扩散了就写明扩到哪些年级
                  · 无年级 → 一次性轻提示，可关闭、**不拦截**（M11：引导可、门槛禁） */}
              {userGrade ? (
                <View className="flex flex-row items-center gap-2 mb-2">
                  <Text className="block text-xs" style={{ color: BRAND_TEXT }}>
                    {gradeFilter === null
                      ? '当前显示全部年级的题目'
                      : gradeScope?.spread
                        ? `本年级没有匹配，已扩展：${gradeScope.used.map((g) => gradeLabel(g)).join('、')}`
                        : `优先显示${gradeLabel(gradeFilter)}的题目`}
                  </Text>
                  <View
                    className="block text-xs text-muted-foreground"
                    onClick={() => {
                      const next = gradeFilter === null ? userGrade : null
                      setGradeFilter(next)
                      inboxPageRef.current = 1
                      void load(subjectFilter, { grade: next })
                    }}
                  >
                    {gradeFilter === null ? '按年级筛选' : '✕ 显示全部年级'}
                  </View>
                </View>
              ) : gradeNoticeOff ? null : (
                <View className="flex flex-row items-center gap-2 mb-2">
                  <Text className="block text-xs text-muted-foreground">
                    勾选年级后，优先找同年级的题目
                  </Text>
                  <View
                    className="block text-xs"
                    style={{ color: BRAND_TEXT }}
                    onClick={() => Taro.navigateTo({ url: '/pages/profile/index' })}
                  >
                    去选择
                  </View>
                  <View
                    className="block text-xs text-muted-foreground"
                    onClick={() => {
                      setGradeNoticeOff(true)
                      try {
                        Taro.setStorageSync(GRADE_NOTICE_KEY, 1)
                      } catch {
                        /* 存不了就只在本页生效，不影响检索 */
                      }
                    }}
                  >
                    ✕
                  </View>
                </View>
              )}

              {/* 学科筛选提示条（点「✕ 显示全部」或上面的「全部」清除） */}
              {subjectFilter ? (
                <View className="flex flex-row items-center gap-2 mb-2">
                  <Text className="block text-xs" style={{ color: BRAND_TEXT }}>
                    只看「{subjects.find((s) => s.id === subjectFilter)?.name
                      || overview?.subject_stats?.find((s) => s.subject_id === subjectFilter)?.name
                      || '该学科'}」
                  </Text>
                  <View className="block text-xs text-muted-foreground" onClick={() => filterSubject('')}>✕ 显示全部</View>
                </View>
              ) : null}

              {inbox.length ? (
                <>
                  <View className="space-y-3">
                    {inbox.map((item) => (
                      <View id={`tl-item-${item.id}`} key={item.id}>
                        <ReviewItemCard
                          item={item}
                          selecting={sel.selecting}
                          checked={sel.selected.has(item.id)}
                          // 只有「扩散到相邻年级」时才标年级：本年级的题不必每条都挂标签
                          gradeTag={
                            gradeScope?.spread && item.grade && item.grade !== gradeScope.requested
                              ? gradeLabel(item.grade)
                              : undefined
                          }
                          onOpen={handleOpen}
                          onTapImage={handleTapImage}
                          onLongPress={(it) => sel.longPress(it.id)}
                          onChangeSubject={openSubjectPicker}
                          onMore={openMore}
                          onAnswer={openAnswer}
                        />
                      </View>
                    ))}
                  </View>
                  {/* D-268：分页底部——上拉自动加载，也允许直接点这里（列表不满一屏时上拉手势触发不到） */}
                  <View
                    className="py-4 flex items-center justify-center"
                    onClick={() => { if (inbox.length < inboxTotal && !loadingMore) void loadMoreInbox() }}
                  >
                    <Text className="block text-xs text-muted-foreground">
                      {loadingMore
                        ? '加载中…'
                        : inbox.length < inboxTotal
                          ? `上拉或点这里加载更多（${inbox.length}/${inboxTotal}）`
                          : '已经到底啦'}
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
                    onAction={() => void load(subjectFilter, { grade: gradeFilter, pages: inboxPageRef.current })}
                  />
                </Card>
              ) : (
                <EmptyCard
                  title="收件箱还是空的"
                  hint="拍下第一张试卷，题目就会出现在这里"
                  actionLabel="去快速录入"
                  onAction={goRecognize}
                  helpLabel="不知道怎么开始？看 3 步上手"
                  helpTopic="start"
                />
              )}
            </>
          )}
        </View>
      </ScrollView>

      {sel.selecting && (
        <BottomActionBar>
          <View style={{ flex: 1 }}>
            <ActionBtn
              icon={<BookmarkPlus size={16} color={BRAND_FOREGROUND} />}
              label="加入复习本"
              primary
              disabled={sel.isEmpty || busy}
              onClick={handleAddToReview}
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

      {/* 改分类弹层 */}
      {pickerItem && (
        <View className="z-50" style={{ position: 'fixed', left: 0, top: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.4)' }} onClick={closePicker}>
          <View className="bg-background rounded-t-2xl p-4" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '70vh', paddingBottom: 16 + getSafeAreaInsets().bottom }} onClick={(e) => e.stopPropagation?.()}>
            <Text className="block text-sm font-semibold text-foreground mb-3">选择分类</Text>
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

      {/* 「更多操作」弹层（#3） */}
      {moreItem && (
        <View className="z-50" style={{ position: 'fixed', left: 0, top: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.4)' }} onClick={closeMore}>
          <View className="bg-background rounded-t-2xl p-4" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingBottom: 16 + getSafeAreaInsets().bottom }} onClick={(e) => e.stopPropagation?.()}>
            <Text className="block text-sm font-semibold text-foreground mb-3">
              {moreItem.kind === 'image' ? '编辑这张图片' : '更多操作'}
            </Text>

            {moreItem.kind === 'image' && (
              <View className="flex flex-row flex-wrap gap-3 mb-4">
                {IMAGE_ACTIONS.map(({ action, label, icon: Icon }) => (
                  <View
                    key={action}
                    className="flex flex-col items-center justify-center rounded-xl border border-border"
                    style={{ width: '22%', paddingTop: 10, paddingBottom: 10 }}
                    onClick={() => openEditor(moreItem, action)}
                  >
                    <Icon size={20} color={INK} />
                    <Text className="block text-xs text-foreground mt-1">{label}</Text>
                  </View>
                ))}
              </View>
            )}

            {/* 「编辑」：打开该条目的图片（可裁剪/旋转/灰度/高清/去手写）。
                思傅 2026-10-21：此前的编辑入口在重构中丢失，需保留。 */}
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
            {moreItem.in_review_book ? (
              <View className="flex flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 mb-2" onClick={handleMoreRemoveReview}>
                <BookmarkMinus size={18} color={INK} />
                <Text className="block text-sm text-foreground">移出复习本</Text>
              </View>
            ) : (
              <View className="flex flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 mb-2" onClick={handleMoreReview}>
                <BookmarkPlus size={18} color={INK} />
                <Text className="block text-sm text-foreground">加入复习本</Text>
              </View>
            )}
            <View className="flex flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 mb-2" onClick={handleMoreDelete}>
              <Trash2 size={18} color={DANGER} />
              <Text className="block text-sm text-foreground">删除</Text>
            </View>
            <View className="mt-2">
              <Button variant="outline" className="w-full h-11 rounded-xl" onClick={closeMore}>
                <Text className="block text-sm">取消</Text>
              </Button>
            </View>
          </View>
        </View>
      )}

      {/* 图片编辑器（复用；不显示「保存图片」按钮，点「保存并替换原图」才把结果替换原条目） */}
      <ImageEditor
        visible={!!editorItem}
        src={editorSrc}
        maxSide={PRINT_MAX_SIDE}
        autoAction={editorAction}
        enableSaveToInbox={false}
        confirmText="另存为新图片"
        onCancel={() => { setEditorItem(null); setEditorAction(null); setEditorSrc('') }}
        onConfirm={(p) => void handleEditorConfirm(p)}
        // P-073 / S1b：后端成品已入库 ⇒ 直接用 key 替换，调用页不再二次上传
        onConfirmUploaded={(r) => void handleEditorConfirm(r)}
      />

      {/* 填答案面板（列表条目旁「＋填答案」拉起） */}
      <AnswerSheet
        visible={!!answerItem}
        item={answerItem}
        onClose={closeAnswer}
        onSaved={handleAnswerSaved}
      />

      {savingEdit && (
        <View style={{ position: 'fixed', left: 0, top: 0, right: 0, bottom: 0, zIndex: 300 }} />
      )}
    </View>
  )
}

function StatCard({ label, value, highlight, hint, onTap }: { label: string; value: number | string; highlight?: boolean; hint?: string; onTap?: () => void }) {
  return (
    <Card className={`flex-1 rounded-2xl border-border p-4 ${highlight ? 'bg-brand' : ''}`} onClick={onTap}>
      {/* 字阶 D1/D5：数字 24px 拉开视觉重量，标签 12px 弱化——靠尺寸而非颜色建立层级 */}
      <Text className={`block text-2xl font-bold leading-tight ${highlight ? 'text-brand-foreground' : 'text-foreground'}`}>
        {value}
      </Text>
      <Text className={`block text-xs mt-1 ${highlight ? 'text-brand-foreground opacity-80' : 'text-muted-foreground'}`}>
        {label}
      </Text>
      {/* 复习本的「今日待复习」：分散练习唯一需要推动行动的数字，挂在总量下面而不是替换总量 */}
      {hint ? (
        <Text className="block text-xs mt-1" style={{ color: highlight ? BRAND_FOREGROUND : BRAND_TEXT }}>
          {hint}
        </Text>
      ) : null}
    </Card>
  )
}
