import { windField, windOverlay } from './wind.js';
import { containsPoint, footprintOverlay, mapShape } from './fire-growth.js';
import { downwindFootprint, spreadTerrain } from './spread.js';

const E = id => document.getElementById(id);
const archiveVersion = '2026-nine-state-replay';
const waDnr = 'https://gis.dnr.wa.gov/site3/rest/services/Public_Wildfire/WADNR_PUBLIC_WD_WildFire_Data/MapServer/1';
const nasaFeds = 'https://gis.earthdata.nasa.gov/portal/home/item.html?id=e2e14a2a640b404c903976b2fb4467f8';
const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 3 });
const acreage = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const shortDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const fullDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
const boiseTime = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Boise', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const claremont = 'c255b5c1-9a81-49e1-b5dc-cce84cdfe61f';
const daySeconds = 24 * 60 * 60;
const seasonSeconds = 90;
const maxTrackGap = 90;
const lastFixWindow = 30;
const seasonFixWindow = 2 * 3600;
const waterProximityMiles = 0.5;
const retardantProximityMiles = 0.25;
const heatRadiusMiles = 0.404;
const heatIndexSize = .02;
const initial = { day: 22, second: 15 * 3600 + 33 * 60, selected: claremont, opsKind: 'ground' };
const stateViews = {
  idaho: { name: 'Idaho', code: 'US-ID', fire: claremont, date: '2026-07-23', second: initial.second },
  oregon: { name: 'Oregon', code: 'US-OR', fire: '79bbb8a2-e93c-4514-9dd2-55a7de7f260c', date: '2026-08-06', second: 15 * 3600 },
  washington: { name: 'Washington', code: 'US-WA', fire: 'b5597100-d6c9-49f9-bc74-6b8fc4432e92', date: '2026-08-04', second: 57829 },
  colorado: { name: 'Colorado', code: 'US-CO', fire: '1cdf5e5a-f22e-4352-a582-c2a47663b93d', date: '2026-07-15', second: 15 * 3600 },
  montana: { name: 'Montana', code: 'US-MT', fire: '84fd3d7e-6b04-49cd-a729-ed3178a49c42', date: '2026-08-18', second: 15 * 3600 },
  california: { name: 'California', code: 'US-CA', fire: 'e3094e35-8b33-4a82-be4b-d2e83652c29f', date: '2026-07-22', second: 15 * 3600 },
  nevada: { name: 'Nevada', code: 'US-NV', fire: 'd11b03e5-0a65-4618-b493-56babf82a834', date: '2026-08-23', second: 15 * 3600 },
  wyoming: { name: 'Wyoming', code: 'US-WY', fire: '253febb4-00df-4f5a-92a9-2bb07805125f', date: '2026-09-12', second: 15 * 3600 },
  utah: { name: 'Utah', code: 'US-UT', fire: '8fce6c19-9d6f-4500-af34-9c0597dceba7', date: '2026-07-16', second: 15 * 3600 }
};
const scopes = {
  boise: { name: '50 mi from Boise', zones: ['boise'] },
  pnw: { name: 'Pacific Northwest', zones: ['idaho', 'oregon', 'washington'] },
  mtn: { name: 'Rocky Mountains', zones: ['colorado', 'montana', 'utah'] },
  west: { name: 'California, Nevada, and Wyoming', zones: ['california', 'nevada', 'wyoming'] }
};
const replayRegions = ['pnw', 'mtn', 'west'];
const stateKeys = Object.keys(stateViews).sort();
const zonesFor = view => view === 'all' ? stateKeys : scopes[view]?.zones ?? view.split(',');
const coverageKey = zones => {
  const selected = new Set(zones);
  const ordered = stateKeys.filter(key => selected.has(key));
  return ordered.length === stateKeys.length ? 'all' : ordered.join(',');
};
const coverageName = view => stateViews[view]?.name || scopes[view]?.name ||
  (view === 'all' ? 'All areas' : zonesFor(view).length + ' states');
const sourceScopes = (scope = state.scope) => scope.split('+');
const regionalLayers = () => state.scope === 'boise' ? ['pnw'] : sourceScopes();
const showingScope = scope => state.mode === 'archive' && sourceScopes().includes(scope);
const scopeFor = view => view === 'boise' ? view :
  replayRegions.filter(scope => scopes[scope].zones.some(zone => zonesFor(view).includes(zone))).join('+');
const layerKey = (scope, key) => scope === 'pnw' ? key : scope + '-' + key;
const stateNames = Object.fromEntries(Object.values(stateViews).map(({ code, name }) => [code, name]));
const state = { ...initial, mode: 'archive', liveArea: 'boise', flight: null, live: null, playing: false, rate: 10, scope: 'boise', view: 'boise' };
const shown = {};
const inputs = Array.from(document.querySelectorAll('#layers input'));
const current = () => days[state.day];
const date = day => new Date(day + 'T00:00:00Z');
const displayDay = day => shortDay.format(date(day));
function localClock(second, showSeconds = false) {
  const whole = Math.floor(second);
  const hour = Math.floor(whole / 3600);
  const minute = Math.floor(whole / 60) % 60;
  const pad = value => String(value).padStart(2, '0');
  return (hour % 12 || 12) + ':' + pad(minute) +
    (showSeconds ? ':' + pad(whole % 60) : '') + (hour < 12 ? ' AM' : ' PM');
}
const number = value => Number.isFinite(value) ? fmt.format(value) : '—';
const p = (className, value) => {
  const el = document.createElement('p');
  el.className = className;
  el.textContent = value;
  return el;
};
function sourceLink(label, href) {
  const a = document.createElement('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = label + ' ↗';
  return a;
}
function popup(title, ...lines) {
  const el = document.createElement('div');
  const heading = document.createElement('strong');
  heading.textContent = title;
  el.append(heading);
  for (const line of lines) el.append(typeof line === 'string' ? p('', line) : line);
  return el;
}
async function load(url, retries = 0) {
  const request = new URL(url, location.href);
  if (request.pathname.startsWith('/data/')) request.searchParams.set('version', archiveVersion);
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(request, retries ? { signal: AbortSignal.timeout(30000) } : undefined);
      if (!response.ok) {
        const error = new Error(url + ' returned ' + response.status);
        error.status = response.status;
        throw error;
      }
      return await response.json();
    } catch (error) {
      const permanent = error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status);
      if (permanent || attempt >= retries) throw error;
      await new Promise(resolve => setTimeout(resolve, 600 * 2 ** attempt));
    }
  }
}
function miles(lon, lat, target) {
  const radians = Math.PI / 180;
  const half = Math.sin((lat - target[1]) * radians / 2) ** 2 +
    Math.cos(lat * radians) * Math.cos(target[1] * radians) * Math.sin((lon - target[0]) * radians / 2) ** 2;
  return 3958.76 * 2 * Math.asin(Math.sqrt(half));
}
function prefix(records, value, key) {
  let a = 0;
  let b = records.length;
  while (a < b) {
    const middle = Math.floor((a + b) / 2);
    if (key(records[middle]) <= value) a = middle + 1;
    else b = middle;
  }
  return a;
}
function cardinal(direction) {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(direction / 45) % 8];
}
function renderError(message) {
  E('mapProblem').textContent = message;
  E('mapProblem').hidden = false;
}

let map, region, placeLayer, archive, boiseArchive, ops, days, fires, currentReport;
const regionalArchives = new Map();
let regionalShifts = [], mappedShifts = [];
const satellitePerimeters = new Map();
const terrainByScope = new Map();
const terrainSources = new Map();
let exposureKey;
let exposureHour, exposureGrid;
const exposureResults = new Map();
const smokeTimes = new WeakMap();
const smokeModels = new Map();
let windLayer, fireSurface, windProbeArmed = false, archiveView;
let seasonStarted = false;
let directoryLimit = 80;
const windGrids = new Map();
const growthData = new Map();
const shapeCache = new WeakMap();
const archiveRequests = new Map();
const pendingArchives = new Map();
const regionalTracks = new Map();
const dailyCombinedTracks = new Map();

let opsChooserKey, displayedOps;
let archiveAir, liveTimer, liveBoundary, replayFrame, seekingAircraft;
let coverageShapes = [], liveShapes = [], filterCoverage = false;
let coverageClip;
let mappedPerimeters = new Map();
let laterPerimeters = new Map();
let currentSurveys = new Map();
let flightHeat = new Map(), flightInfrared = [];
let previousFrame = null;
let lastDetailsFrame, lastLayersFrame, lastMotionFrame, lastLayerBucket, indexedDay, dayTracks;
const flightEntries = new Map();
const staticKeys = new Map();
const incidentMarkers = new Map();
const noDetections = [];
let heatKey, exteriorHeat = [], interiorHeat = [], infraredHeat = [], markerResolution;
const sameItems = (a, b) => a?.length === b.length && a.every((item, i) => item === b[i]);
const coverageSets = {};
const layers = {};
const droughtClasses = [
  ['No designation', '#e2e2d7'], ['D0 · Dry', '#d1ac25'], ['D1 · Moderate', '#c58a29'],
  ['D2 · Severe', '#bb5c2b'], ['D3 · Extreme', '#a8382e'], ['D4 · Exceptional', '#762149']
];
const droughtArchives = new Map();
const droughtMaps = new Map();
let archiveClosures, liveClosures, lastClosureCheck = 0;
const closureBounds = new WeakMap();
let smokeRenderer;

const artwork = {
  Scooper: '<path fill="#123b54" d="M7 0h2v2h1v4h5v1h1v2h-6v4h3v2H9v1H7v-1H3v-2h3V9H0V7h1V6h5V2h1z"/><path fill="#f3fcff" d="M7 3h2v9H7zM2 7h12v1H2z"/><path fill="#5ebbec" d="M2 8h4v1H2zm8 0h4v1h-4zm-3 5h2v2H7z"/>',
  'Large tanker': '<path fill="#542133" d="M7 0h2v2h1v4h2v1h2v1h2v2h-5v2h2v2h1v2h-4v-1H6v1H2v-2h1v-2h2v-2H0V8h2V7h2V6h2V2h1z"/><path fill="#fff4e9" d="M7 3h2v10H7zM2 8h5v1H2zm7 0h5v1H9z"/><path fill="#b51e43" d="M3 9h4v1H3zm6 0h4v1H9z"/>',
  'Heavy helicopter': '<path fill="#211b3c" d="M6 0h4v1h2v5h4v3h-4v3h-2v2h3v2H3v-2h3v-2H4V9H0V6h4V1h2z"/><path fill="#efe9f6" d="M6 2h4v7H6zM7 10h2v4H7z"/><path fill="#69519f" d="M6 4h4v5H6zM2 7h12v1H2zM4 14h8v1H4z"/><path fill="#a6d8e6" d="M6 2h4v2H6z"/><path fill="#623c8f" d="M4 9h2v2H4zm6 0h2v2h-2z"/>',
  'Single-engine tanker or scooper': '<path fill="#563910" d="M7 0h2v2h2v3h-1v2h5v1h1v3h-6v3h3v2H3v-2h3v-3H0V8h1V7h5V5H5V2h2z"/><path fill="#f3bd5f" d="M7 3h2v11H7zM2 8h12v2H2zM5 14h6v1H5z"/><path fill="#f7f3e4" d="M5 2h6v1H5zM7 5h2v2H7z"/>',
  'Support aircraft': '<path fill="#184737" d="M7 0h2v2h1v4h2V5h2v2h2v3h-6v3h3v2H9v1H7v-1H3v-2h3v-3H0V7h2V5h2v1h2V2h1z"/><path fill="#e7efe2" d="M7 2h2v12H7zM2 8h12v1H2z"/><path fill="#70c5aa" d="M2 6h2v3H2zm10 0h2v3h-2zM5 13h6v1H5z"/>',
  crew: '<path fill="#243e30" d="M5 1h6v2h2v3h-2v3h2v5h-2v2H5v-2H3V9h2V6H3V3h2z"/><path fill="#f3b74b" d="M5 3h6v3H5zM5 9h6v4H5z"/><path fill="#f6d3a1" d="M6 6h4v2H6z"/>',
  engine: '<path fill="#613329" d="M1 3h9v2h3v2h2v6h-2v2h-3v-2H6v2H3v-2H0V5h1z"/><path fill="#db734a" d="M2 4h7v6H2zm8 2h2v1h2v3h-4z"/><path fill="#f9ddab" d="M2 7h7v1H2zm9 0h2v1h-2z"/>',
  generic: '<path fill="#283a31" d="M7 0h2v3h1v3h3v1h2v1h1v2h-6v3h3v2H9v1H7v-1H3v-2h3v-3H0V8h1V7h2V6h3V3h1z"/><path fill="#fff3dc" d="M7 3h2v11H7zM2 8h12v1H2z"/><path fill="#cb8642" d="M3 9h3v1H3zm7 0h3v1h-3z"/>'
};
const aircraftStyles = {
  Scooper: { code: 'SCOOP', label: 'Water scooper', color: '#126ab5', size: 35 },
  'Large tanker': { code: 'TANKER', label: 'Large airtanker', color: '#aa2343', size: 42 },
  'Single-engine tanker or scooper': { code: 'AT-802', label: 'Single-engine tanker / scooper', color: '#986000', size: 26 },
  'Heavy helicopter': { code: 'HELI', label: 'Heavy helicopter', color: '#61439b', size: 36 },
  'Support aircraft': { code: 'SUPPORT', label: 'Support aircraft', color: '#287457', size: 25 }
};
const registeredTypes = new Map([['N406BT', 'Canadair CL-215T'], ['N418BT', 'Canadair CL-215T']]);
function airStyle(role) {
  return aircraftStyles[role] || { code: 'AIR', label: role, color: '#425047', size: 29 };
}
function renderAirKey() {
  const elements = Object.entries(aircraftStyles).map(([role, style]) => {
    const row = document.createElement('li');
    row.innerHTML = sprite(role) + '<i aria-hidden="true" style="background:' + style.color + '"></i><span></span>';
    row.querySelector('span').textContent = style.label;
    return row;
  });
  E('airKey').append(...elements);
}

