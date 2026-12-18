/**
 * D-281 / P-122：「自动分题」页的拍题区（照片 + 分题框叠加 + 序号条 + 单题操作）。
 *
 * 交互（思傅 2026-12-18 拍板）：
 *  - 拍照 / 选图后直接自动分题（由页面在选图确认后调 recognizeAutoSplit，本组件只负责展示与点选）；
 *  - 框的粒度：一道题的框在一起（一道大题含多道小题 = 一个框 + 一个序号），不是一道题的不框在一起；
 *  - 点框或下方序号 → 选中该题 → 操作条对本题生效：编辑文字 / 看大图 / 裁出题图 / 移入·移出收件箱 / 删除本题；
 *  - 只读点选，不提供拖拽改框（手动纠框按思傅口径放 P2）。
 * 坐标：后端 box 是页像素（OCR 输入图坐标系），本组件按 page 尺寸换算到屏上固定展示盒，
 * 与 wrongq-box-editor 同法（measureImageSize 量自然尺寸 → 盒宽高严格按原图比例）。
 */
import { View, Text, Image as TaroImage, ScrollView } from '@tarojs/components'
import { useEffect, useState } from 'react'
import { Camera } from 'lucide-react-taro'
import { Card } from '@/components/ui/card'
import { getWindowSize } from '@/lib/device-info'
// 🔴 D-229：库内 webp 的尺寸测量（getImageInfo 读不出）
import { measureImageSize } from '@/lib/image-measure'
import { BRAND, BRAND_TEXT, BRAND_FOREGROUND, DANGER } from '@/lib/theme'
import { circledNumber, type DraftBoxGroup } from '@/lib/question-box-groups'

export type AutoGroupAction = 'edit' | 'toggle' | 'crop' | 'preview' | 'delete'

interface AutoSplitBoardProps {
  imageSrc: string
  page?: { w: number; h: number }
  groups: DraftBoxGroup[]
  activeGroup: number | null
  busy: boolean
  /** 本次是否已识别出文字结果（无框时用于区分「没分出题」与「有文字但没定位到框」） */
  hasDrafts: boolean
  /** 当前选中组的成员是否全部勾选（决定按钮文案「移出收件箱 / 选入收件箱」） */
  activeAllSelected: boolean
  onPick: () => void
  onEditImage: () => void
  onReload: () => void
  onSelectGroup: (gi: number) => void
  onAction: (action: AutoGroupAction, gi: number) => void
}

