# P-073 · 图片编辑画质保全：保存复用 key + 本地编辑改走后端

> 提案号：P-073 ｜ 状态：已实施 ｜ 日期：2026-11-29 ｜ 关联决策：D-185 ｜ 关联缺口：无（立项时未使用缺口编号）

## 当前状态速览（2026-12-01 · HEAD `1cdaa27`）

> 本提案的 **S1a / S1b / S2 / S3 已全部代码闭环**，§三~§十二 是当时的设计与实施记录。**判断现状只看本节与 §十三**；文中「未发货 / 未真机 / 未换 dist」多为 11-30 快照，已在相应处标注。

### 0.1 一句话现状

「预览当成品」这个病根已从**保存、回传、旋转、裁剪、基础模式确认**五个出口全部切掉：后端产出带 `key` 并复用归档，本地 Canvas 只预览、不落库。紧接着发现微信 60s 硬顶会让这条新链路在真机上被掐断，于是又分两层修：P-075 止血、P-076 换成 jobs 轮询。**后端 12-01 08:04 已发货，前端已上传 `2026.12.1.1`；真机五条未跑，所以不宣称「已保真」或「60s 已解决」。**

### 0.2 目标 G1–G6 当前判定

| 目标 | 状态 | 证据 / 边界 |
|---|---|---|
| G1 高分不因保存/回传丢失 | ✅ 代码闭环 + 部分实测 | S1a 生产真 API 实测 `original 2028×2560` vs display `1268×1600`；M147 C1 本地半边。「从库里读 original」端到端半边仍待体验版 |
| G2 旋转不降采样 | ✅ | 后端 `crop-box` 原尺寸；M147 C2 真跑 2400×3200 转 90° 输出 3200 |
| G3 大幅裁剪不降采样 | ✅ | M147 C3 真跑 3/4 幅面，`extract` 输出 == 选区像素 >1365 |
| G4 基础模式原尺寸 | ✅ 代码层 | 四档统一 `enhance(sr_scale=1)`，以 `enhanceBase` 原始底稿为源；M147 C4 真跑后端四档输出长边 == 输入 |
| G5 不许存错图 | ✅ | 唯一写入口 + `src===currentSrc` 双保险 + `fresh` 幂等守卫 + 快照带身份；M147 C5/C6/C7 |
| G6 不回退体验 | ⚠️ 部分 | 回归 226/226 含真跑源码与真实像素；**6.3 真机五项未做**，S3 引入「预览≠成品」需真机确认可接受 |

### 0.3 本轮完成与残余

- **S3 + 灰度开关 + C1–C7**：`planPresetConfirm()`、`editorBackendExport` 默认 on、M147 11/11；上传 `2026.11.30.3`。
- **P-075 止血**：S3 四档显式 `verify_ocr:false` 快速通道 + 55s 显式超时；M148 13/13。代价：四档不再自动回退劣化图。
- **P-076 结构修复**：`image-enhance` JobType（无迁移），x2/auto 走 jobs 轮询，`gk_flag_image_jobs` 默认 on；M149 18/18。
- **发货与生产验证**：后端 12-01 08:04 按差集换 6 个 dist 文件、sha256 6/6 零差异后重启；前端门禁 0 阻断后上传 `2026.12.1.1`；M17 对生产 **16/16**，x2 真跑 **6162ms**、`result` 含 `url`/`key`/`width`/`height`。
- ⛔ **未做**：mp 后台设体验版；6.3 五项；B-1 入口尺寸真机取证；C1/C5/C6 端到端读库半边；S3 p50/p95；冷态 x2 ~37s。未 push、未提审、未发正式版。

> 状态（历史）：**S1a 已实施并上线**（2026-11-29，开发版 2026.11.29.7 + 后端 `image.service.js` 已换）；**S1b / S2 / S3 已实施并上传开发版 `2026.11.30.3`**。**P-075 / D-198 已于 18:0x 代码层补完止血**；**P-076 / D-199 于 23:5x 代码层补完结构性修复**——这两条已于 **12-01 08:0x 发货并生产验证**（见 §13）。
> 级别：**分批**——S1a 为 **L1**（纯组件内）；含 S1b 的整体为 **L2**（外溢到 5 个页面）
> ⚠️ 逐条完成情况以 **§十一 + §十三** 为准，实施证据见 **§十二 / §十三**；§四「不做的事」有两条已被 D-194 推翻；§六的 C1–C7 已由 **M147** 落地「本地可复现半边」，**真机半边（6.3 五项）仍未做**
> 后端：**零新增接口**（`crop-box` / `enhance` / `POST /api/timeline` 均为线上现有能力，已逐一核实）；
> S1a 实施时发现需补 `ImageProcessResult` 的归档元数据字段（**补字段，非新接口**，见 §3.6）
> 来源：`docs/reports/图片编辑差距分析-评审意见与修正-20261129.md` 的 D-1 + D-3（合并为一个提案）
> 关联：D-091（裁剪取图读 original）、D-106（高分直裁框口径）、D-131（回退文案不露阈值）、D-150（单图不主动放大）、D-184（回退栈）
> 前置：**P-074（入口采样取证）不在本提案内**，两者独立，可分别排期

---

## 零、要解决的问题（已复核确认的机理）

图片在编辑器里被处理出高分辨率结果后，**高分在"保存/确认"这一步被丢掉**，而不是被存储上限吃掉：

```
后端 enhance x4：original = 3312px ✔   display = 1600px
        │ 返回 { url(display), key, ... }
        ▼
前端 handleAi：setCurrentSrc(下载后的 display 本地副本)
               data.key 被丢弃（全组件无 currentKey 状态，已 grep 确认）
        ▼
handleSave / handleConfirm：toLocalIfRemote(currentSrc) → 下载 display → 重新上传
        ▼
新 key：original = 1600px ✘   ← 高分在这里丢
```

另一条独立但同源的丢分：**本地 Canvas 导出统一被 `MAX_CANVAS_SIDE=1365` 截断**，覆盖三条路径——

| 路径 | 位置 | 后果 |
|---|---|---|
| 基础模式 bw/gray/enhance 确认 | `renderLocalPreset:1965` + `onConfirmEnhance:2060` | 落库的是 1365 本地重绘，且算法弱于后端 1096 行文档管线 |
| 整图旋转 | `exportEdited:1300` | **必然降采样**：2400px 转 90° → 1365px |
| 大幅面裁剪（选区 >1365） | `exportEdited:1236` | 选区被压到 1365 |

**两条是同一个病根**：前端把"预览/中间产物"当成了"成品"，并丢弃了后端已入库成品的引用。因此合并整改。

---

## 一、目标与验收标准

| # | 目标 | 可测验收（**必须是像素级/行为级，不接受静态断言**） |
|---|---|---|
| G1 | 后端处理结果的高分不再因保存而丢失 | 对 828px 源图跑 x2 → 点「保存图片」→ 从库里读 **original**，长边 = 后端实际输出值（非 1600/1365）。**首批 S1a 覆盖「保存」出口；「确认回传」出口属 S1b** |
| G2 | 旋转不降采样 | 2400px 图旋转 90° → 输出长边 ≥2400 |
| G3 | 大幅面裁剪不降采样 | 2400px 图裁 3/4 幅面 → 输出长边 = 选区实际像素（>1365） |
| G4 | 基础模式落库为原尺寸 | bw/gray/enhance 确认后输出长边 == 输入长边 |
| G5 | **不许存错图**（本提案最大风险） | 任意"处理 A → 本地改 B → 保存"序列，存下的必须是 B 的图 |
| G6 | 不回退既有体验 | 本地模式预览仍秒切；去手写/对比/回退/四角拉框行为不变 |

---

## 二、方案总览

```
                     ┌──────────────────────────────────────┐
                     │  current: { src, key, origin }        │  ← 新增单一事实源
                     └──────────────────────────────────────┘
   后端处理（auto/enhance/crop-box）──→ key = 后端返回的 key（已入库，含 original）
   本地编辑（本地预览/未来任何 Canvas）──→ key = null（标记"与库中对象已不一致"）
                                          │
                          保存 / 确认 ──────┤
                                          ▼
                    key 有效且 src 未变 ──→ 复用 key 归档，**不重新上传**
                    key 为空或 src 已变 ──→ 走原有上传路径
```

**核心原则一句话**：`key` 与 `src` 必须**原子地一起变**，任何只改 src 不改 key 的写法都是 bug。为此不逐处手工维护，而是收口到唯一写入口（见 §3.1）。

---

## 三、改动设计

### 3.1 收口图片状态的写入口（防"存错图"的关键）

现状：`setCurrentSrc` 在 3434 行组件里被多处直接调用，逐处补 `key` 必然漏。**不采用逐处维护**。

