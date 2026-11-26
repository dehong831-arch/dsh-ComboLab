import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync,
  realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { integrity, isWithin, readJson, sha256 } from '../stage2/protocol.mjs';

const base = realpathSync(dirname(fileURLToPath(import.meta.url)));
const workspace = dirname(base);
const host = join(workspace, '.dsh-host');
const registry = 'https://registry.npmjs.org/';

function official(url) {
  const parsed = new URL(url);
  assert(parsed.origin === new URL(registry).origin && !parsed.username && !parsed.password,
    'package source is outside the official npm registry');
  return parsed;
}

export function loadNativePnpm(prefix) {
  assert.equal(realpathSync(prefix), prefix, 'pnpm installation must not redirect');
  const packageName = '@pnpm/exe.win32-x64';
  const packagePath = `node_modules/${packageName}`;
  const dir = resolve(prefix, packagePath);
  assert.equal(realpathSync(dir), dir, 'native pnpm package must not redirect');
  const manifest = readJson(join(dir, 'package.json'));
  assert.equal(manifest.name, packageName);
  assert.equal(manifest.version, '12.4.2');
  const lockBytes = readFileSync(join(prefix, 'package-lock.json'));
  const locked = JSON.parse(lockBytes.toString('utf8')).packages[packagePath];
  assert.equal(locked.version, manifest.version);
  official(locked.resolved);
  assert.match(locked.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  const executable = realpathSync(join(dir, 'pnpm.exe'));
  assert.equal(executable, join(dir, 'pnpm.exe'));
  assert(statSync(executable).isFile());
  return { executable, name: packageName, version: manifest.version, url: locked.resolved, integrity: locked.integrity,
    lockSha256: sha256(lockBytes), sha256: sha256(readFileSync(executable)) };
}

function directorySize(dir) {
  let files = 0;
  let bytes = 0;
  function visit(path) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile()) {
        files++;
        bytes += lstatSync(child).size;
      }
    }
  }
  visit(dir);
  return { files, bytes };
}

