import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { groups, isWithin, readJson, verdictOf } from '../stage2/protocol.mjs';
import { runGroup, scrub } from '../stage2/driver.mjs';
import { loadVendor, makeInstaller } from './offline-install.mjs';
import { checkPilot } from './pilot-ui.mjs';
import { readBrowserInputs, readWebInputs } from '../stage5/web-inputs.mjs';

const base = realpathSync(dirname(fileURLToPath(import.meta.url)));
const dshVersion = '0.2.1-rc.5';
const pairings = new Map([['ledger-home', 'home'], ['ledger-memory', 'memory']]);
const codes = { pass: 0, failed: 1, 'combination-failure': 1, 'single-failure': 1, 'infrastructure-error': 2, inconclusive: 3, cancelled: 130 };
const escape = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

function render(report) {
  const rows = report.runs.map((run) => {
    const pics = run.checks.flatMap((check) => check.path ? [check.path] : []).concat(run.error?.screenshot ?? []);
    const image = pics.map((path) => `<a href="${escape(path)}">${escape(path)}</a>`).join('<br>');
    const note = run.fingerprint ?? run.error ?? null;
    return `<tr><td>${escape(run.group)} / ${run.repeat}</td><td>${escape(run.status)}</td><td><code>${note ? escape(JSON.stringify(note)) : 'null'}</code></td><td>${escape(run.cleanup.status)}</td><td>${image}</td></tr>`;
  }).join('\n');
  const replay = Object.entries(report.replay).map(([group, command]) => `<dt>${escape(group)}</dt><dd><code>${escape(command)}</code></dd>`).join('\n');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escape(report.spec.id)} | DSH ComboLab</title><style>body{max-width:1100px;margin:24px auto;padding:0 16px;font:15px system-ui;color:#202832;background:#fff}table{border-collapse:collapse;width:100%}th,td{padding:8px;text-align:left;vertical-align:top;border-bottom:1px solid #c9d3da}code{overflow-wrap:anywhere}dt{margin-top:12px}a{color:#16518c}</style><h1>${escape(report.spec.id)}</h1><p><strong>${escape(report.verdict)}</strong> (exit ${report.exitCode}) · DSH Web ${report.spec.dshVersion} · Chromium ${report.environment.chromium}</p><p><a href="result.json">Full JSON evidence</a></p><table><thead><tr><th>Group / repeat</th><th>Result</th><th>Fingerprint</th><th>Cleanup</th><th>Screenshots</th></tr></thead><tbody>${rows}</tbody></table><h2>Replay (workspace root)</h2><dl>${replay}</dl>\n`;
}

