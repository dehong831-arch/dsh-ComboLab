import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectOwnedProcesses } from '../stage2/process-ownership.mjs';

const row = (pid, parentPid, created, rootMatch = false) => ({ pid, parentPid, created: String(created), rootMatch });
const snapshot = (...rows) => ({ rootCreated: '1000', rows });
const pids = (current, previous) => selectOwnedProcesses(current, previous).map(({ pid }) => pid);

test('a stale parent PID does not attach older, unrelated process trees', () => {
  assert.deepEqual(pids(snapshot(row(60, 40, 920), row(40, 20, 900), row(20, 1, 1010, true),
    row(80, 20, 1005), row(81, 80, 1030), row(70, 20, 1020), row(71, 70, 1030))), [20, 70, 71]);
});

test('post-shutdown inventory excludes reused PIDs and their descendants', () => {
  const before = selectOwnedProcesses(snapshot(row(20, 1, 1010, true), row(30, 20, 1020), row(35, 20, 1030)));
  assert.deepEqual(pids(snapshot(row(20, 1, 1050), row(30, 20, 1020), row(35, 20, 1070), row(40, 20, 1060)), before), [30]);
});

test('owned descendants are detectable after the verified parent has exited', () => {
  const before = selectOwnedProcesses(snapshot(row(20, 1, 1010, true), row(30, 20, 1020)));
  assert.deepEqual(pids(snapshot(row(30, 20, 1020), row(40, 20, 1040), row(50, 40, 1050)), before), [30, 40, 50]);
});
