# 复习本「我的文档」文件功能对齐资料库设计

> 编号：GK-SRS-26 ｜ 版本：v1.2 ｜ 日期：2026-12-24 ｜ 状态：已实施（D-274，P1/P2/P3 一次落地；未真机验收）；按当前实现回写 + 实施记录归附录
> 读者：产品（思傅）/ 前端 ｜ 上游：`GK-SRS-02`（交互与视觉规范）、`GK-SRS-01` §导出与资料库、`P-036`（我的文档文件夹，D-068）、`P-063 P3`（资料库批量命名，D-171）
> 下游：`src/pages/subject/index.tsx`（`view === 'docs'`）、`src/pages/library/index.tsx`、`src/components/batch-rename-dialog.tsx`、`src/components/folder-picker-sheet.tsx`（新）
> 本文只做**设计与范围裁决**，不改代码；落地时按第 10 章分期另起提案（P-NNN）并补门禁。
> 阅读约定：**正文陈述当前对齐裁决、目标界面与交互设计、文案与不做清单**；版本变更、决策来源与实施记录一律见**附录 A**，实施记录见文末（历史沿革）。共享 `folder-tree.ts` / `folder-picker-sheet.tsx` / `action-sheet.tsx` 与 M188 门禁锚点原样保留。

### 0.1 当前态口径速查（2026-12-24）

| 项 | 当前实际 |
|---|---|
| 落地状态 | `D-274 / P-115`：P1 搜索 + P2 目录树/卡片菜单/共享抽屉 + P3 批量操作一次落地，**纯前端、后端/库/迁移零改动** |
| 新增共享 | `src/lib/folder-tree.ts`（`folderPathOf`/`subtreeIds`/`childFolders`/`folderTreeRows`）、`src/components/folder-picker-sheet.tsx`、`src/components/action-sheet.tsx`；资料库改引共享、行为不变 |
| 我的文档 | P1 标题搜索（缓存 key 带 keyword、三态空态）；P2 面包屑 + 子文件夹行 + ⋯ 菜单 + 目录选择抽屉；P3 批量「移动到…/批量命名/删除选中」逐条失败不回滚 |
| 文案同步 | `help-content.ts`（export/organize）、`docs/用户使用操作说明书.md/.html`（§5.4、§7.5、Q10） |
| 开发版 | `2026.12.17.6`（1,248,207 B，角标 12-17 23:59 · d5d9d92）；**未真机验收、未 push** |
| 门禁 | 新增 `M188`（9/9）；回归 `M79`/`M99`/`M187`（`M98 C3/C6`、`M124 C2` 既存失败） |

---

## 1. 背景与目标

「复习本 → 我的文档」和「资料库」是两套**独立存储**的文件页：

| | 我的文档 | 资料库 |
|---|---|---|
| 存什么 | 汇总导出的成品（PDF / Word） | 导入的原始素材（PDF / Word / TXT / 图片） |
| 表 | `documents` / `document_folders` | `library_docs` / `library_folders` |
| 生成方式 | 汇总生成 / 单题导出自动归档 | 用户导入 / 多图合成 / 批量处理 |

两套存储**不合并、不互通**，但文件管理的动作几乎相同。现在资料库已经有一套成熟的文件操作语法（搜索、目录树、页内目录选择器、卡片 ⋯ 菜单、批量移动 / 批量命名 / 批量删除、就地「建立索引」提示等），而「我的文档」还是早期简版：

- 没有搜索框；文件夹是**平铺 badge**，没有子文件夹、面包屑、目录树；
- 「移到文件夹」用原生 `actionSheet` 一次列出全部文件夹，且**不能建子文件夹、不能移动到嵌套目录**；
- 批量操作只有「删除选中」，没有「移动到…」「批量命名」；
- 卡片 ⋯ 菜单也没有走资料库的页内选择器，删除确认文案/空态引导与资料库两套。

**目标**：把资料库那套「文件功能」作为**唯一操作语法**，对齐到「我的文档」——同样的顶栏（搜索 / 批量选择）、同样的目录树与文件夹管理、同样的卡片 ⋯ 菜单、同样的批量栏、同样的目录选择器弹层；同时**严格区分**两边的业务边界（成品不做导入/合成/建索引/改归属学科）。

**不做**：不把导出成品迁移进资料库、不合并两套文件夹表、不给成品加「内容搜索 /  OCR 索引 / 多图合成 / 批量处理」。

---

## 2. 现状盘点（as-is，按当前代码）

### 2.1 资料库已有、我的文档缺失的文件功能

