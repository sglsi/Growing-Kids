# GK-ADD-04 系统架构设计说明书

> 编号：GK-ADD-04 ｜ 版本：v1.2 ｜ 日期：2026-12-26 ｜ 状态：按当前实现回写（覆盖至 D-335）
> 读者：全体 ｜ 上游：SRS-01 ｜ 下游：全部 DD 文档、QA-16
> 定位：回答"系统怎么组织"。新接手者（人或 AI）读完本文应能定位任何功能落在哪个容器、走哪条链路。**含外部系统集成**（原 ADD-09 并入）。
> 编写原则：**以代码现状与生产实况为真相**；文中数量、端口、环境变量取自当前代码与配置快照，与本文冲突时以代码为准并回写本文。
> 阅读约定：正文只陈述**当前架构**（容器、链路、选型、约束、跨层约定）；版本变更、决策来源与演进沿革一律见**附录 B / 附录 C**。

---

## 1. 文档目的与读者

**本文边界**：

| 本文写 | 本文不写（去别处看） |
|---|---|
| 系统由哪些容器组成、谁依赖谁、数据往哪流 | 每个端点的入参出参 → **ADD-06** |
| 为什么这么选型、否决了什么 | 算法与阈值依据 → **DD-10** |
| 外部系统集成方式与失败降级 | 表结构与索引 → **ADD-05** |
| 全项目跨层约定与 ADR | 密钥与合规 → **ADD-07** |

**阅读顺序建议**：

- 新人（后端）：本文 → ADD-05（数据）→ ADD-06（接口）→ DD-09（后端实现）
- 新人（前端）：本文第 4/10 章 → ADD-06 → DD-08（前端实现）
- 运维/发布：本文第 5/9 章 → QA-16
- 排查故障：本文第 9 章（降级矩阵）→ QA-16 故障剧本

---

## 2. 架构目标与约束

### 2.1 业务目标（来自 SRS-01）

拍得快（一次拍照即入库）、找得到（三维检索）、复习得起来（复习本 + 间隔排程）、**举一反三**（错因归类 → 同类题 → 方法通法，最高目标）。

### 2.2 技术目标

| 目标 | 衡量方式 |
|---|---|
| 首帧快 | 列表优先读本地缓存再静默刷新（SWR），见 DD-13 |
| 识别准 | 双 OCR 引擎分工 + 人工框选兜底，见 DD-10 |
| 弱网可用 | 请求失败仅连接类错误触发后端唤醒 + 重放一次；业务错误不重试 |
| 单人可维护 | 模块按业务域划分；AI 协作为主，架构必须"读得懂、改得动、可回归" |

### 2.3 约束快照（当前环境的实测口径，**不是永久铁律**）

> **这一节的性质**：以下是本项目实际环境中**观测到的约束**，它们决定了当前的选型与实现形态。
> **平台规则、托管能力、网络条件、第三方配额都会变**——备案补齐、数据库换区/换供应商、配额提升，都会让某条约束失效。
> 因此本文**不把它们当作"必须照此执行"的硬规定**，而是作为"为什么这么做"的依据。
> **复核方法**：变更部署形态或引入新外部依赖前，重新实测下表"复核方式"一列；结论变化即回写本表并在附录 C.3 记 ADR。

| # | 约束（观测时点） | 当前的依据 / 影响 | 失效条件与复核方式 |
|---|---|---|---|
| C1 | 终端是微信小程序（包体积、域名白名单、UA 限制） | 前端走 Taro 跨端、请求域名必须白名单、不能用无备案域名 | 若新增 H5/App 端需重新评估；复核 `src/app.config.ts` 与微信后台域名配置 |
| C2 | 生产 API 自有已备案域名 `https://deep-root.cn` | 直连自有域名，经 Caddy 反代；不再依赖微信云托管 `callContainer` | 复核域名备案状态与 Caddy 配置 |
| C3 | 生产为腾讯云 L3 单机（`42.192.36.120`，4C4G/500GB 流量包） | NestJS / PostgREST / Caddy 同机 systemd 单元，OCR 侧车按需启动 | 机器或部署形态变化后重新实测 |
| C4 | 实例出口带宽 **5Mbps** | 实测 0.53–0.58MB/s、4 路并发不叠加 ⇒ 出口封顶；备份/上传按此规划，不归咎第三方网盘 | 升级带宽或换机型后重测；复核 `/proc/<pid>/io` 采样 |
| C5 | 数据库为**同机自建 PostgreSQL 17.11**（`127.0.0.1:5432`） | 无跨境 RTT、无 CF IP 封锁；`SUPABASE_*` 仅历史变量名，`supabase-dns-pin.ts` 仅历史代码保留 | 复核 `gk` 库连接串与 `postgrest` 单元 |
| C6 | 单人维护 + AI 协作 ⇒ 架构必须易理解、易回归 | "少抽象、显式 `user_id`、写操作收口"等约定 | 团队规模变化后重新权衡 |
| C7 | OCR 依赖仓库外 venv 与模型缓存（本机 `D:/AI/gk-ocr-env`） | venv 与缓存必须在仓库外，否则开发者工具文件监听耗尽句柄（EMFILE） | 迁移到容器部署后由镜像承载；复核 `OCR_VENV_DIR` 指向 |
| C8 | 第三方配额有限（ima 日配额按调用计数、零命中也扣；LLM 各有额度） | 决定持久化答案缓存 + 单题调用次数压缩 | 配额提升或改自建检索后失效；复核接口返回码与供应商后台 |

