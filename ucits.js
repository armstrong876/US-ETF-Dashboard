/* ucits.js — UCITS list page (ucits.html). Reads ucits/list.json (daily, ucits_site_engine.py) and,
   for the comparison tab, ucits/funds/<ISIN>.json on demand. Ported from dashboard.js; the ETF
   dashboard itself is unchanged. */
'use strict';

const C = window.UcitsCore;
const PERIODS = ['1W', '15D', '1M', '2M', '3M', '6M', '9M', '12M', '2Y', '3Y', '5Y', '7Y', '10Y'];
const CLASS_ORDER = ['Equity', 'Fixed Income', 'Multi-Asset', 'Liquid Alternatives', 'Money Markets', 'Alternatives', 'Convertibles'];
const CMP_MONTHS = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12, '3Y': 36, '5Y': 60 };
const CMP_COLORS = ['#6366f1', '#ef4444', '#10b981', '#f59e0b', '#0ea5e9'];
const SIGNAL_ORDER = { Strong: 0, Neutral: 1, Weak: 2 };

let LIST = null;          // list.json
let filtered = [];
let sortCol = null, sortDir = -1;
let activeTab = 'overview';
let picks = [];           // ISINs in the comparison
let cmpTf = '1Y';
let cmpChart = null;
let cmpRun = 0;           // newest comparison request; older ones are dropped when they finish
const fundCache = {};
const tabRows = {};       // what each tab currently shows, for its download

document.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  bindTabs();
  bindSorting();
  bindCompare();
  try {
    const res = await fetch('ucits-data/list.json?nocache=' + Date.now());
    if (!res.ok) throw new Error('HTTP ' + res.status);
    LIST = await res.json();
  } catch (e) {
    console.warn('list.json not available:', e.message);
    document.getElementById('loadingOverlay').style.display = 'none';
    document.getElementById('errorOverlay').style.display = 'flex';
    return;
  }
  populateFilters();
  renderHeader();
  applyFilters();
  document.getElementById('loadingOverlay').style.display = 'none';
  window.__ucitsReady = true;
});

// ── helpers ──────────────────────────────────────────────
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtSize(usd) {
  if (usd == null) return '—';
  return usd >= 1e9 ? '$' + (usd / 1e9).toFixed(2) + 'bn' : '$' + (usd / 1e6).toFixed(1) + 'm';
}
function sizeTitle(k) {
  if (k.fund_size_gbp == null) return '';
  return `≈ USD, converted from GBP ${(k.fund_size_gbp / 1e6).toFixed(1)}m at the GBP/USD rate of ${k.fund_size_asof}`;
}
function m1(v) { return v == null ? null : Math.round(v / 1e5) / 10; }        // to millions, 1 dp
function heatClass(v) { return v == null ? 'heat-neutral' : v > 0 ? 'heat-pos' : v < 0 ? 'heat-neg' : 'heat-neutral'; }
function heatCell(v) { return `<td class="${heatClass(v)}">${C.fmtPct(v)}</td>`; }
function signalDisplay(sig) {
  return sig === 'Strong' ? '🟢 Strong' : sig === 'Neutral' ? '🟡 Neutral' : sig === 'Weak' ? '🔴 Weak' : '—';
}
function scoreClass(f) {
  return f.signal === 'Strong' ? 'score-high' : f.signal === 'Neutral' ? 'score-mid' : f.signal === 'Weak' ? 'score-low' : '';
}
function fundLink(f) {
  const st = C.stateLabel(f);
  return `<a class="uc-fund-link" href="ucits-fund.html?isin=${encodeURIComponent(f.isin)}">${esc(f.name)}</a>` +
         `<div class="uc-sub">${esc(f.isin)}${st ? ` · <span class="uc-state uc-state-${f.state}">${esc(st)}</span>` : ''}</div>`;
}
function ranked(f) { return f.state === 'ok' && f.class_rank != null; }
function statusText(f) { return C.stateLabel(f) || 'Current'; }

