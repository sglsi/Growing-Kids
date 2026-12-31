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
 * 默认收起时只是一个 28px 小圆点贴在屏幕右侧，不影响操作；点开显示事件流，可复制/清空/关闭。
 * ⚠️ 只在详情页挂载；面板自己的轮询 setState 只在打开后运行，收起即停。
 */
export default function DevTracePanel() {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')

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
  const handleClear = () => {
    traceReset()
    setText(traceCopyText())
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
        <Text style={{ fontSize: 14, color: '#ffffff' }}>输入诊断日志（复制后发给开发）</Text>
        <View style={{ display: 'flex', flexDirection: 'row' }}>
          <View style={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6, backgroundColor: '#0B7A55', borderRadius: 8 }} onClick={handleCopy}>
            <Text style={{ fontSize: 12, color: '#ffffff' }}>复制</Text>
          </View>
          <View style={{ marginLeft: 8, paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6, backgroundColor: '#555555', borderRadius: 8 }} onClick={handleClear}>
            <Text style={{ fontSize: 12, color: '#ffffff' }}>清空</Text>
          </View>
          <View style={{ marginLeft: 8, paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6, backgroundColor: '#555555', borderRadius: 8 }} onClick={() => setOpen(false)}>
            <Text style={{ fontSize: 12, color: '#ffffff' }}>关闭</Text>
          </View>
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
