import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { baseline, readWebInputs } from '../web-inputs.mjs';
import { createEvidenceStore, EvidenceError } from '../plugin/report-store.js';
import { registerReadRoutes, registerRunRoutes, reportRoute, runsRoute, screenshotRoute, startRoute } from '../plugin/routes.js';
import { RunError } from '../plugin/run-manager.js';

const inputs = process.env.COMBOLAB_TEST_HOST_INPUTS;
const workspace = fileURLToPath(new URL('../..', import.meta.url));
const selected = inputs && readWebInputs(workspace, inputs);
const modules = selected ? pathToFileURL(join(selected.dshDir, '..') + '/') : new URL('../../.dsh-host/node_modules/@deepseek-ai/', import.meta.url);
const version = JSON.parse(await readFile(new URL('dsh-client-connection/package.json', modules), 'utf8')).version;
assert.equal(version, selected?.dshVersion ?? baseline);
const { Context } = await import(new URL('cordis/lib/index.js', modules));
const connection = await import(new URL('dsh-client-connection/lib/index.js', modules));
const store = createEvidenceStore(fileURLToPath(new URL('../../stage4/evidence/', import.meta.url)));
const origin = 'http://127.0.0.1:19752'; // Synthetic authority only; no HTTP socket is created.
const address = new URL(origin).host;

function request(path, { cookie, method = 'GET', extra = {}, chunks = [] } = {}) {
  return Object.assign(Readable.from(chunks.map((chunk) => Buffer.from(chunk)), { objectMode: false }),
    { url: path, method, headers: { host: address, ...(cookie && { cookie }), ...extra } });
}
class Reply extends EventEmitter {
  chunks = [];
  writableEnded = false;
  writeHead(status, headers = {}) { this.status = status; this.headers = headers; }
  write(bytes) { this.chunks.push(Buffer.from(bytes)); return true; }
  end(bytes) { if (bytes !== undefined) this.write(bytes); this.writableEnded = true; }
  get body() { return Buffer.concat(this.chunks); }
  get json() { return JSON.parse(this.body.toString('utf8')); }
}

async function harness(t, source = store, manager) {
  const routes = new Map();
  const ctx = new Context();
  const dependencies = ctx.plugin((child) => {
    child.provide('credentials', { modifyRecord: async (_key, change) => change(undefined) });
    child.provide('webServer', {
      host: '127.0.0.1', protocol: 'http:',
      register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path); },
    });
  });
  t.after(() => dependencies.dispose());
  await dependencies.await();
  const transport = ctx.plugin(connection);
  t.after(() => transport.dispose());
  await transport.await();
  const plugin = ctx.inject(['connection'], (scoped) => {
    registerReadRoutes(scoped.connection, source);
    if (manager) registerRunRoutes(scoped.connection, manager);
  });
  t.after(() => plugin.dispose());
  await plugin.await();
  const service = ctx.get('connection');
  const route = routes.get('/api');
  assert.equal(typeof route, 'function');
  const issued = new Reply();
  const url = new URL(service.authenticatedUrl(origin));
  assert.equal(service.authorizeIndex(request(url.pathname + url.search), issued), false);
  assert.equal(issued.status, 303);
  const cookie = issued.headers['set-cookie'].split(';')[0];
  return { cookie, plugin, async get(path, options) { const res = new Reply(); await route(request(path, options), res); return res; } };
}

const report = `${reportRoute}?report=replay`;
const shot = `${screenshotRoute}?report=replay&shot=shot-01`;

test('rc.5 rejects unauthenticated and cross-origin requests before reading either evidence type', async (t) => {
  let reads = 0;
  const h = await harness(t, { report: () => { reads++; }, screenshot: () => { reads++; } });
  for (const path of [report, shot]) {
    assert.equal((await h.get(path)).status, 401);
    assert.equal((await h.get(path, { cookie: 'invalid=invalid' })).status, 401);
    assert.equal((await h.get(path, { cookie: h.cookie, extra: { origin: 'https://other.invalid' } })).status, 403);
  }
  assert.equal(reads, 0);
});

