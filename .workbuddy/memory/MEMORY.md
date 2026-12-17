# Growing-Kids 长期约定（r86 · 索引＋红线）
> 自动注入索引＋最毒红线；**明细在 `rules/NN-*.md`，动前必读全文**；证据在 `decision-log.md`（D-NNN）/`proposals`/`docs/reports/`。新规则先写 `rules/`；🔴/⛔ 两层不得同时丢。

## 导航
`00` 流程 · `01` 生产/SSH/部署 · `02` 数据库/备份 · `03` 检索判定 · `04` 前端/图片/令牌/隐私 · `05` AI/品牌/存储 · `06` 发布/真机/CI/记账 · `07` 排程/删除守卫

## 🔴 环境与发货（01）
- 生产＝L3 `42.192.36.120`，SSH `ubuntu@`（非 root）；查删必 ssh、删前备份。IDE 唯一目录 `D:\AI\Growing-Kids`。**commit ≠ 发货 ≠ 生产有代码**。
- 🔴 **D-257 生产 lag（12-14）**：`dist/shared/preset-pixels.js` 曾停在 12-01、`grep -c ILLUM_ADAPTIVE`=0 ⇒ D-232/234/255 全没上线，用户「新算法更差」实为旧引擎（前端包是新的）。已单文件覆盖（备份 `backup-dist-20261214/`）+重启，生产实测 brighten/bw 255/0、gray 233、enhance 198。**成品效果异常先查生产 dist mtime＋特征串**；⛔ 拿预览代表成品。
- 🔴 **D-248 不是 supabase 云**：同机 PG 17.11 库 `gk`（29 表/45 迁移）→ PostgREST:3001 → Caddy:8080 → gk-api:3000；`SUPABASE_*` 只是历史变量名。本地 `.env` 指的 supabase.co 项目 12-12 已撤销 ⇒ 本地后端连不上库**不是代码 bug**。⛔ 只看单行赋值断言用什么库（连错三次）；⛔ trivial 配置差异标"关键发现"。
- **换 dist 六步**：删 `tsbuildinfo` 全量 build → sha256 → 备份旧 → `install -o gk -g gk -m 644` 只覆盖点名文件 → 复比零差异 → 才重启（漏 `ocr-engine/*.py` ⇒ 静默降级）。签 token：`sudo -u gk bash -c 'set -a; . .env.secrets; node gen-token.cjs <uid>'`。
- `STORAGE_PUBLIC_BASE_URL=https://deep-root.cn`；`:8080` 是 Caddy，真健康打 `:3000/api/health`。侧车 `gk-ppsv3`(:9301) 空闲 15min stop；`/healthz` 200≠能用。

## 🔴 数据（02）
- **删除即物理删除（D-156）**：六张业务表全 `delete()`；顺序＝`delete…select('id,file_hash')`→只对真删行 `releaseMany`；⛔ 软删/重造回收站。清理只走 `gk_purge_soft_deleted`（0044/0045 definer）；⛔「每天重跑再减一次」（减坏 `ref_count`；只能升）。
- 无 RLS ⇒ 查询必 `.eq('user_id',…)`；删除加 `.select('id')`；真相源只有 `migrations/`；空串≠NULL 回写前 `trim()`；U+0000 ⇒ `stripNul()`；媒体端点必 `res.sendFile`；`gk_backup` 必 `bypassrls`；备份未成功前不 `--apply`。
- **备份链（D-154）**：`/var/lib/gk/backups`、流式 GKBK v1、指纹 `04ce97bcb306`；清理在「上传校验后」才删；db 本地 7/网盘 14、files 周日本地 2/网盘 6（⛔ 本地 files 调 6＝爆盘）。✅ 异地 11-25 已恢复，⛔ 说「异地备份为 0」。
- 🔴 **D-252→D-254 备份链（12-12/12-13）**：`decideDerived()` 原先全量扫三表算摘要（92 万行，**144–190s**）撞 `statement_timeout=120000` ⇒ failed。已修：`0046` 建 `derived_change_marks` + **`0047` 改行级触发器**（9 ROW + 3 TRUNCATE，UPDATE 带 `OLD.* IS DISTINCT FROM NEW.*`，事务级 GUC 短路），判定 **49ms**；**周 GC 先 count 再删**（0 孤儿不执行 DELETE）。窗口 db **06:35** / files **周日 07:30**（避开 OCR 22–06）；超时 db **1800s** / files **10800s**（含派生表实测 1096s；files 3.34GB 实测 7100s/118min）。⛔ 退回全量摘要／语句级触发器（0 行 DML 也刷 ⇒ 每周日白备 466MB，D-254 实证）；⛔「行数相同即未变」；⛔ 构建脚本各自打标记；禁用触发器后手工 bump；⛔ 生产写文件脚本不给 `--out`；⛔ 拿隔离目录**首跑**当"误纳"（首跑建基线必纳入，二跑才是判据）。**带宽已定论**：实例 5Mbps（4C4G/500GB 流量包），实测 0.53–0.58MB/s 且 4 路并发不叠加 ⇒ 出口封顶，与百度无关；32MB 分片对第三方 openapi 不生效（3/3 HTTP=500）。明细 02 §D-253/§D-254、`docs/reports/派生表标记-行级化-D254-20261213.md`
- 重授权：`<CODE>` 是占位；含 `read…; echo` 必须 ssh 进生产 bash（PowerShell 的 `echo`＝`Write-Output`）。
- D-151/152：`0040` 周 GC＋`migrate.mjs` 前 `pg_try_advisory_lock`；`0041` 令牌可吊销；判据必库内 `current>0` 非 `claims.version>0`。
- 🔴 **登录「微信登录失败」＝subjects 唯一键冲突（D-230）**：`UNIQUE(user_id,name)`＋同名默认学科 ⇒ 批量 `update user_id` 必撞键 ⇒ 永久登不进。唯一实现 `auth/subject-merge.ts`（两入口共用、先改挂引用再删行、在其它表之前；`questions` CASCADE）。⛔ 改挂引用加 `user_id` 条件（跨账号脏引用被 SET NULL 清空）。M164 锁。

