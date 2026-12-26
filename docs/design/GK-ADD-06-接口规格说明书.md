# GK-ADD-06 接口规格说明书（REST API）

> 编号：GK-ADD-06 ｜ 版本：v1.3 ｜ 日期：2026-12-26 ｜ 状态：**按当前实现回写**
> 读者：前后端 / 测试 ｜ 上游：SRS-01、ADD-05 ｜ 下游：DD-08、DD-09、QA-15
> 定位：前后端**唯一契约来源**。改接口不改本文视为缺陷；e2e 用例以本文为准。
> 阅读约定：**正文陈述当前契约与规范**；版本变更、决策来源与演进沿革一律见**附录 C**，变更记录见文末。各模块关键流程保留在正文。
> 数据来源：按 `server/src/*/*.controller.ts` 全量核对，当前 **26 个 controller / 126 个处理器**（2026-12-24），与代码冲突时以代码为准并回写本文。

---

## 1. 通用约定

| 项 | 约定 |
|---|---|
| 基址 | 编译期常量 `PROJECT_DOMAIN`（小程序端，缺省 `http://127.0.0.1:3001`）；H5 端为空串走 devServer 代理 |
| 全局前缀 | 后端 `app.setGlobalPrefix('api')` ⇒ **所有路径必须 `/api/xxx`**。⚠️ 历史上 `src/services/memory.ts` 整份漏写前缀导致 404，新增 service 必须自查 |
| 端口 | `-p` > `PORT` > `SERVER_PORT` > 3000；当前本机 3001，唤醒服务 3002 |
| Content-Type | JSON（上传除外，见第 6 章）；请求体上限 50MB（大图 base64 需要） |
| CORS | `origin: true`，`credentials: true`，暴露 `X-User-Id` 与 `X-Auth-Token`（H5 扫码登录令牌续签所需） |
| 请求头 | `X-Auth-Token`（**唯一被采信的业务身份**，HMAC 验签）；`X-Device-Id` / `X-Open-Id` **仅在引导路由**用于换取第一张令牌，其余路由传了也一律 401。前端首发前必 `tokenForRequest()`；401 无条件清牌＋`ensureAuthToken(true)`；正式号一律 `silentRelogin()`（⛔ 换匿名牌） |
| 响应头 | `X-User-Id`（服务端回写）、`X-Auth-Token`（每次响应滑动续签） |
| 时间格式 | ISO 8601（UTC，如 `2026-10-24T15:27:15.032Z`） |
| 空值 | 未设置的文本字段返回 `null`；数组默认 `[]`；布尔不省略 |
| 分页默认 | `page` 从 1 起，默认 1；`page_size` 默认 20（后端上限 100）；首页最近题目 `INBOX_PAGE_SIZE=20` |
| 排序稳定性 | 列表排序须补 `.order('id', { ascending: false })` 作稳定次序；416 / `PGRST103` 回查返 `{rows:[], total}`（D-271） |
| POST 状态码 | 全局拦截器把 201 统一改为 200（前端只认 200）；长任务走 202 + 轮询 |
| 长请求硬顶 | 小程序 `Network.request` 必显式 `timeout ≤55s`（60s 硬顶，D-198/199）；`auto`＋`enhance+x2` 走 `POST /api/jobs`（判据 `shouldUseImageJob()`） |

---

## 2. 统一响应与错误码

### 2.1 成功结构

```json
{ "code": 200, "msg": "success", "data": { } }
```

列表类 `data`：`{ list: [...], total: 12, page: 1, page_size: 20 }`。

### 2.2 错误结构（`src/filters/all-exceptions.filter.ts`，全局 `@Catch()`）

```json
{
  "code": 400,
  "msg": "名称不能为空",
  "statusCode": 400,
  "message": "名称不能为空",
  "error": "Bad Request"
}
```

- `msg` 与 `message` 双写（历史兼容）：`HttpException.getResponse()` 为字符串直接用；为对象取 `message`（数组取首项或 `；` 拼接）；否则取 `Error.message`。
- **4xx 不落盘**（视为业务正常）；**5xx / 未知异常**写 `server/logs/error-YYYY-MM-DD.log`（单文件 5MB 换号，请求体截断 2000 字符）。
- ⚠️ 所有异常必须由该过滤器发响应；提前 return 会导致请求挂起（HTTP 000）。

### 2.3 错误码表

| HTTP | `code`/业务码 | 触发条件 | 前端该做什么 | 用户可见文案 |
|---|---|---|---|---|
| 400 | — | 参数非法（DTO 校验失败、`ids 必须是数组`、`image_url 不能为空`、`框选范围过小`、`名称不能为空/过长`、`没有可导出的识别内容`） | 提示并停止操作 | 后端 `msg` 原文 |
| 400 | — | 非法对象 key（路径逃逸） | 不重试 | 「对象不存在」 |
| 403 | — | `requireAdmin` 未命中白名单 | 隐藏管理入口 | 「无权限：仅管理员可维护全局知识库」 |
| 404 | — | `NotFoundException`（文档/知识条目不存在） | 刷新列表 | 后端原文 |
| 413 | `QUOTA_BYTES` | 存储容量超限 | 引导清理 | 「存储空间已满」 |
| 413 | `QUOTA_COUNT` | 图片张数超限 | 同上 | 「图片数量已达上限」 |
| 429 | `SR_RATE_LIMIT` | 超分全局并发闸 | 稍后重试 | 「处理繁忙，请稍后」 |
| 429 | `SR_USER_BUSY` | 同一用户已有超分在跑 | 等待当前任务 | 「已有任务在处理」 |
| 500 | — | ⚠️ `requireUserId` 抛普通 Error（非 HttpException）⇒ **身份缺失表现为 500 而非 401**；其它未捕获异常 | 提示重试并上报 | 「服务异常，请稍后重试」 |
| 503 | `SR_QUEUE_TIMEOUT` | 超分排队超时 | 降级重试（x2） | 「排队超时，可稍后重试」 |
| — | `220021` / 「已达上限」 | ima 日配额耗尽（**不可重试**） | 禁用 kb 模式至次日 | 「知识库今日调用次数已达上限，请明天再试」 |
| — | `200001` / 「频率超限」 | ima QPS 限流 | 自动退避重试（后端已处理） | 用户无感 |
| — | errno≠0 | 百度网盘业务失败 | 归档跳过（fail-open） | 用户无感 |

