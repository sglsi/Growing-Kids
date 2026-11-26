# P-060 · 真机「读取开关/加载列表/读取年级设置失败」= 脏令牌把请求打死在发出前（**已实施，未发货**）

> 提案号：P-060 ｜ 状态：已实施（2026-11-23） ｜ 日期：2026-11-23 ｜ 关联决策：D-148 ｜ 关联缺口：无（身份基础设施，非学习行为） ｜ 证据：微信开发者工具真机调试 console、生产日志、编译产物静态审计、M107、M94–M107 71/71

> 触发（原文）：「当前这个账户显示登录成功，但读取不到之前存储的相关信息……表现为微信开发者工具中的真机调试里显示的相关状态为读取开关失败、加载列表失败、读取年级设置失败，你应该能查看到这些信息；前端页面正常但不显示与数据库通信的相关内容……我当前是直接通过开发者工具中的真机调试功能，里面能给出二维码信息，扫描后使用该小程序」。

### ① 判据（L1 / L2 / L3）

1. **这次是前端崩溃，不是 401、不是网络、不是账号数据丢失**：真机调试 console 的三个失败带**同一个异常** `e.split is not a function (In 'e.split(".")', 'e.split' is undefined)`；同一份 console 里另有 `[API Response] 200 {code:200, data:Array(10)}` ⇒ 接口实际成功返回了数据，是前端在**处理响应之前**就抛错。
2. **生产零请求实证**：`journalctl -u gk-api --since 21:00` 只有票据清理，21:00 后**没有任何 `/api` 请求到达** ⇒ 请求在手机端发出前就死了，与 D-146/D-147 的 401、"账号被清理"是**不同的第三类故障**。
3. **根因链**：全仓唯一的 `split('.')` 在 `isTokenExpired(token)`；编译产物 `dist/common.js` 里唯一的 `split(".")` 也是它，且唯一入口是 `currentToken() = read('gk_auth_token')`。真机基础库 **3.7.12**（模拟器 3.17.4）上 `gk_auth_token` 被写成**对象/数组**（响应头同名多次合并、或响应体解析路径差异），`getStorageSync(key) || ''` 挡不住 truthy 对象 ⇒ `token.split('.')` 抛错 ⇒ `tokenForRequest()` 崩 ⇒ `Network.request` 的 async 包装 reject ⇒ 首页三个 fetch（开关/列表/年级）全被 catch 成"加载失败"。
4. **为什么"登录成功却数据全空"**：`gk_auth_state`（含 userId/nickname）是另一份 storage、仍是好的，所以"我的"页显示已登录；而每个数据接口都在 `tokenForRequest` 第一跳崩掉，于是列表/学科/复习本全空。这是**同一份身份的两半**——登录态完好、令牌脏——不是"两个微信号数据隔离"，也不是"账号被清理"。
5. L1（前端身份读取链）加固；L2（数据可见）；L3 零变更。

### ② 归因（不变量 / 约束 / 准则）

**不变量**
- 任何 storage 里的身份值（令牌 / uid / device_id）在跨过业务代码边界时**必须是字符串或空**；脏值等价"没有身份"，走换牌自愈，绝不变成异常。
- 令牌判过期函数是**纯判定**：任何入参都返回 boolean，永不抛异常——一个判定函数没有权利把整个请求链打死。
- "来自网络响应 / 本地存储"的值都不可信，读写两端都要归一（兜底不能只做一边）。

**约束**
- 改动只在 `src/services/auth-bootstrap.ts` 与 `src/services/net.ts`；不动 `src/network.ts` 的带牌/重登结构（D-146 口径不变）、不动服务端、不动令牌格式、不放宽鉴权面。
- `isTokenExpired` 入参由 `string` 放宽为 `unknown`，调用方零改动；判不了就判过期（安全侧），由 `tokenForRequest` 换新牌。
- 安卓本就写字符串，归一化后逐字节不变——**零平台分支**。

