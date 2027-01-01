// version.doctor —— 一致性体检：树拓扑 / 分支缺失与树外分支 / 元数据入库 / .gitignore / 备份与快照。
//
// 报告语义：返回结构化 issues（error/warn/info），ok=false 也是正常输出（退出码 0）；
// --fix 能自动修的就顺手修掉（不 commit，改什么由人自己提交）。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as doctor from '../doctor.js';
import type { DoctorResult } from '../doctor.js';

const input = z.object({
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录）'),
  fix: z.boolean().optional().describe('自动修可修的：从备份恢复 tree.json、补 .gitignore、刷新快照、git rm --cached'),
});

function renderDoctor(r: DoctorResult): string {
  const lines: string[] = [];
  if (!r.issues.length) {
    lines.push('✔ 没有发现问题（tree.json / 分支 / .gitignore / 快照 一致）');
  } else {
    lines.push(`体检结果: ${r.errors} 个错误, ${r.warnings} 个警告`);
    for (const i of r.issues) {
      lines.push(`[${i.level}] ${i.code}: ${i.message}`);
      if (i.fix) lines.push(`    修复: ${i.fix}`);
    }
  }
  if (r.fixed.length) {
    lines.push('', '已自动修复:');
    for (const f of r.fixed) lines.push(`  - ${f}`);
  }
  return lines.join('\n');
}

const runImpl = (ctx: ActionInput<typeof input>) => doctor.doctor({ fix: ctx.fix }, repoCwd(ctx.repo));

export class VersionDoctorAction extends ActionBase<typeof input> {
  @action({
    id: 'version.doctor',
    cli: ['doctor'],
    http: ['GET', '/api/version/doctor'],
    summary: '一致性体检：树拓扑、分支缺失/树外分支、元数据是否被误提交、.gitignore、备份与快照',
    input,
    render: renderDoctor,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

