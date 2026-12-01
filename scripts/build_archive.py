"""Build the published Boise replay snapshot from public archives."""
import concurrent.futures
import csv
import datetime as dt
import io
import gzip
import json
import math
import re
import subprocess
import sys
import zipfile
from pathlib import Path
from urllib.parse import urlencode, urljoin
from zoneinfo import ZoneInfo

import shapefile

shapefile.VERBOSE = False
from pypdf import PdfReader
from pyproj import Geod
from shapely.geometry import Point, Polygon, box, mapping, shape
from shapely import make_valid

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public" / "data"
ARCHIVE = Path(sys.argv[1]) if len(sys.argv)>1 else ROOT / ".source-cache"
ARCHIVE.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)
BOISE = [-116.2023, 43.615]
MT = ZoneInfo("America/Boise")
START, END = dt.date(2026, 7, 1), dt.date(2026, 9, 30)
DAYS = [(START + dt.timedelta(days=i)).isoformat() for i in range((END-START).days+1)]
AFTER_END = (END + dt.timedelta(days=1)).isoformat()
GEOD = Geod(ellps="WGS84")
MILES = 50
RADII = [GEOD.fwd(*BOISE, bearing, MILES * 1609.344)[:2] for bearing in range(360)]
REGION = Polygon(RADII)
BOUNDS = REGION.bounds
INCIDENT = "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Incident_Locations/FeatureServer/0"
PERIMETER = "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters/FeatureServer/0"
IMSR = "https://www.nifc.gov/nicc/incident-information/imsr?page=0"
HMS = "https://satepsanone.nesdis.noaa.gov/pub/FIRE/web/HMS/"
MAPS = "https://ftp.wildfire.gov/public/incident_specific_maps/great_basin/2026/"
WEATHER = "https://archive-api.open-meteo.com/v1/archive"


def get(url, name, timeout=32):
    path = ARCHIVE / name
    if not path.exists():
        proc = subprocess.run(["curl", "-fsSL", "--retry", "1", "--max-time", str(timeout), url], capture_output=True)
        if proc.returncode:
            raise OSError(proc.stderr.decode().strip())
        path.write_bytes(proc.stdout)
    return path.read_bytes()


def write(name, value):
    (OUT / name).write_text(json.dumps(value, separators=(",", ":"), ensure_ascii=False))


def read(name):
    path = OUT / name
    packed = path.with_name(path.name + ".gz")
    if packed.is_file() and (not path.is_file() or packed.stat().st_mtime >= path.stat().st_mtime):
        return json.loads(gzip.decompress(packed.read_bytes()))
    return json.loads(path.read_bytes())


def data_names(pattern):
    return sorted({path.name.removesuffix(".gz") for template in (pattern, pattern + ".gz")
                   for path in OUT.glob(template)})


def timestamp(value):
    return dt.datetime.fromtimestamp(value/1000, dt.UTC).isoformat().replace("+00:00", "Z") if value else None


def local_day(value):
    return dt.datetime.fromtimestamp(value/1000, MT).date().isoformat() if value else None


def normalized(value):
    return re.sub("[^A-Z0-9]+", "", value.upper())


def polygon_only(geom):
    if geom.geom_type in ("Polygon","MultiPolygon"):
        return geom
    if geom.geom_type == "GeometryCollection":
        from shapely.ops import unary_union
        return unary_union([p for p in geom.geoms if p.geom_type in ("Polygon","MultiPolygon")])
    return Polygon()


def feature(geom, properties):
    return {"type": "Feature", "geometry": mapping(geom), "properties": properties}


def features(items):
    return {"type": "FeatureCollection", "features": items}


def fetch_wfigs(url, prefix, stem, bounds=BOUNDS):
    end_utc = dt.datetime.combine(dt.date.fromisoformat(AFTER_END), dt.time(), tzinfo=MT).astimezone(dt.UTC)
    sql = (f"{prefix}IncidentTypeCategory='WF' AND "
           f"{prefix}FireDiscoveryDateTime < TIMESTAMP '{end_utc:%Y-%m-%d %H:%M:%S}' AND "
           f"({prefix}FireDiscoveryDateTime >= TIMESTAMP '2026-01-01 00:00:00' OR "
           f"{prefix}FireOutDateTime >= TIMESTAMP '2026-07-01 06:00:00')")
    params = dict(f="geojson",where=sql,outFields="*",geometry=",".join(map(str,bounds)),
                  geometryType="esriGeometryEnvelope",inSR=4326,outSR=4326,
                  spatialRel="esriSpatialRelIntersects",geometryPrecision=6,
                  orderByFields="OBJECTID ASC",resultRecordCount=1000)
    rows = []
    while True:
        params["resultOffset"] = len(rows)
        result = json.loads(get(url+"/query?"+urlencode(params), f"{stem}-{END}-{len(rows)}.json"))
        if "features" not in result:
            raise ValueError(str(result))
        batch = result["features"]
        rows.extend(batch)
        if len(batch)<1000 and not result.get("exceededTransferLimit"):
            return rows
        if not batch:
            raise ValueError("WFIGS pagination stopped before it was complete")


