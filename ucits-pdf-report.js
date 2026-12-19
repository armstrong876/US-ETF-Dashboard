/* ═══════════════════════════════════════════════════════════
   Armstrong Capital — UCITS Fund PDF (6 pages)
   ucits-pdf-report.js — same design and render engine as the ETF Profile PDF:
   HTML A4 pages styled by etf-report.css → html2canvas → jsPDF.
   Reuses the drawing helpers of etf-pdf-report.js (loaded first, unchanged):
   rpEsc, rpPct, rpDateLong, rpPreparedBy, rpLineChartSVG, rpHeatColor, rpHeatText,
   rpGaugeSVG, rpDrawdownSVG, rpSmhByYear, rpMonthlyAvg, avgOf, rpFontsReady, rpCanvasOpts.
   ctx = { fund, list, loadedIndices, compareSelection, chartRange, rm } (from ucits-fund.js)
═══════════════════════════════════════════════════════════ */

'use strict';

const UP_TOTAL_PAGES = 6;
const UP_BENCH_COLORS = { SPY: '#C9A227', NDX: '#2E8B57', NIFTY50: '#7A5AF8', NIFTY500: '#E2622C' };
const UP_OTHER_COLORS = ['#0EA5E9', '#E11D48', '#A855F7', '#16A34A', '#F97316', '#64748B'];
const UP_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const UP_LOGO = '<img src="armstrong_logo.jpg" alt="Armstrong">';

