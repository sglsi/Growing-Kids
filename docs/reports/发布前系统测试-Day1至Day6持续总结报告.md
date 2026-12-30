# 发布前系统测试（B 标准版）Day 1～Day 6 持续总结报告

- **文档版本**：v1.19（在 v1.18 基础上登记思傅对开发版 `2026.12.29.11` 的两机复测反馈并实施 **D-363**：原话「安卓手机和iOS系统中这两个问题当前依然存在，即iOS系统中连删、回车卡顿；「⌨ 系统键盘」和数学符号切换时，页面不在光标原始位置附近，切「⌨ 系统键盘」时会到光标原始位置下部，切数学符号时会到光标原始位置上部；安卓手机中文本框下部进行回车操作时界面会跳到文本框的上部的其他位置」。三症状仍在的根因：① D-362 的定长格子只锁住了**数组长度/顺序**，每次按键仍把**全部槽位元素重建**（真实代码实测：中段连删一次要重写 **192 格**）；② D-362 为避免跳位采取「切换时绝不发滚动指令」，结果切换后**光标是否还在视野里完全没人管**；③ 安卓换行时微信容器自己滚一下，`onScroll` 把这次**无触点滚动误判成「用户自己滑屏」**，于是随后 400ms 内该做的轻推全被跳过。D-363 修法：面板改**间隙缓冲格池**（光标两侧留空、就地擦写/填补，每键 **1~2 格**）+ 视图层**元素身份缓存**（只重建 `view.changed` 槽位）；切换态按**实测矩形**做一次归位校正（`computeSwitchCaretDelta`：落在可见带内一像素不动，只修真实遮挡/出屏；切回键盘用切换前实测的「光标格相对框上沿偏移」+ 键盘弹稳后校正）；`useKeyboardAvoid` 增加**触摸归因**（`markUserTouch` 由 `KeyboardScrollView` 的 `touchstart/touchmove` 打点，无触点滚动不再算用户滚动）+ 打字**两拍探测**（第二拍只在真实位置漂移 ≥2px 时以挪走后位置重量）。空位格改回**空字符串**（零宽空格是软断行机会，会把单词从中间劈开）。门禁：新增 **M269（15 用例，含真实格池连删/连回车 20 次预算、`computeSwitchCaretDelta` 真值表、fake-React 定时器世界里的 6 条切换行为用例）**，同步 M263/M264/M265/M266/M267/M268 契约，**21 模块 181/181 PASS**、D-363 负样本 **9/9** 全抓出、`tsc`/ESLint/`ui:check`/`method:check`/`preset:check` 全过；代码 commit **`3910673`（未 push）**，本地 `dist` 已按 HEAD 重建（**1,489,408 B**，角标 **`12-30 10:59 · 2f1b247`**；前端源码 = `3910673`）、`release-check --dev` **14/2/0**，开发版 **`2026.12.30.1` 已上传**（TOTAL **1,610,466 B**，AppID `wx48bf5ba9bae0bf39`），待按新增附录 **C3m** 复测（C3l 标历史：复测未通过）。**本轮无模拟器 `setData` 字节实测**（开发者工具自动化端口未开），量化口径为「每键变更格子数」。以下为 v1.18 正文：v1.18 在 v1.17 基础上补记 D-362 首次 push 后远端 CI 静态锁 M18 红线的定位与修复：思傅授权推送后，commit `f6758e9` 触发远端 CI Run `52652145548`，「静态锁（M18+M163–M173）」**88/89、FAIL M18「<Text> 不得绑 onClick（Taro 4.1.9 丢事件）」**，命中 `src/components/dock-panel-editor.tsx` 两处 `<Text onClick>`（系 D-357 逐字 token 沿用、D-362 定长单元格未改，因该批 commit 此前从未 push、CI 首次才检出；本地 19 模块回归集合不含 M18 故漏检）；修复：点击统一由外层 `<View onClick={handleContainerTap}>` 捕获、`e.target.id` 解析被点 `<Text id>` 槽位再交 `handleCellTap`，`<Text>` 槽位只保留 `id` 不绑事件，排版/定长数组/单次 setData 字节数完全不变；同步 M264 B1 断言（新增 M18 合规契约），负样本精确双红（M18 + M264 B1）、CI 静态锁套件 **89/89**、19 模块 **155/155**；代码修复 commit **`7c77bb4`**，补传开发版 **`2026.12.29.11`**（1,603,196 B，角标 **`12-30 09:18 · 7c77bb4`**）待按附录 **C3l** 复测。以下为 v1.17 正文：v1.17 在 v1.16 基础上登记思傅对 `2026.12.29.9` 的真机复测反馈并实施 D-362：原话「在连续按十几次的回车或删除键的时候，光标的开始状态是一动不动，等你的输入停止间隔若干秒之后，会全部一下反应出十几个回车或删除操作，连续按←→也是，光标是间隔跳跃式行进；「⌨ 系统键盘」和数学符号切换时，页面不在原位附近，切「⌨ 系统键盘」时会回到原位下部，切数学符号时会回到原位上部；安卓手机中当前情况比之前能好一点，上部和中部回车时还能看到光标所在位置，下部还是会显示到其他位置；先查阅一下之前的记录，看之前是如何进行修复成功的；之前没有用到镜像层这项技术，这项技术对数学符号还是比较成功的，可以保留」。回查历史（D-212～D-218 光标归原生不估算、D-223、D-289 受控 ScrollView 根因、D-353/354/357/358/360）后实施 D-362：① **面板连续按键卡顿/停手一次性刷出**——模拟器实测根因：旧自绘视图按「行→字符+光标节点」渲染，一次删除/回车/←→ 让节点数组变长变短或换序 ⇒ 整篇文本所有节点重发（1 次 setData **≈15.8 KB**、连删 12 次合计 **31.9 KB**；插入仅改两格 397 B）；改为 `buildPanelCells` **定长单元格序列**（文本+光标摊平为一串同类型 `<Text>` 槽位，光标自己就是一格、品牌色加粗 `|`，容量按 64 阶只增不减，整篇在同一 `pre-wrap` 流内自然折行）⇒ 单次按键 setData **360~580 B**（约 1/30）；② **切系统键盘/切数学符号不回原位**——整体撤回 D-361 `holdScroll`（80ms 轮询 `scrollOffset` + 双帧写回），按 D-289 已验证根因在 `useKeyboardAvoid.onScroll` 加 80ms 防抖把真实滚动位置回写 `scrollTop` state（程序滚动窗口 300ms 内顺延，差 <0.5px 不 setState，`onScroll` 内仍零 setState）；③ **安卓下部仍偏**——撤回 D-361 `estimateCaretLine`（与 D-215～D-218 同类估算，⛔ 不许请回），回到 D-360 末尾锚点口径（只在末尾增长时按真实盒底轻推，中段不估不滚）。改写 M264/M268 等门禁、19 模块 **155/155 PASS**、D-362 负样本 **10/10** 全抓出；开发版 **`2026.12.29.10`**（1,624,473 B，角标 `12-30 08:58 · 5837d24`）已上传待按附录 **C3l** 复测，代码 commit `5837d24` 未 push。以下为 v1.16 正文：v1.16 在 v1.15 基础上登记思傅对 `2026.12.29.8` 的真机复测反馈并实施 D-361：iOS 点「Ω 数学符号」面板已能出现、面板内输入/回车/删除/切回键盘通过（输入略卡，思傅自疑手机），**新问题**为点 Ω 开面板时界面跳到页面最顶端而非光标位置；安卓手机系统键盘回车**越往下位置越不正常**（疑估算不适配机型/字号，问能否参照 iOS 或直接取光标位置）。D-361 修法：① iOS 开面板/切回键盘用 `holdScroll` 锁定并闭环恢复滚动位（`#kb-scroll` `scrollOffset()` 每 80ms 校验 + 偏离 >2px 双帧写回 + 700ms 窗口 + 用户触摸即让位）；② 安卓非末尾插入改为「实测行高（`onLineChange` 的 `height/lineCount`，12~48px 护栏）+ 内容宽度折行」估算光标行后交轻推（末尾增长仍按真实盒底，拿不到行高/宽度不猜、48ms 重试一次）；并如实说明：**小程序原生 textarea 无法直接取光标像素坐标**，iOS 之所以好是因为定位用了真实手指触点居中。开发版 `2026.12.29.9`（角标 `12-30 00:04 · c77c186`）已上传待按附录 C3k 复测，代码 commit `c77c186` 未 push。以下为 v1.15 正文：D-360 针对思傅对 `2026.12.29.7` 的两机复测反馈「iOS 下故障依旧；安卓手机上故障也依旧；角标均正常」：① iOS 点「Ω 数学符号」仍无面板——D-359 只延迟了 `setFocused(false)`，但固定栏可见条件里带 `kb.keyboardHeight > 0`，点按钮原生先失焦→键盘高归 0→固定栏在 tap 送达前已被卸载，改为失焦后 `accessoryHold` 粘住固定栏 300ms + 底距粘在最后键盘高 + 两键加 `onTouchStart`（手指按下即触发，早于 blur/收键盘）；② 安卓系统键盘回车仍跳——D-359 仍用 `detail.cursor` 判「是否末尾」（历史已证其不可信/缺失），改为**纯文本差值**判末尾（只有新文本在末尾严格增长才轻推），并改 `ui/Textarea` `handleLineChange` 不再 `setLockMin`（回车/折行零 setState）；开发版 `2026.12.29.8` 已上传待按附录 C3j 复测，代码 commit `9bc471a` 未 push）
- **最近更新**：2026-12-30
- **依据方案**：`docs/design/GK-QA-24-发布前系统测试方案与流程设计-B标准版.md`（GK-QA-24）、`docs/design/GK-QA-15-测试策略与用例设计.md`（v1.13）
- **配套可勾选执行表**：`docs/reports/发布前系统测试执行表-B标准版.xlsx`
- **决策与证据索引**：`docs/design/method/decision-log.md`（D-346～D-362）

---

## 0. 维护规则与排期口径（思傅指定）

1. **单一主报告**：本文件是 B 标准版测试执行的持续总结主报告。后续 **Day 2、Day 3、Day 4、Day 5、Day 6 每次总结形成后，同步更新本报告**，不另起互相分散的同主题总结文件。
2. **每次更新固定改 5 处**：
   - ① §1「一页速览与阶段门状态」；
   - ② 对应 Day 章节正文（做了什么、实测数字、发现了什么、未闭环什么）；
   - ③ §8「缺陷与观察项台账」（新增/修复/关闭状态同步）；
   - ④ §9「Git / CI / 候选包版本台账」；
   - ⑤ 附录 A「思傅侧待办清单」中已完成项打勾销项，新增人工配合项及时补入。
3. **历史不改写原则**：已封存的 Day 章节结论保留原貌；后续翻案或补证用「YYYY-MM-DD 追记」追加，不悄悄篡改旧数字。
4. **排期编号说明**：GK-QA-24 原设计为 **4 天预算（Day 1～Day 4）**；思傅明确要求总结覆盖到 **Day 6**，故本报告预留 Day 5、Day 6 章节。若实际第 5/6 天用于灰度观察、问题回归、顺延缓冲或收尾复盘，按**当天实际工作与对应门禁（G3/G4）**记录，不为凑天数硬造用例。
5. **记账纪律（防总数幻觉）**：
   - 接口层、命令门/静态门、模拟器 E2E、真机用例、OCR GT **分层报数**，禁止把各层简单相加当作「发布质量达标证明」。
   - 不把 SKIP 算 PASS；不因测试未跑过而放宽产品断言（QA24-BUG-01 即保留真实红灯到修复为止）。
   - **CI 绿 ≠ 可上线**；模拟器只读冒烟 ≠ 真机全链通过；便携本地库通过 ≠ 生产已发货。

---

## 1. 一页速览与阶段门状态（截至 2026-12-28 Day 1 收口）

### 1.1 一句话结论

**Day 1 AI 侧自动化建设与原定未闭环自动化项已全部落地**：E1 隔离栈跑通且基线 115/115、新增 M251–M259 九个模块（仅 1 个已拍板带入的 P2 失败）、M250 光标仿真发现并修复 D-346、E2 模拟器只读冒烟 17/17、**D-6（M251/M256 精简子集入 CI）已实施并本地实测 4.4s 全过、全表 DB 残留 0**、`ocr:gt` 已实跑（rc=1 基线漂移，未改基线文件掩盖）。
D-6 与 Day 1 全部 4 个本地 commit 已推送 `origin/main`，远端 **CI 三绿（Run `52203731719`，其中 D-6 精简子集步骤在 CI 实测 4 秒通过）**。
**剩余未闭环项全部收敛为「只能思傅本人做的账号/素材/真机速通」三类人工任务**（见附录 A）。

> **Day 1 后输入专项滚动补充（截至 v1.7）**：D-350（`2026.12.28.1`）真机实测「改善但未根治」后，D-351 交替停靠方案上传 `2026.12.28.2`（角标 `12-28 21:30 · f8ed575`）。思傅在 **iOS 与安卓双端真机复测**确认暴露出 6 组新现象：① iOS 点「数学符号」与「← →」后键盘收起且**界面直接跳回顶部**（多轮必现）；② 安卓初期同 iOS，多轮后大部分变正常；③ 先插符号再点 ← → 基本正常、直接点文本框再点 ← → **软键盘直接消失**；④ 面板态插符号→点文本框调光标→再插符号**偶发退出输入**；并要求安卓取消 ← →、增加删除键、光标定位显示在可视输入区中间。据此拍板实施 **D-353** 并上传开发版 `2026.12.29.1`（commit `81a7ab7`）。思傅对 `2026.12.29.1` 的**安卓真机测试**反馈仍有两处明显异常：① 详情页上下滑像有力量往回拽、上下来回跳（根因为 D-353 在 KSV `onScroll` 每帧写回 `scrollTop` 属性形成拉锯）；② 首次点文本框界面来回闪、**光标落到文本框结尾**而视图停在框开始位置、第二次点才正常（根因为 `adoptFocus` 置 `setFocused(true)` 使 `<Textarea>` 新增下发 `focus:true` 触发程序聚焦默认落末尾），并提出新增「回车」、键盘栏「数学符号/删除/回车/完成」四键均匀分布。据此完成 **D-354** 并已上传开发版 **`2026.12.29.2`**（1,598,510 B，角标 **`12-29 10:26 · 60c5e38`**，commit `60c5e38` **未 push**，`origin/main` 停在 `874b153`）。思傅随后对 `2026.12.29.2` 的真机测试反馈：手机文本框位置显示正常，但仍存在① 数学符号面板态光标不在输入框中显示；② **安卓平板**切数学符号键盘时页面跳到详情页末尾（偶尔开头）且面板有时消失；③ **iOS** 点击文本框光标落在文本开始位置、点「数学符号/回车/删除/← →」后键盘都收起且操作不能进行。据此完成 **D-355** 并已上传开发版 **`2026.12.29.3`**（1,602,295 B，角标 **`12-29 11:37 · fb39a7d`**，commit `fb39a7d` **未 push**，连同前序未推 commit 与 v1.9 文档 commit 本地共领先 `origin/main` 6 个 commit）。思傅对 `2026.12.29.3` 的三端真机反馈：**iOS 所有故障依旧**（光标落开头、点按钮键盘收起不能操作、光标不显示）；**安卓手机**点数学符号时多出一层不随页面滚动的文本框内容遮挡界面、点回车/删除键盘消失再显现且四键框架上跳后再回位；**安卓平板**回车/删除键盘消失再显现（框架不跳）、点数学符号仍跳页面开头/结尾或出现同样悬浮层。据此**思傅拍板 A**（键盘栏只留 Ω/完成，编辑全部并入面板）并完成 **D-356**：删除键盘态编辑键与 blur→refocus 队列；`cursor` 移除由拦截改为回落官方默认 `-1`；`DockCaretOverlay` 改为输入框相对定位包裹内 `absolute` 内嵌层随页面滚动；新增开发版 **`2026.12.29.4`**（1,596,040 B，角标 **`12-29 12:39 · a13f59b`**，commit `a13f59b` 未 push，连同前序与 v1.10 文档 commit 本地共领先 `origin/main` 8 个 commit）。思傅仅测安卓手机后对 `2026.12.29.4` 的反馈：**镜像层与真实输入层位置不一致**（只能看到镜像层、点击镜像层与实际光标误差大、光标没在镜像层上显示、不知道实际输入位置在哪），且**镜像层边缘四周能看到底层输入框的部分文字**，并质疑覆盖层模式能否适配不同品牌手机/平板。判定镜像叠加方案根本不可行（原生排版与覆盖层两份独立排版不可能对齐，非调参可修），经思傅拍板改为**面板态自绘文本视图**并完成 **D-357**：新增 `panel-text-layout.ts`（行/码点 token、光标槽位、点字符左右半区落点）与 `DockPanelEditor`（单一层、无叠层、光标为排版流内品牌色 4rpx×40rpx 色条、逐字可点），三处输入框按 `open` 条件在面板态换成自绘视图、否则原生 `Textarea`；面板编辑只改页面文本 state + `track`，不再向原生下发 cursor/focus/定时器；删除旧 `DockCaretOverlay`。新增开发版 **`2026.12.29.5`**（1,599,221 B，角标 **`12-29 13:36 · 616a696`**，commit `616a696` 未 push，连同前序与 v1.11 文档 commit 本地共领先 `origin/main` 10 个 commit）。⛔ 未真机验收前不说「已解决」，请先按**附录 C3g**（安卓手机优先，随后平板/iOS）验收，C3f/C3e/C3d 转为历史。思傅仅测安卓手机后反馈 `2026.12.29.5`「当前效果可以」，唯一问题是**连续点删除时界面显示的删除位置和字符比实际慢、容易多删**（回车/输入其他字符也有倾向但不影响使用）。据此实施 **D-358**：面板编辑不再每点一次 `setState` 整页（详情页/记忆页体量大，上次整页重渲染与 setData 未回来、下一次已从草稿 ref 删掉字符 ⇒ 实际领先界面）；改为每次编辑只更新草稿 ref + 面板实时快照 store（`DockPanelEditor` 与光标预览条经 `useSyncExternalStore` 订阅，只重渲染面板小块，显示与删除逐次同步），页面 state 停止编辑 600ms 后合并补一次、关闭面板/切回系统键盘/被动互斥关闭时立即补（换回原生 Textarea 即见最新全文）；逐字 token 的 key/id 改为「行号+行内序号」避免删除后整段节点换 key 重建；符号网格元素 `useMemo` 锁定引用不随编辑重渲染。新增开发版 **`2026.12.29.6`**（1,601,506 B，角标 **`12-29 14:04 · 434c835`**，commit `434c835` 未 push，含 v1.12 文档 commit 本地共领先 `origin/main` 12 个 commit）。思傅对 `2026.12.29.6` 的安卓手机反馈：**自绘面板多次测试「功能差不多了」**，但提出两点——① **系统键盘的回车键按下去后文本框会跳**，光标所在位置不能聚集在屏幕可视区域中（平板未测试；iOS 无此现象）；② **iOS 上点键盘栏「Ω 数学符号」不能调出数学符号面板/输入键盘**，其余功能未能测试（连续删除问题本轮未再提及）。据此实施 **D-359**：① iOS 点固定栏按钮先触发原生 textarea 失焦、iOS 随后才派发 tap，旧 `onDockBlur` 立刻 `setFocused(false)` 把固定栏卸载致 tap 落空 ⇒ 键盘态普通失焦改为延迟 **`ACCESSORY_BLUR_HOLD_MS=300`** 再隐藏（期间重新聚焦或 `openSymbols/finishKeyboard` 立即清定时器）；② 面板切回系统键盘时原生 `<Textarea>` 是重新挂载，旧代码同批 render 带 `focus:true` 创建在 iOS 不弹键盘 ⇒ `backToKeyboard` 改为先关面板挂载、**`DOCK_FOCUS_AFTER_MOUNT_MS=120`** 后在定时器内 `focusAt`（focus 属性 false→true 边沿），重开面板/收起/手动聚焦/其它输入框聚焦都取消待执行回焦；③ 系统键盘打字防遮挡旧用 `cursor/len` 比例估光标 Y（`rect.top + ratio*rect.height`），长文本带换行时比例失真，按回车多一行越过阈值就猛跳 48~70px ⇒ **只在光标位于文本末尾**（末行 ⇒ 盒底可信）时做防遮挡，`caretY` 用量到的真实 `rect.bottom`，回推余量 **72→44**（`TYPING_KEEP_GAP`，越界 1px 只轻推约一行），中段编辑一律不自动滚。新增 M266 **5/5**、M261/M262 断言同步两阶段回焦，17 模块 **145/145 PASS**、负样本 **5/5** 全抓出；新增开发版 **`2026.12.29.7`**（**1,602,300 B**，角标 **`12-29 21:26 · d8baf25`**，commit `d8baf25` 未 push，含前序与 v1.13 文档 commit 本地共领先 `origin/main` 14 个 commit）。⛔ 未真机验收前不说「已解决」，请按**附录 C3i**（iOS 先测点 Ω 出面板与切回键盘，安卓系统键盘回车不跳屏，平板待测），C3h/C3g 均转历史（连续删除回执仍请顺带补）。**思傅对 `2026.12.29.7` 的两机复测反馈：「iOS下故障依旧；安卓手机上故障也依旧；两个机子的角标均正常」**（角标正常说明包已更新，问题在 D-359 修复未命中真因），据此实施 **D-360**：① **iOS 点 Ω 仍无面板**——D-359 只把 `setFocused(false)` 延后 300ms，但固定栏可见条件 `!open && focused && kb.keyboardHeight > 0` 仍依赖实时键盘高：点输入框外按钮原生 textarea 先失焦 → 系统键盘收起 → `onKeyboardHeightChange(0)` 让 `kb.keyboardHeight` 归 0 → 固定栏在 tap 送达前就被 React 卸载（且 `accessoryBottom=kb.keyboardHeight` 同步跳到底部），延迟 `focused` 完全无效。改为新增 `accessoryHold` state：键盘态普通失焦时置 true 并配 `ACCESSORY_BLUR_HOLD_MS=300` 定时器，`accessoryVisible` 改 `!open && focused && (kb.keyboardHeight > 0 || accessoryHold)`、`accessoryBottom` 改「键盘高>0 用实时值，否则粘在 `lastKbHRef` 最后真实键盘高」；并在 `symbol-dock.tsx` 给「Ω 数学符号」「完成」两键加 `onTouchStart`（手指按下即触发，早于 blur/键盘收起/tap 派发；`openSymbols` 加 `if (openRef.current) return` 幂等，`onClick` 保留兜底）。② **安卓系统键盘回车仍跳**——D-359 仍信 `detail.cursor` 判是否末尾（`p >= curText.length - 1`），而中间编辑时 `bindinput.detail.cursor` 不可信/可能缺失（`caret-decision.ts` 顶部历史已实证），一旦中段回车被报成末尾，就用长文本框底边（离光标几百 px）算位移 → `scrollBy` 大位移 → 文本框跳、光标甩出可视区；改为**纯文本差值判末尾**：`lastInputTextRef` 存上次文本，本次文本公共前缀后若仍有余后缀（`editEnd !== curText.length`）即中间编辑一律不滚，只有「变长且严格在末尾增长」才轻推，`cursor` 参数仅保留接口兼容（`void cursor`）；另发现 `ui/Textarea` 的 `handleLineChange` 每次回车/自动折行都 `setLockMin` → 组件重渲染 + Taro setData 改包裹层样式 → 聚焦中的原生 textarea 重新布局（与本文件「打字链路里一次 setState 都没有」自相矛盾、安卓回车跳的另一来源），改为只记 `seenHRef.current = h` 不再增长地板（地板仍只在聚焦那一刻由 `handleFocus` 锁一次、只升不降、失焦 `setLockMin(null)`）。新增 **M267 4/4**、M266/M158/M162 断言同步，18 模块 **149/149 PASS**、D-360 负样本 **6/6** 全抓出；新增开发版 **`2026.12.29.8`**（**1,602,822 B**，角标 **`12-29 22:51 · 9bc471a`**，commit `9bc471a` 未 push，含 v1.14 文档 commit 本地共领先 `origin/main` 16 个 commit）。⛔ 未真机验收前不说「已解决」，请按**附录 C3j**（iOS 两位机分别测点 Ω 出面板与切回键盘，安卓系统键盘中段回车不跳屏，平板待测；C3i 转历史）

> **输入专项 D-360 复测与 D-361 再收口（截至 v1.16，2026-12-30）**：思傅对开发版 `2026.12.29.8` 的复测反馈：**iOS 点输入框调出系统键盘→点「Ω 数学符号」面板出现，面板内输入符号、回车、删除等都正常**（输入过程中略微卡顿，思傅自疑手机原因），**新问题：点「Ω 数学符号」面板出现时界面会移动到页面最顶端、不是光标所在位置**；**安卓手机系统键盘在文本框上部输入回车较正常，越往下位置关系越不正常**（疑估算不适应不同机型与字体大小，问能否参照 iOS 或直接调取光标位置）。据此实施 **D-361**：① iOS 开面板/切回键盘用 `holdScroll` 锁定滚动位并闭环校验恢复（`#kb-scroll` `scrollOffset()` 每 80ms 校验 + 双帧写回 + 用户触摸即让位 + 700ms 窗口）；② 安卓非末尾插入改为「实测行高（`onLineChange` 的 `height/lineCount`，12~48px 护栏）+ 内容宽度折行」估算光标行后交轻推（末尾增长仍按真实盒底，拿不到行高/宽度时不猜、48ms 重试一次）；并如实回答：**小程序原生 textarea 无法直接取光标像素坐标**（无 `selectionchange`、`bindinput.cursor` 中段不可信），iOS 之所以好是因为定位用了真实手指触点居中。开发版 **`2026.12.29.9`**（1,606,217 B，角标 **`12-30 00:04 · c77c186`**）已上传待按附录 **C3k** 复测；**未 push**（本地领先 `origin/main` 19 个 commit，`origin/main` 仍停在 `874b153`）；未真机验收前不宣称已解决。另：开发版号沿 12-29 序列续为 `.9`（实际构建/上传在 12-30 凌晨）。

> **输入专项 D-363（截至 v1.19，2026-12-30）**：思傅对开发版 `2026.12.29.11` 的两机复测：「iOS 系统中连删、回车卡顿；「⌨ 系统键盘」和数学符号切换时，页面不在光标原始位置附近，切「⌨ 系统键盘」时会到光标原始位置下部，切数学符号时会到光标原始位置上部；安卓手机中文本框下部进行回车操作时界面会跳到文本框的上部的其他位置」，并要求联网借鉴经验 + 回查前期修复教训、尽量彻底解决。**三个症状仍在的根因**（与 D-362 的收口口径直接相关）：① D-362 只锁住了单元格**数组长度与顺序**，视图层每次按键仍把**全部槽位元素重新创建**（真实代码实测：中段连删一次变更 **192 格**）⇒ 逻辑层每键都要 diff/重发一整排节点；② D-362 为避免跳位规定「切换时绝不发滚动指令」，于是切换后**光标在不在视野里没人负责**（切系统键盘时键盘 + 附件栏把光标行盖住 ⇒ 看起来「跑到光标下部」；切数学符号时面板占位把内容顶上去 ⇒ 「跑到光标上部」）；③ 安卓换行时微信容器会**自己**再滚一次，`onScroll` 把这次无触点滚动记成「用户滚动」，导致其后 400ms 内我们的轻推全被跳过，页面停在平台滚出来的位置。**修法**：① `src/utils/panel-text-layout.ts` 新增 `createPanelCellBuffer` **间隙缓冲格池**（光标左右预留 `panelGapSize=6~48` 空位、容量 64 阶只增不减、`PANEL_PAD_CELL=''`、`CARET_MOVE_LIMIT=8`；三条就地快速路径「纯光标移动 / 光标处插入 / 光标前删除」各自 `relabel` 结构自检通过才提交，任一不成立就整体重排兜底，且同文本同锚点幂等复用上一轮视图）；`dock-panel-editor.tsx` 加 `slotsRef` **元素身份缓存**（只重建 `view.changed` 列出的槽位，其余复用同一元素对象）⇒ 每键 **1~2 格**；② `scroll-reveal.ts` 新增 `computeSwitchCaretDelta`（带内＝0，含光标在框首行；只认真实遮挡/出屏；可见带 <48px 不动；`windowShrunk` 不二次扣键盘高），`use-symbol-dock.ts` 在切面板后 **180ms** 用 `panelCaretSelectorRef` 量光标格、切回键盘前 `capturePanelCaretOffset` 实测「光标格相对框上沿偏移」并在 **640ms**（键盘高未稳再补一次 **320ms**）校正一次，`SWAP_CORRECT_FRESH_MS=2500` + `closePanel/finishKeyboard/全局切换/卸载` 清定时器；③ `use-keyboard-avoid.ts` 暴露 `markUserTouch/getUserTouchAt/getScrollTop`，`onScroll` 只在**有触点或仍在 400ms 用户惯性内**才归作用户滚动（触点归因窗口 900ms），`KeyboardScrollView` 的 `touchstart/touchmove` 打点并链式保留外部回调；打字防遮挡改 `probe(followUp)` **两拍**，第二拍仅在真实位置漂移 ≥2px 时以挪走后位置为基准重量（`TYPING_SETTLE_PROBE_MS=320`）。**验证**：新增 **M269（15 用例）**＋同步 M263/M264/M265/M266/M267/M268，**21 模块 181/181 PASS**；负样本 **9/9** 全抓出（ZWSP 空位格、去元素缓存、槽位改 `<View>`、任何滚动都算用户滚动、切换校正短路、只探一拍、请回 `holdScroll`、请回光标行估算、删除时正文整体左移）；`tsc` 0 错误、ESLint 干净、`ui:check` 0 违规、`method:check` 三硬门过、`preset:check` 双端一致；`ui/textarea.tsx` 仍 0 改动。**状态**：代码 commit **`3910673` 未 push**（`origin/main` 已在 12-30 09:24 推进到 `90752b3`，D-363 代码 + 文档 commit 共 6 个未 push），本地 `dist` **1,489,408 B**、角标 **`12-30 10:59 · 2f1b247`**（前端源码 = `3910673`；`release-check --dev` **14/2/0**、干净工作区重跑 **21 模块 181/181** 且产物身份 ✅ 与 HEAD 一致），开发版 **`2026.12.30.1` 已上传**（`cli.bat upload --port 48969`，TOTAL **1,610,466 B**；本机开发者工具自动化端口 9421 未开，本轮未能补采模拟器 `setData` 字节），待按附录 **C3m** 复测；**未真机验收前不宣称已解决**。

