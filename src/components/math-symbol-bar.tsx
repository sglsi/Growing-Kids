import { View, Text, ScrollView } from '@tarojs/components'
import { useState } from 'react'
import { BRAND, BRAND_TEXT, BRAND_FOREGROUND } from '@/lib/theme'
// P-063 P3（D-171）：按本机使用频次置顶「我常用」页签，不改四页签原语义
import { readSymbolUsage, recordSymbolUse } from '@/lib/symbol-usage'
import { rankSymbolUsage, type SymbolUseRecord } from '@/utils/symbol-usage'

/**
 * 数学符号快捷输入栏（思傅 2026-10-22：答案/解题过程/题目栏对数学支持不友好，
 * 要能方便输入特殊符号）。
 *
 * 设计（2026-10-23 思傅要求重构）：
 *  - 四个可切换页签：常用符号 / 希腊字母 / 公式模板 / 常用序号，一次只看一组；
 *  - 点击即插入到输入框光标处（Taro Textarea 的 cursor 属性控制光标）；
 *  - 公式模板插入的是**可读形式**（编辑界面不能出现 \frac 这类源码，用户只
 *    编辑认识的符号）：分数 (|)/(|)、平均数 |(上划线)、绝对值 |(|)、幂 ^(|)、
 *     大括号 {|}，保存时由 readableToLatex 转成标准 LaTeX 入库；
 *  - 片段里的 U+0001（源码写 `\u0001`）是「插入后光标停留位」标记，
 *    如 `√\u0001` 插入成 `√` 且光标落在根号后面，直接接着填被开方式；
 *    🔴 D-240：旧版拿 `|` 当标记，与绝对值竖线冲突且只删第一个，已根治；
 *  - 模板 chips 显示中文类型名（分数/平均数/绝对值…），插入的是可读片段，
 *    两者分离（label ≠ insert）；
 *  - 默认收起只占一行按钮，点开后面板展开，避免常驻占地方。
 */

export interface Chip {
  /** chips 上显示的文字 */
  label: string
  /** 实际插入的文本（含 U+0001 光标停留位标记，见 use-symbol-insert.ts） */
  insert: string
}

export interface Group {
  label: string
  chips: Chip[]
  /** 多行网格（思傅 2026-10-23 符号/希腊/序号同款；D-240 起公式模板也用它，四页统一） */
  wrap?: boolean
}

/**
 * 符号数据表：页内快捷栏（本文件）用。D-225 已删除「键盘位面板」（`math-symbol-dock.tsx`），
 * 但数据表仍导出，供**记忆页**复用同一份（⛔ 不许另抄一份符号表）。
 *
 * ⚠️ 只有一份数据源：两处入口若各维护一份，用户会遇到「面板里有、快捷栏里没有」
 *    这种不一致，而且新加符号要改两处。
 *
 * 分类口径（思傅 2026-12-10「核对小学/初中/高中符号，按通用分类补充完善」）：
 *   常用符号页内按数学符号通用功能分类分块 —— Ⅰ关系 Ⅱ运算 Ⅲ分数度量
 *   Ⅳ集合 Ⅴ数集 Ⅵ逻辑 Ⅶ几何 Ⅷ箭头其它；四个固定页签原样不动（D-171/D-172）。
 *   ⚠️ 新增符号必须是 Unicode 字面量：readableToLatex 只转换分数/根号/向量/
 *      上下标等明确模式，其余原样保留，故新符号不会被误转；⛔ 不新增含 `/`
 *      的符号（会被当分数切分），也不新增 `→`/`←`/`√` 开头的符号（会被当
 *      向量/根号前缀吞掉参数）。
 */
