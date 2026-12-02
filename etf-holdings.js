/*
 * ETF page — "View all holdings": every holding of the fund (holdings/{SYM}.json, written by
 * holdings_engine.py on the 1st and 16th), with search, sortable columns and CSV download.
 * Loaded only when the button is clicked, so the page itself stays as fast as before.
 */
(function () {
  'use strict';
  var BAND = { Large: 'Large', Mid: 'Mid', Small: 'Small', Micro: 'Micro' };
  var COLS = [
    { key: 'rank', label: '#', num: true },
    { key: 'sym', label: 'Ticker' },
    { key: 'name', label: 'Name' },
    { key: 'wt', label: 'Weight %', num: true },
    { key: 'sector', label: 'Sector' },
    { key: 'country', label: 'Country' },
    { key: 'band', label: 'Company size' }
  ];
  var state = { rows: null, file: null, details: null, query: '', sortKey: 'wt', sortDir: -1 };

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDate(iso) { if (!iso) return '—'; var p = String(iso).split('-'); return Number(p[2]) + ' ' + MONTHS[Number(p[1]) - 1] + ' ' + p[0]; }
  function sym() { return (new URLSearchParams(location.search).get('symbol') || '').toUpperCase(); }

  function load() {
    var s = sym();
    return Promise.all([
      fetch('holdings/' + encodeURIComponent(s) + '.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }),
      fetch('details/' + encodeURIComponent(s) + '.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
    ]).then(function (a) {
      var f = a[0], idx = {};
      (f.fields || []).forEach(function (n, i) { idx[n] = i; });
      state.file = f; state.details = a[1];
      state.rows = (f.rows || []).map(function (r) {
        return { sym: r[idx.sym] || '', name: r[idx.name] || '', wt: Number(r[idx.wt]) || 0,
                 sector: r[idx.sector] || '', country: r[idx.country] || '', band: BAND[r[idx.band]] || '' };
      }).sort(function (a2, b) { return b.wt - a2.wt; });
      state.rows.forEach(function (r, i) { r.rank = i + 1; });
    });
  }

  function visibleRows() {
    var q = state.query.trim().toLowerCase();
    var rows = !q ? state.rows.slice() : state.rows.filter(function (r) {
      return (r.sym + ' ' + r.name + ' ' + r.sector + ' ' + r.country).toLowerCase().indexOf(q) >= 0;
    });
    var k = state.sortKey, d = state.sortDir;
    rows.sort(function (a, b) {
      var x = a[k], y = b[k];
      if (typeof x === 'number') return (x - y) * d;
      return String(x).localeCompare(String(y)) * d || (b.wt - a.wt);
    });
    return rows;
  }

  function renderTable() {
    var rows = visibleRows(), total = state.rows.length;
    var shownWt = rows.reduce(function (s, r) { return s + r.wt; }, 0);
    $('ahCount').textContent = (rows.length === total ? (total === 1 ? '1 holding' : 'All ' + total.toLocaleString('en-US') + ' holdings')
      : rows.length.toLocaleString('en-US') + ' of ' + total.toLocaleString('en-US') + ' holdings') + ' · ' + shownWt.toFixed(2) + '% of the fund';
    $('ahHead').innerHTML = '<tr>' + COLS.map(function (c) {
      var arrow = state.sortKey === c.key ? (state.sortDir < 0 ? ' ▼' : ' ▲') : '';
      return '<th class="' + (c.num ? 'num' : '') + '" data-k="' + c.key + '" tabindex="0" role="button" aria-label="Sort by ' + c.label + '">' + c.label + arrow + '</th>';
    }).join('') + '</tr>';
    $('ahBody').innerHTML = rows.length ? rows.map(function (r) {
      return '<tr><td class="num">' + r.rank + '</td><td class="ah-sym">' + esc(r.sym) + '</td><td>' + esc(r.name) + '</td><td class="num">' + r.wt.toFixed(2) +
        '</td><td>' + esc(r.sector || '—') + '</td><td>' + esc(r.country || '—') + '</td><td>' + esc(r.band || '—') + '</td></tr>';
    }).join('') : '<tr><td colspan="7" class="ah-empty">No holdings match "' + esc(state.query) + '".</td></tr>';
  }

  function sourceLine() {
    var f = state.file, d = state.details;
    if (d && d.has_breakdown === false) {                       // commodity fund: say what it holds
      var what = (state.rows[0] && state.rows[0].name) || 'commodities';
      return 'This fund holds ' + what.charAt(0).toLowerCase() + what.slice(1) + ', not company shares.';
    }
    var src = f.source || '—';
    if (/not published/i.test(src)) return 'Source: Yahoo Finance top holdings (the fund does not publish a holdings date) · fetched ' + fmtDate(f.as_of) + '.' + cashNote();
    return 'Source: ' + src + ' · holdings as of ' + fmtDate(f.as_of) + '.' + cashNote();
  }

  function cashNote() {
    var d = state.details;
    if (!d || d.has_breakdown === false) return '';
    var stocks = state.rows.reduce(function (s, r) { return s + r.wt; }, 0);
    var rest = 100 - stocks;
    return rest >= 0.01 ? ' The remaining ' + rest.toFixed(2) + '% is cash and other non-stock assets.' : '';
  }

  function openPanel() {
    var panel = $('allHoldingsPanel'), btn = $('allHoldingsBtn');
    if (!panel.hidden) { panel.hidden = true; btn.textContent = 'View all holdings'; btn.setAttribute('aria-expanded', 'false'); return; }
    panel.hidden = false; btn.setAttribute('aria-expanded', 'true'); btn.textContent = 'Hide all holdings';
    if (state.rows) return;
    panel.innerHTML = '<div class="ah-loading">Loading every holding…</div>';
    load().then(function () {
      var f = state.file;
      panel.innerHTML =
        '<div class="ah-toolbar">' +
          '<input id="ahSearch" type="search" placeholder="Search ticker, company, sector or country" aria-label="Search holdings">' +
          '<span id="ahCount" class="ah-count"></span>' +
          '<button id="ahCsv" type="button" class="ah-btn ah-btn-quiet">Download CSV</button>' +
        '</div>' +
        '<p class="ah-source">' + esc(sourceLine()) + '</p>' +
        '<div class="ah-scroll"><table class="ah-table"><thead id="ahHead"></thead><tbody id="ahBody"></tbody></table></div>';
      renderTable();
      $('ahSearch').addEventListener('input', function (e) { state.query = e.target.value; renderTable(); });
      $('ahHead').addEventListener('click', sortFrom);
      $('ahHead').addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sortFrom(e); } });
      $('ahCsv').addEventListener('click', downloadCsv);
      document.body.setAttribute('data-ah-ready', '1');
    }).catch(function (e) {
      panel.innerHTML = '<div class="ah-loading">The full holdings list is not available for this fund right now (' + esc(e.message) + ').</div>';
    });
  }

  function sortFrom(e) {
    var th = e.target.closest('th'); if (!th) return;
    var k = th.getAttribute('data-k');
    if (state.sortKey === k) state.sortDir = -state.sortDir;
    else { state.sortKey = k; state.sortDir = (k === 'wt') ? -1 : 1; }
    renderTable();
  }

  function downloadCsv() {
    var f = state.file, rows = visibleRows();
    var q = function (v) { var s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    var lines = [COLS.map(function (c) { return c.label; }).join(',')].concat(rows.map(function (r) {
      return [r.rank, r.sym, r.name, r.wt.toFixed(4), r.sector, r.country, r.band].map(q).join(',');
    }));
    lines.push('', q('Source: ' + (f.source || '') + ' - holdings as of ' + (f.as_of || '')));
    var blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });   // BOM so Excel reads accents correctly
    var url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = sym() + ' all holdings (' + (f.as_of || '') + ').csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    window.__ahCsv = { name: a.download, rows: rows.length };
  }

  function init() {
    var btn = $('allHoldingsBtn');
    if (!btn) return;
    btn.addEventListener('click', openPanel);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
}());
