/* ═══════════════════════════════════════════════════════════
   Armstrong Capital — UCITS fund page (ucits-fund.html?isin=…)
   Ported from etf.js (which is unchanged). Data: ucits/funds/<ISIN>.json and ucits/list.json,
   written daily by ucits_site_engine.py; compare indices from ucits/indices/<CODE>.json on demand.
═══════════════════════════════════════════════════════════ */

'use strict';

const UC = window.UcitsCore;

// ── State ──
let isin = '';
let FUND = null;          // ucits/funds/<ISIN>.json
let LISTMETA = null;      // ucits/list.json (indices, as_of, risk-free rate)
let priceChart = null, captureChart = null, drawdownChart = null;
let chartTimeframe = '1Y';
const compareBenchmarks = new Set();
const loadedIndices = {};

const MAIN_CODES = ['SPY', 'NDX', 'NIFTY50', 'NIFTY500'];
const BENCHMARK_COLOR = { SPY: '#ef4444', NDX: '#f59e0b', NIFTY50: '#8b5cf6', NIFTY500: '#14b8a6' };
const OTHER_COLORS = ['#0ea5e9', '#22c55e', '#e11d48', '#a855f7', '#eab308', '#06b6d4', '#f97316', '#84cc16', '#ec4899',
                      '#64748b', '#10b981', '#d946ef', '#facc15', '#3b82f6', '#fb7185', '#2dd4bf', '#c084fc', '#fbbf24', '#94a3b8'];
const ALL_PERIODS = ['1W', '15D', '1M', '2M', '3M', '6M', '9M', '12M', '2Y', '3Y', '5Y', '7Y', '10Y'];
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ASSET_THEMES = {
  'Equity': { accent: '#6366f1', glow: 'rgba(99, 102, 241, 0.15)' },
  'Fixed Income': { accent: '#14b8a6', glow: 'rgba(20, 184, 166, 0.15)' },
  'Money Markets': { accent: '#10b981', glow: 'rgba(16, 185, 129, 0.15)' },
  'Multi-Asset': { accent: '#8b5cf6', glow: 'rgba(139, 92, 246, 0.15)' },
  'Default': { accent: '#3b82f6', glow: 'rgba(59, 130, 246, 0.15)' },
};

document.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  isin = (new URLSearchParams(window.location.search).get('isin') || '').toUpperCase().trim();
  await loadAllData();
});

// ── Theme (same key as every page) ──
const THEME_KEY = 'dashboard_theme';
function initTheme() {
  let isLight = false;
  try { isLight = (localStorage.getItem(THEME_KEY) || 'dark') === 'light'; } catch (e) { /* private mode */ }
  document.body.classList.toggle('light-theme', isLight);
  const b = document.getElementById('themeToggleBtn');
  if (b) b.textContent = isLight ? '🌙 Dark Mode' : '☀️ Light Mode';
}
function toggleEtfTheme() {
  const isLight = document.body.classList.toggle('light-theme');
  try { localStorage.setItem(THEME_KEY, isLight ? 'light' : 'dark'); } catch (e) { /* private mode */ }
  const b = document.getElementById('themeToggleBtn');
  if (b) b.textContent = isLight ? '🌙 Dark Mode' : '☀️ Light Mode';
  if (FUND && FUND.state !== 'no_data') { renderPriceChart(); renderRiskCharts(); }
}

// ── Helpers ──
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function pctTxt(v, dp) { return v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(dp == null ? 2 : dp) + '%'; }
function hexToRgba(hex, alpha) {
  const h = hex.replace('#', '');
  return `rgba(${parseInt(h.substring(0, 2), 16)}, ${parseInt(h.substring(2, 4), 16)}, ${parseInt(h.substring(4, 6), 16)}, ${alpha})`;
}
function indexLabel(code) {
  const ix = LISTMETA && (LISTMETA.indices || []).find(i => i.code === code);
  return ix ? ix.label : code;
}
function indexColor(code) {
  if (BENCHMARK_COLOR[code]) return BENCHMARK_COLOR[code];
  const others = ((LISTMETA && LISTMETA.indices) || []).filter(i => i.group === 'other').map(i => i.code);
  return OTHER_COLORS[Math.max(0, others.indexOf(code)) % OTHER_COLORS.length];
}
function fundLabel() { return FUND ? FUND.name : isin; }
function getSignalEmoji(sig) { return sig === 'Strong' ? '🟢' : sig === 'Neutral' ? '🟡' : sig === 'Weak' ? '🔴' : '⚪'; }
function formatSize(v) {
  if (v == null || isNaN(v)) return '—';
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  return `$${Math.round(v).toLocaleString()}`;
}
function getHeatmapCellClass(val) {
  if (val == null) return 'hm-cell-neu';
  if (val >= 15) return 'hm-cell-pos-5';
  if (val >= 8) return 'hm-cell-pos-4';
  if (val >= 4) return 'hm-cell-pos-3';
  if (val >= 1) return 'hm-cell-pos-2';
  if (val > 0) return 'hm-cell-pos-1';
  if (val <= -15) return 'hm-cell-neg-5';
  if (val <= -8) return 'hm-cell-neg-4';
  if (val <= -4) return 'hm-cell-neg-3';
  if (val <= -1) return 'hm-cell-neg-2';
  return 'hm-cell-neg-1';
}
function showOverlay(v) { const o = document.getElementById('etfLoadingOverlay'); if (o) o.style.display = v ? 'flex' : 'none'; }
function setReady(state) { window.__ucitsFundReady = state; }

// ── Load ──
async function loadAllData() {
  showOverlay(true);
  try {
    const lr = await fetch('ucits-data/list.json?nocache=' + Date.now());
    if (lr.ok) LISTMETA = await lr.json();
  } catch (e) { console.warn('list.json not available'); }
  if (!isin) { showNoData(null); return; }
  // A code that is not in the fund list has no page data — say so without fetching.
  if (LISTMETA && Array.isArray(LISTMETA.funds) && !LISTMETA.funds.some(f => f.isin === isin)) { showNoData(null); return; }
  let res;
  try {
    res = await fetch('ucits-data/funds/' + encodeURIComponent(isin) + '.json?nocache=' + Date.now());
  } catch (e) {
    showFatal('Could not load the fund data. Please check the connection and try again.');
    return;
  }
  // Production storage answers a missing file with 400 ("Object not found") through the proxy.
  if (res.status === 404 || res.status === 400) { showNoData(null); return; }
  if (!res.ok) { showFatal('Could not load the fund data (HTTP ' + res.status + ').'); return; }
  try {
    FUND = await res.json();
  } catch (e) {
    showFatal('The fund data file could not be read.');
    return;
  }
  if (FUND.state === 'no_data' || !FUND.nav || !FUND.nav.dates.length) { showNoData(FUND); return; }
  try {
    renderAll();
    setReady('ok');
  } catch (e) {
    console.error(e);
    showFatal('Something went wrong drawing this page.');
  }
}

