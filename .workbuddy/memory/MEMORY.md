# Growing-Kids 长期约定（r80 · 分层索引）

> **结构**：本文件＝索引＋最高优先级红线（系统自动注入）。**详细规则在 `.workbuddy/memory/rules/NN-主题.md`（不自动注入，动相关领域前必读对应文件）**。完整证据＝`MEMORY-full-archive.md`、`docs/reports/`、`proposals/P-NNN`、`docs/design/method/decision-log.md` D-NNN。
> **维护**：新增规则先写 `rules/`；本文件只补「闯祸级红线＋指针」，目标 <10KB。任何 🔴/⛔ 不得从两层中丢失。

## 导航：动什么 → 先读哪个 rules 文件
| 领域 | 文件 |
|---|---|
| 改学习行为/流程/评审 | `rules/00-流程红线.md` |
| 生产/SSH/部署/侧车/转换/微信CLI | `rules/01-环境与发货.md` |
| 数据库/备份/去重/RLS | `rules/02-数据红线.md` |
| 检索判定/P0硬闸/图形/课标/签核 | `rules/03-检索与判定.md` |
| 前端裁剪/光标/LaTeX/页码/隐私拦截 | `rules/04-接口与前端.md` |
| AI开关/品牌/存储/Caddy/健康探针 | `rules/05-AI与品牌.md` |
| 发布/备案/PIPL/真机验证 | `rules/06-发布与验证.md` |
| 排程/年级/CI/本机删除守卫 | `rules/07-其它.md` |

## 🔴 最高优先级红线（明细见对应 rules）
**环境与发货**
- 生产＝L3 `42.192.36.120`；SSH 用 `ubuntu@42.192.36.120`（非 root/ubu）；查删必 ssh、删前备份。本地 `.env` 是云开发库**非现网**。微信 IDE 唯一目录 `D:\AI\Growing-Kids`。
- **commit≠发货≠生产有代码**：前端 `build:weapp`→上传→提审→发版；后端换 `server/dist` 重启 `gk-api`。换 dist＝build→sha256 比对→备份旧→只覆盖点名文件＋`chown gk:gk`＋`chmod 644`→复比零差异→才重启。漏 `ocr-engine/*.py`⇒静默降级。
- 签 token 须 `sudo -u gk bash -c 'set -a; . .env.secrets; node gen-token.cjs <uid>'` 否则 401。`STORAGE_PUBLIC_BASE_URL` 必须 `https://deep-root.cn`。`:8080` 是 Caddy 非 PostgREST；真健康打 `:3000/api/health`。
- 侧车 `gk-ppsv3`（:9301/1.6G）空闲 15min stop、预热 ~17s；`/healthz` 200≠能用。gk-api NoNewPrivileges⇒授权只走 polkit 规则＋`PPSV3_UNIT_SUDO=0`。

