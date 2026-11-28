"""Reproject the published 12 July Claremont GeoPDF's map frame to Web Mercator."""
import io

import numpy as np
import pymupdf
from PIL import Image
from pypdf import PdfReader
from pyproj import Transformer

from build_archive import OUT, get, write

SOURCE = ("https://ftp.wildfire.gov/public/incident_specific_maps/great_basin/2026/"
          "2026_Claremont/Products/20260712/ops_arch_e_land_20260711_2137_Claremont_ID1AX000618_0712day.pdf")
pdf = get(SOURCE, "claremont-ops.pdf")
doc = pymupdf.open(stream=pdf, filetype="pdf")
page = doc[0]
view = PdfReader(io.BytesIO(pdf)).pages[0]["/VP"][0].get_object()
x0, y0, x1, y1 = map(float, view["/BBox"])
measure = view["/Measure"].get_object()
gps = np.array(measure["/GPTS"], dtype=float).reshape(-1, 2)
uv = np.array(measure["/LPTS"], dtype=float).reshape(-1, 2)
to_mercator = Transformer.from_crs(4326, 3857, always_xy=True)
to_geo = Transformer.from_crs(3857, 4326, always_xy=True)
x, y = to_mercator.transform(gps[:, 1], gps[:, 0])
world = np.column_stack((x, y))
min_x, min_y = world.min(axis=0)
max_x, max_y = world.max(axis=0)
frame = pymupdf.Rect(x0, page.rect.height - y1, x1, page.rect.height - y0)
pix = page.get_pixmap(matrix=pymupdf.Matrix(1.25, 1.25), clip=frame, alpha=False)
source = Image.frombytes("RGB", (pix.width, pix.height), pix.samples).convert("RGBA")
pixels = np.column_stack((uv[:, 0] * pix.width, (1 - uv[:, 1]) * pix.height))
affine, *_ = np.linalg.lstsq(np.column_stack((world, np.ones(len(world)))), pixels, rcond=None)
width = pix.width
height = round(width * (max_y - min_y) / (max_x - min_x))
step_x = (max_x - min_x) / width
step_y = (min_y - max_y) / height
offset = np.array([min_x, max_y, 1]) @ affine
transform = (*[affine[0, 0] * step_x, affine[1, 0] * step_y, offset[0]],
             *[affine[0, 1] * step_x, affine[1, 1] * step_y, offset[1]])
warped = source.transform((width, height), Image.Transform.AFFINE, transform,
                          resample=Image.Resampling.BICUBIC, fillcolor=(0, 0, 0, 0))
warped.save(OUT / "ops-2026-07-12.webp", quality=88)
west, south = to_geo.transform(min_x, min_y)
east, north = to_geo.transform(max_x, max_y)
write("ops-map.json", {
    "day": "2026-07-12", "incident": "c255b5c1-9a81-49e1-b5dc-cce84cdfe61f",
    "title": "Claremont day-shift operations map", "bounds": [[south, west], [north, east]],
    "image": "/data/ops-2026-07-12.webp", "source": SOURCE
})
