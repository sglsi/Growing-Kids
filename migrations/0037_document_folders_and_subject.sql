-- ============================================================
-- 0037 导出成品的科目/文件夹/时间管理（P-036 · D2 · L1）
-- ------------------------------------------------------------
-- 背景：documents 表只存 title/type/file_key/mime/size/meta（0002），
--       随着导出件增多，家长需要像资料库一样按科目/文件夹管理成品。
--
-- 思傅 2026-11-20 拍板：
--   · 给 documents 加「科目 + 归属范围 + 文件夹」维度；
--   · **文件夹新建独立表 document_folders，不共享 library_folders**
--     ——导出成品与资料库原料是两套不同资料系统（D-108 export-archive vs 资料库）；
--   · 「综合科目」用虚拟值：subject_id=NULL 且 subject_scope='mixed'，
--     **不建 subjects 行**（避免污染用户自建学科下拉、破坏 unique(user_id,name)）。
--
-- 设计约束（沿用 0033 的成熟模式）：
--   · 文件夹 parent_id 自引用表达无限层级，NULL=根级；只软删（deleted_at）；
--   · 所有 FK on delete set null：删文件夹/学科不连带删成品；
--   · 本库无 RLS ⇒ 所有查询在应用层必须 .eq('user_id', userId)（索引按 user_id 前缀）；
--   ·  folder_id = NULL 表示「未归类/根目录」，不是删除标记。
--
-- 幂等：全部 if not exists / add column if not exists，可重复执行，影响 0 行。
-- 不建真实「综合」subjects 行；不改 library_docs / library_folders；
-- 不改判定层、间隔表、答案口径。
-- ============================================================

-- ------------------------------------------------------------
-- 1) 独立文件夹表：导出成品专用，与 library_folders 完全隔离
-- ------------------------------------------------------------
create table if not exists document_folders (
  id          varchar(36) primary key default gen_random_uuid(),
  user_id     varchar(36) not null references users(id) on delete cascade,
  parent_id   varchar(36) references document_folders(id) on delete set null,
  name        varchar(128) not null,
  created_at  timestamp with time zone not null default now(),
  deleted_at  timestamp with time zone
);

create index if not exists document_folders_user_parent_idx
  on document_folders (user_id, parent_id)
  where deleted_at is null;

comment on table document_folders is
  '导出成品（documents）专用文件夹，独立资料系统，不与 library_folders 共享；parent_id 自引用无限层级，软删。';
comment on column document_folders.parent_id is
  '父文件夹 id；NULL=根级文件夹。层级不限深度，应用层需防循环引用。';

-- ------------------------------------------------------------
-- 2) documents 加管理维度
-- ------------------------------------------------------------
-- subject_scope：single=单一学科（subject_id 指向真实学科）；
--                mixed=多科目综合（subject_id=NULL，虚拟"综合"）；
--                none=无题目/无法确定（subject_id=NULL）。
-- 用 CHECK 锁三态，杜绝 subject_id 与 mixed 同时出现的不一致。
alter table documents
  add column if not exists subject_id varchar(36) references subjects(id) on delete set null;
alter table documents
  add column if not exists folder_id varchar(36) references document_folders(id) on delete set null;
alter table documents
  add column if not exists subject_scope varchar(8) not null default 'none';

-- 幂等加 CHECK 约束（PG 不支持 add constraint if not exists，用 DO 块判存在）
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'documents_subject_scope_check' and conrelid = 'public.documents'::regclass
  ) then
    alter table documents
      add constraint documents_subject_scope_check
      check (subject_scope in ('single', 'mixed', 'none'));
  end if;
end $$;

-- 一致性守卫：single 必须有真实 subject_id；mixed/none 必须 subject_id 为空。
-- 存量行 subject_scope 默认 none 且 subject_id 为 NULL（新列），满足守卫。
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'documents_subject_scope_consistency' and conrelid = 'public.documents'::regclass
  ) then
    alter table documents
      add constraint documents_subject_scope_consistency
      check (
        (subject_scope = 'single' and subject_id is not null)
        or (subject_scope in ('mixed', 'none') and subject_id is null)
      );
  end if;
end $$;

create index if not exists documents_user_subject_idx
  on documents (user_id, subject_id)
  where deleted_at is null;
create index if not exists documents_user_folder_idx
  on documents (user_id, folder_id)
  where deleted_at is null;

comment on column documents.subject_scope is
  'single=单一学科(subject_id 非空)；mixed=多科目综合(虚拟,subject_id 为空)；none=无题目/无法确定。';
comment on column documents.folder_id is
  '导出成品所属文件夹(document_folders)；NULL=未归类/根目录。删除文件夹不删除成品。';
-- 时间属性：created_at(0002 已有)=归档时间；导出覆盖的时间窗存入 meta.time_scope={start,end}，
-- 由导出链路写入，作为「生成参数」而非独立查询列（符合 meta 既定语义）。