function main() {
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 1 && ['--pnpm-only', '--verify-pnpm'].includes(args[0])),
    'usage: node stage4/prepare-host.mjs [--pnpm-only|--verify-pnpm]');
  const pnpmOnly = args.length === 1;
  const verifyOnly = args[0] === '--verify-pnpm';
  const { name, version } = pnpmOnly ? { name: 'pnpm', version: '12.4.2' } : { name: '@deepseek-ai/dsh', version: '0.2.1-rc.5' };
  const target = `${name}@${version}`;
  const prefix = pnpmOnly ? join(host, 'tooling') : host;
  assert(process.platform === 'win32' && process.arch === 'x64' && process.versions.node === '24.20.0',
    'the test host requires Windows x64 and Node 24.20.0');
  assert.equal(realpathSync(process.cwd()), workspace, 'run from the ComboLab workspace root');
  const evidence = join(base, 'evidence');
  mkdirSync(evidence, { recursive: true });
  assert.equal(realpathSync(evidence), evidence, 'evidence must not redirect outside stage4');
  const folder = mkdtempSync(join(evidence, pnpmOnly ? 'pnpm-' : 'host-'));
  const report = { package: name, version, registry, host: prefix, status: 'in-progress', startedAt: new Date().toISOString(), commands: [] };
  let scratch;
  function execute(label, args, env, cwd, timeout, executable = process.execPath) {
    const stdout = `${label}.stdout.log`;
    const stderr = `${label}.stderr.log`;
    const outFile = join(folder, stdout);
    const fd = openSync(outFile, 'wx');
    let errFd;
    let result;
    try {
      errFd = openSync(join(folder, stderr), 'wx');
      result = spawnSync(executable, args, { env, cwd, timeout, shell: false, windowsHide: true,
        stdio: ['ignore', fd, errFd] });
    } finally {
      closeSync(fd);
      if (errFd !== undefined) closeSync(errFd);
    }
    report.commands.push({ label, executable, args, exitCode: result.status, signal: result.signal,
      ...(result.error && { error: result.error.code }), stdout, stderr });
    assert(!result.error && result.status === 0, `${label} failed (exit ${result.status ?? result.error?.code}): ${stderr}`);
    return readFileSync(outFile, 'utf8');
  }

  try {
    if (pnpmOnly) assert.equal(realpathSync(host), host, 'independent host must not redirect');
    if (!verifyOnly) mkdirSync(prefix); // A previous installation is never overwritten.
    assert.equal(realpathSync(prefix), prefix, 'independent installation must not redirect');
    const artifacts = join(prefix, 'artifacts');
    if (!verifyOnly) mkdirSync(artifacts);
    scratch = mkdtempSync(join(prefix, '.prepare-'));
    const dirs = Object.fromEntries(['home', 'appdata', 'localappdata', 'tmp', 'dsh-home', 'npm-cache'].map((key) => {
      const path = join(scratch, key);
      mkdirSync(path);
      return [key, path];
    }));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(key)));
    Object.assign(env, { HOME: dirs.home, USERPROFILE: dirs.home, APPDATA: dirs.appdata, LOCALAPPDATA: dirs.localappdata,
      TEMP: dirs.tmp, TMP: dirs.tmp, TMPDIR: dirs.tmp, DSH_HOME: dirs['dsh-home'], DSH_TELEMETRY_DISABLED: '1', CI: 'true' });
    if (verifyOnly) {
      report.native = loadNativePnpm(prefix);
      report.cliVersion = execute('pnpm-native-version', ['--version'], env, scratch, 30_000, report.native.executable).trim();
      assert.equal(report.cliVersion, version, 'unexpected native pnpm version');
      report.status = 'ready';
    } else {
    const proxies = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value && /^(HTTPS?_PROXY|NO_PROXY)$/i.test(key)));
    for (const [key, value] of Object.entries(proxies)) {
      if (/^HTTPS?_PROXY$/i.test(key)) assert(URL.parse(value)?.port !== '3080', 'refusing to use port 3080 as a proxy');
    }
    const userConfig = join(scratch, 'user.npmrc');
    const globalConfig = join(scratch, 'global.npmrc');
    for (const file of [userConfig, globalConfig]) writeFileSync(file, '', { flag: 'wx' });
    const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    assert(statSync(npmCli).isFile(), 'npm shipped with this Node installation is missing');
    const npm = (label, args, timeout) => execute(label, [npmCli, '--prefix', prefix, `--registry=${registry}`,
      `--cache=${dirs['npm-cache']}`, `--userconfig=${userConfig}`, `--globalconfig=${globalConfig}`,
      '--global=false', '--strict-ssl=true', '--fetch-retries=0', '--fetch-timeout=60000', '--ignore-scripts',
      '--no-audit', '--no-fund', '--no-update-notifier', ...args], { ...env, ...proxies }, prefix, timeout);
    report.npm = npm('npm-version', ['--version'], 20_000).trim();
    const metadata = JSON.parse(npm('npm-metadata', ['view', target, 'name', 'version', 'dist.tarball', 'dist.integrity', '--json'], 75_000));
    assert.equal(metadata.name, name);
    assert.equal(metadata.version, version);
    const dist = { tarball: metadata['dist.tarball'] ?? metadata.dist?.tarball,
      integrity: metadata['dist.integrity'] ?? metadata.dist?.integrity };
    official(dist.tarball);
    assert(/^sha512-[A-Za-z0-9+/]{86}==$/.test(dist.integrity), 'missing official SHA-512 SRI');

    const [packed] = JSON.parse(npm('npm-pack', ['pack', dist.tarball, '--pack-destination', artifacts, '--json'], 120_000));
    assert.equal(packed.name, name);
    assert.equal(packed.version, version);
    assert.equal(packed.filename, basename(packed.filename));
    const archive = join(artifacts, packed.filename);
    assert.equal(realpathSync(archive), archive);
    const bytes = readFileSync(archive);
    assert.equal(integrity(bytes), dist.integrity, 'tarball does not match the registry integrity');
    report.archive = { path: relative(workspace, archive), url: dist.tarball, bytes: bytes.length,
      sha256: sha256(bytes), integrity: dist.integrity };
    writeFileSync(join(prefix, 'package.json'), `${JSON.stringify({ name: 'combolab-stage4-local', version: '1.0.0', private: true })}\n`, { flag: 'wx' });
    const fileSpec = `file:./artifacts/${packed.filename}`;
    npm('npm-install', ['install', '--save-exact', '--package-lock=true', fileSpec], 240_000);
    report.installedAt = new Date().toISOString();

    const modulePath = `node_modules/${name}`;
    const packageDir = resolve(prefix, modulePath);
    assert.equal(realpathSync(packageDir), packageDir, 'installed package redirects');
    const manifest = readJson(join(packageDir, 'package.json'));
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, version, 'installed manifest version mismatch');
    const command = pnpmOnly ? 'pnpm' : 'dsh';
    const relativeBin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[command];
    assert(typeof relativeBin === 'string' && !isAbsolute(relativeBin), 'missing installed CLI path');
    const cli = realpathSync(resolve(packageDir, relativeBin));
    assert(isWithin(packageDir, cli) && statSync(cli).isFile(), 'invalid installed CLI');
    report.packageDir = packageDir;
    report.manifestVersion = manifest.version;

    const lockFile = join(prefix, 'package-lock.json');
    const lockBytes = readFileSync(lockFile);
    const lock = JSON.parse(lockBytes.toString('utf8'));
    const locked = lock.packages[modulePath];
    assert.equal(locked.version, version);
    assert.equal(locked.integrity, dist.integrity);
    assert(locked.resolved.startsWith('file:') && resolve(prefix, locked.resolved.slice(5)) === archive);
    const dependencies = Object.entries(lock.packages).filter(([path]) => path);
    let installed = 0;
    for (const [path, pkg] of dependencies) {
      if (path !== modulePath && !pkg.inBundle) official(pkg.resolved);
      const dir = resolve(prefix, path);
      assert(isWithin(join(prefix, 'node_modules'), dir));
      const file = join(dir, 'package.json');
      if (!lstatSync(file, { throwIfNoEntry: false })) {
        assert(pkg.optional, `required dependency was not installed: ${path}`);
        continue;
      }
      assert(isWithin(prefix, realpathSync(file)), `dependency resolves outside the standalone installation: ${path}`);
      assert.equal(readJson(file).version, pkg.version, `dependency version differs from lock: ${path}`);
      installed++;
    }
    report.lock = { path: relative(workspace, lockFile), sha256: sha256(lockBytes), lockfileVersion: lock.lockfileVersion };
    report.dependencyTree = { locked: dependencies.length, installed, ...directorySize(join(prefix, 'node_modules')) };
    if (pnpmOnly) report.native = loadNativePnpm(prefix);
    const cliVersion = pnpmOnly
      ? execute('pnpm-native-version', ['--version'], env, scratch, 30_000, report.native.executable).trim()
      : execute(`${command}-version`, [cli, '--version'], env, scratch, 30_000).trim();
    assert(cliVersion === version || cliVersion === `${command} ${version}`, `unexpected ${command} CLI version`);
    report.cliVersion = cliVersion;
    report.status = 'ready';
    }
  } catch (error) {
    report.status = 'infrastructure-error';
    report.error = error.message;
  } finally {
    if (scratch) {
      try {
        assert.equal(dirname(realpathSync(scratch)), prefix);
        rmSync(scratch, { recursive: true, maxRetries: 5, retryDelay: 150 });
        report.scratchRemoved = !readdirSync(prefix).includes(basename(scratch));
        assert(report.scratchRemoved, 'independent host preparation scratch was not removed');
      } catch (error) {
        report.status = 'infrastructure-error';
        report.cleanupError = error.message;
      }
    }
    report.finishedAt = new Date().toISOString();
    const receipt = join(folder, 'preparation.json');
    writeFileSync(receipt, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
    console.log(JSON.stringify({ receipt, ...report, commands: report.commands.map(({ label, exitCode, error }) => ({ label, exitCode, error })) }));
  }
  return report.status === 'ready' ? 0 : 2;
}

if (import.meta.main) {
  try { process.exitCode = main(); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}
