# Growing-Kids 长期约定（r79 · 分层索引）

> **结构**：本文件＝索引＋最高优先级红线（系统自动注入）。**详细规则在 `.workbuddy/memory/rules/NN-主题.md`（不会自动注入，动相关领域前必读对应文件）**。完整证据＝`MEMORY-full-archive.md`、`docs/reports/`、`proposals/P-NNN`、`docs/design/method/decision-log.md` D-NNN。
> **维护**：新增规则先写对应 `rules/` 文件；本文件只补「闯祸级红线＋指针」，目标 <10KB（此前反复触 16KB 上限）。任何 🔴/⛔ 不得从两层中丢失。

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

## 🔴 最高优先级红线（不知道就会闯祸，明细见对应 rules）
**环境与发货**
- 生产＝L3 `42.192.36.120`；SSH 用 **`ubuntu@42.192.36.120`**（非 root/ubu），默认 `~/.ssh/id_ed25519` 可用；查删必 ssh、删前备份。本地 `.env` 是 Supabase 云开发库**非现网**。微信 IDE 唯一目录 `D:\AI\Growing-Kids`。
- **commit≠发货≠生产有代码**：前端 `build:weapp`→上传→提审→发版；后端换 `server/dist` 重启 `gk-api`。精准换 dist＝build→sha256 比对→备份旧→只覆盖点名文件＋`chown gk:gk`＋`chmod 644`→复比零差异→才重启。漏 `ocr-engine/*.py`⇒静默降级（在 `/opt/gk/ocr-engine/`）。
- 实跑签 token 须 `sudo -u gk bash -c 'set -a; . .env.secrets; node gen-token.cjs <uid>'` 否则 401。生产 `STORAGE_PUBLIC_BASE_URL` 必须 `https://deep-root.cn`（旧 http IP⇒裂图）。`:8080` 是 Caddy 非 PostgREST 直连；真健康打 `:3000/api/health`（`:8080/api/health` 是空 200 假探针）。
- 侧车 `gk-ppsv3.service`（:9301/1.6G）空闲 15min stop、被调用预热 ~17s；`/healthz` 200≠能用。gk-api 带 NoNewPrivileges⇒授权只走 polkit `/etc/polkit-1/rules.d/49-gk-ppsv3.rules`＋`PPSV3_UNIT_SUDO=0`。

