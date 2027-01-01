#!/usr/bin/env node
// dsh-git · 端到端自动化（场景本体；端口 / Chrome / dsh 进程 / 临时仓库 / 假模型在 e2e-support.mjs）
//
// 真实 dsh 0.4 Web + 真实 dsh-git 后端 + 本地假模型 + 无头 Chrome。
// 全程隔离：临时 DSH_HOME / DSH_GIT_HOME / 临时 git 仓库 / 随机端口，不碰 ~/.dsh 与 ~/.dsh-git。
//
// 流程：
//   1. 临时 git 仓库：`dsh-git init` → new alpha（2 个提交）→ new beta（子，1 个提交）
//      → switch v0 → new gamma（与 alpha 并列的兄弟，1 个提交）；当前在 gamma/v1；
//   2. 本地 OpenAI 兼容假模型（文本回 MOCK_OK，记录请求）；
//   3. 临时 DSH_HOME 建 web profile → `dsh plugin add` 本仓库 plugin/ → 写 profile patch
//      （repo 指向临时仓库、dshGitUrl 指向随机端口、dshGitBin 指向 bin/git.mjs、模型指向假模型）；
//   4. 起 dsh Web → 无头 Chrome 打开 → 关引导弹窗 → 点侧栏 dsh-git 入口；
//   5. 断言真实面板：
//      · 版本树渲染出 v0 / alpha/v1 / beta/v1 / gamma/v1，后端经插件自动拉起并显示「后端已连接」；
//      · 点树行只读加载分支现场（不切分支）；@ 候选与树行 @ 按钮都能把分支引用进提问框；
//      · 发送 → 假模型收到含整棵树、两个分支现场、用户问题的提示词；第二轮复用同一会话；
//      · 面板上「切到这个版本」「完成此版本」真正改到后端（status / tree 跟着变）；
//      · 全程无未捕获页面异常。
//
// 运行：pnpm run test:e2e（会先 build）
// 环境变量：DSH_GIT_E2E_SHOT=<png 路径> 截图；DSH_BIN_JS / DSH_GIT_CHROME 指定 dsh / Chrome。
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLI_BIN,
  PLUGIN_DIR,
  REPO_ROOT,
  chromePath,
  cli,
  dismissDialogs,
  freePort,
  killPort,
  killTree,
  norm,
  panelRequests,
  requestText,
  runDshSync,
  seedRepo,
  sleep,
  startDsh,
  startMockLlm,
  waitFor,
} from './e2e-support.mjs';

