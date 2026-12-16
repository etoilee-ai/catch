# Catch v1 发布（macOS 和 Windows）

从通过 CI 的 `main` 手动启动一次 **Release**（`release.yml`）。工作流只构建正式版，默认包含 Apple Silicon、Intel 和 Windows x64。所有选中平台验收通过后，把安装包和签名更新一起发布到 GitHub Releases。普通 push、PR 和定时检查不会触发正式发布。源码开发和 CI 无需发布密钥。

**点击运行即授权发布。** 流程没有第二次人工确认。仓库的 `release` 环境若设置了审批人，GitHub 仍会按环境规则暂停任务。登录且具有仓库读取权限的人可以[下载 Actions 产物](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)，包括安装包、验收报告、发布说明与生成依据。请只使用可公开的材料。发布输入和构建产物保留 14 天。

开发构建和单独手动运行的 Nightly 预览用于测试，不进入正式更新源。需要停止分发有问题的更新时，运行 [Withdraw a release](#撤回坏版本)。

## Windows 安装包的签名

Windows 安装包目前**没有 Authenticode 代码签名**（还没有证书；以后加签名只需在构建脚本里加一步）。
应用内更新不依赖它：Tauri 用发布密钥（`TAURI_SIGNING_PRIVATE_KEY`）给 `-setup.exe` 本身签名，
已安装的 Catch 先用包内公钥验证 `.sig`，通过后才运行安装程序（`/P /UPDATE`，结束 Catch 并在装完后重新打开）。
发布脚本和原生验收都用同样的方法验证这个签名（`scripts/release-promotion/minisign.ts`）。

首次下载安装时，Windows SmartScreen 会提示「Windows 已保护你的电脑」、发布者未知：点「更多信息」→「仍要运行」。
浏览器也可能先把下载标成不常见文件。应用内更新不经过浏览器下载，不出现这一步。发给用户的安装说明须写明这一点。

## 配置 GitHub 的 `release` 环境

把部署分支限制为 `main`。签名密钥只放在受保护的发布环境中。使用公开仓库，每次运行自动从 `GITHUB_REPOSITORY` 取得仓库名。仅发布和撤回任务需要 `contents: write`，使用 GitHub 提供的工作流令牌。

| 类型 | 名称 | 值 |
|---|---|---|
| Variable | `CATCH_APPLE_SIGNING_IDENTITY` | 可选。默认使用发布证书中唯一有效的 Developer ID Application 身份。需要明确指定时填写完整名称 |
| Variable | `CATCH_UPDATER_PUBLIC_KEY` | `pnpm tauri signer generate` 生成的公钥内容 |
| Secret | `CATCH_APPLE_CERTIFICATE_P12_BASE64`、`CATCH_APPLE_CERTIFICATE_PASSWORD` | Developer ID Application 证书及密码 |
| Secret | `CATCH_APPLE_API_KEY_P8_BASE64`、`CATCH_APPLE_API_KEY_ID`、`CATCH_APPLE_API_ISSUER` | 用于公证的 App Store Connect 团队 API 密钥 |
| Secret | `TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Tauri 私钥内容及密码；macOS 和 Windows 的更新都用它签名 |
| Secret | `RELEASE_NOTES_API_KEY` | 独立 API key，至少允许 Responses API 写入；不要使用 Codex 的 ChatGPT 登录 token |
| Variable | `RELEASE_NOTES_BASE_URL` | 已核对协议的 HTTPS API 根地址，当前为 `https://api.openai.com/v1`，脚本追加 `/responses` |
| Variable | `RELEASE_NOTES_MODEL` | 支持 Responses API 和 JSON Schema 结构化输出的模型 |

兼容的变量名包括 `APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_API_KEY`、
`APPLE_API_ISSUER` 和 `APPLE_API_KEY_P8_BASE64`。若已配置表中的对应 Apple 密钥，
工作流优先使用该配置。

保管好 Tauri 私钥，已安装的版本会用包内公钥验证后续更新。确保 GitHub 允许工作流创建版本标签及发布 Release，并保留已发布的标签与附件。建议启用 [Immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)。

## PostHog

官方桌面包直连 PostHog 美国区。确认 Catch 项目已启用 **Discard client IP data** 并关闭 GeoIP 转换后，在 GitHub 仓库的 **Settings → Secrets and variables → Actions → Variables** 配置两个仓库级变量。

| 变量 | 值 |
|---|---|
| `CATCH_POSTHOG_HOST` | `https://us.i.posthog.com`，上传器自动追加 `/batch/` |
| `CATCH_POSTHOG_TOKEN` | Catch 项目的 Project Token（`phc_…`）。令牌会编入桌面程序，严禁使用个人 API 密钥。 |

Release 和手动 Nightly 构建读取同一组变量。任一变量缺失或为空时，构建出的程序不采集也不上报遥测。修改变量只影响后续构建。发布验收设置 `CATCH_TELEMETRY=0`，不会产生使用统计或诊断报告。

两项上报默认关闭。验证直连时，使用独立的测试数据目录，只开启使用统计，重启后在 PostHog 核对 `app_opened` 的渠道和版本，并确认没有 IP 和地理位置字段。正式版看板按 `catch_app = catch-v1` 和 `channel = stable` 筛选。详见[事件清单](TELEMETRY.md)和[隐私声明](../PRIVACY.zh-CN.md)。

## 自动更新说明

摘要、打包、签名和发布都在 GitHub Actions，先检查源 SHA 的 CI、版本格式及正式版 tag 冲突，再由输入解析在 `release` 环境中调用
OpenAI Responses API，以 Bearer API key 认证。没有 `chat/completions` 回退。模型 key 只传给
输入解析步骤，不传给打包或发布任务。API key 到期前须轮换，
同时更新环境 Secret；额度、模型权限及请求速率限制都可能令调用失败。

- 手动 `notes` 非空时直接使用原文，不要求模型配置，也不收集 PR；留空时，读取上一版本 tag
  到本次固定 SHA 的提交标题和 GitHub 关联的已合并 PR 说明。基准 tag 必须是该 SHA 的祖先；
  首次发布没有版本 tag 时须手动填写说明。
- 提交与 PR 内容只作为待总结数据。模型按面向用户的功能归并新增、改进和修复，通常 5～8 条，
  变更少时允许更少；过滤纯 CI、测试、文档和没有用户影响的内部重构，不凑数、不推测计划已完成。
- 提示版本 3 要求模型一次返回每项的中文标题和正文（`title`、`text`）、英文翻译（`titleEn`、`textEn`），
  共用一组来源 `commits`。中文标题最多 24 字符，标题与正文合计最多 160 字符。英文分别为 60 和 320 字符。
  两种语言均须提供，不带 Markdown、URL 或换行。脚本转义行内标点，只加粗短标题。
- GitHub Release 和旧客户端显示两种语言。支持分语言显示的客户端随界面语言切换说明，缺少对应内容时
  优先显示英文。如果只有中文，保留中文。客户端仍会隐藏开头与目标版本完全匹配的版本标题。
- 手填说明也可以分语言。可选的版本标题后，直接用独立的三级标题 `### 简体中文` 和 `### English`
  分隔两段正文，每种语言各出现一次。不分段的手填说明和旧版说明仍对所有语言显示原文。
- 脚本校验结构、中英文单行文本、条目数、引用及完整覆盖。每个源 SHA 恰好对应一条摘要或一个
  带原因的过滤项。面向用户的说明只显示版本和摘要，不追加代码 compare 链接。格式与来源校验不能代替
  语义核对；可通过封存记录中的仓库、基准 tag、完整源 SHA 及每条摘要引用的提交与 PR 原文核对。
- `release-inputs/inputs.json`（schema 2）在同名 artifact 中保留 14 天，包含版本、运行 ID、SHA、
  说明、基准 tag、完整来源、摘要与过滤映射、模型与接口信息、响应编号和提示版本，以及覆盖这些
  字段的 SHA-256 校验值。手动说明记录其来源为 manual。版本和 SHA 同样参与校验；改动封存内容
  会使重跑失败。GitHub Release、更新源和正式包继续使用同一份 `notes`。
- 旧提示版本 1 的封存保留无短标题格式和原有的 compare 链接，版本 2 保留中文标题和正文。
  没有提交时不调用模型，重跑兼容旧版中文和新版双语的空变更说明。
- 已封存的同次重跑只恢复并校验原 artifact，不读取变化中的 tag、feed、PR 或模型配置，不重新调用模型
  或递增版本。缺失或过期时明确失败，须新建运行。只有 Actions 的全部先前 attempt 均证明源 CI 门禁失败、
  输入解析从未运行（skipped），才允许在 CI 转绿后第一次分配输入并上传原始封存 artifact；
  解析曾成功、失败、取消、证据缺失或不匹配时一律拒绝替换。模型失败前未封存时须新建运行。
- 每次 API 请求（含响应正文）最多 90 秒；仅网络/超时、HTTP 408、429 和 5xx 最多尝试三次，
  间隔 2 秒、4 秒。认证错误、拒绝、未完成响应、无效 JSON 或来源校验失败直接停止发布，
  不静默退回提交列表。查看失败步骤的状态及 `release` 环境配置，修复后按封存规则恢复。
- 手动运行可以在同一源提交上补发其他平台。需要跳过模型时，直接填写发布说明。

自动测试使用模拟 API，不消耗模型额度，也不触发发布：

```sh
node --test scripts/release-promotion/*.test.ts scripts/release-smoke/*.test.ts
```

可在本机只调用 `collectNotesSources`、`summarizeNotes`、`generatedNotes`、`sealPlan` 导出函数做
历史范围预览并保存 `notes` 与完整证据，不运行 `release-inputs.ts` 或任何发布入口。真实预览
使用专用 API key，不把 key、认证请求头或原始 API 错误正文写入日志、预览或 artifact。

## 发布和验证

首次发布时，手填版本号与面向用户的说明。下面以 0.1.1 为例，运行前替换为实际版本和说明文件。

```sh
gh workflow run release.yml --ref main \
  -f version=0.1.1 -f notes="$(cat release-notes.md)" -f bootstrap=true
```

常规发版去掉 `bootstrap`。版本号留空会根据正式 tag 和更新源计算下一个补丁版本，说明留空会触发[自动更新说明](#自动更新说明)。仅发 macOS 时加 `-f build_windows=false`。首次补发 Windows 可改用 `-f first_windows=true`。只有对应平台的 feed 确实返回 HTTP 404 时才能跳过前版升级测试。

1. 在每个原生 runner 上构建一次正式包，验证新安装、重启、离线续接和从本平台前版升级。macOS 包须签名并公证。所有平台都验证更新签名。工作流封存原始字节、配置与报告，生成带 SHA-256 的 schema 4 清单，再进行原生复核。任一选中平台失败、跳过或取消都不能进入发布。
2. 发布任务只接受本次运行同一构建批次的 `stable-candidate-<target>-attempt-<n>`，检查源提交、版本、说明、文件哈希、目标集合及各自的前版。如果验收后前版改变，重新构建和验收。版本号须高于现有版本，且未曾被撤回。
3. 在目标提交创建草稿。先上传所有附件，核对名称、大小和 GitHub 报告的 SHA-256，再一次发布为 Latest。每个平台都提供独立更新清单，客户端会请求本仓库的 `releases/latest/download/latest-{{target}}-{{arch}}.json`。清单中的下载地址固定到特定版本、架构和文件名。macOS 更新使用每个架构的 `.app.tar.gz`，Windows 更新使用安装程序本身。更新包都带有 `.sig`，客户端使用包内公钥验签。
4. 官网下载附件的名称为 `Catch-v<version>-macOS-aarch64.dmg`、`Catch-v<version>-macOS-x86_64.dmg` 和选发的 `Catch-v<version>-Windows-x86_64-setup.exe`。只发 macOS 时，若已发布过 Windows，沿用上一次有效的 Windows 清单及其原版下载地址。官网只展示本版实际提供的安装包。
5. 发布后检查匿名下载和各平台 Latest 清单，确认通过后按[官网说明](../apps/website/README.md#downloads)更新下载入口。首次发布前不要在同一仓库设置其他产品的 Latest。

### 失败与重试

- 构建或验收失败时，重跑全部任务以得到同一批次的原始文件。不同批次的产物不能混用。
- 发布中断时只重跑失败的任务。相同草稿只补齐缺失的附件。已发布的同一版本只做核对。标签、提交、说明或字节冲突会阻止重试，先检查草稿和日志；有冲突的未发布草稿由维护者核实后处理。已经被替代或撤回的版本不能通过重跑再次上线。
- 如果已经发布但无法匿名下载，先核对仓库可见性、Latest 与网络访问，再重跑验证。发布和撤回使用相同的并发组，运行期间不要手动切换 Latest。

## 撤回坏版本

手动运行以下命令，将 Latest 切换到有效发布历史中不高于指定上限的最近版本。

```sh
gh workflow run withdraw-release.yml --ref main -f version=0.1.1
```

撤回任务使用 `release` 环境的 `CATCH_UPDATER_PUBLIC_KEY` 和工作流令牌，无需签名私钥或公证凭据。

- 从当前 Latest 沿 macOS 清单中的 `previousVersion` 回溯。新发布只记录通过验收的有效前版，因此之后的回溯不会重新选中已经撤回的版本。保留所有正式 tag 和 Release，修复版须高于已经发布过的最高版本。
- 切换前检查目标 tag 和各平台清单，下载所有仍受支持的平台更新包并验签。缺少前版、Windows 无可恢复版本或签名不符时停止。切换后从公开的 Latest 地址复核，可以用同一上限重跑。
- 例如全平台 1.0.0、仅 macOS 1.1.0 和 1.2.0、全平台 1.3.0，撤回到 1.2.0 时 macOS 恢复到 1.2.0，Windows 恢复到 1.0.0。
- 撤回后立即调整或清空官网 `PUBLIC_CATCH_VERSION` 并重新部署。旧版直链、附件和版本页仍然存在。
- 已安装坏版本的用户不会自动降级。下一版自动验收从恢复后的前版升级，还需单独检查从坏版本升级的路径。

## 自动验证的范围

PR、`main` 和合并队列的 macOS 桌面构建使用 Apple Silicon runner，并启动实际 debug `.app`。
Intel 兼容性由 Nightly 和正式发布验证。Nightly 在两个架构上从 DMG 只读挂载并复制应用，release 对最终签名、公证后的 DMG 做同样的安装与启动，并验证从上一稳定版升级。
这会检查两个 agent 的文字会话完整落库、三个数据库的 `quick_check`，并移走一份临时来源
后重启同包，确认仅存于归档的会话仍在。每次启动还须出现本次的
`sync.synced` / `ui.ready` / `ui.responsive`，并拒绝本次启动的任何 `ERROR` 日志。
PR 的 debug 包在首次启动健康后还会结束页面的内容进程（macOS 结束本次运行中新出现的 WebKit
WebContent 进程，Windows 结束 app 的 WebView2 renderer；都只在 Actions runner 上通过 `--end-content-process` 开启），要求记录 `ui.process_ended` 并在 60 秒内重新出现 `ui.ready`。同一代码
每分钟只记一次，所以这一步等首个 `ui.ready` 满一分钟才开始。之后继续结束内容进程，直到 shell 不再
自动重新加载、改在窗口上询问：macOS 通过 System Events 读窗口上的 sheet，Windows 通过 UI Automation
读 task dialog，须有标题和「重新加载」「退出 Catch」两个按钮。这些文案由页面按界面语言交给 shell，shell
自带的兜底是英文。macOS 用 `-AppleLanguages (zh-Hans)` 让页面以中文启动，须是中文标题「Catch 的页面接连意外
停止」，这说明 shell 用的是页面给的文案；Windows 的 WebView2 语言由 wry 按系统显示语言设置，runner 上是英文，
须是「Catch's page stopped unexpectedly several times」和「Reload」「Quit Catch」。选「重新加载」
后须再出现 `ui.ready`；第二次启动检查之后再让它询问一次，选「退出 Catch」，app 须以 0 退出。
首次启动健康后（PR 的 debug 包在上面的页面恢复之后），再用同一个 profile 启动同一个包一次：
第二个进程须交给已运行的 app 并以 0 退出，原进程继续运行；接着用另一个 `CATCH_DATA_DIR` 启动，
须在旁边正常打开并通过健康检查。Windows
（`scripts/release-smoke/windows.ts`）在 PR 的 debug 安装包、nightly 和 release 的安装包上同样检查：
在 GitHub 托管的一次性 Windows runner 上静默安装 NSIS 包，确认程序的产品名（渠道）、版本和 x64 架构，
不带 bindings 导出程序，再做同样的启动、重启和（stable）升级。
正式包的 `bin/` 不应带有开发命令。开发和预览包另按 ADR-0015 检查 `catch-dev` 或 `catch-nightly` 的版本与搜索结果。
`ui.ready` 需要实际提交的非空可见视图与两次动画帧；同步成功至少五秒后另一组动画帧
才报告响应。启动占位、错误 fallback 和只存活但不响应的进程不能通过。它不覆盖每个页面
的交互，也不是持续的白屏检测；交互仍由 Playwright 和人工安装更新验证覆盖。

正式包另以 `--offline-agent <catch-fake-acp-agent>` 完成原生离线续接：
安装后的应用从已有的两条 fixture 会话点击 Continue，分别发送一次固定测试文字，须显示完整流式回复，
再从菜单 Close connection，确认对应 ACP 进程退出、应用仍可继续使用。可访问性驱动按应用 PID 定位，
macOS 用系统 AX 接口（测试时由 Xcode 编译临时驱动），Windows 用 UI Automation；不开放调试端口或注入 IPC。
macOS 按 PID 将测试窗口置前，保证后台 WebView 不会因暂停渲染帧而误报健康检查超时。
外部协议替身复用 Linux 浏览器流程的 `catch-fake-acp-agent`，通过现有自定义适配器入口运行 ACP v1，
与临时 CLI 路径一起只放在隔离 HOME，绝不进入安装包。真实包内适配器仍单独验证签名与 ACP v2 初始化；
该离线交互不验证供应商登录或真实模型服务。
`continuation.json` 与 `continuation-trace.jsonl` 记录原 session ID、单次发送、完成及进程退出证据；
失败保留已收集的 trace，来源和项目仍须通过 SHA-256 不变检查。

此交互验证只加入既有发布及手工安装包入口。macOS 手工 `macos-package-smoke.yml` 的
`continue-smoke` 默认开启；PR、main、merge group 和每日 Dev 包检查不额外运行它。
Windows 手工选择 `installer` 即可验证安装包，不需要同时运行全量核心测试。

每次运行新建临时 `HOME`、Foundation home、`CATCH_DATA_DIR`、agent 配置和项目目录，
子进程只拿明确列出的环境变量，不继承登录或模型凭据，不启动模型调用。
只从仓库已有脱敏 fixture 选择文字记录，cwd 改到临时项目；运行前后核对原 fixture、
临时 agent 来源和项目的 SHA-256（下述升级阶段的主动移除另设基线）。所有 app 和 profile 都在临时目录，不改本机安装或真实 home。
失败仍上传 `release-smoke-*` / `Catch-smoke-*` 的报告、固定事件日志、测试进程输出和可用的桌面截图。

stable 验证从 GitHub Releases 的 `latest-<platform>.json` 获取上一版本，要求版本更旧且下载地址与仓库、版本和架构完全匹配。
用 updater 公钥验证原始 `.app.tar.gz`，再解压、检查 stable 身份、
架构和 Apple 签名。先由旧包创建 profile，等待两个会话与归档/index 进度一致，停止旧进程
后再次只读核对。测试程序随后主动移走一份临时会话源，再让新包打开同一个 profile；
新包须保留含该归档记录的两条会话并通过新的 UI 健康检查。这样清空 profile 后重新
导入剩余源也不能误过关；每个运行阶段仍核对 app 没有修改该阶段的来源。
旧包可能早于健康日志协议，所以旧包的完成条件依据真实数据库，不能用新日志或固定 sleep。
Windows 用 updater 公钥验证上一版的 `Catch-v<version>-Windows-x86_64-setup.exe` 后才运行它：先静默装到临时目录，
旧版创建 profile 后，新安装包以 `/S /UPDATE` 按安装记录装到同一目录（应用内更新也这样做），
再确认该目录里的程序已是新版本，然后打开同一个 profile。

选择首版验收后，只有本平台的 stable feed 真正返回 HTTP 404，
才记录 `upgrade: "bootstrap: stable platform feed returned HTTP 404"`，封存 manifest 的 predecessor 为 null。
两个架构分别判断；一个平台 404 不会跳过另一个平台的升级验证。全新 profile、重启、候选签名和公证检查仍须通过，
才会封存原始文件。自动发布前，GitHub 当前的正式版也必须确实没有该平台清单。

手动运行在本平台第一次 stable 尚无 feed 时勾选 `bootstrap`（CLI 对应 `-f bootstrap=true`）。
它只允许 feed 返回 HTTP 404；TLS、其他 HTTP 错误、错误 manifest、签名失败和同版本/降级
仍使发布失败。有现存 stable 时，即使勾选 bootstrap 也必须完成升级验证。
`first_windows` 只允许 Windows 的平台 feed 返回 HTTP 404；现存 feed 缺少 Windows 条目属于错误。
Windows 默认参与构建和验收。

排查首版候选：在该运行的 `release-smoke-macos-<arch>-attempt-<attempt>` artifact 中检查
`report.json` 和对应 `stable-candidate-<target>-attempt-<attempt>` 的 manifest。
有前版时报告必须是 `upgrade: "passed"` 并带本架构的 `previousVersion`；404 首版才允许上述 bootstrap 标记。
若是 TLS、其他 HTTP 状态、无效 feed、签名或升级验证失败，先修复对应故障，再按前述 attempt 重试规则操作；
不得把错误转换成 404、删除 feed、覆盖候选或绕过检查。可先运行
`node --test scripts/release-smoke/*.test.ts scripts/release-promotion/*.test.ts`，它只执行隔离测试，不会发布或修改 feed。

本地 macOS 可复现 debug 包检查：

```sh
pnpm tauri build --debug --bundles app
CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 cargo build --locked -p catch-dev-server --bin catch-fake-acp-agent
node scripts/release-smoke/run.ts --app "target/debug/bundle/macos/Catch Dev.app" \
  --channel dev --offline-agent target/debug/catch-fake-acp-agent --output /tmp/catch-smoke-report
```

本机构建的 debug 包用本机证书签名，designated requirement 在各次构建间保持不变（README「在 macOS 上打本地包」）；
CI 的 debug 包每次在新 runner 上创建证书，只用来检查这条路径可用。

签名包入口是 `--dmg <path> --channel stable --version <version> --signed --previous`，
需要 `GITHUB_REPOSITORY`（例如 `etoilee-ai/catch`）和 `CATCH_UPDATER_PUBLIC_KEY`；仅首次无 feed 时
额外指定 `--bootstrap`。Windows 入口是 `windows.ts --installer <path> --channel stable --version <version> --previous`
（另有 `--bootstrap`、`--first-windows`），只在 GitHub 托管的 Windows runner 上运行，因为安装程序会写当前用户的注册表。
全部选中平台通过这些检查后自动发布。

## 渠道和本地数据

| 渠道 | 应用名 | identifier | macOS 数据目录名 |
|---|---|---|---|
| dev | Catch Dev | ai.etoilee.catch.dev | Catch Dev |
| nightly | Catch Nightly | ai.etoilee.catch.nightly | Catch Nightly |
| stable | Catch | ai.etoilee.catch | Catch |

macOS 的目录都在 `~/Library/Application Support` 下。Windows 的数据在 `%LOCALAPPDATA%` 下以 bundle identifier 命名的目录（如 `ai.etoilee.catch`），和安装目录 `%LOCALAPPDATA%\<应用名>` 分开；卸载时只有勾选「删除应用数据」才会删除（默认不勾选）。
这些版本可以并排安装和运行。
`CATCH_DATA_DIR` 是明确指定 profile 的覆盖项，指定相同目录就会主动取消隔离。

`pnpm dev`、`pnpm tauri build --debug` 自动选择 dev。手动 nightly 工作流设置
`CATCH_RELEASE_CHANNEL=nightly`，正式发布固定使用 `stable`。手工打包也用
`CATCH_RELEASE_CHANNEL=<channel> pnpm tauri build`，渠道固定在二进制里，启动时设置该变量不会切换数据。
`catch` CLI 未指定编译渠道时，debug 使用 dev、release 使用 stable；要访问其他渠道，用同样的
`CATCH_RELEASE_CHANNEL` 编译 CLI，或明确设置 `CATCH_DATA_DIR`。

## 更换应用标识后重装

若已启用后台归档或终端命令，先在旧应用的设置中关闭归档、移除命令。退出旧应用，保留数据目录和备份。重新安装后按需授权和启用。

Windows 按标识选择目录，不自动迁移旧归档、设置和排除项。macOS 按应用名选择目录，同名安装可能继续使用已有数据。首次启动空配置会从默认来源导入会话，依赖自定义来源或排除规则的用户应先核对数据范围。