function sprite(role) {
  return '<svg class="pictogram" aria-hidden="true" viewBox="0 0 16 16">' + (artwork[role] || artwork.generic) + '</svg>';
}
function syncLayers() {
  for (const input of inputs) {
    shown[input.dataset.layer] = input.checked;
    input.disabled = state.mode === 'live' && !['aircraft', 'closures'].includes(input.dataset.layer);
  }
}
function choose(id, jump, zoom = true) {
  const fire = fires.get(id);
  state.selected = id;
  state.flight = null;
  if (jump || fire.discovery > current()) {
    state.day = Math.max(0, days.indexOf(fire.discovery));
    stopReplay();
    state.second = fire.discoveredAt && fire.discovery >= days[0] ?
      (Date.parse(fire.discoveredAt) - date(current()).getTime()) / 1000 - 6 * 3600 : 12 * 3600;
  }
  renderDirectory();
  refresh();
  if (zoom) focusFire();
}
function initMap() {
  map = L.map('map', { minZoom: 6, maxZoom: 17, preferCanvas: true, zoomSnap: .5 });
  map.setView([43.667, -116.128], window.innerWidth < 641 ? 10 : 10.5);
  const tiles = L.tileLayer('https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}', {
    maxNativeZoom: 16, minZoom: 0,
    attribution: '<a href="https://www.usgs.gov/programs/national-geospatial-program/national-map" target="_blank" rel="noopener">USGS National Map</a> · Topo'
  }).addTo(map);
  let failedTiles = 0;
  tiles.on('tileerror', () => {
    if (++failedTiles >= 4) renderError('Some USGS topo tiles are unavailable. The fire and aviation layers still work.');
  });
  tiles.on('tileload', () => {
    failedTiles = 0;
    E('mapProblem').hidden = true;
  });
  map.createPane('drought'); map.getPane('drought').style.zIndex = 304;
  map.createPane('closures'); map.getPane('closures').style.zIndex = 346;
  map.createPane('modeledSmoke'); map.getPane('modeledSmoke').style.zIndex = 305;
  map.createPane('smoke'); map.getPane('smoke').style.zIndex = 310;
  smokeRenderer = L.svg({ pane: 'smoke' });
  map.createPane('operations'); map.getPane('operations').style.zIndex = 340;
  map.createPane('fireSurface'); map.getPane('fireSurface').style.zIndex = 383;
  fireSurface = footprintOverlay(map, map.getPane('fireSurface'));
  map.createPane('fireExtent'); map.getPane('fireExtent').style.zIndex = 385;
  map.createPane('windFlow'); map.getPane('windFlow').style.zIndex = 398;
  map.createPane('windExposure'); map.getPane('windExposure').style.zIndex = 612;
  map.getPane('windExposure').style.pointerEvents = 'none';
  windLayer = windOverlay(map, map.getPane('windFlow'), map.getPane('windExposure'));
  map.createPane('heat'); map.getPane('heat').style.zIndex = 410;
  map.createPane('trails'); map.getPane('trails').style.zIndex = 415;
  map.createPane('places'); map.getPane('places').style.zIndex = 605;
  map.createPane('aviation'); map.getPane('aviation').style.zIndex = 625;
  L.control.scale({ metric: false, maxWidth: 120 }).addTo(map);
  for (const name of ['incidents', 'hotspots', 'perimeters', 'satellitePerimeters', 'irHeat', 'later', 'smoke', 'modeledSmoke', 'wind', 'crews', 'operations', 'aircraft', 'trails', 'closures', 'drought']) {
    layers[name] = L.layerGroup().addTo(map);
  }
  region = L.geoJSON(archive.region, { interactive: false, style: { color: '#365d45', dashArray: '6 6', weight: 2, fill: false, opacity: .82 } }).addTo(map);
  placeLayer = L.layerGroup().addTo(map);
  drawPlaces();
  map.on('zoomend', renderHeatMarkers);
  map.on('moveend', () => {
    if (state.mode === 'archive') drawPlaces();
    updateCoverageClip();
    renderFlights();
    if (state.mode === 'archive') updateExposure(currentWind());
  });
  map.on('click', inspectWind);
}
const overviewTowns = new Set(['Boise', 'Portland', 'Salem', 'Eugene', 'Bend', 'Medford', 'Klamath Falls',
  'Pendleton', 'Burns', 'Baker City',
  'La Grande', 'The Dalles', 'Lewiston', 'Moscow', 'Coeur d’Alene', "Coeur d'Alene", 'Sandpoint',
  'Twin Falls', 'Pocatello', 'Idaho Falls', 'McCall', 'Seattle', 'Tacoma', 'Olympia', 'Spokane',
  'Wenatchee', 'Yakima', 'Bellingham', 'Port Angeles', 'Richland', 'Walla Walla', 'Omak', 'Aberdeen',
  'Billings', 'Bozeman', 'Missoula', 'Helena', 'Butte', 'Great Falls', 'Kalispell', 'Havre', 'Miles City', 'Glendive',
  'Denver', 'Colorado Springs', 'Fort Collins', 'Pueblo', 'Durango', 'Grand Junction', 'Boulder', 'Steamboat Springs',
  'Gunnison', 'Montrose', 'Alamosa', 'Trinidad', 'Salt Lake City', 'Ogden', 'Provo', 'Logan', 'Price', 'Moab',
  'Vernal', 'St. George', 'Cedar City', 'Richfield', 'Delta', 'Cheyenne', 'Casper', 'Jackson', 'Sheridan',
  'Laramie', 'Cody', 'Rock Springs', 'Riverton', 'Pinedale', 'Las Vegas', 'Reno', 'Carson City', 'Elko',
  'Winnemucca', 'Ely', 'Tonopah', 'Sacramento', 'San Francisco', 'San Jose', 'Los Angeles', 'San Diego',
  'Santa Barbara', 'Redding', 'Chico', 'Fresno', 'Bakersfield', 'Monterey', 'Santa Rosa', 'Eureka', 'Bishop']);
const regionalTowns = new Set([...overviewTowns, 'Nampa', 'Caldwell', 'Meridian', 'Idaho City', 'Mountain Home',
  'Horseshoe Bend', 'Emmett', 'Parma', 'Nyssa', 'Placerville', 'Garden Valley', 'Marsing']);
function drawPlaces() {
  placeLayer.clearLayers();
  const zoom = map.getZoom();
  const bounds = map.getBounds().pad(.16);
  for (const place of archive.places ?? []) {
    if (state.scope !== 'boise' && zoom < 9 && !overviewTowns.has(place.name)) continue;
    const major = regionalTowns.has(place.name);
    if (!major && (zoom < 11.5 || (!place.city && zoom < 12.5))) continue;
    const label = document.createElement('span');
    label.textContent = place.name;
    const coords = place.name === 'Boise' && archive.coverage.center ? archive.coverage.center : place.location;
    if (filterCoverage && !inCoverage(...coords)) continue;
    if (zoom >= 11.5 && state.scope !== 'boise' && !bounds.contains([coords[1], coords[0]])) continue;
    L.marker([coords[1], coords[0]], { pane: 'places', interactive: false, keyboard: false,
      icon: L.divIcon({ className: 'place-icon' + (major ? ' major' : ''), html: label, iconSize: [1, 1], iconAnchor: [0, 0] })
    }).addTo(placeLayer);
  }
}
function replayTimestamp() {
  return date(current()).getTime() + (state.second + 6 * 3600) * 1000;
}
function updateFireEvidence() {
  const day = current();
  const stamp = replayTimestamp();
  mappedPerimeters = new Map();
  laterPerimeters = new Map();
  currentSurveys = new Map();
  for (const shape of archive.perimeters.features) {
    const meta = shape.properties;
    const incident = fires.get(meta.id);
    if (incident.discovery > day || Date.parse(incident.discoveredAt) > stamp) continue;
    const when = Date.parse(meta.capturedAt);
    const collection = when <= stamp ? mappedPerimeters : laterPerimeters;
    const existing = collection.get(meta.id);
    if (existing && !(when > existing.time)) continue;
    collection.set(meta.id, {
      time: when, shape, acres: meta.gisAcres, date: meta.captureDay,
      url: archive.coverage.sources.perimeters, label: 'NIFC mapped perimeter'
    });
  }
  for (const survey of archive.infrared ?? []) {
    const time = Date.parse(survey.validFrom);
    if (time > stamp) continue;
    if (!fires.has(survey.id)) continue;
    currentSurveys.set(survey.id, survey);
    if ((mappedPerimeters.get(survey.id)?.time ?? 0) > time) continue;
    mappedPerimeters.set(survey.id, {
      time, shape: survey.perimeter, url: survey.url, acres: survey.acres,
      scan: survey.precision === 'scan' ? survey.capturedAt : null, date: survey.fileDay,
      label: 'Forest Service infrared perimeter'
    });
  }
}
function focusFire() {
  const fire = fires.get(state.selected);
  const evidence = mappedPerimeters.get(fire.id);
  if (evidence) {
    const square = viewShape(evidence.shape.geometry).bounds;
    const extent = square.pad(.25);
    if (fire.id === claremont) {
      const [lon, lat] = archive.coverage.center;
      extent.extend([lat, lon]);
    }
    for (const area of groundShift()?.workAreas || []) {
      if (area.type === 'division' || area.type === 'branch') extent.extend([area.location[1], area.location[0]]);
    }
    map.fitBounds(extent, { padding: [32, 30], maxZoom: 13 });
  } else {
    map.setView([fire.location[1], fire.location[0]], Math.max(11, map.getZoom()));
  }
}
function evidenceDate(evidence) {
  if (!evidence.scan) return evidence.date ? displayDay(evidence.date) : 'Date unavailable';
  const stamp = new Date(evidence.scan);
  return shortDay.format(new Date(stamp.getTime() - 6 * 3600_000)) + ' · ' + boiseTime.format(stamp);
}
function nextPerimeterTime(id) {
  const stamp = replayTimestamp();
  const fromMap = archive.perimeters.features
    .filter(row => row.properties.id === id).map(row => Date.parse(row.properties.capturedAt));
  const fromSurvey = (archive.infrared ?? []).filter(row => row.id === id).map(row => Date.parse(row.validFrom));
  const end = date(days.at(-1)).getTime() + 30 * 3600_000;
  return Math.min(...[...fromMap, ...fromSurvey].filter(time => time > stamp && time < end));
}
function hasMappedShift(row) {
  return Boolean(row?.workAreas?.length || row?.workLines?.length);
}
function shiftChoices() {
  return mappedShifts;
}
function nearestMappedShift() {
  const choices = shiftChoices();
  const selected = choices.filter(row => row.incident === state.selected);
  const future = selected.find(row => row.day > current()) || choices.find(row => row.day > current());
  if (future || state.scope === 'boise' || hasMappedShift(groundShift())) return future;
  return choices.find(row => row.day === current()) || selected.at(-1) || choices.at(-1);
}
function jumpToShift(row) {
  stopReplay();
  state.selected = row.incident;
  state.day = days.indexOf(row.day);
  state.second = 14 * 3600;
  state.flight = null;
  state.opsKind = 'ground';
  renderDirectory();
  refresh();
  focusFire();
}
function drawFireExtents(records, later) {
  for (const [id, evidence] of records) {
    const incident = fires.get(id);
    const selected = id === state.selected;
    const color = later ? '#71594d' : '#ae3d1c';
    if (selected && !later) L.geoJSON(evidence.shape, {
      pane: 'fireExtent', interactive: false,
      style: { stroke: true, color: '#fff6e9', weight: 6, opacity: .9, fill: false }
    }).addTo(layers.perimeters);
    L.geoJSON(evidence.shape, {
      pane: 'fireExtent',
      style: { color, weight: selected ? 3.3 : 1.8, fillColor: later ? '#aa8b72' : '#f87c42',
        fillOpacity: later ? .15 : growthData.has(state.scope) && shown.scar ? 0 : selected ? .24 : .15,
        dashArray: later ? '6 5' : undefined }
    }).bindPopup(popup(incident.name, later ? 'Later footprint · ' + evidenceDate(evidence) :
      evidence.label + ' · ' + evidenceDate(evidence), number(evidence.acres) + ' GIS acres',
      sourceLink('Source geometry', evidence.url))).addTo(layers[later ? 'later' : 'perimeters']);
  }
}
function groundShift() {
  return datedShifts().get(state.selected);
}
function datedShifts() {
  const shifts = new Map();
  for (const row of [...ops, ...regionalShifts]) {
    if (row.day !== current() || row.kind !== 'ground' || !fires.has(row.incident)) continue;
    const previous = shifts.get(row.incident);
    if (!previous || !hasMappedShift(previous) && hasMappedShift(row)) shifts.set(row.incident, row);
  }
  return shifts;
}
function drawWorkAreas(fire, shift) {
  for (const line of shift?.workLines || []) {
    const color = line.type === 'uncontained' ? '#a71b2e' : line.type === 'proposed' ? '#5c721b' : '#235e62';
    L.polyline(line.locations.map(([lon, lat]) => [lat, lon]), {
      pane: 'fireExtent', color, weight: 3.2, dashArray: line.type === 'proposed' ? '7 5' : undefined
    }).bindPopup(popup(line.name, 'Approximate trace from the published ' + displayDay(shift.day) + ' day-shift map.',
      sourceLink('Original shift map', shift.source))).addTo(layers.crews);
  }
  for (const area of shift?.workAreas || []) {
    const title = area.name;
    const role = area.type === 'staging' ? 'engine' : area.type === 'helispot' ? 'Heavy helicopter' : 'crew';
    const icon = L.divIcon({ className: 'work-symbol ' + area.type, iconSize: [25, 25], iconAnchor: [12, 12],
      html: area.type === 'drop-point' ? '<span aria-hidden="true">DP</span>' : sprite(role) });
    const marker = L.marker([area.location[1], area.location[0]], { icon, title, zIndexOffset: 110 });
    const label = fire.id === state.selected && ['division', 'branch', 'staging'].includes(area.type);
    marker.bindTooltip(title, { permanent: label, direction: 'right', className: 'work-label', offset: [9, 0] })
      .bindPopup(popup(title, fire.name + ' · day shift ' + displayDay(shift.day),
        'Approximate printed label position from the published shift map.',
        sourceLink('Original shift map', shift.source))).addTo(layers.crews);
  }
}
function renderIncidentMarkers(day, stamp) {
  const active = new Set();
  for (const item of shown.incidents ? archive.incidents : []) {
    if (item.discovery > day || (item.discovery === day && Date.parse(item.discoveredAt) > stamp)) continue;
    active.add(item.id);
    const selected = item.id === state.selected;
    const hasExtent = shown.perimeters && mappedPerimeters.has(item.id);
    const out = Date.parse(item.outAt) <= stamp;
    const circle = state.scope !== 'boise' && !selected;
    const key = [item, selected, hasExtent, out, circle];
    const previous = incidentMarkers.get(item.id);
    if (sameItems(previous?.key, key)) continue;
    if (previous) layers.incidents.removeLayer(previous.marker);
    const cls = 'fire-pin' + (hasExtent ? ' footprint-origin' : selected ? ' selected' : out ? ' out' : '');
    if (circle) {
      const marker = L.circleMarker([item.location[1], item.location[0]], {
        radius: hasExtent ? 2 : 3.4, color: '#fff7e6', fillColor: out ? '#847568' : '#b45932',
        fillOpacity: hasExtent ? .65 : .88, weight: .75
      });
      marker.on('click', () => choose(item.id, false, false)).bindTooltip(item.name).addTo(layers.incidents);
      incidentMarkers.set(item.id, { key, marker });
      continue;
    }
    const size = hasExtent ? 7 : selected ? 17 : 11;
    const title = hasExtent ? item.name + ' · reported origin' : item.name;
    const marker = L.marker([item.location[1], item.location[0]], {
      icon: L.divIcon({ className: cls, iconSize: [size, size], iconAnchor: [size / 2, size / 2] }),
      title, alt: title
    }).on('click', () => choose(item.id, false, false));
    marker.bindTooltip(title).addTo(layers.incidents);
    incidentMarkers.set(item.id, { key, marker });
  }
  for (const [id, { marker }] of incidentMarkers) {
    if (active.has(id)) continue;
    layers.incidents.removeLayer(marker);
    incidentMarkers.delete(id);
  }
}

