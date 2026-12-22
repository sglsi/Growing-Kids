import { View, Text, Image, Swiper, SwiperItem, Canvas } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useState, type ReactNode } from 'react'
import { RotateCcw, RotateCw, Crop, Maximize2, Wand } from 'lucide-react-taro'
import ImageEditor, { PRINT_MAX_SIDE } from '@/components/image-editor'
import { rotateImageFile } from '@/lib/rotate-image'
import { hideLoadingSafe } from '@/lib/loading'
import { getWindowSize } from '@/lib/device-info'
import { Network } from '@/network'

/**
 * D-280 / P-121（思傅 2026-12-18）：「预览效果」共享单页查看/调整器。
 *
 * 资料库「处理并合成 PDF」弹层的合成预览、编辑 PDF 页「批量编辑 → 预览效果」
 * 都用它：点缩略图进入全屏（可左右滑动切换），支持
 *   放大（原生双指缩放，只查看，不写回）
 *   左转90° / 右转90° / 裁剪 / 调整（完整 ImageEditor：自动调正、智能高清四档+强度+高清扩展、四角透视等）
 * 旋转/裁剪/调整的结果通过 `onEdited(page, localPath)` 回传，由调用方记为该页的
 * 手动调整成品；最终提交时上传并把对象 key 交给后端覆盖该页（写进最终 PDF）。
 *
 * 层级：查看层 z 300；打开 ImageEditor 时先隐藏查看层（ImageEditor 自带 z 200，
 * 同层叠放会互相压住，沿用 D-279 合成预览口径）。
 */
export interface PreviewViewerPage {
  /** 1 基页码（用于回传，不改页序） */
  page: number
  /** 当前展示图：已手动调整过 = 本地临时文件；否则 = 预览图的 URL */
  src: string
}

interface Props {
  visible: boolean
  pages: PreviewViewerPage[]
  /** 当前页在 pages 中的下标（受控） */
  index: number
  onIndexChange: (i: number) => void
  onClose: () => void
  /** 某页经编辑器确认后的本地成品路径；调用方保存并回填该页 src */
  onEdited: (page: number, localPath: string) => void
  hint?: string
}

const ROTATE_CANVAS_ID = 'pagePreviewRotateCanvas'
const SCREEN_H = getWindowSize().height
const DEFAULT_HINT = '放大仅查看；旋转 / 裁剪 / 调整会写入最终 PDF（未改的页仍按批量效果）'

function ViewerTool({ icon, label, disabled, onClick }: {
  icon: ReactNode
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <View className="flex flex-col items-center" style={{ opacity: disabled ? 0.4 : 1 }} onClick={onClick}>
      {icon}
      <Text style={{ color: '#fff', fontSize: 12, marginTop: 4 }}>{label}</Text>
    </View>
  )
}

