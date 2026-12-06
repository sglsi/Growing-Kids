# Growing-Kids 长期约定（r81 · 索引＋红线）

> **结构**：本文件＝索引＋最高优先级红线（自动注入）。明细在 `.workbuddy/memory/rules/NN-*.md`（**动相关领域前必读**）；证据在 `docs/reports/`、`proposals/P-NNN`、`docs/design/method/decision-log.md`（D-NNN）、`MEMORY-full-archive.md`。
> **维护**：新规则先写 `rules/`；本文件只留「闯祸级红线＋指针」，目标 <10KB。🔴/⛔ 不得从两层丢失。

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
- **其余已定稿条目一律在 `rules/04` 按 D 号索引，动前必读**。关键词速查：光标＝两个 pnpm 补丁＋`flushSync()`＋丢非字符串 `detail.value`＋全仓 `ui/Textarea`；编辑跳屏（D-207/208）＝`reveal` 有光标才按比例滚、**无光标时长框一 px 不滚**（WebView 的 focus 事件无 `cursor`）、autoHeight 聚焦锁高度地板、⚠️ **聚焦期⛔ 不许再写原生 textarea**（D-210：地板只压包裹层）；🔴 **iOS 光标＝归原生；任何「接管光标」都已被真机证伪（D-211 定性 → D-212~D-217 全部作废 → D-218 撤除，待真机验收）**：思傅 2026-12-04 22:50 原话「光标第一次点击的时候落在正确的位置，**然后程序将光标又重新计算了一个位置**，光标又从正确位置跳到不正确的位置上」⇒ **原生定位本来就准，是我们的二次写把光标改错**，且误差随行号累积（越往后越偏）。⛔ 不许写 `selection-start/end`、⛔ 不许造 `focus:false` 边沿（`false` 在微信里还会直接收键盘）、⛔ 不许再反算行高（`height/lineCount` 在 autoHeight+minHeight 下必被撑高：128÷4=32px vs CoreText 真实 22.4px）、⛔ `src/lib/textarea-hit-point.ts` 已删除**不许请回**（门禁 M162 A 组钉住）、⛔ 说「已解决」。页面 `cursor` 通道保留（插符号/OCR 回填/清空定位用），但本组件不再持有任何选区状态（内部 state 只剩 `lockMin`）。