function renderStaticLayer(group, key, draw) {
  if (sameItems(staticKeys.get(group), key)) return;
  staticKeys.set(group, key);
  layers[group].clearLayers();
  draw();
}

function effectiveClosures(orders, stamp, live) {
  return orders.filter(({ properties: p }) =>
    (live ? p.status !== 'Expired' : !p.currentOnly) && p.start <= stamp && (p.end === null || stamp < p.end));
}

async function checkLiveClosures() {
  if (state.mode !== 'live' || !shown.closures || Date.now() - lastClosureCheck < 15 * 60_000) return;
  lastClosureCheck = Date.now();
  try {
    liveClosures = await load('/api/forest-closures');
  } catch {
    liveClosures = { ...liveClosures, stale: true };
  }
  if (state.mode === 'live') renderForestClosures();
}

function renderForestClosures() {
  const visible = shown.closures;
  E('closureCard').hidden = !visible;
  E('closureKey').hidden = !visible;
  if (!visible) {
    renderStaticLayer('closures', [], () => {});
    return;
  }
  const live = state.mode === 'live';
  const view = live ? state.liveArea : state.view;
  const shapes = live ? liveShapes : coverageShapes;
  const status = E('closureStatus');
  const sample = live ? liveClosures : archiveClosures;
  if (live) void checkLiveClosures();
  if (!live) {
    requestArchive('closures', '/data/forest-closures-2026.json', data => { archiveClosures = data; },
      renderForestClosures, 1);
  }
  const bounds = region.getBounds();
  const rows = sample ? effectiveClosures(sample.orders ?? [], live ? Date.now() : replayTimestamp(), live)
    .filter(row => {
      if (!bounds.isValid()) return false;
      if (!closureBounds.has(row)) closureBounds.set(row, L.geoJSON(row).getBounds());
      return view === 'boise' ? closureBounds.get(row).intersects(bounds) :
        shapes.some(shape => shape.bounds.intersects(closureBounds.get(row)));
    }) : [];
  const text = !sample?.sampledAt ? (sample?.stale || archiveRequests.get('closures') === 'error' ?
    'Closure feeds are unavailable.' : 'Loading closure and restriction data…') :
    (rows.length ? number(rows.length) + ' mapped features' : 'No dated features for this view and time') +
    (live ? ' · ' + (sample.stale ? 'Some feeds using saved data · ' : 'Feed checked ') +
      fullDay.format(new Date(sample.sampledAt)) : ' · 2026 snapshot · coverage is partial');
  if (status.textContent !== text) status.textContent = text;
  renderStaticLayer('closures', [view, sample, ...rows], () => {
    L.geoJSON(rows, {
      pane: 'closures',
      style: { color: '#733b89', weight: 2, opacity: .85, fillOpacity: .035, dashArray: '5 4' },
      pointToLayer: (_, latlng) => L.circleMarker(latlng, {
        pane: 'closures', radius: 4, color: '#733b89', fillColor: '#f4e6f3', fillOpacity: .95, weight: 1.5
      }),
      onEachFeature: ({ properties: p }, layer) => {
        const range = p.currentOnly ? 'Current feed status · effective date unavailable' :
          fullDay.format(new Date(p.start)) + (p.end ? ' to ' + fullDay.format(new Date(p.end)) : ' onward');
        const link = /^https:\/\//i.test(p.url) ? p.url : p.source || sample.source;
        const notes = [[p.forest, p.number].filter(Boolean).join(' · '),
          [p.category, p.schedule].filter(Boolean).join(' · '), range, p.description].filter(Boolean);
        layer.bindPopup(popup(p.title, ...notes, sourceLink('Official source', link)));
      }
    }).addTo(layers.closures);
  });
}

function renderDrought() {
  const visible = state.mode === 'archive' && shown.drought;
  E('droughtCard').hidden = !visible;
  if (!visible) {
    renderStaticLayer('drought', [], () => {});
    return;
  }
  const status = E('droughtDate');
  const stamp = replayTimestamp() / 1000;
  const bases = regionalLayers().map(scope => layerKey(scope, 'drought'));
  const weeks = bases.map(base => {
    const indexKey = base + '-weeks';
    requestArchive(indexKey, '/data/' + indexKey + '.json', rows => { droughtArchives.set(base, rows); }, renderDrought, 1);
    const rows = droughtArchives.get(base);
    return rows?.[prefix(rows, stamp, row => row.stamp) - 1];
  });
  if (!weeks.every(Boolean)) {
    E('droughtSource').hidden = true;
    E('droughtBreakdown').replaceChildren();
    delete E('droughtBreakdown').dataset.key;
    renderStaticLayer('drought', [], () => {});
    status.textContent = bases.some(base => archiveRequests.get(base + '-weeks') === 'error') ?
      'The drought archive could not load.' : 'Loading weekly drought maps…';
    return;
  }

  const keys = bases.map((base, i) => base + '-' + weeks[i].valid);
  const geometries = keys.map(key => {
    requestArchive(key, '/data/' + key + '.json', data => { droughtMaps.set(key, data); }, renderDrought, 1);
    return droughtMaps.get(key);
  });
  const view = state.view;
  const selectedZones = zonesFor(view);
  renderStaticLayer('drought', [view, ...geometries], () => {
    for (const geometry of geometries.filter(Boolean)) L.geoJSON(geometry, {
      pane: 'drought', interactive: false,
      filter: ({ properties: p }) => selectedZones.includes(p.zone),
      style: ({ properties: p }) => {
        const color = droughtClasses[p.level + 1][1];
        return { color, fillColor: color, weight: .8, opacity: .55, fillOpacity: .21 };
      }
    }).addTo(layers.drought);
  });
  const week = weeks[0];
  const source = E('droughtSource');
  source.href = week.url;
  source.hidden = false;
  const heading = 'Released ' + displayDay(week.issued) + ' · data through ' + displayDay(week.valid) +
    (keys.some(key => archiveRequests.get(key) === 'error') ? ' · map data incomplete' : '');
  if (status.textContent !== heading) status.textContent = heading;
  const rows = weeks.map((item, i) => {
    const scope = sourceScopes()[i];
    const rows = item[scope];
    return rows[prefix(rows, stamp, entry => entry[0]) - 1];
  });
  const breakdown = E('droughtBreakdown');
  const statsKey = [view, ...keys, ...rows.map(row => row?.[0])].join(':');
  if (breakdown.dataset.key === statsKey) return;
  breakdown.dataset.key = statsKey;
  const values = droughtClasses.map((_, i) => rows.reduce((total, row, index) => {
    if (!row) return total;
    const zones = scopes[sourceScopes()[index]].zones;
    return total + zones.reduce((sum, zone, j) =>
      selectedZones.includes(zone) ? sum + row[1 + 6 * j + i] : sum, 0);
  }, 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  breakdown.replaceChildren(...droughtClasses.map(([label, color], i) => {
    const entry = document.createElement('div');
    const name = document.createElement('dt');
    const swatch = document.createElement('span');
    swatch.style.backgroundColor = color;
    name.append(swatch, label);
    const bar = document.createElement('meter');
    bar.max = total || 1;
    bar.value = values[i];
    bar.setAttribute('aria-hidden', 'true');
    const value = document.createElement('dd');
    value.textContent = values[i] > 0 && values[i] < .5 ? '<1' : acreage.format(values[i]);
    entry.append(name, bar, value);
    return entry;
  }));
  const note = E('droughtNote');
  note.textContent = acreage.format(total) + ' acres newly mapped this week through replay time.';
}

function hmsTimestamp(text) {
  const match = /^(\d{4})(\d{3})\s+(\d{2})(\d{2})$/.exec(text);
  if (!match) return NaN;
  return Date.UTC(Number(match[1]), 0, Number(match[2]), Number(match[3]), Number(match[4]));
}

function observedSmoke() {
  const now = replayTimestamp();
  const day = new Date(now).toISOString().slice(0, 10);
  const previous = new Date(now - 86400_000).toISOString().slice(0, 10);
  return [previous, day].flatMap(key => (archive.smoke[key]?.features ?? []).filter(feature => {
    if (!smokeTimes.has(feature)) {
      const { start, end } = feature.properties;
      smokeTimes.set(feature, [hmsTimestamp(start), hmsTimestamp(end)]);
    }
    const [start, end] = smokeTimes.get(feature);
    return start <= now && now <= end;
  }));
}

function renderModeledSmoke() {
  const status = E('modeledSmokeStatus');
  status.hidden = !shown.modeledSmoke;
  if (!shown.modeledSmoke) {
    renderStaticLayer('modeledSmoke', [], () => {});
    return;
  }
  const sixHours = 21600;
  const time = Math.floor(replayTimestamp() / 1000 / sixHours) * sixHours;
  const stamp = new Date(time * 1000);
  const month = stamp.toISOString().slice(5, 7);
  const models = regionalLayers().map(scope => {
    const key = scope + '-modeled-smoke-' + month;
    requestArchive(key, '/data/' + key + '.json', data => {
      smokeModels.set(key, { bounds: data.bounds, snapshots: new Map(data.snapshots) });
    }, () => { if (state.mode === 'archive') renderModeledSmoke(); });
    const model = smokeModels.get(key);
    return { scope, key, model, png: model?.snapshots.get(time) };
  });
  const label = 'HRRR smoke · ' + displayDay(stamp.toISOString().slice(0, 10)) + ' · ' + boiseTime.format(stamp);
  status.textContent = models.some(({ png }) => png) ? label :
    models.every(({ png }) => png === '') ? label + ' · below display threshold' :
    models.some(({ model, key }) => !model && archiveRequests.get(key) === 'loading') ? 'Loading HRRR smoke…' :
      'HRRR smoke unavailable at this time';
  renderStaticLayer('modeledSmoke', [state.view, time, ...models.map(({ png }) => png)], () => {
    for (const { scope, model, png } of models) {
      if (!png) continue;
      const [west, south, east, north] = model.bounds;
      const image = L.imageOverlay('data:image/png;base64,' + png, [[south, west], [north, east]],
        { pane: 'modeledSmoke', className: 'modeled-smoke', alt: label }).addTo(layers.modeledSmoke);
      if (state.scope !== 'boise') clipSmoke(image.getElement(), scope, model.bounds);
    }
  });
}

const smokeClips = new Map();
function clipPath(id, units) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const clip = document.createElementNS(ns, 'clipPath');
  clip.id = id;
  clip.setAttribute('clipPathUnits', units);
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.position = 'absolute';
  svg.append(clip);
  map.getContainer().append(svg);
  return clip;
}
function setClipGeometry(clip, geometries, project) {
  const paths = geometries.flatMap(geometry => {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    return polygons.map(polygon => {
      const path = document.createElementNS(clip.namespaceURI, 'path');
      path.setAttribute('clip-rule', 'evenodd');
      path.setAttribute('d', polygon.map(ring => ring.map(([lon, lat], i) =>
        (i ? 'L' : 'M') + project(lat, lon)).join(' ') + 'Z').join(' '));
      return path;
    });
  });
  clip.replaceChildren(...paths);
}
function updateCoverageClip() {
  const live = state.mode === 'live';
  const view = live ? state.liveArea : state.view;
  const shapes = live ? liveShapes : coverageShapes;
  const value = view !== 'boise' && shapes.length ? 'url(#state-selection-clip)' : '';
  for (const name of ['smoke', 'closures']) map.getPane(name).style.clipPath = value;
  if (!value) return;
  coverageClip ??= clipPath('state-selection-clip', 'userSpaceOnUse');
  setClipGeometry(coverageClip, shapes.map(shape => shape.geometry), (lat, lon) => {
    const point = map.latLngToLayerPoint([lat, lon]);
    return point.x + ' ' + point.y;
  });
}
function clipSmoke(image, scope, bounds) {
  const zones = zonesFor(state.view);
  const features = regionalArchives.get(scope).region.features.filter(feature =>
    zones.includes(feature.properties.name.toLowerCase()));
  const key = [scope, ...features.map(feature => feature.properties.name)].join('-');
  if (!smokeClips.has(key)) {
    const [west, south, east, north] = bounds;
    const topLeft = map.project([north, west], 0);
    const bottomRight = map.project([south, east], 0);
    const clip = clipPath('smoke-clip-' + key, 'objectBoundingBox');
    setClipGeometry(clip, features.map(feature => feature.geometry), (lat, lon) => {
      const point = map.project([lat, lon], 0);
      return ((point.x - topLeft.x) / (bottomRight.x - topLeft.x)).toFixed(6) + ' ' +
        ((point.y - topLeft.y) / (bottomRight.y - topLeft.y)).toFixed(6);
    });
    smokeClips.set(key, clip.id);
  }
  image.style.clipPath = 'url(#' + smokeClips.get(key) + ')';
}

function satelliteAt(time) {
  const geometryField = state.scope === 'boise' ? 3 : 2;
  return regionalLayers().flatMap(scope => {
    const rows = satellitePerimeters.get(scope) || [];
    const end = prefix(rows, time, row => row[0]);
    const start = prefix(rows, time - 86400, row => row[0]);
    return rows.slice(start, end).filter(row => row[1] > time && row[geometryField]).map(row => row[geometryField]);
  });
}

function renderStatic() {
  const day = current();
  renderModeledSmoke();
  renderIncidentMarkers(day, replayTimestamp());
  renderStaticLayer('perimeters', shown.perimeters ?
    [state.selected, shown.scar && Boolean(currentGrowth()), ...Array.from(mappedPerimeters.values(), row => row.shape)] :
    [], () => { if (shown.perimeters) drawFireExtents(mappedPerimeters, false); });
  renderStaticLayer('later', shown.later ?
    [state.selected, ...Array.from(laterPerimeters.values(), row => row.shape)] :
    [], () => { if (shown.later) drawFireExtents(laterPerimeters, true); });
  renderStaticLayer('crews', shown.crews ? [archive, regionalShifts, day, state.selected] : [], () => {
    if (shown.crews) for (const [id, shift] of datedShifts()) drawWorkAreas(fires.get(id), shift);
  });
  const outlines = shown.perimeters ? satelliteAt(replayTimestamp() / 1000) : [];
  renderStaticLayer('satellitePerimeters', outlines, () => {
    if (!outlines.length) return;
    L.geoJSON(outlines, {
      pane: 'fireExtent',
      style: { color: '#b56e1b', weight: 1.8, dashArray: '4 5', fillColor: '#f3b251', fillOpacity: .10 },
      onEachFeature: (feature, layer) => layer.bindPopup(popup('NASA FEDS · satellite fire outline',
        number(feature.properties.newPixels) + ' newly detected VIIRS pixels in this snapshot.',
        'Satellite estimate based on grouped heat detections.',
        sourceLink('NASA Fire Events Data Suite', nasaFeds)))
    }).addTo(layers.satellitePerimeters);
  });
  const smoke = shown.smoke ? observedSmoke() : [];
  renderStaticLayer('smoke', smoke, () => {
    if (!smoke.length) return;
    L.geoJSON(smoke, {
      pane: 'smoke',
      renderer: smokeRenderer,
      style: feature => {
        const density = feature.properties.density?.toLowerCase();
        return { className: 'smoke-plume', color: '#746b7c', fillColor: '#8e8598', weight: .9, opacity: .67,
          fillOpacity: density === 'heavy' ? .38 : density === 'medium' ? .28 : .18 };
      },
      onEachFeature: (feature, layer) => layer.bindPopup(popup((feature.properties.density || 'Satellite') + ' visible smoke',
        boiseTime.format(new Date(smokeTimes.get(feature)[0])) + '–' +
        boiseTime.format(new Date(smokeTimes.get(feature)[1])), 'Visible smoke extent. Smoke can drift far from its source.',
        sourceLink('NOAA Hazard Mapping System', 'https://www.ospo.noaa.gov/products/land/hms.html')))
    }).addTo(layers.smoke);
  });

  renderStaticLayer('operations', [displayedOps], () => {
    if (!displayedOps) return;
    const fire = fires.get(state.selected);
    L.imageOverlay(displayedOps.image, displayedOps.bounds, {
      pane: 'operations', opacity: .84, className: 'ops-overlay',
      alt: fire.name + ' ' + displayedOps.kind + ' operations map on ' + displayDay(day)
    }).addTo(layers.operations);
  });
}

function recentHeatWindow(day, now) {
  const rows = archive.hotspots[day] ?? noDetections;
  const observedAt = row => Date.parse(row[2]);
  return [rows, prefix(rows, now - 6 * 3600_000 - 1, observedAt), prefix(rows, now, observedAt)];
}
function viewShape(geometry) {
  if (!shapeCache.has(geometry)) shapeCache.set(geometry, mapShape(geometry));
  return shapeCache.get(geometry);
}
function indexFlightHeat(rows, infrared) {
  flightHeat = new Map();
  flightInfrared = infrared;
  for (const [lon, lat] of rows) {
    const key = Math.floor(lon / heatIndexSize) + ':' + Math.floor(lat / heatIndexSize);
    if (!flightHeat.has(key)) flightHeat.set(key, []);
    flightHeat.get(key).push([lon, lat]);
  }
}
function overRecentHeat(lon, lat) {
  if (flightInfrared.some(item => containsPoint(item, lon, lat))) return true;
  const x = Math.floor(lon / heatIndexSize), y = Math.floor(lat / heatIndexSize);
  for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) {
    if (flightHeat.get(i + ':' + j)?.some(point => miles(lon, lat, point) <= heatRadiusMiles)) return true;
  }
  return false;
}
function renderLandArea(data, time) {
  const output = E('landArea');
  const stats = data?.stats;
  const last = stats?.[prefix(stats, time, row => row[0]) - 1];
  const totals = data ? data.zones.map(([name, land], i) => [name, last?.[i + 1] ?? 0, land])
    .filter(([name]) => state.scope === 'boise' || zonesFor(state.view).includes(name.toLowerCase())) : [];
  if (totals.length > 1) totals.unshift(['Combined', totals.reduce((n, row) => n + row[1], 0),
    totals.reduce((n, row) => n + row[2], 0)]);
  const text = totals.map(([name, acres, land]) => {
    const share = acres > 0 && acres / land < .000005 ? '<0.001%' : percent.format(acres / land);
    return state.scope === 'boise' || stateViews[state.view]?.name === name ? share + ' · ' + acreage.format(acres) + ' acres' :
      name + ' ' + share;
  }).filter((_, index) => !stateViews[state.view] || totals[index][0] === stateViews[state.view].name).join('  ·  ');
  if (output.textContent !== text) output.textContent = text || 'Awaiting footprint data';
  output.title = totals.map(([name, acres]) => name + ' · ' + acreage.format(acres) + ' mapped acres').join('\n');
}
function renderHeatMarkers() {
  if (state.mode !== 'archive') return;
  const zoom = map.getZoom();
  const resolution = zoom < 8 ? .24 : zoom < 10 ? .07 : zoom >= 12 ? .004 : .014;
  if (markerResolution === resolution) return;
  markerResolution = resolution;
  layers.hotspots.clearLayers();
  const grid = new Map();
  for (const row of exteriorHeat) {
    const key = Math.round(row[0] / resolution) + ',' + Math.round(row[1] / resolution);
    const previous = grid.get(key);
    grid.set(key, { row, count: (previous?.count || 0) + 1 });
  }
  for (const { row, count } of grid.values()) {
    L.circleMarker([row[1], row[0]], {
      pane: 'heat', radius: Math.min(7, 2.6 + Math.log(count)), weight: .7,
      color: '#aa4d10', fillColor: '#f18f32', fillOpacity: .69, opacity: .75
    }).bindPopup(popup('Satellite heat outside mapped perimeter', count + ' nearby detections in the last six hours',
      'Latest mapped detection ' + row[2].slice(11, 16) + ' MDT · ' + row[3])).addTo(layers.hotspots);
  }
}

