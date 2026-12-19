/* etf-downloads.js — "Download" buttons for the ETF dashboard tabs (index.html).
   Add-on file: dashboard.js is unchanged. Each download exports what that tab shows (filters and sort
   applied, current Universe / All ETFs dataset) as a CSV that opens in Excel (UTF-8 BOM, CRLF).
   Reads dashboard.js's page state at click time: DATA, filtered, datasetMode, perfChart.
   Browser: window.etfDownload(tab). Node (tests): module.exports. */
(function () {
  'use strict';

  const PERIODS = ['1W', '15D', '1M', '2M', '3M', '6M', '9M', '12M', '2Y', '3Y', '5Y', '7Y', '10Y'];
  const REL = ['1W', '1M', '3M', '6M', '12M', '2Y', '3Y', '5Y'];
  const SIGNAL_ORDER = { Strong: 0, Neutral: 1, Weak: 2, 'N/A': 3 };
  const v = x => (x === undefined ? null : x);

  function csvField(x) {
    if (x === null || x === undefined) return '';
    const s = String(x);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCsv(columns, rows) {
    return '﻿' + [columns].concat(rows).map(r => r.map(csvField).join(',')).join('\r\n');
  }
  function fileName(tab, mode, asOf) {
    return `ETF ${tab} - ${mode === 'all' ? 'All ETFs' : 'Universe'} (${asOf || ''}).csv`;
  }

  function overviewTable(etfs) {
    return {
      columns: ['#', 'Ticker', 'Name', 'Category / Sector', 'AUM ($)', 'Inception', 'P/E Ratio', 'Beta', 'Holdings', 'Top 10 %', 'Expense Ratio %'],
      rows: etfs.map((e, i) => [i + 1, e.symbol, v(e.name), v(e.category), v(e.aum), v(e.inception), v(e.pe), v(e.beta),
                                v(e.holdings), v(e.top10_pct), v(e.er)]),
    };
  }

  function heatmapTable(etfs) {
    return {
      columns: ['#', 'Ticker', 'Name', 'Category'].concat(PERIODS, ['Momentum Score', 'Signal']),
      rows: etfs.map((e, i) => [i + 1, e.symbol, v(e.name), v(e.category)]
        .concat(PERIODS.map(p => v((e.returns || {})[p])), [v(e.momentum_score), v(e.signal)])),
    };
  }

  function relativeTable(etfs) {
    return {
      columns: ['#', 'Ticker', 'Name'].concat(REL.map(p => 'vs SPY ' + p), ['Momentum Score', 'Signal']),
      rows: etfs.map((e, i) => [i + 1, e.symbol, v(e.name)]
        .concat(REL.map(p => v((e.vs_spy || {})[p])), [v(e.momentum_score), v(e.signal)])),
    };
  }

  function rankingsTable(top10, bottom10) {
    const row = (grp, r) => [grp, r.rank, r.symbol, v(r.name), v(r.score), v(r.ret_3m), v(r.ret_12m), v(r.signal)];
    return {
      columns: ['Group', 'Rank', 'Ticker', 'Name', 'Score', '3M Return', '1Y Return', 'Signal'],
      rows: (top10 || []).map(r => row('Top 10', r)).concat((bottom10 || []).map(r => row('Bottom 10', r))),
    };
  }

  // Same order as the Signals cards (dashboard.js renderSignals): signal, then score high→low.
  function signalsTable(etfs) {
    const sorted = [...etfs].sort((a, b) => (SIGNAL_ORDER[a.signal] ?? 3) - (SIGNAL_ORDER[b.signal] ?? 3)
      || (b.momentum_score ?? -999) - (a.momentum_score ?? -999));
    return {
      columns: ['Signal', 'Ticker', 'Name', 'Momentum Score', '1M', '3M', '12M'],
      rows: sorted.map(e => [v(e.signal), e.symbol, v(e.name), v(e.momentum_score),
                             v((e.returns || {})['1M']), v((e.returns || {})['3M']), v((e.returns || {})['12M'])]),
    };
  }

  // Performance comparison chart (Heatmap tab): lines are % return from 0 on each line's first day.
  function comparisonTable(chart) {
    const out = { columns: ['Ticker', 'Start Date', 'End Date', 'Return %'], rows: [] };
    if (!chart || !chart.datasets) return out;
    chart.datasets.forEach(ds => {
      const d = ds.data || [];
      const first = d.findIndex(x => x != null);
      let last = -1;
      for (let i = d.length - 1; i >= 0; i--) if (d[i] != null) { last = i; break; }
      if (first < 0) return;
      out.rows.push([ds.label, chart.labels[first], chart.labels[last], Math.round(d[last] * 100) / 100]);
    });
    return out;
  }

  const api = { toCsv, fileName, overviewTable, heatmapTable, relativeTable, rankingsTable, signalsTable, comparisonTable };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window === 'undefined') return;

  const TAB_NAME = { overview: 'Overview', heatmap: 'Heatmap', rankings: 'Rankings', signals: 'Signals',
                     relative: 'Relative Strength', compare: 'Performance Comparison' };

  window.etfDownload = function (tab) {
    /* global DATA, filtered, datasetMode, perfChart */
    if (typeof DATA === 'undefined' || !DATA) return;
    let t;
    if (tab === 'overview') t = overviewTable(filtered);
    else if (tab === 'heatmap') t = heatmapTable(filtered);
    else if (tab === 'relative') t = relativeTable(filtered);
    else if (tab === 'rankings') t = rankingsTable(DATA.top10, DATA.bottom10);
    else if (tab === 'signals') t = signalsTable(DATA.etfs || []);
    else if (tab === 'compare') t = comparisonTable(typeof perfChart !== 'undefined' && perfChart ? perfChart.data : null);
    if (!t) return;
    const name = fileName(TAB_NAME[tab], datasetMode, DATA.as_of_date);
    const blob = new Blob([toCsv(t.columns, t.rows)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    window.__etfCsv = { name, rows: t.rows.length };
  };
})();
