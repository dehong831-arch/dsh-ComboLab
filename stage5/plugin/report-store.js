import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { panelRunId } from './cases.js';

const schema = 'dsh-combo-stage4-result/v1';
const maxReport = 1024 * 1024;
const maxImage = 8 * 1024 * 1024;
const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex');
const identifier = /^[a-z][a-z0-9-]{0,79}$/;
const pluginIds = new Set(['A', 'B', 'C', 'D']);
const cleanStatuses = new Set(['passed', 'failed']);
const portKinds = new Set(['dsh-http', 'playwright-control-ws']);
const portResults = new Set(['ECONNREFUSED', 'connected', 'timeout', 'no-receipt', 'invalid-receipt', 'not-started']);

const earlyRounds = ['smoke', 'full', 'delete-1-A', 'delete-2-C', 'delete-3-A', 'delete-4-D'];
const catalog = new Map([
  ['reduction', report('acceptance-02', [...earlyRounds, 'delete-5-A', 'delete-6-B', 'verify-1-A', 'verify-2-B'], 17)],
  ['replay', report('blocked-plus-ylejrs', ['replay'], 0)],
  ['initial', report('acceptance-01', earlyRounds, 10)],
]);
function report(directory, labels, selectedRun) {
  const shots = new Map();
  const rounds = labels.flatMap((label) => (label === 'smoke' ? [1] : [1, 2]).map((repeat) => {
    const shot = `shot-${String(shots.size + 1).padStart(2, '0')}`;
    const filename = `${label}-${repeat}-final-view.png`;
    shots.set(shot, filename);
    return { label, repeat, shot, filename };
  }));
  return { directory, rounds, shots, selectedRun };
}

export class EvidenceError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = (code) => { throw new EvidenceError(code); };
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const field = (value, test) => test(value) ? value : undefined;
const id = (value) => field(value, (x) => typeof x === 'string' && identifier.test(x));
const bool = (value) => field(value, (x) => typeof x === 'boolean');
const integer = (value) => field(value, (x) => Number.isSafeInteger(x));
const pluginList = (value) => Array.isArray(value) && value.length <= pluginIds.size &&
  value.every((x) => pluginIds.has(x)) && new Set(value).size === value.length ? [...value] : undefined;

function fingerprint(value) {
  if (value === null) return null;
  if (!record(value)) return undefined;
  const keys = ['stage', 'checkId', 'category', 'blocker'];
  return Object.fromEntries(keys.flatMap((key) => id(value[key]) === undefined ? [] : [[key, value[key]]]));
}

function cleanup(value) {
  if (!record(value)) return undefined;
  return {
    status: field(value.status, (x) => cleanStatuses.has(x)),
    tempRemoved: bool(value.tempRemoved),
    forced: bool(value.forced),
    remainingCount: Array.isArray(value.remainingOwnedPids) ? value.remainingOwnedPids.length : undefined,
    directProcessesGone: Array.isArray(value.pids) && value.pids.length && value.pids.every((p) => typeof p?.gone === 'boolean')
      ? value.pids.every((p) => p.gone) : undefined,
    errorCount: Array.isArray(value.errors) ? value.errors.length : undefined,
    endpoints: Array.isArray(value.ports) ? [...portKinds].flatMap((kind) => {
      const item = value.ports.find((x) => x?.kind === kind);
      return item ? [{ kind, result: field(item.result, (x) => portResults.has(x)) }] : [];
    }) : undefined,
  };
}

