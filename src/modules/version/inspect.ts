// 版本树 × git 的读取层：整棵树的 git 摘要（面板左栏）与单个版本的完整加载（面板右栏）。
//
// 与 ops.ts 的分工：ops.ts 只读 tree.json / 工作区现状，不发“每个分支一条 git 命令”的批量查询；
// 这里専门做“把树上的每个版本与它的分支对齐肺”——面板要把 git 事实摆到树上，
// AI 要先加载一个分支再问问题，两者都靠这两个函数。
import { badInput, notFound } from '../../core/errors/index.js';
import * as git from './git.js';
import * as treeLib from './tree.js';
import type { TreeFile, VersionStatus } from './types.js';

export interface BriefNode {
  version: string;
  branch: string;
  branchExists: boolean;
  status: VersionStatus;
  title: string;
  /** 场景名（一个功能一套版本号）；根版本 v0 为 null。 */
  scenario: string | null;
  /** 树上的父版本；根版本为 null。 */
  parent: string | null;
  /** 树上的子版本（升序）。面板据此把扁平清单还原成树。 */
  children: string[];
  /** 分支 HEAD 的短 sha（分支不存在时为 null）。 */
  head: string | null;
  /** 最新一条提交的标题。 */
  subject: string;
  /** 最新一条提交的时间（ISO 8601）。 */
  committedAt: string;
  /** 相对“起点”（建版本时记的 baseCommit，否则父分支 HEAD）多出的提交数。 */
  aheadOfBase: number | null;
  /** 当前工作区停在这个版本上且有未提交改动。 */
  dirty: boolean;
  current: boolean;
}

export interface TreeBriefResult {
  ok: true;
  root: string;
  branchPrefix: string;
  versionScheme: string;
  updatedAt: string;
  current: string | null;
  currentBranch: string | null;
  dirty: boolean;
  inProgress: string | null;
  problems: string[];
  treeRestored?: { from: 'bak' | 'snapshot' };
  nodes: BriefNode[];
}

interface HeadRow {
  sha: string;
  short: string;
  committedAt: string;
  subject: string;
}

/** 一次拿全部本地分支的 HEAD（sha / 时间 / 标题）——树上有多少个分支都只发一条 git 命令。 */
async function branchHeads(cwd: string): Promise<Map<string, HeadRow>> {
  const out = new Map<string, HeadRow>();
  const r = await git.gitTry(cwd, [
    'for-each-ref',
    '--format=%(refname:short)%09%(objectname)%09%(committerdate:iso-strict)%09%(subject)',
    'refs/heads',
  ]);
  if (r.code !== 0) return out;
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [branch, sha, committedAt, ...rest] = line.split('\t');
    if (!branch || !sha) continue;
    out.set(branch.trim(), {
      sha: sha.trim(),
      short: sha.trim().slice(0, 7),
      committedAt: (committedAt || '').trim(),
      subject: rest.join('\t').trim(),
    });
  }
  return out;
}

