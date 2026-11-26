import assert from 'node:assert/strict';
import { access, readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sha256 } from '../../stage2/protocol.mjs';

const api = '/api/combolab';
const ui = { timeout: 10_000 };
const fingerprint = { stage: 'ui-checks', checkId: 'panel-receives-click',
  category: 'pointer-events-intercepted', blocker: 'fixture-theme-overlay' };
const expectedGroups = ['blank', 'blank', 'A', 'A', 'B', 'B', 'A+B', 'A+B'];

async function startInSettings(page, controls, origin, caseId) {
  await controls.getByLabel('测试用例', { exact: true }).selectOption(caseId, ui);
  const [accepted] = await Promise.all([
    page.waitForResponse((response) => response.url() === origin + api + '/run' && response.request().method() === 'POST', ui),
    controls.getByRole('button', { name: '启动用例', exact: true }).click(ui),
  ]);
  assert.equal(accepted.status(), 202);
  const ticket = await accepted.json();
  assert.equal(ticket.caseId, caseId);
  assert.equal(ticket.state, 'running');
  assert.match(ticket.id, /^run-[a-f0-9-]{36}$/);
  return ticket;
}

export async function verifyRuns({ page, dialog, context, origin, folder, root, images, checks, rejectStartup, signal }) {
  const controls = dialog.getByTestId('cl-controls');
  const start = controls.getByRole('button', { name: '启动用例', exact: true });
  const open = controls.getByRole('button', { name: '查看本次报告', exact: true });
  const state = controls.getByTestId('cl-run-state');
  const fact = (id) => dialog.getByTestId(id).locator('dd');
  const post = (data, extra = {}) => context.request.post(origin + api + '/run', {
    ...ui, maxRedirects: 0, data, headers: { Origin: origin }, ...extra,
  });
  async function probe(name, promise, status) {
    const response = await promise;
    checks.httpProbes[name] = response.status();
    assert.equal(response.status(), status, name);
    await response.dispose();
  }
  const status = await context.request.get(origin + api + '/runs', ui);
  assert.equal(status.status(), 200);
  const initial = await status.json();
  await status.dispose();
  assert.deepEqual(initial.cases.map(({ id }) => id), ['clear', 'blocked']);
  assert.deepEqual(initial.runs, []);
  assert.equal(initial.canStart, true);
  await probe('crossOriginStart', post({ caseId: 'clear' }, { headers: { Origin: 'https://unrelated.invalid' } }), 403);
  await probe('missingOriginStart', post({ caseId: 'clear' }, { headers: {} }), 403);
  await probe('unknownCase', post({ caseId: '../clear' }), 404);
  await probe('extraStartFields', post({ caseId: 'clear', mode: 'verify-invalid-port' }), 400);
  await probe('wrongStartMethod', context.request.get(origin + api + '/run', ui), 404);

  const options = rejectStartup ? [{ id: 'clear', verdict: 'infrastructure-error', exit: 2, display: '运行设施错误', rounds: 1 }]
    : [{ id: 'clear', verdict: 'pass', exit: 0, display: '通过', rounds: 8 },
      { id: 'blocked', verdict: 'combination-failure', exit: 1, display: '组合失败已复现', rounds: 8 }];
  const trialRoots = new Set();
  for (const item of options) {
    signal.throwIfAborted();
    const ticket = await startInSettings(page, controls, origin, item.id);
    checks.httpProbes.startAccepted = 202;
    if (!rejectStartup) {
      await state.getByText('运行中…', { exact: true }).waitFor(ui);
      assert.equal(await start.isDisabled(), true);
      if (item.id === 'clear') {
        await probe('concurrentStart', post({ caseId: 'blocked' }), 409);
        await dialog.screenshot({ path: join(folder, 'case-running.png'), animations: 'disabled', ...ui });
        const old = dialog.getByLabel('报告', { exact: true });
        await old.selectOption('replay', ui);
        await fact('cl-verdict').getByText('遮挡已复现 · reproduced', { exact: true }).waitFor(ui);
      }
    }
    const expectedState = `${item.display} · ${item.verdict} · CLI 退出 ${item.exit}`;
    await state.getByText(/CLI 退出/).waitFor({ timeout: rejectStartup ? 60_000 : 450_000 });
    assert.equal((await state.textContent(ui)).trim(), expectedState);
    await open.click(ui);
    await fact('cl-verdict').getByText(`${item.display} · ${item.verdict}`, { exact: true }).waitFor(ui);
    assert.equal((await fact('cl-exit').textContent(ui)).trim(), String(item.exit));
    assert.equal(await dialog.getByLabel('报告', { exact: true }).inputValue(ui), ticket.id);
    await dialog.getByRole('heading', { name: `逐轮证据 · ${item.rounds} 轮`, exact: true }).waitFor(ui);

    const local = join(folder, 'runs', ticket.id);
    const source = await readFile(join(local, 'result.json'));
    const report = JSON.parse(source);
    assert.equal(report.schema, 'dsh-combo-result/v1');
    assert.equal(report.spec.id, item.id);
    assert.equal(report.exitCode, item.exit);
    assert.equal(report.verdict, item.verdict);
    assert.deepEqual(report.runs.map(({ group }) => group), expectedGroups.slice(0, item.rounds));
    const receipt = { id: ticket.id, caseId: item.id, exitCode: item.exit, verdict: item.verdict,
      schema: report.schema, sha256: sha256(source), rounds: [], screenshots: [] };
    checks.matrixRuns.push(receipt);
    for (const [i, trial] of report.runs.entries()) {
      assert.equal(trial.repeat, i % 2 + 1);
      assert.equal(dirname(trial.root), join(root, 'trials'));
      assert(!trialRoots.has(trial.root), 'test roots must not be reused');
      trialRoots.add(trial.root);
      await assert.rejects(access(trial.root), { code: 'ENOENT' });
      const { cleanup } = trial;
      assert.deepEqual([cleanup.status, cleanup.tempRemoved, cleanup.forced, cleanup.errors, cleanup.remainingOwnedPids],
        ['passed', true, false, [], []]);
      assert(cleanup.pids.length > 0 && cleanup.pids.every(({ gone }) => gone === true));
      assert.deepEqual(cleanup.ports.map(({ kind }) => kind), ['dsh-http', 'playwright-control-ws']);
      const portResult = rejectStartup ? 'not-started' : 'ECONNREFUSED';
      assert(cleanup.ports.every(({ port, result }) => result === portResult &&
        (rejectStartup ? port === null : Number.isInteger(port) && port > 0 && port !== 3080)));
      const plannedOrder = trial.group === 'blank' ? [] : trial.group.split('+');
      assert.deepEqual(trial.enabled, plannedOrder);
      assert.deepEqual(trial.install.actualOrder, plannedOrder);
      if (!rejectStartup) {
        assert.deepEqual(trial.activation.verified, trial.enabled);
        const desired = item.id === 'blocked' && trial.group === 'A+B' ? 'failed' : 'pass';
        assert.equal(trial.status, desired);
        assert.deepEqual(trial.fingerprint, desired === 'failed' ? fingerprint : null);
      }
      receipt.rounds.push({ group: trial.group, repeat: trial.repeat, order: trial.install.actualOrder,
        status: trial.status, fingerprint: trial.fingerprint, startupRejection: trial.startupRejection,
        failurePhase: trial.error?.phase, cleanup });
    }
    if (rejectStartup) {
      const [trial] = report.runs;
      assert.equal(trial.status, 'infrastructure-error');
      assert.equal(trial.error.phase, 'startup');
      assert.deepEqual(trial.startupRejection, { code: 1, reason: 'invalid-port' });
      const hostCommand = trial.stages.find((entry) => entry.stage === 'command' && entry.args?.at(-1) === 'invalid');
      assert(hostCommand?.pid);
      const hostExit = trial.cleanup.pids.find(({ pid }) => pid === hostCommand.pid);
      assert.deepEqual(hostExit?.exit, { code: 1, signal: null });
      assert(trial.stages.every(({ stage }) => !['startup', 'chromium', 'http'].includes(stage)));
      assert.equal((await fact('cl-failure-phase').textContent(ui)).trim(), '被测宿主启动 · startup');
      assert.equal((await fact('cl-startup-rejection').textContent(ui)).trim(), '无效端口参数 · invalid-port');
      assert.equal((await fact('cl-cleanup').textContent(ui)).trim(), '清理已核验 · passed');
    }
    await fact('cl-verdict').scrollIntoViewIfNeeded(ui);
    const summary = rejectStartup ? 'startup-rejected.png' : `${item.id}-result.png`;
    await dialog.screenshot({ path: join(folder, summary), animations: 'disabled', ...ui });
    receipt.screenshots.push(summary);
    if (!rejectStartup) {
      const image = dialog.getByRole('img', { name: '本轮界面截图', exact: true });
      await page.waitForFunction(() => {
        const element = document.querySelector('[data-testid="cl-screenshot"] img[alt="本轮界面截图"]');
        return element?.complete && element.naturalWidth === 1280 && element.naturalHeight === 800;
      }, undefined, ui);
      const src = new URL(await image.getAttribute('src', ui), origin);
      assert.equal(src.origin, origin);
      assert.equal(src.pathname, `${api}/screenshot`);
      assert.equal(src.searchParams.get('report'), ticket.id);
      const shot = src.searchParams.get('shot');
      const response = images.get(`${ticket.id}:${shot}`);
      assert.equal(response?.status(), 200);
      assert.equal(response.headers()['content-type'], 'image/png');
      const trialIndex = Number(shot.slice(5)) - 1;
      const trial = report.runs[trialIndex];
      const file = trial.checks.find(({ id }) => id === 'final-view').path;
      const hash = sha256(await response.body());
      assert.equal(hash, sha256(await readFile(join(local, file))));
      receipt.verifiedImage = { shot, sha256: hash };
      await image.scrollIntoViewIfNeeded(ui);
      const screenshot = `${item.id}-evidence.png`;
      await dialog.screenshot({ path: join(folder, screenshot), animations: 'disabled', ...ui });
      receipt.screenshots.push(screenshot);
      if (item.id === 'blocked') {
        assert.deepEqual(JSON.parse(await fact('cl-actual').textContent(ui)), fingerprint);
        assert.equal((await fact('cl-order').textContent(ui)).trim(), 'A → B');
      }
    }
    console.log(`Verified panel case ${item.id}: ${report.verdict} (CLI exit ${report.exitCode}, ${item.rounds} rounds).`);
  }
}

