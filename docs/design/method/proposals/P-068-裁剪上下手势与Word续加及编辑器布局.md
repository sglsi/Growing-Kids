# P-068 · 裁剪上下手势、Word 分批续加与图片编辑器纸感布局

> 提案号：P-068 ｜ 状态：已实施 ｜ 日期：2026-11-28 ｜ 关联决策：D-176 ｜ 关联缺口：无（立项时未使用缺口编号）

> 编号：P-068 ｜ 日期：2026-11-28 ｜ 档位：L1（前端手势/布局 + 后端只读分页接口；不碰判定层、不碰学习行为、不改数据库结构）
> 触发：思傅三问——「裁剪功能的左右正常，上下不能选择移动；当前支持 Word 导入题答分传了，当前只支持 9 页，允许添加后续页面；调整图片编辑功能的布局，使其符合项目的总体审美要求」。
> 状态：已实施（D-176），后端 2 个 dist 已上生产并重启；开发版 `2026.11.28.9`；本地提交、未 push。

---

## 1. 现状诊断

| 观测 | 事实 | 结论 |
|---|---|---|
| `image-editor.tsx` 触摸层 | 只有 `onTouchMove`，没有 `catchtouchmove`；而编辑器下方就是可滚动操作区、外层识别页也是固定高 `ScrollView` | 纵向手势被外层当成页面滚动吞掉，横向手势不产生滚动 ⇒ **左右能拖、上下拖不动**。D-084 修的是「命中半径/预览区高度」，这次是手势被容器截走，属不同根因 |
| Word 来源页 | `MAX_BOARD_PAGES=9`；后端 `imagePages()` 固定 `slice(0, min(max_pages,30))` 且 controller 把 `max_pages` 夹到 30；接口无 offset | 真实「数学改错题集」有 **32 张**内嵌截图，一次最多拿到前 9 张，P-067 §7 已把分批入口列为后续 |
| 图片编辑器外观 | 整页 `bg-black`、白色图标/文字、底部半透明黑抽屉；项目其余页面是纸底 `bg-background` + 白卡 `bg-card` + 墨字 + 翡翠强调 | 全屏编辑器像另一个产品；与 GK-SRS-02 §9「纸感/墨字/8pt/四档圆角/品牌三令牌」不一致 |

---

## 2. 设计：手势就地终结、分页可续、外壳换令牌

| 决策点 | 选项 | 采纳 | 理由 |
|---|---|---|---|
| 纵向手势 | A 调命中半径；B 触摸层 `catchtouchmove` + `onTouchCancel` | **B** | 同仓 `wrongq-box-editor.tsx` 已实证：裁剪/框选层必须自己吞掉 touchmove，否则 ScrollView 抢滚动；横向正常恰是「滚动只吃纵轴」的证据 |
| 矮图抓边 | A 拉高图片（变形）；B 中间 60% 横向带给上下边独立命中区 | **B** | Word 截图实测 868×55，显示高度仅十几像素；不能为手感拉伸图片，否则框选与导出区域不再一一对应 |
| Word 续加 | A 一次返回 32 张；B 每批 9 张 + offset 续加 | **B** | 一次上传 32 张会撞微信 60s 与上传洪峰；保留 9 张/批的容量约束，只把「总数上限」从 9 提到 60 |
| 后端上限 | A 前端多传 max_pages；B 服务端固定每批 ≤9、offset 夹 0~100、抽图上限 100 | **B** | 不能信任前端传大 max_pages；offset 由服务端夹逼，越界明说「没有更多图片了」 |
| 续加入口 | A 再次进资料库重选；B 记住 doc+游标，出现可点的「续加 Word 图（N）」 | **B** | 重选要求用户记得选同一份文件；游标让它成为一步操作，且换来源/保存即清，不残留 |
| 编辑器视觉 | A 全量重写组件；B 只换外壳令牌，图片舞台保留墨底 | **B** | 裁剪框/遮罩在墨底上对比度最好；把顶栏、操作区、抽屉、按钮改成纸底白卡墨字，改动可控且不动任何坐标换算 |

**不变量**：判定层一行未动；OCR 补索引链路未动；PDF/图片取源逻辑与 9 页上限不变；docPages 仍拒绝 docx/txt；TXT 仍明确拒绝；裁剪框坐标定义（`DEFAULT_CROP` 全图、`clampCrop`、`applyDrag`）与高分直裁链路不变；不拍照搜题。

---

## 3. 六栏提案单（GK-OPS-22 §3.1）

### ① 判据

裁剪框能抓住上/下边并拖到目标位置（尤其 Word 宽矮截图）；「数学改错题集」可分多次加完 32 张；图片编辑器外壳与项目纸感页面一致

### ② 归因

