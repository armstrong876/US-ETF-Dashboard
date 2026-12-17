"""NAV sources for the UCITS feed: FT Markets, BlackRock (official), Yahoo, DSP (GIFT City).

Parsers are pure functions (tested against saved responses); the network wrappers are thin.
Every wrapper raises SourceError when a request keeps failing. Nothing here prints NAV values.
"""
import re
import threading
import time
import xml.etree.ElementTree as ET

import pandas as pd
import requests

FT_SEARCH = "https://markets.ft.com/data/searchapi/searchsecurities?query={isin}"
FT_SERIES = "https://markets.ft.com/data/chartapi/series"
BR_SCREENER = ("https://www.blackrock.com/americas-offshore/en/product-list/product-screener-v3.1.jsn"
               "?dcrPath=/templatedata/config/product-screener-v3/data/en/Americas-offshore/"
               "product-screener-backend-config&siteEntryPassthrough=true")
BR_FUND_FILE = ("https://www.blackrock.com/varnish-api/uk-retail01-product-data/product-data/api/v1/"
                "get-fund-document?appType=PRODUCT_PAGE&appSubType=ONE&targetSite=one-lu&locale=en_LU"
                "&portfolioId={pid}&userType=individual&component=fundDownloadV2")
DSP_PRODUCTS = "https://giftcity.dspim.com/api/v1/products"
DSP_CODE = "DGEQ"

_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
       "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")
_SESSION = requests.Session()
_SESSION.headers.update({"User-Agent": _UA})
_RETRY_STATUS = {429, 500, 502, 503, 504}
_MIN_INTERVAL = 0.34          # ≤ ~3 requests per second overall
_lock = threading.Lock()
_last = [0.0]


class SourceError(Exception):
    pass


def _throttle():
    with _lock:
        wait = _last[0] + _MIN_INTERVAL - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        _last[0] = time.monotonic()


def _request(method, url, tries=3, **kw):
    timeout = kw.pop("timeout", 60)
    err = None
    for n in range(tries):
        _throttle()
        try:
            r = getattr(_SESSION, method)(url, timeout=timeout, **kw)
        except requests.RequestException as e:
            err = type(e).__name__
            time.sleep(3 * (n + 1))
            continue
        if r.status_code == 200:
            return r
        err = f"HTTP {r.status_code}"
        if r.status_code not in _RETRY_STATUS:
            break
        time.sleep(5 * (n + 1))
    raise SourceError(f"{err} for {url.split('?')[0]}")


def _get(url, **kw):
    return _request("get", url, **kw)


def _get_json(url):
    try:
        return _get(url).json()
    except ValueError:
        raise SourceError(f"not JSON from {url.split('?')[0]}")


def _post_json(url, payload):
    try:
        return _request("post", url, json=payload).json()
    except ValueError:
        raise SourceError(f"not JSON from {url}")


def _clean(s):
    """Float series on a normalized, sorted, de-duplicated DatetimeIndex; positive values only."""
    s = pd.to_numeric(s, errors="coerce")
    s.index = pd.DatetimeIndex(s.index).tz_localize(None).normalize() if len(s) else pd.DatetimeIndex([])
    s = s[s > 0].dropna()
    s = s[~s.index.duplicated(keep="last")].sort_index()
    return s.astype(float)


# ── FT Markets ──────────────────────────────────────────────────────────────
def parse_ft_search(payload, isin):
    for sec in ((payload or {}).get("data") or {}).get("security") or []:
        if sec.get("symbol") == f"{isin}:USD" and sec.get("xid"):
            return {"xid": str(sec["xid"]), "symbol": sec["symbol"]}
    return None


def parse_ft_series(payload):
    els = (payload or {}).get("Elements") or []
    if not els:
        return pd.Series(dtype=float), None
    el = els[0]
    close = next((c for c in el.get("ComponentSeries") or [] if c.get("Type") == "Close"), None)
    dates = payload.get("Dates") or []
    if not close or len(close.get("Values") or []) != len(dates):
        return pd.Series(dtype=float), el.get("Currency")
    return _clean(pd.Series(close["Values"], index=pd.to_datetime(dates))), el.get("Currency")


