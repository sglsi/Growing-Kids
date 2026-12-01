# P-076 · 图片处理真正绕开微信 60s：x2 与 auto 改走 jobs 轮询

## 当前状态速览（2026-12-01 · HEAD `1cdaa27`）

> 本提案已**发货到生产**并完成生产端验证，但**真机冷态未跑**，所以还不能说「60s 已解决」。§零~§五 保留当时的设计与授权边界（「未发货 / 未换 dist」均为 11-30 快照）；现状看本节与 §六/§七。

### 0.1 一句话

把「一件 100 秒的活压进一条 60 秒的连接」改成**取号 + 短请求轮询**：`POST /api/jobs` 新增 `image-enhance` 类型（无迁移），x2 与 auto 提交后立即回 ticket，前端用短 GET 查进度；同步 55s 路径保留兜底（`gk_flag_image_jobs` 关闭即回退）。后端已于 12-01 08:04 换 dist 并重启，前端已上传 `2026.12.1.1`。

### 0.2 已证实 / 未证实

| 范围 | 证据 | 结论 |
|---|---|---|
| 白名单接线 | 生产 `POST /api/jobs` `image-enhance` → **202** | ✅ 服务已认这个类型 |
| 执行器收敛 | 非法 action / `multi_modes:true` 均收敛 `failed`，文案分别为 `action 只支持 auto / enhance`、`multi_modes 已弃用，任务不接受` | ✅ 失败不悬挂 |
| **x2 真跑** | M17 对生产 **16/16 / 24.15s**；x2 用例 **6162ms** 收敛 `done`，`result` 含 `url`/`key`/`width`/`height` | ✅ 通道打通、结果与同步端点同构；⚠️ 命中 OCR 缓存 + 侧车预热，**冷态 ~37s 未验** |
| 真机矩阵 | 冷态 x2 / 热态 x2 / auto 含手动四角 / 中途离开无幽灵轮询 / 灰度关闭回同步 | ⛔ **五条一条未跑**，mp 后台「设为体验版」需人工操作 |
| 轮询负载 / 240s TTL | 冷启是否触发 TTL、GET 次数与服务器负载 | ⛔ 未取 |

**判定**：可以说「结构已上线、生产链路可跑、结果结构对」；⛔ **不能说「60s 已解决」**——只有真机冷态 x2 通过才算闭环。

### 0.3 交付清单（一句话版）

- 后端：`jobs.types.ts` / `jobs.controller.ts` / `jobs.service.ts`；无迁移、无新接口、不动 `image.service.ts`。
- 前端：`api.ts` / `jobs.ts` / `image-editor.tsx` + 新建 `image-jobs-policy.ts`（零依赖判据）+ `image-jobs-flag.ts`（storage 胶水）。
- 门禁：M149 18/18、M148 13/13、全量 226/226、M17 生产 16/16；前后端 tsc 0 错、ui:check 0 违规。
- 发货：后端差集换 6 个 dist 文件 + sha256 6/6 零差异 + 重启；前端上传 `2026.12.1.1`。

> 提案号：P-076 ｜ 状态：**已实施并发货，生产链路已验证；真机冷态未验** ｜ 日期：2026-11-30 ｜ 关联决策：D-199 ｜ 关联缺口：无（工程链路治理，不涉及学习行为缺口）
> 流程依据：`GK-OPS-22` §3.1（六栏）｜ 触发：思傅 2026-11-30「着手修复完善微信 60s 硬顶风险，不是隐藏或延缓相关问题」
> 前置：**P-075 / D-198 的 55s 止血只是延缓**（该提案 §一「代价」第 2 条已自陈）；D-197 §七静态复核查实的链路；P-074 §一实测耗时
> 拍板记录：Q1=②（x2 + auto）、Q2=**默认 on**、Q3=①（沿用 jobs 全局 3 / 单用户 2）、Q4=①（代码+门禁+本地回归完成即停，等授权再发货）、Q5=①（保留同步 55s 兜底）
> 状态边界（23:5x 当时）：后端源码已改但未换 dist、未上传开发版。**12-01 08:0x 已发货并生产验证**（见 §6.1/§七）；⛔ 真机冷态未验，仍不得宣称「60s 风险已解决」。

---

## 零、要解决的问题

