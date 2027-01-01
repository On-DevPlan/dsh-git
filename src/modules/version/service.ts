// dsh-git 的写操作：init / new / switch / done / back / next / abandon。
//
// 所有会切分支、改 tree.json 的动作都在这里；逐跳切换只有一个出口
// checkoutAlongPath（每个 hop 都校验「是父或子」并记日志）。
// 读操作（tree / status / export / import / doctor）在 ops.ts 与 doctor.ts。
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { badInput, blocked, conflict, external, notFound } from '../../core/errors/index.js';
import {
  checkoutAlongPath,
  ensureCleanForSwitch,
  guardOperable,
  restoredOf,
  versionAtBranch,
  type Restored,
} from './flow.js';
import * as git from './git.js';
import { GUIDE_TEXT } from './guide.js';
import { copyDirInto } from './import-dir.js';
import * as treeLib from './tree.js';
import {
  CONFIG_FILE,
  GUIDE_FILE,
  SCHEMES,
  TREE_FILE,
  type Hop,
  type NextPlan,
  type TreeFile,
  type VersionScheme,
  type VersionStatus,
} from './types.js';

export { done, type DoneOptions, type DoneResult } from './done.js';

// ---- init ----

export interface InitOptions {
  prefix?: string;
  scheme?: VersionScheme;
  remote?: string;
}

export interface InitResult {
  ok: true;
  already: boolean;
  root: string;
  branch: string;
  version: string;
  treePath: string;
  guidePath: string;
  configPath: string;
  gitignoreUpdated: boolean;
  createdBranch: boolean;
  warnings: string[];
}

