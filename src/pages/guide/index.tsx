import { useState } from 'react'
import { View, Text, ScrollView, Image } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { useFontScaleClass } from '@/services/font-scale'
import { BRAND_TEXT } from '@/lib/theme'
import { resetOnboarding } from '@/lib/onboarding-store'
import helpInputImg from '@/assets/help/flow-input.png'
import helpExportImg from '@/assets/help/flow-export.png'
import helpReviewImg from '@/assets/help/flow-review.png'
import {
  HELP_TASKS,
  HELP_TOPIC_IDS,
  HELP_TOPIC_LABEL,
  TAB_ROUTES,
  searchHelpTasks,
  type HelpTask,
  type HelpTopic,
} from '@/constants/help-content'

/**
 * 学习手册 / 帮助中心（原拟名「功能一览」，按内容实质改名）。
 *
 * P-063 P1：从「设计来由 + 功能一览」升级为**按任务组织、可搜索**的帮助中心；
 * P-114（D-273）：任务卡五段（一句话 / 步骤 / 做完的样子 / 常见卡点 / 去这里 + 常见问题），
 *  - 页内问号带 topic 跳来：**只展开对应任务**，其余收进「其他任务（N）」可展开；
 *  - 搜索走 help-content 的纯函数 searchHelpTasks（归一化 + 同义词 + 权重），无结果给 3 个推荐；
 *  - 「去这里」：tab 页只能 Taro.switchTab 且不带 query，非 tab 页 Taro.navigateTo。
 *
 * 合规边界（个人主体 + 教育信息服务类目）：
 *  - 文案保持中性，不写课程化、培训化或结果承诺类的表述（禁用词以 M16 为准）；
 *  - 不宣称任何效果，不作权威背书；
 *  - 不引入拍照搜题形态；全页纯静态、零网络请求、零写操作、零个人信息。
 */

type Section = {
  heading: string
  lead: string
  paragraphs: string[]
  /** 该节对应的功能名，点到为止，不跳转（避免小程序里多余的路由依赖） */
  related?: string
}

const SECTIONS: Section[] = [
  {
    heading: '一、先把散在纸上的东西收拢起来',
    lead: '卷子、练习册、草稿纸上的题目，当时会做，过两周就找不到了。',
    paragraphs: [
      '拍照是最省事的入口：把纸面上的题目和答案拍下来，识别成可编辑的文字，题目里的图也一起留在这一条记录上。文字可以自己改，数学符号可以补，图形不会被丢掉。',
      '存下来之后按学科、年级、时间归档，需要时按关键词找回来。选几道题就能合成 PDF 或 Word：可以只出题、不带答案，打印出来重新做一遍；也可以连答案和解析一起，用于对答案。',
      '这些动作只做一件事：把原本会散掉、会丢掉的纸面内容，变成以后还能翻出来、还能再用一次的东西。',
    ],
    related: '拍照整理题目 · 图片编辑 · 归档 · 汇总导出',
  },
  {
    heading: '二、为什么要过几天再做一次',
    lead: '「这次做对了」和「过一阵还能做对」，是两件不同的事。',
    paragraphs: [
      '刚看完就重做，靠的往往是短时熟悉；隔一段时间、没有提示、换个情境还能做对，才说明真的留下来了。所以复习不是当天多刷几遍，而是把同一道题分散到不同的日子里。',
      '本小程序把回顾安排在若干固定间隔上（可在设置里选择标准或精简）：做对了就往后推一档，做错了回到第二天重来，走完所选档数这道题就算告一段落。间隔是固定的，不做智能预测，也不按做题时长或连续天数排名。',
      '重点只在一件事：让该重现的题目，在快忘的时候再出现一次。',
    ],
    related: '题目标记与回顾 · 复习本',
  },
  {
    heading: '三、错题为什么要改，不只是抄下来',
    lead: '把错题抄一遍，通常只记住了「我错过」，没记住「错在哪」。',
    paragraphs: [
      '一条有用的错题记录，除了题目本身，还该留下当时的错误作答、错在哪里、正确做法是什么，以及下一次重做的结果。缺了这些，回头翻到时仍然只能重新想一遍。',
      '所以标记错题之后，真正有用的是按排程回来重做，并记下这次是做对还是又错了。做错的题会回到较近的间隔，做对的才慢慢往后放。错误本身是要被用掉的信息，不是要被收藏的纪念。',
      '这里不提供标准答案，也不代替老师的讲解；答案和解析都由你自己录入、自己核对。',
    ],
    related: '错题标记 · 错因 · 重做记录',
  },
  {
    heading: '四、记录与回顾',
    lead: '学习之外发生过什么，有时恰好是后来想不起来时最需要的线索。',
    paragraphs: [
      '「记忆」里可以记当天的事、心得和感受，按分类、时间、科目、关键词翻看。它不做每日计数、不统计时长、不排名，也不参与任何判定，只是留给以后翻看。',
      '把零散的纸面内容收拢起来、把值得重做的题留下来、把当时的情形记上几句，这三件事合在一起，才让「过一阵再回头看」变成一件真的做得到的事，而不是一句打算。',
    ],
    related: '生活记录 · 资料存储',
  },
  {
    heading: '五、功能一览',
    lead: '按做的事分类，不按页面分类。',
    paragraphs: [
      '拍下来：拍照整理题目，识别成可编辑文字，题图同存，支持数学等特殊符号。',
      '理一理：图片可裁剪、旋转、高清处理、文字识别；默认不改动原图，处理结果另存，原图保留。',
      '收起来：按学科、年级、存储时间归档保存，支持关键词与标签查找。',
      '标一标：重点题、错题加入复习本，按固定间隔安排回顾，做对做错各记一次。',
      '带出去：选中条目合成 PDF 或 Word，可只生成题目、也可题目与解答合并，便于打印或在别的设备上查看。',
      '存资料：上传并整理各类学习资料，按学科归类，日后查阅。',
      '记生活：日常、心得、感悟分类记录，按时间与关键词翻看。',
    ],
  },
]

