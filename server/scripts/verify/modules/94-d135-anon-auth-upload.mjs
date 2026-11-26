// 模块 94：D-135 iOS「登录失败 / 图片上传失败 / 导入文档失败」同类问题回归锁
//
// 根因（2026-11-22 排查）：项目允许「未登录可用」，但业务请求实际靠匿名令牌鉴权。
//  ① 陈旧 gk_auth_token 时，连 /api/auth/login 这个引导路由都被中间件 401 顶回，
//     微信 code 还没到 controller 就被拒 ⇒ 用户看到「微信登录失败」；
//  ② Network.request 有 401 换令牌重放，uploadFile / downloadFile 却没有，
//     首次上传（本地无令牌）或令牌过期时，题答分传/导入文档直接失败，
//     而同页面其它请求能自愈 ⇒ 表现为「只有上传不行」。
//
// 本模块锁四条不变量，防同类问题再犯：
//   C1 引导容错：bootstrap 路由忽略失效令牌；业务路由仍 fail-closed；
//   C2 三路同口径：request / uploadFile / downloadFile 都有 401 换牌重放；
//   C3 出手前备牌：上传前 ensureAuthToken，不让几 MB 文件白传一次；
//   C4 不改鉴权面：/api/upload 仍要身份，PUBLIC_ROUTES 不放宽。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M94', 'D-135 匿名身份引导与上传下载自愈')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

m.test('C1 引导路由忽略失效令牌，业务路由仍严格', (c) => {
  const uc = read('server/src/shared/user-context.ts')
  const body = uc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  c.ok(body.includes('/^\\/api\\/auth\\/login$/'), 'login 须在引导路由内')
  c.ok(body.includes('/^\\/api\\/auth\\/anonymous$/'), 'anonymous 须在引导路由内')
  c.ok(/else if \(strict && !bootstrap\)/.test(body), '验签失败只允许在 bootstrap 路由豁免，业务路由必须 401')
  c.ok(/this\.reject\(res, 'TOKEN_INVALID'/.test(body), 'TOKEN_INVALID 401 分支不得删除')
  c.ok(/忽略失效令牌，改用 code\/device 重建身份/.test(body), '豁免分支须留可归因日志，便于定位同类问题')
  c.ok(/if \(!user && bootstrap\)/.test(body), '引导路由仍须走 code/device 换身份，不能凭失效令牌放行')
})

m.test('C2 upload/download 与 request 同口径：401 换令牌后重放一次', (c) => {
  const net = read('src/network.ts')
  const body = net.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  c.ok(/async function withAuthRetry</.test(body), '须有统一的 401 自愈助手，避免三路再走偏')
  // D-146：备牌升级为「取一张可安全发送的牌并真的带上」（tokenForRequest 内部判过期）
  c.ok(/const preToken = await tokenForRequest\(\)[\s\S]{0,1600}res\.statusCode !== 401/.test(body), '出手前备牌（且真的带进 header）+ 仅 401 触发换牌')
  // D-145/D-146：401 一律清牌 + force 换新牌；正式登录态不外降匿名（改走静默重登）
  c.ok(/clearAuthToken\(\)[\s\S]{0,200}ensureAuthToken\(true\)/.test(body), '清旧令牌后必须 force 换新令牌')
  c.ok(/formalLoggedIn\(\)/.test(body) && /silentRelogin\(\)/.test(body), '正式登录态走静默重登，不得被静默换成匿名令牌')
  c.ok(/return run\(\{ 'X-Auth-Token': token \}\)/.test(body), '换到新令牌必须重放原上传/下载')
  const uploadBlock = body.slice(body.indexOf('export const uploadFile'), body.indexOf('export const downloadFile'))
  const downloadBlock = body.slice(body.indexOf('export const downloadFile'))
  c.ok(/withAuthRetry\(run\)/.test(uploadBlock), 'uploadFile 必须走自愈助手')
  c.ok(/withAuthRetry\(run\)/.test(downloadBlock), 'downloadFile 必须走自愈助手')
  c.ok(/success\?\.\(res\)/.test(uploadBlock) && /fail\?\.\(err/.test(uploadBlock) && /complete\?\.\(res/.test(uploadBlock), '回调语义（success/fail/complete）不得丢')
  c.ok(!/success: \(res\) => \{ option\.success/.test(body), 'success 不得在中间 401 响应触发，防业务层误判')
})

m.test('C3 上传前先备匿名令牌，不让首传白吃 401', (c) => {
  const api = read('src/services/api.ts')
  c.ok(/import \{ ensureAuthToken \} from '@\/services\/auth-bootstrap'/.test(api), 'api 层须能直接换牌')
  const block = api.slice(api.indexOf('export async function uploadFile'), api.indexOf('export async function uploadImage'))
  const iEnsure = block.indexOf('await ensureAuthToken()')
  const iUpload = block.indexOf('Network.uploadFile')
  c.ok(iEnsure > -1 && iUpload > -1 && iEnsure < iUpload, 'ensureAuthToken 必须在 Network.uploadFile 之前')
})

m.test('C4 不放宽鉴权面：上传仍需身份，公开路由不新增', (c) => {
  const uc = read('server/src/shared/user-context.ts')
  const pub = uc.slice(uc.indexOf('const PUBLIC_ROUTES'), uc.indexOf('const BOOTSTRAP_ROUTES'))
  c.ok(!/\/api\/upload/.test(pub), 'upload 不得进 PUBLIC_ROUTES（否则任何人可匿名写文件）')
  const ctl = read('server/src/upload/upload.controller.ts')
  c.ok(/requireUserId\(req\)/.test(ctl), 'upload controller 仍须校验用户上下文')
  const auth = read('src/services/auth.ts')
  c.ok(/登录失败不得阻塞使用|promptLogin/.test(auth + read('docs/design/GK-SRS-01-软件需求规格说明书.md')), '登录失败仍不得阻塞匿名使用')
})

export default m
