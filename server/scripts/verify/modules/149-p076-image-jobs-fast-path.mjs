// 模块 149：P-076 / D-199 图像处理真正绕开微信 60s —— x2 与 auto 改走 jobs 轮询
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// P-075 / D-198 的 55s 止血只是**延缓**：微信 `wx.request` 超时默认与最大都是 60s，
// 而后端自己的预算就允许单次超过它（侧车唤醒 45s + OCR 校验 45s + 排队 20s；
// auto 的朝向子进程 OCR_TOOL_TIMEOUT_MS 更是 120s）⇒ 再大的前端 timeout 也无效。
// 唯一可行的结构是「提交 ticket + 短请求轮询」。
//
// 本模块锁住 P-076 的五条拍板：
//   Q1 x2（sr_scale=2）与 auto 一起接；S3 四档（sr_scale=1）/ 去手写不接
//   Q2 灰度 `gk_flag_image_jobs` 默认 on，关闭回同步路径
//   Q3 沿用 jobs 现有闸门（全局 3 / 单用户 2），不单开池
//   Q4 本轮只到「代码 + 门禁」，不换 dist / 不重启 / 不发货
//   Q5 保留同步端点 `/api/image/process` 作兜底
//
// ── 诚实边界（必须读） ────────────────────────────────────────────────────
// 这里是**本地可复现半边**：真函数（tsc 单编后真跑）+ 源码锁 + 迁移文件事实。
// 真机墙钟、轮询开销、冷启是否触发 240s TTL、换 dist 后的端到端，
// **本模块一概不测，也不连生产**。后端未部署时 M17 的运行时用例跑不通。
// ⛔ 不得据 M149 通过宣称「60s 已解决」「已保真」「端到端已验收」。

import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { Module } from '../lib/harness.mjs'

const m = new Module('M149', 'P-076 图像处理绕开 60s：通道判据 / 灰度开关 / jobs 契约 / 同步兜底')

const ROOT = path.resolve(process.cwd(), '..')
const LIB_OUT = path.join(process.cwd(), '.tmp', 'verify-149', 'lib')

const POLICY = 'src/lib/image-jobs-policy.ts'
const FLAG_GLUE = 'src/lib/image-jobs-flag.ts'
const API = 'src/services/api.ts'
const EDITOR = 'src/components/image-editor.tsx'
const FE_JOBS = 'src/services/jobs.ts'
const REQ_POLICY = 'src/lib/image-request-policy.ts'
const BE_TYPES = 'server/src/jobs/jobs.types.ts'
const BE_CONTROLLER = 'server/src/jobs/jobs.controller.ts'
const BE_SERVICE = 'server/src/jobs/jobs.service.ts'
const IMG_CONTROLLER = 'server/src/image/image.controller.ts'
const IMG_SERVICE = 'server/src/image/image.service.ts'
const MIGRATION = 'migrations/0020_async_jobs.sql'
const PROPOSAL = 'docs/design/method/proposals/P-076-图片处理绕开微信60s-Jobs异步化x2与auto.md'
const DECISION = 'docs/design/method/decision-log.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
let P = null

// ── A 组：单编真跑纯判据 ────────────────────────────────────────────────────

m.test('A0 单编源码：image-jobs-policy.ts 零依赖纯函数可真跑', async (c) => {
  const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
  const common = ['--module', 'commonjs', '--target', 'es2019', '--skipLibCheck',
    '--lib', 'es2019,dom', '--esModuleInterop', '--moduleResolution', 'node']
  execFileSync(process.execPath,
    [tsc, path.join(ROOT, POLICY), '--outDir', LIB_OUT, ...common], { stdio: 'pipe' })
  P = await import('file://' + path.join(LIB_OUT, 'image-jobs-policy.js'))
  for (const fn of ['resolveImageJobsFlag', 'shouldUseImageJob', 'toImageJobError']) {
    c.eq(typeof P[fn], 'function', `${fn} 须可真跑（不是只数正则）`)
  }
  c.eq(P.IMAGE_JOBS_FLAG_KEY, 'gk_flag_image_jobs', '灰度 key 不得改名（回滚手册按此 key）')
  c.eq(P.IMAGE_JOBS_DEFAULT, true, 'Q2：灰度默认必须 on')
})

m.test('A1 resolveImageJobsFlag：布尔直取，脏值回落默认（fail-closed 到 on）', (c) => {
  c.eq(P.resolveImageJobsFlag(true), true)
  c.eq(P.resolveImageJobsFlag(false), false, '关掉必须真的关掉')
  for (const dirty of [undefined, null, 0, 1, 'false', 'true', '', {}, []]) {
    c.eq(P.resolveImageJobsFlag(dirty), true, `脏值 ${JSON.stringify(dirty)} 须回落默认 on`)
  }
  c.eq(P.resolveImageJobsFlag(undefined, false), false, '显式 fallback 生效')
})

