import { View, Text, Canvas, Slider, ScrollView, Image as TaroImage } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Network } from '@/network'
import { RotateCw, RotateCcw, Crop, Undo2, X, Wand, Sparkles, Database, Maximize2 } from 'lucide-react-taro'
import { isRemoteImageUrl } from '@/utils/url'
import { buildHeaders } from '@/services/net'
import { BRAND, BRAND_FOREGROUND, BRAND_TEXT, DANGER, INK, INK_MUTED } from '@/lib/theme'
import { processImage, processImageViaJob, uploadImage, fetchImageCapabilities, cropBoxHighRes, createTimeline, ApiError, type ImageAction, type CropUploaded, type ProcessImageOpts } from '@/services/api'
// P-076 / D-199：x2 与 auto 的等待方式切换（jobs 轮询 vs 同步请求）
import { readImageJobs } from '@/lib/image-jobs-flag'
import { shouldUseImageJob, toImageJobError } from '@/lib/image-jobs-policy'
import { isJobAborted } from '@/services/jobs'
import { storageFileUrl } from '@/services/memory'
import { hideLoadingSafe } from '@/lib/loading'
// D-144：贴底主按钮/底部抽屉避开 iOS 安全区（安卓恒 0，布局不变）
import { bottomBarPadding, getSafeAreaInsets } from '@/lib/safe-area'
import { getWindowSize } from '@/lib/device-info'
// D-149 / P-061：iOS 拍照默认增亮 + 确认走后端保色原尺寸（平台分叉只在 camera-enhance.ts）
import { cameraDefaultPreset, shouldUseBrightenFullRes } from '@/lib/camera-enhance'
// P0-3 / P-073 S2/S3：旋转与裁剪的路径决策（本地 Canvas 有 1365 硬墙，越过去的必须走后端）
import { planHighResExport, planConfirmReturn, planPresetConfirm } from '@/lib/highres-export'
// P-073 §五/§七：灰度开关（默认 on，关闭即免发版回滚到本地导出）
import { readEditorBackendExport } from '@/lib/editor-export-flag'
// P-075 / D-198：微信 60s 硬顶下的超时判据与面客文案（与 api.ts 同源）
import { IMAGE_TIMEOUT_MESSAGE, isImageTimeoutError } from '@/lib/image-request-policy'

