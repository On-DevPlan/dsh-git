# Changelog

本文件记录对外可见的变更。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

- 新条目写在文件最上面；尚未发版的收进 [Unreleased]，发版时改成 `版本号 - 日期`（YYYY-MM-DD）
- 条目按 Added / Changed / Deprecated / Removed / Fixed / Security 分组，没有的组不写
- 只记对外可见的变更：CLI 命令行为、HTTP API、配置项、依赖与安全；内部重构不记

## [Unreleased]

### Added

- **面板目标仓库可切换**：顶栏那行路径就是当前仓库，点开可粘绝对路径切换；选择记在
  localStorage，刷新后仍生效。`@分支` 提问、切/完成版本、DSH 会话的 cwd 全部跟着它走。
- **未初始化的仓库给引导不出错**：目标目录没有 `tree.json` 时，右栏给出「这个目录还没有
  版本树」卡片与三个动作——「初始化这个仓库」（幂等建 v0）/「换个仓库」/「重试」。
- **本地开发链路（改完立刻是本机在用的那份）**：`pnpm run link:local` 把 PATH 上现成的
  `dsh-git` 启动器原地覆盖成转发到本仓库（PATH 一字不动，已开终端立即生效；
  `unlink:local` 按备份还原）；`pnpm run build` 结束后自动跑 `link-local --auto` 与
  `enable-dsh --auto`，构建产物即本机正在用的那份，两个钩子只维护已有落点、失败只告警不挡构建。
- **`pnpm run enable:dsh`**：一条命令把 `plugin/` 装进 dsh profile 并自检——dsh 版本对
  `engines.dsh` → profile 不存在按 web 模板建 → `dsh plugin add -w plugin/`（已 link 则跳过）→
  `--dump-config` 恰好一条 `- id: dsh-git` → 查 `dist/index.js` 与 PATH 上的 CLI。
  支持 `--profile` / `--dsh-home` / `--dry-run` / `--auto`，复跑幂等。
- **发布就绪**：两个包补齐 `repository` / `homepage` / `bugs` / `license` / `keywords` /
  `publishConfig`，根包 `files` 带上 README 与 CHANGELOG；新增 README（安装、使用、
  本地开发、发布说明）。仍不自动发版：无 CI 发布工作流，`version` 由维护者手动 bump。
- **启用脚本测试**：`tests/unit/enable-dsh.test.mjs` —— dry-run 不落盘、`--auto` 的三条
  跳过路径确实不调 dsh（假 dsh 打标记）、半成品 profile 不改 package.json、临时 profile
  真启用后复跑幂等。
- **version 模块（分支即版本）**：`init / new / switch / back / next / done / status / tree / show /
  doctor / export / import / abandon` 共 13 条 action，CLI 与 HTTP 同源；
  `tree` 给整棵树 + 每个版本的 git 摘要，`show <版本>` 只读加载单个分支现场（不切工作区）。
  本地元数据目录 `.dsh-git/`、快照根 `~/.dsh-git/snapshots`（`DSH_GIT_HOME` 可覆写），
  每条命令支持 `--repo <仓库路径>`。
- **dsh 插件（`plugin/`）**：DeepSeek Harness 0.4.x 原生插件——Host 半边（`/dsh-git/info`、
  同源代理 `/dsh-git/api/*`、按需自动拉起后端并随生命周期回收）与浏览器半边（`main`/`sidebar`
  注入点：版本树 + 分支现场 + 支持 `@分支` 的提问框，走 dsh 会话链路）。
- **dsh-git skill**：`assets/dsh-git/SKILL.md` 补齐版本树命令与 dsh 插件用法。
- **action 层泛型化**：action 类继承 `ActionBase<typeof input>`，handler 统一
  `override run(ctx: ActionInput<this['_input']>)`——入参类型由基类泛型推导
  （不再手写 `z.output`），出参由实现推断（实现即契约）。
- **契约内联**：每条 action 的 zod schema 收进自己的文件；删除模块级 `schemas.ts`。
- **字段级描述**：每个输入字段可带 `.describe()`，命令帮助的「参数:」段逐字段
  渲染含义；缺描述在测试期即红。
- **OpenAPI 文档**：`GET /api/api-docs`（CLI `api doc`）从 action 声明自动生成
  OpenAPI 3.1；面板新增「API 文档」页，Swagger UI 不可达时降级为内置渲染。
- **变更通知**：数据写入即推送通知——`GET /api/events`（SSE，别名 `watch`；
  CLI 等价 NDJSON），面板据此自动刷新。
- **跨域支持**：标准 CORS 头与 OPTIONS 预检；`serve --allow-origin <来源>` 收紧来源。
- **命令行别名**：一条命令支持多个路径（如 `events` 与 `watch`），帮助里列出别名。
- **行数门禁**：`pnpm check:lines` —— ≤600 干净 / 601-800 必须登记 / >800 严禁。
- **插件端到端测试**：`pnpm run test:e2e` —— 真实 dsh 0.4 Web + 无头 Chrome + 本地假模型，
  全程隔离（临时 `DSH_HOME` / `DSH_GIT_HOME` / 临时仓库 / 随机端口），断言版本树渲染、点树行
  只读加载分支、`@` 多分支提问的提示词内容、同一仓库复用同一会话、切/完成版本真正改到后端。
- **三级 help**：`help` 与 `--help` 同义，按「概览 → 模块 → 单条」逐层披露；
  `help <模块>` / `<模块> --help` / `help <命令>` / `<命令> --help` 落到同一份渲染，
  `help --all` 保留全表供 grep。单条详情逐字段展开 `.describe()` 的说明。
