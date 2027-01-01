#!/usr/bin/env node
// dsh-git · 一条命令启用：把本仓库的 dsh 插件装进某个 dsh profile 并自检
//
// 回答「本机 dsh web 怎么带上这个插件」：不用记安装/验证步骤，跑一遍就知道哪一步不满足。
//
// 用法（仓库根）：
//   pnpm run enable:dsh                    # 默认装进 profile「web」（$DSH_HOME 或 ~/.dsh）
//   pnpm run enable:dsh -- --profile dev   # 别的 profile（不存在会按 web 模板建）
//   pnpm run enable:dsh -- --dry-run       # 只打印要做什么，不动手
//   pnpm run enable:dsh -- --auto          # build 链路：只维护装过本插件的 profile（指回本仓库），不建新 profile
//
// 步骤（幂等）：
//   1. dsh 版本满足 plugin/package.json 的 engines.dsh（>=0.4.0-0 <0.5.0）；
//   2. profile 不存在时按 web 模板建出来；
//   3. profile 里该依赖存在但不是指向本仓库的 link: 时先移除再装（pnpm add <目录>
//      遇到同名依赖会把它当 registry 名去拉，实测 ERR_PNPM_FETCH_404）；
//   4. dsh plugin --profile <name> add -w <plugin/（已 link 到本仓库就跳过）；
//   5. dsh --profile <name> --dump-config 里**恰好一条** `- id: dsh-git`；
//   6. 仓库 dist/index.js 在不在（插件 autoStart 会用 PATH 上的 `dsh-git` 拉起后端，
//      没构建过就只能靠 dshGitBin 指定 bin/git.mjs）；
//   7. PATH 上有没有 `dsh-git`（没有就跑 pnpm run link:local）。
//
// 只写 $DSH_HOME/profiles/<name>，不动 dsh-git 数据；装完重启 dsh web 生效。
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_ROOT = join(REPO_ROOT, 'plugin');
const CLI_BIN = join(REPO_ROOT, 'bin', 'git.mjs');
// profile 的 dependencies 里记的是包名（plugin/package.json 的 name）。
const PLUGIN_NAME = '@flowot/dsh-git-plugin';
// 旧的无 scope 包名：改名后若还留在 profile 里，两包各插一条 `- id: dsh-git`，
// dsh 启动时重复 entry 直接报错，所以发现旧包名必须先摘掉再装新的。
const LEGACY_PLUGIN_NAMES = ['dsh-git-plugin'];
// dump-config 里认的 loader id（plugin/cordis.patch.yml 的 `- id: dsh-git`）。
const ENTRY_ID = 'dsh-git';
const CLI_NAME = 'dsh-git';

let AUTO = false;