**数据**（明细 `rules/02-数据红线.md`）
- 🔴 **删除即物理删除，无回收站（D-156 11-26）**：六张业务表 `remove/removeMany` 全 `delete()`；顺序＝`delete…select('id,file_hash')` →只对真删行 `releaseMany`；⛔ 别再写 `update({deleted_at})`、别重造恢复入口。清理走 SQL `gk_purge_soft_deleted`（0044），三处共用（03:00 定时/备份 `begin` 前/CLI 默认 dry-run）。⛔ 任何「每天重跑再减一次引用」的释放逻辑都不许再出现（旧的就这么把生产 ref_count 减坏：791 vs 活引用 197，1 个 hash 归零仍被活引用）。`ref_count` 只能升不能降（`memory_media` 无 file_hash）。
- 无 RLS⇒查询必 `.eq('user_id', …)`；删除加 `.select('id')` 校行数；真相源只有 `migrations/`；空串≠NULL 回写前 `trim()`；PG text 不收 U+0000⇒`stripNul()`；媒体读端点必 `res.sendFile` 禁 `.pipe()`。备份角色 `gk_backup` 必 `bypassrls`；备份未成功前不 `--apply`；改引擎/切分必 bump 版本。
- 🔴 **备份链（D-154 全闭环 11-25）**：真实目录 `/var/lib/gk/backups`（`/opt/gk/server/backups` 只是手工）；全流式 GKBK v1（26 表/215MB/峰值 592MB）；`KEY-FINGERPRINTS.txt`=`04ce97bcb306`；service 有 `OnFailure`+`MemoryMax`（OOM 时脚本没机会写日志）；swap 4035MB。多代次托管 `KEY-ESCROW-<fp>.txt` 只增不覆盖、备份名带指纹；月度演练 `gk-backup-drill` 每月 1 日 04:30、专用 `gk_drill` 仅 CREATEDB；health-probe >26h 判 FAIL。✅ 异地备份已恢复（11-25 12:00 网盘落地 220,666,604B）。⛔ 禁说"异地备份为 0"——11-04~11-22 共 13 份一直在传，真实问题是 OOM+token 失效**停更 3 天**。值保真两损坏已修（date 少一天/jsonb `[]`→`{}`）；核对 OOM 已改 ctid 500 行/批。派生表按需备份：无快照/有更新/快照被清才纳入，含快照演练 29/29 完整通过 23.9min（8h→24min）；🔴 恢复端见 `derivedSnapshot.included=true` 禁再重建。重复备份去重删 32 个。备份滚动清理（上传校验通过后才删）：db 每天 03:17 **本地 7/网盘 14**、files 周日 03:47 **本地 2/网盘 6**，`--keep-local`/`--keep-remote` 已拆（旧 `--keep N`＝两端同设兼容别名），⛔ 本地 files 份数不得调到 6（3.2G×6=19.2G 爆盘）。派生表按需备份已转**长期正式策略**。
- 🔴 重授权两坑：`<CODE>` 是占位标记、原样粘 bash 当重定向报 syntax error；`read...; echo` 是 bash 语法、PowerShell 直接跑 `echo`＝`Write-Output` 弹 InputObject——必先 ssh 进生产。见手册第 10 节。
- 🔴 D-151/D-152 已发货（D-153）：`0040` 周 GC 五函数＋`migrate.mjs` 读账本前 `pg_try_advisory_lock`；0040 读 `shared_preload_libraries` 必内层 begin/exception 捕获。`0041` 令牌可吊销（4/5 段并存、前端零改）；🔴 判据必库内 `current>0` 非 `claims.version>0`。详见 `docs/reports/数据库审查-建议与完成情况-20261124.md`。

**检索与判定**（判定层一行未动是放行前提，明细 `rules/03-检索与判定.md`）
- 真相源 `shared/question-match.ts`（零依赖单文件，不加 import）。🔴 P0 六条硬闸串联否决、禁改加权求和：≥3 长锚点／题干 ≤6000 字／设问一致／锚点共现限对象内／相邻解析段 ≥8 字不串题号／来源唯一；举证责任倒置。
- ⛔ 不上向量库/Reranker/LLM 兜底（仅判定层）；⛔ 拍照搜题，exact 才放解析；⛔ 已证伪别重走（P-013/P-014，见 rules/03）。
- 🔴 不宣称命中提升/误判归零/全覆盖；样本仅方向性证据、不得算召回率；唯一够格指标＝`0021 review_events`（0 行）。开发版未提审、两门仍关。
- 🔴 图形：定位不到不入库不下发、绝不拿相邻题顶替；公式必须 PDF 渲染；⛔ WMF／`≤→£` 假证伪。