/** 某个分支相对起点多出的提交数；算不出来给 null（不把“查不到”写成 0）。 */
async function aheadOfBase(cwd: string, base: string | null, branch: string): Promise<number | null> {
  if (!base) return null;
  const r = await git.gitTry(cwd, ['rev-list', '--count', `${base}..${branch}`]);
  if (r.code !== 0) return null;
  const n = Number(r.stdout.trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * 整棵树 + git 摘要：每个版本的分支是否存在、HEAD、最新提交、多出几个提交、是否是当前。
 *
 * 只说“查得到的事实”：分支不存在时 head/subject 为 null/空，不用默认值慢性。
 */
export async function treeBrief(cwd = process.cwd()): Promise<TreeBriefResult> {
  const loaded = treeLib.loadTree(cwd);
  const tree = loaded.tree;
  const curBranch = await git.currentBranch(cwd);
  const current = curBranch ? treeLib.versionOfBranch(tree.branchPrefix, curBranch) : null;
  const heads = await branchHeads(cwd);
  const dirty = (await git.statusLines(cwd, false)).length > 0;
  const nodes: BriefNode[] = [];

  for (const version of treeLib.sortVersions(Object.keys(tree.nodes))) {
    const node = tree.nodes[version]!;
    const branch = treeLib.branchName(tree.branchPrefix, version);
    const head = heads.get(branch);
    const base = node.baseCommit ?? null;
    const isCurrent = current === version;
    nodes.push({
      version,
      branch,
      branchExists: Boolean(head),
      status: node.status,
      title: node.title ?? '',
      scenario: treeLib.scenarioOf(version),
      parent: node.parent,
      children: [...node.children],
      head: head ? head.short : null,
      subject: head ? head.subject : '',
      committedAt: head ? head.committedAt : '',
      aheadOfBase: head && (node.status === 'active' || node.status === 'done') ? await aheadOfBase(cwd, base, branch) : null,
      dirty: isCurrent && dirty,
      current: isCurrent,
    });
  }

  return {
    ok: true,
    root: tree.root,
    branchPrefix: tree.branchPrefix,
    versionScheme: tree.versionScheme,
    updatedAt: tree.updatedAt,
    current,
    currentBranch: curBranch,
    dirty,
    inProgress: await git.inProgressOp(cwd),
    problems: treeLib.validateTree(tree),
    treeRestored: loaded.recovered ? { from: loaded.source as 'bak' | 'snapshot' } : undefined,
    nodes,
  };
}

// ---- 单个版本的完整加载 ----

export interface CommitRow {
  sha: string;
  short: string;
  author: string;
  date: string;
  subject: string;
}

export interface FileStat {
  path: string;
  additions: number;
  deletions: number;
}

export interface VersionShowResult {
  ok: true;
  version: string;
  branch: string;
  branchExists: boolean;
  status: VersionStatus;
  title: string;
  /** 场景名；根版本为 null。 */
  scenario: string | null;
  parent: string | null;
  children: string[];
  siblings: string[];
  current: boolean;
  /** 建版本时记的起点；老数据可能没有。 */
  baseCommit: string | null;
  head: string | null;
  commits: CommitRow[];
  /** 相对起点多出的提交总数（commits 最多只回前 N 条）。 */
  totalCommits: number | null;
  diffStat: { files: number; additions: number; deletions: number } | null;
  files: FileStat[];
  dirty: boolean;
  problems: string[];
  facts: string[];
  tree: { root: string; current: string | null; nodes: number };
}

/** 版本参数归一化：允许写场景名（取该场景最新版本），否则按 <场景>/vN 归一。 */
export function resolveVersionArg(tree: TreeFile, raw: string): string {
  const s = String(raw ?? '').trim();
  if (!s) throw badInput('版本号不能为空');
  if (!s.includes('/') && !tree.nodes[s] && treeLib.isScenarioName(s)) {
    const list = treeLib.versionsOfScenario(tree, s);
    if (!list.length) {
      throw notFound(`没有场景 ${s} 的版本。树里的版本: ${treeLib.sortVersions(Object.keys(tree.nodes)).join(', ')}`);
    }
    return list[list.length - 1]!;
  }
  const v = treeLib.normalizeTreeVersion(tree, s);
  if (!tree.nodes[v]) {
    throw notFound(`没有版本 ${v}。树里的版本: ${treeLib.sortVersions(Object.keys(tree.nodes)).join(', ')}`);
  }
  return v;
}

/** 解析 `git log` / `git diff --numstat` 的输出，失败一律返回空（探测类不抛）。 */
async function readCommits(cwd: string, range: string, limit: number): Promise<CommitRow[]> {
  const r = await git.gitTry(cwd, ['log', `--max-count=${limit}`, '--format=%H%x09%an%x09%cI%x09%s', range]);
  if (r.code !== 0) return [];
  const out: CommitRow[] = [];
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [sha, author, date, ...rest] = line.split('\t');
    if (!sha) continue;
    out.push({
      sha: sha.trim(),
      short: sha.trim().slice(0, 7),
      author: (author || '').trim(),
      date: (date || '').trim(),
      subject: rest.join('\t').trim(),
    });
  }
  return out;
}

type Numstat = { files: FileStat[]; stat: { files: number; additions: number; deletions: number } | null };

async function readNumstat(cwd: string, range: string): Promise<Numstat> {
  const r = await git.gitTry(cwd, ['diff', '--numstat', range]);
  if (r.code !== 0) return { files: [], stat: null };
  const files: FileStat[] = [];
  let additions = 0;
  let deletions = 0;
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [a, d, ...rest] = line.split('\t');
    const path = rest.join('\t').trim();
    if (!path) continue;
    const add = Number(a);
    const del = Number(d);
    const binary = !Number.isFinite(add) || !Number.isFinite(del);
    files.push({ path, additions: binary ? 0 : add, deletions: binary ? 0 : del });
    additions += binary ? 0 : add;
    deletions += binary ? 0 : del;
  }
  return { files, stat: { files: files.length, additions, deletions } };
}

