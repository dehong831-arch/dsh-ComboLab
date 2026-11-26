import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../stage2/protocol.mjs';
import { baseline, readWebInputs } from '../stage5/web-inputs.mjs';

const workspace = realpathSync(dirname(dirname(fileURLToPath(import.meta.url))));
const [, , hostInputs, destination] = process.argv;
assert(hostInputs && destination && /^[a-zA-Z0-9_-]+\.json$/.test(destination));
const { dshBin, dshVersion, yaml } = readWebInputs(workspace, hostInputs);
assert.equal(dshVersion, baseline);
const lab = realpathSync(join(workspace, 'final-lab'));
assert.equal(dirname(lab), workspace);
const root = mkdtempSync(join(lab, 'profile-probe-'));
const report = { version: dshVersion, commands: [] };
try {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(SystemRoot|WinDir|SystemDrive|ComSpec|PathExt|Processor_Architecture)$/i.test(key)));
  const system = env.SystemRoot ?? env.SYSTEMROOT ?? env.WINDIR;
  const folders = Object.fromEntries(['dsh-home', 'user', 'temp', 'cwd'].map((name) => {
    const path = join(root, name);
    mkdirSync(path);
    return [name, path];
  }));
  Object.assign(env, { DSH_HOME: folders['dsh-home'], HOME: folders.user, USERPROFILE: folders.user, APPDATA: folders.user,
    LOCALAPPDATA: folders.user, TMP: folders.temp, TEMP: folders.temp, TMPDIR: folders.temp,
    PATH: [dirname(process.execPath), join(system, 'System32'), system].join(delimiter), DSH_TELEMETRY_DISABLED: '1' });
  const profile = (name, flags) => {
    const args = ['--profile', 'combo-final-probe', ...flags, '--dump-config'];
    const output = join(root, `${name}.yml`);
    const fd = openSync(output, 'wx');
    let command;
    try {
      command = spawnSync(process.execPath, [dshBin, ...args], {
        cwd: folders.cwd, env, stdio: ['ignore', fd, fd], timeout: 25_000,
      });
    } finally { closeSync(fd); }
    report.commands.push({ name, args, code: command.status, spawnError: command.error?.code });
    assert.equal(command.status, 0);
    return readFileSync(output, 'utf8');
  };
  const rendered = profile('web-template', ['--from-default-profile', 'web']);
  assert.match(rendered, /name: ['"]?@deepseek-ai\/dsh-web-app['"]?\s*$/m);
  const manifest = join(folders['dsh-home'], 'profiles', 'combo-final-probe', 'package.json');
  report.manifestBefore = sha256(readFileSync(manifest));
  const patch = (value) => [{ id: 'web-runtime', config: { printUrl: value === 'from-a' } }];
  writeFileSync(join(folders.cwd, 'a.yml'), yaml.dump(patch('from-a')));
  writeFileSync(join(folders.cwd, 'b.yml'), yaml.dump(patch('from-b')));
  for (const order of [['a'], ['a', 'b'], ['b', 'a']]) {
    const dump = profile(order.join('+').toUpperCase(), order.flatMap((id) => ['--patch', `${id}.yml`]));
    const expected = order.at(-1) === 'a';
    const webRuntime = /^- id: web-runtime\r?\n([\s\S]+?)(?=^- id:|(?![\s\S]))/m.exec(dump)?.[1];
    assert(webRuntime);
    assert.match(webRuntime, new RegExp(`^    printUrl: ${expected}$`, 'm'));
    report.commands.at(-1).overlay = expected ? 'from-a' : 'from-b';
  }
  report.manifestAfter = sha256(readFileSync(manifest));
  assert.equal(report.manifestBefore, report.manifestAfter);
  report.status = 'pass';
} catch (error) {
  report.status = 'failed';
  report.error = error.message;
} finally {
  assert.equal(realpathSync(root), root);
  rmSync(root, { recursive: true, maxRetries: 5, retryDelay: 150 });
  report.tempRemoved = !existsSync(root);
  writeFileSync(join(lab, destination), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify(report));
}
process.exitCode = report.status === 'pass' && report.tempRemoved ? 0 : 2;
