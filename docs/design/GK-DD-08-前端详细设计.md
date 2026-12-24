# GK-DD-08 前端详细设计

> 编号：GK-DD-08 ｜ 版本：v1.3 ｜ 日期：2026-12-24 ｜ 状态：**按当前实现回写**
> 读者：前端 ｜ 上游：SRS-01、SRS-02、ADD-06 ｜ 下游：QA-15
> 定位：Taro 前端的结构说明 + **坑位地图**。缓存与性能细节引用 DD-13，接口契约引用 ADD-06，此处不重复。
> 阅读约定：**正文陈述当前前端结构与规范**；版本变更、决策来源与演进沿革一律见**附录 C**，变更记录见文末。各模块关键流程保留在正文。

---

## 1. 文档目的与读者分工

本文讲"**前端怎么实现**"。三份文档的分工与冲突裁决：

| 文档 | 管什么 |
|---|---|
| **SRS-02** | 交互与视觉规范（应该长什么样、怎么交互） |
| **ADD-06** | 接口契约（前后端怎么对话） |
| **DD-13** | 缓存与性能机制（SWR / mem-cache / silent 刷新） |
| **本文** | 目录结构、页面与组件清单、状态与数据流、平台坑位 |

⚠️ **冲突裁决**：交互问题以 SRS-02 为准，契约问题以 ADD-06 为准，并回来改本文（代码先行、文档后随）。

---

## 2. 技术栈与构建

| 项 | 值 |
|---|---|
| 框架 | **Taro 4.1.9 + React 18** |
| 包管理 | **必须 pnpm**（混用 npm/yarn 会破坏 workspace 与 lock） |
| 构建 | `pnpm build:weapp`（约 30s）= `node scripts/gen-build-meta.mjs && pnpm exec taro build --type weapp` |
| 产物 | 仓库自己的 `dist/`；`project.config.json` 的 `miniprogramRoot` 指向 `./dist` |
| 图标库 | `lucide-react-taro` |
| UI 基础件 | `components/ui/`（shadcn 风格，**54 个**） |

### 2.1 ⚠️ commit ≠ 发货（交付前必做）

前端改完**必须重建 dist**，否则真机跑的是旧包。生效链：

```
pnpm build:weapp  →  开发者工具重新编译  →  真机调试「重新生成二维码并重新扫码」
```

（旧二维码连的是旧会话，扫了等于没更新。）

**验证 dist 新鲜度两步**：

1. `grep -c "特征串" dist/pages/<页>/index.js`（特征串 = 本次改动里的一个独有字符串）；
2. 首页底部「📦 包版本」角标 → 点击查看 `git：<commit>` 是否等于最新 commit。

`BUILD_META`（`src/build-meta.ts`，构建时由 `scripts/gen-build-meta.mjs` 生成，**勿手改**）提供 `commit` / `time` / `label` 三个字段，角标与弹窗都读它。

⚠️ 废弃副本 `D:/AI/Growing-Kids-miniapp` **勿再打开 / 同步 / 构建**。

---

## 3. 目录结构

```
src/
├── pages/          页面（15 个页面路径，4 Tab：首页 / 复习本 / 资料库 / 记忆）
├── components/     业务组件 37 个 + ui/ 基础件 54 个
├── services/       api / auth / cache / chat / memory / net / types / wake
├── utils/          answer-merge / latex / privacy / url / use-caret
├── lib/            hooks/ measure / platform / theme / use-selection / utils
├── types/          全局类型
├── assets/         ⚠️ 只有 TabBar 图标（其余图片一律走对象存储）
├── shared/         auth-token 等前后端共用约定
├── build-meta.ts   构建时生成（勿手改）
└── app.config.ts / app.tsx / app.css
```

**准入条件（写新文件前先看放哪儿）**：

| 目录 | 放什么 | 不放什么 |
|---|---|---|
| `pages/` | 有路由、有页面配置的页面 | 复用组件 |
| `components/` | 被 ≥2 处复用、或体积大到必须拆的业务块 | 纯展示的基础件（放 `ui/`） |
| `components/ui/` | 无业务语义的基础件（button、dialog…） | 业务规则 |
| `services/` | 网络与身份，**唯一的后端出入口** | UI 逻辑 |
| `utils/` | 纯函数（无 React、无网络） | 有副作用的东西 |
| `lib/` | React hooks 与主题等运行时设施 | 纯函数（放 `utils/`） |
| `assets/` | **仅 TabBar 图标（8 个 PNG）与新手帮助配图**（`assets/help/flow-*.png` 3 张，D-277） | 任何内容图片 |

---