function showNoData(f) {
  showOverlay(false);
  const known = f || (LISTMETA && (LISTMETA.funds || []).find(x => x.isin === isin));
  document.getElementById('etfErrorTitle').textContent = 'No NAV data for this fund';
  document.getElementById('etfErrorMsg').textContent = known
    ? `${known.name} (${known.isin}) has no NAV history yet, so there is nothing to analyse.`
    : `No UCITS fund with code "${isin || '—'}" is in the list.`;
  document.getElementById('etfErrorOverlay').style.display = 'flex';
  setReady('no_data');
}
function showFatal(msg) {
  showOverlay(false);
  document.getElementById('etfErrorTitle').textContent = 'Fund page unavailable';
  document.getElementById('etfErrorMsg').textContent = msg;
  document.getElementById('etfErrorOverlay').style.display = 'flex';
  setReady('error');
}

function renderAll() {
  const theme = ASSET_THEMES[FUND.asset_class] || ASSET_THEMES.Default;
  document.documentElement.style.setProperty('--etf-accent', theme.accent);
  document.documentElement.style.setProperty('--etf-accent-glow', theme.glow);
  document.title = `${FUND.name} | Armstrong Capital`;
  document.getElementById('navAsOf').textContent = 'NAV as of: ' + FUND.latest_date;

  populateHero();
  populateKeyFacts();
  populateReturnsTable();
  populateHeatmapTable();
  populateMomentumSection();
  populateMonthlyReturns();
  populateRiskAnalysis();
  buildOtherMenu();
  renderPriceChart();

  showOverlay(false);
  document.getElementById('etfHero').style.display = 'block';
  document.getElementById('etfMain').style.display = 'flex';
  publishCtx();
}

function publishCtx() {
  window.__ucitsFundCtx = {
    fund: FUND, list: LISTMETA, loadedIndices,
    compareSelection: Array.from(compareBenchmarks), chartRange: chartTimeframe,
  };
}

// ── Hero ──
function populateHero() {
  document.getElementById('etfTicker').textContent = FUND.isin;
  document.getElementById('etfFullName').textContent = FUND.name;
  document.getElementById('etfAssetBadge').textContent = FUND.asset_class || 'N/A';
  document.getElementById('etfCatBadge').textContent = FUND.category || 'N/A';
  const st = UC.stateLabel(FUND);
  document.getElementById('etfDescription').innerHTML =
    `${esc(UC.fundIntro(FUND))} NAV in US dollars (USD share class).` +
    (st ? ` <strong class="uc-state uc-state-${FUND.state}">⚠ ${esc(st.charAt(0).toUpperCase() + st.slice(1))} — figures end on that date.</strong>` : '');
  const pill = document.getElementById('etfSignalPill');
  if (FUND.signal) {
    pill.className = `etf-signal-pill ${FUND.signal.toLowerCase()}`;
    pill.textContent = `${getSignalEmoji(FUND.signal)} ${FUND.signal}`;
  } else {
    pill.className = 'etf-signal-pill';
    pill.textContent = FUND.class_rank ? `Rank ${FUND.class_rank} of ${FUND.class_size}` : 'No signal';
  }
  const r = FUND.returns || {};
  const metrics = [
    { label: 'Latest NAV', val: FUND.latest_nav != null ? `$${FUND.latest_nav.toFixed(2)}` : '—', cls: '' },
    { label: 'NAV Date', val: FUND.latest_date || '—', cls: FUND.state === 'stale' ? 'red' : '' },
    { label: '1-Day Change', val: pctTxt(FUND.chg_1d), cls: FUND.chg_1d >= 0 ? 'green' : 'red' },
    { label: '1W Return', val: pctTxt(r['1W']), cls: r['1W'] >= 0 ? 'green' : 'red' },
    { label: '1M Return', val: pctTxt(r['1M']), cls: r['1M'] >= 0 ? 'green' : 'red' },
  ];
  document.getElementById('etfKeyMetrics').innerHTML = metrics.map(m => `
    <div class="etf-metric-item">
      <span class="etf-metric-val ${m.val === '—' ? '' : m.cls}">${esc(m.val)}</span>
      <span class="etf-metric-lbl">${m.label}</span>
    </div>`).join('');
}

// ── Key facts (FT, monthly) ──
function populateKeyFacts() {
  const k = FUND.key_facts || {};
  const ft = k.fetched ? `FT Markets, fetched ${k.fetched}` : 'Not available from FT Markets';
  const sizeSub = k.fund_size_usd != null
    ? `≈ USD, converted from GBP ${(k.fund_size_gbp / 1e6).toFixed(1)}m at the GBP/USD rate of ${k.fund_size_asof} (fund size as of ${k.fund_size_asof})`
    : 'Fund-level size; not available';
  const cards = [
    { label: 'Expense Ratio (OCF)', val: k.ocf_pct != null ? `${k.ocf_pct.toFixed(2)}%` : '—', desc: `Ongoing charge of this share class · ${ft}`, icon: '💸' },
    { label: 'Fund Size', val: formatSize(k.fund_size_usd), desc: sizeSub, icon: '🏦', title: k.fund_size_gbp != null ? `GBP ${(k.fund_size_gbp / 1e6).toFixed(1)}m` : '' },
    { label: 'Launch Date', val: k.launch_date || '—', desc: 'Share-class launch date', icon: '📅' },
    { label: 'Morningstar Category', val: k.ms_category || '—', desc: ft, icon: '🏷️' },
    { label: 'Fund Managers', val: (k.managers && k.managers.length) ? k.managers.join(', ') : '—', desc: ft, icon: '👤' },
    { label: 'Domicile', val: FUND.domicile || '—', desc: 'From the ISIN country code', icon: '🌍' },
    { label: 'Category · Asset Class', val: `${FUND.category || '—'} · ${FUND.asset_class || '—'}`, desc: 'From the Armstrong UCITS fund list', icon: '📂' },
    { label: 'Currency', val: 'USD', desc: `NAV history since ${FUND.history_start} · source: ${FUND.nav_source === 'ft' ? 'FT Markets' : FUND.nav_source}`, icon: '💵' },
  ];
  document.getElementById('fundamentalsGrid').innerHTML = cards.map(c => `
    <div class="fund-card" ${c.title ? `title="${esc(c.title)}"` : ''}>
      <div class="fund-icon-circle">${c.icon}</div>
      <div class="fund-info-block">
        <span class="fund-lbl">${c.label}</span>
        <span class="fund-val">${esc(c.val)}</span>
        <span class="fund-sub-lbl">${esc(c.desc)}</span>
      </div>
    </div>`).join('');
}