> 相关：被约束逼出来的具体决策见第 7.2 节"被否决方案"与附录 C.3 ADR。

---

## 3. 系统上下文图

```
                        ┌──────────────────────────┐
    家长 / 孩子          │      微信小程序（Taro）    │
   （主视角：家长）  ───▶ │  4 Tab · 15 页面 · 本地缓存 │
                        └────────────┬─────────────┘
                                     │ HTTPS /api（含唤醒重放）
                                     ▼
   ┌──────────────────────────────────────────────────────────────┐
   │              NestJS 后端（单进程，生产 3000 / 开发 3001）       │
   │  26 controller / 126 处理器 · 全局 /api · 身份中间件 · 统一信封  │
   └───┬───────────┬───────────┬───────────┬───────────┬──────────┘
       │           │           │           │           │
       ▼           ▼           ▼           ▼           ▼
  ┌────────┐ ┌──────────┐ ┌────────┐ ┌──────────┐ ┌────────────┐
  │Postgres│ │OCR 引擎   │ │ima 知识库│ │LLM 供应商 │ │百度网盘     │
  │PG+files│ │（Python） │ │（可选） │ │扣子/混元/ │ │（资料库归档）│
  │        │ │9301 / 9300│ │        │ │DeepSeek  │ │            │
  └────────┘ └──────────┘ └────────┘ └──────────┘ └────────────┘
       ▲           ▲                                   │
       │           │                                   ▼
       │           │                          家长在电脑网盘查看
       │      ┌─────────┐
       └──────│微信开放 │ 登录 code2session / uploadFile
              │平台     │
              └─────────┘

   另：唤醒服务（node，3002）—— 本机开发态后端没起来时由前端触发拉起后端
```

| 外部实体 | 谁依赖它 | 数据方向 | 说明 |
|---|---|---|---|
| 微信小程序 | 家长/孩子 | ⇅ | 唯一终端形态（本期）；H5 仅调试与扫码登录落地页 |
| NestJS 后端 | 小程序 | ⇅ | 唯一对外 API；前端不直连任何第三方 |
| 自建数据层（PostgreSQL + PostgREST） | 后端 | ⇅ | 业务库 + 对象存储同机部署，无跨境链路；变量名沿用 `SUPABASE_*` 纯属历史命名 |
| OCR Python 进程 | 后端 | ⇅ | 快速引擎常驻（工具式）、精准引擎侧车（HTTP 9301），legacy 备份 9300 |
| ima 知识库 | 后端 | → | 仅 `mode=kb` 可选补充；⚠️ 订阅库不可通过 API 检索（见 9.3） |
| LLM 供应商 | 后端 | → | 扣子 → DeepSeek → 混元 降级链；也用于图生图兜底 |
| 博查搜索 | 后端 | → | `mode=search` 联网检索 |
| 微信开放平台 | 后端/小程序 | ⇅ | 登录、上传下载 |
| 百度网盘 | 后端 | → | 资料库归档副本（可关闭），主存储不受影响 |
| 唤醒服务 | 小程序/本机 | ⇅ | 后端存活保障（本机开发态），不参与业务数据 |

---

## 4. 容器视图

| 容器 | 技术栈 | 职责 | 端口 | 协议 | 关键依赖 |
|---|---|---|---|---|---|
| 小程序前端 | Taro 4.1.9 + React 18 + Tailwind 4（weapp-tailwindcss）+ 54 个本地 shadcn 风格组件 | 4 Tab / 15 页面；拍照、编辑、复习、导出 | — | HTTPS `/api` | `PROJECT_DOMAIN` 编译期常量 |
| NestJS 后端 | NestJS 10（Express 适配器），26 controller / 126 处理器 | 业务编排、身份、存储、OCR 调度、AI 编排 | 3000（生产，经 Caddy 8080）/ 3001（本机开发） | HTTP JSON + multipart | 自建 PG/PostgREST、OCR、LLM |
| OCR 常驻（fast） | Python（venv 外置）+ RapidOCR，`--loop` 工具式调用 | 快速识别（默认路径） | — | 子进程 stdin/stdout | venv、模型缓存 |
| OCR 侧车（precise） | Python + PaddleOCR PP-StructureV3（FastAPI） | 精准识别、版面分析、摆正 | 9301（legacy 9300） | HTTP `/healthz` `/ppsv3` | venv、`OCR_VENV_DIR` |
| 唤醒服务 | Node ESM 脚本（`scripts/wake-server.mjs`） | 后端未运行时按需拉起；`/status` `/wake` `/wait-ready` | 3002 | HTTP | Node、OCR 环境变量 |
| 数据库 | **PostgreSQL 17.11（自建，与后端同机）** | **约 29 张业务表** + `schema_migrations`（生产入账 45 条迁移、代码库 47 个迁移文件；清单见 GK-ADD-05 §3） | 5432（仅监听 `127.0.0.1`） | HTTP PostgREST（经 Caddy 8080） | `SUPABASE_URL`、`/etc/postgrest/gk.conf` |
| 对象存储 | **本机盘**（生产 `/var/lib/gk/storage`，`STORAGE_DRIVER=local`） | 图片、文档、导出产物 | — | HTTPS（`STORAGE_PUBLIC_BASE_URL=https://deep-root.cn`）/ 本地文件 | `STORAGE_DRIVER`、`STORAGE_LOCAL_DIR` |
| 百度网盘（可选） | OpenAPI | 资料库归档副本 | — | HTTPS | AppKey/Secret/refresh_token |

