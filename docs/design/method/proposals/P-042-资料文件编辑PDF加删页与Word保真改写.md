# P-042 · 资料文件编辑：PDF 加/删页 + Word 保真改写（L2 内容编辑行为）

> 提案号：P-042 ｜ 状态：已实施 ｜ 日期：2026-11-21 ｜ 关联决策：D-122 ｜ 关联缺口：C-资源（资料二次编辑的时间成本）
> **思傅 2026-11-21 第二轮拍板**：① 覆盖原文件（旧对象 GC 回收）② Word 用段落+图片分栏列表 ③ 文字复制粒度原选「段落内选区」→ **触发平台硬障碍，见 §4 决策 3 修正** ④ 导出产物 `documents` 也纳入写回。
> 🔴 本提案新增**内容写回链路**（解析→改写→替换 file_key→旧对象回收），属 L2 行为改动，不改判定层／排程／`mastered`／`in_review_book`／数据库结构（不加列）。
> 🔴 生效边界：本提案评审通过前不动任何业务代码。当前工作树仅有依赖探测（`server/package.json` + jszip ^3.10.2 + lock），若提案否决须一并移除。

## 1. 触发与三项拍板（思傅 2026-11-21 13:0x）

思傅要求：给资料库文件增加添加/删除功能——向 PDF/Word 添加/删除图片，Word 支持复制/粘贴文字与图片。方案汇报并给出可行性判断后逐题拍板：

- **① 范围＝PDF + Word OOXML 保真**：不走"抽取后重建"（会丢样式），直接改写 docx 内部 XML 以保真；工作量与回归风险最大，思傅知情选择。
- **② 复制/粘贴＝应用内自建剪贴板**：因微信读不到系统剪贴板、无富文本组件，采用应用内暂存"复制段落/图片→粘贴为纯文本+图片块"，非所见即所得富文本。
- **③ PDF 加图＝追加末尾 + 可拖拽调序**：复用 D-063 选图→排序→调序交互，不做到"指定页之间插入"。

## 2. OPS-22 六栏评审（L2 变更程序）

### ① 判据（L1 / L2 / L3）
L2 采纳层：让资料库里的存量文件可被二次编辑（加/删图、改字），减少"发现资料要补一张图就得整份重传"的重复劳动。这是**功能可达性 + 编辑保真**，不改善延迟下的提取成功率，不新增任何学习判据；不宣称学习效果。

### ② 归因（不变量 / 约束 / 准则）
**不变量**：判定层、排程、`mastered`/`in_review_book` 口径、数据库结构（不加列）、复习本/汇总导出口径全部不动。**约束**：无 RLS⇒查询与写回必 `.eq('user_id', …)`；`stripNul()` 过滤 U+0000；存储 key 只 ASCII、内容寻址无 owner 列（D-063 归属边界声明）；媒体读必须 `res.sendFile`；`ui:check` V3 不得新增 text-xs；编辑态文字编辑沿用 `ui/Textarea` + 光标庇护所（`use-caret`），打字只写 ref。

### ③ 证据（20b 条目 + 级别）
能力边界均为**工程事实**，级别 **C（可直接观测）**：
- PDF：`pdf-lib@1.17.1` 已在用，但全仓零 `PDFDocument.load`（只有 `create→addPage→save`，`one-image-per-page.ts:21/45/55`）；load→copyPages/removePage→save 属新写。
- Word：`docx@9.7.1` 是生成库无 load API（`document.service.ts:453-475`）；解析仅 `ocr.service.ts:595` 取纯文本；改写须新写 zip+XML 操作。zip 依赖探测：`jszip@3.10.2` 已装到 server 且往返测试通过（H1 见验证节）。
- 剪贴板：全仓只有 `setClipboardData` 写入，零 `getClipboardData`；`wrongq-ocr-panel.tsx:7-13` 明文记载平台约束；无富文本组件，`answer-editor.tsx:807-832` 用原生 textarea + 光标庇护所。
- 写回：`library.service.update():422-474` 不接受 file_key/size_bytes/thumb_key，须新增专用方法。

### ④ 算子（T / D / X）
**D 降维**：按 20a §5.1 三问——Q1 量级：编辑效率无学习效应量证据 → 不作学习干预；Q2 覆盖：家长主用（资料二次编辑）覆盖；Q3 可测：XML 节点增删/key 替换/页序可机检，但"编辑更好用"不可量化 → **D 降维**：只做"功能可达且保真"的工程改进，**不宣称学习效果、不做学习指标**。