| # | 能力 | 资料库（`pages/library/index.tsx`） | 我的文档（`pages/subject/index.tsx` · `view === 'docs'`） | 差距 |
|---|---|---|---|---|
| 1 | 顶部搜索框（按名称） | 有：`Input` + `keyword` + 回车/🔍/清空，进列表请求（`load({ keyword })`），无结果用 `EmptyCard` + 「清空搜索」 | **无**（接口已支持 `keyword`，未接） | 缺搜索与无结果态 |
| 2 | 文件夹层级 | 无限层级：面包屑「全部资料 › A › B」、当前目录子文件夹行、`folderTreeRows()` 树形展开、`＋新建文件夹`、`管理当前目录`、文件夹 ⋯（重命名/移动到…/删除文件夹） | **平铺**：`docFolders.map` 一排 badge + 「文件夹管理」actionSheet（仅新建/重命名/删除当前），无子文件夹/面包屑/移动文件夹 | 后端 `document_folders.parent_id`、`move()` 防成环、`remove()` 子级/文件提升到父级**已实现**，前端未用 |
| 3 | 卡片 ⋯ 菜单 | 页内 `SubjectPickerSheet`（归属学科）；其余同页弹层 | 原生 `showActionSheet`（编辑内容 / 重命名 / 移到文件夹 / 删除）；「移到文件夹」再弹**原生二级** actionSheet 选根目录或全部文件夹 | 缺目录选择器；两级原生 actionSheet 有「被微信吞」历史问题（见 P-042 注释） |
| 4 | 移动到… 选择器 | 页内底部抽屉 `folderPicker`：根目录 + `folderTreeRows(folders, excludeId)` 树形缩进、防成环、排除自身子树；批量逐条 `moveLibraryDocToFolder`，统计「已移动 N 份，M 份失败」 | 原生 actionSheet 平铺 `docFolders`，无缩进、无防成环、无失败统计 | 抽成共享组件后两页一致 |
| 5 | 批量栏 | 移动到… / 批量命名（`BatchRenameDialog` 模板 + 前三条预览）/ 删除选中 | 只有 **删除选中** | 缺移动、改名；`BatchRenameDialog` 与 `batch-name.ts` 已是通用组件，可直接复用 |
| 6 | 空态 / 无结果 | `EmptyCard`（无结果 → 「清空搜索」；空库 → 「导入文件」） | `EmptyCard`（文案固定为「去科目里点汇总生成」），无搜索 | 需补「清空搜索」与回筛选 |
| 7 | 列表分页哨兵 | 滚动加载更多 + 「还有 N 份」 + 「已经到底了」 | 一次 `pageSize: 100`，无分页 | 量小可暂不做，见 §10 P3 |
| 8 | 刷新 | 下拉/重试按钮 | 顶部「刷新」按钮（D-140）+ 重复点「我的文档」刷（D-139） | 已有，保留不动 |
| 9 | 编辑内容 | `doc-editor?source=library&kind=pdf/docx` | `doc-editor?source=document&kind=pdf/docx` | 已有，共用同页 |
| 10 | 建立索引 / 内容搜索 | 有（`reindexLibraryDoc`；`text_status` 提示 + 「建立索引」动作） | **无、不做**（`documents` 无 OCR/文字索引，搜索只能 `ilike('title')`） | 不适用 |
| 11 | 导入 / 选择图片 / 多图合成 / 批量处理 | 有（`handleUpload` 菜单、`BatchProcessSheet`、全屏排序页） | **无、不做**（成品只能由汇总导出产生） | 不适用 |
| 12 | 归属学科 | 有（`SubjectPickerSheet` + `updateLibraryDoc`） | **无、不做**（`subject_scope` 由导出时反查题目学科写死，`documents` PATCH 只支持 `title`） | 不适用（见 §3） |

### 2.2 后端已就绪的能力（零改动即可支撑对齐）

| 接口 | 能力 | 备注 |
|---|---|---|
| `GET /api/documents?type=&keyword=&subject_id=&folder_id=&page=&page_size=` | 标题 `ilike` 搜索、学科筛选（`single` 映射 `subject_id`；`mixed`/`none` 映射 `subject_scope`）、文件夹筛选（`root`→`folder_id is null`） | **只搜标题，不搜内容** |
| `PATCH /api/documents/:id { title }` | 重命名（失败可捕获，返回明确错误） | 批量改名前端逐条调用 |
| `PATCH /api/document-folders/docs/:docId { folder_id }` | 成品移入/移出文件夹 | 批量移动前端逐条调用 |
| `GET/POST/PATCH/DELETE /api/document-folders[/:id]` | 文件夹 CRUD；`POST` 带 `parent_id`；`PATCH` 支持 `name` 与 `parent_id`（防成环，`MAX_DEPTH=32`）；`DELETE` 子文件夹与成品**提升到父级**并返回 `promoted_docs`/`promoted_folders` | 层级能力早已在后端 |
| `POST /api/documents/batch-delete`、`DELETE /api/documents/:id` | 物理删除 | 保留现有确认弹窗 |

---

## 3. 对齐裁决表