interface ImageEditorProps {
  visible: boolean
  src: string
  onCancel: () => void
  onConfirm: (tempFilePath: string) => void
  /**
   * P-032：后端高分直裁的结果出口。开启 `highResCrop` 时，`cropOnly + rect` 确认后
   * 走后端 sharp 裁（绕开 Canvas 1365 墙），已入库的 {key,url} 从这里回传，
   * 调用方直接当 uploadImage 结果用、不再二次上传。不传则保持老路径（onConfirm 本地路径）。
   */
  onConfirmUploaded?: (result: CropUploaded) => void
  /**
   * P-032：是否启用后端高分直裁。只对「来源是可云端取回的图（docPages 页图/资料库图）」
   * 的裁剪场景开启；本地临时拍照图不开（后端取不到本地路径）。
   */
  highResCrop?: boolean
  /** 打开编辑器后自动执行的 AI 处理 */
  autoAction?: ImageAction | null
  /**
   * true = 「保存图片」按钮保存到「最近题目」（识别页/首页复用）；
   * false/省略 = 只做编辑并把结果回传（onConfirm），不直接落库。
   */
  enableSaveToInbox?: boolean
  /**
   * #150 人工辅助错题整理：「页内裁剪入图」专用模式。
   * 只保留裁剪相关交互（拖框 / 旋转 / 四角拉框 / 确定裁剪），
   * 隐藏 AI 处理行与去手写相关开关——用户目标只有一个：裁出错题图。
   */
  cropOnly?: boolean
  /** cropOnly 模式下底部主按钮文案，默认「使用此图（返回）」 */
  confirmText?: string
  /**
   * #150 裁剪入题：在底部主按钮上方常驻显示「图片将存入：第 N 题」。
   * 解决 OCR 文字粘到题 A、裁剪图却进题 B——同题图文"分家"存成两道题的问题。
   */
  cropTargetLabel?: string
  /**
   * P-031：按题号裁剪时，把系统算出的候选框**预置**为初始裁剪框（归一化 0~1）。
   * 用户可直接确认，也可拖动微调——这正是「系统给候选、人来拍板」（Q3=B）。
   * 只给候选、不做判定：定位不到时父组件传整页框，由用户自己画。
   */
  initialCrop?: Rect
  /**
   * P-031：同一张来源图连续裁多题时 `src` 不变，但候选框要换。
   * 必须进 useEffect 依赖，否则会沿用上一题的框（只靠 `src` 变化触发不了复位）。
   */
  cropKey?: string
  /**
   * P0-1（2026-11-30）分轨：AI 处理前的**本地预压**长边上限（px）。
   *
   * - 省略 = `DEFAULT_MAX_SIDE`（1280）：识别轨（recognize）用，OCR 只需这个尺度；
   * - 传 `PRINT_MAX_SIDE`（2400）：打印 / 二次裁剪轨（detail / library / doc-editor /
   *   首页条目编辑）用，1600 只有约 136dpi，打印发虚。
   *
   * ⚠️ 只改这里不生效：入口 `chooseMedia` 必须带 `sizeType:['original']`，
   *    上传侧 `UPLOAD_MAX_SIDE` 也必须 ≥ 本值，否则会被下一道压回去（P0-1 三道闸）。
   */
  maxSide?: number
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/**
 * D-106：把「相对当前图的框 next」叠加到「当前图相对原图的框 base」上，得到相对原图的框。
 * 用于「确定裁剪后又重新框选」：currentSrc 已是 crop(base) 的结果，第二次框不能直接送后端，
 * 必须先换算回原图坐标系，否则后端按原图裁会裁错区域。
 * base=null/undefined 的分支由调用方处理（这里只处理 base 存在）。
 */
function composeCrop(base: Rect, next: Rect): Rect {
  return {
    x: base.x + next.x * base.w,
    y: base.y + next.y * base.h,
    w: base.w * next.w,
    h: base.h * next.h,
  }
}

/** 全图框（纯旋转用：后端先 rotate 再按此框 extract = 只要旋转后的整图） */
const FULL_BOX: Rect = { x: 0, y: 0, w: 1, h: 1 }

/**
 * 去手写「框选补擦」区域。
 * 结构与 Rect 相同、但语义独立：**归一化 0~1（相对整张预览图）**，
 * 与服务端 `ProcessImageDto.manual_regions` 严格同构，直接透传。
 */
type EraseRegion = Rect

/**
 * 当前预览图在库里的「身份」（P-073 / S1a）。
 *
 * 为什么要它：后端处理（自动调正/智能高清/去手写）产出的图**已经入库**，
 * 返回的 `key` 指向同一份对象（内含 original 原始分辨率档）。此前前端只拿 `url`
 * 下载成临时文件、把 `key` 丢掉 ⇒ 保存时只能把本地临时文件**重新上传一次**，
 * 新对象的 original 就是那次上传的尺寸（P0-1 后上限 2400），后端产出的高分当场蒸发。
 *
 * 现在：`key` 与 `src` **必须原子地一起变**。图进过本地加工（Canvas 旋转/裁剪/预览）
 * 就置 key=null，表示「与库里那份已经不是同一张」，保存时老实走重传。
 */
interface CurrentImage {
  /** 预览用的本地路径（或远程 URL） */
  src: string
  /** 库内对象 key；null = 本地图/已被本地加工，不可复用 */
  key: string | null
  /** 对应缩略图 key（后端给了才带，列表卡片省流量） */
  thumbKey: string | null
  /** 后端返回的归档元数据（宽高/字节数/指纹/MIME）；本地图为 null */
  meta: ImageArchiveMeta | null
  /**
   * 这份 key 是否「本次处理刚产生、库里一定还没有 timeline 条目」（P-073 S1a 幂等守卫）。
   *
   * 为什么要它：上传路径 `uploadImage(purpose=save)` 内部有后端按 `file_hash` 去重，
   * 同一张图重复保存是幂等的（返回原条目）。而复用 key 直接 `createTimeline` 绕过那道去重。
   * 若把「打开时本来就在库里的图」也当 fresh，用户点一次保存就会**多出一条记录**。
   *
   * ⇒ 只有后端本次真的产出新图才置 true；「原样返回」（ocrFallback / needManual /
   *   去手写未检测到手写 / 打开已有图）一律 false，让它走老路径由后端去重。
   */
  fresh: boolean
}

/**
 * 归档元数据（P-073 / S1a）。
 *
 * timeline 的 width/height/size_bytes/file_hash/mime_type 参与**列表排版与用量统计**，
 * 复用 key 建条目时必须一并带上，否则「图能看、用量少算」。
 */
interface ImageArchiveMeta {
  width?: number
  height?: number
  size_bytes?: number
  file_hash?: string
  mime_type?: string
}

/**
 * 从自家存储 URL 反解出对象 key（`https://<域名>/api/storage/files/<key>`）。
 *
 * 只认这一种形态：签名直链（supabase 私有桶）等其它形态一律返回 null，
 * 让保存退回「重新上传」——宁可多传一次，不可拿错 key 去归档（会存错图）。
 */
function keyFromStorageUrl(u: string): string | null {
  if (!u) return null
  const m = /\/api\/storage\/files\/([^?#]+)/.exec(u)
  if (!m || !m[1]) return null
  try {
    const k = decodeURIComponent(m[1])
    return k ? k : null
  } catch {
    return null
  }
}

/**
 * 回退栈条目（D-184）：一次「改变预览图」的操作**之前**的完整编辑态快照。
 * 存路径/小对象，不存图本身（图片都在本地临时目录里，栈深 20 也只占几个字符串）。
 */
interface EditorSnapshot {
  src: string
  /**
   * P-073 / S1a：快照必须带上「库内身份」，否则回退后是「旧图配新 key」⇒ 存错图。
   * 这是 R2 风险，M135 A5 有静态锁。
   */
  key: string | null
  thumbKey: string | null
  /** 归档元数据随快照走，回退后保存仍能写全宽高/用量字段 */
  meta: ImageArchiveMeta | null
  /** 该 key 是否本次处理新产出（见 CurrentImage.fresh），回退后同样要还原 */
  fresh: boolean
  rotation: number
  naturalW: number
  naturalH: number
  crop: Rect
  framing: boolean
  cornerMode: CornerMode
  quad: Corner[]
  enhanceBase: string
  activePreset: string
  eraseStack: string[]
}

/** 归一化角点 [x, y]，取值 [0,1]（相对原图） */
type Corner = [number, number]

/**
 * 编辑模式：
 *  - 'rect'：矩形裁剪（默认，行为与历史一致）
 *  - 'quad'：四角透视拉框（手动纠偏，把斜拍试卷拉平）
 */
type CornerMode = 'rect' | 'quad'

type DragTarget =
  | 'tl' | 'tr' | 'bl' | 'br'
  | 'l' | 'r' | 't' | 'b'
  | 'move'
  | 'corner'

const HANDLES: { key: DragTarget; dx: number; dy: number }[] = [
  { key: 'tl', dx: 0, dy: 0 },
  { key: 'tr', dx: 1, dy: 0 },
  { key: 'bl', dx: 0, dy: 1 },
  { key: 'br', dx: 1, dy: 1 },
]

const CANVAS_ID = 'imgEditorCanvas'
// 边角命中半径（px）。放大到 32 以覆盖手柄（手柄画在边框外 -7px），
// 解决「四边有时选不中」的问题。
const HANDLE_HIT = 32

// 四角手柄命中半径（px）。角点手柄直径 22，命中半径放大到 36，便于手指抓取。
const CORNER_HIT = 36

/**
 * D-125：屏幕左边缘「让给系统」的宽度（px）。
 *
 * iOS 的侧滑返回、安卓的全面屏返回手势都只认屏幕边缘一条窄带（约 20~28px），
 * 且在 WebView 之外被判走 —— 小程序没有任何 API 能关掉（页面配置 `disableSwipeBack`
 * 自微信 7.0.5 起失效）。所以这条带子里起手的拖动**我们主动不接管**，
 * 免得出现「框动了一半、整页又被弹走」的双重错乱。
 *
 * D-126（思傅 2026-11-21）：安卓实测被系统抢走 ⇒ 取 **30px**（主流 ROM 的边缘手势带
 * 20~30px 的上沿）。只守左边缘也不够，安卓全面屏两侧都能返回，改成左右对称。
 */
const EDGE_GUARD_PX = 30
/**
 * D-126：画布左右**留白**（屏幕 px），让图片最左/最右边缘本身就站在系统手势带之外。
 *
 * 思傅建议「把裁剪框左右各缩一点，别从最左/最右起手」——方向对，但不能真去缩裁剪框：
 * `clampCrop` 一缩，**默认全图**（D-084 明确要求 DEFAULT_CROP={0,0,1,1}）就会被强制
 * 裁掉左右各一圈内容，等于「没碰框保存也丢边」，比手势误判更严重。
 * 所以把留白加在**画布**上（图片变小一点、位置内移），裁剪框仍然可以框到图片的真实边缘：
 * 框线坐标不变、可裁范围一寸不少，而框线所在的屏幕位置已经离开手势带。
 *
 * 34 与 30 的关系：框线在 34px 处，起手判定只拦 <30px ⇒ 抓框线不会被自己的守卫挡掉；
 * 触摸层向外扩 24px ⇒ 左边界在 10px，10~30px 这段「图片外的黑边」被守卫吃掉，
 * 30~34px 命中框线起手也已在手势带之外。
 */
const EDGE_SAFE_PADDING = 34
/** 贴边提示节流（8s 内只提示一次，避免连续贴边一直弹） */
let lastEdgeTipAt = 0
/** 屏幕宽缓存（守卫要用右边缘；别在 touchstart 里反复 getSystemInfoSync） */
let cachedWinW = 0
function windowWidth(): number {
  // D-146：改用 getWindowInfo 系（getSystemInfoSync 每次调用都打一条弃用黄警）
  if (!cachedWinW) cachedWinW = getWindowSize().width
  return cachedWinW
}

// 默认裁剪框 = 整张图（思傅 2026-10-19 要求）。
// 历史值为内缩 5%/8% 的 {0.05,0.08,0.9,0.84}，导致「没碰裁剪框直接保存」
// 也会被裁掉四周；现默认全图，即便误触裁剪确认也无损失。
const DEFAULT_CROP: Rect = { x: 0, y: 0, w: 1, h: 1 }

// 四角默认位置：内缩 8% 的四边形（贴合「试卷略小于取景框」的常见拍摄）。
// 顺序固定 [左上, 右上, 右下, 左下]，与后端 orderCorners 语义一致（后端仍会自行排序）。
const DEFAULT_QUAD: Corner[] = [
  [0.08, 0.08],
  [0.92, 0.08],
  [0.92, 0.92],
  [0.08, 0.92],
]

// 四角四边形最小面积占比：低于此值视为退化（近乎共线/同点），拒绝该次拖拽。
const MIN_QUAD_AREA = 0.05

// AI 处理前的最大边长（px）与压缩质量。手机原图常 3000~4000px。
//
// 🔴 P0-1（2026-11-30）分轨：**不做一刀切**。
//   - 识别轨（recognize：拍照 → OCR 文字）：`DEFAULT_MAX_SIDE = 1280`。
//     后端口径校验把两侧都归一到锚点长边（≤1280），再大的源对判定零收益，
//     反而拖慢上传与 OCR ⇒ 保持原值不动。
//   - 打印轨（detail / library / doc-editor / 首页条目编辑）：`PRINT_MAX_SIDE = 2400`。
//     这些图会被打印或二次裁剪，1600 只有约 136dpi（A4 需 216dpi ≈ 2525 长边），
//     打印发虚。调用方显式传 `maxSide={PRINT_MAX_SIDE}` 才放宽，默认仍是 1280。
//   ⚠️ 只改这里不够：入口 `chooseMedia` 必须带 `sizeType:['original']`，
//      否则微信默认给压缩图，1280/2400 都无从谈起；上传侧 `UPLOAD_MAX_SIDE`
//      也已同步放宽到 2400，否则会被下一道当场吃回去。
const DEFAULT_MAX_SIDE = 1280
/** 打印/二次裁剪轨的预压上限（与 services/api.ts 的 UPLOAD_MAX_SIDE 对齐） */
export const PRINT_MAX_SIDE = 2400
const COMPRESS_QUALITY = 80
// 离屏 Canvas 的尺寸硬上限（px）。
// 依据微信官方文档（canvas 组件 Bug & Tip 07）：
//   「Canvas 2D（新接口）需要显式设置画布宽高，默认 300*150，最大 1365*1365；
//     避免设置过大的宽高，在安卓下会有 crash 的问题」。
// 故取 1365 为安全上限：超过此值在部分机型会 crash / 报 set width out of range。
// ⚠️ 离屏 canvas 的 CSS 显示尺寸恒为 MAX_CANVAS_SIDE × MAX_CANVAS_SIDE（见 OffscreenCanvas 渲染），
//    缓冲尺寸 ≤ 此值，导出时显式传 width/height（≤ CSS），语义确定、不依赖布局时序。
const MAX_CANVAS_SIDE = 1365
// CSS 尺寸上限（css 永远 == 本次导出缓冲，不会超过此值）
const CANVAS_CSS_SIDE = MAX_CANVAS_SIDE

const AI_ACTIONS: { action: ImageAction; label: string; icon: any }[] = [
  { action: 'auto', label: '自动调正', icon: Wand },
  { action: 'enhance', label: '智能高清', icon: Sparkles },
  // 去手写（erase_v2）本版暂不接入：功能不完善，入口先收起，实现保留待成熟后开放
]

// 智能高清的「推理模式」选项（方案 §3：CPU 轻量 SR）
//
// 🔴 思傅 2026-11-30：**x3/x4 全部取消，只保留 x2**。
//   依据（三条都实测过）：
//   ① 对 OCR 零收益 —— 一致性校验把两侧归一到同一锚点（≤1280），x3/x4 多认的字被抹平；
//   ② 对打印也不解决问题 —— 源是 828px 时 x4=3312px 仍是插值，放大不增加信息量；
//      源够大（≥2400，见 P0-1）时 x2 已到 4800px，远超 216dpi 所需的 2525；
//   ③ 成本实打实 —— x3 约 x2 的 2.2 倍耗时、x4 约 4 倍，且曾把侧车顶到 MemoryHigh。
//   故倍率不再是用户可选项，固定 x2（类型保留 `2` 以便调用方语义清晰；
//   后端仍收 1 = 「不放大」的增亮确认路径）。
type SRScale = 2
type SRMode = 'classical' | 'espcn'

/** 高清扩展固定倍率（x3/x4 已取消，不再给用户选） */
const SR_SCALE: SRScale = 2

/**
 * 智能高清的「基础画面模式」（用户直接点选，对应后端 enhance_preset）。
 * 清单：原图 / 增强并锐化 / 增亮 / 灰度 / 黑白。
 * 「高清扩展」（x2 超分）另立为独立分组（见 HD_EXTENSION），默认选中「原图」。
 * ⚠️ 「原图」与「高清扩展」**互斥**：原图＝不增强也不放大（见 HD_EXTENSION 注释）。
 */
const ENHANCE_PRESETS: { value: string; label: string; hint: string }[] = [
  { value: 'original', label: '原图', hint: '不增强' },
  { value: 'enhance', label: '增强并锐化', hint: '彩色·锐化' },
  { value: 'brighten', label: '增亮', hint: '偏暗/阴影' },
  { value: 'gray', label: '灰度', hint: '去色·留层次' },
  { value: 'bw', label: '黑白', hint: '文档·最清晰' },
]

/**
 * 高清扩展：把「超分放大」立为独立可选分组（任务 #91 标记「超分=高清扩展」）。
 *
 * 🔴 思傅 2026-11-30：**「原图」不参与超分，二者互斥**。
 *   原话：「既然是原图，为什么要进行超分」—— 语义上「原图」= 不做任何像素改动，
 *   放大也是改动；而且先选原图再点高清扩展时，旧代码 `hdPreset` 白名单漏了
 *   'original'，服务端会当成「调用方未指定」去 `detectMonoSource` 自动判成 bw/enhance，
 *   等于把用户明确要求的「原图」静默做成**硬二值化**（违背意图且不可逆）。
 *   现在：选中「原图」时高清扩展置灰并给出原因，`runEnhance` 另有守卫兜底。
 */
const HD_EXTENSION = { value: 'hd', label: '高清扩展', hint: 'x2 放大 · 仅增强模式' }

/**
 * 各模式滑杆语义（思傅 2026-10-22）：同一根「效果强度」杆在不同模式下含义不同，
 * 端点文案随之变化，避免「轻/重」词不达意。
 *  - bw：控制墨迹粗细（阈值偏置 + 形态学，幅度克制，两端不崩）
 *  - 其余：控制该模式的处理强度
 */
const SLIDER_HINT: Record<string, { title: string; left: string; right: string }> = {
  bw: { title: '墨迹粗细', left: '字细', right: '字粗' },
  gray: { title: '对比强度', left: '柔和', right: '鲜明' },
  brighten: { title: '提亮强度', left: '轻', right: '亮' },
  enhance: { title: '增强强度', left: '轻', right: '强' },
}

/** P1 强度档位：把"是否过头"的把控权交给用户 */
const ENHANCE_STRENGTHS: { value: 'weak' | 'medium' | 'strong'; label: string }[] = [
  { value: 'weak', label: '弱' },
  { value: 'medium', label: '中' },
  { value: 'strong', label: '强' },
]

/**
 * 思傅 2026-10-21：「黑白/灰度在有些图上好、有些图上不好」→ 强度从三档按钮改为**滑杆**，
 * 给默认值，不满意就自己拖到满意为止。滑杆归一化到 [0,1]，各模式映射到自己的合理区间：
 *  - brighten（增亮）：s=0 → 几乎不亮；s=1 → 提亮明显
 *  - enhance（增强并锐化）：s=0 → 轻提对比；s=1 → 强对比 + 强锐化
 *  - bw（黑白二值化）：s=0.5 = 稳健基准（背景白、字清晰）；s<0.5 字略细（防糊），
 *    s>0.5 字略粗（防断笔）。幅度克制，两端都不崩成黑团/全白
 *  - gray（灰度）：s 叠加轻微对比，让不同明暗的原图层次都合适
 *  - original：无效果，不展示滑杆
 */
const PRESET_SLIDER_DEFAULT = 0.5

const SR_MODES: { value: SRMode; label: string; hint: string }[] = [
  { value: 'classical', label: '标准', hint: '轻量锐化 · CPU 友好' },
  { value: 'espcn', label: '神经网络', hint: 'ESPCN · 细节更好 · 慢' },
]

export default function ImageEditor({
  visible, src, onCancel, onConfirm, onConfirmUploaded, highResCrop = false, autoAction = null, enableSaveToInbox = true,
  cropOnly = false, confirmText, cropTargetLabel, initialCrop, cropKey, maxSide = DEFAULT_MAX_SIDE,
}: ImageEditorProps) {
  const [currentSrc, setCurrentSrc] = useState(src)
  const [naturalW, setNaturalW] = useState(0)
  const [naturalH, setNaturalH] = useState(0)
  const [rotation, setRotation] = useState(0)
  const [crop, setCrop] = useState<Rect>(DEFAULT_CROP)
  const [imgW, setImgW] = useState(0)
  const [imgH, setImgH] = useState(0)
  const [busy, setBusy] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
  // framing=true：主动裁剪模式，显示裁剪框/遮罩/手柄。
  // ⭐ 思傅 2026-10-19 定：裁剪功能**默认关闭**（打开编辑器不显示裁剪框），
  //    用户点底部「裁剪」按钮才启用（按钮随之变为「确定裁剪」），调好框后点
  //    「确定裁剪」完成裁剪。cropOnly 模式（#150 页内裁剪入图）整页即为裁剪
  //    服务，保持初始启用，行为无回归。
  const [framing, setFraming] = useState(!cropOnly)
  const [previewError, setPreviewError] = useState(false)
  // 智能高清：默认「原图（不处理）」，用户显式选模式才出预览。
  // 原默认档是「黑白」且点开即整图硬二值化，彩色插图/照片/几何图灰阶全丢，
  // 是「处理得不适合正常阅读」的头号来源（方法论 §10.7 已登记）。
  // 处理模式仅「高清扩展」分组下使用。
  // 倍率已取消 x3/x4（思傅 2026-11-30），固定 x2 ⇒ 不再是 state，用常量 SR_SCALE。
  const [srMode, setSrMode] = useState<SRMode>('classical')
  // ── P1 后续：多模式预览自选 ────────────────────────────────────────────
  /** 五模式预览图（后端 multi_modes 一次产出），键为模式名 */
  const [modeThumbs, setModeThumbs] = useState<Record<string, { url: string }>>({})
  /** 当前选中的模式（后端未指定时由智能默认档给出） */
  // D-149：iOS 默认「增亮」预览，其它端保持原默认「增强」
  const [activePreset, setActivePreset] = useState<string>(cameraDefaultPreset())
  /** 强度档位 */
  const [enhanceStrength, setEnhanceStrength] = useState<'weak' | 'medium' | 'strong'>('medium')
  /** ⭐ 思傅 2026-10-21：画面模式强度滑杆（0~1，默认 0.5），实时重算预览 */
  const [presetSlider, setPresetSlider] = useState(PRESET_SLIDER_DEFAULT)
  /** 多模式预览的「原图底稿」：换模式时以它为输入重新生成，避免在处理结果上二次叠加增强 */
  const [enhanceBase, setEnhanceBase] = useState<string>('')
  const [srPanelOpen, setSrPanelOpen] = useState(false)
  /**
   * 智能高清面板中选中的模式：基础画面模式（'original'|'enhance'|'brighten'|'gray'|'bw'）
   * 或「高清扩展」('hd')。默认 'original'——点开不做任何处理，
   * 由用户显式选模式；点「确定」时据此决定走 enhance_preset 还是 sr_scale 路径。
   */
  const [activeMode, setActiveMode] = useState<'original' | 'enhance' | 'brighten' | 'gray' | 'bw' | 'hd'>('original')

  // ── 去手写：框选补擦 + 对比 + 撤销（方案 §5.10 R1/R2）────────────────────
  // eraseMode=true：用户在 result 图上划框，圈出「自动漏擦的手写」
  const [eraseMode, setEraseMode] = useState(false)
  /**
   * ⭐ 红/蓝笔卷模式（v18.2）：开启后 erase_v2 走 `erase_mode='color'`
   * （仅彩色笔迹通道 + 印刷保护闸）。背景：红笔批改/作答卷上，深色墨迹与
   * 布局槽位通道对红笔清除零贡献，却会把印刷正文连同红笔一起吞掉
   * （实测 mask 内被删像素 42.5% 是印刷）。黑笔/铅笔卷保持默认 union。
   */
  const [colorPenMode, setColorPenMode] = useState(false)
  /** 已圈选区域（归一化）。点「应用去手写」时作为 manual_regions 透传给后端 */
  const [eraseRects, setEraseRects] = useState<EraseRegion[]>([])
  /** 跟随手指的虚框（显示坐标 px），仅用于实时反馈，松手后转为 eraseRects */
  const [eraseDrag, setEraseDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const eraseDragRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  /**
   * 去手写步骤栈：每成功擦除一次就压入「擦除前」的图。
   * 栈顶即对比用的「擦除前」图，撤销=弹栈并回显。
   */
  const [eraseStack, setEraseStack] = useState<string[]>([])
  /** 对比模式开关：左侧显示擦除前、右侧显示擦除后 */
  const [compareMode, setCompareMode] = useState(false)
  /** 对比滑杆位置 0~1：左侧露出「擦除前」的比例 */
  const [compareRatio, setCompareRatio] = useState(0.5)
  // 编辑模式：矩形裁剪 / 四角透视（互斥）。默认矩形，行为与历史一致。
  const [cornerMode, setCornerMode] = useState<CornerMode>('rect')
  // 四角归一化坐标，顺序 [tl,tr,br,bl]
  const [quad, setQuad] = useState<Corner[]>(DEFAULT_QUAD)
  // 当前拖拽中的角点索引（用于高亮）
  const [activeCorner, setActiveCorner] = useState<number | null>(null)
  // 离屏 canvas 的 CSS 显示尺寸：**每次导出前同步为本次缓冲尺寸**（见 waitCanvasCss 说明）。
  // 初始为上限方框，导出时会被覆盖为 bufW×bufH。
  const [canvasCss, setCanvasCss] = useState<{ w: number; h: number }>({ w: CANVAS_CSS_SIDE, h: CANVAS_CSS_SIDE })

  const canvasNodeRef = useRef<any>(null)
  /**
   * D-106：高分裁剪「相对 src 原图的有效框」。
   *  undefined = 原图未被本地加工，确认时用当前 crop 框走后端高分裁（D-093 正常路径）；
   *  Rect      = 已点过「确定裁剪」，记下当时应用的框，确认时仍用该框从原图高分裁；
   *  null      = 之后又做了旋转/AI/二次框选，框已不能映射回原图 ⇒ 只回传 currentSrc。
   * ⛔ 绝不能拿「加工后被重置为全图的 crop」去裁 src 原图 —— 那会把整页当结果存入。
   */
  const highResBoxRef = useRef<Rect | null | undefined>(undefined)
  /**
   * 🔴 D-183：`autoAction` 只对「一次打开」生效**一次**。
   *
   * 事故（思傅 2026-11-29 真机）：自动调正效果不理想 → 点「重置」→ 图回到原样，
   * 但紧接着又自己跑了一遍自动调正，**退不回之前的状态**。
   * 根因：重置走 `handleReset → openImage(src)`，会用原图尺寸 `setNaturalW/H`；
   * 而下面「自动执行 AI」的 effect 依赖里有 `naturalW`，尺寸一变就被重新触发，
   * 而 `autoAction` 是父组件传的 prop、编辑器改不掉它 ⇒ 同一个动作被反复重放。
   * 这里记住「已执行过的 src|action|框」组合，同一组合绝不二次执行；
   * 换图 / 重新打开（第一个 effect）时清空，保证下次打开仍会按需自动处理。
   */
  const autoActionDoneRef = useRef('')
  /**
   * 🔴 D-184：`autoAction` 的**打开代次**守卫（比字符串去重更硬）。
   *
   * 事故（思傅 2026-11-29 真机，第二次报同一现象）：「等它处理完、还点开大图看过，
   * 才点重置，结果又自己跑了一遍自动调正 —— 不是请求在路上的问题」。
   * 说明 D-183 的字符串令牌（`src|action|cropKey`）在某些路径上没兜住：
   * 只要重置过程中那个 ref 被清过一次（例如父组件换了 src 值、或换图分支重入），
   * 令牌就重新变成「未执行」，effect 立刻再跑一遍。
   *
   * 新口径（语义即字面）：`autoAction` = 「**打开这次编辑器**时自动执行一次」。
   *   `openSeqRef` 只在「打开 / 换图」时 +1；`autoRanSeqRef` 记住已经跑过哪一次打开。
   *   重置不改 visible/src ⇒ 代次不变 ⇒ 无论别的 ref 怎么被清，都不会重跑。
   * 另加 `noAutoUntilRef` 时间锁：重置后 2s 内一律不自动执行（含父组件异步回填 src 的情况）。
   */
  const openSeqRef = useRef(0)
  const autoRanSeqRef = useRef(-1)
  const noAutoUntilRef = useRef(0)
  /**
   * 🔴 D-183：AI 处理「运行代次」。重置 / 换图时自增，作废仍在路上的请求。
   *
   * 事故同源：点「重置」后图片先回到原样，紧接着**又在处理的旧结果返回**并把预览换成
   * 处理过的图 —— 用户看到的就是「重置后又自动调正了一次」。只拦 effect 重放不够，
   * 请求已经发出的那一发必须能被作废，否则它回来照样覆盖。
   */
  const aiSeqRef = useRef(0)
  /**
   * 🔴 P-073 / S1a：当前预览图的「库内身份」**唯一事实源**。
   *
   * 铁律：`key` 与 `src` 原子地一起变 —— 所以组件内**禁止裸调 `setCurrentSrc`**，
   * 一律走 `applyImage()`。3434 行的组件里手写调用点太多，逐处维护 key 必漏；
   * 漏一处的后果是「旧 key 配新图 ⇒ 保存时把上一步的图归档」（存错图）。
   * 双保险还有一道：`handleSave` 会再校验 `currentRef.current.src === currentSrc`，
   * 不等只退化为重新上传，绝不会错。
   */
  const currentRef = useRef<CurrentImage>({ src, key: keyFromStorageUrl(src), thumbKey: null, meta: null, fresh: false })
  /**
   * 「这张图已经保存过」的记忆（防复用 key 时连点保存建出两条记录）。
   *
   * 旧路径靠后端 `uploadImage(purpose=save)` 内部按 file_hash 去重，天然幂等；
   * 复用 key 的路径不经过上传，没有那道去重，所以必须自己记账。
   * 图一变（applyImage）即作废。
   */
  const savedRef = useRef<{ src: string; id: string } | null>(null)
  /**
   * 「增强底稿」对应的 key（智能高清面板切回原图/取消时恢复用）。
   * 底稿可能来自 sourceOverride（上一次的底稿），那种情况拿不准 key ⇒ 记 null（安全退化）。
   */
  const enhanceBaseKeyRef = useRef<string | null>(null)

  /**
   * 🔴 D-184：多步回退栈（思傅 2026-11-29：「增加一个回退按钮，可以回退到上一次的操作，
   * 继续点就回退到上上次」）。
   *
   * 与「去手写步骤栈」的区别：那只管擦除一条线，这里管**所有会改图的动作**——
   * 自动调正 / 智能高清 / 去手写 / 旋转 / 确定裁剪，每一步都压一份「动作前」的快照，
   * 点一次回退弹一层。重置也入栈，误点重置同样能退回来。
   */
  const historyRef = useRef<EditorSnapshot[]>([])
  /** 栈深镜像（ref 不触发渲染，按钮置灰要靠 state） */
  const [historyLen, setHistoryLen] = useState(0)
  /** 回退栈上限：够用且不会把内存/临时文件拖垮 */
  const HISTORY_MAX = 20
  /** 强度滑杆拖动节流定时器（顶部声明，遵守 hooks 调用顺序） */
  const sliderTimerRef = useRef<any>(null)
  const dragRef = useRef<{
    target: DragTarget
    startX: number
    startY: number
    start: Rect
    /** target==='corner' 时的角点索引 */
    cornerIndex?: number
  } | null>(null)
  // 容器相对视口的位置；每次触摸前都会重新测量，避免布局变化后坐标漂移
  const boxRectRef = useRef<{ left: number; top: number }>({ left: 0, top: 0 })
  // 触摸层相对视口的位置（含 -24 外扩）；用它本身的坐标系算触摸点，避免父级 inset 带来的偏移
  const layerRectRef = useRef<{ left: number; top: number }>({ left: 0, top: 0 })
  /**
   * 触摸层是否已测量过。
   *
   * ⭐ 思傅 2026-11-17「裁剪时系统卡住、点任何按钮都没反应」修复：
   *   旧实现在 **每次 touchstart** 里都走一遍 `createSelectorQuery().exec()`，并在**异步回调里**
   *   才写 `dragRef`。两个后果：
   *    ① 手势起手到 dragRef 落地之间有异步间隙，快速拖动时 move 先到、dragRef 还是空 ⇒ 拖不动，
   *       用户感受就是「卡住了」；
   *    ② 手指反复按下/抬起会堆积一串 SelectorQuery，主线程被查询+回调挤满 ⇒ 整层按钮都点不动。
   *   现在改为：先用**已缓存**的矩形同步判定（有缓存就不再查询），只在首次进入裁剪或布局变化时
   *   后台补测一次，手势路径彻底同步。
   */
  const layerMeasuredRef = useRef(false)
  const measureLayer = (cb?: () => void) => {
    Taro.createSelectorQuery()
      .select('#cropTouchLayer')
      .boundingClientRect((rect) => {
        const r = Array.isArray(rect) ? rect[0] : rect
        if (r) {
          layerRectRef.current = { left: r.left, top: r.top }
          layerMeasuredRef.current = true
        }
        cb?.()
      })
      .exec()
  }

  const measureBox = (cb?: () => void) => {    Taro.createSelectorQuery()
      .select('#imgEditorBox')
      .boundingClientRect((rect) => {
        const r = Array.isArray(rect) ? rect[0] : rect
        if (r) boxRectRef.current = { left: r.left, top: r.top }
        cb?.()
      })
      .exec()
  }

  /**
   * 依据原图尺寸，按 contain 计算「显示尺寸」imgW/imgH。
   * 注意：不取整（保留小数），保证盒子宽高比与原图严格一致，
   * 这样 <TaroImage mode="aspectFit"> 会**精确铺满**盒子、无黑边/留白，
   * 从而「屏幕上框选的范围」与「导出区域」一一对应（修复裁剪范围不一致）。
   */
  const resetBox = (w: number, h: number) => {
    setNaturalW(w)
    setNaturalH(h)
    const win = getWindowSize()
    // D-126：预览区左右各留 EDGE_SAFE_PADDING（手势安全带），可用宽度必须同步扣掉，
    // 否则 imgW 会按旧宽度算 ⇒ 盒子比容器宽 ⇒ 裁到容器外/被压扁。
    const availW = win.width - EDGE_SAFE_PADDING * 2
    /**
     * ⭐ 思傅 2026-11-18（D-084）：旧值 `windowHeight - 260` 是拍脑袋估的。
     * 资料库 PDF 出的页图是竖长图，真机底部工具栏比估算更高时，按这个高度
     * contain 出来的 imgH 会**超出预览区**，裁剪框的上边/下边（连角手柄）
     * 落到顶栏或工具栏下面，手指抓不到 ⇒ 表现成「只能左右调整、不能上下调整」。
     * 现在先量真实的预览容器高度再定尺寸；同步给一个保守值避免首帧溢出。
     */
    const apply = (availH: number) => {
      const scale = Math.min(availW / w, availH / h, 1)
      setImgW(w * scale)
      setImgH(h * scale)
      // 图片尺寸变了 ⇒ 触摸层位置也跟着变，旧缓存必须作废并重测，
      // 否则 onTouchStart 拿的是「下载完成前」的矩形，换算出来的 ry 整体偏移。
      layerMeasuredRef.current = false
      // 布局刷新后再量；同步量会拿到上一张图的 left/top（居中布局下位置随尺寸变）
      setTimeout(() => { measureLayer(); measureBox() }, 60)
    }
    apply(win.height - 340)
    Taro.createSelectorQuery()
      .select('#imgEditorPreview')
      .boundingClientRect((rect) => {
        const r = Array.isArray(rect) ? rect[0] : rect
        if (r && r.height > 120) apply(r.height - 8)
      })
      .exec()
  }

  /** 远程图先下载到本地，确保后续裁剪/AI 全程基于本地文件（与识别页一致、稳定） */
  const toLocalIfRemote = async (u: string): Promise<string> => {
    if (!isRemoteImageUrl(u)) return u
    try {
      const dl: any = await downloadWithTimeout(u, 30000)
      return dl?.tempFilePath || u
    } catch {
      return u
    }
  }

  /**
   * 🔴 P-073 / S1a：**唯一**的「换预览图」写入口。
   *
   * 所有改变主图的路径（后端处理结果 / 旋转 / 裁剪 / 本地预览 / 回退 / 重置）
   * 都必须经它，禁止再裸调 `setCurrentSrc`。第二个参数是这张图在库里的 key：
   *  - 后端刚返回、已入库（含 original 高分）→ 传 `data.key`；
   *  - 本地 Canvas 加工（旋转/裁剪/预览）→ 传 `null`（与库内那份已不是同一张）。
   *
   * key 为空时 `handleSave` 老实走「下载 → 重新上传」老路径，行为与改动前一致。
   */
  const applyImage = (
    nextSrc: string,
    key: string | null,
    thumbKey?: string | null,
    meta?: ImageArchiveMeta | null,
    /** 只有「后端本次真的产出了新图」才传 true；默认 false = 交给后端按 hash 去重 */
    fresh = false,
  ) => {
    currentRef.current = {
      src: nextSrc,
      key: key || null,
      thumbKey: thumbKey || null,
      // 没有 key 就没有「库内那份图」，元数据也无意义（本地加工后宽高已经变了）
      meta: key ? (meta || null) : null,
      fresh: !!(key && fresh),
    }
    // 图变了 ⇒ 上一次的「已保存」记账失效（用户改完再点保存必须真的落一条）
    savedRef.current = null
    setCurrentSrc(nextSrc)
  }

  /**
   * P0-3 / P-073 S2：把一次「旋转 / 裁剪」交给后端 `crop-box` 执行，绕开 Canvas 1365 墙。
   *
   * 为什么要绕：微信 Canvas 2D 单边最大 1365（官方 Bug & Tip 07，安卓设大了 crash）。
   * 本地导出必然把长边钳到 1365 —— 2400px 的图转一下只剩 1365px，且**无法靠调参解决**。
   * 后端在同一张图上 `rotate` + `extract` + PNG 直出 + ingest，输出即 original 全分辨率。
   *
   * 分支由 `planHighResExport()` 决定（纯函数，验证模块 A 组直接跑）：
   *  - 图已在库（有 key）→ 直接 crop-box，源是 original
   *  - 本地图 ≤1365 → 返回 false，调用方走本地 Canvas（更快且无质量损失）
   *  - 本地图 >1365 → 先上传入库，再 crop-box
   *
   * ⚠️ 上传用 `purpose='attach'`（持久化但不建条目）而不是 `temp`：
   *    `temp` 是 ref_count=0、24h 被孤儿 GC 回收的中间态，而这个 key 接下来会成为
   *    `currentRef.key` 被「保存」直接复用（S1a），被回收就等于存了一张空图。
   *
   * @returns true = 后端已完成（调用方**不要**再跑本地 Canvas）；false = 应退回本地
   */
  const runHighResExport = async (
    op: 'rotate' | 'crop',
    rotationDeg: number,
    box: Rect,
  ): Promise<boolean> => {
    const cur = currentRef.current
    const plan = planHighResExport({
      op,
      hasKey: !!cur.key,
      longSide: Math.max(naturalW, naturalH),
      // P-073 §五/§七 灰度开关：关掉时连「有 key 必走后端」也让位，完全回到本地 Canvas
      backendEnabled: readEditorBackendExport(),
    })
    if (plan.mode === 'local') {
      console.log(`[editor] ${op} 走本地 Canvas：${plan.reason}`)
      return false
    }

    let imageUrl = cur.src
    if (!cur.key) {
      console.log(`[editor] ${op} 需先上传原图入库：${plan.reason}`)
      // 后端读不到手机本地文件（wxfile:// / http://tmp/…），必须先入库
      const up = await uploadImage(cur.src, { purpose: 'attach' })
      if (!up?.url) throw new Error('原图上传失败，请重试')
      imageUrl = up.url
    }

    const res = await cropBoxHighRes({
      image_url: imageUrl,
      box,
      rotation: ((Math.round(rotationDeg) % 360) + 360) % 360,
    })
    if (!res?.key || !res?.url) throw new Error('后端未返回处理结果')

    // fresh=true：这是后端本次真的产出的新图 ⇒ 后续「保存」可就地归档、不再重传
    applyImage(res.url, res.key, res.thumb_key ?? null, null, true)
    setRotation(0)
    /**
     * ⚠️ 坐标系：`res.width/height` 是 **original** 尺寸，而 `res.url` 指向的是
     * **display** 档（`displayMaxEdge=1600`，见 image-pipeline）。两者不等时
     * （例如旋转后 2400×3200），若拿 original 尺寸当预览尺寸，裁剪框/手势坐标
     * 会与真实显示图错位 ⇒ 框选位置整体偏移。所以这里按**预览图**取尺寸。
     */
    try {
      const shown = await Taro.getImageInfo({ src: res.url })
      resetBox(shown.width, shown.height)
    } catch {
      // 取不到就退回后端尺寸（宁可框略偏，也不要让编辑态尺寸为 0）
      resetBox(res.width, res.height)
    }
    console.log(
      `[editor] ${op} 走后端 crop-box：${res.width}x${res.height}（绕开 Canvas ${MAX_CANVAS_SIDE} 墙）`,
    )
    return true
  }

  /**
   * 取一份「此刻」的快照（D-184）。
   *
   * 为什么要拆 capture / commit 两步：异步操作（AI 处理、裁剪导出）要等成功才入栈，
   * 而成功时组件里读到的 state 可能已被改过。做法是**动作开始前先 capture**，
   * 成功后再 commit —— 失败的操作不入栈，回退不会退到从未存在过的中间态。
   */
  const captureSnapshot = (): EditorSnapshot => ({
    src: currentSrc,
    // P-073 / S1a：快照带身份，回退后不会「旧图配新 key」
    key: currentRef.current.key,
    thumbKey: currentRef.current.thumbKey,
    meta: currentRef.current.meta,
    fresh: currentRef.current.fresh,
    rotation,
    naturalW,
    naturalH,
    crop,
    framing,
    cornerMode,
    quad,
    enhanceBase,
    activePreset,
    eraseStack,
  })

  const commitHistory = (snap: EditorSnapshot) => {
    const st = historyRef.current
    st.push(snap)
    if (st.length > HISTORY_MAX) st.shift()
    setHistoryLen(st.length)
  }

  /** 同步入栈（适用于没有异步失败的即时动作，如「重置」） */
  const pushHistory = () => commitHistory(captureSnapshot())

  /**
   * 回退一步（D-184）。
   *
   * 语义：把预览与编辑态整体还原到「上一次改变图的操作之前」。
   * 连续点击逐层回退，直到栈空（按钮置灰）。
   * ⚠️ 必须同时 `aiSeqRef` 自增：回退要作废在途请求，否则旧结果回来又把图换掉
   * （与「重置后又自己跑一遍」同源，见 D-183）。
   */
  const handleUndo = () => {
    if (busy || aiBusy) {
      Taro.showToast({ title: '正在处理，请稍候再回退', icon: 'none' })
      return
    }
    const snap = historyRef.current.pop()
    if (!snap) {
      Taro.showToast({ title: '没有可回退的操作了', icon: 'none' })
      return
    }
    aiSeqRef.current += 1
    setBusy(false)
    setAiBusy(false)
    hideLoadingSafe()
    // P-073 / S1a：连「库内身份」一起还原——否则旧 key 配回退后的图 = 存错图
    applyImage(snap.src, snap.key, snap.thumbKey, snap.meta, snap.fresh)
    setRotation(snap.rotation)
    setNaturalW(snap.naturalW)
    setNaturalH(snap.naturalH)
    if (snap.naturalW > 0 && snap.naturalH > 0) resetBox(snap.naturalW, snap.naturalH)
    setCrop(snap.crop)
    setQuad(snap.quad)
    setCornerMode(snap.cornerMode)
    setActiveCorner(null)
    setFraming(snap.framing)
    setEnhanceBase(snap.enhanceBase)
    setActivePreset(snap.activePreset)
    setEraseStack(snap.eraseStack)
    // 产物态一律清干净：回退后停在旧图上，不能还挂着新图的缩略图/框选
    setModeThumbs({})
    setEraseRects([])
    setEraseDrag(null)
    setEraseMode(false)
    setCompareMode(false)
    setSrPanelOpen(false)
    // 回退目标的图是本地成品，框已不能映射回 src 原图 ⇒ 确认时只回传 currentSrc
    highResBoxRef.current = null
    layerMeasuredRef.current = false
    setHistoryLen(historyRef.current.length)
    Taro.showToast({ title: '已回退一步', icon: 'none' })
  }

  /** 打开一张图：远程先落本地，再读尺寸并算展示盒 */
  const openImage = async (target: string) => {
    setPreviewError(false)
    // D-106：换图/重置 ⇒ 原图坐标系重建，旧的高分裁框作废
    highResBoxRef.current = undefined
    // P-073 / S1a：库内图（自家 storage URL）打开时保留 key ⇒ 第一次保存就能复用它
    const originKey = keyFromStorageUrl(target)
    const local = await toLocalIfRemote(target)
    try {
      const info = await Taro.getImageInfo({ src: local })
      applyImage(local, originKey)
      resetBox(info.width, info.height)
    } catch {
      setPreviewError(true)
      Taro.showToast({ title: '图片读取失败', icon: 'none' })
      const win = getWindowSize()
      setImgW(win.width - EDGE_SAFE_PADDING * 2)
      setImgH(Math.round((win.width - EDGE_SAFE_PADDING * 2) * 0.75))
    }
  }

  // 打开/换图：复位所有状态并加载。
  // ⭐ 关键：组件从不卸载（if (!visible) return null），故跨会话的全部「会话态」都必须在此清空，
  //    否则下一张图会残留上一张图的滤镜预览/增强底稿/去手写步骤等（问题①：选择效果栏残留旧图、智能高清主图被旧底稿替换）。
  useEffect(() => {
    if (!visible || !src) return
    // P-073 / S1a：开图即记下「这张图在库里的身份」（自家 storage URL 才有 key）
    applyImage(src, keyFromStorageUrl(src))
    enhanceBaseKeyRef.current = null
    // 基础编辑态
    setRotation(0)
    // P-031：候选框预置（绝对不信任外部传值，一律过 clampCrop 收敛到图内）
    setCrop(initialCrop ? clampCrop(initialCrop) : DEFAULT_CROP)
    // D-106：换图/重开必须清空「相对原图的有效框」，否则上一图的框会带到下一图
    highResBoxRef.current = undefined
    setQuad(DEFAULT_QUAD)
    setCornerMode('rect')
    setActiveCorner(null)
    setBusy(false)
    setAiBusy(false)
    setFraming(!!cropOnly)
    // 触摸层矩形缓存作废：每次打开/换图都重新量一次（布局/图片尺寸都变了）
    layerMeasuredRef.current = false
    // 裁剪模式开局就测一次，保证首帧手势即可同步命中
    if (cropOnly) setTimeout(() => measureLayer(), 50)
    setPreviewError(false)
    setNaturalW(0)
    setNaturalH(0)
    canvasNodeRef.current = null
    // 智能高清 / 滤镜预览缓存（问题①核心残留项）
    setModeThumbs({})
    // D-149：iOS 默认档为增亮（与 dispatchAi 的默认预览一致），其它端保持原默认
    setActivePreset(cameraDefaultPreset())
    setEnhanceStrength('medium')
    setPresetSlider(PRESET_SLIDER_DEFAULT)
    setEnhanceBase('')
    setActiveMode('bw')
    setSrPanelOpen(false)
    setSrMode('classical')
    // 去手写步骤栈 / 框选
    setEraseMode(false)
    setEraseRects([])
    setEraseDrag(null)
    setEraseStack([])
    // 对比态
    setCompareMode(false)
    setCompareRatio(0.5)
    // 红/蓝笔卷模式随图重置
    setColorPenMode(false)
    // D-183：新一次打开 ⇒ 允许 autoAction 再执行一次（内部按 src|action 去重）；
    // 同时作废上一张图仍在路上的 AI 请求，避免换图后旧结果回填
    autoActionDoneRef.current = ''
    // D-184：新一次打开 / 换图 ⇒ 代次 +1，autoAction 可以对新图再跑一次
    openSeqRef.current += 1
    autoRanSeqRef.current = -1
    // 回退栈跨图无效：上一张图的历史不能用到这张图上
    historyRef.current = []
    setHistoryLen(0)
    aiSeqRef.current += 1
    void openImage(src)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, src, cropKey])

  // 打开后自动执行指定 AI 处理（等图片尺寸就绪后再跑，避免基于空图）
  useEffect(() => {
    if (!visible || !autoAction || aiBusy || busy) return
    if (!naturalW) {
      // 图未就绪不静默吞掉：若是「无法读取尺寸」,给用户明确提示,避免「点了没反应」的错觉
      if (previewError) {
        Taro.showToast({ title: '图片未就绪，请重新选择图片', icon: 'none' })
      }
      return
    }
    /**
     * 🔴 D-183：去重守卫（必须放在 naturalW 就绪判断**之后**，否则首帧未就绪会被误记成「已执行」）。
     * 同一张图 + 同一个动作 + 同一个候选框 = 只跑一次：
     * 重置 / 旋转 / AI 结果回填都会改 naturalW，若不拦，effect 会把 autoAction 反复重放，
     * 用户点「重置」后立刻又被自动调正一遍，永远回不到原状。
     */
    /**
     * 🔴 D-184：代次守卫（最硬的一道，放在尺寸就绪判断之后）。
     * 同一次「打开/换图」只允许自动执行一次；重置不改 visible/src ⇒ 代次不变 ⇒ 绝不重跑。
     * 时间锁再兜一层：重置后 2s 内即便父组件异步回填了图片，也不自动处理。
     */
    if (autoRanSeqRef.current === openSeqRef.current) return
    if (Date.now() < noAutoUntilRef.current) {
      autoRanSeqRef.current = openSeqRef.current
      return
    }
    autoRanSeqRef.current = openSeqRef.current
    const autoToken = `${src}|${autoAction}|${cropKey ?? ''}`
    if (autoActionDoneRef.current === autoToken) return
    autoActionDoneRef.current = autoToken
    // ⭐ 智能高清（enhance）不直接跑后端超分。
    //    外部入口（首页「最近题目 · …」、拍照识别页的「智能高清」按钮）此前传
    //    autoAction='enhance' → 这里直接 handleAi('enhance') → 后端默认 x2 高清放大，
    //    用户拿到的永远是「放大版原图」，而编辑器内点同一个按钮却是「先选模式
    //    （原图/增强并锐化/增亮/灰度/黑白/高清扩展）」。同一功能两条路径行为不一致
    //    （思傅 2026-10-20 反馈：「智能高清」调的是「高清放大」）。
    //    现在统一走 dispatchAi('enhance')：与编辑器内点按完全一致，先弹模式面板，
    //    由用户决定模式；「高清放大（超分）」仅作为面板里的「高清扩展」一项存在。
    if (autoAction === 'enhance') {
      void dispatchAi('enhance', '智能高清')
      return
    }
    const cfg = AI_ACTIONS.find((a) => a.action === autoAction)
    if (cfg) void handleAi(cfg.action, cfg.label)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, autoAction, naturalW, previewError])

  // ---------- 裁剪框手势 ----------
  const hitTarget = (touchX: number, touchY: number): DragTarget | null => {
    if (!framing) return null
    const left = crop.x * imgW
    const top = crop.y * imgH
    const right = (crop.x + crop.w) * imgW
    const bottom = (crop.y + crop.h) * imgH
    /**
     * ⭐ 2026-11-29（D-181）：命中判定重写。旧实现把四条边的距离混在一起排序，
     * 且半径下限只有 10px —— 真机手指触控面约 40px，在小图/矮图上上下边几乎点不中；
     * 手指落在「角与边之间」时又会随机给到另一条边，表现为「时好时坏、靠运气」。
     * 新实现分三层，每层只看自己该管的跨度，不再跨轴混比：
     *   ① 四角（各自半径内，优先）→ ② 四条边（只收「手指落在该边跨度内」的候选，
     *   按像素距离取最近）→ ③ 框内平移。
     * 半径随图短边收缩但不低于 MIN_HIT：宁可多抓一点，也别让用户点不中。
     */
    const MIN_HIT = 24
    const hit = Math.max(MIN_HIT, Math.min(HANDLE_HIT, Math.min(imgW, imgH) / 4))
    const dxL = Math.abs(touchX - left)
    const dxR = Math.abs(touchX - right)
    const dyT = Math.abs(touchY - top)
    const dyB = Math.abs(touchY - bottom)
    // 是否落在框的横向 / 纵向跨度内（含 hit 外扩）——决定哪两条边可抓
    const inSpanX = touchX >= left - hit && touchX <= right + hit
    const inSpanY = touchY >= top - hit && touchY <= bottom + hit
    if (!inSpanX && !inSpanY) return null

    // ① 四角优先：靠近角时若让边先判，会出现「想拉左边结果拖了上边」的错乱
    const cornerHit = Math.max(20, hit * 0.8)
    const corners: { key: DragTarget; d: number }[] = [
      { key: 'tl', d: Math.hypot(dxL, dyT) },
      { key: 'tr', d: Math.hypot(dxR, dyT) },
      { key: 'bl', d: Math.hypot(dxL, dyB) },
      { key: 'br', d: Math.hypot(dxR, dyB) },
    ]
    corners.sort((a, b) => a.d - b.d)
    if (corners[0].d <= cornerHit) return corners[0].key

    // ② 四条边：上下边只在横向跨度内、左右边只在纵向跨度内参与，避免跨轴抢手势
    const edges: { key: DragTarget; d: number }[] = []
    if (inSpanX) { edges.push({ key: 't', d: dyT }, { key: 'b', d: dyB }) }
    if (inSpanY) { edges.push({ key: 'l', d: dxL }, { key: 'r', d: dxR }) }
    edges.sort((a, b) => a.d - b.d)
    if (edges.length && edges[0].d <= hit) return edges[0].key

    // ③ 框内平移（离四边都超过 hit）
    if (touchX > left + hit && touchX < right - hit &&
        touchY > top + hit && touchY < bottom - hit) return 'move'
    // ④ 兜底：擦着边缘没进阈值（手指略偏）时仍交给最近边，别让用户「差一点抓不住」
    if (edges.length && edges[0].d <= hit * 1.5) return edges[0].key
    return null
  }

  /**
   * 命中四角手柄：返回最近且在 CORNER_HIT 半径内的角点索引（0..3），否则 null。
   * 坐标用「触摸层坐标系」（与 rect 裁剪一致，含 -24 外扩）。
   */
  const hitCorner = (touchX: number, touchY: number): number | null => {
    if (!framing || cornerMode !== 'quad') return null
    let best = -1
    let bestDist = Infinity
    for (let i = 0; i < 4; i++) {
      const px = quad[i][0] * imgW
      const py = quad[i][1] * imgH
      const d = Math.hypot(touchX - px, touchY - py)
      if (d <= CORNER_HIT && d < bestDist) { best = i; bestDist = d }
    }
    return best >= 0 ? best : null
  }

  const onTouchStart = (e: any) => {
    // ⭐ 同步起手（勿改回「测量回调里才设 dragRef」）：手势必须先落地，否则快速拖动会丢手。
    //    用已缓存的矩形算点；缓存缺失/布局可能变化时，仅后台补测一次，不阻塞本次判定。
    const t = e.touches && e.touches[0]
    if (!t) return
    /**
     * D-125/D-126（思傅 2026-11-21）：屏幕**左右边缘**那条窄带是**系统返回手势**的触发区
     * —— iOS 侧滑返回、安卓全面屏手势都吃这一条，而且小程序侧关不掉
     * （页面配置 `disableSwipeBack` 自微信 7.0.5 起失效，详见 lib/op-draft.ts 顶部）。
     *
     * 这里**主动不接管**：贴边起手时裁剪框不动，并就地提示一次「往里侧挪一点」。
     * 为什么不硬抢：抢也抢不过（系统手势在 WebView 之外），硬接只会造成
     * 「框动了一半、然后整页被弹走」的双重错乱，比不响应更坑。
     *
     * D-126 起左右对称（安卓两侧边缘都能返回），阈值 30px；画布左右各留
     * EDGE_SAFE_PADDING=34px，所以**抓框线的起手点天然在守卫之外**，本守卫只吃掉
     * 图片外那段黑边 —— 不会出现「点了框线没反应」。
     */
    const winW = windowWidth()
    if (t.clientX <= EDGE_GUARD_PX || t.clientX >= winW - EDGE_GUARD_PX) {
      const now = Date.now()
      if (now - lastEdgeTipAt > 8000) {
        lastEdgeTipAt = now
        Taro.showToast({ title: '贴屏幕左右边缘拖会被系统当成返回，抓框线里侧一点更稳', icon: 'none', duration: 2600 })
      }
      return
    }
    const begin = () => {
      const rx = t.clientX - layerRectRef.current.left - 24
      const ry = t.clientY - layerRectRef.current.top - 24
      // 四角模式优先命中角点
      const ci = hitCorner(rx, ry)
      if (ci !== null) {
        dragRef.current = { target: 'corner', cornerIndex: ci, startX: rx, startY: ry, start: { ...crop } }
        setActiveCorner(ci)
        return
      }
      if (cornerMode === 'quad') return // 四角模式下不响应矩形框手势
      const target = hitTarget(rx, ry)
      if (!target) return
      dragRef.current = { target, startX: rx, startY: ry, start: { ...crop } }
    }
    begin()
    if (!layerMeasuredRef.current) measureLayer()
  }

  /** 拖动帧节流：16ms 内多次 move 只取最后一帧，避免大图上高频 setState 把渲染层压死 */
  const lastMoveTsRef = useRef(0)
  const onTouchMove = (e: any) => {
    const drag = dragRef.current
    if (!drag) return
    const t = e.touches && e.touches[0]
    if (!t) return
    const now = Date.now()
    if (now - lastMoveTsRef.current < 16) return
    lastMoveTsRef.current = now
    const rx = t.clientX - layerRectRef.current.left - 24
    const ry = t.clientY - layerRectRef.current.top - 24

    // 拖动四角：直接按触摸位置更新该角归一化坐标
    if (drag.target === 'corner' && drag.cornerIndex != null) {
      const i = drag.cornerIndex
      const nx = clamp(rx / imgW, 0, 1)
      const ny = clamp(ry / imgH, 0, 1)
      const next = quad.map((p, idx): Corner => (idx === i ? [nx, ny] : [p[0], p[1]]))
      // 退化保护：面积过小或自交（非凸）拒绝该次移动，避免提交非法四边形
      if (isValidQuad(next)) setQuad(next)
      return
    }

    const dx = (rx - drag.startX) / imgW
    const dy = (ry - drag.startY) / imgH
    setCrop(clampCrop(applyDrag(drag.start, drag.target, dx, dy)))
  }

  const onTouchEnd = () => {
    dragRef.current = null
    setActiveCorner(null)
  }

  // 点击预览区：重新进入裁剪模式（从「已裁剪/AI 后」的干净态切回可框选）
  const enterFraming = () => {
    if (aiBusy) return
    // 智能高清面板打开期间，点图片不进入裁剪模式（避免裁剪框遮罩盖住模式预览）
    if (srPanelOpen) return
    /**
     * D-181：进入裁剪前必须作废触摸层矩形缓存并重测。
     * 图片在「旋转 / 确认裁剪 / 智能高清」之后尺寸与居中位置都会变，而缓存只在
     * resetBox/openImage 里失效；从非裁剪态点进来时若沿用旧 left/top，换算出的
     * rx/ry 会整体偏移 —— 命中判定时对时错，正是「时好时坏」的第二个来源。
     */
    layerMeasuredRef.current = false
    setFraming(true)
    setTimeout(() => measureLayer(), 50)
  }

  // ══════════════════════════════════════════════════════════════════════
  // 去手写补正：框选补擦 / 对比 / 撤销（方案 §5.10 R1 / R2）
  //
  // 设计动机：自动检测不可能覆盖 100%（GT 回归里「7题细笔画+括号碎裂」这类
  // 硬边界实测就漏检）。与其继续加判据（边际收益递减且互相干扰，见 §5.7），
  // 不如给用户一条 **5 秒就能修好** 的通道：圈住漏擦的手写 → 后端无条件并入
  // mask → 实测圈选区擦净率 100%。
  // ══════════════════════════════════════════════════════════════════════

  /** 栈顶 = 最近一次擦除「之前」的图（对比左半 & 撤销目标） */
  const beforeSrc = eraseStack.length > 0 ? eraseStack[eraseStack.length - 1] : null

  /** 进入/退出框选补擦模式 */
  const toggleEraseMode = () => {
    if (busy || aiBusy) return
    if (eraseMode) {
      setEraseMode(false)
      setEraseRects([])
      eraseDragRef.current = null
      setEraseDrag(null)
      return
    }
    if (!beforeSrc) {
      Taro.showToast({ title: '请先做一次「去手写」，再圈选漏擦部分', icon: 'none' })
      return
    }
    setEraseMode(true)
    setFraming(false)
    setCompareMode(false)
    Taro.showToast({ title: '在图上划框圈住漏擦的手写，完成后点「应用去手写」', icon: 'none', duration: 2600 })
  }

  const onEraseTouchStart = (e: any) => {
    // 每次触摸前重新测量图片盒位置（父级 inset/缩放会漂移），用它自身的坐标系算点
    measureBox(() => {
      const t = e.touches[0]
      const rx = clamp(t.clientX - boxRectRef.current.left, 0, imgW)
      const ry = clamp(t.clientY - boxRectRef.current.top, 0, imgH)
      const d = { x0: rx, y0: ry, x1: rx, y1: ry }
      eraseDragRef.current = d
      setEraseDrag(d)
    })
  }

  const onEraseTouchMove = (e: any) => {
    const d = eraseDragRef.current
    if (!d) return
    const t = e.touches[0]
    const rx = clamp(t.clientX - boxRectRef.current.left, 0, imgW)
    const ry = clamp(t.clientY - boxRectRef.current.top, 0, imgH)
    const next = { ...d, x1: rx, y1: ry }
    eraseDragRef.current = next
    setEraseDrag(next)
  }

  const onEraseTouchEnd = () => {
    const d = eraseDragRef.current
    eraseDragRef.current = null
    setEraseDrag(null)
    if (!d || imgW <= 0 || imgH <= 0) return
    const x0 = Math.min(d.x0, d.x1)
    const x1 = Math.max(d.x0, d.x1)
    const y0 = Math.min(d.y0, d.y1)
    const y1 = Math.max(d.y0, d.y1)
    const w = (x1 - x0) / imgW
    const h = (y1 - y0) / imgH
    // 轻点误触会产生极小框 → 忽略（否则一次轻点就提交一个无意义区域）
    if (w < 0.015 || h < 0.015) {
      Taro.showToast({ title: '框太小，已忽略', icon: 'none', duration: 1200 })
      return
    }
    setEraseRects((rs) => [...rs, { x: x0 / imgW, y: y0 / imgH, w, h }])
  }

  const clearEraseRects = () => {
    setEraseRects([])
    eraseDragRef.current = null
    setEraseDrag(null)
  }

  /** 提交框选区域做局部重擦（manual_regions 透传给后端无条件并入 mask） */
  const applyEraseRegions = async () => {
    if (busy || aiBusy) return
    if (eraseRects.length === 0) {
      Taro.showToast({ title: '请先在图上划框圈住漏擦的手写', icon: 'none' })
      return
    }
    const regions = eraseRects
    setEraseMode(false)
    setEraseRects([])
    await handleAi('erase_v2', '去手写', { manual_regions: regions })
  }

  /** 撤销最近一次成功的去手写步骤（回显该步骤之前的图） */
  const undoErase = async () => {
    if (busy || aiBusy) return
    if (eraseStack.length === 0) {
      Taro.showToast({ title: '没有可撤销的去手写步骤', icon: 'none' })
      return
    }
    const last = eraseStack[eraseStack.length - 1]
    setEraseStack((s) => s.slice(0, -1))
    setEraseMode(false)
    setEraseRects([])
    setCompareMode(false)
    // 撤销目标是擦除前的图（本地成品，库里没有对应对象）⇒ key 置空
    applyImage(last, null)
    try {
      const info = await Taro.getImageInfo({ src: last })
      setRotation(0)
      setCrop(DEFAULT_CROP)
      setQuad(DEFAULT_QUAD)
      setCornerMode('rect')
      resetBox(info.width, info.height)
    } catch {
      /* 拿不到尺寸也先换图，不影响撤销本身 */
    }
    setFraming(false)
    Taro.showToast({ title: '已撤销上一步去手写', icon: 'success' })
  }

  /** 原图/结果对比（P3 对标夸克：滑杆拖动看差异） */
  const toggleCompare = () => {
    if (!beforeSrc) {
      Taro.showToast({ title: '还没有对比对象，请先做一次去手写', icon: 'none' })
      return
    }
    setCompareMode((v) => !v)
  }

  /**
   * D-068：旋转支持方向。dir=1 顺时针 90°（历史「旋转90°」），dir=-1 逆时针 90°。
   * 两者都走同一套「烘焙进图片本身」的导出链路，不新增第二份坐标系换算。
   */
  const handleRotate = async (dir: 1 | -1 = 1) => {
    if (busy || aiBusy) return
    // D-184：动作前取快照，成功后才入栈（失败不留假历史）
    const before = captureSnapshot()
    setBusy(true)
    Taro.showLoading({ title: '旋转中…', mask: false })
    try {
      // 把旋转「烘焙」进图片本身（导出整张旋转后的新图，fullFrame=true 不裁边），
      // 而不是仅做 CSS 旋转，这样预览/裁剪框/导出始终在同一坐标系，彻底消除旋转导致的错位。
      // -1 顺时针等价于 +270°，归一化后正好落进 drawAndExport 已支持的 270 分支。
      const nextRot = (rotation + dir * 90 + 360) % 360
      /**
       * 🔴 P0-3 / P-073 S2：图越过 Canvas 1365 墙时改由后端旋转。
       * 旧行为一律本地导出 ⇒ 2400px 的图转一下就只剩 1365px，且这是渲染器硬限、调参无解。
       * 后端失败**不阻断**：退回本地 Canvas（会截断，但至少转得动），失败原因留在日志。
       */
      let done = false
      try {
        done = await runHighResExport('rotate', nextRot, FULL_BOX)
      } catch (e) {
        console.warn('[editor] 旋转走后端失败，回退本地 Canvas（结果受 1365 限制）', e)
      }
      if (!done) {
        const out = await exportEdited(nextRot, true)
        const info = await Taro.getImageInfo({ src: out })
        // P-073 / S1a：Canvas 旋转出来的是一张新图，库里没有 ⇒ key 置空
        applyImage(out, null)
        setRotation(0)
        resetBox(info.width, info.height)
      }
      // D-106：旋转后 currentSrc 已是烘焙成品，原框已不能映射回 src 原图 ⇒
      // 置 null 让底部确认走「回传 currentSrc」，不再用后端原图裁（否则旋转丢失）。
      highResBoxRef.current = null
      setCrop(DEFAULT_CROP)
      setQuad(DEFAULT_QUAD)
      // 旋转结果即是「成品」：framing=false 干净预览态（不再显示裁剪框）。
      // 保存/返回链路只认 currentSrc，绝不会按 crop 再裁一刀（2026-10-19 修复，见 handleSave）。
      setFraming(false)
      commitHistory(before)
      hideLoadingSafe()
    } catch (err) {
      hideLoadingSafe()
      console.error('旋转失败', err)
      Taro.showToast({ title: '旋转失败，请重试', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  /**
   * 重置 = 回到「打开这张图时的原样」。
   *
   * 🔴 D-183：必须同时做三件事，否则会出现「重置后又自己跑一遍自动调正」——
   *  ① `aiSeqRef` 自增：作废仍在路上的 AI 请求（结果回来不许再覆盖预览）；
   *  ② `autoActionDoneRef` 维持「已执行」标记：重置不改 src/autoAction，
   *     不重新打标记就等于允许 effect 再跑一次（effect 因 naturalW 变化会被触发）；
   *  ③ 清掉 AI 产物态（增强底稿/五模式缩略图/擦除栈），否则「选择效果」还挂着处理后的图。
   */
  const handleReset = () => {
    // D-184：重置也入栈 —— 误点「重置」后还能用「回退」退回来
    pushHistory()
    // D-184：重置后 2s 内禁止 autoAction 自动执行。用户已明确「不是请求在路上的问题」，
    // 所以除了作废在途请求，还要挡住「effect 被重新触发」这条路径。
    noAutoUntilRef.current = Date.now() + 2000
    // 本次打开已经自动执行过了，重置不是新一次打开
    autoRanSeqRef.current = openSeqRef.current
    aiSeqRef.current += 1
    setAiBusy(false)
    hideLoadingSafe()
    setRotation(0)
    setFraming(!!cropOnly)
    setCrop(DEFAULT_CROP)
    setQuad(DEFAULT_QUAD)
    setCornerMode('rect')
    setActiveCorner(null)
    // AI 产物态回零：重置后不应再看到上一次处理的底稿/缩略图/擦除历史
    setModeThumbs({})
    setEnhanceBase('')
    setEraseStack([])
    setEraseRects([])
    setEraseMode(false)
    setCompareMode(false)
    setSrPanelOpen(false)
    void openImage(src)
  }

  const getCanvasNode = async (): Promise<any> => {
    if (canvasNodeRef.current) return canvasNodeRef.current
    return new Promise((resolve) => {
      Taro.createSelectorQuery()
        .select(`#${CANVAS_ID}`)
        .fields({ node: true } as any)
        .exec((res) => {
          const node = res?.[0]?.node
          canvasNodeRef.current = node || null
          resolve(node)
        })
    })
  }

  const waitCanvasNode = async (retry = 12): Promise<any> => {
    for (let i = 0; i < retry; i++) {
      const node = await getCanvasNode()
      if (node) return node
      await new Promise((r) => setTimeout(r, 50))
    }
    return null
  }

  /**
   * 等待一次布局/绘制落地。
   *
   * ⚠️ 不再依赖 requestAnimationFrame：
   *   离屏 canvas 位于 `left:-9999px`，部分渲染器会对其**节流甚至不触发** rAF，
   *   一旦 `await new Promise(r => raf(r))` 的 rAF 永不回调，整个导出流程会**永久挂起**
   *   （表现为点旋转/保存后卡死无响应）。因此这里只用「宏任务让出一帧 + 短延时」，
   *   保证**一定会 resolve**（确定性优先于极致紧凑）。
   */
  const waitLayout = async (): Promise<void> => {
    await new Promise((r) => setTimeout(r, 32))
  }

  /**
   * 轮询等待 canvas 的 CSS 尺寸变为目标值，**确定性 resolve**（永不挂起）。
   * 返回实测 CSS 尺寸（超时也返回实测值，调用方按实测值导出，仍可保证正确）。
   *
   * ★ 为什么必须 CSS == 缓冲（血泪教训，勿删）：
   *   canvasToTempFilePath 的 x/y/width/height 是「CSS 显示尺寸」口径
   *   （官方默认值 width=canvasWidth-x 即 CSS 宽；社区/PC 端实测截取宽度=屏宽×pixelRatio）。
   *   旧实现 CSS 固定 1365×1365 方框而缓冲动态（如 768×1365）→ 两者失配：
   *   传「缓冲口径的坐标」被按「CSS 口径」解释 → 裁剪区域错位跑飞（飞到框选范围外）、
   *   旋转烘焙输出被拉伸放大且逐次累积（转一次放大一次）。
   *   修复 = 每次导出前把 CSS 同步为缓冲尺寸（1:1，无歧义）+ 轮询实测确认。
   */
  const waitCanvasCss = async (targetW: number, targetH: number, retry = 20): Promise<{ w: number; h: number }> => {
    let measured = { w: 0, h: 0 }
    for (let i = 0; i < retry; i++) {
      const rect: any = await new Promise((resolve) => {
        Taro.createSelectorQuery()
          .select(`#${CANVAS_ID}`)
          .boundingClientRect((r: any) => resolve(Array.isArray(r) ? r[0] : r))
          .exec()
      })
      if (rect && rect.width > 0 && rect.height > 0) {
        measured = { w: Math.round(rect.width), h: Math.round(rect.height) }
        if (Math.abs(measured.w - targetW) <= 2 && Math.abs(measured.h - targetH) <= 2) return measured
      }
      await new Promise((r) => setTimeout(r, 48))
    }
    return measured
  }

  /**
   * 加载图片（node.createImage），返回 Image 对象。
   */
  const loadImageOnCanvas = async (node: any, imgUrl: string): Promise<any> => {
    let img: any = null
    if (node.createImage) img = node.createImage()
    else img = new Image()
    img.src = imgUrl
    await new Promise<void>((resolve) => {
      let done = false
      const finish = () => { if (!done) { done = true; resolve() } }
      img.onload = finish
      img.onerror = finish
      setTimeout(finish, 8000)
    })
    if (!img.width || !img.height) throw new Error('图片加载失败，无法导出')
    return img
  }

  /**
   * 真正执行「绘制 + 导出」。
   *
   * ★ 核心设计（对 canvasToTempFilePath 的坐标口径**完全免疫**）：
   *  1. 缓冲 = 成品：把「最终要输出的内容」直接画满整个缓冲——
   *     - 裁剪：ctx.drawImage 九参形式 (sx,sy,sw,sh → 0,0,outW,outH)，源矩形→目标矩形，
   *       是 Canvas 规范保证的精确映射，数学上零偏移；
   *     - 旋转烘焙：整图以缓冲中心为轴旋转铺满（宽高已交换）。
   *     这样导出只需「取整个缓冲」，不再依赖 canvasToTempFilePath 做任何区域换算。
   *  2. CSS == 缓冲：导出前把 canvas CSS 尺寸同步为缓冲尺寸并轮询实测确认（waitCanvasCss），
   *     使「显示区域 = 缓冲区域」严格 1:1。
   *  3. 全区域导出：x=0, y=0, width/height=实测 CSS，destWidth/destHeight=缓冲尺寸。
   *     无论微信内部按 CSS / 缓冲 / CSS×dpr 哪种口径解释 x/y/width/height，
   *     「原点 + 全尺寸区域」都覆盖整个缓冲（超出部分被 clamp 到边界），
   *     输出像素由 destWidth/destHeight 显式决定 —— 三种口径殊途同归，全部正确。
   *
   * @param rot      旋转角度（度，顺时针 90 的倍数）
   * @param fullFrame true=导出整张（用于旋转烘焙）；false=按 crop 选区导出（用于确定裁剪/保存）
   */
  const drawAndExport = async (node: any, rot: number, fullFrame: boolean): Promise<string> => {
    const norm = ((rot % 360) + 360) % 360
    if (!fullFrame && norm !== 0) {
      // 运行时裁剪恒 rot=0（旋转按钮会先把旋转烘焙进图片再归零 rotation）。
      // 此分支是安全网：避免「旋转+裁剪」复合坐标系换算出错（宁可明确报错也不输出错图）。
      throw new Error('请先点「左转90°」或「右转90°」完成旋转，再进行裁剪')
    }
    const swap = norm === 90 || norm === 270

    await waitLayout()

    const srcLocal = await toLocalIfRemote(currentSrc)

    // 输出缓冲尺寸计算（先按 state 估算，加载实际图片后再校正，见下方防御分支）
    const fitWhole = Math.min(1, MAX_CANVAS_SIDE / Math.max(naturalW, naturalH, 1))
    const wholeW = Math.max(1, Math.round(naturalW * fitWhole))
    const wholeH = Math.max(1, Math.round(naturalH * fitWhole))

    let outW: number
    let outH: number
    let sx = 0
    let sy = 0
    let sw = 0
    let sh = 0

    if (fullFrame) {
      outW = swap ? wholeH : wholeW
      outH = swap ? wholeW : wholeH
      sw = naturalW
      sh = naturalH
    } else {
      const selW = crop.w * naturalW
      const selH = crop.h * naturalH
      const fit = Math.min(1, MAX_CANVAS_SIDE / Math.max(selW, selH, 1))
      outW = Math.max(1, Math.round(selW * fit))
      outH = Math.max(1, Math.round(selH * fit))
      sx = crop.x * naturalW
      sy = crop.y * naturalH
      sw = selW
      sh = selH
    }

    // CSS 同步为缓冲尺寸（1:1）—— 消除「CSS 口径 vs 缓冲口径」歧义的根基
    setCanvasCss({ w: outW, h: outH })
    const css = await waitCanvasCss(outW, outH)

    node.width = outW
    node.height = outH
    const ctx = node.getContext('2d')
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, outW, outH)

    const img = await loadImageOnCanvas(node, srcLocal)

    // ★ 防御：state 尺寸与实际文件不符时，以实际文件为准重算（源坐标/输出尺寸全部按实际）。
    //   不一致常见于：远程图 EXIF 旋转、getImageInfo 与 Image 解码差异、异步替换竞态。
    if (Math.abs(img.width - naturalW) > 2 || Math.abs(img.height - naturalH) > 2) {
      const f2 = Math.min(1, MAX_CANVAS_SIDE / Math.max(img.width, img.height, 1))
      const w2 = Math.max(1, Math.round(img.width * f2))
      const h2 = Math.max(1, Math.round(img.height * f2))
      if (fullFrame) {
        outW = swap ? h2 : w2
        outH = swap ? w2 : h2
        sw = img.width
        sh = img.height
      } else {
        const selW2 = crop.w * img.width
        const selH2 = crop.h * img.height
        const f3 = Math.min(1, MAX_CANVAS_SIDE / Math.max(selW2, selH2, 1))
        outW = Math.max(1, Math.round(selW2 * f3))
        outH = Math.max(1, Math.round(selH2 * f3))
        sx = crop.x * img.width
        sy = crop.y * img.height
        sw = selW2
        sh = selH2
      }
      setCanvasCss({ w: outW, h: outH })
      const css2 = await waitCanvasCss(outW, outH)
      node.width = outW
      node.height = outH
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, outW, outH)
      // css2 覆盖 css（后续导出用最新实测）
      css.w = css2.w || outW
      css.h = css2.h || outH
    }

    // 绘制「成品内容」铺满缓冲
    if (fullFrame && norm !== 0) {
      // 整图旋转烘焙：以缓冲中心为轴旋转，整张铺满（不缩放、不裁边）
      // ★ 修复（2026-10-20，思傅实测「旋转后图片被裁剪」）：
      //   5 参 drawImage(img, x, y, w, h) 的 w/h 是**目标像素尺寸**（源恒为整图），
      //   原图 > MAX_CANVAS_SIDE 时 outW/outH 已按 fit 缩小，若仍按原图尺寸 sw/sh
      //   绘制，大图四边会被缓冲裁掉。修法：旋转坐标系内先 scale(fit) 再以原图
      //   像素 1:1 绘制——scale 后外接恰为 sh*fit × sw*fit，与 swap 后的
      //   outW × outH 严格一致（90/270° 互换，180° 不变），零裁剪。
      //   fit 现场按 sw/sh 实算，与主路径 fitWhole / 防御路径 f2 同公式，三者一致。
      const fit = Math.min(1, MAX_CANVAS_SIDE / Math.max(sw, sh, 1))
      ctx.save()
      ctx.translate(outW / 2, outH / 2)
      ctx.rotate((norm * Math.PI) / 180)
      ctx.scale(fit, fit)
      ctx.drawImage(img, -sw / 2, -sh / 2)
      ctx.restore()
    } else if (norm === 0 && !fullFrame) {
      // 纯裁剪：九参 drawImage 把选区精确画满缓冲（Canvas 规范保证的源矩形→目标矩形映射）
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH)
    } else {
      // fullFrame 且无旋转：整图原样铺满
      ctx.drawImage(img, 0, 0, sw, sh, 0, 0, outW, outH)
    }

    // 全区域导出：无论内部口径（CSS / 缓冲 / CSS×dpr）如何解释，
    // 「原点 + 全尺寸区域」都覆盖整个缓冲；输出像素由 destWidth/destHeight 显式决定。
    const expW = css.w > 0 ? css.w : outW
    const expH = css.h > 0 ? css.h : outH
    return new Promise<string>((resolve, reject) => {
      Taro.canvasToTempFilePath({
        canvas: node,
        x: 0,
        y: 0,
        width: expW,
        height: expH,
        destWidth: outW,
        destHeight: outH,
        fileType: 'jpg',
        quality: 0.95,
        success: (res: any) => resolve(res.tempFilePath),
        fail: (err: any) => reject(err),
      } as any)
    })
  }

  /**
   * 用离屏 Canvas 把「当前编辑态（旋转 + 裁剪）」导出为本地图片。
   *
   * 节点获取策略（修复「多次操作后裁剪失效」）：
   *  - 每次导出前清空 canvasNodeRef 缓存，重新向微信查询「当前活跃」的 canvas 节点。
   *    旧实现把节点永久缓存，多次操作（裁剪→AI→再裁剪）后该引用可能被回收/失效，
   *    导致 canvasToTempFilePath 永久失败、表现为「裁剪功能不能用、报失败请重试」。
   *  - 首轮失败再清缓存重试一次，覆盖「节点偶发失效」的瞬时场景。
   */
  const exportEdited = async (rot: number = rotation, fullFrame = false): Promise<string> => {
    let lastErr: any
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        canvasNodeRef.current = null // 每次都拿最新节点
        const node = await waitCanvasNode()
        if (!node) throw new Error('画布未就绪，请稍后重试')
        return await drawAndExport(node, rot, fullFrame)
      } catch (e) {
        lastErr = e
        // 记录首次失败原因（勿吞）：节点失效 vs 算法/超限，据此可快速定位
        console.warn(`[image-editor] 导出第 ${attempt + 1} 次失败，将清缓存重试：`, e)
        canvasNodeRef.current = null // 下一轮用全新节点重试
      }
    }
    throw lastErr
  }

  // 确定裁剪：导出选区内内容为新图，预览切到裁剪结果并转为「已裁剪」干净态
  const handleConfirmCrop = async () => {
    if (busy || aiBusy) return
    // D-184：裁剪前取快照，成功后才入栈
    const before = captureSnapshot()
    setBusy(true)
    // mask:false —— 只做「正在处理」反馈，不拦点击：大图导出可能花上几秒，
    // 但「退出」必须一直能按（否则就是用户报的「卡住」）
    Taro.showLoading({ title: '裁剪中…', mask: false })
    try {
      // D-106：先把「本次应用的框」记进 ref，再重置 crop 为全图。
      // 原实现直接 setCrop(全图) ⇒ 底部确认拿 src 原图 + 全框重裁 = 存进整页（用户实测 bug）。
      //  - highResCrop：记下框，底部确认用它从 src 高分原图再裁一次（高分辨率，结果正确）；
      //  - 本地图：记 null，底部确认只回传已裁好的 currentSrc，不再重裁。
      const applied: Rect = { x: crop.x, y: crop.y, w: crop.w, h: crop.h }
      const prev = highResBoxRef.current
      // detail 页「插图裁剪」的老路径（P-032/D-106）：这里只记框、出本地预览，
      // 真正的后端高分直裁发生在底部确认（onConfirmUploaded）——那条分支保持原样。
      const followupPath = !!(highResCrop && cropOnly)
      let done = false
      if (followupPath) {
        highResBoxRef.current = prev ? composeCrop(prev, applied) : applied
      } else {
        highResBoxRef.current = null
        /**
         * 🔴 P0-3 / P-073 S2：越过 Canvas 1365 墙的图由后端裁。
         * 旧行为一律本地导出 ⇒ 2400px 的图裁一块出来仍被钳到 1365，original 高分白存。
         * 后端失败不阻断：退回本地 Canvas（会截断，至少能裁），原因留在日志。
         */
        try {
          done = await runHighResExport('crop', rotation, applied)
        } catch (e) {
          console.warn('[editor] 裁剪走后端失败，回退本地 Canvas（结果受 1365 限制）', e)
        }
      }
      if (!done) {
        const out = await exportEdited()
        const info = await Taro.getImageInfo({ src: out })
        // P-073 / S1a：Canvas 裁出来的图库里没有 ⇒ key 置空（保存时老实重传）
        applyImage(out, null)
        setRotation(0)
        resetBox(info.width, info.height)
      }
      setCrop({ x: 0, y: 0, w: 1, h: 1 })
      setQuad(DEFAULT_QUAD)
      setCornerMode('rect')
      setFraming(false)  // 不再显示裁剪框（干净预览）
      commitHistory(before)
      hideLoadingSafe()
      Taro.showToast({ title: '已裁剪，点「使用此图」返回', icon: 'none' })
    } catch (err) {
      hideLoadingSafe()
      console.error('裁剪失败', err)
      Taro.showToast({ title: (err as any)?.message || '裁剪失败，请重试', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  const compressImage = async (filePath: string): Promise<string> => {
    if (isRemoteImageUrl(filePath)) return filePath
    try {
      // P0-1：分轨上限。远程 URL 直接跳过（已在库里，重编码只会掉画质）。
      const cap = Number.isFinite(maxSide) && maxSide > 0 ? maxSide : DEFAULT_MAX_SIDE
      const info = await Taro.getImageInfo({ src: filePath })
      const longSide = Math.max(info.width, info.height)
      if (longSide <= cap) return filePath
      const ratio = cap / longSide
      const w = Math.max(1, Math.round(info.width * ratio))
      const h = Math.max(1, Math.round(info.height * ratio))
      const res = await Taro.compressImage({
        src: filePath,
        quality: COMPRESS_QUALITY,
        compressedWidth: w,
        compressedHeight: h,
      })
      return res.tempFilePath || filePath
    } catch {
      return filePath
    }
  }

  const downloadWithTimeout = (url: string, ms: number): Promise<any> => {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('下载超时')), ms)
      // ⚠️ 只有打到自家后端才需要身份头（2026-10-29 分模块测试发现并修复）：
      // `/api/storage/files/*` 不在 PUBLIC_ROUTES，缺 `X-Auth-Token` 必 401；
      // 而对象存储签名直链带自定义头反而可能被拒 ⇒ 按目标判定，不一刀切。
      const needAuth =
        /^\/api\//.test(url) ||
        (typeof PROJECT_DOMAIN === 'string' && !!PROJECT_DOMAIN && url.startsWith(PROJECT_DOMAIN))
      Network.downloadFile({
        url,
        ...(needAuth ? { header: buildHeaders() } : null),
        success: (r: any) => { clearTimeout(timer); resolve(r) },
        fail: (e: any) => { clearTimeout(timer); reject(e) },
      })
    })
  }

  /**
   * AI 处理：调后端图生图。
   * 成功/失败都把 framing 置为 false，让图片回到「干净预览」，不再停在「裁剪中」视觉态。
   */
  /**
   * 【服务端限流配合】智能高清被限流时的降级处理（依据 Phase 2 压测结论）。
   *
   * 后端对重任务（espcn 推理，x3/x4 已取消）做了用户级配额（429）+ 全局并发闸排队（503）：
   *  - 429（SR_RATE_LIMIT / SR_USER_BUSY）：提示频率过快，引导稍后重试；
   *  - 503（SR_QUEUE_TIMEOUT）：排队超时 → **降级为 classical 标准模式重试一次**（仅一次）。
   *
   * @returns true 表示已处理（调用方不再走通用报错）；false 表示不是限流错误。
   */
  const handleSrRateLimit = async (e: unknown, label: string): Promise<boolean> => {
    if (!(e instanceof ApiError)) return false
    const isRate = e.status === 429
    const isQueue = e.status === 503
    if (!isRate && !isQueue) return false

    if (isRate) {
      hideLoadingSafe()
      Taro.showToast({ title: e.message || '高清处理太频繁，请稍后再试', icon: 'none', duration: 2500 })
      return true
    }

    // 503：排队超时/队列满 → 询问并降级到「标准」推理模式重试一次。
    // 🔴 倍率已固定 x2（x3/x4 已取消），能降的**只剩推理模式**：
    //    espcn（heavy，要过闸）→ classical（light，不过闸）。若本来就是 classical
    //    还撞到 503，说明是全局拥塞，降级无意义 ⇒ 直接提示稍后再试，别让用户白等一轮。
    if (srMode === 'classical') {
      Taro.showToast({ title: '高清处理排队较多，请稍后再试', icon: 'none', duration: 2500 })
      return true
    }
    hideLoadingSafe()
    const res = await Taro.showModal({
      title: '高清处理排队较多',
      content: '是否改用「标准」模式立即处理？速度更快，细节略差一些。',
      confirmText: '用标准模式',
      cancelText: '稍后再试',
    })
    if (!res.confirm) {
      Taro.showToast({ title: '已取消，请稍后再试', icon: 'none' })
      return true
    }
    const fallbackMode: SRMode = 'classical'
    setSrMode(fallbackMode)
    Taro.showToast({ title: '已切换标准模式', icon: 'none', duration: 1500 })
    // 先释放 aiBusy 再重试，否则 handleAi 开头的 aiBusy 守卫会直接 return（降级不生效）
    setAiBusy(false)
    void handleAi('enhance', label, { sr_scale: SR_SCALE, sr_mode: fallbackMode }, true)
    return true
  }

  const handleAi = async (
    action: ImageAction,
    label: string,
    opts?: {
      // 1 = 不放大（D-150 增亮确认路径）；2 = 高清扩展的固定倍率（x3/x4 已取消）
      sr_scale?: 1 | SRScale
      sr_mode?: SRMode
      manual_corners?: Corner[]
      /** 去手写框选补擦区域（归一化），透传给后端 manual_regions */
      manual_regions?: EraseRegion[]
      /** 去手写擦除模式（v18.2）：'color'=红/蓝笔卷保印刷；缺省 union=黑笔卷 */
      erase_mode?: 'union' | 'color'
      /** 智能高清输出模式（P1 预览自选） */
      enhance_preset?: 'original' | 'enhance' | 'bw' | 'brighten' | 'gray'
      /** 一次产出五种模式预览图（P1 预览自选） */
      multi_modes?: boolean
      /** 智能高清强度档位（P1 档位选择） */
      enhance_strength?: 'weak' | 'medium' | 'strong'
      /** D-149：从 data.modes[prefer_mode] 取成品（brighten 保色原尺寸），而非默认 data.url */
      prefer_mode?: 'brighten' | 'gray' | 'enhance' | 'bw' | 'original'
      /** D-149：跳过编辑器 1280 预压，直接以上传链路 1600 上限的底稿送后端 */
      skip_editor_compress?: boolean
      /** D-149：失败按 D-131 口径说人话，不弹 HTTP 状态等技术详情 */
      gentle_fallback?: boolean
      /**
       * P-075 / D-198：S3 四档快速通道专用。只有 `sr_scale:1` 同时成立时
       * `api.ts` 才会把后端 verify_ocr 置为 false（三条件硬闸）。
       * ⛔ 高清扩展 / 其它动作一律不传，OCR 守门不拆。
       */
      verify_ocr?: boolean
    },
    /** true = 本次为「限流降级重试」，不再二次降级（防循环） */
    degradedRetry = false,
    /**
     * ⭐ 源图覆盖（P1 换模式专用）：默认用 currentSrc，但「切换输出模式」时必须传
     * **增强前的底稿**——否则是在已增强的图上再增强一次，效果叠加失真。
     */
    sourceOverride?: string,
  ) => {
    if (aiBusy || busy) return
    setAiBusy(true)
    Taro.showLoading({ title: `${label}处理中…`, mask: true })
    // D-183：本次运行代次；重置/换图会自增 aiSeqRef，本发结果即作废
    const myRun = ++aiSeqRef.current
    // D-184：处理前快照（成功后入回退栈）
    const before = captureSnapshot()
    let lastGoodSrc = currentSrc
    // ⭐ 记录「处理前」的原图：去手写成功后压入步骤栈，供对比/撤销使用（§5.10 R2）
    const srcBefore = currentSrc
    // 进入处理即退出对比态，避免滑杆停留在旧结果上造成困惑
    setCompareMode(false)
    /**
     * P-076 / D-199：本次是否走 jobs 轮询。
     * 必须在 try 之前声明——`catch` 里要用它做「主动放弃」判定与错误文案归一。
     */
    let viaJob = false
    try {
      const rawSource = sourceOverride || currentSrc
      // D-149：iOS 增亮保色路径跳过编辑器 1280 预压（上传链路自身仍有 1600 上限），
      // 其余路径逐字节保持原行为。
      const sourceForProcess = opts?.skip_editor_compress ? rawSource : await compressImage(rawSource)
      lastGoodSrc = sourceForProcess

      let sourceUrl = sourceForProcess
      if (!isRemoteImageUrl(sourceForProcess)) {
        const up = await uploadImage(sourceForProcess, { purpose: 'temp' })
        sourceUrl = up.url
      }

      const reqOpts: ProcessImageOpts | undefined = action === 'erase_v2'
        ? { ...opts, erase_mode: colorPenMode ? 'color' : 'union' }
        : opts
      /**
       * P-076 / D-199：x2 高清扩展与自动调正改走 **jobs 提交 + 短请求轮询**，
       * 从结构上绕开微信 `wx.request` 的 60s 硬顶。
       *
       * 判据只有一处：`shouldUseImageJob()`（零依赖纯函数，M149 单编真跑）。
       *   - 开关 off / S3 四档（sr_scale=1）/ 去手写 ⇒ 走同步 `processImage`
       *   - auto 与 x2 ⇒ 走 jobs
       * 两条通道的请求体由 `buildProcessImageBody()` 共用，后端执行的是同一个
       * `imageService` ⇒ 结果结构、`verify_ocr` 守门、key 复用全部一致。
       *
       * `shouldAbort`：重置 / 换图 / 关闭编辑器都会让 `aiSeqRef` 自增 ⇒ 立刻停止
       * 轮询并删掉 ticket，避免页面已走还在白烧后端配额（GK-23-19 同款探针）。
       */
      viaJob = shouldUseImageJob({ action, sr_scale: opts?.sr_scale, enabled: readImageJobs() })
      if (viaJob) console.log(`[D-199] ${action} 走异步任务（绕开 60s 硬顶）`)
      const data = viaJob
        ? await processImageViaJob(action, sourceUrl, reqOpts, {
            shouldAbort: () => myRun !== aiSeqRef.current,
            onProgress: (p) => {
              // 只显示阶段文案（不编百分比）；代次已变则不再打扰 UI
              if (myRun === aiSeqRef.current) {
                Taro.showLoading({ title: p.stage || `${label}处理中…`, mask: true })
              }
            },
          })
        : await processImage(action, sourceUrl, reqOpts)
      if (!data?.url) throw new Error('处理服务未返回图片')

      // 后端自动检测未命中且未提供四角 → 不静默返回原图，提示用户手动拉四角（方案 §2.3）
      const needManual = (data as any)?.debug?.needManual === true
      if (needManual) {
        hideLoadingSafe()
        const res = await Taro.showModal({
          title: '未能自动识别试卷边缘',
          content: '是否手动拉出试卷的四个角，再试一次纠偏？',
          confirmText: '去拉框',
          cancelText: '取消',
        })
        setAiBusy(false)
        if (res.confirm) {
          setCornerMode('quad')
          setFraming(true)
          Taro.showToast({ title: '拖动四个圆点框住试卷四角，拉完点「确认四角」', icon: 'none', duration: 2500 })
        } else {
          // 用户放弃：把后端返回的原图（内容保真）落到当前预览
          const dl: any = await downloadWithTimeout(data.url, 30000)
          if (dl?.tempFilePath) {
            const info = await Taro.getImageInfo({ src: dl.tempFilePath })
            // P-073 / S1a：这张也已在库（后端 ingest 过）⇒ 带上 key
            applyImage(dl.tempFilePath, data.key || null, data.thumb_key || null, {
              width: data.width, height: data.height, size_bytes: data.size_bytes,
              file_hash: data.file_hash, mime_type: data.mime_type,
            })
            setRotation(0)
            setCrop(DEFAULT_CROP)
            resetBox(info.width, info.height)
            setFraming(false)
          }
        }
        setAiBusy(false)
        hideLoadingSafe()
        return
      }

      // D-150：增亮确认已是「单图」路径（enhance_preset=brighten + sr_scale=1），
      // 成品就是 data.url——服务端原尺寸 + 保色。不再从 multi_modes 的五张里挑。
      const dl: any = await downloadWithTimeout(data.url, 30000)
      if (!dl || dl.statusCode !== 200 || !dl.tempFilePath) {
        throw new Error('处理结果下载失败，请重试')
      }
      const info = await Taro.getImageInfo({ src: dl.tempFilePath })
      if (!info || !info.width || !info.height) {
        throw new Error('处理结果不是有效图片')
      }
      /**
       * 🔴 D-183：本次运行已被「重置 / 换图」作废 ⇒ 结果丢弃，绝不覆盖预览。
       * 不拦的后果就是思傅看到的：重置后图片先回原样，接着这一发结果回来把预览又换成
       * 处理过的图 —— 表现为「点重置后又自动调正了一次，退不回之前的状态」。
       */
      if (myRun !== aiSeqRef.current) {
        console.log(`[editor] ${label} 结果已作废（期间发生重置/换图）`)
        setAiBusy(false)
        hideLoadingSafe()
        return
      }

      // 🔴 P-073 / S1a：后端结果**已经入库**，把 key 一起记下。
      //   此前这里只把本地下载的图写进主图状态，key 被丢弃 ⇒ 保存时把本地
      //   display(1600) 重新上传一次，后端产出的高分 original 白存。
      const resMeta: ImageArchiveMeta = {
        width: data.width,
        height: data.height,
        size_bytes: data.size_bytes,
        file_hash: data.file_hash,
        mime_type: data.mime_type,
      }
      /**
       * 幂等守卫（P-073 S1a）：后端若只是「原样返回」输入图（高清回退原图 / 未检出手写…），
       * 它的 key 很可能**早已属于某条已有记录**。这时不能直接 createTimeline（会多出一条），
       * 而要让它走老路径由后端按 file_hash 去重。只有真的产出了新图才复用 key。
       */
      const dbg = ((data as any)?.debug ?? {}) as { ocrFallback?: boolean; needManual?: boolean; note?: string }
      const passThrough =
        dbg.ocrFallback === true || dbg.needManual === true || /原样返回|未检测到手写/.test(String(dbg.note ?? ''))
      applyImage(dl.tempFilePath, data.key || null, data.thumb_key || null, resMeta, !passThrough)
      setRotation(0)
      setCrop(DEFAULT_CROP)
      setQuad(DEFAULT_QUAD)
      setCornerMode('rect')
      resetBox(info.width, info.height)
      // D-184：处理成功 ⇒ 入回退栈（快照是处理前的编辑态）
      commitHistory(before)
      // AI 结果是「成品」：framing=false 干净预览态（不再显示裁剪框）。
      // 保存/返回链路只认 currentSrc，不会按 crop 再裁一刀（2026-10-19 修复，见 handleSave）。
      setFraming(false)

      // ⭐ 去手写步骤入栈：栈顶 = 该次擦除「之前」的图 → 对比左侧 / 撤销目标。
      //   只在成功后入栈，失败的一步步档不入历史（与服务器异常恢复语义一致）。
      if (action === 'erase' || action === 'erase_v2') {
        setEraseStack((s) => [...s, srcBefore])
      }

      // ⭐ D-150：确认已改为「单图」路径，不再落地后端五模式缩略图。
      //   「选择效果」那排缩略图来自本地 pickEnhanceModeLocal 的缓存（看效果用，不耗后端）。
      //   这里只做两件事：记住原始底稿（保证「切回原图」可用）、高亮用户刚选的档。
      if (action === 'enhance') {
        // 有 sourceOverride 时底稿保留原始图（本地预览图不能顶替原图副本）
        setEnhanceBase(sourceOverride || srcBefore)
        // P-073 / S1a：底稿也要记住它的库内身份，否则「切回原图/取消」后保存又会重传。
        //  - 无 sourceOverride：底稿就是本次处理前的图 ⇒ 用 before.key；
        //  - 有 sourceOverride：通常是上一次的底稿，沿用 ref 里记着的（对不上就置空，安全退化）。
        enhanceBaseKeyRef.current = sourceOverride
          ? (sourceOverride === enhanceBase ? enhanceBaseKeyRef.current : null)
          : before.key
        const reqPreset = (opts as any)?.enhance_preset as string | undefined
        if (reqPreset) setActivePreset(reqPreset)
      }

      // ⭐「没改动」必须说出来。后端凡是**安全地原样返回原图**的分支都会带 debug.notice
      //   （未检出手写 / 未识别到歪斜 / 高清未通过内容校验已回退）。
      //   此前这里只弹一句「完成」的 toast，图片看起来毫无变化 → 用户只能反馈
      //   「点了还是不能用」，且连续五轮拿不到任何原因。现在改为弹窗说清原因与下一步。
      const notice = (data as any)?.debug?.notice as
        | { level: 'info' | 'warn'; title: string; message: string }
        | undefined
      // D-150 / Q2：质量不达标已回退原图时，给用户「重新录入 / 保持现状」二选一。
      // 判定用后端 debug.ocrFallback（内部一致性分），用户可见文案不露阈值/分数（D-131）。
      //
      // P-074 R2：**只有「图片确实退化」才劝重拍**。`ocrFallback` 只说「回退了原图」，
      // 不说「这张图不行」——超时/服务不可用也走同一个回退出口，此时劝「重新录入」等于
      // 把服务端故障甩给用户的照片（18:24 那次侧车内存贴顶就是这么被误归因的）。
      // 缺 `ocrFailure` 字段（旧后端）时退回旧行为，不会变成无弹窗。
      const failureCode = (data as any)?.debug?.ocrFailure as
        | 'low-score' | 'timeout' | 'unavailable'
        | undefined
      // ⚠️ 判据是「回退了原图 **且** 归因是 low-score」，不是单独看 ocrFallback。
      const qualityFallback =
        (data as any)?.debug?.ocrFallback === true && (!failureCode || failureCode === 'low-score')
      // D-086：先收 mask loading 再弹提示/弹窗（否则 hideLoading 报 toast can't be found，
      // 且 mask 遮罩会盖住弹窗内容）
      hideLoadingSafe()
      if (notice?.title && qualityFallback) {
        void Taro.showModal({
          title: notice.title,
          content: notice.message,
          confirmText: '保持现状',
          cancelText: '重新录入',
        }).then((r) => {
          // 「重新录入」= 取消当前编辑、退回上一步让用户重新拍/选图；
          // 「保持现状」= 用已回退的原图继续（前面已 setCurrentSrc 为原图）。
          if (!r.confirm) onCancel()
        })
      } else if (notice?.title) {
        Taro.showModal({
          title: notice.title,
          content: notice.message,
          confirmText: '知道了',
          showCancel: false,
        })
      } else {
        Taro.showToast({ title: `${label}完成`, icon: 'success' })
      }
    } catch (rawErr) {
      /**
       * P-076 / D-199：**主动放弃不是失败**。
       * 用户在轮询期间重置 / 换图 / 关掉编辑器 ⇒ 代次已变，本次结果本就该丢弃；
       * 这时若回填 `lastGoodSrc`，会把用户刚重置的图又换回「处理前」的旧图
       * （正是 D-183 修过的那类事故）。⇒ 只收尾，不弹窗、不回填。
       */
      if (viaJob && isJobAborted(rawErr)) {
        console.log(`[D-199] ${label} 已放弃等待（期间发生重置/换图/退出）`)
        setAiBusy(false)
        hideLoadingSafe()
        return
      }
      /**
       * P-076 / D-199：任务失败的 error 由后端 `error` 字段原样带回，
       * 其中超时类文案带内部阈值（「任务超时（超过 240 秒未完成）」）——
       * D-131 禁止暴露。`toImageJobError()` 把它归一成 `IMAGE_TIMEOUT_MESSAGE`，
       * 于是下面既有的 `isImageTimeoutError()` 分支自然命中，无需第二套弹窗。
       */
      const e = viaJob ? toImageJobError(rawErr) : rawErr
      console.error('AI 图片处理失败', e)
      /**
       * P-073 / S1a：失败回退到处理前的图。
       * key 只在「回退的就是原样的那张图」时才沿用（`lastGoodSrc === before.src`）；
       * 若中途被默认预压过（compressImage 产出的是**另一个本地文件**），内容已不是
       * 库里那份 ⇒ 必须置 null，宁可保存时重传，也不能拿旧 key 归档。
       */
      const failKey = lastGoodSrc === before.src ? before.key : null
      // 限流类错误（429/503）走专用降级分支；degradedRetry 时不再二次降级（防循环）
      if (!degradedRetry && (await handleSrRateLimit(e, label))) {
        applyImage(lastGoodSrc, failKey)
        setAiBusy(false)
        hideLoadingSafe()
        return
      }
      applyImage(lastGoodSrc, failKey)
      try {
        const info = await Taro.getImageInfo({ src: lastGoodSrc })
        resetBox(info.width, info.height)
      } catch { /* ignore */ }
      if (isImageTimeoutError(e)) {
        // P-075 / D-198：微信 60s 硬顶下，55s 显式超时让失败**提前明确发生**。
        // ⚠️ 不复用 D-150「文字不易识别」：超时的真实含义是「这次没处理完」，
        //    服务端可能仍在处理；说「文字不易识别」等于把服务侧耗时甩锅给用户的
        //    照片（P-074 R2 明令禁止的误归因）。文案不露阈值/OCR/秒数（D-131）。
        console.error('[D-198] 图片处理超时，已保留原图', e)
        await Taro.showModal({
          title: '处理时间有点长',
          content: IMAGE_TIMEOUT_MESSAGE,
          confirmText: '知道了',
          showCancel: false,
        })
      } else if (opts?.gentle_fallback) {
        // D-149 / D-131：拍照增亮这条路径的失败提示只说人话——
        // 不露 HTTP 状态、阈值、一致性、OCR、识别率或耗时；技术细节只进 console。
        console.error('[D-149] 增亮保色处理失败，已保留原图', e)
        await Taro.showModal({
          title: '文字不易识别',
          content: '已保留原图，可换更轻的处理后再试。',
          confirmText: '知道了',
          showCancel: false,
        })
      } else {
        // ★ 失败详情必须弹窗展示（而非一闪而过的 toast）：
        //   之前五轮反馈「点了不能用」却拿不到任何错误细节，就是因为 toast 1.5s 即消失。
        //   弹窗需要用户手动关闭 → 用户能看清/截图真实原因，反馈才能闭环。
        await showAiErrorDetail(label, e)
      }
    }
    // 说明：降级重试通过 void handleAi(...) 异步派发，本函数随即返回；
    // 收尾（清 busy / 收 loading）统一放在 return 之前，避免与重试的 loading 交叉。
    setAiBusy(false)
    hideLoadingSafe()
  }

  /**
   * AI 处理失败的详情弹窗（用户手动关闭，信息不丢失）。
   * 先查线上后端能力自检（GET /api/image/capabilities）：
   *  - 不支持 = 线上是旧版后端 → 明确告知「服务未更新」，给出可操作指引；
   *  - 支持 = 新版后端处理失败 → 展示完整错误（HTTP 状态码 + 后端消息/网络错误），便于反馈闭环。
   */
  const showAiErrorDetail = async (label: string, e: unknown) => {
    let detail = ''
    if (e instanceof ApiError) {
      detail = `服务返回错误 ${e.status}${(e as any)?.code ? `（${(e as any).code}）` : ''}：${e.message || '无'}`
    } else if (e instanceof Error) {
      detail = e.message || '未知错误'
    } else {
      detail = String(e || '未知错误')
    }
    // 能力自检：把「通道不通」「线上服务未更新」「处理失败」三者区分开
    let capHint = ''
    try {
      const cap = await fetchImageCapabilities()
      if (cap.networkError) {
        const backendAddr = (typeof PROJECT_DOMAIN !== 'undefined' && PROJECT_DOMAIN) || 'http://127.0.0.1:3001'
        capHint = `\n\n⚠️ 连不上后端服务器（请求未发出或超时）——这不是「服务版本」问题。\n当前后端地址：${backendAddr}\n请检查：① 真机调试二维码是否已重新生成并扫码（旧码连的是旧会话）；② 手机与电脑是否在同一局域网；③ 电脑本地后端是否在运行。`
      } else if (!cap.supported) {
        capHint = `\n\n检测到服务未包含「${label}」所需的处理模块（服务版本过旧）。请联系开发者更新后端。`
      }
    } catch { /* 自检失败不影响错误展示 */ }
    Taro.showModal({
      title: `${label}失败`,
      content: `${detail}${capHint}`,
      confirmText: '知道了',
      showCancel: false,
    })
  }

  const handleSave = async () => {
    if (busy || aiBusy) return
    setBusy(true)
    Taro.showLoading({ title: '保存中…', mask: true })
    try {
      // ★ 保存链路永不按裁剪框二次裁剪（思傅 2026-10-19 修复）：
      //   用户没有点过「确定裁剪」时，保存的必须是 currentSrc（原图/旋转/AI 成品），
      //   绝不再用 crop 裁一刀——此前 framing 初始为 true 且 DEFAULT_CROP 内缩，
      //   导致「没碰裁剪框直接保存」存的就是被裁掉四周的图（用户实测 bug）。
      //   裁剪结果生效的唯一路径：点「确定裁剪」(handleConfirmCrop) → currentSrc 替换为成品。
      /**
       * 🔴 P-073 / S1a：**图已在库里就直接归档，不再下载+重传一次**。
       *
       * 旧行为：无论当前图是本地拍的还是后端刚处理完的，一律
       *   `toLocalIfRemote(currentSrc)` → `uploadImage(purpose=save)`；
       * 后端处理的成品本来就存着（original 是它的真实分辨率），这一传反而用
       * 本地 display 档（1600 上限）**覆盖了那份高分**——后端产出的收益当场归零。
       *
       * 双保险（防「存错图」）：除了 key 非空，还要 `currentRef.src === currentSrc`。
       * 任何一处漏走 `applyImage` 都会让二者不一致 ⇒ 退化为重传，绝不会归档错图。
       */
      const cur = currentRef.current
      // fresh 是幂等守卫：只有「后端本次真的产出了新图」才复用 key 直接建条目；
      // 打开已有图 / 原样返回的那张，交给后端按 file_hash 去重（否则点一次多一条）。
      const reusable = !!cur.key && cur.fresh && cur.src === currentSrc
      if (reusable && savedRef.current && savedRef.current.src === currentSrc) {
        // 同一张图连点两次保存：不重复建条目（旧路径靠后端按 hash 去重，这条没有）
        hideLoadingSafe()
        Taro.showToast({ title: '已保存到最近题目', icon: 'success' })
        return
      }
      if (reusable) {
        const payload: Parameters<typeof createTimeline>[0] = {
          kind: 'image',
          file_key: cur.key as string,
          source: 'album',
        }
        // 缩略图 key 后端给了才带；没有就让列表回退主图（绝不拿主图冒充缩略图）
        if (cur.thumbKey) payload.thumb_key = cur.thumbKey
        // 归档元数据（列表排版 + 用量统计要用）：后端没给就不写，绝不编造
        const m = cur.meta
        if (m) {
          if (typeof m.width === 'number') payload.width = m.width
          if (typeof m.height === 'number') payload.height = m.height
          if (typeof m.size_bytes === 'number') payload.size_bytes = m.size_bytes
          if (m.file_hash) payload.file_hash = m.file_hash
          if (m.mime_type) payload.mime_type = m.mime_type
        }
        const item = await createTimeline(payload)
        if (!item?.id) throw new Error('保存未生效，请重试')
        savedRef.current = { src: currentSrc, id: item.id }
        console.log(`[editor] 保存复用库内对象 key=${(cur.key as string).slice(0, 12)}…（未重传，原始分辨率保真）`)
        hideLoadingSafe()
        Taro.showToast({ title: '已保存到最近题目', icon: 'success' })
        return
      }
      const imgSrc = await toLocalIfRemote(currentSrc)
      if (!imgSrc) throw new Error('图片处理失败，请重试')
      const up = await uploadImage(imgSrc, { purpose: 'save' })
      const saved = !!(up && (up.timeline_id || up.key))
      if (!saved) throw new Error('保存未生效，请重试')
      hideLoadingSafe()
      Taro.showToast({ title: '已保存到最近题目', icon: 'success' })
    } catch (err: any) {
      hideLoadingSafe()
      console.error('保存图片失败', err)
      Taro.showToast({ title: err?.message ? err.message : '保存失败，请重试', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  const handleConfirm = async () => {
    if (busy || aiBusy) return
    setBusy(true)
    try {
      // P-032 / D-106：后端高分直裁。cropOnly + 矩形框 + 开启开关 + 调用方提供回传出口时，
      // 只把「来源图 URL + 归一化框」送后端用 sharp 从原始高分图裁（绕开 Canvas 1365 墙），
      // 后端已入库，结果直接从 onConfirmUploaded 回传（不再走本地 Canvas 导出/二次上传）。
      // 🔴 D-106 根因：旧代码用 `crop` 状态当框，但用户点过「确定裁剪」后 crop 被重置成全图
      //    {0,0,1,1}；此时 currentSrc 已变本地裁块，sourceUrl 回退到 src 原图 + 全框
      //    ⇒ 后端把整页原图裁回来当答案（思傅实测「裁剪后存入的依然是全图」）。
      // 修法：框只认 `highResBoxRef`（相对 src 原图的有效框，已叠加历次裁剪/换框）；
      //   若 ref=null（本地图或做过旋转/AI，无法映射回原图）→ 跳过后端，走本地 currentSrc。
      const baseBox = highResBoxRef.current
      if (highResCrop && cropOnly && cornerMode === 'rect' && onConfirmUploaded && baseBox !== null) {
        const sourceUrl = isRemoteImageUrl(src) ? src : (isRemoteImageUrl(currentSrc) ? currentSrc : '')
        if (sourceUrl) {
          const live: Rect = { x: crop.x, y: crop.y, w: crop.w, h: crop.h }
          // baseBox=undefined ⇒ currentSrc 就是原图，直接用实时框（D-093 原路径）；
          // baseBox=Rect ⇒ currentSrc 已是 crop(原图, baseBox) 的成品，实时框要叠加回原图坐标，
          //   否则「确定裁剪 → 重新框选 → 确认」会把第二次框当原图框，裁错区域。
          const box = baseBox ? composeCrop(baseBox, live) : live
          try {
            const up = await cropBoxHighRes({
              image_url: sourceUrl,
              box,
              rotation: 0,
            })
            onConfirmUploaded({ key: up.key, url: up.url, thumb_key: up.thumb_key, thumb_url: up.thumb_url })
            return
          } catch (e) {
            console.warn('[P-032] 后端高分直裁失败，回退前端 Canvas 裁剪', e)
          }
        }
      }
      /**
       * 🔴 P-073 / S1b：确认回传出口复用库内 key（不再二次上传）。
       *
       * 旧路径只 `onConfirm(本地路径)`，调用页拿到后自己 `uploadImage` 再传一次：
       * 传的是 display 档（≤1600）甚至本地 Canvas 的 1365 重绘，后端刚产出的高分
       * original 当场被覆盖 —— S1a 只修好了「保存图片」，这条出口一直还在丢。
       *
       * 复用条件与 handleSave 同口径（三条串联，缺一不可）：
       *  - `key` 非空：这份图确实在库里；
       *  - `fresh`：**本次处理新产出**才复用。「打开已有图 / 后端原样返回」不触发，
       *    否则会把「本来就在库里的 key」当新成品回传，语义与 S1a 幂等守卫不一致；
       *  - `src === currentSrc`：双保险，任何漏走 applyImage 的写法都只退化为老路径，
       *    **绝不会把旧 key 配新图回传**（P-073 R1）。
       *
       * ⚠️ url 只作「可展示地址」：后端结果常被下载成本地临时文件（currentSrc 非远程），
       *    这时由 key 拼回公开读路径。调用页一律以 `key` 为准，禁止拿 url 兜底当 file_key。
       * ⚠️ 放在 highResCrop 分支之后：P-032/D-106 的「底部确认才做后端高分直裁」老路径
       *    要继续优先（它带框叠加逻辑），不能被这里的整图 key 抢走。
       * ⚠️ 不接管「cropOnly + 实时框未应用」：这类编辑器（识别页按题号裁剪 / 答案图裁剪）
       *    底部主按钮本身就是「按当前框裁一刀」，`crop` 还是选区。若此时直接回传整图 key，
       *    用户画的框会被丢掉 ⇒ 必须让位给下面的 `exportEdited()`。整图 key 复用只在
       *    「框已是全图」（即成品已烘焙、无待应用选区）时生效。
       */
      const cur = currentRef.current
      const pendingCrop = cropOnly && cornerMode === 'rect'
        && (crop.x > 0.001 || crop.y > 0.001 || crop.w < 0.999 || crop.h < 0.999)
      const plan = planConfirmReturn({
        hasCallback: !!onConfirmUploaded,
        hasKey: !!cur.key,
        fresh: cur.fresh,
        srcMatches: cur.src === currentSrc,
        pendingCrop,
      })
      if (plan.mode === 'reuse-key' && cur.key && onConfirmUploaded) {
        onConfirmUploaded({
          key: cur.key,
          url: isRemoteImageUrl(currentSrc) ? currentSrc : (storageFileUrl(cur.key) || ''),
          thumb_key: cur.thumbKey || undefined,
          thumb_url: cur.thumbKey ? (storageFileUrl(cur.thumbKey) || undefined) : undefined,
        })
        console.log(`[editor] 确认回传复用库内对象 key=${cur.key.slice(0, 12)}…（调用页不再二次上传）`)
        return
      }
      // 统一规则（思傅 2026-10-19 定）：「未点确定裁剪 = 不裁剪」。
      // 除 cropOnly（#150 页内裁剪入图：整页即为裁剪服务，矩形模式下底部主按钮
      // 就是「确认裁剪并返回」的出口，保留按框导出）外，其余模式一律直接回传
      // currentSrc——裁剪/四角的成品都在用户点过「确定裁剪」/「确认四角」后
      // 已替换进 currentSrc，保存/返回链路不再按框二次裁剪（双保险：
      // DEFAULT_CROP 已改为全图 + 此链路不再裁）。
      const out = cropOnly && cornerMode === 'rect'
        ? await exportEdited()
        : await toLocalIfRemote(currentSrc)
      if (!out) throw new Error('图片处理失败，请重试')
      onConfirm(out)
    } catch (err: any) {
      console.error('导出失败', err)
      Taro.showToast({ title: err?.message || '图片处理失败，请重试', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }

  if (!visible) return null

  // 裁剪框/遮罩/手柄/触摸层只在「主动裁剪模式」且非 AI 处理时显示
  const showFrame = framing && !aiBusy

  /**
   * ⭐ 思傅 2026-11-17「裁剪时卡住、点任何按钮都没反应，只能返回上层界面」修复：
   *   给编辑器留一条**一定能用的逃生通道**。此前若 busy/aiBusy 因某次异常没复位
   *   （如 AI/导出链路在 hideLoading 之前抛错、或上传长时间挂住），主按钮永久停在
   *   「处理中…」且 disabled，「退出」又没有强制复位 ⇒ 整个全屏层像死掉一样。
   *   现在「退出」任何时候都可点，且会主动收干净全局 loading 与内部忙态再关闭。
   */
  const handleForceExit = () => {
    try {
      hideLoadingSafe()
    } catch {
      /* ignore */
    }
    setBusy(false)
    setAiBusy(false)
    dragRef.current = null
    setActiveCorner(null)
    onCancel()
  }

  /**
   * AI 动作派发：
   *  - 智能高清(enhance)：先弹出模式选择面板（基础画面模式 + 高清扩展），选定后再处理。
   *  - 自动调正(auto)：若当前处于四角模式，带上手动四角（归一化）提交 → 精准透视压平。
   *  - 其余动作：保持原行为，点击即处理。
   */
  const dispatchAi = (action: ImageAction, label: string) => {
    if (aiBusy || busy) return
    if (action === 'enhance') {
      // 以「当前图」作为本次智能高清会话的原图底稿，并清空上次会话的预览缓存，
      // 避免基于不同底稿的缓存错配（也避免拿过滤镜的图二次叠加增强）。
      setEnhanceBase(currentSrc)
      setModeThumbs({})
      // ⭐ 隐藏裁剪框/遮罩：模式预览需要一张干净的图（思傅 2026-10-19 反馈：
      //    裁剪框的四块遮罩盖在预览图上，效果同样看不清）。取消/确定后面板关闭，
      //    用户点底部「裁剪」按钮可随时重新进入裁剪。
      setFraming(false)
      // D-149 / P-061：iOS 一进效果面板就选中「增亮」并自动出本地预览（用户立刻看到洁净效果）；
      // 其它端保持原行为——默认「原图」、不自动出预览（避免无谓降采样）。
      // 平台判断集中在 camera-enhance.ts（D-143 台账，M102/M108 有点名断言）。
      const defaultPreset = cameraDefaultPreset()
      if (shouldUseBrightenFullRes(defaultPreset)) {
        setActiveMode('brighten')
        setActivePreset(defaultPreset)
        setSrPanelOpen(true)
        setTimeout(() => { void pickEnhanceModeLocal(defaultPreset) }, 0)
      } else {
        setActiveMode('original')
        setActivePreset('original')
        setSrPanelOpen(true)
      }
      return
    }
    if (action === 'auto') {
      const corners = cornerMode === 'quad' ? quad : undefined
      void handleAi(action, label, corners ? { manual_corners: corners } : undefined)
      return
    }
    void handleAi(action, label)
  }

  /**
   * ⭐ P1 预览自选：点选某个模式。
   * 第一步：立即把主图切到该模式的**预览图**（秒切，用户先看到差别）；
   * 第二步：以「增强前底稿」为输入，按该模式重新生成**最终高清画质**并替换主图
   *        （若不换底稿，就是在已增强的成品上再增强一次 → 效果叠加失真）。
   */
  /**
   * ⭐ 基础画面模式（原图/增强并锐化/增亮/灰度/黑白）：前端本地实时处理。
   * 点击即出预览（百毫秒级），不走后端；结果缓存到 modeThumbs 复用（二次点击秒切）。
   * 仅「高清扩展」超分才走后端（见 runEnhance）。
   */
  const pickEnhanceModeLocal = async (preset: string, sliderVal?: number) => {
    if (aiBusy || busy) return
    setActivePreset(preset)
    // 原图模式直接回退底稿（无需计算）
    if (preset === 'original') {
      const base = enhanceBase || currentSrc
      // 底稿若就是库内那张图，key 一并还原（否则保存时又要重传一次）
      applyImage(base, base === enhanceBase ? enhanceBaseKeyRef.current : currentRef.current.key)
      return
    }
    // 缓存命中：直接切换主图（秒切，无等待）。⚠️ 键必须带滑杆值，否则拖杆后会拿到旧档结果
    const s = sliderVal !== undefined ? sliderVal : presetSlider
    const cached = modeThumbs[`${preset}@${s.toFixed(2)}`]?.url
    if (cached) {
      // P-073 / S1a：本地预览图库里没有 ⇒ key 必须置空（否则会把预览档当成品归档）
      applyImage(cached, null)
      return
    }
    // 本地即时渲染（白底黑字二值化 / 灰度 / 增亮 / 增强锐化）
    setAiBusy(true)
    // mask:false——加载圈不再遮挡图片区域，用户能看到主图切换的整个过程
    Taro.showLoading({ title: '预览中…', mask: false })
    try {
      const base = enhanceBase || currentSrc
      const out = await renderLocalPreset(base, preset, s)
      setModeThumbs((m) => ({ ...m, [`${preset}@${s.toFixed(2)}`]: { url: out } }))
      // 同上：本地 Canvas 预览不是成品，key 置空
      applyImage(out, null)
    } catch (e) {
      console.warn('[image-editor] 本地预览失败', e)
      hideLoadingSafe()
      Taro.showToast({ title: '预览生成失败，请重试', icon: 'none' })
    } finally {
      setAiBusy(false)
      hideLoadingSafe()
    }
  }

  /**
   * ⭐ 思傅 2026-10-21：强度滑杆拖动 → 实时按新强度重算当前模式预览。
   * 节流 160ms（拖动中不逐帧重算，松手立即出最终图），复用 pickEnhanceModeLocal 的缓存。
   */
  const onPresetSliderChange = (val: number) => {
    setPresetSlider(val)
    if (activeMode === 'hd' || activeMode === 'original') return
    if (sliderTimerRef.current) clearTimeout(sliderTimerRef.current)
    sliderTimerRef.current = setTimeout(() => {
      // 重算时不复用「旧滑杆值」的缓存，也不受 modeThumbs 旧键影响（键已带 s）
      void pickEnhanceModeLocal(activePreset === 'enhance' && activeMode ? activeMode : activePreset, val)
    }, 160)
  }

  /**
   * 把指定「基础画面模式」应用到原图底稿，前端 Canvas 实时渲染并返回临时文件。
   * 不依赖后端，规避网络往返；像素操作（灰度/增亮/二值化/锐化）在客户端完成，点击即显。
   */
  const renderLocalPreset = async (baseSrc: string, preset: string, sliderVal: number): Promise<string> => {
    const node = await waitCanvasNode()
    if (!node) throw new Error('画布未就绪，请稍后重试')
    const presetSrc = await toLocalIfRemote(baseSrc)
    const img = await loadImageOnCanvas(node, presetSrc)
    let w = img.width
    let h = img.height
    // 限幅到安全上限（预览无需原分辨率，小尺寸更快更即时；超分请走「高清扩展」）
    const fit = Math.min(1, MAX_CANVAS_SIDE / Math.max(w, h, 1))
    w = Math.max(1, Math.round(w * fit))
    h = Math.max(1, Math.round(h * fit))
    setCanvasCss({ w, h })
    await waitCanvasCss(w, h)
    node.width = w
    node.height = h
    const ctx = node.getContext('2d')
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, img.width, img.height, 0, 0, w, h)
    const imageData = ctx.getImageData(0, 0, w, h)
    applyPresetPixels(imageData.data, imageData.data.length / 4, w, h, preset, enhanceStrength, sliderVal)
    ctx.putImageData(imageData, 0, 0)
    await waitCanvasCss(w, h)
    return new Promise<string>((resolve, reject) => {
      Taro.canvasToTempFilePath({
        canvas: node,
        x: 0, y: 0, width: w, height: h,
        destWidth: w, destHeight: h,
        // PNG 无损：二值图/细笔画经 JPEG 会产生振铃，是「处理后发糊」的成因之一
        fileType: 'png',
        success: (res: any) => resolve(res.tempFilePath),
        fail: (err: any) => reject(err),
      } as any)
    })
  }

  /** 切换「矩形裁剪 / 四角拉框」两种模式（互斥）。 */
  const toggleCornerMode = () => {
    if (aiBusy || busy) return
    const next: CornerMode = cornerMode === 'quad' ? 'rect' : 'quad'
    setCornerMode(next)
    setFraming(true)
    if (next === 'quad') setQuad(DEFAULT_QUAD)
    else setCrop(DEFAULT_CROP)
    Taro.showToast({
      title: next === 'quad'
        ? '拖动四个圆点框住试卷四角，拉完点「确认四角」'
        : '已切回矩形裁剪',
      icon: 'none',
      duration: 2500,
    })
  }

  /**
   * 四角模式下的「确认四角」：把手拉的四角（归一化，相对原图）直接提交「自动调正」，
   * 后端按四角做透视压平（100% 保真，不重画）。
   * ★ 此前 quad 模式拉完四角没有任何确认入口（用户不知道下一步做什么）——
   *   现在把「确定裁剪」按钮在四角模式下替换为「确认四角」，交互闭环。
   */
  const confirmQuad = () => {
    if (aiBusy || busy) return
    void handleAi('auto', '自动调正', { manual_corners: quad })
  }

  // 智能高清处理：按当前选中的模式分支调用后端。
  // closePanel=true（默认）：处理完关闭面板（用于「确定」直接应用）。
  // closePanel=false：处理完保留面板（用于点开即出默认预览 / 切换模式实时预览）。
  const runEnhance = (closePanel = true) => {
    if (closePanel) setSrPanelOpen(false)
    if (activeMode === 'hd') {
      // 高清扩展：固定 x2 超分 + 推理模式（后端）。
      // ⚠️ multi_modes 必须缺省/false：true 会让服务端返回五模式「预览」
      //   （内部固定 scale=1），真正的超分永远不跑——思傅 2026-10-19 实测
      //   「高清扩展不可用」的根因之一（另一根因是服务端对 bw 强制 scale=1）。
      //   P0-1/2026-11-30 起后端已在 controller 层拒绝 multi_modes（见「弃用」注释）。
      //
      // 🔴 「原图」不进这条路径（思傅 2026-11-30）：原图 = 不增强也不放大。
      //   旧实现把 'original' 从白名单里漏掉 ⇒ 传 undefined ⇒ 服务端 auto 判 mono
      //   ⇒ 把用户明确要的「原图」静默做成 bw/enhance（可能是硬二值化）。现在
      //   这里直接拦下并说明，UI 侧也把「高清扩展」置灰（双保险）。
      if (activePreset === 'original') {
        Taro.showToast({ title: '「原图」不放大，请先选一个增强模式', icon: 'none', duration: 2500 })
        return
      }
      // 高清扩展 = 当前选中增强模式的放大版，模式原样透传（不再有 undefined 分支）
      const hdPreset = activePreset as 'enhance' | 'bw' | 'brighten' | 'gray'
      void handleAi('enhance', '智能高清', {
        sr_scale: SR_SCALE,
        sr_mode: srMode,
        enhance_preset: hdPreset,
        enhance_strength: enhanceStrength,
      })
    } else {
      // 基础画面模式已改为前端本地实时处理（见 pickEnhanceModeLocal），
      // 此处仅作兜底：若尚未生成预览则补一次本地渲染（正常不应走到）。
      void pickEnhanceModeLocal(activeMode)
    }
  }

  // 面板「取消」：回退主图到打开面板时的底稿（enhanceBase），再关闭。
  // （此前取消只关面板、不回图——用户看到的是最后一个预览效果，"取消"名不副实。）
  const cancelEnhancePanel = () => {
    if (busy || aiBusy) return
    // P-073 / S1a：回到底稿时连同它的库内身份一起还原
    if (enhanceBase) applyImage(enhanceBase, enhanceBaseKeyRef.current)
    setSrPanelOpen(false)
  }

  // 面板「确定」：确认当前选中模式。
  //  - 高清扩展：以固定 x2 运行超分并应用（后端；x3/x4 已取消）；
  //  - 基础模式（S3）：**预览留本地、成品走后端**（P-073 §3.4 / G4）。
  const onConfirmEnhance = () => {
    /**
     * 🔴 P-073 S3 / D-197：决策收口到零依赖纯函数 `planPresetConfirm()`。
     *
     * 旧实现把 `shouldUseBrightenFullRes(activePreset)` 放在最前面抢分支：默认档就是
     * brighten，而面板点「高清扩展」只改 `activeMode`、**不**改 `activePreset` ⇒
     * 点「确定」会先命中增亮路径，`activeMode === 'hd'` 分支永远进不去。S3 核对时
     * 发现的既有缺陷，这里按 `activeMode` 统一判定，一并修掉。
     *
     * 为什么要走后端：主图此刻是 `pickEnhanceModeLocal` 产出的 **1365 本地 Canvas 重绘**
     * 且 `applyImage(out, null)` 已把 key 置空，直接确认就落库一张 1365 的图（G4 未达成）。
     * 后端 `enhance` 以 `enhanceBase`（**原始底稿**，不是预览图）为源、`sr_scale=1`
     * 不放大，ingest 后返回 key ⇒ 输出长边 == 输入长边，S1a/S1b 可直接复用。
     */
    const plan = planPresetConfirm({
      mode: activeMode,
      backendEnabled: readEditorBackendExport(),
      hasBase: !!enhanceBase,
    })
    console.log(`[editor][S3] 模式=${activeMode} 决策=${plan.action}：${plan.reason}`)

    // ① 不接管：高清扩展仍走 runEnhance(x2)；「原图」只回底稿、不做处理
    if (plan.action === 'none') {
      if (activeMode === 'hd') void runEnhance(true)
      else setSrPanelOpen(false)
      return
    }

    // ② 灰度关闭 / 没有原始底稿：完全保持 S3 之前的行为（本地预览即成品）
    if (plan.action === 'local') {
      if (activeMode === 'bw') {
        Taro.showModal({
          title: '黑白模式会丢失颜色',
          content: '整张图会压成纯黑白，插图、图表和照片可能不适合阅读。处理结果会另存为新图片，原图保留。',
          confirmText: '仍要使用',
          cancelText: '换一种',
          success: (r) => { if (r.confirm) setSrPanelOpen(false) },
        })
        return
      }
      setSrPanelOpen(false)
      return
    }

    // ③ 后端成品：四个基础档同构（brighten 的 D-150「单图保色原尺寸」路径并入此处）
    const preset = plan.preset as 'enhance' | 'brighten' | 'gray' | 'bw'
    const label = ({ enhance: '增强并锐化', brighten: '增亮', gray: '灰度', bw: '黑白' } as const)[preset]
    const runBackendPreset = () => {
      setSrPanelOpen(false)
      void handleAi('enhance', label, {
        enhance_preset: preset,
        // D-150：1 = 不放大、原尺寸（放大只能由用户在「高清扩展」显式发起）
        sr_scale: 1,
        enhance_strength: enhanceStrength,
        // D-131：失败按人话提示，不露阈值/一致性/OCR/识别率
        gentle_fallback: true,
        // P-075 / D-198：S3 四档确认 = 用户已看本地预览并主动选档 + sr_scale=1 不放大
        // ⇒ 走后端快速通道，跳过两次 OCR 一致性校验（微信 60s 硬顶的主要耗时）。
        // ⛔ 只此一处声明；x2 高清扩展的 runEnhance 不带，守门一字不动。
        verify_ocr: false,
        // 🔴 必须传原始底稿：主图是 1365 本地预览，拿它当输入等于把低分永久固化
      }, false, enhanceBase || currentSrc)
    }
    if (preset === 'bw') {
      // 硬二值化丢掉全部灰阶与颜色，对几何图/图表/彩色插图是破坏性的。
      // 即使走后端也要先说清代价（与 S3 之前一致）。
      Taro.showModal({
        title: '黑白模式会丢失颜色',
        content: '整张图会压成纯黑白，插图、图表和照片可能不适合阅读。处理结果会另存为新图片，原图保留。',
        confirmText: '仍要使用',
        cancelText: '换一种',
        success: (r) => { if (r.confirm) runBackendPreset() },
      })
      return
    }
    runBackendPreset()
  }

  return (
    <View className="fixed inset-0 bg-background z-[200] flex flex-col">
      {/* 顶部栏 */}
      <View className="flex flex-row items-center justify-between px-4 h-14 bg-card border-b border-border">
        <View className="flex items-center gap-1" onClick={handleForceExit}>
          <X size={22} color={INK} />
          <Text className="block text-foreground text-sm">退出</Text>
        </View>
        <Text className="block text-foreground text-sm font-medium">裁剪与调整</Text>
        <View className="flex items-center justify-end gap-2">
          {/* D-184：多步回退。栈空置灰，点一次退一步（连续点连续退） */}
          <View
            className={`flex items-center gap-1 px-1 ${historyLen > 0 ? '' : 'opacity-40'}`}
            onClick={handleUndo}
          >
            <Undo2 size={18} color={INK} />
            <Text className="block text-foreground text-sm">回退</Text>
          </View>
          <View className="flex items-center gap-1 px-1" onClick={handleReset}>
            <RotateCcw size={18} color={INK} />
            <Text className="block text-foreground text-sm">重置</Text>
          </View>
        </View>
      </View>

      {/* 预览区：直接用 <TaroImage> 显示，稳定不黑屏；Canvas 仅离屏用于导出 */}
      {/* D-126：左右留 EDGE_SAFE_PADDING 手势安全带（图片内移），裁剪框才能框到图边却不贴屏幕边 */}
      <View
        id="imgEditorPreview"
        className="flex-1 flex items-center justify-center bg-foreground"
        style={{ paddingLeft: EDGE_SAFE_PADDING, paddingRight: EDGE_SAFE_PADDING }}
      >
        <View
          id="imgEditorBox"
          onClick={() => {
            // ⭐ 思傅 2026-10-21：手机屏小、看不清处理细节 → 点图片全屏放大查看，
            // 原生预览自带双指缩放/拖动，方便看黑白/灰度/去手写等细节。
            // 裁剪改由底部「裁剪」按钮进入（enterFraming），不再由点图触发；
            // 裁剪模式下点图不放大（避免与裁剪框拖拽手势冲突）。
            if (!framing && !previewError && currentSrc) {
              Taro.previewImage({ urls: [currentSrc], current: currentSrc, showmenu: true } as any)
            }
          }}
          style={{ width: imgW || '100%', height: imgH || 240, position: 'relative' }}
        >
          {previewError ? (
            <View className="w-full h-full flex items-center justify-center">
              <Text className="block text-white text-sm text-opacity-80">图片加载失败，请退出重试</Text>
            </View>
          ) : (
            <TaroImage
              src={currentSrc}
              mode="aspectFit"
              style={{ width: '100%', height: '100%' }}
              onError={() => setPreviewError(true)}
            />
          )}

          {/* ── 去手写对比：左侧露出「擦除前」，右侧为「擦除后」（P3 对标夸克）──
              ⚠️ 内层图片必须保持**完整尺寸**(imgW×imgH)再由外层按百分比裁剪，
                 否则 aspectFit 会按裁剪后的容器重新缩放 → 左右两侧比例对不上。 */}
          {compareMode && beforeSrc && !previewError && (
            <>
              <View
                className="absolute pointer-events-none"
                style={{ left: 0, top: 0, width: `${compareRatio * 100}%`, height: '100%', overflow: 'hidden' }}
              >
                <TaroImage src={beforeSrc} mode="aspectFit" style={{ width: imgW, height: imgH }} />
              </View>
              <View
                className="absolute pointer-events-none"
                style={{ left: compareRatio * imgW - 1, top: 0, width: 2, height: '100%', backgroundColor: '#ffffff' }}
              />
            </>
          )}

          {/* ── 去手写框选补擦层：触摸层 + 已圈区域 + 跟随手指的虚框 ──
              D-180：catchMove（Taro View 官方 prop）阻止外层 ScrollView 吞掉纵向手势。
              ⛔ 别改回 catchTouchMove——Taro 4 不认这个 prop，纵向拖动会被 ScrollView 吞。 */}
          {eraseMode && (
            <>
              <View
                id="eraseTouchLayer"
                className="absolute"
                style={{ left: 0, top: 0, right: 0, bottom: 0 }}
                catchMove
                onClick={(e: any) => e?.stopPropagation?.()}
                onTouchStart={onEraseTouchStart}
                onTouchMove={onEraseTouchMove}
                onTouchEnd={onEraseTouchEnd}
                onTouchCancel={onEraseTouchEnd}
              />
              {eraseRects.map((r, i) => (
                <View
                  key={`erase-region-${i}`}
                  className="absolute pointer-events-none"
                  style={{
                    left: r.x * imgW,
                    top: r.y * imgH,
                    width: r.w * imgW,
                    height: r.h * imgH,
                    borderWidth: 2,
                    borderStyle: 'solid',
                    borderColor: DANGER,
                    backgroundColor: 'rgba(239,68,68,0.18)',
                    borderRadius: 4,
                  }}
                />
              ))}
              {eraseDrag && (() => {
                const dx0 = Math.min(eraseDrag.x0, eraseDrag.x1)
                const dy0 = Math.min(eraseDrag.y0, eraseDrag.y1)
                const dw = Math.abs(eraseDrag.x1 - eraseDrag.x0)
                const dh = Math.abs(eraseDrag.y1 - eraseDrag.y0)
                return (
                  <View
                    className="absolute pointer-events-none"
                    style={{
                      left: dx0, top: dy0, width: dw, height: dh,
                      borderWidth: 2, borderStyle: 'dashed', borderColor: '#fbbf24',
                      backgroundColor: 'rgba(251,191,36,0.15)', borderRadius: 4,
                    }}
                  />
                )
              })()}
            </>
          )}

          {/* 矩形裁剪：半透明遮罩 + 裁剪框（纯视觉，不拦截触摸） */}
          {showFrame && cornerMode === 'rect' && (
            <>
              <Overlay crop={crop} />
              <View
                className="absolute border border-white pointer-events-none"
                style={{
                  left: crop.x * imgW,
                  top: crop.y * imgH,
                  width: crop.w * imgW,
                  height: crop.h * imgH,
                  boxShadow: '0 0 0 1px rgba(0,0,0,0.25)',
                }}
              >
                <View className="absolute inset-0 pointer-events-none">
                  <View className="absolute left-1/3 top-0 bottom-0 border-l border-white border-opacity-40" />
                  <View className="absolute left-2/3 top-0 bottom-0 border-l border-white border-opacity-40" />
                  <View className="absolute top-1/3 left-0 right-0 border-t border-white border-opacity-40" />
                  <View className="absolute top-2/3 left-0 right-0 border-t border-white border-opacity-40" />
                </View>
                {HANDLES.map((h) => (
                  <View
                    key={h.key}
                    className="absolute pointer-events-none"
                    style={{
                      width: 18, height: 18,
                      left: h.dx * crop.w * imgW - 9,
                      top: h.dy * crop.h * imgH - 9,
                      borderRadius: 4,
                      borderWidth: 3, borderStyle: 'solid', borderColor: '#ffffff',
                      backgroundColor: 'rgba(16, 185, 129,0.9)',
                    }}
                  />
                ))}
                <View key="edge-t" className="absolute pointer-events-none" style={{ left: (crop.w * imgW) / 2 - 16, top: -9, width: 32, height: 3, backgroundColor: '#ffffff' }} />
                <View key="edge-b" className="absolute pointer-events-none" style={{ left: (crop.w * imgW) / 2 - 16, bottom: -9, width: 32, height: 3, backgroundColor: '#ffffff' }} />
                <View key="edge-l" className="absolute pointer-events-none" style={{ top: (crop.h * imgH) / 2 - 16, left: -9, width: 3, height: 32, backgroundColor: '#ffffff' }} />
                <View key="edge-r" className="absolute pointer-events-none" style={{ top: (crop.h * imgH) / 2 - 16, right: -9, width: 3, height: 32, backgroundColor: '#ffffff' }} />
              </View>
            </>
          )}

          {/* 四角透视：四边形连线 + 四角手柄 + 外部遮罩（纯视觉，不拦截触摸） */}
          {showFrame && cornerMode === 'quad' && (
            <QuadOverlay quad={quad} imgW={imgW} imgH={imgH} activeCorner={activeCorner} />
          )}

          {/* 触摸层：仅捕获裁剪框拖动；向四周外扩 24px，确保画在边框外的手柄也能被抓住。
              D-179：纵向拖动会被页面/底部 ScrollView 当成滚动吞掉，左右却不会——
              用 catchMove（Taro View 官方 prop）在本层以 catch 形式绑定 touchmove，终结冒泡。
              ⛔ 曾用 catchTouchMove: true（布尔值），Taro 4 根本不认，正是「左右能拖、上下不能拖」的根因。 */}
          {showFrame && (
            <View
              id="cropTouchLayer"
              className="absolute"
              style={{ left: -24, top: -24, right: -24, bottom: -24 }}
              catchMove
              onTouchStart={onTouchStart}
              onTouchMove={onTouchMove}
              onTouchEnd={onTouchEnd}
              onTouchCancel={onTouchEnd}
            />
          )}

          {/* 离屏 Canvas：仅用于导出编辑结果。
              ★ CSS 尺寸 = 本次导出缓冲尺寸（canvasCss state，drawAndExport 每次同步+轮询确认）。
                CSS 与缓冲 1:1 → canvasToTempFilePath 的「CSS 口径」坐标无歧义；
                配合「选区直接画满缓冲 + 全区域导出」，裁剪/旋转输出数学上零偏移。
                （旧方案 CSS 固定方框与动态缓冲失配 → 裁剪跑飞、旋转逐次放大，勿回退。） */}
          <Canvas
            type="2d"
            id={CANVAS_ID}
            style={{
              position: 'absolute',
              left: '-9999px',
              top: 0,
              width: canvasCss.w,
              height: canvasCss.h,
            }}
          />
        </View>
      </View>

      {/* 对比滑杆：拖动即可在「擦除前 / 擦除后」之间扫（P3 对标夸克） */}
      {compareMode && beforeSrc && (
        <View className="px-6 pb-1 flex flex-row items-center gap-3">
          <Text className="block text-muted-foreground text-xs">前</Text>
          <Slider
            className="flex-1"
            min={0}
            max={100}
            value={Math.round(compareRatio * 100)}
            activeColor={BRAND}
            backgroundColor="#E4DED1"
            blockColor={BRAND}
            blockSize={18}
            onChange={(e: any) => setCompareRatio(clamp((e?.detail?.value ?? 50) / 100, 0, 1))}
          />
          <Text className="block text-muted-foreground text-xs">后</Text>
        </View>
      )}

      {/* 底部操作 ⭐ 思傅 2026-10-21 修：智能高清「确定」后 modeThumbs「选择效果」栏出现，
          底部操作块内容变高，在 fixed inset-0 不滚动的 flex 布局里把主按钮挤出视口、不可点。
          现改为：操作区可滚动（内容多时不挤压），主按钮独立钉在最底部始终可见可点。 */}
      <ScrollView scrollY className="px-4 pt-4 bg-card rounded-t-2xl border-t border-border" style={{ maxHeight: '42vh', paddingBottom: 88 + getSafeAreaInsets().bottom }}>
        {/* D-177：AI 与几何操作并为一组，3 列对齐。去手写入口下线后 AI 行只剩 2 个，
            历史「2 个分散 + 4 个居中」两行对齐方式相反，看起来不像同一组操作。
            🔴 P-070 按思傅给的图示重排：裁剪必须是行 1 第 3 格（自动调正/智能高清/裁剪），
            左转+右转紧随其后占行 2 第 1、2 格（左转/右转/四角拉框），两转同排。旧顺序把裁剪
            放在两转之后 ⇒ w-1/3 换行后左转掉到行 1 末尾、右转掉到行 2 开头，被拆成两排，
            与图示不符。竖向顺序即渲染顺序，改动时勿再把裁剪移回两转之后。 */}
        {!srPanelOpen && (
          <View className="flex flex-row flex-wrap mb-2">
            {!cropOnly && AI_ACTIONS.map(({ action, label, icon: Icon }) => (
              <View key={action} className="w-1/3 flex flex-col items-center mb-3" onClick={() => dispatchAi(action, label)}>
                <View className="w-10 h-10 rounded-full bg-muted flex items-center justify-center mb-1">
                  <Icon size={20} color={INK} />
                </View>
                <Text className="block text-muted-foreground text-xs">{label}</Text>
              </View>
            ))}
            {/* 矩形裁剪：仅矩形模式出现（四角模式专做透视压平，隐藏矩形裁剪）。
                未启用时显示「裁剪」（点击进入裁剪框），启用后变为「确定裁剪」（点击应用）。
                ⭐ 位置固定在 AI 动作之后、两转之前——图示行 1 第 3 格。 */}
            {cornerMode !== 'quad' && (
              <View className="w-1/3 flex flex-col items-center mb-3" onClick={framing ? handleConfirmCrop : enterFraming}>
                <View
                  className={`w-10 h-10 rounded-full flex items-center justify-center mb-1 ${
                    framing ? 'bg-brand' : 'bg-muted'
                  }`}
                >
                  <Crop size={20} color={framing ? BRAND_FOREGROUND : INK} />
                </View>
                <Text className="block text-muted-foreground text-xs">{framing ? '确定裁剪' : '裁剪'}</Text>
              </View>
            )}
            {/* D-068：新增「左转90°」。两个方向共用同一套烘焙导出，不产生第二份坐标系换算。
                ⭐ 左转、右转是同类操作，必须紧邻同排（图示行 2 第 1、2 格），中间不插任何按钮。 */}
            <View className="w-1/3 flex flex-col items-center mb-3" onClick={() => void handleRotate(-1)}>
              <View className="w-10 h-10 rounded-full bg-muted flex items-center justify-center mb-1">
                <RotateCcw size={20} color={INK} />
              </View>
              <Text className="block text-muted-foreground text-xs">左转90°</Text>
            </View>
            <View className="w-1/3 flex flex-col items-center mb-3" onClick={() => void handleRotate(1)}>
              <View className="w-10 h-10 rounded-full bg-muted flex items-center justify-center mb-1">
                <RotateCw size={20} color={INK} />
              </View>
              <Text className="block text-muted-foreground text-xs">右转90°</Text>
            </View>
            {/* 合并键：同一按键的两种状态——
                矩形模式=「四角拉框」(点击进入四角透视，可拉试卷四角)；
                四角模式=「确认四角」(拉完四角后提交透视压平，确认后自动回到矩形态)。 */}
            <View
              className="w-1/3 flex flex-col items-center mb-3"
              onClick={cornerMode === 'quad' ? confirmQuad : toggleCornerMode}
            >
              <View
                className={`w-10 h-10 rounded-full flex items-center justify-center mb-1 ${
                  cornerMode === 'quad' ? 'bg-brand' : 'bg-muted'
                }`}
              >
                <Maximize2 size={20} color={cornerMode === 'quad' ? BRAND_FOREGROUND : INK} />
              </View>
              <Text className="block text-muted-foreground text-xs">
                {cornerMode === 'quad' ? '确认四角' : '四角拉框'}
              </Text>
            </View>
            {enableSaveToInbox && (
              <View className="w-1/3 flex flex-col items-center mb-3" onClick={handleSave}>
                <View className="w-10 h-10 rounded-full bg-muted flex items-center justify-center mb-1">
                  <Database size={20} color={INK} />
                </View>
                <Text className="block text-muted-foreground text-xs">保存图片</Text>
              </View>
            )}
          </View>
        )}
        {/* P-070：智能高清面板（srPanelOpen）打开期间，上一级这组裁剪/左转/右转/自动调正
            全部让位——面板自身已有画面模式/倍率/强度/取消确定，两组同屏既重复又挤占视口。
            取消/确定关闭面板后本组自动回来。 */}

        {/* 去手写模式开关：红/蓝笔批改卷开启「仅彩笔+保印刷」（v18.2 实测误删降 52%~99%）。
            D-128（思傅 2026-11-21）：去手写入口已全线下线 ⇒ 这个开关只在「真做过去手写」
            时才有意义（否则是个点了不知会怎样的死开关），条件收紧到 eraseMode/eraseStack。 */}
        {!cropOnly && (eraseMode || eraseStack.length > 0) && (
          <View className="flex flex-row items-center justify-center mb-4" onClick={() => setColorPenMode((v) => !v)}>
            <View
              className={`w-10 h-5 rounded-full mr-2 relative ${colorPenMode ? 'bg-brand' : 'bg-muted'}`}
            >
              <View
                className={`w-4 h-4 rounded-full bg-white absolute top-0 ${colorPenMode ? 'right-0' : 'left-0'}`}
              />
            </View>
            <Text className="block text-muted-foreground text-xs">
              {colorPenMode ? '红/蓝笔卷模式（保印刷）已开' : '红/蓝笔卷模式（保印刷）'}
            </Text>
          </View>
        )}

        {/* D-149：原图副本切回入口（GB/T 33870「保留原始图像」）——iOS 增亮确认后仍可回到原始底稿 */}
        {shouldUseBrightenFullRes(activePreset) && (
          <View className="mb-3" onClick={() => pickEnhanceModeLocal('original')}>
            <Text className="block text-foreground text-sm" style={{ textDecorationLine: 'underline' }}>
              切回原图（原始底稿已保留）
            </Text>
          </View>
        )}

        {/* 基础画面模式实时预览：缩略图来自前端本地渲染缓存（点击即出主图），高亮当前选中模式 */}
        {Object.keys(modeThumbs).length > 0 && (
          <View className="mb-4">
            <Text className="block text-muted-foreground text-xs mb-2">
              选择效果（点击切换{activePreset ? ` · 当前：${ENHANCE_PRESETS.find((p) => p.value === activePreset)?.label ?? activePreset}` : ''}）
            </Text>
            <View className="flex flex-row justify-between">
              {ENHANCE_PRESETS.map((p) => {
                const active = activePreset === p.value
                // 缓存键带滑杆值（preset@0.50），取当前滑杆档下的图；没有就用该模式任意一张缩略
                const thumb = modeThumbs[`${p.value}@${presetSlider.toFixed(2)}`]
                  || Object.entries(modeThumbs).find(([k]) => k.startsWith(`${p.value}@`))?.[1]
                if (!thumb?.url) return null
                return (
                  <View key={p.value} className="flex flex-col items-center" onClick={() => pickEnhanceModeLocal(p.value)}>
                    <View
                      className={`w-14 h-16 rounded-lg overflow-hidden items-center justify-center bg-card ${
                        active ? 'border-2 border-brand' : 'border border-border'
                      }`}
                    >
                      <TaroImage src={thumb.url} mode="aspectFill" style={{ width: '100%', height: '100%' }} />
                    </View>
                    <Text
                      className="block text-xs mt-1"
                      style={{ color: active ? BRAND_TEXT : INK_MUTED }}
                    >
                      {p.label}
                    </Text>
                  </View>
                )
              })}
            </View>
            {/* ⭐ 思傅 2026-10-21：强度滑杆也在「选择效果」栏露出（与智能高清抽屉同一状态），
                用户不进抽屉也能调黑白/灰度/增亮/增强的强度 */}
            {activePreset && activePreset !== 'original' && activePreset !== 'hd' ? (
              <View className="mt-3">
                <View className="flex flex-row items-center justify-between mb-1">
                  <Text className="block text-muted-foreground text-xs">
                    {(SLIDER_HINT[activePreset] || SLIDER_HINT.enhance).title}
                  </Text>
                  <Text className="block text-foreground text-xs">{Math.round(presetSlider * 100)}</Text>
                </View>
                <Slider
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(presetSlider * 100)}
                  activeColor={BRAND}
                  backgroundColor="#E4DED1"
                  blockSize={18}
                  blockColor={BRAND}
                  style={{ margin: 0 }}
                  onChanging={(e: any) => onPresetSliderChange(Number(e.detail.value) / 100)}
                  onChange={(e: any) => onPresetSliderChange(Number(e.detail.value) / 100)}
                />
                <View className="flex flex-row items-center justify-between mt-1">
                  <Text className="block text-muted-foreground text-xs">
                    {(SLIDER_HINT[activePreset] || SLIDER_HINT.enhance).left}
                  </Text>
                  <View
                    className="block text-muted-foreground text-xs"
                    onClick={() => onPresetSliderChange(PRESET_SLIDER_DEFAULT)}
                  >
                    恢复默认
                  </View>
                  <Text className="block text-muted-foreground text-xs">
                    {(SLIDER_HINT[activePreset] || SLIDER_HINT.enhance).right}
                  </Text>
                </View>
              </View>
            ) : null}
          </View>
        )}

        {/* 去手写补正行：做过至少一次去手写后出现（§5.10 R1 框选补擦 / R2 撤销·对比） */}
        {(eraseMode || eraseStack.length > 0) && (
          <View className="flex flex-row items-center justify-center gap-6 mb-5">
            <View className="flex flex-col items-center" onClick={toggleEraseMode}>
              <View
                className={`w-11 h-11 rounded-full flex items-center justify-center mb-1 ${
                  eraseMode ? 'bg-brand' : 'bg-muted'
                }`}
              >
                <Crop size={20} color={eraseMode ? BRAND_FOREGROUND : INK} />
              </View>
              <Text className="block text-muted-foreground text-xs">框选补擦</Text>
            </View>
            <View className="flex flex-col items-center" onClick={undoErase}>
              <Undo2 size={24} color={INK} />
              <Text className="block text-muted-foreground text-xs mt-1">撤销</Text>
            </View>
            <View className="flex flex-col items-center" onClick={toggleCompare}>
              <View
                className={`w-11 h-11 rounded-full flex items-center justify-center mb-1 ${
                  compareMode ? 'bg-brand' : 'bg-muted'
                }`}
              >
                <Wand size={20} color={compareMode ? BRAND_FOREGROUND : INK} />
              </View>
              <Text className="block text-muted-foreground text-xs">对比</Text>
            </View>
          </View>
        )}

        {/* 框选补擦模式下的操作条 */}
        {eraseMode && (
          <View className="flex flex-row gap-3 mb-3">
            <Button
              variant="secondary"
              className="flex-1 h-10 rounded-xl"
              disabled={busy || aiBusy}
              onClick={clearEraseRects}
            >
              <Text className="block text-sm text-foreground">清空重选</Text>
            </Button>
            <Button
              variant="secondary"
              className="flex-1 h-10 rounded-xl"
              disabled={busy || aiBusy}
              onClick={toggleEraseMode}
            >
              <Text className="block text-sm text-foreground">取消</Text>
            </Button>
            <Button
              className="flex-1 h-10 rounded-xl"
              style={{ backgroundColor: BRAND }}
              disabled={busy || aiBusy}
              onClick={applyEraseRegions}
            >
              <Text className="block text-sm text-brand-foreground">
                {aiBusy ? '处理中…' : `应用去手写${eraseRects.length ? `(${eraseRects.length})` : ''}`}
              </Text>
            </Button>
          </View>
        )}

        {cropTargetLabel ? (
          <View
            className="flex flex-row items-center justify-center mb-2"
            style={{
              backgroundColor: 'rgba(16, 185, 129, 0.08)',
              borderRadius: 999,
              paddingTop: 6,
              paddingBottom: 6,
              borderWidth: 1,
              borderColor: 'rgba(16, 185, 129, 0.25)',
            }}
          >
            <Text className="block text-xs" style={{ color: BRAND_TEXT }}>
              🎯 {cropTargetLabel}
            </Text>
          </View>
        ) : null}
      </ScrollView>

      {/* ⭐ 主按钮独立钉在最底部（始终可见可点，不受上面操作区内容高度影响） */}
      <View
        className="absolute left-0 right-0 z-[205] px-4 pt-2 border-t border-border bg-background"
        style={{ bottom: 0, paddingBottom: bottomBarPadding() }}
      >
        <Button className="w-full h-11 rounded-xl" disabled={busy || aiBusy} onClick={handleConfirm}>
          <Text className="block text-sm text-brand-foreground">{busy ? '处理中…' : (confirmText || '保存图片')}</Text>
        </Button>
      </View>

      {/* 智能高清选择面板：底部抽屉（不遮挡图片、无蒙板）——基础画面模式（直接点选） + 高清扩展（x2 超分）
          ⭐ 思傅 2026-10-19 反馈修复：此前是「全屏半透明蒙板 + 底部弹窗」结构——
             ① 蒙板 rgba(0,0,0,0.55) 盖住图片，模式预览效果看不清；
             ② 点图片区域会点到蒙板上的 onClick → 直接关闭面板，模式选择被误退出。
          现改为纯底部抽屉：图片全程完整可见（点模式即换预览），
          退出只认「取消 / 确定」两个按钮，点图片不再有任何副作用。 */}
      {srPanelOpen && (
        <View className="absolute left-0 right-0 z-[210]" style={{ bottom: 0, paddingBottom: getSafeAreaInsets().bottom }}>
          <View
            className="rounded-t-2xl p-4 bg-card"
            style={{ boxShadow: '0 -4px 24px rgba(42,40,37,0.12)' }}
          >
            <Text className="block text-foreground text-base font-medium mb-3">智能高清</Text>

            {/* P-073 §3.4 / S3：预览只用于「选模式」，不承诺所见即所得。
                后端文档管线与本地 Canvas 算法不同，确认后成品会变；这里先说清，
                避免用户以为「预览就是最终图」。文案不露阈值/一致性/OCR/识别率（D-131）。
                灰度关闭时本地预览即成品，不显示这句（否则是说谎）。 */}
            {readEditorBackendExport() && (
              <Text className="block text-muted-foreground text-xs mb-3">
                预览用于选择效果；点「确定」后按原图重新处理
              </Text>
            )}

            {/* 画面模式 / 高清扩展：用户直接点选 */}
            <Text className="block text-muted-foreground text-xs mb-2">画面模式（点击选择）</Text>
            <View className="flex flex-row flex-wrap gap-2 mb-1">
              {[...ENHANCE_PRESETS, HD_EXTENSION].map((m) => {
                const active = activeMode === m.value
                // 「原图」与「高清扩展」互斥（思傅 2026-11-30）：原图＝不增强也不放大，
                // 所以选中原图时高清扩展置灰；点了给原因，不做静默切换。
                const hdBlocked = m.value === 'hd' && activePreset === 'original'
                return (
                  <View
                    key={m.value}
                    className={`flex-1 min-w-[30%] rounded-xl py-2 items-center border ${
                      hdBlocked ? 'bg-muted border-border opacity-40' : active ? 'bg-brand border-brand' : 'bg-muted border-border'
                    }`}
                    onClick={() => {
                      if (hdBlocked) {
                        Taro.showToast({ title: '「原图」不放大，请先选一个增强模式', icon: 'none', duration: 2500 })
                        return
                      }
                      setActiveMode(m.value as 'original' | 'enhance' | 'brighten' | 'gray' | 'bw' | 'hd')
                      // 高清扩展：仅展开处理模式子选项（倍率固定 x2），不触发预览
                      if (m.value === 'hd') return
                      // 基础模式：前端本地即时预览（秒切主图），不走后端
                      void pickEnhanceModeLocal(m.value)
                    }}
                  >
                    <Text className={`block text-sm font-medium ${active ? 'text-brand-foreground' : 'text-foreground'}`}>{m.label}</Text>
                    <Text className="block text-muted-foreground text-xs mt-1">{m.hint}</Text>
                  </View>
                )
              })}
            </View>

            {/* 高清扩展专属：处理模式（倍率固定 x2，x3/x4 已取消 ⇒ 不再有倍率选择器） */}
            {activeMode === 'hd' && (
              <View className="mb-1">
                <Text className="block text-muted-foreground text-xs mb-2 mt-3">处理模式</Text>
                <View className="flex flex-row gap-2 mb-1">
                  {SR_MODES.map((m) => {
                    const active = srMode === m.value
                    return (
                      <View
                        key={m.value}
                        className={`flex-1 rounded-xl py-2 items-center border ${active ? 'bg-brand border-brand' : 'bg-muted border-border'}`}
                        onClick={() => setSrMode(m.value)}
                      >
                        <Text className={`block text-sm font-medium ${active ? 'text-brand-foreground' : 'text-foreground'}`}>{m.label}</Text>
                        <Text className="block text-muted-foreground text-xs mt-1">{m.hint}</Text>
                      </View>
                    )
                  })}
                </View>
              </View>
            )}

            {/* ⭐ 思傅 2026-10-21：强度滑杆（默认 0.5），拖动实时重算当前模式预览——
                不同来源图片明暗/清晰度不同，三档不够用，交给用户自己调到满意 */}
            {activeMode !== 'hd' && activeMode !== 'original' ? (
              <View className="mb-4 mt-3">
                <View className="flex flex-row items-center justify-between mb-2">
                  <Text className="block text-muted-foreground text-xs">
                    效果强度（{activeMode === 'bw' ? '黑白' : activeMode === 'gray' ? '灰度' : activeMode === 'brighten' ? '增亮' : '增强并锐化'}）
                  </Text>
                  <Text className="block text-foreground text-xs">{Math.round(presetSlider * 100)}</Text>
                </View>
                <Slider
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(presetSlider * 100)}
                  activeColor={BRAND}
                  backgroundColor="#E4DED1"
                  blockSize={18}
                  blockColor={BRAND}
                  style={{ margin: 0 }}
                  onChanging={(e: any) => onPresetSliderChange(Number(e.detail.value) / 100)}
                  onChange={(e: any) => onPresetSliderChange(Number(e.detail.value) / 100)}
                />
                <View className="flex flex-row items-center justify-between mt-1">
                  <Text className="block text-muted-foreground text-xs">
                    {(SLIDER_HINT[activeMode] || SLIDER_HINT.enhance).left}
                  </Text>
                  <View
                    className="block text-muted-foreground text-xs"
                    onClick={() => onPresetSliderChange(PRESET_SLIDER_DEFAULT)}
                  >
                    恢复默认
                  </View>
                  <Text className="block text-muted-foreground text-xs">
                    {(SLIDER_HINT[activeMode] || SLIDER_HINT.enhance).right}
                  </Text>
                </View>
              </View>
            ) : null}

            {/* 增强强度（P1）：把"是否过头"的把控权交给用户 */}
            {activeMode === 'hd' && (
              <>
            <Text className="block text-muted-foreground text-xs mb-2 mt-3">增强强度</Text>
            <View className="flex flex-row gap-2 mb-4">
              {ENHANCE_STRENGTHS.map((s) => {
                const active = enhanceStrength === s.value
                return (
                  <View
                    key={s.value}
                    className={`flex-1 rounded-xl py-2 items-center border ${active ? 'bg-brand border-brand' : 'bg-muted border-border'}`}
                    onClick={() => setEnhanceStrength(s.value)}
                  >
                    <Text className={`block text-sm font-medium ${active ? 'text-brand-foreground' : 'text-foreground'}`}>{s.label}</Text>
                  </View>
                )
              })}
            </View>
              </>
            )}

            <View className="flex flex-row gap-3">
              <Button
                variant="secondary"
                className="flex-1 h-10 rounded-xl"
                onClick={cancelEnhancePanel}
              >
                <Text className="block text-sm text-foreground">取消</Text>
              </Button>
              <Button className="flex-1 h-10 rounded-xl" disabled={busy || aiBusy} onClick={onConfirmEnhance}>
                <Text className="block text-sm text-brand-foreground">确定</Text>
              </Button>
            </View>
          </View>
        </View>
      )}
    </View>
  )
}

// 裁剪区外的半透明遮罩（上/下/左/右四块）
function Overlay({ crop }: { crop: Rect }) {
  const shade = 'rgba(0,0,0,0.45)'
  return (
    <View className="absolute inset-0 pointer-events-none">
      <View className="absolute left-0 right-0 top-0" style={{ height: `${crop.y * 100}%`, backgroundColor: shade }} />
      <View className="absolute left-0 right-0 bottom-0" style={{ height: `${(1 - crop.y - crop.h) * 100}%`, backgroundColor: shade }} />
      <View className="absolute top-0 bottom-0 left-0" style={{ top: `${crop.y * 100}%`, bottom: `${(1 - crop.y - crop.h) * 100}%`, width: `${crop.x * 100}%`, backgroundColor: shade }} />
      <View className="absolute top-0 bottom-0 right-0" style={{ top: `${crop.y * 100}%`, bottom: `${(1 - crop.y - crop.h) * 100}%`, width: `${(1 - crop.x - crop.w) * 100}%`, backgroundColor: shade }} />
    </View>
  )
}

/**
 * 四角透视的视觉层：四边形四条边 + 四个可拖拽圆点手柄 + 四边形外部遮罩。
 *
 * 纯视觉、不拦截触摸（pointer-events-none），手势由外层 cropTouchLayer 统一处理。
 * 遮罩实现：整个预览区铺一层半透明黑，再用「四边形内部的多边形填充」盖回亮色，
 * 等效于「只遮四边形外部」。多边形填充用 CSS `clip-path: polygon(...)`（小程序 WebView
 * 与主流渲染器均支持）；若目标端不支持，退化为纯半透明层（仍可正常拖拽，仅观感略弱）。
 */
function QuadOverlay({
  quad, imgW, imgH, activeCorner,
}: { quad: Corner[]; imgW: number; imgH: number; activeCorner: number | null }) {
  const pts = quad.map(([x, y]) => ({ x: x * imgW, y: y * imgH }))
  const edges = [
    [pts[0], pts[1]],
    [pts[1], pts[2]],
    [pts[2], pts[3]],
    [pts[3], pts[0]],
  ]
  // 用视口四角补一圈，构造「整块 - 四边形」的偶奇填充多边形
  const poly = [
    `0px 0px`, `${imgW}px 0px`, `${imgW}px ${imgH}px`, `0px ${imgH}px`,
    ...pts.map((p) => `${p.x}px ${p.y}px`),
  ].join(', ')
  return (
    <View className="absolute inset-0 pointer-events-none">
      {/* 四边形外部遮罩：整层半透明黑 + 内部挖空（clip-path evenodd） */}
      <View
        className="absolute inset-0 pointer-events-none"
        style={{
          backgroundColor: 'rgba(0,0,0,0.5)',
          clipPath: `polygon(evenodd, ${poly})`,
          WebkitClipPath: `polygon(evenodd, ${poly})`,
        }}
      />

      {/* 四条边 */}
      {edges.map(([a, b], i) => {
        const len = Math.hypot(b.x - a.x, b.y - a.y)
        const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
        return (
          <View
            key={`edge-${i}`}
            className="absolute pointer-events-none"
            style={{
              left: a.x, top: a.y - 1.5,
              width: Math.max(len, 1), height: 3,
              backgroundColor: '#ffffff',
              boxShadow: '0 0 3px rgba(0,0,0,0.6)',
              transform: `rotate(${angle}deg)`,
              transformOrigin: '0 50%',
              borderRadius: 2,
            }}
          />
        )
      })}

      {/* 四个角点手柄 */}
      {pts.map((p, i) => {
        const active = activeCorner === i
        return (
          <View
            key={`corner-${i}`}
            className="absolute pointer-events-none"
            style={{
              width: active ? 28 : 22,
              height: active ? 28 : 22,
              left: p.x - (active ? 14 : 11),
              top: p.y - (active ? 14 : 11),
              borderRadius: 999,
              borderWidth: 3, borderStyle: 'solid', borderColor: '#ffffff',
              backgroundColor: active ? BRAND : 'rgba(16, 185, 129,0.92)',
              boxShadow: '0 1px 4px rgba(0,0,0,0.5)',
            }}
          />
        )
      })}
    </View>
  )
}

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v))
}

// ---------- 四角几何工具 ----------

/** 多边形面积（鞋带公式），返回绝对值归一化到 [0,1]² 坐标系。 */
function polygonArea(pts: Corner[]): number {
  let s = 0
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]
    const [x2, y2] = pts[(i + 1) % pts.length]
    s += x1 * y2 - x2 * y1
  }
  return Math.abs(s) / 2
}

/** 四边形是否有效：面积足够大，且四个顶点顺序不自交（凸且有序）。 */
function isValidQuad(pts: Corner[]): boolean {
  if (polygonArea(pts) < MIN_QUAD_AREA) return false
  // 按给出的顺序 [tl,tr,br,bl] 检查叉积同号（凸）
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const [x1, y1] = pts[i]
    const [x2, y2] = pts[(i + 1) % 4]
    const [x3, y3] = pts[(i + 2) % 4]
    const cross = (x2 - x1) * (y3 - y2) - (y2 - y1) * (x3 - x2)
    if (Math.abs(cross) < 1e-6) continue
    const s = cross > 0 ? 1 : -1
    if (sign === 0) sign = s
    else if (s !== sign) return false
  }
  return true
}

/**
 * 【已废弃 cropToBufferRect】旧方案把归一化裁剪框映射到缓冲像素再让 canvasToTempFilePath
 * 按区域截取 —— 该 API 的 x/y/width/height 实为「CSS 显示尺寸」口径，CSS 与缓冲一旦失配
 * 就会整体错位（裁剪跑飞/旋转累积放大）。新方案改为：九参 drawImage 把选区直接画满缓冲
 * （Canvas 规范保证的精确映射）+ CSS 同步为缓冲 + 全区域导出，对口径完全免疫。
 */

/**
 * 矩形裁剪的单边最小尺寸（占整图比例）。
 * 旧值 0.12（12%）太大：用户把宽度拖到约 1/8 图宽就再也缩不动，无法精确圈住窄图/小题。
 * 降到 0.03（3%）——既能精确微调，又保留极小下限防止拖成 0 宽/0 高产生空图。
 * 四边形模式另有 MIN_QUAD_AREA 防退化，与此独立。
 */
const MIN_SIZE = 0.03

function applyDrag(r: Rect, target: DragTarget, dx: number, dy: number): Rect {
  const next = { ...r }
  switch (target) {
    case 'tl':
      next.x = r.x + dx; next.y = r.y + dy; next.w = r.w - dx; next.h = r.h - dy
      break
    case 'tr':
      next.y = r.y + dy; next.w = r.w + dx; next.h = r.h - dy
      break
    case 'bl':
      next.x = r.x + dx; next.w = r.w - dx; next.h = r.h + dy
      break
    case 'br':
      next.w = r.w + dx; next.h = r.h + dy
      break
    case 'l':
      next.x = r.x + dx; next.w = r.w - dx
      break
    case 'r':
      next.w = r.w + dx
      break
    case 't':
      next.y = r.y + dy; next.h = r.h - dy
      break
    case 'b':
      next.h = r.h + dy
      break
    case 'move':
      next.x = r.x + dx; next.y = r.y + dy
      break
  }
  return next
}

function clampCrop(r: Rect): Rect {
  let { x, y, w, h } = r
  if (w < MIN_SIZE) w = MIN_SIZE
  if (h < MIN_SIZE) h = MIN_SIZE
  if (w > 1) w = 1
  if (h > 1) h = 1
  x = clamp(x, 0, 1 - w)
  y = clamp(y, 0, 1 - h)
  return { x, y, w, h }
}

// ─────────────────────────────────────────────────────────────────────────────
// 智能高清·基础画面模式：前端像素级滤镜（对标扫描王/夸克的即时预览）
// 这些运算在客户端 Canvas 完成，点击即出预览，不依赖后端推理与网络往返。
// 仅「高清扩展」(x2/x3/x4 超分) 才走后端模型。
// ─────────────────────────────────────────────────────────────────────────────

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v
}