// ── Returns vs S&P 500 / Nasdaq-100 (same window as the fund) ──
function populateReturnsTable() {
  const spy = (FUND.bench_returns || {}).SPY || {};
  const ndx = (FUND.bench_returns || {}).NDX || {};
  const fr = FUND.returns || {};
  document.getElementById('returnsTableBody').innerHTML = ['1W', '1M', '3M', '6M', '12M', '2Y', '3Y', '5Y'].map(p => {
    const f = fr[p], s = spy[p], n = ndx[p];
    const vs = f != null && s != null ? f - s : null;
    const vn = f != null && n != null ? f - n : null;
    return `<tr>
      <td class="mono" style="font-weight:700;">${p}</td>
      <td class="mono ${f >= 0 ? 'green' : f < 0 ? 'red' : ''}">${f != null ? f.toFixed(2) + '%' : '—'}</td>
      <td class="mono" style="color:var(--text-secondary);">${s != null ? s.toFixed(2) + '%' : '—'}</td>
      <td class="mono" style="color:var(--text-secondary);">${n != null ? n.toFixed(2) + '%' : '—'}</td>
      <td class="mono etf-ret-cell ${vs >= 0 ? 'pos' : vs < 0 ? 'neg' : ''}">${pctTxt(vs)}</td>
      <td class="mono etf-ret-cell ${vn >= 0 ? 'pos' : vn < 0 ? 'neg' : ''}">${pctTxt(vn)}</td>
    </tr>`;
  }).join('');
}

function populateHeatmapTable() {
  const fr = FUND.returns || {};
  const spy = (FUND.bench_returns || {}).SPY || {};
  const cell = v => `<td class="${getHeatmapCellClass(v)}">${v != null ? (v >= 0 ? '+' : '') + v.toFixed(1) + '%' : '—'}</td>`;
  document.getElementById('heatmapRowBody').innerHTML = `
    <tr><td class="hm-row-label">Fund Returns</td>${ALL_PERIODS.map(p => cell(fr[p])).join('')}</tr>
    <tr><td class="hm-row-label">S&amp;P 500 (same dates)</td>${ALL_PERIODS.map(p => cell(spy[p])).join('')}</tr>
    <tr><td class="hm-row-label">Outperformance vs S&amp;P 500</td>${ALL_PERIODS.map(p =>
      cell(fr[p] != null && spy[p] != null ? fr[p] - spy[p] : null)).join('')}</tr>`;
}

// ── Momentum ──
function populateMomentumSection() {
  const ms = FUND.momentum_score;
  document.getElementById('gaugeScore').textContent = ms != null ? ms.toFixed(1) : '—';
  const clamped = Math.max(-30, Math.min(30, ms || 0));
  document.getElementById('gaugeNeedleWrap').style.transform = `translate(-50%, 0) rotate(${(clamped / 30) * 90}deg)`;

  const box = document.getElementById('momentumSignalBox');
  const rank = UC.rankLabel(FUND);
  if (FUND.signal) {
    box.className = `sig-status-box ${FUND.signal.toLowerCase()}`;
    box.innerHTML = `Signal: <strong>${FUND.signal}</strong> · ${esc(rank)}`;
  } else if (FUND.state === 'stale') {
    box.className = 'sig-status-box';
    box.innerHTML = `No signal — ${esc(UC.stateLabel(FUND))}`;
  } else if (FUND.class_rank) {
    box.className = 'sig-status-box';
    box.innerHTML = `Rank only: <strong>${esc(rank)}</strong> (fewer than 3 funds in this asset class)`;
  } else {
    box.className = 'sig-status-box';
    box.innerHTML = 'No signal yet — needs 12 months of NAV history';
  }
  document.getElementById('momentumNote').textContent =
    `Signal is relative to ${FUND.asset_class} funds: the top third of the asset class by score is Strong, the middle third Neutral, the bottom third Weak.`;

  const weights = { '1M': 0.20, '3M': 0.30, '6M': 0.30, '12M': 0.20 };
  const fr = FUND.returns || {};
  let total = 0, complete = true;
  document.getElementById('momentumBreakdownBody').innerHTML = ['1M', '3M', '6M', '12M'].map(p => {
    const ret = fr[p];
    if (ret == null) { complete = false; return `<tr><td class="mono" style="font-weight:600;">${p} Ret</td><td class="mono">—</td><td class="mono">${weights[p] * 100}%</td><td class="mono">—</td></tr>`; }
    const c = ret * weights[p];
    total += c;
    return `<tr>
      <td class="mono" style="font-weight:600;">${p} Ret</td>
      <td class="mono">${pctTxt(ret)}</td>
      <td class="mono">${(weights[p] * 100).toFixed(0)}%</td>
      <td class="mono ${c >= 0 ? 'green' : 'red'}">${c >= 0 ? '+' : ''}${c.toFixed(2)}</td>
    </tr>`;
  }).join('');
  document.getElementById('momentumTotalRow').innerHTML = complete
    ? `<td>Composite Score</td><td>—</td><td>100%</td><td class="${total >= 0 ? 'green' : 'red'}" style="font-size:14px; font-weight:800;">${total.toFixed(2)}</td>`
    : `<td colspan="4">Not enough history yet (needs 12 months)</td>`;
}

// ── Price chart with compare indices ──
async function ensureIndex(code) {
  if (loadedIndices[code]) return true;
  try {
    const r = await fetch('ucits-data/indices/' + encodeURIComponent(code) + '.json');
    if (!r.ok) return false;
    const j = await r.json();
    loadedIndices[code] = { dates: j.dates, values: j.values, label: j.label };
    return true;
  } catch (e) { return false; }
}

function getPriceChartData() {
  const dates = FUND.nav.dates, vals = FUND.nav.values;
  let start = 0, end = dates.length - 1;
  if (chartTimeframe === 'custom') {
    const from = document.getElementById('etfFromDate').value, to = document.getElementById('etfToDate').value;
    if (from) start = Math.max(0, UC.idxOnOrBefore(dates, from));
    if (to) { const t = UC.idxOnOrBefore(dates, to); if (t > start) end = t; }
  } else if (chartTimeframe !== 'All') {
    const months = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12, '3Y': 36, '5Y': 60 }[chartTimeframe] || 12;
    start = Math.max(0, UC.idxOnOrBefore(dates, UC.shiftMonthsISO(dates[end], months)));
  }
  const labels = dates.slice(start, end + 1);
  const raw = vals.slice(start, end + 1);
  const toPct = arr => UC.normaliseFrom(arr, 0).map(v => v == null ? null : v - 100);
  const benchPct = {};
  compareBenchmarks.forEach(code => {
    const ix = loadedIndices[code];
    if (!ix) return;
    benchPct[code] = toPct(UC.alignToDates(ix.dates, ix.values, labels));
  });
  return { labels, raw, pct: toPct(raw), benchPct };
}

function orderedCompare() {
  const others = ((LISTMETA && LISTMETA.indices) || []).filter(i => i.group === 'other').map(i => i.code);
  return MAIN_CODES.concat(others).filter(c => compareBenchmarks.has(c));
}

