// 浏览器半边（lib/client.js）的契约测试。
//
// 加载方式与 dsh 真实客户端一致：文件是一张 lazy-CJS 模块表
// （window.__ModuleLoader__.load({ id, factory })），factory 拿到的 require
// 能取到宿主基线模块。这里用一个最小 window + 最小 react 把它跑起来，
// 断的是本包承诺的契约：注册两个注入点、提示词带全事实、提问走对会话链路。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8');

/** 最小 React：注册测试只需要 createElement 存在；组件不渲染。 */
const React = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useRef: (v) => ({ current: v }),
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
};

/** 最小 localStorage（Node 没有）：模块级一个新实例，让同一文件的测试共享会话映射。 */
function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

/** 按 dsh 的方式加载插件 bundle，返回它的 exports。 */
function loadClient() {
  let captured = null;
  const window = {
    localStorage: fakeStorage(),
    __ModuleLoader__: { load: (entry) => { captured = entry; } },
  };
  new Function('window', 'require', SOURCE)(window, (name) => {
    if (name === 'react') return React;
    throw new Error(`未预期的基线模块: ${name}`);
  });
  assert.ok(captured, '客户端 bundle 没有调 __ModuleLoader__.load');
  assert.equal(captured.id, '@flowot/dsh-git-plugin');
  return captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`未预期的基线模块: ${name}`);
  });
}

const client = loadClient();

/** 最小客户端 Cordis 上下文：只收 slots 注册与 remote 调用。 */
function fakeCtx() {
  const registered = [];
  const created = [];
  const prompts = [];
  const presets = [];
  return {
    registered,
    created,
    prompts,
    presets,
    slots: {
      inject: (name, fn) => fn(),
      register: (descriptor, component) => { registered.push({ descriptor, component }); return () => {}; },
    },
    remote: {
      session: {
        create: async (opts) => { created.push(opts); return { ok: true, value: { sessionId: `s-${created.length}` } }; },
        prompt: async (req) => { prompts.push(req); return { ok: true }; },
      },
      permissionPresets: { set: async (req) => { presets.push(req); return { ok: true }; } },
    },
    logger: { warn() {} },
  };
}

const TREE = {
  root: 'v0',
  current: 'beta/v1',
  dirty: false,
  problems: [],
  nodes: [
    { version: 'v0', branch: 'v0', branchExists: true, status: 'done', title: '空项目骨架', scenario: null, parent: null, children: ['alpha/v1'], head: 'fe610e0', subject: 'chore: 初始化', committedAt: '', aheadOfBase: 0, dirty: false, current: false },
    { version: 'alpha/v1', branch: 'alpha/v1', branchExists: true, status: 'active', title: '基础框架', scenario: 'alpha', parent: 'v0', children: ['beta/v1'], head: 'abc1234', subject: 'feat(alpha/v1): 起骨架', committedAt: '', aheadOfBase: 2, dirty: false, current: false },
    { version: 'beta/v1', branch: 'beta/v1', branchExists: true, status: 'done', title: '第二个', scenario: 'beta', parent: 'alpha/v1', children: [], head: '504991d', subject: 'feat(beta/v1): 加 app.txt', committedAt: '', aheadOfBase: 1, dirty: true, current: true },
  ],
};

const SHOW = {
  version: 'beta/v1', branch: 'beta/v1', branchExists: true, status: 'done', title: '第二个',
  scenario: 'beta', parent: 'alpha/v1', children: [], siblings: [], current: true,
  baseCommit: 'fe610e0', head: '504991d0000', totalCommits: 1,
  commits: [{ sha: '504991d0000', short: '504991d', author: 'a', date: '2027-01-01T10:00:00+08:00', subject: 'feat(beta/v1): 加 app.txt' }],
  diffStat: { files: 1, additions: 1, deletions: 0 },
  files: [{ path: 'app.txt', additions: 1, deletions: 0 }],
  dirty: true, problems: [], facts: [],
  tree: { root: 'v0', current: 'beta/v1', nodes: 3 },
};

const INFO = { status: 'running', repo: 'D:/work/demo', cli: 'dsh-git', apiBase: '/dsh-git/api' };

test('契约：面板 id、注入声明与两份导出', () => {
  assert.equal(client.PANEL_ID, 'git');
  for (const name of ['slots', 'layout', 'remote', 'remote:session', 'remote:permissionPresets']) {
    assert.ok(client.inject.includes(name), `inject 缺 ${name}`);
  }
  assert.equal(typeof client.apply, 'function');
  assert.equal(typeof client.GitIcon, 'function');
});

test('apply 注册 main（key=git）与 sidebar.panellist（id=git）两个注入点', () => {
  const ctx = fakeCtx();
  client.apply(ctx);
  assert.equal(ctx.registered.length, 2);
  const main = ctx.registered.find((s) => s.descriptor.name === 'main');
  const side = ctx.registered.find((s) => s.descriptor.name === 'sidebar.panellist');
  assert.ok(main, '缺 main 面板');
  assert.equal(main.descriptor.key, 'git');
  assert.equal(typeof main.component, 'function');
  assert.ok(side, '缺侧栏入口');
  assert.equal(side.descriptor.id, 'git', '侧栏 id 必须与 main 的 key 相同');
  assert.equal(side.descriptor.label(), 'dsh-git');
  // main 的 inject 交出面板需要的三件东西
  const face = main.descriptor.inject();
  assert.equal(typeof face.loadInfo, 'function');
  assert.equal(typeof face.api, 'function');
  assert.equal(typeof face.sendPrompt, 'function');
});

