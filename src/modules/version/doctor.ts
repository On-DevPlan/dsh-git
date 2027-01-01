// dsh-git 的一致性体检：树结构 / 分支 / 元数据入库 / .gitignore / 备份与快照。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as git from './git.js';
import * as treeLib from './tree.js';
import { TREE_BAK, TREE_FILE, type DoctorIssue, type TreeFile } from './types.js';

export interface DoctorOptions {
  fix?: boolean;
}

export interface DoctorResult {
  ok: boolean;
  errors: number;
  warnings: number;
  issues: DoctorIssue[];
  fixed: string[];
}

/** 跑一遍全部检查；--fix 能自动修的就顺手修掉（不 commit）。 */
export async function doctor(opts: DoctorOptions = {}, cwd = process.cwd()): Promise<DoctorResult> {
  const issues: DoctorIssue[] = [];
  const fixed: string[] = [];
  const isRepo = await git.isGitRepo(cwd);
  const raw = treeLib.readTreeRaw(cwd);
  let tree: TreeFile | undefined;

  if (raw.state === 'ok' && raw.tree) {
    tree = raw.tree;
  } else if (raw.state === 'corrupt') {
    const rec = treeLib.recoverTreeFromBackup(cwd);
    if (opts.fix && rec) {
      treeLib.saveTree(cwd, rec.tree);
      tree = rec.tree;
      fixed.push(`从 ${rec.source === 'bak' ? 'tree.json.bak' : '外部快照'} 恢复了损坏的 tree.json`);
      issues.push({ level: 'info', code: 'tree.recovered', message: `tree.json 损坏，已从 ${rec.source} 恢复` });
    } else {
      issues.push({
        level: 'error',
        code: 'tree.corrupt',
        message: `tree.json 损坏: ${raw.error ?? '非法 JSON'}`,
        fix: 'dsh-git doctor --fix（从 .bak/外部快照恢复）或 dsh-git import <file>',
      });
    }
  } else {
    issues.push({
      level: 'error',
      code: 'tree.missing',
      message: 'tree.json 不存在（.bak / 外部快照也没有）',
      fix: 'dsh-git init 或 dsh-git import <file>',
    });
  }

  if (tree) {
    for (const p of treeLib.validateTree(tree)) {
      issues.push({ level: 'error', code: 'tree.schema', message: p });
    }

    // 分支：active/done 节点都要有分支；树外版本分支要提示
    const branches = isRepo ? await git.listBranches(cwd) : [];
    const branchSet = new Set(branches);
    for (const [v, n] of Object.entries(tree.nodes)) {
      if (n.status === 'planned' || n.status === 'abandoned') continue;
      const b = treeLib.branchName(tree.branchPrefix, v);
      if (branchSet.has(b)) continue;
      const parentBranch = n.parent ? treeLib.branchName(tree.branchPrefix, n.parent) : '';
      issues.push({
        level: 'error',
        code: 'branch.missing',
        message: `节点 ${v} 状态是 ${n.status}，但分支 ${b} 不存在`,
        fix: parentBranch ? `git branch ${b} ${parentBranch}` : `git branch ${b}`,
      });
    }
    for (const b of branches) {
      const v = treeLib.versionOfBranch(tree.branchPrefix, b);
      if (v && !tree.nodes[v]) {
        issues.push({ level: 'warn', code: 'branch.extra', message: `存在树外版本分支: ${b}（不在 tree.json 里）` });
      }
    }

    // 元数据不入库铁律：tree.json 不能出现在 git ls-files 里
    if (isRepo) {
      const tracked = await git.lsFiles(cwd, TREE_FILE);
      if (tracked.length) {
        if (opts.fix) {
          await git.gitTry(cwd, ['rm', '--cached', '--', TREE_FILE]);
          fixed.push('已 git rm --cached tree.json（未提交，请自行 git commit）');
          issues.push({
            level: 'info',
            code: 'meta.tracked.fixed',
            message: '元数据被纳入版本控制: tree.json 曾在 git ls-files 里 → 已 git rm --cached tree.json',
          });
        } else {
          issues.push({
            level: 'error',
            code: 'meta.tracked',
            message: '元数据被纳入版本控制: tree.json 出现在 git ls-files 里（不该入库）',
            fix: 'git rm --cached tree.json 并确认 .gitignore 含 tree.json',
          });
        }
      }
    }

    // .gitignore
    const missing = treeLib.gitignoreMissing(cwd);
    if (missing.length) {
      if (opts.fix) {
        treeLib.ensureGitignore(cwd);
        fixed.push(`已补 .gitignore: ${missing.join(', ')}`);
        issues.push({
          level: 'info',
          code: 'meta.ignore.fixed',
          message: `.gitignore 原本缺少 ${missing.join(', ')} → 已补写`,
        });
      } else {
        issues.push({
          level: 'error',
          code: 'meta.ignore',
          message: `.gitignore 缺少忽略项: ${missing.join(', ')}`,
          fix: '在 .gitignore 加入 tree.json / tree.json.bak / .dsh-git/ / guide.txt（或 dsh-git doctor --fix）',
        });
      }
    }

    // 外部快照
    const snapPath = treeLib.snapshotPath(cwd);
    if (!existsSync(snapPath)) {
      if (opts.fix) {
        treeLib.writeSnapshot(cwd, tree);
        fixed.push('已写入外部快照');
        issues.push({ level: 'info', code: 'snapshot.fixed', message: '外部快照不存在 → 已写入' });
      } else {
        issues.push({
          level: 'warn',
          code: 'snapshot.missing',
          message: `外部快照不存在: ${snapPath}`,
          fix: 'dsh-git doctor --fix',
        });
      }
    } else {
      let snapTree: TreeFile | null = null;
      try {
        snapTree = treeLib.parseTree(readFileSync(snapPath, 'utf8'));
      } catch {
        snapTree = null;
      }
      if (!snapTree) {
        if (opts.fix) {
          treeLib.writeSnapshot(cwd, tree);
          fixed.push('已重写损坏的外部快照');
          issues.push({ level: 'info', code: 'snapshot.fixed', message: '外部快照损坏 → 已重写' });
        } else {
          issues.push({
            level: 'warn',
            code: 'snapshot.corrupt',
            message: `外部快照损坏: ${snapPath}`,
            fix: 'dsh-git doctor --fix',
          });
        }
      } else if (JSON.stringify(snapTree) !== JSON.stringify(tree)) {
        if (opts.fix) {
          treeLib.writeSnapshot(cwd, tree);
          fixed.push('已刷新外部快照');
          issues.push({ level: 'info', code: 'snapshot.fixed', message: '外部快照与 tree.json 不一致 → 已刷新' });
        } else {
          issues.push({
            level: 'warn',
            code: 'snapshot.diff',
            message: '外部快照与 tree.json 不一致',
            fix: 'dsh-git doctor --fix（以 tree.json 为准刷新快照）',
          });
        }
      }
    }

    // .bak（备份是写入前的上一版；只校验能解析，不同属正常）
    const bakPath = join(cwd, TREE_BAK);
    if (existsSync(bakPath)) {
      let bakTree: TreeFile | null = null;
      let bakErr = '';
      try {
        bakTree = treeLib.parseTree(readFileSync(bakPath, 'utf8'));
      } catch (e) {
        bakErr = (e as Error).message;
      }
      if (!bakTree) {
        issues.push({ level: 'warn', code: 'backup.corrupt', message: `tree.json.bak 无法解析: ${bakErr}` });
      } else if (JSON.stringify(bakTree) !== JSON.stringify(tree)) {
        issues.push({
          level: 'info',
          code: 'backup.diff',
          message: 'tree.json.bak 与当前 tree.json 不同（备份保留上一版，属正常）',
        });
      }
    }
  }

  const errors = issues.filter((i) => i.level === 'error').length;
  const warnings = issues.filter((i) => i.level === 'warn').length;
  return { ok: errors === 0, errors, warnings, issues, fixed };
}
