"""Load dated infrared products and digitize public operations sheets for mountain incidents."""

from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import unquote, urljoin
from zipfile import BadZipFile
from zoneinfo import ZoneInfo

from build_archive import DAYS, write
from build_fire_growth import read
from build_fire_layers import directory, survey
from build_ops_map import render
from build_regional_infrared import compact
from build_regional_shifts import extract_pdf

BASE = "https://ftp.wildfire.gov/public/incident_specific_maps/"
INCIDENTS = {
    "CO": ("rocky_mtn", {
        "AspenAcres": "2026-COCUX-001160", "Ferris": "2026-COSJF-000536",
        "GoldMountain": "2026-COGMF-000099", "Willow": "2026-COPSF-001153",
        "Elk": "2026-COGMF-000114", "RioBlanco": "2026-COSJF-000806",
        "SwissRoll": "2026-COSJF-000985",
    }),
    "MT": ("n_rockies", {
        "SandCreek": "2026-MTBDF-266319", "BobcatLakes": "2026-MTBDF-266313",
        "Moose": "2026-MTBDF-266293", "Skillet": "2026-MTFNF-000306",
        "DavisCoulee": "2026-MTCRA-261393", "NatureGrove": "2026-MTBRF-000340",
        "Elder1": "2026-MTLNF-260296",
    }),
    "UT": ("great_basin", {
        "Widemouth2": "2026-UTFIF-260341", "Babylon": "2026-UTMLF-005112",
        "Cottonwood": "2026-UTFIF-260198", "RockyCanyon": "2026-UTNWS-200580",
        "Stookey": "2026-UTWDD-200417", "WildGoose": "2026-UTFIF-260220",
        "BlackCanyon": "2026-UTMLF-005244", "Buckhorn": "2026-UTDRD-005252",
    }),
}
WEST_INCIDENTS = (
    ("WY", "great_basin", {"Bare": "2026-WYBTF-002621", "KinkyCreek": "2026-WYBTF-002606"}),
    ("WY", "rocky_mtn", {"CowCamp": "2026-WYWAX-000346", "Moonshine": "2026-WYHDD-000478",
                        "WeiserKnoll": "2026-WYWBD-000294", "Lumin": "2026-WYSHX-000363"}),
    ("NV", "great_basin", {"Hawk": "2026-NVTMFX-030739", "Calico": "2026-NVHTF-020624",
                          "McConnell": "2026-NVWID-020620", "NewPass": "2026-NVCCD-030614",
                          "Stallion": "2026-NVTMFX-030698", "Ward": "2026-NVHTF-040303",
                          "Grapevine": "2026-NVELD-040106", "ParsnipPeak": "2026-NVELD-040135"}),
    ("NV", "calif_n", {"S1Vya": "2026-CANOD-005304"}),
    ("CA", "great_basin", {"Bug": "2026-NVCCD-030683"}),
    ("CA", "calif_n", {"Biscar": "2026-CANOD-004474", "Chute": "2026-CANEU-020978",
                       "Elephant": "2026-CATNF-001154", "Floriston": "2026-CANEU-029037",
                       "Lucas": "2026-CALNU-016127", "MP18": "2026-CAHVT-000753", "Talbot": "2026-CATNF-001482"}),
    ("CA", "calif_s", {"Dome": "2026-CAYNP-000100", "Gann": "2026-CATCU-011483",
                       "Plaskett": "2026-CALPF-002475", "Rock": "2026-CABDU-011136", "Timber": "2026-CALPF-002271"}),
)
REFERENCES = {"AspenAcres": "aspen-acres", "SandCreek": "sand-creek", "Babylon": "babylon",
              "Bare": "bare", "Moonshine": "moonshine", "Hawk": "hawk", "McConnell": "mcconnell",
              "Biscar": "biscar", "Timber": "timber", "Plaskett": "plaskett", "Dome": "dome"}
DIRECTORIES = {"AspenAcres": "Aspen%20Acres"}


