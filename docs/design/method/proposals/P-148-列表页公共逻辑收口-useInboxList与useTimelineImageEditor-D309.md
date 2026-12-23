# P-148 列表页公共逻辑收口：useInboxList + useTimelineImageEditor（D-309）

提案号：P-148
状态：已实施（D-309，2026-12-23）
触发：按《模块化差距排查分析报告-20261223》整改顺序第 2 项「列表页公共逻辑」实施；实施前按「基准侧核对 / 迁移纪律」先回灌复习本缺失的 D-271 修复，再抽共享 hook，逐项保留 A/C 类差异。
日期：2026-12-23
关联决策：D-309（承接 D-268 / D-271 / D-289 / D-290 / D-307 / D-308；报告《模块化差距排查分析报告-20261223》§零 P0-2、§三.2、§4.3 P0-2）
关联缺口：无新表/DDL；无后端/判定层/像素引擎改动
关联：`src/lib/use-inbox-list.ts`、`src/lib/use-timeline-image-editor.ts`、`src/pages/index/index.tsx`、`src/pages/subject/index.tsx`、`M145`、`M182`、`M185`、`M85`、`M200`、`M203`、`M48`、`M220`

---

## 一、判据与验收断语

### ① 判据（L1 / L2 / L3）
- **L1 用户可见**：首页/复习本的筛选、分页（上拉/点底部加载更多）、骨架屏、失败错误态、图片编辑保存、更多操作中的编辑入口行为保持；复习本翻页补齐与首页一致的去重与空页收敛（不再出现越界页错误循环）。
- **L2 交互与存储**：接口、参数、缓存 key、数据不变；只合并「机制」（请求序号守卫、追加去重、空页收敛 total、SWR 首屏读写、silent 骨架语义、编辑器保存替换），「策略」（scope、筛选参数、锚点 since、pages 多页刷新、刷新参数）仍由各页注入。
- **L3 边界**：不改后端/库表/接口/判定层/像素引擎；不改 `detail` / `recognize` 各自编辑器变体（P1-2 留后）；不改说明书（纯内部重构，无可见文案变化）。

### ② 归因（不变量的约束与准据）
1. 首页「最近题目」与复习本是同一套列表页的两份拷贝：`load` / `loadMoreInbox` / `openEditor` / `handleEditorConfirm` / `handleMoreEdit` 近乎逐字重复（共同 17 个同名 handler）。
2. 历史上同一组缺陷改了两遍（D-268 复习本锚点/序号守卫、D-271 首页分页去重/空页收敛），且复习本缺 D-271 的回灌：旧实现 `append: true` 是裸 `[...prev, ...res.list]`，无 id 去重、无空页收敛、无并发闸门，失败也不提示。
3. 共享边界按 §4.3：`useInboxList` 只抽 seq 守卫 / 追加去重 / 空页收敛 / total 处理 / SWR / silent 骨架语义；`useTimelineImageEditor` 抽编辑器状态 + CropUploaded 不重传 + 本地路径才上传 + file_key/thumb_key 成对替换；锚点、scope、刷新参数、滚动还原留页面。

### ③ 证据（X 条目 + 级别）
1. `pages/index/index.tsx`：旧 `load` 约 120 行（seq、pendingLoads 计数、SWR、pages 并行合并去重、overview、subjects、错误态）；旧 `loadMoreInbox` 约 40 行；旧 `handleEditorConfirm` 约 100 行。
2. `pages/subject/index.tsx`：旧 `load` 约 95 行（append 分支裸拼、缓存/锚点/滚动归位）；旧 `handleEditorConfirm` 与首页近乎逐字；旧 `openEditor` / `handleMoreEdit` 各一份。
3. 门禁现状：`M182 A1/A3/B1/B4`、`M185 B1`、`M145 B4`、`M85 C2/C3`、`M200 C2`、`M203 B2`、`M48 B5` 原直接断言页面内联源码行，抽 hook 后需同步指向共享模块且语义不降级。

### ④ 算子（T / D / X）
- **T（新增共享 hook）**：
  - `src/lib/use-inbox-list.ts`：`useInboxList<T extends { id: string }>()` → `items/total/page/loading/loadingMore/loadError/pageRef/itemsRef/setItems/setTotal/setLoadError/replace/loadMore/currentSeq/isLatest`。
    - `replace({ fetchPage, pages, silent, fresh, cacheKey, preloaded, onCacheHit, onLoaded, onSettled, errorToast })`：seq 守卫、在途计数解除骨架屏、pages 并行取回 + id 去重合并（多页不写缓存）、第一页 SWR 读/写、缓存命中撤骨架、无缓存无列表才置 loadError、最新请求失败且有旧列表时可选 toast。
    - `loadMore(fetchPage, { errorToast })`：`loadingMoreRef` 并发闸门、读 `itemsRef` 最新列表、按 id 去重追加、空页/全重复收敛 `total = prev.length` 且不推进页号、最新请求失败 toast。
  - `src/lib/use-timeline-image-editor.ts`：`useTimelineImageEditor({ reload, onOpen })` → `editorItem/editorSrc/editorAction/savingEdit/openEditor/cancelEditor/handleEditorConfirm/handleMoreEdit`；`asUpload` 归一（`CropUploaded` 复用 key、本地 path 才 `uploadImage`）、`replaceTimelineImage*` 成对换 key、`enhance|auto` 另存母卷（D-286）、缺图 toast、无图编辑提示。
