# Subaudi 的 Windows 阅读器该继续用 Electron 吗

2026-12-12，Windows x64，基础阅读版。结论适用于当前实现和本机样本。

**本轮保留 Electron。** 如果硬目标变成「已有 WebView2 的 Windows 上，应用展开低于 100 MiB」，应优先试做完整的 WebView2 阅读版。现有基础包展开 350.87 MiB，扣掉 resources 后仍有 320.31 MiB。缩小前端代码无法填平这个差距。

## 实测一　同一渲染任务，两种外壳

使用项目自带 Electron 44.4.3 和本机 WebView2 158.0.4370.61。比较对象分别是一个 Electron BrowserWindow 和一个 .NET Framework WPF WebView2 窗口。每次启动新进程，交替先后，复用各自测试配置。两者运行同一份 HTML 和 PDF.js，窗口 980 × 800，页面缩放 1.5。Electron 从本地文件加载，WebView2 使用本地目录的虚拟主机映射。没有装入 Subaudi 的 React 界面、数据库和辅助服务。

| 样本 | 外壳 | 四次耗时（毫秒） | 中位数 | 四次工作集合计（MiB） |
|---|---|---|---:|---|
| 混合 PDF 第 1 页，未提取出文本项 | Electron | 472、731、1072、602 | 666.5 | 407、405、407、407 |
| 同上 | WPF + WebView2 | 1281、896、859、874 | 885 | 575、560、546、549 |
| 100 页合成 PDF 的首页，含文字层和选区 | Electron | 517、586、584、607 | 585 | 434、426、422、423 |
| 同上 | WPF + WebView2 | 816、911、1345、869 | 890 | 584、580、569、569 |

耗时从启动进程到宿主报告画布绘制和提取完成。文字页额外检查了选区文本、非零范围高度及 CSS 高亮注册，未做像素比对。工作集在完成后约 1.5 秒采样。Electron 用 app.getAppMetrics，WebView2 用宿主工作集加 GetProcessInfos 返回的进程。共享页会重复计数，结果不能当作独占内存。进程集合与消息传递路径也有差异。WPF 的开销包括在结果里，不能据此推断 Tauri 的耗时。

本实验只说明本机没有看到更换外壳就能改善阅读速度的证据。未测试低配机器、冷磁盘、长时间阅读或完整 WebView2 业务流程。

## 实测二　同一应用，改变 PDF 读取方式

在两种版本的展开版上分别测试。合成 100 页 PDF，文件 67,164,842 字节，含一段未引用的 64 MiB 数据，特意隔离文件搬运开销。每组使用新配置，启动到欢迎页后模拟打开，再退出重开三次。测量从进程启动到 Playwright 发现可见 PDF 画布，包含自动化连接耗时。每 50 毫秒采样一次 Electron 进程工作集之和，持续到首屏后 2.4 秒。

| 指标 | 整文件 IPC | 按需读取 |
|---|---:|---:|
| 欢迎页（毫秒） | 554 | 904 |
| 首次启动含导入（毫秒） | 1402 | 1767 |
| 三次重开（毫秒） | 1027、894、1043 | 892、779、817 |
| 三次重开工作集峰值（MiB） | 774、771、774 | 518、515、516 |
| 首次导入工作集峰值（MiB） | 776 | 553 |

重开中位耗时下降约 20%，工作集峰值中位数下降约 33%。首次导入仅各测一次，按需版总耗时多了 365 毫秒，其中欢迎页就多了 350 毫秒。无法判定首次导入有稳定改善。早期未显式显示并聚焦测试窗口时，有三轮未等到可见画布，其中两次索引已完成。最终对照统一强制显示和聚焦并关闭遮挡节流，超时原因未完全查明。以上数据来自分段读取改动前后，未包含随后新增的文件转交与缩略图。

512 KiB 分段传输减少了初始跨进程复制。首次入库仍需完整读取、计算兼容旧资料的内容编号和复制原件。后台文字索引可能访问大部分文件。实际扫描书还要解码图片，不能直接套用这个节省比例。

## 工程取舍

- [Electron 进程模型](https://www.electronjs.org/docs/latest/tutorial/process-model)允许保留现有 Node 主进程。当前文件对话框、SQLite、系统加密凭据、OCR 和 Anki 子进程、导出与备份都由主进程或其依赖负责。窗口通过 [preload](../src/preload.ts) 和 [API 契约](../src/contracts.ts) 调用这些功能。
- [WebView2 分发说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)区分 Evergreen 和固定版本。复用系统运行时能明显缩小应用自身的下载量。缺运行时的离线机器需要额外部署。微软列出的固定版本二进制超过 250 MB。其[多进程模型](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-model)仍有浏览器、渲染及辅助进程。
- [Tauri 架构](https://v2.tauri.app/concept/architecture/)提供另一条宿主实现路径。现有 React 和 PDF.js 有复用价值，后端仍需移植或保留独立服务。此轮未构建 Tauri 版，也没有得出完整替代包的大小。
- 下一次决定迁移前，应先用相同的真实教材测试导入、恢复、中文选区、检索、附件校验、离线启动、打印及输入法。若包体是唯一硬约束，先测「依赖系统运行时」和「离线补装」两种交付成本。备份兼容和旧凭据处理需单独验证。

## 复现

在项目根目录运行以下命令。外壳小样默认使用本机 Visual Studio 2022 Build Tools 的 WebView2 程序集，可用 -Sdk 指定包含 Core、Wpf 和 x64 Loader 的目录。仅在测试目录生成宿主和配置文件，运行时不用网络。测试程序和 SDK 不进入发行包。

```powershell
powershell -ExecutionPolicy Bypass -File scripts/shell-probe/build.ps1
node scripts/shell-probe/run.mjs --scan
node scripts/shell-probe/run.mjs
npm run pack:reader
node scripts/reader-bench.mjs
node scripts/reader-smoke.mjs
```

最后两条分别测试当前展开版的性能和交互。若要对比旧逻辑，需要使用尚未加入分段读取的展开版运行同一基准脚本。
