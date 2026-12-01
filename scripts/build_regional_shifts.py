"""Digitize public division labels and staging sites from dated regional operations maps."""

from concurrent.futures import ProcessPoolExecutor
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
from build_ops_map import read_index, render

PUBLIC = "https://ftp.wildfire.gov/public/incident_specific_maps/"
OREGON = PUBLIC + "pacific_nw/2026_Incidents_Oregon/"
WASHINGTON = PUBLIC + "pacific_nw/2026_Incidents_Washington/"
IDAHO = PUBLIC + "great_basin/2026/"
NORTHERN_ROCKIES = PUBLIC + "n_rockies/2026/"
MAPS = [
    ("2026-ORVAD-260201", OREGON + "2026_BigGrass/", "ops_overview",
     ["0729", "0731", "0802", "0804", "0806", "0809", "0812", "0816", "0820", "0824"]),
    ("2026-ORBUD-002696", OREGON + "2026_ColemanCreek/Products/Daily%20Products/", "ops_arch",
     ["0729", "0731", "0802", "0804", "0806", "0809", "0812", "0816", "0820", "0824"]),
    ("2026-ORMHF-000688", OREGON + "2026_Grasshopper/GIS/", ("ops_arche_land_", "ops_grasshopper_"),
     ["0820", "0826", "0901", "0905", "0910", "0915", "0917", "0918", "0922", "0924", "0927", "0930"]),
    ("2026-IDIPF-000347", NORTHERN_ROCKIES + "2026_UpperSmith/Products/", "ops_arch_e_",
     ["0715", "0720", "0731", "0805", "0810", "0815", "0820", "0825", "0901"]),
    ("2026-IDSCF-260103", IDAHO + "2026_Doublesprings/Products/", "doublespringsfiree081326.pdf", ["0813"]),
    ("2026-IDBOF-000958", IDAHO + "2026_Crooked/products/", "ops_arch",
     ["0901", "0903", "0905", "0907", "0909", "0911", "0912", "0913", "0914", "0916"]),
    ("2026-WAOWF-260406", WASHINGTON + "2026_LittleGiant/Maps/", ("ops_overview", "ops_arch"),
     ["0724", "0728", "0801", "0806", "0814", "0819", "0825", "0904", "0909", "0917", "0924", "0930"]),
    ("2026-WAGPF-000827", WASHINGTON + "2026_Backbone/Products/", "ops_arch_e_land",
     ["0813", "0820", "0826", "0901", "0903"]),
    ("2026-WAGPF-000684", WASHINGTON + "2026_HighLava/Products/", "ops_arch",
     ["0805", "0812", "0820", "0824", "0828", "0903", "0907"]),
    ("2026-WAMRP-000847", WASHINGTON + "2026_GrandPark2/Products/", ("opsoverview_arch_e", "ops_arch_e"),
     ["0813", "0820", "0827", "0902", "0906"]),
    ("2026-WAGPF-000669", WASHINGTON + "2026_Skyo/Products/", "ops_arch_d_land",
     ["0727", "0801", "0805"]),
    ("2026-WAOWF-260574", WASHINGTON + "2026_Swauk/Products/", "ops_arch_d_port", ["0804", "0806"]),
    ("2026-WAOWF-260711", WASHINGTON + "2026_Goat/Products/", ("ops_overview", "ops_arch"),
     ["0825", "0828", "0831", "0904"]),
    ("2026-WACOA-260140", WASHINGTON + "2026_KaiserCanyon/Products/", ("ops_overview", "ops_arch_e"),
     ["0720", "0724", "0727", "0731", "0804", "0810", "0814", "0819", "0824", "0828"]),
    ("2026-WANES-001791", WASHINGTON + "2026_Sinlahekin/Products/", ("ops_overview", "ops_arch_e", "ops_36x48"),
     ["0727", "0731", "0804", "0808", "0812", "0816", "0820", "0825", "0831", "0906", "0912", "0917", "0922", "0927"]),
    ("2026-WAOWF-260448", WASHINGTON + "2026_Ptarmigan/Products/", ("ops_overview", "ops_arch_e"),
     ["0728", "0802", "0807", "0810", "0814", "0818", "0822", "0904"]),
    ("2026-WASPD-260521", WASHINGTON + "2026_PearlHill/Products/", "ops_arch_e_land", ["0726", "0727", "0728", "0729"]),
    ("2026-WAOWF-260420", WASHINGTON + "2026_ThreeQueens/Products/", ("ops_overview", "ops_arch_e"),
     ["0826", "0831", "0905", "0912", "0918", "0924"]),
]
DIVISION = re.compile(r"DIV(?:ISION)?[ .]+([A-Z]{1,3}(?:[/–-][A-Z]{1,3}){0,2})$")
BRANCH = re.compile(r"BRANCH[ .]+([IVXLC]{1,6}|[0-9]{1,2})$")
SITE = re.compile(r"(DP|H)[ -]+([1-9][0-9]{0,3})$")
REFERENCE_SHEETS = {
    ("2026-WACOA-260140", "0804"): ("kaiser-canyon", (-122, 46, -116, 50)),
    ("2026-ORBUD-002696", "0806"): ("coleman-creek", (-121, 41, -115, 46)),
}


