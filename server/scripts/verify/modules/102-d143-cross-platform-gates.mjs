// 模块 102：D-143 平台分支门禁 / 失败原因码 / 生产 E2E 闭环
//
// D-143 的三条机制（思傅指定）：
//   ① 每条平台分支都要有静态门禁断言；
//   ② 失败要留可复现证据（上传魔数 hex / 保存原因码 + 平台）；
//   ③ 生产端到端实跑闭环（脚本化，可重复执行并自检清理）。
// 本模块只做静态门禁，不宣称命中率/覆盖率指标。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M102', 'D-143 平台分支 / 原因码 / E2E 门禁')
const ROOT = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const exists = (f) => fs.existsSync(path.join(ROOT, f))
const slice = (s, from, to) => {
  const a = s.indexOf(from)
  const b = a < 0 ? -1 : s.indexOf(to, a + from.length)
  return a >= 0 && b > a ? s.slice(a, b) : ''
}

const PLATFORM_FILES = [
  'src/network.ts',
  'src/pages/memory/edit.tsx',
  'src/presets/env.ts',
  'src/services/auth-bootstrap.ts',
  'src/services/memory.ts',
  // D-150：拍照增亮改为两端统一（camera-enhance.ts 已无平台判断），故移出本台账；
  //        该文件仍由 M108 守护「两端一致 / 单图不放大」不变量。
]

m.test('C1 时间解析跨端收口：iOS 不再靠引擎宽松解析', (c) => {
  c.ok(exists('src/lib/datetime.ts'), '须有统一时间工具文件')
  const lib = read('src/lib/datetime.ts')
  c.ok(lib.includes('const PTN = /^(\\d{4})-(\\d{2})-(\\d{2})[T ](\\d{2}):(\\d{2})'),
    '须用数字分量正则，不接受引擎自行猜格式')
  c.ok(/new Date\(y, mo - 1, d, h, mi, se, 0\)/.test(lib),
    '🔴 必须手工构造本地时间 Date（WebKit 对 yyyy-MM-ddTHH:mm 直接 Invalid Date）')
  c.ok(/out\.getFullYear\(\) !== y/.test(lib) && /throw new LocalDatetimeError/.test(lib),
    '非法日期要显式失败并带原因码，不许静默滚到别的月份')
  const edit = read('src/pages/memory/edit.tsx')
  c.ok(/import \{ formatDateTimeLocal, localDateTimeToIso \}/.test(edit), '记忆页须引用统一工具')
  c.ok(!/new Date\(occurredAt\)/.test(edit), '⛔ 裸 new Date(occurredAt) 不得残留（iOS 全站保存失败的根因）')
  c.ok(/occurred_at: localDateTimeToIso\(occurredAt\)/.test(edit), '写入前必须转成 UTC ISO')
})

m.test('C2 每条平台分支都有静态断言（分支台账）', (c) => {
  const tests = [
    read('server/scripts/verify/modules/100-d141-ios-media-formats-and-auth.mjs'),
    read('server/scripts/verify/modules/102-d143-cross-platform-gates.mjs'),
  ].join('\n')
  for (const f of PLATFORM_FILES) {
    const src = read(f)
    const branched = /platform === 'ios'|TARO_ENV === 'h5'|Taro\.getEnv\(\)/.test(src)
    c.ok(!branched || tests.includes(f.split('/').pop()),
      `${f} 含平台分支 ⇒ 必须在 M100/M102 中有对应断言（本模块须提及文件名）`)
  }
  const edit = read('src/pages/memory/edit.tsx')
  c.ok(/function currentPlatform\(\)/.test(edit) && /platform === 'ios' \? 'aac' : 'mp3'/.test(edit),
    '录音平台分支两端都要写清：iOS aac，其余 mp3')
  c.ok(/\[0xf1, 0xf9\]\.includes\(b\(1\)\)/.test(edit), '文件头嗅探同样覆盖 AAC（平台分支的证据链）')
  // D-150：拍照增亮两端统一，camera-enhance.ts 不得再有平台判断
  const camera = read('src/lib/camera-enhance.ts')
  c.ok(!/getPlatform|platform|TARO_ENV|getEnv/.test(camera),
    '拍照增亮默认档必须两端一致：camera-enhance.ts 不得出现任何平台判断')
  c.ok(read('server/scripts/verify/modules/108-d149-ios-brighten-fullres.mjs').includes('camera-enhance.ts'),
    '两端统一的增亮档仍须在 M108 有对应断言（不可无人守护）')
  const lib = read('src/lib/datetime.ts')
  c.ok(!/platform|TARO_ENV|getEnv/.test(lib), '🔴 时间解析不许再按平台分叉：同一份数字解析两端共用，Android 行为不变')
  // M100 自己的断言也必须在岗（防止有人为了过 M102 把 M100 断言删了）
  const m100 = tests.slice(0, tests.indexOf('const m = new Module(\'M102\''))
  c.ok(/aac.*mp3|mp3.*aac/.test(m100) && /ISO_BMFF_HEIC/.test(m100),
    'M100 的格式与录音分支断言须保持有效')
})

