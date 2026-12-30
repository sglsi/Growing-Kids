import { useEffect, useState, useRef, useCallback } from 'react'
import { View, Text, Image, Picker } from '@tarojs/components'
import { KeyboardScrollView } from '@/components/ui/keyboard-scroll-view'
import Taro from '@tarojs/taro'
import {
  Camera, Music, Film, X as XIcon, Check, Loader,
} from 'lucide-react-taro'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import SymbolDockLayer from '@/components/symbol-dock'
import DockPanelEditor from '@/components/dock-panel-editor'
import { useCaret } from '@/utils/use-caret'
import { useSymbolDock } from '@/lib/use-symbol-dock'
import { Label } from '@/components/ui/label'
import { useKeyboardAvoid } from '@/lib/use-keyboard-avoid'
import { hideLoadingSafe } from '@/lib/loading'
// D-310：选图入口（闸门/口径/取证）收口到 @/lib/image-pick
import { pickImages } from '@/lib/image-pick'
import { formatDateTimeLocal, localDateTimeToIso } from '@/lib/datetime'
import {
  fetchMemoryDetail, createMemory, updateMemory,
  addMemoryMedia, deleteMemoryMedia,
  type Memory, type MemoryMood, type MemoryKind,
  MEMORY_MOODS,
} from '@/services/memory'
import { uploadFile } from '@/services/api'
// D-145：保存失败必须能说清「令牌失效」还是「连新身份都换不到」
import { readAuthBootstrapFailure } from '@/services/auth-bootstrap'
import { isLoggedIn } from '@/services/auth'
import { getPlatform } from '@/lib/device-info'
import { INK, BRAND_FOREGROUND } from '@/lib/theme'
import { guardPrivacy, reportChooseFail } from '@/utils/privacy'
import { guardPolicy } from '@/services/policy-gate'
import { useFontScaleClass } from '@/services/font-scale'

interface DraftMedia {
  /** 临时标识（用于本地 key + 上传后映射） */
  localKey: string
  /** 临时本地路径 / dataUrl（H5 用 base64） */
  tempPath: string
  kind: MemoryKind
  /** 上传中 / 已上传 */
  status: 'pending' | 'uploading' | 'done' | 'failed'
  /** 上传后的 server key（成功后回填） */
  serverKey?: string
  thumbKey?: string
  /**
   * 视频封面帧的本地临时路径（2026-11-02）。
   * `Taro.chooseMedia` 选视频时会一并给出 `thumbTempFilePath`（首帧图）。
   * 不带上它，记忆列表里的视频卡只能画一个黑底播放图标 —— 思傅反馈"看不到视频记录"。
   * 保存时会作为独立文件上传，key 写进 `memory_media.thumb_key`。
   */
  thumbTempPath?: string
  mimeType: string
  sizeBytes?: number
  width?: number
  height?: number
  durationSec?: number
  /** 是否已有 media.id（编辑模式时携带） */
  serverMediaId?: string
  /** D-138：失败原因留档，别只显示「N 个失败」让用户无从下手 */
  errMsg?: string
}

const DRAFT_KEY_PREFIX = 'memory_edit_draft_'
const DRAFT_DEBOUNCE_MS = 5000
/**
 * 单文件体积上限，与后端 `/api/upload` 的 multer `limits.fileSize`（20MB）对齐。
 *
 * 🔴 D-139（2026-11-23 iOS 真机）：本页允许录 60s 视频，而 1080p 一分钟动辄上百 MB，
 * 选完必然被服务端 413 File too large。旧实现要到「点保存」才失败，
 * 用户以为功能坏了。选的时候就拦下并说清上限，别让人白写一段文字才发现。
 */
const MEDIA_MAX_BYTES = 19 * 1024 * 1024

/** D-143：失败必须留可复现证据（原因码 + 平台），不许再只弹「保存失败」 */
function currentPlatform(): string {
  return getPlatform()
}

function describeSaveFailure(e: unknown): { code: string; hint: string } {
  const name = e instanceof Error ? e.name : ''
  const msg = e instanceof Error ? e.message : String(e || '')
  if (name === 'LocalDatetimeError' || /Invalid time value|Invalid Date/.test(msg)) {
    return {
      code: 'MEM-DATE',
      hint: '发生时间的格式在当前手机上没被识别。已改用跨端解析，请重新点一次保存。',
    }
  }
  if (/令牌|身份|登录|401|TOKEN_INVALID|NEED_AUTH_TOKEN/.test(msg)) {
    // 🔴 D-145（iOS 真机实证）：生产日志 `令牌有效但用户不存在/已被清理` ⇒ 服务端 401。
    // 旧实现把它混成一句「身份校验没通过」，用户不知道是"重进小程序"还是"重新登录"。
    const status = (e as { statusCode?: number })?.statusCode
    const rebuild = readAuthBootstrapFailure()
    if (rebuild) {
      return {
        code: 'MEM-AUTH-REBUILD',
        hint: '身份令牌已失效，自动换新身份也没成功（多为网络不稳或匿名建号被限流）。请检查网络后重试；仍不行就回「我的」重新登录。',
      }
    }
    if (status === 401 || /401/.test(msg)) {
      return {
        code: 'MEM-AUTH-EXPIRED',
        hint: isLoggedIn()
          ? '身份令牌已失效。请回到「我的」重新登录后再保存 —— 已填写的内容会自动留在本页草稿里。'
          : '身份令牌已失效（本机身份可能已被清理）。请完全关闭小程序后重新进入，再保存；内容会留在草稿里。',
      }
    }
    return {
      code: 'MEM-AUTH',
      hint: '身份校验没通过。请回到「我的」确认账号状态后，重新进入本页保存。',
    }
  }
  return {
    code: 'MEM-WRITE',
    hint: msg ? `写入没成功：${msg.slice(0, 60)}` : '服务暂时不可用，请稍后重试。',
  }
}

