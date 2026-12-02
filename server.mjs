import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzip as decompress, gzip as compress } from 'node:zlib';
import { fetchForestClosures } from './forest-closures.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), 'public');
const gzip = promisify(compress);
const gunzip = promisify(decompress);
const types = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.html': 'text/html; charset=utf-8'
};
const files = new Map();
const maxCachedBytes = 72 * 1024 * 1024;
let cachedBytes = 0;
const rosterFile = await content('/data/aircraft-roster.json');
const roster = new Map(JSON.parse(rosterFile.body).map(record => [record.registration, record]));

function content(url) {
  if (files.has(url)) {
    const entry = files.get(url);
    files.delete(url);
    files.set(url, entry);
    return entry.pending;
  }
  const ext = url.slice(url.lastIndexOf('.'));
  const file = resolve(root, '.' + url);
  if (!file.startsWith(root + sep) || !types[ext]) return null;
  const entry = { bytes: 0 };
  entry.pending = (async () => {
    const packed = ext === '.json' ? await readFile(file + '.gz').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }) : null;
    const body = packed ? await gunzip(packed) : await readFile(file);
    const compressed = packed ?? (ext === '.webp' ? null : await gzip(body));
    entry.bytes = body.length + (compressed?.length || 0);
    cachedBytes += entry.bytes;
    for (const [key, value] of files) {
      if (cachedBytes <= maxCachedBytes) break;
      if (!value.bytes) continue;
      files.delete(key);
      cachedBytes -= value.bytes;
    }
    return { type: types[ext], body, compressed,
      tag: '"' + createHash('sha256').update(body).digest('hex').slice(0, 24) + '"' };
  })().catch(err => {
    files.delete(url);
    if (err.code !== 'ENOENT') throw err;
    return null;
  });
  files.set(url, entry);
  return entry.pending;
}

const areas = {
  boise: [43.615, -116.2023, 44, 50],
  idaho: [44.65, -114.55, 250],
  oregon: [44.10, -120.55, 250],
  washington: [47.37, -120.55, 235],
  colorado: [39.00, -105.55, 225],
  montana: [46.90, -109.70, 250],
  utah: [39.33, -111.70, 205],
  wyoming: [43.00, -107.55, 225],
  nevada: [38.62, -116.70, 250],
  california: [37.40, -119.84, 250],
};
const regionalReceivers = {
  california: ['california', 'california-north', 'california-south'],
  nevada: ['nevada', 'nevada-north', 'nevada-south'],
};
const receivers = { ...areas,
  'california-north': [40.25, -122.10, 220],
  'california-south': [34.15, -117.80, 220],
  'nevada-north': [40.45, -116.72, 200],
  'nevada-south': [36.85, -115.95, 200],
};
const feedHosts = [
  { name: 'adsb.fi', base: 'https://opendata.adsb.fi/api/v3/lat' },
  { name: 'adsb.lol', base: 'https://api.adsb.lol/v2/lat' }
];
const interval = 5 * 60_000;
const liveCaches = new Map();

function miles(lat1, lon1, lat2, lon2) {
  const radians = Math.PI / 180;
  const h = Math.sin((lat2 - lat1) * radians / 2) ** 2 +
    Math.cos(lat1 * radians) * Math.cos(lat2 * radians) * Math.sin((lon2 - lon1) * radians / 2) ** 2;
  return 3958.76 * 2 * Math.asin(Math.sqrt(h));
}

