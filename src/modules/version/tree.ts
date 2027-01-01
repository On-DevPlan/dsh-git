// dsh-git 的依赖树：tree.json 的读写、备份/快照恢复、拓扑校验、切换路径与「下一站」算法。
//
// 两条铁律（与 guide.txt 一致）：
//   1. 切换路径铁律：任意切换沿树逐跳，每一跳只走到父或子；兄弟之间必经父节点中转。
//   2. 元数据不入库铁律：tree.json / .bak / .dsh-git/ 一律被 .gitignore 忽略。
//
// 恢复顺序：./tree.json → ./tree.json.bak → ~/.dsh-git/<repo-id>/tree.json。
// 主文件「缺失」会自动从后两者恢复并提示；主文件「损坏」（非法 JSON）则拒绝写操作，
// 由 `dsh-git doctor --fix` 或 `dsh-git import` 处理。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { badInput, blocked, notFound } from '../../core/errors/index.js';
import {
  CONFIG_FILE,
  DEFAULT_CONFIG,
  DEFAULT_GITIGNORE,
  HISTORY_FILE,
  IGNORE_ENTRIES,
  LOCAL_DIR,
  SCHEMES,
  STATUSES,
  TREE_BAK,
  TREE_FILE,
  type Hop,
  type NextPlan,
  type ReadVConfig,
  type TreeFile,
  type TreeNode,
  type VersionScheme,
  type VersionStatus,
} from './types.js';

// ---- 版本号 ----

const SCHEME_RE: Record<VersionScheme, RegExp> = {
  semver: /^v\d+(\.\d+){0,2}$/,
  integer: /^v\d+$/,
  date: /^v\d{4}\.\d{2}\.\d{2}(\.\d+)?$/,
};

const SCHEME_HINT: Record<VersionScheme, string> = {
  semver: 'v1 / v1.2 / v1.2.3',
  integer: 'v1',
  date: 'v2026.12.27',
};

/** 场景名：分支名 = <场景>/vN，一个功能一个场景、一套自己的版本号。 */
const SCENARIO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** 根版本/无场景的版本号（v0、v1 …）：没有 `<场景>/` 前缀。 */
const ROOTISH_RE = /^v\d+(\.\d+)*$/;

export interface ParsedVersion {
  /** 场景名；根版本（v0）是 null。 */
  scenario: string | null;
  /** 版本部分（v1、v2…）。 */
  vpart: string;
}

/** 解析版本 key：`<场景>/vN`（非根）或 `v0`（根）。不是版本 key 返回 null。 */
export function parseVersionKey(raw: string): ParsedVersion | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const slash = s.indexOf('/');
  if (slash < 0) return ROOTISH_RE.test(s) ? { scenario: null, vpart: s } : null;
  const scenario = s.slice(0, slash);
  const vpart = s.slice(slash + 1);
  if (!SCENARIO_RE.test(scenario) || !ROOTISH_RE.test(vpart)) return null;
  return { scenario, vpart };
}

/** 是不是一个合法的场景名（用于 `new <场景>` 自动取下一个版本号）。 */
export function isScenarioName(raw: string): boolean {
  const s = String(raw ?? '').trim();
  return SCENARIO_RE.test(s) && !s.includes('/');
}

/** 版本号里的场景名；根版本是 null。 */
export function scenarioOf(version: string): string | null {
  return parseVersionKey(version)?.scenario ?? null;
}

/**
 * 版本 key 归一化 + 校验：非根版本必须带场景名 `<场景>/v1`
 * （v 可省：`magpie-plugin/1` → `magpie-plugin/v1`）；根版本 v0 没有场景名，只有树根用它。
 */
