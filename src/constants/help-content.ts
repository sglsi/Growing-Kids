/**
 * P-063 P1 / P-114（D-273）/ P-118（D-277）：帮助中心的**任务化内容源**（纯静态、零网络、零写操作）。
 *
 * 组织方式按「用户要做的事」，不按页面；每条都给可直接照做的步骤、做完的样子、
 * 常见卡点与「去这里」入口；搜索由本文件纯函数 `searchHelpTasks` 提供（归一化 + 同义词 + 权重）。
 * 合规边界：不宣称学习效果、不出现课程/培训措辞，禁用词以 M16 为准；
 * 与用户使用说明书同源口径：资料库 / 我的文档 / 复习本 / 收件箱 / 学习手册 / 汇总。
 * D-277（GK-SRS-25 P3）：11 个主题的简报式 FAQ 合计 24 条（≥22），`split` / `import-doc` / `memory` 补齐；
 * 内容由 `scripts/manual-from-help.mjs` 同步进说明书「附录 A」，改主题标题/步骤数后要重跑同步（门禁 M191 会校验）。
 */
export type HelpTaskId =
  | 'start'
  | 'input'
  | 'split'
  | 'import-doc'
  | 'edit'
  | 'organize'
  | 'review'
  | 'export'
  | 'library'
  | 'memory'
  | 'account'

/** 兼容旧导出名（`HelpTopic` 与 `HelpTaskId` 同一集合） */
export type HelpTopic = HelpTaskId

export type HelpGo = {
  label: string
  /** 已注册路由（不带前导 `/`、不带 query） */
  route: string
  /** 该路由是否为 tabBar 页（必须与 app.config.ts 的 tabBar.list 一致） */
  tab?: boolean
}

export type HelpFaq = { q: string; a: string }

export type HelpTask = {
  topic: HelpTaskId
  /** ≤16 字，用用户的话 */
  title: string
  /** ≤40 字，一句话说明 */
  lead: string
  /** 3–5 步，每步 ≤60 字 */
  steps: string[]
  /** ≤30 字：做完是什么样子 */
  done: string
  /** 2–3 条，每条 ≤50 字：「现象 → 怎么办」 */
  pitfalls: string[]
  /** 0–3 条；input / review / export / library 至少 2 条 */
  faq?: HelpFaq[]
  /** 「去这里」；本页动作或无合适目标时不给 */
  go?: HelpGo
  /** 该主题对应的已注册路由 */
  pages: string[]
  /** 搜索别名 */
  keywords: string[]
}

/**
 * tabBar 页（唯一常量，手册「去这里」按它分流；M187 与 app.config.ts 逐项核对）。
 * ⚠️ tab 页只能用 Taro.switchTab 且不能带 query。
 */
export const TAB_ROUTES: string[] = [
  'pages/index/index',
  'pages/subject/index',
  'pages/library/index',
  'pages/memory/index',
]

export const HELP_TOPIC_IDS: HelpTaskId[] = [
  'start',
  'input',
  'split',
  'import-doc',
  'edit',
  'organize',
  'review',
  'export',
  'library',
  'memory',
  'account',
]