**接口与前端**（逐条明细见 `rules/04-接口与前端.md`）
- 🔴 光标：两个 pnpm 补丁＋`flushSync()`＋丢非字符串 `detail.value`；全仓用 `ui/Textarea`。
- 🔴 键盘避让（D-132）：识别页 ScrollView 输入框必 `onFocus` 调 `kb.reveal('#容器id')`（量容器不量 input）；`adjustPosition={false}` 只在页顶安全；搬动输入框＝连带搬避让。
- 🔴 图片资料搜不到＝设计边界：只查 `name/path`+文字层 `text_content`，图片/扫描件恒空；可明示或离线 OCR 补索引，⛔拍照搜题。下载自家 `/api` 必带 `header: buildHeaders()`。
- 🔴 LaTeX：库存源码真相源；编辑态留源码、展示态过 `latexToReadable()`；PDF 渲染前同源转可读。
- 🔴 回退提示（D-131）：高清校验失败弹窗不露阈值/一致性/OCR/识别率，只说「文字不易识别→已保留原图」；诊断留 `debug.ocrScore/Reason`。
- 🔴 令牌（D-135/145/146）：未登录可用≠无鉴权；401 一律无条件清牌＋`ensureAuthToken(true)`，正式号 401/过期一律 `silentRelogin()`（按 openid 回同账号）绝不换匿名牌；请求首发前必 `tokenForRequest()` 带牌（D-146：旧靠 401 重放被 D-145 早退掐断⇒页面全空），过期牌不发；失败落 `gk_auth_last_fail`。失效令牌仅 bootstrap 忽略。
- 🔴 身份/记忆写链（D-137/138）：匿名壳占 `device_id` 时登录原地升级；正式号占用自动换绑（只清旧号锚点）；记忆写接口必 header+unwrap，多图串行、iOS 选 compressed。
- 🔴 资料索引（D-133/134）：图片/扫描件正文不进检索、逐条明示；`ocr_text` 只进资料库检索、withUrls 必剥、不进判定层/CACHE v17；侧车 :9302 并发1；政策 r12 全员重同意。
- 🔴 页码后端 0 基⇒唯一 `+1`。头像 `avatarUrl` 存对象 key⇒先 `downloadFile` 落本地。>60s 走 `POST /api/jobs`＋轮询。
- 🔴 隐私同意真拦写：`guardPolicy(action)` 与 `guardPrivacy` 串行两道；`<PolicyConsent/>` 首帧；隐私接口失败禁 `catch {}`；面客说「资料库」；tab 页只能 `switchTab`。
- 🔴 文档/上传（D-139/140）：列表必刷新＋序号守卫；跨号看不到是正确隔离；判图用 `getImageInfo` 不看扩展名（iOS⇒413），19MB 守卫。
- 🔴 iOS 媒体/身份（D-141）：录音 AAC/M4A、HEIC⇒魔数覆盖＋400 打 16 字节 hex；401 reason 兼容字符串与 fail 回调；仅明确失效才降级 profile。
- 🔴 混合勾选/离开守卫/跨端时间（D-142/143）：勾几条带几条禁按 kind 丢整页图；⛔裸 `new Date('yyyy-MM-ddTHH:mm')`（iOS Invalid Date⇒存不了），统一 `localDateTimeToIso`；复习本「近24h」按加入时间。
- 🔴 贴边/安全区与草稿恢复（D-144）：贴底贴角按钮让开安全区（`lib/safe-area.ts`，只加不替换）；草稿只在进程被杀/边缘误滑恢复，主动返回走 `clearDraft`。
- 🔴 标签竖排（D-145）：chip 必 `whitespace-nowrap`+`flex-shrink-0` 同时有；媒体失败改部分保存。
- 🔴 拍照增亮（D-150 取代 D-149）：预览图只看效果永不落库；确认走单图 `enhance_preset=brighten + sr_scale=1` 原尺寸不放大；高清才传 scale 2/3/4；禁说「原始像素/99%/识别率」。
- 🟢 打印 D-091~094：底图读 `GK_PDF_RENDER_SCALE`；前端 Canvas2D `MAX_CANVAS_SIDE=1365` 硬墙，治本走 `POST /api/image/crop-box`；页图 216dpi/裁块 227dpi 已发货，存量 11 题不重裁。
- 🔴 **D-200/P-077 图片编辑「预览=成品」（2026-12-01）**：唯一像素实现在 `server/src/shared/preset-pixels.ts`，前端副本由 `scripts/sync-preset-pixels.mjs` 生成、`preset:check` 已进上传门禁（阻断级）——⛔ 别在 `image-editor.tsx` 再写第二套（已删 10 函数）。当前档只有 `activePreset`（`activeMode` 死状态已删）；滑杆 `Record<preset,number>`+`sliderFor()`；`hdBasePreset` 承接高清扩展底层档。请求带 `preset_slider`+`preset_engine:'shared'`，不传即回滚旧管线。**同源实测四档 MAE 0.00**。**黑白按 Q3 改为高对比灰阶**（旧 Sauvola 锚点召回仅 69.2% → 现 100%），⛔ 不再硬二值化。明细 `rules/04`。⛔ 未换 dist／未发版／未真机。
- 🔴 **D-204/P-080 系统不主动放大：`sr_scale` 缺省 1、`conformSize` 只缩不放、高清扩展存储保尺寸（2026-12-02 已发货）**：除用户主动点「高清扩展」，任何环节不放大。①`normalizeSrScale` 旧 `v===1?1:2`＝漏传即静默 x2 ⇒ 缺省改 **1**（旧包 3/4 仍降 2，`'1'/'2'` 按数字）；②`conformSize` 旧无条件 `fill` 回原尺寸（小输出插值假放大）⇒ 改**只缩不放**（任一边不超源即逐字节返回 `action:'none'`，两边都超才 `inside+withoutEnlargement`），返回 `{buffer,width,height,action}`，`process()` 入库/日志用真实尺寸；③x2 成品 2498×3200 曾被入库 `display@1600` 砍回（对外 `key` 指的就是它）⇒ `preprocessImage`/`ingest` 支持 `opts.displayMaxEdge`，`enhance` **仅 `scale===2 && !ocrFallback`** 放宽到 `resolveHdDisplayMaxEdge()`（默认 **2400**＝`HD_DISPLAY_MAX_EDGE`，夹 [1600,4800]，env 可调；2400 档 1874×2400）。实测 display 162KB→**239KB（1.48×，+77KB）**（3200 对照 319KB，未采），`original` PNG 9MB 现状就在存 ⇒ ⛔ 别让 `key` 指 original。保留：`wrongq-render` 2× **仅打印导出**、PDF 216dpi 3.0。门禁 **M155**（7 组，真跑像素/管线）+ M143 B1 断言反转；回归 **151/151**。明细 `rules/04`。**✅ 2026-12-02 22:48 已换 dist（5 文件，`wrongq-render.js` 哈希同故未换）＋重启（NRestarts=0）+ 生产冒烟（默认 1249×1600／高清 1874×2400／original 2498×3200）＋开发版 `2026.12.2.4` 已上传**。⛔ 体验版／提审／发版／真机未做。
- 🔴 **D-203 自动调正整页变形＝UVDoc 后又射影一次，已发货（2026-12-02）**：生产日志实证 `UVDoc 输出 1266×1372`（正常）→ 文本行法又估出**内容包络**四角（纵向仅覆盖 70.8%、上边跨 1043px 下边 630px）→ 输出 **2495×1594**（宽高比 0.917→1.566）。修：①`image-dewarp` 的 `fixPerspectiveFromText` 加 `!rectInfo`——UVDoc 成功即跳过，只留 deskew ②新增 `image/image-perspective-guard.ts`（`coverageVerdict` 两方向各 ≥78%、`shapeVerdict` 宽高比 ±10%/长边 ≤1.25×，M153 真跑）③幽灵轮询完整收口：`runJob` 提交前判 + 提交后二次判删 ticket、`handleAi` 上传后验代次（⛔ 不抛 JobAborted）、`catch` 代次优先、后端 `cancelRequested` 软取消。回归 136/136；M153/M154 各 5 组。**已发货**：后端 3 改 1 新增（sha256 4/4，重启 18:57:29，生产实跑 `1266×1372` 路径 `rectify`）＋前端开发版 **`2026.12.2.2`**。明细 `rules/04`。⛔ 体验版／提审／真机四条未做。
- 🔴 **D-202/P-079 入口归一＝方案 B，已发货（2026-12-02）**：识别页 `chooseMedia` 带 `sizeType:['original']` → `normalizeEntryImage()` 压到 **1600**（`ENTRY_MAX_SIDE` 必须＝服务端 `displayMaxEdge`，M152 锁）→ 预览/几何/OCR/保存**单一副本**（⛔ 方案 C 双副本会让归一化坐标错位）。只缩不放、产物复量、失败回退原图。实测：密排页 828→1600 仅 +0.86s、体积 28→80KB；真实整页耗时持平 ⇒ 代价是体积不是识别时间。改 M143 A4／M145 B7 属**契约反转**不是放宽。回归 `M108 M135 M143-M152` 126/126。**已发货**：后端 dist 2 文件（备份 `dist-d201-20261202_172420`，sha256 2/2，重启 17:24:32，health 200，auto 文案实跑「正在摆正画面」）＋前端开发版 **`2026.12.2.1`**（1,214,956 B，角标 376c554）。明细 `rules/04`。⛔ 体验版／提审／发版／真机六条未做。
- 🔴 **D-201/P-078 自动调正变糊＝源分辨率，不是超分（2026-12-01）**：生产日志实证那次 auto 输入 **400×330**（=690×569 的 thumb；上传 19,286B 与 `blobs/4b/4bf94812…/thumb.webp` 字节数一致），输出 438×369；`straighten` 全程**无放大**。修四处：①`jobRunStage()` 按 action 分档（auto 不再写「高清扩展」）②`src/lib/media-variant.ts#upgradeThumbUrl` thumb→display，编辑器两条开图路径都过 ③几何动作（`action='auto'`／确认四角）不吃 1280 预压（enhance 一字未动）④关闭编辑器即自增 `aiSeqRef`（幽灵轮询真正堵住）。M151 7 组、回归 122/122。⛔ 入口分辨率（识别页默认压缩档≈100dpi）未改，A/B/C 见 P-078 §四。明细 `rules/04`。⛔ 未换 dist／未发版／未真机。
- 🔴 微信 60s 硬顶（D-198/P-075 止血 → **D-199/P-076 结构性修复**）：止血＝`processImage` 的 `Network.request` 必显式 `timeout`（`resolveImageRequestTimeout()` 封顶 **55s**），JS 层 `withTimeout` 同值；⛔ 180s 假保险丝／「90s」错文案。S3 四档 `sr_scale=1` 可显式 `verify_ocr:false` 快速通道（三条件硬闸）。**D-199：`auto` 与 `enhance+sr_scale=2` 改走 `POST /api/jobs` 的 `image-enhance`（含 `shouldUseImageJob()` 单一判据、`gk_flag_image_jobs` 灰度默认 on、`buildProcessImageBody()` 两通道同源）**；⛔ S3 四档不接、⛔ x2 守门不拆、⛔ 全局关 OCR、**发货必须后端先前端后**。明细 `rules/04` D-198/D-199。✅ **2026-12-01 08:0x 已发货**（后端换 6 文件 + 重启 + 冒烟 9/10 → 前端上传 `2026.12.1.1`）；⛔ 但真机五条矩阵、M17 第三条（x2 真跑+结果结构）、mp 后台设体验版**未做** ⇒ 仍不得宣称「60s 已解决」。

