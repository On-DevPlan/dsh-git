// dsh-git 的完整说明书：`nx-nx dsh-git init` 时原样写到执行目录的 guide.txt
//（同时 .gitignore 会过滤 guide.txt，它不进任何分支）。
//
// 改命令/行为时记得同步这里——它是阅读现场（人 + AI）唯一能直接看到的说明书。

export const GUIDE_TEXT = `nx-nx dsh-git 使用说明书
========================

一句话：用「场景名 + 版本号」的分支承载一个功能的版本（<场景>/v1、<场景>/v2…），
用本地 tree.json 记录版本之间的父子关系；切换沿依赖树逐跳走，完成一个版本（done）
后按拓扑自动流转到下一站。

适合两种用法：
  1. 阅读、拆解既有项目：按阶段沉淀到不同版本分支（v1 基础框架 → v2 补充，或并列场景）；
  2. 借助 AI 从零搭建新项目：一个功能一套自己的版本号，按树逐步演进。

命名模型（重要）
----------------
  - 分支名 = <场景>/v<版本>：场景 = 一个功能（如 magpie-plugin、aigroupchat）；
    每个场景有自己的一套版本号，从 v1 开始递增：v1、v2、v3、v4……（不是全局递增）。
    例：magpie-plugin/v1 → magpie-plugin/v2 → magpie-plugin/v3 → magpie-plugin/v4。
  - 根版本 v0 没有场景名（树根，全树唯一，仅含 .gitignore）。
  - 多个场景可以是并列版本（兄弟）：共享同一个父节点，如
    lab-index/v1 下并列 aigroupchat/v1、auth-cli/v1、curlx/v1 ……
  - 一个功能可以基于另一个功能的任意版本开发（常见是 v4）：在 featureA/v4 上直接
    \`nx-nx dsh-git new featureB\` → 新场景 featureB 的 v1，父版本就是 featureA/v4；
    父子关系照常成立（跨场景的父子不做版本号数字约束）。


两条铁律
--------
1. 切换路径铁律：任意两次分支切换都沿依赖树逐跳进行，每一跳只走到当前节点的父节点
   或子节点。兄弟之间没有直接边，必须经父节点中转
   （curlx/v1 → lab-index/v1 → dag/v1）。逐跳切换都由同一个内部出口
   checkoutAlongPath 执行并记日志。
2. 元数据不入库铁律：tree.json、tree.json.bak、.dsh-git/ 一律被 .gitignore 忽略，
   任何命令都不会把它们 git add。doctor 会专项检查 tree.json 有没有被误提交。


文件与目录
----------
  仓库根/
    .gitignore        必须包含 tree.json、tree.json.bak、.dsh-git/、guide.txt
    tree.json         依赖树（本地元数据，不入库）
    tree.json.bak     上一次写入前的 tree.json（每次写主文件前留一份）
    .dsh-git/
      config.json     本地配置：{ branchPrefix, versionScheme, remoteName }
      history.log     切换与状态变更审计日志（本地、被忽略）
    guide.txt         本说明书（init 时写出，被 .gitignore 忽略）

  ~/.dsh-git/<repo-id>/tree.json
    仓库外快照。每次写完 tree.json 同步刷新一份，抵御 git clean -fdx 误删。
    （设置环境变量 NX_READ_V_HOME 可改这个根目录，测试用。）

tree.json 缺失时，任何命令按顺序自动恢复并提示：
  ./tree.json → ./tree.json.bak → ~/.dsh-git/<repo-id>/tree.json。
tree.json 损坏（非法 JSON）时拒绝写操作，用 \`nx-nx dsh-git doctor --fix\` 从备份/快照恢复，
或用 \`nx-nx dsh-git import <file>\` 导入。


快速开始（标准 SOP）
--------------------
  1. nx-nx dsh-git init
       建根版本 v0（分支里只有 .gitignore）、tree.json、guide.txt、本地配置。
  2. nx-nx dsh-git new lab-index/v1 --parent v0 --title "lab 索引"
       （或只写场景名：nx-nx dsh-git new lab-index --parent v0 —— 该场景还没有版本，自动取 v1）
  3. 在 lab-index/v1 里工作（写索引 / 搭建 / 提交），随时：
       nx-nx dsh-git status
       nx-nx dsh-git tree
  4. 从索引并列分出别的场景（父版本默认=当前版本）：
       nx-nx dsh-git new curlx --title "curl 壳层"        → 建 curlx/v1，父=lab-index/v1
       nx-nx dsh-git new dag --title "DAG 工作流"         → 建 dag/v1，父=lab-index/v1（兄弟）
  5. 同一场景继续递增：在当前 curlx/v1 上
       nx-nx dsh-git new curlx --title "curl 壳层 v2"     → 自动取 curlx/v2
  6. 跨功能基座：在 featureA/v4 上
       nx-nx dsh-git new featureB                        → 建 featureB/v1，父=featureA/v4
  7. nx-nx dsh-git done
       完成当前版本 → 自动判断下一站 → 沿树逐跳切过去。
       例：v1 done 时下一个 active 兄弟是 v2 →
         → checkout 父版本
         → checkout 下一个兄弟
  8. 临时对照：nx-nx dsh-git back 回父版本；看完 nx-nx dsh-git switch <场景>/<版本> 回去（同样经父节点）。
  9. 换机 / 协作：nx-nx dsh-git export --out tree-export.json / nx-nx dsh-git import <file>
 10. 周期体检：nx-nx dsh-git doctor；看拓扑：nx-nx dsh-git tree


命令参考
--------

■ nx-nx dsh-git init [--prefix <前缀>] [--scheme semver|integer|date] [--remote <远端名>]
  初始化 dsh-git（幂等；已初始化时只做校验并提示）。
  - 不是 Git 仓库会先 git init；
  - 建根分支 v0，内容仅 .gitignore（含 tree.json 等忽略项），提交并标记 done；
  - 在工作区写出 tree.json（被忽略，不进 git status）、guide.txt、.dsh-git/config.json；
  - 校验 .gitignore 包含 tree.json，缺了自动补写并提示。
  --prefix   分支名前缀，默认空（分支名就是 <场景>/v1）；例：--prefix ver/ → 分支 ver/magpie-plugin/v1
  --scheme   版本号规则：semver（默认，v1 / v1.2 / v1.2.3）、integer（v1）、date（v2026.12.27）
  --remote   远端名，默认 origin（给 --push 和 ahead/behind 用）

■ nx-nx dsh-git new <场景> | <版本> [--parent <ver> | --sibling-of <ver> | --from-current] [--title <text>]
                         [--no-checkout] [--push] [--from <目录>] [--message <text>]
  新建一个版本（active），从父分支切出新分支并更新 tree.json。
  <版本> 可以是两种写法：
    - 只写 <场景>（推荐）：自动取该场景的下一个版本号（已有 v1..v3 → v4；没有 → v1）。
    - 写 <场景>/v3：显式指定版本号（v 可省：<场景>/3）。
  版本号必须带场景名（不能写裸 v1，根版本 v0 除外）。
  --parent <ver>     以指定版本为父（必须存在、非 abandoned、分支已存在；可写根 v0）
  --sibling-of <ver> 以指定版本的父为父，创建并列版本（兄弟）——场景不同即不同功能的并列
  --from-current     默认：以当前分支对应的版本为父（当前在别的功能的 v4 上 → 跨功能父子）
  --title <text>     版本标题（展示用）
  --no-checkout      只建分支、写 tree.json，不切换
  --push             建好后 git push -u <remote> <分支>
  --from <目录>      把该目录的内容复制进新版本并提交（迁移既有目录：new + 拷贝 + commit
                     一步完成）。跳过 .git、node_modules 与 dsh-git 自己的本地元数据
                     （tree.json / tree.json.bak / .dsh-git / guide.txt / .gitignore，
                     不会破坏「元数据不入库」）；不能与 --no-checkout 同用。
  --message <text>   配合 --from 指定提交信息（默认：chore(dsh-git): 新建 <版本>（来自 <目录名>））
  校验：版本号格式（<场景>/vN）& 全局唯一；父节点存在且非 abandoned。
  切换：走 checkoutAlongPath（当前版本 → … → 父版本 → 新版本），不直接横跳。

■ nx-nx dsh-git switch [<version>] [--parent | --next | --prev] [--force] [--direct]
  切到目标版本。版本号、--parent、--next、--prev 四选一。
  <version> 写 <场景>/v3 精确指定；只写 <场景> 跳该场景最新版本。
  --parent       切到父版本（= dsh-git back）
  --next         切到下一个兄弟版本（父节点 children 里排在当前之后的）
  --prev         切到上一个兄弟版本
  --force        工作区有已跟踪文件的改动时自动 git stash（否则拒绝并提示）
  --direct       逃生阀：跳过逐跳路径直接 git checkout（需显式给出，日志打警告），仅供排障
  行为：
  - 切换前检查工作区干净（tree.json 等被忽略文件不计入脏判定）；
  - 逐跳执行并打印每一跳：→ checkout <分支名>；
  - 目标状态是 planned 时提示先 dsh-git new 建分支；
  - 切换后打印：版本标题、父/子列表、状态、最近提交；
  - 处于 rebase / merge / detached HEAD 时拒绝（status 除外）。

■ nx-nx dsh-git done [--commit] [--message <text>] [--require-clean] [--spawn-next]
  完成当前版本（当前分支对应的版本必须是 active）。
  --commit         工作区有改动时自动 git add -A + git commit（默认消息：chore(dsh-git): 完成 <版本>）
  --message <text> 配合 --commit 指定提交信息
  --require-clean  连未跟踪文件也不允许存在（否则只把已跟踪文件的改动算「脏」）
  --spawn-next     下一站只有 planned 节点时，自动建分支并进入
  流转规则（完成后去哪）：
    ① 有 active 子节点         → 版本号最小的子节点               （当前 → 子）
    ② 只有 planned 子节点      → 提示；--spawn-next 时创建并进入  （当前 → 子）
    ③ 无子节点，父节点有 active 兄弟 → 父节点里版本号最小的未完成兄弟 （当前 → 父 → 兄弟）
    ④ 父节点只有 planned 兄弟   → 提示；--spawn-next 时创建并进入  （当前 → 父 → 兄弟）
    ⑤ 回溯到根仍没有           → 回到根 v0，提示全树完成          （当前 → … → v0）
  逐跳切换每一跳打印一行：→ checkout <分支名>。
  落盘 tree.json（含 .bak 与外部快照），记录 completedAt 与 commit（当前分支 HEAD）。
  提醒（不影响 done 成功，输出带 ⚠）：
    - 空版本：分支 HEAD 还等于 new 时记下的 baseCommit（分支上没有任何新提交）；
    - 版本对不上：分支上的提交信息提到了同场景的另一个版本，例：在 x/v3 分支上
      却有 "feat(x/v4): …" —— 多半是忘了先 nx-nx dsh-git new x。
  tree.json 里的节点会记 baseCommit（new 时父分支 HEAD）和 commit（done 时 HEAD，
  旧节点没有这两个字段也能用，缺失时按父分支 HEAD 兜底）。

■ nx-nx dsh-git back [--force]
  手动回退到父版本，不改状态。等价 dsh-git switch --parent。当前是根版本时报错。

■ nx-nx dsh-git next
  按 done 的算法预览下一站与将执行的切换路径，不改状态、不切换。
  输出与真正 done 的路径一致（planned 未创建时为原地，备注需先建分支）。

■ nx-nx dsh-git tree [--status <planned|active|done|abandoned>]
  终端树状图：状态 [done] / [active] / [planned] / [abandoned]、← 当前、版本标题。
    v0  [done] 空项目骨架
    ├── lab-index/v1  [done]  lab 索引
    │   ├── aigroupchat/v1  [done]  多 Agent 群聊
    │   └── curlx/v1  [active] ← 当前  curl 壳层
    └── magpie-plugin/v1  [done]  1/4 骨架
        └── magpie-plugin/v2  [done]  2/4 生命周期
            └── magpie-plugin/v3  [planned]  3/4 配置
  --status <s>  只看某个状态的节点（保留祖先做结构上下文）。
  --json        输出原始拓扑（含 current 字段）。

■ nx-nx dsh-git status
  当前分支与版本、父/子/兄弟、工作区脏净、与远端 ahead/behind、
  tree.json 是否存在及来源（main / .bak / 外部快照）、拓扑告警、建议命令。
  rebase / merge / detached HEAD 下也能用（只有它不受限）。

■ nx-nx dsh-git export [--out <file>]
  导出 tree.json。
  - 不给 --out：把 tree.json 原文打印到 stdout（可直接重定向保存）；
  - 给 --out：写到指定文件；
  - --json：返回 { ok, out, tree, nodes }。

■ nx-nx dsh-git import <file> [--merge] [--yes]
  导入拓扑文件。
  - 默认整体替换（先备份当前 tree.json 到 .bak，再写主文件 + 外部快照）；
  - --merge 按节点合并：新节点加入、相同节点保留、不同节点以 updatedAt 较新者为准；
    有冲突且没给 --yes 时会列出冲突清单并拒绝写入；
  - 导入后请跑 dsh-git doctor 看分支是否齐全。

■ nx-nx dsh-git doctor [--fix]
  一致性体检，返回问题清单（不会改任何业务文件）：
  - 树里 active/done 节点是否都有对应分支；是否存在树外版本分支；
  - 父节点是否存在、是否成环、根是否唯一、版本号排序是否合规、schema 是否合法；
  - tree.json 是否被误纳入版本控制（git ls-files tree.json 有输出 → 报错并给修复指引
    \`git rm --cached tree.json\`）；
  - .gitignore 是否包含 tree.json 等忽略项；
  - 主文件与 .bak、外部快照是否一致。
  --fix 可自动修：从 .bak/快照恢复缺失或损坏的 tree.json、补 .gitignore、刷新外部快照、
  对被跟踪的 tree.json 执行 git rm --cached（不会自动 commit）。
  有 error 时结果 ok=false（JSON 里可看 issues），不影响退出码 0 的「报告」语义。

■ nx-nx dsh-git abandon <version> --yes
  标记放弃（abandoned），保留分支与记录，不物理删除。需 --yes 二次确认。
  根版本不能放弃；已 done 的不能放弃；已 abandoned 的幂等返回 skipped。


版本状态与流转
--------------
  planned ──(dsh-git new)──▶ active ──(dsh-git done)──▶ done
                              │
                              └──(dsh-git abandon)──▶ abandoned

tree.json 示例
--------------
{
  "schemaVersion": 1,
  "root": "v0",
  "branchPrefix": "",
  "versionScheme": "semver",
  "updatedAt": "2026-12-27T10:00:00.000Z",
  "nodes": {
    "v0":            { "parent": null, "children": ["lab-index/v1", "magpie-plugin/v1"], "status": "done", "title": "空项目骨架" },
    "lab-index/v1":  { "parent": "v0", "children": ["aigroupchat/v1", "curlx/v1"], "status": "done", "title": "lab 索引" },
    "aigroupchat/v1":{ "parent": "lab-index/v1", "children": [], "status": "done", "title": "多 Agent 群聊" },
    "curlx/v1":      { "parent": "lab-index/v1", "children": [], "status": "active", "title": "curl 壳层" },
    "magpie-plugin/v1": { "parent": "v0", "children": ["magpie-plugin/v2"], "status": "done", "title": "1/4 骨架" },
    "magpie-plugin/v2": { "parent": "magpie-plugin/v1", "children": [], "status": "planned", "title": "2/4 生命周期" }
  }
}

字段约束：
  - 节点 key：根是 v0；其余一律 <场景>/v<版本>（场景名由字母、数字、._- 组成，以字母/数字开头）；
  - status：planned（已登记、分支未建）/ active（分支已建、开发中）/ done（已完成）/ abandoned（放弃）；
  - children 顺序即并列版本的推荐推进顺序：先按场景名、同场景按版本号升序；
  - 同一场景内子版本号必须大于父版本号；跨场景父子（基于另一个功能的 v4 开发）不做数字约束；
  - 根节点 v0 有且仅有一个，parent 为 null；其余节点有且仅有一个父节点；不允许成环、孤儿。


异常与恢复
----------
  - tree.json 被删：下一条命令自动从 tree.json.bak 或外部快照恢复并提示；
  - tree.json 损坏（非法 JSON）：写操作拒绝，提示 nx-nx dsh-git doctor --fix 或 import；
  - tree.json 被误提交：doctor 报错 → git rm --cached tree.json（并确认 .gitignore 有 tree.json）；
  - 处于 rebase / merge / detached HEAD：除 status 外一律拒绝；
  - 逐跳切换中途失败（如工作区变脏）：停在中间节点并报告当前位置，不回滚；修复后重试；
  - 工作区脏时 switch 拒绝并给出可操作提示（--force 自动 stash 或手动提交）；
  - 目标版本是 planned：提示先用 dsh-git new 建分支。


--json 与退出码（给脚本 / AI 用）
---------------------------------
  - 所有命令都支持 --json：输出稳定字段的 JSON 对象（ok 字段 + 各自的结果字段）；
  - 错误走 stderr（--json 下 stdout 为 { ok:false, error, code }），退出码非 0；
  - 业务结果（例如 doctor 发现问题、switch 被 --force stash 了修改）退出码为 0；
  - 每轮开工建议先 \`nx-nx dsh-git status --json\` 与 \`nx-nx dsh-git tree --json\` 看当前位置；
  - 完成后 \`nx-nx dsh-git done --json\`，看 next / path / finalBranch 确认去了哪；
  - 不确定下一站时先 \`nx-nx dsh-git next --json\`（不改状态）。


常用示例
--------
  nx-nx dsh-git init
  nx-nx dsh-git new lab-index --parent v0 --title "lab 索引"        # 自动 lab-index/v1
  nx-nx dsh-git new curlx --title "curl 壳层"                       # 自动 curlx/v1；父=当前 lab-index/v1
  nx-nx dsh-git new dag --title "DAG 工作流"                        # 自动 dag/v1；与 curlx/v1 并列
  nx-nx dsh-git switch curlx/v1
  nx-nx dsh-git new curlx --title "curl 壳层 v2"                    # 自动 curlx/v2（父=curlx/v1）
  nx-nx dsh-git done --commit --message "读完 curlx/v1"
  nx-nx dsh-git next
  nx-nx dsh-git tree
  nx-nx dsh-git status --json
  nx-nx dsh-git export --out tree-export.json
  nx-nx dsh-git import tree-export.json --merge
  nx-nx dsh-git doctor --fix
  nx-nx dsh-git abandon magpie-plugin/v3 --yes
`;