export async function closeDuringRun({ page, dialog, origin, root, signal }) {
  const controls = dialog.getByTestId('cl-controls');
  const ticket = await startInSettings(page, controls, origin, 'clear');
  await controls.getByTestId('cl-run-state').getByText('运行中…', { exact: true }).waitFor(ui);
  const trials = join(root, 'trials');
  const deadline = performance.now() + 55_000;
  while (performance.now() < deadline) {
    signal.throwIfAborted();
    for (const name of await readdir(trials)) {
      if (!/^run-[A-Za-z0-9]{6}$/.test(name)) continue;
      const trial = join(trials, name);
      try {
        const host = await readFile(join(trial, 'host.log'), 'utf8');
        if (!/^dsh web: http:\/\/127\.0\.0\.1:\d+\//m.test(host)) continue;
        await access(join(trial, 'browser.log'));
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'EBUSY') continue;
        throw error;
      }
      await page.close();
      return { ticket, trial };
    }
    await delay(50, undefined, { signal });
  }
  throw new Error('did not observe a running test host and browser launch');
}

export async function verifyClosedRun(folder, { ticket, trial }) {
  const file = join(folder, 'runs', ticket.id, 'result.json');
  const raw = await readFile(file);
  const result = JSON.parse(raw);
  assert.equal(result.schema, 'dsh-combo-result/v1');
  assert.equal(result.spec.id, ticket.caseId);
  assert.deepEqual([result.verdict, result.exitCode], ['cancelled', 130]);
  assert(result.runs.length > 0 && result.runs.length < 8, 'the matrix was not interrupted');
  assert(result.runs.some((item) => item.root === trial), 'the observed test root was not recorded');
  const rounds = [];
  for (const { root, group, repeat, status, cleanup } of result.runs) {
    assert.deepEqual([cleanup.status, cleanup.tempRemoved, cleanup.forced, cleanup.errors, cleanup.remainingOwnedPids],
      ['passed', true, false, [], []]);
    assert(cleanup.pids.length > 0 && cleanup.pids.every(({ gone }) => gone === true));
    assert.equal(cleanup.ports.length, 2);
    assert(cleanup.ports.every(({ result, port }) => (result === 'ECONNREFUSED' && port > 0 && port !== 3080) ||
      (result === 'not-started' && port === null)));
    await assert.rejects(access(root), { code: 'ENOENT' });
    rounds.push({ group, repeat, status, cleanup });
  }
  return { id: ticket.id, caseId: ticket.caseId, verdict: result.verdict, exitCode: result.exitCode, sha256: sha256(raw), rounds };
}
