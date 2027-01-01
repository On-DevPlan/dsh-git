// version.abandon —— 标记放弃（保留分支与记录，不物理删除；需 --yes 二次确认）。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as service from '../service.js';
import type { AbandonResult } from '../service.js';

const input = z.object({
  version: z.string().describe('要放弃的版本号'),
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录）'),
  yes: z.boolean().optional().describe('二次确认（没有它拒绝执行）'),
});

function renderAbandon(r: AbandonResult): string {
  if (r.skipped) return `${r.version} 已经是 abandoned（跳过）${r.branchKept ? '，分支保留着' : ''}`;
  const lines = [`已标记放弃: ${r.version}（abandoned，分支${r.branchKept ? '保留' : '不存在'}）`];
  if (r.notice) lines.push(r.notice);
  return lines.join('\n');
}

const runImpl = (ctx: ActionInput<typeof input>) =>
  service.abandon({ version: ctx.version, yes: ctx.yes }, repoCwd(ctx.repo));

export class VersionAbandonAction extends ActionBase<typeof input> {
  @action({
    id: 'version.abandon',
    cli: ['abandon'],
    http: ['POST', '/api/version/abandon'],
    summary: '标记版本为放弃（abandoned）：保留分支与记录，不物理删除；需 --yes 二次确认',
    args: ['version'],
    input,
    render: renderAbandon,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

