const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../reporting-log-core.js');
const html = fs.readFileSync(path.join(__dirname, '..', 'JAN_CPT.html'), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
function excerpt(start, end) {
  const from = html.indexOf(start), through = html.indexOf(end, from + start.length);
  assert.ok(from >= 0 && through > from, 'Source marker exists: ' + start);
  return html.slice(from, through);
}
function snapshot() {
  return { meta: { title: 'Sample runway project', totalBudget: 50000, custom: { preserved: true }, reportingLog: { version: 1, frequency: 'weekly', months: { '2026-11': { spend: 15000, daysLost: 1, note: 'November' } } } },
    sched: { startISO: '2026-11-16', days: 50 }, actuals: { 1: { spend: 7000, daysLost: 0, note: 'Week one' } },
    grant: { sections: [] }, payApps: [{ number: 1, workCompleted: 7000 }] };
}
function trackerEnv(options = {}) {
  const original = snapshot(), writes = [], metadata = [], actuals = [], scheduled = [], statuses = [], accepted = [];
  let flushes = 0;
  const context = { isEditor: options.isEditor ?? true, projectId: 'project-1', riskSavePending: { current: false },
    window: { JMAA_CLOUD: { acceptWeeklyEntry(id, key, entry) { accepted.push({ id, key, entry }); } } },
    latestProjectSnapshot: { current: original }, confirmedRiskSnapshot: { current: null },
    setMeta: value => metadata.push(value), setActuals: value => actuals.push(value), setSaveState: value => statuses.push(value),
    saveQueue: { current: { async flush() { flushes++; if (options.flush) await options.flush(); }, schedule(value) { scheduled.push(value); } } },
    async persistProjectReportingLog(id, change, current) {
      writes.push({ id, change, snapshot: current, flushes });
      if (options.persist) return options.persist(id, change, current);
      return { meta: { ...current.meta, reportingLog: { ...current.meta.reportingLog, frequency: change.frequency } }, entry: change.entry };
    }
  };
  vm.createContext(context);
  vm.runInContext(excerpt('  async function saveReportingLog(', '  useEffect('), context);
  return { context, original, writes, metadata, actuals, scheduled, statuses, accepted, get flushes() { return flushes; } };
}
const weeklyChange = () => ({ operation: 'entry', frequency: 'weekly', periodKey: '1', entry: { spend: 7200, daysLost: 1, note: 'Confirmed' }, months: { stale: 'ignored' }, actuals: { stale: 'ignored' } });

test('Tracker flushes prior edits and publishes only the confirmed reporting snapshot', async () => {
  let finish;
  const env = trackerEnv({ persist: () => new Promise(resolve => { finish = resolve; }) });
  const latest = { ...env.original, payApps: [...env.original.payApps, { number: 2, workCompleted: 500 }] };
  env.context.latestProjectSnapshot.current = latest;
  const pending = env.context.saveReportingLog(weeklyChange());
  await new Promise(setImmediate);
  assert.equal(env.flushes, 1); assert.equal(env.writes[0].flushes, 1);
  assert.equal(env.writes[0].snapshot, latest);
  assert.equal(env.metadata.length, 0); assert.equal(env.actuals.length, 0);
  assert.equal(env.accepted.length, 0);
  assert.equal(env.context.latestProjectSnapshot.current, latest, 'An unconfirmed save never publishes optimistically');
  const confirmedMeta = { ...latest.meta, serverVersion: 2 };
  const confirmedEntry = { spend: 7200, daysLost: 1, note: 'Confirmed', serverField: 'retained' };
  finish({ meta: confirmedMeta, entry: confirmedEntry }); await pending;
  const result = env.context.latestProjectSnapshot.current;
  assert.equal(result.meta, confirmedMeta); assert.equal(result.actuals['1'], confirmedEntry);
  assert.equal(result.payApps, latest.payApps); assert.equal(result.grant, latest.grant); assert.equal(result.sched, latest.sched);
  assert.equal(result, env.context.confirmedRiskSnapshot.current);
  assert.equal(env.actuals[0], result.actuals); assert.equal(env.metadata[0], result.meta);
  assert.equal(env.accepted[0].entry, confirmedEntry); assert.equal(env.accepted[0].key, '1');
  assert.equal(env.scheduled.length, 0, 'Narrow log writes must not schedule full project rewrites');
  assert.equal(env.context.riskSavePending.current, false);
});

test('monthly and frequency saves preserve inactive weekly rows exactly', async () => {
  for (const operation of ['entry', 'frequency']) {
    const env = trackerEnv();
    await env.context.saveReportingLog({ operation, frequency: 'monthly', periodKey: '2026-11', entry: { spend: 1234 } });
    assert.equal(env.context.latestProjectSnapshot.current.actuals, env.original.actuals);
    assert.equal(env.actuals[0], env.original.actuals);
    assert.equal(env.context.latestProjectSnapshot.current.meta.reportingLog.frequency, 'monthly');
  }
});

test('viewer access, failed flushes, and failed persistence never publish an unsaved log', async () => {
  for (const options of [{ isEditor: false }, { flush() { throw Error('Offline'); } }, { persist() { throw Error('Conflict'); } }]) {
    const env = trackerEnv(options);
    await assert.rejects(env.context.saveReportingLog(weeklyChange()), /Editor access|Offline|Conflict/);
    assert.equal(env.context.latestProjectSnapshot.current, env.original);
    assert.equal(env.context.confirmedRiskSnapshot.current, null);
    assert.equal(env.metadata.length, 0); assert.equal(env.actuals.length, 0); assert.equal(env.scheduled.length, 0);
    assert.equal(env.context.riskSavePending.current, false);
    if (options.isEditor === false) assert.equal(env.flushes, 0);
  }
});

test('the shared save lock blocks overlapping reporting writes until confirmation', async () => {
  let finish;
  const env = trackerEnv({ flush: () => new Promise(resolve => { finish = resolve; }) });
  const pending = env.context.saveReportingLog(weeklyChange());
  assert.equal(env.context.riskSavePending.current, true);
  await assert.rejects(env.context.saveReportingLog(weeklyChange()), /wait for the current project save/);
  assert.equal(env.writes.length, 0); finish(); await pending;
  assert.equal(env.writes.length, 1); assert.equal(env.context.riskSavePending.current, false);
});

test('a confirmed reporting update skips duplicate financial autosave but later financial changes still save', async () => {
  const env = trackerEnv(); await env.context.saveReportingLog(weeklyChange());
  Object.assign(env.context, env.context.latestProjectSnapshot.current, { loaded: true, firstSave: { current: false } });
  vm.runInContext('function effect(){' + excerpt('    if (!loaded) return;', '  }, [actuals, grant, payApps, sched, meta, loaded, isEditor, projectId]);') + '}', env.context);
  env.context.effect(); assert.equal(env.scheduled.length, 0);
  env.context.payApps = [...env.context.payApps, { number: 2, workCompleted: 50 }];
  env.context.effect(); assert.equal(env.scheduled.length, 1);
});

function persistenceEnv(response) {
  const calls = [], timers = new Map(); let timerId = 0;
  const context = { AbortController, setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); },
    sb: { rpc(name, payload) { const call = { name, payload }; calls.push(call); return { async abortSignal(signal) { call.signal = signal; return typeof response === 'function' ? response(signal) : response; } }; } }
  };
  vm.createContext(context); vm.runInContext(excerpt('async function persistProjectReportingLog(', '// PROJECT_REPORTING_PERSISTENCE_END'), context);
  return { context, calls, timers };
}

