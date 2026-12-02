# P-080 · 系统不主动放大：`sr_scale` 缺省改 1、`conformSize` 只缩不放、高清扩展存储保尺寸

> 提案号：P-080 ｜ 状态：已实施（代码 + 门禁 + 文档；⛔ 未换 dist、未上传、未提审、未真机） ｜ 日期：2026-12-02 ｜ 关联决策：D-204（承接 D-200/D-201/D-202/D-203） ｜ 关联缺口：无（工程链路治理，不涉及学习行为缺口）

> 授权来源：思傅 2026-12-02「1、2、4 按建议进行修改；3 如果是用户主动进行了高清放大功能并存储，则以该尺寸进行输出，即输出主要以用户存储的功能图为主」。
> 状态边界：⛔ 不得据本提案宣称「放大问题已全部消除」——真机观感、打印清晰度、存储账单都要另测。

---

## 一、起因

上一轮（12-02 晚）在回答「除了高清放大，还有没有别的放大功能」时，穷尽全仓列出 **4 个放大口子**，
并给出建议。思傅逐条拍板：

| # | 口子 | 旧行为 | 决策 | 本提案动作 |
|---|---|---|---|---|
| ① | `normalizeSrScale()` | **非 1 一律 2** ⇒ 漏传参数静默 x2 | 按建议：缺省改 1 | **改代码** |
| ② | `wrongq-render.ts` 固定 `scale: 2` | 每块错题图 2× 超分 | 按建议：保留能力、标注仅打印 | **只改注释** |
| ③ | `conformSize()` | 无条件 `fill` 回原图尺寸 ⇒ 小输出被插值放大 | 按说明：以用户存储的功能图尺寸为准 | **改代码（两处）** |
| ④ | PDF 渲染 216dpi（scale 3.0） | 扫描件按 216dpi 重采样 | 按建议：保留 3.0，自适应后续再说 | **不动代码** |

## 二、根因：这个系统的「放大」有三个来源，只有一个该留

| 来源 | 性质 | 该不该留 |
|---|---|---|
| 用户点「高清扩展」x2 | 用户知情、主动、可感知 | **留**（唯一该放大的路径） |
| 换源档（`thumb` 400 → `display` 1600） | 不是算法放大，是换了一份更大的原文件 | 留（D-201 已修：编辑器不再拿缩略图当地图） |
| 系统自动补白/拉伸/缺省倍率 | 用户没要求，也不知情 | **一律去掉** |

第③条还藏着一个**用户看不见的浪费**：高清扩展的成品算出来是 2498×3200，
但入库时 `display` 档（也就是对外 `key` 指向的那张）按 `displayMaxEdge=1600` 又缩回去了 ——
用户点了「高清扩展」，拿到的文件与没点一样大。这就是思傅说的「存储路径」问题。

## 三、方案

### S1 `normalizeSrScale`：缺省 = 1（不放大）

```ts
const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
if (n === 1) return 1
if (n === 2) return 2
if (n === 3 || n === 4) return 2   // 旧包兼容，静默降级不 400
return 1                            // 缺省 / 非法 / 乱码 ⇒ 不放大
```

影响面已核实：前端 §5 处调用**全部显式传值**（`image-editor.tsx` 1855/2675/2755、`highres-export.ts`），
改完对当前版本零行为变化。唯一变化是「未更新的老包漏传参数」：其高清扩展不再放大 —— 这是可接受的退化，
因为放大本来就是插值，不增加信息量。

### S2 `conformSize`：只缩不放（返回真实尺寸）

```ts
if (m.width <= src.width && m.height <= src.height) return { buffer: buf, action: 'none', ... }
const out = await sharp(buf).resize({ width: src.width, height: src.height, fit: 'inside', withoutEnlargement: true })...
return { buffer: out, action: 'down', width: om.width, height: om.height }
```

- 旧实现 `resize(src.width, src.height, { fit: 'fill' })`：小输出被**插值放大**（假放大）、
  大输出被缩、`fill` 在 0.5% 比例容差内还会轻微拉伸；
- 新实现：**任一边不超过源就原样保留**（逐字节返回，不重编码）；两边都超才等比缩回；
- 返回值由 `Buffer` 改为 `{buffer,width,height,action}`，`process()` 的日志与入库改用**真实输出尺寸**
  （旧日志无条件打 `srcMeta.width x srcMeta.height`，输出被缩小时日志是假的）。

**为什么这满足「以用户存储的功能图为准」**：`src` 就是交给本次处理的那张图。
用户主动高清扩展后的成品本身是放大尺寸，它作为下一次处理的源时 `src` 已是放大后的尺寸 ⇒ 不会被压回原始拍照尺寸。