## 4. 页面清单

TabBar 四项：首页 / 复习本 / 资料库 / 记忆（`selectedColor: '#0B7A55'`）。共 **15 个页面路径**。

| 页面 | 路径 | TabBar | 职责 | 入参 | 离开/返回行为 |
|---|---|---|---|---|---|
| **index** | `pages/index/index` | ✅ 首页 | 统一收件箱（最近题目）：筛选、搜索、加复习本、删除、跳详情；首页最近题目分页 `INBOX_PAGE_SIZE=20` / `loadMoreInbox` / `pages` 保住已翻页数 / `onScrollToLower` + 底部可点（D-268） | — | 从详情返回**按 id 锚回**原位（`inboxRef` 收敛 total，D-271） |
| **subject** | `pages/subject/index` | ✅ 复习本 | 顶部两视图：**科目**（复习本列表 + 学科管理 + 合成 PDF/Word 四选弹层）／**导出资料**（导出物列表、按 Word/PDF 筛选、打开、改名、批量删除）。两视图各持一套 `useSelection`；`range=auto` 锚点 `reviewCtxKey(subjectId,kw,tag,due)`（D-268） | — | 同上 |
| **summary** | `pages/summary/index` | — 二级页（复习本「科目」视图顶部「汇总生成」进入） | **只做汇总生成**：时间段 × 学科 × 是否含已掌握 → 预览成卷 → 导出练习卷／答疑版；`manualIds` 手动导出、`previewSeqRef` 守卫（D-271）；默认文字+内嵌切图（D-270）、同题多图并排（D-272） | — | 筛选条件变化自动重新生成 |
| **memory** | `pages/memory/index` | ✅ 记忆 | 成长记忆列表（分类/时间筛选） | — | 同上 |
| **library** | `pages/library/index` | ✅ 资料库 | 资料库：上传/导入文档、文件夹树（面包屑+子文件夹+目录抽屉）、标题搜索、批量移动/命名/删除（D-274）、选取作为答案附件 | — | — |
| **detail** | `pages/detail/index` | — | 题目详情：题干/答案/解析编辑、图片管理、错因、AI 讲解、母卷（原卷）核对入口（D-300） | `id` | 返回时写 `restoreItemIdRef` |
| **recognize** | `pages/recognize/index` | — | **录入主流程**（四模式：快速录入 / 自动分题 / 题答同传 / 导入文档；面客统一「题答同传」，D-316；定位即标注 D-315；根 `ScrollView#recognize-scroll` 高度 `calc(100% - 1px)` 与 `FramedInput` 自绘占位 D-317/318） | — | 最大页面 |
| **guide** | `pages/guide/index` | — | 新手帮助（11 主题任务卡 / 合法 `?topic=` / 搜索 3 推荐 / 图文 `HELP_FIGURES`，D-273/276/277） | `?topic?` | 「去这里」tab 走 `switchTab` 不带 query |
| **doc-editor** | `pages/doc-editor/index` | — | 资料文件内容编辑（PDF 页面管理：缩略图/调序/增删页，D-301；Word 保真改写） | `id` | — |
| **privacy** / **agreement** | `pages/privacy/index`、`pages/agreement/index` | — | 隐私政策 / 用户协议（上线验收要求，配合 `guardPolicy`+`guardPrivacy` 串行） | — | — |
| **memory/detail** | `pages/memory/detail` | — | 记忆详情 | `id` | — |
| **memory/edit** | `pages/memory/edit` | — | 记忆编辑（正文 + 媒体） | `id?` | — |
| **profile** | `pages/profile/index` | — | 账户：登录/登出、身份信息、年级设置、配额、清空缓存 | — | — |
| **scan-login** | `pages/scan-login/index` | — | H5 扫码登录的手机端落地页（授权） | `token` | — |

⚠️ `recognize` 未挂在 TabBar，从首页「+」进入——这是刻意设计：录入是**重流程**，不该占一个常驻入口。
⚠️ 智能客服 `pages/chat/index` 与知识库管理 `pages/chat/admin` 已于 2026-11-14（D-058）连同源码删除，个人主体下 AI 助手对用户不可用，⛔ 不要再注册回来。

---

## 5. 组件清单

### 5.1 业务组件（37 个；下表列核心 22 个，其余为共享弹层/看板/文件夹/帮助等收口组件）