**子进程与窗口纪律**（本机开发态）：所有 Python 派生一律走 `pythonw.exe`（`ocr/python-gui.ts` 的 `toGuiPython()`）+ `windowsHide`，避免控制台窗口弹出；唤醒服务**不得派生任何子进程**（探活用 `process.kill(pid,0)` 与 TCP）。详见 QA-16 与项目记忆。

---

## 5. 部署视图

| 环境 | 前端 | 后端 | 存储 | 关键前提 / 备注 |
|---|---|---|---|---|
| 本地联调 | 微信开发者工具（真机需同 Wi-Fi） | `http://192.168.3.242:3001`（`PROJECT_DOMAIN`）+ 唤醒服务 3002 | `STORAGE_DRIVER=local` | 防火墙放行 3001/3002；`urlCheck:false`；真机改构建需重新扫码 |
| 体验版 | 同本地联调地址 | 同上 | local | 每次新构建需重新生成二维码 |
| **生产（已上线）** | 微信小程序（体验版/正式版） | **腾讯云 L3 `42.192.36.120`**：`gk-api`(:3000) → `Caddy`(:8080/443, `https://deep-root.cn`) | **本机盘 `/var/lib/gk/storage`**（`STORAGE_DRIVER=local` + `STORAGE_PUBLIC_BASE_URL=https://deep-root.cn`） | 详见 §5.1；服务 `gk-api` / `postgrest` / `caddy` 三个 systemd 单元；出口 5Mbps |

### 5.1 生产实况

> 这一段是**实测记录**，不是设计意图。凡与上文任何"规划"表述冲突，以此为准。

```
小程序 ──https──▶ Caddy :8080/:443 (deep-root.cn)
                    │ 剥离 /rest/v1 前缀，反代两条上游
                    ├─▶ gk-api   :3000  (NestJS, systemd: gk-api)
                    └─▶ PostgREST:3001  (systemd: postgrest, /etc/postgrest/gk.conf)
                              │
                              ▼
                     PostgreSQL 17.11 :5432  库 `gk`（29 表 / 45 迁移入账）
                     + gk-ppsv3 侧车 :9301（PaddleOCR，空闲 15min 自动 stop）
                     + legacy OCR :9300
```

| 项 | 实际值 |
|---|---|
| 数据库 | **自建 PostgreSQL 17.11**（非 supabase 云；变量名 `SUPABASE_*` 是历史命名） |
| 后端访问数据 | `@supabase/supabase-js` → `http://127.0.0.1:8080`（Caddy）→ PostgREST → PG |
| 存储 | `local`，`/var/lib/gk/storage`，公网基址 `https://deep-root.cn` |
| 备份 | `/var/lib/gk/backups`，GKBK v1 全流式；db 每天窗口 06:35 / files 周日 07:30（见 OPS-18） |
| 带宽 | 实例出口 5Mbps（实测 0.53–0.58MB/s、并发不叠加），备份/上传以此为容量上限 |
| ⛔ 本机直连 | PG 只监听 `127.0.0.1`，公网仅开 22/80 ⇒ 查数、迁移、删数据**必须 ssh 上 L3 执行** |

**配置要点**：

- `PROJECT_DOMAIN`：编译期注入（`config/index.ts`），H5 端强制空串走 devServer 代理；小程序端取 `process.env.PROJECT_DOMAIN`，缺省 `http://127.0.0.1:3001`。
- `STORAGE_DRIVER=local`：配上 `STORAGE_PUBLIC_BASE_URL=https://deep-root.cn` 即输出 https 公网直链，无需对象存储桶。
- 本机 OCR 与唤醒服务：`OCR_VENV_DIR`、`PADDLE_PDX_CACHE_HOME`、`XDG_CACHE_HOME` 三项必须在仓库外；由唤醒服务拉起后端时注入。
- 密钥：`.env.secrets` → `encrypt-env.mjs` 加密为 `.env.secrets.enc` 后随部署包上传，启动时解密（见 ADD-07）。
- **删前备份 + 只覆盖点名文件**：换 `dist` 需全量 build → sha256 → 备份旧 → `install -o gk -g gk -m 644` 只覆盖点名文件 → 复比零差异 → 才重启（漏 `ocr-engine/*.py` 会静默降级）。`commit ≠ 发货 ≠ 生产有代码`。

---

## 6. 运行时视图（关键链路时序）