def within_window(a,prefix):
    start=local_day(a.get(prefix+"FireDiscoveryDateTime"))
    end=local_day(a.get(prefix+"FireOutDateTime"))
    return start and start<=DAYS[-1] and (start>=DAYS[0] or (end and end>=DAYS[0]))


def incident_id(a,prefix):
    return (a.get(prefix+"IrwinID") or "").strip("{}").lower()


def incidence(a,prefix):
    key=incident_id(a,prefix)
    name=a[prefix+"IncidentName"]
    acres=a.get(prefix+"FinalAcres")
    if acres is None:
        acres=a.get(prefix+"IncidentSize")
    if acres is None:
        acres=a.get(prefix+"CalculatedAcres")
    return dict(id=key, name="Claremont" if name.upper().endswith(" ADA CO CLAREMONT") else name.title(),
                officialName=name,identifier=a.get(prefix+"UniqueFireIdentifier"), county=a.get(prefix+"POOCounty"),
                state=a.get(prefix+"POOState"), discovery=local_day(a.get(prefix+"FireDiscoveryDateTime")),
                discoveredAt=timestamp(a.get(prefix+"FireDiscoveryDateTime")),
                containedAt=timestamp(a.get(prefix+"ContainmentDateTime")),
                controlledAt=timestamp(a.get(prefix+"ControlDateTime")), out=local_day(a.get(prefix+"FireOutDateTime")),
                outAt=timestamp(a.get(prefix+"FireOutDateTime")), acres=acres,
                acreageKind="Final acres" if a.get(prefix+"FinalAcres") is not None else "Reported incident acres",
                personnel=a.get(prefix+"TotalIncidentPersonnel"), reportAt=timestamp(a.get(prefix+"ICS209ReportDateTime")),
                cause=a.get(prefix+"FireCause"))


def assemble_fires(region=REGION, stem=""):
    p_rows=fetch_wfigs(INCIDENT,"",stem+"incidents",region.bounds)
    a_rows=fetch_wfigs(PERIMETER,"attr_",stem+"perimeters",region.bounds)
    out = {}
    polygons=[]
    surveyed_ids = {
        incident_id(row["properties"], "attr_") or (row["properties"].get("poly_IRWINID") or "").strip("{}").lower()
        for row in a_rows
        if local_day(row["properties"].get("poly_PolygonDateTime")) in DAYS and row["geometry"]
    }
    for row in p_rows:
        a=row["properties"]
        g=row["geometry"]
        ident = incident_id(a, "")
        if not g or not ident or (not within_window(a, "") and ident not in surveyed_ids) or not region.covers(shape(g)):
            continue
        info=incidence(a,"")
        info["location"]=g["coordinates"][:2]
        info["locationKind"]="Reported origin"
        out[info["id"]]=info
    for row in a_rows:
        a=row["properties"]
        k=incident_id(a,"attr_") or (a.get("poly_IRWINID") or "").strip("{}").lower()
        if not k or not row["geometry"] or (k not in out and k not in surveyed_ids and not within_window(a,"attr_")):
            continue
        geom=polygon_only(make_valid(shape(row["geometry"])))
        if geom.is_empty or not region.intersects(geom):
            continue
        if k not in out:
            info=incidence(a,"attr_")
            info.update(id=k,location=list(geom.intersection(region).representative_point().coords[0]),locationKind="Perimeter reference point")
            out[k]=info
        captured=timestamp(a.get("poly_PolygonDateTime"))
        polygons.append(feature(geom.simplify(.00008,preserve_topology=True),dict(id=k,capturedAt=captured,
           captureDay=local_day(a.get("poly_PolygonDateTime")),updatedAt=timestamp(a.get("poly_DateCurrent")),
           gisAcres=a.get("poly_GISAcres"),sourceObject=a.get("OBJECTID"))))
    for info in out.values():
        lon,lat=info["location"]
        info["distanceMi"]=round(GEOD.inv(*BOISE,lon,lat)[2]/1609.344,1)
        info["startInWindow"]=DAYS[0]<=info["discovery"]<=DAYS[-1]
        info["perimeterVersions"]=sum(x["properties"]["id"]==info["id"] for x in polygons)
    return out,polygons


