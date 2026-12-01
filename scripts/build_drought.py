"""Build weekly USDM overlays and measure newly mapped fire acreage by drought class."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, time, timedelta
from io import BytesIO
from zipfile import ZipFile
from zoneinfo import ZoneInfo

import shapefile
from shapely import STRtree, make_valid, union_all
from shapely.geometry import Polygon, box, shape

from build_archive import END, MT, REGION, START, feature, features, get, polygon_only, write
from build_fire_growth import ACRE, EQUAL_AREA, json_geometry, project, read
from build_pnw_archive import state_bounds

SOURCE = "https://droughtmonitor.unl.edu/Data/shapefiles_m/USDM_{}_M.zip"
EASTERN = ZoneInfo("America/New_York")
START_TS = int(datetime.combine(START, time.min, MT).timestamp())


def drought_week(issued, region, bounds, zones):
    # USDM releases the map Thursday at 8:30 ET, with the preceding Tuesday as its data date.
    valid = issued - timedelta(days=2)
    stamp = int(datetime.combine(issued, time(8, 30), EASTERN).timestamp())
    date_code = valid.strftime("%Y%m%d")
    url = SOURCE.format(date_code)
    with ZipFile(BytesIO(get(url, f"usdm-{date_code}.zip"))) as archive:
        def part(extension):
            return BytesIO(archive.read(next(name for name in archive.namelist() if name.endswith(extension))))

        buckets = [[] for _ in range(5)]
        with shapefile.Reader(shp=part(".shp"), shx=part(".shx"), dbf=part(".dbf")) as reader:
            if b"WGS_1984" not in part(".prj").read():
                raise ValueError(f"Unexpected USDM projection for {valid}")
            for row in reader.iterShapeRecords():
                index = row.record["DM"]
                if index in range(5) and bounds.intersects(box(*row.shape.bbox)):
                    cropped = polygon_only(make_valid(shape(row.shape.__geo_interface__)).intersection(bounds))
                    area = project(cropped, EQUAL_AREA).intersection(region)
                    if not area.is_empty:
                        buckets[index].append(area)

    # Highest class takes precedence if source polygons overlap.
    remaining = region
    areas = [Polygon() for _ in range(6)]
    for index in range(4, -1, -1):
        area = polygon_only(make_valid(union_all(buckets[index]).intersection(remaining)))
        areas[index + 1] = area
        remaining = polygon_only(make_valid(remaining.difference(area)))
    areas[0] = remaining
    overlays = []
    for name, zone in zones:
        for level, area in enumerate(areas[1:]):
            display = polygon_only(make_valid(area.intersection(zone).simplify(650)))
            if not display.is_empty:
                overlays.append(feature(shape(json_geometry(display)), {"level": level, "zone": name}))
    return dict(issued=issued.isoformat(), valid=valid.isoformat(), stamp=stamp, url=url,
                zones=features(overlays), boise=[], pnw=[]), areas


def measure(weeks, scope, zones):
    last = 0
    totals = None
    zone_tree = STRtree(zones)
    for stamp, geometry in read(f"{scope}-fire-growth.json")["pieces"]:
        if stamp < START_TS:
            continue
        while last + 1 < len(weeks) and weeks[last + 1][0]["stamp"] <= stamp:
            last += 1
            totals = None
        week, drought_areas = weeks[last]
        if totals is None:
            totals = [0.0] * (6 * len(zones))
        extent = project(shape(geometry), EQUAL_AREA)
        for index in zone_tree.query(extent, predicate="intersects"):
            piece = extent.intersection(zones[index])
            remaining = piece.area
            for level, area in enumerate(drought_areas[1:], 1):
                count = piece.intersection(area).area
                totals[6 * index + level] += count
                remaining -= count
            totals[6 * index] += max(0, remaining)
        week[scope].append([stamp, *[round(area / ACRE, 3) for area in totals]])


def build():
    states, _ = state_bounds()
    zones = [project(geom, EQUAL_AREA) for _, geom in states]
    boise = project(REGION, EQUAL_AREA)
    region = union_all([boise, *zones])
    display_zones = [(name.lower(), zone) for (name, _), zone in zip(states, zones)] + [("boise", boise)]
    bounds = box(-125, 41.8, -110.8, 49.1)
    first = START - timedelta(days=(START.weekday() - 3) % 7)
    dates = [first + timedelta(days=offset) for offset in range(0, (END - first).days + 1, 7)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        weeks = list(pool.map(lambda issued: drought_week(issued, region, bounds, display_zones), dates))
    measure(weeks, "boise", [boise])
    measure(weeks, "pnw", zones)
    # Use relative data paths so the checked-in outputs can be served by the archive's HTTP allowlist.
    write("drought-weeks.json", [{key: value for key, value in week.items() if key != "zones"} for week, _ in weeks])
    for week, _ in weeks:
        write(f"drought-{week['valid']}.json", week["zones"])
    print(f"Built {len(weeks)} weekly maps and {sum(len(w['pnw']) for w, _ in weeks)} regional footprint updates.")


if __name__ == "__main__":
    build()
