/*
 * Portfolio Builder — page logic (Phase 2): form, data loading, on-screen report (A4 sheets).
 * All numbers come from PortfolioEngine.buildPlan (portfolio-engine.js); this file only lays them out.
 */
(function () {
  'use strict';
  var E = window.PortfolioEngine;
  var $ = function (id) { return document.getElementById(id); };
  var STORE = 'pb_plan_v1';
  var COLORS = ['#0B2A78', '#2E8B57', '#174EA6', '#F2A541', '#5B8DEF', '#26A69A', '#D9534F', '#7E57C2',
                '#8FB3F5', '#A1887F', '#90A4AE', '#C0CA33', '#EC407A', '#78909C', '#FFB300', '#5C6BC0'];
  var CASH = 'Cash & Other', UNCL = 'Unclassified';
  var BASE = { dashboard: null, history: null, etfs: {} };
  var CACHE = { details: {}, holdings: {} };
  var funds = [];                  // [{symbol, weight}]

  // ── formatting ──────────────────────────────────────────────────────────
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function money(x) {
    if (!isNum(x)) return '—';
    var cents = Math.abs(Math.round(x * 100)) % 100 !== 0;
    return (x < 0 ? '-$' : '$') + Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
  }
  function moneyK(x) { return Math.abs(x) >= 1000 ? '$' + (x / 1000).toFixed(x % 1000 === 0 ? 0 : 1) + 'k' : money(x); }
  function pct(x, dp) { return isNum(x) ? x.toFixed(dp == null ? 2 : dp) + '%' : '—'; }
  function spct(x, dp) { return isNum(x) ? (x > 0 ? '+' : '') + x.toFixed(dp == null ? 2 : dp) + '%' : '—'; }
  function pp(x) { return isNum(x) ? (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(2) + ' pp' : '—'; }
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDate(iso) { if (!iso) return '—'; var p = iso.split('-'); return Number(p[2]) + ' ' + MONTHS[Number(p[1]) - 1] + ' ' + p[0]; }
  function todayISO() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  // ── theme (same switch as the dashboard) ────────────────────────────────
  function applyTheme() {
    var t = 'dark';
    try { t = localStorage.getItem('dashboard_theme') || 'dark'; } catch (e) { /* storage blocked */ }
    document.body.classList.toggle('light-theme', t === 'light');
  }
  function toggleTheme() {
    var light = !document.body.classList.contains('light-theme');
    document.body.classList.toggle('light-theme', light);
    try { localStorage.setItem('dashboard_theme', light ? 'light' : 'dark'); } catch (e) { /* ignore */ }
  }

  // ── data ────────────────────────────────────────────────────────────────
  function getJSON(url) {
    return fetch(url, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error(url + ' (HTTP ' + r.status + ')');
      return r.json();
    });
  }
  function loadBase() {
    return Promise.all([getJSON('dashboard.json'), getJSON('history.json')]).then(function (a) {
      BASE.dashboard = a[0]; BASE.history = a[1];
      (BASE.dashboard.etfs || []).forEach(function (e) { BASE.etfs[e.symbol] = e; });
      var syms = Object.keys(BASE.etfs).sort();
      $('fundList').innerHTML = syms.map(function (s) { return '<option value="' + s + ' — ' + esc(BASE.etfs[s].name) + '"></option>'; }).join('');
      $('benchmark').innerHTML = syms.map(function (s) { return '<option value="' + s + '">' + s + ' — ' + esc(BASE.etfs[s].name) + '</option>'; }).join('');
      $('pbAsOf').textContent = 'Prices as of: ' + fmtDate(BASE.dashboard.as_of_date);
    });
  }
  function loadFund(sym) {
    var jobs = [];
    if (!CACHE.details[sym]) jobs.push(getJSON('details/' + sym + '.json').then(function (d) { CACHE.details[sym] = d; }));
    if (!CACHE.holdings[sym]) jobs.push(getJSON('holdings/' + sym + '.json').then(function (d) { CACHE.holdings[sym] = d; }).catch(function () { /* overlap only */ }));
    return Promise.all(jobs);
  }

  // ── form state ──────────────────────────────────────────────────────────
  var FIELDS = ['salutation', 'clientName', 'dob', 'risk', 'horizon', 'reportDate', 'preparedBy', 'lumpsum',
                'sipAmount', 'sipFreq', 'sipCount', 'stpAmount', 'stpFreq', 'stpCount', 'benchmark'];
  function saveState() {
    var s = { funds: funds };
    FIELDS.forEach(function (f) { s[f] = $(f).value; });
    try { localStorage.setItem(STORE, JSON.stringify(s)); } catch (e) { /* storage blocked: inputs just aren't remembered */ }
    markStale();                     // any change after a build disables the PDF until rebuilt
  }
  function loadState() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { s = null; }
    if (s) {
      FIELDS.forEach(function (f) { if (s[f] != null && $(f)) $(f).value = s[f]; });
      funds = (s.funds || []).filter(function (f) { return BASE.etfs[f.symbol]; });
    }
    if (!$('reportDate').value) $('reportDate').value = todayISO();
    if (!$('benchmark').value || !BASE.etfs[$('benchmark').value]) $('benchmark').value = 'VOO';
  }
  function num(id) { var v = $(id).value; return v === '' ? 0 : Number(v); }
  function readInputs() {
    return {
      client: { salutation: $('salutation').value, name: $('clientName').value.trim(), dob: $('dob').value || '',
                risk: $('risk').value, horizon: $('horizon').value, reportDate: $('reportDate').value, preparedBy: $('preparedBy').value.trim() },
      funds: funds.map(function (f) { return { symbol: f.symbol, weight: Number(f.weight) }; }),
      lumpsum: num('lumpsum'),
      sip: { amount: num('sipAmount'), frequency: $('sipFreq').value, count: num('sipCount') },
      stp: { amount: num('stpAmount'), frequency: $('stpFreq').value, count: num('stpCount') },
      benchmark: $('benchmark').value
    };
  }

  // ── fund list ───────────────────────────────────────────────────────────
  function renderFundRows() {
    $('fundRows').innerHTML = funds.map(function (f, i) {
      var e = BASE.etfs[f.symbol];
      return '<tr><td><span class="pb-sym">' + f.symbol + '</span> <span class="pb-name">' + esc(e.name) + '</span></td>' +
        '<td class="pb-name">' + esc(e.category || '') + '</td>' +
        '<td class="num"><input type="number" min="0" max="100" step="0.01" data-i="' + i + '" value="' + (f.weight === '' ? '' : f.weight) + '" aria-label="Weight of ' + f.symbol + '"></td>' +
        '<td><button type="button" class="pb-remove" data-rm="' + i + '" aria-label="Remove ' + f.symbol + '">&times;</button></td></tr>';
    }).join('') || '<tr><td colspan="4" class="pb-muted">No funds yet — search above and add up to ' + E.MAX_FUNDS + '.</td></tr>';
    updateTotal();
  }
  function updateTotal() {
    var t = funds.reduce(function (s, f) { return s + (Number(f.weight) || 0); }, 0);
    var el = $('weightTotal');
    el.textContent = t.toFixed(2) + '%';
    var ok = Math.abs(t - 100) < 0.005;
    el.className = 'num ' + (funds.length ? (ok ? 'pb-total-ok' : 'pb-total-bad') : '');
    $('weightLeft').textContent = funds.length && !ok ? '(' + (100 - t).toFixed(2) + '% ' + (t < 100 ? 'left to allocate' : 'over') + ')' : '';
  }
  function addFund() {
    var raw = $('fundSearch').value.trim();
    var msg = $('fundMsg');
    if (!raw) return;
    var sym = raw.split(/\s+[—-]\s+/)[0].trim().toUpperCase();
    if (!BASE.etfs[sym]) {
      msg.className = 'pb-inline-msg';
      msg.textContent = sym + ': This fund is not in the Armstrong universe. Contact admin to add it.';
      return;
    }
    if (funds.some(function (f) { return f.symbol === sym; })) { msg.className = 'pb-inline-msg'; msg.textContent = sym + ' is already in the plan.'; return; }
    if (funds.length >= E.MAX_FUNDS) { msg.className = 'pb-inline-msg'; msg.textContent = 'A plan can hold at most ' + E.MAX_FUNDS + ' funds.'; return; }
    funds.push({ symbol: sym, weight: '' });
    $('fundSearch').value = '';
    msg.className = 'pb-inline-msg ok';
    msg.textContent = sym + ' added. Enter its weight.';
    renderFundRows(); saveState();
    var inp = document.querySelector('#fundRows input[data-i="' + (funds.length - 1) + '"]');
    if (inp) inp.focus();
  }

  // ── charts (inline SVG: crisp on screen and in the PDF) ─────────────────
  function donut(items, size, centerA, centerB) {
    var r = size / 2, rr = r - 4, w = Math.max(18, size * 0.16), c = 2 * Math.PI * (rr - w / 2), off = 0, total = 0;
    items.forEach(function (it) { total += Math.max(0, it.value); });
    var segs = items.map(function (it) {
      var len = total ? Math.max(0, it.value) / total * c : 0;
      var s = '<circle cx="' + r + '" cy="' + r + '" r="' + (rr - w / 2) + '" fill="none" stroke="' + it.color + '" stroke-width="' + w +
        '" stroke-dasharray="' + len + ' ' + (c - len) + '" stroke-dashoffset="' + (-off) + '" transform="rotate(-90 ' + r + ' ' + r + ')"/>';
      off += len; return s;
    }).join('');
    return '<svg class="sh-svg" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '">' + segs +
      (centerA ? '<text x="' + r + '" y="' + (r + 2) + '" text-anchor="middle" font-size="' + (size * 0.13) + '" font-weight="800" fill="#0B2A78">' + esc(centerA) + '</text>' : '') +
      (centerB ? '<text x="' + r + '" y="' + (r + size * 0.11) + '" text-anchor="middle" font-size="' + (size * 0.065) + '" fill="#6B7280">' + esc(centerB) + '</text>' : '') + '</svg>';
  }
  function legend(items, fmt) {
    return '<div class="sh-legend">' + items.map(function (it) {
      return '<div><i style="background:' + it.color + '"></i><span>' + esc(it.label) + '</span><span class="p">' + (fmt || pct)(it.value) + '</span></div>';
    }).join('') + '</div>';
  }
  /** Horizontal bars. items [{label, value, color?, bold?}], signed: bars grow both ways from a zero line. */
  function hbars(items, opts) {
    opts = opts || {};
    var W = opts.width || 340, row = opts.row || 20, lw = opts.labelWidth || 110, vw = 62, fmt = opts.fmt || pct;
    var vals = items.map(function (i) { return i.value; }).filter(isNum);
    var max = Math.max.apply(null, vals.map(Math.abs).concat([1e-9]));
    var minV = Math.min.apply(null, vals.concat([0]));
    var signed = opts.signed && minV < 0;
    var plotW = W - lw - vw, zeroX = lw + (signed ? plotW * (Math.abs(minV) / (max + Math.abs(minV))) : 0);
    var scale = signed ? plotW / (max + Math.abs(minV)) : plotW / max;
    var H = items.length * row + 4;
    var body = items.map(function (it, i) {
      var y = i * row + 2, v = isNum(it.value) ? it.value : 0, len = Math.abs(v) * scale;
      var x = v >= 0 ? zeroX : zeroX - len;
      var color = it.color || (opts.signed ? (v >= 0 ? '#2E8B57' : '#D9534F') : '#174EA6');
      return '<text x="' + (lw - 6) + '" y="' + (y + row * 0.62) + '" text-anchor="end" font-size="10" fill="#14213D"' + (it.bold ? ' font-weight="700"' : '') + '>' + esc(it.label) + '</text>' +
        '<rect x="' + x + '" y="' + (y + 3) + '" width="' + Math.max(len, isNum(it.value) ? 1 : 0) + '" height="' + (row - 8) + '" rx="2" fill="' + color + '"/>' +
        '<text x="' + (W - 2) + '" y="' + (y + row * 0.62) + '" text-anchor="end" font-size="10" font-weight="600" fill="#14213D">' + (isNum(it.value) ? fmt(it.value) : '—') + '</text>';
    }).join('');
    var zero = signed ? '<line x1="' + zeroX + '" x2="' + zeroX + '" y1="0" y2="' + H + '" stroke="#C5CEDD"/>' : '';
    return '<svg class="sh-svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' + zero + body + '</svg>';
  }
  /** Grouped vertical bars: groups [{label, a, b}] (null = not available). */
  function groupedBars(groups, names, W, H) {
    var pad = { l: 34, r: 8, t: 10, b: 34 }, plotH = H - pad.t - pad.b, plotW = W - pad.l - pad.r;
    var vals = []; groups.forEach(function (g) { [g.a, g.b].forEach(function (v) { if (isNum(v)) vals.push(v); }); });
    var hi = Math.max.apply(null, vals.concat([0])), lo = Math.min.apply(null, vals.concat([0]));
    var span = (hi - lo) || 1; hi += span * 0.12; if (lo < 0) lo -= span * 0.12;
    var Y = function (v) { return pad.t + (hi - v) / (hi - lo) * plotH; };
    var gw = plotW / groups.length, bw = Math.min(26, gw * 0.3);
    var step = Math.pow(10, Math.floor(Math.log10((hi - lo) / 4 || 1))); var ticks = [];
    [1, 2, 5, 10].some(function (m) { if ((hi - lo) / (step * m) <= 6) { step *= m; return true; } return false; });
    for (var t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
    var g = ticks.map(function (t) {
      return '<line x1="' + pad.l + '" x2="' + (W - pad.r) + '" y1="' + Y(t) + '" y2="' + Y(t) + '" stroke="' + (Math.abs(t) < 1e-9 ? '#9AA6BC' : '#EEF1F6') + '"/>' +
        '<text x="' + (pad.l - 5) + '" y="' + (Y(t) + 3) + '" text-anchor="end" font-size="9" fill="#6B7280">' + Math.round(t * 10) / 10 + '%</text>';
    }).join('');
    groups.forEach(function (grp, i) {
      var cx = pad.l + gw * i + gw / 2;
      [[grp.a, '#0B2A78', -1], [grp.b, '#9FB6EA', 1]].forEach(function (s) {
        if (!isNum(s[0])) return;
        var x = cx + (s[2] < 0 ? -bw - 2 : 2), y0 = Y(0), y1 = Y(s[0]);
        g += '<rect x="' + x + '" y="' + Math.min(y0, y1) + '" width="' + bw + '" height="' + Math.max(1, Math.abs(y1 - y0)) + '" rx="2" fill="' + s[1] + '"/>' +
          '<text x="' + (x + bw / 2) + '" y="' + (s[0] >= 0 ? y1 - 3 : y1 + 10) + '" text-anchor="middle" font-size="8.5" font-weight="600" fill="#14213D">' + s[0].toFixed(1) + '%</text>';
      });
      g += '<text x="' + cx + '" y="' + (H - pad.b + 14) + '" text-anchor="middle" font-size="10" font-weight="600" fill="#14213D">' + esc(grp.label) + '</text>';
    });
    g += '<rect x="' + pad.l + '" y="' + (H - 13) + '" width="10" height="10" rx="2" fill="#0B2A78"/><text x="' + (pad.l + 14) + '" y="' + (H - 4) + '" font-size="9.5" fill="#14213D">' + esc(names[0]) + '</text>' +
      '<rect x="' + (pad.l + 140) + '" y="' + (H - 13) + '" width="10" height="10" rx="2" fill="#9FB6EA"/><text x="' + (pad.l + 154) + '" y="' + (H - 4) + '" font-size="9.5" fill="#14213D">' + esc(names[1]) + '</text>';
    return '<svg class="sh-svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' + g + '</svg>';
  }
  /** Amount invested over time (step line, x in weeks). */
  function investedChart(path, total, W, H) {
    var pad = { l: 54, r: 14, t: 12, b: 26 };
    var maxW = Math.max(path[path.length - 1].weeks, 1);
    var X = function (w) { return pad.l + w / maxW * (W - pad.l - pad.r); };
    var Y = function (v) { return pad.t + (1 - v / (total || 1)) * (H - pad.t - pad.b); };
    var d = 'M' + X(0) + ' ' + Y(path[0].invested);
    for (var i = 1; i < path.length; i++) d += 'H' + X(path[i].weeks) + 'V' + Y(path[i].invested);
    var area = d + 'V' + Y(0) + 'H' + X(0) + 'Z';
    var grid = [0, 0.25, 0.5, 0.75, 1].map(function (f) {
      return '<line x1="' + pad.l + '" x2="' + (W - pad.r) + '" y1="' + Y(total * f) + '" y2="' + Y(total * f) + '" stroke="#EEF1F6"/>' +
        '<text x="' + (pad.l - 6) + '" y="' + (Y(total * f) + 3) + '" text-anchor="end" font-size="9" fill="#6B7280">' + moneyK(total * f) + '</text>';
    }).join('');
    var xt = [0, 0.25, 0.5, 0.75, 1].map(function (f) {
      var w = maxW * f, lab = f === 0 ? 'Start' : (maxW >= 104 ? 'Yr ' + (w / 52).toFixed(1) : 'Wk ' + Math.round(w));
      return '<text x="' + X(w) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="9" fill="#6B7280">' + lab + '</text>';
    }).join('');
    return '<svg class="sh-svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' + grid +
      '<path d="' + area + '" fill="#DFF5E8"/><path d="' + d + '" fill="none" stroke="#2E8B57" stroke-width="2"/>' + xt + '</svg>';
  }

  var DISCLAIMER = 'This proposal is prepared by Armstrong for the named client for information only; it is not an offer or solicitation. Investments in US-listed ETFs are subject to market, sector-concentration, currency and liquidity risks, and their value can fall as well as rise. Past performance is not indicative of future results. Returns are calculated from closing prices (price return; periods over one year annualised); portfolio returns are hypothetical weighted figures. Look-through allocations are from the funds\' published holdings and may change. Overseas investments by resident Indians are subject to RBI\'s Liberalised Remittance Scheme and applicable tax and TCS rules. Figures are in USD. Please read the offering documents and consult your advisor and tax professional before investing.';

  // ── report pages ────────────────────────────────────────────────────────
  var SECTOR_ABBR = { 'Information Technology': 'IT', 'Communication Services': 'Comm', 'Consumer Discretionary': 'Cons D',
    'Consumer Staples': 'Staples', 'Health Care': 'Health', 'Energy': 'Energy', 'Industrials': 'Indus', 'Financials': 'Fin',
    'Materials': 'Mater', 'Utilities': 'Util', 'Real Estate': 'RE', 'Fund / Trust': 'Fund/Trust' };
  function cell(v) { return isNum(v) && v >= 0.005 ? pct(v, 1) : (isNum(v) && v > 0 ? '<0.1%' : '—'); }

  function pageCover(R) {
    var I = R.inputs, d = R.data, m = d.money, c = I.client, t = d.text;
    var eq = (d.assetClasses.filter(function (a) { return a.name === 'Equity'; })[0] || { pct: 0 }).pct;
    var mix = eq >= 99.995 ? 'all-equity' : pct(eq, 0) + ' equity';
    var parts = []; if (m.lumpsum > 0) parts.push('an immediate lumpsum');
    if (m.sip) parts.push(plural(m.sip.count, m.sip.frequency + ' SIP')); if (m.stp) parts.push(plural(m.stp.count, m.stp.frequency + ' STP'));
    var sub = 'A ' + c.horizon.toLowerCase().replace(' term', '-term') + ', ' + mix + ' portfolio of ' + plural(I.funds.length, 'US-listed ETF') + ', built from ' +
      (parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0]) + '.';
    var info = '<div class="sh-cols sh-info" style="margin-bottom:12px;grid-template-columns:repeat(' + (t.age !== null ? 4 : 3) + ',1fr)">' +
      '<div class="sh-card"><div class="k">Client</div><div class="v">' + esc(t.clientName) + '</div></div>' +
      (t.age !== null ? '<div class="sh-card"><div class="k">Profile / Age</div><div class="v">Age ' + t.age + '</div><div class="s">DOB ' + fmtDate(c.dob) + '</div></div>' : '') +
      '<div class="sh-card"><div class="k">Risk · Horizon</div><div class="v">' + esc(c.risk) + '</div><div class="s">' + esc(c.horizon) + '</div></div>' +
      '<div class="sh-card"><div class="k">Report date</div><div class="v">' + fmtDate(c.reportDate) + '</div>' + (c.preparedBy ? '<div class="s">Prepared by ' + esc(c.preparedBy) + '</div>' : '') + '</div></div>';
    var kpis = ['<div class="sh-card accent"><div class="k">Total investment</div><div class="v">' + money(m.total) + '</div><div class="s">' + plural(I.funds.length, 'fund') + ' · USD</div></div>'];
    if (m.lumpsum > 0) kpis.push('<div class="sh-card"><div class="k">Immediate lumpsum</div><div class="v">' + money(m.lumpsum) + '</div><div class="s">' + pct(m.pct.lumpsum, 0) + ' invested on day one</div></div>');
    if (m.sip) kpis.push('<div class="sh-card"><div class="k">' + cap(m.sip.frequency) + ' SIP</div><div class="v">' + money(m.sip.amount) + '</div><div class="s">' + plural(m.sip.count, 'instalment') + ' · ' + money(m.sip.total) + ' in total</div></div>');
    if (m.stp) kpis.push('<div class="sh-card"><div class="k">' + cap(m.stp.frequency) + ' STP</div><div class="v">' + money(m.stp.amount) + '</div><div class="s">' + plural(m.stp.count, 'transfer') + ' · ' + money(m.stp.total) + ' from wallet cash</div></div>');
    kpis.push('<div class="sh-card"><div class="k">Asset class</div><div class="v">' + pct(eq, 0) + '</div><div class="s">' + (eq >= 99.995 ? 'Equity · US-listed ETFs' : 'Equity; rest in commodity funds') + '</div></div>');
    var steps = [];
    if (m.lumpsum > 0) steps.push(['Invest the lumpsum now', money(m.lumpsum) + ' (' + pct(m.pct.lumpsum, 0) + ') across all ' + plural(I.funds.length, 'fund') + ' on day one, in the proposed weights.']);
    if (m.sip) steps.push(['Run ' + m.sip.count + ' ' + m.sip.frequency + ' SIPs', money(m.sip.amount) + ' every ' + E.FREQ[m.sip.frequency].noun + ' for ' + m.sip.duration + ', adding ' + money(m.sip.total) + ' (' + pct(m.pct.sip, 0) + ') to the same funds.']);
    if (m.stp) steps.push(['Run ' + m.stp.count + ' ' + m.stp.frequency + ' STPs', money(m.stp.amount) + ' every ' + E.FREQ[m.stp.frequency].noun + ' from Vested wallet cash for ' + m.stp.duration + ', adding ' + money(m.stp.total) + ' (' + pct(m.pct.stp, 0) + ').']);
    steps.push(['Review and rebalance', 'Check the mix ' + (m.sip || m.stp ? 'once the instalments complete' : 'after the first year') + ' and at least yearly; bring weights back to target if markets move them.']);
    return '<div class="sh-hero"><div class="sh-eyebrow">Client advisory · Investment proposal · USD portfolio</div>' +
      '<h1>New Investment Plan<br>&amp; Portfolio Proposal</h1><p>' + esc(sub) + '</p>' +
      '<div class="for">Prepared exclusively for<b>' + esc(t.clientName) + '</b></div></div>' + info +
      '<div class="sh-cols" style="grid-template-columns:repeat(' + kpis.length + ',1fr);margin-bottom:6px">' + kpis.join('') + '</div>' +
      '<div class="sh-h">The plan at a glance</div><div class="sh-steps" style="grid-template-columns:repeat(' + steps.length + ',1fr)">' +
      steps.map(function (s, i) { return '<div class="sh-step"><span class="n">' + (i + 1) + '</span><b>' + esc(s[0]) + '</b>' + esc(s[1]) + '</div>'; }).join('') + '</div>' +
      '<div class="sh-h">Why this plan</div><div class="sh-box"><p>' + esc(t.whyPlan) + '</p></div>';
  }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  function pageAllocation(R) {
    var d = R.data, m = d.money, hasSip = !!m.sip, hasStp = !!m.stp;
    var rows = m.rows.map(function (r, i) {
      var f = d.funds[i];
      return '<tr><td class="sh-fund">' + esc(f.name) + ' <b>(' + f.symbol + ')</b></td><td>' + esc(f.category || '') + '</td><td>' + esc(f.assetClass || '') + '</td>' +
        '<td class="num">' + pct(r.weight, 1) + '</td><td class="num">' + money(r.allocation) + '</td><td class="num">' + money(r.lumpsum) + '</td>' +
        (hasSip ? '<td class="num">' + money(r.sipPer) + '</td>' : '') + (hasStp ? '<td class="num">' + money(r.stpPer) + '</td>' : '') + '</tr>';
    }).join('');
    var head = '<tr><th>Fund</th><th>Category</th><th>Class</th><th class="num">Weight</th><th class="num">Allocation</th><th class="num">Lumpsum</th>' +
      (hasSip ? '<th class="num">' + cap(m.sip.frequency) + ' SIP</th>' : '') + (hasStp ? '<th class="num">' + cap(m.stp.frequency) + ' STP</th>' : '') + '</tr>';
    var tot = '<tr class="total"><td>Total</td><td></td><td></td><td class="num">100%</td><td class="num">' + money(m.total) + '</td><td class="num">' + money(m.lumpsum) + '</td>' +
      (hasSip ? '<td class="num">' + money(m.sip.amount) + '</td>' : '') + (hasStp ? '<td class="num">' + money(m.stp.amount) + '</td>' : '') + '</tr>';
    var split = [];
    if (m.lumpsum > 0) split.push(pct(m.pct.lumpsum, 0) + ' of its allocation as lumpsum');
    if (hasSip) split.push(pct(m.pct.sip, 0) + ' through ' + m.sip.count + ' ' + m.sip.frequency + ' SIPs');
    if (hasStp) split.push(pct(m.pct.stp, 0) + ' through ' + m.stp.count + ' ' + m.stp.frequency + ' STPs');
    var cats = d.categoryMix.map(function (c, i) { return { label: c.name, value: c.pct, color: COLORS[i % COLORS.length] }; });
    var byW = R.inputs.funds.slice().sort(function (a, b) { return b.weight - a.weight; }).map(function (f) { return { label: f.symbol, value: f.weight }; });
    return '<div class="sh-eyebrow">Proposed portfolio</div><div class="sh-title">Recommended Funds &amp; Allocation</div>' +
      '<table class="sh-t"><thead>' + head + '</thead><tbody>' + rows + tot + '</tbody></table>' +
      '<div class="sh-note">Weight = share of the total portfolio. Each fund receives ' + split.join(', ') + '.</div>' +
      '<div class="sh-cols c2" style="margin-top:12px"><div><div class="sh-h">Category mix <small>' + plural(cats.length, 'category').replace('categorys', 'categories') + '</small></div>' +
      '<div style="display:flex;gap:14px;align-items:center">' + donut(cats, 150, String(cats.length), cats.length === 1 ? 'category' : 'categories') + legend(cats) + '</div></div>' +
      '<div><div class="sh-h">Holdings by weight</div>' + hbars(byW, { width: 330, labelWidth: 54, row: Math.min(22, Math.floor(260 / byW.length)) }) + '</div></div>' +
      '<div class="sh-h">Why this mix</div><div class="sh-box"><p>' + esc(d.text.whyMix) + '</p></div>';
  }

  function pageInvest(R) {
    var d = R.data, m = d.money, hasSip = !!m.sip, hasStp = !!m.stp;
    var chips = m.lumpsum > 0 ? '<div class="sh-h">Immediate lumpsum <small>Total ' + money(m.lumpsum) + '</small></div><p style="margin:0 0 8px">' + money(m.lumpsum) +
      ' (' + pct(m.pct.lumpsum, 0) + ' of the portfolio) is invested at the start, split across all ' + plural(R.inputs.funds.length, 'fund') + ' in the proposed weights:</p>' +
      '<div class="sh-chips">' + m.rows.map(function (r) {
        var exact = m.rows.some(function (x) { return Math.round(x.lumpsum * 100) % 10000 !== 0; });   // any amount not in whole hundreds: show exact
        return '<div class="sh-chip"><b>' + r.symbol + '</b><span>' + (exact ? money(r.lumpsum) : moneyK(r.lumpsum)) + '</span></div>';
      }).join('') + '</div>' : '';
    var head = '<tr><th>Fund</th>' + (hasSip ? '<th class="num">SIP each</th><th class="num">SIP total</th>' : '') + (hasStp ? '<th class="num">STP each</th><th class="num">STP total</th>' : '') +
      '<th class="num">Lumpsum</th><th class="num">Total</th><th class="num">Share</th></tr>';
    var rows = m.rows.map(function (r) {
      return '<tr><td><b>' + r.symbol + '</b></td>' + (hasSip ? '<td class="num">' + money(r.sipPer) + '</td><td class="num">' + money(r.sipTotal) + '</td>' : '') +
        (hasStp ? '<td class="num">' + money(r.stpPer) + '</td><td class="num">' + money(r.stpTotal) + '</td>' : '') +
        '<td class="num">' + money(r.lumpsum) + '</td><td class="num">' + money(r.allocation) + '</td><td class="num">' + pct(r.share, 1) + '</td></tr>';
    }).join('');
    var tot = '<tr class="total"><td>Total</td>' + (hasSip ? '<td class="num">' + money(m.sip.amount) + '</td><td class="num">' + money(m.sip.total) + '</td>' : '') +
      (hasStp ? '<td class="num">' + money(m.stp.amount) + '</td><td class="num">' + money(m.stp.total) + '</td>' : '') +
      '<td class="num">' + money(m.lumpsum) + '</td><td class="num">' + money(m.total) + '</td><td class="num">100%</td></tr>';
    var sched = [];
    if (hasSip) sched.push(plural(m.sip.count, m.sip.frequency + ' SIP') + ' of ' + money(m.sip.amount) + ' (' + m.sip.duration + ')');
    if (hasStp) sched.push(plural(m.stp.count, m.stp.frequency + ' STP') + ' of ' + money(m.stp.amount) + ' from Vested wallet cash (' + m.stp.duration + ')');
    var eqn = (m.lumpsum > 0 ? money(m.lumpsum) : '') + (hasSip ? (m.lumpsum > 0 ? ' + ' : '') + m.sip.count + ' × ' + money(m.sip.amount) : '') +
      (hasStp ? ' + ' + m.stp.count + ' × ' + money(m.stp.amount) : '') + ' = ' + money(m.total);
    var how = '<div class="sh-h">How the plan works</div><div class="sh-box">' +
      (sched.length ? '<p><b>' + (m.lumpsum > 0 ? 'Lumpsum on day one, then ' : '') + sched.join(' and ') + '.</b> If a scheduled day is a US market holiday, that instalment goes on the next trading day.</p>' : '<p><b>Single lumpsum.</b> The whole amount is invested on day one.</p>') +
      '<p><b>Exact split, no rounding gaps.</b> ' + eqn + (sched.length ? ', fully invested after the last instalment' : '') + '; each fund ends at its target weight.</p></div>';
    var chart = (hasSip || hasStp) ? '<div class="sh-h">Amount invested over time <small>cumulative</small></div>' + investedChart(m.path, m.total, 714, 190) : '';
    var names = []; if (m.lumpsum > 0) names.push('Lumpsum'); if (hasSip) names.push('SIP'); if (hasStp) names.push('STP');
    var titleWords = names.length > 1 ? names.slice(0, -1).join(', ') + ' &amp; ' + names[names.length - 1] : names[0];
    return '<div class="sh-eyebrow">How you will invest</div><div class="sh-title">' + titleWords + ' Plan</div>' + chips +
      (hasSip || hasStp ? '<div class="sh-h">Instalment schedule <small>' + sched.join(' · ') + '</small></div><table class="sh-t"><thead>' + head + '</thead><tbody>' + rows + tot + '</tbody></table>' : '') +
      chart + how;
  }

  function matrix(R, field, cols, labelFn) {
    var d = R.data[field];
    var head = '<tr><th>Fund</th>' + cols.map(function (c) { return '<th class="num">' + esc(labelFn(c)) + '</th>'; }).join('') + '<th class="num">Other</th></tr>';
    var rows = R.inputs.funds.map(function (f) {
      var s = d.byFund[f.symbol] || {}, shown = 0;
      var tds = cols.map(function (c) { var v = s[c] || 0; shown += v; return '<td class="num">' + cell(v) + '</td>'; }).join('');
      return '<tr><td><b>' + f.symbol + '</b></td>' + tds + '<td class="num">' + cell(Math.max(0, 100 - shown)) + '</td></tr>';
    }).join('');
    return '<table class="sh-t compact"><thead>' + head + '</thead><tbody>' + rows + '</tbody></table>';
  }

  function pageSector(R) {
    var d = R.data.sector;
    var rows = d.rows.filter(function (r) { return r.pct >= 0.05; }).map(function (r) {   // hide lines that round to 0.0%
      return '<tr><td>' + esc(r.name) + (r.commodity ? ' <small>(commodity)</small>' : '') + '</td><td class="num">' + pct(r.pct, 1) + '</td></tr>';
    }).join('');
    var company = d.rows.filter(function (r) { return !r.commodity && r.name !== CASH && r.name !== UNCL; });
    var cols = company.slice(0, 8).map(function (r) { return r.name; });
    var items = company.slice(0, 11).map(function (r, i) { return { label: SECTOR_ABBR[r.name] || r.name, value: r.pct, color: COLORS[i % COLORS.length] }; });
    return '<div class="sh-eyebrow">Look-through</div><div class="sh-title">Sector Allocation</div>' +
      '<div class="sh-cols c2"><div><div class="sh-h">Whole portfolio <small>weighted look-through of ' + plural(R.inputs.funds.length, 'fund') + '</small></div>' +
      '<table class="sh-t compact"><thead><tr><th>Sector</th><th class="num">Share of portfolio</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div><div class="sh-h">Company sectors</div>' + hbars(items, { width: 330, labelWidth: 70, row: 20 }) + '</div></div>' +
      '<div class="sh-h">Sector mix by fund <small>share of each fund</small></div>' + matrix(R, 'sector', cols, function (c) { return SECTOR_ABBR[c] || c; }) +
      '<div class="sh-h">What this shows</div><div class="sh-box">' + R.data.text.sectorShows.map(function (s) { return '<p>' + esc(s) + '</p>'; }).join('') + '</div>' +
      '<div class="sh-note">Sector, country and market-cap shares come from each fund\'s published holdings, classified to the official GICS sectors. "Other" in the fund table also covers cash, commodities and holdings not classified.</div>';
  }

  function pageCountry(R) {
    var d = R.data.country;
    var us = (d.rows.filter(function (r) { return r.name === 'United States'; })[0] || { pct: 0 }).pct;
    var non = d.rows.filter(function (r) { return r.name !== 'United States' && !r.commodity && r.name !== CASH && r.name !== UNCL; });
    var nonPct = non.reduce(function (s, r) { return s + r.pct; }, 0), other = Math.max(0, 100 - us - nonPct);
    var parts = [{ label: 'United States', value: us, color: '#0B2A78' }, { label: 'Non-US companies', value: nonPct, color: '#2E8B57' }];
    if (other >= 0.005) parts.push({ label: 'Commodities, cash & other', value: other, color: '#C5CEDD' });
    var top = non.slice(0, 9).map(function (r) { return { label: r.name, value: r.pct, color: '#2E8B57' }; });
    if (non.length > 9) top.push({ label: 'Other countries', value: non.slice(9).reduce(function (s, r) { return s + r.pct; }, 0), color: '#9AA6BC' });
    var cols = ['United States'].concat(non.slice(0, 5).map(function (r) { return r.name; }));
    return '<div class="sh-eyebrow">Look-through</div><div class="sh-title">Country Allocation</div>' +
      '<div class="sh-cols c2"><div><div class="sh-h">Portfolio by country <small>by company location</small></div>' +
      '<div style="display:flex;gap:14px;align-items:center">' + donut(parts, 160, pct(us, 1), 'United States') + legend(parts) + '</div></div>' +
      '<div><div class="sh-h">Non-US exposure <small>% of portfolio</small></div>' + (top.length ? hbars(top, { width: 330, labelWidth: 104, row: 19 }) : '<p class="sh-note">No non-US companies.</p>') + '</div></div>' +
      '<div class="sh-h">Country mix by fund <small>share of each fund</small></div>' + matrix(R, 'country', cols, function (c) { return c === 'United States' ? 'USA' : c; }) +
      '<div class="sh-h">What this shows</div><div class="sh-box">' + R.data.text.countryShows.map(function (s) { return '<p>' + esc(s) + '</p>'; }).join('') + '</div>';
  }

  var PER = ['3M', '6M', '1Y', '3Y', '5Y'];
  function pageReturns(R) {
    var r = R.data.returns, bench = r.benchmark;
    var head = '<tr><th>Fund</th><th>Category</th>' + PER.map(function (p) { return '<th class="num">' + p + '</th>'; }).join('') + '</tr>';
    var rows = r.funds.map(function (f) {
      return '<tr><td class="sh-fund">' + esc(f.name) + ' <b>(' + f.symbol + ')</b></td><td>' + esc(f.category || '') + '</td>' + PER.map(function (p) {
        var v = f.r[p], cls = f.vsBench[p] === 'ahead' ? ' good' : (f.vsBench[p] === 'behind' ? ' bad' : '');
        return '<td class="num' + cls + '">' + spct(v) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    var brow = '<tr class="total"><td>Benchmark · ' + esc(bench.name) + ' (' + bench.symbol + ')</td><td>' + esc(bench.category || '') + '</td>' +
      PER.map(function (p) { return '<td class="num">' + spct(bench.r[p]) + '</td>'; }).join('') + '</tr>';
    var items = r.funds.map(function (f) { return { label: f.symbol, value: f.r['1Y'] }; });
    items.push({ label: bench.symbol + ' (benchmark)', value: bench.r['1Y'], bold: true, color: '#9FB6EA' });
    items.sort(function (a, b) { return (isNum(b.value) ? b.value : -1e9) - (isNum(a.value) ? a.value : -1e9); });
    return '<div class="sh-eyebrow">Performance</div><div class="sh-title">Individual Fund Returns</div>' +
      '<div class="sh-h">Trailing returns <small>green = ahead of ' + bench.symbol + ' · red = behind</small></div>' +
      '<table class="sh-t"><thead>' + head + '</thead><tbody>' + rows + brow + '</tbody></table>' +
      '<div class="sh-note">3M and 6M are absolute; 1Y, 3Y and 5Y are per year (annualised). Price returns from closing prices, as of ' + fmtDate(R.asOf) + '. "—" = the fund is younger than the period.</div>' +
      '<div class="sh-h">1-year return by fund vs ' + bench.symbol + '</div>' + hbars(items, { width: 714, labelWidth: 140, row: Math.min(22, Math.floor(420 / items.length)), signed: true, fmt: spct });
  }

  function pagePortfolioReturns(R) {
    var P = R.data.returns.portfolio, b = R.inputs.benchmark;
    var cards = ['1Y', '3Y', '5Y'].map(function (k) {
      var x = P[k];
      if (!x || !isNum(x.value)) return '<div class="sh-card"><div class="k">' + k + ' · portfolio</div><div class="v">—</div><div class="s">' + (x && x.missing ? esc(x.missing.join(', ')) + ' too young' : 'not available') + '</div></div>';
      return '<div class="sh-card' + (k === '1Y' ? ' accent' : '') + '"><div class="k">' + k + ' · portfolio</div><div class="v">' + pct(x.value) + '</div><div class="s">' + b + ' ' + pct(x.bench) + ' · ' + pp(x.diffPP) + '</div></div>';
    }).join('');
    var groups = PER.map(function (k) { var x = P[k]; return { label: k, a: x && isNum(x.value) ? x.value : null, b: R.data.returns.benchmark.r[k] }; });
    var one = P['1Y'];
    var contrib = one && one.contributions ? one.contributions.map(function (c) { return { label: c.symbol, value: c.pp }; }) : [];
    return '<div class="sh-eyebrow">Performance</div><div class="sh-title">Portfolio Return Analysis</div>' +
      '<div class="sh-h">Proposed portfolio vs ' + b + '</div><div class="sh-cols c3">' + cards + '</div>' +
      '<div class="sh-h">Weighted portfolio return vs benchmark</div>' + groupedBars(groups, ['Proposed portfolio', b + ' (benchmark)'], 714, 230) +
      (contrib.length ? '<div class="sh-h">What drove the 1-year return (' + pct(one.value) + ') <small>weight × fund return</small></div>' +
        hbars(contrib, { width: 714, labelWidth: 70, row: Math.min(22, Math.floor(300 / contrib.length)), signed: true, fmt: pp }) : '') +
      '<div class="sh-box" style="margin-top:10px">' + R.data.text.returnShows.map(function (s) { return '<p>' + esc(s) + '</p>'; }).join('') + '</div>' +
      '<div class="sh-note">All ' + plural(R.inputs.funds.length, 'fund') + ' at target weights, set at the start of each period with no rebalancing. 3M and 6M are absolute; 1Y, 3Y and 5Y are per year. Hypothetical, not an actual track record.</div>';
  }

  function pagesWhyFunds(R) {
    var d = R.data, m = d.money, per = 8, pages = [];
    var cards = d.funds.map(function (f, i) {
      var r = m.rows[i], bits = ['Allocation ' + money(r.allocation)];
      if (m.sip) bits.push('SIP ' + money(r.sipPer) + '/' + E.FREQ[m.sip.frequency].noun);
      if (m.stp) bits.push('STP ' + money(r.stpPer) + '/' + E.FREQ[m.stp.frequency].noun);
      return '<div class="sh-fcard"><div class="t">' + esc(f.name) + ' (' + f.symbol + ')</div><div class="m">' + esc(f.category || '') + ' · ' + esc(f.assetClass || '') + ' · ' + bits.join(' · ') + '</div>' +
        '<div class="h">' + esc(f.description.headline) + '</div><p>' + esc(f.description.text) + '</p></div>';
    });
    for (var i = 0; i < cards.length; i += per) {
      pages.push('<div class="sh-eyebrow">Fund selection</div><div class="sh-title">Why These Funds' + (cards.length > per ? ' <small style="font-size:12px;color:#6B7280">(' + (i / per + 1) + ' of ' + Math.ceil(cards.length / per) + ')</small>' : '') + '</div>' +
        '<div class="sh-fcards">' + cards.slice(i, i + per).join('') + '</div>' +
        '<div class="sh-note" style="margin-top:10px">Descriptions are built from each fund\'s published holdings and expense ratio.</div>');
    }
    return pages;
  }

  function pageSummary(R) {
    var d = R.data, m = d.money, t = d.text, n = R.inputs.funds.length;
    var eq = (d.assetClasses.filter(function (a) { return a.name === 'Equity'; })[0] || { pct: 0 }).pct;
    var building = [(/^(8|11|18|8\d)$/.test(String(n)) ? 'An ' : 'A ') + n + '-fund, ' + money(m.total) + ' portfolio, ' + pct(eq, 0) + ' equity.', d.categoryMix.slice(0, 4).map(function (c) { return c.name + ' ' + pct(c.pct, 0); }).join(', ') + (d.categoryMix.length > 4 ? ', and others.' : '.')];
    var invest = [];
    if (m.lumpsum > 0) invest.push(money(m.lumpsum) + ' upfront (' + pct(m.pct.lumpsum, 0) + ') across all funds.');
    if (m.sip) invest.push(money(m.sip.amount) + ' every ' + E.FREQ[m.sip.frequency].noun + ' for ' + m.sip.duration + ' (' + money(m.sip.total) + ').');
    if (m.stp) invest.push(money(m.stp.amount) + ' every ' + E.FREQ[m.stp.frequency].noun + ' from wallet cash for ' + m.stp.duration + ' (' + money(m.stp.total) + ').');
    if (m.sip || m.stp) invest.push('Staggered entry averages the purchase price.');
    var P = d.returns.portfolio, past = ['1Y', '3Y', '5Y'].map(function (k) {
      var x = P[k]; return x && isNum(x.value) ? k + ': ' + pct(x.value) + ' a year vs ' + pct(x.bench) + ' for ' + R.inputs.benchmark + '.' : k + ': not available (' + (x && x.missing ? x.missing.join(', ') + ' too young' : '—') + ').';
    });
    past.push('Past returns may not repeat.');
    var box = function (title, items) { return '<div class="sh-card"><div class="sh-h" style="margin-top:0">' + title + '</div><ul class="sh-list">' + items.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ul></div>'; };
    return '<div class="sh-eyebrow">Summary</div><div class="sh-title">Rationale &amp; Next Steps</div>' +
      '<div class="sh-h">Why this plan fits</div><div class="sh-box"><p>' + esc(t.whyPlan) + '</p></div>' +
      '<div class="sh-cols c2" style="margin-top:12px">' + box('What you are building', building.concat([t.whyMix.split('. ').slice(-1)[0]])) + box('How it gets invested', invest) +
      box('Risks to keep in mind', t.risks) + box('Past record (not a guarantee)', past) + '</div>' +
      '<div class="sh-h">Suggested next steps</div><div class="sh-steps">' + t.nextSteps.map(function (s, i) {
        var p = s.split(': '), body = p.slice(1).join(': '); body = body.charAt(0).toUpperCase() + body.slice(1);
        return '<div class="sh-step"><span class="n">' + (i + 1) + '</span><b>' + esc(p[0]) + '</b>' + esc(body) + '</div>';
      }).join('') + '</div>' +
      '<div class="sh-disclaimer"><b>Disclaimer.</b> ' + esc(DISCLAIMER) + '</div>';
  }

  function pageCapOverlap(R) {
    var d = R.data;
    var order = ['Large', 'Mid', 'Small', 'Micro'];
    var mc = d.marketCap.rows.slice().sort(function (a, b) { var ia = order.indexOf(a.name), ib = order.indexOf(b.name); return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib); })
      .map(function (r) { var lab = { Large: 'Large (>$12.9B)', Mid: 'Mid (>$2.7B)', Small: 'Small (>$600M)', Micro: 'Micro (<$600M)' }[r.name] || r.name; return { label: lab, value: r.pct }; });
    var ac = d.assetClasses.map(function (a) { return { label: a.name, value: a.pct, color: a.name === 'Equity' ? '#0B2A78' : '#F2A541' }; });
    var top = d.overlap.topCompanies.map(function (c, i) {
      return '<tr><td>' + (i + 1) + '</td><td>' + esc(c.name) + '</td><td class="num">' + pct(c.pct) + '</td><td>' + esc(c.funds.join(', ')) + '</td></tr>';
    }).join('');
    var grid = overlapGrid(R);
    return '<div class="sh-eyebrow">Look-through</div><div class="sh-title">Market Cap, Overlap &amp; Top Holdings</div>' +
      '<div class="sh-cols c2"><div><div class="sh-h">Company size <small>% of portfolio</small></div>' + hbars(mc, { width: 330, labelWidth: 150, row: 20 }) + '</div>' +
      '<div><div class="sh-h">Asset class</div>' + hbars(ac, { width: 330, labelWidth: 90, row: 22 }) + '</div></div>' +
      '<div class="sh-h">10 largest underlying companies <small>across all funds</small></div>' +
      (top ? '<table class="sh-t compact"><thead><tr><th>#</th><th>Company</th><th class="num">% of portfolio</th><th>Held through</th></tr></thead><tbody>' + top + '</tbody></table>' : '<p class="sh-note">No company holdings (commodity funds only).</p>') +
      '<div class="sh-h">Holdings overlap <small>weight of common underlying holdings, %</small></div>' + grid;
  }

  /** N x N overlap grid (sample format): numbered funds, colour bands, "–" on the diagonal. */
  function overlapGrid(R) {
    var mx = R.data.overlap.matrix, n = mx.symbols.length;
    if (n < 2) return '<p class="sh-note">Overlap needs at least two funds.</p>';
    var names = {}; R.data.funds.forEach(function (f) { names[f.symbol] = f.name; });
    var band = function (v) { return v >= 80 ? 'b5' : v >= 60 ? 'b4' : v >= 40 ? 'b3' : v >= 20 ? 'b2' : 'b1'; };
    var txt = function (v) { return v >= 0.5 ? Math.round(v) + '%' : (v > 0 ? '<1%' : '0%'); };
    var dense = n > 10 ? ' dense' : '';
    var head = '<tr><th class="og-name"></th>' + mx.symbols.map(function (s, i) { return '<th>' + (i + 1) + '</th>'; }).join('') + '</tr>';
    var rows = mx.symbols.map(function (s, i) {
      var cells = mx.symbols.map(function (t, j) {
        if (i === j) return '<td class="og-diag">–</td>';
        var v = mx.values[i][j];
        if (!mx.available[i] || !mx.available[j]) return '<td class="og-na">n/a</td>';
        return '<td class="og ' + band(v) + '">' + txt(v) + '</td>';
      }).join('');
      return '<tr><th class="og-name"><span class="og-n">' + (i + 1) + '</span><b>' + s + '</b> <span class="og-full">' + esc(names[s] || '') + '</span></th>' + cells + '</tr>';
    }).join('');
    var na = mx.symbols.filter(function (s, i) { return !mx.available[i]; });
    return '<div class="og-block"><table class="og-grid' + dense + '"><thead>' + head + '</thead><tbody>' + rows + '</tbody></table>' +
      '<div class="og-legend"><span><i class="b1"></i>0–20</span><span><i class="b2"></i>20–40</span><span><i class="b3"></i>40–60</span>' +
      '<span><i class="b4"></i>60–80</span><span><i class="b5"></i>80+</span><em>lower = less duplication</em></div>' +
      '<div class="sh-note">Overlap = for each company held by both funds, the smaller of its two weights, added up (0% = no common companies, 100% = identical). ' +
      'Calculated from each fund\'s published holdings; a company listed under different tickers (e.g. a US listing and its home listing) counts as one company.' +
      (na.length ? ' n/a = ' + esc(na.join(', ')) + ' hold' + (na.length === 1 ? 's' : '') + ' no company shares.' : '') + '</div></div>';
  }

  function pageRiskCost(R) {
    var rk = R.data.risk, c = R.data.cost, b = R.inputs.benchmark;
    var v = function (o, k, f) { return o && isNum(o[k]) ? f(o[k]) : '—'; };
    var row = function (label, k, f, bk) {
      return '<tr><td>' + label + '</td><td class="num">' + v(rk['1Y'], k, f) + '</td><td class="num">' + (bk ? v(rk['1Y'], bk, f) : '1.00') + '</td><td class="num">' + v(rk['3Y'], k, f) + '</td><td class="num">' + (bk ? v(rk['3Y'], bk, f) : '1.00') + '</td></tr>';
    };
    var miss = ['1Y', '3Y'].filter(function (k) { return rk[k] && rk[k].missing; }).map(function (k) { return k + ': ' + rk[k].missing.join(', ') + ' too young'; });
    return '<div class="sh-eyebrow">Risk &amp; cost</div><div class="sh-title">Risk &amp; Cost</div>' +
      '<div class="sh-h">How much the portfolio has moved <small>daily closing prices, weights fixed at the start</small></div>' +
      '<table class="sh-t"><thead><tr><th>Measure</th><th class="num">1Y portfolio</th><th class="num">1Y ' + b + '</th><th class="num">3Y portfolio</th><th class="num">3Y ' + b + '</th></tr></thead><tbody>' +
      row('Volatility (a year)', 'volatility', function (x) { return pct(x); }, 'benchVolatility') +
      row('Worst fall from a peak', 'maxDrawdown', function (x) { return pct(x); }, 'benchMaxDrawdown') +
      row('Beta vs ' + b, 'beta', function (x) { return x.toFixed(2); }, null) + '</tbody></table>' +
      (miss.length ? '<div class="sh-note">Not available — ' + esc(miss.join('; ')) + '.</div>' : '') +
      '<div class="sh-box" style="margin-top:10px"><p><b>Volatility</b> is how much daily returns swing, scaled to a year. <b>Worst fall</b> is the largest drop from a high point within the period. <b>Beta</b> above 1 means the portfolio has moved more than ' + b + ' on the same days; below 1, less.</p></div>' +
      '<div class="sh-h">Cost</div><div class="sh-cols c3">' +
      '<div class="sh-card"><div class="k">Weighted expense ratio</div><div class="v">' + (isNum(c.expenseRatio) ? c.expenseRatio.toFixed(3) + '%' : '—') + '</div><div class="s">a year, charged inside the funds</div></div>' +
      '<div class="sh-card"><div class="k">Yearly cost on this plan</div><div class="v">' + money(c.perYear) + '</div><div class="s">on ' + money(R.data.money.total) + ' once fully invested</div></div>' +
      '<div class="sh-card"><div class="k">Per $10,000 invested</div><div class="v">' + (isNum(c.expenseRatio) ? money(c.expenseRatio * 100) : '—') + '</div><div class="s">a year</div></div></div>' +
      '<div class="sh-h">Expense ratio by fund</div><table class="sh-t compact"><thead><tr><th>Fund</th><th class="num">Weight</th><th class="num">Expense ratio</th><th class="num">Yearly cost</th></tr></thead><tbody>' +
      R.data.funds.map(function (f, i) { var a = R.data.money.rows[i].allocation; return '<tr><td><b>' + f.symbol + '</b> ' + esc(f.name) + '</td><td class="num">' + pct(f.weight, 1) + '</td><td class="num">' + (isNum(f.er) ? f.er.toFixed(2) + '%' : '—') + '</td><td class="num">' + (isNum(f.er) ? money(a * f.er / 100) : '—') + '</td></tr>'; }).join('') +
      '</tbody></table>';
  }

  function pageSources(R) {
    var rows = R.data.funds.map(function (f) {
      return '<tr><td><b>' + f.symbol + '</b></td><td>' + esc(f.name) + '</td><td>' + esc(f.holdingsSource || '—') + '</td></tr>';
    }).join('');
    return '<div class="sh-eyebrow">Data</div><div class="sh-title">Data Sources &amp; Method</div>' +
      '<table class="sh-t compact"><thead><tr><th>Fund</th><th>Name</th><th>Holdings, sectors and countries from</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<div class="sh-h">Method</div><div class="sh-box"><ul class="sh-list">' +
      '<li>Prices and returns: daily closing prices (price return, dividends not included); a period starts on the same calendar date, or the last close before it.</li>' +
      '<li>Holdings: each fund company\'s own published holdings file, or the fund\'s latest SEC Form N-PORT filing where the company does not publish one; refreshed on the 1st and 16th of each month.</li>' +
      '<li>Sectors: the official GICS classification of each company; countries by company location; company size from market value in USD.</li>' +
      '<li>Portfolio figures: each fund\'s figure weighted by its share of the plan. Amounts are split to the cent; any rounding cent goes to the largest fund.</li>' +
      '<li>Commodity funds hold physical metal or futures, so they have no sector, country or company size and are shown on their own lines.</li></ul></div>';
  }

  var FOOT = '<div class="sh-foot"><span>Prepared by <b>Armstrong</b> · Strategizing Wealth, Maximizing Opportunities</span><span class="pg"></span></div>';
  // Logo in the top-right corner of every report page. It sits AFTER the footer so page-splitting and the fit check ignore it.
  var LOGO = '<img class="sh-logo" src="armstrong_logo.jpg" alt="Armstrong">';
  // Report sections in print order. webOnly = shown on the website, never in the PDF.
  var SECTIONS = [
    { id: 'cover', label: 'Cover', fn: function (R) { return pageCover(R); } },
    { id: 'allocation', label: 'Recommended Funds & Allocation', fn: function (R) { return pageAllocation(R); } },
    { id: 'invest', label: 'How You Will Invest', fn: function (R) { return pageInvest(R); } },
    { id: 'sector', label: 'Sector Allocation', fn: function (R) { return pageSector(R); } },
    { id: 'country', label: 'Country Allocation', fn: function (R) { return pageCountry(R); } },
    { id: 'capoverlap', label: 'Market Cap, Overlap & Top Holdings', fn: function (R) { return pageCapOverlap(R); } },
    { id: 'fundreturns', label: 'Individual Fund Returns', fn: function (R) { return pageReturns(R); } },
    { id: 'portreturns', label: 'Portfolio Return Analysis', fn: function (R) { return pagePortfolioReturns(R); } },
    { id: 'riskcost', label: 'Risk & Cost', fn: function (R) { return pageRiskCost(R); } },
    { id: 'whyfunds', label: 'Why These Funds', fn: function (R) { return pagesWhyFunds(R); } },
    { id: 'summary', label: 'Rationale & Next Steps (includes the disclaimer)', fn: function (R) { return pageSummary(R); } },
    { id: 'sources', label: 'Data Sources & Method', fn: function (R) { return pageSources(R); }, webOnly: true }
  ];
  function makeSheet(inner, section, webOnly) {
    var s = document.createElement('section');
    s.className = 'sheet' + (webOnly ? ' web-only' : '');
    if (section) s.setAttribute('data-section', section);
    s.innerHTML = inner + FOOT + LOGO;
    return s;
  }
  function fits(s) {
    var foot = s.querySelector('.sh-foot'), last = foot.previousElementSibling;
    return !last || last.getBoundingClientRect().bottom <= foot.getBoundingClientRect().top - 4;
  }
  /** Content that does not fit moves to a "(continued)" sheet; a heading never stays behind without its content. */
  function paginate(s) {
    for (var guard = 0; guard < 20 && !fits(s); guard++) {
      var eyebrow = s.querySelector('.sh-eyebrow'), title = s.querySelector('.sh-title');
      var c = makeSheet((eyebrow ? eyebrow.outerHTML : '') +
        '<div class="sh-title">' + (title ? title.innerHTML.replace(/<small[\s\S]*<\/small>/, '').replace(/ \(continued\)$/, '') : '') + ' (continued)</div>',
        s.getAttribute('data-section'), s.classList.contains('web-only'));
      s.parentNode.insertBefore(c, s.nextSibling);
      var cFoot = c.querySelector('.sh-foot'), insertAt = cFoot;
      var minKeep = 3;                                   // eyebrow + title + at least one block stay
      while (!fits(s)) {
        var foot = s.querySelector('.sh-foot'), blocks = [];
        for (var el = s.firstElementChild; el && el !== foot; el = el.nextElementSibling) blocks.push(el);
        if (blocks.length <= minKeep) break;             // one block taller than a page: leave it, the check below flags it
        var mv = blocks[blocks.length - 1];
        c.insertBefore(mv, insertAt); insertAt = mv;
        var prev = s.querySelector('.sh-foot').previousElementSibling;
        if (prev && prev.classList.contains('sh-h')) { c.insertBefore(prev, insertAt); insertAt = prev; }
      }
      s = c;                                             // the continuation may itself need another page
    }
  }
  function renderReport(R) {
    var box = $('pbReport');
    box.innerHTML = '';
    SECTIONS.forEach(function (sec) {
      var out = sec.fn(R);
      (Array.isArray(out) ? out : [out]).forEach(function (html) {
        if (sec.webOnly) html = '<div class="sh-webonly">Shown on the website only — not included in the PDF</div>' + html;
        var s = makeSheet(html, sec.id, sec.webOnly); box.appendChild(s); paginate(s);
      });
    });
    var all = box.querySelectorAll('.sheet'), printable = box.querySelectorAll('.sheet:not(.web-only)'), N = printable.length, over = [];
    Array.prototype.forEach.call(printable, function (s, i) { s.querySelector('.pg').textContent = 'Confidential · Page ' + (i + 1) + ' of ' + N; });
    Array.prototype.forEach.call(all, function (s, i) {
      s.setAttribute('data-page', i + 1);
      if (s.classList.contains('web-only')) s.querySelector('.pg').textContent = 'Website only';
      if (!fits(s)) { s.classList.add('overflow'); over.push(i + 1); }   // still too full: a layout bug, flagged on screen
    });
    return over;
  }

  // ── PDF export (same method as the ETF factsheet: html2canvas per page -> jsPDF A4) ──
  var lastBuilt = null;            // the exact inputs the on-screen report was built from
  function markStale() {
    if (!lastBuilt) return;
    if (JSON.stringify(readInputs()) === lastBuilt) return;
    $('pdfBtn').disabled = true;
    $('pdfBtn').title = 'Inputs changed: build the report again before exporting';
    var note = document.getElementById('pbStaleNote');
    if (!note) { note = document.createElement('div'); note.id = 'pbStaleNote'; note.className = 'warn'; $('pbMessages').prepend(note); }
    note.textContent = 'Inputs changed since the report was built — click Build report again before exporting the PDF.';
  }
  function pdfFileName(R) {
    var d = R.inputs.client.reportDate.split('-');
    var name = R.data.text.clientName.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
    return name + ' - Armstrong New Investment Plan (' + MONTHS[Number(d[1]) - 1] + ' ' + d[0].slice(2) + ').pdf';
  }
  function fontsReady() {
    try {
      if (document.fonts && document.fonts.ready) {
        return document.fonts.ready.then(function () {
          return Promise.all([document.fonts.load('800 24px Inter'), document.fonts.load('400 12px Inter')]).catch(function () {});
        });
      }
    } catch (e) { /* older browsers */ }
    return Promise.resolve();
  }
  /** Wait until every logo on the pages being captured has finished loading. */
  function imagesReady(sheets) {
    var imgs = [];
    sheets.forEach(function (s) { Array.prototype.push.apply(imgs, s.querySelectorAll('img')); });
    return Promise.all(imgs.map(function (img) {
      if (img.complete) return Promise.resolve();
      return new Promise(function (ok) { img.onload = img.onerror = function () { ok(); }; });
    }));
  }
  // ── page picker: which sections go into the PDF ──
  function openPicker() {
    var R = window.__pbLast;
    if (!R || !lastBuilt || JSON.stringify(readInputs()) !== lastBuilt) { markStale(); return; }
    var present = {};
    Array.prototype.forEach.call(document.querySelectorAll('#pbReport .sheet:not(.web-only)'), function (s) {
      var id = s.getAttribute('data-section'); present[id] = (present[id] || 0) + 1;
    });
    $('pickList').innerHTML = SECTIONS.filter(function (sec) { return !sec.webOnly && present[sec.id]; }).map(function (sec) {
      var locked = sec.id === 'cover';
      return '<label class="' + (locked ? 'locked' : '') + '"><input type="checkbox" value="' + sec.id + '" checked' + (locked ? ' disabled' : '') + '> ' +
        esc(sec.label) + '<small>' + plural(present[sec.id], 'page') + (locked ? ' · always included' : '') + '</small></label>';
    }).join('');
    updatePickNote();
    var dlg = $('pdfPicker');
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  }
  function pickedSections() {
    return Array.prototype.filter.call($('pickList').querySelectorAll('input'), function (c) { return c.checked; })
      .map(function (c) { return c.value; });
  }
  function updatePickNote() {
    var picked = pickedSections(), n = 0;
    Array.prototype.forEach.call(document.querySelectorAll('#pbReport .sheet:not(.web-only)'), function (s) {
      if (picked.indexOf(s.getAttribute('data-section')) >= 0) n++;
    });
    var addDisc = picked.indexOf('summary') < 0;
    if (addDisc) n++;
    $('pickNote').textContent = 'PDF: ' + plural(n, 'page') + (addDisc ? ' (a disclaimer page is added at the end, because Rationale & Next Steps is not selected).' : '.');
  }
  function closePicker() { var dlg = $('pdfPicker'); if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); }

  function exportPdf(picked) {
    var R = window.__pbLast;
    if (!R || !lastBuilt || JSON.stringify(readInputs()) !== lastBuilt) { markStale(); return; }
    if (!window.jspdf || !window.html2canvas) { showMessages([['err', 'PDF tools did not load (check the internet connection) — try again.']]); return; }
    picked = picked || SECTIONS.map(function (s) { return s.id; });
    if (picked.indexOf('cover') < 0) picked.unshift('cover');
    var sheets = Array.prototype.slice.call(document.querySelectorAll('#pbReport .sheet:not(.web-only)')).filter(function (s) {
      return picked.indexOf(s.getAttribute('data-section')) >= 0;
    });
    if (sheets.some(function (s) { return s.classList.contains('overflow'); })) { showMessages([['err', 'A page is too full; the PDF was not created.']]); return; }
    // without the Rationale page, the disclaimer still goes in: a temporary last page, removed after capture
    var tempDisc = null;
    if (picked.indexOf('summary') < 0) {
      tempDisc = makeSheet('<div class="sh-eyebrow">Important information</div><div class="sh-title">Disclaimer</div>' +
        '<div class="sh-box"><p>' + esc(DISCLAIMER) + '</p></div>', 'disclaimer', false);
      $('pbReport').appendChild(tempDisc);
      sheets.push(tempDisc);
    }
    // number the pages for THIS pdf; the on-screen numbers are restored afterwards
    var oldNums = sheets.map(function (s) { return s.querySelector('.pg').textContent; });
    sheets.forEach(function (s, k) { s.querySelector('.pg').textContent = 'Confidential · Page ' + (k + 1) + ' of ' + sheets.length; });
    function restore() {
      sheets.forEach(function (s, k) { s.querySelector('.pg').textContent = oldNums[k]; });
      if (tempDisc && tempDisc.parentNode) tempDisc.parentNode.removeChild(tempDisc);
    }
    var doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4', compress: true });
    var W = 595.28, H = 841.89, btn = $('pdfBtn'), status = document.createElement('div');
    status.className = 'info'; $('pbMessages').prepend(status);
    btn.disabled = true; $('buildBtn').disabled = true;
    var i = 0;
    function next() {
      if (i >= sheets.length) return Promise.resolve();
      status.textContent = 'Creating PDF… page ' + (i + 1) + ' of ' + sheets.length;
      var s = sheets[i];
      s.classList.add('pdf-capture');
      return window.html2canvas(s, { scale: 3, useCORS: true, backgroundColor: '#FFFFFF', width: 794, height: 1123,
                                     windowWidth: 794, windowHeight: 1123, logging: false, imageTimeout: 0 })
        .then(function (canvas) {
          s.classList.remove('pdf-capture');
          if (i > 0) doc.addPage();
          doc.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, W, H, undefined, 'FAST');
          i += 1; return next();
        });
    }
    fontsReady().then(function () { return imagesReady(sheets); }).then(next).then(function () {
      var blob = doc.output('blob'), url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = pdfFileName(R);
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      status.textContent = 'PDF saved to your Downloads folder: ' + a.download + ' (' + sheets.length + ' pages).';
      window.__pbPdf = { name: a.download, pages: sheets.length, bytes: blob.size,
                         sections: sheets.map(function (s) { return s.getAttribute('data-section'); }) };
    }).catch(function (e) {
      status.className = 'err'; status.textContent = 'PDF could not be created: ' + e.message;
    }).then(function () { restore(); btn.disabled = false; $('buildBtn').disabled = false; });
  }

  // ── build ───────────────────────────────────────────────────────────────
  function showMessages(list) {
    $('pbMessages').innerHTML = list.map(function (m) { return '<div class="' + m[0] + '">' + esc(m[1]) + '</div>'; }).join('');
  }
  function build() {
    saveState();
    var inputs = readInputs();
    var syms = inputs.funds.map(function (f) { return f.symbol; }).concat([inputs.benchmark]);
    showMessages([['info', 'Building the report…']]);
    $('buildBtn').disabled = true;
    Promise.all(syms.filter(function (s) { return BASE.etfs[s]; }).map(loadFund)).then(function () {
      var R = E.buildPlan(inputs, { dashboard: BASE.dashboard, history: BASE.history, details: CACHE.details, holdings: CACHE.holdings });
      if (!R.ok) {
        $('pbReport').innerHTML = ''; lastBuilt = null; $('pdfBtn').disabled = true;
        showMessages(R.errors.map(function (e) { return ['err', e]; }));
        return;
      }
      var over = renderReport(R);
      lastBuilt = JSON.stringify(inputs);
      $('pdfBtn').disabled = over.length > 0;
      $('pdfBtn').title = over.length ? 'A page is too full' : 'Download this report as a PDF';
      var msgs = [['info', 'Report built: ' + document.querySelectorAll('#pbReport .sheet').length + ' pages. All ' + R.checks.length + ' checks passed.']];
      R.warnings.forEach(function (w) { msgs.push(['warn', 'Note (not printed): ' + w]); });
      if (over.length) msgs.push(['err', 'Layout: page ' + over.join(', ') + ' is too full (outlined in red).']);
      showMessages(msgs);
      window.__pbLast = R;                     // for automated checks
      $('pbReport').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }).catch(function (e) {
      showMessages([['err', 'Could not load fund data: ' + e.message]]);
    }).then(function () { $('buildBtn').disabled = false; });
  }

  // ── wire up ─────────────────────────────────────────────────────────────
  function init() {
    applyTheme();
    $('themeToggleBtn').addEventListener('click', toggleTheme);
    $('addFundBtn').addEventListener('click', addFund);
    $('fundSearch').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addFund(); } });
    $('fundRows').addEventListener('input', function (e) {
      var i = e.target.getAttribute('data-i'); if (i === null) return;
      funds[Number(i)].weight = e.target.value === '' ? '' : Number(e.target.value);
      updateTotal(); saveState();
    });
    $('fundRows').addEventListener('click', function (e) {
      var i = e.target.getAttribute('data-rm'); if (i === null) return;
      funds.splice(Number(i), 1); renderFundRows(); saveState();
    });
    FIELDS.forEach(function (f) { $(f).addEventListener('change', saveState); });
    $('buildBtn').addEventListener('click', build);
    $('pdfBtn').addEventListener('click', openPicker);
    $('pickList').addEventListener('change', updatePickNote);
    $('pickAll').addEventListener('click', function () { $('pickList').querySelectorAll('input').forEach(function (c) { c.checked = true; }); updatePickNote(); });
    $('pickNone').addEventListener('click', function () { $('pickList').querySelectorAll('input:not([disabled])').forEach(function (c) { c.checked = false; }); updatePickNote(); });
    $('pickCancel').addEventListener('click', closePicker);
    $('pickGo').addEventListener('click', function () { var p = pickedSections(); closePicker(); exportPdf(p); });
    $('pbForm').addEventListener('input', function (e) { if (e.target.id !== 'fundSearch') markStale(); });
    $('clearBtn').addEventListener('click', function () {
      if (!window.confirm('Clear all inputs and the report?')) return;
      funds = []; FIELDS.forEach(function (f) { if ($(f).tagName === 'INPUT') $(f).value = ''; });
      $('reportDate').value = todayISO(); $('benchmark').value = 'VOO';
      renderFundRows(); saveState(); $('pbReport').innerHTML = ''; showMessages([]);
    });
    // nothing can be added or built until the fund list and prices are in
    ['buildBtn', 'addFundBtn', 'fundSearch'].forEach(function (id) { $(id).disabled = true; });
    showMessages([['info', 'Loading fund data…']]);
    loadBase().then(function () {
      loadState(); renderFundRows();
      ['buildBtn', 'addFundBtn', 'fundSearch'].forEach(function (id) { $(id).disabled = false; });
      showMessages([]);
      document.body.setAttribute('data-pb-ready', '1');
    }).catch(function (e) {
      showMessages([['err', 'Could not load dashboard data: ' + e.message]]);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
}());
