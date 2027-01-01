import { useEffect, useState } from 'react'
import Taro from '@tarojs/taro'
import { ScrollView, Text, View } from '@tarojs/components'
import { trace, traceCopyText, traceReset } from '@/lib/input-trace'

/** D-371 临时：把采集函数挂到全局，供各 hook 内的 tr() 埋点调用（不新增跨模块依赖，门禁 mock 不受影响） */
try {
  const g = globalThis as unknown as { __gkTrace?: typeof trace; __gkTraceText?: typeof traceCopyText }
  g.__gkTrace = trace
  g.__gkTraceText = traceCopyText
} catch { /* 忽略 */ }

/**
 * 临时诊断悬浮按钮（D-371 黑匣子，诊断完成即撤）。
 * 默认收起时只是一个 28px 小圆点贴在屏幕右侧，不影响操作；点开显示事件流，可复制/导出txt/清空/关闭。
 * ⚠️ 只在详情页挂载；面板自己的轮询 setState 只在打开后运行，收起即停。
 */
export default function DevTracePanel() {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    if (!open) return
    setText(traceCopyText())
    const timer = setInterval(() => {
      try { setText(traceCopyText()) } catch { /* 忽略 */ }
    }, 700)
    return () => clearInterval(timer)
  }, [open])

  const handleCopy = () => {
    try {
      Taro.setClipboardData({ data: traceCopyText() })
    } catch { /* 忽略 */ }
  }
  /** 🔬 D-377 临时入口：进「专注编辑」最小实验页（验完随实验页一起删） */
  const goFocusExperiment = () => {
    try {
      setOpen(false)
      Taro.navigateTo({ url: '/pages/focus-edit/index' })
    } catch { /* 忽略 */ }
  }

  const handleClear = () => {
    traceReset()
    setText(traceCopyText())
  }
  /**
   * D-375（思傅 2026-12-31 要求）：诊断面板「导出txt」——把当前全文写成 USER_DATA_PATH 下的
   * `gk-trace-<月>-<日>-<时><分><秒>.txt`，再调原生 `wx.shareFileMessage` 直接转发到微信聊天/文件传输助手
   * （贴进对话会被截断、有道笔记也有 1 万字上限，日志 800 条 + 1 万字符说明会丢后半段）。
   * 走原生 `wx.*`（Taro 4.x 对 getFileSystemManager 无运行时实现，见 services/api.ts 同口径注释）；
   * 环境不支持转发时只提示已保存路径，转发失败则回落把全文复制到剪贴板，保证日志拿得出来。
   */
  const handleExport = () => {
    if (exporting) return
    let body = ''
    try { body = traceCopyText() } catch { body = text }
    const pad = (n: number) => String(n).padStart(2, '0')
    const d = new Date()
    const fileName = `gk-trace-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.txt`
    const g = globalThis as unknown as {
      wx?: {
        env?: { USER_DATA_PATH?: string }
        getFileSystemManager?: () => {
          writeFile?: (o: {
            filePath: string
            data: string
            encoding?: string
            success?: () => void
            fail?: (e: unknown) => void
          }) => void
        }
        shareFileMessage?: (o: {
          filePath: string
          fileName?: string
          success?: () => void
          fail?: (e: unknown) => void
        }) => void
      }
    }
    const wxApi = g.wx
    const fs = wxApi?.getFileSystemManager?.()
    const dir = wxApi?.env?.USER_DATA_PATH
    if (!wxApi || !fs?.writeFile || !dir) {
      try { Taro.setClipboardData({ data: body }) } catch { /* 忽略 */ }
      try { Taro.showToast({ title: '当前环境不支持导出，已复制全文', icon: 'none' }) } catch { /* 忽略 */ }
      return
    }
    const filePath = `${dir}/${fileName}`
    setExporting(true)
    try {
      fs.writeFile({
        filePath,
        data: body,
        encoding: 'utf8',
        success: () => {
          setExporting(false)
          if (typeof wxApi.shareFileMessage === 'function') {
            try {
              wxApi.shareFileMessage({
                filePath,
                fileName,
                success: () => { try { Taro.showToast({ title: '已导出 ' + fileName, icon: 'none' }) } catch { /* 忽略 */ } },
                fail: () => {
                  /** 部分环境不支持转发（如开发者工具）：至少告诉用户文件已落在哪，并回落剪贴板 */
                  try { Taro.setClipboardData({ data: body }) } catch { /* 忽略 */ }
                  try { Taro.showToast({ title: '已保存 ' + fileName + '，已复制全文', icon: 'none' }) } catch { /* 忽略 */ }
                },
              })
            } catch {
              try { Taro.setClipboardData({ data: body }) } catch { /* 忽略 */ }
              try { Taro.showToast({ title: '已保存 ' + fileName + '，已复制全文', icon: 'none' }) } catch { /* 忽略 */ }
            }
          } else {
            try { Taro.setClipboardData({ data: body }) } catch { /* 忽略 */ }
            try { Taro.showToast({ title: '已保存 ' + fileName + '，已复制全文', icon: 'none' }) } catch { /* 忽略 */ }
          }
        },
        fail: () => {
          setExporting(false)
          try { Taro.setClipboardData({ data: body }) } catch { /* 忽略 */ }
          try { Taro.showToast({ title: '写出文件失败，已复制全文', icon: 'none' }) } catch { /* 忽略 */ }
        },
      })
    } catch {
      setExporting(false)
      try { Taro.setClipboardData({ data: body }) } catch { /* 忽略 */ }
      try { Taro.showToast({ title: '导出异常，已复制全文', icon: 'none' }) } catch { /* 忽略 */ }
    }
  }

  if (!open) {
    return (
      <View
        style={{
          position: 'fixed', right: 0, top: '42%', zIndex: 9998,
          paddingLeft: 6, paddingRight: 6, paddingTop: 8, paddingBottom: 8,
          backgroundColor: 'rgba(11,122,85,0.72)', borderTopLeftRadius: 12, borderBottomLeftRadius: 12,
        }}
        onClick={() => setOpen(true)}
      >
        <Text style={{ fontSize: 12, color: '#ffffff', lineHeight: '16px' }}>诊</Text>
      </View>
    )
  }

  return (
    <View
      style={{
        position: 'fixed', left: 0, top: 0, right: 0, bottom: 0, zIndex: 9999,
        backgroundColor: 'rgba(0,0,0,0.55)', display: 'flex', flexDirection: 'column',
        paddingTop: 16, paddingLeft: 12, paddingRight: 12, paddingBottom: 16, boxSizing: 'border-box',
      }}
    >
      <View style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ fontSize: 14, color: '#ffffff' }}>输入诊断日志（导出 txt 发给开发）</Text>
        <View style={{ display: 'flex', flexDirection: 'row' }}>
          <View style={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6, backgroundColor: '#0B7A55', borderRadius: 8 }} onClick={handleCopy}>
            <Text style={{ fontSize: 12, color: '#ffffff' }}>复制</Text>
          </View>
          <View style={{ marginLeft: 8, paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6, backgroundColor: exporting ? '#2f6f5a' : '#0B7A55', borderRadius: 8 }} onClick={handleExport}>
            <Text style={{ fontSize: 12, color: '#ffffff' }}>{exporting ? '导出中' : '导出txt'}</Text>
          </View>
          <View style={{ marginLeft: 8, paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6, backgroundColor: '#555555', borderRadius: 8 }} onClick={handleClear}>
            <Text style={{ fontSize: 12, color: '#ffffff' }}>清空</Text>
          </View>
          <View style={{ marginLeft: 8, paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6, backgroundColor: '#555555', borderRadius: 8 }} onClick={() => setOpen(false)}>
            <Text style={{ fontSize: 12, color: '#ffffff' }}>关闭</Text>
          </View>
        </View>
      </View>
      {/* 🔬 D-377 临时入口行（验完删） */}
      <View style={{ display: 'flex', flexDirection: 'row', marginTop: 8 }}>
        <View style={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6, backgroundColor: '#0B7A55', borderRadius: 8 }} onClick={goFocusExperiment}>
          <Text style={{ fontSize: 12, color: '#ffffff' }}>专注编辑实验（临时）</Text>
        </View>
      </View>
      <ScrollView
        scrollY
        style={{ flex: 1, marginTop: 10, backgroundColor: 'rgba(255,255,255,0.96)', borderRadius: 10, padding: 10, boxSizing: 'border-box' }}
      >
        <Text selectable style={{ fontSize: 12, color: '#111111', lineHeight: '16px', wordBreak: 'break-all' }}>{text}</Text>
      </ScrollView>
    </View>
  )
}
