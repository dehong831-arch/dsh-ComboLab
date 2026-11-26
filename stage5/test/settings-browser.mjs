import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from '../../stage2/protocol.mjs';

const wait = { timeout: 10_000 };
const api = '/api/combolab';
const expectedFingerprint = {
  stage: 'ui-checks', checkId: 'panel-receives-click', category: 'pointer-events-intercepted', blocker: 'fixture-theme-overlay',
};

export async function openSettings(page) {
  await page.getByText('New Session', { exact: true }).first().waitFor({ ...wait, state: 'visible' });
  const notice = page.getByRole('dialog', { name: 'Preview Notice', exact: true });
  const welcome = page.getByRole('dialog', { name: 'Get started', exact: true });
  const credential = page.getByRole('dialog', { name: 'Add an API key to get started', exact: true });
  await notice.or(welcome).or(credential).first().waitFor({ ...wait, state: 'visible' });
  if (await notice.isVisible()) {
    await notice.getByRole('button', { name: 'Continue', exact: true }).click(wait);
    await notice.waitFor({ ...wait, state: 'hidden' });
  }
  const dismiss = welcome.getByRole('button', { name: 'Close', exact: true })
    .or(credential.getByRole('button', { name: 'Configure later', exact: true }));
  await dismiss.click(wait);
  await welcome.or(credential).waitFor({ ...wait, state: 'hidden' });
  await page.keyboard.press('Control+Alt+Comma');
  const dialog = page.locator('[data-shortcut-modal="settings"][role="dialog"]');
  await dialog.getByRole('navigation').getByRole('button', { name: 'ComboLab', exact: true }).click(wait);
  await dialog.getByRole('heading', { name: 'ComboLab', exact: true }).waitFor({ ...wait, state: 'visible' });
  return dialog;
}

export async function checkAnonymous(context, origin) {
  const statuses = {};
  for (const [key, path] of Object.entries({ report: '/report?report=replay', screenshot: '/screenshot?report=replay&shot=shot-01' })) {
    const response = await context.request.get(origin + api + path, { ...wait, maxRedirects: 0 });
    statuses[key] = response.status();
    assert.equal(response.status(), 401);
    assert.equal(await response.text(), 'unauthorized');
    await response.dispose();
  }
  for (const [key, method, path] of [['runs', 'get', '/runs'], ['start', 'post', '/run']]) {
    const response = await context.request[method](origin + api + path, { ...wait, maxRedirects: 0,
      ...(method === 'post' && { data: { caseId: 'clear' }, headers: { Origin: origin } }) });
    statuses[key] = response.status();
    assert.equal(response.status(), 401);
    await response.dispose();
  }
  return statuses;
}

export function observeImages(page, origin) {
  const images = new Map();
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.origin !== origin || url.pathname !== `${api}/screenshot` || response.request().method() !== 'GET') return;
    images.set(`${url.searchParams.get('report')}:${url.searchParams.get('shot')}`, response);
  });
  return images;
}

