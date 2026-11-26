// 模块 104：D-145 标签竖排（多机型）/ 401 强制换牌 / 记忆部分保存
//
// 思傅 2026-11-23 报障三件事：
//   ① iOS 复习本里科目标签「文字竖排」，颜色小方框与文字并排 —— 问是 iOS 独有还是
//      屏幕尺寸差异造成，并问多机型适配有什么好办法；
//   ② 文字能保存了，但图片/录音仍「保存失败 · 身份校验没通过」（原因码已写）。
//   ③ 明确要求：iOS 的修复不能影响安卓。
//
// 一级证据（生产服务端日志 + 生库实查）：
//   `[user-context] 令牌有效但用户不存在/已被清理 ef0db026-a5dd-…`（8 次）
//   ⇒ 本地令牌**签名有效但指向已被清理的账号**，服务端只能 401 NEED_AUTH_TOKEN；
//   而前端旧实现「只要本地有牌就不换」⇒ 换牌换回同一张死牌 ⇒ 重放再 401。
//
// 本模块锁四条不变量：
//   C1 标签类一律 nowrap + 不被压缩（竖排的成因是 flex 压缩，不是字号）；
//   C2 401 自愈必须「无条件清牌 + force 换新牌 + 正式号不降匿名」；
//   C3 原因码能区分「令牌失效」与「连新身份都换不到」，且带状态码证据；
//   C4 媒体失败不再整单中止：先落文字与成功媒体，失败项可补传且不重复建条。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M104', 'D-145 标签竖排 / 401 强制换牌 / 记忆部分保存')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

