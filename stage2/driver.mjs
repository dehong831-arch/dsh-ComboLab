import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readJson, replayGroups, sha256 } from './protocol.mjs';
import { selectOwnedProcesses, snapshotProcesses } from './process-ownership.mjs';

const dependencies = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const output = (path) => existsSync(path) ? readFileSync(path, 'utf8').slice(-16000) : '';
export const scrub = (value) => String(value).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
  .replace(/(?:https?|wss?):\/\/[^\s<>"'`]+/g, (s) => { try { return new URL(s).origin; } catch { return '<url withheld>'; } }).slice(-3200);

function isolatedEnv(root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(key)));
  const paths = Object.fromEntries(['dsh-home', 'workspace', 'home', 'appdata', 'localappdata', 'tmp', 'store'].map((key) => [key, join(root, key)]));
  for (const path of Object.values(paths)) mkdirSync(path);
  const { home, appdata, localappdata, tmp } = paths;
  Object.assign(env, { DSH_HOME: paths['dsh-home'], DSH_TELEMETRY_DISABLED: '1', HOME: home,
    USERPROFILE: home, APPDATA: appdata, LOCALAPPDATA: localappdata, TMP: tmp, TEMP: tmp, TMPDIR: tmp,
    XDG_CACHE_HOME: tmp, XDG_CONFIG_HOME: home, XDG_DATA_HOME: appdata, CI: 'true',
    npm_config_userconfig: join(root, 'npmrc-user'), npm_config_globalconfig: join(root, 'npmrc-global'),
    npm_config_offline: 'true', npm_config_update_notifier: 'false', npm_config_manage_package_manager_versions: 'false',
  });
  return { paths, env };
}

function processGone(pid) {
  if (!pid) return null;
  try { process.kill(pid, 0); return false; }
  catch (error) { if (error.code === 'ESRCH') return true; throw error; }
}

function tcp(port) {
  return new Promise((done) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = (result) => { socket.destroy(); done(result); };
    socket.once('connect', () => finish('connected'));
    socket.once('error', (error) => finish(error.code));
    socket.setTimeout(800, () => finish('timeout'));
  });
}

function runBudget(deadline, parentSignal) {
  if (deadline === undefined) {
    return {
      signal: parentSignal,
      check: () => parentSignal.throwIfAborted(),
      timeout: (limit) => limit,
      expired: () => false,
      browserCall: (call) => call(),
      dispose: () => {},
    };
  }
  const timer = new AbortController();
  const reason = new Error('test deadline exceeded');
  const alarm = setTimeout(() => timer.abort(reason), Math.max(0, Math.ceil(deadline - performance.now())));
  const signal = AbortSignal.any([parentSignal, timer.signal]);
  const expired = () => timer.signal.aborted || performance.now() >= deadline;
  const check = () => {
    if (expired()) timer.abort(reason);
    signal.throwIfAborted();
  };
  const timeout = (limit) => {
    check();
    return Math.max(1, Math.min(limit, Math.ceil(deadline - performance.now())));
  };
  const browserCall = async (call) => {
    check();
    let onAbort;
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      // The already-tracked browser server is closed in finally, cancelling any pending calls.
      const result = await Promise.race([Promise.resolve().then(call), aborted]);
      check();
      return result;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  };
  return { signal, check, timeout, expired, browserCall, dispose: () => clearTimeout(alarm) };
}