test('reporting RPC sends a narrow entry and expected versions, never wholesale client metadata or maps', async () => {
  const original = snapshot(), change = weeklyChange();
  const env = persistenceEnv({ data: { meta: original.meta, entry: change.entry }, error: null });
  await env.context.persistProjectReportingLog('project-1', change, original);
  assert.equal(env.calls[0].name, 'save_project_reporting_log');
  assert.deepEqual(plain(env.calls[0].payload), { p_project_id: 'project-1', p_operation: 'entry', p_frequency: 'weekly', p_period_key: '1',
    p_entry: change.entry, p_expected_log: original.meta.reportingLog, p_expected_entry: original.actuals['1'] });
  assert.equal(env.calls[0].signal.aborted, false); assert.equal(env.timers.size, 0);
  assert.equal(Object.hasOwn(env.calls[0].payload, 'meta'), false);
});

test('monthly RPC uses log comparison only and rejects errors or missing confirmation', async () => {
  const original = snapshot();
  const env = persistenceEnv({ data: { meta: original.meta }, error: null });
  await env.context.persistProjectReportingLog('project-1', { operation: 'entry', frequency: 'monthly', periodKey: '2026-11', entry: { spend: 100 } }, original);
  assert.equal(env.calls[0].payload.p_expected_entry, null);
  for (const response of [{ data: null, error: { message: 'Another editor changed this period.' } }, { data: {}, error: null }, { data: { meta: original.meta }, error: null }]) {
    const failed = persistenceEnv(response);
    await assert.rejects(failed.context.persistProjectReportingLog('project-1', weeklyChange(), original), /Another editor|not confirmed/);
    assert.equal(failed.timers.size, 0);
  }
});