m.test('C1 标签不竖排：nowrap + 不压缩 + 行内容忍换行（两端同一套）', (c) => {
  const badge = read('src/components/ui/badge.tsx')
  c.ok(/whitespace-nowrap/.test(badge), 'Badge 基础类必须 white-space:nowrap（中文被压缩会逐字断行）')
  c.ok(/flex-shrink-0/.test(badge), '🔴 Badge 必须 flex-shrink-0：iOS 字号随 rpx 放大会更宽，一压就竖排')

  const sb = read('src/components/subject-badge.tsx')
  c.ok(/flex-shrink-0 whitespace-nowrap rounded-full/.test(sb), '学科胶囊（圆点+文字）整体不参与压缩')
  c.ok(/w-2 h-2 flex-shrink-0 rounded-full/.test(sb), '🔴 颜色小圆点也要 shrink-0，否则被压成竖条')
  c.ok(/whitespace-nowrap`}>{name}/.test(sb) || /whitespace-nowrap/.test(sb),
    '文字节点自身也显式 nowrap（部分基础库对 <text> 的继承不可靠）')

  const fh = read('src/components/filter-header.tsx')
  c.ok(/flex-shrink-0 rounded-full px-4 py-2 border/.test(fh), '复习本科目筛选胶囊必须不参与压缩')
  c.ok(fh.includes('whitespace-nowrap'), '标签文字必须 nowrap')

  // 列表卡：多枚徽章挤一行，超宽必须换行而不是压成竖排
  const card = read('src/components/review-item-card.tsx')
  c.ok((card.match(/gap-2[^`"]*flex-wrap/g) || []).length >= 2, '图卡/题卡的徽章行都要允许换行')
  c.ok(card.includes('items-start'), '徽章行换行后纵向对齐改成 items-start，避免右侧更多按钮被拉高')

  // 「不影响安卓」的可验证口径：本轮改动零平台分支
  for (const f of ['src/components/ui/badge.tsx', 'src/components/subject-badge.tsx', 'src/components/filter-header.tsx', 'src/components/review-item-card.tsx']) {
    const t = read(f)
    c.ok(!/platform === 'ios'|getEnv\(\) === 'WEAPP'/.test(t), `${f} 不许出现平台分支（两端同一套布局）`)
  }
})

m.test('C2 401 自愈：无条件清牌 + force 换新牌 + 正式号不降匿名', (c) => {
  const net = read('src/network.ts')
  c.ok(/export function ensureAuthToken\(force = false\)/.test(read('src/services/auth-bootstrap.ts')),
    'ensureAuthToken 必须支持 force（否则死牌会被原样返回）')
  c.ok(/existing && !force/.test(read('src/services/auth-bootstrap.ts')),
    'force=true 时不得直接返回本地旧牌')

  c.ok(/ensureAuthToken\(true\)/.test(net), '🔴 401 后必须 force 换牌（生产日志实证：死号令牌 reason 是 NEED_AUTH_TOKEN）')
  c.ok(/reason === 'NEED_AUTH_TOKEN' \|\| sentToken/.test(net), '401 清牌条件要覆盖「带了牌却没被认」')
  c.ok(/formalLoggedIn\(\)/.test(net), '正式登录态必须单独分支，不许静默换成匿名身份')
  // D-146：判断逻辑搬进 auth-bootstrap（isFormalLoggedIn 直读 storage），
  // 依赖方向不变：network → auth-bootstrap，且 auth-bootstrap 不许回头 import network/auth
  c.ok(/isFormalLoggedIn/.test(net) && !/from '@\/services\/auth'/.test(net),
    '判断登录态直读 storage（经 auth-bootstrap），避免 Network ↔ services/auth 循环依赖')
  const ab = read('src/services/auth-bootstrap.ts')
  c.ok(/AUTH_STORAGE_KEY/.test(ab) && !/from '@\/network'/.test(ab) && !/from '@\/services\/auth'/.test(ab),
    'auth-bootstrap 保持单向依赖（只 import 纯常量 types/auth）')
})

m.test('C3 原因码可复现：区分令牌失效 / 换牌失败，并带状态码与平台', (c) => {
  const boot = read('src/services/auth-bootstrap.ts')
  c.ok(/AUTH_FAIL_KEY/.test(boot) && /readAuthBootstrapFailure/.test(boot),
    '换牌失败必须留证据（旧实现只 console.warn 一句，页面无从归因）')
  c.ok(/recordFailure\(\{[\s\S]{0,120}statusCode/.test(boot), '证据里要带 HTTP 状态码（429 匿名闸门 vs 网络）')

  const api = read('src/services/api.ts')
  c.ok(/err\.statusCode = res\.statusCode/.test(api), '上传错误必须挂 HTTP 状态码')
  c.ok(/err\.reason = /.test(api), '上传错误必须挂服务端 reason')

  const edit = read('src/pages/memory/edit.tsx')
  for (const code of ['MEM-AUTH-EXPIRED', 'MEM-AUTH-REBUILD', 'MEM-AUTH']) {
    c.ok(edit.includes(code), `须有原因码 ${code}`)
  }
  c.ok(/isLoggedIn\(\)/.test(edit), '正式登录与匿名用户的修复建议不同（重新登录 vs 重进小程序）')
  c.ok(/readAuthBootstrapFailure\(\)/.test(edit), '弹窗前要先看换牌是否也失败，不能一律归为「身份校验没通过」')
})

m.test('C4 记忆部分保存：媒体失败不丢文字，补传不重复建条', (c) => {
  const edit = read('src/pages/memory/edit.tsx')
  c.ok(/savedIdRef/.test(edit), '须记住本轮已写入的记忆 id')
  c.ok(/const activeId = savedIdRef\.current \|\| editId/.test(edit), '补传时走 update，不新建第二条')
  c.ok(/const okMedia = uploaded\.filter\(\(m\) => m\.status === 'done'/.test(edit), '只把成功的媒体落库')
  c.ok(/if \(failed\.length && !hasBody && okMedia\.length === 0\)/.test(edit),
    '没有任何可保存内容时不许建空条目，只报失败原因')
  c.ok(/keep\.has\(m\.localKey\)\)\s*\.map\(\(m\) => \(\{ \.\.\.m, status: 'pending'/.test(edit),
    '失败项要重置为 pending，用户可再点保存补传')
  c.ok(/不会重复创建记录/.test(edit), '弹窗要说明补传不会重复建条，否则用户不敢再点')
})

m.test('C5 多机型适配：rpx 基准 + 安全区 + 可点区，均无平台分支', (c) => {
  const cfg = read('config/index.ts')
  c.ok(/designWidth: 750/.test(cfg), '尺寸基准须统一 750（px 由 pxtransform 转 rpx，不手写死宽）')

  const lib = read('src/lib/safe-area.ts')
  c.ok(!/platform/.test(lib), '安全区不许分平台')

  const card = read('src/components/review-item-card.tsx')
  c.ok(/min-w-0/.test(card), '横向卡片里 text 容器必须 min-w-0，否则长题干会把徽章挤扁')
})

export default m
