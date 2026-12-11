# Growing-Kids 长期约定（r82 · 索引＋红线）
> 本文件＝自动注入的索引＋最高优先级红线（目标 <10KB）；**明细在 `rules/NN-*.md`（动相关领域前必读全文）**，证据在 `docs/design/method/decision-log.md`（D-NNN）、`proposals/P-NNN`、`docs/reports/`、`MEMORY-full-archive.md`。维护：新规则先写 `rules/`，本文件只留闯祸级红线＋指针；🔴/⛔ 不得从两层丢失。

## 导航：动什么 → 先读哪份 rules（均在 `.workbuddy/memory/rules/`，动前必读）
`00` 流程/评审 · `01` 生产/SSH/部署/侧车 · `02` 数据库/备份/去重 · `03` 检索判定/P0硬闸/图形 · `04` 前端/图片/令牌/隐私 · `05` AI开关/品牌/存储 · `06` 发布/备案/真机验证 · `07` 排程/年级/CI/删除守卫

## 🔴 环境与发货（rules/01）
- 生产＝L3 `42.192.36.120`，SSH **`ubuntu@42.192.36.120`**（非 root）；查删必 ssh、删前备份。本地 `.env` 是云开发库**非现网**。微信 IDE 唯一目录 `D:\AI\Growing-Kids`。
- **commit ≠ 发货 ≠ 生产有代码**：前端 `build:weapp`→上传→提审→发版；后端换 `server/dist` 后重启 `gk-api`。
- **换 dist 六步**：build（⛔ `nest build` 是增量，先删 `dist/tsconfig.build.tsbuildinfo` 再全量）→ sha256 比对 → 备份旧 → `sudo install -o gk -g gk -m 644` **只覆盖点名文件** → 复比零差异 → 才重启。漏 `ocr-engine/*.py` ⇒ 静默降级。
- 签 token：`sudo -u gk bash -c 'set -a; . .env.secrets; node gen-token.cjs <uid>'`，否则 401。`STORAGE_PUBLIC_BASE_URL=https://deep-root.cn`。`:8080` 是 Caddy 非 PostgREST；真健康打 `:3000/api/health`。
- 侧车 `gk-ppsv3`（:9301/1.6G）空闲 15min stop、预热 ~17s；`/healthz` 200≠能用。gk-api `NoNewPrivileges` ⇒ 授权只走 polkit 规则＋`PPSV3_UNIT_SUDO=0`。

## 🔴 数据（rules/02）
- **删除即物理删除，无回收站（D-156）**：六张业务表 `remove/removeMany` 全 `delete()`；顺序＝`delete…select('id,file_hash')`→只对真删行 `releaseMany`；⛔ 别写 `update({deleted_at})`、别重造恢复入口。清理只走 `gk_purge_soft_deleted`（0044，三处共用，CLI 默认 dry-run）；⛔ 别写「每天重跑再减一次引用」（旧的把生产 `ref_count` 减坏）。`ref_count` 只能升不能降。
- 无 RLS ⇒ 查询必 `.eq('user_id',…)`；删除加 `.select('id')` 校行数；真相源只有 `migrations/`；空串≠NULL 回写前 `trim()`；PG 不收 U+0000 ⇒ `stripNul()`；媒体端点必 `res.sendFile` 禁 `.pipe()`；`gk_backup` 必 `bypassrls`；备份未成功前不 `--apply`；改引擎/切分必 bump 版本。
- **备份链（D-154）**：真实目录 `/var/lib/gk/backups`；全流式 GKBK v1；指纹 `04ce97bcb306`；滚动清理（上传校验后才删）db 每天 03:17 本地 7/网盘 14、files 周日 03:47 本地 2/网盘 6 —— ⛔ 本地 files 不得调到 6（爆盘）。✅ 异地备份 11-25 已恢复，⛔ 禁说「异地备份为 0」（真实问题是 OOM+token 失效停更 3 天）。派生表按需备份＝长期正式策略。
- 重授权两坑：`<CODE>` 是占位标记；含 `read…; echo` 的命令**必须先 ssh 进生产 bash**，PowerShell 直接跑 `echo`＝`Write-Output`。
- D-151/152 已发货：`0040` 周 GC＋`migrate.mjs` 前 `pg_try_advisory_lock`；`0041` 令牌可吊销；🔴 判据必库内 `current>0` 非 `claims.version>0`。
- 🔴 **登录「微信登录失败」＝`subjects` 唯一键冲突（D-230）**：`UNIQUE (user_id,name)`＋两边各有同名默认学科 ⇒ 批量 `update user_id` 必撞 `subjects_user_id_name_key` ⇒ 400「数据迁移未完成」且重试永远失败。唯一实现 `server/src/auth/subject-merge.ts`（两入口共用、**先改挂引用再删行**、在其它表之前；`questions` 是 CASCADE）。🔴 改挂引用**不加 `user_id` 条件**（跨账号脏引用会被 SET NULL 静默清空）。✅ 已发生产；M164 锁。