function stopTree(pid, env, cwd) {
  if (processGone(pid) !== false) return;
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || env.WINDIR || 'C:\\Windows';
  const result = spawnSync(join(systemRoot, 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'],
    { cwd, env, timeout: 5500, stdio: 'ignore', windowsHide: true });
  if (result.status !== 0 && processGone(pid) === false) throw new Error(`taskkill failed for owned PID ${pid}`);
}

function ownedProcesses(root, seeds, env, cwd) {
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || env.WINDIR || 'C:\\Windows';
  const script = `
$ErrorActionPreference = 'Stop'
$ids = [System.Collections.Generic.HashSet[int]]::new()
$env:COMBO_OWNED_PIDS.Split(',') | Where-Object { $_ } | ForEach-Object { [void]$ids.Add([int]$_) }
$rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CommandLine)
$owned = [System.Collections.Generic.HashSet[int]]::new()
do {
  $size = $owned.Count
  foreach ($row in $rows) {
    if ($row.ProcessId -ne $PID -and ($ids.Contains($row.ProcessId) -or $ids.Contains($row.ParentProcessId) -or ($row.CommandLine -and $row.CommandLine.IndexOf($env:COMBO_OWNED_ROOT, [StringComparison]::OrdinalIgnoreCase) -ge 0))) {
      [void]$owned.Add($row.ProcessId)
      [void]$ids.Add($row.ProcessId)
    }
  }
} while ($owned.Count -ne $size)
ConvertTo-Json -InputObject @($owned) -Compress
`;
  const observed = spawnSync(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], {
      cwd, env: { ...env, COMBO_OWNED_ROOT: root, COMBO_OWNED_PIDS: seeds.join(',') },
      encoding: 'utf8', timeout: 6500, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
  assert.equal(observed.status, 0, `process inventory unavailable: ${scrub(observed.error ?? observed.stderr)}`);
  return JSON.parse(observed.stdout.trim());
}

function startNode(args, log, cwd, env, ipc, record) {
  const fd = openSync(log, 'wx');
  try {
    const child = spawn(process.execPath, args, { cwd, env, windowsHide: true, shell: false,
      stdio: ['ignore', fd, fd, ...(ipc ? ['ipc'] : [])] });
    const task = { child, result: null };
    task.done = new Promise((done) => {
      const finish = (result) => { task.result ??= result; done(task.result); };
      child.on('error', (error) => finish({ error: scrub(error.message) }));
      child.once('exit', (code, signal) => finish({ code, signal }));
    });
    record('command', { executable: process.execPath, args, cwd, pid: child.pid });
    return task;
  } finally { closeSync(fd); }
}

async function waitFor(promise, ms, signal) {
  const timer = new AbortController();
  try { return await Promise.race([promise, delay(ms, null, { signal: signal ? AbortSignal.any([signal, timer.signal]) : timer.signal })]); }
  finally { timer.abort(); }
}

function waitExit(task, ms, signal) {
  return waitFor(task.done, ms, signal);
}

function readHostReceipt(file) {
  const match = output(file).match(/^dsh web: (http:\/\/[^\s]+)\r?\n/m);
  if (!match) return null;
  const url = new URL(match[1]);
  assert(url.hostname === '127.0.0.1' && Number(url.port) > 0 && url.port !== '3080' && !url.username && !url.password, 'unexpected DSH origin');
  return url;
}

async function receipt(host, file, signal, waitMs = 35_000) {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const url = readHostReceipt(file);
    if (url) return url;
    if (host.result) throw new Error(`early host exit ${JSON.stringify(host.result)}: ${scrub(output(file))}`);
    await delay(80, undefined, { signal });
  }
  throw new Error(`DSH did not announce readiness: ${scrub(output(file))}`);
}

function verifyInstall({ dir, sources, initial, yaml, observe }) {
  const manifest = readJson(join(dir, 'package.json'));
  const before = initial.dsh?.profile?.bundles ?? [];
  const bundles = manifest.dsh?.profile?.bundles ?? [];
  const bundleEvidence = observe?.(bundles);
  assert.deepEqual(bundles, [...before, ...sources.map((p) => p.name)], 'actual profile bundle order differs from plan');
  const lock = join(dir, 'pnpm-lock.yaml');
  if (!sources.length) {
    assert.deepEqual(manifest.dependencies ?? {}, initial.dependencies ?? {});
    return { bundles, ...bundleEvidence, lockSha256: null, resolved: [] };
  }
  const bytes = readFileSync(lock);
  const parsed = yaml.load(bytes.toString('utf8'));
  const importer = parsed.importers?.['.']?.dependencies ?? {};
  assert.deepEqual(Object.keys(importer).sort(), sources.map((p) => p.name).sort());
  const resolved = sources.map((p) => {
    const installed = readJson(join(dir, 'node_modules', p.name, 'package.json'));
    assert.equal(installed.name, p.name);
    assert.equal(installed.version, p.version);
    assert(dependencies.every((field) => Object.keys(installed[field] ?? {}).length === 0), 'fixture acquired dependencies');
    const key = `${p.name}@${importer[p.name].version}`;
    assert.equal(parsed.packages?.[key]?.resolution?.integrity, p.integrity, `lockfile integrity mismatch: ${p.name}`);
    assert.deepEqual(parsed.snapshots?.[key] ?? {}, {}, `lockfile contains additional dependencies for ${p.name}`);
    return { id: p.id, name: p.name, version: installed.version, sha256: p.sha256, integrity: p.integrity };
  });
  assert.equal(Object.keys(parsed.packages ?? {}).length, sources.length, 'unexpected packages in lockfile');
  return { bundles, ...bundleEvidence, lockSha256: sha256(bytes), resolved };
}

async function observeLayout(page, testIds) {
  return page.evaluate((ids) => ids.flatMap((id) => {
    const element = document.querySelector(`[data-testid="${id}"]`);
    if (!element) return [];
    const style = getComputedStyle(element);
    const { x, y, width, height } = element.getBoundingClientRect();
    const hit = document.elementFromPoint(x + width / 2, y + height / 2);
    return [{ id, visible: width > 0 && height > 0 && style.visibility !== 'hidden',
      position: style.position, zIndex: style.zIndex, rect: { x, y, width, height },
      centerHitsSelf: !!hit && element.contains(hit), centerHitId: hit?.closest('[data-testid]')?.dataset.testid ?? null }];
  }), testIds);
}

async function checkUi({ page, spec, enabled, auth, result, screenshot, budget }) {
  const { check, timeout, browserCall } = budget;
  const outcome = { fingerprint: null };
  const layoutTargets = [...new Set(spec.checks.filter((step) =>
    step.testId && step.requires.every((id) => enabled.includes(id))).map((step) => step.testId))];
  for (const step of spec.checks) {
    check();
    const { id, action, testId } = step;
    const row = { id, action, status: 'skipped' };
    result.checks.push(row);
    if (!step.requires.every((id) => enabled.includes(id))) { row.reason = 'plugin-not-enabled'; continue; }
    if (outcome.fingerprint && action !== 'screenshot') { row.reason = 'earlier-check-failed'; continue; }
    const target = testId ? page.getByTestId(testId) : null;
    try {
      if (action === 'expectVisible') await browserCall(() => target.waitFor({ state: 'visible', timeout: timeout(6000) }));
      if (action === 'expectActionable') await browserCall(() => target.click({ trial: true, timeout: timeout(2000) }));
      if (action === 'click') await browserCall(() => target.click({ timeout: timeout(6000) }));
      if (action === 'navigate') {
        const url = new URL(step.path, auth.origin);
        assert.equal(url.origin, auth.origin);
        const response = await browserCall(() => page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: timeout(12000) }));
        assert(response?.ok() && new URL(page.url()).origin === auth.origin, 'navigation did not reach DSH');
      }
      if (action === 'screenshot') {
        row.layout = await browserCall(() => observeLayout(page, layoutTargets));
        row.path = await screenshot(id);
      }
      row.status = 'pass';
    } catch (error) {
      check();
      if (action === 'screenshot' || page.isClosed()) throw error;
      row.status = 'failed';
      row.detail = scrub(error.message);
      const visible = target ? await browserCall(() => target.isVisible().catch(() => false)) : false;
      let category = error.name === 'TimeoutError' ? 'timeout' : 'assertion-failed';
      if (action === 'expectActionable' && visible && /intercepts pointer events/.test(error.message)) {
        row.hitTest = await browserCall(() => target.evaluate((element) => {
          const r = element.getBoundingClientRect();
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return { hitTarget: !!top && element.contains(top), blocker: top?.closest('[data-testid]')?.dataset.testid ?? null };
        }, undefined, { timeout: timeout(2000) }));
        if (!row.hitTest.hitTarget && row.hitTest.blocker) category = 'pointer-events-intercepted';
      }
      row.visible = visible;
      outcome.fingerprint = { stage: 'ui-checks', checkId: id, category,
        ...(category === 'pointer-events-intercepted' ? { blocker: row.hitTest.blocker } : {}) };
    }
  }
  return outcome;
}

