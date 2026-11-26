# P-053 · iOS 记忆页媒体上传失败、上传中无法删除、身份口径不一致（**已实施**）

> 提案号：P-053 ｜ 状态：已实施（2026-11-23） ｜ 日期：2026-11-23 ｜ 关联决策：D-141 ｜ 关联缺口：无（故障修复与可见性加固，非学习行为缺口） ｜ 关联证据：生产 `journalctl -u gk-api`、生产 `users`/`memory_media` 实查、M100

> 触发（原文）：「又用iOS的机子进行了测试，图片还是不能上传，应该不是图片大小的问题，请检查（安卓系统中该功能正常，为什么），同时图片未成功上传后，点击图片右上角的叉，显示‘该媒体正在上传’，也删除不掉，所以记忆页面就不能从事其它相关操作；在iOS系统下记忆页面中进行语音录入后，点击保存，显示为不支持该格式，请添加多种音频的支持格式，特别是在iOS下的音频和视频格式；在记忆页面显示‘登录状态已失效，请重新进入小程序’，但点击首页中的‘我的’进入个人页面时，账号一栏显示为‘退出登录’提示，应该是已经登录成功；」

### ① 判据（L1 / L2 / L3）

四条独立问题，不是「图片太大」复发：

1. **后端文件类型白名单过窄**：生产日志 `10:12:46 [POST /api/upload?purpose=memory] 400 不支持的文件类型…`。微信录音在 iOS 上即使请求 `format:'mp3'`，底层（AVFoundation 无 MP3 编码器）实际产出 AAC ADTS / M4A；相册可能是 HEIC/HEIF/AVIF。旧魔数表只有 MP3/WAV/OGG + 基本图片。
2. **上传结果从不回写前端 state**：`uploadOne()` 把成功/失败结果只放进本地 `uploaded[]`，`setMedia()` 只在开始时置 `uploading`。失败后界面永久停在「上传中」，叉子被 `removeMedia()` 拒绝、保存按钮永久禁用。
3. **401 自愈在 iOS 路径上漏网**：`Network.request` 只读对象形式的 `res.data.data.reason`；iOS 偶发字符串响应时读不到 → 不清旧令牌 → 换牌重放仍带旧牌；`withAuthRetry` 对 `uploadFile` 走 `fail` 回调的 401 也不识别。
4. **「我的」保留失效登录态**：`profile.load()` 的 `catch {}` 无条件保留 `gk_auth_state`，于是记忆页报失效、个人页仍显示「退出登录」。这是展示口径问题，不是二次登录成功。

L1/L2 加固；判定层、排程、阈值、题库、表结构零变更；两个微信号仍按两个正常用户对待，不合并、不迁数据。

### ② 归因（不变量 / 约束 / 准则）

**不变量**
- 上传类型只能由魔数决定， multipart filename 后缀（尤其 iOS 无扩展名临时路径）恒不可信。
- 上传的终态必须反映到 UI state：只有 `pending/uploading/done/failed` 四态真实流转，用户才能删除、重试、离开页面。
- 身份只有一份：`gk_auth_token` 是业务请求唯一信任根；`gk_auth_state` 只是展示缓存，不能与服务端结论长期相反。
- 无 RLS 下所有业务查询仍恒带 `.eq('user_id')`；本轮不放宽任何鉴权面。

**约束**
- 微信 `uploadFile` 无 abort API：上传中删除只能登记取消、等结果回来丢弃。
- 网络/5xx 失败不能当身份失效登出用户；只有明确的 TOKEN_INVALID / NEED_AUTH_TOKEN 才降级。
- 魔数表拒绝未知类型时不得记录用户内容，只留前 16 字节 hex 供排障。

**准则**：GK-OPS-22 L1/L2；D-135 401 换牌；D-138 上传体积；D-131 文案说人话；D-140 账号隔离口径。

### ③ 证据（20b 条目 + 级别）