## 🔴 检索与判定（rules/03；判定层一行未动是放行前提）
- 真相源 `shared/question-match.ts`（零依赖单文件，不加 import）。**P0 六条硬闸串联否决、⛔ 改加权求和**：≥3 长锚点／题干 ≤6000 字／设问一致／锚点共现限对象内／相邻解析段 ≥8 字不串题号／来源唯一；举证责任倒置。
- ⛔ 向量库/Reranker/LLM 兜底（判定层）；⛔ 拍照搜题（exact 才放解析）；⛔ 已证伪别重走（P-013/P-014）。
- ⛔ 宣称命中提升/误判归零/全覆盖；样本仅方向性、不得算召回率；唯一够格指标＝`0021 review_events`（0 行）。
- 图形：定位不到不入库不下发、⛔ 拿相邻题顶替；公式必须 PDF 渲染；⛔ WMF／`≤→£` 假证伪。

## 🔴 接口与前端（rules/04，最近活跃，动前必读全文）
- **像素单一真源（D-200）**：`preset-pixels.ts` 唯一实现，前端副本由 `sync-preset-pixels.mjs` 生成、`preset:check` 阻断级；⛔ 在 `image-editor.tsx` 再写一套。黑白＝高对比灰阶，⛔ 硬二值化。
- **源保真（D-201）**：打开编辑器必 `upgradeThumbUrl`；几何动作不吃 1280 预压；关闭编辑器即 `aiSeqRef++`。**入口归一（D-202）**：`chooseMedia` 带 `sizeType:['original']` → `normalizeEntryImage()` 压 1600 单一副本。
- **不主动放大（D-204）**：`sr_scale` 缺省 1；`conformSize` 只缩不放；仅高清扩展（`scale===2 && !ocrFallback`）才 `displayMaxEdge=2400`（夹 [1600,4800]）。⛔ 让 `key` 指 `original`。
- **贴边丢行（D-205/206）**：⛔ 加白边不可靠 ⇒ 墨迹投影补检 `ocr-edge-gap.ts`＋`ocr-edge-rescue.ts`（`rescueEdgeGaps` 三入口，精准须同补 `blocks`）；🔴 左右默认关（实测误拼相邻选项）；窗口定长 3 行高⛔ 截断；改结果 bump `fig-v2-topgap`。
- **自动调正（D-203）**：UVDoc 成功后 ⛔ 再跑文本行射影；护栏 `image-perspective-guard.ts`（覆盖 ≥78%、宽高比 ±10%、长边 ≤1.25×）；白边 1.0~1.1× 保留。
- **微信 60s 硬顶（D-198/199）**：`Network.request` 必显式 timeout、封顶 55s；`auto` 与 `enhance+x2` 走 `POST /api/jobs`（`shouldUseImageJob()` 单一判据）；⛔ 全局关 OCR、⛔ 拆 x2 守门；发货必后端先前端后。⛔ 未真机 ⇒ 不得宣称「60s 已解决」。
- **令牌（D-135/145/146）**：未登录可用≠无鉴权；401 无条件清牌＋`ensureAuthToken(true)`；正式号 401/过期一律 `silentRelogin()`（回同账号），⛔ 换匿名牌；首发前必 `tokenForRequest()` 带牌；失败落 `gk_auth_last_fail`。
- **隐私真拦写**：`guardPolicy(action)` 与 `guardPrivacy` 串行；`<PolicyConsent/>` 首帧；隐私接口失败禁 `catch {}`；面客说「资料库」；tab 页只能 `switchTab`。
- 其它易犯：页码后端 0 基⇒唯一 `+1`；`avatarUrl` 存对象 key⇒先 `downloadFile`；>60s 走 jobs＋轮询；iOS HEIC 魔数＋录音 AAC/M4A；⛔ 裸 `new Date('yyyy-MM-ddTHH:mm')`（用 `localDateTimeToIso`）；chip 必 `whitespace-nowrap`+`flex-shrink-0`；贴边按钮让开安全区；`ocr_text` 不进判定层；LaTeX 展示过 `latexToReadable()`；高清失败文案只说「文字不易识别→已保留原图」；键盘避让 `kb.reveal('#容器id')`（量容器）。
- **输入框＝一条路（D-226~228）**：⛔ 任何 iOS 特判/platform 分支；框高只由内容决定（⛔ 限高）；键盘避让只走 `reveal(measureSelector)`（`ui/KeyboardScrollView` 留白写内层 View，⛔ scroll-view 自身 padding）。硬事实：`value` 永远下发＋`onInput` 里 `flushSync()`＋丢空 detail；`focus` 只 true；`cursor` 单通道用过即撤（400ms）；地板只压包裹层；插符号＝`hideKeyboard→60ms→write+focusAt`（`lib/use-symbol-insert.ts`）；⛔ `selection-*`、⛔ 反算行高、⛔ 符号面板。D-227：有 `revealBox` 默认 `adjustPosition=false`，键盘高只认两个真实事件；D-228：记忆页 `h-full`（⛔ `flex-1`）。`computeRevealScroll` 一行未改。⛔ 真机未验收不说「已解决」。
- **图片尺寸≠`getImageInfo`（D-229）**：WebP 在 `wx.getImageInfo` 实测 `fail invalid`（PNG 正常），库内图/成品/派生档全是 WebP。唯一实现 `src/lib/image-measure.ts`（getImageInfo→离屏画布→远程先下载）；⛔ 业务裸调 getImageInfo（M163）、⛔ 按扩展名猜。失败出口**先 `hideLoadingSafe()` 再弹窗**，下载/解码失败⛔ 说「文字不易识别」。
- **锐化限幅（D-231）**：想更像扫描王要**降**锐化（0.375→0.25），⛔ 加墨迹曲线/二值化实测全掉召回；公式 `Math.min(0.45, 0.10+slider*0.30)`，M165 锁。语文图六档无差别，⛔ 宣称识别提升；数学 26/26 + CER 0.027。
- 🔴 **逐像素性能 D-233**：三项**等价**优化＝列坐标预计算＋gamma LUT **2048** 项＋clamp 内联；⛔ LUT 256 项（真实图差 1）、⛔ 漏 v=255 越界（NaN 污染白底）。等价验证**必须真实图逐字节比对**（合成图测不出白底坑）。IDE 内 bw 补出 15 字节差 1（量化边界），**思傅 08-08 拍板保持 2048 不动**，⛔ 别为这 15 字节改参数。M167 锁；已实施未发货，⛔ 未真机复测不说「变慢已解决」。
- 🔴 **增亮/三档光照归一化（D-232/234，M166/168 锁）**：真源只有 `const illumStrength = 0.65`（gray/enhance/bw/brighten 统一），⛔ 按档回 0.5；⛔ 用降 thetaHigh 修阴影（掉字）。🔴 **enhance 不能抬到 0.8**：无文档曲线压白 ⇒ 高亮饱和吃平极浅印刷行，**稳定漏整段**（23/26、3 次复现）；要彻底白须另做「高位软压缩」。**指标口径**：拍照图四周 6% 是纸外黑边必须排除，用格背景 top30% 均值（⛔ 90 分位偏乐观）。OCR 零劣化（数学 26 锚点 gray/enhance 26/26、bw 25/26 是既有），⛔ 宣称识别提升。🔴 **统一 0.65 不会过度处理好图**：`gain=1+(255/bg−1)*strength`，bg=255 ⇒ gain≡1；实测完美图可见改动仅 0.18%。⛔ 别加「按图自适应」分支（作用形式已自适应）、⛔ 别按图抬 0.7~0.85；边界：bw 对完美图仍有 7.66% 可见改动（方向更白、OCR 无劣化）。已实施未发货。
- 🔴 **OCR 前置摆正：已有，别再加；轻量几何无效（D-234 附案 / `GK-DD-10 §4.7`）**：`ocr-page` 默认 `rectify=true` → `buildLayoutContext` → `straightenImage({auto:true})`；`curved:false` 只跳自研曲面（恒 null）、**不跳 UVDoc**。弯曲图实测：不摆正 119 字符/锚点4/10、轻量几何同样 119、UVDoc 378/10、先调正再识别等效 ⇒ **只有 UVDoc 能治弯曲/拍歪**，⛔ 别用 deskew/透视兜底替代。UVDoc 10~11s／冷启 34s。报告 `docs/reports/OCR前置摆正-弯曲图实测与建议-20261208.md`。
- 🟢 打印 D-091~094：Canvas2D 硬墙 1365，治本走 `POST /api/image/crop-box`；页图 216dpi。

