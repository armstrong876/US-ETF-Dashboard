"""Daily UCITS NAV feed: fetch → merge/validate → write → upload (private bucket).

    python ucits_nav_engine.py [--work-dir DIR] [--isins I1,I2] [--full] [--no-cross-check]
    env PUSH=1 → upload to the PRIVATE Supabase bucket (supabase_store.BUCKET), prefix ucits/.

Logs show counts and ISINs only — never NAV values (the GitHub repo and its logs are public).
"""
import argparse
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import pandas as pd

import supabase_store
import ucits_sources as src
from ucits_funds import FUNDS
from ucits_nav_store import cross_check, from_long, is_stale, merge_fund, to_long

REMOTE = "ucits/"
FILES = ("nav_history.parquet", "symbol_map.json", "nav_latest.json", "health.json")
FULL_DAYS, DAILY_DAYS = 12000, 20
FAIL_LIMIT = 0.10
CROSS_TOL = 0.005
WORKERS = 4


def log(msg):
    print(f"[{datetime.now(timezone.utc):%H:%M:%S}] {msg}", flush=True)


def _bucket_is_public():
    """True if the target bucket answers on Supabase's PUBLIC object URL (i.e. anyone could read it).
    Unknown/unreachable counts as public, so we never upload when privacy can't be confirmed."""
    import requests
    import urllib.parse
    url = f"{supabase_store.URL}/storage/v1/object/public/{urllib.parse.quote(supabase_store.BUCKET)}/{REMOTE}health.json"
    try:
        r = requests.get(url, timeout=30)
    except requests.RequestException:
        return True
    # A private bucket is invisible on the public URL ("Bucket not found"); a public bucket with a
    # missing file says "Object not found" — that one IS public.
    return not (r.status_code in (400, 404) and b"bucket not found" in r.content.lower())


def _private_target_ok():
    if supabase_store.BUCKET == supabase_store.SITE_BUCKET:
        log("FAIL: target bucket is the public website bucket — refusing to upload")
        return False
    if _bucket_is_public():
        log("FAIL: target bucket is publicly readable (or privacy could not be confirmed) — refusing to upload")
        return False
    return True


def _download(remote, local):
    """Download bucket:remote → local. Returns "ok", "missing" (object not found) or "error" (anything else)."""
    import requests
    try:
        r = requests.get(supabase_store._object_url(remote), headers=supabase_store._headers(), timeout=120)
    except requests.RequestException:
        return "error"
    if r.status_code == 200:
        with open(local, "wb") as f:
            f.write(r.content)
        return "ok"
    body = (r.content or b"").lower()
    if r.status_code in (400, 404) and b"object not found" in body:
        return "missing"
    return "error"


def _load_stored(work_dir, full):
    """Returns (hist, symmap, prev_latest, error). error is a message when the run must stop:
    stored history could not be read, or there is none and this is not a --full run."""
    names = ("nav_history.parquet", "symbol_map.json", "nav_latest.json")
    if supabase_store.enabled():
        for name in names:
            local = os.path.join(work_dir, name)
            if os.path.exists(local):
                os.remove(local)                       # never mix a stale local copy with the bucket
            status = _download(REMOTE + name, local)
            if status == "error":
                return {}, {}, {}, f"could not read stored {name} from the private bucket"
    p, m, l = (os.path.join(work_dir, n) for n in names)
    if not os.path.exists(p) and not full:
        return {}, {}, {}, "no stored NAV history — the first load must be a --full run"
    try:
        hist = from_long(pd.read_parquet(p)) if os.path.exists(p) else {}
        symmap = json.load(open(m, encoding="utf-8")) if os.path.exists(m) else {}
        prev = json.load(open(l, encoding="utf-8")) if os.path.exists(l) else {}
    except Exception as e:
        return {}, {}, {}, f"stored files unreadable ({type(e).__name__})"
    return hist, symmap, prev, None


def _resolve(funds, symmap):
    """Fill missing FT xids / BlackRock pids. Returns {isin: error} for funds that could not be resolved."""
    errors = {}
    need_br = [f for f in funds if f["nav_source"] == "blackrock" and not symmap.get(f["isin"], {}).get("pid")]
    if need_br:
        try:
            pids = src.blackrock_pid_map()
        except src.SourceError as e:
            pids = {}
            for f in need_br:
                errors[f["isin"]] = str(e)
        for f in need_br:
            if f["isin"] in pids:
                symmap[f["isin"]] = {"source": "blackrock", "pid": pids[f["isin"]]}
            else:
                errors.setdefault(f["isin"], "not in BlackRock screener")

    def ft_one(f):
        try:
            return f["isin"], src.ft_lookup(f["isin"]), None
        except src.SourceError as e:
            return f["isin"], None, str(e)

    need_ft = [f for f in funds if f["nav_source"] == "ft" and not symmap.get(f["isin"], {}).get("xid")]
    with ThreadPoolExecutor(WORKERS) as ex:
        for isin, hit, err in ex.map(ft_one, need_ft):
            if hit:
                symmap[isin] = {"source": "ft", **hit}
            else:
                errors[isin] = err or "not found on FT"
    return errors


