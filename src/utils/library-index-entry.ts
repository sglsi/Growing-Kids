/**
 * 「这份资料现在能不能点一下建索引」（P-065 / D-172）
 *
 * 为什么要单独一个纯函数：
 *   · 列表里每条都要判一次，判定散在 JSX 里没法测；
 *   · 判错了有两种后果，都很难看——给不该给的按钮（点下去什么都不变，用户以为坏了），
 *     或者该给的不给（用户看到「暂不能按内容搜索」，却没有任何出口）。
 *
 * 🔴 零依赖：验证模块（M125）直接真编译跑，不引 Taro/React。
 *    PDF 判据与 `src/services/net.ts` 的 `isPdfFile` 同为 `/pdf/i`——那一份在 Taro 环境里，
 *    纯函数层不能 import（会连带把网络层拖进来），所以这里保留同一条正则。
 */

export interface IndexEntryDoc {
  name: string
  mime_type?: string | null
  /** ok / pending / none / skipped / too_big；undefined = 旧数据还没抽过 */
  text_status?: string | null
  ocr_status?: 'pending' | 'indexed' | 'failed' | 'skipped' | null
  ocr_source?: 'machine' | 'reviewed' | null
}

/**
 * 可建索引＝「还可能有文字没抽出来」。
 *
 * 明确返回 false 的两种：
 *   · `text_status === 'ok'`：已有正文，再点也不会变；
 *   · `ocr_status === 'indexed'`：OCR 文本已落库、已经能搜。这里面 reviewed 是用户校对过的
 *     可信层（机器不许覆盖，见 `markOcrReviewed`），machine 虽只供检索但也已经可用——
 *     两种情况给按钮都是「点下去什么都不变」，只会让人以为没生效。
 *
 * 其余按格式判：图片走 OCR 队列；PDF/Word/TXT 走文字层抽取；其它格式给了按钮也只会
 * 回 skipped，等于骗人，所以不给。
 */
export function canBuildIndex(d: IndexEntryDoc): boolean {
  const st = (d.text_status || '').toLowerCase()
  if (st === 'ok') return false
  if (d.ocr_status === 'indexed') return false
  // 已经判过「类型不支持 / 文件过大」的，重试还是同一结果——给按钮等于让人反复点同一堵墙
  if (st === 'skipped' || st === 'too_big') return false

  const mime = (d.mime_type || '').toLowerCase()
  const name = d.name || ''
  if (mime.startsWith('image/')) return true
  // 老数据的 mime_type 可能是空串（导入早于字段落地），扩展名要能兜住，
  // 否则一张 jpg 因为没 mime 被判成「不支持」，用户就看不到重试按钮
  if (/\.(jpe?g|png|webp|heic|heif|gif|bmp)$/i.test(name)) return true
  if (/pdf/i.test(mime) || /pdf/i.test(name)) return true
  if (mime.includes('word') || /\.docx?$/i.test(name)) return true
  if (mime.startsWith('text/') || /\.(txt|md)$/i.test(name)) return true
  return false
}

/**
 * 后端状态 → 用户该看到的那句话（P-065）。
 *
 * 分开写而不是在 JSX 里 if/else：这段文案是「承诺」，措辞直接决定用户会不会守着刷新。
 * 返回 null 表示「不用弹说明，普通提示即可」，由调用方决定用 Toast 还是 Modal。
 */
export interface IndexOutcomeCopy {
  /** 需要用户确认的长说明（Modal）；null = 一句 Toast 就够 */
  detail: string | null
  /** Toast 文案 */
  toast: string
}

export function describeIndexOutcome(
  status: 'already' | 'ok' | 'queued' | 'none' | 'skipped' | 'too_big' | 'pending',
  window: string,
): IndexOutcomeCopy {
  switch (status) {
    case 'ok':
      return { detail: null, toast: '已建立文字索引，现在能按内容搜了' }
    case 'queued':
      return {
        toast: '已排入识别队列',
        detail: `扫描件要逐页识别，会在低峰时段（${window}）自动处理，完成后就能按内容搜索。不用守着，明天再搜就行。`,
      }
    case 'already':
      return { detail: null, toast: '已按你校对的内容建立索引' }
    case 'too_big':
      return { detail: null, toast: '文件超过 40MB，暂不抽取文字' }
    case 'skipped':
      return { detail: null, toast: '这种格式不支持按内容搜索' }
    case 'none':
      return {
        toast: '这份没有可抽的文字',
        detail: '它是扫描件或纯图片，需要文字识别；当前识别队列未开启，暂时只能按文件名搜索。',
      }
    default:
      // pending：抽取环境出问题（脚本缺失/超时），重试有意义但不承诺时间
      return { detail: null, toast: '抽取服务暂时不可用，稍后再试' }
  }
}
