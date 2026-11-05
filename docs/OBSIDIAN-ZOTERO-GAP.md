# Obsidian / Zotero 核心功能与 Subaudi（言下）的差距调研

> 调研日期：2026-10-29。对照版本：Obsidian 1.14（2026-10-05 公开版；1.15 为抢先体验版），Zotero 10（2026-08-17 发布；8、9 分别于 2026-01、2026-04 发布）。Subaudi 现状依据仓库内 README、PRODUCT、USER-GUIDE、CHANGELOG-0.2.0、ANKI 文档及 `src/contracts.ts`、`src/main.ts`、`src/storage/` 的只读检查。

## 一句话结论

Subaudi 在“读懂一句话”（锚定原文的 AI 解释、套娃追问、依据标注）和“记住”（内置 Anki + 溯源制卡）上已经超过两者；真正的短板在**积累层**：读者的高亮、批注和解释**导不出 Markdown、搜不到、也没法分类**，资料库也只能平铺。所以最该补的不是图谱、白板或引文插件，而是“标注/解释可检索、可整理、可带链接导出”，再加上教材刚需的**框选图表/公式**和 **EPUB**。

## 进度（2026-11-05）

四项 P0 已在 0.3.0 中完成，详见 [CHANGELOG-0.3.0](CHANGELOG-0.3.0.md)。与下文方案不同的地方：

- **P0-1**：没有生成 `subaudi://` 回跳链接，因为 P1-1 还没做，现在写进去的链接点了也打不开。笔记的 front matter 里写了 `subaudi-doc`（资料 id），等 P1-1 做好后可以据此补上链接。
- **P0-2**：批注和解释没有用 FTS5，单独建了 `note_search` 表，用 `instr` 做字面匹配，和原文搜索一致，中文不需要分词。原文搜索从 0.2.0 起就是字面匹配，下文担心的 `unicode61` 中文切分问题实际上不存在。
- **P0-3**：分组和标签放在单独的 `shelf` 记录里，没有写进 `Doc`，因为导入、OCR 和修正都会重写整条 `Doc` 记录。分组可以嵌套；“参考资料按课程生效”只限制已放进分组的参考资料。
- **P0-4**：多模态需要在设置里手动开启“模型支持图片输入”，因为服务商接口没法可靠地检测模型能不能看图。另外加了不依赖看图模型的“录入”。截图不进 JSON 备份。

## Subaudi 现状摘要

- **导入与阅读**：支持 PDF、DOCX、PPTX、PPT、MD、TXT，按内容哈希去重，每份资料保存一份私有副本。PDF 用 pdf.js 渲染，有目录、书签、跳转返回、缩放、旋转、文内链接，并显示 PDF 原有注释。扫描页可本地 OCR，结果可人工修正。文字类资料重排显示。记住每份资料的阅读位置。三套主题。
- **理解**：选中文字后可以解释、提问、深入分析，支持套娃追问和面包屑，每个论断标注依据（原文、推导或背景知识）。另有导读、参考资料检索和可选的 SearXNG 联网检索。
- **标注**：四色高亮加批注，批注只能加在原文上，可导出为带标准注释的 PDF。左栏批注列表按资料分组。
- **搜索**：`Ctrl+K` 面板，用 SQLite FTS5（`unicode61` 分词）做字面匹配。**只检索原文 block，不检索批注和解释**（见 `store.ts` 的 `block_search`）。
- **记忆**：内置官方 Anki 内核和 FSRS，可从资料制卡（附原文出处、自动核对引文），可导入导出 apkg/colpkg。
- **数据**：可导出 JSON 备份（文字、批注、解释），卡片库单独备份。可把单份资料设为“仅本地”，可监控 token 用量。
- **缺失项**：资料元数据（作者、版次、ISBN）、文件夹/标签/集合、Markdown 导出、指向具体段落的外部深链接、下划线、框选区域标注、PDF 缩略图、EPUB、多设备同步。（资料库手动排序、长期阅读位置已在本轮完成。）

## 对比表