微信 `wx.request` / `wx.uploadFile` 的超时**默认与最大都是 60s**，业务侧调不大（平台硬顶）。P-075 用 55s 显式超时 + `verify_ocr:false` 把常见路径压到几秒，但**硬顶没有消失**，只是让必败的等待提前 5s 明确失败。本轮要的是让请求**在结构上不依赖单条长连接**。

### 为什么 60s 一定不够：后端自己的预算就允许超过

| 环节 | 预算上限 | 出处 |
|---|---|---|
| 侧车唤醒 `IMG_OCR_WAKE_MS` | 45s | `image.service.ts` |
| OCR 一致性校验 `IMG_OCR_TIMEOUT_MS` | 45s | `image.service.ts` |
| 重任务排队 `IMG_SR_QUEUE_TIMEOUT_MS` | 20s | `image.service.ts` |
| 朝向判定子进程 `OCR_TOOL_TIMEOUT_MS`（**auto 专用**） | 120s | `image-orient.ts:223` |
| 增强本体（超分 + 图像域指标） | 几秒～十几秒 | P-074 §3 |

⇒ x2 高清扩展理论最坏可超 100s；auto 在朝向子进程 + UVDoc 侧车同时变慢时可超 150s。**这不是任何前端 timeout 参数能弥合的差距**（P-074 生产实测：x2 热态 ~19.5s、冷态起步 ~37.5s、历史 20–49s）。

### 接入范围为什么是 x2 + auto（Q1=②）

两者都是**用户主动点选**的操作，不是每张图的必经流程：

| 项 | 事实 |
|---|---|
| 入口 | 均为 `AI_ACTIONS` 按钮（`image-editor.tsx:322-323`）；智能高清面板默认 `activeMode='original'`，注释「点开不做任何处理」 |
| x2 | 智能高清面板里的子选项 `HD_EXTENSION`（`:367`），用户显式选中才走 `runEnhance` |
| auto | 拍歪了才点的按钮；`confirmQuad`（手动四角）也走 `auto` |
| 唯一「自动」路径 | `autoAction` 是外部入口（首页/识别页按钮）打开编辑器时带上的参数，仍是用户点那个按钮发起 |

选它们的理由是**耗时证据**，不是「必须」：

- **x2**：超分 + 两次串行 OCR 一致性校验，**唯一带 OCR 守门**的路径，P-074 有生产实测。
- **auto**：四角检测不命中时（纸面占满画面是常态）默认走 `rectifyBySidecar()` 调同一个 `gk-ppsv3` 侧车（`image-dewarp.ts:405-409`），且朝向判定会调 `ocrAngleFromSidecar()`（`:343`，子进程预算 120s）。风险真实存在，只是没有生产实测。

**不在范围内**：S3 四档基础模式（`sr_scale=1`，P-075 后已是秒级）、裁剪、旋转、去手写。这些不走本提案的通道。

---

## 一、五条已定决策

| # | 决策 | 含义 |
|---|---|---|
| **Q1** | ② x2 + auto 一起接 | `enhance` 仅当 `sr_scale === 2`；`auto` 全部（含手动四角） |
| **Q2** | 灰度**默认 on** | `gk_flag_image_jobs` 设备级前端开关；默认开启，关闭即回同步路径（含 55s 止血），免发版回滚 |
| **Q3** | ① 沿用 jobs 现有闸门 | 全局 3 / 单用户 2，与 `ocr-page`、`doc-recognize` 共用；不单独给 image 限流 |
| **Q4** | ① 代码完成即停 | 代码 + 门禁 + 本地回归完成后停下，**等授权**再换 dist / 重启 / 传开发版 |
| **Q5** | ① 保留同步兜底 | `/api/image/process` 端点不删，灰度关闭或旧包照常可用 |

**为什么 auto 连手动四角也接**：手动四角本身是纯几何（快），但 `straightenImage()` 在四角判断之前**先跑朝向判定**，`ocrAngleFromSidecar()` 的子进程预算 120s。只接「无四角」分支会留下一个看起来快、实际可能卡住的路径，规则也会变复杂。统一接更好验证。

### 灰度开关管什么、不管什么（Q2）

`gk_flag_image_jobs` 只决定**这一次请求怎么等**，不决定处理不处理：

| | 开关 on（默认） | 开关 off |
|---|---|---|
| x2 高清扩展 | 提交 ticket → 短请求轮询 | 同步 `processImage`（含 55s 止血） |
| auto 自动调正 | 同上 | 同上 |
| S3 四档 / 裁剪 / 旋转 / 去手写 | 不受影响（本就不走本通道） | 不受影响 |

