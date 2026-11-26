# P-061 · iOS 拍照增亮：保色原尺寸 + 原图可切回（**已实施，待真机复测**）

> 提案号：P-061 ｜ 状态：已实施（2026-11-24） ｜ 日期：2026-11-24 ｜ 关联决策：D-149 ｜ 关联缺口：无（图像处理体验与保真，非学习行为） ｜ 关联报告：`docs/reports/图像质量高标准对标评估-扫描App与国标-20261124.md` ｜ 证据：M108 7/7、M94–M108 78/78、后端契约静态审计、上传链路实测参数

> 触发（原文）：「当前 iOS 系统图片的增亮效果实施后，图片背景较白，文字较黑，页面看着较为洁净，能不能用这个效果直接对用户拍照后的图片进行处理……只针对 iOS 用户，安卓后续测试后再说」；随后「能不能直接将图片的增亮功能设置为：增亮预览 + 保色全分辨率 + 不损坏长宽」；最后「把这份对照落成一份正式评估报告放进 docs/reports/；完成后按 P0-P3 分阶段进行实施，完成后再分阶段进行测试验证」。

### ① 判据（L1 / L2 / L3）

1. **iOS 用户一进编辑器就看见洁净效果**：默认档 = brighten，且自动生成一次本地预览；之前默认 original、不自动出预览，用户根本不知道有增亮。
2. **存下来的不能是预览图**：现有 `renderLocalPreset` 把长边限到 1365 且 `writeGrayToRgba` 输出灰度——直接确认会把红笔批改、彩色图表洗掉，还废掉 D-091~094 刚修好的打印清晰度（裁块 227 dpi）。
3. **原图必须留副本、可切回**：GB/T 33870-2017 明确要求「优化图像必须保留原始图像」；这是本次对标里我们能理直气壮对齐的一条高标准。
4. **不宣称达标**：没有标板/测试集/ΔE 报告，禁止说「符合国标」「达到 99%」「原图级分辨率」；唯一够格指标仍是 `review_events=0`。
5. L1（拍照体验 / 图像保真）；L2（用户可切回、失败可降级）；L3（判定层 / P0 六条硬闸 / 阈值 / 排程 / `CACHE_VERSION` / 表结构 / 时间解析 **零变更**）。

### ② 归因（不变量 / 约束 / 准则）

**不变量**
- 本地预览是「看效果」的临时图，**永不作为落库/最终回填图**；最终图必须来自后端全分辨率处理结果。
- 原图底稿在整条确认链上不被预览图顶替；用户永远有一条可回到原始图的路径。
- 平台差异只能有一个集中点（`src/lib/camera-enhance.ts`），业务组件不得出现裸平台判断（D-143 台账）。

**约束**
- 后端**零改动**：现成 `multi_modes=true` 内部 `scale=1`，`renderPreset` 对 brighten 令 `neutral=false` ⇒ 重组原始色度、保色。上一轮口头说的 `scale=1` 参数在 `/api/image/process` 契约里**不存在**（`sr_scale` 只收 2/3/4），本提案更正为取 `modes.brighten`。
- 「不损坏长宽」的准确边界：不裁剪、不拉伸、不改宽高比、相对上传底稿不额外降采样；**不承诺手机原始 4000px**——编辑器 1280 与上传链路 1600 两道压缩客观存在，原图直传会撞 20MB/60s 硬限（D-139）。
- 安卓默认档与所有既有路径逐字节不变；共享保存 payload、时间解析不按平台分叉。

**准则**
- 失败按 D-131 说人话：文字不易识别 → 已保留原图 → 可换更轻处理；技术数字只进 console。
- 用静态门禁钉住不变量（M108），不靠自觉；新增平台分叉同步进 M102 台账。

### ③ 证据（20b 条目 + 级别）

- **E1（代码实证）** `server/src/image/image.service.ts:1592` 调 `enhanceImageModes(srcBuffer, { scale: 1, ... })`；`image-superres.ts:649` `neutral = preset === 'bw' || preset === 'gray'` ⇒ brighten 保色；`image.types.ts:260` 只有 `sr_scale: 2|3|4`。
- **E2（代码实证）** `image-editor.tsx:1662-1688` 预览限幅 1365 + 灰度输出；`api.ts:230-272` 上传压缩 1600/2MB；`ocr.service.ts:568` 侧车内存吃紧可回退 scale=2。
- **E3（规范）** GB/T 33870-2017「优化图像必须保留原始图像」；GB/T 36473-2018 ΔE≤35 / 几何失真≤5%（当前无测量，不宣称）。
- **E4（门禁实测）** M108 7/7；M94–M108 78/78；`pnpm tsc` 0；`eslint --max-warnings=0` 0；`ui:check` 0；`method:check` 三硬门全绿。

### ④ 算子（T / D / X）

- **T（变换）**：新增 `src/lib/camera-enhance.ts` 集中平台判断；`image-editor.tsx` 初始/重置默认档改 `cameraDefaultPreset()`；`dispatchAi('enhance')` 在 iOS 上设 `activeMode='brighten'` 并自动 `pickEnhanceModeLocal`；`onConfirmEnhance` 在 iOS+brighten 上走 `handleAi('enhance', …, {multi_modes:true, prefer_mode:'brighten', skip_editor_compress:true, gentle_fallback:true}, false, enhanceBase||currentSrc)`。
- **D（判别）**：`shouldUseBrightenFullRes(activePreset)` 为唯一确认分支开关；`handleAi` 从 `data.modes[prefer_mode].url` 下载成品；失败时 `gentle_fallback` 分支弹 D-131 文案并保留 `lastGoodSrc`。
- **X（排除）**：不改后端、不改判定层、不改共享 payload；不在安卓路径引入新状态；不新增用户可见的技术数字。

### ⑤ falsifier

- 真机扫码后：若仍落库为灰度/1365px 预览图，或红笔/彩色标注消失，则本提案的「保色原尺寸」被证伪。
- 若原图底稿被预览图顶替、效果面板看不到「切回原图」，则「保留原始图像」被证伪。
- 若安卓默认档不再是 `enhance`、或共享保存链路行为变化，则「安卓逐字节不变」被证伪。
- 若任一界面出现「符合国标 / 99% / 误判归零 / 命中提升 / 原图级分辨率」，则 P0 不宣称红线被证伪。

### ⑥ 验收断言

- 静态：M108 C1–C7 全绿（平台台账、默认预览、确认分支、后端契约、原图切回、安卓不变、不宣称）；M94–M108 全量 78/78。
- 编译：M108 修改后 `pnpm tsc` 0、`eslint --max-warnings=0` 0、`ui-check` 0、`method:check` 三硬门全绿。
- 打包：`pnpm build:weapp` 成功；产物含 `camera-enhance` 特征串；`release-check --dev` 阻断 0；8 页冒烟通过。
- 真机（**待思傅**）：扫码拉新包后，iOS 进效果面板即见增亮预览；确认后存图保色、长宽比不变；「切回原图」可点；失败提示不含技术数字；安卓路径无变化。
- 未 commit / push / 提审 / 发正式版；P2 渲染倍率评估结论为「暂不改」，P3 标板指标列为观察项。