// ── header + filters ─────────────────────────────────────
function renderHeader() {
  document.getElementById('asOfDate').textContent = 'NAVs as of: ' + (LIST.as_of || '—');
  const funds = LIST.funds;
  const stale = funds.filter(f => f.state === 'stale').length;
  const nod = funds.filter(f => f.state === 'no_data').length;
  document.getElementById('freshText').textContent = `${funds.length} funds · updated ${String(LIST.generated_utc || '').slice(0, 10)}`;
  document.getElementById('statNoData').textContent = `${stale} / ${nod}`;
  fetch('ucits-data/indices/SPY.json').then(r => r.ok ? r.json() : null).then(spy => {
    if (!spy || !spy.dates.length) return;
    const end = spy.dates[spy.dates.length - 1];
    const i = C.idxOnOrBefore(spy.dates, C.shiftMonthsISO(end, 3));
    if (i < 0) return;
    const v = (spy.values[spy.values.length - 1] / spy.values[i] - 1) * 100;
    const el = document.getElementById('statSpy');
    el.textContent = C.fmtPct(v);
    el.className = 'stat-value ' + (v >= 0 ? 'green' : 'red');
  }).catch(() => {});
}

function fillSelect(id, values) {
  const sel = document.getElementById(id);
  values.forEach(v => { const o = document.createElement('option'); o.value = v; o.textContent = v; sel.appendChild(o); });
}