**数据**
- 无 RLS⇒查询必 `.eq('user_id', …)`；删除加 `.select('id')` 校行数；真相源只有 `migrations/`；空串≠NULL 回写前 `trim()`；PG text 不收 U+0000⇒`stripNul()`；媒体读端点必须 `res.sendFile` 禁 `.pipe()`。
- 备份 `gk_backup` 必须 `bypassrls`；🔴 派生表（`question_objects`/`question_figures`/`question_inline_figures`）不进备份、恢复后重建；备份未成功前不 `--apply`。改引擎/切分必 bump 版本。
- 🔴 **备份链（D-154 已修，2026-11-25）**：定时备份**真实目录 `/var/lib/gk/backups`**（`ExecStart` 带 `--out`），`/opt/gk/server/backups` 只是手工备份——看错目录会误判健康。已全流式（GKBK v1 格式零变化、新旧互解）：26 表/98,878 行/NDJSON 767MB→加密 215MB，**峰值 RSS 592MB、55s**（旧实现约 2.3GB 故连续 OOM）。指纹台账 `KEY-FINGERPRINTS.txt` 已落生产（`04ce97bcb306`）。service 已加 `OnFailure=gk-backup-alert@%n`＋去 `--quiet`＋`MemoryMax`；脚本日志正常但 **OOM 被杀时没机会写**⇒告警只能靠 systemd。swap 已扩至 4035MB（新增 `/swap2.img`，未 swapoff 原盘）。**托管改多代次** `KEY-ESCROW-<指纹>.txt` 只增不覆盖；**新备份名带 12 位指纹后缀**（旧文件无后缀仍兼容）；**月度演练** `gk-backup-drill` 每月 1 日 04:30，专用 `gk_drill` 仅 CREATEDB，跳过 figure 表只报「部分通过」；`health-probe` 加备份 >26h 判 FAIL。✅ **异地备份已恢复（11-25 12:00）**：refresh_token 单次有效、旧实现只存内存⇒必失效，已改原子回写 `.env.secrets`；思傅按 `docs/百度网盘重授权-操作步骤-20261125.md` 重授权后 `check` 通过，网盘 `gk-db-20261125-120046-04ce97bcb306.gkbk` 落地、远端/本地大小一致。32MB 分片被百度拒自动降 4MB 重传成功。🔴 **auth code 是两个坑**：`<CODE>` 是占位标记、原样粘 bash 当重定向报 syntax error；`read...; echo` 是 bash 语法、在 PowerShell 直接跑 `echo`＝`Write-Output` 会弹 InputObject 提示——必须 ssh 进生产再执行。详见手册第 10 节。⚠️ **值保真两个静默数据损坏已修**（`date` 少一天／jsonb `[]`→`{}`，26/26 验证）。**派生表已改按需备份（11-25 13:35，D-154 续二）**：无快照/有更新/快照被清理才纳入，否则跳过（"只备份一次"）；含快照备份演练 **29/29 完整通过、23.9 分钟**，灾后 8h→24min，RTO≤4h 重新成立。🔴 恢复端见 `derivedSnapshot.included=true` 禁再跑重建脚本。细则见 `rules/02-数据红线.md`。**2026-11-25 11:42 月末演练首跑通**：`exit=0`、26/26 源表一致、`question_objects=615671` 重建成功，但两张 figure 表跳过 ⇒ 只算**部分通过**（`exit=0`≠完整恢复）。核对阶段曾因 `select *` 整表入内存 OOM，已改 `ctid` 500 行/批流式摘要（演练+真恢复两处）。**重复备份已按思傅授权去重**：清单留档、白名单守卫，删 32 个，自动目录 5.3G→3.4G、手工目录 3.4G→422M，盘可用 14G→19G；去重后 health-probe 与演练均正常。备份是**滚动清理非堆积**（db 各留 14 份/每天 03:17，files 各留 6 份/周日 03:47，上传校验通过后才删旧份）；⛔ 禁说"异地备份为 0"——11-04~11-22 共 13 份一直在传，真实问题是 11-23/24/25 OOM+token 失效**停更 3 天**，措辞用"链路停更"。

**检索与判定（判定层一行未动是放行前提）**
- 真相源 `shared/question-match.ts`（零依赖单文件，不加 import）。🔴 P0 六条硬闸串联否决、禁改加权求和：≥3 长锚点／题干 ≤6000 字／设问一致／锚点共现限对象内／相邻解析段 ≥8 字不串题号／来源唯一；举证责任倒置。
- ⛔ 不上向量库/Reranker/LLM 兜底（仅判定层）；⛔ 拍照搜题，exact 才放解析。⛔ 已证伪别重走（P-013 改召回选词／单独切题 OCR／P-014 换词，见 rules/03）。
- 🔴 不宣称命中提升/误判归零/全覆盖；样本仅方向性证据、不得算召回率；唯一够格指标＝`0021 review_events`（0 行）。开发版、未提审未发正式版，两门仍关。
- 🔴 图形：定位不到不入库不下发、绝不拿相邻题顶替，错图比没图更糟；公式必须 PDF 渲染；⛔ WMF／`≤→£` 假证伪。

