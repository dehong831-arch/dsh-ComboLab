import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';

export const groups = Object.freeze({ blank: [], A: ['A'], B: ['B'], 'A+B': ['A', 'B'] });
export const replayGroups = Object.freeze({ ...groups, 'B+A': ['B', 'A'] });
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const integrity = (bytes) => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
export const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

export function isWithin(parent, child) {
  const rel = relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function loadSpec(path, base, expectedSha256) {
  const file = realpathSync(resolve(base, path));
  assert(isWithin(base, file));
  const bytes = readFileSync(file);
  if (expectedSha256 !== undefined) assert.equal(sha256(bytes), expectedSha256, 'sealed spec SHA-256 mismatch');
  const spec = JSON.parse(bytes.toString('utf8'));
  const { id, schema, dshVersion, browser, plugins, checks } = spec;
  assert(schema === 'dsh-combo/v1' && dshVersion === '0.2.1-rc.5' && /^[a-z][a-z0-9-]{0,39}$/.test(id));
  const { width, height } = browser.viewport;
  assert([width, height].every((x) => Number.isInteger(x) && x >= 320 && x <= 2400));
  assert(['light', 'dark'].includes(browser.theme));
  assert(/^[a-z]{2}(?:-[A-Z]{2})?$/.test(browser.locale));
  assert.deepEqual(plugins.map((p) => p.id), ['A', 'B']);
  const names = new Set();
  const sources = plugins.map((p) => {
    assert(/^dsh-combo-fixture-[a-z0-9-]+$/.test(p.name) && !names.has(p.name));
    assert(/^\d+\.\d+\.\d+$/.test(p.version) && /^[a-f0-9]{64}$/.test(p.sha256));
    names.add(p.name);
    assert(!isAbsolute(p.archive) && extname(p.archive) === '.tgz');
    const archive = realpathSync(resolve(dirname(file), p.archive));
    assert(isWithin(realpathSync(resolve(base, 'fixtures/archives')), archive));
    const bytes = readFileSync(archive);
    assert(bytes.length <= 1024 * 1024, 'fixture archive too large');
    assert.equal(sha256(bytes), p.sha256, `${p.id} tarball SHA-256 mismatch`);
    return { ...p, bytes, integrity: integrity(bytes) };
  });
  const ids = new Set();
  assert(Array.isArray(checks) && checks.length > 0 && checks.length <= 40);
  for (const check of checks) {
    assert(/^[a-z][a-z0-9-]{0,39}$/.test(check.id) && !ids.has(check.id));
    ids.add(check.id);
    assert(Array.isArray(check.requires) && check.requires.every((x) => x === 'A' || x === 'B'));
    assert.equal(new Set(check.requires).size, check.requires.length);
    assert(['expectVisible', 'expectActionable', 'click', 'navigate', 'screenshot'].includes(check.action));
    if (check.action === 'navigate') assert(typeof check.path === 'string' && /^\/(?![/\\])[^\\]*$/.test(check.path));
    else if (check.action !== 'screenshot') assert(/^[a-z][a-z0-9-]{0,79}$/.test(check.testId));
  }
  return { file, spec, sources };
}

export function verdictOf(runs) {
  const byGroup = Object.keys(groups).map((group) => runs.filter((run) => run.group === group));
  if (byGroup.some((pair) => pair.length !== 2 || new Set(pair.map(({ repeat }) => repeat)).size !== 2)) return 'inconclusive';
  const [blank, onlyA, onlyB, combined] = byGroup;
  if (runs.some((run) => run.status === 'infrastructure-error' || run.cleanup?.status !== 'passed')) return 'infrastructure-error';
  if (blank.some((run) => run.status !== 'pass')) return 'inconclusive';
  const [first, second] = combined;
  if (first.status !== second.status || JSON.stringify(first.fingerprint ?? null) !== JSON.stringify(second.fingerprint ?? null)) return 'inconclusive';
  if ([...onlyA, ...onlyB].some((run) => run.status === 'failed')) return 'single-failure';
  if ([...onlyA, ...onlyB].some((run) => run.status !== 'pass')) return 'inconclusive';
  if (first.status === 'failed' && first.fingerprint) return 'combination-failure';
  if (first.status === 'pass') return 'pass';
  return 'inconclusive';
}