> 原则：**操作语法对齐资料库，业务能力守住各自边界**。能用同一组件/同一数字口径的就共用；资料库有但成品不成立的，明确不做并在空态/文案里说清方向。

| 资料库文件功能 | 我的文档是否对齐 | 裁决 |
|---|---|---|
| 标题搜索框 | ✅ 对齐 | 加搜索框（placeholder「搜索文件名」，只搜标题，不写「或内容」）；回车/🔍/清空触发；无结果 `EmptyCard` + 「清空搜索」 |
| 无限层级文件夹（面包屑/子文件夹/新建/管理当前/⋯） | ✅ 对齐 | 用后端已有 `parent_id`：面包屑、当前目录子文件夹行、「＋新建文件夹」（带父级）、「管理当前目录」、子文件夹 ⋯（重命名/移动到…/删除文件夹） |
| 文件夹删除语义 | ✅ 对齐 | 确认文案同资料库：「『X』里的资料和子文件夹会移到上一级，不会删除文件」；成功后若删的是当前目录则回到父级；toast 可带提升数量 |
| 文件夹「移动到…」 | ✅ 对齐 | 底部抽屉，根目录 + 树形缩进，移动文件夹时排除自身子树 |
| 卡片 ⋯：重命名 / 移动到文件夹… / 删除 | ✅ 对齐 | 菜单项与顺序：`编辑内容`（仅可编辑格式）/ `重命名` / `移动到文件夹…` / `删除`；全部走页内弹层（`RenameDialog` / 抽屉 / `confirmDelete`），**不再用两级原生 actionSheet** |
| 批量栏：移动到… / 批量命名 / 删除选中 | ✅ 对齐 | 三按钮同序；批量命名复用 `BatchRenameDialog`（`src/utils/batch-name.ts` 模板）；逐条执行、部分失败如实提示不回滚 |
| 空态与错误提示 | ✅ 对齐 | 空库：`EmptyCard` + 主按钮「去汇总生成」；搜/筛无结果：「清空搜索」或「查看全部」；操作失败 toast 捕获，不静默 |
| 目录树纯函数 | ✅ 共享 | `subtreeIds` / `folderTreeRows` 从 `library/index.tsx` 提到 `src/lib/folder-tree.ts`，两页共用；禁止各写一份 |
| 目录选择器弹层 | ✅ 共享 | 从 `library/index.tsx` 内联抽屉抽为 `src/components/folder-picker-sheet.tsx`，两页共用（`kind`/`excludeId`/`onPick` 参数化，文案「把『{name}』移动到」） |
| 批量处理 / 四档编辑预览 | ❌ 不做 | 面向扫描图片；成品是已排版的 PDF/Word |
| 导入文件 / 选择图片 / 多图合成 | ❌ 不做 | 成品来源唯一是汇总导出；我的文档保留「汇总生成」入口，空态也指过去 |
| 建立索引 / 内容搜索 | ❌ 不做 | `documents` 无文字索引；搜索框口径只写「搜索文件名」；文案不得暗示能搜正文 |
| 归属学科 | ❌ 不做 | 学科由导出时源题集合自动判定（`single/mixed/none`，有 CHECK 约束）；成品不允许人工改，避免与统计口径冲突。卡片继续显示学科 badge 只读 |
| 图片缩略图 | ❌ 不做 | 成品无缩略图，保留 `FileText` 图标 + 格式标签 |
| 年级筛选 | ❌ 不做 | `documents` 无 `grade` 字段；我的文档已有学科 × 格式 × 文件夹三维筛选 |
| 「我的文档」按文件夹筛选时「新成品先落根目录」提示 | ✅ 保留 | 沿用现有提示文案（D-139/140 延伸） |

**边界声明（写进设计，避免落地走歪）**：`document_folders` 与 `library_folders`（或现有 `library` 文件夹体系）是两套表，**不共享、不迁移**；本次只对齐「文件管理动作」，不把两页合并。

---

## 4. 目标界面与交互设计

### 4.1 页面结构（`view === 'docs'`，自上而下）

```
┌ 固定顶栏 ─────────────────────────────────────────────┐
│ [科目] [我的文档]                     （SegmentedTabs，不变） │
│ 共 N 份资料 · 更新中…              [刷新] [批量选择]        │
│ [🔍 搜索文件名                   清空]                      │
│ [全部] [Word] [PDF]   （格式 SegmentedTabs，不变）          │
│ [全部学科] [语文] [数学] … [综合] [未分类]（横向滚动，不变）    │
│ 全部资料 › 期中复习 › 模拟卷        （面包屑，新）            │
│ [＋新建文件夹] [管理当前目录]                               │
│ ┌ 📁 子文件夹A                                ⋯ ┐          │
│ └ 📁 子文件夹B                                ⋯ ┘          │
│ （activeFolder 非根时）当前只看这个文件夹；新生成的成品先落在根目录…│
└────────────────────────────────────────────────────────┘
┌ 列表 ────────────────────────────────────────────────┐
│ 文件卡片（格式标签 / 标题 / 学科标签 / 时间 · 文件夹）   ⋯  │
└────────────────────────────────────────────────────────┘
[批量选择态] 底部栏：[移动到…] [批量命名] [删除选中]
```