// ─────────────────────────────────────────────────────────────────────────────
// 光照归一化（思傅 2026-10-22 引入，对标主流扫描App的「Magic Color」管线）
//
// 主流应用（扫描全能王 Magic Color / Adobe Scan 增强 / Microsoft Lens）与本地实现
// 的最大差距**不在二值化算法本身**，而在前置的光照归一化：
//
//   手机照片 I(x,y) = 纸面反射率 R(x,y) × 空间非均匀光照 L(x,y)（手影/灯影/渐变）
//   直接对 I 做阈值或对比处理，阴影区背景被一起压暗 ⇒ 文字与背景同时变灰
//   ⇒ 花斑、黑团、淡字丢失（此前 Sauvola 只能部分补救）。
//
// 业界标准做法（Retinex 分解）：
//   ① 估计背景面 I_bg：灰度**形态学膨胀**（核 > 笔画宽，把深色笔画「填掉」，只留纸面）
//      + **大半径平滑**（去掉残留笔画边缘与纸纹）⇒「如果没有墨迹，纸在这里该有多亮」
//   ② 归一化 I_norm = I × 255 / max(I_bg, ε)
//      阴影是**乘性**衰减（L_shadow = 0.25·L_ambient），该标量在分子分母中完全抵消
//      ⇒ 阴影区被拉回与亮区一致；三通道共用同一标量 ⇒ 彩色不偏色（色度不变性）
//   ③ 之后再做对比拉伸 / 自适应二值化，输入已是一片「光照均匀的白纸」。
//
// 实测参考参数（10万+文档图像口径）：膨胀核 11×11（7–21，必须 > 笔画宽）；
// 平滑核 31×31（21–51，取膨胀核 3~5 倍）。
//
// 性能：背景面是低频场，在 1/4 降采样网格上算再双线性插回，内存与耗时降 ~16×。
// ─────────────────────────────────────────────────────────────────────────────

