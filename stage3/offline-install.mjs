import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { integrity, isWithin, readJson, sha256 } from '../stage2/protocol.mjs';

const manifestHash = '969d1885a448ff92081f881f84099d982a1072a6f1ab8c1f3f77c0867c57bae0';
const versions = new Map([
  ['dsh-context-ledger', '0.1.1'],
  ['dsh-fish-home', '0.1.0'],
  ['dsh-fish-memory', '1.6.0'],
  ['js-yaml', '4.3.2'],
  ['argparse', '2.0.1'],
]);

export function loadVendor(base) {
  const vendor = realpathSync(join(base, 'vendor'));
  assert.equal(dirname(vendor), base);
  const data = readFileSync(join(vendor, 'inputs.json'));
  assert.equal(sha256(data), manifestHash, 'offline input manifest changed');
  const { schema, files } = JSON.parse(data);
  assert.equal(schema, 'dsh-combo-vendor/v1');
  assert.equal(files.length, versions.size);
  const inputs = new Map();
  for (const entry of files) {
    const { name, version, file } = entry;
    assert(versions.has(name) && !inputs.has(name));
    assert.equal(version, versions.get(name));
    assert.equal(file, `${name}-${version}.tgz`);
    const archive = realpathSync(join(vendor, file));
    assert.equal(dirname(archive), vendor);
    const stat = statSync(archive);
    assert(stat.isFile() && stat.size === entry.bytes);
    const bytes = readFileSync(archive);
    assert.equal(sha256(bytes), entry.sha256, `SHA-256 mismatch: ${file}`);
    assert.equal(integrity(bytes), entry.integrity, `SHA-512 mismatch: ${file}`);
    inputs.set(name, { ...entry, bytes });
  }
  return { inputs, manifestHash };
}

function checkInstalled(manifestFile, expected, profileDir) {
  const real = realpathSync(manifestFile);
  assert(isWithin(profileDir, real), `dependency outside temporary profile: ${expected.name}`);
  const installed = readJson(real);
  assert.equal(installed.name, expected.name);
  assert.equal(installed.version, expected.version);
  return real;
}

function lockGraph(lock, sources, inputs) {
  const importer = lock.importers?.['.']?.dependencies ?? {};
  assert.deepEqual(Object.keys(importer).sort(), sources.map(({ name }) => name).sort());
  const seen = new Map();
  function visit(name, version) {
    const key = `${name}@${version}`;
    if (seen.has(key)) return;
    const expected = inputs.get(name);
    assert(expected, `unsealed runtime dependency: ${name}`);
    const { resolution } = lock.packages?.[key] ?? {};
    assert.equal(resolution?.integrity, expected.integrity, `pnpm lock integrity mismatch: ${key}`);
    const snapshot = lock.snapshots?.[key];
    assert(snapshot, `missing lock snapshot: ${key}`);
    const dependencies = snapshot.dependencies ?? {};
    assert.equal(Object.keys(snapshot.optionalDependencies ?? {}).length, 0, `unexpected optional dependency: ${key}`);
    seen.set(key, { name, version: expected.version, sha256: expected.sha256, integrity: expected.integrity,
      dependencies: Object.keys(dependencies).sort() });
    for (const [dependency, ref] of Object.entries(dependencies)) visit(dependency, ref);
  }
  for (const [name, { version }] of Object.entries(importer)) visit(name, version);
  assert.deepEqual(Object.keys(lock.packages ?? {}).sort(), [...seen.keys()].sort(), 'unexplained pnpm package resolution');
  assert.deepEqual(Object.keys(lock.snapshots ?? {}).sort(), [...seen.keys()].sort(), 'unexplained pnpm dependency snapshot');
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

export function makeInstaller(inputs) {
  return async ({ dir, sources, initial, yaml, add }) => {
    const profileDir = realpathSync(dir);
    const hasLedger = sources.some(({ name }) => name === 'dsh-context-ledger');
    if (hasLedger) {
      const depDir = join(profileDir, 'sealed-deps');
      mkdirSync(depDir);
      const overrides = {};
      for (const name of ['js-yaml', 'argparse']) {
        const { file, bytes } = inputs.get(name);
        writeFileSync(join(depDir, file), bytes, { flag: 'wx' });
        overrides[name] = `file:./sealed-deps/${file}`;
      }
      const workspaceFile = join(profileDir, 'pnpm-workspace.yaml');
      const workspace = yaml.load(readFileSync(workspaceFile, 'utf8'));
      assert.equal(workspace.autoInstallPeers, false);
      writeFileSync(workspaceFile, yaml.dump({ ...workspace, overrides }));
    }
    for (const { id } of sources) await add(id);

    const manifest = readJson(join(profileDir, 'package.json'));
    const bundles = manifest.dsh.profile.bundles;
    assert.deepEqual(bundles, [...initial.dsh.profile.bundles, ...sources.map(({ name }) => name)]);
    const lockFile = join(profileDir, 'pnpm-lock.yaml');
    if (sources.length === 0) {
      assert.deepEqual(manifest.dependencies, initial.dependencies);
      assert(!existsSync(lockFile));
      return { bundles, lockSha256: null, graph: [] };
    }
    const bytes = readFileSync(lockFile);
    const graph = lockGraph(yaml.load(bytes.toString('utf8')), sources, inputs);
    const expectedNames = sources.map(({ name }) => name);
    if (hasLedger) expectedNames.push('js-yaml', 'argparse');
    assert.deepEqual(graph.map(({ name }) => name).sort(), expectedNames.sort());
    for (const source of sources) {
      const installed = checkInstalled(join(profileDir, 'node_modules', source.name, 'package.json'), source, profileDir);
      if (source.name === 'dsh-context-ledger') {
        const yamlManifest = createRequire(installed).resolve('js-yaml/package.json');
        const yamlReal = checkInstalled(yamlManifest, inputs.get('js-yaml'), profileDir);
        const argparseManifest = createRequire(yamlReal).resolve('argparse/package.json');
        checkInstalled(argparseManifest, inputs.get('argparse'), profileDir);
      }
    }
    return { bundles, lockSha256: sha256(bytes), graph };
  };
}
