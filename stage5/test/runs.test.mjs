import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRunManager } from '../plugin/run-manager.js';

const stage = await realpath(fileURLToPath(new URL('..', import.meta.url)));
const workspace = await realpath(join(stage, '..'));
const samplePng = new URL('../../stage4/evidence/blocked-plus-ylejrs/replay-1-final-view.png', import.meta.url);

async function fixture(t) {
  const root = await mkdtemp(join(stage, 'fixture-'));
  t.after(() => rm(root, { recursive: true, maxRetries: 3, retryDelay: 100 }));
  const runsRoot = join(root, 'runs');
  await mkdir(runsRoot);
  const marker = join(root, 'owned.cjs');
  await writeFile(marker, '');
  let count = 0;
  const child = Object.assign(new EventEmitter(), {
    connected: true, pid: 100,
    messages: [],
    send(data, callback) { this.messages.push(data); callback(); },
  });
  const env = { CI: 'true' };
  const manager = createRunManager({ workspace, root, runsRoot, mode: 'normal', env, cwd: root, launch(exe, args, options) {
    count++;
    assert.equal(exe, process.execPath);
    assert.deepEqual(args.slice(0, 4), ['--require', marker, join(stage, 'run-cli.mjs'), 'clear']);
    assert.equal(args.at(-1), 'normal');
    assert.equal(options.shell, false);
    assert.equal(options.cwd, root);
    assert.deepEqual(options.env, env);
    return child;
  } });
  const run = manager.start('clear');
  assert.equal(count, 1);
  const folder = join(runsRoot, run.id);
  return { child, manager, run, folder };
}

const startupFailure = () => ({
  schema: 'dsh-combo-result/v1', spec: { id: 'clear' }, verdict: 'infrastructure-error', exitCode: 2,
  replay: { blank: 'node C:/private/cli.mjs' },
  runs: [{ group: 'blank', repeat: 1, enabled: [], status: 'infrastructure-error', root: 'C:/private/trial',
    error: { phase: 'startup', detail: 'synthetic private diagnostic' },
    startupRejection: { code: 1, reason: 'invalid-port' },
    cleanup: { status: 'passed', tempRemoved: true, forced: false, errors: [], remainingOwnedPids: [],
      pids: [{ pid: 100, gone: true }], ports: [{ kind: 'dsh-http', port: null, result: 'not-started' }] } }],
});

test('a window drains its single active CLI cooperatively and keeps the native report available', async (t) => {
  const { child, manager, run, folder } = await fixture(t);
  assert.equal(manager.status().canStart, false);
  assert.throws(() => manager.start('blocked'), { code: 'RUN_ACTIVE' });
  assert.throws(() => manager.report(run.id), { code: 'NOT_FOUND' });
  let drained = false;
  const done = manager.drain().then((value) => { drained = true; return value; });
  assert.deepEqual(child.messages, [{ type: 'stop' }]);
  assert.throws(() => manager.start('clear'), { code: 'RUN_UNAVAILABLE' });
  await Promise.resolve();
  assert.equal(drained, false);
  await writeFile(join(folder, 'result.json'), JSON.stringify(startupFailure()));
  child.emit('exit', 2, null);
  assert.deepEqual(await done, { unsafe: false });
  const status = manager.status();
  assert.deepEqual(status.runs, [{ id: run.id, caseId: 'clear', state: 'finished', exitCode: 2,
    verdict: 'infrastructure-error', hasReport: true }]);
  assert.equal(status.canStart, false);
  const result = await manager.report(run.id);
  assert.equal(result.runs[0].failurePhase, 'startup');
  assert.equal(result.runs[0].startupRejection, 'invalid-port');
  assert.equal(result.runs[0].cleanup.status, 'passed');
  assert.doesNotMatch(JSON.stringify(result), /private|http:\/\/|[A-Z]:\//);
  await assert.rejects(manager.screenshot(run.id, 'shot-01'), { code: 'NOT_FOUND' });
});

test('a CLI exit contradicting its result does not authorize reading or starting new runs', async (t) => {
  const { child, manager, run, folder } = await fixture(t);
  await writeFile(join(folder, 'result.json'), JSON.stringify(startupFailure()));
  child.connected = false;
  child.emit('exit', 0, null);
  assert.deepEqual(await manager.drain(), { unsafe: true });
  assert.equal(manager.status().runs[0].state, 'unavailable');
  assert.equal(manager.status().runs[0].exitCode, 0);
  assert.throws(() => manager.start('clear'), { code: 'RUN_UNAVAILABLE' });
  assert.throws(() => manager.report(run.id), { code: 'NOT_FOUND' });
});

test('new PNG IDs are computed from trusted round names, not from CLI strings or client paths', async (t) => {
  const { child, manager, run, folder } = await fixture(t);
  const data = startupFailure();
  data.runs[0].checks = [{ id: 'final-view', path: '../private.png' }];
  data.runs[0].error.screenshot = 'blank-1-error.png';
  await writeFile(join(folder, 'result.json'), JSON.stringify(data));
  const image = await readFile(samplePng);
  await writeFile(join(folder, 'blank-1-error.png'), image);
  child.connected = false;
  child.emit('exit', 2, null);
  await manager.drain();
  assert.deepEqual(await manager.screenshot(run.id, 'shot-01'), image);
  await assert.rejects(manager.screenshot(run.id, 'blank-1-error.png'), { code: 'NOT_FOUND' });
  await assert.rejects(manager.screenshot(run.id, '../private.png'), { code: 'NOT_FOUND' });
  assert.throws(() => manager.report('run-cafebabe-f00d-4eef-8123-000000000000'), { code: 'NOT_FOUND' });
});