/** 可分离最大值滤波（灰度膨胀）：行→列两遍，O(n)。src/tmp/out 互不重叠 */
function maxFilter(src: Float32Array, w: number, h: number, k: number, tmp: Float32Array, out: Float32Array) {
  const r = (k - 1) >> 1
  const dq = new Int32Array(Math.max(w, h))
  for (let y = 0; y < h; y++) {
    const row = y * w
    let head = 0, tail = 0, next = 0
    for (let x = 0; x < w; x++) {
      const hi = x + r < w ? x + r : w - 1
      while (next <= hi) {
        const v = src[row + next]
        while (tail > head && src[row + dq[tail - 1]] <= v) tail--
        dq[tail++] = next++
      }
      const lo = x - r
      while (head < tail && dq[head] < lo) head++
      tmp[row + x] = src[row + dq[head]]
    }
  }
  for (let x = 0; x < w; x++) {
    let head = 0, tail = 0, next = 0
    for (let y = 0; y < h; y++) {
      const hi = y + r < h ? y + r : h - 1
      while (next <= hi) {
        const v = tmp[next * w + x]
        while (tail > head && tmp[dq[tail - 1] * w + x] <= v) tail--
        dq[tail++] = next++
      }
      const lo = y - r
      while (head < tail && dq[head] < lo) head++
      out[y * w + x] = tmp[dq[head] * w + x]
    }
  }
}