export function normalizeVersion(raw: string, scheme: VersionScheme = 'semver'): string {
  const s = String(raw ?? '').trim();
  if (!s) throw badInput('版本号不能为空');
  const slash = s.indexOf('/');
  if (slash < 0) {
    throw badInput(
      `版本号 "${raw}" 缺少场景名：分支名要带上场景名，应形如 <场景>/v1（例：magpie-plugin/v1）；根版本 v0 除外`,
    );
  }
  const scenario = s.slice(0, slash).trim();
  let vpart = s.slice(slash + 1).trim();
  if (!SCENARIO_RE.test(scenario)) {
    throw badInput(`场景名 "${scenario}" 不合法：只能由字母、数字、._- 组成，且以字母或数字开头`);
  }
  if (/^[Vv]/.test(vpart)) vpart = `v${vpart.slice(1)}`;
  else if (/^\d/.test(vpart)) vpart = `v${vpart}`;
  else throw badInput(`版本号格式不对: ${raw}（应形如 ${scenario}/${SCHEME_HINT[scheme]}）`);
  if (!SCHEME_RE[scheme].test(vpart)) {
    throw badInput(`版本号 "${raw}" 不符合 ${scheme} 规则（应形如 ${scenario}/${SCHEME_HINT[scheme]}）`);
  }
  return `${scenario}/${vpart}`;
}

/** 某个场景下的全部版本，按版本号升序。 */
export function versionsOfScenario(tree: TreeFile, scenario: string): string[] {
  return sortVersions(Object.keys(tree.nodes).filter((v) => parseVersionKey(v)?.scenario === scenario));
}

/**
 * 版本号比较：先按场景名（根版本在最前），同场景再逐段数字升序（v1 < v1.0 < v1.1）。
 * 跨场景（一个功能基于另一个功能的 v4）不做数字约束，由 validateTree 按场景规则处理。
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersionKey(a);
  const pb = parseVersionKey(b);
  const sa = pa?.scenario ?? '';
  const sb = pb?.scenario ?? '';
  if (sa !== sb) return sa < sb ? -1 : 1;
  const va = (pa?.vpart ?? a).replace(/^v/, '');
  const vb = (pb?.vpart ?? b).replace(/^v/, '');
  const na = va.split('.').map((x) => Number(x));
  const nb = vb.split('.').map((x) => Number(x));
  const n = Math.max(na.length, nb.length);
  for (let i = 0; i < n; i++) {
    const x = i < na.length ? na[i]! : -1;
    const y = i < nb.length ? nb[i]! : -1;
    if (x !== y) return x - y;
  }
  return 0;
}

export function sortVersions(vs: readonly string[]): string[] {
  return [...vs].sort(compareVersions);
}

/** 版本对应的分支名（branchPrefix + 版本号，如 magpie-plugin/v1）。 */
export function branchName(prefix: string, version: string): string {
  return `${prefix}${version}`;
}