function project(reportId, data, entry) {
  if (!record(data)) fail('REPORT_INVALID');
  if (data.schema !== schema) fail('SCHEMA_UNSUPPORTED');
  if (!['reduce', 'replay'].includes(data.mode) || !Array.isArray(data.runs) || data.runs.length !== entry.rounds.length) fail('REPORT_INVALID');
  const runs = data.runs.map((value, index) => {
    const expected = entry.rounds[index];
    if (!record(value) || value.label !== expected.label || value.repeat !== expected.repeat) fail('REPORT_INVALID');
    const target = Array.isArray(value.checks) && value.checks.find((check) => check?.id === 'panel-receives-click');
    return {
      label: expected.label,
      repeat: expected.repeat,
      plannedOrder: pluginList(value.orderedIds),
      actualOrder: pluginList(value.install?.actualOrder),
      outcome: id(value.outcome?.kind),
      fingerprint: fingerprint(value.fingerprint),
      target: target ? { status: id(target.status), reason: id(target.reason) } : undefined,
      cleanup: cleanup(value.cleanup),
      screenshot: Array.isArray(value.screenshots) ? (value.screenshots.includes(expected.filename) ? expected.shot : null) : undefined,
    };
  });
  return {
    id: reportId, mode: data.mode, verdict: id(data.verdict),
    candidate: data.candidate === null ? null : pluginList(data.candidate),
    stopReason: data.stopReason === null ? null : id(data.stopReason),
    exitCode: integer(data.exitCode), expectedFingerprint: fingerprint(data.expectedFingerprint),
    selectedRun: entry.selectedRun, runs,
  };
}

const pathKey = (path) => process.platform === 'win32' ? path.toLowerCase() : path;
function inside(root, target) {
  const path = relative(pathKey(root), pathKey(target));
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}
async function checkedPath(path, isDirectory, root) {
  const stats = await lstat(path, { bigint: true });
  if (stats.isSymbolicLink() || (isDirectory ? !stats.isDirectory() : !stats.isFile() || stats.nlink !== 1n)) fail('INVALID_EVIDENCE');
  const canonical = await realpath(path);
  if (pathKey(canonical) !== pathKey(path) || (root && !inside(root, canonical))) fail('INVALID_EVIDENCE');
  return stats;
}
const sameIdentity = (a, b) => a.dev === b.dev && a.ino === b.ino;
const sameFile = (a, b) => sameIdentity(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

async function readBounded(root, directory, filename, limit) {
  // Only catalog entries reach disk. Validate physical paths and the opened file before returning bytes.
  const dir = join(root, directory);
  const path = join(dir, filename);
  if (!inside(root, dir) || !inside(dir, path)) fail('INVALID_EVIDENCE');
  const rootBefore = await checkedPath(root, true);
  const dirBefore = await checkedPath(dir, true, root);
  const before = await checkedPath(path, false, dir);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || !sameFile(before, opened) || opened.size > BigInt(limit)) fail('INVALID_EVIDENCE');
    const bytes = Buffer.alloc(Number(opened.size));
    for (let cursor = 0; cursor < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, cursor, bytes.length - cursor, cursor);
      if (!bytesRead) fail('INVALID_EVIDENCE');
      cursor += bytesRead;
    }
    if (!sameFile(opened, await handle.stat({ bigint: true })) ||
        !sameIdentity(rootBefore, await checkedPath(root, true)) ||
        !sameIdentity(dirBefore, await checkedPath(dir, true, root)) ||
        !sameFile(opened, await checkedPath(path, false, dir))) fail('INVALID_EVIDENCE');
    return bytes;
  } finally { await handle.close(); }
}

async function read(root, directory, file, limit, missingCode) {
  try { return await readBounded(root, directory, file, limit); }
  catch (error) {
    if (error instanceof EvidenceError) throw error;
    if (error?.code === 'ENOENT') fail(missingCode);
    fail('EVIDENCE_UNAVAILABLE');
  }
}

async function readReport(root, directory) {
  const bytes = await read(root, directory, 'result.json', maxReport, 'REPORT_MISSING');
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { fail('REPORT_INVALID'); }
}

async function readPng(root, directory, file) {
  const bytes = await read(root, directory, file, maxImage, 'IMAGE_MISSING');
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(pngHeader) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      !bytes.subarray(-12).equals(pngEnd) || ![bytes.readUInt32BE(16), bytes.readUInt32BE(20)].every((n) => n > 0 && n <= 4096)) fail('INVALID_IMAGE');
  return bytes;
}

