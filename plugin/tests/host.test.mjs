// Host 半边（lib/index.js）的契约测试：路由权限 / 代理拦截 / 不碰会话链路。
//
// 不拉起真后端：配置 autoStart=false，于是 ensureStarted 探不到就把状态报成 stopped；
// 这样测的是本包自己的路由与决定，不是 dsh-git 后端的就绪。
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOST = await import(pathToFileURL(join(ROOT, 'lib', 'index.js')).href);

/** 拿一个刚释放的空闲端口当“肯定没有后端”的地址：不依赖默认端口 7934 空闲。 */
async function closedPort() {
  return await new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const OFFLINE_URL = `http://127.0.0.1:${await closedPort()}`;

/** 最小 Cordis 上下文：只需 webServer.register / effect / logger。 */
function fakeCtx() {
  const routes = [];
  const effects = [];
  return {
    routes,
    effects,
    webServer: { register: (route) => { routes.push(route); return () => {}; } },
    effect(fn, label) { effects.push(label); return fn(); },
    logger: { debug() {}, warn() {} },
  };
}

function fakeRes() {
  const out = { status: 0, headers: {}, body: '' };
  return {
    out,
    writeHead(status, headers) { out.status = status; Object.assign(out.headers, headers || {}); },
    end(text) { out.body = text || ''; },
  };
}

const owner = { principal: { kind: 'owner' } };

/** 构造一条 route + 调它的 handler。 */
async function call(ctx, kind, req) {
  const route = ctx.routes.find((r) => r.kind === kind.kind && r.path === kind.path);
  assert.ok(route, `没有注册路由 ${kind.kind} ${kind.path}`);
  const res = fakeRes();
  await route.handler(req, res, req.peer);
  return { status: res.out.status, body: res.out.body ? JSON.parse(res.out.body) : null, route };
}

test('注册两个路由：GET /dsh-git/info（exact）与 /dsh-git/api（prefix）', () => {
  const ctx = fakeCtx();
  HOST.apply(ctx, { autoStart: false, dshGitUrl: OFFLINE_URL });
  const info = ctx.routes.find((r) => r.path === '/dsh-git/info');
  const proxy = ctx.routes.find((r) => r.path === '/dsh-git/api');
  assert.ok(info, '缺 info 路由');
  assert.equal(info.kind, 'exact');
  assert.equal(info.auth, 'required');
  assert.ok(proxy, '缺代理路由');
  assert.equal(proxy.kind, 'prefix');
  assert.equal(proxy.auth, 'required');
});

test('info：owner 拿到 200 与 apiBase / cli / repo；非 owner 一律 403', async () => {
  const ctx = fakeCtx();
  HOST.apply(ctx, { autoStart: false, dshGitUrl: OFFLINE_URL, repo: process.cwd(), cli: 'dsh-git' });
  const ok = await call(ctx, { kind: 'exact', path: '/dsh-git/info' }, { method: 'GET', url: '/dsh-git/info', headers: {}, peer: owner });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.name, '@flowot/dsh-git-plugin');
  assert.equal(ok.body.status, 'stopped', 'autoStart=false 且不可达 → stopped');
  assert.equal(ok.body.apiBase, '/dsh-git/api');
  assert.equal(ok.body.cli, 'dsh-git');
  assert.ok(ok.body.repo, 'repo 应回具体目录');

  const denied = await call(ctx, { kind: 'exact', path: '/dsh-git/info' }, {
    method: 'GET', url: '/dsh-git/info', headers: {}, peer: { principal: { kind: 'guest' } },
  });
  assert.equal(denied.status, 403);

  const anonymous = await call(ctx, { kind: 'exact', path: '/dsh-git/info' }, { method: 'GET', url: '/dsh-git/info', headers: {} });
  assert.equal(anonymous.status, 403, '没有 Peer 也不放行');
});

test('info：非 GET 拒 405', async () => {
  const ctx = fakeCtx();
  HOST.apply(ctx, { autoStart: false, dshGitUrl: OFFLINE_URL });
  const r = await call(ctx, { kind: 'exact', path: '/dsh-git/info' }, { method: 'POST', url: '/dsh-git/info', headers: {}, peer: owner });
  assert.equal(r.status, 405);
});

test('代理：后端不可达时回 503 BACKEND_DOWN（不把请求打成 500）', async () => {
  const ctx = fakeCtx();
  HOST.apply(ctx, { autoStart: false, dshGitUrl: OFFLINE_URL });
  const r = await call(ctx, { kind: 'prefix', path: '/dsh-git/api' }, {
    method: 'GET', url: '/dsh-git/api/version/tree', headers: {}, peer: owner,
  });
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'BACKEND_DOWN');
  assert.equal(r.body.ok, false);
});

test('代理：非 owner 先拦 403（未鉴权不触发后端拉起）', async () => {
  const ctx = fakeCtx();
  HOST.apply(ctx, { autoStart: false, dshGitUrl: OFFLINE_URL });
  const r = await call(ctx, { kind: 'prefix', path: '/dsh-git/api' }, {
    method: 'GET', url: '/dsh-git/api/version/tree', headers: {}, peer: { principal: { kind: 'guest' } },
  });
  assert.equal(r.status, 403);
});

test('注入声明里只有 webServer（不碰会话 / 执行链路）', () => {
  assert.deepEqual(HOST.inject, ['webServer']);
});

test('卸载时回收子进程：注册了 effect 清理器', () => {
  const ctx = fakeCtx();
  HOST.apply(ctx, { autoStart: false, dshGitUrl: OFFLINE_URL });
  assert.ok(ctx.effects.some((l) => String(l).includes('stop auto-started')), '缺子进程回收 effect');
  assert.equal(ctx.effects.length, 3, '三个 effect：回收 + info 路由 + 代理路由');
});
