// 模块 173：P0-02 / R-上线-02 —— 匿名 OCR 诊断端点收口
//
// 判据（P-105 P0-02 必做子项 1）：
//   · /api/image/ocr-diagnose 每次真跑一遍 OCR（约 20s CPU），匿名可调等于白送算力；
//     正式上线前必须收口为「需签名令牌」。
//   · 但 capabilities 是前端图像失败自检入口，必须**保留匿名**，否则诊断链断裂
//     （未登录/令牌过期时前端只能看到 401，无法归因）。
//   · 小程序端 diagnoseOcr() 本就带 authHeaders()，收口后照常可用。
//
// 这里用源码静态断言，而不是打运行中的后端：门禁套件默认打本地/指定后端，
// 源码改动未换 dist 前运行时不会变；静态断言锁的是「代码已就绪」这件事。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M173', 'P0-02 诊断端点匿名收口')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

m.test('ocr-diagnose 不在 PUBLIC_ROUTES 生效行（匿名不可调用）', (c) => {
  const uc = read('server/src/shared/user-context.ts')
  const pub = uc.slice(uc.indexOf('const PUBLIC_ROUTES'), uc.indexOf('const BOOTSTRAP_ROUTES'))
  const active = pub.split('\n').filter((l) => !l.trimStart().startsWith('//'))
  c.ok(
    !active.some((l) => /ocr-diagnose/.test(l)),
    'ocr-diagnose 仍出现在 PUBLIC_ROUTES 生效行（注释不算）——匿名可调会白占 20s OCR 算力',
  )
})

m.test('capabilities 仍在 PUBLIC_ROUTES（前端自检链不断）', (c) => {
  const uc = read('server/src/shared/user-context.ts')
  const pub = uc.slice(uc.indexOf('const PUBLIC_ROUTES'), uc.indexOf('const BOOTSTRAP_ROUTES'))
  const active = pub.split('\n').filter((l) => !l.trimStart().startsWith('//'))
  c.ok(
    active.some((l) => /capabilities/.test(l)),
    'capabilities 被误移出 PUBLIC_ROUTES——前端图像失败自检会拿到 401，无法归因',
  )
})

m.test('小程序端 diagnoseOcr 仍带令牌（收口后可用）', (c) => {
  const api = read('src/services/api.ts')
  const iFn = api.indexOf('export async function diagnoseOcr')
  c.ok(iFn > -1, '找不到 diagnoseOcr')
  const block = api.slice(iFn, iFn + 500)
  // D-313 / P-152：诊断请求走统一工厂 callApi；鉴权头由工厂单点注入（语义不变：仍必须带 authHeaders）
  c.ok(/callApi<Record<string, unknown>>\(\{\s*url: '\/api\/image\/ocr-diagnose',\s*method: 'GET',?\s*\}\)/.test(block), 'diagnoseOcr 必须走 callApi 调 GET /api/image/ocr-diagnose')
  const factory = api.slice(api.indexOf('function callApi'), api.indexOf('function callApi') + 1200)
  c.ok(/header: authHeaders\(\)/.test(factory), 'diagnoseOcr 必须带 authHeaders()（由 callApi 工厂统一注入），否则收口后小程序诊断失效')
})

m.test('M09 匿名诊断用例已改带令牌（避免门禁自相矛盾）', (c) => {
  const m09 = read('server/scripts/verify/modules/09-image.mjs')
  const iFn = m09.indexOf("'/image/ocr-diagnose'")
  c.ok(iFn > -1, 'M09 找不到 ocr-diagnose 用例')
  const line = m09.slice(iFn, m09.indexOf('\n', iFn))
  c.ok(/token:/.test(line) || /ident\(/.test(m09.slice(iFn - 200, iFn)),
    'M09 的 ocr-diagnose 用例须带令牌，否则端点收口后 401——门禁须与新鉴权契约一致')
})

export default m
