/**
 * D-311 / P0-1：框选看板公共壳（自动分题 / 题答同传共用）——
 *  - `useBoardStage`：展示盒几何（measureImageSize 量自然尺寸 → dispW/dispH/pw/ph/sx/sy/canPlace）；
 *  - `BoardStage`：居中展示盒（相对定位舞台 + 原比例图），子节点承载各看板的框 / 图形 / 手绘层；
 *  - `BoardCard`：看板外卡片 + 标题行（标题字号按基准保留，两看板各自传 class）；
 *  - `ActionChip`：操作条按钮（自动分题 ActionChip 为基准，题答同传 RegionChip 并入）；
 *  - `BoardTabs`：横向滚动页签 / 序号条（两看板同一套 chip 样式，paddingY 可调）；
 *  - `boxRectStyle`：页像素框 → 展示盒绝对定位（含最小显示边）。
 *
 * 只合并机制，不合并策略：放大 / 命中 / 选中 / 图形 / 分题回调全部留在各看板。
 * 基准侧：`auto-split-board.tsx`（D-294/298/299/306 功能超集）的几何 / chip 写法为基准。
 */
import { View, Text, Image as TaroImage, ScrollView } from '@tarojs/components'
import { useEffect, useState, type ReactNode } from 'react'
import { Card } from '@/components/ui/card'
import { getWindowSize } from '@/lib/device-info'
// 🔴 D-229：库内 webp 的尺寸测量（getImageInfo 读不出）
import { measureImageSize } from '@/lib/image-measure'
import { BRAND, BRAND_TEXT, BRAND_FOREGROUND, DANGER } from '@/lib/theme'
import type { BoxRect } from '@/lib/question-box-groups'

export interface BoardStageGeometry {
  dispW: number
  dispH: number
  pw: number
  ph: number
  sx: number
  sy: number
  canPlace: boolean
}

/** 看板展示盒几何：优先图片自然比例，量不到时退回 page 比例（两者本应一致） */
export function useBoardStage(imageSrc: string, page?: { w: number; h: number }): BoardStageGeometry {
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
  const aspectH =
    nat.w > 0 && nat.h > 0 ? nat.h / nat.w : page && page.w > 0 && page.h > 0 ? page.h / page.w : 0.75
  const dispH = Math.round(dispW * aspectH)
  const pw = page && page.w > 0 ? page.w : nat.w
  const ph = page && page.h > 0 ? page.h : nat.h
  const sx = pw > 0 ? dispW / pw : 0
  const sy = ph > 0 ? dispH / ph : 0
  const canPlace = !!imageSrc && pw > 0 && ph > 0
  return { dispW, dispH, pw, ph, sx, sy, canPlace }
}

/** 页像素框 → 展示盒绝对定位（框叠加最小显示边默认 10，手绘预览传 6） */
export function boxRectStyle(box: BoxRect, sx: number, sy: number, minSide = 10) {
  return {
    left: Math.round(box.x0 * sx),
    top: Math.round(box.y0 * sy),
    width: Math.max(minSide, Math.round((box.x1 - box.x0) * sx)),
    height: Math.max(minSide, Math.round((box.y1 - box.y0) * sy)),
  }
}

/** 看板外卡片 + 标题行（自动分题 font-medium / 题答同传 font-semibold 由调用方显式传字面量 class） */
export function BoardCard({
  title,
  hint,
  titleClass = 'block text-sm font-medium text-foreground',
  children,
}: {
  title: ReactNode
  hint: ReactNode
  titleClass?: string
  children?: ReactNode
}) {
  return (
    <Card className="rounded-2xl border-border p-4 mb-4">
      <View className="flex flex-row items-center justify-between mb-3">
        <Text className={titleClass}>{title}</Text>
        <Text className="block text-sm text-muted-foreground">{hint}</Text>
      </View>
      {children}
    </Card>
  )
}

/**
 * 操作条按钮（D-311：ActionChip / RegionChip 合并为同一实现；
 * 禁用态透明度原 0.50 / 0.45 属历史漂移，统一取自动分题基准值 0.5）
 */
export function ActionChip({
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
      <Text className="block text-sm" style={{ color: danger ? DANGER : BRAND_TEXT }}>
        {label}
      </Text>
    </View>
  )
}

export interface BoardTabItem {
  key: string
  label: ReactNode
  active: boolean
  onTap: () => void
}

/**
 * 横向滚动页签 / 序号条（自动分题序号条、题答同传页签条与题号条共用）。
 * D-314：文字字号由调用方以 `labelClass` 显式传入（默认正文 `text-sm`）；识别页自动分题多页页签条
 * 原为较小字号（C 类呈现差异），由页面传自己的 labelClass 保留，不合并成默认值。
 */
export function BoardTabs({
  items,
  className = 'w-full mt-2',
  paddingY = 4,
  labelClass = 'block text-sm whitespace-nowrap',
}: {
  items: BoardTabItem[]
  className?: string
  paddingY?: number
  labelClass?: string
}) {
  if (!items.length) return null
  return (
    <ScrollView scrollX className={className} style={{ whiteSpace: 'nowrap' }}>
      <View style={{ display: 'inline-flex', flexDirection: 'row', paddingTop: paddingY, paddingBottom: paddingY }}>
        {items.map((it) => (
          <View
            key={it.key}
            onClick={it.onTap}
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
              backgroundColor: it.active ? BRAND : '#fff',
              borderWidth: 1,
              borderStyle: 'solid',
              borderColor: it.active ? BRAND : '#ece8e0',
            }}
          >
            <Text
              className={labelClass}
              style={{ color: it.active ? BRAND_FOREGROUND : BRAND_TEXT, fontWeight: it.active ? 600 : 400 }}
            >
              {it.label}
            </Text>
          </View>
        ))}
      </View>
    </ScrollView>
  )
}

/** 居中展示盒（相对定位舞台 + 原比例图）；框 / 图形 / 手绘层作为 children 由看板传入 */
export function BoardStage({
  id,
  imageSrc,
  dispW,
  dispH,
  children,
}: {
  id: string
  imageSrc: string
  dispW: number
  dispH: number
  children?: ReactNode
}) {
  return (
    <View className="flex flex-row justify-center">
      <View id={id} style={{ width: dispW, height: dispH, position: 'relative' }}>
        <TaroImage
          src={imageSrc}
          mode="aspectFit"
          style={{ width: dispW, height: dispH, borderRadius: 8 }}
        />
        {children}
      </View>
    </View>
  )
}
