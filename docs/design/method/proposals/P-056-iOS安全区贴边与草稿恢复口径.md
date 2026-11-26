# P-056 · iOS 贴边按钮（安全区）与草稿恢复口径（**已实施**）

> 提案号：P-056 ｜ 状态：已实施（2026-11-23） ｜ 日期：2026-11-23 ｜ 关联决策：D-144 ｜ 关联缺口：无（交互可见性 + 状态恢复口径修复，非学习行为缺口） ｜ 关联证据：iOS 真机截图口径（思傅描述）、代码定位、`dist` 产物抽查、M103

> 触发（原文）：「当前iOS系统中，对文字进行图片识别后，弹出的识别文字窗口，全选在屏幕最左下角，苹果圆角设计只显示半个“全”字，看不清楚也不好操作；右下角的已选题目也是，建议这些功能按钮及提示不要太靠屏幕边缘；在用户点击确定退出后，再次进入时，依旧会显示上次的处理内容，建议在用户主动点击左上角的退出按钮或点击提示的确定按钮后，再次进入就不用再显示上次的操作，这种显示上次操作过程可产生在非正常退出，或用户正在进行编辑操作下的非正常退出情况下才进行恢复，即非正常恢复，正常可不用恢复。」

### ① 判据（L1 / L2 / L3）

1. **贴边不是配色/字号问题，是固定定位没有让开安全区**：详情页「识别文字（本题）」是 `position: absolute; bottom: 0; height: 68vh` 的底部面板，内部 `WrongqOcrPanel` 的操作条（全选 / 清空 / 存入题目 / 复制所选 / 已选 0 段）贴到面板底边与左右各 8px。iPhone 有 34px Home Indicator 区且屏幕四角为圆角裁切 ⇒ 左下角那颗「全选」被圆角切掉半个字，右下角提示同样贴边。安卓多数机型 `safeArea.bottom === windowHeight`（无 inset），所以同一布局在安卓上看不出问题 —— 这正是「只有 iOS 才有」的来源。
2. **恢复口径过宽**：`D-125` 的草稿续接是「只要 Storage 有草稿就恢复」，本意是兜住「左滑误退」（`disableSwipeBack` 自微信 7.0.5 起失效、iOS 无法拦截返回手势）。副作用是**用户主动退出**（左上角返回、安卓「确定离开」）后草稿仍在，下次进来又把上次内容铺回来，像"没退干净"。
3. 判定层、P0 六条硬闸、排程算法、阈值、`CACHE_VERSION`、表结构零变更；两个微信号仍按两个正常用户，不合并。

L1/L2 加固；L3 零变更。

### ② 归因（不变量 / 约束 / 准则）

**不变量**
- 贴底/贴角的可点元素必须让开设备安全区；**安全区只"加"，不替换**原有视觉留白 ⇒ 安卓 inset=0 时布局与改动前逐像素一致（思傅要求：iOS 修复不得影响安卓）。
- 同一份布局代码两端共用，**不允许按平台分叉**；平台差异只体现在运行时读到的 inset 数值上。
- 草稿恢复只在「值得恢复」的退出发生：进程被杀/崩溃（组件不卸载）与贴着左边缘的误滑；主动退出视为放弃。
- 判定不清时倾向「保留草稿」——丢草稿会丢用户已做的活，多恢复一次只是碍眼。

**约束**
- 安全区读取收口到 `src/lib/safe-area.ts`（读一次缓存，禁止在触摸回调里反复 `getSystemInfoSync`）。
- 手势判定收口到 `src/lib/edge-swipe.ts`；阈值写死可读（贴边 24px / 右移 8px / 卸载前 1.5s）。
- 组件卸载（cleanup）与 400ms 自动存草稿的 cleanup 顺序必须让「先取消定时器、再清草稿」，否则清完又写回。
- 判定层 `shared/question-match.ts`、排程、阈值、表结构不动。

**准则**：D-125（草稿续接）、D-132（键盘避让：量容器不量原生 input）、`lib/leave-guard.ts` 的平台事实注释、M95/M101 的既有断言。

### ③ 证据（20b 条目 + 级别）

