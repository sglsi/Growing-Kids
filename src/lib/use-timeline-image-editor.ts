// ============================================================
// D-309（整改第 2 项）：列表页图片编辑器状态与保存替换
// 首页「最近题目」与复习本共用：openEditor / handleEditorConfirm / handleMoreEdit。
//
// 共享边界（见《模块化差距排查分析报告》§4.3 P0-2 / P1-2）：
//  - 本 hook 管「机制」：编辑器状态、CropUploaded 不重传、本地路径才上传、
//    file_key 与 thumb_key 成对替换（replaceTimelineImage*）、另存母卷（D-286）；
//  - 页面注入「策略」：保存成功后的列表刷新（首页保住 pages、复习本沿用 since）、
//    打开前收口（首页关闭「更多操作」弹层）。
// ============================================================
import { useState } from 'react'
import Taro from '@tarojs/taro'
import {
  uploadImage, updateQuestion, replaceTimelineImage, replaceTimelineImageByKey, createLibrarySource,
  type TimelineItem, type ImageAction, type CropUploaded,
} from '@/services/api'
import { hideLoadingSafe } from '@/lib/loading'

export interface TimelineImageEditorOptions {
  /** 保存成功后的列表刷新（页面注入各自策略：首页 pages、复习本 since） */
  reload: () => void | Promise<void>
  /** 打开编辑器前的页面收口（首页：关闭「更多操作」弹层） */
  onOpen?: () => void
}

export interface TimelineImageEditor {
  editorItem: TimelineItem | null
  editorSrc: string
  editorAction: ImageAction | null
  savingEdit: boolean
  /**
   * 打开图片编辑器（点图片 = 直接打开该图片并可编辑）。
   * @param target 'item' = 图片条目本身；'questionImage' = 题目条目的题面图
   * @param index  题面图下标（target='questionImage' 时有效）
   * @param srcOverride 由点击处直接传来的图地址（优先使用，避免再次推导错位）
   */
  openEditor: (
    item: TimelineItem,
    action: ImageAction | 'crop',
    target?: 'item' | 'questionImage',
    index?: number,
    srcOverride?: string,
  ) => void
  /** 取消/关闭编辑器并清理临时状态 */
  cancelEditor: () => void
  /**
   * 编辑器返回：把编辑结果保存并替换原图。
   *
   * 🔴 P-073 / S1b：入参有两种形态——
   *  · `string` = 本地临时路径（老路径）⇒ 各分支照旧 `uploadImage`；
   *  · `CropUploaded` = 编辑器里后端刚产出、**已入库**的成品（含 original 高分）
   *    ⇒ 直接复用 key，**绝不再上传一次**（重传会用 display 档把高分 original 覆盖掉）。
   */
  handleEditorConfirm: (result: string | CropUploaded) => Promise<void>
  /** 「…」里的「编辑」：图片条目编辑自身图；题目条目编辑第一张题面图；无图提示 */
  handleMoreEdit: (item: TimelineItem | null, closeMore: () => void) => void
}

