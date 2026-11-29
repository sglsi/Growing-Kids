// 模块 140：侧车资源回收与偶发失败重试（P-074 R6a / R6b / R6c）
//
// 起因（2026-11-29 只读排查，一行配置没动之前先量化）：
//   整机 3723MB / 可用 1156MB / swap 已用 2688–4035MB。各服务：gk-ppsv3 1906MB、
//   gk-api 363MB、pg 50MB。ppsv3 的 MemoryHigh=2200M，而 MemoryPeak=2201M——**正好顶线**，
//   17 分钟内 memory.events 的 high 计数从 155 涨到 1204，direct reclaim 39.8 万页。
//   这就是 §9.3 说的「常态贴线被节流」，也是侧车偶发 std::exception 的物理背景。
//
//   R6a —— `:9300` 上有个**跑了 29 天的手工会话残留进程**（PID 162860，属
//     user.slice/session-994.scope，不归 systemd 管），RSS 8MB / VSZ 1.9GB。
//     而它的两个客户端 `image/ocr-prior.ts`、`ocr/ocr-engine.client.ts` 在本仓库
//     **已经没有任何 import 方**（`ocr.service.ts` 与 `ppsv3.client.ts` 的注释都写明
//     「2.x :9300 降级为回滚备份，生产代码不再引用」）。⇒ 死代码 + 幽灵进程，纯卫生项。
//   R6b —— `gk-libocr`（:9302，资料库补索引）RSS 只有 5MB，但 **swap 压着 1615MB**
//     （占全机已用 swap 的 60%），且自 11/22 22:00 启动后 **7 天没停过**。根因不是配置，
//     是回收逻辑：`releaseIdleSidecar()` 第一行 `if (!this.sidecarOwned) return`，而
//     `sidecarOwned` 只在「本进程亲手 start 过」时才置 true；`ensureSidecar()` 发现侧车
//     **已经健康**时直接 `return true`、不改 owned ⇒ gk-api 每重启一次，继承来的侧车就
//     永远进不了回收分支。
//   R6c —— 7 天里 `std::exception` 只有 12 条，全部落在 18/20/21 点（晚高峰用量，与夜间
//     窗口无关）。它的特征是「同一张图时好时坏」：R4 实测紧接的两轮，前一轮 16.7s 归
//     unavailable 回退、下一轮 19.6s 正常通过。而 `inferFailThreshold=2` 会把连续两次
//     失败升级成**重启侧车**（20~40s 冷启）——先花 1.2s 重试一次，明显比重启划算。
//
// 明确不做（本模块同时锁住，防止以后被「顺手优化」加回去）：
//   · ⛔ 不提 `MemoryHigh`：ppsv3 要 2.2G + libocr 要 1.6G + api 363M > 3723MB 物理内存，
//     提限制只会把 OOM 转移给 postgres/gk-api（swap 已用 2.6G）。
//   · ⛔ 不延长保活：R1 已把冷启预热移出校验预算，7 天 110 次启停的 17s 不再造成误判；
//     常驻只会加剧内存紧张。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M140', '侧车资源回收（幽灵进程/继承实例）+ 偶发失败重试一次（P-074 R6a/R6b/R6c）')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const SERVICE = 'server/src/image/image.service.ts'
const LIBOCR = 'server/src/library/library-ocr-index.service.ts'

/** 取函数体（从签名处起，花括号配平）
 *  ⚠️ 不能直接取「参数表之后第一个 {」——`verifyOcrConsistency` 的返回类型是
 *  `Promise<{ accept: boolean; … }>`，类型里的 `{` 会被当成函数体开头（首版就踩了）。
 *  用 `> {` 定位：类型收尾的 `}> {` 正好命中。
 */
function fnBody(src, sig) {
  const at = src.indexOf(sig)
  if (at < 0) return ''
  const gt = src.indexOf('> {', at)
  let i = gt >= 0 ? src.indexOf('{', gt) : src.indexOf('{', at)
  if (i < 0) return ''
  let depth = 0
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}') {
      depth--
      if (depth === 0) return src.slice(at, j + 1)
    }
  }
  return src.slice(at)
}

// ============================================================
// A 组：R6c 偶发失败重试一次
// ============================================================

