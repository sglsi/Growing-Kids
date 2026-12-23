// 模块 152：P-079 / D-202 入口分辨率归一（方案 B）——取原图 → 一次性压到 1600 → 单一副本
//
// ── 为什么有这个模块 ──────────────────────────────────────────────────────
// D-201 已证明「自动调正后文字变模糊」不是超分，而是**源太小**（那次输入 400×330 是缩略图）。
// 但 400×330 只是「回溯档」；识别页的常规入口其实是 `chooseMedia` 的**默认压缩档**
// （真机整页实测 ≈828×1061，A4 满幅约 100dpi）。几何纠偏只重采样、不放大 ⇒
// 828 宽的源摆正后还是 828 宽，屏上必然拉伸。
//
// 思傅 2026-12-02 拍板 **方案 B**（P-078 §四）：入口取原图 → 立刻压到 1600 →
// 预览 / 几何动作 / OCR / 保存**共用这一份副本**。选 B 而不是 C 的理由是零坐标分裂：
// OCR 框与展示图同尺度，`manual_regions` / `crop_box` 归一化坐标不会错位。
//
// 1600 这个数不是拍的：服务端 `IMAGE_POLICY.displayMaxEdge = 1600`，入库的 display 档
// 就是 1600 —— 入口 1600 = 库里展示档同尺寸 ⇒ 上传时不会被二次降采样，编辑底图与
// 日后从库里打开的那张**像素级同尺度**。
//
// 本模块锁四件事：
//   A 入口 `chooseMedia` 必须显式 `sizeType: ['original']`，且编辑器拿到的是归一后的路径
//   B `normalizeEntryImage` 真跑：只缩不放 / 失败回退 / 忽略 compressedWidth 的机型也兜住
//   C 入口上限 = 服务端 display 档上限（1600），且上传侧 2400 不会把它压回去
//   D 文档在场（提案 P-079 + 台账 D-202）
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
// 这里锁的是**代码契约 + 纯函数真跑**（Taro 用桩替换）。⛔ 不得据 M152 通过宣称
// 「真机已不糊」或「OCR 耗时可接受」：两者都要真机测（识别耗时 / 保存体积）。
// 多选页面图（`addBoardPages`）走的是另一条轨（不经过编辑器），本轮未改，另立项。

import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import { Module } from '../lib/harness.mjs'

const m = new Module('M152', 'P-079 入口分辨率归一（方案 B）：原图 → 1600 → 单一副本')

const ROOT = path.resolve(process.cwd(), '..')
const OUT = path.join(process.cwd(), '.tmp', 'verify-152')

const FE_ENTRY = 'src/lib/image-entry.ts'
const FE_RECOGNIZE = 'src/pages/recognize/index.tsx'
const FE_UPLOAD = 'src/services/api.ts'
const BE_PIPELINE = 'server/src/storage/image-pipeline.ts'
const DECISION = 'docs/design/method/decision-log.md'
const PROPOSAL = 'docs/design/method/proposals/P-079-入口分辨率归一-原图收口到1600单一副本.md'

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** 剥掉整行注释，避免负向断言被「⛔ 不要写成 xxx」这类说明文字自己判红 */
const stripComments = (src) =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('*/'))
    })
    .join('\n')

/**
 * 现场转译 `src/lib/image-entry.ts` 成 CJS 真跑。
 *
 * 该模块顶部 `import Taro` 与 `import { isRemoteImageUrl }`（`@/` 别名）在 Node 里
 * 都解析不了 ⇒ 把这两处 require 换成 `globalThis` 上的桩，其余逻辑（比例计算 / 只缩不放 /
 * 失败回退 / 复量尺寸）全部走真实代码，不做「把逻辑抄一遍」的假测试。
 */
function loadEntryModule(taroStub) {
  const ts = createRequire(path.join(ROOT, 'package.json'))('typescript')
  let js = ts.transpileModule(read(FE_ENTRY), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText
  js = js
    .replace(/require\("@tarojs\/taro"\)/g, 'globalThis.__TARO_STUB__')
    .replace(/require\("@\/utils\/url"\)/g, 'globalThis.__URL_STUB__')
    .replace(/require\("@\/lib\/image-measure"\)/g, 'globalThis.__MEASURE_STUB__')
  // TS 的 `import Taro from …` 在 CJS 下编译成 `taro_1.default.xxx`
  // ⇒ 桩必须自带 default 指向自己，否则 getImageInfo 是 undefined 直接抛
  globalThis.__TARO_STUB__ = Object.assign(taroStub, { default: taroStub })
  globalThis.__URL_STUB__ = {
    isRemoteImageUrl: (p) => /^https?:\/\//i.test(p) && !/^http:\/\/tmp\//i.test(p),
  }
  // D-229：image-entry 经 tryMeasureImageSize 量尺寸（webp 兼容）；测试桩转调 taro stub
  globalThis.__MEASURE_STUB__ = {
    tryMeasureImageSize: async (src) => {
      try {
        const info = await taroStub.getImageInfo({ src })
        const width = Number(info?.width) || 0
        const height = Number(info?.height) || 0
        return width > 0 && height > 0 ? { width, height } : null
      } catch {
        return null
      }
    },
  }
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, `image-entry-${Date.now()}-${Math.random().toString(36).slice(2)}.cjs`)
  fs.writeFileSync(file, js)
  return createRequire(path.join(ROOT, 'package.json'))(file)
}