function reportingView(input) {
  const sched = input.sched, meta = input.meta;
  const start = new Date(sched.startISO + 'T12:00:00Z'), end = new Date(start.getTime() + (sched.days - 1) * 86400000);
  const context = { ...input, window: { JANReportingLog: core }, useMemo: fn => fn(),
    parseISO: value => new Date(value + 'T12:00:00Z'), addDays: (value, days) => new Date(value.getTime() + days * 86400000),
    fyTag: () => 'FY27', fyOf: value => value.getUTCFullYear(), cal: { start, end, days: sched.days, fyStart: 10 } };
  vm.createContext(context); vm.runInContext(excerpt('  const reporting = useMemo(', '  /* pay application engine') + '\nglobalThis.result={rows,current};', context);
  return context.result;
}

test('Tracker and portfolio calculations use only the active frequency and honor clipped monthly dates', () => {
  const input = snapshot(); input.meta.reportingLog.frequency = 'monthly';
  input.actuals['1'].spend = 999999;
  const view = reportingView(input);
  assert.equal(view.rows.length, 3); assert.equal(view.rows[0].days, 15);
  assert.equal(view.rows[0].plan, 15000); assert.equal(view.rows[2].plan, 4000);
  assert.equal(view.current.cumActual, 15000); assert.equal(view.current.loggedCount, 1); assert.equal(view.current.frequency, 'monthly');
  const context = { window: { JANReportingLog: core } };
  vm.createContext(context); vm.runInContext(excerpt('function summarize(p)', 'function projectCategory('), context);
  const project = { meta: input.meta, sched: input.sched, _wk: [{ week_no: 1, spend: 999999, days_lost: 2 }] };
  const monthly = context.summarize(project);
  assert.equal(monthly.spend, 15000); assert.equal(monthly.logged, 1); assert.equal(monthly.daysLost, 1);
  const weekly = context.summarize({ ...project, meta: { ...project.meta, reportingLog: { ...project.meta.reportingLog, frequency: 'weekly' } } });
  assert.equal(weekly.spend, 999999); assert.equal(weekly.daysLost, 2);
});

test('monthly spending with unknown delay raises Schedule to amber and explains the incomplete risk rating', () => {
  const input = snapshot(); input.meta.reportingLog.frequency = 'monthly';
  input.meta.reportingLog.months['2026-11'].daysLost = '';
  const view = reportingView(input);
  assert.equal(view.current.daysLostIncomplete, true);
  const context = { current: view.current, meta: input.meta, grant: { sections: [], safetyIncidents: 0 },
    pay: { receivedCount: 1, submittedCount: 1, pendingAmount: 0 }, useMemo: fn => fn(),
    fmtPct: value => String(value * 100) + '%', fmtMoney: value => '$' + value };
  vm.createContext(context);
  vm.runInContext(excerpt('const GRANT_MILESTONES =', 'const TUTORIAL_STEPS =') +
    excerpt('  const execSum = useMemo(', '  const hardStop =') +
    excerpt('function buildProjectRiskExplanation(', '// PROJECT_RISK_DETAILS_END') +
    '\nglobalThis.result={execSum,explanation:buildProjectRiskExplanation({execSum,grant,meta,current,pay})};', context);
  const schedule = context.result.execSum.rows.find(row => row[0] === 'Schedule');
  assert.deepEqual(Array.from(schedule), ['Schedule', 'amber', 'Delay information incomplete']);
  assert.equal(context.result.explanation.level, 'Moderate');
  const detail = context.result.explanation.attention.find(item => item.label === 'Schedule');
  assert.match(detail.reason, /no days-lost value.*not been verified/);
  assert.match(detail.action, /0 to confirm no delay/);
});

