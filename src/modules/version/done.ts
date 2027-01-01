// dsh-git 的 done：完成当前版本 → 算下一站 → 沿树逐跳切换（兄弟经父节点中转）。
import { blocked, conflict } from '../../core/errors/index.js';
import { checkoutAlongPath, guardOperable, restoredOf, versionAtBranch, type Restored } from './flow.js';
import * as git from './git.js';
import * as treeLib from './tree.js';
import type { Hop, NextPlan } from './types.js';

// ---- done ----

export interface DoneOptions {
  commit?: boolean;
  message?: string;
  requireClean?: boolean;
  spawnNext?: boolean;
}

export interface DoneResult {
  ok: true;
  completed: string;
  completedAt: string;
  status: 'done';
  next: NextPlan;
  path: string[];
  hops: Hop[];
  finalVersion: string;
  finalBranch: string;
  stayed: boolean;
  spawned?: { version: string; branch: string; parent: string };
  committed: { committed: boolean; message?: string };
  /** 本版本完成时记进 tree.json 的 HEAD commit（node.commit）。 */
  commit?: string;
  /** 版本/分支校验的提醒（空版本、提交信息提到别的版本等）；不影响 done 成功。 */
  warnings: string[];
  notice: string;
  treeRestored?: Restored;
}

/** 完成当前版本：置 done → 算下一站 → 逐跳切过去。 */
export async function done(opts: DoneOptions, cwd = process.cwd()): Promise<DoneResult> {
  await guardOperable(cwd);
  const loaded = treeLib.loadTree(cwd);
  const tree = loaded.tree;
  const curBranch = await git.currentBranch(cwd);
  const version = versionAtBranch(tree, curBranch);
  if (!version) {
    throw blocked(`当前分支 ${curBranch ?? '(detached)'} 不在依赖树里，不能用 done。先 switch 到树里某个版本分支。`);
  }
  const node = tree.nodes[version]!;
  // 已经 done 的版本，只有 --spawn-next 这一种续跑：done 时下一站还是 planned 留在原地，
  // 之后加 --spawn-next 重跑，把 planned 的下一站建分支并切过去。
  const resuming = node.status === 'done' && opts.spawnNext === true;
  if (node.status !== 'active' && !resuming) {
    const why =
      node.status === 'done'
        ? '已经 done 过了（下一站若是 planned，可加 --spawn-next 续跑）'
        : node.status === 'planned'
          ? '还是 planned（分支未建）'
          : '已放弃（abandoned）';
    throw blocked(`当前版本 ${version} 状态是 ${node.status}（${why}），只有 active 才能 done。`);
  }

  // 工作区检查 / 自动提交
  const tracked = await git.statusLines(cwd, false);
  const all = await git.statusLines(cwd, true);
  let committed: { committed: boolean; message?: string } = { committed: false };
  if (opts.commit) {
    if (all.length) {
      await git.addAll(cwd);
      const msg = opts.message?.trim() || `chore(dsh-git): 完成 ${version}`;
      await git.commit(cwd, msg);
      committed = { committed: true, message: msg };
      treeLib.appendHistory(cwd, `commit ${version}: ${msg}`);
    }
  } else if (tracked.length) {
    const preview = tracked
      .slice(0, 12)
      .map((l) => `  ${l}`)
      .join('\n');
    const more = tracked.length > 12 ? `\n  … 还有 ${tracked.length - 12} 处` : '';
    throw blocked(
      `工作区有未提交的改动，不能 done:\n${preview}${more}\n先提交；或用 --commit --message "…" 自动提交。`,
    );
  }
  if (opts.requireClean) {
    const left = await git.statusLines(cwd, true);
    if (left.length) {
      const preview = left
        .slice(0, 12)
        .map((l) => `  ${l}`)
        .join('\n');
      const more = left.length > 12 ? `\n  … 还有 ${left.length - 12} 处` : '';
      throw blocked(`--require-clean: 工作区还有未跟踪文件/改动:\n${preview}${more}`);
    }
  }

  // 版本 ↔ 分支提交的对应关系：
  //   - new 时记了 baseCommit（父分支当时的 HEAD），done 时把分支 HEAD 记成 node.commit；
  //   - HEAD == baseCommit → 提醒「这个版本还没有任何新提交（空版本）」；
  //   - 分支上的提交信息提到了同场景的另一个版本（例：在 v3 分支上提交了 feat(x/v4)）→ 提醒。
  // 这些只是 warnings，不阻止 done（--json 里也能看到）。
  const head = await git.headSha(cwd);
  const warnings: string[] = [];
  if (node.status === 'active') {
    let base = node.baseCommit ?? null;
    if (!base && node.parent) {
      const pb = treeLib.branchName(tree.branchPrefix, node.parent);
      if (await git.branchExists(cwd, pb)) base = await git.revParse(cwd, pb);
    }
    if (head) node.commit = head;
    if (head && base) {
      if (head === base) {
        warnings.push(
          `当前版本 ${version} 的分支上还没有新提交（HEAD ${shortSha(head)} 与创建版本时相同）——这是一个空版本。`,
        );
      } else {
        const scenario = treeLib.scenarioOf(version);
        const flagged = new Set<string>();
        for (const c of await git.commitsBetween(cwd, base, head)) {
          for (const key of versionKeysIn(c.subject)) {
            if (key === version || flagged.has(c.subject)) continue;
            if (treeLib.scenarioOf(key) !== scenario) continue; // 提到别的场景（如父版本）不算错
            flagged.add(c.subject);
            warnings.push(`当前版本是 ${version}，但提交信息提到了 ${key}: ${c.subject}`);
          }
        }
      }
    }
  }

  if (node.status === 'active') {
    node.status = 'done';
    node.completedAt = new Date().toISOString();
  }

  let plan = treeLib.planNext(tree, version);
  let spawned: { version: string; branch: string; parent: string } | undefined;
  if ((plan.kind === 'planned-child' || plan.kind === 'planned-sibling') && opts.spawnNext) {
    const spawn = plan.target;
    const sn = tree.nodes[spawn]!;
    const sp = sn.parent!;
    const spawnBranch = treeLib.branchName(tree.branchPrefix, spawn);
    if (await git.branchExists(cwd, spawnBranch)) {
      throw conflict(`要创建的 ${spawn} 的分支 ${spawnBranch} 已存在，但它状态是 planned；先对齐状态（见 dsh-git doctor）。`);
    }
    const parentBranch = treeLib.branchName(tree.branchPrefix, sp);
    if (!(await git.branchExists(cwd, parentBranch))) {
      throw blocked(`父版本 ${sp} 的分支 ${parentBranch} 不存在，无法为 ${spawn} 建分支`);
    }
    await git.createBranch(cwd, spawnBranch, parentBranch);
    sn.status = 'active';
    spawned = { version: spawn, branch: spawnBranch, parent: sp };
    treeLib.appendHistory(cwd, `spawn ${spawn} (branch ${spawnBranch}, parent ${sp})`);
    plan = treeLib.planNext(tree, version);
  }

  treeLib.saveTree(cwd, tree);
  treeLib.appendHistory(cwd, `done ${version}`);

  let path = plan.path;
  let hops: Hop[] = [];
  let finalVersion = version;
  let stayed = false;
  let notice: string;

  if (plan.kind === 'planned-child' || plan.kind === 'planned-sibling') {
    stayed = true;
    notice = `下一站 ${(plan.planned ?? [plan.target]).join(' / ')} 还是 planned（分支未建）。用 \`dsh-git new <版本> --parent <父版本>\` 建分支，或重跑 \`dsh-git done --spawn-next\` 自动创建。`;
  } else {
    if (version !== plan.target) {
      const res = await checkoutAlongPath(cwd, tree, version, plan.target);
      path = res.path;
      hops = res.hops;
      finalVersion = plan.target;
    } else {
      path = [version];
    }
    notice =
      plan.kind === 'complete'
        ? `全树完成！已回到根版本 ${tree.root}。`
        : plan.kind === 'child'
          ? `进入子版本 ${plan.target}。`
          : `经 ${plan.via} 中转，进入兄弟版本 ${plan.target}。`;
  }

  return {
    ok: true,
    completed: version,
    completedAt: node.completedAt ?? new Date().toISOString(),
    status: 'done',
    next: plan,
    path,
    hops,
    finalVersion,
    finalBranch: treeLib.branchName(tree.branchPrefix, finalVersion),
    stayed,
    spawned,
    committed,
    ...(node.commit ? { commit: node.commit } : {}),
    warnings,
    notice,
    treeRestored: restoredOf(loaded),
  };
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** 提交信息里出现的版本 key（<场景>/vN 形态），如 feat(magpie-plugin-host/v4): … */
function versionKeysIn(subject: string): string[] {
  const out: string[] = [];
  const re = /[A-Za-z0-9][A-Za-z0-9._-]*\/v\d+(?:\.\d+)*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(subject)) !== null) {
    if (treeLib.parseVersionKey(m[0])) out.push(m[0]);
  }
  return out;
}