## 🔴 侧车、高清与 OCR 自检（rules/04）
- `:9300` legacy 常驻（快、无 blocks）／`:9301` `gk-ppsv3` 主路径（按需、带 blocks）；高清不用侧车（本地 sharp），只一致性校验调两次。`/healthz` 200≠能用：连续失败计数→重启；先看 `/ppsv3` 是否 500。校验归一长边 1280、阈值 0.75、fail-closed 未动。
- 🔴 **D-235 摆正失败不许静默**：`rectifyBySidecarDetailed()` 失败分类＋**只对可自愈快速失败重试 1 次**（⛔ 超时类不重试：90s×2 超微信 55s）→ `rectify_failed`＋`notice` 前端弹窗；**降级结果不进缓存**；`OCR_RECTIFY=0`＝主动关闭不算故障。M169 锁。
- 🔴 **P1 识别后质量自检（D-236/237，M170 锁）**：`ocr-coverage-check.ts` 纯函数 `assessOcrCoverage()`，`uncovInk`＋`bandMax/bandInk`；`bandGap=1.5×medH` ⛔ 不许去掉（否则整段缺行漏判）；`bandInk` 第二条件防好图误报；图/表/公式豁免；`STRIP_KEEP_MIN=0.25` 分母健全性闸（保留率不足 ⇒ `checked=false`，⛔ 误当 suspect）。**灰度期只写日志 ⛔ 前端不许弹提示**，阈值初值待 ROC 标定。✅ 已发生产：08:28 六个 dist、18:55 `ocr-coverage-check.js`（回滚点 `/var/lib/gk/backups/dist-20261209-1855`）。方法论 `docs/reports/OCR识别后质量自检-P1方法论与标定过程-20261208.md`；⛔ 别用「rectify 重跑」补救。🔴 **标定卡点（§十三/十四）**：两批真实样本（104→50 张 + `other/` 13 张）**都没有合格负样本**：首批 44 ok/0 suspect、`other/` 复查后可靠 suspect 仅 3 张（other01/02/04；other03 更正 ok、05/06/07 顶部截断存疑），合并 47 ok + 7 张网格搜索 `recall≥0.85` **无可行工作点**。⛔ 阈值不冻结、⛔ 宣称自检有效。靶心＝正文**中间**整段无框（用户弯曲卷形态），书页顶部截断/背面透印不是 P1 靶子；`dewarpBuffer+rectify=false` 合成已弃用（§15：那是 D-235 摆正故障非本判据靶心）。🔴 **§15 配对合成实验（12 页→有效 10 正/90 负）同样无可行工作点**：挖 15 行 fast 4/10、precise 6/10，fp=0 约束下挖≥8 行最高召回仅 40%；根因＝① `uncovInk` 全页分母稀释（框数 30 页挖15行 0.59 能触发、框数 125 页仅 0.20 不触发）② precise 初值本身误报 2/10（s053/物理07 挖0行 band=1.0/0.643）。**两批独立实验一致 ⇒ 要动就动判据设计（分母改正文区/局部窗口、band 先剔图表），需新 D 号，不是调阈值。** 🔴 **P1 已冻结（D-238，思傅 08:56 拍板 1+2+3）**：停止标定与合成实验，阈值维持初值、只写日志、⛔ 不下发前端/不弹提示；保留线上日志零成本观察，只在真实漏段反馈时拿真实图重评；fail-loud 只走 D-235（摆正失败→notice 重拍），⛔ 不用 P1 判据触发重录（误报 2/10、chars=0 图表页）。盲标教训：文本显示截断≠漏行、背面透印≠正文、旋转页形态别当标签、框数/密度跨页不可比。