/**
 * D-277（GK-SRS-25 P3 / §10）：关键任务卡配的静态示意图，只做 3 张（拍照框选 / 汇总三入口 / 复习安排）。
 * - 图与文案的对应关系只在本页维护：`help-content.ts` 保持纯数据（Node 侧门禁可直接加载，不 import 图片）；
 * - 体积上限 300KB（本组 3 张合计约 229KB），alt 用文字复述图意，图挂了也能读懂步骤。
 */
const HELP_FIGURES: Partial<Record<HelpTopic, { src: string; alt: string; caption: string }>> = {
  input: {
    src: helpInputImg,
    alt: '拍照后系统自动框出题目，只勾选要存的题；识别不准可先点「只存图」',
    caption: '图：框选要存的题；识别不准可先「只存图」',
  },
  export: {
    src: helpExportImg,
    alt: '三个汇总入口都通往同一张汇总页，选好用途和格式后成品存进复习本「我的文档」',
    caption: '图：三个入口都能汇总；成品进复习本「我的文档」',
  },
  review: {
    src: helpReviewImg,
    alt: '到期后点「开始复习」，做对往后推一档，做错回到第二天并顺手记错因',
    caption: '图：做对往后推一档，做错回到第二天重来',
  },
}

/** 任务卡：一句话 / 示意图（有则显示）/ 步骤 / 做完的样子 / 常见卡点（默认收起）/ 常见问题（默认收起）/ 去这里 */
function TaskCard({ t, onGo }: { t: HelpTask; onGo: (t: HelpTask) => void }) {
  const [showPitfalls, setShowPitfalls] = useState(false)
  const [showFaq, setShowFaq] = useState(false)
  const fig = HELP_FIGURES[t.topic]
  return (
    <View id={`help-${t.topic}`} className="mt-5 rounded-2xl border border-border p-4">
      <Text className="block text-base font-semibold text-foreground">{t.title}</Text>
      <Text className="mt-1 block text-sm font-medium text-foreground">{t.lead}</Text>
      {fig ? (
        <View className="mt-3">
          <View className="rounded-xl border border-border overflow-hidden">
            <Image className="block w-full" src={fig.src} mode="widthFix" ariaLabel={fig.alt} />
          </View>
          <Text className="mt-1 block text-sm text-muted-foreground">{fig.caption}</Text>
        </View>
      ) : null}
      {t.steps.map((s, i) => (
        <Text key={i} className="mt-2 block text-sm leading-6 text-foreground">{`${i + 1}. ${s}`}</Text>
      ))}
      <View className="mt-3 rounded-xl bg-muted px-3 py-2">
        <Text className="block text-xs leading-5 text-foreground">{`做完的样子：${t.done}`}</Text>
      </View>

      <View className="mt-1 py-2" onClick={() => setShowPitfalls((v) => !v)}>
        <Text className="block text-xs" style={{ color: BRAND_TEXT }}>
          {showPitfalls ? '收起常见卡点' : '常见卡点（点开看）'}
        </Text>
      </View>
      {showPitfalls && t.pitfalls.map((p, i) => (
        <Text key={i} className="mt-1 block text-xs leading-5 text-muted-foreground">{`· ${p}`}</Text>
      ))}

      {t.faq && t.faq.length > 0 && (
        <View className="mt-1">
          <View className="py-2" onClick={() => setShowFaq((v) => !v)}>
            <Text className="block text-xs" style={{ color: BRAND_TEXT }}>
              {showFaq ? '收起常见问题' : `常见问题（${t.faq.length} 条，点开看）`}
            </Text>
          </View>
          {showFaq && t.faq.map((f, i) => (
            <View key={i} className="mt-1">
              <Text className="block text-xs font-medium text-foreground">{`问：${f.q}`}</Text>
              <Text className="mt-1 block text-xs leading-5 text-muted-foreground">{`答：${f.a}`}</Text>
            </View>
          ))}
        </View>
      )}

      {t.go && (
        <Button className="mt-3 h-10 rounded-xl" onClick={() => onGo(t)}>
          <Text className="block text-sm">{t.go.label}</Text>
        </Button>
      )}
    </View>
  )
}