async function main() {
  assert.ok(existsSync(join(REPO_ROOT, 'dist', 'index.js')), '缺少 dist：先 pnpm build');
  const chrome = chromePath();
  assert.ok(chrome, '找不到 Chrome（可用 DSH_GIT_CHROME 指定）');
  const { chromium } = await import('playwright-core');

  const dshPort = await freePort();
  const gitPort = await freePort();
  const mockPort = await freePort();
  const base = await mkdtemp(join(tmpdir(), 'dsh-git-e2e-'));
  const dshHome = join(base, 'dsh-home');
  const gitHome = join(base, 'git-home');
  const repo = join(base, 'repo');
  await mkdir(dshHome, { recursive: true });
  await mkdir(gitHome, { recursive: true });
  await mkdir(repo, { recursive: true });
  const gitEnv = { DSH_GIT_HOME: gitHome };
  const dshEnv = { DSH_HOME: dshHome, DSH_GIT_HOME: gitHome, DSH_PERMISSION_MODE: 'danger-full-access' };
  const logs = { dsh: [] };
  const mockState = { requests: [] };
  let dshProc = null;
  let mock = null;
  let browser = null;
  let page = null;
  try {
    // ── 1. 种子仓库 ────────────────────────────────────────────────────────────
    seedRepo(repo, gitEnv);
    const seeded = cli(repo, gitEnv, ['tree']);
    assert.deepEqual(seeded.nodes.map((n) => n.version), ['v0', 'alpha/v1', 'beta/v1', 'gamma/v1']);
    assert.equal(seeded.current, 'gamma/v1');
    console.log(`[e2e] 种子仓库就绪：${repo}`);

    // ── 2. 假模型 ──────────────────────────────────────────────────────────────
    mock = await startMockLlm(mockPort, mockState);
    console.log(`[e2e] 假模型 port=${mockPort}`);

    // ── 3. 临时 DSH profile：web 模板 + 本插件 + 测试 patch ─────────────────────
    runDshSync(['--profile', 'e2e', '--from-default-profile', 'web', '--help'], dshEnv);
    runDshSync(['plugin', '--profile', 'e2e', 'add', '-w', PLUGIN_DIR], dshEnv);
    const profileDir = join(dshHome, 'profiles', 'e2e');
    const patch = [
      '# e2e：插件指向隔离的临时仓库与随机端口后端；默认模型指向本地假模型',
      '- id: dsh-git',
      '  config:',
      `    repo: ${JSON.stringify(repo)}`,
      `    dshGitUrl: http://127.0.0.1:${gitPort}`,
      '    autoStart: true',
      `    dshGitBin: ${JSON.stringify(CLI_BIN)}`,
      '# 标记「预览版说明」已读，避免欢迎弹窗盖住面板',
      '- id: ui-settings-general',
      '  config:',
      '    welcomeNoticeVersion: 2026-09-28.1',
      '- insert:',
      '    - id: llm-pi-ai-mock',
      "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
      '      config:',
      '        provider: mock',
      '        displayName: Mock',
      '        api: openai-completions',
      `        baseURL: http://127.0.0.1:${mockPort}/v1`,
      '        headers:',
      '          Authorization: Bearer mock',
      '        models:',
      '          - id: mock-model',
      '- id: agent-default-model',
      '  config:',
      '    provider: mock',
      '    model: mock-model',
      '',
    ].join('\n');
    await writeFile(join(profileDir, 'cordis.patch.yml'), patch, 'utf8');

    // ── 4. 起 dsh Web ──────────────────────────────────────────────────────────
    dshProc = startDsh(['--profile', 'e2e', '--no-open', '--port', String(dshPort)], dshEnv, logs.dsh);
    const webUrl = await waitFor(() => {
      const text = logs.dsh.join('');
      const m = text.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/);
      return m ? m[1] : null;
    }, { timeout: 60_000, label: `dsh web 打印地址（日志：${logs.dsh.join('').slice(-500)}）` });
    await waitFor(async () => (await fetch(`http://127.0.0.1:${dshPort}/`)).status > 0, { label: 'dsh web 监听' });
    console.log(`[e2e] dsh web: ${webUrl.replace(/token=.*/, 'token=<redacted>')}`);

    // ── 5. 无头浏览器打开 → 点侧栏 dsh-git → 面板 ───────────────────────────────
    browser = await chromium.launch({ executablePath: chrome, headless: true });
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors = [];
    const consoleMessages = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('console', (m) => consoleMessages.push(`${m.type()}: ${m.text()}`));
    await page.goto(webUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(5000);
    await dismissDialogs(page);

    const entry = page.locator('button[aria-label="dsh-git"]');
    await entry.waitFor({ timeout: 25_000 });
    await entry.click();

    const shell = page.locator('[data-dsh-git-shell]');
    await shell.waitFor({ timeout: 20_000 });
    await waitFor(async () => (await shell.innerText().catch(() => '')).includes('后端已连接'), { label: '面板显示后端已连接（插件自动拉起 serve）', timeout: 30_000 });
    const treeBox = page.locator('[data-dsh-git-tree]');
    await waitFor(async () => {
      const t = await treeBox.innerText().catch(() => '');
      return ['v0', 'alpha/v1', 'beta/v1', 'gamma/v1'].every((v) => t.includes(v));
    }, { label: '版本树渲染出四个版本', timeout: 20_000 });
    assert.match(await shell.innerText(), new RegExp(norm(repo).split('/').pop(), 'i'), '顶栏应显示目标仓库');

    // 初始选中 = 当前分支 gamma/v1：右栏加载它的现场
    await waitFor(async () => (await shell.innerText()).includes('已在当前分支'), { label: '右栏加载当前版本 gamma/v1' });
    assert.match(await shell.innerText(), /当前分支/);

    // 点树行 alpha/v1：只读加载现场（不切分支：按钮仍是「切到这个版本」，提交列表出现它的两次改动）
    await treeBox.getByText('alpha/v1', { exact: true }).click();
    await waitFor(async () => {
      const t = await shell.innerText();
      return t.includes('切到这个版本') && t.includes('第二次改动') && t.includes('相对起点');
    }, { label: '点树行加载 alpha/v1 现场（只读，不切分支）' });
    const statusAfterView = await page.evaluate(() => fetch('/dsh-git/api/version/status').then((r) => r.json()));
    assert.equal(statusAfterView.data.version, 'gamma/v1', '点树行只是 show，不应切分支');

    // ── 6. 提问框：@ 候选 + 树行 @ 按钮 → 两个分支进提示词 ──────────────────────
    const textarea = shell.locator('textarea');
    await textarea.click();
    await textarea.pressSequentially('比较一下这两个分支：@', { delay: 15 });
    const pickerItem = shell.locator('[style*="z-index: 20"]').getByText('beta/v1', { exact: true });
    await pickerItem.waitFor({ timeout: 5_000 });
    await pickerItem.click();
    await waitFor(async () => (await textarea.inputValue()).endsWith('@beta/v1 '), { label: '@ 候选把 beta/v1 插进提问框' });
    // 悬停 alpha/v1 树行 → 出现 @ 微按钮 → 点它追加入提问框
    const alphaRow = treeBox.locator('div', { hasText: 'alpha/v1' }).filter({ hasText: '基础框架' }).last();
    await alphaRow.hover();
    await alphaRow.locator('[title="把这个分支 @ 到提问框"]').click();
    await waitFor(async () => (await textarea.inputValue()).includes('@alpha/v1'), { label: '树行 @ 按钮把 alpha/v1 插进提问框' });
    const question = await textarea.inputValue();
    assert.ok(question.startsWith('比较一下这两个分支：@beta/v1 @alpha/v1'), `提问框内容异常：${question}`);

    // 发送给 DSH（假模型）
    await shell.getByRole('button', { name: '发送给 DSH' }).click();
    await waitFor(async () => (await shell.innerText()).includes('已交给 DSH'), { label: '面板提示已交给 DSH', timeout: 30_000 });
    await waitFor(() => panelRequests(mockState.requests).length >= 1, { label: '假模型收到第一轮提示词', timeout: 30_000 });
    const firstReq = panelRequests(mockState.requests)[0];
    const firstText = requestText(firstReq);
    assert.equal(firstReq.model, 'mock-model');
    assert.match(firstText, /dsh-git 面板里/, '提示词应声明来自 dsh-git 面板');
    // 消息体可能是纯文本，也可能是 JSON 序列化后的 parts（反斜杠成了 \\）：两种都归一。
    const firstHay = firstText.replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase();
    assert.ok(firstHay.includes(norm(repo)), `提示词应带目标仓库：${firstText.slice(0, 400)}`);
    assert.match(firstText, /- v0 \[done\]/, '提示词应含整棵树（v0）');
    assert.match(firstText, /- alpha\/v1 \[active\] 《基础框架》.*比起点多 2 个提交/, '提示词应含 alpha/v1 的 git 摘要');
    assert.match(firstText, /- gamma\/v1 \[active\].*← 当前/, '提示词应标出当前版本');
    assert.match(firstText, /已加载的分支现场：/);
    assert.match(firstText, /### beta\/v1（active）《第二条线》/);
    assert.match(firstText, /### alpha\/v1（active）《基础框架》/);
    assert.match(firstText, /本次问题关联的分支：alpha\/v1、beta\/v1/);
    assert.match(firstText, /用户问题：比较一下这两个分支：@beta\/v1 @alpha\/v1/);
    assert.equal(await textarea.inputValue(), '', '发送后提问框清空');
    const sessions1 = JSON.parse((await page.evaluate(() => localStorage.getItem('dsh-git-plugin:sessions'))) || '{}');
    const sessionKeys1 = Object.keys(sessions1);
    assert.equal(sessionKeys1.length, 1, '应只建了一个 DSH 会话映射');
    assert.equal(norm(sessionKeys1[0]), norm(repo), '会话映射以目标仓库为键');
    const firstSessionId = sessions1[sessionKeys1[0]];
    assert.match(await shell.innerText(), new RegExp(firstSessionId.slice(0, 8)), '面板提示里带会话 id 前缀');

    // ── 7. 第二轮：同一仓库复用同一会话（不新建），@gamma/v1 的现场跟着进提示词 ──
    await textarea.click();
    await textarea.pressSequentially('再看 gamma/v1：@gamma/v1 讲讲它改了什么', { delay: 10 });
    await page.keyboard.press('Escape'); // 关掉 @ 候选，避免挡住按钮
    await textarea.press('Control+Enter');
    await waitFor(() => panelRequests(mockState.requests).length >= 2, { label: '假模型收到第二轮提示词', timeout: 30_000 });
    const secondText = requestText(panelRequests(mockState.requests)[1]);
    assert.match(secondText, /### gamma\/v1（active）《并行线》/, '第二轮应带 gamma/v1 的现场');
    assert.match(secondText, /本次问题关联的分支：gamma\/v1/);
    assert.match(secondText, /用户问题：再看 gamma\/v1：@gamma\/v1 讲讲它改了什么/);
    const sessions2 = JSON.parse((await page.evaluate(() => localStorage.getItem('dsh-git-plugin:sessions'))) || '{}');
    assert.deepEqual(Object.keys(sessions2), sessionKeys1, '仍只有同一个仓库的映射');
    assert.equal(sessions2[sessionKeys1[0]], firstSessionId, '第二轮复用同一 DSH 会话');
    assert.deepEqual(
      consoleMessages.filter((m) => /复用会话|切到完全权限|permissionPresets/.test(m)),
      [],
      '会话复用与完全权限切换不应告警',
    );

    // ── 8. 面板操作真正改后端：切版本 → 完成版本 ───────────────────────────────
    await treeBox.getByText('alpha/v1', { exact: true }).click();
    await shell.getByRole('button', { name: '切到这个版本' }).click();
    await waitFor(async () => (await shell.innerText()).includes('已切到 alpha/v1'), { label: '面板提示已切到 alpha/v1', timeout: 20_000 });
    const afterSwitch = await page.evaluate(() => fetch('/dsh-git/api/version/status').then((r) => r.json()));
    assert.equal(afterSwitch.data.version, 'alpha/v1', '切版本应改到后端');
    await waitFor(async () => (await shell.innerText()).includes('已在当前分支'), { label: '右栏刷新为当前分支' });

    await shell.getByRole('button', { name: '完成此版本' }).click();
    await waitFor(async () => (await shell.innerText()).includes('alpha/v1 已完成'), { label: '面板提示 alpha/v1 已完成', timeout: 20_000 });
    const afterDone = await page.evaluate(() => fetch('/dsh-git/api/version/tree').then((r) => r.json()));
    const alphaNode = afterDone.data.nodes.find((n) => n.version === 'alpha/v1');
    assert.equal(alphaNode.status, 'done', '完成版本应改到后端 tree');
    const treeText = await treeBox.innerText();
    assert.match(treeText, /alpha\/v1\s*已完成/, '左树应刷新出 alpha/v1 已完成');

    assert.equal(pageErrors.length, 0, `页面不应有未捕获异常：${pageErrors.join(' | ')}`);
    if (process.env.DSH_GIT_E2E_SHOT) await page.screenshot({ path: process.env.DSH_GIT_E2E_SHOT });
    console.log('[e2e] PASS：面板渲染版本树 → 只读加载分支 → @多分支提问（会话复用）→ 切/完成版本改到后端');
  } catch (error) {
    if (logs.dsh.length) console.error('[e2e] dsh log tail:\n' + logs.dsh.join('').slice(-3000));
    if (page) {
      const dom = await page.evaluate(() => ({
        text: document.body.innerText.slice(0, 1200),
        controls: [...document.querySelectorAll('button,a,[role=button]')]
          .map((b) => ({ aria: b.getAttribute('aria-label'), title: b.getAttribute('title'), text: (b.innerText || '').trim().slice(0, 30) }))
          .filter((x) => x.aria || x.text)
          .slice(0, 60),
        errors: [...document.querySelectorAll('[data-slot-error]')].map((e) => e.getAttribute('data-slot-error')),
      })).catch(() => null);
      console.error('[e2e] dom dump:', JSON.stringify(dom, null, 1));
      if (process.env.DSH_GIT_E2E_SHOT) await page.screenshot({ path: process.env.DSH_GIT_E2E_SHOT }).catch(() => {});
    }
    throw error;
  } finally {
    try { await browser?.close(); } catch { /* ignore */ }
    try { mock?.close(); } catch { /* ignore */ }
    killTree(dshProc);
    await sleep(800);
    killPort(gitPort);
    killPort(dshPort);
    await sleep(400);
    await rm(base, { recursive: true, force: true, maxRetries: 12, retryDelay: 300 }).catch(() => {});
  }
}

await main();