```ts
type CurrentImage = { src: string; key: string | null; origin: 'keyed' | 'local' }

// 唯一写入口。所有路径必须经它，禁止再裸调 setCurrentSrc。
const applyImage = (src: string, key: string | null) => {
  currentRef.current = { src, key, origin: key ? 'keyed' : 'local' }
  setCurrentSrc(src)
}
```

- 双保险：保存时**再校验** `currentRef.current.src === currentSrc`，不等即视为 key 失效（即使某处漏改也只会退化为"重新上传"，**绝不会存错图**）。
- 回退栈 `EditorSnapshot`（D-184）**必须增加 `key` 字段**，否则回退后会拿旧图配新 key。
- 验收手段：新增静态检查——组件内 `setCurrentSrc(` 的出现次数 == `applyImage` 内部那一处（其余一律视为违规）。

### 3.2 各路径的 key 赋值

| 操作 | 改后行为 | key |
|---|---|---|
| 打开/换图 `openImage` | 原样 | 远程 src 且可解析出 key → 该 key；本地临时图 → `null` |
| 自动调正 `handleAi('auto')` | 不变 | 后端返回 `data.key` |
| 智能高清 `handleAi('enhance')` | 不变 | 后端返回 `data.key` |
| 旋转 `handleRotate` | **改走 `crop-box`**（§3.3） | `crop-box` 返回 key |
| 确定裁剪 `handleConfirmCrop` | **改走 `crop-box`**（§3.3） | 同上 |
| 基础模式确认 | **改走后端 `enhance`**（§3.4） | 后端返回 key |
| 本地模式预览 `pickEnhanceModeLocal` | 保持本地秒切 | **`null`**（预览不是成品） |
| 回退 `handleUndo` | 恢复快照 | 快照里的 key |
| 重置 `handleReset` | 回到 src 原图 | 原图 key（若 src 为远程） |

### 3.3 旋转与裁剪复用 `crop-box`（后端零新增接口）

已核实 `cropByBox`（`image.service.ts`）能力齐备，**不需要新接口**：

- `CropBoxDto.rotation` 支持 0/90/180/270，先 `sharp.rotate(rot)` 再按框裁；
- `fetchImage` 对自家 storage URL **优先读 original**（D-091），所以裁/转的源图是全分辨率；
- 输出 PNG 直出，`ingest` 存 original + display + thumb。

调用方式：
- **纯旋转**：`box = {x:0,y:0,w:1,h:1}`，`rotation = 90/180/270`；
- **纯裁剪**：`box = crop`，`rotation = 0`（当前图已烘焙过旋转）。

**必须处理的前置约束（本提案最容易被忽略的一点）**：
`crop-box` 需要**已入库的图**。首次拍照进来的是本地 `tempFilePath`，**没有 key**，不能直接调。分支如下：

```
原图是远程（有 key）            → 直接 crop-box
原图是本地（无 key）且长边 ≤1365 → 保持本地 Canvas（无收益损失，省一次上传）
原图是本地（无 key）且长边 >1365 → 先上传原图拿 key → crop-box
```

⚠️ 第三种会**多出一次原图上传**，是新增耗时。缓解：这次上传本来在保存时也要做，可复用其结果；并在 UI 上把"旋转/裁剪"的 loading 文案从"处理中"改为"正在按原图处理"以免用户困惑。

⚠️ `highResBoxRef`（D-106 框口径）目前只在 `highResCrop && cropOnly` 时记录（`:1379`）。扩展到普通模式时，**必须沿用同一套 composeCrop 叠加逻辑**，否则会重现 D-106「第二次框被当原图框」的事故。

### 3.4 基础模式确认改走后端，但**预览保持本地**

`onConfirmEnhance` 中 `bw / gray / enhance` 三分支改为与 `brighten` 同构：
```ts
handleAi('enhance', label, { enhance_preset: mode, sr_scale: 1, enhance_strength })
```
后端 `enhance_preset` 已支持 `bw/gray`（`image.service.ts:235`），`sr_scale=1` 保原尺寸、不过 SR 闸（符合 D-150 单图不放大）。

**两个必须正面处理的副作用**：

1. **预览 ≠ 成品**。本地 Canvas 算法与后端 1096 行文档管线不同，确认后图会变。
   → 本地预览的定位改为"**选模式用**"，确认后以后端成品替换主图并保留对比入口；不在 UI 上承诺"所见即所得"。
   → 若实测差异大到用户困扰，再评估是否把预览也切后端（本轮不做）。
2. **确认变慢**。`enhance` 默认带 OCR 一致性校验（原图 + 处理图各识别一次，秒级）。
   → ~~**不建议为提速关 `verify_ocr`**（它是唯一的质量守门）。~~ **12-01 口径**：D-198 细化为「x2 守门不动，S3 四档可显式 `verify_ocr:false` 快速通道」；这项取舍已落地，代价是四档不再自动回退劣化图。
   → ~~需先实测 p50/p95；若 p95 > 20s，走已有 `POST /api/jobs` 轮询~~ → p50/p95 仍未实测，但 jobs 已按 D-199 落地：x2/auto 走轮询，S3 四档走快速通道。
   → 等待期间必须有可见进度，不能"点了没反应"（jobs 阶段文案已实现）。

### 3.5 保存与确认出口

```
handleSave / handleConfirm：
  if (currentRef.key && currentRef.src === currentSrc && 本地未再改动):
      直接以该 key 归档 / 回传（onConfirmUploaded 已有该出口）
  else:
      走原有 toLocalIfRemote → uploadImage 路径（不变）
```

收益：省掉一次下载 + 一次上传，**同时保住 original 高分**。

**归档接口已存在，无需新增（已核实）**：
- `POST /api/timeline` → `createTimeline({ kind:'image', file_key, thumb_key, source })`（`api.ts:599`）；`CreateTimelinePayload` 中 `size_bytes / file_hash / mime_type` **均为可选**（`api.ts:583-597`），所以只持 key 也足够归档。
- 后端 `timeline.service.ts:475` 仅强校验"图片条目必须有 file_key"；`promoteTempFileKey` 会处理 tmp 固化，而 `enhance` 走的是**正式 `ingest()`**（非 temp），无需额外处理。
- 同款模式已有先例：`saveQuestionAsImage`（`api.ts:2279`）第一步就是「**上传已建档：只补学科归属，不重复插入**」——本提案只是把同样的思路用到编辑器出口。

**⚠️ 两个出口的可行性不一样，必须分期（已核实）**：

| 出口 | 依赖 | 可行性 |
|---|---|---|
| `handleSave`（保存到最近题目） | 组件内直接调 `createTimeline` | ✅ **纯组件内，零外部改动** |
| `handleConfirm`（回传给调用页） | 需要 `onConfirmUploaded` | ⚠️ **该 prop 目前只有 4 处传递**（`detail:1171`、`recognize:3467/3487`、`answer-editor:1255`），且都绑定 cropOnly 高分直裁；`index/library/subject` 及 detail 的其它挂载点**均未传** |

原因：复用 key 时若仍只调 `onConfirm(本地路径)`，**调用方随后会自己 `uploadImage` 再传一次，高分照样丢**。所以回传路径必须逐页补 `onConfirmUploaded` 并明确"不再二次上传"，工作量与风险都外溢到组件之外。

⇒ **保存路径先做（S1a），回传路径单列（S1b）**。`detail/index.tsx:623` 已有「onConfirmUploaded 与 onConfirm 都汇到这里」的统一处理函数，可作为 S1b 的第一个改造样板。

---

## 四、不做的事（明确排除）

- ⛔ **不改 `IMAGE_POLICY.displayMaxEdge`（1600）**。打印已读 original（`pdf.service.ts:116/132`），提它对打印零收益；且生产磁盘 **59G 已用 43G、仅剩 15G**，提分辨率有真实爆盘风险。
- ⛔ 不改 `MAX_CANVAS_SIDE=1365`。它是**微信 Canvas 2D 硬上限**，改不了，只能绕开。改名 `PREVIEW_MAX_SIDE` 可作为附带清理，但不改变其值。
- ⛔ 不动倍率选择口径（D-150 用户显式选 x2/x3/x4），不做"置灰倍率"。
- ⛔ 不动判定层、不上向量库/LLM 兜底、不做拍照搜题。
- ⛔ 不在面客文案出现阈值/识别率/一致度分数（D-131）。
- ⛔ 本提案**不解决入口采样**（那是 P-074，需先取证）。

---

## 五、风险登记

