"""Collect dated USFS survey vectors for selected regional fires."""

from concurrent.futures import ThreadPoolExecutor
import json
import re
from urllib.parse import unquote, urljoin
from zoneinfo import ZoneInfo

from shapely.geometry import mapping, shape

from build_archive import DAYS, OUT, write
from build_fire_layers import directory, survey

BASE = "https://ftp.wildfire.gov/public/incident_specific_maps/pacific_nw/"
PACIFIC = ZoneInfo("America/Los_Angeles")
OREGON = ("coleman", "2026-ORBUD-002696", "Oregon", "ColemanCreek", ("colemancreek",), (-121, 41.5, -115.5, 46.5))
WASHINGTON = [
    ("little-giant", "2026-WAOWF-260406", "Washington", "LittleGiant", ("littlegiant",), (-122, 46, -119, 49.2)),
    ("goat", "2026-WAOWF-260711", "Washington", "Goat", ("goat",), (-122, 46, -119, 49.2)),
    ("grand-park-2", "2026-WAMRP-000847", "Washington", "GrandPark2", ("grandpark2",), (-123, 45, -120, 49.2)),
    ("backbone", "2026-WAGPF-000827", "Washington", "Backbone", ("backbone",), (-125, 45.5, -116, 49.2)),
]
WASHINGTON_SUPPLEMENT = [
    ("kaiser-canyon", "2026-WACOA-260140", "Washington", "KaiserCanyon", ("kaisercanyon",), (-121, 46.5, -116, 49.2)),
    ("sinlahekin", "2026-WANES-001791", "Washington", "Sinlahekin", ("sinlahekin",), (-122, 47, -117, 49.2)),
    ("ptarmigan", "2026-WAOWF-260448", "Washington", "Ptarmigan", ("ptarmigan",), (-122, 47, -118, 49.2)),
]


def norm(name):
    return re.sub(r"[^a-z0-9]", "", unquote(name).lower())


def publication_day(folder):
    year, month, day = folder[:4], folder[4:6], folder[6:8]
    return f"{year}-{month}-{day}"


def round_coordinates(coords):
    if isinstance(coords, (tuple, list)):
        return [round_coordinates(item) for item in coords]
    return round(coords, 6)


def compact(geometry, tolerance):
    if geometry["type"] == "GeometryCollection":
        return {"type": "GeometryCollection", "geometries": [compact(item, tolerance) for item in geometry["geometries"]]}
    clean = mapping(shape(geometry).simplify(tolerance, preserve_topology=True))
    return {"type": clean["type"], "coordinates": round_coordinates(clean["coordinates"])}


def collect(job):
    root, slug, ident, limits, patterns, folder = job
    base = urljoin(root, folder)
    key = folder.rstrip("/")
    try:
        siblings = directory(base, f"ir-{slug}-{key}-index.html")
        # A combined survey can contain disjoint incidents. Keep incident-specific packages.
        product = next((item for item in siblings if item.lower().endswith("shapefileoutputs.zip")
                        and any(pattern in norm(item) for pattern in patterns)
                        and not any(other in norm(item) for other in ("threequeens", "kinggoat"))), None)
        if not product:
            return None
        row = survey(ident, urljoin(base, product), slug, key, siblings, PACIFIC, limits)
        if row:
            row["perimeter"]["geometry"] = compact(row["perimeter"]["geometry"], 0.00002)
            for item in row["heat"]["features"]:
                item["geometry"] = compact(item["geometry"], 0.00008)
            print(slug, row["fileDay"], row["acres"], flush=True)
        return row
    except (OSError, ValueError, KeyError) as error:
        print(base, error, flush=True)
        return None


def build(archive, specs):
    ids = {fire["identifier"]: fire["id"] for fire in archive["incidents"]}
    jobs = []
    for slug, identifier, state, directory_name, patterns, limits in specs:
        root = urljoin(BASE, f"2026_Incidents_{state}/2026_{directory_name}/IR/")
        folders = directory(root, f"ir-{slug}-index-{DAYS[-1]}.html")
        for folder in folders:
            if re.fullmatch(r"20260[789]\d{2}/", folder) and publication_day(folder) in DAYS:
                jobs.append((root, slug, ids[identifier], limits, patterns, folder))
    with ThreadPoolExecutor(max_workers=6) as pool:
        return sorted((row for row in pool.map(collect, jobs) if row), key=lambda row: row["validFrom"])


if __name__ == "__main__":
    regional = json.loads((OUT / "pnw.json").read_text())
    supplemental = build(regional, WASHINGTON_SUPPLEMENT)
    for month in ("07", "08", "09"):
        write(f"washington-supplement-{month}.json", [row for row in supplemental if row["fileDay"][5:7] == month])
    oregon = build(regional, [OREGON])
    write("regional-infrared.json", oregon)
    washington = build(regional, WASHINGTON)
    for month in ("07", "08", "09"):
        write(f"washington-infrared-{month}.json", [row for row in washington if row["fileDay"][5:7] == month])
    print(len(oregon), "Oregon surveys,", len(washington) + len(supplemental), "Washington surveys.")
