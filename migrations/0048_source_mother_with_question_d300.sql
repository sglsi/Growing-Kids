-- 0048 D-300：分题母卷退出资料库（母卷随分题保存，只存一张原图，多题链接它）
-- ===========================================================================
-- 背景（思傅 2026-12-22 实测）：
--   D-286 把自动分题的来源整页登记成 library_docs(source='paper_source', tag='母卷')，
--   用户打开资料库看到一堆「母卷 · … 第N页」条目。本意不是把母卷当资料库存档，
--   而是：**母卷与拆出的分题强关联**——一张母卷拆成多题时只存一张原图，其余题目
--   链接到该母卷 key；后期核对某题（裁剪不贴合 / 文字核对有误）时能对照原卷。
--
-- 新代码（D-300）：
--   · recognize 自动分题按框保存不再调 createLibrarySource / 不再写 source_doc_id，
--     改为每题 content 写 source_image_key / source_image_keys（同页多题共用同一个 key，
--     只存一张原图）；详情页按 source_image_keys 签名 URL 提供「看原卷」核对入口。
--   · 本迁移只清理**已经被题目引用**的旧母卷资料库条目（旧版 source_doc_id 指向它们）。
--
-- ⚠️ 必须遵守（与 0044/0045 的引用计数口径一致）：
--   1) 只 DELETE library_docs 行，**不释放 blob 引用计数、不删对象存储文件**——
--      母卷原图仍被题目 content.source_image_key / source_image_keys 引用（ref_count 保留）。
--   2) 不动**未被任何题目引用**的 paper_source 条目（图片编辑器 / 首页·学科页「另存」
--      等独立入口写入的，不属于分题母卷；由对应业务自行负责）。
--   3) 不动 timeline_items 里的 source_doc_id（仅旧数据追溯用，读取路径不依赖它）。
--   4) 幂等：可重复执行，第二次删 0 行。
-- ===========================================================================

delete from library_docs l
where l.source = 'paper_source'
  and exists (
    select 1
    from timeline_items t
    where t.user_id = l.user_id
      and t.deleted_at is null
      and t.kind = 'question'
      and t.content->>'source_doc_id' = l.id
  );
