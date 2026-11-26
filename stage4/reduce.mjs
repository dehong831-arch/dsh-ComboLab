import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runSubset, scrub } from '../stage2/driver.mjs';
import { isWithin, readJson } from '../stage2/protocol.mjs';
import { loadInputs, snapshotFor } from './inputs.mjs';
import { loadNativePnpm } from './prepare-host.mjs';
import { reduce, replay } from './reducer.mjs';
import { readBrowserInputs, readWebInputs } from '../stage5/web-inputs.mjs';

const base = realpathSync(dirname(fileURLToPath(import.meta.url)));
const workspace = dirname(base);
const localRequire = createRequire(import.meta.url);
const dshVersion = '0.2.1-rc.5';
const playwrightVersion = '1.62.1';
const chromiumVersion = '151.0.7922.34';
const chromiumRevision = '1234';
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;

function fileWithin(root, file) {
  const path = realpathSync(file);
  assert(isWithin(root, path) && statSync(path).isFile(), `expected a file inside ${root}: ${file}`);
  return path;
}

function loadHost(path) {
  assert(isAbsolute(path), '--dsh-dir must be the absolute path to the confirmed standalone DSH package');
  const defaultNpm = process.env.APPDATA && resolve(process.env.APPDATA, 'npm');
  const requireStandalone = (dir) => {
    assert(!defaultNpm || (dir.toLowerCase() !== defaultNpm.toLowerCase() && !isWithin(defaultNpm, dir)),
      '--dsh-dir must point outside the current user npm installation');
  };
  requireStandalone(resolve(path));
  const dshDir = realpathSync(path);
  requireStandalone(dshDir);
  const manifest = readJson(fileWithin(dshDir, join(dshDir, 'package.json')));
  assert.equal(manifest.name, '@deepseek-ai/dsh');
  assert.equal(manifest.version, dshVersion);
  assert(typeof manifest.bin?.dsh === 'string' && !isAbsolute(manifest.bin.dsh), 'missing relative DSH CLI entry');
  const dshBin = fileWithin(dshDir, resolve(dshDir, manifest.bin.dsh));

  const hostRequire = createRequire(dshBin);
  const npmModules = dirname(dirname(dshDir));
  const candidates = [[dshDir, join(dshDir, 'node_modules', 'js-yaml')]];
  if (basename(dirname(dshDir)) === '@deepseek-ai' && basename(npmModules) === 'node_modules') {
    candidates.push([npmModules, join(npmModules, 'js-yaml')]);
  }
  const found = candidates.find(([, dir]) => existsSync(dir));
  assert(found, 'js-yaml dependency is missing from the standalone DSH installation');
  const [dependencyRoot, moduleDir] = found;
  const yamlDir = realpathSync(moduleDir);
  assert(isWithin(dependencyRoot, yamlDir), 'js-yaml resolves outside the standalone DSH installation');
  const yamlPath = fileWithin(yamlDir, hostRequire.resolve(yamlDir));
  const yaml = hostRequire(yamlPath);
  assert.equal(typeof yaml.load, 'function');
  return { dshDir, dshBin, yaml };
}

