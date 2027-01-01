// version.show —— 单个版本的完整现场（「加载这个分支」）。
//
// 面板里选一个版本 / `@` 一个版本，先跑这一条拿到事实（不必先切分支），
// 再基于这些事实提问；AI 也可以先 show 再回答。全部只读，不动工作区、不改 tree.json。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as inspect from '../inspect.js';
import type { VersionShowResult } from '../inspect.js';

const input = z.object({
  version: z.string().describe('版本号（<场景>/vN，可只写场景名取该场景最新版本）'),
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录）'),
  commits: z.number().int().min(1).max(50).optional().describe('列出最近多少个提交（默认 12，上限 50）'),
});

function renderShow(r: VersionShowResult): string {
  const lines: string[] = [];
  lines.push(`版本 ${r.version}（${r.status}）${r.title ? `《${r.title}》` : ''}${r.current ? '  ← 当前' : ''}`);
  lines.push(
    r.branchExists
      ? `分支 ${r.branch}  HEAD ${r.head?.slice(0, 7) ?? '?'}`
      : `分支 ${r.branch} 不存在（${r.status === 'planned' ? 'planned：还没建分支' : '可能需要 doctor --fix'}）`,
  );
  lines.push(
    `树上位置: 父 ${r.parent ?? '（根）'} · 子 ${r.children.join(', ') || '无'} · 兄弟 ${r.siblings.join(', ') || '无'}`,
  );
  if (r.diffStat) {
    lines.push(
      `相对起点 ${(r.baseCommit ?? '').slice(0, 7)}: ${r.totalCommits ?? r.commits.length} 个提交，` +
        `${r.diffStat.files} 个文件（+${r.diffStat.additions} −${r.diffStat.deletions}）`,
    );
  }
  if (r.commits.length) {
    lines.push('提交:');
    for (const c of r.commits) lines.push(`  ${c.short}  ${c.date.slice(0, 10)}  ${c.subject}`);
    if ((r.totalCommits ?? 0) > r.commits.length) lines.push(`  … 还有 ${(r.totalCommits ?? 0) - r.commits.length} 个`);
  }
  if (r.files.length) {
    lines.push('改动文件:');
    for (const f of r.files) lines.push(`  ${f.path}  +${f.additions} −${f.deletions}`);
  }
  lines.push(r.current ? `工作区: 停在这个分支${r.dirty ? '（有未提交改动）' : '（干净）'}` : '工作区: 不在这个分支上');
  if (r.problems.length) {
    lines.push('拓扑告警:');
    for (const p of r.problems) lines.push(`  ! ${p}`);
  }
  return lines.join('\n');
}

const runImpl = (ctx: ActionInput<typeof input>) =>
  inspect.versionShow(ctx.version, { commits: ctx.commits }, repoCwd(ctx.repo));

export class VersionShowAction extends ActionBase<typeof input> {
  @action({
    id: 'version.show',
    cli: ['show'],
    http: ['GET', '/api/version/show/:version'],
    summary: '加载一个版本：树上的位置 + 分支现状 + 相对起点的提交与改动（只读，不必先切分支）',
    args: ['version'],
    input,
    render: renderShow,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