function renderHeat() {
  const data = currentGrowth();
  const now = replayTimestamp();
  const time = now / 1000;
  const extents = Array.from(mappedPerimeters.values(), item => viewShape(item.shape.geometry));
  const surveys = [...currentSurveys.values()].filter(row => now - Date.parse(row.capturedAt) <= 36 * 3600_000);
  const windows = [days[state.day - 1], current()].map(day => recentHeatWindow(day, now));
  const key = [archive, shown.hotspots, shown.irHeat, ...windows.flat(), ...extents, null, ...surveys];
  if (!sameItems(heatKey, key)) {
    heatKey = key;
    const irPoints = [];
    const infrared = [];
    for (const survey of surveys) for (const { geometry } of survey.heat.features) {
      if (geometry.type === 'Point') irPoints.push(geometry.coordinates);
      if (geometry.type === 'MultiPoint') irPoints.push(...geometry.coordinates);
      if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') infrared.push(viewShape(geometry));
    }
    const detections = windows.flatMap(([rows, start, end]) => rows.slice(start, end));
    indexFlightHeat([...detections, ...irPoints], infrared);
    interiorHeat = shown.irHeat ? irPoints : [];
    infraredHeat = shown.irHeat ? infrared : [];
    exteriorHeat = [];
    for (const row of shown.hotspots ? detections : []) {
      const layer = extents.some(extent => containsPoint(extent, row[0], row[1])) ? interiorHeat : exteriorHeat;
      layer.push(row);
    }
    markerResolution = null;
  }
  renderHeatMarkers();
  renderLandArea(data, time);
  const options = { time, extents, coverage: filterCoverage ? coverageShapes : null, hot: interiorHeat, infrared: infraredHeat, scar: shown.scar, estimate: shown.growth };
  fireSurface.set(data, options, data ? prefix(data.pieces, time, row => row[0]) : 0);
}
function windHour() {
  return state.day * 24 + state.second / 3600;
}
function windReadout(value) {
  return value.speed < 0.35 ? 'Calm' : number(value.speed) + ' mph from ' + cardinal(value.from);
}
function armWindProbe(active) {
  if (active) map.closePopup();
  windProbeArmed = active;
  E('windProbe').ariaPressed = String(active);
  E('windProbe').textContent = active ? 'Choose a point' : 'Wind at point';
  map.getContainer().classList.toggle('wind-probing', active);
}
function inspectWind(event) {
  if (!windProbeArmed) return;
  armWindProbe(false);
  const value = currentWind()?.sample(event.latlng.lat, event.latlng.lng, windHour());
  const contents = value ? popup('Modeled wind at 10 m', windReadout(value),
    'From ' + Math.round(value.from) + '° · ' + localClock(state.second) + ' MDT',
    sourceLink('ECMWF IFS via Open-Meteo', 'https://open-meteo.com/en/docs/historical-weather-api'))
    : popup('Wind at this point', 'Outside the archived model grid.');
  L.popup().setLatLng(event.latlng).setContent(contents).openOn(map);
}
function updateExposure(grid) {
  const status = E('exposureStatus');
  const enabled = shown.wind && shown.exposure;
  const sources = regionalLayers();
  const terrainScope = sources.join('+');
  if (sources.length > 1 && !terrainByScope.has(terrainScope) && sources.every(scope => terrainSources.has(scope))) {
    const models = sources.map(scope => terrainSources.get(scope));
    terrainByScope.set(terrainScope, spreadTerrain({ size: models[0].size, tiles: Object.assign({}, ...models.map(model => model.tiles)) }));
  }
  const terrain = terrainByScope.get(terrainScope);
  status.hidden = !enabled;
  if (!enabled || !grid || !terrain) {
    if (exposureKey) {
      exposureKey = null;
      exposureResults.clear();
      windLayer.setExposure([]);
    }
    if (!enabled) return;
    if (!grid) {
      status.textContent = 'Waiting for modeled wind.';
      return;
    }
    const keyFor = scope => layerKey(scope, 'spread-terrain');
    status.textContent = sources.some(scope => archiveRequests.get(keyFor(scope)) === 'error') ?
      'Terrain data incomplete.' : 'Loading terrain data…';
    for (const scope of sources) {
      const key = keyFor(scope);
      requestArchive(key, '/data/' + key + '.json', data => {
        terrainSources.set(scope, data);
        terrainByScope.set(scope, spreadTerrain(data));
      }, () => { if (showingScope(scope) || state.mode === 'archive' && state.scope === 'boise') {
        updateExposure(currentWind());
      } }, 2);
    }
    return;
  }

  const hour = Math.floor(windHour());
  const stamp = replayTimestamp();
  const bounds = map.getBounds();
  // Include fires just offscreen if their modeled downwind area can reach the view.
  const nearby = L.latLngBounds([bounds.getSouth() - .14, bounds.getWest() - .14],
    [bounds.getNorth() + .14, bounds.getEast() + .14]);
  const candidates = [];
  for (const [id, { shape }] of mappedPerimeters) {
    const fire = fires.get(id);
    if (Date.parse(fire.outAt) <= stamp) continue;
    const footprint = viewShape(shape.geometry);
    if (footprint.bounds.intersects(nearby)) candidates.push({ fire, footprint });
  }
  const key = [grid, hour, ...candidates.map(({ footprint }) => footprint)];
  if (sameItems(exposureKey, key)) return;
  exposureKey = key;
  if (exposureGrid !== grid || exposureHour !== hour) {
    if (exposureGrid !== grid) windLayer.setExposure([]);
    exposureResults.clear();
    exposureGrid = grid;
    exposureHour = hour;
  }
  if (!candidates.length) {
    windLayer.setExposure([]);
    status.textContent = 'No active fires with dated perimeters near this view.';
    return;
  }

  if (!status.textContent.startsWith('Red arrows')) status.textContent = 'Updating downwind exposure…';
  const windAt = (lat, lon) => grid.sample(lat, lon, hour);
  const results = candidates.map(({ fire, footprint }) => {
    if (!exposureResults.has(footprint)) {
      const result = terrain.prepare(footprint.bounds)
        .then(sample => downwindFootprint(footprint, terrain.size, sample, windAt))
        .catch(error => {
          console.warn('Downwind terrain for ' + fire.name + ': ' + error.message);
          return null;
        });
      exposureResults.set(footprint, result);
    }
    return exposureResults.get(footprint).then(area => area && { fire, area });
  });
  Promise.all(results).then(rows => {
    if (key !== exposureKey || state.mode !== 'archive') return;
    const screened = rows.filter(Boolean);
    windLayer.setExposure(screened.map(({ area }) => area));
    status.textContent = screened.length === 0 ? 'No downwind screening area in these conditions.' :
      screened.length === 1 ? 'Red arrows · downwind from ' + screened[0].fire.name :
        'Red arrows · downwind from ' + screened.length + ' mapped fires near this view';
  });
}