/** 初始化：建根版本 v0（仅 .gitignore）、tree.json、guide.txt、本地配置。幂等。 */
export async function init(opts: InitOptions = {}, cwd = process.cwd()): Promise<InitResult> {
  const scheme = (opts.scheme ?? 'semver') as VersionScheme;
  if (!SCHEMES.includes(scheme)) throw badInput(`--scheme 只能是 ${SCHEMES.join(' | ')}`);
  const prefix = opts.prefix ?? '';
  if (/[\s\\~^:?*[]/.test(prefix) || prefix.includes('..')) {
    throw badInput(`--prefix 含非法字符（空格或 git 分支不允许的字符）: ${prefix}`);
  }
  const remoteName = opts.remote ?? 'origin';
  const warnings: string[] = [];

  if (!(await git.isGitRepo(cwd))) await git.gitInit(cwd);
  // 嵌在别的仓库里时 git 会解析到外层仓库：此时建根分支 / 切孤儿分支动的是别人的仓库。
  // 面板会把用户给的 `repo` 路径原样传进来（可能是子目录），所以这道闸必须在。
  const top = await git.topLevel(cwd);
  if (top && resolve(top) !== resolve(cwd)) {
    throw badInput(
      `${cwd} 不是仓库根（它在外层仓库 ${top} 里）。dsh-git 的 tree.json 必须落在仓库根，` +
        `请把 --repo 指到仓库根，或先在那里 git init。`,
    );
  }

  const root = 'v0';
  const rootBranch = treeLib.branchName(prefix, root);
  const treePath = join(cwd, TREE_FILE);
  const guidePath = join(cwd, GUIDE_FILE);
  const configPath = join(treeLib.localDir(cwd), CONFIG_FILE);

  const ig = treeLib.ensureGitignore(cwd);
  writeFileSync(guidePath, GUIDE_TEXT, 'utf8');

  const raw = treeLib.readTreeRaw(cwd);
  const v0Exists = await git.branchExists(cwd, rootBranch);

  // 幂等：树在、根分支也在 → 只做校验与补齐（配置/主文件/备份）
  if (raw.state === 'ok' && raw.tree && v0Exists) {
    const loaded = treeLib.loadTree(cwd);
    if (!existsSync(configPath)) {
      treeLib.writeConfig(cwd, {
        branchPrefix: loaded.tree.branchPrefix,
        versionScheme: loaded.tree.versionScheme,
        remoteName,
      });
    }
    if (loaded.recovered) warnings.push(`tree.json 已从 ${loaded.source === 'bak' ? 'tree.json.bak' : '外部快照'} 恢复`);
    if (ig.updated) warnings.push('.gitignore 已自动补写 dsh-git 忽略项');
    return {
      ok: true,
      already: true,
      root,
      branch: rootBranch,
      version: root,
      treePath,
      guidePath,
      configPath,
      gitignoreUpdated: ig.updated,
      createdBranch: false,
      warnings,
    };
  }

  // 建根分支（只含 .gitignore）
  let createdBranch = false;
  if (!v0Exists) {
    const hadCommits = await git.hasAnyCommit(cwd);
    try {
      await git.checkoutOrphan(cwd, rootBranch);
    } catch (e) {
      throw external(`创建根分支 ${rootBranch} 失败: ${(e as Error).message}`);
    }
    if (hadCommits) {
      await git.unstageAll(cwd);
      warnings.push(
        '仓库原有提交：已切到孤儿分支 v0，原分支的已跟踪文件以未跟踪状态留在工作区（未删除）；其他分支保留。',
      );
    }
    await git.addPaths(cwd, ['.gitignore']);
    await git.commit(cwd, 'chore(dsh-git): 初始化根版本 v0（仅 .gitignore）');
    createdBranch = true;
  } else {
    warnings.push(`分支 ${rootBranch} 已存在，保留它不再重建。`);
  }

  const now = new Date().toISOString();
  const tree: TreeFile = {
    schemaVersion: 1,
    root,
    branchPrefix: prefix,
    versionScheme: scheme,
    updatedAt: now,
    nodes: {
      v0: { parent: null, children: [], status: 'done', title: '空项目骨架', completedAt: now },
    },
  };
  treeLib.saveTree(cwd, tree);
  treeLib.writeConfig(cwd, { branchPrefix: prefix, versionScheme: scheme, remoteName });
  treeLib.appendHistory(cwd, `init v0 (branch ${rootBranch})`);
  if (ig.updated) warnings.push('.gitignore 已自动补写 dsh-git 忽略项');

  return {
    ok: true,
    already: false,
    root,
    branch: rootBranch,
    version: root,
    treePath,
    guidePath,
    configPath,
    gitignoreUpdated: ig.updated,
    createdBranch,
    warnings,
  };
}

// ---- new ----

export interface NewOptions {
  version: string;
  parent?: string;
  siblingOf?: string;
  fromCurrent?: boolean;
  title?: string;
  noCheckout?: boolean;
  push?: boolean;
  /** 把该目录的内容复制进新版本并提交（迁移既有目录：new + 拷贝 + commit 一步完成）。 */
  from?: string;
  /** 配合 --from 指定提交信息。 */
  message?: string;
}

export interface NewResult {
  ok: true;
  version: string;
  branch: string;
  parent: string;
  title: string;
  status: 'active';
  siblings: string[];
  checkedOut: boolean;
  path: string[];
  hops: Hop[];
  pushed?: { remote: string; branch: string };
  imported?: { from: string; files: number; committed: boolean; message?: string };
  treeRestored?: Restored;
}

/** 新建版本：建分支（从父分支）、登记节点、沿树路径切过去；--from 时顺带导入目录内容并提交。 */
export async function newVersion(opts: NewOptions, cwd = process.cwd()): Promise<NewResult> {
  await guardOperable(cwd);
  const loaded = treeLib.loadTree(cwd);
  const tree = loaded.tree;

  const given = [opts.parent ? 'parent' : '', opts.siblingOf ? 'sibling-of' : '', opts.fromCurrent ? 'from-current' : '']
    .filter(Boolean);
  if (given.length > 1) {
    throw badInput(`--parent / --sibling-of / --from-current 最多给一个（收到 ${given.join(' + ')}）`);
  }

  let fromDir: string | undefined;
  if (opts.from) {
    if (opts.noCheckout) throw badInput('--from 要把内容导入新版本，不能和 --no-checkout 同时用');
    fromDir = resolve(cwd, opts.from);
    if (!existsSync(fromDir) || !statSync(fromDir).isDirectory()) {
      throw badInput(`--from 不是目录: ${fromDir}`);
    }
  }

  const rawVersion = String(opts.version ?? '').trim();
  let version: string;
  if (rawVersion.includes('/')) {
    version = treeLib.normalizeVersion(rawVersion, tree.versionScheme);
  } else if (/^v\d+(\.\d+)*$/i.test(rawVersion)) {
    throw badInput(
      `版本号 "${rawVersion}" 缺少场景名：分支名要带上场景名，应形如 <场景>/v1（例：magpie-plugin/v1）；根版本 v0 除外`,
    );
  } else if (treeLib.isScenarioName(rawVersion)) {
    // 只写场景名：自动取这套版本的下一个号（1234… 递增）
    version = treeLib.normalizeVersion(treeLib.nextVersionInScenario(tree, rawVersion), tree.versionScheme);
  } else {
    throw badInput(
      `版本号 "${rawVersion}" 要带场景名：<场景>/v1（例：magpie-plugin/v1），或者只写场景名 <场景> 自动取下一个版本号`,
    );
  }
  const existing = tree.nodes[version];
  if (existing) throw conflict(`版本 ${version} 已经存在（状态 ${existing.status}）`);
  const branch = treeLib.branchName(tree.branchPrefix, version);
  if (await git.branchExists(cwd, branch)) {
    throw conflict(`分支 ${branch} 已经存在，但不在依赖树里；请先清理它或换一个版本号`);
  }

  const curBranch = await git.currentBranch(cwd);
  const curVersion = versionAtBranch(tree, curBranch);

  let parentVersion: string;
  if (opts.siblingOf) {
    const sib = treeLib.normalizeTreeVersion(tree, opts.siblingOf);
    const sn = tree.nodes[sib];
    if (!sn) throw notFound(`--sibling-of 指向的版本 ${sib} 不存在`);
    if (sn.parent === null) throw badInput(`${sib} 是根版本，没有父版本，不能 --sibling-of`);
    parentVersion = sn.parent;
  } else if (opts.parent) {
    parentVersion = treeLib.normalizeTreeVersion(tree, opts.parent);
  } else {
    if (!curVersion) {
      throw blocked(
        `当前分支 ${curBranch ?? '(detached)'} 不在依赖树里，无法 --from-current；请用 --parent <版本> 指定父版本。`,
      );
    }
    parentVersion = curVersion;
  }

  const pn = tree.nodes[parentVersion];
  if (!pn) throw notFound(`父版本 ${parentVersion} 不存在`);
  if (pn.status === 'abandoned') throw blocked(`父版本 ${parentVersion} 已被放弃（abandoned），不能作为父节点`);
  if (pn.status === 'planned') {
    throw blocked(`父版本 ${parentVersion} 还是 planned（分支未建），先用 dsh-git new ${parentVersion} 建出它`);
  }
  const parentBranch = treeLib.branchName(tree.branchPrefix, parentVersion);
  if (!(await git.branchExists(cwd, parentBranch))) {
    throw blocked(`父版本 ${parentVersion} 的分支 ${parentBranch} 不存在；先恢复该分支（见 dsh-git doctor）`);
  }

  await git.createBranch(cwd, branch, parentBranch);
  const title = opts.title?.trim() ?? '';
  // baseCommit：建分支时父分支的 HEAD（= 新分支的起点）。done 时拿它比对 HEAD，
  // 提醒「这个版本的分支上还没有任何新提交」；也用作扫描分支提交信息的起点。
  const baseCommit = await git.revParse(cwd, parentBranch);
  tree.nodes[version] = {
    parent: parentVersion,
    children: [],
    status: 'active',
    title,
    ...(baseCommit ? { baseCommit } : {}),
  };
  pn.children.push(version);
  pn.children = treeLib.sortVersions(pn.children);
  treeLib.saveTree(cwd, tree);
  treeLib.appendHistory(cwd, `new ${version} (parent ${parentVersion}, branch ${branch})`);

  let path = [version];
  let hops: Hop[] = [];
  let checkedOut = false;
  if (!opts.noCheckout) {
    if (!curVersion && curBranch !== parentBranch) {
      // 当前分支不在树里：先到父版本，再沿父→子这一跳进新分支
      await git.checkout(cwd, parentBranch);
    }
    const from = curVersion ?? parentVersion;
    const res = await checkoutAlongPath(cwd, tree, from, version);
    path = res.path;
    hops = res.hops;
    checkedOut = true;
  }

  let imported: NewResult['imported'];
  if (fromDir) {
    const files = copyDirInto(fromDir, cwd);
    const dirty = await git.statusLines(cwd, true);
    let committed = false;
    let message: string | undefined;
    if (dirty.length) {
      await git.addAll(cwd);
      message = opts.message?.trim() || `chore(dsh-git): 新建 ${version}（来自 ${basename(fromDir)}）`;
      await git.commit(cwd, message);
      committed = true;
      treeLib.appendHistory(cwd, `import ${files} files into ${version} from ${basename(fromDir)}`);
    }
    imported = { from: fromDir, files, committed, message };
  }

  let pushed: { remote: string; branch: string } | undefined;
  if (opts.push) {
    const remoteName = treeLib.readConfig(cwd).remoteName;
    if (!(await git.remoteExists(cwd, remoteName))) {
      throw external(`没有名为 ${remoteName} 的远端，--push 失败（先 git remote add ${remoteName} <url>）`);
    }
    await git.push(cwd, remoteName, branch);
    pushed = { remote: remoteName, branch };
  }

  return {
    ok: true,
    version,
    branch,
    parent: parentVersion,
    title,
    status: 'active',
    siblings: pn.children.filter((c) => c !== version),
    checkedOut,
    path,
    hops,
    pushed,
    imported,
    treeRestored: restoredOf(loaded),
  };
}

// ---- switch / back ----

export interface SwitchOptions {
  version?: string;
  parent?: boolean;
  next?: boolean;
  prev?: boolean;
  force?: boolean;
  direct?: boolean;
}

export interface SwitchResult {
  ok: true;
  from: string | null;
  fromBranch: string | null;
  version: string;
  branch: string;
  title: string;
  status: VersionStatus;
  parent: string | null;
  children: string[];
  siblings: string[];
  path: string[];
  hops: Hop[];
  currentBranch: string;
  recentCommit: string | null;
  stashed: boolean;
  warning?: string;
  direct: boolean;
  back?: boolean;
  treeRestored?: Restored;
}

/** 切到目标版本：逐跳（checkoutAlongPath）或 --direct 逃生阀。 */
export async function switchVersion(opts: SwitchOptions, cwd = process.cwd()): Promise<SwitchResult> {
  if (opts.direct) {
    const op = await git.inProgressOp(cwd);
    if (op) throw blocked(`当前处于 ${op} 进行中，不能切换分支。先完成或中止 ${op}。`);
  } else {
    await guardOperable(cwd);
  }
  const loaded = treeLib.loadTree(cwd);
  const tree = loaded.tree;
  const curBranch = await git.currentBranch(cwd);
  const curVersion = versionAtBranch(tree, curBranch);

  const picks = [opts.version ? 'version' : '', opts.parent ? 'parent' : '', opts.next ? 'next' : '', opts.prev ? 'prev' : '']
    .filter(Boolean);
  if (picks.length !== 1) {
    throw badInput('switch 需要四选一: <version> 或 --parent / --next / --prev');
  }

  let target: string;
  if (opts.version) {
    const raw = String(opts.version).trim();
    if (!raw.includes('/') && !tree.nodes[raw] && treeLib.isScenarioName(raw)) {
      // 只给场景名：切到该场景最新版本
      const list = treeLib.versionsOfScenario(tree, raw);
      if (!list.length) {
        throw notFound(`没有场景 ${raw} 的版本。树里的版本: ${treeLib.sortVersions(Object.keys(tree.nodes)).join(', ')}`);
      }
      target = list[list.length - 1]!;
    } else {
      target = treeLib.normalizeTreeVersion(tree, raw);
    }
    const n = tree.nodes[target];
    if (!n) {
      throw notFound(`没有版本 ${target}。树里的版本: ${treeLib.sortVersions(Object.keys(tree.nodes)).join(', ')}`);
    }
    if (n.status === 'planned') {
      throw blocked(
        `目标 ${target} 状态是 planned（分支还没建），先用 \`dsh-git new ${target} --parent ${n.parent ?? '<父>'}\` 创建。`,
      );
    }
  } else {
    if (!curVersion) {
      throw blocked(
        `当前分支 ${curBranch ?? '(detached)'} 不在依赖树里，不能按 --${picks[0]} 简写切换；请给出明确的版本号。`,
      );
    }
    const node = tree.nodes[curVersion]!;
    if (opts.parent) {
      if (node.parent === null) throw badInput(`当前是根版本 ${tree.root}，没有父版本可去`);
      target = node.parent;
    } else {
      if (node.parent === null) throw badInput(`根版本 ${tree.root} 没有兄弟版本`);
      const sibs = treeLib.sortVersions(tree.nodes[node.parent]!.children);
      const idx = sibs.indexOf(curVersion);
      const t = opts.next ? sibs[idx + 1] : sibs[idx - 1];
      if (!t) {
        throw badInput(
          opts.next
            ? `没有下一个兄弟版本（当前 ${curVersion} 已是最后一个）`
            : `没有上一个兄弟版本（当前 ${curVersion} 已是第一个）`,
        );
      }
      target = t;
    }
    if (tree.nodes[target]?.status === 'planned') {
      throw blocked(`目标 ${target} 状态是 planned（分支还没建），先用 dsh-git new ${target} --parent ${tree.nodes[target]!.parent} 创建。`);
    }
  }

  const targetNode = tree.nodes[target]!;
  const branch = treeLib.branchName(tree.branchPrefix, target);
  if (!(await git.branchExists(cwd, branch))) {
    throw blocked(`目标版本 ${target} 的分支 ${branch} 不存在。跑 dsh-git doctor 看缺了哪些分支，或 dsh-git new 重建。`);
  }

  const { stashed } = await ensureCleanForSwitch(cwd, !!opts.force);

  let path: string[];
  let hops: Hop[] = [];
  let warning: string | undefined;
  if (opts.direct) {
    if (curBranch !== branch) {
      try {
        await git.checkout(cwd, branch);
      } catch (e) {
        throw external(`--direct 直接切换到 ${branch} 失败: ${(e as Error).message}`);
      }
    }
    path = curVersion ? treeLib.pathBetween(tree, curVersion, target) : [target];
    warning = `--direct 跳过逐跳规则: 直接从 ${curBranch ?? '(detached)'} 切到 ${branch}`;
    treeLib.appendHistory(cwd, `switch --direct ${curBranch ?? '?'} → ${branch}`);
  } else {
    if (!curVersion) {
      throw blocked(`当前分支 ${curBranch ?? '(detached)'} 不在依赖树里，不能逐跳切换；排障可加 --direct。`);
    }
    if (curVersion !== target) {
      const res = await checkoutAlongPath(cwd, tree, curVersion, target);
      path = res.path;
      hops = res.hops;
      treeLib.appendHistory(cwd, `switch ${curVersion} → ${target}`);
    } else {
      path = [target];
    }
  }

  const finalBranch = (await git.currentBranch(cwd)) ?? branch;
  const recentCommit = await git.recentCommit(cwd);
  return {
    ok: true,
    from: curVersion,
    fromBranch: curBranch,
    version: target,
    branch,
    title: targetNode.title ?? '',
    status: targetNode.status,
    parent: targetNode.parent,
    children: [...targetNode.children],
    siblings: treeLib.siblingsOf(tree, target),
    path,
    hops,
    currentBranch: finalBranch,
    recentCommit,
    stashed,
    warning,
    direct: !!opts.direct,
    treeRestored: restoredOf(loaded),
  };
}

/** 回退到父版本（不改状态）。等价 switch --parent。 */
export async function back(opts: { force?: boolean } = {}, cwd = process.cwd()): Promise<SwitchResult> {
  const r = await switchVersion({ parent: true, force: opts.force }, cwd);
  return { ...r, back: true };
}

// ---- next ----

export interface NextResult {
  ok: true;
  from: string;
  kind: NextPlan['kind'];
  target: string;
  path: string[];
  hops: Hop[];
  planned?: string[];
  via?: string;
  complete: boolean;
  executable: boolean;
  notice: string;
  treeRestored?: Restored;
}

/** 按 done 的算法预览下一站，不改状态、不切换。 */
export async function nextStation(cwd = process.cwd()): Promise<NextResult> {
  await guardOperable(cwd);
  const loaded = treeLib.loadTree(cwd);
  const tree = loaded.tree;
  const curBranch = await git.currentBranch(cwd);
  const version = versionAtBranch(tree, curBranch);
  if (!version) throw blocked(`当前分支 ${curBranch ?? '(detached)'} 不在依赖树里，无法计算下一站。`);

  const plan = treeLib.planNext(tree, version);
  const executable = plan.kind !== 'planned-child' && plan.kind !== 'planned-sibling';
  const notice = !executable
    ? `下一站 ${(plan.planned ?? [plan.target]).join(' / ')} 还是 planned，需要先 dsh-git new 建分支（或 done --spawn-next 自动创建）。`
    : plan.kind === 'complete'
      ? `全树完成，将回到根版本 ${tree.root}。`
      : `将前往 ${plan.target}${plan.via ? `（经 ${plan.via} 中转）` : ''}。`;
  return {
    ok: true,
    from: version,
    kind: plan.kind,
    target: plan.target,
    path: plan.path,
    hops: treeLib.hopsOf(tree, plan.path),
    planned: plan.planned,
    via: plan.via,
    complete: plan.kind === 'complete',
    executable,
    notice,
    treeRestored: restoredOf(loaded),
  };
}

// ---- abandon ----

export interface AbandonOptions {
  version: string;
  yes?: boolean;
}

export interface AbandonResult {
  ok: true;
  version: string;
  status: 'abandoned';
  skipped: boolean;
  branchKept: boolean;
  notice?: string;
  treeRestored?: Restored;
}

/** 标记放弃：保留分支与记录，不物理删除；需要 --yes。 */
export async function abandon(opts: AbandonOptions, cwd = process.cwd()): Promise<AbandonResult> {
  await guardOperable(cwd);
  const loaded = treeLib.loadTree(cwd);
  const tree = loaded.tree;
  const version = treeLib.normalizeTreeVersion(tree, opts.version);
  const node = tree.nodes[version];
  if (!node) throw notFound(`没有版本 ${version}`);
  if (node.parent === null) throw badInput(`根版本 ${tree.root} 不能放弃`);
  if (node.status === 'done') throw blocked(`版本 ${version} 已经 done，不能放弃（abandon 只用于未完成的版本）`);
  const branch = treeLib.branchName(tree.branchPrefix, version);
  if (node.status === 'abandoned') {
    return {
      ok: true,
      version,
      status: 'abandoned',
      skipped: true,
      branchKept: await git.branchExists(cwd, branch),
      treeRestored: restoredOf(loaded),
    };
  }
  if (!opts.yes) {
    throw blocked(`abandon ${version} 需要二次确认: 加 --yes 才真的标记放弃（分支与记录保留，不会物理删除）。`);
  }
  node.status = 'abandoned';
  node.abandonedAt = new Date().toISOString();
  treeLib.saveTree(cwd, tree);
  treeLib.appendHistory(cwd, `abandon ${version}`);
  const curBranch = await git.currentBranch(cwd);
  const onIt = versionAtBranch(tree, curBranch) === version;
  return {
    ok: true,
    version,
    status: 'abandoned',
    skipped: false,
    branchKept: await git.branchExists(cwd, branch),
    notice: onIt ? `当前正停在被放弃的版本 ${version}，可用 dsh-git switch --parent 回父版本 ${node.parent}。` : undefined,
    treeRestored: restoredOf(loaded),
  };
}