规则：

- **顶栏控件只增不改**：`SegmentedTabs`（科目/我的文档）、格式筛选、学科筛选、刷新、批量选择全部保留；新增的搜索框与面包屑放在格式筛选之前/之后（搜索在计数行下、格式上；面包屑在学科筛选下，按 §4.1 顺序）。
- 搜索框：`value={docKeyword}`、`placeholder="搜索文件名"`、`confirmType="search"`、`onInput` 同步、`onConfirm` 触发 `loadDocs({ keyword })`；非空时显示「清空」，点清空同时重置关键词并回载。
- 搜索与现有筛选**叠加**（`type` + `subjectId` + `folderId` + `keyword` 一起传 `fetchDocuments`）。
- 任何筛选/关键词/文件夹切换都 `selDocs.clear()` 并退出选择态（避免跨视图误删，现有 D-140 规则）。
- 切换视图仍走 `switchView`（切到 docs 每次必刷、重复点刷新，D-139/140 不变）。

### 4.2 目录树、面包屑与文件夹管理

复用后端已有层级（`parent_id`，最大深度 32）：

1. **面包屑**：`全部资料`（根，`activeFolder = 'root'`） › … `folderPathOf(docFolders, activeFolder)`，点任意一级跳转；`activeFolder` 从 `'root'` 或文件夹 id 取值不变。
2. **当前目录的子文件夹行**：只列 `parent_id === (activeFolder === 'root' ? null : activeFolder)` 的文件夹（按名称 `localeCompare('zh-CN')` 排序），行样式与资料库一致（`📁` + 名称 + `⋯`）；点击进入，⋯ 弹**页内**（或单级 actionSheet 后接页内弹层）菜单：`重命名` / `移动到…` / `删除文件夹`。
3. **＋新建文件夹**：`createDocumentFolder(name, activeFolder === 'root' ? null : activeFolder)`，即在当前目录下建子文件夹（现有实现已传该参数，行为不变）。
4. **管理当前目录**：等价于当前文件夹的 ⋯ 菜单（重命名/移动到…/删除文件夹）；根目录无此按钮。
5. **删除文件夹**：确认弹窗文案与资料库一致：「『{name}』里的资料和子文件夹会移到上一级，不会删除文件」；`deleteDocumentFolder` 返回提升数量时 toast 可写「已删除文件夹（N 份资料移到上一级）」；若删的是当前浏览目录，回到其父级并重载列表；`activeFolder` 清回 `'root'` 仅当找不到父级时。
6. **空文件夹**：当前目录没有子文件夹也没有文件时，`EmptyCard` 文案区分「这个文件夹还是空的」，动作「去汇总生成」/「回全部资料」；根目录空态沿用现有文案。
7. **文件夹平铺 badge 移除**：用面包屑 + 子文件夹行 + 目录选择器替代；不再把全部文件夹横排成 badge（层级深了以后平铺不可读）。

### 4.3 文件卡片与「⋯」菜单

- 卡片结构保持不变（表格格式标签、标题、学科标签、时间、所在文件夹、⋯ 按钮）；长按/多选态点击 = 勾选。
- `handleDocMore(d)` 菜单项与顺序对齐资料库：

| 项 | 条件 | 行为 |
|---|---|---|
| 编辑内容 | `editable`（`isPdfFile(mime/type)` 或 `mime.includes('word')` 或 `/\.docx?$/i.test(title)`） | 跳 `doc-editor?source=document&doc_id=&kind=pdf\|docx&name=`（不变） |
| 重命名 | 总是 | 页内 `RenameDialog`（`title="重命名资料"`，`initialValue={d.title}`） |
| 移动到文件夹… | 总是 | 打开共享 `FolderPickerSheet`（见 §4.4） |
| 删除 | 总是 | `confirmDelete(1, '份资料', { labels: [d.title] })` → `deleteDocument(d.id)` |

- **禁止**：一级 `showActionSheet` 回调里再接原生 `showActionSheet`（历史「点了没反应」根因，见 P-042/D-068 注释）；选择器、重命名、确认删除全为页内组件。
- 删除/移动/重命名成功后 `loadDocs({ silent: true })`，并按需 `loadDocFolders()`（移动/文件夹变更后）。

### 4.4 「移动到…」目录选择器（共享抽屉）

抽自资料库 `folderPicker`（`src/components/folder-picker-sheet.tsx`）：

