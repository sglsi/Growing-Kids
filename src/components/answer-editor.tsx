import { useEffect, useRef, useState } from 'react'
import { View, Text, Image as TaroImage, RichText } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { Plus, Trash2, Crop, FileText, Check, X, BookOpen, ArrowUpLeft } from 'lucide-react-taro'
import ImageEditor from '@/components/image-editor'
import MaterialPicker from '@/components/material-picker'
import PdfPagePicker, { type PdfPageItem, type PdfPageHit } from '@/components/pdf-page-picker'
import MathSymbolBar from '@/components/math-symbol-bar'
import MathText from '@/components/math-text'
// P-028 / D-045：参考例题卡片上的知识点讲解标签（只展示、默认关、事先声明常驻）
import CurriculumTags from '@/components/curriculum-tags'
import { Textarea } from '@/components/ui/textarea'
import { latexToReadable, readableToLatex } from '@/utils/latex'
import { useCaret } from '@/utils/use-caret'
import { guardPrivacy, reportChooseFail } from '@/utils/privacy'
import { guardPolicy } from '@/services/policy-gate'
// D-310：选图入口与编辑器结果归一收口到共享模块
import { pickImages } from '@/lib/image-pick'
import { resolveCropResult } from '@/lib/replace-image'
import { uploadFile, fetchDocPages, ocrPage, warmupQuiet, searchAnswer, saveAnswer, updateQuestion } from '@/services/api'
import { locateQuestions, type Rect01 } from '@/lib/question-locate'
// D-240：符号模板光标标记解析与符号栏共用一份（⛔ 别再各写单字符替换逻辑）
import { parseSymbolSnippet } from '@/lib/use-symbol-insert'
import { isJobAborted } from '@/services/jobs'
import { AI_DISABLED_HINT, ensureAiSetting } from '@/services/ai-settings'
import type { AnswerAttachment, TimelineItem } from '@/types'
import type { AnswerSearchResult, InlineFigure, CropUploaded } from '@/services/api'
// P-015 / D-018：事先声明文案的前端镜像（服务端缺字段时兜底，绝不出现「有内容、无声明」）
import { REFERENCE_DISCLAIMER, REFERENCE_ITEM_HINT } from '@/constants/reference-disclaimer'
import { BRAND, BRAND_TEXT, BRAND_FOREGROUND, DANGER, INK } from '@/lib/theme'
import { hideLoadingSafe } from '@/lib/loading'

/**
 * 资料库搜题：D-055 思傅拍板「确要按 B」——保留入口 + 收敛口径 + 常驻声明。
 *
 * 🔴 成熟度事实没有变化，也不因保留入口而宣称通过：T0 硬门、第二层上线准入、
 *    G8 合规门三条仍未过，`review_events` 生产仍 0 行，D-049 的 15 份切题失效未修好。
 *    这是产品裁决，不是签核结论；不宣称命中、召回、误判、可用性任何一项。
 *
 * 🔴 「仅供本人资料检索」这句没有照抄：实现的 ① 自有题库 / ② library_docs 确实按
 *    `user_id` 隔离，但 ③ 公共资料库（不传 userId，所有登录用户一致）
 *    是运营者配置的内容。照抄 B 原案那句就是虚假陈述 ⇒ 常驻声明如实写检索范围。
 *    ✅ 2026-11-14 思傅复核「两处待复核照办」⇒ 维持如实口径，本项已确认、不再待复核。
 */
const KB_SEARCH_ENABLED = true

/**
 * 按 B 的「常驻声明」：不挂在结果卡片上，而是只要入口存在就常驻，
 * 保证「先给声明、后给内容」，也保证没搜到任何东西时用户仍看得到口径。
 *
 * 口径依据（思傅 2026-11-14）：「用户自己输入的答案是其认为的确定答案，无疑虑」。
 * ⇒ 检索结果只是参考资料，不评判、不核对、不暗示用户怀疑自己录入的答案。
 */
const KB_SEARCH_NOTICE =
  '资料库检索只提供参考资料，不判定你录入的答案。你自己录入的答案就是确定答案，不需要核对，也不用存疑。检索范围包括你自己录入的内容和本小程序资料库里的资料。'

/**
 * 题目答案编辑区（思傅 2026-10-21）
 *
 * 设计依据见「题目答案功能-设计方案.md」：
 *  - 答案支持 **图片 / 文档 / 文本** 三类；
 *  - 图片可裁剪（复用 ImageEditor 的 cropOnly）；
 *  - **答案与题目一一对应**：答案内嵌在题目 content 里，且所有写入都按 `item.id`
 *    定位，编辑器顶部常驻「答案将存入：…」目标锚，杜绝裁给错的题。
 *  - 「联网搜答案」的结果**不自动入库**，必须用户点「采纳」（安全阀）。
 */

/**
 * P-018 / D-021：把「题干 + 原位图」拼成 rich-text 的 HTML 串。
 *
 * 为什么不用「`<Text>` 里塞 `<Image>`」：微信 `<text>` 只认嵌套 text，image 会被丢弃，
 * 公式只能另起一行，题干被切得支离破碎。rich-text 的 img 才能真正行内混排，
 * 公式才会落在句子里原来的位置。
 *
 * 🔴 只做展示：偏移越界 / 图缺失就退化成纯文本，不猜位置、不拿别的题的图顶替。
 */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '<br/>')
}

