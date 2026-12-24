# P-156 题号提取输入框 Android 错位根因更正：根 ScrollView `calc(100% - 1px)` + alwaysEmbed 仅 iOS（D-317）

提案号：P-156
状态：已实施（D-317，2026-12-24）
触发：思傅 2026-12-24 复测上传开发版 2026.12.24.2 后反馈（第 5 次）：「题号提取框占位提示与输入文字都落在框内未修复好」。
日期：2026-12-24
关联决策：D-317（更正 D-315 / D-316 对 Android 真因的误判；保留 D-316 内层显式几何与 D-315 复用 ui/input、定位即标注）
关联缺口：无迁移 / DDL / 接口路径 / 库表变化；无判定层 / 像素引擎 / 后端改动；无 `ui/input` 改动
关联：`src/components/ui/framed-input.tsx`、`src/pages/recognize/index.tsx`、`GK-SRS-03` v3.13、说明书 md+html、`M228`、`M53`、`M60`、`M128`、`M216`、`M218`、`M226`、`M227`

---

## 一、判据与验收断语

### ① 判据（L1 / L2 / L3）
- **L1 用户可见**：
  - 题号提取输入框（`#seq-inline-input`）与序号快选输入框（`#seq-quick-input`）的**占位提示与输入文字**都落在边框内、垂直居中、与框贴合；
  - 不再出现占位贴在框上沿、输入文字飘到框外/框上方，也不再叠到上方来源页图片上（华为 ALT-AL10 真机第 5 次复测）。
- **L2 交互与实现**：
  - 识别页**根 `ScrollView#recognize-scroll` 高度改为 `calc(100% - 1px)`**（不再 `h-full` / `100%` / `100vh`），规避 Android 原生 input 在整屏高度滚动容器内部滚动时的坐标错位；
  - `FramedInput` 恢复 `alwaysEmbed?: boolean` 可选项，**仅 true 时展开** `alwaysEmbed: true`（微信官方：`always-embed` 仅在 iOS 生效）；识别页两处 `FramedInput` 均下发 `alwaysEmbed`（iOS 强制同层、Android 忽略无副作用）；
  - 保留 D-316 内层显式几何：`innerHeight = Math.max(1, height - 2)`、`height / minHeight / lineHeight` 全部等于 `innerHeight`、`display:block / width:100% / flex:1 1 0% / minWidth:0 / padding:0 / margin:0 / boxSizing:border-box`，外壳 `display:flex / flexDirection:row / alignItems:center / height / borderRadius / border / backgroundColor / paddingX / paddingY:0 / boxSizing:border-box / overflow:hidden`；
  - 仍复用成熟 `@/components/ui/input` 的 `Input`（`FramedInput` 仅样式适配层），不下自绘原生输入；
  - 受控 / 键盘避让纪律不变：`value` 永远下发、`flushSync`、条件 `focus`、`adjustPosition={false}`、`cursorSpacing={24}`、`kb.reveal('#seq-inline-input')` / `kb.reveal('#seq-quick-input')`、`onBlur` 复位。
- **L3 边界**：
  - `ui/input` 本轮零改动；不传 `alwaysEmbed` 的其他调用方（筛选头、资料库搜索、记忆标题等）行为不变；
  - 不改识别页其它滚动锚点与手势（`scrollTop={kb.scrollTop}`、`onScroll={kb.onScroll}`、`edgeSwipe` 贴边滑动）；
  - 不改后端 / 库表 / DDL / 判定层 / 像素引擎 / 区域看板 / 自动分题逻辑；不宣称识别提升。