test('monthly CSV contains only calendar-month rows and leaves unknown amounts and delays blank', () => {
  const input = snapshot(); input.meta.reportingLog.frequency = 'monthly'; input.actuals['1'].spend = 999999;
  input.meta.reportingLog.months['2026-11'].daysLost = '';
  const view = reportingView(input); let csv;
  const context = { ...view, grant: {}, grantSections: () => [], expandItems: () => [], pay: { list: [] }, download(content) { csv = content; }, say() {} };
  vm.runInNewContext(excerpt('  const exportCSV = () => {', '  const importJSON = file => {') + '\nexportCSV();', context);
  const lines = csv.split('\n');
  assert.equal(lines[0], 'MONTHLY LOG');
  assert.equal(lines[2].split(',')[0], 'November 2026');
  assert.equal(lines[2].split(',')[9], '');
  assert.equal(lines[3].split(',')[5], '');
  assert.equal(lines.filter(line => /^(November|December|January) 20/.test(line)).length, 3);
  assert.doesNotMatch(csv, /999999/);
});

test('monthly mode rejects legacy AI weekly proposals and bulk weekly updates before mutations', () => {
  const context = {};
  vm.createContext(context); vm.runInContext(excerpt('function validateAIChanges(', 'function aiChangeBefore('), context);
  assert.throws(() => context.validateAIChanges([{ type: 'week', week: 1, spend: 100 }], { meta: { reportingLog: { frequency: 'monthly' } } }), /monthly reporting/);
  const notices = [], updates = [];
  Object.assign(context, { riskSavePending: { current: false }, meta: { reportingLog: { frequency: 'monthly' } }, updateOps: { weeks: [{ n: 1, spend: 100 }] }, updateItems: ['one'], say: value => notices.push(value), setActuals: value => updates.push(value) });
  vm.runInContext(excerpt('  const applyUpdate = () => {', '  const download =') + '\napplyUpdate();', context);
  assert.equal(updates.length, 0); assert.match(notices[0], /monthly reporting/);
});

function all(node) { return Array.isArray(node) ? node.flatMap(all) : node && typeof node === 'object' ? [node, ...node.children.flatMap(all)] : []; }
test('S-curve coordinates stay finite with zero budgets and correctly end at the partial-period budget', () => {
  const context = { useState: () => [true, () => {}], useEffect() {}, fmtCompact: String, fmtMoney: String, fmtPct: String,
    React: { createElement: (tag, props, ...children) => ({ tag, props: props || {}, children }) } };
  vm.createContext(context); vm.runInContext(excerpt('function SCurve(', '/* ================= main ================= */'), context);
  const input = snapshot(); input.meta.reportingLog.frequency = 'monthly';
  for (const budget of [0, 50000]) {
    const meta = { ...input.meta, totalBudget: budget }, view = reportingView({ ...input, meta });
    const tree = context.SCurve({ rows: view.rows, cal: {}, meta });
    assert.doesNotMatch(JSON.stringify(tree), /NaN|Infinity/);
    const line = all(tree).find(node => node.tag === 'path' && node.props.stroke === '#9BB6CE');
    if (budget === 50000) assert.match(line.props.d, /L606\.0 31\.8$/, 'Plan reaches the full budget after the final partial month');
  }
  const empty = context.SCurve({ rows: [], cal: {}, meta: { totalBudget: 0 } });
  assert.doesNotMatch(JSON.stringify(empty), /NaN|Infinity/);
});