function ActionChip({
  label,
  onTap,
  danger = false,
  disabled = false,
}: {
  label: string
  onTap: () => void
  danger?: boolean
  disabled?: boolean
}) {
  return (
    <View
      onClick={() => {
        if (!disabled) onTap()
      }}
      style={{
        height: 34,
        paddingLeft: 12,
        paddingRight: 12,
        borderRadius: 10,
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: danger ? 'rgba(168, 50, 31, 0.06)' : 'var(--brand-soft)',
        borderWidth: 1,
        borderStyle: 'solid',
        borderColor: danger ? 'rgba(168, 50, 31, 0.25)' : 'var(--brand-line)',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text className="block text-xs" style={{ color: danger ? DANGER : BRAND_TEXT }}>
        {label}
      </Text>
    </View>
  )
}

export default function AutoSplitBoard(props: AutoSplitBoardProps) {
  const {
    imageSrc,
    page,
    groups,
    activeGroup,
    busy,
    hasDrafts,
    activeAllSelected,
    onPick,
    onEditImage,
    onReload,
    onSelectGroup,
    onAction,
  } = props
  const [nat, setNat] = useState({ w: 0, h: 0 })

  useEffect(() => {
    if (!imageSrc) {
      setNat({ w: 0, h: 0 })
      return
    }
    let alive = true
    measureImageSize(imageSrc)
      .then((info) => {
        if (!alive) return
        setNat({ w: info.width || 0, h: info.height || 0 })
      })
      .catch(() => {
        if (alive) setNat({ w: 0, h: 0 })
      })
    return () => {
      alive = false
    }
  }, [imageSrc])

  const cardInnerW = Math.max(240, getWindowSize().width - 64)
  const dispW = cardInnerW
  /** 展示盒高：优先图片自然比例，量不到时退回 page 比例（两者本应一致） */
  const aspectH =
    nat.w > 0 && nat.h > 0 ? nat.h / nat.w : page && page.w > 0 && page.h > 0 ? page.h / page.w : 0.75
  const dispH = Math.round(dispW * aspectH)

  const pw = page && page.w > 0 ? page.w : nat.w
  const ph = page && page.h > 0 ? page.h : nat.h
  const sx = pw > 0 ? dispW / pw : 0
  const sy = ph > 0 ? dispH / ph : 0
  const canPlace = !!imageSrc && pw > 0 && ph > 0
  const active = activeGroup !== null ? groups[activeGroup] : undefined

  return (
    <Card className="rounded-2xl border-border p-4 mb-4">
      <View className="flex flex-row items-center justify-between mb-3">
        <Text className="block text-sm font-medium text-foreground">拍照自动分题</Text>
        <Text className="block text-xs text-muted-foreground">拍完自动分题并编号</Text>
      </View>

      {!imageSrc ? (
        <View
          className="w-full h-48 rounded-xl flex flex-col items-center justify-center"
          style={{ backgroundColor: 'var(--brand-soft)', border: '1.5px solid var(--brand-line)' }}
          onClick={onPick}
        >
          <Camera size={40} color={BRAND_TEXT} />
          <Text className="block text-base font-medium mt-3" style={{ color: BRAND_TEXT }}>
            点击拍照 / 从相册选择
          </Text>
          <Text className="block text-sm text-muted-foreground mt-1">
            拍完自动分题：每道题一个框，并按题目顺序编号
          </Text>
        </View>
      ) : (
        <>
          {/* 图 + 分题框叠加 */}
          <View className="flex flex-row justify-center">
            <View style={{ width: dispW, height: dispH, position: 'relative' }}>
              <TaroImage
                src={imageSrc}
                mode="aspectFit"
                style={{ width: dispW, height: dispH, borderRadius: 8 }}
              />
              {canPlace
                ? groups.map((g, gi) => {
                    const isActive = gi === activeGroup
                    const left = Math.round(g.box.x0 * sx)
                    const top = Math.round(g.box.y0 * sy)
                    const w = Math.max(10, Math.round((g.box.x1 - g.box.x0) * sx))
                    const h = Math.max(10, Math.round((g.box.y1 - g.box.y0) * sy))
                    return (
                      <View
                        key={`box-${gi}`}
                        onClick={(e) => {
                          e?.stopPropagation?.()
                          onSelectGroup(gi)
                        }}
                        style={{
                          position: 'absolute',
                          left,
                          top,
                          width: w,
                          height: h,
                          borderWidth: isActive ? 2.5 : 1.5,
                          borderStyle: 'solid',
                          borderColor: isActive ? BRAND_TEXT : BRAND,
                          backgroundColor: isActive ? 'rgba(16, 185, 129, 0.12)' : 'rgba(16, 185, 129, 0.05)',
                          borderRadius: 4,
                          boxSizing: 'border-box',
                        }}
                      >
                        {/* 序号徽标（左上角） */}
                        <View
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            minWidth: 20,
                            height: 20,
                            paddingLeft: 4,
                            paddingRight: 4,
                            display: 'flex',
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: isActive ? BRAND : '#fff',
                            borderWidth: 1,
                            borderStyle: 'solid',
                            borderColor: BRAND_TEXT,
                            borderRadius: 3,
                          }}
                        >
                          <Text
                            className="block"
                            style={{
                              fontSize: 11,
                              lineHeight: '18px',
                              fontWeight: 600,
                              color: isActive ? BRAND_FOREGROUND : BRAND_TEXT,
                            }}
                          >
                            {circledNumber(gi + 1)}
                          </Text>
                        </View>
                      </View>
                    )
                  })
                : null}
            </View>
          </View>

          {busy ? (
            <Text className="block text-xs text-center mt-2" style={{ color: BRAND_TEXT }}>
              正在自动分题，请稍候…
            </Text>
          ) : groups.length > 0 ? (
            <Text className="block text-xs text-muted-foreground mt-2">
              点框或下方序号选中题目；框内是一整道题（含小题），可编辑文字、看大图、裁出题图、移出收件箱或删除
            </Text>
          ) : (
            <Text className="block text-xs text-muted-foreground mt-2">
              {hasDrafts
                ? '题目已按文字列出，但没能定位到题目框；可重新分题或换一张更清晰的照片，下方文字仍可正常编辑保存'
                : '这次没分出题目：可点「重新分题」或换一张更清楚的照片（纸张摆正、光线均匀）'}
            </Text>
          )}

          {/* 序号条：与框一一对应 */}
          {groups.length > 0 ? (
            <ScrollView scrollX className="w-full mt-2" style={{ whiteSpace: 'nowrap' }}>
              <View style={{ display: 'inline-flex', flexDirection: 'row', paddingTop: 4, paddingBottom: 4 }}>
                {groups.map((g, gi) => {
                  const isActive = gi === activeGroup
                  return (
                    <View
                      key={`chip-${gi}`}
                      onClick={() => onSelectGroup(gi)}
                      style={{
                        marginRight: 8,
                        paddingLeft: 12,
                        paddingRight: 12,
                        height: 32,
                        borderRadius: 10,
                        display: 'flex',
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: isActive ? BRAND : '#fff',
                        borderWidth: 1,
                        borderStyle: 'solid',
                        borderColor: isActive ? BRAND : '#ece8e0',
                      }}
                    >
                      <Text
                        className="block text-xs whitespace-nowrap"
                        style={{ color: isActive ? BRAND_FOREGROUND : BRAND_TEXT, fontWeight: isActive ? 600 : 400 }}
                      >
                        {circledNumber(gi + 1)}
                        {g.members.length > 1 ? `·${g.members.length}小题` : ''}
                      </Text>
                    </View>
                  )
                })}
              </View>
            </ScrollView>
          ) : null}

          {/* 选中本题后的操作条 */}
          {activeGroup !== null && active && !busy ? (
            <View className="mt-3 rounded-xl border border-border p-3">
              <Text className="block text-sm font-medium text-foreground">
                已选 {circledNumber(activeGroup + 1)}
                {active.members.length > 1 ? `（含 ${active.members.length - 1} 道小题，同框一起操作）` : ''}
              </Text>
              <View className="flex flex-row flex-wrap gap-2 mt-2">
                <ActionChip label="编辑文字" onTap={() => onAction('edit', activeGroup)} />
                <ActionChip label="看大图" onTap={() => onAction('preview', activeGroup)} />
                <ActionChip label="裁出题图" onTap={() => onAction('crop', activeGroup)} />
                <ActionChip
                  label={activeAllSelected ? '移出收件箱' : '选入收件箱'}
                  onTap={() => onAction('toggle', activeGroup)}
                />
                <ActionChip label="删除本题" danger onTap={() => onAction('delete', activeGroup)} />
              </View>
            </View>
          ) : null}

          {/* 图操作：重拍 / 编辑裁剪（确认后自动重新分题） / 重新分题 */}
          <View className="flex flex-row flex-wrap gap-2 mt-3">
            <ActionChip label="重拍 / 换图" onTap={onPick} disabled={busy} />
            <ActionChip label="编辑裁剪" onTap={onEditImage} disabled={busy} />
            <ActionChip label={busy ? '分题中…' : '重新分题'} onTap={onReload} disabled={busy} />
          </View>
        </>
      )}
    </Card>
  )
}