后端处理逻辑（含 `verify_ocr` 守门）两条通道**一字不差**，变的只是等待方式。默认 on 的理由：与 `editorBackendExport` 已跑通的范式一致，且同步路径作为兜底一直在；默认 off 需要两次发版才能全员生效。

---

## 二、明确不动清单（防扩散）

- ⛔ 不改 `image.service.ts` 的处理逻辑，不改 `verify_ocr` 守门语义，不动 `enhance()` / `straighten()` 内部。
- ⛔ 不删、不改 `/api/image/process` 同步端点（Q5：旧包与灰度关闭都靠它）。
- ⛔ 不加数据库迁移：`async_jobs.type` 是 `varchar(32)` 且**无 CHECK 约束**（`migrations/0020_async_jobs.sql` 只有 `status` 有 CHECK），`image-enhance` 13 字符放得下。
- ⛔ 不引队列中间件（Redis/BullMQ）：单机部署，**进程重启丢任务**的边界原样保留并如实告知。
- ⛔ 不动 `MAX_CANVAS_SIDE=1365`、不动 D-150「单图不放大」、不改 `editorBackendExport` 语义。
- ⛔ 不动 `question-match.ts` / 判定层 / 加权求和，不接向量库 / Reranker / LLM 兜底。
- ⛔ 不 push、不提审、不发正式版、**不换 `server/dist`、不重启 `gk-api`**（Q4：等授权）。

---

## 三、实施落点（5 个代码文件，无迁移）

| # | 文件 | 动作 |
|---|---|---|
| 1 | `server/src/jobs/jobs.types.ts` | `JobType` 加 `image-enhance`；`JOB_TTL_MS` 240s；`JOB_STAGE` 阶段文案；新增 `ImageEnhanceJobParams` |
| 2 | `server/src/jobs/jobs.controller.ts` | `TABLE_OF_TYPE` 白名单放行；错误提示的类型列表同步 |
| 3 | `server/src/jobs/jobs.service.ts` | `JOB_TYPES` 加类型；`execute()` 加分支，按 `action` 调 `imageService.straighten/ enhance`，失败按 `IMG_PIPELINE_MODE` 与同步端点同口径回退 |
| 4 | `src/services/jobs.ts` | 前端 `JobType` 加 `image-enhance`；`POLL_MAX_MS` 250s |
| 5 | `src/components/image-editor.tsx` | `handleAi` 内按灰度 + 动作选择 jobs 或同步；错误按 D-131 分流；轮询阶段文案更新 loading |
| 6 | `src/lib/image-jobs-policy.ts`（新建，零依赖） | `IMAGE_JOBS_FLAG_KEY` / 默认值 / `resolveImageJobsFlag()` / `shouldUseImageJob()` / `resolveImageJobErrorMessage()` |
| 7 | `src/lib/image-jobs-flag.ts`（新建） | Taro storage 读写胶水（分层口径同 `editor-export-flag.ts`） |

> 计数说明：第 6/7 是新文件，第 1–5 是既有文件；相对 P-075 §一估的「5–6 个文件」少一个——`image.service.ts` **不需要改**，因为 `JobsService` 早已注入 `ImageService` 且 `ocr-page` 就在直接调它。

### 关键设计：参数构造与同步端点共用一套

`api.ts` 的 `processImage()` 里有一段「按动作拼 extra」的逻辑（`sr_scale` / `enhance_preset` / `verify_ocr` 三条件硬闸 / `manual_corners` …）。若 jobs 分支自己再拼一遍，两条通道的请求体就会漂移。因此抽出 `buildProcessImageBody(action, imageUrl, opts)`，同步与异步**共用同一个函数**，M149 锁「两处都调它、没有手拼」。

### 执行器与同步控制器的等价性

`ImageController.process()` 的 dispatch 是：`erase_v2 → eraseV2`、`auto → straighten`、`enhance → enhance`，且 `hybrid` 模式下失败回退 `process()`（限流类错误除外）。jobs 的 `execute()` 必须**同口径**，否则同一个开关下两条通道行为不一致。M149 用源码锁固定这两处分支集合相同；若将来 Controller 改 dispatch，门禁会失败提醒同步。

---

### ① 判据（L1 / L2 / L3）