export const HELP_TASKS: HelpTask[] = [
  {
    topic: 'start',
    title: '第一次用，先做这三件事',
    lead: '不用先学会所有功能，跟着三步走：拍一道题、看一眼、导出一次。',
    steps: [
      '首页点「拍照 / 相册识别」，把一道题拍清楚，系统框出题目后点「存入」。',
      '在「复习本」或首页「最近题目」点开刚存的题，看题干和答案对不对，不对就改。',
      '回首页点「汇总」，选中这道题，先导出一次 PDF 试试看。',
    ],
    done: '复习本里有一条题，我的文档里有一份 PDF。',
    pitfalls: [
      '识别出来的字不对 → 详情页点题干直接改；或回录入页点「只存图」重拍。',
      '不知道「我的」在哪 → 首页右上角头像，或未登录时的登录入口。',
    ],
    faq: [
      {
        q: '一定要登录才能用吗？',
        a: '不用。不登录也能拍题、复习、导出，数据先留在这台手机 30 天；登录后换手机也能找回。',
      },
      {
        q: '找不到刚才存的题？',
        a: '在「复习本」里看最新一条，或首页「最近题目」往下拉；也可以去「我的文档」看导出的成品。',
      },
    ],
    pages: ['pages/guide/index'],
    keywords: ['新手', '第一次', '怎么用', '入门', '上手', '开始', '教程'],
  },
  {
    topic: 'input',
    title: '把纸上的题拍进来',
    lead: '拍整页或裁一道题，识别成文字和配图存进复习本。',
    steps: [
      '首页点「拍照 / 相册识别」，拍一本书或卷子，也可以从相册选一张照片。',
      '系统会自动框出题目；不要的题取消勾选，只留要存的那几道。',
      '识别不准就点「只存图」，先保留原图，之后在详情页补文字。',
      '核对无误点「存入」，题目进「复习本」，首页「最近题目」也能看到。',
    ],
    done: '复习本里多出刚存的题，点开能看到题干、原图和答案。',
    pitfalls: [
      '识别出来是乱码 → 重拍一张更清晰、光线更好的照片，或先只存图。',
      '点「存入」没反应 → 先确认至少勾了一道题，再点一次，不要连续点。',
      '拍了很多页想一次存 → 到「资料库」导入文件，或到录入页用「题答分传」。',
    ],
    faq: [
      {
        q: '拍不清或者不想识别文字怎么办？',
        a: '在识别结果处选「只存图」，只保留原图，之后在详情页手动输入或再点「识别」。',
      },
      {
        q: '一张照片里有多道题，会一起存吗？',
        a: '识别出的题目会逐题列出，选中哪几道就存哪几道；题太多时建议分几张拍。',
      },
      {
        q: '存错了想删掉？',
        a: '进详情页底部点「删除这条记录」；删除后无法恢复，原图占用的空间会释放。',
      },
    ],
    go: { label: '去首页拍照', route: 'pages/index/index', tab: true },
    pages: ['pages/index/index', 'pages/recognize/index'],
    keywords: ['拍照', '相册', '录入', '拍题', '存题', '收件箱', '识别', '识别不准', '存入'],
  },
  {
    topic: 'split',
    title: '一张图里有题也有答案',
    lead: '用「题答分传」把同一张图里的题目和答案分开存，答案不混进题干。',
    steps: [
      '首页点「拍照 / 相册识别」进入录入页，顶部切到「题答分传」。',
      '选一张同时有题目和答案的图，按提示分别框出题目区域和答案区域。',
      '想补图点「补图」，要重框点「重选」；确认后开始识别。',
      '检查识别结果：题目进题干、答案进答案区；本页也能直接点「导出 Word」。',
    ],
    done: '一条题目的题干和答案各自分开，答案没有混进题干。',
    pitfalls: [
      '答案文字跑进了题干 → 在详情页把答案文字移到「答案与解析」框里再保存。',
      '框选太小识别不全 → 回录入页重新框选，把整段题目和答案都框进去。',
      '只想录题目里的文字 → 用顶部的「快速录入」，不必用题答分传。',
    ],
    faq: [
      {
        q: '为什么要单独用「题答分传」？',
        a: '一张图里题目和答案挨着时，分开框选并分别识别，答案文字只写进答案与解析，不会混进题干。',
      },
    ],
    go: { label: '去题答分传', route: 'pages/recognize/index', tab: false },
    pages: ['pages/recognize/index'],
    keywords: ['题答分传', '一张图', '题目答案分开', '裁剪', '补图', '拆题', '答案混进题干'],
  },
  {
    topic: 'import-doc',
    title: '把文件里的题录进来',
    lead: '先在资料库导入文件，再到录入页「导入文档」逐页挑题。',
    steps: [
      '底部点「资料库」→「导入文件」，选聊天文件或手机里的 PDF、Word、TXT。',
      '回首页点「拍照 / 相册识别」进入录入页，顶部切到「导入文档」。',
      '选一个已导入的文件，翻到有题的页，框出题目和答案后保存。',
    ],
    done: '导入的文档以题目形式进了复习本，原文件仍在资料库。',
    pitfalls: [
      '资料库里找不到刚导入的文件 → 在资料库顶部按文件名搜索或下拉刷新。',
      '扫描的 PDF 框不出文字 → 录入页的导入文档是按页框题再识别，不依赖原文件文字层。',
      '整份文件都想录 → 一次只能框一页的题，逐页处理即可，已存的不会丢。',
    ],
    faq: [
      {
        q: '文件已导入，为什么在资料库里打不开？',
        a: '先确认文件已上传完成且是 PDF、Word(.docx) 或 TXT；仍打不开就换一份文件重新导入。',
      },
    ],
    go: { label: '去资料库导入', route: 'pages/library/index', tab: true },
    pages: ['pages/recognize/index', 'pages/library/index'],
    keywords: ['导入文档', 'PDF', 'Word', 'TXT', '文件', '试卷', '电子版', '扫描件'],
  },
  {
    topic: 'edit',
    title: '改题干、补符号、换配图',
    lead: '题干、答案和配图都在详情页同一页改，改完记得保存。',
    steps: [
      '从复习本或首页「最近题目」点开题目，进入详情页；上面是题干区，下面是解答区。',
      '点题干文字框直接改；要数学符号时用符号栏，插到光标所在位置。',
      '点配图进编辑器：裁剪、旋转、调亮、去手写，确认后替换这张图。',
      '答案图点「识别文字（解答图）」，识别出的字只写进答案框；写完点「保存修改」。',
    ],
    done: '退出再进来，改过的文字和图片都还在。',
    pitfalls: [
      '改了没生效 → 要点「保存修改」才会写入，直接返回不会自动保存。',
      '符号插不进去 → 先把光标点到要插的地方，再点符号。',
      '图片改坏了 → 编辑器里点重置或取消，确认前不会覆盖原图。',
    ],
    faq: [
      {
        q: '答案图上的文字怎么进答案框？',
        a: '点答案图上的「识别文字（解答图）」，识别出的文字会写进答案与解析，可在答案框里再改。',
      },
      {
        q: '手动改过题干，又想用回识别的原文？',
        a: '题干旁点「恢复识别原文」可换回首次识别的文字，已插入的内嵌图会一并移除，确认后记得保存。',
      },
    ],
    go: { label: '去最近题目', route: 'pages/index/index', tab: true },
    pages: ['pages/detail/index'],
    keywords: ['编辑', '改题', '修改', '符号', '公式', '根号', '分数', '配图', '去手写', '旋转', '裁剪', '删除'],
  },
  {
    topic: 'organize',
    title: '给题目分学科、找回来',
    lead: '用学科、关键词、标签和时间把题目分清，下次能直接找到。',
    steps: [
      '首页顶部按学科筛选；搜索框输入题干里的关键词就能找到题。',
      '复习本里可按学科、关键词、标签、时间段筛选，切换学科会记住上次的选择。',
      '要一次处理多条：点「批量」勾选，再按底部提示批量删除；「我的文档」里还能批量移动或改名。',
      '列表拉到底会自动加载更多；也可以点最下面一行手动加载。',
    ],
    done: '用筛选或关键词，很快能定位到想找的那道题。',
    pitfalls: [
      '筛完一条都看不到 → 先点「清除筛选」，多半是时间或标签还卡着。',
      '删文件夹以为把资料删了 → 删文件夹只把里面资料移到上一级，资料还在。',
      '列表显示不全 → 拉到最底点「上拉加载更多」；仍没有就检查筛选条件。',
    ],
    faq: [
      {
        q: '批量勾选后怎么删除？',
        a: '点「批量」勾选题目，点底部「删除」，确认弹窗会写明数量和条目，删除后无法恢复。',
      },
      {
        q: '按时间筛选找不到之前的题？',
        a: '把时间段改回「全部时间」，或清空关键词和标签，题目都还在，只是没落在当前条件下。',
      },
      {
        q: '「我的文档」里的文件怎么找、怎么归类？',
        a: '顶部搜索框按文件名找；点文件夹面包屑进子目录，「＋新建文件夹」建子文件夹；卡片「⋯」→「移动到文件夹…」，勾选多份后可批量移动或批量命名。',
      },
    ],
    go: { label: '去复习本筛选', route: 'pages/subject/index', tab: true },
    pages: ['pages/subject/index', 'pages/index/index'],
    keywords: ['整理', '筛选', '搜索', '找题', '标签', '学科', '批量', '删除', '文件夹', '归档', '找不到', '我的文档', '子文件夹', '面包屑', '批量命名', '批量移动'],
  },
  {
    topic: 'review',
    title: '按安排重做，记下为什么错',
    lead: '复习本按固定间隔安排重做：做对往后推一档，做错回到第二天重来。',
    steps: [
      '把想巩固的题加入复习本：列表或详情页点「加入复习本」。',
      '进「复习本」，顶部会写「今天该复习 N 题」，点「开始复习」一次一题往下做。',
      '一题一屏：先自己重做，再看答案，选「做对了」或「做错了」。',
      '做错时顺手记下错因；同一道题做对一次往后推一档，做错回到第二天。',
      '在复习本顶部选毕业档数：精简 2 次或标准 5 次，走完所选档数即告一段落。',
    ],
    done: '今天到期的题都重做完，复习本里的下次日期已更新。',
    pitfalls: [
      '看不到「开始复习」→ 今天没有到期题，可点「只看今日到期」切回看全部。',
      '做错的题第二天又出现 → 正常，做错会回到较近的间隔重来。',
      '不想复习这道题 → 详情页点「移出复习本」；暂时不做可点「暂停这题」。',
    ],
    faq: [
      {
        q: '复习间隔是谁定的？',
        a: '按所选毕业档数的固定间隔安排，不用手设日期：做对往后推一档，做错回到第二天重来。',
      },
      {
        q: '暂停和移出复习本有什么区别？',
        a: '暂停会保留排程，之后在「已暂停」里点「恢复这题」接着来；移出复习本会取消排程。',
      },
      {
        q: '错因记错了能改吗？',
        a: '重做时点「做错了」可重新选错因；错因只用于你自己回看，不会公开。',
      },
    ],
    go: { label: '去复习本', route: 'pages/subject/index', tab: true },
    pages: ['pages/subject/index', 'pages/detail/index'],
    keywords: ['复习', '排程', '间隔', '重做', '到期', '复习队列', '已掌握', '错因', '暂停', '恢复', '毕业档数'],
  },
  {
    topic: 'export',
    title: '勾几道题，出卷打印',
    lead: '在复习本勾选题目去汇总，选用途和格式，导出后存进「我的文档」。',
    steps: [
      '复习本勾选要出的题，点「选中后去汇总」；也可以在「汇总」页按条件收题。',
      '选用途：「练习卷」只出题，适合打印重做；「答疑解惑」连答案和解析一起出。',
      '选格式 PDF 或 Word，点底部的「导出…」按钮，等生成完成。',
      '成品自动存到复习本「我的文档」，名字是「科目 · N题 · 日期」，可打开、转发，或按文件名搜索。',
    ],
    done: '「我的文档」里多一份文件，点开能正常翻页或查看。',
    pitfalls: [
      '提示「勾选的内容没有可打印项」→ 等题目加载完再点导出。',
      '点导出没反应 → 按钮显示「题目加载中…」时先等加载完。',
      '找不到导出文件 → 去「我的文档」按名字搜索，或按时间找最新一份。',
    ],
    faq: [
      {
        q: 'PDF 和 Word 选哪个？',
        a: 'PDF 省纸、适合直接打印；Word 可在电脑上继续加批注或修改，按需要选。',
      },
      {
        q: '导出里没有答案？',
        a: '用途可能选成了「练习卷」，它只出题；重新选「答疑解惑」再导出。',
      },
      {
        q: '单题也能导出吗？',
        a: '可以，在详情页直接点导出，成品同样归档到复习本「我的文档」。',
      },
    ],
    go: { label: '去复习本勾选', route: 'pages/subject/index', tab: true },
    pages: ['pages/subject/index', 'pages/summary/index', 'pages/detail/index'],
    keywords: ['导出', '打印', '练习卷', '答疑解惑', 'PDF', 'Word', '汇总', '出卷', '组卷', '我的文档', '没反应'],
  },
  {
    topic: 'library',
    title: '资料库：合成、批量处理、改页',
    lead: '导入文件、多张图合成 PDF、批量调图，都在「资料库」。',
    steps: [
      '底部点「资料库」→「导入文件」，选聊天文件或手机里的文件存进来。',
      '多张图想合成 PDF：点「选择图片」按顺序选好，再点「开始合成」。',
      '合成后先在弹层预览前 5 页，可切增亮、增强、灰度、黑白，再点「完成并替换原图」。',
      '已有 PDF 想改：点卡片上的「⋯」→「编辑内容」，可批量编辑、加图到末尾、删页。',
      '想按内容找资料：给资料点「建立索引」，之后在资料库顶部按内容搜索。',
    ],
    done: '资料库里有合成好的 PDF，点开能正常翻页和查看。',
    pitfalls: [
      '找不到合成的文件 → 看资料库最新一条，名字默认按日期起。',
      '预览和原图不同 → 只预览前 5 页，替换后不可退回，先另存。',
      '搜不到资料内容 → 先点「建立索引」，建好后再按内容搜索。',
    ],
    faq: [
      {
        q: '多图合成的顺序怎么定？',
        a: '按点选图片的顺序排页，选的时候留意先后；合成后也可以在编辑页删页或补图。',
      },
      {
        q: '「选择图片合成」和「批量处理」有什么区别？',
        a: '「选择图片」是把多张图合成一份 PDF；「批量处理」是给已有图片统一调效果，可先预览再替换。',
      },
      {
        q: '改 PDF 会覆盖原文件吗？',
        a: '保存后会写回这份资料；想留底可先另存一份，或在保存前确认清楚再操作。',
      },
    ],
    go: { label: '去资料库', route: 'pages/library/index', tab: true },
    pages: ['pages/library/index', 'pages/doc-editor/index'],
    keywords: ['资料库', '合成', '多图', '批量处理', '编辑', '删页', '索引', '搜索', '文件夹', '上传', '导入文件'],
  },
  {
    topic: 'memory',
    title: '记一件今天发生的事',
    lead: '把当天的事、心得和心情记下来，以后按时间翻看。',
    steps: [
      '底部点「记忆」，点顶部「记录此刻」开始写。',
      '写下发生的事，可加上照片、录音，或选一个当时的心情。',
      '写完点保存；想找回某条：顶部搜索关键词，或按时间筛选。',
      '点开一条能看到全文，进详情后也可以再编辑。',
    ],
    done: '记忆列表里多出刚写的那条，点开能看到全文。',
    pitfalls: [
      '写完返回没看见 → 从编辑页返回会自动刷新；仍没有就清空搜索再找。',
      '一直找不到之前的记录 → 先把时间和关键词筛选清掉，看全部记忆。',
      '误删了记录 → 删除后无法恢复，确认弹窗会写明要删的内容。',
    ],
    faq: [
      {
        q: '记忆会参与复习安排吗？',
        a: '不会。记忆只用来记下当天的事，按时间、关键词翻看，不影响复习排程，也不做任何统计排名。',
      },
    ],
    go: { label: '去记忆', route: 'pages/memory/index', tab: true },
    pages: ['pages/memory/index'],
    keywords: ['记忆', '日记', '记录', '心情', '随笔', '笔记', '记一件事'],
  },
  {
    topic: 'account',
    title: '登录、容量、隐私与注销',
    lead: '登录状态、存储空间和隐私设置都在「我的」里。',
    steps: [
      '首页右上角头像，或未登录时的登录入口，进入「我的」。',
      '不登录也能用，数据先留在本机 30 天；在「我的」点「微信一键登录」后换手机也能找回。',
      '在「我的」看存储空间用了多少；空间满时删掉不用的图片或旧导出文件。',
      '注销账号会删除账号和本人全部数据，不可恢复，操作前会列出要删的内容。',
    ],
    done: '能自己找到登录入口、容量数字和隐私设置。',
    pitfalls: [
      '换手机后数据没了 → 之前是未登录状态，数据只在那台手机；登录后数据才会跟着账号走。',
      '空间不够用 → 删掉不需要的图片或旧导出文件，空间会释放，删除不可恢复。',
      '找不到反馈入口 → 「我的」页最下面「意见与建议」，点「发送意见与建议」。',
    ],
    faq: [
      {
        q: '这个小程序收费吗？',
        a: '目前不收费，也没有会员或付费功能。',
      },
      {
        q: '注销账号后还能恢复吗？',
        a: '不能。注销会删除账号和本人全部数据，操作前会列出要删的内容和数量，请想清楚再点。',
      },
    ],
    go: { label: '去我的', route: 'pages/profile/index', tab: false },
    pages: ['pages/profile/index'],
    keywords: ['账号', '登录', '容量', '空间', '隐私', '注销', '换手机', '退出', '收费', '会员', '免费', '意见与建议'],
  },
]