**侧车与高清（D-129/P-045）**
- 🔴 两 OCR 侧车：`:9300` legacy 常驻（快无 blocks）/`:9301` `gk-ppsv3`（按需、带 blocks、主路径）；高清不用侧车（本地 sharp），只一致性校验调两次。
- 🔴 `/healthz` 200≠能用：连续失败计数→重启；排查先看 `/ppsv3` 是否 500。校验同尺度归一长边 1280、阈值 0.75 与 fail-closed 未动。

**发布与验证**
- ⛔ 个人主体不得做共享题库/UGC 分享；AI 助手对用户不可用（`AI_PUBLIC_ENTRY=false`＋fail-closed）；禁教育培训文案。发布门两阻断＝`urlCheck`／`__usePrivacyCheck__`（不要删）；mp 前置只认 `docs/reports/mp后台-隐私指引7项与UGC声明-操作指引.md`。
- 🔴 验证 `ide-verify.mjs --launch --marker "<特征串>"`；冷启动唯一解＝纯 Node 写 UTF-8 `.cmd` 交桌面 `explorer.exe`，只认 9222＋哨兵；⛔ Start-Process／WMI／schtasks 被挡。测试期禁真登录。

**本机操作**
- 🔴 删除守卫：`Remove-Item -Recurse`／`rm -rf`／`fs.rmSync` 被拦，Add-Type/COM 被禁⇒回收站不可用。合规＝逐文件 `[System.IO.File]::Delete` 每批 10 个校验＋自底向上 `[System.IO.Directory]::Delete(p,$false)`；删前备份＋警告＋列清单。

## 全局 ⛔ 禁止清单（细节见各 rules）
励志推送／智能排程／ZPD／打卡时长激励；向量库/Reranker/LLM 兜底（判定层）；拍照搜题；WMF 与 `≤→£` 假证伪；Start-Process/WMI/schtasks 起微信；改加权求和判定；宣称命中提升/误判归零；说「异地备份为 0」。

## 流程
- 家长主用；改「学习行为」先过 20a §5.1 三问＋§6.2 M1–M11；GK-OPS-22：L0/L1/L2＋提案 P-NNN＋台账 D 号，先查台账再评审；动 `question-match.ts` 前建档；设计决策逐题确认。
- 缺口序 C3 错因 > C2 信心 > C1 掌握梯度 > C5 交错。push 等思傅指示、本地 commit 照常。要实际进展、别堆方案。