> **输入专项 D-362 CI M18 红线收口（截至 v1.18，2026-12-30）**：思傅授权推送后远端 CI Run `52652145548` 静态锁作业 88/89、**FAIL M18「<Text> 不得绑 onClick（Taro 4.1.9 丢事件）」**（`dock-panel-editor.tsx` 两处 `<Text onClick>`，D-357 沿用、D-362 定长单元格未改，该批 commit 首次 push 才由 CI 检出，本地 19 模块回归集合不含 M18）。这是真机隐患：Taro 4.1.9 下 `<Text onClick>` 可能丢点击，影响面板点字落点。修法：点击由外层 `<View onClick={handleContainerTap}>` 捕获，用 `e.target.id`（被点 `<Text id>`）定位槽位后交 `handleCellTap` 按字符矩形中线落点；`<Text>` 只保留 `id` 不绑事件，**排版、定长单元格数组与单次 setData 字节数完全不变**。同步 M264 B1 断言加 M18 合规契约；负样本加回 `<Text onClick>` 精确双红（M18 + M264 B1）；CI 静态锁套件 **89/89**、19 模块 **155/155**、tsc/ESLint 全过；修复 commit **`7c77bb4`**，补传开发版 **`2026.12.29.11`**（1,603,196 B，角标 **`12-30 09:18 · 7c77bb4`**）待按附录 **C3l** 复测；连同前序共 **22 个 commit** 已 push `origin/main`，远端 CI **三绿 Run `52653868126`**。

> **输入专项 D-362（截至 v1.17，2026-12-30）**：思傅对开发版 `2026.12.29.9` 的真机复测反馈：① iOS 面板态连续按十几次回车/删除，光标一动不动、停手后一次性刷出十几个操作，连按 ←→ 也间隔跳跃（D-357 自绘视图卡顿）；② 切「⌨ 系统键盘」回原位下部、切数学符号回原位上部；③ 安卓手机比之前好一点，上/中部回车可见光标，下部仍会显示到其他位置；④ 要求回查历史成功路径、保留面板自绘（镜像层）技术。回查历史（D-212～D-218 光标归原生不估算、D-223、D-289 受控 ScrollView 根因、D-353/354/357/358/360）后实施 **D-362**：① 面板自绘视图改**定长单元格**（文本+光标摊平成同类型 `<Text>` 槽位、光标自成一格、容量 64 阶只增不减、`pre-wrap` 自然折行）：模拟器实测旧实现一次回车/删除 setData ≈15.8 KB（连删 12 次 31.9 KB），新实现 360~580 B（约 1/30），连按不再排队一次性刷出；② 撤回 D-361 `holdScroll` 轮询，改用 D-289 同源的 `onScroll` 80ms 防抖回写 `scrollTop` state（程序滚动 300ms 窗口顺延、差 <0.5px 不写、`onScroll` 零 setState），切换面板/键盘不再发任何滚动指令；③ 撤回 `estimateCaretLine` 估算（与 D-215～D-218 同类，⛔ 不许请回），安卓回到 D-360 末尾锚点口径（只在末尾严格增长按真实盒底轻推，中段不估不滚）。保留 D-357 面板自绘与 D-358 快照同步。M264/M268 改写，19 模块 **155/155 PASS**、D-362 负样本 **10/10** 全抓出。开发版 **`2026.12.29.10`**（1,624,473 B，角标 **`12-30 08:58 · 5837d24`**）已上传待按附录 **C3l** 复测；未 push（含 v1.17 文档 commit 本地共 21 个 commit 领先 `origin/main` `874b153`）；未真机验收前不宣称已解决。

> **Day 2 AI 侧实施补充（截至 v1.5，2026-12-29）**：思傅指令「先继续进行 D2 的实施」，本轮完成 AI 侧可自主推进的两项——① **QA24-BUG-01 根治**（D-352）：`search-keyword.ts` 加 `MAX_KEYWORD_LENGTH=200` 码点截断 + `MAX_OR_FILTER_CHARS=6000` 长度预算，M253 3/4→**4/4**，E1 全量 **152/152 PASS**，负样本精确变红；② **`OCR-GT-D1-DRIFT` 归因定案**：纯 RapidOCR 原图即复现漏 `÷`，确认为本机评测 venv（rapidocr **1.2.3** < `requirements.txt` ≥1.4、PP-OCRv3 模型）与 10-28 基线环境差异，**非业务代码回归**，未改 `baseline.json`。✅ 思傅放行 push 后，D-350/351/352 共 5 个 commit 已同步 `origin/main`，远端 **CI 三绿（Run `52335286111`，3 作业全 success）**；G2 传体验版 / E3 真机交叉与云测 Monkey 仍待思傅侧测试号、素材与验收回执。

### 1.2 阶段门（G0～G4）状态

| 阶段门 | 当前状态 | 依据 / 卡点 |
|---|---|---|
| **G0 方案评审** | 🟡 **有条件通过** | D-1～D-8 思傅已全部拍板（选推荐项）；但 G0 准入字面含「A 类测试微信号与第 4 台安卓机落实来源」，微信号实际加体验成员/试登仍待思傅确认。 |
| **G1 自动化就绪** | 🟢 **实质通过（偏差已备案）** | E1 基线 115/115；E1 为 Windows 便携 PG/PostgREST 等效隔离栈（非 Docker 容器，D-349 备案）；M251–M259 全表 DB 增量残留 = 0；E2 模拟器可重复跑通（17/17）；D-6 子集本地 4.4s 全过。 |
| **G2 候选包门** | 🟡 前置已就绪、出包待做（Day 2） | QA24-BUG-01 已修，D-350/351/352 已 push 且 CI 三绿；输入专项 D-351→…→D-362→**D-363** 连续真机收敛中（D-362 `2026.12.29.11` 复测反馈：iOS 连删/回车仍卡、切「⌨ 系统键盘」到光标下部、切数学符号到光标上部、安卓文本框下部回车跳到框上部）；**D-363** 已实施：面板改间隙缓冲格池 + 元素身份缓存（每键 192 格 → 1~2 格）、切换态按实测光标格矩形做一次归位校正、`onScroll` 改触摸归因 + 打字两拍复检；本地 `dist` 已按 HEAD 重建（1,489,408 B，角标 `12-30 10:59 · 2f1b247`；前端源码 = `3910673`，其后仅文档改动），`release-check --dev` **14/2/0**，**开发版 `2026.12.30.1` 已上传**（TOTAL **1,610,466 B**），待按新增附录 **C3m** 在 iOS/安卓复测；`2026.12.29.6` 连续删除（C3h 顺带）与平板/iOS 验收一并在这版补齐；待输入专项真机通过后做正式 `GK_PRIVACY_CHECK=1` 构建 + `--prepare` + 正式 `release:check`、传首个体验版。 |
| **G3 提审准出门** | ⬜ 未开始（Day 2～Day 4/6） | 需 E3 两轮真机、Monkey、Bug 收敛（P0=0、P1=0 或思傅签字）、15 条快速回归、已知 P2/P3 清单思傅签字。 |
| **G4 放量门** | ⬜ 未开始 | 分阶段放量与监控观察。 |

### 1.3 Day 1 未闭环项收口结果

| 原未闭环项 | 本次处理 | 结果 |
|---|---|---|
| D-6：M251/M256 精简子集入 CI `api-core` | 已实现 `ciCore` 标记过滤 + CI 独立步骤 + M256 清理补强 + M238 A1b 静态锁 | ✅ 本地子集 **5/5、4.4s**、零残留；CI 步骤 **4s 通过** |
| Day 1「CI push 三绿」 | 思傅本轮明确一并授权收口所需 push | ✅ **已达成**：Run `52203731719`（commit `6fb91d2`）三作业全 `success` |
| E1 新增模块「清理残留 0」证据缺失 | 新增 `--audit` 对全部 `public` 表前后 `count(*)` 比对 + `GK_CLEANUP_IDENTITIES=1` 注销测试身份 | ✅ **非零增量表数 = 0**（含 `users`）；隔离目录另有 4 个临时上传附件 blob（非 DB） |
| `pnpm ocr:gt` 基线未跑 | 在 E1 隔离栈 + 本机 RapidOCR venv 实跑 fast 7 例 | ✅ 已执行；⚠️ **rc=1**（5/6 非已知项达标，平均 CER 9.8% vs 旧基线 7.2%），未改 `baseline.json` |
| D-2 便携栈替代未正式备案 | 写入 QA-24 G1 表下收口块与决策台账 D-349 | ✅ 正式备案：WSL Docker 在、Hub 拉取超时，采用本机便携等效隔离栈 |
| A 类测试号（D-3）/ 素材 30~50 张 / 真机 J01·J02·J03·J07 速通 | 无法由脚本代替真人微信/真机操作 | 👤 待思傅按**附录 A** 执行并回执 |
| QA24-BUG-01（5000 字关键词 500） | 思傅已拍板按②带入，Day 2/3 集中修 | 📌 P2 已知项保留，M253 对应 1 条保持红灯直至修复 |

---

## 2. Day 1 完成内容全量总结（封存版 + 收口追记）

### 2.1 QA-15 旧口径同步：✅ 完成
- 升级 `GK-QA-15` 至 **v1.13 / 2026-12-27**：
  1. `UI-10` / `TC-QA-008` 改为 D-345 口径（允许键盘收放一次，要求位置准确、连点稳定、落点=手选位+净位移）；
  2. §1.1/§1.3/§7.1/§8.3 真机状态同步为 P0-01 已通过（22 格，按 D-345 拍板口径）；
  3. `TC-QA-001` 改正式提审口径（`GK_PRIVACY_CHECK=1 pnpm build:weapp` → `release-check.mjs --prepare` → 不带 `--dev` 的 `release:check`）。
- M234/M238 版本锚点同步 v1.13 / 2026-12-27。

### 2.2 D-346 iOS 光标仿真扩充与缺陷修复：✅ 完成
- 文件：`src/utils/use-caret.ts`（Day 1 唯一前端业务源码改动），模块 `M250`。
- 扩充 7 组参数扫描：手选位置 k、连点间隔 δ（0~600ms）、1/2/3/5 次与正反交替/边界无效按键、blur 延迟（0~400ms）、会话中 value 变长、500ms 余波回声、400ms 释放检查。
- 仿真抓到旧版慢 blur 缺口（手选位 5 应落 6 实落 19）。
- 修复：兜底窗 120→160ms；方向序列 `applyNudgeDirs` 逐步夹取；非 blur 基准已兜底结算时真实 blur 先到则用真实 cursor 重锚定并重启 280ms 回焦。
- **负样本**：旧 HEAD 代码 M250 **13/14（扫描④红）**；新版 **14/14 PASS**。
- 待真机回归：「手选新位置后立刻慢 blur/连点」需在 Day 2+ 候选包上目视验证。

### 2.3 E1 本机隔离接口栈：✅ 完成
- WSL Ubuntu Docker 29.5.0 存在，但拉取 `postgres:17` 因 Docker Hub 超时失败；未退到生产库跑写测试。
- 采用 `.tmp/qa-e1/` 下 Windows 便携 **PostgreSQL 17.5 + PostgREST 12.2.3**（gitignore，不入库）。
- 端口：PG `15432`、PostgREST `13002`、rest-proxy `13004`、gk-api `13001`；库名 `gk_qa`，复用 `ci-bootstrap.sql` 与 `ci-default-privileges.sql`、47 迁移。
- 防呆硬闸：非 `127.0.0.1`/`localhost` 立即拒绝、库名禁为 `gk`；起栈前只清理 E1 四个端口的残留 LISTENING（不碰 WorkBuddy 进程）。
- 单命令编排 `.tmp/qa-e1/run-e1.mjs` 支持 `--audit`（全表行数前后差审计）和 `--ocr-gt`（隔离栈跑 OCR 基线）；PG 一次性测试实例设 `fsync=off`、就绪超时 120s 防恢复抖动。
- **基线 `M01–M08 + M15`：115/115 PASS（约 8.9s）**。

### 2.4 新增接口与纯函数模块（M251–M259）

| 模块 | 结果 | 核心覆盖 | 质量佐证/契约边界 |
|---|---:|---|---|
| M251 匿名合并守恒 | 5/5 | 真实 `mergeAnonSubjects`：同名合并、题目守恒、6 表无悬空、跨账号脏引用保护、幂等 | 恢复 D-340 错误 `.eq('user_id',anonId)` 后精确变红；`user_id` 迁移属后续 `MIGRATION_TABLES` 不在该函数内 |
| M252 物理删除 | 4/4 | 单删 404、batch-delete 混入他人/不存在/重复 id、重放幂等、越权删保护 | 实测通过 |
| M253 分页边界 | **3/4** | 105 题分页无重无漏、超末页、组合筛选均 PASS | **5000 字 keyword 500 FAIL**（QA24-BUG-01） |
| M254 导出对账 | 3/3 | PDF/DOCX 魔数、`doc_id` 归档、`r:embed` 无断链、纯文字题干进卷、越权 id 不泄露 | 实测通过 |
| M255 配额并发 | 3/3 | 配额纯函数边界、未登录 401、并发用量与实际条目数守恒 | 负样本 `>`→`>=` 变红；默认 `warn` 且无原子扣减，不造伪 FAIL |
| M256 越权矩阵 | 5/5 | 未认证/伪造令牌 401、越权读/写/改学科/改删他人学科与记忆 | 收口补强 `finally` 清理；其中 3 条打 `ciCore` 入 CI |
| M257 上传与 Jobs | 4/4 | 文件魔数、#121 去重、Jobs 契约与无侧车时收敛 `failed` 终态 | 实测通过 |
| M258 目录边界 | 4/4 | 成环拒绝、越权 404/400、`documents` 与 `library_docs` 两表隔离 | 实测通过 |
| M259 纯函数真跑 | 5/5 | figure-mode、来源图 key、folder-tree、同题排版、latexToReadable 单编真跑 | 零外部依赖 |

- 分层合计：基线 **115/115**；新增 **37 条 = 36 PASS + 1 FAIL（QA24-BUG-01）**；Day 1 合并 E1 为 **152 条，151 PASS / 1 FAIL**（不报成「152 全绿」）。

### 2.5 E2 模拟器自动化只读冒烟：✅ 完成
- `miniprogram-automator@0.13.0` 独立装在 `.tmp/qa-e2e/`，不污染根依赖与 lockfile；未改 JSX 加 id（文本/现有节点已够定位）。
- 开发者工具 `D:/AI/wechat_devtools/微信web开发者工具/`，自动化 WebSocket 端口 `48970`（`48969` 是 CLI 端口）。
- `E2E-01~03`：首页渲染与入口、帮助页跳转返回与页面栈、4-tab switchTab 往返不塌缩：**17/17 PASS、0 异常**（`docs/test/e2e-smoke-results.json`）。
- 安全与版本边界：模拟器连 `https://deep-root.cn`（生产后端），故 E2E 严格**只读**；运行时为旧 `1a8afae` 构建产物，不能替代新 HEAD 候选包验证。

### 2.6 执行表、文档与台账：✅ 完成
- 《执行表》6 sheet：填写说明、主路径清单 20、J×A 交叉矩阵、交叉执行 57 格、R-对账表 8 项、Bug 台账。
- 台账记录 D-346 / D-347 / D-348，收口追加 **D-349**；规则 `06-发布与验证.md` 补 CI 子集红线说明。

### 2.7 Day 1 收口新增验证（2026-12-28，D-349）

1. **D-6 CI 精简子集**：
   - `harness.mjs` 增 `ciCore` 标记过滤（仅 `GK_CI_CORE_SUBSET=1` 生效）与可选 `GK_CLEANUP_IDENTITIES=1` 身份注销；
   - CI `api-core` 保留原 115 条步骤不动，追加独立步骤跑 `M251 M256`（M251 取 2 条核心合并/脏引用，M256 取 3 条 401/越权读/越权写）；
   - `compileSubjectMerge` 进程内缓存编译；M256 全 5 条补 `finally` 清理。
   - **本地 E1 实测**：子集 **5/5 PASS，4.4s**（D-6 预算 <20s），全表 DB 残留 0、存储增量 0。
   - **远端 CI 实测（Run `52203731719`）**：基线 `M01–M08+M15` 步骤 7s 通过；新增 D-6 子集步骤 **4s 通过**（2026-12-28 01:41:31Z→01:41:35Z），api-core 整作业 1m9s。
2. **静态门与负样本**：M238 新增 A1b 锁 CI 子集配置；负样本改 `GK_CI_CORE_SUBSET` 为 `'0'` 后 M238 rc=1 且 A1b 精确 FAIL，还原后 5/5 PASS。本地 `M12 M13 M16 M18 M234 M238 M250` **63/63 PASS**；`pnpm method:check` 三条硬门全过；`ci.yml` YAML 解析通过。
3. **E1 全量残留审计**：全新 schema 上跑 M251–M259 + 身份注销，**所有 `public` 表行数增量 = 0**；隔离存储目录新增 4 个测试上传附件文件（本地临时文件，非 DB/生产残留）。
4. **`pnpm ocr:gt` 实跑（fast）**：rc=1（非环境失败 rc=2），结果与归因边界见 §8 `OCR-GT-D1-DRIFT`。

---

## 8. 缺陷与观察项台账（跨天滚动更新）

> 编号口径：`QA24-BUG-NN` 为正式产品缺陷；`OCR-GT-D1-DRIFT` 为基线漂移观察项（确认根因后再决定是否转正式 BUG）。已关闭项保留记录并写关闭证据。