export const HELP_TOPIC_LABEL: Record<HelpTaskId, string> = {
  start: '第一次用',
  input: '录入题目',
  split: '题答分传',
  'import-doc': '导入文档',
  edit: '编辑与校对',
  organize: '整理与查找',
  review: '复习与排程',
  export: '汇总与导出',
  library: '资料库',
  memory: '记忆',
  account: '账号与数据',
}

/** 情境问号只展示与该情境最相关的一类，避免把整本手册摊在用户面前 */
export const HELP_TOPIC_HINT: Record<HelpTaskId, string> = {
  start: '不知道从哪开始：拍一道题、看一眼、导出一次',
  input: '拍照后勾选要存的题；识别不准可以只存图',
  split: '一张图里既有题又有答案时，用题答分传分开录',
  'import-doc': 'PDF / Word 先在资料库导入，再到录入页按页框题',
  edit: '题干、答案、配图在同一页；改完记得点「保存修改」',
  organize: '按学科、关键词、标签、时间筛选；勾选后可批量操作',
  review: '今天该复习的题在复习本顶部，点「开始复习」一次一题',
  export: '选用途和格式后导出，成品在复习本「我的文档」',
  library: '导入文件、多图合成 PDF、批量处理和改页都在资料库',
  memory: '记录此刻：写下今天的事，可加照片和心情',
  account: '登录、容量、隐私设置与注销都在「我的」',
}

