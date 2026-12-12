# 阅读工具栏与依赖检查

2026-12-12，Subaudi 0.3.0 本地基础版。检查范围包括 React 状态、回归脚本、使用手册和 npm 锁文件。未升级包，未改默认应用关联。

## 交互依赖

- [应用](../src/ui/app.tsx)维护侧栏开关和当前分区。过去三横按钮读取 outlineOpen，写入 setOutlineOpen(false) 时强制选中资料库。现已移除两个属性及两个阅读器里的三横按钮。保留原有 localStorage 的 outline 键，兼容上次选中的导航分区。
- 左栏选中“导航”时创建 outlineHost。[PDF](../src/ui/Pdf.tsx) 与[文字阅读器](../src/ui/TextDoc.tsx)使用已有的 React DOM portal 在这里呈现目录。收起侧栏不会清空阅读位置。
- PDF 的章节、书签、缩略图分开显示。页码旁的书签按钮和侧栏共用 toggleBookmark 与 saveBookmarks，数据格式不变。连续滚动、单页和旋转集中在缩放旁。文字资料直接提供系统打开按钮。
- 工具栏查找、Ctrl+F 和命令面板的“查找当前正文”共用 openFind。Ctrl+K 保留搜索与命令。
- [完整界面回归](../scripts/ui-smoke.mjs)和[基础版回归](../scripts/reader-smoke.mjs)都改用了新入口。检查了书签双向同步、模式切换、缩略图定位和文字资料导航。旧版变更日志保留历史名称。

## npm 审计

使用 npm ls --all、npm explain 和 npm audit --package-lock-only --json 检查。锁文件中有 26 个被标记的包，包括上游依赖传递的风险，不能把数量视为 26 个独立且可在本应用中触发的漏洞。中等 11 个，高危 13 个，严重 2 个。未对 Python、OCR、Anki 及操作系统组件做安全审计。

| 范围 | 版本及证据 | 处理建议 |
|---|---|---|
| 桌面运行环境 | Electron 44.4.3 虽在 devDependencies 中，随应用分发。涉及[证书缓解措施](https://github.com/advisories/GHSA-jr5w-w6x2-84p9)和[权限归属](https://github.com/advisories/GHSA-x562-297c-g43g) | npm 建议同主版本 44.12.2。升级后复测文件打开、PDF worker、窗口转交、凭据与打包。 |
| 数据校验 | Zod 3.25.76 是常规生产依赖。[超大集合校验的内存消耗公告](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)列出的修复版本为 4.6.6 | npm 建议 4.6.7，跨主版本。需验证模型响应、旧备份、设置和 IPC 校验兼容性。 |
| 构建工具 | 两个严重项为 [tar 6.2.1](https://github.com/advisories/GHSA-34x7-hfp2-rc4v) 和 [cross-spawn 7.0.6](https://github.com/advisories/GHSA-w3gc-668g-rf8f)，均可从 electron-builder → app-builder-lib → @electron/rebuild 追溯 | npm 建议评估 electron-builder 26.18.0，并重新解析传递依赖。需复核升级后的锁文件和两种分发方式。 |

本机额外安装 @playwright/test 1.55.0、playwright 1.55.0 和 prettier 3.6.2。现有桌面测试引用的是 playwright-core。没有删除本机额外包，也没有执行强制修复。
