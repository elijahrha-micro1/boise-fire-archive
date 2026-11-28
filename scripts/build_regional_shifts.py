"""Digitize public division labels and staging sites from dated regional operations maps."""

import io
import json
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import urljoin

import numpy as np
from pypdf import PdfReader
from pyproj import CRS, Transformer
import pymupdf

from build_archive import ARCHIVE, OUT, get, write
from build_ops_map import read_index

PUBLIC = "https://ftp.wildfire.gov/public/incident_specific_maps/"
OREGON = PUBLIC + "pacific_nw/2026_Incidents_Oregon/"
IDAHO = PUBLIC + "great_basin/2026/"
MAPS = [
    ("2026-ORVAD-260201", OREGON + "2026_BigGrass/", "ops_overview",
     ["0729", "0731", "0802", "0804", "0806", "0809", "0812", "0816", "0820", "0824"]),
    ("2026-ORBUD-002696", OREGON + "2026_ColemanCreek/Products/Daily%20Products/", "ops_arch",
     ["0729", "0731", "0802", "0804", "0806", "0809", "0812", "0816", "0820", "0824"]),
    ("2026-IDSCF-260103", IDAHO + "2026_Doublesprings/Products/", "doublespringsfiree081326.pdf", ["0813"]),
]
DIVISION = re.compile(r"DIV(?:ISION)?[ .]+([A-Z]{1,3}(?:[/–-][A-Z]{1,3})?)$")
BRANCH = re.compile(r"BRANCH[ .]+([IVXLC]{1,6}|[0-9]{1,2})$")
SITE = re.compile(r"(DP|H)[ -]+([1-9][0-9]{0,3})$")


def extract_pdf(url, key, recognizer):
    pdf = get(url, key + ".pdf", timeout=40)
    first = PdfReader(io.BytesIO(pdf)).pages[0]
    views = [v.get_object() for v in first.get("/VP", ())]
    view = max(views, key=lambda v: (float(v["/BBox"][2])-float(v["/BBox"][0])) *
                                   (float(v["/BBox"][3])-float(v["/BBox"][1])))
    x0, y0, x1, y1 = map(float, view["/BBox"])
    measure = view["/Measure"].get_object()
    geo = np.array(measure["/GPTS"], dtype=float).reshape(-1, 2)
    uv = np.array(measure["/LPTS"], dtype=float).reshape(-1, 2)
    if len(geo) < 4 or np.any((geo[:, 0] < 40) | (geo[:, 0] > 50) |
                              (geo[:, 1] < -126) | (geo[:, 1] > -110)):
        raise ValueError("unexpected georeference")
    projection = CRS.from_wkt(str(measure["/GCS"].get_object()["/WKT"]))
    to_map = Transformer.from_crs(4326, projection, always_xy=True)
    to_world = Transformer.from_crs(projection, 4326, always_xy=True)
    xy = np.column_stack(to_map.transform(geo[:, 1], geo[:, 0]))
    samples = np.column_stack((uv, np.ones(len(uv))))
    coefficients, *_ = np.linalg.lstsq(samples, xy, rcond=None)
    if np.max(np.abs(samples @ coefficients - xy)) > 45:
        raise ValueError("georeference residual exceeds 45 meters")
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        page = document[0]
        if page.rotation or first.mediabox.lower_left != (0, 0):
            raise ValueError("rotated or offset map frame")
        frame = pymupdf.Rect(x0, page.rect.height-y1, x1, page.rect.height-y0)
        scale = 4200 / max(frame.width, frame.height)
        if not (ARCHIVE / (key + "-ocr.json")).exists():
            pixmap = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=frame, alpha=False)
            result = subprocess.check_output([recognizer], input=pixmap.tobytes("png"))
            (ARCHIVE / (key + "-ocr.json")).write_bytes(result)
    labels = []
    for line in json.loads((ARCHIVE / (key + "-ocr.json")).read_text()):
        text = re.sub(r"\s+", " ", line["text"].upper().strip())
        x, y = line["x"], line["y"]
        if line["confidence"] < .65 or not .025 < x < .975 or not .025 < y < .975:
            continue
        div, branch, site = DIVISION.fullmatch(text), BRANCH.fullmatch(text), SITE.fullmatch(text)
        if div:
            kind, title = "division", "Division " + div[1]
        elif branch:
            kind, title = "branch", "Branch " + branch[1]
        elif site:
            kind, title = ("drop-point", "Drop point " + site[2]) if site[1] == "DP" else ("helispot", "Helispot " + site[2])
        elif line["confidence"] >= .9 and text in {"STAGING", "EQUIPMENT STAGING"}:
            kind, title = "staging", "Equipment staging"
        else:
            continue
        lon, lat = to_world.transform(*(np.array([x, 1 - y, 1]) @ coefficients))
        labels.append(dict(type=kind, name=title, location=[round(lon, 6), round(lat, 6)]))
    return labels


def collect(task, recognizer):
    identifier, root, prefix, day, incident = task
    key = "regional-shift-" + identifier.lower() + "-" + day
    folder = urljoin(root, "2026" + day + "/")
    try:
        links = [name for name in read_index(folder, key + ".html")
                 if name.lower().startswith(prefix) and name.lower().endswith(".pdf")]
        if not links:
            return None
        source = urljoin(folder, max(links))
        areas = extract_pdf(source, key, recognizer)
    except (OSError, KeyError, ValueError, TypeError, subprocess.CalledProcessError) as error:
        print(folder, str(error), flush=True)
        return None
    print(day, identifier, len(areas), flush=True)
    return dict(day=f"2026-{day[:2]}-{day[2:]}", incident=incident, source=source,
                kind="ground", workAreas=areas)


if __name__ == "__main__":
    data = json.loads((OUT / "pnw.json").read_text())
    fire_ids = {row["identifier"]: row["id"] for row in data["incidents"]}
    jobs = [(ident, root, prefix, day, fire_ids[ident]) for ident, root, prefix, days in MAPS for day in days]
    with tempfile.TemporaryDirectory() as temp:
        exe = Path(temp, "read-map-labels")
        subprocess.run(["swiftc", "-O", str(Path(__file__).with_name("read_map_labels.swift")), "-o", str(exe)], check=True)
        # MuPDF renders one document at a time. Its PDF image decoder is not thread-safe.
        shifts = [collect(task, exe) for task in jobs]
    write("regional-shifts.json", [row for row in shifts if row and row["workAreas"]])