- 生产日志（一级·实查）：今日只有两条上传错误——`08:10:24 413 File too large`（D-139，已修）与 `10:12:46 400 不支持的文件类型…`（本轮）；成功上传不落 Nest 错误日志。
- 生产库（一级·实查）：`memory_media` 今日 0 行；历史 Android 号 `cc6d7b10` 有 image/jpeg、audio/mpeg、video/mp4 各若干，iOS 号 `ef0db026` 无媒体记录。
- 生产身份（一级·实查）：iOS 号 `ef0db026` 为正式号、device `dev_mwq5rq3cpdf3ucxg` 在库，可按 device 重新签牌，不需要账号合并。
- 源码（一级）：`upload.controller.ts detectFileType()` 旧表只有 MP3(`ff fb/f3/f2`)、WAV、OGG 与 PNG/JPEG/GIF/BMP/TIFF；AAC(`ff f1/f9`)、M4A、HEIC 全缺。
- 源码（一级）：`memory/edit.tsx uploadOne()` 的 `return {status:'done'|'failed'}` 从未写回 `setMedia`；`removeMedia()` 见 `uploading` 直接 toast 拒绝。
- 源码（一级）：`profile/index.tsx load()` 的 `catch { /* 校验失败保留本地展示 */ }`。
- 外部事实（二级·公开资料）：微信 iOS 录音即使传 `format:'mp3'` 也常产出 M4A/AAC，与用户「安卓正常、iOS 不支持该格式」的现象一致。

### ④ 算子（T / D / X）

- **T（改）**
  - `server/src/upload/upload.controller.ts`：魔数表补 HEIC/HEIF/AVIF、AAC ADTS、M4A/M4B、FLAC、AMR、CAF、MOV/3GP；拒绝时打前 16 字节 hex；`contentType` 魔数优先（docx 例外）；导出 `detectFileType` 供运行时自检。
  - `src/pages/memory/edit.tsx`：录音按平台请求 `aac`/`mp3`；上传前 `sniffFileType()` 读 24 字节定后缀与 MIME；结果回写 state；上传中可删并登记取消集合。
  - `src/network.ts`：401 reason 兼容字符串；`NEED_AUTH_TOKEN` 且确实带牌也清；upload/download 的 `fail` 回调识别 401 换牌重放。
  - `src/services/auth.ts` + `src/pages/profile/index.tsx`：仅明确身份失效时降级本地登录态并按 device 重建令牌；网络/5xx 保留展示。
- **D（不动）**：判定层与 P0 硬闸、排程、阈值、`CACHE_VERSION`、表结构、两个微信号的数据归属（不合并）、生产域名与政策版本。
- **X（不做）**：不引入全局事件总线做跨页刷新；不把未知魔数一律放行（安全底线）；不因 4xx 网络失败自动登出用户；不做音频服务端转码（魔数+后缀已足够）。

### ⑤ falsifier

- 再报「不支持的文件类型」但日志里没有新的 16 字节 hex ⇒ 诊断链失效。
- iOS 录音仍显示 `audio/mpeg` 而文件头是 `ff f1`/`ftypM4A` ⇒ 嗅探未生效。
- 上传失败后叉子仍提示「该媒体正在上传」、必须退页才能操作 ⇒ 结果回写失效。
- 记忆页报登录失效而「我的」仍显示「退出登录」⇒ 身份口径未收口。
- 断网时「我的」自动变成未登录 ⇒ 误把网络失败当身份失效，需立即回滚该分支。
- 为看数据而合并两个微信号或放开跨账号读取 ⇒ 立即回滚（违反思傅本轮口径与越权底线）。

### ⑥ 验收断言

- 门禁：新增 **M100 6/6**；M99 6/6（未回退）；前后端 `tsc` 0 错、`eslint --max-warnings=0` 0 警、`ui:check` 0 违规、`method:check` 通过。
- 后端：只换 `upload.controller.js`（备份 `20261123_103840`，sha256 `a4635da4…` 本地/生产零差异后重启，health 200）；生产进程内魔数自检 10/10。
- 前端：开发版 **2026.11.23.3**（1,134,588 B，CLI `√ upload`，未出二维码）；`release-check --dev` 11 过 2 警 0 阻断。
- 回滚：前端回退上一开发版；后端把备份的 `upload.controller.js` 覆盖回去再重启（回滚后 iOS 新格式会重新 400，属预期）。
- 未做：未提审、未发正式版、未 push、未 commit；iOS 真机复测由思傅用 2026.11.23.4 完成。