/** 同义词组：命中任一词即把整组加入搜索词（归一化后的写法） */
export const HELP_SYNONYMS: Record<string, string[]> = {
  导出: ['打印', '出卷', '组卷', '汇总', '生成'],
  删除: ['删掉', '清理', '移除', '移出'],
  符号: ['公式', '根号', '分数', '数学符号'],
  索引: ['搜内容', '按内容搜索', '检索'],
  没反应: ['无响应', '点了没动静', '卡住', '加载失败'],
  收费: ['会员', '费用', '付费', '免费'],
  复习: ['重做', '排程', '间隔', '到期'],
  容量: ['空间', '存储'],
  登录: ['账号', '换手机', '微信一键登录'],
  记忆: ['日记', '随笔', '记录此刻'],
  找不到: ['找不到文件', '搜不到', '没看到', '不见了'],
  文件: ['文档', '资料', '导入文件'],
  勾选: ['选中', '多选', '选择题目'],
  错题: ['错因', '做错', '错在哪里'],
  答案: ['解答', '解析', '答疑解惑'],
}

const FALLBACK_TOPICS: HelpTaskId[] = ['export', 'input', 'library']

/** 归一化：小写、全角转半角、去空白 */
export function normalizeHelpQuery(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, '')
    .trim()
}

/** 拆分 + 同义词扩展（去重） */
function expandTerms(q: string): string[] {
  const base = q.split(/[，,。.？?！!、;；:：\/|]+/).filter(Boolean)
  if (!base.includes(q)) base.unshift(q)
  const out: string[] = []
  const push = (t: string) => {
    const n = normalizeHelpQuery(t)
    if (n && !out.includes(n)) out.push(n)
  }
  for (const b of base) {
    push(b)
    for (const [key, alts] of Object.entries(HELP_SYNONYMS)) {
      const group = [key, ...alts]
      if (group.some((g) => b.includes(g) || g.includes(b))) {
        group.forEach(push)
      }
    }
  }
  return out
}

