// ============================================================
// D-309（整改第 2 项）：列表页公共分页逻辑
// 首页「最近题目」与复习本共用：请求序号守卫 / 追加去重 / 空页收敛 /
// SWR 首屏缓存读写 / silent 骨架语义 / 多页并行刷新。
//
// 共享边界（见《模块化差距排查分析报告》§4.3 P0-2）：
//  - 机制进本 hook：seq、pages 并行取回与按 id 去重、追加去重与空页收敛 total、
//    loading / loadingMore / loadError 状态、并发在途计数、pageRef / itemsRef 同步；
//  - 策略留在调用页（通过 opts 注入）：scope（recent/review）、筛选参数、锚点与
//    since、缓存 key、概览/gradeScope/滚动归位等副作用。
// ============================================================
import { useCallback, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import Taro from '@tarojs/taro'
import type { Paged } from '@/services/api'
import { cacheGet, cacheSet } from '@/services/cache'

export interface InboxListReplaceOptions<T> {
  /** 取第 page 页（调用页注入 scope/筛选条件；锚点与 since 等策略由页面自行决定） */
  fetchPage: (page: number) => Promise<Paged<T>>
  /** 一次刷新要保住的页数（默认 1）；>1 时并行取回并按 id 去重合并（D-271 保住已翻页数） */
  pages?: number
  /** 静默刷新：开始时不出骨架屏，旧列表留屏（写操作后的刷新统一静默） */
  silent?: boolean
  /** 跳过缓存读取（回到页面 fresh 语义：始终以服务端为准） */
  fresh?: boolean
  /** 第一页的 SWR 缓存 key；null/缺省表示本次不读不写缓存；pages>1 不写缓存（键只存第一页） */
  cacheKey?: string | null
  /** 调用页已有可展示的其它缓存（如概览/学科）：先把骨架屏撤掉（首页原语义） */
  preloaded?: boolean
  /** 缓存命中（同步回填首帧）时通知调用页做附加状态回填（如 gradeScope、activeSinceRef） */
  onCacheHit?: (cached: Paged<T>) => void
  /** 最新请求成功写入列表后回调（页面写锚点、概览、学科等副作用） */
  onLoaded?: (res: Paged<T>, meta: { pages: number }) => void
  /** 最新请求结束（成功或失败）时回调（如详情返回的滚动归位） */
  onSettled?: () => void
  /** 失败且无缓存、但有旧列表可看时的 toast 文案（null/缺省不提示） */
  errorToast?: string | null
}

export interface InboxListLoadMoreOptions {
  /** 追加页失败的 toast 文案（null 不提示；缺省「加载更多失败，请重试」） */
  errorToast?: string | null
}

export interface InboxList<T> {
  items: T[]
  total: number
  page: number
  loading: boolean
  loadingMore: boolean
  loadError: boolean
  /** 页号 ref（供页面注入口令式刷新，如首页 useDidShow 传 pages 保住已翻页数） */
  pageRef: MutableRefObject<number>
  /** 最新已渲染列表 ref（删除前快照/去重判断要读最新值，不能依赖闭包） */
  itemsRef: MutableRefObject<T[]>
  setItems: (updater: T[] | ((prev: T[]) => T[])) => void
  setTotal: (updater: number | ((prev: number) => number)) => void
  setLoadError: (v: boolean) => void
  /** 第一页/多页刷新的唯一入口（含 seq 守卫、SWR、silent 骨架语义） */
  replace: (opts: InboxListReplaceOptions<T>) => Promise<void>
  /** 追加下一页（上拉触底 / 点底部加载更多）：按 id 去重 + 空页收敛 total + 并发闸门 */
  loadMore: (fetchPage: (page: number) => Promise<Paged<T>>, opts?: InboxListLoadMoreOptions) => Promise<void>
  /** 当前请求序号（页面给异步副作用做迟到守卫） */
  currentSeq: () => number
  /** 该序号是否仍是最新请求 */
  isLatest: (seq: number) => boolean
}

export function useInboxList<T extends { id: string }>(opts?: { initialLoading?: boolean }): InboxList<T> {
  const [items, setItemsState] = useState<T[]>([])
  const [total, setTotalState] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(opts?.initialLoading ?? true)
  const [loadingMore, setLoadingMore] = useState(false)
  /** P-039/P1：加载失败且无缓存可显示时的显式错误态（失败 ≠「暂无」） */
  const [loadError, setLoadError] = useState(false)

  // 最新已渲染列表/总数/页号：追加去重、空页收敛、并发判断都读 ref，避免闭包过期
  const itemsRef = useRef<T[]>([])
  const totalRef = useRef(0)
  const pageRef = useRef(1)
  /** D-268：「加载更多」在途标记（并发触底只发一次追加） */
  const loadingMoreRef = useRef(false)
  /** 请求序号（GK-23-18 / D-268）：只有最新一次 load 能写回列表/错误态/加载态 */
  const seqRef = useRef(0)
  /**
   * 在途 load 计数（思傅 2026-10-29）：骨架屏由「最后一个在途请求」解除。
   * 用布尔会在并发（useDidShow fresh 刷新 + 点学科筛选）时先返回的那个提前放行。
   */
  const pendingRef = useRef(0)

  const setItems = useCallback((updater: T[] | ((prev: T[]) => T[])) => {
    setItemsState((prev) => {
      const next = typeof updater === 'function' ? (updater as (p: T[]) => T[])(prev) : updater
      itemsRef.current = next
      return next
    })
  }, [])

  const setTotal = useCallback((updater: number | ((prev: number) => number)) => {
    setTotalState((prev) => {
      const next = typeof updater === 'function' ? (updater as (p: number) => number)(prev) : updater
      totalRef.current = next
      return next
    })
  }, [])

  const replace = async (o: InboxListReplaceOptions<T>) => {
    const seq = ++seqRef.current
    pendingRef.current += 1
    // 新请求接管本轮列表；上一轮在途的「加载更多」靠序号守卫丢弃，标志位在这里复位
    loadingMoreRef.current = false
    setLoadingMore(false)
    const pages = Math.max(1, Math.min(o.pages ?? 1, 50))
    // 新一轮加载开始：清掉上一轮的失败标记（P-039/P1 错误态）
    setLoadError(false)
    // SWR：只读第一页缓存（多页合并结果不读；fresh 跳过缓存）
    const cached = o.cacheKey && !o.fresh && pages === 1 ? cacheGet<Paged<T>>(o.cacheKey) : null
    const hadCache = !!cached
    if (cached) {
      itemsRef.current = cached.list
      totalRef.current = cached.total
      pageRef.current = cached.page ?? 1
      setItemsState(cached.list)
      setTotalState(cached.total)
      setPage(cached.page ?? 1)
      // 缓存已把内容铺上屏，骨架屏没有继续挡着的理由（哪怕这次是 silent 调用）
      setLoading(false)
      o.onCacheHit?.(cached)
    } else if (o.preloaded) {
      setLoading(false)
    } else if (!o.silent) {
      setLoading(true)
    }
    try {
      const pagesRes = pages === 1
        ? [await o.fetchPage(1)]
        : await Promise.all(Array.from({ length: pages }, (_, i) => o.fetchPage(i + 1)))
      // 期间又切了筛选/刷新 ⇒ 本次结果已过期，丢弃（缓存由新的那次负责回写）
      if (seq !== seqRef.current) return
      const seen = new Set<string>()
      const merged: T[] = []
      for (const r of pagesRes) {
        for (const it of r.list) {
          if (seen.has(it.id)) continue
          seen.add(it.id)
          merged.push(it)
        }
      }
      const lastPage = pagesRes[pagesRes.length - 1]
      const res: Paged<T> = { ...lastPage, list: merged, page: pages }
      itemsRef.current = merged
      totalRef.current = res.total
      pageRef.current = pages
      setItemsState(merged)
      setTotalState(res.total)
      setPage(pages)
      setLoadError(false)
      // 缓存只存第一页查询（与 SWR 首屏读取的 key 对齐）；多页合并结果不入缓存
      if (o.cacheKey && pages === 1) cacheSet(o.cacheKey, res)
      // 列表已经能看了，先把骨架屏撤掉（finally 的计数只做兜底）
      setLoading(false)
      o.onLoaded?.(res, { pages })
    } catch (e) {
      // 过期请求的失败不该打扰当前筛选结果（列表正在被更新的那次接管）
      if (seq !== seqRef.current) return
      console.error('加载列表失败', e)
      // P-039/P1：有缓存则静默保留旧列表（刷新失败不打扰，历史权衡不变）；
      // 完全无缓存且无列表数据时升级为显式错误态 + 重试，绝不落到「收件箱还是空的」。
      if (!hadCache) {
        if (itemsRef.current.length === 0) setLoadError(true)
        else if (o.errorToast) Taro.showToast({ title: o.errorToast, icon: 'none' })
      }
    } finally {
      // 解除骨架屏：只由最后一个在途请求做，且与 silent 无关（否则 silent 刷新会让 loading 永远 true）
      pendingRef.current = Math.max(0, pendingRef.current - 1)
      if (pendingRef.current === 0) setLoading(false)
      if (seq === seqRef.current) o.onSettled?.()
    }
  }

  const loadMore = async (
    fetchPage: (page: number) => Promise<Paged<T>>,
    o?: InboxListLoadMoreOptions,
  ) => {
    if (loadingMoreRef.current) return
    const prev = itemsRef.current
    if (prev.length >= totalRef.current) return
    loadingMoreRef.current = true
    setLoadingMore(true)
    const seq = seqRef.current
    const nextPage = pageRef.current + 1
    try {
      const res = await fetchPage(nextPage)
      if (seq !== seqRef.current) return
      const seen = new Set(prev.map((x) => x.id))
      const fresh = res.list.filter((x) => !seen.has(x.id))
      if (!fresh.length) {
        // D-271：空页/全部与已加载重复 ⇒ 已到末页（或翻页期间数据变动让旧 total 虚高）。
        // 收敛 total 到当前已加载条数，底部切「已经到底啦」；不再停在（n/n+1）反复请求越界页（416）。
        totalRef.current = prev.length
        setTotalState(prev.length)
        return
      }
      const next = [...prev, ...fresh]
      itemsRef.current = next
      totalRef.current = res.total
      pageRef.current = nextPage
      setItemsState(next)
      setTotalState(res.total)
      setPage(nextPage)
    } catch (e) {
      if (seq === seqRef.current) {
        console.error('加载更多失败', e)
        const toast = o?.errorToast === undefined ? '加载更多失败，请重试' : o.errorToast
        if (toast) Taro.showToast({ title: toast, icon: 'none' })
      }
    } finally {
      if (seq === seqRef.current) {
        loadingMoreRef.current = false
        setLoadingMore(false)
      }
    }
  }

  const currentSeq = () => seqRef.current
  const isLatest = (seq: number) => seq === seqRef.current

  return {
    items,
    total,
    page,
    loading,
    loadingMore,
    loadError,
    pageRef,
    itemsRef,
    setItems,
    setTotal,
    setLoadError,
    replace,
    loadMore,
    currentSeq,
    isLatest,
  }
}
