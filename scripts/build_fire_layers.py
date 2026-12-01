"""Add National Infrared Operations fire surveys and archived weather observations."""
import concurrent.futures
import csv
import datetime as dt
import io
import json
import re
import xml.etree.ElementTree as ET
import zipfile
from urllib.parse import urlencode, urljoin
from zoneinfo import ZoneInfo

import shapefile
from pyproj import CRS, Transformer
from shapely import make_valid, transform, union_all
from shapely.geometry import Point, Polygon, shape

from build_archive import AFTER_END, DAYS, MAPS, MT, OUT, REGION, feature, features, get, polygon_only, write

PRODUCTS = {
    "heatperimeter": "perimeter",
    "intenseheat": "intense",
    "scatteredheat": "scattered",
    "isolatedheat": "isolated",
}
ACRES = Transformer.from_crs(4326, 5070, always_xy=True).transform
STATIONS = {"BOI": "Boise Air Terminal", "MUO": "Mountain Home AFB"}


def directory(url, cache):
    return re.findall(r'href="([^"?]+)"', get(url, cache).decode())


def survey_time(text):
    match = re.search(r"(\d{1,2})/(\d{1,2})/(\d{4})\D{1,15}(\d{1,2}):?(\d{2})\s*(MDT|PDT|UTC|Z)\b",
                      text, re.IGNORECASE)
    if match:
        month, day, year, hour, minute, zone = match.groups()
        zones = {"MDT": MT, "PDT": ZoneInfo("America/Los_Angeles")}
        return dt.datetime(*map(int, [year, month, day, hour, minute]), tzinfo=zones.get(zone.upper(), dt.UTC))
    return None


def read_shapes(data):
    rows = []
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for name in archive.namelist():
            if not name.lower().endswith(".shp"):
                continue
            stem = name[:-4]
            norm = re.sub(r"\W|_", "", stem.lower())
            kind = next((kind for suffix, kind in PRODUCTS.items() if suffix in norm), None)
            if not kind and "aircraft3" in norm:
                kind = next((kind for kind in PRODUCTS.values() if norm.endswith(kind)), None)
            if not kind:
                continue
            with shapefile.Reader(shp=io.BytesIO(archive.read(stem + ".shp")),
                                  shx=io.BytesIO(archive.read(stem + ".shx")),
                                  dbf=io.BytesIO(archive.read(stem + ".dbf")),
                                  encoding="cp1252", encodingErrors="replace") as reader:
                crs = CRS.from_wkt(archive.read(stem + ".prj").decode())
                project = Transformer.from_crs(crs, 4326, always_xy=True).transform
                for item in reader.iterShapeRecords():
                    if item.shape.shapeType == shapefile.NULL:
                        continue
                    geometry = make_valid(transform(shape(item.shape.__geo_interface__), project, interleaved=False))
                    rows.append((kind, geometry, item.record.as_dict()))
    return rows


KML = {"k": "http://www.opengis.net/kml/2.2"}


def kml_polygons(node):
    def ring(parent):
        coords = parent.findtext("k:LinearRing/k:coordinates", "", KML) if parent is not None else ""
        tokens = coords.split()
        if len(tokens) == 1:
            flat = tokens[0].split(",")
            # Some exported NIROPS KMZ products flatten all longitude/latitude/altitude triples.
            if len(flat) > 3 and len(flat) % 3 == 0:
                tokens = [",".join(flat[i:i + 3]) for i in range(0, len(flat), 3)]
        points = [tuple(map(float, point.split(",")[:2])) for point in tokens]
        return points if len(set(points)) >= 3 else []

    for polygon in node.findall(".//k:Polygon", KML):
        shell = ring(polygon.find("k:outerBoundaryIs", KML))
        if shell:
            holes = [points for hole in polygon.findall("k:innerBoundaryIs", KML) if (points := ring(hole))]
            yield make_valid(Polygon(shell, holes))


def read_kml(data, url):
    polygons = list(kml_polygons(ET.fromstring(data)))
    if not polygons:
        return [], None
    stamp = re.search(r"(\d{8}_\d{6})Z", url)[1]
    # Use the product's UTC timestamp for the entire surveyed perimeter.
    return [("perimeter", polygon_only(union_all(polygons)), {})], dt.datetime.strptime(stamp, "%Y%m%d_%H%M%S").replace(tzinfo=dt.UTC)


