# P-067 · 题答分传支持 Word 来源页 + 题号输入光标回归

> 提案号：P-067 ｜ 状态：已实施 ｜ 日期：2026-11-28 ｜ 关联决策：D-175 ｜ 关联缺口：无（立项时未使用缺口编号）

> 编号：P-067 ｜ 日期：2026-11-28 ｜ 档位：L1（新增只读后端接口 + 前端分流 + 原生 input 同层渲染；不碰判定层、不碰学习行为）
> 触发：思傅三问——「资料库中的『数学改错题集』为 Word 文档，里面都是截取的图片，不知道这份资料建索引了没有，如果建立，索引内容是否为空；题答分传时从资料库选择 Word 不能导入，需也支持 word 格式；题号提取点输入框后光标与背景文字重叠，之前修过现在又失效」。
> 状态：已实施（D-175），后端 3 个 dist 已上生产并重启；开发版 `2026.11.28.8`；本地提交、未 push。

---

## 1. 现状诊断

| 观测 | 事实 | 结论 |
|---|---|---|
| 生产 `library_docs` | `数学改错题集.docx`：`text_status=ok`，61 字且只有「（一）…（十二）／因式分解」这类分节标题；`ocr_status=pending`；`library_ocr_jobs` 对它 **0 条** | **文字索引已建但实质为空**，图片里的题目正文没有进索引；按内容搜只能命中那几个分节号 |
| `recognize/index.tsx` 的 `addBoardPagesFromLibraryDoc()` | 只分 PDF／图片两支，其余一律 toast「Word/TXT 没有页图」 | Word 被硬拒；但这份 Word 恰是 32 张截图，本可逐图裁剪 |
| `ocr.service.ts docPages()` | 明确拒绝 docx/txt，理由是不做高成本 LibreOffice 整页渲染 | **不能**改这条主链走 soffice（生产红线）；改走「抽内嵌图片」低成本只读路 |
| 题号输入框 | `focus={seqTopFocus}` 无条件下发；`adjustPosition={false}` + `kb.reveal()` 会滚受控 ScrollView；缺 `always-embed` | iOS 上 input 聚焦切成非同层，WebView 一滚原生光标留在旧屏幕坐标 → 压到背景文字上（D-080/D-132 同一症状再次出现） |

---

## 2. 设计：Word 只抽图、不渲染页；光标留在同层

| 决策点 | 选项 | 采纳 | 理由 |
|---|---|---|---|
| Word 来源页 | A LibreOffice 渲染整页；B 抽 docx 内嵌图片 | **B** | 生产 soffice 红线（每 worker 独立 profile／~1000 份退化／死循环）；截图型 Word 的图就是题目本身 |
| 抽取入口 | A 改 `/api/ocr/doc-pages`；B 新增 user 隔离的 `/api/library/docx-image-pages` | **B** | docPages 只收 `file_url`、不校 user；新接口复用 `getForEdit(user_id)`，前端只传 `doc_id`，绝不传 file_key |
| 图片顺序 | A 按 rels 出现序；B 按 zip 文件名排序 | **A** | 与 `parseDocxStructure()` 同源；`image10.png` 排在 `image2.png` 前的字典序会打乱题目顺序 |
| 解析不了的图片 | A 用 0×0 占位；B 跳过 | **B** | D-020：不拿相邻图顶替；逐张 sharp 读尺寸，失败的跳过并在日志留痕 |
| 页数 | 受 `MAX_BOARD_PAGES=9` 与服务端 cap 30 双重约束 | **保留** | 与 PDF 页图同一口径；本份 32 张图一次只取前 9 张，更多需后续分批入口（见 §7） |
| 光标 | A 再挪输入框位置；B `alwaysEmbed` 同层 + 条件 `focus` | **B** | 挪位置是 D-080/D-130 反复失败的老路；同层渲染让原生光标跟着 WebView 滚，条件 focus 遵守 `focus={false}`＝强制失焦的微信语义 |

**不变量**：判定层一行未动；OCR 补索引链路未动；PDF/图片取源逻辑未动；docPages 仍拒绝 docx/txt；TXT 仍明确拒绝；不拍照搜题。

---

## 3. 六栏提案单（GK-OPS-22 §3.1）

### ① 判据

题答分传从资料库选「数学改错题集.docx」能加入来源页并逐图裁剪；点题号框打字时光标留在框内、能看见刚打的字

### ② 归因

指回 **C-资源/可用性**：资料已在库却因格式被拒（准则 M5 反馈指向任务）；光标问题是原生层与 WebView 滚动不同步，不是「用户不会用」