/**
 * 加载一个版本的完整现场：树上的位置 + 分支现状 + 相对起点的提交与改动。
 *
 * “加载”是面板里一个明确的动作：先拿这一份数据（不必先切分支），再基于它问问题。
 * 因此它全部是只读探测，不碰工作区、不改 tree.json。
 */
export async function versionShow(
  versionArg: string,
  opts: { commits?: number } = {},
  cwd = process.cwd(),
): Promise<VersionShowResult> {
  const loaded = treeLib.loadTree(cwd);
  const tree = loaded.tree;
  const version = resolveVersionArg(tree, versionArg);
  const node = tree.nodes[version]!;
  const branch = treeLib.branchName(tree.branchPrefix, version);
  const heads = await branchHeads(cwd);
  const head = heads.get(branch);
  const curBranch = await git.currentBranch(cwd);
  const current = curBranch ? treeLib.versionOfBranch(tree.branchPrefix, curBranch) === version : false;
  const limit = Math.max(1, Math.min(50, Number(opts.commits) || 12));

  const parentBranch = node.parent ? treeLib.branchName(tree.branchPrefix, node.parent) : '';
  const parentHead = parentBranch ? (heads.get(parentBranch)?.sha ?? null) : null;
  const base = node.baseCommit ?? parentHead;

  let commits: CommitRow[] = [];
  let totalCommits: number | null = null;
  let diff: Numstat = { files: [], stat: null };
  if (head) {
    if (base) {
      commits = await readCommits(cwd, `${base}..${branch}`, limit);
      totalCommits = await aheadOfBase(cwd, base, branch);
      diff = await readNumstat(cwd, `${base}...${branch}`);
    } else {
      commits = await readCommits(cwd, branch, limit);
      totalCommits = commits.length;
    }
  }

  const problems = treeLib.validateTree(tree);
  const dirty = current ? (await git.statusLines(cwd, false)).length > 0 : false;
  const facts: string[] = [];
  facts.push(`版本 ${version}（${node.status}）${node.title ? ` · 标题「${node.title}」` : ''}`);
  facts.push(
    head
      ? `分支 ${branch} 存在，HEAD ${head.short}（${head.committedAt}）: ${head.subject || '（无提交标题）'}`
      : `分支 ${branch} 不存在（${node.status === 'planned' ? 'planned：还没建分支' : '可能需要 doctor --fix'}）`,
  );
  facts.push(
    `父版本 ${node.parent ?? '（根）'}；子版本 ${node.children.length ? node.children.join(', ') : '无'}；` +
      `兄弟 ${treeLib.siblingsOf(tree, version).join(', ') || '无'}`,
  );
  if (head && base) {
    const c = totalCommits ?? 0;
    const d = diff.stat;
    facts.push(
      c === 0
        ? `相对起点 ${base.slice(0, 7)} 还没有新提交（空版本）`
        : `相对起点 ${base.slice(0, 7)} 有 ${c} 个提交` + (d ? `，改动 ${d.files} 个文件（+${d.additions} −${d.deletions}）` : ''),
    );
  }
  facts.push(
    current
      ? `当前工作区停在这个分支${dirty ? '（有未提交改动）' : '（干净）'}`
      : `当前工作区在 ${curBranch ?? '（detached）'}，不在这个分支上`,
  );

  return {
    ok: true,
    version,
    branch,
    branchExists: Boolean(head),
    status: node.status,
    title: node.title ?? '',
    scenario: treeLib.scenarioOf(version),
    parent: node.parent,
    children: [...node.children],
    siblings: treeLib.siblingsOf(tree, version),
    current,
    baseCommit: base,
    head: head ? head.sha : null,
    commits,
    totalCommits,
    diffStat: diff.stat,
    files: diff.files.slice(0, 30),
    dirty,
    problems,
    facts,
    tree: { root: tree.root, current: curBranch ? treeLib.versionOfBranch(tree.branchPrefix, curBranch) : null, nodes: Object.keys(tree.nodes).length },
  };
}