export default function GuidePage() {
  const fontClass = useFontScaleClass()
  const router = useRouter()
  const rawTopic = router.params?.topic || ''
  const initialTopic = (HELP_TOPIC_IDS as string[]).includes(rawTopic) ? (rawTopic as HelpTopic) : ''
  const [keyword, setKeyword] = useState('')
  const [focus, setFocus] = useState<HelpTopic | ''>(initialTopic)
  const [showAll, setShowAll] = useState(false)

  const q = keyword.trim()
  const found = searchHelpTasks(keyword)
  const folded = !q && !!focus && !showAll
  const visible = q
    ? found.tasks
    : folded
      ? HELP_TASKS.filter((t) => t.topic === focus)
      : HELP_TASKS
  const othersCount = folded ? HELP_TASKS.length - visible.length : 0

  const goTask = (t: HelpTask) => {
    if (!t.go) return
    const url = `/${t.go.route}`
    // tab 页只能 switchTab 且不带 query；非 tab 页 navigateTo
    if (TAB_ROUTES.includes(t.go.route)) {
      Taro.switchTab({ url })
    } else {
      Taro.navigateTo({ url })
    }
  }

  const pickFallback = (id: HelpTopic) => {
    setKeyword('')
    setFocus(id)
    setShowAll(false)
  }

  /** D-276（§8.4 重来）：清空首用进度与「不再提示」，回首页重新显示 3 步上手条 */
  const restartOnboarding = () => {
    resetOnboarding()
    Taro.showToast({ title: '已重新开启新手引导', icon: 'none' })
    Taro.switchTab({ url: '/pages/index/index' })
  }

  return (
    <View className={`min-h-screen bg-background ${fontClass}`}>
      <ScrollView scrollY className="h-screen">
        <View className="px-4 py-4 pb-10">
          <Text className="block text-xl font-semibold text-foreground">学习手册</Text>
          <Text className="mt-1 block text-sm text-muted-foreground">
            帮助中心 · 按你要做的事查找，可搜索；点「我的 → 学习手册」可随时回来
          </Text>

          <Input
            className="mt-4 h-11 rounded-xl"
            placeholder="搜步骤，例如：符号、打印、删除"
            value={keyword}
            onInput={(e) => setKeyword(e.detail.value)}
          />

          {focus && !q && HELP_TOPIC_LABEL[focus] ? (
            <View className="mt-3 rounded-xl bg-muted px-3 py-2">
              <Text className="block text-sm text-foreground">已定位到：{HELP_TOPIC_LABEL[focus]}</Text>
            </View>
          ) : null}

          {q && found.tasks.length > 0 ? (
            <Text className="mt-3 block text-xs text-muted-foreground">{`找到 ${found.tasks.length} 条相关任务`}</Text>
          ) : null}

          {visible.length ? (
            <>
              {visible.map((t) => (
                <TaskCard key={t.topic} t={t} onGo={goTask} />
              ))}
              {folded && othersCount > 0 && (
                <View className="mt-5 rounded-2xl border border-border p-4">
                  <Text className="block text-sm text-foreground">{`其他任务（${othersCount}）`}</Text>
                  <View className="mt-2 py-2" onClick={() => setShowAll(true)}>
                    <Text className="block text-sm" style={{ color: BRAND_TEXT }}>展开全部</Text>
                  </View>
                </View>
              )}
            </>
          ) : (
            <View className="mt-5 rounded-2xl border border-border p-4">
              <Text className="block text-sm text-foreground">没有匹配的帮助条目，试试这些：</Text>
              {found.fallback.map((id) => (
                <View key={id} className="mt-2" onClick={() => pickFallback(id)}>
                  <Text className="block text-sm" style={{ color: BRAND_TEXT }}>{`· ${HELP_TOPIC_LABEL[id]}`}</Text>
                </View>
              ))}
              <Text className="mt-2 block text-xs text-muted-foreground">也可以换个词再搜，或清空搜索看全部任务。</Text>
            </View>
          )}

          <View className="mt-6 rounded-2xl border border-border p-4">
            <Text className="block text-sm font-semibold text-foreground">没找到答案？</Text>
            <Text className="mt-1 block text-xs leading-5 text-muted-foreground">
              识别不准、用起来别扭，或有想加的功能，到「我的」最下面「意见与建议」告诉我，只有开发者本人能看到。
            </Text>
            <View className="mt-2" onClick={() => Taro.navigateTo({ url: '/pages/profile/index' })}>
              <Text className="block text-sm" style={{ color: BRAND_TEXT }}>去「我的 → 意见与建议」</Text>
            </View>
          </View>

          <View className="mt-8 mb-1">
            <Text className="block text-base font-semibold text-foreground">为什么这样设计</Text>
            <Text className="mt-1 block text-xs text-muted-foreground">设计来由与功能一览（不搜索时完整展示）</Text>
          </View>

          {!q && SECTIONS.map((s) => (
            <View key={s.heading} className="mt-5">
              <Text className="block text-base font-semibold text-foreground">{s.heading}</Text>
              <Text className="mt-1 block text-sm font-semibold text-foreground">{s.lead}</Text>
              {s.paragraphs.map((p, i) => (
                <Text key={i} className="mt-2 block text-sm leading-6 text-foreground">{p}</Text>
              ))}
              {s.related && (
                <Text className="mt-2 block text-xs text-muted-foreground">对应功能：{s.related}</Text>
              )}
            </View>
          ))}

          <View className="mt-6 rounded-2xl border border-border p-4">
            <Text className="block text-xs leading-5 text-muted-foreground">
              这些安排参考了公开的间隔练习与错题重做研究，也做了本项目的取舍；效果因人而异。
              本页只说明工具的用法与设计来由，不代替课堂讲解，不对学习效果或成绩作任何承诺。
            </Text>
          </View>

          {/* D-276：重新显示首页首用 3 步条（清空本机进度与「不再提示」，不写服务端） */}
          <View className="mt-4 mb-2 flex flex-row items-center justify-center">
            <View className="px-4 py-2 rounded-xl border border-border" onClick={restartOnboarding}>
              <Text className="block text-xs text-foreground">重新显示新手上路</Text>
            </View>
          </View>
        </View>
      </ScrollView>
    </View>
  )
}
