"""Pure merge / validation rules for UCITS NAV histories (no network, no I/O).

Series convention: float values on a sorted, unique, normalized DatetimeIndex.
"""
import pandas as pd

OVERLAP_TOL = 0.002      # relative difference treated as "same NAV" on dates already stored
BIG_MOVE = 0.15          # |1-day change| that gets flagged
BIG_MOVE_WINDOW_DAYS = 20  # only newly added NAVs in the latest 20 days are checked (not decades of backfill)


def merge_fund(stored, fetched, launch_date, currency, expected_ccy="USD"):
    """Merge fetched into stored. Never deletes stored dates or changes stored values.

    Returns (merged, flags) with flags from: currency_mismatch, overlap_mismatch,
    pre_launch_trimmed, no_new_data, big_move. currency=None means "unknown, accept".
    """
    stored = stored if stored is not None else pd.Series(dtype=float)
    if currency is not None and currency != expected_ccy:
        return stored, ["currency_mismatch"]
    flags = []
    fetched = fetched if fetched is not None else pd.Series(dtype=float)
    if launch_date and len(fetched):
        cut = pd.Timestamp(launch_date)
        if fetched.index[0] < cut:
            fetched = fetched[fetched.index >= cut]
            flags.append("pre_launch_trimmed")
    common = fetched.index.intersection(stored.index)
    if len(common):
        rel = (fetched[common] / stored[common] - 1).abs()
        if (rel > OVERLAP_TOL).any():
            flags.append("overlap_mismatch")
    new = fetched[~fetched.index.isin(stored.index)]
    if new.empty:
        return stored, flags + ["no_new_data"]
    merged = pd.concat([stored, new]).sort_index().astype(float)
    recent = new.index[new.index > merged.index[-1] - pd.Timedelta(days=BIG_MOVE_WINDOW_DAYS)]
    chg = merged.pct_change().loc[recent].abs()
    if (chg > BIG_MOVE).any():
        flags.append("big_move")
    return merged, flags


def is_stale(series, run_date, bdays=5):
    """True when the latest NAV is more than `bdays` business days before run_date (or no data)."""
    if series is None or series.empty:
        return True
    return series.index[-1] < pd.Timestamp(run_date).normalize() - pd.offsets.BDay(bdays)


def to_long(histories, sources):
    frames = [pd.DataFrame({"isin": isin, "date": s.index, "nav": s.values, "source": sources.get(isin, "")})
              for isin, s in histories.items() if s is not None and len(s)]
    if not frames:
        return pd.DataFrame(columns=["isin", "date", "nav", "source"])
    return pd.concat(frames, ignore_index=True)[["isin", "date", "nav", "source"]]


def from_long(df):
    out = {}
    if df is None or df.empty:
        return out
    for isin, g in df.groupby("isin", sort=False):
        s = pd.Series(g["nav"].astype(float).values, index=pd.DatetimeIndex(g["date"]).normalize())
        s = s[~s.index.duplicated(keep="last")].sort_index()
        s.index.freq = None
        out[isin] = s
    return out


def cross_check(a, b, tol=0.005):
    """Relative difference of b vs a on their latest common date; None if no common date."""
    if a is None or b is None or a.empty or b.empty:
        return None
    common = a.index.intersection(b.index)
    if not len(common):
        return None
    d = common.max()
    return abs(float(b[d]) / float(a[d]) - 1)