**主判据 L1（工程硬约束）**：微信 `wx.request` 超时默认与最大都是 **60s**，且后端自身预算（侧车唤醒 45s、OCR 校验 45s、朝向子进程 120s）**允许单次处理超过 60s**。⇒ 任何「调大 timeout」的方案都无效，唯一可行结构是「长活拆成短请求」。

**兼 L2（链路外溢）**：改动跨前后端 7 个文件，且新增了一个**只能在进程内存里执行**的任务类型；进程重启即失效是显式接受的边界，必须对用户可见（报错文案写明「服务已重启，任务中断，请重新发起」）。

**不采信的代理指标**：不以「门禁通过」「构建通过」「接口 202」作为「不再撞 60s」的证据。唯一够格证据是真机墙钟与是否出现超时提示，本轮**未取**。

---

### ② 归因（不变量 / 约束 / 准则）

- **不变量 I-平台**：60s 是微信客户端硬顶，不因业务代码改变。
- **不变量 I-处理**：两条通道调用的是**同一个** `imageService`，`verify_ocr` 守门不变。变的只是等待方式，不是处理方式。
- **不变量 I-部署**：任务只在提交它的进程内存中执行；重启 ⇒ 未完成任务标记 failed。不引队列中间件，不假装还在跑。
- **约束 C-并发**：全局 3 / 单用户 2 与现有任务共用（Q3）；x2 走 sharp 有内存峰值，宿主仅 3723MB，异常时优先看是否是并发打满。
- **约束 C-文案**：D-131——面客不得露阈值、一致性、OCR、识别率、HTTP/statusCode、秒数；任务失败要给人话，不能把「180 秒未完成」这类内部阈值抛给用户。
- **一句话**：问题不是「算法太慢」，是**把一件 100 秒的活压进一条 60 秒的连接**。

---

### ③ 证据（工程证据，非学习科学文献）

| 证据 | 级别 | 内容 |
|---|---|---|
| 平台硬约束 | A | `src/services/jobs.ts` / `jobs.types.ts` / `migrations/0020_async_jobs.sql` 三处文件头同源记录：60s 为默认与最大 |
| 既有可用范式 | A（可复跑） | `JobType` 已有 4 类、`ocr-page` 就是「提交 → 轮询」跑通的；`M17` 锁该框架。⚠️ 现役只有 `ocr-page` / `doc-recognize`；`answer-search` / `search-solve` 入口已于 2026-11-14 下线，属存量代码，⛔ 不得当「现在跑通四条」举例 |
| 后端预算可超 60s | A（源码常量） | `IMG_OCR_WAKE_MS` 45s、`IMG_OCR_TIMEOUT_MS` 45s、`IMG_SR_QUEUE_TIMEOUT_MS` 20s、`OCR_TOOL_TIMEOUT_MS` 120s |
| 耗时量级 | B（历史生产实测） | P-074：x2 热态 ~19.5s、冷态起步 ~37.5s、20–49s；样本为方向性证据，不得据此算 p95 |
| 免迁移 | A（可复跑） | `async_jobs.type varchar(32)` 无 CHECK；只有 `status` 有 CHECK |
| 未取证项 | —— | 真机墙钟、轮询开销实测、冷启 x2 是否触发 240s TTL、离开页面后的幽灵任务量 — **全部未取** |

---

### ④ 算子（T / D / X）

**结论：T（移植既有 jobs 能力到图像链路），不引入新算法、不引入新接口、不加迁移。**

| 约束 | 内容 |
|---|---|
| ① 单一漏斗 | 切换点只在 `handleAi` 内一处；`runEnhance` / `confirmQuad` / 外部 `autoAction` 全部经它，不各自接 |
| ② 纯判据可单编真跑 | `shouldUseImageJob()` 放零依赖文件，M149 直接 tsc 单编执行，不靠正则猜行为 |
| ③ 请求体同源 | `buildProcessImageBody()` 被同步与异步共用，杜绝两套参数拼装 |
| ④ 守门不变 | `verify_ocr` 三条件硬闸（P-075）原样生效；jobs 分支只是把它拼进任务参数 |
| ⑤ 可中断 | `shouldAbort` 用 `aiSeqRef` 代次 + `visible` 探针；放弃时 `removeJob`，不留幽灵轮询 |
| ⑥ 文案人话 | 任务失败/超时统一映射为 `IMAGE_TIMEOUT_MESSAGE` 或「这张图没能处理完，已保留原图」，不露内部阈值 |