function weather() {
  const fire = fires.get(state.selected);
  const target = fire?.location || archive.coverage.center;
  const grid = currentWind();
  const visibleField = shown.wind && grid;
  windLayer.set(visibleField, windHour());
  updateExposure(grid);
  E('windLegend').hidden = !visibleField;
  if (!visibleField && windProbeArmed) armWindProbe(false);
  const seasonSecond = state.day * daySeconds + state.second;
  const stationReadings = (archive.stations ?? []).flatMap(station => {
    if (filterCoverage && !inCoverage(...station.location)) return [];
    const row = station.observations[prefix(station.observations, seasonSecond, pointTime) - 1];
    return row && seasonSecond - row[0] <= 90 * 60 ? [{ station, row }] : [];
  });
  layers.wind.clearLayers();
  if (shown.stations) for (const { station, row } of stationReadings) {
    const [time, temperature, humidity, direction, speed] = row;
    const wind = Number.isFinite(speed) ? number(speed) + ' mph' : 'Wind unreported';
    const directionText = Number.isFinite(direction) && speed ? ' from ' + cardinal(direction) : '';
    const icon = L.divIcon({ className: 'station-icon', iconSize: [64, 19], iconAnchor: [10, 9],
      html: '<span class="station-arrow" style="transform:rotate(' + (Number.isFinite(direction) ? direction + 180 : 0) +
        'deg)">' + (Number.isFinite(direction) && speed ? '▲' : '·') + '</span><span>' + station.id + '</span>' });
    L.marker([station.location[1], station.location[0]], { icon, title: station.id + ' observed wind' })
      .bindPopup(popup(station.name + ' · observed METAR', wind + directionText,
        localClock(time % daySeconds) + ' MDT · ' + number(temperature) + ' °F · ' + number(humidity) + '% RH',
        sourceLink('IEM ASOS archive', 'https://mesonet.agron.iastate.edu/request/download.phtml'))).addTo(layers.wind);
  }
  const model = grid?.sample(target[1], target[0], windHour());
  const hour = Math.floor(windHour());
  const nearest = archive.weather.reduce((best, site) =>
    !best || miles(...site.grid, target) < miles(...best.grid, target) ? site : best, null);
  const nearby = nearest && miles(...nearest.grid, target) <= 25 ? nearest : null;
  const content = E('weatherContent');
  E('weatherSite').textContent = model ? 'Modeled 10 m wind' : nearby?.name ?? '';
  content.replaceChildren();
  if (model) content.append(p('weather-reading', windReadout(model)));
  if (nearby) {
    const series = nearby.hourly;
    const reading = number(series.temperature_2m[hour]) + ' °F · ' + number(series.relative_humidity_2m[hour]) + '% RH';
    const speed = series.wind_speed_10m[hour];
    const direction = series.wind_direction_10m[hour];
    if (!model && Number.isFinite(speed) && Number.isFinite(direction)) {
      content.append(p('weather-reading', number(speed) + ' mph from ' + cardinal(direction)));
    }
    content.append(p('detail-note', nearby.name + ' model point · ' + reading + ' · gusts ' + number(series.wind_gusts_10m[hour]) + ' mph'));
  }
  if (!model && !nearby) content.append(p('muted', 'No modeled wind available at this location.'));
  const closestObservation = stationReadings.sort((a, b) =>
    miles(...a.station.location, target) - miles(...b.station.location, target))[0];
  if (closestObservation) {
    const { station, row: [time, temperature, , direction, speed] } = closestObservation;
    const distance = miles(...station.location, target);
    content.append(p('detail-note station-reading', station.id + ' observed · ' + number(distance) + ' mi away · ' +
      localClock(time % daySeconds) + ' MDT · ' + number(temperature) + ' °F · ' + number(speed) + ' mph' +
      (Number.isFinite(direction) && speed ? ' from ' + cardinal(direction) : '')));
  }
}
function renderIncident() {
  const fire = fires.get(state.selected);
  const day = current();
  currentReport = archive.reports.find(row => row.day === day && row.id === fire.id);
  E('incidentTitle').textContent = fire.name;
  E('incidentSubtitle').textContent = [fire.county && fire.county + ' County', fire.identifier, state.scope === 'boise' ? fire.distanceMi + ' mi from Boise' : fire.state?.replace('US-', '')].filter(Boolean).join(' · ');
  E('acreLabel').textContent = currentReport ? 'Acres in daily report' : fire.acreageKind + ' · archive';
  E('acreage').textContent = number(currentReport?.acres ?? fire.acres);
  E('containment').textContent = currentReport ? currentReport.contained + '%' : '—';
  const host = E('staffContent');
  host.replaceChildren();
  E('staffSource').hidden = !currentReport;
  const timestamp = replayTimestamp();
  const status = Date.parse(fire.discoveredAt) > timestamp ? 'Discovery ' + displayDay(fire.discovery) :
    Date.parse(fire.outAt) <= timestamp ? 'Reported out' : Date.parse(fire.controlledAt) <= timestamp ? 'Reported controlled' :
    Date.parse(fire.containedAt) <= timestamp || currentReport?.contained === 100 ? 'Reported contained' :
    currentReport ? 'Daily incident report available' : 'Discovered ' + displayDay(fire.discovery);
  E('incidentStatus').textContent = status;
  const stateSource = E('stateFireSource');
  stateSource.hidden = !fire.stateRecord;
  if (fire.stateRecord) stateSource.href = waDnr + '/query?' + new URLSearchParams({
    where: 'FIREEVENT_ID=' + fire.stateRecord, outFields: 'FIREEVENT_ID,INCIDENT_NM,RES_ORDER_NO,DSCVR_DT,DSCVR_TM,ACRES_BURNED',
    returnGeometry: 'false', f: 'pjson'
  });
  const extent = mappedPerimeters.get(fire.id);
  E('fireExtentStatus').textContent = extent ? extent.label + ' · ' + evidenceDate(extent) +
    ' · ' + number(extent.acres) + ' mapped acres' : 'No dated perimeter available for this replay time.';
  E('fireExtentSource').hidden = !extent;
  if (extent) {
    E('fireExtentSource').href = extent.url;
    E('fireExtentSource').textContent = extent.scan ? 'Source scan ↗' : 'Source geometry ↗';
  }
  E('nextSurvey').hidden = Boolean(extent) || !Number.isFinite(nextPerimeterTime(fire.id));
  const shift = groundShift();
  const locations = shift?.workAreas?.length || 0;
  const lines = shift?.workLines?.length || 0;
  E('shiftCoverage').textContent = hasMappedShift(shift) ?
    displayDay(shift.day) + ' day shift · ' + locations + ' mapped ' + (locations === 1 ? 'location' : 'locations') +
      (lines ? ' · ' + lines + ' traced ' + (lines === 1 ? 'line' : 'lines') : '') :
    shift ? 'Published sheet available for ' + displayDay(shift.day) + '.' :
      'No archived shift sheet for this incident on ' + displayDay(day) + '.';
  const lastShift = shiftChoices().at(-1);
  const incidentLast = mappedShifts.filter(row => row.incident === fire.id).at(-1);
  const coverage = coverageName(state.view);
  const ranges = [];
  if (incidentLast && !hasMappedShift(shift)) ranges.push(fire.name + ' through ' + displayDay(incidentLast.day));
  if (lastShift && lastShift.day !== incidentLast?.day) ranges.push(coverage + ' through ' + displayDay(lastShift.day));
  E('shiftRange').textContent = ranges.join(' · ');
  const shiftSource = E('shiftSource');
  shiftSource.hidden = !shift;
  if (shift) shiftSource.href = shift.source;
  const availableShift = nearestMappedShift();
  const browseIdaho = !availableShift && state.scope === 'boise';
  E('nextShift').hidden = !availableShift && !browseIdaho;
  if (availableShift) E('nextShift').textContent = 'Jump to ' + displayDay(availableShift.day) + ' · ' +
    fires.get(availableShift.incident).name + ' →';
  else if (browseIdaho) E('nextShift').textContent = 'Browse later Idaho shifts →';
  if (currentReport) {
    E('staffSource').href = currentReport.url;
    const grid = document.createElement('div');
    grid.className = 'resource-grid';
    for (const [key, label] of [['personnel', 'People'], ['crews', 'Crews'], ['engines', 'Engines'], ['helicopters', 'Helos']]) {
      const cell = document.createElement('div');
      const strong = document.createElement('strong');
      const small = document.createElement('small');
      strong.textContent = number(currentReport[key]);
      small.textContent = label;
      cell.append(strong, small);
      grid.append(cell);
    }
    host.append(grid);
  } else {
    host.append(p('muted', coverageSets.reports.has(day) ?
      'No matched national staffing row for this incident and date.' : 'The daily situation report is unavailable.'));
  }
}
function renderOpsChooser() {
  const options = shiftSheets();
  const picker = E('opsSelect');
  E('opsControls').hidden = !options.length;
  displayedOps = null;
  if (!options.length) {
    opsChooserKey = null;
    return;
  }
  const day = current();
  const matching = options.find(row => row.day === day && row.kind === state.opsKind) ||
    options.find(row => row.day === day);
  const selected = matching || options.find(row => row.day > day) || options.at(-1);
  if (shown.operations && matching?.image) displayedOps = matching;
  const key = state.selected + ':' + day + ':' + state.opsKind;
  if (opsChooserKey !== key) {
    picker.replaceChildren(...options.map(row => {
      const option = document.createElement('option');
      option.value = sheetKey(row);
      option.textContent = displayDay(row.day) + (row.kind === 'ground' ? ' · Ground operations' : ' · Air operations');
      return option;
    }));
    picker.value = sheetKey(selected);
    opsChooserKey = key;
  }
  syncOpsActions();
}
const sheetKey = row => row.kind + ':' + row.day;
function shiftSheets() {
  const sheets = new Map();
  for (const row of [...ops, ...regionalShifts]) {
    if (row.incident === state.selected && !sheets.has(sheetKey(row))) sheets.set(sheetKey(row), row);
  }
  return [...sheets.values()].sort((a, b) => a.day.localeCompare(b.day) || a.kind.localeCompare(b.kind));
}
function syncOpsActions() {
  const selected = shiftSheets().find(row => sheetKey(row) === E('opsSelect').value);
  if (!selected) return;
  E('opsOriginal').href = selected.source;
  E('opsButton').hidden = !selected.image;
  E('opsButton').textContent = displayedOps === selected ? 'Hide reference sheet' : 'Show reference sheet';
}
function renderDirectory() {
  const query = E('incidentSearch').value.trim().toLowerCase();
  const eligible = archive.incidents.filter(fire =>
    !query || [fire.name, fire.county, fire.identifier, fire.officialName, fire.state, stateNames[fire.state]].join(' ').toLowerCase().includes(query));
  if (!query) eligible.sort((a, b) => (b.acres || 0) - (a.acres || 0));
  E('directoryCount').textContent = eligible.length + ' records';
  E('moreIncidents').hidden = eligible.length <= directoryLimit;
  E('incidentList').replaceChildren(...eligible.slice(0, directoryLimit).map(fire => {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    if (fire.id === state.selected) button.setAttribute('aria-current', 'true');
    const name = document.createElement('span');
    const when = document.createElement('time');
    name.textContent = fire.name;
    when.dateTime = fire.discovery;
    when.textContent = displayDay(fire.discovery);
    button.append(name, when);
    button.addEventListener('click', () => choose(fire.id, false));
    li.append(button);
    return li;
  }));
}
function renderClock() {
  const day = current();
  const time = localClock(state.second, true);
  E('clockInput').value = Math.floor(state.second);
  E('clockInput').setAttribute('aria-valuetext', time);
  E('dateReadout').textContent = fullDay.format(date(day)) + ' · ' + time;
}
function renderDay() {
  const day = current();
  E('dayInput').value = state.day;
  E('dayInput').setAttribute('aria-valuetext', fullDay.format(date(day)));
  renderClock();
  const launches = archive.incidents.filter(item => item.discovery === day).length;
  const heat = archive.hotspots[day]?.length;
  const smokeDay = new Date(replayTimestamp()).toISOString().slice(0, 10);
  const smoke = observedSmoke().length;
  const smokeLabel = archive.smoke[smokeDay] && coverageSets.smoke.has(smokeDay) ?
    number(smoke) + ' timed smoke shapes' : 'Smoke archive unavailable';
  const heatLabel = heat === undefined ?
    (sourceScopes().some(scope => archiveRequests.get(scope + '-hms-' + day.slice(5, 7)) === 'error') ? 'Regional satellite layer unavailable' : 'Loading regional satellite layer…') :
    number(heat) + (state.scope !== 'boise' ? ' hourly heat cells' : ' heat detections') + ' · ' + smokeLabel;
  E('dailyCounts').textContent = number(launches) + ' fire discoveries · ' + heatLabel;
  const count = archive.incidents.length;
  E('statusBanner').textContent = coverageName(state.view) +
    ' · ' + number(count) + ' fire records';
  E('mapLabel').textContent = displayedOps ? 'USGS TOPO + ' + displayDay(day).toUpperCase() + ' OPS' :
    hasMappedShift(groundShift()) && shown.crews ? 'USGS TOPO · ' + displayDay(day).toUpperCase() + ' DAY SHIFT' : 'USGS TOPO';
  E('dropNote').hidden = !shown.effects;
}
function tracksAt(day) {
  if (state.scope === 'boise') return archiveAir?.days[day];
  const dayIndex = days.indexOf(day);
  const bundles = sourceScopes().map(scope => regionalTracks.get(aircraftKey(dayIndex, scope))?.[day]);
  if (bundles.every(rows => !rows)) return;
  const cached = dailyCombinedTracks.get(day);
  if (sameItems(cached?.bundles, bundles)) return cached.tracks;
  const aircraft = new Map();
  for (const track of bundles.flatMap(rows => rows || [])) {
    const existing = aircraft.get(track.registration);
    if (!existing) aircraft.set(track.registration, track);
    else {
      const points = new Map(existing.points.map(point => [point[0], point]));
      for (const point of track.points) if (!points.has(point[0])) points.set(point[0], point);
      aircraft.set(track.registration, { ...existing, callsigns: [...new Set([...existing.callsigns, ...track.callsigns])],
        points: [...points.values()].sort((a, b) => a[0] - b[0]) });
    }
  }
  const tracks = [...aircraft.values()].flatMap(track => {
    if (!filterCoverage) return [track];
    const points = track.points.filter(([, lon, lat]) => inCoverage(lon, lat));
    return points.length ? [{ ...track, points }] : [];
  });
  dailyCombinedTracks.set(day, { bundles, tracks });
  if (dailyCombinedTracks.size > 5) dailyCombinedTracks.delete(dailyCombinedTracks.keys().next().value);
  return tracks;
}

function tracksForDay() {
  if (indexedDay === state.day) return dayTracks;
  const registry = new Map();
  for (const offset of [-1, 0, 1]) {
    for (const track of tracksAt(days[state.day + offset]) || []) {
      let points = track.points;
      if (offset === -1) points = points.filter(point => point[0] >= daySeconds - seasonFixWindow);
      if (offset === 1) points = points.slice(0, prefix(points, maxTrackGap, point => point[0]));
      if (!points.length) continue;
      const previous = registry.get(track.registration);
      const metadata = offset === 1 && previous ? previous : track;
      const adjusted = offset ? points.map(([time, ...fix]) => [time + offset * daySeconds, ...fix]) : points;
      registry.set(track.registration, { ...metadata, points: [...(previous?.points || []), ...adjusted] });
    }
  }
  indexedDay = state.day;
  dayTracks = [...registry.values()];
  return dayTracks;
}
const pointTime = point => point[0];

function sampleTrack(points, time) {
  const end = prefix(points, time, pointTime);
  const fix = points[end - 1];
  if (!fix) return null;
  const next = points[end];
  const age = time - fix[0];
  const duration = next ? next[0] - fix[0] : Infinity;
  if (duration > maxTrackGap) {
    return age <= lastFixWindow ? { point: fix, fix, end, kind: age ? 'last' : 'observed' } : null;
  }
  const progress = age / duration;
  const between = (start, finish) => start + (finish - start) * progress;
  const horizontal = (next[1] - fix[1]) * Math.cos((fix[2] + next[2]) * Math.PI / 360);
  const vertical = next[2] - fix[2];
  const direction = horizontal || vertical ? Math.atan2(horizontal, vertical) * 180 / Math.PI : fix[4];
  const groundSpeed = Math.hypot(horizontal, vertical) * 60 * 3600 / duration;
  const altitude = Number.isFinite(fix[3]) && Number.isFinite(next[3]) ? between(fix[3], next[3]) : fix[3];
  const point = [time, between(fix[1], next[1]), between(fix[2], next[2]), altitude, direction,
    age ? groundSpeed : fix[5]];
  return { point, fix, end, kind: age ? 'estimated' : 'observed' };
}

