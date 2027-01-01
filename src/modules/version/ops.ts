// dsh-git 的读操作与导入导出：tree / status / export / import。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { badInput, conflict, notFound } from '../../core/errors/index.js';
import * as git from './git.js';
import { restoredOf, versionAtBranch, type Restored } from './flow.js';
import * as treeLib from './tree.js';
import {
  CONFIG_FILE,
  STATUSES,
  TREE_FILE,
  type TreeFile,
  type TreeNode,
  type VersionStatus,
} from './types.js';

// ---- tree ----

export interface TreeOptions {
  status?: VersionStatus;
}

export interface TreeViewResult extends TreeFile {
  current: string | null;
  filter: VersionStatus | null;
  problems: string[];
  treeRestored?: Restored;
}

/** 终端树 / 原始拓扑（--json）。--status 只留匹配节点（保留祖先做结构上下文）。 */
export async function treeView(opts: TreeOptions = {}, cwd = process.cwd()): Promise<TreeViewResult> {
  if (opts.status && !STATUSES.includes(opts.status)) {
    throw badInput(`--status 只能是 ${STATUSES.join(' | ')}`);
  }
  const loaded = treeLib.loadTree(cwd);
  const tree = loaded.tree;
  const curBranch = await git.currentBranch(cwd);
  const current = versionAtBranch(tree, curBranch);
  const problems = treeLib.validateTree(tree);

  let view: TreeFile = tree;
  if (opts.status) {
    const keep = new Set<string>();
    for (const [v, n] of Object.entries(tree.nodes)) {
      if (n.status === opts.status) for (const a of treeLib.ancestors(tree, v)) keep.add(a);
    }
    const nodes: Record<string, TreeNode> = {};
    for (const [v, n] of Object.entries(tree.nodes)) {
      if (!keep.has(v)) continue;
      nodes[v] = { ...n, children: n.children.filter((c) => keep.has(c)) };
    }
    view = { ...tree, nodes };
  }
  return { ...view, current, filter: opts.status ?? null, problems, treeRestored: restoredOf(loaded) };
}

// ---- status ----

export interface StatusWarning {
  code: string;
  level: 'error' | 'warn';
  message: string;
}

export interface StatusResult {
  ok: true;
  branch: string | null;
  version: string | null;
  inTree: boolean;
  title: string;
  status: VersionStatus | null;
  parent: string | null;
  children: string[];
  siblings: string[];
  worktree: { clean: boolean; dirty: boolean; files: string[]; untracked: string[] };
  upstream: { upstream: string; ahead: number; behind: number } | null;
  git: { inProgress: string | null; detached: boolean };
  tree: {
    exists: boolean;
    source: treeLib.TreeSource | null;
    state: treeLib.TreeRaw['state'];
    path: string;
    error: string | null;
    updatedAt: string | null;
    recoveredFrom: 'bak' | 'snapshot' | null;
  };
  warnings: StatusWarning[];
  suggestions: string[];
}

