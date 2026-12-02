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
WEST_CODES = ("CA", "NV", "WY")
WEST_STATIONS = {
    "SAC": "Sacramento", "RDD": "Redding", "SFO": "San Francisco", "STS": "Santa Rosa",
    "UKI": "Ukiah", "ACV": "Arcata", "CIC": "Chico", "RBL": "Red Bluff", "BLU": "Blue Canyon",
    "FAT": "Fresno", "BFL": "Bakersfield", "BIH": "Bishop", "TVL": "South Lake Tahoe",
    "MRY": "Monterey", "SBP": "San Luis Obispo", "SBA": "Santa Barbara", "SMX": "Santa Maria",
    "LAX": "Los Angeles", "PMD": "Palmdale", "SAN": "San Diego", "TRM": "Thermal",
    "DAG": "Daggett", "SCK": "Stockton", "RNO": "Reno", "MEV": "Minden", "NFL": "Fallon",
    "WMC": "Winnemucca", "EKO": "Elko", "ELY": "Ely", "TPH": "Tonopah", "LAS": "Las Vegas",
    "DRA": "Desert Rock", "P68": "Eureka", "CYS": "Cheyenne", "LAR": "Laramie",
    "CPR": "Casper", "RKS": "Rock Springs", "RIW": "Riverton", "COD": "Cody",
    "JAC": "Jackson Hole", "SHR": "Sheridan", "GCC": "Gillette", "BPI": "Big Piney",
    "WRL": "Worland", "PNA": "Pinedale", "DGW": "Douglas",
}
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


def collect_aircraft(scope, codes):
    _, region = state_bounds(codes=codes)
    dates = DAYS[::7] + [AFTER_END]

    def collect_interval(first, last):
        try:
            return aircraft(region, first, last, f"{scope}-adsb-{first}-{last}.json")
        except (OSError, ValueError):
            if (dt.date.fromisoformat(last) - dt.date.fromisoformat(first)).days <= 1:
                raise
            mid = (dt.date.fromisoformat(first) + (dt.date.fromisoformat(last) - dt.date.fromisoformat(first)) // 2).isoformat()
            return merge_tracks([collect_interval(first, mid), collect_interval(mid, last)])

    def merge_tracks(rows):
        days = {day: tracks for row in rows for day, tracks in row["days"].items()}
        return dict(days=days, coverage={**rows[0]["coverage"],
            "archiveDays": list(days), "nonemptyDays": [day for day in days if days[day]],
            "aircraft": len({track["registration"] for tracks in days.values() for track in tracks}),
            "observations": sum(row["coverage"]["observations"] for row in rows)})

    def week(interval):
        first, last = interval
        result = collect_interval(first, last)
        write(f"{scope}-air-{first}.json", result)
        print(first, result["coverage"]["observations"], "positions", flush=True)

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(week, zip(dates, dates[1:])))


def collect_reports(scope):
    data = read(f"{scope}.json")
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
    write(f"{scope}.json", data)
    print(len(reports), "matched ground resource reports")


def collect_weather(scope):
    from build_archive import modeled_weather
    data = read(f"{scope}.json")
    targets = [(station["id"], station["name"], station["location"]) for station in data["stations"]]
    scenarios = {"Aspen Acres", "Ferris", "Gold Mountain", "Elk", "Sand Creek", "Bobcat Lakes", "Skillet",
                 "Babylon", "Cottonwood", "Widemouth 2", "Rocky Canyon"}
    targets.extend((fire["id"], fire["name"], fire["location"]) for fire in data["incidents"]
                   if fire["perimeterVersions"] and (fire["name"] in scenarios or (scope == "west" and (fire.get("acres") or 0) >= 8000)))

    def collect_site(entry):
        ident, name, (lon, lat) = entry
        try:
            source = modeled_weather(name, lat, lon, scope + "-weather-" + ident)
            if len(source["hourly"]["time"]) != 24 * len(DAYS):
                raise ValueError("Incomplete hours")
            return source
        except (OSError, ValueError, KeyError) as error:
            print(name, error, flush=True)
            return None

    with ThreadPoolExecutor(max_workers=4) as workers:
        rows = [row for row in workers.map(collect_site, targets) if row]
    write(f"{scope}-weather.json", rows)
    print(len(rows), "modeled weather locations")


def build_live_metadata():
    roster = {}
    for name in [*data_names("west-air-*.json"), *data_names("mtn-air-*.json"), *data_names("pnw-air-*.json"), "aircraft.json"]:
        for rows in read(name)["days"].values():
            for track in rows:
                roster[track["registration"].upper()] = {key: track[key] for key in ("registration", "model", "operator", "role")}
    write("aircraft-roster.json", sorted(roster.values(), key=lambda row: row["registration"]))
    regions = [feature for scope in ("pnw", "mtn", "west") if data_names(f"{scope}.json") for feature in read(f"{scope}.json")["region"]["features"]]
    write("live-regions.json", {"type": "FeatureCollection", "features": regions})


if __name__ == "__main__":
    product = sys.argv[2]
    scope = sys.argv[3] if len(sys.argv) > 3 else "mtn"
    codes, stations = (WEST_CODES, WEST_STATIONS) if scope == "west" else (CODES, STATIONS)
    if product == "archive":
        archive(scope, codes, stations)
    elif product == "aircraft":
        collect_aircraft(scope, codes)
    elif product == "wind":
        wind(scope)
    elif product == "weather":
        collect_weather(scope)
    elif product == "reports":
        collect_reports(scope)
    elif product == "live":
        build_live_metadata()
    elif product == "smoke":
        smoke(scope, [-124.75, 32.35, -103.75, 45.25] if scope == "west" else [-116.25, 36.75, -101.85, 49.25])
    elif product == "satellite":
        satellite(scope, codes)
    elif product == "terrain":
        terrain(scope)
    elif product == "growth":
        states, _ = state_bounds(include_land_area=True, codes=codes)
        zones = [(name, project(geom, EQUAL_AREA), land) for name, geom, land in states]
        surveys = [row for name in data_names(f"{scope}-infrared-*.json") for row in read(name)]
        growth(scope, read(f"{scope}.json"), surveys, zones)
        drought(scope, codes)
    else:
        raise ValueError(f"Unknown product {product}")