### S3 高清扩展（scale=2）的成品在存储路径保留放大尺寸

- `preprocessImage(input, mime, opts?: { displayMaxEdge?: number })`：`display` 档上限可覆盖；
- `ingest(buffer, mimeType, opts?)` 透传；
- `resolveHdDisplayMaxEdge(env)`（新纯函数，`image-pipeline.ts`）：默认 **3200**，`GK_HD_DISPLAY_MAX_EDGE` 可调，
  夹在 `[1600, 4800]`——低于日常档会把「放宽」变成「收紧」，高于 4800 只有成本没有收益；
- `enhance()` 里唯一放宽条件：**`scale === 2 && !ocrFallback`**。
  OCR 一致性不达标回退原图时不放宽（回退的本来就是 ≤1600 的原图，放宽无意义）。
  `scale === 1`、拍照、上传、文档导入、去手写**一字未动**。

### S4 `wrongq-render.ts`：2× 只标注不清除

`scale: 2` 保留（错题块裁出来常只有几百像素高，打印确实需要），注释写清「仅打印导出用；
接入屏幕展示必须改 `scale: 1`」。`wrongq_assets` 默认 false、前端未接入，属未启用的技术债。

### S5 PDF 216dpi：保留 3.0（按决策不动）

矢量页是真实分辨率，切题与打印的清晰度上限由它决定。后续可加「整页单张扫描图按其内嵌像素渲染」的自适应
（上限仍是 3.0），本轮不动。

## 四、方法门六栏

### ① 判据（L1 / L2 / L3）

**L2（工程契约 / 数据保真）**。改动只落在「像素要不要被放大、放大后存哪一档」：
不触碰判定层（`shared/question-match.ts` 一行未改）、不触碰学习行为、不改变任何面客结论（文案/推荐/掌握度）。
L1 / L3 不适用。

### ② 归因（不变量 / 约束 / 准则）

- **不变量**：**插值放大不创造信息**。把 1600 的源撑到 3200，字不会更清楚，只是文件更大；
  反过来，把 3200 的成品缩回 1600 则是真实丢细节。所以「放大」只能由用户显式要求。
- **约束**：① 前端 5 处调用全部显式传 `sr_scale`（1 或 2）；② 入库 `display` 档默认 `displayMaxEdge=1600`
  （错题本体积预算）；③ 模型请求像素区间 `[3_686_400, 16_777_216]` 与 `conformSize` 无关（模型侧先算好合法尺寸）。
- **准则**：**用户没点的放大，一律不放大；用户点了的放大，结果要真的落到手里**（不能被存储档砍掉）。

### ③ 证据（20b 条目 + 级别）

| 证据 | 来源 | 级别 |
|---|---|---|
| `normalizeSrScale` 旧实现 `v === 1 ? 1 : 2`（漏传即 x2） | `image-compat.ts`（改前） | 强（代码确定） |
| `conformSize` 旧实现无条件 `fit:'fill'` 回原尺寸 | `image-preprocess.ts:265`（改前） | 强（代码确定） |
| `process()` 日志无条件打 `srcMeta.width x srcMeta.height`（输出被缩时日志失真） | `image.service.ts`（改前） | 强（代码确定） |
| 入库 `display` 档上限 1600，对外 `key` 指向它 | `image-pipeline.ts:19` + `ingest.service.ts` | 强（代码确定） |
| x2 成品 2498×3200：`display` 现状 162KB / 放宽 319KB（1.98×） | 本机 sharp 实测（`page-photo-828x1061.webp`） | 中（单样本） |
| `original` 档 PNG 9028KB **现状就在存** | 同上（`ingest` 不转码） | 强（代码 + 实测） |
| 前端 5 处 `sr_scale` 全部显式传值 | `image-editor.tsx` 1855/2675/2755 等 | 强（代码确定） |

### ④ 算子（T / D / X）

- **T（变换）**：
  ① `normalizeSrScale`：`unknown → 1 | 2`；② `conformSize`：`Buffer → {buffer,width,height,action}`；
  ③ `resolveHdDisplayMaxEdge`：`env → number`（默认 3200，夹 `[1600,4800]`）。
- **D（判定）**：
  ① `n===1 → 1`、`n===2 → 2`、`n∈{3,4} → 2`、其余 → 1；
  ② `m.width ≤ src.width && m.height ≤ src.height` ⇒ `none`（原样返回），否则 `down`（等比缩回）；
  ③ 放宽条件唯一：`scale === 2 && !ocrFallback`。