function renderPriceChart() {
  const canvas = document.getElementById('priceChartCanvas');
  if (!canvas) return;
  if (priceChart) priceChart.destroy();
  const isLight = document.body.classList.contains('light-theme');
  const fontColor = isLight ? '#475569' : '#8b9ab5';
  const gridColor = isLight ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.05)';
  const t = getPriceChartData();
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--etf-accent').trim() || '#6366f1';
  const compareOn = compareBenchmarks.size > 0;
  const datasets = [];
  if (compareOn) {
    datasets.push({ label: 'Fund Return (%)', data: t.pct, borderColor: accent, borderWidth: 2.5, pointRadius: 0, pointHoverRadius: 5, tension: 0.1, fill: false });
    orderedCompare().forEach(code => {
      if (!t.benchPct[code]) return;
      datasets.push({ label: `${indexLabel(code)} (%)`, data: t.benchPct[code], borderColor: indexColor(code), borderWidth: 1.5,
        borderDash: [5, 4], pointRadius: 0, pointHoverRadius: 4, tension: 0.1, fill: false, spanGaps: true });
    });
  } else {
    const g = canvas.getContext('2d').createLinearGradient(0, 0, 0, 400);
    g.addColorStop(0, hexToRgba(accent, 0.3));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    datasets.push({ label: 'Fund NAV ($)', data: t.raw, borderColor: accent, backgroundColor: g, borderWidth: 2, pointRadius: 0, pointHoverRadius: 6, tension: 0.05, fill: true });
  }
  priceChart = new Chart(canvas, {
    type: 'line',
    data: { labels: t.labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: true, position: 'top', labels: { color: fontColor, font: { family: 'Inter', size: 11, weight: '500' } } },
        tooltip: {
          backgroundColor: isLight ? '#ffffff' : '#161a24', titleColor: isLight ? '#0f172a' : '#f0f2ff',
          bodyColor: isLight ? '#475569' : '#8b9ab5', borderColor: isLight ? '#cbd5e1' : 'rgba(255,255,255,0.1)', borderWidth: 1, padding: 10,
          callbacks: { label: c => `${c.dataset.label}: ${c.parsed.y == null ? '—' : compareOn ? c.parsed.y.toFixed(2) + '%' : '$' + c.parsed.y.toFixed(2)}` },
        },
      },
      scales: {
        x: { grid: { color: gridColor }, ticks: { color: fontColor, font: { family: 'JetBrains Mono', size: 9 }, maxTicksLimit: 8 } },
        y: { grid: { color: gridColor }, ticks: { color: fontColor, font: { family: 'JetBrains Mono', size: 9 }, callback: v => compareOn ? v.toFixed(1) + '%' : '$' + v.toFixed(1) } },
      },
    },
  });
  window.__ucitsChartLines = datasets.length;
  const ft = document.getElementById('priceChartFooter');
  if (ft) {
    ft.textContent = compareOn
      ? `Return (%) from 0.00% on ${t.labels[0]}, vs ${orderedCompare().map(indexLabel).join(', ')} (index close on or before each NAV date; indices in their own currency).`
      : `Daily NAV (USD) from ${t.labels[0]} to ${t.labels[t.labels.length - 1]}.`;
  }
  publishCtx();
}

window.setEtfTf = function (tf) {
  chartTimeframe = tf;
  document.querySelectorAll('#etfTfPills .etf-tf-btn').forEach(b => b.classList.toggle('active', b.getAttribute('data-tf') === tf));
  const c = document.getElementById('etfCustomDates');
  if (c) c.style.display = tf === 'custom' ? 'flex' : 'none';
  if (tf !== 'custom') renderPriceChart();
};

function styleCompareButton(code) {
  const on = compareBenchmarks.has(code);
  document.querySelectorAll(`[data-idx="${code}"]`).forEach(btn => {
    btn.classList.toggle('active', on);
    btn.style.borderColor = on ? indexColor(code) : '';
    btn.style.color = on ? indexColor(code) : '';
  });
  const otherOn = Array.from(compareBenchmarks).filter(c => !MAIN_CODES.includes(c)).length;
  const ob = document.getElementById('otherBtn');
  if (ob) ob.textContent = otherOn ? `Other (${otherOn}) ▾` : 'Other ▾';
}

window.toggleCompareIndex = async function (code) {
  if (compareBenchmarks.has(code)) {
    compareBenchmarks.delete(code);
  } else {
    const ok = await ensureIndex(code);
    if (!ok) {
      document.getElementById('priceChartFooter').textContent = `${indexLabel(code)} data is not available right now.`;
      return;
    }
    compareBenchmarks.add(code);
  }
  styleCompareButton(code);
  renderPriceChart();
};

function buildOtherMenu() {
  const menu = document.getElementById('otherMenu');
  const others = ((LISTMETA && LISTMETA.indices) || []).filter(i => i.group === 'other');
  if (!others.length) { document.getElementById('otherWrap').style.display = 'none'; return; }
  menu.innerHTML = others.map(i =>
    `<button class="uc-other-item" data-idx="${esc(i.code)}" onclick="toggleCompareIndex('${esc(i.code)}')">${esc(i.label)}</button>`).join('');
}
window.toggleOtherMenu = function (ev) {
  if (ev) ev.stopPropagation();
  document.getElementById('otherMenu').classList.toggle('open');
};
document.addEventListener('click', e => {
  const m = document.getElementById('otherMenu');
  if (m && m.classList.contains('open') && !e.target.closest('#otherWrap')) m.classList.remove('open');
});