| 编号 | 等级 | 状态 | 现象与根因 | 责任阶段 / 关闭判据 |
|---|---|---|---|---|
| `QA24-BUG-01` | P2 | ✅ **已修复（D-352）** | `GET /api/timeline?keyword=` 传 5000 字返回 500。根因 `server/src/shared/search-keyword.ts` 的 `sanitizeSearchKeyword` 无长度上限，超长 PostgREST `.or()` 串解析失败 | 已修：`MAX_KEYWORD_LENGTH=200` 码点截断 + `MAX_OR_FILTER_CHARS=6000` 变体预算；M243 5/5、M253 **4/4**、E1 **152/152**，负样本（去截断）精确变红；待随 G2 候选包在 E3 上复验 |
| `BUG-03`（既有） | P2 | 🟡 D-353 收口：安卓 ← → 入口已取消（根除安卓边沿闪烁触发源），iOS 键盘态改单次批量回焦（无 `blurEdge`），待真机验收 | 安卓 ← → 闪烁源于聚焦边沿。D-351 在键盘态保留 ← → 并在 iOS 走 `caret.nudge`（含 `blurEdge` 强发 `focus:false`），真机暴露键盘直接消失/收放。D-353 按思傅拍板：**安卓键盘态与面板内均不再提供 ← →**（安卓消除该触发源）；iOS 键盘态 ← → 改入 `opsRef` 队列用真实 `blur.detail.cursor` 结算、20ms 跨 render 单次 `focusAt`（`blurEdge` 恒 false，`bridgeKbH` 撑高度），面板内 ← → 仍纯位置零键盘动作 | 安卓确认键盘栏与面板内均无 ← →；iOS 按 C3c 记录键盘态 ← → 连点 10 次是否仍有明显收放/落点错位（有错位判 FAIL） |
| 插符号键盘收放与符号栏顶出（思傅 2026-12-28 首轮反馈） | P1 | 🟠 D-350 部分改善未根治，已被 D-351 架构取代（待新包验收） | D-350 去掉了主动 `hideKeyboard` 并加 350ms 延迟清键盘高、keepSelector 等，开发版 `2026.12.28.1` 实测「比之前好多了」，但 iOS 每次插入仍保留 20ms `focus:false→true` 受控边沿，连插 20+ 次后按概率累积命中微信 iOS 重聚焦光标回首/尾缺陷并互踩迟到 blur ⇒ 键盘再收放、位置跳、光标随机跳首/尾；符号栏仍在文档流内、面板与键盘同屏叠加 | 见下一行 D-351 关闭判据（面板态彻底不碰 focus/cursor、符号面板移出文档流占键盘原位置） |
| 插符号交替停靠 + 安卓光标不动 + 符号栏出屏 + iOS 单行动框（D-351，思傅 2026-12-28 复测反馈） | P1 | 🟠 D-351 真机实测：交替布局/「我常用」去重方向保留，但暴露跳顶等 6 项新问题，交互已由 **D-353** 修订取代（见下一行） | 改为交替停靠：键盘态在键盘正上方 fixed 放 `Ω 数学符号 ← → 完成`（关原生 `showConfirmBar` 避免双完成栏）；面板态占 `bottom:0; height=panelHeight` 与键盘交替不叠加，面板内 `insertSymbol`/`nudgeInPanel` 纯字符串与锚点运算、零定时器/聚焦/cursor/reveal；进面板先 `reportBottomOverlay` 后 `detach`（并修掉 `focusAt`/`refocus` 20ms/90ms 未登记匿名定时器隐患）保证底部留白与 maxScroll 不塌；预览条实时显示 `…前文 ▏后文…` | 本地 M261 **13/13** + 11 相关模块 **97/97**、6 组负样本全部被抓出（其中 NS2 抓出并推动了 `focusEdgeTimerRef` 真 bug 修复）；开发版 **`2026.12.28.2`**（1,585,759 B，角标 **`12-28 21:30 · f8ed575`**，commit `f8ed575`）已上传。按**附录 C3b** 验收：iOS 连插 50 次键盘零反复收放、位置不跳、落点与预览一致、面板不出屏；文本框可见行数较双开时明显增加 |
| 符号停靠跳顶/键盘消失/调光标退出输入 + 删除键与光标居中（D-353，思傅 2026-12-29 对 `2026.12.28.2` 真机反馈与改造要求） | P1（跳顶/退出输入打断主编辑） | 🟠 D-353 安卓真机部分未过：`localTop` 防跳顶写法引入滑动拉锯、首点光标落末尾，已由 **D-354** 修订（见下一行；其余面板锚点/删除/去 ←→ 保留） | **根因与修复**：① **跳顶**＝`KeyboardScrollView` 直绑 `kb.scrollTop` state，而 `onScroll` 只写 ref 致 state 陈旧为 0/旧值，面板或留白重渲染时原生重放 `scroll-top` 跳回顶部（改 KSV 内部 `localTop` 同步真实滚动）+ `reveal` 迟到定时器（补 `revealTimerRef`/`cancelReveal`）；② **键盘态 ← → 键盘消失/顺序相关**＝fixed 按钮引发原生 blur 叠加 `blurEdge` 强失焦与多次回焦竞态（改为 `opsRef` 队列、90ms 等真实 `blur.detail.cursor` 结算、20ms 跨 render 单次 `focusAt`、`bridgeKbH` 撑高度与留白、`blurEdge` 恒 false、350ms 忽略迟到 blur 回声）；③ **面板开着点文本框调光标偶发退出输入**＝旧 `onDockFocus` 立即关面板致留白先塌 + `detach` 抹掉刚聚焦 focus（改为保持面板打开、`hideKeyboard` 收回键盘并用 `blur.detail.cursor` 精确重锚定，仅点另一输入框才关其它面板）；④ **新功能**＝键盘栏与面板底部新增 `⌫ 删除`（`deleteBefore` 不劈 emoji），安卓键盘栏只留 `Ω/删除/完成`（面板内也不显示 ← →），定位时 `revealBoxReveal` 360ms 守卫居中、打字时 180ms 节流防遮挡轻推 | 本地：M261 13/13、M262 8/8、13 模块 120/120；负样本 6/6（KSV 退回直绑 `kb.scrollTop`、忽略 blur cursor 锚点、点本框关面板、重定位不读 cursor、切面板后迟到居中、安卓泄露 ← → 均被精确抓出）；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过；`ui/textarea.tsx` 0 改动。开发版 **`2026.12.29.1`**（1,595,516 B，角标 **`12-29 09:10 · 81a7ab7`**，commit `81a7ab7`）已上传。**真机判据（附录 C3c）**：iOS/安卓点 Ω 与面板内插删不再跳顶；点文本框定位后光标行在键盘上方可视区中上部且打字不被遮；安卓无 ← →、两端删除键落点准；面板开着点本框调光标后面板不退出、继续插符号落点等于手点位置（允许键盘短暂弹一下收回） |
| 安卓滑动被回拽 + 首点光标跳末尾/视图闪 + 新增回车四键均布（D-354，思傅 2026-12-29 10:16 对 `2026.12.29.1` 安卓实测） | P1（编辑定位与滚动体验核心） | 🟠 D-354 真机部分收敛：`2026.12.29.2` 实测手机文本框位置正常，但暴露面板态光标不可见、平板跳首/尾与面板偶发消失、iOS 光标落开始位置/按钮收键盘，已由 **D-355** 修订（见下一行） | **根因与修复**：① **滑动回拽**＝D-353 KSV 每次 `onScroll` 都 `setLocalTop` 把滞后的手指滚动值写回 `scroll-top` 属性，原生把每次写回当程序滚动与手势抢控制权（改 `commandTop` 只在程序 `kb.scrollTop` 变时更新，`handleScroll` **零 setState**；`useKeyboardAvoid` 程序 `scrollBy`/`reveal` 避开用户滑屏后 400ms 并带 300ms 程序回声保护窗，`onKeyboardHeightChange` 同值不 setState）；② **首点光标落末尾、第二次才正常**＝`adoptFocus` 里 `setFocused(true)` 使 `<TaroTextarea>` 从「无 `focus` 属性」变为 `focus:true` 下发原生，触发微信程序重新聚焦（缺省光标落文本末尾）（改为只写内部 `focusedRef.current`、**绝不改 `focused` state**，手动聚焦 `<Textarea>` 的 `focus`/`cursor` 属性零变化）；③ **界面来回闪/视图在框首**＝无触点坐标时兜底拿「框中点」盲滚 + 安卓 `windowHeight` 被键盘压缩后仍再减一次键盘高 + 居中与打字防遮挡互推（改 `onTouchEnd` 先记 `clientY`、`centerTapPendingRef` 原子消费、**无触点不滚**、`getWindowMetrics`+`windowShrunk` 防双减、居中后 450ms 禁打字回推）；④ **回车与均布**＝`KeyboardEditOp` 增 `'newline'`，键盘态 `keyboardNewline` 走队列真实 blur cursor 结算单次回焦（光标落换行后），面板态 `newlineInPanel` 纯插 `\n`；安卓键盘栏 `Ω 数学符号`/`删除`/`回车`/`完成` 四键 `flex-1` 等宽均布（iOS 另留 `← →`），面板底部也加 `回车` | 本地：M262 扩至 **9/9**（新增 B6 锁手动 `bindfocus` 不改 `focus` 属性、回车落点、无触点不盲滚），13 模块 **121/121**；D-354 负样本 **5/5**（KSV 回写 setState、`adoptFocus` 加回 `setFocused(true)`、去触点守卫、忽略 `windowShrunk`、去 newline 分支均被抓出）；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过；`ui/textarea.tsx` 0 改动。开发版 **`2026.12.29.2`**（1,598,510 B，角标 **`12-29 10:26 · 60c5e38`**，commit `60c5e38`）已上传。思傅实测：**手机文本框位置正常，但面板内光标不可见、安卓平板切符号键盘跳详情页末/首且面板偶发消失、iOS 光标落开始位置且按钮点击后键盘收起无法操作**，由下一行 D-355 继续收口（原判据见附录 C3d 历史）。原判据：安卓详情页上下连续滑 20 次顺滑无拽滞；未聚焦时点长文本中部首次点击光标即停在手指位置、视图落在该点附近；安卓栏四键等宽均布，`回车` 准确换行 |
| 面板态框内光标不显示 + 平板切符号键盘跳详情页末/首与面板偶发消失 + iOS 光标落开头且按钮收键盘（D-355，思傅 2026-12-29 对 `2026.12.29.2` 真机反馈） | P1（iOS 核心输入操作受阻、平板编辑定位失稳） | 🟠 D-355 真机未通过：`2026.12.29.3` 实测 iOS 故障依旧、安卓出现 fixed 覆盖层悬空遮挡与键盘收放，已由 **D-356** 整体修订（见下一行） | **根因与修复**：① **Taro `removeAttribute` 固定下发 `value:''`**＝`ui/Textarea` 条件省略 key + `useCaret` 400ms 释放 `cursor`（以及 `blur`/`detach` 移除）周期性向原生发 `cursor:''`（iOS 解析为 **0** ⇒ 光标落开始位置）与 `focus:''`（破坏原生布尔边沿状态机 ⇒ 键盘收起后 `focus:true` 回不来）；新建 `src/lib/taro-attr-guard.ts` 在 `app.tsx` 安装官方 hooks：`onRemoveAttribute` 对 `cursor` 返回 `true` 完全拦截移除、`modifyRmAttrPayload` 把 `focus`/`hold-keyboard` 移除值改为布尔 `false`；② **面板态框内光标与文本同步**＝原生失焦不画光标，且若 blur 丢失使 `ui/Textarea` 内部 `focusRef` 卡 true 而 `cursorProp` 为 null 则 `trustPage=false` 文本不进框（面板预览变了但框内不变）⇒ 面板插删/微调/重定位统一用 `caret.request(pos, text)` 使 `cursorProp` 非空变化驱动 `trustPage=true`（`focus` 仍 false 不弹键盘），并新增触摸穿透只读覆盖层 `DockCaretOverlay`（相同 `text-base` 排版流内渲染文本并在锚点插品牌色 `▏`，不做索引→像素反算）；③ **平板跳末/首+面板消失**＝切面板收键盘时无触点被动 `bindfocus`（系统焦点转移或 `focus:''` 引发）触发跨框互斥关面板与页面 `reveal` 滚动 ⇒ `boxTouchAtRef` 区分：600ms 内无触点且其它面板开着时，`onDockFocus` 返回 `false`，只收键盘不关面板，详情页/答案编辑器/记忆页 `onFocus` 据此提前 return 不 `track` 不滚屏；④ **键盘态按钮回焦**＝改两阶段队列（300ms 等真实 blur 窗口、blur cursor 算结果存 `pendingResultRef` 不提前 `write`、deliver 定时器内同一同步块 `write` + 新增 `caret.refocusOnce` 同批一次 render 下发 `value+cursor+focus:true`），`useCaret` 增 `holdBlurGrace` 防真实页面 `qCaret.blur(c)` 与迟到 blur 回声打掉回焦 | 本地：新增 M263 **6/6**（真实 `@tarojs/shared` hooks + 原生下发记录器、`ui/Textarea` `trustPage` 最坏场景仿真、被动 focus 双向保护、源码锁），14 模块 **127/127 PASS**；负样本 **7/7**（恢复 `cursor:''`、去 `focus:false` 修正、面板退回 `track`、deliver 外提前 `write`、去 `holdBlurGrace`、去被动保护、去 `onFocus` return 守卫均精确变红）；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过；`ui/textarea.tsx` 0 改动。开发版 **`2026.12.29.3`**（**1,602,295 B**，角标 **`12-29 11:37 · fb39a7d`**，commit `fb39a7d`）已上传。**真机判据（附录 C3e）**：① 面板态输入框内能看到品牌色光标、插删回车文本立即出现在输入框；② iOS 点击文本框光标落点正确不固定跳 0，点键盘栏/面板按钮操作生效且键盘能恢复；③ 安卓平板连续切系统键盘/数学符号键盘 20~30 秒页面不跳详情页末尾或开头、面板不莫名消失 |
| 键盘栏编辑键致键盘收放/框架上跳 + fixed 覆层悬空遮挡 + iOS 光标落开头（D-356，思傅 2026-12-29 对 `2026.12.29.3` 三端反馈；拍板 A） | P1（安卓键盘闪跳、iOS 光标/输入、框内光标遮挡） | 🟠 D-356 安卓手机实测未通过：`2026.12.29.4` 面板态镜像层与原生输入层错位、点击误差大、光标不显示、边缘漏字，已由 **D-357** 整体替换为自绘文本视图（见下一行） | **根因与修复**：① **键盘态按钮必然触发键盘收放**＝微信点击输入框外任何按钮先让原生 textarea 失焦，要在中段插删并保光标必须走失焦→重聚焦边沿 ⇒ 三轮都败在此机制。拍板 A 落地：**键盘态固定栏只留「Ω 数学符号」「完成」**，删除/回车/←→/符号全部并入数学符号面板（面板态键盘已收起、输入框不聚焦，纯文本更新零聚焦零键盘动作）；删除 `keyboardNudge/keyboardDelete/keyboardNewline` 与两阶段队列；② **fixed 覆盖层悬空遮挡**＝D-355 `DockCaretOverlay` 用 fixed 屏幕坐标、页面滚动不跟随 ⇒ 改为输入框自身 `relative` 包裹内 `absolute` 内嵌层（left/right 13、top/bottom 9、`pointerEvents:'none'`、bg-background、text-base、无 maxHeight），随内容滚动；删除 `panelBoxRect` 测量，详情页题干 2 处/答案编辑器/记忆页各自挂载；③ **iOS 光标落开头**＝D-355 用 `onRemoveAttribute` 拦截 cursor 移除，反而让原生永久残留旧 cursor（含空串解析出的 0）⇒ 删除拦截，在 `modifyRmAttrPayload` 把 cursor 移除空串回落官方默认 **`-1`**（不指定 focus 光标），focus/hold-keyboard 移除仍为布尔 false；面板编辑仍用 `caret.request(pos,text)` 驱动 `trustPage`；④ 保留平板无触点被动 focus 保护 | 本地：重写 M263 **6/6**（hooks+原生属性记录器验 `-1`/`false`/无空串、键盘栏无编辑入口+面板连续编辑零聚焦零额外 hideKeyboard、trustPage 最坏场景、内嵌层非 fixed 与三处挂载、被动 focus 双向、源码锁），同步 M261/M262/M172，14 模块全绿；负样本 **4/4**（cursor 不回落 -1、覆盖层改回 fixed、面板退回 track、去被动保护均精确变红）；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过；`ui/textarea.tsx` 0 改动。开发版 **`2026.12.29.4`**（**1,596,040 B**，角标 **`12-29 12:39 · a13f59b`**，commit `a13f59b`）已上传。**真机判据（附录 C3f）**：① 安卓手机/平板点回车/删除不再出现系统键盘收放与工具栏跳动；② 面板打开时输入框内光标层随页面滚动、不遮盖其他内容；③ iOS 点文本框光标落点改善（不再由我们残留 cursor 顶走），面板内所有按钮操作可用 |
| 面板态镜像层与真实输入层错位/光标不显示/边缘漏字 + 覆盖层无法适配多机型（D-357，思傅 2026-12-29 仅安卓手机实测对 `2026.12.29.4` 的反馈；拍板「面板态自绘文本视图」） | P1（面板态无法定位/遮挡底层文字、跨机型适配不可行） | 🛠️ D-357 已实施：15 模块 **133/133 PASS**、M264 **6/6**、7 组负样本全抓出，开发版 **`2026.12.29.5`** 已上传，**待安卓手机优先/平板/iOS 验收**（`616a696` 未 push） | **根因与修复**：① 覆盖在原生 textarea 上的镜像层与原生排版（字体/行高/内边距/折行由微信与厂商系统决定）不可能逐行像素一致 ⇒ 行尾累积偏移导致点击落点误差、边缘漏字、光标错位不可见且无法适配多机型，非调参可修 ⇒ **放弃叠层**：面板打开时原生 `<Textarea>` 由页面按 `open` 条件换成 `DockPanelEditor`（同一时刻只有一份文字），关闭面板/切回系统键盘立即换回原生 `<Textarea>`；② 新增 `src/utils/panel-text-layout.ts`：`buildPanelLines` 按 `\n`/`\r\n`/`\r` 切行、按码点切字符 token（emoji 代理对不拆，空格/制表符转不换行空格，保留原文 UTF-16 下标）、`panelCaretSlot` 把锚点映射到行+字符槽位（换行前后归属、越界夹取）、`panelTapBoundary` 按字符矩形中线决定落字符前/后（只做水平比较，不反算像素）；③ 新增 `src/components/dock-panel-editor.tsx`：外壳沿用 `ui/Textarea` 同串壳类名与调用方 className/style，内层 `text-base` 行高 1.5，每行 flex-wrap 容器内逐字符 `<Text id>` token（`stopPropagation` + `createSelectorQuery` 查该字符矩形），光标为排版流里的品牌色 `BRAND_TEXT` 真实色条（`4rpx` 宽 × `40rpx` 高）插在槽位字符前/行末，点行尾空白落行末，空文本显示同款 placeholder，组件零定时器零 state 零聚焦零键盘；④ `useSymbolDock` 新增 `selectPanelPos(pos)`（`clampDockPos` + `setPos` + `track`），面板态 `insertSymbol/deleteInPanel/nudgeInPanel/newlineInPanel` 不再调 `caret.request`（只改页面文本 state + `track`，零原生 cursor/focus/定时器），保留 D-356 键盘栏仅 Ω/完成、D-355 被动 focus 防护与 `taro-attr-guard`；⑤ 删除 `src/components/dock-caret-overlay.tsx` 及 `relative` 包裹层，详情页题干 2 处/答案编辑器/记忆页改条件渲染 | 本地：新增 M264 **6/6**（纯函数排版/槽位/落点 + 组件契约 + 三处条件替换与旧文件删除 + dock 契约），更新 M261/M262/M263 断言到 D-357 口径；**15 模块 133/133 PASS**；负样本 **7/7**（面板调 request、槽位 off-by-one、空格不转 NBSP、点字符不判左右半区、自绘视图加 absolute、selectPanelPos 不夹取、详情页去掉条件替换均精确变红）；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过；`ui/textarea.tsx` 0 改动。开发版 **`2026.12.29.5`**（**1,599,221 B**，角标 **`12-29 13:36 · 616a696`**，commit `616a696`）已上传。**真机判据（附录 C3g）**：① 面板态输入框只有一份文字（无底层漏字、无悬空浮层），框内能看到绿色竖条光标并随插入/删除/←→ 精确移动；② 点文字（左/右半区）光标落到字符边界 ±半字、不弹系统键盘；③ 滑动页面时框内文字随内容滚动不遮挡其它界面；切回系统键盘原生输入框正常恢复 |
| 面板态连续点删除时界面显示比实际慢、容易多删（D-358，思傅 2026-12-29 仅测安卓手机对 `2026.12.29.5` 的反馈；其余效果确认可以） | P2（编辑时显示滞后致误操作多删，面板核心输入体验） | 🛠️ D-358 已实施：16 模块 **140/140 PASS**（含新增 M265 **7/7**）、7 组负样本全抓出，开发版 **`2026.12.29.6`** 已上传，**待按附录 C3h 安卓手机复测连续删除**（`434c835` 未 push） | **根因**：D-357 面板每次删除/插入都同步 `setState` 页面 state（详情页/记忆页体量大），上一次「整页 React 重渲染 + Taro setData」尚未返回，下一次点击已从同步更新的草稿 ref 再删掉一个字符 ⇒ 页面实际文本领先界面显示；连续点击时整页渲染排队，差距累积，用户按界面判断即多删。回车/输入其他字符同理，但删除的视觉位置直接决定是否继续按，故影响最明显。**修复**：① `useSymbolDock` 新增面板实时快照 store（`PanelSnapshot{text,pos,before,after}`、`subscribePanel`/`getPanelSnapshot`）：`insertSymbol/deleteInPanel/nudgeInPanel/selectPanelPos` 改走 `commitPanelText`/`commitPanelPos`，每次编辑当场只写草稿 ref（新增可选 `stage` 入口，三处页面传 `stage` 只改 `qDraftRef/aDraftRef/contentRef`）+ `publishPanel` 通知订阅者（监听集合拷贝后遍历），**不再每点一次 setState 整页**；`DockPanelEditor` 与 `SymbolDockLayer` 的光标预览条用 `useSyncExternalStore` 订阅快照，只重渲染面板这一小块；② 页面 state 延后合并：`PANEL_STATE_SYNC_MS=600` 停顿定时器（每次编辑重置，到期一次 `write(latest)+setPos(pos)`），`backToKeyboard`/`closePanel`/`closeForGlobalSwitch` 入口先 `flushPanelSync()` 立即补写，保证换回原生 `Textarea` 时 `value` 已是最新全文；③ `DockPanelEditor` 逐字 token 的 key/id 由原文下标改为「行号+行内序号」（删除后后面字符节点不再整体换 key 销毁重建），`symbol-dock.tsx` 用 `useMemo` 锁定 `SymbolGridContent` 元素引用跳过大网格重渲染；④ 无 `stage` 的旧调用/测试退回 D-357 行为（每次直接 write+setPos） | 本地：新增 M265 **7/7**（A1 源码契约、A2 三处接线与稳定 key、B1 连续 5 次删除 0 次页面 setState+快照逐次推进+600ms 后合并补 1 次、B2 连续删除/回车/插符号重置计时+切回/收起立即 flush、B3 被动互斥关闭 flush、B4 仅锚点变化同样快照+夹取、B5 无 stage 兼容）；更新 M264 B3 断言；**16 模块 140/140 PASS**（M12/M13/M118/M123/M124/M158/M162/M172/M221/M250/M260/M261/M262/M263/M264/M265）；负样本 **7/7**（删除仍同步 write、切回/收起/互斥关闭不 flush、不发布快照、不重置合并计时、key 退回原文下标均精确变红）；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过；`ui/textarea.tsx` 0 改动。开发版 **`2026.12.29.6`**（**1,601,506 B**，角标 **`12-29 14:04 · 434c835`**，commit `434c835`）已上传。**真机判据（附录 C3h）**：① 面板内快速连点 8~10 次删除，界面文字与绿色光标逐次跟上手指，停在目标字符即停、不再多删；② 连续插符号/回车/删除混合快速操作同样不滞后；③ 快速删除后立刻点 `收起` 或 `⌨ 系统键盘`，原生输入框显示最新全文不丢字；④ 停顿 0.6 秒后继续编辑或滚动无跳变 |
| iOS 点键盘栏「Ω 数学符号」面板不出现 + 安卓系统键盘按回车文本框跳/光标不在可视区（D-359，思傅 2026-12-29 真机反馈；同时确认 `2026.12.29.6` 数学符号面板「功能差不多了」） | P1（iOS 无法进入面板导致全部面板功能不可用；安卓回车跳屏直接影响输入定位） | 🛠️ D-359 已实施：新增 M266 **5/5**、17 模块 **145/145 PASS**、负样本 **5/5** 全抓出，开发版 **`2026.12.29.7`** 已上传，**待按附录 C3i 在 iOS/安卓复测**（`d8baf25` 未 push） | **根因**：① iOS 点固定栏按钮时事件顺序为原生 textarea **先 blur**、iOS **随后才派发 tap**；旧 `onDockBlur` 立刻 `setFocused(false)` 卸载固定栏，tap 落在已移除节点上不触发 ⇒ 面板打不开。② 面板切回系统键盘时原生 `<Textarea>` 是重新挂载，旧 `backToKeyboard` 在同一批 render 就带 `focus:true` 创建原生节点，iOS 首帧不弹键盘。③ 系统键盘打字防遮挡（`onDockInputImpl`）旧实现用 `cursor/len` 比例估光标 Y（`rect.top + ratio*rect.height`）：题目/答案普遍带换行与长短行，字符占比与排版行位置能差数行，中段编辑按它轻推会把页面推走；按回车多出一行时比例项突变越过阈值，一次跳 48~70px。**修复**：① 键盘态普通失焦（`onDockBlur`）不立刻隐藏固定栏，改为 `ACCESSORY_BLUR_HOLD_MS=300` 定时器延迟 `setFocused(false)`（以 `focusedRef` 真实聚焦态判定；`openSymbols/finishKeyboard/重新聚焦/repositioning/面板态` 立即清定时器）；② `backToKeyboard` 先 `setOpen(false)+setFocused(false)` 让页面挂载原生 `<Textarea>`，`DOCK_FOCUS_AFTER_MOUNT_MS=120` 后在定时器内 `caretRef.current.focusAt(target, latest)`（`focus` 属性 false→true 边沿），面板重开/收起/手动聚焦/其它输入框 `onDockFocus` 经模块级 `keyboardRestoreCancels` 取消待执行回焦；③ `onDockInputImpl` **只在光标位于文本末尾**（`p >= curText.length - 1`，末行 ⇒ 盒底可信）且过 180ms 节流时做防遮挡，`caretY` 用 `createSelectorQuery` 量到的真实 `rect.bottom`（缺省 `top+height`），`computeTypingKeepVisibleDelta` 回推余量 `TYPING_KEEP_GAP` **72→44**（`scroll-reveal.ts`），中段编辑一律不自动滚 | 本地：新增 **M266 5/5**（A1 源码契约：延迟隐藏/延后回焦可取消/只看末尾且无比例估算/余量 44；A2 纯函数：383→21、110→−34、250→0、`TYPING_KEEP_GAP===44`；B1 iOS 失焦保留窗口 100/250ms 仍在、300ms 后隐藏、80ms 后 tap 打开面板且 500ms 不被迟到定时器关掉、重新聚焦取消隐藏；B2 切回键盘立即 `open=false`/`focus=false`/`cursor=-1`，60ms 仍 false，越过 120ms 后 `focus=true` 且 `cursor=期望锚点`，400ms 后 `cursor=-1`，重开/手动聚焦/收起三种取消路径；B3 中段输入与中段回车 0 次滚动、末尾按真实 `bottom=470` 推 68 到 402、再回车按 `bottom=492` 推 90）；M261/M262 B2 断言同步为两阶段回焦；**17 模块 145/145 PASS**（M12/M13/M118/M123/M124/M158/M162/M172/M221/M250/M260/M261/M262/M263/M264/M265/M266）；负样本 **5/5**（失焦同步隐藏、切回同步 focusAt、不取消其它 dock 回焦、退回比例估算、余量改回 72 均精确变红）；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过；`ui/textarea.tsx` 0 改动。开发版 **`2026.12.29.7`**（**1,602,300 B**，角标 **`12-29 21:26 · d8baf25`**，commit `d8baf25`）已上传；`release-check --dev` 14 通过/2 已知警告/0 阻断。**真机判据（附录 C3i）**：① iOS 调出系统键盘→点「Ω 数学符号」数学符号面板必须出现；② iOS 面板内插符号/删除/回车/←→/点字定位均生效，点 `⌨ 系统键盘` 后系统键盘弹回且光标在最后位置、可继续打字；③ 安卓系统键盘中段位置编辑/按回车页面不跳、光标在可视区；末尾输入/回车只轻推约一行不猛跳；④ 面板 `收起`/`完成` 正常；顺带补 D-358 连续删除复测与平板验收 |
| iOS 点键盘栏「Ω 数学符号」仍无面板 + 安卓系统键盘回车仍跳（D-360，思傅 2026-12-29 对 `2026.12.29.7` 两机复测：「iOS下故障依旧；安卓手机上故障也依旧；两个机子的角标均正常」） | P1（iOS 无法进入面板导致全部面板功能不可用；安卓回车跳屏直接影响输入定位） | 🛠️ D-360 已实施：新增 M267 **4/4**、M266/M158/M162 断言同步，18 模块 **149/149 PASS**、D-360 负样本 **6/6** 全抓出，开发版 **`2026.12.29.8`** 已上传，**待按附录 C3j 在 iOS/安卓复测**（`9bc471a` 未 push） | **为什么 D-359 两机都无效**：① **iOS**——D-359 只把 `setFocused(false)` 延后 300ms，但固定栏可见条件 `!open && focused && kb.keyboardHeight > 0` 仍依赖实时键盘高：点输入框外按钮时原生 textarea 先失焦 → 系统键盘收起 → `onKeyboardHeightChange(0)` 让 `kb.keyboardHeight` 归 0 → 固定栏在 tap 送达前已被卸载（且 `accessoryBottom = kb.keyboardHeight` 同步跳到底部），延迟 `focused` 根本管不到这条卸载路径；同时 iOS 键盘弹起时点输入框外按钮首次常被系统吞掉（tap 被 blur/收键盘吃掉）。② **安卓**——D-359 的「只在末尾防遮挡」仍用 `detail.cursor` 判末尾（`p >= curText.length - 1`），但中间编辑时 `bindinput.detail.cursor` 不可信/可能缺失（`caret-decision.ts` 顶部历史已实证），中段回车一旦被报成末尾，就用长文本框底边（离光标几百 px）算位移 → 一次 `scrollBy` 大位移 → 文本框跳、光标甩出可视区；另 `ui/Textarea` 的 `handleLineChange` 在聚焦期每次回车/自动折行都 `setLockMin` → 组件重渲染 + Taro setData 改包裹层样式 → 聚焦中的原生 textarea 重新布局（与「打字链路里一次 setState 都没有」自相矛盾）。**修复**：① `use-symbol-dock.ts` 新增 `accessoryHold` state 与 `ACCESSORY_BLUR_HOLD_MS=300`：键盘态普通失焦时置 true、定时器到期 `setAccessoryHold(false); if (!focusedRef.current) setFocused(false)`，`accessoryVisible` 改为 `!open && focused && (kb.keyboardHeight > 0 \|\| accessoryHold)`、`accessoryBottom` 改为 `kb.keyboardHeight > 0 ? kb.keyboardHeight : lastKbHRef.current`（固定栏不卸载也不跳位）；`openSymbols` 加 `if (openRef.current) return` 幂等；`openSymbols/onDockFocus/backToKeyboard/closePanel/finishKeyboard` 及 repositioning/open 分支清 `accessoryHold`。② `symbol-dock.tsx` 键盘态「Ω 数学符号」「完成」两键加 `onTouchStart`（手指按下即触发，早于 blur/键盘收起/tap 派发），`onClick` 保留兜底。③ `onDockInputImpl` 改为**纯文本差值**判末尾：`lastInputTextRef` 记上次文本，公共前缀/后缀比对得 `editEnd = curText.length - suffix`，`if (editEnd !== curText.length) return`（中间编辑一律不滚），仅「变长且严格末尾增长」过 180ms 节流后按量到真实 `rect.bottom` 轻推；`cursor` 形参 `void cursor` 不再参与判断（`onDockFocus/backToKeyboard/closePanel/openSymbols` 同步 `lastInputTextRef` 基准）。④ `ui/Textarea` `handleLineChange` 改为只 `seenHRef.current = h` 不再 `setLockMin`（地板仍只在聚焦那一刻 `handleFocus` 锁一次、只升不降、失焦清空） | 本地：新增 **M267 4/4**（A1 源码契约：固定栏可见性不再单看实时键盘高、底距粘最后键盘高、失焦粘 300ms、`openSymbols` 幂等、两键 `onTouchStart`+`onClick`、`position:'fixed'` 仍 2 处、打字用 `lastInputTextRef`+`editEnd !== curText.length`、`cursor` 形式化丢弃、`handleLineChange` 不再 `setLockMin`；B1 iOS 键盘高归 0 后固定栏仍留、底距仍 340、100/250ms 仍在、300ms 后隐藏，且 blur→键盘 0→80ms 后 tap 打开面板成功、`hideKeyboard` 只调一次、重复调用幂等、500ms 面板保持；B2 安卓中段插入/中段回车（cursor 故意传末尾）0 滚动、文本未变不滚、末尾追加 `'Z'` 按 `bottom=470` 推 68、末尾删除不滚、末尾回车按 `bottom=492` 推 90；B3 中段替换不滚、程序化回填后首次输入不滚、回填后末尾追加按 `bottom=500` 推 98）；同步 M266 B3 改文本差值口径、M158 C4 与 M162 B5 改「`handleLineChange` 不再 `setLockMin`」；**18 模块 149/149 PASS**（M12/M13/M118/M123/M124/M158/M162/M172/M221/M250/M260/M261/M262/M263/M264/M265/M266/M267）；负样本 **6/6**（可见性退回依赖键盘高、底距归 0、失焦立刻隐藏、去掉 `onTouchStart`、改回 cursor 判末尾、`handleLineChange` 恢复 `setLockMin` 均精确变红）；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过；`ui/textarea.tsx` 口径变更：本轮按 D-360 改 `handleLineChange`（原「0 改动」红线在 D-360 解除，改动限于删除 `setLockMin` 分支，其余受控值/地板/失焦逻辑不动）。开发版 **`2026.12.29.8`**（**1,602,822 B**，角标 **`12-29 22:51 · 9bc471a`**，commit `9bc471a`）已上传；`release-check --dev` 14 通过/2 已知警告/0 阻断。**真机判据（附录 C3j）**：① iOS 调出系统键盘→点「Ω 数学符号」数学符号面板必须出现（按下即触发）；面板内插符号/删除/回车/←→/点字定位生效；点 `⌨ 系统键盘` 系统键盘弹回且光标在最后位置；② 安卓系统键盘在文本中间/行首/行尾按回车 2~3 次页面不跳、光标仍在可视区；末尾连续回车每次只轻推约一行；中段输入/删除不自动滚；③ 面板 `收起`/`完成` 正常并在 `2026.12.29.8` 上顺带补 D-358 连续删除（C3h A 段）与平板验收 |
| iOS 点「Ω 数学符号」面板出现时界面跳到页面最顶端（非光标位置）+ 安卓系统键盘回车越往下位置越不正常（D-361，思傅 2026-12-29/30 对 `2026.12.29.8` 复测；同时确认 D-360 的 iOS 面板链路已通过：点 Ω 面板出现、输入/回车/删除/切回键盘正常，仅略卡） | P1（iOS 打断输入定位；安卓中下部回车光标落到键盘下方不可见） | ⚠️ D-361 真机复测未通过（`2026.12.29.9`，思傅 12-30 反馈）：iOS 面板连按回车/删除光标先不动、停手后一次性刷出、←→ 跳跃；切「⌨ 系统键盘」回原位下部、切数学符号回原位上部；安卓下部仍偏。改按 **D-362**（下一行）。原实施：新增 M268 **7/7**、M267 断言同步、19 模块 **156/156 PASS**、负样本 **7/7** 全抓出，开发版 **`2026.12.29.9`** 已上传，**待按附录 C3k 在 iOS/安卓复测**（`c77c186` 未 push） | **根因**：① iOS——面板打开/切回键盘会替换 `<ScrollView>` 子节点（原生 `<Textarea>` ⇄ `DockPanelEditor`）并 `hideKeyboard`，iOS 原生 scroll-view 在子树替换/键盘收起时把内部 offset 打回 0（D-081/D-289 同源），而 React 侧 `scrollTop` 状态未变不会重下发 ⇒ 界面停在顶部；② 安卓——D-360 只对「文本末尾严格增长」防遮挡（盒底＝光标行），中段编辑一律不滚，`rect.bottom` 是整框底边、只在末行有意义，正文中下部回车后光标行落到键盘下方，越靠下越明显；③ 小程序原生 textarea **无法直接取光标像素坐标**（`bindfocus.detail` 只有 `{value,height}`、`bindinput.detail.cursor` 只是字符下标且中段不可信、无 `selectionchange`、`boundingClientRect` 量不到光标行）；iOS 好是因为 `revealBoxReveal` 用真实手指触点 `tapYRef` 居中，系统键盘回车无触点。**修复**：① `use-keyboard-avoid.ts` 新增 `holdScroll()`/`cancelScrollHold()`：快照 `scrollTopRef` 为目标，700ms 窗口内每 80ms 经 `Taro.createSelectorQuery().select('#kb-scroll').scrollOffset()` 校验原生 offset，偏离 >2px 即双帧写回（`target<=0?1:target-1` → 40ms 后 `target`，最多 6 次），`KeyboardScrollView` 加 `id={KB_SCROLL_ID}` 并在 `onTouchStart/onTouchMove` 调 `cancelScrollHold` 让位；`openSymbols`/`backToKeyboard` 各调一次；② `scroll-reveal.ts` 新增纯函数 `estimateCaretLine({text,caret,width,lineHeight})`（字号 = 行高/1.5，每行容量 = 宽度/字号 em，全角 1em/半角 0.5em/tab 2em，CRLF 合一，无效宽高返回 null）；③ `use-symbol-dock.ts` 新增 `nativeLineRef` 与桥接 `onDockLineChange`（`height/lineCount`，12~48px 护栏），`onDockInputImpl` 中 `appendAtEnd = editEnd === curText.length`（末尾仍用真实盒底），非末尾用 `caretY = Math.min(boxBottom, rect.top + (est.line + 1) * lineH)` 交 `computeTypingKeepVisibleDelta` 轻推，缺行高/宽度 48ms 重试一次否则不滚；④ 详情页题干 2 处/答案编辑器/记忆编辑页接线 `onLineChange`；`ui/textarea.tsx` 本轮 0 改动 |
| iOS 面板连删/回车仍卡 + 切「⌨ 系统键盘」到光标原始位置下部、切数学符号到光标原始位置上部 + 安卓文本框下部回车跳到输入框上部其他位置（D-363，思傅 2026-12-30 对 `2026.12.29.11` 两机复测；同时要求联网借鉴经验、回查前期修复教训、尽量彻底解决） | P1（面板核心输入体验：连续编辑仍不可用感、切换丢光标位置、安卓回车跳屏） | 🛠️ **D-363 已实施**：面板改**间隙缓冲格池 + 元素身份缓存**（每键变更格 **192 → 1~2**）、切换态按**实测光标格矩形**做一次归位校正（`computeSwitchCaretDelta`，带内不动）、`onScroll` 改**触摸归因** + 打字**两拍复检**；新增门禁 **M269 15/15**、同步 M263/M264/M265/M266/M267/M268，**21 模块 181/181 PASS**、负样本 **9/9** 全抓出、tsc/ESLint/ui:check/method:check/preset:check 全过；代码 commit **`3910673`（未 push）**，本地 `dist` 1,489,408 B（角标 `12-30 10:59 · 2f1b247`），**开发版 `2026.12.30.1` 已上传**（TOTAL **1,610,466 B**），待按附录 **C3m** 复测 | **为什么 D-362 没收住**：① 定长单元格只保证「数组长度/顺序不变」，视图层仍每次按键 `map` 出全部槽位元素 ⇒ 128~192 格全部重建，逻辑层照样逐格 diff（官方《合理使用 setData》亦把「组件 Shadow 树总节点量」列为比数据量更大的影响因素，并建议满足绑定映射表更新条件）；② 为避免跳位而采取「切换零滚动指令」，等于放弃光标可见性；③ 安卓换行时容器自己滚的 `onScroll`（无触点）被误记为用户滚动，`USER_SCROLL` 判定把该做的轻推全吞掉。**修法**：`panel-text-layout.ts` 新增 `createPanelCellBuffer/planCells/panelGapSize/CELL_CAPACITY_STEP=64/CARET_MOVE_LIMIT=8/PANEL_PAD_CELL=''`（⛔ 零宽空格是软断行机会，会把单词劈开），快速路径就地改写 + `relabel` 自检失败即整体重排兜底；`dock-panel-editor.tsx` 用 `slotsRef` 只重建 `view.changed` 槽位并把 `caretSelectorRef` 交回 dock；`use-symbol-dock.ts` 新增 `schedulePanelCaretCorrect`（180ms）/`capturePanelCaretOffset`+`scheduleKeyboardCaretCorrect`（640ms，键盘高未稳补试 320ms；occupied = 键盘高 + 46）与 `probe(followUp)` 两拍（`TYPING_SETTLE_PROBE_MS=320`、漂移 ≥2px 才重量）；`use-keyboard-avoid.ts` 新增 `markUserTouch/getUserTouchAt/getScrollTop` 与 `USER_SCROLL_EPISODE_MS=400`/`USER_TOUCH_ATTR_WINDOW_MS=900`；`ui/textarea.tsx` 0 改动。**官方口径佐证**：`textarea` 文档明确 `blur` 晚于页面 `tap`（D-359/D-360 的固定栏卸载根因）、`bind:input` 返回值不回写（面板态自绘的必要性）、`adjust-position` 默认自动上推页面（我们已在 `revealBox` 模式接管滚动所有权） |
| 面板态连续按键卡顿/停手后一次性刷出 + 切「⌨ 系统键盘」回原位下部、切数学符号回原位上部 + 安卓下部仍偏（D-362，思傅 2026-12-30 对 `2026.12.29.9` 真机复测；同时要求回查历史成功路径、保留面板自绘技术） | P1（面板核心输入体验：连续编辑不可用感、切换丢位置） | 🛠️ D-362 已实施：改写 M264/M268（M268 由 d361 改名 d362 并整体重写）、同步 M263/M265/M267，19 模块 **155/155 PASS**、D-362 负样本 **10/10** 全抓出，开发版 `2026.12.29.10` 首次 push 后 CI 静态锁 M18 红线 88/89（<Text onClick> 丢事件隐患），已由 **`7c77bb4`** 修复为外层 `<View>` 捕获 + `e.target.id` 定位槽位（排版/定长数组/字节数不变），补传 **`2026.12.29.11`**（角标 `12-30 09:18 · 7c77bb4`）；**待按附录 C3l 在 iOS/安卓复测**（`5837d24` + `7c77bb4` 已 push） | **历史回查结论**：D-212～D-218 已定「光标归原生、不做估算」（⛔ 请回估算＝重走已证伪路）；D-223 定面板态零聚焦；D-289 已定位受控 ScrollView 跳顶根因＝`scrollTop` state 陈旧、子节点变化时 Taro 重放下发旧值；D-357 自绘文本视图（无叠层）方向保留。**根因与修复**：① 卡顿/一次性刷出——D-357 自绘视图按「行→字符+光标节点」渲染，一次删除/回车/←→ 使节点数组变长变短或换序 ⇒ 整篇文本全部节点重发；**模拟器实测**旧实现单次 setData **≈15.8 KB**、连删 12 次 **31.9 KB**（插入 397 B）；改为 `buildPanelCells` **定长单元格**（文本+光标摊平成同类型 `<Text key=s{i}>` 槽位、光标自成一格 `caret:true` 品牌色加粗 `|`、容量按 64 阶只增不减 `capacityRef`、`pre-wrap` 同一行内流自然折行、空位 `\u200B` 占位；⛔ 光标格不许换 `<View>`——实测换类型重发整段 36 KB；`▏` 实测渲染为全角豆腐块改 ASCII `|`）⇒ 单次按键 **360~580 B**（约 1/30）；② 切换不回原位——D-361 `holdScroll`（`scrollOffset()` 80ms 轮询+双帧写回+700ms 窗口）整体删除，`useKeyboardAvoid.onScroll` 80ms 防抖回写真实位置到 `scrollTop` state（程序滚动 300ms 窗口内顺延 `remain+20`、差 <0.5px 不 setState、`onScroll` 内仍零 setState）；`KeyboardScrollView` 去掉固定 `id`/触摸取消；③ 安卓下部仍偏——撤回 `estimateCaretLine`（与 D-215～D-218 同类估算：宽度含内边距高估行容量、半角宽近似、`height/lineCount` 被 minHeight 污染），`onDockInputImpl` 回到 D-360 末尾锚点口径（`editEnd !== curText.length` 即 return、`rect.bottom`、180ms 节流、44px 余量）；删除 `onDockLineChange`/`nativeLineRef` 与三处 `onLineChange` 接线；`ui/textarea.tsx` 0 改动 |
| 「我常用」公式模板重复出现（分数/平均数多条，D-351 同批反馈） | P2（界面/模板选择干扰） | 🛠️ D-351 已修（label 归一去重），待真机确认 | D-240 把光标标记从 `\|` 改成 `U+0001` 后，本机缓存 `gk_sym_use_v1` 同 `label` 不同 `insert` 的旧记录与新记录并存，原按 `insert` 去重失效且 React key 重复 | `normalizeSymbolUsage`/`bumpSymbolUsage`/`rankSymbolUsage` 全部改按 `label` 归一合并（count 取 max、insert 取最新），读取即自愈；M261 A3/A4 覆盖。真机打开「我常用」确认分数/平均数各只一条且插入无旧 `|` 残留 |
| `OCR-GT-D1-DRIFT` | P2（观察） | ✅ **已归因定案（D-352，评测环境漂移，非产品回归）** | 本机 RapidOCR venv（`D:/AI/gk-ocr-env/.venv-py`）对 fast 基线：5/6 非已知项达标、平均 CER 9.8%（2026-10-28 基线 7.2%）。`arith-clean` 漏 `÷`（CER 0→0.0541）；`vertical-sum` 已知缺陷 CER 0.45→0.55、数字召回 1.0→0.83 | **对照实验**：纯 RapidOCR 无预处理直读 GT 原图即复现 `arith-clean` 漏 `÷`（`96  ８ = 12`）与 `vertical-sum` 丢 `+`/`-----` 行，而退化图 `arith-soft`/`arith-skew` 反正确 → 与业务代码/预处理无关；本机 venv 实装 rapidocr **1.2.3**（低于 `requirements.txt` ≥1.4）、PP-OCRv3 模型，与 10-28 基线引擎环境不同。**未改 `baseline.json`、未改 OCR 代码**；若要 `ocr:gt` 恢复作准出门禁，须匹配 10-28 引擎环境重跑或经思傅拍板重建基线 |
| 新增 P0 / P1 | — | ✅ 当前为 0 | Day 1 自动化未发现 P0/P1 | 保持 G3 准入条件 |