### ⑤ falsifier
机制可观测：① PDF 加图后页数 +1、删图后 -1，页序可核；② Word 加/删图后 `word/document.xml` 的 `w:drawing` 节点数变化、原有样式节点保留（保真断言）；③ 应用内复制段落/图片→粘贴后出现对应块；④ 写回后 `library_docs.file_key` 更新且旧对象延后回收；⑤ `ui:check`/`tsc`/`lint`/`method`/`build` 全绿、新增 verify 模块全绿、M51/M84-M87 回归全绿。任一不满足即回退对应改动。不使用命中率/正确率等效果宣称。

### ⑥ 验收断言
- 新增 verify 模块（编号顺延 M88）：PDF 页增删、Word OOXML 保真改写、剪贴板状态机、写回隔离（user_id + 行数校验）、判定层未动。
- 全门禁全绿；真机待验（思傅）：PDF 加图/删图后文件可打开且顺序对、Word 加删图后样式未丢、文字复制粘贴可用。
- 🔴 明确不做：页内图片识别后定点删除（只做页级增删）、所见即所得富文本、系统剪贴板图文、doc↔pdf 运行期互转。

## 3. 技术架构（待评审）

### 3.1 PDF 加/删页
- 后端新端点 `POST /api/library/pdf/edit`：入参 `{ doc_id, op: 'append'|'remove', keys?: string[], page_indexes?: number[] }`。
- 服务：`storage.readObject(原 file_key)` → `PDFDocument.load()` → append 用 `one-image-per-page` 绘制新页追加 / remove 用 `removePage()` → `save()` → `uploadBuffer()` 新 key → `library.updateFile()` 替换 file_key/size_bytes → 旧 key 延后回收。
- 校验：doc 属于本人；keys 格式白名单（`purpose=temp`）；页数上限；操作后页数 > 0。

### 3.2 Word 保真改写（OOXML）
- 后端新端点 `POST /api/library/docx/edit`：入参 `{ doc_id, ops: [...] }`，ops 支持 `add_image`(temp key)、`remove_image`(图片 id)、`replace_text`(段落 id + 新文本)、`add_text`、`paste_block`。
- 服务：`jszip.loadAsync(原 docx)` → 读 `word/document.xml`、`word/_rels/document.xml.rels`、`[Content_Types].xml` → 定点增删 `w:drawing`/`w:t` 节点（正则/DOM 最小改动，保留其余 XML 原样＝保真）→ media 增删 + rels 同步 → `generateAsync()` → `uploadBuffer()` → `updateFile()`。
- 图片 id 来源：解析时给每张 `w:drawing` 生成稳定序号（如 rId + 出现序），供前端勾选删除。
- 解析端点 `GET /api/library/docx/structure`：返回 `{ paragraphs: [{id, text}], images: [{id, embedUrl}] }` 供前端渲染编辑界面。

### 3.3 应用内剪贴板
- 前端模块级 store（`src/lib/doc-clipboard.ts`）：`{ kind: 'text'|'image', payload }`，单槽（最新覆盖），编辑会话内有效。
- 编辑界面：段落列表（`ui/Textarea` + 光标庇护所，打字写 ref）+ 图片列表（缩略图 + 删除）+ 工具条（复制/粘贴/加图）。图片来源复用 `chooseMedia` + `purpose=temp` 上传 + `ImageEditor` 裁剪。

### 3.4 写回与旧对象回收
- `library.service.ts` 新增 `updateFile(userId, id, { file_key, size_bytes, thumb_key? })`：`.eq('user_id') + .eq('id') + .is('deleted_at', null) + .select('id')` 校行数。
- 旧对象：编辑成功后不立即删（避免失败不可回退），登记临时 key 由既有孤儿 GC 回收（沿用 D-063 口径），本轮不新建回收表。

## 4. 仍需思傅拍板的架构决策（设计决策不代做）

