// 模块 250：D-343 iOS 光标微调边沿保护窗 —— 修「点一次只收键盘，再点一次才动」
//
// 真机证据（2026.12.27.1 与 2026.12.27.3 两轮表现完全一致）：
//   · 第 1 次点 ←：键盘收起、光标不出现；
//   · 第 2 次点 ←：键盘回来、光标移动一格。
// 第 2 次点击能成功 ⇒ `focus:true + cursor` 同批下发在 iOS 上本身有效，不需要再改 cursor 通道。
// 第 1 次失败的根因：点按钮触发的原生 blur（以及我们下发的 focus:false 引起的 blur）
//   异步回到 JS 层 → 页面 onBlur → caret.blur() → clearBlurEdge() 把恢复定时器取消，
//   并用旧 cursor 覆盖 live.current。第 2 次点击时输入框已失焦、不再发 blur，定时器才活下来。
//
// 本模块锁死修复契约（保护窗忽略 blur 回写，非边沿期 blur 原逻辑不变）：
//   · 保护窗 = IOS_BLUR_EDGE_MS + IOS_BLUR_EDGE_GRACE_MS，必须在 clearBlurEdge() 之后设置；
//   · clearBlurEdge() 同时清零保护窗（外部显式取消仍有效）；
//   · blur() 的第一行（在 clearBlurEdge 之前）检查保护窗并直接 return；
//   · 平台判断仍只在 use-caret.ts，组件与页面无平台分支、无 selection-*。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M250', 'D-343 iOS 微调边沿保护窗（blur 不取消回焦定时器）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const bare = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

const CARET = 'src/utils/use-caret.ts'
const TA = 'src/components/ui/textarea.tsx'

m.test('D-343：保护窗常量与 ref 定义齐全', async (c) => {
  const caret = bare(CARET)
  c.ok(/IOS_BLUR_EDGE_MS\s*=\s*320/.test(caret), '边沿窗口 320ms')
  c.ok(/IOS_BLUR_EDGE_GRACE_MS\s*=\s*600/.test(caret), '须定义回焦余波保护常量 600ms')
  c.ok(/edgeProtectUntilRef\s*=\s*useRef\(0\)/.test(caret), '须有 edgeProtectUntilRef')
})

m.test('D-343：clearBlurEdge 同步清零保护窗；focusAt 在 clearBlurEdge 之后再设保护窗', async (c) => {
  const caret = bare(CARET)
  const clearBody = caret.slice(caret.indexOf('const clearBlurEdge = useCallback('), caret.indexOf('const applyShot'))
  c.ok(/edgeProtectUntilRef\.current\s*=\s*0/.test(clearBody), 'clearBlurEdge 必须清零保护窗（显式取消仍生效）')
  c.ok(clearBody.indexOf('edgeProtectUntilRef.current = 0') < clearBody.indexOf('clearTimeout'), '须先清零保护窗再清定时器')

  const branch = caret.slice(caret.indexOf('if (opts?.blurEdge && isIOS())'), caret.indexOf('// 其余路径'))
  const idxClear = branch.indexOf('clearBlurEdge()')
  const idxProtect = branch.indexOf('edgeProtectUntilRef.current = Date.now() + IOS_BLUR_EDGE_MS + IOS_BLUR_EDGE_GRACE_MS')
  const idxTimer = branch.indexOf('edgeTimerRef.current = setTimeout(')
  c.ok(idxClear >= 0 && idxProtect > idxClear && idxTimer > idxProtect,
    '顺序必须：clearBlurEdge() → 设保护窗 → 建恢复定时器（否则保护窗被 clearBlurEdge 清掉）')
})

m.test('D-343：blur() 在 clearBlurEdge 之前先判保护窗并直接 return，不覆盖 live/不撤 shot', async (c) => {
  const caret = bare(CARET)
  const blurBody = caret.slice(caret.indexOf('const blur = useCallback('), caret.indexOf('const position = useCallback('))
  const guard = 'if (Date.now() < edgeProtectUntilRef.current) return'
  c.ok(blurBody.includes(guard), 'blur 须含保护窗早退判断')
  c.ok(blurBody.indexOf(guard) < blurBody.indexOf('clearBlurEdge()'),
    '保护窗判断必须在 clearBlurEdge() 之前（否则先杀定时器再 return 等于没修）')
  // 保护窗 return 之后的正常 blur 逻辑保持不变
  const after = blurBody.slice(blurBody.indexOf(guard) + guard.length)
  c.ok(/setFocused\(false\)/.test(after) && /releaseCursor\(\)/.test(after),
    '非保护期的正常失焦仍须 setFocused(false) + releaseCursor()')
})

m.test('D-343：组件与页面仍无平台分支、无 selection-*，focus:false 仍只 1 处受控开关', async (c) => {
  const ta = bare(TA)
  c.ok(!/isIOS|getSystemInfoSync|platform\s*===/.test(ta), '组件不得出现平台判断')
  c.ok(!/selection-start|selection-end|selectionStart|selectionEnd/.test(ta), '组件不得引入 selection-*')
  c.eq((ta.match(/\{\s*focus:\s*false\s*\}/g) || []).length, 1, '组件 focus:false 仍恰好 1 处')
})

m.test('D-343：台账有 D-343 根因记录并诚实标注待真机', async (c) => {
  const log = read('docs/design/method/decision-log.md')
  c.ok(/## D-343/.test(log), 'decision-log 须有 D-343')
  const body = log.slice(log.indexOf('## D-343'))
  c.ok(/clearBlurEdge\(\)|定时器/.test(body), '须记录 blur→clearBlurEdge 取消定时器的根因')
  c.ok(/待真机|未真机|试探/.test(body), '须诚实标注待真机验证')
})

export default m