### ② 归因（不变量的约束与准据）
1. **`always-embed` 只在 iOS 生效**：微信官方 input 文档原文「强制 input 处于同层状态，默认 focus 时 input 会切到非同层状态（仅在 iOS 下生效）2.10.4 及以上」。思傅真机＝**华为 HUAWEI ALT-AL10 / HarmonyOS 系统版本 31（Android 12 架构）/ 微信 8.0.81 / 基础库 3.18.3（1094）**——Android。⇒ D-315「加回 `alwaysEmbed`」对 Android 无效；D-316「删掉 `alwaysEmbed`」自然也不会修好；两次都拿 iOS 参数当通用解，是误判。
2. **Android 原生 input 在整屏高度 `ScrollView` 内滚动时坐标错位**：根滚动容器占满整屏（`h-full` / `100%` / `100vh`）且内部有滚动（含 `kb.reveal` 受控写 `scrollTop`）时，Android 原生输入层的文字/占位图层会飘出框外、甚至叠到上方来源页图片上（社区长期 Bug，官方多年未修）。社区稳定变通：**根滚动容器高度比视口少 1px（`height: calc(100% - 1px)`）**；⛔ 改回 `100%` / `100vh` / `h-full`。
3. **框内垂直居中仍需内层显式几何**（D-316 结论成立）：内层 `height = lineHeight = 外壳高 − 2` 保证文字在 42px 内容区居中；D-317 保留，不回退。
4. **两端分工**：Android 由根 `ScrollView` 高度规避；iOS 由 `alwaysEmbed` 强制同层。两者互不冲突、各自生效。
5. **单点实现不扩散**：仍由共享 `FramedInput` 承担外壳/内层样式；识别页只加根容器高度与两处 `alwaysEmbed`。

### ③ 证据（X 条目 + 级别）
1. 微信官方 input 组件文档：`always-embed` 属性说明「（仅在 iOS 下生效）2.10.4 及以上」；
2. 真机调试面板实读：HUAWEI-ALT-AL10 / 运行系统 31 / 微信版本 8.0.81 / 基础库版本 3.18.3 [1094] / 连接方式 4G / 服务状态正常；
3. 截图实证：题号提取框占位与输入文字落在框外/上沿，同一段文字叠到上方来源页图片上（上传 2026.12.24.2 后复测）；
4. D-316 实施后 `alwaysEmbed` 已删除、显式几何已加，故障依旧 ⇒ 排除「显式几何不足」与「alwaysEmbed 缺失」为 Android 真因；
5. 社区长期 Bug 与变通：Android 原生 input 置于整屏高度 `scroll-view` 内滚动错位，根容器 `height: calc(100% - 1px)` / `99.9vh` 等规避有效；
6. 代码：`src/pages/recognize/index.tsx` 根 `<ScrollView id="recognize-scroll">` 原为 `className={`h-full bg-background ${fontClass}`}`（整屏高度）。

### ④ 算子（T / D / X）
- **T（共享输入与页面容器）**：
  - `framed-input.tsx`：恢复 `alwaysEmbed?: boolean`（prop 注释写明仅 iOS 生效、Android 无效/另由根 ScrollView 规避）；解构 `alwaysEmbed`；`<Input {...(alwaysEmbed ? { alwaysEmbed: true } : {})} …>`；`shellStyle` / `inputStyle` / `innerHeight` 等 D-316 显式几何原样保留；头注释改写为 D-175/D-305/D-307/D-315/D-316 + **D-317 定论**（Android 真因＝根 ScrollView 整屏高度，⛔ 改回 h-full/100vh）。
  - `recognize/index.tsx` 根 `<ScrollView id="recognize-scroll">`：`className` 去掉 `h-full`（仅 `bg-background ${fontClass}`），加 `style={{ height: 'calc(100% - 1px)' }}`；上方注释记 D-317 实证与禁令。
- **D（调用方）**：
  - 识别页两处 `<FramedInput>`（`#seq-inline-input` 高 44、`#seq-quick-input` 高 36）均加 `alwaysEmbed`；注释改记 D-317（alwaysEmbed 仅 iOS；Android 真因由本页根 ScrollView `calc(100% - 1px)` 规避；框内几何仍由内层显式 height/lineHeight 定死）。
  - 活文档：`GK-SRS-03` 升 **v3.13**（2026-12-24，追加 v3.13 版本历史行）；说明书 md+html 版本行前置 D-317 说明（`manual:sync` / `manual:check` 通过）。