// ── Seasonality (monthly calendar) vs S&P 500 ──
function populateMonthlyReturns() {
  const headRow = document.getElementById('monthlyReturnsHeadRow');
  const body = document.getElementById('monthlyReturnsBody');
  const desc = document.getElementById('monthlyReturnsDesc');
  const footer = document.getElementById('monthlyReturnsFooter');
  const calendar = FUND.monthly_calendar || {};
  const totals = FUND.annual_totals || {};
  const asOf = FUND.latest_date;
  if (!Object.keys(calendar).length) {
    desc.textContent = 'Not enough history yet (needs 1 full month of NAVs).';
    headRow.innerHTML = ''; body.innerHTML = ''; footer.textContent = '';
    document.getElementById('seasonalityBestWorst').innerHTML = '';
    return;
  }
  desc.textContent = 'Calendar-year monthly returns of this fund, from daily NAVs.';
  headRow.innerHTML = `<th class="hm-row-label">Year</th>` + MONTH_ABBR.map(m => `<th>${m}</th>`).join('') + `<th>Total</th>`;
  const years = Object.keys(calendar).map(Number).sort((a, b) => b - a);
  const rowsHtml = years.map(y => {
    const months = calendar[y] || {};
    const cells = MONTH_ABBR.map(m => months[m] == null ? `<td class="hm-cell-neu">—</td>`
      : `<td class="${getHeatmapCellClass(months[m])}">${pctTxt(months[m])}</td>`).join('');
    const t = totals[y];
    const tc = t == null ? `<td class="hm-row-label">—</td>`
      : `<td class="hm-row-label ${t >= 0 ? 'green' : 'red'}" style="font-weight:700;">${pctTxt(t)}</td>`;
    return `<tr><td class="hm-row-label">${y}</td>${cells}${tc}</tr>`;
  }).join('');

  // Avg rows vs S&P 500 over the same years (helpers from etf-pdf-report.js)
  const fundByYear = rpSmhByYear(calendar);
  const spyByYear = rpSmhByYear(FUND.spy_monthly_calendar || {});
  const spyAnnual = FUND.spy_annual_totals || {};
  const common = years.map(String).filter(y => spyByYear[y]);
  const pick = o => { const r = {}; common.forEach(y => { if (o[y]) r[y] = o[y]; }); return r; };
  const fundAvg = common.length ? rpMonthlyAvg(pick(fundByYear)) : null;
  let avgHtml = '';
  if (common.length) {
    const spyAvg = rpMonthlyAvg(pick(spyByYear));
    const avgCell = v => v == null ? `<td class="hm-cell-neu">—</td>` : `<td class="${getHeatmapCellClass(v)}">${pctTxt(v)}</td>`;
    const fyCell = v => v == null ? `<td class="hm-row-label">—</td>` : `<td class="hm-row-label ${v >= 0 ? 'green' : 'red'}" style="font-weight:700;">${pctTxt(v)}</td>`;
    const row = (label, arr, fy) => `<tr class="etf-sea-avg"><td class="hm-row-label">${label}</td>${arr.map(avgCell).join('')}${fyCell(fy)}</tr>`;
    avgHtml = `<tr class="etf-sea-gap"><td colspan="14"></td></tr>` +
      row('S&amp;P 500 Avg', spyAvg, avgOf(common.map(y => spyAnnual[y]))) +
      row('Fund Avg', fundAvg, avgOf(common.map(y => totals[y])));
  }
  body.innerHTML = rowsHtml + avgHtml;
  footer.textContent = `Latest calendar month is month-to-date as of the fund's NAV date ${asOf}. ` +
    (common.length ? `Avg rows = mean across ${common.length} years with S&P 500 history, for a like-for-like comparison.` : '');
  renderSeasonalityBestWorst(years, totals, spyAnnual, asOf, fundAvg);
}

function renderSeasonalityBestWorst(years, totals, spyAnnual, asOf, fundAvg) {
  const wrap = document.getElementById('seasonalityBestWorst');
  if (!totals || !years.length) { wrap.innerHTML = ''; return; }
  const pct = (v, dp) => (v == null || isNaN(v)) ? '—' : (v >= 0 ? '+' : '') + v.toFixed(dp == null ? 1 : dp) + '%';
  const curYear = parseInt(String(asOf).slice(0, 4), 10);
  const curMon = MONTH_ABBR[parseInt(String(asOf).slice(5, 7), 10) - 1];
  const rows = years.slice(0, 6).map(y => {
    const f = totals[y] != null ? totals[y] : null;
    const s = spyAnnual[String(y)] != null ? spyAnnual[String(y)] : null;
    const isYtd = y === curYear;
    return { y, f, s, ex: f != null && s != null ? f - s : null,
             tLabel: isYtd ? `${y} (YTD, ${curMon})` : String(y), bLabel: isYtd ? `${y} YTD` : String(y) };
  });
  const withF = rows.filter(r => r.f != null);
  if (!withF.length) { wrap.innerHTML = ''; return; }
  const tableRows = rows.map(r => `<tr><td class="etf-bw-yr">${r.tLabel}</td>
    <td class="etf-bw-etf ${r.f >= 0 ? 'green' : 'red'}">${pct(r.f)}</td><td>${pct(r.s)}</td>
    <td class="${r.ex >= 0 ? 'green' : 'red'}">${pct(r.ex)}</td></tr>`).join('');
  const maxAbs = Math.max(10, ...withF.map(r => Math.abs(r.f)));
  const bars = rows.map(r => {
    const v = r.f || 0, w = Math.min(50, (Math.abs(v) / maxAbs) * 50), pos = v >= 0;
    return `<div class="etf-bw-barrow"><div class="etf-bw-barlabel">${r.bLabel}</div>
      <div class="etf-bw-bartrack"><div class="etf-bw-barmid"></div>
      <div class="etf-bw-bar ${pos ? 'green' : 'red'}" style="left:${pos ? 50 : 50 - w}%;width:${w}%;"></div></div>
      <div class="etf-bw-barval ${pos ? 'green' : 'red'}">${pct(v)}</div></div>`;
  }).join('');
  const posCount = withF.filter(r => r.f >= 0).length, down = withF.length - posCount;
  const best = withF.reduce((a, b) => (b.f > a.f ? b : a)), worst = withF.reduce((a, b) => (b.f < a.f ? b : a));
  const tail = down === 0 ? ', with every year finishing in the green'
    : down === 1 ? `, with ${worst.y} the only down year (${pct(worst.f)})` : `, with ${worst.y} the weakest (${pct(worst.f)})`;
  let seasonal = 'Monthly seasonality builds as more calendar history accumulates.';
  if (fundAvg && fundAvg.some(v => v != null)) {
    const rk = fundAvg.map((v, i) => ({ v, i })).filter(o => o.v != null).sort((a, b) => b.v - a.v);
    const s1 = rk[0], s2 = rk[1], weak = rk[rk.length - 1];
    seasonal = (s2 ? `${MONTH_ABBR[s1.i]} and ${MONTH_ABBR[s2.i]} have historically been the strongest months`
                   : `${MONTH_ABBR[s1.i]} has historically been the strongest month`) + `; ${MONTH_ABBR[weak.i]} is the weakest on average.`;
  }
  const beta = FUND.risk && FUND.risk.beta != null ? FUND.risk.beta : null;
  const character = beta != null && beta > 1.1 ? 'high-beta, cyclical' : beta != null && beta < 0.9 ? 'defensive' : 'cyclical';
  wrap.innerHTML = `
    <div class="etf-bw-head"><h3>Best &amp; Worst Calendar Years</h3><span>Fund annual return vs S&amp;P 500</span></div>
    <div class="etf-bw-grid">
      <div class="etf-bw-tablewrap"><table class="etf-bw-table">
        <thead><tr><th>Year</th><th>Fund</th><th>S&amp;P 500</th><th>Excess vs S&amp;P</th></tr></thead>
        <tbody>${tableRows}</tbody></table></div>
      <div class="etf-bw-chartcard"><div class="etf-bw-chart-title">Fund Annual Return — Gain / Loss</div>
        <div class="etf-bw-bars">${bars}</div><div class="etf-bw-barnote">Bars centred at 0% · green = gain, red = loss</div></div>
    </div>
    <div class="etf-bw-insights">
      <div class="etf-bw-insight"><b>Consistency.</b> The fund finished positive in ${posCount} of the last ${withF.length} calendar years${tail}.</div>
      <div class="etf-bw-insight"><b>Seasonal edge.</b> ${seasonal}</div>
      <div class="etf-bw-insight"><b>Amplitude.</b> Annual outcomes range from ${pct(best.f)} (${best.y}) to ${pct(worst.f)} (${worst.y}) — consistent with a ${character} profile.</div>
    </div>`;
}