function parseArgs(argv) {
  const out = {
    profile: 'web',
    dryRun: false,
    auto: false,
    help: false,
    dshHome: process.env.DSH_HOME || join(homedir(), '.dsh'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--profile') out.profile = argv[++i];
    else if (a === '--dsh-home') out.dshHome = argv[++i];
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--auto') out.auto = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  if (!out.profile) throw new Error('--profile 不能为空');
  if (!out.dshHome) throw new Error('--dsh-home 不能为空');
  return out;
}

/** dsh 定位与调用：DSH_BIN_JS → 仓库 .tool/dsh → PATH；PATH 上的 .cmd 在 Windows 需 shell。 */
function makeDsh() {
  const fromEnv = process.env.DSH_BIN_JS;
  if (fromEnv && existsSync(fromEnv)) {
    return { argv: (a) => [process.execPath, fromEnv, ...a], shell: false, label: fromEnv };
  }
  const local = join(REPO_ROOT, '.tool', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  if (existsSync(local)) {
    return { argv: (a) => [process.execPath, local, ...a], shell: false, label: local };
  }
  return { argv: (a) => ['dsh', ...a], shell: process.platform === 'win32', label: 'dsh（PATH）' };
}

function shellQuote(token) {
  const s = String(token);
  return /[\s"&|<>^]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s;
}

function run(dsh, args, env) {
  const full = dsh.argv(args);
  const opts = { env, encoding: 'utf8', timeout: 180_000, cwd: REPO_ROOT, windowsHide: true };
  if (dsh.shell) return spawnSync(full.map(shellQuote).join(' '), { ...opts, shell: true });
  return spawnSync(full[0], full.slice(1), opts);
}

/** 粗略 semver 比较（只支持 x.y.z(-pre)，够判 engines.dsh 的范围）。 */
function parseVersion(v) {
  const m = String(v).match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ?? null };
}

function cmp(a, b) {
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] - b[key];
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === null) return 1;
  if (b.pre === null) return -1;
  return a.pre < b.pre ? -1 : 1;
}

/** 引擎范围形如 '>=0.4.0-0 <0.5.0'：逐条比较。 */
function satisfies(version, range) {
  const parsed = parseVersion(version);
  if (!parsed) return false;
  for (const clause of String(range).split(/\s+/).filter(Boolean)) {
    const m = clause.match(/^(>=|<=|>|<|=)?\s*(.+)$/);
    if (!m) return false;
    const bound = parseVersion(m[2]);
    if (!bound) return false;
    const diff = cmp(parsed, bound);
    const op = m[1] || '=';
    if (op === '>=' && diff < 0) return false;
    if (op === '<=' && diff > 0) return false;
    if (op === '>' && diff <= 0) return false;
    if (op === '<' && diff >= 0) return false;
    if (op === '=' && diff !== 0) return false;
  }
  return true;
}

/** PATH 上能不能解析某个命令（autoStart 就是靠它拉起 serve）。 */
function onPath(cmd, env) {
  const probe = process.platform === 'win32'
    ? spawnSync('where', [cmd], { env, encoding: 'utf8', windowsHide: true })
    : spawnSync('which', [cmd], { env, encoding: 'utf8' });
  return probe.status === 0;
}

/** 路径等同性：分隔符归一；Windows 下大小写不敏感（profile 里的 link: 与仓库路径写法不一定一致）。 */
function samePath(a, b) {
  const norm = (p) => resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '');
  const x = norm(a);
  const y = norm(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

function isLinkedToRepo(spec) {
  return typeof spec === 'string' && spec.startsWith('link:') && samePath(spec.slice(5), PLUGIN_ROOT);
}

/**
 * --auto（build 链路）的决策：只在 profile 已存在、且装过本插件时动手；
 * 已经 link 到本仓库时走快路径（只读文件，不调 dsh，build 不额外变慢）。
 */
async function autoDecision(opts, profileDir, profilePkgPath) {
  if (!existsSync(profilePkgPath)) {
    return { proceed: false, level: 'info', text: `没有 profile「${opts.profile}」（${profilePkgPath}），跳过；首次安装跑 pnpm run enable:dsh` };
  }
  let pkg;
  try {
    pkg = JSON.parse(await readFile(profilePkgPath, 'utf8'));
  } catch {
    return { proceed: false, level: 'info', text: `读不动 ${profilePkgPath}，跳过` };
  }
  const current = pkg.dependencies?.[PLUGIN_NAME];
  const legacy = LEGACY_PLUGIN_NAMES.filter((name) => pkg.dependencies?.[name]);
  if (!legacy.length && isLinkedToRepo(current)) {
    return { proceed: false, level: 'ok', text: `profile「${opts.profile}」已 link 到本仓库（${current}），无需改动` };
  }
  if (!legacy.length && !current) {
    return { proceed: false, level: 'info', text: `profile「${opts.profile}」没装过 ${PLUGIN_NAME}，跳过；要装跑 pnpm run enable:dsh` };
  }
  // pnpm add -w 只能在 workspace 里跑：dsh 初始化的 profile 都带 pnpm-workspace.yaml；
  // 手工造的半成品 profile 缺它，pnpm 直接拒绝（实测）。缺了就跳过。
  if (!existsSync(join(profileDir, 'pnpm-workspace.yaml'))) {
    return { proceed: false, level: 'info', text: `profile「${opts.profile}」缺 pnpm-workspace.yaml（不是 dsh 初始化出来的完整 profile），跳过` };
  }
  const why = [current ? `当前 ${current}` : '当前未装', legacy.length ? `旧包名 ${legacy.join(', ')}` : ''].filter(Boolean).join('，');
  return { proceed: true, text: `把 profile「${opts.profile}」的 ${PLUGIN_NAME} 指回本仓库（${why}）` };
}

function log(kind, text) {
  const tag = { ok: '✔', warn: '⚠', fail: '✘', info: '·' }[kind];
  process.stdout.write(`${tag} ${text}\n`);
}

/** --auto（build 链路）永远不挡构建：失败降级成警告，真正的启用由 pnpm run enable:dsh 做。 */
function fail(text) {
  log(AUTO ? 'warn' : 'fail', text);
  if (!AUTO) process.exitCode = 1;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  AUTO = opts.auto;
  if (opts.help) {
    process.stdout.write('用法：node scripts/enable-dsh.mjs [--profile web] [--dsh-home <dir>] [--dry-run] [--auto]\n');
    return;
  }

  const pluginManifest = JSON.parse(await readFile(join(PLUGIN_ROOT, 'package.json'), 'utf8'));
  if (pluginManifest.name !== PLUGIN_NAME) {
    fail(`plugin/package.json 的 name 是 ${pluginManifest.name}，与脚本预期的 ${PLUGIN_NAME} 不一致`);
    return;
  }
  if (AUTO) {
    const decision = await autoDecision(opts, join(opts.dshHome, 'profiles', opts.profile), join(opts.dshHome, 'profiles', opts.profile, 'package.json'));
    log(decision.level, `--auto：${decision.text}`);
    if (!decision.proceed) return;
  }

  const profileDir = join(opts.dshHome, 'profiles', opts.profile);
  const profilePkgPath = join(profileDir, 'package.json');
  const env = { ...process.env, DSH_HOME: opts.dshHome };
  const dsh = makeDsh();
  const restart = opts.profile === 'web' ? 'dsh web' : `dsh --profile ${opts.profile} web`;

  if (opts.dryRun) {
    log('info', `dsh = ${dsh.label}；DSH_HOME = ${opts.dshHome}；目标 profile = ${opts.profile}`);
    log('info', `将执行：版本核对 → 必要时按 web 模板建 profile → 必要时把 ${PLUGIN_NAME} 改指本仓库 → dsh plugin add -w plugin/ → dump-config 验证（恰好一条）→ 查 dist / PATH`);
    log('info', `装完重启：${restart}`);
    return;
  }

  log('info', `dsh = ${dsh.label}；DSH_HOME = ${opts.dshHome}；目标 profile = ${opts.profile}`);

  // ── 1. dsh 版本 ────────────────────────────────────────────────────────────
  const verRes = run(dsh, ['--version'], env);
  if (verRes.status !== 0) {
    fail(`找不到可用的 dsh（${dsh.label}）：${(verRes.stderr || verRes.stdout || '').trim() || `exit ${verRes.status}`}`);
    return;
  }
  const version = String(verRes.stdout || '').trim().split(/\s+/).pop() || '';
  const engine = pluginManifest.engines?.dsh || '';
  if (satisfies(version, engine)) {
    log('ok', `dsh ${version} 满足插件的 engines.dsh（${engine}）`);
  } else {
    log('warn', `dsh ${version} 不满足插件的 engines.dsh（${engine}），插件可能加载失败；仍继续，请自行确认兼容性。`);
  }

  // ── 2. profile 存在性 ──────────────────────────────────────────────────────
  if (existsSync(profilePkgPath)) {
    log('ok', `profile「${opts.profile}」已存在（${profileDir}）`);
  } else {
    log('info', `profile「${opts.profile}」不存在，按 web 模板新建：dsh --profile ${opts.profile} --from-default-profile web --help`);
    const res = run(dsh, ['--profile', opts.profile, '--from-default-profile', 'web', '--help'], env);
    if (res.status !== 0 || !existsSync(profilePkgPath)) {
      fail(`建 profile 失败：\n${String(res.stdout || '').slice(-1500)}\n${String(res.stderr || '').slice(-1500)}`);
      return;
    }
    log('ok', `profile「${opts.profile}」已按 web 模板建好`);
  }

  // ── 3. 迁移：旧包名、或同名但不是本仓库 link 的形态先摘掉 ──────────────────
  // 两类都要先 remove 再 add：
  //   · 旧包名 dsh-git-plugin：与新包各插一条 `- id: dsh-git`，dsh 启动即报重复 entry；
  //   · 同名但不是指向本仓库的 link（如 registry 形态）：pnpm add <本地目录> 会把已有
  //     的同名 spec 当 registry 名去拉，直接 ERR_PNPM_FETCH_404（实测）。
  const beforePkg = JSON.parse(await readFile(profilePkgPath, 'utf8'));
  const legacy = LEGACY_PLUGIN_NAMES.filter((name) => beforePkg.dependencies?.[name]);
  const strayed = beforePkg.dependencies?.[PLUGIN_NAME] !== undefined && !isLinkedToRepo(beforePkg.dependencies[PLUGIN_NAME]);
  if (legacy.length || strayed) {
    const backupPath = `${profilePkgPath}.bak`;
    if (!existsSync(backupPath)) {
      await writeFile(backupPath, `${JSON.stringify(beforePkg, null, 2)}\n`, 'utf8');
    }
    const what = [...legacy, ...(strayed ? [`${PLUGIN_NAME}（${beforePkg.dependencies[PLUGIN_NAME]}，非本仓库 link）`] : [])];
    log('info', `迁移 ${what.join('、')} → ${PLUGIN_NAME} link 本仓库（原 profile 已备份到 ${backupPath}）`);
    for (const name of [...legacy, ...(strayed ? [PLUGIN_NAME] : [])]) {
      const res = run(dsh, ['plugin', '--profile', opts.profile, 'remove', name], env);
      if (res.status !== 0) {
        fail(`移除 ${name} 失败：\n${String(res.stdout || '').slice(-1500)}\n${String(res.stderr || '').slice(-1500)}`);
        return;
      }
      log('ok', `已从 profile 移除 ${name}`);
    }
  }

  // ── 4. 装插件（幂等；没 link 到本仓库就（重）装） ─────────────────────────
  const profilePkg = JSON.parse(await readFile(profilePkgPath, 'utf8'));
  const already = profilePkg.dependencies?.[PLUGIN_NAME];
  let installed = false;
  if (isLinkedToRepo(already)) {
    log('ok', `${PLUGIN_NAME} 已 link 到本仓库（${already}），跳过 add`);
  } else {
    log('info', `${already ? `把 ${PLUGIN_NAME}（${already}）改指本仓库` : `安装 ${PLUGIN_NAME}`}：dsh plugin --profile ${opts.profile} add -w ${PLUGIN_ROOT}`);
    const res = run(dsh, ['plugin', '--profile', opts.profile, 'add', '-w', PLUGIN_ROOT], env);
    if (res.status !== 0) {
      fail(`dsh plugin add 失败：\n${String(res.stdout || '').slice(-1500)}\n${String(res.stderr || '').slice(-1500)}`);
      return;
    }
    installed = true;
    log('ok', `${PLUGIN_NAME} 已安装`);
  }

  // ── 5. dump-config 验证（必须恰好一条） ───────────────────────────────────
  const dump = run(dsh, ['--profile', opts.profile, '--dump-config'], env);
  if (dump.status !== 0) {
    fail(`dump-config 失败（插件可能没挂上）：\n${String(dump.stdout || '').slice(-1500)}\n${String(dump.stderr || '').slice(-1500)}`);
    return;
  }
  const entries = String(dump.stdout || '').match(new RegExp(`- id: ${ENTRY_ID}`, 'g'))?.length ?? 0;
  if (entries === 1) {
    log('ok', `dump-config 里恰好一条 \`- id: ${ENTRY_ID}\`（插件挂载成功）`);
  } else if (entries === 0) {
    fail(`dump-config 里没找到 \`- id: ${ENTRY_ID}\`，插件没挂上，检查上面的 add 输出`);
    return;
  } else {
    fail(`dump-config 里有 ${entries} 条 \`- id: ${ENTRY_ID}\`（重复挂载）：检查 profile 里是否装了两份 ${PLUGIN_NAME}`);
    return;
  }

  // ── 6. 后端构建产物（自动拉起 serve 的前提） ───────────────────────────────
  if (existsSync(join(REPO_ROOT, 'dist', 'index.js'))) {
    log('ok', '仓库 dist/index.js 已在（bin/git.mjs 直接跑构建产物）');
  } else {
    log('warn', '仓库还没有 dist/index.js：先跑 `pnpm build`，否则插件自动拉起的 serve 会立刻失败（或在 profile 里给 dsh-git 配 dshGitBin）');
  }

  // ── 7. PATH 上的 CLI（autoStart 默认靠它拉起后端） ─────────────────────────
  if (onPath(CLI_NAME, env)) {
    log('ok', `PATH 上能解析 ${CLI_NAME} CLI（autoStart 可直接拉起 serve）`);
  } else {
    log('warn', `PATH 上没有 ${CLI_NAME}：先跑 \`pnpm run link:local\`（把全局启动器指回本仓库），或在 profile 里给 dsh-git 配 dshGitBin: ${CLI_BIN}`);
  }

  log('info', `${installed ? '启用完成。' : '配置确认无误。'}重启 dsh Web 生效：${restart}；侧栏会出现「dsh-git」入口。`);
}

main().catch((error) => {
  process.stderr.write(`enable 失败：${error?.stack || error}\n`);
  process.exitCode = AUTO ? 0 : 1;
});
