// 模块 100：D-141 iOS 记忆页图片/录音上传、上传中卡死、身份口径不一致
//
// 生产取证（2026-11-23 10:12:46）：
//   [POST /api/upload?purpose=memory] 400 不支持的文件类型…
//   旧魔数表只认 MP3/WAV/OGG；微信录音在 iOS 上即使传 format:'mp3' 也常产出
//   AAC ADTS / M4A，相册可能给 HEIC/HEIF ⇒ 安卓（MP3/JPEG）正常、iOS 全挂。
// 另外两处前端缺陷：上传结果从不回写 media state（叉子永久提示「正在上传」）；
// profile 页 fetchMe 失败无条件保留本地登录态（记忆页报失效、我的仍显示退出登录）。
//
// 本模块只锁「格式覆盖 + 结果回写/可删除 + 401 可自愈 + 身份口径一致」，
// 不宣称任何覆盖率/成功率指标。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M100', 'D-141 iOS 媒体格式与身份自愈')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const slice = (s, from, to) => {
  const a = s.indexOf(from)
  const b = a < 0 ? -1 : s.indexOf(to, a + from.length)
  return a >= 0 && b > a ? s.slice(a, b) : ''
}

m.test('C1 后端魔数表覆盖 iOS 真正常见的图片/音频/视频格式', (c) => {
  const s = read('server/src/upload/upload.controller.ts')
  const fn = slice(s, 'export function detectFileType', 'export function assertAllowedFileType')
  c.ok(fn.length > 0, 'detectFileType 须存在且可导出（便于运行时自检）')
  c.ok(/ISO_BMFF_HEIC = new Set/.test(s) && /return 'image\/heic'/.test(fn), 'HEIC（iPhone 相册）须识别为图片')
  c.ok(/return 'image\/heif'/.test(fn), 'HEIF 须识别为图片')
  c.ok(/return 'image\/avif'/.test(fn), 'AVIF 须识别为图片')
  c.ok(/zip\(\[0xff, 0xf1\]\) \|\| zip\(\[0xff, 0xf9\]\)/.test(fn) || /0xff, 0xf1[\s\S]{0,60}0xff, 0xf9/.test(fn),
    '🔴 AAC ADTS（iOS 录音）须识别为 audio/aac')
  c.ok(/ISO_BMFF_AUDIO\.has\(brand\)/.test(fn), 'M4A/M4B（iOS 录音真正常见产物）须识别为 audio/mp4')
  for (const mime of ['audio/flac', 'audio/amr', 'audio/x-caf', 'audio/ogg', 'audio/wav']) {
    c.ok(fn.includes(`'${mime}'`), `${mime} 须在白名单内`)
  }
  // 安全底线：不能为了兼容而放行任意文件
  c.ok(/return null/.test(fn), '未知魔数仍须拒绝（exe/脚本/HTML 不得混入）')
})

m.test('C2 MIME 以魔数为准，拒绝时留十六进制证据', (c) => {
  const s = read('server/src/upload/upload.controller.ts')
  const fn = slice(s, 'export function assertAllowedFileType', '@Controller(')
  c.ok(/subarray\(0, 16\)\.toString\('hex'\)/.test(fn), '🔴 拒绝时记录前 16 字节 hex（无用户内容），下次一击定位真实格式')
  const body = slice(s, 'const magicMime = detectFileType(buffer)', 'const isImage =')
  c.ok(/magicMime && magicMime !== 'application\/docx'/.test(body), '魔数 MIME 优先；docx 保留标准 MIME 以免影响预览')
  c.ok(/file\.mimetype \|\| 'application\/octet-stream'/.test(body), '魔数缺失时回退客户端 MIME，不能直接判成非图片')
  const all = slice(s, 'async upload(@Req()', 'const isTemp =')
  c.ok(all.indexOf('assertAllowedFileType(buffer)') < all.indexOf('const magicMime'), '必须先校验再分流')
})

m.test('C3 移动端按文件头命名，不能按 kind 写死 .jpg/.mp3/.mp4', (c) => {
  const s = read('src/pages/memory/edit.tsx')
  c.ok(/function sniffFileType\(path: string\)/.test(s), '须有读文件头判类型的实现')
  c.ok(/encoding: 'binary'/.test(s) && /length: 24/.test(s), '只读取前 24 字节，避免大文件整读')
  c.ok(/\[0xf1, 0xf9\]\.includes\(b\(1\)\)/.test(s), '前端也须认识 AAC ADTS')
  c.ok(/'M4A', 'M4B'/.test(s) && /heic/.test(s), '前端也须认识 M4A/HEIC（决定文件名后缀与 MIME）')
  const fn = slice(s, 'const uploadOne = useCallback', '// ---------- 触发上传')
  c.ok(/const sniffed = await sniffFileType\(m\.tempPath\)/.test(fn), '🔴 上传前必须嗅探真实类型')
  c.ok(/const ext = sniffed\?\.ext \|\| fallbackExt/.test(fn), '后缀以嗅探结果为准，嗅不到才按 kind 兜底')
  c.ok(/const fileName = `memory-\$\{safeKey\}\.\$\{ext\}`/.test(fn),
    '⛔ 文件名必须用嗅探到的 ext（旧实现按 kind 写死后缀，iOS 录音/AAC 必挂）')
  c.ok(/mimeType: sniffed\?\.mimeType/.test(fn), '嗅探出的 MIME 要写进媒体记录，供前端播放器选用')
})

