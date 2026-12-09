# Growing-Kids 长期约定（r81 · 索引＋红线）
> **结构**：本文件＝索引＋最高优先级红线（自动注入）；明细 `rules/NN-*.md`（动相关领域前必读）；证据 `docs/design/method/decision-log.md`（D-NNN）、`proposals/P-NNN`、`docs/reports/`、`MEMORY-full-archive.md`。**维护**：新规则先写 `rules/`，本文件只留「闯祸级红线＋指针」，目标 <10KB；🔴/⛔ 不得从两层丢失。

## 导航：动什么 → 先读哪个 rules（均在本目录 `rules/`，动前必读）
`00` 流程/评审 · `01` 生产/SSH/部署/侧车 · `02` 数据库/备份/去重 · `03` 检索判定/P0硬闸/图形 · `04` 前端/图片/令牌/隐私 · `05` AI/品牌/存储 · `06` 发布/备案/真机 · `07` 排程/CI/删除守卫
## 导航：动什么 → 先读哪个 rules（均在 `.workbuddy/memory/rules/`，动前必读）
`00` 学习行为/流程/评审 · `01` 生产/SSH/部署/侧车 · `02` 数据库/备份/去重 · `03` 检索判定/P0硬闸/图形
`04` 前端/图片编辑/令牌/隐私 · `05` AI开关/品牌/存储 · `06` 发布/备案/真机验证 · `07` 排程/年级/CI/删除守卫
## 🔴 环境与发货
- 生产＝L3 `42.192.36.120`，SSH **`ubuntu@42.192.36.120`**（非 root）；查删必 ssh、删前备份。本地 `.env` 是云开发库**非现网**。微信 IDE 唯一目录 `D:\AI\Growing-Kids`。
- **commit ≠ 发货 ≠ 生产有代码**：前端 `build:weapp`→上传→提审→发版；后端换 `server/dist` 后重启 `gk-api`。
- **换 dist 六步**：build（⛔ `nest build` 是增量，先删 `dist/tsconfig.build.tsbuildinfo` 再全量）→ sha256 比对 → 备份旧 → `sudo install -o gk -g gk -m 644` **只覆盖点名文件** → 复比零差异 → 才重启。漏 `ocr-engine/*.py` ⇒ 静默降级。
- 签 token：`sudo -u gk bash -c 'set -a; . .env.secrets; node gen-token.cjs <uid>'`，否则 401。`STORAGE_PUBLIC_BASE_URL=https://deep-root.cn`。`:8080` 是 Caddy 非 PostgREST；真健康打 `:3000/api/health`。
- 侧车 `gk-ppsv3`（:9301/1.6G）空闲 15min stop、预热 ~17s；`/healthz` 200≠能用。gk-api `NoNewPrivileges` ⇒ 授权只走 polkit 规则＋`PPSV3_UNIT_SUDO=0`。

## 🔴 数据（明细 rules/02）
- **删除即物理删除，无回收站（D-156）**：六张业务表 `remove/removeMany` 全 `delete()`；顺序＝`delete…select('id,file_hash')`→只对真删行 `releaseMany`；⛔ 别写 `update({deleted_at})`、别重造恢复入口。清理只走 `gk_purge_soft_deleted`（0044，三处共用，CLI 默认 dry-run）；⛔ 别写「每天重跑再减一次引用」（旧的把生产 `ref_count` 减坏）。`ref_count` 只能升不能降。
- 无 RLS ⇒ 查询必 `.eq('user_id',…)`；删除加 `.select('id')` 校行数；真相源只有 `migrations/`；空串≠NULL 回写前 `trim()`；PG 不收 U+0000 ⇒ `stripNul()`；媒体端点必 `res.sendFile` 禁 `.pipe()`；`gk_backup` 必 `bypassrls`；备份未成功前不 `--apply`；改引擎/切分必 bump 版本。
- **备份链（D-154）**：真实目录 `/var/lib/gk/backups`；全流式 GKBK v1；指纹 `04ce97bcb306`；滚动清理（上传校验后才删）db 每天 03:17 本地 7/网盘 14、files 周日 03:47 本地 2/网盘 6 —— ⛔ 本地 files 不得调到 6（爆盘）。✅ 异地备份 11-25 已恢复，⛔ 禁说「异地备份为 0」（真实问题是 OOM+token 失效停更 3 天）。派生表按需备份＝长期正式策略。
- 重授权两坑：`<CODE>` 是占位标记；含 `read…; echo` 的命令**必须先 ssh 进生产 bash**，PowerShell 直接跑 `echo`＝`Write-Output`。
- D-151/152 已发货：`0040` 周 GC＋`migrate.mjs` 前 `pg_try_advisory_lock`；`0041` 令牌可吊销；🔴 判据必库内 `current>0` 非 `claims.version>0`。
- 🔴 **登录「微信登录失败」＝`subjects` 唯一键冲突**（D-230，`rules/02`）：`UNIQUE (user_id,name)`＋两边各有同名**默认学科** ⇒ 批量 `update user_id` 必撞 `subjects_user_id_name_key` ⇒ 400「数据迁移未完成」且**重试永远失败**。唯一实现 `server/src/auth/subject-merge.ts`（两入口共用、**先改挂引用再删行**、必须在其它表之前；`questions` 是 CASCADE）。🔴 改挂引用**不加 `user_id` 条件**（跨账号脏引用会被 SET NULL 静默清空）。✅ 2026-12-08 08:35 已发生产；门禁 M164（10 条）。