| # | 风险 | 等级 | 缓解 |
|---|---|---|---|
| R1 | `setCurrentSrc` 漏改一处 → 旧 key 配新图 → **存错图** | **高** | 唯一写入口 + 保存时 src 一致性校验（失效只退化为重传，不会错）+ 静态计数检查 |
| R2 | 回退栈快照漏带 key → 回退后存错图 | 高 | `EditorSnapshot` 加 key 字段，M 模块断言 |
| R3 | 本地无 key 的大图裁/转需先上传 → 新增耗时 | 中 | ≤1365 保持本地；上传结果复用；loading 文案明确 |
| R4 | `highResBoxRef` 扩展到普通模式时框叠加错 → 重现 D-106 裁错区域 | 中 | 复用同一 `composeCrop`；加"两次裁剪"用例 |
| R5 | 基础模式确认变慢 + 预览与成品不一致 → 新投诉 | 中 | 预览定位改为"选模式"；实测耗时；必要时走 jobs |
| R6 | 去手写/对比/四角等既有路径与 key 状态交互异常 | 中 | 全路径回归（见 §6） |
| R7 | `crop-box` 从 original 取图使处理字节数上升 → 后端耗时增加 | 低 | 单次 sharp 操作，无模型推理；观察日志 |
| R8 | **只改组件不改调用页 → 回传路径高分仍丢**（调用方会自己再传一次） | 中 | 这就是 S1a/S1b 必须分期的原因；S1b 未做前，**不得宣称"回传路径已保真"** |

**回滚**：前端加开关 `editorBackendExport`（默认 on）。关闭即完全回到现有本地导出 + 重新上传行为，后端无需回滚（无新增接口）。

---

## 六、验证计划

### 6.1 像素级/行为级（本次必须新增，吸取 R4「验证只到代码形状」的教训）

新增 `server/scripts/verify/modules/135-p073-key-reuse-and-backend-export.mjs`，并**把实测纳入回归门禁**（不再是 `.tmp` 下跑不跑靠人记）：

| 用例 | 断言 |
|---|---|
| C1 高分保存 | 828px 源图 x2 → 保存 → 读 original，长边 == 后端输出（G1） |
| C2 旋转保尺寸 | 2400px 图转 90°，输出长边 ≥2400（G2） |
| C3 大幅裁剪 | 2400px 裁 3/4，输出长边 == 选区像素（G3） |
| C4 模式原尺寸 | bw/gray/enhance 确认，输出长边 == 输入（G4） |
| C5 **存错图防护** | 处理 A → 本地预览 B → 保存；断言入库内容 == B，且 key 已失效走了重传（G5） |
| C6 回退带 key | 处理 → 回退 → 保存；断言存的是回退后的图（G5/R2） |
| C7 连续两次裁剪 | 框叠加正确，不重现 D-106（R4） |

C1/C5/C6 需要可读 original 的断言工具——`storage.readOriginalFor` 已有，可直接复用。

### 6.2 静态锁（辅助，不能替代上面）

- `setCurrentSrc(` 在组件内仅出现于 `applyImage` 内部；
- `EditorSnapshot` 含 `key`；
- `onConfirmEnhance` 的 bw/gray/enhance 分支调 `handleAi` 而非直接关面板；
- `MAX_CANVAS_SIDE` 不再被导出路径引用（仅预览）。

### 6.3 真机回归（发货前必做）

① x2/x4 后保存，查看放大细节；② 旋转 90° 后保存；③ 黑白确认后与预览对比差异是否可接受；④ 连续"调正→裁剪→回退→保存"；⑤ 首次拍照（本地无 key）直接裁剪。

---

## 七、发货与灰度

> **12-01 更新**：本节写的是 P-073 本体的口径——它确实**零后端改动**。后续 P-076 为 60s 硬顶新增了 `image-enhance` JobType，后端才在 12-01 换 dist + 重启（见 §13），两件事不要混为一谈。

- 后端：**无新增接口、无 dist 变更**（`crop-box` 与 `enhance` 均为线上现有能力），不需要重启 `gk-api`。
- 前端：`build:weapp` → 上传开发版 → 真机验收 → 再决定是否提审。
- 开关 `editorBackendExport` 默认 on；真机若出现 R1/R5 类问题，关开关即可回到现状，**不需要回滚代码**。

---

## 八、工作量与拆分建议

| 步骤 | 内容 | 范围 | 级别 |
|---|---|---|---|
| **S1a** | `applyImage` 收口 + key 状态 + 快照带 key + **`handleSave` 复用 key 归档** | 纯组件内 | **L1，独立可交付，收益最集中** |
| S1b | `handleConfirm` 回传复用 key：逐页补 `onConfirmUploaded` 并取消调用方二次上传 | 外溢到 5 个页面 | L2 |
| S2 | 旋转/裁剪走 `crop-box`（含本地无 key 分支、框叠加） | 组件内 + 少量页面开关 | L1 |
| S3 | 基础模式确认走后端 + 预览定位文案 + 耗时实测 | 组件内，但依赖实测 | L1（实测后可能拆出 jobs 改造） |

**建议只做 S1a 作为第一批发货**：它独立解决 G1/G5，是后续 S1b/S2/S3 的共同地基，且不碰任何外部页面。S1b 与 S3 都有外部依赖或实测不确定性，**不要和 S1a 绑在同一批**。

---

## 九、S1a 实施记录与实测证据（2026-11-29）

### 9.1 实施内容（已完成）

| 项 | 落地 |
|---|---|
| 唯一写入口 | `applyImage(src, key, thumbKey?, meta?)`；组件内 `setCurrentSrc(` 仅剩 1 处（其内部） |
| 库内身份 | `currentRef: { src, key, thumbKey, meta }`；`key` 与 `src` 原子同变 |
| 存错图双保险 | `handleSave`：`reusable = !!cur.key && cur.src === currentSrc`，不一致只退化为重传 |
| 回退栈 | `EditorSnapshot` 增 `key/thumbKey/meta`，`handleUndo` 一并还原 |
| 本地加工置空 | 旋转 / 确定裁剪 / 本地模式预览 / 去手写撤销 ⇒ `key = null` |
| 失败回退 | `lastGoodSrc === before.src ? before.key : null`（被预压过就不是库里那份） |
| 重复保存 | `savedRef` 记账，同图连点不重复建条目（上传路径靠后端 hash 去重，这条没有） |
| 幂等守卫 | `CurrentImage.fresh`：只有「后端本次真的产出新图」才允许复用 key 建条目；**打开已有图 / 原样返回（ocrFallback、needManual、去手写未检出手写）一律 false** ⇒ 走老路径由后端按 hash 去重，否则「打开库里的图点一次保存就多一条」 |
| 后端补字段 | `IngestService` 结果 → `ImageProcessResult` 增 `thumb_key/width/height/size_bytes/file_hash/mime_type`（`ingestMeta()` 统一出口，6 处 return 展开） |

### 9.2 实测（生产真 API，`tmp/p073/e2e-key-reuse.mjs`）

对照组用一张真实存量图（源 `2028×2560`），`enhance x2` 后按新逻辑 `createTimeline({file_key})` 归档：

| 对象 | 实际像素 | 格式/体积 |
|---|---|---|
| `original`（打印与二次裁剪读它，D-091） | **2028×2560** | PNG 194KB |
| `display`（前端预览、旧逻辑会拿它重传） | **1268×1600** | WebP 233KB |

⇒ 旧逻辑落库后 `original` 会变成 **1268×1600**（丢 37% 像素），且体积反而更大（233KB > 194KB）。
新逻辑 `original` 保持 **2028×2560**。

归档字段对照（同一接口，两条真实条目）：

| 条目 | width×height | size_bytes | thumb_key | file_hash |
|---|---|---|---|---|
| 后端旧 dist 时建的 | 空 | 0 | 空 | 空 |
| 补 `ingestMeta` 后 | 2028×2560 | 238694 | ✔ | ✔ |

⇒ 证明「补元数据」不是可选项：不补就是「图能看、用量少算、列表拉主图」。

### 9.3 验证

- 新增 **M135 6/6**（唯一写入口 / key 赋值 / 保存复用 / 快照带身份 / 后端元数据 / URL 解析口径）。
- 顺手修正两条**早已落后于代码**的断言（不是本次引入）：M63 A2 锁的是 D-181 已重写的旧命中算法；M130 A1 锁的图标在 D-184 改为 `RotateCcw`。
- tsc 0 错、lint 0 warning、ui V1–V7 违规 0（98 文件）。

### 9.4 发货

- 后端：生产 dist 620+ 文件全量比对，运行时 `.js` 差异仅 `image/image.service.js` → 备份 `image.service.js.bak-p073-20261129-1823` → `cmp` 一致 → `gk-api` active、health 200、capabilities `straighten:true`。
- 前端：开发版 **2026.11.29.7**（1,201,009 B；`.6` 发现幂等守卫缺口后作废，见 §9.5）。

### 9.5 实施中自查出的缺口（已修，`.6` 作废）