> 只画链路与责任边界，不展开实现（实现见对应 DD）。

### 6.1 上传与存储

```
小程序 chooseImage → /api/upload (multipart: file + purpose + original_name)
  → 配额预检（413 QUOTA_*）
  → 压缩/缩略图 → 内容 hash 去重（命中则复用，不重复占空间）
  → 落对象存储（key 内容寻址）
  → purpose 分流：save → 建条目（图片→timeline / 文档→library；archive_to=library 时图片也进资料库）
                  temp  → 24h GC；memory/attach → 持久化不建条目
  → 资料库条目：异步归档百度网盘（best-effort，失败不影响保存）
  → 返回 { key, url, thumb_key, thumb_url, timeline_id?, library_id? }
```

### 6.2 图像编辑与保存替换

`/api/image/process`（auto|enhance|erase|erase_v2）→ 本地管线（纠偏/黑白/超分/去手写；超分走并发闸与排队）→ `save=true` 时替换原图并**同步换 thumb_key**；限流类错误（429/503）不回退、原样抛出。像素处理单一真源 `preset-pixels.ts`。

### 6.3 OCR 识别

```
快速（默认）：ocr-tool 工具式调用常驻 pythonw（RapidOCR）
精准（版面/公式/整卷）：HTTP 9301 侧车（按需启动、空闲回收、健康自愈）
     └ 侧车不可用 → 返回 null → OcrService 降级 VLM，绝不阻断主链路
环境缺失：启动后 3s 全量自检（import 8 个大件）；
         ⚠️ 超时或「一次性失败但逐包全过」均判定为资源竞争，不触发重装
```

### 6.4 搜题入口与保留通道（当前仅 `kb` 对用户开放）

当前个人主体下，**唯一对用户开放的搜题入口**是「资料库搜题」（`mode=kb`，详情页，采纳才写回）；**不再称「三模式」**，`search` / `ai` 只是后端保留通道（前端无入口、不对用户开放）。后端 `answer-search` 仍按 `mode` 分三条通道完全拆开：

| mode | 状态 | 走哪些外部系统 | 结果语义 | 当前用户可见面 |
|---|---|---|---|---|
| `kb` | **唯一开放** | 自有题库 / 自有资料库 / 运营者公共资料库 | 参考片段，常驻「参考资料、不判定答案」声明 | 详情页「资料库搜题」，采纳才写回 |
| `search` | 保留（不开放） | 博查联网检索 | 来源摘要 + 链接，用户自行核对 | 无入口；个人主体下 `requireAiEnabled` fail-closed（403 `AI_DISABLED`） |
| `ai` | 保留（不开放） | LLM 降级链（扣子→DeepSeek→混元） | 模型推理，明确标注未联网核实 | 无入口；个人主体下 `requireAiEnabled` fail-closed（403 `AI_DISABLED`） |

三条通道都经 `answer_cache`（题面 hash + mode）持久化缓存，命中即不再消耗外部配额；`force=true` 绕过缓存重算并覆盖。**各通道互不兜底、缓存按 `mode` 隔离**（历史事故 ADR-003）；个人主体下 `AI_PUBLIC_ENTRY=false` ⇒ 前端不渲染非 `kb` 入口与 AI 外发开关，服务端闸门只作合规兜底。

### 6.5 导出与下载代理

`/api/pdf/combine`（图→PDF/DOCX）、`/api/document/export`（题目汇总→docx）→ 写入 `documents` **并落对象存储**。手机端打开一律走 `GET /api/storage/files/{file_key}` 代理（`res.sendFile`，避免手机直连超时）。`ocr-page` 默认 `rectify=true`，`curved:false` 只跳自研曲面不跳 UVDoc。

### 6.6 登录与身份

`X-Auth-Token`（HMAC 验签）为**唯一被采信的业务身份**；裸 `X-User-Id` / `X-Open-Id` / `X-Device-Id` 在**非引导路由**一律 401（`AUTH_STRICT_TOKEN=false` 可临时回退，仅供排障）。`X-Device-Id` / `X-Open-Id` 只在引导路由（`/api/auth/login|anonymous|qr-login/authorize`）用于换第一张令牌。公开路由（`/api/health*`、`/api/auth/*`）免身份。匿名建号 30 天 TTL 滑动续期；每次响应回写并续签令牌；401 无条件清牌＋`ensureAuthToken(true)`，正式号一律 `silentRelogin()`（⛔ 换匿名牌）；前端登录/登出两个切换点必须清本地缓存与令牌。微信登录的同名学科唯一键冲突由 `auth/subject-merge.ts` 统一处理（两入口共用、先改挂引用再删行）。

### 6.7 后端未运行时的自救

```
小程序请求 → 连接类错误（超时/拒绝）→ 判定 isConnError
          → POST 唤醒服务 :3002/wake → 拉起后端（带 OCR 环境变量）
          → /wait-ready 长轮询 → 自动重放原请求一次（单 flight + 30s 缓存 + 60s 冷却）
```

### 6.8 异步任务与长链路