- **一级（代码定位）**：`src/pages/detail/index.tsx` `renderOcrSheet()` = `bottom:0 / height:68vh / 无 paddingBottom`；`src/components/wrongq-ocr-panel.tsx` 操作条 = `px-2 py-2`（左右 8px、贴边）；操作项本身只有一行 `text-xs`（可点区约 16px 高）。
- **一级（平台事实）**：`wx.getWindowInfo().safeArea` 在 iPhone 上 `windowHeight - safeArea.bottom ≈ 34`，安卓机型普遍为 0；`enableAlertBeforeUnload` 仅安卓生效、iOS 侧滑无回调（`lib/leave-guard.ts` 已记录）。
- **一级（代码定位·恢复）**：`src/pages/recognize/index.tsx` 的草稿**只在保存/丢弃时**清（`clearWorkspaceAfterSave`），页面卸载路径没有任何清理 ⇒ 主动退出后必然恢复。
- **二级（产物抽查）**：`pnpm build:weapp` 后 `dist/common.js` 含 `getSafeAreaInsets` / `windowHeight`，`dist/base.wxml` 的 `<scroll-view>` 模板含 `bindtouchstart/bindtouchmove`（手势监听会真正绑定），`dist/pages/recognize/index.js` 的贴底条为 `${i.bottomBarPadding()}px`。

### ④ 算子（T / D / X）

- **T（变换）**
  - 新增 `src/lib/safe-area.ts`：`getSafeAreaInsets()`（`windowHeight - safeArea.bottom`，单边上限 60，异常归零，读一次缓存）、`bottomBarPadding(base = 12)`。
  - 新增 `src/lib/edge-swipe.ts`：`useEdgeSwipeGuard()` 被动记录贴左边缘的滑动，`isAccidentalExit()` 供卸载时判定。
  - 识别页新增卸载清理：`if (edgeSwipe.isAccidentalExit()) return; clearDraft(RECOG_DRAFT_KEY)`。
  - 贴底元素统一接安全区：详情页 OCR 面板 + 两条贴底按钮、识别页两条贴底操作条、图片编辑器主按钮与高清抽屉（含操作区预留高度 `88 + inset`）、答案面板、首页/复习本/资料库底部抽屉。
  - OCR 操作条重排：左右各 16px、`flexWrap`、每个动作可点区 ≥28px，全选/清空改成带边框的胶囊（原来是裸文字）。
- **D（删除）**
  - 删掉贴底条的 `padding: '12px 16px'` 四边一次性写法（没法只加底部）。
  - 删掉操作条 `mr-2` 挤排与「贴边一行式」布局。
  - 删掉「卸载后仍恢复上次内容」的默认行为。
- **X（不变）**：判定层与 P0 硬闸、排程/阈值/表结构、保存链路与入库口径、`restoredAt` 的顶部提示条（非正常退出时仍明说恢复了什么）、安卓的视觉留白基数 12px/16px。

### ⑤ falsifier

- 若 iPhone 上「全选」仍被圆角裁切 ⇒ `getSafeAreaInsets().bottom` 读到 0 或面板未应用 padding（先看 `debug` 里 inset 值，不许直接改字号）。
- 若安卓上贴底条位置发生任何位移 ⇒ 「安全区只加不替换」被证伪，回滚 `bottomBarPadding`。
- 若主动点左上角返回后再次进入仍恢复上次内容 ⇒ 卸载清理未执行（先确认页面是否真的卸载，而不是被 `hide`）。
- 若正常退出后草稿被清、但**误滑**退出也一起清掉 ⇒ 手势窗口阈值判定失效（D-125 的兜底被破坏）。

### ⑥ 验收断言

- 新增 M103 **5/5**（安全区单一代码路径与归零、贴底元素台账、OCR 操作条不贴边、草稿只在非正常退出恢复、两端无平台分支）；M94–M103 全量回归不回退（M95 C2 断言随 ScrollView 改多行同步收紧为「有 id 且 scrollY」不变量）。
- `tsc` 0 错、`eslint --max-warnings=0` 0 警、`ui:check` 0 违规（`text-xs` 计数不增加）、`method:check` 通过。
- `pnpm build:weapp` 通过，产物抽查含安全区与触摸绑定。
- 开发版上传成功且**未出二维码**；未提审、未发正式版、未 push、未 commit。