def dates(root, slug, product):
    try:
        entries = directory(root, f"mountain-{slug}-{product}-index.html")
    except OSError as error:
        print("Index unavailable:", root, error, flush=True)
        return []
    return sorted(entry for entry in entries if re.fullmatch(r"20260[789]\d{2}/", entry))


def iso(folder):
    return f"{folder[:4]}-{folder[4:6]}-{folder[6:8]}"


def infrared(task):
    (state, folder, path, slug, ident, limits) = task
    try:
        files = directory(path, f"mountain-{slug}-ir-{folder}.html")
        parts = [name for name in files if name.lower().endswith(("shapefileoutputs.zip", "aircraft3_shapefiles.zip"))]
        products = parts[:1]
        if not products:
            key = re.sub(r"[^a-z0-9]", "", slug.lower())
            products = sorted(name for name in files if name.lower().endswith("_ir.kmz")
                              and key in re.sub(r"[^a-z0-9]", "", unquote(name).lower()))[-1:]
        if not products:
            products = [name for name in files if re.fullmatch(r"\d{8}_\d{6}Z_.*HeatPerimeter\.kml", name, re.I)]
            products = sorted(products)[-1:]
        for name in products:
            zone = ZoneInfo("America/Los_Angeles" if state in ("OR", "CA", "NV") else "America/Boise")
            row = survey(ident, urljoin(path, name), slug, folder, files, zone=zone, limits=limits)
            if row:
                row["perimeter"]["geometry"] = compact(row["perimeter"]["geometry"], .00005)
                for item in row["heat"]["features"]:
                    item["geometry"] = compact(item["geometry"], .00012)
                return state, row
    except (OSError, ValueError, KeyError, TypeError, BadZipFile) as error:
        print("IR product skipped:", path, error, flush=True)
    return None


def operations(task, recognizer):
    state, folder, path, slug, ident, limits = task
    key = f"mountain-{slug}-ops-{folder}"
    try:
        files = directory(path, key + ".html")
        candidates = [name for name in files if re.match(r"(ops|operations)", unquote(name), re.I)
                      and name.lower().endswith(".pdf") and "night" not in name.lower()]
        if not candidates:
            return None
        source = urljoin(path, max(candidates, key=lambda name: ("overview" in name.lower(), "_day" in name.lower(), name)))
        areas = extract_pdf(source, key, recognizer, limits, cache_pdf=False)
        if not areas:
            return None
        print(state, slug, iso(folder), len(areas), "mapped positions", flush=True)
        return dict(day=iso(folder), incident=ident, source=source, kind="ground", workAreas=areas)
    except (OSError, KeyError, ValueError, TypeError, subprocess.CalledProcessError) as error:
        print("Operations sheet skipped:", path, error, flush=True)
        return None


def jobs(index, types, groups, only=None):
    ir, ops = [], []
    for state, area, names in groups:
        for slug, contract in names.items():
            if only and slug != only:
                continue
            fire = index.get(contract)
            if not fire:
                continue
            root = f"{BASE}{area}/2026/2026_{DIRECTORIES.get(slug, slug)}/"
            lon, lat = fire["location"]
            limits = lon - 2.0, lat - 1.5, lon + 2.0, lat + 1.5
            if "infrared" in types:
                ir_root = urljoin(root, "IR/")
                for folder in dates(ir_root, slug, "ir"):
                    if iso(folder) in DAYS:
                        ir.append((state, folder.rstrip("/"), urljoin(ir_root, folder), slug, fire["id"], limits))
                if slug == "Widemouth2":
                    ir.append((state, "20260804", ir_root, slug, fire["id"], limits))
            if "operations" in types:
                ops_root = urljoin(root, "Products/")
                folders = dates(ops_root, slug, "ops")
                # Sample each incident throughout its available archive and retain its last shift.
                selected = sorted(set(folders[::4] + folders[-1:]))
                for folder in selected:
                    if iso(folder) in DAYS:
                        ops.append((state, folder.rstrip("/"), urljoin(ops_root, folder), slug, fire["id"], limits))
    return ir, ops