function perimeterDistance({ geometry, bounds }, lon, lat) {
  const xScale = 69.05 * Math.cos(lat * Math.PI / 180);
  const xGap = Math.max(0, lon - bounds.getEast(), bounds.getWest() - lon) * xScale;
  const yGap = Math.max(0, lat - bounds.getNorth(), bounds.getSouth() - lat) * 69.05;
  // The detail panel and spray effects only use distances within two miles.
  if (xGap * xGap + yGap * yGap > 4) return Infinity;
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  let closest = Infinity;
  for (const polygon of polygons) {
    let inside = false;
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const [x0, y0] = ring[i - 1];
        const [x1, y1] = ring[i];
        if ((y0 > lat) !== (y1 > lat) && lon < x0 + (x1 - x0) * (lat - y0) / (y1 - y0)) inside = !inside;
        const ax = (lon - x0) * xScale;
        const ay = (lat - y0) * 69.05;
        const dx = (x1 - x0) * xScale;
        const dy = (y1 - y0) * 69.05;
        const lengthSquared = dx * dx + dy * dy;
        const fraction = lengthSquared ? Math.max(0, Math.min(1, (ax * dx + ay * dy) / lengthSquared)) : 0;
        closest = Math.min(closest, (ax - dx * fraction) ** 2 + (ay - dy * fraction) ** 2);
      }
    }
    if (inside) return 0;
  }
  return Math.sqrt(closest);
}
function recentOverviewFix(points, second) {
  const end = prefix(points, second, pointTime);
  const fix = points[end - 1];
  return fix && second - fix[0] <= seasonFixWindow ? { point: fix, fix, end, kind: 'overview' } : null;
}
function visibleAircraft() {
  if (state.mode === 'live') return (state.live?.records || []).filter(track =>
    state.liveArea === 'boise' || liveShapes.some(shape => containsPoint(shape, track.lon, track.lat))).map(track => ({
    ...track, point: [0, track.lon, track.lat, track.altitude, track.heading, track.speed], kind: 'live'
  }));
  const fire = fires.get(state.selected);
  const incidentRelevant = fire.discovery <= current() && (!fire.out || fire.out >= current());
  const geometry = mappedPerimeters.get(fire.id)?.shape.geometry;
  const extent = incidentRelevant && geometry ? viewShape(geometry) : null;
  return tracksForDay().flatMap(track => {
    const sample = sampleTrack(track.points, state.second) ||
      (state.playing && state.rate === 'season' ? recentOverviewFix(track.points, state.second) : null);
    if (!sample) return [];
    const [, lon, lat] = sample.point;
    if (filterCoverage && !inCoverage(lon, lat)) return [];
    const distance = extent ? perimeterDistance(extent, lon, lat) : null;
    const nearby = incidentRelevant && (distance === null ? miles(lon, lat, fire.location) <= 4 : distance <= 2);
    const hot = (track.role === 'Scooper' || track.role === 'Large tanker') && overRecentHeat(lon, lat);
    return [{ ...track, ...sample, nearby, perimeterMiles: distance, overHeat: hot }];
  });
}
function flightPopup(track) {
  const [second, , , altitude, , speed] = track.point;
  const live = track.kind === 'live';
  const time = live ? boiseTime.format(new Date(track.observedAt)) :
    (second < 0 ? displayDay(days[state.day - 1]) + ' · ' : '') + localClock((second + daySeconds) % daySeconds, true);
  const stateLabel = track.kind === 'estimated' ? 'Estimated between fixes' :
    track.kind === 'last' ? 'Last fix before a tracking gap' :
    track.kind === 'overview' ? 'Earlier recorded fix · full-season view' : 'Observed fix';
  return popup(track.registration + ' · ' + track.role,
    [registeredTypes.get(track.registration) || track.model, track.operator, live ? track.callsign : track.callsigns.join(', ')].filter(Boolean).join(' · '),
    stateLabel + ' · ' + time,
    number(altitude) + ' ft barometric · ' + number(speed) + (track.kind === 'estimated' ? ' kt along leg' : ' kt reported'),
    ...(track.nearby ? [track.perimeterMiles === null ? 'Within 4 mi of the reported origin.' :
      track.perimeterMiles === 0 ? 'Over the dated fire perimeter.' :
        number(track.perimeterMiles) + ' mi from the dated fire perimeter.'] : []),
    ...(track.overHeat ? ['Over recent infrared or satellite heat.'] : []),
    ...(showSpray(track) ? ['Illustrative spray effect. No drop event documented here.'] : []),
    ...(registeredTypes.has(track.registration) ? [sourceLink('FAA aircraft record',
      'https://registry.faa.gov/AircraftInquiry/Search/NNumberResult?NNumberTxt=' + track.registration.slice(1))] : []));
}
function showSpray(track) {
  if (!shown.effects || ['live', 'last', 'overview'].includes(track.kind)) {
    return false;
  }
  const limit = track.role === 'Scooper' ? waterProximityMiles :
    track.role === 'Large tanker' ? retardantProximityMiles : null;
  return limit !== null && (track.overHeat || Number.isFinite(track.perimeterMiles) && track.perimeterMiles <= limit);
}
function addAircraft(track) {
  const [, lon, lat] = track.point;
  const style = airStyle(track.role);
  const size = track.model === 'DC10' ? 49 : track.model === 'C130' ? 45 : style.size;
  const icon = L.divIcon({ className: 'air-symbol', iconSize: [size, size], iconAnchor: [size / 2, size / 2],
    html: '<div class="airframe">' + sprite(track.role) + '</div><span class="air-label" style="--flight-color:' +
      style.color + '">' + style.code + '</span><div hidden class="air-spray' +
      (track.role === 'Large tanker' ? ' retardant' : '') + '"></div>' });
  const marker = L.marker([lat, lon], { icon, pane: 'aviation', title: track.registration + ' · ' + track.role })
    .addTo(layers.aircraft);
  const pathStyle = { pane: 'trails', color: style.color, weight: 1.8, opacity: .8, interactive: false };
  const trail = L.polyline([], pathStyle).addTo(layers.trails);
  const leg = L.polyline([], { ...pathStyle, dashArray: '4 4' }).addTo(layers.trails);
  const button = document.createElement('button');
  button.className = 'flight-row';
  button.type = 'button';
  button.innerHTML = sprite(track.role) + '<span><strong></strong><small></small></span><span></span>';
  button.querySelector('strong').textContent = track.registration;
  const iconElement = marker.getElement();
  iconElement.setAttribute('aria-label', track.registration + ' · ' + style.label);
  const entry = { marker, trail, leg, button, track, frame: iconElement.querySelector('.airframe'),
    spray: iconElement.querySelector('.air-spray'), role: button.querySelector('small'), altitude: button.lastElementChild };
  marker.bindPopup(() => flightPopup(entry.track), { autoPan: false });
  button.addEventListener('click', () => {
    state.flight = track.registration;
    map.panTo(marker.getLatLng());
    marker.openPopup();
    renderFlights();
  });
  flightEntries.set(track.registration, entry);
  return entry;
}
function removeAircraft(registration, entry) {
  layers.aircraft.removeLayer(entry.marker);
  layers.trails.removeLayer(entry.trail);
  layers.trails.removeLayer(entry.leg);
  entry.button.remove();
  flightEntries.delete(registration);
}
function moveAircraft(entry, track, details) {
  entry.track = track;
  const [, lon, lat, altitude, heading] = track.point;
  const location = entry.marker.getLatLng();
  if (location.lat !== lat || location.lng !== lon) entry.marker.setLatLng([lat, lon]);
  if (entry.heading !== heading) {
    entry.frame.style.transform = 'rotate(' + (Number.isFinite(heading) ? heading : 0) + 'deg)';
    entry.heading = heading;
  }
  const opacity = track.kind === 'last' || track.kind === 'overview' ? .55 : 1;
  if (entry.opacity !== opacity) {
    entry.marker.setOpacity(opacity);
    entry.opacity = opacity;
  }
  const hideSpray = !showSpray(track);
  if (entry.spray.hidden !== hideSpray) entry.spray.hidden = hideSpray;
  if (track.kind !== 'live') {
    const first = prefix(track.points, state.second - 1200, pointTime);
    const weight = track.registration === state.flight ? 3.2 : 1.8;
    if (entry.points !== track.points || entry.first !== first || entry.end !== track.end) {
      const segments = [[]];
      for (let i = first; i < track.end; i++) {
        const point = track.points[i];
        if (i > first && point[0] - track.points[i - 1][0] > maxTrackGap) segments.push([]);
        segments.at(-1).push([point[2], point[1]]);
      }
      entry.trail.setLatLngs(segments.filter(segment => segment.length > 1));
      Object.assign(entry, { points: track.points, first, end: track.end });
    }
    if (entry.weight !== weight) {
      entry.trail.setStyle({ weight });
      entry.leg.setStyle({ weight });
      entry.weight = weight;
    }
    if (track.kind === 'estimated') {
      entry.leg.setLatLngs([[track.fix[2], track.fix[1]], [lat, lon]]);
    } else if (entry.estimated) entry.leg.setLatLngs([]);
    entry.estimated = track.kind === 'estimated';
  }
  if (details) {
    entry.role.textContent = track.role + (track.kind === 'overview' ? ' · earlier fix' :
      track.kind === 'last' ? ' · last fix' : track.nearby ? (track.perimeterMiles === 0 ? ' · over perimeter' : ' · near fire') : '');
    entry.altitude.textContent = number(altitude) + ' ft';
    if (entry.marker.isPopupOpen()) entry.marker.getPopup().setContent(flightPopup(track));
  }
}
function renderFlights(details = true) {
  const visible = shown.aircraft ? visibleAircraft() : [];
  const active = new Set(visible.map(track => track.registration));
  const flightList = E('flightContent');
  for (const [registration, entry] of flightEntries) {
    if (active.has(registration)) continue;
    removeAircraft(registration, entry);
    details = true;
  }
  for (const track of visible) {
    let entry = flightEntries.get(track.registration);
    if (!entry) {
      entry = addAircraft(track);
      details = true;
    }
    moveAircraft(entry, track, details);
  }
  if (!details) return;
  const live = state.mode === 'live';
  E('flightTitle').textContent = live ? 'Current observations' : 'Aircraft replay';
  const bounds = map.getBounds();
  const onMap = visible.filter(({ point: [, lon, lat] }) => bounds.contains([lat, lon])).length;
  E('flightCount').textContent = visible.length ?
    (onMap === visible.length ? onMap + ' on map' : onMap + ' on map · ' + visible.length + ' in archive area') : '';
  E('flightNote').textContent = live ? 'Matches the archive roster. Positions age between checks.' :
    state.playing && state.rate === 'season' ? 'Faded aircraft show fixes from the last two replay hours.' :
      'Dashed lines mark estimated movement. Faded aircraft show a last fix.';
  if (visible.length) {
    flightList.querySelector('p')?.remove();
    visible.sort((a, b) => Number(b.nearby) - Number(a.nearby) || a.registration.localeCompare(b.registration));
    visible.forEach((track, index) => {
      const button = flightEntries.get(track.registration).button;
      if (button !== flightList.children[index]) flightList.insertBefore(button, flightList.children[index] || null);
    });
  } else {
    const message = !shown.aircraft ? 'The aircraft layer is hidden.' : live ?
      (!state.live ? 'Checking the receiver feed…' : !state.live.available ? 'The current receiver feed is unavailable.' :
        state.live.stale ? 'No recent cached roster matches.' : 'No archive-roster aircraft observed in the area on this check.') :
      aircraftLoadFailed() ? 'Aircraft tracks could not load.' : tracksAt(current()) ?
        'No aircraft observed at this replay time.' : 'Loading archived tracks…';
    if (flightList.textContent !== message) flightList.replaceChildren(p('muted', message));
  }
  const browse = E('nextAircraft');
  const retry = aircraftLoadFailed();
  const laterToday = tracksAt(current())?.some(track => track.points.at(-1)[0] > state.second);
  browse.hidden = live || !shown.aircraft || !retry && !seekingAircraft &&
    (!tracksAt(current()) || onMap > 0 || !laterToday && state.day >= days.length - 1);
  browse.disabled = Boolean(seekingAircraft);
  browse.textContent = seekingAircraft ? 'Finding next observation…' :
    retry ? 'Retry aircraft tracks' : 'Jump to next recorded fix →';
}

function flightWeek(dayIndex) {
  return days[Math.floor(dayIndex / 7) * 7];
}
function aircraftKey(dayIndex = state.day, scope = state.scope) {
  return scope === 'boise' ? 'boise-air' : scope + '-air-' + flightWeek(dayIndex);
}
function aircraftLoadFailed() {
  return state.mode === 'archive' && sourceScopes().some(scope => archiveRequests.get(aircraftKey(state.day, scope)) === 'error');
}
function requestArchive(key, url, apply, after, retries = 0) {
  if (archiveRequests.has(key)) return pendingArchives.get(key);
  archiveRequests.set(key, 'loading');
  const request = load(url, retries).then(apply).then(() => archiveRequests.set(key, 'loaded'), error => {
    archiveRequests.set(key, 'error');
    console.warn(error.message);
  }).finally(() => {
    pendingArchives.delete(key);
    after();
  });
  pendingArchives.set(key, request);
  return request;
}
function ensureWind() {
  const sources = sourceScopes();
  for (const scope of sources) requestArchive('wind-' + scope, '/data/' + scope + '-wind.json', data => {
    windGrids.set(scope, windField(data));
  }, () => { if (showingScope(scope)) weather(); }, 2);
}

