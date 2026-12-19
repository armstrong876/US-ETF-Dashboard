/* ucits-core.js — shared, side-effect-free helpers for the UCITS pages (list, fund page, PDF).
   Browser: window.UcitsCore. Node (tests): module.exports. */
(function (root) {
  'use strict';

  function norm(s) { return String(s == null ? '' : s).trim().toLowerCase(); }

  // Domicile filter values: 'LU' (Luxembourg), 'IE' (Ireland), 'Other', '' (all)
  function domicileCode(f) {
    const p = String(f.isin || '').slice(0, 2);
    return p === 'LU' || p === 'IE' ? p : 'Other';
  }

  function filterFunds(funds, f) {
    f = f || {};
    const q = norm(f.q);
    return funds.filter(x =>
      (!f.house || x.fund_house === f.house) &&
      (!f.category || x.category === f.category) &&
      (!f.assetClass || x.asset_class === f.assetClass) &&
      (!f.domicile || domicileCode(x) === f.domicile) &&
      (!q || norm(x.name).includes(q) || norm(x.isin).includes(q)));
  }

  function csvField(v) {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  // UTF-8 BOM + CRLF so Excel opens accents and columns correctly.
  function toCsv(columns, rows) {
    return '﻿' + [columns].concat(rows).map(r => r.map(csvField).join(',')).join('\r\n');
  }

  function csvFileName(tab, asOf) { return 'UCITS ' + tab + ' (' + (asOf || '') + ').csv'; }

  // Value on or before each target date; null before the source starts, and null more than
  // `maxGapDays` after the source's last date (a stale fund or a failed index feed must not be drawn
  // flat to today as if it were a 0% return). Dates are ISO strings.
  function alignToDates(srcDates, srcValues, targetDates, maxGapDays) {
    const gap = maxGapDays == null ? 5 : maxGapDays;
    const last = srcDates.length ? srcDates[srcDates.length - 1] : null;
    const out = [];
    let j = -1;
    for (const t of targetDates) {
      while (j + 1 < srcDates.length && srcDates[j + 1] <= t) j++;
      out.push(j >= 0 && !(t > last && daysBetween(last, t) > gap) ? srcValues[j] : null);
    }
    return out;
  }

  // "X is a UCITS fund from H in the C category, domiciled in D." (no article/case problems)
  function fundIntro(f) {
    const dom = f.domicile && f.domicile !== '—' ? `, domiciled in ${f.domicile}` : '';
    return `${f.name} is a UCITS fund from ${f.fund_house} in the ${f.category || 'UCITS'} category${dom}.`;
  }

  function normaliseFrom(values, startIdx) {
    let base = null;
    for (let i = startIdx; i < values.length; i++) { if (values[i] != null) { base = values[i]; break; } }
    return values.map((v, i) => (i < startIdx || v == null || !base) ? null : v / base * 100);
  }

  function round2(v) { return Math.round(v * 100) / 100; }

  function idxOnOrBefore(dates, iso) {
    let i = -1;
    for (let k = 0; k < dates.length && dates[k] <= iso; k++) i = k;
    return i;
  }

  function daysBetween(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }

  // Summary row for the Performance comparison tab / its CSV.
  function comparisonSummary(fund, startISO, endISO) {
    const d = fund.dates || [], v = fund.values || [];
    const e = idxOnOrBefore(d, endISO);
    if (e < 0) return null;
    let s = idxOnOrBefore(d, startISO);
    if (s < 0) s = 0;                       // fund launched after the range start → its first NAV
    const startNav = v[s], endNav = v[e];
    const days = daysBetween(d[s], d[e]);
    const total = (endNav / startNav - 1) * 100;
    return {
      name: fund.name, isin: fund.isin, startDate: d[s], endDate: d[e], startNav, endNav,
      totalPct: round2(total),
      annualPct: days >= 365 ? round2((Math.pow(endNav / startNav, 365.25 / days) - 1) * 100) : null,
    };
  }

  // Same rule as dashboard.js shiftMonthsISO (31 Mar − 1M → 28/29 Feb).
  function shiftMonthsISO(iso, months) {
    const [y, m, d] = iso.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1 - months, 1));
    const lastDay = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    t.setUTCDate(Math.min(d, lastDay));
    return t.toISOString().slice(0, 10);
  }

  function fmtPct(v) {
    if (v == null) return '—';
    return (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
  }

  function stateLabel(f) {
    if (f.state === 'stale') return 'stale — NAV of ' + f.latest_date;
    if (f.state === 'no_data') return 'No NAV data';
    return '';
  }

  function rankLabel(f) {
    return f.class_rank ? '#' + f.class_rank + ' of ' + f.class_size + ' ' + f.asset_class : '';
  }

  const api = { filterFunds, domicileCode, toCsv, csvFileName, alignToDates, normaliseFrom, comparisonSummary, fundIntro,
                shiftMonthsISO, idxOnOrBefore, fmtPct, stateLabel, rankLabel };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.UcitsCore = api;
})(this);
