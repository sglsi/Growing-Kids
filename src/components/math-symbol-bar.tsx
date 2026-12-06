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
 *  - 片段里的 `|` 是「插入后光标停留位」标记，如 `√|` 插入成 `√` 且光标
 *    落在根号后面，直接接着填被开方式；
 *  - 模板 chips 显示中文类型名（分数/平均数/绝对值…），插入的是可读片段，
 *    两者分离（label ≠ insert）；
 *  - 默认收起只占一行按钮，点开后面板展开，避免常驻占地方。
 */

export interface Chip {
  /** chips 上显示的文字 */
  label: string
  /** 实际插入的文本（含 `|` 光标停留位标记） */
  insert: string
}

export interface Group {
  label: string
  chips: Chip[]
  /** 符号/希腊字母/序号页用多行网格（思傅 2026-10-23：与常用序号同款排列），模板页横滑 */
  wrap?: boolean
}

/**
 * 符号数据表：页内快捷栏（本文件）用。D-225 已删除「键盘位面板」（`math-symbol-dock.tsx`），
 * 但数据表仍导出，供**记忆页**复用同一份（⛔ 不许另抄一份符号表）。
 *
 * ⚠️ 只有一份数据源：两处入口若各维护一份，用户会遇到「面板里有、快捷栏里没有」
 *    这种不一致，而且新加符号要改两处。
 */