/** 可分离盒式模糊（滑动求和），O(n)。用大盒式近似中值——背景面本就该平滑 */
function boxBlur(src: Float32Array, w: number, h: number, k: number, tmp: Float32Array, out: Float32Array) {
  const r = (k - 1) >> 1
  const inv = 1 / k
  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    for (let i = -r; i <= r; i++) { const xi = i < 0 ? 0 : i >= w ? w - 1 : i; sum += src[row + xi] }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum * inv
      const ai = x + r + 1
      sum += src[row + (ai >= w ? w - 1 : ai)] - src[row + (x - r < 0 ? 0 : x - r)]
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let i = -r; i <= r; i++) { const yi = i < 0 ? 0 : i >= h ? h - 1 : i; sum += tmp[yi * w + x] }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum * inv
      const ai = y + r + 1
      sum += tmp[(ai >= h ? h - 1 : ai) * w + x] - tmp[(y - r < 0 ? 0 : y - r) * w + x]
    }
  }
}

/**
 * 光照归一化主入口：估计纸面背景并按除法拉平光照（去阴影 / 光照不均）。
 * @param strength 0=不处理，1=完全归一化；中间值按比例混合，避免过度抹掉纸纹与淡印
 */
function normalizeIllumination(d: Uint8ClampedArray, w: number, h: number, strength = 1) {
  if (strength <= 0 || w < 32 || h < 32) return
  const DS = 4
  const gw = Math.max(6, Math.ceil(w / DS))
  const gh = Math.max(6, Math.ceil(h / DS))
  const odd = (v: number) => (v % 2 === 0 ? v + 1 : v)
  // 核随降采样后的短边自适应：膨胀核必须 > 笔画宽（1/4 尺度上笔画约 1~2px）
  const shortS = Math.min(gw, gh)
  const kDil = odd(Math.max(5, Math.min(15, Math.round(shortS / 30))))
  const kBlur = odd(Math.max(15, Math.min(41, Math.round(shortS / 8))))

  // ① 降采样灰度（盒式平均，天然抗噪）
  const small = new Float32Array(gw * gh)
  for (let y = 0; y < gh; y++) {
    const y0 = y * DS
    const y1 = Math.min(h, y0 + DS)
    for (let x = 0; x < gw; x++) {
      const x0 = x * DS
      const x1 = Math.min(w, x0 + DS)
      let s = 0, c = 0
      for (let yy = y0; yy < y1; yy++) {
        const row = yy * w
        for (let xx = x0; xx < x1; xx++) {
          const i = row + xx
          s += 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]
          c++
        }
      }
      small[y * gw + x] = c ? s / c : 0
    }
  }
  // ② 背景面：膨胀抹笔画 → 大半径平滑
  const t1 = new Float32Array(gw * gh)
  const dil = new Float32Array(gw * gh)
  const bg = new Float32Array(gw * gh)
  maxFilter(small, gw, gh, kDil, t1, dil)
  boxBlur(dil, gw, gh, kBlur, t1, bg)

  // ③ 双线性插回全图，逐像素乘增益（三通道同一标量 ⇒ 不偏色）
  const GAIN_MAX = 2.0 // 原 3.5：暗背景/大面积中间调被整体洗白、层次压平
  const GAIN_MIN = 0.5
  for (let y = 0; y < h; y++) {
    const sy = (y + 0.5) / DS - 0.5
    let y0 = Math.floor(sy)
    let ty = sy - y0
    if (y0 < 0) { y0 = 0; ty = 0 }
    if (y0 > gh - 2) { y0 = gh - 2; ty = 1 }
    for (let x = 0; x < w; x++) {
      const sx = (x + 0.5) / DS - 0.5
      let x0 = Math.floor(sx)
      let tx = sx - x0
      if (x0 < 0) { x0 = 0; tx = 0 }
      if (x0 > gw - 2) { x0 = gw - 2; tx = 1 }
      const b00 = bg[y0 * gw + x0]
      const b01 = bg[y0 * gw + x0 + 1]
      const b10 = bg[(y0 + 1) * gw + x0]
      const b11 = bg[(y0 + 1) * gw + x0 + 1]
      const bgv = b00 * (1 - tx) * (1 - ty) + b01 * tx * (1 - ty) + b10 * (1 - tx) * ty + b11 * tx * ty
      let a = 255 / (bgv > 1 ? bgv : 1)
      if (a > GAIN_MAX) a = GAIN_MAX
      else if (a < GAIN_MIN) a = GAIN_MIN
      const gain = 1 + (a - 1) * strength
      const i = y * w + x
      d[4 * i] = clamp255(d[4 * i] * gain)
      d[4 * i + 1] = clamp255(d[4 * i + 1] * gain)
      d[4 * i + 2] = clamp255(d[4 * i + 2] * gain)
      d[4 * i + 3] = 255
    }
  }
}

