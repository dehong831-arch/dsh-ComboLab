import assert from 'node:assert/strict';
import { scrub } from '../stage2/driver.mjs';

const timeout = 6500;
// The built-in inventory is populated asynchronously after the settings shell opens.
const inventoryReadyTimeout = 30_000;
const watched = ['dsh-context-ledger', 'dsh-fish-home', 'dsh-fish-memory'];
const empty = (response, origin, pathname) => {
  const url = new URL(response.url());
  return url.origin === origin && url.pathname === pathname && response.request().method() === 'GET';
};

async function readThroughUi(page, origin, pathname, click) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => empty(r, origin, pathname), { timeout }),
    click(),
  ]);
  assert.equal(response.status(), 200, `${pathname} returned HTTP ${response.status()}`);
  assert(response.headers()['content-type']?.includes('application/json'), `${pathname} did not return JSON`);
  const data = await response.json();
  assert.equal(data.ok, true, `${pathname} reported failure`);
  return { data, status: response.status() };
}

function inventoryCard(ui, moduleName) {
  return ui.locator(`[data-plugin-module="${moduleName}"]`);
}

export async function checkPilot({ page, spec, enabled, auth, signal, result, screenshot }) {
  const ui = page.locator('[data-shortcut-modal="settings"][role="dialog"]');
  const visible = (locator) => locator.waitFor({ state: 'visible', timeout });
  const click = (locator) => locator.click({ timeout });
  const button = (name, parent = ui) => parent.getByRole('button', { name, exact: true });
  const mark = (text, parent = ui) => parent.getByText(text, { exact: true });
  const expected = spec.plugins.filter(({ id }) => enabled.includes(id));
  let fingerprint = null;
  let infra = false;

  async function check(id, requires, action, { infrastructure = false, capture } = {}) {
    signal.throwIfAborted();
    const row = { id, requires, status: 'skipped' };
    result.checks.push(row);
    if (!requires.every((id) => enabled.includes(id))) { row.reason = 'plugin-not-enabled'; return false; }
    try {
      row.observation = await action();
      if (capture) row.path = await screenshot(id);
      row.status = 'pass';
      return true;
    } catch (error) {
      signal.throwIfAborted();
      if (page.isClosed()) throw error;
      const category = error.name === 'TimeoutError' ? 'timeout' : 'assertion-failed';
      row.status = infrastructure ? 'infrastructure-error' : 'failed';
      row.detail = scrub(error.message);
      row.fingerprint = { stage: infrastructure ? 'host-inventory' : 'ui-checks', checkId: id, category };
      if (!fingerprint || (infrastructure && !infra)) fingerprint = row.fingerprint;
      infra ||= infrastructure;
      try { row.path = await screenshot(`${id}-error`); } catch { /* preserve the observed failure */ }
      return false;
    }
  }

  const nav = ui.getByRole('navigation');
  const onboarding = await check('dismiss-first-run-dialogs', [], async () => {
    const notice = page.getByRole('dialog', { name: 'Preview Notice', exact: true });
    await click(button('Continue', notice));
    await notice.waitFor({ state: 'hidden', timeout });
    const account = page.getByRole('dialog', { name: 'Get started', exact: true });
    const credential = page.getByRole('dialog', { name: 'Add an API key to get started', exact: true });
    const skip = button('Close', account).or(button('Configure later', credential));
    await click(skip);
    await account.or(credential).waitFor({ state: 'hidden', timeout });
    return { previewAcknowledged: true, credentialsEntered: false };
  }, { infrastructure: true });
  if (!onboarding) return { status: 'infrastructure-error', fingerprint };
  const setup = await check('open-plugin-list', [], async () => {
    await page.keyboard.press('Control+Alt+Comma');
    await visible(ui);
    await click(button('Built-in plugins', nav));
    const search = ui.getByLabel('Search plugins', { exact: true });
    const tab = ui.getByRole('tab', { name: 'Plugin list', exact: true });
    await search.or(tab).first().waitFor({ state: 'visible', timeout: inventoryReadyTimeout });
    if (await tab.isVisible()) await click(tab);
    await search.fill('@deepseek-ai/dsh-web-app', { timeout });
    // Search expands the global section. Require a real inventory result, not just dialog chrome.
    const host = inventoryCard(ui, '@deepseek-ai/dsh-web-app');
    await click(host.getByRole('button'));
    await visible(mark('Running', host));
    return { module: '@deepseek-ai/dsh-web-app', phase: 'active' };
  }, { infrastructure: true, capture: true });
  if (!setup) return { status: 'infrastructure-error', fingerprint };

  for (const name of watched) {
    const entry = expected.find((plugin) => plugin.name === name);
    await check(entry ? `active-${name}` : `absent-${name}`, entry ? [entry.id] : [], async () => {
      const search = ui.getByLabel('Search plugins', { exact: true });
      await search.fill(name, { timeout });
      const card = inventoryCard(ui, name);
      if (!entry) {
        await visible(mark('No matching plugins.'));
        assert.equal(await card.count(), 0, `unexpected plugin in blank/other group: ${name}`);
        return { module: name, phase: 'absent' };
      }
      await visible(card);
      await click(card.getByRole('button'));
      const facts = await card.locator('dl').innerText({ timeout });
      assert(await mark('Running', card).isVisible(), `${name} is not active; inventory: ${facts}`);
      return { module: name, phase: 'active', entry: await card.getAttribute('data-plugin-entry') };
    }, { infrastructure: true, capture: Boolean(entry) });
  }
  if (infra) return { status: 'infrastructure-error', fingerprint };

  if (spec.panel === 'home') {
    await check('home-settings-journal', ['B'], async () => {
      const state = await readThroughUi(page, auth.origin, '/plugins/dsh-fish-home/state', () => click(button('\u5c0f\u7a9d', nav)));
      assert(Array.isArray(state.data.state?.items));
      assert.equal(state.data.state.items.length, 0, 'expected a fresh, empty room');
      const iframe = page.frameLocator('iframe[src="/plugins/dsh-fish-home/panel"]');
      const room = iframe.getByRole('tab', { name: '\u901b\u901b\u5c0f\u7a9d', exact: true });
      await visible(room);
      await visible(iframe.locator('#first-home'));
      const journal = iframe.getByRole('tab', { name: '\u5171\u540c\u4e8b\u4ef6\u7c3f', exact: true });
      await click(journal);
      await visible(iframe.locator('#journal-empty'));
      assert.equal(await journal.getAttribute('aria-selected'), 'true');
      assert.equal(await room.getAttribute('aria-selected'), 'false');
      return { http: state.status, items: state.data.state.items.length, journalSelected: true };
    }, { capture: true });
  } else {
    await check('memory-settings-parameters', ['B'], async () => {
      const list = await readThroughUi(page, auth.origin, '/dsh-fish-memory/list', () => click(button('\u9c7c\u7684\u8bb0\u5fc6', nav)));
      assert(Array.isArray(list.data.sessions));
      assert(list.data.sessions.every((session) => session.count === 0 &&
        Array.isArray(session.memories) && session.memories.length === 0), 'expected no saved memories in the fresh profile');
      const installed = expected.find(({ id }) => id === 'B');
      assert.equal(list.data.version, installed.version, 'memory page API reported an unexpected version');
      const disclosure = ui.getByText(/\u53c2\u6570\uff08\u8c03\u4e00\u6b21\u5c31\u4e0d\u52a8\u7684\u4e1c\u897f\uff0c\u70b9\u5f00\u8c03\uff09/);
      const save = button('\u4fdd\u5b58\u53c2\u6570');
      assert.equal(await save.isVisible(), false, 'parameters should start collapsed');
      await click(disclosure);
      await visible(save);
      await save.click({ trial: true, timeout });
      return { http: list.status, sessions: list.data.sessions.length, savedMemories: 0,
        parametersExpanded: true, displayedVersion: list.data.version };
    }, { capture: true });
  }
  await check('browser-uncaught-errors', [], async () => {
    assert.deepEqual(result.pageErrors, [], 'uncaught browser errors');
    return { count: 0 };
  });
  return { fingerprint };
}
