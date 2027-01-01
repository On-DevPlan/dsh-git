// version.switch —— 切到目标版本：逐跳（兄弟必经父节点），或 --parent / --next / --prev 简写。
//
// 切换是唯一会改变工作区内容的操作，所以它比其它命令多两道闸：
// 可操作闸门（merge/rebase/detached 拒绝）+ 脏工作区检查（--force 才自动 stash）。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as service from '../service.js';
import type { SwitchResult } from '../service.js';

const input = z.object({
  version: z.string().optional().describe('目标版本号（也可用 --parent / --next / --prev 简写）'),
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录）'),
  parent: z.boolean().optional().describe('切到父版本（等价 back）'),
  next: z.boolean().optional().describe('切到下一个兄弟版本'),
  prev: z.boolean().optional().describe('切到上一个兄弟版本'),
  force: z.boolean().optional().describe('工作区有改动时自动 git stash（否则拒绝）'),
  direct: z.boolean().optional().describe('逃生阀：跳过逐跳直接 git checkout（会打警告），仅供排障'),
});

function renderSwitch(r: SwitchResult): string {
  const lines: string[] = [];
  if (r.warning) lines.push(`警告: ${r.warning}`);
  if (!r.hops.length) lines.push(`已经在 ${r.version} 上。`);
  for (const h of r.hops) lines.push(`→ checkout ${h.branch}`);
  const title = r.title ? `  ${r.title}` : '';
  lines.push(`现在在: ${r.version}${title}  [${r.status}]  分支 ${r.currentBranch}`);
  if (r.hops.length) lines.push(`  路径: ${r.path.join(' → ')}`);
  if (r.stashed) lines.push('  ! 工作区改动已自动 git stash（--force）');
  if (r.recentCommit) lines.push(`  最近提交: ${r.recentCommit}`);
  return lines.join('\n');
}

const runImpl = (ctx: ActionInput<typeof input>) =>
  service.switchVersion(
    {
      version: ctx.version,
      parent: ctx.parent,
      next: ctx.next,
      prev: ctx.prev,
      force: ctx.force,
      direct: ctx.direct,
    },
    repoCwd(ctx.repo),
  );

export class VersionSwitchAction extends ActionBase<typeof input> {
  @action({
    id: 'version.switch',
    cli: ['switch'],
    http: ['POST', '/api/version/switch'],
    summary: '切到目标版本：<version> 或 --parent / --next / --prev 四选一，沿依赖树逐跳切换',
    args: ['version'],
    input,
    render: renderSwitch,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