export const SYMBOL_PAGES: Group[] = [
  {
    label: '常用符号',
    wrap: true,
    chips: [
      // ── Ⅰ 关系符号（小学起：比较大小/不等式；初高中：不等式与全等相似）──
      // 🔴 < > 是最基础的比较符，小学一年级就要用，旧表竟只有 ≤ ≥ ≠ —— 2026-12-10 补。
      { label: '<', insert: '<' }, { label: '>', insert: '>' },
      { label: '=', insert: '=' },
      { label: '≤', insert: '≤' }, { label: '≥', insert: '≥' }, { label: '≠', insert: '≠' },
      { label: '≈', insert: '≈' }, { label: '≡', insert: '≡' }, { label: '∝', insert: '∝' },
      { label: '≌', insert: '≌' }, { label: '∽', insert: '∽' }, { label: '∼', insert: '∼' },
      { label: '∣', insert: '∣' }, // 整除 a∣b（初中因数倍数 / 高中数论初步）
      // ── Ⅱ 运算符号（四则/幂/根，小学起；∓ 供高中求根公式）──
      // 减号 label 用 U+2212（视觉上的「−」），insert 用 ASCII `-`：连续文本里
      // 减号与括号/数字混排时 ASCII 更省事，readableToLatex 也按运算符处理。
      { label: '+', insert: '+' },
      { label: '−', insert: '-' },
      { label: '±', insert: '±' }, { label: '∓', insert: '∓' },
      { label: '×', insert: '×' }, { label: '÷', insert: '÷' }, { label: '·', insert: '·' },
      { label: '∶', insert: '∶' }, // 比号（小学六年级「比」）
      { label: '√', insert: '√' }, { label: '∛', insert: '∛' },
      { label: '²', insert: '²' }, { label: '³', insert: '³' }, { label: 'ⁿ', insert: 'ⁿ' },
      // ── Ⅲ 分数与度量（小学起；∏ 为高中连乘）──
      { label: '½', insert: '½' }, { label: '⅓', insert: '⅓' },
      { label: '⅔', insert: '⅔' }, { label: '¼', insert: '¼' }, { label: '¾', insert: '¾' },
      { label: '°', insert: '°' }, { label: '%', insert: '%' }, { label: '‰', insert: '‰' },
      { label: '∞', insert: '∞' }, { label: '∏', insert: '∏' },
      // ── Ⅳ 集合符号（高中必修一第一章；旧表只有 ∈∉∪∩∅）──
      { label: '∈', insert: '∈' }, { label: '∉', insert: '∉' },
      { label: '⊂', insert: '⊂' }, { label: '⊆', insert: '⊆' },
      { label: '⊃', insert: '⊃' }, { label: '⊇', insert: '⊇' },
      { label: '∪', insert: '∪' }, { label: '∩', insert: '∩' },
      { label: '∅', insert: '∅' }, { label: '∁', insert: '∁' }, // ∁ 补集
      { label: '∀', insert: '∀' }, { label: '∃', insert: '∃' }, // 全称/存在量词
      // ── Ⅴ 数集符号（高中常用数集，latex 渲染层 BLACKBOARD 亦支持）──
      { label: 'ℕ', insert: 'ℕ' }, { label: 'ℤ', insert: 'ℤ' }, { label: 'ℚ', insert: 'ℚ' },
      { label: 'ℝ', insert: 'ℝ' }, { label: 'ℂ', insert: 'ℂ' },
      // ── Ⅵ 逻辑与推导（初中几何证明 → 高中简易逻辑）──
      { label: '∵', insert: '∵' }, { label: '∴', insert: '∴' },
      { label: '⇒', insert: '⇒' }, { label: '⇐', insert: '⇐' }, { label: '⇔', insert: '⇔' },
      { label: '↔', insert: '↔' }, { label: '∧', insert: '∧' }, { label: '∨', insert: '∨' },
      { label: '¬', insert: '¬' },
      // ── Ⅶ 几何符号（小学图形认识 → 高中立体几何）──
      { label: '∠', insert: '∠' }, { label: '∟', insert: '∟' },
      { label: '⊥', insert: '⊥' }, { label: '∥', insert: '∥' },
      // ▱ABCD 平行四边形（中文教材用空心斜四边形，与 △/○/⊙ 同族）
      { label: '△', insert: '△' }, { label: '⊿', insert: '⊿' },
      { label: '▱', insert: '▱' }, { label: '□', insert: '□' },
      { label: '○', insert: '○' }, { label: '⊙', insert: '⊙' },
      { label: '⌒', insert: '⌒' }, { label: '∿', insert: '∿' },
      // ── Ⅷ 箭头与其它 ──
      { label: '←', insert: '←' }, { label: '→', insert: '→' },
      { label: '↑', insert: '↑' }, { label: '↓', insert: '↓' },
      { label: '★', insert: '★' }, { label: '′', insert: '′' }, { label: '″', insert: '″' },
    ],
  },
  {
    label: '希腊字母',
    wrap: true,
    chips: [
      // 小写 24 个全量
      ...['α', 'β', 'γ', 'δ', 'ε', 'ζ', 'η', 'θ', 'ι', 'κ', 'λ', 'μ',
        'ν', 'ξ', 'ο', 'π', 'ρ', 'σ', 'τ', 'υ', 'φ', 'χ', 'ψ', 'ω'].map((c) => ({ label: c, insert: c })),
      // 大写常用 10 个（与拉丁同形的 Α Β Ε Ζ Η Ι Ο Μ Ν Τ Υ 省略，避免混淆）
      ...['Γ', 'Δ', 'Θ', 'Λ', 'Ξ', 'Π', 'Σ', 'Φ', 'Ψ', 'Ω'].map((c) => ({ label: c, insert: c })),
    ],
  },
  {
    label: '公式模板',
    // D-240：与符号/希腊/序号页一样走多行网格（思傅 2026-12-10：17 个中文标签
    // 横滑只露一行，根本找不到「排列数/极限」这类后排模板）。
    wrap: true,
    chips: [
      // 🔴 D-240：光标停留位一律用 U+0001（见 use-symbol-insert.ts 的 CURSOR_MARK）。
      // 旧实现拿 `|` 当标记且只删第一个 ⇒ 分数/绝对值/平均数三个模板插出来都是错的。
      { label: '分数', insert: '(\u0001)/(\u0001)' },
      { label: '平均数', insert: '\u0001(上划线)' },
      // 绝对值是「|内容|」，光标在两条竖线中间——旧 `|(|)` 把左竖线当标记吃了。
      { label: '绝对值', insert: '|\u0001|' },
      // 幂/下标必须自带底数：`^(2)` 无底数时 readableToLatex 不转（第 947 行要求 out 非空），
      // 给了 `x^()` 再填指数才能转成 x^{2}。底数可直接改写。
      { label: '幂', insert: 'x^(\u0001)' },
      { label: '下标', insert: 'x_(\u0001)' },
      { label: '根号', insert: '√\u0001' },
      { label: '小括号', insert: '(\u0001)' },
      { label: '中括号', insert: '[\u0001]' },
      { label: '大括号', insert: '{\u0001}' },
      { label: '组合数', insert: 'C(\u0001, )' },
      // 2026-12-10 补：高中概率统计的排列数、数列连乘、极限与取整
      { label: '排列数', insert: 'A(\u0001, )' },
      { label: '连乘', insert: '∏\u0001' },
      { label: '极限', insert: 'lim_(\u0001)' },
      { label: '取整', insert: '⌊\u0001⌋' },
      { label: '求和', insert: '∑\u0001' },
      { label: '积分', insert: '∫\u0001' },
      { label: '向量', insert: '→\u0001' },
    ],
  },
  {
    label: '常用序号',
    wrap: true,
    chips: [
      ...['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'].map((c) => ({ label: c, insert: c })),
      ...['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ', 'Ⅷ', 'Ⅸ', 'Ⅹ'].map((c) => ({ label: c, insert: c })),
    ],
  },
]

