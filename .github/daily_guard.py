"""Decide whether today's daily update still needs to run.

The daily job is scheduled several times a day because GitHub often starts
scheduled jobs hours late (or skips them). The first run that starts does the
work; later runs call this script, see the data was already refreshed today
(UTC), and stop within seconds.

The engine caps prices at the previous UTC day, so one successful run per UTC
day already gives the newest possible data. If anything here fails, we RUN
(an extra update is harmless; a missed one is not).

Writes `run=true` or `run=false` to $GITHUB_OUTPUT. Standard library only.
"""
import json
import os
import sys
import urllib.request
from datetime import datetime, timezone


def decide():
    if os.environ.get("EVENT_NAME") == "workflow_dispatch":
        return True, "manual run - always update"
    base = (os.environ.get("SUPABASE_URL") or "").rstrip("/")
    bucket = os.environ.get("SUPABASE_SITE_BUCKET") or "site-data"
    if not base:
        return True, "no Supabase address available - updating to be safe"
    url = f"{base}/storage/v1/object/public/{bucket}/dashboard.json"
    try:
        req = urllib.request.Request(url, headers={"Cache-Control": "no-cache"})
        with urllib.request.urlopen(req, timeout=30) as r:
            last = json.load(r).get("last_updated", "")
    except Exception as e:  # network / parse problem -> update anyway
        return True, f"could not read the published data ({type(e).__name__}) - updating to be safe"
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if last[:10] == today:
        return False, f"already updated today ({last} UTC) - nothing to do"
    return True, f"last update was {last or 'unknown'} - updating now"


if __name__ == "__main__":
    run, why = decide()
    print(why)
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            f.write(f"run={'true' if run else 'false'}\n")
    sys.exit(0)
