// @flowot/dsh-git-plugin · DeepSeek Harness（dsh）插件——Host 半边（0.4.x）
//
// 这一半只做三件事（零外部依赖，只用 Node 内置模块）：
//   1. 把 dsh-git 后端要用的信息放在一个同源路由上：GET /dsh-git/info
//      （后端地址、CLI 名、进程状态、目标仓库路径）。浏览器半边（lib/client.js）
//      在画第一屏前读它。
//   2. 同源代理：/dsh-git/api/* → <后端>/api/*。面板与 dsh 页面同源，因此不必开 CORS，
//      也不需要把后端端口写进前端；每条请求由 Host 补上 `repo`（目标仓库）。
//   3. 绑定 dsh-git 的生命周期：探测后端不可达且 autoStart 为真时拉起
//      `dsh-git serve --port <port> --no-open`（插件卸载或宿主退出时回收子进程）。
//
// 不碰 DSH 的会话/执行链路——按钮触发后由浏览器半边走 dsh 自己的
// remote.session.create + remote.session.prompt，Host 这半不参与。
//
// 安装：dsh plugin --profile web add ./plugin
//
// 配置（profile 的 cordis.patch.yml 按 id 覆盖）：
//   repo         string  目标 Git 仓库绝对路径，默认 Host 进程 cwd（面板与 AI 都操作它）
//   dshGitUrl    string  dsh-git 后端地址，默认 http://127.0.0.1:7934
//   cli          string  PATH 上的 dsh-git CLI 名，默认 "dsh-git"（提示词里告诉 agent 的命令）
//   autoStart    boolean 地址不可达时是否自动拉起后端的 serve，默认 true
//   dshGitBin    string  可选：bin/git.mjs 绝对路径（.mjs 用当前 node 跑）
//   startTimeoutMs number 自动拉起的就绪等待上限，默认 15000
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'dsh-git';

/** 同源路由依赖 dsh-host-webserver 的 ctx.webServer。 */
export const inject = ['webServer'];

const INFO_PATH = '/dsh-git/info';
/** 代理前缀：面板发 /dsh-git/api/version/tree，Host 转给后端 /api/version/tree。 */
const PROXY_PREFIX = '/dsh-git/api';

/** 本包所在目录（<repo>/plugin）。 */
const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULTS = {
  repo: '',
  dshGitUrl: 'http://127.0.0.1:7934',
  cli: 'dsh-git',
  autoStart: true,
  dshGitBin: '',
  startTimeoutMs: 15000,
};

/** 展开 `~` / `~/x` / `~\x`，其余原样返回。 */
function expandHome(input) {
  const raw = String(input || '').trim();
  if (raw === '~') return homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(homedir(), raw.slice(2));
  return raw;
}

function toAbsolute(input) {
  const expanded = expandHome(input);
  return expanded ? resolve(expanded) : '';
}

/** 目录里有 bin/git.mjs 就是 dsh-git 仓库根。 */
function isDshGitRoot(dir) {
  if (!dir) return false;
  try { return existsSync(join(dir, 'bin', 'git.mjs')); } catch { return false; }
}

/** 本包自己所在的 dsh-git 仓库根（开发期不用手填 repo 就能直接用）。 */
const SELF_REPO = isDshGitRoot(resolve(PKG_ROOT, '..')) ? resolve(PKG_ROOT, '..') : '';

/** 目录里有 tree.json（或 .bak）就是 dsh-git 仓库——面板真正要打开的那一个。 */
function hasTree(dir) {
  if (!dir) return false;
  try { return existsSync(join(dir, 'tree.json')) || existsSync(join(dir, 'tree.json.bak')); } catch { return false; }
}

function isGitRepo(dir) {
  if (!dir) return false;
  try { return existsSync(join(dir, '.git')); } catch { return false; }
}

/**
 * 默认目标仓库：显式配置 → dsh 启动目录（用户通常就在自己的仓库里起 dsh）→ 插件自带仓库。
 *
 * 早先的默认值是「插件自带仓库」，于是从任何仓库里启动 dsh web 都会去读 dsh-git 自己，
 * 面板上只剩 NOT_FOUND（go-read 的现场就是这么来的）。这里的顺序保证：只要用户在
 * 某个 dsh-git 仓库里启动，面板打开的就是它；开发期在自己仓库里启动也照样能跑。
 */