interface Props {
  /** 插入一段文本（调用方负责写回 value 与光标） */
  onInsert: (snippet: string) => void
  /**
   * 可选：光标单字符微调（D-241 / 思傅「方案 2」）。不传则不显示 ← → 按钮。
   * 调用方必须走 `useCaretNudge()`（共享 caret 通道，用过即撤），
   * ⛔ 不许在这里直接算位置、写 `cursor` 或做平台判断。
   */
  onMoveCaret?: (direction: -1 | 1) => void
  /** 传入则显示「编辑 / 完成」开关（预览态点它进入编辑，编辑态点它保存回预览） */
  preview?: boolean
  onTogglePreview?: () => void
  /** D-350：根容器 id（供 `reveal` 的防顶出护栏测量符号栏底边，保证不被推出屏幕顶） */
  id?: string
  /** D-350：面板展开状态变化通知（页面据此在面板展开期给对应输入框开官方 `hold-keyboard`） */
  onOpenChange?: (open: boolean) => void
}

/**
 * 符号页签 + 网格的**唯一渲染实现**（D-351 抽成具名导出，供旧页内 MathSymbolBar 与
 * 底部停靠 SymbolDock 共用，⛔ 不许再抄第二份页签/网格/「我常用」逻辑）。
 *
 * 「我常用」去重（D-351）：`rankSymbolUsage` 已按 label 去重；此处 `key` 与 label 一一对应。
 */