export async function verifySettings({ page, dialog, images, context, origin, folder, workspace, checks }) {
  const reportSelect = dialog.getByLabel('报告', { exact: true });
  const roundSelect = dialog.getByLabel('轮次', { exact: true });
  const fact = (id) => dialog.getByTestId(id).locator('dd');
  async function read(id, expected) {
    const cell = fact(id);
    await cell.getByText(expected, { exact: true }).waitFor({ ...wait, state: 'attached' });
    const value = (await cell.textContent(wait)).trim();
    assert.equal(value, expected, id);
    return value;
  }
  async function confirmFingerprint(key, expected) {
    const cell = fact(key).locator('pre');
    await cell.waitFor({ ...wait, state: 'visible' });
    const value = (await cell.textContent(wait)).trim();
    if (expected === null) { assert.equal(value, '无指纹'); return null; }
    const data = JSON.parse(value);
    assert.deepEqual(data, expected);
    return data;
  }
  async function checkRound({ index, label, order, outcome, target, fingerprint, failedCleanup, screenshot, historicalPath }) {
    await roundSelect.selectOption(String(index), wait);
    const option = roundSelect.locator('option:checked');
    assert.equal((await option.textContent(wait)).trim(), label);
    const row = { label, actualOrder: await read('cl-order', order), outcome: await read('cl-outcome', outcome), target: await read('cl-target', target) };
    row.expectedFingerprint = await confirmFingerprint('cl-expected', expectedFingerprint);
    row.actualFingerprint = await confirmFingerprint('cl-actual', fingerprint);
    row.cleanup = {
      status: await read('cl-cleanup', failedCleanup ? '清理未确认 · failed' : '清理已核验 · passed'),
      processes: await read('cl-processes', '均已退出'),
      remaining: Number(await read('cl-remaining', failedCleanup ? '17' : '0')),
      root: await read('cl-temp', failedCleanup ? '当时未删除' : '已删除'),
      http: await read('cl-http', 'ECONNREFUSED'), control: await read('cl-ws', 'ECONNREFUSED'),
    };
    const image = dialog.getByRole('img', { name: '本轮历史界面截图' });
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="cl-screenshot"] img');
      return el?.complete && el.naturalWidth > 0 && el.naturalHeight > 0;
    }, undefined, wait);
    const src = new URL(await image.getAttribute('src', wait), origin);
    assert.equal(src.origin, origin);
    assert.equal(src.pathname, `${api}/screenshot`);
    const key = `${src.searchParams.get('report')}:${src.searchParams.get('shot')}`;
    const response = images.get(key);
    assert(response, 'registered screenshot did not load through the authenticated API');
    assert.equal(response.status(), 200);
    const contentType = response.headers()['content-type'];
    assert.equal(contentType, 'image/png');
    const size = await image.evaluate((el) => [el.naturalWidth, el.naturalHeight]);
    assert.deepEqual(size, [1280, 800]);
    const digest = sha256(await response.body());
    assert.equal(digest, sha256(await readFile(join(workspace, 'stage4', 'evidence', ...historicalPath))));
    row.image = { size, contentType, sha256: digest };
    // Keep the actual Settings shell in the evidence. Take separate views for details below the fold.
    if (screenshot) {
      await fact('cl-candidate').scrollIntoViewIfNeeded(wait);
      await dialog.screenshot({ path: join(folder, `${screenshot}-summary.png`), animations: 'disabled', ...wait });
      await dialog.getByTestId('cl-screenshot').scrollIntoViewIfNeeded(wait);
      await dialog.screenshot({ path: join(folder, `${screenshot}-screenshot.png`), animations: 'disabled', ...wait });
      row.images = [`${screenshot}-summary.png`, `${screenshot}-screenshot.png`];
    }
    return row;
  }
  const verify = async (id, { mode, candidate, verdict, stop, exit, rounds, details }) => {
    await reportSelect.selectOption(id, wait);
    await dialog.getByRole('heading', { name: `逐轮证据 · ${rounds} 轮`, exact: true }).waitFor({ ...wait, state: 'visible' });
    const result = {
      mode: await read('cl-mode', mode), candidate: await read('cl-candidate', candidate),
      verdict: await read('cl-verdict', verdict), stop: await read('cl-stop', stop), exit: Number(await read('cl-exit', exit)),
      rounds: await roundSelect.locator('option').count(),
      checkedRounds: [],
    };
    assert.equal(result.rounds, rounds);
    checks.reports[id] = result;
    for (const detail of details) result.checkedRounds.push(await checkRound(detail));
  };
  const reproduced = { outcome: '遮挡已复现 · reproduced', target: 'failed', fingerprint: expectedFingerprint };
  await verify('reduction', {
    mode: '缩减 · reduce', candidate: 'A → B', verdict: '可复现候选 · candidate', stop: '仍有不可判定的单删项 · unresolved-deletions',
    exit: '3', rounds: 19, details: [
      { ...reproduced, index: 1, label: '完整组合 · 第 1 轮', order: 'A → C → D → B', historicalPath: ['acceptance-02', 'full-1-final-view.png'] },
      { index: 17, label: '单删复核 B · 第 1 轮', order: 'A', outcome: '断言不适用 · not-applicable',
        target: '断言不适用 · plugin-not-enabled', fingerprint: null,
        screenshot: 'reduction', historicalPath: ['acceptance-02', 'verify-2-B-1-final-view.png'] },
    ],
  });
  await verify('replay', {
    mode: '复验 · replay', candidate: 'A → B', verdict: '遮挡已复现 · reproduced', stop: '无', exit: '1', rounds: 2,
    details: [1, 2].map((n) => ({ ...reproduced, index: n - 1, label: `候选复验 · 第 ${n} 轮`, order: 'A → B',
      screenshot: n === 2 ? 'replay' : undefined, historicalPath: ['blocked-plus-ylejrs', `replay-${n}-final-view.png`] })),
  });
  await verify('initial', {
    mode: '缩减 · reduce', candidate: 'A → D → B', verdict: '候选 · candidate', stop: '清理未确认 · cleanup-unverified', exit: '3', rounds: 11,
    details: [{ index: 10, label: '试删 D · 第 2 轮', order: 'A → B', outcome: '清理未确认 · cleanup-unverified',
      target: 'failed', fingerprint: expectedFingerprint, failedCleanup: true,
      screenshot: 'initial', historicalPath: ['acceptance-01', 'delete-4-D-2-final-view.png'] }],
  });
  const probes = [
    { method: 'get', path: '/report?report=unknown', status: 404, label: 'unknownReport' },
    { method: 'get', path: '/screenshot?report=replay&shot=unknown', status: 404, label: 'unknownScreenshot' },
    { method: 'get', path: '/screenshot?report=replay&shot=..%2Fresult.json', status: 404, label: 'pathRejected' },
    { method: 'get', path: '/report?report=replay', status: 403, headers: { Origin: 'https://unrelated.invalid' }, label: 'crossOrigin' },
    { method: 'post', path: '/report?report=replay', status: 404, label: 'writeMethod' },
  ];
  for (const probe of probes) {
    const response = await context.request[probe.method](origin + api + probe.path, { ...wait, headers: probe.headers, maxRedirects: 0 });
    checks.httpProbes[probe.label] = response.status();
    assert.equal(response.status(), probe.status, probe.label);
    await response.dispose();
  }
  // Check actual Settings geometry and keyboard focus at desktop and a narrower viewport.
  await reportSelect.focus();
  await page.keyboard.press('Tab');
  assert.equal(await roundSelect.evaluate((el) => el === el.ownerDocument.activeElement), true);
  await page.setViewportSize({ width: 820, height: 720 });
  const panel = dialog.getByTestId('cl-panel');
  const dimensions = await panel.evaluate((el) => [el.clientWidth, el.scrollWidth]);
  assert(dimensions[1] <= dimensions[0] + 1, 'horizontal overflow in ComboLab at 820 px');
  checks.narrowViewport = { width: 820, height: 720, panelClientWidth: dimensions[0], panelScrollWidth: dimensions[1], keyboard: 'report → round' };
  await fact('cl-candidate').scrollIntoViewIfNeeded(wait);
  await dialog.screenshot({ path: join(folder, 'narrow-settings.png'), animations: 'disabled', ...wait });
  await page.setViewportSize({ width: 1440, height: 900 });
}
