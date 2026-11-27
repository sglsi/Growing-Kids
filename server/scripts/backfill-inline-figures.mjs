/**
 * 存量题目「元素级切图」补跑脚本（通用，手动触发，不进定时任务）
 *
 * 背景（D-155 / 2026-11-26）：
 *   D-155 上线前入库的题目只有整题裁块（question_images），题干没有 [图N] 锚点，
 *   也从未切过元素级图形。本脚本把这些存量题里的**图形块**切出来，
 *   存入 content.question_inline_figures，供将来出卷/人工切档使用。
 *
 * 🔴 安全契约（思傅 2026-11-26 拍板「只存图不改文字」）：
 *   - **绝不改题干文字**：content.question / answer / solution / wrong_answer / raw_ocr_text
 *     一律原样保留，不插 [图N]、不覆盖校对结果。
 *   - 只写两个字段：content.question_inline_figures（切出的图形）、content.figure_mode。
 *   - 🔴 figure_mode 绝不能写 'inline'！因为存量题题干没有 [图N] 锚点，
 *     显式 inline 档会让出卷 withStem=true/withWhole=false ⇒ 题干输出纯文字、inline 图无处插
 *     ⇒ 整题图又不进卷 ⇒ **题目丢图**。所以：
 *       · 切出图的题 figure_mode 写 'whole'（整题图照常出卷，inline 图仅作数据预留）
 *       · 无图形块写 'none'；定位不可靠写 'whole'
 *     将来用户若要用内联图，需在详情页手动切档并补 [图N]（P2 人工兜底链）。
 *   - 🟢 前端兜底（D-158）：`questionRichHtml()` 会把「没被 [图N] 消费掉的图」按 slot 升序
 *     追加到题干预览末尾 ⇒ 存量题没有锚点也能看到切出的图。**不要**为了显示效果去改题干。
 *   - fail-closed：OCR 失败 / 定位不可靠 / 裁图失败 ⇒ 跳过，不写半截数据。
 *   - 幂等：已有真实 inline 图（数组非空）的题跳过，可反复执行。
 *   - --user-id 必填（隔离红线）；**默认 DRY-RUN，必须显式 --apply 才写库**。
 *
 * 规则同源：planFigureInline 从 src/shared/figure-inline-layout.ts 用 tsc 单编加载，
 * 不重写图形判据（标签白名单 / fail-closed / 插入位置判定全在真相源）。
 * 服务复用：StorageService/BlobService/IngestService 直接 require dist（生产已编译产物）。
 *
 * 用法（生产机 /opt/gk/server 下，需先 source .env.migrate 拿 DATABASE_URL）：
 *   sudo -u gk -H bash -c 'set -a; . /opt/gk/server/.env.migrate; set +a; \
 *     cd /opt/gk/server && node scripts/backfill-inline-figures.mjs --user-id <uid> --apply --limit 30'
 */
import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')          // server/
const REPO = path.resolve(ROOT, '..')               // repo root
const TMP = path.join(ROOT, '.tmp', 'backfill-figure-compile')

const DIST = path.join(ROOT, 'dist')
const { loadEnv, getSupabaseClient } = require(path.join(DIST, 'storage/database/supabase-client.js'))
const { StorageService } = require(path.join(DIST, 'storage/storage.service.js'))
const { BlobService } = require(path.join(DIST, 'storage/blob.service.js'))
const { IngestService } = require(path.join(DIST, 'storage/ingest.service.js'))
const sharp = require(path.join(ROOT, 'node_modules/sharp'))

function parseArgs() {
  const argv = process.argv.slice(2)
  const get = (name) => {
    const i = argv.indexOf(`--${name}`)
    return i >= 0 && argv[i + 1] ? argv[i + 1] : null
  }
  return {
    userId: get('user-id') || '',
    apply: argv.includes('--apply'),
    limit: Number(get('limit') || 30),
    onlyId: get('only-id'),
    // 🔴 默认只处理「用户能看到的」条目（deleted_at IS NULL）。
    // 软删条目在回收站里、列表不展示，补跑它们等于白跑并污染回收站；必须显式 --include-deleted 才纳入。
    includeDeleted: argv.includes('--include-deleted'),
    // 🔴 --force：已有 inline 图也重裁。
    //    为什么需要（2026-11-26 思傅实拍）：切图算法修好后（槽位顺序、图注并入），
    //    存量题里那些「已切过但切错」的图必须重切，否则幂等分支会把它们永远跳过。
    force: argv.includes('--force'),
    // --ids a,b,c：只处理指定题目（体检清单点名的题）。
    // 给了 --ids 就不再要求 --user-id；更新语句仍按该行自己的 user_id 收口（隔离红线不破）。
    ids: (get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean),
  }
}

