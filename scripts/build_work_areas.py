"""Convert reviewed labels and site symbols on registered shift maps to WGS84."""
import json
from pathlib import Path

from pyproj import Transformer

from build_archive import OUT, write

TO_WORLD = Transformer.from_crs(4326, 3857, always_xy=True)
TO_GEO = Transformer.from_crs(3857, 4326, always_xy=True)


# Manually traced from the printed operational-line symbols on these ground maps.
# Source coordinates are pixels in the registered map frame at the stated size.
LINES = {
    "ops-claremont-2026-07-23-ground": (1056, 800, [
        ("Primary strategic line", "primary", [
            (459,364),(474,356),(481,358),(495,370),(511,372),(530,372),
            (545,380),(555,387),(559,400),(555,412),(554,425),(548,440),(539,455)
        ]),
        ("Proposed strategic line", "proposed", [
            (442,279),(449,271),(463,267),(469,255),(479,267),(498,272),
            (511,266),(526,254),(542,251),(548,270),(560,273),(575,283),
            (582,298),(595,294),(603,287),(616,291),(622,309),(628,332),
            (627,354),(622,374),(638,395),(652,413),(665,425),(672,437),
            (680,451),(701,463),(704,486),(715,515),(729,535),(739,552),
            (747,565),(741,572),(715,568),(706,563),(686,571),(658,559),
            (634,554),(611,549),(597,559),(584,558),(575,547)
        ])
    ]),
    "ops-crooked-2026-08-25-ground": (1080, 705, [
        ("Uncontained edge on shift map", "uncontained", [
            (533,376),(542,380),(553,367),(562,365),(568,350),(576,355),
            (580,340),(590,336),(608,342),(621,336),(630,329),(639,340),
            (652,341),(662,344),(667,368),(668,390),(674,401),(680,420),
            (688,444),(690,462),(689,481),(683,499),(683,514),(679,528),
            (669,534),(653,538),(629,530),(609,527),(590,525),(585,518),
            (573,514),(564,504),(567,490),(578,482),(581,469),(566,460),
            (557,455),(552,444),(554,434),(544,426),(541,407),(537,396),(533,376)
        ])
    ])
}


def project_sheet(sheet):
    (south, west), (north, east) = sheet["bounds"]
    x0, y0 = TO_WORLD.transform(west, south)
    x1, y1 = TO_WORLD.transform(east, north)

    def project(x, y):
        lon, lat = TO_GEO.transform(x0 + x * (x1-x0), y1 - y * (y1-y0))
        return [round(lon, 6), round(lat, 6)]

    return project


if __name__ == "__main__":
    sheets = json.loads((OUT / "ops-map.json").read_text())
    catalog = json.loads(Path(__file__).with_name("work_area_labels.json").read_text())
    for row in sheets:
        name = Path(row["image"]).stem
        labels = catalog.get(name)
        if not labels:
            continue
        project = project_sheet(row)
        row["workAreas"] = [{"type": kind, "name": title, "location": project(x, y)}
                            for kind, title, x, y in labels]
        if name in LINES:
            width, height, traces = LINES[name]
            row["workLines"] = [{"type": kind, "name": title,
                                  "locations": [project(x/width, y/height) for x, y in points]}
                                 for title, kind, points in traces]
    write("ops-map.json", sheets)
