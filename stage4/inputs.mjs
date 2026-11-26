import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { integrity, isWithin, loadSpec, readJson, sha256 } from '../stage2/protocol.mjs';
import { expectedFingerprint } from './reducer.mjs';

const schema = 'dsh-combo-stage4/v1';
const order = ['A', 'C', 'D', 'B'];
const sealedManifestSha256 = 'd1a0e835570a542ea691dd0bf9015ef469ffe965a58bdab8bc22a9cf24058026';

export function loadInputs(path, base) {
  assert(isWithin(base, path), 'spec must be inside stage4');
  const file = realpathSync(path);
  assert(isWithin(base, file), 'spec resolves outside stage4');
  const spec = readJson(file);
  const { plugins, orderedIds } = spec;
  const stage2 = resolve(base, '..', 'stage2');
  assert.equal(realpathSync(stage2), stage2, 'stage2 resolves outside the workspace');
  for (const path of ['specs/blocked.json', 'fixtures/archives']) {
    const fixed = resolve(stage2, path);
    assert.equal(realpathSync(fixed), fixed, `stage2 sealed input resolves outside its fixed path: ${path}`);
  }
  const { spec: blocked, sources: original } = loadSpec('specs/blocked.json', stage2);
  assert(spec.schema === schema && /^[a-z][a-z0-9-]{0,39}$/.test(spec.id), 'invalid stage4 spec');
  assert.equal(spec.dshVersion, blocked.dshVersion);
  assert.deepEqual(spec.browser, blocked.browser);
  assert.deepEqual(spec.checks, blocked.checks);
  assert.deepEqual(spec.expectedFingerprint, expectedFingerprint);
  assert.deepEqual(plugins?.map(({ id }) => id), order, 'unexpected fixture catalog');
  assert(Array.isArray(orderedIds) && orderedIds.length > 0, 'empty or missing ordered subset');
  assert.deepEqual(orderedIds, order.filter((id) => orderedIds.includes(id)), 'subset must keep the original order');

  const manifestFile = join(base, 'fixtures', 'inputs.json');
  assert.equal(realpathSync(manifestFile), manifestFile, 'fixture manifest resolves outside its fixed path');
  const manifestBytes = readFileSync(manifestFile);
  const manifestSha256 = sha256(manifestBytes);
  assert.equal(manifestSha256, sealedManifestSha256, 'stage4 fixture manifest SHA-256 mismatch');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  assert.equal(manifest.schema, 'dsh-combo-stage4-inputs/v1');
  assert.deepEqual(manifest.files.map(({ id }) => id), order, 'unexpected seal inventory');
  const roots = {
    original: join(stage2, 'fixtures', 'archives'),
    local: join(base, 'fixtures', 'archives'),
  };
  const dependencyMap = new Map();
  const sources = plugins.map((plugin, index) => {
    const { id, name, version, archive, sha256: hash, requires } = plugin;
    const entry = manifest.files[index];
    const prior = original.find((item) => item.id === id);
    assert(/^[a-z0-9-]+$/.test(name) && /^\d+\.\d+\.\d+$/.test(version));
    assert.deepEqual(requires, [], `sealed fixture ${id} declares no dependencies`);
    dependencyMap.set(id, requires);
    assert(!isAbsolute(archive) && !isAbsolute(entry.file), `absolute archive path for ${id}`);
    const root = prior ? roots.original : roots.local;
    const pathFromSpec = resolve(dirname(file), archive);
    const pathFromSeal = resolve(dirname(manifestFile), entry.file);
    assert([pathFromSpec, pathFromSeal].every((path) => isWithin(root, path) && path.endsWith('.tgz')),
      `archive outside sealed inputs for ${id}`);
    const archivePath = realpathSync(pathFromSpec);
    assert(isWithin(root, archivePath) && archivePath === realpathSync(pathFromSeal), `archive path differs from seal for ${id}`);
    if (prior) {
      assert.equal(archivePath, realpathSync(resolve(stage2, 'specs', prior.archive)), `original archive path changed for ${id}`);
      assert.deepEqual({ name, version, hash }, { name: prior.name, version: prior.version, hash: prior.sha256 });
    }
    assert.equal(name, entry.name);
    assert.equal(version, entry.version);
    assert.equal(hash, entry.sha256);
    const bytes = prior?.bytes ?? readFileSync(archivePath);
    assert.equal(bytes.length, entry.bytes, `archive size differs from seal for ${id}`);
    assert(bytes.length <= 1024 * 1024, `fixture archive too large for ${id}`);
    assert.equal(sha256(bytes), hash, `archive SHA-256 differs from seal for ${id}`);
    const sri = integrity(bytes);
    assert.equal(sri, entry.integrity, `archive integrity differs from seal for ${id}`);
    return { ...plugin, archivePath, bytes, integrity: sri };
  });
  assert.equal(new Set(sources.map(({ name }) => name)).size, sources.length, 'duplicate package names');
  return { spec, sources, dependencyMap, manifestSha256 };
}

export function snapshotFor({ spec, sources }, folder, orderedIds) {
  return {
    ...spec,
    orderedIds: [...orderedIds],
    plugins: spec.plugins.map((plugin, index) => ({
      ...plugin,
      archive: relative(folder, sources[index].archivePath).replaceAll('\\', '/'),
    })),
  };
}
