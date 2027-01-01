// dsh-git 的 Git 操作层：只做「查得到什么算什么」与少量写操作，全部经 core/git 的
// runGit 出口（Windows / 路径 / 编码只在一处处理）。
//
// 约定：会失败且调用方无从处理的写操作（checkout / commit / push）失败抛 external，
// 错误消息带上 git 的 stderr；探测类（当前分支、是否有提交、远程计数）返回空值。
import { runGit } from '../../core/git/exec.js';
import { external } from '../../core/errors/index.js';

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** 跑一条 git 命令，不抛错。 */
export function gitTry(cwd: string, args: string[]): Promise<GitResult> {
  return runGit(args, { cwd });
}

/** 跑一条 git 命令，非 0 抛 external（消息带 stderr）。 */
export async function gitMust(cwd: string, args: string[]): Promise<string> {
  const r = await gitTry(cwd, args);
  if (r.code !== 0) {
    const detail = (r.stderr || r.stdout || '').trim();
    throw external(`git ${args.join(' ')} 失败: ${detail || `退出码 ${r.code}`}`);
  }
  return r.stdout;
}

/** 是否在一个 Git 工作区里。 */
export async function isGitRepo(cwd: string): Promise<boolean> {
  const r = await gitTry(cwd, ['rev-parse', '--is-inside-work-tree']);
  return r.code === 0 && r.stdout.trim() === 'true';
}

/** git init（生成的默认分支名由 git 配置决定，随后 init 会切到根版本分支）。 */
export async function gitInit(cwd: string): Promise<void> {
  await gitMust(cwd, ['init']);
}

/** 仓库根目录（git 的相对路径在这里统一成绝对路径）。 */
export async function topLevel(cwd: string): Promise<string | null> {
  const r = await gitTry(cwd, ['rev-parse', '--show-toplevel']);
  return r.code === 0 ? r.stdout.trim() : null;
}

/** .git 目录的绝对路径。 */
export async function gitDir(cwd: string): Promise<string | null> {
  const r = await gitTry(cwd, ['rev-parse', '--git-dir']);
  if (r.code !== 0) return null;
  const p = r.stdout.trim();
  return /^([a-zA-Z]:|[\\/])/.test(p) ? p : `${cwd.replace(/[\\/]+$/, '')}/${p}`;
}