def _fetch(f, symmap, stored, full):
    """Returns (series, currency) for one fund; raises SourceError."""
    isin, kind = f["isin"], f["nav_source"]
    if kind == "ft":
        days = FULL_DAYS if (full or stored is None or stored.empty) else DAILY_DAYS
        return src.ft_history(symmap[isin]["xid"], days)
    if kind == "blackrock":
        return src.blackrock_history(symmap[isin]["pid"]), None
    if kind == "yahoo":
        start = "1990-01-01" if (full or stored is None or stored.empty) else \
            (stored.index[-1] - pd.Timedelta(days=DAILY_DAYS)).strftime("%Y-%m-%d")
        return src.yahoo_history(f["yahoo_symbol"], start), None
    if kind == "dsp":
        hit = src.dsp_latest()
        if not hit:
            return pd.Series(dtype=float), None
        return pd.Series([hit[1]], index=pd.DatetimeIndex([hit[0]]).normalize(), dtype=float), None
    raise src.SourceError(f"no source type {kind}")


def _yahoo_series(symbols, start):
    """Batch Yahoo closes for the cross-check: {symbol: Series}. Failures → empty dict."""
    import yfinance as yf
    if not symbols:
        return {}
    try:
        raw = yf.download(symbols, start=start, auto_adjust=False, progress=False, threads=True)
        if raw is None or raw.empty:
            return {}
        close = raw["Close"] if isinstance(raw.columns, pd.MultiIndex) else raw[["Close"]].set_axis(symbols, axis=1)
        out = {}
        for s in symbols:
            if s in close:
                c = close[s].dropna()
                c.index = pd.DatetimeIndex(c.index).tz_localize(None).normalize()
                out[s] = c
        return out
    except Exception:
        log("Cross-check skipped (Yahoo data unavailable)")
        return {}


