const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const log = require('../reporting-log-core.js');

const base = () => ({ sched: { startISO: '2026-11-01', days: 10 }, meta: { totalBudget: 100, budgetVarianceLimit: 0.05, timeVarianceLimitPerWeek: 1 }, actuals: {}, today: '2026-11-05' });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} should equal ${expected}`);

test('weekly periods cover the inclusive schedule once and clip the final partial week', () => {
  const result = log.periods({ startISO: '2026-11-01', days: 10 });
  assert.deepEqual(result.map(({ key, n, startISO, endISO, days }) => ({ key, n, startISO, endISO, days })), [
    { key: '1', n: 1, startISO: '2026-11-01', endISO: '2026-11-07', days: 7 },
    { key: '2', n: 2, startISO: '2026-11-08', endISO: '2026-11-10', days: 3 }
  ]);
  assert.equal(log.periods({ startISO: '2026-11-01', days: 1 })[0].days, 1);
  assert.equal(log.periods({ startISO: '2026-11-01', days: 14 }).length, 2);
});

test('monthly periods follow real calendar months, leap days, and clipped schedule boundaries', () => {
  const result = log.periods({ startISO: '2028-01-20', days: 46 }, 'monthly');
  assert.deepEqual(result.map(item => [item.key, item.startISO, item.endISO, item.days]), [
    ['2028-01', '2028-01-20', '2028-01-31', 12],
    ['2028-02', '2028-02-01', '2028-02-29', 29],
    ['2028-03', '2028-03-01', '2028-03-05', 5]
  ]);
  assert.equal(result[1].label, 'February 2028');
  assert.deepEqual(log.periods({ startISO: '2026-12-20', days: 22 }, 'monthly').map(item => [item.key, item.days]), [['2026-12', 12], ['2027-01', 10]]);
});

test('civil-date periods do not gain or lose days across daylight-saving changes', () => {
  assert.deepEqual(log.periods({ startISO: '2026-03-01', days: 31 }, 'monthly').map(item => [item.startISO, item.endISO, item.days]), [['2026-03-01', '2026-03-31', 31]]);
  assert.deepEqual(log.periods({ startISO: '2026-03-05', days: 10 }).map(item => [item.startISO, item.endISO, item.days]), [['2026-03-05', '2026-03-11', 7], ['2026-03-12', '2026-03-14', 3]]);
  assert.equal(log.periods({ startISO: '2026-11-01', days: 30 }, 'monthly')[0].days, 30);
});

test('invalid durations are unknown rather than clamped into a fabricated baseline', () => {
  for (const days of [undefined, null, '', ' ', 0, -7, 1.5, 36601, Infinity, NaN, false, {}, 'abc']) assert.deepEqual(log.periods({ startISO: '2026-01-01', days }), []);
  assert.equal(log.periods({ startISO: '2026-01-01', days: 36600 }).reduce((sum, item) => sum + item.days, 0), 36600);
  assert.equal(log.periods({ startISO: '2026-01-01', days: '10' }).length, 2);
});

test('legacy weekly calculations retain known duration when dates are missing; monthly needs a valid start date', () => {
  for (const startISO of ['', undefined, '2026-02-30', '11/01/2026']) {
    const input = base(); input.sched.startISO = startISO; input.actuals = { 1: { spend: 70 } };
    const weekly = log.build(input);
    assert.equal(weekly.rows.length, 2); assert.equal(weekly.rows[0].startISO, ''); assert.equal(weekly.rows[0].endISO, '');
    assert.equal(weekly.current.cumPlan, 70); assert.equal(weekly.current.forecastAtCompletion, 100);
    assert.equal(weekly.calendar.status, 'Unknown'); assert.equal(weekly.calendar.elapsedPct, null);
    input.meta.reportingLog = { frequency: 'monthly', months: { '2026-11': { spend: 100 } } };
    assert.equal(log.build(input).rows.length, 0); assert.equal(log.build(input).current.forecastAtCompletion, null);
  }
});

test('each monthly entry represents the whole clipped month and is never repeated as weekly spending', () => {
  const input = { ...base(), sched: { startISO: '2026-10-15', days: 47 }, meta: { ...base().meta, totalBudget: 470, reportingLog: { frequency: 'monthly', months: { '2026-10': { spend: '170', daysLost: 1 }, '2026-11': { spend: 300, daysLost: 1 } } } }, actuals: { 1: { spend: 999999, daysLost: 99 } } };
  const result = log.build(input);
  assert.equal(result.frequency, 'monthly'); assert.equal(result.current.loggedCount, 2); assert.equal(result.current.loggedDays, 47);
  assert.equal(result.current.cumActual, 470); assert.equal(result.current.cumPlan, 470); assert.equal(result.current.forecastAtCompletion, 470);
  assert.equal(result.current.cumDaysLost, 2); near(result.current.daysPerWeek, 14 / 47);
  assert.deepEqual(result.rows.map(item => item.spend), [170, 300]);
});

test('weekly mode ignores retained monthly entries and out-of-schedule weekly rows', () => {
  const input = base();
  input.meta.reportingLog = { frequency: 'weekly', months: { '2026-11': { spend: 9999, daysLost: 99 } } };
  input.actuals = { 1: { spend: 70, daysLost: 0 }, 2: { spend: 30, daysLost: 1 }, 3: { spend: 9999, daysLost: 99 } };
  const result = log.build(input);
  assert.equal(result.current.cumActual, 100); assert.equal(result.current.cumPlan, 100); assert.equal(result.current.cumDaysLost, 1);
  assert.equal(result.current.periodCount, 2); assert.equal(result.current.loggedCount, 2); assert.equal(result.current.loggedDays, 10);
});

test('gaps use only logged period days for plan, forecast, variance, and delay rate', () => {
  const input = { ...base(), sched: { startISO: '2026-11-01', days: 21 }, meta: { ...base().meta, totalBudget: 210 }, actuals: { 3: { spend: 80, daysLost: 2 } } };
  const result = log.build(input);
  assert.equal(result.current.cumPlan, 70); assert.equal(result.current.cumActual, 80); assert.equal(result.current.forecastAtCompletion, 240);
  assert.equal(result.current.loggedDays, 7); assert.equal(result.current.daysPerWeek, 2); near(result.current.cumVariance, 10 / 70);
  assert.equal(result.current.budgetBreach, true); assert.equal(result.current.scheduleBreach, true);
  assert.equal(result.rows[2].weekBreach, true); assert.equal(result.rows[0].weekBreach, false); assert.equal(result.rows[0].weekVariance, null);
});

test('a partial final weekly period uses its actual days rather than a full weekly allocation', () => {
  const input = base(); input.actuals = { 2: { spend: 30, daysLost: 3 } };
  const result = log.build(input);
  assert.equal(result.current.loggedDays, 3); assert.equal(result.current.cumPlan, 30); assert.equal(result.current.forecastAtCompletion, 100);
  assert.equal(result.current.daysPerWeek, 7); assert.equal(result.current.cumVariance, 0); assert.equal(result.rows[1].weekVariance, 0);
});

test('blank or malformed spending is unknown and an explicit zero is a recorded amount', () => {
  for (const spend of [undefined, null, '', ' ', false, 'not known', -1, Infinity]) {
    const input = base(); input.actuals = { 1: { spend, daysLost: 3 } };
    const result = log.build(input);
    assert.equal(result.rows[0].hasActual, false); assert.equal(result.rows[0].spend, ''); assert.equal(result.rows[0].daysLostKnown, true);
    assert.equal(result.current.loggedDays, 0); assert.equal(result.current.cumDaysLost, 0); assert.equal(result.current.forecastAtCompletion, null);
  }
  const zero = log.build({ ...base(), actuals: { 1: { spend: '0', daysLost: '' } } });
  assert.equal(zero.rows[0].hasActual, true); assert.equal(zero.rows[0].spendKnown, true); assert.equal(zero.rows[0].spend, 0);
  assert.equal(zero.rows[0].daysLost, ''); assert.equal(zero.rows[0].daysLostKnown, false);
  assert.equal(zero.current.forecastAtCompletion, 0); assert.equal(zero.current.loggedDays, 7); assert.equal(zero.current.cumVariance, -1);
});

test('calendar progress follows today with no entries and clearly identifies a past planned finish', () => {
  const input = base();
  const before = log.build({ ...input, today: '2026-10-31' });
  assert.equal(before.calendar.status, 'Not started'); assert.equal(before.calendar.currentWeek, 0); assert.equal(before.current.pctComplete, 0);
  const start = log.build({ ...input, today: '2026-11-01' });
  assert.equal(start.calendar.elapsedDays, 1); assert.equal(start.calendar.currentWeek, 1); assert.equal(start.current.pctComplete, 10);
  const nextWeek = log.build({ ...input, today: '2026-11-08' });
  assert.equal(nextWeek.calendar.label, 'Week 2 of 2'); assert.equal(nextWeek.calendar.elapsedDays, 8); assert.equal(nextWeek.current.pctComplete, 80);
  assert.equal(nextWeek.current.loggedCount, 0); assert.equal(nextWeek.current.forecastAtCompletion, null);
  assert.equal(log.build({ ...input, today: '2026-11-10' }).calendar.status, 'In progress');
  const after = log.build({ ...input, today: '2027-01-01' });
  assert.equal(after.calendar.label, 'Past planned finish'); assert.equal(after.calendar.elapsedDays, 10); assert.equal(after.calendar.currentWeek, 2); assert.equal(after.current.pctComplete, 100);
});

test('missing budget leaves financial variance unknown and no-entry forecasts remain unknown', () => {
  const input = base(); delete input.meta.totalBudget; input.actuals = { 1: { spend: 70 } };
  const result = log.build(input);
  assert.equal(result.current.cumActual, 70); assert.equal(result.current.cumPlan, null); assert.equal(result.current.cumVariance, null);
  assert.equal(result.current.remaining, null); assert.equal(result.current.projectedOverrun, null); assert.equal(result.current.budgetBreach, false);
  assert.equal(result.current.forecastAtCompletion, 100, 'A spend-rate forecast can be calculated without a budget');
  assert.equal(log.build(base()).current.forecastAtCompletion, null);
});

test('save validation requires explicit spending and weekly delay while monthly delay can remain unknown', () => {
  for (const value of [0, '0', 12.5, '12.5']) assert.deepEqual(log.validateEntry({ spend: value, daysLost: value }, 'monthly'), []);
  for (const value of [undefined, null, '', ' ']) {
    assert.ok(log.validateEntry({ spend: value, daysLost: 0 }, 'monthly').some(message => /Enter spending/.test(message)));
    assert.deepEqual(log.validateEntry({ spend: 0, daysLost: value }, 'monthly'), []);
  }
  for (const value of [undefined, null, '', ' ']) assert.ok(log.validateEntry({ spend: 0, daysLost: value }, 'weekly').some(message => /Enter days lost/.test(message)));
  assert.deepEqual(log.validateEntry({ spend: 0, daysLost: 0 }, 'weekly'), []);
  for (const value of [-1, '-0.01', Infinity, NaN, true, false, [], {}, '1,000', '0x10']) {
    assert.equal(log.validateEntry({ spend: value, daysLost: value }).length, 2);
  }
  assert.ok(log.validateEntry({ note: 42 }).some(message => /Notes/.test(message)));
});

test('positive spending against a known zero budget triggers a breach without inventing a variance percentage', () => {
  const input = base(); input.meta.totalBudget = 0; input.actuals = { 1: { spend: 1, daysLost: 0 } };
  const result = log.build(input);
  assert.equal(result.rows[0].plan, 0); assert.equal(result.rows[0].weekVariance, null); assert.equal(result.rows[0].weekBreach, true);
  assert.equal(result.current.cumVariance, null); assert.equal(result.current.budgetBreach, true);
});

test('normalization and derivation preserve inactive data, unknown fields, blanks, and input immutability', () => {
  const input = base();
  input.meta.reportingLog = { version: 1, frequency: 'monthly', extension: { source: 'import' }, months: { '2026-11': { spend: '', daysLost: '', note: 'Pending', extra: true }, '2027-01': { spend: 500, note: 'Retained outside schedule' } } };
  input.actuals = { 1: { spend: 10, daysLost: 2, note: 'Retained weekly amount' } };
  const before = JSON.stringify(input);
  function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } }
  freeze(input);
  const normalized = log.normalize(input.meta.reportingLog); log.build(input);
  assert.deepEqual(normalized.extension, { source: 'import' }); assert.equal(normalized.months['2026-11'].extra, true);
  assert.equal(normalized.months['2026-11'].spend, ''); assert.equal(normalized.months['2027-01'].spend, 500);
  assert.notEqual(normalized.months, input.meta.reportingLog.months); assert.equal(JSON.stringify(input), before);
  for (const raw of [null, [], false, {}, { frequency: 'bad', months: [] }]) { const result = log.normalize(raw); assert.equal(result.frequency, 'weekly'); assert.deepEqual(result.months, {}); }
});

test('overflow remains unknown rather than becoming a fabricated zero or infinite forecast', () => {
  const result = log.build({ ...base(), sched: { startISO: '2026-11-01', days: 14 }, actuals: { 1: { spend: 1e308, daysLost: 1e308 }, 2: { spend: 1e308, daysLost: 1e308 } } });
  assert.equal(result.current.cumActual, null); assert.equal(result.current.cumDaysLost, null); assert.equal(result.current.forecastAtCompletion, null); assert.equal(result.current.remaining, null);
});

test('UMD exposes browser and server globals and default today uses the local civil date', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'reporting-log-core.js'), 'utf8');
  class LocalDate extends Date { constructor(value) { super(value === undefined ? '2026-11-02T01:00:00Z' : value); } getFullYear() { return 2026; } getMonth() { return 10; } getDate() { return 1; } }
  const browser = { window: {}, Date: LocalDate }; vm.createContext(browser); vm.runInContext(source, browser);
  assert.equal(typeof browser.window.JANReportingLog.build, 'function');
  const input = base(); delete input.today;
  assert.equal(browser.window.JANReportingLog.build(input).calendar.elapsedDays, 1);
  const server = {}; vm.createContext(server); vm.runInContext(source, server); assert.equal(typeof server.JANReportingLog.build, 'function');
});