// ── Risk analysis (same method as the ETF pages) ──
function populateRiskAnalysis() {
  const section = document.getElementById('riskSection');
  const na = document.getElementById('riskNA');
  const risk = FUND.risk;
  if (!risk) {
    section.style.display = 'none';
    na.style.display = 'flex';
    const rfMissing = LISTMETA && LISTMETA.risk_free_rate_annual == null;
    document.getElementById('riskNAText').textContent = rfMissing && FUND.risk_months >= 12
      ? 'Risk analysis unavailable today (the US 3-month T-bill rate could not be fetched).'
      : `Not enough history yet (needs 12 months; this fund has ${FUND.risk_months || 0}).`;
    return;
  }
  section.style.display = 'block';
  na.style.display = 'none';
  const bench = 'S&P 500 (SPY)';
  document.getElementById('riskSectionDesc').textContent =
    `${risk.window_months}-month window vs ${bench} · Risk-free rate: ${risk.risk_free_rate_annual_pct}% (US 3M T-Bill) · NAV as of ${FUND.latest_date}`;
  document.getElementById('riskInterpHeading').textContent = 'Risk Profile Interpretation';
  document.getElementById('riskStdDev').textContent = `${risk.std_dev_annual_pct.toFixed(2)}%`;
  document.getElementById('riskSharpe').textContent = risk.sharpe_ratio != null ? risk.sharpe_ratio.toFixed(2) : '—';
  document.getElementById('riskSortino').textContent = risk.sortino_ratio != null ? risk.sortino_ratio.toFixed(2) : '—';
  document.getElementById('riskBeta').textContent = risk.beta != null ? risk.beta.toFixed(2) : '—';
  document.getElementById('riskBetaSub').textContent = `Sensitivity vs ${bench}`;
  document.getElementById('riskAlpha').textContent = risk.alpha_annual_pct != null ? pctTxt(risk.alpha_annual_pct) : '—';
  const dd = document.getElementById('riskMaxDD');
  dd.textContent = `${risk.max_drawdown_pct.toFixed(2)}%`;
  dd.className = 'risk-metric-val red';
  document.getElementById('riskMaxDDSub').textContent = `Trough: ${risk.max_drawdown_trough_date}`;
  document.getElementById('riskRecovery').textContent = risk.recovery_date ? `${risk.recovery_days}d` : `${risk.recovery_days}d (ongoing)`;
  document.getElementById('riskRecoverySub').textContent = risk.recovery_date ? `Recovered by ${risk.recovery_date}` : 'Has not yet regained its prior peak';
  const comp = document.getElementById('riskComposite');
  comp.textContent = risk.composite_score.toFixed(1);
  comp.className = 'risk-metric-val ' + (risk.composite_score >= 65 ? 'green' : risk.composite_score >= 45 ? '' : 'red');
  document.getElementById('riskCompositeSub').textContent =
    'Raw weighted blend (Sharpe 30% / Sortino 20% / Alpha 20% / Max Drawdown 15% / Capture spread 15%) — same method as the ETF pages.';
  renderRiskCharts();
  renderRiskNarrative(risk, bench);
}

const VERDICT_META = { good: { label: 'Favorable', cls: 'green' }, neutral: { label: 'Neutral', cls: 'yellow' }, caution: { label: 'Caution', cls: 'red' } };
function verdictBadge(kind) { const m = VERDICT_META[kind]; return `<span class="risk-verdict-tag ${m.cls}">${m.label}</span>`; }