test('authenticated routes only serve allowed GETs and registered IDs', async (t) => {
  const h = await harness(t);
  const result = await h.get(report, h);
  assert.equal(result.status, 200);
  assert.equal(result.json.exitCode, 1);
  assert.equal(result.headers['cache-control'], 'no-store');
  const image = await h.get(shot, h);
  assert.equal(image.status, 200);
  assert.equal(image.headers['content-type'], 'image/png');
  assert.equal(image.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(image.body, await store.screenshot('replay', 'shot-01'));
  for (const path of [`${reportRoute}?report=unknown`, `${reportRoute}?report=..%2Facceptance-02`, `${report}&path=private`,
    `${report}&report=initial`, `${screenshotRoute}?report=replay&shot=shot-19`, `${screenshotRoute}?report=replay&shot=..%2Fresult.json`,
    `${screenshotRoute}?report=replay&shot=replay-1-final-view.png`]) {
    const response = await h.get(path, h);
    assert.equal(response.status, 404);
    assert.deepEqual(response.json, { error: 'NOT_FOUND' });
  }
  assert.equal((await h.get(report, { cookie: h.cookie, method: 'POST' })).status, 404);
});

test('the response includes only projected fields and no raw identifiers or sensitive material', async (t) => {
  const h = await harness(t);
  const result = await h.get(report, h);
  const data = result.json;
  assert.deepEqual(Object.keys(data).sort(), ['candidate', 'exitCode', 'expectedFingerprint', 'id', 'mode', 'runs', 'selectedRun', 'stopReason', 'verdict']);
  assert.deepEqual(Object.keys(data.runs[0]).sort(), ['actualOrder', 'cleanup', 'fingerprint', 'label', 'outcome', 'plannedOrder', 'repeat', 'screenshot', 'target']);
  assert.deepEqual(Object.keys(data.runs[0].cleanup).sort(), ['directProcessesGone', 'endpoints', 'errorCount', 'forced', 'remainingCount', 'status', 'tempRemoved']);
  assert(data.runs[0].cleanup.endpoints.every((item) => !Object.hasOwn(item, 'port')));
  assert.doesNotMatch(result.body.toString('utf8'), /replayCommand|commandCwd|pageErrors|observedOwned|remainingOwnedPids|result\.json|\.png|https?:|wss?:|[A-Z]:\\\\/);
});

test('route errors do not reveal filesystem details and disposal removes both routes', async (t) => {
  const h = await harness(t, {
    report: () => { throw new Error('D:/private/diagnostic'); },
    screenshot: () => { throw new EvidenceError('IMAGE_MISSING'); },
  });
  const result = await h.get(report, h);
  assert.equal(result.status, 503);
  assert.deepEqual(result.json, { error: 'EVIDENCE_UNAVAILABLE' });
  const image = await h.get(shot, h);
  assert.equal(image.status, 404);
  assert.deepEqual(image.json, { error: 'IMAGE_MISSING' });
  await h.plugin.dispose();
  assert.equal((await h.get(report, h)).status, 404);
  assert.equal((await h.get(shot, h)).status, 404);
});

test('the rc.5 write carrier requires owner admission, same origin and a bounded fixed-case JSON body', async (t) => {
  const started = [];
  const h = await harness(t, store, {
    status: () => ({ canStart: started.length === 0 }),
    start(id) {
      if (started.length) throw new RunError('RUN_ACTIVE');
      started.push(id);
      return { caseId: id, state: 'running' };
    },
  });
  const headers = { origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
  const post = async (body, options = {}) => h.get(options.path ?? startRoute, { method: 'POST',
    cookie: options.cookie === false ? undefined : h.cookie, extra: { ...headers, ...options.headers }, chunks: body });
  const valid = ['{"caseId":"', 'clear"}'];
  assert.equal((await h.get(runsRoute)).status, 401);
  assert.equal((await post(valid, { cookie: false })).status, 401);
  assert.equal((await post(valid, { headers: { origin: 'https://other.invalid' } })).status, 403);
  assert.equal((await post(valid, { headers: { origin: undefined } })).status, 403);
  assert.equal((await post(valid, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await post(valid, { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await post(valid, { path: `${startRoute}?path=private` })).status, 404);
  assert.equal((await post(valid, { headers: { 'content-length': '257' } })).status, 413);
  assert.equal((await post([' '.repeat(200), ' '.repeat(57)])).status, 413);
  assert.equal((await post(['{broken'])).status, 400);
  assert.equal((await post(['{"caseId":"clear","path":"private"}'])).status, 400);
  assert.equal((await post(['{"caseId":"../clear"}'])).status, 404);
  assert.equal((await h.get(startRoute, h)).status, 404);
  assert.deepEqual(started, []);
  assert.equal((await h.get(runsRoute, h)).json.canStart, true);
  const accepted = await post(valid);
  assert.equal(accepted.status, 202);
  assert.deepEqual(accepted.json, { caseId: 'clear', state: 'running' });
  assert.equal((await post(['{"caseId":"blocked"}'])).status, 409);
  assert.deepEqual(started, ['clear']);
  await h.plugin.dispose();
  assert.equal((await post(valid)).status, 404);
});
