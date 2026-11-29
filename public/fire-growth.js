const polygons = geometry => geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;

export function mapShape(geometry) {
  const bounds = L.latLngBounds([]);
  for (const polygon of polygons(geometry)) {
    for (const [x, y] of polygon[0]) bounds.extend([y, x]);
  }
  return { geometry, bounds };
}

export function containsPoint({ geometry, bounds }, lon, lat) {
  if (lat < bounds.getSouth() || lat > bounds.getNorth() || lon < bounds.getWest() || lon > bounds.getEast()) return false;
  return polygons(geometry).some(polygon => {
    let inside = false;
    for (const ring of polygon) for (let i = 1; i < ring.length; i++) {
      const [x0, y0] = ring[i - 1], [x1, y1] = ring[i];
      if ((y0 > lat) !== (y1 > lat) && lon < x0 + (x1 - x0) * (lat - y0) / (y1 - y0)) inside = !inside;
    }
    return inside;
  });
}

export function footprintOverlay(map, pane) {
  const canvas = document.createElement('canvas');
  canvas.className = 'fire-surface';
  canvas.setAttribute('aria-hidden', 'true');
  const surface = canvas.getContext('2d');
  const active = document.createElement('canvas');
  const heat = active.getContext('2d');
  const clip = document.createElement('canvas').getContext('2d');
  const masks = new WeakMap();
  const projected = new WeakMap();
  let data, options, width, height, bounds, segments = [], pieceCount = 0, lastFrame;
  let worldSize, offsetX, offsetY;

  function rings(geometry) {
    if (!projected.has(geometry)) {
      const rows = [];
      for (const polygon of polygons(geometry)) for (const ring of polygon) {
        const row = new Float64Array(ring.length * 2);
        for (let i = 0; i < ring.length; i++) {
          const [lon, lat] = ring[i];
          const sin = Math.sin(lat * Math.PI / 180);
          row[2 * i] = (lon + 180) / 360;
          row[2 * i + 1] = .5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
        }
        rows.push(row);
      }
      projected.set(geometry, rows);
    }
    return projected.get(geometry);
  }

  function path(context, { geometry }) {
    for (const ring of rings(geometry)) {
      context.moveTo(ring[0] * worldSize - offsetX, ring[1] * worldSize - offsetY);
      for (let i = 2; i < ring.length; i += 2) {
        context.lineTo(ring[i] * worldSize - offsetX, ring[i + 1] * worldSize - offsetY);
      }
      context.closePath();
    }
  }

  function readMask(row) {
    if (masks.has(row)) return masks.get(row);
    const tile = document.createElement('canvas');
    const ctx = tile.getContext('2d', { willReadFrequently: true });
    const entry = { tile, ctx, limit: -1 };
    masks.set(row, entry);
    const source = new Image();
    source.onload = () => {
      tile.width = source.width;
      tile.height = source.height;
      ctx.drawImage(source, 0, 0);
      entry.raster = ctx.getImageData(0, 0, tile.width, tile.height).data;
      entry.result = ctx.createImageData(tile.width, tile.height);
      lastFrame = null;
      draw();
    };
    source.src = 'data:image/png;base64,' + row[4];
    return entry;
  }

  function paintMask(row, limit) {
    const { tile, ctx, raster, result, limit: last } = readMask(row);
    if (!raster) return;
    if (last !== limit) {
      for (let i = 0; i < raster.length; i += 4) {
        const reveal = Math.min(1, Math.max(0, (limit - raster[i] + 2) / 3));
        result.data[i] = 79;
        result.data[i + 1] = 75;
        result.data[i + 2] = 69;
        result.data[i + 3] = raster[i] ? 112 * reveal : 0;
      }
      ctx.putImageData(result, 0, 0);
      masks.get(row).limit = limit;
    }
    const [sw, ne] = row[3];
    const a = map.latLngToContainerPoint([ne[0], sw[1]]);
    const b = map.latLngToContainerPoint([sw[0], ne[1]]);
    surface.drawImage(tile, a.x, a.y, b.x - a.x, b.y - a.y);
  }

  function draw() {
    if (!options || !bounds) return;
    const extents = options.extents.filter(item => bounds.intersects(item.bounds));
    const phases = segments.map(row => Math.floor((options.time - row[0]) / (row[1] - row[0]) * 254));
    const key = pieceCount + ':' + phases.join(',');
    if (lastFrame === key) return;
    lastFrame = key;
    surface.clearRect(0, 0, width, height);
    if (options.scar) {
      surface.fillStyle = 'rgba(42,45,43,.57)';
      surface.beginPath();
      for (let i = 0; i < pieceCount; i++) {
        const item = data.pieces[i][1];
        if (bounds.intersects(item.bounds)) path(surface, item);
      }
      surface.fill('evenodd');
    }
    for (const [i, row] of segments.entries()) paintMask(row, phases[i]);
    if ((!options.hot.length && !options.infrared.length) || !extents.length) return;
    heat.clearRect(0, 0, width, height);
    clip.clearRect(0, 0, width, height);
    clip.fillStyle = '#000';
    // Fill each footprint independently so overlaps remain part of the clip.
    for (const item of extents) {
      clip.beginPath();
      path(clip, item);
      clip.fill('evenodd');
    }
    heat.fillStyle = '#f04416';
    heat.beginPath();
    for (const [lon, lat] of options.hot) {
      if (!bounds.contains([lat, lon])) continue;
      const { x, y } = map.latLngToContainerPoint([lat, lon]);
      const metersPerPixel = 156543.03 * Math.cos(lat * Math.PI / 180) / 2 ** map.getZoom();
      const radius = Math.max(2, 650 / metersPerPixel);
      heat.moveTo(x + radius, y);
      heat.arc(x, y, radius, 0, 2 * Math.PI);
    }
    heat.fill();
    for (const item of options.infrared) {
      if (!bounds.intersects(item.bounds)) continue;
      heat.beginPath();
      path(heat, item);
      heat.fill('evenodd');
    }
    heat.globalCompositeOperation = 'destination-in';
    heat.drawImage(clip.canvas, 0, 0, width, height);
    heat.globalCompositeOperation = 'source-over';
    surface.globalAlpha = .56;
    surface.drawImage(active, 0, 0, width, height);
    surface.globalAlpha = 1;
  }

  function setSegments() {
    segments = options?.estimate && data ? data.growth.filter(row =>
      row[0] < options.time && options.time < row[1] && bounds.intersects(row[3])) : [];
  }

  function resize() {
    if (!options) return;
    const size = map.getSize();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = size.x;
    height = size.y;
    for (const ctx of [surface, heat, clip]) {
      ctx.canvas.width = Math.round(width * dpr);
      ctx.canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    const origin = map.containerPointToLayerPoint([0, 0]);
    const pixelOrigin = map.getPixelOrigin();
    worldSize = 256 * 2 ** map.getZoom();
    offsetX = pixelOrigin.x + origin.x;
    offsetY = pixelOrigin.y + origin.y;
    canvas.style.transform = 'translate3d(' + origin.x + 'px,' + origin.y + 'px,0)';
    bounds = map.getBounds().pad(.08);
    setSegments();
    lastFrame = null;
    draw();
  }

  map.on('moveend zoomend resize', resize);
  return {
    set(nextData, nextOptions, count) {
      options = nextOptions;
      data = nextData;
      pieceCount = count;
      if (!options) {
        canvas.remove();
        return;
      }
      if (!canvas.isConnected) {
        pane.append(canvas);
        resize();
        return;
      }
      setSegments();
      lastFrame = null;
      draw();
    },
    advance(time) {
      if (!options?.estimate || !segments.length) return;
      options.time = time;
      draw();
    }
  };
}