function pickRepo(configured, hostCwd) {
  if (configured) return { repo: configured, repoSource: 'config' };
  const candidates = [
    { path: hostCwd, source: 'cwd' },
    { path: SELF_REPO, source: 'plugin-repo' },
  ].filter((c) => c.path);
  const withTree = candidates.find((c) => hasTree(c.path));
  if (withTree) return { repo: withTree.path, repoSource: withTree.source };
  const git = candidates.find((c) => isGitRepo(c.path));
  if (git) return { repo: git.path, repoSource: git.source };
  return { repo: hostCwd || SELF_REPO || process.cwd(), repoSource: 'fallback' };
}

function normalizeBase(input) {
  const raw = String(input || DEFAULTS.dshGitUrl).trim().replace(/\/+$/, '');
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}`;
  } catch {
    return DEFAULTS.dshGitUrl;
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** 读请求体（上限 1 MiB：这些接口只传参数，不传文件）。 */
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1024 * 1024) throw new Error('请求体过大');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx dsh Host 的 Cordis 上下文
 * @param {Partial<typeof DEFAULTS>} [config] 行配置（可缺省）
 */
export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...(config && typeof config === 'object' ? config : {}) };
  const baseUrl = normalizeBase(cfg.dshGitUrl);
  // 目标仓库：插件配置优先；没配就跟着 dsh 启动目录走（见 pickRepo）。
  const hostCwd = process.cwd();
  const picked = pickRepo(toAbsolute(cfg.repo), hostCwd);
  const repo = picked.repo;
  // 面板上可一键切换的其它候选（已解析的绝对路径，去重）。
  const repoOptions = [...new Set([repo, hostCwd, SELF_REPO].filter(Boolean))];
  let child = null;
  let starting = null;
  let lastError = null;
  let shellSpawned = false;

  const probe = async () => {
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1500) });
      return res.ok;
    } catch {
      return false;
    }
  };

  const spawnServer = () => {
    const port = new URL(baseUrl).port || (baseUrl.startsWith('https:') ? '443' : '80');
    const args = ['serve', '--port', port, '--no-open'];
    const bin = String(cfg.dshGitBin || '').trim();
    let cmd;
    let argv;
    if (bin) {
      if (/\.(mjs|cjs|js)$/i.test(bin)) {
        cmd = process.execPath;
        argv = [bin, ...args];
      } else {
        cmd = bin;
        argv = args;
      }
    } else {
      cmd = String(cfg.cli || 'dsh-git').trim() || 'dsh-git';
      argv = args;
    }
    const wireChild = (proc) => {
      proc.stdout?.on('data', (chunk) => ctx.logger?.debug?.(`dsh-git: ${String(chunk).trimEnd()}`));
      proc.stderr?.on('data', (chunk) => ctx.logger?.debug?.(`dsh-git: ${String(chunk).trimEnd()}`));
      proc.on('error', (error) => { lastError = `spawn ${cmd} 失败：${error.message}`; });
      proc.on('exit', () => { if (child === proc) child = null; });
      return proc;
    };
    // .cmd / .bat 在 Windows 上必须经 shell 才能 spawn；已知 .mjs 走 node 不需要。
    const useShell = process.platform === 'win32' && (bin === '' || /\.(cmd|bat)$/i.test(cmd));
    shellSpawned = useShell;
    if (useShell) {
      const line = [`"${cmd}"`, ...argv].join(' ');
      return wireChild(spawn(line, { env: process.env, stdio: ['ignore', 'pipe', 'pipe'], shell: true, windowsHide: true }));
    }
    return wireChild(spawn(cmd, argv, { env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }));
  };

  /** @returns {Promise<'running' | 'stopped' | 'error'>} */
  const ensureStarted = async () => {
    if (await probe()) return 'running';
    if (cfg.autoStart !== true) return 'stopped';
    if (starting) return starting;
    starting = (async () => {
      try {
        lastError = null;
        child = spawnServer();
        const deadline = Date.now() + Number(cfg.startTimeoutMs || DEFAULTS.startTimeoutMs);
        while (Date.now() < deadline) {
          if (await probe()) return 'running';
          if (!child) break; // 子进程已退出（命令不存在 / 启动参数错）
          await sleep(250);
        }
        if (!lastError) lastError = `dsh-git 在 ${cfg.startTimeoutMs || DEFAULTS.startTimeoutMs}ms 内没有就绪（${baseUrl}）`;
        return 'error';
      } catch (error) {
        lastError = error?.message || String(error);
        return 'error';
      } finally {
        starting = null;
      }
    })();
    return starting;
  };

  const stopChild = () => {
    const proc = child;
    child = null;
    if (!proc) return;
    // Windows 上经 shell 拉起时 proc 是 cmd.exe 包装：只 kill 它会把真正的 node 留在后台。
    if (process.platform === 'win32' && shellSpawned && proc.pid) {
      try { spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }); } catch { /* 已经退出 */ }
    }
    if (!proc.killed) {
      try { proc.kill(); } catch { /* 已经退出 */ }
    }
  };
  const onProcessExit = () => stopChild();
  process.once('exit', onProcessExit);

  ctx.effect(() => () => {
    process.removeListener('exit', onProcessExit);
    stopChild();
  }, 'dsh-git: stop auto-started serve');

  // ---- info：浏览器半边开屏读一次 ----
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    auth: 'required',
    path: INFO_PATH,
    handler: async (req, res, peer) => {
      if (peer?.principal?.kind !== 'owner') {
        sendJson(res, 403, { code: 'forbidden', message: 'owner access required' });
        return;
      }
      if (req.method !== 'GET') {
        sendJson(res, 405, { code: 'method-not-allowed', message: 'GET only' });
        return;
      }
      const status = await ensureStarted();
      sendJson(res, 200, {
        name: '@flowot/dsh-git-plugin',
        status,
        error: lastError,
        apiBase: PROXY_PREFIX,
        cli: String(cfg.cli || 'dsh-git'),
        repo: repo || process.cwd(),
        repoSource: picked.repoSource,
        repoOptions,
        hostCwd: process.cwd(),
      });
    },
  }), `dsh-git: GET ${INFO_PATH}`);

  // ---- 同源代理：/dsh-git/api/* → <后端>/api/* ----
  //
  // 为何代理而不是让前端直连后端：面板与 dsh 页面同源，代理后不必开 CORS、不必把端口
  // 暴露给前端；同时 Host 可以统一补 `repo`（目标仓库）与注入鉴权，前端只发业务参数。
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    auth: 'required',
    path: PROXY_PREFIX,
    handler: async (req, res, peer) => {
      if (peer?.principal?.kind !== 'owner') {
        sendJson(res, 403, { code: 'forbidden', message: 'owner access required' });
        return;
      }
      const state = await ensureStarted();
      if (state !== 'running') {
        sendJson(res, 503, { ok: false, code: 'BACKEND_DOWN', error: lastError || 'dsh-git 后端未就绪' });
        return;
      }
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      // 目标仓库：调用方可以显式给（面板支持切仓库），否则用插件配置的那一个。
      const wantRepo = url.searchParams.get('repo') || repo || process.cwd();
      url.searchParams.delete('repo');
      let body;
      try {
        if (req.method !== 'GET' && req.method !== 'HEAD') body = await readBody(req);
      } catch (error) {
        sendJson(res, 400, { ok: false, code: 'INVALID_INPUT', error: error?.message || String(error) });
        return;
      }
      const payload = { ...(body || {}), repo: (body && body.repo) || wantRepo };
      const isRead = req.method === 'GET' || req.method === 'HEAD';
      // GET 的 repo 走 query（后端读 query），写请求走 body。
      if (isRead) url.searchParams.set('repo', String(payload.repo));
      const target = `${baseUrl}${url.pathname.slice('/dsh-git'.length)}${url.search}`;
      try {
        const sent = await fetch(target, {
          method: req.method,
          headers: { 'content-type': 'application/json; charset=utf-8', accept: 'application/json' },
          ...(isRead ? {} : { body: JSON.stringify(payload) }),
          signal: AbortSignal.timeout(120_000),
        });
        const text = await sent.text();
        res.writeHead(sent.status, {
          'content-type': sent.headers.get('content-type') || 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(text);
      } catch (error) {
        sendJson(res, 502, { ok: false, code: 'EXTERNAL', error: `dsh-git 后端请求失败: ${error?.message || String(error)}` });
      }
    },
  }), `dsh-git: ${PROXY_PREFIX}/*`);
}

export const __test__ = { pickRepo, hasTree, isGitRepo };
