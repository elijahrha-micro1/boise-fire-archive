# Nine-state layer checklist

The archive spans July 1 through September 30, 2026. The map uses one replay clock in Boise local time.

| Boise baseline | Coverage in Idaho, Oregon, Washington, Colorado, Montana, Utah, California, Nevada, and Wyoming |
| --- | --- |
| Topography, state outlines, and town names | USGS topographic tiles and Census geography. Town labels remain above the thematic layers. |
| Reported fires and surveyed footprints | NIFC WFIGS incident origins and dated polygons. The later-footprint layer is optional. |
| Heat detections and active-area shading | NOAA HMS heat cells and published airborne infrared products. Recent heat is filled inside surveyed footprints and appears as points outside. |
| Earlier footprints and estimated growth | Persistent mapped scars and between-survey animations where dated geometry supports them. |
| Land area in mapped fire footprints | Unique area by state, clipped to the selected geography and measured in an equal-area projection. |
| Alternate satellite fire outlines | NASA FEDS estimates for gaps in agency mapping. |
| Observed and modeled smoke | NOAA HMS visible plumes and NOAA HRRR near-surface smoke analyses. |
| Weather and wind | ECMWF wind fields and point forecasts for the replay dates, plus airport observations from IEM. |
| Red downwind arrows | All eligible dated perimeters near the view when modeled wind and terrain are available. Land cover and terrain limit the modeled reach. |
| Aircraft and illustrated water or retardant | Weekly adsb.lol archives, role-shaped aircraft sprites, timed interpolation, and proximity-triggered illustrative spray. |
| Live aircraft | The 50-mile Boise view and a regional receiver search around each state. Availability depends on receiver coverage and the aircraft roster. |
| Ground resources | NIFC situation-report counts for personnel, crews, engines, and helicopters. Dated operations sheets supply published field positions. |
| Operations-map references | At least one georeferenced reference sheet in each state, with dated vector markers from published sheets where available. |
| Public-land closures and restrictions | Dated records and current agency feeds where published. Montana DNRC’s current restrictions are available alongside the historical closure snapshot. |
| Drought and fire acreage | Fourteen U.S. Drought Monitor releases, grouped against unique area first mapped while each weekly release was in effect. |
| Replay controls | Same date and time controls, 360× mode, and 90-second season playback across all selected states. |

## Verified archive counts

| State | Fire records | Perimeter versions | IR surveys | Digitized shifts | Daily resource rows | ADS-B fixes | Weather stations |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Idaho | 735 | 260 | 36 | 47 | 581 | 187,383 | 10 |
| Oregon | 1,390 | 373 | 57 | 28 | 1,178 | 181,030 | 7 |
| Washington | 1,103 | 426 | 133 | 45 | 848 | 128,312 | 11 |
| Montana | 1,428 | 330 | 67 | 41 | 477 | 55,067 | 9 |
| Colorado | 886 | 82 | 71 | 15 | 415 | 90,182 | 15 |
| Utah | 909 | 163 | 30 | 32 | 241 | 55,599 | 11 |
| California | 3,539 | 173 | 66 | 49 | 371 | 144,566 | 23 |
| Nevada | 671 | 274 | 33 | 10 | 204 | 59,735 | 10 |
| Wyoming | 411 | 219 | 7 | 10 | 75 | 12,979 | 13 |

Counts reflect published observations in this build. A situation-report row covers one incident and report date. Aircraft counts reflect retained fixes within the mapped state boundary. Counts can differ from the full-region feed because flights or polygons may cross boundaries.

## Publication gaps

- California, Nevada, and Wyoming have published infrared in all three replay months. California has digitized operation sheets in July, August, and September. The selected Nevada and Wyoming sheets cover August and September. Examples include Biscar, Hawk, and Moonshine. Source directories for each state span more incidents than the digitized set.

- Colorado has published infrared and digitized operations sheets in July and August in this build. Utah has infrared surveys in July and August and digitized shifts through September. Idaho, Oregon, Washington, and Montana have infrared products and digitized shifts across all three replay months. September fire perimeters, satellite heat, smoke, weather, and other replay layers remain available where their sources recorded activity.
- Closure archives cover selected jurisdictions. Road and trail order graphics can be published as lines, sites as points, and closure areas as polygons. Current Montana DNRC restrictions do not have a dated replay equivalent in that service. Historical geometry in Montana, California, Nevada, and Wyoming includes the intersection with the Region 4 archive. The captured snapshot includes 3 California, 4 Nevada, and 32 Wyoming dated orders or mapped order segments that intersect state boundaries.
- Crew symbols represent documented positions or assignments on the associated shift sheet. Aircraft sprites represent aircraft types and observed or interpolated positions. The spray animations illustrate proximity to the fire. These sources do not establish crew GPS paths or confirmed drops.
- Live mode currently offers aircraft and closures. Fire, smoke, drought, weather, and operations layers use the dated replay.

See the [source inventory](README.md#data-and-interpretation) for the public feeds and interpretation details.