/**
 * 百分位对比拉伸：用 low%~high% 分位（而非 min/max，抗极值）把有效灰度区间拉到 0..255。
 * 动态范围本来就不宽（hi-lo<16）时不动，避免放大噪点。
 */
function stretchPercentileGray(gray: Float32Array | Float64Array, n: number, lowPct = 0.02, highPct = 0.98) {
  const hist = new Uint32Array(256)
  for (let i = 0; i < n; i++) {
    const v = gray[i] | 0
    hist[v < 0 ? 0 : v > 255 ? 255 : v]++
  }
  let lo = 0, hi = 255, acc = 0
  const loTarget = n * lowPct
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= loTarget) { lo = v; break } }
  acc = 0
  const hiTarget = n * (1 - highPct)
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= hiTarget) { hi = v; break } }
  if (hi - lo < 16) return
  const scale = 255 / (hi - lo)
  for (let i = 0; i < n; i++) gray[i] = (gray[i] - lo) * scale
}

/**
 * 文档曲线（对标保色分段 S 曲线）：
 *   v ≥ thetaHigh → 255（背景白化：纸纹 / 背面透印字压白）
 *   v <  thetaLow  → v·gammaDark（墨迹加深，压暗铅笔/圆珠笔）
 *   中间调线性拉伸到 [betaFloor, 255]，斜率 >1 扩展对比
 */
