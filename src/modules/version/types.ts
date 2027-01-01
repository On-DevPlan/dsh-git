// dsh-git 的数据模型与常量。
//
// 核心思想「分支即版本」：一个 Git 分支 = 一个版本；版本之间的父子关系
// 记在本地 tree.json 里（被 .gitignore 忽略，不进入任何分支的提交）。
// 术语与字段的完整说明见 guide.ts（init 时写到执行目录的 guide.txt）。

/** 版本状态：计划中（未建分支） / 进行中（分支已建） / 已完成 / 已放弃。 */
export type VersionStatus = 'planned' | 'active' | 'done' | 'abandoned';

export const STATUSES: readonly VersionStatus[] = ['planned', 'active', 'done', 'abandoned'];

/** 版本号规则：语义化（v1 / v1.2 / v1.2.3）、整数序列（v1）、日期（v2026.12.27）。 */
export type VersionScheme = 'semver' | 'integer' | 'date';

export const SCHEMES: readonly VersionScheme[] = ['semver', 'integer', 'date'];

/** tree.json 里的一个版本节点。 */
export interface TreeNode {
  parent: string | null;
  children: string[];
  status: VersionStatus;
  title?: string;
  completedAt?: string;
  /** 放弃时间（status=abandoned 时记）。 */
  abandonedAt?: string;
  /** new 时的起点 commit（父分支当时的 HEAD）：用来判断「分支上有没有新提交」。 */
  baseCommit?: string;
  /** done 时记录的分支 HEAD commit（完成这个版本时的快照）。 */
  commit?: string;
}

/** tree.json 的整体形状（schemaVersion 1）。 */
export interface TreeFile {
  schemaVersion: 1;
  root: string;
  branchPrefix: string;
  versionScheme: VersionScheme;
  updatedAt: string;
  nodes: Record<string, TreeNode>;
}

/** .dsh-git/config.json：init 时写入的本地配置。 */
export interface ReadVConfig {
  branchPrefix: string;
  versionScheme: VersionScheme;
  remoteName: string;
}

export const DEFAULT_CONFIG: ReadVConfig = {
  branchPrefix: '',
  versionScheme: 'semver',
  remoteName: 'origin',
};

export const TREE_FILE = 'tree.json';
export const TREE_BAK = 'tree.json.bak';
export const GUIDE_FILE = 'guide.txt';
export const LOCAL_DIR = '.dsh-git';
export const CONFIG_FILE = 'config.json';
export const HISTORY_FILE = 'history.log';

/** .gitignore 必须包含的条目（tree.json 是铁律，其余同属本地元数据/说明书）。 */
export const IGNORE_ENTRIES = ['tree.json', 'tree.json.bak', '.dsh-git/', 'guide.txt'] as const;

/** 默认 .gitignore（v0 分支的唯一文件）。 */
export const DEFAULT_GITIGNORE = [
  '# dsh-git 本地元数据，不入库',
  'tree.json',
  'tree.json.bak',
  '.dsh-git/',
  'guide.txt',
  '',
  '# 常规',
  'node_modules/',
  '.DS_Store',
  '',
].join('\n');

/** 一次「下一站」计算的结论（done / next 共用同一套算法）。 */
export type NextKind = 'child' | 'planned-child' | 'sibling' | 'planned-sibling' | 'complete';

export interface NextPlan {
  kind: NextKind;
  /** 下一站要去的版本；planned-* 时是建议先创建的版本，complete 时是根版本。 */
  target: string;
  /** 将执行的切换路径（含起点与终点）；planned-* 且尚未创建时只有起点（原地不动）。 */
  path: string[];
  /** planned-* 时列出所有 planned 候选（升序）。 */
  planned?: string[];
  /** 经哪个父/祖先版本中转（sibling / planned-sibling 时有）。 */
  via?: string;
}

/** 切换路径的一跳。 */
export interface Hop {
  from: string;
  to: string;
  branch: string;
}

/** 一次逐跳切换的结果：走过的完整路径与每一跳。 */
export interface PathCheckout {
  path: string[];
  hops: Hop[];
}

/** doctor 的一条检查结果。 */
export interface DoctorIssue {
  level: 'error' | 'warn' | 'info';
  code: string;
  message: string;
  fix?: string;
}
