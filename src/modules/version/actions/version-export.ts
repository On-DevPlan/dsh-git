// version.export —— 导出 tree.json：--out 写文件；不给 --out 直接打印原文到 stdout。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as ops from '../ops.js';
import type { ExportResult } from '../ops.js';

const input = z.object({
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录）'),
  out: z.string().optional().describe('导出文件路径（默认输出到 stdout）'),
});

function renderExport(r: ExportResult): string {
  if (r.out) return `已导出 ${r.nodes} 个版本 → ${r.out}`;
  return JSON.stringify(r.tree, null, 2);
}

const runImpl = (ctx: ActionInput<typeof input>) => ops.exportTree({ out: ctx.out }, repoCwd(ctx.repo));

export class VersionExportAction extends ActionBase<typeof input> {
  @action({
    id: 'version.export',
    cli: ['export'],
    http: ['GET', '/api/version/export'],
    summary: '导出 tree.json：--out 写文件；不给 --out 把原文打印到 stdout',
    input,
    render: renderExport,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

