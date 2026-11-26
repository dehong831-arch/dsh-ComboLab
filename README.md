# DSH ComboLab

ComboLab 在独立的 DeepSeek Harness Web 中装配固定插件并核对实际界面行为。设置页可以运行合成用例、查看本次报告与截图，并打开阶段 4 的历史证据副本。参见[设计](design.md)、[验收](FINAL-ACCEPTANCE.md)和[兼容矩阵](COMPATIBILITY.md)。

## 准备固定输入

需要 Windows x64、Node `24.20.0`（自带 npm `11.19.0`）和 Windows PowerShell。将 ZIP 解压到有写权限的本地路径，进入解压后的项目根目录。准备步骤从 npm 官方 registry 和 Playwright 官方 CDN 下载精确制品，校验完整性并按仓库附带的依赖锁安装。项目随后直接使用封存输入。若网络需代理，可在启动 Node 前配置所在网络允许的代理环境变量。

```powershell
New-Item -ItemType Directory -Force final-lab | Out-Null
$hostVersion = '0.2.1-rc.5'
$hostInputs = "final-lab/host-$hostVersion"
$browserInputs = 'final-lab/browser'
node .\tools\prepare-web.mjs $hostInputs host $hostVersion "locks/host-$hostVersion/package-lock.json"
if ($LASTEXITCODE -ne 0) { throw 'DSH input preparation failed' }
node --use-env-proxy .\tools\prepare-web.mjs $browserInputs browser 1.62.1 locks/browser-sealed/package-lock.json
if ($LASTEXITCODE -ne 0) { throw 'Chromium input preparation failed' }
```

完成时各目录有 `inputs.json`，状态为 `sealed`。可以为其他经过实测的版本修改 `$hostVersion` 并准备各自的宿主目录，浏览器输入可在同一项目副本内复用。当前命令使用新目录，已封存的目录可直接复验。各轮在独立 `DSH_HOME`、profile、store、Chromium context 和随机回环端口运行。测试需要能创建带 IPC 的 Windows 子进程。

## 打开设置页

```powershell
node .\stage5\viewer.mjs --open --host-inputs $hostInputs --browser-inputs $browserInputs
```

独立 Chromium 窗口会打开 **Settings → ComboLab**。选择「无遮挡对照」或「组合遮挡」，点击「启动用例」。两组用例分别执行四组双轮，结束后点「查看本次报告」。CLI 退出 `0` 表示无遮挡对照通过，退出 `1` 与 `combination-failure` 一起表示已复现预期遮挡。可随时切换历史报告。关窗或按 `Ctrl+C` 会等待 CLI 与宿主清理。回执路径随命令输出，新生成的证据留在 `stage5/evidence/viewer-*`。

## 复验命令

在同一个 PowerShell 终端运行。`--verify-open-close` 会实际打开有界面 Chromium 并在进入设置页后关闭该次页面。

```powershell
$env:COMBOLAB_TEST_HOST_INPUTS = $hostInputs
node --test --test-isolation=none stage2/protocol.test.mjs stage4/reduce.test.mjs stage4/process-ownership.test.mjs stage5/test/reports.test.mjs stage5/test/routes.test.mjs stage5/test/runs.test.mjs
$LASTEXITCODE
Remove-Item Env:COMBOLAB_TEST_HOST_INPUTS
node .\stage5\viewer.mjs --open --verify-open-close --host-inputs $hostInputs --browser-inputs $browserInputs
$LASTEXITCODE
node .\stage5\viewer.mjs --verify --host-inputs $hostInputs --browser-inputs $browserInputs
$LASTEXITCODE
node .\stage5\viewer.mjs --verify-startup-failure --host-inputs $hostInputs --browser-inputs $browserInputs
$LASTEXITCODE
node .\stage5\viewer.mjs --verify-close-during-run --host-inputs $hostInputs --browser-inputs $browserInputs
$LASTEXITCODE
```

五条命令通过时均退出 `0`。启动失败命令内，被测 DSH 退出 `1`，项目 CLI 退出 `2`。关窗验收会让 CLI 协作退出 `130`。查看 `viewer-result.json` 区分三层退出状态，查看原生 `result.json` 核对每轮的实际宿主退出、进程回收、端口和临时根。

## 缩减候选与真实试点

缩减复验固定于 `0.2.1-rc.5`。把 `$hostInputs` 指向该版本执行。

```powershell
node .\stage4\reduce.mjs replay --spec stage4/evidence/acceptance-02/final-spec.json --host-inputs $hostInputs --browser-inputs $browserInputs --repeat 2
$LASTEXITCODE
```

预期退出 `1`，两轮为 `reproduced`。阶段 4 的 `A → B` 仍是可复现候选，停止原因为 `unresolved-deletions`。阶段 3 已从旧版公开 ZIP 在本机全新环境完成双矩阵复验；外部试点方若要复验，需另取五份封存归档。[阶段 3 回执与独立复验输入](STAGE3-INDEPENDENT.md) · [历史证据原件和公开副本哈希](evidence/HISTORICAL-HASHES.json)

## 插件发行附件

[`dsh-combolab@0.2.2` 发行说明](PLUGIN-RELEASE.md)列出插件附件的校验和、支持范围及重建方式。该附件通过项目的独立查看器安装，不用于现用 DSH profile。