**准则**
- 失败留可复现证据（M107 把三条不变量钉成静态断言）；用门禁防回归，不靠人记。
- 不改变面客文案（仍说"加载失败/请稍后重试"），不新增"令牌过期"这类用户无法操作的概念。

### ③ 证据（20b 条目 + 级别）

- **一级（真机 console，微信开发者工具 真机调试 / iPhone 12 / iOS 18.1.1 / 基础库 3.7.12）**：`[ai-settings] 读取开关失败` / `加载列表失败` / `[index] 读取年级设置失败` 三处异常对象 message 完全一致：`e.split is not a function. (In 'e.split(".")', 'e.split' is undefined)`，栈首帧 `appservice.app.js:6827:10826`。
- **一级（同一 console）**：`[API Response] 200 {code:200,msg:"success",data:Array(10)}` ⇒ 后端有数据、前端没接住。
- **一级（生产日志）**：`journalctl -u gk-api --since 21:00` 仅票据清理，无鉴权/业务请求。
- **二级（代码/产物）**：`grep -rn "split('\\.')" src` 仅 `auth-bootstrap.ts:200`；`dist/common.js` 仅一处 `split(".")` 在 `Ko`（即 `isTokenExpired`），唯一调用者 `Ws()`（即 `tokenForRequest`）= `jn()`（即 `currentToken`）。
- **二级（对照实验）**：本地 appservice（基础库 3.17.4）里 `gk_auth_token` 是正常字符串 `v1.<uid>.<exp>.<sig>`、`String.split` 可用 ⇒ 异常只在真机脏值路径出现，与模拟器不复现一致。

### ④ 算子（T / D / X）

- **T（transform，形态变换）**：读侧 `read/getAuthToken/getUserId` 从 `x || ''` 改为 `typeof x === 'string' ? x : ''`；写侧 `write/setAuthToken/captureUserId` 与匿名/重登响应体统一经 `normalizeToken()`。
- **D（delete，删除隐患）**：删掉"truthy 脏值可跨边界"这一假设——`isTokenExpired(token: string)` 改为 `unknown` + 前置类型闸，脏值不再进入 `split`。
- **X（exchange，换牌替代崩溃）**：判不了过期 ⇒ 判过期 ⇒ `tokenForRequest` 清牌换牌（正式号走 `silentRelogin` 回同一 openid），用户看到的是数据恢复，不是"加载失败"。

### ⑤ falsifier

若以下任一为真，则本提案的归因/修法被证伪，须回退重查：
- 修复后真机 console **仍**出现 `e.split is not a function`（说明存在未被归一化的第二条 token 入口）；
- 修复后生产后端**仍**无该真机的 `/api` 请求（说明请求死在别处，与 token 类型无关）；
- 修复后安卓同一路径的行为/请求头出现差异（归一化误伤了正常字符串）。

### ⑥ 验收断言

- **静态**：M107 C1–C4 4/4；M94–M107 共 71/71；`pnpm tsc` 0、`eslint --max-warnings=0` 0、`ui:check` 0。
- **动态（待思傅真机复测）**：新包真机调试扫码进入 → 首页"最近列表/学科分类/复习本"不再空、无 `e.split` 异常；生产后端日志能看到该机的 `/api/settings` 与 `/api/timeline` 200 请求。
- **不宣称**：在拿到上述真机复测证据前，不宣称"命中提升/误判归零/全覆盖"，也不宣称"所有账号问题已根治"——D-147 的后端修复仍未发货。

## 边界

- 本修复**不解决** D-147 的两条后端定时炸弹（匿名滑续期、全表迁移）：那些代码只在工作区，未覆盖生产 `server/dist`、未重启 `gk-api`。
- 本修复**不解决**用户若清了微信缓存/换设备导致 `device_id` 变化的匿名身份找回（设计边界）。
- 未 commit / push / 提审 / 发正式版；本轮只做前端源码修复与验证，打包发货由思傅定。