/** 当前版本的完整现状：分支/版本/父子兄弟、脏净、ahead/behind、tree.json 来源、告警与建议。 */
export async function statusInfo(cwd = process.cwd()): Promise<StatusResult> {
  const inProgress = await git.inProgressOp(cwd);
  const curBranch = await git.currentBranch(cwd);
  const isRepo = await git.isGitRepo(cwd);

  let raw = treeLib.readTreeRaw(cwd);
  let recoveredFrom: 'bak' | 'snapshot' | null = null;
  if (raw.state === 'ok' && raw.source !== 'main') {
    // 主文件缺失：顺手从 .bak/外部快照恢复到主文件（内容不变），并记下来源
    const l = treeLib.loadTree(cwd);
    recoveredFrom = l.source as 'bak' | 'snapshot';
    raw = { state: 'ok', tree: l.tree, source: 'main' };
  }

  const tree = raw.state === 'ok' ? raw.tree : undefined;
  const version = tree ? versionAtBranch(tree, curBranch) : null;
  const node = tree && version ? tree.nodes[version] : undefined;

  const tracked = isRepo ? await git.statusLines(cwd, false) : [];
  const all = isRepo ? await git.statusLines(cwd, true) : [];
  const untracked = all.filter((l) => l.startsWith('??'));
  const upstream = isRepo && curBranch ? await git.aheadBehind(cwd) : null;

  const warnings: StatusWarning[] = [];
  if (inProgress) warnings.push({ code: 'git.in-progress', level: 'error', message: `${inProgress} 进行中` });
  if (curBranch === null) warnings.push({ code: 'git.detached', level: 'error', message: 'detached HEAD（不在任何分支上）' });
  if (tree) {
    for (const p of treeLib.validateTree(tree)) warnings.push({ code: 'topology', level: 'error', message: p });
  } else if (raw.state === 'corrupt') {
    warnings.push({ code: 'tree.corrupt', level: 'error', message: `tree.json 损坏: ${raw.error ?? ''}` });
  } else {
    warnings.push({ code: 'tree.missing', level: 'error', message: 'tree.json 不存在' });
  }
  if (isRepo && (await git.lsFiles(cwd, TREE_FILE)).length) {
    warnings.push({
      code: 'meta.tracked',
      level: 'error',
      message: 'tree.json 被纳入版本控制（不该入库）；修复: git rm --cached tree.json',
    });
  }

  const suggestions: string[] = [];
  if (inProgress) suggestions.push(`先完成或中止当前的 ${inProgress} 操作`);
  if (curBranch === null) suggestions.push('切回某个版本分支: git checkout <版本> 或 dsh-git switch <版本>');
  if (!tree || raw.state === 'corrupt') {
    suggestions.push(raw.state === 'corrupt' ? 'dsh-git doctor --fix（从备份/快照恢复）' : 'dsh-git init');
  } else if (!version) {
    suggestions.push('当前分支不在依赖树里: dsh-git tree 看可用版本，再 dsh-git switch <版本>');
  } else if (node) {
    if (node.status === 'active') {
      suggestions.push('dsh-git done（完成当前版本）');
      suggestions.push('dsh-git next（预览下一站）');
    } else if (node.status === 'planned') {
      suggestions.push(`dsh-git new ${version} --parent ${node.parent ?? '<父版本>'}`);
    } else if (node.status === 'done') {
      suggestions.push('dsh-git next（预览下一站）');
      suggestions.push('dsh-git switch <子版本>');
    } else if (node.status === 'abandoned') {
      suggestions.push('当前版本已放弃: dsh-git switch --parent 回父版本');
    }
  }
  if (tracked.length) {
    suggestions.push('工作区有改动: 先提交 / git stash（或 switch --force / done --commit）');
  }
  if (warnings.some((w) => w.code === 'meta.tracked')) suggestions.push('git rm --cached tree.json');

  return {
    ok: true,
    branch: curBranch,
    version,
    inTree: !!version,
    title: node?.title ?? '',
    status: node?.status ?? null,
    parent: node?.parent ?? null,
    children: node ? [...node.children] : [],
    siblings: tree && version ? treeLib.siblingsOf(tree, version) : [],
    worktree: { clean: tracked.length === 0, dirty: tracked.length > 0, files: tracked, untracked },
    upstream,
    git: { inProgress, detached: curBranch === null },
    tree: {
      exists: existsSync(join(cwd, TREE_FILE)),
      source: raw.source ?? null,
      state: raw.state,
      path: join(cwd, TREE_FILE),
      error: raw.error ?? null,
      updatedAt: tree?.updatedAt ?? null,
      recoveredFrom,
    },
    warnings,
    suggestions,
  };
}

// ---- export / import ----

export interface ExportOptions {
  out?: string;
}

export interface ExportResult {
  ok: true;
  out: string | null;
  nodes: number;
  tree: TreeFile;
  treeRestored?: Restored;
}

/** 导出 tree.json：给了 --out 写文件；没给就把 tree 原样交给调用方（打印到 stdout）。 */
export async function exportTree(opts: ExportOptions = {}, cwd = process.cwd()): Promise<ExportResult> {
  const loaded = treeLib.loadTree(cwd);
  const tree = loaded.tree;
  const nodes = Object.keys(tree.nodes).length;
  if (opts.out) {
    const out = resolve(cwd, opts.out);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, treeLib.treeText(tree), 'utf8');
    return { ok: true, out, nodes, tree, treeRestored: restoredOf(loaded) };
  }
  return { ok: true, out: null, nodes, tree, treeRestored: restoredOf(loaded) };
}