async function main() {
  const { values } = parseArgs({ options: { case: { type: 'string' }, group: { type: 'string' }, 'dsh-dir': { type: 'string' },
    'host-inputs': { type: 'string' }, 'browser-inputs': { type: 'string' } } });
  const sealed = values['host-inputs'];
  assert(sealed ? values['browser-inputs'] && !values['dsh-dir'] : !values['browser-inputs']);
  assert(pairings.has(values.case) && (!values.group || Object.hasOwn(groups, values.group)),
    'Usage: node stage3/pilot.mjs --case ledger-home|ledger-memory [--group blank|A|B|A+B] [--dsh-dir path]');
  assert(process.platform === 'win32' && process.arch === 'x64', 'pilot requires Windows x64');
  const panel = pairings.get(values.case);
  const { inputs, manifestHash } = loadVendor(base);
  const sources = ['dsh-context-ledger', `dsh-fish-${panel}`].map((name, index) => ({ ...inputs.get(name), id: index ? 'B' : 'A' }));
  const spec = { id: values.case, panel, dshVersion, browser: { viewport: { width: 1440, height: 900 }, locale: 'en-US', theme: 'light' },
    plugins: sources.map(({ bytes, ...data }) => data) };
  const host = sealed ? readWebInputs(dirname(base), sealed) : undefined;
  const dshDir = host?.dshDir ?? realpathSync(values['dsh-dir'] ?? join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh'));
  const manifest = readJson(join(dshDir, 'package.json'));
  assert.equal(manifest.name, '@deepseek-ai/dsh');
  assert.equal(manifest.version, dshVersion);
  const dshBin = realpathSync(join(dshDir, manifest.bin.dsh));
  assert(isWithin(dshDir, dshBin));
  const hostRequire = createRequire(dshBin);
  const yaml = hostRequire('js-yaml');
  const hostScope = dirname(dirname(realpathSync(hostRequire.resolve('@deepseek-ai/dsh-tools/package.json'))));
  const { chromium, executablePath, playwright } = sealed ? readBrowserInputs(dirname(base), values['browser-inputs']) : (() => {
    const runtime = realpathSync(join(base, '..', 'stage1', 'runtime'));
    process.env.PLAYWRIGHT_BROWSERS_PATH = join(runtime, 'browsers');
    const localRequire = createRequire(import.meta.url);
    const playwright = readJson(join(runtime, 'deps', 'node_modules', 'playwright', 'package.json')).version;
    assert.equal(playwright, '1.62.1');
    const { chromium } = localRequire(join(runtime, 'deps', 'node_modules', 'playwright'));
    const executablePath = realpathSync(chromium.executablePath());
    assert(isWithin(join(runtime, 'browsers', 'chromium-1234'), executablePath));
    return { chromium, executablePath, playwright };
  })();

  mkdirSync(join(base, 'evidence'), { recursive: true });
  const evidence = realpathSync(join(base, 'evidence'));
  assert.equal(dirname(evidence), base);
  const folder = mkdtempSync(join(evidence, `${spec.id}-`));
  const hostArgs = sealed ? ` --host-inputs ${shellQuote(sealed)} --browser-inputs ${shellQuote(values['browser-inputs'])}`
    : values['dsh-dir'] ? ` --dsh-dir ${shellQuote(dshDir.replaceAll('\\', '/'))}` : '';
  const command = `node stage3/pilot.mjs --case ${spec.id}${hostArgs}`;
  const replay = { matrix: command, ...Object.fromEntries(Object.keys(groups).map((g) => [g, `${command} --group ${shellQuote(g)}`])) };
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('cancelled'));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const environment = { platform: `${process.platform}-${process.arch}`, surface: 'web', node: process.version, playwright, chromium: '151.0.7922.34' };
  const configuration = { base, folder, spec, sources, dshBin, chromium, executablePath, yaml, signal: controller.signal,
    profile: 'combo-stage3', hostEnv: { DSH_HOST_MODULES: hostScope }, hostPreload: join(base, 'offline-fetch.cjs'),
    installGroup: makeInstaller(inputs), checkGroup: checkPilot,
    ...(host && { pnpmExecutable: host.pnpm.executable, pluginCli: join(base, '..', 'stage4', 'plugin-cli.mjs'), webStartupTimeout: 90_000 }) };
  const runs = [];
  const publish = (verdict) => {
    const exitCode = codes[verdict];
    const report = { schema: 'dsh-combo-pilot/v1', spec, environment, manifestSha256: manifestHash, replay, verdict, exitCode, runs };
    writeFileSync(join(folder, 'result.json'), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(folder, 'index.html'), render(report));
    return exitCode;
  };
  try {
    for (const repeat of values.group ? [1] : [1, 2]) {
      for (const group of values.group ? [values.group] : Object.keys(groups)) {
        if (controller.signal.aborted || runs.some(({ cleanup }) => cleanup.status !== 'passed')) break;
        const run = await runGroup(configuration, group, repeat);
        runs.push(run);
        const { status, fingerprint, error, cleanup, checks } = run;
        console.log(JSON.stringify({ group, repeat, status, fingerprint: fingerprint ?? null, error,
          checks: checks.map(({ id, status, path }) => ({ id, status, path })),
          ports: cleanup.ports, remaining: cleanup.remainingOwnedPids, tempRemoved: cleanup.tempRemoved, cleanupErrors: cleanup.errors }));
        publish('inconclusive');
      }
    }
    const verdict = runs.some((r) => r.cleanup.status !== 'passed' || r.status === 'infrastructure-error') ? 'infrastructure-error'
      : controller.signal.aborted ? 'cancelled' : values.group ? runs[0].status : verdictOf(runs);
    const exitCode = publish(verdict);
    console.log(JSON.stringify({ report: relative(dirname(base), join(folder, 'index.html')), verdict, exitCode }));
    return exitCode;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

try { process.exitCode = await main(); }
catch (error) { console.error(scrub(error.message)); process.exitCode = 2; }
