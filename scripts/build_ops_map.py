"""Reproject official day-shift ground and aviation GeoPDFs to Web Mercator."""
import concurrent.futures
import io
import json
import re
import sys
from urllib.parse import urljoin

import numpy as np
import pymupdf
from PIL import Image
from pypdf import PdfReader
from pyproj import Transformer

from build_archive import OUT, MAPS, DAYS, get, write


def read_index(url, cache_name):
    return re.findall(r'href="([^"?]+)"', get(url, cache_name).decode())


def operations_sources():
    incidents = json.loads((OUT / "archive.json").read_text())["incidents"]
    directories = {
        "2026-ID1AX-000618": "2026_Claremont/Products/",
        "2026-IDBOF-000958": "2026_Crooked/products/",
    }
    for fire in incidents:
        subdir = directories.get(fire["identifier"])
        if not subdir:
            continue
        root = urljoin(MAPS, subdir)
        slug = fire["name"].lower()
        for folder in read_index(root, f"ops-index-{slug}.html"):
            if not re.fullmatch(r"20260[78]\d\d/", folder):
                continue
            folder_url = urljoin(root, folder)
            products = read_index(folder_url, f"ops-index-{slug}-{folder[:-1]}.html")
            for kind in ("ground", "aviation"):
                pre = "airops" if kind == "aviation" else "ops"
                matches = []
                for pdf in products:
                    name = pdf.lower()
                    found = re.search(r"_(\d{4})day\.pdf$", name)
                    if not found or not name.startswith(f"{pre}_arch_"):
                        continue
                    date_code = found[1]
                    day = f"2026-{date_code[:2]}-{date_code[2:]}"
                    if day in DAYS:
                        # Prefer the agency’s full-size plan when multiple layouts are published.
                        score = (name.startswith(f"{pre}_arch_e_"), name)
                        matches.append((score, day, pdf))
                if not matches:
                    continue
                _, day, pdf = max(matches)
                yield fire["id"], slug, day, kind, urljoin(folder_url, pdf)


TO_WORLD = Transformer.from_crs(4326, 3857, always_xy=True)
TO_GEO = Transformer.from_crs(3857, 4326, always_xy=True)


def render(incident, slug, day, kind, source, limits=(-118, 42, -114, 45), pixel_width=1640):
    file = source.rsplit("/", 1)[-1]
    pdf = get(source, "ops-" + file, timeout=100)
    reader = PdfReader(io.BytesIO(pdf))
    sheet = reader.pages[0]

    def area(viewport):
        x0, y0, x1, y1 = map(float, viewport.get_object()["/BBox"])
        return abs((x1-x0) * (y1-y0))

    view = max(sheet["/VP"], key=area).get_object()
    x0, y0, x1, y1 = map(float, view["/BBox"])
    measure = view["/Measure"].get_object()
    gps = np.array(measure["/GPTS"], dtype=float).reshape(-1, 2)
    uv = np.array(measure["/LPTS"], dtype=float).reshape(-1, 2)
    west, south, east, north = limits
    if len(gps) < 4 or np.any(gps[:, 0] < south) or np.any(gps[:, 0] > north) or np.any(gps[:, 1] > east) or np.any(gps[:, 1] < west):
        raise ValueError("Missing incident-area georeference")
    world = np.column_stack(TO_WORLD.transform(gps[:, 1], gps[:, 0]))
    min_x, min_y = world.min(axis=0)
    max_x, max_y = world.max(axis=0)
    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        page = doc[0]
        if page.rotation:
            raise ValueError("Rotated map sheet")
        frame = pymupdf.Rect(x0, page.rect.height-y1, x1, page.rect.height-y0)
        scale = pixel_width / frame.width
        pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=frame, alpha=False)
        image = Image.frombytes("RGB", (pix.width, pix.height), pix.samples).convert("RGBA")
    pixels = np.column_stack((uv[:, 0] * pix.width, (1-uv[:, 1]) * pix.height))
    affine, *_ = np.linalg.lstsq(np.column_stack((world, np.ones(len(world)))), pixels, rcond=None)
    error = np.max(np.abs(np.column_stack((world, np.ones(len(world)))) @ affine - pixels))
    if error > 8:
        raise ValueError(f"Map registration residual too high ({error:.1f}px)")
    width = pix.width
    height = round(width * (max_y-min_y) / (max_x-min_x))
    step_x = (max_x-min_x) / width
    step_y = (min_y-max_y) / height
    offset = np.array([min_x, max_y, 1]) @ affine
    transform = (affine[0, 0]*step_x, affine[1, 0]*step_y, offset[0],
                 affine[0, 1]*step_x, affine[1, 1]*step_y, offset[1])
    warped = image.transform((width, height), Image.Transform.AFFINE, transform,
                             resample=Image.Resampling.BICUBIC, fillcolor=(0, 0, 0, 0))
    image_file = f"ops-{slug}-{day}-{kind}.webp"
    warped.save(OUT / image_file, quality=87)
    west, south = TO_GEO.transform(min_x, min_y)
    east, north = TO_GEO.transform(max_x, max_y)
    return {
        "day": day, "incident": incident, "kind": kind,
        "bounds": [[south, west], [north, east]],
        "image": "/data/" + image_file, "source": source
    }


if __name__ == "__main__":
    sheets = {(incident, day, kind): (incident, slug, day, kind, source)
              for incident, slug, day, kind, source in operations_sources()}
    results = []
    # Each MuPDF renderer needs an isolated process.
    with concurrent.futures.ProcessPoolExecutor(max_workers=4) as pool:
        jobs = {pool.submit(render, *item): item for item in sheets.values()}
        for job in concurrent.futures.as_completed(jobs):
            try:
                row = job.result()
                results.append(row)
                print(row["image"], flush=True)
            except Exception as error:
                print(jobs[job][-1], error, file=sys.stderr, flush=True)
    write("ops-map.json", sorted(results, key=lambda row: (row["incident"], row["day"], row["kind"])))