## 🔴 检索与判定（03；判定层一行未动是放行前提）
- 真相源 `shared/question-match.ts`。**P0 六条硬闸串联否决、⛔ 改加权求和**：≥3 长锚点／题干 ≤6000 字／设问一致／锚点共现限对象内／相邻解析段 ≥8 字不串题号／来源唯一；举证倒置。
- ⛔ 向量库/Reranker/LLM 兜底；⛔ 拍照搜题（exact 才放解析）；⛔ 已证伪重走（P-013/014）。⛔ 宣称命中提升/误判归零/全覆盖；样本只作方向、不算召回率；唯一够格指标＝`0021 review_events`（0 行）。图形：定位不到不入库不下发、⛔ 相邻题顶替；公式必须 PDF 渲染；⛔ WMF／`≤→£` 假证伪。

## 🔴 接口与前端（04 全文 194KB，动前必读）
- **像素单一真源（D-200）**：`preset-pixels.ts` 唯一＋`sync-preset-pixels.mjs` 生成副本（`preset:check` 阻断）；⛔ 在 `image-editor.tsx` 再写一套；黑白＝高对比灰阶，⛔ 硬二值化。
- **源保真/几何/贴边（D-201~206）**：编辑器必 `upgradeThumbUrl`、几何不吃 1280 预压、关闭即 `aiSeqRef++`；`sr_scale` 缺省 1、`conformSize` 只缩不放、仅高清扩展才 `displayMaxEdge=2400`、⛔ `key` 指 `original`；⛔ 加白边 ⇒ 墨迹投影补检 `ocr-edge-gap/rescue.ts`（三入口）、左右默认关；UVDoc 后 ⛔ 再跑射影，护栏 `image-perspective-guard.ts`（≥78%/±10%/≤1.25×）。
- **60s 硬顶（D-198/199）**：`Network.request` 必显式 timeout ≤55s；`auto`＋`enhance+x2` 走 `POST /api/jobs`（`shouldUseImageJob()` 单一判据）；⛔ 全局关 OCR／拆 x2 守门；发货后端先前端后；⛔ 未真机不说「已解决」。
- **令牌/隐私（D-135/145/146）**：未登录可用≠无鉴权；401 无条件清牌＋`ensureAuthToken(true)`；正式号一律 `silentRelogin()`（⛔ 换匿名牌）；首发前必 `tokenForRequest()`；`guardPolicy`＋`guardPrivacy` 串行；失败禁 `catch {}`；面客说「资料库」；tab 只能 `switchTab`。
- **输入框一条路（D-226~228）**：⛔ iOS 特判；框高只由内容决定；键盘避让只走 `reveal(measureSelector)`；`value` 永远下发＋`onInput` 里 `flushSync()`；插符号＝`hideKeyboard→60ms→write+focusAt`；⛔ `selection-*`／反算行高。
- **图片/像素（D-229/231~234）**：`getImageInfo` 对 WebP `fail invalid` ⇒ 唯一 `lib/image-measure.ts`（⛔ 裸调／按扩展名猜；失败先 `hideLoadingSafe()`）；想像扫描王要**降**锐化（0.375→0.25），⛔ 墨迹曲线/二值化；`illumStrength=0.65` 四档统一，⛔ 按档回 0.5／抬 enhance 0.8（漏整段 23/26）；**D-255 平坦暗区自适应**（`maxStrength≤0.78`＋双闸门 `darkRatio0.6`/`flatLimit0.4`＋`gainMax2.6`，强度图必 blur；灰块真因是 `GAIN_MAX=2.0`＋`×0.65` 两重截断，只提 strength 永远到不了 214 压白线；与 D-234「⛔ 按图自适应」不冲突——那是整图级、这是逐格级）；**D-258 enhance 也参与且必须与文档曲线成对**（`applyDocumentCurve(222/60/0.75/20)` 替 `stretchPercentileGray`——后者的 lo 取全图最暗 2%，大面积手影本身就占最暗 2% ⇒ 把要治的当黑场，130→68 死黑；⛔ 只开自适应无效，⛔ 二遍归一化/粗尺度压平/thetaHigh≤208 全是错路）；gamma LUT **2048**（⛔ 256／漏 v=255；思傅拍板保持）；**D-265 brighten 改「反射率归一化＋墨迹加深」**（`applyReflectanceBrighten`：白点 0.86、墨迹加深 k=0.75@s0.5、净 gamma 1.4875、对比 1.15；背景<250 0.00–0.01%，OCR 1822/51 vs 旧 1792/51；⛔ 固定 214 硬压白／硬阈值白化／旧链后追加；仅 brighten，gray/enhance/bw 原链未动）；`ocr-page` 默认 `rectify=true`，`curved:false` 只跳自研曲面**不跳 UVDoc**，弯曲图只有 UVDoc 能治。OCR 零劣化，⛔ 宣称识别提升。**D-267 低对比自适应门控**（`lowContrastFactor`：归一化前原图 spread<100 且 ≥250 白底<50% ⇒ f；`lowMix=f·min(1,2s)`；brighten gamma×(1+0.48lowMix)、bw +0.10/15/0.03lowMix、enhance +0.15/0.04lowMix；gray 零改动；f=0 常规图逐字节不变、成品防叠加；p669 修复 OCR 45/54/52 锚点 CER 0.315/0.278/0.295；M181；生产已覆盖 dist、开发版 2026.12.17.1 已传、未真机）；**D-268 列表修复**（首页最近题目分页：`INBOX_PAGE_SIZE=20`/`loadMoreInbox`/`pages` 保住已翻页数/`onScrollToLower`+底部可点；复习本 `range=auto` 锚点带 `reviewCtxKey(subjectId,kw,tag,due)`，跨上下文不复用 `since`、`resetAndLoad` 仅显式点时间段且上下文未变才算 auto 窗口、空结果清锚点、`activeSinceRef` 统一同筛选刷新/翻页、`loadSeqRef` 序号守卫；M182；仅前端，未真机；开发版 2026.12.17.2 已传、未 push）；**D-269 汇总漏题兜底+Word可读化**（`resolveFigureMode` 显式 none+空题干+有 `question_images` ⇒ 兜底 whole（有题干 none 不变）；`fetchImages` 记 `unitStart` 题面 0 单元不再发答案；`combineIntoDocx` heading/lines 先 `latexToReadable` 再切行；两条源题 10 题只出 8 题+孤儿答案；M183；未改库数据/前端，未真机）；**D-270 汇总默认文字+内嵌切图**（`resolveFigureMode`：题干有文字+`question_inline_figures` 非空 ⇒ 一律 inline（覆盖 stored whole/none/page），不显示原始整题图；无切图仍 whole；`fetchImages`/`questionParagraphs` 去 `hasInlineFigure` 门、未消费切图按 slot 升序追加（同前端 D-158）、DOCX 受上限；生产 7 条回填遗留；M184；生产已覆盖 3 dist；未真机、未 push）；
- 其它易犯：页码后端 0 基⇒唯一 `+1`；`avatarUrl` 存 key⇒先 `downloadFile`；⛔ 裸 `new Date('yyyy-MM-ddTHH:mm')`；chip 必 `nowrap`；`ocr_text` 不进判定层；LaTeX 过 `latexToReadable()`。
- **资料库批量编辑（D-261~264 / P-106，细节见 rules/04）**：多选图片（按名自然序）→ 弹层「开始合成」→ **留在弹层显示合成后前 5 页**（默认 brighten）→ 下方批量编辑四档（enhance/brighten/gray/bw）+「预览效果」/「回退」（客户端快照栈；初始默认增亮）→「完成并替换原图」才走异步 `library-process`（TTL 300s／前端 310s；⛔ 同步接口）替换原图。预览 `POST /api/library/batch-preview`：只读、只处理前 5 张、user_id 隔离、不落库不删原图。**PDF 不再有独立「统一编辑」菜单**：并入卡片「编辑内容」页，改名「批量编辑」；编辑页顺序必须是 **批量编辑 → 添加图片到末尾 → 删除页**。批量编辑预览＝`pdf-page-thumbs` 带 `preset`（只读、前 5 页）；保存＝`edit-pdf op='preset'`（≤20 页、`buildPresetPdfFromSource` 同源渲染+像素+合成、library 走 `replaceProcessedFile` 清旧文字/OCR+重入队、document 走 writeBack；保存顺序 append→remove→preset；前端预判最终页数≤20）。**D-264 PDF 路径只对图片内容区套预设**：`processRenderedPage`（近白阈值 `PAGE_BLANK_CHANNEL=250` 求包围盒→裁出内容区→同一 `applyPresetPixels`→贴回原页；⛔ 动 `preset-pixels.ts`／图片路径；三处渲染页调用点；满版/空白页退整页；已烘焙旧暗块的 PDF 二次处理改善有限，需从未处理源重来）。删除页保持 D-262：点「删除页」前 6 页缩略图、点选待删、可加载后续页（`page` 1 基、单次≤10）。⛔ 旧称「逐页处理/统一编辑」；`pdf_tool.py --render-all --render-dir` 落盘只回 `image_path`（**部署别漏 `/opt/gk/ocr-engine/pdf_tool.py`**）。M175 12 + M176 4 + M177 6 + M178 5 条；⚠️ 未真机验收。