/** `new <场景>` 自动取的下一个版本号：该场景已有整数版本里最大 N 的 +1（没有就是 v1）。 */
export function nextVersionInScenario(tree: TreeFile, scenario: string): string {
  let max = 0;
  for (const v of versionsOfScenario(tree, scenario)) {
    const pv = parseVersionKey(v);
    if (!pv) continue;
    const m = /^v(\d+)$/.exec(pv.vpart);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${scenario}/v${max + 1}`;
}

/**
 * 把用户给的「已存在版本 key」归一化：树的根版本（v0）与已存在的 key 原样保留，
 * 其余按 <场景>/vN 归一化 + 校验。用于 --parent / --sibling-of / switch / abandon。
 */
export function normalizeTreeVersion(tree: TreeFile, raw: string): string {
  const s = String(raw ?? '').trim();
  if (s === tree.root || tree.nodes[s]) return s;
  return normalizeVersion(s, tree.versionScheme);
}

/** 分支名对应的版本号；不是本树的版本分支返回 null。 */
export function versionOfBranch(prefix: string, branch: string): string | null {
  if (prefix && !branch.startsWith(prefix)) return null;
  const v = branch.slice(prefix.length);
  if (!parseVersionKey(v)) return null;
  return v;
}

// ---- 本地配置 / 历史 / 快照路径 ----

export function localDir(cwd: string): string {
  return join(cwd, LOCAL_DIR);
}

export function historyPath(cwd: string): string {
  return join(localDir(cwd), HISTORY_FILE);
}

/**
 * 仓库外快照的根目录：默认 ~/.dsh-git/snapshots，可用 DSH_GIT_HOME 覆盖（测试用）。
 *
 * 放在应用数据目录下的子目录，不与应用自己的 store.json 混在一层。
 */
export function snapshotRoot(): string {
  const fromEnv = process.env.DSH_GIT_HOME;
  return fromEnv ? resolve(fromEnv) : join(homedir(), '.dsh-git', 'snapshots');
}

/** 仓库标识：目录名 + 绝对路径哈希（同名目录不撞车）。 */
export function repoId(cwd: string): string {
  const abs = resolve(cwd);
  const name = basename(abs).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'repo';
  const hash = createHash('sha1').update(abs.toLowerCase()).digest('hex').slice(0, 8);
  return `${name}-${hash}`;
}

/** 仓库外快照路径：~/.dsh-git/<repo-id>/tree.json。 */
export function snapshotPath(cwd: string): string {
  return join(snapshotRoot(), repoId(cwd), TREE_FILE);
}

export function readConfig(cwd: string): ReadVConfig {
  const p = join(localDir(cwd), CONFIG_FILE);
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<ReadVConfig>;
    return {
      branchPrefix: typeof raw.branchPrefix === 'string' ? raw.branchPrefix : '',
      versionScheme: SCHEMES.includes(raw.versionScheme as VersionScheme)
        ? (raw.versionScheme as VersionScheme)
        : 'semver',
      remoteName: typeof raw.remoteName === 'string' && raw.remoteName ? raw.remoteName : 'origin',
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function writeConfig(cwd: string, cfg: ReadVConfig): void {
  mkdirSync(localDir(cwd), { recursive: true });
  writeFileSync(join(localDir(cwd), CONFIG_FILE), `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
}

/** 往 .dsh-git/history.log 追一行（本地、被忽略）。失败不影响主流程。 */
export function appendHistory(cwd: string, event: string): void {
  try {
    mkdirSync(localDir(cwd), { recursive: true });
    appendFileSync(historyPath(cwd), `[${new Date().toISOString()}] ${event}\n`, 'utf8');
  } catch {
    // 历史日志是审计附属品，写不进去不该拖垮命令
  }
}

// ---- 解析 / 形状检查 ----

/** 把一段 JSON 解析成 TreeFile；形状不对抛 Error（message 说明原因）。 */
export function parseTree(text: string): TreeFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`不是合法的 JSON: ${(e as Error).message}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('顶层必须是对象');
  const o = raw as Record<string, unknown>;
  if (o.schemaVersion !== 1) throw new Error(`schemaVersion 必须是 1（收到 ${String(o.schemaVersion)}）`);
  if (typeof o.root !== 'string' || !o.root) throw new Error('缺少 root');
  if (!o.nodes || typeof o.nodes !== 'object' || Array.isArray(o.nodes)) throw new Error('缺少 nodes 对象');
  const nodes: Record<string, TreeNode> = {};
  for (const [k, v] of Object.entries(o.nodes as Record<string, unknown>)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`节点 ${k} 不是对象`);
    const n = v as Record<string, unknown>;
    if (n.parent !== null && typeof n.parent !== 'string') throw new Error(`节点 ${k} 的 parent 必须是字符串或 null`);
    if (!Array.isArray(n.children) || n.children.some((c) => typeof c !== 'string')) {
      throw new Error(`节点 ${k} 的 children 必须是字符串数组`);
    }
    if (typeof n.status !== 'string' || !STATUSES.includes(n.status as VersionStatus)) {
      throw new Error(`节点 ${k} 的 status 非法（${String(n.status)}）`);
    }
    const node: TreeNode = {
      parent: n.parent as string | null,
      children: n.children as string[],
      status: n.status as VersionStatus,
    };
    if (typeof n.title === 'string') node.title = n.title;
    if (typeof n.completedAt === 'string') node.completedAt = n.completedAt;
    if (typeof n.abandonedAt === 'string') node.abandonedAt = n.abandonedAt;
    if (typeof n.baseCommit === 'string') node.baseCommit = n.baseCommit;
    if (typeof n.commit === 'string') node.commit = n.commit;
    nodes[k] = node;
  }
  const scheme = SCHEMES.includes(o.versionScheme as VersionScheme)
    ? (o.versionScheme as VersionScheme)
    : 'semver';
  return {
    schemaVersion: 1,
    root: o.root,
    branchPrefix: typeof o.branchPrefix === 'string' ? o.branchPrefix : '',
    versionScheme: scheme,
    updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : new Date().toISOString(),
    nodes,
  };
}

// ---- 读写 / 备份 / 恢复 ----

export type TreeSource = 'main' | 'bak' | 'snapshot';

export interface TreeRaw {
  state: 'ok' | 'missing' | 'corrupt';
  tree?: TreeFile;
  source?: TreeSource;
  error?: string;
}

function readCandidate(path: string): { exists: boolean; tree?: TreeFile; error?: string } {
  if (!existsSync(path)) return { exists: false };
  try {
    return { exists: true, tree: parseTree(readFileSync(path, 'utf8')) };
  } catch (e) {
    return { exists: true, error: (e as Error).message };
  }
}

/** 读主文件；缺失时依次尝试 .bak、外部快照。主文件损坏直接报 corrupt（不静默换源）。 */
export function readTreeRaw(cwd: string): TreeRaw {
  const main = readCandidate(join(cwd, TREE_FILE));
  if (main.exists) {
    return main.tree
      ? { state: 'ok', tree: main.tree, source: 'main' }
      : { state: 'corrupt', source: 'main', error: main.error };
  }
  const bak = readCandidate(join(cwd, TREE_BAK));
  if (bak.tree) return { state: 'ok', tree: bak.tree, source: 'bak' };
  const snap = readCandidate(snapshotPath(cwd));
  if (snap.tree) return { state: 'ok', tree: snap.tree, source: 'snapshot' };
  const errors = [bak.error ? `tree.json.bak 损坏: ${bak.error}` : '', snap.error ? `外部快照损坏: ${snap.error}` : '']
    .filter(Boolean)
    .join('；');
  if (errors) return { state: 'corrupt', source: 'bak', error: errors };
  return { state: 'missing' };
}

/** 跳过损坏的主文件，从 .bak / 外部快照里找一个能用的（doctor --fix 用）。 */
export function recoverTreeFromBackup(cwd: string): { tree: TreeFile; source: TreeSource } | null {
  const bak = readCandidate(join(cwd, TREE_BAK));
  if (bak.tree) return { tree: bak.tree, source: 'bak' };
  const snap = readCandidate(snapshotPath(cwd));
  if (snap.tree) return { tree: snap.tree, source: 'snapshot' };
  return null;
}

export interface LoadedTree {
  tree: TreeFile;
  source: TreeSource;
  /** 主文件缺失、从 .bak/外部快照自动恢复时为 true。 */
  recovered: boolean;
}

/** 读依赖树；缺失时从 .bak / 外部快照自动恢复到主文件并标记 recovered。 */
export function loadTree(cwd: string): LoadedTree {
  const raw = readTreeRaw(cwd);
  if (raw.state === 'corrupt') {
    throw blocked(
      `tree.json 损坏（${raw.error}）。运行 \`dsh-git doctor --fix\` 从 tree.json.bak 或外部快照恢复，` +
        '或用 `dsh-git import <file>` 导入一份拓扑。',
    );
  }
  if (raw.state === 'missing' || !raw.tree) {
    throw notFound(
      '找不到 tree.json（tree.json.bak 与外部快照也没有）。先运行 `dsh-git init`，或 `dsh-git import <file>`。',
    );
  }
  if (raw.source !== 'main') {
    writeAtomic(join(cwd, TREE_FILE), treeText(raw.tree));
    return { tree: raw.tree, source: raw.source!, recovered: true };
  }
  return { tree: raw.tree, source: 'main', recovered: false };
}