| 组件 | 用途 | 复用页 | 行数 |
|---|---|---|---|
| `image-editor` | **图片编辑主件**：裁剪 / 自动调正 / 智能高清 / 去手写 / 旋转 / 黑白 + 保存分流 | recognize、detail、index | **2814**（最大） |
| `answer-editor` | 答案编辑（附件：图/文档/文本） | detail | 525 |
| `wrongq-box-editor` | 错题框选编辑器（整卷/分栏模式的框叠加与调整） | recognize | 400 |
| `review-item-card` | 复习本列表卡片（**必须渲染题面图**） | subject | 300 |
| `wrongq-ocr-panel` | 识别结果面板（逐条校对） | recognize | 217 |
| `filter-header` | 筛选头（学科 / 标签 / 时间范围） | index、subject、library、memory | 207 |
| `math-symbol-bar` | 公式符号输入条（四个页签） | detail、recognize、memory/edit | 206 |
| `wrongq-text-panel` | 识别文本草稿面板 | recognize | 163 |
| `material-picker` | 资料库选取器（选作答案附件） | detail、recognize | 131 |
| `privacy-gate` | 隐私授权弹窗（全局，同意键是原生 button + `openType=agreePrivacyAuthorization`） | 全局 | 121 |
| `subject-picker-sheet` | 学科选择底部弹层 | detail、recognize、index | 83 |
| `range-picker` | 时间范围选择 | index、memory | 87 |
| `rename-dialog` | 重命名弹窗 | library、document | 82 |
| `answer-solution-editor` | **答案 + 解题过程合并编辑器**（详情页用） | detail | 77 |
| `math-text` | 公式文本渲染（无公式走 Text，含公式走 RichText） | 全局 | 66 |
| `selection-bar` | 多选操作条（含 `CheckDot` 复选点） | index、library、recognize | 63 |
| `answer-sheet` | 答题卡展示 | detail | 59 |
| `subject-badge` | 学科色标 | 全局 | 55 |
| `segmented-tabs` | 分段页签 | recognize、document | 45 |
| `memory-card` | 记忆卡片 | memory | 175 |
| `qr-login-modal` | 扫码登录弹窗（H5 侧） | — | 179 |
| `question-card` | 题目卡片（**转发壳**，实际逻辑在 review-item-card） | index | 12 |
| `framed-input` | 通用带框输入框（`ui/input` 样式适配层；自绘占位、显式几何、`alwaysEmbed` 仅 iOS；D-307/315/316/317/318） | 识别页 / 筛选头 / 重命名弹窗等 | — |
| `bottom-sheet` / `modal-dialog` | 共享弹层壳（D-308/314） | 全局 | — |
| `folder-picker-sheet` / `action-sheet` | 资料库与我的文档共享文件夹选择与页内菜单（D-274） | library / subject | — |
| `help-entry` / `inline-help-link` | 帮助入口与空态引导链接（D-273/275/276） | 6 页页头 + 空态 | — |
| `page-sort-manager` | PDF 页面管理全屏组件（3 列缩略图/拖动调序/增删页，D-301） | doc-editor | — |

### 5.2 三个必须展开的重点

**① 列表卡片（`review-item-card` / `question-card`）**

- **必须渲染题面图**——只显示题干文字会让"图片题目"看起来像空条目；
- 「…」菜单项集合**各页一致**：加/移出复习本、改学科、删除、导出；
- 卡片本身不持有写逻辑，通过回调交给页面（便于页面统一走 `silent` + `invalidateAfter`）。

**② `image-editor`：保存分流（易错）**

| 来源 | 保存行为 |
|---|---|
| `kind=image` 条目 | 原位替换该条目的 `file_key` |
| 题目条目 | 替换题面图（`content.question_images`） |

⚠️ **两者都不新建条目**；上传 purpose 用 **`attach`**——用 `save` 会重复建一条"最近题目"，首页同一题显示两行。

**③ `answer-solution-editor` + `utils/answer-merge.ts`**

详情页的答案与解题过程**合并为一个编辑框**：页面持唯一草案 `answerDraft`，保存时按行首「解析：」等小标题切回 `content.answer` / `content.solution`。

⚠️ **铁律：子组件不得持有第二份可编辑副本**——那正是"点了保存没存上"的根因。详见 12.4。

---

## 6. 状态管理与数据流

### 6.1 不引入全局状态库

**以局部 `useState` 为主**，不引入 Redux / Zustand / MobX。理由（ADD-04 ADR）：项目规模与单人维护成本下，全局状态库带来的收益小于其心智负担；跨页通信用下列三种轻量方式已够。

### 6.2 跨页通信方式

| 方式 | 适用 | 禁用 |
|---|---|---|
| **URL 参数** | 传 id、mode 等少量标量 | 传对象/数组（长度与转义都不可靠） |
| **缓存（SWR 域）** | 读数据的跨页共享 | 当作写通道（写必须走接口） |
| **ref + `useDidShow`** | 返回时恢复滚动位置 / 触发一次刷新 | 存放业务状态（页面销毁即失） |