`auto` + `enhance+x2` 走 `POST /api/jobs`（`shouldUseImageJob()` 单一判据），前端 `Network.request` 必显式 timeout ≤55s（60s 硬顶）；后台 OCR 索引排夜间低峰（22:00–6:00）。

---

## 7. 技术选型与理由

### 7.1 主选型表

| 技术 | 用途 | 选择理由 |
|---|---|---|
| Taro 4.1.9 + React 18 | 跨端小程序 | 一套代码覆盖微信/字节/H5；vite 编译链快 |
| Tailwind 4 + 本地 shadcn 组件 | 样式 | 无第三方组件库依赖（小程序兼容成本低），令牌集中在 `app.css` |
| NestJS 10 | 后端框架 | 模块/依赖注入清晰，中间件-守卫-拦截器-过滤器分层明确，适合"读得懂" |
| PostgreSQL（自建 17.11，国内同机） | 业务库 | JSONB 承载 `content` 灵活结构；同机回环，延迟可忽略 |
| 本机盘存储（`local` 驱动） | 对象存储 | 配 `STORAGE_PUBLIC_BASE_URL` 即输出 https 公网直链，生产即此配置 |
| RapidOCR + PaddleOCR(PP-StructureV3) | OCR 双引擎 | 快速引擎秒级、精准引擎版面强，互补；失败可降级 VLM |
| 内容寻址（sha256）+ 引用计数 | 存储去重 | 同一份内容天然只占一份，删除靠 ref_count 释放（**物理删除**，无回收站） |
| 自研 LaTeX 渲染（`src/utils/latex.ts`） | 公式显示 | 零依赖，绕开 rich-text 环境限制 |
| 明文 SQL 迁移（`migrations/*.sql` + `migrate.mjs`） | 数据库演进 | 可版本化、可重复执行、可回滚到单文件事务；前置 `pg_try_advisory_lock` |

### 7.2 被否决方案表（防止后人重复踩坑）

| 方案 | 试图解决 | 否决原因 |
|---|---|---|
| katex / temml 渲染公式 | 数学公式显示 | rich-text 环境无 svg、无伪元素、无自定义字体 ⇒ 改为自研零依赖渲染 |
| 扣子 SDK 直连 | 快速接入 Bot | 只认平台运行时注入的 JWT，平台外不可用 ⇒ 改标准 OpenAPI |
| WorkBuddy 云服务（cloud-service）托管后端 | 免运维部署 | 无容器运行时，跑不了 NestJS + Python |
| `*.app.workbuddy.host` 当 API 后端 | 免备案域名 | 边缘网关拦 MicroMessenger UA + 无 ICP 备案 |
| Supabase 静态 IP 池 | 规避 CF IP 封锁 | 已证伪（IP 池会变）；迁国内自建 PG 后该问题整体消失 |
| 全局状态管理库（Redux/Zustand） | 跨页状态共享 | 项目规模下得不偿失；`zustand` 已装但零引用，实际用页面局部 state + 服务层缓存 |
| 看门狗定时拉起后端 | 后端保活 | 每分钟的进程窗口严重干扰用户 ⇒ 改前端驱动的唤醒服务 |
| WorkBuddy 百度网盘连接器做资料库归档 | 资料同步到网盘 | 只能传文本/URL 转存，传不了 PDF/图片二进制 ⇒ 改后端直连 OpenAPI |
| 向量库 / Reranker / LLM 兜底判定 | 提高题目命中 | 判定层六条硬闸串联否决，举证倒置；⛔ 改加权求和或加语义兜底 |

---

## 8. 质量属性策略

| 属性 | 目标 | 手段 | 验证方式 |
|---|---|---|---|
| 性能 | 列表首帧快 | 前端 SWR（本地缓存铺首帧）+ 后端 mem-cache（30s + 前缀失效）+ 用户对象 60s 缓存 + 缩略图 | `docs/reports/` RTT 实测；真机首帧观感 |
| 可用性 | 单点故障不致命 | LLM 降级链、OCR 侧车自愈 + 降级 VLM、后端唤醒 + 请求重放、匿名身份降级 | 断依赖演练（见 QA-16 故障剧本） |
| 可维护性 | 改一处知道影响面 | 模块按业务域划分；写操作缓存失效收口在 `api.ts` 的 `invalidateAfter`；跨层约定集中在本文第 10 章 | 新接口按 ADD-06 第 10 章清单执行 |
| 安全性 | 一人一库不越权 | RLS 未启用 ⇒ 所有查询显式 `.eq('user_id')`；令牌 HMAC 验签；密钥加密部署（详见 ADD-07） | `pnpm --filter server check:isolation` 静态门禁 |
| 可测试性 | 可单编、可 curl | 纯函数可单编（如 `latex.ts`）；`server/dynamic-tests/` 动态探针；接口可 curl | QA-15 |
| 成本 | 第三方配额可控 | 持久化答案缓存（同题不重复消耗）、ima 单题调用压缩、超分并发闸与用户配额、存储引用计数与孤儿 GC、派生表行级变更标记按需备份 | 配额日志与 `/api/quota/usage` |

---

## 9. 外部依赖与集成（原 ADD-09）

### 9.1 依赖总表

