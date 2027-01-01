#!/usr/bin/env node
/**
 * D-379 专注编辑实验页「模拟键盘 + 自动自测」驱动脚本（思傅批准：AI 直接测试）。
 *
 * 前置：
 *   1. 微信开发者工具已开启安全设置-服务端口；
 *   2. 已执行：cli.bat auto --project "D:/AI/Growing-Kids" --auto-port 9420
 *      （或脚本自动调用，见 AUTO_START）；
 *   3. dist 为最新构建（含模拟键盘块）。
 *
 * 流程：connect → reLaunch('/pages/focus-edit/index') → evaluate 调 globalThis.__feMock.runTest()
 *       → 轮询 status 直到 done → 取 results 逐项打印 → 取 trace 里 fe.layout/fe.test/fe.mock
 *       交叉核对几何 → 全 PASS 退出码 0。
 *
 * 诚实边界：模拟器没有安卓软键盘，原生 adjust-position / 原生框内滚动 / 真实点框甩顶
 * （kb.scroll top:0）无法在此复现；本脚本验证的是 v2a 页面自己的几何与 useSymbolDock
 * 状态链（开面板锚点/面板编辑/切回光标保留/几何复原），真机行为仍需 C3y-实验 回执。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'

// miniprogram-automator 是 CJS 包，ESM 动态 import 的互操作会丢命名导出（D-379 实测），
// 统一走 createRequire
const require = createRequire(import.meta.url)

const ROOT = process.cwd()
const CLI = 'D:/AI/wechat_devtools/微信web开发者工具/cli.bat'
const PROJECT = 'D:/AI/Growing-Kids'
const PORT = 9420

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  // AUTO_START：若自动化端口未开，尝试用 CLI 打开（幂等：已开会报错，忽略）
  const portOpen = await probePort(PORT)
  if (!portOpen) {
    console.log('[auto] 自动化端口未开，尝试 cli auto …')
    const r = spawnSync(CLI, ['auto', '--project', PROJECT, '--auto-port', String(PORT)], {
      encoding: 'utf8', timeout: 120000, shell: true,
    })
    const out = (r.stdout || '') + (r.stderr || '')
    if (!out.includes('9420') && r.status !== 0) {
      console.log('[auto] cli auto 输出：', out.slice(0, 800))
    }
    await sleep(4000)
  }

  const automator = require('miniprogram-automator')
  const miniProgram = await automator.connect({ wsEndpoint: `ws://127.0.0.1:${PORT}` })
  console.log('[auto] 已连接自动化端口', PORT)

  await miniProgram.reLaunch('/pages/focus-edit/index')
  await sleep(1200)
  const sys = await miniProgram.systemInfo()
  console.log('[auto] 模拟器：', sys.platform, sys.system, `window ${sys.windowWidth}x${sys.windowHeight}, pixelRatio ${sys.pixelRatio}`)

  // 有则刷新 __feMock（reLaunch 后 focus-edit 模块已挂）
  const has = await miniProgram.evaluate(() => typeof globalThis.__feMock === 'object' && globalThis.__feMock !== null)
  if (!has) throw new Error('__feMock 不存在：dist 未含 D-379 模拟键盘块，或未进入 focus-edit 页')

  // 全新页面 ⇒ live=-1（光标未知）正是 S2 需要的初始态；直接开跑
  const started = await miniProgram.evaluate(() => globalThis.__feMock.runTest())
  if (started !== 'started') throw new Error(`runTest 返回 ${started}`)

  let results = null
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    const st = await miniProgram.evaluate(() => globalThis.__feMock.status())
    if (st.done && st.steps > 0) {
      results = await miniProgram.evaluate(() => globalThis.__feMock.results())
      break
    }
  }
  if (!results) throw new Error('自测 30s 未完成')

  console.log('\n===== 自测结果 =====')
  let pass = 0
  for (const s of results) {
    console.log(`${s.ok ? 'PASS' : 'FAIL'}  ${s.name}  (${s.detail})`)
    if (s.ok) pass++
  }
  console.log(`合计 ${pass}/${results.length} PASS`)

  // 交叉核对 fe.layout / fe.test / fe.mock
  const traceText = await miniProgram.evaluate(() => globalThis.__feMock.trace())
  const lines = String(traceText).split('\n')
  const layout = lines.filter((l) => l.includes('fe.layout'))
  const tests = lines.filter((l) => l.includes('fe.test'))
  const mocks = lines.filter((l) => l.includes('fe.mock'))
  console.log(`\n===== trace 交叉核对 =====\nfe.layout ${layout.length} 条、fe.test ${tests.length} 条、fe.mock ${mocks.length} 条`)
  for (const l of layout.slice(-4)) console.log('  ', l.slice(0, 200))
  const testFails = tests.filter((l) => /"ok":false/.test(l))
  if (testFails.length) {
    console.log('trace 中 FAIL 条目：')
    for (const l of testFails) console.log('  ', l.slice(0, 200))
  }
  fs.mkdirSync(path.join(ROOT, '.tmp/auto'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, '.tmp/auto/focus-edit-trace.txt'), traceText, 'utf8')

  await miniProgram.disconnect()
  const allOk = pass === results.length && testFails.length === 0
  console.log(`\nRESULT = ${allOk ? 'ALL_PASS' : 'HAS_FAIL'}`)
  process.exit(allOk ? 0 : 1)
}

function probePort(port) {
  return new Promise((resolve) => {
    const r = spawnSync(process.execPath, ['-e', `
      const net=require('net');const s=net.connect(${port},'127.0.0.1');
      s.on('connect',()=>{s.end();console.log('open')});
      s.on('error',()=>{console.log('closed')});
      setTimeout(()=>{console.log('closed');process.exit(0)},1500);
    `], { encoding: 'utf8', timeout: 5000 })
    resolve(String(r.stdout || '').includes('open'))
  })
}

main().catch((e) => {
  console.error('[auto] 失败：', e && e.message ? e.message : e)
  process.exit(2)
})