def extract_pdf(url, key, recognizer, limits=(-126, 40, -110, 50), cache_pdf=True):
    if cache_pdf or (ARCHIVE / (key + ".pdf")).exists():
        pdf = get(url, key + ".pdf", timeout=40)
    else:
        pdf = subprocess.check_output(["curl", "-fsSL", "--retry", "1", "--max-time", "40", url])
    first = PdfReader(io.BytesIO(pdf)).pages[0]
    views = [v.get_object() for v in first.get("/VP", ())]
    view = max(views, key=lambda v: (float(v["/BBox"][2])-float(v["/BBox"][0])) *
                                   (float(v["/BBox"][3])-float(v["/BBox"][1])))
    x0, y0, x1, y1 = map(float, view["/BBox"])
    measure = view["/Measure"].get_object()
    geo = np.array(measure["/GPTS"], dtype=float).reshape(-1, 2)
    uv = np.array(measure["/LPTS"], dtype=float).reshape(-1, 2)
    west, south, east, north = limits
    if len(geo) < 4 or np.any((geo[:, 0] < south) | (geo[:, 0] > north) |
                              (geo[:, 1] < west) | (geo[:, 1] > east)):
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
        if identifier == "2026-ORMHF-000688" and day == "0905":
            folder = urljoin(folder, "NightExports/")
        links = [name for name in read_index(folder, key + ".html")
                 if name.lower().startswith(prefix) and name.lower().endswith(".pdf")]
        if identifier.startswith("2026-WA"):
            unit = identifier.replace("-", "")[4:].lower()
            links = [name for name in links if unit in name.lower() and "night" not in name.lower()]
        elif identifier == "2026-ORMHF-000688":
            links = [name for name in links if "grasshopper" in name.lower() and
                     name.lower().endswith((f"_{day}_day.pdf", f"_{day}.pdf"))]
        if not links:
            return None
        # Prefer the day overview over a newer repair or evening product.
        source = urljoin(folder, min(links) if identifier.startswith("2026-WA") else max(links))
        areas = extract_pdf(source, key, recognizer)
    except (OSError, KeyError, ValueError, TypeError, subprocess.CalledProcessError) as error:
        print(folder, str(error), flush=True)
        return None
    print(day, identifier, len(areas), flush=True)
    date = f"2026-{day[:2]}-{day[2:]}"
    shift = dict(day=date, incident=incident, source=source, kind="ground", workAreas=areas)
    if reference := REFERENCE_SHEETS.get((identifier, day)):
        slug, bounds = reference
        try:
            shift.update(render(incident, slug, date, "ground", source, limits=bounds, pixel_width=1200))
        except (OSError, KeyError, ValueError, TypeError) as error:
            print("Reference sheet:", source, error, flush=True)
    return shift


if __name__ == "__main__":
    data = json.loads((OUT / "pnw.json").read_text())
    fire_ids = {row["identifier"]: row["id"] for row in data["incidents"]}
    jobs = [(ident, root, prefix, day, fire_ids[ident]) for ident, root, prefix, days in MAPS for day in days]
    with tempfile.TemporaryDirectory() as temp:
        exe = Path(temp, "read-map-labels")
        subprocess.run(["swiftc", "-O", str(Path(__file__).with_name("read_map_labels.swift")), "-o", str(exe)], check=True)
        # Give each MuPDF renderer a separate process because its decoder is not thread-safe.
        with ProcessPoolExecutor(max_workers=3) as workers:
            pending = [workers.submit(collect, task, exe) for task in jobs]
            shifts = [job.result() for job in pending]
    write("regional-shifts.json", [row for row in shifts if row])
