export interface Document {
  id: string
  user_id: string
  title: string
  /** docx: Word 汇总；pdf: 合成 PDF */
  type: string
  file_key: string
  mime_type: string | null
  size_bytes: number | null
  meta?: Record<string, unknown>
  /** P-036 D2：归属学科（single 时非空；mixed/none 时为空） */
  subject_id?: string | null
  /** P-036 D2：single=单一学科 / mixed=多科目综合（虚拟，不建 subjects 行）/ none */
  subject_scope?: 'single' | 'mixed' | 'none'
  /** P-036 D2：导出成品文件夹（独立 document_folders，不共享 library_folders） */
  folder_id?: string | null
  created_at: string
  url?: string
}

export interface CreateDocumentInput {
  title: string
  type: string
  file_key: string
  mime_type?: string
  size_bytes?: number
  meta?: Record<string, unknown>
  subject_id?: string | null
  subject_scope?: 'single' | 'mixed' | 'none'
  folder_id?: string | null
}

export interface DocumentQuery {
  type?: string
  keyword?: string
  page?: number
  page_size?: number
  /** P-036 D2：按学科筛选；'mixed'/'none' 为虚拟筛选值 */
  subject_id?: string
  /** P-036 D2：按文件夹筛选；'root'/'null' = 未归类 */
  folder_id?: string
}