- 入参：`visible`、`title`（「把『{name}』移动到」）、`folders`、`excludeId`（移动文件夹时为该文件夹自身，用于排除自身子树）、`onPick(folderId | null)`、`onCancel`；可选 `busy`。
- 内容：`📁 根目录（未归类）` → `folderTreeRows(folders, excludeId)`（按 `depth` 缩进 `depth * 16`）→ 底部「取消」；整页遮罩点击关闭，抽屉内 `stopPropagation`；底部 `paddingBottom` 加安全区（沿用 D-144）。
- 我的文档调用：`kind: 'doc' → moveDocumentToFolder(docId, folderId)`；`kind: 'folder' → moveDocumentFolder(folderId, parentId)`；`kind: 'batch' → 逐条 moveDocumentToFolder`（见 §4.5）。成功后 `loadDocFolders()` + `loadDocs({ silent: true })`；失败统一 toast 捕获（`移动失败：{msg}`），不静默。
- 抽屉不含「目标就是当前所在文件夹」的禁用态也可（幂等 PATCH）；但应排除自身子树，避免成环（前端 `folderTreeRows` 排除 + 后端 `move` 二次拒绝）。

### 4.5 批量操作栏（对齐资料库三按钮）

选择态底部 `BottomActionBar`（顺序与图标对应资料库）：

| 按钮 | 图标/样式 | 行为 |
|---|---|---|
| 移动到… | `FolderInput` 主色 | 打开 `FolderPickerSheet`（`kind: 'batch'`，名称「选中的 N 份」）；逐条 `moveDocumentToFolder`，统计 `ok/fail`；结束 `selDocs.exit()` + `loadDocs({ silent: true })`；toast：`已移动 N 份` / `已移动 N 份，M 份失败`（不回滚已成功项） |
| 批量命名 | `Pencil` | 打开 `BatchRenameDialog`，`items = 选中文档.map(d => ({ name: d.title, subjectName: docSubjectLabel(d) \|\| '未分类' }))`；回调里逐条 `renameDocument(id, name)`，统计成功/失败，toast 如实；全部完成后 `selDocs.exit()` + `loadDocs({ silent: true })` |
| 删除选中 | `Trash2` 危险色 | 沿用 `handleDocsBatchDelete`（`confirmDelete` 带名称清单 → `batchDeleteDocuments`） |

细节：

- `BatchRenameDialog` 的模板沿用资料库同一份（`DEFAULT_BATCH_TEMPLATE`、`{日期}/{序号}/{科目}/{原名}`），成品标题通常不含扩展名、`buildBatchNames` 对无扩展名同样成立；改名结果写回 `title`，**不**追加 `.pdf/.docx`（打开方式由 `mime_type`/`type` 判定，不依赖后缀）。
- 批量命名仍要求模板含 `{序号}` 或 `{原名}`（复用 `templateKeepsUnique` 与重名检测），不另造规则。
- 顶栏 `SelectionBar` 保持「批量选择」、`onSelectAll(filteredDocs)` 不变；`selDocs.selecting` 时卡片点击 = 勾选、隐藏 ⋯。
- 批量移动/改名期间统一 `docsBusy` 防重入；按钮 `disabled={selDocs.isEmpty || docsBusy}`。

### 4.6 空态、无结果与错误

| 场景 | 标题 | 提示 | 动作 |
|---|---|---|---|
| 根目录空库（无搜索无文件夹） | 还没有导出过资料 | 同现有说明（成品只放当前微信账号；在科目里「汇总生成」或勾选题目后「选中后去汇总」） | 主按钮「去汇总生成」→ `/pages/summary/index`；次入口保留 |
| 搜索/筛选无结果（`docKeyword` 非空） | 没有匹配的资料 | 「只按文件名匹配；换个关键词，或把格式/学科/文件夹切回全部看看。」 | 主按钮「清空搜索」（清关键词并回载） |
| 文件夹为空 | 这个文件夹还是空的 | 「新生成的成品先落在根目录，把它移到这个文件夹后才在这里显示；也可以先在这里新建子文件夹。」 | 主按钮「回全部资料」 |
| 加载失败 | —（toast/页内错误） | 现有 `loadDocs` 错误处理，补可见错误提示与「刷新」按钮重试（不静默） | 刷新 |

- 空态/无结果全部用 `EmptyCard`，不复用一句话 toast；文案不进禁用词（M16）。

### 4.7 状态与刷新规则

沿用现有约定，不引新事件：

- `docKeyword` 与 `docs` 请求走 `loadDocs({ keyword, silent })`；请求序号（`loadSeqRef`）仍只让最新一次回写。
- 文件夹变更（新建/重命名/移动/删除）后 `loadDocFolders()`；跨目录操作后 `loadDocs({ silent: true })`；若当前 `activeFolder` 已不存在（被删且无父级）回 `'root'`。
- `useDidShow`：compose 返回/编辑返回后静默刷（现有）。
- 切换视图 `switchView`：清空 `selDocs`/`sel`，docs 必刷（现有 D-139/140）。
- 不新增后端字段、不新增 localStorage 状态；搜索词不入缓存键（或按需加入 `cacheListKey('doc', {…})`——落地时以缓存隔离为准，切换关键词必须换 key，避免串列表）。

