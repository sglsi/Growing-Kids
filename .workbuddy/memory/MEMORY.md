# Growing-Kids 长期约定（r83 · 索引＋红线）
> 本文件＝自动注入索引＋最高优先级红线（目标 <10KB）。**明细在 `rules/NN-*.md`，动相关领域前必读全文**；证据在 `docs/design/method/decision-log.md`（D-NNN）、`proposals/P-NNN`、`docs/reports/`、`MEMORY-full-archive.md`。新规则先写 `rules/`，本文件只留闯祸级红线＋指针；🔴/⛔ 不得从两层丢失。

## 导航：动什么 → 先读哪份 rules
`00` 流程/评审 · `01` 生产/SSH/部署/侧车 · `02` 数据库/备份/去重 · `03` 检索判定/P0硬闸/图形 · `04` 前端/图片/令牌/隐私 · `05` AI开关/品牌/存储 · `06` 发布/备案/真机/CI/记账 · `07` 排程/年级/删除守卫

## 🔴 环境与发货（rules/01）
- 生产＝L3 `42.192.36.120`，SSH **`ubuntu@42.192.36.120`**（非 root）；查删必 ssh、删前备份。微信 IDE 唯一目录 `D:\AI\Growing-Kids`。
- 🔴 **数据库身份（D-248）：不是 supabase 云** ＝ L3 同机 **PostgreSQL 17.11 库 `gk`**（29 表=业务 28+`schema_migrations`，44 迁移）→ `PostgREST:3001` → `Caddy:8080` → `gk-api:3000`；`SUPABASE_*` 纯历史变量名。本地 `server/.env`＋`.env.migrate` 指的 supabase.co 云项目**2026-12-12 已撤销**（`Unregistered API key`）⇒ 本地后端连不上库、接口套件跑不通，**不是代码 bug、不是密码错**。⛔ 只看 `.env` 单行赋值就断言"项目用什么库"（已连错三次）；必读**完整注释块**＋查生产实况。⛔ 把 trivial 配置差异（如 `SERVER_PORT=3000` vs 套件 `:3001`）标成"关键发现"。
- **commit ≠ 发货 ≠ 生产有代码**：前端 `build:weapp`→上传→提审→发版；后端换 `server/dist` 后重启 `gk-api`。
- **换 dist 六步**：build（⛔ `nest build` 增量，先删 `dist/tsconfig.build.tsbuildinfo` 全量）→ sha256 → 备份旧 → `sudo install -o gk -g gk -m 644` **只覆盖点名文件** → 复比零差异 → 才重启。漏 `ocr-engine/*.py` ⇒ 静默降级。
- 签 token：`sudo -u gk bash -c 'set -a; . .env.secrets; node gen-token.cjs <uid>'`，否则 401。`STORAGE_PUBLIC_BASE_URL=https://deep-root.cn`。`:8080` 是 Caddy 非 PostgREST；真健康打 `:3000/api/health`。
- 侧车 `gk-ppsv3`（:9301/1.6G）空闲 15min stop、预热 ~17s；`/healthz` 200≠能用。gk-api `NoNewPrivileges` ⇒ 授权只走 polkit＋`PPSV3_UNIT_SUDO=0`。