/**
 * D-141：从本地文件头判真实类型。微信录音在 iOS 上即使请求 mp3 也可能产出
 * AAC/M4A，iPhone 相册也可能给 HEIC/HEIF；扩展名一概不可信。
 * 用 `getFileSystemManager().readFile({ encoding:'binary', length:24 })` 读前 24 字节。
 */
interface SniffedFile {
  ext: string
  mimeType: string
}
function sniffFileType(path: string): Promise<SniffedFile | null> {
  return new Promise((resolve) => {
    try {
      const fs = (globalThis as unknown as {
        wx?: { getFileSystemManager?: () => { readFile?: (o: {
          filePath: string; encoding: string; length: number
          success: (r: { data?: unknown }) => void; fail: () => void
        }) => void } }
      }).wx?.getFileSystemManager?.()
      if (!fs?.readFile || !path) { resolve(null); return }
      fs.readFile({
        filePath: path,
        encoding: 'binary',
        length: 24,
        success: (r) => {
          const s = String(r?.data ?? '')
          const b = (i: number) => s.charCodeAt(i) & 0xff
          const ascii = (from: number, len: number) => s.substr(from, len)
          if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return resolve({ ext: 'jpg', mimeType: 'image/jpeg' })
          if (b(0) === 0x89 && ascii(1, 3) === 'PNG') return resolve({ ext: 'png', mimeType: 'image/png' })
          if (ascii(0, 3) === 'GIF') return resolve({ ext: 'gif', mimeType: 'image/gif' })
          if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return resolve({ ext: 'webp', mimeType: 'image/webp' })
          if (ascii(0, 4) === 'ID3' || (b(0) === 0xff && [0xfb, 0xf3, 0xf2].includes(b(1)))) return resolve({ ext: 'mp3', mimeType: 'audio/mpeg' })
          if (b(0) === 0xff && [0xf1, 0xf9].includes(b(1))) return resolve({ ext: 'aac', mimeType: 'audio/aac' })
          if (ascii(0, 4) === 'OggS') return resolve({ ext: 'ogg', mimeType: 'audio/ogg' })
          if (ascii(0, 4) === 'fLaC') return resolve({ ext: 'flac', mimeType: 'audio/flac' })
          if (ascii(0, 4) === 'caff') return resolve({ ext: 'caf', mimeType: 'audio/x-caf' })
          if (ascii(0, 4) === 'ftyp') {
            const brand = ascii(8, 4).trim()
            if (['M4A', 'M4B'].includes(brand)) return resolve({ ext: 'm4a', mimeType: 'audio/mp4' })
            if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hvc1'].includes(brand)) return resolve({ ext: 'heic', mimeType: 'image/heic' })
            if (['mif1', 'msf1'].includes(brand)) return resolve({ ext: 'heif', mimeType: 'image/heif' })
            if (['avif', 'avis'].includes(brand)) return resolve({ ext: 'avif', mimeType: 'image/avif' })
            return resolve({ ext: 'mp4', mimeType: 'video/mp4' })
          }
          resolve(null)
        },
        fail: () => resolve(null),
      })
    } catch {
      resolve(null)
    }
  })
}

