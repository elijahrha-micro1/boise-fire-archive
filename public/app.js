const E = id => document.getElementById(id);
const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const shortDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const fullDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
const boiseTime = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Boise', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const claremont = 'c255b5c1-9a81-49e1-b5dc-cce84cdfe61f';
const daySeconds = 24 * 60 * 60;
const maxTrackGap = 90;
const lastFixWindow = 30;
const initial = { day: 22, second: 15 * 3600 + 33 * 60, selected: claremont, opsKind: 'ground' };
const state = { ...initial, mode: 'archive', flight: null, live: null, playing: false, rate: 10 };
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
async function load(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(url + ' returned ' + response.status);
  return response.json();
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

let map, region, archive, ops, days, fires, currentReport, closestSite;
let opsChooserKey, displayedOps;
let selectedMarker, archiveAir, airError, liveTimer, replayFrame;
let previousFrame = null;
let lastDetailsFrame, indexedDay, dayTracks;
const flightEntries = new Map();
let lastStaticKey;
const coverageSets = {};
const layers = {};

const artwork = {
  Scooper: '<path fill="#123b54" d="M7 0h2v2h1v4h5v1h1v2h-6v4h3v2H9v1H7v-1H3v-2h3V9H0V7h1V6h5V2h1z"/><path fill="#f3fcff" d="M7 3h2v9H7zM2 7h12v1H2z"/><path fill="#5ebbec" d="M2 8h4v1H2zm8 0h4v1h-4zm-3 5h2v2H7z"/>',
  'Large tanker': '<path fill="#542133" d="M7 0h2v2h1v4h2v1h2v1h2v2h-5v2h2v2h1v2h-4v-1H6v1H2v-2h1v-2h2v-2H0V8h2V7h2V6h2V2h1z"/><path fill="#fff4e9" d="M7 3h2v10H7zM2 8h5v1H2zm7 0h5v1H9z"/><path fill="#b51e43" d="M3 9h4v1H3zm6 0h4v1H9z"/>',
  'Heavy helicopter': '<path fill="#293d2a" d="M7 0h2v2h2v2h5v2h-5v4H9v3h3v2H5v-2h2v-3H5V6H0V4h5V2h2z"/><path fill="#edc277" d="M6 3h4v6H6z"/><path fill="#f5f7ea" d="M2 4h12v1H2zM7 10h2v4H7z"/>',
  crew: '<path fill="#243e30" d="M5 1h6v2h2v3h-2v3h2v5h-2v2H5v-2H3V9h2V6H3V3h2z"/><path fill="#f3b74b" d="M5 3h6v3H5zM5 9h6v4H5z"/><path fill="#f6d3a1" d="M6 6h4v2H6z"/>',
  engine: '<path fill="#613329" d="M1 3h9v2h3v2h2v6h-2v2h-3v-2H6v2H3v-2H0V5h1z"/><path fill="#db734a" d="M2 4h7v6H2zm8 2h2v1h2v3h-4z"/><path fill="#f9ddab" d="M2 7h7v1H2zm9 0h2v1h-2z"/>',
  generic: '<path fill="#283a31" d="M7 0h2v3h1v3h3v1h2v1h1v2h-6v3h3v2H9v1H7v-1H3v-2h3v-3H0V8h1V7h2V6h3V3h1z"/><path fill="#fff3dc" d="M7 3h2v11H7zM2 8h12v1H2z"/><path fill="#cb8642" d="M3 9h3v1H3zm7 0h3v1h-3z"/>'
};
function sprite(role) {
  return '<svg class="pictogram" aria-hidden="true" viewBox="0 0 16 16">' + (artwork[role] || artwork.generic) + '</svg>';
}
function syncLayers() {
  for (const input of inputs) {
    shown[input.dataset.layer] = input.checked;
    input.disabled = state.mode === 'live' && input.dataset.layer !== 'aircraft';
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
  if (zoom) map.setView([fire.location[1], fire.location[0]], Math.max(11, map.getZoom()));
  renderDirectory();
  refresh();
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
  map.createPane('smoke'); map.getPane('smoke').style.zIndex = 310;
  map.createPane('operations'); map.getPane('operations').style.zIndex = 340;
  map.createPane('heat'); map.getPane('heat').style.zIndex = 410;
  map.createPane('trails'); map.getPane('trails').style.zIndex = 415;
  map.createPane('aviation'); map.getPane('aviation').style.zIndex = 625;
  L.control.scale({ metric: false, maxWidth: 120 }).addTo(map);
  for (const name of ['incidents', 'hotspots', 'perimeters', 'later', 'smoke', 'wind', 'crews', 'operations', 'aircraft', 'trails']) {
    layers[name] = L.layerGroup().addTo(map);
  }
  region = L.geoJSON(archive.region, { interactive: false, style: { color: '#365d45', dashArray: '6 6', weight: 2, fill: false, opacity: .82 } }).addTo(map);
  map.on('zoomend', renderHeat);
}
function replayTimestamp() {
  return date(current()).getTime() + (state.second + 6 * 3600) * 1000;
}
function renderStatic() {
  const day = current();
  const fire = fires.get(state.selected);
  const currentStamp = replayTimestamp();
  const active = archive.incidents.filter(item => item.discovery < day || item.discovery === day && (!item.discoveredAt || Date.parse(item.discoveredAt) <= currentStamp));
  for (const group of ['incidents', 'perimeters', 'later', 'smoke', 'crews', 'operations']) layers[group].clearLayers();
  selectedMarker = null;
  if (shown.incidents) for (const item of active) {
    const selected = item.id === state.selected;
    const cls = 'fire-pin' + (selected ? ' selected' : Date.parse(item.outAt) <= currentStamp ? ' out' : '');
    const size = selected ? 17 : 11;
    const marker = L.marker([item.location[1], item.location[0]], {
      icon: L.divIcon({ className: cls, iconSize: [size, size], iconAnchor: [size / 2, size / 2] }),
      title: item.name, alt: item.name, zIndexOffset: selected ? 180 : 0
    }).on('click', () => choose(item.id, false, false));
    marker.bindTooltip(item.name).addTo(layers.incidents);
    if (selected) selectedMarker = marker;
  }
  const dated = new Map();
  const future = new Map();
  for (const feature of archive.perimeters.features) {
    const prop = feature.properties;
    if (fires.get(prop.id).discovery > day || Date.parse(fires.get(prop.id).discoveredAt) > currentStamp) continue;
    const target = prop.capturedAt && Date.parse(prop.capturedAt) <= currentStamp ? dated : future;
    if (!target.has(prop.id) || target.get(prop.id).properties.capturedAt < prop.capturedAt) target.set(prop.id, feature);
  }
  function drawPerimeters(records, style, group) {
    for (const feature of records.values()) {
      const meta = feature.properties;
      const incident = fires.get(meta.id);
      L.geoJSON(feature, { style: { ...style, weight: incident.id === state.selected ? 2.5 : style.weight } })
        .bindPopup(popup(incident.name, (group === 'later' ? 'Later footprint' : 'Mapped fire perimeter') +
          (meta.captureDay ? ' · ' + displayDay(meta.captureDay) : ' · capture date unavailable'), number(meta.gisAcres) + ' GIS acres'))
        .addTo(layers[group]);
    }
  }
  if (shown.perimeters) drawPerimeters(dated, { color: '#a9372a', fillColor: '#b75535', fillOpacity: .23, weight: 1.5 }, 'perimeters');
  if (shown.later) drawPerimeters(future, { color: '#81554c', fillColor: '#a68a61', fillOpacity: .13, dashArray: '5 5', weight: 1.5 }, 'later');
  if (shown.smoke) L.geoJSON(archive.smoke[day], {
    pane: 'smoke',
    style: feature => {
      const density = feature.properties.density?.toLowerCase();
      return { color: '#604973', weight: 1, opacity: .62, fillOpacity: density === 'heavy' ? .38 : density === 'medium' ? .25 : .14 };
    },
    onEachFeature: (feature, layer) => layer.bindPopup(popup(feature.properties.density + ' visible smoke',
      displayDay(day) + ' UTC composite', 'Satellite-observed plume extent.'))
  }).addTo(layers.smoke);

  if (shown.crews && fire && currentReport && (currentReport.crews || currentReport.engines)) {
    const icon = L.divIcon({
      className: 'crew-icon', iconSize: [62, 26], iconAnchor: [-12, 32],
      html: sprite('crew') + '<b>' + currentReport.crews + '</b>' + sprite('engine') + '<b>' + currentReport.engines + '</b>'
    });
    L.marker([fire.location[1], fire.location[0]], { icon, title: 'Reported crews and engines', zIndexOffset: 250 })
      .bindPopup(popup('Reported ground resources', currentReport.crews + ' crews · ' + currentReport.engines + ' engines',
        'Staffing totals anchored to the incident reference point.', sourceLink('Daily report', currentReport.url)))
      .addTo(layers.crews);
  }
  if (displayedOps) {
    L.imageOverlay(displayedOps.image, displayedOps.bounds, {
      pane: 'operations', opacity: .84, className: 'ops-overlay',
      alt: fire.name + ' ' + displayedOps.kind + ' operations map on ' + displayDay(day)
    }).addTo(layers.operations);
  }
  selectedMarker?.setZIndexOffset(220);
}
function heatRecords() {
  const day = current();
  return archive.hotspots[day].filter(row => Number(row[2].slice(11, 13)) * 60 + Number(row[2].slice(14, 16)) <= Math.floor(state.second / 60));
}
function renderHeat() {
  layers.hotspots.clearLayers();
  if (!shown.hotspots || state.mode !== 'archive') return;
  const grid = new Map();
  const resolution = map.getZoom() >= 12 ? .004 : .014;
  for (const row of heatRecords()) {
    const key = Math.round(row[0] / resolution) + ',' + Math.round(row[1] / resolution);
    const previous = grid.get(key);
    grid.set(key, { row, count: (previous?.count || 0) + 1 });
  }
  for (const { row, count } of grid.values()) {
    L.circleMarker([row[1], row[0]], {
      pane: 'heat', radius: Math.min(7, 2.6 + Math.log(count)), weight: .7,
      color: '#aa4d10', fillColor: '#f18f32', fillOpacity: .69, opacity: .75
    }).bindPopup(popup('Satellite heat detections', count + ' nearby detections through the selected time',
      'Latest ' + row[2].slice(11, 16) + ' MDT · ' + row[3])).addTo(layers.hotspots);
  }
}
function weather() {
  const fire = fires.get(state.selected);
  const target = fire?.location || archive.coverage.center;
  closestSite = archive.weather.reduce((nearest, site) =>
    !nearest || miles(...site.grid, target) < miles(...nearest.grid, target) ? site : nearest, null);
  const hour = state.day * 24 + Math.floor(state.second / 3600);
  layers.wind.clearLayers();
  for (const site of archive.weather) {
    const speed = site.hourly.wind_speed_10m[hour];
    const dir = site.hourly.wind_direction_10m[hour];
    if (!shown.wind || !Number.isFinite(dir) || !Number.isFinite(speed)) continue;
    const icon = L.divIcon({ className: 'wind-icon', iconSize: [38, 38], iconAnchor: [19, 19],
      html: '<span class="wind-arrow" style="transform:rotate(' + (dir + 180) + 'deg)">↑</span>' + Math.round(speed) });
    L.marker([site.grid[1], site.grid[0]], { icon, title: site.name + ' wind sample' })
      .bindPopup(popup(site.name + ' · modeled wind', number(speed) + ' mph from ' + cardinal(dir),
        'Arrow points downwind. Sample at ' + localClock(Math.floor(state.second / 3600) * 3600))).addTo(layers.wind);
  }
  E('weatherSite').textContent = closestSite?.name ?? '';
  if (!closestSite) {
    E('weatherContent').replaceChildren(p('muted', 'No weather grid sample available.'));
    return;
  }
  const hourly = closestSite.hourly;
  const reading = number(hourly.temperature_2m[hour]) + ' °F · ' + number(hourly.relative_humidity_2m[hour]) + '% RH';
  const direction = hourly.wind_direction_10m[hour];
  const wind = number(hourly.wind_speed_10m[hour]) + ' mph' + (Number.isFinite(direction) ? ' from ' + cardinal(direction) : '') +
    ' · Gusts ' + number(hourly.wind_gusts_10m[hour]) + ' mph';
  E('weatherContent').replaceChildren(p('weather-reading', reading), p('weather-reading', wind),
    p('detail-note', 'ECMWF IFS estimate at the nearest grid point.'));
}
function renderIncident() {
  const fire = fires.get(state.selected);
  const day = current();
  currentReport = archive.reports.find(row => row.day === day && row.id === fire.id);
  E('incidentTitle').textContent = fire.name;
  E('incidentSubtitle').textContent = [fire.county && fire.county + ' County', fire.identifier, fire.distanceMi + ' mi from Boise'].filter(Boolean).join(' · ');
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
  const options = ops.filter(row => row.incident === state.selected);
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
  if (shown.operations && matching) displayedOps = matching;
  const key = state.selected + ':' + day + ':' + state.opsKind;
  if (opsChooserKey !== key) {
    picker.replaceChildren(...options.map(row => {
      const option = document.createElement('option');
      option.value = row.image;
      option.textContent = displayDay(row.day) + (row.kind === 'ground' ? ' · Ground operations' : ' · Air operations');
      return option;
    }));
    picker.value = selected.image;
    opsChooserKey = key;
  }
  syncOpsActions();
}
function syncOpsActions() {
  const selected = ops.find(row => row.image === E('opsSelect').value);
  if (!selected) return;
  E('opsOriginal').href = selected.source;
  E('opsButton').textContent = displayedOps === selected ? 'Hide overlay' : 'Show on map';
}
function renderDirectory() {
  const query = E('incidentSearch').value.trim().toLowerCase();
  const eligible = archive.incidents.filter(fire => !query || [fire.name, fire.county, fire.identifier, fire.officialName].join(' ').toLowerCase().includes(query));
  if (!query) eligible.sort((a, b) => (b.acres || 0) - (a.acres || 0));
  E('directoryCount').textContent = eligible.length + ' records';
  E('incidentList').replaceChildren(...eligible.map(fire => {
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
    button.addEventListener('click', () => choose(fire.id, true));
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
  const heat = archive.hotspots[day].length;
  const smoke = archive.smoke[day]?.features.length ?? 0;
  const smokeLabel = coverageSets.smoke.has(day) ? number(smoke) + ' smoke shapes' : 'Smoke archive unavailable';
  E('dailyCounts').textContent = number(launches) + ' fire discoveries · ' + number(heat) + ' heat detections · ' + smokeLabel;
  E('statusBanner').textContent = '50 mi from Boise · ' + archive.coverage.incidents + ' fire records';
  E('mapLabel').textContent = displayedOps ? 'USGS TOPO + ' + displayDay(day).toUpperCase() + ' OPS' : 'USGS TOPO';
}
function tracksForDay() {
  if (!archiveAir) return [];
  if (indexedDay === state.day) return dayTracks;
  const registry = new Map();
  for (const offset of [-1, 0, 1]) {
    for (const track of archiveAir.days[days[state.day + offset]] || []) {
      let points = track.points;
      if (offset === -1) points = points.filter(point => point[0] >= daySeconds - 1200);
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

function visibleAircraft() {
  if (state.mode === 'live') return (state.live?.records || []).map(track => ({
    ...track, point: [0, track.lon, track.lat, track.altitude, track.heading, track.speed], kind: 'live'
  }));
  const fire = fires.get(state.selected);
  const incidentRelevant = fire.discovery <= current() && (!fire.out || fire.out >= current());
  return tracksForDay().flatMap(track => {
    const sample = sampleTrack(track.points, state.second);
    if (!sample) return [];
    const nearby = incidentRelevant && miles(sample.point[1], sample.point[2], fire.location) <= 4;
    return [{ ...track, ...sample, nearby }];
  });
}
function flightColor(role) {
  return role === 'Scooper' ? '#1b6eac' : role === 'Large tanker' ? '#a52142' : '#315c47';
}
function flightPopup(track) {
  const [second, , , altitude, , speed] = track.point;
  const live = track.kind === 'live';
  const time = live ? boiseTime.format(new Date(track.observedAt)) : localClock((second + daySeconds) % daySeconds, true);
  const stateLabel = track.kind === 'estimated' ? 'Estimated between fixes' :
    track.kind === 'last' ? 'Last fix before a tracking gap' : 'Observed fix';
  return popup(track.registration + ' · ' + track.role,
    [track.model, track.operator, live ? track.callsign : track.callsigns.join(', ')].filter(Boolean).join(' · '),
    stateLabel + ' · ' + time,
    number(altitude) + ' ft barometric · ' + number(speed) + (track.kind === 'estimated' ? ' kt along leg' : ' kt reported'),
    ...(track.nearby ? ['Within 4 mi of ' + fires.get(state.selected).name + '.'] : []),
    ...(showSpray(track) ? ['Illustrative spray effect. No drop event documented here.'] : []));
}
function showSpray(track) {
  return track.kind !== 'live' && track.kind !== 'last' && shown.effects && track.nearby &&
    (track.role === 'Scooper' || track.role === 'Large tanker');
}
function addAircraft(track) {
  const [, lon, lat] = track.point;
  const icon = L.divIcon({ className: 'air-symbol', iconSize: [32, 32], iconAnchor: [16, 16],
    html: '<div class="airframe">' + sprite(track.role) + '</div><div hidden class="air-spray' +
      (track.role === 'Large tanker' ? ' retardant' : '') + '"></div>' });
  const marker = L.marker([lat, lon], { icon, pane: 'aviation', title: track.registration + ' · ' + track.role })
    .addTo(layers.aircraft);
  const pathStyle = { pane: 'trails', color: flightColor(track.role), weight: 1.8, opacity: .8, interactive: false };
  const trail = L.polyline([], pathStyle).addTo(layers.trails);
  const leg = L.polyline([], { ...pathStyle, dashArray: '4 4' }).addTo(layers.trails);
  const button = document.createElement('button');
  button.className = 'flight-row';
  button.type = 'button';
  button.innerHTML = sprite(track.role) + '<span><strong></strong><small></small></span><span></span>';
  button.querySelector('strong').textContent = track.registration;
  const iconElement = marker.getElement();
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
  entry.marker.setOpacity(track.kind === 'last' ? .5 : 1);
  entry.spray.hidden = !showSpray(track);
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
    entry.role.textContent = track.role + (track.kind === 'last' ? ' · last fix' : track.nearby ? ' · near incident' : '');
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
  E('flightCount').textContent = visible.length ? visible.length + ' in region' : '';
  E('flightNote').textContent = live ? 'Matches the archive roster. Positions age between checks.' :
    'Aircraft follow timed estimates between fixes. Dashed lines mark the estimated leg. Faded sprites show a last fix.';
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
      airError ? 'Aircraft archive could not be loaded. Reload the page to retry.' :
        archiveAir ? 'No matching aircraft at this replay time.' : 'Loading archived tracks…';
    if (flightList.textContent !== message) flightList.replaceChildren(p('muted', message));
  }
  const future = !live && shown.aircraft && archiveAir?.days[current()].some(track => track.points.at(-1)[0] > state.second);
  E('nextAircraft').hidden = !future || visible.length > 0;
}

function refresh() {
  syncLayers();
  if (state.mode === 'archive') {
    renderOpsChooser();
    renderDay();
    renderIncident();
    const key = [state.day, Math.floor(state.second), state.selected, displayedOps?.image, ...Object.values(shown)].join(':');
    if (lastStaticKey !== key) {
      renderStatic();
      renderHeat();
      weather();
      lastStaticKey = key;
    }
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
  state.playing = true;
  E('playButton').textContent = 'Ⅱ';
  E('playButton').ariaPressed = 'true';
  E('playButton').ariaLabel = 'Pause replay';
  E('playButton').title = 'Pause replay';
  lastDetailsFrame = 0;
  replayFrame = requestAnimationFrame(advanceReplay);
}
function advanceReplay(frame) {
  const elapsed = previousFrame === null ? 0 : (frame - previousFrame) / 1000;
  previousFrame = frame;
  const last = days.length * daySeconds - 1;
  const elapsedInSeason = Math.min(last, state.day * daySeconds + state.second + elapsed * state.rate);
  const day = Math.floor(elapsedInSeason / daySeconds);
  const second = elapsedInSeason - day * daySeconds;
  const minuteChanged = day !== state.day || Math.floor(second / 60) !== Math.floor(state.second / 60);
  state.day = day;
  state.second = second;
  if (minuteChanged) {
    refresh();
    lastDetailsFrame = frame;
  } else {
    const details = frame - lastDetailsFrame >= 125;
    if (details) {
      renderClock();
      lastDetailsFrame = frame;
    }
    renderFlights(details);
  }
  if (elapsedInSeason >= last) {
    stopReplay();
    refresh();
    return;
  }
  replayFrame = requestAnimationFrame(advanceReplay);
}
async function fetchLive() {
  E('statusBanner').textContent = 'Checking receiver feed…';
  try {
    state.live = await load('/api/live-aircraft');
  } catch {
    state.live = { available: false, stale: true, sampledAt: null, records: [] };
  }
  if (state.mode !== 'live') return;
  const result = state.live;
  E('statusBanner').textContent = result.sampledAt ?
    (result.stale ? 'Cached check · ' : 'Last check · ') + boiseTime.format(new Date(result.sampledAt)) : 'Current feed unavailable';
  const credit = E('liveCredit');
  credit.replaceChildren(document.createTextNode('Current observations for the archive roster. Refreshes every five minutes while open.'));
  if (result.source) {
    credit.append(' Source ', sourceLink(result.source, result.source === 'adsb.fi' ?
      'https://adsb.fi/' : 'https://www.adsb.lol/docs/open-data/api'));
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
  E('liveFooter').hidden = mode !== 'live';
  E('layers').hidden = true;
  E('layerButton').ariaExpanded = 'false';
  map.closePopup();
  for (const [registration, entry] of flightEntries) removeAircraft(registration, entry);
  clearInterval(liveTimer);
  if (mode === 'live') {
    for (const layer of Object.values(layers)) layer.clearLayers();
    E('mapLabel').textContent = 'USGS TOPO · CURRENT AIRCRAFT';
    map.fitBounds(region.getBounds(), { padding: [18, 18] });
    fetchLive();
    liveTimer = setInterval(fetchLive, 300_000);
  } else {
    lastStaticKey = null;
    const fire = fires.get(state.selected);
    map.setView([fire.location[1], fire.location[0]], 10.5);
  }
  refresh();
}
function wireControls() {
  E('sourcesButton').addEventListener('click', () => E('sourceDialog').showModal());
  E('closeSources').addEventListener('click', () => E('sourceDialog').close());
  E('areaButton').addEventListener('click', () => map.fitBounds(region.getBounds(), { padding: [18, 18] }));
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
    state.rate = Number(event.target.value);
    previousFrame = null;
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.playing) stopReplay();
  });
  E('incidentSearch').addEventListener('input', renderDirectory);
  E('playButton').addEventListener('click', toggleReplay);
  E('archiveMode').addEventListener('click', () => setMode('archive'));
  E('liveMode').addEventListener('click', () => setMode('live'));
  E('refreshLive').addEventListener('click', fetchLive);
  E('opsSelect').addEventListener('change', syncOpsActions);
  E('opsButton').addEventListener('click', () => {
    const input = inputs.find(item => item.dataset.layer === 'operations');
    const selected = ops.find(row => row.image === E('opsSelect').value);
    if (!selected) return;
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
  E('nextAircraft').addEventListener('click', () => {
    const time = Math.min(...archiveAir.days[current()].flatMap(track => {
      const next = track.points[prefix(track.points, state.second, pointTime)];
      return next ? [next[0]] : [];
    }));
    if (Number.isFinite(time)) {
      stopReplay();
      state.second = time;
      refresh();
    }
  });
  E('resetReplay').addEventListener('click', () => {
    stopReplay();
    Object.assign(state, initial);
    map.setView([43.667, -116.128], window.innerWidth < 641 ? 10 : 10.5);
    renderDirectory();
    refresh();
  });
}
async function main() {
  [archive, ops] = await Promise.all([
    load('/data/archive.json'),
    load('/data/ops-map.json?format=2').catch(error => {
      console.warn(error.message);
      return [];
    })
  ]);
  if (!Array.isArray(ops)) ops = [];
  if (!window.L) throw new Error('Leaflet could not load.');
  days = Object.keys(archive.hotspots).sort();
  fires = new Map(archive.incidents.map(item => [item.id, item]));
  coverageSets.reports = new Set(archive.coverage.reportDates);
  coverageSets.smoke = new Set(archive.coverage.smokeArchiveDates);
  const coverage = archive.coverage;
  E('archiveSummary').textContent = coverage.incidents + ' wildfire records · ' + coverage.footprints + ' mapped footprints · ' +
    coverage.matchedReports + ' matched daily staffing rows · ' + ops.length + ' day-shift maps. Snapshot built ' + fullDay.format(date(coverage.retrievedOn)) + '.';
  initMap();
  wireControls();
  renderDirectory();
  refresh();
  try {
    archiveAir = await load('/data/aircraft.json');
    E('archiveSummary').append(' The aviation archive contains ' + number(archiveAir.coverage.observations) +
      ' positions across ' + archiveAir.coverage.nonemptyDays.length + ' of ' + days.length + ' days.');
  } catch (err) {
    airError = err;
    console.error(err);
  }
  renderFlights();
}
main().catch(err => {
  console.error(err);
  E('statusBanner').textContent = 'Archive could not load';
  renderError('The archive failed to load. Reload the page to try again.');
});
