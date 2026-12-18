import { View, Text, ScrollView } from '@tarojs/components'
import Taro, { useDidShow } from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import SegmentedTabs from '@/components/segmented-tabs'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import ReviewItemCard from '@/components/review-item-card'
import { EmptyCard } from '@/components/filter-header'
import { HelpEntry } from '@/components/help-entry'
import { markOnboardingDone } from '@/lib/onboarding-store'
import SubjectBadge from '@/components/subject-badge'
import RangePicker, { getSinceFromRange, RANGE_VALUES, RANGE_OPTIONS, type RangeValue } from '@/components/range-picker'
import {
  fetchTimeline, fetchTimelineDetail, fetchSubjects, exportDocument, combineToPdf,
  type Subject, type TimelineItem, type Paged,
} from '@/services/api'
import { cacheGet, cacheSet, cacheDel, cacheListKey } from '@/services/cache'
import { openStorageFile } from '@/services/net'
import { useFontScaleClass } from '@/services/font-scale'
import { buildDocumentTitle } from '@/utils/document-title'
// D-275：固定导出操作条（3 行，约 156px）必须留足内容区底部空白并避开 iOS 安全区
import { bottomBarPadding, getSafeAreaInsets } from '@/lib/safe-area'
// P-063 P3（D-171）：组卷的三个条件都是「一贯怎么看」，按下次进页恢复
import { FILTER_KEYS, recallFilter, recallFlag, rememberFilter } from '@/lib/filter-memory'

/**
 * 汇总生成（本页现在只做一件事）
 *
 * 沿革：
 *   · 2026-11-02 从「文档」tab 搬进复习本（按时间段成卷 + 导出资料归档）；
 *   · **2026-11-04「导出资料」搬到复习本顶部，与本页的「科目」并列成两个可切换视图**
 *     ⇒ 本页只剩「汇总生成」一件事，所以去掉原来的两个 tab。
 *
 * 与复习本「批量选择 → 合成PDF/WORD」的分工（这是最容易被问混的一点）：
 *   · 本页 = **按条件自动收题**：给定时间段 + 学科，把符合条件的题一次成卷，
 *     不需要手指点；适合「把这一周的题打一份练习卷」。
 *   · 批量选择 = **手动挑题**：在列表里勾哪几道就出哪几道，可跨学科任意组合；
 *     适合「就是这 5 道错题，单独打印」。
 *   两者产物都会归档进「导出资料」，区别只在「谁来挑题」。
 */

function getDateRange(r: RangeValue, latestTimestamp?: string | null): { start: string; end: string } {
  const end = new Date().toISOString()
  const since = getSinceFromRange(r, latestTimestamp)
  if (!since) return { start: '', end: r === 'all' ? '' : end }
  return { start: since, end }
}

const RANGE_LABEL: Record<RangeValue, string> = RANGE_OPTIONS.reduce(
  (acc, o) => { acc[o.value] = o.label; return acc },
  {} as Record<RangeValue, string>,
)