## 🔴 检索与判定（判定层一行未动是放行前提，rules/03）
- 真相源 `shared/question-match.ts`（零依赖单文件，不加 import）。**P0 六条硬闸串联否决、⛔ 改加权求和**：≥3 长锚点／题干 ≤6000 字／设问一致／锚点共现限对象内／相邻解析段 ≥8 字不串题号／来源唯一；举证责任倒置。
- ⛔ 向量库/Reranker/LLM 兜底（判定层）；⛔ 拍照搜题（exact 才放解析）；⛔ 已证伪别重走（P-013/P-014）。
- ⛔ 宣称命中提升/误判归零/全覆盖；样本仅方向性、不得算召回率；唯一够格指标＝`0021 review_events`（0 行）。
- 图形：定位不到不入库不下发、⛔ 拿相邻题顶替；公式必须 PDF 渲染；⛔ WMF／`≤→£` 假证伪。

## 🔴 接口与前端（rules/04，最近活跃，动前必读全文）
- **图片编辑单一像素源（D-200）**：`preset-pixels.ts` 唯一实现，前端副本由 `sync-preset-pixels.mjs` 生成、`preset:check` 阻断级；⛔ 在 `image-editor.tsx` 再写一套。黑白＝高对比灰阶，⛔ 硬二值化。
- **源保真（D-201）**：打开编辑器必 `upgradeThumbUrl`；几何动作不吃 1280 预压；关闭编辑器即 `aiSeqRef++`（防幽灵轮询回填）。
- **入口归一（D-202）**：`chooseMedia` 带 `sizeType:['original']` → `normalizeEntryImage()` 压 1600 **单一副本**（＝服务端 `displayMaxEdge`）。
- **不主动放大（D-204）**：`sr_scale` 缺省 **1**；`conformSize` **只缩不放**；仅高清扩展（`scale===2 && !ocrFallback`）才 `displayMaxEdge=HD_DISPLAY_MAX_EDGE`（2400，夹 [1600,4800]）。⛔ 让 `key` 指 `original`。✅ 已发：dist 5 文件 22:48＋开发版 `2026.12.2.4`。
- **贴边丢行（D-205/206）**：贴图边整行/半截行被漏框（快准同病）；⛔ 加白边不可靠 ⇒ 墨迹投影补检 `ocr-edge-gap.ts`＋`ocr-edge-rescue.ts`（`rescueEdgeGaps` 三入口，精准须同补 `blocks`；补检框须收回核心区）；🔴 左右默认关（实测误拼相邻选项）；窗口定长 3 行高⛔ 截断；改结果 bump `fig-v2-topgap`。明细 `rules/04`。
- **自动调正（D-203）**：UVDoc 成功后 ⛔ 再跑文本行射影；护栏 `image-perspective-guard.ts`（覆盖 ≥78%、宽高比 ±10%、长边 ≤1.25×）；白边 1.0~1.1× 保留。
- **微信 60s 硬顶（D-198/199）**：`Network.request` 必显式 timeout、封顶 **55s**；`auto` 与 `enhance+x2` 走 `POST /api/jobs`（`shouldUseImageJob()` 单一判据）；⛔ 全局关 OCR、⛔ 拆 x2 守门；**发货必后端先前端后**。⛔ 未真机 ⇒ 不得宣称「60s 已解决」。
- **令牌（D-135/145/146）**：未登录可用≠无鉴权；401 一律无条件清牌＋`ensureAuthToken(true)`；正式号 401/过期一律 `silentRelogin()`（回同账号），⛔ 换匿名牌；首发前必 `tokenForRequest()` 带牌（旧靠 401 重放被早退掐断⇒页面全空）；失败落 `gk_auth_last_fail`。
- **隐私真拦写**：`guardPolicy(action)` 与 `guardPrivacy` 串行两道；`<PolicyConsent/>` 首帧；隐私接口失败禁 `catch {}`；面客说「资料库」；tab 页只能 `switchTab`。
- 其它易犯：页码后端 0 基⇒唯一 `+1`；`avatarUrl` 存对象 key⇒先 `downloadFile`；>60s 走 jobs＋轮询；判图用 `getImageInfo`（19MB 守卫）；iOS HEIC 魔数＋录音 AAC/M4A；⛔ 裸 `new Date('yyyy-MM-ddTHH:mm')`（用 `localDateTimeToIso`）；chip 必 `whitespace-nowrap`+`flex-shrink-0`；贴边按钮让开安全区；资料索引图片正文不进检索（`ocr_text` 不进判定层）；LaTeX 展示过 `latexToReadable()`；高清失败文案只说「文字不易识别→已保留原图」；键盘避让 `kb.reveal('#容器id')`（量容器）。
- **其余已定稿条目一律在 `rules/04` 按 D 号索引，动前必读**。关键词速查：光标＝两个 pnpm 补丁＋`flushSync()`＋丢非字符串 `detail.value`＋全仓 `ui/Textarea`；编辑跳屏（D-207/208）＝有光标才按比例滚、**无光标时长框一 px 不滚**、autoHeight 聚焦锁高度地板（D-210：地板只压包裹层，⛔ 聚焦期再写原生 textarea）。

