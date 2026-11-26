import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const base = realpathSync(dirname(fileURLToPath(import.meta.url)));
const [dshPath, mode = 'normal', ...extra] = process.argv.slice(2);
if (!dshPath || extra.length || !['normal', 'startup-failure', 'cancel-after-ready'].includes(mode)) {
  console.error('Usage: node web-smoke.mjs <installed-dsh-dir> [normal|startup-failure|cancel-after-ready]');
  process.exit(2);
}

const install = realpathSync(dshPath);
const manifest = JSON.parse(readFileSync(join(install, 'package.json'), 'utf8'));
assert.equal(manifest.name, '@deepseek-ai/dsh');
assert.equal(manifest.version, '0.2.1-rc.5');
const dshBin = join(install, manifest.bin.dsh);
const profileDir = 'combo-stage1';
const reportDir = realpathSync(join(base, 'evidence'));
assert.equal(dirname(reportDir), base);
const stem = `web-${mode}-${Date.now()}-${process.pid}`;
const stages = [];
const controller = new AbortController();
const stop = () => controller.abort(new Error('cancelled by SIGINT or SIGTERM'));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);

function record(stage, details) {
  const row = { stage, ...details };
  stages.push(row);
  console.log(JSON.stringify(row));
}

function scrub(value) {
  return String(value).replace(/(?:https?|wss?):\/\/[^\s<>"'`]+/g, (text) => {
    try { return new URL(text).origin; } catch { return '<url withheld>'; }
  }).replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').slice(0, 1800);
}

function readLog(path) {
  if (!existsSync(path)) return '';
  if (statSync(path).size > 1024 * 1024) throw new Error('host output exceeded 1 MiB');
  return readFileSync(path, 'utf8');
}

function startNode(args, log, cwd, env, ipc = false) {
  const fd = openSync(log, 'wx');
  try {
    const child = spawn(process.execPath, args, {
      cwd, env, windowsHide: true, shell: false,
      stdio: ['ignore', fd, fd, ...(ipc ? ['ipc'] : [])],
    });
    const task = { child, result: null };
    task.done = new Promise((done) => {
      const finish = (result) => { task.result ??= result; done(task.result); };
      child.on('error', (error) => finish({ error: scrub(error.message) }));
      child.once('exit', (code, signal) => finish({ code, signal }));
    });
    return task;
  } finally { closeSync(fd); }
}

async function waitExit(task, ms) {
  const timer = new AbortController();
  try {
    return await Promise.race([task.done, delay(ms, null, { signal: timer.signal })]);
  } finally { timer.abort(); }
}

function pidGone(pid) {
  if (!pid) return null;
  try { process.kill(pid, 0); return false; }
  catch (error) { if (error.code === 'ESRCH') return true; throw error; }
}

function connectStatus(port) {
  return new Promise((done) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = (result) => { socket.destroy(); done(result); };
    socket.once('connect', () => finish('connected'));
    socket.once('error', (error) => finish(error.code));
    socket.setTimeout(1000, () => finish('timeout'));
  });
}

async function getReceipt(task, path) {
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    controller.signal.throwIfAborted();
    if (task.result) return null;
    const line = readLog(path).match(/^dsh web: (http:\/\/[^\s]+)\r?\n/m);
    if (line) {
      const url = new URL(line[1]);
      assert(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port &&
        url.port !== '3080' && !url.username && !url.password, 'Unexpected test host origin');
      return url;
    }
    await delay(75, undefined, { signal: controller.signal });
  }
  throw new Error('timed out waiting for DSH startup receipt (35s)');
}

const root = mkdtempSync(join(base, 'run-'));
const home = join(root, 'dsh-home');
const cwd = join(root, 'workspace');
const temp = join(root, 'tmp');
const isolatedHome = join(root, 'user');
const appdata = join(root, 'appdata');
const localappdata = join(root, 'localappdata');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(key)));
Object.assign(env, {
  DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', HOME: isolatedHome, USERPROFILE: isolatedHome,
  APPDATA: appdata, LOCALAPPDATA: localappdata, TEMP: temp, TMP: temp, TMPDIR: temp,
});
const initLog = join(root, 'init.log');
const bootLog = join(root, 'host.log');
let init, host, server, browser, browserPid, browserPort, page, port;
let stage = 'prepare';
let outcome = 'failed';
let exitCode = 1;
let authUrl;
const pageErrors = [];