function riskPoints(risk, benchLabel) {
  const F = 'the fund', Fc = 'The fund';
  const points = [];
  if (risk.beta != null) {
    if (risk.beta > 1.15) points.push({ verdict: 'caution', icon: '📈', metric: 'Beta', headline: `Amplifies the market by ~${Math.round((risk.beta - 1) * 100)}%`,
      text: `At a beta of ${risk.beta.toFixed(2)} vs ${benchLabel}, ${F} magnifies the benchmark's moves in <em>both</em> directions. Great in a rally, painful in a drawdown — a sizing consideration, not a buy/avoid signal on its own.` });
    else if (risk.beta < 0.85) points.push({ verdict: 'good', icon: '🛡️', metric: 'Beta', headline: 'Cushions market swings',
      text: `A beta of ${risk.beta.toFixed(2)} means ${F} has absorbed less of ${benchLabel}'s volatility — a defensive trait that helps in selloffs, though it can also cap upside in strong rallies.` });
    else points.push({ verdict: 'neutral', icon: '📊', metric: 'Beta', headline: 'Moves in step with the market',
      text: `A beta of ${risk.beta.toFixed(2)} sits near 1, so ${F} has tracked ${benchLabel} closely. Little diversification signal here.` });
  }
  if (risk.alpha_annual_pct != null) {
    if (risk.alpha_annual_pct > 1) points.push({ verdict: 'good', icon: '✨', metric: 'Alpha', headline: `Genuine edge of +${risk.alpha_annual_pct.toFixed(1)}%/yr`,
      text: `${Fc} beat what its market exposure alone would predict by <strong>${risk.alpha_annual_pct.toFixed(2)}%/yr</strong> — evidence of a real selection edge, not just exposure to ${benchLabel}.` });
    else if (risk.alpha_annual_pct < -1) points.push({ verdict: 'caution', icon: '📉', metric: 'Alpha', headline: `Lagged its expected return by ${Math.abs(risk.alpha_annual_pct).toFixed(1)}%/yr`,
      text: `${Fc} underdelivered versus what its beta to ${benchLabel} would predict by <strong>${risk.alpha_annual_pct.toFixed(2)}%/yr</strong>.` });
    else points.push({ verdict: 'neutral', icon: '⚖️', metric: 'Alpha', headline: 'No edge either way',
      text: `Alpha near zero (${risk.alpha_annual_pct.toFixed(2)}%/yr) means performance is largely explained by exposure to ${benchLabel}.` });
  }
  if (risk.sharpe_ratio != null) {
    if (risk.sharpe_ratio >= 1) points.push({ verdict: 'good', icon: '🎯', metric: 'Sharpe Ratio', headline: 'Strong reward for the risk taken',
      text: `A Sharpe of ${risk.sharpe_ratio.toFixed(2)} means investors have been well compensated for the volatility they've stomached.` });
    else if (risk.sharpe_ratio >= 0.5) points.push({ verdict: 'neutral', icon: '🎯', metric: 'Sharpe Ratio', headline: 'Fair, not decisive',
      text: `A Sharpe of ${risk.sharpe_ratio.toFixed(2)} says returns have covered the risk taken, but not by a wide margin.` });
    else points.push({ verdict: 'caution', icon: '🎯', metric: 'Sharpe Ratio', headline: 'Risk outweighed reward',
      text: `A Sharpe of ${risk.sharpe_ratio.toFixed(2)} is weak — the return earned hasn't adequately paid for the volatility endured over this window.` });
  }
  if (risk.sortino_ratio != null && risk.sharpe_ratio != null) {
    const up = risk.sortino_ratio > risk.sharpe_ratio + 0.3;
    points.push({ verdict: risk.sortino_ratio >= 1 ? 'good' : 'neutral', icon: '🌪️', metric: 'Sortino Ratio',
      headline: up ? 'Most of the "risk" is upside' : 'Risk is fairly two-sided',
      text: up ? `At ${risk.sortino_ratio.toFixed(2)}, Sortino runs well above Sharpe — much of ${F}'s volatility comes from <em>upside</em> moves.`
               : `At ${risk.sortino_ratio.toFixed(2)}, Sortino sits close to Sharpe, meaning ${F}'s swings are split fairly evenly between gains and losses.` });
  }
  if (risk.max_drawdown_pct != null) {
    const sev = risk.max_drawdown_pct <= -40 ? 'severe' : risk.max_drawdown_pct <= -20 ? 'significant' : 'moderate';
    const v = risk.max_drawdown_pct <= -40 ? 'caution' : risk.max_drawdown_pct <= -20 ? 'neutral' : 'good';
    const rec = risk.recovery_date ? `then recovered fully by ${risk.recovery_date} — <strong>${risk.recovery_days} days</strong> underwater for anyone who bought the peak.`
                                   : `and it still hasn't fully recovered — <strong>${risk.recovery_days} days</strong> and counting.`;
    points.push({ verdict: v, icon: '📉', metric: 'Max Drawdown', headline: `${sev.charAt(0).toUpperCase() + sev.slice(1)}: ${risk.max_drawdown_pct.toFixed(1)}% peak-to-trough`,
      text: `The deepest fall was <strong>${risk.max_drawdown_pct.toFixed(2)}%</strong>, bottoming ${risk.max_drawdown_trough_date}, ${rec}` });
  }
  if (risk.upside_capture_pct != null && risk.downside_capture_pct != null) {
    const spread = risk.upside_capture_pct - risk.downside_capture_pct;
    if (spread > 5) points.push({ verdict: 'good', icon: '🪝', metric: 'Capture', headline: 'Catches rallies, dodges selloffs',
      text: `${Fc} banked <strong>${risk.upside_capture_pct.toFixed(0)}%</strong> of ${benchLabel}'s up-month gains but wore only <strong>${risk.downside_capture_pct.toFixed(0)}%</strong> of its down-month losses.` });
    else if (spread < -5) points.push({ verdict: 'caution', icon: '🪝', metric: 'Capture', headline: 'Feels selloffs more than rallies',
      text: `${Fc} absorbed <strong>${risk.downside_capture_pct.toFixed(0)}%</strong> of ${benchLabel}'s down-month losses but captured only <strong>${risk.upside_capture_pct.toFixed(0)}%</strong> of its up-month gains.` });
    else points.push({ verdict: 'neutral', icon: '🪝', metric: 'Capture', headline: 'Symmetric with the market',
      text: `Upside (${risk.upside_capture_pct.toFixed(0)}%) and downside (${risk.downside_capture_pct.toFixed(0)}%) capture are roughly balanced vs ${benchLabel}.` });
  }
  return points;
}

function riskVerdict(risk, points) {
  const good = points.filter(p => p.verdict === 'good').length, caution = points.filter(p => p.verdict === 'caution').length;
  if (risk.composite_score >= 65 && caution <= 1) return { tier: 'Favorable Risk Profile', cls: 'green',
    summary: `${good} of ${points.length} signals below are favorable and the composite agrees. This isn't "low risk" in absolute terms — it means the fund has historically paid investors well for the risk it carries.` };
  if (risk.composite_score < 45 || caution >= 3) return { tier: 'Cautionary Risk Profile', cls: 'red',
    summary: `${caution} of ${points.length} signals below flag concerns and the composite is on the weak side — a prompt to weigh these trade-offs against the investor's horizon.` };
  return { tier: 'Mixed Risk Profile', cls: 'yellow',
    summary: `Signals are split — ${good} favorable, ${caution} cautionary. Read the individual cards below rather than trusting one number.` };
}

function renderRiskNarrative(risk, benchLabel) {
  const points = riskPoints(risk, benchLabel);
  document.getElementById('riskNarrativeList').innerHTML = points.map(p => `
    <div class="risk-interp-card ${VERDICT_META[p.verdict].cls}">
      <div class="risk-interp-icon">${p.icon}</div>
      <div class="risk-interp-body">
        <div class="risk-interp-head"><span class="risk-interp-metric">${p.metric}</span>${verdictBadge(p.verdict)}</div>
        <div class="risk-interp-headline">${p.headline}</div>
        <div class="risk-interp-text">${p.text}</div>
      </div>
    </div>`).join('');
  const v = riskVerdict(risk, points);
  document.getElementById('riskVerdictBanner').innerHTML = `
    <div class="risk-hero-score ${v.cls}"><span class="risk-hero-score-val">${risk.composite_score.toFixed(0)}</span><span class="risk-hero-score-max">/100</span></div>
    <div class="risk-hero-text"><span class="risk-hero-tier ${v.cls}">${v.tier}</span><span class="risk-hero-summary">${v.summary}</span></div>`;
}

function drawdownSeries() {
  const d = FUND.nav.dates, v = FUND.nav.values;
  const start = Math.max(0, UC.idxOnOrBefore(d, UC.shiftMonthsISO(d[d.length - 1], 36)));
  let peak = -Infinity;
  return { dates: d.slice(start), dd: v.slice(start).map(x => { peak = Math.max(peak, x); return (x / peak - 1) * 100; }) };
}

