# ComboLab 插件发行包

- 版本：`dsh-combolab@0.2.2`。建议 GitHub Release 标签：`v0.2.2`，附件为 [`dsh-combolab-0.2.2.tgz`](stage5/dsh-combolab-0.2.2.tgz)。这是可供发布的本地制品，不代表已建标签或已发布。
- SHA-256：`8a1fb5759cc29ca9b41ac50a7abd4b0b83a68e72635f13bd1c72d6d4998a9186`。
- 发行包只含 8 个 `package/` 文件：宿主与客户端入口、Cordis 补丁、用例定义、报告存储、路由、运行管理和 `package.json`。不含日志、截图、用户状态、宿主、Chromium 或第三方插件。
- 支持 Windows x64 的 DSH Web `0.2.1-rc.5`、`0.2.2-rc.4`、`0.2.2-rc.5`，详见[兼容矩阵](COMPATIBILITY.md)。未验证 Electron、其他平台或其他宿主版本。

## 使用与校验

`.tgz` 是 **ComboLab 隔离查看器**安装的 DSH 插件组件，不是脱离项目的自运行工具。宿主 profile、报告和运行器由同版项目的查看器提供。不要将它装进正在使用的日常 profile 来运行试验。下载同版项目 ZIP，把同版附件放到解压项目的 `stage5/`（ZIP 本身也带有相同附件），先按[使用指南](README.md#准备固定输入)准备宿主和浏览器。然后从项目根用 PowerShell 执行：

```powershell
Get-FileHash -Algorithm SHA256 .\stage5\dsh-combolab-0.2.2.tgz
node .\stage5\viewer.mjs --open --host-inputs $hostInputs --browser-inputs $browserInputs
```

启动器检查插件归档摘要，并使用 `dsh plugin … add file:… --offline --ignore-scripts` 装入新的临时 Web profile，再打开 **Settings → ComboLab**。面板提供两个合成用例和三份阶段 4 历史报告。阶段 3 的[真实插件复验回执](STAGE3-INDEPENDENT.md)是项目证据，不是新增面板用例，所用第三方归档不附带。

本轮将重新生成的附件装入 `0.2.1-rc.5` 临时 Web profile，复跑 47 项回归和四个查看器入口：有界面打开后关闭、两套合成矩阵、启动失败后查看历史、运行中关闭。三个版本的完整兼容结论沿用相同字节的归档。[发行包逐成员哈希与复验回执](evidence/plugin-release-verification.json)

## 重建发行附件

在装有 GNU `tar` 和 `gzip` 的 Git Bash 中运行下列命令；输出目录须存在，不会覆盖已有附件。

```bash
mkdir -p final-lab/release
bash stage5/pack.sh final-lab/release
```

构建固定归档顺序、权限、时间及属主，发行附件与原 `0.2.2` 制品字节一致。本次更新的是阶段 3 公开证据、发行说明和封包入口，插件本体没有变更。该包保持 `private: true`，用于 GitHub 附件／本地归档安装，不是 npm 发布包。