| 系统 | 用途 | 协议 | 凭据位置 | 失败影响 |
|---|---|---|---|---|
| **自建 PG + PostgREST** | DB + Storage | HTTP（本机回环） | `.env`（URL）+ `.env.secrets`（Key） | 核心不可用；同机部署，无跨境链路 |
| 微信开放平台 | 登录、上传下载 | HTTPS | `WX_APPID` / `WX_SECRET` | 登录失败；已登录用户不受影响 |
| 扣子 Coze | LLM（首选） | HTTPS OpenAPI | `COZE_API_TOKEN` / `COZE_BOT_ID` | 降级 DeepSeek |
| DeepSeek | LLM（次选） | HTTPS | `DEEPSEEK_API_KEY` | 降级混元 |
| 腾讯混元 | LLM（兜底） | HTTPS | `HUNYUAN_API_KEY` | 全部失败则 AI 功能明确报错 |
| 博查搜索 | 联网检索 | HTTPS | `BOCHA_API_KEY` | `mode=search` 空结果，提示改用其他模式 |
| ima 知识库 | 知识库检索（可选） | HTTPS（自定义头） | `IMA_CLIENT_ID` / `IMA_API_KEY` / `IMA_KB_ID` | `mode=kb` 不可用，提示改用其他模式 |
| 百度网盘 | 资料库归档（可选） | HTTPS OpenAPI | `BAIDU_*` | 归档跳过，资料库本身不受影响 |
| OCR Python | 识别 | 子进程 / HTTP | 无需凭据（本机 venv） | 失败降级 VLM |
| 本地 VLM / SBERT（可选） | 增强识别与判定 | HTTP | 未配则禁用 | 回退规则判定 |

### 9.2 数据层：自建 PG（原「Supabase 跨境 RTT」已归档）

> 🔴 本节原描述的事实已不存在：数据库是**同机自建 PostgreSQL 17.11**，走 `127.0.0.1` 回环，既无跨境 RTT 也无 CF IP 封锁问题。下列条目仅供历史核查，**不要据此做任何优化或排障**：
> - ~~`supabase-dns-pin.ts`：33 个候选 IP 的 TLS 探测优选~~ —— 代码仍在，但对自建 PG 不生效；若发现它在跑，属历史残留。
> - 对象读取一律经后端代理 `/api/storage/files/*`：**这条仍有效**（避免手机直连存储、统一鉴权与签名）。

### 9.3 ima 知识库：三条红线与当前结论

| 红线 | 表现 | 应对 |
|---|---|---|
| 全词 AND 语义 | 自然语句题干必零命中 | 探针式查询链：关键词串 → 主题短语（≤2 级） |
| 日配额 `220021` | 按调用计数、**零命中也扣**、不可退避 | 单题最坏 4 次（`IMA_PROBE_MAX=2`、`IMA_FALLBACK_KB_MAX=2`）+ 持久化答案缓存 |
| QPS `200001` | HTTP 403，可退避 | 库间 250ms、轮间 600ms、单库退避 900ms 重试一次 |

**当前结论**：官方基础配额 500 次/天（按账号档位有差异）；更关键的是**订阅知识库不能通过 API 检索**（`220030`），只有自己上传文件的自建库可用。因此 ima 在本项目已降级为"可选补充"，方向是把教辅资料切片自建检索（pgvector），ima 作兜底或不引用——决策记录见附录 C.3 ADR-009。

### 9.4 LLM 降级链

扣子 → DeepSeek → 混元；上一级无 Key 或调用失败自动降级下一级；429/5xx 退避 1.2s 重试一次。图生图兜底路径已知混元开放接口不支持图生图，会明确报错（不静默）。

### 9.5 OCR 引擎生命周期

- 常驻 fast：工具式 `--loop` 调用（pythonw，无窗口）。
- 侧车 precise（9301）：按需启动 → `/healthz` 轮询就绪（30s）→ 空闲回收（默认 15min，资源紧张 2min）→ 连续 3 次健康失败自愈重启并告警 → 请求进行中绝不回收。
- 任何失败返回 `null`，由 `OcrService` 降级，**不阻断主链路**。

### 9.6 配额限流总表（观测值，随供应商政策变化）

| 系统 | 配额/限流 | 触发表现 | 可退避 | 用户可见文案 |
|---|---|---|---|---|
| ima 知识库 | 日配额约 500 次/天（按调用计） | `220021` | ❌ | 「知识库今日调用次数已达上限，请明天再试」 |
| ima 知识库 | 账号 QPS | `200001` / 403 | ✅ | 自动退避重试，用户无感 |
| 超分（SR） | 全局并发闸 + 用户级 | `429 SR_RATE_LIMIT` / `SR_USER_BUSY` / `503 SR_QUEUE_TIMEOUT` | ✅（排队/降级 x2） | 「排队中/请稍后重试」 |
| 上传配额 | 容量/张数（档位制） | `413 QUOTA_BYTES` / `QUOTA_COUNT` | — | 「存储已满，清理后再传」 |
| 应用日限额 | `ANSWER_SEARCH_DAILY_LIMIT`（默认 20/用户/天） | 业务提示 | — | 「今日搜题次数已用完」 |

