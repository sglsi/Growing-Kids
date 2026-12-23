// 模块 116：删除即物理删除（D-156）静态守卫
//
// 对应决策：D-156 / 2026-11-26 思傅指令
//   「项目中应该没有删除后再恢复的功能，既然用户选择删除，那就从库里真正删除，
//     或者在每天备份的时候统一进行清理，完成后再备份。」
//
// 纯静态断言，不连库、不删数据。防回归点（每一条都对应历史上的真实风险）：
//   1) 六个删除入口不能悄悄退回软删（软删 = 用户以为删了、库里还在、备份还带着）；
//   2) 单条删除不能漏释放 blob 引用（漏了 ⇒ 文件永远回收不到）；
//   3) 引用释放必须「只对真删掉的行」做（多减一次 ⇒ 别人共享的图被当孤儿删掉）；
//   4) 每日清理必须走 SQL 函数，且宽限期外只删行不释放（旧任务一天减一次的老坑）；
//   5) 备份前清理必须排在快照事务**之前**，失败不能阻断备份；
//   6) 回收站概念（restore / 命中软删就恢复）必须彻底清除。

import fs from 'fs'
import path from 'path'
import { Module } from '../lib/harness.mjs'

const m = new Module('M116', 'D-156 删除即物理删除与备份前清理')
const SERVER = process.cwd()
const ROOT = path.resolve(SERVER, '..')
const read = (rel) => fs.readFileSync(path.join(SERVER, rel), 'utf8')
const readRoot = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const exists = (rel) => fs.existsSync(path.join(SERVER, rel))

/** 剥掉注释与字符串字面量，避免「注释里写了 delete 就算通过」这类假绿灯 */
function codeOnly(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n')
}

const REMOVE_PATHS = [
  { file: 'src/timeline/timeline.service.ts', label: '复习本' },
  { file: 'src/library/library.service.ts', label: '资料库' },
  { file: 'src/documents/documents.service.ts', label: '导出文档' },
  { file: 'src/memory/memory.service.ts', label: '成长记忆' },
  { file: 'src/library/library-folder.service.ts', label: '资料库文件夹', core: 'src/shared/folder-service.core.ts' },
  { file: 'src/documents/document-folder.service.ts', label: '文档文件夹', core: 'src/shared/folder-service.core.ts' },
]

m.test('C1 六个删除入口全部走物理删除，全仓不再写 deleted_at', async (c) => {
  for (const { file, label, core } of REMOVE_PATHS) {
    c.ok(exists(file), `${label}：找不到 ${file}`)
    // D-312：两个文件夹服务收口到泛型核心（薄入口只剩注入），物理删除在 core 内
    const s = core ? `${codeOnly(read(file))}\n${codeOnly(read(core))}` : codeOnly(read(file))
    c.ok(core ? exists(core) : true, `${label}：找不到共用实现 ${core}`)
    c.ok(s.includes('.delete()'), `${label}：${file} 里没有 .delete()，删除可能退回软删`)
    c.ok(!/update\(\{[^}]*deleted_at/.test(s), `${label}：${file} 仍在 update deleted_at（软删残留）`)
  }
  // 全仓兜底：service 层任何地方都不该再写 deleted_at 软删标记
  const offenders = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.ts')) {
        const s = codeOnly(fs.readFileSync(p, 'utf8'))
        if (/update\(\{[^}]*deleted_at/.test(s)) offenders.push(path.relative(SERVER, p))
      }
    }
  }
  walk(path.join(SERVER, 'src'))
  c.ok(offenders.length === 0, `仍有软删写回：${offenders.join('、')}`)
})

m.test('C2 单条删除也释放 blob 引用（此前 library/documents 单删漏释放）', async (c) => {
  for (const { file, label } of [
    { file: 'src/library/library.service.ts', label: '资料库' },
    { file: 'src/documents/documents.service.ts', label: '导出文档' },
  ]) {
    const s = codeOnly(read(file))
    const body = s.slice(s.indexOf('async remove(userId'), s.indexOf('async removeMany('))
    c.ok(body.includes('this.removeMany('), `${label}：remove() 未委托 removeMany，单删会漏释放引用`)
    c.ok(!body.includes('releaseMany'), `${label}：remove() 里自己另写释放，容易与批量路径不一致`)
  }
})