`.6` 上传后复核发现：**复用 key 会绕过上传路径的后端 `findByHash` 去重**。若用户打开一张「本来就在最近题目里」的图直接点保存，老路径是幂等返回原条目，新逻辑会**多建一条**。同类还有「高清回退原图 / 去手写未检出手写」——后端原样返回，key 很可能已属于某条既有记录。

⇒ 加 `fresh` 幂等守卫（只有后端本次真产出新图才 true），`.7` 重新上传。教训：**只要绕开一条带幂等语义的既有链路，就必须显式把它承担的职责补上**。

### 9.6 已知限制（S1b 未做前）

- **只覆盖「保存到最近题目」这一个出口**。`handleConfirm`（回传给调用页）仍走本地路径 → 调用方二次上传，高分照丢。**不得对外宣称「回传路径已保真」**。
- 实测 `enhance x2` 对真实文档图**连续三次 `ocrFallback=true`**（回退原图），耗时 20–49s。这不是本提案引入的，但与 R5 相关：**S3 之前必须先查清回退判据是否过严**，否则「基础模式改后端」会把「高清没用」放大。

---

## 十、S2 实施记录：旋转与裁剪绕开 Canvas 1365（2026-11-30，= 差距评估 P0-3）

> 状态：**已实施；本节为 13:50 历史快照**（当时前端需 `build:weapp` + 上传 + 体验版验证；后端零改动）。**16:5x 已上传开发版 `2026.11.30.3`（§12.5）**，但仍未提审、未真机验收。验证模块 **M144（17/17）**。

### 10.1 问题定性：这不是"参数保守"，是渲染器硬限

微信 Canvas 2D 单边最大 **1365**（官方 Bug & Tip 07：最大 1365×1365；08：安卓设大了会 crash / `set width out of range`）。旧实现把「旋转」「确定裁剪」都交给本地 Canvas：

```
exportEdited → drawAndExport → fitWhole = min(1, MAX_CANVAS_SIDE / max(naturalW, naturalH))
```

⇒ 2400px 的图转 90° 出来只剩 1365px。**调参无解，只能绕开**：后端 `POST /api/image/crop-box` 在同一张图上 `sharp.rotate()` + `.extract()` + PNG 直出 + ingest，不受 1365 限制。

### 10.2 分支规则（抽成零依赖纯函数 `src/lib/highres-export.ts`）

```
有 key（图已在库）        → backend，needUpload=false，源是 original
无 key 且 longSide ≤ 1365 → local，本地更快且无质量损失，省一次上传
无 key 且 longSide >  1365 → backend，先上传入库再裁/转
```

**🔴 最容易写错的一条：有 key 时必须走后端，不能用前端看到的尺寸判断。**
前端 `naturalW/H` 是 `currentSrc`（display 档 ≤1600）的尺寸，而库里 original 往往大得多（后端输出 2400/3200、P0-1 放宽后的原图）。按显示尺寸判断会把「display 800px / original 2400px」误判成小图 ⇒ 高分当场丢掉。M144 **A1** 专锁这条（`hasKey:true, longSide:800` 必须仍是 backend）。

### 10.3 改动清单

| 文件 | 改动 |
|---|---|
| `src/lib/highres-export.ts` | **新增**：`planHighResExport()` + `CANVAS_MAX_SIDE`（零依赖纯函数，M144 A 组直接跑） |
| `src/components/image-editor.tsx` | 新增 `runHighResExport()`；`handleRotate` / `handleConfirmCrop` 改为「后端优先 + 本地兜底」；新增 `FULL_BOX` |

组件内 `runHighResExport()` 职责：按 plan 决定路径 → 本地图先 `uploadImage(purpose='attach')` → `cropBoxHighRes({image_url, box, rotation})` → `applyImage(url, key, thumb, null, fresh=true)` → 重设预览尺寸。

### 10.4 三个必须写明的实现细节

**① 上传用 `purpose='attach'`，不能用 `temp`。**
`temp` 是 `ref_count=0`、24h 被孤儿 GC 回收的中间态；而这个 key 接下来会成为 `currentRef.key` 被「保存」直接复用（S1a），被回收就等于存了一张空图。M144 B4 锁死。

**② 预览尺寸要按 display 取，不能用后端返回的 `width/height`。**
后端返回的是 **original** 尺寸，`res.url` 指向 **display** 档（`displayMaxEdge=1600`）。两者不等时（旋转后 2400×3200），拿 original 尺寸当预览尺寸 ⇒ 裁剪框与真实显示图错位、框选整体偏移。故 `Taro.getImageInfo({src: res.url})` 取实际显示尺寸。M144 B5 锁死。

**③ 裁剪要带上当前 `rotation`。**
本地 `exportEdited()` 默认 `rot = rotation` 会把未烘焙视角一起算进去；后端路径若固定传 0，就会丢掉这个视角。故传 `rotation`（正常烘焙后恒为 0，两者等价）。

### 10.5 失败不阻断：本地兜底保留

后端失败（网络 / 超时 / 侧车异常）时 `runHighResExport` 抛错 → 调用方 `catch` 记 `console.warn` → `done=false` → **仍走本地 `exportEdited`**。会触发 1365 截断，但功能不失效、用户不卡死。M144 D1 锁「两个入口都在，不是二选一」。

### 10.6 detail 页「插图裁剪」老路径保持不变

`highResCrop && cropOnly`（P-032/D-106）仍走原逻辑：`handleConfirmCrop` 只**记框** + 出本地预览，真正的后端高分直裁发生在底部确认 `onConfirmUploaded`。M144 B3 锁死这条分支与 `composeCrop` 叠加逻辑（否则重现「第二次框被当原图框」）。

### 10.7 ⚠️ 收益仍受 S1b 缺口限制（必须说清，不得宣称已保真）

> **2026-11-30 更新**：S1b 已在代码层补齐（§十一）；16:5x 前端已上传开发版 `2026.11.30.3`（§12.5），但**仍未提审、未真机验证**，所以「不得宣称已保真」仍然成立，直到体验版实测通过。以下保留 10.7 写作时的状态。

P0-3 让**编辑器内**的旋转/裁剪产物是真高分（original 2400+）。但：

| 出口 | 现状（10.7 写作时） |
|---|---|
| 「保存图片」（`handleSave`，S1a） | ✅ 复用 key 归档，**真保真** |
| 「使用此图 / 保存并替换原图」（`handleConfirm` → 调用页） | ❌ 仍丢：`onConfirm` 只传本地路径，调用页 `uploadImage` 再压一次 |

即：**旋转/裁剪的高分在「确认回传」这条出口上会被二次上传压回 ≤1600**。根因是 S1b 未做，与 P0-3 无关——`onConfirmUploaded({key,url})` 接口早已存在，只是 `index` / `subject` / `detail` 的题面图编辑器与 `recognize` 的两个图片替换挂载点没接（`library` 合成页与 recognize 主编辑器是**结构不适用**，见 §11.4）。

⇒ 下一步（S1b）一旦落地，P0-3 的收益才在回传路径上完整兑现。

---

## 十一、完成情况逐条核对（2026-11-30，最后复核 16:5x）

> 本节由**代码 + 回归结果**逐条核对，不是照抄提案进度。基准：S1b / B-1 / B-2 / P3 正文勘误 **+ S3 / 灰度开关 / M147 补完**（§十二）。
> **一句话结论**：S1a / S1b / S2 / S3 **代码层全部闭环**，灰度开关已实现；§六承诺的 7 条**像素级/行为级用例由 M147 落地**（本地可复现半边）；回归 **195/195**（M18/63/70/91/108/130/133~147），`tsc` 0 错、`lint:build` 0 warning、`ui:check` 0 违规、`build:weapp` 通过。**已上传开发版 `2026.11.30.3`（§12.5），但未提审、未真机验收，不得对外宣称「已保真」**。

### 11.1 四批拆分（§八）

| 步骤 | 提案要求 | 当前 | 证据 |
|---|---|---|---|
| **S1a** | 唯一写入口 + key 状态 + 快照带 key + `handleSave` 复用 | ✅ 已实施并发货（2026.11.29.7） | `applyImage()` / `CurrentImage.fresh` / `handleSave` 快路径；M135 7/7；§9.2 生产真 API 实测 `original 2028×2560` |
| **S1b** | `handleConfirm` 回传复用 key + 逐页补 `onConfirmUploaded` 取消二次上传 | ✅ **本轮补齐**，已随 `2026.11.30.3` 上传开发版（未提审 / 未真机） | `planConfirmReturn()` 五条串联否决；10 个挂载点接上；`replaceTimelineImageByKey()`；M145 13/13 |
| **S2** | 旋转/裁剪走 `crop-box` | ✅ 已实施，已随 `2026.11.30.3` 上传开发版（未提审 / 未真机） | `planHighResExport()` 三支 + `runHighResExport()`；§十 / D-195；M144 17/17 |
| **S3** | 基础模式确认走后端 + 预览定位 + 耗时实测 | ✅ **本轮补齐**，已随 `2026.11.30.3` 上传开发版；⚠️ p50/p95 实测未做 | `planPresetConfirm()` 四档统一走 `enhance(sr_scale=1)` 且以 `enhanceBase` 原始底稿为源；预览定位文案已加；M147 C4 真跑后端 `enhanceImage` 四档原尺寸。**耗时实测（§3.4 / §9.6）仍是发货前阻断项** |