export function SymbolGridContent({ onInsertChip, gridHeight = 108 }: {
  onInsertChip: (chip: Chip) => void
  gridHeight?: number | string
}) {
  /**
   * 页签用「标签」而不是下标定位（P-063 P3）。
   * 用下标的话，中途插了几个符号让「我常用」突然出现，当前页会整体往后错一位。
   */
  const [pageKey, setPageKey] = useState('常用符号')
  const [usage, setUsage] = useState<SymbolUseRecord[]>(() => readSymbolUsage())

  /** 插过 1 个不同符号就置顶「我常用」（D-172）；一个都没插过时页签与顺序完全同旧版 */
  const fav = rankSymbolUsage(usage)
  /**
   * D-240：历史频次记录里存的是当时的 insert 字符串。老用户本地可能留着旧光标标记，
   * 插入内容一律按 label 取当前符号表的最新值；label 本身已由 normalizeSymbolUsage 去重。
   */
  const latestInsert = new Map(SYMBOL_PAGES.flatMap((g) => g.chips).map((c) => [c.label, c.insert]))
  const pages: Group[] = fav.length
    ? [{
      label: '我常用', wrap: true,
      chips: fav.map((r) => ({ label: r.label, insert: latestInsert.get(r.label) ?? r.insert })),
    }, ...SYMBOL_PAGES]
    : SYMBOL_PAGES
  const active = pages.find((g) => g.label === pageKey) || pages[0]

  /** 插入 + 记一次频次（先插入：位置更新先发生，再刷新频次） */
  const handleInsert = (c: Chip) => {
    onInsertChip(c)
    setUsage(recordSymbolUse(c.label, c.insert))
  }

  const chip = 'flex-shrink-0 px-[10px] h-8 rounded-lg border border-border bg-white flex items-center justify-center'
  const tab = 'flex-shrink-0 px-[10px] h-7 rounded-lg flex items-center justify-center'

  return (
    <>
      <ScrollView scrollX className="w-full whitespace-nowrap">
        <View className="flex flex-row gap-[6px] mb-2">
          {pages.map((g) => {
            const on = g.label === active.label
            return (
              <View
                key={g.label}
                className={tab}
                style={{
                  backgroundColor: on ? BRAND : '#fff',
                  borderWidth: 1,
                  borderStyle: 'solid',
                  borderColor: on ? BRAND : '#e5e0d8',
                }}
                onClick={() => setPageKey(g.label)}
              >
                <Text className="block text-xs" style={{ color: on ? BRAND_FOREGROUND : '#8a7f72' }}>
                  {g.label}
                </Text>
              </View>
            )
          })}
        </View>
      </ScrollView>

      {active.wrap ? (
        <ScrollView scrollY style={{ height: gridHeight }} className="w-full">
          <View className="flex flex-row flex-wrap gap-[6px]">
            {active.chips.map((c) => (
              <View
                key={c.label}
                className="px-[10px] h-8 rounded-lg border border-border bg-white flex items-center justify-center"
                onClick={() => handleInsert(c)}
              >
                <Text className="block text-xs text-foreground">{c.label}</Text>
              </View>
            ))}
          </View>
        </ScrollView>
      ) : (
        <ScrollView scrollX className="w-full whitespace-nowrap">
          <View className="flex flex-row gap-[6px]">
            {active.chips.map((c) => (
              <View key={c.label} className={chip} onClick={() => handleInsert(c)}>
                <Text className="block text-xs text-foreground">{c.label}</Text>
              </View>
            ))}
          </View>
        </ScrollView>
      )}
    </>
  )
}

