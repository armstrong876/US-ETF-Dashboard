/*
 * Portfolio Builder — calculation engine (Phase 1)
 * =================================================
 * Pure calculations, no page code: the same file runs in the browser (window.PortfolioEngine)
 * and in Node tests (require). Spec: "Portfolio Builder — Phase 0 Spec", signed off 27 Nov 2026.
 *
 * buildPlan(inputs, data) -> { ok, errors, checks, ...everything the 12 report pages show }
 *
 * inputs = {
 *   client:  { salutation, name, dob (YYYY-MM-DD or ''), risk, horizon, reportDate (YYYY-MM-DD), preparedBy },
 *   funds:   [ { symbol, weight } ]           weight in %, must add up to 100.00
 *   lumpsum: number (USD, 0 if none)
 *   sip:     { amount, frequency, count }     amount per instalment (USD); frequency: daily|weekly|fortnightly|monthly|quarterly
 *   stp:     { amount, frequency, count }     same, paid from cash in the Vested wallet
 *   benchmark: 'VOO'
 * }
 * data = {
 *   dashboard: dashboard.json      (fund list, categories, expense ratios, returns by period)
 *   history:   history.json        (daily price index per fund, base 100, 5 years)
 *   details:   { SYM: details/SYM.json }     (sector / country / market-cap split)
 *   holdings:  { SYM: holdings/SYM.json }    (every holding, for overlap + top companies)
 * }
 *
 * Rules (spec "Accuracy rules"): every number is calculated from these inputs and files; anything
 * missing is null and shown as "—" with a reason; every total is reconciled and a failed check
 * stops the report.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PortfolioEngine = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FREQ = {
    daily:       { label: 'daily',       noun: 'trading day', weeks: 0.2,     perYear: 252 },
    weekly:      { label: 'weekly',      noun: 'week',        weeks: 1,       perYear: 52 },
    fortnightly: { label: 'fortnightly', noun: 'fortnight',   weeks: 2,       perYear: 26 },
    monthly:     { label: 'monthly',     noun: 'month',       weeks: 52 / 12, perYear: 12 },
    quarterly:   { label: 'quarterly',   noun: 'quarter',     weeks: 13,      perYear: 4 }
  };
  var PERIODS = [ // report period -> dashboard returns key, years (null = absolute, not annualised)
    { key: '3M', src: '3M', years: null }, { key: '6M', src: '6M', years: null },
    { key: '1Y', src: '12M', years: 1 }, { key: '3Y', src: '3Y', years: 3 }, { key: '5Y', src: '5Y', years: 5 }
  ];
  var MAX_FUNDS = 15;
  var CASH = 'Cash & Other', UNCL = 'Unclassified';
  var SECTOR_FUND_CATEGORIES = ['Technology', 'Health', 'Financial', 'Equity Energy', 'Communications', 'Industrials',
    'Consumer Cyclical', 'Consumer Defensive', 'Materials', 'Equity Precious Metals', 'Alternative Energy Equities',
    'Commodity Producers Equities', 'Miscellaneous Sector'];

  // ── small helpers ─────────────────────────────────────────────────────────
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function r2(x) { return Math.round(x * 100) / 100; }
  function sum(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; }
  function cents(usd) { return Math.round(usd * 100); }
  function fromCents(c) { return c / 100; }
  function ntick(t) { return String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function nname(n) {
    return String(n || '').toUpperCase().replace(/&/g, ' AND ').replace(/[^A-Z0-9 ]/g, ' ')
      .replace(/\b(INC|CORP|CORPORATION|CO|LTD|LIMITED|PLC|SA|AG|NV|SE|HOLDINGS?|GROUP|CLASS|CL|THE|ADR)\b/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  function ageOn(dob, onDate) {
    if (!dob) return null;
    var b = dob.split('-').map(Number), d = onDate.split('-').map(Number);
    if (b.length !== 3 || d.length !== 3 || b.some(isNaN) || d.some(isNaN)) return null;
    var a = d[0] - b[0];
    if (d[1] < b[1] || (d[1] === b[1] && d[2] < b[2])) a -= 1;
    return a >= 0 && a < 130 ? a : null;
  }
  function fmtUSD(x) { return '$' + Math.round(x).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function list(a) { return a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; }

  /** Split totalCents by weights (%), leftover cent(s) to the largest weight: always sums exactly. */
  function splitCents(totalCents, weights) {
    var parts = weights.map(function (w) { return Math.round(totalCents * w / 100); });
    var diff = totalCents - sum(parts);
    if (diff !== 0) {
      var big = 0;
      for (var i = 1; i < weights.length; i++) if (weights[i] > weights[big]) big = i;
      parts[big] += diff;
    }
    return parts;
  }

  /** "20 weeks", "12 months", "60 trading days" for count x frequency. */
  function durationText(freq, count) {
    var f = FREQ[freq];
    if (!f || !count) return '';
    if (freq === 'fortnightly') return (count * 2) + ' weeks';
    if (freq === 'quarterly') return (count * 3) + ' months';
    return count + ' ' + f.noun + (count === 1 ? '' : 's');
  }

  // ── 1. validate inputs ────────────────────────────────────────────────────
  function validate(inputs, data) {
    var errors = [];
    var etfs = {};
    (data.dashboard && data.dashboard.etfs || []).forEach(function (e) { etfs[e.symbol] = e; });
    var c = inputs.client || {};
    if (!c.name || !String(c.name).trim()) errors.push('Client name is required.');
    if (!c.reportDate || !/^\d{4}-\d{2}-\d{2}$/.test(c.reportDate)) errors.push('Report date is required.');
    if (c.dob && ageOn(c.dob, c.reportDate || '') === null) errors.push('Date of birth is not a valid date before the report date.');
    var funds = inputs.funds || [];
    if (!funds.length) errors.push('Add at least one fund.');
    if (funds.length > MAX_FUNDS) errors.push('A plan can hold at most ' + MAX_FUNDS + ' funds.');
    var seen = {};
    funds.forEach(function (f) {
      var s = String(f.symbol || '').toUpperCase();
      if (!etfs[s]) errors.push(s + ': This fund is not in the Armstrong universe. Contact admin to add it.');
      if (seen[s]) errors.push(s + ' is added twice.');
      seen[s] = true;
      if (!isNum(f.weight) || f.weight <= 0) errors.push(s + ': weight must be above 0%.');
    });
    var wsum = sum(funds.map(function (f) { return isNum(f.weight) ? f.weight : 0; }));
    if (funds.length && Math.abs(wsum - 100) > 0.0049) errors.push('Weights add up to ' + r2(wsum) + '%; they must add up to exactly 100.00%.');
    var lump = inputs.lumpsum || 0;
    if (!isNum(lump) || lump < 0) errors.push('Lumpsum must be 0 or more.');
    ['sip', 'stp'].forEach(function (k) {
      var p = inputs[k];
      if (!p || !p.amount) return;
      var name = k.toUpperCase();
      if (!isNum(p.amount) || p.amount < 0) errors.push(name + ' amount must be 0 or more.');
      if (!FREQ[p.frequency]) errors.push(name + ' frequency must be daily, weekly, fortnightly, monthly or quarterly.');
      if (!isNum(p.count) || p.count < 1 || Math.floor(p.count) !== p.count) errors.push(name + ': number of instalments must be a whole number, 1 or more.');
    });
    var any = lump > 0 || (inputs.sip && inputs.sip.amount > 0) || (inputs.stp && inputs.stp.amount > 0);
    if (!any) errors.push('Enter at least one amount: lumpsum, SIP or STP.');
    if (!etfs[inputs.benchmark]) errors.push('Benchmark ' + inputs.benchmark + ' is not one of the 80 funds.');
    return { errors: errors, etfs: etfs };
  }

  // ── 2. money: totals, per-fund split, investment path ─────────────────────
  function money(inputs) {
    var funds = inputs.funds, w = funds.map(function (f) { return f.weight; });
    var sip = inputs.sip && inputs.sip.amount > 0 ? inputs.sip : null;
    var stp = inputs.stp && inputs.stp.amount > 0 ? inputs.stp : null;
    var lumpC = cents(inputs.lumpsum || 0);
    var sipC = sip ? cents(sip.amount) : 0, stpC = stp ? cents(stp.amount) : 0;
    var nSip = sip ? sip.count : 0, nStp = stp ? stp.count : 0;
    var lumpParts = splitCents(lumpC, w), sipParts = splitCents(sipC, w), stpParts = splitCents(stpC, w);
    var totalC = lumpC + sipC * nSip + stpC * nStp;
    var rows = funds.map(function (f, i) {
      var allocC = lumpParts[i] + sipParts[i] * nSip + stpParts[i] * nStp;
      return {
        symbol: f.symbol, weight: f.weight,
        allocation: fromCents(allocC), lumpsum: fromCents(lumpParts[i]),
        sipPer: fromCents(sipParts[i]), sipTotal: fromCents(sipParts[i] * nSip),
        stpPer: fromCents(stpParts[i]), stpTotal: fromCents(stpParts[i] * nStp),
        share: totalC ? allocC / totalC * 100 : 0
      };
    });
    // Amount invested over time (x in weeks; instalment k lands at k x step, as in the sample: W5 = lumpsum + 5 SIPs)
    var events = [];
    if (sip) for (var k = 1; k <= nSip; k++) events.push({ t: k * FREQ[sip.frequency].weeks, c: sipC });
    if (stp) for (var j = 1; j <= nStp; j++) events.push({ t: j * FREQ[stp.frequency].weeks, c: stpC });
    events.sort(function (a, b) { return a.t - b.t; });
    var path = [{ weeks: 0, invested: fromCents(lumpC) }], acc = lumpC;
    events.forEach(function (e) {
      acc += e.c;
      var last = path[path.length - 1];
      if (Math.abs(last.weeks - e.t) < 1e-9) last.invested = fromCents(acc);
      else path.push({ weeks: Math.round(e.t * 1000) / 1000, invested: fromCents(acc) });
    });
    return {
      total: fromCents(totalC), lumpsum: fromCents(lumpC),
      sip: sip ? { amount: fromCents(sipC), frequency: sip.frequency, count: nSip, total: fromCents(sipC * nSip),
                   duration: durationText(sip.frequency, nSip) } : null,
      stp: stp ? { amount: fromCents(stpC), frequency: stp.frequency, count: nStp, total: fromCents(stpC * nStp),
                   duration: durationText(stp.frequency, nStp) } : null,
      pct: {
        lumpsum: totalC ? lumpC / totalC * 100 : 0,
        sip: totalC ? sipC * nSip / totalC * 100 : 0,
        stp: totalC ? stpC * nStp / totalC * 100 : 0
      },
      rows: rows, path: path,
      reconcile: {
        lumpsum: sum(lumpParts) === lumpC, sip: sum(sipParts) === sipC, stp: sum(stpParts) === stpC,
        total: sum(rows.map(function (r) { return cents(r.allocation); })) === totalC
      }
    };
  }

  // ── 3. returns: funds, benchmark, portfolio, contributions ────────────────
  function growth(ret, years) {           // dashboard % (annualised for >= 1Y) -> growth factor over the period
    if (!isNum(ret)) return null;
    var g = 1 + ret / 100;
    return years && years > 1 ? Math.pow(g, years) : g;
  }
  function returns(inputs, etfs) {
    var bench = etfs[inputs.benchmark];
    var fundRows = inputs.funds.map(function (f) {
      var e = etfs[f.symbol], out = { symbol: f.symbol, name: e.name, category: e.category, r: {}, vsBench: {} };
      PERIODS.forEach(function (p) {
        var v = e.returns ? e.returns[p.src] : null, b = bench.returns ? bench.returns[p.src] : null;
        out.r[p.key] = isNum(v) ? v : null;
        out.vsBench[p.key] = isNum(v) && isNum(b) ? (v > b ? 'ahead' : (v < b ? 'behind' : 'equal')) : null;
      });
      return out;
    });
    var benchRow = { symbol: bench.symbol, name: bench.name, category: bench.category, r: {} };
    PERIODS.forEach(function (p) { benchRow.r[p.key] = isNum(bench.returns && bench.returns[p.src]) ? bench.returns[p.src] : null; });

    var portfolio = {};
    PERIODS.forEach(function (p) {
      var missing = [], G = 0, contrib = [];
      inputs.funds.forEach(function (f, i) {
        var g = growth(fundRows[i].r[p.key], p.years);
        if (g === null) { missing.push(f.symbol); return; }
        G += f.weight / 100 * g;
        contrib.push({ symbol: f.symbol, pp: f.weight / 100 * (g - 1) * 100 });
      });
      if (missing.length) { portfolio[p.key] = { value: null, missing: missing }; return; }
      var cum = (G - 1) * 100;
      var value = p.years && p.years > 1 ? (Math.pow(G, 1 / p.years) - 1) * 100 : cum;
      var b = benchRow.r[p.key];
      portfolio[p.key] = {
        value: value, cumulative: cum, bench: b, diffPP: isNum(b) ? value - b : null,
        contributions: contrib.sort(function (a, b2) { return b2.pp - a.pp; }),
        contribSum: sum(contrib.map(function (c) { return c.pp; }))
      };
    });
    return { funds: fundRows, benchmark: benchRow, portfolio: portfolio, asOf: null };
  }

  // ── 4. look-through: sector, country, market cap, asset class ─────────────
  var NO_COUNTRY = 'Commodity (no country)', NO_MCAP = 'Commodity (no market cap)';
  function isCommodityDet(det) { return det && det.has_breakdown === false; }
  function fundSplit(det, field) {
    if (!det) return null;
    if (isCommodityDet(det)) {                         // commodity fund: not a company — its own clearly named line
      var label = field === 'sector' ? ((det.holdings && det.holdings[0] && det.holdings[0].name) || 'Commodity')
                : (field === 'country' ? NO_COUNTRY : NO_MCAP);
      var o = {}; o[label] = 100; return o;
    }
    var src = det[field] || {}, out = {}, tot = 0;
    Object.keys(src).forEach(function (k) { if (isNum(src[k]) && src[k] !== 0) { out[k] = src[k]; tot += src[k]; } });
    if (field === 'market_cap') {                      // market-cap file has no cash line: add it so the fund sums to 100
      var rest = 100 - tot;
      if (rest > 0.005) out[CASH] = (out[CASH] || 0) + rest;
    }
    return out;
  }
  function lookThrough(inputs, details, field) {
    var byFund = {}, portfolio = {}, missing = [], nonCompany = {};
    inputs.funds.forEach(function (f) {
      var det = details[f.symbol], s = fundSplit(det, field);
      if (!s) { missing.push(f.symbol); return; }
      byFund[f.symbol] = s;
      Object.keys(s).forEach(function (k) {
        portfolio[k] = (portfolio[k] || 0) + f.weight / 100 * s[k];
        if (isCommodityDet(det)) nonCompany[k] = true;
      });
    });
    var rank = function (name) { return (name === CASH || name === UNCL) ? 2 : (nonCompany[name] ? 1 : 0); };
    var rows = Object.keys(portfolio).map(function (k) { return { name: k, pct: portfolio[k], commodity: !!nonCompany[k] }; })
      .sort(function (a, b) { return rank(a.name) - rank(b.name) || b.pct - a.pct; });   // companies, then commodities, then cash/unclassified
    return { rows: rows, byFund: byFund, total: sum(rows.map(function (r) { return r.pct; })), missing: missing };
  }
  function assetClasses(inputs, etfs) {
    var out = {};
    inputs.funds.forEach(function (f) { var a = etfs[f.symbol].asset_class || 'Other'; out[a] = (out[a] || 0) + f.weight; });
    return Object.keys(out).map(function (k) { return { name: k, pct: out[k] }; }).sort(function (a, b) { return b.pct - a.pct; });
  }

  // ── 5. overlap + largest underlying companies ─────────────────────────────
  // Computed only from our stored holdings files (holdings/{SYM}.json). Holdings are grouped into
  // COMPANIES across all funds in the plan: same company name -> same company; same ticker ->
  // same company only when the names also agree (two exchanges can reuse one ticker number).
  // This joins cross-listings (TSMC "TSM" in SMH = "2330" in VWO) and share classes (GOOGL + GOOG).
  // Strict: equal names, or one name is the other plus whole extra words, or they share at
  // least 2 whole words making up >= 2/3 of the shorter name. ("NEXT" vs "NEXTRACKER" = no;
  // "ANGLO AMERICAN" vs "AMERICAN AIRLINES" = no; "BERKSHIRE HATHAWAY B" vs "BERKSHIRE HATHAWAY" = yes)
  function namesAgree(a, b) {
    a = nname(a); b = nname(b);
    if (!a || !b) return false;
    if (a === b || a.indexOf(b + ' ') === 0 || b.indexOf(a + ' ') === 0) return true;
    var ta = a.split(' '), tb = b.split(' '), common = ta.filter(function (t) { return tb.indexOf(t) >= 0; }).length;
    return common >= 2 && common / Math.min(ta.length, tb.length) >= 2 / 3;
  }
  function sameCountry(x, y) { return !x.country || !y.country || x.country === y.country; }
  function overlap(inputs, holdings, details) {
    var items = [], missing = [], hasData = {};
    inputs.funds.forEach(function (f) {
      if (isCommodityDet(details[f.symbol])) return;   // commodities hold no companies: not part of overlap / top companies
      var h = holdings[f.symbol];
      if (!h || !h.rows) { missing.push(f.symbol); return; }
      hasData[f.symbol] = true;
      var fi = {}; (h.fields || []).forEach(function (n, i) { fi[n] = i; });
      h.rows.forEach(function (r) {
        var wt = r[fi.wt];
        if (!isNum(wt) || wt <= 0) return;
        var name = r[fi.name] || '', sym = r[fi.sym] || '';
        if (!nname(name) && !ntick(sym)) return;
        items.push({ fund: f.symbol, sym: sym, name: name || sym, wt: wt, country: fi.country !== undefined ? (r[fi.country] || '') : '' });
      });
    });
    // union-find: holdings -> companies. Two holdings are one company only when they are from the
    // same country AND either their names are equal, or they share a ticker and their names agree.
    var parent = items.map(function (_, i) { return i; });
    function find(i) { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; }
    function union(a, b) { a = find(a); b = find(b); if (a !== b) parent[b] = a; }
    var byName = {}, byTick = {};
    items.forEach(function (it, i) {
      var nk = nname(it.name);
      if (nk) (byName[nk] = byName[nk] || []).push(i);
      var tk = ntick(it.sym);
      if (tk) (byTick[tk] = byTick[tk] || []).push(i);
    });
    function link(groups, test) {
      Object.keys(groups).forEach(function (k) {
        var g = groups[k];
        for (var x = 1; x < g.length; x++) for (var y = 0; y < x; y++) {
          if (sameCountry(items[g[x]], items[g[y]]) && test(items[g[x]], items[g[y]])) union(g[y], g[x]);
        }
      });
    }
    link(byName, function () { return true; });
    link(byTick, function (p, q) { return namesAgree(p.name, q.name); });
    // per fund: company -> weight (share classes of one company add up)
    var maps = {}, names = {};
    items.forEach(function (it, i) {
      var c = find(i);
      maps[it.fund] = maps[it.fund] || {};
      maps[it.fund][c] = (maps[it.fund][c] || 0) + it.wt;
      if (!names[c] || it.wt > names[c].wt) names[c] = { name: it.name, sym: it.sym, wt: it.wt };
    });
    var syms = inputs.funds.map(function (f) { return f.symbol; });
    var matrix = syms.map(function () { return syms.map(function () { return null; }); });
    var pairs = [];
    for (var i = 0; i < syms.length; i++) for (var j = i + 1; j < syms.length; j++) {
      var a = syms[i], b = syms[j];
      if (!hasData[a] || !hasData[b]) continue;
      var A = maps[a] || {}, B = maps[b] || {}, shared = 0, common = [];
      Object.keys(A).forEach(function (k) {
        if (B[k]) { var m = Math.min(A[k], B[k]); shared += m; common.push({ name: names[k].name, w: m }); }
      });
      matrix[i][j] = matrix[j][i] = shared;
      pairs.push({ a: a, b: b, overlapPct: shared, common: common.length,
        top: common.sort(function (x, y) { return y.w - x.w; }).slice(0, 3).map(function (n) { return n.name; }) });
    }
    pairs.sort(function (x, y) { return y.overlapPct - x.overlapPct; });
    var agg = {};
    inputs.funds.forEach(function (f) {
      var m = maps[f.symbol]; if (!m) return;
      Object.keys(m).forEach(function (k) {
        if (!agg[k]) agg[k] = { sym: names[k].sym, name: names[k].name, pct: 0, funds: [] };
        agg[k].pct += f.weight / 100 * m[k];
        agg[k].funds.push(f.symbol);
      });
    });
    var top = Object.keys(agg).map(function (k) { return agg[k]; }).sort(function (x, y) { return y.pct - x.pct; }).slice(0, 10);
    return { pairs: pairs, matrix: { symbols: syms, values: matrix, available: syms.map(function (s) { return !!hasData[s]; }) },
             topCompanies: top, missing: missing };
  }

  // ── 6. risk from daily prices (weights fixed at the window start) ─────────
  function windowStart(dates, asOf, years) {
    var d = asOf.split('-').map(Number), target = (d[0] - years) + '-' + String(d[1]).padStart(2, '0') + '-' + String(d[2]).padStart(2, '0');
    var idx = -1;
    for (var i = 0; i < dates.length; i++) { if (dates[i] <= target) idx = i; else break; }
    return idx;                                       // last close on/before the same calendar date (dashboard rule)
  }
  function seriesStats(vals) {
    var rets = [], peak = vals[0], dd = 0;
    for (var i = 1; i < vals.length; i++) {
      rets.push(vals[i] / vals[i - 1] - 1);
      if (vals[i] > peak) peak = vals[i];
      dd = Math.min(dd, vals[i] / peak - 1);
    }
    var mean = sum(rets) / rets.length, v = 0;
    rets.forEach(function (r) { v += (r - mean) * (r - mean); });
    return { rets: rets, vol: Math.sqrt(v / (rets.length - 1)) * Math.sqrt(252) * 100, maxDD: dd * 100 };
  }
  function risk(inputs, history, asOf) {
    var out = {};
    if (!history || !history.dates || !history.series) return { '1Y': null, '3Y': null, reason: 'price history not loaded' };
    var dates = history.dates, end = dates.length - 1;
    while (end > 0 && dates[end] > asOf) end--;
    [{ k: '1Y', y: 1 }, { k: '3Y', y: 3 }].forEach(function (p) {
      var s0 = windowStart(dates, asOf, p.y);
      var missing = [];
      var series = inputs.funds.map(function (f) {
        var s = history.series[f.symbol];
        if (!s || s0 < 0 || !isNum(s[s0])) { missing.push(f.symbol); return null; }
        var v = [], last = s[s0];
        for (var i = s0; i <= end; i++) { if (isNum(s[i])) last = s[i]; v.push(last); }   // carry last close over gaps
        return v;
      });
      var bs = history.series[inputs.benchmark];
      if (missing.length || !bs || !isNum(bs[s0])) { out[p.k] = { value: null, missing: missing.length ? missing : [inputs.benchmark] }; return; }
      var n = end - s0 + 1, port = [], bench = [], lastB = bs[s0];
      for (var i = 0; i < n; i++) {
        var v = 0;
        inputs.funds.forEach(function (f, j) { v += f.weight / 100 * series[j][i] / series[j][0]; });
        port.push(v);
        if (isNum(bs[s0 + i])) lastB = bs[s0 + i];
        bench.push(lastB / bs[s0]);
      }
      var P = seriesStats(port), B = seriesStats(bench);
      var mp = sum(P.rets) / P.rets.length, mb = sum(B.rets) / B.rets.length, cov = 0, vb = 0;
      for (var t = 0; t < P.rets.length; t++) { cov += (P.rets[t] - mp) * (B.rets[t] - mb); vb += (B.rets[t] - mb) * (B.rets[t] - mb); }
      out[p.k] = { volatility: P.vol, maxDrawdown: P.maxDD, beta: vb ? cov / vb : null,
                   benchVolatility: B.vol, benchMaxDrawdown: B.maxDD, from: dates[s0], to: dates[end], days: n - 1 };
    });
    return out;
  }

  // ── 7. cost ───────────────────────────────────────────────────────────────
  function cost(inputs, etfs, total) {
    var missing = [], er = 0;
    inputs.funds.forEach(function (f) { var e = etfs[f.symbol].er; if (isNum(e)) er += f.weight / 100 * e; else missing.push(f.symbol); });
    if (missing.length) return { expenseRatio: null, perYear: null, missing: missing };
    return { expenseRatio: er, perYear: total * er / 100, missing: [] };
  }

  // ── 8. fixed-template text (only facts from the inputs and the numbers above) ─
  function texts(inputs, res, etfs) {
    var c = inputs.client, n = inputs.funds.length, name = (c.salutation ? c.salutation + ' ' : '') + c.name;
    var eq = res.assetClasses.filter(function (a) { return a.name === 'Equity'; })[0];
    var eqPct = eq ? eq.pct : 0;
    var mix = eqPct >= 99.995 ? 'an all-equity' : (eqPct <= 0.005 ? 'a non-equity' : 'a ' + r2(eqPct) + '% equity');
    var m = res.money, stag = m.pct.sip + m.pct.stp, staggerParts = [];
    if (m.sip) staggerParts.push(m.sip.count + ' ' + m.sip.frequency + ' SIPs');
    if (m.stp) staggerParts.push(m.stp.count + ' ' + m.stp.frequency + ' STPs');
    var age = ageOn(c.dob, c.reportDate);
    var riskWord = (c.risk || '').toLowerCase(), art = /^[aeiou]/.test(riskWord) ? 'an ' : 'a ';
    var who = (age !== null ? 'At ' + age + ', with ' + art : 'With ' + art) + riskWord + ' risk profile and a ' +
      (c.horizon || '').toLowerCase().replace(' term', '-term') + ' horizon, ' + name + ' gets ' + mix + ' portfolio of ' + n + ' US-listed ETF' + (n === 1 ? '' : 's') + '.';
    // category groups
    var groups = {};
    inputs.funds.forEach(function (f) {
      var cat = etfs[f.symbol].category || 'Other';
      if (!groups[cat]) groups[cat] = { pct: 0, syms: [] };
      groups[cat].pct += f.weight; groups[cat].syms.push(f.symbol);
    });
    var gl = Object.keys(groups).map(function (k) { return { cat: k, pct: groups[k].pct, syms: groups[k].syms }; })
      .sort(function (a, b) { return b.pct - a.pct; });
    var us = res.country.rows.filter(function (r) { return r.name === 'United States'; })[0];
    var usPct = us ? us.pct : 0;
    var nonUS = res.country.rows.filter(function (r) { return r.name !== 'United States' && !r.commodity && r.name !== CASH && r.name !== UNCL; });
    var nonUSPct = sum(nonUS.map(function (r) { return r.pct; }));
    var otherPct = Math.max(0, 100 - usPct - nonUSPct);       // commodities + cash + unclassified
    var whereSentence = r2(usPct) + '% of the portfolio is in US companies, ' + r2(nonUSPct) + '% in non-US companies' +
      (otherPct >= 0.005 ? ' and ' + r2(otherPct) + '% in commodities, cash and other assets' : '') + '.';
    var whyPlan = who + ' ' +
      'The largest holdings by category are ' + list(gl.slice(0, 3).map(function (g) { return g.cat + ' (' + r2(g.pct) + '%)'; })) + '.' +
      (stag > 0.005 ? ' ' + r2(stag) + '% of the money goes in through ' + list(staggerParts) + ', which spreads the entry over time instead of investing at a single market level.' : '');
    var whyMix = gl.map(function (g) { return g.cat + ' ' + r2(g.pct) + '% (' + g.syms.join(', ') + ')'; }).join('; ') + '.' +
      ' Through the funds\' holdings, ' + whereSentence;
    // "What this shows" — sector (company sectors only; commodity lines are reported on their own)
    var secRows = res.sector.rows.filter(function (r) { return r.name !== CASH && r.name !== UNCL && !r.commodity && r.name !== 'Fund / Trust'; });
    var benchDet = res._benchSector || {};
    var it = res.sector.rows.filter(function (r) { return r.name === 'Information Technology'; })[0];
    var sectorShows = ['The largest sectors are ' + list(secRows.slice(0, 3).map(function (r) { return r.name + ' (' + r2(r.pct) + '%)'; })) + '.'];
    if (isNum(benchDet['Information Technology'])) sectorShows.push('Information Technology is ' + r2(it ? it.pct : 0) + '% of the portfolio, against ' +
      r2(benchDet['Information Technology']) + '% in ' + inputs.benchmark + '.');
    if (res.overlap.pairs.length && res.overlap.pairs[0].overlapPct >= 0.005) { var p0 = res.overlap.pairs[0];
      sectorShows.push(p0.a + ' and ' + p0.b + ' overlap the most: ' + r2(p0.overlapPct) + '% of their holdings are the same companies (largest: ' + list(p0.top) + ').'); }
    var commodRows = res.sector.rows.filter(function (r) { return r.commodity; });
    if (commodRows.length) sectorShows.push(list(commodRows.map(function (r) { return r2(r.pct) + '% of the portfolio is in ' + r.name.toLowerCase(); })) +
      ', held through commodity funds outside any company sector.');
    // country
    var countryShows = [whereSentence +
      (nonUS.length ? ' The largest non-US countries are ' + list(nonUS.slice(0, 3).map(function (r) { return r.name + ' (' + r2(r.pct) + '%)'; })) + '.' : ''),
      'All funds trade in USD, but funds holding non-US companies are affected by those currencies; for an INR-based investor, USD/INR also matters.'];
    // returns
    var p1 = res.returns.portfolio['1Y'];
    var returnShows = [];
    ['1Y', '3Y', '5Y'].forEach(function (k) {
      var p = res.returns.portfolio[k];
      if (p && isNum(p.value) && isNum(p.bench)) returnShows.push(k + ': portfolio ' + p.value.toFixed(2) + '% a year vs ' + p.bench.toFixed(2) + '% for ' + inputs.benchmark + ' (' + (p.diffPP >= 0 ? '+' : '−') + Math.abs(p.diffPP).toFixed(2) + ' pp).');
      else if (p && p.missing) returnShows.push(k + ': not shown — ' + list(p.missing) + (p.missing.length === 1 ? ' does' : ' do') + ' not have ' + k + ' of history.');
    });
    // risks (each line only when its condition is true)
    var risks = [];
    var sectorFunds = inputs.funds.filter(function (f) { return SECTOR_FUND_CATEGORIES.indexOf(etfs[f.symbol].category) >= 0; }).map(function (f) { return f.symbol; });
    if (sectorFunds.length) risks.push('Sector funds (' + sectorFunds.join(', ') + ') can swing sharply.');
    var smallMid = inputs.funds.filter(function (f) { return /^(Mid-Cap|Small)/.test(etfs[f.symbol].category || ''); }).map(function (f) { return f.symbol; });
    if (smallMid.length) risks.push('Mid and small-cap funds (' + smallMid.join(', ') + ') can lag a large-cap-led market for long stretches.');
    var commod = inputs.funds.filter(function (f) { return etfs[f.symbol].asset_class === 'Commodity'; }).map(function (f) { return f.symbol; });
    if (commod.length) risks.push('Commodity funds (' + commod.join(', ') + ') follow metal or futures prices, not company earnings.');
    if (nonUSPct > 5) risks.push('Currency moves (USD/INR, and the currencies of the ' + r2(nonUSPct) + '% held in non-US companies) affect returns.');
    else risks.push('Currency moves (USD/INR) affect returns for an INR-based investor.');
    // next steps
    var steps = ['Approve and fund: confirm the plan and remit ' + fmtUSD(m.total) + ' to the investment account, keeping LRS limits in mind.'];
    var place = [];
    if (m.lumpsum > 0) place.push('invest ' + fmtUSD(m.lumpsum) + ' immediately');
    if (m.sip) place.push('schedule ' + m.sip.count + ' ' + m.sip.frequency + ' SIPs of ' + fmtUSD(m.sip.amount));
    if (m.stp) place.push('set ' + m.stp.count + ' ' + m.stp.frequency + ' STPs of ' + fmtUSD(m.stp.amount) + ' from the Vested wallet cash');
    steps.push('Place the plan: ' + list(place) + '.');
    steps.push('Review: check progress ' + (m.sip || m.stp ? 'after the last instalment' : 'after the first year') + ' and rebalance to target weights at least once a year.');
    return { whyPlan: whyPlan, whyMix: whyMix, sectorShows: sectorShows, countryShows: countryShows, returnShows: returnShows,
             risks: risks, nextSteps: steps, age: age, clientName: name };
  }

  // ── 9. fund description (page 8) — built only from the fund's own data ───
  function describeFund(sym, etf, det) {
    var head = etf.category || etf.asset_class || 'Fund';
    var er = isNum(etf.er) ? ' Expense ratio ' + r2(etf.er) + '% a year.' : '';
    if (!det) return { headline: head, text: 'Holdings data not loaded.' + er };
    if (isCommodityDet(det)) {
      var what = (det.holdings && det.holdings[0] && det.holdings[0].name) || 'Commodities';
      return { headline: head, text: 'Holds ' + what.charAt(0).toLowerCase() + what.slice(1) + '; no company shares.' + er };
    }
    var pct = function (v) { return r2(Math.min(v, 100)) + '%'; };   // a fund file can add up to slightly over 100
    var parts = [];
    var n = det.holdings_count;
    if (isNum(n)) parts.push('Holds ' + n.toLocaleString('en-US') + ' ' + (n === 1 ? 'stock' : 'stocks') +
      (isNum(det.top10_pct) && n > 10 ? '; the 10 largest make up ' + r2(det.top10_pct) + '% of the fund' : '') + '.');
    var sec = Object.keys(det.sector || {}).filter(function (k) { return k !== CASH && k !== UNCL && k !== 'Fund / Trust'; })
      .map(function (k) { return { k: k, v: det.sector[k] }; }).sort(function (a, b) { return b.v - a.v; });
    if (sec.length) parts.push(sec[0].v >= 90 ? 'Almost entirely ' + sec[0].k + ' (' + pct(sec[0].v) + ').'
      : 'Largest sectors: ' + list(sec.slice(0, 2).map(function (s) { return s.k + ' ' + pct(s.v); })) + '.');
    var cty = Object.keys(det.country || {}).filter(function (k) { return k !== CASH && k !== UNCL; })
      .map(function (k) { return { k: k, v: det.country[k] }; }).sort(function (a, b) { return b.v - a.v; });
    if (cty.length) parts.push(cty[0].v >= 90 ? (cty[0].k === 'United States' ? 'Mostly US companies' : 'Mostly companies from ' + (/^(United|Netherlands|Philippines)/.test(cty[0].k) ? 'the ' : '') + cty[0].k) + ' (' + pct(cty[0].v) + ').'
      : 'Largest countries: ' + list(cty.slice(0, 3).map(function (c) { return c.k + ' ' + pct(c.v); })) + '.');
    var top = (det.holdings || []).slice(0, 3).map(function (h) { return h.name; }).filter(Boolean);
    if (top.length) parts.push('Top holdings: ' + list(top).replace(/\.$/, '') + '.');
    return { headline: head, text: parts.join(' ') + er };
  }

  // ── main ──────────────────────────────────────────────────────────────────
  function buildPlan(inputs, data) {
    inputs = JSON.parse(JSON.stringify(inputs || {}));
    inputs.funds = (inputs.funds || []).map(function (f) { return { symbol: String(f.symbol || '').toUpperCase().trim(), weight: Number(f.weight) }; });
    inputs.benchmark = String(inputs.benchmark || 'VOO').toUpperCase();
    var v = validate(inputs, data);
    if (v.errors.length) return { ok: false, errors: v.errors };
    var etfs = v.etfs, details = data.details || {}, holdings = data.holdings || {};
    var asOf = data.dashboard.as_of_date;
    var res = {};
    res.money = money(inputs);
    res.returns = returns(inputs, etfs); res.returns.asOf = asOf;
    res.sector = lookThrough(inputs, details, 'sector');
    res.country = lookThrough(inputs, details, 'country');
    res.marketCap = lookThrough(inputs, details, 'market_cap');
    res.assetClasses = assetClasses(inputs, etfs);
    res.overlap = overlap(inputs, holdings, details);
    res.risk = risk(inputs, data.history, asOf);
    res.cost = cost(inputs, etfs, res.money.total);
    res._benchSector = (details[inputs.benchmark] && details[inputs.benchmark].sector) || {};
    res.funds = inputs.funds.map(function (f) {
      var e = etfs[f.symbol], d = details[f.symbol] || {};
      return { symbol: f.symbol, name: e.name, category: e.category, assetClass: e.asset_class, weight: f.weight,
               er: e.er, holdingsSource: d.source || null, holdingsAsOf: d.as_of || null,
               description: describeFund(f.symbol, e, details[f.symbol]) };
    });
    res.categoryMix = (function () {
      var g = {}; inputs.funds.forEach(function (f) { var c = etfs[f.symbol].category || 'Other'; g[c] = (g[c] || 0) + f.weight; });
      return Object.keys(g).map(function (k) { return { name: k, pct: g[k] }; }).sort(function (a, b) { return b.pct - a.pct; });
    }());
    res.text = texts(inputs, res, etfs);
    delete res._benchSector;

    // warnings shown to the advisor on screen only (not printed): old holdings, missing data
    var warnings = [];
    res.funds.forEach(function (f) {
      if (f.holdingsAsOf) {
        var a = f.holdingsAsOf.split('-').map(Number), r = inputs.client.reportDate.split('-').map(Number);
        var months = (r[0] - a[0]) * 12 + (r[1] - a[1]);
        if (months > 6) warnings.push(f.symbol + ': holdings are from ' + f.holdingsAsOf + ' (more than 6 months old).');
      } else warnings.push(f.symbol + ': no holdings file loaded.');
    });
    ['sector', 'country', 'marketCap'].forEach(function (k) { if (res[k].missing.length) warnings.push(k + ' split missing for ' + res[k].missing.join(', ') + '.'); });

    // reconciliation checks (spec rule 5) — any failure stops the report
    var checks = [];
    function chk(name, pass, detail) { checks.push({ name: name, pass: !!pass, detail: detail || '' }); }
    chk('Weights add up to 100.00%', Math.abs(sum(inputs.funds.map(function (f) { return f.weight; })) - 100) < 0.005);
    chk('Lumpsum split adds up to the cent', res.money.reconcile.lumpsum);
    chk('SIP split adds up to the cent', res.money.reconcile.sip);
    chk('STP split adds up to the cent', res.money.reconcile.stp);
    chk('Fund allocations add up to the total', res.money.reconcile.total);
    ['sector', 'country', 'marketCap'].forEach(function (k) {
      var t = res[k].total, need = res[k].missing.length ? null : 100;
      chk(k + ' shares add up to 100%', need === null || Math.abs(t - 100) < 0.6, 'total ' + r2(t) + '%');
    });
    PERIODS.forEach(function (p) {
      var x = res.returns.portfolio[p.key];
      if (x && isNum(x.value)) chk(p.key + ' contributions add up to the portfolio return', Math.abs(x.contribSum - x.cumulative) < 1e-9);
    });
    var str = JSON.stringify(res);
    chk('No NaN or Infinity anywhere', !/NaN|Infinity/.test(str));
    var failed = checks.filter(function (c) { return !c.pass; });
    return { ok: failed.length === 0, errors: failed.map(function (c) { return 'Check failed: ' + c.name + (c.detail ? ' (' + c.detail + ')' : ''); }),
             inputs: inputs, checks: checks, warnings: warnings, asOf: asOf, data: res };
  }

  return { buildPlan: buildPlan, describeFund: describeFund, FREQ: FREQ, PERIODS: PERIODS, MAX_FUNDS: MAX_FUNDS, durationText: durationText,
           splitCents: splitCents, ageOn: ageOn };
}));