function upShort(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function upSize(v) {
  if (v == null || isNaN(v)) return '—';
  return v >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B' : '$' + (v / 1e6).toFixed(1) + 'M';
}
function upIndexLabel(ctx, code) {
  const ix = ((ctx.list && ctx.list.indices) || []).find(i => i.code === code);
  return ix ? ix.label : code;
}
function upHeader(ctx) {
  return `
    <div class="rp-header">
      <div class="rp-header-label">UCITS Fund Profile — ${rpEsc(ctx.fund.isin)} · ${rpEsc(upShort(ctx.fund.name, 58))}</div>
      <div class="rp-header-logo">${UP_LOGO}</div>
    </div>`;
}
function upFooter(n) {
  return `
    <div class="rp-footer">
      <strong>Armstrong Capital &amp; Financial Services Pvt. Ltd.</strong>
      <span>Page ${n} of ${UP_TOTAL_PAGES}</span>
    </div>`;
}

// ── PAGE 1 — Cover ──
function upPageCover(ctx) {
  const f = ctx.fund;
  const oneW = f.returns ? f.returns['1W'] : null;
  const up = oneW != null && oneW >= 0;
  const eyebrow = [f.category, 'UCITS FUND'].filter(Boolean).join(' · ').toUpperCase();
  return `
  <div class="pdf-page" data-rp-page="1">
    <div class="rp-cover-topbar">
      <div class="rp-header-label">UCITS Fund Research Factsheet</div>
      <div class="rp-header-label" style="color:#6B7280;font-weight:600;">NAV as of ${rpDateLong(f.latest_date)}</div>
    </div>
    <div class="rp-cover-body">
      <div class="rp-cover-head">
        <div class="rp-cover-logo">${UP_LOGO}</div>
        <div class="rp-cover-eyebrow">UCITS Fund · Research Factsheet</div>
        <div class="rp-cover-title">UCITS Fund Profile &amp;<br>Performance Review</div>
        <div class="rp-cover-rule"></div>
        <div class="rp-cover-intro">
          This factsheet delivers an institutional-grade overview of a single UCITS fund — spanning its key facts,
          historical performance across market cycles, momentum, risk characteristics and calendar-year behaviour.
          Prepared by Armstrong Capital to support clear, well-informed investment decisions.
        </div>
      </div>
      <div class="rp-price-card">
        <div class="rp-price-left">
          <div class="rp-price-eyebrow">${rpEsc(eyebrow)}</div>
          <div class="rp-price-ticker" style="font-size:26px;">${rpEsc(f.isin)}</div>
          <div class="rp-price-name">${rpEsc(f.name)}</div>
        </div>
        <div class="rp-price-right">
          <div class="rp-price-value">${f.latest_nav != null ? '$' + f.latest_nav.toFixed(2) : '—'}</div>
          <div class="rp-price-change ${up ? 'up' : 'down'}">${oneW != null ? (up ? '▲ ' : '▼ ') + rpPct(oneW) + ' (1W)' : ''}</div>
          <div class="rp-price-asof">AS OF ${rpDateLong(f.latest_date).toUpperCase()} · NAV (USD)</div>
        </div>
      </div>
      ${rpPreparedBy(ctx)}
    </div>
    ${upFooter(1)}
  </div>`;
}

// ── PAGE 2 — Overview & Key Facts ──
function upPageOverview(ctx) {
  const f = ctx.fund, k = f.key_facts || {};
  const spy12 = f.bench_returns && f.bench_returns.SPY ? f.bench_returns.SPY['12M'] : null;
  const r12 = f.returns ? f.returns['12M'] : null;
  const badges = [f.category, f.asset_class, f.signal ? f.signal + ' Momentum (vs ' + f.asset_class + ')' : null]
    .filter(Boolean).map(b => `<span class="rp-badge">${rpEsc(b)}</span>`).join('');
  const kpi = (label, value, sub, muted) => `
    <div class="rp-kpi"><div class="rp-kpi-label">${label}</div><div class="rp-kpi-value">${value}</div>
      <div class="rp-kpi-sub ${muted ? 'muted' : ''}">${sub}</div></div>`;
  const ft = k.fetched ? `FT Markets, ${rpDateLong(k.fetched)}` : 'not available';
  const rows = [
    ['Fund Name', rpEsc(f.name)],
    ['ISIN', rpEsc(f.isin)],
    ['Fund House', rpEsc(f.fund_house || '—')],
    ['Asset Class', rpEsc(f.asset_class || '—')],
    ['Category', rpEsc(f.category || '—')],
    ['Morningstar Category', rpEsc(k.ms_category || '—')],
    ['Domicile', rpEsc(f.domicile || '—')],
    ['Currency', 'USD'],
    ['Launch Date', rpEsc(k.launch_date ? rpDateLong(k.launch_date) : '—')],
    ['Fund Size', k.fund_size_usd != null ? `${upSize(k.fund_size_usd)} <span style="color:#6B7280;font-weight:500">(≈ USD from GBP, ${rpDateLong(k.fund_size_asof)})</span>` : '—'],
    ['Expense Ratio (OCF)', k.ocf_pct != null ? k.ocf_pct.toFixed(2) + '%' : '—'],
    ['Fund Managers', rpEsc((k.managers || []).join(', ') || '—')],
  ];
  const half = Math.ceil(rows.length / 2);
  const col = rs => rs.map(r => `<div class="rp-fund-row"><span class="k">${r[0]}</span><span class="v">${r[1]}</span></div>`).join('');
  return `
  <div class="pdf-page" data-rp-page="2">
    ${upHeader(ctx)}
    <div class="rp-section-eyebrow">Section 01</div>
    <div class="rp-section-title">Fund Overview &amp; Key Facts</div>
    <div class="rp-badges">${badges}</div>
    <div class="rp-kpi-row">
      ${kpi('Fund Size', upSize(k.fund_size_usd), k.fund_size_asof ? '≈ USD, as of ' + rpDateLong(k.fund_size_asof) : 'Not available', true)}
      ${kpi('Expense Ratio', k.ocf_pct != null ? k.ocf_pct.toFixed(2) + '%' : '—', 'Ongoing charge (OCF)', true)}
      ${kpi('Latest NAV', f.latest_nav != null ? '$' + f.latest_nav.toFixed(2) : '—', rpDateLong(f.latest_date), true)}
      ${kpi('1-YR Return', rpPct(r12), r12 != null && spy12 != null ? 'vs S&P ' + rpPct(r12 - spy12) : '')}
    </div>
    <div class="rp-block-label">About the Fund</div>
    <div class="rp-about">${rpEsc(window.UcitsCore.fundIntro(f))} NAV history since ${rpDateLong(f.history_start)}. This profile analyses the US-dollar
      share class identified by the ISIN above.</div>
    <div class="rp-block-label">Key Facts</div>
    <div class="rp-fund-grid"><div>${col(rows.slice(0, half))}</div><div>${col(rows.slice(half))}</div></div>
    <div class="rp-callout">
      <b>How to read this factsheet.</b> Returns are NAV returns in USD, measured from the same calendar date (previous NAV
      if it was a holiday) and ending on the fund's latest NAV date, ${rpDateLong(f.latest_date)}; benchmark returns use the same
      dates. Multi-year returns are annualised (CAGR). Key facts are from FT Markets (${ft}). Returns exclude platform fees and taxes.
    </div>
    ${upFooter(2)}
  </div>`;
}

// ── PAGE 3 — Price performance & returns ──
function upIndexed(ctx, months, codes) {
  const C = window.UcitsCore;
  const d = ctx.fund.nav.dates, v = ctx.fund.nav.values;
  const end = d.length - 1;
  const start = Math.max(0, C.idxOnOrBefore(d, C.shiftMonthsISO(d[end], months)));
  const dates = d.slice(start, end + 1);
  const series = { FUND: C.normaliseFrom(v.slice(start, end + 1), 0) };
  codes.forEach(code => {
    const ix = ctx.loadedIndices[code];
    if (ix) series[code] = C.normaliseFrom(C.alignToDates(ix.dates, ix.values, dates), 0);
  });
  return { dates, series };
}
function upLast(arr) { for (let i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return arr[i] - 100; return null; }

function upPagePerformance(ctx) {
  const f = ctx.fund;
  const codes = upCompareCodes(ctx);
  const ind = upIndexed(ctx, 12, codes);
  const meta = { FUND: { color: '#174EA6', w: 2.4 } };
  codes.forEach((c, i) => { meta[c] = { color: UP_BENCH_COLORS[c] || UP_OTHER_COLORS[i % UP_OTHER_COLORS.length], w: 2 }; });
  const chart = ind.dates.length > 1 ? rpLineChartSVG(ind, meta) : '<div class="rp-chart-missing">Not enough NAV history for a chart yet.</div>';
  const legend = [`<span><i style="background:#174EA6"></i>Fund (${rpPct(upLast(ind.series.FUND), 1)})</span>`]
    .concat(codes.filter(c => ind.series[c]).map(c =>
      `<span><i style="background:${meta[c].color}"></i>${rpEsc(upIndexLabel(ctx, c))} (${rpPct(upLast(ind.series[c]), 1)})</span>`)).join('');
  const spy = (f.bench_returns || {}).SPY || {}, ndx = (f.bench_returns || {}).NDX || {};
  const cls = v => v == null ? '' : (v >= 0 ? 'pos' : 'neg');
  const body = [['1 Month', '1M'], ['3 Months', '3M'], ['6 Months', '6M'], ['1 Year', '12M'], ['3 Years (CAGR)', '3Y'],
                ['5 Years (CAGR)', '5Y'], ['10 Years (CAGR)', '10Y']].map(([lbl, k]) => {
    const fr = f.returns[k], s = spy[k], n = ndx[k];
    const vs = fr != null && s != null ? fr - s : null, vn = fr != null && n != null ? fr - n : null;
    return `<tr><td class="rp-rt-period">${lbl}</td><td class="rp-rt-strong">${rpPct(fr, 1)}</td><td>${rpPct(s, 1)}</td>
      <td>${rpPct(n, 1)}</td><td class="${cls(vs)}">${rpPct(vs, 1)}</td><td class="${cls(vn)}">${rpPct(vn, 1)}</td></tr>`;
  }).join('');
  const asOf = rpDateLong(f.latest_date);
  return `
  <div class="pdf-page" data-rp-page="3">
    ${upHeader(ctx)}
    <div class="rp-section-eyebrow">Section 02</div>
    <div class="rp-section-title">Price Performance &amp; Returns</div>
    <div class="rp-subhead"><h3>NAV Performance — 1 Year</h3>
      <span class="rp-subhead-note">Indexed to 100 · indices in their own currency · as of ${asOf}</span></div>
    <div class="rp-chart-wrap">${chart}</div>
    <div class="rp-legend">${legend}</div>
    <div class="rp-subhead" style="margin-top:26px;"><h3>Returns vs Benchmarks</h3>
      <span class="rp-subhead-note">Fund's dates · periods above 1 year annualised (CAGR)</span></div>
    <table class="rp-returns-table">
      <thead><tr><th class="rp-rt-period">Period</th><th>Fund</th><th>S&amp;P 500</th><th>Nasdaq-100</th><th>vs S&amp;P 500</th><th>vs Nasdaq-100</th></tr></thead>
      <tbody>${body}</tbody>
    </table>
    <div class="rp-callout">
      <b>Benchmarks.</b> Trailing returns compare the fund with the S&amp;P 500 (SPY) and the Nasdaq-100 over exactly the
      fund's own window (index close on or before each NAV date). Green figures indicate outperformance over that window.
    </div>
    ${upFooter(3)}
  </div>`;
}

// ── PAGE 4 — Heatmap & seasonality ──
function upPageSeasonality(ctx) {
  const f = ctx.fund;
  const spy = (f.bench_returns || {}).SPY || {};
  const HMP = [['1W', '1W'], ['15D', '15D'], ['1M', '1M'], ['2M', '2M'], ['3M', '3M'], ['6M', '6M'], ['9M', '9M'],
               ['1Y', '12M'], ['2Y', '2Y'], ['3Y', '3Y'], ['5Y', '5Y'], ['7Y', '7Y'], ['10Y', '10Y']];
  const hmCell = v => `<td style="background:${rpHeatColor(v, 30)};color:${rpHeatText(v, 30)}">${rpPct(v, 1)}</td>`;
  const hmRow = (label, get) => `<tr><td class="rp-hm-lbl">${label}</td>${HMP.map(p => hmCell(get(p[1]))).join('')}</tr>`;
  const ex = k => f.returns[k] != null && spy[k] != null ? f.returns[k] - spy[k] : null;
  const heatmap = `<table class="rp-heatmap"><thead><tr><th></th>${HMP.map(p => `<th>${p[0]}</th>`).join('')}</tr></thead><tbody>
    ${hmRow('Fund', k => f.returns[k])}${hmRow('S&amp;P 500', k => spy[k])}${hmRow('Excess', ex)}</tbody></table>`;

  const fundBy = rpSmhByYear(f.monthly_calendar || {});
  const totals = f.annual_totals || {};
  const years = Object.keys(fundBy).map(Number).sort((a, b) => b - a).slice(0, 7);
  const spyBy = rpSmhByYear(f.spy_monthly_calendar || {});
  const spyAnnual = f.spy_annual_totals || {};
  const pick = o => { const r = {}; years.forEach(y => { if (o[String(y)]) r[String(y)] = o[String(y)]; }); return r; };
  const spyAvg = rpMonthlyAvg(pick(spyBy)), fundAvg = rpMonthlyAvg(pick(fundBy));
  const seaCell = v => `<td style="background:${rpHeatColor(v, 12)};color:${rpHeatText(v, 12)}">${v == null ? '—' : rpPct(v, 1)}</td>`;
  const fyCell = v => `<td class="rp-sea-fy" style="color:${v == null ? '#6B7280' : (v >= 0 ? '#2E8B57' : '#D9534F')}">${v == null ? '—' : rpPct(v, 1)}</td>`;
  const yearRows = years.map(y => `<tr><td class="rp-sea-yr">${y}</td>${UP_MON.map((_, m) => seaCell((fundBy[y] || {})[m])).join('')}${fyCell(totals[String(y)])}</tr>`).join('');
  const avgRow = (label, arr, fy) => `<tr class="rp-sea-avgrow"><td class="rp-sea-yr">${label}</td>${arr.map(seaCell).join('')}${fyCell(fy)}</tr>`;
  const seasonality = years.length ? `<table class="rp-seasonality"><thead><tr><th></th>${UP_MON.map(m => `<th>${m}</th>`).join('')}<th>FY</th></tr></thead><tbody>
    ${yearRows}<tr class="rp-sea-gap"><td colspan="14"></td></tr>
    ${avgRow('S&amp;P', spyAvg, avgOf(years.map(y => spyAnnual[String(y)])))}
    ${avgRow('Fund Avg', fundAvg, avgOf(years.map(y => totals[String(y)])))}</tbody></table>`
    : '<div class="rp-empty">Not enough history yet for monthly seasonality.</div>';

  const curYear = parseInt(String(f.latest_date).slice(0, 4), 10);
  const bw = years.slice(0, 6).map(y => {
    const fr = totals[String(y)] != null ? totals[String(y)] : null, sr = spyAnnual[String(y)] != null ? spyAnnual[String(y)] : null;
    return { y, label: y === curYear ? `${y} (YTD)` : String(y), fr, sr, ex: fr != null && sr != null ? fr - sr : null };
  });
  const bwTable = bw.map(r => `<tr><td class="rp-bw-yr">${r.label}</td><td class="rp-bw-smh ${r.fr >= 0 ? 'pos' : 'neg'}">${rpPct(r.fr, 1)}</td>
    <td>${rpPct(r.sr, 1)}</td><td class="${r.ex >= 0 ? 'pos' : 'neg'}">${rpPct(r.ex, 1)}</td></tr>`).join('');
  const maxAbs = Math.max(10, ...bw.map(r => Math.abs(r.fr || 0)));
  const bars = bw.map(r => {
    const v = r.fr || 0, w = Math.min(50, (Math.abs(v) / maxAbs) * 50), pos = v >= 0;
    return `<div class="rp-bw-barrow"><div class="rp-bw-barlabel">${r.label}</div><div class="rp-bw-bartrack"><div class="rp-bw-barmid"></div>
      <div class="rp-bw-bar ${pos ? 'pos' : 'neg'}" style="left:${pos ? 50 : 50 - w}%;width:${w}%;"></div></div>
      <div class="rp-bw-barval ${pos ? 'pos' : 'neg'}">${rpPct(v, 1)}</div></div>`;
  }).join('');
  const withR = bw.filter(r => r.fr != null);
  let insights = '';
  if (withR.length) {
    const posCount = withR.filter(r => r.fr >= 0).length;
    const worst = withR.reduce((a, b) => (b.fr < a.fr ? b : a)), best = withR.reduce((a, b) => (b.fr > a.fr ? b : a));
    const valid = fundAvg.map((v, i) => ({ v, i })).filter(o => o.v != null).sort((a, b) => b.v - a.v);
    insights = `
      <div class="rp-insight"><b>Consistency.</b> The fund finished positive in ${posCount} of the last ${withR.length} periods shown${worst.fr < 0 ? `, with ${worst.y} the weakest (${rpPct(worst.fr, 1)})` : ''}.</div>
      <div class="rp-insight"><b>Seasonal edge.</b> ${valid.length ? `${UP_MON[valid[0].i]} has historically been the strongest month on average; ${UP_MON[valid[valid.length - 1].i]} the weakest.` : 'Builds as more history accumulates.'}</div>
      <div class="rp-insight"><b>Amplitude.</b> Annual outcomes range from ${rpPct(best.fr, 1)} (${best.y}) to ${rpPct(worst.fr, 1)} (${worst.y}).</div>`;
  }
  return `
  <div class="pdf-page" data-rp-page="4">
    ${upHeader(ctx)}
    <div class="rp-section-eyebrow">Section 03</div>
    <div class="rp-section-title">Returns Heatmap &amp; Seasonality</div>
    <div class="rp-subhead"><h3>Trailing Returns Heatmap</h3><span class="rp-subhead-note">Fund vs S&amp;P 500 over the fund's dates</span></div>
    ${heatmap}
    <div class="rp-subhead" style="margin-top:22px;"><h3>Seasonality — Monthly Returns by Year</h3><span class="rp-subhead-note">Calendar-month NAV returns</span></div>
    ${seasonality}
    <div class="rp-fine">Avg = mean monthly return across the years shown. Current year is year-to-date.</div>
    <div class="rp-subhead" style="margin-top:22px;"><h3>Best &amp; Worst Calendar Years</h3><span class="rp-subhead-note">Fund vs S&amp;P 500</span></div>
    ${withR.length ? `<div class="rp-bw-grid">
      <table class="rp-bw-table"><thead><tr><th class="rp-bw-yr">Year</th><th>Fund</th><th>S&amp;P 500</th><th>Excess vs S&amp;P</th></tr></thead><tbody>${bwTable}</tbody></table>
      <div class="rp-bw-chartcard"><div class="rp-comp-label">Fund Annual Return — Gain / Loss</div><div class="rp-bw-bars">${bars}</div>
        <div class="rp-bw-barnote">Bars centred at 0% · green = gain, red = loss</div></div>
    </div><div class="rp-insight-row">${insights}</div>` : '<div class="rp-empty">Not enough history yet for calendar-year returns.</div>'}
    ${upFooter(4)}
  </div>`;
}

// ── PAGE 5 — Momentum & risk ──
function upPageMomentumRisk(ctx) {
  const f = ctx.fund, risk = f.risk, bench = 'S&P 500 (SPY)';
  const C = window.UcitsCore;
  const weights = { '1M': 0.20, '3M': 0.30, '6M': 0.30, '12M': 0.20 };
  let total = 0, complete = true;
  const momRows = ['1M', '3M', '6M', '12M'].map(p => {
    const r = f.returns[p];
    if (r == null) { complete = false; return `<tr><td class="rp-mom-p">${p} Return</td><td>—</td><td>${weights[p] * 100}%</td><td>—</td></tr>`; }
    const c = r * weights[p]; total += c;
    return `<tr><td class="rp-mom-p">${p} Return</td><td>${rpPct(r, 2)}</td><td>${(weights[p] * 100).toFixed(0)}%</td>
      <td style="color:${c >= 0 ? '#2E8B57' : '#D9534F'};font-weight:700">${c >= 0 ? '+' : ''}${c.toFixed(2)}</td></tr>`;
  }).join('');
  const sigCls = f.signal === 'Strong' ? 'strong' : f.signal === 'Weak' ? 'weak' : 'neutral';
  const sigText = f.signal ? `Signal: <b>${f.signal}</b> · ${rpEsc(C.rankLabel(f))}`
    : f.state === 'stale' ? 'No signal — NAV is stale' : f.class_rank ? `Rank only: <b>${rpEsc(C.rankLabel(f))}</b>` : 'No signal yet (needs 12 months)';
  const d = f.nav.dates, v = f.nav.values;
  const s = Math.max(0, C.idxOnOrBefore(d, C.shiftMonthsISO(d[d.length - 1], 36)));
  let peak = -Infinity;
  const ddVals = v.slice(s).map(x => { peak = Math.max(peak, x); return peak > 0 ? (x / peak - 1) * 100 : 0; });
  const card = (label, val, sub, cls) => `<div class="rp-risk-card"><div class="rp-risk-lbl">${label}</div>
    <div class="rp-risk-val ${cls || ''}">${val}</div><div class="rp-risk-sub">${sub}</div></div>`;
  const num = (x, dp, suf) => x != null ? x.toFixed(dp == null ? 2 : dp) + (suf || '') : '—';
  const riskCards = risk ? [
    card('Volatility (Ann.)', num(risk.std_dev_annual_pct, 1, '%'), `${risk.window_months}-mo std deviation`),
    card('Sharpe Ratio', num(risk.sharpe_ratio), 'Return per unit of risk', risk.sharpe_ratio >= 1 ? 'pos' : ''),
    card('Sortino Ratio', num(risk.sortino_ratio), 'Downside-risk adjusted', risk.sortino_ratio >= 1 ? 'pos' : ''),
    card('Beta', num(risk.beta), `Sensitivity vs ${bench}`),
    card('Alpha (Ann.)', risk.alpha_annual_pct != null ? rpPct(risk.alpha_annual_pct, 1) : '—', `Excess vs ${bench}`, risk.alpha_annual_pct >= 0 ? 'pos' : 'neg'),
    card('Max Drawdown', num(risk.max_drawdown_pct, 1, '%'), `Trough ${rpDateLong(risk.max_drawdown_trough_date)}`, 'neg'),
    card('Upside Capture', num(risk.upside_capture_pct, 1, '%'), `vs ${bench} up-moves`, risk.upside_capture_pct >= 100 ? 'pos' : ''),
    card('Downside Capture', num(risk.downside_capture_pct, 1, '%'), `vs ${bench} down-moves`, risk.downside_capture_pct <= 100 ? 'pos' : 'neg'),
  ].join('') : `<div class="rp-empty">Not enough history yet (needs 12 months; this fund has ${f.risk_months || 0}).</div>`;
  return `
  <div class="pdf-page" data-rp-page="5">
    ${upHeader(ctx)}
    <div class="rp-section-eyebrow">Section 04</div>
    <div class="rp-section-title">Momentum &amp; Risk Analysis</div>
    <div class="rp-mr-grid">
      <div class="rp-mr-card">
        <div class="rp-comp-label">Momentum Signal</div>
        ${rpGaugeSVG(f.momentum_score, f.signal)}
        <div class="rp-sig-box ${sigCls}">${sigText}</div>
        <div class="rp-fine">Signal is relative to ${rpEsc(f.asset_class)} funds: top third Strong, middle third Neutral, bottom third Weak.</div>
      </div>
      <div class="rp-mr-card">
        <div class="rp-comp-label">Composite Score Breakdown</div>
        <table class="rp-mom-table">
          <thead><tr><th>Period</th><th>Return</th><th>Weight</th><th>Contribution</th></tr></thead>
          <tbody>${momRows}</tbody>
          <tfoot><tr><td class="rp-mom-p">Composite Score</td><td>—</td><td>100%</td>
            <td style="color:${total >= 0 ? '#2E8B57' : '#D9534F'};font-weight:800">${complete ? total.toFixed(2) : '—'}</td></tr></tfoot>
        </table>
        <div class="rp-fine">Weighted blend of trailing returns (1M 20% · 3M 30% · 6M 30% · 12M 20%) — same formula as the ETF pages.</div>
      </div>
    </div>
    <div class="rp-subhead" style="margin-top:18px;"><h3>Drawdown History (3Y)</h3>
      <span class="rp-subhead-note">Decline from prior peak · daily NAV${risk && risk.max_drawdown_pct != null ? ` · deepest (full history) ${rpPct(risk.max_drawdown_pct, 1)}` : ''}</span></div>
    <div class="rp-dd-card">${rpDrawdownSVG(ddVals)}</div>
    <div class="rp-subhead" style="margin-top:18px;"><h3>Risk Analysis</h3>
      <span class="rp-subhead-note">${risk ? `${risk.window_months}-mo window vs ${bench} · rf ${risk.risk_free_rate_annual_pct}% (US 3M T-Bill)` : ''}</span></div>
    <div class="rp-risk-grid">${riskCards}</div>
    <div class="rp-fine">Risk metrics are computed from historical NAVs and are not a forecast. Past performance does not guarantee future results.</div>
    ${upFooter(5)}
  </div>`;
}

// ── PAGE 6 — Thank you / disclaimer ──
function upPageThankYou(ctx) {
  const rm = ctx.rm || {};
  return `
  <div class="pdf-page rp-ty-page" data-rp-page="6">
    <div class="rp-ty-inner">
      <div class="rp-ty-logo">${UP_LOGO}</div>
      <div class="rp-ty-title">Thank You</div>
      <div class="rp-ty-rule"></div>
      <div class="rp-ty-sub">Thank you for your trust and confidence. We would be pleased to assist you
        with any questions regarding the UCITS fund information. Please contact us for further assistance.</div>
      <div class="rp-ty-eyebrow">Relationship Manager</div>
      <div class="rp-ty-contact">
        <div class="rp-ty-crow"><span>Prepared by</span><b>${rpEsc(rm.name || '—')}</b></div>
        <div class="rp-ty-crow"><span>Mobile No.</span><b>${rpEsc(rm.mobile || '—')}</b></div>
        <div class="rp-ty-crow"><span>Email</span><b>${rpEsc(rm.email || '—')}</b></div>
        <div class="rp-ty-crow"><span>Website</span><b>${RP_COMPANY_WEBSITE}</b></div>
      </div>
      <div class="rp-ty-company"><div class="rp-ty-cname">Armstrong Capital &amp; Financial Services Pvt. Ltd.</div></div>
    </div>
    <div class="rp-ty-disclaimer">
      <div class="rp-ty-disc-title">Disclaimer</div>
      <p>This UCITS Fund Document has been prepared by Armstrong Capital &amp; Financial Services Pvt. Ltd. for
      informational and educational purposes only. It does not constitute investment advice, an offer, or a
      recommendation to buy, sell, or hold any security. While the information contained herein is derived from
      sources believed to be reliable, Armstrong Capital makes no representation or warranty as to its accuracy,
      completeness, or timeliness. Investments in UCITS funds are subject to market risks, including the potential
      loss of principal, and past performance is not indicative of future results. Investors should carefully
      consider their investment objectives, financial circumstances, risk tolerance, and suitability before making
      any investment decision, and should read the fund's prospectus and key information document. Investments in
      international funds are also subject to currency fluctuations, geopolitical developments, and other risks
      associated with global markets.</p>
      <div class="rp-ty-disc-foot">&copy; ${new Date().getFullYear()} Armstrong Capital &amp; Financial Services Pvt. Ltd. · All rights reserved.</div>
    </div>
  </div>`;
}

function upCompareCodes(ctx) {
  const sel = (ctx.compareSelection || []).slice(0, 6);
  return sel.length ? sel : ['SPY'];
}

async function upEnsureIndices(ctx, codes) {
  for (const code of codes) {
    if (ctx.loadedIndices[code]) continue;
    try {
      const r = await fetch('ucits-data/indices/' + encodeURIComponent(code) + '.json');
      if (r.ok) { const j = await r.json(); ctx.loadedIndices[code] = { dates: j.dates, values: j.values, label: j.label }; }
    } catch (e) { /* chart just omits that line */ }
  }
}

async function generateUcitsPdf(ctx) {
  const { jsPDF } = window.jspdf;
  const root = document.getElementById('pdfReportRoot');
  await upEnsureIndices(ctx, upCompareCodes(ctx));
  root.innerHTML = [upPageCover(ctx), upPageOverview(ctx), upPagePerformance(ctx), upPageSeasonality(ctx),
                    upPageMomentumRisk(ctx), upPageThankYou(ctx)].join('');
  await Promise.all(Array.from(root.querySelectorAll('img')).map(img =>
    img.complete ? Promise.resolve() : new Promise(res => { img.onload = img.onerror = res; })));
  await rpFontsReady();
  const pageEls = root.querySelectorAll('.pdf-page');
  const logos = Array.from(pageEls).filter(p => p.querySelector('img[src*="armstrong_logo"]')).length;
  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
  for (let i = 0; i < pageEls.length; i++) {
    const canvas = await html2canvas(pageEls[i], rpCanvasOpts());
    if (i > 0) doc.addPage();
    doc.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, 595.28, 841.89, undefined, 'FAST');
  }
  root.innerHTML = '';
  const blob = doc.output('blob');
  window.__ucitsPdf = { pages: pageEls.length, bytes: blob.size, logos };
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${ctx.fund.isin}_UCITS_Fund_Profile_Armstrong_Capital.pdf`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