---

## 9. Git / CI / 候选包版本台账

| 日期 / 节点 | Commit | 推送状态 | CI（gate / static-lock / api-core） | 本地 `dist` 与候选包说明 |
|---|---|---|---|---|
| Day 1 收尾（D-348） | `be18b8a` | 当时本地领先 origin 3 个 commit 未 push | 未跑远端 CI | 本地发布态 `dist` 仍为旧 `1a8afae` 构建；E2 17/17 跑在旧 dist 上 |
| Day 1 收口首轮（D-349） | `6fb91d2` | ✅ 已 push（连同此前 Day 1 的 `c11d0fb`/`519c28a`/`be18b8a` 共 4 个 commit 一起同步 `origin/main`） | ✅ Run `52203731719` `success`：静态锁 27s、静态门禁+前端纯函数 1m9s、接口契约 api-core 1m9s（含 D-6 子集 4s） | `project.config.json` 保留 `urlCheck=true` 未提交改动；未传体验版 |
| Day 1 收口文档回填（v1.2） | `03f8cc0` 等（`origin/main` 停在 `03f8cc0`） | ✅ 已在远端 | ✅ 远端 CI 三绿（Run `52203731719`/`52204155129`） | — |
| D-350 插符号去 `hideKeyboard` | `657d1ef` | ✅ 已 push（思傅 12-29 放行） | 远端 CI 三绿 Run `52335286111`（随 5 连提交）；本地 14 静态模块全绿、M260 12/12 | 开发版 `2026.12.28.1`（1,576,909 B，角标 `657d1ef`）已上传；思傅真机实测部分改善未根治 |
| D-350 报告回填 v1.3 | `5fb8483` | ✅ 已 push（同上） | 文档提交 | 同 `2026.12.28.1` |
| D-351 交替停靠架构 + 「我常用」去重 + caret 未登记定时器修复 | `f8ed575` | ✅ 已 push（同上） | 远端 CI 三绿 Run `52335286111`；本地 `tsc`/eslint/`ui:check`/`method:check` + 11 模块 **97/97 PASS**，M261 6 组负样本全抓出 | 开发版 **`2026.12.28.2`**（1,585,759 B，角标 **`12-28 21:30 · f8ed575`**）已上传，待思傅真机验收；本地 `dist` 即该包构建 |
| D-352 Day 2 AI 侧实施（QA24-BUG-01 根治 + OCR-GT 归因） | `c8ffee0` | ✅ 已 push（同上） | 远端 CI 三绿 Run `52335286111`；本地 `tsc`/`ui:check`/`method:check` + M243 5/5 + **E1 全量 152/152 PASS**（M253 4/4 复绿）、负样本精确变红 | 仅改后端 `search-keyword.ts` 与 M243（纯函数），无前端/包角标变更；`pnpm build:server` 已编译，G2 包待 D-1 放行后统一出 |
| **思傅放行 push + CI 三绿（v1.6）** | `03f8cc0..c8ffee0`（5 连提交） | ✅ **已 push `origin/main`** | ✅ **Run `52335286111` `success`**：静态门禁+前端纯函数 1m17s、静态锁（M18+M163–M173）27s、接口契约（M01–M08+M15，自起隔离栈含 D-6 子集）1m7s | 生产 `dist` 未动；`project.config.json` 保留 `urlCheck=true` 未提交改动；执行表 `~$` 锁文件未碰 |
| v1.6 文档回填 + push（思傅放行后续） | `874b153`（当前 `origin/main` HEAD） | ✅ 已 push `origin/main`（与本地对齐，ahead=0） | ✅ **Run `52336047229` `success`**（文档回填 CI 三绿） | 仅报告 v1.6 与台账回填；生产 `dist` 未动 |
| D-353 符号停靠真机反馈收口 + M262 + M172/260/261 同步 | `81a7ab7` | ⬜ **未 push**（本轮未获 push 授权，本地领先 `origin/main`） | 未跑远端 CI；本地 13 模块 **120/120 PASS**、M262 8/8、负样本 6/6；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过 | 开发版 `2026.12.29.1`（1,595,516 B，角标 `12-29 09:10 · 81a7ab7`）已上传；思傅安卓实测发现滑动拉锯/首点光标跳末尾，由 D-354 继续收口；v1.7 文档 commit `58fa798` 同未 push |

| D-354 滑动拉锯与首点光标修复 + 回车四键均布 | `60c5e38`（代码；另有 v1.8 文档 commit 在随后） | ⬜ **未 push**（连同 `81a7ab7`、`58fa798` 本地领先 `origin/main`） | 未跑远端 CI；本地 13 模块 **121/121 PASS**、M262 **9/9**、D-354 负样本 **5/5**；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过 | 开发版 **`2026.12.29.2`**（**1,598,510 B**，角标 **`12-29 10:26 · 60c5e38`**）已上传，本地 `dist` 即该包构建；未改后端/生产 `dist`。v1.8 文档 commit 为 `2e89c1b`；思傅实测后转入 D-355 |
| D-355 Taro 属性移除空串守卫 + 面板内光标覆盖与文本同步 + 平板被动焦点防跳 | `fb39a7d`（代码；v1.9 文档 commit 另附） | ⬜ **未 push**（连同前序 `81a7ab7`/`58fa798`/`60c5e38`/`2e89c1b` 等，含 v1.9 文档 commit 本地共 **6 个 commit** 领先 `origin/main` `874b153`） | 未跑远端 CI；本地 14 模块 **127/127 PASS**、M263 **6/6**、D-355 负样本 **7/7**；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过 | 开发版 **`2026.12.29.3`**（**1,602,295 B**，角标 **`12-29 11:37 · fb39a7d`**）已上传，本地 `dist` 即该包构建；未改后端/生产 `dist` |
| D-356 键盘栏只留 Ω/完成 + 面板统一编辑 + cursor 移除回落 -1 + 内嵌光标层 | `a13f59b`（代码；v1.10 文档 commit 另附） | ⬜ **未 push**（连同前序，含 v1.10 文档 commit 本地共 **8 个 commit** 领先 `origin/main` `874b153`） | 未跑远端 CI；本地 14 模块全绿（127 条）、M263 **6/6**、D-356 负样本 **4/4**；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过 | 开发版 **`2026.12.29.4`**（**1,596,040 B**，角标 **`12-29 12:39 · a13f59b`**）已上传，本地 `dist` 即该包构建；未改后端/生产 `dist` |
| D-357 面板态自绘文本视图（单一层无叠层、光标进排版流、逐字可点定位） | `616a696`（代码；v1.11 文档 commit 另附） | ⬜ **未 push**（连同前序，含 v1.11 文档 commit 本地共 **10 个 commit** 领先 `origin/main` `874b153`） | 未跑远端 CI；本地 15 模块全绿（133 条）、M264 **6/6**、D-357 负样本 **7/7**；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过 | 开发版 **`2026.12.29.5`**（**1,599,221 B**，角标 **`12-29 13:36 · 616a696`**）已上传，本地 `dist` 即该包构建；未改后端/生产 `dist` |
| D-358 面板态连续编辑显示同步（快照订阅即时刷新 + 页面 state 停顿合并/关面板补写 + token 稳定 key） | `434c835`（代码；v1.12 文档 commit 另附） | ⬜ **未 push**（连同前序，含 v1.12 文档 commit 本地共 **12 个 commit** 领先 `origin/main` `874b153`） | 未跑远端 CI；本地 16 模块全绿（140 条）、M265 **7/7**、D-358 负样本 **7/7**；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过 | 开发版 **`2026.12.29.6`**（**1,601,506 B**，角标 **`12-29 14:04 · 434c835`**）已上传，本地 `dist` 即该包构建；未改后端/生产 `dist` |
| D-359 iOS 固定栏失焦保留 tap 窗口 + 切回键盘两阶段回焦 + 系统键盘回车不跳屏（防遮挡只在末尾按真实盒底轻推、余量 72→44） | `d8baf25`（代码；v1.13 文档 commit 另附） | ⬜ **未 push**（连同前序，含 v1.13 文档 commit 本地共 **14 个 commit** 领先 `origin/main` `874b153`） | 未跑远端 CI；本地 17 模块全绿（145 条）、M266 **5/5**、D-359 负样本 **5/5**；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过 | 开发版 **`2026.12.29.7`**（**1,602,300 B**，角标 **`12-29 21:26 · d8baf25`**）已上传，本地 `dist` 即该包构建；未改后端/生产 `dist` |

| D-360 iOS 固定栏失焦粘住 300ms + touchstart 触发 + 底距粘最后键盘高；安卓系统键盘回车改文本差值判末尾 + `ui/Textarea` `handleLineChange` 不再 `setLockMin` | `9bc471a`（代码；v1.14 文档 commit 另附） | ⬜ **未 push**（连同前序，含 v1.14 文档 commit 本地共 **16 个 commit** 领先 `origin/main` `874b153`） | 未跑远端 CI；本地 18 模块全绿（149 条）、M267 **4/4**、D-360 负样本 **6/6**；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过 | 开发版 **`2026.12.29.8`**（**1,602,822 B**，角标 **`12-29 22:51 · 9bc471a`**）已上传，本地 `dist` 即该包构建；未改后端/生产 `dist`；D-359 `2026.12.29.7` 两机复测未过 |

| D-361 iOS 面板切换滚动位锁定并闭环恢复（holdScroll）+ 安卓非末尾插入按实测行高与宽度折行估算光标行 | `c77c186`（代码；v1.16 文档 commit 另附） | ⬜ **未 push**（连同前序，含 v1.16 文档 commit 本地共 **19 个 commit** 领先 `origin/main` `874b153`） | 未跑远端 CI；本地 19 模块全绿（156 条）、M268 **7/7**、M267 同步、D-361 负样本 **7/7**；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过 | 开发版 **`2026.12.29.9`**（**1,606,217 B**，角标 **`12-30 00:04 · c77c186`**）已上传，本地 `dist` 即该包构建；未改后端/生产 `dist`；D-360 `2026.12.29.8` 复测：iOS 面板链路通过（略卡），新问题 iOS 开面板跳顶与安卓回车越往下越不正常由 D-361 收口 |

| D-362 撤回光标行估算与 holdScroll + `onScroll` 防抖回写 scrollTop + 面板自绘视图定长单元格 | `5837d24`（代码；v1.17 文档 commit 另附） | ⬜ **未 push**（连同前序，含 v1.17 文档 commit 本地共 **21 个 commit** 领先 `origin/main` `874b153`） | 未跑远端 CI；本地 19 模块全绿（155 条）、M268 **7/7**、M264 **5/5**、M265 **7/7**、M267 **4/4**、D-362 负样本 **10/10**；`tsc`/eslint/`ui:check`/`method:check`/`preset:check` 全过 | 开发版 **`2026.12.29.10`**（**1,624,473 B**，角标 **`12-30 08:58 · 5837d24`**）已上传，本地 `dist` 即该包构建；未改后端/生产 `dist`；D-361 `2026.12.29.9` 复测未过（iOS 卡顿一次性刷出、切换不回原位、安卓下部仍偏）由 D-362 收口 |

| D-363 面板间隙缓冲格池 + 元素身份缓存 / 切换态实测光标归位 / 触摸归因与打字第二拍 | `3910673`（代码；v1.19 文档 commit 另附） | ⬜ **未 push**（`origin/main` = `90752b3`，12-30 09:24 已推进；D-363 代码 + 文档 commit 共 **6 个**；等思傅真机验收后放行） | 新增 **M269 15/15**、同步 M263/M264/M265/M266/M267/M268，**21 模块 181/181**；负样本 `.tmp/d363-negative.mjs` **9/9** 全抓出并逐字节还原；`tsc --noEmit` 0 错误、ESLint 干净、`ui:check` 0 违规（113 文件）、`method:check` 三硬门过、`preset:check` 双端一致；`release-check --dev` **14/2/0**（角标 = HEAD ✅）；未跑远端 CI（未 push） | 本地 `dist` **1,489,408 B**、角标 **`12-30 10:59 · 2f1b247`**（前端源码 = `3910673`）；**开发版 `2026.12.30.1` 已上传**（TOTAL **1,610,466 B**；开发者工具自动化端口 9421 未开，本轮无模拟器 `setData` 字节实测，量化口径为「每键变更格数」）；后端与生产 `dist` 未改、`project.config.json` 未碰 |
| D-362 CI 静态锁 M18 红线收口（面板点击改外层 View 捕获 + `e.target.id` 定位槽位，<Text> 不绑 onClick） | `7c77bb4`（代码；v1.18 文档 commit 另附） | ✅ **已 push**（思傅授权，连同前序共 22 个 commit 同步 `origin/main`，`origin/main` 升至 `7c77bb4`） | 首次 push `f6758e9` 触发 Run `52652145548` 静态锁 88/89（FAIL M18）；修复后本地 CI 静态锁套件 **89/89**、19 模块 **155/155**、负样本精确双红（M18 + M264 B1）、`tsc`/eslint 全过；✅ 补推后远端 CI **三绿 Run `52653868126`** | 补传开发版 **`2026.12.29.11`**（**1,603,196 B**，角标 **`12-30 09:18 · 7c77bb4`**），本地 `dist` 即该包构建；未改后端/生产 `dist`；面板点字落点事件绑定由 M18 合规写法保证，待按附录 C3l 复测 |

> **出 G2 候选包铁律（Day 2 执行）**：
> 1. 出包前任何新 commit 都会改变角标哈希，必须 `git commit` 后再构建；
> 2. 正式候选构建三步：`GK_PRIVACY_CHECK=1 pnpm build:weapp` → `node scripts/release-check.mjs --prepare` → `pnpm release:check`（不加 `--dev`），确认 `urlCheck=true`、隐私检查开启、角标 = HEAD；
> 3. 只把第一个有效 G2 包上传体验版（D-1 选 A），E3 正式测试只认角标与 G2 HEAD 一致的包。

---

## 10. Day 2～Day 6 持续记录区（每日总结形成后更新）

### Day 2（状态：AI 侧实施进行中，待思傅侧配合）
- **原定目标（GK-QA-24）**：G2 准备（修 QA24-BUG-01 等 P2、本地门禁与 E1 回归、CI 三绿、首个有效 G2 包传体验版）+ E3 第 1 轮真机交叉测试启动 + 免费云测 Monkey 首轮（D-8）。
- **计划衔接**：把本报告 Day 1 附录 A 中思傅回执的测试号/素材/速通结果并入；对真机暴露的新缺陷分级入账。
- **AI 侧已完成（2026-12-29，D-352）**：
  1. **QA24-BUG-01 根治**：`server/src/shared/search-keyword.ts` 加 `MAX_KEYWORD_LENGTH=200`（按码点截断、不劈代理对、截断后再判全通配符）与 `MAX_OR_FILTER_CHARS=6000`（按真实字段前缀开销收紧变体数，防密集形近字 × 10 字段撑爆 `.or()`）。M243 A1/A3 补 7 条纯函数断言，负样本（去掉截断）使 M243 A1 精确变红。
  2. **E1 全量回归**：`pnpm build:server` 后 E1 隔离栈全量 **152/152 PASS**（M253 **4/4** 复绿，耗时约 17s）；`--audit` 全量 18 模块仅 `blob_objects +6`（基线 M05 上传临时对象，非业务表），Day 1 口径 M251–M259 单跑仍「非零表=0」。
  3. **`OCR-GT-D1-DRIFT` 归因定案**：纯 RapidOCR 无预处理直读 GT 原图即复现 `arith-clean` 漏 `÷` 与 `vertical-sum` 丢 `+`/`-----` 行，退化图反正确；本机 venv rapidocr **1.2.3**（低于 `requirements.txt` ≥1.4）/ PP-OCRv3 模型与 10-28 基线环境不同，判为评测环境漂移、非产品回归；未改 `baseline.json`、未改 OCR 代码。
  4. **门禁全绿**：`tsc --noEmit --skipLibCheck`、`ui:check`、`method:check`、M243 5/5。
  5. **放行 push + CI 三绿（2026-12-29，思傅授权）**：D-350/351/352 共 5 个 commit（`657d1ef`→`c8ffee0`）已 `git push origin main`；远端 CI Run `52335286111` 三作业全 `success`（静态门禁+前端纯函数 1m17s、静态锁 27s、接口契约自起隔离栈含 D-6 子集 1m7s）；v1.6 报告回填 commit `874b153` 亦 push 且 CI Run `52336047229` 三绿，`origin/main` 与本地对齐。
  6. **D-353 输入专项真机反馈收口（2026-12-29，未 push）**：思傅真机复测 `2026.12.28.2` 反馈跳顶、键盘态 ← → 键盘消失、面板开着点本框调光标偶发退出输入，并提出安卓取消 ← →、加删除键、光标居中显示三项改造。按三项 AskUserQuestion 拍板完成：① KSV `localTop` 同步真实滚动 + `revealTimerRef`/`cancelReveal` 根治跳顶重放；② 键盘态操作入队用真实 blur cursor 结算、20ms 跨 render 单次回焦与 `bridgeKbH` 桥接（去 `blurEdge`）；③ 面板开着点本框保持面板只更新锚点；④ 删除键（码点安全）与安卓去 ← →；⑤ `revealBoxReveal` 定位居中 + 打字防遮挡（点击 clientY 仅作屏幕坐标，不反算索引）。`ui/textarea.tsx` 一行未改。本地 13 模块 **120/120 PASS**、6 组内存负样本全抓出；代码 commit `81a7ab7`（未 push），开发版 **`2026.12.29.1`**（1,595,516 B，角标 `12-29 09:10 · 81a7ab7`）已上传。
  7. **D-354 安卓真机反馈再收口（2026-12-29，未 push）**：思傅测 `2026.12.29.1` 反馈详情页滑动被回拽、首次点文本框光标落末尾且视图闪到框首（第二次正常），并要求加「回车」与四键均布。根因分别为 KSV `onScroll` 写回 `scroll-top` 形成拉锯、`adoptFocus` 调 `setFocused(true)` 触发原生程序聚焦落末尾、无触点中点盲滚与窗口压缩二次减键盘高。已完成修复并落地回车键（键盘队列 `'newline'` + 面板纯插入）与安卓 `Ω/删除/回车/完成` 四键 `flex-1` 均布。M262 扩至 9/9、13 模块 **121/121**、D-354 负样本 **5/5**；commit `60c5e38`（未 push），开发版 **`2026.12.29.2`**（1,598,510 B，角标 `12-29 10:26 · 60c5e38`）已上传。思傅实测确认手机文本框位置正常，但提出面板态框内光标不可见、平板跳首/尾与面板偶发消失、iOS 光标落开头且按钮收键盘。
  8. **D-355 三端真机反馈收口（2026-12-29，未 push，真机未通过）**：源码实证 Taro `removeAttribute` 固定发 `value:''`，叠加 `ui/Textarea` 省略 key 与 `useCaret` 400ms 释放 `cursor` 导致原生周期收到 `cursor:''`（iOS 落光标到 0）与 `focus:''`（布尔边沿紊乱回不了焦）。完成：① 新建 `taro-attr-guard.ts` 用官方 `onRemoveAttribute`/`modifyRmAttrPayload` 拦截 `cursor` 移除并把 `focus` 移除改布尔 `false`；② 面板操作走 `caret.request(pos, text)` 强制 `trustPage` 同步文本（不弹键盘）+ 新建触摸穿透 `DockCaretOverlay` 在输入框排版流内显示 `▏`；③ `onDockFocus` 对「其它面板开着且 600ms 内本框无触点」判定为被动聚焦，返回 `false` 只收键盘不关面板，三处 `onFocus` 提前 return 不滚屏；④ 键盘态改两阶段队列 + deliver 内 `write` 与 `refocusOnce` 同批一次提交 + `holdBlurGrace` 防迟到 blur。M263 6/6、14 模块 **127/127 PASS**、D-355 负样本 **7/7**；commit `fb39a7d`（未 push），开发版 **`2026.12.29.3`**（1,602,295 B，角标 `12-29 11:37 · fb39a7d`）已上传。
  9. **D-356 三端真机再收口（2026-12-29，未 push）**：`2026.12.29.3` 真机 iOS 全故障依旧、安卓手机/平板出现键盘收放与框架上跳、fixed 覆盖层悬空遮挡。思傅拍板 A 后：键盘态只留 Ω/完成，编辑全部并入面板（面板态零聚焦零键盘动作）；删除键盘态编辑 API/队列；`cursor` 移除在 `modifyRmAttrPayload` 回落 `-1`（删除 `onRemoveAttribute` 拦截），`focus` 仍转布尔 false；`DockCaretOverlay` 改输入框内 `absolute` 内嵌层随滚动、三处页面挂载；保留被动 focus 保护。M263 重写 6/6、14 模块全绿、负样本 4/4；commit `a13f59b`（未 push），开发版 **`2026.12.29.4`**（1,596,040 B，角标 `12-29 12:39 · a13f59b`）已上传。思傅仅测安卓手机反馈：面板态镜像层与真实输入层错位、点击误差大、光标不显示、边缘漏字，并质疑覆盖层多机型适配。
  10. **D-357 面板态自绘文本视图（2026-12-29，未 push）**：放弃镜像叠层，面板打开时原生 Textarea 由 `open` 条件让位给 `DockPanelEditor`（单一层、无叠层）；新增 `panel-text-layout.ts`（行/码点 token、`panelCaretSlot`、`panelTapBoundary`）；光标为排版流内品牌色 `4rpx×40rpx` 真实色条；逐字 `<Text id>` token 点击查矩形按左右半区落字符前/后（点行尾空白落行末）；`useSymbolDock` 新增 `selectPanelPos`，面板编辑只改文本 state + `track`、不再 `request` 原生 cursor/focus；删除旧 `DockCaretOverlay` 与 `relative` 包裹；保留键盘栏仅 Ω/完成、被动 focus 防护与 `taro-attr-guard`。M264 6/6、15 模块 133/133 PASS、负样本 7/7；commit `616a696`（未 push），开发版 **`2026.12.29.5`**（1,599,221 B，角标 `12-29 13:36 · 616a696`）已上传。
  11. **D-358 面板态连续编辑显示同步（2026-12-29，未 push）**：思傅仅测安卓手机确认 `2026.12.29.5` 基本效果可以，仅反馈连续点删除时界面显示比实际慢、容易多删（回车/输入其他字符也有倾向但不影响使用）。根因是面板每次删除都同步 setState 整页，整页重渲染与 setData 排队落后于草稿 ref 的连续删除。修复：`useSymbolDock` 新增面板快照 store（`subscribePanel/getPanelSnapshot`）与 `stage` 草稿快入口，面板编辑只写 ref + `publishPanel`，`DockPanelEditor`/`SymbolDockLayer` 用 `useSyncExternalStore` 订阅只重渲染面板小块；页面 state 停止编辑 600ms 后合并补、关面板/切回系统键盘/互斥关闭立即 `flushPanelSync`；逐字 token 改位置稳定 key、符号网格元素 `useMemo` 锁定。M265 7/7、16 模块 140/140 PASS、负样本 7/7；commit `434c835`（未 push），开发版 **`2026.12.29.6`**（1,601,506 B，角标 `12-29 14:04 · 434c835`）已上传。
  12. **D-359 iOS 点 Ω 面板不出现 + 安卓系统键盘回车跳屏（2026-12-29，未 push）**：思傅对 `2026.12.29.6` 的安卓手机反馈确认数学符号面板「功能差不多了」，新提两点：系统键盘按回车后文本框跳、光标不在可视区（平板未测、iOS 无此现象）；iOS 点键盘栏「Ω 数学符号」面板不出现（导致面板功能测不了）。修复：① iOS 点固定栏先 blur 后 tap，键盘态普通失焦改为 `ACCESSORY_BLUR_HOLD_MS=300` 延迟隐藏固定栏（期间 tap 可派发、`openSymbols` 立即清定时器），不再同步 `setFocused(false)` 卸载按钮；② `backToKeyboard` 先关面板让原生 `<Textarea>` 重新挂载，`DOCK_FOCUS_AFTER_MOUNT_MS=120` 后再 `focusAt`（focus false→true 边沿），重开/收起/手动聚焦/其它 dock 聚焦经 `keyboardRestoreCancels` 取消；③ 打字防遮挡去掉 `cursor/len` 比例估算，只在光标位于文本末尾时按 `createSelectorQuery` 量到的真实 `rect.bottom` 轻推，`TYPING_KEEP_GAP` 72→44，中段编辑不自动滚。新增 M266 5/5、M261/M262 B2 同步两阶段断言，17 模块 **145/145 PASS**、D-359 负样本 **5/5**；commit `d8baf25`（未 push），开发版 **`2026.12.29.7`**（1,602,300 B，角标 `12-29 21:26 · d8baf25`）已上传。
  13. **D-360 两机复测未过再收口（2026-12-29，未 push）**：思傅对 `2026.12.29.7` 的复测反馈「iOS下故障依旧；安卓手机上故障也依旧；两个机子的角标均正常」。复核 D-359 两条根因均未命中：① iOS 固定栏可见条件仍带 `kb.keyboardHeight > 0`，点按钮原生先失焦→键盘高归 0→固定栏在 tap 前已被卸载（且底距同步归 0），延迟 `focused` 无用，且 iOS 首次 tap 常被吞；改为 `accessoryHold` 失焦粘住 300ms + `accessoryBottom` 粘 `lastKbHRef` + 两键加 `onTouchStart` 并在 `openSymbols` 幂等；② 安卓末尾判定仍信 `detail.cursor`（中间编辑不可信/缺失），中段回车被当末尾→按长框底边算大位移；改为纯文本差值（`editEnd !== curText.length` 即中段不滚），`cursor` 仅形参兼容；③ 发现并修 `ui/Textarea` `handleLineChange` 每次回车/折行 `setLockMin` 导致聚焦中原生 textarea 重排（与「打字链路零 setState」矛盾），改为只记 `seenHRef`（地板仍聚焦锁一次/只升不降/失焦清空）。新增 M267 4/4、同步 M266/M158/M162，18 模块 **149/149 PASS**、负样本 **6/6**；commit `9bc471a`（未 push），开发版 **`2026.12.29.8`**（1,602,822 B，角标 `12-29 22:51 · 9bc471a`）已上传。
  14. **D-361 iOS 开面板跳顶 + 安卓非末尾回车光标行估算（2026-12-29/30，未 push）**：思傅对 `2026.12.29.8` 复测确认 iOS 点 Ω 面板出现、面板内输入/回车/删除/切回键盘正常（略卡），新问题① iOS 点 Ω 面板出现时界面跳到页面最顶端；② 安卓系统键盘回车上部正常、越往下越不正常（疑估算不适配机型/字号，问能否参照 iOS 或直接取光标位置）。根因与修法：① iOS 子树替换 + 收键盘把原生 scroll-view offset 打回 0 且 React `scrollTop` 未变不重下发 → `holdScroll`/`cancelScrollHold`（`#kb-scroll` `scrollOffset()` 80ms 轮询校验、偏离 >2px 双帧写回、700ms 窗口、触摸即让位），`KeyboardScrollView` 加 `id` 与触点取消，`openSymbols`/`backToKeyboard` 调用；② 安卓中段回车不滚是 D-360 有意取舍但 `rect.bottom` 只在末行有意义 → 新增 `estimateCaretLine`（实测行高 `height/lineCount` 12~48px 护栏 + 宽度折行，逐码点 em 宽度）算光标行后轻推，末尾增长仍按真实盒底；③ 如实回答：原生 textarea 不能直接取光标像素坐标，iOS 好是因为用真实手指触点居中。新增 M268 7/7、M267 A1 同步，19 模块 **156/156 PASS**、负样本 **7/7**；commit `c77c186`（未 push），开发版 `2026.12.29.9`（1,606,217 B，角标 `12-30 00:04 · c77c186`）已上传。
