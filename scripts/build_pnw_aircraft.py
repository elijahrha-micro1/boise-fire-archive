"""Archive regional firefighting-related ADS-B tracks in week-long bundles."""

import concurrent.futures
import datetime as dt

from build_aircraft import collect
from build_archive import DAYS, write
from build_pnw_archive import state_bounds


def run(region, interval):
    first, last = interval
    result = collect(region, first, last, f"pnw-aircraft-id-or-wa-{first}-{last}.json")
    write(f"pnw-air-{first}.json", result)
    numbers = result["coverage"]
    print(first, numbers["observations"], "positions,", numbers["aircraft"], "airframes.", flush=True)
    return result["coverage"]


if __name__ == "__main__":
    _, region = state_bounds()
    dates = DAYS[::7] + [(dt.date.fromisoformat(DAYS[-1]) + dt.timedelta(days=1)).isoformat()]
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as workers:
        rows = list(workers.map(lambda dates: run(region, dates), zip(dates, dates[1:])))
    print("Total:", sum(row["observations"] for row in rows), "observations.")