- 🔴 **输入框＝一条路，动前必读 `rules/04` D-226~228**：**⛔ 不许有任何 iOS 特判**（platform 分支不许回来）；框高只由内容决定（⛔ 限高/capH）；键盘避让只走 `reveal(measureSelector)` 一处（`ui/KeyboardScrollView` 留白写内层 View，⛔ scroll-view 自身 padding）。**硬事实**：`value` 永远下发 + `onInput` 里 `flushSync()` + 丢空 detail；`focus` 只 `true`；`cursor` 单通道、用过即撤（400ms）；地板只压包裹层；插符号＝`hideKeyboard→60ms→write+focusAt`（`lib/use-symbol-insert.ts`）；⛔ `selection-*`、⛔ 反算行高、⛔ 符号面板。**D-227 单推手**：有 `revealBox` 默认 `adjustPosition=false`；键盘高只认两个真实事件；`KeyboardScrollView` 开 `enhanced+scrollAnchoring`。**D-228 根容器同款**：记忆页 `h-full`（⛔ `flex-1`、⛔ 重传 enhanced）。`computeRevealScroll` 一行未改。⛔ 真机未验收不说「已解决」。
- 🔴 **图片尺寸≠`getImageInfo`**（`rules/04` D-229）：`wx.getImageInfo` **读不出 WebP**（实测 `fail invalid`，PNG 正常），库内图/成品/派生档全是 WebP ⇒ 成品被判坏图（只能存原图）、开图报「图片加载失败」。唯一实现 `src/lib/image-measure.ts`（getImageInfo→离屏画布 `createImage`→远程先下载）；⛔ 业务再裸调 getImageInfo（M163 锁）、⛔ 按扩展名猜。失败出口**先 `hideLoadingSafe()` 再弹窗**（否则 mask 盖住＝只看到转圈），下载/解码失败⛔ 说「文字不易识别」。
- 🔴 **增强档锐化限幅（D-231，`rules/04`）**：想更像扫描王的厚黑字，**降锐化**才对（0.375→0.25），⛔ 加墨迹曲线/二值化实测全掉召回；公式为 `Math.min(0.45, 0.10+slider*0.30)`，两入口共用真源，M165 锁。语文图六档 OCR 无差别、不得宣称识别提升；数学图回归 26/26 + CER 0.027。已实施未发货。
- 🔴 **D-232 增亮阴影**：brighten 单独抬归一化力度 `0.65`（其它档 0.5），⛔ 别用降 thetaHigh 修（掉字）；M166 锁。已实施未发货。
- 🔴 **OCR 前置摆正：已有，别再加；轻量几何无效（`rules/04` D-234 附案 / `GK-DD-10 §4.7`）**：`ocr-page` 默认 `rectify=true` → `buildLayoutContext` → `straightenImage({auto:true})`，**识别前本来就在摆正**；`curved:false` 只跳自研曲面（恒 null）、**不跳 UVDoc**。用户弯曲图实测：不摆正 **119 字符/锚点4/10**、轻量几何（跳 UVDoc）**同样 119/4（输出仍是原图）**、UVDoc **378/10**、先调正再识别 **378/10 且等效（11.8s vs 12.2s）** ⇒ **只有 UVDoc 能治弯曲/拍歪**，⛔ 别用 deskew/透视兜底替代（三重叠加：四角未命中＋deskew 判 0°＋透视被护栏拦）。代价：UVDoc **10~11s**／冷启 34s（文档原「亚秒~2s」错误已更正）；好图也白花（宽高比漂移 1.3~2.9%、OCR 不变）。🔴 **最大风险＝UVDoc 失败静默回落 deskew** ⇒ 从能识别掉到 119 字符无提示，**失败必须重试或 notice 告知**。报告 `docs/reports/OCR前置摆正-弯曲图实测与建议-20261208.md`。
- 🔴 **D-234 三档统一 0.65（`rules/04`）**：gray/enhance/bw 与 brighten 同级 ⇒ 真源只有一行 `const illumStrength = 0.65`（⛔ 不许按档回 0.5，M168 锁）。实测背景 min/格间差：gray 217~230 → 251~254、bw 249~251 → 255、**enhance 194~203 → 222~228（仍留淡灰）**。🔴 **enhance 不能单独抬到 0.8**：无文档曲线压白 ⇒ 高亮饱和吃平极浅印刷行，0.8 **稳定漏整段**（23/26、3 次复现）；要彻底白须另做「高位软压缩」。**指标口径**：拍照图四周 6% 是纸外黑边（假信号）必须排除，且不能用 90 分位（偏乐观）要用格背景 top30% 均值。OCR 零劣化（数学 26 锚点：gray/enhance 26/26、bw 25/26 漏「花卉」为既有），⛔ 不宣称识别提升。已实施未发货。**🔴 「统一 0.65 会过度处理好图吗」＝不会**：增益乘性 `gain=1+(255/bg−1)*strength`，bg=255 ⇒ gain≡1（strength 不起作用）；实测背景 255 完美光照图**背景/暗部/格间差一字未动、可见改动仅 0.18%、平均差 0.13**，背景 252 图 3× 放大无差异且 OCR 去标点后实质一致（enhance 0.65 还多识别 88 字）。⛔ 别加「按图自适应」分支（作用形式已自适应），⛔ 也别反向按图抬 0.7~0.85。边界：**bw 档对完美光照图仍有 7.66% 可见改动**（p5 122→136，方向仍更白、OCR 无劣化）。
- 🔴 **逐像素性能 D-233（`rules/04`）**：真机 GK_PERF 取证切模式预览 pixels 段 21~28s、其余毫秒级、后端 2.9s 正常 ⇒ 慢在前端逐像素。三项**等价**优化：列坐标预计算 + gamma LUT **2048 项** + clamp 内联；⛔ LUT 不许 256 项（真实图差 1）、⛔ 不许漏 v=255 越界保护（NaN 污染白底）。两张真实图四档 diff=0、OCR 基线不变、本地 brighten/bw -61%/-62%、M167 锁、58/58。**等价验证必须用真实图逐字节比对，合成图测不出白底坑**。临时埋点已删。🔴 **IDE 内直接验证（983×1365 真机尺寸量级）补出 bw 档 15 字节差 1**（2048 LUT 量化边界，肉眼/OCR 无感；8192 可 diff=0）；**思傅 08-08 拍板保持 2048 不动**，结论改为「实质等价，极少数像素差1」，⛔ 别为这 15 字节改参数。IDE 内收益 brighten -42%/bw -52%（绝对值不外推真机）。报告 `IDE内直接验证-新旧引擎质量与耗时对比-20261208.md`。已实施未发货，⛔ 未真机复测不得说「变慢已解决」。
- 🟢 打印 D-091~094：Canvas2D 硬墙 1365，治本走 `POST /api/image/crop-box`；页图 216dpi。

