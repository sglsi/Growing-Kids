import { View, Text, Input } from '@tarojs/components'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DANGER } from '@/lib/theme'
import {
  BATCH_NAME_TOKENS, DEFAULT_BATCH_TEMPLATE, buildBatchNames, hasDuplicateNames, templateKeepsUnique,
  type BatchNameItem,
} from '@/utils/batch-name'

/**
 * 批量命名弹层（P-063 P3 / D-171）
 *
 * 为什么是「模板 + 预览」而不是「逐个改名」：一批十几份逐份点，是纯体力活，
 * 而且手改到第七份就会开始不一致。给模板一次生成、用前三条名字让人确认，
 * 人只做一个判断——「这个格式对不对」。
 *
 * 防错（Nielsen #5）：
 *  - 模板缺 `{序号}` / `{原名}` ⇒ 整批同名，直接禁用提交并说明后果；
 *  - 预览用真实生成结果算（不是示例），所见即所得；
 *  - 扩展名由原名保留，模板只作用在基名上。
 *
 * ⚠️ 口径沿用 RenameDialog：Text 不绑 onClick；正文字号统一 text-sm
 *    （ui-check V3 对新增文件的要求——新文件不得出现更小字号）；
 *    由父组件条件渲染（useState 挂载时取默认模板，避免 visible 切换不同步）。
 */
export interface BatchRenameDialogProps {
  items: readonly BatchNameItem[]
  onCancel: () => void
  /**
   * 提交模板与**已生成好的名字**。传名字而不是让父组件重算：
   * 跨零点时日期会变、序号位数也可能变，预览看到的必须就是落库的那个。
   */
  onConfirm: (template: string, names: string[]) => void | Promise<void>
}

const PREVIEW_MAX = 3

export default function BatchRenameDialog({ items, onCancel, onConfirm }: BatchRenameDialogProps) {
  const [template, setTemplate] = useState(DEFAULT_BATCH_TEMPLATE)
  const [busy, setBusy] = useState(false)

  /** 预览与提交用同一份生成结果，避免「预览好看、存下去不是这个名」 */
  const names = useMemo(() => buildBatchNames(items, template), [items, template])
  const unique = templateKeepsUnique(template)
  const dup = hasDuplicateNames(names)
  const canSave = template.trim().length > 0 && unique && !dup && !busy

  const handleConfirm = async () => {
    if (!canSave) return
    setBusy(true)
    try {
      await onConfirm(template.trim(), names)
    } finally {
      setBusy(false)
    }
  }

  return (
    <View
      style={{
        position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 200,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        backgroundColor: 'rgba(0,0,0,0.45)', padding: '0 32px',
      }}
      onClick={onCancel}
    >
      <View
        className="bg-card rounded-2xl p-5 w-full"
        onClick={(e) => { e.stopPropagation?.() }}
      >
        <Text className="block text-base font-semibold text-foreground">批量命名</Text>
        <Text className="block text-sm text-muted-foreground mt-1 mb-3">
          已选 {items.length} 份。用一个模板统一改名，扩展名自动保留。
        </Text>

        <View className="rounded-xl border border-border bg-background px-3 h-11 justify-center mb-2">
          <Input
            className="w-full text-sm text-foreground"
            value={template}
            focus
            maxlength={80}
            placeholder="例如 2026-11-28-01"
            placeholderClass="text-muted-foreground"
            onInput={(e) => setTemplate(e.detail.value)}
            onConfirm={() => { if (canSave) void handleConfirm() }}
          />
        </View>

        <Text className="block text-sm text-muted-foreground mb-2">点一下加进模板</Text>
        <View className="flex flex-row flex-wrap gap-2 mb-3">
          {BATCH_NAME_TOKENS.map((t) => (
            <View
              key={t.token}
              className="rounded-lg border border-border bg-white px-3 py-2"
              onClick={() => setTemplate((v) => v + t.token)}
            >
              <Text className="block text-sm text-foreground">{t.label}</Text>
            </View>
          ))}
        </View>

        {!unique ? (
          <Text className="block text-sm mb-3" style={{ color: DANGER }}>
            模板里要加「序号」或「原名」，否则这几份会重名。
          </Text>
        ) : dup ? (
          <Text className="block text-sm mb-3" style={{ color: DANGER }}>
            生成的名字有重复，换一个模板或加上「序号」。
          </Text>
        ) : null}

        <View className="rounded-xl bg-muted px-3 py-2 mb-4">
          <Text className="block text-sm text-muted-foreground mb-1">改完是这样</Text>
          {names.slice(0, PREVIEW_MAX).map((n, i) => (
            <Text
              key={`${i}-${n}`}
              className="block text-sm text-foreground"
              style={{ marginTop: i === 0 ? 0 : 4, wordBreak: 'break-all' }}
            >
              {n}
            </Text>
          ))}
          {names.length > PREVIEW_MAX ? (
            <Text className="block text-sm text-muted-foreground" style={{ marginTop: 4 }}>
              还有 {names.length - PREVIEW_MAX} 份，按同一模板生成
            </Text>
          ) : null}
        </View>

        <View className="flex flex-row gap-3">
          <View className="flex-1">
            <Button variant="outline" className="w-full h-11 rounded-xl" disabled={busy} onClick={onCancel}>
              <Text className="block text-sm">取消</Text>
            </Button>
          </View>
          <View className="flex-1">
            <Button className="w-full h-11 rounded-xl" disabled={!canSave} onClick={handleConfirm}>
              <Text className="block text-sm text-brand-foreground">{busy ? '改名中…' : '开始改名'}</Text>
            </Button>
          </View>
        </View>
      </View>
    </View>
  )
}