function applyDocumentCurve(gray: Float32Array, n: number, thetaHigh = 214, thetaLow = 40, gammaDark = 0.78, betaFloor = 30) {
  const slope = (255 - betaFloor) / (thetaHigh - thetaLow)
  for (let i = 0; i < n; i++) {
    const v = gray[i]
    gray[i] = v >= thetaHigh ? 255 : v < thetaLow ? v * gammaDark : betaFloor + (v - thetaLow) * slope
  }
}

/** 把灰度数组写回 RGBA（三通道同值） */
function writeGrayToRgba(d: Uint8ClampedArray, gray: Float32Array, n: number) {
  for (let i = 0; i < n; i++) {
    const v = clamp255(gray[i])
    d[4 * i] = d[4 * i + 1] = d[4 * i + 2] = v
    d[4 * i + 3] = 255
  }
}

/** 从 RGBA 取灰度 */
function readGray(d: Uint8ClampedArray, n: number): Float32Array {
  const g = new Float32Array(n)
  for (let i = 0; i < n; i++) g[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]
  return g
}

/**
 * 基础模式像素处理：
 *  - original：原样直出
 *  - gray：灰度（保留层次）
 *  - brighten：增亮 + 轻度提对比（偏暗/阴影图）
 *  - enhance：增强并锐化（提对比 + 3x3 非锐化，让印刷体更清晰）
 *  - bw：白底黑字二值化（Sauvola 局部自适应阈值 + 中值去斑 + 自动反相纠正，
 *    确保背景白、文字黑、干净清晰；对阴影/噪点照片鲁棒，实测见 binarizeWhiteBgBlackInk 注释）
 *
 * ⚠️ 所有模式共用前置 `normalizeIllumination`（去阴影/光照不均）——
 *    2026-10-22 对标主流扫描App补上的关键一环。此前各模式直接吃原始照片，
 *    一遇手影/灯影就被带崩；现在输入已是一片「光照均匀的白纸」。
 */