function loadChromium() {
  const runtime = join(workspace, 'stage1', 'runtime');
  assert.equal(realpathSync(runtime), runtime, 'expected the fixed workspace Chromium cache');
  const modules = join(runtime, 'deps', 'node_modules');
  const playwright = join(modules, 'playwright');
  const core = join(modules, 'playwright-core');
  for (const dir of [playwright, core]) {
    assert.equal(realpathSync(dir), dir, 'Playwright package resolves outside the fixed cache');
    assert.equal(readJson(fileWithin(dir, join(dir, 'package.json'))).version, playwrightVersion);
  }
  const registry = readJson(fileWithin(core, join(core, 'browsers.json')));
  const entry = registry.browsers.find(({ name }) => name === 'chromium');
  assert.equal(entry?.revision, chromiumRevision);
  assert.equal(entry.browserVersion, chromiumVersion);
  const browsers = join(runtime, 'browsers');
  const chromiumDir = join(browsers, `chromium-${chromiumRevision}`);
  assert.equal(realpathSync(chromiumDir), chromiumDir, 'Chromium resolves outside the fixed cache');
  fileWithin(chromiumDir, join(chromiumDir, 'INSTALLATION_COMPLETE'));
  const executablePath = fileWithin(chromiumDir, join(chromiumDir, 'chrome-win64', 'chrome.exe'));
  fileWithin(chromiumDir, join(chromiumDir, 'chrome-win64', 'chrome.dll'));
  const playwrightEntry = fileWithin(playwright, localRequire.resolve(playwright));
  process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;
  const { chromium } = localRequire(playwrightEntry);
  assert.equal(realpathSync(chromium.executablePath()), executablePath);
  return { chromium, executablePath, playwrightEntry };
}

async function checkActivation({ page, enabled, timeout }) {
  const catalog = ['A', 'C', 'D', 'B'];
  const observed = await page.waitForFunction(({ catalog, enabled }) => {
    const markers = {
      A: Boolean(document.querySelector('[data-testid="fixture-theme-overlay"]')),
      C: globalThis.__comboStage4C === true,
      D: globalThis.__comboStage4D === true,
      B: Boolean(document.querySelector('[data-testid="fixture-open-panel"]')),
    };
    return catalog.every((id) => markers[id] === enabled.includes(id));
  }, { catalog, enabled }, { timeout: timeout(8000) });
  await observed.dispose();
  return { verified: [...enabled], absent: catalog.filter((id) => !enabled.includes(id)) };
}

function makeOutput(requested, id) {
  const evidence = join(base, 'evidence');
  const folder = requested && resolve(requested);
  if (folder) assert.equal(dirname(folder), evidence, '--out must be a new directory directly under stage4/evidence');
  mkdirSync(evidence, { recursive: true });
  assert.equal(realpathSync(evidence), evidence, 'evidence resolves outside stage4');
  if (!folder) return mkdtempSync(join(evidence, `${id}-`));
  mkdirSync(folder);
  return folder;
}