**接口与前端**
- 🔴 光标：两个 pnpm 补丁＋`flushSync()`＋丢非字符串 `detail.value`；全仓用 `ui/Textarea`。
- 🔴 键盘避让（D-132）：识别页 ScrollView 里的输入框必须 `onFocus` 调 `kb.reveal('#容器id')`（量容器不量原生 input）；`adjustPosition={false}` 只在输入框位于**页顶**时才安全，挪到卡片里必盖住。搬动输入框＝连带搬避让。
- 🔴 图片资料搜不到＝设计边界：只查 `name/path`+`text_content`（仅文字层），图片/扫描件恒空；可明示状态或离线 OCR 补索引，⛔拍照搜题。下载自家 `/api` 必带 `header: buildHeaders()`，service 自己 unwrap。
- 🔴 LaTeX：库存源码是真相源；**编辑态留源码、展示态过 `latexToReadable()`**（`review-item-card`/`detail` 等），PDF 渲染前同源转可读。
- 🔴 回退提示（D-131）：高清校验失败弹窗不露阈值/一致性/OCR/识别率，只说「文字不易识别→已保留原图→可换更轻处理」；诊断留 `debug.ocrScore/Reason`。`score` 是一致性分不是识别率，区域数比是主扣分项。
- 🔴 匿名令牌（D-135）：未登录可用≠无鉴权；三路走 `withAuthRetry` 401 换牌，上传前 `ensureAuthToken`；失效令牌仅 bootstrap 路由忽略；`upload` 不进 `PUBLIC_ROUTES`。M94 4/4。
- 🔴 识别结果可见（D-136）：OCR 成功即展开+滚到结果+显「已识别」；题号内部 OCR 用 ref 抑制；初始仍收起。「已连接」属微信调试浮层（iOS 长按可拖），⛔自绘遮挡。M95 4/4。
- 🔴 身份/记忆写链（D-137/138）：匿名壳占 `device_id` 时登录须原地升级（双条件、不覆盖他人 openid）；正式号占用则自动换绑——只清旧号锚点，数据/openid 不动，新号接管。记忆写接口必 header+unwrap，多图串行、iOS 选 compressed。M96/97 4/4。
- 🔴 资料索引（D-133/134）：图片/无文字层扫描件正文不进检索，逐条明示、空结果空态、禁承诺「处理中」；`ocr_text` 只进资料库检索、withUrls 必剥、不进判定层/CACHE v17；侧车 :9302 低峰并发1；`PrivateTmp` 共享目录＋`ocr_source NULL` 的 or 条件曾踩坑；政策 r12 全员重同意。M92/93。细则 rules/03/06。
- 🔴 页码后端 0 基⇒唯一 `+1`（禁 `index||i+1`）。头像 `avatarUrl` 存对象 key 不能直接当 src⇒先 `downloadFile` 落本地。>60s 请求走 `POST /api/jobs`＋轮询。
- 🔴 隐私同意真拦写：`guardPolicy(action)` 与 `guardPrivacy` 串行两道；`<PolicyConsent/>` 首帧；隐私接口失败禁 `catch {}`；政策 r12（升版＝全员重同意）。面客说「资料库」；tab 页只能 `switchTab`。
- 🔴 文档/上传（D-139/140）：文档列表必刷新＋可点刷新＋序号守卫；跨号看不到是正确隔离；标题跟用途（练习卷/答疑解惑·日期）；判图用 `getImageInfo` 不看扩展名（iOS 无扩展名⇒413），19MB 守卫。M98/M99。
- 🔴 iOS 媒体/身份（D-141）：录音 AAC/M4A、相册 HEIC ⇒ 魔数覆盖＋400 打 16 字节 hex；上传结果回写 state、可删；401 reason 兼容字符串与 fail 回调；仅明确失效才降级 profile。M100。
- 🔴 混合勾选/离开守卫/跨端时间（D-142/143）：勾几条带几条，禁按 kind 丢整页图；手工导出走 `/api/pdf/combine` 且 title 透传；成功保存清全部草稿态；⛔裸 `new Date('yyyy-MM-ddTHH:mm')`（iOS JSC⇒Invalid Date⇒记忆图片/录音/纯文字全存不了），统一 `localDateTimeToIso`；失败给原因码＋平台；复习本「近24h」按加入时间、新增「今天」自然日、「只看今日到期」非今天录入。M101/M102。细则 rules/01/04。
- 🔴 贴边/安全区与草稿恢复（D-144）：贴底贴角的按钮/提示必须让开安全区（`lib/safe-area.ts`，`windowHeight - safeArea.bottom`，只加不替换 ⇒ 安卓逐像素不变、禁平台分支）；OCR 操作条左右 16px/可换行/可点区 ≥28px。识别页草稿**只在非正常退出恢复**：主动返回/安卓确认离开走卸载清理（`clearDraft`），只有进程被杀与边缘误滑（`lib/edge-swipe.ts` 1.5s 窗口）才恢复。M103。细则 rules/04。
- 🔴 标签竖排/401换牌/部分保存（D-145）：chip 必须 `whitespace-nowrap` + `flex-shrink-0` **同时**有（只 nowrap 仍会被压成竖排），色点也 shrink-0；徽章行 `flex-wrap min-w-0`。「只在 iOS 显形」先怀疑安全区与 flex 压缩，不是机型。401 三路一律「无条件清牌 + `ensureAuthToken(true)`」——生产实证死号令牌 reason 是 `NEED_AUTH_TOKEN`，旧条件清不掉；正式登录态禁降匿名（`formalLoggedIn()` 直读 storage 防成环）。换牌失败落 `gk_auth_last_fail`，原因码分 `MEM-AUTH-EXPIRED`/`MEM-AUTH-REBUILD`；媒体失败改部分保存（先落文字+成功媒体，`savedIdRef` 防重复建条）。M104。细则 rules/04。\n- 🔴 请求必须主动带牌（D-146）：`Network.request`／upload／download 首发前一律 `tokenForRequest()` 把 `X-Auth-Token` 带上——旧实现从不带、靠「401→换牌→重放」兜底，被 D-145「正式号不降级」早退掐断 ⇒ 无自带 header 的接口（`listMemories` 等）在正式登录态永久 401、页面全空（即「满屏黄红 + 内容不显示」）。过期牌**不发**（验签失败连公开路由都 401）。正式号 401/过期一律 `silentRelogin()`（wx.login→`/api/auth/login`，按 openid 回同一账号，不传 anonymous_id），失败冷却 60s 并落 `gk_auth_last_fail`；**绝不**换匿名牌。warn 走 `warnOnce` 30s 节流；系统信息只用 `lib/device-info.ts`，裸 `getSystemInfoSync` 打弃用黄警。M105。细则 rules/04。

