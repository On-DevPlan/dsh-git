// version.next —— 预览下一站（按 done 的流转算法）：不改状态、不切换。
//
// 面板/客户端可在「完成版本」前先预览：下一站是子版本、兄弟（经父节点）还是回根。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as service from '../service.js';
import type { NextResult } from '../service.js';

const input = z.object({
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录）'),
});

function renderNext(r: NextResult): string {
  const lines: string[] = [];
  lines.push(`当前: ${r.from}`);
  lines.push(
    `下一站: ${r.target}（${r.kind}${r.via ? `，经 ${r.via} 中转` : ''}）${r.executable ? '' : ' — 尚未创建'}`,
  );
  if (r.hops.length) {
    lines.push(`路径: ${r.path.join(' → ')}`);
    for (const h of r.hops) lines.push(`→ checkout ${h.branch}`);
  }
  lines.push(r.notice);
  return lines.join('\n');
}

const runImpl = (ctx: ActionInput<typeof input>) => service.nextStation(repoCwd(ctx.repo));

export class VersionNextAction extends ActionBase<typeof input> {
  @action({
    id: 'version.next',
    cli: ['next'],
    http: ['GET', '/api/version/next'],
    summary: '按 done 的算法预览下一站与将执行的切换路径（不标记完成、不切换）',
    input,
    render: renderNext,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

