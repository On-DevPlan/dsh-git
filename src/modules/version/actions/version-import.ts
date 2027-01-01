// version.import —— 导入拓扑：默认整体替换；--merge 按节点合并（冲突需 --yes）。
//
// 导入只改 tree.json，不动分支；导入后跑一次 doctor 看分支是否齐全（render 里点了这句）。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as ops from '../ops.js';
import type { ImportResult } from '../ops.js';

const input = z.object({
  file: z.string().describe('要导入的 tree.json（export 产出的文件）'),
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录）'),
  merge: z.boolean().optional().describe('按节点合并到当前 tree.json（不整体替换）'),
  yes: z.boolean().optional().describe('确认 --merge 的节点冲突（按 updatedAt 较新者为准）'),
});

function renderImport(r: ImportResult): string {
  const lines: string[] = [];
  if (r.mode === 'replace') {
    lines.push(`已导入（整体替换）: ${r.file} · ${r.nodes} 个版本`);
  } else {
    lines.push(
      `已合并导入: ${r.file} · 共 ${r.nodes} 个版本（新增 ${r.added}，更新 ${r.updated}，保留 ${r.kept}，相同 ${r.same}）`,
    );
    for (const c of r.conflicts) {
      lines.push(`  冲突 ${c.version} → 采用 ${c.resolution === 'incoming' ? '导入文件' : '当前'}`);
    }
  }
  lines.push('导入后请跑 dsh-git doctor 看分支是否齐全。');
  return lines.join('\n');
}

const runImpl = (ctx: ActionInput<typeof input>) =>
  ops.importTree({ file: ctx.file, merge: ctx.merge, yes: ctx.yes }, repoCwd(ctx.repo));

export class VersionImportAction extends ActionBase<typeof input> {
  @action({
    id: 'version.import',
    cli: ['import'],
    http: ['POST', '/api/version/import'],
    summary: '导入拓扑文件：默认整体替换；--merge 按节点合并（不同节点以 updatedAt 较新者为准）',
    args: ['file'],
    input,
    render: renderImport,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