- **发现缺陷**：输入专项在 D-361 真机反馈中再登记 P1 观察项 1 行（D-361：iOS 点 Ω 面板出现时界面跳顶 + 安卓系统键盘回车越往下越不正常，见 §8 台账，已出修复版待复测；D-360 两机问题在 `2026.12.29.8` 复测中部分通过——iOS 面板链路通过、仅略卡，安卓回车仍缺陷由 D-361 接续；D-358 连续删除回执仍在 `2026.12.29.9` 上顺带补）；既有 `QA24-BUG-01` 保持关闭、`OCR-GT-D1-DRIFT` 已归因。《执行表.xlsx》仍由思傅占用（存在 `~$` 锁文件），未改写。
- **遗留项（待思傅侧）**：① **按附录 C3m 做 D-363 真机验收**（开发版 `2026.12.30.1` 已上传，TOTAL **1,610,466 B**；iOS 先核对角标 `12-30 10:59 · 2f1b247` → 面板内连删/连回车 12~15 次是否逐次即时、连按 ←→ 是否逐格平滑、150 字长文本同判据；两机共用：把光标放到中间某行后切「Ω 数学符号」/切「⌨ 系统键盘」，光标行应仍可见、不再前顶后滑，切换后自己滑动不应被拽回；安卓下部回车不应再跳到输入框上部；顺带补 D-358 连续删除（C3h）与平板/iOS 验收（C3g B/C 段））；D-362（`2026.12.29.11` / C3l）已复测**未通过**，结论转入 D-363；代码 commit `3910673` **未 push**（`origin/main` = `90752b3`；D-363 代码 + 文档 commit 共 6 个），待真机验收通过并放行 push 后再纳入正式 G2 候选包；② 附录 A 的 3 个 A 类测试号加体验成员+试登、30~50 张脱敏素材、第 4 台安卓机来源；③ G2 出包（`GK_PRIVACY_CHECK=1` 构建 + `--prepare` + 正式 `release-check`、首个体验版上传与 mp M1–M5 核对）；④ 之后 E3 第 1 轮真机交叉与云测 Monkey 首跑（D-8）。上述依赖账号/素材/验收回执，本轮未擅自执行。

### Day 3（状态：未开始）
- **原定目标**：E3 第 2 轮交叉与 R 对账、Monkey 补充与崩溃分析、集中修复回归与攒批重传（D-5）、G3 提审准出核对。
- **当日完成 / 实测数字 / 发现缺陷 / 门禁结论 / 遗留项**：（待填写）

### Day 4（状态：未开始）
- **原定目标**：B 标准版原预算末日——G3 收口、已知 P2/P3 清单思傅签字、提审材料与 mp 后台目视核对（M1～M5）或按实际排期顺延。
- **当日完成 / 实测数字 / 发现缺陷 / 门禁结论 / 遗留项**：（待填写）

### Day 5（状态：未开始 / 预留扩展日）
- **启用条件**：B 标准版 4 天预算未收口（有未清 P0/P1 或 Monkey 补测）或进入提审后修复/灰度观察。
- **当日完成 / 实测数字 / 发现缺陷 / 门禁结论 / 遗留项**：（待填写；若当天无测试活动，如实写「无新增测试活动，仅等待平台审核/观察」，不硬造工作量）

### Day 6（状态：未开始 / 预留扩展日）
- **启用条件**：G4 灰度观察、放量核对或最终复盘归档。
- **当日完成 / 实测数字 / 发现缺陷 / 门禁结论 / 遗留项**：（待填写）

---

## 附录 A：需要思傅亲自实施的操作流程（照做即可）

> 下面 A、B、C 三组互不阻塞，但 **C（真机速通）建议在 A（测试号）完成后做**。做完任何一组，都可以直接把结果回执给我，我会立即更新本报告并代为回填执行表（若 Excel 没被占用）。

### A. 准备 A 类测试微信号并加入体验成员（预计 20～40 分钟）

#### A1. 选号标准（建议 3 个，实在凑不齐 2 个也可先跑）
- 建议代号与分工：
  - **TA1**：主真机测试号（J01/J02/J07 造数与导出都在它名下）；
  - **TA2**：第二测试号（越权对照、跨账号 A10、邀请/分享权限观察）；
  - **TA3**：Monkey / 批量造数 / 最后注销测试专用（污染隔离）。
- 要求：**不要用自己的家庭主号或存有真实学生资料的重要微信号**（开发版与体验版都连生产后端，注销/批量测试只准在 A 类号上做）。
- 微信号获取方式：手机微信 →「我」→ 点顶部头像/个人信息 → 看「微信号」字段（英文/字母数字串）。**后台填的是微信号，不是昵称，也不要填手机号代替**（除非微信号本身就是该绑定的微信 ID）。

#### A2. 在 mp 后台把 3 个微信号加为「体验成员」
1. 电脑浏览器打开 `https://mp.weixin.qq.com/`。
2. 用**小程序管理员微信**扫码，在手机上确认登录后，选择小程序「**成长学童**」（AppID `wx48bf5ba9bae0bf39`）进入后台。
3. 左侧菜单点 **「管理」→「成员管理」**（若左侧菜单折叠，先展开「管理」）。
4. 页面往下找到 **「体验成员」** 一栏，点右侧 **「添加」/「添加成员」**。
5. 输入 TA1 的**微信号**，点搜索/校验；若要求管理员身份验证，用管理员微信扫弹出的二维码确认。
6. 确认添加成功，在「体验成员」列表里能看到该微信号。
7. 对 TA2、TA3 重复第 4～6 步。
8. **同时确认（G0 准入门字面项）**：第 4 台测试安卓机的来源是否已落实（哪台设备/借哪台、什么型号），回执里告诉我一句即可。
   - 若成员管理里找不到「体验成员」入口或提示人数上限，截图发我，我帮你判断是页面改版还是权限问题，不让你反复试。

#### A3. 每个测试号试登 1 次（确认能进、不再撞 D-230 登录失败）
> 在 Day 1 新开发构建的「预览」码上试登即可（正式体验版包 Day 2 G2 后才传）。若预览码过期，随时在开发者工具重新点「预览」。

1. 电脑上打开微信开发者工具，打开项目 `D:\AI\Growing-Kids`，等左下角/构建提示编译完成后，点右上角 **「预览」**。
2. 等二维码出来，用 **TA1 对应的手机微信**扫码（注意不要长按识别电脑屏幕，手机直接扫电脑屏幕二维码最稳）。
3. 打开小程序后：
   - 若弹「用户隐私保护指引」弹窗 → 点 **同意/继续使用**（不要点拒绝后反复试）；
   - 若未自动登录，到「我的」点登录 / 微信一键登录；
   - 进入首页后，切到底部「我的」，确认已登录且学科列表能加载，没有「微信登录失败」「缺少参数」报错。
4. 用同样方法给 TA2、TA3 各做一次，记录「TA 代号 ↔ 微信昵称 ↔ 手机型号」对应关系（**不要记录或发我 auth_token、密码、验证码**）。
5. 试登阶段**不要点「注销账号」**（注销测试放到 Day 2/3 最后做，避免又要重新注册微信小号）。

**A 组回执模板（直接复制发我）**：
```
TA1：<已加体验成员/未加原因>，试登<成功/失败+提示>，设备=<型号>
TA2：...
TA3：...
第4台安卓机来源：<型号/来源说明>
```

---

### B. 准备 30～50 张脱敏测试试卷素材（预计 30～60 分钟）

