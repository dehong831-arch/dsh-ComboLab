import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { groups, loadSpec, verdictOf } from './protocol.mjs';

const base = dirname(fileURLToPath(import.meta.url));
const fingerprint = {
  stage: 'ui-checks', checkId: 'panel-receives-click',
  category: 'pointer-events-intercepted', blocker: 'fixture-theme-overlay',
};
const run = (group, repeat, status = 'pass', detail = null) => ({
  group, repeat, status, fingerprint: detail, cleanup: { status: 'passed' },
});
const controls = () => Object.keys(groups).slice(0, 3).flatMap((g) => [run(g, 1), run(g, 2)]);
const combined = (second = fingerprint) => [run('A+B', 1, 'failed', fingerprint), run('A+B', 2, 'failed', second)];

test('both specs pin the same two archive byte streams', () => {
  const a = loadSpec('specs/blocked.json', base);
  const b = loadSpec('specs/clear.json', base);
  assert.deepEqual(a.sources.map(({ sha256, integrity }) => ({ sha256, integrity })),
    b.sources.map(({ sha256, integrity }) => ({ sha256, integrity })));
  assert.deepEqual(a.spec.checks, b.spec.checks.filter(({ id }) => id !== 'move-theme'));
});

test('combination failure requires two identical fingerprints and all six controls passing', () => {
  assert.equal(verdictOf([...controls(), ...combined()]), 'combination-failure');
  const runs = [...controls(), ...combined()];
  runs.find(({ group, repeat }) => group === 'A' && repeat === 2).status = 'failed';
  assert.equal(verdictOf(runs), 'single-failure');
});

test('a mismatch in any fingerprint field prevents a combination verdict', () => {
  for (const [field, value] of Object.entries(fingerprint)) {
    assert.equal(verdictOf([...controls(), ...combined({ ...fingerprint, [field]: `${value}-other` })]), 'inconclusive');
  }
  assert.equal(verdictOf([...controls(), run('A+B', 1), combined()[1]]), 'inconclusive');
});

test('a missing repeat cannot pass; a cleanup failure is infrastructure', () => {
  assert.equal(verdictOf([...controls(), combined()[0]]), 'inconclusive');
  const runs = [...controls(), ...combined()];
  runs[0].cleanup.status = 'failed';
  assert.equal(verdictOf(runs), 'infrastructure-error');
});

test('the no-conflict verdict requires eight passing runs', () => {
  assert.equal(verdictOf([...controls(), run('A+B', 1), run('A+B', 2)]), 'pass');
});