export const SYMBOL_PAGES: Group[] = [
  {
    label: '常用符号',
    wrap: true,
    chips: [
      // 四则运算四件套（思傅 2026-10-29 补：加号/减号/等号/平行四边形）——
      // 原来一屏都是「高级符号」，最基本的 + − = 反而要切键盘，孩子录算式很别扭。
      // 减号 label 用 U+2212（视觉上的「−」），insert 用 ASCII `-`：连续文本里
      // 减号与括号/数字混排时 ASCII 更省事，readableToLatex 也按运算符处理。
      { label: '+', insert: '+' },
      { label: '−', insert: '-' },
      { label: '=', insert: '=' },
      // 平行四边形（▱ABCD 的读法；中文教材用空心斜四边形，与 △/○/⊙ 同族）
      { label: '▱', insert: '▱' },
      { label: '√', insert: '√' }, { label: '∛', insert: '∛' },
      { label: '²', insert: '²' }, { label: '³', insert: '³' }, { label: 'ⁿ', insert: 'ⁿ' },
      { label: '½', insert: '½' }, { label: '⅓', insert: '⅓' }, { label: '¼', insert: '¼' },
      { label: '±', insert: '±' }, { label: '×', insert: '×' }, { label: '÷', insert: '÷' }, { label: '·', insert: '·' },
      { label: '≤', insert: '≤' }, { label: '≥', insert: '≥' }, { label: '≠', insert: '≠' },
      { label: '≈', insert: '≈' }, { label: '≡', insert: '≡' }, { label: '∞', insert: '∞' },
      { label: '°', insert: '°' }, { label: '%', insert: '%' }, { label: '‰', insert: '‰' },
      // 几何（思傅 2026-10-23 补：全等/相似等）
      { label: '≌', insert: '≌' }, { label: '∽', insert: '∽' }, { label: '∼', insert: '∼' },
      { label: '∠', insert: '∠' }, { label: '∟', insert: '∟' }, { label: '⊥', insert: '⊥' },
      { label: '∥', insert: '∥' }, { label: '△', insert: '△' }, { label: '⊿', insert: '⊿' },
      { label: '○', insert: '○' }, { label: '⊙', insert: '⊙' }, { label: '⌒', insert: '⌒' },
      { label: '∿', insert: '∿' }, { label: '∝', insert: '∝' },
      { label: '∴', insert: '∴' }, { label: '∵', insert: '∵' },
      { label: '∈', insert: '∈' }, { label: '∉', insert: '∉' },
      { label: '∪', insert: '∪' }, { label: '∩', insert: '∩' }, { label: '∅', insert: '∅' },
      { label: '←', insert: '←' }, { label: '→', insert: '→' },
      { label: '↑', insert: '↑' }, { label: '↓', insert: '↓' },
      { label: '⇒', insert: '⇒' }, { label: '⇔', insert: '⇔' },
      { label: '★', insert: '★' }, { label: '″', insert: '″' }, { label: '′', insert: '′' },
    ],
  },
  {
    label: '希腊字母',
    wrap: true,
    chips: [
      // 小写 24 个全量
      ...['α', 'β', 'γ', 'δ', 'ε', 'ζ', 'η', 'θ', 'ι', 'κ', 'λ', 'μ',
        'ν', 'ξ', 'ο', 'π', 'ρ', 'σ', 'τ', 'υ', 'φ', 'χ', 'ψ', 'ω'].map((c) => ({ label: c, insert: c })),
      // 大写常用 9 个（与拉丁同形的 Α Β Ε Ζ Η Ι Ο Μ Ν Τ Υ 省略，避免混淆）
      ...['Γ', 'Δ', 'Θ', 'Λ', 'Ξ', 'Π', 'Σ', 'Φ', 'Ψ', 'Ω'].map((c) => ({ label: c, insert: c })),
    ],
  },
  {
    label: '公式模板',
    chips: [
      { label: '分数', insert: '(|)/(|)' },
      { label: '平均数', insert: '|(上划线)' },
      { label: '绝对值', insert: '|(|)' },
      { label: '幂', insert: '^(|)' },
      { label: '根号', insert: '√|' },
      { label: '小括号', insert: '(|)' },
      { label: '中括号', insert: '[|]' },
      { label: '大括号', insert: '{|}' },
      { label: '组合数', insert: 'C(|, )' },
      { label: '求和', insert: '∑|' },
      { label: '积分', insert: '∫|' },
      { label: '下标', insert: '_(|)' },
      { label: '向量', insert: '→|' },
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
  /** 传入则显示「编辑 / 完成」开关（预览态点它进入编辑，编辑态点它保存回预览） */
  preview?: boolean
  onTogglePreview?: () => void
}

export default function MathSymbolBar({ onInsert, preview, onTogglePreview }: Props) {
  const [open, setOpen] = useState(false)
  /**
   * 页签用「标签」而不是下标定位（P-063 P3）。
   * 用下标的话，中途插了几个符号让「我常用」突然出现，当前页会整体往后错一位，
   * 面板内容当场换页——用户只看到「我点的符号，插进去的是别的」。
   */
  const [pageKey, setPageKey] = useState('常用符号')
  const [usage, setUsage] = useState<SymbolUseRecord[]>(() => readSymbolUsage())

  /** 插过 1 个不同符号就置顶「我常用」（D-172）；一个都没插过时页签与顺序完全同旧版 */
  const fav = rankSymbolUsage(usage)
  const pages: Group[] = fav.length
    ? [{ label: '我常用', wrap: true, chips: fav.map((r) => ({ label: r.label, insert: r.insert })) }, ...SYMBOL_PAGES]
    : SYMBOL_PAGES
  const active = pages.find((g) => g.label === pageKey) || pages[0]

  /** 插入 + 记一次频次（先插入：光标庇护所的时序不能被打断） */
  const handleInsert = (c: Chip) => {
    onInsert(c.insert)
    setUsage(recordSymbolUse(c.label, c.insert))
  }

  const chip = 'flex-shrink-0 px-[10px] h-8 rounded-lg border border-border bg-white flex items-center justify-center'
  const tab = 'flex-shrink-0 px-[10px] h-7 rounded-lg flex items-center justify-center'

  return (
    <View className="mb-2">
      <View className="flex flex-row items-center justify-between">
        <Text className="flex-1 block text-xs text-muted-foreground">
          数学符号不会打？点开下面面板插入
        </Text>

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
          onClick={() => setOpen((v) => !v)}
        >
          <Text className="block text-xs" style={{ color: open ? BRAND_FOREGROUND : BRAND_TEXT }}>
            {open ? '收起符号面板' : 'Ω 数学符号'}
          </Text>
        </View>
      </View>

      {open && (
        <View className="mt-2 rounded-xl border border-border bg-muted p-2">
          {/* 页签行：四个组一次只显示一组（思傅 2026-10-23） */}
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

          {/* 当前页内容 */}
          {active.wrap ? (
            /* 网格页（常用符号/希腊字母/常用序号，思傅 2026-10-23 统一为序号同款排列）：
               最多展示三行（3×32px 芯片 + 2×6px 间距 = 108px），超出上下滑动。
               公式模板页仍是横滑——中文标签横滑更省纵向空间。 */
            <ScrollView scrollY style={{ height: 108 }} className="w-full">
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
        </View>
      )}
    </View>
  )
}