---

## 5. 数据、接口与文件改动范围（落地时）

| 文件 | 改动 |
|---|---|
| `src/lib/folder-tree.ts`（新） | `subtreeIds(folders, rootId)`、`folderTreeRows(folders, excludeId?)`（自 `library/index.tsx` 现有纯函数原样迁出，保持行为与排序 `localeCompare('zh-CN')`、深度上限 32） |
| `src/components/folder-picker-sheet.tsx`（新） | 共享目录选择抽屉（§4.4）；props 见上；样式/文案与资料库现有抽屉一致 |
| `src/pages/library/index.tsx` | 删本地 `folderTreeRows`/抽屉内联代码，改引共享 `folder-tree.ts` + `FolderPickerSheet`；**行为不变**（回归必须仍通过） |
| `src/pages/subject/index.tsx` | `view === 'docs'` 接搜索框、面包屑/子文件夹/文件夹 ⋯、页内重命名/选择器、三按钮批量栏、`BatchRenameDialog`、空态分支；删除平铺 badge 与原生两级 actionSheet 的「移到文件夹」；沿用现有 `loadDocs`/`fetchDocuments` 补 `keyword` |
| `src/services/api.ts` | 检查 `fetchDocuments` 是否已支持并传入 `keyword`（已支持）；如需补导出批量改名？**不需要**，前端逐条 `renameDocument`（复用现有函数与缓存失效） |
| 后端 | **零改动**（`documents` list 搜索、文件夹层级/移动/防成环/提升删除、移动单条、批量删除均已具备） |
| 说明文档 | `docs/用户使用操作说明书.md` §我的文档与「我的」相关段落、`src/constants/help-content.ts` 的 `export`/`organize` 主题若提到「我的文档」只可改名/移到文件夹，落地后同步补「搜索、新建子文件夹、批量移动/命名」；不写未上线能力 |

**不做**：不改 `document_folders` 与 `library` 文件夹表结构；不把成品导入资料库；不加成品内容搜索、索引、缩略图、批量处理。

---

## 6. 用户主路径（验收脚本用）

1. **找旧成品**：我的文档 → 搜索「期中」→ 回车 → 只剩标题含「期中」的 PDF/Word；清空 → 回全量；搜「不存在的词」→ 空态标题「没有匹配的资料」+「清空搜索」。
2. **整理成品**：当前文件夹 →「＋新建文件夹」建「期中复习」→ 卡片 ⋯ →「移动到文件夹…」→ 抽屉里选「期中复习」→ 列表里该文档不再出现 → 进「期中复习」能看到它、卡片时间后显示「文件夹：期中复习」。
3. **文件夹层级**：进入「期中复习」→「＋新建文件夹」建「模拟卷」→ 面包屑显示「全部资料 › 期中复习 › 模拟卷」→ 管理当前目录 →「移动到…」选择器把「模拟卷」移到根目录（自身子树不出现在选项里）；文件夹 ⋯ →「删除文件夹」确认文案说明「资料和子文件夹会移到上一级，不会删除文件」→ 删除后回到父级，文件仍在根目录。
4. **批量整理**：勾 3 份 → 底部「移动到…」→ 选文件夹 → toast「已移动 3 份」→ 选择态退出；勾 5 份 →「批量命名」→ 模板 `{日期}-{序号}` → 预览前三条 → 确认 → 列表名字统一、格式可继续打开（PDF 仍是 PDF、Word 仍是 Word）；勾选含不可编辑格式时菜单不出现「编辑内容」。
5. **回归**：资料库原有文件夹/搜索/移动/批量命名/批量删除行为不变（共享组件抽离后端到端复跑）；我的文档打开预览、编辑内容（PDF 加/删页、Word 改字）不变。

---

## 7. 验收口径与门禁建议

建议新增门禁 **M188**（拟编号，实施时分配）并同步 `M114`/`M48` 若有断言受影响的旧文案：