### 11.2 验收目标 G1–G6（§一）

| # | 目标 | 判定 | 说明 |
|---|---|---|---|
| G1 | 后端结果高分不因保存/回传丢失 | ✅ 代码闭环 + C1 本地半边 | 保存出口有 §9.2 生产真 API 实测（original 2028×2560 vs display 1268×1600）；回传出口 S1b 补齐。**M147 C1** 真造 x2/display 三档量长边 + 真跑 `planConfirmReturn` + 源码锁「复用分支无 uploadImage」。⚠️「从库里读 original」仍需生产 API/体验版 |
| G2 | 旋转不降采样 | ✅ 代码闭环 + C2 像素级 | 走后端 `sharp.rotate` + PNG 直出；失败才退回 1365 本地。**M147 C2** 用 sharp 真跑 2400×3200 转 90°，量输出长边 3200 ≥2400，并锁「有 key 且 display 仅 800px 仍须走后端」 |
| G3 | 大幅裁剪不降采样 | ✅ 代码闭环 + C3 像素级 | 同 G2；`highResCrop && cropOnly` 老路径刻意不变。**M147 C3** 真跑 `extract` 3/4 幅面，量输出长边 == 选区实际像素且 >1365 |
| G4 | 基础模式落库为原尺寸 | ✅ **本轮达成（代码层）** | S3 落地：bw/gray/enhance/brighten 四档确认统一走后端 `enhance(sr_scale=1)`，成品带 key。**M147 C4** 单编并真跑后端 `enhanceImage` 四档，断言输出长边 == 输入；⚠️ 未真机验证落库条目 |
| G5 | 不许存错图 | ✅ 结构防护 + C5/C6/C7 行为级 | 唯一写入口 + `src===currentSrc` 双保险 + `fresh` 幂等守卫 + 快照带身份。**M147 C5/C6/C7** 真跑五步序列、快照还原模型、以及从组件源码抽出真跑的 `composeCrop` 两次框叠加 |
| G6 | 不回退既有体验 | ⚠️ 部分 | 本地预览秒切、回退/对比/四角保留；回归 195/195 含真跑源码函数与真实像素，但 **6.3 五步真机回归仍未做**，且 S3 引入「预览 ≠ 成品」「确认变慢」两项新体验变量 |

### 11.3 §三 改动设计

| 项 | 状态 | 差异 / 说明 |
|---|---|---|
| 3.1 唯一写入口 + 静态计数检查 | ✅ | `applyImage` 唯一，`setCurrentSrc(` 组件内 1 处（M135 A1） |
| 3.2 各路径 key 赋值 | ✅ | 后端结果 / 旋转 / 裁剪 / 基础模式确认 / 回退 / 重置 / 本地预览都按表落地；S3 后基础模式成品也带 `data.key` |
| 3.3 旋转与裁剪复用 `crop-box` | ✅ 实现 / ⚠️ 一处不同 | 三支规则按「有 key / 无 key 且 ≤1365 / 无 key 且 >1365」；**提案的「loading 文案改『正在按原图处理』」未做**（仍是「旋转中… / 裁剪中…」） |
| 3.4 基础模式确认改后端 | ✅ 主体 / ⚠️ 实测未做 | 四档统一 `enhance(sr_scale=1)` + `enhanceBase` 原始底稿；预览定位文案已加；**p50/p95 实测、>20s 走 `POST /api/jobs` 兜底未做**（§12.4 列为发货前阻断项） |
| 3.5 保存 / 确认出口 | ✅ | 保存走 `createTimeline({file_key})`；确认走 `onConfirmUploaded(CropUploaded)`；两处共用 `key && fresh && src 一致` 口径 |

**S1b 相对提案多做的两件事**（都是实测中才暴露的）：
1. **加 `pendingCrop` 否决**：`cropOnly + 实时框未应用` 时不能回传整图 key，否则用户画的框被丢掉 → 退回本地 `exportEdited()`。
2. **调用页归一器 `asUpload(purpose)`**：`string | CropUploaded` 是项目既有范式（recognize `resolveCropResult`），三个分支共用，避免漏掉哪一处又二次上传。

### 11.4 挂载点覆盖矩阵（`onConfirmUploaded` 现在共 **10 处**）

| 文件 | 挂载点 | 接了 | 说明 |
|---|---|---|---|
| `detail` | 题面图编辑器（kind=image 分支） | ✅ 本轮 | 直接 `updateTimeline({file_key, thumb_key})` |
| `detail` | 题面图编辑器（常规分支） | ✅ 本轮 | 同上；answer/question 数组原位换 key |
| `detail` | 内嵌图新增/重框 | ✅ 原有 | P-032 高分直裁 |
| `index` | 首页条目编辑 | ✅ 本轮 | 三条分支归一；`replaceTimelineImageByKey` |
| `subject` | 复习本条目编辑 | ✅ 本轮 | 同首页 |
| `recognize` | 按题号提取裁剪 | ✅ 原有 | `resolveCropResult` |
| `recognize` | 手动裁剪入题 | ✅ 原有 | 同上 |
| `recognize` | 题目卡图片替换 | ✅ 本轮 | 换 `{url,key}` 后清 OCR 段落 |
| `recognize` | 来源页图片替换 | ✅ 本轮 | 尺寸改按回传 URL 量 |
| `answer-editor` | 答案图裁剪 | ✅ 原有 | `handleCropConfirm(string \| CropUploaded)` |
| ⛔ `library` | 页内合成裁剪 | **刻意不接** | `composeItems[i].path` 要喂 `uploadFile(path,{purpose:'temp'})`，换成远程 URL/纯 key 会断掉合成链路（M145 B6 锁） |
| ⛔ `recognize` | 主编辑器（拍照/选图） | **刻意不接** | 结果只回填内存 slot，不落库、没有 key 消费者（M145 B6 锁） |

⇒ 提案 §3.5 写的「`index/library/subject` 三页没接」**不准确**：library 是结构不适用，`detail` 与 `recognize` 的另外 4 处才是真缺口；本轮按上表补齐。

### 11.5 §五 风险登记与 §七 发货

| 风险 | 状态 |
|---|---|
| R1 漏改 `setCurrentSrc` → 存错图 | ✅ 唯一写入口 + 确认时再加 `srcMatches` 否决 |
| R2 快照漏带 key | ✅ `EditorSnapshot` 带 key/thumbKey/meta/fresh（M135 A4） |
| R3 本地大图多一次上传 | ✅ ≤1365 留本地；>1365 才上传（M144 A2/A3） |
| R4 `highResBoxRef` 框叠加 | ✅ 老路径未动、`composeCrop` 仍在（M144 B3 静态锁），**M147 C7 从组件源码抽出 `composeCrop` 真跑两次/三次叠加** |
| R5 基础模式变慢 / 预览 ≠ 成品 | ⚠️ **已触发（S3 落地）**：预览定位改为「选模式用」并加了面客说明；但 p50/p95 未实测、`ocrFallback` 判据是否过严（§9.6 连续三次回退）未复核 ⇒ **发货前阻断项** |
| R6 既有路径交互异常 | ⚠️ 回归 195/195 含真跑源码函数与真实像素；**6.3 真机五项未做** |
| R7 后端字节数上升 | ✅ 单次 sharp 无推理，观察日志即可 |
| **R8 只改组件不改调用页** | ✅ **已解除（代码层）**；⚠️ 已上传开发版但未提审 / 未真机 ⇒ 「不得宣称回传路径已保真」仍然有效 |
| §七 灰度开关 `editorBackendExport` | ✅ **本轮实现**：`src/lib/editor-export-flag.ts` + `resolveBackendExportFlag()` / `planPresetConfirm(backendEnabled)` / `planHighResExport(backendEnabled)`；默认 **on**，关闭即完全回到本地导出 + 重新上传（M147 B1/B2 锁） |

### 11.6 §六 验证计划（**最大遗留**）