## 🔴 侧车与高清
- `:9300` legacy 常驻（快、无 blocks）／`:9301` `gk-ppsv3` 主路径（按需、带 blocks）；高清不用侧车（本地 sharp），只一致性校验调两次。`/healthz` 200≠能用：连续失败计数→重启；先看 `/ppsv3` 是否 500。校验归一长边 1280、阈值 0.75、fail-closed 未动。
- 🔴 **D-235 摆正失败不许静默**：`rectifyBySidecarDetailed()` 失败分类＋**只对可自愈快速失败重试 1 次**（⛔ 超时类不重试：90s×2 超微信 55s）→ `rectify_failed`＋`notice` 前端弹窗；**降级结果不进缓存**；`OCR_RECTIFY=0`＝主动关闭不算故障。弯曲图实测轻量几何 119 字符 vs UVDoc 378（M169 锁）。P1 质量自检 **S1/S2/S4/S5 已实施、✅ 已发生产 2026-12-09 08:28 灰度只写日志**（D-236：`ocr-coverage-check.ts` 纯函数 `uncovInk`＋`bandMax/bandInk`，`bandGap=1.5×medH` ⛔ 不许去掉否则整段缺行漏判；`bandInk` 第二条件防好图误报；图/表/公式豁免；**灰度期只写日志 ⛔ 前端不许弹提示**，阈值全为初值待 ROC 标定；M170 12 条锁；D-237 分母健全性 `STRIP_KEEP_MIN=0.25` 已发生产 18:55）。方法论 `docs/reports/OCR识别后质量自检-P1方法论与标定过程-20261208.md`（⛔ 别用「rectify 重跑」补救）。

