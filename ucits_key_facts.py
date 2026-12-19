"""Monthly UCITS key facts from the FT Markets tearsheet summary page (expense ratio, fund size + date,
launch date, Morningstar category, managers, income treatment, domicile) → PRIVATE bucket
ucits/key_facts.json. Internal research data. Logs show counts and ISINs only.

A fund whose page can't be read keeps last month's record (with its own "fetched" date). More than
10% of funds failing → exit 1 and nothing uploaded. Stored file unreadable → exit 1, nothing written."""
import argparse
import json
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from bs4 import BeautifulSoup

import supabase_store
import ucits_funds
import ucits_nav_engine
import ucits_sources as src

REMOTE = "ucits/"
NAME = "key_facts.json"
FAIL_LIMIT = 0.10
WORKERS = 4
SUMMARY_URL = "https://markets.ft.com/data/funds/tearsheet/summary?s={symbol}"
_MULT = {"k": 1e3, "m": 1e6, "bn": 1e9, "tn": 1e12}
_DATE_RX = re.compile(r"^\d{1,2} [A-Z][a-z]{2} \d{4}$")


def log(msg):
    ucits_nav_engine.log(msg)


def parse_amount(text):
    m = re.match(r"\s*([\d,]+(?:\.\d+)?)\s*(bn|tn|m|k)?\b", text or "")
    if not m:
        return None
    return float(m.group(1).replace(",", "")) * _MULT.get(m.group(2) or "", 1.0)


def _iso(text, fmt):
    try:
        return datetime.strptime(text.strip(), fmt).strftime("%Y-%m-%d")
    except (ValueError, AttributeError):
        return None


def _rows(html):
    soup = BeautifulSoup(html or "", "lxml")
    rows = {}
    for tr in soup.find_all("tr"):
        th, td = tr.find("th"), tr.find("td")
        if th and td:
            rows.setdefault(th.get_text(" ", strip=True), [p for p in td.get_text("|", strip=True).split("|")])
    return rows


def _value(rows, label):
    parts = [p.strip() for p in rows.get(label, []) if p.strip()]
    if not parts or parts[0] == "--":
        return None
    return parts


def parse_ft_summary(html):
    rows = _rows(html)
    out = {"ocf_pct": None, "fund_size_gbp": None, "fund_size_asof": None, "launch_date": None,
           "ms_category": None, "managers": [], "income_treatment": None, "domicile": None}
    ocf = _value(rows, "Ongoing charge")
    if ocf:
        try:
            out["ocf_pct"] = float(ocf[0].rstrip("%"))
        except ValueError:
            pass
    size = _value(rows, "Fund size")
    if size and any(p == "GBP" for p in size):
        out["fund_size_gbp"] = parse_amount(size[0])
        asof = next((p for p in size if p.startswith("As of ")), None)
        out["fund_size_asof"] = _iso(asof[6:], "%b %d %Y") if asof else None
    launch = _value(rows, "Launch date")
    out["launch_date"] = _iso(launch[0], "%d %b %Y") if launch else None
    for key, label in (("ms_category", "Morningstar category"), ("income_treatment", "Income treatment"),
                       ("domicile", "Domicile")):
        v = _value(rows, label)
        out[key] = " ".join(v) if v else None
    mgr = _value(rows, "Manager & start date")
    out["managers"] = [p for p in mgr if not _DATE_RX.match(p)] if mgr else []
    return out


def _has_data(facts):
    return any(facts.get(k) is not None for k in ("ocf_pct", "fund_size_gbp", "launch_date"))


def merge_facts(previous, fetched, failed, today):
    out = {}
    for isin, rec in (previous or {}).items():
        if isin not in fetched:
            out[isin] = rec
    for isin, rec in fetched.items():
        out[isin] = {**rec, "fetched": today}
    return {k: out[k] for k in sorted(out)}


def symbol_for(isin, symmap):
    """FT symbol: the NAV engine's symbol map for FT funds, else an FT search by ISIN."""
    hit = (symmap or {}).get(isin) or {}
    if hit.get("source") == "ft" and hit.get("symbol"):
        return hit["symbol"]
    found = src.ft_lookup(isin)
    return found["symbol"] if found else None


def fetch_summary(symbol):
    return src._get(SUMMARY_URL.format(symbol=symbol)).text


def _load_stored(work_dir):
    """(previous facts, symbol map, error message or None)."""
    names = (NAME, "symbol_map.json")
    if supabase_store.enabled():
        for name in names:
            local = os.path.join(work_dir, name)
            if os.path.exists(local):
                os.remove(local)
            if ucits_nav_engine._download(REMOTE + name, local) == "error":
                return {}, {}, f"could not read stored {name} from the private bucket"
    try:
        p, m = (os.path.join(work_dir, n) for n in names)
        prev = json.load(open(p, encoding="utf-8")).get("funds", {}) if os.path.exists(p) else {}
        symmap = json.load(open(m, encoding="utf-8")) if os.path.exists(m) else {}
    except Exception as e:
        return {}, {}, f"stored files unreadable ({type(e).__name__})"
    return prev, symmap, None


def run(work_dir, isins=None, push=False, today=None):
    os.makedirs(work_dir, exist_ok=True)
    today = today or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    funds = [f for f in ucits_funds.FUNDS if not isins or f["isin"] in isins]
    prev, symmap, err = _load_stored(work_dir)
    if err:
        log(f"FAIL: {err} — nothing written")
        return 1

    def one(f):
        isin = f["isin"]
        try:
            sym = symbol_for(isin, symmap)
            if not sym:
                return isin, None, "not found on FT"
            facts = parse_ft_summary(fetch_summary(sym))
            return (isin, facts, None) if _has_data(facts) else (isin, None, "no key facts on page")
        except Exception as e:                      # contain per-fund errors; log type only
            return isin, None, type(e).__name__

    fetched, failed = {}, {}
    with ThreadPoolExecutor(WORKERS) as ex:
        for isin, facts, why in ex.map(one, funds):
            if facts:
                fetched[isin] = facts
            else:
                failed[isin] = why
    merged = merge_facts(prev, fetched, set(failed), today)
    with open(os.path.join(work_dir, NAME), "w", encoding="utf-8") as fh:
        json.dump({"run_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"), "funds": merged},
                  fh, indent=1, sort_keys=True)
    log(f"Key facts: fetched {len(fetched)}, failed {len(failed)}, kept from last month "
        f"{sum(1 for i in failed if i in merged)}")
    if failed:
        log("Failed: " + ", ".join(f"{i} ({failed[i]})" for i in sorted(failed)))
    rate = len(failed) / len(funds) if funds else 0.0
    if rate > FAIL_LIMIT:
        log(f"FAIL: {rate:.0%} of funds failed (limit {FAIL_LIMIT:.0%}) — nothing uploaded")
        return 1
    if push:
        if not ucits_nav_engine._private_target_ok():
            return 1
        ok = supabase_store.upload_file(os.path.join(work_dir, NAME), REMOTE + NAME)
        log("Uploaded to private bucket" if ok else "FAIL: upload error")
        return 0 if ok else 1
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--work-dir", default="ucits_work")
    ap.add_argument("--isins", default="")
    a = ap.parse_args(argv)
    isins = [x.strip() for x in a.isins.split(",") if x.strip()] or None
    return run(a.work_dir, isins, os.environ.get("PUSH") == "1")


if __name__ == "__main__":
    sys.exit(main())
