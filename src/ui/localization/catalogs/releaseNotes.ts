import { defineMessages } from "../defineMessages";

/** Release note bullets, referenced by version in config/releaseNotes. */
export const releaseNotes = defineMessages("releaseNotes", {
  "releaseNotes.0.4.35.mobilePageTurnFluidity": "深度优化移动端与触控翻页流畅度与跟手体验：改用原生合成器缓动曲线并同步时间轴消除松手停滞，全程锁定 120Hz 原生刷新率；翻页收尾实现零顿挫缓落到位，并将窗口重居中延后至静止空闲期执行；触控单页采用 K=3 轻量合成窗口，平板双页保持 K=5 窗口以兼顾连续翻页零白边与低显存占用。",
  "releaseNotes.0.4.35.verticalSpreadPagination": "完善竖排书籍分页与双页排版支持（日版／台版竖排 EPUB）：横屏与平板双页新增标准竖排双页（見開き）分页，宽屏单页自动居中排布；增强紧凑行高与自定义边距下的页缝切分稳定性，并打通竖排跨章 120Hz 无缝翻页衔接。",
  "releaseNotes.0.4.35.resumeCardMorph": "重做书架顶部「继续阅读」卡片展开与收起动效：以纯 GPU 三段式共享元素变形驱动封面缩放、标题位移与背景过渡（全程 120Hz 无闪烁），并统一手机端紧凑模式与平板端胶囊按钮排版对齐。",
  "releaseNotes.0.4.35.windowsInstallerIdentity": "将 Windows 安装程序产品身份正式切换为 SeLis：安装／卸载向导、默认安装目录（%LOCALAPPDATA%\\SeLis）、程序属性与快捷方式全面统一显示 SeLis，内置自动平滑迁移钩子在升级后无缝清理旧版 EPUB Reader 安装残留并 100% 保留原有书架、阅读进度与凭据；同步将 Android 更新下载通知标题统一为 SeLis。",

  "releaseNotes.0.4.34.joinedSpreadAnimation": "重构双页跨章拼接屏与转场动画状态机：彻底修复首次切入跨章拼接页时仅单半页播放动画、快速连翻跨章出现短暂半屏留白，以及彩页并排组后跨章衔接卡死的问题；支持两半页同帧整体平移并完整保留伴随页交互。",
  "releaseNotes.0.4.34.dynamicIslandAndColorCaption": "修复桌面端灵动岛进度条与彩页链接排版问题（#67）：鼠标离开底栏或滑出窗口后立即收起、窄窗与宽屏下均不再与返回历史胶囊重叠、自动避让底部章节链接与脚注且保持底边稳定触发；同时修复彩页附带跳转说明文字被压至页面最底端的问题（现紧贴图片下方居中排布）。",
  "releaseNotes.0.4.34.aiAssistantBubbleAndContext": "修复 AI 阅读助手消息气泡与正文上下文抽取问题（#66、#68）：修复长回答气泡高度计算异常导致的文字向下溢出；重构传给 AI 的章节文本抽取逻辑，按完整行与句界切分防止行内截断与片段重复，保留 Ruby 注音为「正文（注音）」并补全 EPUB 脚注内容。",
  "releaseNotes.0.4.34.manualReadingStatusPersist": "修复手动修改书籍阅读状态（正在读／未读／已读完／搁置）后清理后台或重启应用时改动丢失的问题（#69）：在书架状态投影与本机条目缓存更新中完整保留手动阅读状态。",

  "releaseNotes.0.4.33.dynamicIslandScrubber": "阅读底栏升级为「灵动岛进度条」并支持进度跳转自动记原位：桌面端鼠标向下靠近底栏时预测展开为悬浮毛玻璃滑条并随移开或翻页自动收起；移动端整合为单枚流式变形玻璃胶囊（收纳进度、前后跳转记录与展开滑条，告别多层叠放）；拖动或点击进度条跳转前自动记录原位置（10 秒冷却防刷屏，覆盖单页、跨章与滚动模式），随时一键返回或前进。",
  "releaseNotes.0.4.33.customThemeBackgrounds": "自定义主题新增「背景纹理与背景图」：内置 5 款随主题配色的自适应矢量纹理（细宣纸、素麻纹、水墨晕、点阵格、和纸纤），并支持导入本地自定义壁纸（自动压缩至适配尺寸并存于本机 IndexedDB，替换或删主题时自动回收孤立图片）；可独立调节填充方式、透明度、主题色柔光遮罩、模糊度与生效范围（书架／阅读页／两者），同时保证深色背景文字高对比度、零重排排版与立体书架兼容。",
  "releaseNotes.0.4.33.unifiedActionPills": "统一设置与编辑器中的操作按钮与删除二次确认交互：引入通用图标胶囊按钮与两步确认删除组件（自定义主题、CSS 模板、笔记编辑与书架弹窗全面对齐），并将阅读跳转返回浮条统一为单枚毛玻璃胶囊样式。",

  "releaseNotes.0.4.32.screenInsetCompensation": "阅读设置新增「上下间距调整」（顶部／底部 0–80 px 独立微调并支持一键重置），在系统安全区适配之外叠加额外留白，书架与阅读界面同时生效，用于避让状态栏、刘海与导航键遮挡。",
  "releaseNotes.0.4.32.settingsTipsAndIllustratedGuide": "优化设置与使用说明界面：将过长的说明文案统一收纳进防裁切「?」注释浮层，精炼 WebDAV 自动云同步说明；「使用说明」正文升级为高对比度主内容样式，并为全部操作与核心功能新增自适应主题示意配图。",
  "releaseNotes.0.4.32.readerNavigationAndBookmarks": "重构阅读器章节跳转与锚点定位状态机，修复双页模式下连续翻阅多张插图后点击书签可能误跳到书签后插图前、以及回翻上一章后再跳转残留章末标记的问题。",
  "releaseNotes.0.4.32.narrowShelfTitleHide": "修复窄屏及安卓平板竖屏下剩余宽度不足一个全角汉字时书架名称被截断半字的问题：空间不足时自动仅显示图标标识。",
  "releaseNotes.0.4.32.windowsFullscreenRestore": "修复 Windows 全屏模式下顶栏窗口按钮仍显示最大化且无法退出全屏的问题：全屏时切换为「向下还原」并支持点击退出全屏。",

  "releaseNotes.0.4.31.webdavOriginalBookSync": "WebDAV 在阅读记录与书架结构自动云同步的基础上，新增按需「原书备份与下载」（隐私书架保持隔离）：支持在设置或书架多选上传原书、在新设备一键下载，自动去重且同名不同书互不覆盖，下载后直接接回原目录与阅读进度。",
  "releaseNotes.0.4.31.webdavMissingRestoreAndResilience": "新增缺书「从网盘恢复原书」与传输保护：本地原文件丢失时可直接从网盘恢复或重新定位；传输支持自动重试、断点续传、实时速率、中断续传与收起悬浮阅读。",
  "releaseNotes.0.4.31.cloudTransferGuardsAndMobilePolish": "优化桌面端与 Android 传输体验：桌面最小化不断传，Android 返回手势自动收起为悬浮进度；修复误取消、状态归类异常与窄屏弹窗折行问题。",

  "releaseNotes.0.4.30.customShelvesAndReadingTimeSync": "本地数据库升级至 v13、便携同步协议升级至 v10：自定义／智能书架正式纳入 .epubsave 备份、局域网互传与 WebDAV 云同步（支持多端并发同步与永久删除标记，老版本本地自定义书架启动后自动一次无损迁移）；阅读时长升级为按设备分桶的无冲突累加同步，跨端汇总不重复翻倍并保持隐私书架严格隔离；同时新增历史升级快照自动滚动清理（保留最近 2 份并自动清理多端历史堆积，移入隐私书架时一并清除源库旧快照）。",
  "releaseNotes.0.4.30.bookInfoReadingTime": "「书籍信息」弹窗新增本书累计阅读时长展示：打开任意书籍信息即可直观查看该书的实际累计阅读时间，云同步或存档导入后自动刷新跨设备汇总时长（隐私书架不记录、不展示）。",
  "releaseNotes.0.4.30.aiContextExplainAndNavigation": "全面修复 AI 阅读助手多项体验问题：划词「AI 解惑」改为先由用户选择解惑方式或输入问题再发请求、靠下位置自动上翻并紧贴视口防裁切、输出中切换任务或取消时立即安全中止不卡死，且按选中句居中截取当前章上下文；书内问答新增章节名／章号精确识别、多词共现定位与标准跳转目标、默认附带当前章语境、长章自动补采样且结局提问避开后记／番外；快速回顾同步优化长当前章采样并统一使用线性章号。",
  "releaseNotes.0.4.30.shelfCoverAndMobilePolish": "修复书架网格视图中书籍封面状态徽标与「加入收藏」星标按钮重叠的问题（收藏星标移至封面右下角并与右上角更多按钮对齐）；同步修复年度阅读来信深色纸张预览下按钮文字对比度不足，以及 Android 书架搜索栏「书名／正文」切换选项错误居中与右侧留白的问题。",

  "releaseNotes.0.4.29.footerRemainingDisplay": "阅读底栏新增「默认 / 剩余页数 / 剩余字数」进度显示切换：轻点底栏进度文字即可循环切换，也可在阅读设置中分段选择；剩余页数采用动态排版密度无偏校准与逐章估算（同章翻页 O(1) 零额外开销，已访问章节使用实测页数，PDF／漫画直接显示精确物理剩余页数），剩余字数实时联动当前阅读位置。",
  "releaseNotes.0.4.29.remoteImageReliability": "修复开启书籍联网时单章 5 张以上外链图片偶发随机漏载且需退出重进才恢复的问题：后端复用带公网 SSRF 校验的 HTTPS 连接池、放宽单图与排队超时（20s / 60s）并识别 429/5xx 限流；前端取消失败结果永久缓存，新增受控退避重试、当前章优先的会话级 4 路队列、切章取消与显式图片 MIME 识别。",
  "releaseNotes.0.4.29.aiSearchJumpAndMutualExclusion": "将 AI 阅读助手抽屉正式纳入阅读器统一前景状态机，与外观 Aa、搜索、目录、阅读设置、双页书签、移动端「更多」及划词解释全面互斥不再重叠；同时将 AI 本地检索与引用跳转统一复用阅读器正文搜索的精确跳转与高亮引擎，兼容历史对话引用重定位并收紧未引用章节归因，确保跳转与 AI 实际读取位置一致。",
  "releaseNotes.0.4.29.androidSafeAreaAndShelfPolish": "统一 Android 系统导航栏／手势条与软键盘安全区避让，修复阅读界面 AI 助手抽屉与划词解释面板、书架网格视图与列表视图底部被导航栏遮挡的问题；同步修复安卓书架列表视图作者名被系列名挤挡（移动端列表行现优先完整显示作者名），以及「筛选与排列」菜单中「排列方式」选项在窄屏错误换行的问题。",

  "releaseNotes.0.4.28.remoteChapterImageLimit": "解除单章外链图片最多仅加载 4 张的限制（放宽至单章 128 张防滥用上限）：前端改为 4 路有限并发排队加载、后端改为可排队等待且切章/撤权即取消，同时会话缓存升级为 LRU 淘汰而非满额拒载，兼顾多图章节完整显示与移动端内存稳定。",
  "releaseNotes.0.4.28.shelfSettingsAndMenuWrap": "修复书架设置左侧导航栏「AI 助手」项因宽度不足与长标题复用导致的异常换行（左侧改为简短标签并随界面缩放适配宽度，右侧标题保持完整），同时修复书籍「更多选项」桌面弹出菜单在短书名时受最小宽度、亚像素宽度取整与纵向滚动条挤压导致菜单项折行的问题。",

  "releaseNotes.0.4.27.aiTablesThinkingLan": "AI 阅读助手全面适配 Markdown 表格与思考模型：回答中的表格现以横向可滚真实表格呈现；移除单章摘要与测试连接过小 token 上限，流式分离思考过程（兼容 reasoning_content 与 <think> 标签）并默认折叠展示；同时放行内网私有地址（10.x / 172.16–31.x / 192.168.x / .local / .lan）HTTP 免密钥直连并自动绕过系统代理。",
  "releaseNotes.0.4.27.aiRecapHistory": "AI 前情提要支持按书保存最近 20 条回顾记录，可在面板内直接回看切换或一键清空；记录纳入跨书容量上限、隐私书架隔离及删书／清缓存同步清理体系。",
  "releaseNotes.0.4.27.aiContextAndCitations": "修复 EPUB 目录路径二次解析导致 AI 章节名退回文件名、隐藏 nav 页（linear=\"no\"）混入检索与回顾，以及抽取正文多余空行浪费 token 与纯图章节虚高估字的问题；同步修复「允许剧透」查全书时跳转胶囊误指末尾章的缺陷，改为全书均匀采样并仅展示实际引用到的真实章节标题。",
  "releaseNotes.0.4.27.spatialShelfFirstBookLift": "修复立体书架在滑过任意书籍或书间空隙时第一本书反复播放选中抬起与扇页动画的问题，将 3D 聚焦反馈与底部浮条的悬停／键盘导航语义完全对齐。",

  "releaseNotes.0.4.26.byokAiAssistant": "新增可选「AI 阅读助手（自带 API）」：默认关闭且未配置时不占用任何阅读界面；在书架设置接入你自己的 OpenAI（Chat / Responses）、Anthropic 或 Gemini 接口（支持自动获取模型与推理强度设置，密钥仅存于系统凭证库，不写入书籍、云同步或日志），即可在阅读时使用划词解惑、无剧透前情提要（近 5 章快速回顾／从头按章缓存回顾）与书内问答（支持防剧透／允许剧透切换、引用跳回原文与按书本地 20 轮对话记忆，删书、清缓存或离开隐私书架即同步清理）。",
  "releaseNotes.0.4.26.customSmartShelves": "书架左上角标题切换器新增「自定义／智能书架」：支持创建手动书架或按格式、阅读状态、收藏、标签、作者、系列、文件夹、关键词等条件自动匹配的智能书架（名称限 16 字防溢出），可与现有排序、筛选、文件夹和立体书架无缝共用，严格与隐私书架隔离并随设置备份迁移。",
  "releaseNotes.0.4.26.manualReadingStatus": "支持手动设置书籍阅读状态（自动／正在读／未读重头开始／已读完／搁置）与单本／批量重置阅读进度，明确保留已有书签、高亮与笔记；重做桌面居中弹窗与触控底栏面板样式，卡片新增「搁置」角标与柔暗区分、「已读完」勾选标识，读至 100% 时自动转为已读完。",
  "releaseNotes.0.4.26.inlineIllustrations": "分页模式新增正文插图排布开关（自动／随文混排／独立占页，位于 Aa 外观与设置中）：默认「自动」按阅读区横竖比智能适配——手机竖屏与窄竖窗中的正文插图随文排布减少留白，桌面宽屏与平板维持整页插图体验，同时保留封面、彩页与纯图章节独立占页。",
  "releaseNotes.0.4.26.coverContrastAndBatchDock": "修复莫兰迪自动生成封面的标题文字颜色对比度偏低问题、批量多选底部悬浮操作栏在选中偶数本时未正确收窄的问题，并彻底移除已废弃的本地 AI 试验运行时依赖，保持核心阅读与全文索引更轻快。",

  "releaseNotes.0.4.25.shelfDragOutFolders": "书架网格文件夹视图新增「拖出文件夹」操作：鼠标或触控长按拖动单本／多选书籍时，顶部会浮现「书架根目录」与上级文件夹落点条，路径栏的返回按钮、书架根入口与各级祖先面包屑也支持直接拖放，可将书籍移回根目录或任意上级文件夹；同时保留防误触松手校验与 Windows 外部拖入导入行为。",
  "releaseNotes.0.4.25.spatialSceneryPolish": "优化立体书架「现代 · 书口藏山」山水景致：将山脊尖锐锥形树替换为更克制的宋元米点远树并避开悬崖亭台与瀑布口，令亭畔红梅更贴合山台；修正 3D 扁舟乌篷法线并加密船身与亭台笔触，使冬季积雪层次更丰富自然，同时稳住悬崖瀑布水柱流态。",
  "releaseNotes.0.4.25.crossPageHandleRadius": "统一 Android 跨页选区浮层水滴手柄的圆角设计变量，确保不同界面缩放档位下的外观一致性。",

  "releaseNotes.0.4.24.androidCrossPageSelection": "Android 支持同章跨页扩选与复制：选区态可直接按音量键跨页扩选或退回，选到页尾时菜单还会出现「选到下一页」上下文快捷条，并配合宿主层可拖拽水滴浮层微调范围，直接跨页复制、高亮或写笔记（单次上限 4096 字）。",
  "releaseNotes.0.4.24.spatialSeasonsScenery": "立体书架新增「时令」四季切换（自动／春／夏／秋／冬，呈现花雨、夏瀑、秋枫与冬雪等氛围），重塑 3D 宋元水墨风格歇山悬崖亭、扁舟与水面墨影游鱼，并微调书口点云层次与远景旋转阻尼。",
  "releaseNotes.0.4.24.spatialMountainMist": "「现代 · 书口藏山」新增山体地形贴合流云仿真：流云顺山脊起伏丝绸般缓行，兼顾默认至高粒子数档位的连贯观感，并在开启「减少动效」时保持静帧零漂移。",
  "releaseNotes.0.4.24.accentActiveButtons": "统一阅读界面激活态按钮字色与图标色：固定目录图钉、外观排版 Aa、搜索、全屏、阅读设置与诊断日志激活后均跟随当前主题强调色（保留书签语义红）。",
  "releaseNotes.0.4.24.mobileReturnSnapshot": "修复 Android 平板与手机从沉浸阅读页返回书架时，因系统状态栏尚未恢复导致返回快照顶栏错位与立体书架落地瞬间缩放跳变的问题。",

  "releaseNotes.0.4.23.settingsBackup": "新增独立「导出／导入设置与字体」功能：可将排版设置、自定义主题、应用偏好及可选的自定义字体文件打包为 ZIP 备份并导入后即刻热生效，不含敏感凭据与本机路径，且零侵入便携存档与云同步格式。",
  "releaseNotes.0.4.23.relocateMissingBooks": "导入 .epubsave 便携存档预览遇到本机缺失书籍时，支持通过「选择文件夹扫描」或「选择文件（单选／多选）」按 SHA-256 指纹自动找回并直接绑定进本次导入流程。",
  "releaseNotes.0.4.23.searchAndBookPaths": "全文搜索预览改为围绕命中关键词居中截取并修复移动端 3 行裁切；「书籍信息」弹窗新增存储方式与路径／来源展示（按桌面端与 Android 区分）并支持一键复制，同时统一书架标签胶囊圆角。",
  "releaseNotes.0.4.23.spreadLayerStability": "修复双页模式下跨章搜索跳转报错、向后翻页偶发白闪重载，以及回翻后再连续前翻时画面短暂回弹到起始页的问题。",

  "releaseNotes.0.4.22.richMetadata": "全面支持 EPUB 2/3 与 FB2 富元数据解析：完整读取多位作者及职位角色（作者、插画、译者、编辑等，在卡片与筛选面板以灰色胶囊标注）、带角色的协作者、系列与卷序、主题、出版社与简介；新增「书籍信息」弹窗与单本／全库「刷新书籍元数据」，升级后也会在后台静默补扫老书元数据。",
  "releaseNotes.0.4.22.seriesSortAndGroup": "书架排序新增「按系列」（按卷序数值排序，同系列缺省或异常卷序自动以标题卷号兜底，同步支持立体书架）；书架排法菜单统一整合按文件夹、全部书籍、按系列、按作者与按标签，按系列时多卷自动聚合、单卷直接平铺不套娃，文件夹内亦支持「按系列聚合」。",
  "releaseNotes.0.4.22.customTagsAndAutoImport": "新增本机自定义多标签管理（单书菜单与批量多选增删、筛选与分组），以及导入菜单可选开关「按系列自动归入文件夹」（默认关闭，凑齐多卷或存在同名根文件夹时自动归档，不挪动已归类老书）；元数据与自定义标签独立存本机表，与旧版云同步零冲突。",
  "releaseNotes.0.4.22.sponsorCredits": "统一爱发电三档赞助致谢样式与最新赞助名单（覆盖关于页、更新弹窗与仓库赞助墙），并修复书架下拉菜单在短选项选中后被省略的问题。",

  "releaseNotes.0.4.21.spatialShelfView": "书架新增可选的 WebGL2「立体」视图（保留原有网格／列表视图零开销），提供「文艺 · 折山」折纸书架与「现代 · 书口藏山」3D 点云山水双风格；真实封面、竖排书脊、书底红丝带书签、侧边笔记便签与书口阅读进度金脉均严格按真实书库数据呈现，单击或轻点即可直接阅读。",
  "releaseNotes.0.4.21.spatialLivingLandscape": "「现代 · 书口藏山」内置可随时间自然呼吸流转的动态山水墨画背景（风拂古松与汀洲芦苇、亭畔红梅、悬崖飞瀑、湖面水纹与同心涟漪、乌篷孤舟、归雁流云，以及青绿／浅绛／紫岚传统设色循环），并提供无上限自定义粒子预算与「高性能模式」，高配显卡可将数百万微泼溅点投入三维山水细节。",
  "releaseNotes.0.4.21.spatialControlsThemes": "立体视图将搜索栏与导航栏无缝融入 3D 画卷，极简控制胶囊统一收纳风格、视角、设色、点径与粒子密度设置（手机端自动并入顶栏单行）；支持滚轮移层追踪悬停、放大后拖书平移／拖空白环视、触控单指平移／双指缩放／长按呼出操作菜单，以及多比例横竖屏全景视口与所有内置／自定义主题原生适配。",
  "releaseNotes.0.4.21.spatialPerformanceParity": "立体书架采用 5 层 50 槽 LRU GPU 虚拟窗口与流式分块上传，按需懒加载且不影响 2D 书架性能；关闭自动降档时仍保留显存不足与图形上下文恢复保护，并遵守系统与应用内「减少动态」偏好。",

  "releaseNotes.0.4.20.customCssTemplates": "Aa 高级排版中的「自定义 CSS 样式注入」支持在本机保存多个命名模板（最多 12 个），可一键切换、关闭注入而不丢失模板、行内重命名、更新或另存为新模板；原有单份自定义 CSS 升级后会自动保留为首个模板。",
  "releaseNotes.0.4.20.customCssPresets": "自定义 CSS 区域新增 4 套常用预设样式表（段首缩进、两端对齐、规整字号、清除配色），点选预设仅填入编辑框预览，不会静默覆盖当前生效样式。",
  "releaseNotes.0.4.20.spreadTocHighlight": "双页模式（含并排图页、同章双栏、跨章衔接及漫画／PDF 双页）点击目录中当前已在屏幕上显示的章节时，不再重复重载页面或写入多余返回历史，且目录会同时高亮当前可见的两页。",
  "releaseNotes.0.4.20.touchSidebarLayout": "修复平板与触控端目录点击后灰色悬停残留、固定目录顶部留白以及顶栏固定／关闭按钮被挤出边界的问题。",

  "releaseNotes.0.4.19.bookPermissions": "书籍联网和 JavaScript 执行改为按书独立记忆：每本新书默认关闭，开启一本书不会影响其他书；升级后需要按需重新开启。",
  "releaseNotes.0.4.19.shelfDeletion": "删除书架书籍时默认只清理本机记录并保留书籍文件；可在弹窗中勾选「同时删除本地书籍文件」，默认不勾选，其他设备和云端副本不受影响。",
  "releaseNotes.0.4.19.privateShelfIsolation": "隐私书架会把桌面托管的原书移入独立隔离目录；删除隐私书或清空重置时，应用隔离保存的原书副本也会删除，外部链接原书和普通书架不受影响；连续 5 次输错密码会冷却 15 秒。",
  "releaseNotes.0.4.19.lanConfirmation": "局域网传书在接收前会显示文件大小，需要手动点「接收」并确认导入预览，不再自动写入书架。",
  "releaseNotes.0.4.19.readerFixes": "修复连续滚动模式的按章笔记与高亮、跨章高亮、下半屏脚注自动关闭，以及 ruby 注音、章末高亮／CFI 书签定位与竖排边界问题。",
  "releaseNotes.0.4.19.formatFixes": "修复 FB2 崩溃与脚注、MOBI 版本兼容、PDF 单页失败拖垮全书、无 BOM UTF-16 TXT 乱码；补强商业 EPUB 字体反混淆、container.xml 解析和 ZIP 解压上限。",
  "releaseNotes.0.4.19.securityPlatform": "启用主窗口严格 CSP、文件 IPC 鉴权与单书权限隔离；加固 Android 9–12 更新器、exFAT 迁库、Linux 密钥环、局域网传输上限，以及 SQLite／CRDT 同步稳定性。",
  "releaseNotes.0.4.19.i18nA11y": "补齐繁英界面与原生错误本地化，修复书架卡片按钮嵌套、弹窗焦点陷阱和键盘导航，并启用严格 ESLint 与 GitHub Actions CI。",

  "releaseNotes.0.4.18.shelfReturnGeometry": "手机端从阅读页返回书架时，转场覆盖层现在按实际视口、安全区和桌面标题栏对齐；带停靠目录或窄窗口时，切换瞬间不再跳到另一位置。",
  "releaseNotes.0.4.18.shelfReturnCovers": "返回前会等待书架封面解码，并扩大封面缓存；返回时不再出现空白封面或重复读取缩略图。",
  "releaseNotes.0.4.18.shelfReturnReentry": "连续触发返回只执行一次保存和转场；快速保存不再闪现「正在保存」遮罩，较慢的保存也会在转场快照前移除遮罩，不会带进书架。",
  "releaseNotes.0.4.18.shelfReturnFrameContention": "返回期间暂停书架卡片换位动画和阅读器面板预热，减少与转场快照争用同一帧。",
  "releaseNotes.0.4.18.pageTurnCompositor": "翻页步骤动画改为纯合成器变换，去掉整页亮度滤镜，快速翻页和转场更少掉帧。",

  "releaseNotes.0.4.17.sponsorWall": "关于页新增爱发电赞助鸣谢与赞助墙；更新后首次启动会显示本次更新说明。",
  "releaseNotes.0.4.17.toolchainUpgrade": "升级 Tauri 2.13、Rust 2024 与前端工具链，并修复 Windows 任务栏图标的兼容问题，改善桌面与移动端的构建稳定性。",
  "releaseNotes.0.4.17.returnPromptOffset": "固定目录展开时，阅读页的跳转返回提示不再被目录遮挡，会显示在可见的正文区域内。",
  "releaseNotes.0.4.17.shelfTextSelection": "书架页长按或拖动不再选中界面文字；搜索框和设置输入框仍可正常选中。",

  "releaseNotes.0.4.16.mobileChapterNavigation": "手机端底栏进度条两侧新增上一章/下一章按钮；目录新增「定位到当前章节」，章节变化后重新打开目录会自动聚焦当前章。",
  "releaseNotes.0.4.16.chapterLoadReuse": "显式跳转章节时复用已缓存的预加载内容，减少重复排版；大目录和普通章节的加载反馈更快，跳转后更准确地落在目标页。",
  "releaseNotes.0.4.16.coreRuntimeSlimming": "Windows Core 版不再打包未使用的闭源 DirectML/ONNX 运行时，安装包更小，也消除了相应的许可证合规风险。",
  "releaseNotes.0.4.16.touchDoubleTurn": "修复手机端触摸兼容点击造成的双翻页与落章跳页，单次点击或滑动只翻一页。",
  "releaseNotes.0.4.16.floatingControlsLayout": "修复跳转返回浮标遮挡正文、无法关闭，以及搜索导航条在窄屏被挤到右侧的问题；浮标可关闭、滑动收起或自动隐藏，目录顶部渐变也不再遮住筛选和定位工具栏。",
  "releaseNotes.0.4.16.keyboardModalRouting": "修复中文输入法按 Esc 误关面板、空格键误触书架按钮，以及嵌套弹窗被重复关闭的问题。",
  "releaseNotes.0.4.16.storageCrashRecovery": "修复目录导入卡在 busy、Rust 资源释放时二次崩溃，以及大历史记录触发 localStorage 配额导致白屏；异常时可用错误边界重试或返回书架，长历史已迁移到 IndexedDB。",

  "releaseNotes.0.4.15.rapidWheelHandoff": "快速连续滚轮翻页跨章节时，经过插图页偶尔会停顿数秒才继续；现在章节交接会优先使用已就绪的页面，快速翻页更顺畅。",

  "releaseNotes.0.4.14.readerGuide": "书架设置新增「快捷键与常用功能」指南；触控端显示「触控手势与常用功能」，按平台列出翻页、搜索、书签和看图等操作。",
  "releaseNotes.0.4.14.saveImage": "图片查看器新增「保存原图」：Windows 选择保存位置，Android 存入系统相册；可按 Ctrl+S，PNG/JPEG/WebP/GIF 原样保存，其他格式转为 PNG。",
  "releaseNotes.0.4.14.saveResult": "图片查看器的保存结果提示在窄窗口下保持单行，不再换行挤压。",

  "releaseNotes.0.4.13.structureWarnings": "打开结构不标准的 EPUB 时会说明缺失的章节或图片、以及无法打开的原因；可以按书选择不再提示。",
  "releaseNotes.0.4.13.unlistedResources": "章节或样式表引用、但未列入 OPF 清单的图片/资源现在会提示，而不是只显示加载失败。",
  "releaseNotes.0.4.13.mimetype": "mimetype 缺失或内容错误不再直接拒绝可读的书，改为结构提示。",

  "releaseNotes.0.4.12.preloadTransition": "开启高性能预读时，滑动、覆盖和淡入换章不再先露出新章一帧再回跳；新章可见和入场动画同帧开始。",
  "releaseNotes.0.4.12.titleFont": "「标题与正文分开」开启后，标题默认使用书自带字体，不再被正文所选字体覆盖；标题页的「跟随正文」改为「跟随书籍」。",
  "releaseNotes.0.4.12.columnGap": "滑动模式下调整双栏中缝，不再在页边距里露出下一屏的一列。",
  "releaseNotes.0.4.12.shelfTransition": "返回书架时，转场动画的新页面现在是书架本身，不再是书本界面。",
  "releaseNotes.0.4.12.titleFontMigration": "旧设置里标题选择「跟随正文」的用户，升级后标题会改为书自带字体；书没有单独标题字体时跟随正文当前字体。",

  "releaseNotes.0.4.11.bookPermissions": "书籍联网和 JavaScript 执行开启前会先显示风险说明，只有确认后才生效；升级后旧选择会要求重新确认一次。",
  "releaseNotes.0.4.11.shelfTransition": "首次打开书后返回书架更顺畅：书架提前挂载，阅读器等转场动画结束后再卸载；保存进度提示不再盖住返回动画。",
  "releaseNotes.0.4.11.reducedMotion": "开启「简化动效」时跳过整窗转场快照，返回书架更轻。",
  "releaseNotes.0.4.11.remoteImages": "修复部分远程图片因响应头不一致被丢弃、翻页或预读时图片消失的问题。",
  "releaseNotes.0.4.11.consentFocus": "同意弹窗默认焦点在「取消」，Tab 不会跑到背景；键盘确认需要主动切到「同意并开启」。",

  "releaseNotes.0.4.10.installerLanguage": "Windows 安装向导支持简体中文和英文，自动跟随系统语言，并更新了安装向导的页眉/侧栏视觉。",
  "releaseNotes.0.4.10.uninstallData": "卸载时新增“是否同时删除应用数据”的询问，默认保留；确认后会删除书架、阅读进度、笔记、书签、设置和字体等本机数据。应用内更新和静默卸载不会删除数据。",
  "releaseNotes.0.4.10.startupWindow": "Windows 启动时窗口不再先以默认尺寸出现再跳到记忆尺寸，启动过程不再闪烁；深色模式下首帧也不再闪白底。",
  "releaseNotes.0.4.10.sidebarCollapse": "双页模式下拖动目录内缘缩窄收起时，不再短暂闪现单页画面；收起动画期间重新打开目录、切换面板或离开阅读器也保持正确状态。",

  "releaseNotes.0.4.9.bookPermissions": "书籍联网与 JavaScript 执行开关会记住最后一次选择：开启过一次后，之后打开的书默认开启；关闭同样记住，可随时在阅读设置里改回来。",
  "releaseNotes.0.4.9.resizeLayout": "调整窗口大小、固定目录或折叠/展开侧栏后，正文会重新排版，不再出现右侧或底部文字被裁切；翻页动画进行中缩放窗口，动画落定后也会补一次重排。",
  "releaseNotes.0.4.9.scriptFallback": "开启 JavaScript 执行后，书里的 <noscript> 和 <canvas> 回退内容不再显示；关闭时，<noscript> 里的远程图片仍能正常加载。",
  "releaseNotes.0.4.9.wideContent": "超宽表格、图片和固定宽度的块不再把正文挤出页面；窄屏配合大字号时不再误分页。",
  "releaseNotes.0.4.9.searchClear": "书架搜索框和侧边栏目录筛选框只显示一个清除按钮，不再出现两个 X。",
  "releaseNotes.0.4.9.svgLayout": "SVG 图片加载完成后会触发重排，图片尺寸变化不再留下空白或错位。",

  "releaseNotes.0.4.8.coverAnimation": "翻页动画新增「覆盖」：当前页滑出、下一页露出，带前缘阴影；支持跟手、中途反悔和反向翻页，章边界、双页模式和并排图片章也保持覆盖动画。默认仍是「滑动」，可在 Aa 面板的「翻页动画」里切换。",
  "releaseNotes.0.4.8.pdfReading": "书架可以直接打开 PDF 文件离线阅读，使用统一阅读页脚翻页；PDF 适配标记为实验性，部分版式或扫描页可能显示异常。",
  "releaseNotes.0.4.8.bookPermissions": "阅读设置新增「书籍联网」和「JavaScript 执行」开关，默认关闭；只对本次开书生效，关书重开复位。",
  "releaseNotes.0.4.8.chapterBackground": "带本地整页背景的章节（如目录）先解码背景图再显示，不再出现背景比正文晚到。",
  "releaseNotes.0.4.8.imagePagination": "多看画廊章节的多图组按图片逐页分页，双页模式按阅读顺序 1-2 / 3-4 配对，图注、链接和作者固定尺寸的图片不再被误转或裁切。",
  "releaseNotes.0.4.8.coverTransition": "覆盖翻页在章边界、双页模式和并排图片章的首次切换不再退回普通换章或瞬切。",

  "releaseNotes.0.4.7.searchRetention": "正文搜索会保留一本书的全部命中，不再只保留前 100 条；关闭搜索面板后结果、当前项和位置都会保留，用同一关键词重新打开不会重新扫描。",
  "releaseNotes.0.4.7.searchNavigation": "阅读页底部新增搜索导航条：显示当前位置和总数，可「上一条 / 下一条 / 返回结果」；跨章命中等落点确认后才前进。",
  "releaseNotes.0.4.7.searchScanning": "搜索命中数边扫边增长，结果列表只加载当前可见的十几行，几千条命中也能顺畅滚动；扫描中可以暂停，之后从断点继续，读章失败可重试。",
  "releaseNotes.0.4.7.searchOriginal": "「搜索原文」合并为一个开关，只在书里存在繁简或自定义文本转换时出现，并移到了搜索面板标题栏。",
  "releaseNotes.0.4.7.sidebarScrollbars": "目录、书签和笔记面板恢复细滚动条，长目录可以直接拖动滚动。",
  "releaseNotes.0.4.7.imagePagination": "多看 duokan-image-single 容器内有多张图片时按图逐页分页，双页模式按阅读顺序 1-2 / 3-4 配对，图注和作者固定尺寸的图片不再被误转。",

  "releaseNotes.0.4.6.sidebarResize": "停靠的目录、书签和笔记面板可以拖动内边缘调宽调窄，方向键、Home/End 和双击也能调整或复位；窄窗口放不下时会自动收起，窗口变宽后自动恢复。",
  "releaseNotes.0.4.6.androidFileImport": "Android 上从文件管理器「其他应用打开」可以直接把 TXT 交给 SeLis 导入，EPUB 也同样支持。",
  "releaseNotes.0.4.6.dockedSidebar": "停靠目录的内边改成与正文贴齐的直角，三个面板不再显示滚动条轨道；打开或收起目录时正文页不再先跳一下。",
  "releaseNotes.0.4.6.popupNoteFont": "弹注优先使用书里的字体和相对字号，Aa 新增「弹注」字体选项，可以单独选择，字号仍跟随正文。",
  "releaseNotes.0.4.6.rubySearch": "带 Ruby 注音的正文现在能正确搜到、跳转并高亮，包括跨注音分段和相邻句子的命中。",

  "releaseNotes.0.4.5.shareAnnotations": "分享书摘可以带上书里的高亮，还能单独给这张图换重点色；和摘录有部分重叠的笔记也能逐条选进图里。",
  "releaseNotes.0.4.5.shareRange": "分享时可以在原文里逐句删补摘录的开头和结尾，高亮和笔记会跟着范围一起更新。",
  "releaseNotes.0.4.5.shareRuby": "带 Ruby 注音的书摘，分享图在横排和竖排都会保留注音，复制文字时只复制正文。",
  "releaseNotes.0.4.5.rapidPageTurns": "快速连续翻页时跨章更顺，经过短彩页章节不再卡顿；修好了快速连翻或整屏滑动偶尔跳回本章首页的问题。",

  "releaseNotes.0.4.4.separateFonts": "字体设置可以把「标题」和「正文」分开挑字体了，用独立开关打开；原来的强制覆盖 / 补充缺失两种模式不变。",
  "releaseNotes.0.4.4.titleSpread": "双页模式下，带两张图的书名页会和封面正确拼在一起，不再半屏空白。",
  "releaseNotes.0.4.4.folderDrag": "拖书建文件夹、拖进文件夹的高亮和放置提示统一了；文件夹导入预览、超长文件夹标题也更整齐。",
  "releaseNotes.0.4.4.miscFixes": "修好了部分 SVG 封面白屏、双页背景图翻页错位、回翻上一章落章首、批量删除后空文件夹残留等问题；缺样式表 / 机排书本的适配仍在继续，这一版还没有 PDF。",

  "releaseNotes.0.4.3.crossPageCopy": "修复跨页复制问题（机排书本暂未适配，将在下个版本尝试修复）。",

  "releaseNotes.0.4.2.repositoryMove": "项目仓库迁移到 herenfor/selis，应用内检查更新与发行页地址同步切换。",
  "releaseNotes.0.4.2.imageViewer": "图片查看器支持旋转、同章前后翻图、1:1 切换，以及触屏双击、捏合和拖动。",
  "releaseNotes.0.4.2.traditionalChinese": "新增繁体中文界面，可跟随系统或手动切换，重启后保持选择。",
  "releaseNotes.0.4.2.shelfFolders": "书架文件夹与书混排，文件夹使用叠层卡片，进出层保留滚动位置。",
  "releaseNotes.0.4.2.noteRecovery": "笔记连续删除可逐条撤销，并增加「最近删除」回收站。",
  "releaseNotes.0.4.2.selectionLookup": "选中文字菜单新增网页搜索/查词入口。",
  "releaseNotes.0.4.2.mobileShelf": "手机书架列表显示封面和作者，固定目录增加过渡动画。",
  "releaseNotes.0.4.2.miscFixes": "修复图片查看器触屏 1:1 入口、顶栏首次点击、手机语言选项溢出等一批问题。",
});