async function refreshLive(area, cache) {
  cache.lastAttempt = Date.now();
  const [latitude, longitude, radius, maxMiles = radius * 1.150779] = area;
  for (const feed of feedHosts) {
    if (Date.now() < (cache.retryAt.get(feed.name) ?? 0)) continue;
    try {
      const url = feed.base + '/' + latitude + '/lon/' + longitude + '/dist/' + radius;
      const body = await fetch(url, {
        signal: AbortSignal.timeout(7_000),
        headers: { 'User-Agent': 'BoiseFireArchive/1.0' }
      });
      if (!body.ok) {
        if (body.status === 429) {
          const header = body.headers.get('retry-after');
          const now = Date.now();
          cache.retryAt.set(feed.name, /^\d+$/.test(header ?? '') ? now + Number(header) * 1000 :
            Math.max(now, Date.parse(header) || now + 60 * 60_000));
        }
        throw new Error('HTTP ' + body.status);
      }
      const payload = await body.json();
      if (!Array.isArray(payload.ac)) throw new Error('Unexpected ADS-B response');
      const clock = Number(payload.now);
      const upstreamTime = clock > 1e12 ? clock : clock * 1000;
      const checkedAt = Date.now();
      const sampledAt = Number.isFinite(upstreamTime) && upstreamTime > 0 ? upstreamTime : checkedAt;
      if (checkedAt - sampledAt > 120_000) throw new Error('Outdated response');
      const records = payload.ac.flatMap(ac => {
        const airframe = roster.get(ac.r?.toUpperCase());
        const { lat, lon, seen_pos: age } = Number.isFinite(ac.lat) ? ac : ac.lastPosition ?? {};
        if (!airframe || !Number.isFinite(lat) || !Number.isFinite(lon) ||
            !Number.isFinite(ac.alt_baro) || ac.alt_baro <= 0 || !Number.isFinite(age) ||
            age < 0 || age > 120 || miles(latitude, longitude, lat, lon) > maxMiles) return [];
        return [{
          ...airframe, callsign: ac.flight?.trim() || '', lat, lon, altitude: ac.alt_baro, heading: ac.track, speed: ac.gs,
          observedAt: new Date(sampledAt - age * 1000).toISOString()
        }];
      });
      cache.sample = { sampledAt: new Date(sampledAt).toISOString(), source: feed.name, records };
      cache.failure = false;
      return;
    } catch (err) {
      console.warn(feed.name + ' ' + err.message);
    }
  }
  cache.failure = true;
}

async function live(name) {
  if (!liveCaches.has(name)) liveCaches.set(name, { lastAttempt: 0, retryAt: new Map(), failure: false });
  const cache = liveCaches.get(name);
  if (!cache.pending && Date.now() - cache.lastAttempt >= interval) {
    cache.pending = refreshLive(receivers[name], cache).finally(() => { cache.pending = null; });
  }
  await cache.pending;
  const freshEnough = cache.sample && Date.now() - Date.parse(cache.sample.sampledAt) < 2 * interval;
  return {
    area: name,
    available: Boolean(cache.sample),
    stale: cache.failure,
    sampledAt: cache.sample?.sampledAt ?? null,
    source: cache.sample?.source ?? null,
    records: freshEnough ? cache.sample.records : []
  };
}

async function liveSelection(area, states) {
  const names = states.flatMap(name => regionalReceivers[name] ?? [name]);
  const results = [];
  for (let i = 0; i < names.length; i += 3) {
    results.push(...await Promise.all(names.slice(i, i + 3).map(live)));
  }
  const records = new Map();
  for (const result of results) for (const track of result.records) {
    if ((records.get(track.registration)?.observedAt ?? '') < track.observedAt) {
      records.set(track.registration, track);
    }
  }
  return {
    area,
    available: results.some(result => result.available),
    stale: results.some(result => !result.available || result.stale),
    sampledAt: results.map(result => result.sampledAt).filter(Boolean).sort().at(-1) ?? null,
    sources: [...new Set(results.map(result => result.source).filter(Boolean))],
    records: [...records.values()]
  };
}

const closureInterval = 15 * 60_000;
let closureCheck = 0;
let cachedClosures;
let closureRequest;
let closureFeedFailed = false;

async function forestClosures() {
  if (!closureRequest && Date.now() - closureCheck >= closureInterval) {
    closureCheck = Date.now();
    closureRequest = fetchForestClosures().then(async sample => {
      closureFeedFailed = sample.failed.length > 0;
      if (closureFeedFailed) {
        const fallback = await content('/data/forest-closures-current.json');
        const saved = fallback ? JSON.parse(fallback.body).orders : [];
        const previous = cachedClosures?.orders ?? saved;
        sample.orders.push(...previous.filter(row => sample.failed.includes(row.properties.provider)));
      }
      cachedClosures = sample;
    }).catch(error => {
      closureFeedFailed = true;
      console.warn('USFS closure feed: ' + error.message);
    }).finally(() => { closureRequest = null; });
  }
  await closureRequest;
  const fallback = cachedClosures ? null : await content('/data/forest-closures-current.json');
  const sample = cachedClosures ?? (fallback ? JSON.parse(fallback.body) : null);
  return { ...sample, stale: closureFeedFailed, orders: sample?.orders ?? [] };
}