function renderRiskCharts() {
  const risk = FUND && FUND.risk;
  if (!risk) return;
  const isLight = document.body.classList.contains('light-theme');
  const fontColor = isLight ? '#475569' : '#8b9ab5';
  const gridColor = isLight ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.05)';
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--etf-accent').trim() || '#3b82f6';
  if (captureChart) captureChart.destroy();
  captureChart = new Chart(document.getElementById('captureChartCanvas'), {
    type: 'bar',
    data: { labels: ['Upside Capture', 'Downside Capture'],
            datasets: [{ data: [risk.upside_capture_pct, risk.downside_capture_pct], backgroundColor: [hexToRgba(accent, 0.75), 'rgba(239, 68, 68, 0.55)'], borderRadius: 4 }] },
    options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => ` ${c.raw != null ? c.raw.toFixed(1) + '%' : '—'}` } } },
      scales: { x: { grid: { color: gridColor }, ticks: { color: fontColor, font: { family: 'JetBrains Mono', size: 9 }, callback: v => v + '%' } },
                y: { grid: { display: false }, ticks: { color: fontColor, font: { family: 'Inter', size: 11, weight: '600' } } } } },
  });
  const s = drawdownSeries();
  if (drawdownChart) drawdownChart.destroy();
  drawdownChart = new Chart(document.getElementById('drawdownChartCanvas'), {
    type: 'line',
    data: { labels: s.dates, datasets: [{ data: s.dd, borderColor: 'rgba(239, 68, 68, 0.9)', backgroundColor: 'rgba(239, 68, 68, 0.15)', borderWidth: 1.5, pointRadius: 0, fill: true, tension: 0.05 }] },
    options: { responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => ` ${c.parsed.y.toFixed(2)}%` } } },
      scales: { x: { grid: { color: gridColor }, ticks: { color: fontColor, font: { family: 'JetBrains Mono', size: 9 }, maxTicksLimit: 6 } },
                y: { grid: { color: gridColor }, ticks: { color: fontColor, font: { family: 'JetBrains Mono', size: 9 }, callback: v => v + '%' } } } },
  });
}

// ── PDF download flow: button → RM details modal → Good to go → PDF ──
window.openPdfLeadModal = function () {
  document.getElementById('pdfModalError').style.display = 'none';
  document.getElementById('pdfLeadModal').style.display = 'flex';
  document.getElementById('pdfRmName').focus();
};
window.closePdfLeadModal = function () { document.getElementById('pdfLeadModal').style.display = 'none'; };
window.handlePdfModalOverlayClick = function (e) { if (e.target.id === 'pdfLeadModal') closePdfLeadModal(); };
window.handleGoodToGo = async function () {
  const name = document.getElementById('pdfRmName').value.trim();
  const mobile = document.getElementById('pdfRmMobile').value.trim();
  const email = document.getElementById('pdfRmEmail').value.trim();
  const err = document.getElementById('pdfModalError');
  const fail = m => { err.textContent = m; err.style.display = 'block'; };
  if (!name || !mobile || !email) return fail('Please fill in all three fields.');
  const digits = mobile.replace(/\D/g, '');
  if (digits.length !== 10) return fail('Mobile number must be exactly 10 digits.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Please enter a valid email address.');
  err.style.display = 'none';
  closePdfLeadModal();
  await generateAndDownloadPdf({ name, mobile: '+91 ' + digits, email });
};
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape') {
    const m = document.getElementById('pdfLeadModal');
    if (m && m.style.display !== 'none') closePdfLeadModal();
  }
});

// Rocket sequence timing (ms) — same as etf.js / etf.css keyframes
const ROCKET_APPEAR_MS = 500, ROCKET_IGNITE_MS = 3000, ROCKET_LAUNCH_MS = 600, ROCKET_VANISH_MS = 300;
const ROCKET_TOTAL_MS = ROCKET_APPEAR_MS + ROCKET_IGNITE_MS + ROCKET_LAUNCH_MS + ROCKET_VANISH_MS + 1400;
const FIREWORK_COLORS = ['#FFD700', '#5FD3FF', '#FF6EC7', '#7CFF6B', '#B388FF', '#FF8A3D'];

function spawnFirework(xFrac, yFrac) {
  const layer = document.getElementById('pdfFireworkLayer');
  if (!layer) return;
  const burst = document.createElement('div');
  burst.className = 'pdf-firework';
  burst.style.left = (window.innerWidth * xFrac) + 'px';
  burst.style.top = (window.innerHeight * yFrac) + 'px';
  const flash = document.createElement('span');
  flash.className = 'pdf-firework-flash';
  flash.style.setProperty('--fw-color', FIREWORK_COLORS[Math.floor(Math.random() * FIREWORK_COLORS.length)]);
  burst.appendChild(flash);
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2, r = 90 + Math.random() * 70;
    const p = document.createElement('span');
    p.className = 'pdf-firework-particle';
    p.style.setProperty('--fw-x', (Math.cos(a) * r).toFixed(1) + 'px');
    p.style.setProperty('--fw-y', (Math.sin(a) * r).toFixed(1) + 'px');
    p.style.setProperty('--fw-color', FIREWORK_COLORS[i % FIREWORK_COLORS.length]);
    burst.appendChild(p);
  }
  layer.appendChild(burst);
  setTimeout(() => burst.remove(), 1200);
}
function spawnFireworkShow() {
  spawnFirework(0.96, 0.09);
  setTimeout(() => spawnFirework(0.90, 0.14), 120);
  setTimeout(() => spawnFirework(0.94, 0.20), 240);
}

async function generateAndDownloadPdf(rm) {
  const overlay = document.getElementById('pdfStatusOverlay');
  const rig = document.getElementById('pdfRocketRig');
  const statusText = document.getElementById('pdfStatusText');
  overlay.style.display = 'block';
  document.getElementById('pdfFireworkLayer').innerHTML = '';
  statusText.textContent = 'Generating your report…';
  rig.classList.remove('rocket-appear', 'rocket-ignite', 'rocket-launch', 'rocket-vanish');
  void rig.offsetWidth;
  rig.classList.add('rocket-appear');
  setTimeout(() => { rig.classList.remove('rocket-appear'); rig.classList.add('rocket-ignite'); }, ROCKET_APPEAR_MS);
  const launchAt = ROCKET_APPEAR_MS + ROCKET_IGNITE_MS;
  setTimeout(() => { rig.classList.remove('rocket-ignite'); rig.classList.add('rocket-launch'); }, launchAt);
  const vanishAt = launchAt + ROCKET_LAUNCH_MS;
  setTimeout(() => { rig.classList.remove('rocket-launch'); rig.classList.add('rocket-vanish'); }, vanishAt);
  setTimeout(() => spawnFireworkShow(), vanishAt + ROCKET_VANISH_MS);
  try {
    publishCtx();
    const ctx = Object.assign({}, window.__ucitsFundCtx, { rm });
    await Promise.all([generateUcitsPdf(ctx), new Promise(r => setTimeout(r, ROCKET_TOTAL_MS))]);
    statusText.textContent = '✅ Download complete!';
  } catch (e) {
    console.error('PDF generation failed:', e);
    statusText.textContent = '⚠ Something went wrong generating the PDF.';
  }
  setTimeout(() => { overlay.style.display = 'none'; }, 700);
}