try {
  for (const dir of [home, cwd, temp, isolatedHome, appdata, localappdata]) mkdirSync(dir);
  process.env.PLAYWRIGHT_BROWSERS_PATH = join(base, 'runtime', 'browsers');
  for (const key of ['TMP', 'TEMP', 'TMPDIR']) process.env[key] = temp;
  const require = createRequire(import.meta.url);
  const { chromium } = require('./runtime/deps/node_modules/playwright');
  const playwrightVersion = require('./runtime/deps/node_modules/playwright/package.json').version;
  assert.equal(playwrightVersion, '1.62.1');
  const executablePath = realpathSync(chromium.executablePath());
  assert(relative(process.env.PLAYWRIGHT_BROWSERS_PATH, executablePath).startsWith('chromium-1234'));
  record('prepare', { mode, root, home, cwd, dsh: manifest.version, node: process.version, playwright: playwrightVersion });

  stage = 'profile-init';
  const initArgs = ['--profile', profileDir, '--from-default-profile', 'web', '--dump-config'];
  init = startNode([dshBin, ...initArgs], initLog, cwd, env);
  record('command', { program: process.execPath, script: dshBin, args: initArgs, pid: init.child.pid });
  const initResult = await waitExit(init, 25_000);
  assert.equal(initResult?.code, 0, scrub(initResult ? readLog(initLog).slice(-1200) || JSON.stringify(initResult) : 'profile init timed out (25s)'));
  const profile = JSON.parse(readFileSync(join(home, 'profiles', profileDir, 'package.json'), 'utf8'));
  const bundles = profile.dsh?.bundles ?? [];
  assert.deepEqual(bundles, []);
  record(stage, { ...initResult, thirdPartyBundles: bundles, dumpBytes: statSync(initLog).size });
  controller.signal.throwIfAborted();

  stage = 'startup';
  const bootArgs = ['--profile', profileDir, '--no-open', '--host', '127.0.0.1', '--port', mode === 'startup-failure' ? 'invalid' : '0'];
  const preload = join(base, 'shutdown-bridge.cjs');
  host = startNode(['--require', preload, dshBin, ...bootArgs], bootLog, cwd, env, true);
  record('command', { program: process.execPath, nodeArgs: ['--require', preload], script: dshBin, args: bootArgs, pid: host.child.pid });
  authUrl = await getReceipt(host, bootLog);
  if (mode === 'startup-failure') {
    const detail = readLog(bootLog).split(/\r?\n/).find((line) => line.includes('--port must be a number'));
    assert(!authUrl && host.result?.code === 1 && detail, 'Did not observe expected rejection of invalid port');
    record(stage, { status: 'failed', ...host.result, detail: scrub(detail), origin: null });
    outcome = 'startup-failed';
  } else {
    assert(authUrl, scrub(readLog(bootLog).slice(-1500) || `DSH exited before startup: ${JSON.stringify(host.result)}`));
    port = Number(authUrl.port);
    record(stage, { status: 'ready', origin: authUrl.origin, pid: host.child.pid });

    stage = 'chromium';
    server = await chromium.launchServer({
      executablePath, headless: true, timeout: 20_000, host: '127.0.0.1', env,
      handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      args: ['--no-proxy-server', '--disable-background-networking'],
    });
    browserPid = server.process().pid;
    const endpoint = new URL(server.wsEndpoint());
    assert.equal(endpoint.hostname, '127.0.0.1');
    browserPort = Number(endpoint.port);
    browser = await chromium.connect(endpoint.href, { timeout: 10_000 });
    record(stage, { version: browser.version(), pid: browserPid, port: browserPort, executablePath });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-US', colorScheme: 'light', serviceWorkers: 'block' });
    const allowed = (url) => new URL(url).origin === authUrl.origin;
    await context.route('**/*', (route) => allowed(route.request().url()) ? route.continue() : route.abort());
    await context.routeWebSocket('**/*', (ws) => {
      if (ws.url().replace(/^ws:/, 'http:').startsWith(`${authUrl.origin}/`)) ws.connectToServer();
      else ws.close();
    });
    page = await context.newPage();
    page.on('pageerror', (error) => { if (pageErrors.length < 10) pageErrors.push(scrub(error.message)); });
    controller.signal.throwIfAborted();

    stage = 'http';
    const response = await page.goto(authUrl.href, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    assert(response?.ok() && allowed(page.url()), `unexpected document HTTP status: ${response?.status()}`);
    const contentType = response.headers()['content-type'];
    assert(contentType?.includes('text/html'));
    record(stage, { status: response.status(), contentType, origin: authUrl.origin });

    stage = 'browser-ready';
    const newSession = page.getByText('New Session', { exact: true });
    await newSession.waitFor({ state: 'visible', timeout: 20_000 });
    const emptySessions = page.getByText('No sessions yet', { exact: true });
    await emptySessions.waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(await page.title(), 'DeepSeek Harness');
    assert(await page.evaluate(() => Boolean(window.__DSH_BOOT__)), 'missing DSH boot data');
    assert.equal(pageErrors.length, 0, pageErrors.join('; '));
    controller.signal.throwIfAborted();
    const controls = await page.locator('#root button:visible, #root [role="button"]:visible').count();
    const screenshot = `${stem}.png`;
    await page.screenshot({ path: join(reportDir, screenshot), timeout: 10_000 });
    record(stage, { title: await page.title(), visibleText: ['New Session', 'No sessions yet'], visibleControls: controls, pageErrors, screenshot });
    stage = 'cancellation';
    if (mode === 'cancel-after-ready') process.emit('SIGINT');
    controller.signal.throwIfAborted();
    outcome = 'passed';
    exitCode = 0;
  }
} catch (error) {
  if (controller.signal.aborted) { outcome = 'cancelled'; exitCode = 130; }
  record(stage, { status: outcome, detail: scrub(error.message), pageErrors });
} finally {
  const cleanup = { status: 'passed', hostExit: null, browserPid, hostPid: host?.child.pid, forced: false, errors: [] };
  const cleanupStep = async (fn) => {
    try { await fn(); } catch (error) { cleanup.errors.push(scrub(error.message)); }
  };
  await cleanupStep(async () => {
    if (!server) return;
    try { await Promise.race([server.close(), delay(7_000, 'timeout', { ref: false }).then(() => { throw new Error('Chromium close timeout'); })]); }
    catch (error) { cleanup.forced = true; await server.kill(); throw error; }
  });
  await cleanupStep(async () => {
    if (init && !init.result) {
      cleanup.forced = true;
      init.child.kill();
      assert(await waitExit(init, 4000), 'init process did not exit');
    }
    if (!host) return;
    if (!host.result && host.child.connected) host.child.send({ type: 'stop' }, (error) => {
      if (error && !host.result) cleanup.errors.push(scrub(error.message));
    });
    cleanup.hostExit = host.result ?? await waitExit(host, 8000);
    if (!cleanup.hostExit) {
      cleanup.forced = true;
      host.child.kill();
      cleanup.hostExit = await waitExit(host, 4000);
    }
    assert(cleanup.hostExit, 'host process did not exit');
    if (port) assert.equal(cleanup.hostExit.code, 0, 'host did not close with exit 0');
  });
  await cleanupStep(async () => {
    cleanup.browserExited = pidGone(browserPid);
    cleanup.hostExited = pidGone(host?.child.pid);
    cleanup.initExited = pidGone(init?.child.pid);
    cleanup.port = port ?? null;
    cleanup.portResult = port ? await connectStatus(port) : 'not announced';
    assert(![cleanup.browserExited, cleanup.hostExited, cleanup.initExited].includes(false), 'an owned process is still running');
    cleanup.browserPort = browserPort ?? null;
    cleanup.browserPortResult = browserPort ? await connectStatus(browserPort) : 'not opened';
    if (port) assert.equal(cleanup.portResult, 'ECONNREFUSED');
    if (browserPort) assert.equal(cleanup.browserPortResult, 'ECONNREFUSED');
  });
  await cleanupStep(() => {
    assert.equal(dirname(realpathSync(root)), base);
    assert(basename(root).startsWith('run-'));
    rmSync(root, { recursive: true, maxRetries: 4, retryDelay: 125 });
  });
  cleanup.tempRemoved = !existsSync(root);
  if (cleanup.forced || cleanup.errors.length || !cleanup.tempRemoved) {
    cleanup.status = 'failed';
    exitCode = 1;
  }
  record('cleanup', cleanup);
  record('result', { outcome, exitCode });
  writeFileSync(join(reportDir, `${stem}.json`), `${JSON.stringify({ schema: 'dsh-combo-stage1/v1', mode, outcome, exitCode, stages }, null, 2)}\n`, { flag: 'wx' });
  for (const signal of ['SIGINT', 'SIGTERM']) process.removeListener(signal, stop);
  process.exitCode = exitCode;
}
