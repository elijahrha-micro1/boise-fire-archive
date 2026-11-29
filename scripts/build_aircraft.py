"""Build the ADS-B archive subset using the public ADS-B Exposed query endpoint.
Only redistribute the openly licensed adsb.lol rows. Operator/type rules trade
coverage for specificity. Fire or drop assignments are never derived here.
"""
import datetime as dt
import json
import math
from urllib.parse import urlencode

from shapely.geometry import Point
from build_archive import AFTER_END, REGION, DAYS, MT, get, write

HOST = "https://kvzqttvc2n.eu-west-1.aws.clickhouse-staging.com/"

def mercator_x(lon):
    return int((lon+180)/360*4294967295)

def mercator_y(lat):
    return int((.5-math.asinh(math.tan(math.radians(lat)))/(2*math.pi))*4294967295)

classification = """
multiIf(
  t IN ('CL2T','CL21','CL41') AND match(upper(ownOp),'BRIDGER|AERO.FLITE'), 'Scooper',
  t IN ('B461','B462','RJ85','C130','B733','B737') AND match(upper(ownOp),'AERO.FLITE|NEPTUNE|COULSON'), 'Large tanker',
  t = 'MD87' AND match(upper(ownOp),'CORSAIR TWO|AERO AIR|ERICKSON'), 'Large tanker',
  t = 'DC10' AND match(upper(ownOp),'BC AIRCRAFT LEASING|10 TANKER'), 'Large tanker',
  t = 'AT8T' AND match(upper(ownOp),'DAUNTLESS|BOMBERO'), 'Single-engine tanker or scooper',
  t = 'AT8T' AND match(trim(aircraft_flight),'^(T[0-9]{3}|TKR[0-9]+|SCPR[0-9]+)$'), 'Single-engine tanker or scooper',
  t = 'S64' AND match(upper(ownOp),'SILLER|HELICOPTER EXPRESS|LEASECO'), 'Heavy helicopter',
  t IN ('AC68','AC90','BE20','PC12','C550','K100','DHC6','SH36') AND match(upper(ownOp),'BRIDGER|NEPTUNE|COULSON|AERO.FLITE|CO FIRE AVIATION|FOREST SERVICE.*FIRE'), 'Support aircraft',
  ''
)
"""
def collect(region, first, last, cache):
    west, south, east, north = region.bounds
    extent = (f"mercator_x BETWEEN {mercator_x(west)} AND {mercator_x(east)} "
              f"AND mercator_y BETWEEN {mercator_y(north)} AND {mercator_y(south)}")
    sql=f"""
    WITH {classification} AS role
    SELECT toUnixTimestamp64Milli(time), r, t, ownOp, trim(aircraft_flight),role,
     round(lon,5),round(lat,5),altitude, round(track_degrees),round(ground_speed)
    FROM planes_mercator
    WHERE date BETWEEN '{first}' AND '{last}'
     AND time >= toDateTime('{first} 06:00:00','UTC')
     AND time < toDateTime('{last} 06:00:00','UTC')
     AND {extent}
     AND data_source='adsb.lol' AND r != '' AND role != ''
     AND altitude > 0
    ORDER BY time
    LIMIT 1 BY r,toStartOfInterval(time, INTERVAL 20 SECOND)
    FORMAT JSONCompact
    """
    content = json.loads(get(HOST + "?" + urlencode(dict(user="website", query=sql)), cache, timeout=110))
    days = {day: {} for day in DAYS if first <= day < last}
    for stamp, registration, model, operator, callsign, role, lon, lat, altitude, heading, speed in content["data"]:
        if not region.covers(Point(lon, lat)):
            continue
        local = dt.datetime.fromtimestamp(int(stamp)/1000, dt.UTC).astimezone(MT)
        day = local.date().isoformat()
        if day not in days:
            continue
        track = days[day].setdefault(registration, dict(registration=registration, model=model, operator=operator,
                                                      role=role, callsigns=[], points=[]))
        if callsign and callsign not in track["callsigns"]:
            track["callsigns"].append(callsign)
        second = local.hour*3600 + local.minute*60 + local.second
        track["points"].append([second, lon, lat, altitude, heading, speed])
    observations = sum(len(t["points"]) for day in days.values() for t in day.values())
    coverage = dict(archiveDays=list(days), nonemptyDays=[day for day in days if days[day]],
                    aircraft=len({key for day in days.values() for key in day}), observations=observations,
                    license="ODbL 1.0", source="https://www.adsb.lol/docs/open-data/historical",
                    queryHost="https://adsb.exposed/")
    return dict(coverage=coverage, days={day: sorted(records.values(), key=lambda row: row["registration"])
                                        for day, records in days.items()})


if __name__ == "__main__":
    archive = collect(REGION, DAYS[0], "2026-09-01", "aircraft-observations.json")
    september = collect(REGION, "2026-09-01", AFTER_END, f"aircraft-september-{AFTER_END}.json")
    archive["days"].update(september["days"])
    coverage = archive["coverage"]
    coverage["archiveDays"] = sorted(archive["days"])
    coverage["nonemptyDays"] = [day for day, tracks in archive["days"].items() if tracks]
    coverage["aircraft"] = len({track["registration"] for tracks in archive["days"].values() for track in tracks})
    coverage["observations"] += september["coverage"]["observations"]
    write("aircraft.json", archive)
    print(f"{archive['coverage']['observations']:,} ADS-B positions.")
