# P-110 汇总漏题兜底与 Word 答案 LaTeX 可读化（D-269）

提案号：P-110
状态：已实施
日期：2026-12-17
关联决策：D-269
关联缺口：无（导出链路缺陷修复，不涉及学习行为/排程）
关联：M183 / D-155（摘图定档）/ D-089（LaTeX 可读化）/ P-036（汇总导出）

## 一、背景与问题

思傅 2026-12-17 反馈，复习本加入 10 道数学题后：

1. 汇总生成 PDF 只出现 **8 道题**（缺 2 道）；
2. 导出 Word（含答案）也只有 8 道题，但文末/中间**多出一条没有题面的「答案」**；
3. Word 答案里出现 `\sqrt{13}`、`\frac{-3±\sqrt{5}}{2}` 这类 **LaTeX 存储码**，不是可读符号（家长看不懂）。

从生产 `documents` 取到本次两份产物（`数学 · 10题 · 2026-12-17`，PDF 11:09 / DOCX 11:11），
`meta.source_ids` 正好 10 条；逐条查 `timeline_items.content`，其中两条：
`2e5fd3a0…`、`cac6e4f6…` 的 `figure_mode='none'`、`question=''`，
但 `question_images` 各 1 张题面图、`answer` 有值（`-1或½` / `\frac{-3±\sqrt{5}}{2}`）。

## 二、根因

### 2.1 PDF/Word 漏 2 题 + 多出一条答案

- `resolveFigureMode()`（`server/src/shared/question-figure-mode.ts`）：
  `figure_mode='none'` 显式档 ⇒ `withStem=true / withWhole=false`；
- `PdfService.fetchImages()`（`server/src/pdf/pdf.service.ts`）：
  `if (decision.withStem && stem)` —— 这两条 `question` 为空串 ⇒ 不产题干单元；
  `if (decision.withWhole)` —— false ⇒ 不产题面图单元；
  ⇒ **本题 0 个题面单元**（整条从 PDF/Word 消失）；
- 但同一条的 `if (includeAnswers)` 分支**仍照常把答案块推入** ⇒ Word 出现
  8 道题的图片 + 两条没有题面的「答案：」文本块（其中一条即 `-1或½`、一条即
  `\frac{-3±\sqrt{5}}{2}`），与「只有 8 道题，最后多出一道答案」完全对应。
- PDF 是练习卷（`include_answers=false`），无答案块 ⇒ 只呈现 8 个题块（第 1–8 题，
  缺了第 5、10 条源题）。

### 2.2 Word 答案 LaTeX 存储码

- `PdfService.combineIntoDocx()` 的文本块写入直接使用 `b.lines` 原串；
  而 PDF 的 `renderTextPng()` 以及 `DocumentService.textParagraphs()` 都先调用
  `latexToReadable()`。三条链中唯独「复习本勾选 → 汇总 → Word」这条漏了转换，
  库存 LaTeX 源码原样写进 `TextRun`。

## 三、修复方案（D-269）

1. **`server/src/shared/question-figure-mode.ts`（定档兜底，PDF/DOCX 同源）**
   - 新增 `rescueWhole = mode === 'none' && question.trim() === '' && wholeKeys.length > 0`；
   - `resolved = rescueWhole ? 'whole' : mode`，`withStem/withWhole` 按 `resolved` 派生；
   - 有题干的 `none` 仍是纯文字（不误伤 M114 四档判定）；无题干无图仍 `none`。
2. **`server/src/pdf/pdf.service.ts`**
   - `combineIntoDocx()` 文本块：`heading` 与每行 `b.lines` 先 `latexToReadable()`，
     再按 `\n` 切段（与 `renderTextPng`/`textParagraphs` 同口径；行间公式展开不断行）；
   - `fetchImages()`：进入每题循环记 `unitStart = units.length`；`includeAnswers` 分支开头
     `if (units.length === unitStart) continue` —— 题面 0 单元时不再发孤儿子答案。
3. **`server/src/document/document.service.ts`**
   - 无需改动：`textParagraphs` 早已 `latexToReadable` 后按行切分；且通过共用
     `resolveFigureMode` 自动享受兜底。
4. **数据**：不改库中两条记录（`figure_mode` 保持原值），由读侧出口兜底；
   避免为 2 条历史记录做生产 DML。

## 四、六栏归因单

### ① 判据（L1 / L2 / L3）

- L1 界面：10 道勾题汇总出的 PDF/Word 必须 10 道题；Word 答案显示 `√13 / (-3±√5)/2` 而不是 `\sqrt{13} / \frac…`；不再出现无题面答案。
- L2 代码：`resolveFigureMode` 对 `none+空题干+有整题图` 返回 `whole`；`combineIntoDocx` 文本过 `latexToReadable`；`fetchImages` 题面 0 单元不得推答案。
- L3 数据：`timeline_items.content` 10 条 id 全量进入 `fetchImages` 题面单元（10/10），答案块数与有答案题一致。

### ② 归因（不变量 / 约束 / 准则）

- 不变量：任何有题面图源的题，导出不得零题面单元；答案块必须挂在同一题的题面单元之后。
- 约束：库存的是 LaTeX 源码，任何呈现层（前端视图 / PDF 位图 / Word 段落）必须经 `latexToReadable`。
- 准则：单一判定源 `resolveFigureMode`，不在 PDF/DOCX 各自打补丁。

### ③ 证据（20b 条目 + 级别）

- 生产 `documents`（2 条 `数学 · 10题`）+ `timeline_items` 逐条字段（2 条 `none/空/有图/有答案`）；
- 解包用户 Word：14 张图（8 题 10 张题面图 + b410 2 张答案图 + b900 2 张答案附件）、
  文本 5 个答案（其中 2 个无题面）；PDF 渲染 7 页 8 个题块（第 1–8 题）。
  级别：实物复现 + 源码走查。

### ④ 算子（T / D / X）

- D（实现）：`resolveFigureMode` 兜底 + `combineIntoDocx` LaTeX 可读化 + 孤儿子答案守卫。
- T（新断言）：M183（A1/A2/B1–B2/C1）。
- X：不改库数据、不改前端、不改后端 API 契约与标题口径。

### ⑤ falsifier

- 对同一份 10 条 source_ids 重新合成：若 PDF 日志仍非「10 题」、或 Word 题面图非 10 张、
  或存在「答案：」前无题面图、或文本仍含 `\sqrt`/`\frac`，则本方案被证伪。

### ⑥ 验收断言

- M183 全条通过；M114/M68/M56/M75/M150 等既有导出/定档模块不回归；
  `pnpm preset:check`、`method-gates` 3 门通过；
- 本地端到端（`local_e2e.cjs`）：10 题输入 → `question units: 10`、PDF 日志「10 题」、
  Word 10 图且每个「答案：」紧跟题面图、文本 `√13 / (-3±√5)/2 / -1或½`、无 LaTeX 存储码；
  孤儿子答案用例返回 400（无素材）。
- 🚫 未真机复验前不宣称已修复上线；未 push。
