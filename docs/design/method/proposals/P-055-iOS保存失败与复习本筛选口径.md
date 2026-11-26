# P-055 · iOS 记忆保存全失败与复习本筛选口径混淆（**已实施**）

> 提案号：P-055 ｜ 状态：已实施（2026-11-23） ｜ 日期：2026-11-23 ｜ 关联决策：D-143 ｜ 关联缺口：无（故障修复 + 可见性加固，非学习行为缺口） ｜ 关联证据：生产库 `timeline_items` 实查、`/api/timeline` 实跑、M100/M102

> 触发（原文）：「iOS系统里，记忆中的图片还是显示保存失败，但当前修复好了不能删除的问题；录音功能当前只显示保存失败，格式应该是支持了，但还是不能保存；测试文字也不能保存；iOS的复习本中，点击 近1天时，依然显示的近几天的全部题目；点击只看今天时，显示复习本列表为空，请修复；当前修复中要避免一个问题，即在iOS中进行的修复，不要影响安卓中的相应功能；实现每条平台分支都配静态门禁断言、失败留可复现证据（如魔数 hex/原因码）、生产端到端实跑闭环这三条建议。」

### ① 判据（L1 / L2 / L3）

1. **三类保存同挂 = 最后一步共同代码**：图片、录音、纯文字都在 `onSave()` 末尾写 `payload.occurred_at = new Date(occurredAt).toISOString()`。`occurredAt` 由表单给成 `yyyy-MM-ddTHH:mm`（无秒、无时区）。Android 的 Chromium 宽松解析；iOS 的 JavaScriptCore（微信 WKWebView 同内核）按严格 ISO 解析 ⇒ Invalid Date ⇒ `toISOString()` 抛 `RangeError: Invalid time value` ⇒ 统一被 catch 成「保存失败」。上传与格式本身已通（D-141），所以「纯文字也存不了」是这条共因的决定性证据。
2. **复习本两条「像 bug」实际是口径**：生产库 iOS 号 6 条均在近 24h 内加入复习本（最早 11/22 22:16，另有 1 条 11/21 创建但 11/23 08:10 才加入）⇒「近 1 天」按滚动 24h + `added_to_review_at` 返回 6 条**正确**；6 条 `next_review_at` 全在 11/29–11/30 ⇒ `due_today=0`、列表为空**正确**。「只看今天」文案让人误以为是「今天录入」。
3. 判定层、排程算法、阈值、表结构、`CACHE_VERSION` 全部不动；两个微信号仍按两个正常用户，不合并。

L1/L2 加固；L3 零变更。

### ② 归因（不变量 / 约束 / 准则）

**不变量**
- 任何端写入的时间必须是后端可接受的 UTC ISO；解析不能依赖引擎的宽松分支。
- 同一逻辑在 iOS/Android 语义一致：本地时间按设备本地时区解释；修 iOS 不得改 Android 行为。
- 「滚动 24 小时」与「自然日今天」是两个不同筛选；「今日到期」与「今天录入」也是两件事。
- 失败必须可复现：有原因码、平台、阶段、错误原文；上传失败继续打前 16 字节 hex。

**约束**
- 只有 `src/lib/datetime.ts` 做本地时间解析；保存链路不许按平台分叉（日志读平台只作证据）。
- 新增 `today` 枚举为追加，旧 `auto/day1/day2/day3/week/month/all` 语义不变。
- E2E 必须自建自删，不残留用户数据；软删后仍需库侧复核。

**准则**：GK-OPS-22 L1/L2；D-135/139/141 平台差异三例；D-140 账号隔离口径；M100 既有魔数断言。

### ③ 证据（20b 条目 + 级别）

- **一级（生产库实查，2026-11-23 11:29）**：iOS 号 `ef0db026-37eb…` 的 6 条复习本条目 `added_to_review_at` 依次 11/23 10:32、10:30、10:26、11/22 22:23、22:16、11/23 08:10，全部落在近 24h；`next_review_at` 为 11/29–11/30。
- **一级（生产 API 实跑）**：`GET /api/timeline?scope=review&since=<now-24h>` total=6（与不加 since 相同）；`GET …&due=1` total=0；`GET /api/timeline/review/summary` → `in_book=6, due_today=0, next_due_at=2026-11-29T22:16:55+08:00`。
- **一级（生产日志）**：10:54 后无新的记忆写请求错误行；此前 10:12 上传 400 已由 D-141 修复。纯文字也失败排除上传/魔数路径。
- **一级（引擎差异）**：iOS/WKWebView 用 JavaScriptCore，拒 `yyyy-MM-ddTHH:mm` 与 `yyyy-MM-dd HH:mm`；Chromium 接受。项目内 `formatDateTimeLocal()` 正好产出前者。
- **二级（代码定位）**：`src/pages/memory/edit.tsx` `onSave()` 的 `new Date(occurredAt).toISOString()` 是三种保存共有、且唯一平台敏感的一步。

### ④ 算子（T / D / X）

- **T（变换）**：新增 `src/lib/datetime.ts`，按数字分量手工构造本地 `Date` 并校验日期合法性；记忆页改用 `localDateTimeToIso()`；新增 `MEM-DATE/AUTH/WRITE/UPLOAD` 原因码并在日志与弹窗同时呈现。
- **D（删除）**：删掉记忆页内联的 `formatDateTimeLocal()` 与裸 `new Date(occurredAt)`；删掉误导性的「只看今天」文案与「复习本还是空的」到期空态。
- **X（不变）**：判定层 `question-match.ts`、P0 六条硬闸、排程算法、`CACHE_VERSION`、表结构、两个账号的数据归属。

### ⑤ falsifier

- 若 iOS 真机纯文字保存仍报 `MEM-WRITE` 且日志 `detail` 不是 `Invalid time value` ⇒ 本归因被证伪，需按原因码转向 API/身份排障（不得继续猜日期）。
- 若新增「今天」档返回的条目 `added_to_review_at` 不在本地自然日内 ⇒ 本地 00:00 计算被证伪。
- 若 Android 上保存时间比修复前偏移 ⇒ 跨端语义不变被证伪，回滚时间工具。
- 若 E2E 后库中可见 `D143probe` 记忆 ⇒ 清理失败，禁止声称闭环。

### ⑥ 验收断言

- M100 6/6 不回退；新增 M102 6/6（平台分支台账、原因码、E2E 脚本、安卓非回归）。
- 前后端 `tsc` 0 错、`eslint --max-warnings=0` 0 警、`ui:check` 0 违规、`method:check` H1/H2/H3 过。
- 生产 E2E `d143-platform-smoke.cjs` 全部步骤 OK、`RESULT failures=0`，库侧无可见自检残留。
- 开发版上传成功且未出二维码；未提审、未发正式版、未 push、未 commit。
