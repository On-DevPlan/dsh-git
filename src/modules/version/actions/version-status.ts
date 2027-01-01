// version.status —— 当前版本的完整现状：分支/版本、父子兄弟、脏净、ahead/behind、
// tree.json 来源、告警与建议。rebase/merge/detached HEAD 下也能用（它是排障入口）。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as ops from '../ops.js';
import type { StatusResult } from '../ops.js';

const input = z.object({
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录）'),
});

function renderStatus(r: StatusResult): string {
  const lines: string[] = [];
  if (r.version) {
    const title = r.title ? `  ${r.title}` : '';
    lines.push(`当前: ${r.version}（${r.status}）${title}   分支: ${r.branch}`);
    lines.push(
      `  父: ${r.parent ?? '（根）'}   子: ${r.children.length ? r.children.join(', ') : '（无）'}   兄弟: ${r.siblings.length ? r.siblings.join(', ') : '（无）'}`,
    );
  } else {
    lines.push(`当前分支: ${r.branch ?? '（detached HEAD）'}（不在依赖树里）`);
  }
  lines.push(r.worktree.clean ? '工作区: 干净' : `工作区: 脏（${r.worktree.files.length} 处已跟踪改动）`);
  if (r.worktree.untracked.length) lines.push(`  未跟踪文件: ${r.worktree.untracked.length} 个`);
  lines.push(
    r.upstream
      ? `上游: ${r.upstream.upstream}（ahead ${r.upstream.ahead}，behind ${r.upstream.behind}）`
      : '上游: 无',
  );
  const src =
    r.tree.recoveredFrom === 'bak'
      ? '从 tree.json.bak 自动恢复'
      : r.tree.recoveredFrom === 'snapshot'
        ? '从外部快照自动恢复'
        : r.tree.source === 'main'
          ? '主文件（main）'
          : r.tree.state;
  lines.push(`tree.json: ${src} · 更新于 ${r.tree.updatedAt ?? '（未知）'}`);
  if (r.warnings.length) {
    lines.push('告警:');
    for (const w of r.warnings) lines.push(`  [${w.level}] ${w.message}`);
  }
  if (r.suggestions.length) {
    lines.push('建议:');
    for (const s of r.suggestions) lines.push(`  - ${s}`);
  }
  return lines.join('\n');
}

const runImpl = (ctx: ActionInput<typeof input>) => ops.statusInfo(repoCwd(ctx.repo));

export class VersionStatusAction extends ActionBase<typeof input> {
  @action({
    id: 'version.status',
    cli: ['status'],
    http: ['GET', '/api/version/status'],
    summary: '当前版本现状：分支/版本、父子兄弟、工作区脏净、ahead/behind、tree.json 来源、告警与建议',
    input,
    render: renderStatus,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

