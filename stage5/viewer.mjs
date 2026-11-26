import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createConnection } from 'node:net';
import { release } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { selectOwnedProcesses, snapshotProcesses } from '../stage2/process-ownership.mjs';
import { integrity, isWithin, readJson, sha256 } from '../stage2/protocol.mjs';
import { loadNativePnpm } from '../stage4/prepare-host.mjs';
import { baseline, browserVersion, readBrowserInputs, readWebInputs } from './web-inputs.mjs';
import { checkAnonymous, observeImages, openSettings, verifySettings } from './test/settings-browser.mjs';
import { closeDuringRun, verifyClosedRun, verifyRuns } from './test/run-browser.mjs';

const base = realpathSync(dirname(fileURLToPath(import.meta.url)));
const workspace = dirname(base);
const require = createRequire(import.meta.url);
const profile = 'combo-stage5';
const plugin = 'dsh-combolab';
const version = '0.2.2';
const dshVersion = baseline;
const archiveName = `${plugin}-${version}.tgz`;
const archiveDigest = '8a1fb5759cc29ca9b41ac50a7abd4b0b83a68e72635f13bd1c72d6d4998a9186';
const evidenceInputs = ['acceptance-02', 'blocked-plus-ylejrs', 'acceptance-01'];

function fixedPath(...parts) {
  const path = join(...parts);
  assert.equal(realpathSync(path), path, 'required local input redirects outside its fixed path');
  return path;
}
const safeDiagnostic = (text) => String(text).split(/\r?\nCall log:/, 1)[0]
  .replace(/^.*(?:cookie|authorization|x-api-key):[^\r\n]*$/gim, '[credential header withheld]')
  .replace(/(?:https?|wss?):\/\/[^\s)"'<>]+/g, '[URL withheld]').slice(-2400);
const logTail = (file) => existsSync(file) ? readFileSync(file, 'utf8').slice(-16_000) : '';
const historyHashes = () => Object.fromEntries(evidenceInputs.map((id) =>
  [id, sha256(readFileSync(fixedPath(workspace, 'stage4', 'evidence', id, 'result.json')))]));

function startTask(name, args, root, cwd, env, tasks, ipc = false) {
  const log = join(root, `${name}.log`);
  const fd = openSync(log, 'wx');
  try {
    const child = spawn(process.execPath, ['--require', join(root, 'owned.cjs'), ...args], {
      cwd, env, windowsHide: true, shell: false, stdio: ['ignore', fd, fd, ...(ipc ? ['ipc'] : [])],
    });
    const task = { name, child, log, exit: null };
    task.done = new Promise((resolve) => {
      const finish = (exit) => { task.exit = exit; resolve(exit); };
      child.once('error', (error) => finish({ error: error.code ?? error.name }));
      child.once('exit', (code, signal) => finish({ code, signal }));
    });
    tasks.push(task);
    return task;
  } finally { closeSync(fd); }
}

async function waitFor(promise, ms, signal, timeoutValue) {
  const timer = new AbortController();
  try {
    return await Promise.race([promise, delay(ms, timeoutValue, {
      signal: signal ? AbortSignal.any([signal, timer.signal]) : timer.signal,
    })]);
  } finally { timer.abort(); }
}

function readWebReceipt(task) {
  const line = /^dsh web: (http:\/\/[^\s]+)\r?\n/m.exec(logTail(task.log));
  if (!line) return null;
  const url = new URL(line[1]);
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1' && Number(url.port) > 0 &&
    url.port !== '3080' && !url.username && !url.password, 'unexpected viewer origin');
  return url;
}
async function waitForWeb(task, signal) {
  const until = performance.now() + 90_000;
  while (performance.now() < until) {
    signal.throwIfAborted();
    const url = readWebReceipt(task);
    if (url) return url;
    assert(!task.exit, `viewer exited before readiness: ${safeDiagnostic(logTail(task.log))}`);
    await delay(75, undefined, { signal });
  }
  throw new Error('no Web startup receipt within 90 seconds');
}
function readBrowserReceipt(receipt, hostPort) {
  assert(receipt?.type === 'ready' && Number.isSafeInteger(receipt.pid) && receipt.pid > 0, 'missing browser startup receipt');
  const endpoint = new URL(receipt.endpoint);
  assert(endpoint.protocol === 'ws:' && endpoint.hostname === '127.0.0.1' && Number(endpoint.port) > 0 &&
    !endpoint.username && !endpoint.password && endpoint.port !== '3080' && Number(endpoint.port) !== hostPort, 'unexpected browser endpoint');
  return { pid: receipt.pid, endpoint };
}
function closedPort(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = (result) => { socket.destroy(); resolve(result); };
    socket.once('connect', () => finish('connected'));
    socket.once('error', (error) => finish(error.code));
    socket.setTimeout(1000, () => finish('timeout'));
  });
}
function isolatedEnvironment(root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(name)));
  const system = env.SystemRoot ?? env.SYSTEMROOT ?? env.WINDIR;
  assert(system, 'Windows system root unavailable');
  const dirs = Object.fromEntries(['dsh-home', 'home', 'appdata', 'localappdata', 'temp', 'workspace', 'store'].map((key) => {
    const path = join(root, key);
    mkdirSync(path);
    return [key, path];
  }));
  return { dirs, env: { ...env, PATH: [dirname(process.execPath), join(system, 'System32'), system].join(delimiter),
    DSH_HOME: dirs['dsh-home'], HOME: dirs.home, USERPROFILE: dirs.home, APPDATA: dirs.appdata, LOCALAPPDATA: dirs.localappdata,
    TMP: dirs.temp, TEMP: dirs.temp, TMPDIR: dirs.temp, XDG_CACHE_HOME: dirs.temp, XDG_CONFIG_HOME: dirs.home,
    XDG_DATA_HOME: dirs.appdata, COMBOLAB_STAGE5_WORKSPACE: workspace, DSH_TELEMETRY_DISABLED: '1', CI: 'true',
    npm_config_userconfig: join(root, 'npmrc-user'), npm_config_globalconfig: join(root, 'npmrc-global'),
    npm_config_offline: 'true', npm_config_update_notifier: 'false', npm_config_manage_package_manager_versions: 'false',
  } };
}

