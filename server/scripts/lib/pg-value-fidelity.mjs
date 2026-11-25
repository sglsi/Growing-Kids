/**
 * 🔴 备份值保真（2026-11-25，D-154 实测发现的两个数据损坏点）
 *
 * 目标：让「库读出 → JSON 序列化 → 写入 .gkbk → 灌回库」在**所有 PG 类型上无损**。
 * 备份的价值等于「恢复出来的东西和原来一模一样」，值不保真就是假备份。
 *
 * 实测确认的两个坑（探针见 docs/reports/数据库-备份值保真与派生表重建-RTO-20261125.md）：
 *
 * ① `date`（OID 1082）
 *    node-pg 默认把 date 解析成 **JS Date**（按进程本地时区构造 00:00）。
 *    本机 TZ=+08，`date '2026-11-21'` 读出来是 `2026-11-20T16:00:00.000Z`，
 *    序列化进备份文件后，灌回时 PG（TimeZone=Asia/Shanghai）按 UTC 时刻截日期
 *    ⇒ 变成 `2026-11-20`，**每次备份→恢复都整体少一天**。
 *    实测：`review_events.due_on` 因此与备份内容对不上。
 *    ⇒ 保持 PG 原始文本 `'YYYY-MM-DD'`，往返无损。
 *
 * ② `jsonb` 里的数组
 *    node-pg 的 prepareValue 会把 **JS Array** 当成 **PostgreSQL 数组字面量**
 *    （`{a,b}`）传给服务端，而不是 JSON：
 *      - `[]`      → 服务端收到 `{}` ⇒ **静默变成空对象**（不报错！）
 *      - `["a"]`   → 服务端收到 `{"a"}` ⇒ 报 22P02 `invalid input syntax for type json`
 *    实测：`questions.question_image_keys`（jsonb，默认 `'[]'`）在恢复后由 `[]` 变 `{}`，
 *    行数不变、内容变了 ⇒ 逐表摘要比对失败。若有非空字符串数组，恢复会直接中断。
 *    ⇒ 数组/普通对象一律先 JSON.stringify 再作为参数传。
 *
 * ⚠️ 用了本模块的时间/日期表示后，**旧备份文件（date 存成 UTC ISO）的比对会判不一致**，
 *    因为它文件里存的日期本身就已经偏了一天。旧文件仍可恢复（数据能进库），
 *    只是那份 date 值已经是错的——这是旧版本留下的既成事实，不是新代码的问题。
 */
import pg from 'pg'

let installed = false

/** 必须在建立连接/查询之前调用一次；重复调用无副作用。 */
export function installBackupTypeParsers() {
  if (installed) return
  installed = true
  // date：保留 PG 文本，避免 JS Date 的时区往返偏移
  pg.types.setTypeParser(1082, (v) => v)
}

/**
 * 参数归一化：把「从备份文件 parse 出来的值」安全地交给 pg。
 *
 * ⚠️ 必须按**列的真实类型**区分，不能只看 JS 类型：
 *   - `jsonb` / `json` 列：数组必须显式 JSON.stringify。直传 JS 数组会被 node-pg
 *     按 PG 数组字面量编码（`{a,b}`），`[]` 静默变 `{}`、非空数组直接 22P02。
 *   - **PG 原生数组列**（`text[]`、`int[]`…，data_type='ARRAY'）：恰恰相反，
 *     必须交给 node-pg 走数组字面量编码，JSON 化反而报
 *     `malformed array literal: "[...]"`（2026-11-25 首次修 jsonb 时踩到）。
 *   - Buffer（bytea）与 Date 保持 pg 默认处理。
 *
 * @param {unknown} v        备份文件里 parse 出来的值
 * @param {string} [dataType] information_schema.columns.data_type（'jsonb' | 'ARRAY' | …）
 */
export function pgValue(v, dataType) {
  if (v === undefined || v === null) return null
  if (Buffer.isBuffer(v)) return v
  if (v instanceof Date) return v
  if (typeof v !== 'object') return v
  // 只有 JSON 类列需要显式序列化；原生数组列必须原样交给 node-pg
  if (dataType === 'jsonb' || dataType === 'json') return JSON.stringify(v)
  return v
}