m.test('A2 shouldUseImageJob：动作 × 倍率 × 开关 穷举（漏接就继续撞 60s，多接就白慢）', (c) => {
  const actions = ['auto', 'enhance', 'erase', 'erase_v2', '', 'crop']
  const scales = [undefined, 1, 2, 3]
  const flags = [undefined, true, false]
  let yes = 0
  for (const action of actions) {
    for (const sr_scale of scales) {
      for (const enabled of flags) {
        const want = enabled === false
          ? false
          : action === 'auto'
            ? true
            : action === 'enhance' && sr_scale === 2
        c.eq(P.shouldUseImageJob({ action, sr_scale, enabled }), want,
          `${action}/${String(sr_scale)}/enabled=${String(enabled)} 须为 ${String(want)}`)
        if (want) yes++
      }
    }
  }
  c.ok(yes > 0, '穷举里居然没有一个走 jobs —— 判据写反了')
  // 逐条钉住四条业务口径，防止将来「顺手放宽」
  c.eq(P.shouldUseImageJob({ action: 'enhance', sr_scale: 2 }), true, 'x2 高清扩展必须走 jobs')
  c.eq(P.shouldUseImageJob({ action: 'enhance', sr_scale: 1 }), false, 'S3 四档不走（已秒级，别白慢 1~2s）')
  c.eq(P.shouldUseImageJob({ action: 'enhance' }), false, 'enhance 缺 sr_scale 不得当 x2（fail-closed）')
  c.eq(P.shouldUseImageJob({ action: 'auto' }), true, 'auto 必须走 jobs（朝向子进程预算 120s）')
  c.eq(P.shouldUseImageJob({ action: 'auto', enabled: false }), false, '开关关闭时 auto 回同步')
  c.eq(P.shouldUseImageJob({ action: 'erase_v2', sr_scale: 2 }), false, '去手写不接管')
})

m.test('A3 toImageJobError：超时类文案归一成 D-131 人话，非超时不吞', async (c) => {
  const REQ = await import('file://' + path.join(LIB_OUT, 'image-request-policy.js'))
  const T = REQ.IMAGE_TIMEOUT_MESSAGE
  c.ok(typeof T === 'string' && T.length > 0, '同源常量必须可读（P-075 的 IMAGE_TIMEOUT_MESSAGE）')
  for (const msg of [
    '任务超时（超过 240 秒未完成），请重试',
    '处理时间过长，已停止等待，请稍后重试',
    '任务超时',
  ]) {
    const out = P.toImageJobError(new Error(msg))
    c.eq(out instanceof Error, true, `${msg} 须返回 Error`)
    c.eq(out.message, T, `「${msg}」必须归一为同源人话（不得把 240 秒抛给用户）`)
  }
  const raw = new Error('图片处理服务暂时不可用')
  c.eq(P.toImageJobError(raw), raw, '非超时错误必须原样返回，交给既有诊断弹窗')
  const fromString = P.toImageJobError('something broke')
  c.eq(fromString instanceof Error, true, '字符串入参也要包成 Error')
  c.eq(fromString.message, 'something broke')
})

// ── B 组：前端源码锁 ────────────────────────────────────────────────────────

