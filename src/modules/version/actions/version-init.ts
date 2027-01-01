// version.init —— 初始化：建根版本 v0（仅 .gitignore）、tree.json、guide.txt 与本地配置。幂等。
//
// 根版本 v0 是全树唯一的「空骨架」分支，它只装 .gitignore——因为两条铁律（元数据不入库、
// 切换逐跳）需要一条干净的起点分支，而不是把现有 commit 历史当成某个版本。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as service from '../service.js';
import type { InitResult } from '../service.js';

const input = z.object({
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录）'),
  prefix: z.string().optional().describe('分支名前缀（默认空：分支名就是版本号；例 ver/ → ver/v1）'),
  scheme: z
    .enum(['semver', 'integer', 'date'])
    .optional()
    .describe('版本号规则：semver（v1 / v1.2 / v1.2.3）、integer（v1）、date（v2026.12.27）'),
  remote: z.string().optional().describe('远端名（默认 origin）'),
});

function renderInit(r: InitResult): string {
  const lines: string[] = [];
  lines.push(
    r.already
      ? `已初始化过（根版本 ${r.root}，分支 ${r.branch}），已校验并补齐。`
      : `初始化完成：根版本 ${r.root}（分支 ${r.branch}${r.createdBranch ? '，仅含 .gitignore' : ''}）`,
  );
  lines.push(`  tree.json   ${r.treePath}`);
  lines.push(`  guide.txt   ${r.guidePath}   ← 完整说明书，先读它`);
  lines.push(`  config      ${r.configPath}`);
  if (r.gitignoreUpdated) lines.push('  .gitignore  已补上忽略项（tree.json / tree.json.bak / .dsh-git/ / guide.txt）');
  for (const w of r.warnings) lines.push(`  ! ${w}`);
  lines.push('下一步: dsh-git new 基础/v1 --title "基础框架"');
  return lines.join('\n');
}

const runImpl = (ctx: ActionInput<typeof input>) =>
  service.init({ prefix: ctx.prefix, scheme: ctx.scheme, remote: ctx.remote }, repoCwd(ctx.repo));

export class VersionInitAction extends ActionBase<typeof input> {
  @action({
    id: 'version.init',
    cli: ['init'],
    http: ['POST', '/api/version/init'],
    summary: '初始化：建根版本 v0（仅 .gitignore）、tree.json、guide.txt 与本地配置（幂等）',
    input,
    render: renderInit,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