**明确不做**：调大任何超时、引队列中间件、删同步端点、给 image 单开并发池、动 `verify_ocr` 语义、给 S3 四档也接 jobs（它们已秒级，接了只是白白多 1–2s）。

**若降为 D 的预案**：只保留 P-075 的 55s 止血（现状），x2 冷态仍会撞 60s；处置是等 p95 实测确认后再评估。

---

### ⑤ falsifier

**若判断错了，会先看到这个**：

> 真机 x2 冷态走 jobs 后，**仍出现「处理时间有点长」弹窗**，或任务在 240s TTL 被判「超时」；或轮询把 `gk-api` 打出明显负载，用户体感比同步路径更慢。

⇒ 前者说明瓶颈不在连接而在后端本身（侧车/超分），处置是**回到 P-075 的 55s 止血 + 立新提案治后端耗时**（如缩 OCR 预算、x2 只跑 classical），不是继续加大 TTL；后者说明轮询频率过高，处置是把 `POLL_MIN_GAP` 从 1.2s 调到 2s 并观察。

配套观测口径：
- 只在**含本提案代码的开发版**上测；当时的 `2026.11.30.3` **不含本轮代码**。**12-01 已上传 `2026.12.1.1`，含 D-198 + D-199**，真机请扫这个包。
- 冷态首测最关键（先让侧车空闲 15min 自动 stop 再点 x2），记录墙钟、阶段文案是否推进、是否触发 240s。
- 中途关闭编辑器一次，确认 `removeJob` 生效、无幽灵轮询。
- 免发版回滚：开发者工具 Storage 把 `gk_flag_image_jobs` 设为布尔 `false` ⇒ 立即回同步路径（含 55s 止血）。
- 复核结论写新 D 号并同步 `rules/04`，不得只在对话里口头回退。

---

### ⑥ 验收断言

**M149（新建）+ M17（扩展）**：

| 组 | 断言 |
|---|---|
| A 纯判据（单编真跑） | `shouldUseImageJob()`：开关 off 恒 false；`enhance` 只在 `sr_scale===2` 为 true（1/缺省/3 全 false）；`auto` 恒 true；`erase_v2` / `erase` 全 false；脏入参不抛错 |
| B 源码锁（前端） | `handleAi` 内只有一处通道选择；jobs 分支调 `runImageJob`、同步分支调 `processImage`；`shouldAbort` 用 `aiSeqRef` + `visible`；`removeJob` 在放弃路径；S3 四档不接 jobs；`gk_flag_image_jobs` 默认值为 `true` |
| C 源码锁（后端） | `JobType` 含 `image-enhance`；白名单含且仅多这一个；`JOB_TYPES` 同步；`execute()` 有 image 分支且调 `imageService.enhance` / `straighten`；`verify_ocr` 原样透传不被吞；TTL 240s；`multi_modes` 不被任务分支放行 |
| D 契约与迁移 | `/api/image/process` 仍在；`async_jobs.type` 无 CHECK（读迁移文件）；`JobView.result` 结构可承载 `ImageProcessResult`（`url`/`key`/`width`/`debug`） |
| E 文案 | 任务失败映射不含 D-131 禁词（阈值/一致性/OCR/识别率/秒数/180/240）；不复用「文字不易识别」 |
| F M17 扩展 | 真提交 `image-enhance` 收敛到终态（后端未发货时**显式跳过并标注**，不得假通过） |

**其余门禁**：相关全量回归 `M17 M18 M63 M70 M91 M108 M130 M133..M149`；`tsc` / `lint:build` / `ui:check` / `build:weapp`；`dist` 特征串与 `__usePrivacyCheck__=false`。

**诚实边界（当时）**：以上全是**本地可复现半边**。后端未换 dist，端到端根本跑不通；⛔ 不得据 M149 通过宣称「60s 已解决」。**（12-01 更新：生产半边已由 M17 真跑补齐，见 §0.2 / §6.1；真机半边仍未做。）**

---

## 四、残余风险（诚实列出）