- **X（门禁与文档）**：新增 `M228`（A1 FramedInput alwaysEmbed 可选 + 显式几何保留 / A2 识别页根 ScrollView `calc(100% - 1px)` 去 `h-full` / A3 两处 alwaysEmbed + 受控避让纪律 + D-315 不回退 / B1 旧门禁同步 / C1 文档闭环）；修订 `M226 A2/A3`、`M227 A2/B1/C1`（版本改 v3.13）、`M53 A13`、`M60 A1`、`M128 A4`、`M216 A4`、`M218 A2`；文档：P-156 / 台账 `## D-317` / 报告 / 规则 04 / MEMORY / 当日日志 `2026-12-24.md`。

### ⑤ falsifier（何时算这轮改动错）
1. 识别页根 `ScrollView` 又出现 `h-full` / `height: 100%` / `100vh`（Android 错位会复发）；
2. `FramedInput` 未恢复 `alwaysEmbed` 可选项或调用方未对两处输入下发（iOS 同层保护缺失）；
3. `alwaysEmbed` 在 `FramedInput` 中无条件下发（`alwaysEmbed` 非 true 时也带出属性）；
4. D-316 内层显式几何或 D-315 受控/避让纪律回退（`height ≠ lineHeight ≠ 外壳高−2`、缺 `flushSync`/条件 `focus`/`kb.reveal`）；
5. 真机（华为 ALT-AL10 / Android 12）复测占位或输入文字仍不在框内（本轮未真机，需下一轮真机确认）；
6. `M228` 或任一受影响旧门禁失败；文档闭环缺失。

### ⑥ 验收断言（`M228` + 旧门禁）
- **A1**：`FramedInput` 含 `alwaysEmbed?: boolean`（注释含 iOS/Android）、`{...(alwaysEmbed ? { alwaysEmbed: true } : {})}`、`innerHeight = Math.max(1, height - 2)`、`height/minHeight/lineHeight: \`${innerHeight}px\``、`display:'block' / width:'100%' / flex:'1 1 0%' / minWidth:0`、`padding:0 / margin:0 / boxSizing:'border-box'`、壳 `display:'flex' / flexDirection:'row' / alignItems:'center'`、`focus ? { focus: true } : {}`、复用 `ui/input` 的 `Input`。
- **A2**：根 `ScrollView#recognize-scroll` 含 `style={{ height: 'calc(100% - 1px)' }}`、className 不含 `h-full`/`h-screen`、不含 `height: '100%'`/`100vh`、上方注释含 D-317 与 ⛔ 改回 h-full、保留 `scrollTop/onScroll/edgeSwipe`。
- **A3**：两处 `<FramedInput>` 均含 `alwaysEmbed`（`#seq-inline-input` 在题号提取卡片内、`#seq-quick-input` 高 36）；条件 `focus`、`adjustPosition={false}`、`cursorSpacing={24}`、`value={seqInput}`、`onInput={handleSeqInput}`、`flushSync`、`kb.reveal`、`onBlur` 复位、回车定位全保留；D-315 定位即标注/`#split-region-board`/`splitQuestionsRef`/`!handleSeqApply` 不回退。
- **B1**：`M53`、`M60`、`M128`、`M216`、`M218`、`M226`、`M227` 均同步 D-317 并重新锁 `alwaysEmbed` 下发；`M227 C1` 改断 `GK-SRS-03` v3.13。
- **C1**：P-156 六栏 / 台账 D-317 / 报告（含真机型号、未真机）/ 规则 04 / MEMORY / 当日日志 / `GK-SRS-03` v3.13 与版本历史行 / 说明书 md+html 含 D-317 且无「题答分传」。

---

## 二、实施结果（实施后回填）
- 详见报告 `docs/reports/D-317-题号输入框安卓错位根因ScrollView高度-20261224.md`。
