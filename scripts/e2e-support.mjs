// dsh-git · e2e 的环境与夹具（端口 / Chrome / dsh 进程 / 临时仓库 / 假模型 / 提示词工具）。
//
// 场景本体在 scripts/e2e.mjs，这里只放与断言无关、可复用的部分。
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CLI_BIN = join(REPO_ROOT, 'bin', 'git.mjs');
export const PLUGIN_DIR = join(REPO_ROOT, 'plugin');
const IS_WIN = process.platform === 'win32';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

export function chromePath() {
  const fromEnv = process.env.DSH_GIT_CHROME;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const cands = IS_WIN
    ? ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe']
    : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'];
  return cands.find((p) => existsSync(p)) || null;
}

/** dsh 可执行入口：优先 DSH_BIN_JS；否则在 Windows 上找 Volta 装的 bin.js；再退到 PATH 上的 dsh。 */
function dshBinJs() {
  const fromEnv = process.env.DSH_BIN_JS;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const volta = process.env.VOLTA_HOME || join(process.env.LOCALAPPDATA || '', 'Volta');
  const guess = join(volta, 'tools', 'image', 'packages', '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  return existsSync(guess) ? guess : null;
}

export function runDshSync(args, env) {
  const bin = dshBinJs();
  const res = spawnSync(bin ? process.execPath : 'dsh', bin ? [bin, ...args] : args, {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 180_000,
    shell: !bin && IS_WIN,
  });
  if (res.status !== 0) {
    throw new Error(`dsh ${args.join(' ')} 失败（exit ${res.status}）：\n${res.stdout || ''}\n${res.stderr || ''}`);
  }
  return res.stdout || '';
}

export function startDsh(args, env, log) {
  const bin = dshBinJs();
  const child = bin
    ? spawn(process.execPath, [bin, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    : spawn('dsh', args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: IS_WIN });
  child.stdout.on('data', (c) => log.push(String(c)));
  child.stderr.on('data', (c) => log.push(String(c)));
  return child;
}

/** 杀整棵进程树（Windows 上 dsh 可能经 shell 拉起后端子进程，只 kill 壳会留下孤儿 serve）。 */
export function killTree(proc) {
  if (!proc || proc.killed) return;
  if (IS_WIN && proc.pid) {
    try { spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }); } catch { /* 已退出 */ }
  }
  try { proc.kill(); } catch { /* 已退出 */ }
}

/** Windows 上按端口兜底清理残留进程（自动拉起的 dsh-git serve 若没随父进程退出）。 */
export function killPort(port) {
  if (!IS_WIN) return;
  try {
    const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8' });
    for (const line of out.split('\n')) {
      const m = line.match(new RegExp(`:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`));
      if (m) spawnSync('taskkill', ['/pid', m[1], '/T', '/F'], { windowsHide: true });
    }
  } catch { /* 尽力而为 */ }
}

export async function waitFor(fn, { timeout = 60_000, interval = 250, label = '条件' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}${lastError ? `（最后错误：${lastError.message}）` : ''}`);
}

/** 调 dsh-git CLI（--json），失败直接抛。 */
export function cli(repo, env, args) {
  const res = spawnSync(process.execPath, [CLI_BIN, ...args, '--repo', repo, '--json'], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(`dsh-git ${args.join(' ')} 失败：${res.stdout}${res.stderr}`);
  // --json 是带缩进的多行 JSON；前面的 git 告警等杂讯按第一个以 { 开头的行截掉。
  const out = res.stdout.trim().split('\n');
  const at = out.findIndex((line) => line.trimStart().startsWith('{'));
  return JSON.parse(at < 0 ? res.stdout.trim() : out.slice(at).join('\n'));
}

function gitCommit(repo, file, content, message) {
  writeFileSync(join(repo, file), content, 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@local', 'commit', '-m', message], {
    cwd: repo,
    stdio: 'ignore',
  });
}

/** 种子仓库：v0 → alpha/v1（2 提交）→ beta/v1（1 提交）；v0 → gamma/v1（1 提交，与 alpha 并列）。 */
export function seedRepo(repo, env) {
  cli(repo, env, ['init']);
  cli(repo, env, ['new', 'alpha', '--title', '基础框架']);
  gitCommit(repo, 'alpha.txt', 'alpha v1\n', 'feat(alpha): 基线');
  gitCommit(repo, 'alpha.txt', 'alpha v1 + 1\n', 'feat(alpha): 第二次改动');
  cli(repo, env, ['new', 'beta', '--title', '第二条线']);
  gitCommit(repo, 'beta.txt', 'beta\n', 'feat(beta): 增量');
  cli(repo, env, ['switch', 'v0']);
  cli(repo, env, ['new', 'gamma', '--title', '并行线']);
  gitCommit(repo, 'gamma.txt', 'gamma\n', 'feat(gamma): 并行改动');
}

/** 本地 OpenAI 兼容假模型：一律回文本 MOCK_OK，记录每次请求体。 */
export function startMockLlm(port, state) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method !== 'POST' || !String(req.url).includes('chat/completions')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'not found' } }));
        return;
      }
      let json = {};
      try { json = JSON.parse(body); } catch { /* 非 JSON */ }
      state.requests.push(json);
      const base = { id: `chatcmpl-mock-${state.requests.length}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: json.model || 'mock-model' };
      const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'MOCK_OK' }, finish_reason: null }] });
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  return new Promise((resolveServer, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolveServer(server));
  });
}

/** 关掉 dsh 启动时的引导弹窗（它可能盖住面板）。 */
export async function dismissDialogs(page) {
  for (let i = 0; i < 8; i += 1) {
    const dialog = page.locator('[role=dialog]');
    if (!(await dialog.count())) return;
    const first = dialog.first();
    let clicked = false;
    for (const label of ['继续', '取消', '关闭', '我知道了', '跳过']) {
      const button = first.locator('button', { hasText: label });
      if (await button.count()) {
        await button.first().click().catch(() => {});
        clicked = true;
        break;
      }
    }
    if (!clicked) {
      const close = first.locator('button[aria-label="关闭"]');
      if (await close.count()) await close.first().click().catch(() => {});
      else await page.keyboard.press('Escape').catch(() => {});
    }
    await page.waitForTimeout(800);
  }
}

/** 路径等同性比较用：分隔符归一 + 大小写不敏感。 */
export const norm = (p) => resolve(String(p).trim()).replace(/\\/g, '/').toLowerCase();

/** 假模型收到的所有消息里拼出的一段文本（断言提示词内容用）。 */
export function requestText(request) {
  return Array.isArray(request.messages) ? request.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n') : '';
}

/** 一条消息的纯文本（content 可能是 string，也可能是 parts 数组）。 */
function messageText(message) {
  if (!message) return '';
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) {
    return message.content.map((part) => (part && typeof part.text === 'string' ? part.text : '')).join('\n');
  }
  return '';
}

/** 假模型收到的「面板提问」请求：dsh 自己还会发会话标题等请求，不能按请求下标取。 */
export function panelRequests(requests) {
  return requests.filter((request) => (Array.isArray(request.messages) ? request.messages : [])
    .some((m) => m.role === 'user' && messageText(m).startsWith('你在 DeepSeek Harness 的 dsh-git 面板里。')));
}
