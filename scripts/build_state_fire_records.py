"""Connect independent public Washington DNR records to the regional incident layer."""

import datetime as dt
import json
import re
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from build_archive import DAYS, GEOD, MT, OUT, get, write

DNR = ("https://gis.dnr.wa.gov/site3/rest/services/Public_Wildfire/"
       "WADNR_PUBLIC_WD_WildFire_Data/MapServer/1")
PACIFIC = ZoneInfo("America/Los_Angeles")


def timestamp(when, clock):
    if not when:
        return None, None, None
    day = dt.datetime.fromtimestamp(when / 1000, tz=PACIFIC).date()
    clock = str(clock or "").strip().zfill(4)
    if not re.fullmatch(r"[0-9]{4}", clock) or clock == "0000":
        # Only use the calendar date when the originating system omits the clock.
        return day.isoformat(), None, None
    hour, minute = int(clock[:2]), int(clock[2:])
    if hour > 23 or minute > 59:
        return day.isoformat(), None, None
    local = dt.datetime.combine(day, dt.time(hour, minute), PACIFIC)
    return local.astimezone(MT).date().isoformat(), local.astimezone(dt.UTC).isoformat(), local.timestamp()


def order_number(value):
    text = (value or "").strip().upper()
    state = re.fullmatch(r"(WA)-([A-Z0-9]+)-(2026)-(\d+)", text)
    if state:
        return state[3], state[1] + state[2], int(state[4])
    federal = re.fullmatch(r"(2026)-(WA[A-Z0-9]+)-(\d+)", text)
    if federal:
        return federal[1], federal[2], int(federal[3])
    return None


def name_key(value):
    return re.sub(r"[^a-z0-9]", "", (value or "").casefold())


def collect():
    arc_query = dict(where="DSCVR_DT >= timestamp '2026-06-30 00:00:00' AND "
                     "DSCVR_DT < timestamp '2026-10-02 00:00:00' AND FIREEVNT_CLASS_LABEL_NM = 'WF'",
                     outFields="FIREEVENT_ID,INCIDENT_NM,COUNTY_LABEL_NM,DSCVR_DT,DSCVR_TM,CONTROL_DT,CONTROL_TM,"
                               "FIRE_OUT_DT,FIRE_OUT_TM,ACRES_BURNED,FIREGCAUSE_LABEL_NM,RES_ORDER_NO,NON_DNR_RES_ORDER_NO",
                     outSR=4326, orderByFields="DSCVR_DT,FIREEVENT_ID", f="json")
    url = DNR + "/query?" + urlencode(arc_query)
    response = json.loads(get(url, "wa-dnr-2026-jul-sept-v2.json"))
    if "features" not in response or response.get("exceededTransferLimit"):
        raise ValueError(f"Incomplete DNR response: {response.get('error')}")
    federal = [row for row in json.loads((OUT / "pnw.json").read_text())["incidents"] if row["state"] == "US-WA"]
    orders = {key: fire for fire in federal if (key := order_number(fire["identifier"]))}
    linked, extra = {}, []
    unresolved = 0
    for row in response["features"]:
        a, point = row["attributes"], row.get("geometry")
        day, discovered, when = timestamp(a["DSCVR_DT"], a["DSCVR_TM"])
        if day not in DAYS or not point:
            continue
        lon, lat = round(point["x"], 6), round(point["y"], 6)
        if not -125 <= lon <= -116 or not 45.5 <= lat <= 49.1:
            continue
        name = a["INCIDENT_NM"] or "Unnamed Washington DNR incident"
        key = order_number(a["RES_ORDER_NO"])
        exact = orders.get(key) or orders.get(order_number(a["NON_DNR_RES_ORDER_NO"]))
        candidates = []
        for fire in federal:
            day_gap = abs((dt.date.fromisoformat(day) - dt.date.fromisoformat(fire["discovery"])).days)
            if day_gap > 1:
                continue
            distance = GEOD.inv(lon, lat, *fire["location"])[2]
            reported = dt.datetime.fromisoformat(fire["discoveredAt"]).timestamp() if fire.get("discoveredAt") else None
            hours = abs(reported - when) / 3600 if reported and when else day_gap * 24
            if distance <= 10_000 and hours <= 24:
                candidates.append((fire, distance))
        names = [fire for fire, distance in candidates if name_key(fire["name"]) == name_key(name)
                 and (distance <= 3200 or len(name_key(name)) >= 6)]
        source_id = int(a["FIREEVENT_ID"])
        if exact or len(names) == 1:
            fire = exact or names[0]
            linked[fire["id"]] = source_id
            continue
        if any(distance <= 1600 for _, distance in candidates):
            unresolved += 1
            continue
        out, out_at, _ = timestamp(a["FIRE_OUT_DT"], a["FIRE_OUT_TM"])
        _, controlled, _ = timestamp(a["CONTROL_DT"], a["CONTROL_TM"])
        extra.append(dict(id=f"wa-dnr-{source_id}", name=name.title(), location=[lon, lat],
                          county=(a["COUNTY_LABEL_NM"] or "").title(), state="US-WA", discovery=day, discoveredAt=discovered,
                          identifier=a["RES_ORDER_NO"], controlledAt=controlled, out=out, outAt=out_at,
                          acres=a["ACRES_BURNED"], acreageKind="Washington DNR reported acres",
                          cause=a["FIREGCAUSE_LABEL_NM"], stateRecord=source_id))
    write("wa-dnr-incidents.json", dict(linked=linked, additional=extra))
    print(f"Washington DNR source overlap: {len(linked)} linked, {len(extra)} additional, {unresolved} possible duplicates held out")


if __name__ == "__main__":
    collect()
