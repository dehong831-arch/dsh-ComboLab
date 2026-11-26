import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../stage2/cli.mjs';
import { scrub } from '../stage2/driver.mjs';
import { loadNativePnpm } from '../stage4/prepare-host.mjs';
import { caseFor, panelRunId } from './plugin/cases.js';
import { baseline, readBrowserInputs, readWebInputs } from './web-inputs.mjs';

const stage = realpathSync(dirname(fileURLToPath(import.meta.url)));
const workspace = dirname(stage);
const abort = new AbortController();
function stop() { abort.abort(new Error('viewer is closing')); }
process.on('message', (message) => { if (message?.type === 'stop') stop(); });
process.on('disconnect', stop);
process.channel?.unref();

function fixed(...parts) {
  const path = join(...parts);
  assert.equal(realpathSync(path), path, 'fixed runner input must not redirect');
  return path;
}

async function checkActivation({ page, enabled, timeout }) {
  const ready = await page.waitForFunction((ids) => {
    const markers = { A: 'fixture-theme-overlay', B: 'fixture-open-panel' };
    return Object.entries(markers).every(([id, marker]) =>
      Boolean(document.querySelector(`[data-testid="${marker}"]`)) === ids.includes(id));
  }, enabled, { timeout: timeout(8000) });
  await ready.dispose();
  return { verified: [...enabled], absent: ['A', 'B'].filter((id) => !enabled.includes(id)) };
}

try {
  const [caseId, root, folder, mode, ...extra] = process.argv.slice(2);
  assert(process.connected && !extra.length && ['normal', 'verify-invalid-port'].includes(mode), 'requires the private viewer runner');
  const selected = caseFor(caseId);
  assert(selected && panelRunId.test(basename(folder)), 'unknown case or run');
  assert(/^run-[A-Za-z0-9]{6}$/.test(basename(root)) && dirname(root) === stage && fixed(root) === root);
  assert.equal(process.env.DSH_HOME, join(root, 'dsh-home'));
  const runs = dirname(folder);
  const retained = dirname(runs);
  assert(basename(runs) === 'runs' && /^viewer-[A-Za-z0-9]{6}$/.test(basename(retained)) && dirname(retained) === fixed(stage, 'evidence'));
  fixed(folder);
  fixed(workspace, 'stage2', 'fixtures', 'archives');
  const inputs = JSON.parse(readFileSync(fixed(root, 'web-inputs.json'), 'utf8'));
  const { dshDir, dshVersion, pnpm } = inputs.host ? readWebInputs(workspace, inputs.host) : {
    dshDir: fixed(workspace, '.dsh-host', 'node_modules', '@deepseek-ai', 'dsh'), dshVersion: baseline,
    pnpm: loadNativePnpm(fixed(workspace, '.dsh-host', 'tooling')),
  };
  const modern = dshVersion !== baseline;
  const spec = fixed(workspace, 'stage2', 'specs', `${caseId}${modern ? '-web022' : ''}.json`);
  const specSha256 = modern ? {
    clear: '1cd9a2fe769a97e86090ff97e93bd41c163f3b2613a8ab21c37ee88f80fc5256',
    blocked: '36289897aae7ef46227611e2f5aba063b24ab6852654a015d64e03bdc26caf59',
  }[caseId] : selected.sha256;
  const browser = inputs.browser ? readBrowserInputs(workspace, inputs.browser) : undefined;
  const playwrightEntry = browser?.playwrightEntry ?? fixed(workspace, 'stage1', 'runtime', 'deps', 'node_modules', 'playwright', 'index.js');
  process.exitCode = await main({ args: ['run', '--spec', spec, '--dsh-dir', dshDir], isolated: {
    folder, dshVersion, browser, specSha256, signal: abort.signal, deadline: performance.now() + 420_000,
    driver: { scratchBase: fixed(root, 'trials'), checkActivation, profile: 'combo-stage5-sut',
      playwrightEntry, pnpmExecutable: pnpm.executable, pluginCli: fixed(workspace, 'stage4', 'plugin-cli.mjs'),
      browserLauncher: fixed(workspace, 'stage4', 'browser-host.cjs'), hostPreload: fixed(stage, 'offline.cjs'),
      webStartupTimeout: 90_000,
      testInvalidPort: mode === 'verify-invalid-port' },
  } });
} catch (error) {
  console.error(scrub(error.message));
  process.exitCode = 2;
}