/** 远程预览图先落到本地临时文件（旋转烘焙需要本地图；本地编辑结果直接返回） */
async function toLocalFile(src: string): Promise<string> {
  if (!/^https?:\/\//i.test(src)) return src
  const dl: any = await (Network.downloadFile as any)({ url: src, timeout: 30000 })
  const p = dl?.tempFilePath
  if (!p) throw new Error('图片下载失败')
  return p
}

export default function PagePreviewViewer({
  visible, pages, index, onIndexChange, onClose, onEdited, hint,
}: Props) {
  const [busy, setBusy] = useState(false)
  const [editorMode, setEditorMode] = useState<'crop' | 'adjust' | null>(null)
  const [canvasSize, setCanvasSize] = useState({ w: 1, h: 1 })
  const cur = index >= 0 && index < pages.length ? pages[index] : null

  useEffect(() => {
    if (!visible) setEditorMode(null)
  }, [visible])

  const handleZoom = () => {
    if (!pages.length || !cur) return
    const urls = pages.map((p) => p.src).filter(Boolean)
    if (!urls.length) return
    void Taro.previewImage({ urls, current: cur.src }).catch((e) => console.warn('[page-preview] 放大预览不可用', e))
  }

  /** 左转/右转 90°：把方向烘焙进图片本身（预览图先下载成本地文件） */
  const handleRotate = async (dir: 1 | -1) => {
    if (!cur || busy) return
    setBusy(true)
    Taro.showLoading({ title: dir === 1 ? '右转中…' : '左转中…', mask: true })
    try {
      const local = await toLocalFile(cur.src)
      const out = await rotateImageFile(local, dir, ROTATE_CANVAS_ID, async (w, h) => {
        setCanvasSize({ w, h })
      })
      onEdited(cur.page, out)
    } catch (e) {
      console.error('[page-preview] 旋转失败', e)
      hideLoadingSafe()
      Taro.showToast({ title: '旋转失败，请重试', icon: 'none' })
    } finally {
      hideLoadingSafe()
      setBusy(false)
    }
  }

  const handleEditorConfirm = (path: string) => {
    const page = cur?.page
    setEditorMode(null)
    if (page != null && path) onEdited(page, path)
  }

  if (!visible && editorMode === null) return null

  return (
    <View>
      {visible && editorMode === null && cur && (
        <View
          style={{
            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 300,
            backgroundColor: '#000', display: 'flex', flexDirection: 'column',
          }}
        >
          <View style={{ padding: '14px 16px', display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ color: '#fff', fontSize: 14 }}>- {index + 1} / {pages.length} -</Text>
            <View className="px-2 py-1" onClick={onClose}>
              <Text style={{ color: '#fff', fontSize: 16 }}>✕</Text>
            </View>
          </View>
          <Swiper
            current={index}
            circular={false}
            indicatorDots={false}
            duration={200}
            onChange={(e) => onIndexChange(e.detail.current)}
            style={{ width: '100%', height: SCREEN_H - 165 }}
          >
            {pages.map((p) => (
              <SwiperItem key={p.page}>
                <Image src={p.src} mode="aspectFit" style={{ width: '100%', height: '100%' }} />
              </SwiperItem>
            ))}
          </Swiper>
          <Text style={{ color: 'rgba(255,255,255,0.6)', fontSize: 12, textAlign: 'center', padding: '6px 0 2px' }}>
            {hint || DEFAULT_HINT}
          </Text>
          <View
            style={{
              flexShrink: 0, padding: '10px 12px 18px', backgroundColor: '#111',
              display: 'flex', flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center',
            }}
          >
            <ViewerTool icon={<Maximize2 size={22} color="#ffffff" />} label="放大" onClick={handleZoom} />
            <ViewerTool
              icon={<RotateCcw size={22} color="#ffffff" />}
              label="左转90°"
              disabled={busy}
              onClick={() => void handleRotate(-1)}
            />
            <ViewerTool
              icon={<RotateCw size={22} color="#ffffff" />}
              label="右转90°"
              disabled={busy}
              onClick={() => void handleRotate(1)}
            />
            <ViewerTool icon={<Crop size={22} color="#ffffff" />} label="裁剪" onClick={() => { if (!busy) setEditorMode('crop') }} />
            <ViewerTool icon={<Wand size={22} color="#ffffff" />} label="调整" onClick={() => { if (!busy) setEditorMode('adjust') }} />
          </View>
          {/* 离屏 Canvas：旋转烘焙用，CSS 尺寸与缓冲严格 1:1（同 rotate-image 已验证口径） */}
          <Canvas
            type="2d"
            id={ROTATE_CANVAS_ID}
            style={{ position: 'absolute', left: '-9999px', top: 0, width: canvasSize.w, height: canvasSize.h }}
          />
        </View>
      )}
      {/* D-279 口径：打开编辑器时查看层隐藏，避免两个 z 层抢层 */}
      <ImageEditor
        visible={visible && editorMode !== null}
        src={cur?.src || ''}
        maxSide={PRINT_MAX_SIDE}
        cropOnly={editorMode === 'crop'}
        enableSaveToInbox={false}
        confirmText="用这张图"
        onCancel={() => setEditorMode(null)}
        onConfirm={handleEditorConfirm}
      />
    </View>
  )
}
