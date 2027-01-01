// version 模块的验收：分支即版本、依赖树、逐跳切换、done 流转、tree/show 的 git 摘要。
//
// 每个用例自己建一个临时目录当仓库（os.tmpdir 下，不会嵌到别的 git 仓库里），
// 并把 DSH_GIT_HOME 指向用例自己的快照目录——不碰用户真实的 ~/.dsh-git。
// git 身份显式用 -c 提供（CI / 新机器可能没配 user.name，模块自己会兜底，但这里不依赖它）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DSH_GIT_HOME = mkdtempSync(join(tmpdir(), 'dsh-git-home-'));

const service = await import('../../src/modules/version/service.ts');
const ops = await import('../../src/modules/version/ops.ts');
const inspect = await import('../../src/modules/version/inspect.ts');
const treeLib = await import('../../src/modules/version/tree.ts');
const doctor = await import('../../src/modules/version/doctor.ts');

/** 新建一个干净目录（不嵌在任何 git 仓库里）。 */
function freshRepo() {
  return mkdtempSync(join(tmpdir(), 'dsh-git-repo-'));
}

/** 提交一个文件到当前分支（测试里的“做事”）。 */
const { execFileSync } = await import('node:child_process');
function commitFile(cwd, name, content, message) {
  writeFileSync(join(cwd, name), content, 'utf8');
  execFileSync('git', ['add', '-A'], { cwd, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@local', 'commit', '-m', message], {
    cwd,
    stdio: 'ignore',
  });
}

test('init：建根版本 v0（仅 .gitignore）+ tree.json + guide.txt + 忽略项', async () => {
  const cwd = freshRepo();
  const r = await service.init({}, cwd);
  assert.equal(r.root, 'v0');
  assert.equal(r.branch, 'v0');
  assert.equal(r.createdBranch, true);
  assert.equal(r.gitignoreUpdated, true);
  const tree = treeLib.loadTree(cwd).tree;
  assert.equal(tree.root, 'v0');
  assert.equal(tree.nodes.v0.status, 'done');
  assert.deepEqual(tree.nodes.v0.children, []);
});

test('init：幂等（重跑不重建分支、不报错）', async () => {
  const cwd = freshRepo();
  await service.init({}, cwd);
  const again = await service.init({}, cwd);
  assert.equal(again.already, true);
  assert.equal(again.createdBranch, false);
});

test('init：目标目录嵌在别的仓库里 → 拒绝（不静默操作外层仓库）', async () => {
  const outer = freshRepo();
  execFileSync('git', ['init'], { cwd: outer, stdio: 'ignore' });
  const inner = join(outer, 'sub');
  mkdirSync(inner, { recursive: true });
  await assert.rejects(() => service.init({}, inner), (err) => {
    assert.match(err.message, /不是仓库根/);
    assert.equal(err.code, 'INVALID_INPUT');
    return true;
  });
});

test('new：只给场景名 → 自动 v1，父=当前版本；逐跳切过去并登记进树', async () => {
  const cwd = freshRepo();
  await service.init({}, cwd);
  const r = await service.newVersion({ version: 'alpha', title: '基础框架' }, cwd);
  assert.equal(r.version, 'alpha/v1');
  assert.equal(r.branch, 'alpha/v1');
  assert.equal(r.parent, 'v0');
  assert.equal(r.status, 'active');
  assert.equal(r.checkedOut, true);
  assert.deepEqual(r.path, ['v0', 'alpha/v1']);
  assert.deepEqual(r.hops.map((h) => h.branch), ['alpha/v1']);
  const tree = treeLib.loadTree(cwd).tree;
  assert.deepEqual(tree.nodes.v0.children, ['alpha/v1']);
});

test('switch：兄弟之间必经父节点中转（逐跳铁律）', async () => {
  const cwd = freshRepo();
  await service.init({}, cwd);
  await service.newVersion({ version: 'alpha' }, cwd);
  await service.newVersion({ version: 'beta', parent: 'v0' }, cwd);
  assert.equal(treeLib.loadTree(cwd).tree.nodes.beta, undefined, 'beta 不应存在');
  assert.equal(treeLib.loadTree(cwd).tree.nodes['beta/v1'].parent, 'v0');
  const r = await service.switchVersion({ version: 'alpha/v1' }, cwd);
  assert.deepEqual(r.path, ['beta/v1', 'v0', 'alpha/v1']);
  assert.deepEqual(r.hops.map((h) => h.branch), ['v0', 'alpha/v1']);
});

test('done：完成当前版本 → 自动流转到下一站（子版本优先，否则回根）', async () => {
  const cwd = freshRepo();
  await service.init({}, cwd);
  await service.newVersion({ version: 'alpha' }, cwd);
  await service.newVersion({ version: 'beta' }, cwd); // beta/v1 的父是 alpha/v1
  const r = await service.done({}, cwd);
  assert.equal(r.completed, 'beta/v1');
  assert.equal(r.next.kind, 'complete');
  assert.equal(r.finalVersion, 'v0');
  const tree = treeLib.loadTree(cwd).tree;
  assert.equal(tree.nodes['beta/v1'].status, 'done');
});

