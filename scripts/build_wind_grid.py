"""Archive sampled 10 m winds as hour-major east/north vectors in tenths of mph."""

import array
import base64
import concurrent.futures
import json
import math
import sys
from urllib.parse import urlencode

from build_archive import DAYS, WEATHER, get, write

GRIDS = {
    "boise": (-117.30, 42.80, 0.1375, 0.10, 17, 17),
    "pnw": (-124.95, 41.85, 0.55, 0.35, 27, 22),
    "west": (-125, 32.25, 0.60, 0.40, 37, 34),
    "mtn": (-116, 36.85, 0.55, 0.40, 28, 32),
}
HOURS = len(DAYS) * 24


def fetch_batch(job):
    name, index, coordinates, first, last = job
    lng, lat = zip(*coordinates)
    fields = "wind_speed_10m,wind_direction_10m"
    query = dict(latitude=",".join(str(y) for y in lat), longitude=",".join(str(x) for x in lng),
                 elevation=",".join(["nan"] * len(coordinates)), cell_selection="nearest",
                 start_date=first, end_date=last, hourly=fields,
                 timezone="America/Boise", wind_speed_unit="mph", models="ecmwf_ifs")
    cache = f"wind-grid-v1-{name}-{index}"
    if (first, last) != ("2026-07-01", "2026-08-31"):
        cache += f"-{first}-{last}"
    response = json.loads(get(WEATHER + "?" + urlencode(query), cache + ".json", timeout=65))
    locations = response if isinstance(response, list) else [response]
    if len(locations) != len(coordinates):
        raise ValueError(f"Expected {len(coordinates)} locations in {name} batch {index}")
    for location in locations:
        hours = location["hourly"]
        expected = sum(first <= day <= last for day in DAYS) * 24
        if hours["time"][0] != first + "T00:00" or len(hours["time"]) != expected:
            raise ValueError(f"Time axis is incomplete in {name} batch {index}")
        vectors = []
        for speed, direction in zip(hours["wind_speed_10m"], hours["wind_direction_10m"], strict=True):
            if speed is None or direction is None:
                vectors.append((-32768, -32768))
                continue
            angle = math.radians(direction)
            vectors.append((round(-speed * math.sin(angle) * 10), round(-speed * math.cos(angle) * 10)))
        yield vectors


def build(name):
    west, south, dx, dy, nx, ny = GRIDS[name]
    coords = [(round(west + dx*x, 5), round(south + dy*y, 5)) for y in range(ny) for x in range(nx)]
    batch = 12
    blocks = [(DAYS[0], "2026-08-31"), ("2026-09-01", DAYS[-1])]
    raw = array.array("h")
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        for first, last in blocks:
            jobs = [(name, i, coords[i:i+batch], first, last) for i in range(0, len(coords), batch)]
            locations = [location for chunk in pool.map(lambda job: list(fetch_batch(job)), jobs) for location in chunk]
            raw.extend(component for hour in zip(*locations, strict=True) for vector in hour for component in vector)
    if len(raw) != HOURS * nx * ny * 2:
        raise ValueError(f"Wind grid {name} has incomplete coverage")
    if sys.byteorder != "little":
        raw.byteswap()
    write(name + "-wind.json", dict(west=west, south=south, dx=dx, dy=dy, nx=nx, ny=ny,
                                   hours=HOURS, data=base64.b64encode(raw.tobytes()).decode("ascii")))
    print(name, len(locations), "model locations", HOURS, "hours")


if __name__ == "__main__":
    for grid in ("boise", "pnw"):
        build(grid)