m.test('B1 请求体同源：同步与异步共用 buildProcessImageBody（禁止两套拼装）', (c) => {
  const s = read(API)
  c.ok(/export function buildProcessImageBody\(/.test(s), 'api.ts 必须导出 buildProcessImageBody')
  const sync = (s.match(/data: buildProcessImageBody\(action, image_url, opts\)/) || []).length
  c.eq(sync, 1, '同步 processImage 必须用共用构造器（手拼 extra 会与异步漂移）')
  const asyncCall = (s.match(/runJob<ImageProcessResult>\('image-enhance', buildProcessImageBody\(action, image_url, opts\)/) || []).length
  c.eq(asyncCall, 1, 'processImageViaJob 必须用同一个构造器 + image-enhance 类型')
  c.ok(/if \(!data\?\.url\) throw new Error\('处理服务未返回图片'\)/.test(s),
    '异步结果也要校验 url，否则下游拿到空图')
})

m.test('B2 单一漏斗：通道选择只在 handleAi 一处，探针用 aiSeqRef', (c) => {
  const s = read(EDITOR)
  const sel = (s.match(/shouldUseImageJob\(\{/g) || []).length
  c.eq(sel, 1, '通道判据只能有一处（多处并存必然漂移）')
  c.ok(/viaJob = shouldUseImageJob\(\{ action, sr_scale: opts\?\.sr_scale, enabled: readImageJobs\(\) \}\)/.test(s),
    '判定必须同时带 action / sr_scale / 灰度开关')
  c.ok(/let viaJob = false/.test(s), 'viaJob 必须在 try 之前声明（catch 要用）')
  c.ok(/shouldAbort: \(\) => myRun !== aiSeqRef\.current/.test(s),
    '放弃探针必须用 D-183 代次，否则重置后幽灵轮询白烧配额')
  c.ok(/if \(viaJob && isJobAborted\(rawErr\)\)/.test(s),
    '主动放弃不得走失败分支（回填会把刚重置的图换回旧图）')
  c.ok(/const e = viaJob \? toImageJobError\(rawErr\) : rawErr/.test(s),
    '任务错误必须归一后再进既有 D-131 分支')
  c.ok(/await processImageViaJob\(action, sourceUrl, reqOpts, \{/.test(s), 'jobs 分支必须传 reqOpts')
  c.ok(/await processImage\(action, sourceUrl, reqOpts\)/.test(s), '同步兜底必须仍在（Q5）')
})

m.test('B3 灰度开关：默认 on + 关闭即回同步（免发版回滚）', (c) => {
  const glue = read(FLAG_GLUE)
  c.ok(/Taro\.getStorageSync\(IMAGE_JOBS_FLAG_KEY\)/.test(glue), '胶水层必须读同一个 key')
  c.ok(/catch \(e\)[\s\S]{0,200}return IMAGE_JOBS_DEFAULT/.test(glue),
    'storage 异常必须回落默认值，不得抛出去阻断编辑器')
  c.ok(/setImageJobs\(enabled: boolean\)/.test(glue), '必须留调试写入口（回滚手册要用）')
  const s = read(EDITOR)
  c.ok(/import \{ readImageJobs \} from '@\/lib\/image-jobs-flag'/.test(s), '编辑器必须走胶水层读开关')
  c.ok(/import \{ isJobAborted \} from '@\/services\/jobs'/.test(s), '放弃判定必须用框架自带 isJobAborted')
})

m.test('B4 前端任务类型与轮询上限（比后端 TTL 宽，但别宽太多）', (c) => {
  const s = read(FE_JOBS)
  c.ok(/export type JobType = '[^']*'[^\n]*\| 'image-enhance'|'image-enhance'/.test(s),
    '前端 JobType 必须含 image-enhance')
  c.ok(/'image-enhance': 250_000/.test(s), '前端轮询上限 250s（后端 240s + 10s，让后端先判超时）')
  c.ok(/'ocr-page': 190_000/.test(s), '既有类型上限不得被动过')
})

// ── C 组：后端契约与执行分支 ────────────────────────────────────────────────

m.test('C1 类型 / TTL / 阶段文案三张表齐全（漏一张就是 undefined 崩）', (c) => {
  const s = read(BE_TYPES)
  c.ok(/\| 'image-enhance'/.test(s), 'JobType 必须含 image-enhance')
  c.ok(/'image-enhance': 240_000/.test(s), 'TTL 必须 240s（覆盖 120s 朝向 + 45s 校验 + 排队）')
  c.ok(/'image-enhance': \{ queue: '排队中', run: '正在处理图片/.test(s), 'JOB_STAGE 必须有 queue/run 两条文案')
  c.ok(/export interface ImageEnhanceJobParams/.test(s), '必须有参数类型（服务端要挑字段）')
  c.ok(/action: 'auto' \| 'enhance'/.test(s), '任务只放行 auto / enhance')
})

m.test('C2 白名单与 dispatch 同步（不同步就是「提交了没人执行」）', (c) => {
  const ctl = read(BE_CONTROLLER)
  const svc = read(BE_SERVICE)
  c.ok(/TABLE_OF_TYPE = new Set<JobType>\(\['ocr-page', 'doc-recognize', 'answer-search', 'search-solve', 'image-enhance', 'library-process'\]\)/.test(ctl),
    '白名单必须含 image-enhance 与 D-261 的 library-process（其余不得扩）')
  c.ok(/JOB_TYPES: ReadonlyArray<JobType> = \['ocr-page', 'doc-recognize', 'answer-search', 'search-solve', 'image-enhance', 'library-process'\]/.test(svc),
    'submit 里的 JOB_TYPES 必须同步（漏了会被自身拦 400）')
  c.ok(/if \(type === 'image-enhance'\) \{[\s\S]{0,160}?executeImageEnhance\(userId, params, forwardHeaders\)/.test(svc),
    'execute() 必须有 image 分支并委派')
  c.ok(/private async executeImageEnhance\(/.test(svc), '执行器方法必须存在')
  // 必须是「image 分支在 search-solve 兜底之前」，否则会被当成 search-solve 处理
  const iImg = svc.indexOf("if (type === 'image-enhance') {")
  const iSolve = svc.indexOf('// search-solve', iImg > 0 ? iImg : 0)
  c.ok(iImg > 0 && iSolve > iImg, 'image 分支必须在 search-solve 默认分支之前')
})

m.test('C3 执行器与同步端点同口径（否则开关一开行为就变）', (c) => {
  const s = read(BE_SERVICE)
  c.ok(/await this\.imageService\.straighten\(userId, dto, forwardHeaders\)/.test(s), 'auto 必须调 straighten（与控制器一致）')
  c.ok(/await this\.imageService\.enhance\(userId, dto, forwardHeaders\)/.test(s), 'enhance 必须调 enhance（与控制器一致）')
  c.ok(/if \(e instanceof HttpException && this\.isRateLimitError\(e\)\) throw e/.test(s),
    '限流类错误绝不兜底（兜底＝绕过闸门去调更贵的图生图）')
  c.ok(/return this\.imageService\.process\(userId, dto, forwardHeaders\)/.test(s),
    'hybrid 模式失败必须回落图生图（与同步端点一致）')
  c.ok(/const MODE = \(process\.env\.IMG_PIPELINE_MODE \|\| 'hybrid'\)\.toLowerCase\(\)/.test(s),
    '必须读同一个 IMG_PIPELINE_MODE')
  // 控制器那侧的分支仍在（交叉确认没有为了异步而改同步）
  const ctl = read(IMG_CONTROLLER)
  c.ok(/dto\.action === 'auto'[\s\S]{0,200}?this\.imageService\.straighten\(userId, dto, headers\)/.test(ctl),
    '同步端点 auto 分支不得被改动')
  c.ok(/dto\.action === 'enhance'[\s\S]{0,300}?this\.imageService\.enhance\(userId, dto, headers\)/.test(ctl),
    '同步端点 enhance 分支不得被改动')
})

m.test('C4 守门原样透传 + multi_modes 拒绝（这两条错一条就要么坏质量要么多花钱）', (c) => {
  const s = read(BE_SERVICE)
  // 负向断言必须先剥注释行：源码里就有「⛔ 不要写成 …=== true」这句反例说明，
  // 直接对全文匹配会把注释当成代码（M148 首跑踩过同一个坑）。
  const code = s.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
  c.ok(/if \(typeof p\.verify_ocr === 'boolean'\) dto\.verify_ocr = p\.verify_ocr/.test(code),
    'verify_ocr 必须原样透传（未传 ≠ false，写成 === true 会把守门默认值吞掉）')
  c.ok(!/dto\.verify_ocr = p\.verify_ocr === true/.test(code), '⛔ 不得把未传当成 false')
  c.ok(/multi_modes === true[\s\S]{0,160}?BadRequestException\('multi_modes 已弃用，任务不接受'\)/.test(s),
    '任务分支必须拒绝弃用的 multi_modes（否则一次 ingest 5 张图）')
  // 后端 OCR 守门本体不得被本提案改动
  const img = read(IMG_SERVICE)
  c.ok(/dto\.verify_ocr !== false/.test(img), 'image.service.ts 的守门判据必须仍是 verify_ocr !== false')
})

m.test('C5 白名单只多一个（不许顺手扩到 erase / erase_v2）', (c) => {
  const s = read(BE_CONTROLLER)
  const line = (s.match(/const TABLE_OF_TYPE = new Set<JobType>\(\[[^\]]*\]\)/) || [''])[0]
  c.ok(!!line, '找不到白名单定义')
  c.eq((line.match(/'/g) || []).length / 2, 6, '白名单恰好 6 类（5 类既有 + D-261 library-process；新增类型必须显式复核，不许批量放行）')
  c.ok(!/erase/.test(line), '去手写不得进任务白名单')
})

m.test('C6 image-enhance 不过 AI 外发闸门（与同步端点同口径，不外发内容）', (c) => {
  const s = read(BE_CONTROLLER)
  const gate = (s.match(/if \(type === 'answer-search' \|\| type === 'search-solve'\) \{[\s\S]{0,320}?\n    \}/) || [''])[0]
  c.ok(!!gate, '找不到 AI 闸门块')
  c.ok(!/image-enhance/.test(gate), '⛔ 不得把 image-enhance 塞进 requireAiEnabled（同步端点本就不拦，会造成两套行为）')
  c.ok(/image-enhance/.test(s) && /不外发任何用户内容/.test(s), '必须在场注释里写明「为何不拦」，否则后人会顺手加')
})

// ── D 组：契约与迁移 ────────────────────────────────────────────────────────

m.test('D1 无迁移依赖：async_jobs.type 是 varchar(32) 且无 CHECK', (c) => {
  const s = read(MIGRATION)
  c.ok(/type\s+varchar\(32\)/.test(s), 'type 列必须是 varchar(32)（13 字符放得下）')
  const checks = s.match(/check\s*\([^)]*\)/gi) || []
  c.ok(checks.length > 0, '连 status 的 CHECK 都没有？迁移文件可能读错了')
  c.ok(checks.every((x) => !/\btype\b/.test(x)), '⛔ type 列不得有 CHECK（有的话新增类型就要跑生产 SQL）')
  c.ok(/status in \('pending', 'running', 'done', 'failed'\)/.test(s), 'status 的 CHECK 必须仍在')
})

m.test('D2 同步端点保留（Q5：旧包与灰度关闭都靠它）', (c) => {
  const s = read(IMG_CONTROLLER)
  c.ok(/@Post\('process'\)/.test(s), '/api/image/process 端点必须保留')
  c.ok(/this\.imageService\.process\(userId, dto, headers\)/.test(s), '控制器最终兜底分支必须仍在')
  const api = read(API)
  c.ok(/url: '\/api\/image\/process'/.test(api), '前端同步调用必须仍在（关开关即走它）')
})

// ── E 组：面客文案（D-131） ─────────────────────────────────────────────────

m.test('E1 阶段文案与失败文案不露内部阈值（D-131）', (c) => {
  const types = read(BE_TYPES)
  const stageLine = (types.match(/'image-enhance': \{ queue: '排队中', run: '([^']*)' \}/) || [])[1] || ''
  c.ok(!!stageLine, '找不到 image-enhance 的 run 文案')
  for (const bad of ['阈值', '一致性', 'OCR', '识别率', '240', '60s', '秒未完成']) {
    c.ok(!stageLine.includes(bad), `阶段文案不得出现「${bad}」`)
  }
  // 超时归一必须落到同源人话常量上（M149 A3 已真跑验证，这里补一条源码锁）
  const policy = read(POLICY)
  c.ok(/import \{ IMAGE_TIMEOUT_MESSAGE \} from '\.\/image-request-policy'/.test(policy),
    '超时文案必须复用 P-075 的同源常量，不得另写一份')
  const req = read(REQ_POLICY)
  c.ok(/export const IMAGE_TIMEOUT_MESSAGE = /.test(req), '同源常量必须仍导出')
  for (const bad of ['阈值', '一致性', 'OCR', '识别率', 'statusCode']) {
    c.ok(!req.split('export const IMAGE_TIMEOUT_MESSAGE = ')[1].split('\n')[0].includes(bad),
      `超时人话不得含「${bad}」`)
  }
})

// ── F 组：提案台账联动 ──────────────────────────────────────────────────────

m.test('F1 P-076 六栏齐备 + D-199 台账在位（决策可追溯）', (c) => {
  const p = read(PROPOSAL)
  for (const sec of ['### ① 判据', '### ② 归因', '### ③ 证据', '### ④ 算子', '### ⑤ falsifier', '### ⑥ 验收断言']) {
    c.ok(p.includes(sec), `提案缺栏：${sec}`)
  }
  c.ok(/Q1=②（x2 \+ auto）/.test(p), '必须记明 Q1 选了 x2 + auto')
  c.ok(/Q2=\*\*默认 on\*\*|Q2 灰度\*\*默认 on\*\*|灰度\*\*默认 on\*\*/.test(p), '必须记明灰度默认 on')
  c.ok(/异步化引入|真正绕开/.test(p), '必须写清这不是又一个「止血」')
  const d = read(DECISION)
  c.ok(/## D-199 /.test(d), 'decision-log 缺 D-199')
  c.ok(/Q3=①（沿用 jobs 全局 3 \/ 单用户 2）/.test(d), 'D-199 必须记明 Q3 选择')
  c.ok(/Q4=①（代码完成即停，等授权再发货）/.test(d), 'D-199 必须记明 Q4「不发货」边界')
})

export default m