def run(work_dir, isins=None, full=False, push=False, cross=True, today=None):
    os.makedirs(work_dir, exist_ok=True)
    today = pd.Timestamp(today or datetime.now(timezone.utc).date()).normalize()
    funds = [f for f in FUNDS if not isins or f["isin"] in isins]
    active = [f for f in funds if f["nav_source"] != "none"]
    no_source = [f["isin"] for f in funds if f["nav_source"] == "none"]
    log(f"UCITS NAV run: {len(funds)} funds, {len(active)} with a source, full={full}, push={push}")

    hist, symmap, prev_latest, load_err = _load_stored(work_dir, full)
    if load_err:
        log(f"FAIL: {load_err} — nothing fetched or uploaded")
        return 1
    log(f"Stored history: {len(hist)} funds")
    failed = _resolve(active, symmap)

    def work(f):
        isin = f["isin"]
        if isin in failed:
            return isin, None, None, failed[isin]
        try:
            s, ccy = _fetch(f, symmap, hist.get(isin), full)
            return isin, s, ccy, None
        except src.SourceError as e:
            return isin, None, None, str(e) or "SourceError"
        except Exception as e:                       # never let one fund stop the feed; no message text
            return isin, None, None, type(e).__name__  # (it could contain a value) — type name only

    results = {}
    with ThreadPoolExecutor(WORKERS) as ex:
        for isin, s, ccy, err in ex.map(work, active):
            results[isin] = (s, ccy, err)

    sources = {f["isin"]: f["nav_source"] for f in funds}
    flags_by, updated, no_new = {}, [], []
    for f in active:
        isin = f["isin"]
        s, ccy, err = results[isin]
        if err or s is None or s.empty:
            if f["nav_source"] in ("ft", "blackrock"):
                symmap.pop(isin, None)               # id may be dead → look it up again next run
        if err:
            failed[isin] = err
            continue
        merged, flags = merge_fund(hist.get(isin, pd.Series(dtype=float)), s, f["launch_date"], ccy)
        if "currency_mismatch" in flags:
            failed[isin] = "currency_mismatch"
        hist[isin] = merged
        (no_new if "no_new_data" in flags else updated).append(isin)
        flags_by[isin] = [x for x in flags if x != "no_new_data"]

    stale = [f["isin"] for f in active if is_stale(hist.get(f["isin"]), today)]
    cross_bad = []
    if cross:
        pairs = {f["isin"]: f["yahoo_symbol"] for f in active if f["yahoo_symbol"] and f["nav_source"] != "yahoo"}
        ys = _yahoo_series(sorted(set(pairs.values())), (today - pd.Timedelta(days=20)).strftime("%Y-%m-%d"))
        for isin, sym in pairs.items():
            d = cross_check(hist.get(isin), ys.get(sym))
            if d is not None and d > CROSS_TOL:
                cross_bad.append(isin)
                flags_by.setdefault(isin, []).append("cross_check_mismatch")

    def pick(flag):
        return sorted(i for i, fl in flags_by.items() if flag in fl)

    latest = {}
    for f in funds:
        s = hist.get(f["isin"])
        has = s is not None and len(s)
        latest[f["isin"]] = {
            "name": f["name"], "source": f["nav_source"], "status": f["status"],
            "latest_date": s.index[-1].strftime("%Y-%m-%d") if has else None,
            "latest_nav": round(float(s.iloc[-1]), 6) if has else None,
            "history_start": s.index[0].strftime("%Y-%m-%d") if has else None,
            "rows": int(len(s)) if has else 0,
            "flags": sorted(set(flags_by.get(f["isin"], []) + (["stale"] if f["isin"] in stale else [])
                                + ([failed[f["isin"]]] if f["isin"] in failed else []))),
        }
    by_source = {}
    for f in active:
        by_source[f["nav_source"]] = by_source.get(f["nav_source"], 0) + 1
    health = {
        "run_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
        "funds_total": len(funds), "with_source": len(active),
        "updated": len(updated), "no_new_data": len(no_new), "failed": sorted(failed),
        "failure_reasons": {i: failed[i] for i in sorted(failed)},
        "stale": sorted(stale), "big_move": pick("big_move"), "overlap_mismatch": pick("overlap_mismatch"),
        "pre_launch_trimmed": pick("pre_launch_trimmed"), "cross_check_mismatch": sorted(cross_bad),
        "by_source": by_source, "no_source": sorted(no_source),
        "under_review": sorted(f["isin"] for f in funds if f["status"] == "under_review"),
    }

    keep = {i: s for i, s in hist.items() if s is not None and len(s)}
    to_long(keep, sources).sort_values(["isin", "date"]).to_parquet(
        os.path.join(work_dir, "nav_history.parquet"), index=False)
    for name, obj in (("symbol_map.json", symmap), ("nav_latest.json", latest), ("health.json", health)):
        with open(os.path.join(work_dir, name), "w", encoding="utf-8") as fh:
            json.dump(obj, fh, indent=1, sort_keys=True)

    log(f"Updated {len(updated)}, no new data {len(no_new)}, failed {len(failed)}, stale {len(stale)}, "
        f"big moves {len(health['big_move'])}, overlap mismatches {len(health['overlap_mismatch'])}, "
        f"cross-check mismatches {len(cross_bad)}, no source {len(no_source)}")
    if failed:
        log("Failed: " + ", ".join(f"{i} ({failed[i]})" for i in sorted(failed)))
    if stale:
        log("Stale: " + ", ".join(sorted(stale)))

    rate = len(failed) / len(active) if active else 0.0
    if rate > FAIL_LIMIT:
        log(f"FAIL: {rate:.0%} of funds failed (limit {FAIL_LIMIT:.0%}) — nothing uploaded")
        return 1
    shrunk = sorted(i for i, v in prev_latest.items()
                    if isinstance(v, dict) and (v.get("rows") or 0) > latest.get(i, {}).get("rows", 0))
    if shrunk:
        log(f"FAIL: history would shrink for {len(shrunk)} funds ({', '.join(shrunk[:10])}) — nothing uploaded")
        return 1
    rc = 0
    if push:
        if not _private_target_ok():
            return 1
        ok = all(supabase_store.upload_file(os.path.join(work_dir, n), REMOTE + n) for n in FILES)
        log("Uploaded to private bucket" if ok else "FAIL: upload error")
        rc = 0 if ok else 1
    bad = set(failed) | set(stale)
    if active and len(bad) / len(active) > FAIL_LIMIT:
        log(f"FAIL: {len(bad)} funds failed or stale (limit {FAIL_LIMIT:.0%}) — check health.json")
        rc = 1
    for source, n in by_source.items():
        dead = sum(1 for f in active if f["nav_source"] == source and f["isin"] in bad)
        if n >= 3 and dead == n:
            log(f"FAIL: every {source} fund failed or is stale")
            rc = 1
    return rc


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--work-dir", default="ucits_work")
    ap.add_argument("--isins", default="")
    ap.add_argument("--full", action="store_true")
    ap.add_argument("--no-cross-check", action="store_true")
    a = ap.parse_args(argv)
    isins = [x.strip() for x in a.isins.split(",") if x.strip()] or None
    return run(a.work_dir, isins, a.full, os.environ.get("PUSH") == "1", not a.no_cross_check)


if __name__ == "__main__":
    sys.exit(main())