/** 当前分支名；detached HEAD 或还没出生的分支返回 null。 */
export async function currentBranch(cwd: string): Promise<string | null> {
  const r = await gitTry(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (r.code !== 0) return null;
  const b = r.stdout.trim();
  return b || null;
}

/** 本地分支 name 是否存在。 */
export async function branchExists(cwd: string, branch: string): Promise<boolean> {
  const r = await gitTry(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
  return r.code === 0;
}

/** 所有本地分支名。 */
export async function listBranches(cwd: string): Promise<string[]> {
  const r = await gitTry(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
  if (r.code !== 0) return [];
  return r.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 仓库里有没有任何提交。 */
export async function hasAnyCommit(cwd: string): Promise<boolean> {
  const r = await gitTry(cwd, ['rev-list', '--count', '--all']);
  if (r.code !== 0) return false;
  return Number(r.stdout.trim() || '0') > 0;
}

/**
 * 工作区状态行（git status --porcelain）。
 * untracked=false 只看已跟踪文件的改动（默认的「脏」判定）；
 * untracked=true 连未跟踪文件一起看（--require-clean 用）。
 */
export async function statusLines(cwd: string, untracked: boolean): Promise<string[]> {
  const r = await gitTry(cwd, ['status', '--porcelain', `--untracked-files=${untracked ? 'normal' : 'no'}`]);
  if (r.code !== 0) return [];
  return r.stdout
    .split(/\r?\n/)
    .map((s) => s.replace(/\s+$/, ''))
    .filter(Boolean);
}

/** 合并/变基/拣选/还原进行中的操作名；没有就是 null。 */
export async function inProgressOp(cwd: string): Promise<string | null> {
  const dir = await gitDir(cwd);
  if (!dir) return null;
  const { existsSync } = await import('node:fs');
  const marks: [string, string][] = [
    ['MERGE_HEAD', 'merge'],
    ['REBASE_HEAD', 'rebase'],
    ['rebase-merge', 'rebase'],
    ['rebase-apply', 'rebase'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert'],
  ];
  for (const [file, label] of marks) {
    if (existsSync(`${dir}/${file}`)) return label;
  }
  return null;
}

/** 切到已有分支。 */
export async function checkout(cwd: string, branch: string): Promise<void> {
  await gitMust(cwd, ['checkout', branch]);
}

/** 开一个孤儿分支（git checkout --orphan）。 */
export async function checkoutOrphan(cwd: string, branch: string): Promise<void> {
  await gitMust(cwd, ['checkout', '--orphan', branch]);
}

/** 把暂存区清空（不删工作区文件）。 */
export async function unstageAll(cwd: string): Promise<void> {
  await gitTry(cwd, ['rm', '-rf', '--cached', '--ignore-unmatch', '.']);
}

/** 从 from 分支建一个不切换的新分支。 */
export async function createBranch(cwd: string, branch: string, from: string): Promise<void> {
  await gitMust(cwd, ['branch', branch, from]);
}

/** git add -- 指定路径。 */
export async function addPaths(cwd: string, paths: string[]): Promise<void> {
  await gitMust(cwd, ['add', '--', ...paths]);
}

/** git add -A（含未跟踪的新文件）。 */
export async function addAll(cwd: string): Promise<void> {
  await gitMust(cwd, ['add', '-A']);
}

/**
 * git commit -m message。没配置 user.name/email 时退回到 dsh-git 的身份重试一次，
 * 保证空环境（CI / 新机器）里 init / done --commit 也能落地。
 */
export async function commit(cwd: string, message: string): Promise<void> {
  const r = await gitTry(cwd, ['commit', '-m', message]);
  if (r.code === 0) return;
  const text = `${r.stdout}\n${r.stderr}`;
  const noIdentity = /Please tell me who you are|unable to auto-detect email|Author identity unknown|empty ident/i.test(
    text,
  );
  if (!noIdentity) {
    throw external(`git commit 失败: ${(r.stderr || r.stdout).trim() || `退出码 ${r.code}`}`);
  }
  await gitMust(cwd, [
    '-c',
    'user.name=dsh-git',
    '-c',
    'user.email=dsh-git@local',
    'commit',
    '-m',
    message,
  ]);
}

/** 某个路径是否被 git 跟踪（git ls-files）。 */
export async function lsFiles(cwd: string, path: string): Promise<string[]> {
  const r = await gitTry(cwd, ['ls-files', '--', path]);
  if (r.code !== 0) return [];
  return r.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 最近一条提交（oneline）；没有提交返回 null。 */
export async function recentCommit(cwd: string): Promise<string | null> {
  const r = await gitTry(cwd, ['log', '-1', '--oneline']);
  return r.code === 0 ? r.stdout.trim() || null : null;
}

/** 引用（分支/HEAD 等）指向的完整 commit sha；引用不存在返回 null。 */
export async function revParse(cwd: string, ref: string): Promise<string | null> {
  const r = await gitTry(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return r.code === 0 ? r.stdout.trim() || null : null;
}

/** 当前 HEAD 的完整 commit sha；分支还没有提交时返回 null。 */
export async function headSha(cwd: string): Promise<string | null> {
  return revParse(cwd, 'HEAD');
}

export interface CommitInfo {
  sha: string;
  subject: string;
}

/** from..to 之间的提交（新→旧），给 done 校验「分支上的提交属于哪个版本」用；失败返回 []。 */
export async function commitsBetween(cwd: string, from: string, to: string): Promise<CommitInfo[]> {
  const r = await gitTry(cwd, ['log', '--format=%H%x09%s', `${from}..${to}`]);
  if (r.code !== 0) return [];
  const out: CommitInfo[] = [];
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const tab = line.indexOf('\t');
    if (tab < 0) out.push({ sha: line.trim(), subject: '' });
    else out.push({ sha: line.slice(0, tab).trim(), subject: line.slice(tab + 1).trim() });
  }
  return out;
}

/** 与上游的 ahead/behind；没有上游返回 null。 */
export async function aheadBehind(cwd: string): Promise<{ upstream: string; ahead: number; behind: number } | null> {
  const up = await gitTry(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
  if (up.code !== 0) return null;
  const upstream = up.stdout.trim();
  const r = await gitTry(cwd, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']);
  if (r.code !== 0) return null;
  const [left, right] = r.stdout.trim().split(/\s+/);
  return { upstream, ahead: Number(right || '0'), behind: Number(left || '0') };
}

/** 把已跟踪文件的改动（含未跟踪）藏进 stash；没有可藏的返回 false。 */
export async function stash(cwd: string, message: string): Promise<boolean> {
  const r = await gitTry(cwd, ['stash', 'push', '-u', '-m', message]);
  if (r.code === 0) return !/No local changes to save/i.test(r.stdout);
  if (/No local changes to save/i.test(`${r.stdout}\n${r.stderr}`)) return false;
  throw external(`git stash 失败: ${(r.stderr || r.stdout).trim() || `退出码 ${r.code}`}`);
}

/** push -u remote branch。 */
export async function push(cwd: string, remote: string, branch: string): Promise<void> {
  await gitMust(cwd, ['push', '-u', remote, branch]);
}

/** 本地是否存在名为 name 的 remote。 */
export async function remoteExists(cwd: string, name: string): Promise<boolean> {
  const r = await gitTry(cwd, ['remote']);
  if (r.code !== 0) return false;
  return r.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .includes(name);
}

/** git ls-tree --name-only HEAD（init 后校验根分支只含 .gitignore）。 */
export async function headFiles(cwd: string): Promise<string[]> {
  const r = await gitTry(cwd, ['ls-tree', '-r', '--name-only', 'HEAD']);
  if (r.code !== 0) return [];
  return r.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}
