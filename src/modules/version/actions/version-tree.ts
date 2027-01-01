// version.tree —— 整棵版本树 + 每个版本的 git 摘要。
//
// 这是面板左栏与 AI 开工第一眼看的命令：只看「树 + 每个分支的事实」——
// 状态、HEAD、最新提交、比起点多几个提交、是不是当前、有没有未提交改动。
// 单个版本的完整现场（提交清单 / 改动文件 / 讲解用的事实）在 `show`。
import { z } from 'zod';
import { action } from '../../../runtime/action-decorator.js';
import { ActionBase, type ActionInput } from '../../../runtime/action-base.js';
import { repoCwd } from '../../../core/paths.js';
import * as inspect from '../inspect.js';
import type { BriefNode, TreeBriefResult } from '../inspect.js';

const input = z.object({
  repo: z.string().optional().describe('目标仓库目录（默认进程当前目录；面板每次传它的仓库路径）'),
});

/** 一行节点：版本 key + 状态 + git 事实（中文标签，面板/人读同一份）。 */
function line(n: BriefNode): string {
  const flags: string[] = [];
  if (n.current) flags.push('← 当前');
  if (n.dirty) flags.push('未提交');
  if (!n.branchExists) flags.push('分支未建');
  else if (n.aheadOfBase !== null) flags.push(`+${n.aheadOfBase} 提交`);
  const head = n.head ? ` ${n.head}` : '';
  const subject = n.subject ? `  ${n.subject}` : '';
  const title = n.title ? `  《${n.title}》` : '';
  return `${n.version}  [${n.status}]${head}${flags.length ? '  ' + flags.join(' ') : ''}${title}${subject}`;
}

/** 树状渲染：从根开始，按 children 递归（children 已按版本号升序）。 */
function renderTree(r: TreeBriefResult): string {
  const byVersion = new Map(r.nodes.map((n) => [n.version, n]));
  const lines: string[] = [];
  lines.push(
    `版本树 · ${r.nodes.length} 个版本 · 当前 ${r.current ?? '（不在树上）'}` +
      `${r.dirty ? ' · 工作区有未提交改动' : ' · 工作区干净'}` +
      `${r.inProgress ? ` · ⚠ ${r.inProgress} 进行中` : ''}`,
  );
  const walk = (v: string, prefix: string, isLast: boolean, isRoot: boolean): void => {
    const n = byVersion.get(v);
    if (!n) return;
    lines.push(isRoot ? line(n) : `${prefix}${isLast ? '└── ' : '├── '}${line(n)}`);
    const kids = n.children.filter((c) => byVersion.has(c));
    kids.forEach((c, i) => {
      walk(c, isRoot ? '' : prefix + (isLast ? '    ' : '│   '), i === kids.length - 1, false);
    });
  };
  walk(r.root, '', true, true);
  const orphans = r.nodes.filter((n) => n.version !== r.root && !byVersion.get(n.parent ?? ''));
  for (const o of orphans) lines.push(`? ${line(o)}（树上找不到父节点）`);
  if (r.treeRestored) {
    lines.push('', `（tree.json 已从 ${r.treeRestored.from === 'bak' ? 'tree.json.bak' : '外部快照'} 恢复）`);
  }
  if (r.problems.length) {
    lines.push('', '拓扑告警:');
    for (const p of r.problems) lines.push(`  ! ${p}`);
  }
  return lines.join('\n');
}

const runImpl = (ctx: ActionInput<typeof input>) => inspect.treeBrief(repoCwd(ctx.repo));
const renderImpl: (r: TreeBriefResult) => string = (r) => renderTree(r);

export class VersionTreeAction extends ActionBase<typeof input> {
  @action({
    id: 'version.tree',
    cli: ['tree'],
    http: ['GET', '/api/version/tree'],
    summary: '整棵版本树 + 每个版本的 git 摘要（状态 / HEAD / 最新提交 / 比起点多几个提交 / 是否当前）',
    input,
    render: renderImpl,
  })
  override run(ctx: ActionInput<this['_input']>) {
    return runImpl(ctx);
  }
}

