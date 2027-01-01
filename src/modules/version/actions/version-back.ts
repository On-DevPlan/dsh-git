// version.back —— 回退到父版本（不改状态）。等价 switch --parent；当前已是根版本时报错。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as service from '../service.js';
import type { SwitchResult } from '../service.js';

const input = z.object({
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录）'),
  force: z.boolean().optional().describe('工作区有改动时自动 git stash（否则拒绝）'),
});

function renderBack(r: SwitchResult): string {
  const lines: string[] = [];
  if (r.warning) lines.push(`警告: ${r.warning}`);
  for (const h of r.hops) lines.push(`→ checkout ${h.branch}`);
  const title = r.title ? `  ${r.title}` : '';
  lines.push(`已回退到父版本: ${r.version}${title}  [${r.status}]`);
  if (r.hops.length) lines.push(`  路径: ${r.path.join(' → ')}`);
  if (r.stashed) lines.push('  ! 工作区改动已自动 git stash（--force）');
  if (r.recentCommit) lines.push(`  最近提交: ${r.recentCommit}`);
  return lines.join('\n');
}

const runImpl = (ctx: ActionInput<typeof input>) => service.back({ force: ctx.force }, repoCwd(ctx.repo));

export class VersionBackAction extends ActionBase<typeof input> {
  @action({
    id: 'version.back',
    cli: ['back'],
    http: ['POST', '/api/version/back'],
    summary: '回退到父版本（不改状态，等价 switch --parent）',
    input,
    render: renderBack,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