- **D（页面接入 / 回灌）**：
  - 复习本先回灌 D-271（独立提交）：`append` 去重、空页收敛、并发闸门（最终由共享 hook 统一承担）。
  - `pages/index/index.tsx`：接入 `useInboxList`（保留 `scope:'recent'`、grade、`pages` 多页刷新、SWR key、`preloaded`、overview 不 await + 序号守卫、subjects 并行、`inboxRef` 给删除快照）；`loadMoreInbox` 改注入首页查询；接入 `useTimelineImageEditor`（`reload` 保 pages、`onOpen: closeMore`）。
  - `pages/subject/index.tsx`：接入 `useInboxList`（保留 `scope:'review'`、关键词/标签/到期、`sinceFor`/`reviewCtxKey`/`activeSinceRef`/`autoAnchorRef`、`onCacheHit`/`onLoaded`/`onSettled` 滚动归位）；新增 `loadMoreReview` 注入当前 `activeSinceRef`；接入 `useTimelineImageEditor`（`reload` 沿用 `activeSinceRef`）。
- **X（门禁 / 测试）**：新增 `M220`；修订 `M182`（A1/A3/B1/B4 指向 hook 契约 + 页面注入）、`M185 B1`、`M145 B4`、`M85 C2/C3`、`M200 C2`、`M203 B2`、`M48 B5`；全部保留原语义。

### ⑤ falsifier（何时算这轮改动错）
1. 首页丢 `scope=recent` / grade 筛选 / `pages` 多页刷新 / 概览不阻塞 / 删除滚动快照；复习本丢 `scope=review` / 关键词/标签/到期 / 锚点 since / 滚动归位 / 错误态重试带筛选参数。
2. 共享 hook 某处再次出现裸 `[...prev, ...res.list]` 或 `append` 无去重、空页不收敛、并发可重复追加；序号守卫丢失（过期响应写回列表/错误态/加载态）。
3. 编辑器两页又各自内联 `handleEditorConfirm` / `asUpload`，或 `CropUploaded` 被二次 `uploadImage`，或 `thumb_key` 不再随 `file_key` 替换。
4. 首页打开编辑器不再关闭「更多操作」弹层；复习本动作网格点击后不再 `closeMore()`；取消按钮不清状态。
5. `M220` 或任一修订门禁失败；tsc / lint / ui:check / preset:check / manual:check / method-gates / build:weapp 失败。

### ⑥ 验收断言（`M220` 自动验证）
- **A1 共享列表 hook**：`useInboxList` 导出；seq 守卫、SWR 读写（pages>1 不写）、pages 并行取回 + id 去重、pending 计数解除 loading、`loadMore` 并发闸门/去重/空页收敛/序号守卫、refs 同步。
- **A2 两页接入与差异**：首页注入 `scope:'recent'`、grade、`pages`、`cacheKey: pages === 1 ? listKey : null`、`preloaded`、overview 非阻塞 + `isLatest`；保留 `INBOX_PAGE_SIZE=20`；复习本注入 `scope:'review'`、kw/tag/since/due、`reviewCtxKey`/`sinceFor`、`loadMoreReview` 沿用 `activeSinceRef`、`onSettled` 归位；两页不再残留 `loadSeqRef` / `loadingMoreRef` / 内联手写分页去重。
- **A3 共享编辑器 hook**：`useTimelineImageEditor` 导出；`string | CropUploaded` + 仅本地路径 `uploadImage` + `asUpload('attach'/'save')` + `replaceTimelineImageByKey` + `createLibrarySource`(`archiveTo:'source'`) + 缺图/无图提示；首页 `onOpen: closeMore` + `reload` 带 pages；复习本 `reload` 带 `since: activeSinceRef.current`；两页不再残留内联 `handleEditorConfirm` / `asUpload`。
- **A4 回灌 D-271**：复习本无裸 append（`[...prev, ...res.list]` 不存在）；翻页走共享 `loadMore`（去重 + 空页收敛 total + 并发闸门 + 序号守卫）。
- **B1 旧门禁同步**：`M182` / `M185` / `M145` / `M85` / `M200` / `M203` / `M48` 已同步 D-309 并含共享模块路径。
- **C1 文档闭环**：P-148 / 台账 D-309 / 报告 / 规则 04 / MEMORY / 当日日志。
- **边界**：无后端/接口/库表/DDL/判定层/像素引擎改动；未改 detail/recognize 编辑器变体（P1-2）；说明书无可见变化；⚠️ 未真机、未上传开发版、未 push。
