import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { integrity, isWithin, readJson, sha256 } from '../stage2/protocol.mjs';

const require = createRequire(import.meta.url);
export const baseline = '0.2.1-rc.5';
export const webVersions = new Set([baseline, '0.2.2-rc.4', '0.2.2-rc.5']);
export const browserVersion = '151.0.7922.34';
export const playwright = '1.62.1';

function fixed(path) {
  assert.equal(realpathSync(path), path, 'required input must not redirect');
  return path;
}

function sealed(workspace, directory, kind) {
  const root = fixed(resolve(workspace, directory));
  assert(isWithin(workspace, root), 'sealed input directory must be in this project');
  const report = readJson(fixed(join(root, 'inputs.json')));
  assert.equal(report.status, 'sealed');
  assert.equal(report.kind, kind);
  assert.equal(report.lockSha256, sha256(readFileSync(fixed(join(root, 'package-lock.json')))));
  for (const input of report.inputs) {
    const archive = fixed(resolve(root, input.file));
    assert(isWithin(root, archive));
    const bytes = readFileSync(archive);
    assert.equal(bytes.length, input.bytes);
    assert.equal(sha256(bytes), input.sha256);
    assert.equal(integrity(bytes), input.integrity);
  }
  return { root, report };
}

export function readWebInputs(workspace, directory) {
  const { root, report } = sealed(workspace, directory, 'host');
  const dshDir = fixed(join(root, 'node_modules', '@deepseek-ai', 'dsh'));
  const manifest = readJson(fixed(join(dshDir, 'package.json')));
  assert.equal(manifest.name, '@deepseek-ai/dsh');
  assert(webVersions.has(manifest.version), 'unsupported DSH input version');
  assert(report.inputs.some(({ name, version }) => name === manifest.name && version === manifest.version));
  const dshBin = fixed(resolve(dshDir, manifest.bin.dsh));
  assert(isWithin(dshDir, dshBin));
  const yamlPath = fixed(realpathSync(createRequire(dshBin).resolve('js-yaml')));
  assert(isWithin(join(root, 'node_modules'), yamlPath));
  const native = fixed(join(root, 'node_modules', '@pnpm', 'exe.win32-x64'));
  const nativeManifest = readJson(join(native, 'package.json'));
  assert.equal(nativeManifest.version, '12.4.2');
  const executable = fixed(join(native, 'pnpm.exe'));
  assert.equal(sha256(readFileSync(executable)), '43840137feeb73b1c061dc81f76076f95e729a4221e4ed09a8f46a016bf2c847');
  return { dshDir, dshBin, dshVersion: manifest.version, yaml: require(yamlPath), pnpm: { executable, version: nativeManifest.version }, lockSha256: report.lockSha256 };
}

export function readBrowserInputs(workspace, directory) {
  const { root, report } = sealed(workspace, directory, 'browser');
  const modules = join(root, 'node_modules');
  for (const name of ['playwright', 'playwright-core']) {
    assert.equal(readJson(fixed(join(modules, name, 'package.json'))).version, playwright);
  }
  const browser = readJson(join(modules, 'playwright-core', 'browsers.json')).browsers.find(({ name }) => name === 'chromium');
  assert.deepEqual([browser?.revision, browser?.browserVersion], ['1234', browserVersion]);
  const directoryPath = fixed(join(root, 'browsers', 'chromium-1234'));
  fixed(join(directoryPath, 'INSTALLATION_COMPLETE'));
  const executablePath = fixed(join(directoryPath, 'chrome-win64', 'chrome.exe'));
  assert.equal(sha256(readFileSync(executablePath)), report.chromium.executableSha256);
  fixed(join(directoryPath, 'chrome-win64', 'chrome.dll'));
  const playwrightEntry = fixed(join(modules, 'playwright', 'index.js'));
  return { ...require(playwrightEntry), executablePath, playwrightEntry, playwright, lockSha256: report.lockSha256 };
}