/** 写主文件（原子替换：临时文件 + rename）。 */
function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, path);
}

export function treeText(tree: TreeFile): string {
  return `${JSON.stringify(tree, null, 2)}\n`;
}

/** 刷新仓库外快照（失败不影响主文件已写好这件事）。 */
export function writeSnapshot(cwd: string, tree: TreeFile): void {
  try {
    writeAtomic(snapshotPath(cwd), treeText(tree));
  } catch {
    // 快照是防 git clean -fdx 的兜底，写不进去（如主目录只读）不算命令失败
  }
}

export interface SaveResult {
  /** 写入前把旧主文件留成了 tree.json.bak。 */
  backupWritten: boolean;
}

/** 存 tree.json：写前把旧主文件留成 .bak，原子替换，再刷新外部快照。 */
export function saveTree(cwd: string, tree: TreeFile): SaveResult {
  tree.updatedAt = new Date().toISOString();
  let backupWritten = false;
  const mainPath = join(cwd, TREE_FILE);
  if (existsSync(mainPath)) {
    try {
      const oldText = readFileSync(mainPath, 'utf8');
      if (parseTree(oldText)) {
        writeFileSync(join(cwd, TREE_BAK), oldText, 'utf8');
        backupWritten = true;
      }
    } catch {
      // 旧主文件损坏时不拿它覆盖一份好的 .bak
    }
  }
  writeAtomic(mainPath, treeText(tree));
  writeSnapshot(cwd, tree);
  return { backupWritten };
}

