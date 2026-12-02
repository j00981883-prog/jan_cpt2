const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const core = require('../reporting-log-core.js');
const source = fs.readFileSync(path.join(__dirname, '..', 'reporting-log-ui.js'), 'utf8');

function harness(initial = {}) {
  const hooks = [];
  let cursor = 0, effects = [], tree;
  const props = { sched: { startISO: '2026-11-16', days: 50 }, meta: { totalBudget: 100000 }, actuals: {}, isEditor: true, ...initial };
  const React = {
    createElement(type, attributes, ...children) { return { type, props: { ...attributes, children: children.flat(Infinity).filter(value => value !== null && value !== undefined && value !== false) } }; },
    useState(initialValue) {
      const index = cursor++;
      if (!hooks[index]) hooks[index] = { value: typeof initialValue === 'function' ? initialValue() : initialValue };
      return [hooks[index].value, value => { hooks[index].value = typeof value === 'function' ? value(hooks[index].value) : value; }];
    },
    useRef(initialValue) { const index = cursor++; if (!hooks[index]) hooks[index] = { value: { current: initialValue } }; return hooks[index].value; },
    useEffect(callback, deps) {
      const index = cursor++, previous = hooks[index];
      if (!previous || deps.some((value, i) => value !== previous.deps[i])) effects.push(() => {
        if (previous && previous.cleanup) previous.cleanup();
        hooks[index] = { deps, cleanup: callback() };
      });
    }
  };
  const context = { React, JANReportingLog: core, Date, console };
  context.window = context;
  vm.createContext(context); vm.runInContext(source, context);
  function expand(node) {
    if (!node || typeof node !== 'object') return node;
    if (typeof node.type === 'function') return expand(node.type(node.props));
    if (node.props.ref) node.props.ref.current = { focus() {} };
    return { ...node, props: { ...node.props, children: node.props.children.map(expand) } };
  }
  function render(patch) {
    Object.assign(props, patch); cursor = 0; effects = [];
    tree = expand(context.JANReportingLogUI.ReportingLog(props)); effects.forEach(run => run()); return tree;
  }
  function all(predicate, node = tree, found = []) {
    if (node && typeof node === 'object') { if (predicate(node)) found.push(node); node.props.children.forEach(child => all(predicate, child, found)); }
    return found;
  }
  function content(node = tree) { return node && typeof node === 'object' ? node.props.children.map(content).join('') : String(node ?? ''); }
  function button(label) { return all(node => node.type === 'button' && (content(node) === label || node.props['aria-label'] === label))[0]; }
  function click(label) { const item = button(label); assert.ok(item, 'Expected button ' + label); const result = item.props.onClick(); render(); return result; }
  function change(name, value) { const field = all(node => node.props.name === name)[0]; assert.ok(field, 'Expected field ' + name); field.props.onChange({ target: { value } }); render(); }
  function chooseMode(value) { const input = all(node => node.type === 'input' && node.props.type === 'radio' && node.props.value === value)[0]; assert.ok(input); input.props.onChange(); render(); }
  function submit() { const form = all(node => node.type === 'form')[0]; assert.ok(form); const result = form.props.onSubmit({ preventDefault() {} }); render(); return result; }
  function applySaved(value) { render({ actuals: value.actuals, meta: { ...props.meta, reportingLog: { ...props.meta.reportingLog, version: 1, frequency: value.frequency, months: value.months } } }); }
  render();
  return { props, render, all, content, button, click, change, chooseMode, submit, applySaved, unmount() { hooks.forEach(hook => { if (hook.cleanup) hook.cleanup(); }); } };
}

test('monthly periods provide one amount per calendar month and show clipped project dates', async () => {
  let saved;
  const weekly = { 1: { spend: 500, daysLost: 0, note: 'Previous weekly record', extra: true } };
  const ui = harness({ actuals: weekly, meta: { reportingLog: { frequency: 'monthly', months: {} } }, onSave(value) { saved = value; } });
  assert.equal(ui.all(node => node.type === 'article').length, 3);
  assert.match(ui.content(), /November 2026/);
  assert.match(ui.content(), /Nov 16, 2026 – Nov 30, 2026/);
  assert.match(ui.content(), /Jan 1, 2027 – Jan 4, 2027/);
  assert.match(ui.content(), /one amount for each calendar month/);
  ui.click('Edit November 2026');
  ui.change('spend', '12500.50'); ui.change('daysLost', '1.5'); ui.change('note', 'One invoice for November.');
  await ui.submit(); ui.applySaved(saved);
  assert.equal(saved.operation, 'entry'); assert.equal(saved.periodKey, '2026-11');
  assert.equal(saved.entry.spend, 12500.5); assert.equal(saved.entry.daysLost, 1.5);
  assert.equal(saved.months['2026-11'].spend, 12500.5);
  assert.deepEqual(saved.actuals, weekly, 'Monthly saves must not distribute or overwrite weekly amounts');
  assert.match(ui.content(), /\$12,500\.50/);
});

