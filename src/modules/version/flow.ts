// dsh-git 的公共流转层：可操作闸门、逐跳切换出口、脏工作区检查、主文件恢复提示。
//
// 写操作（service.ts）与读操作（ops.ts）共用这里；「切换路径铁律」唯一出口是
// checkoutAlongPath —— 任何切分支都经过它（--direct 逃生阀除外）。
import { blocked, conflict, external } from '../../core/errors/index.js';
import * as git from './git.js';
import * as treeLib from './tree.js';
import type { Hop, PathCheckout, TreeFile } from './types.js';

/** 主文件缺失、从 .bak/外部快照恢复时的提示载荷。 */
export interface Restored {
  from: 'bak' | 'snapshot';
}

export function restoredOf(loaded: treeLib.LoadedTree): Restored | undefined {
  return loaded.recovered ? { from: loaded.source as 'bak' | 'snapshot' } : undefined;
}

/** 当前分支对应的树内版本；不在树里（或 detached）就是 null。 */
export function versionAtBranch(tree: TreeFile, branch: string | null): string | null {
  if (!branch) return null;
  const v = treeLib.versionOfBranch(tree.branchPrefix, branch);
  return v && tree.nodes[v] ? v : null;
}

/** 除了 status 之外，所有命令先过这道闸：rebase / merge / detached HEAD 时拒绝。 */
export async function guardOperable(cwd: string): Promise<void> {
  const op = await git.inProgressOp(cwd);
  if (op) {
    throw blocked(
      `当前处于 ${op} 进行中，除 \`dsh-git status\` 外的 dsh-git 命令一律拒绝。先完成或中止 ${op}。`,
    );
  }
  if ((await git.currentBranch(cwd)) === null) {
    throw blocked(
      '当前处于 detached HEAD，除 `dsh-git status` 外的 dsh-git 命令一律拒绝。先切回某个版本分支（git checkout <版本>）。',
    );
  }
}

/**
 * 逐跳切换的唯一出口：从 from 到 to 按树上的最短路径（必经 LCA）逐跳 checkout。
 * 兄弟之间天然是 from → 父 → 兄弟。中途失败停在原地并报告当前位置，不回滚。
 */
export async function checkoutAlongPath(
  cwd: string,
  tree: TreeFile,
  from: string,
  to: string,
): Promise<PathCheckout> {
  const path = treeLib.pathBetween(tree, from, to);
  const hops: Hop[] = [];
  for (let i = 1; i < path.length; i++) {
    const prev = path[i - 1]!;
    const hop = path[i]!;
    const pn = tree.nodes[prev];
    if (!pn || (pn.parent !== hop && !pn.children.includes(hop))) {
      throw conflict(`内部错误: ${prev} → ${hop} 不是依赖树上的父子边（逐跳切换被拒绝）`);
    }
    const branch = treeLib.branchName(tree.branchPrefix, hop);
    try {
      await git.checkout(cwd, branch);
    } catch (e) {
      const now = (await git.currentBranch(cwd)) ?? '(detached)';
      throw external(
        `逐跳切换在 ${prev} → ${hop}（分支 ${branch}）时失败: ${(e as Error).message}\n已停在: ${now}（不回滚）。修复后重试。`,
      );
    }
    hops.push({ from: prev, to: hop, branch });
    treeLib.appendHistory(cwd, `checkout ${branch} (${prev} → ${hop})`);
  }
  return { path, hops };
}

/** 切换前的脏工作区检查：脏则拒绝（--force 自动 stash）。 */
export async function ensureCleanForSwitch(cwd: string, force: boolean): Promise<{ stashed: boolean }> {
  const tracked = await git.statusLines(cwd, false);
  if (!tracked.length) return { stashed: false };
  if (!force) {
    const preview = tracked
      .slice(0, 12)
      .map((l) => `  ${l}`)
      .join('\n');
    const more = tracked.length > 12 ? `\n  … 还有 ${tracked.length - 12} 处` : '';
    throw blocked(
      `工作区有未提交的改动，拒绝切换:\n${preview}${more}\n先提交或 git stash 后再切换；或加 --force 自动 stash。`,
    );
  }
  const stashed = await git.stash(cwd, 'dsh-git: auto stash before switch');
  return { stashed };
}