def collect(types, only=None, scope="mtn"):
    groups = WEST_INCIDENTS if scope == "west" else [(state, *group) for state, group in INCIDENTS.items()]
    codes = sorted({state for state, _, _ in groups})
    fire_index = {row["identifier"]: row for row in read(f"{scope}.json")["incidents"]}
    ir_jobs, ops_jobs = jobs(fire_index, types, groups, only)
    if "infrared" in types:
        print("Checking", len(ir_jobs), "incident infrared packages", flush=True)
        with ThreadPoolExecutor(max_workers=8) as pool:
            rows = sorted((row for row in pool.map(infrared, ir_jobs) if row), key=lambda pair: pair[1]["validFrom"])
        for code in codes:
            for month in ("07", "08", "09"):
                group = [row for state, row in rows if state == code and row["fileDay"][5:7] == month]
                write(f"{scope}-infrared-{code.lower()}-{month}.json", group)
            print(code, sum(state == code for state, _ in rows), "infrared products", flush=True)
    if "operations" in types:
        print("Checking", len(ops_jobs), "dated operations folders", flush=True)
        with tempfile.TemporaryDirectory() as temp:
            recognizer = Path(temp, "read-map-labels")
            subprocess.run(["swiftc", "-O", str(Path(__file__).with_name("read_map_labels.swift")), "-o", str(recognizer)],
                           check=True)
            with ProcessPoolExecutor(max_workers=4) as pool:
                pending = [(task, pool.submit(operations, task, recognizer)) for task in ops_jobs]
                shifts = [(task, row) for task, result in pending if (row := result.result())]
        rendered = set()
        for task, row in shifts:
            state, _, _, slug, ident, limits = task
            if slug not in REFERENCES or state in rendered:
                continue
            try:
                row.update(render(ident, REFERENCES[slug], row["day"], "ground", row["source"], limits=limits, pixel_width=1200))
                rendered.add(state)
            except (OSError, KeyError, ValueError, TypeError) as error:
                print("Reference sheet skipped:", row["source"], error, flush=True)
        rows = [row for _, row in shifts]
        if only:
            replacements = {row["incident"] for row in rows}
            rows += [row for row in read(f"{scope}-shifts.json") if row["incident"] not in replacements]
        write(f"{scope}-shifts.json", sorted(rows, key=lambda row: (row["day"], row["incident"])))
        for code in codes:
            print(code, sum(task[0] == code for task, _ in shifts), "digitized shifts", flush=True)


def collect_oregon():
    fires = read("pnw.json")["incidents"]
    fire = next(row for row in fires if row["identifier"] == "2026-ORMHF-000688")
    root = BASE + "pacific_nw/2026_Incidents_Oregon/2026_Grasshopper/IR/"
    lon, lat = fire["location"]
    limits = lon - 1.5, lat - 1.0, lon + 1.5, lat + 1.0
    tasks = [("OR", folder.rstrip("/"), urljoin(root, folder), "Grasshopper", fire["id"], limits)
             for folder in dates(root, "Grasshopper", "ir") if iso(folder) in DAYS]
    with ThreadPoolExecutor(max_workers=6) as pool:
        rows = sorted((pair[1] for pair in pool.map(infrared, tasks) if pair), key=lambda row: row["validFrom"])
    write("oregon-infrared.json", rows)
    print(len(rows), "Grasshopper infrared products")


if __name__ == "__main__":
    import sys
    if sys.argv[2:3] == ["oregon"]:
        collect_oregon()
    elif len(sys.argv) > 3 and sys.argv[3] == "west":
        collect(sys.argv[2:3], scope="west")
    else:
        collect(sys.argv[2:3] or ("infrared", "operations"), sys.argv[3] if len(sys.argv) > 3 else None)