/** 单张原位图的 img 标签：行内公式按行高缩放，几何图独占一行。 */
function inlineImgTag(f: InlineFigure): string {
  const src = (f.url || '').replace(/"/g, '%22').replace(/\s/g, '')
  if (!src) return ''
  const w = Number(f.width) || 0
  const h = Number(f.height) || 0
  if (f.kind === 'figure') {
    return `<img src="${src}" style="display:block;max-width:100%;margin:8px 0;" />`
  }
  // 行内公式：高度归一到正文行高附近（16px），再受最宽 150px 约束，等比例缩放
  const s = Math.min(w > 0 ? 150 / w : 1, h > 0 ? 16 / h : 1, 1)
  const dw = Math.max(6, Math.round(w * s))
  const dh = Math.max(6, Math.round(h * s))
  return `<img src="${src}" style="width:${dw}px;height:${dh}px;vertical-align:middle;margin:0 1px;" />`
}

/**
 * @param limit 收起态只渲染前 N 个字符（与原 220 字摘要一致），图也只保留落在范围内的
 */
function stemHtml(stem: string, figures: InlineFigure[] | undefined, limit: number): string {
  const cut = Math.max(0, Math.min(limit, stem.length))
  const list = (figures || [])
    .filter((f) => Number.isFinite(f.charOffset) && f.charOffset >= 0 && f.charOffset <= cut)
    .slice()
    .sort((a, b) => a.charOffset - b.charOffset)
  if (list.length === 0) return escapeHtml(stem.slice(0, cut))
  const parts: string[] = []
  let last = 0
  for (const f of list) {
    const off = Math.max(last, f.charOffset)
    if (off > last) parts.push(escapeHtml(stem.slice(last, off)))
    parts.push(inlineImgTag(f))
    last = off
  }
  if (last < cut) parts.push(escapeHtml(stem.slice(last, cut)))
  return parts.join('')
}

interface Props {
  item: TimelineItem
  /** 保存成功后回调（用于刷新页面 state / 列表） */
  onSaved?: (item: TimelineItem) => void
  /**
   * 不渲染内置的答案输入框与符号栏（思傅 2026-10-26）：
   * 详情页把「正确答案 + 详细解题过程」合并成一个编辑框，由页面统管（底部「保存修改」
   * 一次写入 answer 与 solution）；本组件只留附件 / 搜题能力，避免两个框各有一套
   * 未提交的编辑态导致「点了保存却没存上」。
   */
  hideTextBox?: boolean
  /** 采纳搜题/AI 结果后回传文本，供调用方刷新自己的合并编辑框 */
  onAdopt?: (answer: string, solution: string) => void
}

/** 答案将存入的目标锚：优先题号标签，否则题干前 16 字（item 为空时返回「本题」，绝不抛） */
function targetLabel(item: TimelineItem | null | undefined): string {
  const c = item?.content || {}
  const label = c.question_label || ''
  if (label) return label
  const q = (c.question || item?.title || '').trim()
  return q ? `${q.slice(0, 16)}${q.length > 16 ? '…' : ''}` : '本题'
}

function newId(): string {
  return `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/**
 * 从题目里抠出可用于「按题号定位」的数字题号（D-085）。
 *
 * 优先级：`question_label`（文档导入/切题时写入的印刷题号，如「预习案·Ⅱ 18」）>
 * 题干里的「第N题」> 行首「3.」「3．」。都取不到就返回空串——**不猜**，
 * 面板上直接不显示定位按钮，用户仍可用缩略图手工选页。
 */
function pickQuestionNo(item: TimelineItem | null | undefined): string {
  const label = (item?.content?.question_label || '').trim()
  const fromLabel = label.match(/\d+/)
  if (fromLabel) return fromLabel[0]
  const text = `${item?.content?.question || ''}\n${item?.content?.stem || ''}`
  const byDi = text.match(/第\s*(\d+)\s*题/)
  if (byDi && byDi[1]) return byDi[1]
  const byLine = text.match(/(?:^|\n)\s*(\d{1,3})\s*[.．、]/)
  return byLine && byLine[1] ? byLine[1] : ''
}

export default function AnswerEditor({ item, onSaved, hideTextBox, onAdopt }: Props) {
  // ⚠️ item 可能为 null（调用方未等数据到位就挂载时会走到）——全部可选链，
  //    保证永不因空 item 崩渲染（2026-10-22 详情页打不开的直接崩溃点）。
  const [text, setText] = useState(item?.content?.answer || '')
  const [atts, setAtts] = useState<AnswerAttachment[]>(item?.content?.answer_attachments || [])
  // 答案框光标（思傅 2026-10-26）：位置只在 ref 里跟踪，程序化插入符号时才一次性定位，
  // 否则每次输入都改 cursor 属性会把光标拽到末尾（详见 utils/use-caret.ts）
  const caret = useCaret()
  // 答案区两种模式（思傅 2026-10-23：源码用户看不懂也编辑不了，编辑界面不能出现 \frac 这类命令）：
  //   view = 渲染态，显示数学式（默认，有答案时）
  //   edit = 编辑态，Textarea 里放的是**可读形式**（1/2、√3、x²、∠ABC、→a），
  //          进入编辑时才把库存 LaTeX 转成可读形式，保存时再转回 LaTeX 入库。
  //          text 始终保存库里的 LaTeX（唯一真相），editing 才是编辑中的可读文本。
  const [mode, setMode] = useState<'view' | 'edit'>(() =>
    (item?.content?.answer || '').trim() ? 'view' : 'edit',
  )
  const [editing, setEditing] = useState('')
  /**
   * 输入中的实时文本（思傅 2026-10-31 第十轮，见 工程教训录 L29）
   *
   * 打字时**不能 setState**：Taro 对表单元素无条件把 value 塞进 setData
   * （`react.esm.js:372` `isFormElement && i === 'value'`），而微信 textarea 是原生组件，
   * 页面 setData 时按 value 重新应用文本、光标落末尾。⇒ 边打边 setState = 边打边把
   * 光标甩到结尾。所以实时文本只放 ref，失焦/程序化写入（插符号、采纳搜题）时才同步进 state。
   */
  const editingRef = useRef('')
  const [saving, setSaving] = useState(false)
  // 当前正在进行的解题模式（null=空闲）：'kb' 资料库搜题（唯一入口）；'search'/'ai' 仅后端保留通道
  const [searching, setSearching] = useState<'search' | 'kb' | 'ai' | null>(null)
  /**
   * 卸载探针（GK-23-19）：联网搜题/AI 解题最长 270s，用户收起面板或返回上一页后
   * 轮询若不停，既白烧后端配额，又会在已卸载组件上 setState。
   */
  const unmountedRef = useRef(false)
  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
    }
  }, [])
  const [candidate, setCandidate] = useState<AnswerSearchResult | null>(null)
  // P-015 / D-018：参考例题默认折叠，点「展开」才显示完整题目与解题过程
  const [expandedRefs, setExpandedRefs] = useState<Record<number, boolean>>({})
  // 裁剪：进入编辑器前先记住目标，确认后写回**同一条** item
  const [cropSrc, setCropSrc] = useState('')
  /**
   * D-084：连续裁同一张资料库图时 setCropSrc 会被 React 合并成「值没变」，
   * 裁剪器不走重置 effect，残留上一次的框。每次打开都换 key 强制重建会话态。
   */
  const cropSeqRef = useRef(0)
  /** 按题号命中时预置的裁剪框（归一化）；null = 整页起框 */
  const [cropRect, setCropRect] = useState<Rect01 | null>(null)
  const openCrop = (src: string, rect?: Rect01 | null) => {
    cropSeqRef.current += 1
    setCropRect(rect || null)
    setCropSrc(src)
  }
  /**
   * D-085：资料库 PDF 的「页缩略图会话」。非空即面板打开。
   * 裁完一页后自动回到这里，用户接着选下一页 —— 不再重复「添加文件 → 选第几页」。
   */
  /** D-087：记住源文件 URL 与总页数，才能按 start_page 增量加载第 11 页以后 */
  interface PdfSession { docName: string; url: string; total: number; pages: PdfPageItem[] }
  const [pdfPages, setPdfPages] = useState<PdfSession | null>(null)
  /** 会话缓存：裁剪器关闭后要能回到同一个 PDF 的页列表 */
  const cropFromPdfRef = useRef<PdfSession | null>(null)
  const [loadingMorePages, setLoadingMorePages] = useState(false)
  const [pageHits, setPageHits] = useState<Record<number, PdfPageHit>>({})
  const [locating, setLocating] = useState(false)
  const [locateHint, setLocateHint] = useState('')
  /** 关面板/选页时中止逐页 OCR 循环（别在后台白烧 10 页的识别配额） */
  const locateCancelRef = useRef(false)
  /** 本次 PDF 会话已经加入答案的页数（提示可继续选） */
  const [addedFromPdf, setAddedFromPdf] = useState(0)
  const [pickerOpen, setPickerOpen] = useState(false)

  const label = targetLabel(item)
  /** D-085：可用于「按题号定位」的数字题号；空串 = 面板上不显示该按钮（不猜） */
  const questionNo = pickQuestionNo(item)

  /**
   * 写库：附件 / 来源**一次调用**提交（后端按 content 字段合并，不会清掉题干）。
   *
   * ⚠️ 只提交附件，**绝不带 answer**（思傅 2026-10-26 修「答案存不上」）：
   * 旧实现在加/删附件时把组件里的 `text` 一起写回，而此时 `text` 还是进编辑态前的旧值
   * ——用户刚在框里改的答案会被自己加的一张图片覆盖掉，随后「保存修改」写进去的也是旧内容。
   */
  const persistAtts = async (nextAtts: AnswerAttachment[]) => {
    setSaving(true)
    try {
      const updated = await saveAnswer(item.id, {
        attachments: nextAtts,
        source: nextAtts.length ? 'manual' : (item.content?.answer_source || 'manual'),
        refs: item.content?.answer_refs,
      })
      onSaved?.(updated)
    } catch (e) {
      console.error('保存答案失败', e)
      Taro.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      setSaving(false)
    }
  }

  /** 写库：文本（编辑态走可读形式→LaTeX；预览态直接存库存 LaTeX）。不传 solution，见上 */
  const persistText = async (nextText: string) => {
    setSaving(true)
    try {
      const updated = await saveAnswer(item.id, {
        answer: nextText,
        attachments: atts,
        source: atts.length ? 'manual' : (item.content?.answer_source || 'manual'),
        refs: item.content?.answer_refs,
      })
      onSaved?.(updated)
    } catch (e) {
      console.error('保存答案失败', e)
      Taro.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      setSaving(false)
    }
  }

  /** 保存答案文本：编辑态走可读形式→LaTeX 转换，预览态直接存 */
  const saveText = () => {
    if (mode === 'edit') {
      void saveEditing()
    } else {
      void persistText(text)
    }
  }

  /** 进入编辑：把库存 LaTeX 转成用户认识的可读形式——绝不是给用户看源码 */
  const startEdit = () => {
    const readable = latexToReadable(text)
    editingRef.current = readable
    setEditing(readable)
    setMode('edit')
  }

  /** 保存并回到预览：可读形式 → LaTeX 入库 */
  const saveEditing = async () => {
    const latex = readableToLatex(editingRef.current)
    setText(latex)
    setMode('view')
    await persistText(latex)
  }

  /**
   * 数学符号/模板插入答案框：片段里的 U+0001 为光标停留位（D-240，解析与符号栏共用）。
   * 在预览态点符号面板会自动进入编辑态（先把已有内容转成可读形式再插入）。
   */
  const insertAnswerSymbol = (snippet: string) => {
    // 延迟一拍：点 chip 会先让 textarea 失焦，带真实 cursor 的 blur 往往晚于
    // chip 的 tap 回调 ⇒ 抢在 blur 前插入会用到上一次打字的光标（思傅 2026-10-29）
    setTimeout(() => {
      const cur = mode === 'edit' ? editingRef.current : latexToReadable(text)
      const pos = caret.position(cur.length)
      const { plain, caretOffset } = parseSymbolSnippet(snippet)
      const next = cur.slice(0, pos) + plain + cur.slice(pos)
      editingRef.current = next
      setEditing(next)
      if (mode !== 'edit') setMode('edit')
      caret.request(pos + caretOffset, next)
      // 插入后把输入态还回去，否则每插一个符号都要再点一次输入框（思傅 2026-10-29）
      caret.refocus()
    }, 60)
  }

  const addAttachment = async (a: AnswerAttachment) => {
    const next = [...atts, a]
    setAtts(next)
    await persistAtts(next)
  }

  const removeAttachment = async (id: string) => {
    const next = atts.filter((x) => x.id !== id)
    setAtts(next)
    await persistAtts(next)
  }

  /**
   * 把答案里的图片**转存到题目原图**（思傅 2026-11-27）。
   *
   * 场景：识别时把「题目里的几何图」误传到答案区（11.17 数学16 菱形ABCD 就是这样）。
   * 以前只能删掉再重新上传 —— 重传生成新 blob、丢原图，题目原图还空着。
   * 这里原地搬家：一次请求同时写 question_images（追加）与 answer_attachments（移除），
   * 不做「先删后加」，中途失败也不会两边都没有。
   */
  const moveAttachmentToQuestion = async (a: AnswerAttachment) => {
    const key = (a as AnswerAttachment & { file_key?: string }).file_key
    if (!item || !key) {
      Taro.showToast({ title: '这张图没有可复用的原图，请重新上传', icon: 'none' })
      return
    }
    const qKeys = item.content?.question_images || []
    if (qKeys.includes(key)) {
      Taro.showToast({ title: '题目原图里已经有这张了', icon: 'none' })
      return
    }
    const nextAtts = atts.filter((x) => x.id !== a.id)
    try {
      const updated = await updateQuestion(item.id, {
        question_images: [...qKeys, key],
        answer_attachments: nextAtts,
      })
      setAtts(nextAtts)
      Taro.showToast({ title: '已转到题目原图', icon: 'success' })
      onSaved?.(updated)
    } catch (e) {
      console.error('转存到题目失败', e)
      Taro.showToast({ title: e instanceof Error ? e.message : '转存失败，请重试', icon: 'none' })
    }
  }

  // ---------- 图片：拍照/相册 → 裁剪 → 上传 ----------
  const pickImage = async () => {
    // D-310 / P0-4：闸门/选图/取证统一在 @/lib/image-pick；
    // 答案图不打印 ⇒ 显式沿用压缩档（原 chooseMedia 不传 sizeType 的实际结果，D-202 实测）
    const picked = await pickImages({
      action: '选择图片',
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['camera', 'album'],
      track: 'other',
      logTag: 'answer-editor/pick',
    })
    const p = picked?.files[0]?.path
    if (p) openCrop(p)
  }

  const handleCropConfirm = async (tempPath: string | CropUploaded) => {
    setCropSrc('')
    Taro.showLoading({ title: '上传中' })
    try {
      // P-032 / D-310：归一规则收口到 @/lib/replace-image（CropUploaded 复用 key；仅本地路径才 attach 上传）
      const up = await resolveCropResult(tempPath, 'attach')
      await addAttachment({
        id: newId(),
        type: 'image',
        file_key: up.key,
        thumb_key: up.thumb_key,
        // ⭐ D-084：后端只在详情列表补签名 URL，update 返回不带。少了这两个值，
        // 当前会话里新附件会退化成「资料」占位且点不开（预览依赖 src）。
        url: up.url,
        thumb_url: up.thumb_url,
        source: 'manual',
        created_at: new Date().toISOString(),
      })
      // D-086：先关 loading 再弹 toast。反过来的话 showToast 会顶掉 loading 实例，
      // 随后的 hideLoading 找不到目标 ⇒ 真机报 `hideLoading:fail:toast can't be found`。
      hideLoadingSafe()
      Taro.showToast({ title: '已加入答案', icon: 'success' })
      /**
       * D-085：从 PDF 页列表进来的裁剪，裁完**自动回到页列表**继续选下一页。
       * 答案跨 2~3 页时不用再走一遍「添加文件 → 选第几页」。
       */
      const back = cropFromPdfRef.current
      if (back) {
        setAddedFromPdf((n) => n + 1)
        setPdfPages(back)
      }
    } catch (e) {
      console.error('答案图片上传失败', e)
      hideLoadingSafe()
      Taro.showToast({ title: '上传失败', icon: 'none' })
    } finally {
      hideLoadingSafe()
    }
  }

  /**
   * D-082：已存题目「加入答案」也能从文件/图片裁剪。
   *  - 图片：直接进裁剪器（本地临时路径或资料库云端 URL 都支持）；
   *  - PDF：先出页图，多页让用户选页，再进裁剪器；
   *  - Word/TXT：没有页图，明确告知，不静默当成图片。
   * 裁剪结果仍走 handleCropConfirm → attach 上传 → 答案附件，不建新条目。
   */
  const openCroppableSource = async (url: string, kind: 'image' | 'pdf' | 'other', name?: string) => {
    if (!url) {
      Taro.showToast({ title: '这个文件没有可用链接', icon: 'none' })
      return
    }
    if (kind === 'image') {
      openCrop(url)
      return
    }
    if (kind !== 'pdf') {
      Taro.showToast({ title: 'Word/TXT 没有页图，请另存为 PDF 或图片', icon: 'none', duration: 2500 })
      return
    }
    Taro.showLoading({ title: '正在生成页图…', mask: true })
    let pages: PdfPageItem[] = []
    let totalPages = 0
    try {
      const r = await fetchDocPages(url, 10, 0)
      if (!r.pages.length) throw new Error('没有渲染出页图')
      // D-086：页码已在 fetchDocPages 里统一成 1 基，这里不再用 `|| i + 1`
      // 兜底——0 是假值，旧写法会把第 1、2 页都显示成「第 1 页」。
      pages = r.pages.map((p) => ({ index: p.index, url: p.url }))
      totalPages = Math.max(r.page_count || pages.length, pages.length)
    } catch (e) {
      console.error('答案 PDF 页图生成失败', e)
      Taro.showToast({
        title: e instanceof Error ? e.message.slice(0, 30) : '生成页图失败',
        icon: 'none',
      })
      return
    } finally {
      // 先关 mask loading 再开面板（真机上 loading 与浮层叠加会吞掉点击）
      hideLoadingSafe()
    }
    /**
     * ⭐ 思傅 2026-11-18（D-085）：不再用 showActionSheet 列页码。
     * 答案常跨 2~3 页，纯文字页码只能靠猜；一屏缩略图能直接看到内容在哪页，
     * 且裁完自动回到本列表继续选 —— 不必重复「添加文件 → 选页」。
     */
    const session: PdfSession = { docName: name || 'PDF 资料', url, total: totalPages, pages }
    setPageHits({})
    setAddedFromPdf(0)
    if (pages.length === 1) {
      // 单页没有“选页”的意义，直接进裁剪；但仍记住会话，取消后可回到列表
      cropFromPdfRef.current = session
      openCrop(pages[0].url)
      return
    }
    setPdfPages(session)
  }

  /**
   * D-087：加载第 11 页及以后。后端按 start_page 只渲染增量页，不重复前 10 页；
   * 已加载的缩略图、命中徽标与「已加入 N 张」全部保留，只在尾部追加。
   */
  const loadMorePdfPages = async () => {
    const s = pdfPages
    if (!s || loadingMorePages || s.pages.length >= s.total) return
    // 页码在 fetchDocPages 已归一成 1 基：最大已载页码 = 下一批的 0 基起点
    const start = s.pages.reduce((m, p) => Math.max(m, p.index), 0)
    setLoadingMorePages(true)
    try {
      const r = await fetchDocPages(s.url, 10, start)
      const seen = new Set(s.pages.map((p) => p.index))
      const added = r.pages
        .filter((p) => !seen.has(p.index))
        .map((p) => ({ index: p.index, url: p.url }))
      const merged: PdfSession = {
        ...s,
        total: Math.max(s.total, r.page_count),
        pages: [...s.pages, ...added],
      }
      setPdfPages(merged)
      cropFromPdfRef.current = merged
      if (!added.length) Taro.showToast({ title: '没有更多页了', icon: 'none' })
    } catch (e) {
      console.error('加载后续页失败', e)
      Taro.showToast({ title: '后续页加载失败，请重试', icon: 'none' })
    } finally {
      setLoadingMorePages(false)
    }
  }

  /** D-085：点缩略图 → 记住会话、关面板、带命中框进裁剪 */
  const handlePickPdfPage = (page: PdfPageItem, rect: PdfPageHit['rect']) => {
    locateCancelRef.current = true
    cropFromPdfRef.current = pdfPages
    setPdfPages(null)
    openCrop(page.url, rect)
  }

  /**
   * D-085「按题号定位」：逐页跑快速 OCR，再用 P-031 的纯函数找题号。
   *
   * 为什么是手动触发而不是默认跑：每页 fast OCR 1~3s，最多 10 页 ⇒ 最坏 30s，
   * 不该让「只想随便选一页」的用户白等。命中即停，命中页带预置框。
   * OCR 失败/找不到题号都不改任何东西（fail-closed），缩略图仍是兜底通道。
   */
  const locateAnswerPage = async () => {
    const session = pdfPages
    const no = Number(questionNo)
    if (!session || !Number.isFinite(no) || no <= 0 || locating) return
    setLocating(true)
    locateCancelRef.current = false
    try {
      // 连续 OCR 多页，先把侧车烘热，别让冷启动 15s 叠在第一页上
      await warmupQuiet()
      for (let i = 0; i < session.pages.length; i += 1) {
        if (locateCancelRef.current) return
        const p = session.pages[i]
        setLocateHint(`正在识别第 ${i + 1}/${session.pages.length} 页…`)
        try {
          const r = await ocrPage(p.url, 'fast', { rectify: false })
          if (!r.page_text || !r.page_text.length) continue
          const hit = locateQuestions(r.page_text, r.page.w, r.page.h, [no])[0]
          if (!hit || !hit.located) continue
          const rect = hit.answerRect || hit.stemRect
          setPageHits((prev) => ({ ...prev, [p.index]: { label: `第 ${no} 题`, rect } }))
          Taro.showToast({
            title: hit.answerRect
              ? `第 ${no} 题解答在第 ${p.index} 页，点该页直接裁`
              : `第 ${no} 题在第 ${p.index} 页（没找到解答标记，已框题目区）`,
            icon: 'none',
            duration: 2800,
          })
          return
        } catch (e) {
          // 单页失败不终止：PDF 页图里可能有空页/纯图页
          console.warn(`[答案页定位] 第 ${p.index} 页识别失败，继续下一页`, e)
          continue
        }
      }
      Taro.showToast({
        title: `前 ${session.pages.length} 页没找到第 ${no} 题，可点缩略图手工框`,
        icon: 'none',
        duration: 2800,
      })
    } finally {
      setLocating(false)
      setLocateHint('')
    }
  }

  /** D-082：资料库里选图片/PDF → 裁剪成答案图；其它格式仍走「整份加入」 */
  const handlePickLibraryForCrop = async (d: {
    id: string; name: string; file_key: string; url?: string; mime_type?: string | null
  }) => {
    setPickerOpen(false)
    const mime = d.mime_type || ''
    const kind: 'image' | 'pdf' | 'other' =
      /^image\//i.test(mime) || /\.(png|jpe?g|webp|bmp|gif)$/i.test(d.name || '')
        ? 'image'
        : /\.pdf$/i.test(d.name) || /pdf$/i.test(mime)
          ? 'pdf'
          : 'other'
    await openCroppableSource(d.url || '', kind, d.name)
  }

  // ---------- 文档：会话选文件 → 上传 ----------
  const pickDoc = async () => {
    // GK-23-24：监护人同意（业务）→ 平台授权（基础库），两道闸门都要过
    if (!(await guardPolicy('选择文件'))) return
    if (!(await guardPrivacy('选择文件'))) return
    try {
      const res = await Taro.chooseMessageFile({ count: 1 })
      const f = res.tempFiles?.[0]
      if (!f?.path) return
      // D-082：图片/PDF 走「选页/选图 → 裁剪 → 答案图」；其余格式维持整份附加。
      const isImage = f.type === 'image' || /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name || '')
      const isPdf = /\.pdf$/i.test(f.name || '')
      if (isImage) {
        setCropSrc(f.path)
        return
      }
      if (isPdf) {
        // 只在这一层关掉「上传中」loading 后才交给 openCroppableSource：
        // 后者自己会开「正在生成页图」loading，且之后要开页缩略图面板——
        // 两个 mask loading 叠加会让真机上的浮层点不动。
        let fileUrl = ''
        Taro.showLoading({ title: '上传中…', mask: true })
        try {
          const up = await uploadFile(f.path, { purpose: 'temp' })
          fileUrl = up.url
        } finally {
          hideLoadingSafe()
        }
        await openCroppableSource(fileUrl, 'pdf', f.name || '本地 PDF')
        return
      }
      Taro.showLoading({ title: '上传中' })
      const up = await uploadFile(f.path, { purpose: 'attach' })
      await addAttachment({
        id: newId(),
        type: 'doc',
        file_key: up.key,
        name: f.name || '附件',
        size: f.size,
        source: 'manual',
        created_at: new Date().toISOString(),
      })
      // D-086：先关 loading，再弹 toast（顺序反过来会触发 hideLoading:fail）
      hideLoadingSafe()
      Taro.showToast({ title: '已加入答案', icon: 'success' })
    } catch (e) {
      // 选择阶段就失败（含隐私未声明）与上传失败共用这个 catch：
      // 取消 → 静默；隐私未声明 → 明确提示；其余 → 按上传失败提示
      reportChooseFail(e, '选择文件', '上传失败，请重试')
    } finally {
      hideLoadingSafe()
    }
  }

  // ---------- 资料库 ----------
  const handlePickLibrary = async (doc: { id: string; name: string; file_key: string; url?: string; mime_type?: string | null; size_bytes?: number | null }) => {
    setPickerOpen(false)
    await addAttachment({
      id: newId(),
      type: (doc.mime_type || '').startsWith('image/') ? 'image' : 'doc',
      file_key: doc.file_key,
      // 图片类附件当前会话也要能直接看（D-084），文档仍显示文件名占位
      url: (doc.mime_type || '').startsWith('image/') ? doc.url : undefined,
      name: doc.name,
      size: doc.size_bytes ?? undefined,
      source: 'library',
      ref_id: doc.id,
      created_at: new Date().toISOString(),
    })
    Taro.showToast({ title: '已加入答案', icon: 'success' })
  }

  /**
   * D-130（思傅 2026-11-21）：合并「资料库」与「裁剪资料库」两个入口。
   *
   * 二者**来源完全相同**（同一个 MaterialPicker、同一份资料库），差别只在「选完之后做什么」：
   * ① 整份当附件；② 选页/选图裁成答案图。把「做什么」提前成两个并列按钮，等于让用户在
   * **还没看到文件**时先决定处理方式——而「裁剪」只对图片/PDF 有意义，Word/TXT 根本无页可裁。
   * 现在一个入口进去选，选完再按文件类型给动作：
   *   图片 / PDF → 问「整份加入 / 裁剪成答案图」；其它格式 → 直接整份加入（无从裁起，不问）。
   */
  const handlePickLibraryUnified = async (d: {
    id: string; name: string; file_key: string; url?: string; mime_type?: string | null; size_bytes?: number | null
  }) => {
    const mime = d.mime_type || ''
    const croppable =
      /^image\//i.test(mime) || /\.(png|jpe?g|webp|bmp|gif)$/i.test(d.name || '') || /\.pdf$/i.test(d.name || '') || /pdf$/i.test(mime)
    if (!croppable) {
      void handlePickLibrary(d)
      return
    }
    setPickerOpen(false)
    const r = await Taro.showActionSheet({
      itemList: ['整份加入答案（原件）', '裁剪成答案图（选页/选图）'],
    }).catch(() => null)
    if (!r) return
    if (r.tapIndex === 0) void handlePickLibrary(d)
    else void handlePickLibraryForCrop(d)
  }

  // ---------- 资料库搜题 / 保留通道（思傅 2026-10-23：通道彻底拆开，不再混为「联网搜答案」） ----------
  // 当前 UI 只渲染「资料库搜题」（kb，唯一用户入口）；search / ai 为后端保留通道，前端无入口
  // 资料库搜题 = 只检索自有题库 / 自有资料库 / 运营者公共资料库（D-060 移除外部知识库），不喂给 AI
  // 保留通道 search = 联网检索；ai = 模型推理（个人主体不开放，⛔ 称「三模式」）
  const handleSearch = async (searchMode: 'search' | 'kb' | 'ai') => {
    const searchLabel = searchMode === 'kb' ? '资料库检索' : '检索中'
    // R-合规-02：联网搜题 / AI 解题都往外部发内容，未开启时后端会 403 AI_DISABLED，
    // 这里先拦一次是为了给出「去哪开」的提示，而不是让用户撞一个看不懂的报错。
    //
    // ⚠️ kb（资料库检索）**不受 AI 开关约束**（思傅 2026-11-03）：它只去用户自己的
    //    公共资料库里找，不做 AI 生成，被「AI 与在线检索」连坐是误伤。
    //    题干会进入运营者公共资料库检索 ⇒ 仍需监护人已同意隐私政策（guardPolicy 兜这道）。
    if (searchMode === 'kb') {
      if (!(await guardPolicy('检索公共资料库'))) return
    } else if (!(await ensureAiSetting())) {
      Taro.showToast({ title: AI_DISABLED_HINT, icon: 'none' })
      return
    }
    setSearching(searchMode)
    setCandidate(null)
    // ⚠️ 这三条通道实测 60~135s（联网搜题最久），必须给等待反馈——
    //    否则用户看到的是一个没有任何变化的页面，只会认为「坏了」然后反复点。
    //    反复点又会撞上后端的并发闸门（429），观感更差。
    Taro.showLoading({ title: `${searchLabel}中…`, mask: true })
    let shownAt = 0
    // P-016 / D-019：微信下 showToast 与 showLoading 共用同一个实例，
    // try/catch 里先弹 toast、finally 立刻 hideLoading ⇒ 提示会被抢关，
    // 用户连「失败原因」都看不到。统一收进变量，等 hideLoading 之后再弹。
    let pendingToast = ''
    try {
      const res = await searchAnswer(item.id, false, searchMode, {
        onProgress: ({ waitedMs }) => {
          // 节流：每 10s 才换一次文案，避免频繁改 title 造成闪烁
          const sec = Math.round(waitedMs / 1000)
          if (sec >= shownAt + 10) {
            shownAt = sec
            Taro.showLoading({ title: `${searchLabel}中…已等待 ${sec}s`, mask: true })
          }
        },
        shouldAbort: () => unmountedRef.current,
      })
      setCandidate(res)
      // source='none' 的如实告知已由常驻结果卡片承载，不再依赖转瞬即逝的 toast
    } catch (e) {
      // 面板已卸载 ⇒ 不是失败，静默收尾（弹 toast 会出现在别的页面上）
      if (isJobAborted(e) || unmountedRef.current) return
      console.error(`${searchLabel}失败`, e)
      const msg = e instanceof Error ? e.message : ''
      pendingToast = msg.slice(0, 30) || `${searchLabel}失败，请稍后重试`
    } finally {
      hideLoadingSafe()
      setSearching(null)
      if (pendingToast) Taro.showToast({ title: pendingToast, icon: 'none', duration: 2500 })
    }
  }

  // P-015 / D-018：参考例题与原题答案并列，只作展示，不冒充本题答案
  const hasRefs = !!candidate && (candidate.references?.length ?? 0) > 0

  // P-006 / D-009：同主题资料不是这道题的答案，禁止写进题库。
  // 前端隐藏「采纳」按钮 + 保存前再拦一道（双保险），异常返回也拦得住。
  // 🔴 P-015：即使结构将来变化，只要带 references 就一律不给「采纳」。
  const canAdopt = !!candidate && candidate.match_level !== 'topic' && candidate.match_level !== 'none' && !hasRefs

  /**
   * D-055「两处待复核照办」②：用户自录的答案是其认为的确定答案 ⇒
   * 检索结果要写回答案字段时，绝不静默覆盖，必须先由用户显式确认。
   *
   * 判据取「当前编辑态文本 + 附件 + 已存 answer」任一非空：只看 item.content.answer
   * 会漏掉「刚录入、还没点保存」这一常见情形，那恰恰最容易被无声替换。
   */
  const hasOwnAnswer = !!(text.trim() || atts.length || item?.content?.answer?.trim())

  const handleAdopt = () => {
    if (!candidate) return
    if (!canAdopt) {
      Taro.showToast({ title: '非本题答案，不能采纳', icon: 'none' })
      return
    }
    // 没有自录答案时保持原来一步到位，不给新用户增加无谓点击
    if (!hasOwnAnswer) {
      void doAdopt()
      return
    }
    Taro.showModal({
      title: '这道题已有你录入的答案',
      content: '继续会把资料库里的解析写入，并替换你已录入的内容。仍要继续吗？',
      confirmText: '继续写入',
      cancelText: '先不替换',
      success: (r) => { if (r.confirm) void doAdopt() },
    })
  }

  const doAdopt = async () => {
    // 取局部快照：二次确认弹窗期间 candidate 可能已被「放弃」清空；
    // 同时让 TS 的 null narrowing 留在函数内，不依赖外层判断。
    const picked = candidate
    if (!picked) return
    setSaving(true)
    try {
      const updated = await saveAnswer(item.id, {
        answer: picked.answer,
        solution: picked.solution,
        attachments: atts,
        refs: picked.refs,
        // netdisk 命中运营者提供的公共资料库 ⇒ 记 library（与「从资料库插入」同源），
        // 不要落到 mixed：mixed 是「检索+手工混合」的意思，会造成来源统计失真
        source:
          picked.source === 'netdisk'
            ? 'library'
            : picked.source === 'search' || picked.source === 'kb'
              ? 'search'
              : 'mixed',
      })
      setText(picked.answer)
      setCandidate(null)
      // 采纳后回到预览态：立刻看到渲染后的数学式
      setMode('view')
      // 通知调用方刷新自己的编辑框（详情页把答案与解题过程合并成一个框了）
      onAdopt?.(picked.answer, picked.solution || '')
      onSaved?.(updated)
      Taro.showToast({ title: '已采纳', icon: 'success' })
    } catch (e) {
      console.error('采纳失败', e)
      Taro.showToast({ title: '采纳失败', icon: 'none' })
    } finally {
      setSaving(false)
    }
  }

  const btn = 'flex flex-row items-center gap-1 px-[10px] py-[6px] rounded-lg border border-border'

  return (
    <View className="mb-4">
      {/* 目标锚：常驻提示，防止把答案加错题 */}
      <View className="flex flex-row items-center justify-between mb-2">
        <Text className="block text-xs text-muted-foreground">{hideTextBox ? '答案附件 · 搜题' : '正确答案'}</Text>
        <Text className="block text-xs" style={{ color: BRAND_TEXT }}>
          答案将存入：{label}
        </Text>
      </View>

      {/* 详情页由页面统管「答案 + 解题过程」合并编辑框，这里不再重复渲染输入框 */}
      {hideTextBox ? null : (
        <>
          <MathSymbolBar
            onInsert={insertAnswerSymbol}
            preview={mode === 'view'}
            onTogglePreview={() => { if (mode === 'view') startEdit(); else void saveEditing() }}
          />
          {mode === 'view' ? (
            /* 预览态：把 LaTeX 渲染成数学式（不支持的语法自动回退源码）；点一下进入编辑 */
            <View
              className="w-full rounded-xl border border-border p-3"
              style={{ minHeight: 72, backgroundColor: '#fff' }}
              onClick={() => startEdit()}
            >
              {text.trim() ? (
                <MathText text={text} />
              ) : (
                <Text className="block text-sm text-muted-foreground">（暂无答案内容，点此输入）</Text>
              )}
            </View>
          ) : (
            <Textarea
              className="w-full rounded-xl border border-border p-3 text-sm"
              style={{ minHeight: 72, backgroundColor: '#fff' }}
              // 与 ui/textarea 保持同一套手机输入手感（思傅 2026-10-31）：
              // 光标离键盘 24px、键盘上方留「完成」栏、键盘弹起时页面上推。
              // 这里不启用 autoHeight —— 它挂在底部弹层里，长高会和弹层高度打架。
              cursorSpacing={24}
              showConfirmBar
              adjustPosition
              placeholder="输入正确答案（1/2、√3、x² 等写法即可，或点上方符号面板）"
              value={editing}
              maxlength={-1}
              cursor={caret.cursor}
              focus={caret.focus}
              // ⚠️ 打字只写 ref，不 setState（否则每打一个字页面就 setData 一次，
              //    原生 textarea 按 value 重建文本、光标落末尾 —— 第十轮的根因）
              // ⚠️ 必须当场 setState：下发的 value 只有等于原生文本，微信才不动光标
              onInput={(e) => { setEditing(e.detail.value); editingRef.current = e.detail.value; caret.track(e.detail.cursor, e.detail.value) }}
              // 手指点选位置不产生 input 事件，靠 blur/focus 的 detail.cursor 补记
              // （否则符号会插到上一次打字处，思傅 2026-10-29）
              onBlur={(e) => {
                setEditing(editingRef.current)
                caret.blur((e.detail as { cursor?: number } | undefined)?.cursor)
              }}
              onFocus={(e) => caret.track((e.detail as { cursor?: number } | undefined)?.cursor)}
            />
          )}
        </>
      )}

      {/* 附件列表 */}
      {atts.length ? (
        <View className="flex flex-row flex-wrap gap-2 mt-2">
          {atts.map((a) => {
            const shown = (a as AnswerAttachment & { url?: string; thumb_url?: string })
            const src = shown.thumb_url || shown.url
            return (
              <View key={a.id} className="relative" style={{ width: 76 }}>
                <View className="w-full rounded-lg overflow-hidden border border-border" style={{ height: 76 }}>
                  {a.type === 'image' && src ? (
                    <TaroImage
                      src={src}
                      mode="aspectFill"
                      style={{ width: '100%', height: '100%' }}
                      onClick={() => Taro.previewImage({ urls: [src], current: src })}
                    />
                  ) : a.type === 'text' ? (
                    <View className="w-full h-full p-1 flex items-center justify-center bg-muted">
                      <Text className="block text-xs text-center">
                        {(a.text || '').slice(0, 20)}
                      </Text>
                    </View>
                  ) : (
                    <View className="w-full h-full flex flex-col items-center justify-center bg-muted">
                      <FileText size={18} color={INK} />
                      <Text className="block text-xs mt-1 px-1 text-center" numberOfLines={1}>
                        {a.name || '资料'}
                      </Text>
                    </View>
                  )}
                </View>
                <View
                  className="absolute"
                  style={{ right: -4, top: -4 }}
                  onClick={() => void removeAttachment(a.id)}
                >
                  <Trash2 size={14} color={DANGER} />
                </View>
                {/* 图片附件：一键转存到「题目原图」（思傅 2026-11-27）——
                    识别时把题面图误传到答案区很常见，以前只能删了重传。
                    只对 image 且带 file_key 的附件显示（其它类型没有可复用的原图）。 */}
                {a.type === 'image' && (a as AnswerAttachment & { file_key?: string }).file_key ? (
                  <View
                    className="absolute rounded-full"
                    style={{ left: -4, top: -4, backgroundColor: 'rgba(16,185,129,0.92)', padding: 3 }}
                    onClick={() => void moveAttachmentToQuestion(a)}
                  >
                    <ArrowUpLeft size={12} color="#fff" />
                  </View>
                ) : null}
              </View>
            )
          })}
        </View>
      ) : null}

      {/* 操作按钮 */}
      <View className="flex flex-row flex-wrap gap-2 mt-2">
        <View className={btn} onClick={() => void pickImage()}>
          <Plus size={12} color={INK} />
          <Text className="block text-xs">图片</Text>
          <Crop size={10} color="#9A948A" />
        </View>
        <View className={btn} onClick={() => void pickDoc()}>
          <Plus size={12} color={INK} />
          <Text className="block text-xs">文件</Text>
        </View>
        {/* D-130：原「资料库」「裁剪资料库」两个入口合并为这一个（来源相同，差别只在选完之后
            整份加入还是裁剪成答案图，见 handlePickLibraryUnified）。 */}
        <View className={btn} onClick={() => setPickerOpen(true)}>
          <FileText size={12} color={INK} />
          <Text className="block text-xs">资料库</Text>
        </View>
        {/* 资料库搜题：只查运营者提供的公共资料库（文件名/路径 + 资料正文双通道），D-060 已移除外部知识库；
            全程只检索、不生成内容、不喂给 AI。
            ⚠️ 不走联网/大模型链路（思傅 2026-11-03 反馈「从我的资料库搜答案没了」）：
            它是纯检索，与 AI 解题不是一回事，被一起收起属于误伤。 */}
        {KB_SEARCH_ENABLED && (
          <View className={btn} onClick={() => { if (!searching) void handleSearch('kb') }}>
            <BookOpen size={12} color={INK} />
            <Text className="block text-xs">{searching === 'kb' ? '检索中…' : '资料库搜题'}</Text>
          </View>
        )}
        {/* 🔴 原「联网搜题 / AI 解题」两个入口已整块移除（思傅 2026-11-14）：
            个人主体不开放 AI 外发，且本版 AI 助手对用户不可用。留着入口或相关描述
            会指向一个不存在的服务，也会让审核按「提供 AI 服务」要求补类目。
            上面的「资料库搜题」是纯检索，按 B 保留，不受影响。 */}
        {/* 保存：仅编辑态需要（预览态内容即已入库内容；附件操作都是即时保存） */}
        {mode === 'edit' ? (
          <View
            className="flex flex-row items-center gap-1 px-3 py-1 rounded-lg"
            style={{ backgroundColor: saving ? '#E8E2D9' : BRAND }}
            onClick={() => { if (!saving) saveText() }}
          >
            <Text className="block text-xs" style={{ color: BRAND_FOREGROUND }}>{saving ? '保存中' : '保存'}</Text>
          </View>
        ) : null}
      </View>

      {/* D-055 按 B：常驻声明。与结果无关，入口在就常驻；不折叠、不自动消失、
          也不等「点了搜题」才出现 —— 否则就是先给内容、后给声明。 */}
      {KB_SEARCH_ENABLED ? (
        <View className="mt-2 rounded-lg p-2" style={{ backgroundColor: 'rgba(11,122,85,0.04)' }}>
          <Text className="block text-sm" style={{ color: '#6B655C', lineHeight: '1.6' }}>
            {KB_SEARCH_NOTICE}
          </Text>
        </View>
      ) : null}

      {/* 搜到的候选答案：必须「采纳」才入库。
          🔴 P-016 / D-019：source='none' 也要渲染 —— 旧实现把「没找到 / 请单独录入小题」
          只塞进一个转瞬即逝的 toast，用户观感就是「点了资料库搜题什么都没有」。
          如实告知必须常驻（GK-SRS-20a M11：告知不是拦截）。 */}
      {candidate ? (
        <View className="mt-3 rounded-xl border p-3" style={{ borderColor: candidate.verified ? 'rgba(16, 185, 129, 0.25)' : '#E8A33D', backgroundColor: candidate.verified ? 'rgba(16, 185, 129, 0.08)' : 'rgba(232,163,61,0.08)' }}>
          <View className="flex flex-row items-center justify-between mb-1">
            <Text className="block text-xs font-semibold" style={{ color: candidate.source === 'llm' ? '#B4761F' : BRAND_TEXT }}>
              {candidate.source === 'none'
                ? '这次没有可用结果'
                : candidate.source === 'search'
                  ? `网络检索结果（${candidate.refs.length} 条来源）`
                  : candidate.source === 'netdisk' || candidate.source === 'kb'
                  // P-006 / D-009：按原题判定分档，netdisk 与 kb 一视同仁——
                  // 语义相近的命中也可能只是同专题不同题，不得无条件叫「资料库检索结果」。
                  // 未带 match_level 的旧契约仍走原文案，避免老结果显示成「没找到」。
                  ? hasRefs
                    ? '没找到原题答案 · 以下是解题思路相近的例题'
                    : candidate.match_level === 'exact'
                      // D-055：不叫「参考答案」——那会把资料库内容摆到与用户自录答案
                      // 对立的位置。改中性表述：只是资料库里有这道题的解析。
                      ? '资料库里有这道题的解析'
                      : candidate.match_level === 'topic'
                        ? '没找到这道题的答案，以下是同主题资料'
                        : `资料库检索结果（${candidate.refs.length} 条）`
                  : candidate.source === 'llm'
                    // 显式标识「AI 生成」：《人工智能生成合成内容标识办法》要求
                    // 面向公众提供的 AI 生成内容须在界面上可识别。原文案只写
                    // 「AI 推理结果」，未落到「生成内容」这一法定表述。
                    ? 'AI 生成内容（未联网核实，仅供参考）'
                    : '结果'}
            </Text>
            <X size={14} color="#9A948A" onClick={() => setCandidate(null)} />
          </View>
          {/* P-016 / D-019：如实告知常驻且排在最前。source='none' 时这是卡片里唯一的内容，
              不能只靠 toast；有参考例题时也让「请单独录入小题」先于任何学习内容。 */}
          {candidate.note ? (
            <View className="mb-2 rounded-lg p-2" style={{ backgroundColor: 'rgba(232,163,61,0.10)' }}>
              <Text className="block text-sm" style={{ color: '#8A5A12' }}>{candidate.note}</Text>
            </View>
          ) : null}
          {/* D-133 明示状态：没匹配到时说清边界，别让「图片/扫描件没有文字层」被当成检索坏了。
              只在无参考例题时补这句；有例题时上面已给结果，不再叠一条解释。 */}
          {!hasRefs ? (
            <View className="mb-2 rounded-lg p-2" style={{ backgroundColor: 'rgba(232,163,61,0.06)' }}>
              <Text className="block text-xs" style={{ color: '#8A5A12' }}>
                检索只按名称和已抽取的文字匹配；图片、扫描件的内容没有文字，暂时无法按内容匹配。
              </Text>
            </View>
          ) : null}
          {/* P-015 / D-018：事先声明 —— 必须排在任何参考内容（以及本题 answer）之前渲染。
              服务端字段缺失时用前端逐字镜像兜底，绝不出现「先给内容、后给声明」。 */}
          {hasRefs ? (
            <View className="mb-2 rounded-lg p-2" style={{ borderColor: '#E8A33D', borderWidth: 1, backgroundColor: 'rgba(232,163,61,0.14)' }}>
              <Text className="block text-xs font-semibold mb-1" style={{ color: '#8A5A12' }}>事先声明</Text>
              <Text className="block text-xs" style={{ color: '#8A5A12' }}>
                {candidate?.reference_disclaimer || REFERENCE_DISCLAIMER}
              </Text>
            </View>
          ) : null}
          {/* P-028 / D-045：知识点讲解标签。只在有参考例题时挂载，不扩大面客范围；
              标签按用户当前题干字面匹配，只展示不排序，事先声明常驻且默认关。
              主检索 result 结构零改动 ⇒ 本功能不 bump CACHE_VERSION（D-049 因切分口径
              变更已把 v14 → v15，与本功能无关）。 */}
          {hasRefs ? (
            <CurriculumTags stem={item?.content?.question || item?.title || ''} />
          ) : null}
          {/* P-015 / D-018：参考例题。题目与解题过程均来自资料库里**同一道**原题，
              服务端同源配对、带来源位置；这里只展示，不写进本题答案、不提供采纳。 */}
          {hasRefs ? (
            <View className="mb-2">
              {candidate?.references?.map((r, i) => {
                const open = !!expandedRefs[i]
                const stemLimit = open ? r.stem.length : Math.min(220, r.stem.length)
                // P-018 / D-021：题干按原位图切段渲染（公式落回原句位置）
                const stemNodes = stemHtml(r.stem, r.inlineFigures, stemLimit) + (stemLimit < r.stem.length ? '…' : '')
                const inlineUrls = (r.inlineFigures || []).map((f) => f.url).filter(Boolean)
                const sol = open ? r.solution : r.solution.slice(0, 400) + (r.solution.length > 400 ? '…' : '')
                return (
                  <View
                    key={`${r.sourceId}-${r.objectIndex}-${i}`}
                    className="mb-2 rounded-lg border p-2"
                    style={{ borderColor: 'rgba(11,122,85,0.18)', backgroundColor: '#FFFFFF' }}
                  >
                    <Text className="block text-xs font-medium mb-1" style={{ color: '#8A5A12' }}>
                      注意：{REFERENCE_ITEM_HINT}
                    </Text>
                    <Text className="block text-xs font-semibold" style={{ color: BRAND_TEXT }}>例题 {i + 1} · 题目</Text>
                    {/* P-018 / D-021：题干 + 原位公式/图形。rich-text 才能让公式行内混排，
                        图缺失时 stemHtml 自然退化成纯文本，不猜位置。 */}
                    <RichText className="block text-sm mb-1" style={{ color: INK, lineHeight: '1.75' }} nodes={stemNodes} />
                    {inlineUrls.length > 0 ? (
                      <View
                        className="mb-1"
                        onClick={() => Taro.previewImage({ current: inlineUrls[0], urls: inlineUrls })}
                      >
                        <Text className="block text-xs" style={{ color: BRAND_TEXT }}>
                          看不清题干里的公式/图形？点这里放大（共 {inlineUrls.length} 张）
                        </Text>
                      </View>
                    ) : null}
                    {/* P-017 / D-020：原题快照（图形 + 公式）。没有就是没有图，绝不拿别的题顶替。
                        点击全屏放大；小程序 <Image> 不发头部 ⇒ URL 必须是公开可匿名 GET 的。 */}
                    {r.figureUrl ? (
                      <View className="mb-1">
                        <TaroImage
                          src={r.figureUrl}
                          mode="widthFix"
                          style={{
                            width: '100%',
                            borderRadius: '6px',
                            border: '1px solid rgba(11,122,85,0.18)',
                            backgroundColor: '#FFFFFF',
                          }}
                          onClick={() =>
                            Taro.previewImage({ current: r.figureUrl as string, urls: [r.figureUrl as string] })
                          }
                        />
                        <Text className="block text-xs text-muted-foreground mt-1">
                          上图是资料库原题的原样截取（含图形与公式），点一下可放大
                          {r.figurePage ? ` · 原文档第 ${r.figurePage} 页` : ''}
                        </Text>
                      </View>
                    ) : null}
                    <Text className="block text-xs font-semibold" style={{ color: BRAND_TEXT }}>解题过程</Text>
                    <Text className="block text-xs mb-1" style={{ color: INK }}>{sol}</Text>
                    <View onClick={() => setExpandedRefs((v) => ({ ...v, [i]: !v[i] }))}>
                      <Text className="block text-xs" style={{ color: BRAND_TEXT }}>
                        {open ? '收起' : '展开完整题目与解析'}
                      </Text>
                    </View>
                    <Text className="block text-xs text-muted-foreground mt-1">
                      来源：{r.sourceName || '运营者提供的公共资料库'} · {r.label ? `题号 ${r.label}` : `第 ${r.objectIndex + 1} 题`}
                    </Text>
                    <Text className="block text-xs text-muted-foreground">
                      思路相近的依据：{r.sharedSignals.join('、')}
                    </Text>
                  </View>
                )
              })}
            </View>
          ) : null}
          {/* 搜到的答案/解析常含 LaTeX，用 MathText 渲染成数学式（思傅 2026-10-22） */}
          {candidate.answer ? (
            <View className="mb-1">
              <MathText text={candidate.answer.slice(0, 300)} size={14} />
            </View>
          ) : null}
          {/* P-006：topic 的 solution 是文件名清单，不是解题过程，不在这里当正文渲染；
              下方「参考来源」区会把它列成可点开的列表 */}
          {candidate.solution && candidate.match_level !== 'topic' ? (
            <View className="mb-2">
              <MathText text={candidate.solution.slice(0, 200)} size={12} color="#7A736A" />
            </View>
          ) : null}
          {/* P3 / P-012 / D-015：来源卡片。只在 exact 展示 —— topic/none 一律不展示，
              否则等于给「没找到原题」的结果背书。只渲染已有的 source_location，
              不新增答案内容、不做自动跳题；「题干 A + 别人解析」的残余风险仍在，
              家长可按题号回原文查看（报告 §8.4 / §8.5 第 3 条）。 */}
          {candidate.match_level === 'exact' && candidate.source_location ? (
            <View className="mb-2 rounded-lg border p-2" style={{ borderColor: 'rgba(11,122,85,0.18)', backgroundColor: 'rgba(11,122,85,0.04)' }}>
              <Text className="block text-xs font-medium mb-1" style={{ color: BRAND_TEXT }} numberOfLines={2}>
                来源：{candidate.source_location.source_name || '运营者提供的公共资料库'}
              </Text>
              <Text className="block text-xs text-muted-foreground">
                {candidate.source_location.label
                  ? `题号 ${candidate.source_location.label}`
                  : `第 ${candidate.source_location.object_index + 1} 题`}
                {candidate.source_location.char_start >= 0
                  ? ` · 原文第 ${candidate.source_location.char_start}–${candidate.source_location.char_end} 字`
                  : ''}
              </Text>
              <Text className="block text-xs text-muted-foreground mt-1">
                可打开原文查看题目与解析
              </Text>
            </View>
          ) : null}
          {/* 参考来源：联网搜题的价值就在这——点一下复制链接去浏览器看原文；
              知识库条目没有外链，只列表展示 */}
          {candidate.refs.length ? (
            <View className="mb-2">
              <Text className="block text-xs text-muted-foreground mb-1">
                {candidate.match_level === 'topic'
                  ? '同主题资料'
                  : candidate.source === 'kb'
                    ? '相关知识库条目'
                    : candidate.source === 'netdisk'
                      ? '相关资料文件'
                      : '参考来源（点击复制链接）'}
              </Text>
              {candidate.refs.map((r, i) => (
                <View
                  key={`${r.url || r.title}-${i}`}
                  className="flex flex-row items-center mb-1"
                  onClick={() => {
                    if (!r.url) return // 知识库条目无外链
                    Taro.setClipboardData({ data: r.url })
                    Taro.showToast({ title: '链接已复制', icon: 'none' })
                  }}
                >
                  <Text className="block text-xs mr-1" style={{ color: BRAND_TEXT }}>{i + 1}.</Text>
                  <Text className="flex-1 block text-xs" style={{ color: BRAND_TEXT }} numberOfLines={1}>
                    {r.title || r.url}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          <View className="flex flex-row gap-2">
            {/* 🔴 P-006：topic 只找到同主题资料 ⇒ 不提供「采纳」，
                避免把别的题的解析写进本题答案（handleAdopt 里还有第二道拦截） */}
            {canAdopt ? (
              <View
                className="flex flex-row items-center gap-1 px-3 py-1 rounded-lg"
                style={{ backgroundColor: BRAND }}
                onClick={() => void handleAdopt()}
              >
                <Check size={12} color={BRAND_FOREGROUND} />
                <Text className="block text-xs" style={{ color: BRAND_FOREGROUND }}>采纳</Text>
              </View>
            ) : null}
            <View
              className="px-3 py-1 rounded-lg border border-border"
              onClick={() => setCandidate(null)}
            >
              <Text className="block text-xs text-muted-foreground">放弃</Text>
            </View>
          </View>
        </View>
      ) : null}

      {/* 裁剪编辑器：cropTargetLabel 明示目标，防止裁给错的题 */}
      <ImageEditor
        visible={!!cropSrc}
        src={cropSrc}
        cropKey={String(cropSeqRef.current)}
        // D-085：按题号命中时直接框住该题；未命中/手工选页则整页起框
        initialCrop={cropRect || undefined}
        cropOnly
        enableSaveToInbox={false}
        highResCrop
        confirmText="用作答案图"
        cropTargetLabel={`答案将存入：${label}`}
        onCancel={() => {
          setCropSrc('')
          // 从 PDF 页列表进来的 ⇒ 退回列表继续选，不逼用户重新选文件
          const back = cropFromPdfRef.current
          if (back) setPdfPages(back)
        }}
        onConfirm={(p) => void handleCropConfirm(p)}
        onConfirmUploaded={(r) => void handleCropConfirm(r)}
      />

      {/* D-085：PDF 页缩略图选择器（替代文字页码 ActionSheet） */}
      <PdfPagePicker
        visible={!!pdfPages}
        docName={pdfPages?.docName}
        pages={pdfPages?.pages || []}
        addedCount={addedFromPdf}
        totalPages={pdfPages?.total}
        loadingMore={loadingMorePages}
        onLoadMore={pdfPages && pdfPages.pages.length < pdfPages.total ? () => void loadMorePdfPages() : undefined}
        questionLabel={questionNo}
        locating={locating}
        locateHint={locateHint}
        hits={pageHits}
        onClose={() => {
          locateCancelRef.current = true
          setPdfPages(null)
          cropFromPdfRef.current = null
        }}
        onPreview={(u) => Taro.previewImage({ urls: [u], current: u })}
        onPick={handlePickPdfPage}
        onLocate={questionNo ? () => void locateAnswerPage() : undefined}
      />

      <MaterialPicker
        visible={pickerOpen}
        title="从资料库选为答案"
        // D-086：只列本题所属科目的资料（资料库已按科目归类），可切「全部资料」
        subjectId={item?.subject_id || null}
        onClose={() => setPickerOpen(false)}
        onSelect={(d) => void handlePickLibraryUnified(d)}
      />
    </View>
  )
}
