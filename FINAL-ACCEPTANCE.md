# 最终验收

| 阶段 | 结论 | 核对范围 |
| --- | --- | --- |
| 0 | 通过 | 基线 Web 模板存在。A、A+B、B+A 的覆盖层结果依次为 `from-a`、`from-b`、`from-a`，四次 DSH CLI 均退出 `0`，临时 manifest SHA-256 前后一致，测试根已回收。 |
| 1 | 通过 | 基线真实页面就绪，正常退出、无效端口启动失败、就绪后取消均有本地回执。验收探针退出依次为 `0`、`1`、`130`，被测 DSH 依次为 `0`、`1`、`0`。 |
| 2 | 通过 | 遮挡用例六轮对照通过，组合两轮均命中完整指纹，CLI 退出 `1`。无遮挡 8/8 通过，CLI 退出 `0`。报告输入的新根复验结果一致。 |
| 3 | 本机独立环境 16/16；未获外部签收 | 从旧版待上传 ZIP 新建环境，Ledger + 小窝和 Ledger + 记忆各 8/8 通过。两条 CLI、16 个被测 DSH 均退出 `0`，32 个端口拒连，16 个临时根回收，失败指纹均为 `null`。[逐轮脱敏回执](evidence/stage3-clean-replay.json) · [输入与命令](STAGE3-INDEPENDENT.md) |
| 4 | 通过，保留候选 | 正式缩减使用 19 轮，`candidate / unresolved-deletions`、退出 `3`。`A → B` 双轮独立新根均复现、退出 `1`。删 B 时目标断言不适用。[候选规格](stage4/evidence/acceptance-02/final-spec.json) · [原件与副本哈希](evidence/HISTORICAL-HASHES.json) |
| 5 | 三版通过 | PowerShell 有界面入口、各版 47 项回归、真实设置页两个合成用例、读取本次报告和截图、被测启动失败后打开历史三份报告，以及运行中关闭后的协作退出。[实测兼容矩阵](COMPATIBILITY.md) |

基线的三条浏览器验收命令均退出 `0`。正常两用例中项目 CLI 分别退出 `0` 和 `1`，16 个被测 DSH 均退出 `0`，32 个已知端口拒连。启动失败时 CLI `2`，被测 DSH `1`，两个端口未启动。运行中关闭时 CLI `130`，被测 DSH `0`，已知端口拒连。上述试跑的进程核验均为空，临时根均已回收。[复验命令](README.md#复验命令)

按公开 README 在另一条路径从 ZIP 解包，以依赖锁重新准备宿主和 Chromium。47 项回归、PowerShell 入口和三条浏览器命令各退出 `0`，缩减候选双轮复验退出 `1`，并保持 `reproduced`。已知监听均拒连，所有复验临时根已回收。[异路径复验回执](evidence/clean-copy-core.json)

稳定失败指纹为 `ui-checks / panel-receives-click / pointer-events-intercepted / fixture-theme-overlay`。历史首次缩减保留当时的 `cleanup-unverified` 与候选 `A → D → B`，正式缩减和双轮复验文件保留各自原结论。
