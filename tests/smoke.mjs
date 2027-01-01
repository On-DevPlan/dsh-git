// smoke 测试：生成的 CLI 在真实进程里跑通关键路径。
// 这些是「面板能起、命令能跑」的最小证明——比单元测试更接近用户实际体验。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'git.mjs');

// 每个用例独立存储，避免写脏用户真实目录，也避免用例间计数互相干扰
function run(cmdline, cwd = tmpdir()) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-git-smoke-'));
  // execFile 不走 shell，必须把命令串拆成 token 数组——
  // 整串塞进去会被当成一个 argv 元素，CLI 侧报「未知命令」。
  return exec(process.execPath, [BIN, ...cmdline.split(' ').filter(Boolean)], {
    cwd,
    env: { ...process.env, DSH_GIT_STORE: join(dir, 'store.json') },
  });
}

test('version 输出裸版本号（可被 V=$(dsh-git version) 消费）', async () => {
  const { stdout } = await run('version');
  assert.match(stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test('routes: 命令表含 bootstrap/health/greet 且带 HTTP 对照', async () => {
  const { stdout } = await run('routes --json');
  const r = JSON.parse(stdout);
  assert.ok(r.count >= 7, `至少 7 条命令，实际 ${r.count}`);
  const ids = r.routes.map((x) => x.id);
  for (const id of ['home.bootstrap', 'home.health', 'home.greet']) {
    assert.ok(ids.includes(id), `缺命令 ${id}`);
  }
  const greet = r.routes.find((x) => x.id === 'home.greet');
  assert.equal(greet.http, 'POST /api/greet');
});

test('greet：返回问候且计数累计（CLI ↔ 存储闭环）', async () => {
  const r = JSON.parse((await run('greet 世界 --json')).stdout);
  assert.match(r.greeting, /世界/);
  assert.equal(r.count, 1);
  // 同一存储路径由 run() 每次重新生成，这里直接验证渲染串形态
  const text = (await run('greet 世界')).stdout;
  assert.match(text, /你好，世界/);
});

test('health：自检通过', async () => {
  const r = JSON.parse((await run('health --json')).stdout);
  assert.equal(r.status, 'ok');
});

test('greet 缺名字被拒且 exit 1', async () => {
  await assert.rejects(
    () => run('greet'),
    (err) => {
      assert.match(err.stderr, /缺少必填|name/);
      return true;
    }
  );
});

test('help <模块>：主题是位置参数（help home 列出该模块命令）', async () => {
  const text = (await run('help home')).stdout;
  assert.match(text, /home · 首页/, '模块标题应作为列表标题');
  assert.match(text, /greet/, 'home 模块的命令应在其中');
});

test('help 与 --help 同义：概览 / 模块 / 单条三层都可走', async () => {
  // L1 概览：不展开命令表
  for (const args of ['', 'help', '--help']) {
    const text = (await run(args)).stdout;
    assert.match(text, /模块:/, `args="${args}" 没走概览`);
    assert.doesNotMatch(text, /dsh-git skill install/, `args="${args}" 不该平铺全部命令`);
  }
  // L2 模块：签名列表（不含字段说明）
  const group = (await run('home --help')).stdout;
  assert.match(group, /dsh-git greet <name>/, '模块层要给签名');
  assert.doesNotMatch(group, /大声问候/, '字段说明只在单条详情里展开');
  // L3 单条：参数/选项表
  const detail = (await run('greet --help')).stdout;
  assert.match(detail, /参数:/);
  assert.match(detail, /大声问候/, '单条详情要展开字段说明');
  assert.match(detail, /对应路由: POST \/api\/greet/);
  // `help <单条>` 与 `<命令> --help` 同一份渲染
  assert.match((await run('help greet')).stdout, /大声问候/);
  // 全表留给 --all
  assert.match((await run('help --all')).stdout, /全部命令（\d+ 条）/);
});

test('help 的入口词与 --all 组合不退化成「把词当主题」', async () => {
  // 开头的 help 是入口词：`help home --help` 与 `home --help` 同义
  assert.match((await run('help home --help')).stdout, /home · 首页/);
  // `--all` 与 `--help` 组合是全表范围，不是主题
  assert.match((await run('home --help --all')).stdout, /全部命令（home 的全部 \d+ 条）/);
  // 不收位置参数的命令，末尾 help 只能是求助词（version 没有「名字」叫 help）
  assert.match((await run('version help')).stdout, /dsh-git version/);
});

test('help 词可出现在中间：skill help install ≡ skill install --help（收位置参数的命令里仍是参数值）', async () => {
  const mid = (await run('skill help install')).stdout;
  const flag = (await run('skill install --help')).stdout;
  assert.equal(mid, flag, '两处入口必须落到同一份单条详情');
  assert.match(mid, /dsh-git skill install/);
  // `greet help` 里的 help 是名字（greet 收位置参数），不能被当成求助词吃掉
  assert.match((await run('greet help')).stdout, /你好，help/);
});

test('未知帮助主题 exit 1，--json 时 code 是 NOT_FOUND', async () => {
  await assert.rejects(() => run('help nope'), (err) => err.code === 1);
  // 失败时 execFile 的 reject 里带 stdout：--json 的错误对象仍可解析
  const payload = JSON.parse(await run('help nope --json').catch((e) => e.stdout));
  assert.equal(payload.code, 'NOT_FOUND');
});

test('--help 是别的 flag 的值时不算求助（`--key --help` 报缺值）', async () => {
  // 独立 token 的 --help 紧跟在一个取值 flag 后面：它是那个 flag 的值。
  // 若当求助，用户会拿到帮助文本而不是「缺值」报错，真正的笔误被藏起来。
  await assert.rejects(
    () => run('setting set --key --help'),
    (err) => /参数 --key 需要提供值/.test(err.stderr),
  );
  // `--key=--help` 一直安全：不是独立 token，直接进校验
  await assert.rejects(
    () => run('setting set --key=--help'),
    (err) => /未知设置项: --help/.test(err.stderr),
  );
});

test('未知命令 exit 1', async () => {
  await assert.rejects(() => run('nope'));
});

// 没带参数不直接拒绝：命令组给该组 help + 缺子命令说明（必填/可选口径）；
// 单条命令缺必填参数时补打该命令的「参数/选项」表。
test('命令组不带子命令 → 该组 help + 缺子命令说明（不再报未知命令）', async () => {
  await assert.rejects(
    () => run('skill'),
    (err) => {
      assert.equal(err.code, 1);
      assert.match(err.stdout, /缺少子命令: skill/);
      assert.match(err.stdout, /skill · Skill/);
      assert.match(err.stdout, /dsh-git skill install/);
      assert.match(err.stdout, /<参数> = 必填/);
      assert.doesNotMatch(err.stdout + err.stderr, /未知命令/);
      return true;
    }
  );
});

test('命令组不带子命令 + --json → INVALID_INPUT 与子命令清单', async () => {
  await assert.rejects(
    () => run('skill --json'),
    (err) => {
      const payload = JSON.parse(err.stdout);
      assert.equal(payload.code, 'INVALID_INPUT');
      assert.match(payload.error, /缺少子命令: skill/);
      assert.equal(payload.details.topic, 'skill');
      assert.ok(payload.details.subcommands.some((s) => s.command === 'dsh-git skill install'));
      return true;
    }
  );
});

test('缺必填参数：错误点名缺什么，并补打单条 help 的参数/选项表', async () => {
  await assert.rejects(
    () => run('greet'),
    (err) => {
      assert.equal(err.code, 1);
      assert.match(err.stderr, /缺少必填参数: <name>/);
      assert.match(err.stderr, /参数:/);
      assert.match(err.stderr, /<name>\s+必填/);
      return true;
    }
  );
  await assert.rejects(
    () => run('greet --json'),
    (err) => {
      const payload = JSON.parse(err.stdout);
      assert.equal(payload.code, 'INVALID_INPUT');
      assert.deepEqual(payload.details.missing, ['<name>']);
      return true;
    }
  );
});

test('skill list：含主 skill 与默认 group', async () => {
  const r = JSON.parse((await run('skill list --json')).stdout);
  assert.ok(r.skills.includes('dsh-git'), '缺主 skill');
  assert.equal(r.defaultGroup, 'dsh-git');
});

test('skill install：项目根安装注入路径，非项目目录拒绝', async () => {
  const to = mkdtempSync(join(tmpdir(), 'dsh-git-skill-'));
  const ok = JSON.parse(
    (await run(`skill install dsh-git --to ${to} --json`, ROOT)).stdout
  );
  assert.equal(ok.status, 'ok');

  const skill = readFileSync(join(to, 'dsh-git', 'SKILL.md'), 'utf8');
  assert.ok(skill.includes(ROOT.replace(/\\/g, '/')), '应注入项目根路径');
  assert.ok(!skill.includes('{{PROJECT_ROOT}}'), '不应残留安装期占位');
  assert.ok(!existsSync(join(to, 'dsh-git', 'hooks.json')), 'hooks.json 不复制');
  assert.ok(!existsSync(join(to, 'dsh-git', 'install')), 'install/ 不复制');

  const wrong = mkdtempSync(join(tmpdir(), 'dsh-git-wrong-'));
  await assert.rejects(
    () => run(`skill install dsh-git --to ${wrong} --json`, wrong),
    (err) => {
      // --json 模式下错误信封走 stdout（人读模式才走 stderr）
      const payload = JSON.parse(err.stdout);
      assert.match(payload.error, /项目根目录内安装/);
      return true;
    }
  );
});

test('skill install --all：一次装全部 skill；与 name/--group 互斥', async () => {
  const to = mkdtempSync(join(tmpdir(), 'dsh-git-all-'));
  const r = JSON.parse(
    (await run(`skill install --all --to ${to} --json`, ROOT)).stdout
  );
  assert.equal(r.status, 'ok');
  assert.equal(r.group, '*');
  assert.ok(r.skills.length >= 1);
  assert.ok(r.skills.some((x) => x.name === 'dsh-git'));
  assert.ok(existsSync(join(to, 'dsh-git', 'SKILL.md')));

  // 再跑一次：全部 skipped（幂等）
  const again = JSON.parse(
    (await run(`skill install --all --to ${to} --json`, ROOT)).stdout
  );
  assert.ok(again.skills.every((x) => x.status === 'skipped'));

  // 互斥校验
  await assert.rejects(
    () => run(`skill install dsh-git --all --to ${to} --json`, ROOT),
    (err) => {
      assert.match(JSON.parse(err.stdout).error, /--all/);
      return true;
    }
  );
});

test('setting：导航摆法经 CLI 往返（同一个 store），后端不校验页面是否存在', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-git-nav-'));
  const env = { ...process.env, DSH_GIT_STORE: join(dir, 'store.json') };
  const cli = (args) => exec(process.execPath, [BIN, ...args], { cwd: tmpdir(), env });

  const get0 = JSON.parse((await cli(['setting', 'get', '--json'])).stdout);
  assert.deepEqual(
    get0.settings.navGroups,
    [{ title: '工作台', views: ['home'] }],
    '默认带一个「工作台」分组（侧栏开箱有组）'
  );
  assert.equal(get0.views, undefined, '后端不再返回页面清单——页面由前端路由树决定');

  await cli(['setting', 'set', '--set', 'navGroups=[{"title":"求职","views":["home"]}]', '--json']);
  await cli(['setting', 'set', '--set', 'navOrder=["home"]', '--json']);
  const get1 = JSON.parse((await cli(['setting', 'get', '--json'])).stdout);
  assert.deepEqual(get1.settings.navGroups, [{ title: '求职', views: ['home'] }], '分组原样保存');
  assert.deepEqual(get1.settings.navOrder, ['home']);

  await cli(['setting', 'set', '--set', 'navGroups=[]', '--set', 'navHidden=home', '--json']);
  const get2 = JSON.parse((await cli(['setting', 'get', '--json'])).stdout);
  assert.deepEqual(get2.settings.navHidden, ['home']);

  // 后端只存「摆法」：它不知道有哪些页面，所以任意 id 都接受。
  // 前端渲染时对不存在的页面直接忽略——删掉一个页面不会让整份导航配置失效。
  await cli(['setting', 'set', '--set', 'navHidden=no_such_page', '--json']);
  const get3 = JSON.parse((await cli(['setting', 'get', '--json'])).stdout);
  assert.ok(get3.settings.navHidden.includes('no_such_page'), '未知页面 id 应原样保存（前端负责忽略）');
});
