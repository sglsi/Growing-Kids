import * as React from 'react'
import Taro from '@tarojs/taro'
import { Textarea as TaroTextarea, View, Text } from '@tarojs/components'

import { Textarea } from '@/components/ui/textarea'
import { BRAND_TEXT } from '@/lib/theme'

/**
 * 「iOS 点文本框任意位置、光标都跑到顶部」的**对照实验**（2026-12-04）。
 *
 * ## 为什么要有这个文件
 * 这个问题已经改过两轮（P-084 / P-086），第二轮把「聚焦期写原生节点」清干净了，
 * 思傅复测**故障依旧**。继续在封装层猜没有意义 —— 必须先把「是我方封装，还是
 * 微信原生 textarea 本身」这件事一次测死。
 *
 * 微信开放社区**置顶帖**（微信 iOS 8.0.54 / 基础库 3.7.1 起）：
 * 「在 iOS18 上，textarea 和 editor 组件获取焦点时，光标的位置始终在文本开头」
 * —— 帖子里的复现是**裸 textarea**，且作者明确说 `cursor` 属性解决不了。
 *
 * ## 三个框，一次测完（分别在 iOS 上点中间某一行）
 * | 框 | 内容 | 若它异常 ⇒ 结论 |
 * |---|---|---|
 * | P1 | 裸 `textarea`，固定高（原生默认 ~150px），只有 `value`/`onInput` | 微信原生 bug，与我方代码无关 |
 * | P2 | 裸 `textarea` + `autoHeight` | `autoHeight` 触发，**有解** |
 * | P3 | 项目封装 `ui/Textarea`（`autoHeight` + `minHeight`，与记忆页同款） | 我方封装仍有残留写入 |
 * | P4 | 触摸捕获 + 受控聚焦 + `selection-start/end` | 见下（决定还能救到什么程度） |
 *
 * ### 2026-12-04 实测结果（iPhone 12 / iOS 18.1.1 / 微信 8.0.56）
 * **P1 / P2 / P3 三组光标都落在开头第一个标点「【」的后面**（不是「【」前面）⇒
 * 与封装、`autoHeight`、页面容器**全都无关**，是微信原生 `textarea` 的选区行为
 * （官方社区置顶帖已确认；这里补上了「裸组件同样中招」的直接实证）。
 *
 * 于是 P4 用来回答最后两个问题：
 * 1. 点原生 textarea 时，外层 `View` 的 `onTouchStart` 能不能收到触摸坐标？
 *    - 能 ⇒ 「按点击坐标估算文本位置再硬写选区」理论上可行（仍需按行高估算，误差 1~2 字）；
 *    - 不能 ⇒ 「光标落在点击处」彻底没有实现路径，只剩等微信修复。
 * 2. `selection-start/end` 配受控 `focus` 能不能把光标钉到指定位置？
 *    - 能 ⇒ 插入数学符号后的「光标跑到结尾」有救；
 *    - 不能 ⇒ 连这一条也只能等。
 *
 * ### 判读规则（前三个框）
 * - P1 异常 ⇒ 停手，等微信修复或换组件（`cursor`/`selection-*` 都救不了）；
 * - P1 正常、P2 异常 ⇒ 把「点哪去哪」的补救做在 `autoHeight` 上；
 * - P1/P2 正常、P3 异常 ⇒ 还剩我方封装里的某个属性（下一轮就二分它）；
 * - 三个都正常、但记忆页真实框异常 ⇒ 问题在**页面容器**（100vh `ScrollView` 里的
 *   原生 textarea），不在组件。
 *
 * ## 使用纪律
 * - **只在开发版 / 体验版渲染**（`envVersion !== 'release'`），正式版一个像素都不出现；
 * - 测完就删或保持隐藏，⛔ 不要让它成为长期页面内容。
 */
const IS_PROBE_ENV = (() => {
  try {
    const info = Taro.getAccountInfoSync?.()
    const v = (info?.miniProgram as { envVersion?: string } | undefined)?.envVersion
    // 拿不到环境信息时按「不显示」处理：宁可在开发版看不到，也不要在正式版误露
    return typeof v === 'string' && v !== 'release'
  } catch {
    return false
  }
})()

/**
 * 预置文本：必须**明显超过一屏**，否则「点中间某行」无从谈起。
 * 带若干个空行，方便分辨「光标落在你点的那一行」还是「落回第 0 行」。
 */
const PROBE_TEXT = [
  '【对照实验】请把这段文字当成你要编辑的题干。',
  '',
  '一、请在第二个框里点「光标落在这里」这几个字的正中间，看光标是不是落在这一行。',
  '',
  '二、然后点最后一段的「结尾标记」，看光标是不是落在最后一行而不是开头。',
  '',
  '三、再点回第一段的「对照实验」，看光标能不能跟着手指走。',
  '',
  '四、每次点完请记住两件事：① 光标在第几行；② 屏幕有没有跳到别处。',
  '',
  '五、如果三个框的表现完全一样（都跳到开头），说明这是微信原生 textarea 的',
  '选区问题，不是我们代码写错了 —— 请把这一条告诉我，我据此换方案。',
  '',
  '结尾标记。',
].join('\n')

