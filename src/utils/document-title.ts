/**
 * 复习资料归档标题（思傅 2026-11-27：科目 + 数量 + 日期）
 *
 * 背景：旧标题是「练习卷 / 答疑解惑 · 2026/11/27」，家长在「我的文档」里
 * 只看到用途和时间，分不清是哪一科、多少题。新口径固定三段：
 *   `<科目> · <N>题 · <YYYY-MM-DD>`
 *
 * 科目口径：
 *   - 这批题只落在一个学科 ⇒ 该学科名；
 *   - 手动勾选跨学科 ⇒ 「多科」（不胡乱挑其中一科当代表）；
 *   - 没有学科信息 ⇒ 优先用当前筛选学科，否则「未分类」。
 *
 * 🔴 零依赖：不放 React/Taro import，验证模块可单独编译真跑格式断言。
 * 日期用本地 getFullYear/getMonth/getDate 拼装——只格式化「现在」，
 * 不解析任何 `yyyy-MM-ddTHH:mm` 字符串（跨端 iOS Invalid Date 红线）。
 */
export interface TitleSubject {
  id: string
  name: string
}

export interface TitleQuestion {
  subject_id?: string | null
}

export function buildDocumentTitle(
  questions: readonly TitleQuestion[],
  subjects: readonly TitleSubject[],
  activeSubject: string,
  now: Date = new Date(),
): string {
  const ids = new Set<string>()
  for (const q of questions) {
    if (q.subject_id) ids.add(q.subject_id)
  }

  let subjectName: string
  if (ids.size > 1) {
    subjectName = '多科'
  } else if (ids.size === 1) {
    subjectName = subjects.find((s) => s.id === Array.from(ids)[0])?.name || '未分类'
  } else if (activeSubject) {
    subjectName = subjects.find((s) => s.id === activeSubject)?.name || '未分类'
  } else {
    subjectName = '未分类'
  }

  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${subjectName} · ${questions.length}题 · ${y}-${m}-${d}`
}