- **X（例外）**：非图片走 `passthrough`（三档同源）；`ocrFallback` 时 `outputBuffer=srcBuffer`（≤1600，不放宽）；
  `scale=1`、拍照、上传、文档导入、去手写**一律不放宽**。

### ⑤ falsifier

本提案若成立，以下任一条出现即应判否：

1. 生产日志出现 `倍率 x2；存储保放大尺寸`，但随后返回的 `width/height` 仍 ≤1600（说明 `original` 档也被缩了）；
2. 用户点击「高清扩展」后，库内该条 `variants.display` 长边 < 输入长边 × 1.8（说明某处仍有 1600 硬闸）；
3. 未传 `sr_scale` 的请求在生产日志里仍打出 `倍率 x2`（说明还有第二处缺省为 2 的入口）；
4. `process()` 日志里再次出现「输出 = 原图尺寸」而模型尺寸不同（说明 `conformSize` 改回 fill 或被绕过）；
5. `display@3200` 实测体积 > 输入 PNG 的 1/2（说明 WebP 档失效或质量参数被改），或单张 > 800KB（体积不可接受）。

### ⑥ 验收断言

自动化（已进 `M155`，七组用例全绿；`M143 B1` 同步反转）：

- A 三模块现场编译（`image-compat` / `image-preprocess` / `image-pipeline`），不是字符串匹配；
- B `normalizeSrScale`：`undefined/null/''/0/-1/NaN/'abc' → 1`；`1/'1' → 1`；`2/'2' → 2`；`3/4 → 2`；
  且源码不得恢复 `v === 1 ? 1 : 2`；
- C `conformSize` **真跑像素**：小输出逐字节原样（1200×900 保持）/ 大输出缩回 1600×1200 /
  单边超框等比 1600×1129（不是 fill 的 1200）/ 同尺寸零重编码；
- D `preprocessImage` **真跑**：3200 源默认 display 1600、放宽后 3200、小图 + 放宽仍不放大；
- E `resolveHdDisplayMaxEdge`：默认 3200、`2400→2400`、`800→1600`、`99999→4800`、`abc→3200`、`0→3200`；
- F 源码契约：放宽条件必须 `scale === 2 && !ocrFallback`；`process` 入库必须 `aligned.buffer`、日志打 `aligned.*`；
  题块 2× 必须标注「仅打印导出」；
- G 文档在场：本提案 + 台账 D-204。

## 五、实测（本机，`server/scripts/verify/fixtures/page-photo-828x1061.webp`）

| 环节 | 尺寸 | 体积 |
|---|---|---|
| 入口归一（D-202 典型档） | 1249×1600 | PNG 2545KB |
| 高清扩展 x2 成品 | 2498×3200 | PNG 9028KB（`original` 档，**现状就已经在存**） |
| `display` 档 现状（1600 上限） | 1249×1600 | WebP q80 **162KB** |
| `display` 档 放宽后（3200 上限） | 2498×3200 | WebP q80 **319KB**（**1.98×**，+157KB/张） |
| 若改让 `key` 指 `original` | 2498×3200 | PNG 9028KB（**55.9×**，不可接受） |

**结论**：`original` 档本来就在存 9MB 的 PNG（这是现状既有开销，与本提案无关）；
放宽 `display` 只增加约 157KB/张，换来「用户点了高清扩展，拿到的确实是放大后的图」。
⛔ 不采用「`key` 指向 original」的做法 —— 前端加载 9MB PNG 会直接卡住。

## 六、验证

- 门禁新增 **M155**（A–G 七组）：三模块现场编译真跑、`conformSize` 真跑像素（4 例）、
  `preprocessImage` 放宽与不放大（3 例）、上限夹取（7 例）、源码契约、文档在场；
- M143 的 B1 四条断言按新口径反转（缺省 `undefined → 1`，`'2' → 2`，`'abc' → 1`）；
- 关键回归 `M108 M135 M143–M155`；`tsc` / `lint` / server build。

## 七、边界与未做

- ⛔ 未换 dist、未重启 `gk-api`、未上传开发版、未提审、未发正式版、未 push、未真机。
- ⛔ 未动 `addBoardPages`（多选页面图直传 2400，不经编辑器）与 48MP 原图压缩耗时。
- ⛔ 门禁只锁代码契约与纯函数/管线真跑；**存储账单影响**按 §四 单张估算，未做全量统计。
- 回退方式：`GK_HD_DISPLAY_MAX_EDGE=1600` 即恢复旧行为（无需改代码）。
