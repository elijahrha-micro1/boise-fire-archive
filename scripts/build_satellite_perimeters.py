"""Backfill satellite-estimated outlines for the replay from NASA FEDS."""
import datetime as dt
import json
from collections import defaultdict
from urllib.parse import urlencode

from shapely import STRtree, make_valid
from shapely.geometry import shape

from build_archive import AFTER_END, OUT, REGION, START, data_names, feature, get, polygon_only, read, write
from build_pnw_archive import state_bounds

FEDS = ("https://gis.earthdata.nasa.gov/portal/rest/services/FireTracking/"
        "Fire_Events_Data_Suite_Fire_Perimeters_nrt/MapServer/0/query")
DAY = 86400


def observed_time(text):
    stamp = dt.datetime.fromisoformat(text)
    return int((stamp if stamp.tzinfo else stamp.replace(tzinfo=dt.UTC)).timestamp())


def satellite_geometry(row):
    multi = row["type"] == "MultiPolygon"
    polygons = row["coordinates"] if multi else [row["coordinates"]]
    rings = [[ring for ring in part if len(set(map(tuple, ring))) >= 3]
             for part in polygons if part and len(set(map(tuple, part[0]))) >= 3]
    return make_valid(shape(dict(type="MultiPolygon", coordinates=rings)))


def satellite_rows(region, scope):
    begin = START - dt.timedelta(days=1)
    end = dt.date.fromisoformat(AFTER_END) + dt.timedelta(days=1)
    while begin < end:
        stop = min(end, begin + dt.timedelta(days=7))
        params = dict(
            where=f"t >= TIMESTAMP '{begin} 00:00:00' AND t < TIMESTAMP '{stop} 00:00:00'",
            geometry=",".join(map(str, region.bounds)), geometryType="esriGeometryEnvelope",
            inSR=4326, outSR=4326, geometryPrecision=5, orderByFields="t,primarykey",
            outFields="t,fireid,n_newpixels,primarykey,low_confidence_grouping",
            returnGeometry="true", resultRecordCount=1000, f="geojson",
        )
        offset = 0
        while True:
            params["resultOffset"] = offset
            query = FEDS + "?" + urlencode(params)
            response = json.loads(get(query, f"nasa-feds-v2-{scope + '-' if scope != 'pnw' else ''}{begin}-{stop}-{offset}.geojson", timeout=60))
            if "features" not in response:
                raise ValueError(response.get("error", response))
            batch = response["features"]
            yield from batch
            if not response.get("properties", {}).get("exceededTransferLimit"):
                break
            if not batch:
                raise ValueError("NASA FEDS pagination ended unexpectedly")
            offset += len(batch)
        begin = stop


def mapped_footprints(scope="pnw"):
    data = read(f"{scope}.json")
    for row in data["perimeters"]["features"]:
        time = row["properties"]["capturedAt"]
        if time:
            yield observed_time(time), make_valid(shape(row["geometry"]))
    if scope == "pnw":
        sources = ["archive.json", "regional-infrared.json", *
                   data_names("oregon-infrared.json"), *
                   sorted(path.name for path in OUT.glob("washington-*.json") if "supplement" in path.name or "infrared" in path.name)]
    else:
        sources = data_names(f"{scope}-infrared-*.json")
    for name in sources:
        rows = read(name)
        for row in rows["infrared"] if isinstance(rows, dict) else rows:
            yield observed_time(row["validFrom"]), make_valid(shape(row["perimeter"]["geometry"]))


def collect(scope="pnw", codes=("ID", "OR", "WA")):
    _, region = state_bounds(codes=codes)
    source_times, footprints = zip(*mapped_footprints(scope))
    official = STRtree(footprints)
    events = defaultdict(dict)
    for row in satellite_rows(region, scope):
        prop = row["properties"]
        if not row["geometry"] or not prop["n_newpixels"] or prop["low_confidence_grouping"]:
            continue
        # Use the later timestamp when the feed's key disagrees with its date field.
        when = max(prop["t"] // 1000, observed_time(prop["primarykey"].rsplit("|", 1)[-1]))
        geom = polygon_only(satellite_geometry(row["geometry"]).intersection(region))
        if geom.is_empty or not geom.area:
            continue
        key = prop["primarykey"].rsplit("|", 1)[0]
        previous = events[key].get(when)
        if previous is None or prop["n_newpixels"] > previous[0]:
            events[key][when] = prop["n_newpixels"], geom
    archive = []
    for key, snapshots in events.items():
        times = sorted(snapshots)
        for i, start in enumerate(times):
            pixels, geom = snapshots[start]
            end = min(start + DAY, times[i + 1] if i + 1 < len(times) else start + DAY)
            overlaps = official.query(geom, predicate="intersects")
            for index in overlaps:
                when = source_times[index]
                if when >= end or geom.intersection(footprints[index]).area < .4 * geom.area:
                    continue
                end = min(end, when)
                if end <= start:
                    break
            if end > start:
                outline = feature(geom.simplify(.0005, preserve_topology=True),
                                  dict(cluster=key.rsplit("|", 1)[-1], newPixels=pixels))
                local = polygon_only(geom.intersection(REGION))
                boise = feature(local.simplify(.0005, preserve_topology=True), outline["properties"]) if not local.is_empty else None
                archive.append([start, end, outline, boise])
    archive.sort(key=lambda row: row[0])
    write("satellite-perimeters.json" if scope == "pnw" else f"{scope}-satellite-perimeters.json", archive)
    print(f"NASA FEDS supplementary outlines: {len(archive)} from {len(events)} satellite event IDs")


if __name__ == "__main__":
    collect()