const LABEL: React.CSSProperties = {
  display: 'block',
  fontSize: 13,
  fontWeight: 600,
  color: BRAND_TEXT,
  marginTop: 12,
  marginBottom: 4,
}
const HINT: React.CSSProperties = {
  display: 'block',
  fontSize: 11,
  color: '#8A8178',
  marginBottom: 4,
}

export function PlainTextareaProbe() {
  const [p1, setP1] = React.useState(PROBE_TEXT)
  const [p2, setP2] = React.useState(PROBE_TEXT)
  const [p3, setP3] = React.useState(PROBE_TEXT)
  const [p4, setP4] = React.useState(PROBE_TEXT)
  /** P4-b：程序化聚焦时请求的选区（`null` = 不下发该属性） */
  const [p4Sel, setP4Sel] = React.useState<number | null>(null)
  const [p4Focus, setP4Focus] = React.useState(false)
  /** P4-a：包裹层在点原生 textarea 时能不能收到触摸（决定「按坐标估算光标」是否可行） */
  const [touchInfo, setTouchInfo] = React.useState('（还没点过 P4）')
  if (!IS_PROBE_ENV) return null

  /**
   * 程序化聚焦到「三、」那一行的行首。
   *
   * 这一步回答的是**另一个问题**：iOS 上选区能不能被程序化改写。
   * - 能 ⇒ 插入数学符号后的「光标跑到结尾」有救（value 更新后把 selection 钉回插入点）；
   * - 不能 ⇒ 连插符号这条也只剩等微信修。
   *
   * ⚠️ 官方文档写的是「`selection-start` / `selection-end`：**自动聚集时有效**」，
   * 手动点击那条路不一定认。所以这里用受控 `focus` 走「自动聚焦」，与插符号后的
   * `refocus()` 完全同一条路径。
   */
  const focusAtThirdParagraph = () => {
    const idx = PROBE_TEXT.indexOf('三、')
    setP4Focus(false)
    setP4Sel(idx >= 0 ? idx : 0)
    setTimeout(() => setP4Focus(true), 60)
  }

  return (
    <View className="px-4 pt-4" style={{ borderTop: '1px dashed #D9D2C8', marginTop: 16 }}>
      <Text style={{ display: 'block', fontSize: 12, color: '#8A8178' }}>
        以下为 iOS 光标对照实验（仅开发版 / 体验版可见，正式版不渲染）
      </Text>

      <Text style={LABEL}>P1 裸 textarea（固定高，无任何封装）</Text>
      <Text style={HINT}>点中间某行 —— 光标落在那儿 ⇒ 正常</Text>
      {/* eslint-disable-next-line react/forbid-elements */}
      <TaroTextarea
        value={p1}
        maxlength={-1}
        onInput={(e) => setP1(e.detail.value)}
        style={{ width: '100%', background: '#F3EFE9' }}
      />

      <Text style={LABEL}>P2 裸 textarea + autoHeight</Text>
      <Text style={HINT}>只多了 autoHeight，其余与 P1 完全相同</Text>
      {/* eslint-disable-next-line react/forbid-elements */}
      <TaroTextarea
        autoHeight
        value={p2}
        maxlength={-1}
        onInput={(e) => setP2(e.detail.value)}
        style={{ width: '100%', background: '#F3EFE9' }}
      />

      <Text style={LABEL}>P3 项目封装 ui/Textarea（与记忆页同款）</Text>
      <Text style={HINT}>autoHeight + minHeight，带包裹层与事件封装</Text>
      <Textarea
        autoHeight
        value={p3}
        maxlength={-1}
        onInput={(e) => setP3(e.detail.value)}
        style={{ minHeight: 160 }}
      />

      <Text style={LABEL}>P4 选区能否被程序化改写 + 触摸能否穿透到 WebView</Text>
      <Text style={HINT}>
        a) 先随便点一下 P4 的文本框，看下面「最近触摸」有没有出现坐标；
        b) 再点按钮「聚焦到第三段行首」，看光标是落在「三、」那一行，还是又跑到开头。
      </Text>
      <Text style={{ display: 'block', fontSize: 11, color: touchInfo.startsWith('（') ? '#8A8178' : BRAND_TEXT, marginBottom: 4 }}>
        最近触摸：{touchInfo}
      </Text>
      <View
        onTouchStart={(e) => {
          const t = (e as unknown as { touches?: Array<{ clientX?: number; clientY?: number }> }).touches?.[0]
          setTouchInfo(
            t
              ? `x=${Math.round(t.clientX || 0)} y=${Math.round(t.clientY || 0)}`
              : '事件到了但没有 touches',
          )
        }}
      >
        {/* eslint-disable-next-line react/forbid-elements */}
        <TaroTextarea
          autoHeight
          value={p4}
          maxlength={-1}
          focus={p4Focus}
          {...(p4Sel != null ? { selectionStart: p4Sel, selectionEnd: p4Sel } : undefined)}
          onInput={(e) => setP4(e.detail.value)}
          onBlur={() => setP4Focus(false)}
          style={{ width: '100%', background: '#F3EFE9' }}
        />
      </View>
      <View className="rounded-lg" style={{ background: '#0B7A55', padding: 8, marginTop: 6 }} onClick={focusAtThirdParagraph}>
        <Text style={{ display: 'block', fontSize: 13, color: '#FFFFFF', textAlign: 'center' }}>
          聚焦到第三段行首
        </Text>
      </View>
    </View>
  )
}