#### B1. 建专用文件夹
- 在电脑建目录，例如：`D:\QA-素材\gk-release\`（路径简单、中文/英文皆可；不要放在会被自动同步清空的位置）。
- 建议建 5 个子文件夹按类别分放（方便导入手机后按相册分组选图）：
  - `01-clean`（清晰印刷整卷页）：**8～10 张**
  - `02-formula`（含分数/根号/上下标/方程公式）：**6～8 张**
  - `03-geometry`（含几何图形、函数图像、表格图）：**6～8 张**
  - `04-handwriting`（有手写答案、红笔批改或涂改）：**5～8 张**
  - `05-poor`（歪斜、阴影、光线暗、折痕或轻微模糊差图）：**5～8 张**
  - 以上合计控制在 **30～50 张**；另外单独在根目录放 2～3 张特殊图：**极窄长截图 1 张**、**4000×3000 左右高像素原图 1 张**、（若有 iPhone 原图）**HEIC 格式原图 1 张**。

#### B2. 脱敏要求（红线：不要把真实学生个人信息传进测试后端）
1. 优先用自己出过的公开试卷、练习册页或网上公开试题拍照。
2. 若用真实学生试卷，先在手机相册「编辑」或电脑画图工具里**裁剪或实心色块遮盖**：学生姓名、学校、班级、考号/准考证号、家长电话、个人二维码/条形码。
3. 遮盖时**不要遮住题号、题干、图形和公式**，否则会影响题目切分与识别对账判断。
4. 不要用带平台水印广告或涉密内部试卷。

#### B3. 传到测试手机相册
- 最省事方式：电脑微信「文件传输助手」按子文件夹分批发送，**勾选「原图」**发送；手机微信逐张/多选保存到系统相册。
- 若手机不支持批量存原图或要测 HEIC 原图，用数据线导入 iPhone/安卓相册，保持原始像素不压缩。
- 手机相册里最好新建 1 个相簿（如 `QA试卷`）集中放这批图，避免测 J02 一次选 9 张时误选到私人照片。

**B 组回执模板**：
```
素材目录：D:\QA-素材\gk-release\
总张数：__ 张（clean __ / formula __ / geometry __ / handwriting __ / poor __，特殊图 __ 张）
脱敏检查：已确认无学生姓名/学校/考号/二维码
已拷入哪几台手机：<手机型号列表>
```

---

### C. 开发版主路径速通：J01、J02、J03、J07 各 1 遍（预计 60～90 分钟）

#### C0. 开始前必看 4 条安全与版本前提
1. **确认包版本角标**：当前最新开发版为 **`2026.12.29.8`**（D-360，角标 **`12-29 22:51 · 9bc471a`**）。你在开发者工具里先点一次「编译」（预览则重新扫码最新开发版），核对页面上的版本角标是否一致（不对则先告诉我重编）。
2. **必须登录 A 类测试号，严禁用思傅家庭主号速通**：开发者工具与预览版的 `PROJECT_DOMAIN=https://deep-root.cn`，连的是**生产后端**。J01/J02/J03 会产生真实入库题目，只能在 **TA1（或 TA2）** 账号下做。
3. **速通范围**：这是「熟悉用例表 + 抓真机专属 bug」的快速过一遍，每题只做「主路径 + 下述指定 1 个轻量交叉」，**不要求**把表格里全部 A01～A12 交叉一次做完（那些留 Day 2/3 矩阵轮）。
4. **发现问题先留证据再点下一步**：截图（手机截图或开发者工具模拟器截图）或录屏保存到 `D:\QA-素材\证据\`，记下大概时间、手机型号、操作到哪一步、预期 vs 实际。不要因为是测试包就反复重试把现场冲掉。

#### C1. J01 拍照录入到收件箱全链（约 15～20 分钟，建议在真机预览上做）
- **账号**：TA1。
- **步骤**：
  1. 从首页/底部录入入口进拍照，**连拍 3 页**试卷（或用素材拍 3 张）。
  2. 进裁剪微调：做 1 次**旋转 90°**，拖动 1 次四角点。
  3. 图像预设至少试 **2 档**（如「自动」和「增强/灰度」，有余力 4 档都点一下看切换）。
  4. 点「确认识别」；在点下后约 3 秒做一次轻量交叉：**WiFi 切到 5G 流量**（或关 WiFi 再开，模拟 A06），观察是否有明确转圈/重试/提示而不是死屏。
  5. 进核对页：改第 1 题题干文字几个字；**删掉第 3 题**；把第 1、2 题顺序对调（若 UI 支持调序）。
  6. 选一个学科（如数学）保存入收件箱。
  7. 回首页看最新题目，点进详情核对图与文字。
- **判 PASS 的标准**：
  - 首页立即可见新增题，数量 = 核对页最终保留题数（本次删掉 1 题后应入 2 题）；
  - 每道题详情里**题干图非空**，且不是相邻题的图顶替（D-278）；
  - 摆正/识别失败时有明确提示，不出现无限卡死或写坏缓存。
- **测后清理**：J01 保留其中 1 道图正常的题给 J03 编辑用，其余测完可在应用内删除。

#### C2. J02 多图 / 文档批量识别与草稿入库（约 20 分钟）
- **账号**：TA1。
- **素材**：素材文件夹里选连续 **9 张**试卷照片（或 1 份 10 页 PDF/Word，二选一即可，建议先用 9 图）。
- **步骤**：
  1. 相册一次选 9 张 → 选「整卷识别」→ 等识别进草稿列表。
  2. 逐题翻看草稿，检查页码是否连续、有没有串页。
  3. 手动做 3 个编辑动作：**手动插入 1 道新题**、**合并 2 道被误拆的题**、**删除 1 道废题**；看草稿总数显示是否跟着实时变化。
  4. 点「批量入库」；在点击后**立刻连点 5 次**（轻量交叉 A01，验证防重复提交）。
  5. 完成后回首页核对总题数增量与每题配图；查看配额/次数提示是否与实际一致。
- **判 PASS 的标准**：草稿显示保留 **N** 题 → 入库后题数实际增加 **N**，没有因连点变成 5 批；不出现「全部识别失败却扣掉全部次数且无任何说明」。
- **测后清理**：J02 入库的测试题记录一下数量，速通结束后在应用内批量删除清掉（避免给 Day 2 E3 留脏题）。

#### C3. J03 长文编辑、键盘 ←→、符号插入与未保存保护（约 15～20 分钟，重点看 D-346）
- **账号**：TA1（打开 J01 留下的那道题详情）。
- **步骤**：
  1. 编辑题干框，粘贴一段约 **800 字**的混合文本（含文字 + `x^2`/`≤`/`°`/`$` 等符号；直接复制一段测试文本发到自己微信再复制进输入框即可）。
  2. 手动点选到大约**第 200 个字**的位置，点工具栏 `←` 按钮 5 次（约 0.2s 一次），再点 `→` 按钮 5 次（约 0.6s 一次间隔各做一组更好）。
  3. 在当前光标处依次点常用符号：`≤`、`°`、`$`、分数模板。
  4. 切到解析框输入几个字，再切回题干框。
  5. 改几处文字后**不点保存直接返回**，看是否弹出未保存/放弃修改提示（若没有确认提示但自动存了草稿，如实记录实际行为，不凭印象判死）。
  6. 最后点保存，退出详情重新进入，核对文本有没有丢字、重复符号或乱码（`U+FFFD` 菱形问号）。
- **判 PASS 的标准（按 D-345 拍板口径）**：
  - **允许键盘每次点按钮收放一次**，单看键盘闪不收起**不判 FAIL**；
  - **落点必须准**：位置 = 操作前手选/上次落点 + 净位移格数；连点 3 次不能出现「第 2 次没动、第 3 次跳 2 格」或从末尾乱起算；插符号落在当前光标处而不是末尾；
  - 保存重进后字符逐字一致、无多余重复符号。
- **安卓特别记录**：若用安卓机且出现键盘闪，记「10 次里闪了几次」到 BUG-03 备注；一旦出现**落点错位**，立刻判 **FAIL 并升级 P1**。

#### C3b. 开发版 `2026.12.28.2` 数学符号「交替停靠」专项验收（约 10～15 分钟，D-351 拍板方案）
> ⚠️ **历史清单（对应已复测完的开发版 `2026.12.28.2`）**：本节中「点文本框立即关面板」与「安卓键盘态/面板内 ← →」的预期已被 D-353 新拍板覆盖。**当前请直接执行下一节 C3c**。
> 建议在 **iPhone（小屏 iOS 优先）与安卓机各过一遍**；在开发者工具右上角「预览」扫码进入，先看版本角标应为 **`12-28 21:30 · f8ed575`**（不对则先告诉我重编）。

1. **布局与位置（键盘态）**：打开任意一道题的详情 → 展开题干文字，点文本框让系统键盘弹出。
   - **预期**：键盘正上方有一条白色固定栏：左边绿底 `Ω 数学符号`、`←`、`→`，右边浅绿底 `完成`；**不再有**原生「完成」栏与固定栏并存（无两条完成栏），文本框上方**不再**挂旧的内嵌符号栏。`← → 完成` 位置固定，不随文本框滚动。
2. **切换到符号面板态**：点 `Ω 数学符号`。
   - **预期**：系统键盘收起，**原键盘的位置和高度**出现停靠面板（上方符号页签/网格，中间一条「光标处 …前文 ▏后文…」预览，底部 `⌨ 系统键盘` `←` `→` `收起`）。文本框不再与符号面板+键盘三者叠挤（较之前双开时可见文字行数明显增多），文本框位置不被拽跳。
3. **iOS 长文本连插 50 次（核心验收项）**：在 800 字左右长文本中部放光标后进面板，连续点符号（如 `≤`、`×`、分数、√ 穿插，随意连点 **30～50 次**），偶尔点面板内 `←`/`→` 挪几格再插。
   - **预期**：整个过程中系统键盘**不再反复隐藏又弹出**；文本框与面板位置**不上下跳**；面板不动、不出屏；中间预览条的 `▏` 两侧文字随每次插入/移动同步变化；最后切回键盘核对实际文本，确认符号插在预览位置（不乱跳开头/结尾、不漏字）。
4. **切回键盘与互斥**：
   - 点面板底部 `⌨ 系统键盘`：面板收起、系统键盘弹起，光标落在刚才预览的位置。
   - 再点一次 `Ω 数学符号` 打开面板后，**直接用手指点文本框里的某句话**：预期符号面板立即关闭、系统键盘升起并聚焦在你手指点的位置（面板绝不盖在键盘上、绝不两个面板同时出现）。
   - 再开面板点「收起」：面板收起且不再弹键盘；点「完成」（键盘态）：收起键盘。
5. **「我常用」去重**：先在面板里多插几次「分数」和「≤」让「我常用」出现，切到「我常用」页签。
   - **预期**：「分数」**只出现一次**（平均数同理），点它插入的是正确的分数模板（光标停在分子位置、没有残留多余竖线 `|`）。
6. **安卓 ← → 与 BUG-03 分态记录**（安卓机执行）：
   - 键盘态点固定栏 `←`/`→` 连点 10 次：光标应逐格真移动（**不再一动不动**；键盘允许有边沿/收放，请记录现象）；
   - 进符号面板后点面板内 `←`/`→` 连点 10 次：键盘完全不弹不收，预览条 `▏` 位置逐格移动，随后插入符号落点准确。
7. **记忆页一致性**：进「记忆」编辑页内容框，确认符号入口与行为同样走这套底部固定栏 + 交替面板。
- **结果回执**：只需告诉我「哪台手机/系统 + 第 3/4/5/6 项各 PASS 还是 FAIL（FAIL 写清第几次或大概现象）」，我据此更新台账关闭项或继续收敛。

#### C3c. 开发版 `2026.12.29.1` 符号停靠 D-353 专项验收（约 10～15 分钟，**iOS 与安卓双端各做一遍**）
> ⚠️ **历史清单（`2026.12.29.1` 安卓已测并暴露新问题）**：当前请直接执行下一节 **C3d**。
> 进入方式：微信「成长学童」开发版（或开发者工具重新点「预览」扫码）→ 随便打开一道有较长题干的题目 → 点「修改」进详情 → 展开题干文字。先核对版本角标 = **`12-29 09:10 · 81a7ab7`**。

1. **键盘态固定栏布局（分平台核对）**：点一下文本框让系统键盘弹出。
   - **安卓预期**：键盘正上方白色固定栏为 `[Ω 数学符号] [⌫ 删除] [完成]`，**没有 `← →`**。
   - **iOS 预期**：固定栏为 `[Ω 数学符号] [←] [→] [⌫ 删除] [完成]`；两端都不再出现原生「完成」栏叠加成两条。
2. **键盘态 ← → 与删除（iOS 测 ← →/删除，安卓只测删除）**：
   - 光标先点到一段英文/数字中间，**直接点固定栏 `←`/`→`**（这是你上次必现键盘消失的顺序）：预期光标逐格移动、落点准确，不再退出输入状态、**页面绝不跳回顶部**。iOS 允许键盘有一次极短收放，请记下「10 次里键盘闪了几次」。
   - 连点 `⌫ 删除` 3 次再点 `→` 2 次再插一个符号：预期按点击顺序生效（删的是光标前字符、位置不跳首尾）。
3. **切换面板不跳顶 + 面板内插入/删除（两端核心项）**：先把页面滚到中间某道题，点文本框聚焦后再点 `Ω 数学符号`。
   - **预期**：键盘收起、原位出现符号面板（底部为 `⌨ 系统键盘`、（仅 iOS 有 `← →`）、`⌫ 删除`、`收起`）；**整个界面保持在刚才浏览的位置，绝不跳回页面顶部**；连插 20 个符号并穿插点 `⌫ 删除`、（iOS 点 ← →）时面板不关闭、键盘不反复弹收、预览条 `▏` 位置与最后文本落点一致。
4. **面板开着点本框调光标（你反馈第 4 条，新拍板行为）**：面板保持开着时，用手指点文本框里另一句话的中间位置。
   - **预期**：符号面板**保持打开不关闭**；系统键盘短暂弹起一下后立即收回（约 0.2s，属拍板接受行为）；光标处预览 `▏` 更新到你手指点的位置，随后点 2 个符号 → **符号就落在新点的位置**（不跳旧位置、不退出编辑）；连续做 5 轮都如此。
   - 对照：面板开着时去点页面上**另一个输入框**（若有），预期当前符号面板关闭、避免键盘与面板互盖。
5. **光标定位居中与打字防遮挡（针对盲输问题）**：
   - 系统键盘弹起态下（不是面板开着时），点文本框里靠近下半部/靠近键盘遮挡线的一行文字：预期约 0.3～0.5s 后页面自动轻滚，**把你点的那一行移到键盘上方可视输入区中间**，光标清晰可见、不再被键盘盖住。
   - 接着连续打字打很多字让光标往下走：只在快碰到键盘上沿/被遮挡时才轻轻往上推，平时不乱跳。
6. **记忆页同步核对**：进「记忆」编辑页内容框做一遍第 1、3、5 项，行为应与详情页一致。
- **回执模板**（直接照抄填空发我）：`设备/iOS或安卓版本：___；角标是否为 12-29 09:10 · 81a7ab7：是/否；第 1～6 项各 PASS/FAIL：___；FAIL 项现象（第几次、键盘收放次数、跳到了哪里）：___`。未真机前台账保持「待真机验收」。

#### C3d. 开发版 `2026.12.29.2` 符号停靠 D-354 专项验收（约 10 分钟，安卓优先、iOS 顺带回归）
> ⚠️ **历史清单（`2026.12.29.2` 已测：手机文本框位置正常，但暴露面板光标不可见、平板跳首/尾与 iOS 光标落 0/按钮收键盘）**：当前请直接执行下一节 **C3e**。
> 入口：微信「成长学童」开发版（或开发者工具重新点「预览」扫码），先核对版本角标 = **`12-29 10:26 · 60c5e38`**。进任意长文本题目详情 → 点「修改」展开题干文字。

1. **滑动顺不顺（针对「有力量阻止页面运动」）**：不点键盘或收起键盘状态下，在详情页用手指连续上下滑屏（含快速甩动惯性滑）20 次，再开着键盘/面板各滑几次。
   - **预期**：页面跟手往滑的方向走，没有上下来回跳、没有被一股力量往回拽的顿挫感。
2. **第一次点文本框光标落哪（针对「落末尾、视图在框首」）**：退出编辑/收键盘后，**在文本框靠中下部的一句话中间点第一次**（只点一下，别补第二下）：
   - **预期**：光标**直接停在你手指点的那句话位置**（绝不跳到整段文本末尾）；界面轻微调整位置后停稳（不反复上下闪），你点的那一行清楚显示在键盘上方可视区域内、不在框的开头位置。连续换 5 个不同位置各测一次「第一下点击」。
3. **回车键与四键均布（新功能）**：
   - **键盘态看固定栏**：安卓应为 **`Ω 数学符号`、`删除`、`回车`、`完成`** 四键**宽度相等、间距均匀**排成一排（无 ← →）。把光标放到某句话中间，点一次「回车」：预期在光标处换行、光标停在**换行后的下一行开头**位置；连点两次回车连空两行，位置准确。
   - **符号面板里看回车**：点 `Ω 数学符号` 进面板，底部动作行也有 `回车`（在 `删除` 左边）。点 `回车` 预期直接在面板预览条 `▏` 处换一行，面板不关、系统键盘不弹；接着插两个数学符号落在换行后位置。
4. **D-353 已有能力回归确认（防改坏）**：安卓确认无 ← → 后，点 Ω 切面板界面位置不跳顶；面板开着点本框另一处调光标，面板不关、键盘短暂弹一下收回后预览 `▏` 移到新位置、继续插符号落点准；键盘态点 `删除` 删除光标前字符准确；键盘态打字/插符号光标不被键盘遮住。
5. **iOS 顺带回归（有 iPhone 时做）**：iOS 键盘栏现在是 `Ω 数学符号 / ← / → / 删除 / 回车 / 完成`（保留 ← → 并新增回车）。同样测第 1、2 项看首次点击光标是否正常、滑动是否顺滑，再测一下 `← →` 与回车。
- **回执模板**：`手机系统/型号：___；角标是否 12-29 10:26 · 60c5e38：是/否；第 1/2/3/4 项 PASS 或 FAIL（FAIL 写第几次、具体现象）：___`。

#### C3e. 开发版 `2026.12.29.3` 符号停靠 D-355 三端专项验收（iOS / 安卓手机 / 安卓平板分开测，约 15 分钟）
> ⚠️ **历史清单（`2026.12.29.3` 实测未通过：iOS 故障依旧、安卓键盘收放/框架上跳与 fixed 覆盖层悬空遮挡）**：当前请执行下一节 **C3f**。
> 入口：微信「成长学童」开发版（先切换/刷新到最新开发版 `2026.12.29.3`，或开发者工具点「预览」扫码），**三台设备都先核对页面角标 = `12-29 11:37 · fb39a7d`**。进入任意长文本题目详情 → 点「修改」展开题干文字（最好选超过 5 行的文本，方便看光标落点）。

**A. iOS 真机（重点测「光标落点 + 按钮操作 + 框内光标显示」）**
1. **点击文本框光标不跳开头 0**：收起键盘状态下，在题干文本框靠中下部的一句话中间**只点一下**；再在另一句中间点一下。
   - **预期**：光标落在手指点击处附近，**不再固定落到文本最开头的位置 0**（连续测 5 次第一下点击）。
2. **键盘态直接点 `←` / `→` / `删除` / `回车`（不切面板）**：保持光标在文本中间，依次点固定栏的 `←`、插一个英文字母、`→`、`删除`、`回车`。
   - **预期**：每次点击操作**都能真正执行**（文本有变化、换行落点正确、光标位置跟着右移/左移/退格），操作后软键盘**保持或自动恢复**（允许按钮按下瞬间键盘有轻微一收一放，但**不能收起后彻底回不来、不能退出输入状态**）。每个键连点 3~5 次再测一次。
3. **数学符号面板：文本立即进框 + 输入框内能看到光标位置**：
   - 点 `Ω 数学符号` 打开面板：面板打开后**在原来的输入框内**应能看到一条**品牌绿色竖线光标 `▏`** 标在当前插入位置（底部预览条也保留）。
   - 连续点 5~6 个符号（如 `√`、`(`、`x`、`)`、`≤`）、点一次面板里的 `回车`、再点 `删除`。
   - **预期**：**每次点击后符号/换行/删除都立刻出现在上方输入框里**（不是只有底部预览条变、框里不变），框内绿色光标 `▏` 跟着插点移动，面板保持打开、系统键盘不弹回。
4. **面板开着点本框调光标**：面板保持开着，手指点输入框里另一句话的中间位置。
   - **预期**：面板不消失；键盘短暂弹一下后收回，框内光标与底部预览 `▏` 都移到新点位置；接着点 2 个数学符号，符号**准确落在刚点的那句话位置**，而不是文本开头或末尾。
- **iOS 回执模板**：`iPhone型号/iOS版本：___；角标是否 12-29 11:37 · fb39a7d：是/否；A1 首点落点(1-5次分别落哪)：___；A2 删除/回车/←→ 是否生效与键盘能否恢复：___；A3 框内绿光标是否可见且插删进框：___；A4 面板开着调光标后插符号落点：___`。

**B. 安卓手机（重点回归防倒退 + 面板内光标显示）**
1. 回归确认详情页上下滑 20 次顺滑无回拽、首次点击文本框中下部光标直接落在手指处（不跳末尾、视图不乱闪）。
2. 键盘栏确认 `Ω 数学符号` / `删除` / `回车` / `完成` **四键等宽均布（无 ← →）**：光标放句中点 `回车` 与 `删除`，验证落点准、键盘正常恢复（允许轻微收放但不能收后不回）。
3. 进 `Ω 数学符号` 面板：看**输入框内是否出现绿色光标 `▏`**，连续插 5 个符号 + 回车 + 删除，确认**每次都立即进输入框且框内光标位置同步移动**；面板开着点本框另一处调光标后，继续插符号落点准确。
- **安卓手机回执模板**：`安卓手机型号/系统版本：___；角标是否 12-29 11:37 · fb39a7d：是/否；B1 滑动与首点光标：PASS/FAIL；B2 四键均布与回车/删除：PASS/FAIL；B3 框内光标可见与插删同步：PASS/FAIL`。

**C. 安卓平板（重点测「切符号键盘不跳详情页首/尾、面板不莫名消失」）**
1. 进详情页编辑态，**先把页面停在题干框附近（不在页面顶部也不在底部）**，点开题干文本框调出系统键盘 → 点 `Ω 数学符号` 切到数学符号面板。
   - **预期**：页面位置基本稳定，**不突然跳到详情页最末尾（答案区）也不跳回详情页最开头**；数学符号面板**保持显示不消失**。
2. 在符号面板里连续插删、换符号约 **20~30 秒**；期间做 3~4 次「切回系统键盘（点完成/点键盘按钮）→ 再点 `Ω 数学符号` 进面板」的来回切换，并顺手试一下答案文本框的同样切换。
   - **预期**：每次来回切换后**当前想用的面板稳定显示**，不会时有时无；页面始终停在正在编辑的文本框附近，不往首/尾乱跳；面板态输入框内能看到绿色光标 `▏` 且插符号立即进框。
- **安卓平板回执模板**：`平板型号/系统版本：___；角标是否 12-29 11:37 · fb39a7d：是/否；C1 切符号面板跳首/尾次数：___ 面板消失次数：___；C2 20~30 秒连续插删与 3~4 次来回切换结果：___；框内光标是否可见：___`。

> **三端通用诚实提示（测前请知悉，避免误判）**：
> - 本轮**没有**用 `hold-keyboard`（社区实测安卓无效，且既有门禁禁用）。键盘态点 `← →`/`删除`/`回车` 时原生会先失焦再单次回焦，所以**键盘有一次轻微收放属于已知机制**，请重点看「操作有没有生效、文本落点准不准、键盘最后能不能回来、光标还跳不跳文本开头 0」。
> - 面板里的绿色光标 `▏` 是在「不弹系统键盘」前提下叠在输入框位置的只读视觉光标（触摸可穿透）。若个别行与它跟真实字符位置有细微像素偏差，底部「光标处」预览条的文字锚点是精确基准；如偏差明显请截图发我微调内边距。

#### C3f. 开发版 `2026.12.29.4` 符号停靠 D-356 三端专项验收（iOS / 安卓手机 / 安卓平板分开测，约 15 分钟）
> ⚠️ **历史清单（`2026.12.29.4` 安卓手机实测未通过：面板态镜像层与真实输入层错位、点击误差大、光标不显示、边缘漏字）**：当前请执行下一节 **C3g**。
> 入口：微信「成长学童」开发版刷新到 `2026.12.29.4`（或开发者工具重新预览扫码），**三台设备先核对页面角标 = `12-29 12:39 · a13f59b`**。进入任意长文本题目详情 → 点「修改」展开题干文字。

**本轮交互变化（测前必读）**
- 系统键盘弹出时，键盘上方工具栏只保留 **「Ω 数学符号」** 和 **「完成」** 两个按钮（删除、回车、←→ 不再放在键盘栏，避免点击后系统键盘收放/工具栏跳）。
- 点「Ω 数学符号」→ 系统键盘收起、底部出现数学符号面板（符号网格 + 底部「光标处」预览条 + 动作行：`⌨ 系统键盘`、`← →`(仅 iOS)、`回车`、`⌫ 删除`、`收起`）。
- 数学符号面板打开时，**原输入框内**叠一层与文字同字号的只读镜像（带品牌绿光标 `▏`），**随页面滚动**、触摸穿透，可继续点输入框调位置；底部预览条仍保留作精确基准。

**A. 安卓手机（重点：键盘不再闪、工具栏不再跳、覆盖层不再悬空）**
1. 在题干/答案文本框打字调出系统键盘，观察键盘上方工具栏：确认只有「Ω 数学符号」「完成」两键、位置稳定。
2. 点「Ω 数学符号」：系统键盘收起一次并直接换成底部符号面板（这是预期切换，不是闪烁）。
   - **预期**：面板出现后**不再弹回系统键盘**；页面上**不会多出悬在别处、不随页面滚动的文字块**。
3. 面板内连续点符号 6~8 个、`回车` 2 次、`⌫ 删除` 3 次、`←`（没有则跳过）。
   - **预期**：每次操作后符号/换行/删除**立刻出现在上方输入框里**；**不再出现系统键盘消失再显现，面板/工具栏也不再上跳**；输入框内绿色 `▏` 跟着移动。
4. 在输入框内上下滑动页面/内容：框内镜像层与文字**一起滚动**，不遮挡下方按钮与其它卡片；点框内另一处调光标后继续插符号，落点准确。
5. 点 `⌨ 系统键盘`：系统键盘重新弹出并保持输入；点 `完成`：正常收起键盘。

**B. 安卓平板（重点：不跳页面开头/结尾、面板不消失、覆盖层不悬空）**
1. 把页面停在题干框附近，调出系统键盘 → 点「Ω 数学符号」进面板，再在面板内操作 20~30 秒，并做 4~5 次「`⌨ 系统键盘` ↔ `Ω 数学符号`」来回切换（题干框与答案框都试）。
   - **预期**：**不再跳到详情页最末尾或最开头**；面板稳定显示不莫名消失；框内镜像层随页面滚动、不悬空盖住下方界面。
2. 面板开着时手指直接点输入框另一处调光标（会短暂弹一下键盘随即收回），然后用 `← →` 或 `删除` 验证锚点是否在刚点的位置。
3. 面板内连续 `回车`/`⌫ 删除`：确认系统键盘**不出现「消失再显现」**，动作行不上下跳。

**C. iOS（重点：光标落点 + 面板按钮可用性 + 框内光标）**
1. 页面加载后，在长文本题干框**中下部不同句子中间只点一下**（测 5 次）：看光标是否落在手指位置附近，而不是固定跳到文本最开头。
2. 调出系统键盘后，确认上方工具栏只有「Ω 数学符号」「完成」；点 `完成` 键盘能正常收起。
3. 点「Ω 数学符号」进面板：系统键盘收起并显示符号面板。
   - **预期**：面板**稳定显示不消失**、页面不跳回顶部；面板内连续点符号、`回车`、`←`、`→`、`⌫ 删除` **全部生效**，文本实时出现在输入框内（不再出现「一点按钮键盘收起、操作没反应」）。
4. 观察**输入框内**是否出现绿色光标 `▏`（若与原生组件层级冲突看不到，请以底部「光标处」预览条为准并反馈）；在面板内点输入框另一处（键盘短暂弹起即收）后插符号，看是否落在新位置。
5. 若看你手机型号/系统版本与微信版本一并回执，方便判断是否命中微信原生 textarea 的 iOS 已知问题。

**三端回执模板**：`设备/系统/微信版本：___；角标是否 12-29 12:39 · a13f59b：是/否；安卓手机 A2 是否无悬浮遮挡+无键盘收放：PASS/FAIL；安卓手机 A3 面板插删回车是否即时进框：PASS/FAIL；平板 B1 跳首/尾次数___ 面板消失次数___；iOS C1 首点落点（5 次）：___；iOS C3 面板按钮是否全部可用：PASS/FAIL；iOS C4 框内绿光标可见：是/否`。

#### C3g. 开发版 `2026.12.29.5` 面板态自绘文本视图 D-357 专项验收（先安卓手机，再安卓平板 / iOS，约 15 分钟）
> ⚠️ **历史清单（`2026.12.29.5` 安卓手机实测基本效果已通过：单一层面板/光标可见/点字定位可用；仅连续删除时界面显示滞后易多删，已由 D-358 修复）**：连续删除请执行下一节 **C3h**；平板与 iOS 尚需在最新开发版 `2026.12.29.6` 上按本清单补测。
> 入口：微信「成长学童」开发版刷新到 `2026.12.29.5`（或开发者工具重新预览扫码），**先核对页面角标 = `12-29 13:36 · 616a696`**。进入任意长文本题目详情 → 点「修改」展开题干文字（或答案与解题过程框）。

**本轮交互变化（测前必读）**
- 系统键盘弹出时：键盘上方工具栏仍只有 **「Ω 数学符号」** 与 **「完成」** 两键。
- 点「Ω 数学符号」后：系统键盘收起，**原来的输入框整体换成一个同样式的文本视图**（不是盖在原生输入框上的浮层，底下没有任何原生输入框/文字）。视图里：
  - 每个字符可点，点字符左半区光标落该字**前**、右半区落该字**后**；点某行右侧空白落该行**行尾**；
  - 光标是**排版流里的绿色竖条**，随文字一起折行移动；
  - 面板底部仍有「光标处」预览条与 `⌨ 系统键盘 / ← →(仅 iOS) / 回车 / ⌫ 删除 / 收起`。
- 面板内点文字定位**不会再弹起系统键盘**（纯自绘视图点选）。

**A. 安卓手机（重点：无叠层、光标可见且对齐、点字落点准确）**
1. 调出系统键盘后点「Ω 数学符号」进面板，观察输入框区域：
   - **预期**：输入框里**只有一份文字**，四周边缘**不再漏出底层文字**，页面上也**没有悬空/固定不动的文字浮层**；框体位置与进面板前基本一致（可能有几像素高度差）。
2. 看输入框内的光标：
   - **预期**：当前插入点处出现一条**品牌绿色竖条光标 `▏`**（约 2px 宽），就在文字行内、与前后文字对齐可见；不再需要靠底部预览条猜位置。
3. 连续点 6 个符号（`√`、`(`、`x`、`)`、`≤`、`²`）、点一次面板 `回车`、再点 `⌫ 删除` 2 次、点 `←`/`→`（安卓面板里无 ←→ 则跳过，用点字验证）：
   - **预期**：每次点击后**文字立刻出现在这一份视图里**，绿色光标条同步移动到新插入点（换行后也在新行对应位置）；操作全程**系统键盘不出现、框体不上跳**。
4. 点文字定位（测 5 个位置，含一行中间、行首、行尾、下一行）：
   - **预期**：点某个字的左半边光标落该字前、右半边落该字后（误差不超过半个字）；点行尾空白落行尾；**不弹系统键盘**；随后再点 2 个符号，确认符号落在刚点的光标处。
5. 在面板态上下滑动页面 5 次：
   - **预期**：框内文字随内容正常滚动，**不再有任何不随页面滚动的文字层遮住下方界面或按钮**；滚动后点文字仍能准确落点。
6. 点面板里的 `⌨ 系统键盘` 切回：
   - **预期**：原生输入框回来、系统键盘弹出，光标在面板里最后定位的文字位置附近，继续打字正常；点键盘栏「完成」正常收键盘。
- **安卓手机回执模板**：`安卓手机型号/系统版本：___；角标是否 12-29 13:36 · 616a696：是/否；A1 是否单一层无漏字无浮层：PASS/FAIL；A2 框内绿光标是否可见且位置对齐：PASS/FAIL；A3 插删/回车后光标是否同步移动：PASS/FAIL；A4 点字落点是否≤半字误差且不弹键盘：PASS/FAIL；A5 滑动是否不遮挡：PASS/FAIL；A6 切回系统键盘是否正常：PASS/FAIL`。

**B. 安卓平板（重点：切面板不跳首/尾、不消失、无悬空层）**
1. 把页面停在题干框附近（不在页首也不在页尾），调出系统键盘 → 点「Ω 数学符号」进面板。
   - **预期**：页面不跳到详情页最末尾或最开头；**自绘文本视图与面板稳定显示**，不出现半路消失、不出现悬空浮层。
2. 在面板视图里点字改光标、连续插删/回车 20~30 秒，并做 3~4 次「`⌨ 系统键盘` → 再点 Ω 回面板」来回切换（题干框和答案框都试）：
   - **预期**：每次切换都稳定停在当前输入框附近；绿色光标条可见、插删即时生效；**系统键盘不出现「消失再显现」**。
- **平板回执模板**：`平板型号/系统版本：___；角标是否 12-29 13:36 · 616a696：是/否；B1 进面板跳首/尾次数：___ 面板/视图消失次数：___；B2 20~30 秒插删与往返切换结果：___；框内绿光标是否可见：___`。

**C. iOS（用 `2026.12.29.5` 重新验证；面板态已完全不依赖原生输入框）**
1. 先核对角标 = `12-29 13:36 · 616a696`（避免测到旧包）。
2. 在长文本题干框**中下部不同句子中间只点一下**（测 5 次）：记录光标是否落在手指位置（若仍固定跳到文本开头，请明确告诉我——那是面板外原生 textarea 的行为，本轮未改原生点击路径）。
3. 调出系统键盘 → 点「Ω 数学符号」进面板：
   - **预期**：原生输入框立即消失并换成自绘文本视图；页面不跳回顶部。
4. 在面板里依次点符号 `√`、`(`、`回 车`、`←`、`→`、`⌫ 删除`：
   - **预期**：**每个按钮都生效**，文字立即更新，绿色光标条在视图里同步移动；**不再出现「一点按钮键盘收起、操作没反应」**（面板态已无原生输入框，按钮是纯页面状态更新）。
5. 点视图里的文字定位（左半/右半/行尾），确认落点误差 ≤ 半字、不弹键盘；再点 `⌨ 系统键盘` 切回，确认原生键盘与光标正常。
- **iOS 回执模板**：`iPhone 型号/iOS 版本/微信版本：___；角标是否 12-29 13:36 · 616a696：是/否；C2 首点光标 5 次落点：___；C4 面板内 符号/回车/←→/删除 是否全部生效：PASS/FAIL；C5 点字定位与切回键盘：PASS/FAIL`。

**三端通用诚实提示（测前请知悉）**
- 面板态是**自绘文本视图**（按字符拆成排版单元、光标是插在排版流里的绿色竖条）：与原生 textarea 的字号/行高/内边距已尽量对齐，但个别机型进出面板瞬间文字折行或框高度可能有轻微变化；超长文本（千字以上）的流畅度也请留意并反馈。
- 面板态不支持原生「长按选词/复制」；需要原生选词时点 `⌨ 系统键盘` 切回原生输入框即可。
- 面板态点文字定位是直接命中字符（误差 ≤ 半字），且不会弹起系统键盘；如需逐字精确微调，iOS 可用面板里的 `← →`，安卓直接点字后插符号或切回系统键盘微调。

#### C3h. 开发版 `2026.12.29.6` 面板态连续删除显示同步 D-358 专项复测（安卓手机优先，约 5~8 分钟）
> ⚠️ **顺带复测项（请在最新 `2026.12.29.8` 上执行本节，先核对角标 = `12-29 22:51 · 9bc471a`）**：思傅对 `2026.12.29.6` 的反馈未再提及连续删除滞后，但尚未给回执，请在本轮 C3j 之后顺带按本节 A 段连删 8~10 次确认已同步、B/C 段抽查即可。
> 入口：微信「成长学童」开发版刷新到 `2026.12.29.8`（或开发者工具重新预览扫码），**先核对页面角标 = `12-29 22:51 · 9bc471a`**。进入任一长文本题目详情 → 点「修改」展开题干文字（或答案/解题过程框、记忆编辑页内容框）。

**本轮改了什么（测前必读）**
- 面板里每次删除/插入/回车/←→ 只即时刷新面板自己的文字视图与光标（不再每点一次重渲染整页），**显示与实际文本逐次同步；停止操作 0.6 秒后或收起面板/切回系统键盘时才把整页状态补同步一次**。界面外观、按钮位置、点字定位与 `2026.12.29.5` 完全一致。

**A. 连续删除（本轮重点）**
1. 在较长题干中间位置连续快速点 `⌫ 删除` **8~10 次**（约每秒 3~5 下）：
   - **预期**：每点一下，上方自绘视图的文字与绿色光标条**当次就跟上**，停手时视图停在哪个字符，实际就删到哪个字符——**不再出现「看着还没删完、实际多删了几个字」**。
2. 换到一行开头、行尾、跨行处各连续删除 5 次：
   - **预期**：行首/跨行删除时上一行末尾字符、换行符被正确删掉，光标与文字同步，不出现突然跳空/卡顿后一次删多字。
3. 连续删除后**立刻**（不等 0.6 秒）点面板 `收起` 或 `⌨ 系统键盘`：
   - **预期**：切回后的原生输入框显示的是**最新全文**（没有丢删除、也没有退回旧文本），光标在最后编辑位置附近；继续打字/保存正常。

**B. 连续插入/回车/混合操作**
1. 连续快速点 6~8 个符号（`√ ( x ) ≤ ²`），中间穿插 `回车` 与 `⌫ 删除`：
   - **预期**：每次点击文字与光标同步推进，不落后、不多插不多删；面板高度与滚动稳定。
2. 快速操作后停顿约 1 秒再继续点一次删除/看页面：
   - **预期**：无闪跳、无文字回退，页面内容与面板视图一致。

**C. 回归抽查（确认 D-357 效果未回退）**
1. 面板态：框内仍只有一份文字、无浮层无漏字；绿色光标条与文字对齐可见；点字符左/右半区/行尾定位准确且不弹系统键盘。
2. 面板内切换 `⌨ 系统键盘` ↔ `Ω 数学符号` 正常；`收起`、`完成` 正常。
3. 面板编辑后点「保存修改」（题干与答案/记忆页各试一次）：保存成功且重新进入详情看到的是最新文本。

**回执模板**：`安卓手机型号/系统版本：___；角标是否 12-29 14:04 · 434c835：是/否；A1 连续删除 8~10 次视图是否逐次跟上、有无多删：PASS/FAIL（如 FAIL 请说明多删约几个字）；A2 行首/行尾/跨行删除：PASS/FAIL；A3 删除后立刻收起/切回键盘是否显示最新全文：PASS/FAIL；B1 连续插符号/回车/混合操作是否滞后：PASS/FAIL；C 回归抽查：PASS/FAIL`。

**诚实提示（测前请知悉）**
- 本轮只改「编辑时显示如何跟上手指」的渲染/同步路径，**不改**面板外观、原生输入框、键盘栏与点字定位逻辑；因此不会引入新的键盘收放或焦点变化。
- 连续操作期间页面整页 state 延后合并（停止 0.6 秒或关面板立即补）；极长文本（千字以上）逐字渲染节点多，若仍有轻微滞后请反馈文本长度与机型。
- 本轮仍未在安卓平板与 iOS 上实测，平板/iOS 的 D-357 自绘视图验收（C3g B/C 段）请在 `2026.12.29.6` 上补做。

#### C3i. 【历史】开发版 `2026.12.29.7` iOS 点 Ω 出面板 + 切回键盘回焦 + 安卓系统键盘回车不跳屏 D-359 专项复测（⚠️ 思傅两机复测未通过，改按 C3j 执行）
> 入口：微信「成长学童」开发版刷新到 `2026.12.29.7`（或开发者工具重新预览扫码），**先核对页面角标 = `12-29 21:26 · d8baf25`**。进入任一长文本题目详情 → 点「修改」展开题干文字（或答案/解题过程框、记忆编辑页内容框）。

**本轮改了什么（测前必读，界面外观无变化）**
- **iOS 点「Ω 数学符号」**：旧版点击时系统先让输入框失焦、应用立刻卸掉键盘上方按钮栏，iOS 晚一步的点击就落空了；现在失焦后按钮栏会多留 0.3 秒等点击生效，点中即打开符号面板。
- **iOS 从面板切回系统键盘**：不再在输入框刚换回来的一瞬间抢聚焦，而是等输入框换好（约 0.12 秒）再把光标放到面板里最后的位置并弹起系统键盘。
- **安卓系统键盘按回车/打字**：不再按「光标在全文的百分比」去猜光标位置来滚屏。只有光标在**文本末尾**时，才按输入框量到的真实底边把页面轻轻往上推一点（约一行余量）；**在中间位置编辑/按回车完全不自动滚动**，页面不会突然跳。

**A. iOS（本轮重点：先是能进面板，再验面板内全部功能）**
1. 进详情页题干框（长文本），先点一下输入框调出系统键盘：
   - 核对键盘上方工具栏只有 **「Ω 数学符号」** 与 **「完成」** 两键。
2. 点 **「Ω 数学符号」**：
   - **预期**：系统键盘收起，**数学符号面板必须出现**（底部有符号网格、「光标处」预览条与 `⌨ 系统键盘 / ← → / 回车 / ⌫ 删除 / 收起`）；页面不跳回顶部；输入框换成自绘文本视图（只有一份文字、有绿色竖条光标）。
   - 若仍不出现，请记录：点了后是「键盘收起但无面板」还是「键盘没收也没面板」，以及 iOS/微信版本。
3. 面板内依次测：点 4~6 个符号（`√`、`(`、`x`、`)`、`≤`、`²`）、点 `回车`、点 `⌫ 删除` 2 次、点 `←`/`→` 各 2 次：
   - **预期**：每个按钮都生效，文字与绿色光标条即时移动，**不再出现「一点按钮键盘收起、操作没反应」**。
4. 点面板里文字的不同位置（行中、行首、行尾、下一行，测 4~5 处）：
   - **预期**：光标落到所点字符前/后（误差 ≤ 半个字），不弹系统键盘；随后插符号落在新位置。
5. 点面板底部 **`⌨ 系统键盘`** 切回：
   - **预期**：原生输入框回来、**系统键盘自动弹起**、光标停在面板里最后编辑的位置附近；继续打字正常、字符落在该位置（不跳回文本开头或末尾）。
   - 若键盘没弹起或光标位置不对，请反馈「切回后键盘是否弹起 / 光标落在哪」。
6. 顺手回归：键盘栏点 `完成` 正常收键盘；再次点 Ω→面板仍可正常打开（连测 3 次）。
- **iOS 回执模板**：`iPhone 型号/iOS 版本/微信版本：___；角标是否 12-29 21:26 · d8baf25：是/否；A2 点 Ω 面板是否出现：PASS/FAIL（现象：___）；A3 面板内符号/回车/删除/←→ 是否全部生效：PASS/FAIL；A4 点字定位：PASS/FAIL；A5 点「⌨ 系统键盘」键盘是否弹回+光标位置是否正确：PASS/FAIL；A6 完成/连开面板 3 次：PASS/FAIL`。

**B. 安卓手机（本轮重点：系统键盘按回车文本框不再跳）**
1. 在题干框**中间某一行**（非末尾）点击定位，用系统键盘（不是数学符号面板）输入几个字，再按系统键盘的 **回车键** 2~3 次：
   - **预期**：文本框随内容增长但**页面不跳**，没有突然整页猛推；你点的那行/光标仍在可视区域内。
2. 把光标移到**文本最末尾**，用系统键盘连续按 **回车 2~3 次** 或连续输入多行：
   - **预期**：每次都只是在光标要顶到键盘上方时**轻轻往上推约一行**（不再一次跳 48~70px 的大跳），光标始终露在键盘上方可视区。
3. 混合测试：中段编辑 → 末尾输入 → 中段编辑，上下滑一下页面后再点行内打字：
   - **预期**：只有末尾编辑会轻推；中段编辑与滑屏后都不自己乱滚；不出现「越打字页面越往上跑」。
4. 面板回归：点「Ω 数学符号」面板正常打开、插符号/删除/回车/点字定位正常、点 `⌨ 系统键盘` / `收起` 正常；顺带按 **C3h A 段**连续删除 8~10 次确认显示同步、不多删。
- **安卓回执模板**：`安卓手机型号/系统版本：___；角标是否 12-29 21:26 · d8baf25：是/否；B1 中段输入+回车是否不跳屏：PASS/FAIL；B2 末尾回车是否只轻推一行：PASS/FAIL；B3 混合操作/滑屏后是否异常滚动：PASS/FAIL；B4 面板与连续删除（C3h A）回归：PASS/FAIL`。

**C. 安卓平板（若手边方便，约 3 分钟）**
1. 切系统键盘/数学符号键盘往返 5 次、进面板插删 5 次：页面不跳首页/页尾、面板不消失；系统键盘回车同样不跳屏。
- **平板回执模板**：`平板型号/系统版本：___；角标是否 12-29 21:26 · d8baf25：是/否；C1 往返切换是否跳页/面板消失：PASS/FAIL；C2 系统键盘回车是否跳屏：PASS/FAIL`。

**诚实提示（测前请知悉）**
- 本轮未改面板外观与自绘视图，Android 实机反馈「面板功能差不多了」的效果应保持不变；改动集中在 iOS 的点击/切回键盘时序与系统键盘的自动滚动口径。
- **安卓系统键盘中段编辑不再自动滚动**是本轮有意的取舍：中间某行本就在你点击的视口内，旧实现用失真比例盲滚反而造成跳屏；若你希望中段编辑也强制居中/防遮挡，请告知再单独设计更可靠的锚点（如按原生 `cursor` 回调定位）。
- 末尾轻推余量约一行（44px）；如仍觉得推得多或推得少，可反馈具体感受。
- 平板与 iOS 的系统键盘（非面板）回车行为本轮未实测（iOS 原无跳屏反馈），请留意并回执。

#### C3j. 【历史】开发版 `2026.12.29.8` iOS 点 Ω 出面板 + 安卓系统键盘回车不跳屏 D-360 复测（⚠️ 已复测：iOS 面板链路通过/仅略卡，新问题改按 C3k 执行）
> 入口：微信「成长学童」开发版刷新到 `2026.12.29.8`（或开发者工具重新预览扫码），**先核对页面角标 = `12-29 22:51 · 9bc471a`**。进入任一长文本题目详情 → 点「修改」展开题干文字（或答案/解题过程框、记忆编辑页内容框）。
> ⚠️ D-359 的 `2026.12.29.7` 两机复测未通过（见 C3i 历史），本轮按新根因修订，请重新验一遍。
> ✅ **复测结果（2026-12-29/30）**：iOS 侧 A 段通过——点「Ω 数学符号」面板出现、面板内输入/回车/删除/切回键盘正常（输入时略卡，思傅自疑手机）；新问题「点 Ω 面板出现时界面跳到页面最顶端」与「安卓系统键盘回车越往下越不正常」改由 **C3k（D-361 `2026.12.29.9`）** 复测。
> 🧪 **AI 模拟器自测（12-29 22:5x，微信开发者工具自动化端口 9421，mock 数据进详情页）**：页面正常渲染（29 个文本节点、无 JS 异常）；模拟器没有真实软键盘，`onKeyboardHeightChange` 不会自己触发，手动注入键盘高 320 可送达已注册回调（6 个）；但模拟器无法让原生 textarea 真正聚焦（automator `element.tap()` 点输入框、`page.setData` 把输入框节点 `focus`/`auto-focus` 置 true 都不产生 focus 事件——`setData` 本身有效已用改文本节点验证；`wx.showKeyboard` 不存在）⇒ 固定栏（`focused && kb>0`）不出现 ⇒ 点 Ω、失焦粘住 300ms、系统键盘回车跳屏、面板态交互在模拟器里均不可复现。**结论：模拟器测不出这两条原生键盘/焦点类故障，必须真机按本节验收。**

**本轮改了什么（测前必读，界面外观无变化）**
- **iOS 点「Ω 数学符号」**：上一版只在失焦后多留了 0.3 秒，但固定栏本身还挂在「键盘高度 > 0」上，键盘一收就被卸掉，点击还是落空；这一版失焦后固定栏不仅多留 0.3 秒、位置也不再跳，并且两键改成**手指按下瞬间就响应**（不等系统派发点击，绕开 iOS 抛掉第一次点击的问题）。点中即打开数学符号面板。
- **安卓系统键盘按回车/打字**：上一版仍靠输入框上报的「光标位置」判断是否在末尾（中间编辑时这个值不可信），中段回车一旦被当成末尾，就会按长文本框的底边去滚一大段导致跳屏；这一版**完全不看上报的光标值**，只比较「上一次文字→这一次文字」是否在**最末尾增长**：中间编辑/中间回车一律不自动滚，只有末尾输入/回车才按量到的盒底轻推约一行；同时去掉了每次回车/自动折行时的一次组件重渲染（文本框可能因此重新布局跳动）。

**A. iOS（本轮重点：点 Ω 必须出面板）**
1. 进详情页题干框（长文本），点一下输入框调出系统键盘（核对键盘上方只有 **「Ω 数学符号」** 与 **「完成」** 两键）。
2. 点 **「Ω 数学符号」**：
   - **预期**：**数学符号面板必须出现**（底部符号网格、「光标处」预览条与 `⌨ 系统键盘 / ← → / 回车 / ⌫ 删除 / 收起`），系统键盘收起，固定栏不跳到屏幕底部、页面不跳回顶部；输入框换成自绘文本视图（只有一份文字、有绿色竖条光标）。
   - 若仍不出现，请务必记录：① 是「**点下去完全没反应**」还是「**第一次没反应、第二次才出**」；② 键盘是否收起；③ iPhone 型号/iOS/微信版本。
3. 面板内依次测：点 4~6 个符号（`√`、`(`、`x`、`)`、`≤`、`²`）、点 `回车`、点 `⌫ 删除` 2 次、点 `←`/`→` 各 2 次 → 每个按钮即时生效、文字与绿色光标条同步移动。
4. 点面板里文字的不同位置（行中、行首、行尾、下一行 4~5 处）→ 光标落到所点字符前/后（误差 ≤ 半个字），不弹系统键盘；随后插符号落在新位置。
5. 点面板底部 **`⌨ 系统键盘`** 切回 → 原生输入框回来（如有）系统键盘弹起、光标在最后编辑位置附近，继续打字字符落在该位置。
6. 顺手回归：键盘栏点 `完成` 正常收键盘；再次点 Ω→面板可重复打开（连测 3 次）。
- **iOS 回执模板**：`iPhone 型号/iOS 版本/微信版本：___；角标是否 12-29 22:51 · 9bc471a：是/否；A2 点 Ω 面板是否出现：PASS/FAIL（若是 FAIL：完全无反应 / 第一次无反应第二次才出 / 键盘也收了但无面板：___）；A3 面板内符号/回车/删除/←→ 是否全部生效：PASS/FAIL；A4 点字定位：PASS/FAIL；A5 点「⌨ 系统键盘」键盘弹回+光标位置：PASS/FAIL；A6 完成/连开面板 3 次：PASS/FAIL`。

**B. 安卓手机（本轮重点：系统键盘按回车不再跳屏）**
1. 在题干框**中间某一行**（非末尾）点击定位，用系统键盘输入几个字，再按系统键盘的 **回车键** 2~3 次：
   - **预期**：文本框随内容变高，但**页面不跳**（没有突然整页猛推/甩走）；光标仍停留在你所在的那一行可见区域内。
2. 换到**行首**、**行尾**各按系统键盘回车 1~2 次：
   - **预期**：同 B1，不出现大跳；光标在可视区。
3. 把光标移到**文本最末尾**，用系统键盘连续按 **回车 2~3 次** 或连续输入多行：
   - **预期**：每当光标要顶到键盘上方时**只轻轻往上推约一行**，光标始终露在键盘上方可视区，不再一次跳 48~70px。
4. 中段/末尾混合操作 + 上下滑一下页面后再点行内打字：
   - **预期**：只有末尾编辑会轻推；中段编辑与滑屏后都不自己乱滚；不出现「越打字页面越往上跑」。
5. 面板回归：点「Ω 数学符号」面板正常打开、插符号/删除/回车/点字定位正常、`收起`/`⌨ 系统键盘` 正常；顺带按 **C3h A 段**连续删除 8~10 次确认显示同步、不多删（D-358 回执仍欠）。
- **安卓回执模板**：`安卓手机型号/系统版本：___；角标是否 12-29 22:51 · 9bc471a：是/否；B1 中段输入+回车不跳屏：PASS/FAIL（现象：___）；B2 行首/行尾回车不跳屏：PASS/FAIL；B3 末尾回车只轻推一行：PASS/FAIL；B4 混合/滑屏后不异常滚动：PASS/FAIL；B5 面板与连续删除（C3h A）回归：PASS/FAIL`。

**C. 安卓平板（若手边方便，约 3 分钟）**
1. 切系统键盘/数学符号键盘往返 5 次、进面板插删 5 次：页面不跳首页/页尾、面板不消失；系统键盘回车同样不跳屏。
- **平板回执模板**：`平板型号/系统版本：___；角标是否 12-29 22:51 · 9bc471a：是/否；C1 往返切换是否跳页/面板消失：PASS/FAIL；C2 系统键盘回车是否跳屏：PASS/FAIL`。

**诚实提示（测前请知悉）**
- 面板外观、按钮位置、点字定位与 `2026.12.29.6`/`2026.12.29.7` 完全一致；改动集中在 iOS 固定栏「何时卸载/何时响应」与安卓系统键盘的「是否末尾」判定。
- **安卓中段编辑不自动滚**仍是有意口径（你点的那一行本来就在眼前，旧逻辑的盲滚就是跳屏来源）；若希望中段编辑也强制居中/防遮挡，请告知再按更可靠的锚点（如原生 `cursor` 回调实测坐标）单独设计。
- **本轮改动了 `ui/Textarea` 的 `handleLineChange`**（D-355 之前它一直保持 0 改动）：去掉每次回车/折行时重设高度地板导致的组件重渲染与 setData；地板仍只在聚焦那一刻锁一次、只升不降、失焦清空，删行不跳的保护保留。
- 末尾轻推余量约一行（44px）；若仍觉得推得多/少，请反馈具体行数感受。
- 平板与 iOS 的系统键盘（非面板）回车行为请一并留意。

#### C3k. 【历史】开发版 `2026.12.29.9` iOS 开面板不跳顶 + 安卓系统键盘回车光标行 D-361 复测（⚠️ 已复测未通过：iOS 连续按键卡顿/停手一次性刷出、切换不回原位；安卓下部仍偏 ⇒ 改按 C3l 执行）
> ⚠️ **复测结果（2026-12-30）**：未通过——见 v1.17 与 **C3l**（D-362 `2026.12.29.10`）。
> 入口：微信「成长学童」开发版刷新到 `2026.12.29.9`（或开发者工具重新预览扫码），**先核对页面角标 = `12-30 00:04 · c77c186`**。进入任一长文本题目详情 → 点「修改」展开题干文字（或答案/解题过程框、记忆编辑页内容框）。
> ✅ **D-360 `2026.12.29.8` 已通过的部分**：iOS 点「Ω 数学符号」面板出现、面板内插符号/回车/删除/←→/点字定位、点 `⌨ 系统键盘` 切回均正常（仅输入时略卡）；本轮重点验两条新问题，并对已通过项做一次回归。
> ⚠️ 本版 iOS 加了「锁定并恢复滚动位」，安卓中段插入不再一律不滚而是按估算光标行轻推；均为输入定位体验改动，**界面外观无变化**。

**本轮改了什么（测前必读，界面外观无变化）**
- **iOS 点「Ω 数学符号」开面板**：之前在 iOS 上打开面板会把输入框换成自绘视图并收起键盘，系统会把页面滚动位置清回顶部；这一版在切换前后**按住你刚才的滚动位置**：切完立刻回读真实滚动偏移，发现被清回就在 0.7 秒内把它补回原处（分两帧写回，避免被系统当抖动吞掉），期间你手指一碰页面就立即让位、不跟你抢滚动。
- **安卓系统键盘在正文中/下部按回车**：上一版只有「在文本最末尾输入」才轻推、中段一律不滚（因为不知道光标在第几行）；这一版用「实测行高 + 输入框宽度折行」估算出光标所在行，再把光标轻轻推回键盘上方；末尾输入仍按输入框实际底边推。拿不到行高/宽度时宁可不滚、也不乱猜。
- **安卓估算的局限（如实说明）**：小程序原生输入框**不能直接读取光标在屏幕上的坐标**（系统只给字符下标，且中间编辑时还不准），所以中段光标行只能按行高与字数折行估算，半角字母/符号宽度按近似值算，可能与实际差约一行；44px（约 1.5 行）余量与夹取到输入框底边用来吸收这点误差。
- **「iOS 为什么好」**：iOS 上点输入框定位用的是**真实手指触点**的位置来居中；你按系统键盘回车没有触点，所以两端都不能直接拿光标坐标，只是 iOS 的定位路径不同。

**A. iOS（本轮重点①：点 Ω 开面板后页面留在原处，不再跳顶）**
1. 进详情页题干框（长文本，内容够长能上下滑），**先往下滑到**题干中部或下部（随便选一两行）点一下输入框调出系统键盘（核对键盘上方只有「Ω 数学符号」与「完成」）。
2. 点 **「Ω 数学符号」**：
   - **预期**：数学符号面板出现（底部符号网格、「光标处」预览条与 `⌨ 系统键盘 / ← → / 回车 / ⌫ 删除 / 收起`），**页面停在刚才的位置附近（不再跳到最顶端）**，面板紧贴屏幕底部。
   - 若仍跳顶，请记录：① 是每次都跳还是偶发；② 跳到最顶端后 1 秒内会不会自己回去；③ 当时页面大概滑到第几行/滚了多远；④ iPhone 型号/iOS/微信版本。
3. 面板内插 4~6 个符号（如 `√`、`(`、`x`、`)`、`≤`、`²`）、点 `回车`、点 `⌫ 删除` 2 次、点 `←`/`→` 各 2 次、点面板文字不同位置定位 → 文字与绿色光标条同步，页面不乱滚。
4. 点面板底部 **`⌨ 系统键盘`** 切回 → 系统键盘弹起、**页面仍停在原位置附近（不跳顶）**，可继续打字。
5. 先滑到页面底部/顶部附近再重复 1~2 次（分别在详情页题干框、答案/解题过程框、记忆编辑页内容框各试 1 次）。
6. 顺带回归 D-360 已通过项：点 Ω 面板出现、面板内操作、切回键盘、`收起`/`完成` 正常（连开 3 次）。
- **iOS 回执模板**：`iPhone 型号/iOS 版本/微信版本：___；角标是否 12-30 00:04 · c77c186：是/否；A2 点 Ω 开面板后页面是否留在原位：PASS/FAIL（现象：___）；A4 切回系统键盘是否跳顶：PASS/FAIL；A3/A5/A6 面板操作与回归：PASS/FAIL`。

**B. 安卓手机（本轮重点②：系统键盘回车在文本上/中/下部都正常）**
1. **文本上部**（前几行）点击定位，系统键盘按回车 2~3 次并输入几个字：页面不乱跳，光标留在键盘上方可视区。
2. **文本中部**点击定位，系统键盘按回车 2~3 次、连续输入几行：**页面不过度跳动**，每次回车后光标留在键盘上方约一行内、**不再出现越靠下越跑出可视区的情况**。
3. **文本下部/接近末尾**点击定位，连续回车 3~5 次直到光标到文本最末尾：每次只轻推约一行，光标始终可见；到达末尾后继续回车按末尾规则轻推。
4. 在文本框上方区域（上部）连续输入多行中文让内容自动折行 → 折行后按回车，光标仍在可视区（验证折行估算）。
5. 上下滑一下页面再点行内打字/回车 → 不出现「越打字越跑」；面板内操作/删除/切换正常，顺带按 C3h A 段连续删除 8~10 次确认显示同步、不多删。
6. 如用大字模式或系统字体偏大/偏小，请试一下中段回车（估算会随实测行高自适应），并告知是否明显偏一行。
- **安卓回执模板**：`安卓手机型号/系统版本：___；角标是否 12-30 00:04 · c77c186：是/否；B1 上部回车：PASS/FAIL；B2 中部回车光标是否留在可视区：PASS/FAIL（是否仍有越往下越不正常：___）；B3 下部/末尾连续回车：PASS/FAIL；B4 自动折行后回车：PASS/FAIL；B5 滑屏后/面板/连续删除回归：PASS/FAIL；字体大小设置：___`。

**C. 安卓平板（若手边方便，约 3 分钟）**
1. 进详情页长文本，滑到中部点输入框 → 系统键盘回车 2~3 次 → 不跳页；点 Ω 开面板→切回键盘→页面停原位；面板插删/点字定位正常。
- **平板回执模板**：`平板型号/系统版本：___；角标是否 12-30 00:04 · c77c186：是/否；C1 中部回车不跳：PASS/FAIL；C2 面板切换不跳顶：PASS/FAIL`。

**诚实提示（测前请知悉）**
- 面板外观、按钮位置、点字定位与 `2026.12.29.6`～`2026.12.29.8` 完全一致；本轮只改「面板切换时的滚动位保持」与「安卓系统键盘中段/下部回车的光标行估算」。
- **原生输入框无法直接取光标屏幕坐标**（这是小程序平台能力边界）：安卓中段回车的光标行是按「实测行高 + 内容宽度折行」估算的，半角宽度为近似值，结果可能偏 ±1 行，故设了约 1.5 行的余量并夹取到输入框底边；如仍有某一处明显不对，请告知文本大概行长、字号/大字模式与所在位置，我按真实数据再调。
- iOS 的滚动位恢复在切换后最多观察 0.7 秒，期间手指一点屏幕就立即让位；若切换后 1 秒内又被弹回顶部，请记录（可能是系统在更晚时机再次重置滚动）。
- iOS 输入时「稍微有些卡顿」本轮未处理（暂判设备/性能）；若明显影响输入请告知。
- 本轮 **`ui/textarea.tsx` 0 改动**；平板与 iOS 的系统键盘（非面板）回车行为仍未实测。

#### C3l. 【历史】开发版 `2026.12.29.11` 面板连续按键即时刷新 + 切换面板/键盘不回跳 + 安卓系统键盘回车 D-362 复测（⚠️ 已复测未通过：iOS 连删/回车仍卡、切换仍不回原位、安卓下部回车仍跳 ⇒ 改按 C3m 执行）
> ⚠️ **复测结果（2026-12-30）**：未通过——思傅在安卓与 iOS 上复测 `2026.12.29.11`，三个症状仍在（① iOS 连删/回车卡顿；② 切「⌨ 系统键盘」到光标原始位置下部、切数学符号到上部；③ 安卓文本框下部回车跳到文本框上部其他位置）⇒ 见 **D-363 / 附录 C3m**。
> 说明：D-362 的「定长单元格」只解决了**数组长度与顺序**不再变化，但每次按键仍把**全部槽位元素重建**（实测中段连删一次要重写 192 格），且切换态完全不管光标是否还在视野里 ⇒ 本结论仅作为历史口径保留。
> 入口：微信「成长学童」开发版刷新到 `2026.12.29.11`（或开发者工具重新预览扫码），**先核对页面角标 = `12-30 09:18 · 7c77bb4`**。进入任一长文本题目详情 → 点「修改」展开题干文字（或答案/解题过程框、记忆编辑页内容框）。
> ⚠️ 本版只改三处输入内部机制（面板画法、滚动回写、撤回安卓估算），**界面外观、按钮位置与 `2026.12.29.9` 完全一致**；`ui/textarea.tsx` 0 改动。相对 `2026.12.29.10` 仅补一处 CI M18 合规修复：面板点字点击改由外层 `<View>` 捕获，请顺带重点验证 A 段/面板点字定位仍准确（点字符左/右半区落点）。

**本轮改了什么（测前必读）**
- **① 面板内连续按键卡顿/停手后一次性刷出**：旧面板视图一按键就要把整篇文字的所有格子重新发给界面（模拟器实测一次删除/回车发 ≈15.8 KB），连按时上一次还没处理完、下一次又来了，就显得光标不动、停手后才一下全出来；这一版把文字和光标改成**一排固定数量的同款格子（文本+光标格）**，按键只更新变动的两格（实测 360~580 B，约原来的 1/30），连续按键逐次即时显示。
- **② 切「⌨ 系统键盘」回原位下部、切数学符号回原位上部**：上一版「按住滚动位置再写回」已被撤掉；这一版在页面滚动停止 80 毫秒后把**真实滚动位置**同步回页面状态（程序自己滚动的 0.3 秒内不抢着写，位置差不到半个像素不写），切换面板/键盘时不再发任何滚动指令，页面留在原地。
- **③ 安卓手机下部回车仍偏**：上一版对中段/下部「按行高+字数折行估算光标行」已撤掉（与历史被证伪的估算同源，不同机型/字号不可靠）；这一版回到 `2026.12.29.8` 的规则：**系统键盘只在文本最末尾输入时按输入框真实底边轻推约一行，中段编辑不乱滚不估算**。面板（数学符号）内的操作与滚动位置无关，不受影响。
- **保留**：面板自绘文本视图（无叠层、单层文字+品牌色光标）、面板快照即时刷新（D-358）、键盘栏只留 `Ω 数学符号 / 完成`。

**A. iOS（本轮重点：面板连续按键即时反应 + 切换不回跳）**
1. 点输入框调出系统键盘 → 点「Ω 数学符号」面板出现（核对底部符号网格、`光标处` 预览条、`⌨ 系统键盘 / ← → / 回车 / ⌫ 删除 / 收起`）。
2. **连续删除**：面板内快速连按 `⌫ 删除` **12 次**（不刻意停顿）：
   - **预期**：每按一次文字与品牌色光标**逐次即时后退一格**，与手指同步，停手即停；**不再出现「按着不动、停手后一下刷出一串」**；也不多删（顺带核对 C3h）。
   - 若仍有卡顿，请记录：大致按了多快（次/秒）、文本大概多长（几行/几十字/几百字）、最后是逐次出还是仍一次性出。
3. **连续回车**：连续按 `回车` **12 次**：每按一次立刻出现新行、光标逐行下移，不再攒着一起出。
4. **连按 ← →**：连按 `←` 6 次、`→` 6 次：光标**逐格平滑移动**，不再「隔几拍跳一格」。
5. **切换不回跳**：先把页面滑到题干**中部**点输入框 → 记下大致位置 → 切 `⌨ 系统键盘` → 再点「Ω 数学符号」来回 2~3 次：
   - **预期**：每次切换后页面**停在刚才的位置附近**（不再切系统键盘就滑到下部、切数学符号就弹到上部）；切换期间不出现明显跳动。
   - 再滑到页面**接近底部 / 接近顶部**各重复 1 次（题干框、答案/解题过程框、记忆编辑页内容框各试 1 次）。
6. 顺带回归：面板插符号 4~6 个、点面板文字定位、`收起` / `完成`、切回系统键盘后继续打字（D-360 已通过项）。
- **iOS 回执模板**：`iPhone 型号/iOS 版本/微信版本：___；角标是否 12-30 09:18 · 7c77bb4：是/否；A2 连按删除 12 次是否逐次即时：PASS/FAIL（若 FAIL：按速___次/秒、文本约___行/___字、现象：___）；A3 连按回车 12 次：PASS/FAIL；A4 连按 ←→：PASS/FAIL（是否仍跳跃：___）；A5 切系统键盘/切数学符号页面是否留在原位：PASS/FAIL（现象：___）；A6 回归：PASS/FAIL`。

**B. 安卓手机（本轮重点：系统键盘回车是否比 `12.29.9` 更可控 + 面板连按是否同样即时）**
1. **面板连按**：点「Ω 数学符号」→ 连按 `⌫ 删除` 12 次、连按 `回车` 12 次、连按 `←`/`→` 各 6 次：与 iOS 同判据，逐次即时、不乱跳。
2. **系统键盘上部**（前几行）点击定位，按回车 2~3 次并输入几个字：页面不乱跳，光标留在键盘上方可视区。
3. **系统键盘中部**点击定位，按回车 2~3 次：**中段不自动滚动是这一版的有意设定**（目光标本就在你点中的那一行，不再按估算乱滚）；请确认不出现「突然大幅跳屏/光标甩飞」。
4. **系统键盘下部/末尾**：连续按回车直到文本最末尾：到末尾后每次回车按输入框真实底边轻推约一行，光标可见；从下部往末尾走的过程中**不再出现越靠下越显示到别的位置**（相比 `12.29.9` 应恢复为 `12.29.8` 的稳定表现）。
5. 滑到下部点一行输入文字/回车后，切「Ω 数学符号」再切回系统键盘，页面不跳；面板内操作/删除正常、顺带按 C3h 确认连续删除显示同步不多删。
- **安卓回执模板**：`安卓手机型号/系统版本：___；角标是否 12-30 09:18 · 7c77bb4：是/否；B1 面板连按删除/回车/←→：PASS/FAIL（现象：___）；B2 上/中部系统键盘回车：PASS/FAIL；B4 下部→末尾回车光标是否可见/是否还显示到别处：PASS/FAIL（现象：___）；B5 切换与回归：PASS/FAIL`。

**C. 安卓平板（若手边方便，约 3 分钟）**
1. 详情页长文本滑到中部 → 系统键盘回车 2~3 次不跳屏；点 Ω 面板→连续删 8~10 次逐次即时→切回键盘页面停原位；面板点字定位正常。
- **平板回执模板**：`平板型号/系统版本：___；角标是否 12-30 09:18 · 7c77bb4：是/否；C1 中部回车不跳：PASS/FAIL；C2 面板连按即时：PASS/FAIL；C3 切换不回跳：PASS/FAIL`。

**诚实提示（测前请知悉）**
- 本版**没有**新增估算或任何「猜光标位置」逻辑：安卓系统键盘中段编辑不自动滚动（这是历史上反复证明比估算更稳的口径，D-360 同）；如果您希望系统键盘打完一段后手动把末尾滚进视野，可在末尾输入（会自动轻推约一行）。
- 面板态的光标是排版流里一根**品牌色加粗竖线字形**（不是原生光标条），真机字体渲染下宽度可能略有差异，位置以实际为准；面板态仍不支持长按选词/复制（D-357 既有边界，切回系统键盘即可）。
- 滚动位置回写在页面「停止滚动 80 毫秒后」生效；若个别机型停止滚动时不上报滚动事件，页面状态可能短暂滞后（切换时不会主动发滚动指令，不会因此跳位）；如真机仍见切换后页面位置异常，请记录机型/基础库版本与切换前大致滚动位置，我按真机日志再定向。
- 「iOS 输入时稍微有些卡顿」本轮按模拟器实测根因（整段重发）处理，预期明显改善；请在 A2/A3 连按时重点感受是否还有卡顿。
- 平板与 iOS 的系统键盘（非面板）回车行为本轮仍未实测。

#### C3m. 开发版 `2026.12.30.1` 面板就地改写（每键 1~2 格）+ 切换态按实测光标归位 + 安卓触摸归因与打字第二拍 D-363 复测（iOS 优先，安卓随后，约 15 分钟）
> 入口：微信「成长学童」开发版刷新到 `2026.12.30.1`（或开发者工具重新预览扫码），**先核对页面角标 = `12-30 10:59 · 2f1b247`**。进入任一长文本题目详情 → 点「修改」展开题干文字（或答案/解题过程框、记忆编辑页内容框）。
> ⚠️ 本版仍是**只改内部机制**：界面外观、按钮位置、面板布局与 `2026.12.29.11` 完全一致；`ui/textarea.tsx` 0 改动；本地 `dist` 已按 HEAD 重建（**1,489,408 B**，角标 `12-30 10:59 · 2f1b247`；前端源码 = `3910673`），开发版**已于 12-30 12:05 由 `cli.bat upload --port 48969` 上传**（TOTAL **1,610,466 B**，AppID `wx48bf5ba9bae0bf39`）。

**本轮改了什么（测前必读）**
- **① iOS 面板连删/回车卡顿**：上一版虽然把文字做成「固定数量的同款格子」，但**每按一键仍然把整排格子全部重建一遍**（实测中段连删一次要重写 192 格）。这一版改成「**光标两侧留空、就地改写**」：删除只把前一格擦空、插入只填光标左边那一格、左右移光标只交换两格——**每键实际只动 1~2 格**，界面只重发这几格；同时同一排格子里没变化的格子直接**复用上一次的对象**，不再逐格比对。只有粘贴长文/大幅改动才会整体重排一次。
- **② 切「⌨ 系统键盘」到光标下部 / 切数学符号到光标上部**：这一版不再「切换时绝不碰滚动」，而是**切换稳定后量一次真实位置再决定动不动**：切到数学符号面板后 180 毫秒量「光标那一格」在屏幕上的位置，若它落在可见带内就**一像素都不动**，只有真被面板盖住/滑出屏幕才刚好把它推回带内；切回系统键盘则在切换前先量「光标格相对输入框上沿的偏移」，等键盘弹稳（640 毫秒，拿不到键盘高再补试一次）后按这个**实测偏移**归位。期间只要用户自己手指划过屏幕，就立即放弃这次校正（不会迟到拽页面）。
- **③ 安卓文本框下部回车跳到输入框上部其他位置**：找到的是**归因错误**——安卓换行时微信容器会自己滚一下，这个「没有手指的滚动」以前被当成了「用户自己滑了屏」，于是随后 400 毫秒内我们该做的轻推全被跳过，页面停在平台自己滚出来的位置。这一版**只认真实触点**：`touchstart/touchmove` 才记「用户在滑」，没有触点的滚动不算用户滚动；另外打字防遮挡改成**探两拍**——第一拍按输入框真实底边轻推，320 毫秒后只在「位置又被挪走 ≥2 像素」时以**挪走后的真实位置**为基准重量一次，没被挪动就绝不追加第二下。
- **保留**：面板自绘单层文本（无叠层）、D-358 快照即时刷新、D-360 文本差值判末尾、D-362 定长格子与 `onScroll` 防抖回写、`ui/textarea.tsx` 0 改动。

**A. iOS（本轮重点：连续按键是否逐次即时跟上）**
1. 点输入框调出系统键盘 → 点「Ω 数学符号」面板出现（核对底部符号网格、`光标处` 预览条、`⌨ 系统键盘 / ← → / 回车 / ⌫ 删除 / 收起`）。
2. **连续删除**：面板内快速连按 `⌫ 删除` **12~15 次**（不刻意停顿）：**预期**每按一次文字与光标**逐次即时后退**、跟手；**不再出现「按着不动、停手后一下刷出一串」**。若仍卡，请记：按速（次/秒）、文本长度（行/字）、是逐次还是攒批。
3. **连续回车**：连按 `回车` **12~15 次**：每次立刻新起一行、光标逐行下移。
4. **连按 ← →**：`←` 6 次、`→` 6 次：光标**逐格平滑**移动（本版左右移只交换两格，理论上最顺）。
5. **长文本对照**：把题干灌到 **150 字以上（3~5 行）** 再重复 2/3 一次（格子容量会升档，只有第一次扩档可能重排一次，之后应仍是逐次即时）。
6. 顺带回归：面板插符号 4~6 个、点面板文字定位（点字符左/右半区）、`收起` / `完成`、切回系统键盘后继续打字。
- **iOS 回执模板**：`iPhone 型号/iOS 版本/微信版本：___；角标是否 12-30 10:59 · 2f1b247：是/否；A2 连删 12~15 次是否逐次即时：PASS/FAIL（按速___次/秒、文本约___行/___字、现象：___）；A3 连回车：PASS/FAIL；A4 连按 ←→：PASS/FAIL；A5 长文本（150 字+）：PASS/FAIL；A6 回归：PASS/FAIL`。

**B. 两机共用（本轮重点：切换是否停在光标附近 + 安卓下部回车是否不再跳到框上部）**
1. **切换归位**：把页面滑到题干**中部**，点输入框把光标放到**中间某一行**（记住光标在第几行）→ 点「Ω 数学符号」：**预期**页面**仍能看到那个光标行**（不再整体弹到光标上部）；再点「⌨ 系统键盘」：**预期**页面仍停在那一行附近（不再滑到光标下部）。来回 3 次。
2. 换到页面**接近顶部 / 接近底部**各重复 1 次；题干框、答案/解题过程框、记忆编辑页内容框各试 1 次。
3. **切换后自己动手**：切换后立刻用手指滑一下页面：**预期**页面跟随手指，**不会**在半秒后又被人拽回去。
4. **安卓下部回车**：在文本框**下半部分**点一行 → 连续按回车 4~6 次直到文本末尾：**预期**不再「突然跳到输入框上部的别的位置」，每按一次光标仍留在键盘上方可见区；走到最末尾后每次回车按输入框真实底边轻推约一行（可能先推一下、随后又小幅补一次，但**始终停在当前行**，不会甩到别处）。
5. **安卓中部回车**：中段按回车 2~3 次：**中段不自动滚动仍是有意口径**（不估算光标行）；请确认只是不滚，而不是滚到别处。
- **安卓回执模板**：`安卓手机型号/系统版本/微信版本：___；角标是否 12-30 10:59 · 2f1b247：是/否；B1 切符号/切键盘后光标行是否可见：PASS/FAIL（切换前光标在第___行，切后看到第___行）；B3 切换后手动滑动是否被拽回：PASS/FAIL；B4 下部回车是否仍跳到框上部：PASS/FAIL（现象：___）；B5 中部回车：PASS/FAIL`。

**C. 安卓平板（若手边方便，约 3 分钟）**
1. 详情页长文本滑到中部 → 面板内连删 8~10 次逐次即时 → 切符号/切键盘光标行仍可见 → 系统键盘中部回车不跳屏。
- **平板回执模板**：`平板型号/系统版本：___；角标是否 12-30 10:59 · 2f1b247：是/否；C1 面板连按即时：PASS/FAIL；C2 切换光标行可见：PASS/FAIL；C3 中部回车不跳：PASS/FAIL`。

**诚实提示（测前请知悉）**
- **本轮没有真机/模拟器实测数据**：微信开发者工具自动化端口未开，无法像 D-362 那样再采一次 `setData` 字节；本版口径是「每键变更格子数 192 → 1~2」（由新增门禁 M269 在真实代码上连删/连回车 20 次实测统计）。若真机仍卡，请把按速与文本长度记下来，我按机型继续压（下一档是只渲染视口内格子）。
- 切换归位依赖「切换后 180/640 毫秒时量能量到稳定矩形」：个别机型键盘动画更长时，本版只补试一次；若仍偏，请记录**切换前光标在第几行、切后看到第几行**（这个信息足以定向）。
- 面板光标仍是排版流里的**品牌色加粗 `|` 字形**（非原生光标条）；面板态仍不支持长按选词/复制（切回系统键盘即可）。
- 安卓系统键盘**中段编辑一律不自动滚**是历史反复验证的口径（D-360/D-362 同），不是本版回归。
- 平板与 iOS 的系统键盘（非面板）回车行为仍未实测；原生 `textarea` 放在 `scroll-view` 内本身是平台已知易冲突场景（官方文档把滚动位置的所有权交给组件，我们已在 `revealBox` 模式关掉 `adjust-position` 自行接管），所以个别机型的残留跳动仍可能出现。


#### C4. J07 汇总选题、预览与 PDF/Word 真机导出（约 20 分钟）
- **前提**：TA1 名下题目类型若不够丰富，可先在汇总选题页看看有没有现成的「纯图无文字题、有内嵌切图题、多图题、公式题」；数量不够凑满 20 题时**用实际能选到的题数 N 做核对**（记录 N），跨页勾选能跨几页算几页。
- **步骤**：
  1. 进汇总页选题，尽量勾选不同类型题并**跨页勾选**（目标 20 题，不足记实际 N 题）。
  2. 分别切换「含答案」与「纯题目」预览，肉眼核对切换内容变化正常。
  3. 先导出 **PDF**，导出中留意 loading 与按钮是否禁用；导出后顺手再**连点导出 5 次**（轻量交叉 A01，预期只触发一次有效导出）。
  4. 再导出 **Word（DOCX）**。
  5. 到「导出记录 / 文件列表」找到刚生成的两个文件，点「打开」用**微信默认文件查看器**打开。
  6. 用「…」把 PDF 或 Word **转发给「文件传输助手」**，在另一台电脑/手机微信里下载打开一次，确认文件没损坏。
- **判 PASS 的标准**：
  - PDF、Word 都能在微信内正常打开（不报「文件损坏/暂不支持预览」）；
  - **人工数一遍题数 M = 勾选数 N**（若中途主动删过题，按删后预期数核对并写清楚）；
  - 纯图题有图、无孤儿答案；有切图题显示切图而不是又塞一张整题原图；同题题干多图并排不超出右边界，答案图不并排；公式可读而非满屏裸 `$` 码。
- **测后清理**：汇总生成的文档若不想留，可在「我的文档」里删除测试导出的文档（也可保留到 Day 2 给我做远端对账后再删）。

#### C5. 把结果填进《执行表.xlsx》（约 5 分钟，或交给我代填）
1. 用 Excel/WPS 打开 `docs/reports/发布前系统测试执行表-B标准版.xlsx`。
2. 切到 **「主路径清单 20」** sheet，找到 `J01`、`J02`、`J03`、`J07` 四行：
   - 状态列用下拉选 **PASS / FAIL / BLOCKED**（若下拉值名称略有差异按表内选项选）；
   - 在备注/实际结果列写清：**用的哪台手机 + iOS/安卓版本 + TA 哪个号 + 包角标 + 实测现象**（例如「iPhone × iOS 26，TA1，N=2，题干图均在」）；
   - 若某步因入口找不到或前置数据不够没法做，选 **BLOCKED** 并写明卡在哪一步，不要空着或硬填 PASS。
3. 发现新缺陷时切到 **「Bug 台账」** sheet，在已有记录下面新增行：
   - 编号从 **`QA24-BUG-02`** 开始顺序往下编（若我在收口后已占用该号，以最新执行表最大编号 +1 为准）；
   - 写：严重级（P0 阻断主链/丢数据、P1 核心功能错或绕过难、P2 有绕过一般问题、P3 文案/体验细节）、模块、一句话现象、可复现步骤 1-2-3、手机与系统、截图文件名。
4. 保存并关闭 Excel（**关闭很重要**：文件被占用时我读到的还是旧内容）。
5. 把 **A、B、C 三组回执**一起发给我即可。我收到后会：核对执行表 → 回填本报告 §1/§2/§8 → 更新 Bug 台账与 Day 1 最终关门状态。

---

## 附录 B：本报告更新日志

| 版本 | 时间 | 更新内容 |
|---|---|---|
| v1.19 | 2026-12-30 | 登记思傅对 `2026.12.29.11` 的两机复测（C3l **未通过**：iOS 连删/回车仍卡、切「⌨ 系统键盘」到光标原始位置下部、切数学符号到上部、安卓文本框下部回车跳到框上部）并实施 **D-363**。三处根因与修复：① D-362 的定长格子只锁数组，视图仍每键重建**全部槽位元素**（真实代码实测中段连删一次变更 **192 格**）⇒ `panel-text-layout.ts` 新增 `createPanelCellBuffer` **间隙缓冲格池**（光标两侧留 `panelGapSize=6~48` 空位、容量 64 阶只增不减、`CARET_MOVE_LIMIT=8`、`PANEL_PAD_CELL=''`，插入/删除/移光标就地改写 + `relabel` 自检失败即整体重排兜底 + 同文本同锚点幂等复用），`dock-panel-editor.tsx` 加 `slotsRef` **元素身份缓存**只重建 `view.changed` 槽位 ⇒ 每键 **1~2 格**；② 放弃「切换零滚动＝不管光标」，`scroll-reveal.ts` 新增 `computeSwitchCaretDelta`（带内 0、只修真实遮挡/出屏、可见带 <48px 不动、`windowShrunk` 不二次扣键盘高），`use-symbol-dock.ts` 切面板后 **180ms** 量 `panelCaretSelectorRef` 校正一次、切回键盘前 `capturePanelCaretOffset` 实测偏移 + **640ms**（键盘高未稳补 **320ms**）校正，`SWAP_CORRECT_FRESH_MS=2500` 新鲜度 + `userTouchedSince` 让位，`closePanel/finishKeyboard/全局切换/卸载` 撤定时器；③ 修**滚动归因错误**：`use-keyboard-avoid.ts` 新增 `markUserTouch/getUserTouchAt/getScrollTop`，`onScroll` 只在有触点或 400ms 惯性内才算用户滚动（触点窗口 900ms），`KeyboardScrollView` `touchstart/touchmove` 打点并链式保留外部回调；打字防遮挡改 `probe(followUp)` **两拍**（`TYPING_SETTLE_PROBE_MS=320`，漂移 ≥2px 才以挪走后真实位置重量）。门禁：新增 **M269 15 用例**（格池不变量/变更预算/切换真值表/触摸归因/D1~D6 行为/E1~E2 打字/F1~F3 契约与 ⛔ 红线）＋同步 M263/M264/M265/M266/M267/M268，**21 模块 181/181**；负样本 **9/9** 全抓出（ZWSP 空位格、去元素缓存、槽位改 `<View>`、任何滚动算用户滚动、切换校正短路、只探一拍、请回 `holdScroll`、请回光标行估算、删除时正文左移）；`tsc`/ESLint/`ui:check`/`method:check`/`preset:check` 全过；`ui/textarea.tsx` 0 改动。代码 commit **`3910673`（未 push）**；本地 `dist` **1,489,408 B**（角标 `12-30 10:59 · 2f1b247`），开发版 **`2026.12.30.1` 已上传**（`cli.bat upload`，TOTAL **1,610,466 B**）；新增附录 **C3m**，C3l 标历史（复测未通过）。**如实记录**：本轮开发者工具自动化端口未开，未采到真机/模拟器 `setData` 字节，量化口径为「每键变更格子数」 |
| v1.18 | 2026-12-30 | 登记 D-362 首次 push 后远端 CI Run `52652145548` 静态锁 88/89、FAIL M18「<Text> 不得绑 onClick（Taro 4.1.9 丢事件）」（命中 `dock-panel-editor.tsx` 两处 `<Text onClick>`，系 D-357 沿用、D-362 定长单元格未改，首次 push 才由 CI 检出，本地 19 模块回归集合不含 M18）。修复：点击改由外层 `<View onClick={handleContainerTap}>` 捕获、`e.target.id` 解析被点 `<Text id>` 槽位后交 `handleCellTap`，`<Text>` 只留 `id` 不绑事件，排版/定长数组/单次 setData 字节数完全不变；同步 M264 B1 断言加 M18 合规契约，负样本加回 `<Text onClick>` 精确双红（M18 + M264 B1）；CI 静态锁套件 **89/89**、19 模块 **155/155**、tsc/ESLint 全过；代码修复 commit `7c77bb4`（已 push），补传开发版 **`2026.12.29.11`**（1,603,196 B，角标 `12-30 09:18 · 7c77bb4`），当前待测包与附录 **C3l** 角标同步更新 |
| v1.17 | 2026-12-30 | 登记思傅对 `2026.12.29.9` 的真机复测：① iOS 面板态连续按十几次回车/删除，光标先一动不动、停手后一次性刷出十几个操作，连按 ←→ 间隔跳跃；② 切「⌨ 系统键盘」回原位下部、切数学符号回原位上部；③ 安卓手机比之前好一点，上/中部回车可见光标，下部仍显示到其他位置；④ 要求回查历史并保留面板自绘（镜像层）技术。回查 D-212～D-218（光标归原生不估算）、D-223、D-289（受控 ScrollView 根因）、D-353/354/357/358/360 后实施 D-362：① 面板自绘视图改**定长单元格**（`buildPanelCells` 文本+光标摊平成同类型 `<Text key=s{i}>` 槽位、光标自成一格品牌色加粗 `|`、容量 64 阶只增不减、空位 `\u200B` 占位、`pre-wrap` 流内自然折行；⭐ 模拟器实测旧实现单次 `setData` ≈15.8 KB / 连删 12 次 31.9 KB，新实现 360~580 B，约 1/30；⛔ 光标格不许换 `<View>`，实测换类型重发整段 36 KB；`▏` 豆腐块改 ASCII `|`）；② 撤回 D-361 `holdScroll`（`scrollOffset()` 轮询+双帧写回+700ms 窗口），`useKeyboardAvoid.onScroll` 加 80ms 防抖回写真实位置到 `scrollTop` state（程序滚动 300ms 窗口顺延 `remain+20`、差 <0.5px 不写、`onScroll` 内零 setState），`KeyboardScrollView` 去掉固定 `id` 与触摸取消；③ 撤回 `estimateCaretLine`（与 D-215～D-218 同类⛔ 不许请回），`onDockInputImpl` 回 D-360 末尾锚点口径（`editEnd !== curText.length` 即 return、真实 `rect.bottom`、180ms 节流、44px 余量），删除 `onDockLineChange`/`nativeLineRef` 与三处 `onLineChange` 接线；`ui/textarea.tsx` 0 改动。改写 M264/M268（M268 由 d361 改名 d362 并整体重写）、同步 M263/M265/M267，19 模块 **155/155 PASS**、D-362 负样本 **10/10** 全抓出（N1 onScroll 直接 setState；N2 去防抖；N3 去程序窗口顺延；N4 复活 holdScroll；N5 复活中段估算；N6 槽位插 `<View>` 光标；N7 改回 buildPanelLines；N8 容量可缩；N9 detail 接 onLineChange；N10 光标字形改 `▏`）；代码 commit `5837d24`（未 push，含 v1.17 文档 commit 本地共 **21 个未推 commit**），上传开发版 **`2026.12.29.10`**（**1,624,473 B**，角标 `12-30 08:58 · 5837d24`）；新增附录 **C3l**，C3k 标历史（复测未通过） |
| v1.16 | 2026-12-30 | 登记思傅对 `2026.12.29.8` 的真机复测：iOS 点 Ω 面板出现、面板内输入/回车/删除/切回键盘通过（输入略卡，自疑手机），新问题① iOS 点「Ω 数学符号」面板出现时界面跳到页面最顶端；② 安卓系统键盘回车上部正常、越往下越不正常（疑估算不适配机型/字号，问能否参照 iOS 或直接取光标位置）。实施 D-361：① 新增 `holdScroll`/`cancelScrollHold`（`#kb-scroll` `scrollOffset()` 每 80ms 校验、偏离 >2px 双帧写回、700ms 窗口、用户触摸即让位），`KeyboardScrollView` 加 `id` 并在 `onTouchStart/onTouchMove` 取消，`openSymbols`/`backToKeyboard` 各调一次；② 新增纯函数 `estimateCaretLine`（实测行高 `height/lineCount` 12~48px 护栏 + 宽度折行 em 估算）与 `onDockLineChange` 桥接，`onDockInputImpl` 中 `appendAtEnd` 仍用真实盒底、非末尾按估算光标行夹到盒底后轻推，缺行高/宽度 48ms 重试一次否则不滚；③ 三处页面接线 `onLineChange`；④ 如实说明小程序原生 textarea 不能直接取光标坐标、iOS 好是因为用真实手指触点居中。新增 M268（**7/7**）、同步 M267 A1，19 模块 **156/156 PASS**、D-361 负样本 **7/7** 全抓出；`ui/textarea.tsx` 0 改动；代码 commit `c77c186`（未 push，含 v1.16 文档 commit 本地共 **18 个未推 commit**），上传开发版 **`2026.12.29.9`**（1,606,217 B，角标 `12-30 00:04 · c77c186`）；新增附录 **C3k**，C3j 标历史（iOS 面板链路已通过） |
| v1.15 | 2026-12-29 | 增补附录 C3j「AI 模拟器自测」结论：用微信开发者工具自动化（端口 9421、mock 数据进详情页）实跑，页面渲染正常无 JS 异常；模拟器 `onKeyboardHeightChange` 不自触发、手动注入键盘高 320 可送达已注册回调（6 个），但无法让原生 textarea 真正聚焦（`element.tap()`、`setData` 置 `focus`/`auto-focus` 均不产生 focus 事件，`setData` 本身有效已用改文本节点验证；`wx.showKeyboard` 不存在），固定栏（`focused && kb>0`）不出现 ⇒ 点 Ω / 失焦粘住 300ms / 系统键盘回车跳屏 / 面板态交互均不可复现；结论：模拟器测不出原生键盘/焦点类故障，仍需真机按 C3j 验收（无代码改动、无新开发版） |
| v1.14 | 2026-12-29 | 登记思傅对 `2026.12.29.7` 的两机复测反馈：「iOS下故障依旧；安卓手机上故障也依旧；两个机子的角标均正常」。复核 D-359 两条根因均未命中，实施 D-360：① iOS 固定栏可见条件仍带 `kb.keyboardHeight > 0`，点按钮原生先失焦→键盘高归 0→固定栏在 tap 送达前已被卸载（且底距归 0 跳位），延迟 `focused` 无效；改为 `accessoryHold` 失焦粘住固定栏 300ms + `accessoryBottom` 粘最后真实键盘高 + 『Ω 数学符号』『完成』加 `onTouchStart` 按下即触发、`openSymbols` 幂等；② 安卓末尾判定仍信 `detail.cursor`（中间编辑不可信/缺失），中段回车被当末尾→按长框底边算大位移；改为纯文本差值判末尾（`editEnd !== curText.length` 即中段不滚），`cursor` 仅形参兼容；③ 发现并修 `ui/Textarea` `handleLineChange` 每次回车/折行 `setLockMin` 触发重渲染+setData 让聚焦中原生 textarea 重排（与「打字链路零 setState」矛盾），改为只记 `seenHRef`（地板仍聚焦锁一次/只升不降/失焦清空）。新增 M267（4/4）、同步 M266 B3 与 M158 C4 / M162 B5，18 模块 **149/149 PASS**、D-360 负样本 **6/6** 全抓出；代码 commit `9bc471a`（未 push，含 v1.14 文档 commit 本地共 **16 个未推 commit**），上传开发版 **`2026.12.29.8`**（1,602,822 B，角标 `12-29 22:51 · 9bc471a`）；新增附录 **C3j**，C3i 标历史 |
| v1.13 | 2026-12-29 | 登记思傅对 `2026.12.29.6` 的安卓手机反馈：数学符号面板多次测试「功能差不多了」，但① **系统键盘回车后文本框跳、光标不在屏幕可视区域**（平板未测、iOS 无此现象）；② **iOS 点键盘栏「Ω 数学符号」不能调出面板**（其余功能无法测）。实施 D-359：① iOS 点固定栏先 blur 后 tap，键盘态普通失焦改延迟 `ACCESSORY_BLUR_HOLD_MS=300` 再隐藏固定栏（期间 tap 生效、`openSymbols/finishKeyboard/重新聚焦` 立即清定时器），不再同步 `setFocused(false)` 卸载按钮；② `backToKeyboard` 先关面板让原生 `<Textarea>` 重新挂载，`DOCK_FOCUS_AFTER_MOUNT_MS=120` 后 `focusAt`（focus 属性 false→true 边沿），重开/收起/手动聚焦/其它 dock 聚焦经 `keyboardRestoreCancels` 取消待执行回焦；③ 打字防遮挡去掉 `cursor/len` 比例估算，只在光标位于文本末尾时按量到的真实 `rect.bottom` 轻推，`TYPING_KEEP_GAP` 72→44，中段编辑一律不自动滚。新增 M266（**5/5**）、M261/M262 B2 同步两阶段回焦断言，17 模块 **145/145 PASS**、D-359 负样本 **5/5** 全抓出；代码 commit `d8baf25`（未 push，含 v1.13 文档 commit 本地共 **14 个未推 commit**），上传开发版 **`2026.12.29.7`**（1,602,300 B，角标 `12-29 21:26 · d8baf25`）；新增附录 **C3i**，C3h/C3g 标顺带复测/历史 |
| v1.12 | 2026-12-29 | 登记思傅仅测安卓手机后对 `2026.12.29.5` 的反馈：基本效果可以（单一层面板/光标/点字定位），唯一问题是**连续点删除时界面显示的删除位置与字符比实际慢、容易多删**（回车/输入其他字符也有倾向但不影响使用）。根因：面板每次编辑都同步 setState 整页，整页重渲染+setData 排队落后于同步更新的草稿 ref 连续删除。实施 D-358：① `useSymbolDock` 新增面板实时快照 store（`PanelSnapshot`/`subscribePanel`/`getPanelSnapshot`）与 `stage` 草稿快入口，面板编辑改走 `commitPanelText`/`commitPanelPos`（只写草稿 ref + 发布快照，不再每点一次 setState 整页）；② `DockPanelEditor` 与 `SymbolDockLayer` 光标预览条用 `useSyncExternalStore` 订阅快照只重渲染面板小块，页面 state 停止编辑 600ms 后合并补一次、`backToKeyboard`/`closePanel`/`closeForGlobalSwitch` 先 `flushPanelSync` 立即补；③ 逐字 token key/id 改「行号+行内序号」、符号网格元素 `useMemo` 锁定；④ 无 stage 旧调用退回 D-357 行为。新增 M265（7/7）、更新 M264 B3，16 模块 **140/140 PASS**、负样本 **7/7**；代码 commit `434c835`（未 push，含 v1.12 文档 commit 本地共 **12 个未推 commit**），上传开发版 **`2026.12.29.6`**（1,601,506 B，角标 `12-29 14:04 · 434c835`）；新增附录 **C3h**，C3g 标历史 |
| v1.11 | 2026-12-29 | 登记思傅对 `2026.12.29.4`（仅安卓手机实测）的反馈：面板态镜像层与真实输入层错位（只能看到镜像层、点击误差大、光标不显示）、边缘四周漏出底层文字、质疑覆盖层多机型适配；判定镜像叠层不可行后按其拍板实施 D-357：① 新增 `src/utils/panel-text-layout.ts`（`buildPanelLines` 行/码点 token、`panelCaretSlot` 光标槽位、`panelTapBoundary` 点字符左右半区落点）；② 新增 `src/components/dock-panel-editor.tsx` 单一层面板态自绘文本视图（同壳类名、text-base/1.5、逐字 `<Text id>` token + `createSelectorQuery` 查矩形、品牌色 4rpx×40rpx 排版流内光标、点行尾落行末、零定时器零 state 零聚焦零键盘）；③ `useSymbolDock` 增 `selectPanelPos`，面板 `insertSymbol/deleteInPanel/nudgeInPanel/newlineInPanel` 只改页面文本 state + `track`（删 `caret.request`）；④ 详情页题干 2 处/答案编辑器/记忆页按 `open` 条件渲染自绘视图或原生 `Textarea`，删除旧 `DockCaretOverlay` 与 `relative` 包裹；⑤ 保留键盘栏仅 Ω/完成、被动 focus 防护与 `taro-attr-guard`。新增 M264（6/6）、更新 M261/M262/M263，15 模块 **133/133 PASS**、负样本 **7/7**；代码 commit `616a696`（未 push，含 v1.11 文档 commit 本地共 **10 个未推 commit**），上传开发版 **`2026.12.29.5`**（1,599,221 B，角标 `12-29 13:36 · 616a696`）；新增附录 **C3g**（安卓手机优先），C3f 标历史 |
| v1.10 | 2026-12-29 | 登记思傅对 `2026.12.29.3` 的三端真机反馈（iOS 故障依旧；安卓手机/平板点回车/删除时键盘消失再显现且工具栏上跳；fixed 覆盖层悬空遮挡；平板仍跳页面首/尾），按思傅拍板 A 实施 D-356：① 键盘态固定栏只留「Ω 数学符号」「完成」，删除/回车/←→/符号全部并入数学符号面板（面板态零聚焦零键盘动作），移除 `keyboardNudge/keyboardDelete/keyboardNewline` 与两阶段 blur→refocus 队列；② Taro 属性移除守卫删除 `onRemoveAttribute` 拦截，改为 `modifyRmAttrPayload` 把 `cursor` 移除空串回落官方默认 `-1`（`focus`/`hold-keyboard` 仍转布尔 `false`）；③ `DockCaretOverlay` 由 fixed 改为输入框相对定位包裹内 `absolute` 内嵌层随滚动，删除 `panelBoxRect`，详情页题干 2 处/答案编辑器/记忆页各自挂载；④ 保留平板无触点被动 focus 保护。重写 M263（6/6）、同步 M261/M262/M172，14 模块全绿（127 条）、D-356 负样本 4/4；代码 commit `a13f59b`（未 push，含 v1.10 文档 commit 本地共 8 个未推 commit），上传开发版 **`2026.12.29.4`**（1,596,040 B，角标 `12-29 12:39 · a13f59b`）；新增附录 **C3f**，C3e 标历史 |
| v1.9 | 2026-12-29 | 登记思傅对 D-354 `2026.12.29.2` 真机反馈（手机文本框位置正常，但面板内光标不显示、安卓平板切数学符号键盘跳详情页末/偶尔首且面板有时消失、iOS 光标落文本开头且点按钮后键盘收起操作不能进行），实施 D-355：① 源码实证 Taro `removeAttribute` 固定发 `value:''` + `ui/Textarea` 省略 key + `useCaret` 400ms 释放 `cursor` 致原生周期收 `cursor:''`（iOS 解析为 0）与 `focus:''`（布尔边沿紊乱），新建 `taro-attr-guard.ts` 在 `app.tsx` 以 `onRemoveAttribute` 拦截 `cursor` 移除、`modifyRmAttrPayload` 改 `focus`/`hold-keyboard` 移除值为布尔 `false`；② 面板插删/微调统一 `caret.request(pos, text)` 驱动 `trustPage` 强制文本进框（`focus` 仍 false），新建触摸穿透 `DockCaretOverlay` 在输入框排版流内显示绿色 `▏`；③ `onDockFocus` 对「其它面板开着且 600ms 无本框触点」返回 `false` 只收键盘不关面板，三处 `onFocus` 据此提前 return 不滚屏；④ 键盘态改 300ms 等 blur 两阶段队列 + deliver 内 `write` 与 `refocusOnce` 同批一次提交 + `holdBlurGrace` 防迟到 blur。新增 M263（6/6）、同步 M261/M262，14 模块 **127/127 PASS**、7 组负样本全抓出；代码 commit `fb39a7d`（未 push，连同前序与 v1.9 文档 commit 本地共 6 个未推 commit），上传开发版 **`2026.12.29.3`**（1,602,295 B，角标 `12-29 11:37 · fb39a7d`）；新增附录 **C3e** 三端验收清单，C3d 标历史 |
| v1.8 | 2026-12-29 | 回填 D-353 `2026.12.29.1` 安卓真机反馈（滑动回拽、首点光标跳末尾+视图闪到框首、第二次才正常）并实施 D-354：KSV 改 `commandTop` 且 `onScroll` 零 setState（根除滑动拉锯）、`adoptFocus` 只写 ref 不置 `setFocused(true)`（根除程序聚焦光标落末尾）、`onTouchEnd` 触点居中+无触点不盲滚+`windowShrunk` 防双减+居中后 450ms 防回推；新增 `回车` 键（键盘队列 `newline`+面板纯插入）与安卓四键 `flex-1` 均布；M262 扩至 **9/9**、13 模块 **121/121**、D-354 负样本 **5/5**；代码 commit `60c5e38`（未 push），上传开发版 **`2026.12.29.2`**（1,598,510 B，角标 `12-29 10:26 · 60c5e38`）；新增附录 C3d，C3c 标历史 |
| v1.7 | 2026-12-29 | 登记思傅对 D-351 `2026.12.28.2` 真机 6 现象反馈与三项拍板；D-353 落地（KSV `localTop` 防跳顶+reveal 可取消、键盘态操作队列真实 blur cursor 单次回焦+`bridgeKbH` 桥接去 `blurEdge`、面板开着点本框保持面板只更新锚点、删除键码点安全、安卓去 ← → 与 iOS 保留、定位居中与打字防遮挡）；同步 M172/260/261 并新增 M262（8/8），联合 13 模块 **120/120 PASS**、6 组内存负样本全抓出；代码 commit `81a7ab7`（未 push），上传开发版 **`2026.12.29.1`**（1,595,516 B，角标 `12-29 09:10 · 81a7ab7`）；新增附录 C3c 分平台真机验收清单，C3b 标注历史口径；同步回填 v1.6 文档 commit `874b153` 与 CI Run `52336047229` 三绿 |
| v1.6 | 2026-12-29 | 思傅放行 push：D-350/351/352 共 5 个 commit（`657d1ef`→`c8ffee0`）同步 `origin/main`，远端 CI **三绿 Run `52335286111`**（静态门禁+前端纯函数 1m17s、静态锁 27s、接口契约 1m7s）；Git/CI 台账 5 行由「未 push」回填为已 push，速览/Day 2 章节同步，生产 dist 未动 |
| v1.5 | 2026-12-29 | Day 2 AI 侧实施（D-352）：QA24-BUG-01 根治（search-keyword 200 码点截断 + 6000 字 or 预算，M253 4/4、E1 152/152、负样本抓出）；OCR-GT-D1-DRIFT 归因定案（纯 RapidOCR 原图复现漏 ÷，本机 venv rapidocr 1.2.3 < ≥1.4，评测环境漂移非产品回归，未改 baseline.json）；Day 2 章节与缺陷/Git 台账同步；待思傅侧测试号/素材/放行后推进 G2 出包与 E3 |
| v1.4 | 2026-12-28 | 回填 D-350 真机复测结果（改善未根治：20+ 连插收放/跳位/光标随机跳首尾、我常用重复、安卓光标不动、符号栏仍出屏、iOS 单行动框）；登记 D-351 交替停靠架构与 label 去重及 `focusAt`/`refocus` 匿名定时器未登记 bug 修复；同步 M118/123/124/162/172/221/260 并新增 M261（13/13，11 模块 97/97，6 组负样本全抓出）；commit `f8ed575`（未 push，本地领先 origin 3 commit），上传开发版 `2026.12.28.2`（角标 `12-28 21:30 · f8ed575`），新增附录 C3b 真机验收清单 |
| v1.0 | 2026-12-28 | 首次把 Day 1 系统总结落为正式报告，含 D-1～D-8、M251–M259、E1/E2、QA24-BUG-01、Day 2～6 模板框架 |
| v1.3 | 2026-12-28 | 新增 D-350（思傅反馈插符号键盘收放/文本框跳/符号栏顶出）专项修复：根因 4 条与修复落盘，BUG-03 安卓代码根因一并消除；M260 12/12 + NS1~NS5 负样本全过，14 静态模块全绿；commit `657d1ef`（未 push），开发版 `2026.12.28.1` 已上传，待思傅真机验收（未宣称已解决） |
| v1.1 | 2026-12-28 | Day 1 收口实施：D-6 子集入 CI（本地 4.4s/零残留 + M238 A1b 负样本）、全表残留审计 0、D-2 便携栈偏差备案、`ocr:gt` 实跑漂移记录；补思傅操作流程附录 A |
| v1.2 | 2026-12-28 | 回填 D-349 已 push `6fb91d2` 与远端 CI Run `52203731719` 三绿实证（D-6 子集步骤在 CI 4s 通过） |