export default function SummaryPage() {
  const fontClass = useFontScaleClass()
  // —— 生成相关 ——
  /**
   * P-063 P3（D-171）：时间段 / 学科 / 是否含已掌握按上次恢复。
   * 只恢复这三个「容器类」条件——它们是「我一贯怎么看题」；不带关键词（本页也没有）。
   * 学科 id 属于服务端数据，`fetchSubjects` 拿到列表后还会校验一次（见下）。
   */
  const [range, setRange] = useState<RangeValue>(
    () => recallFilter<RangeValue>(FILTER_KEYS.summaryRange, 'week', RANGE_VALUES),
  )
  const [latestTimestamp, setLatestTimestamp] = useState<string | undefined>(undefined)
  const [subjects, setSubjects] = useState<Subject[]>([])
  const [activeSubject, setActiveSubject] = useState(
    () => recallFilter<string>(FILTER_KEYS.summarySubject, ''),
  )
  const [questions, setQuestions] = useState<TimelineItem[]>([])
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  /** P-039 R1：导出用途/格式改成两段选择 + 1 个主 CTA（原来 4 个并列按钮抢层级） */
  const [exportPurpose, setExportPurpose] = useState<'practice' | 'answer'>('practice')
  const [exportFormat, setExportFormat] = useState<'pdf' | 'docx'>('pdf')
  /**
   * D-112：开关回到本义——筛「家长手标的已掌握」。
   * 范围恒为复习本内（in_review_book=true），毕业/暂停移出的题不在范围内；
   * 参数名 include_mastered 保留仅为兼容 /api/document/export 的外部契约。
   */
  const [includeMastered, setIncludeMastered] = useState(() => recallFlag(FILTER_KEYS.summaryMastered, false))

  /** P-063 P3：改条件即写记忆（三者都只影响「怎么收题」，不影响任何题目内容） */
  const pickRange = (v: RangeValue) => { setRange(v); rememberFilter(FILTER_KEYS.summaryRange, v) }
  const pickSubject = (id: string) => { setActiveSubject(id); rememberFilter(FILTER_KEYS.summarySubject, id) }
  const pickIncludeMastered = (v: boolean) => { setIncludeMastered(v); rememberFilter(FILTER_KEYS.summaryMastered, v) }
  /**
   * P-036 D1：手动选中模式。null=条件收题（本页原逻辑）；
   * string[]=从复习本带来的勾选题目 ids，只对这些题预览与导出。
   * D-271：初始值同步读取 pendingIds——避免首帧先按条件跑一次 preview，
   * 与随后进入的手动预览并发、迟到的空结果把勾选结果覆盖成空（导出报「没有可打印项」）。
   */
  const [manualIds, setManualIds] = useState<string[] | null>(() => {
    const pending = cacheGet<string[]>('summary:pendingIds')
    return pending && pending.length ? pending : null
  })
  /** D-271：预览请求序号——筛选连点/首帧与手动切换并发时，只允许最新一发写回 questions/loading */
  const previewSeqRef = useRef(0)
  // D-271：初始 state 已接住 pendingIds，挂载后立即删掉缓存（防直接打开汇总页时误用旧勾选）
  useEffect(() => { cacheDel('summary:pendingIds') }, [])

  /**
   * 按当前筛选条件拉取题目。
   *
   * ⚠️ 2026-11-04 修「打开汇总生成，一道题都没有」：
   * 原实现只在用户手动点「生成汇总预览」后才拉数据，且未预览时列表区**连空态都不渲染**
   * ⇒ 进页面看到的是「时间段 + 学科 + 开关 + 一个按钮 + 大片空白」，很容易被当成坏了。
   * 现在改为**进页面自动生成一次**、改筛选条件也自动重生成，页面永远有内容或明确的空态。
   */
  const preview = async () => {
    const seq = ++previewSeqRef.current
    setLoading(true)
    try {
      if (manualIds) {
        // P-036 D1 手动选中：只保留从复习本带来的 ids，保持用户勾选语义，
        // 不套时间/学科/出本筛选，也不先发「最近 100 条」列表请求（D-271）：
        // 一次列表请求失败或迟到，就会把整段预览 catch 成空/覆盖勾选结果
        // ⇒ 导出按钮报「勾选的内容没有可打印项」。
        // D-142：勾选里既有题目也有「以图片形式保存」的整页图（kind=image），
        // 不能再按 kind 砍掉图片；缺项逐条补详情，保证「勾了几条就预览几条」。
        const listKey = cacheListKey('tl', { scope: 'recent', subjectId: activeSubject || '', pageSize: 100 })
        const cached = cacheGet<Paged<TimelineItem>>(listKey)
        const byId = new Map((cached?.list || []).map((it) => [it.id, it]))
        const missing = manualIds.filter((id) => !byId.has(id))
        if (missing.length) {
          // 限并发 6 + 失败重试 1 次：41 条一次并发在真机弱网会挤占连接排队超时；
          // 逐条 catch 不让一条失败拖垮整批（结果按原勾选顺序回填）。
          const details: Array<TimelineItem | null> = new Array(missing.length).fill(null)
          let cursor = 0
          const worker = async () => {
            while (cursor < missing.length) {
              const idx = cursor++
              const id = missing[idx]!
              for (let attempt = 0; attempt < 2; attempt++) {
                try {
                  details[idx] = await fetchTimelineDetail(id)
                  break
                } catch (e) {
                  console.warn('[summary] 勾选项详情加载失败', id, e)
                }
              }
            }
          }
          await Promise.all(Array.from({ length: Math.min(6, missing.length) }, () => worker()))
          for (const d of details) if (d) byId.set(d.id, d)
        }
        const list = manualIds.map((id) => byId.get(id)).filter((it): it is TimelineItem => !!it)
        if (seq !== previewSeqRef.current) return
        if (list.length < manualIds.length) {
          Taro.showToast({ title: `有 ${manualIds.length - list.length} 条暂未加载，请稍后重试`, icon: 'none' })
        }
        setQuestions(list)
        return
      }
      // 数据源为 timeline（kind=question），已掌握过滤与学科筛选在后端，时间窗在前端
      const { start, end } = getDateRange(range, latestTimestamp)
      // SWR：重复预览同一筛选时先读缓存（写操作已失效 tl 域，拿到即最新）
      const listKey = cacheListKey('tl', { scope: 'recent', subjectId: activeSubject || '', pageSize: 100 })
      let res = cacheGet<Paged<TimelineItem>>(listKey)
      if (!res) {
        res = await fetchTimeline({
          scope: 'recent',
          subjectId: activeSubject || undefined,
          pageSize: 100,
        })
        if (seq !== previewSeqRef.current) return
        cacheSet(listKey, res)
      }
      let list = res.list
      // 条件收题仍是题目语义（整页图片不按知识点成卷）
      list = list.filter((it) => it.kind === 'question')
      // 自动模式：首次预览时把最新一条记录为锚点
      if (!latestTimestamp && range === 'auto' && list[0]) {
        setLatestTimestamp(list[0].created_at)
      }
      // 🔴 D-112：范围恒为复习本内——毕业/暂停移出的题不进汇总，
      //    除非用户又重新移入复习本（重新移入后 in_review_book=true 自然进范围）。
      // 开关筛「家长手标的已掌握」(mastered)：关=排除，开=纳入。
      // 参数名 include_mastered 保留兼容，语义回到 D-095 之前的本义。
      list = list.filter((it) => it.in_review_book)
      if (!includeMastered) list = list.filter((it) => !it.mastered)
      if (start) list = list.filter((it) => it.created_at >= start)
      if (end) list = list.filter((it) => it.created_at <= end)
      if (seq !== previewSeqRef.current) return
      setQuestions(list)
    } catch (e) {
      if (seq !== previewSeqRef.current) return
      console.error('[summary] 预览失败', e)
      Taro.showToast({ title: '汇总预览失败，请重试', icon: 'none' })
    } finally {
      if (seq === previewSeqRef.current) setLoading(false)
    }
  }

  useDidShow(() => {
    // P-036 D1：接住复习本「选中后去汇总」带来的勾选题目 ids（一次性消费）。
    const pending = cacheGet<string[]>('summary:pendingIds')
    if (pending && pending.length) {
      // D-271：初始 state 已同步读过同一批 ids；内容相同就别再 set 一遍（否则会重复触发预览）
      if (!manualIds || manualIds.join(',') !== pending.join(',')) setManualIds(pending)
      cacheDel('summary:pendingIds')
    }
    const cachedSubs = cacheGet<Subject[]>('subj:list')
    if (cachedSubs && subjects.length === 0) setSubjects(cachedSubs)
    fetchSubjects()
      .then((s) => {
        setSubjects(s)
        if (s.length) cacheSet('subj:list', s)
        // P-063 P3：上次筛的学科若已不存在，回落「全部」并改掉记忆（否则永远 0 题）
        if (activeSubject && s.length > 0 && !s.some((x) => x.id === activeSubject)) {
          pickSubject('')
        }
      })
      // ⚠️ best-effort 的 catch 必须打全错（工程规范第 7 章第 2 条）
      .catch((e) => console.error('[summary] 学科列表加载失败', e))

  })

  /**
   * 筛选条件一变就重新生成——保证「看到的列表」永远等于「当前筛选」。
   * 不做这一步的话，把时间段从「近一周」改成「全部」后列表还是旧的，
   * 用户会以为筛选没生效（这正是老版本被误判成「没有一道题」的第二个原因）。
   */
  useEffect(() => {
    void preview()
    // preview 每次渲染都是新函数，放进依赖会无限循环；它读的 range/subject/includeMastered 已在下面列出
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, activeSubject, includeMastered, manualIds])

  /**
   * 导出 Word/PDF（2026-10-28 起两种用途分开，默认练习卷）。
   *
   * 背景：此前不传 `include_answers` 而后端默认含答案 ⇒ 家长想打一份空白练习卷，
   * 拿到的却是答案纸（而复习本合成 PDF 的默认恰好相反，同一产品两套默认）。
   * 现在按钮把用途写明：**打印练习卷 = 不含答案**，另一颗按钮才是答疑解惑。
   */
  const handleExport = async (format: 'pdf' | 'docx', withAnswers: boolean) => {
    // D-271：预览还在补详情时 questions 暂为空——不能当成「勾选的内容没有可打印项」
    if (loading) {
      Taro.showToast({ title: '题目还在加载，请稍候', icon: 'none' })
      return
    }
    if (!questions.length) {
      Taro.showToast({ title: manualIds ? '勾选的内容没有可打印项' : '当前条件没有题目，先放宽筛选', icon: 'none' })
      return
    }
    if (exporting) return
    setExporting(true)
    // 思傅 2026-11-27：归档标题改为「科目 · N题 · 日期」。
    // 旧口径「练习卷 / 答疑解惑 · 日期」只说用途、不说哪科多少题，家长在「我的文档」难找。
    // 手动勾选与条件收题共用同一口径（两者都经这里生成 title 再透传后端归档）。
    const title = buildDocumentTitle(questions, subjects, activeSubject)
    try {
      const { start, end } = getDateRange(range, latestTimestamp)
      let url = ''
      let fileKey = ''
      if (manualIds) {
        // D-142：手动选中走 PDF/Word 合成——它同时支持 kind=question 与 kind=image，
        // 而 /api/document/export 的选题 SQL 写死 kind='question'，整页图片会被静默丢掉。
        // 两者都归档进「我的文档」，标题口径保持一致。
        const res = await combineToPdf(manualIds, format, withAnswers, title)
        url = res.url
        fileKey = (res as { file_key?: string }).file_key || res.key
      } else {
        const res = await exportDocument({
          subject_id: activeSubject || undefined,
          start_date: start,
          end_date: end,
          include_mastered: includeMastered,
          include_answers: withAnswers,
          format,
          title,
        })
        // 空态由后端返回 empty=true（PDF 分支无题），不打开文件
        if ((res as { empty?: boolean }).empty) {
          Taro.showToast({ title: '当前条件没有题目', icon: 'none' })
          return
        }
        url = res.url
        fileKey = res.file_key
      }
      // D-276：导出成功 = 首用三步的第 3 步完成（只记本机）
      markOnboardingDone('export')
      openStorageFile(url, format === 'pdf', fileKey)
      Taro.showToast({
        title: `${withAnswers ? '答疑解惑' : '练习卷'}（${format === 'pdf' ? 'PDF' : 'Word'}）已生成 · 在复习本「我的文档」可再次打开`,
        icon: 'none',
      })
    } catch (e) {
      console.error('[summary] 导出失败', e)
      Taro.showToast({ title: '导出失败，请检查勾选内容', icon: 'none' })
    } finally {
      setExporting(false)
    }
  }

  const subjectName = subjects.find((s) => s.id === activeSubject)?.name || ''
  /** 空态提示要具体到「当前筛选是什么」，否则家长不知道该改哪一项 */
  // D-112：口径回到「家长手标已掌握」，范围恒为复习本内
  const emptyHint = manualIds
    ? '这批勾选题已读不到（可能被删除或移出），请回复习本重新勾选后再生成；整页图片和题目都可以选。'
    : `当前筛选：${RANGE_LABEL[range]}${subjectName ? ` · ${subjectName}` : ' · 全部学科'} · 仅复习本内${includeMastered ? '' : ' · 不含手标已掌握'}。把时间段放宽到「全部」，或打开「包含已掌握题目」再试；毕业移出复习本的题需重新加入才会汇总。`

  return (
    <View className={`bg-background ${fontClass}`} style={{ position: 'relative', height: '100vh' }}>
      <ScrollView scrollY style={{ height: '100vh' }}>
        <View className="px-4 pt-4" style={{ paddingBottom: 180 + getSafeAreaInsets().bottom }}>
          {/* P-063 P1：页内问号直达「组卷与打印」帮助（用途/格式/去哪找）；
              D-275：与页首提示同排靠右，不单独占一行 */}
          <View className="flex flex-row items-center justify-between mb-3">
            <Text className="block text-xs text-muted-foreground">选好范围后，在底部选用途和格式导出</Text>
            <HelpEntry topic="export" compact />
          </View>
          {/* P-036 D1：手动选中模式（从复习本带 ids 过来） */}
          {manualIds && (
            <View className="bg-muted rounded-xl px-4 py-3 mb-5">
              <Text className="block text-sm font-semibold text-foreground">手动选中：已带入复习本勾选的 {manualIds.length} 条</Text>
              <Text className="block text-xs text-muted-foreground mt-1">题目和「以图片形式保存」的整页图都会合成，不受时间段/学科筛选影响。</Text>
              <Button variant="outline" className="mt-2 h-9 rounded-lg" onClick={() => setManualIds(null)}>
                <Text className="block text-xs">切回条件收题</Text>
              </Button>
            </View>
          )}

          {!manualIds && (
            <>
              <Text className="block text-base font-semibold text-foreground mb-2">汇总时间段</Text>
              <View className="mb-4">
                <RangePicker value={range} onChange={pickRange} />
              </View>

              <View className="mb-2">
                <Text className="block text-base font-semibold text-foreground">选择学科（不选为全部学科）</Text>
              </View>
              <View className="flex flex-row flex-wrap gap-2 mb-5">
                <SubjectBadge name="全部" active={activeSubject === ''} onClick={() => pickSubject('')} />
                {subjects.map((s) => (
                  <SubjectBadge
                    key={s.id}
                    name={s.name}
                    color={s.color}
                    active={activeSubject === s.id}
                    onClick={() => pickSubject(s.id)}
                  />
                ))}
              </View>

              <View className="flex flex-row items-center justify-between bg-muted rounded-xl px-4 py-3 mb-5">
                <View className="flex-1">
                  <Text className="block text-sm font-medium text-foreground">包含已掌握题目</Text>
                  <Text className="block text-xs text-muted-foreground">只汇总仍在复习本的题目；默认不含你手标「已掌握」的，开启后一并纳入。毕业移出复习本的题需重新加入才会汇总。</Text>
                </View>
                <Switch checked={includeMastered} onCheckedChange={pickIncludeMastered} />
              </View>

              <Button variant="outline" className="w-full h-11 rounded-xl mb-5" disabled={loading} onClick={() => void preview()}>
                <Text className="block text-sm">{loading ? '生成中…' : '重新生成预览'}</Text>
              </Button>
            </>
          )}

          <View className="bg-muted rounded-xl px-4 py-3 mb-5">
            <Text className="block text-sm font-medium text-foreground">两种导出用途 × 两种格式</Text>
            <Text className="block text-xs text-muted-foreground mt-1">
              「打印练习卷」＝不含答案，打给孩子做；「答疑解惑」＝含答案/解析/错因，用于对答案。每种可选 PDF 或 Word。
              成品自动存到复习本「我的文档」，名字是「科目 · N题 · 日期」。
            </Text>
          </View>

          {loading ? (
            <View className="space-y-3">
              <Skeleton className="h-28 w-full rounded-2xl" />
            </View>
          ) : (
            questions.length ? (
              <>
                <Text className="block text-xs text-muted-foreground mb-3">共 {questions.length} 条，按录入时间排列{manualIds ? '（题目＋整页图片）' : ''}</Text>
                <View className="space-y-3 mb-5">
                  {questions.map((q) => <ReviewItemCard key={q.id} item={q} showSubject />)}
                </View>
              </>
            ) : (
              <EmptyCard
                title="这个条件下没有题目"
                hint={emptyHint}
                actionLabel="去录入题目"
                onAction={() => Taro.navigateTo({ url: '/pages/recognize/index' })}
                helpLabel="怎么选出能打印的题"
                helpTopic="export"
              />
            )
          )}
        </View>

        {/**
          * P-039 R1：4 个并列导出按钮 → 2 段选择 + 1 个主 CTA。
          * 每屏只有一个 bg-brand 主按钮（导出），用途/格式用自研 SegmentedTabs（真机已验证，
          * 不用 Taro 端未验证的 radix toggle-group，避免二级弹层被吞的历史问题）。
          * handleExport 契约不变（format, withAnswers），M75/M81 断言的「四按钮」文案由两段选择承载。
          */}
        <View style={{
          position: 'fixed', bottom: 0, left: 0, right: 0,
          display: 'flex', flexDirection: 'column', gap: '8px',
          paddingTop: '12px', paddingLeft: '16px', paddingRight: '16px',
          // D-275 / D-144：贴底操作条避开 iPhone 安全区（安卓为 12px）
          paddingBottom: `${bottomBarPadding()}px`,
          backgroundColor: '#fff', borderTop: '1px solid #ece8e0', zIndex: 100,
        }}
        >
          <View className="flex flex-row items-center gap-2">
            <Text className="block text-xs text-muted-foreground shrink-0">用途</Text>
            <SegmentedTabs
              className="flex-1"
              value={exportPurpose}
              onValueChange={(v) => setExportPurpose(v as 'practice' | 'answer')}
              options={[{ value: 'practice', label: '练习卷' }, { value: 'answer', label: '答疑解惑' }]}
            />
          </View>
          <View className="flex flex-row items-center gap-2">
            <Text className="block text-xs text-muted-foreground shrink-0">格式</Text>
            <SegmentedTabs
              className="flex-1"
              value={exportFormat}
              onValueChange={(v) => setExportFormat(v as 'pdf' | 'docx')}
              options={[{ value: 'pdf', label: 'PDF' }, { value: 'docx', label: 'Word' }]}
            />
          </View>
          <Button className="h-11 rounded-xl" disabled={exporting || loading} onClick={() => handleExport(exportFormat, exportPurpose === 'answer')}>
            <Text className="block text-sm">{exporting ? '导出中…' : loading ? '题目加载中…' : `导出${exportPurpose === 'answer' ? '答疑解惑' : '练习卷'}（${exportFormat === 'pdf' ? 'PDF' : 'Word'}）`}</Text>
          </Button>
        </View>
      </ScrollView>
    </View>
  )
}