function populateFilters() {
  const uniq = key => [...new Set(LIST.funds.map(f => f[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  fillSelect('houseFilter', uniq('fund_house'));
  fillSelect('categoryFilter', uniq('category'));
  const classes = uniq('asset_class');
  fillSelect('assetFilter', CLASS_ORDER.filter(c => classes.includes(c)).concat(classes.filter(c => !CLASS_ORDER.includes(c))));
  const dl = document.getElementById('fundOptions');
  dl.innerHTML = LIST.funds.filter(f => f.state !== 'no_data')
    .map(f => `<option value="${esc(f.name)} — ${esc(f.isin)}"></option>`).join('');
}

function currentFilters() {
  return {
    q: document.getElementById('searchInput').value,
    house: document.getElementById('houseFilter').value,
    category: document.getElementById('categoryFilter').value,
    assetClass: document.getElementById('assetFilter').value,
    domicile: document.getElementById('domicileFilter').value,
  };
}

function applyFilters() {
  if (!LIST) return;
  filtered = C.filterFunds(LIST.funds, currentFilters());
  sortFiltered();
  document.getElementById('resultsCount').textContent = `${filtered.length} of ${LIST.funds.length} funds`;
  document.getElementById('statTotal').textContent = filtered.length;
  ['Strong', 'Neutral', 'Weak'].forEach(s =>
    document.getElementById('stat' + s).textContent = filtered.filter(f => f.signal === s).length);
  renderOverview();
  renderHeatmap();
  renderRankings();
  renderSignals();
}

// ── sorting (Overview + Heatmap headers) ─────────────────
function sortValue(f, col) {
  if (col.startsWith('ret_')) return f.returns[col.slice(4)];
  if (['ocf_pct', 'fund_size_usd', 'launch_date'].includes(col)) return f.key_facts[col];
  return f[col];
}
function sortFiltered() {
  if (!sortCol) {             // default: name A–Z
    filtered.sort((a, b) => a.name.localeCompare(b.name));
    return;
  }
  filtered.sort((a, b) => {
    const va = sortValue(a, sortCol), vb = sortValue(b, sortCol);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'string') return sortDir * -va.localeCompare(vb);
    return sortDir * (vb - va);
  });
}
function bindSorting() {
  document.addEventListener('click', e => {
    const th = e.target.closest('th[data-sort]');
    if (!th) return;
    const col = th.dataset.sort;
    if (sortCol === col) sortDir = -sortDir; else { sortCol = col; sortDir = -1; }
    applyFilters();
  });
}
function markSortHeaders(tableId) {
  document.querySelectorAll(`#${tableId} th[data-sort]`).forEach(th => {
    th.textContent = th.textContent.replace(/ [↑↓↕]$/, '') +
      (th.dataset.sort === sortCol ? (sortDir === -1 ? ' ↓' : ' ↑') : ' ↕');
  });
}

// ── Overview ─────────────────────────────────────────────
function renderOverview() {
  document.getElementById('overviewBody').innerHTML = filtered.map((f, i) => {
    const k = f.key_facts;
    return `<tr>
      <td class="col-rank">${i + 1}</td>
      <td class="col-name">${fundLink(f)}</td>
      <td>${esc(f.fund_house)}</td>
      <td>${esc(f.category)}</td>
      <td>${esc(f.asset_class)}</td>
      <td>${esc(f.domicile)}</td>
      <td class="mono">${k.ocf_pct != null ? k.ocf_pct.toFixed(2) + '%' : '—'}</td>
      <td class="mono" title="${esc(sizeTitle(k))}">${fmtSize(k.fund_size_usd)}</td>
      <td class="mono">${esc(k.launch_date || '—')}</td>
      <td class="mono">${f.latest_nav != null ? '$' + f.latest_nav.toFixed(2) : '—'}</td>
      <td class="mono">${esc(f.latest_date || '—')}</td>
    </tr>`;
  }).join('');
  markSortHeaders('overviewTable');
  tabRows.overview = {
    columns: ['Name', 'ISIN', 'Fund house', 'Category', 'Asset class', 'Domicile', 'Expense ratio %',
              'Fund size ≈USD m', 'Fund size GBP m', 'Fund size as of', 'Launch date', 'Latest NAV', 'NAV date', 'Status'],
    rows: filtered.map(f => {
      const k = f.key_facts;
      return [f.name, f.isin, f.fund_house, f.category, f.asset_class, f.domicile, k.ocf_pct, m1(k.fund_size_usd),
              m1(k.fund_size_gbp), k.fund_size_asof, k.launch_date, f.latest_nav, f.latest_date, statusText(f)];
    }),
  };
}

// ── Heatmap ──────────────────────────────────────────────
function renderHeatmap() {
  document.getElementById('heatHeadRow').innerHTML =
    '<th class="col-rank">#</th><th class="col-name" data-sort="name">Fund</th><th class="col-cat" data-sort="asset_class">Asset Class</th>' +
    PERIODS.map(p => `<th data-sort="ret_${p}">${p}</th>`).join('') +
    '<th class="score-col" data-sort="momentum_score">MOM SCORE</th><th>Signal</th><th data-sort="class_rank">Rank in Class</th>';
  document.getElementById('heatmapBody').innerHTML = filtered.map((f, i) => `<tr>
      <td class="col-rank">${i + 1}</td>
      <td class="col-name">${fundLink(f)}</td>
      <td class="col-cat">${esc(f.asset_class)}</td>
      ${PERIODS.map(p => heatCell(f.returns[p])).join('')}
      <td class="score-col ${scoreClass(f)}">${f.momentum_score != null ? f.momentum_score.toFixed(2) : '—'}</td>
      <td>${signalDisplay(f.signal)}</td>
      <td class="mono uc-rank">${esc(C.rankLabel(f) || '—')}</td>
    </tr>`).join('');
  markSortHeaders('heatmapTable');
  tabRows.heatmap = {
    columns: ['Name', 'ISIN', 'Asset class'].concat(PERIODS, ['Momentum score', 'Signal', 'Rank in asset class', 'NAV date', 'Status']),
    rows: filtered.map(f => [f.name, f.isin, f.asset_class].concat(PERIODS.map(p => f.returns[p]),
      [f.momentum_score, f.signal || '', C.rankLabel(f), f.latest_date, statusText(f)])),
  };
}

// ── Rankings (per asset class) ───────────────────────────
function classesIn(list) {
  const present = [...new Set(list.map(f => f.asset_class))];
  return CLASS_ORDER.filter(c => present.includes(c)).concat(present.filter(c => !CLASS_ORDER.includes(c)));
}
function rankCard(f, pos, isTop) {
  const r3 = f.returns['3M'], r12 = f.returns['12M'];
  return `<a class="rank-card uc-rank-card" href="ucits-fund.html?isin=${encodeURIComponent(f.isin)}">
    <span class="rank-num">${pos}</span>
    <span class="rank-name" title="${esc(f.name)}">${esc(f.name)}</span>
    <span class="rank-score" style="color:${isTop ? 'var(--green)' : 'var(--red)'}">${f.momentum_score.toFixed(2)}</span>
    <span class="rank-ret" style="color:${r3 >= 0 ? 'var(--green)' : 'var(--red)'}">${C.fmtPct(r3)}</span>
    <span class="rank-ret" style="color:${r12 >= 0 ? 'var(--green)' : 'var(--red)'}">${C.fmtPct(r12)}</span>
    <span class="rank-sig">${f.signal ? signalDisplay(f.signal) : esc(C.rankLabel(f))}</span>
  </a>`;
}
function renderRankings() {
  const csv = [];
  const pool = filtered.filter(ranked);
  const html = classesIn(pool).map(cls => {
    const g = pool.filter(f => f.asset_class === cls).sort((a, b) => b.momentum_score - a.momentum_score);
    const top = g.slice(0, Math.min(10, g.length));
    const nb = Math.min(10, g.length - top.length);
    const bottom = nb > 0 ? g.slice(-nb).reverse() : [];
    const row = (f, grp, pos) => [cls, grp, pos, f.name, f.isin, f.momentum_score, f.signal || '',
      f.returns['1M'], f.returns['3M'], f.returns['6M'], f.returns['12M']];
    top.forEach((f, i) => csv.push(row(f, 'Top', i + 1)));
    bottom.forEach((f, i) => csv.push(row(f, 'Bottom', i + 1)));
    return `<div class="uc-class-block">
      <h3 class="uc-class-title">${esc(cls)} <span class="uc-sub">${g.length} ranked fund${g.length === 1 ? '' : 's'} shown</span></h3>
      <div class="rankings-grid uc-rank-grid">
        <div class="rankings-section">
          <div class="rankings-header top"><span class="rank-icon">🏆</span><div><h2>Top ${top.length}</h2><p>Highest momentum in ${esc(cls)}</p></div></div>
          <div class="rankings-cards">${top.map((f, i) => rankCard(f, i + 1, true)).join('')}</div>
        </div>
        ${bottom.length ? `<div class="rankings-section">
          <div class="rankings-header bottom"><span class="rank-icon">⚠️</span><div><h2>Bottom ${bottom.length}</h2><p>Lowest momentum in ${esc(cls)}</p></div></div>
          <div class="rankings-cards">${bottom.map((f, i) => rankCard(f, i + 1, false)).join('')}</div>
        </div>` : ''}
      </div>
    </div>`;
  }).join('');
  document.getElementById('rankingsWrap').innerHTML = html || '<p class="uc-empty">No ranked funds match the filters.</p>';
  tabRows.rankings = {
    columns: ['Asset class', 'Group', 'Position', 'Name', 'ISIN', 'Score', 'Signal', '1M', '3M', '6M', '12M'],
    rows: csv,
  };
}

// ── Signals (per asset class) ────────────────────────────
function signalCard(f) {
  const sig = f.signal === 'Strong' ? 'strong' : f.signal === 'Neutral' ? 'neutral' : f.signal === 'Weak' ? 'weak' : 'none';
  const emoji = { strong: '🟢', neutral: '🟡', weak: '🔴', none: '⚪' }[sig];
  const micro = (lab, v) => `<span class="sig-micro ${v != null && v >= 0 ? 'pos' : v != null ? 'neg' : ''}">${lab} ${C.fmtPct(v)}</span>`;
  return `<a class="signal-card sig-${sig} uc-sig-card" href="ucits-fund.html?isin=${encodeURIComponent(f.isin)}">
    <div class="sig-top"><span class="sig-ticker uc-sig-rank">${esc(C.rankLabel(f))}</span><span class="sig-emoji">${emoji}</span></div>
    <div class="sig-name" title="${esc(f.name)}">${esc(f.name)}</div>
    <div class="sig-score ${f.momentum_score >= 0 ? 'pos' : 'neg'}">${f.momentum_score.toFixed(1)}</div>
    <div class="sig-meta">${micro('1M', f.returns['1M'])}${micro('3M', f.returns['3M'])}${micro('12M', f.returns['12M'])}</div>
  </a>`;
}
function renderSignals() {
  const csv = [];
  const pool = filtered.filter(ranked);
  const html = classesIn(pool).map(cls => {
    const g = pool.filter(f => f.asset_class === cls).sort((a, b) =>
      ((SIGNAL_ORDER[a.signal] ?? 3) - (SIGNAL_ORDER[b.signal] ?? 3)) || (a.class_rank - b.class_rank));
    g.forEach(f => csv.push([cls, f.signal || 'Rank only', f.name, f.isin, f.momentum_score, C.rankLabel(f),
      f.returns['1M'], f.returns['3M'], f.returns['6M'], f.returns['12M']]));
    const counts = ['Strong', 'Neutral', 'Weak'].map(s => `${signalDisplay(s)} ${g.filter(f => f.signal === s).length}`).join(' · ');
    return `<div class="uc-class-block">
      <h3 class="uc-class-title">${esc(cls)} <span class="uc-sub">${g.some(f => f.signal) ? counts : 'Fewer than 3 ranked funds — rank only'}</span></h3>
      <div class="signals-grid">${g.map(signalCard).join('')}</div>
    </div>`;
  }).join('');
  document.getElementById('signalsWrap').innerHTML = html || '<p class="uc-empty">No ranked funds match the filters.</p>';
  tabRows.signals = {
    columns: ['Asset class', 'Signal', 'Name', 'ISIN', 'Score', 'Rank in asset class', '1M', '3M', '6M', '12M'],
    rows: csv,
  };
}

// ── Tabs ─────────────────────────────────────────────────
function bindTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    activeTab = btn.dataset.tab;
    document.getElementById('tab-' + activeTab).classList.add('active');
    if (activeTab === 'compare' && picks.length) runCompare();
  }));
}

