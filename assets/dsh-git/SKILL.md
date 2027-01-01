---
name: dsh-git
description: dsh-git：分支即版本（依赖树驱动的版本阅读与 AI 搭建工作流）。CLI 与 HTTP 同源；dsh 插件提供原页面板。当用户要求初始化版本树、新建/切换/完成版本、查看版本树或单个分支现场、体检仓库、或以 AI 身份执行 Git 版本操作时使用。触发词：dsh-git、版本树、分支即版本、version、init、new、switch、back、next、done、status、tree、show、doctor、abandon、export、import。
---
# dsh-git skill

「分支即版本」：每个版本是一棵依赖树上的节点（`<场景>/vN`），落在同名 git 分支上；
切版本沿树逐跳（兄弟之间必经父节点），`tree.json` 记录拓扑。CLI 与 HTTP 路由由同一份
action 声明派生（本项目生成时关掉了前端 Web，网页界面由 dsh 插件 `plugin/` 承担）。

- 项目根（安装时注入，固定值）：`{{PROJECT_ROOT}}`

## 常用命令

`CLI={{PROJECT_ROOT}}/bin/git.mjs`，下面记作 `dsh-git`。对哪个仓库操作就把 `--repo <仓库根>` 指过去
（在仓库里直接执行时可省）。在 dsh 插件会话里 `dsh-git` 就在 PATH 上。

```bash
# 初始化：建根版本 v0、tree.json、guide.txt 与本地配置（幂等）
dsh-git init --repo <仓库根>

# 新建版本（只写场景名自动取下一个号；默认从当前版本派生，并逐跳切过去）
dsh-git new alpha --title "基础框架" --repo <仓库根>

# 读：整棵树 × 每个版本的 git 摘要 / 单个分支现场（只读，不必先切分支）
dsh-git tree --repo <仓库根>
dsh-git show alpha/v1 --repo <仓库根>
dsh-git status --repo <仓库根>

# 切版本（或 --parent / --next / --prev）；兄弟之间自动经父节点逐跳
dsh-git switch beta/v1 --repo <仓库根>
dsh-git back --repo <仓库根>

# 完成当前版本（置 done、算下一站并逐跳切过去）；--commit 自动提交改动
dsh-git done --commit --message "feat(alpha/v1): ..." --repo <仓库根>
dsh-git next --repo <仓库根>       # 只预览下一站，不改状态

# 一致性体检（树/分支/.gitignore/快照）；--fix 修可修的
dsh-git doctor --fix --repo <仓库根>

# 放弃 / 导出 / 导入
dsh-git abandon alpha/v1 --yes --repo <仓库根>
dsh-git export --out tree.json --repo <仓库根>
dsh-git import tree.json --merge --repo <仓库根>
```

所有命令都支持 `--json`。若 PATH 上没有 `dsh-git`，用 `node "{{PROJECT_ROOT}}/bin/git.mjs" <命令> ...`。
面板（dsh 插件）每一条请求都会带上 `repo`，操作同一个仓库。

## 面板（dsh 插件）

- `dsh plugin --profile web add ./plugin` 安装后，侧栏出现「dsh-git」入口。
- 左栏版本树，右栏分支现场；底部提问框可用 `@分支` 引用多个分支，整棵树 + 分支现场 +
  问题会作为一段提示词交给 DSH 会话（同一仓库复用同一会话）。
- 后端由插件按需自动拉起（`dsh-git serve --port 7934 --no-open`）；面板走同源代理
  `/dsh-git/api/*`，不需要单独开 CORS。

## 服务与帮助

```bash
node "{{PROJECT_ROOT}}/bin/git.mjs" serve            # 默认端口 7934
node "{{PROJECT_ROOT}}/bin/git.mjs" routes           # CLI 与 HTTP 路由对照
node "{{PROJECT_ROOT}}/bin/git.mjs" health           # 健康检查
node "{{PROJECT_ROOT}}/bin/git.mjs" help             # L1 概览；help --all 看全表
```

`help` 与 `--help` 同义；`help <命令>` ≡ `<命令> --help`。`--json` 获取机器可读输出。

## 约束

- 操作本项目一律在项目根目录内调用本地 CLI；对别的仓库操作时 `--repo` 指到该仓库根
- 本 skill 只能在 dsh-git 项目根目录安装：非该目录会被安装钩子拒绝
- 命令、参数与 flag 的权威清单看 `routes --json`，不要凭记忆杜撰
- `tree.json` 不入库（已由 init 写进 `.gitignore`）；改拓扑只走 CLI/HTTP，不要手改