def read_ir_kmz(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        document = ET.fromstring(archive.read("doc.kml"))
    description = document.findtext("k:Document/k:description", "", KML)
    plain_text = re.sub(r"<[^>]+>", "", description)
    captured = re.search(r"Image Acquisition Date:\s*(\d{8})\s*Image Acquisition Time:\s*(\d{4})\s*\((MDT|PDT|UTC|Z)\)",
                         plain_text, re.IGNORECASE)
    stamp = None
    if captured:
        day, clock, zone = captured.groups()
        zones = {"MDT": MT, "PDT": ZoneInfo("America/Los_Angeles")}
        stamp = dt.datetime.strptime(day + clock, "%Y%m%d%H%M").replace(tzinfo=zones.get(zone.upper(), dt.UTC))

    rows = []
    for placemark in document.findall(".//k:Placemark", KML):
        name = re.sub(r"[^a-z]", "", placemark.findtext("k:name", "", KML).lower())
        kind = PRODUCTS.get(name)
        if not kind:
            continue
        rows.extend((kind, geometry, {}) for geometry in kml_polygons(placemark))
        if kind == "isolated":
            for point in placemark.findall(".//k:Point/k:coordinates", KML):
                if point.text:
                    rows.append((kind, Point(*map(float, point.text.split(",")[:2])), {}))
    return rows, stamp


def survey(incident, url, slug, folder, siblings, zone=MT, limits=(-118, 42, -114, 45)):
    filename = url.rsplit("/", 1)[-1]
    data = get(url, f"ir-{slug}-{folder}-{filename}")
    local_day = dt.datetime.strptime(folder[:8], "%Y%m%d").date()
    precision = "scan"
    if filename.lower().endswith(".kml"):
        rows, stamp = read_kml(data, url)
    elif filename.lower().endswith(".kmz"):
        rows, stamp = read_ir_kmz(data)
    else:
        rows = read_shapes(data)
        comments = [meta.get("Comments", "") for kind, _, meta in rows if kind == "perimeter"]
        stamp = next((parsed for comment in comments if (parsed := survey_time(comment))), None)
        aircraft = re.match(r"(\d{8})_c(\d{4})_.*_Aircraft3_Shapefiles\.zip$", filename, re.IGNORECASE)
        if stamp is None and aircraft:
            stamp = dt.datetime.strptime("".join(aircraft.groups()), "%Y%m%d%H%M").replace(tzinfo=dt.UTC)
        if slug == "coleman":
            source_time = next((re.match(r"(\d{8}_\d{4})_Coleman(?:%20| )Creek_IR\.zip$", name, re.I) for name in siblings
                                if re.match(r"\d{8}_\d{4}_Coleman(?:%20| )Creek_IR\.zip$", name, re.I)), None)
            if source_time:
                stamp = dt.datetime.strptime(source_time[1], "%Y%m%d_%H%M").replace(tzinfo=zone)
        if stamp is None and zone.key == "America/Los_Angeles":
            capture = next((match for name in siblings if name.lower().endswith(".zip") and
                            (match := re.match(r"(\d{8}_\d{4})_", name))), None)
            if capture:
                stamp = dt.datetime.strptime(capture[1], "%Y%m%d_%H%M").replace(tzinfo=zone)
        if stamp is None or slug == "crooked":
            source_time = next((re.match(r"(\d{8}_\d{4})_Crooked_IR\.gdb\.zip$", name) for name in siblings
                                if re.match(r"\d{8}_\d{4}_Crooked_IR\.gdb\.zip$", name)), None)
            if source_time:
                stamp = dt.datetime.strptime(source_time[1], "%Y%m%d_%H%M").replace(tzinfo=MT)
    if stamp is None or stamp.year != local_day.year:
        precision = "package-day"
        # A day-only product is eligible after its archive day is complete.
        stamp = dt.datetime.combine(local_day + dt.timedelta(days=1), dt.time(), tzinfo=zone)
    polygons = [geometry for kind, geometry, _ in rows if kind == "perimeter"]
    if not polygons or stamp is None:
        return None
    perimeter = polygon_only(union_all(polygons))
    if perimeter.is_empty:
        return None
    lon1, lat1, lon2, lat2 = perimeter.bounds
    west, south, east, north = limits
    if not (west < lon1 < lon2 < east and south < lat1 < lat2 < north):
        raise ValueError(f"Unexpected survey bounds {perimeter.bounds}")
    earliest = dt.datetime.combine(local_day, dt.time(), tzinfo=zone)
    valid_from = max(stamp, earliest)
    heat = [feature(geometry, {"kind": kind}) for kind, geometry, _ in rows
            if kind != "perimeter" and not geometry.is_empty]
    return {
        "id": incident,
        "fileDay": local_day.isoformat(),
        "capturedAt": stamp.astimezone(dt.UTC).isoformat().replace("+00:00", "Z"),
        "precision": precision,
        "validFrom": valid_from.astimezone(dt.UTC).isoformat().replace("+00:00", "Z"),
        "url": url,
        "acres": round(transform(perimeter, ACRES, interleaved=False).area / 4046.8564224, 1),
        "perimeter": feature(perimeter.simplify(0.00003, preserve_topology=True), {}),
        "heat": features(heat),
    }


def infrared_surveys(incidents):
    roots = {"Claremont": "2026_Claremont/IR/", "Crooked": "2026_Crooked/IR/"}
    jobs = []
    for name, path in roots.items():
        incident = next(fire["id"] for fire in incidents if fire["name"] == name)
        slug = name.lower()
        root = urljoin(MAPS, path)
        for directory_name in directory(root, f"ir-{slug}-index-{DAYS[-1]}.html"):
            if not re.fullmatch(r"20260[789]\d\d(?:_[\w-]+)?/", directory_name):
                continue
            folder = directory_name.rstrip("/")
            base = urljoin(root, directory_name)
            siblings = directory(base, f"ir-{slug}-{folder}-index.html")
            shape_file = next((x for x in siblings if x.lower().endswith("shapefileoutputs.zip")), None)
            detection = [x for x in siblings if re.fullmatch(r"\d{8}_\d{6}Z_.*HeatPerimeter\.kml", x)]
            # An independently timestamped flight can be newer than the zipped analysis.
            for product in ([shape_file] if shape_file else []) + detection:
                jobs.append((incident, urljoin(base, product), slug, folder, siblings))
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        rows = list(pool.map(lambda args: survey(*args), jobs))
    return sorted([row for row in rows if row], key=lambda row: row["validFrom"])


def station_weather(station_names=STATIONS, cache="metar-fire-weather"):
    base = "https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py"
    query = [("station", station) for station in station_names]
    query += [("data", field) for field in ["tmpf", "relh", "drct", "sknt", "gust"]]
    end = dt.date.fromisoformat(AFTER_END)
    query += list(dict(year1=2026, month1=7, day1=1, year2=end.year, month2=end.month, day2=end.day,
                       tz="America/Boise", format="onlycomma", latlon="yes", missing="empty",
                       trace="empty", report_type=3).items())
    raw = get(base + "?" + urlencode(query), f"{cache}-{end}.csv", timeout=65).decode()
    stations = {}
    for row in csv.DictReader(io.StringIO(raw)):
        station, day = row["station"], row["valid"][:10]
        if day not in DAYS:
            continue
        coord = [float(row["lon"]), float(row["lat"])]
        record = stations.setdefault(station, {"id": "K" + station, "name": station_names[station],
                                               "location": coord, "observations": []})
        hour, minute = map(int, row["valid"][11:].split(":"))
        time = DAYS.index(day) * 86400 + hour * 3600 + minute * 60
        values = []
        for field in ["tmpf", "relh", "drct", "sknt", "gust"]:
            value = float(row[field]) if row[field] not in ("", "M") else None
            if value is not None and field in ("sknt", "gust"):
                value = round(value * 1.15078, 1)
            values.append(value)
        record["observations"].append([time, *values])
    return list(stations.values())


def census_places(region=REGION, codes=("ID", "OR", "WA")):
    url = ("https://www2.census.gov/geo/docs/maps-data/data/gazetteer/"
           "2026_Gazetteer/2026_Gaz_place_national.zip")
    content = get(url, "census-places-2026.zip")
    places = []
    with zipfile.ZipFile(io.BytesIO(content)) as data:
        raw = data.read(data.namelist()[0]).decode("utf-8-sig")
        for row in csv.DictReader(io.StringIO(raw), delimiter="|"):
            if row["USPS"] not in codes:
                continue
            lon, lat = float(row["INTPTLONG"]), float(row["INTPTLAT"])
            if not region.covers(Point(lon, lat)):
                continue
            name = re.sub(r" (city|CDP|town|village)$", "", row["NAME"])
            if name == "Boise City":
                name = "Boise"
            places.append({"name": name, "location": [lon, lat],
                           "city": row["NAME"].endswith(" city"),
                           "land": float(row["ALAND_SQMI"])})
    return sorted(places, key=lambda place: -place["land"])


if __name__ == "__main__":
    archive = json.loads((OUT / "archive.json").read_text())
    archive["infrared"] = infrared_surveys(archive["incidents"])
    archive["stations"] = station_weather()
    archive["places"] = census_places()
    write("archive.json", archive)
    for row in archive["infrared"]:
        print(row["fileDay"], row["capturedAt"], row["precision"], row["acres"],
              len(row["heat"]["features"]), row["url"].split("/")[-1])
    print("Weather stations:", [(station["id"], len(station["observations"])) for station in archive["stations"]])