async function main(mode, options) {
  const evidence = join(base, 'evidence');
  mkdirSync(evidence, { recursive: true });
  const folder = mkdtempSync(join(fixedPath(evidence), 'viewer-'));
  const verify = mode !== '--open';
  const rejectStartup = mode === '--verify-startup-failure';
  const verifyClose = mode === '--verify-close-during-run';
  const result = { schema: 'dsh-combolab-stage5-viewer/v1', mode, status: 'infrastructure-error',
    reports: {}, httpProbes: {}, commands: [], pageErrors: [], matrixRuns: [] };
  const tasks = [];
  const abort = new AbortController();
  const { signal } = abort;
  const cancel = () => abort.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  let phase = 'preflight';
  let root, env, cwd, host, worker, chromium, context, page, auth, rawBrowserReceipt, browserReceipt, closingRun;
  try {
    assert(process.platform === 'win32' && process.arch === 'x64' && process.versions.node === '24.20.0',
      'this viewer requires Windows x64 and Node 24.20.0');
    const selectedHost = options['host-inputs'] ? readWebInputs(workspace, options['host-inputs']) : (() => {
      const dshDir = fixedPath(workspace, '.dsh-host', 'node_modules', '@deepseek-ai', 'dsh');
      const dsh = readJson(fixedPath(dshDir, 'package.json'));
      assert.equal(dsh.name, '@deepseek-ai/dsh');
      assert.equal(dsh.version, dshVersion);
      const dshBin = fixedPath(dshDir, 'lib', 'bin.js');
      assert.equal(dsh.bin.dsh, 'lib/bin.js');
      const yamlPath = createRequire(dshBin).resolve('js-yaml');
      assert(isWithin(fixedPath(workspace, '.dsh-host', 'node_modules'), realpathSync(yamlPath)), 'YAML parser is not local');
      return { dshBin, dshVersion, yaml: require(yamlPath), pnpm: loadNativePnpm(fixedPath(workspace, '.dsh-host', 'tooling')) };
    })();
    const { dshBin, dshVersion: activeVersion, yaml, pnpm } = selectedHost;
    const selectedBrowser = options['browser-inputs'] ? readBrowserInputs(workspace, options['browser-inputs']) : (() => {
      const runtime = fixedPath(workspace, 'stage1', 'runtime');
      const deps = fixedPath(runtime, 'deps', 'node_modules');
      const playwright = fixedPath(deps, 'playwright');
      for (const dir of [playwright, fixedPath(deps, 'playwright-core')]) {
        assert.equal(readJson(fixedPath(dir, 'package.json')).version, '1.62.1');
      }
      const registry = readJson(fixedPath(deps, 'playwright-core', 'browsers.json'));
      const chrome = registry.browsers.find(({ name }) => name === 'chromium');
      assert.deepEqual([chrome?.revision, chrome?.browserVersion], ['1234', browserVersion]);
      const browserDir = fixedPath(runtime, 'browsers', 'chromium-1234');
      fixedPath(browserDir, 'INSTALLATION_COMPLETE');
      fixedPath(browserDir, 'chrome-win64', 'chrome.dll');
      const playwrightEntry = fixedPath(playwright, 'index.js');
      return { ...require(playwrightEntry), playwrightEntry, executablePath: fixedPath(browserDir, 'chrome-win64', 'chrome.exe') };
    })();
    const { executablePath: executable, playwrightEntry } = selectedBrowser;
    ({ chromium } = selectedBrowser);
    const archive = readFileSync(fixedPath(base, archiveName));
    assert.equal(sha256(archive), archiveDigest, 'local ComboLab tarball SHA-256 mismatch');
    result.inputReports = historyHashes();
    result.environment = { dsh: activeVersion, pnpm: pnpm.version, node: process.versions.node, windows: release(),
      arch: process.arch, playwright: '1.62.1', chromiumRevision: '1234', archiveSha256: archiveDigest, viewport: '1440x900', locale: 'en-US', theme: 'light',
      hostLockSha256: selectedHost.lockSha256, browserLockSha256: selectedBrowser.lockSha256 };

    phase = 'profile-init';
    root = mkdtempSync(join(base, 'run-'));
    result.root = root;
    const setup = isolatedEnvironment(root);
    ({ env } = setup);
    cwd = setup.dirs.workspace;
    writeFileSync(join(root, 'owned.cjs'), '', { flag: 'wx' });
    writeFileSync(join(root, 'web-inputs.json'), JSON.stringify({ host: options['host-inputs'], browser: options['browser-inputs'] }), { flag: 'wx' });
    const runsRoot = join(folder, 'runs');
    mkdirSync(runsRoot);
    mkdirSync(join(root, 'trials'));
    const run = (name, args, ipc) => startTask(name, args, root, cwd, env, tasks, ipc);
    const init = run('profile-init', [dshBin, '--profile', profile, '--from-default-profile', 'web', '--dump-config']);
    assert.equal((await waitFor(init.done, 25_000, signal))?.code, 0, `Web profile init failed: ${safeDiagnostic(logTail(init.log))}`);
    const configDir = fixedPath(env.DSH_HOME, 'profiles', profile);
    const manifestFile = fixedPath(configDir, 'package.json');
    const original = readJson(manifestFile);
    assert.deepEqual(original.dependencies ?? {}, {});
    const baseBundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'];
    assert.deepEqual(original.dsh?.profile?.bundles, baseBundles);

    phase = 'offline-plugin-install';
    writeFileSync(join(cwd, archiveName), archive, { flag: 'wx' });
    const install = run('plugin-install', [fixedPath(workspace, 'stage4', 'plugin-cli.mjs'), dshBin, pnpm.executable,
      'plugin', '--profile', profile, 'add', `file:./${archiveName}`, '--offline', '--ignore-scripts', `--store-dir=${setup.dirs.store}`]);
    assert.equal((await waitFor(install.done, 45_000, signal))?.code, 0, `offline install failed: ${safeDiagnostic(logTail(install.log))}`);
    assert.match(logTail(install.log), /using pnpm v12\.4\.2\b/);
    const current = readJson(manifestFile);
    assert.deepEqual(current.dsh?.profile?.bundles, [...baseBundles, plugin]);
    const pluginManifestPath = realpathSync(join(configDir, 'node_modules', plugin, 'package.json'));
    assert(isWithin(configDir, pluginManifestPath), 'installed ComboLab resolved outside the viewer profile');
    const installed = readJson(pluginManifestPath);
    assert.equal(installed.name, plugin);
    assert.equal(installed.version, version);
    assert.deepEqual(installed.dependencies ?? {}, {});
    const lockBytes = readFileSync(fixedPath(configDir, 'pnpm-lock.yaml'));
    const lock = yaml.load(lockBytes.toString('utf8'));
    const direct = lock.importers?.['.']?.dependencies;
    assert.deepEqual(Object.keys(direct ?? {}), [plugin]);
    assert.equal(Object.keys(lock.packages ?? {}).length, 1);
    assert.equal(lock.packages?.[`${plugin}@${direct[plugin].version}`]?.resolution?.integrity, integrity(archive));
    result.installed = { profile, bundle: `${plugin}@${version}`, pnpm: pnpm.version, lockSha256: sha256(lockBytes), offline: true };

    phase = 'viewer-startup';
    host = startTask('viewer-host', ['--require', fixedPath(workspace, 'stage1', 'shutdown-bridge.cjs'), '--require', fixedPath(base, 'offline.cjs'),
      dshBin, '--profile', profile, '--no-open', '--host', '127.0.0.1', '--port', '0'], root, cwd, {
      ...env, COMBOLAB_STAGE5_ROOT: root, COMBOLAB_STAGE5_RUNS: runsRoot,
      COMBOLAB_STAGE5_MODE: rejectStartup ? 'verify-invalid-port' : 'normal',
    }, tasks, true);
    auth = await waitForWeb(host, signal);
    result.viewer = { origin: auth.origin, pid: host.child.pid };

    phase = 'browser-startup';
    worker = run('viewer-browser', [fixedPath(base, 'viewer-browser.cjs'), playwrightEntry, executable, mode], true);
    const ready = new Promise((resolve) => {
      worker.child.on('message', (message) => {
        if (message?.type === 'ready') { rawBrowserReceipt = message; resolve(message); }
      });
    });
    await waitFor(Promise.race([ready, worker.done]), 23_000, signal);
    browserReceipt = readBrowserReceipt(rawBrowserReceipt, Number(auth.port));
    const browser = await chromium.connect(browserReceipt.endpoint.href, { timeout: 10_000 });
    assert.equal(browser.version(), browserVersion);
    result.browser = { version: browser.version(), pid: browserReceipt.pid, port: Number(browserReceipt.endpoint.port) };
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', colorScheme: 'light', serviceWorkers: 'block' });
    await context.route('**/*', (route) => new URL(route.request().url()).origin === auth.origin ? route.continue() : route.abort());
    const wsOrigin = auth.origin.replace(/^http:/, 'ws:');
    await context.routeWebSocket('**/*', (socket) => new URL(socket.url()).origin === wsOrigin ? socket.connectToServer() : socket.close());

    phase = 'web-settings';
    if (verify) Object.assign(result.httpProbes, { anonymous: await checkAnonymous(context, auth.origin) });
    page = await context.newPage();
    page.on('pageerror', (error) => { if (result.pageErrors.length < 10) result.pageErrors.push(safeDiagnostic(error.message)); });
    const images = observeImages(page, auth.origin);
    const response = await page.goto(auth.href, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    const landed = new URL(page.url());
    assert(response?.ok() && landed.origin === auth.origin && !landed.search && response.headers()['content-type']?.includes('text/html'));
    assert.equal(await page.title(), 'DeepSeek Harness');
    assert(await page.evaluate(() => Boolean(window.__DSH_BOOT__)), 'DSH boot payload is missing');
    const dialog = await openSettings(page);
    result.viewer.settings = 'ComboLab';
    if (verifyClose) {
      phase = 'close-during-run';
      closingRun = await closeDuringRun({ page, dialog, origin: auth.origin, root, signal });
      assert.deepEqual(result.pageErrors, []);
    } else if (verify) {
      const inputs = { page, dialog, images, context, origin: auth.origin, folder, workspace, checks: result, signal };
      // On the failure pass, exercise all historical choices after the actual startup rejection.
      const verifyWithin = async (operation, limit) => {
        const finished = await waitFor(operation.then(() => true), limit, signal, false);
        assert(finished, `verification timed out in ${phase}`);
      };
      if (!rejectStartup) await verifyWithin(verifySettings(inputs), 100_000);
      phase = rejectStartup ? 'startup-fallback' : 'web-run-cases';
      await verifyWithin(verifyRuns({ ...inputs, root, rejectStartup }), rejectStartup ? 95_000 : 940_000);
      if (rejectStartup) await verifyWithin(verifySettings(inputs), 100_000);
      assert.deepEqual(result.pageErrors, []);
    } else {
      console.log('ComboLab opened in its isolated Chromium window. Close the window or press Ctrl+C to exit.');
      const closed = page.waitForEvent('close', { timeout: 0 });
      if (options['verify-open-close']) {
        await page.screenshot({ path: join(folder, 'open-settings.png'), timeout: 5000 });
        await page.close();
      }
      await Promise.race([closed, worker.done, delay(24 * 60 * 60 * 1000, undefined, { signal, ref: false })]);
    }
    result.status = 'pass';
  } catch (error) {
    result.status = signal.aborted ? 'cancelled' : 'infrastructure-error';
    result.error = { phase, detail: safeDiagnostic(error.message) };
    if (page && !page.isClosed() && !signal.aborted) {
      try { await page.screenshot({ path: join(folder, 'failed-settings.png'), timeout: 2500 }); result.error.screenshot = 'failed-settings.png'; }
      catch { /* Preserve the original failure. */ }
    }
  } finally {
    const cleanup = { errors: [], ports: [], tempRemoved: !root, forced: false };
    result.cleanup = cleanup;
    const guard = async (fn) => { try { await fn(); } catch (error) { cleanup.errors.push(safeDiagnostic(error.message)); } };
    let identities;
    if (cwd) await guard(() => {
      identities = selectOwnedProcesses(snapshotProcesses(root, env, cwd));
      cleanup.observedOwnedProcesses = identities;
    });
    if (context) await guard(async () => {
      const closed = await waitFor(context.close().then(() => true).catch((error) => {
        if (worker?.exit?.code === 0 && mode === '--open') return true;
        throw error;
      }), 5000);
      assert(closed, 'browser context did not close');
    });
    if (host && auth && host.child.connected && !host.exit) await guard(async () => {
      const drained = new Promise((resolve) => {
        const onMessage = (message) => {
          if (message?.type === 'combo-drained') {
            host.child.off('message', onMessage);
            resolve(message);
          }
        };
        host.child.on('message', onMessage);
        host.child.send({ type: 'combo-drain' }, (error) => {
          if (error) { host.child.off('message', onMessage); resolve(null); }
        });
      });
      const reply = await waitFor(Promise.race([drained, host.done.then(() => null)]), 60_000);
      cleanup.runnerDrained = reply?.type === 'combo-drained';
      assert(cleanup.runnerDrained, 'viewer did not confirm CLI drain');
      assert.equal(reply.unsafe, false, 'CLI result or test cleanup could not be verified');
    });
    if (closingRun && cleanup.runnerDrained) {
      try { result.matrixRuns.push(await verifyClosedRun(folder, closingRun)); }
      catch (error) {
        result.status = 'infrastructure-error';
        result.error = { phase, detail: safeDiagnostic(error.message) };
      }
    }
    if (host && !auth) await guard(() => { auth = readWebReceipt(host); });
    if (worker && rawBrowserReceipt && !browserReceipt) await guard(() => { browserReceipt = readBrowserReceipt(rawBrowserReceipt, Number(auth?.port)); });
    for (const task of [...tasks].reverse()) await guard(async () => {
      if (!task.exit && task.child.connected) {
        task.child.send({ type: 'stop' }, () => {});
        await waitFor(task.done, 8000);
      }
      if (!task.exit) {
        cleanup.forced = true;
        task.child.kill();
        await waitFor(task.done, 5000);
      }
      assert(task.exit, `${task.name} did not exit`);
      if (task === worker || task === host) assert.equal(task.exit.code, 0, `${task.name} did not shut down cleanly`);
    });
    result.commands = tasks.map(({ name, child, exit }) => ({ name, pid: child.pid, exit }));
    for (const { kind, port, started } of [
      { kind: 'dsh-http', port: auth?.port, started: !!host },
      { kind: 'playwright-control-ws', port: browserReceipt?.endpoint.port, started: !!worker },
    ]) await guard(async () => {
      const item = { kind, port: port ? Number(port) : null, result: port ? await closedPort(Number(port)) : started ? 'no-receipt' : 'not-started' };
      cleanup.ports.push(item);
      assert(['ECONNREFUSED', 'not-started'].includes(item.result), `${kind} closure not verified`);
    });
    if (cwd) await guard(() => {
      assert(identities, 'missing pre-shutdown process snapshot');
      const after = snapshotProcesses(root, env, cwd);
      cleanup.remainingOwnedPids = selectOwnedProcesses(after, identities).map(({ pid }) => pid);
      assert.equal(cleanup.remainingOwnedPids.length, 0, 'viewer-owned processes remain');
      if (browserReceipt) {
        const current = after.rows.find(({ pid }) => pid === browserReceipt.pid);
        const before = identities.find(({ pid }) => pid === browserReceipt.pid);
        assert(!current || (before && before.created !== current.created), 'Chromium exit could not be verified');
      }
    });
    if (root && !cleanup.errors.length) await guard(() => {
      assert.equal(realpathSync(root), root);
      assert.equal(dirname(root), base);
      assert(/^run-[A-Za-z0-9]{6}$/.test(basename(root)));
      rmSync(root, { recursive: true, maxRetries: 5, retryDelay: 180 });
      cleanup.tempRemoved = !existsSync(root);
      assert(cleanup.tempRemoved, 'viewer temporary root was not removed');
    });
    if (result.inputReports) await guard(() => {
      result.inputReportsUnchanged = JSON.stringify(result.inputReports) === JSON.stringify(historyHashes());
      assert(result.inputReportsUnchanged, 'historical report bytes changed during verification');
    });
    cleanup.status = cleanup.errors.length ? 'unverified' : 'passed';
    if (cleanup.status !== 'passed') result.status = 'infrastructure-error';
    if (signal.aborted && result.status === 'pass') result.status = 'cancelled';
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    result.exitCode = { pass: 0, 'infrastructure-error': 2, cancelled: 130 }[result.status];
    writeFileSync(join(folder, 'viewer-result.json'), `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' });
    console.log(JSON.stringify({ result: join(folder, 'viewer-result.json'), status: result.status, exitCode: result.exitCode,
      checkedReports: Object.keys(result.reports), cleanup: cleanup.status, ports: cleanup.ports, retainedRoot: cleanup.tempRemoved ? undefined : root, error: result.error }));
  }
  return result.exitCode;
}

const [mode = '--verify', ...extra] = process.argv.slice(2);
try {
  assert(['--verify', '--verify-startup-failure', '--verify-close-during-run', '--open'].includes(mode));
  const { values } = parseArgs({ args: extra, options: {
    'host-inputs': { type: 'string' }, 'browser-inputs': { type: 'string' }, 'verify-open-close': { type: 'boolean' },
  } });
  assert(!values['verify-open-close'] || mode === '--open');
  assert.equal(Boolean(values['host-inputs']), Boolean(values['browser-inputs']), 'provide both sealed input directories');
  process.exitCode = await main(mode, values);
} catch (error) {
  console.error('Usage: node stage5/viewer.mjs [--verify|--verify-startup-failure|--verify-close-during-run|--open] [--host-inputs <dir> --browser-inputs <dir>]');
  console.error(safeDiagnostic(error.message));
  process.exitCode = 2;
}
