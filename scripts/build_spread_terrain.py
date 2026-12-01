"""Downsample open elevation and USGS land-cover data near archived fire perimeters."""
import base64
import gzip
import io
import math
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import lru_cache
from threading import Lock
from urllib.parse import urlencode
import sys

import numpy as np
from PIL import Image

from build_archive import ARCHIVE, get, write
from build_satellite_perimeters import mapped_footprints

ELEVATION = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium"
ZOOM = 9
tile_lock = Lock()
LAND_COVER = "https://www.mrlc.gov/geoserver/mrlc_Land-Cover-Native_conus_year_data/wms"
SIZE = 250
# RGB values from the Annual NLCD service palette. Water, ice/snow and barren terrain.
COVER = {(70, 107, 159): 11, (209, 222, 248): 12, (179, 172, 159): 31}


def image(url, params, cache_name):
    data = get(url + "?" + urlencode(params), cache_name, timeout=60)
    try:
        loaded = Image.open(io.BytesIO(data))
        loaded.load()
        if loaded.size != (SIZE, SIZE):
            raise ValueError(f"Unexpected grid size: {loaded.size} for {cache_name}")
        return loaded
    except (OSError, ValueError):
        # GeoServer sometimes responds to a transient error with a 200 XML report.
        (ARCHIVE / cache_name).unlink(missing_ok=True)
        raise


@lru_cache(maxsize=200)
def elevation_tile(x, y):
    data = get(f"{ELEVATION}/{ZOOM}/{x}/{y}.png", f"terrarium-{ZOOM}-{x}-{y}.png", timeout=12)
    channels = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"), dtype=np.float32)
    return channels[:, :, 0] * 256 + channels[:, :, 1] + channels[:, :, 2] / 256 - 32768


def elevations(lat, lon):
    world = 256 * 2**ZOOM
    midpoints = (np.arange(SIZE) + .5) / SIZE
    gx = np.floor((lon + midpoints + 180) / 360 * world).astype(int)
    gy = np.floor((.5 - np.arcsinh(np.tan(np.deg2rad(lat + 1 - midpoints))) / (2 * np.pi)) * world).astype(int)
    values = np.empty((SIZE, SIZE), dtype=np.float32)
    for x in np.unique(gx // 256):
        columns = np.flatnonzero(gx // 256 == x)
        for y in np.unique(gy // 256):
            rows = np.flatnonzero(gy // 256 == y)
            # Serialize cache fills so overlapping degree cells share downloaded tiles.
            with tile_lock:
                raster = elevation_tile(x, y)
            values[np.ix_(rows, columns)] = raster[np.ix_(gy[rows] % 256, gx[columns] % 256)]
    return values


def tile(key):
    lat, lon = key
    bbox = f"{lon},{lat},{lon + 1},{lat + 1}"
    stem = f"spread-250-{lat}-{lon}"
    land = image(LAND_COVER, dict(service="WMS", version="1.1.1", request="GetMap",
                 srs="EPSG:4326", bbox=bbox, width=SIZE, height=SIZE, format="image/png",
                 transparent="true", time="2025-01-01", styles="",
                 layers="Land-Cover-Native_conus_year_data"), stem + "-land.png")
    values = elevations(lat, lon)
    elevation = np.where(np.isfinite(values) & (abs(values) <= 9000), np.rint(values), -32768).astype("<i2")
    rgba = np.asarray(land.convert("RGBA"))
    cover = np.where(rgba[:, :, 3] > 0, 1, 0).astype("u1")
    for rgb, code in COVER.items():
        cover[np.all(rgba[:, :, :3] == rgb, axis=-1) & (cover > 0)] = code
    packed = gzip.compress(elevation.tobytes() + cover.tobytes(), mtime=0)
    return f"{lat}:{lon}", base64.b64encode(packed).decode("ascii")


def collect(scope="pnw"):
    tiles = set()
    for _, geom in mapped_footprints(scope):
        # The footprint can extend five miles from its dated perimeter.
        west, south, east, north = geom.bounds
        for lat in range(math.floor(south - .14), math.ceil(north + .14)):
            for lon in range(math.floor(west - .14), math.ceil(east + .14)):
                tiles.add((lat, lon))
    print(f"Collecting {len(tiles)} tiles", flush=True)
    output = {}
    missing = set(tiles)
    for workers_count in [6, 3]:
        with ThreadPoolExecutor(max_workers=workers_count) as workers:
            work = {workers.submit(tile, key): key for key in sorted(missing)}
            for pending in as_completed(work):
                try:
                    key, encoded = pending.result()
                except (OSError, ValueError) as error:
                    print(f"Terrain tile {work[pending]}: {error}", file=sys.stderr, flush=True)
                else:
                    output[key] = encoded
                    missing.remove(work[pending])
        if not missing:
            break
    if not output:
        raise RuntimeError("No terrain grids are available")
    write("spread-terrain.json" if scope == "pnw" else f"{scope}-spread-terrain.json",
          dict(size=SIZE, tiles=dict(sorted(output.items()))))
    print(f"Saved Mapzen elevation and 2025 Annual NLCD grids for {len(output)} tiles, {len(missing)} unavailable")


if __name__ == "__main__":
    collect()
