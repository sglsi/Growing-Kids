/**
 * 存储变体档位工具（零依赖纯函数，M151 直接真跑）。
 *
 * 背景：入库时同一张图会派生三档，key 形如 `blobs/xx/<内容哈希>/<variant>.webp`：
 *   - original —— 原始字节（打印/二次裁剪用）
 *   - display  —— 长边 ≤1600 / WebP q80（日常展示，也是 `/api/storage/files/` 直接给的）
 *   - thumb    —— 宽 ≤400（列表小图）
 * 三档**同目录同哈希**，只有最后一段文件名不同；而 `/api/storage/files/<key>` 是纯路径
 * 寻址（key 不进签名），所以「把 thumb 换成 display」是一次安全的字符串替换。
 *
 * 🔴 D-201（思傅 2026-12-01 真机「自动调正后文字变模糊」）：
 *   生产日志实证那次自动调正的**输入就是 400×330**，而 400×330 正好是题库第一张
 *   （690×569）的缩略图尺寸，且当时上传的字节数与 `blobs/4b/4bf94812…/thumb.webp`
 *   完全一致（19,286B）⇒ 编辑器拿到的是 thumb 的 URL。几何纠偏只重采样、不放大，
 *   输入 400 宽输出就只有 438 宽，上屏必然糊。
 *
 * ⛔ 不要把它写成「先试 thumb、失败再试 display」的猜测链：这里只是把「明确更差的一档」
 *    换成「同一张图的更好一档」；换过去仍失败时，调用方本就有「图片读取失败」兜底。
 */

/** `.../thumb.webp`（含 jpg/png 与 `?query` / `#hash`）→ `.../display.<同扩展名>` */
export function upgradeThumbUrl(u: string): string {
  if (!u) return u
  return u.replace(/\/thumb\.(webp|jpe?g|png)(\?|#|$)/i, '/display.$1$2')
}

/** 这张 URL 是否指向缩略图档（用于日志/门禁取证，不参与判定） */
export function isThumbUrl(u: string): boolean {
  return /\/thumb\.(webp|jpe?g|png)(\?|#|$)/i.test(u || '')
}
