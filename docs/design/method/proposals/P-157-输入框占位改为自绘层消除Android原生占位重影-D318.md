# P-157 输入框占位改为自绘层：消除 Android 原生 placeholder 重影（D-318）

提案号：P-157
状态：已实施（D-318，2026-12-24）
触发：思傅 2026-12-24 13:14 反馈（附华为 ALT-AL10 真机截图）：题号提取框输入文字已能显示在框内，但聚焦后输入框**下方**还会残留一份相同的占位提示「输入题号：如 3,5,8-12 或分节 一6,二5」，输入文字后也不消失（框内还有另一份正常占位，输入时会正常消失）。
日期：2026-12-24
关联决策：D-318（承接 D-317 根 ScrollView `calc(100% - 1px)` 与 D-316 内层显式几何；去掉原生 placeholder 渲染）
关联缺口：无迁移 / DDL / 接口路径 / 库表变化；无判定层 / 像素引擎 / 后端改动；`ui/input` 默认行为不变（仍保留原生 placeholder 给其他调用方）
关联：`src/components/ui/framed-input.tsx`、`GK-SRS-03` v3.14、说明书 md+html、`M229`、`M227`、`M228`

---

## 一、判据与验收断语

### ① 判据（L1 / L2 / L3）
- **L1 用户可见**：
  - 题号提取框（`#seq-inline-input`）与序号快选框（`#seq-quick-input`）聚焦后，**占位提示只出现一份**且随输入框本身滚动/定位；
  - 不再出现框下方残留的旧占位文字；输入文字后占位立即消失，框内不重影。
- **L2 实现**：
  - `FramedInput` **不再向原生 `Input` 传 `placeholder` / `placeholderClass`**（原生系统占位层在 Android 滚动后无法清残影）；
  - 由 `FramedInput` 在 WebView 层自绘占位层：`!value && placeholder` 时渲染 `<Text>`（`placeholderClass || 'text-muted-foreground'`、`fontSize`、`lineHeight = 内容区高`、左右内边距 `paddingX + 1`、上下 `top: 1`、`height: innerHeight`、单行省略 `whiteSpace/overflow/textOverflow`、`pointer-events-none`）；外层容器 `position: 'relative'`；
  - 保留 D-317：识别页根 `<ScrollView id="recognize-scroll">` `height: calc(100% - 1px)`、两处 `alwaysEmbed`（仅 iOS）；保留 D-316 内层显式几何与 D-315 复用 `ui/input`、定位即标注。
- **L3 边界**：
  - `ui/input` 不改；其他直接用 `ui/input` 的页面（资料库搜索、记忆标题等）保持原生 placeholder；
  - 各 `FramedInput` 调用点（识别页两处、筛选头 `filter-header`、重命名弹窗、批量重命名弹窗）的 `placeholder` 文案与 `placeholderClass` 原样保留；
  - 不改后端 / 库表 / DDL / 判定层 / 像素引擎 / 区域看板 / 自动分题逻辑；不宣称识别提升。

### ② 归因（不变量的约束与准据）
1. **同一占位出现两份**：D-317 后 Android 原生 input 的主文字层已随根 ScrollView 高度修复落到框内，但**原生 placeholder 是独立的系统图层**；聚焦触发 `kb.reveal` 受控写 `scrollTop` 时，旧坐标处的占位残影不被清除（框下方剩一份、打字也不消失），框内同时还有正常占位（覆盖/被替换）⇒ 视觉上两份同文。
2. **原生 placeholder 不可控**：`always-embed` 仅 iOS；Android 下无法强制原生层同层刷新，清不掉残影 ⇒ 唯一稳妥解是不把占位交给原生层（**不再传 `placeholder` 给原生 `Input`**），占位改由 WebView 层自绘，随布局滚动、随 `value` 受控消失。
3. **框内几何不变量**：自绘占位必须与内层输入同字号、同内容区高行高、同左右内边距（`paddingX + 1px` 边框）、同垂直位置（`top: 1`、`height: innerHeight`），否则占位与文字会错位。
4. **其他调用点不退化**：`FramedInput` 的 props 与默认外观不变；`filter-header` 传 `paddingX={0}`、`height={34}`、`fontSize={14}` 时自绘占位按同一几何公式对齐。

