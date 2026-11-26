# DSH 插件组合 UI 验收与故障定位

设计稿 · 2026-11-20 · 首个验证目标为 DSH `0.2.1-rc.5` Web 和 Chromium

## 首版交付

给定两个固定版本的插件和一条可重放的界面操作，运行器生成四组对照：空白、仅 A、仅 B、A+B。每组使用全新的测试数据，运行相同的宿主基线检查。两插件的专属检查只在该插件启用时执行，并在单插件组与组合组使用同一份定义。输出一份本地报告，附断言、环境版本、截图和复验输入。

这个范围覆盖了两个已报告的场景：主题与功能面板一起启用才出现遮挡，以及两个插件注册同名设置项后界面初始化失败。首版先用合成用例稳定验证这两类行为。后续按对应的宿主、插件版本和平台复验公开报告。 [面板遮挡反馈](https://github.com/deepseek-ai/deepseek-harness/discussions/13256) · [设置槽位冲突反馈](https://github.com/deepseek-ai/deepseek-harness/discussions/11863)

## 架构

**先做独立 CLI，验证通过后增加 DSH 面板。** 控制进程与被测 DSH 实例分开。被测宿主退出或浏览器白屏时，CLI 仍可归档证据和结束测试进程。面板阶段复用同一运行器和报告格式。

```mermaid
flowchart LR
  Spec[固定版本的测试用例] --> CLI[CLI 生成对照矩阵]
  CLI --> Host[临时 DSH Web 实例]
  Host --> Browser[Chromium 重放与断言]
  Browser --> Verdict[汇总四组观察]
  Host --> Verdict
  Verdict --> Report[本地报告与复验输入]
```

| 部分 | 负责的工作 |
| --- | --- |
| 用例与判定 | 校验声明式步骤，生成对照组，汇总阶段状态与失败指纹。纯逻辑可用普通单元测试覆盖 |
| 宿主驱动 | 调用固定版本 DSH 创建临时 profile、安装插件、转储配置、启动 Web、获取启动回执并回收进程 |
| 浏览器驱动 | 使用 Playwright 和独立 Chromium context 执行动作，采集界面断言、页面错误和截图 |
| 报告 | 记录规格、解析版本、完整性、环境、结果及证据索引。HTML 与 JSON 读取同一份结果 |

### 借鉴的实现

- `dsh-plugin-health` 的组合试跑和阶段回执值得复用为诊断思路。它公开区分版本声明、安装成功和 Loader 激活。首版使用 DSH CLI 运行自己的 Web 生命周期，把该项目的公开 JSON 结果作为未来可选诊断输入。 [组合试跑与阶段定义](https://github.com/EasonMWS/dsh-plugin-health/blob/main/docs/README.zh.md#只在一起出问题的插件)
- `dsh-test-drive` 的每次试跑独立目录、阶段时限和 `finally` 清理适用于这条链路。 [试跑流水线](https://github.com/PerryLink/dsh-test-drive/blob/main/src/drive.ts)
- `dsh-verify` 的声明式断言、截图和 HTML/JSON 证据可沿用。它的发布包公开 CLI，包导出表未公开 runner 子路径。首版直接使用 Playwright 实现所需的少量步骤，补上 DSH 进程生命周期和遮挡断言。 [固定版浏览器实现](https://github.com/263311487-ux/dsh-verify/blob/v0.9.6/bin/verify.mjs) · [包入口](https://github.com/263311487-ux/dsh-verify/blob/v0.9.6/package.json)
- `dsh-visual-acceptance` 按同一份矩阵复验的设计适合复现包。`dsh-conflict-doctor` 在包级别提供可选的静态诊断证据。 [视觉验收架构](https://github.com/PolinniZhong/dsh-visual-acceptance/blob/main/docs/architecture.md) · [冲突诊断项目](https://github.com/ven314/dsh-conflict-doctor)

## 用例和结果

用 JSON 描述插件、顺序、环境和检查。首版接收精确 npm 版本或带 SHA-256 的本地 tarball。优先以本地合成包验收。下面使用合成控件的测试标识，实际界面选择器由目标版本的用例提供。

```json
{
  "schema": "dsh-combo/v1",
  "dshVersion": "0.2.1-rc.5",
  "plugins": [
    { "id": "theme", "archive": "fixtures/theme.tgz", "sha256": "<sha256>" },
    { "id": "panel", "archive": "fixtures/panel.tgz", "sha256": "<sha256>" }
  ],
  "browser": { "viewport": { "width": 1280, "height": 800 }, "locale": "zh-CN", "theme": "dark" },
  "checks": [
    { "id": "shell-ready", "action": "expectVisible", "target": { "role": "main" } },
    { "id": "open-panel", "requires": ["panel"], "action": "click", "target": { "testId": "fixture-open-panel" } },
    { "id": "panel-receives-click", "requires": ["panel"], "action": "expectActionable", "target": { "testId": "fixture-panel-button" } }
  ]
}
```

首版动作包括同源导航、点击、可见性检查、可操作性检查和截图。每个检查使用稳定 ID，优先用可访问角色和名称、公开属性或 fixture 测试标识。可操作性用 Playwright 的 trial click 检查命中、可见和稳定状态。原始截图供人工查看，后续可加显式基线与差异阈值。网络和控制台错误先作为证据，只有命中用例指定的错误或明确阻断阶段时才改变判定。

### 对照矩阵

| 组别 | 预期结果 |
| --- | --- |
| 空白 | 宿主基线检查通过 |
| 仅 A | 宿主基线和 A 的专属检查通过 |
| 仅 B | 宿主基线和 B 的专属检查通过 |
| A+B | 以用例锁定的顺序装配，执行基线和 A、B 的全部适用检查 |

- `combination-failure` 要求前三组通过，且 A+B 两次独立执行均出现相同的测试失败。失败签名包含阶段、检查 ID 和错误类别。端口、时间戳、临时路径等易变信息不参与匹配。
- `single-failure` 表示单插件对照已出现可归因的产品失败，附上各组证据供排查。依赖要求使某个对照无法成立时，标记 `inconclusive`。
- `infrastructure-error` 用于宿主基线异常、安装器不可用、依赖解析漂移、浏览器无法启动等基础设施错误。`inconclusive` 用于失败签名不一致或缺少可比对照。`pass` 只对应本用例的适用检查全过。
- 区分进程启动、HTTP 可达、客户端就绪、每个插件的可观测行为以及清理。HTTP 可达时出现客户端初始化错误，记录为客户端失败。仅凭客户端等待超时无法确认是哪一层出错，保留超时证据并给出未定结论。

## 宿主接入与复验

1. 每个对照组和每次重跑都创建新的测试根，包含 `DSH_HOME`、合成工作区和本轮依赖存储。先用 `dsh --profile combo --from-default-profile web --dump-config` 初始化自定义 profile。后续启动省略 `--from-default-profile`，该参数会重建目标 profile，安装之后再传会丢掉已装插件。
2. 用官方 `dsh plugin --profile combo add` 装配指定组合。记录实际 bundle 顺序、解析版本、lockfile 哈希和包完整性值。校验各组共享插件与依赖是否一致。依赖锁未留存或未验证时，复验报告注明只有顶层版本一致。
3. 用 `dsh --profile combo --no-open --host 127.0.0.1 --port 0` 启动同一份 profile。从本次子进程的启动回执取地址，在真实浏览器里等待确定的 ready 条件。固定宿主、浏览器版本、视口、语言、主题和用例夹具。测试以开界面、点控件为主，无需模型凭据。
4. 停止并回收运行器拥有的浏览器和宿主进程，把报告写到测试根外。清理失败时保留已写的结果和本次目录位置。测试阶段各有超时，用户取消后仍执行这一步。
5. 默认分享包包括用例、版本与完整性清单、已脱敏的阶段摘要、截图索引和复验命令。分享前由用户检查截图。认证 URL 只供本次浏览器导航，原始启动日志保留在本地诊断范围内。 [DSH 官方安全说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.5/SAFETY.md)

复验包包含锁定的用例与来源标识。合成 tarball 可随用例一起发布，经用户批准的第三方包按记录的规格重新解析和校验。临时数据目录用于隔开各组状态，插件代码仍能使用运行账号的访问权限。真实试点选择已信任、版本固定的插件。

## 实施路线与完成条件

| 阶段 | 交付 | 完成条件 |
| --- | --- | --- |
| 0 · 配置探针，已完成 | 临时 profile 初始化和覆盖层验证 | 在本机 DSH `0.2.1-rc.5` 上确认 Web 模板存在，A、A+B、B+A 的转储分别得到预期结果，转储前后的临时 manifest 一致 |
| 1 · Web 启停 | CLI 驱动空白临时 profile，建立浏览器就绪与清理流程 | 使用独立回环端口取得真实 DSH 页面。验证退出、启动失败和取消均留下阶段结果，退出后回收本次监听端口与临时目录 |
| 2 · 首个可用版本 | 四组对照、合成插件和本地报告 | 两个合成插件分别通过，一起启用后浮层受遮挡。A+B 连续两次命中相同断言。另一个无冲突对照用例全部通过。使用报告中的输入在全新测试根复验结论 |
| 3 · 真实试点 | 固定版本的一组真实 Web 插件和一份复验报告 | 试点方按用例独立复验结果。若历史反馈仅在 Electron 重现，保留平台差异，并选择一组实际可复现的 Web 组合 |
| 4 · 多插件定位 | 从已确认失败的大组合中逐步移除可选插件 | 保持原相对顺序、依赖约束和失败指纹。对所得组合逐个验证可移除成员。预算耗尽或存在未定子集时标为候选组合 |
| 5 · DSH 面板 | 从现有实例选择用例、启动 CLI、查看报告 | 面板复用 CLI 结果协议。用户能在目标实例无法启动时直接查看已有报告 |

首版用 `dsh-combo run --spec <用例>` 即可执行，报告目录随命令输出。阶段 4 才引入多插件缩减命令。缩减结果说明哪些删除尝试被验证以及运行预算，避免把经过部分测试的组合称为全局最小。

## 已验证的宿主接入点

本机 Windows、Node `24.20.0` 和 DSH `0.2.1-rc.5` 上，配置探针成功初始化临时 Web profile。三个组合依次输出 `from-a`、`from-b`、`from-a`，与覆盖层顺序相符。探针使用合成配置和 `--dump-config`，实测范围到配置解析为止。Web 参数 `--no-open` 和 `--port 0` 已从本机版本的源码确认，实际 Web 启动、浏览器认证、插件加载和 UI 断言由阶段 1、2 验收。当前 Windows 会话中 Node 子进程的 `pipe` 返回 `EPERM`，使用本轮文件句柄收集输出时探针通过。 [最终配置复验](./tools/profile-probe.mjs) · [对应版本配置转储源码](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.5/apps/cli/src/dump-config.ts)
