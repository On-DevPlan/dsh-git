// version.done —— 完成当前版本：置 done → 算下一站 → 沿树逐跳切过去。
//
// done 是整条工作流的主按钮：它同时做三件事（登记完成 / 记下 HEAD / 自动流转），
// 所以它比其它命令多两道预检：工作区必须干净（或 --commit 自动提交）、
// 当前分支必须在树上且状态是 active（已 done 的只允许 --spawn-next 续跑）。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as service from '../service.js';
import type { DoneResult } from '../service.js';

const input = z.object({
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录）'),
  commit: z.boolean().optional().describe('工作区有改动时自动 git add -A + git commit'),
  message: z.string().optional().describe('配合 --commit 指定提交信息（默认 chore(dsh-git): 完成 <版本>）'),
  'require-clean': z.boolean().optional().describe('连未跟踪文件也不允许存在（否则只把已跟踪改动算脏）'),
  'spawn-next': z.boolean().optional().describe('下一站只有 planned 节点时，自动建分支并进入'),
});

function renderDone(r: DoneResult): string {
  const lines: string[] = [`已完成 ${r.completed}（status: done）`];
  if (r.committed.committed) lines.push(`  已提交: ${r.committed.message}`);
  if (r.commit) lines.push(`  记录 commit: ${r.commit.slice(0, 7)}`);
  for (const w of r.warnings ?? []) lines.push(`⚠ ${w}`);
  for (const h of r.hops) lines.push(`→ checkout ${h.branch}`);
  lines.push(r.stayed ? `现在仍在: ${r.finalVersion}（未切换）` : `现在在: ${r.finalVersion}  分支 ${r.finalBranch}`);
  if (r.spawned) lines.push(`  已自动创建下一站: ${r.spawned.version}（分支 ${r.spawned.branch}，父 ${r.spawned.parent}）`);
  lines.push(r.notice);
  return lines.join('\n');
}

const runImpl = (ctx: ActionInput<typeof input>) =>
  service.done(
    {
      commit: ctx.commit,
      message: ctx.message,
      requireClean: ctx['require-clean'],
      spawnNext: ctx['spawn-next'],
    },
    repoCwd(ctx.repo),
  );

export class VersionDoneAction extends ActionBase<typeof input> {
  @action({
    id: 'version.done',
    cli: ['done'],
    http: ['POST', '/api/version/done'],
    summary: '完成当前版本：置 done、算下一站（子版本 / 兄弟经父节点 / 回根）并沿树逐跳切换',
    input,
    render: renderDone,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