现行 `Textarea` **只做滚动避让**：触摸三件套仅 iOS+`revealBox` 挂载、handler 零 setState、`onTouchStart` **先 `rectRef=null` 再量**包裹层（旧 `top` 会偏掉上次滚动量）→ `settleReveal` 取 `ratio=clamp01((点击y − 框top) / 框高)`（autoHeight 下框高＝文本总高，**一行都不用猜**，故不可能「越往下越偏」）→ `tapScrollRef`（`idle/pending/done`）保证 `focus` 与 `touchend` 谁先到都**只滚一次** → 90ms 后 `reveal(selector,{caretRatio:ratio})`（`reveal` 内部还会等 320ms 让键盘动画结束）；长按 / 划动 >10px / 度量未到（140ms 兜底走 D-208「不许盲滚」）分别让步；安卓零监听器、逐像素不变。⛔ **永不再「点框即置末尾」**（用户改不了别处＝不可用，M162 钉死）。入口是 `<Textarea revealBox={{selector, reveal}}>`，⛔ 页面别再自己调 `kb.reveal`（滚两下）；⛔ **全组件不出现 `focus:false`**（D-218 已删掉那条强制失焦）；内部 state 白名单只许 `lockMin`/`capped`（M12，D-220 加 `capped`）；🔴 **键盘常驻＝限高 + 框内滚动（D-220，2026-12-05，**取代** D-219 的判断）**：iOS 下滑动文本框 ⇒ **页面/ScrollView 滚动触发收键盘＋textarea 失焦** ⇒ 再点重聚焦 ⇒ 光标回开头＝**死循环**（安卓无此问题）。⛔ **`hold-keyboard` 从设计上就不管滑动** —— 字节版官方 `textarea` 文档 Tip 原文「hold-keyboard 时点击页面不会收起键盘，**但滑动页面仍会收起键盘**」，D-219 上线后思傅真机确认「加上之后滑动照收、点别处也照收」（社区 2021-11 已有 iOS 失效反馈）⇒ **任何属性都挡不住，唯一出口是让滑动不发生在页面上**。现行做法：内容越过 `maxHeight`（**默认 280**）⇒ `capped=true` ⇒ **包裹层与内层写同一个 `cappedH`**（D-209「半行浮出」是 height 只给内层、壳内容盒矮 26px；两层恒等不可能溢出）＋**关掉原生 `autoHeight`**（开着时 height 不生效；且必须写在 `{...rest}` **之后**，否则被调用方 `autoHeight:true` 盖回）＋⛔ 锁高时不叠 `minHeight`（CSS 里 min-height 压过 height）；解锁带滞回 `LOCK_RELEASE_SLACK=24`；🔴 **只在 iOS 生效**（`if (!IS_IOS) return 0`）—— 安卓滑动本来就不收键盘，限高对它只有代价（逐像素不变）。**键盘遮挡＝「推不上去」，按四环验证（D-221，2026-12-05）**：①键盘多高（`bindfocus` 的 **`detail.height` 就是键盘高度**，同步；`onKeyboardHeightChange` 常晚到/不来；**iOS 兜底按屏高 42%**）；②可见区底（`visibleBottom=windowHeight−kb` 的前提是「windowHeight 不含键盘」，用 `baseWinRef`+`winShrunk` 判窗口是否已被压缩，⛔ 无条件 double-subtract 会把可见区算成极小值）；③`computeRevealScroll`；④**真滚得动**（`scroll-view` 只有内容高 > 容器高才滚，`maxScroll=内容高+留白−容器高` ⇒ 留白下限取**一屏**）。🔴 **D-220 的真正断裂：`detail.height` 拿到了却只放进 `reveal` 的局部变量、从未回写 hook 的 `keyboardHeight` 状态**，而 `bottomPadding=basePadding+keyboardHeight` 用的是状态 ⇒ 留白恒缺键盘高 ⇒ `scrollTop` 被钳制 ⇒ 框永远推不上去（现象：框在屏幕 1/3 处一动不动、下半被键盘盖、滑到下面十几行就到底）。⇒ **算出值 ≠ 让值影响布局**，两件事必须分开验证。现行：`reportKeyboardHeight(h)` 回写（页面透传）+ `reveal` 内把 kb 与 `setScrollTop` 同批 setState + blur 归零。`wholeBoxFits`（框高 ≤ 可见区）时**整块顶到键盘上方**（＝官方 `adjust-keyboard-to="bottom"` 的手动实现）。⚠️ 核心假设「限高后滑动由原生内部消化、不传导到页面」来自 2019 社区报告（同层渲染前），**未在本机确证**；若仍不行按 P-095 第五节：①`ScrollView enhanced` → ②键盘期 `scroll-y=false`（代价：框外也看不到）→ ③全屏编辑态 `page-container` → ④重新评估 editor。⛔ 不许跳级、⛔ 不许回「接管光标」。🔴 **D-222（2026-12-05 晚）：记忆页「故障依旧」不是两套模板 —— 全仓只有一份 `ui/Textarea`（题干/答案/记忆/识别/文档全用它），两页 `revealBox` 四字段也完全相同，差别只在留白挂哪一层**：详情页 `<ScrollView><View style={{paddingBottom:kb.bottomPadding}}>` ✅，记忆页 `<ScrollView style={{paddingBottom:kb.bottomPadding}}>` ❌。机制：**`scroll-view` 的 padding 属于容器盒模型，只压可视内容盒、不增加可滚内容高度** ⇒ `maxScroll` 不变 ⇒ `scrollTop` 被钳 ⇒ 算出 154 实滚 0。⇒ 已固化 **`ui/KeyboardScrollView`**（`scrollY` + `scrollTop/onScroll` 接 kb + **`paddingBottom` 写死在内层 `<View>`**，`scrollY` 不开放），记忆页与详情页两分支全部改用；⛔ 页面不许再自己摆 `paddingBottom`（M162 B8 钉死）。**第二处真因：`reveal` 量的是整块区域**（`#answer-box` 含标题 28 + 符号栏 44 + Card padding 32 + 提示 40 + mt-4 16 ≈ 160px），限高框 280 ⇒ 整块 460+ ⇒ 超可见区 ⇒ 判「长框」⇒ **一 px 不滚**；⇒ 量点改 **框自己的包裹层** `#gk-ta-box-*`（`measureSelector`），`revealBox.selector` 降级为纯语义标识（⛔ 改它不再影响滚动）。**机型适配**：框高不再写死——`capH = min(maxHeight, visibleHeight − 24)`，`visibleHeight = baseWinH − keyboardHeight`（键盘弹起才 >0，用**弹起前**窗口高算，⛔ 用当前值会 double-subtract），`revealBox.visibleHeight` 透传；`capH ≤ 可见区` ⇒ `wholeBoxFits` 恒真 ⇒ 整块顶到键盘上方。🔴 **D-223（2026-12-06）：三个现象（插符号丢光标／滑不到符号栏／页面乱跳）是一个病根 —— 符号栏活在页面层，而 textarea 是原生组件，焦点/光标/滚动页面层都说了不算**。🔴 **iOS 18「textarea 失焦再聚焦 → 光标回开头」是微信官方未修复缺陷，`cursor` 属性治不了**（社区 2025-09 仍报未修；uni-app #5359）⇒ ⛔ 任何「插完 refocus」的路都不通。⛔ `keyboard-accessory` 被否（再占 ≤200px 高度）；✅ 现行 = `math-symbol-dock.tsx` **面板与键盘同高同位互相切换**（思傅：键盘已占半屏不可再加），三条纪律：①面板高＝键盘高 ②**面板期间完全不聚焦**（唯一形态 `if (!symPanelRef.current) qCaret.refocus()`）③先 `reportKeyboardHeight(面板高)`→再 `hideKeyboard`→再开面板，另补 0ms 上报（`handleBlur` 无条件上报 0，掉一帧就 `scrollTop` 被钳、页面往上跳）。框可见高扣工具条 40px（`textVisibleH`）。符号数据单一来源 `SYMBOL_PAGES`。文本框（D-209）＝⛔ 别在**调用点**传 `style.height`，一律 `autoHeight`+`minHeight`；身份/记忆写链（D-137/138）＝匿名壳占 `device_id` 原地升级、记忆写必 header+unwrap；文档/上传（D-139/140）＝列表必刷新＋序号守卫；混合勾选（D-142）＝勾几条带几条、⛔ 按 kind 丢整页图；草稿（D-144）＝只在进程被杀/误滑恢复、主动返回走 `clearDraft`；拍照增亮（D-150 取代 D-149）＝预览图永不落库、确认走 `enhance_preset=brighten`+`sr_scale=1`；资料索引侧车 `:9302` 并发 1、withUrls 必剥。
- 🟢 打印 D-091~094：Canvas2D 硬墙 1365，治本走 `POST /api/image/crop-box`；页图 216dpi。

