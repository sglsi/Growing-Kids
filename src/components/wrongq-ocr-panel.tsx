import { View, Text, ScrollView } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useState } from 'react'
import type { PageTextSegment } from '@/services/api'
import { BRAND, BRAND_TEXT, BRAND_FOREGROUND } from '@/lib/theme'

/**
 * #150 人工辅助错题整理：图片右侧的「OCR 文本栏」。
 *
 * 用户点「错题提取」后，系统先对整页跑 OCR（阅读序平铺）展示在本栏；
 * 用户点选/复制想要的内容，再到图片下方粘贴栏的题目文本框里「长按粘贴」。
 * 微信小程序读不到系统剪贴板，所以本栏只负责**写**剪贴板（Taro.setClipboardData），
 * 粘贴动作由用户在输入框长按完成——这是平台约束下的标准回路。
 *
 * 与 wrongq-text-panel（自动识别流程的「粘贴到题干/答案」）的区别：
 * 那个面向"机器已切好题、人工补文本"；本栏面向"机器只给全文、人工自己挑"。
 */

interface Props {
  segments: PageTextSegment[]
  /** 页码提示（多图切换时标识当前页），如「第 1/3 页」 */
  pageLabel?: string
  /** 面板标题（默认「OCR 文本」；题目卡片内用「本题文字」） */
  title?: string
  /** 上传/OCR/导出进行中：禁操作 */
  busy?: boolean
  /** 识别失败原因（服务不可用等）；有值时空态显示错误而非引导文案 */
  error?: string
  /**
   * 勾选后一键写入的操作名（默认「存入题目」）。
   * ⭐ 题目卡片内传「加入题干」：段落已经属于这一题（先裁剪再识别的结果），
   *    直接落进本题题干，不再弹题目选择器——少一步、不会选错题。
   */
  saveLabel?: string
  /**
   * 「存入题目/加入题干」直通：勾选片段后一键写入。
   * 与「复制」并存——复制仍保留给想手动调整的用户。
   */
  onPasteToEntry?: (text: string) => void
  /**
   * 第二个直通动作（D4 · P-036）：详情页需要「追加」和「替换」两条出口，
   * 勾选逻辑留在本面板内，调用方只拿到拼好的文本。
   * 不传 = 只有 onPasteToEntry 一个动作（识别页行为不变）。
   */
  onReplaceToEntry?: (text: string) => void
  /** 第二个动作的文案（默认「替换」） */
  replaceLabel?: string
}