| 组 | 断言 |
|---|---|
| A1 搜索 | `subject/index.tsx` 的 docs 视图有 `keyword` state、`placeholder` 含「搜索文件名」、`onConfirm` 与清空绑定、请求带 `keyword`；placeholder 不得含「内容」 |
| A2 目录树 | 面包屑用 `folderPathOf` 或等价路径渲染；子文件夹按 `(f.parent_id ?? null) === active` 过滤；文件夹 ⋯ 含 重命名/移动到…/删除文件夹；删除确认文案含「不会删除文件」；新建文件夹传父级 `activeFolder === 'root' ? null : activeFolder` |
| A3 菜单/弹层 | `handleDocMore` 菜单项顺序 `编辑内容?(可编辑)/重命名/移动到文件夹…/删除`；**不再**出现一级 `showActionSheet` 回调内二级 `showActionSheet`/`showModal` 的嵌套（页内组件）；批量栏三按钮同序 移动到…/批量命名/删除选中 |
| A4 共享 | `library/index.tsx` 与 `subject/index.tsx` 同时 import `folder-tree.ts` 与 `FolderPickerSheet`；两页不得各自保留一份 `folderTreeRows` 实现 |
| A5 边界 | 我的文档视图源码不得出现 导入文件/选择图片/多图合成/建立索引/归属学科/批量处理 等资料库专属动作；不得复用 `library` 的 `FolderPicker` 调 `library` 接口（必须 `document*` 接口） |
| B1 纯函数 | `subtreeIds` 排除自身子树、`folderTreeRows` 防成环（移动父到自身子级返回空/不含）、无父节点的孤立文件夹不丢 |
| B2 状态 | 搜索/筛选切换清空选择；批量操作完成退出选择态；部分失败 toast 含「N 份失败」且不回滚成功项 |
| B3 回归 | 资料库 `library` 相关旧门禁（含 D-068/D-171 套件）全过；`tsc`/`eslint`/`preset:check` 通过 |
| C1 台账 | `decision-log.md` 登记新 D 号、提案 P-NNN 状态、规则 04 与记忆同步 |

---

## 8. 文案规范（与资料库逐字一致）

- 搜索 placeholder：`搜索文件名`（不写「或内容」）；空结果提示：`没有匹配的资料` / `只按文件名匹配；换个关键词，或把格式/学科/文件夹切回全部看看。` / 动作 `清空搜索`。
- 文件夹：`＋ 新建文件夹`、`管理当前目录`、`全部资料`、`把「{name}」移动到`、`📁 根目录（未归类）`、`删除文件夹` + `「{name}」里的资料和子文件夹会移到上一级，不会删除文件。`、toast `已新建文件夹`/`已重命名`/`已移动`/`已删除文件夹`。
- 卡片 ⋯：`编辑内容`、`重命名`、`移动到文件夹…`、`删除`；重命名弹层 `重命名资料`；批量命名 `BatchRenameDialog` 既有文案不改。
- 批量失败如实：`已移动 {ok} 份，{fail} 份失败`、`已改名 {ok} 份，{fail} 份失败`。
- 不用禁用宣称词（M16 / `method-gates` H2）；不写「资料库」与「我的文档」互通。

---

## 9. 风险与对策

| 风险 | 对策 |
|---|---|
| 一级原生 `actionSheet` 回调里弹二级弹层被微信吞（历史 P-042「点击无反应」） | 文件夹 ⋯ 的「移动到…」与卡片 ⋯ 的「移动到文件夹…」统一走**页内** `FolderPickerSheet`，不套两级原生 sheet |
| 删除文件夹误以为删文件 | 确认文案明确「移到上一级，不会删除文件」；成功后 toast 带提升数量；建议回归实测有子文件夹+文件的删除 |
| 移动文件夹到我自己的子目录 | 前端 `folderTreeRows` 排除自身子树 + 后端 `move()` 拒绝成环双击防线 |
| 批量操作部分失败 | 逐条请求、统计 ok/fail、如实 toast、不回滚已成功；操作后刷新列表与文件夹 |
| 搜索词与缓存串列表 | `cacheListKey('doc', …)` 把 `keyword` 纳入 key（或搜索态不走缓存），避免 A 搜索词看到 B 结果 |
| 切到文件夹后新导出成品看不到（落在根目录） | 保留现有提示「新生成的成品先落在根目录」；文件夹空态同样说明「先落在根目录」 |
| 抽共享组件破坏资料库 | 抽取时保持 props/文案/排序逐字一致；资料库页面回归（搜索、文件夹、移动、批量命名、删除文件夹）必须全过 |
| 平铺 badge 移除后老用户找不到文件夹 | 面包屑 + 子文件夹行 + 选择器三处都能到；空文件夹仍可进入；仅在文档说明里写清 |

---

## 10. 分期建议

| 期 | 范围 | 风险/收益 |
|---|---|---|
| **P1 搜索与空态** | 我的文档加搜索框（`keyword`）、清空搜索、空态/无结果分支；其余不变 | 低风险，立刻解决「导出多了翻不到」；纯前端 |
| **P2 目录层级与共享选择器** | 抽 `folder-tree.ts` + `FolderPickerSheet`（资料库回归）；我的文档接面包屑、子文件夹行、当前目录管理、文件夹 ⋯（重命名/移动到/删除）、卡片「移动到文件夹…」；移除平铺 badge 与两级原生 sheet | 中风险（交互结构变化）；后端零改动 |
| **P3 批量整理与收尾** | 批量栏加「移动到…」「批量命名」（复用 `BatchRenameDialog`）；失败统计；说明书/帮助文案同步；若单账号成品 >100 再议分页哨兵 | 低~中风险 |

