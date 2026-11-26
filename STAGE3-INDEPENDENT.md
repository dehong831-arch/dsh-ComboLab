# 阶段 3 独立复验输入与回执

**本机独立环境复验通过，未取得外部试点方签收。** 2026-11-26 用上一版 GitHub 待上传 ZIP 解压出新副本，从锁文件重建宿主与浏览器环境，仅留用哈希匹配的封存 Chromium ZIP 和五份插件/依赖归档，不复用旧 profile、store、会话或浏览器状态。空白预检退出 `0`；Ledger + 小窝、Ledger + 记忆各 8/8 `pass`，两条 CLI 均退出 `0`、16 个被测 DSH 均退出 `0`、16 个失败指纹均为 `null`。矩阵 32 个回环端口全部拒连，无关联进程残留，16 个临时根全部删除。原始报告、截图、运行日志留在本机；公开回执保留逐轮断言、依赖图、退出和清理，以及原报告与截图的 SHA-256，不含截图原图、路径、端口号或 PID。[脱敏逐轮复验回执](evidence/stage3-clean-replay.json)

首次空白预检的历史入口只认旧版浏览器路径，未启动宿主；改用封存输入的阶段 3 空白组预检。初轮记忆矩阵的仅 A 首轮在宿主插件清单加载时超出 6.5 秒，记为设施错误、CLI 退出 `2`，该矩阵 7/8，通过的两轮 A+B 不构成整矩阵通过。初轮各临时根均已回收。仅将宿主清单就绪等待延长为 30 秒，随后在新根重跑两套完整矩阵；控件动作超时、判定和插件输入均未变。

pnpm 的通用 peer 告警在小窝矩阵出现 8 次、记忆矩阵出现 6 次，安装均退出 `0`。含记忆的四轮共拦截 12 次出站更新 `fetch`，本地设置断言仍通过；这是测试进程内的拦截，不是系统级网络隔离。

这不是试点方或第二台机器的验收。结论覆盖固定版本 Windows Web 的 Loader 激活、设置页和清理，不涵盖 Electron、三插件同时启用、记忆写入、插件更新安装、Ledger 压缩或模型调用。

## 输入

使用 Windows x64、Node `24.20.0`、DSH Web `0.2.1-rc.5`、原生 pnpm `12.4.2`、Playwright `1.62.1`、Chromium `151.0.7922.34`（revision `1234`）。视口 `1440×900`、`en-US`、浅色。[封存输入清单](stage3/vendor/inputs.json)固定了五个原始归档的包名、版本、字节数、SHA-256 和 SHA-512 SRI。清单 SHA-256 为 `969d1885a448ff92081f881f84099d982a1072a6f1ab8c1f3f77c0867c57bae0`。

Ledger 可从官方指定资产下载。小窝和记忆来自已封存的本地快照，另外两份为封存的普通依赖。请从有权提供这些原始字节的保管方取得，放入独立副本的 `stage3/vendor/`。安装器会拒绝字节不符的归档。[Ledger v0.1.1 发行记录](https://github.com/dehong831-arch/dsh-context-ledger/releases/tag/v0.1.1)

## 执行

在独立副本根目录的 PowerShell 中执行。先按根目录说明准备已锁定的宿主和浏览器输入。用空白组做预检后，串行运行两套矩阵：两条矩阵命令均需退出 `0`，每条需有 8 个 `pass`、8 个空指纹。每轮需有新临时根、实际装配和完整性图、对应 Loader 与设置页证据、进程退出、两个端口拒连和临时根删除。先校验五份归档的 SHA-256，再执行。

```powershell
Get-FileHash -Algorithm SHA256 .\stage3\vendor\*.tgz
node .\stage3\pilot.mjs --case ledger-home --group blank --host-inputs final-lab/host-0.2.1-rc.5 --browser-inputs final-lab/browser
if ($LASTEXITCODE -ne 0) { throw 'Blank Web preflight failed' }
node .\stage3\pilot.mjs --case ledger-home --host-inputs final-lab/host-0.2.1-rc.5 --browser-inputs final-lab/browser
$LASTEXITCODE
node .\stage3\pilot.mjs --case ledger-memory --host-inputs final-lab/host-0.2.1-rc.5 --browser-inputs final-lab/browser
$LASTEXITCODE
```

回执填写执行日期、试点方授权公开的标识、工具版本、清单和五份归档 SHA-256、两条命令的退出码、16 轮状态与指纹、JSON 和截图哈希、清理汇总及异常。发送前移除认证信息、实际用户路径和会话内容。Ledger 检查 Loader 激活，小窝切换到空事件簿，记忆展开参数并试点点击保存按钮。
