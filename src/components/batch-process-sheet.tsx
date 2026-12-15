import { View, Text, ScrollView } from '@tarojs/components'
import { useState } from 'react'
import { Check } from 'lucide-react-taro'
import { Input } from '@/components/ui/input'
import { BRAND_TEXT, BRAND_FOREGROUND } from '@/lib/theme'
import { getSafeAreaInsets } from '@/lib/safe-area'

/** D-261：与后端 `PROCESS_PRESETS` 同口径（server/src/library/library-batch-process.service.ts） */
export type ProcessPreset = 'brighten' | 'enhance' | 'gray' | 'bw'

/** 思傅 2B：默认增亮；标签与图片编辑器改基画面模式一致 */
export const PROCESS_PRESET_OPTIONS: Array<{ value: ProcessPreset; label: string; hint: string }> = [
  { value: 'brighten', label: '增亮', hint: '偏暗 / 阴影' },
  { value: 'enhance', label: '增强并锐化', hint: '彩色 · 锐化' },
  { value: 'gray', label: '灰度', hint: '去色 · 留层次' },
  { value: 'bw', label: '黑白', hint: '文档 · 最清晰' },
]

export const DEFAULT_PROCESS_PRESET: ProcessPreset = 'brighten'

interface Props {
  /** images=资料库多选图片合成；pdf=单份 PDF 逐页处理 */
  mode: 'images' | 'pdf'
  /** images：选中张数；pdf：忽略 */
  count: number
  /** pdf：原文件名（展示用） */
  pdfName?: string
  /** images：成品名（受控） */
  name: string
  onNameChange: (v: string) => void
  busy: boolean
  /** 处理中的阶段文案（只给文字，不给假百分比） */
  stage?: string
  /** 上次失败的可读原因 */
  error?: string
  onCancel: () => void
  onConfirm: (preset: ProcessPreset) => void
}

/**
 * 资料库批量图片处理弹层（D-261 / P-106）。
 *
 * 与 SubjectPickerSheet 同模式：页内自定义底部弹层（遮罩 + rounded-t-2xl + z 200 +
 * stopPropagation），不用原生 actionSheet 链（真机二级会被吞）。
 * 内部档位默认「增亮」——组件随弹层开关挂载/卸载，每次打开都回到默认档。
 *
 * ⚠️ Taro 红线：交互元素用 View（Text 不绑 onClick）；图标 color 用 theme 常量。
 */
export default function BatchProcessSheet({
  mode, count, pdfName, name, onNameChange, busy, stage, error, onCancel, onConfirm,
}: Props) {
  // 默认档固定增亮（思傅 2B）；组件每次打开重新挂载 ⇒ 初值即默认档
  const [preset, setPreset] = useState<ProcessPreset>(DEFAULT_PROCESS_PRESET)

  const title = mode === 'images' ? '处理并合成 PDF' : '逐页处理 PDF'
  const summary = mode === 'images'
    ? `选中 ${count} 张图片，按名称顺序一图一页合成一份 PDF`
    : `「${pdfName || '当前 PDF'}」逐页套用所选效果（一次最多 20 页）`
  const warning = mode === 'images'
    ? `处理后会生成一份新 PDF，并替换所选的 ${count} 张图片——原图不再保留。`
    : '处理后原 PDF 会被新文件替换；成品是图片页，原文字层不再保留，之后按内容搜索需要重新建立索引。'

  const rowClass = (active: boolean) =>
    `flex flex-row items-center gap-3 rounded-xl border px-3 py-3 mb-2 ${active ? 'border-brand-line bg-brand-soft' : 'border-border'}`

  return (
    <View
      className="fixed inset-0 flex items-end justify-center"
      style={{ zIndex: 200, backgroundColor: 'rgba(40,36,30,0.45)' }}
      onClick={() => { if (!busy) onCancel() }}
    >
      <View
        className="w-full rounded-t-2xl bg-background"
        style={{ maxHeight: '88vh', paddingBottom: getSafeAreaInsets().bottom }}
        onClick={(e) => e.stopPropagation()}
      >
        <View className="flex flex-row items-center justify-between px-4 py-3 border-b border-border">
          <Text className="block text-sm font-semibold text-foreground">{title}</Text>
          <View
            className="block text-sm text-muted-foreground px-2 py-1"
            style={{ opacity: busy ? 0.4 : 1 }}
            onClick={() => { if (!busy) onCancel() }}
          >
            取消
          </View>
        </View>

        <ScrollView scrollY style={{ maxHeight: '62vh' }}>
          <View className="p-4">
            <Text className="block text-xs text-muted-foreground mb-3">{summary}</Text>

            {mode === 'images' && (
              <View className="flex flex-row items-center gap-2 rounded-xl bg-muted px-3 h-10 mb-3">
                <Text className="block text-xs text-muted-foreground">名称</Text>
                <Input
                  className="flex-1 text-sm bg-transparent"
                  value={name}
                  placeholder="成品文件名"
                  placeholderClass="text-muted-foreground"
                  onInput={(e) => onNameChange(e.detail.value)}
                />
              </View>
            )}

            <Text className="block text-xs text-muted-foreground mb-2">处理效果（默认增亮）</Text>
            {PROCESS_PRESET_OPTIONS.map((opt) => {
              const active = opt.value === preset
              return (
                <View key={opt.value} className={rowClass(active)} onClick={() => { if (!busy) setPreset(opt.value) }}>
                  <Text className={`block flex-1 text-sm ${active ? 'text-brand-text font-medium' : 'text-foreground'}`}>
                    {opt.label}
                  </Text>
                  <Text className="block text-xs text-muted-foreground">{opt.hint}</Text>
                  {active ? <Check size={16} color={BRAND_TEXT} /> : null}
                </View>
              )
            })}

            <View className="rounded-xl px-3 py-2 mb-3" style={{ backgroundColor: '#fff7e8' }}>
              <Text className="block text-xs" style={{ color: '#8A5A12' }}>{warning}</Text>
            </View>

            {busy && (
              <Text className="block text-xs text-muted-foreground text-center mb-2">
                {stage || '正在处理…'}
              </Text>
            )}
            {!!error && !busy && (
              <Text className="block text-xs text-center mb-2" style={{ color: '#c0392b' }}>{error}</Text>
            )}

            <View
              className="flex flex-row items-center justify-center h-11 rounded-xl bg-brand"
              style={{ opacity: busy ? 0.55 : 1 }}
              onClick={() => { if (!busy) onConfirm(preset) }}
            >
              <Text className="block text-sm font-medium" style={{ color: BRAND_FOREGROUND }}>
                {busy ? '处理中…' : '开始处理'}
              </Text>
            </View>
            <Text className="block text-xs text-muted-foreground text-center mt-2">
              一次最多 20 张 / 页；处理期间请留在此页
            </Text>
          </View>
        </ScrollView>
      </View>
    </View>
  )
}