// ---- .gitignore ----

/** .gitignore 里还缺哪些必须忽略的条目。 */
export function gitignoreMissing(cwd: string): string[] {
  const p = join(cwd, '.gitignore');
  if (!existsSync(p)) return [...IGNORE_ENTRIES];
  const lines = readFileSync(p, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim());
  return IGNORE_ENTRIES.filter((e) => {
    const noSlash = e.replace(/\/$/, '');
    return !lines.includes(e) && !lines.includes(noSlash);
  });
}

/**
 * 校验并补写 .gitignore：不存在或为空 → 写默认那份；已有内容 → 只把缺的 dsh-git
 * 条目追加到末尾。返回是否改了文件、缺了哪些。
 */
export function ensureGitignore(cwd: string): { updated: boolean; missing: string[] } {
  const p = join(cwd, '.gitignore');
  const existed = existsSync(p);
  const old = existed ? readFileSync(p, 'utf8') : '';
  if (!existed || old.trim() === '') {
    writeFileSync(p, DEFAULT_GITIGNORE, 'utf8');
    return { updated: true, missing: [...IGNORE_ENTRIES] };
  }
  const missing = gitignoreMissing(cwd);
  if (!missing.length) return { updated: false, missing: [] };
  let out = old;
  if (!out.endsWith('\n')) out += '\n';
  out += `\n# dsh-git 本地元数据，不入库\n${missing.join('\n')}\n`;
  writeFileSync(p, out, 'utf8');
  return { updated: true, missing };
}

// ---- 拓扑校验 / 路径 ----

/** 校验树的结构与排序，返回问题清单（不涉及 git 分支）。 */
export function validateTree(tree: TreeFile): string[] {
  const problems = new Set<string>();
  const nodes = tree.nodes;
  if (!nodes[tree.root]) {
    problems.add(`根节点 ${tree.root} 不在 nodes 里`);
  } else if (nodes[tree.root]!.parent !== null) {
    problems.add(`根节点 ${tree.root} 的 parent 必须是 null`);
  }
  for (const [v, n] of Object.entries(nodes)) {
    if (n.parent === null && v !== tree.root) problems.add(`存在多个根节点: ${v}（只有 ${tree.root} 可以是根）`);
    if (n.parent !== null) {
      if (!nodes[n.parent]) {
        problems.add(`节点 ${v} 的父节点 ${n.parent} 不存在（孤儿节点）`);
      }
      // 成环检测：沿 parent 链走
      const seen = new Set<string>([v]);
      let cur: string | null = n.parent;
      while (cur) {
        if (seen.has(cur)) {
          problems.add(`存在环: ${v} → … → ${cur}`);
          break;
        }
        seen.add(cur);
        cur = nodes[cur]?.parent ?? null;
      }
    }
    const dup = new Set<string>();
    for (const c of n.children) {
      if (dup.has(c)) problems.add(`节点 ${v} 的 children 里 ${c} 重复`);
      dup.add(c);
      if (!nodes[c]) {
        problems.add(`节点 ${v} 的 children 里的 ${c} 不存在`);
        continue;
      }
      if (nodes[c]!.parent !== v) {
        problems.add(`节点 ${c} 出现在 ${v}.children 里，但它的 parent 是 ${String(nodes[c]!.parent)}`);
      }
      // 同场景的父子：子版本号必须大于父版本号；跨场景（基于另一个功能的 v4 开发）不做数字约束
      if (scenarioOf(c) !== null && scenarioOf(c) === scenarioOf(v) && compareVersions(c, v) <= 0) {
        problems.add(`子节点 ${c} 的版本号不大于父节点 ${v}`);
      }
    }
    for (let i = 1; i < n.children.length; i++) {
      const prev = n.children[i - 1]!;
      const cur = n.children[i]!;
      if (compareVersions(prev, cur) > 0) {
        problems.add(`节点 ${v} 的 children 没按版本号升序: ${prev} 在 ${cur} 前面`);
      }
    }
  }
  for (const [v, n] of Object.entries(nodes)) {
    if (n.parent !== null && nodes[n.parent] && !nodes[n.parent]!.children.includes(v)) {
      problems.add(`节点 ${v} 的 parent 是 ${n.parent}，但它不在 ${n.parent}.children 里`);
    }
  }
  return [...problems];
}