## 🔴 侧车与 OCR 自检（04）
- `:9300` legacy／`:9301` `gk-ppsv3` 主路径；高清不用侧车（本地 sharp）。`/healthz` 200≠能用：连续失败计数→重启，先看 `/ppsv3` 是否 500。校准归一 1280/0.75/fail-closed。
- 🔴 **D-235 摆正失败不许静默**：只对可自愈快速失败重试 1 次（⛔ 超时类）→ `rectify_failed`＋`notice`；降级不进缓存；`OCR_RECTIFY=0`＝主动关闭不算故障。M169。
- 🔴 **P1 自检已冻结（D-236~238）**：两批实验**无可行 ROC 工作点**，根因是判据设计非样本量；**只写日志、⛔ 下发前端/弹提示**；⛔ 调阈值蒙混（改判据需新 D 号）。

## 🔴 发布与验证（06）
- 🔴 **真机调试断开＝IDE/基础库不匹配（D-259）**：预览能开、真机扫码即断开 ⇒ ①查 `project.config.json` 的 `libVersion`（IDE 会从 3.17.4 改成 **3.18.2**），**改文件/提交/私有配置都会被 20~30s 回写**；②查 IDE 版本 `resources/app.asar.unpacked/package.json`——本机 2026-12 已升 **2.02.2612010**（旧 1.06.2303220 的限制已解除），`libVersion` 已对齐基线 3.17.6（仍需防 IDE 静默改写）；③基础库清单 `WeappVendor/vendorinfo.json` 里 **3.17.4 已被撤下**（下拉勾不到，⛔ 别再建议选它，基线常量已改 3.17.6），3.17.x/3.18.x 分别要微信 **8.0.76+/8.0.80+**；④IDE 只有 `0.0.0.0:8001` 面向局域网（426 WebSocket），本机 WLAN 是**公用**且无入站规则 ⇒ 用 `dev-allow-firewall-debug.bat` 放行，手机访问 `http://192.168.3.242:8001` 有响应＝通。⛔ 别把「换了 3.17.6 也不行」当「与版本无关」。
- 🔴 **上传开发版（D-256）**：`opacity:c?0.6:1` 压成 `c?.6:1`（esbuild/terser 都会，换 jsMinimizer 无效）⇒ 微信 IDE 当可选链、`compilejs` 报 `undefined`。修=`scripts/fix-minified-optional-chain.mjs`，**已挂 `build:weapp` 末尾**，`release-check` 阻断。⛔ 用 `node --check` 通过断言产物健康。报错会伪装成「需要重新登录/-38 编译中」⇒ 早改传参换真错。重启 IDE 清 token（登录与上传须同实例）；`.ide` 端口僵死要全杀后让 CLI `--port` 自启。✅ 已传 `2026.12.14.2`（1,226,366 B＝仓库产物）；`.1` 是 terser 试版。✅ 已传 `2026.12.15.1`（1,203,030 B，角标 1e1dccf）。⚠️ IDE 升 2.02.2612010 后 `userDirPath` 哈希换 `abe84b1c…`，服务端口真开关是 `settings.security.enableServicePort`；为 false 时 CLI 必报 `wait IDE port timeout`，只写 `.ide-status=On` 无效；主进程提权时无权强杀 ⇒ 请思傅手动开「设置→安全设置→服务端口」，再同端口 `islogin`＋`upload`（明细 rules/06 §6.5）。
- ⛔ 个人主体不得共享题库/UGC；AI 助手对用户不可用（`AI_PUBLIC_ENTRY=false`）；禁教育培训文案。发布门两阻断＝`urlCheck`／`__usePrivacyCheck__`（**只发布态写 true**，否则「无效 app.json」）。验证 `ide-verify.mjs --launch --marker`；冷启动唯一解＝纯 Node 写 UTF-8 `.cmd` 交 `explorer.exe`（只认 9222＋哨兵）；⛔ Start-Process/WMI/schtasks；测试期禁真登录。
- **外部弹窗别甩锅自己/IDE（12-15 Bright Data）**：微信开发者工具全目录无 `brightdata|pcfreetime` 命中；弹窗来自 1 月装的**格式工厂修改版**常驻 SDK（README 写 created 12.01.2026 during Format Factory install）。⛔ 时间重叠≠因果。本机删除通道：安全策略拦 `Add-Type`/COM，✅ 用 `[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(...,SendToRecycleBin)` 逐文件进回收站（明细 rules/06）。
- 🔴 **CI/记账（D-245~247）**：`gate` 27/27；`static-lock` 单独作业 12 模块/89 条已生效（run `48807085198`）⇒ ✅「静态红线已在 CI 阻断」。记账固定分层：`17 接口/231 + 32 命令门/382 + 115 静态/709 + 0 真机 + 0 指标`。⛔ `api-core` 无密钥跳过⇒别说「接口已阻断」；⛔ `continue-on-error` 凑绿；⛔ 报「164/1322」当质量；存活审计未跑≠断言会变红；**CI 绿≠可上线**。
- 🔴 **接口层（D-250/251）**：实测 **231 条/执行 230/通过 230/跳过 1**；⛔ 硬编码档位天数（默认 2 档⇒7 天/28 天）；⛔ 前面断言失败会掩盖后面（M15）；⛔ `OCR_ENGINE_DIR` 指空目录让 M17 必红；必须用 `scripts/verify/env/` 搭环境（build-dist→remote-setup→run→teardown），⛔ 手写临时命令（旧法跑 11-13 dist、差 157 文件）；`collectArtifact()` 阻断级；可信口径＝`git.sha` 与 `artifact.tree_fingerprint` 同时对齐；⛔ 系统 `tar`（用内置 ustar）。⛔ 230/230 ≠ 可上线。明细 06 §6.2–6.4
- 本机删除守卫：`rm -rf`／`fs.rmSync` 被拦；合规＝逐文件 `[IO.File]::Delete`（≤10/批）＋自底向上删目录；删前备份＋列清单。

## 全局 ⛔
励志推送/智能排程/ZPD/打卡激励；向量库或 LLM 兜底；拍照搜题；WMF 与 `≤→£` 假证伪；Start-Process 起微信；改加权求和；宣称命中提升/误判归零；说「异地备份为 0」；`continue-on-error` 凑绿；把「行数相同」当派生表未变。

## 流程（00/07）
家长主用；改「学习行为」先过 20a §5.1 三问＋§6.2 M1–M11；GK-OPS-22：L0/L1/L2＋提案 P-NNN＋台账 D 号；动 `question-match.ts` 前建档；设计决策逐题确认。缺口序 C3 错因>C2 信心>C1 梯度>C5 交错。**push 等思傅明确说**；要实际进展、别堆方案。