function applyPresetPixels(
  d: Uint8ClampedArray,
  n: number,
  w: number,
  h: number,
  preset: string,
  strength: 'weak' | 'medium' | 'strong',
  slider: number = PRESET_SLIDER_DEFAULT,
) {
  if (preset === 'original') return

  // ── 共用前置：光照归一化（去阴影/光照不均）──────────────────────────────
  // 固定较强力度 0.9：Retinex 分解的纯增益步，不做反而把手影留给后续处理。
  normalizeIllumination(d, w, h, 0.5) // 原固定 0.9：光照归一化过强会洗掉浅色笔迹

  if (preset === 'gray') {
    // 灰度 + 文档曲线（背景白化 + 中间调对比扩展），滑杆再叠一层用户对比
    const g = readGray(d, n)
    stretchPercentileGray(g, n)
    applyDocumentCurve(g, n)
    const contrast = 1.0 + slider * 0.55
    for (let i = 0; i < n; i++) g[i] = (g[i] - 128) * contrast + 128
    writeGrayToRgba(d, g, n)
    return
  }

  if (preset === 'brighten') {
    // 思傅 2026-10-22 反馈「增亮把文字处理得比较淡、看不清」。
    //
    // 根因：Gamma 提亮是**全画面**抬升，文字（暗）也被一起抬亮（实测 40 → 61）；
    // 而旧文档曲线 thetaLow=46 又把 61 判进「中间调」继续抬到 66
    // ⇒ 文字比原图还淡（背景 240→255，对比反而从 200 掉到 188）。
    //
    // 修法：增亮只管**背景**，文字必须更深。
    //  ① 提亮幅度收敛（阴影已由前置光照归一化处理，不必再猛提）：gamma 1→0.70
    //  ② 文档曲线把「墨」的判定阈值抬到 90 并加强压暗（gammaDark 0.55）
    //     ⇒ 文字落在墨区被压暗（实测 40 → ~22），比原图更深更清晰；
    //        背景 ≥214 一律拉到纯白 255。
    // 净效果：画面更亮更干净，且文字对比从 200 提升到 ~233。
    const g = readGray(d, n)
    const gamma = 1 - slider * 0.30 // s=0 → 1（不动）；s=1 → 0.70（明显提亮）
    for (let i = 0; i < n; i++) g[i] = 255 * Math.pow(g[i] / 255, gamma)
    applyDocumentCurve(g, n, 214, 90, 0.55, 30)
    const contrast = 1.0 + slider * 0.15
    for (let i = 0; i < n; i++) g[i] = (g[i] - 128) * contrast + 128
    writeGrayToRgba(d, g, n)
    return
  }

  if (preset === 'enhance') {
    // 对比拉伸 + 非锐化；保色（不动色度），只拉亮度与边缘
    const g = readGray(d, n)
    stretchPercentileGray(g, n, 0.02, 0.98) // 原 0.01/0.995 极值分位把淡色内容一起拉向 0/255
    const a = 1.0 + slider * 0.6 + (strength === 'strong' ? 0.2 : strength === 'weak' ? -0.15 : 0)
    const b = slider * 20
    for (let i = 0; i < n; i++) g[i] = (g[i] - 128) * a + 128 + b
    writeGrayToRgba(d, g, n)
    sharpen3x3(d, w, h, Math.min(0.6, 0.15 + slider * 0.45)) // 原上限 1.65 且无 halo 限幅，产生白边/笔画粘连
    return
  }

  if (preset === 'bw') {
    // 思傅 2026-10-21：纯扫 Sauvola k 会让两端崩（s 小→字糊成黑团，s 大→全白）。
    // 改为「稳健基线 + 滑块控制墨迹粗细」，两端都保持可读。
    binarizeWhiteBgBlackInk(d, n, w, h, slider)
    return
  }
}

/**
 * 白底黑字二值化（Sauvola 局部自适应阈值 + 3x3 中值去斑 + 自动反相兜底）。
 *
 * ── 为什么必须用局部自适应（思傅 2026-10-19 实测换来的） ─────────────────
 * 旧实现是「3x3 模糊 + 全局 Otsu」：在**光照不均**（阴影渐变）或**高噪点**
 * （屏拍/翻拍/压缩 artifacts）照片上，全局阈值无法适应画面各区域亮度差异，
 * 整张图会变成花斑噪点——用户截图实证：数学试卷拍屏后点「黑白」直接成花屏。
 *
 * Sauvola 是文档二值化的业界标准：逐像素按「局部均值 μ 与局部标准差 σ」
 * 计算阈值 T = μ·(1 + k·(σ/R − 1))，阴影区/噪点区都能正确分离墨迹与背景。
 * 积分图（summed-area table）把窗口统计从 O(n·win²) 降到 O(n)，手机端可跑。
 * 参数经真实故障图 A/B 实测定型：k=0.2、窗口 = max(15, 短边/15) 取奇、
 * R=128、3x3 中值去孤立斑（保标点：中值阈 5/9 邻域）。
 */
/**
 * 白底黑字二值化（思傅 2026-10-21 重做：稳健基线 + 滑块微调墨迹粗细）。
 *
 * 完整管线（2026-10-22 对标主流扫描App补强）：
 *   ① 光照归一化（由调用方 applyPresetPixels 前置完成）——去手影/灯影/光照渐变
 *   ② 百分位对比拉伸——把淡印的低动态范围拉开，Sauvola 才判得出细笔画
 *   ③ Sauvola 局部自适应阈值（固定 k=0.2，窗口随短边自适应）
 *   ④ 3x3 中值去斑（孤立噪点抹掉，成片笔画保留，标点不误伤）
 *   ⑤ 滑块控制墨迹粗细（±2px 形态学）
 *   ⑥ 自动反相兜底（暗背景照片）
 *
 * ── 为什么不用「扫 Sauvola k」调滑块（2026-10-21 教训）────────────────
 * 旧实现滑块线性映射到 Sauvola 的 k（自适应程度）：s→0 时阈值抬高、判墨暴增，
 * 字糊成黑团；s→1 时阈值压低、判墨几乎为零，图近乎全白——两端都不可用。
 * k 是「局部自适应程度」，不是「黑白对比」，拿它当滑块等于把整图推向极端。
 *
 * 新做法：
 *  1. 先用**固定 k=0.2**（历史真实故障图 A/B 定型值）跑 Sauvola 局部自适应，
 *     得到一张稳健可读的基准二值图（背景白、文字黑）。
 *  2. 滑块 s∈[0,1] 只做**小幅墨迹粗细微调**（膨胀/侵蚀墨迹 + 阈值偏置）：
 *     s=0.5 恰好 = 基准原样；s<0.5 墨迹略收（字变细、防糊）；s>0.5 墨迹略放
 *     （字变粗、防断笔）。幅度克制（±），保证两端依旧可读、不会崩成黑团/全白。
 *  3. 3x3 中值去斑保标点；自动反相兜底（暗背景照片）。
 */
function binarizeWhiteBgBlackInk(d: Uint8ClampedArray, n: number, w: number, h: number, slider: number = PRESET_SLIDER_DEFAULT) {
  const gray = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    gray[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]
  }
  // ② 百分位对比拉伸：淡印/低动态范围原图先拉开，Sauvola 才判得出细笔画
  stretchPercentileGray(gray, n)
  // 窗口随图尺寸自适应（思傅 2026-10-22 调：旧公式 短边/15 对手机大图给出 80+，
  // 窗口过大 → 局部统计被大片背景主导 → 细笔画判不出 → **文字发糊**）。
  // 研究口径：300DPI 扫描 15~25；>31 会糊。这里 短边/45 并夹在 [15,31]，
  // 对 1600×1200 得 27（约 0.7 个汉字高，足够稳定又不糊），强制奇数。
  let win = Math.round(Math.min(w, h) / 45)
  if (win < 15) win = 15
  if (win > 31) win = 31
  if (win % 2 === 0) win += 1
  const r = (win - 1) / 2
  const area = win * win
  // 积分图（边缘复制 padding）
  const pw = w + 2 * r
  const ph = h + 2 * r
  const SW = pw + 1
  const intSum = new Float64Array(SW * (ph + 1))
  const intSq = new Float64Array(SW * (ph + 1))
  for (let i = 0; i < ph; i++) {
    const rowBase = (i + 1) * SW
    const prevBase = i * SW
    const gy = i < r ? 0 : i >= ph - r ? h - 1 : i - r
    for (let j = 0; j < pw; j++) {
      const gx = j < r ? 0 : j >= pw - r ? w - 1 : j - r
      const v = gray[gy * w + gx]
      const idx = rowBase + j + 1
      intSum[idx] = v + intSum[prevBase + j + 1] + intSum[rowBase + j] - intSum[prevBase + j]
      const v2 = v * v
      intSq[idx] = v2 + intSq[prevBase + j + 1] + intSq[rowBase + j] - intSq[prevBase + j]
    }
  }
  // ⭐ 固定稳健基线 k（不再随滑块扫），只做局部自适应。
  // 思傅 2026-10-22 调：0.2 → 0.30。Sauvola T = μ(1 + k(σ/R − 1))，σ/R−1 为负，
  // k 越大阈值越低 ⇒ 判墨越少 ⇒ 笔画更细更利落。研究口径：0.2=干净现代文档（保守）、
  // 0.3=典型文档、0.32 为文档扫描实测最优。已做光照归一化 + 保细线去斑，可放心用 0.30。
  const K = 0.3
  const R = 128
  // 滑块 → 阈值偏置（小幅，两端不崩）：s=0.5 → 0；s<0.5 → 阈值略降(墨少=字细)
  // s>0.5 → 阈值略升(墨多=字粗)。偏置幅度控制在 ±14 亮度，保证可读。
  const bias = (slider - 0.5) * 28
  const bin = new Uint8Array(n)
  let ink = 0
  for (let y = 0; y < h; y++) {
    const y1 = y
    const y2 = y + 2 * r + 1
    for (let x = 0; x < w; x++) {
      const x1 = x
      const x2 = x + 2 * r + 1
      const s = intSum[y2 * SW + x2] - intSum[y1 * SW + x2] - intSum[y2 * SW + x1] + intSum[y1 * SW + x1]
      const sq = intSq[y2 * SW + x2] - intSq[y1 * SW + x2] - intSq[y2 * SW + x1] + intSq[y1 * SW + x1]
      const mean = s / area
      const variance = sq / area - mean * mean
      const std = variance > 0 ? Math.sqrt(variance) : 0
      const T = mean * (1 + K * (std / R - 1)) + bias
      const isInk = gray[y * w + x] < T
      if (isInk) ink++
      bin[y * w + x] = isInk ? 0 : 255
    }
  }
  // 保细线的条件形态学（对标「3x3 开运算去噪点 + 闭运算补断裂」）。
  //
  // ⚠️ 旧版写的是「3x3 邻域黑数 >= 5 才判黑」——那是**中值滤波**，而中值滤波会
  //    把 1px 细笔画整条抹掉（一条竖线在 3x3 里只有上/中/下 3 个黑，< 5 ⇒ 判白）。
  //    这正是思傅 2026-10-22 反馈「黑白后文字发糊」的主因。
  //
  // 新规则（只对明显不该存在的像素动手，其余原样保留）：
  //   中心黑 & 邻域黑数 ≤ 2 ⇒ 孤立噪点，抹白（开运算）
  //   中心白 & 邻域黑数 ≥ 7 ⇒ 笔画内的空洞/断口，补黑（闭运算）
  //   其余保持原样 ⇒ 1px 细笔画（邻域 3 个黑 > 2）完整保留
  const med = new Uint8Array(n)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let black = 0
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx < 0 || nx >= w) continue
          if (bin[ny * w + nx] === 0) black++
        }
      }
      const i = y * w + x
      if (bin[i] === 0) {
        // 本身是墨：邻域墨太少 ⇒ 孤立噪点
        med[i] = black <= 2 ? 255 : 0
      } else {
        // 本身是白：邻域墨极多 ⇒ 笔画中间被判白的空洞/断口，补回来
        med[i] = black >= 7 ? 0 : 255
      }
    }
  }
  // ⭐ 滑块控制墨迹粗细：s>0.5 轻微膨胀（保断笔、字稍粗），s<0.5 轻微侵蚀（防糊、字稍细）
  //    幅度克制（1~2 像素内），两端仍可读。s=0.5 不做形态学，保持基准。
  const morph = Math.round((slider - 0.5) * 4) // -2..2，0=不动
  const out = new Uint8Array(n)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (morph === 0) { out[i] = med[i]; continue }
      // 取邻域墨迹数（3x3），按 morph 方向判定
      let black = 0
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx < 0 || nx >= w) continue
          if (med[ny * w + nx] === 0) black++
        }
      }
      // morph>0 膨胀：black>=阈值即变黑（阈值随 morph 降低→更易黑=变粗）
      // morph<0 侵蚀：black>阈值才保黑（阈值随 morph 升高→更易白=变细）
      const need = morph > 0 ? Math.max(1, 5 - morph) : 5 - morph
      out[i] = black >= need ? 0 : 255
    }
  }
  // 自动反相兜底：暗背景/曝光异常照片（墨迹过半 → 实际是黑底白字）
  const invert = ink / n > 0.55
  for (let i = 0; i < n; i++) {
    let v = out[i]
    if (invert) v = 255 - v
    d[4 * i] = d[4 * i + 1] = d[4 * i + 2] = v
    d[4 * i + 3] = 255
  }
}

/** 3x3 非锐化（拉普拉斯边缘增强），amount 控制强度，不过冲 */
function sharpen3x3(d: Uint8ClampedArray, w: number, h: number, amount: number) {
  const lum = new Float64Array(w * h)
  for (let i = 0; i < w * h; i++) {
    lum[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]
  }
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const lap = lum[i] * 4 - lum[i - 1] - lum[i + 1] - lum[i - w] - lum[i + w]
      const add = lap * amount
      d[4 * i] = clamp255(d[4 * i] + add)
      d[4 * i + 1] = clamp255(d[4 * i + 1] + add)
      d[4 * i + 2] = clamp255(d[4 * i + 2] + add)
    }
  }
}