export function useTimelineImageEditor(opts: TimelineImageEditorOptions): TimelineImageEditor {
  const [editorItem, setEditorItem] = useState<TimelineItem | null>(null)
  const [editorSrc, setEditorSrc] = useState('')
  const [editorAction, setEditorAction] = useState<ImageAction | null>(null)
  /**
   * 编辑器编辑的是哪种图（思傅 2026-10-21）：
   *  - 'item'          kind=image 条目本身的图（保存 = 原位替换条目的 file_key）
   *  - 'questionImage' 题目条目的**题面图**（保存 = 原位替换 content.question_images[index]）
   */
  const [editorTarget, setEditorTarget] = useState<'item' | 'questionImage'>('item')
  const [editorIndex, setEditorIndex] = useState(0)
  const [savingEdit, setSavingEdit] = useState(false)

  const openEditor: TimelineImageEditor['openEditor'] = (
    item,
    action,
    target = 'item',
    index = 0,
    srcOverride,
  ) => {
    const src = srcOverride || (target === 'questionImage'
      ? (item.question_image_urls || [])[index] || ''
      : (item.url || item.thumb_url || ''))
    if (!src) {
      Taro.showToast({ title: '图片地址缺失，请下拉刷新后重试', icon: 'none' })
      return
    }
    setEditorItem(item)
    setEditorSrc(src)
    setEditorAction(action === 'crop' ? null : action)
    setEditorTarget(target)
    setEditorIndex(index)
    opts.onOpen?.()
  }

  const cancelEditor = () => {
    setEditorItem(null)
    setEditorSrc('')
    setEditorAction(null)
  }

  const handleEditorConfirm = async (result: string | CropUploaded) => {
    const item = editorItem
    const target = editorTarget
    const index = editorIndex
    setEditorItem(null)
    setEditorSrc('')
    if (!item) return
    setSavingEdit(true)
    Taro.showLoading({ title: '保存中…', mask: true })
    // 归一：老路径上传；key 路径原样用。三个分支共用，避免漏掉哪一处又二次上传。
    const asUpload = async (purpose: 'attach' | 'save', uploadOpts?: { archiveTo: 'source' }) => (
      typeof result === 'string'
        ? await uploadImage(result, { purpose, ...(uploadOpts || {}) })
        : { key: result.key, url: result.url, thumb_key: result.thumb_key, timeline_id: undefined }
    )
    try {
      if (target === 'questionImage') {
        // 题目题面图：attach 上传（不建条目）→ 原位替换 question_images[index]
        const up = await asUpload('attach')
        const keys = item.content?.question_images || []
        const nextKeys = keys.map((k, i) => (i === index ? up.key : k))
        await updateQuestion(item.id, { question_images: nextKeys })
        hideLoadingSafe()
        Taro.showToast({ title: '图片已更新', icon: 'success' })
      } else if (editorAction === 'enhance' || editorAction === 'auto') {
        // 智能高清 / 自动调正的结果另存为新图片，原图不覆盖。
        // 设计红线「始终保留原图可回退」（自动调正与智能高清重构方案 §3.4）：
        // 处理可能把图改得不适合阅读，覆盖后用户就再也回不到原图。
        // 🔴 D-286（Option A）：整图另存为「母卷/来源图」（资料库条目）⛔ 不建普通题目条目
        const up = await asUpload('save', { archiveTo: 'source' })
        if (!up?.key) throw new Error('保存未生效，请重试')
        if (typeof result !== 'string') {
          const doc = await createLibrarySource({
            file_key: up.key,
            ...(up.thumb_key ? { thumb_key: up.thumb_key } : {}),
          })
          if (!doc?.id) throw new Error('保存未生效，请重试')
        }
        hideLoadingSafe()
        Taro.showToast({ title: '已另存为母卷（资料库），原图保留', icon: 'success' })
      } else if (typeof result === 'string') {
        // replaceTimelineImage 内部会同步换 thumb_key（否则列表仍显示旧缩略图）
        await replaceTimelineImage({ id: item.id, subject_id: item.subject_id }, result)
        hideLoadingSafe()
        Taro.showToast({ title: '已更新该资料', icon: 'success' })
      } else {
        // S1b：编辑器已回传库内对象，直接换 file_key / thumb_key，不重传
        await replaceTimelineImageByKey({ id: item.id, subject_id: item.subject_id }, result)
        hideLoadingSafe()
        Taro.showToast({ title: '已更新该资料', icon: 'success' })
      }
      await opts.reload()
    } catch (e) {
      hideLoadingSafe()
      console.error('保存编辑结果失败', e)
      const msg = e instanceof Error && e.message ? e.message : '保存失败，请重试'
      Taro.showToast({ title: msg, icon: 'none' })
    } finally {
      setSavingEdit(false)
    }
  }

  const handleMoreEdit: TimelineImageEditor['handleMoreEdit'] = (item, closeMore) => {
    if (!item) return
    const hasQuestionImg = (item.question_image_urls || []).length > 0
    if (item.kind === 'image') {
      openEditor(item, 'crop', 'item', 0)
      closeMore()
      return
    }
    if (hasQuestionImg) {
      openEditor(item, 'crop', 'questionImage', 0)
      closeMore()
      return
    }
    closeMore()
    Taro.showToast({ title: '该条目没有图片可编辑', icon: 'none' })
  }

  return {
    editorItem,
    editorSrc,
    editorAction,
    savingEdit,
    openEditor,
    cancelEditor,
    handleEditorConfirm,
    handleMoreEdit,
  }
}
