import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const service = 'https://apps.fs.usda.gov/fsgisx02/rest/services/r04/R04_Alerts_And_Closures_01/MapServer/0';
const query = new URLSearchParams({
  where: '1=1',
  outFields: 'objectid,forestname,ordername,ordernum,ordertype,temporaltype,startdate,enddate,rescinddate,signeddate,hyperlink',
  geometry: '-117.25,41.98,-111,49.05',
  geometryType: 'esriGeometryEnvelope',
  spatialRel: 'esriSpatialRelIntersects',
  inSR: '4326',
  outSR: '4326',
  maxAllowableOffset: '0.001',
  geometryPrecision: '5',
  orderByFields: 'objectid ASC',
  f: 'geojson'
});

export async function fetchForestClosures() {
  const response = await fetch(service + '/query?' + query, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error('Forest Service HTTP ' + response.status);
  const data = await response.json();
  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features) ||
      data.exceededTransferLimit || data.properties?.exceededTransferLimit) {
    throw new Error('Incomplete or unexpected Forest Service response');
  }
  const orders = data.features.flatMap(({ geometry, properties: p }) => {
    if (!p || !['Polygon', 'MultiPolygon'].includes(geometry?.type) || !p.ordername) return [];
    const start = p.startdate ?? p.signeddate;
    if (!Number.isFinite(start)) return [];
    const end = Math.min(p.enddate ?? Infinity, p.rescinddate ?? Infinity);
    return [{
      type: 'Feature',
      geometry,
      properties: {
        id: p.objectid, title: p.ordername.trim(), number: p.ordernum?.trim() || '',
        forest: p.forestname || '', category: p.ordertype || '', schedule: p.temporaltype || '',
        start, end: Number.isFinite(end) ? end : null, url: p.hyperlink || ''
      }
    }];
  });
  return { sampledAt: new Date().toISOString(), source: service, orders };
}

async function capture(file) {
  const sample = await fetchForestClosures();
  const previous = await readFile(file, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (JSON.stringify(previous?.orders) === JSON.stringify(sample.orders)) return;
  await writeFile(file, JSON.stringify(sample) + '\n');
  console.log('Saved ' + sample.orders.length + ' Forest Service orders.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await capture(process.argv[2] ?? new URL('./public/data/forest-closures-current.json', import.meta.url));
}
