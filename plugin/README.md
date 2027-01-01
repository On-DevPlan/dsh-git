# @flowot/dsh-git-plugin · DeepSeek Harness 插件

把 dsh-git 的版本树做成 dsh 里的一个原页面板：左栏版本树、右栏单分支现场、底部提问框
（`@分支` 引用多个分支后整段交给 DSH 会话）。不碰 DSH 的会话/执行链路。

本包**零构建步骤**：

- `lib/index.js` —— Host 半边：`GET /dsh-git/info`、同源代理 `/dsh-git/api/*`、探测不到后端时
  自动拉起 `dsh-git serve --port <port> --no-open`（卸载/退出时回收子进程）。
- `lib/client.js` —— 浏览器半边：dsh lazy-CJS 模块表（`window.__ModuleLoader__.load`），
  注册 `main`（key=`git`）与 `sidebar.panellist`（id=`git`）两个注入点。

## 安装

需要 dsh 0.4.x（`0.4.0-0 <= dsh < 0.5.0`）与可用的 dsh-git 后端（本仓库 `pnpm build` 后
`node bin/git.mjs serve`，或 PATH 上有 `dsh-git`）。

```bash
dsh plugin --profile web add -w ./plugin                  # 本仓库里的本地副本
dsh plugin --profile web add -w @flowot/dsh-git-plugin   # 或已发布的 npm 包
```

装好后侧栏出现「dsh-git」入口；首屏读 `/dsh-git/info`，后端没起时按配置自动拉起。

## 配置（profile 的 `cordis.patch.yml`，按 id `dsh-git` 覆盖）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `repo` | 跟着 `dsh` 的启动目录走（那里有 `tree.json` 就用它；没有则用插件自带仓库） | 目标 Git 仓库绝对路径（面板与 AI 都操作它） |
| `dshGitUrl` | `http://127.0.0.1:7934` | dsh-git 后端地址 |
| `cli` | `dsh-git` | PATH 上的 CLI 名（提示词里告诉 agent 的命令） |
| `autoStart` | `true` | 后端不可达时是否自动拉起 `serve` |
| `dshGitBin` | 空 | 可选：`bin/git.mjs` 绝对路径（用当前 node 跑） |
| `startTimeoutMs` | `15000` | 自动拉起的就绪等待上限 |

示例：

```yaml
- id: dsh-git
  config:
    repo: D:/work/my-repo
    dshGitBin: D:/a_js/js_proj/dsh-git/bin/git.mjs
```

## 面板用法

- **目标仓库**：顶栏那行路径就是当前操作的仓库，点它可以换（也可以直接粘绝对路径）。
  默认跟着 `dsh` 的启动目录走——在哪个仓库里起 `dsh web`，面板就打开哪个仓库；
  选过的仓库记在 localStorage，刷新后仍生效。
- **目录还不是 dsh-git 仓库时**：左栏给出说明与「初始化这个仓库」（幂等建 v0）、「换个仓库」、
  「重试」，不会只丢一句 NOT_FOUND。
- 左栏：整棵版本树（状态 / 分支 / HEAD / 比起点多几个提交 / 未提交标记）。悬停行出现 `@`，
  点击把该分支引用进提问框；点击行加载详情（只读 `show`，不切分支）。
- 右栏：分支现场（HEAD、树上位置、相对起点提交/文件、改动文件、拓扑告警）＋「切到这个版本」
  「完成此版本」「讲解这个版本」。
- 底部提问框：`@` 触发版本候选；`Ctrl+Enter` 发送。提示词自动拼上整棵树、被 `@` 分支的现场
  （按需 `show` 拉取）、可用 CLI 清单与用户问题；同一仓库复用同一个 DSH 会话并切到完全权限。
- 失败原因（后端未就绪、接口报错、DSH 发送失败）显示在顶栏右侧，不弹窗。

## 测试

```bash
node --test plugin/tests/*.test.mjs     # 本包契约测试（无外部依赖）
pnpm run test:e2e                       # 真 dsh Web + 无头 Chrome 的端到端（在仓库根跑）
```

`test:e2e` 全程隔离（临时 `DSH_HOME` / `DSH_GIT_HOME` / 临时 git 仓库 / 随机端口 / 本地假模型），
在真实 dsh 0.4 Web 里点开侧栏「dsh-git」并断言：版本树渲染、点树行只读加载分支、`@` 多分支
提问的提示词内容、同一仓库复用同一会话、切/完成版本真正改到后端。需要 Chrome（`DSH_GIT_CHROME`
可指定路径），`DSH_GIT_E2E_SHOT=<png>` 会留下最后一屏截图。