| 计划 | 落地 |
|---|---|
| 6.1 C1–C7 七条像素级/行为级用例 | ✅ **M147 11/11**：C1..C7 逐条编号 + A0 单编 + B1–B3 门禁。真跑 `planHighResExport` / `planConfirmReturn` / `planPresetConfirm` / 后端 `enhanceImage(scale=1)` 四档 / 从组件源码抽出的 `composeCrop`；sharp 真造 2400×3200 与 x2/display 三档并量长边。⚠️ **C1/C5/C6 的「从库里读 original、真机点保存看落库条目」半边仍需生产 API/体验版**（模块头写清边界，不得宣称已端到端验收） |
| 6.2 静态锁 | ✅ 四处齐：`setCurrentSrc` 计数、`EditorSnapshot` 带 key、`onConfirmEnhance` 四档走后端（M147 B3）、`MAX_CANVAS_SIDE` 仅出现在本地兜底/预览（刻意保留，M144 D1 锁双入口） |
| 6.3 真机回归五项 | ⚠️ **前置已就绪、五项本身仍未做**：开发版 `2026.11.30.3` 已于 16:5x 上传（角标 `1c8caac`、门禁 0 阻断、`√ upload` RC=0，见 §12.5）；真机五项仍待执行 |

### 11.7 §四「不做的事」现状（提案已有两条过期）

| 原条款 | 现状 |
|---|---|
| 不改 `displayMaxEdge=1600` | ✅ 遵守（P0-A 已撤回） |
| 不改 `MAX_CANVAS_SIDE=1365` | ✅ 遵守（M143 E2 锁死） |
| **不动倍率口径（D-150 的 x2/x3/x4）** | ❌ **已被 D-194 推翻**：x3/x4 全部取消，只留 x2；本条过期 |
| 不动判定层 / 不面客阈值 | ✅ 遵守 |
| **不解决入口采样（留给 P-074）** | ❌ **已被 P0-1 / D-194 做掉**：打印轨 `sizeType:['original']` + 2400，识别轨保持 1280 |

### 11.8 下一步（按剩余风险排序，16:5x 重排）

1. **P0｜真机 6.3 五项**：~~上传开发版~~ → 开发版 `2026.11.30.3` 已于 16:5x 上传（§12.5），前置已就绪。剩下「从库里读 original」「预览与成品差异是否可接受」「首次拍照无 key 直裁」只能真机回答，**五项本身仍待执行**。
2. **P0｜S3 的 p50/p95 实测与回退判据复核（§3.4 / §9.6）**：~~16:5x 静态复核查实的微信 60s 硬顶风险~~ → **代码层已由 P-075 / D-198 止血（18:0x，§12.6）**：`processImage()` 的 `Network.request` 已显式传 `timeout`（`resolveImageRequestTimeout()` 对任何入参封顶 **55s**），`withTimeout` 与文案同值，删掉 180s 假保险丝与「90s」错文案；S3 四档 `sr_scale=1` 确认显式带 `verify_ocr:false` 走快速通道（后端契约早已存在、`server/dist` 已含字面量 ⇒ **零后端改动**），x2 高清扩展的 OCR 守门一字不动；超时按 D-131 独立弹窗说人话。M148 13/13 + 全量 208/208。🔴 **但 p50/p95 仍未实测、真机是否仍触发 55s 超时弹窗仍未知**，且快速通道不再自动回退劣化图 ⇒ **本项仍是 P0 真机阻断项**，不得据门禁通过宣称「风险已解决」。已上传的 `2026.11.30.3` **不含 D-198 代码**，拿它测等于测旧包；下一次上传前须重新 `build:weapp` 刷角标。**23:5x 更新**：结构性问题已由 **P-076 / D-199** 在代码层解决（x2 与 auto 改走 `POST /api/jobs` 轮询，见 §12.7）。**12-01 08:0x 更新**：后端已按差集换 dist + 重启、前端已上传 `2026.12.1.1`、M17 对生产 16/16（x2 真跑 6162ms）⇒ 端到端链路已打通，**但真机冷态与 p50/p95 仍未实测**，本项仍不能销账。
   > 16:5x 历史快照（保留作证据，勿再当现状）：`processImage()` 的 `Network.request` 未传 timeout（`api.ts:2299`），`network.ts:75` 原样透传 `Taro.request` ⇒ 微信 60s 硬顶先掐断；`withTimeout(..., 180000)` 是纯 JS 定时器（`api.ts:112`），180s 是假保险丝（`jobs.ts:8-17` 早已写明）。且 `JobType` 无 image ⇒ §3.4 的 `POST /api/jobs` 轮询兜底目前做不到，补它要动后端 5–6 个文件 + 换生产 dist + 重启 `gk-api`，列为未来 p95 真超限时**单独立项**的治本路径。
3. **P1｜B-1 入口日志取证**：真机拍一张 A4，看 `[B-1][入口尺寸]` 里 `sizeType=original` 实际给到的长边。
4. **P1｜`ocrFallback` 后 S3 的收益口径**：后端原样返回时 `fresh=false`，S1a/S1b 会走重传；需真机确认「基础模式改后端」在回退图上的实际观感，别把「高清没用」放大。
5. **P2｜C1/C5/C6 的端到端半边**：待体验版可连时，用 `storage.readOriginalFor` 补一条真读库断言（当前 M147 只锁尺寸机理 + 决策 + 源码一致性）。
6. **P3｜文档**：B-2 / 原报告勘误 / 10.5 收口已完成，无剩余文档项。

---

## 十二、S3 + 灰度开关 + C1–C7 落地记录（2026-11-30 15:20，= D-197）

> 状态：**已实施、已上传开发版 `2026.11.30.3`（16:5x，见 §12.5）**；未提审、未发正式版、**未真机验收**。后端零改动、无需重启 `gk-api`。验证模块 **M147 11/11**；相关全量回归 **195/195**。

### 12.1 S3：基础模式确认改走后端（§3.4 / G4）

| 项 | 落地 |
|---|---|
| 决策函数 | `src/lib/highres-export.ts` 新增零依赖纯函数 `planPresetConfirm()`：四条否决（hd / original 不接管、开关关、无原始底稿、未知模式），其余四档一律 `backend` |
| 组件接线 | `onConfirmEnhance()` 改为按 **`activeMode`** 统一决策；后端调用 `handleAi('enhance', label, { enhance_preset: preset, sr_scale: 1, enhance_strength, gentle_fallback: true }, false, enhanceBase \|\| currentSrc)` |
| 原始底稿 | 🔴 `sourceOverride = enhanceBase \|\| currentSrc` 是硬要求：主图此刻是 `pickEnhanceModeLocal` 产出的 **1365 本地预览**，拿它当后端输入等于把低分永久固化（M147 C4 / M108 C5 锁） |
| 预览定位 | 面板加一行「预览用于选择效果；点「确定」后按原图重新处理」，不承诺所见即所得；不露阈值/一致性/OCR/识别率（D-131），且**只在开关开启时渲染**（关闭时本地预览即成品，说了就是撒谎） |
| 高清扩展 | 仍走 `runEnhance(true)` → x2 超分；「原图」仍只回底稿。S3 不接管这两档 |

**顺带修掉一个既有缺陷**（核对时发现的，提案未记）：旧 `onConfirmEnhance` 把 `shouldUseBrightenFullRes(activePreset)` 放在最前面抢分支。面板默认档就是 `brighten`，而点「高清扩展」只 `setActiveMode('hd')`、**不**改 `activePreset` ⇒ 点「确定」永远命中增亮路径，`activeMode === 'hd'` 分支进不去。现按 `activeMode` 判定，四档共用同一出口。

### 12.2 灰度开关 `editorBackendExport`（§五 / §七）

| 项 | 落地 |
|---|---|
| 默认 | **on**（提案白纸黑字；默认关等于 S2/S3 没发货）。`EDITOR_BACKEND_EXPORT_DEFAULT = true` |
| 判据 | `resolveBackendExportFlag()` 只认真布尔，脏值（`'true'` / `1` / 空串 / null）一律回落默认；与 `pickRememberedFlag` 同口径但留在零依赖文件供 verify 真跑 |
| 胶水 | `src/lib/editor-export-flag.ts`：`Taro.getStorageSync('gk_flag_editor_backend_export')` + try/catch 回落；提供 `setEditorBackendExport(false)`。**免发版回滚**：开发者工具 Storage 面板把该 key 设为布尔 `false`。仅本机、不上传、不跨设备、不进数据库，**面客不加开关 UI** |
| 管辖 | 只管「本提案新引入的后端导出链路」：`planHighResExport(backendEnabled)`（S2 旋转/裁剪）+ `planPresetConfirm(backendEnabled)`（S3）。**不管已发货的 S1a/S1b 复用 key 归档**——那条有独立 `fresh` 幂等守卫且经生产真 API 实测，绑进来会让「关开关」语义混杂 |
| 关闭效果 | S2 强制 `local`（连「有 key 必走后端」也让位）、不新增上传；S3 回「本地预览即成品」。本地加工会把 `currentRef.key` 置空 ⇒ 保存/确认自然重新上传，**行为完全等价于 S2/S3 之前**（M147 B2 锁） |