### 9.7 降级与熔断矩阵

| 依赖挂掉 | 系统表现 | 类型 |
|---|---|---|
| 主库（自建 PostgreSQL） | 请求失败并明确提示；靠 systemd 重启 + 备份恢复（见 OPS-18） | fail-closed（数据不可伪造） |
| OCR 侧车 | 降级 VLM / 快速引擎 | fail-open（能力降级不阻断） |
| 任一 LLM | 降级下一级；全失败则明确报错 | fail-closed（不伪造答案） |
| ima / 博查 | 该模式返回空并提示改用其他模式 | fail-closed |
| 百度网盘 | 静默跳过归档，资料库照常保存 | fail-open |
| 后端进程不在 | 前端唤醒 + 重放 | 自愈 |

### 9.8 凭据轮换步骤

改 `.env.secrets` → `node server/scripts/encrypt-env.mjs` → 重启后端（本机：杀 3001 进程后 `POST :3002/wake`）→ 验证。正式版发布前必须轮换 `WX_SECRET`。完整清单见 ADD-07。

---

## 10. 跨层约定（全项目必须遵守，各 DD 引用不重复）

1. **全局 `/api` 前缀**：后端 `setGlobalPrefix('api')`；前端禁止漏写、禁止各 service 手写版本段。
2. **数据隔离**：RLS 未启用 ⇒ 所有查询必须显式 `.eq('user_id', userId)`；删除必须 `.select('id,file_hash')` 校验实际行数，只对真删行 `releaseMany`（**物理删除**，无软删/回收站）。
3. **只存 `file_key` 不存 URL**：URL 由 `withUrls` 富化；手机打开一律走 `/api/storage/files/*` 代理（`res.sendFile`）。
4. **前端不直连第三方**：LLM、数据库/存储、网盘一律后端代理。
5. **查询参数必须清洗**：前端禁止把 `undefined` 拼进 query；后端用 `shared/query-param.ts` 兜底；空串≠NULL 回写前 `trim()`，U+0000 须 `stripNul()`。
6. **写操作后必须失效缓存**：收口在 `api.ts` 的 `invalidateAfter`；列表写操作必须 **silent 刷新**（置 loading 会让列表塌缩、滚动位置被钳回顶部）。
7. **上传 purpose 语义**：见 ADD-06 第 6 章；附件类必须 `attach`，误用 `save` 会重复建条目。
8. **子进程纪律（本机）**：Python 一律 `pythonw` + `windowsHide`；唤醒服务与常驻进程不得派生 shell/解释器子进程。
9. **best-effort 的 catch 必须 `console.error` 打全错**：静默吞错是本项目反复踩过的坑；`guardPolicy`＋`guardPrivacy` 串行，失败禁 `catch {}`。
10. **品牌色单一出口**：`--brand`（`app.css`）+ `lib/theme.ts` 的 `BRAND`；强调色只允许三档派生。

---

## 附录 A · 已登记遗留问题

> 已知技术债与风险登记于 `GK-OPS-18`，此处仅列架构相关项：

- `questions` / `materials` 模块已接线但前端不调用（v3 遗留表）；
- RLS 未启用，隔离靠代码层 + 静态门禁；
- 构建与发布靠手动脚本（见 QA-16）；
- `shared/http-exception.filter.ts` 为死代码（生效的是 `src/filters/` 版本）；
- `chat/knowledge` 为全局表（无 `user_id`）——已闭环：写操作走 `requireAdmin()`，非 `admin` 一律 403（fail-closed）；
- ima 依赖待替代（ADR-009）；云托管改造未采用（ADR-006）。

---

## 附录 B · 变更记录

| 版本 | 日期 | 变更摘要 |
|---|---|---|
| v0.0 | 2026-10-23 | 建立提纲（待审） |
| v1.0 | 2026-10-25 | 全章正文落地：上下文/容器/部署/运行时四视图、选型与被否决方案、质量属性、外部依赖与降级矩阵、10 条跨层约定、12 条 ADR、遗留清单；第 2.3 节改为约束快照 |
| v1.1 | 2026-12-24 | 按当前实现回写至 D-318：① §2.3 约束快照更新为 5Mbps 出口 / L3 单机 / 同机 PG 17.11 / 已备案自有域名；② §3/§4/§5 规模更正 4 Tab/15 页面、26 controller/126 处理器、54 基础 UI、29 表/45 迁移入账（代码 47 迁移文件）、生产实况与换 dist 六步纪律；③ §6.4 标注个人主体下仅 `mode=kb` 对用户可见、`requireAiEnabled` fail-closed，补 §6.8 异步任务与 60s 硬顶；④ §6.6 补 401 清牌/`silentRelogin`/`subject-merge.ts`，§10 补物理删除与隐私串行纪律；⑤ **历史沿革收敛**：正文各处决策来源与演进沿革集中到附录 C，把 ADR 与演进路线归入附录，正文只陈述当前架构、关键链路保留 |
| v1.2 | 2026-12-26 | **搜题口径统一（D-335）**：§6.4 标题与正文改为「当前仅 `kb`（资料库搜题）对用户开放；`search`/`ai` 为后端保留通道、前端无入口，不构成『三模式』」；表加「状态」列、重写用户可见面；ADR-003 摘要改「各通道独立、仅开放 kb」（影响 §6.4、ADR-003） |