m.test('C3 失败可复现：上传 hex + 保存原因码/平台', (c) => {
  const up = read('server/src/upload/upload.controller.ts')
  c.ok(/subarray\(0, 16\)\.toString\('hex'\)/.test(up), '上传 400 须打前 16 字节 hex（M100 C2 同款证据）')
  const edit = read('src/pages/memory/edit.tsx')
  c.ok(/function describeSaveFailure\(e: unknown\)/.test(edit), '保存失败须分类出原因码')
  for (const code of ['MEM-DATE', 'MEM-AUTH', 'MEM-WRITE', 'MEM-UPLOAD']) {
    c.ok(edit.includes(code), `原因码 ${code} 须在代码里落地`)
  }
  const save = slice(edit, "console.error('[memory] 保存失败'", '} finally {')
  c.ok(/code, platform, stage: 'save', detail/.test(save),
    '🔴 日志须同时给原因码、平台、阶段与错误原文，真机排障不用再猜')
  c.ok(edit.includes('title: `保存失败（${code}）`'), '用户弹窗也要显示原因码，便于截图反馈')
})

m.test('C4 复习本两个筛选口径不再混淆', (c) => {
  const rp = read('src/components/range-picker.tsx')
  c.ok(/'auto' \| 'today' \| 'day1'/.test(rp), '须新增「今天」自然日档，旧档全部保留')
  c.ok(/label: '今天'/.test(rp) && /label: '近 24 小时'/.test(rp),
    '🔴 原「近 1 天」明确成滚动 24 小时；自然日另开「今天」')
  c.ok(/if \(v === 'today'\) return startOfTodayIso\(\)/.test(rp),
    '「今天」按设备本地 00:00 起算，不用 new Date(YYYY-MM-DD)（iOS 会按 UTC）')
  const subj = read('src/pages/subject/index.tsx')
  c.ok(/时间段按「加入复习本的时间」统计/.test(subj), '界面须解释过滤基准，不能让人误判筛选失效')
  c.ok(/只看今日到期/.test(subj) && !/只看今天'/.test(slice(subj, 'sum && sum.in_book', '</View>\n              )}')),
    '「只看今天」改名为「只看今日到期」，与「今天录入」区分')
  c.ok(/今天没有到期的题/.test(subj) && /actionLabel="看全部"/.test(subj),
    '到期为空要给出回退出口，不能只写「复习本还是空的」')
})

m.test('C5 生产端到端脚本可重复执行且自检清理', (c) => {
  const f = 'server/scripts/e2e/d143-platform-smoke.cjs'
  c.ok(exists(f), '须有可直接在生产机运行的端到端脚本')
  const s = read(f)
  for (const kw of ['/api/upload?purpose=memory', "'/api/memories'", '/api/memories/${memoryId}/media',
    "DELETE", 'scope=review&since=', 'scope=review&due=1', 'D143-RESIDUE']) {
    c.ok(s.includes(kw), `E2E 须覆盖：${kw}`)
  }
  c.ok(/process\.exit\(failures \? 1 : 0\)/.test(s), '失败必须以非零码退出，CI/人工都能一眼看出')
  c.ok(/GK_E2E_UID/.test(s), '目标账号由环境变量指定，不硬编码成隐式写入他人数据')
})

m.test('C6 安卓非回归：共享逻辑无平台分叉，旧档语义保持', (c) => {
  const rp = read('src/components/range-picker.tsx')
  for (const v of ['auto', 'day1', 'day2', 'day3', 'week', 'month', 'all']) {
    c.ok(rp.includes(`'${v}'`), `旧枚举 ${v} 不得被新增档替换`)
  }
  c.ok(/v === 'day1' \? 1/.test(rp), '近 24 小时仍走原滚动窗口算法')
  const edit = read('src/pages/memory/edit.tsx')
  const save = slice(edit, 'const onSave = useCallback', '// ---------- 渲染')
  c.ok(!/platform ===|getEnv|isH5/.test(save),
    '🔴 保存链路本身不许按平台分叉（日志里的 currentPlatform() 只用于留证据，不改变行为）')
  const lib = read('src/lib/datetime.ts')
  c.ok(/toISOString\(\)/.test(lib), '输出仍是后端要的 UTC ISO，协议零变更')
})

export default m
