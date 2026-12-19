"""Daily UCITS page data: private NAV history + key facts + market data → public site-data/ucits/
(list.json, funds/<ISIN>.json, indices/<CODE>.json), read by ucits.html / ucits-fund.html through the
Netlify /ucits/* proxy. Runs after ucits_nav_engine.py in the same workflow.

Safety: never publishes a file set built from missing inputs (unreadable NAV history or key facts, no
S&P 500 series, NAV coverage below 90%) — exit 1 and nothing uploaded. Fund and index files go up
first and list.json last, so the list never points to a file that failed to upload. Logs show counts
and ISINs only, never NAV values."""
import argparse
import json
import os
import shutil
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import pandas as pd

import supabase_store
import ucits_funds
import ucits_nav_engine
from ucits_market import (FX_SYMBOL, INDICES, cache_from_frame, cache_to_frame, download_closes,
                          fetch_risk_free_rate, merge_cache, _irx_level)
from ucits_nav_store import from_long
from ucits_site_build import build_fund_json, build_index_json, build_list, build_list_row

REMOTE = "ucits/"
COVERAGE_MIN = 0.90
UPLOAD_WORKERS = 8


def log(msg):
    ucits_nav_engine.log(msg)


class YahooMarket:
    def __init__(self, before):
        self.before = before
        self.sleep = time.sleep

    def closes(self, symbols):
        return download_closes(symbols, before=self.before)

    def rf(self):
        return _irx_level()


def _published_rf():
    """risk_free_rate_annual of the currently published list.json (public), or None."""
    if not supabase_store.URL:
        return None
    import requests
    url = f"{supabase_store.URL}/storage/v1/object/public/{supabase_store.SITE_BUCKET}/{REMOTE}list.json"
    try:
        r = requests.get(url, timeout=30)
        return r.json().get("risk_free_rate_annual") if r.status_code == 200 else None
    except Exception:
        return None


def _load_inputs(work_dir, nav_dir):
    """Returns (paths dict, error). Required: nav_history.parquet, nav_latest.json; optional: key_facts.json,
    index_cache.parquet ("missing" is fine, "error" is not)."""
    required, optional = ("nav_history.parquet", "nav_latest.json"), ("key_facts.json", "index_cache.parquet")
    paths = {}
    for name in required + optional:
        local = os.path.join(work_dir, name)
        if os.path.exists(local):
            os.remove(local)
        if nav_dir:
            src = os.path.join(nav_dir, name)
            status = "ok" if os.path.exists(src) else "missing"
            if status == "ok":
                shutil.copy(src, local)
        elif supabase_store.enabled():
            status = ucits_nav_engine._download(REMOTE + name, local)
        else:
            return {}, "no NAV source (no Supabase credentials and no --nav-dir)"
        if status == "error" or (status == "missing" and name in required):
            return {}, f"could not read stored {name}"
        paths[name] = local if status == "ok" else None
    return paths, None


