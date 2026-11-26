import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

export function selectOwnedProcesses({ rootCreated, rows }, previous = []) {
  const threshold = BigInt(rootCreated);
  const live = new Map(rows.map((row) => [row.pid, row]));
  const prior = new Map(previous.map((row) => [row.pid, row]));
  const owned = new Map();
  for (const row of rows) {
    if (BigInt(row.created) < threshold) continue;
    if (row.rootMatch || prior.get(row.pid)?.created === row.created) owned.set(row.pid, row);
  }
  let size;
  do {
    size = owned.size;
    for (const row of rows) {
      if (owned.has(row.pid) || BigInt(row.created) < threshold) continue;
      // ParentProcessId can outlive the original parent. If Windows reused that
      // PID, require proof of the current parent instead of using the old row.
      const parent = owned.get(row.parentPid) ?? (!live.has(row.parentPid) ? prior.get(row.parentPid) : undefined);
      if (parent && BigInt(row.created) >= BigInt(parent.created)) owned.set(row.pid, row);
    }
  } while (owned.size !== size);
  return [...owned.values()].sort((a, b) => a.pid - b.pid);
}

export function snapshotProcesses(root, env, cwd) {
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || env.WINDIR || 'C:\\Windows';
  const script = `
$ErrorActionPreference = 'Stop'
$root = $env:COMBO_OWNED_ROOT
$otherSeparator = $root.Replace('\\', '/')
$rootCreated = [IO.Directory]::GetCreationTimeUtc($root).ToFileTimeUtc().ToString()
$rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,CommandLine | ForEach-Object {
  if ($_.ProcessId -ne $PID -and $_.CreationDate) {
    $cmd = $_.CommandLine
    $match = $cmd -and ($cmd.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $cmd.IndexOf($otherSeparator, [StringComparison]::OrdinalIgnoreCase) -ge 0)
    @{ pid = $_.ProcessId; parentPid = $_.ParentProcessId; created = $_.CreationDate.ToUniversalTime().ToFileTimeUtc().ToString(); rootMatch = [bool]$match }
  }
})
ConvertTo-Json -InputObject @{ rootCreated = $rootCreated; rows = $rows } -Depth 4 -Compress
`;
  const observed = spawnSync(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], {
      cwd, env: { ...env, COMBO_OWNED_ROOT: root }, encoding: 'utf8', timeout: 6500,
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
  assert.equal(observed.status, 0, `process inventory unavailable: ${observed.error?.code ?? `exit ${observed.status}`}`);
  const snapshot = JSON.parse(observed.stdout);
  assert(/^\d+$/.test(snapshot.rootCreated) && Array.isArray(snapshot.rows), 'missing process inventory');
  return snapshot;
}
