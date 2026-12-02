# Boise Fire Archive

A public wildfire replay for July 1 through September 30, 2026 across Idaho, Oregon, Washington, Colorado, Montana, Utah, Wyoming, Nevada, and California. The opening view is Claremont on July 23 at 3:33 PM MDT. Use Coverage to toggle any mix of states, select all nine, or return to the Boise area. Shared URLs accept a comma-separated list, such as `?view=california,nevada`. See the [nine-state layer checklist](COVERAGE.md) for archive counts and gaps. All views use Boise local time. The speed menu includes 360× and a 90-second full-season playback through September 30.

## Run and deploy

Node.js 22 or newer. No npm dependencies or credentials are required for the checked-in archive.

```sh
node server.mjs
```

Open [localhost:4182](http://localhost:4182). Set `PORT` to override the default. The included [Render Blueprint](render.yaml) defines a free Node web service, with `npm run check`, `npm start`, and `/api/health`. Live aircraft uses the same state toggles and retains the newest received position per airframe when receiver searches overlap. State searches can include nearby border areas and availability varies with receiver coverage. It is requested on demand from [adsb.fi](https://adsb.fi/) or [adsb.lol](https://www.adsb.lol/docs/open-data/api) and cached for five minutes. Live mode also checks public-land closures. Fire, smoke, weather, and shift layers are dated replay data. The archive remains usable during a live feed outage.

## Data and interpretation

| Layer | Source and coverage |
|---|---|
| Terrain | [USGS National Map Topo](https://www.usgs.gov/faqs/what-are-base-map-services-or-urls-used-national-map) |
| Fire records and mapped footprints | [NIFC WFIGS](https://www.nifc.gov/fire-information/maps). July–September incident origins and intersecting footprints, plus earlier records with a documented overlapping date. State outlines use [Census cartographic boundaries](https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.2025.html). The optional retrospective layer can display footprints captured after the chosen time. Independent [Washington DNR incident records](https://gis.dnr.wa.gov/site3/rest/services/Public_Wildfire/WADNR_PUBLIC_WD_WildFire_Data/MapServer/1) corroborate matching incidents and add distinct reported origins. |
| Supplementary satellite outlines | [NASA FEDS](https://gis.earthdata.nasa.gov/portal/home/item.html?id=e2e14a2a640b404c903976b2fb4467f8). Dashed amber outlines show VIIRS-derived estimates during gaps in agency mapping. They expire within 24 hours or at substantial overlap with a dated agency footprint. They are excluded from the acreage counter. |
| Infrared | Forest Service heat and perimeter surveys for [Claremont](https://ftp.wildfire.gov/public/incident_specific_maps/great_basin/2026/2026_Claremont/IR/), [Crooked](https://ftp.wildfire.gov/public/incident_specific_maps/great_basin/2026/2026_Crooked/IR/), [Coleman Creek](https://ftp.wildfire.gov/public/incident_specific_maps/pacific_nw/2026_Incidents_Oregon/2026_ColemanCreek/IR/), and selected [Washington incidents](https://ftp.wildfire.gov/public/incident_specific_maps/pacific_nw/2026_Incidents_Washington/). The regional replay also includes archived [Grasshopper](https://ftp.wildfire.gov/public/incident_specific_maps/pacific_nw/2026_Incidents_Oregon/2026_Grasshopper/IR/), [Colorado](https://ftp.wildfire.gov/public/incident_specific_maps/rocky_mtn/2026/), [Montana](https://ftp.wildfire.gov/public/incident_specific_maps/n_rockies/2026/), and [Utah](https://ftp.wildfire.gov/public/incident_specific_maps/great_basin/2026/) products. Heat shading uses the latest survey up to 36 hours old. |
| Heat and smoke | [NOAA Hazard Mapping System](https://www.ospo.noaa.gov/products/land/hms.html). Heat detections from the last six hours paint estimated activity inside the dated footprint and remain points outside it. The typical radius of an estimated heat zone is 650 meters. The default gray-violet smoke layer uses the start and end timestamps of NOAA satellite observation windows. A plume can drift away from its source. The optional [NOAA HRRR analysis archive](https://mesowest.utah.edu/html/hrrr/) models near-surface smoke at six-hour snapshots. This provides context when a visible-plume polygon is missing. |
| Footprint and growth | Dated polygons accumulate in dark gray. Later surveys can change the perimeter without removing previous coverage. Estimated growth advances into the next footprint when surveys are at most seven days apart. A distance grid gives each newly covered pixel an estimated arrival time. The land counter uses dated geometries, clipped by coverage, dissolved to count overlapping acres once, and measured in an equal-area projection. The totals include mapped carryover incidents. The estimate may include unburned areas and undetected heat. |
| Fire weather | Hourly 10 m ECMWF IFS winds from the [Open-Meteo historical archive](https://open-meteo.com/en/docs/historical-weather-api). Modeled flow animates downwind and uses color to indicate speed. A map probe reports interpolated wind at a selected point. Separate badges show archived [IEM ASOS/METAR observations](https://mesonet.agron.iastate.edu/request/download.phtml). The Boise model grid has finer spacing than the regional grid. |
| Downwind exposure | Optional red arrows mark modeled downwind areas for active fires with dated perimeters near the view, including at overview zoom. The selected incident does not limit the overlay. Hourly ECMWF winds steer a one-to-five-mile search beyond the dated perimeter. [Mapzen elevation](https://registry.opendata.aws/terrain-tiles/) and [USGS 2025 Annual NLCD](https://www.usgs.gov/centers/eros/news/annual-nlcd-collection-12-now-available) reduce reach over bare ground or steep downhill terrain and break the modeled surface path at open water and perennial ice. The terrain grid samples every 0.004° and can miss narrow features. This is a directional screen and does not model ember transport. |
| Ground resources | [NIFC daily situation reports](https://www.nifc.gov/nicc/incident-information/imsr?page=0) supply incident totals. Published divisions and sites for the replay date appear across the map. The incident panel shows the latest mapped coverage and can jump to another incident’s next mapped date or open the source PDF. Selected source sheets have an optional georeferenced overlay. Unit GPS and ground travel paths are unavailable in the public products. |
| Public-land closures and restrictions | Dated orders and geometry from [USFS Region 4](https://apps.fs.usda.gov/fsgisx02/rest/services/r04/R04_Alerts_And_Closures_01/MapServer/0), [USFS Region 6](https://services1.arcgis.com/gGHDlz6USftL5Pau/ArcGIS/rest/services/R06_FireClosureOrders_PublicView/FeatureServer), and [BLM](https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/BLM_Fire_Closures_view/FeatureServer/2), plus current [Montana DNRC fire restrictions](https://www.mtfireinfo.org/pages/restrictions). Each popup links to its source. Legal and geographic coverage varies by jurisdiction. |
| Drought | [U.S. Drought Monitor](https://droughtmonitor.unl.edu/About/WhatistheUSDM.aspx). The optional overlay switches at the Thursday 8:30 AM ET release. The inspector compares newly mapped acres by drought class through the replay time, within the selected view and release week. Preseason footprints, interpolated growth, and satellite-only outlines are excluded. Classification uses equal-area intersections of the same non-overlapping dated footprint pieces used by the land-area counter. Display polygons are simplified. |
| Aircraft | [adsb.lol](https://www.adsb.lol/docs/open-data/historical) observations queried through [ADSB Exposed](https://adsb.exposed/), sampled at 20-second intervals. Registrations/types/operators and some tanker-pattern callsigns define the roster. The archive skips ground returns. Replay positions are estimated along straight legs between observations up to 90 seconds apart. The dashed portion shows the estimated progress along the current leg. Longer gaps break the path, and a faded last fix can remain for up to 30 seconds. The full-season mode also shows earlier fixes for up to two replay hours. Use Jump to next recorded fix to skip gaps. Proximity is measured from the mapped perimeter where available, with a four-mile origin fallback. Aircraft type and mission assignment are separate evidence. |
| Spray | Continuous illustrative water and crimson retardant play for the corresponding aircraft types over a dated perimeter or recent observed heat, including detections outside a mapped fire. Beyond the perimeter edge, water extends ½ mile and retardant extends ¼ mile. Actual drops require separate documentation. |

The derived aircraft databases are distributed under the [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) with attribution to adsb.lol. Download the [Boise file](public/data/aircraft.json) or the weekly `pnw-air-*.json` and `mtn-air-*.json` files in [public/data](public/data). Original source terms apply to other layers. The public site links to the dated sources in context.

## App architecture

```mermaid
flowchart LR
    A["NIFC, Forest Service, and Washington DNR"] --> P["Python archive builders"]
    B["NOAA HMS, HRRR, and NASA FEDS"] --> P
    C["ADS-B history and weather archives"] --> P
    T["Mapzen elevation and USGS land cover"] --> P
    P --> G["GitHub: dated JSON, geometry, and imagery"]
    G --> R["Render: Node.js HTTP server"]
    L["adsb.fi / adsb.lol live receivers"] --> R
    R --> U["Browser: JavaScript replay clock"]
    U --> F["Leaflet and Canvas: fire, smoke, ground, and aircraft"]
    U --> W["Wind and optional downwind highlighting"]
    X["USGS topo map tiles"] --> F
```

Python prepares the archived layers and the optional terrain tiles offline. GitHub versions those snapshots with the application. Render runs the Node.js server, which serves compressed files and provides the cached live-aircraft endpoint. HTML, CSS, and JavaScript run the app in the browser. Leaflet handles geographic navigation and markers, and Canvas renders burn scars, interpolated growth, and wind. The replay uses static files and does not require a database.

## Storage and restarts

The replay uses the Git-versioned files in `public/data/` as its durable archive. Render serves the files from the deployed revision. The server keeps file responses and the latest live ADS-B sample in memory. A restart clears those caches. Archive requests read the deployed files again, and the next live-aircraft request refreshes the sample from its upstream feed.

The public-land closure endpoint checks the live sources at most every 15 minutes. The repository's scheduled workflow captures changed orders in Git and keeps the latest saved snapshot available for fallback on Render. A successful capture contains each provider’s published results for the requested area and date filter. Earlier captures are retained in Git history. The frozen 2026 replay snapshot is separate.

Use free Neon Postgres in Oregon if a future feature needs to save records across Render restarts. Create a dedicated Neon project for Boise Fire Archive and scope its `DATABASE_URL` secret to the map's Render service. Keep the replay files in Git so deployments can reproduce the historical layers from a known revision.

## Rebuild the data

The snapshot ships with the app. To rebuild it, install the Python dependencies and run the fetchers with a local cache. Collection requires reachable upstream archives and can take several minutes.

```sh
python3 -m venv .venv
.venv/bin/pip install -r scripts/requirements.txt
.venv/bin/python scripts/build_archive.py
.venv/bin/python scripts/build_aircraft.py
.venv/bin/python scripts/build_ops_map.py
.venv/bin/python scripts/build_fire_layers.py
.venv/bin/python scripts/build_work_areas.py
.venv/bin/python scripts/build_pnw_archive.py
.venv/bin/python scripts/build_state_fire_records.py
.venv/bin/python scripts/build_pnw_aircraft.py
.venv/bin/python scripts/build_wind_grid.py
.venv/bin/python scripts/build_regional_infrared.py
.venv/bin/python scripts/build_regional_weather.py
.venv/bin/python scripts/build_mountain_incident_maps.py .source-cache oregon
.venv/bin/python scripts/build_fire_growth.py
.venv/bin/python scripts/build_drought.py
.venv/bin/python scripts/build_satellite_perimeters.py
.venv/bin/python scripts/build_modeled_smoke.py
.venv/bin/python scripts/build_spread_terrain.py
```

Each script accepts a cache directory as its first argument. If omitted, it uses `.source-cache`. Archived upstream records can be revised after publication. To rebuild regional shift labels, run `.venv/bin/python scripts/build_regional_shifts.py` on macOS with Swift and Vision available. The public website serves the checked-in JSON files without Python or Swift.

For the Rocky Mountains, build the base archive before the incident products and derived layers. The named stages can be run independently once their inputs exist.

```sh
.venv/bin/python scripts/build_mountain_archive.py .source-cache archive
.venv/bin/python scripts/build_mountain_incident_maps.py .source-cache
.venv/bin/python scripts/build_mountain_archive.py .source-cache growth
for layer in aircraft wind weather smoke satellite terrain live; do
  .venv/bin/python scripts/build_mountain_archive.py .source-cache "$layer"
done
.venv/bin/python scripts/pack_replay.py .source-cache
node forest-closures.mjs --replay
node forest-closures.mjs
```

The regional archive files are committed as precompressed JSON. Run the packer after regenerating inputs so the served files reflect the new source data. The operations-sheet stage uses macOS Vision to read labels from georeferenced PDFs. The replay displays their published shift positions. Resource counts come from the incident situation reports when available.