### ③ 证据

生产只读：该 Word 32 个 `word/media/*.png`，本地抽 30 张（cap）全部被 sharp 读出尺寸（首 5 张 780×90／831×76／868×55／253×151／690×855）；D-080/D-132 两次同症状修复记录；`fce5703` 的实验结论「`focus={false}` 是强制失焦」

### ④ 算子

**D 降维**：复用已有 OOXML 解析器与共享选择器，只加一个只读接口；**X 禁止**：不起 LibreOffice、不改判定层、不写回 docx、不做拍照搜题

### ⑤ falsifier

①Word 选中仍弹「没有页图」；②服务端用前端传的 file_key 取文件；③图片顺序按文件名字典序；④WMF 解析失败却给 0×0 图；⑤光标仍压背景字；⑥`focus={false}` 被下发导致一打字就收键盘。命中任一条即回退该项

### ⑥ 验收断言

新增 M128 4/4；M60 4/4（旧断言随 Word 支持更新）；相关回归 **101/101**；`tsc`/`lint:build`/`ui:check` 全绿；生产 health 200 且新路由已注册

---

## 4. 改动落点

- `server/src/document/ooxml-docx-edit.ts`：新增 `extractDocxImageBytes(buf, maxImages=30)`，按 `parseDocxStructure()` 的 rels 顺序取 zip 内图片 bytes。
- `server/src/library/library-docx-edit.service.ts`：新增 `imagePages(userId, source, id, maxPages)`；`loadOwner()` 做 user 隔离；sharp 读尺寸后 `uploadBuffer()` 出公网 URL；原 docx 零改写。
- `server/src/library/library.controller.ts`：新增静态路由 `POST /api/library/docx-image-pages`，声明在 `:id/index-text` 之前。
- `src/services/api.ts`：`fetchDocxImagePages(docId, maxPages=9)`，带 `authHeaders()`、service 内 `unwrap()`。
- `src/pages/recognize/index.tsx`：Word 分支抽图入来源页；TXT 仍拒绝；题号 `Input` 加 `alwaysEmbed` + 条件展开 `focus`。
- `server/scripts/verify/modules/128-p067-word-source-and-caret.mjs`：新模块；`60-seq-input-sheet-and-library-source.mjs` 的 A4 随新格式分流更新（并修正 P-066 后 `fetchLibrary({` 换行的旧正则）。

---

## 5. 验证

| 项 | 结果 |
|---|---|
| M128 / M60 | **4/4 + 4/4** |
| 相关回归（M48/60/61/84/101/114/118/119/121–128） | **101/101** |
| 服务端 | `pnpm build` RC=0；本地造最小 docx 实测抽图 1/1、sharp 读尺寸 1×1 png OK |
| 真实资料只读实测 | 下载生产 `数学改错题集.docx`（2,425,160 B）到本地：33 个 `word/media` 条目（32 图 + 目录项），抽前 30 张、sharp **30/30 可读** |
| 接口实测 | 生产新路由已注册；无效 `doc_id` 返回 404「文档不存在」（鉴权与错误路径正常） |
| 前端 | `tsc` 0 错、`lint:build` 0 warning、`ui:check` V1–V6 违规 0 |

---

## 6. 发货边界

- 后端：生产 dist 三文件差异经 `diff -u` 确认只含本次改动；旧文件备份 `/var/lib/gk/backups/dist-P067-20261128-212045`；新文件权限 `gk:gk 644`；sha256 双向比对零差异后重启 `gk-api`；`:3000/api/health` 与公网 health 均 200。
- 前端：仅开发版上传，未提审、未发正式版；本地提交未 push。
- 🔴 真机未验收：Word 逐图裁剪是否顺手、iOS 光标是否真的不再压背景字，须思傅在手机上确认；静态断言与本地抽图不构成真机证据。
- 该 Word 的**索引结论不改**：文字索引 61 字（只有分节号）、OCR 索引未建；本轮只让它能作为裁剪来源，不自动跑 OCR 补索引（此前对识别质量的暂缓决定不变）。

---

## 7. 后续工作（本轮不实施）

1. ~~Word 图片超过 9 张时分批加载/翻页入口~~ → **已由 P-068 / D-176 实施**（每批 9 张 + offset 续加，Word 上限 60 张）。
2. 答案裁剪器（`answer-editor.tsx`）沿用同一 Word 抽图能力——本次只改题答分传链路。
3. 截图型 Word 的正文若要可检索，走资料库「建立索引」→ OCR 队列；识别质量能力完善后再评估，不在此提案内。
