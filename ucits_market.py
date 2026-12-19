"""Market data for the UCITS pages: compare indices, SPY (risk benchmark), the US 3-month T-bill (^IRX)
and GBP/USD (fund-size conversion). Yahoo closing prices (auto_adjust=False "Close"), the same price
basis the ETF engine uses. A cache (kept in the private bucket) means a bad Yahoo morning never
shrinks history."""
import time

import pandas as pd

INDICES = [
    {"code": "SPY", "symbol": "SPY", "label": "S&P 500", "group": "main"},
    {"code": "NDX", "symbol": "^NDX", "label": "Nasdaq-100", "group": "main"},
    {"code": "NIFTY50", "symbol": "^NSEI", "label": "Nifty 50", "group": "main"},
    {"code": "NIFTY500", "symbol": "^CRSLDX", "label": "Nifty 500", "group": "main"},
    {"code": "DJI", "symbol": "^DJI", "label": "Dow Jones", "group": "other"},
    {"code": "FTSE100", "symbol": "^FTSE", "label": "FTSE 100", "group": "other"},
    {"code": "RUT", "symbol": "^RUT", "label": "Russell 2000", "group": "other"},
    {"code": "SSE", "symbol": "000001.SS", "label": "Shanghai Composite", "group": "other"},
    {"code": "SENSEX", "symbol": "^BSESN", "label": "Sensex", "group": "other"},
    {"code": "DAX", "symbol": "^GDAXI", "label": "DAX", "group": "other"},
    {"code": "CAC40", "symbol": "^FCHI", "label": "CAC 40", "group": "other"},
    {"code": "ESTX50", "symbol": "^STOXX50E", "label": "Euro Stoxx 50", "group": "other"},
    {"code": "N225", "symbol": "^N225", "label": "Nikkei 225", "group": "other"},
    {"code": "HSI", "symbol": "^HSI", "label": "Hang Seng", "group": "other"},
    {"code": "KOSPI", "symbol": "^KS11", "label": "KOSPI", "group": "other"},
    {"code": "TWII", "symbol": "^TWII", "label": "Taiwan Weighted", "group": "other"},
    {"code": "ASX200", "symbol": "^AXJO", "label": "ASX 200", "group": "other"},
    {"code": "BVSP", "symbol": "^BVSP", "label": "Bovespa", "group": "other"},
    {"code": "URTH", "symbol": "URTH", "label": "MSCI World (URTH)", "group": "other"},
    {"code": "EEM", "symbol": "EEM", "label": "MSCI EM (EEM)", "group": "other"},
    {"code": "ACWI", "symbol": "ACWI", "label": "MSCI ACWI (ACWI)", "group": "other"},
    {"code": "AGG", "symbol": "AGG", "label": "US Aggregate Bond (AGG)", "group": "other"},
    {"code": "GOLD", "symbol": "GLD", "label": "Gold (GLD)", "group": "other"},
]
FX_SYMBOL = "GBPUSD=X"
RF_SYMBOL = "^IRX"


def _yahoo_download(symbols):
    import yfinance as yf
    raw = yf.download(symbols, period="max", interval="1d", auto_adjust=False,
                      progress=False, threads=True, group_by="column")
    close = raw["Close"]
    if isinstance(close, pd.Series):                      # single symbol
        close = close.to_frame(symbols[0])
    return {c: close[c] for c in close.columns}


def download_closes(symbols, downloader=None, before=None):
    """{symbol: daily close} for every symbol Yahoo returned with data; failures are simply absent.
    Rows dated on/after `before` (the run date) are dropped: a market open at run time (e.g. Nifty at
    09:53 IST) would otherwise give an intraday price — same idea as data_engine's end=YESTERDAY."""
    try:
        raw = (downloader or _yahoo_download)(list(symbols))
    except Exception:
        return {}
    out = {}
    for sym in symbols:
        s = raw.get(sym)
        if s is None:
            continue
        s = pd.Series(s, dtype=float).dropna()
        if s.empty:
            continue
        s.index = pd.DatetimeIndex(s.index).tz_localize(None).normalize() if getattr(s.index, "tz", None) \
            else pd.DatetimeIndex(s.index).normalize()
        s = s[~s.index.duplicated(keep="last")].sort_index()
        if before is not None:
            s = s[s.index < pd.Timestamp(before).normalize()]
        if s.empty:
            continue
        s.index.freq = None
        out[sym] = s
    return out


def merge_cache(cached, fresh):
    """Union of dates; fresh values win on overlap; cached dates are never dropped."""
    out = {}
    for sym in set(cached) | set(fresh):
        c, f = cached.get(sym), fresh.get(sym)
        if c is None or c.empty:
            m = f
        elif f is None or f.empty:
            m = c
        else:
            m = f.combine_first(c)
        m = m.sort_index()
        m.index.freq = None
        out[sym] = m
    return {k: out[k] for k in sorted(out)}


def cache_to_frame(d):
    frames = [pd.DataFrame({"symbol": sym, "date": s.index, "close": s.values}) for sym, s in d.items() if len(s)]
    if not frames:
        return pd.DataFrame(columns=["symbol", "date", "close"])
    return pd.concat(frames, ignore_index=True)


def cache_from_frame(df):
    out = {}
    if df is None or df.empty:
        return out
    for sym, g in df.groupby("symbol", sort=False):
        s = pd.Series(g["close"].astype(float).values, index=pd.DatetimeIndex(g["date"]).normalize())
        s = s[~s.index.duplicated(keep="last")].sort_index()
        s.index.freq = None
        out[sym] = s
    return out


def _irx_level():
    import yfinance as yf
    return float(yf.Ticker(RF_SYMBOL).history(period="5d")["Close"].dropna().iloc[-1])


def fetch_risk_free_rate(previous, fetcher=None, sleep=time.sleep):
    """US 3-month T-bill as an annual decimal — same rule as etf_analytics_engine.fetch_risk_free_rate
    (^IRX last close / 100, 3 attempts), falling back to the previously published value."""
    for attempt in range(3):
        try:
            return round((fetcher or _irx_level)() / 100, 5), "live"
        except Exception:
            if attempt < 2:
                sleep(2 * (attempt + 1))
    if previous is not None:
        return previous, "previous"
    return None, "none"


def gbp_to_usd(amount_gbp, asof, fx):
    """GBP amount × GBP/USD close on or before `asof`; None if anything is missing."""
    if amount_gbp is None or not asof or fx is None or fx.empty:
        return None
    rate = fx.asof(pd.Timestamp(asof))
    if rate is None or pd.isna(rate):
        return None
    return float(amount_gbp) * float(rate)
