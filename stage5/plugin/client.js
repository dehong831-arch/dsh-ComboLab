window.__ModuleLoader__.load({
  id: 'dsh-combolab',
  factory(require) {
    const React = require('react');
    const { createElement: h, useEffect, useState } = React;
    const routes = '/api/combolab';
    const reports = [
      ['reduction', '缩减结果'], ['replay', '双轮复验'], ['initial', '首次缩减'],
    ];
    const outcomeText = {
      candidate: '候选', reproduced: '遮挡已复现', 'not-reproduced': '未复现',
      'not-applicable': '断言不适用', 'cleanup-unverified': '清理未确认', 'smoke-passed': '空白冒烟通过',
      pass: '通过', failed: '断言未通过', 'combination-failure': '组合失败已复现', 'single-failure': '单插件失败',
      'infrastructure-error': '运行设施错误', inconclusive: '证据不足', cancelled: '已取消', 'timed-out': '超时',
    };
    const stopText = { 'unresolved-deletions': '仍有不可判定的单删项', 'cleanup-unverified': '清理未确认' };
    const roundNames = { smoke: '空白冒烟', full: '完整组合', replay: '候选复验', blank: '空白对照',
      A: '仅 A', B: '仅 B', 'A+B': 'A + B' };
    const phaseText = { 'profile-init': '初始化 profile', install: '离线装配', startup: '被测宿主启动',
      chromium: 'Chromium 启动', http: '页面访问', 'browser-ready': '页面就绪', activation: '插件激活', 'ui-checks': '界面断言' };
    const runErrors = { RUN_ACTIVE: '已有用例在运行', RUN_LIMIT: '已达本窗口运行上限',
      RUN_UNAVAILABLE: '运行入口不可用', UNKNOWN_CASE: '此用例不可用' };
    const styles = `
      .combolab5 { color:var(--dsw-alias-label-primary,CanvasText); font-size:13px; line-height:1.48; }
      .combolab5 h2,.combolab5 h3,.combolab5 p { margin:0; }
      .combolab5 h2 { font-size:20px; font-weight:650; }
      .combolab5 h3 { font-size:14px; font-weight:650; }
      .combolab5 .cl-muted,.combolab5 dt { color:var(--dsw-alias-label-secondary,GrayText); }
      .combolab5 .cl-label { margin-block:12px 5px; display:block; font-weight:600; }
      .combolab5 .cl-select { width:100%; min-width:0; max-width:100%; padding:6px 8px; box-sizing:border-box;
        border:1px solid var(--dsw-alias-border-l2,GrayText); border-radius:6px; font:inherit; color:inherit;
        background:var(--dsw-alias-bg-layer-2,Canvas); }
      .combolab5 :focus-visible { outline:2px solid Highlight; outline-offset:2px; }
      .combolab5 .cl-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%, 12rem),1fr)); gap:8px 14px; margin:9px 0; }
      .combolab5 .cl-row { min-width:0; overflow-wrap:anywhere; }
      .combolab5 dt { font-size:12px; }
      .combolab5 dd { margin:0; }
      .combolab5 .cl-section { border-block-start:1px solid var(--dsw-alias-border-l2,GrayText); margin-block-start:12px; padding-block-start:10px; }
      .combolab5 .cl-warn { color:var(--dsw-alias-state-error-primary,CanvasText); }
      .combolab5 .cl-fingerprint { box-sizing:border-box; border:1px solid var(--dsw-alias-border-l2,GrayText); border-radius:6px;
        margin:4px 0 0; padding:7px; font:11px/1.4 ui-monospace,Consolas,monospace; white-space:pre-wrap; overflow-wrap:anywhere; }
      .combolab5 figure { margin:6px 0 0; }
      .combolab5 img { display:block; width:100%; height:auto; border:1px solid var(--dsw-alias-border-l2,GrayText); border-radius:6px; box-sizing:border-box; }
      .combolab5 .cl-problem { margin-block:10px; }
      .combolab5 .cl-actions { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-block:8px; }
      .combolab5 .cl-button { padding:5px 10px; border:1px solid var(--dsw-alias-border-l2,GrayText); border-radius:6px;
        background:var(--dsw-alias-bg-layer-2,Canvas); color:inherit; font:inherit; cursor:pointer; }
      .combolab5 .cl-button:disabled { opacity:.55; cursor:default; }
      .combolab5 .cl-run-state { min-height:1.48em; overflow-wrap:anywhere; }
    `;
    const missing = '未记录';
    const text = (x) => x === undefined ? missing : x === null ? '无' : String(x);
    const label = (map, value) => value === undefined || value === null ? text(value)
      : Object.hasOwn(map, value) ? `${map[value]} · ${value}` : value;
    const order = (ids) => Array.isArray(ids) ? ids.length ? ids.join(' \u2192 ') : '无插件' : text(ids);
    const yesNo = (value, yes, no) => value === true ? yes : value === false ? no : missing;
    function fact(caption, value, test) {
      return h('div', { className: 'cl-row', 'data-testid': test }, h('dt', null, caption), h('dd', null, value));
    }
    function renderFingerprint(caption, value, test) {
      return fact(caption, h('pre', { className: 'cl-fingerprint' }, value === null ? '无指纹' : value === undefined ? missing
        : Object.keys(value).length === 0 ? missing : JSON.stringify(value, null, 2)), test);
    }
    function targetText(run) {
      if (!run.target) return missing;
      if (run.outcome === 'not-applicable') return '断言不适用 · ' + text(run.target.reason);
      if (run.target.status === 'skipped') return '已跳过 · ' + text(run.target.reason);
      return text(run.target.status);
    }
    function shotPath(report, shot) {
      return `${routes}/screenshot?${new URLSearchParams({ report, shot })}`;
    }
    function Screenshot({ report, shot, historical }) {
      const [state, setState] = useState('loading');
      return h('figure', { 'data-testid': 'cl-screenshot' },
        shot === undefined ? h('p', { className: 'cl-muted' }, missing)
          : shot === null ? h('p', { className: 'cl-muted' }, '本轮无截图')
            : state === 'error' ? h('p', { role: 'alert' }, '截图不可用') : h(React.Fragment, null,
              state === 'loading' && h('p', { role: 'status' }, '正在读取截图…'),
              h('img', { src: shotPath(report, shot), alt: historical ? '本轮历史界面截图' : '本轮界面截图', decoding: 'async',
                referrerPolicy: 'no-referrer', onLoad: () => setState('ready'), onError: () => setState('error') })));
    }
    function RoundDetails({ report, run }) {
      const clean = run.cleanup;
      const historical = report.mode !== 'matrix';
      const cleanText = clean?.status === 'passed' ? '清理已核验 · passed' : clean?.status === 'failed' ? '清理未确认 · failed' : missing;
      const endpoint = (kind) => text(clean?.endpoints?.find((item) => item.kind === kind)?.result);
      return h(React.Fragment, null,
        h('dl', { className: 'cl-grid' },
          fact('计划顺序', order(run.plannedOrder)), fact('实际装配', order(run.actualOrder), 'cl-order'),
          fact('逐轮结果', label(outcomeText, run.outcome), 'cl-outcome'), fact('目标断言', targetText(run), 'cl-target'),
          run.failurePhase && fact('失败阶段', label(phaseText, run.failurePhase), 'cl-failure-phase'),
          run.startupRejection && fact('启动拒绝', '无效端口参数 · invalid-port', 'cl-startup-rejection')),
        h('section', { className: 'cl-section', 'aria-labelledby': 'cl-fingerprint-title' },
          h('h3', { id: 'cl-fingerprint-title' }, '失败指纹'),
          h('dl', { className: 'cl-grid' }, renderFingerprint('预期', report.expectedFingerprint, 'cl-expected'),
            renderFingerprint('实际', run.fingerprint, 'cl-actual'))),
        h('section', { className: 'cl-section', 'aria-labelledby': 'cl-cleanup-title' },
          h('h3', { id: 'cl-cleanup-title' }, '当时的清理记录'),
          h('dl', { className: 'cl-grid' },
            fact('清理结论', cleanText, 'cl-cleanup'),
            fact('常规进程退出', yesNo(clean?.directProcessesGone, '均已退出', '有进程未退出'), 'cl-processes'),
            fact('剩余进程数（报告记录）', text(clean?.remainingCount), 'cl-remaining'),
            fact('临时根', yesNo(clean?.tempRemoved, '已删除', '当时未删除'), 'cl-temp'),
            fact('DSH HTTP', endpoint('dsh-http'), 'cl-http'),
            fact('Playwright 控制端口', endpoint('playwright-control-ws'), 'cl-ws'),
            fact('强制终止', yesNo(clean?.forced, '有', '无')), fact('清理错误数', text(clean?.errorCount)))),
        h('section', { className: 'cl-section', 'aria-labelledby': 'cl-image-title' },
          h('h3', { id: 'cl-image-title' }, historical ? '历史截图' : '本轮截图'),
          h(Screenshot, { key: `${report.id}:${run.label}:${run.repeat}`, report: report.id, shot: run.screenshot, historical })));
    }
    function roundLabel({ label: code, repeat }) {
      const removal = /^(delete|verify)-\d+-([A-D])$/.exec(code);
      const name = Object.hasOwn(roundNames, code) ? roundNames[code] : removal
        ? `${removal[1] === 'verify' ? '单删复核' : '试删'} ${removal[2]}` : code;
      return `${name} · 第 ${repeat} 轮`;
    }
    async function runRequest(path, options = {}) {
      const response = await fetch(`${routes}/${path}`, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', ...options });
      if (response.ok) return response.json();
      if (path === 'runs' && response.status === 404) return { readOnly: true, cases: [], runs: [] };
      const { error } = await response.json().catch(() => ({}));
      throw new Error(runErrors[error] ?? (response.status === 401 || response.status === 403 ? '未获运行权限' : '无法取得运行状态'));
    }
    function useRunList() {
      const [model, setModel] = useState(null);
      const [refresh, setRefresh] = useState(0);
      const [problem, setProblem] = useState('');
      useEffect(() => {
        const controller = new AbortController();
        let next;
        async function refreshList() {
          try {
            const result = await runRequest('runs', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
            if (controller.signal.aborted) return;
            setModel(result);
            setProblem('');
            if (result.readOnly) return;
          } catch (error) {
            if (controller.signal.aborted) return;
            setProblem(error.message);
          }
          next = setTimeout(refreshList, 1000);
        }
        void refreshList();
        return () => { controller.abort(); clearTimeout(next); };
      }, [refresh]);
      return { model, problem, reload: () => setRefresh((value) => value + 1) };
    }
    function RunControls({ catalog, onOpen }) {
      const { model, problem, reload } = catalog;
      const [choice, choose] = useState('');
      const [sending, setSending] = useState(false);
      const [pending, setPending] = useState(null);
      const [postError, setPostError] = useState('');
      const selected = choice || model?.cases[0]?.id || '';
      const latest = pending && !model?.runs.some((run) => run.id === pending.id) ? pending : model?.runs[0];
      const status = latest?.state === 'running' ? '运行中…' : latest?.state === 'finished'
        ? `${label(outcomeText, latest.verdict)} · CLI 退出 ${latest.exitCode}`
        : latest?.state === 'unavailable' ? `报告不可用 · CLI 退出 ${text(latest.exitCode)}` : '';
      async function start(event) {
        event.preventDefault();
        if (sending || latest?.state === 'running' || !model?.canStart) return;
        setSending(true);
        setPostError('');
        try {
          setPending(await runRequest('run', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ caseId: selected }), signal: AbortSignal.timeout(8000) }));
        } catch (error) { setPostError(error.name === 'TimeoutError' ? '提交结果未知，请查看运行状态' : error.message); }
        finally { setSending(false); reload(); }
      }
      if (model?.readOnly) return null;
      return h('section', { className: 'cl-section', 'aria-labelledby': 'cl-controls-title', 'data-testid': 'cl-controls' },
        h('h3', { id: 'cl-controls-title' }, '运行用例'),
        h('form', { onSubmit: start },
          h('label', { className: 'cl-label', htmlFor: 'cl-case' }, '测试用例'),
          h('select', { className: 'cl-select', id: 'cl-case', value: selected, disabled: !model || sending,
            onChange: (event) => choose(event.target.value) },
          (model?.cases ?? []).map((item) => h('option', { key: item.id, value: item.id }, item.label))),
          h('div', { className: 'cl-actions' },
            h('button', { type: 'submit', className: 'cl-button', disabled: !model?.canStart || !selected || sending || !!problem || latest?.state === 'running' }, '启动用例'),
            latest?.hasReport && h('button', { type: 'button', className: 'cl-button', onClick: () => onOpen(latest.id) }, '查看本次报告'))),
        h('p', { role: 'status', className: 'cl-run-state', 'data-testid': 'cl-run-state' },
          sending ? '正在提交…' : status || (model ? '尚无本窗口运行' : '正在读取运行状态…')),
        (postError || problem || model?.unsafe || model?.limitReached) && h('p', { role: 'alert', className: 'cl-warn' }, postError || problem ||
          (model.unsafe ? '运行结果或清理未确认，已停止接受新运行' : '已达本窗口运行上限')));
    }
    function ComboLab() {
      const [reportId, selectReport] = useState('reduction');
      const [runIndex, selectRun] = useState(0);
      const [result, setResult] = useState(null);
      const [retry, retryRead] = useState(0);
      const catalog = useRunList();
      const visibleRuns = (catalog.model?.runs ?? []).filter((item) => item.hasReport);
      const caseLabel = (id) => catalog.model?.cases.find((item) => item.id === id)?.label ?? text(id);
      useEffect(() => {
        const controller = new AbortController();
        (async () => {
          try {
            const response = await fetch(`${routes}/report?${new URLSearchParams({ report: reportId })}`,
              { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal });
            if (!response.ok) {
              const error = response.status === 401 || response.status === 403 ? '未获授权，无法读取报告'
                : response.status === 422 ? '报告格式无法读取' : '报告不可用';
              if (!controller.signal.aborted) setResult({ id: reportId, error });
              return;
            }
            const data = await response.json();
            if (!controller.signal.aborted) {
              selectRun(data.selectedRun);
              setResult({ id: reportId, data });
            }
          } catch {
            if (!controller.signal.aborted) setResult({ id: reportId, error: '报告不可用' });
          }
        })();
        return () => controller.abort();
      }, [reportId, retry]);
      const current = result?.id === reportId ? result : null;
      const report = current?.data;
      const run = report?.runs[runIndex];
      const verdict = report?.verdict === 'candidate' && report.stopReason === 'unresolved-deletions' ? '可复现候选 · candidate' : label(outcomeText, report?.verdict);
      return h('section', { className: 'combolab5', 'aria-labelledby': 'cl-title', 'data-testid': 'cl-panel' },
        h('style', null, styles), h('h2', { id: 'cl-title' }, 'ComboLab'),
        h(RunControls, { catalog, onOpen: selectReport }),
        h('label', { className: 'cl-label', htmlFor: 'cl-report' }, '报告'),
        h('select', { className: 'cl-select', id: 'cl-report', value: reportId, onChange: (e) => selectReport(e.target.value) },
          h('optgroup', { label: '历史报告' }, reports.map(([id, title]) => h('option', { key: id, value: id }, title))),
          visibleRuns.length > 0 && h('optgroup', { label: '本窗口运行' }, visibleRuns.map((item, index) =>
            h('option', { key: item.id, value: item.id }, `${visibleRuns.length - index}. ${caseLabel(item.caseId)} · 退出 ${item.exitCode}`)))),
        !current && h('p', { role: 'status', className: 'cl-problem' }, '正在读取报告…'),
        current?.error && h('div', { className: 'cl-problem' }, h('p', { role: 'alert' }, current.error),
          h('button', { type: 'button', onClick: () => { setResult(null); retryRead(retry + 1); } }, '重新读取')),
        report && h(React.Fragment, null,
          h('dl', { className: 'cl-grid', 'data-testid': 'cl-summary' },
            fact('报告模式', label({ reduce: '缩减', replay: '复验', matrix: '四组对照' }, report.mode), 'cl-mode'),
            report.mode === 'matrix' ? fact('测试用例', caseLabel(report.caseId), 'cl-case-summary') : fact('候选顺序', order(report.candidate), 'cl-candidate'),
            fact('CLI 结论', verdict, 'cl-verdict'),
            report.mode !== 'matrix' && fact('停止原因', label(stopText, report.stopReason), 'cl-stop'),
            fact(report.mode === 'matrix' ? 'CLI 退出码' : '历史退出码', text(report.exitCode), 'cl-exit')),
          report.runs.length === 0 ? h('p', { className: 'cl-muted' }, '未产生试跑记录') : h('section', { className: 'cl-section', 'aria-labelledby': 'cl-round-title' },
            h('h3', { id: 'cl-round-title' }, `逐轮证据 · ${report.runs.length} 轮`),
            h('label', { className: 'cl-label', htmlFor: 'cl-run' }, '轮次'),
            h('select', { className: 'cl-select', id: 'cl-run', value: runIndex, onChange: (e) => selectRun(Number(e.target.value)) },
              report.runs.map((item, index) => h('option', { key: index, value: index }, roundLabel(item)))),
            run && h(RoundDetails, { report, run }))));
    }
    return {
      name: 'combolab-history', inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register(
          { name: 'settings.section', id: 'combolab-history', label: 'ComboLab', order: 80 }, ComboLab,
        ));
      },
    };
  },
});