m.test('C3 引用只对「真删掉的行」释放（顺序 + 幂等）', async (c) => {
  for (const { file, label } of REMOVE_PATHS.slice(0, 4)) {
    const s = codeOnly(read(file))
    const hasRelease = s.includes('releaseMany(')
    if (!hasRelease) continue // memory 无 file_hash，不参与引用计数，见 C4 说明
    const delIdx = s.indexOf('.delete()')
    const relIdx = s.indexOf('releaseMany(')
    c.ok(delIdx > 0, `${label}：没有 .delete()`)
    c.ok(relIdx > delIdx, `${label}：releaseMany 出现在 delete 之前（会释放没删掉的行的引用）`)
    c.ok(
      /\.delete\(\)[\s\S]{0,400}?select\('id, file_hash/.test(s),
      `${label}：delete 没有把 file_hash 一起 select 回来（只能靠先查后删，容易与真实删除集不一致）`,
    )
    c.ok(s.includes(".is('deleted_at', null)"), `${label}：删除条件缺 deleted_at is null（历史软删行会被二次释放）`)
    c.ok(
      !/hashes\s*=\s*Array\.from\(\s*new Set\(\(\(pending/.test(s),
      `${label}：又退回「先查 pending 再删」的旧写法`,
    )
  }
  // memory 不参与引用计数：memory_media 没有 file_hash 列，必须写明而不是静默
  // （注释在 codeOnly 里会被剥掉，这里读原文）
  c.ok(
    read('src/memory/memory.service.ts').includes('没有 `file_hash`'),
    'memory：未说明为何不释放 blob 引用（memory_media 无 file_hash）',
  )
})

m.test('C4 0044 迁移提供清理函数，宽限期内外规则分明', async (c) => {
  const p = path.join(ROOT, 'migrations/0044_purge_soft_deleted.sql')
  c.ok(fs.existsSync(p), '缺迁移 0044_purge_soft_deleted.sql')
  const s = fs.readFileSync(p, 'utf8')
  for (const token of [
    'gk_purge_soft_deleted',
    'p_grace_days',
    'p_dry_run',
    // 宽限期内才收集指纹（= 才释放）：写宽限期外也释放，会把旧任务已减到 0 的行再减一次
    'deleted_at >= $1',
    'v_cutoff',
    'perform public.gk_blob_release_many(v_hashes)',
    "to_regclass('public.' || t)",
    'get diagnostics v_n = row_count',
  ]) {
    c.ok(s.includes(token), `0044 缺 ${token}`)
  }
  // 六张软删表必须都在清理清单里
  for (const t of [
    'timeline_items',
    'library_docs',
    'documents',
    'memories',
    'library_folders',
    'document_folders',
  ]) {
    c.ok(s.includes(`'${t}'`), `0044 的清理清单漏了 ${t}`)
  }
  // 释放必须在删行之前（顺序写反 = 行删了引用没释放，文件永泄漏）
  const relIdx = s.indexOf('perform public.gk_blob_release_many(v_hashes)')
  const delIdx = s.indexOf("execute format('delete from public.%I where deleted_at is not null', t)")
  c.ok(relIdx > 0 && delIdx > relIdx, '0044：释放引用必须在删行之前')
  // 宽限期内才释放：条件写错就会对着已被旧任务减到 0 的行再减一次
  c.ok(s.includes('宽限期外的一律**只删行、不释放**'), '0044：宽限期规则说明被删（后人很容易改错）')
})

m.test('C5 每日清理改走 SQL 函数，不再逐日重复减引用', async (c) => {
  const s = codeOnly(read('src/maintenance/maintenance.service.ts'))
  c.ok(s.includes('purgeSoftDeleted'), '维护服务缺 purgeSoftDeleted')
  c.ok(s.includes("rpc('gk_purge_soft_deleted'"), '维护服务没调用 gk_purge_soft_deleted')
  c.ok(!s.includes('releaseSoftDeleted'), '旧的 releaseSoftDeleted 仍在（会每天重复减引用）')
  c.ok(!s.includes('SOFT_DELETE_GRACE_MS'), '旧的 7 天毫秒常量残留')
  c.ok(s.includes('p_dry_run: this.dryRun'), 'dry-run 开关没接到清理上')
})

m.test('C6 备份前清理：排在快照事务之前且失败不阻断', async (c) => {
  const s = read('scripts/db-backup.mjs')
  const purgeIdx = s.indexOf('gk_purge_soft_deleted')
  const beginIdx = s.indexOf("begin isolation level repeatable read read only")
  c.ok(purgeIdx > 0, 'db-backup 没有在备份前调用清理函数')
  c.ok(beginIdx > 0, 'db-backup 的快照事务不见了')
  c.ok(purgeIdx < beginIdx, '清理必须在 begin（REPEATABLE READ）之前，否则写不进只读快照事务')
  c.ok(s.includes("flag('no-purge')"), '缺 --no-purge 排障开关')
  const seg = s.slice(purgeIdx, s.indexOf('begin isolation level repeatable read read only'))
  c.ok(/catch\s*\(e\)/.test(seg), '清理调用没有 try/catch（一次权限不足就会让整次备份失败）')
  c.ok(seg.includes('备份照常进行'), '清理失败必须只告警、不能阻断备份')
})

m.test('C7 CLI 默认 dry-run，只有 --apply 才真删', async (c) => {
  const p = path.join(SERVER, 'scripts/purge-soft-deleted.mjs')
  c.ok(fs.existsSync(p), '缺 purge-soft-deleted.mjs')
  const s = fs.readFileSync(p, 'utf8')
  c.ok(s.includes("const APPLY = flag('apply')"), 'CLI 缺 --apply 开关')
  c.ok(s.includes('!APPLY'), 'CLI 没有把「未显式 --apply」映射成 dry-run')
  c.ok(s.includes("'--grace-days'") || s.includes("opt('grace-days'"), 'CLI 缺 --grace-days')
})

m.test('C8 回收站概念已清除（无 restore、无命中软删就恢复）', async (c) => {
  for (const { file, label } of REMOVE_PATHS.slice(0, 3)) {
    const s = codeOnly(read(file))
    c.ok(!/async restore\s*\(/.test(s), `${label}：仍保留 restore()（项目已无回收站）`)
    c.ok(!/deleted_at:\s*null/.test(s), `${label}：仍有把 deleted_at 清空的恢复写法`)
  }
  for (const { file, label } of [
    { file: 'src/timeline/timeline.service.ts', label: 'timeline' },
    { file: 'src/library/library.service.ts', label: 'library' },
  ]) {
    const s = codeOnly(read(file))
    const seg = s.slice(s.indexOf('async findByHash('), s.indexOf('async findByHash(') + 1200)
    c.ok(seg.includes(".is('deleted_at', null)"), `${label}：findByHash 未过滤软删行，可能命中待清理的残留`)
  }
  const up = codeOnly(read('src/upload/upload.controller.ts'))
  c.ok(!/timelineService\.restore|libraryService\.restore/.test(up), '上传入口仍在调用 restore()')
  c.ok(up.includes('restored: false'), '上传接口的 restored 字段应恒为 false（D-156）')
})

m.test('C9 0045 把清理函数改成 security definer（备份角色无 DELETE 权限）', async (c) => {
  const p = path.join(ROOT, 'migrations/0045_purge_security_definer.sql')
  c.ok(fs.existsSync(p), '缺迁移 0045_purge_security_definer.sql')
  const s = fs.readFileSync(p, 'utf8')
  // 生产实测 gk_backup: EXECUTE=true 但 timeline_items/memories 的 DELETE=false。
  // 不解决它，db-backup 里那段 try/catch 会把「清理静默跳过」伪装成正常。
  c.ok(/security definer/i.test(s), '0045 没把函数改成 security definer')
  c.ok(/set search_path\s*=\s*public,\s*pg_temp/i.test(s), 'security definer 必须锁 search_path（否则可被同名表劫持）')
  c.ok(/revoke all on function[\s\S]{0,80}?from public/i.test(s), 'definer 函数必须 revoke 掉 PUBLIC 的默认执行权')
  for (const role of ['gk_owner', 'gk_backup', 'service_role']) {
    c.ok(s.includes(`'${role}'`), `0045 授权清单漏了 ${role}`)
  }
  c.ok(/pg_roles where rolname/.test(s), '0045 缺角色存在性守卫（开发库没有这批自建角色会整支失败）')
})

m.test('C10 备份脚本的清理不能静默降级成「看着跑了其实没跑」', async (c) => {
  const s = read('scripts/db-backup.mjs')
  const seg = s.slice(s.indexOf('gk_purge_soft_deleted'), s.indexOf("begin isolation level repeatable read read only"))
  // 失败必须留下可辨认的告警行（含「跳过」字样），否则权限不足会以"日志正常"的形态潜伏
  c.ok(/⚠️[\s\S]{0,80}跳过/.test(seg), '清理失败时的告警文案丢了对「跳过」的明示')
  // 成功的三种结果都要有日志：dry-run / 有残留 / 无残留
  c.ok(seg.includes('dry-run 未执行'), '没覆盖 --purge-dry-run 的日志分支')
  c.ok(seg.includes('无残留'), '没覆盖「无残留」的日志分支')
})

export default m