def noaa(day, region=REGION, aggregate=False):
    month=day[5:7]
    stamp=day.replace("-","")
    point_url=f"{HMS}Fire_Points/Text/2026/{month}/hms_fire{stamp}.txt"
    smoke_url=f"{HMS}Smoke_Polygons/Shapefile/2026/{month}/hms_smoke{stamp}.zip"
    hotspots,smoke=[],[]
    point_coverage=smoke_coverage=True
    west, south, east, north = region.bounds
    cells = set()
    try:
        raw=get(point_url,f"fire-{stamp}.txt").decode("ascii",errors="replace")
        for row in csv.DictReader(io.StringIO(raw),skipinitialspace=True):
            lon,lat=float(row["Lon"]),float(row["Lat"])
            if not (west <= lon <= east and south <= lat <= north):
                continue
            observed=dt.datetime.strptime(row["YearDay"].strip()+row["Time"].strip().zfill(4),"%Y%j%H%M").replace(tzinfo=dt.UTC).astimezone(MT)
            if observed.date().isoformat() not in DAYS:
                continue
            if not region.covers(Point(lon,lat)):
                continue
            if aggregate:
                cell = (round(lon/.025), round(lat/.025), observed.date(), observed.hour)
                if cell in cells:
                    continue
                cells.add(cell)
            hotspots.append([round(lon,5),round(lat,5),observed.isoformat(timespec="minutes"),row.get("Satellite","").strip(),row.get("Method","").strip()])
    except (OSError,ValueError,KeyError) as e:
        print(f"Hotspots {day}: {e}",file=sys.stderr)
        point_coverage=False
    try:
        z=zipfile.ZipFile(io.BytesIO(get(smoke_url,f"smoke-{stamp}.zip")))
        def part(suffix):
            return io.BytesIO(z.read(next(a for a in z.namelist() if a.lower().endswith(suffix))))
        reader=shapefile.Reader(shp=part(".shp"),shx=part(".shx"),dbf=part(".dbf"))
        bounds=box(*region.bounds)
        for item in reader.iterShapeRecords():
            if item.shape.shapeType==0 or not bounds.intersects(box(*item.shape.bbox)):
                continue
            geom=polygon_only(make_valid(shape(item.shape.__geo_interface__)).intersection(region))
            if geom.is_empty:
                continue
            props=item.record.as_dict()
            smoke.append(feature(geom.simplify(.001,preserve_topology=True),
                         {k.lower():str(v) for k,v in props.items() if k.lower() in {"density","start","end"}}))
    except (OSError,ValueError,KeyError,zipfile.BadZipFile,StopIteration) as e:
        print(f"Smoke {day}: {e}",file=sys.stderr)
        smoke_coverage=False
    return day,hotspots,smoke,point_coverage,smoke_coverage


def report_index():
    raw=get(IMSR,f"imsr-through-{END}.html").decode()
    pairs={}
    for path in re.findall(r'href="([^"]*/2026/[^"]*\.pdf)"',raw):
        match=re.search(r"(\d\d)(\d\d)2026",path)
        if match and (day := f"2026-{match[1]}-{match[2]}") in DAYS:
            pairs[day]=urljoin(IMSR,path)
    return pairs


def report(day_url):
    day,url=day_url
    pdf=PdfReader(io.BytesIO(get(url,f"imsr-{day}.pdf")))
    rows=[]
    for page in pdf.pages:
        text=page.extract_text(extraction_mode="layout")
        for line in text.splitlines():
            fields=re.split(r"\s{2,}",line.strip())
            if len(fields)<13 or not re.fullmatch(r"[A-Z]{2}-[A-Z0-9]{2,6}",fields[1]):
                continue
            # IMSR table uses aligned columns. Skip rows with missing fields that change column alignment.
            try:
                numbers=[int(fields[i].replace(",","")) for i in [2,4,7,9,10,11]]
            except ValueError:
                continue
            if fields[5] not in ("Ctn","Comp","Conf","PZP") or not 0<=numbers[1]<=100:
                continue
            rows.append(dict(day=day,url=url,name=fields[0].strip("* "),unit=fields[1],acres=numbers[0],
               contained=numbers[1],personnel=numbers[2],crews=numbers[3],engines=numbers[4],helicopters=numbers[5]))
    return day,rows


