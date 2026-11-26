import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { groups, isWithin, loadSpec, readJson, replayGroups, verdictOf } from './protocol.mjs';
import { runGroup, runSubset, scrub } from './driver.mjs';

const base = realpathSync(dirname(fileURLToPath(import.meta.url)));
const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
const escape = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pkg = createRequire(import.meta.url);
const codes = { pass: 0, failed: 1, 'combination-failure': 1, 'single-failure': 1, 'infrastructure-error': 2, inconclusive: 3, cancelled: 130 };

function html(report) {
  const cells = (run) => {
    const info = run.fingerprint ?? run.error ?? null;
    const pics = run.checks.flatMap(({ path }) => path ? [path] : []).concat(run.error?.screenshot ?? []);
    return `<tr><td>${escape(run.group)}</td><td>${run.repeat}</td><td>${escape(run.status)}</td><td><code>${escape(info ? JSON.stringify(info) : '')}</code></td><td>${escape(run.cleanup.status)}</td><td>${pics.map((path) => `<a href="${escape(path)}">${escape(path)}</a>`).join(' ')}</td></tr>`;
  };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>DSH ComboLab: ${escape(report.spec.id)}</title><style>body{margin:24px auto;padding:0 16px;max-width:1200px;font:15px system-ui;color:#18222b;background:#fafcfd}h1{font-size:1.6rem}h2{font-size:1.15rem}table{border-collapse:collapse;width:100%}td,th{padding:8px;text-align:left;border-bottom:1px solid #c9d3da}code{overflow-wrap:anywhere}li{padding:4px 0}a{color:#16518c}</style></head><body><h1>DSH ComboLab: ${escape(report.spec.id)}</h1><p>Verdict: <strong>${escape(report.verdict)}</strong> (exit ${report.exitCode})</p><p>DSH ${escape(report.environment.dsh)} · Playwright ${escape(report.environment.playwright)} · ${escape(report.environment.platform)}</p><p><a href="result.json">Full JSON evidence</a> · <a href="spec.json">Frozen spec snapshot</a></p><table><thead><tr><th>Group</th><th>Repeat</th><th>Result</th><th>Failure</th><th>Cleanup</th><th>Screenshots</th></tr></thead><tbody>${report.runs.map(cells).join('')}</tbody></table><h2>Replay from workspace (Git Bash)</h2><ul>${Object.entries(report.replay).map(([group, command]) => `<li>${escape(group)}: <code>${escape(command)}</code></li>`).join('')}</ul></body></html>\n`;
}

export async function main({ args = process.argv.slice(2), isolated } = {}) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    spec: { type: 'string' }, group: { type: 'string' }, 'dsh-dir': { type: 'string' },
  } });
  assert(positionals.length === 1 && positionals[0] === 'run' && values.spec,
    'Usage: bash stage2/dsh-combo.sh run --spec specs/<case>.json [--group blank|A|B|A+B|B+A] [--dsh-dir <path>]');
  assert(!values.group || Object.hasOwn(replayGroups, values.group), 'unknown group');
  assert(process.platform === 'win32' && process.arch === 'x64', 'this phase targets Windows x64');
  if (isolated) assert(!values.group && values['dsh-dir'], 'the panel requires the full matrix and an explicit local host');
  const { file, spec, sources } = loadSpec(values.spec, base, isolated?.specSha256);
  const dshDir = realpathSync(values['dsh-dir'] ?? join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@deepseek-ai', 'dsh'));
  const manifest = readJson(join(dshDir, 'package.json'));
  assert.equal(manifest.name, '@deepseek-ai/dsh');
  assert.equal(manifest.version, isolated?.dshVersion ?? spec.dshVersion);
  const dshBin = realpathSync(join(dshDir, manifest.bin.dsh));
  assert(isWithin(dshDir, dshBin));
  const yaml = createRequire(dshBin)('js-yaml');
  const { chromium, executablePath, playwright } = isolated?.browser ?? (() => {
    const runtime = realpathSync(join(base, '..', 'stage1', 'runtime'));
    process.env.PLAYWRIGHT_BROWSERS_PATH = join(runtime, 'browsers');
    const directory = join(runtime, 'deps', 'node_modules', 'playwright');
    const { chromium } = pkg(directory);
    const executablePath = realpathSync(chromium.executablePath());
    assert(isWithin(join(runtime, 'browsers', 'chromium-1234'), executablePath));
    return { chromium, executablePath, playwright: readJson(join(directory, 'package.json')).version };
  })();
  assert.equal(playwright, '1.62.1');
  const evidence = join(base, 'evidence');
  let folder;
  if (isolated) {
    folder = isolated.folder;
    assert.equal(realpathSync(folder), folder, 'the panel evidence directory must not redirect');
  } else {
    mkdirSync(evidence, { recursive: true });
    assert.equal(dirname(realpathSync(evidence)), base);
    folder = mkdtempSync(join(evidence, `${spec.id}-`));
  }
  const snapshot = { ...spec, plugins: spec.plugins.map((plugin) => ({ ...plugin,
    archive: relative(folder, resolve(dirname(file), plugin.archive)).replaceAll('\\', '/'),
  })) };
  const snapshotPath = join(folder, 'spec.json');
  writeFileSync(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: 'wx' });
  const specPath = relative(base, isolated ? file : snapshotPath).replaceAll('\\', '/');
  const replay = Object.fromEntries(Object.keys(replayGroups).map((group) => [group,
    `bash stage2/dsh-combo.sh run --spec ${quote(specPath)} --group ${quote(group)}${values['dsh-dir'] ? ` --dsh-dir ${quote(dshDir.replaceAll('\\', '/'))}` : ''}`]));
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('cancelled'));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const runs = [];
  const environment = { platform: `${process.platform}-${process.arch}`, node: process.version, dsh: manifest.version,
    playwright, chromium: '151.0.7922.34' };
  const signal = isolated ? AbortSignal.any([controller.signal, isolated.signal]) : controller.signal;
  const config = { base, folder, spec, sources, dshBin, chromium, executablePath, yaml, signal };
  const terminalError = (run) => run.cleanup.status === 'failed' ||
    (isolated && ['infrastructure-error', 'timed-out'].includes(run.status));
  const publish = (verdict) => {
    const exitCode = codes[verdict];
    const report = { schema: 'dsh-combo-result/v1', spec, environment, verdict, exitCode, replay, runs };
    writeFileSync(join(folder, 'result.json'), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(folder, 'index.html'), html(report));
    return exitCode;
  };
  try {
    for (const group of values.group ? [values.group] : Object.keys(groups)) {
      for (let repeat = 1; repeat <= (values.group ? 1 : 2); repeat++) {
        if (signal.aborted) break;
        const run = isolated ? await runSubset({ ...config, ...isolated.driver,
          deadline: Math.min(isolated.deadline, performance.now() + 120_000) }, groups[group], group, repeat)
          : await runGroup(config, group, repeat);
        runs.push(run);
        console.log(JSON.stringify({ group, repeat, status: run.status, fingerprint: run.fingerprint, error: run.error,
          cleanup: run.cleanup.status, pids: run.cleanup.pids?.map(({ pid, gone }) => [pid, gone]), remaining: run.cleanup.remainingOwnedPids, ports: run.cleanup.ports, tempRemoved: run.cleanup.tempRemoved, cleanupErrors: run.cleanup.errors }));
        publish('inconclusive');
        if (terminalError(run)) break;
      }
      if (signal.aborted || (runs.length && terminalError(runs.at(-1)))) break;
    }
    const verdict = runs.some(terminalError) ? 'infrastructure-error'
      : signal.aborted ? 'cancelled'
      : isolated && performance.now() >= isolated.deadline ? 'infrastructure-error'
      : values.group ? runs[0]?.status ?? 'inconclusive' : verdictOf(runs);
    const exitCode = publish(verdict);
    console.log(JSON.stringify({ report: join(folder, 'index.html'), verdict, exitCode }));
    return exitCode;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

if (import.meta.main) {
  try { process.exitCode = await main(); }
  catch (error) { console.error(scrub(error.message)); process.exitCode = 2; }
}
