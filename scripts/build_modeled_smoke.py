"""Reproject six-hour NOAA HRRR near-surface smoke analyses for the replay."""
import base64
import datetime as dt
import io
import sys
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from numcodecs import Blosc
from PIL import Image
from pyproj import Transformer

from build_archive import AFTER_END, START, get, write

ARCHIVE_URL = "https://hrrrzarr.s3.amazonaws.com/sfc"
VARIABLE = "8m_above_ground/MASSDEN"
HRRR_PROJECTION = "+proj=lcc +lat_0=38.5 +lat_1=38.5 +lat_2=38.5 +lon_0=-97.5 +R=6371229"
BOUNDS = [-125, 41.7, -110.8, 49.4]
WIDTH, HEIGHT = 256, 200
CHUNK = 150


def prefix(when):
    day, hour = when.strftime("%Y%m%d"), when.strftime("%H")
    return f"{ARCHIVE_URL}/{day}/{day}_{hour}z_anl.zarr/{VARIABLE}"


def unpack(url, name):
    return np.frombuffer(Blosc().decode(get(url, name, timeout=16)), dtype="<f8")


def prepare_grid(bounds):
    example = prefix(dt.datetime(2026, 8, 4, 21, tzinfo=dt.UTC))
    x_coords, y_coords = [unpack(f"{example}/projection_{axis}_coordinate/0", f"hrrr-{axis}.zarr")
                          for axis in ("x", "y")]
    w, s, e, n = bounds
    mercator = Transformer.from_crs(4326, 3857, always_xy=True)
    inverse = Transformer.from_crs(3857, HRRR_PROJECTION, always_xy=True)
    left, bottom = mercator.transform(w, s)
    right, top = mercator.transform(e, n)
    x, y = np.meshgrid(left + (np.arange(WIDTH) + .5) * (right - left) / WIDTH,
                       top - (np.arange(HEIGHT) + .5) * (top - bottom) / HEIGHT)
    hx, hy = inverse.transform(x, y)
    ix = np.clip(np.rint((hx - x_coords[0]) / 3000).astype(int), 0, len(x_coords) - 1)
    iy = np.clip(np.rint((hy - y_coords[0]) / 3000).astype(int), 0, len(y_coords) - 1)
    chunks = []
    for cy, cx in np.unique(np.stack((iy.ravel() // CHUNK, ix.ravel() // CHUNK), axis=1), axis=0):
        mask = (iy // CHUNK == cy) & (ix // CHUNK == cx)
        chunks.append((f"{cy}.{cx}", mask, iy[mask] % CHUNK, ix[mask] % CHUNK))
    return chunks


def collect_snapshot(when, chunks):
    stamp = when.strftime("%Y%m%d-%H")
    values = np.zeros((HEIGHT, WIDTH), dtype=np.float64)
    try:
        for key, mask, iy, ix in chunks:
            url = f"{prefix(when)}/{VARIABLE}/{key}"
            field = unpack(url, f"hrrr-smoke-{stamp}-{key}.zarr").reshape(CHUNK, CHUNK)
            values[mask] = field[iy, ix] * 1e9  # kg/m³ to µg/m³
    except (OSError, ValueError, RuntimeError) as error:
        print(f"HRRR smoke {stamp}: {error}", file=sys.stderr, flush=True)
        return None
    density = np.clip(np.nan_to_num(values, nan=0), 0, 200)
    # Fade in low concentrations while retaining visible gradients in dense smoke.
    opacity = np.where(density >= 3, 134 * np.log1p(np.maximum(0, density - 2)) / np.log1p(198), 0).astype("uint8")
    if not opacity.any():
        return int(when.timestamp()), ""
    rgba = np.empty((HEIGHT, WIDTH, 4), dtype="uint8")
    rgba[:, :, :3] = (108, 101, 116)
    rgba[:, :, 3] = opacity
    out = io.BytesIO()
    Image.fromarray(rgba).save(out, format="PNG", optimize=True)
    return int(when.timestamp()), base64.b64encode(out.getvalue()).decode("ascii")


def collect(scope="pnw", bounds=BOUNDS):
    chunks = prepare_grid(bounds)
    first = dt.datetime.combine(START, dt.time(), dt.UTC)
    stop = dt.datetime.combine(dt.date.fromisoformat(AFTER_END), dt.time(6), dt.UTC)
    periods = (stop - first) // dt.timedelta(hours=6)
    stamps = [first + dt.timedelta(hours=6 * i) for i in range(periods)]
    with ThreadPoolExecutor(max_workers=16) as pool:
        rows = {when: pool.submit(collect_snapshot, when, chunks) for when in stamps}
        for month in sorted({when.month for when in stamps}):
            output = [row for when, result in rows.items() if when.month == month and (row := result.result())]
            if not output:
                continue
            write(f"{scope}-modeled-smoke-{month:02d}.json", dict(bounds=bounds, snapshots=output))
            print(f"HRRR smoke month {month:02d}: {len(output)} analyses", flush=True)


if __name__ == "__main__":
    collect()