- 初始骨架：TypeScript 版骨架，自带编译期类型安全系统（由 nx-nx 的 `server-cli-web` 模板生成）。
- 前端真实路由树：`src/web/frontend/routes/<名>.ts` 一页一份路由声明 + `pages/<名>/index.tsx` 页面本体，路由由 `import.meta.glob` 自动发现；加页面不需要改任何全局文件。
- 可插拔布局壳：`app/shells/` 下每个壳是一个文件，`app/layouts.ts` 加一行即可；出厂只登记左侧栏壳（默认），页面 `route.ts` 用 `layout` 字段选择别的壳。特殊版式不再需要重写面板。
- 页面级错误边界与加载态：页面崩溃只影响内容区，导航仍可用。
- 路由声明支持带参路径（`path: '/x/:id'`）与「不写 `nav` 就不进导航」的详情页约定。

### Changed

- **插件默认目标仓库改为「跟着 dsh 启动目录」**：以前固定取插件自己所在的仓库，于是在
  任何别的仓库里起 `dsh web` 都读到 NOT_FOUND（go-read 就是这么复现的）。现在的顺序是
  「显式配置 → 启动目录（含 tree.json 优先）→ 插件自带仓库」，`/dsh-git/info` 多回
  `repoSource` 与 `repoOptions`。
- **面板样式改用宿主主题 token**：原先引用的 `--dsw-alias-accent` / `--dsw-alias-bg-layer` /
  `--dsw-alias-success` 等名字在 dsh 里并不存在，于是回退到写死的浅色值，深色主题下整块发白。
  现在全部改用真实存在的 `--dsw-alias-*`（bg-base / bg-layer-1 / border-l3 / label-* /
  state-* / button-primary-fill / radius-* / ds-font-family-code），尺寸对齐宿主列表页
  （行高 34、字号 13、圆角 12、控件高 28）。
- **行数门禁加「结构性豁免」名单**：`plugin/lib/client.js` 是 dsh 客户端的单文件模块表
  （一次 eval 一个 factory，没有 import，拆开要引打包器），门禁按名单跳过并在**输出里逐个
  列出来**，登记表仍保持空表；eslint 侧同步豁免 max-lines。
- **包名改为 scope 形式并发到 npm**：根包 `dsh-git` → `@flowot/dsh-git`，插件包
  `dsh-git-plugin` → `@flowot/dsh-git-plugin`（不带 scope 的两个名字已被第三方占用）。
  同步改了 `plugin/cordis.patch.yml` 的 `name:` 与 `plugin/lib/client.js` 的模块 id
  ——dsh 按包名物化客户端模块，漏改就静默没有侧栏入口。**命令名仍是 `dsh-git` 不变。**
- 纯 CLI 命令的路由声明改为显式 `http: null`；不写（缺省）在装载期报错。
- 页面不再登记在后端：删除 `core/views.ts`、`web/frontend/registry.ts` 与三方对账测试；页面清单的唯一来源是 `routes/*.ts`。
- `GET /api/settings` 不再返回 `views`；`setting` 只保存「怎么摆」（分组 / 隐藏 / 顺序），不再校验页面 id 是否存在。
- `src/modules/` 变为纯 Node 侧（不再含 `view.tsx` / `navManager.tsx`），前端页面整体迁到 `src/web/frontend/{routes,pages}/`。
- eslint 分层规则改为**目录级**（`src/web/**` 禁 `node:*`、禁值导入 Node 侧），新增页面/模块不再需要改 lint 配置；模块互不依赖改由 `tests/unit/layering.test.mjs` 解析真实路径判定。
- `kv` / `json` 类型 flag 的入参不再只收字符串，typed client 因此可以完整覆盖 `setting.set`。
- 导航摆法只存后端 settings：页面不再往 store / localStorage 里塞导航或筛选状态；只有壳的展示偏好（侧栏宽度、收起、分组折叠）留在 localStorage。
- 跨域策略不再按 Origin 主机名拒绝写请求：改用标准 CORS 头 + 预检，避免走内网
  穿透访问自己面板时被误判跨站。**安全边界**：面板只绑 127.0.0.1，暴露到公网时
  真正的边界是隧道自身的访问控制。

### Removed

- 顶栏壳（`app/shells/app-shell/`）：出厂没有任何路由挂到它下面，属于不可达代码；
  出厂只登记左侧栏壳。新增版式仍是「加壳目录 + `app/layouts.ts` 一行 + route 写 `layout`」。

### Fixed

- 插件浏览器半边在 dsh 里根本不加载：bundle 的模块 id 写的是 `dsh-git`，而 dsh 客户端按**包名**
  （`dsh-git-plugin`）物化模块，于是 `apply` 永远不被调用、侧栏没有入口。模块 id 改回包名。
- 面板切版本/点树行与首屏加载竞态：先发出的 `show` 响应晚到会盖掉用户后来点的版本，右栏
  停在旧版本。选中改成同步 ref（`select`）+ 响应落屏前比对，只画仍是当前选中项的那份。
- 面板开着时 Ctrl+C 退不掉：`server.close()` 会等已有连接自行断开，而面板常驻的
  SSE 长连不会自断，回调永远等不到。关停改为先 `closeAllConnections()` 再等 close
  （`runtime/server.ts#shutdownServer`），并补了「有活跃 SSE 时关停必须及时结束」的回归测试。