## 🔴 发布与验证（rules/06）
- ⛔ 个人主体不得做共享题库/UGC 分享；AI 助手对用户不可用（`AI_PUBLIC_ENTRY=false`＋fail-closed）；禁教育培训文案。发布门两阻断＝`urlCheck`／`__usePrivacyCheck__`（**只发布态 `GK_PRIVACY_CHECK=1` 写 true，开发态省略**，否则「无效的 app.json」）；mp 前置只认 `docs/reports/mp后台-隐私指引7项与UGC声明-操作指引.md`。
- 验证 `ide-verify.mjs --launch --marker "<特征串>"`；冷启动唯一解＝纯 Node 写 UTF-8 `.cmd` 交桌面 `explorer.exe`，只认 9222＋哨兵；⛔ Start-Process／WMI／schtasks。测试期禁真登录。
- 🔴 **CI 从未成功执行过门禁（2026-12-11 实测；同日已修配置、待绿色 run 验证）**：`gh run list` 最近 10 次全 `failure`、耗时 9–16s，卡在 `pnpm/action-setup`：`Multiple versions of pnpm specified`（workflow `version: 9` × `package.json` `packageManager: pnpm@9.0.0`）。✅ **已修 ci.yml**：删两处 `version: ${{ env.PNPM_VERSION }}` ＋ `env.PNPM_VERSION`，pnpm 版本只由 `packageManager` 定。⛔ 在**见到一次真正跑完的绿色 run** 前，仍别说「CI 已接入/已阻断/门禁生效」，结论只能来自本地 `pnpm verify:gate`＋`verify:core`；⛔ 用 `continue-on-error` 或把 M16 移出 gate 来「变绿」。🔴 下一次运行预计停在 **M16 H1**：33 个提案 / 316 条缺六栏（P-063 起批量债）⇒ 光修 pnpm 也不会绿。✅ **同日已治理（D-244）**：H1 = 0 错 / 105 文件、H2/H3 = 0，本地 M12 13/13＋M13 10/10＋M16 4/4=27/27 exit 0 ⇒ CI 修好后 gate 的**门禁部分**已无阻塞；仍未 push、仍未见绿色 run。✅ **D-245 补：CI 前两步本机复验通过**——`pnpm install --frozen-lockfile` exit 0/20.3s、`build:weapp` exit 0/12.8s（pnpm 9.0.0）；构建把角标刷成 HEAD `ae58165` ⇒ `release:check --dev` **阻断 1→0**（通过 12/警告 2：隐私校验关闭、备份时效 1023h）。⚠️ `build:weapp` 内是 `pnpm exec taro`，**本机 pnpm 不在 PATH 时会失败**（`'pnpm' 不是内部或外部命令`，非代码问题）⇒ 先 `corepack enable pnpm`（等价 action-setup）再跑。
- 🔴 **测试记账三条规则（D-245，QA-15 v1.4 / QA-21 v1.8；⛔ 别再报「164 模块/1322 条」当质量证明）**：① **记账分层**——固定报 `17 接口模块/231 真打后端 + 32 命令门/382 + 115 静态模块/709 + 0 真机 + 0 指标`，"合计"只算表规模；② **静态红线增量准入**——新增必须绑事故 `D-NNN` ＋ 附「改坏源文件→变红」实跑记录，⛔ 补覆盖型/⛔ 按条数考核/⛔ 永真断言（门禁自检 M16/M18/M13 豁免但要写失效后果）；③ **季度存活审计**——抽 12 个纯静态模块接种（改坏被断言那行→跑门必须变红→还原），死断言记 P2 当轮修。实测基线：**104/115 模块已绑 D 号（90.4%）**，但**存活覆盖率仅 3/118≈2.5%**（只有 M16 H1/H2/H3 做过负样本）⇒ 缺口，⛔ 别说「静态门可靠」。
- 本机删除守卫：`Remove-Item -Recurse`／`rm -rf`／`fs.rmSync` 被拦，回收站不可用。合规＝逐文件 `[System.IO.File]::Delete`（每批 ≤10 校验）＋自底向上 `[System.IO.Directory]::Delete(p,$false)`；删前备份＋警告＋列清单。

## 全局 ⛔ 禁止清单（细节见各 rules）
励志推送／智能排程／ZPD／打卡时长激励；向量库/Reranker/LLM 兜底（判定层）；拍照搜题；WMF 与 `≤→£` 假证伪；Start-Process/WMI/schtasks 起微信；改加权求和判定；宣称命中提升/误判归零；说「异地备份为 0」。

## 流程（rules/00）
- 家长主用；改「学习行为」先过 20a §5.1 三问＋§6.2 M1–M11；GK-OPS-22：L0/L1/L2＋提案 P-NNN＋台账 D 号，先查台账再评审；动 `question-match.ts` 前建档；设计决策逐题确认。
- 缺口序 C3 错因 > C2 信心 > C1 掌握梯度 > C5 交错。本地 commit 照常做，**push 等思傅明确说**。要实际进展、别堆方案。