> 若思傅只要一项：先做 **P2 目录层级 + 共享选择器**（体感最大），P1 紧随。

---

## 11. 不做清单（明确边界）

- ❌ 合并「我的文档」与「资料库」、共享文件夹表、把成品导入资料库
- ❌ 成品的内容搜索 / OCR 索引 / 建立索引提示 / 缩略图
- ❌ 导入文件 / 选择图片 / 多图合成 PDF / 批量处理（四档预览）
- ❌ 归属学科编辑、年级筛选
- ❌ 新增后端字段/接口/数据库迁移（复用现有 `parent_id`、`keyword`、`move` 等）

---

## 12. 一句话总结

资料库是**素材**的家，我的文档是**成品**的家；把资料库那套「搜索 → 目录树 → 页内选择器 → ⋯ 菜单 → 三按钮批量栏」的文件管理语法原样搬给「我的文档」，两边共用一套文件夹树函数与目录选择器，但成品只保留自己成立的动作（搜索标题、文件夹层级、重命名、移动、批量改名/移动/删除、编辑内容），不引入导入/合成/索引/改学科。

---

## 附录 A · 历史沿革与决策来源索引

> 正文陈述当前对齐裁决、目标界面与交互设计、文案与不做清单；本附录集中登记版本沿革、决策来源与实施记录。决策全文以 `docs/design/method/decision-log.md` 为准。

### A.1 版本与口径沿革

- **v1.0（2026-12-17）**：建立「我的文档」对齐「资料库」的对齐裁决表、界面交互设计与不做清单（⛔ 两套表合并/内容搜索/索引/导入/合成/归属学科）。
- **v1.1（2026-12-17，D-274 / P-115）**：P1/P2/P3 一次落地（见 A.3）。
- **v1.2（2026-12-24，本次）**：头部加阅读约定与 §0.1 当前态口径速查、§13 实施记录归入本附录 A.3、新增变更记录（历史沿革）；正文对齐裁决、交互设计与不做清单与 M188 锚点一字未动。

### A.2 决策来源索引

| 决策 | 与本设计相关结论 |
|---|---|
| D-274 / P-115 | 我的文档文件功能对齐资料库 P1/P2/P3 一次落地；新增共享 `folder-tree.ts` / `folder-picker-sheet.tsx` / `action-sheet.tsx`，M188 9/9 |
| D-068 / P-036 | 我的文档文件夹基础能力 |
| D-171 / P-063 P3 | 资料库批量命名能力，对齐沿用 |
| D-320~D-325 | 「只移历史沿革」文档口径统一；SRS 系列当前态口径同步 |

### A.3 实施记录（历史沿革）
### 实施记录（v1.1，D-274 / P-115，2026-12-17）

- 按 P1 → P2 → P3 一次落地，**纯前端、后端/库/迁移零改动**；第 5 章预计改动全部完成。
- 新增共享：`src/lib/folder-tree.ts`（`folderPathOf` / `subtreeIds` / `childFolders` / `folderTreeRows`，孤立文件夹视为根级、`localeCompare('zh-CN')` 排序、环安全）、`src/components/folder-picker-sheet.tsx`、`src/components/action-sheet.tsx`（页内菜单）。
- 资料库：删本地三纯函数与内联抽屉，改引共享（行为不变）；子文件夹行改用 `childFolders`。
- 我的文档：P1 搜索（`docKeyword`、只按文件名、缓存 key 带 keyword、三态空态）；P2 面包屑 + 子文件夹行 + 文件夹 ⋯（重命名/移动到…/删除文件夹）+ `＋新建文件夹` + `管理当前目录` + 卡片 ⋯ 页内菜单（编辑内容?/重命名/移动到文件夹…/删除）+ 共享目录选择抽屉；P3 批量栏「移动到… / 批量命名 / 删除选中」+ 失败如实提示不回滚。
- 文案同步：`help-content.ts`（export/organize）、`docs/用户使用操作说明书.md/.html`（§5.4、§7.5、Q10）。
- 门禁：新增 `M188`（A1–A5、B1–B3、C1）9/9；回归 `M79` 7/7、`M99` 6/6、`M187` 10/10（`M98 C3/C6`、`M124 C2` 既存失败）；`tsc`/`eslint`/`preset:check`/`method-gates` 通过。
- ⚠️ 未真机验收、未 push（等思傅指示）。

---

## 变更记录（历史沿革）

| 版本 | 日期 | 变更摘要 |
|---|---|---|
| v1.2 | 2026-12-24 | 头部加阅读约定与 §0.1 当前态口径速查、§13 实施记录归入附录 A.3、新增变更记录（历史沿革）；正文对齐裁决、交互设计与不做清单与 M188 锚点一字未动；纯文档，未真机、未部署生产、未 push |
