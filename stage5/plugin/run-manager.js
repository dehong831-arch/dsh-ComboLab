import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { caseFor, sealedCases } from './cases.js';
import { createMatrixStore, EvidenceError } from './report-store.js';

const maxRuns = 12;
export class RunError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export function createRunManager({ workspace, root, runsRoot, mode, env, cwd, launch = spawn }) {
  const runs = new Map();
  const matrix = createMatrixStore(runsRoot);
  const cli = join(workspace, 'stage5', 'run-cli.mjs');
  const marker = join(root, 'owned.cjs');
  let active;
  let closing = false;
  let unsafe = false;
  const cases = sealedCases.map(({ id, label }) => ({ id, label }));

  function status() {
    return { cases, runs: [...runs.values()].reverse().map(({ info }) => ({ ...info })),
      canStart: !closing && !unsafe && !active && runs.size < maxRuns, unsafe, limitReached: runs.size >= maxRuns };
  }

  function stop(child) {
    if (child?.connected) child.send({ type: 'stop' }, () => {});
  }

  function start(caseId) {
    if (!caseFor(caseId)) throw new RunError('UNKNOWN_CASE');
    if (closing || unsafe) throw new RunError('RUN_UNAVAILABLE');
    if (active) throw new RunError('RUN_ACTIVE');
    if (runs.size >= maxRuns) throw new RunError('RUN_LIMIT');
    const id = `run-${randomUUID()}`;
    const folder = join(runsRoot, id);
    const info = { id, caseId, state: 'running' };
    const job = { info };
    active = job;
    runs.set(id, job);
    let complete;
    job.done = new Promise((resolve) => { complete = resolve; });
    let finished = false;
    async function finish(code, processError) {
      if (finished) return;
      finished = true;
      clearTimeout(job.timer);
      info.exitCode = code;
      try {
        if (processError || code === null) throw new RunError(processError ?? 'CLI_INTERRUPTED');
        const report = await matrix.report(id, caseId, code);
        info.verdict = report.verdict;
        info.hasReport = true;
        info.state = 'finished';
        // Don't start a new matrix in this session if the runner cannot prove cleanup.
        if (report.runs.some((item) => item.cleanup?.status !== 'passed')) unsafe = true;
      } catch (reason) {
        unsafe = true;
        info.state = 'unavailable';
        info.hasReport = false;
        info.error = reason instanceof RunError ? reason.code : 'CLI_REPORT_UNAVAILABLE';
      } finally {
        active = undefined;
        complete();
      }
    }
    try {
      if ([runsRoot, cli, marker].some((file) => realpathSync(file) !== file)) throw new Error('runner path redirected');
      mkdirSync(folder);
      const fd = openSync(join(folder, 'cli.log'), 'wx');
      try {
        job.child = launch(process.execPath, ['--require', marker, cli,
          caseId, root, folder, mode], { env, cwd, shell: false, windowsHide: true, stdio: ['ignore', fd, fd, 'ipc'] });
        job.child.once('error', () => { if (!job.child.pid) void finish(null, 'CLI_START_FAILED'); });
        job.child.once('exit', (code) => { void finish(code, null); });
        // The CLI has its own test and cleanup budgets. This is a cooperative backstop.
        job.timer = setTimeout(() => stop(job.child), 460_000);
        job.timer.unref();
      } finally { closeSync(fd); }
    } catch {
      if (job.child?.pid) stop(job.child);
      else void finish(null, 'CLI_START_FAILED');
    }
    return { ...info };
  }

  function allowed(id) {
    const info = runs.get(id)?.info;
    if (!info?.hasReport) throw new EvidenceError('NOT_FOUND');
    return info;
  }

  return {
    status, start,
    report(id) { const info = allowed(id); return matrix.report(id, info.caseId, info.exitCode); },
    screenshot(id, shot) { const info = allowed(id); return matrix.screenshot(id, shot, info.caseId, info.exitCode); },
    async drain() {
      closing = true;
      const job = active;
      stop(job?.child);
      await job?.done;
      return { unsafe };
    },
  };
}