m.test('C4 上传结果必须回写 state；上传中也能删；取消项不算失败', (c) => {
  const s = read('src/pages/memory/edit.tsx')
  c.ok(/const cancelledUploadsRef = useRef<Set<string>>\(new Set\(\)\)/.test(s), '须有取消集合')
  const rm = slice(s, 'const removeMedia = useCallback', '// ---------- 上传单个媒体')
  c.ok(!/该媒体正在上传/.test(rm), '🔴 不许再用「正在上传」把叉子锁死')
  c.ok(/cancelledUploadsRef\.current\.add\(m\.localKey\)/.test(rm), '上传中删除须登记取消')
  const fn = slice(s, 'const uploadOne = useCallback', '// ---------- 触发上传')
  c.ok(/setMedia\(\(prev\) => prev\.map\(\(x\) => x\.localKey === m\.localKey \? result : x\)\)/.test(fn),
    '🔴 成功/失败都要回写 media state，否则界面永远停在 uploading')
  c.ok(/status: 'failed', errMsg/.test(fn), '失败要带原因给弹窗，不能只写死 uploading')
  const all = slice(s, 'const uploadAll = useCallback', '// ---------- 标签输入')
  c.ok(/if \(!cancelledUploadsRef\.current\.has\(r\.localKey\)\) uploaded\.push\(r\)/.test(all), '取消项不得进入保存流程、也不算失败')
})

m.test('C5 iOS 录音用 aac 请求，后端同时接 AAC/M4A', (c) => {
  const s = read('src/pages/memory/edit.tsx')
  const fn = slice(s, 'const onStartRecord = useCallback', 'const onStopRecord')
  // D-146：平台探测收口到 lib/device-info（getDeviceInfo），避免每次调用打弃用警告
  c.ok(/function currentPlatform\(\)[\s\S]{0,120}return getPlatform\(\)/.test(s),
    '须有统一平台探测（真机读不到时按未知端处理），不能两端都写 mp3')
  c.ok(/export function getPlatform/.test(read('src/lib/device-info.ts')),
    '平台探测实现收口在 lib/device-info（getDeviceInfo 优先）')
  c.ok(/platform === 'ios' \? 'aac' : 'mp3'/.test(fn), '🔴 iOS 请求 aac（无 MP3 编码器），安卓保留 mp3')
  c.ok(/r\.start\(\{ format, maxDuration: 60 \}/.test(fn), 'format 用变量传给 RecorderManager')
})

m.test('C6 401 自愈兼容字符串响应；profile 不再保留失效登录态', (c) => {
  const net = read('src/network.ts')
  // D-145：块内现在有多条提前 return（正式登录态不换匿名牌），
  // 切片终点改成「整个 request 实现结束」，否则断言取不到后半段。
  const fn = slice(net, '// ---- 401：换令牌后重放一次', '    /** 从 401 响应体里取 reason')
  c.ok(/typeof parsed === 'string'/.test(fn) && /JSON\.parse\(parsed\)/.test(fn),
    '🔴 iOS 上 401 响应体可能是 JSON 字符串，必须先解析再读 reason')
  // D-145：清牌条件收紧为「401 就清」。生产日志实证「令牌签名有效但用户已被清理」时
  // reason 仍是 NEED_AUTH_TOKEN，按旧的 TOKEN_INVALID 条件根本清不掉。
  c.ok(/reason === 'TOKEN_INVALID' \|\| reason === 'NEED_AUTH_TOKEN' \|\| sentToken/.test(fn),
    '401 一律清旧牌（含「令牌有效但用户已删」的 NEED_AUTH_TOKEN），避免拿旧牌重放')
  c.ok(/ensureAuthToken\(true\)/.test(fn),
    '🔴 换牌必须 force：旧实现留着死牌时 ensureAuthToken() 会原样返回同一张')
  c.ok(/formalLoggedIn\(\)/.test(fn),
    '正式登录态不得被静默换成匿名令牌（否则表现为数据全丢）')
  const up = slice(net, 'async function withAuthRetry', 'export const uploadFile')
  c.ok(/401\|TOKEN_INVALID\|登录状态已失效/.test(up),
    '🔴 upload/download 的 fail 回调里也要认 401（iOS 基础库可能不走 success），否则换牌逻辑永远不触发')
  const auth = read('src/services/auth.ts')
  c.ok(/export function isAuthFailureError/.test(auth), '须能区分「身份失效」与「网络/5xx 暂不可用」')
  c.ok(/export async function downgradeStaleAuthState/.test(auth), '须有失效后的本地降级出口')
  const profile = read('src/pages/profile/index.tsx')
  const catchFn = slice(profile, 'if (getAuthState()) {', '\n    }\n  }')
  c.ok(/isAuthFailureError\(e\)/.test(catchFn), '🔴 fetchMe 失败时不能无条件保留本地登录态')
  c.ok(/setState\(null\)/.test(catchFn) && /downgradeStaleAuthState\(\)/.test(catchFn),
    '身份失效须一边降级展示、一边重建令牌，消除记忆页与「我的」口径冲突')
})

export default m