test('frequency is saved explicitly and switching retains both sets of records', async () => {
  let saved, calls = 0;
  const dirty = [];
  const actuals = { 1: { spend: 100, note: 'Weekly' } };
  const months = { '2026-11': { spend: 900, note: 'Monthly', custom: { keep: true } }, '2020-01': { spend: 200 } };
  const ui = harness({ actuals, meta: { reportingLog: { version: 1, frequency: 'weekly', months } }, onSave(value) { calls++; saved = value; }, onDirtyChange(value) { dirty.push(value); } });
  ui.chooseMode('monthly');
  assert.equal(calls, 0);
  assert.equal(dirty.at(-1), true);
  assert.match(ui.content(), /Weekly entries/);
  assert.match(ui.content(), /log below still shows the saved weekly mode/);
  assert.equal(ui.button('Add / edit entry').props.disabled, true);
  ui.click('Add / edit entry');
  assert.equal(ui.all(node => node.type === 'form').length, 0);
  await ui.click('Save frequency'); ui.applySaved(saved);
  assert.equal(saved.operation, 'frequency'); assert.equal(saved.frequency, 'monthly');
  assert.deepEqual(saved.actuals, actuals); assert.deepEqual(saved.months, core.normalize({ months }).months);
  assert.match(ui.content(), /Monthly entries/); assert.equal(dirty.at(-1), false);
});

test('blank spending remains unknown and cannot silently save as zero; explicit zero is preserved', async () => {
  let saved, calls = 0;
  const ui = harness({ onSave(value) { saved = value; calls++; } });
  assert.match(ui.content(), /UnknownRecorded weekly spend/);
  ui.click('Edit Week 1');
  assert.equal(ui.all(node => node.props.name === 'spend')[0].props.value, '');
  await ui.submit(); ui.render();
  assert.equal(calls, 0); assert.match(ui.content(), /Enter actual spend/);
  ui.change('spend', '0'); ui.change('daysLost', '0'); await ui.submit(); ui.applySaved(saved);
  assert.equal(saved.actuals['1'].spend, 0);
  assert.equal(saved.actuals['1'].daysLost, 0, 'Explicit confirmation of zero delay is retained');
  assert.match(ui.content(), /\$0\.00Recorded weekly spend/);
  assert.equal(saved.entry.spend, 0);
});

test('invalid amounts and delays are rejected with an accessible error and a retained draft', async () => {
  let calls = 0;
  const ui = harness({ onSave() { calls++; } });
  ui.click('Edit Week 1'); ui.change('spend', '-2'); ui.change('daysLost', '-1');
  await ui.submit(); ui.render();
  assert.equal(calls, 0); assert.equal(ui.all(node => node.props.role === 'alert').length, 1);
  assert.match(ui.content(), /Spending must be a nonnegative/);
  assert.match(ui.content(), /Days lost must be a nonnegative/);
  assert.equal(ui.all(node => node.props.name === 'spend')[0].props.value, '-2');
});

test('a failed entry save retains the draft, blocks overlapping saves, and retries without changing other periods', async () => {
  let calls = 0, rejectFirst, saved;
  const actuals = { 1: { spend: 1, imported: { retain: true } }, 2: { spend: 25, note: 'Other period' } };
  const before = JSON.stringify(actuals);
  const ui = harness({ actuals, onSave(value) { calls++; saved = value; return calls === 1 ? new Promise((_, reject) => { rejectFirst = reject; }) : Promise.resolve(); } });
  ui.click('Edit Week 1'); ui.change('spend', '100'); ui.change('daysLost', '0');
  const pending = ui.submit(); await ui.submit();
  assert.equal(calls, 1); assert.equal(ui.button('Cancel entry').props.disabled, true);
  ui.chooseMode('monthly'); assert.equal(ui.button('Save frequency'), undefined);
  rejectFirst(new Error('Connection lost')); await pending; ui.render();
  assert.match(ui.content(), /changes are preserved.*Connection lost/);
  assert.equal(ui.all(node => node.props.name === 'spend')[0].props.value, '100');
  await ui.submit(); ui.applySaved(saved);
  assert.equal(calls, 2); assert.equal(saved.actuals['1'].spend, 100);
  assert.deepEqual(saved.actuals['1'].imported, { retain: true });
  assert.deepEqual(saved.actuals['2'], actuals['2']);
  assert.equal(JSON.stringify(actuals), before);
});

test('failed frequency saves retain the chosen mode and can be canceled without changing records', async () => {
  let calls = 0;
  const dirty = [];
  const ui = harness({ onSave() { calls++; throw new Error('Save denied'); }, onDirtyChange(value) { dirty.push(value); } });
  ui.chooseMode('monthly'); await ui.click('Save frequency'); ui.render();
  assert.equal(calls, 1); assert.equal(dirty.at(-1), true); assert.match(ui.content(), /Save denied/);
  assert.equal(ui.all(node => node.props.type === 'radio' && node.props.value === 'monthly')[0].props.checked, true);
  ui.click('Cancel frequency change'); assert.equal(dirty.at(-1), false);
  assert.match(ui.content(), /Weekly entries/); assert.equal(calls, 1);
});

