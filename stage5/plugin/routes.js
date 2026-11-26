import { EvidenceError } from './report-store.js';
import { RunError } from './run-manager.js';
import { caseFor } from './cases.js';

export const reportRoute = '/api/combolab/report';
export const screenshotRoute = '/api/combolab/screenshot';
export const runsRoute = '/api/combolab/runs';
export const startRoute = '/api/combolab/run';
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const errorStatus = new Map([
  ['NOT_FOUND', 404], ['REPORT_MISSING', 404], ['IMAGE_MISSING', 404],
  ['SCHEMA_UNSUPPORTED', 422], ['REPORT_INVALID', 422], ['INVALID_IMAGE', 422],
  ['INVALID_EVIDENCE', 422], ['EVIDENCE_UNAVAILABLE', 503],
]);
const error = (code, status) => Response.json({ error: code }, { status, headers });

function onlyKeys(params, keys) {
  return [...params].length === keys.length && keys.every((key) => params.getAll(key).length === 1);
}

export function registerReadRoutes(connection, store) {
  const register = (path, keys, read, image) => connection.fetch.register({
    path, methods: ['GET'], requestBody: 'buffered',
    async fetch(request) {
      const { searchParams } = new URL(request.url);
      if (!onlyKeys(searchParams, keys)) return error('NOT_FOUND', 404);
      try {
        const value = await read(...keys.map((key) => searchParams.get(key)));
        return image ? new Response(value, { headers: { ...headers, 'content-type': 'image/png' } })
          : Response.json(value, { headers });
      } catch (reason) {
        const code = reason instanceof EvidenceError && errorStatus.has(reason.code) ? reason.code : 'EVIDENCE_UNAVAILABLE';
        return error(code, errorStatus.get(code));
      }
    },
  });
  // rc.5 binds Fetch route disposers to the calling Cordis context.
  register(reportRoute, ['report'], store.report, false);
  register(screenshotRoute, ['report', 'shot'], store.screenshot, true);
}

const maxBody = 256;
const runErrors = new Map([['UNKNOWN_CASE', 404], ['RUN_ACTIVE', 409], ['RUN_LIMIT', 409], ['RUN_UNAVAILABLE', 503],
  ['INVALID_REQUEST', 400], ['BODY_TOO_LARGE', 413], ['BODY_TIMEOUT', 408]]);

async function readBody(request) {
  const length = request.headers.get('content-length');
  if (length !== null && !/^\d+$/.test(length)) throw new RunError('INVALID_REQUEST');
  if (length !== null && Number(length) > maxBody) throw new RunError('BODY_TOO_LARGE');
  if (!request.body) throw new RunError('INVALID_REQUEST');
  const reader = request.body.getReader();
  const bytes = Buffer.alloc(maxBody);
  let size = 0;
  let timer;
  const interrupt = () => { void reader.cancel().catch(() => {}); };
  request.signal.addEventListener('abort', interrupt, { once: true });
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new RunError('BODY_TIMEOUT')), 3000); });
  try {
    request.signal.throwIfAborted();
    while (true) {
      const { value, done } = await Promise.race([reader.read(), timeout]);
      request.signal.throwIfAborted();
      if (done) break;
      if (size + value.byteLength > maxBody) throw new RunError('BODY_TOO_LARGE');
      bytes.set(value, size);
      size += value.byteLength;
    }
    return bytes.subarray(0, size);
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', interrupt);
    // rc.5 closes unread request streams after writing the response.
    reader.releaseLock();
  }
}

export function registerRunRoutes(connection, manager) {
  connection.fetch.register({ path: runsRoute, methods: ['GET'], requestBody: 'buffered', fetch(request) {
    if (new URL(request.url).search) return error('NOT_FOUND', 404);
    return Response.json(manager.status(), { headers });
  } });
  connection.fetch.register({ path: startRoute, methods: ['POST'], requestBody: 'streaming', async fetch(request) {
    try {
      // rc.5 destroys unread streaming requests after responding. Consume ordinary small bodies so the rejection arrives intact.
      const bytes = await readBody(request);
      if (new URL(request.url).search) return error('NOT_FOUND', 404);
      const host = request.headers.get('host');
      const site = request.headers.get('sec-fetch-site');
      if (!/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(host ?? '') || request.headers.get('origin') !== `http://${host}` ||
          (site !== null && site !== 'same-origin')) return error('ORIGIN_REQUIRED', 403);
      if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '')) return error('JSON_REQUIRED', 415);
      let payload;
      try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
      catch { throw new RunError('INVALID_REQUEST'); }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).length !== 1 ||
          !Object.hasOwn(payload, 'caseId') || typeof payload.caseId !== 'string') throw new RunError('INVALID_REQUEST');
      if (!caseFor(payload.caseId)) throw new RunError('UNKNOWN_CASE');
      request.signal.throwIfAborted();
      return Response.json(manager.start(payload.caseId), { status: 202, headers });
    } catch (reason) {
      const code = reason instanceof RunError && runErrors.has(reason.code) ? reason.code : 'RUN_UNAVAILABLE';
      return error(code, runErrors.get(code));
    }
  } });
}