| 功能 | Obsidian 1.14 | Zotero 10 | Subaudi | 差距判断 |
|---|---|---|---|---|
| 文本高亮 / 批注 | 笔记内有六色高亮；**内置 PDF 查看器不支持标注**（官方帮助原话），要靠 PDF++ 等社区插件 | PDF/EPUB/网页快照：高亮、下划线、便签、文字、图片（框选）、墨迹 | 四色高亮加批注 | 基本持平；缺下划线和**框选区域标注** |
| 标注汇编成笔记 | 笔记即文件；“Copy as quote”会带上回跳 PDF 选区的链接 | 一键“从标注生成笔记”，自动带回跳页码链接和引文；Zotero 8 起标注作为子条目显示在条目列表，可搜索、打标签、批量导出 | 无。只有 JSON 备份 | **大差距（P0）** |
| 指向原文位置的链接 | `[[file.pdf#page=N&selection=…]]`，还有块引用 `^id` | `zotero://open-pdf/...` 链接（插入笔记时自动生成） | 应用内跳转可用，**没有外部可用的深链接** | 差距（P1） |
| 资料组织 | 文件夹、标签、Properties、Bases（表格、卡片、看板视图） | 集合（一条目可属多个）、标签、保存的搜索、相关条目；Zotero 10 支持多集合选择 | 平铺列表，可手动排序 | **差距（P0）** |
| 元数据 | Properties（YAML） | 按 DOI/ISBN/arXiv/PMID 抓取；拖入 PDF 自动识别；文件按元数据自动重命名 | 只有文件名 | 差距（P2，只做教材够用的部分） |
| 搜索 | 支持运算符，可嵌入搜索结果 | 快速搜索（含全文）、嵌套条件的高级搜索、保存的搜索；Zotero 10 加入忽略重音和 CJK 整词匹配 | 只搜原文，字面匹配 | 差距：**批注和解释搜不到（P0）**；缺按颜色/类型筛选（P1） |
| 反向链接 / 图谱 | 反向链接（含未链接提及）、图谱视图 | 相关条目（双向、不传递） | 无（参考资料检索算隐式关联） | 小差距（P2：只做概念级关联） |
| 引文 / 参考文献 | 依赖插件 | CSL（官方称 10,000 多种样式），Word、LibreOffice、Google Docs 插件；Zotero 9 可把标注直接插入 Word | 无 | 不贴合定位；最多做“复制带页码的引用”（P2） |
| 阅读体验 | 缩略图、双页、适应主题 | 主题；**Reading Mode 把 PDF 重排显示且可继续标注**（Zotero 10）；朗读（Zotero 9，高质量音色需联网和账号） | 无缩略图和双页；DOCX 等已经是重排显示 | 小差距（P2） |
| EPUB | 不支持（不在官方接受格式中，未逐项核实） | Zotero 7 起支持阅读和标注 | 不支持 | 差距（P1） |
| 同步 / 协作 | Sync 付费（Standard 1 GB / Plus 10–100 GB，含版本历史），可共享仓库 | 数据同步免费不限量，文件同步付费；群组库 | 无；靠手动复制数据目录迁移 | 有差距，但现阶段不该做云服务 |
| 白板 / 模板 / 日记 / 发布 | Canvas（JSON Canvas）、Templates、Daily notes、Publish | 无 | 无 | 不贴合定位 |
| 插件生态 | 社区插件市场 | `.xpi` 插件，官方目录“计划中” | 无 | 暂不做 |
| 撤销 | 编辑器撤销 | Zotero 10 支持多数操作撤销 | 可撤回的 Toast | 基本够用 |
| 撤稿提醒、重复检测 | — | 撤稿提醒（Retraction Watch 数据）；按标题、DOI、ISBN 检测重复并合并 | 按内容哈希去重 | 撤稿提醒只对论文有用；去重够用 |
| AI 解释 / 制卡 | 无（靠插件） | 无内置 AI | **核心优势** | Subaudi 领先 |

## 建议补齐的核心功能

### P0（直接影响“读完能留下什么”）

**P0-1 ✅ 标注与解释导出为 Markdown（兼容 Obsidian 和 Zotero 的用法），工作量 S–M**
- **为什么**：PRODUCT.md 自己写了“可导出解释与引用，保障用户积累可迁移”，但目前只有 JSON 备份。不少学生的笔记放在 Obsidian 里，Zotero 的“从标注生成笔记”是它被大量使用的重要原因之一。AI 解释是 Subaudi 最有价值的产出，现在只能留在应用里面。
- **实现思路**：主进程新增 `exportMarkdown(docId, opts)`，从 records 中按 `doc` 取出 annotations 和 explanations，按 block 的 locator/page 排序，每条生成“> 引文 + 批注 + 解释 brief（可选全文和依据）+ 回跳链接”，链接格式见 P1-1。可选每份资料一个 `.md`，也可写入用户指定的 Obsidian 仓库目录。front matter 写 `title/format/pages/exported`。复用现有的 `markdownText`，并逐条校验：坏记录跳过并提示，不中断整个导出。

