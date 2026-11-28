"""Collect dated infrared vectors from the Coleman Creek public archive."""

from concurrent.futures import ThreadPoolExecutor
import json
import re
from urllib.parse import urljoin
from zoneinfo import ZoneInfo

from build_archive import OUT, write
from build_fire_layers import directory, survey

BASE = ("https://ftp.wildfire.gov/public/incident_specific_maps/pacific_nw/"
        "2026_Incidents_Oregon/2026_ColemanCreek/IR/")


def collect(folder):
    base = urljoin(BASE, folder)
    key = folder.rstrip("/")
    siblings = directory(base, f"ir-coleman-{key}-index.html")
    product = next((item for item in siblings if item.lower().endswith("shapefileoutputs.zip")), None)
    if not product:
        return None
    try:
        return survey(ident, urljoin(base, product), "coleman", key, siblings,
                      ZoneInfo("America/Los_Angeles"), (-121, 41.5, -115.5, 46.5))
    except (OSError, ValueError, KeyError) as error:
        print(base, error)
        return None


if __name__ == "__main__":
    regional = json.loads((OUT / "pnw.json").read_text())
    ident = next(fire["id"] for fire in regional["incidents"] if fire["identifier"] == "2026-ORBUD-002696")
    folders = [item for item in directory(BASE, "ir-coleman-index.html") if re.fullmatch(r"20260[78]\d{2}/", item)]
    with ThreadPoolExecutor(max_workers=6) as pool:
        rows = sorted((row for row in pool.map(collect, folders) if row), key=lambda row: row["validFrom"])
    write("regional-infrared.json", rows)
    print(len(rows), "regional infrared surveys")
