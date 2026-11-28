# Boise Fire Archive

A public wildfire replay for July and August 2026 within 50 statute miles of downtown Boise, Idaho. The opening view is Claremont on July 23 at 3:33 PM MDT. Use the season and clock sliders to read the archive in Boise local time. Press Play for continuous replay at 10× by default, with 1×, 30×, and 60× also available. Select dated operations maps in the Claremont and Crooked incident records. The current aviation view is separate from the historical record.

## Run and deploy

Node.js 22 or newer. No npm dependencies or credentials are required for the checked-in archive.

```sh
node server.mjs
```

Open [localhost:4182](http://localhost:4182). Set `PORT` to override the default. The included [Render Blueprint](render.yaml) defines a free Node web service, with `npm run check`, `npm start`, and `/api/health`. The current ADS-B feed is requested on demand from [adsb.fi](https://adsb.fi/) or [adsb.lol](https://www.adsb.lol/docs/open-data/api) and cached for five minutes. The archive remains usable during a live feed outage.

## Data and interpretation

| Layer | Source and coverage |
|---|---|
| Terrain | [USGS National Map Topo](https://www.usgs.gov/faqs/what-are-base-map-services-or-urls-used-national-map) |
| Fire records and mapped footprints | [NIFC WFIGS](https://www.nifc.gov/fire-information/maps). In-window origins, in-window fires intersecting the circle, and earlier fires with a documented overlapping date. The optional retrospective layer can display footprints captured after the chosen time. |
| Heat and smoke | [NOAA Hazard Mapping System](https://www.ospo.noaa.gov/products/land/hms.html). Heat detections appear through the replay time. Smoke is a UTC daily composite and measures visible plume extent. Multiple detections can belong to a single incident. |
| Fire weather | [Open-Meteo historical archive](https://open-meteo.com/en/docs/historical-weather-api), ECMWF IFS fields. Hourly surface estimates from six requested sites. |
| Ground resources | [NIFC daily situation reports](https://www.nifc.gov/nicc/incident-information/imsr?page=0). Incident totals are pinned at the recorded reference point. Dated overlays use official [Claremont](https://ftp.wildfire.gov/public/incident_specific_maps/great_basin/2026/2026_Claremont/Products/) and [Crooked](https://ftp.wildfire.gov/public/incident_specific_maps/great_basin/2026/2026_Crooked/products/) GeoPDFs. The [July 12 Claremont day-shift map](https://ftp.wildfire.gov/public/incident_specific_maps/great_basin/2026/2026_Claremont/Products/20260712/ops_arch_e_land_20260711_2137_Claremont_ID1AX000618_0712day.pdf) shows planned work areas. Public individual crew GPS is unavailable. |
| Aircraft | [adsb.lol](https://www.adsb.lol/docs/open-data/historical) observations queried through [ADSB Exposed](https://adsb.exposed/), sampled at 20-second intervals. Registrations/types/operators and some tanker-pattern callsigns define the roster. The archive skips ground returns. Replay positions are estimated along straight legs between observations up to 90 seconds apart. The dashed portion shows the estimated progress along the current leg. Longer gaps break the path, and a faded last fix can remain for up to 30 seconds. Proximity indicates a four-mile distance from an incident reference point. |
| Spray | Optional illustrative blue water and crimson retardant are triggered by aircraft type and incident proximity. They are illustrative effects and do not record actual drops. |

The [derived aircraft database](public/data/aircraft.json) is distributed under the [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) with attribution to adsb.lol. Original source terms apply to other layers. The public site links to the dated sources in context.

## Rebuild the data

The snapshot ships with the app. To rebuild it, install the Python dependencies and run the fetchers with a local cache. Collection requires reachable upstream archives and can take several minutes.

```sh
python3 -m venv .venv
.venv/bin/pip install -r scripts/requirements.txt
.venv/bin/python scripts/build_archive.py
.venv/bin/python scripts/build_aircraft.py
.venv/bin/python scripts/build_ops_map.py
```

Each script accepts a cache directory as its first argument. If omitted, it uses `.source-cache`. Archived upstream records can be revised after publication.