def ft_lookup(isin):
    return parse_ft_search(_get_json(FT_SEARCH.format(isin=isin)), isin)


def ft_history(xid, days):
    body = {"days": int(days), "dataPeriod": "Day", "dataInterval": 1, "realtime": False,
            "timeServiceFormat": "JSON", "returnDateType": "ISO8601",
            "elements": [{"Type": "price", "Symbol": str(xid)}]}
    s, ccy, err = pd.Series(dtype=float), None, None
    for n in range(3):          # FT sometimes answers without Elements, or a transient HTTP 400
        try:
            s, ccy = parse_ft_series(_post_json(FT_SERIES, body))
            err = None
        except SourceError as e:
            err = e
        if err is None and not s.empty:
            break
        time.sleep(3 * (n + 1))
    if err is not None:
        raise err
    return s, ccy


# ── BlackRock (official, Americas-offshore public route) ────────────────────
def parse_blackrock_screener(payload):
    out = {}
    for v in (payload or {}).values():
        if isinstance(v, dict) and v.get("isin") and v.get("portfolioId"):
            out[v["isin"]] = str(v["portfolioId"])
    return out


_SS = "{urn:schemas-microsoft-com:office:spreadsheet}"


def _ssml_sheets(xml_bytes):
    txt = xml_bytes.decode("utf-8", "ignore").replace("&nbsp;", " ")
    txt = re.sub(r"&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)", "&amp;", txt)
    txt = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", txt)
    root = ET.fromstring(txt.encode("utf-8"))
    sheets = {}
    for ws in root.iter(_SS + "Worksheet"):
        rows = []
        for r in ws.iter(_SS + "Row"):
            rows.append([(c.find(_SS + "Data").text if c.find(_SS + "Data") is not None else "") or ""
                         for c in r.iter(_SS + "Cell")])
        sheets[ws.get(_SS + "Name")] = rows
    return sheets


def parse_blackrock_nav(xml_bytes):
    try:
        rows = _ssml_sheets(xml_bytes).get("Historical NAVs") or []
    except ET.ParseError:
        raise SourceError("BlackRock fund file is not valid SpreadsheetML")
    dates, vals = [], []
    for r in rows:
        if len(r) >= 2 and re.fullmatch(r"\d{2}-[A-Za-z]{3}-\d{2}", r[0].strip()):
            dates.append(pd.to_datetime(r[0].strip(), format="%d-%b-%y"))
            vals.append(r[1].replace(",", ""))
    return _clean(pd.Series(vals, index=dates))


def blackrock_pid_map():
    return parse_blackrock_screener(_get_json(BR_SCREENER))


def blackrock_history(pid):
    r = _get(BR_FUND_FILE.format(pid=pid), timeout=120)
    if not r.content.startswith(b"<?xml"):
        raise SourceError("BlackRock fund file missing (not XML)")
    return parse_blackrock_nav(r.content)


# ── Yahoo ───────────────────────────────────────────────────────────────────
def yahoo_history(symbol, start):
    import yfinance as yf
    try:
        h = yf.Ticker(symbol).history(start=start, auto_adjust=False)
    except Exception as e:
        raise SourceError(f"Yahoo {type(e).__name__}")
    if h is None or h.empty or "Close" not in h:
        return pd.Series(dtype=float)
    return _clean(h["Close"])


# ── DSP Global Equity (GIFT City) ──────────────────────────────────────────
def parse_dsp(payload, code=DSP_CODE):
    """Latest Regular / Class A NAV (date, nav) or None."""
    stack = [payload]
    while stack:
        o = stack.pop()
        if isinstance(o, dict):
            if o.get("code") == code and isinstance(o.get("plans"), list):
                for plan in o["plans"]:
                    if plan.get("code") == "REG":
                        for sc in plan.get("share_class") or []:
                            if sc.get("code") == "A" and sc.get("nav_redemption") and sc.get("nav_date"):
                                return pd.Timestamp(sc["nav_date"]), float(sc["nav_redemption"])
                return None
            stack.extend(o.values())
        elif isinstance(o, list):
            stack.extend(o)
    return None


def dsp_latest():
    return parse_dsp(_get_json(DSP_PRODUCTS))
