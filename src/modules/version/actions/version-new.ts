// version.new —— 新建一个版本（active）：从父分支建分支、登记进 tree.json，并沿树逐跳切过去。
//
// 只写场景名（如 `new magpie-plugin`）时自动取该场景的下一个版本号，这是日常最常用的形态；
// 写全 `<场景>/vN` 时按声明建。父版本默认是当前分支对应的版本。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as service from '../service.js';
import type { NewResult } from '../service.js';

const input = z.object({
  version: z.string().describe('新版本：<场景>/vN（v 可省），或只写场景名自动取下一个号'),
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录）'),
  parent: z.string().optional().describe('以指定版本为父（存在、非 abandoned、分支已存在）'),
  'sibling-of': z.string().optional().describe('以指定版本的父为父，创建并列版本（兄弟）'),
  'from-current': z.boolean().optional().describe('默认：以当前分支对应的版本为父'),
  title: z.string().optional().describe('版本标题（展示用，面板树上会显示）'),
  'no-checkout': z.boolean().optional().describe('只建分支、写 tree.json，不切换过去'),
  push: z.boolean().optional().describe('建好后 git push -u <remote> <分支>'),
  from: z.string().optional().describe('把该目录的内容复制进新版本并提交（迁移既有目录：建版本 + 拷贝 + 提交一步完成）'),
  message: z.string().optional().describe('配合 --from 指定提交信息'),
});

function renderNew(r: NewResult): string {
  const lines: string[] = [];
  lines.push(`已创建版本 ${r.version}（active）  分支: ${r.branch}`);
  lines.push(
    `  父版本: ${r.parent}   兄弟: ${r.siblings.length ? r.siblings.join(', ') : '（无）'}${r.title ? `   标题: ${r.title}` : ''}`,
  );
  if (r.hops.length) {
    for (const h of r.hops) lines.push(`→ checkout ${h.branch}`);
    lines.push(`现在在: ${r.version}${r.title ? `  ${r.title}` : ''}`);
  } else if (r.checkedOut) {
    lines.push(`已经在 ${r.version} 上`);
  } else {
    lines.push('（--no-checkout：未切换分支）');
  }
  if (r.imported) {
    lines.push(
      `已导入 ${r.imported.files} 个文件（来自 ${r.imported.from}）` +
        (r.imported.committed ? `并提交: ${r.imported.message}` : '（没有可提交的改动）'),
    );
  }
  if (r.pushed) lines.push(`已推送: ${r.pushed.remote}/${r.pushed.branch}`);
  lines.push(r.checkedOut ? '建议下一步: 在当前版本做事，完成后 dsh-git done' : `建议下一步: dsh-git switch ${r.version}`);
  return lines.join('\n');
}

const runImpl = (ctx: ActionInput<typeof input>) =>
  service.newVersion(
    {
      version: ctx.version,
      parent: ctx.parent,
      siblingOf: ctx['sibling-of'],
      fromCurrent: ctx['from-current'],
      title: ctx.title,
      noCheckout: ctx['no-checkout'],
      push: ctx.push,
      from: ctx.from,
      message: ctx.message,
    },
    repoCwd(ctx.repo),
  );

export class VersionNewAction extends ActionBase<typeof input> {
  @action({
    id: 'version.new',
    cli: ['new'],
    http: ['POST', '/api/version/new'],
    summary: '新建版本（active）：从父分支建分支、登记到 tree.json，并沿树逐跳切过去',
    args: ['version'],
    input,
    render: renderNew,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

