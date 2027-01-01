// 启用脚本测试：在临时 DSH_HOME 里真跑 scripts/enable-dsh.mjs（不碰 ~/.dsh）。
//
// 钉五件事：
//   1. --dry-run 只打印，不建 profile、不落盘；
//   2. --auto（build 链路）没 profile / 没装过 → 跳过，且完全不调 dsh（假 dsh 未被触发）；
//   3. --auto 已 link 本仓库 → 快路径跳过，同样不调 dsh；
//   4. --auto 半成品 profile（缺 pnpm-workspace.yaml）→ 跳过，不改 package.json；
//   5. 真启用（临时 profile）：按 web 模板建 → link 本仓库 → dump-config 恰好一条，复跑幂等。
// 第 5 条要跑 dsh 与 pnpm（本机没有就跳过），其余四条纯本地、秒级。
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENABLE = join(ROOT, 'scripts', 'enable-dsh.mjs');
const PLUGIN_ROOT = join(ROOT, 'plugin');
const IS_WIN = process.platform === 'win32';

function tempHome() {
  return mkdtempSync(join(tmpdir(), 'dsh-git-enable-'));
}

function runEnable(home, args, extraEnv = {}) {
  return spawnSync(process.execPath, [ENABLE, '--dsh-home', home, ...args], {
    encoding: 'utf8',
    timeout: 240_000,
    windowsHide: true,
    cwd: ROOT,
    env: { ...process.env, DSH_HOME: home, ...extraEnv },
  });
}

/** 假 dsh：被调用就写下标记文件并失败——用来证明 --auto 的快路径确实没调 dsh。 */
function fakeDshDir(marker) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-git-fakedsh-'));
  if (IS_WIN) {
    writeFileSync(join(dir, 'dsh.cmd'), `@echo off\r\necho called >> "${marker}"\r\nexit /b 1\r\n`, 'utf8');
  } else {
    const file = join(dir, 'dsh');
    writeFileSync(file, `#!/bin/sh\necho called >> "${marker}"\nexit 1\n`, 'utf8');
    chmodSync(file, 0o755);
  }
  return dir;
}

function onPath(cmd) {
  const probe = IS_WIN
    ? spawnSync('where', [cmd], { encoding: 'utf8', windowsHide: true })
    : spawnSync('which', [cmd], { encoding: 'utf8' });
  return probe.status === 0;
}

function dshAvailable() {
  const fromEnv = process.env.DSH_BIN_JS;
  if (fromEnv && existsSync(fromEnv)) return true;
  const local = join(ROOT, '.tool', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  return existsSync(local) || onPath('dsh');
}

function writeProfile(home, name, pkg) {
  const dir = join(home, 'profiles', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  return dir;
}

test('--dry-run：只打印计划，不建 profile、不落盘', () => {
  const home = tempHome();
  try {
    const res = runEnable(home, ['--profile', 't-dry', '--dry-run']);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /将执行：/);
    assert.equal(existsSync(join(home, 'profiles', 't-dry')), false, 'dry-run 不应建 profile');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('--auto：没有 profile → 跳过，且不调 dsh', () => {
  const home = tempHome();
  const marker = join(home, 'dsh-called.txt');
  const fake = fakeDshDir(marker);
  try {
    const res = runEnable(home, ['--profile', 't-auto', '--auto'], {
      PATH: `${fake}${IS_WIN ? ';' : ':'}${process.env.PATH}`,
      DSH_BIN_JS: '',
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /没有 profile「t-auto」/);
    assert.equal(existsSync(marker), false, '--auto 跳过路径不应调用 dsh');
    assert.equal(existsSync(join(home, 'profiles', 't-auto')), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fake, { recursive: true, force: true });
  }
});

test('--auto：已 link 本仓库 → 快路径跳过，且不调 dsh', () => {
  const home = tempHome();
  const marker = join(home, 'dsh-called.txt');
  const fake = fakeDshDir(marker);
  try {
    const dir = writeProfile(home, 't-linked', {
      name: 'dsh-profile-t-linked',
      private: true,
      dependencies: { '@flowot/dsh-git-plugin': `link:${PLUGIN_ROOT.replace(/\\/g, '/')}` },
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@flowot/dsh-git-plugin'] } },
    });
    const before = readFileSync(join(dir, 'package.json'), 'utf8');
    const res = runEnable(home, ['--profile', 't-linked', '--auto'], {
      PATH: `${fake}${IS_WIN ? ';' : ':'}${process.env.PATH}`,
      DSH_BIN_JS: '',
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /已 link 到本仓库/);
    assert.equal(existsSync(marker), false, '已 link 时不应调用 dsh');
    assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), before, 'profile 不应被改动');
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fake, { recursive: true, force: true });
  }
});

test('--auto：半成品 profile（缺 pnpm-workspace.yaml）→ 跳过，不改 package.json', () => {
  const home = tempHome();
  const marker = join(home, 'dsh-called.txt');
  const fake = fakeDshDir(marker);
  try {
    const dir = writeProfile(home, 't-half', {
      name: 'dsh-profile-t-half',
      private: true,
      dependencies: { '@flowot/dsh-git-plugin': '^0.1.0' },
    });
    const before = readFileSync(join(dir, 'package.json'), 'utf8');
    const res = runEnable(home, ['--profile', 't-half', '--auto'], {
      PATH: `${fake}${IS_WIN ? ';' : ':'}${process.env.PATH}`,
      DSH_BIN_JS: '',
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /缺 pnpm-workspace\.yaml/);
    assert.equal(existsSync(marker), false, '半成品 profile 不应触发 dsh');
    assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), before, 'profile 不应被改动');
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(fake, { recursive: true, force: true });
  }
});

test('未知参数 → 非零退出并说明', () => {
  const home = tempHome();
  try {
    const res = runEnable(home, ['--nope']);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /未知参数：--nope/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('真启用：临时 profile 建好 + link 本仓库 + dump-config 恰好一条，复跑幂等', { timeout: 300_000 }, (t) => {
  if (!dshAvailable()) {
    t.skip('本机没有 dsh 0.4（DSH_BIN_JS / .tool/dsh / PATH）');
    return;
  }
  if (!onPath('pnpm')) {
    t.skip('dsh plugin add 需要 PATH 上的 pnpm');
    return;
  }
  const home = tempHome();
  try {
    const first = runEnable(home, ['--profile', 't-real']);
    assert.equal(first.status, 0, `首次启用失败：\n${first.stdout}\n${first.stderr}`);
    assert.match(first.stdout, /已按 web 模板建好/);
    assert.match(first.stdout, /已安装/);
    assert.match(first.stdout, /dump-config 里恰好一条 `- id: dsh-git`/);

    const pkg = JSON.parse(readFileSync(join(home, 'profiles', 't-real', 'package.json'), 'utf8'));
    assert.match(String(pkg.dependencies['@flowot/dsh-git-plugin']), /^link:/, '依赖应是 link: 本仓库');
    assert.ok(pkg.dsh.profile.bundles.includes('@flowot/dsh-git-plugin'), 'bundles 应含本插件');

    const second = runEnable(home, ['--profile', 't-real']);
    assert.equal(second.status, 0, `复跑失败：\n${second.stdout}\n${second.stderr}`);
    assert.match(second.stdout, /已 link 到本仓库.*跳过 add/);
    assert.match(second.stdout, /dump-config 里恰好一条 `- id: dsh-git`/);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