### ③ 证据（X 条目 + 级别）
1. 思傅 2026-12-24 13:14 真机截图（华为 ALT-AL10 / Android 12 / 微信 8.0.81 / 基础库 3.18.3）：框内已显示输入文字，框下方红框处残留整行占位「输入题号：如 3,5,8-12 或分节 一6,二5」；
2. 思傅口述：光标置入即出现框下方占位，框内另有一份相同占位（输入时正常消失），框下方那份输入后也不消失；
3. `src/components/ui/framed-input.tsx` D-317 版仍把 `placeholder={placeholder}`、`placeholderClass={placeholderClass}` 透传给原生 `Input`；
4. D-317 根因链（Android 原生图层不随受控 `scrollTop` 刷新）与 D-175 既有记录一致 ⇒ 原生占位残影是同一类图层问题。

### ④ 算子（T / D / X）
- **T（共享输入适配层）**：`framed-input.tsx`：引入 `Text`；外层 `View` 改 `style={{ position: 'relative', ...style }}`；`<Input>` 删除 `placeholder` / `placeholderClass` 透传；`!value && placeholder` 时渲染自绘占位 `View`（`absolute pointer-events-none flex flex-row items-center`，`left: paddingX + 1`、`right: paddingX + 1`、`top: 1`、`height: innerHeight`、`overflow: 'hidden'`）+ `Text`（`placeholderClass || 'text-muted-foreground'`、`fontSize`、`lineHeight: `${innerHeight}px``、单行省略）；头注释增 D-318 定论（⛔ 再把 placeholder 传回原生 Input）。
- **D（调用方）**：无代码改动；识别页两处框的 `placeholder` / `placeholderClass` 文案保持不变；活文档 `GK-SRS-03` 升 v3.14、说明书 md+html 版本行前置 D-318。
- **X（门禁与文档）**：新增 `M229`（A1 自绘占位层与原生不传 placeholder / A2 调用点占位文案保留 / A3 D-317·D-316·D-315 不回退 / B1 旧门禁同步 / C1 文档闭环）；修订 `M227 C1`、`M228 C1` 的 GK-SRS-03 版本断言为 v3.14 并记 D-318；文档：P-157 / 台账 `## D-318` / 报告 / 规则 04 / MEMORY / 当日日志 `2026-12-24.md`。

### ⑤ falsifier（何时算这轮改动错）
1. `FramedInput` 仍向原生 `Input` 传 `placeholder` / `placeholderClass`（Android 残影会复发）；
2. 自绘占位层缺少 `!value && placeholder` 条件（有字仍显示占位）或缺少 `pointer-events-none`（挡住点击/聚焦）；
3. 占位几何与框内输入不一致（`left/right≠paddingX+1`、`top≠1`、`height/lineHeight≠innerHeight`）；
4. 调用点占位文案/`placeholderClass` 丢失；`filter-header` 等既有调用外观异常；
5. D-317（根 `calc(100% - 1px)` / 两处 `alwaysEmbed`）或 D-316/D-315 任一不变量回退；
6. `M229` 或受影响旧门禁失败；真机复测仍有框下占位残影（本轮未真机）。

### ⑥ 验收断言（`M229` + 旧门禁）
- **A1**：`FramedInput` 的 `<Input …>` 不含 `placeholder={placeholder}` / `placeholderClass={placeholderClass}`；含 `!value && placeholder`、`<Text`、`placeholderClass || 'text-muted-foreground'`、`position: 'relative'`、`left: paddingX + 1`、`right: paddingX + 1`、`top: 1`、`height: innerHeight`、`lineHeight: `${innerHeight}px``、`fontSize`、`whiteSpace: 'nowrap'`、`overflow: 'hidden'`、`textOverflow: 'ellipsis'`、`pointer-events-none`；头注释记 D-318 与 ⛔。
- **A2**：识别页两处占位文案保留（`输入题号：如 3,5,8-12 或分节 一6,二5`、`如 3,5,8-12`）且 `placeholderClass="text-muted-foreground"`；`filter-header` 仍传 `placeholder={placeholder}`；重命名/批量重命名弹窗占位仍在。
- **A3**：识别页根 ScrollView `height: 'calc(100% - 1px)'` + 无 `h-full`；两处 `alwaysEmbed`；FramedInput `innerHeight`/显式几何/`alwaysEmbed?: boolean` 保留；`ui/input` 未改默认原生 placeholder 行为（仍含 `placeholderClass="text-muted-foreground"` 与 `{...props}`）。
- **B1**：`M227`、`M228` 同步 D-318 且 GK-SRS-03 断言为 v3.14。
- **C1**：P-157 六栏 / 台账 D-318 / 报告（含真机型号、未真机）/ 规则 04 / MEMORY / 当日日志 / `GK-SRS-03` v3.14 与版本历史行 / 说明书 md+html 含 D-318 且无「题答分传」。

---

## 二、实施结果（实施后回填）
- 详见报告 `docs/reports/D-318-输入框占位重影修复自绘占位层-20261224.md`。