### 6.3 数据流向（单向）

```
页面/组件  →  services/api.ts（唯一后端出入口）  →  Network.request
                     ↕
              services/cache.ts（SWR 缓存，api 层内部收口）
```

⚠️ **页面不直接碰缓存**：读缓存、写缓存、失效缓存全在 `api.ts` / `auth.ts` 里完成。页面只管调 API 与渲染——这是保证"失效不漏"的结构性前提。

---

## 7. 服务层（`src/services/`）

| 文件 | 职责 | 行数 |
|---|---|---|
| `api.ts` | **全量业务接口**（唯一后端出入口）+ `invalidateAfter` 写后失效收口 + `withTimeout` 超时包装 | 1648 |
| `auth.ts` | 身份状态与三个切换点（login / applyLoginUser / logout），切换必 `clearAllCache()` | 237 |
| `cache.ts` | SWR 缓存：key 结构、TTL、LRU、按域失效（详见 DD-13 第 2 章） | 139 |
| `net.ts` | 请求头构造（`buildHeaders` 注入三个身份头）、响应头捕获（`captureUserId`）、`openStorageFile` 打开文档 | 133 |
| `wake.ts` | 后端保活：探测失败自动唤醒并重放请求（配合 `wake-server`） | 119 |
| `memory.ts` | 成长记忆的本地草稿与媒体处理 | 288 |
| `chat.ts` | 对话流式处理 | 38 |
| `types.ts` | 服务层共享类型 | 18 |

### 7.1 `net.ts` 要点

- 统一 **`/api` 前缀**（后端 `setGlobalPrefix('api')`）；
- 身份头三件套：`X-Auth-Token`（服务端签发，**优先**）> `X-User-Id`（过渡兼容）> `X-Device-Id`（设备锚点）；
- `captureUserId(res)` 从响应头回捞 `X-User-Id` 与续签后的 `X-Auth-Token` 并覆盖本地 ⇒ 滑动不过期；
- ⚠️ **打开文档必须传 `file_key` 走代理** `/api/storage/files/{key}`：手机直连 Supabase 新加坡实测 60s 超时。失败兜底 = 复制公网 URL 到剪贴板。

### 7.2 上传要点

```ts
uploadFile(filePath, {
  purpose: 'save' | 'temp' | 'memory' | 'attach',   // ⚠️ 见 ADD-05 5.4 语义表
  archiveTo: 'library',                              // 可选：图片也归档到资料库
  fileName: '真实文件名.pdf',                        // ⚠️ 中文名必须走 formData.original_name
})
```

⚠️ **中文文件名**：微信 `uploadFile` 的 multipart filename 取的是临时路径名（`tmp_xxx.pdf`），后端拿不到真实名。必须走 `formData.original_name`（表单字段值 UTF-8 安全，不像 `Content-Disposition` 头会被按 latin1 读成乱码）。

⚠️ **客户端粗压**：上传前压到长边 ≤1600 / q80。服务端仍会 sharp 精压（权威压缩点），客户端压缩失败**不影响最终体积**。

---

## 8. 缓存与数据加载（页面侧用法）

机制见 DD-13 第 2~5 章，此处只写**页面侧调用约定**：

1. **进入即读缓存**：`useEffect` 里先 `cacheGet` 同步渲染首帧，再后台请求刷新；
2. **刷新回调**：请求成功后 `cacheSet` 回写；
3. **静默更新**：列表内写操作一律 `load({ silent: true })`；
4. 🔴 **写操作后必须 silent**：不 silent 会走骨架屏 → 滚动位置丢失（DD-13 第 5 章）。

---

## 9. 列表滚动位置保持

两套机制配合，**缺一不可**：

| 机制 | 治理场景 | 实现要点 |
|---|---|---|
| **silent 刷新** | 列表内操作（不跨页） | `load({ silent: true })`，见 DD-13 第 5 章 |
| **按 id 锚回** | 从详情页返回（跨页） | `restoreItemIdRef` + `useDidShow` 单次恢复 |

### 9.1 按 id 锚回的实现

```ts
const scrollRef = useRef(0)                 // onScroll 里持续记录当前位置
const [scrollTop, setScrollTop] = useState(0)
const restoreItemIdRef = useRef('')         // handleOpen 时写入当前条目 id
const restoredRef = useRef(false)           // 只恢复一次，避免每次返回都跳

// useDidShow：
if (!restoredRef.current && restoreItemIdRef.current) {
  pendingRestoreIdRef.current = restoreItemIdRef.current
  restoredRef.current = true
}
// 数据到位后：createSelectorQuery 量出该条目的 top，算出目标 scrollTop
```

