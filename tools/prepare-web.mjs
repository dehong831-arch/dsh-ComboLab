import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { chromiumSource, downloadChromium } from './browser-download.mjs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = dirname(dirname(fileURLToPath(import.meta.url)));
const registry = 'https://registry.npmjs.org/';
const npm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const exactVersion = /^\d+\.\d+\.\d+(?:-[\da-z.-]+)?$/;
const official = (url) => {
  const source = new URL(url);
  assert(source.origin === new URL(registry).origin && !source.username && !source.password && !source.search && !source.hash);
};

async function prepare(output, kind, version, lockInput, chromiumArchive) {
  assert(process.platform === 'win32' && process.arch === 'x64', 'Windows x64 required');
  assert(['host', 'browser'].includes(kind) && (kind === 'browser' ? !version || version === '1.62.1' : exactVersion.test(version ?? '')));
  const target = resolve(workspace, output);
  const parent = realpathSync(dirname(target));
  assert(parent === dirname(target) && parent.toLowerCase().startsWith(`${workspace.toLowerCase()}\\`), 'choose a new input directory inside a workspace subdirectory');
  assert(!existsSync(target), 'input directory already exists');
  const pinned = lockInput ? readFileSync(resolve(lockInput)) : null;
  mkdirSync(target);
  const logs = join(target, 'preparation');
  const scratch = join(target, 'scratch');
  mkdirSync(logs);
  mkdirSync(scratch);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(SystemRoot|WinDir|SystemDrive|ComSpec|PathExt|Processor_Architecture|Number_Of_Processors|https?_proxy|no_proxy)$/i.test(key)));
  const system = env.SystemRoot ?? env.SYSTEMROOT ?? env.WINDIR;
  assert(system, 'Windows system root unavailable');
  Object.assign(env, { PATH: [dirname(process.execPath), join(system, 'System32'), system].join(delimiter),
    HOME: scratch, USERPROFILE: scratch, APPDATA: scratch, LOCALAPPDATA: scratch, DSH_HOME: join(scratch, 'dsh-home'),
    TEMP: scratch, TMP: scratch, TMPDIR: scratch, CI: 'true', DSH_TELEMETRY_DISABLED: '1',
    PLAYWRIGHT_BROWSERS_PATH: join(target, 'browsers'), PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT: '30000' });
  const report = { kind, node: process.versions.node, commands: [], inputs: [] };
  function execute(name, args, executable = process.execPath) {
    const stdout = join(logs, `${name}.stdout.log`);
    const stderr = join(logs, `${name}.stderr.log`);
    const out = openSync(stdout, 'wx');
    const err = openSync(stderr, 'wx');
    let child;
    try {
      child = spawnSync(executable, args, { cwd: target, env, windowsHide: true, timeout: 420_000, stdio: ['ignore', out, err] });
    } finally { closeSync(out); closeSync(err); }
    report.commands.push({ name, exitCode: child.status, signal: child.signal, error: child.error?.code });
    assert(child.status === 0 && !child.error, `${name}: ${child.error?.code ?? child.status}, see preparation logs`);
    return readFileSync(stdout, 'utf8');
  }
  const pnpmPackage = '@pnpm/exe.win32-x64';
  const dshPackage = '@deepseek-ai/dsh';
  const packages = kind === 'host' ? { [dshPackage]: version, [pnpmPackage]: '12.4.2' } : { playwright: '1.62.1' };
  try {
    const artifacts = join(target, 'artifacts');
    mkdirSync(artifacts);
    const user = join(scratch, 'user.npmrc');
    const global = join(scratch, 'global.npmrc');
    writeFileSync(user, '');
    writeFileSync(global, '');
    const npmRun = (label, args) => execute(label, [npm, `--registry=${registry}`, `--cache=${join(scratch, 'cache')}`,
      `--userconfig=${user}`, `--globalconfig=${global}`, '--global=false', '--strict-ssl=true', '--fetch-retries=1', '--fetch-timeout=45000',
      '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier', ...args]);
    report.npm = npmRun('npm-version', ['--version']).trim();
    const dependencies = {};
    for (const [name, expected] of Object.entries(packages)) {
      const id = name.split('/').at(-1);
      const metadata = JSON.parse(npmRun(`${id}-metadata`, ['view', `${name}@${expected}`, 'version', 'dist', '--json']));
      assert.equal(metadata.version, expected);
      const { tarball: url, integrity } = metadata.dist;
      official(url);
      assert.match(integrity, /^sha512-[\w+/]{86}==$/);
      const [packed] = JSON.parse(npmRun(`${id}-pack`, ['pack', url, '--json', '--pack-destination', artifacts]));
      assert.equal(packed.name, name);
      assert.equal(packed.version, expected);
      const file = `${id}-${expected}.tgz`;
      assert.equal(packed.filename, packed.filename.split(/[\\/]/).at(-1));
      if (packed.filename !== file) renameSync(join(artifacts, packed.filename), join(artifacts, file));
      const bytes = readFileSync(join(artifacts, file));
      assert.equal(`sha512-${createHash('sha512').update(bytes).digest('base64')}`, integrity);
      dependencies[name] = `file:./artifacts/${file}`;
      report.inputs.push({ name, version: expected, file: `artifacts/${file}`, bytes: bytes.length, url, integrity, sha256: digest(join(artifacts, file)) });
    }
    save(join(target, 'package.json'), { name: `combolab-web-${kind}`, version: '1.0.0', private: true, dependencies });
    const lock = join(target, 'package-lock.json');
    if (pinned) writeFileSync(lock, pinned, { flag: 'wx' });
    npmRun('npm-install', pinned ? ['ci'] : ['install', '--package-lock=true']);
    const graph = json(lock).packages;
    assert.deepEqual(graph[''].dependencies, dependencies);
    for (const input of report.inputs) {
      const pkg = graph[`node_modules/${input.name}`];
      assert.equal(pkg.resolved, `file:${input.file}`);
      assert.equal(pkg.integrity, input.integrity);
    }
    for (const [path, pkg] of Object.entries(graph).filter(([path]) => path)) {
      if (!pkg.inBundle && !pkg.resolved?.startsWith('file:')) official(pkg.resolved);
      const manifest = join(target, path, 'package.json');
      if (!existsSync(manifest)) { assert(pkg.optional, `missing required package ${path}`); continue; }
      assert.equal(json(manifest).version, pkg.version, `lock version differs for ${path}`);
    }
    report.lockSha256 = digest(lock);
    if (kind === 'host') {
      const dshDir = join(target, 'node_modules', dshPackage);
      const bin = json(join(dshDir, 'package.json')).bin.dsh;
      assert.equal(execute('dsh-version', [join(dshDir, bin), '--version']).trim(), version);
      assert.equal(execute('pnpm-version', ['--version'], join(target, 'node_modules', pnpmPackage, 'pnpm.exe')).trim(), '12.4.2');
      execute('dsh-help', [join(dshDir, bin), '--help']);
      execute('plugin-help', [join(dshDir, bin), 'plugin', '--help']);
    } else {
      const playwright = join(target, 'node_modules', 'playwright', 'cli.js');
      assert.equal(execute('playwright-version', [playwright, '--version']).trim(), 'Version 1.62.1');
      const chromiumDir = join(target, 'browsers', 'chromium-1234');
      const zip = join(artifacts, 'chrome-win64.zip');
      const expected = '045621e45a9dd27002c7fc1d8e10fe9f5f71f4cadbf44ec6f397f56f0179725c';
      let download;
      if (chromiumArchive) {
        const source = realpathSync(resolve(chromiumArchive));
        assert(source.toLowerCase().startsWith(`${workspace.toLowerCase()}\\`));
        assert.equal(digest(source), expected);
        copyFileSync(source, zip);
        download = { source: 'sealed-local-archive', sha256: digest(zip) };
      } else {
        download = await downloadChromium(zip);
      }
      assert.equal(download.sha256, expected);
      mkdirSync(chromiumDir, { recursive: true });
      execute('chromium-extract', ['-xf', zip, '-C', chromiumDir], join(system, 'System32', 'tar.exe'));
      const chrome = join(chromiumDir, 'chrome-win64', 'chrome.exe');
      writeFileSync(join(chromiumDir, 'INSTALLATION_COMPLETE'), '', { flag: 'wx' });
      report.chromium = { revision: '1234', version: '151.0.7922.34', url: chromiumSource,
        archive: 'artifacts/chrome-win64.zip', archiveSha256: expected, executableSha256: digest(chrome), download };
    }
    report.status = 'sealed';
  } catch (error) {
    report.status = 'failed';
    report.error = error.message;
  } finally {
    assert.equal(realpathSync(scratch), scratch);
    rmSync(scratch, { recursive: true, maxRetries: 5, retryDelay: 200 });
    report.scratchRemoved = !existsSync(scratch);
    save(join(target, 'inputs.json'), report);
    console.log(JSON.stringify({ status: report.status, kind, version, commands: report.commands, error: report.error }));
  }
  return report.status === 'sealed' ? 0 : 2;
}

const [output, kind, version, lock, chromiumArchive, ...extra] = process.argv.slice(2);
assert(output && !extra.length && (!chromiumArchive || kind === 'browser'),
  'usage: node tools/prepare-web.mjs <new directory> <host|browser> [exact version] [lock file] [sealed Chromium ZIP]');
process.exitCode = await prepare(output, kind, version, lock, chromiumArchive);
