# dsh-git

**分支即版本**：每个版本是依赖树上的一个节点（`<场景>/vN`，落在同名 git 分支上），
切版本沿树逐跳（兄弟之间必经父节点）。CLI 与 HTTP 路由由同一份 action 声明派生；
另带一个 [DeepSeek Harness](https://github.com/deepseek-ai/dsh) 原生面板插件。

```bash
dsh-git init                                  # 建根版本 v0
dsh-git new alpha --title "基础框架"            # 新建版本（默认从当前派生）
dsh-git tree                                  # 整棵树 + 每个版本的 git 摘要
dsh-git show alpha/v1                         # 只读加载单个分支现场，不切工作区
dsh-git switch beta/v1 / back / next / done   # 沿树切换、完成版本
dsh-git doctor --fix                          # 一致性体检
```

## 安装

```bash
npm i -g @flowot/dsh-git          # 或 pnpm add -g @flowot/dsh-git；命令名仍是 dsh-git
dsh-git version
```

Node.js >= 18.2。包内自带 `dist` 构建产物，安装即用，不需要本地编译。

## 使用

```bash
cd <你的仓库>
dsh-git init                 # 幂等；写 .dsh-git/、建 v0 分支
dsh-git new alpha --title "基础框架"
dsh-git tree --json          # 机器可读；每个版本的 HEAD、提交数、改动文件
dsh-git serve --port 7934    # 起 HTTP 面板（同源 API + /api/api-docs）
```

- 快照根：`~/.dsh-git/snapshots`（`DSH_GIT_HOME` 可覆写）
- 每条命令都支持 `--repo <仓库路径>`，在仓库内执行时可省
- `dsh-git help` / `<命令> --help` 三级逐层披露；字段说明来自 zod 的 `.describe()`

## dsh 插件

`plugin/` 是独立的 npm 包（`@flowot/dsh-git-plugin`）：把版本树做成 dsh Web 里的一页原生面板
（左栏版本树、右栏分支现场、`@分支` 提问框）。装法见 [plugin/README.md](plugin/README.md)。

```bash
dsh plugin --profile web add -w ./plugin               # 仓库里的本地副本（或在仓库根跑 pnpm run enable:dsh）
dsh plugin --profile web add -w @flowot/dsh-git-plugin  # 或装已发布的 npm 包
```

## 本地开发：改完立刻就是最新

三条链路，都不需要发版：

| 要做的事 | 命令 | 效果 |
| --- | --- | --- |
| 本机 `dsh-git` 指向本仓库 | `pnpm run link:local` | 覆盖 PATH 上现成的启动器（已开终端立即生效）；`unlink:local` 还原 |
| 每次构建后本机那份就是新产物 | `pnpm run build` | 构建后自动跑 `link-local --auto` + `enable-dsh --auto`（只维护已存在的落点，失败只告警不挡构建） |
| dsh web 带上本插件 | `pnpm run enable:dsh` | 把 `plugin/` link 进 dsh profile，并校验 `--dump-config` 恰好一条 `- id: dsh-git` |

`pnpm run dev` 走 tsx 直跑源码（改码即生效）；`pnpm run build` 之后的 `dist/` 才是
`bin/git.mjs` 与插件自动拉起 serve 时用的那份。

## 测试

```bash
pnpm test          # 行数门禁 + lint + typecheck + build + smoke + unit + plugin
pnpm run test:e2e  # 真 dsh Web + 无头 Chrome 的端到端（隔离环境）
```

## 发布（维护者）

两个包独立发版，版本号各自维护：

| 包 | 目录 | 内容 |
| --- | --- | --- |
| `@flowot/dsh-git` | 仓库根 | CLI + HTTP 后端（`dist/` 构建产物 + `bin/` + `assets/` skills） |
| `@flowot/dsh-git-plugin` | `plugin/` | dsh 插件（零构建，`lib/` 直接就是产物） |

```bash
pnpm build && pnpm test
npm pack --dry-run                      # 根包内容
cd plugin && npm pack --dry-run         # 插件包内容
npm publish --access public             # 两个包各自在各自目录发
```

为什么带 scope：npm 上不带 scope 的 `dsh-git` 与 `dsh-git-plugin` **已被第三方占用**
（分别指向别的 GitHub 仓库），直接 publish 会 403。改名时除了两份 `package.json`，
还**必须同步** `plugin/cordis.patch.yml` 的 `name:` 与 `plugin/lib/client.js` 里的
模块 id（dsh 按包名物化客户端模块，漏改就静默没有侧栏入口），并重跑 `pnpm run test:e2e`。

本仓库**不**自动发版：没有 CI 发布工作流，`version` 由维护者手动 bump 并打 tag。

## License

MIT
