const metersPerDegree = 111_195;
const mile = 1609.344;
const padding = .14;

export function spreadTerrain({ size, tiles }) {
  const decoded = new Map();

  function read(key) {
    if (!tiles[key]) return;
    const cached = decoded.get(key);
    if (cached) {
      decoded.delete(key);
      decoded.set(key, cached);
      return cached;
    }
    const compressed = Uint8Array.from(atob(tiles[key]), character => character.charCodeAt(0));
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
    const ready = new Response(stream).arrayBuffer().then(buffer => {
      if (buffer.byteLength !== size * size * 3) throw new Error('Invalid terrain tile.');
      return { height: new DataView(buffer, 0, size * size * 2), cover: new Uint8Array(buffer, size * size * 2) };
    });
    decoded.set(key, ready);
    if (decoded.size > 24) decoded.delete(decoded.keys().next().value);
    return ready;
  }

  return {
    size,
    async prepare(bounds) {
      const local = new Map();
      const loads = [];
      for (let y = Math.floor(bounds.getSouth() - padding); y < Math.ceil(bounds.getNorth() + padding); y++) {
        for (let x = Math.floor(bounds.getWest() - padding); x < Math.ceil(bounds.getEast() + padding); x++) {
          const key = y + ':' + x;
          const ready = read(key);
          if (ready) loads.push(ready.then(tile => local.set(key, tile)));
        }
      }
      await Promise.all(loads);
      return (x, y) => {
        const lon = Math.floor(x / size), lat = Math.floor(y / size);
        const tile = local.get(lat + ':' + lon);
        const i = (size - 1 - (y - lat * size)) * size + x - lon * size;
        if (!tile || !tile.cover[i]) return null;
        const elevation = tile.height.getInt16(i * 2, true);
        return elevation === -32768 ? null : { elevation, cover: tile.cover[i] };
      };
    }
  };
}

export function downwindFootprint({ geometry, bounds }, size, terrainAt, windAt) {
  const x0 = Math.floor((bounds.getWest() - padding) * size);
  const y0 = Math.floor((bounds.getSouth() - padding) * size);
  const width = Math.ceil((bounds.getEast() + padding) * size) - x0;
  const height = Math.ceil((bounds.getNorth() + padding) * size) - y0;
  const allocated = width * height;
  if (allocated > 500_000) return null;
  const inside = new Uint8Array(allocated);
  const risk = new Uint8Array(allocated);
  const lonAt = x => (x + x0 + .5) / size;
  const latAt = y => (y + y0 + .5) / size;
  const index = (x, y) => y * width + x;
  const isValid = (x, y) => x >= 0 && x < width && y >= 0 && y < height;
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;

  // Rasterize polygon interiors, including holes. Reach starts at the outside edge.
  let hasInterior = false;
  for (let y = 0; y < height; y++) {
    const lat = latAt(y);
    for (const polygon of polygons) {
      const cuts = [];
      for (const ring of polygon) for (let i = 1; i < ring.length; i++) {
        const [a, b] = ring[i - 1];
        const [c, d] = ring[i];
        if ((b > lat) !== (d > lat)) cuts.push(a + (c - a) * (lat - b) / (d - b));
      }
      cuts.sort((a, b) => a - b);
      for (let i = 1; i < cuts.length; i += 2) {
        const first = Math.max(0, Math.ceil(cuts[i - 1] * size - x0 - .5));
        const end = Math.min(width, Math.ceil(cuts[i] * size - x0 - .5));
        if (first < end) {
          inside.fill(1, index(first, y), index(end, y));
          hasInterior = true;
        }
      }
    }
  }

  // A footprint smaller than one cell can miss all cell centers.
  if (!hasInterior) for (const [ring] of polygons) for (const [lon, lat] of ring) {
    const x = Math.floor(lon * size) - x0;
    const y = Math.floor(lat * size) - y0;
    inside[index(x, y)] = 1;
  }

  const dy = metersPerDegree / size;
  let found = false;
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = index(x, y);
    if (!inside[i] || (inside[i - 1] && inside[i + 1] && inside[i - width] && inside[i + width])) continue;
    const wind = windAt(latAt(y), lonAt(x));
    if (!wind || wind.speed < 1) continue;
    const dx = dy * Math.cos(latAt(y) * Math.PI / 180);
    const cellStep = .8 * Math.min(dx, dy);
    const heading = Math.atan2(wind.north, wind.east);
    const range = mile * Math.min(5, Math.max(1, wind.speed / 4));
    const origin = terrainAt(x + x0, y + y0);
    if (!origin || origin.cover === 11 || origin.cover === 12) continue;
    for (const angle of [-.72, -.36, 0, .36, .72]) {
      const budget = range * Math.cos(angle);
      const east = Math.cos(heading + angle);
      const north = Math.sin(heading + angle);
      let remaining = budget;
      let previous = origin;
      let previousX = x, previousY = y;
      for (let meters = cellStep; meters <= budget; meters += cellStep) {
        const px = Math.round(x + meters * east / dx);
        const py = Math.round(y + meters * north / dy);
        if (px === previousX && py === previousY) continue;
        if (!isValid(px, py)) break;
        const j = index(px, py);
        if (inside[j]) break;
        const surface = terrainAt(px + x0, py + y0);
        if (!surface || surface.cover === 11 || surface.cover === 12) break;
        const distance = Math.hypot((px - previousX) * dx, (py - previousY) * dy);
        const downhill = Math.max(0, (previous.elevation - surface.elevation) / distance);
        remaining -= distance * (1 + .9 * downhill + (surface.cover === 31 ? 1.5 : 0));
        if (remaining < 0) break;
        risk[j] = 1;
        found = true;
        previous = surface;
        previousX = px;
        previousY = py;
      }
    }
  }
  if (!found) return null;
  return {
    windAt,
    *pointsIn(view) {
      const west = Math.max(0, Math.floor(view.getWest() * size) - x0);
      const south = Math.max(0, Math.floor(view.getSouth() * size) - y0);
      const east = Math.min(width - 1, Math.floor(view.getEast() * size) - x0);
      const north = Math.min(height - 1, Math.floor(view.getNorth() * size) - y0);
      for (let y = south; y <= north; y++) for (let x = west; x <= east; x++) {
        if (risk[index(x, y)]) yield [latAt(y), lonAt(x)];
      }
    }
  };
}
