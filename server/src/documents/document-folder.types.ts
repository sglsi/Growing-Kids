/** 导出成品文件夹（P-036 D2）：与 library_folders 完全独立，不共享。 */
export interface DocumentFolder {
  id: string
  user_id: string
  parent_id: string | null
  name: string
  created_at: string
}
