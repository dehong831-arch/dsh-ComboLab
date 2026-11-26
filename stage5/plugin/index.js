import { basename, dirname, isAbsolute, join } from 'node:path';
import { realpathSync } from 'node:fs';
import { panelRunId } from './cases.js';
import { createEvidenceStore } from './report-store.js';
import { registerReadRoutes, registerRunRoutes } from './routes.js';
import { createRunManager } from './run-manager.js';

export const name = 'combolab-history';
export const inject = ['connection'];

export function apply(ctx) {
  const workspace = process.env.COMBOLAB_STAGE5_WORKSPACE;
  if (!workspace || !isAbsolute(workspace)) throw new Error('ComboLab: isolated viewer workspace not configured');
  const history = createEvidenceStore(join(workspace, 'stage4', 'evidence'));
  const root = process.env.COMBOLAB_STAGE5_ROOT;
  const runsRoot = process.env.COMBOLAB_STAGE5_RUNS;
  const mode = process.env.COMBOLAB_STAGE5_MODE;
  let runs;
  const stage = join(workspace, 'stage5');
  const retained = runsRoot && dirname(runsRoot);
  if (process.connected && root && runsRoot && ['normal', 'verify-invalid-port'].includes(mode) &&
      dirname(root) === stage && /^run-[A-Za-z0-9]{6}$/.test(basename(root)) && realpathSync(root) === root &&
      process.env.DSH_HOME === join(root, 'dsh-home') && process.cwd() === join(root, 'workspace') &&
      basename(runsRoot) === 'runs' && dirname(retained) === join(stage, 'evidence') &&
      /^viewer-[A-Za-z0-9]{6}$/.test(basename(retained)) && realpathSync(runsRoot) === runsRoot) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(SystemRoot|WinDir|SystemDrive|ComSpec|Path|PathExt|Processor_Architecture|Number_Of_Processors|DSH_HOME|DSH_TELEMETRY_DISABLED|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR|XDG_CACHE_HOME|XDG_CONFIG_HOME|XDG_DATA_HOME|CI|npm_config_userconfig|npm_config_globalconfig|npm_config_offline|npm_config_update_notifier|npm_config_manage_package_manager_versions)$/i.test(key)));
    runs = createRunManager({ workspace, root, runsRoot, mode, env, cwd: process.cwd() });
    registerRunRoutes(ctx.connection, runs);
    const drain = () => runs.drain();
    const message = (item) => {
      if (item?.type === 'combo-drain') void drain().then(({ unsafe }) => {
        if (process.connected) process.send({ type: 'combo-drained', unsafe }, () => {});
      });
    };
    process.on('message', message);
    process.on('disconnect', drain);
    ctx.effect(() => () => {
      process.off('message', message);
      process.off('disconnect', drain);
      return drain();
    });
  }
  registerReadRoutes(ctx.connection, {
    report: (id) => runs && panelRunId.test(id) ? runs.report(id) : history.report(id),
    screenshot: (id, shot) => runs && panelRunId.test(id) ? runs.screenshot(id, shot) : history.screenshot(id, shot),
  });
}