**故障归类**：鉴权缺失 → 500（见上，登记技术债）；参数非法 → 400；资源不存在 → 404；配额超限 → 413/429；外部依赖失败 → 该能力明确降级，业务码随依赖而定（第 2.3 表末四行）。

---

## 3. 鉴权与用户上下文

**身份判定分三类路由**（`shared/user-context.ts`，2026-10-27 起严格模式）：

| 路由类别 | 范围 | 允许的身份来源 |
|---|---|---|
| 公开 | `/api/health*`、`/api/auth/login`、`/api/auth/anonymous`、`/api/auth/logout`、`/api/auth/qr-login*` | 完全匿名（**健康拨测不带令牌，绝不能纳入鉴权**） |
| 引导 | `/api/auth/login`、`/api/auth/anonymous`、`/api/auth/qr-login/authorize` | `X-Device-Id` / `X-Open-Id` 换第一张令牌 |
| 其余全部 | — | **仅签名令牌**；裸 `X-User-Id` / `X-Open-Id` / `X-Device-Id` 一律 **401**（`reason: TOKEN_MISSING` / `TOKEN_INVALID`），**验签失败绝不回退到裸头** |

匿名建号（`is_anonymous=true`，TTL **30 天**滑动续期）；令牌 TTL 30 天、每次响应回写续签。应急回退开关 `AUTH_STRICT_TOKEN=false`（仅排障，不得带上线）。

- 令牌格式 `v1.<userId>.<expSec>.<sig>`，HMAC-SHA256，TTL 30 天，`timingSafeEqual` 验签；**未配 `AUTH_TOKEN_SECRET` 时不签不验**（退回旧行为）。
- **免建号前缀**：`/api/auth/*`、`/api/health`（避免每次登录产生垃圾账号）。
- 用户对象内存缓存 60s，**只缓存非 null**（防"登录建号前瞬间查空"被缓存成幽灵）。
- 管理员：`requireAdmin()` 读 `users.role`（迁移 `0017`），**非 `admin` 一律 403（fail-closed）**。提权唯一入口是 `server/scripts/promote-admin.mjs`（刻意不开放 HTTP 接口）。`CHAT_ADMIN_IDS` 已降级为迁移期兼容，命中即 warn。
- 前端三个身份切换点（登录成功 / 应用已登录用户 / 登出）必须：清全部本地缓存（`clearAllCache`）、重置唤醒状态；登出连 `gk_auth_token` 一起清。

---

## 4. 参数清洗约定

- ⚠️ **前端禁止把 `undefined` 拼进 query**：会变成字符串 `'undefined'`；等值过滤静默查不到，**日期比较会让 Postgres 解析 timestamptz 失败 → 接口 500**。
- 后端一律用 `server/src/shared/query-param.ts` 的 `cleanStr / cleanDate / cleanInt` 兜底。
- 新增接口必须接入清洗，并在本文第 5 章登记。

---

## 5. 端点清单

> 身份列：`需` = `requireUserId`；`管理` = `requireAdmin`；`否` = 未强制（中间件仍会为 `/api/*` 建/绑定匿名用户，`/api/auth/*` 与 `/api/health` 除外）。

### 5.1 应用级 AppController

| 方法 | 路径 | 用途 | 身份 |
|---|---|---|---|
| GET | `/api/health` | 健康检查（返回 ISO 时间） | 否（免建号） |
| GET | `/api` | 服务名片（版本/运行时/端点索引） | 否 |
| GET | `/api/hello` | 问候 | 否 |
| GET | `/` | 同名片（原生路由，绕过 Nest 前缀） | 否 |

### 5.2 auth

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| POST | `/api/auth/login` | 微信登录 | `code`(必)、`anonymous_id?`、`nickname?`、`avatar_url?`；另取 `X-Device-Id` → `{user, migrated, auth_token}`；经 `auth/subject-merge.ts` 处理同名学科唯一键冲突（D-230） | 否 |
| POST | `/api/auth/anonymous` | 引导匿名身份并签发令牌 | `X-Device-Id` → `{user, auth_token}` | 否 |
| GET | `/api/auth/me` | 当前用户资料 | — | 需 |
| PATCH | `/api/auth/profile` | 改昵称/头像 | `nickname?`、`avatar_url?` | 需 |
| POST | `/api/auth/logout` | 登出（服务端无状态） | — | 否 |
| POST | `/api/auth/qr-login/ticket` | 创建扫码票据 → `{token, expires_in:300}` | — | 否 |
| GET | `/api/auth/qr-login/status` | 轮询票据 | `?token`（pending/authorized/expired） | 否 |
| POST | `/api/auth/qr-login/authorize` | 手机端授权 | `token`、`code`、`anonymous_id?` | 否 |

### 5.3 subjects

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| GET | `/api/subjects` | 学科列表 | — | 需 |
| POST | `/api/subjects` | 新建 | `name`、`color?`、`sort_order?` | 需 |
| PUT | `/api/subjects/:id` | 修改 | `name?`、`color?`、`sort_order?` | 需 |
| DELETE | `/api/subjects/:id` | 删除 | — | 需 |

