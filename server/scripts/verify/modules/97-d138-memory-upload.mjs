// 模块 97：D-138 记忆页图片上传不可用的回归锁（L2 写链路 + L1 反馈）
//
// iOS 真机反馈「记忆页面中的图片上传功能不可用」。查到的三处确定性/高风险点：
//  ① services/memory.ts 的 addMemoryMedia / deleteMemoryMedia 既不 header 也不 unwrap，
//     Network.request 对非 401 的 4xx/5xx 仍 resolve ⇒ 媒体没挂上却弹「已保存」；
//  ② edit.tsx uploadAll 用 Promise.all 并发 9 路，慢网 + 冷启动一起撞微信 60s 硬超时；
//  ③ 记忆页是唯一不经 ImageEditor 重编码、直传 chooseMedia 原图的链路，
//     iOS 原图可能是 HEIC（服务端魔数表无专用签名），必须选 compressed 并给 ASCII 文件名。
//
// 本模块锁住：写接口带身份头+解包、串行上传+进度、压缩选图+文件名，且不破坏 D-135。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M97', 'D-138 记忆页图片上传')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const slice = (s, from, to) => {
  const a = s.indexOf(from)
  const b = a < 0 ? -1 : s.indexOf(to, a + from.length)
  return a >= 0 && b > a ? s.slice(a, b) : ''
}

m.test('C1 记忆写接口带身份头且解包，失败必须冒泡', (c) => {
  const s = read('src/services/memory.ts')
  c.ok(/import \{ buildHeaders, captureUserId \}/.test(s), '须引入 buildHeaders')
  for (const [name, next] of [
    ['export function addMemoryMedia', '/** 删除媒体'],
    ['export function deleteMemoryMedia', '/** 分类与心情常量'],
    ['export function deleteMemory', '/** 批量删除 */'],
    ['export function batchDeleteMemories', '/** 追加媒体'],
  ]) {
    const fn = slice(s, name, next)
    c.ok(fn.length > 0, `${name} 须存在`)
    c.ok(fn.includes('unwrap<'), `${name} 必须 unwrap，非 2xx 不得当成功`)
    c.ok(fn.includes('header: buildHeaders()'), `${name} 必须显式带身份头`)
  }
})

m.test('C2 上传串行 + 进度，不再 9 路并发撞 60s 硬超时', (c) => {
  const s = read('src/pages/memory/edit.tsx')
  const fn = slice(s, 'const uploadAll = useCallback', '// ---------- 标签输入')
  c.ok(!/await\s+Promise\.all/.test(fn), '不得再用 Promise.all 并发上传（注释里复盘可以提）')
  c.ok(/for \(let i = 0; i < pending\.length; i\+\+\)/.test(fn), '必须串行逐张上传')
  c.ok(/Taro\.showLoading\(\{ title: `上传 \$\{i \+ 1\}\/\$\{pending\.length\}`/.test(fn), '须显示第几张的进度')
  c.ok(fn.includes('hideLoadingSafe()'), '上传结束后静默关 loading，避免 toast 被抢关')
  c.ok(/import \{ hideLoadingSafe \} from '@\/lib\/loading'/.test(s), '须复用 D-086 的 hideLoadingSafe')
})

m.test('C3 iOS 选图与文件名：compressed + ASCII 名 + 失败原因留档', (c) => {
  const s = read('src/pages/memory/edit.tsx')
  const pick = slice(s, 'const onPickImages = useCallback', '// ---------- 添加媒体：视频')
  c.ok(/sizeType: \['compressed'\]/.test(pick), 'iOS 必须选压缩图，避免 HEIC/原图进 sharp')
  const one = slice(s, 'const uploadOne = useCallback', '// ---------- 触发上传')
  // D-141：文件名前缀仍为 ASCII；后缀改由文件头嗅探决定（iOS 录音真实是 AAC/M4A）
  c.ok(/const fileName = `memory-\$\{safeKey\}\.\$\{ext\}`/.test(one), '须给 ASCII 文件名，避免无扩展名回落')
  c.ok(one.includes("purpose: 'memory', fileName"), '上传时须把文件名传给后端')
  c.ok(one.includes('status: \'failed\', errMsg'), '失败要留原因，不许只剩计数')
  // D-139 收紧：toast 只显示 12 字会把「文件太大（23.4MB，上限 20MB）」截断成看不懂的半句，
  // 改成弹窗逐条列原因；断言随之改为「原因必须完整展示」而不是「塞进 toast」。
  c.ok(s.includes("m.errMsg || '上传失败'"), '失败须逐条带出原因')
  c.ok(s.includes('Taro.showModal'), '原因较长，须用弹窗展示（toast 会截断）')
  c.ok(!/firstErr\.slice\(0, 12\)/.test(s), '⛔ 不得再把失败原因截成 12 字')
})

m.test('C4 D-135 上传鉴权链零回退', (c) => {
  const net = read('src/network.ts')
  c.ok(/async function withAuthRetry</.test(net), '三路 401 自愈助手仍在')
  const api = read('src/services/api.ts')
  const block = slice(api, 'export async function uploadFile', 'export async function uploadImage')
  c.ok(block.includes('await ensureAuthToken()') && block.includes('Network.uploadFile'), '上传前备牌仍在')
  c.ok(block.includes('header: authHeaders()'), '上传身份头仍在')
  const edit = read('src/pages/memory/edit.tsx')
  c.ok(edit.includes("import { uploadFile } from '@/services/api'"), '记忆页仍走统一 api.uploadFile，不得改直连 Taro')
})

export default m