1. **写回策略**：A. 覆盖原文件（原地编辑，旧对象 GC 回收，**推荐**）／B. 另存为新文件（原件保留，资料库多一条"编辑版"）。
2. **Word 编辑界面形态**：A. 段落+图片分栏列表（纯文本块+图片块，非所见即所得，**推荐**）／B. 单一长文本框（图片以占位符标记，实现简单但易错）。
3. **文字复制粘贴粒度**：思傅原选 B「段落内选区」。🔴 **平台硬障碍（调研后确认）**：微信小程序原生 textarea 只暴露单一光标位置（`use-caret.ts` 靠文本差值推算一个 cursor），**不提供 selectionStart/selectionEnd 选区范围给 JS**；`ide-caret-test.mjs:26` 读到的 `selectionStart` 是 IDE 模拟器的 Chromium DOM，真机不适用。⇒ "选中段落内部分文字复制"在小程序端无法可靠实现。可落地替代：① 整段落为一块复制粘贴（推荐）／② 保留光标插入点、粘贴插到光标处（能插到段落中间，但不能复制中间选中段）／③ 依赖微信系统长按粘贴（仅纯文本、读不到图文）。**待思傅在约束下重选**。
4. **失败兜底**：A. 改写失败保留原文件不动（**推荐**，fail-closed）／B. 允许强制覆盖。
5. **范围确认**：本轮只做资料库 `library_docs` 的 PDF/Word；导出产物 `documents` 表与复习本不含在内——是否认可？

## 5. 护栏

- OOXML 改写必须最小改动：只碰目标 `w:drawing`/`w:t` 节点与 rels/media，其余 XML 原样写回，禁止整份重排（会丢样式/批注）。
- 每个写回端点都要 user_id 隔离 + `.select('id')` 行数校验；key 白名单；`stripNul()`；上传/下载走 storage 服务。
- jszip 是新增运行期依赖，须进 `server/package.json` + lock；构建产物换 dist 时不能漏（memory 红线：漏文件⇒静默降级）。
- 剪贴板单槽、会话内有效，不做跨页持久化（避免隐私与状态泄漏）。
- 不碰判定层 `question-match.ts`、排程、`mastered` 口径、`documents` 表。

## 6. 验证

- verify 新增模块：页增删计数、OOXML 保真（样式节点保留 + drawing 数变化）、剪贴板状态机、写回隔离、边界未动。
- 门禁：`ui:check`/`tsc`/`lint:build`/`method:check`/`build:server`/`build:weapp` 全绿；M51/M84-M87 回归全绿。

### 6.1 纯函数实测（本轮已跑，结果留档）

**PDF（`edit-pdf.ts`，3 页基准 PDF）**：追加 3→4 ✅ ／ 删第 2 页 4→3 ✅ ／ 删除全部页被拒绝（不可删空）✅。

**Word OOXML（`ooxml-docx-edit.ts`）** — 不止测自产样本，**用 4 份真实 docx 实测**（只读原件、内存内编辑，绝不回写用户文件）：

| 样本 | 规模 | 改文字往返 | 删图往返 | 加段加图 |
|---|---|---|---|---|
| 真实用户文档（大文档） | 796KB / **4154 段 / 15.4 万字 / 8 图** | 段 4154/4154 ✅ 图 8/8 ✅ 文本生效 ✅ | 8→7 ✅ 段落全保留 ✅ | 段 +2 图 +1 ✅ |
| 真实用户文档（含图短篇） | 789KB / 18 段 / 2 图 | 18/18 ✅ 2/2 ✅ | 2→1 ✅ | 段 +2 图 +1 ✅ |
| WorkBuddy 生成（长文无图） | 22KB / 346 段 / 5912 字 | 346/346 ✅ | — | 段 +2 图 +1 ✅ |
| 项目自产样张 | 10KB / 17 段 | 17/17 ✅ | — | 段 +2 图 +1 ✅ |

> 加段加图为 **+2 段**属正确设计：`drawingXml()` 自带 `<w:p>` 包裹，图片独占一段（符合 Word 习惯，也是"追加末尾"的约定），非缺陷。
> 🔴 **已知边界（真机待验时请重点看）**：以上验证覆盖"节点数守恒 + 文字生效 + 段落保留"，**未逐一比对复杂样式（批注、页眉页脚、域代码、表格内嵌图、图文框）的逐字节保真**。四份样本含表格与多图仍解析正常，但**极端复杂 Word/WPS 文件仍建议首次编辑前先备份**（覆盖式写回不可回退，见第 4 节拍板）。

- 真机（思傅）：PDF 加/删图后打开正常且页序对、Word 样式未丢、文字/图片复制粘贴可用、失败时原文件未被破坏。