## 🔴 数据（rules/02）
- **删除即物理删除，无回收站（D-156）**：六张业务表 `remove/removeMany` 全 `delete()`；顺序＝`delete…select('id,file_hash')`→只对真删行 `releaseMany`；⛔ `update({deleted_at})`／重造恢复入口。清理只走 `gk_purge_soft_deleted`（0044，三处共用，CLI 默认 dry-run）；⛔ 「每天重跑再减一次引用」（旧的把生产 `ref_count` 减坏）。`ref_count` 只能升不能降。
- 无 RLS ⇒ 查询必 `.eq('user_id',…)`；删除加 `.select('id')` 校行数；真相源只有 `migrations/`；空串≠NULL 回写前 `trim()`；PG 不收 U+0000 ⇒ `stripNul()`；媒体端点必 `res.sendFile` 禁 `.pipe()`；`gk_backup` 必 `bypassrls`；备份未成功前不 `--apply`；改引擎/切分必 bump 版本。
- **备份链（D-154）**：`/var/lib/gk/backups`、全流式 GKBK v1、指纹 `04ce97bcb306`；滚动清理（上传校验后才删）db 每天 03:17 本地 7/网盘 14、files 周日 03:47 本地 2/网盘 6 —— ⛔ 本地 files 不得调到 6（爆盘）。✅ 异地备份 11-25 已恢复，⛔ 禁说「异地备份为 0」。派生表按需备份＝长期策略。
- 🔴 **D-252 备份连续失败（12-12）**：04:27 那次 `gk-backup-db.service` failed（`canceling statement due to statement timeout`，179s），探针报 freshness 42h（阈值 26h）。**根因两层**：① `decideDerived()` 为判断"派生表要不要备"**全量读三表算行 hash**（question_objects 61.5 万行/1255MB + inline_figures 27.3 万 + figures 3.2 万），实测单页 2000 行 3.45s 且读 800MB（`order by ctid` 是顺序扫描），历史 144–190s 已抵上限；② `pgConfig` 的 **`statement_timeout=120000`** 撞「低峰补索引 22:00–6:00」窗口 IO 争抢 ⇒ 单语句被取消。**已手动补跑 12-12 21:31 成功**（684.6s，本地写入+读回自检+网盘 size 三项全过），探针复验 exit 0。⛔ 根因未修（推荐 A 派生判定改 O(1)+构建批次标记 / C 备份与补索引错开；B 只调大 120s 是表面修复）。⛔ 改判定不能"行数相同即视为未变"（内容变行数不变会漏判）。⚠️ 探针**未挂 timer**、`gk-backup-files.service` 同样 failed（最近 12-06）。明细 rules/02 + `docs/reports/备份失败-20261212-诊断与处置.md`
- 重授权两坑：`<CODE>` 是占位标记；含 `read…; echo` 的命令**必须先 ssh 进生产 bash**（PowerShell 直接跑 `echo`＝`Write-Output`）。
- D-151/152 已发货：`0040` 周 GC＋`migrate.mjs` 前 `pg_try_advisory_lock`；`0041` 令牌可吊销；🔴 判据必库内 `current>0` 非 `claims.version>0`。
- 🔴 **登录「微信登录失败」＝`subjects` 唯一键冲突（D-230）**：`UNIQUE(user_id,name)`＋两边同名默认学科 ⇒ 批量 `update user_id` 必撞键 ⇒ 400「数据迁移未完成」重试永远失败。唯一实现 `server/src/auth/subject-merge.ts`（两入口共用、**先改挂引用再删行**、在其它表之前；`questions` CASCADE）。🔴 改挂引用**不加 `user_id` 条件**（跨账号脏引用被 SET NULL 静默清空）。✅ 已发生产；M164 锁。

## 🔴 检索与判定（rules/03；判定层一行未动是放行前提）
- 真相源 `shared/question-match.ts`（零依赖单文件、不加 import）。**P0 六条硬闸串联否决、⛔ 改加权求和**：≥3 长锚点／题干 ≤6000 字／设问一致／锚点共现限对象内／相邻解析段 ≥8 字不串题号／来源唯一；举证责任倒置。
- ⛔ 向量库/Reranker/LLM 兜底（判定层）；⛔ 拍照搜题（exact 才放解析）；⛔ 已证伪别重走（P-013/P-014）。
- ⛔ 宣称命中提升/误判归零/全覆盖；样本仅方向性、不得算召回率；唯一够格指标＝`0021 review_events`（0 行）。
- 图形：定位不到不入库不下发、⛔ 拿相邻题顶替；公式必须 PDF 渲染；⛔ WMF／`≤→£` 假证伪。