---

## 附录 C · 决策来源与演进沿革

> 本附录只记录"为什么这样定"与历史口径，正文以当前架构为准。台账 `docs/design/method/decision-log.md`（D-xxx）是"为什么"的唯一数据源。

### C.1 部署与数据层沿革
- 数据库：原 Supabase（新加坡区，跨境 RTT 高、CF IP 间歇被封）→ 2026-11 迁国内自建 PG → 2026-12-12 核实为同机自建 PostgreSQL 17.11（库 `gk`，走 `127.0.0.1` 回环）。`SUPABASE_*` 变量名与 `supabase-dns-pin.ts` 仅作历史保留。
- 部署：原规划微信云托管（无备案域名时）→ 已放弃，改腾讯云 L3 单机 + 自有已备案域名 `deep-root.cn` + Caddy 反代。
- 存储：Supabase Storage 驱动随旧项目废弃，生产为 `local` 本机盘 + `STORAGE_PUBLIC_BASE_URL`。

### C.2 能力与边界沿革
- 个人主体下 AI 助手对用户不可用（`AI_PUBLIC_ENTRY=false` + `requireAiEnabled` fail-closed）：2026-11-14（D-058）删除 `chat` / `chat/admin` 前端页，服务端 `ChatModule` 与闸门保留作合规兜底。
- 备份链（D-154 / D-252→D-254）：`decideDerived()` 由全量扫三表算摘要（144–190s 撞 120s 超时）改为行级触发器标记（`0046`/`0047`，判定 49ms）；周 GC 先 count 再删；带宽经实测定论为实例 5Mbps 出口封顶，与第三方网盘无关。
- 判定层：P0 六条硬闸串联否决，⛔ 向量库/Reranker/LLM 兜底、⛔ 改加权求和；唯一够格指标为 `0021 review_events`。
- 输入与识别边界：D-315~D-318（题号输入框复用 `ui/input`、Android 根 ScrollView `calc(100% - 1px)`、自绘占位消除重影）；`ocr-page` 默认 `rectify=true`；gamma LUT 2048；像素单一真源 `preset-pixels.ts`。

### C.3 架构决策记录（ADR）

| 编号 | 决策 | 背景 / 理由 | 后果 | 状态 |
|---|---|---|---|---|
| ADR-001 | 存储只存 `file_key`，不存 URL | URL 会过期/换域名；存储可换驱动 | 读取必须过 `withUrls` 富化 | 生效 |
| ADR-002 | 前端 SWR + 后端 mem-cache 双层缓存 | 首帧要快 | 写操作必须显式失效缓存 | 生效 |
| ADR-003 | 搜题按 mode 彻底拆开，缓存 key 带 mode | 曾出现「联网搜题结果冒充 AI 结果」 | 各通道独立实现与文案、互不兜底；当前对用户仅开放 kb | 生效 |
| ADR-004 | OCR 双引擎（常驻 fast + 侧车 precise） | 速度与版面精度不可兼得 | 侧车生命周期管理复杂度 | 生效 |
| ADR-005 | 部署包密钥加密（AES-256-GCM） | 部署包会随包上传 | 改密钥必须重跑 encrypt-env | 生效 |
| ADR-006 | 生产走微信云托管 | 无备案域名（早期） | 单镜像需含 Python OCR | **未采用**（改 L3 单机 + 自有域名） |
| ADR-007 | 不启用 RLS，隔离靠代码层 | 历史库与 service_role 形态 | 每个查询都要记得 `.eq('user_id')`；有静态门禁 | 生效 |
| ADR-008 | 公式渲染自研零依赖 | rich-text 环境限制 | 复杂公式支持有限 | 生效 |
| ADR-009 | ima 知识库降级为可选补充 | 订阅库不可 API 检索 + 日配额紧 | 方向：教辅切片自建检索（pgvector）；期间用持久化答案缓存兜底 | 生效 |
| ADR-010 | 资料库归档百度网盘用后端直连 OpenAPI | 连接器传不了二进制、凭据拿不到 | 需自建应用 OAuth；同步 best-effort | 生效 |
| ADR-011 | 后端保活改前端驱动唤醒（取消看门狗） | 看门狗每分钟进程窗口干扰用户 | 依赖唤醒服务常驻（本机由启动项 + 计划任务保障） | 生效 |
| ADR-012 | 答案结果持久化（题面 hash + mode） | ima/LLM/检索配额都按次计费，内存缓存重启即丢 | 新增 `answer_cache` 表；成功结果默认永久、零命中短期记忆 | 生效 |

### C.4 演进方向（未落地，非当前承诺）
1. 自建检索替代 ima（教辅切片 + pgvector），并保留持久化答案缓存；
2. RLS 启用与身份体系收敛（彻底弃用裸 `X-User-Id`）；
3. 自动化测试门禁与构建产物校验常态化；
4. 文档体系与代码现状的统一校正（GK-00 收尾项）。