### 12.3 C1–C7 七条验收用例（§6.1）

新增 `server/scripts/verify/modules/147-p073-c1-c7-s3-and-backend-flag.mjs`，**11 条**（C1..C7 + A0 + B1–B3）。真跑而非数正则：

| 用例 | 真跑内容 |
|---|---|
| C1 | sharp 真造 x2 成品与 1600 display，量长边差；真跑 `planConfirmReturn`；源码锁「复用分支无 `uploadImage`」 |
| C2 | sharp 真跑 2400×3200 `rotate(90)` + `extract(FULL_BOX)`，量输出 3200；对比 1365 墙 |
| C3 | sharp 真跑 3/4 幅面 `extract`，量输出 == 选区像素且 >1365 |
| C4 | **单编并真跑后端 `enhanceImage(scale=1)` 四档**（bw/gray/brighten/enhance），断言输出长边 == 输入；真跑 `planPresetConfirm` 四档 |
| C5 | 五步行为序列真跑 `planConfirmReturn`，只有「后端本次产出新图」那一步可复用 key |
| C6 | 快照模型真跑 src/key/thumbKey/meta/fresh 还原 + 源码锁 `handleUndo` |
| C7 | **从组件源码抽出 `composeCrop` 函数体真跑**两次/三次框叠加（不改动组件、避免破坏 M78/M144 静态锁） |

⚠️ **诚实边界**：C1/C5/C6 的「从库里读 original / 真机点保存看落库条目」需要生产 API 或体验版，本地 verify 不连生产（红线）。M147 锁的是三档尺寸机理、决策函数与源码一致性；**另半边仍列在 §11.8，不得宣称端到端已验收**。

### 12.4 验证、改动清单与**仍未做**

```
node scripts/verify/run.mjs M18 M63 M70 M91 M108 M130 M133..M147
→ 195 用例 / 195 通过 / 0 失败（16.4s）
npm run tsc        → 0 错      npm run lint:build → 0 warning
npm run ui:check   → 违规 0 项 / 98 文件    npm run build:weapp → ✓ built in 12.49s
```

三条旧断言按 S3 新语义更新（**不是假失败，是实现契约变了**）：M108 C3/C5 锁的 `shouldUseBrightenFullRes(activePreset)` 与 `handleAi('enhance','增亮')` 字面量、M143 E3 锁的 `enhance_preset:'brighten'` 字面量、M145 B1 锁死的双具名 import。均改为「锁同一语义的新写法」，并补 M147 交叉锁。

**仍未做（12-01 更新）**：① ~~上传开发版~~ 已完成（§12.5 / §13），**6.3 真机五项仍待做**；② S3 的 p50/p95 实测与 `ocrFallback` 判据复核（§9.6）；③ B-1 真机入口尺寸取证；④ C1/C5/C6 的端到端读库半边；⑤ 冷态 x2 ~37s。后端已在 12-01 因 P-076 换 dist（§13），**未 push、未提审、未真机验收**。

### 12.5 发货回写：上传开发版 `2026.11.30.3`（2026-11-30 16:5x，= D-197 §七）

> 思傅授权范围：**仅上传开发版**。未提审、未发正式版、未 push、未换 `server/dist`、零生产写入、后端零改动。

| 环节 | 结果 |
|---|---|
| 门禁① | `release-check --dev` **10 通过 / 2 警告 / 1 阻断**：角标 `118b8b6` ≠ HEAD `1c8caac`（上轮 `dist` 早于最后 4 个 commit） |
| 构建 | 重跑 `build:weapp` ✓ 9.58s，`gen-build-meta` 刷为 `1c8caac` |
| 门禁② | 复核 **11 通过 / 2 警告 / 0 阻断**（主包 1053 KB / 余量 995 KB；两警告＝隐私校验关闭、本机备份副本 756h，均为历史常态） |
| 产物 | `dist` 21 个 JS：S1b / B-1 / S3 六条 reason / `gk_flag_editor_backend_export` / 面客文案 / `sr_scale` / `hasBase` 全命中 `dist/common.js`；`__usePrivacyCheck__=false` 开发态。上轮函数名 MISS 系打包改名/内联，**代码在包里** |
| 通道 | 端口由 `.ide` 动态读得 `15778`，确认由 `wechatdevtools` 真实 LISTEN + CDP 9222 ⇒ GUI 真通道（非 headless，避开 D-062/D-065 `code 10`）；`islogin {"login":true}` 才传 |
| 上传 | `-v 2026.11.30.3` ⇒ **`√ upload` RC=0**，TOTAL **1.2 MB / 1,210,130 Byte**，AppID `wx48bf5ba9bae0bf39`；`cli open` 重载 RC=0。脚本 `.tmp/upload-d197.mjs`（gitignore），工作区干净、HEAD 仍 `1c8caac` |

**🔴 上传前静态复核新查实的高频风险（未实测）**：`processImage()` 未给 `Network.request` 传 timeout ⇒ 微信 `wx.request` 默认/最大 **60s** 先掐断，`withTimeout(180000)` 只是 JS 假保险丝；`JobType` 无 image ⇒ §3.4 轮询兜底做不到（要动后端）。后端 `ocrVerifyEnabled` 默认开、两次 OCR 校验是主要耗时，`sr_scale=1` 省放大但省不掉校验。**S3 之前只在「高清扩展」偶发，之后四个基础档每次「确定」都走** ⇒ 真机首测头号观察项；异常用 `gk_flag_editor_backend_export=false` 免发版回滚。⛔ 未实测 p50/p95，不得断言已发生；也不得因上传成功宣称「已保真」。

**顺带排除虚惊**：`compressImage(rawSource)`（1842）看似二次压 `enhanceBase`；diff 显示旧 D-150 brighten 路径同样未传 `skip_editor_compress`（非本轮回归），且该函数对远程 URL / 长边 ≤ `maxSide` 直接返回（1700/1706），2019 行另处理「预压产出另一文件 ⇒ key 置 null」。S3 未引入新劣化。

### 12.6 60s 硬顶止血：P-075 / D-198 代码层补完（2026-11-30 18:0x）

> 状态：**代码完成、本地构建通过、未上传新包**；后端零改动、未 push、未提审、未真机验收。
> 授权：思傅「修复微信 60s 硬顶风险」→ 选 **「前端快速通道 + 止血」**（否决 jobs 轮询：要换生产 dist + 重启 `gk-api`）。

| 项 | 落点 | 结果 |
|---|---|---|
| D1 快速通道 | S3 `runBackendPreset()` 显式 `verify_ocr: false`；`api.ts` 用 `resolveVerifyOcrFlag()` 三条件硬闸（`enhance` + `sr_scale=1` + 显式 false）才透传 | 后端契约 `ProcessImageDto.verify_ocr` 早已存在、`server/dist` 已含 `verify_ocr !== false &&` ⇒ **零后端改动**；x2 高清扩展不带此参数 |
| D2 守门不拆 | `runEnhance`（`sr_scale=SR_SCALE`）一字未动 | M148 C2 反向锁「全组件只有一个调用点声明关闭守门」 |
| D3 止血 | 新建 `src/lib/image-request-policy.ts`：`resolveImageRequestTimeout()` 对任何入参封顶 **55s**；`Network.request` 显式 `timeout`；JS 层 `withTimeout` 同值同源文案 | 清掉 180s 假保险丝与「90s」错文案；超时独立走 D-131 人话弹窗，**不复用**「文字不易识别」 |

**验证**：M148 **13/13**（A0 单编真跑纯函数；36 组穷举三条件硬闸只有 1 组放行；源码锁；后端契约 + dist 字面量；面客文案禁词）；相关全量 `M18/63/70/91/108/130/133–148` = **208/208**；`tsc` 0 错、`lint:build` 0 warning、`ui:check` 0 违规 / 98 文件、`build:weapp` ✓ 9.58s；`release-check --dev` **11 通过 / 2 警告 / 0 阻断**，角标 `7204498` = HEAD。产物 `dist/common.js` 里 `55e3`、三条件硬闸内联、`verify_ocr:!1`、`timeout:l` 与 `withTimeout(..., l, Fs)` 同值全部命中，`__usePrivacyCheck__=false` 仍开发态。

**首跑真缺陷两条（非假失败）**：① `resolveImageRequestTimeout(0.5)` 被 `Math.floor` 成 0 ⇒ 钳到 `[1, 55s]`；② M148 C2 把 JSDoc 里的契约说明数成第二个调用点 ⇒ 改按代码行统计，并顺手把注释措辞改清楚。

