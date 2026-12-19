"""Pure builders for the UCITS page JSON (no network, no files). Field names here are the contract with
the website JS (ucits.js, ucits-fund.js, ucits-pdf-report.js)."""
import math

import pandas as pd

import etf_analytics_engine as eae
from ucits_market import INDICES, gbp_to_usd
from ucits_metrics import (PERIOD_LABELS, assign_signals, bench_window_returns, fund_returns,
                           momentum_score, risk_block)
from ucits_nav_store import is_stale

_DOMICILE = {"LU": "Luxembourg", "IE": "Ireland"}


def _clean(obj):
    """Replace NaN/inf with None, recursively (JSON must stay valid)."""
    if isinstance(obj, float):
        return None if (math.isnan(obj) or math.isinf(obj)) else obj
    if isinstance(obj, dict):
        return {str(k): _clean(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_clean(v) for v in obj]
    return obj


def _has(series):
    return series is not None and len(series.dropna()) > 0


def domicile_of(isin, facts):
    return _DOMICILE.get(isin[:2]) or (facts or {}).get("domicile") or "—"


def key_facts_block(facts, fx):
    f = facts or {}
    return {
        "ocf_pct": f.get("ocf_pct"),
        "fund_size_usd": gbp_to_usd(f.get("fund_size_gbp"), f.get("fund_size_asof"), fx),
        "fund_size_gbp": f.get("fund_size_gbp"),
        "fund_size_asof": f.get("fund_size_asof"),
        "launch_date": f.get("launch_date"),
        "ms_category": f.get("ms_category"),
        "managers": list(f.get("managers") or []),
        "fetched": f.get("fetched"),
    }


def build_list_row(fund, series, facts, fx, run_date):
    s = series.dropna() if _has(series) else None
    kfb = key_facts_block(facts, fx)
    kfb["launch_date"] = kfb["launch_date"] or fund.get("launch_date")
    row = {k: fund.get(k) for k in ("isin", "name", "fund_house", "category", "asset_class", "nav_source", "status")}
    row["domicile"] = domicile_of(fund["isin"], facts)
    if s is None:
        row.update(state="no_data", latest_nav=None, latest_date=None, chg_1d=None, history_start=None,
                   returns={k: None for k in PERIOD_LABELS}, momentum_score=None)
    else:
        rets = fund_returns(s)
        row.update(
            state="stale" if is_stale(s, run_date) else "ok",
            latest_nav=round(float(s.iloc[-1]), 6),
            latest_date=s.index[-1].strftime("%Y-%m-%d"),
            chg_1d=round((float(s.iloc[-1]) / float(s.iloc[-2]) - 1) * 100, 2) if len(s) >= 2 and s.iloc[-2] else None,
            history_start=s.index[0].strftime("%Y-%m-%d"),
            returns=rets,
            momentum_score=momentum_score(rets),
        )
    row.update(signal=None, class_rank=None, class_size=None, key_facts=kfb)
    return _clean(row)


def build_list(rows, rf_annual, rf_source, run_utc):
    assign_signals(rows)
    dates = [r["latest_date"] for r in rows if r.get("latest_date")]
    return _clean({
        "generated_utc": run_utc,
        "as_of": max(dates) if dates else None,
        "periods": PERIOD_LABELS,
        "risk_free_rate_annual": rf_annual,
        "risk_free_source": rf_source,
        "indices": [{"code": i["code"], "label": i["label"], "group": i["group"]} for i in INDICES],
        "funds": rows,
    })


def _calendar(series):
    cal, totals = eae.monthly_returns_calendar(series)
    return ({str(y): m for y, m in cal.items()}, {str(y): v for y, v in totals.items()})


def build_fund_json(row, series, spy, ndx, rf_annual):
    out = dict(row)
    out["risk_benchmark"] = "S&P 500 (SPY)"
    if row["state"] == "no_data" or not _has(series):
        out.update(nav={"dates": [], "values": []}, bench_returns={}, monthly_calendar={}, annual_totals={},
                   spy_monthly_calendar={}, spy_annual_totals={}, risk=None, risk_months=0)
        return _clean(out)
    s = series.dropna()
    end = s.index[-1]
    cal, totals = _calendar(s)
    spy_cal, spy_totals = _calendar(spy) if _has(spy) else ({}, {})
    bench = {}
    for code, b in (("SPY", spy), ("NDX", ndx)):
        if _has(b):
            bench[code] = bench_window_returns(b.dropna(), end)
    if _has(spy):
        risk, months = risk_block(s, spy.dropna(), rf_annual)
    else:
        risk, months = None, int(eae.monthly_pct_series(s).notna().sum())
    out.update(
        nav={"dates": [d.strftime("%Y-%m-%d") for d in s.index], "values": [round(float(v), 6) for v in s.values]},
        bench_returns=bench, monthly_calendar=cal, annual_totals=totals,
        spy_monthly_calendar=spy_cal, spy_annual_totals=spy_totals, risk=risk, risk_months=months,
    )
    return _clean(out)


def build_index_json(code, label, symbol, series):
    s = series.dropna() if _has(series) else pd.Series(dtype=float)
    return _clean({"code": code, "label": label, "symbol": symbol,
                   "dates": [d.strftime("%Y-%m-%d") for d in s.index],
                   "values": [round(float(v), 4) for v in s.values]})