⚠️ **Taro 受控 `scrollTop` 的坑**：值不变不触发滚动 ⇒ 必须先偏移再归位（先设一个不同的值，再设目标值）。

⚠️ **恢复判定只看 `restoreItemIdRef`**：列表内操作不写它 ⇒ 不会误滚。

---

## 10. 数学公式与符号输入

### 10.1 为什么自研（`utils/latex.ts`）

katex / temml 在小程序 rich-text 环境**不可用**：无 SVG、无伪元素、无自定义字体。因此自研零依赖实现：

- 渲染为 **vlist 布局**，根号用 `√` + `border-top` 近似；
- 不支持时**整行回退源码**（但编辑态绝不显示源码，见下）；
- 渲染出口组件：`math-text.tsx`——无公式行走普通 `Text`，含公式行进 `RichText`。

### 10.2 可读化双向转换

`latexToReadable` / `readableToLatex`：**编辑态绝不显示 LaTeX 源码**（家长看不懂 `\frac{x^2}{y_1}`）。

⚠️ 三个已知易错点（改前先跑用例）：

1. `takeLastAtom` 正则**必须认 `^{}` / `_{}`**，否则 `\frac{x^2}{y_1}` 回转崩坏；
2. 分数分母要**吞紧随的上下标**；
3. `→` 后跟非字母原子时**原样保留**。

⚠️ **不做全量回转**：`cases` / `aligned` 等复杂环境回转只能近似成纯文本。详情页保存时，**未改动的段沿用库里原 LaTeX**，只在用户改动处做可读↔LaTeX 转换（`utils/answer-merge.ts`）。

### 10.3 符号条（`math-symbol-bar.tsx`）

四个**固定**页签：常用符号 / 希腊字母 / 公式模板 / 常用序号；本机插入过 ≥1 个符号后最前动态置顶「我常用」（按 label 取当前 insert 覆盖历史串，见 D-240）。**四个页签统一网格排列、三行可视 + 上下滑动**——D-240 给公式模板页补 `wrap: true`，此前只有常用/希腊是网格、模板为单行横滑。常用符号 81 个（D-239 由 55 补全，按 Ⅰ关系…Ⅷ箭头 重排）、公式模板 17 个；单一真源 `src/components/math-symbol-bar.tsx` 的 `SYMBOL_PAGES`，⛔ 别在别处另写符号表。插入位置**跟随光标**。

⚠️ **光标位置只记 ref，绝不写进 state 再绑 `cursor`**——微信原生 textarea 收到 `cursor` 变化会重定位，输入法组词/回车场景给的位置不可靠（缺省 `-1` ≈ 定位末尾）。统一用 `utils/use-caret.ts`，`cursor` **400ms 用过即撤**，只有程序化插入/微调时短暂下发，手指点击定位归原生（D-225/D-226）。插符号统一走 `lib/use-symbol-insert.ts`（`hideKeyboard→60ms→write+focusAt`），光标标记用 **U+0001**，⛔ 不用 `|`（与绝对值竖线冲突，D-240）。符号栏头部另有 ← → 单字符微调键（`useCaretNudge()`，D-241），用于绕开 iOS 词边界吸附，⛔ 只说"提供逐字符微调手段"，不说"已解决 iOS 光标问题"。

### 10.4 测试手法

`latex.ts` 保持**零 import** ⇒ 可 `npx tsc` 单编后用 node 直接跑用例（不需要小程序环境）。

---

## 11. 图片编辑与保存链路

### 11.1 入口

列表点图片 / 详情页题面图 / 答案图 / `kind=image` 条目。

### 11.2 动作

裁剪 · 自动调正 · 智能高清 · 去手写 · 旋转 · 黑白（算法与管线见 DD-10）。

### 11.3 保存分流（易错，已在 5.2 展开）

| 来源 | 行为 |
|---|---|
| `kind=image` 条目 | 原位替换该条目 `file_key` |
| 题目条目 | 替换题面图 `content.question_images` |

均**不新建条目**；上传 purpose 用 `attach`。

### 11.4 删除图片

**全量替换对应 key 数组**（后端 `PUT /api/timeline/:id` 是局部合并 ⇒ 传新数组即删除），只**解引用**不物理删文件（物理删由 GC 依 `ref_count` 决定，见 ADD-05 第 9 章）。

---

## 12. 平台坑位清单

### 12.1 ⚠️ `<Text>` 不绑 `onClick`