test('done：脏工作区拒绝；--commit 自动提交', async () => {
  const cwd = freshRepo();
  await service.init({}, cwd);
  await service.newVersion({ version: 'alpha' }, cwd);
  writeFileSync(join(cwd, 'a.txt'), 'x', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd, stdio: 'ignore' });
  await assert.rejects(() => service.done({}, cwd), (err) => {
    assert.match(err.message, /未提交/);
    return true;
  });
  const ok = await service.done({ commit: true, message: 'feat(alpha/v1): a.txt' }, cwd);
  assert.equal(ok.committed.committed, true);
  assert.equal(ok.completed, 'alpha/v1');
});

test('tree（inspect.treeBrief）：每个版本带分支事实、当前标记、多出的提交数', async () => {
  const cwd = freshRepo();
  await service.init({}, cwd);
  await service.newVersion({ version: 'alpha', title: '基础框架' }, cwd);
  commitFile(cwd, 'a.txt', '1', 'feat(alpha/v1): a.txt');
  commitFile(cwd, 'b.txt', '2', 'feat(alpha/v1): b.txt');
  const brief = await inspect.treeBrief(cwd);
  assert.equal(brief.ok, true);
  assert.equal(brief.current, 'alpha/v1');
  const alpha = brief.nodes.find((n) => n.version === 'alpha/v1');
  assert.equal(alpha.status, 'active');
  assert.equal(alpha.branchExists, true);
  assert.equal(alpha.current, true);
  assert.equal(alpha.title, '基础框架');
  assert.equal(alpha.scenario, 'alpha');
  assert.deepEqual(alpha.children, []);
  assert.equal(alpha.aheadOfBase, 2, '相对起点应有 2 个提交');
  assert.equal(alpha.dirty, false);
  assert.equal(alpha.subject, 'feat(alpha/v1): b.txt');
  assert.equal(alpha.head.length, 7);
  // 根版本也要在（面板的树从它开始渲染）
  const root = brief.nodes.find((n) => n.version === 'v0');
  assert.equal(root.parent, null);
  assert.deepEqual(root.children, ['alpha/v1']);
});

test('show（inspect.versionShow）：加载单个版本——提交、改动文件、树上位置，且不切工作区', async () => {
  const cwd = freshRepo();
  await service.init({}, cwd);
  await service.newVersion({ version: 'alpha', title: '基础框架' }, cwd);
  commitFile(cwd, 'a.txt', '1\n2\n', 'feat(alpha/v1): a.txt');
  const headBefore = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  const show = await inspect.versionShow('alpha/v1', { commits: 5 }, cwd);
  assert.equal(show.version, 'alpha/v1');
  assert.equal(show.current, true);
  assert.equal(show.parent, 'v0');
  assert.equal(show.totalCommits, 1);
  assert.equal(show.commits.length, 1);
  assert.equal(show.commits[0].subject, 'feat(alpha/v1): a.txt');
  assert.deepEqual(show.files.map((f) => f.path), ['a.txt']);
  assert.equal(show.diffStat.additions, 2);
  assert.equal(show.facts.length > 0, true);
  const headAfter = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  assert.equal(headAfter, headBefore, 'show 是只读的，不得切工作区');
});

test('show：只写场景名取该场景最新版本', async () => {
  const cwd = freshRepo();
  await service.init({}, cwd);
  await service.newVersion({ version: 'alpha' }, cwd);
  await service.newVersion({ version: 'alpha' }, cwd); // alpha/v2，父 alpha/v1
  const show = await inspect.versionShow('alpha', {}, cwd);
  assert.equal(show.version, 'alpha/v2');
});

test('status（ops.statusInfo）：树上位置 / 脏净 / 建议命令', async () => {
  const cwd = freshRepo();
  await service.init({}, cwd);
  await service.newVersion({ version: 'alpha' }, cwd);
  const s = await ops.statusInfo(cwd);
  assert.equal(s.version, 'alpha/v1');
  assert.equal(s.inTree, true);
  assert.equal(s.status, 'active');
  assert.equal(s.worktree.clean, true);
  assert.ok(s.suggestions.some((x) => x.includes('done')));
});

test('doctor：健康仓库零错误（tree/分支/.gitignore/快照一致）', async () => {
  const cwd = freshRepo();
  await service.init({}, cwd);
  await service.newVersion({ version: 'alpha' }, cwd);
  const r = await doctor.doctor({}, cwd);
  assert.equal(r.errors, 0, JSON.stringify(r.issues));
  assert.equal(r.ok, true);
});

test('tree.json 不入库：init 后 git ls-files 里没有 tree.json', async () => {
  const cwd = freshRepo();
  await service.init({}, cwd);
  const tracked = execFileSync('git', ['ls-files'], { cwd, encoding: 'utf8' });
  assert.doesNotMatch(tracked, /tree\.json/);
  assert.match(tracked, /\.gitignore/);
});