function currentWind() {
  const grids = sourceScopes().map(scope => windGrids.get(scope)).filter(Boolean);
  if (!grids.length) return null;
  if (grids.length === 1 && !filterCoverage) return grids[0];
  const key = [state.view, ...grids];
  if (sameItems(activeWind?.key, key)) return activeWind.grid;
  const shapes = filterCoverage ? coverageShapes : null;
  const grid = { sample(lat, lon, hour) {
    if (shapes && !shapes.some(shape => containsPoint(shape, lon, lat))) return null;
    const values = grids.map(item => item.sample(lat, lon, hour)).filter(Boolean);
    if (values.length < 2) return values[0] ?? null;
    const weight = values.reduce((sum, v) => sum + v.edge, 0);
    if (!weight) return values[0];
    const east = values.reduce((sum, v) => sum + v.east * v.edge, 0) / weight;
    const north = values.reduce((sum, v) => sum + v.north * v.edge, 0) / weight;
    return { east, north, speed: Math.hypot(east, north), edge: Math.max(...values.map(v => v.edge)),
      from: (Math.atan2(-east, -north) * 180 / Math.PI + 360) % 360 };
  } };
  activeWind = { key, grid };
  return grid;
}
let activeWind;

function ensureGrowth() {
  for (const scope of sourceScopes()) requestArchive('growth-' + scope, '/data/' + scope + '-fire-growth.json', data => {
    data.pieces = data.pieces.map(([stamp, geometry]) => [stamp, viewShape(geometry)])
      .filter(([, shape]) => shape.bounds.isValid());
    growthData.set(scope, data);
    for (const key of growthData.keys()) if (key.includes('+')) growthData.delete(key);
  }, () => { if (showingScope(scope)) refresh(); });
}

function currentGrowth() {
  if (growthData.has(state.scope)) return growthData.get(state.scope);
  const sources = sourceScopes().map(scope => growthData.get(scope));
  if (sources.some(source => !source)) return null;
  const stamps = [...new Set(sources.flatMap(source => source.stats.map(row => row[0])))].sort((a, b) => a - b);
  const stats = stamps.map(stamp => [stamp, ...sources.flatMap(({ stats, zones }) =>
    stats[prefix(stats, stamp, row => row[0]) - 1]?.slice(1) ?? zones.map(() => 0))]);
  const combined = { stats, zones: sources.flatMap(source => source.zones),
    pieces: sources.flatMap(source => source.pieces).sort((a, b) => a[0] - b[0]),
    growth: sources.flatMap(source => source.growth).sort((a, b) => a[0] - b[0]) };
  growthData.set(state.scope, combined);
  return combined;
}

function replayWeeks() {
  // Start with today's bundle and load the next week before playback crosses into it.
  return new Set([0, 7, -1, 1].map(offset => flightWeek(state.day + offset)).filter(Boolean));
}
function aircraftReady() {
  if (state.mode !== 'archive') return;
  indexedDay = null;
  renderFlights();
}
function ensureAircraft(dayIndex) {
  if (state.scope === 'boise') {
    return requestArchive('boise-air', '/data/aircraft.json', data => { archiveAir = data; }, aircraftReady, 2);
  }
  const week = flightWeek(dayIndex);
  if (!week) return;
  return Promise.all(sourceScopes().map(scope => {
    const key = aircraftKey(dayIndex, scope);
    return requestArchive(key, '/data/' + key + '.json', data => {
      regionalTracks.set(key, data.days);
    }, () => {
      const needed = new Set(sourceScopes().flatMap(scope => [...replayWeeks()].map(date => scope + '-air-' + date)));
      for (const cached of regionalTracks.keys()) {
        if (regionalTracks.size <= 4 * sourceScopes().length) break;
        if (needed.has(cached)) continue;
        regionalTracks.delete(cached);
        archiveRequests.delete(cached);
      }
      if (showingScope(scope) && needed.has(key)) aircraftReady();
    }, 2);
  }));
}
async function jumpToAircraft() {
  if (seekingAircraft) return;
  if (aircraftLoadFailed()) {
    for (const scope of sourceScopes()) {
      const key = aircraftKey(state.day, scope);
      if (archiveRequests.get(key) === 'error') archiveRequests.delete(key);
    }
    ensureAircraft(state.day);
    renderFlights();
    return;
  }
  stopReplay();
  const origin = { day: state.day, second: state.second, view: state.view };
  const stillAtOrigin = () => state.mode === 'archive' && !state.playing && state.view === origin.view &&
    state.day === origin.day && state.second === origin.second;
  seekingAircraft = true;
  renderFlights();
  let result = 'No later aircraft fixes in this archive.';
  try {
    for (let day = origin.day; day < days.length && stillAtOrigin(); day++) {
      if (!tracksAt(days[day])) {
        for (const scope of sourceScopes()) {
          const key = aircraftKey(day, scope);
          if (archiveRequests.get(key) === 'error') archiveRequests.delete(key);
        }
        await ensureAircraft(day);
      }
      if (!stillAtOrigin()) break;
      const tracks = tracksAt(days[day]);
      if (!tracks) {
        result = 'Tracks for ' + displayDay(days[day]) + ' could not load. Try again.';
        break;
      }
      const time = day === origin.day ? origin.second : -1;
      let earliest;
      for (const track of tracks) {
        const point = track.points[prefix(track.points, time, pointTime)];
        if (point && (!earliest || point[0] < earliest[0])) earliest = point;
      }
      if (!earliest) continue;
      state.day = day;
      state.second = earliest[0];
      refresh();
      const [, lon, lat] = earliest;
      if (!map.getBounds().contains([lat, lon])) map.panTo([lat, lon]);
      return;
    }
  } finally {
    seekingAircraft = false;
    E('nextAircraft').disabled = false;
    renderFlights();
    if (stillAtOrigin()) E('flightNote').textContent = result;
  }
}
function syncArchiveDays(days) {
  if (state.scope === 'boise') return;
  const sources = sourceScopes().map(scope => regionalArchives.get(scope));
  for (const day of days) {
    const heat = sources.flatMap(data => data.hotspots[day] || []);
    const plumes = sources.flatMap(data => data.smoke[day]?.features || []);
    heat.sort((a, b) => a[2].localeCompare(b[2]));
    archive.hotspots[day] = filterCoverage ? heat.filter(([lon, lat]) => inCoverage(lon, lat)) : heat;
    archive.smoke[day] = { type: 'FeatureCollection', features: plumes };
  }
}
function ensureRegionalDate() {
  for (const week of replayWeeks()) ensureAircraft(days.indexOf(week));
  const months = new Set([days[state.day - 1], current(), days[state.day + 1]].filter(Boolean).map(day => day.slice(5, 7)));
  for (const scope of sourceScopes()) for (const month of months) {
    const data = regionalArchives.get(scope);
    const key = scope + '-hms-' + month;
    requestArchive(key, '/data/' + key + '.json', incoming => {
      Object.assign(data.hotspots, incoming.hotspots);
      Object.assign(data.smoke, incoming.smoke);
      if (sourceScopes().includes(scope)) syncArchiveDays(new Set([...Object.keys(incoming.hotspots), ...Object.keys(incoming.smoke)]));
    }, () => { if (showingScope(scope)) refresh(); });
  }
}

function ensureRegionalSources(scope) {
  const data = regionalArchives.get(scope);
  const months = ['07', '08', '09'];
  const surveys = scope === 'pnw' ?
    ['regional-infrared.json', 'oregon-infrared.json', ...['infrared', 'supplement'].flatMap(kind =>
      months.map(month => 'washington-' + kind + '-' + month + '.json'))] :
    scopes[scope].zones.flatMap(key => months.map(month =>
      scope + '-infrared-' + stateViews[key].code.slice(-2).toLowerCase() + '-' + month + '.json'));
  for (const name of surveys) requestArchive(name, '/data/' + name, rows => {
    data.infrared.push(...rows);
    if (sourceScopes().includes(scope)) syncArchiveDetails();
  }, () => { if (showingScope(scope)) refresh(); });
  if (scope !== 'pnw') {
    const key = scope + '-shifts';
    requestArchive(key, '/data/' + key + '.json', rows => { regionalShifts = [...regionalShifts, ...rows]; }, () => {
      if (showingScope(scope)) {
        setArchive(archive);
        refresh();
      }
    });
  }
  const weatherKey = scope === 'pnw' ? 'regional-weather' : scope + '-weather';
  requestArchive(weatherKey, '/data/' + weatherKey + '.json', rows => {
    data.weather.push(...rows);
    if (sourceScopes().includes(scope)) syncArchiveDetails();
  }, () => { if (showingScope(scope)) weather(); });
}

function syncArchiveDetails() {
  if (state.scope === 'boise') return;
  const sources = sourceScopes().map(scope => regionalArchives.get(scope));
  archive.infrared = sources.flatMap(data => data.infrared).filter(row => fires.has(row.id))
    .sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  archive.weather = sources.flatMap(data => data.weather);
}

function setArchive(data) {
  archive = data;
  fires = new Map(archive.incidents.map(item => [item.id, item]));
  coverageSets.reports = new Set(archive.coverage.reportDates);
  coverageSets.smoke = new Set(archive.coverage.smokeArchiveDates);
  if (!fires.has(state.selected)) {
    state.selected = defaultIncident(state.view).id;
  }
  const seenShifts = new Set();
  mappedShifts = [...ops, ...regionalShifts].filter(row => {
    if (row.kind !== 'ground' || !fires.has(row.incident) || !hasMappedShift(row)) return false;
    const key = row.day + ':' + row.incident;
    if (seenShifts.has(key)) return false;
    seenShifts.add(key);
    return true;
  }).sort((a, b) => a.day.localeCompare(b.day));
  const coverage = archive.coverage;
  const shifts = [...ops, ...regionalShifts].filter(row => row.workAreas?.length && fires.has(row.incident)).length;
  E('archiveSummary').textContent = number(coverage.incidents) + ' wildfire records · ' + number(coverage.footprints) +
    ' mapped footprints · ' + number(coverage.matchedReports) + ' matched daily staffing rows · ' + shifts + ' digitized shifts.';
}
function defaultIncident(view) {
  const id = stateViews[view]?.fire ?? (view === 'boise' ? claremont : null);
  return fires.get(id) ?? archive.incidents.reduce((largest, fire) =>
    (fire.acres || 0) > (largest.acres || 0) ? fire : largest);
}
function applyStateScene(view) {
  const scene = stateViews[view];
  if (!scene) return;
  const incident = defaultIncident(view);
  state.selected = incident.id;
  state.day = Math.max(0, days.indexOf(scene.date ?? incident.discovery));
  state.second = scene.second ?? 15 * 3600;
  state.opsKind = 'ground';
}
function selectedBoundaries(input, view) {
  const zones = zonesFor(view);
  return { type: 'FeatureCollection', features: input.features.filter(feature =>
    zones.includes(feature.properties.name.toLowerCase())) };
}
function inCoverage(lon, lat) {
  return coverageShapes.some(shape => containsPoint(shape, lon, lat));
}

async function loadRegionalArchive(scope) {
  if (regionalArchives.has(scope)) return;
  const [data, stateRecords] = await Promise.all([
    load('/data/' + scope + '.json'),
    scope === 'pnw' ? load('/data/wa-dnr-incidents.json').catch(error => {
      console.warn(error.message);
      return null;
    }) : null
  ]);
  if (stateRecords) {
    data.incidents = data.incidents.map(fire => stateRecords.linked[fire.id] ?
      { ...fire, stateRecord: stateRecords.linked[fire.id] } : fire);
    data.incidents.push(...stateRecords.additional);
  }
  regionalArchives.set(scope, { ...boiseArchive, ...data, hotspots: {}, smoke: {},
    infrared: scope === 'pnw' ? [...boiseArchive.infrared] : [],
    weather: scope === 'pnw' ? [...boiseArchive.weather] : [],
    coverage: { ...boiseArchive.coverage, ...data.coverage, incidents: data.incidents.length } });
}
function composeArchive(view) {
  const sources = sourceScopes().map(scope => regionalArchives.get(scope));
  const zones = new Set(zonesFor(view).map(key => stateViews[key].code));
  const unique = (rows, key) => [...new Map(rows.map(row => [key(row), row])).values()];
  const incidents = unique(sources.flatMap(data => data.incidents), fire => fire.id).filter(fire => zones.has(fire.state));
  const ids = new Set(incidents.map(fire => fire.id));
  const perimeters = unique(sources.flatMap(data => data.perimeters.features),
    ({ properties: p }) => p.sourceObject ?? p.id + ':' + p.capturedAt).filter(row => ids.has(row.properties.id));
  const reports = unique(sources.flatMap(data => data.reports), row => row.id + ':' + row.day).filter(row => ids.has(row.id));
  const archiveDays = key => [...new Set(sources.flatMap(data => data.coverage[key]))].sort();
  const region = selectedBoundaries({ features: sources.flatMap(data => data.region.features) }, view);
  return { incidents, reports, perimeters: { type: 'FeatureCollection', features: perimeters }, region,
    hotspots: {}, smoke: {},
    stations: unique(sources.flatMap(data => data.stations), station => station.id),
    places: sources.flatMap(data => data.places),
    coverage: { ...sources[0].coverage, incidents: incidents.length, matchedReports: reports.length,
      footprints: new Set(perimeters.map(feature => feature.properties.id)).size,
      reportDates: archiveDays('reportDates'), smokeArchiveDates: archiveDays('smokeArchiveDates') }
  };
}

function syncCoverage() {
  const view = state.mode === 'live' ? state.liveArea : state.view;
  const keys = zonesFor(view);
  E('coverageLabel').textContent = view === 'boise' ? 'Boise area' : coverageName(view);
  E('boiseArea').ariaPressed = String(view === 'boise');
  E('allStates').disabled = view === 'all';
  for (const input of E('stateToggles').querySelectorAll('input')) {
    input.checked = keys.includes(input.value);
    input.disabled = input.checked && keys.length === 1;
    input.title = input.disabled ? 'Select another state or choose Boise area first' : '';
  }
}

async function changeScope(view, startScene = false) {
  if (state.view === view || state.mode !== 'archive') return;
  const scope = scopeFor(view);
  stopReplay();
  E('coverageOptions').disabled = true;
  try {
    if (scope !== 'boise') {
      if (sourceScopes(scope).some(key => !regionalArchives.has(key))) E('statusBanner').textContent = 'Loading ' + coverageName(view) + '…';
      await Promise.all(sourceScopes(scope).map(loadRegionalArchive));
    }
    if (state.mode !== 'archive') {
      return;
    }
    armWindProbe(false);
    map.closePopup();
    state.scope = scope;
    state.view = view;
    state.flight = null;
    for (const [registration, entry] of flightEntries) removeAircraft(registration, entry);
    indexedDay = null;
    directoryLimit = 80;
    E('incidentSearch').value = '';
    if (scope === 'boise') Object.assign(state, initial);
    const data = scope === 'boise' ? boiseArchive : composeArchive(view);
    coverageShapes = data.region.features.map(({ geometry }) => viewShape(geometry));
    filterCoverage = scope !== 'boise' && sourceScopes().some(key =>
      scopes[key].zones.some(zone => !zonesFor(view).includes(zone)));
    dailyCombinedTracks.clear();
    setArchive(data);
    if (startScene) applyStateScene(view);
    syncArchiveDetails();
    if (scope !== 'boise') syncArchiveDays(new Set(sourceScopes().flatMap(key => {
      const source = regionalArchives.get(key);
      return [...Object.keys(source.hotspots), ...Object.keys(source.smoke)];
    })));
    region.clearLayers().addData(archive.region);
    map.setMinZoom(scope === 'boise' ? 6 : 4);
    updateCoverageClip();
    E('resetReplay').textContent = 'Return to ' + (fires.get(state.selected).name) + ' ↺';
    renderDirectory();
    drawPlaces();
    refresh();
    ensureWind();
    ensureGrowth();
    if (scope !== 'boise') for (const region of sourceScopes()) ensureRegionalSources(region);
    if (scope !== 'boise') map.fitBounds(region.getBounds(), { padding: [18, 18] });
    else focusFire();
  } catch (error) {
    console.error(error);
    renderError('The regional archive could not load. Try switching coverage again.');
  } finally {
    E('coverageOptions').disabled = false;
    syncCoverage();
  }
}