## 🔴 发布与验证
- ⛔ 个人主体不得做共享题库/UGC 分享；AI 助手对用户不可用（`AI_PUBLIC_ENTRY=false`＋fail-closed）；禁教育培训文案。发布门两阻断＝`urlCheck`／`__usePrivacyCheck__`（**只发布态 `GK_PRIVACY_CHECK=1` 写 true，开发态省略**，否则「无效的 app.json」）；mp 前置只认 `docs/reports/mp后台-隐私指引7项与UGC声明-操作指引.md`。
- 验证 `ide-verify.mjs --launch --marker "<特征串>"`；冷启动唯一解＝纯 Node 写 UTF-8 `.cmd` 交桌面 `explorer.exe`，只认 9222＋哨兵；⛔ Start-Process／WMI／schtasks。测试期禁真登录。
- 本机删除守卫：`Remove-Item -Recurse`／`rm -rf`／`fs.rmSync` 被拦，回收站不可用。合规＝逐文件 `[System.IO.File]::Delete`（每批 ≤10 校验）＋自底向上 `[System.IO.Directory]::Delete(p,$false)`；删前备份＋警告＋列清单。

## 全局 ⛔ 禁止清单（细节见各 rules）
励志推送／智能排程／ZPD／打卡时长激励；向量库/Reranker/LLM 兜底（判定层）；拍照搜题；WMF 与 `≤→£` 假证伪；Start-Process/WMI/schtasks 起微信；改加权求和判定；宣称命中提升/误判归零；说「异地备份为 0」。

## 流程
- 家长主用；改「学习行为」先过 20a §5.1 三问＋§6.2 M1–M11；GK-OPS-22：L0/L1/L2＋提案 P-NNN＋台账 D 号，先查台账再评审；动 `question-match.ts` 前建档；设计决策逐题确认。
- 缺口序 C3 错因 > C2 信心 > C1 掌握梯度 > C5 交错。本地 commit 照常做，**push 等思傅明确说**。要实际进展、别堆方案。