function sendJson(req, res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : JSON.stringify(data));
}

createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  try {
    const request = new URL(req.url, 'http://localhost');
    const url = decodeURIComponent(request.pathname);
    if (url === '/api/health') return sendJson(req, res, { status: 'ok', archive: '2026-07–09', region: 'Idaho, Oregon, Washington, Colorado, Montana, Utah, Wyoming, Nevada, and California' });
    if (url === '/api/live-aircraft') {
      const area = request.searchParams.get('area') || 'boise';
      const states = area === 'all' ? Object.keys(areas).filter(name => name !== 'boise') : [...new Set(area.split(','))];
      if (states.some(name => !Object.hasOwn(areas, name)) || (states.length > 1 && states.includes('boise'))) {
        return sendJson(req, res, { error: 'Unknown aircraft coverage area' }, 400);
      }
      if (states.length === 1 && !Object.hasOwn(regionalReceivers, states[0])) return sendJson(req, res, await live(states[0]));
      return sendJson(req, res, await liveSelection(area, states));
    }
    if (url === '/api/forest-closures') return sendJson(req, res, await forestClosures());
    if (url !== '/' && url !== '/app.js' && url !== '/wind.js' && url !== '/fire-growth.js' && url !== '/spread.js' && url !== '/styles.css' &&
        !/^\/data\/(archive|aircraft|aircraft-roster|live-regions|ops-map|pnw|mtn|west|(?:mtn|west)-(?:wind|weather|fire-growth|shifts|spread-terrain|satellite-perimeters|hms-0[789]|modeled-smoke-(?:0[789]|10)|drought-(?:weeks|2026-(?:06|07|08|09)-\d{2}))|mtn-infrared-(?:co|mt|ut)-0[789]|west-infrared-(?:ca|nv|wy)-0[789]|boise-wind|pnw-wind|boise-fire-growth|pnw-fire-growth|regional-shifts|regional-infrared|oregon-infrared|regional-weather|satellite-perimeters|spread-terrain|wa-dnr-incidents|forest-closures-2026|drought-weeks|drought-2026-(?:06|07|08|09)-\d{2}|washington-(infrared|supplement)-0[789]|pnw-hms-0[789]|pnw-modeled-smoke-(?:0[789]|10)|(?:pnw|mtn|west)-air-2026-0[789]-\d{2})\.json$/.test(url) &&
        !/^\/data\/ops-(claremont|crooked|kaiser-canyon|coleman-creek|aspen-acres|sand-creek|babylon|bare|moonshine|hawk|mcconnell|biscar|timber|plaskett|dome)-2026-0[789]-\d{2}-(ground|aviation)\.webp$/.test(url)) {
      res.writeHead(404).end('File not found');
      return;
    }
    const data = await content(url === '/' ? '/index.html' : url);
    if (!data) return res.writeHead(404).end('File not found');
    const useGzip = data.compressed && /(?:^|,)\s*gzip(?:\s*(?:;|,|$))/.test(req.headers['accept-encoding'] ?? '');
    const tag = useGzip ? data.tag.replace('"', 'W/"') : data.tag;
    const headers = {
      'Content-Type': data.type, ETag: tag, Vary: 'Accept-Encoding',
      'Cache-Control': url.endsWith('.webp') ? 'public, max-age=3600' : 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    };
    if (req.headers['if-none-match'] === tag) return res.writeHead(304, headers).end();
    const body = useGzip ? data.compressed : data.body;
    if (useGzip) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, { ...headers, 'Content-Length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (err) {
    if (err instanceof URIError) return res.writeHead(400).end('Invalid path');
    console.error(err);
    res.writeHead(500).end('Service error');
  }
}).listen(process.env.PORT || 4182, '0.0.0.0');
