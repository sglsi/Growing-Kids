-- D-133 / P-046（2026-11-22）：自有资料「隐藏 OCR 检索层」
--
-- 口径（思傅拍板 Q1①/Q3①/Q4①/Q5①）：
--   · 只处理 library_docs 中**本用户自己上传**的图片 / 扫描件；公共库 netdisk_files 一行不碰；
--   · ocr_text 是机器识别的**隐藏检索文本**：只进资料库检索，不进答案判定、不前端展示；
--   · 用户在识别功能里校对接受后回写，ocr_source='reviewed' 才作为可信文本；
--   · 原文件 / text_content（文字层正文）一律不覆盖。
-- 本迁移只加列 / 加表 / 建索引，零数据改写，可重复执行。
-- 派生数据：恢复备份后须重跑离线 OCR 任务重建，不进备份（同 question_objects 口径）。

alter table library_docs
  add column if not exists ocr_text text,
  add column if not exists ocr_status varchar(16) not null default 'pending',
  add column if not exists ocr_source varchar(16),
  add column if not exists ocr_updated_at timestamptz;

comment on column library_docs.ocr_text is
  '机器/用户校对的隐藏检索文本；仅供本用户资料库检索，前端不展示，不参与答案判定';
comment on column library_docs.ocr_status is
  'pending|indexed|failed|skipped；机器识别完成记 indexed，不代表已经校对';
comment on column library_docs.ocr_source is 'machine|reviewed；未校对前一律 machine';

create index if not exists library_ocr_pending_idx
  on library_docs (created_at) where ocr_status = 'pending' and deleted_at is null;

-- 独立低峰任务队列：与 async_jobs（用户主动触发的短任务）彻底分开。
-- 每行对应一份自有资料的 OCR 补索引；进程重启不丢（落库），失败可重跑。
create table if not exists library_ocr_jobs (
  id             varchar(36) primary key default gen_random_uuid(),
  user_id        varchar(36) not null references users(id) on delete cascade,
  library_doc_id varchar(36) not null references library_docs(id) on delete cascade,
  status         varchar(16) not null default 'pending', -- pending|running|done|failed
  attempts       int         not null default 0,
  pages          int         not null default 0,
  error          text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists library_ocr_jobs_pending_idx
  on library_ocr_jobs (status, created_at) where status = 'pending';
create unique index if not exists library_ocr_jobs_once_idx
  on library_ocr_jobs (library_doc_id) where status in ('pending', 'running');