test('提示词：整棵树带 CLI 清单、树里每个版本的 git 事实与当前分支', () => {
  const text = client.__test__.treePrompt(INFO, TREE);
  assert.match(text, /目标仓库：D:\/work\/demo/);
  assert.match(text, /dsh-git show <版本>/);
  assert.match(text, /alpha\/v1 \[active\].*比起点多 2 个提交/);
  assert.match(text, /beta\/v1 \[done\].*← 当前/);
  assert.match(text, /针对这棵树做整体讲解/);
});

test('提示词：单版本现场包含 HEAD / 相对起点 / 提交 / 改动文件', () => {
  const text = client.__test__.versionPrompt(INFO, SHOW, '');
  assert.match(text, /### beta\/v1（done）《第二个》/);
  assert.match(text, /HEAD 504991d/);
  assert.match(text, /1 个提交，1 个文件（\+1 −0）/);
  assert.match(text, /app\.txt \+1 −0/);
  assert.match(text, /用户问题|请讲解这个版本/);
});

test('提示词：@ 多分支的提问把每个分支的现场都拼进去', () => {
  const text = client.__test__.askPrompt(INFO, TREE, [SHOW], '这两个版本有什么差别？', ['beta/v1']);
  assert.match(text, /本次问题关联的分支：beta\/v1/);
  assert.match(text, /已加载的分支现场/);
  assert.match(text, /用户问题：这两个版本有什么差别？/);
});

test('树展平：深度优先、保留孤儿节点（不静默藏）', () => {
  const rows = client.__test__.flatten(TREE.nodes);
  assert.deepEqual(rows.map((r) => r.node.version), ['v0', 'alpha/v1', 'beta/v1']);
  assert.deepEqual(rows.map((r) => r.depth), [0, 1, 2]);
  const withOrphan = client.__test__.flatten([...TREE.nodes, { version: 'x/v1', parent: 'ghost', children: [], status: 'planned' }]);
  assert.ok(withOrphan.some((r) => r.node.version === 'x/v1'), '孤儿节点必须可见');
});

test('提问：新建会话用 repo 作 cwd、切完全权限、mode=queue', async () => {
  const ctx = fakeCtx();
  const res = await client.__test__.submitPrompt(ctx, '看一下 beta/v1', 'D:/work/demo');
  assert.equal(res.reused, false);
  assert.deepEqual(ctx.created[0], { cwd: 'D:/work/demo' });
  assert.deepEqual(ctx.presets[0], { sessionId: 's-1', preset: 'danger-full-access' });
  assert.equal(ctx.prompts[0].sessionId, 's-1');
  assert.equal(ctx.prompts[0].mode, 'queue');
  assert.deepEqual(ctx.prompts[0].content, [{ type: 'text', text: '看一下 beta/v1' }]);
});

test('提问：同一仓库复用同一个会话（不重复建会话，上下文连贯）', async () => {
  const ctx = fakeCtx();
  // 上一个用例已经写过 D:/work/demo → s-1 的映射（模块级 localStorage）
  const res = await client.__test__.submitPrompt(ctx, '再问一个', 'D:/work/demo');
  assert.equal(res.reused, true);
  assert.equal(ctx.created.length, 0, '复用时不该新建会话');
  assert.equal(ctx.prompts[0].sessionId, 's-1');
});

test('提问：空提示词直接拒（不往 dsh 里塞空轮次）', async () => {
  const ctx = fakeCtx();
  await assert.rejects(() => client.__test__.submitPrompt(ctx, '   ', 'D:/work/demo'));
  assert.equal(ctx.prompts.length, 0);
});

// ── 目标仓库：面板的一等状态 ────────────────────────────────────────────────
//
// go-read 的现场：面板以前永远去读插件自己所在的仓库（tree.json 不在那儿 → NOT_FOUND）。
// 现在目标仓库由面板决定并带给每一次调用，下面钉住这三件事。

test('目标仓库覆盖：写入后读得回，清空即删除', () => {
  const t = client.__test__;
  t.writeRepoOverride('D:/a_go/proj_1/go-read');
  assert.equal(t.readRepoOverride(), 'D:/a_go/proj_1/go-read');
  t.writeRepoOverride('');
  assert.equal(t.readRepoOverride(), '');
});

test('后端调用：GET 把目标仓库放 query，POST 放 body', async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url, init });
    return { status: 200, json: async () => ({ ok: true, data: { fine: true } }) };
  };
  try {
    await client.__test__.callApi('/api/version/tree', { repo: 'D:/a b/repo' });
    assert.equal(seen[0].url, '/dsh-git/api/version/tree?repo=D%3A%2Fa%20b%2Frepo');
    await client.__test__.callApi('/api/version/switch', { method: 'POST', body: { version: 'v1' }, repo: 'D:/x' });
    assert.equal(seen[1].url, '/dsh-git/api/version/switch');
    assert.deepEqual(JSON.parse(seen[1].init.body), { version: 'v1', repo: 'D:/x' });
  } finally {
    globalThis.fetch = real;
  }
});

test('后端错误：抛出带 code 的错误（面板据此区分 NOT_FOUND 给引导）', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({
    status: 404,
    json: async () => ({ ok: false, code: 'NOT_FOUND', error: '找不到 tree.json' }),
  });
  try {
    await assert.rejects(() => client.__test__.callApi('/api/version/tree'), (err) => {
      assert.equal(err.code, 'NOT_FOUND');
      assert.match(err.message, /NOT_FOUND: 找不到 tree.json/);
      return true;
    });
  } finally {
    globalThis.fetch = real;
  }
});
