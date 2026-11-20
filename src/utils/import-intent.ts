import Taro from '@tarojs/taro'

/**
 * D3（P-036 · 导入入口统一）：把一个「导入」动作先问清意图，再落到不同的数据表。
 *
 * 背景（2026-11-20 梳理，D-108/P-036）：项目里有两类「导入」，名字接近但落点完全不同——
 *   · 识别页「导入文档」：上传拿 URL → OCR/切题 → **进收件箱（timeline_items）**，是"录入题目"；
 *   · 资料库「导入」：`purpose=save & archive_to=library` → **写 library_docs**，是"存为资料"。
 * 入口文案都叫"导入"，用户点之前无法判断文件会去哪儿，容易"以为存进资料库，其实进了收件箱"。
 *
 * 做法（不改后端 upload 契约、不改识别页三种模式、不改资料库就地归档语义）：
 *   1. 调用方先 `askImportIntent()` 让用户选意图；
 *   2. 再 `routeImportIntent()` 按意图落地。
 *
 * 🔴 红线：本文件只做"问意图 + 跳转"，不碰隐私门（`guardPolicy`/`guardPrivacy` 仍由落点页面各自把关），
 * 也不改 `uploadFile` 的 purpose 分流；取消返回 null，调用方静默不动。
 */
export type ImportIntent = 'question' | 'resource'

/** 意图选项文案：两行都写清"文件会落到哪里"，这是 D3 要解决的核心问题 */
export const IMPORT_INTENT_LABELS = [
  '录入题目（识别后进收件箱）',
  '存为资料（归档到资料库）',
] as const

/** 一次性标记：资料库是 tabBar 页，只能 switchTab，靠它让资料库显示后自动展开导入选择 */
export const LIB_IMPORT_PENDING_KEY = 'lib_import_pending'

/**
 * 弹意图选择。用户取消/点遮罩返回 null（不是错误，不打日志、不 toast）。
 * 用 async/await + 显式 try/catch，避免 `.catch(() => {})` 空 catch 掩盖真实故障。
 */
export async function askImportIntent(): Promise<ImportIntent | null> {
  try {
    const res = await Taro.showActionSheet({ itemList: [...IMPORT_INTENT_LABELS] })
    if (res.tapIndex === 0) return 'question'
    if (res.tapIndex === 1) return 'resource'
    return null
  } catch {
    // ActionSheet 的 reject 只有"用户取消"一种（微信基础库行为），静默返回
    return null
  }
}

/**
 * 按意图落地。
 * · question → 识别页「导入文档」模式（识别后进收件箱；页面内仍可切拍照/粘贴）
 * · resource → 资料库 tab（切过去后由资料库消费 LIB_IMPORT_PENDING_KEY 自动展开导入选择）
 */
export function routeImportIntent(intent: ImportIntent | null): void {
  if (intent === 'question') {
    Taro.setStorageSync('recog_mode', 'doc')
    Taro.navigateTo({ url: '/pages/recognize/index' })
    return
  }
  if (intent === 'resource') {
    Taro.setStorageSync(LIB_IMPORT_PENDING_KEY, '1')
    // 资料库是 tabBar 页：只能 switchTab，navigateTo 会被微信拒绝（点了没反应）
    Taro.switchTab({ url: '/pages/library/index' })
  }
}
