# DSH Web 发行版本矩阵

官方 npm `latest` 在 2026-11-24 指向 `0.2.2-rc.5`。GitHub 将其和上一版 `0.2.2-rc.4` 标为预发行，稳定发行接口返回 `404`，npm 公开的版本列表也全部带预发行后缀。`0.2.3-alpha.2` 位于 `alpha` 标签。实测选取默认发行、上一 RC 和历史基线。[npm 标签](https://registry.npmjs.org/-/package/@deepseek-ai/dsh/dist-tags) · [GitHub 发行列表](https://github.com/deepseek-ai/deepseek-harness/releases)

共同环境为 Windows x64 `10.0.26300`、Node `24.20.0`、npm `11.19.0`、原生 pnpm `12.4.2`、Playwright `1.62.1`、Chromium `151.0.7922.34`（revision `1234`）。通过 npm 官方 tarball 与各自依赖锁安装 DSH，使用同一个 ComboLab 项目归档在临时 profile 中通过官方包管理 CLI 离线装配。查看器 `1440×900`，用例 `1280×800`，语言 `en-US`，浅色。

| DSH | 官方发行定位 | 宿主输入与锁 | Web 验收 |
| --- | --- | --- | --- |
| `0.2.1-rc.5` | [回归基线](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.1-rc.5) | [来源和 SHA-256](locks/host-0.2.1-rc.5/inputs.json) · [依赖锁](locks/host-0.2.1-rc.5/package-lock.json) | PowerShell 窗口、回归、矩阵、启动失败后历史报告及运行中退出通过 |
| `0.2.2-rc.4` | [同系列上一 RC](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.4) | [来源和 SHA-256](locks/host-0.2.2-rc.4/inputs.json) · [依赖锁](locks/host-0.2.2-rc.4/package-lock.json) | PowerShell 窗口、47 项回归、两套矩阵、启动失败后历史报告、运行中退出通过 |
| `0.2.2-rc.5` | [npm 默认发行](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.5) | [来源和 SHA-256](locks/host-0.2.2-rc.5/inputs.json) · [依赖锁](locks/host-0.2.2-rc.5/package-lock.json) | PowerShell 窗口、47 项回归、两套矩阵、启动失败后历史报告、运行中退出通过 |

三版均通过 `settings.section` 装载及 `connection.fetch` 鉴权验证。`0.2.2` 使用项目自有的 `1.0.1` 合成夹具，Web 控件源码与基线字节一致，包版本和 `engines.dsh` 反映目标宿主。已测范围是此表的 Windows x64 Web 版本。[基线退出与清理](evidence/baseline-core.json) · [相邻版退出与清理](evidence/adjacent-core.json) · [默认版退出与清理](evidence/latest-core.json)

[浏览器输入](locks/browser-sealed/inputs.json) · [Playwright 依赖锁](locks/browser-sealed/package-lock.json)