1. **进程重启丢任务**：正在跑的 image 任务会被启动回收标 failed。同步路径同样会失败，只是表现更差（用户看到的是「点了没反应」）。本轮不引队列中间件。
2. **无人引用的产物**：用户中途离开后，后端仍会跑完并把产物 `ingest` 进正式库，形成无引用 blob。同步路径也有此问题，但 jobs 等待期更长、更容易发生；依赖现有 ref_count / 孤儿 GC 覆盖。
3. **轮询负载**：单任务最多约 150 次 GET（1.2s→3s 退避），对 `gk-api` 可忽略但要观察。
4. **并发争抢**：共用全局 3，x2 与 OCR 同时跑可能争 3.7G 内存（Q3 已选沿用，不单开池）。
5. **auto 的 120s 朝向子进程预算**未改：TTL 240s 只是兜住，不解决慢本身。

---

## 五、发货顺序（当时的计划；12-01 已按此执行）

**必须后端先、前端后**：前端先上会被 `jobs.controller.ts` 的白名单拒 400（`不支持的任务类型`）。

1. 换生产 `server/dist`（按 D-147 差集，防夹带）→ 重启 `gk-api` → 打 `/api/health` 与 `POST /api/jobs` 冒烟。
2. `build:weapp` → `release-check --dev` 0 阻断 → 上传新开发版 → mp 后台设为体验版。
3. 真机：冷态 x2、热态 x2、auto（含手动四角）、中途离开、灰度关闭回同步 五条。

---

## 六、实施结果（2026-11-30 23:5x）

**代码**：后端 `jobs.types.ts` / `jobs.controller.ts` / `jobs.service.ts`；前端 `src/services/api.ts` / `src/services/jobs.ts` / `src/components/image-editor.tsx`；新建 `src/lib/image-jobs-policy.ts`（零依赖纯判据）+ `src/lib/image-jobs-flag.ts`（storage 胶水）；新增 `server/scripts/verify/modules/149-*.mjs` 并扩展 `17-async-jobs.mjs`。**无迁移**（`async_jobs.type varchar(32)` 无 CHECK）。`image.service.ts` **零改动**。

| 门禁 | 结果 |
|---|---|
| M149 | **18/18**（单编真跑 `shouldUseImageJob` 72 组穷举 / `resolveImageJobsFlag` 脏值 / `toImageJobError` 超时归一；前后端源码锁；迁移事实；D-131 文案；提案台账） |
| M148（契约变更后） | **13/13** —— 原 D2「⛔ 不得新增 image-enhance」是 P-075 的不越界边界，本提案已由思傅拍板新增，改为锁「P-075 自身边界未被稀释」；原 B3 的硬闸位置随 `buildProcessImageBody()` 抽取同步移动 |
| 相关全量回归 | `M18/63/70/91/108/130/133–149` = **226/226**，旧断言零假失败 |
| 编译类 | `tsc` 0 错（前后端各一次）；`lint:build` 0 warning；`ui:check` 0 违规 / 98 文件；`build:weapp` ✓ 13.47s |
| 产物 | `dist/common.js` 命中 `gk_flag_image_jobs` / `image-enhance` / `走异步任务（绕开 60s 硬顶）` / `已放弃等待` / `读取异步等待开关失败` / `任务超时` / `已停止等待`；`__usePrivacyCheck__=false` 仍开发态；角标 `e0b4b53` |
| 方法门 | `method:check` 仍 137 条历史不合格，**P-076 本身 0 条** |

**首跑两条都是门禁自身的问题（不是产品缺陷）**：① M149 C4 负向断言把源码里「⛔ 不要写成 `dto.verify_ocr = p.verify_ocr === true`」这句**反例注释**当成了代码 ⇒ 先剥注释行再断言（与 M148 首跑同类坑，已固化为写法）；② M148 的 B3/D2 因 `buildProcessImageBody()` 抽取与新增 JobType 而失配 ⇒ 按新契约改锁「构造器内 + 同步端点复用它」「P-075 自身边界未被稀释」，属契约变更随动，非业务回归。

**⛔ 当时未做（Q4 明确边界）**：未换 dist、未重启、未上传开发版、未真机。**M17 的运行时三条当时跑不了**（本地无后端监听、已部署后端不含本代码），不许用 M149 的静态锁冒充。**→ 12-01 已全部解除，见 §6.1 与 §七。**

### 6.1 发货与冒烟（2026-12-01 08:0x，思傅选「后端 + 前端一起发」）

