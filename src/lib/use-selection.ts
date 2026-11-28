// ============================================================
// 批量选择 hook + 通用确认弹窗
// 各列表页（首页 / 复习本 / 资料库 / 文档）共用的选择逻辑
// ============================================================
import { useCallback, useMemo, useState } from 'react'
import Taro from '@tarojs/taro'
import { BRAND_TEXT } from '@/lib/theme'

export interface Selection {
  selecting: boolean
  selected: Set<string>
  count: number
  isEmpty: boolean
  enter: () => void
  exit: () => void
  clear: () => void
  /** 一键选中当前列表的全部 id（重置既有勾选，不做 toggle 翻转） */
  selectAll: (ids: string[]) => void
  toggle: (id: string) => void
  /** 长按进入选择模式并选中该项 */
  longPress: (id: string) => void
}

export function useSelection(): Selection {
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const enter = useCallback(() => setSelecting(true), [])

  const exit = useCallback(() => {
    setSelecting(false)
    setSelected(new Set())
  }, [])

  const clear = useCallback(() => setSelected(new Set()), [])

  /** D-087：全选是「赋值」而不是逐项 toggle——后者会把已选的又取消掉 */
  const selectAll = useCallback((ids: string[]) => setSelected(new Set(ids)), [])

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const longPress = useCallback(
    (id: string) => {
      setSelecting(true)
      setSelected((prev) => {
        const next = new Set(prev)
        next.add(id)
        return next
      })
    },
    [],
  )

  return useMemo(
    () => ({
      selecting,
      selected,
      count: selected.size,
      isEmpty: selected.size === 0,
      enter,
      exit,
      clear,
      selectAll,
      toggle,
      longPress,
    }),
    [selecting, selected, enter, exit, clear, selectAll, toggle, longPress],
  )
}

/**
 * P-063 P0-D：删除不可逆文案的**唯一出口**。
 * 单条与批量共用，文案固定说清「数量 + 清单 + 后果」，避免各页各写一套。
 * ⛔ D-156：删除即物理删除、无回收站；不得在本提示里暗示可恢复。
 */
export const DELETE_IRREVERSIBLE_HINT = '删除后无法恢复，占用的空间会释放。'

export interface ConfirmDeleteOptions {
  /** 批量删除的条目名称；最多列 5 条，超出写「等共 N 项」 */
  labels?: string[]
  /** 额外说明（如文件夹删除后里面的资料移到上一级） */
  detail?: string
  /** 非破坏性删除（只移除容器、内容不删）时不带不可逆提示 */
  reversible?: boolean
}

/** 删除确认弹窗；返回用户是否确认 */
export function confirmDelete(
  count: number,
  noun = '条',
  options: ConfirmDeleteOptions = {},
): Promise<boolean> {
  const { labels = [], detail, reversible = false } = options
  const list = labels.length
    ? `\n${labels.slice(0, 5).map((s, i) => `${i + 1}. ${s}`).join('\n')}` +
      (labels.length > 5 ? `\n…等共 ${labels.length} ${noun}` : '')
    : ''
  const content =
    `确定删除${count > 1 ? `选中的 ${count} ${noun}` : `这 1 ${noun}`}吗？` +
    (detail ? `\n${detail}` : '') + list + (reversible ? '' : `\n${DELETE_IRREVERSIBLE_HINT}`)
  return new Promise((resolve) => {
    Taro.showModal({
      title: '确认删除',
      content,
      confirmText: '删除',
      confirmColor: BRAND_TEXT,
      success: (r) => resolve(!!r.confirm),
      fail: () => resolve(false),
    })
  })
}

export { formatTime, formatDate, truncate } from '@/types'