/** 桩：可配置「原图尺寸」「压缩产物尺寸」「是否抛错」「是否忽略 compressedWidth」 */
function makeTaro(spec) {
  spec.sizes = spec.sizes || {}
  const calls = { compress: [], info: [] }
  return {
    calls,
    getImageInfo: async ({ src }) => {
      calls.info.push(src)
      if (spec.infoThrows?.(src)) throw new Error('not an image')
      const size = spec.sizes?.[src] || spec.defaultSize
      if (!size) throw new Error('unknown src')
      return { width: size[0], height: size[1] }
    },
    compressImage: async (opt) => {
      calls.compress.push(opt)
      if (spec.compressThrows) throw new Error('compress failed')
      const srcSize = spec.sizes?.[opt.src] || spec.defaultSize || [0, 0]
      const ratio = Math.min(1, Number(opt.compressedWidth) / Math.max(1, srcSize[0]))
      // ignoreResize：模拟「传了 compressedWidth 但机型不生效」——产物仍按源尺寸返回
      const out = spec.ignoreResize
        ? ['out-ignored', srcSize[0], srcSize[1]]
        : ['out', Number(opt.compressedWidth), Number(opt.compressedHeight) || Math.round(srcSize[1] * ratio)]
      spec.sizes[out[0]] = [out[1], out[2]]
      return { tempFilePath: out[0] }
    },
  }
}