### 5.4 timeline

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| GET | `/api/timeline` | 列表 | `scope`(recent\|review)、`subject_id`、`tag`、`keyword`、`since`、**`grade`(1-12)**、`page`(1)、`page_size`(20) | 需 |
| GET | `/api/timeline/overview` | 概览 + recent | — | 需 |
| POST | `/api/timeline` | 新建条目 | `CreateTimelineDto`（kind/title/file_key/thumb_key/content/tags/subject_id/**grade**…） | 需 |
| POST | `/api/timeline/batch` | 批量新建 | `{items: CreateTimelineDto[]}`（空 → 400；`grade` 缺省的条目整批只查一次用户年级） | 需 |
| GET | `/api/timeline/review/summary` | 复习汇总（须声明在 `:id` 之前） | — | 需 |
| GET | `/api/timeline/review/paused` | 暂停复习列表（须在 `:id` 之前） | — | 需 |
| POST | `/api/timeline/review/paused` | 暂停复习 | — | 需 |
| DELETE | `/api/timeline/review/paused` | 取消暂停 | — | 需 |
| GET | `/api/timeline/review/stages` | 复习阶段表 | — | 需 |
| PUT | `/api/timeline/review/stages` | 更新复习阶段 | — | 需 |
| GET | `/api/timeline/:id/ocr-text` | 条目的 OCR 文本（须在 `:id` 之前） | — | 需 |
| POST | `/api/timeline/review-book` | 加入复习本 | `{ids}` | 需 |
| DELETE | `/api/timeline/review-book` | 移出复习本 | `{ids}` | 需 |
| POST | `/api/timeline/:id/similar` | 相似/变式题推荐 | `{limit?}`（钳制 1~20，默认 5） | 需 |
| POST | `/api/timeline/:id/review` | 标记本次复习完成 | — | 需 |
| POST | `/api/timeline/batch-delete` | 批量删除 | `{ids}` | 需 |
| GET | `/api/timeline/:id` | 详情（**补签名 URL**） | — | 需 |
| PUT | `/api/timeline/:id` | 更新（补签名 URL） | `UpdateTimelineDto`（含 `grade`，传 `null` = 取消标注） | 需 |
| DELETE | `/api/timeline/:id` | 删除 | — | 需 |

**按年级检索（`P-005` / `D-008`）**：`grade` 只影响返回范围，**从不拦截**。

1. 不传 `grade` ⇒ 不加任何年级条件，响应**不含** `grade_scope`（老客户端行为完全不变）。
2. 传 `grade` ⇒ 先数**本年级精确命中**（`grade = g`，不含 NULL）：
   - `> 0` ⇒ 只给本年级 + `grade IS NULL` 的存量题（**不扩散**）；
   - `= 0` ⇒ 按 `gradeSpread(g)` 依次 ±1 → ±2（最多 2 级，低年级优先，去重）。
3. 响应恒带 `grade_scope: {requested, used, spread}`，`spread = used.length > 1`。
4. **`grade IS NULL` 的行永远可见** —— 存量数据全是 NULL，排除它们等于"上线即让用户丢掉全部旧题"。
5. 计数查询失败按 `0` 处理（触发扩散）：宁可在多一档范围里找，也不要给用户一个空列表。

### 5.5 library（资料库）

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| GET | `/api/library` | 列表（补 URL，带 `subjects` 关联）。**`keyword` 同时匹配名称与正文**（0023 起） | `subject_id`、`keyword`、**`grade`(1-12)**、`page`(1)、`page_size`(20) | 需 |
| POST | `/api/library` | 新建条目 | `name`、`file_key`、`thumb_key?`、`subject_id?`、`mime_type?`、`width/height?`、`size_bytes?`、`file_hash?`、`source?`、`tags?`、**`grade?`** | 需 |
| PATCH | `/api/library/:id` | 改名 / 归属学科 / 改年级 | `{name?, subject_id?, grade?}`（`subject_id=null` = 未分类；`grade=null` = 取消标注；传 id 时校验属于本人，否则 400） | 需 |
| POST | `/api/library/index-text` | 补抽存量资料的正文（迁移 0023 之前入库的 `text_status` 全是 `pending`） | `{force?: boolean, limit?: number}`（默认只补 pending，一次 ≤200） | 需 |
| POST | `/api/library/:id/index-text` | 单条补抽正文 | — | 需 |
| POST | `/api/library/:id/ocr-reviewed` | 提交人工校对后的 OCR 结果 | — | 需 |
| POST | `/api/library/source` | 登记母卷来源（图片编辑器 / 首页·学科页「另存母卷」，D-300 后自动分题不再调用） | `archive_to=source` | 需 |
| POST | `/api/library/combine-images` | 多图合成为 PDF/Word 归档 | — | 需 |
| POST | `/api/library/edit-pdf` | 编辑内容页 PDF（含 `op='arrange'` 页面管理，D-301） | `op`、`pages?`、新图 ≤20 | 需 |
| POST | `/api/library/batch-preview` | 批量编辑预设预览 | — | 需 |
| POST | `/api/library/pdf-page-thumbs` | PDF 页面缩略图（只读单次 ≤10） | — | 需 |
| POST | `/api/library/docx-structure` | 解析 Word 结构 | — | 需 |
| POST | `/api/library/edit-docx` | Word 保真改写 | — | 需 |
| POST | `/api/library/docx-image-pages` | Word 图片页列表 | — | 需 |
| POST | `/api/library/batch-delete` | 批量删除 | `{ids}` | 需 |
| DELETE | `/api/library/:id` | 删除（物理删除，D-156） | — | 需 |

### 5.6 upload

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| POST | `/api/upload` | 文件上传（multipart，字段 `file`，内存存储，限 20MB） | `purpose`、`archive_to`、`original_name`（query 与 formData 双读） | 需 |

返回 `{key, url, thumb_key, thumb_url, type, timeline_id, library_id, size_bytes, width, height, deduped}`；配额拦截抛 **413**。

### 5.7 image

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| GET | `/api/image/capabilities` | 能力自检（version=3、pipeline_mode、straighten/enhance/erase_v2） | — | 否（前端失败自检链，刻意保留匿名） |
| GET | `/api/image/ocr-diagnose` | OCR 诊断（快速/精准路径 + 侧车状态） | — | 需令牌（2026-12-11 源码收口，未发货；见 R-上线-02） |
| POST | `/api/image/process` | 图像处理 | `action`(auto\|enhance\|erase\|erase_v2)、`image_url`、`save?`、`use_vlm?`、`manual_regions?`、`strategy?`、`erase_mode?`、`manual_corners?`、`sr_scale?`(2/3/4)、`sr_mode?`、`enhance_preset?`、`multi_modes?` 等 | 需 |
| POST | `/api/image/wrongq` | 错题区域粗框（VLM + 红笔证据） | `ProcessImageDto` | 需 |
| POST | `/api/image/extract-wrong` | 错题切块 + 逐块 OCR | `image_url`、`answer_image_keys?` | 需 |
| POST | `/api/image/extract-wrong-recrop` | 改框重切重识 | `image_url`、`box`、`system_box?`、`question_label?`、`answer_content?`、`answer_image_keys?` | 需 |
| POST | `/api/image/crop-box` | 按框裁图（题答同传 / 整卷识别裁切） | `image_url`、`box` | 需 |
| POST | `/api/image/ocr-page` | 全页 OCR（摆正 + 阅读序，不切块；默认 `rectify=true`，`curved:false` 只跳自研曲面不跳 UVDoc） | `image_url`、`mode?`(precise\|fast)、`rectify?` | 需 |
| POST | `/api/image/ocr-warmup` | OCR 侧车预热 | — | 需 |

### 5.8 documents / document / pdf

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| GET | `/api/documents` | 导出产物列表 | `type?`、`keyword?`、`page?`、`page_size?` | 需 |
| PATCH | `/api/documents/:id` | 改名 | `{title}`（空/超 100 字 → 400） | 需 |
| POST | `/api/documents/batch-delete` | 批量删除 | `{ids}` | 需 |
| DELETE | `/api/documents/:id` | 删除 | — | 需 |
| POST | `/api/document/export` | 题目汇总导出 docx → 写 documents | `subject_id?`、`start_date?`、`end_date?`、`title?`、`include_mastered?` | 需 |
| POST | `/api/pdf/combine` | 图片合成 PDF/DOCX 归档 | `{ids[], format?: 'pdf'\|'docx'}` | 需 |

### 5.9 ocr

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| POST | `/api/ocr/recognize-exam` | 整卷识别（回填来源图 key：`question_image_keys` 随文字入库，D-278；草稿 `figure_mode:none`） | `subject_id`、`image_keys[]` | 否 |
| POST | `/api/ocr/recognize-exam-url` | 整卷识别（URL 版） | `subject_id`、`urls[]` | 否 |
| POST | `/api/ocr/recognize-pair` | 题答同传识别 | `question_image_keys[]`、`answer_image_keys[]`（答案 keys 原样回传） | 否 |
| POST | `/api/ocr/recognize-doc` | 文档识别 | `file_url` | 否 |
| POST | `/api/ocr/doc-pages` | 整卷文档逐页识别 | `file_url` | 否 |
| POST | `/api/ocr/export-docx` | 识别结果导出 Word（`latexToReadable` 可读化 + 同题多图并排，D-269/272） | `items[]`、`title?`（空 → 400） | 需 |

### 5.10 search / answer-search

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| POST | `/api/search/solve` | 题目求解（联网 + 大模型） | `{question_content}`（空 → 400） | 否 |
| POST | `/api/answer-search/:id` | 为题目搜答案，**不写库**（前端「采纳」才落库） | path `id`；**body** `{force?: boolean, mode?: 'search'\|'ai'\|'kb'}`（仅 `kb` 对用户开放；缺省 `search` 为后端保留通道） | 需 |

> ⚠️ **当前口径**：个人主体下仅「资料库搜题」（`mode=kb`）对用户开放，前端只传 `kb`；`search` / `ai` 为后端保留通道（前端无入口、`requireAiEnabled` fail-closed），不构成「三模式」。
>
> ⚠️ `mode` 是 **body 参数**，写在 query 上会静默走默认 `search`（保留通道，当前前端不会触发）。出参含 `cached` 标记（命中持久化缓存）。
>
> `mode=kb`（「资料库搜题」）走 `requireUserId()`，不受 `users.ai_enabled` 约束（`search`/`ai` 才受）。出参 `source` 取值 `search | netdisk | kb | llm | none`，`refs[].url` 在 `netdisk` 下为空串（网盘文件没有直链）。
>
> **P-006 / D-009（2026-11-04）`kb` 结果契约**：新增 `match_level?: 'exact' | 'topic' | 'none'`，v4 起 `kb` 返回必带。
>
> | 档位 | `verified` | `answer` | 前端呈现 | 含义 |
> |---|---|---|---|---|
> | `exact` | `true` | 非空，取自定位到的【答案】/【解析】段或自有题库已有答案 | 显示「找到这道题的参考答案」，提供「采纳」 | 找到了这道题 |
> | `topic` | `false` | **必须为空串** | 显示「没找到这道题的答案，以下是同主题资料」，**隐藏「采纳」**，`solution`（文件名清单）不当解题过程渲染 | 只找到同主题资料 |
> | `none` | `false` | 空 | 不渲染结果卡片 | 无结果 |
>
> 🔴 **硬闸**：任何数据源（含 **ima 语义检索**）都不得「有结果就 `verified:true`」。只有 `server/src/shared/question-match.ts` 的 `judge()` / `isSameQuestion()` 判定为原题（≥3 个长锚点共现且命中率 ≥40%，并定位到答案/解析段）才允许填 `answer`。`CACHE_VERSION` 现为 **`v4`**——v3 的持久化缓存会把别的题解析当答案返回，改文案或结果结构必须 bump。`kb` 检索顺序：① 自有题库同题答案 → ② `library_docs.text_content` 的解析段 → ③ 网盘资料 `exact` 解析段 → ④ ima 知识库（过 `isSameQuestion` 才算 exact）→ ⑤ 兜底把网盘命中与 ima 条目合并列为同主题资料。新增查库两处均 `.eq('user_id', userId)`。回归见 `GK-QA-21 M27`。

### 5.10.1 netdisk（排障直连端点）

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| GET | `/api/netdisk/search` | 直连网盘资料检索，看提词/候选/命中方式，用于排障 | query `q`（题干，空 → 400）、`deep`（`0` 只做文件名级，默认做正文级） | 需 |
| GET | `/api/netdisk/stats` | 本地正文缓存条数统计 | — | 需 |

> 「资料库搜题」实际由 `answer-search` 内部调用，**不经过这两个端点**。
> **检索只查本库索引 `netdisk_files`**（由 `scripts/netdisk-index.mjs` 预建，见 QA-16 §6.3）：`name ilike` OR `path ilike` 粗筛 → 内存排序（命中几个检索词 → bigram 覆盖度）。只有命中候选要看正文时，才按 `fs_id` 下载并抽文字层（`pdf_tool.py --text-only`），抽过的落 `text_content`。
> 索引为空（未建/清过表）时才实时兜底搜一次网盘，返回的 `note` 会写「索引尚未建立」。

### 5.11 quota / storage

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| GET | `/api/quota/usage` | 当前用量与档位 | — | 需 |
| GET | `/api/storage/tier-stats` | 分层统计 / 容量告警数据源 | — | 需 |
| GET | `/api/storage/files/*` | 对象读取（local 直读 / supabase 代理） | 通配 `file_key` | 需 |

### 5.12 memories

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| GET | `/api/memories` | 列表 | `category`、`subject_id`、`tag`、`keyword`、`since`、`page`、`page_size` | 需 |
| GET | `/api/memories/:id` | 详情（含媒体 + URL） | — | 需 |
| POST | `/api/memories` | 新建 | `title?`、`content?`、`category?`、`mood?`、`subject_id?`、`tags?`、`occurred_at?` | 需 |
| PATCH | `/api/memories/:id` | 更新（`mood`/`subject_id` 可置 null） | `UpdateMemoryDto` | 需 |
| DELETE | `/api/memories/:id` | 删除 | — | 需 |
| POST | `/api/memories/batch-delete` | 批量删除 | `{ids}` | 需 |
| POST | `/api/memories/:id/media` | 添加媒体 | `file_key`、`mime_type`、`kind`(image\|audio\|video)、`thumb_key?`、`width/height?`、`size_bytes?`、`duration_sec?`、`sort_order?` | 需 |
| DELETE | `/api/memories/:id/media/:mediaId` | 删除媒体 | — | 需 |

### 5.13 chat（含全局知识库）

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| GET | `/api/chat/knowledge` | 知识条目列表（**全局表，无 user_id**） | — | 管理 |
| POST | `/api/chat/knowledge` | 新建知识条目 | `title`、`content`、`category?`、`tags?`、`is_active?`、`sort_order?` | 管理 |
| PATCH | `/api/chat/knowledge/:id` | 更新 | 同上（可为 null） | 管理 |
| DELETE | `/api/chat/knowledge/:id` | 删除 | — | 管理 |
| POST | `/api/chat/message` | 智能客服发消息 | `session_id?`（缺省自动建会话）、`content` | 需 |
| GET | `/api/chat/messages` | 会话消息列表 | `?session_id`（必填） | 需 |
| POST | `/api/chat` | 中性通用对话（不含小程序人设/知识库，走 LLM 降级链） | `{message, history?[{role,content}]}` → `{answer}` | 需 |

### 5.14 questions / materials（**v3 遗留：已接线但前端不调用**）

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| GET | `/api/questions` | 列表 | `subject_id`、`keyword`、`start_date`、`end_date`、`mastered`、`page`、`page_size` | 需 |
| GET | `/api/questions/overview` | 概览 | — | 需 |
| GET | `/api/questions/:id` | 详情 | — | 需 |
| POST | `/api/questions` | 新建 | `subject_id`、`question_content`、`question_image_keys?`、`answer_content?`、`answer_image_keys?`、`solution?`、`wrong_answer?`、`source?`、`status?`、`mastered?` | 需 |
| PUT | `/api/questions/:id` | 更新 | `Partial<CreateQuestionDto>` | 需 |
| DELETE | `/api/questions/:id` | 删除 | — | 需 |
| GET | `/api/materials` | 列表 | `type`(image\|document)、`subject_id`、`keyword`、`page`、`page_size` | 需 |
| POST | `/api/materials/:id/used` | 标记已用 | — | 需 |
| DELETE | `/api/materials/:id` | 删除 | — | 需 |
| POST | `/api/materials/batch-delete` | 批量删除 | `{ids}` | 需 |

> 概览里的未分类哨兵：`subject_id='none'` 代表 NULL，查询需转 `.is('subject_id', null)`。

### 5.15 settings（用户设置 · 0025 起含年级）

| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| GET | `/api/settings` | 读取设置（前端启动预热） | — | 需 |
| PUT | `/api/settings/ai` | AI 外发开关 | `{enabled: boolean}`（非布尔 → 400） | 需 |
| PUT | `/api/settings/grade` | 设置 / 清空年级 | `{grade: 1–12 \| null}` | 需 |

`GET /api/settings` 返回：

| 字段 | 类型 | 说明 |
|---|---|---|
| `ai_enabled` | boolean | 是否允许内容发往第三方 AI（0018，**默认 false**） |
| `role` | `user` \| `admin` | 0017；前端只用于**渲染**管理入口，权限由 `requireAdmin()` 兜底 |
| `grade` | `number \| null` | 当前年级，12 档连续编号（`null` = 未选择） |
| `grade_label` | string | 服务端算好的中文标签，前端不重复拼。⚠️ **未选年级时是空串 `''`，不是 null**（`gradeLabel()` 恒返回 string） |
| `grade_rollover` | `{from, suggested, school_year} \| null` | **学年到期建议**；只在"已设年级且跨了学年"时非 null |

`PUT /api/settings/grade` 的两种"没有值"**必须区分**：

| 请求体 | 结果 |
|---|---|
| `{"grade": null}` | **清空**年级（合法意图：孩子还小 / 不想填）。同时把 `grade_confirmed_year` 置空 |
| 不传 `grade` | **400** —— 客户端 bug，不能当清空悄悄放过 |
| `{"grade": 0}` / `"3"` / `13` / `""` | **400** —— ⚠️ `Number('') === 0`，空串必须显式挡掉，否则会静默落成"一年级" |

写入时同步记录 `grade_confirmed_year = 当前学年起始年`（9/1 起算，东八区），所以本年度的升学提示不再出现，明年 9/1 之后才会再次提示。

> ⚠️ **服务端只给 `grade_rollover` 建议，绝不自动改写 `users.grade`**：留级/跳级/休学/复读都不适用，静默改用户数据不可逆（`P-005` 决策 7；`GK-SRS-20a M11` 只允许引导性展示）。

### 5.16 jobs（异步长任务 · 0020）
| 方法 | 路径 | 用途 | 入参 | 身份 |
|---|---|---|---|---|
| POST | `/api/jobs` | 提交长任务（`auto`＋`enhance+x2` 等 >60s 走异步，判据 `shouldUseImageJob()`） | 任务类型与参数 | 需 |
| GET | `/api/jobs` | 任务列表 | — | 需 |
| GET | `/api/jobs/:id` | 轮询任务状态与结果 | — | 需 |
| DELETE | `/api/jobs/:id` | 取消/删除任务 | — | 需 |

> 任务只在内存跑，重启即 failed；前端 `Network.request` 必显式 `timeout ≤55s`（60s 硬顶，D-198/199）。

### 5.17 library/folders 与 document-folders（文件夹树 · 0033 / 0037）
| 方法 | 路径 | 用途 | 身份 |
|---|---|---|---|
| GET / POST | `/api/library/folders` | 资料库文件夹树列表 / 新建 | 需 |
| PATCH / DELETE | `/api/library/folders/:id` | 改名·移动 / 删除 | 需 |
| GET / POST | `/api/document-folders` | 我的文档文件夹树列表 / 新建 | 需 |
| PATCH / DELETE | `/api/document-folders/:id` | 改名·移动 / 删除 | 需 |
| PATCH | `/api/document-folders/docs/:docId` | 改生成文档的归属文件夹 | 需 |

> ⚠️ 路由声明顺序：`library/folders` 与 `document-folders` 的多段路径须在单段 `:id` 之前，否则被 `:id` 吞掉。共享核心 `FolderServiceCore`（D-312）；我的文档与资料库共用 `folder-tree.ts` / `folder-picker-sheet.tsx`（D-274）。

### 5.18 account / curriculum
| 方法 | 路径 | 用途 | 身份 |
|---|---|---|---|
| DELETE | `/api/account` | 账号级删除（`users` 级联删全部业务行，须先 release 引用） | 需 |
| GET | `/api/curriculum/topics` | 课程主题字典 | 需 |

### 5.19 接口侧近期纪律（D-230 / D-278 / D-316）
- **登录 `subjects` 唯一键冲突（D-230）**：`POST /api/auth/login` 与 `POST /api/auth/qr-login/authorize` 共用 `auth/subject-merge.ts` 解决 `UNIQUE(user_id,name)` 撞键，先改挂引用再删行、在其它表之前执行。
- **整卷识别图片随文字入库（D-278）**：`/api/ocr/recognize-exam` 的 `items[].question_image_keys` 必回填来源图 key（上传不带 `purpose` ⇒ 持久化、⛔ `temp`），否则详情页「从题面图裁图」报无题面图。
- **面客功能名统一「题答同传」**（D-316）：后端错误文案与全站一致，⛔ 不得回退为旧称。

---

## 6. 文件上传协议

**multipart 字段**：`file`（文件）、`purpose`、`archive_to`、`original_name`。

**purpose 语义表（改上传前必看）**：

| 值 | 行为 | 建条目 |
|---|---|---|
| `save` / `1` / `true` | 持久化 | ✅ 图片 → timeline（收件箱）；文档 → library；配 `archive_to=library` 时图片也进资料库 |
| `temp` | 持久化，24h 由孤儿 GC 回收 | ❌ |
| `memory` | 持久化（成长记忆媒体，key 由 `memory_media` 引用） | ❌ |
| `attach` 及其他未知值 | 持久化（**附件**：key 写进别处，如 `content.question_images`） | ❌ |

> ⚠️ 附件类上传绝不能写 `save`：会多出一条「最近题目」，随后保存题目再建一条 ⇒ 首页同一题两行。

**中文文件名**：HTTP 头非 ASCII 会被 Node 按 latin1 读乱 ⇒ 前端显式传 `formData.original_name = encodeURIComponent(name)`，后端 `decodeUploadFileName()` 优先读它并回转。

**限制与失败**：单文件 20MB（内存存储）；配额拦截 413；开发者工具返回的 `http://tmp/...` 是伪 URL，前端必须用 `isRemoteImageUrl()` 判定（裸写 `/^https?:\/\//` 会让后端 `ENOTFOUND tmp`）。

---

## 7. 分页、筛选与排序规范

| 参数 | 语义 | 默认 / 边界 |
|---|---|---|
| `page` | 页码，从 1 起 | 1 |
| `page_size` | 每页条数 | 20（后端上限 100；前端 `PAGE_SIZE=20`） |
| `scope` | timeline 作用域：`recent`（最近）/ `review`（复习本） | recent |
| `subject_id` | 学科过滤；`'none'` 表示未分类（转 NULL） | 空 = 全部 |
| `keyword` | 名称/题干模糊匹配（`ilike`） | 空 |
| `tag` / `category` | 标签 / 记忆分类精确匹配 | 空 |
| `since` | 起始时间（ISO 或日期） | 空；⚠️ 传 `undefined` 会变成字符串导致 500 |
| `grade` | 按年级检索（timeline / library）：12 档连续编号 | 空 = 不筛（**不是** 0，也不是全 0）；见 5.4 的五条规则 |
| `type` | materials/documents 的类型过滤 | 空 |

**排序**：统一按 `created_at desc`（timeline/library/documents/memories）；`subjects` 按 `sort_order`。列表稳定性依赖 `created_at` 唯一性，批量导入时由后端保证递增。

---

## 8. 版本与兼容

**已决策（思傅 2026-10-24）：引入 URI 版本前缀 `/api/v2`，与 v1 共存、渐进切换。当前状态：尚未实施（代码中未启用版本化）。**

实施步骤（实施时按此执行并回写本节）：

1. `main.ts` 在 `setGlobalPrefix('api')` 后调用 `enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })`；现有 controller 一行不改，`defaultVersion:'1'` 隐式映射到 `/api/<路径>`；
2. 需要破坏性变更时新增 `@Controller({ path: 'timeline', version: '2' })` ⇒ `/api/v2/timeline`，与 v1 并存；
3. 前端开关：`src/services/net.ts` 增加常量 `API_VERSION`（默认空串 = v1），所有请求经统一封装拼接，**禁止各 service 手写 `/v2`**；
4. 迁移纪律：v2 上线必须同步更新本文第 5 章与第 9 章；v1 弃用后至少保留一个完整发布周期并标注「已弃用」；
5. 非版本化端点：`/api/health` 等基础设施保持不版本化；
6. 兼容底线：字段只增不改、弃用字段保留读取一个周期、错误码只增不复用。

**首个迁移候选**：`timeline`、`answer-search`（待确认）。

---

## 9. 前端调用对照表

> `src/services/api.ts`（主）、`auth.ts`、`memory.ts`、`chat.ts`；缓存域：`tl`（时间线）/ `subj`（学科）/ `lib`（资料库）/ `doc`（文档）/ `mem`（记忆）。

| 前端函数（业务域） | 端点 | 写后失效域 |
|---|---|---|
| `uploadFile` | `POST /api/upload` | 调用方按需 |
| `getSubjects` / `createSubject` / `updateSubject` / `deleteSubject` | `/api/subjects*` | `subj` |
| `getTimeline` / `getTimelineOverview` | `GET /api/timeline`、`/overview` | 读 |
| `createTimeline` / `createTimelineBatch` / `updateTimeline` / `deleteTimelines` | `/api/timeline*` | `tl` |
| `addToReviewBook` / `removeFromReviewBook` | `/api/timeline/review-book` | `tl` |
| `getSimilarQuestions` / `markReviewed` | `/api/timeline/:id/similar`、`/review` | `tl`（review 影响掌握状态） |
| `getLibrary` / `createLibraryDoc` / `updateLibraryDoc` / `deleteLibraryDocs` | `/api/library*` | `lib` |
| `exportDocument` / `combinePdf` | `/api/document/export`、`/api/pdf/combine` | `doc` |
| `getDocuments` / `renameDocument` / `deleteDocuments` | `/api/documents*` | `doc` |
| `recognizeExam` / `recognizeDoc` / `recognizeExamUrl` / `exportDocx` | `/api/ocr/*` | — |
| `extractWrong` / `recropWrong` / `ocrPage` / `processImage` / `getImageCapabilities` | `/api/image/*` | — |
| `solveQuestion` | `/api/search/solve` | — |
| `searchAnswer(itemId, {mode, force})` | `/api/answer-search/:id` | —（不写库） |
| `getQuotaUsage` | `/api/quota/usage` | 读 |
| `login` / `getMe` / `updateProfile` / `logout` | `/api/auth/*` | 身份切换点清全缓存 |
| `getMemories` / `createMemory` / `updateMemory` / `deleteMemories` / `addMemoryMedia` | `/api/memories*` | `mem` |
| `getKnowledge` / `createKnowledge` 等 | `/api/chat/knowledge*` | —（管理端） |
| `sendChatMessage` / `getChatMessages` | `/api/chat/message`、`/api/chat/messages` | — |
| 通用对话（`services/chat.ts`） | `POST /api/chat` | — |
| `openStorageFile`（`services/net.ts`） | `/api/storage/files/{fileKey}` | 读 |
| `submitImageJob` / `pollJob` | `/api/jobs*` | —（60s 硬顶异步） |
| `getLibraryFolders` / `createLibraryFolder` 等 | `/api/library/folders*` | `lib` |
| `getDocumentFolders` / `createDocumentFolder` 等 | `/api/document-folders*` | `doc` |
| `editPdfFile` / `getDocxStructure` / `editDocxFile` | `/api/library/edit-pdf`、`/docx-structure`、`/edit-docx` | `lib` |
| `deleteAccount` | `DELETE /api/account` | 清全缓存 |
| `getCurriculumTopics` | `GET /api/curriculum/topics` | 读 |

**已定义但前端未调用**：`/api/questions*`、`/api/materials*`（v3 遗留，见 5.14）；`/api/auth/qr-login/*`（仅 H5 扫码落地页调用）。

---

## 10. 接口变更流程

改动一个接口的检查清单（按顺序）：

1. DTO（字段、校验、清洗 `cleanStr/cleanDate/cleanInt`）；
2. Controller（路由、方法、身份 `requireUserId`/`requireAdmin`）；
3. Service（隔离 `.eq('user_id')`、删除行数校验、写后缓存失效）；
4. 前端 `api.ts` 函数 + 类型（`src/types`）+ 调用页面；
5. **本文第 5 章与第 9 章**（契约与对照表）；
6. e2e 用例（`server/dynamic-tests/` 或 QA-15 登记）；
7. 重建后端 dist（`npx nest build`）与小程序 dist（`pnpm build:weapp`）+ 特性串校验；
8. 真机回归（前端改动需重新生成二维码扫码）。

---

## 附录 A · e2e 用例索引

本文不重复写用例细节，指向 **QA-15**（接口用例编号按本文第 5 章的 controller 分组编排）。

---

## 附录 C · 历史沿革与决策来源索引

> 正文陈述当前接口契约；本附录集中登记版本变更与决策来源，全文见 `docs/design/method/decision-log.md`。

### C.1 版本沿革
- **v1.0（2026-10-25）**：按当时代码全量提取 20 controller / 70 处理器；标注 `mode` 走 body、身份缺失表现为 500 等实测坑；第 8 章 `/api/v2` 标「已决策未实施」。
- **v1.1（2026-11-04）**：补 `settings` 整节（5.15）与 `grade` 检索五条不拦截规则（`P-005` / `D-008`）。
- **v1.2（2026-12-24，本次）**：按当前实现回写规模至 26 controller / 126 处理器；§1 补 CORS 暴露 `X-Auth-Token`、60s 硬顶与 202 异步、稳定排序；§5.2/5.4/5.5/5.7/5.9 补新增端点；新增 §5.16~5.19（jobs / 文件夹树 / account / curriculum / 接口纪律 D-230/D-278/D-316）；§9 补前端调用对照；新增本附录收敛历史沿革。

### C.2 决策来源索引
D-198/199（60s 硬顶 + `/api/jobs`）、D-230（`subject-merge.ts`）、D-271（稳定排序 + 416 收敛）、D-278（整卷识别图片随文字入库）、D-300/301（母卷随分题、PDF 页面管理）、D-312/314（文件夹服务收口）、D-316（题答同传更名）。

---

## 变更记录（历史沿革）

| 版本 | 日期 | 变更摘要 |
|---|---|---|
| v0.0 | 2026-10-23 | 建立提纲（待审） |
| v1.0 | 2026-10-25 | 全章正文落地：按 2026-10-25 代码全量提取 **20 controller / 70 处理器**端点表、统一信封与错误码表、鉴权链路、上传 purpose 语义表、分页筛选规范、前端调用对照表、变更流程；标注 `mode` 必须走 body、身份缺失表现为 500 等实测坑；第 8 章 `/api/v2` 标注为「已决策未实施」 |
| v1.1 | 2026-11-04 | **补 `settings` 整节（5.15）** —— 原文档根本没有 settings 端点表，`GET /api/settings`、`PUT /api/settings/ai` 长期漏记；同时新增 `PUT /api/settings/grade` 与 `grade` / `grade_label` / `grade_rollover` 三个响应字段。**年级检索（`P-005` / `D-008`）**：5.4 timeline 补 `grade` 入参与五条不拦截规则（不传不筛 / 本年级有命中不扩散 / 0 命中 ±1→±2 / NULL 永远可见 / 计数失败按 0 处理），5.5 library 补 `grade` 入参与创建快照、PATCH 可改；7 章筛选表补 `grade` 行，写明「空 = 不筛，不是 0」 |
| v1.2 | 2026-12-24 | 按当前实现回写：规模 20/70→**26 controller / 126 处理器**；§1 补 CORS 暴露 `X-Auth-Token`、60s 硬顶与 202 异步、稳定排序；§5.2/5.4/5.5/5.7/5.9 补新增端点；新增 §5.16~5.19（jobs / 文件夹树 / account / curriculum / 接口纪律 D-230/D-278/D-316）；§9 补前端调用对照；新增附录 C 收敛历史沿革，正文加阅读约定 |
| v1.3 | 2026-12-26 | 搜题口径统一（D-335）：§5.10 `answer-search` 入参说明改为「仅 `kb` 对用户开放；缺省 `search` 为后端保留通道」，补「不构成三模式」说明；接口路径与字段不变 | §5.10 | 思傅 |
