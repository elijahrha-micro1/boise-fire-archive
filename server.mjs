import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip as compress } from 'node:zlib';
import { fetchForestClosures } from './forest-closures.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), 'public');
const gzip = promisify(compress);
const types = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.html': 'text/html; charset=utf-8'
};
const files = new Map();
const aircraft = await content('/data/aircraft.json');
const roster = new Map(Object.values(JSON.parse(aircraft.body).days).flat().map(
  ({ registration, role, model, operator }) => [registration, { registration, role, model, operator }]
));

function content(url) {
  if (files.has(url)) return files.get(url);
  const ext = url.slice(url.lastIndexOf('.'));
  const file = resolve(root, '.' + url);
  if (!file.startsWith(root + sep) || !types[ext]) return null;
  const pending = readFile(file).then(async body => ({
    type: types[ext],
    body,
    compressed: ext === '.webp' ? null : await gzip(body),
    tag: '"' + createHash('sha256').update(body).digest('hex').slice(0, 24) + '"'
  })).catch(err => {
    files.delete(url);
    if (err.code !== 'ENOENT') throw err;
    return null;
  });
  files.set(url, pending);
  return pending;
}

const feeds = [
  { name: 'adsb.fi', url: 'https://opendata.adsb.fi/api/v3/lat/43.615/lon/-116.2023/dist/44', retryAt: 0 },
  { name: 'adsb.lol', url: 'https://api.adsb.lol/v2/point/43.615/-116.2023/44', retryAt: 0 }
];
const interval = 5 * 60_000;
let lastAttempt = 0;
let lastLive;
let liveRequest;
let failure = false;

function miles(lat, lon) {
  const radians = Math.PI / 180;
  const h = Math.sin((lat - 43.615) * radians / 2) ** 2 +
    Math.cos(43.615 * radians) * Math.cos(lat * radians) * Math.sin((lon + 116.2023) * radians / 2) ** 2;
  return 3958.76 * 2 * Math.asin(Math.sqrt(h));
}

async function refreshLive() {
  lastAttempt = Date.now();
  for (const feed of feeds) {
    if (Date.now() < feed.retryAt) continue;
    try {
      const body = await fetch(feed.url, {
        signal: AbortSignal.timeout(7_000),
        headers: { 'User-Agent': 'BoiseFireArchive/1.0' }
      });
      if (!body.ok) {
        if (body.status === 429) {
          const header = body.headers.get('retry-after');
          const now = Date.now();
          feed.retryAt = /^\d+$/.test(header ?? '') ? now + Number(header) * 1000 :
            Math.max(now, Date.parse(header) || now + 60 * 60_000);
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
        const airframe = roster.get(ac.r);
        if (!airframe || !Number.isFinite(ac.lat) || !Number.isFinite(ac.lon) ||
            !Number.isFinite(ac.alt_baro) || ac.alt_baro <= 0 || !Number.isFinite(ac.seen_pos) ||
            ac.seen_pos < 0 || ac.seen_pos > 120 || miles(ac.lat, ac.lon) > 50) return [];
        return [{
          ...airframe, callsign: ac.flight?.trim() || '', lat: ac.lat, lon: ac.lon,
          altitude: ac.alt_baro, heading: ac.track, speed: ac.gs,
          observedAt: new Date(sampledAt - ac.seen_pos * 1000).toISOString()
        }];
      });
      lastLive = { sampledAt: new Date(sampledAt).toISOString(), source: feed.name, records };
      failure = false;
      return;
    } catch (err) {
      console.warn(feed.name + ' ' + err.message);
    }
  }
  failure = true;
}

async function live() {
  if (!liveRequest && Date.now() - lastAttempt >= interval) {
    liveRequest = refreshLive().finally(() => { liveRequest = null; });
  }
  await liveRequest;
  const freshEnough = lastLive && Date.now() - Date.parse(lastLive.sampledAt) < 2 * interval;
  return {
    available: Boolean(lastLive),
    stale: failure,
    sampledAt: lastLive?.sampledAt ?? null,
    source: lastLive?.source ?? null,
    records: freshEnough ? lastLive.records : []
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
    closureRequest = fetchForestClosures().then(sample => {
      cachedClosures = sample;
      closureFeedFailed = false;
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
    const url = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (url === '/api/health') return sendJson(req, res, { status: 'ok', archive: '2026-07–09', region: 'Idaho, Oregon, and Washington' });
    if (url === '/api/live-aircraft') return sendJson(req, res, await live());
    if (url === '/api/forest-closures') return sendJson(req, res, await forestClosures());
    if (url !== '/' && url !== '/app.js' && url !== '/wind.js' && url !== '/fire-growth.js' && url !== '/spread.js' && url !== '/styles.css' &&
        !/^\/data\/(archive|aircraft|ops-map|pnw|boise-wind|pnw-wind|boise-fire-growth|pnw-fire-growth|regional-shifts|regional-infrared|regional-weather|satellite-perimeters|spread-terrain|wa-dnr-incidents|forest-closures-2026|drought-weeks|drought-2026-(?:06|07|08|09)-\d{2}|washington-(infrared|supplement)-0[789]|pnw-hms-0[789]|pnw-modeled-smoke-(?:0[789]|10)|pnw-air-2026-0[789]-\d{2})\.json$/.test(url) &&
        !/^\/data\/ops-(claremont|crooked|kaiser-canyon|coleman-creek)-2026-0[789]-\d{2}-(ground|aviation)\.webp$/.test(url)) {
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