function refresh() {
  syncLayers();
  renderForestClosures();
  renderDrought();
  if (state.mode === 'archive') {
    if (state.scope !== 'boise') ensureRegionalDate();
    else ensureAircraft(state.day);
    if (shown.perimeters) for (const scope of regionalLayers()) {
      const key = layerKey(scope, 'satellite-perimeters');
      requestArchive(key, '/data/' + key + '.json', rows => { satellitePerimeters.set(scope, rows); },
        () => { if (state.mode === 'archive') renderStatic(); });
    }
    updateFireEvidence();
    renderOpsChooser();
    renderDay();
    renderIncident();
    renderStatic();
    renderHeat();
    weather();
  }
  renderFlights();
}
function stopReplay() {
  cancelAnimationFrame(replayFrame);
  previousFrame = null;
  state.playing = false;
  E('playButton').textContent = '▶';
  E('playButton').ariaPressed = 'false';
  E('playButton').ariaLabel = 'Play replay';
  E('playButton').title = 'Play replay';
}
function toggleReplay() {
  if (state.playing) {
    stopReplay();
    refresh();
    return;
  }
  if (state.rate === 'season' && (!seasonStarted || state.day * daySeconds + state.second >= days.length * daySeconds - 1)) {
    state.day = 0;
    state.second = 0;
    seasonStarted = true;
    refresh();
  }
  state.playing = true;
  E('playButton').textContent = 'Ⅱ';
  E('playButton').ariaPressed = 'true';
  E('playButton').ariaLabel = 'Pause replay';
  E('playButton').title = 'Pause replay';
  lastDetailsFrame = 0;
  lastLayersFrame = 0;
  lastMotionFrame = 0;
  lastLayerBucket = null;
  replayFrame = requestAnimationFrame(advanceReplay);
}
function advanceReplay(frame) {
  const elapsed = previousFrame === null ? 0 : (frame - previousFrame) / 1000;
  previousFrame = frame;
  const last = days.length * daySeconds - 1;
  const rate = state.rate === 'season' ? last / seasonSeconds : state.rate;
  const elapsedInSeason = Math.min(last, state.day * daySeconds + state.second + elapsed * rate);
  const day = Math.floor(elapsedInSeason / daySeconds);
  const second = elapsedInSeason - day * daySeconds;
  const bucket = rate > 60 ? Math.max(60, rate / 3) : 60;
  const layerBucket = day + ':' + Math.floor(second / bucket);
  const dayChanged = day !== state.day;
  state.day = day;
  state.second = second;
  if (layerBucket !== lastLayerBucket && (dayChanged || rate <= 60 || frame - lastLayersFrame >= 140)) {
    refresh();
    lastDetailsFrame = frame;
    lastLayersFrame = frame;
    lastMotionFrame = frame;
    lastLayerBucket = layerBucket;
  } else if (frame - lastMotionFrame >= 1000 / 30 - 2) {
    lastMotionFrame = frame;
    const details = frame - lastDetailsFrame >= 125;
    if (details) {
      renderClock();
      lastDetailsFrame = frame;
    }
    renderFlights(details);
    fireSurface.advance(replayTimestamp() / 1000);
  }
  if (elapsedInSeason >= last) {
    stopReplay();
    refresh();
    return;
  }
  replayFrame = requestAnimationFrame(advanceReplay);
}
function frameLiveArea() {
  const view = state.liveArea;
  const data = view === 'boise' ? boiseArchive.region : selectedBoundaries(liveBoundary || { features: [] }, view);
  liveShapes = data.features.map(({ geometry }) => viewShape(geometry));
  region.clearLayers().addData(data);
  map.setMinZoom(view === 'boise' ? 6 : 4);
  updateCoverageClip();
  if (region.getBounds().isValid()) map.fitBounds(region.getBounds(), { padding: [18, 18] });
}
function changeLiveArea(view) {
  state.liveArea = view;
  state.live = null;
  placeLayer.clearLayers();
  syncCoverage();
  for (const [registration, entry] of flightEntries) removeAircraft(registration, entry);
  E('mapLabel').textContent = 'USGS TOPO · ' + coverageName(view).toUpperCase() + ' AIRCRAFT';
  frameLiveArea();
  if (view !== 'boise') requestArchive('live-regions', '/data/live-regions.json',
    data => { liveBoundary = data; },
    () => { if (state.mode === 'live') { frameLiveArea(); renderForestClosures(); renderFlights(); } });
  fetchLive();
  refresh();
}
async function fetchLive() {
  void checkLiveClosures();
  const area = state.liveArea;
  E('statusBanner').textContent = 'Checking receiver feed…';
  const result = await load('/api/live-aircraft?area=' + encodeURIComponent(area)).catch(() =>
    ({ available: false, stale: true, sampledAt: null, records: [] }));
  if (state.mode !== 'live' || state.liveArea !== area) return;
  state.live = result;
  const multiple = zonesFor(area).length > 1;
  E('statusBanner').textContent = result.sampledAt ?
    (result.stale ? (multiple ? 'Some receiver feeds delayed · ' : 'Cached check · ') : 'Last check · ') + boiseTime.format(new Date(result.sampledAt)) : 'Current feed unavailable';
  const coverage = area === 'boise' ? 'within 50 miles of Boise' :
    multiple ? 'from ' + zonesFor(area).length + ' state receiver searches' : 'in and around ' + stateViews[area].name;
  const credit = E('liveCredit');
  credit.replaceChildren(document.createTextNode('Current aircraft observations ' + coverage +
    '. Receiver coverage varies. Refreshes every five minutes while open.'));
  for (const source of result.sources || (result.source ? [result.source] : [])) {
    credit.append(' ', sourceLink(source, source === 'adsb.fi' ? 'https://adsb.fi/' : 'https://www.adsb.lol/docs/open-data/api'));
  }
  renderFlights();
}

function setMode(mode) {
  if (state.mode === mode) return;
  stopReplay();
  state.mode = mode;
  E('archiveMode').ariaPressed = String(mode === 'archive');
  E('liveMode').ariaPressed = String(mode === 'live');
  E('archiveDetails').hidden = mode === 'live';
  E('incidentDirectory').hidden = mode === 'live';
  E('timeline').hidden = mode === 'live';
  E('landAreaCard').hidden = mode === 'live';
  E('focusFire').hidden = mode === 'live';
  E('fireKey').hidden = mode === 'live';
  E('liveFooter').hidden = mode !== 'live';
  E('coverageMenu').open = false;
  E('windLegend').hidden = mode === 'live';
  E('layers').hidden = true;
  E('layerButton').ariaExpanded = 'false';
  map.closePopup();
  for (const [registration, entry] of flightEntries) removeAircraft(registration, entry);
  clearInterval(liveTimer);
  if (mode === 'live') {
    for (const layer of Object.values(layers)) layer.clearLayers();
    staticKeys.clear();
    incidentMarkers.clear();
    markerResolution = null;
    windLayer.set(null, 0);
    windLayer.setExposure([]);
    exposureKey = null;
    fireSurface.set(null, null, 0);
    armWindProbe(false);
    archiveView = [map.getCenter(), map.getZoom()];
    changeLiveArea(state.view);
    liveTimer = setInterval(fetchLive, 300_000);
  } else {
    const view = state.liveArea;
    region.clearLayers().addData(archive.region);
    map.setMinZoom(state.scope === 'boise' ? 6 : 4);
    updateCoverageClip();
    updateFireEvidence();
    if (archiveView) map.setView(...archiveView);
    drawPlaces();
    if (view !== state.view) changeScope(view);
  }
  syncCoverage();
  refresh();
}
function wireControls() {
  function selectCoverage(view) {
    if (state.mode === 'live') changeLiveArea(view);
    else changeScope(view);
  }
  for (const key of stateKeys) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = key;
    input.addEventListener('change', () => {
      const selected = [...E('stateToggles').querySelectorAll('input:checked')].map(item => item.value);
      selectCoverage(coverageKey(selected));
    });
    label.append(input, stateViews[key].name);
    E('stateToggles').append(label);
  }
  E('allStates').addEventListener('click', () => selectCoverage('all'));
  E('boiseArea').addEventListener('click', () => selectCoverage('boise'));
  document.addEventListener('click', event => {
    if (!E('coverageMenu').contains(event.target)) E('coverageMenu').open = false;
  });
  E('coverageMenu').addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      E('coverageMenu').open = false;
      E('coverageSummary').focus();
    }
  });
  E('windProbe').addEventListener('click', () => armWindProbe(!windProbeArmed));
  E('moreIncidents').addEventListener('click', () => { directoryLimit += 80; renderDirectory(); });
  E('sourcesButton').addEventListener('click', () => E('sourceDialog').showModal());
  E('closeSources').addEventListener('click', () => E('sourceDialog').close());
  E('focusFire').addEventListener('click', focusFire);
  E('nextSurvey').addEventListener('click', () => {
    const time = nextPerimeterTime(state.selected);
    if (!Number.isFinite(time)) return;
    const localTime = new Date(time - 6 * 3600_000);
    const day = days.indexOf(localTime.toISOString().slice(0, 10));
    if (day < 0) return;
    stopReplay();
    state.day = day;
    state.second = localTime.getUTCHours() * 3600 + localTime.getUTCMinutes() * 60 + localTime.getUTCSeconds();
    refresh();
    focusFire();
  });
  E('nextShift').addEventListener('click', async () => {
    const row = nearestMappedShift();
    if (row) {
      jumpToShift(row);
    } else if (state.scope === 'boise') {
      const previousDate = current();
      await changeScope('idaho');
      if (state.view !== 'idaho') return;
      const choices = shiftChoices();
      const next = choices.find(shift => shift.day > previousDate) || choices.at(-1);
      if (next) jumpToShift(next);
    }
  });
  E('areaButton').addEventListener('click', () => {
    map.fitBounds(region.getBounds(), { padding: [18, 18] });
  });
  E('layerButton').addEventListener('click', () => {
    E('layers').hidden = !E('layers').hidden;
    E('layerButton').ariaExpanded = String(!E('layers').hidden);
  });
  for (const input of inputs) input.addEventListener('change', refresh);
  E('dayInput').addEventListener('input', event => {
    stopReplay();
    state.day = Number(event.target.value);
    refresh();
  });
  E('clockInput').addEventListener('input', event => {
    stopReplay();
    state.second = Number(event.target.value);
    refresh();
  });
  E('replaySpeed').addEventListener('change', event => {
    state.rate = event.target.value === 'season' ? 'season' : Number(event.target.value);
    if (state.rate === 'season') {
      seasonStarted = false;
      stopReplay();
    }
    previousFrame = null;
    lastLayerBucket = null;
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.playing) stopReplay();
  });
  E('incidentSearch').addEventListener('input', () => { directoryLimit = 80; renderDirectory(); });
  E('playButton').addEventListener('click', toggleReplay);
  E('archiveMode').addEventListener('click', () => setMode('archive'));
  E('liveMode').addEventListener('click', () => setMode('live'));
  E('refreshLive').addEventListener('click', fetchLive);
  E('opsSelect').addEventListener('change', syncOpsActions);
  E('opsButton').addEventListener('click', () => {
    const input = inputs.find(item => item.dataset.layer === 'operations');
    const selected = shiftSheets().find(row => sheetKey(row) === E('opsSelect').value);
    if (!selected?.image) return;
    input.checked = displayedOps !== selected;
    if (input.checked) {
      if (current() !== selected.day) {
        stopReplay();
        state.second = selected.incident === claremont ?
          (selected.day === days[initial.day] ? initial.second : 13 * 3600 + 45 * 60) : 14 * 3600;
      }
      state.day = days.indexOf(selected.day);
      state.opsKind = selected.kind;
      map.fitBounds(selected.bounds, { padding: [16, 16] });
    }
    refresh();
  });
  E('nextAircraft').addEventListener('click', jumpToAircraft);
  E('resetReplay').addEventListener('click', () => {
    stopReplay();
    seasonStarted = false;
    const view = state.view;
    Object.assign(state, initial);
    if (stateViews[view]) applyStateScene(view);
    else state.selected = defaultIncident(view).id;
    renderDirectory();
    refresh();
    focusFire();
  });
}
async function main() {
  [boiseArchive, ops, regionalShifts] = await Promise.all([
    load('/data/archive.json?fire=2'),
    load('/data/ops-map.json?format=3').catch(error => {
      console.warn(error.message);
      return [];
    }),
    load('/data/regional-shifts.json').catch(error => {
      console.warn(error.message);
      return [];
    })
  ]);
  if (!Array.isArray(ops)) ops = [];
  if (!Array.isArray(regionalShifts)) regionalShifts = [];
  if (!window.L) throw new Error('Leaflet could not load.');
  days = Object.keys(boiseArchive.hotspots).sort();
  E('dayInput').max = days.length - 1;
  setArchive(boiseArchive);
  initMap();
  if (window.innerWidth < 641) E('mapKey').open = false;
  wireControls();
  E('coverageOptions').disabled = false;
  syncCoverage();
  renderDirectory();
  renderAirKey();
  refresh();
  focusFire();
  ensureWind();
  ensureGrowth();
  const directView = new URLSearchParams(location.search).get('view');
  if (directView && directView !== 'boise') {
    const view = Object.hasOwn(scopes, directView) ? directView : directView === 'all' ? 'all' : coverageKey(directView.split(','));
    if (view) changeScope(view, true);
  }
}
main().catch(err => {
  console.error(err);
  E('statusBanner').textContent = 'Archive could not load';
  renderError('The archive failed to load. Reload the page to try again.');
});