## 🔴 接口与前端（rules/04，最近活跃，动前必读全文）
- **像素单一真源（D-200）**：`preset-pixels.ts` 唯一实现，前端副本由 `sync-preset-pixels.mjs` 生成、`preset:check` 阻断级；⛔ 在 `image-editor.tsx` 再写一套。黑白＝高对比灰阶，⛔ 硬二值化。
- **源保真（D-201/202）**：打开编辑器必 `upgradeThumbUrl`；几何动作不吃 1280 预压；关闭即 `aiSeqRef++`。`chooseMedia` 带 `sizeType:['original']`→`normalizeEntryImage()` 压 1600 单一副本（`original` 保原始字节）。
- **不主动放大（D-204）**：`sr_scale` 缺省 1；`conformSize` 只缩不放；仅高清扩展（`scale===2 && !ocrFallback`）才 `displayMaxEdge=2400`（夹 [1600,4800]）。⛔ 让 `key` 指 `original`。
- **贴边丢行（D-205/206）**：⛔ 加白边不可靠 ⇒ 墨迹投影补检 `ocr-edge-gap.ts`＋`ocr-edge-rescue.ts`（三入口，精准须同补 `blocks`）；🔴 左右默认关（误拼相邻选项）；窗口定长 3 行高⛔截断；改结果 bump `fig-v2-topgap`。
- **自动调正（D-203）**：UVDoc 成功后 ⛔ 再跑文本行射影；护栏 `image-perspective-guard.ts`（覆盖 ≥78%、宽高比 ±10%、长边 ≤1.25×）；白边 1.0~1.1× 保留。
- **微信 60s 硬顶（D-198/199）**：`Network.request` 必显式 timeout、封顶 55s；`auto`＋`enhance+x2` 走 `POST /api/jobs`（`shouldUseImageJob()` 单一判据）；⛔ 全局关 OCR／拆 x2 守门；发货必后端先前端后。⛔ 未真机不说「60s 已解决」。
- **令牌（D-135/145/146）**：未登录可用≠无鉴权；401 无条件清牌＋`ensureAuthToken(true)`；正式号 401/过期一律 `silentRelogin()`（回同账号），⛔ 换匿名牌；首发前必 `tokenForRequest()` 带牌；失败落 `gk_auth_last_fail`。
- **隐私真拦写**：`guardPolicy(action)`＋`guardPrivacy` 串行；`<PolicyConsent/>` 首帧；隐私接口失败禁 `catch {}`；面客说「资料库」；tab 页只能 `switchTab`。
- 其它易犯：页码后端 0 基⇒唯一 `+1`；`avatarUrl` 存对象 key⇒先 `downloadFile`；>60s 走 jobs＋轮询；iOS HEIC 魔数＋录音 AAC/M4A；⛔ 裸 `new Date('yyyy-MM-ddTHH:mm')`（用 `localDateTimeToIso`）；chip 必 `whitespace-nowrap`+`flex-shrink-0`；贴边按钮让开安全区；`ocr_text` 不进判定层；LaTeX 过 `latexToReadable()`；高清失败文案只说「文字不易识别→已保留原图」；键盘避让 `kb.reveal('#容器id')`。
- **输入框＝一条路（D-226~228）**：⛔ iOS 特判/platform 分支；框高只由内容决定（⛔ 限高）；键盘避让只走 `reveal(measureSelector)`（留白写内层 View，⛔ scroll-view 自身 padding）。硬事实：`value` 永远下发＋`onInput` 里 `flushSync()`＋丢空 detail；`focus` 只 true；`cursor` 单通道用过即撤（400ms）；地板只压包裹层；插符号＝`hideKeyboard→60ms→write+focusAt`（`lib/use-symbol-insert.ts`）；⛔ `selection-*`／反算行高／符号面板。D-227：有 `revealBox` 默认 `adjustPosition=false`，键盘高只认两个真实事件；D-228：记忆页 `h-full`（⛔ `flex-1`）。`computeRevealScroll` 一行未改。⛔ 真机未验收不说「已解决」。
- **图片尺寸≠`getImageInfo`（D-229）**：WebP 实测 `fail invalid`（PNG 正常），库内图/成品/派生档全是 WebP。唯一实现 `src/lib/image-measure.ts`（getImageInfo→离屏画布→远程先下载）；⛔ 业务裸调（M163）／按扩展名猜。失败出口**先 `hideLoadingSafe()` 再弹窗**，下载/解码失败⛔说「文字不易识别」。
- **锐化限幅（D-231）**：想更像扫描王要**降**锐化（0.375→0.25），⛔ 加墨迹曲线/二值化（全掉召回）；`Math.min(0.45, 0.10+slider*0.30)`，M165 锁。语文图六档无差别，⛔ 宣称识别提升。
- 🔴 **逐像素性能 D-233**：等价三优化＝列坐标预计算＋gamma LUT **2048**＋clamp 内联；⛔ LUT 256（真实图差 1）／漏 v=255 越界（NaN 污染白底）。等价验证**必须真实图逐字节比对**（合成图测不出白底坑）。IDE 内 bw 补出 15 字节差 1（量化边界），**思傅 08-08 拍板保持 2048 不动**，⛔ 别为 15 字节改参数。M167 锁；已实施未发货，⛔ 未真机复测不说「变慢已解决」。
- 🔴 **增亮/三档光照归一化（D-232/234，M166/168 锁）**：真源只有 `const illumStrength = 0.65`（gray/enhance/bw/brighten 统一），⛔ 按档回 0.5／降 thetaHigh 修阴影（掉字）。🔴 enhance 不能抬 0.8（高亮饱和吃平极浅行，稳定漏整段 23/26）；要彻底白须另做「高位软压缩」。指标用格背景 top30% 均值（⛔ 90 分位偏乐观；四周 6% 纸外黑边必排除）。`bg=255 ⇒ gain≡1`，⛔ 加「按图自适应」分支／按图抬 0.7~0.85。OCR 零劣化，⛔ 宣称识别提升。已实施未发货。
- 🔴 **OCR 前置摆正：已有别再加；轻量几何无效（D-234 附案）**：`ocr-page` 默认 `rectify=true`→`buildLayoutContext`→`straightenImage({auto:true})`；`curved:false` 只跳自研曲面（恒 null）、**不跳 UVDoc**。弯曲图只有 UVDoc 能治（119→378 字符），⛔ 用 deskew/透视兜底替代。UVDoc 10~11s／冷启 34s。报告 `docs/reports/OCR前置摆正-弯曲图实测与建议-20261208.md`。
- 🟢 打印 D-091~094：Canvas2D 硬墙 1365，治本走 `POST /api/image/crop-box`；页图 216dpi。