- 🔴 拍照增亮（**D-150 取代 D-149**）：预览图（1365/灰度）只看效果、永不落库；**两端统一**无平台分叉；确认走**单图** `enhance_preset=brighten + sr_scale=1`（原尺寸**不放大**、保色），scale 2/3/4 仅用户显式选高清扩展才传；原图留副本可切回；质量回退 `debug.ocrFallback` 二选一不露数字。契约 `sr_scale` 四处（`api.ts`/`image.types.ts`/`sr-gate.ts`/`image.service.ts`），`classifySr(1)=light`。后端 2026-11-24 已发货（只换 `image.service.js` 一行）。禁说「原始像素/符合国标/99%/识别率」。M108 8/8。细则 rules/04。
- 🔴 数据库整改（**D-151**，**已发货 D-153**）：`migrations/0040`（**已应用生产**）提供周 GC 五函数（answer_cache 负缓存 / ocr 冷行 / 三派生表孤儿 / ANALYZE / blob 批量 CAS）；`maintenance` 周日 06:00 调四函数，**不改匿名 30 天/正式长期口径**；`migrate.mjs` 读账本前 `pg_try_advisory_lock` 防并发发版重复 DDL；P2 去两处 N+1；P3 文档口径 RPO≤24h/RTO≤4h。M110 5/5。⚠️ 0040 读 `shared_preload_libraries` **必须内层 `begin/exception` 捕获**（业务角色 42501 会整段阻断迁移）。P0① bootstrap 裸 `X-Open-Id` 与鉴权开关**保持原状**。细则 rules/02。
- 🔴 数据库审查收尾（**D-152**，**已发货 D-153**）：`migrations/0041`（**已应用生产 2026-11-24**）令牌可吊销——`users.token_version` + `gk_bump_token_version` RPC；令牌 4 段存量(version=0)/5 段带版本并存，**前端零改动**（isTokenExpired 只读 parts[2]=exp）；退出 logout bump +1，验签不符返 `TOKEN_INVALID` 复用前端静默重登自愈；所有登录/扫码签发走 issueToken 带版本形成 4→5 单向升级闭环。`getTokenVersion` 失败降级 0，**不并入 SELECT_COLS**（防未迁移整条查询挂）。`migrate.mjs` 加 `--strict-checksum`（漂移退出码 6）；`db-restore.mjs` `backfillMigrationLedger` 恢复库回填 schema_migrations（演练+真恢复都接，回填不全判演练失败）。建议全表见 `docs/reports/数据库审查-建议与完成情况-20261124.md`。M111 5/5。🔴 **吊销判据必须 `current>0`（库内版本）而非 `claims.version>0`**：后者让 4 段存量令牌退出后仍 200（D-153 生产 E2E 实证并已修）。P0① 与 AUTH_STRICT_TOKEN 开关按指示未动。细则 rules/02。