m.test('A 入口必须取原图，并把归一后的路径交给编辑器', (c) => {
  const page = read(FE_RECOGNIZE)
  const pick = page.slice(page.indexOf('const chooseImage = async'), page.indexOf('const openEditorWithAction'))
  c.ok(pick.length > 0, '识别页须能找到 chooseImage（选图入口）')

  c.ok(/sizeType:\s*\[\s*'original'\s*\]/.test(pick), "入口 chooseMedia 必须显式 sizeType: ['original']")
  // D-310：归一执行下沉到共享选图模块（lib/image-pick）；识别页只声明 normalize:'entry1600'
  const picker = read('src/lib/image-pick.ts')
  c.ok(/normalize:\s*'entry1600'/.test(pick), '入口必须声明 normalize: entry1600（取原图后一次性压到 1600）')
  c.ok(/normalizeEntryImage\(f\.tempFilePath, ENTRY_MAX_SIDE/.test(picker) && /path: entry\.path/.test(picker),
    '共享选图模块须调用 normalizeEntryImage 归一并把归一后的 path 交给业务')
  c.ok(/setEditor\(\{\s*slot,\s*src:\s*entry\.path\s*\}\)/.test(pick), '编辑器拿到的必须是归一后的 entry.path')

  const bare = stripComments(pick)
  c.ok(
    !/setEditor\(\{\s*slot,\s*src:\s*res\.tempFiles\[0\]\.tempFilePath\s*\}\)/.test(bare),
    '⛔ 不得再把 chooseMedia 的原始 tempFilePath 直接交给编辑器（那就是默认压缩档）',
  )
})

m.test('B normalizeEntryImage 真跑：只缩不放 / 失败回退 / 机型忽略尺寸也兜住', async (c) => {
  // B1 大图 → 压到 1600
  {
    const taro = makeTaro({ defaultSize: [3024, 4032] })
    const E = loadEntryModule(taro)
    c.eq(E.ENTRY_MAX_SIDE, 1600, 'ENTRY_MAX_SIDE 须为 1600（与服务端 display 档对齐）')
    const r = await E.normalizeEntryImage('wxfile://tmp_big.jpg', undefined, 'test')
    c.eq(r.reason, 'compressed', '大图须走压缩分支')
    c.eq(r.resized, true, '大图 resized 须为 true')
    c.eq(r.srcLongSide, 4032, '须记录原长边')
    c.eq(r.outLongSide, 1600, '结果长边须正好 1600（只缩不放）')
    c.eq(taro.calls.compress.length, 1, '一次成功 ⇒ 只压一次（不要白白多压一轮）')
    const opt = taro.calls.compress[0]
    c.eq(opt.quality, 80, '常规质量 q80')
    c.eq(opt.compressedWidth, 1200, '纵横比须保持：4032→1600 ⇒ 3024→1200')
    c.eq(opt.compressedHeight, 1600, '高度按 1600 收口')
  }

  // B2 已够小 → 原样返回，零重编码
  {
    const taro = makeTaro({ defaultSize: [1200, 1600] })
    const E = loadEntryModule(taro)
    const r = await E.normalizeEntryImage('wxfile://tmp_ok.jpg', undefined, 'test')
    c.eq(r.reason, 'within-limit', '长边 ≤1600 须原样返回，不重编码')
    c.eq(r.resized, false, '不得标记 resized')
    c.eq(taro.calls.compress.length, 0, '不得调用 compressImage')
  }

  // B3 非图片 → 原样返回，交给上传链路的魔数判定
  {
    const taro = makeTaro({ defaultSize: [0, 0], infoThrows: () => true })
    const E = loadEntryModule(taro)
    const r = await E.normalizeEntryImage('wxfile://tmp_doc.pdf', undefined, 'test')
    c.eq(r.reason, 'not-image', 'getImageInfo 读不出 ⇒ not-image')
    c.eq(r.path, 'wxfile://tmp_doc.pdf', '非图片须原样返回')
  }

  // B4 压缩抛错 → 回退原图（压缩是优化，不能让选图彻底失败）
  {
    const taro = makeTaro({ defaultSize: [3024, 4032], compressThrows: true })
    const E = loadEntryModule(taro)
    const r = await E.normalizeEntryImage('wxfile://tmp_big.jpg', undefined, 'test')
    c.eq(r.reason, 'compress-failed', '压缩失败须如实记录原因')
    c.eq(r.path, 'wxfile://tmp_big.jpg', '失败须回退原路径')
    c.eq(r.resized, false, '失败不得标记 resized')
  }

  // B5 机型忽略 compressedWidth：两档质量都不达标 ⇒ 回退原图，不把大图当「已归一」
  {
    const taro = makeTaro({ defaultSize: [4000, 3000], ignoreResize: true })
    const E = loadEntryModule(taro)
    const r = await E.normalizeEntryImage('wxfile://tmp_ignore.jpg', undefined, 'test')
    c.eq(r.reason, 'compress-failed', '产物仍超上限 ⇒ 不能冒充成功')
    c.eq(r.path, 'wxfile://tmp_ignore.jpg', '须回退原路径，让上传链路的 2400 上限兜底')
    c.eq(taro.calls.compress.length, 2, '须试过两档质量（q80 → q65）后才判失败')
  }

  // B6 远端 URL（库内已有图）不动；开发者工具的 http://tmp/ 仍当本地文件
  {
    const taro = makeTaro({ defaultSize: [3024, 4032] })
    const E = loadEntryModule(taro)
    const r = await E.normalizeEntryImage('https://deep-root.cn/api/storage/files/blobs/aa/bb/display.webp')
    c.eq(r.reason, 'remote', '远端 URL 不得重新编码')
    c.eq(taro.calls.info.length, 0, '远端 URL 连 getImageInfo 都不该调')
  }
})

m.test('C 三道闸对齐：入口 1600 = 服务端 display 档；上传 2400 不会压回去', (c) => {
  const entry = read(FE_ENTRY)
  const capSrc = /ENTRY_MAX_SIDE\s*=\s*(\d+)/.exec(entry)
  c.ok(capSrc, '入口上限须是具名常量 ENTRY_MAX_SIDE')
  c.eq(Number(capSrc[1]), 1600, 'ENTRY_MAX_SIDE 须为 1600')

  const pipeline = read(BE_PIPELINE)
  const display = /displayMaxEdge:\s*(\d+)/.exec(pipeline)
  c.ok(display, '服务端须有 IMAGE_POLICY.displayMaxEdge')
  c.eq(Number(display[1]), 1600, '服务端 display 档须同为 1600（否则入库会二次降采样）')
  c.eq(Number(capSrc[1]), Number(display[1]), '入口上限必须与服务端 display 档同值')

  const up = /UPLOAD_MAX_SIDE\s*=\s*(\d+)/.exec(read(FE_UPLOAD))
  c.ok(up, '上传侧须有 UPLOAD_MAX_SIDE')
  c.ok(Number(up[1]) >= Number(capSrc[1]), 'UPLOAD_MAX_SIDE 必须 ≥ 入口上限，否则会被下一道压回去（只缩不放）')

  // 入口只压这一次：识别页不得再对同一张图做第二次 compressImage
  const page = stripComments(read(FE_RECOGNIZE))
  const pick = page.slice(page.indexOf('const chooseImage = async'), page.indexOf('const openEditorWithAction'))
  c.ok(!/compressImage\(/.test(pick), '⛔ 识别页入口不得再调 compressImage（归一只能有一次，否则二次编码）')
})

m.test('D 文档在场：提案 P-079 与台账 D-202', (c) => {
  c.ok(fs.existsSync(path.join(ROOT, PROPOSAL)), '须有提案 P-079')
  const prop = read(PROPOSAL)
  for (const sec of ['## 三、方法门六栏', '⑤ falsifier', 'P-079']) {
    c.ok(prop.includes(sec), `提案须含「${sec}」`)
  }
  const log = read(DECISION)
  c.ok(/^## D-202/m.test(log), '台账须有 D-202 条目')
  c.ok(/D-202[\s\S]{0,4000}P-079/.test(log), 'D-202 须关联 P-079')
})

export default m