## 🔴 侧车、高清与 OCR 自检（rules/04）
- `:9300` legacy 常驻／`:9301` `gk-ppsv3` 主路径（按需带 blocks）；高清不用侧车（本地 sharp），只一致性校验调两次。`/healthz` 200≠能用：连续失败计数→重启；先看 `/ppsv3` 是否 500。校验归一长边 1280、阈值 0.75、fail-closed 未动。
- 🔴 **D-235 摆正失败不许静默**：`rectifyBySidecarDetailed()` 失败分类＋**只对可自愈快速失败重试 1 次**（⛔ 超时类不重试：90s×2 超 55s）→ `rectify_failed`＋`notice` 弹窗；**降级结果不进缓存**；`OCR_RECTIFY=0`＝主动关闭不算故障。M169 锁。
- 🔴 **P1 自检已冻结（D-236/237/238，M170；实验与教训详见 rules/04 §D-238）**：`ocr-coverage-check.ts` `assessOcrCoverage()`，`uncovInk`＋`bandMax/bandInk`，`bandGap=1.5×medH`⛔不去掉，`STRIP_KEEP_MIN=0.25` 分母健全性闸；图表公式豁免。两批真实＋配对合成实验**均无可行 ROC 工作点**，根因是判据设计（分母稀释＋误报 2/10）非样本量；⛔ 宣称自检有效／调阈值蒙混（改判据需新 D 号）。**只写日志、⛔ 下发前端/弹提示**；fail-loud 只走 D-235，⛔ 用 P1 判据触发重录。已发生产（18:55 `ocr-coverage-check.js`，回滚点 `/var/lib/gk/backups/dist-20261209-1855`）。