export default function MemoryEditPage() {
  // P-063 P2：记忆编辑页挂大字模式（此前漏挂）
  const fontClass = useFontScaleClass()
  /**
   * 键盘避让（思傅 2026-11-02）：本页是固定高度 ScrollView 内部滚动，
   * 微信 textarea 的 adjustPosition 只上推页面、对 scroll-view 无效，
   * 内容框靠下时会被输入法盖住。详见 lib/use-keyboard-avoid.ts。
   */
  const kb = useKeyboardAvoid()
  /**
   * ⚠️ **D-226：`memoryVisibleH` 已删除**。
   *
   * 它原来是「按可见区反推框高」的入口（页面 → `revealBox.visibleHeight` → 组件 `capH`），
   * 真机上正是它把框压成一行（2026-12-06 截图）。框高恢复为「只由内容决定」，
   * 与详情页、与安卓**逐字节同一套**。
   */
  /** 内容框的光标庇护所（D-225）：与详情页同一套（`utils/use-caret`） */
  const contentCaret = useCaret()
  const isEdit = false as never
  // 兼容旧代码（下方 hooks 不要使用 isEdit）
  void isEdit

  // ---------- 模式 ----------
  const [params] = useState(() => Taro.getCurrentInstance().router?.params || {})
  const editId = (params.id as string) || ''

  // ---------- 表单状态 ----------
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  /**
   * 输入中的实时文本（思傅 2026-10-31 第十轮，见 工程教训录 L29）
   *
   * 打字时**不能 setState**：Taro 对表单元素无条件把 value 塞进 setData
   * （react.esm.js:372），而微信 textarea 是原生组件 —— 页面一 setData，
   * 它就按 value 重建文本、光标落末尾。实时文本放 ref，失焦/保存时再同步。
   */
  const contentRef = useRef('')
  /** D-351：数学符号与系统键盘交替停靠（与详情页同一套 useSymbolDock） */
  const contentSymbolDock = useSymbolDock({
    caret: contentCaret,
    read: () => contentRef.current,
    // D-358：面板态连续编辑只写草稿 ref（不每点一次 setState 整页），停止编辑/关面板再补页面 state
    stage: (next) => { contentRef.current = next },
    write: (next) => {
      contentRef.current = next
      setContent(next)
    },
    stableBoxSelector: '#memory-content-box',
    kb,
  })
  // 思傅 2026-11-17：分类/学科界面整体移除。新建固定 category='life'、不写 subject_id；
  // 编辑时不传 category 字段（保留服务端原值），避免历史分类被偷偷改成 life。
  const [mood, setMood] = useState<MemoryMood | ''>('')
  const [tags, setTags] = useState<string[]>([])
  const [tagInput, setTagInput] = useState('')
  const [occurredAt, setOccurredAt] = useState(() => {
    const d = new Date()
    return formatDateTimeLocal(d)
  })

  const [media, setMedia] = useState<DraftMedia[]>([])
  /**
   * 编辑模式下**服务端已有的媒体 id**（加载时快照）。
   * 用途：① 保存时跳过这些项，否则会对已有媒体再 `addMemoryMedia` 一遍（每次编辑翻倍）；
   *      ② 用户在编辑页删掉的那些，保存时调 `deleteMemoryMedia` 真正删除
   *      （原实现 `removeMedia` 只改本地 state，保存后图还在）。
   */
  const initialMediaIdsRef = useRef<Set<string>>(new Set())

  // ---------- 元数据 ----------
  const [recording, setRecording] = useState(false)
  const [recordSec, setRecordSec] = useState(0)
  const recorderRef = useRef<Taro.RecorderManager | null>(null)

  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(0) // 进行中的上传数量
  /** D-141：用户在上传途中点了叉 ⇒ 结果回来后不再写回 state，也不算失败 */
  const cancelledUploadsRef = useRef<Set<string>>(new Set())
  /** D-145：本轮已写入库的记忆 id。部分媒体失败时后续再点保存走 update，不新建第二条 */
  const savedIdRef = useRef('')

  // ---------- 加载 ----------
  useEffect(() => {
    let alive = true
    if (editId) {
      // service 层已解包 + 驼峰化（原双重解包拿到的仍是 snake_case，导致时间框 NaN）
      fetchMemoryDetail(editId).then((data) => {
        if (!alive || !data) return
        const mem = data.memory as Memory
        setTitle(mem.title || '')
        contentRef.current = mem.content || ''
        setContent(mem.content || '')
        setMood(mem.mood || '')
        setTags(mem.tags || [])
        setOccurredAt(formatDateTimeLocal(new Date(mem.occurredAt)))
        const existing: Media[] = (data.media || []) as Media[]
        initialMediaIdsRef.current = new Set(existing.map((m) => m.id))
        setMedia(existing.map((m) => ({
          localKey: m.id,
          tempPath: m.url || '',
          kind: m.kind,
          status: 'done',
          serverKey: m.fileKey,
          thumbKey: m.thumbKey || undefined,
          mimeType: m.mimeType,
          sizeBytes: m.sizeBytes || undefined,
          width: m.width || undefined,
          height: m.height || undefined,
          durationSec: m.durationSec || undefined,
          serverMediaId: m.id,
        })))
      }).catch(() => Taro.showToast({ title: '加载失败', icon: 'none' }))
    } else {
      // 草稿恢复
      const draft = Taro.getStorageSync(`${DRAFT_KEY_PREFIX}new`)
      if (draft && typeof draft === 'object') {
        Taro.showModal({
          title: '发现草稿',
          content: '检测到上次未保存的草稿，是否恢复？',
          success: (r) => {
            if (r.confirm) {
              setTitle(draft.title || '')
              contentRef.current = draft.content || ''
              setContent(draft.content || '')
              setMood(draft.mood || '')
              setTags(draft.tags || [])
              setOccurredAt(draft.occurredAt || formatDateTimeLocal(new Date()))
            }
          },
        })
      }
    }
    return () => { alive = false }
  }, [editId])

  // ---------- 自动保存草稿 ----------
  useEffect(() => {
    if (editId) return
    const timer = setInterval(() => {
      if (!title && !content) return
      Taro.setStorageSync(`${DRAFT_KEY_PREFIX}new`, {
        title, content, mood, tags, occurredAt,
      })
    }, DRAFT_DEBOUNCE_MS)
    return () => clearInterval(timer)
  }, [editId, title, content, mood, tags, occurredAt])

  // ---------- 添加媒体：图片 ----------
  const onPickImages = useCallback(async () => {
    const env = Taro.getEnv()
    if (env === Taro.ENV_TYPE.WEB) {
      // H5：手动构造 file input（闸门仍须先过）
      if (!(await guardPolicy('选择图片'))) return
      if (!(await guardPrivacy('选择图片'))) return
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'image/*'
      input.multiple = true
      input.onchange = () => {
        const files = input.files
        if (!files || !files.length) return
        const arr = Array.from(files).map((f) => ({
          localKey: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          tempPath: URL.createObjectURL(f),
          kind: 'image' as MemoryKind,
          status: 'pending' as const,
          mimeType: f.type || 'image/jpeg',
          sizeBytes: f.size,
        }))
        setMedia((prev) => [...prev, ...arr])
      }
      input.click()
      return
    }
    // D-310 / P0-4：闸门/选图/取证统一在 @/lib/image-pick。
    // D-138：iOS 不选 compressed 时可能直接给 HEIC/原图；服务端魔数表没有 HEIC 专用签名
    // （会被当成 video/mp4），sharp 也可能不支持 ⇒ 上传失败。
    // 记忆页又不经 ImageEditor 重编码，只能在选图这里显式要求压缩图。
    const picked = await pickImages({
      action: '选择图片',
      count: 9 - media.filter((m) => m.kind === 'image').length,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      track: 'other',
      logTag: 'memory/edit',
    })
    if (!picked) return
    const ok = picked.files.filter((f) => Number(f.size) <= MEDIA_MAX_BYTES)
    const tooBig = picked.files.length - ok.length
    if (tooBig > 0) {
      Taro.showToast({ title: `${tooBig} 张图片超过 20MB，已跳过`, icon: 'none', duration: 3000 })
    }
    if (!ok.length) return
    const arr = ok.map((f) => ({
      localKey: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      tempPath: f.path,
      kind: 'image' as MemoryKind,
      status: 'pending' as const,
      mimeType: 'image/jpeg',
      sizeBytes: f.size,
      width: f.width,
      height: f.height,
    }))
    setMedia((prev) => [...prev, ...arr])
  }, [media])

  // ---------- 添加媒体：视频 ----------
  const onPickVideo = useCallback(async () => {
    // GK-23-24：监护人同意（业务）→ 平台授权（基础库），两道闸门都要过
    if (!(await guardPolicy('选择视频'))) return
    if (!(await guardPrivacy('选择视频'))) return
    try {
      const env = Taro.getEnv()
      if (env === Taro.ENV_TYPE.WEB) {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = 'video/*'
        input.onchange = () => {
            const f = input.files?.[0]
            if (!f) return
            setMedia((prev) => [...prev, {
              localKey: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              tempPath: URL.createObjectURL(f),
              kind: 'video',
              status: 'pending',
              mimeType: f.type || 'video/mp4',
              sizeBytes: f.size,
            }])
          }
        input.click()
        return
      }
      const res = await Taro.chooseMedia({
        count: 1,
        mediaType: ['video'],
        sourceType: ['album'],
        maxDuration: 60,
      })
      const f = res.tempFiles[0]
      // D-139：60s 视频远超服务端 20MB 上限，选完就拦，别等保存时才 413
      if (Number(f.size) > MEDIA_MAX_BYTES) {
        Taro.showToast({
          title: `视频 ${(Number(f.size) / 1048576).toFixed(1)}MB，请选 20MB 以内的更短视频`,
          icon: 'none',
          duration: 3000,
        })
        return
      }
      setMedia((prev) => [...prev, {
        localKey: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        tempPath: f.tempFilePath,
        kind: 'video',
        status: 'pending',
        mimeType: 'video/mp4',
        sizeBytes: f.size,
        width: f.width,
        height: f.height,
        durationSec: f.duration,
        // 首帧图：列表卡片的视频缩略图就靠它（H5 分支没有这个字段）
        thumbTempPath: (f as unknown as { thumbTempFilePath?: string }).thumbTempFilePath,
      }])
    } catch (e) {
      reportChooseFail(e, '选择视频')
    }
  }, [])

  // ---------- 录音 ----------
  const onStartRecord = useCallback(async () => {
    const env = Taro.getEnv()
    if (env !== Taro.ENV_TYPE.WEAPP && env !== Taro.ENV_TYPE.TT) {
      Taro.showModal({
        title: '请在小程序中录音',
        content: 'H5 端暂不支持录音，请在微信小程序中体验',
        showCancel: false,
      })
      return
    }
    // 录音（RecorderManager.start）在微信隐私清单里属「访问你的麦克风」，
    // 未授权时 start 不报错也不出声 —— 必须先过闸门。
    // GK-23-24：监护人同意（业务）→ 平台授权（基础库），两道闸门都要过
    if (!(await guardPolicy('录音'))) return
    if (!(await guardPrivacy('录音'))) return
    try {
      const r = Taro.getRecorderManager()
      recorderRef.current = r
      setRecordSec(0)
      const tick = setInterval(() => setRecordSec((s) => s + 1), 1000)
      r.onStop((res) => {
        clearInterval(tick)
        setRecording(false)
        setRecordSec(0)
        recorderRef.current = null
        if (res.tempFilePath && res.duration) {
          setMedia((prev) => [...prev, {
            localKey: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            tempPath: res.tempFilePath,
            kind: 'audio',
            status: 'pending',
            mimeType: 'audio/mpeg',
            durationSec: Math.round(res.duration / 1000),
          }])
        }
      })
      r.onError(() => {
        clearInterval(tick)
        setRecording(false)
        setRecordSec(0)
        recorderRef.current = null
        Taro.showToast({ title: '录音失败', icon: 'none' })
      })
      // 🔴 D-141：iOS 的 AVFoundation 没有 MP3 编码器，微信即使收到 format:'mp3'
      // 也常产出 AAC/M4A；iOS 显式请求 'aac' 才能让文件头与声明一致。
      // 后端已按魔数识别 AAC/M4A/MP3，两边都不会再报「不支持的文件类型」。
      const platform = currentPlatform()
      const format = platform === 'ios' ? 'aac' : 'mp3'
      r.start({ format, maxDuration: 60 } as any)
      setRecording(true)
    } catch (e) {
      Taro.showToast({ title: '无法启动录音', icon: 'none' })
    }
  }, [])

  const onStopRecord = useCallback(() => {
    if (recorderRef.current) recorderRef.current.stop()
  }, [])

  // ---------- 移除媒体 ----------
  const removeMedia = useCallback(async (idx: number) => {
    const m = media[idx]
    if (!m) return
    // 🔴 D-141：旧实现上传中禁止删除，而上传失败又从不回写 status（永远是
    // 'uploading'）⇒ 叉子永久点不动，整页只能退出重进。现在上传中也能删：
    // 记下 localKey，上传结果回来时丢弃即可（微信没有 abort uploadFile 的 API）。
    if (m.status === 'uploading') {
      cancelledUploadsRef.current.add(m.localKey)
      Taro.showToast({ title: '已移除，上传完成后不会保存', icon: 'none' })
    }
    setMedia((prev) => prev.filter((_, i) => i !== idx))
  }, [media])

  // ---------- 上传单个媒体 ----------
  const uploadOne = useCallback(async (m: DraftMedia): Promise<DraftMedia> => {
    setMedia((prev) => prev.map((x) => x.localKey === m.localKey ? { ...x, status: 'uploading', errMsg: undefined } : x))
    setUploading((c) => c + 1)
    let result: DraftMedia
    try {
      if (cancelledUploadsRef.current.has(m.localKey)) {
        return { ...m, status: 'failed', errMsg: '已取消' }
      }
      // 🔴 D-141：文件名后缀不再按 kind 写死。iOS 录音实际是 AAC/M4A、相册
      // 可能是 HEIC；用文件头识别后再命名，服务端也按魔数判定 MIME。
      const sniffed = await sniffFileType(m.tempPath)
      const fallbackExt = m.kind === 'video' ? 'mp4' : m.kind === 'audio' ? 'mp3' : 'jpg'
      const ext = sniffed?.ext || fallbackExt
      const safeKey = m.localKey.replace(/[^A-Za-z0-9_-]/g, '')
      const fileName = `memory-${safeKey}.${ext}`
      const data = await uploadFile(m.tempPath, { purpose: 'memory', fileName } as any)
      if (cancelledUploadsRef.current.has(m.localKey)) {
        return { ...m, status: 'failed', errMsg: '已取消' }
      }
      let thumbKey = (data as any).thumb_key as string | undefined
      // 视频：把 chooseMedia 给的首帧图也传上去当缩略图。
      // 失败不影响主文件（列表卡退化成黑底播放图标），所以单独包一层不抛。
      if (m.kind === 'video' && m.thumbTempPath && !thumbKey) {
        try {
          const thumb = await uploadFile(m.thumbTempPath, { purpose: 'memory', fileName: `memory-thumb-${safeKey}.jpg` } as any)
          thumbKey = (thumb as any).key
        } catch (err) {
          console.warn('[memory] 视频封面帧上传失败，列表将显示占位图标', err)
        }
      }
      result = {
        ...m,
        status: 'done',
        serverKey: (data as any).key,
        thumbKey,
        mimeType: sniffed?.mimeType || m.mimeType || (data as any).type,
      }
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : '上传失败'
      console.error('[memory] 媒体上传失败', m.localKey, errMsg)
      result = { ...m, status: 'failed', errMsg }
    } finally {
      setUploading((c) => Math.max(0, c - 1))
    }
    // 🔴 D-141：旧实现只把结果放进本地 uploaded[] 数组，**从不回写 media state**
    // ⇒ 界面永远停在 'uploading'（叉子拒绝删除、保存按钮永久禁用）。必须回写。
    setMedia((prev) => prev.map((x) => x.localKey === m.localKey ? result : x))
    return result
  }, [])

  // ---------- 触发上传（用户点保存时调用） ----------
  const uploadAll = useCallback(async (): Promise<DraftMedia[]> => {
    const pending = media.filter((m) => m.status === 'pending')
    if (!pending.length) return media
    // D-138：9 路 Promise.all 在 iOS 慢网 + 后端冷启动时会一起撞微信 60s 硬超时；
    // 资料库/识别页的多图链路早就改成串行，这里对齐，并给出「第几张」的实时进度。
    const uploaded: DraftMedia[] = []
    try {
      for (let i = 0; i < pending.length; i++) {
        Taro.showLoading({ title: `上传 ${i + 1}/${pending.length}`, mask: true })
        const r = await uploadOne(pending[i])
        // 上传途中被用户移除的不算失败（也不写进记忆）
        if (!cancelledUploadsRef.current.has(r.localKey)) uploaded.push(r)
      }
    } finally {
      hideLoadingSafe()
    }
    // 合并
    const map = new Map(uploaded.map((m) => [m.localKey, m]))
    return media.map((m) => map.get(m.localKey) || m)
  }, [media, uploadOne])

  // ---------- 标签输入 ----------
  // 直接复用 onConfirm/addTag；不再单独提供 onTagKeyDown

  const addTag = useCallback((t: string) => {
    const v = t.replace(/^#/, '').trim()
    if (!v || tags.includes(v)) return
    setTags([...tags, v])
    setTagInput('')
  }, [tags])

  const removeTag = useCallback((t: string) => {
    setTags(tags.filter((x) => x !== t))
  }, [tags])

  // ---------- 保存 ----------
  const onSave = useCallback(async () => {
    if (!contentRef.current.trim() && !title.trim() && media.length === 0) {
      Taro.showToast({ title: '请至少写点内容或添加媒体', icon: 'none' })
      return
    }
    // GK-23-24：成长记忆是孩子最私密的内容，写入前必须已同意隐私政策
    if (!(await guardPolicy('保存成长记忆'))) return
    setSaving(true)
    try {
      const uploaded = await uploadAll()
      const failed = uploaded.filter((m) => m.status === 'failed')
      const okMedia = uploaded.filter((m) => m.status === 'done' && !!m.serverKey)
      /**
       * 🔴 D-145（思傅 2026-11-23）：媒体失败**不再整单中止**。
       *
       * 旧行为是「有 1 张图没传上去 ⇒ 整条记忆一个字节都不写」——用户写了一屏文字 +
       * 一张图，图和文字一起丢，这是最伤人的一种失败。现在分两种收场：
       *   · 有可保存内容（正文/标题/至少一个媒体成功）⇒ 先把这些落库，再告知哪几个没成；
       *   · 什么都没有（只有失败的媒体）⇒ 不建空条目，只报失败原因。
       * 未成功的媒体会保留在页面上并重置为待上传，用户补传后点保存走 update，
       * 不会多出第二条（见 savedIdRef）。
       */
      const hasBody = !!contentRef.current.trim() || !!title.trim()
      const mediaLines = (list: DraftMedia[]) => {
        const lines = list
          .slice(0, 3)
          .map((m, i) => `${i + 1}. ${m.kind === 'image' ? '图片' : m.kind === 'video' ? '视频' : '音频'}：${m.errMsg || '上传失败'}`)
        const more = list.length > 3 ? `\n…另有 ${list.length - 3} 个同样失败` : ''
        return `${lines.join('\n')}${more}`
      }
      if (failed.length) {
        console.error('[memory] 媒体上传失败汇总', {
          code: 'MEM-UPLOAD',
          platform: currentPlatform(),
          count: failed.length,
          willSaveText: hasBody || okMedia.length > 0,
          reasons: failed.map((m) => `${m.kind}:${m.errMsg || '上传失败'}`),
        })
      }
      if (failed.length && !hasBody && okMedia.length === 0) {
        Taro.showModal({
          title: `${failed.length} 个文件没上传成功（MEM-UPLOAD）`,
          content: `${mediaLines(failed)}\n\n没有可保存的文字或已成功文件，所以本次没有创建记录。原因码 MEM-UPLOAD 与平台已写入日志。`,
          showCancel: false,
        })
        setSaving(false)
        return
      }
      // 🔴 编辑必须走 update（2026-10-29 分模块测试发现并修复，缺陷 P1-D）：
      // 原实现无条件 `createMemory`，`editId` 只用于加载 ⇒ 每次编辑都多出一条
      // 一模一样的记忆，原条目永远不变。
      const payload: Record<string, unknown> = {
        title: title.trim() || undefined,
        content: contentRef.current.trim() || undefined,
        // 思傅 2026-11-17：分类/学科界面移除。新建固定 life；编辑保留原值不覆盖。
        ...(editId ? {} : { category: 'life' }),
        mood: mood || undefined,
        tags: tags.length ? tags : undefined,
        // 🔴 D-143：`new Date('2026-11-23T11:25')` 在 Android(Chromium) 能解析，
        // 在 iOS(JavaScriptCore) 是 Invalid Date ⇒ .toISOString() 抛错 ⇒
        // 图片/录音/纯文字全在最后一步「保存失败」。统一走数字分量解析。
        occurred_at: localDateTimeToIso(occurredAt),
      }
      // D-145：activeId 既覆盖「本来就是编辑」，也覆盖「上次保存已建条但媒体没传完」。
      const activeId = savedIdRef.current || editId
      const mem = activeId
        ? await updateMemory(activeId, payload as any)
        : await createMemory(payload as any)
      const memId = (mem as any)?.id || activeId
      if (!memId) throw new Error('保存后未取到记忆 id')
      if (!activeId) savedIdRef.current = memId

      // 编辑模式下：用户在页面上删掉的媒体要真正删掉（否则保存后图还在）
      if (activeId) {
        const kept = new Set(
          uploaded.map((m) => m.serverMediaId).filter(Boolean) as string[],
        )
        for (const oldId of Array.from(initialMediaIdsRef.current)) {
          if (kept.has(oldId)) continue
          await deleteMemoryMedia(memId, oldId).catch((e) =>
            console.error('[memory] 删除已有媒体失败', oldId, e),
          )
        }
      }

      // 追加媒体：只追加本轮新上传的（已有 serverMediaId 的跳过，否则每次保存翻倍）
      let sort = 0
      for (const m of okMedia) {
        if (m.serverMediaId) continue
        await addMemoryMedia(memId, {
          kind: m.kind,
          file_key: m.serverKey,
          thumb_key: m.thumbKey,
          mime_type: m.mimeType,
          width: m.width,
          height: m.height,
          size_bytes: m.sizeBytes,
          duration_sec: m.durationSec,
          sort_order: sort++,
        } as any)
      }
      if (failed.length) {
        // 部分成功：把成功的从页面移除（已落库，别重复上传），失败项重置成待上传
        const keep = new Set(failed.map((m) => m.localKey))
        setMedia((prev) => prev
          .filter((m) => keep.has(m.localKey))
          .map((m) => ({ ...m, status: 'pending' as const, errMsg: undefined })))
        Taro.showModal({
          title: `已保存文字，但 ${failed.length} 个文件没传上去（MEM-UPLOAD）`,
          content: `${mediaLines(failed)}\n\n文字与已成功的内容已经保存好了，失败的仍在页面上。排查原因后可再点一次保存补传（不会重复创建记录）。`,
          showCancel: false,
        })
        return
      }
      Taro.removeStorageSync(`${DRAFT_KEY_PREFIX}new`)
      Taro.showToast({ title: '已保存', icon: 'success' })
      setTimeout(() => Taro.navigateBack(), 600)
    } catch (e) {
      const { code, hint } = describeSaveFailure(e)
      const platform = currentPlatform()
      const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e || '')
      console.error('[memory] 保存失败', { code, platform, stage: 'save', detail })
      Taro.showModal({
        title: `保存失败（${code}）`,
        content: `${hint}\n\n原因码 ${code} · 平台 ${platform} 已写入日志，便于真机定位。`,
        showCancel: false,
      })
    } finally {
      setSaving(false)
    }
  }, [content, title, media, mood, tags, occurredAt])

  // ---------- 渲染 ----------
  const imageCount = media.filter((m) => m.kind === 'image').length
  const audioMedia = media.filter((m) => m.kind === 'audio')
  const videoMedia = media.filter((m) => m.kind === 'video')
  const canPickImage = imageCount < 9
  const canPickAudio = audioMedia.length < 5
  const canPickVideo = videoMedia.length < 3

  return (
    /**
     * 🔴 思傅 2026-12-05：原来这里把 `paddingBottom: kb.bottomPadding` 写在 **ScrollView 自己**的
     * style 上 —— `scroll-view` 的 padding 只压可视内容盒，不会变成可滚动的尾部空白，
     * 于是 `maxScroll` 不增、`scrollTop` 被钳制，**框永远推不到键盘上方**。
     * 同一份 `ui/Textarea`，详情页把留白加在内层 `<View>` 上，所以那边「好一些」。
     * 现在统一交给 `KeyboardScrollView`（留白写死在内层，页面摆错的机会从设计上消失）。
     * D-228：根滚动容器必须与详情页一致使用 `h-full`。竖向 scroll-view 需要确定高度；
     * `flex-1` 只有父级是 flex 容器时才成立，而这里是页面根节点。高度不确定时，
     * 滑动手势会落回原生 textarea，iOS 随 blur 收键盘 —— 同组件、不同状态的直接来源。
     * `enhanced` / `scrollAnchoring` 由 KeyboardScrollView 统一提供，页面⛔ 不再另传。
     */
    <>
    <KeyboardScrollView kb={kb} className={`h-full bg-background ${fontClass}`}>
      {/* 时间 + 分类 + 心情 */}
      <View className="px-4 pt-4">
        <Text className="block text-xs text-muted-foreground mb-1">发生时间</Text>
        <View className="bg-muted rounded-xl px-4 py-3 flex flex-row items-center gap-2">
          <Text className="block text-sm">📅</Text>
          <View className="flex-1">
            {Taro.getEnv() === Taro.ENV_TYPE.WEB ? (
              <input
                type="datetime-local"
                value={occurredAt}
                onChange={(e) => setOccurredAt(e.currentTarget.value)}
                className="w-full text-sm bg-transparent outline-none"
                style={{ background: 'transparent', border: 'none', outline: 'none' }}
              />
            ) : (
              <View className="flex flex-row gap-2">
              <Picker
                mode="date"
                value={occurredAt.slice(0, 10)}
                onChange={(e) => {
                  const t = occurredAt.slice(11) || '12:00'
                  setOccurredAt(`${e.detail.value} ${t}`)
                }}
              >
                <View className="bg-muted rounded-lg px-3 py-2">
                  <Text className="block text-sm text-foreground">{occurredAt.slice(0, 10)}</Text>
                </View>
              </Picker>
              <Picker
                mode="time"
                value={occurredAt.slice(11, 16)}
                onChange={(e) => {
                  const d = occurredAt.slice(0, 10)
                  setOccurredAt(`${d} ${e.detail.value}`)
                }}
              >
                <View className="bg-muted rounded-lg px-3 py-2">
                  <Text className="block text-sm text-foreground">{occurredAt.slice(11, 16) || '12:00'}</Text>
                </View>
              </Picker>
            </View>
            )}
          </View>
        </View>

        <Text className="block text-xs text-muted-foreground mb-1 mt-3">心情</Text>
        <View className="flex flex-row gap-2 flex-wrap">
          {MEMORY_MOODS.map((m) => {
            const active = mood === m.value
            return (
              <View
                key={m.value}
                className={`flex flex-row items-center gap-1 rounded-full border px-3 py-2 ${active ? 'bg-brand-soft border-brand-line' : 'bg-background border-border'}`}
                onClick={() => setMood(active ? '' : m.value)}
              >
                <Text className="block text-base">{m.emoji}</Text>
                <Text className={`block text-xs ${active ? 'text-brand-text' : 'text-muted-foreground'}`}>{m.label}</Text>
              </View>
            )
          })}
        </View>
      </View>

      {/* 标题 + 内容 */}
      <View className="px-4 pt-4">
        <Label className="block text-xs text-muted-foreground mb-1">标题（可选）</Label>
        <Input
          className="bg-muted rounded-xl px-4 h-10 text-sm"
          placeholder="给这次记忆起个名字"
          value={title}
          onInput={(e) => setTitle(e.detail.value)}
          maxlength={64}
        />

        <Label className="block text-xs text-muted-foreground mb-1 mt-3">内容</Label>
        {/*
          ## 这里没有特殊需求：跟题干框/答案框用**同一套** `autoHeight`（D-209）

          思傅 2026-12-03 报「内容文字较多时，最后一行有一半浮在文本框外侧」。
          真因不是这个框特殊，而是它原来写的是**固定 160px**：

          - 壳是 `box-sizing:border-box` 且带 `p-3` + `border`，实测壳 outer 160、
            padding 9×2、border 1×2 ⇒ **内容盒只有 140**；
          - 组件按「同一份数值写两遍」的旧口径把 160 也写给内层原生 textarea
            ⇒ 内层底边落到壳底下方 **10px**，正好是半行字高；原生组件不裁剪 ⇒
            「最后一行半行露在框外」。

          三条修法都实测过，只有最后一条成立：
          - 内层 `height:'100%'` ⇒ 微信 textarea 不解析百分比，塌成 16px；
          - 内层 `flex:1 1 auto` / `align-self:stretch` ⇒ 不撑开（宿主高度自己决定）；
          - **`autoHeight` + `minHeight:160`** ⇒ 框随内容长高，文字永远在框内（实测 600 字：
            壳 180→400、内层 380 = 壳内容盒，溢出 0、内层无内部滚动）✅

          顺带解决两件老问题：文字多了不用在原生组件内部滚动（选字手柄和文字对不上的
          老毛病），页面滚动范围也由内容自然决定。最小高度仍给 160px，初始观感不变。

          ⚠️ `autoHeight` 时 `height` 不生效，只能给 `minHeight`（组件会把同一个值写给内层）。
          ⛔ 不要再改成固定高度（门禁 M159 会扫所有调用点）。
        */}
        {/* D-351：页内旧符号栏已移除，符号入口移到键盘正上方的固定栏；展开面板时占键盘层 */}
        <View id="memory-content-box">
        {contentSymbolDock.open ? (
          <DockPanelEditor
            className="bg-muted rounded-xl p-3 text-sm"
            style={{ minHeight: 160 }}
            text={contentSymbolDock.panelText}
            pos={contentSymbolDock.pos}
            subscribe={contentSymbolDock.subscribePanel}
            getSnapshot={contentSymbolDock.getPanelSnapshot}
            onSelectPos={contentSymbolDock.selectPanelPos}
            caretSelectorRef={contentSymbolDock.panelCaretSelectorRef}
            boxSelectorRef={contentSymbolDock.panelBoxSelectorRef}
            placeholder="写下今天的小发现 / 心得 / 感悟"
          />
        ) : (
          <Textarea
            autoHeight
            value={content}
            placeholder="写下今天的小发现 / 心得 / 感悟"
            maxlength={2000}
            cursor={contentCaret.cursor}
            focus={contentCaret.focus}
            blurEdge={contentCaret.blurEdge} nudgeSel={contentCaret.nudgeSel}
            showConfirmBar={contentSymbolDock.textareaBridge.showConfirmBar}
            cursorSpacing={contentSymbolDock.keyboardCursorSpacing}
            revealBox={{ selector: '#memory-content-box', reveal: contentSymbolDock.revealBoxReveal, reportKeyboardHeight: kb.reportKeyboardHeight }}
            onClick={(e) => contentSymbolDock.textareaBridge.onDockTap(e)}
            onTouchEnd={(e) => contentSymbolDock.textareaBridge.onDockTouchEnd(e)}
            // ⚠️ 必须当场 setState：下发的 value 只有等于原生文本，微信才不重建文本、不动光标
            onInput={(e) => {
              setContent(e.detail.value)
              contentRef.current = e.detail.value
              contentCaret.track(e.detail.cursor, e.detail.value)
              contentSymbolDock.textareaBridge.onDockInput(e.detail.cursor, e.detail.value)
            }}
            onBlur={(e) => { const c = (e.detail as { cursor?: number } | undefined)?.cursor; contentCaret.blur(c); contentSymbolDock.textareaBridge.onDockBlur(c) }}
            onFocus={(e) => { if (!contentSymbolDock.textareaBridge.onDockFocus(e)) return; contentCaret.track((e.detail as { cursor?: number } | undefined)?.cursor) }}
            className="bg-muted rounded-xl p-3 text-sm"
            style={{ minHeight: 160 }}
          />
        )}

        </View>
      </View>

      {/* 媒体 */}
      <View className="px-4 pt-4">
        <Text className="block text-xs text-muted-foreground mb-2">媒体（图片 / 音频 / 视频）</Text>
        <View className="flex flex-row gap-2 flex-wrap">
          {media.map((m, idx) => (
            <View key={m.localKey} className="w-24 h-24 rounded-xl bg-muted overflow-hidden relative">
              {m.kind === 'image' ? (
                <Image src={m.tempPath} mode="aspectFill" style={{ width: '100%', height: '100%' }} />
              ) : m.kind === 'audio' ? (
                <View className="w-full h-full flex items-center justify-center flex-col gap-1">
                  <Music size={26} color="#6B635C" />
                  <Text className="block text-xs text-muted-foreground">{m.durationSec ? `${m.durationSec}s` : '录音'}</Text>
                </View>
              ) : (
                <View className="w-full h-full flex items-center justify-center flex-col gap-1">
                  <Film size={26} color="#6B635C" />
                  <Text className="block text-xs text-muted-foreground">视频</Text>
                </View>
              )}
              {m.status === 'uploading' && (
                <View className="absolute inset-0 bg-black bg-opacity-40 flex items-center justify-center">
                  <Loader size={20} color="#fff" />
                </View>
              )}
              <View
                className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black bg-opacity-60 flex items-center justify-center"
                onClick={() => removeMedia(idx)}
              >
                <XIcon size={14} color="#fff" />
              </View>
            </View>
          ))}
        </View>

        {/* 添加按钮 */}
        <View className="flex flex-row gap-2 mt-3 flex-wrap">
          {canPickImage && (
            <Button variant="outline" className="rounded-xl h-10" onClick={onPickImages}>
              <Camera size={16} color={INK} />
              <Text className="block text-sm text-foreground ml-1">图片 ({imageCount}/9)</Text>
            </Button>
          )}
          {canPickAudio && (
            <Button
              variant="outline"
              className={`rounded-xl h-10 ${recording ? 'border-primary' : ''}`}
              onClick={recording ? onStopRecord : onStartRecord}
            >
              <Music size={16} color={INK} />
              <Text className="block text-sm text-foreground ml-1">
                {recording ? `录音中 ${recordSec}s 点击停止` : `录音 (${audioMedia.length}/5)`}
              </Text>
            </Button>
          )}
          {canPickVideo && (
            <Button variant="outline" className="rounded-xl h-10" onClick={onPickVideo}>
              <Film size={16} color={INK} />
              <Text className="block text-sm text-foreground ml-1">视频 ({videoMedia.length}/3)</Text>
            </Button>
          )}
        </View>
      </View>

      {/* 标签 */}
      <View className="px-4 pt-4 pb-8">
        <Text className="block text-xs text-muted-foreground mb-2">标签</Text>
        <View className="flex flex-row gap-2 flex-wrap mb-2">
          {tags.map((t) => (
            <View key={t} className="flex flex-row items-center gap-1 rounded-full bg-muted px-3 py-1" onClick={() => removeTag(t)}>
              <Text className="block text-xs text-foreground">#{t}</Text>
              <XIcon size={12} color={INK} />
            </View>
          ))}
        </View>
        <View className="flex flex-row items-center gap-2">
          <Input
            className="flex-1 bg-muted rounded-xl px-3 h-9 text-sm"
            placeholder="输入标签后回车（例：课堂）"
            value={tagInput}
            onInput={(e) => setTagInput(e.detail.value)}
            onConfirm={(e) => addTag(e.detail.value)}
            maxlength={20}
          />
          <Button variant="outline" className="rounded-xl h-9" onClick={() => addTag(tagInput)}>
            <Text className="block text-sm text-foreground">添加</Text>
          </Button>
        </View>
      </View>

      {/* 底部保存按钮 */}
      <View style={{ padding: '12px 16px', paddingBottom: '24px' }}>
        <Button
          className="w-full h-12 rounded-xl bg-brand"
          onClick={onSave}
          disabled={saving || uploading > 0}
        >
          <Check size={16} color={BRAND_FOREGROUND} />
          <Text className="block text-sm text-brand-foreground ml-2">
            {saving ? '保存中…' : uploading > 0 ? `上传中 ${uploading}…` : '保存'}
          </Text>
        </Button>
      </View>
    </KeyboardScrollView>
    <SymbolDockLayer dock={contentSymbolDock} />
    </>
  )
}

// 辅助空类型（确保本文件中 Media 接口仅用于本地）
interface Media {
  id: string; memoryId: string; kind: MemoryKind; fileKey: string
  thumbKey?: string | null; mimeType: string; width?: number | null
  height?: number | null; sizeBytes?: number | null; durationSec?: number | null
  url?: string; thumbUrl?: string; transcript?: string | null; sortOrder: number
}

// 占位引用，防止 addTag 被移除后报错