export interface ImportOptions {
  file: string;
  merge?: boolean;
  yes?: boolean;
}

export interface ImportConflict {
  version: string;
  resolution: 'incoming' | 'current';
}

export interface ImportResult {
  ok: true;
  file: string;
  mode: 'replace' | 'merge';
  nodes: number;
  added: number;
  updated: number;
  kept: number;
  same: number;
  conflicts: ImportConflict[];
}

/** 导入拓扑：默认整体替换；--merge 按节点合并（不同节点以 updatedAt 较新者为准，有冲突需 --yes）。 */
export async function importTree(opts: ImportOptions, cwd = process.cwd()): Promise<ImportResult> {
  const file = resolve(cwd, opts.file);
  if (!existsSync(file)) throw notFound(`导入文件不存在: ${file}`);
  let incoming: TreeFile;
  try {
    incoming = treeLib.parseTree(readFileSync(file, 'utf8'));
  } catch (e) {
    throw badInput(`导入文件不是合法的 tree.json: ${(e as Error).message}`);
  }
  const incomingProblems = treeLib.validateTree(incoming);
  if (incomingProblems.length) {
    throw badInput(`导入文件的拓扑不合法:\n  ${incomingProblems.join('\n  ')}`);
  }

  const raw = treeLib.readTreeRaw(cwd);
  const configPath = join(treeLib.localDir(cwd), CONFIG_FILE);

  if (!opts.merge || raw.state !== 'ok' || !raw.tree) {
    treeLib.saveTree(cwd, incoming);
    if (!existsSync(configPath)) {
      treeLib.writeConfig(cwd, {
        ...treeLib.readConfig(cwd),
        branchPrefix: incoming.branchPrefix,
        versionScheme: incoming.versionScheme,
      });
    }
    const nodes = Object.keys(incoming.nodes).length;
    treeLib.appendHistory(cwd, `import ${opts.file} (replace, ${nodes} nodes)`);
    return { ok: true, file, mode: 'replace', nodes, added: nodes, updated: 0, kept: 0, same: 0, conflicts: [] };
  }

  // --merge：按节点合并
  const cur = raw.tree;
  const merged: Record<string, TreeNode> = {};
  for (const [v, n] of Object.entries(cur.nodes)) merged[v] = { ...n, children: [...n.children] };
  const conflicts: ImportConflict[] = [];
  let added = 0;
  let updated = 0;
  let kept = 0;
  let same = 0;
  const incomingNewer = (incoming.updatedAt || '') > (cur.updatedAt || '');
  for (const [v, n] of Object.entries(incoming.nodes)) {
    const existing = merged[v];
    if (!existing) {
      merged[v] = { ...n, children: [...n.children] };
      added++;
      continue;
    }
    if (JSON.stringify(existing) === JSON.stringify(n)) {
      same++;
      continue;
    }
    if (incomingNewer) {
      merged[v] = { ...n, children: [...n.children] };
      updated++;
      conflicts.push({ version: v, resolution: 'incoming' });
    } else {
      kept++;
      conflicts.push({ version: v, resolution: 'current' });
    }
  }
  if (conflicts.length && !opts.yes) {
    throw conflict(
      `--merge 有 ${conflicts.length} 个节点冲突: ${conflicts.map((c) => c.version).join(', ')}。` +
        `按 updatedAt 较新者（${incomingNewer ? '导入文件' : '当前 tree.json'}）为准；确认请加 --yes 重试。`,
    );
  }
  const result: TreeFile = {
    ...cur,
    branchPrefix: cur.branchPrefix,
    versionScheme: cur.versionScheme,
    updatedAt: new Date().toISOString(),
    nodes: merged,
  };
  const probs = treeLib.validateTree(result);
  if (probs.length) throw badInput(`合并后的拓扑不合法，未写入:\n  ${probs.join('\n  ')}`);
  treeLib.saveTree(cwd, result);
  treeLib.appendHistory(cwd, `import ${opts.file} (merge +${added} ~${updated} =${same} conflicts ${conflicts.length})`);
  return {
    ok: true,
    file,
    mode: 'merge',
    nodes: Object.keys(result.nodes).length,
    added,
    updated,
    kept,
    same,
    conflicts,
  };
}