export default function MathSymbolBar({ onInsert, onMoveCaret, preview, onTogglePreview, id, onOpenChange }: Props) {
  const [open, setOpen] = useState(false)
  const nudge = 'w-8 h-8 rounded-lg border border-border bg-white flex items-center justify-center'

  return (
    <View id={id} className="mb-2">
      <View className="flex flex-row items-center justify-between">
        <Text className="flex-1 block text-xs text-muted-foreground">
          {onMoveCaret ? '符号插入 · ← → 微调光标' : '数学符号不会打？点开下面面板插入'}
        </Text>

        {/* D-241：通用光标微调键，两端都有（不是 iOS 特判）。
            iOS 点连续字母会按词边界吸附到 S 前/J 后，用户可用它逐格挪到目标位。
            ⛔ 这里只发方向，实际定位由调用方的 useCaretNudge() 走 caret.focusAt 完成。 */}
        {onMoveCaret ? (
          <View className="flex flex-row items-center gap-1 mr-[6px]">
            <View
              className={nudge}
              onClick={() => onMoveCaret(-1)}
              aria-label="光标左移一个字符"
            >
              <Text className="block text-sm text-foreground">←</Text>
            </View>
            <View
              className={nudge}
              onClick={() => onMoveCaret(1)}
              aria-label="光标右移一个字符"
            >
              <Text className="block text-sm text-foreground">→</Text>
            </View>
          </View>
        ) : null}

        {/* 编辑 / 完成：预览态点「编辑」改内容，编辑态点「完成」保存回渲染态（思傅 2026-10-23） */}
        {onTogglePreview ? (
          <View
            className="flex flex-row items-center px-[10px] h-8 rounded-lg mr-[6px]"
            style={{ backgroundColor: preview ? BRAND : 'rgba(16, 185, 129,0.08)' }}
            onClick={onTogglePreview}
          >
            <Text className="block text-xs" style={{ color: preview ? BRAND_FOREGROUND : BRAND_TEXT }}>
              {preview ? '编辑' : '完成'}
            </Text>
          </View>
        ) : null}

        <View
          className="flex flex-row items-center gap-1 px-[10px] h-8 rounded-lg"
          style={{ backgroundColor: open ? BRAND : 'rgba(16, 185, 129,0.08)' }}
          onClick={() => {
            const next = !open
            setOpen(next)
            onOpenChange?.(next)
          }}
        >
          <Text className="block text-xs" style={{ color: open ? BRAND_FOREGROUND : BRAND_TEXT }}>
            {open ? '收起符号面板' : 'Ω 数学符号'}
          </Text>
        </View>
      </View>

      {open && (
        <View className="mt-2 rounded-xl border border-border bg-muted p-2">
          <SymbolGridContent onInsertChip={(c) => onInsert(c.insert)} gridHeight={108} />
        </View>
      )}
    </View>
  )
}