## 🔴 发布与验证（rules/06，含 CI/记账明细）
- ⛔ 个人主体不得共享题库/UGC；AI 助手对用户不可用（`AI_PUBLIC_ENTRY=false`＋fail-closed）；禁教育培训文案。发布门两阻断＝`urlCheck`／`__usePrivacyCheck__`（**只发布态 `GK_PRIVACY_CHECK=1` 写 true，开发态省略**，否则「无效 app.json」）；mp 前置只认 `docs/reports/mp后台-隐私指引7项与UGC声明-操作指引.md`。
- 验证 `ide-verify.mjs --launch --marker "<特征串>"`；冷启动唯一解＝纯 Node 写 UTF-8 `.cmd` 交桌面 `explorer.exe`，只认 9222＋哨兵；⛔ Start-Process／WMI／schtasks。测试期禁真登录。
- 🔴 **CI（D-246）：首次完整绿 run 已验证**——run `48781847809`/HEAD `7433c51` `success`，最终 HEAD `c8f5efc` run `48782657467` 亦绿；`gate` 全程通过、套件 **27/27 / 18.5s**（M12 13＋M13 10＋M16 4）。三坎已清：① pnpm 双版本（删 `ci.yml` 两处 `version:`＋`env.PNPM_VERSION`）；② 4 个 ESLint 传递依赖显式声明（taro 配置字符串引用⇒**本地绿≠CI绿**）；③ M16 H1（D-244：105 提案 0 错）。⛔ `api-core` 无密钥默认跳过⇒别说「接口已在 CI 阻断」；真机 0、B0 样本不足、生产 dist 未换、未提审⇒**CI 绿≠可上线**；⛔ `continue-on-error`／移出 M16 凑绿。⚠️ 本机 `build:weapp` 内 `pnpm exec taro`，需先 `corepack enable pnpm`。**D-247：`ci.yml` 独立 `static-lock` 作业（M18+M163–M173，12 模块/89 条）已在 CI 实跑生效**——run `48807085198`/HEAD `3c7fe5d` `success`（static-lock 37s、gate 1m2s），push `c8f5efc..3c7fe5d`，本地远端对齐 0/0；✅ 可说「静态红线已在 CI 阻断」。⛔ 但存活审计未跑（3/118≈2.5%）≠断言会变红；api-core 跳过、真机 0、B0 样本不足、生产 dist 未换、未提审⇒**CI 绿≠可上线**。
- 🔴 **测试记账三条（D-245，QA-15 v1.4/QA-21 v1.8；⛔ 别报「164 模块/1322 条」当质量证明）**：① **分层**——固定报 `17 接口模块/231 真打后端 + 32 命令门/382 + 115 静态模块/709 + 0 真机 + 0 指标`，"合计"只算表规模；② **静态红线增量准入**——必绑事故 `D-NNN`＋附「改坏源文件→变红」实跑记录，⛔ 补覆盖型／按条数考核／永真断言（门禁自检 M16/M18/M13 豁免但写失效后果）；③ **季度存活审计**——抽 12 个纯静态模块接种（改坏被断言行→跑门变红→还原），死断言记 P2 修。基线 104/115 模块已绑 D 号（90.4%），存活覆盖率 3/118≈2.5%⇒⛔ 别说「静态门可靠」。
- 🔴 **接口层判据与证据链（D-250，QA-15 v1.8 / QA-21 v1.12）**：实测 **231 条/执行 230/通过 230/失败 0/跳过 1**（M14 探针标 `requireHost=production`，SKIP 不计失败**也不顶 `exit 1`**）。⛔ 硬编码档位天数（默认 2 档⇒首档 7 天/第二次 28 天，5 档才是 1/3）；⛔ 一条用例前面的断言失败会掩盖后面全部断言（M15 教训）；⛔ `OCR_ENGINE_DIR` 指空目录会让 M17 必红并连带幂等红。证据 JSON 已带 `host/git{sha,dirty}/env/executed/skipped`，但仍固定覆盖写、归档靠人工 cp。⛔ 230/230 ≠ 可上线。明细 rules/06 §6.2
- 🔴 **接口层产物一致性（D-251，QA-15 v1.9 / QA-21 v1.13）**：必须用 `server/scripts/verify/env/` 搭环境（`build-dist.mjs --upload` → `remote-setup.sh <tgz> <TREE> <FILES>` → `run.mjs` → `remote-teardown.sh`），⛔ 手写临时命令——历史用 `cp -al /opt/gk/server/dist` ⇒ 跑的是 **11-13 旧 dist，与 HEAD 差 157 文件**，而静态模块读本地 HEAD ⇒ 混载、绿灯无语义。`run.mjs#collectArtifact()` 阻断级：产物 commit≠HEAD 或构建时 dirty ⇒ **exit 1**（`GK_ALLOW_DIRTY_ARTIFACT=1` 才放行）。可信口径＝`git.sha` 与 `artifact.tree_fingerprint` **同时对齐**。⛔ 系统 `tar`（Windows bsdtar 盘符路径报错，用内置 ustar）；⛔ 清 storage 不带 sudo（静默留旧 blob）。实测 231/230/0/1、85.8s、657 文件 `af89a192…`、`matches_head=true`。⛔ 生产在跑的仍是 11-13 dist（未替换未重启）⇒ 230/230 ≠ 可上线。明细 rules/06 §6.3
- 本机删除守卫：`Remove-Item -Recurse`／`rm -rf`／`fs.rmSync` 被拦，回收站不可用。合规＝逐文件 `[System.IO.File]::Delete`（每批 ≤10 校验）＋自底向上 `[System.IO.Directory]::Delete(p,$false)`；删前备份＋警告＋列清单。

## 全局 ⛔ 禁止清单（细节见各 rules）
励志推送／智能排程／ZPD／打卡时长激励；向量库/Reranker/LLM 兜底（判定层）；拍照搜题；WMF 与 `≤→£` 假证伪；Start-Process/WMI/schtasks 起微信；改加权求和判定；宣称命中提升/误判归零；说「异地备份为 0」；`continue-on-error` 凑 CI 绿。

## 流程（rules/00/07）
- 家长主用；改「学习行为」先过 20a §5.1 三问＋§6.2 M1–M11；GK-OPS-22：L0/L1/L2＋提案 P-NNN＋台账 D 号，先查台账再评审；动 `question-match.ts` 前建档；设计决策逐题确认。
- 缺口序 C3 错因 > C2 信心 > C1 掌握梯度 > C5 交错。本地 commit 照常做，**push 等思傅明确说**。要实际进展、别堆方案。