Taro 的 pure-text 处理会崩。⇒ **交互元素一律 `<View onClick>`**，`Text` 只用于展示。

### 12.2 ⚠️ render 相位 setState 被丢弃

曾导致弹窗空白。⇒ 副作用必须进 `useEffect` + `cancelled` 守卫：

```ts
useEffect(() => {
  let cancelled = false
  load().then((d) => { if (!cancelled) setData(d) })
  return () => { cancelled = true }
}, [dep])
```

### 12.3 ⚠️ 首帧数据为 null

详情页曾整页崩。⇒ 子组件必须 `{item && <Child/>}` 延迟挂载，或内部全程可选链。

### 12.4 ⚠️ 光标跳末尾（详情页编辑）

**禁止在 `onInput` 里把光标写进 state 再绑 `cursor`**（见 10.3）。统一 `use-caret.ts`，`cursor` 用过即撤（400ms）。iOS 点连续字母串落词首/词尾是**系统词边界吸附**（D-241，非 bug），用符号栏 ← → 微调键绕开，⛔ 不得坐标→索引硬写 `cursor` 重走 D-213/214/217 老路。输入框统一一条路、两端同一份代码（D-226），⛔ 无 iOS 特判/platform 分支。

### 12.5 ⚠️ Textarea 默认 140 字截断

微信小程序 `textarea` **默认 maxlength = 140**，不显式给 `-1` 即静默截断。`components/ui/textarea.tsx` 已默认 `maxlength={-1}`；新增长文本输入无需再写，除非要限长。

### 12.6 ⚠️ `downloadFile` 默认 60s 太久

显式 `timeout: 30000`；失败兜底复制链接到剪贴板（比干等 60s 体验好，也便于诊断）。

### 12.7 ⚠️ Android 原生 input 在整屏 ScrollView 内错位与占位重影（D-317 / D-318）
- **根因**：`always-embed` 微信官方「仅在 iOS 下生效」，华为 ALT-AL10 / Android 12 无效。Android 真因＝原生 input 位于占满整屏高度的 ScrollView 内，内部滚动（`kb.reveal` 写 `scrollTop`）时主文字层与占位图层坐标错位、飘出框外；`placeholder` 属独立系统图层，滚动后旧坐标残影不清。
- **处置**：① 识别页根 `<ScrollView id="recognize-scroll">` 去 `h-full`，改 `style={{ height: 'calc(100% - 1px)' }}`（⛔ 改回 100%/100vh/h-full）；② `FramedInput` **不向原生 Input 传 `placeholder`/`placeholderClass`**，改 WebView 层自绘占位（`!value && placeholder`、`position:relative` 外层 + `absolute pointer-events-none` 容器，`left/right: paddingX+1`、`top:1`、`height/lineHeight: innerHeight`、`text-muted-foreground`、单行省略）；③ 保留 D-316 内层显式几何（`innerHeight = height - 2`）与可选 `alwaysEmbed`（仅 iOS 同层）。调用方占位文案全部保留，`ui/input` 未改。

### 12.8 ⚠️ 60s 硬顶与图片量取 / 像素单一真源（D-198/199/200/229/231~234）
- **60s 硬顶**：`Network.request` 必显式 `timeout ≤55s`；`auto`＋`enhance+x2` 走 `POST /api/jobs`（单一判据 `shouldUseImageJob()`）；⛔ 全局关 OCR／拆 x2 守门。
- **图片量取**：`getImageInfo` 对 WebP `fail invalid` ⇒ 唯一 `lib/image-measure.ts`（⛔ 裸调／按扩展名猜；失败先 `hideLoadingSafe()`）。几何不吃 1280 预压；`sr_scale` 缺省 1；`conformSize` 只缩不放；仅高清扩展才 `displayMaxEdge=2400`；⛔ `key` 指 `original`。
- **像素单一真源**：`shared/preset-pixels.ts` 唯一 + `sync-preset-pixels.mjs` 生成副本（`preset:check` 阻断）；⛔ 在 `image-editor.tsx` 再写一套；黑白＝高对比灰阶，⛔ 硬二值化。

### 12.9 其它

