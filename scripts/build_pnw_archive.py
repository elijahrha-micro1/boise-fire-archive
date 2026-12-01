"""Archive public fire and weather coverage for Idaho, Oregon, and Washington."""

import concurrent.futures
import io
import sys
import zipfile

import shapefile
from shapely import make_valid, prepare, union_all
from shapely.geometry import shape

from build_archive import (AFTER_END, DAYS, INCIDENT, PERIMETER, assemble_fires, feature, features,
                           get, match_report, noaa, report, report_index, write)
from build_fire_layers import census_places, station_weather

STATES_URL = "https://www2.census.gov/geo/tiger/GENZ2025/shp/cb_2025_us_state_500k.zip"
STATIONS = {
    "BOI": "Boise Air Terminal", "MUO": "Mountain Home AFB", "PDX": "Portland International",
    "RDM": "Redmond Roberts Field", "EUG": "Eugene Mahlon Sweet", "MFR": "Medford Rogue Valley",
    "PDT": "Pendleton Eastern Oregon", "BKE": "Baker City", "LMT": "Klamath Falls",
    "MYL": "McCall", "LWS": "Lewiston", "COE": "Coeur d’Alene", "PIH": "Pocatello",
    "TWF": "Twin Falls", "IDA": "Idaho Falls", "SUN": "Friedman Memorial", "BYI": "Burley",
    "SEA": "Seattle–Tacoma International", "OLM": "Olympia Regional", "CLM": "Port Angeles",
    "BLI": "Bellingham International", "GEG": "Spokane International", "YKM": "Yakima Air Terminal",
    "EAT": "Wenatchee Pangborn Memorial", "PSC": "Tri-Cities Airport", "OMK": "Omak Airport",
    "ALW": "Walla Walla Regional", "HQM": "Hoquiam Bowerman",
}


def state_bounds(include_land_area=False, codes=("ID", "OR", "WA")):
    data = get(STATES_URL, "us-states-2025-500k.zip")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        def part(ext):
            return io.BytesIO(archive.read(next(name for name in archive.namelist() if name.endswith(ext))))
        with shapefile.Reader(shp=part(".shp"), shx=part(".shx"), dbf=part(".dbf"), encoding="cp1252") as rows:
            states = [(row.record["NAME"], make_valid(shape(row.shape.__geo_interface__)), row.record["ALAND"])
                      for row in rows.iterShapeRecords() if row.record["STUSPS"] in codes]
    states.sort(key=lambda row: row[0])
    region = union_all([geometry for _, geometry, _ in states])
    prepare(region)
    return (states if include_land_area else [(name, geom) for name, geom, _ in states]), region


def collect(scope="pnw", codes=("ID", "OR", "WA"), stations_by_code=STATIONS):
    states, region = state_bounds(codes=codes)
    stem = scope + "-" + "-".join(code.lower() for code in codes)
    fires, perimeters = assemble_fires(region, stem=stem + "-")
    print("Fire records:", len(fires), "dated perimeter versions:", len(perimeters), flush=True)
    reports, report_days = [], []
    points = {day: [] for day in DAYS}
    smokes = {day: features([]) for day in DAYS}
    hms_days, smoke_days = [], []
    with concurrent.futures.ThreadPoolExecutor(max_workers=9) as pool:
        work = {pool.submit(report, item): "report" for item in report_index().items()}
        work.update({pool.submit(noaa, day, region, True): "hms" for day in DAYS + [AFTER_END]})
        stations = pool.submit(station_weather, stations_by_code, "pnw-metars-id-or-wa" if scope == "pnw" else stem + "-metars")
        places = pool.submit(census_places, region, codes)
        for future in concurrent.futures.as_completed(work):
            try:
                if work[future] == "report":
                    day, rows = future.result()
                    report_days.append(day)
                    for row in rows:
                        if key := match_report(row, fires):
                            reports.append(dict(row, id=key))
                else:
                    day, found, smoke, points_ok, smoke_ok = future.result()
                    if points_ok:
                        hms_days.append(day)
                    if day in DAYS and smoke_ok:
                        smoke_days.append(day)
                        smokes[day] = features(smoke)
                    for point in found:
                        points[point[2][:10]].append(point)
            except Exception as error:
                print(work[future], error, file=sys.stderr)
        weather = stations.result()
        towns = places.result()
    incidents = sorted(fires.values(), key=lambda f: (f["discovery"], f["name"]))
    point_count = sum(map(len, points.values()))
    for month in sorted({day[5:7] for day in DAYS}):
        month_days = [day for day in DAYS if day[5:7] == month]
        write(scope + "-hms-" + month + ".json",
              dict(hotspots={day: sorted(points[day], key=lambda row: row[2]) for day in month_days},
                   smoke={day: smokes[day] for day in month_days}))
    write(scope + ".json", dict(
        region=features([feature(geometry.simplify(.005, preserve_topology=True), dict(name=name))
                         for name, geometry in states]),
        coverage=dict(incidents=len(incidents), starts=sum(f["startInWindow"] for f in incidents),
                      footprints=len({p["properties"]["id"] for p in perimeters}),
                      perimeterVersions=len(perimeters), reportDates=sorted(report_days),
                      matchedReports=len(reports), smokeArchiveDates=sorted(smoke_days),
                      hotspotArchiveDates=sorted(hms_days), hotspots=point_count,
                      sources=dict(incidents=INCIDENT, perimeters=PERIMETER, states=STATES_URL)),
        incidents=incidents, perimeters=features(perimeters),
        reports=sorted(reports, key=lambda r: (r["day"], r["id"])),
        stations=weather, places=towns,
    ))
    print("Regional snapshot:", point_count, "heat cells,", len(weather), "stations,", len(towns), "places.", flush=True)


if __name__ == "__main__":
    collect()
