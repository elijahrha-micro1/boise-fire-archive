"""Archive local modeled fire weather at regional stations and large incidents."""

from concurrent.futures import ThreadPoolExecutor
import json

from build_archive import DAYS, OUT, modeled_weather, write

if __name__ == "__main__":
    region = json.loads((OUT / "pnw.json").read_text())
    sites = {row["id"]: (row["name"], *reversed(row["location"])) for row in region["stations"]}
    names = {"Little Giant", "Kaiser Canyon", "Sinlahekin", "Ptarmigan", "Colwash", "Modrite", "Goat", "Three Queens",
             "Big Grass", "Coleman Creek", "0445 Crosswhite", "Crooked", "Doublesprings"}
    for row in region["incidents"]:
        if row["name"] in names:
            sites[row["identifier"]] = (row["name"], *reversed(row["location"]))

    def collect(entry):
        ident, (name, lat, lon) = entry
        result = modeled_weather(name, lat, lon, "wa-weather-" + ident)
        if len(result["hourly"]["time"]) != 24 * len(DAYS):
            raise ValueError("Incomplete model hours for " + name)
        return result

    with ThreadPoolExecutor(max_workers=4) as pool:
        result = list(pool.map(collect, sites.items()))
    write("regional-weather.json", result)
    print(len(result), "regional model sites")