| 坑 | 处置 |
|---|---|
| 域名校验 | 生产必须在 mp 后台配 request 合法域名；`urlCheck:false` **仅开发** |
| ⚠️ 开发版豁免 ≠ 体验版豁免 | 三个断层（打包裁图标 / 隐私未声明 / 密钥）**首次真点「上传」时才集中爆发**，见 QA-16 第 4、7 章 |
| `packOptions.ignore` 不得忽略 `./assets` | TabBar 图标在 `dist/assets/tabbar/`；**只在上传/预览生效、编译无感** ⇒ 本地看不出来 |
| 包体积 | 主包 < 2MB；图片一律走对象存储，本地只留 TabBar 8 个 PNG 与帮助配图 3 张（独立 `dist/assets/help/*.png`，`imageUrlLoaderOption` limit:0） |
| 真机与模拟器差异 | 后端域名 `PROJECT_DOMAIN`（缺省 `http://127.0.0.1:3001`）；真机调试为同机 L3 或局域网后端，需同 Wi-Fi + 防火墙放行；`STORAGE_PUBLIC_BASE_URL=https://deep-root.cn`，`:8080` 是 Caddy，真健康打 `:3000/api/health` |
| 基础库 | 真机实测微信 8.0.81 / 基础库 3.18.3（1094，华为 ALT-AL10 / HarmonyOS 31）；只做回归 |
| `src/` 下禁用 `process.env` | lint 规则 `no-restricted-syntax`；跨平台判断用 API 存在性检测（`lib/platform.ts`） |

---

## 13. 性能与包体积

- **主包限制 2MB**，当前约 1.57 MB（2026-12-24，含 3 张新手帮助配图 230 KB）；
- **图片资源一律走对象存储**，本地 `assets/` 只有 TabBar 图标 8 个 PNG；
- 长列表分页 + `ScrollView`；列表图片用 `thumb_key`（WebP ≤400 宽）；
- 首屏走 SWR（0 网络等待）；
- 完整基线、优化记录与回归检查项见 **DD-13 第 1、8、9 章**。

---

## 14. 年级筛选与升学提示（`P-005` / `D-008`）

**参与页面（只有三处，其余页面一律不碰年级）**

| 页面 | 职责 |
|---|---|
| `pages/profile` | 唯一**写入**入口：`Picker` 选 12 档 + 「暂不选择」；学年到期时显示升年级建议（可升 / 先不升 / 关闭） |
| `pages/index` | 按年级检索题目；无年级时给**一次**轻提示 |
| `pages/library` | 按年级检索资料；标题行右侧一个状态开关 |

⚠️ **复习本、成长记忆、识别页都不传 `grade`**：到期复习必须看到**所有**到期题，被年级筛掉就等于漏复习；记忆与年级无关。

**六条实现要点（改这块必读）**

1. **缓存 key 必须带 `grade`**：`cacheListKey('tl', {scope, subjectId, grade, pageSize})`。漏了就会"切年级后仍显示上一档的结果"，用户判定为"筛选没用"。
2. **进页面先对齐年级再拉列表**：`getSettings()` → 拿到 `grade` → `load({grade})`。若先 `load()` 再改 grade，会先渲染全量再被筛掉，一眼看去像数据错乱。设置接口很轻，这一次 RTT 值。
3. **年级只做"优先"，不做出路封死**：两个列表页都必须有一个随时能回到全量的开关（首页 `✕ 显示全部年级`、资料库 `· 显示全部`）。**任何筛掉用户内容的界面，必须自带回退路径。**
4. **扩散时给条目打年级徽章**：`ReviewItemCard` 的 `gradeTag` 只在 `gradeScope.spread && item.grade !== requested` 时传。用户需要知道"这道题不是你这个年级的、是从旁边年级捞来的"。
5. **提示是引导，不是门槛**（`GK-SRS-20a M11`）：文案「勾选年级后，优先找同年级的题目」+「去选择」+「✕」可关闭，关闭记在 `gk_grade_notice_off_v1`；**绝不拦截、绝不弹窗、绝不重复提醒**。
6. **降级**：`GET /api/settings` 失败时按 `grade = null` 走全量列表，只 `console.error`——年级取不到不能让题目/资料打不开。

**常量双份 + 一条断言**：`src/constants/grades.ts`（前端镜像）与 `server/src/shared/grade.ts` 是两份常量，**不跨端 import**（小程序端不能引服务端代码）。一致性由 M26「年级字典逐字一致」用例守着，H3 同步门只盯间隔表与导出口径。

**为什么不在详情页加"改年级"**：题目年级是**创建时快照**，升学不回溯。单条改年级属于"我发现标错了"的兜底，后端 `PUT /api/timeline/:id` 已支持 `grade`，前端暂不开放入口（避免用户以为"改年级"是批量迁移）。

---

## 附录 C · 历史沿革与决策来源索引

> 正文陈述当前前端结构与坑位规范；本附录集中登记版本变更、决策来源与演进沿革，决策全文见 `docs/design/method/decision-log.md`。