## 🔴 侧车与高清
- `:9300` legacy 常驻（快、无 blocks）／`:9301` `gk-ppsv3` 主路径（按需、带 blocks）；高清不用侧车（本地 sharp），只一致性校验调两次。`/healthz` 200≠能用：连续失败计数→重启；先看 `/ppsv3` 是否 500。校验归一长边 1280、阈值 0.75、fail-closed 未动。

## 🔴 发布与验证
- ⛔ 个人主体不得做共享题库/UGC 分享；AI 助手对用户不可用（`AI_PUBLIC_ENTRY=false`＋fail-closed）；禁教育培训文案。发布门两阻断＝`urlCheck`／`__usePrivacyCheck__`（**只发布态 `GK_PRIVACY_CHECK=1` 写 true，开发态省略**，否则「无效的 app.json」）；mp 前置只认 `docs/reports/mp后台-隐私指引7项与UGC声明-操作指引.md`。
- 验证 `ide-verify.mjs --launch --marker "<特征串>"`；冷启动唯一解＝纯 Node 写 UTF-8 `.cmd` 交桌面 `explorer.exe`，只认 9222＋哨兵；⛔ Start-Process／WMI／schtasks。测试期禁真登录。
- 本机删除守卫：`Remove-Item -Recurse`／`rm -rf`／`fs.rmSync` 被拦，回收站不可用。合规＝逐文件 `[System.IO.File]::Delete`（每批 ≤10 校验）＋自底向上 `[System.IO.Directory]::Delete(p,$false)`；删前备份＋警告＋列清单。

## 全局 ⛔ 禁止清单（细节见各 rules）
励志推送／智能排程／ZPD／打卡时长激励；向量库/Reranker/LLM 兜底（判定层）；拍照搜题；WMF 与 `≤→£` 假证伪；Start-Process/WMI/schtasks 起微信；改加权求和判定；宣称命中提升/误判归零；说「异地备份为 0」。

## 流程
- 家长主用；改「学习行为」先过 20a §5.1 三问＋§6.2 M1–M11；GK-OPS-22：L0/L1/L2＋提案 P-NNN＋台账 D 号，先查台账再评审；动 `question-match.ts` 前建档；设计决策逐题确认。
- 缺口序 C3 错因 > C2 信心 > C1 掌握梯度 > C5 交错。本地 commit 照常做，**push 等思傅明确说**。要实际进展、别堆方案。
