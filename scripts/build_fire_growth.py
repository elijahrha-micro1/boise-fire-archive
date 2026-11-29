"""Build cumulative mapped footprints, area counters, and between-survey growth masks."""

import base64
from collections import defaultdict
from datetime import datetime
from io import BytesIO
import json

import numpy as np
from PIL import Image
from pyproj import Transformer
from shapely import STRtree, contains_xy, get_coordinates, get_parts, linestrings, make_valid, points, transform, union_all
from shapely.geometry import Polygon, shape

from build_archive import END, MT, OUT, REGION, polygon_only, write
from build_pnw_archive import state_bounds

EQUAL_AREA = Transformer.from_crs(4326, 5070, always_xy=True).transform
GEOGRAPHIC = Transformer.from_crs(5070, 4326, always_xy=True).transform
GROWTH_GRID = Transformer.from_crs(5070, 3857, always_xy=True).transform
GRID_BOUNDS = Transformer.from_crs(3857, 4326, always_xy=True).transform
ACRE = 4046.8564224
MAX_GAP = 7 * 86400
END_TIME = datetime.combine(END, datetime.max.time(), tzinfo=MT).timestamp()


def project(geom, projection):
    return polygon_only(make_valid(transform(geom, projection, interleaved=False)))


def time(date):
    return int(datetime.fromisoformat(date).timestamp()) if date else None


def observations(data, surveys):
    records = {fire["id"]: fire for fire in data["incidents"]}
    grouped = defaultdict(dict)
    sources = [(item["properties"]["id"], item["properties"]["capturedAt"], item, False)
               for item in data["perimeters"]["features"]]
    sources += [(row["id"], row["validFrom"], row["perimeter"], True) for row in surveys]
    for ident, date, item, infrared in sources:
        fire = records.get(ident)
        measured = time(date)
        if not fire or not measured:
            continue
        stamp = max(measured, time(fire["discoveredAt"]) or measured)
        if stamp > END_TIME or (stamp in grouped[ident] and not infrared):
            continue
        geo = project(shape(item["geometry"]), EQUAL_AREA)
        if not geo.is_empty:
            grouped[ident][stamp] = geo
    return grouped


def growth_mask(previous, expansion):
    estimate = project(expansion, GROWTH_GRID)
    source = project(previous, GROWTH_GRID)
    if estimate.is_empty or source.is_empty:
        return None
    x0, y0, x1, y1 = estimate.bounds
    # Leave an empty pixel around each mask so interpolation stays inside the source outline.
    pixel = max(15, (x1-x0) / 192, (y1-y0) / 192)
    x0 -= pixel
    y1 += pixel
    w = int(np.ceil((x1-x0) / pixel)) + 1
    h = int(np.ceil((y1-y0) / pixel)) + 1
    x1 = x0 + w*pixel
    y0 = y1 - h*pixel
    x, y = np.meshgrid(x0 + (np.arange(w) + .5)*pixel, y1 - (np.arange(h) + .5)*pixel)
    inside = contains_xy(estimate, x, y)
    if not inside.any():
        return None
    edges = []
    for ring in get_parts(source.boundary):
        coords = get_coordinates(ring)
        edges.append(np.stack((coords[:-1], coords[1:]), axis=1))
    index = STRtree(linestrings(np.concatenate(edges)))
    positions = points(x[inside], y[inside])
    nearest, lengths = index.query_nearest(positions, all_matches=False, return_distance=True)
    delta = np.empty(len(positions))
    delta[nearest[0]] = lengths
    arrival = np.zeros((h, w), dtype=np.uint8)
    arrival[inside] = np.clip(1 + np.round(delta / max(delta.max(), 1) * 253), 1, 254).astype(np.uint8)
    image = BytesIO()
    Image.fromarray(arrival, mode="L").save(image, format="PNG", optimize=True)
    west, south = GRID_BOUNDS(x0, y0)
    east, north = GRID_BOUNDS(x1, y1)
    return [[round(south, 7), round(west, 7)], [round(north, 7), round(east, 7)]], base64.b64encode(image.getvalue()).decode("ascii")


def json_geometry(geom):
    geom = project(geom, GEOGRAPHIC)
    # Rounding after the union keeps shared edges consistent between tiles.
    def coords(value):
        return [coords(item) for item in value] if isinstance(value, (tuple, list)) else round(value, 7)
    return {"type": geom.geom_type, "coordinates": coords(geom.__geo_interface__["coordinates"])}


def build(scope, data, surveys, jurisdictions):
    masks, events = [], defaultdict(list)
    bounds = union_all([zone for _, zone, _ in jurisdictions])
    for ident, records in observations(data, surveys).items():
        last = None
        accumulated = Polygon()
        for stamp, current in sorted(records.items()):
            additional = polygon_only(make_valid(current.intersection(bounds).difference(accumulated)))
            if not additional.is_empty:
                events[stamp].append(additional)
                if last and stamp - last[0] <= MAX_GAP and additional.area >= ACRE:
                    mask = growth_mask(last[1], additional)
                    if mask:
                        masks.append([last[0], stamp, ident, *mask])
                accumulated = accumulated.union(additional)
            last = (stamp, current)
    pieces, stats = [], []
    totals = [0.0] * len(jurisdictions)
    timeline = sorted(events.items())
    mapped = [union_all(shapes) for _, shapes in timeline]
    spatial = STRtree(mapped)
    print(scope, len(timeline), "footprint events to measure", flush=True)
    for index, (stamp, _) in enumerate(timeline):
        extent = mapped[index]
        # Only earlier geometry touching this event can affect its incremental area.
        overlap = [mapped[i] for i in spatial.query(extent, predicate="intersects") if i < index]
        new = polygon_only(make_valid(extent.difference(union_all(overlap)))) if overlap else extent
        if new.is_empty:
            continue
        pieces.append([stamp, json_geometry(new)])
        for i, (_, zone, _) in enumerate(jurisdictions):
            totals[i] += new.intersection(zone).area
        stats.append([stamp, *[round(acres / ACRE, 3) for acres in totals]])
    write(scope + "-fire-growth.json", {
        "zones": [[name, area / ACRE] for name, _, area in jurisdictions],
        "pieces": pieces, "growth": sorted(masks), "stats": stats
    })
    print(scope, len(pieces), "footprint changes,", len(masks), "growth intervals,", stats[-1])


def read(name):
    return json.loads((OUT / name).read_text())


if __name__ == "__main__":
    boise = read("archive.json")
    zone = project(REGION, EQUAL_AREA)
    build("boise", boise, boise["infrared"], [("Boise area", zone, zone.area)])
    states, _ = state_bounds(include_land_area=True)
    jurisdictions = [(name, project(geom, EQUAL_AREA), land) for name, geom, land in states]
    regional_ir = ["regional-infrared.json", *(f"washington-{kind}-{month}.json"
                   for kind in ("infrared", "supplement") for month in ("07", "08", "09"))]
    surveys = boise["infrared"] + [row for name in regional_ir if (OUT / name).exists() for row in read(name)]
    build("pnw", read("pnw.json"), surveys, jurisdictions)