export default function WrongqOcrPanel({
  segments,
  pageLabel,
  title,
  busy,
  error,
  saveLabel,
  onPasteToEntry,
  onReplaceToEntry,
  replaceLabel,
}: Props) {
  const headTitle = title || 'OCR 文本'
  const saveText = saveLabel || '存入题目'
  const replaceText = replaceLabel || '替换'
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [expanded, setExpanded] = useState(true)
  const n = selected.size

  const toggle = (i: number) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
  }

  /** 单段复制：写系统剪贴板（小程序会自动 toast「内容已复制」） */
  const copyOne = (text: string) => {
    const t = (text || '').trim()
    if (!t) return
    Taro.setClipboardData({ data: t })
  }

  /**
   * 按阅读序拼接已选片段。复制 / 追加 / 替换三个出口共用同一份拼接口径——
   * 三处各写一遍曾经导致「复制到的是 A、写进题干的是 B」这类难查的偏差（D4 收口）。
   */
  const pickedText = () =>
    segments
      .map((s, i) => ({ s, i }))
      .filter(({ i }) => selected.has(i))
      .map(({ s }) => s.text.trim())
      .filter(Boolean)
      .join('\n')

  /** 多选复制：按阅读序拼接，空行分隔 */
  const copySelected = () => {
    const text = pickedText()
    if (!text) return
    Taro.setClipboardData({ data: text })
  }

  return (
    <View className="flex flex-col h-full" style={{ backgroundColor: '#fff' }}>
      {/* 头部：标题 + 页码 + 段数 + 展开/收起 */}
      <View className="flex flex-row items-center justify-between px-2 py-2" style={{ borderBottomWidth: 0.5, borderBottomColor: '#f0ece4', borderBottomStyle: 'solid' }}>
        <View className="flex flex-row items-center gap-1" style={{ flex: 1, minWidth: 0 }}>
          <Text className="block text-xs font-semibold text-foreground">{headTitle}</Text>
          {pageLabel ? <Text className="block text-xs text-muted-foreground">{pageLabel}</Text> : null}
          <Text className="block text-xs text-muted-foreground">{segments.length} 段</Text>
        </View>
        {/* ⚠️ 交互元素一律用 View 不用 Text：Taro 4.1.9 的 removeEventListener
            在 Text 解绑最后一个事件时会读 componentsAlias['pure-text']._num
            （映射表缺该键）直接崩（#16641，app.tsx 已挂兜底补丁）。
            View 的 pure-view/static-view 别名编译期就存在，安全。 */}
        <View className="block text-xs text-muted-foreground shrink-0" onClick={() => setExpanded((v) => !v)}>
          {expanded ? '收起' : '展开'}
        </View>
      </View>

      {expanded ? (
        <>
          <Text className="block text-xs text-muted-foreground px-2 py-1">
            {saveLabel && onReplaceToEntry
              ? `勾选需要的段落：点「${saveText}」接在原文后面，点「${replaceText}」覆盖原文`
              : saveLabel
                ? `勾选需要的段落，点「${saveText}」直接填入`
                : onPasteToEntry
                  ? '勾选后点「存入题目」选目标题；「·有图」=该题已有裁剪图，文字存回同一题，避免图文分家'
                  : '点「复制」后，到下方题目文本框长按粘贴'}
          </Text>

          {/* 片段列表（阅读序，内部滚动） */}
          <ScrollView scrollY style={{ flex: 1, minHeight: 0 }} scrollWithAnimation>
            {segments.length === 0 ? (
              <View className="px-2 py-6 items-center">
                <Text className="block text-xs text-muted-foreground text-center">
                  {busy
                    ? 'OCR 识别中…'
                    : error
                      ? error
                      : '尚未识别 · 点下方「快速/精准」开始，也可直接手动输入'}
                </Text>
                {error && !busy ? (
                  <Text className="block text-xs mt-2 text-center" style={{ color: BRAND_TEXT }}>
                    修复后重试，或改用另一种识别模式
                  </Text>
                ) : null}
              </View>
            ) : (
              segments.map((seg, i) => {
                const on = selected.has(i)
                return (
                  <View
                    key={i}
                    className="flex flex-row items-start gap-1 px-2 py-2"
                    style={{ borderBottomWidth: i < segments.length - 1 ? 0.5 : 0, borderBottomColor: '#f6f2ea', borderBottomStyle: 'solid' }}
                  >
                    {/* 勾选框 */}
                    <View
                      style={{
                        width: 14, height: 14, borderRadius: 3, marginTop: 2, flexShrink: 0,
                        borderWidth: 1.5, borderStyle: 'solid',
                        borderColor: on ? BRAND : '#C9C2B8',
                        backgroundColor: on ? BRAND : 'transparent',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                      }}
                      onClick={() => toggle(i)}
                    >
                      {on ? <Text style={{ fontSize: 9, lineHeight: '12px', color: BRAND_FOREGROUND }}>✓</Text> : null}
                    </View>
                    {/* 文本（View 承载点击：见文件顶部说明） */}
                    <View
                      className="block text-xs text-foreground"
                      style={{
                        flex: 1,
                        lineHeight: '16px',
                        // 标题型段落加粗：分段层已按版面 label 标出语义类型（见 ocr-segment.ts）
                        fontWeight: seg.kind === 'title' ? '600' : '400',
                      }}
                      onClick={() => toggle(i)}
                    >
                      {seg.text}
                    </View>
                    {/* 单段复制 */}
                      <View
                        className="block text-xs shrink-0"
                        style={{ color: BRAND_TEXT, marginTop: 2 }}
                        onClick={() => copyOne(seg.text)}
                      >
                      复制
                    </View>
                  </View>
                )
              })
            )}
          </ScrollView>

          {/*
            操作条：全选 / 清空 / 存入题目 / 复制所选（交互元素均为 View，见顶部说明）

            D-144（思傅 2026-11-23）：「全选」原来贴着面板左边缘、「复制所选」贴着右边缘，
            iOS 详情页弹出识别文字面板时正好落在屏幕左下圆角里，只露出半个「全」字。
            这里三件事一起改，安卓上只是留白变大、不加任何平台分支：
              ① 左右各留 16px（不再压在圆角与屏幕边缘上）；
              ② 允许换行（窄屏 + 「替换」同时出现时不再互相挤）；
              ③ 可点区域补到 28px 高（原来只有一行 12px 文字，手指很难点准）。
          */}
          <View
            style={{
              borderTopWidth: 0.5, borderTopColor: '#f0ece4', borderTopStyle: 'solid',
              paddingLeft: 16, paddingRight: 16, paddingTop: 8, paddingBottom: 8,
              display: 'flex', flexDirection: 'row', alignItems: 'center',
              flexWrap: 'wrap', columnGap: 8, rowGap: 6,
            }}
          >
            <View
              className="block text-xs text-muted-foreground"
              style={{ minHeight: 28, paddingLeft: 10, paddingRight: 10, borderRadius: 8, border: '1px solid #ece8e0', display: 'flex', alignItems: 'center' }}
              onClick={() => setSelected(new Set(segments.map((_, i) => i)))}
            >
              全选
            </View>
            <View
              className="block text-xs text-muted-foreground"
              style={{ minHeight: 28, paddingLeft: 10, paddingRight: 10, borderRadius: 8, border: '1px solid #ece8e0', display: 'flex', alignItems: 'center' }}
              onClick={() => setSelected(new Set())}
            >
              清空
            </View>
            <View style={{ flex: 1, minWidth: 8 }} />
            {n > 0 && onPasteToEntry ? (
              <View
                className="block text-xs"
                style={{ color: BRAND_TEXT, fontWeight: '500', minHeight: 28, paddingLeft: 6, paddingRight: 6, display: 'flex', alignItems: 'center' }}
                onClick={() => {
                  const text = pickedText()
                  if (text) onPasteToEntry(text)
                }}
              >
                {saveText}（{n}）
              </View>
            ) : null}
            {/* 第二个直通动作（详情页「替换题干」）：不传则整块不渲染，识别页行为零变化 */}
            {n > 0 && onReplaceToEntry ? (
              <View
                className="block text-xs"
                style={{ color: BRAND_TEXT, minHeight: 28, paddingLeft: 6, paddingRight: 6, display: 'flex', alignItems: 'center' }}
                onClick={() => {
                  const text = pickedText()
                  if (text) onReplaceToEntry(text)
                }}
              >
                {replaceText}（{n}）
              </View>
            ) : null}
            {n > 0 ? (
              <View
                className="block text-xs"
                style={{ color: BRAND_TEXT, minHeight: 28, paddingLeft: 6, paddingRight: 6, display: 'flex', alignItems: 'center' }}
                onClick={copySelected}
              >
                复制所选（{n}）
              </View>
            ) : (
              <View className="block text-xs text-muted-foreground" style={{ minHeight: 28, display: 'flex', alignItems: 'center' }}>
                已选 0 段
              </View>
            )}
          </View>
        </>
      ) : null}
    </View>
  )
}