def _write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def run(work_dir, out_dir, push=False, today=None, market=None, nav_dir=None):
    os.makedirs(work_dir, exist_ok=True)
    today = today or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    run_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    market = market or YahooMarket(before=today)

    paths, err = _load_inputs(work_dir, nav_dir)
    if err:
        log(f"FAIL: {err} — nothing published")
        return 1
    try:
        hist = from_long(pd.read_parquet(paths["nav_history.parquet"]))
        latest = json.load(open(paths["nav_latest.json"], encoding="utf-8"))
        facts = (json.load(open(paths["key_facts.json"], encoding="utf-8")).get("funds", {})
                 if paths["key_facts.json"] else {})
        cached = cache_from_frame(pd.read_parquet(paths["index_cache.parquet"])) if paths["index_cache.parquet"] else {}
    except Exception as e:
        log(f"FAIL: stored files unreadable ({type(e).__name__}) — nothing published")
        return 1
    if not facts:
        log("Key facts: none stored yet — key-facts fields will show '—'")

    symbols = [i["symbol"] for i in INDICES] + [FX_SYMBOL]
    fresh = market.closes(symbols)
    cache = merge_cache(cached, fresh)
    log(f"Market data: {len(fresh)}/{len(symbols)} series fetched, {len(cache)} available with cache")
    spy = cache.get("SPY")
    if spy is None or spy.empty:
        log("FAIL: no S&P 500 (SPY) series — nothing published")
        return 1
    rf, rf_source = fetch_risk_free_rate(_published_rf(), fetcher=market.rf, sleep=market.sleep)
    log(f"Risk-free rate source: {rf_source}")

    fx = cache.get(FX_SYMBOL)
    rows = [build_list_row(f, hist.get(f["isin"]), facts.get(f["isin"]), fx, today) for f in ucits_funds.FUNDS]
    lst = build_list(rows, rf, rf_source, run_utc)          # assigns signals on the row objects
    expected = sum(1 for v in latest.values() if isinstance(v, dict) and (v.get("rows") or 0) > 0)
    have = sum(1 for r in rows if r["state"] != "no_data")
    if have == 0 or (expected and have < COVERAGE_MIN * expected):
        log(f"FAIL: only {have} of {expected} funds with stored NAVs have page data — nothing published")
        return 1

    base = os.path.join(out_dir, "ucits")
    if os.path.isdir(base):
        shutil.rmtree(base)
    files = []
    ndx = cache.get("^NDX")
    for row in rows:
        p = os.path.join(base, "funds", f"{row['isin']}.json")
        _write_json(p, build_fund_json(row, hist.get(row["isin"]), spy, ndx, rf))
        files.append((p, f"{REMOTE}funds/{row['isin']}.json"))
    for ix in INDICES:
        s = cache.get(ix["symbol"])
        if s is None or s.empty:
            log(f"Index without data: {ix['code']}")
            continue
        p = os.path.join(base, "indices", f"{ix['code']}.json")
        _write_json(p, build_index_json(ix["code"], ix["label"], ix["symbol"], s))
        files.append((p, f"{REMOTE}indices/{ix['code']}.json"))
    list_path = os.path.join(base, "list.json")
    _write_json(list_path, lst)
    cache_path = os.path.join(work_dir, "index_cache.parquet")
    cache_to_frame(cache).to_parquet(cache_path, index=False)

    states = {s: sum(1 for r in rows if r["state"] == s) for s in ("ok", "stale", "no_data")}
    log(f"Built {len(rows)} fund files (ok {states['ok']}, stale {states['stale']}, no data {states['no_data']}), "
        f"{len(files) - len(rows)} index files, as of {lst['as_of']}")
    if not push:
        return 0

    with ThreadPoolExecutor(UPLOAD_WORKERS) as ex:
        results = list(ex.map(lambda f: (f[1], supabase_store.upload_site(f[0], remote_name=f[1])), files))
    failed = [r for r, ok in results if not ok]
    if failed:
        log(f"FAIL: {len(failed)} uploads failed ({', '.join(failed[:5])}) — list.json not updated")
        return 1
    if not supabase_store.upload_site(list_path, remote_name=f"{REMOTE}list.json"):
        log("FAIL: list.json upload failed")
        return 1
    log(f"Published {len(files) + 1} files to the site bucket")
    if not ucits_nav_engine._private_target_ok():
        return 1
    if not supabase_store.upload_file(cache_path, REMOTE + "index_cache.parquet"):
        log("FAIL: index cache upload failed")
        return 1
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--work-dir", default="ucits_work")
    ap.add_argument("--out-dir", default="ucits_site")
    ap.add_argument("--nav-dir", default=None)
    a = ap.parse_args(argv)
    return run(a.work_dir, a.out_dir, os.environ.get("PUSH") == "1", nav_dir=a.nav_dir)


if __name__ == "__main__":
    sys.exit(main())