function scoreTask(t: HelpTask, terms: string[]): number {
  const fields: Array<[string, number]> = [
    [t.title, 3],
    [t.lead, 2],
    [t.steps.join(''), 1.5],
    [t.pitfalls.join(''), 1.2],
    [(t.faq || []).map((f) => `${f.q}${f.a}`).join(''), 1],
    [t.keywords.join(' '), 1],
  ]
  let score = 0
  for (const term of terms) {
    for (const [text, weight] of fields) {
      if (text && text.includes(term)) score += weight
    }
  }
  return score
}

/**
 * 纯函数搜索：空查询返回全部（原顺序）；无结果返回空 tasks + 3 个推荐 fallback 主题。
 * 不 import Taro、不碰网络，供手册页与门禁共用。
 */
export function searchHelpTasks(query: string): { tasks: HelpTask[]; fallback: HelpTaskId[] } {
  const q = normalizeHelpQuery(query)
  if (!q) return { tasks: HELP_TASKS.slice(), fallback: [] }
  const terms = expandTerms(q)
  const scored = HELP_TASKS.map((t, idx) => ({ t, idx, score: scoreTask(t, terms) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
  if (!scored.length) return { tasks: [], fallback: FALLBACK_TOPICS.slice() }
  return { tasks: scored.map((x) => x.t), fallback: [] }
}