let planner = null
function loadPlanner() {
  if (planner) return planner
  const out = path.join(TMP, 'figure-inline-layout.js')
  const srcTs = path.join(REPO, 'server/src/shared/figure-inline-layout.ts')
  const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
  // 优先从本轮源码单编（规则真相源）；生产 dist 未含该模块时，用随脚本带去的预编译 JS。
  if (fs.existsSync(srcTs) && fs.existsSync(tsc)) {
    fs.mkdirSync(TMP, { recursive: true })
    execFileSync(
      process.execPath,
      [
        tsc,
        'server/src/shared/figure-inline-layout.ts',
        '--outDir', TMP,
        '--module', 'commonjs',
        '--target', 'es2019',
        '--skipLibCheck',
        '--lib', 'es2019,dom',
      ],
      { cwd: REPO, stdio: 'pipe', encoding: 'utf8' },
    )
  } else if (!fs.existsSync(out)) {
    throw new Error(`规则模块缺失：源码与预编译 JS 都不存在（${out}）`)
  }
  planner = require(out)
  return planner
}

/** 与 ocr.service.ts 的 ppsv3ToLocal 同源转换（只取图形规划需要的三样） */
function ppsv3ToLayout(d) {
  const regions = (d?.text_regions ?? [])
    .filter((t) => (t?.text || '').trim().length > 0)
    .map((t) => {
      const box = Array.isArray(t.box) ? t.box : null
      if (!box || box.length < 4) return null
      const x0 = Math.min(box[0], box[2])
      const y0 = Math.min(box[1], box[3])
      const x1 = Math.max(box[0], box[2])
      const y1 = Math.max(box[1], box[3])
      return { text: t.text, box: [x0, y0, x1, y1] }
    })
    .filter(Boolean)
  const rawText = regions.map((x) => x.text).join('\n')
  const layout = (d?.blocks ?? []).map((b) => ({
    type: b.label ?? 'text',
    box: Array.isArray(b.bbox) && b.bbox.length >= 4 ? b.bbox : [0, 0, 0, 0],
    text: b.content ?? '',
  }))
  return { rawText, regions, layout }
}

async function ocrSidecar(imageBase64, sidecarUrl) {
  const res = await fetch(`${sidecarUrl}/ppsv3`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image_base64: imageBase64, return_image: false }),
    signal: AbortSignal.timeout(180_000),
  })
  if (!res.ok) return null
  const data = await res.json()
  if (!data || !Array.isArray(data.blocks)) return null
  return data
}

