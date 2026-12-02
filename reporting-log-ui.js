(function (root) {
  'use strict';
  function h() { return root.React.createElement.apply(root.React, arguments); }
  function record(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  function text(value) { return value == null ? '' : String(value); }
  function known(value) { return typeof value === 'number' && Number.isFinite(value); }
  function numberValue(value) { return text(value).trim() === '' ? '' : Number(value); }
  function money(value) { return known(value) ? value.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }) : 'Unknown'; }
  function date(value) {
    var parsed = new Date(value + 'T12:00:00Z');
    return isNaN(parsed.getTime()) ? text(value) : parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  }
  function range(period) { return period.startISO && period.endISO ? date(period.startISO) + ' – ' + date(period.endISO) : 'Schedule dates not set'; }
  function modeName(mode) { return mode === 'monthly' ? 'Monthly' : 'Weekly'; }
  function periodName(period, frequency) { return frequency === 'monthly' ? period.label : 'Week ' + period.n; }
  function EntryMetric(props) {
    return h('div', { className: 'rl-metric' }, h('strong', null, props.value), h('span', null, props.label));
  }
  function ReportingLog(props) {
    var R = root.React, core = root.JANReportingLog;
    var saved = core.normalize(record(props.meta).reportingLog);
    var model = core.build({ sched: props.sched, meta: props.meta, actuals: props.actuals });
    var rows = model.rows;
    var actuals = record(props.actuals);
    var modeState = R.useState(null), selectedMode = modeState[0], setSelectedMode = modeState[1];
    var periodState = R.useState(''), selectedKey = periodState[0], setSelectedKey = periodState[1];
    var draftState = R.useState(null), draft = draftState[0], setDraft = draftState[1];
    var errorsState = R.useState([]), errors = errorsState[0], setErrors = errorsState[1];
    var busyState = R.useState(''), busy = busyState[0], setBusy = busyState[1];
    var noticeState = R.useState(''), notice = noticeState[0], setNotice = noticeState[1];
    var saving = R.useRef(false), draftRef = R.useRef(null), modeRef = R.useRef(null);
    var latestEditor = R.useRef(props.isEditor), dirtyCallback = R.useRef(props.onDirtyChange);
    var titleRef = R.useRef(null), errorRef = R.useRef(null);
    var prefix = R.useRef('rl-' + Math.random().toString(36).slice(2));
    var mounted = R.useRef(true);
    draftRef.current = draft; modeRef.current = selectedMode;
    latestEditor.current = props.isEditor; dirtyCallback.current = props.onDirtyChange;
    var pendingFrequency = !!selectedMode && selectedMode !== saved.frequency;
    var dirty = !!(draft && draft.dirty) || pendingFrequency;
    var choice = selectedMode || saved.frequency;
    var selected = rows.find(function (row) { return row.key === selectedKey; }) || rows.find(function (row) { return !row.hasActual; }) || rows[0];
    R.useEffect(function () {
      mounted.current = true;
      return function () { mounted.current = false; if (typeof dirtyCallback.current === 'function') dirtyCallback.current(false); };
    }, []);
    R.useEffect(function () { if (typeof dirtyCallback.current === 'function') dirtyCallback.current(dirty); }, [dirty]);
    R.useEffect(function () {
      if (selectedMode && selectedMode === saved.frequency) { modeRef.current = null; setSelectedMode(null); }
    }, [selectedMode, saved.frequency]);
    R.useEffect(function () { if (draft && titleRef.current) titleRef.current.focus(); }, [draft && draft.key]);
    R.useEffect(function () { if (errors.length && errorRef.current) errorRef.current.focus(); }, [errors]);
    function setMode(value) {
      if (!latestEditor.current || saving.current || draftRef.current || !['weekly', 'monthly'].includes(value)) return;
      var next = value === saved.frequency ? null : value;
      modeRef.current = next; setSelectedMode(next); setErrors([]); setNotice('');
    }
    function cancelMode() {
      if (saving.current) return;
      modeRef.current = null; setSelectedMode(null); setErrors([]); setNotice('Frequency change canceled.');
    }
    function begin(period) {
      if (!latestEditor.current || saving.current || draftRef.current || modeRef.current || !period) return;
      var entry = record(saved.frequency === 'monthly' ? saved.months[period.key] : actuals[period.key]);
      var next = { key: period.key, period: period, frequency: saved.frequency, dirty: Object.keys(entry).length === 0,
        entry: Object.assign({}, entry, { spend: entry.spend == null ? '' : entry.spend, daysLost: entry.daysLost == null ? '' : entry.daysLost, note: text(entry.note) }) };
      draftRef.current = next; setDraft(next); setErrors([]); setNotice('');
    }
    function change(name, value) {
      if (!latestEditor.current || saving.current || !draftRef.current) return;
      var next = Object.assign({}, draftRef.current, { dirty: true, entry: Object.assign({}, draftRef.current.entry, { [name]: value }) });
      draftRef.current = next; setDraft(next);
    }
    function cancelEntry() {
      if (saving.current) return;
      draftRef.current = null; setDraft(null); setErrors([]); setNotice('Entry changes canceled.');
    }
    async function persist(kind, payload) {
      if (!latestEditor.current || saving.current) return;
      if (typeof props.onSave !== 'function') { setErrors(['Saving is unavailable. Your changes are still here.']); return; }
      saving.current = true; setBusy(kind); setErrors([]); setNotice('');
      try {
        var result = await props.onSave(payload);
        if (result === false) throw new Error('The save was not confirmed.');
        if (!mounted.current) return;
        if (kind === 'frequency') {
          modeRef.current = null; setSelectedMode(null); setSelectedKey('');
          setNotice(modeName(payload.frequency) + ' reporting saved. Financial totals now use ' + payload.frequency + ' entries.');
        } else {
          draftRef.current = null; setDraft(null); setNotice('Entry saved.');
        }
      } catch (error) {
        if (mounted.current) setErrors(['Could not save. Your changes are preserved. ' + (error && error.message ? error.message : 'Check your connection and try again.')]);
      } finally {
        saving.current = false;
        if (mounted.current) setBusy('');
      }
    }
    function saveFrequency() {
      if (!latestEditor.current || saving.current || draftRef.current || !pendingFrequency) return;
      return persist('frequency', { operation: 'frequency', frequency: choice, months: saved.months, actuals: actuals });
    }
    function saveEntry(event) {
      if (event && event.preventDefault) event.preventDefault();
      if (!latestEditor.current || saving.current || !draftRef.current || modeRef.current) return;
      var currentDraft = draftRef.current;
      var validation = core.validateEntry(currentDraft.entry, currentDraft.frequency);
      if (text(currentDraft.entry.spend).trim() === '') validation = validation.concat(['Enter actual spend for this period. Use 0 only to confirm no spending; unknown periods should remain unreported.']);
      var currentPeriod = rows.find(function (row) { return row.key === currentDraft.key; });
      if (currentDraft.frequency !== saved.frequency || !currentPeriod || currentPeriod.startISO !== currentDraft.period.startISO || currentPeriod.endISO !== currentDraft.period.endISO) validation = validation.concat(['The reporting mode or project dates changed. Cancel this draft and select a current reporting period.']);
      if (validation.length) { setErrors(validation); return; }
      var currentEntry = record(saved.frequency === 'monthly' ? saved.months[currentDraft.key] : actuals[currentDraft.key]);
      var entry = Object.assign({}, currentEntry, currentDraft.entry, {
        spend: numberValue(currentDraft.entry.spend), daysLost: numberValue(currentDraft.entry.daysLost), note: text(currentDraft.entry.note)
      });
      var months = saved.frequency === 'monthly' ? Object.assign({}, saved.months, { [currentDraft.key]: entry }) : saved.months;
      var nextActuals = saved.frequency === 'weekly' ? Object.assign({}, actuals, { [currentDraft.key]: entry }) : actuals;
      return persist('entry', { operation: 'entry', periodKey: currentDraft.key, entry: entry, frequency: saved.frequency, months: months, actuals: nextActuals });
    }
    function field(name, label, type, hint) {
      var id = prefix.current + '-' + name;
      var attributes = { id: id, name: name, value: text(draft.entry[name]), required: name === 'spend' || name === 'daysLost' && draft.frequency === 'weekly', onChange: function (event) { change(name, event.target.value); }, 'aria-describedby': id + '-hint' };
      return h('div', { className: 'rl-field' + (type === 'textarea' ? ' rl-field-wide' : '') },
        h('label', { htmlFor: id }, label),
        type === 'textarea' ? h('textarea', Object.assign({}, attributes, { rows: 3 })) : h('input', Object.assign({}, attributes, { type: 'number', min: 0, step: 'any', inputMode: 'decimal' })),
        h('span', { className: 'rl-hint', id: id + '-hint' }, hint));
    }
    var reported = rows.filter(function (row) { return row.hasActual; });
    var totalSpend = reported.length ? reported.reduce(function (sum, row) { return sum + row.spend; }, 0) : '';
    var delayRows = reported.filter(function (row) { return known(row.daysLost); });
    var daysLostIncomplete = reported.some(function (row) { return !row.daysLostKnown; });
    var daysLost = delayRows.length ? delayRows.reduce(function (sum, row) { return sum + row.daysLost; }, 0) : '';
    var externalStatus = typeof props.saveStatus === 'string' ? props.saveStatus : props.saveStatus && props.saveStatus.message;
    return h('section', { className: 'rl-log', 'aria-label': 'Project progress log' },
      h('header', { className: 'rl-header' }, h('div', null,
        h('p', { className: 'rl-eyebrow' }, 'Project progress'), h('h2', null, 'Progress log'),
        h('p', { className: 'rl-muted' }, saved.frequency === 'monthly' ? 'Enter one amount for each calendar month. You do not need to divide it into weekly entries.' : 'Record spending, days lost, and progress notes for each project week.')),
        !props.isEditor ? h('span', { className: 'rl-viewer' }, 'View only') : null),
      h('section', { className: 'rl-frequency', 'aria-label': 'Reporting frequency' },
        props.isEditor ? h('fieldset', { disabled: !!busy || !!draft, className: 'rl-mode-fieldset' },
          h('legend', null, 'Reporting frequency'),
          h('div', { className: 'rl-mode-options' }, ['weekly', 'monthly'].map(function (mode) {
            return h('label', { key: mode, className: 'rl-radio' + (choice === mode ? ' rl-radio-selected' : '') },
              h('input', { type: 'radio', name: prefix.current + '-frequency', value: mode, checked: choice === mode, onChange: function () { setMode(mode); } }), modeName(mode));
          }))) : h('strong', null, modeName(saved.frequency) + ' reporting'),
        h('p', { className: 'rl-hint' }, 'Financial totals use only the saved reporting frequency. Weekly and monthly entries are kept separately; switching modes retains both sets of entries.'),
        pendingFrequency ? h('div', { className: 'rl-frequency-pending' },
          h('p', null, 'Save to use ' + choice + ' entries for financial totals. The log below still shows the saved ' + saved.frequency + ' mode.'),
          h('div', { className: 'rl-actions' },
            h('button', { type: 'button', className: 'rl-button rl-primary', disabled: !!busy || !props.isEditor, onClick: saveFrequency }, busy === 'frequency' ? 'Saving frequency…' : 'Save frequency'),
            h('button', { type: 'button', className: 'rl-button rl-secondary', disabled: !!busy, onClick: cancelMode }, 'Cancel frequency change'))) : null),
      h('div', { className: 'rl-metrics' },
        h(EntryMetric, { value: money(totalSpend), label: 'Recorded ' + saved.frequency + ' spend' }),
        h(EntryMetric, { value: reported.length + ' of ' + rows.length, label: 'Periods with spend reported' }),
        h(EntryMetric, { value: daysLostIncomplete ? 'Incomplete' : known(daysLost) ? daysLost.toLocaleString('en-US') : 'Unknown', label: 'Days lost in reported periods' })),
      h('p', { className: 'rl-hint' }, 'A period contributes to spending and delay totals after its spending amount is reported. Blank values remain unknown.'),
      h('div', { className: 'rl-live', role: 'status', 'aria-live': 'polite' }, busy ? busy === 'entry' ? 'Saving entry…' : 'Saving reporting frequency…' : notice || externalStatus || ''),
      errors.length ? h('div', { className: 'rl-error', role: 'alert', tabIndex: -1, ref: errorRef }, h('strong', null, 'Review before saving'), h('ul', null, errors.map(function (error, index) { return h('li', { key: index }, error); }))) : null,
      rows.length ? h('div', null,
        rows.some(function (row) { return !row.startISO || !row.endISO; }) ? h('p', { className: 'rl-warning' }, 'Set the project start date to show calendar dates for these reporting periods.') : null,
        props.isEditor ? h('div', { className: 'rl-period-picker' },
          h('div', { className: 'rl-field' }, h('label', { htmlFor: prefix.current + '-period' }, 'Reporting period'),
            h('select', { id: prefix.current + '-period', name: 'reportingPeriod', value: selected ? selected.key : '', disabled: !!draft || !!busy || pendingFrequency, onChange: function (event) { if (!saving.current && !draftRef.current && !modeRef.current) setSelectedKey(event.target.value); } },
              rows.map(function (row) { return h('option', { key: row.key, value: row.key }, periodName(row, saved.frequency) + ' · ' + range(row)); }))),
          h('button', { type: 'button', className: 'rl-button rl-primary', disabled: !!draft || !!busy || pendingFrequency, onClick: function () { begin(selected); } }, 'Add / edit entry')) : null,
        draft ? h('form', { className: 'rl-form', noValidate: true, onSubmit: saveEntry, 'aria-busy': !!busy, 'aria-labelledby': prefix.current + '-entry-title' },
          h('h3', { id: prefix.current + '-entry-title', ref: titleRef, tabIndex: -1 }, periodName(draft.period, saved.frequency)),
          h('p', { className: 'rl-muted' }, range(draft.period)),
          saved.frequency === 'monthly' ? h('p', { className: 'rl-form-tip' }, 'One spending amount covers this month’s project period. The displayed dates are limited to the project schedule.') : null,
          !props.isEditor ? h('p', { className: 'rl-warning' }, 'Your editing access changed. Your draft is retained, but it cannot be saved with view-only access.') : null,
          h('fieldset', { disabled: !!busy || !props.isEditor, className: 'rl-entry-fields' },
            h('legend', { className: 'rl-sr-only' }, 'Period entry'),
            h('div', { className: 'rl-form-grid' },
              field('spend', 'Actual spend ($) — required', 'number', 'Enter the amount for this period, or 0 to confirm no spending. Leave unknown periods unreported.'),
              field('daysLost', draft.frequency === 'weekly' ? 'Days lost — required' : 'Days lost', 'number', draft.frequency === 'weekly' ? 'Enter the days lost for this week, or 0 to confirm no delay.' : 'Leave blank if unknown. Enter 0 only to confirm no days lost.'),
              field('note', 'Progress notes', 'textarea', 'Describe work completed, delays, or context for this period.'))),
          h('div', { className: 'rl-actions' },
            h('button', { type: 'submit', className: 'rl-button rl-primary', disabled: !!busy || !props.isEditor }, busy === 'entry' ? 'Saving entry…' : 'Save entry'),
            h('button', { type: 'button', className: 'rl-button rl-secondary', disabled: !!busy, onClick: cancelEntry }, 'Cancel entry')),
          h('p', { className: 'rl-hint' }, 'Changes are saved only when you select Save entry. Cancel to leave an unknown spending amount unreported.')) : null,
        h('div', { className: 'rl-list-heading' }, h('h3', null, modeName(saved.frequency) + ' entries'), h('span', { className: 'rl-muted' }, 'Dates follow the project schedule')),
        h('div', { className: 'rl-entry-list' }, rows.map(function (row) {
          return h('article', { key: row.key, className: 'rl-entry' + (row.hasActual ? ' rl-entry-recorded' : '') },
            h('div', { className: 'rl-entry-heading' }, h('div', null, h('h4', null, periodName(row, saved.frequency)), h('p', { className: 'rl-muted' }, range(row))),
              h('span', { className: 'rl-entry-status' }, row.hasActual ? 'Spend reported' : 'Spend unknown')),
            h('dl', { className: 'rl-entry-facts' },
              h('div', null, h('dt', null, 'Actual spend'), h('dd', null, row.hasActual ? money(row.spend) : 'Unknown')),
              h('div', null, h('dt', null, 'Days lost'), h('dd', null, known(row.daysLost) ? row.daysLost.toLocaleString('en-US') : 'Unknown'))),
            row.note ? h('p', { className: 'rl-note' }, row.note) : null,
            props.isEditor ? h('button', { type: 'button', className: 'rl-button rl-quiet', disabled: !!draft || !!busy || pendingFrequency, 'aria-label': 'Edit ' + periodName(row, saved.frequency), onClick: function () { begin(row); } }, 'Edit entry') : null);
        }))) : h('div', { className: 'rl-empty' }, h('strong', null, 'Set the project schedule first.'), h('p', null, 'A valid project start date and duration are needed to create dated reporting periods.')));
  }
  root.JANReportingLogUI = { ReportingLog: ReportingLog };
})(typeof window !== 'undefined' ? window : globalThis);