**⛔ 诚实边界**：55s 不是解法、只是让失败提前 5s 明确发生，微信 60s 硬顶仍在；p50/p95 未实测、真机是否仍超时未知；快速通道**不再自动回退劣化图**，质量责任改由「用户已看预览并主动选档」承担。已上传的 `2026.11.30.3` 不含本轮代码；下次上传前须重新 `build:weapp` 刷角标。⛔ 不得宣称「60s 风险已解决」「已保真」或「端到端已验收」。

### 12.7 60s 硬顶的结构性修复：P-076 / D-199（2026-11-30 23:5x，代码完成未发货）

> 定位：§12.6 是**止血**（让必败的等待提前 5s 明确失败），本节是**换通信结构**（不让一条连接承担 100 秒的活）。
> 授权：思傅「着手修复完善微信 60s 硬顶风险，不是隐藏或延缓相关问题」→ 五题拍板 Q1=②(x2+auto)、Q2=默认 on、Q3=①、Q4=①(完成即停)、Q5=①(保留同步兜底)。

| 项 | 落点 | 说明 |
|---|---|---|
| 新任务类型 | `jobs.types.ts` 加 `image-enhance`（TTL 240s、阶段文案）、`jobs.controller.ts` 白名单、`jobs.service.ts` 的 `executeImageEnhance()` | **无迁移**：`async_jobs.type varchar(32)` 无 CHECK |
| 接入范围 | 仅 `auto` 与 `enhance + sr_scale=2`（x2） | S3 四档（`sr_scale=1`）P-075 后已秒级，接进来只白慢 1~2s ⇒ `shouldUseImageJob()` 明确返回 false |
| 灰度 | `gk_flag_image_jobs` 默认 on，关闭即回同步（含 55s 止血） | 设备级、免发版回滚，语义独立于 `editorBackendExport` |
| 请求体同源 | 抽出 `buildProcessImageBody()` 供同步与异步共用 | 杜绝两条通道参数漂移；M149 B1 锁「两处都调它」 |
| 守门 | `verify_ocr` 原样透传，缺省即不传（默认开） | 任务分支拒绝弃用的 `multi_modes`，防止一次 ingest 5 张图 |

**验证**：M149 **18/18**；相关全量 `M18/63/70/91/108/130/133–149` = **226/226**；`tsc` 0 错（前后端）、`lint:build` 0 warning、`ui:check` 0 违规 / 98 文件、`build:weapp` ✓ 13.47s；产物命中 `gk_flag_image_jobs` / `image-enhance` / `走异步任务（绕开 60s 硬顶）`。

**⛔ 当时的边界（23:5x，比 §12.6 更要紧）**：后端未换 dist、前端未上传 ⇒ 端到端跑不通；发货顺序必须**后端先、前端后**（前端先上会被白名单拒 400）。M17 新增的三条运行时用例当时无法执行。

**✅ 12-01 08:0x 已解除（见 §13）**：后端差集换 6 个 dist 文件 + sha256 6/6 零差异 + 重启；前端门禁 0 阻断后上传 `2026.12.1.1`；M17 对生产 **16/16**（三条 P-076 用例全过，x2 真跑 6162ms、结果结构同构）。⛔ 但冷态 ~37s 与真机五条未验，仍不得说「60s 已解决」。

---

## 十三、最终发货与生产验证（2026-12-01 08:0x）

### 13.1 本提案与后续两项的关系

| 项 | 本提案负责 | 后续提案负责 |
|---|---|---|
| **P-073** S1a/S1b/S2/S3 | 「预览当成品」：五个出口改为后端产出 + 复用 key，本地 Canvas 只预览 | — |
| **P-075 / D-198** | S3 四档现在每次确认都走后端，耗时风险被放大 | 55s 显式超时 + 四档 `verify_ocr:false` 快速通道（止血） |
| **P-076 / D-199** | x2 与 auto 仍是用户主动点选的处理路径 | 新增 `image-enhance` JobType，改走取号 + 轮询（结构修复） |

### 13.2 发货证据

- **后端（先发）**：整目录差集 214 个 `.js`，**仅 6 个变动**——`jobs/{service,controller,types}.js`（D-199 本体）+ `image/{controller,service,image-compat}.js`（早前已批准未发货的 `multi_modes` 拒绝与 x3/x4 取消，非夹带）。备份 `/opt/gk/server/backups/dist-20261201_080400/` → 覆盖 + `chown gk:gk` + `chmod 644` → `sha256sum` **6/6 与本地完全一致** → 重启 `08:04:35`、`NRestarts=0`、`:3000` 与公网 `/api/health` 均 **200**。
- **前端（后发）**：`build:weapp` 刷角标 → `release-check --dev` **11 通过 / 2 警告 / 0 阻断** → 微信 CLI 上传 **`2026.12.1.1`**、`√ upload` RC=0、**1,212,672 B**。产物命中 `gk_flag_image_jobs` / `image-enhance` / `走异步任务` 等特征串，`__usePrivacyCheck__:!1`（开发态）。
- **生产验证**：冒烟 9/10（`POST /api/jobs` `image-enhance` 202、非法 action 与 `multi_modes` 均收敛 failed），M17 全模块 **16/16 / 24.15s**，其中 **x2 真跑 6162ms**、`result` 含 `url`/`key`/`width`/`height` 与同步端点同构。

### 13.3 唯一剩余的「证据缺口」

M147 的 C1/C5/C6 只锁了**本地可复现半边**（尺寸机理 + 决策函数 + 源码一致性）；「从库里读 original / 真机点保存看落库条目」、6.3 五项、B-1 入口尺寸、S3 p50/p95 与冷态 x2 ~37s **全部未做**。加上 mp 后台需人工把 `2026.12.1.1` 设为体验版——**这半边做完之前，「已保真」「60s 已解决」都不许说**。

### 13.4 冒烟顺带查出的既有缺陷（未修）

`AllExceptionsFilter.messageOf()` 只读 payload 的 `message`，而本仓 5 处对象 payload 全用 `msg` ⇒ 限流 429 等文案被洗成 `Http Exception`，payload 的 `data` 也被丢弃。本轮不夹带修，待立项。

---

## 归因六栏（GK-OPS-22 §3.1；工程类提案口径，2026-12-11 补齐）

> 本提案不改学习行为判定（L1 画质与保存链路），判据取**像素级/行为级**（正文 §一已明写"不接受静态断言"）；证据用决策号 + 生产实测，不套 20b 学习科学条目。

### ① 判据

- G1–G6 逐条可测，核心两条：
  - **G5 不许存错图**：任意「处理 A → 本地改 B → 保存」序列，存下的必须是 **B** 的图；
  - **画质不倒退**：编辑产物与源图在可观察层面一致（不被预压/二次编码降质）。
- ⛔ 静态断言不算数——本提案的验收必须是像素或行为证据。

### ② 归因

- **不变量**：图片状态只有一个写入口；`key` 的语义必须指向"当前这份像素"，而不是"当初上传的那份"。
- **约束**：写入分散在多条路径（保存 / 本地编辑 / 后端处理 / 导出）⇒ 任一路径各自赋 key 就会存错图；前端本地编码二次压缩 ⇒ 画质损失。
- **结论**：把写入口收口 + 让本地编辑走后端，是本提案的两条主线。

### ③ 证据

- 决策号：**D-185**；前置口径：D-091（裁剪读 original）、D-106、D-131、D-150、D-184。
- 生产证据：后端 12-01 08:04 按差集换 6 个 dist、sha256 6/6 零差异后重启；前端门禁 0 阻断后上传 `2026.12.1.1`；**M17 对生产 16/16**，x2 真跑 `6162ms` 且 `result` 含 url。
- 证据级别：**生产实测 + 像素/行为级**（强于静态锁）。

### ④ 算子

- **D 降维**：复用既有 `key` 语义与处理管线，只收口写入口，不新建第二套像素引擎（像素真源唯一，见 D-200）。
- **X 禁止**：不新增并行图片引擎、不在前端做二次编码降质、不改判定层。

### ⑤ falsifier

- 出现任一「处理 A → 本地改 B → 存下 A」的序列 ⇒ G5 失效，本提案不成立；
- 保存后放大对比可见额外压缩痕迹 ⇒ 画质保全未达成；
- 换发后 M17 生产不复现 16/16 ⇒ 契约侧被改坏。

### ⑥ 验收断言

- G1–G6 逐条给可测断言（像素级/行为级），⛔ 不用静态断言顶替。
- 生产契约：M17 对生产 16/16；x2 真跑时长与 `result.url` 符合预期。
- 发货形态：后端按差集换 dist、sha256 全等后才重启；前端包角标 = HEAD。
- 已知遗留：`AllExceptionsFilter.messageOf()` 的 `msg`/`message` 口径缺陷**本轮不修**，另行立项（已在上文登记）。