function writeJson(file, value) {
  const pending = `${file}.tmp`;
  writeFileSync(pending, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  renameSync(pending, file);
}

function positive(value, fallback, max, flag) {
  if (value === undefined) return fallback;
  const number = Number(value);
  assert(/^\d+$/.test(value) && Number.isSafeInteger(number) && number > 0 && number <= max, `invalid --${flag}`);
  return number;
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    spec: { type: 'string' }, 'dsh-dir': { type: 'string' }, out: { type: 'string' },
    'max-runs': { type: 'string' }, 'max-seconds': { type: 'string' }, repeat: { type: 'string' },
    'host-inputs': { type: 'string' }, 'browser-inputs': { type: 'string' },
  } });
  const [mode] = positionals;
  assert(positionals.length === 1 && ['reduce', 'replay'].includes(mode) && values.spec,
    'Usage: node stage4/reduce.mjs reduce|replay --spec <file> --dsh-dir <standalone package dir>');
  const sealed = values['host-inputs'];
  assert(sealed ? values['browser-inputs'] && !values['dsh-dir'] : values['dsh-dir']?.trim() && !values['browser-inputs'],
    'provide --host-inputs and --browser-inputs or the legacy --dsh-dir');
  const maxRuns = positive(values['max-runs'], 24, 24, 'max-runs');
  const maxSeconds = positive(values['max-seconds'], 1200, 1200, 'max-seconds');
  const repeat = positive(values.repeat, 2, 2, 'repeat');
  if (mode === 'reduce') assert(values.repeat === undefined, '--repeat is only supported by replay');
  else assert(repeat === 2 && values['max-runs'] === undefined && values['max-seconds'] === undefined,
    'replay requires two independent runs and uses the fixed budget');
  assert(process.platform === 'win32' && process.arch === 'x64', 'Stage 4 requires Windows x64');
  assert.equal(process.versions.node, '24.20.0', 'unexpected Node version');

  const inputs = loadInputs(resolve(values.spec), base);
  const { spec, sources, dependencyMap, manifestSha256 } = inputs;
  if (mode === 'reduce') assert.deepEqual(spec.orderedIds, sources.map(({ id }) => id), 'reduce requires the original full fixture order');
  const { dshDir, ...host } = sealed ? readWebInputs(workspace, sealed) : loadHost(values['dsh-dir']);
  assert.equal(host.dshVersion ?? dshVersion, dshVersion);
  const pnpm = host.pnpm ?? loadNativePnpm(join(workspace, '.dsh-host', 'tooling'));
  const browser = sealed ? readBrowserInputs(workspace, values['browser-inputs']) : loadChromium();
  const folder = makeOutput(values.out, spec.id);
  const inputFile = join(folder, 'input-spec.json');
  const finalFile = join(folder, 'final-spec.json');
  const reportFile = join(folder, 'result.json');
  writeJson(inputFile, snapshotFor(inputs, folder, spec.orderedIds));
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('cancelled'));
  const { signal } = controller;
  const driverConfig = { base, folder, spec, sources, ...host, ...browser, signal, checkActivation,
    pnpmExecutable: pnpm.executable, profile: 'combo-stage4' };
  const report = {
    schema: 'dsh-combo-stage4-result/v1',
    mode,
    command: ['node', ...process.argv.slice(1).map(quote)].join(' '),
    commandCwd: process.cwd(),
    inputSpec: basename(inputFile),
    manifestSha256,
    expectedFingerprint: spec.expectedFingerprint,
    environment: { platform: 'win32-x64', surface: 'web', node: process.versions.node,
      dsh: dshVersion, pnpm: pnpm.version, playwright: playwrightVersion, chromium: chromiumVersion, chromiumRevision },
    pnpmInput: pnpm,
  };
  const hostArgs = sealed ? `--host-inputs ${quote(sealed)} --browser-inputs ${quote(values['browser-inputs'])}` : `--dsh-dir ${quote(dshDir)}`;
  const replayCommand = (file) => `node ${quote(join(base, 'reduce.mjs'))} replay --spec ${quote(file)} ${hostArgs} --repeat 2`;
  const options = {
    orderedIds: spec.orderedIds, dependencyMap, maxRuns, maxSeconds, repeat, signal,
    run: async ({ orderedIds, label, repeat, deadline }) => {
      const run = await runSubset({ ...driverConfig, deadline }, orderedIds, label, repeat);
      const screenshots = run.checks.flatMap(({ path }) => path ? [path] : []).concat(run.error?.screenshot ?? []);
      return { ...run, screenshots };
    },
    onProgress: (state) => writeJson(reportFile, { ...report, ...state }),
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const result = await (mode === 'reduce' ? reduce : replay)(options);
    if (mode === 'reduce' && result.candidate) {
      writeJson(finalFile, snapshotFor(inputs, folder, result.candidate));
      report.finalSpec = basename(finalFile);
      report.replayCommand = replayCommand(finalFile);
    } else if (mode === 'replay') {
      report.replayCommand = replayCommand(inputFile);
    }
    writeJson(reportFile, { ...report, ...result });
    for (const run of result.runs) {
      console.log(JSON.stringify({ label: run.label, repeat: run.repeat, orderedIds: run.orderedIds,
        actualOrder: run.install?.actualOrder, status: run.status, outcome: run.outcome, fingerprint: run.fingerprint ?? null,
        error: run.error, cleanup: run.cleanup, screenshots: run.screenshots }));
    }
    console.log(JSON.stringify({ report: reportFile, verdict: result.verdict, stopReason: result.stopReason,
      exitCode: result.exitCode, replayCommand: report.replayCommand }));
    return result.exitCode;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

if (import.meta.main) {
  try { process.exitCode = await main(); }
  catch (error) { console.error(scrub(error.message)); process.exitCode = 2; }
}
