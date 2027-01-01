---
name: dev-git
description: dsh-git 的开发者 skill（项目级，.claude/skills/dev-git）——修改 dsh-git 的 TypeScript 源码、加 action/模块、调 CLI 与 HTTP 接口、排障、跑测试与发版时使用。触发词：开发 dsh-git、改 TS 代码、加 action、加模块、类型错误、排障、pnpm test、发版。运行面使用（启动服务、执行 CLI）请用主 skill `dsh-git`；本 skill 只管"改这个项目本身"。
---

# dev-git — dsh-git 开发者指南

**代码是唯一真相**：本 skill 的路径与命令以仓库当前代码为准；改完代码后同步更新对应 ref。

## 路由（先看这里）

主文档只做路由，场景细节一律放 `references/`。新增主题时：先建
`references/<A|B|C><两位序号>-<主题>.md`，再在下面表格加一行。

| 代号 | 干什么时读 | 一句话 |
| --- | --- | --- |
| `A02` | 加 action / 改 action 契约 | 一条 action 一个文件：内联 zod 契约 + `ActionBase<typeof input>` + `override run(ctx: ActionInput<this['_input']>)` |

## 序列约定

- **A 序列 = 关键操作流程**：拿命令照抄就能干（开发、测试、构建、发布、排障）
- **B 序列 = 关键设计与代码**：为什么这样设计、边界在哪、改哪里会牵动谁
- **C 序列 = 验证与发布**：改完怎么证明没坏、怎么构建与发版

## 项目事实（改代码前先确认）

- 架构：一条 action 同时派生 CLI 命令与 HTTP 路由；接口能做的，CLI 都能做（本项目生成时关掉了前端）
- **action 单一声明通道：@action 装饰器（zod schema 即契约）**：一条 action 一个文件
  `actions/<名>.ts`——类继承 `ActionBase<typeof input>`，**契约（zod schema）内联在
  本文件**，方法统一 `override async run(ctx: ActionInput<this['_input']>)`：
  入参类型由基类泛型推导（不手写 `z.output`），出参由实现推断（**实现即契约**）。
  **IoC 自动注册**：依赖经容器取（`this.deps.get<JsonStore>('store')`），
  action 类清单由 `pnpm gen:actions` 扫 `actions/` 目录生成，模块 `index.ts` 不手工
  列举——**加一条 action = 新建一个文件 + 跑一次 `pnpm gen`，index.ts 零改动**。
  `pnpm gen:api` 不适用于本项目（生成时关掉了前端）。
  装载期自检：`:param ⊆ args`、http 两态（缺省 undefined 即报错，纯 CLI 写 `http: null`）。

- **每个输入字段必须带 `.describe()`**：字段描述同时喂 help 的「参数:」段、
  cli-tree 的字段说明、OpenAPI/Swagger 的参数 description、以及未来的 MCP
  inputSchema。漏写 → `tests/unit/field-descriptions.test.mjs` 当场红。
  **字段描述纪律 = MCP 通道的前置基础设施**。
- 命令（项目根执行）：
  - `pnpm dev` —— 后端 tsx 直跑源码，改码即生效（没有前端，不起 vite）
  - `pnpm typecheck` —— 只跑类型检查
  - `pnpm test` —— 行数门禁 + lint（字符数限制）+ typecheck + build + smoke + unit
  - `pnpm check:lines` —— 单文件行数门禁（≤600 干净 / 601-800 必须登记 /
    >800 严禁；登记在 `scripts/line-lint-registry.json`，只许降不许升）
  - `pnpm start` —— 构建并启动服务
  - `pnpm run link:local` —— 把 PATH 上现成的 `dsh-git` 启动器覆盖成转发到本仓库
    （PATH 不动、已开终端立即生效；`unlink:local` 按备份还原）
  - `pnpm run enable:dsh` —— 把 `plugin/` link 进 dsh profile 并自检（`--dry-run` /
    `--auto` / `--profile` / `--dsh-home`）：engines.dsh → 建 profile → add →
    `--dump-config` 恰好一条 `- id: dsh-git` → 查 dist 与 PATH 上的 CLI
  - `pnpm run build` 末尾自动跑 `link-local --auto` + `enable-dsh --auto`：**本机在用
    的那份始终是刚构建的产物**；两个钩子只维护已有落点，失败只告警、不挡构建与 CI
- 代码地图（**前后端是两条目录线，不是同一个模块目录里的两半**）：
  - `src/runtime/` —— CLI / HTTP / 路由注册与参数校验；`types/` 是 action 与模块的类型契约
  - `src/core/` —— 存储（JsonStore 类）、路径、端口等通用能力（Node 侧）
  - `src/modules/<域>/` —— **后端**业务模块：
    `actions/<名>.ts`（**一条 action 一个文件**：@action 声明 + zod 契约 + 实现同文件，
    类继承 `ActionBase<typeof input>`）、`actions/_manifest.generated.ts`（codegen 收进
    本目录所有 action 类）、`index.ts`（只做装配）。
    **不包含任何 tsx**
  - `assets/dsh-git/` —— 随包分发的使用 skill（面向"用本项目"，不是"改本项目"）
  - `tests/` —— smoke 与 unit（action 注册表、字段描述、CORS、存储、端口等后端用例）

## 约束


- **serve 端用类组织（OOP）**：action 类继承 `ActionBase`，依赖经 IoC 容器取
  （`this.deps.get('store')`），模块 index.ts 只做装配；无状态的纯函数保持模块级。
  action 装配层保持 @action 声明式——那是类型系统的基础，不要类化。
- 新增 action 必须同时声明 `cli` 与 `http`；确属纯 CLI（serve / help / version 这类）
  要显式写 `http: null`——**不写（undefined）会在装载期报错**（两态纪律：
  「有意不给面板入口」与「忘了写」在启动瞬间必须分得开）
- **别名**：一条命令要多个路径时写 `cli: [['events'], ['watch']]`（数组的数组）；
  usage/help 只用第一条主路径，别名在 `help <命令>` 的「别名:」行列出
- **尾部收参**：`restArg: '<字段名>'` 把剩余位置参数整组收进该字段
  （schema 里应是 `z.array(...)`），usage 渲染 `<字段名...>`
- **SSE 类动作**：`stream: true` 时 HTTP 侧把 req/res/url 经 `input.__raw` 透传、
  action 自己接管响应；CLI 侧同一条 run 按 `meta.transport` 分流（见 `platform/live.ts`）
- **变更通知标准**：store 写入即 `publish(topic)`（`core/events.ts`），订阅方经
  `/api/events`（SSE）收到后自行刷新——通知**不带业务 payload**。
  注意边界：总线是**进程内**的，CLI 写 store 时常驻的 serve 进程收不到通知
- **跨域**：默认放行全部；收紧用 `serve --allow-origin <来源>`。服务只绑 127.0.0.1，
  暴露到公网时真正的边界是隧道自身的访问控制
- 类型契约优先改 `src/runtime/types/`，再改实现；不要让实现反推类型
- 动 CLI/HTTP 契约时同步 `tests/`，并确认 `routes` 输出一致
- 与主 skill `dsh-git` 分工：`dsh-git` 管运行面，`dev-git` 管开发面
