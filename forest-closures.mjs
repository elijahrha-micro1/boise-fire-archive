import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const r4 = 'https://apps.fs.usda.gov/fsgisx02/rest/services/r04/R04_Alerts_And_Closures_01/MapServer/0';
const r6 = 'https://services1.arcgis.com/gGHDlz6USftL5Pau/ArcGIS/rest/services/R06_FireClosureOrders_PublicView/FeatureServer';
const blm = 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/BLM_Fire_Closures_view/FeatureServer/2';
const dnrc = 'https://services2.arcgis.com/DRQySz3VhPgOv7Bo/arcgis/rest/services/Fire_Restrictions_by_Jurisdiction_Update_-_Read_Only_view/FeatureServer/3';
const seasonStart = Date.parse('2026-07-01T06:00:00Z');
const seasonEnd = Date.parse('2026-10-01T06:00:00Z');
const datedOrders = "ClosureStartDate IS NOT NULL AND (ClosureEndDate >= TIMESTAMP '2026-07-01 06:00:00' OR (ClosureEndDate IS NULL AND ClosureStatus='Active'))";

const sources = [
  { id: 'r4', url: r4, where: '1=1', bounds: '-125,32.4,-103.8,49.05', oid: 'objectid',
    fields: 'objectid,forestname,ordername,ordernum,ordertype,temporaltype,startdate,enddate,rescinddate,signeddate,hyperlink',
    normalize(p) {
      const end = Math.min(p.enddate ?? Infinity, p.rescinddate ?? Infinity);
      return { id: p.objectid, title: p.ordername, number: p.ordernum, forest: p.forestname,
        category: p.ordertype, schedule: p.temporaltype, start: p.startdate ?? p.signeddate,
        end: Number.isFinite(end) ? end : null, url: p.hyperlink };
    }
  },
  ...[0, 1, 2].map(layer => ({
    id: 'r6-' + layer, url: r6 + '/' + layer, where: datedOrders, oid: 'OBJECTID',
    fields: 'OBJECTID,ForestUnit,ClosureOrderName,ClosureOrderNumber,ClosureDescription,ClosureStatus,ClosureStartDate,ClosureEndDate,ClosureURLlink',
    normalize(p) {
      return { id: p.OBJECTID, title: p.ClosureOrderName, number: p.ClosureOrderNumber, forest: p.ForestUnit,
        category: 'Forest Service closure', start: p.ClosureStartDate, end: p.ClosureEndDate,
        status: p.ClosureStatus, description: p.ClosureDescription, url: p.ClosureURLlink };
    }
  })),
  { id: 'blm', url: blm, where: datedOrders, oid: 'OBJECTID',
    fields: 'OBJECTID,District,ClosureOrderName,ClosureOrderNumber,ClosureDescription,ClosureStatus,ClosureStartDate,ClosureEndDate,ClosureURLlink',
    normalize(p) {
      return { id: p.OBJECTID, title: p.ClosureOrderName, number: p.ClosureOrderNumber, forest: p.District,
        category: 'BLM closure', start: p.ClosureStartDate, end: p.ClosureEndDate,
        status: p.ClosureStatus, description: p.ClosureDescription, url: p.ClosureURLlink };
    }
  },
  { id: 'dnrc', url: dnrc, oid: 'OBJECTID',
    where: "RestrictionType IS NOT NULL AND UPPER(RestrictionType) NOT LIKE '%NONE%' AND UPPER(RestrictionType) NOT LIKE '%NO RESTRICTION%'",
    fields: 'OBJECTID,RestrictionType,JurisdictionalUnitName,AreaName,Restriction_Document',
    normalize(p) {
      const type = p.RestrictionType?.trim();
      if (!type || /none|no restriction/i.test(type)) return null;
      return { id: p.OBJECTID, title: type, forest: p.JurisdictionalUnitName || p.AreaName,
        category: 'Montana fire restriction', currentOnly: true, start: 0, end: null,
        url: p.Restriction_Document || 'https://www.mtfireinfo.org/pages/restrictions' };
    }
  }
];

async function queryOrders(source) {
  const query = new URLSearchParams({
    where: source.where, outFields: source.fields, inSR: '4326', outSR: '4326',
    maxAllowableOffset: '0.0005', geometryPrecision: '5', resultRecordCount: '1000',
    orderByFields: source.oid + ' ASC', f: 'geojson'
  });
  if (source.bounds) {
    query.set('geometry', source.bounds);
    query.set('geometryType', 'esriGeometryEnvelope');
    query.set('spatialRel', 'esriSpatialRelIntersects');
  }
  const orders = [];
  for (let offset = 0; ; ) {
    query.set('resultOffset', offset);
    const response = await fetch(source.url + '/query?' + query, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(source.id + ' HTTP ' + response.status);
    const data = await response.json();
    if (data.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
      throw new Error(source.id + ': invalid closure response');
    }
    for (const { geometry, properties } of data.features) {
      if (!geometry || !properties) continue;
      const p = source.normalize(properties);
      if (!p?.title?.trim() || !Number.isFinite(p.start)) continue;
      orders.push({ type: 'Feature', geometry, properties: {
        ...p, id: source.id + ':' + p.id, title: p.title.trim(), end: p.end ?? null, source: source.url, provider: source.id
      } });
    }
    offset += data.features.length;
    if (data.features.length < 1000 && !data.exceededTransferLimit && !data.properties?.exceededTransferLimit) break;
    if (!data.features.length) throw new Error(source.id + ': incomplete closure response');
  }
  return orders;
}

export async function fetchForestClosures() {
  const results = await Promise.allSettled(sources.map(queryOrders));
  const failed = [];
  const orders = results.flatMap((result, i) => {
    if (result.status === 'fulfilled') return result.value;
    failed.push(sources[i].id);
    console.warn(result.reason.message);
    return [];
  });
  return { sampledAt: new Date().toISOString(), source: r4, orders, failed };
}

async function capture(file, historical) {
  const sample = await fetchForestClosures();
  if (sample.failed.length) throw new Error('Incomplete coverage: ' + sample.failed.join(', '));
  if (historical) sample.orders = sample.orders.filter(({ properties: p }) =>
    !p.currentOnly && p.start < seasonEnd && (p.end ?? Infinity) > seasonStart);
  const previous = await readFile(file, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (historical && previous) {
    const seen = new Set(sample.orders.map(row => row.properties.id));
    for (const row of previous.orders) {
      const id = row.properties.provider ? row.properties.id : 'r4:' + row.properties.id;
      if (!seen.has(id)) sample.orders.push({ ...row, properties: { ...row.properties, id, provider: row.properties.provider || 'r4', source: row.properties.source || r4 } });
    }
  }
  if (JSON.stringify(previous?.orders) === JSON.stringify(sample.orders)) return;
  await writeFile(file, JSON.stringify(sample) + '\n');
  console.log('Saved ' + sample.orders.length + ' closure and restriction features.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const historical = process.argv[2] === '--replay';
  await capture(new URL(historical ? './public/data/forest-closures-2026.json' :
    './public/data/forest-closures-current.json', import.meta.url), historical);
}