async function main() {
  loadEnv()
  const args = parseArgs()
  if (!args.userId && !args.ids.length) {
    console.error('[backfill-fig] 必须指定 --user-id 或 --ids（隔离红线）')
    process.exit(1)
  }
  const { planFigureInline } = loadPlanner()
  const storage = new StorageService()
  const blobs = new BlobService()
  const ingest = new IngestService(storage, blobs)
  const client = getSupabaseClient()
  const sidecarUrl = process.env.PPSV3_URL || 'http://127.0.0.1:9301'

  console.log(
    `[backfill-fig] user=${args.userId ? args.userId.slice(0, 8) : '(按 --ids)'} limit=${args.limit} ` +
      `ids=${args.ids.length || '-'} onlyId=${args.onlyId?.slice(0, 8) || '-'} ` +
      `force=${args.force ? 'Y(重裁)' : 'N'} ` +
      `scope=${args.includeDeleted ? '含软删' : '仅有效(排除回收站)'} ` +
      `${args.apply ? '【真实写入】' : '【DRY-RUN 不改数据】'}`,
  )

  let q = client
    .from('timeline_items')
    // user_id 一并取回：--ids 模式下按每行自己的 user_id 收口更新（隔离红线不破）
    // file_key 一并取回：kind=image（图片资料）没有 content.question_images，图在列上
    .select('id, user_id, kind, file_key, content, updated_at, deleted_at')
    // 🔴 kind 必须两种都收（2026-11-27 思傅实拍）：用户「上传整页照片 → 识别 → 存为图片」
    //    的条目是 kind=image，图片在 file_key 列、题干写在 content.question 里。
    //    只筛 kind=question ⇒ 这类题的图形**从来没被切过**（生产实测 47 条 kind=image
    //    里 0 条有 figure_mode，三河口 / 休闲广场 / 周长之和都是这种）。
    .in('kind', ['question', 'image'])
    .order('created_at', { ascending: true })
  if (args.ids.length) {
    q = q.in('id', args.ids).limit(args.ids.length)
  } else {
    q = q.eq('user_id', args.userId).limit(args.limit)
  }
  // 默认排除软删（回收站）：deleted_at IS NULL 是列表可见性的唯一判据
  if (!args.includeDeleted) q = q.is('deleted_at', null)
  if (args.onlyId) q = q.eq('id', args.onlyId)

  const { data: rows, error } = await q
  if (error) {
    console.error('[backfill-fig] 查询失败', error.message)
    process.exit(1)
  }

  const stat = { total: 0, skipped: 0, inline: 0, none: 0, whole: 0, failed: 0 }
  for (const row of rows || []) {
    stat.total += 1
    const content = (row.content || {}) || {}
    const id = row.id

    // 幂等：已有真实 inline 图跳过（--force 时重裁，用于算法修复后的存量返工）
    const existing = content.question_inline_figures
    if (Array.isArray(existing) && existing.length > 0 && !args.force) {
      stat.skipped += 1
      console.log(`[skip] ${id.slice(0, 8)} 已有 ${existing.length} 张 inline 图（--force 可重裁）`)
      continue
    }

    // 整题图：kind=question 在 content.question_images；kind=image 没有 content，
    // 原图就在 file_key 列（同为 blobs/xx/<hash>/display.webp 形态，读法与之一致）。
    const imgKeys = Array.isArray(content.question_images) && content.question_images.length
      ? content.question_images
      : (row.file_key ? [row.file_key] : [])
    if (!imgKeys.length) {
      stat.skipped += 1
      console.log(`[skip] ${id.slice(0, 8)} 无整题图`)
      continue
    }
    // 图片资料没有题干时切图无从判断位置（planner 只会回 whole-no-region），
    // 写档位也没有意义 —— 直接跳过，别刷一堆假进度。
    if (row.kind === 'image' && !String(content.question || '').trim()) {
      stat.skipped += 1
      console.log(`[skip] ${id.slice(0, 8)} 图片资料尚未识别题干`)
      continue
    }

    try {
      // 优先整题「原图」（分辨率最高、bbox 与侧车坐标一致），回退 display
      const displayKey = String(imgKeys[0])
      const dir = path.posix.dirname(displayKey)
      let srcKey = displayKey
      for (const ext of ['png', 'jpg', 'jpeg', 'webp']) {
        const cand = path.posix.join(dir, `original.${ext}`)
        const buf = await storage.readLocalObject(cand)
        if (buf) { srcKey = cand; break }
      }
      const imgBuf = await storage.readLocalObject(srcKey)
      if (!imgBuf) {
        stat.failed += 1
        console.warn(`[fail] ${id.slice(0, 8)} 读图失败 key=${srcKey}`)
        continue
      }

      const m = await sharp(imgBuf).metadata()
      const cropW = Number(m.width) || 0
      const cropH = Number(m.height) || 0
      if (!cropW || !cropH) {
        stat.failed += 1
        console.warn(`[fail] ${id.slice(0, 8)} 图尺寸无效`)
        continue
      }

      const ocr = await ocrSidecar(imgBuf.toString('base64'), sidecarUrl)
      if (!ocr) {
        stat.failed += 1
        console.warn(`[fail] ${id.slice(0, 8)} OCR 侧车无结果`)
        continue
      }
      const { rawText, regions, layout } = ppsv3ToLayout(ocr)

      const plan = planFigureInline({
        rawText,
        textRegions: regions,
        layoutBlocks: layout,
        cropW,
        cropH,
      })

      const figCount = layout.filter((b) => /^(image|figure|chart)$/i.test(b.type)).length

      if (plan.figureMode !== 'inline' || !plan.figures.length) {
        // none = 无图形块（纯文字题）；whole = 定位不可靠（fail-closed）
        //
        // 🔴 分块题兜底（2026-11-26 实拍：数学 11-18 第8题「雁塔晨钟」）：
        //   一道题被切成「文字块 + 图块」两张整题图时，文字块自己确实没有图形块，
        //   planner 判 none ⇒ 出卷只出文字 ⇒ 那张几何图**再也看不到**。
        //   判据：整题图 ≥2 张（说明题被拆成多块，其中一块就是图）⇒ 降 whole 保图。
        const imgCount = Array.isArray(content.question_images) ? content.question_images.length : 0
        const nextMode =
          plan.figureMode === 'none' ? (imgCount >= 2 ? 'whole' : 'none') : 'whole'
        stat[nextMode] = (stat[nextMode] || 0) + 1
        console.log(
          `[${plan.figureMode}${nextMode !== plan.figureMode ? `→${nextMode}` : ''}] ` +
            `${id.slice(0, 8)} ${plan.reason} blocks=${figCount} imgs=${imgCount}`,
        )
        if (args.apply) {
          const patch = { ...content, figure_mode: nextMode }
          const { error: upErr } = await client
            .from('timeline_items')
            .update({ content: patch, updated_at: new Date().toISOString() })
            .eq('id', id)
            .eq('user_id', row.user_id)
            .select('id')
          if (upErr) {
            stat.failed += 1
            console.warn(`[fail] ${id.slice(0, 8)} 写回失败 ${upErr.message}`)
          }
        }
        continue
      }

      // inline：裁出每个图形块（图形本体 + 图注），ingest 入库
      const built = []
      let cropFailed = false
      for (const f of plan.figures) {
        try {
          const figBuf = await sharp(imgBuf)
            .extract({ left: f.box[0], top: f.box[1], width: f.width, height: f.height })
            .png()
            .toBuffer()
          const ing = await ingest.ingest(figBuf, 'image/png')
          // 🔴 落盘回读校验（2026-11-26 实拍：生产有一张 inline 图的 blob 登记在、
          //    目录却不存在，用户看到的是裂图）。ingest 返回 key 不代表文件真能读出来，
          //    这里必须读回一次；读不到就整题跳过，绝不写半截数据。
          const back = await storage.readLocalObject(ing.key)
          // 仅 local 驱动校验（其它驱动 readLocalObject 恒返回 null）
          if (String(process.env.STORAGE_DRIVER || 'local') === 'local' && (!back || back.length === 0)) {
            throw new Error(`落盘校验失败（读不到 ${ing.key}）`)
          }
          built.push({ slot: f.slot, file_key: ing.key, width: f.width, height: f.height, kind: 'figure' })
        } catch (e) {
          cropFailed = true
          console.warn(`[fail] ${id.slice(0, 8)} 裁图失败 slot=${f.slot}: ${e.message}`)
          break
        }
      }
      if (cropFailed || built.length !== plan.figures.length) {
        stat.failed += 1
        console.warn(`[fail] ${id.slice(0, 8)} 裁图不完整，整题跳过（不写半截）`)
        continue
      }

      stat.inline += 1
      const boxes = plan.figures.map((f) => f.box.join(',')).join(' | ')
      console.log(
        `[cut→whole] ${id.slice(0, 8)} 切出 ${built.length} 张图(预留) 出卷档=whole ` +
          `slots=${built.map((b) => b.slot).join(',')} src=${path.posix.basename(srcKey)} ` +
          `boxes=${boxes} keys=${built.map((b) => b.file_key).join(',')}`,
      )
      if (args.apply) {
        // 🔴 不碰题干文字（D-155 安全契约：只存图不改文字）。
        //    2026-11-27 曾试过「末尾追加 [图N] 锚点」来解决「切了却看不到」，
        //    结果把 2 道空题干题写成了纯 `[图1]`（凭空造文字）、另外 9 道被塞进
        //    用户校对过的题干里 —— 已全部撤销（备份 /tmp/gk-anchor-before-20261127.jsonl）。
        //    正确解法在前端：`questionRichHtml()` 会把「没被 [图N] 消费掉的图」按 slot
        //    顺序追加到预览末尾，前端自己兜，数据一个字都不动。
        // figure_mode 仍保持 whole：出卷继续用整题原图（老题题干是 OCR 抄的，
        //    直接切 inline 出卷质量反而更差）。inline 图只服务详情页预览。
        const patch = { ...content, question_inline_figures: built, figure_mode: 'whole' }
        const { data: updated, error: upErr } = await client
          .from('timeline_items')
          .update({ content: patch, updated_at: new Date().toISOString() })
          .eq('id', id)
          .eq('user_id', row.user_id)
          .select('id')
        if (upErr || !(updated || []).length) {
          stat.failed += 1
          console.warn(`[fail] ${id.slice(0, 8)} 写回失败 ${upErr?.message || '0 行'}`)
        }
      }
    } catch (e) {
      stat.failed += 1
      console.warn(`[fail] ${id.slice(0, 8)} 异常 ${e.message}`)
    }
  }

  console.log(
    `[backfill-fig] 完成 total=${stat.total} inline=${stat.inline} none=${stat.none} ` +
      `whole=${stat.whole} skipped=${stat.skipped} failed=${stat.failed} ${args.apply ? '' : '(DRY-RUN)'}`,
  )
  void blobs
}

main().catch((e) => {
  console.error('[backfill-fig] 致命错误', e)
  process.exit(1)
})