export function runGroup(config, group, repeat) {
  return run(config, replayGroups[group], group, repeat);
}

export function runSubset(config, orderedIds, runLabel, repeat) {
  assert(Array.isArray(orderedIds) && new Set(orderedIds).size === orderedIds.length);
  assert(orderedIds.every((id) => /^[A-Z][A-Z0-9-]{0,31}$/.test(id) && config.sources.some((source) => source.id === id)));
  assert(/^[a-z0-9][a-z0-9_+-]{0,95}$/i.test(runLabel) && Number.isSafeInteger(repeat) && repeat > 0);
  assert(Number.isFinite(config.deadline) && config.signal instanceof AbortSignal && typeof config.checkActivation === 'function');
  assert(typeof config.playwrightEntry === 'string' && config.playwrightEntry.length > 0);
  assert(typeof config.pnpmExecutable === 'string' && config.pnpmExecutable.length > 0);
  return run(config, [...orderedIds], runLabel, repeat, true);
}

async function run(config, enabled, group, repeat, strict = false) {
  const { base, folder, spec, sources, dshBin, chromium, playwrightEntry, executablePath, yaml, signal: parentSignal,
    profile = 'combo-stage2', hostEnv = {}, hostPreload, installGroup, checkGroup, checkActivation, pnpmExecutable,
    pluginCli = join(base, 'plugin-cli.mjs'), browserLauncher = join(base, 'browser-host.cjs'), testInvalidPort = false,
    scratchBase = base, webStartupTimeout } = config;
  const selected = enabled.map((id) => sources.find((p) => p.id === id));
  const started = performance.now();
  assert.equal(realpathSync(scratchBase), scratchBase, 'test scratch directory must not redirect');
  const root = mkdtempSync(join(scratchBase, 'run-'));
  const budget = runBudget(strict ? config.deadline : undefined, parentSignal);
  const { signal, check, timeout, browserCall } = budget;
  const result = { group, repeat, enabled, root, status: 'infrastructure-error', checks: [], stages: [], pageErrors: [], browserEvidence: [] };
  const record = (stage, value) => result.stages.push({ stage, ...value });
  const prefix = `${group.replace('+', 'plus')}-${repeat}`;
  const tasks = [];
  const startup = join(root, 'host.log');
  const browserLog = join(root, 'browser.log');
  let env, cwd, server, browserHost, browserReceipt, browserPid, browserPort, host, hostPort, page, profileManifest;
  let browserPortState = 'not-started';
  let phase = 'prepare';
  const observeBundles = (bundles) => {
    const idsByName = new Map(sources.map(({ id, name }) => [name, id]));
    const actualOrder = Array.isArray(bundles) ? bundles.filter((name) => idsByName.has(name)).map((name) => idsByName.get(name)) : null;
    result.install = { bundles, actualOrder };
    return { actualOrder };
  };
  const screenshot = async (id) => {
    const file = `${prefix}-${id}.png`;
    const path = join(folder, file);
    if (strict) {
      const image = await browserCall(() => page.screenshot({ timeout: timeout(8000) }));
      writeFileSync(path, image);
    } else {
      await page.screenshot({ path, timeout: 8000 });
    }
    return file;
  };
  const readBrowserReceipt = ({ pid, endpoint }) => {
    browserPortState = 'invalid-receipt';
    assert(Number.isSafeInteger(pid) && pid > 0, 'invalid Chromium PID');
    browserPid = pid;
    const ws = new URL(endpoint);
    assert(ws.protocol === 'ws:' && ws.hostname === '127.0.0.1' && Number(ws.port) > 0 && ws.port !== '3080' &&
      Number(ws.port) !== hostPort && !ws.username && !ws.password, 'unexpected Playwright control endpoint');
    browserPort = Number(ws.port);
    return ws.href;
  };
  try {
    if (strict) check();
    const context = isolatedEnv(root);
    env = context.env;
    cwd = context.paths.workspace;
    const rootMarker = join(root, 'owned.cjs');
    if (strict) writeFileSync(rootMarker, '', { flag: 'wx' });
    const ownershipArgs = strict ? ['--require', rootMarker] : [];
    record(phase, { dshHome: env.DSH_HOME, workspace: cwd, store: context.paths.store });
    for (const { id, bytes } of selected) {
      if (strict) check();
      writeFileSync(join(cwd, `${id}.tgz`), bytes, { flag: 'wx' });
    }
    const invoke = async (name, args, limit) => {
      const wait = timeout(limit);
      const file = join(root, `${name}.log`);
      const entry = pnpmExecutable && name.startsWith('install-') ? [pluginCli, dshBin, pnpmExecutable] : [dshBin];
      const task = startNode([...ownershipArgs, ...entry, ...args], file, cwd, env, false, record);
      tasks.push(task);
      const exit = await waitExit(task, wait, signal).catch((error) => {
        if (strict) record(name, { interrupted: true, output: scrub(output(file)) });
        throw error;
      });
      const details = scrub(output(file));
      const install = strict && name.startsWith('install-');
      const pnpmVersion = install ? details.match(/\busing pnpm v([^\s]+)/)?.[1] ?? null : undefined;
      record(name, { ...exit, ...(install ? { pnpmVersion } : {}),
        ...(name !== 'profile-init' || exit?.code !== 0 ? { output: details } : { dumpBytes: Buffer.byteLength(readFileSync(file)) }) });
      assert.equal(exit?.code, 0, `${name} ${exit ? 'failed' : 'timed out'}: ${details}`);
      if (install) assert.equal(pnpmVersion, '12.4.2', `unexpected or unverified pnpm version for ${name}`);
    };
    phase = 'profile-init';
    await invoke(phase, ['--profile', profile, '--from-default-profile', 'web', '--dump-config'], 25000);
    const dir = join(env.DSH_HOME, 'profiles', profile);
    profileManifest = join(dir, 'package.json');
    const initial = readJson(profileManifest);
    phase = 'install';
    const add = (id) => invoke(`install-${id}`, ['plugin', '--profile', profile, 'add', `file:./${id}.tgz`, '--offline', '--ignore-scripts', `--store-dir=${context.paths.store}`], 45000);
    if (installGroup && !strict) {
      result.install = await installGroup({ dir, cwd, sources: selected, initial, yaml, add });
    } else {
      for (const { id } of selected) await add(id);
      result.install = verifyInstall({ dir, sources: selected, initial, yaml, observe: strict ? observeBundles : undefined });
    }
    record(phase, result.install);
    check();

    phase = 'startup';
    const preloads = [...ownershipArgs, '--require', join(base, '..', 'stage1', 'shutdown-bridge.cjs')];
    if (hostPreload) preloads.push('--require', hostPreload);
    host = startNode([...preloads, dshBin, '--profile', profile, '--no-open', '--host', '127.0.0.1', '--port',
      strict && testInvalidPort ? 'invalid' : '0'],
      startup, cwd, strict ? env : { ...env, ...hostEnv }, true, record);
    tasks.push(host);
    const auth = await receipt(host, startup, signal, webStartupTimeout);
    hostPort = Number(auth.port);
    assert(!testInvalidPort, 'the isolated invalid-port fixture unexpectedly started');
    record(phase, { origin: auth.origin, pid: host.child.pid });

    phase = 'chromium';
    const launchTimeout = timeout(20000);
    let endpoint;
    if (strict) {
      // BrowserServer startup can outlive its Playwright timeout. Track the launcher before awaiting its receipt.
      browserHost = startNode([...ownershipArgs, browserLauncher, playwrightEntry, executablePath, String(launchTimeout)],
        browserLog, cwd, env, true, record);
      tasks.push(browserHost);
      browserPortState = 'no-receipt';
      const ready = new Promise((resolve) => {
        browserHost.child.once('message', (message) => {
          if (message?.type === 'ready') browserReceipt = message;
          resolve(browserReceipt);
        });
      });
      const announced = await waitFor(Promise.race([ready, browserHost.done.then(() => null)]), launchTimeout, signal);
      assert(announced, `browser launcher did not announce readiness: ${scrub(output(browserLog))}`);
      endpoint = readBrowserReceipt(announced);
    } else {
      const priorTemp = Object.fromEntries(['TMP', 'TEMP', 'TMPDIR'].map((key) => [key, process.env[key]]));
      for (const key of Object.keys(priorTemp)) process.env[key] = env[key];
      try {
        server = await chromium.launchServer({ executablePath, headless: true, host: '127.0.0.1', timeout: launchTimeout, env,
          handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
          args: ['--no-proxy-server', '--disable-background-networking'] });
      } finally {
        for (const [key, value] of Object.entries(priorTemp)) {
          if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
      }
      browserPid = server.process().pid;
      const ws = new URL(server.wsEndpoint());
      assert.equal(ws.hostname, '127.0.0.1');
      browserPort = Number(ws.port);
      endpoint = ws.href;
    }
    const browser = await browserCall(() => chromium.connect(endpoint, { timeout: timeout(10000) }));
    assert.equal(browser.version(), '151.0.7922.34');
    record(phase, { version: browser.version(), pid: browserPid, controlWsPort: browserPort });
    const ui = await browserCall(() => browser.newContext({ viewport: spec.browser.viewport, locale: spec.browser.locale,
      colorScheme: spec.browser.theme, serviceWorkers: 'block' }));
    await browserCall(() => ui.route('**/*', (route) => new URL(route.request().url()).origin === auth.origin ? route.continue() : route.abort()));
    await browserCall(() => ui.routeWebSocket('**/*', (socket) =>
      socket.url().replace(/^ws:/, 'http:').startsWith(`${auth.origin}/`) ? socket.connectToServer() : socket.close()));
    page = await browserCall(() => ui.newPage());
    page.on('pageerror', (error) => { if (result.pageErrors.length < 10) result.pageErrors.push(scrub(error.message)); });
    const evidence = (kind, text) => { if (result.browserEvidence.length < 20) result.browserEvidence.push({ kind, detail: scrub(text) }); };
    page.on('console', (message) => { if (message.type() === 'error') evidence('console', message.text()); });
    page.on('requestfailed', (request) => evidence('request-failed', `${request.failure()?.errorText}: ${request.url()}`));
    check();

    phase = 'http';
    const response = await browserCall(() => page.goto(auth.href, { waitUntil: 'domcontentloaded', timeout: timeout(20000) }));
    assert(response?.ok() && new URL(page.url()).origin === auth.origin && response.headers()['content-type']?.includes('text/html'));
    record(phase, { status: response.status(), origin: auth.origin });

    phase = 'browser-ready';
    await browserCall(() => page.getByText('New Session', { exact: true }).waitFor({ state: 'visible', timeout: timeout(15000) }));
    await browserCall(() => page.getByText('No sessions yet', { exact: true }).waitFor({ state: 'visible', timeout: timeout(10000) }));
    assert.equal(await browserCall(() => page.title()), 'DeepSeek Harness');
    assert(await browserCall(() => page.evaluate(() => Boolean(window.__DSH_BOOT__))), 'missing DSH boot data');
    record(phase, { title: 'DeepSeek Harness', text: ['New Session', 'No sessions yet'] });

    const checks = { page, spec, enabled, auth, signal, result, screenshot, timeout, budget };
    if (strict) {
      phase = 'activation';
      result.activation = await browserCall(() => checkActivation(checks));
      assert.deepEqual(result.activation.verified, enabled, 'actual Web activation differs from plan');
      record(phase, result.activation);
    }
    phase = 'ui-checks';
    const checked = await (strict ? checkUi : checkGroup ?? checkUi)(checks);
    check();
    result.fingerprint = checked.fingerprint;
    result.status = checked.status ?? (result.fingerprint ? 'failed' : 'pass');
  } catch (error) {
    const unknownReady = !checkGroup && phase === 'browser-ready' && error.name === 'TimeoutError' && !result.pageErrors.length;
    const timedOut = strict && budget.expired() && !parentSignal.aborted;
    result.status = timedOut ? 'timed-out' : signal.aborted ? 'cancelled' : unknownReady ? 'inconclusive' : 'infrastructure-error';
    result.error = { phase: error.phase ?? phase, detail: scrub(timedOut ? 'test deadline exceeded' : error.message) };
    if (strict && phase === 'install' && !result.install) {
      try { observeBundles(readJson(profileManifest).dsh?.profile?.bundles ?? []); } catch { /* keep the original install failure */ }
    }
    if (page && !page.isClosed() && (!strict || (!signal.aborted && !budget.expired()))) {
      try { result.error.screenshot = await screenshot('error'); } catch { /* retain original failure */ }
    }
  } finally {
    const cleanupStarted = performance.now();
    budget.dispose();
    if (strict) result.durationMs = Math.round(cleanupStarted - started);
    const cleanup = { status: 'passed', forced: false, errors: [] };
    const guard = async (fn) => { try { await fn(); } catch (e) { cleanup.errors.push(scrub(e.message)); } };
    const seeds = [...tasks.map(({ child, result }) => !result ? child.pid : null), browserPid].filter(Boolean);
    let observedIdentities;
    await guard(() => {
      if (!env || !cwd) return;
      if (strict) {
        observedIdentities = selectOwnedProcesses(snapshotProcesses(root, env, cwd));
        cleanup.observedOwnedPids = observedIdentities.map(({ pid }) => pid);
        cleanup.observedOwnedProcesses = observedIdentities;
      } else {
        cleanup.observedOwnedPids = ownedProcesses(root, seeds, env, cwd);
      }
    });
    await guard(async () => {
      if (!server) return;
      const closeTimer = new AbortController();
      try {
        await Promise.race([server.close(), delay(7500, undefined, { signal: closeTimer.signal }).then(() => { throw new Error('browser close timed out'); })]);
      } catch (error) {
        cleanup.forced = true;
        stopTree(browserPid, env, cwd);
        throw error;
      } finally { closeTimer.abort(); }
    });
    for (const task of [...tasks].reverse()) await guard(async () => {
      if ((task === host || task === browserHost) && !task.result && task.child.connected) {
        task.child.send({ type: 'stop' }, () => {});
        await waitExit(task, task === browserHost ? 20_000 : 8000);
      }
      if (!task.result) {
        cleanup.forced = true;
        // Node still owns the child handle; never kill a potentially reused raw PID in strict mode.
        if (strict) task.child.kill();
        else stopTree(task.child.pid, env, cwd);
        assert(await waitExit(task, 4500), 'owned process did not exit');
      }
    });
    let hostPortState = host ? 'no-receipt' : 'not-started';
    if (strict && host && !hostPort) await guard(() => {
      try {
        const url = readHostReceipt(startup);
        if (url) hostPort = Number(url.port);
        else if (testInvalidPort && host.result?.code === 1 && /--port must be a number, got "invalid"/.test(output(startup))) {
          hostPortState = 'not-started';
          result.startupRejection = { code: 1, reason: 'invalid-port' };
        }
      } catch (error) {
        hostPortState = 'invalid-receipt';
        throw error;
      }
    });
    if (strict && browserReceipt && !browserPort) await guard(() => readBrowserReceipt(browserReceipt));
    if (browserHost) {
      await guard(() => {
        const tail = scrub(output(browserLog));
        if (tail) result.browserLauncherEvidence = tail;
      });
      // The launcher owns Chromium shutdown. Any verified descendant that
      // remains is reported below; never taskkill a raw Chromium PID here.
    }
    await guard(async () => {
      const candidates = [['dsh-http', hostPort, hostPortState], ['playwright-control-ws', browserPort, browserPortState]];
      cleanup.ports = await Promise.all(candidates.filter(([, port]) => strict || port).map(async ([kind, port, state]) =>
        ({ kind, port: port || null, result: port ? await tcp(port) : state })));
      assert(cleanup.ports.every(({ result }) => result === 'ECONNREFUSED' || result === 'not-started'), 'a test port release could not be verified');
      if (hostPort) assert.equal(host?.result?.code, 0, 'host did not exit cleanly');
      if (strict && browserPort) assert.equal(browserHost?.result?.code, 0, 'browser launcher did not exit cleanly');
    });
    await guard(() => {
      if (strict && env && cwd) {
        const after = snapshotProcesses(root, env, cwd);
        const remaining = selectOwnedProcesses(after, observedIdentities);
        cleanup.remainingOwnedPids = remaining.map(({ pid }) => pid);
        cleanup.remainingOwnedProcesses = remaining;
        const browserIdentity = observedIdentities?.find(({ pid }) => pid === browserPid);
        const currentBrowser = after.rows.find(({ pid }) => pid === browserPid);
        const browserGone = !currentBrowser || (browserIdentity != null && browserIdentity.created !== currentBrowser.created
          && !remaining.some(({ pid }) => pid === browserPid));
        cleanup.pids = [...tasks.map(({ child, result }) => ({ pid: child.pid,
          gone: result?.code != null || result?.signal != null || processGone(child.pid), exit: result })),
          ...(browserPid ? [{ pid: browserPid, gone: browserGone }] : [])];
      } else {
        cleanup.pids = [...tasks.map(({ child, result }) => ({ pid: child.pid, gone: processGone(child.pid), exit: result })),
          ...(browserPid ? [{ pid: browserPid, gone: processGone(browserPid) }] : [])];
        cleanup.remainingOwnedPids = env && cwd ? ownedProcesses(root, [...new Set([...seeds, ...(cleanup.observedOwnedPids ?? [])])], env, cwd) : [];
      }
      assert(cleanup.remainingOwnedPids.length === 0 && !cleanup.pids.some(({ gone }) => gone === false), 'owned process still present');
    });
    if (checkGroup) {
      result.hostEvidence = output(join(root, 'host.log')).split(/\r?\n/)
        .filter((line) => /context-ledger|fish-home|fish-memory|combo-offline|did not activate|startup audit|failed to (?:load|activate)/i.test(line))
        .slice(-24).map(scrub);
    }
    await guard(() => {
      assert.equal(realpathSync(root), root);
      assert.equal(dirname(root), scratchBase);
      if (strict && env && cwd) {
        assert(cleanup.observedOwnedPids && cleanup.remainingOwnedPids && cleanup.pids, 'retained test directory because process cleanup was not verified');
      }
      assert(!cleanup.remainingOwnedPids?.length && !cleanup.pids?.some(({ gone }) => gone === false), 'retained test directory because an owned process is still present');
      rmSync(root, { recursive: true, maxRetries: 5, retryDelay: 180 });
    });
    cleanup.tempRemoved = !existsSync(root);
    if (cleanup.errors.length || (!strict && cleanup.forced) || !cleanup.tempRemoved) cleanup.status = 'failed';
    if (strict) cleanup.durationMs = Math.round(performance.now() - cleanupStarted);
    result.cleanup = cleanup;
  }
  return result;
}