export function createEvidenceStore(evidenceRoot) {
  const root = resolve(evidenceRoot);
  return {
    async report(reportId) {
      const entry = catalog.get(reportId);
      if (!entry) fail('NOT_FOUND');
      return project(reportId, await readReport(root, entry.directory), entry);
    },
    async screenshot(reportId, screenshotId) {
      const entry = catalog.get(reportId);
      const file = entry?.shots.get(screenshotId);
      if (!file) fail('NOT_FOUND');
      return readPng(root, entry.directory, file);
    },
  };
}

const matrixGroups = [['blank', []], ['A', ['A']], ['B', ['B']], ['A+B', ['A', 'B']]];
const matrixCodes = new Map([['pass', 0], ['combination-failure', 1], ['single-failure', 1],
  ['infrastructure-error', 2], ['inconclusive', 3], ['cancelled', 130]]);
const phases = new Set(['prepare', 'profile-init', 'install', 'startup', 'chromium', 'http', 'browser-ready', 'activation', 'ui-checks']);

export function createMatrixStore(evidenceRoot) {
  const root = resolve(evidenceRoot);
  async function load(reportId, caseId, exitCode) {
    if (!panelRunId.test(reportId)) fail('NOT_FOUND');
    const data = await readReport(root, reportId);
    if (data?.schema !== 'dsh-combo-result/v1') fail('SCHEMA_UNSUPPORTED');
    const code = matrixCodes.get(data.verdict);
    if (data.spec?.id !== caseId || code === undefined || data.exitCode !== code || exitCode !== code ||
        !Array.isArray(data.runs) || data.runs.length > 8 || (code < 2 && data.runs.length !== 8)) fail('REPORT_INVALID');
    const shots = new Map();
    const runs = data.runs.map((run, i) => {
      const [group, ids] = matrixGroups[Math.floor(i / 2)];
      const repeat = i % 2 + 1;
      const plannedOrder = pluginList(run?.enabled);
      if (!plannedOrder || plannedOrder.join(',') !== ids.join(',') || run.group !== group || run.repeat !== repeat) fail('REPORT_INVALID');
      const prefix = `${group.replace('+', 'plus')}-${repeat}-`;
      const final = `${prefix}final-view.png`;
      const error = `${prefix}error.png`;
      const steps = Array.isArray(run.checks) ? run.checks : [];
      const target = steps.find((check) => check?.id === 'panel-receives-click');
      const filename = steps.some((check) => check?.id === 'final-view' && check.path === final) ? final
        : run.error?.screenshot === error ? error : null;
      const shot = filename ? `shot-${String(i + 1).padStart(2, '0')}` : null;
      if (shot) shots.set(shot, filename);
      return { label: group, repeat, plannedOrder, actualOrder: pluginList(run.install?.actualOrder),
        outcome: id(run.status), fingerprint: fingerprint(run.fingerprint),
        target: target ? { status: id(target.status), reason: id(target.reason) } : undefined,
        failurePhase: field(run.error?.phase, (x) => phases.has(x)),
        startupRejection: run.startupRejection?.reason === 'invalid-port' && run.startupRejection.code === 1 ? 'invalid-port' : undefined,
        cleanup: cleanup(run.cleanup), screenshot: shot };
    });
    const failureIndex = runs.findIndex((run) => run.outcome !== 'pass');
    return { shots, data: { id: reportId, mode: 'matrix', caseId, verdict: data.verdict, exitCode: code, runs,
      selectedRun: failureIndex === -1 ? Math.max(0, runs.length - 1) : failureIndex } };
  }
  return {
    async report(reportId, caseId, exitCode) { return (await load(reportId, caseId, exitCode)).data; },
    async screenshot(reportId, shot, caseId, exitCode) {
      const file = (await load(reportId, caseId, exitCode)).shots.get(shot);
      if (!file) fail('NOT_FOUND');
      return readPng(root, reportId, file);
    },
  };
}
