(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.JANReportingLog = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : null, function () {
  'use strict';

  const DAY = 86400000;
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const empty = value => value == null || typeof value === 'string' && value.trim() === '';
  const finite = value => Number.isFinite(value) ? value : null;

  function number(value) {
    if (empty(value) || !['number', 'string'].includes(typeof value)) return null;
    if (typeof value === 'string' && !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  function nonnegative(value) {
    const parsed = number(value);
    return parsed !== null && parsed >= 0 ? parsed : null;
  }
  function dateMillis(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const parsed = Date.parse(value + 'T00:00:00.000Z');
    return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value ? parsed : null;
  }
  const iso = millis => new Date(millis).toISOString().slice(0, 10);
  function localISO(date) {
    return String(date.getFullYear()).padStart(4, '0') + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
  }
  function duration(sched) {
    const days = number(sched?.days);
    return days !== null && Number.isInteger(days) && days >= 1 && days <= 36600 ? days : null;
  }
  function entry(raw) {
    const source = isRecord(raw) ? raw : {};
    return { ...source, spend: empty(source.spend) ? '' : source.spend,
      ...(Object.prototype.hasOwnProperty.call(source, 'daysLost') ? { daysLost: empty(source.daysLost) ? '' : source.daysLost } : {}),
      note: typeof source.note === 'string' ? source.note : '' };
  }
  function normalize(raw) {
    const source = isRecord(raw) ? raw : {};
    // Preserve all persisted month keys and extension fields; only scheduled
    // calendar-month keys are read by build. Changing modes cannot erase data.
    const months = isRecord(source.months) ? Object.fromEntries(Object.entries(source.months).map(([key, value]) => [key, entry(value)])) : {};
    return { ...source, version: 1, frequency: source.frequency === 'monthly' ? 'monthly' : 'weekly', months };
  }

  function periods(sched, frequency = 'weekly') {
    const schedule = isRecord(sched) ? sched : {};
    const days = duration(schedule), start = dateMillis(schedule.startISO);
    if (days === null || frequency === 'monthly' && start === null) return [];
    if (frequency !== 'monthly') {
      return Array.from({ length: Math.ceil(days / 7) }, (_, index) => {
        const length = Math.min(7, days - index * 7);
        const from = start === null ? '' : iso(start + index * 7 * DAY);
        const through = start === null ? '' : iso(start + (index * 7 + length - 1) * DAY);
        return { key: String(index + 1), n: index + 1, startISO: from, endISO: through,
          label: from ? from + ' – ' + through : 'Week ' + (index + 1), days: length };
      });
    }
    const end = start + (days - 1) * DAY, result = [];
    let cursor = start;
    while (cursor <= end) {
      const date = new Date(cursor), next = new Date(cursor);
      next.setUTCDate(1);
      next.setUTCMonth(next.getUTCMonth() + 1);
      const through = Math.min(end, next.getTime() - DAY);
      const from = iso(cursor);
      result.push({ key: from.slice(0, 7), n: result.length + 1, startISO: from, endISO: iso(through),
        label: MONTHS[date.getUTCMonth()] + ' ' + date.getUTCFullYear(), days: Math.round((through - cursor) / DAY) + 1 });
      cursor = through + DAY;
    }
    return result;
  }

  function validateEntry(raw, frequency = 'weekly') {
    const item = isRecord(raw) ? raw : {};
    const messages = [];
    if (empty(item.spend)) messages.push('Enter spending for the period, using 0 when no spending was recorded.');
    if (!empty(item.spend) && nonnegative(item.spend) === null) messages.push('Spending must be a nonnegative finite number.');
    if (frequency !== 'monthly' && empty(item.daysLost)) messages.push('Enter days lost for the week, using 0 when no days were lost.');
    if (!empty(item.daysLost) && nonnegative(item.daysLost) === null) messages.push('Days lost must be a nonnegative finite number.');
    if (item.note != null && typeof item.note !== 'string') messages.push('Notes must be text.');
    return messages;
  }

  function calendar(sched, today) {
    const days = duration(sched), start = dateMillis(sched?.startISO);
    const todayISO = today === undefined ? localISO(new Date()) : today instanceof Date ? localISO(today) : today;
    const now = dateMillis(todayISO), plannedWeeks = days === null ? 0 : Math.ceil(days / 7);
    if (start === null || days === null || now === null) return { label: 'Schedule dates unavailable', currentWeek: null, plannedWeeks, elapsedDays: null, elapsedPct: null, status: 'Unknown' };
    const end = start + (days - 1) * DAY;
    const elapsedDays = Math.max(0, Math.min(days, Math.round((now - start) / DAY) + 1));
    const currentWeek = elapsedDays === 0 ? 0 : Math.min(plannedWeeks, Math.ceil(elapsedDays / 7));
    const status = now < start ? 'Not started' : now > end ? 'Past planned finish' : 'In progress';
    return { label: status === 'In progress' ? 'Week ' + currentWeek + ' of ' + plannedWeeks : status,
      currentWeek, plannedWeeks, elapsedDays, elapsedPct: elapsedDays / days * 100, status };
  }

  function build({ sched = {}, meta = {}, actuals = {}, today } = {}) {
    const schedule = isRecord(sched) ? sched : {}, project = isRecord(meta) ? meta : {};
    const reporting = normalize(project.reportingLog), frequency = reporting.frequency;
    const spans = periods(schedule, frequency), totalDays = spans.reduce((sum, period) => sum + period.days, 0);
    const records = frequency === 'monthly' ? reporting.months : isRecord(actuals) ? actuals : {};
    const budget = nonnegative(project.totalBudget), budgetLimit = nonnegative(project.budgetVarianceLimit), delayLimit = nonnegative(project.timeVarianceLimitPerWeek);
    let cumulativeSpend = 0, cumulativeDelay = 0, loggedDays = 0, loggedCount = 0;
    const rows = spans.map(period => {
      const source = entry(records[period.key]), spend = nonnegative(source.spend), daysLost = nonnegative(source.daysLost);
      const hasActual = spend !== null;
      if (hasActual) { cumulativeSpend += spend; cumulativeDelay += daysLost ?? 0; loggedDays += period.days; loggedCount++; }
      const cumActual = finite(cumulativeSpend), cumDaysLost = finite(cumulativeDelay);
      const planned = budget === null ? null : budget * (period.days / totalDays);
      const cumPlan = budget === null ? null : budget * (loggedDays / totalDays);
      const weekVariance = !hasActual || planned === null ? null : planned > 0 ? finite((spend - planned) / planned) : spend === 0 ? 0 : null;
      const cumVariance = cumActual === null || cumPlan === null ? null : cumPlan > 0 ? finite((cumActual - cumPlan) / cumPlan) : cumActual === 0 ? 0 : null;
      const daysPerWeek = cumDaysLost === null ? null : loggedDays ? finite(cumDaysLost / (loggedDays / 7)) : 0;
      return { ...period, hasActual, spendKnown: hasActual, daysLostKnown: daysLost !== null, spend: spend ?? '', daysLost: daysLost ?? '', note: source.note,
        plan: planned, cumActual, cumPlan, cumDaysLost, weekVariance, cumVariance, daysPerWeek,
        weekBreach: hasActual && (planned === 0 && spend > 0 || budgetLimit !== null && weekVariance !== null && weekVariance > budgetLimit),
        cumBreach: hasActual && (cumPlan === 0 && cumActual > 0 || budgetLimit !== null && cumVariance !== null && cumVariance > budgetLimit) };
    });
    const last = rows[rows.length - 1], time = calendar(schedule, today);
    const cumActual = last ? last.cumActual : 0, cumPlan = last ? last.cumPlan : budget === null ? null : 0;
    const cumVariance = last ? last.cumVariance : budget === null ? null : 0, cumDaysLost = last ? last.cumDaysLost : 0, daysPerWeek = last ? last.daysPerWeek : 0;
    const forecastAtCompletion = loggedDays && cumActual !== null ? finite(cumActual / loggedDays * totalDays) : null;
    const current = {
      weeksComplete: loggedCount, loggedCount, periodCount: spans.length, loggedDays,
      cumActual, cumPlan, cumVariance, cumDaysLost, daysPerWeek,
      budgetBreach: budget === 0 && cumActual > 0 || budgetLimit !== null && cumVariance !== null && cumVariance > budgetLimit,
      scheduleBreach: delayLimit !== null && daysPerWeek !== null && daysPerWeek > delayLimit,
      forecastAtCompletion, remaining: budget === null || cumActual === null ? null : finite(budget - cumActual),
      pctComplete: time.elapsedPct,
      varianceDollars: cumPlan === null || cumActual === null ? null : finite(cumActual - cumPlan),
      projectedOverrun: forecastAtCompletion === null || budget === null ? null : finite(forecastAtCompletion - budget)
    };
    return { frequency, periods: spans, rows, current, calendar: time };
  }

  return Object.freeze({ periods, normalize, build, validateEntry });
});