**P0-2 ✅ 批注和解释纳入全文搜索，并按类型、颜色、资料筛选，工作量 S**
- **为什么**：做了 200 条批注以后，“我在哪本书里解释过协方差？”这类问题找不到答案。Zotero 8 把标注变成可搜索的条目，Zotero 10 又加了“Annotation Color”搜索条件，说明这是高频需求。
- **实现思路**：FTS5 新建 `note_search(kind, id, doc, body)`，在 annotate、explain、remove 时同步写入。解释的索引内容取 brief 加各节 `body_markdown`。Palette 增加“原文/批注/解释”分组和颜色筛选。另外，`unicode61` 不会按词切分连续的中文，目前中文检索的实际效果**需要实测确认**，必要时可以改用 trigram 分词。

**P0-3 ✅ 资料库分组：“课程/书架”（集合）和标签，工作量 M**
- **为什么**：教材读者会按“学期、课程、章节讲义”管理资料。手动排序能解决先后顺序，解决不了分组。Zotero 的“一条目可属多个集合”模型很适合“同一份讲义同时属于两门课”的情况。分组还可以让“参考资料”从全局开关变成**按课程生效**，解释时只检索同一课程下的参考资料，这能直接提高 AI 解释的相关性。
- **实现思路**：records 新增 `collection` 类型（`id, name, parent, order`），DocMeta 增加 `collections: string[]` 和 `tags: string[]`。侧栏改为树形加“全部资料”。参考资料检索加 `scope=collection` 过滤。和正在做的手动排序共用 `order` 字段。

**P0-4 ✅ 框选区域（图表/公式）标注，并送多模态模型解释，工作量 M–L**
- **为什么**：已知限制里写了“PDF 中的公式、图表不会被转成可解释的文字”，而教材里最容易卡住的恰恰是公式和图。Zotero 有图片（框选）标注，Zotero 9 能把它作为图片插入 Word。这一项既补上和 Zotero 的差距，又能延伸 Subaudi 的核心功能。
- **实现思路**：在 pdf.js 页面上加矩形选择层，Anchor 增加 `rect` 和 `page`，用 canvas 截图，把 PNG 存到 `objects/`。AI 服务支持图像输入时，把截图连同周围段落一起送去解释；不支持时提示改用 OCR 识别该区域，或手动录入 LaTeX。导出批注 PDF 时写成 Square 注释。“仅本地”的资料一律不发送截图。

### P1

**P1-1 原文深链接 `subaudi://open?doc=…&block=…&page=…`，工作量 S–M**
- 注册协议，复制选区时同时复制带链接的引文，格式类似 Obsidian 的“Copy as quote”。这样 P0-1 导出的 Markdown 和 Anki 卡片背面都能一键回到原句，与“回到原文”这一产品原则一致。Windows 注册协议要在打包配置里加 `protocols`，**需要在 Windows 实机验证**。

**P1-2 EPUB 支持，工作量 M**
- 很多教材电子版是 EPUB，Zotero 7 起已支持。可以复用文字类资料的重排管线：解压后把 XHTML 转成 Block，locator 用 spine 序号加段落序号。第一期不做 CFI 级别的原版式渲染，只做重排。DRM 文件提示无法打开。

**P1-3 批注面板升级，工作量 S**
- 增加下划线样式、按颜色或“有无文字”筛选、多选后批量删除或导出、把批注拖进 Anki 制卡（以选中的批注作为制卡范围，比整本制卡省 token）。最后一项和 Anki 集成结合得最紧，性价比高。

**P1-4 资料基本信息（书名、作者、版次、ISBN），工作量 S（手填）/ M（ISBN 查询）**
- 用于导出 Markdown 的 front matter、P2-1 的引用，以及区分同一本书的不同版次。第一期手填，再加从 PDF 元数据（pdf-lib 读 Info 字典）预填。ISBN 联网查询放到后面做，并且需要用户主动触发。

### P2