def historical_weather(index):
    points=[("Boise",43.615,-116.2023),("Foothills",43.77,-116.08),("West Valley",43.64,-116.71),
            ("Mountain Home",43.13,-115.69),("Idaho City",43.83,-115.83),("Owyhee",43.18,-116.58)]
    name,lat,lon=points[index]
    return modeled_weather(name, lat, lon, f"weather-ifs-{index}")


def modeled_weather(name, lat, lon, cache):
    fields="temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m"
    params=dict(latitude=lat,longitude=lon,start_date=DAYS[0],end_date=DAYS[-1],hourly=fields,timezone="America/Boise",
                temperature_unit="fahrenheit",wind_speed_unit="mph",models="ecmwf_ifs")
    body=json.loads(get(WEATHER+"?"+urlencode(params),f"{cache}-{END}.json"))
    return dict(name=name,location=[lon,lat],grid=[body["longitude"],body["latitude"]],hourly=body["hourly"])


def match_report(row, fires):
    name=normalized(row["name"])
    unit=normalized(row["unit"])
    candidates=[x for x in fires.values() if normalized(x["identifier"] or "").startswith("2026"+unit)
                and x["discovery"]<=row["day"] and (not x["out"] or x["out"]>=row["day"])]
    exact=[x for x in candidates if normalized(x["officialName"])==name]
    valid=exact or [x for x in candidates if len(name)>=4 and normalized(x["officialName"]).endswith(name)]
    return valid[0]["id"] if len(valid)==1 else None


def collect():
    fires,polygons=assemble_fires()
    region_geo=features([feature(REGION,{"miles":MILES})])
    reports=report_index()
    collected_report_days=[]
    points_by_day={day:[] for day in DAYS}
    smoke_days=[]
    smoke={day:features([]) for day in DAYS}
    point_days=[]
    weather=[]
    noaa_days=DAYS+[AFTER_END]  # UTC archive spills into last Boise evening.
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        jobs={pool.submit(noaa,day):"noaa" for day in noaa_days}
        jobs.update({pool.submit(report,item):"report" for item in reports.items()})
        jobs.update({pool.submit(historical_weather,i):"weather" for i in range(6)})
        staffing=[]
        for work in concurrent.futures.as_completed(jobs):
            kind=jobs[work]
            try:
                data=work.result()
                if kind=="noaa":
                    day,pts,plumes,point_ok,smoke_ok=data
                    if point_ok: point_days.append(day)
                    if smoke_ok: smoke_days.append(day)
                    for point in pts:
                        points_by_day[point[2][:10]].append(point)
                    if day in DAYS:
                        smoke[day]=features(plumes)
                elif kind=="report":
                    day,rows=data
                    collected_report_days.append(day)
                    for row in rows:
                        key=match_report(row,fires)
                        if key:
                            staffing.append(dict(row,id=key))
                else:
                    weather.append(data)
            except Exception as e:
                print(f"{kind}: {e}",file=sys.stderr)
    roster=sorted(fires.values(),key=lambda f:(f["discovery"],f["name"]))
    summary=dict(start=DAYS[0],end=DAYS[-1],timezone="America/Boise",center=BOISE,radiusMi=MILES,
                 incidents=len(roster),starts=sum(x["startInWindow"] for x in roster),footprints=len({p["properties"]["id"] for p in polygons}),
                 perimeterVersions=len(polygons),hotspots=sum(map(len,points_by_day.values())),
                 hotspotArchiveDates=sorted(point_days),smokeArchiveDates=sorted(set(smoke_days)&set(DAYS)),
                 reportDates=sorted(collected_report_days),matchedReports=len(staffing),weatherSites=len(weather),
                 sources=dict(incidents=INCIDENT,perimeters=PERIMETER,reports=IMSR,hms=HMS,weather="https://open-meteo.com/en/docs/historical-weather-api"),
                 retrievedOn=dt.datetime.now(dt.UTC).date().isoformat())
    write("archive.json",dict(coverage=summary, region=region_geo, incidents=roster,
        reports=sorted(staffing,key=lambda x:(x["day"],x["id"])), weather=sorted(weather,key=lambda x:x["name"]),
        perimeters=features(polygons), hotspots={day:sorted(rows,key=lambda row:row[2]) for day,rows in points_by_day.items()},
        smoke=dict(sorted(smoke.items()))))
    print({k:v for k,v in summary.items() if k not in ("sources","hotspotArchiveDates","smokeArchiveDates","reportDates")})
    print("Archive days:",len(point_days),len(smoke_days),len(collected_report_days))
    print("Staffing incidents:",sorted({r["name"] for r in staffing}))


if __name__=="__main__":
    collect()