### C.1 版本沿革
- **v1.0（2026-10-27）**：正文完成，13 个页面 / 21 业务组件 / 49 ui，确立「commit ≠ 发货」与滚动位置两套机制。
- **v1.1（2026-11-04）**：`pages/subject` 改双视图、`pages/summary` 收窄为纯汇总生成页。
- **v1.2（2026-11-04）**：新增第 14 章年级筛选与升学提示（`P-005` / `D-008`）。
- **v1.3（2026-12-24，本次）**：按当前实现回写 4 Tab / 15 页面、37 业务组件 / 54 ui、录入四模式与题答同传、新手帮助与文件编辑、共享弹层/看板/文件夹收口、Android input 坑位与 60s 硬顶、像素与图片量取真源；新增附录 C 收敛历史沿革。

### C.2 近期决策来源索引（D-198 ~ D-318，节选与本前端层相关者）
| 决策 | 内容 | 落地位置 |
|---|---|---|
| D-198/199 | 60s 硬顶、`/api/jobs` 异步判据 `shouldUseImageJob()` | §12.8 / ADD-06 §5.16 |
| D-200/229/231~234 | 像素单一真源 `preset-pixels.ts`、图片量取 `image-measure.ts`、几何/贴边/锐化与 adaptive | §11 / §12.8 |
| D-226~228 | 输入框一条路：⛔ iOS 特判、框高只由内容决定、`reveal(measureSelector)`、`flushSync()` | §12.4 / §12.7 |
| D-268/271/272 | 首页最近题目分页、复习本锚点、稳定排序、同题多图并排 | §4 / §5.1 |
| D-273~277 | 新手帮助 P1–P3（11 主题 / 图文 / 新手上路状态机 / 说明书同步） | §4 `guide` / §5.1 |
| D-274/275 | 我的文档对齐资料库、帮助入口并入 6 页页头 | §4 `library` / §5.1 |
| D-301 | 编辑内容页 PDF 页面管理（`page-sort-manager`） | §4 `doc-editor` / §5.1 |
| D-308~314 | 弹层壳、列表、选图、看板、文件夹、几何工具与 `callApi` 共享收口 | §5.1 |
| D-315~318 | 定位即标注、题答同传更名、Android 根 ScrollView `calc(100% - 1px)`、自绘占位 | §4 `recognize` / §5.1 / §12.7 |

---

## 变更记录（历史沿革）

| 版本 | 日期 | 变更摘要 |
|---|---|---|
| v0.0 | 2026-10-24 | 建立提纲（待审） |
| v1.0 | 2026-10-27 | **正文完成**：技术栈与「commit ≠ 发货」验证两步、目录结构与准入条件、13 个页面清单（TabBar 归属与返回行为）、21 个业务组件清单与三个重点展开、状态管理与单向数据流、服务层逐文件职责与上传要点、滚动位置两套机制、公式自研与三个易错点、图片保存分流、平台坑位 7 条 + 其它 6 条 |
| v1.1 | 2026-11-04 | **`pages/subject` 改为双视图**（科目 / 导出资料），`pages/summary` 收窄为纯汇总生成页。记录两条实现要点：① 两视图**各持一套 `useSelection`**（共用会把「已选 N 道题」带进资料列表，删除时对象与计数对不上）；② 固定顶栏高度**运行时实测**（`#gk-topbar` boundingClientRect）而非写死——标签行只在 `tagPool` 非空时渲染、两视图头高度不同，实测同一份代码两次量到 189 与 237 两个值 |
| v1.2 | 2026-11-04 | **新增第 14 章「年级筛选与升学提示」（`P-005` / `D-008`）**：三个参与页面与各自职责（profile 唯一写入口 / index / library），显式列出**复习本、成长记忆、识别页都不传 grade**（到期复习不能被年级筛掉）；六条实现要点（缓存 key 必带 grade、先对齐年级再拉列表、必须带回退开关、扩散打年级徽章、提示是引导不是门槛、settings 失败降级为全量）；常量双份 + M26 断言守一致性；说明为何详情页不开放改年级入口 |
| v1.3 | 2026-12-24 | 按当前实现回写：4 Tab / 15 页面、37 业务组件 / 54 ui、录入四模式与题答同传、新手帮助 `guide` 与 `doc-editor`、删除客服与知识库页；§4/§5 补分页、母卷、PDF 页面管理、共享弹层/文件夹/帮助组件；§12 新增 12.7 Android input 错位与自绘占位、12.8 60s 硬顶与图片/像素真源，§12.9/§13 更新过时数字；新增附录 C 收敛历史沿革，正文加阅读约定 |