- **P2-1 复制引用**（S–M）：用 citeproc-js 加 2–3 个内置 CSL 样式（GB/T 7714、APA），复制“带页码的引用”。不做 Word 插件。
- **P2-2 概念级关联**（M–L）：把读者模型里的概念当作节点，列出“这个概念在哪些资料、哪些解释里出现过”，作用类似 Obsidian 的反向链接，但对象是概念而不是文件。这依赖概念抽取的质量，**建议先做原型验证**。
- **P2-3 PDF 缩略图栏和双页视图**（S）：pdf.js 自带渲染能力，按需懒加载即可。
- **P2-4 导入 PDF 里已有的注释**（S–M）：现在只是显示，可以转换成 Subaudi 的高亮。Zotero 有对应的导入功能（**本次未在官方文档中逐字核实**）。
- **P2-5 PDF 重排阅读模式**（L）：Zotero 10 已实现，但版面分析难度大。Subaudi 的解释功能本来就依赖 block 切分，可以等 block 质量足够高时再考虑。

## 明确不建议做的

- **图谱视图 / Canvas 白板**：适合“写作者构建自己的网络”。Subaudi 的用户是正在读一本书的初学者，图谱好看但不能帮他读懂下一句。P2-2 的概念关联已经覆盖了真正有用的那部分。
- **完整的 Markdown 笔记编辑器、日记、模板、Bases**：这样会变成 Obsidian 的低配版。更好的做法是导出给 Obsidian（P0-1），做互补而不是替代。
- **浏览器剪藏插件、按 DOI 抓元数据、撤稿提醒、Word/LibreOffice 引文插件**：这些是论文管理的核心，不是教材阅读的核心，维护成本高，Zotero 已经做到极致。可以考虑后续做 Zotero 导入或联动。
- **自建云同步和群组**：违背本地优先原则，也违背 PRODUCT.md 中“首版不做账号社区、多人云同步”的约定，还需要账号和服务器。替代方案是允许把数据目录放进用户自己的同步盘（需要处理 SQLite WAL 的并发风险，应明确提示“不要两台电脑同时打开”）。
- **插件系统**：API 还在快速变化，开放插件会冻结接口，还会带来安全面（Zotero 官方也提醒插件“对电脑有完全访问权”）。
- **朗读（TTS）**：Zotero 9/10 的高质量朗读依赖云端音色，和核心定位关系弱。

## 未能核实或需要注意的地方

- Obsidian 不支持 EPUB：依据是官方“接受的文件格式”列表里没有 EPUB，本次没有逐行打开该页核对。
- Zotero 导入 PDF 已有注释：凭经验判断，本次没有在官方页面上找到原文。
- Zotero 的图片和墨迹标注：Zotero 9、10 的发布博文中有提及，PDF 阅读器文档页本次没有逐项核对。
- PDF++ 默认不修改 PDF 文件、靠链接渲染高亮：依据是其官方插件页和 GitHub 说明，属于社区插件，不是 Obsidian 官方功能。
- 各项工作量估计基于对仓库结构的阅读，没有实际估算代码量。

## 参考来源

- Obsidian 1.14 更新日志：https://obsidian.md/changelog/2026-10-05-desktop-v1.14.4/
- Obsidian 更新日志总览：https://obsidian.md/changelog/
- Obsidian 帮助（官方 Markdown 源）：https://github.com/obsidianmd/obsidian-help （PDFs、Internal links、Embed files、Backlinks、Core plugins、Bases、Canvas、Graph view、Properties、Search、Sync plans）
- Obsidian PDF 帮助页：https://obsidian.md/help/pdf
- PDF++ 插件：https://community.obsidian.md/plugins/pdf-plus 、https://github.com/RyotaUshio/obsidian-pdf-plus
- Zotero 博客（Zotero 10、Zotero 9、发布节奏、iOS 朗读）：https://www.zotero.org/blog/
- Zotero 10：https://www.zotero.org/blog/zotero-10/
- Zotero 9：https://www.zotero.org/blog/zotero-9/
- Zotero 8：https://www.zotero.org/blog/zotero-8/
- Zotero 7（EPUB 和快照阅读）：https://www.zotero.org/blog/zotero-7/
- 撤稿提醒：https://www.zotero.org/blog/retracted-item-notifications/
- Zotero 文档：https://www.zotero.org/support/adding_items_to_zotero 、https://www.zotero.org/support/retrieve_pdf_metadata 、https://www.zotero.org/support/collections_and_tags 、https://www.zotero.org/support/searching 、https://www.zotero.org/support/duplicate_detection 、https://www.zotero.org/support/related 、https://www.zotero.org/support/word_processor_integration 、https://www.zotero.org/support/styles 、https://www.zotero.org/support/pdf_reader 、https://www.zotero.org/support/kb/annotations_in_database 、https://www.zotero.org/support/sync 、https://www.zotero.org/support/groups 、https://www.zotero.org/support/plugins
