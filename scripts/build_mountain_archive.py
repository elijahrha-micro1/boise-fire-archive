"""Collect equivalent national datasets for Colorado, Montana, and Utah."""

from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import sys

from build_fire_growth import EQUAL_AREA, build as growth, project, read
from build_drought import build as drought
from build_satellite_perimeters import collect as satellite
from build_spread_terrain import collect as terrain

from build_archive import AFTER_END, DAYS, OUT, data_names, match_report, report, report_index, write
from build_aircraft import collect as aircraft
from build_modeled_smoke import collect as smoke
from build_pnw_archive import collect as archive, state_bounds
from build_wind_grid import build as wind

CODES = ("CO", "MT", "UT")
STATIONS = {
    "BIL": "Billings", "BZN": "Bozeman", "HLN": "Helena", "MSO": "Missoula", "GTF": "Great Falls",
    "FCA": "Kalispell", "HVR": "Havre", "MLS": "Miles City", "SDY": "Sidney", "GDV": "Glendive",
    "36U": "Heber City", "SLC": "Salt Lake City", "OGD": "Ogden", "PVU": "Provo", "DTA": "Delta",
    "CNY": "Moab", "SGU": "St. George", "CDC": "Cedar City", "VEL": "Vernal", "MLF": "Milford",
    "LGU": "Logan", "BCE": "Bryce Canyon", "DEN": "Denver", "COS": "Colorado Springs",
    "GJT": "Grand Junction", "DRO": "Durango", "CEZ": "Cortez", "TEX": "Telluride",
    "HDN": "Hayden", "GUC": "Gunnison", "ASE": "Aspen", "ALS": "Alamosa",
    "PUB": "Pueblo", "FNL": "Fort Collins", "LIC": "Limon", "SBS": "Steamboat Springs", "MNH": "Elbert",
}


def collect_aircraft():
    _, region = state_bounds(codes=CODES)
    dates = DAYS[::7] + [AFTER_END]

    def week(interval):
        first, last = interval
        try:
            result = aircraft(region, first, last, f"mtn-adsb-{first}-{last}.json")
        except (OSError, ValueError) as exc:
            if (dt.date.fromisoformat(last) - dt.date.fromisoformat(first)).days <= 1:
                raise
            mid = (dt.date.fromisoformat(first) + (dt.date.fromisoformat(last) - dt.date.fromisoformat(first)) // 2).isoformat()
            print(f"{first}: retrying ADS-B in smaller chunks ({exc})", flush=True)
            jobs = [(a, b) for a, b in zip([first, mid], [mid, last])]
            rows = [aircraft(region, a, b, f"mtn-adsb-{a}-{b}.json") for a, b in jobs]
            days = {day: tracks for row in rows for day, tracks in row["days"].items()}
            result = dict(days=days, coverage={**rows[0]["coverage"],
                "archiveDays": list(days), "nonemptyDays": [day for day in days if days[day]],
                "aircraft": len({track["registration"] for tracks in days.values() for track in tracks}),
                "observations": sum(row["coverage"]["observations"] for row in rows)})
        write(f"mtn-air-{first}.json", result)
        print(first, result["coverage"]["observations"], "positions", flush=True)

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(week, zip(dates, dates[1:])))


def collect_reports():
    data = read("mtn.json")
    fires = {row["id"]: row for row in data["incidents"]}
    reports = []
    days = []
    with ThreadPoolExecutor(max_workers=6) as pool:
        for day, rows in pool.map(report, report_index().items()):
            days.append(day)
            for row in rows:
                if ident := match_report(row, fires):
                    reports.append(dict(row, id=ident))
    data["reports"] = sorted(reports, key=lambda row: (row["day"], row["id"]))
    data["coverage"].update(reportDates=sorted(days), matchedReports=len(reports))
    write("mtn.json", data)
    print(len(reports), "matched ground resource reports")


def collect_weather():
    from build_archive import modeled_weather
    data = read("mtn.json")
    targets = [(station["id"], station["name"], station["location"]) for station in data["stations"]]
    scenarios = {"Aspen Acres", "Ferris", "Gold Mountain", "Elk", "Sand Creek", "Bobcat Lakes", "Skillet",
                 "Babylon", "Cottonwood", "Widemouth 2", "Rocky Canyon"}
    targets.extend((fire["id"], fire["name"], fire["location"]) for fire in data["incidents"]
                   if fire["name"] in scenarios and fire["perimeterVersions"])

    def collect_site(entry):
        ident, name, (lon, lat) = entry
        try:
            source = modeled_weather(name, lat, lon, "mtn-weather-" + ident)
            if len(source["hourly"]["time"]) != 24 * len(DAYS):
                raise ValueError("Incomplete hours")
            return source
        except (OSError, ValueError, KeyError) as error:
            print(name, error, flush=True)
            return None

    with ThreadPoolExecutor(max_workers=4) as workers:
        rows = [row for row in workers.map(collect_site, targets) if row]
    write("mtn-weather.json", rows)
    print(len(rows), "modeled weather locations")


def build_live_metadata():
    roster = {}
    for name in [*data_names("mtn-air-*.json"), *data_names("pnw-air-*.json"), "aircraft.json"]:
        for rows in read(name)["days"].values():
            for track in rows:
                roster[track["registration"].upper()] = {key: track[key] for key in ("registration", "model", "operator", "role")}
    write("aircraft-roster.json", sorted(roster.values(), key=lambda row: row["registration"]))
    regions = [feature for scope in ("pnw", "mtn") for feature in read(f"{scope}.json")["region"]["features"]]
    write("live-regions.json", {"type": "FeatureCollection", "features": regions})


if __name__ == "__main__":
    product = sys.argv[2]
    if product == "archive":
        archive("mtn", CODES, STATIONS)
    elif product == "aircraft":
        collect_aircraft()
    elif product == "wind":
        wind("mtn")
    elif product == "weather":
        collect_weather()
    elif product == "reports":
        collect_reports()
    elif product == "live":
        build_live_metadata()
    elif product == "smoke":
        smoke("mtn", [-116.25, 36.75, -101.85, 49.25])
    elif product == "satellite":
        satellite("mtn", CODES)
    elif product == "terrain":
        terrain("mtn")
    elif product == "growth":
        states, _ = state_bounds(include_land_area=True, codes=CODES)
        zones = [(name, project(geom, EQUAL_AREA), land) for name, geom, land in states]
        surveys = [row for name in data_names("mtn-infrared-*.json") for row in read(name)]
        growth("mtn", read("mtn.json"), surveys, zones)
        drought("mtn", CODES)
    else:
        raise ValueError(f"Unknown product {product}")
