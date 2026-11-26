import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, writeFile, rm, symlink, link } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createEvidenceStore } from '../plugin/report-store.js';

const work = dirname(fileURLToPath(import.meta.url));
const evidence = fileURLToPath(new URL('../../stage4/evidence/', import.meta.url));
const store = createEvidenceStore(evidence);
const fingerprint = { stage: 'ui-checks', checkId: 'panel-receives-click', category: 'pointer-events-intercepted', blocker: 'fixture-theme-overlay' };
const rawReplay = () => readFile(join(evidence, 'blocked-plus-ylejrs', 'result.json'), 'utf8');
const code = (value) => ({ code: value });

async function fixture(t) {
  const root = await mkdtemp(join(work, 'fixture-'));
  t.after(() => rm(root, { recursive: true, maxRetries: 3, retryDelay: 100 }));
  const data = join(root, 'evidence');
  const dir = join(data, 'blocked-plus-ylejrs');
  const outside = join(root, 'outside');
  await mkdir(dir, { recursive: true });
  await mkdir(outside);
  return { data, dir, outside, store: createEvidenceStore(data) };
}

test('reduction keeps A → B as a candidate and a skipped panel assertion is not a cleanup error', async () => {
  const report = await store.report('reduction');
  assert.deepEqual([report.mode, report.verdict, report.stopReason, report.exitCode, report.candidate],
    ['reduce', 'candidate', 'unresolved-deletions', 3, ['A', 'B']]);
  assert.deepEqual(report.expectedFingerprint, fingerprint);
  assert.equal(report.runs.length, 19);
  assert.deepEqual(report.runs[0].actualOrder, []);
  assert.deepEqual(report.runs[1].actualOrder, ['A', 'C', 'D', 'B']);
  assert.deepEqual(report.runs[1].fingerprint, fingerprint);
  for (const run of report.runs.filter((x) => x.label === 'verify-2-B')) {
    assert.deepEqual(run.actualOrder, ['A']);
    assert.deepEqual(run.target, { status: 'skipped', reason: 'plugin-not-enabled' });
    assert.equal(run.outcome, 'not-applicable');
    assert.equal(run.fingerprint, null);
    assert.equal(run.cleanup.status, 'passed');
  }
});

test('both historical replay rounds show the full matching fingerprint and no stop reason', async () => {
  const report = await store.report('replay');
  assert.deepEqual([report.mode, report.verdict, report.stopReason, report.exitCode, report.candidate],
    ['replay', 'reproduced', null, 1, ['A', 'B']]);
  assert.deepEqual(report.expectedFingerprint, fingerprint);
  assert.equal(report.runs.length, 2);
  for (const run of report.runs) {
    assert.deepEqual(run.actualOrder, ['A', 'B']);
    assert.deepEqual(run.fingerprint, fingerprint);
    assert.equal(run.outcome, 'reproduced');
    assert.equal(run.cleanup.status, 'passed');
    assert((await store.screenshot('replay', run.screenshot)).length > 1_000);
  }
});

test('initial reduction keeps the historical unverified cleanup and A → D → B', async () => {
  const report = await store.report('initial');
  assert.deepEqual([report.mode, report.verdict, report.stopReason, report.exitCode, report.candidate],
    ['reduce', 'candidate', 'cleanup-unverified', 3, ['A', 'D', 'B']]);
  const run = report.runs.at(-1);
  assert.equal(run.outcome, 'cleanup-unverified');
  assert.equal(run.cleanup.status, 'failed');
  assert.equal(run.cleanup.tempRemoved, false);
  assert.equal(run.cleanup.remainingCount, 17);
  assert.deepEqual(run.fingerprint, fingerprint);
  assert(run.cleanup.endpoints.every((endpoint) => endpoint.result === 'ECONNREFUSED'));
});

test('rejects bad JSON and unsupported schemas', async (t) => {
  const f = await fixture(t);
  const file = join(f.dir, 'result.json');
  await writeFile(file, '{bad json');
  await assert.rejects(f.store.report('replay'), code('REPORT_INVALID'));
  await writeFile(file, JSON.stringify({ schema: 'future' }));
  await assert.rejects(f.store.report('replay'), code('SCHEMA_UNSUPPORTED'));
});

test('missing fields remain missing, distinct from null, false and empty orders', async (t) => {
  const f = await fixture(t);
  const data = JSON.parse(await rawReplay());
  delete data.stopReason;
  delete data.runs[0].fingerprint;
  data.runs[0].install.actualOrder = [];
  data.runs[0].cleanup.tempRemoved = false;
  delete data.runs[0].cleanup.status;
  await writeFile(join(f.dir, 'result.json'), JSON.stringify(data));
  const visible = JSON.parse(JSON.stringify(await f.store.report('replay')));
  assert(!Object.hasOwn(visible, 'stopReason'));
  assert(!Object.hasOwn(visible.runs[0], 'fingerprint'));
  assert(!Object.hasOwn(visible.runs[0].cleanup, 'status'));
  assert.deepEqual(visible.runs[0].actualOrder, []);
  assert.equal(visible.runs[0].cleanup.tempRemoved, false);
});

test('missing screenshots, arbitrary paths and unsupported image types are rejected', async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.store.screenshot('replay', 'shot-01'), code('IMAGE_MISSING'));
  await assert.rejects(f.store.screenshot('replay', '../replay-1-final-view.png'), code('NOT_FOUND'));
  await assert.rejects(f.store.report('../acceptance-02'), code('NOT_FOUND'));
  await writeFile(join(f.dir, 'replay-1-final-view.png'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await assert.rejects(f.store.screenshot('replay', 'shot-01'), code('INVALID_IMAGE'));
});

test('rejects an escaped report directory through a Windows junction or directory symlink', async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.outside, 'result.json'), await rawReplay());
  await rm(f.dir, { recursive: true });
  try {
    await symlink(f.outside, f.dir, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(f.store.report('replay'), code('INVALID_EVIDENCE'));
    await assert.rejects(f.store.screenshot('replay', 'shot-01'), code('INVALID_EVIDENCE'));
  } finally { await rm(f.dir, { force: true }); }
});

test('rejects linked files instead of returning data from another directory', async (t) => {
  const f = await fixture(t);
  const outside = join(f.outside, 'result.json');
  await writeFile(outside, await rawReplay());
  await link(outside, join(f.dir, 'result.json'));
  await assert.rejects(f.store.report('replay'), code('INVALID_EVIDENCE'));
});