**后端**：整目录差集后**只 6 个文件**（`jobs/*.js` 三个 + `image/image-{compat,controller,service}.js`；后三个是早前已批准但未发货的 `multi_modes` 拒绝与 x3/x4 取消，非本轮夹带）→ 备份 `/opt/gk/server/backups/dist-20261201_080400/` → 覆盖 + `chown gk:gk` + `chmod 644` → `sha256sum` **6/6 零差异** → 重启 `gk-api`（08:04:35、`NRestarts=0`）→ `:3000/api/health` 与公网 `/api/health` 均 **200**。

**生产冒烟 9/10**（真通道）：`POST /api/jobs` `image-enhance` 返回 **202**；非法 `action` 收敛 `failed`，`error=action 只支持 auto / enhance`；`multi_modes:true` 收敛 `failed`，`error=multi_modes 已弃用，任务不接受`。唯一 FAIL 是我自加的「同步端点拒绝文案含 multi_modes」——功能正确（400 已拒），但 `AllExceptionsFilter.messageOf()` 只读 `message` 而本仓全用 `msg`，文案被洗成 `Http Exception`。**既有问题，不夹带修**，已记入 D-199 §九。

**前端**：`build:weapp` → 门禁 **11 通过 / 2 警告 / 0 阻断**（角标 `03a6375` = HEAD）→ 上传 **`2026.12.1.1`**、`√ upload` RC=0、1,212,672 Byte。

**边界更新**：M17 三条运行时用例**已在生产真跑**（`GK_API_BASE=https://deep-root.cn/api`，**16/16 / 24.15s**）：非法 action 83ms、`multi_modes` 81ms、**x2 真跑 6162ms 且 `result` 含 `url`/`key`/`width`/`height`（与同步端点同构）**。⚠️ 6.2s 是命中 OCR 缓存 + 侧车预热的结果，**冷态 ~37s 与是否真不撞 60s 仍靠真机**。真机五条矩阵与 mp 后台「设为体验版」未做 ⇒ 仍不得说「60s 已解决」。

**首跑 15/16 的 FAIL 是用例假设过严（非回归）**：热缓存下第一条任务 161ms 即 `done`，第二次提交无 `pending/running` 可复用故 `deduped=false`；换冷图立刻 `deduped=true`。判据已改为「命中幂等 **或** 第一条已完成」。

---

## 七、最终判定与剩余动作

### 7.1 本轮解决的主要问题

| 问题 | 解决方式 | 完成度 |
|---|---|---|
| 微信 `wx.request` 60s 平台硬顶，x2 冷态 ~37s / auto 更慢必被掐断 | 新增 `image-enhance` JobType，取号 + 短请求轮询；同步 55s 路径保留兜底 | ✅ 代码 + 门禁 + 发货 + 生产链路验证 |
| 任务通道与同步端点参数漂移 | `buildProcessImageBody()` 两通道同源 | ✅ M149 B1 锁 |
| 通道切换散落各处 | `handleAi` 单一漏斗 + `shouldUseImageJob()` 零依赖判据 | ✅ M149 A 组 72 组穷举 |
| 中途离开回填旧图 / 240s 内部阈值面客 | `isJobAborted()` 放弃不回填；`toImageJobError()` 归一文案 | ✅ M149 E 组 + D-131 |
| 灰度回滚 | `gk_flag_image_jobs` 默认 on，设布尔 `false` 即回同步 | ✅ 设备级免发版 |

### 7.2 证据边界（不许越线）

- ✅ **已证**：白名单、执行器、失败收敛、x2 真跑成功、`result` 结构与同步端点同构。
- ⚠️ **未证**：真机冷态墙钟（~37s）、轮询负载、240s TTL 是否在冷启触发、中途离开无幽灵轮询、灰度关闭回同步。
- ⛔ **不得说**：「60s 已解决」「命中提升」「误判归零」。

### 7.3 剩余动作（按顺序）

1. **思傅手动**：mp 后台把 `2026.12.1.1` 设为体验版（CLI 上传只产生开发版）。
2. **真机五条**：冷态 x2（先让侧车空闲 15min stop）、热态 x2、auto 含手动四角、中途离开关编辑器、Storage 把 `gk_flag_image_jobs` 设 `false` 回同步。
3. **观测项**：墙钟、阶段文案是否推进、是否触发 240s、每小时 GET 次数。
4. **复核结论写新 D 号并同步 `rules/04`**；未 push、未提审、未发正式版。