手指手势被容器抢走（准则 M5 反馈指向任务）；资源可用但被 9 张上限截断（可用性）；视觉语言分裂（一致性）

### ③ 证据

同仓 `wrongq-box-editor.tsx:375` 的 `catchTouchMove` 注释；生产 docx 只读实测 32 图；P-067 实测 30/30 张 sharp 可读；D-170 的 GK-SRS-02 §9 令牌与 8pt/四档圆角

### ④ 算子

**D 降维**：复用已有裁剪层与抽图接口，只加手势终结/offset；**X 禁止**：不拉伸图片、不起 LibreOffice、不改判定层、不重写编辑器核心

### ⑤ falsifier

①纵向拖仍带动页面滚动；②窄图上下边依然抓不到；③同一批出现重复图片或跳号；④offset 越界返回空白页；⑤非 Word 来源仍挂着旧续加入口；⑥编辑器回归全黑底；⑦墨底舞台上的提示变成墨字。命中任一条即回退该项

### ⑥ 验收断言

新增 M129 3/3；M128 4/4、M60 4/4、M127 4/4；相关回归 **104/104**；`tsc`/`lint:build`/`ui:check` 全绿；生产 health 200，offset=0/9 各返回 9 张且序号 0–8 / 9–17、URL 不重复

---

## 4. 改动落点

- `src/components/image-editor.tsx`：裁剪/框选触摸层加 `{...({ catchTouchMove: true } as any)}`（Taro 类型未声明）与 `onTouchCancel`；`hitTarget()` 在中间 60% 横向带优先返回 `t`/`b`（命中区 ≥16px）；外壳换成纸底/白卡/墨字/品牌令牌，只留图片舞台 `bg-foreground`。
- `server/src/library/library-docx-edit.service.ts`：`imagePages(..., offset=0)`，抽图上限 100、`slice(start, start+limit)`、页码与对象 key 用全局序号、越界抛「没有更多图片了」。
- `server/src/library/library.controller.ts`：收 `offset`，`max_pages` 夹 1~9、`offset` 夹 0~100 后下传。
- `src/services/api.ts`：`fetchDocxImagePages(docId, maxPages=9, offset=0)` 发 `max_pages` + `offset`。
- `src/pages/recognize/index.tsx`：`MAX_WORD_BOARD_PAGES=60` / `WORD_BATCH_SIZE=9`；`addBoardPagesFromLibraryDoc(d, offset=0)` 按来源选 cap；`wordBatch` 游标驱动两处「续加 Word 图（N）」按钮，换来源/保存后清空。
- `server/scripts/verify/modules/129-p068-caret-and-continue.mjs`：新模块；M128/M60 旧断言随分页契约更新。

---

## 5. 验证

| 项 | 结果 |
|---|---|
| M129 / M128 / M127 / M60 | **3/3 + 4/4 + 4/4 + 4/4** |
| 相关回归（M48/60/61/84/101/114/118/119/121–129） | **104/104** |
| 服务端 | `pnpm build` RC=0；dist diff 仅本轮两文件 |
| 生产接口实测 | `offset=0` → total 32 / 9 张 / index 0–8 / URL 9 个唯一；`offset=9` → 9 张 / index 9–17 / URL 9 个唯一；`offset=100` → 400「没有更多图片了」 |
| 前端 | `tsc` 0 错、`lint:build` 0 warning、`ui:check` V1–V6 违规 0 |
| 健康 | 重启后 `gk-api` active，`:3000/api/health` 与公网 health 均 200 |

---

## 6. 发货边界

- 后端：生产 dist 两文件（`library.controller.js` / `library-docx-edit.service.js`）差异经 `diff -u` 确认只含本轮改动；旧文件备份 `/var/lib/gk/backups/dist-P068-20261128-215613`；`gk:gk 644` + sha256 双向零差异后重启 `gk-api`。
- 前端：仅开发版上传，未提审、未发正式版；本地提交未 push。
- 🔴 真机未验收：裁剪上下拖动的手感、纸感布局在各机型上的观感、Word 续加按钮的实际点击路径，须思傅在手机上确认；静态断言与服务端实测不构成真机证据。
- 数据库结构与索引状态未动；该 Word 仍是文字索引 61 字、OCR 索引未建（P-067 结论不变）。

---

## 7. 后续工作（本轮不实施）

1. 答案裁剪器（`answer-editor.tsx`）沿用同一 Word 抽图与续加能力——本次只改题答分传链路。
2. 截图型 Word 的正文若要可检索，走资料库「建立索引」→ OCR 队列；识别质量能力完善后再评估。
3. 若真机仍觉窄图上下边难点，可另立提案加「微调按钮/双指缩放」；本轮坚持 1:1 映射，不牺牲框选与导出的一致性。