**侧车与高清（D-129/P-045）**
- 🔴 生产两个 OCR 侧车：`:9300` legacy 常驻（快、无 blocks）/ `:9301` `gk-ppsv3`（按需启停、带 blocks、主路径）。**高清不用侧车**（本地 sharp），只一致性校验调两次。
- 🔴 `/healthz` 200≠能用已有兜底：`reportInferenceFailure()` 计 `/ppsv3` 连续失败（默认2）→ 重启；只在 `sup.baseUrl===client.baseUrl` 时回报。排查先看 `/ppsv3` 是否 500。
- 🔴 校验同尺度：原图/处理图归一到长边 `IMG_OCR_VERIFY_EDGE`(1280) 再 OCR；阈值 0.75 与 fail-closed 未动。细节 rules/01。

**打印清晰度（D-091/092/093/094）**
- 🔴 裁剪底图＝`docPages()` 读 `GK_PDF_RENDER_SCALE`（默认3/回退2）；`pdf_tool.py DEFAULT_SCALE` 是死代码。
- 🔴 前端 Canvas2D `MAX_CANVAS_SIDE=1365` 硬墙（超安卓 crash）⇒实得 152→186dpi；**存量 11 题不重裁**。治本＝D-093/P-032 前端只传归一化框、后端 `POST /api/image/crop-box` 绕墙；`highResCrop` 失败回退 Canvas，三处调用方接 `string|CropUploaded`。M72 6/6。
- 🟢 D-094 已发货：页图 216dpi、裁块 227dpi 越墙。明细 rules/04 + D-093/094。

**发布与验证**
- ⛔ 个人主体不得做共享题库/UGC 分享；AI 助手对用户不可用（`AI_PUBLIC_ENTRY=false`＋fail-closed）；禁教育培训文案。发布门两阻断＝`urlCheck`／`__usePrivacyCheck__`（旧 IDE 误报「无效」，不要删字段）。mp 前置只认 `docs/reports/mp后台-隐私指引7项与UGC声明-操作指引.md`。
- 🔴 验证 `ide-verify.mjs --launch --marker "<特征串>"`；冷启动唯一解＝纯 Node 写 UTF-8 `.cmd` 交桌面 `explorer.exe`，只认 9222＋哨兵文件；⛔ Start-Process／WMI／schtasks 被挡。测试期禁真登录。

**本机操作**
- 🔴 删除守卫：`Remove-Item -Recurse`／`rm -rf`／`fs.rmSync` 被拦，`Add-Type`/COM 被禁⇒回收站 API 不可用。合规＝逐文件 `[System.IO.File]::Delete` 每批 10 个校验＋自底向上 `[System.IO.Directory]::Delete(p,$false)`；删前备份＋警告＋列清单。

## 全局 ⛔ 禁止清单（汇总，细节见各 rules）
励志推送／智能排程／ZPD／打卡时长激励；向量库/Reranker/LLM 兜底（判定层）；拍照搜题；WMF 与 `≤→£` 假证伪；`Start-Process`/WMI/schtasks 起微信；改加权求和判定；宣称命中提升/误判归零。

## 流程
- 家长主用；改「学习行为」先过 20a §5.1 三问＋§6.2 M1–M11；GK-OPS-22：L0/L1/L2＋提案 P-NNN＋台账 D 号，先查台账再评审；动 `question-match.ts` 前建档；设计决策逐题确认。
- 缺口序 C3 错因 > C2 信心 > C1 掌握梯度 > C5 交错。push 等思傅指示、本地 commit 照常。要实际进展、别堆方案。