// ── Downloads ────────────────────────────────────────────
const TAB_FILE = { overview: 'Overview', heatmap: 'Heatmap', rankings: 'Rankings', signals: 'Signals', compare: 'Performance comparison' };
function downloadTab(tab) {
  const t = tabRows[tab];
  if (!t) return;
  const name = C.csvFileName(TAB_FILE[tab], LIST && LIST.as_of);
  const blob = new Blob([C.toCsv(t.columns, t.rows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  window.__ucitsCsv = { name, rows: t.rows.length };
}

// ── Performance comparison ───────────────────────────────
function bindCompare() {
  document.querySelectorAll('#cmpPills .perf-tf-btn').forEach(b => b.addEventListener('click', () => {
    cmpTf = b.dataset.tf;
    document.querySelectorAll('#cmpPills .perf-tf-btn').forEach(x => x.classList.toggle('active', x === b));
    document.getElementById('cmpCustomDates').style.display = cmpTf === 'custom' ? 'flex' : 'none';
    if (cmpTf !== 'custom') runCompare();
  }));
  document.getElementById('pickInput').addEventListener('keydown', e => { if (e.key === 'Enter') addPick(); });
  tabRows.compare = { columns: cmpColumns(), rows: [] };
}
function cmpColumns() {
  return ['Fund', 'ISIN', 'Start date', 'End date', 'Start NAV', 'End NAV', 'Total return %', 'Annualised return %'];
}
function addPick(isinArg) {
  const input = document.getElementById('pickInput');
  let isin = isinArg;
  if (!isin) {
    const v = input.value.trim();
    const m = v.match(/([A-Z]{2}[A-Z0-9]{9}\d|DSPISIN)\s*$/i);
    const hit = LIST.funds.find(f => m ? f.isin.toUpperCase() === m[1].toUpperCase()
                                        : f.name.toLowerCase() === v.toLowerCase());
    isin = hit && hit.isin;
  }
  const fund = LIST.funds.find(f => f.isin === isin);
  const foot = document.getElementById('cmpFooter');
  if (!fund) { foot.innerHTML = '<span class="perf-error">Fund not found — pick one from the list.</span>'; return; }
  if (fund.state === 'no_data') { foot.innerHTML = '<span class="perf-error">No NAV data for this fund.</span>'; return; }
  if (picks.includes(isin)) return;
  if (picks.length >= 5) { foot.innerHTML = '<span class="perf-error">Up to 5 funds — remove one first.</span>'; return; }
  picks.push(isin);
  input.value = '';
  renderChips();
  runCompare();
}
function removePick(isin) {
  picks = picks.filter(i => i !== isin);
  renderChips();
  runCompare();
}
function renderChips() {
  document.getElementById('pickChips').innerHTML = picks.map((isin, i) => {
    const f = LIST.funds.find(x => x.isin === isin);
    return `<span class="uc-chip" style="border-color:${CMP_COLORS[i]}"><span class="perf-legend-dot" style="background:${CMP_COLORS[i]}"></span>${esc(f.name)}<button title="Remove" onclick="removePick('${esc(isin)}')">×</button></span>`;
  }).join('');
}
async function loadFund(isin) {
  if (!fundCache[isin]) {
    const r = await fetch('ucits-data/funds/' + encodeURIComponent(isin) + '.json');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    fundCache[isin] = await r.json();
  }
  return fundCache[isin];
}
async function runCompare() {
  const run = ++cmpRun;
  const foot = document.getElementById('cmpFooter');
  const body = document.getElementById('cmpBody');
  if (!picks.length) {
    if (cmpChart) { cmpChart.destroy(); cmpChart = null; }
    body.innerHTML = ''; foot.innerHTML = '<span class="perf-error" style="color:#6b7a99">Add funds above to compare.</span>';
    tabRows.compare = { columns: cmpColumns(), rows: [] };
    return;
  }
  foot.innerHTML = '<span class="perf-error" style="color:#6b7a99">Loading…</span>';
  let funds;
  try { funds = await Promise.all(picks.map(loadFund)); }
  catch (e) { if (run === cmpRun) foot.innerHTML = '<span class="perf-error">⚠️ Could not load fund data.</span>'; return; }
  if (run !== cmpRun) return;                 // a newer request (fund added/removed, range changed) wins
  if (cmpChart) { cmpChart.destroy(); cmpChart = null; }
  const lastDates = funds.map(f => f.nav.dates[f.nav.dates.length - 1]);
  let end = lastDates.sort().slice(-1)[0], start;
  if (cmpTf === 'custom') {
    start = document.getElementById('cmpFrom').value || C.shiftMonthsISO(end, 12);
    end = document.getElementById('cmpTo').value || end;
  } else {
    start = C.shiftMonthsISO(end, CMP_MONTHS[cmpTf]);
  }
  // Union of dates in the range, starting at each fund's on-or-before start NAV.
  const set = new Set();
  funds.forEach(f => {
    const s = Math.max(0, C.idxOnOrBefore(f.nav.dates, start));
    f.nav.dates.forEach((d, i) => { if (i >= s && d <= end) set.add(d < start ? start : d); });
  });
  const labels = [...set].sort();
  const datasets = funds.map((f, i) => {
    const aligned = C.alignToDates(f.nav.dates, f.nav.values, labels);
    return {
      label: f.name, data: C.normaliseFrom(aligned, 0).map(v => v == null ? null : +v.toFixed(3)),
      borderColor: CMP_COLORS[i], backgroundColor: CMP_COLORS[i] + '18', borderWidth: 2,
      pointRadius: 0, pointHitRadius: 12, tension: 0.2, fill: false, spanGaps: true,
    };
  });
  cmpChart = new Chart(document.getElementById('cmpCanvas').getContext('2d'), {
    type: 'line', data: { labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: true, aspectRatio: 3.2,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false },
        tooltip: { callbacks: { label: it => ` ${it.dataset.label}: ${it.raw != null ? it.raw.toFixed(2) : '—'}` } } },
      scales: { x: { ticks: { maxTicksLimit: 12, color: '#475569' }, grid: { color: 'rgba(0,0,0,0.07)' } },
                y: { ticks: { color: '#475569' }, grid: { color: 'rgba(0,0,0,0.07)' },
                     title: { display: true, text: 'Value (start = 100)', color: '#475569' } } },
    },
  });
  window.__ucitsCmpLines = datasets.length;
  const summaries = funds.map(f => C.comparisonSummary({ name: f.name, isin: f.isin, dates: f.nav.dates, values: f.nav.values }, start, end));
  body.innerHTML = summaries.map((s, i) => s ? `<tr>
      <td class="col-name"><span class="perf-legend-dot" style="background:${CMP_COLORS[i]}"></span> ${esc(s.name)}</td>
      <td class="mono">${esc(s.isin)}</td><td class="mono">${s.startDate}</td><td class="mono">${s.endDate}</td>
      <td class="mono">${s.startNav.toFixed(4)}</td><td class="mono">${s.endNav.toFixed(4)}</td>
      ${heatCell(s.totalPct)}${heatCell(s.annualPct)}</tr>` : '').join('');
  foot.innerHTML = `<span class="perf-legend-item" style="color:#3a4460">Range ${start} → ${end}. Funds launched after the start begin at 100 on their first NAV. Annualised only for spans of 1 year or more.</span>`;
  tabRows.compare = {
    columns: cmpColumns(),
    rows: summaries.filter(Boolean).map(s => [s.name, s.isin, s.startDate, s.endDate, s.startNav, s.endNav, s.totalPct, s.annualPct]),
  };
}

// ── Theme (same key as the ETF dashboard) ────────────────
function initTheme() {
  const isLight = (localStorage.getItem('dashboard_theme') || 'dark') === 'light';
  document.body.classList.toggle('light-theme', isLight);
  updateThemeButton(isLight);
}
function toggleTheme() {
  const isLight = document.body.classList.toggle('light-theme');
  localStorage.setItem('dashboard_theme', isLight ? 'light' : 'dark');
  updateThemeButton(isLight);
}
function updateThemeButton(isLight) {
  const btn = document.getElementById('themeToggleBtn');
  if (btn) btn.innerHTML = isLight ? '🌙 Black Mode' : '☀️ Light Mode';
}