/** 从 v 到根的链（含 v 与根）。 */
export function ancestors(tree: TreeFile, v: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let cur: string | null = v;
  while (cur && !seen.has(cur)) {
    out.push(cur);
    seen.add(cur);
    cur = tree.nodes[cur]?.parent ?? null;
  }
  return out;
}

/** 从 from 到 to 的树上的最短路径（含两端，必经 LCA）。 */
export function pathBetween(tree: TreeFile, from: string, to: string): string[] {
  if (from === to) return [from];
  const up = ancestors(tree, from);
  const down = ancestors(tree, to);
  const downSet = new Set(down);
  const common = up.find((x) => downSet.has(x));
  if (!common) throw badInput(`版本 ${from} 与 ${to} 不在同一棵依赖树里，没有可走的路径`);
  const i = up.indexOf(common);
  const j = down.indexOf(common);
  return [...up.slice(0, i + 1), ...down.slice(0, j).reverse()];
}

/** 路径 → 跳（path[i-1] → path[i] 对应的分支名）。 */
export function hopsOf(tree: TreeFile, path: readonly string[]): Hop[] {
  const hops: Hop[] = [];
  for (let i = 1; i < path.length; i++) {
    hops.push({
      from: path[i - 1]!,
      to: path[i]!,
      branch: branchName(tree.branchPrefix, path[i]!),
    });
  }
  return hops;
}

/** 一个节点的兄弟（按版本号升序，不含自己）。 */
export function siblingsOf(tree: TreeFile, v: string): string[] {
  const n = tree.nodes[v];
  if (!n || n.parent === null) return [];
  const p = tree.nodes[n.parent];
  if (!p) return [];
  return sortVersions(p.children.filter((c) => c !== v));
}

/**
 * 按 done 的流转规则算「下一站」：
 *   1. 有 active 子节点 → 版本号最小的那个；
 *   2. 只有 planned 子节点 → planned 提示（--spawn-next 才会创建并进入）；
 *   3. 无子节点 → 沿父链向上找最近的 active 兄弟（经父节点中转）；只有 planned 兄弟则提示；
 *   4. 回溯到根仍无 → 回根，complete。
 */
export function planNext(tree: TreeFile, current: string): NextPlan {
  const node = tree.nodes[current];
  if (!node) throw notFound(`依赖树里没有版本 ${current}`);
  const kids = node.children.filter((c) => tree.nodes[c]);

  const activeKids = sortVersions(kids.filter((c) => tree.nodes[c]!.status === 'active'));
  if (activeKids.length) {
    const target = activeKids[0]!;
    return { kind: 'child', target, path: pathBetween(tree, current, target) };
  }
  const plannedKids = sortVersions(kids.filter((c) => tree.nodes[c]!.status === 'planned'));
  if (plannedKids.length) {
    return { kind: 'planned-child', target: plannedKids[0]!, path: [current], planned: plannedKids };
  }

  let cameFrom = current;
  let a = node.parent;
  while (a) {
    const parent = tree.nodes[a];
    if (!parent) break;
    const sibs = parent.children.filter((c) => c !== cameFrom && tree.nodes[c]);
    const active = sortVersions(sibs.filter((c) => tree.nodes[c]!.status === 'active'));
    if (active.length) {
      const target = active[0]!;
      return { kind: 'sibling', target, path: pathBetween(tree, current, target), via: a };
    }
    const planned = sortVersions(sibs.filter((c) => tree.nodes[c]!.status === 'planned'));
    if (planned.length) {
      return { kind: 'planned-sibling', target: planned[0]!, path: [current], planned, via: a };
    }
    cameFrom = a;
    a = parent.parent;
  }
  return { kind: 'complete', target: tree.root, path: pathBetween(tree, current, tree.root) };
}
