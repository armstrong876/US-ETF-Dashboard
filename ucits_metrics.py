"""UCITS page calculations. Returns, monthly calendars and risk come straight from the ETF engine
(etf_analytics_engine) so a UCITS figure is computed exactly like the same figure on an ETF page.
pct_return_at mirrors data_engine.pct_return (which cannot be imported: that module runs on import)."""
import math

import pandas as pd

import etf_analytics_engine as eae

PERIODS = eae.PERIODS
CAGR_YEARS = eae.CAGR_YEARS
PERIOD_LABELS = list(PERIODS)
MOMENTUM_WEIGHTS = {"1M": 0.20, "3M": 0.30, "6M": 0.30, "12M": 0.20}   # = data_engine.MOMENTUM_WEIGHTS


def fund_returns(series):
    """Trailing returns ending on the series' own last NAV (ETF page rule)."""
    return {k: eae.pct_return(series, k) for k in PERIOD_LABELS}


def pct_return_at(series, end_date, label):
    """data_engine.pct_return rule with an explicit end date: start = the value on the same date one
    period earlier (previous value on a holiday); >=12M annualised; None without enough history."""
    end_date = pd.Timestamp(end_date)
    s = series.loc[:end_date].dropna()
    if len(s) < 5:
        return None
    start_date = end_date - PERIODS[label]
    if s.index[0] > start_date:
        return None
    current, past = float(s.iloc[-1]), float(s.asof(start_date))
    if past == 0:
        return None
    years = CAGR_YEARS.get(label)
    if years:
        return round(((current / past) ** (1.0 / years) - 1) * 100, 2)
    return round((current / past - 1) * 100, 2)


def bench_window_returns(bench, fund_end):
    """Index returns over the fund's window (end = fund's latest NAV date, close on or before)."""
    return {k: pct_return_at(bench, fund_end, k) for k in PERIOD_LABELS}


def momentum_score(returns):
    score = 0.0
    for period, weight in MOMENTUM_WEIGHTS.items():
        v = returns.get(period)
        if v is None:
            return None
        score += v * weight
    return round(score, 4)


def assign_signals(rows):
    """Signal relative to the fund's own asset class (user decision 18 Dec): rank non-stale scored funds
    by score; top third Strong, middle Neutral, bottom Weak; ties share the better rank; classes with
    fewer than 3 ranked funds get a rank but no label."""
    for r in rows:
        r["signal"] = r["class_rank"] = r["class_size"] = None
    groups = {}
    for r in rows:
        if r.get("state") == "ok" and r.get("momentum_score") is not None:
            groups.setdefault(r.get("asset_class"), []).append(r)
    for ranked in groups.values():
        ranked.sort(key=lambda r: r["momentum_score"], reverse=True)
        n = len(ranked)
        for i, r in enumerate(ranked):
            if i and r["momentum_score"] == ranked[i - 1]["momentum_score"]:
                rank = ranked[i - 1]["class_rank"]
            else:
                rank = i + 1
            r["class_rank"], r["class_size"] = rank, n
            if n >= 3:
                r["signal"] = ("Strong" if rank <= math.ceil(n / 3) else
                               "Neutral" if rank <= math.ceil(2 * n / 3) else "Weak")


def risk_block(series, spy, rf_annual):
    """(compute_risk_metrics result vs SPY, number of fund monthly returns available)."""
    fund_monthly = eae.monthly_pct_series(series)
    months = int(fund_monthly.notna().sum())
    risk = eae.compute_risk_metrics(fund_monthly, eae.monthly_pct_series(spy), series, rf_annual)
    return risk, months
