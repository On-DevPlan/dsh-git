// @flowot/dsh-git-plugin · DeepSeek Harness（dsh）插件——浏览器半边（0.4.x Web Client）
//
// 文件形态 = dsh 客户端的 lazy-CJS 模块表：`window.__ModuleLoader__.load({ id, factory })`，
// factory 里拿到的 `require` 能取到宿主共享的基线模块（react 等）。手写成普通 JS
// （不用 JSX），因此本包**没有构建步骤**：dsh plugin add 后直接可跑。
//
// 注入点：
//   · `main`（keyed）：key `git` 的整页面板——左树、右详情、底部一个提问框；
//   · `sidebar.panellist`（list）：侧栏一个入口，id 与 main 的 key 相同。
//
// 数据全部来自同源代理（Host 半边转发到 dsh-git 后端）：
//   GET  /dsh-git/info                     → { status, cli, repo, apiBase }
//   GET  /dsh-git/api/version/tree        → 整棵树 + 每个版本的 git 摘要
//   GET  /dsh-git/api/version/show/<ver>  → 单个版本的完整现场（“加载分支”）
//   POST /dsh-git/api/version/switch|done → 切版本 / 完成版本
//
// 提问走 dsh 自己的链路（Host 这边不参与）：同一个仓库复用同一个 DSH 会话，
// 切到完全权限后在队列里追加一轮 prompt；不切到对话页，留在本面板。
//
// 模块 id 必须与**包名**一致（dsh 按包名物化客户端模块）；改名后忘了同步这里，
// 模块会静默物化不到，apply 永不调用，侧栏就没有入口（CHANGELOG 里记过一次）。
window.__ModuleLoader__.load({id:`@flowot/dsh-git-plugin`,factory:require=>{const module={exports:{}};const exports=module.exports;Object.defineProperty(exports,Symbol.toStringTag,{value:`Module`});
const React = require('react');
const h = React.createElement;

const PANEL_ID = 'git';
const INFO_PATH = '/dsh-git/info';
const SESSIONS_KEY = 'dsh-git-plugin:sessions';
const FULL_ACCESS = 'danger-full-access';

/** 与 dsh 侧栏导航对齐：slots 注册 UI，layout 启动，remote 发起会话，permissionPresets 切完全权限。 */
const inject = ['slots', 'layout', 'remote', 'remote:session', 'remote:permissionPresets'];
const STATUS_LABEL = { planned: '计划中', active: '进行中', done: '已完成', abandoned: '已放弃' };
// 状态色只走宿主主题 token（--dsw-alias-state-*）：浅色 / 深色各自解析，不写死色值。
const STATUS_COLOR = {
  planned: 'var(--dsw-alias-label-tertiary)', active: 'var(--dsw-alias-state-business-primary)',
  done: 'var(--dsw-alias-state-done-primary)', abandoned: 'var(--dsw-alias-label-caption)',
};

function errText(error) {
  if (!error) return '未知错误';
  if (typeof error === 'string') return error;
  const code = error.code ? `${error.code}: ` : '';
  return `${code}${error.message || String(error)}`;
}

/** “仓库 → 上次 DSH 会话”映射（localStorage，按 dsh 页面源持久化）。 */
function readSessions() {
  try {
    const raw = window.localStorage.getItem(SESSIONS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeSessions(map) {
  try {
    const entries = Object.entries(map).slice(-50);
    window.localStorage.setItem(SESSIONS_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* 隐私模式不持久化，本次仍生效 */ }
}

function uuid() {
  return (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function')
    ? globalThis.crypto.randomUUID()
    : `dshgit-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** 面板里手选过的目标仓库（localStorage）：换仓库后刷新页面仍然记得。 */
const REPO_KEY = 'dsh-git-plugin:repo';

function readRepoOverride() {
  try { return window.localStorage.getItem(REPO_KEY) || ''; } catch { return ''; }
}

function writeRepoOverride(repo) {
  try {
    if (repo) window.localStorage.setItem(REPO_KEY, repo);
    else window.localStorage.removeItem(REPO_KEY);
  } catch { /* 隐私模式不持久化 */ }
}

/** 把会话切到完全权限（砂箱不限工作区、审批 never）；失败只告警，不阻断提问。 */
async function applyFullAccess(ctx, sessionId) {
  const presets = ctx.remote && ctx.remote.permissionPresets;
  if (!presets || typeof presets.set !== 'function') return false;
  try {
    const res = await presets.set({ sessionId, preset: FULL_ACCESS });
    return Boolean(res && res.ok === true);
  } catch {
    return false;
  }
}

/** 往指定会话入队一条文本 prompt（冷会话由 Host 自行 resume）。 */
async function promptSession(ctx, sessionId, text) {
  const request = { requestId: uuid(), sessionId, mode: 'queue', content: [{ type: 'text', text }] };
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) request.clientTimeZone = tz;
  } catch { /* 非浏览器 */ }
  const sent = await ctx.remote.session.prompt(request);
  if (!sent || sent.ok !== true) throw new Error(`发送 DSH 提示词失败：${errText(sent && sent.error)}`);
  return String(sessionId);
}

/**
 * 把一段提示词交给 dsh：同一个仓库复用同一个会话（追加轮次、上下文连贯），否则新建。
 * 新建时 `cwd` = 目标仓库（agent 能在里面直接跑 git / dsh-git），不绑定工作区。
 */
async function submitPrompt(ctx, text, repo) {
  const body = String(text || '').trim();
  if (!body) throw new Error('提示词为空');
  const mapped = readSessions()[repo];
  if (typeof mapped === 'string' && mapped) {
    await applyFullAccess(ctx, mapped);
    try {
      await promptSession(ctx, mapped, body);
      return { sessionId: mapped, reused: true };
    } catch (error) {
      ctx.logger?.warn?.(`dsh-git: 复用会话 ${mapped} 失败，改为新建：${errText(error)}`);
    }
  }
  const created = await ctx.remote.session.create(repo ? { cwd: repo } : {});
  if (!created || created.ok !== true) throw new Error(`创建 DSH 会话失败：${errText(created && created.error)}`);
  const sessionId = String(created.value.sessionId);
  await applyFullAccess(ctx, sessionId);
  await promptSession(ctx, sessionId, body);
  if (repo) writeSessions({ ...readSessions(), [repo]: sessionId });
  return { sessionId, reused: false };
}

// ---- 提示词构造：把“树 + 被 @ 的分支现场 + 用户问题”拼成一段自包含的提示 ----

const CLI_HELP = [
  '可用 CLI（在仓库目录执行，全部支持 --json）：',
  '  dsh-git tree                     整棵树 + 每个版本的 git 摘要',
  '  dsh-git show <版本>               单个版本的现场（不必先切分支）',
  '  dsh-git status                   当前版本现状（脏净 / ahead-behind / 告警）',
  '  dsh-git switch <版本>             沿树逐跳切换',
  '  dsh-git new <场景> [--title ..]   新建版本（自动取该场景下一个号）',
  '  dsh-git done [--commit]           完成当前版本并流转到下一站',
  '  dsh-git next / doctor --fix       预览下一站 / 一致性体检',
].join('\n');

function treeLines(tree) {
  const byVersion = new Map(tree.nodes.map((n) => [n.version, n]));
  const out = [];
  const walk = (v, depth) => {
    const n = byVersion.get(v);
    if (!n) return;
    const bits = [`${'  '.repeat(depth)}- ${n.version} [${n.status}]`];
    if (n.title) bits.push(`《${n.title}》`);
    bits.push(n.branchExists ? `分支 ${n.branch} head ${n.head}` : '分支未建');
    if (n.aheadOfBase !== null) bits.push(`比起点多 ${n.aheadOfBase} 个提交`);
    if (n.subject) bits.push(`最新提交：${n.subject}`);
    if (n.current) bits.push('← 当前');
    out.push(bits.join(' '));
    for (const c of n.children) walk(c, depth + 1);
  };
  walk(tree.root, 0);
  return out.join('\n');
}

/** 一个已加载分支的现场（show 的结构化投影，只装事实）。 */
function showBlock(show) {
  const lines = [`### ${show.version}（${show.status}）${show.title ? `《${show.title}》` : ''}`];
  lines.push(
    show.branchExists
      ? `- 分支 ${show.branch}，HEAD ${show.head ? show.head.slice(0, 7) : '?'}`
      : '- 分支未建（planned）',
  );
  lines.push(
    `- 树上位置：父 ${show.parent ?? '（根）'}；子 ${show.children.join(', ') || '无'}；兄弟 ${show.siblings.join(', ') || '无'}`,
  );
  if (show.diffStat) {
    lines.push(
      `- 相对起点 ${(show.baseCommit || '').slice(0, 7)}：${show.totalCommits ?? show.commits.length} 个提交，` +
        `${show.diffStat.files} 个文件（+${show.diffStat.additions} −${show.diffStat.deletions}）`,
    );
  }
  if (show.commits.length) {
    lines.push('- 提交：');
    for (const c of show.commits) lines.push(`  - ${c.short} ${c.date.slice(0, 10)} ${c.subject}`);
  }
  if (show.files.length) {
    lines.push('- 改动文件：');
    for (const f of show.files) lines.push(`  - ${f.path} +${f.additions} −${f.deletions}`);
  }
  lines.push(`- 工作区：${show.current ? (show.dirty ? '停在这个分支，有未提交改动' : '停在这个分支，干净') : '不在这个分支上'}`);
  return lines.join('\n');
}

function head(info) {
  return ['你在 DeepSeek Harness 的 dsh-git 面板里。', `目标仓库：${info.repo}`, '', CLI_HELP, ''].join('\n');
}

function treePrompt(info, tree) {
  return [
    head(info),
    `当前版本树（${tree.nodes.length} 个版本，当前在 ${tree.current ?? '不在树上'}）：`,
    treeLines(tree),
    '',
    '请针对这棵树做整体讲解：每个版本承担的职责、版本之间的演进关系（父子 / 兄弟）、',
    '哪些版本还没建分支或没提交、接下来按拓扑最合理的下一步是什么。',
    '需要更多事实上就跑上面的 CLI（例如 dsh-git show <版本>），不要凭标题推测代码内容。',
  ].join('\n');
}

function versionPrompt(info, show, question) {
  return [
    head(info),
    `当前版本树（${show.tree.nodes} 个版本，当前在 ${show.tree.current ?? '不在树上'}）：`,
    `（已在面板里加载 ${show.version}；需要其他版本就跑 dsh-git show <版本>）`,
    '',
    '已加载的分支现场：',
    showBlock(show),
    '',
    question ? `用户问题：${question}` : `请讲解这个版本：它做了什么、相对父版本变了什么、与兄弟版本的差别。`,
  ].join('\n');
}

function askPrompt(info, tree, shows, question, mentions) {
  const parts = [
    head(info),
    `当前版本树（${tree ? tree.nodes.length : '?'} 个版本，当前在 ${tree ? tree.current ?? '不在树上' : '?'}）：`,
  ];
  if (tree) parts.push(treeLines(tree), '');
  if (shows.length) {
    parts.push('已加载的分支现场：');
    for (const s of shows) parts.push(showBlock(s), '');
  }
  if (mentions.length) parts.push(`本次问题关联的分支：${mentions.join('、')}`, '');
  parts.push(`用户问题：${question}`);
  return parts.join('\n');
}

// ---- 样式 ----
//
// 一行一个约定：**所有颜色 / 圆角 / 字体都只能引用 dsh 主题 token**（--dsw-*），
// 不写死色值。早先用的 --dsw-alias-bg-layer / --dsw-alias-accent / --dsw-alias-success
// 这些名字宿主根本没有，回退到硬编码浅色值，于是深色主题下面板整块发白——这才是
// 「风格和 dsh 不一致」的根因。尺寸与行样式取白宿主列表页（行高 34 / 字号 13 / 圆角 12）。
const C = {
  bg: 'var(--dsw-alias-bg-base)', layer: 'var(--dsw-alias-bg-layer-1)', layer2: 'var(--dsw-alias-bg-overlay)',
  line: 'var(--dsw-alias-border-l3)', lineStrong: 'var(--dsw-alias-border-l4)',
  text: 'var(--dsw-alias-label-primary)', text2: 'var(--dsw-alias-label-secondary)',
  text3: 'var(--dsw-alias-label-tertiary)', caption: 'var(--dsw-alias-label-caption)',
  hover: 'var(--dsw-alias-interactive-bg-hover)', accent: 'var(--dsw-alias-state-business-primary)',
  onAccent: 'var(--dsw-alias-label-primary-foreground)', danger: 'var(--dsw-alias-state-error-primary)',
  ok: 'var(--dsw-alias-state-success-primary)',
};
const MONO = "var(--ds-font-family-code), 'SF Mono', Consolas, 'Liberation Mono', Menlo, monospace";
const R = { sm: 'var(--dsw-radius-sm, 8px)', md: 'var(--dsw-radius-md, 12px)', lg: 'var(--dsw-radius-lg, 16px)' };

const S = {
  page: { display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0, background: C.bg, color: C.text, fontSize: 14, lineHeight: '22px' },
  bar: { display: 'flex', alignItems: 'center', gap: 8, flex: '0 0 auto', minHeight: 52, boxSizing: 'border-box', padding: '8px 16px', borderBottom: '0.5px solid ' + C.line },
  title: { fontSize: 14, fontWeight: 500, whiteSpace: 'nowrap' },
  dim: { color: C.caption, fontSize: 12, lineHeight: '18px' },
  grow: { flex: '1 1 auto' },
  btn: { appearance: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', height: 28, boxSizing: 'border-box', border: '0.5px solid transparent', borderRadius: R.sm, boxShadow: 'inset 0 0 0 0.5px ' + C.line, background: 'transparent', color: C.text, font: 'inherit', fontSize: 12, lineHeight: '18px', padding: '0 10px', cursor: 'pointer', whiteSpace: 'nowrap' },
  btnPrimary: { appearance: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', height: 28, boxSizing: 'border-box', border: 0, borderRadius: R.sm, background: 'var(--dsw-alias-button-primary-fill)', color: C.onAccent, font: 'inherit', fontSize: 12, lineHeight: '18px', padding: '0 12px', cursor: 'pointer', whiteSpace: 'nowrap' },
  repoBtn: { appearance: 'none', display: 'inline-flex', alignItems: 'center', height: 24, maxWidth: 430, minWidth: 0, padding: '0 6px', border: 0, borderRadius: R.sm, background: 'transparent', color: C.caption, fontFamily: MONO, fontSize: 12, cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  repoEditor: { display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 auto', minWidth: 0 },
  field: { flex: '1 1 auto', minWidth: 120, height: 32, boxSizing: 'border-box', border: '0.5px solid ' + C.lineStrong, borderRadius: R.md, background: C.layer, color: C.text, fontFamily: MONO, fontSize: 12, padding: '0 10px', outline: 'none' },
  body: { flex: '1 1 auto', minHeight: 0, display: 'flex' },
  left: { flex: '0 0 300px', minWidth: 220, overflow: 'auto', boxSizing: 'border-box', padding: '8px 6px', borderRight: '0.5px solid ' + C.line },
  right: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column' },
  detail: { flex: '1 1 auto', minHeight: 0, overflow: 'auto', padding: '16px 20px' },
  row: { display: 'flex', alignItems: 'center', gap: 6, minHeight: 34, boxSizing: 'border-box', padding: '5px 8px', borderRadius: R.md, cursor: 'pointer', minWidth: 0 },
  rowActive: { background: C.hover },
  mono: { fontFamily: MONO, fontSize: 12 },
  chip: { fontSize: 11, lineHeight: '16px', padding: '0 6px', borderRadius: 999, background: C.layer2, color: C.text2, whiteSpace: 'nowrap' },
  ask: { flex: '0 0 auto', borderTop: '0.5px solid ' + C.line, padding: '10px 16px 12px', position: 'relative' },
  textarea: { width: '100%', minHeight: 60, maxHeight: 160, resize: 'vertical', boxSizing: 'border-box', font: 'inherit', fontSize: 14, lineHeight: 1.5, color: C.text, background: C.layer, border: '0.5px solid ' + C.lineStrong, borderRadius: R.md, padding: '8px 10px', outline: 'none' },
  picker: { position: 'absolute', left: 16, right: 16, bottom: '100%', maxHeight: 220, overflow: 'auto', background: 'var(--dsw-menu-surface-fill, ' + C.layer2 + ')', backdropFilter: 'blur(24px)', border: '0.5px solid ' + C.line, borderRadius: R.lg, boxShadow: '0 12px 32px rgba(0,0,0,.16)', padding: 6, zIndex: 20 },
  pickItem: { display: 'flex', alignItems: 'center', gap: 6, minHeight: 32, boxSizing: 'border-box', padding: '5px 8px', borderRadius: R.sm, cursor: 'pointer' },
  err: { color: C.danger },
  dot: { display: 'inline-block', width: 6, height: 6, borderRadius: '50%', background: C.ok, marginRight: 6 },
  card: { display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 460, padding: '28px 20px' },
  cardTitle: { fontSize: 14, fontWeight: 500 },
  cardText: { fontSize: 13, lineHeight: '20px', color: C.text2 },
  cardHint: { fontSize: 12, lineHeight: '18px', color: C.caption },
  actions: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  label: { flex: '0 0 64px', color: C.caption, fontSize: 12, lineHeight: '18px' },
};

/** 侧栏图标（单色线稿，跟 currentColor 走）。 */
function GitIcon(props) {
  const size = (props && Number(props.size)) || 16;
  return h('svg', {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
  },
  h('circle', { cx: 7, cy: 6, r: 2.2 }),
  h('circle', { cx: 7, cy: 18, r: 2.2 }),
  h('circle', { cx: 17, cy: 12, r: 2.2 }),
  h('path', { d: 'M7 8.2v7.6' }),
  h('path', { d: 'M7 12h5.5a2 2 0 0 0 2-2V9.8' }));
}

// ---- 面板本体：左树 + 右详情 + 底部提问框 ----

/** 把扁平 nodes 按 children 还原成「深度优先 + depth」，渲染与 @ 候选共用。 */
function flatten(nodes) {
  const byVersion = new Map(nodes.map((n) => [n.version, n]));
  const out = [];
  const walk = (v, depth) => {
    const n = byVersion.get(v);
    if (!n) return;
    out.push({ node: n, depth });
    for (const c of n.children) walk(c, depth + 1);
  };
  const root = nodes.find((n) => n.parent === null) || nodes[0];
  if (root) walk(root.version, 0);
  // 孤儿节点（树残缺时）也要能看到，不能被静默藏掉。
  for (const n of nodes) if (!out.some((x) => x.node.version === n.version)) out.push({ node: n, depth: 0 });
  return out;
}

function Badge(props) {
  return h('span', { style: { ...S.chip, ...(props.color ? { color: props.color, borderColor: props.color } : null) } }, props.children);
}

/** 左树的一行：版本 + 状态 + git 事实 + 两个微按钮（加载 / @）。 */
function TreeRow(props) {
  const n = props.node;
  const [hover, setHover] = React.useState(false);
  const active = props.selected === n.version;
  return h('div', {
    style: { ...S.row, ...(active ? S.rowActive : null), marginLeft: props.depth * 14 },
    onMouseEnter: () => setHover(true),
    onMouseLeave: () => setHover(false),
    onClick: () => props.onSelect(n.version),
    title: `${n.version} · ${n.branch}${n.branchExists ? ` · ${n.head}` : '（分支未建）'}`,
  },
  n.current ? h('span', { style: { color: C.accent } }, '●') : h('span', { style: { color: C.caption } }, props.depth === 0 ? '○' : '·'),
  h('span', { style: { ...S.mono, fontWeight: active ? 600 : 400, whiteSpace: 'nowrap' } }, n.version),
  h(Badge, { color: STATUS_COLOR[n.status] }, STATUS_LABEL[n.status] || n.status),
  n.branchExists && n.aheadOfBase ? h('span', { style: S.dim }, `+${n.aheadOfBase}`) : null,
  n.branchExists && n.aheadOfBase === 0 ? h('span', { style: S.dim }, '空') : null,
  n.dirty ? h(Badge, { color: 'var(--dsw-alias-state-warn-primary)' }, '未提交') : null,
  !n.branchExists ? h(Badge, { color: C.text3 }, '分支未建') : null,
  h('span', {
    style: { ...S.dim, fontSize: 13, color: C.text2, flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  }, n.title || n.subject || ''),
  hover
    ? h('span', {
      style: { ...S.chip, cursor: 'pointer' },
      title: '把这个分支 @ 到提问框',
      onClick: (e) => { e.stopPropagation(); props.onMention(n.version); },
    }, '@')
    : null);
}

/** 右栏：一个版本的现场 + 操作。 */
function VersionDetail(props) {
  const show = props.show;
  if (!show) {
    return h('div', { style: S.card },
      h('div', { style: S.cardTitle }, '还没选版本'),
      h('div', { style: S.cardText }, '从左边选一个版本查看它的现场：分支、相对起点的提交与改动文件。'),
      h('div', { style: S.cardHint }, '也可以直接在下方提问，用 @ 引用一个或多个分支。'));
  }
  const meta = [
    ['分支', show.branch + (show.branchExists ? '' : '（未建）')],
    ['HEAD', show.head ? show.head.slice(0, 7) : '—'],
    ['树上', `父 ${show.parent ?? '（根）'} · 子 ${show.children.join(', ') || '无'} · 兄弟 ${show.siblings.join(', ') || '无'}`],
    ['相对起点', show.diffStat
      ? `${show.baseCommit ? show.baseCommit.slice(0, 7) : '—'} · ${show.totalCommits ?? show.commits.length} 个提交 · ${show.diffStat.files} 个文件（+${show.diffStat.additions} −${show.diffStat.deletions}）`
      : '（无法比较）'],
  ];
  return h('div', null,
    h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
      h('span', { style: { ...S.mono, fontSize: 16, fontWeight: 500 } }, show.version),
      h(Badge, { color: STATUS_COLOR[show.status] }, STATUS_LABEL[show.status] || show.status),
      show.title ? h('span', { style: { color: C.text2 } }, show.title) : null,
      show.current ? h(Badge, { color: C.accent }, '当前分支') : null),
    h('div', { style: { margin: '10px 0 12px' } },
      meta.map(([k, v]) => h('div', { key: k, style: { display: 'flex', gap: 8, padding: '1px 0' } },
        h('span', { style: S.label }, k),
        h('span', { style: { ...S.mono, wordBreak: 'break-all' } }, v)))),
    h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 } },
      h('button', {
        type: 'button', style: S.btnPrimary, disabled: props.busy || !show.branchExists || show.current,
        onClick: () => props.onSwitch(show.version),
      }, show.current ? '已在当前分支' : '切到这个版本'),
      h('button', {
        type: 'button', style: S.btn, disabled: props.busy || !show.current || show.status !== 'active',
        onClick: () => props.onDone(show.version),
      }, '完成此版本'),
      h('button', { type: 'button', style: S.btn, onClick: () => props.onAskVersion(show.version) }, '讲解这个版本'),
      h('button', { type: 'button', style: S.btn, onClick: () => props.onMention(show.version) }, '@ 这个分支')),
    show.commits.length
      ? h('div', { style: { marginBottom: 10 } },
        h('div', { style: { ...S.dim, marginBottom: 4 } }, `提交（${show.commits.length}）`),
        show.commits.map((c) => h('div', { key: c.sha, style: { display: 'flex', gap: 8, padding: '1px 0' } },
          h('span', { style: { ...S.mono, color: C.text3, flex: '0 0 auto' } }, c.short),
          h('span', { style: { ...S.mono, color: C.text3, flex: '0 0 auto' } }, c.date.slice(0, 10)),
          h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, c.subject))))
      : null,
    show.files.length
      ? h('div', { style: { marginBottom: 10 } },
        h('div', { style: { ...S.dim, marginBottom: 4 } }, '改动文件'),
        show.files.map((f) => h('div', { key: f.path, style: { display: 'flex', gap: 8 } },
          h('span', { style: { ...S.mono, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, f.path),
          h('span', { style: { ...S.mono, color: C.text3, flex: '0 0 auto' } }, `+${f.additions} −${f.deletions}`))))
      : null,
    show.problems.length
      ? h('div', { style: { ...S.err } }, show.problems.map((p) => h('div', { key: p }, `! ${p}`)))
      : null);
}

/**
 * 右栏的失败现场：区分「这个目录还不是 dsh-git 仓库」与其它错误，两种都给得出下一步。
 */
function TreeFallback(props) {
  const err = props.error || {};
  const missing = err.code === 'NOT_FOUND';
  return h('div', { style: S.card, 'data-dsh-git-fallback': '', 'data-code': err.code || '' },
    h('div', { style: S.cardTitle }, missing ? '这个目录还没有版本树' : '版本树读取失败'),
    h('div', { style: { ...S.mono, color: C.text2, wordBreak: 'break-all' } }, props.repo || '（未指定仓库）'),
    h('div', { style: S.cardText }, missing
      ? 'dsh-git 把版本关系存在仓库根的 tree.json 里。初始化会建根版本 v0、写 tree.json 与 .dsh-git/，幂等，可重跑。'
      : (err.message || '未知错误')),
    h('div', { style: S.actions },
      missing
        ? h('button', { type: 'button', style: S.btnPrimary, disabled: props.busy, onClick: props.onInit },
          props.busy ? '初始化中…' : '初始化这个仓库')
        : null,
      h('button', { type: 'button', style: S.btn, onClick: props.onPick }, '换个仓库'),
      h('button', { type: 'button', style: S.btn, disabled: props.busy, onClick: props.onRetry }, '重试')),
    missing
      ? h('div', { style: S.cardHint }, '想看的不是这个目录就先换仓库；面板会记住你选的仓库，刷新后仍生效。')
      : null);
}

/** 主页面。 */
function GitPage(props) {
  const [info, setInfo] = React.useState(null);
  // 目标仓库是面板的一等状态：首屏取 Host 的默认值，手选后写 localStorage。
  const [repo, setRepo] = React.useState('');
  const [repoDraft, setRepoDraft] = React.useState(null);
  const [tree, setTree] = React.useState(null);
  const [treeError, setTreeError] = React.useState(null);
  const [show, setShow] = React.useState(null);
  const [selected, setSelected] = React.useState(null);
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const [error, setError] = React.useState('');
  const [picker, setPicker] = React.useState(null);
  const loaded = React.useRef(new Map());
  // 最新选中的版本（同步值）：晚到的 show 响应不能盖掉用户后来点的选择。
  const selectedRef = React.useRef(null);
  const textRef = React.useRef(null);

  // 所有后端调用都带上当前目标仓库（Host 代理按 repo 转发），换仓库后才不会读错地方。
  const api = React.useCallback((path, options) => props.api(path, { ...(options || {}), repo }), [props.api, repo]);
  // 交给 DSH 的会话 cwd 也跟着当前仓库走。
  const sendPrompt = React.useCallback((prompt) => props.sendPrompt(prompt, repo), [props.sendPrompt, repo]);

  /** 选中一个版本（唯一入口，保证 selectedRef 与 state 同步）。 */
  const select = React.useCallback((version) => {
    selectedRef.current = version;
    setSelected(version);
  }, []);

  const refresh = React.useCallback(async () => {
    try {
      const next = await api('/api/version/tree');
      setTree(next);
      setTreeError(null);
      setError('');
      const cur = next.nodes.find((n) => n.current);
      if (cur && !selectedRef.current) select(cur.version);
      return next;
    } catch (e) {
      // 树读不出来是「这个仓库的状态」，不是某次操作报错：交给左栏空状态去解释与给下一步。
      setTree(null);
      setTreeError({ code: e.code || '', message: errText(e) });
      return null;
    }
  }, [api, select]);

  const loadVersion = React.useCallback(async (version) => {
    try {
      const s = await api(`/api/version/show/${encodeURIComponent(version)}`);
      loaded.current.set(version, s);
      // 只画仍然是当前选中项的现场；用户中途切了别的版本就丢掉这份响应。
      if (selectedRef.current === version) setShow(s);
      setError('');
      return s;
    } catch (e) {
      setError(errText(e));
      return null;
    }
  }, [api]);

  // 首屏：先向 Host 要 info（默认仓库 / 后端状态），再定目标仓库。
  React.useEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(() => props.loadInfo())
      .then((i) => {
        if (!alive) return;
        setInfo(i);
        setRepo(readRepoOverride() || i.repo || '');
      }, (e) => { if (alive) setError(errText(e)); });
    return () => { alive = false; };
  }, []);

  // 仓库变了（首屏或手选）：清掉上一份现场，再按新仓库重读整棵树。
  React.useEffect(() => {
    if (!repo) return;
    loaded.current.clear();
    setTree(null);
    setShow(null);
    setTreeError(null);
    select(null);
    refresh();
  }, [repo, refresh]);

  // 选中的版本变了（或首次拿到树）就把详情拉一次。
  React.useEffect(() => {
    if (!selected) return;
    if (loaded.current.has(selected)) setShow(loaded.current.get(selected));
    else loadVersion(selected);
  }, [selected]);

  React.useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  /** @ 一个分支：插到光标处，并把候选面板关掉。 */
  const mention = React.useCallback((version) => {
    const token = `@${version} `;
    setText((prev) => {
      const i = prev.lastIndexOf('@');
      if (i >= 0 && !prev.slice(i).includes(' ')) return prev.slice(0, i) + token;
      return (prev ? prev.replace(/\s*$/, ' ') : '') + token;
    });
    setPicker(null);
    Promise.resolve().then(() => textRef.current?.focus());
  }, []);

  const onInput = React.useCallback((e) => {
    const value = e.target.value;
    setText(value);
    const i = value.lastIndexOf('@');
    if (i < 0) { setPicker(null); return; }
    const tail = value.slice(i + 1);
    if (/\s/.test(tail)) { setPicker(null); return; }
    const list = (tree ? tree.nodes : []).filter((n) => n.version.toLowerCase().includes(tail.toLowerCase()));
    setPicker(list.length ? list.slice(0, 12) : null);
  }, [tree]);

  /** 从文本里抽出被 @ 的版本（去重）。 */
  const mentionsIn = React.useCallback((value) => {
    const names = tree ? tree.nodes.map((n) => n.version) : [];
    const found = [];
    for (const name of names) if (value.includes(`@${name}`) && !found.includes(name)) found.push(name);
    return found;
  }, [tree]);

  /** 切到另一个仓库：记住选择并重载（上一份树与现场全部作废）。 */
  const switchRepo = React.useCallback((next) => {
    const clean = String(next || '').trim();
    setRepoDraft(null);
    if (!clean || clean === repo) return;
    writeRepoOverride(clean);
    setRepo(clean);
  }, [repo]);

  /** 在选中的仓库里跑 init（幂等）——NOT_FOUND 空状态上的主按钮。 */
  const initRepo = React.useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      await api('/api/version/init', { method: 'POST', body: {} });
      setNotice(`已初始化 ${repo}`);
      await refresh();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [api, repo, refresh]);

  const run = React.useCallback(async (fn, okText) => {
    setBusy(true);
    setNotice('');
    try {
      await fn();
      if (okText) setNotice(okText);
      await refresh();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const onSwitch = (version) => run(async () => {
    await api('/api/version/switch', { method: 'POST', body: { version } });
    loaded.current.clear();
    await loadVersion(version);
  }, `已切到 ${version}`);

  const onDone = (version) => run(async () => {
    await api('/api/version/done', { method: 'POST', body: { commit: true } });
    loaded.current.clear();
  }, `${version} 已完成`);

  /** 提示词里的目标仓库 = 面板当前选中的那个（不是 Host 的默认值）。 */
  const promptInfo = info ? { ...info, repo: repo || info.repo } : null;

  /** 提问：把树 + 里 @ 到的分支现场 + 问题拼成提示词，交给 dsh 会话。 */
  const send = React.useCallback(async () => {
    const question = text.trim();
    if (!question) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const names = mentionsIn(question);
      const shows = [];
      for (const name of names) {
        let cached = loaded.current.get(name);
        if (!cached) {
          cached = await api(`/api/version/show/${encodeURIComponent(name)}`);
          loaded.current.set(name, cached);
        }
        shows.push(cached);
      }
      const prompt = askPrompt(promptInfo, tree, shows, question, names);
      const res = await sendPrompt(prompt);
      setText('');
      setNotice(`已交给 DSH（${res && res.sessionId ? `会话 ${String(res.sessionId).slice(0, 8)}…` : '新会话'}）`);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [text, promptInfo, tree, mentionsIn, api, sendPrompt]);

  const askTree = React.useCallback(async () => {
    if (!tree || !promptInfo) return;
    setBusy(true);
    setError('');
    try {
      await sendPrompt(treePrompt(promptInfo, tree));
      setNotice('已请 DSH 讲解整棵树');
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [tree, promptInfo, sendPrompt]);

  const askVersion = React.useCallback(async (version) => {
    if (!promptInfo) return;
    setBusy(true);
    setError('');
    try {
      const s = loaded.current.get(version) || await loadVersion(version);
      if (!s) return;
      await sendPrompt(versionPrompt(promptInfo, s, ''));
      setNotice(`已请 DSH 讲解 ${version}`);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [promptInfo, sendPrompt, loadVersion]);

  const rows = tree ? flatten(tree.nodes) : [];
  const statusText = info ? (info.status === 'running' ? '后端已连接' : `后端 ${info.status}`) : '正在连接 dsh-git…';

  return h('div', { style: S.page, 'data-dsh-git-shell': '' },
    h('div', { style: S.bar },
      h('span', { style: S.title }, 'dsh-git'),
      repoDraft !== null
        ? h('div', { style: S.repoEditor },
          h('input', {
            autoFocus: true, style: S.field, value: repoDraft, placeholder: '仓库绝对路径，如 D:/work/my-repo',
            'aria-label': '目标仓库路径',
            onChange: (e) => setRepoDraft(e.target.value),
            onKeyDown: (e) => {
              if (e.key === 'Enter') switchRepo(repoDraft);
              if (e.key === 'Escape') setRepoDraft(null);
            },
          }),
          h('button', { type: 'button', style: S.btnPrimary, onClick: () => switchRepo(repoDraft) }, '应用'),
          h('button', { type: 'button', style: S.btn, onClick: () => setRepoDraft(null) }, '取消'))
        : h('button', {
          type: 'button', style: S.repoBtn, title: `${repo || '（未指定仓库）'} —— 点击切换目标仓库`,
          'data-dsh-git-repo': '',
          onClick: () => setRepoDraft(repo),
        }, repo || '（未指定仓库）'),
      h('span', { style: S.grow }),
      notice ? h('span', { style: { ...S.dim, color: C.accent } }, notice) : null,
      error ? h('span', { style: { ...S.dim, ...S.err, maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: error }, error) : null,
      h('span', { style: S.dim }, h('span', { style: S.dot }), statusText),
      h('button', { type: 'button', style: S.btn, onClick: () => { refresh(); if (selected) loadVersion(selected); } }, '刷新'),
      h('button', { type: 'button', style: S.btn, disabled: busy || !tree, onClick: askTree }, '讲解整棵树')),
    h('div', { style: S.body },
      h('div', { style: S.left, 'data-dsh-git-tree': '' },
        tree
          ? rows.map(({ node, depth }) => h(TreeRow, {
            key: node.version, node, depth, selected, onSelect: select, onMention: mention,
          }))
          : h('div', { style: { ...S.dim, padding: '10px 8px' } }, treeError
            ? '版本树读取失败（右侧看原因）'
            : (info && info.status !== 'running' ? (info.error || '后端未就绪') : '正在读取版本树…')),
        tree && tree.problems.length
          ? h('div', { style: { ...S.err, padding: '8px 6px', fontSize: 12 } }, tree.problems.map((p) => h('div', { key: p }, `! ${p}`)))
          : null),
      h('div', { style: S.right },
        h('div', { style: S.detail },
          treeError
            ? h(TreeFallback, {
              error: treeError, repo, busy,
              onInit: initRepo,
              onPick: () => setRepoDraft(repo || ''),
              onRetry: refresh,
            })
            : h(VersionDetail, {
              show, busy,
              onSwitch,
              onDone,
              onAskVersion: askVersion,
              onMention: mention,
            })))),
    h('div', { style: S.ask },
      picker
        ? h('div', { style: S.picker },
          picker.map((n) => h('div', {
            key: n.version,
            style: S.pickItem,
            onMouseDown: (e) => { e.preventDefault(); mention(n.version); },
          },
          h('span', { style: S.mono }, n.version),
          h(Badge, { color: STATUS_COLOR[n.status] }, STATUS_LABEL[n.status] || n.status),
          h('span', { style: { ...S.dim, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, n.title || n.subject || ''))))
        : null,
      h('textarea', {
        ref: textRef,
        style: S.textarea,
        placeholder: '问它的实现 / 问某个分支改了什么…  输入 @ 选分支（可多选）',
        value: text,
        onChange: onInput,
        onKeyDown: (e) => {
          if (e.key === 'Escape') setPicker(null);
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
        },
      }),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 } },
        h('span', { style: S.dim }, 'Ctrl+Enter 发送 · @ 引用分支'),
        h('span', { style: S.grow }),
        h('button', { type: 'button', style: S.btnPrimary, disabled: busy || !text.trim() || !info, onClick: send },
          busy ? '处理中…' : '发送给 DSH'))));
}

/** 读 Host 半边注册的同源路由：后端状态 / CLI 名 / 目标仓库。 */
async function fetchInfo() {
  const res = await fetch(INFO_PATH, { credentials: 'same-origin', headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`dsh-git 插件信息读取失败（HTTP ${res.status}）`);
  const info = await res.json();
  if (info && info.status !== 'running') {
    throw new Error(info.error || (info.status === 'stopped' ? 'dsh-git 后端未启动' : `后端状态：${info.status}`));
  }
  return info;
}

/** 走同源代理调后端：解包 { ok, data } 信封，失败抛带 code 的错误（面板靠 code 区分 NOT_FOUND）。 */
async function callApi(path, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const repo = typeof opts.repo === 'string' ? opts.repo.trim() : '';
  const method = opts.method || 'GET';
  const isRead = method === 'GET' || method === 'HEAD';
  // 目标仓库走 query（读）或 body（写）：Host 代理会把它转给后端并统一补上。
  const query = isRead && repo ? `?repo=${encodeURIComponent(repo)}` : '';
  const body = isRead ? undefined : JSON.stringify({ ...(opts.body || {}), ...(repo ? { repo } : {}) });
  const res = await fetch(`/dsh-git${path}${query}`, {
    method,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json; charset=utf-8', accept: 'application/json' },
    ...(body ? { body } : {}),
  });
  const payload = await res.json().catch(() => null);
  if (!payload) throw new Error(`dsh-git 接口返回非 JSON（HTTP ${res.status}）`);
  if (payload.ok === false) {
    const err = new Error(`${payload.code ? `${payload.code}: ` : ''}${payload.error || `HTTP ${res.status}`}`);
    err.code = payload.code || '';
    throw err;
  }
  return payload.data;
}

/**
 * @param {any} ctx dsh Web Client 的 Cordis 上下文
 */
function apply(ctx) {
  // 首屏读一次 info；之后提问时用它拿目标仓库（作 DSH 会话的 cwd）。
  let infoCache = null;
  const loadInfo = () => Promise.resolve().then(() => fetchInfo()).then((info) => {
    infoCache = info;
    return info;
  });
  const face = {
    loadInfo,
    api: (path, options) => callApi(path, options),
    sendPrompt: (text, repo) => submitPrompt(ctx, text, String(repo || (infoCache && infoCache.repo) || '')),
  };
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    inject: () => face,
  }, GitPage));
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 12,
    label: () => 'dsh-git',
  }, GitIcon));
}

exports.PANEL_ID = PANEL_ID;
exports.inject = inject;
exports.GitIcon = GitIcon;
exports.apply = apply;
exports.__test__ = { treePrompt, versionPrompt, askPrompt, treeLines, showBlock, flatten, submitPrompt, callApi, readRepoOverride, writeRepoOverride };
return module.exports},meta:()=>({stylesheets:{}})});