test('viewers cannot mutate entries or frequency, including when permission changes with an open draft', async () => {
  let calls = 0;
  const ui = harness({ isEditor: false, onSave() { calls++; } });
  assert.equal(ui.all(node => node.type === 'button' || node.type === 'input').length, 0);
  assert.match(ui.content(), /View only/);
  ui.render({ isEditor: true }); ui.click('Edit Week 1'); ui.change('spend', '50');
  ui.render({ isEditor: false });
  assert.equal(ui.button('Save entry').props.disabled, true);
  await ui.submit(); ui.change('spend', '75');
  assert.equal(calls, 0); assert.equal(ui.all(node => node.props.name === 'spend')[0].props.value, '50');
  assert.match(ui.content(), /editing access changed/);
});

test('changed schedule dates cannot silently reassign a draft to a different week', async () => {
  let calls = 0;
  const ui = harness({ onSave() { calls++; } });
  ui.click('Edit Week 1'); ui.change('spend', '100');
  ui.render({ sched: { startISO: '2026-12-01', days: 50 } });
  await ui.submit(); ui.render();
  assert.equal(calls, 0); assert.match(ui.content(), /project dates changed/);
  assert.equal(ui.all(node => node.props.name === 'spend')[0].props.value, '100');
});

test('cancel and unmount clear dirty state without persisting the draft', () => {
  const dirty = []; let calls = 0;
  const ui = harness({ onSave() { calls++; }, onDirtyChange(value) { dirty.push(value); } });
  ui.click('Edit Week 1'); ui.change('spend', '900');
  assert.equal(dirty.at(-1), true); ui.click('Cancel entry'); assert.equal(dirty.at(-1), false);
  ui.chooseMode('monthly'); assert.equal(dirty.at(-1), true); ui.unmount(); assert.equal(dirty.at(-1), false);
  assert.equal(calls, 0);
});

test('unknown delay-only entries do not contribute to reported-period totals and labels connect to inputs', () => {
  const ui = harness({ actuals: { 1: { spend: '', daysLost: 20 }, 2: { spend: 100, daysLost: 1 } } });
  const metrics = ui.all(node => node.props.className === 'rl-metric');
  assert.match(ui.content(metrics[2]), /^1Days lost in reported periods$/);
  ui.click('Edit Week 1');
  for (const field of ui.all(node => ['input', 'textarea', 'select'].includes(node.type) && node.props.id)) {
    assert.ok(ui.all(node => node.type === 'label' && node.props.htmlFor === field.props.id).length, 'Visible label for ' + field.props.name);
  }
});

test('monthly mode without valid schedule dates shows an actionable empty state', () => {
  const ui = harness({ sched: { days: 90 }, meta: { reportingLog: { frequency: 'monthly' } } });
  assert.match(ui.content(), /Set the project schedule first/);
  assert.equal(ui.button('Add / edit entry'), undefined);
  assert.match(ui.content(), /UnknownRecorded monthly spend/);
});

test('missing delay in a reported month marks the total incomplete until explicitly confirmed', async () => {
  let saved;
  const ui = harness({ meta: { reportingLog: { frequency: 'monthly', months: {
    '2026-11': { spend: 100, daysLost: 1 }, '2026-12': { spend: 200, daysLost: '' }
  } } }, onSave(value) { saved = value; } });
  const delayMetric = () => ui.all(node => node.props.className === 'rl-metric')[2];
  assert.equal(ui.content(delayMetric()), 'IncompleteDays lost in reported periods');
  ui.click('Edit December 2026'); ui.change('daysLost', '0');
  await ui.submit(); ui.applySaved(saved);
  assert.equal(ui.content(delayMetric()), '1Days lost in reported periods');
  assert.equal(saved.entry.daysLost, 0);
});

test('weekly saves require confirmed days lost while monthly saves retain unknown delay', async () => {
  let saved, calls = 0;
  const weekly = harness({ onSave(value) { calls++; saved = value; } });
  weekly.click('Edit Week 1'); weekly.change('spend', '100');
  await weekly.submit(); weekly.render();
  assert.equal(calls, 0);
  assert.match(weekly.content(), /days lost|required|Days lost/);
  assert.equal(weekly.all(node => node.props.name === 'daysLost')[0].props.value, '');
  weekly.change('daysLost', '0'); await weekly.submit(); weekly.applySaved(saved);
  assert.equal(calls, 1); assert.equal(saved.entry.daysLost, 0);
  const monthly = harness({ meta: { reportingLog: { frequency: 'monthly' } }, onSave(value) { saved = value; } });
  monthly.click('Edit November 2026'); monthly.change('spend', '100');
  await monthly.submit(); monthly.applySaved(saved);
  assert.equal(saved.entry.daysLost, '');
  assert.equal(saved.months['2026-11'].daysLost, '');
});