m.test('A1 失败路径重试一次，且只有一次（不是循环重试）', (c) => {
  const body = fnBody(read(SERVICE), 'private async verifyOcrConsistency(')
  c.ok(body.length > 0, '需要 verifyOcrConsistency')
  c.ok(/runOcrSerialOnce/.test(body), '须把「单次串行识别」抽成 runOcrSerialOnce，便于重试复用')
  c.ok(/catch \(err\)/.test(body), '重试须在 catch 里做')
  const calls = (body.match(/await runOcrSerialOnce\(\)/g) || []).length
  c.ok(calls === 2, `首次 + 重试各一次，实际 ${calls} 次；⛔ 不许循环重试（每次失败都烧预算和侧车内存）`)
  c.ok(
    !/for \(|while \(|do \{/.test(body.slice(body.indexOf('const runOcrSerial ='))),
    '⛔ 重试分支里不得出现循环',
  )
})

m.test('A2 超时失败不重试（预算已烧，再试只会更晚回退）', (c) => {
  const body = fnBody(read(SERVICE), 'private async verifyOcrConsistency(')
  const retryAt = body.indexOf('const runOcrSerial =')
  c.ok(retryAt > 0, '需要 runOcrSerial')
  const retry = body.slice(retryAt)
  const guardAt = retry.indexOf('/超时/.test(msg)')
  c.ok(guardAt > 0, '须先判「是否超时」再决定重试')
  c.ok(
    guardAt < retry.indexOf('await runOcrSerialOnce()', retry.indexOf('catch')),
    '超时判断必须在重试调用之前（顺序反了就等于超时也重试）',
  )
  c.ok(/\bthrow err\b/.test(retry.slice(guardAt, guardAt + 120)), '超时须原样抛出，归因 timeout')
})

m.test('A3 重试有预算守卫（剩余不足就不试，避免把 45s 烧成两次失败）', (c) => {
  const body = fnBody(read(SERVICE), 'private async verifyOcrConsistency(')
  c.ok(/IMG_OCR_RETRY_MIN_LEFT_MS/.test(body), '须有 IMG_OCR_RETRY_MIN_LEFT_MS 旋钮')
  c.ok(/15000/.test(body), '默认 15s：够两次识别（单次热态 5.3–7.9s）')
  c.ok(/left < minLeft/.test(body), '须实际比较剩余预算，而不是只看开关')
  c.ok(/IMG_OCR_RETRY_DELAY_MS/.test(body), '重试间隔须可配（默认 1.2s，给侧车喘息）')
})

m.test('A4 重试仍在同一个 45s 计时器之内，总墙钟不得翻倍', (c) => {
  const body = fnBody(read(SERVICE), 'private async verifyOcrConsistency(')
  // 只允许一个 reject 计时器：重试若自建计时器，最坏会变成 90s
  const timers = (body.match(/setTimeout\(\(\) => reject\(/g) || []).length
  c.ok(timers === 1, `超时计时器只应有 1 个，实际 ${timers} 个；⛔ 重试不得新建预算`)
  c.ok(
    /Promise\.race\(\[runOcrSerial\(\), timeout\]\)/.test(body),
    '重试须被同一个 timeout 包住（race 的是 runOcrSerial，不是单次调用）',
  )
  c.ok(/const startedAt = Date\.now\(\)/.test(body), '须记录起点用于算剩余预算')
})

m.test('A5 重试失败不改归因口径（仍按 R2 分 timeout / unavailable）', (c) => {
  const body = fnBody(read(SERVICE), 'private async verifyOcrConsistency(')
  c.ok(
    /\/超时\/\.test\(msg\) \? 'timeout' : 'unavailable'/.test(body),
    '归因映射须保持 R2 口径，不得因为「重试过」就改成 low-score 去指控图片',
  )
  c.ok(!/reasonCode = 'low-score'/.test(body.slice(body.indexOf('} catch (e)'))), '⛔ 服务侧故障不得归因图片')
})

// ============================================================
// B 组：R6b 继承来的侧车必须能回收
// ============================================================

m.test('B1 回收不以 sidecarOwned 为前置（这就是 7 天没停的根因）', (c) => {
  const body = fnBody(read(LIBOCR), 'private async releaseIdleSidecar(')
  c.ok(body.length > 0, '需要 releaseIdleSidecar')
  const firstGuard = body.slice(body.indexOf('{') + 1, body.indexOf('{') + 60).trim()
  c.ok(
    !/^if \(!this\.sidecarOwned\) return/.test(firstGuard),
    '⛔ 不得再用 `if (!this.sidecarOwned) return` 开头：进程重启后继承的侧车永远进不了回收',
  )
  c.ok(/if \(!SIDECAR_UNIT\) return/.test(body), '改为「没配单元名才不回收」')
})

m.test('B2 回收前先探活，继承实例与自启实例一视同仁', (c) => {
  const body = fnBody(read(LIBOCR), 'private async releaseIdleSidecar(')
  c.ok(/sidecarHealthy\(\)/.test(body), '须先 /healthz 探活：端口不通说明本来就停了')
  c.ok(
    body.indexOf('sidecarHealthy()') < body.indexOf("unitAction('stop')"),
    '探活必须在 stop 之前',
  )
  c.ok(/this\.sidecarOwned = false/.test(body), '停掉/本就停着时须复位 owned，避免状态漂移')
})

m.test('B3 进程刚起时给满一个 idle 宽限，不得立刻停掉继承的侧车', (c) => {
  const src = read(LIBOCR)
  c.ok(
    /private lastSidecarUseAt = Date\.now\(\)/.test(src),
    '初值须为 Date.now()；⛔ 用 0 会让 gk-api 每次重启都先停侧车再冷启（多付 ~17s）',
  )
  c.ok(/SIDECAR_IDLE_MS/.test(src), '宽限长度仍取 LIBRARY_OCR_SIDECAR_IDLE_MS')
})

m.test('B4 回收成功后留日志（便于从 journalctl 直接验证窗口外确实停了）', (c) => {
  const body = fnBody(read(LIBOCR), 'private async releaseIdleSidecar(')
  c.ok(/空闲回收/.test(body), '须打印「空闲回收」日志，否则无法从生产日志确认行为')
  c.ok(/const ok = await this\.unitAction\('stop'\)/.test(body), '须以 systemctl stop 的真实返回值决定是否记日志')
})

// ============================================================
// C 组：R6a 幽灵进程对应的客户端是死代码（防回归）
// ============================================================

m.test('C1 :9300 的两个客户端在本仓库无任何 import 方（死代码，端口可不监听）', (c) => {
  const files = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.ts')) files.push(p)
    }
  }
  walk(path.join(ROOT, 'server/src'))
  const targets = ['image/ocr-prior', 'ocr/ocr-engine.client', './ocr-prior', '../image/ocr-prior']
  const hits = []
  for (const f of files) {
    const rel = path.relative(path.join(ROOT, 'server/src'), f).replace(/\\/g, '/')
    if (rel === 'image/ocr-prior.ts' || rel === 'ocr/ocr-engine.client.ts') continue
    const src = fs.readFileSync(f, 'utf8')
    for (const line of src.split('\n')) {
      if (!/^\s*(import|export)\b/.test(line) && !/\brequire\(/.test(line)) continue
      if (targets.some((t) => line.includes(t))) hits.push(`${rel}: ${line.trim()}`)
    }
  }
  c.ok(
    hits.length === 0,
    `⛔ 若这里出现引用，:9300 就必须继续监听（当前判定为死代码）：\n${hits.join('\n')}`,
  )
})

m.test('C2 注释口径仍写明 :9300 是回滚备份（不是生产路径）', (c) => {
  const ocr = read('server/src/ocr/ocr.service.ts')
  c.ok(/2\.x（LocalOcrClient, :9300）降级为回滚备份/.test(ocr), 'ocr.service.ts 的边界注释须保留')
  const cli = read('server/src/ocr/ppsv3.client.ts')
  c.ok(/main\.py 降级为回滚备份/.test(cli), 'ppsv3.client.ts 的边界注释须保留')
})

// ============================================================
// D 组：本批明确不做的事（防止以后被顺手加回）
// ============================================================

m.test('D1 未改侧车内存限制（物理内存不够，提限制只会把 OOM 转给 pg / gk-api）', (c) => {
  const SVC = read(LIBOCR)
  c.ok(!/MemoryHigh/.test(SVC), '代码侧不该出现 MemoryHigh 调参（属于 systemd unit 的事）')
  c.ok(!/扩展保活|延长保活/.test(SVC), '⛔ 不延长保活：R1 已把冷启移出预算')
})

export default m
