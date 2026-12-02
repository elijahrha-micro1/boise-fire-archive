const polygons = geometry => geometry.type === 'Polygon' ?
  (geometry.coordinates.length ? [geometry.coordinates] : []) : geometry.coordinates;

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
  const scar = document.createElement('canvas').getContext('2d');
  // Keep only a few decoded masks. The archive still holds their compressed PNGs.
  const masks = new Map();
  const minimumMaskLimit = 8;
  const projected = new WeakMap();
  const mercatorX = 1 / 6, mercatorY = 1 / 3;
  let dpr;
  let data, options, width, height, bounds, segments = [], pieceCount = 0, lastFrame;
  let worldSize, offsetX, offsetY, resizeFrame;
  let scarData, scarCount, heatDirty = true, clippedExtents, coveragePath;

  function projectedPath({ geometry }) {
    const cached = projected.get(geometry);
    if (cached) return cached;
    const path = new Path2D();
    for (const polygon of polygons(geometry)) for (const ring of polygon) {
      for (let i = 0; i < ring.length; i++) {
        const [lon, lat] = ring[i];
        const sin = Math.sin(lat * Math.PI / 180);
        const x = (lon + 180) / 360 - mercatorX;
        const y = .5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI) - mercatorY;
        if (i === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      }
      path.closePath();
    }
    projected.set(geometry, path);
    return path;
  }

  function setWorldTransform(context) {
    const scale = dpr * worldSize;
    context.setTransform(scale, 0, 0, scale, scale * mercatorX - dpr * offsetX, scale * mercatorY - dpr * offsetY);
  }

  function readMask(row) {
    const cached = masks.get(row);
    if (cached) {
      masks.delete(row);
      masks.set(row, cached);
      return cached;
    }
    const tile = document.createElement('canvas');
    const ctx = tile.getContext('2d', { willReadFrequently: true });
    const entry = { tile, ctx, limit: -1 };
    masks.set(row, entry);
    const limit = Math.max(minimumMaskLimit, segments.length);
    while (masks.size > limit) masks.delete(masks.keys().next().value);
    const source = new Image();
    source.onload = () => {
      if (masks.get(row) !== entry) return;
      tile.width = source.width;
      tile.height = source.height;
      ctx.drawImage(source, 0, 0);
      entry.raster = ctx.getImageData(0, 0, tile.width, tile.height).data;
      entry.result = ctx.createImageData(tile.width, tile.height);
      if (segments.includes(row)) {
        lastFrame = null;
        draw();
      }
    };
    source.src = 'data:image/png;base64,' + row[4];
    return entry;
  }

  function paintMask(row, limit) {
    const entry = readMask(row);
    const { tile, ctx, raster, result } = entry;
    if (!raster) return;
    if (entry.limit !== limit) {
      for (let i = 0; i < raster.length; i += 4) {
        const reveal = Math.min(1, Math.max(0, (limit - raster[i] + 2) / 3));
        result.data[i] = 79;
        result.data[i + 1] = 75;
        result.data[i + 2] = 69;
        result.data[i + 3] = raster[i] ? 112 * reveal : 0;
      }
      ctx.putImageData(result, 0, 0);
      entry.limit = limit;
    }
    const [sw, ne] = row[3];
    const a = map.latLngToContainerPoint([ne[0], sw[1]]);
    const b = map.latLngToContainerPoint([sw[0], ne[1]]);
    surface.drawImage(tile, a.x, a.y, b.x - a.x, b.y - a.y);
  }

  function drawScar() {
    if (scarData === data && scarCount === pieceCount) return;
    scarData = data;
    scarCount = pieceCount;
    scar.clearRect(0, 0, width, height);
    scar.fillStyle = 'rgba(42,45,43,.57)';
    const visible = new Path2D();
    for (let i = 0; i < pieceCount; i++) {
      const item = data.pieces[i][1];
      if (bounds.intersects(item.bounds)) visible.addPath(projectedPath(item));
    }
    scar.save();
    setWorldTransform(scar);
    scar.fill(visible, 'evenodd');
    scar.restore();
  }

  function drawHeat() {
    heatDirty = false;
    heat.clearRect(0, 0, width, height);
    if ((!options.hot.length && !options.infrared.length) || !options.extents.length) return;
    const extents = options.extents.filter(item => bounds.intersects(item.bounds));
    if (!extents.length) return;
    if (!clippedExtents || extents.length !== clippedExtents.length ||
        extents.some((item, i) => item !== clippedExtents[i])) {
      clip.clearRect(0, 0, width, height);
      clip.fillStyle = '#000';
      // Fill each footprint independently so overlaps remain part of the clip.
      clip.save();
      setWorldTransform(clip);
      for (const item of extents) clip.fill(projectedPath(item), 'evenodd');
      clip.restore();
      clippedExtents = extents;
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
    heat.save();
    setWorldTransform(heat);
    for (const item of options.infrared) {
      if (bounds.intersects(item.bounds)) heat.fill(projectedPath(item), 'evenodd');
    }
    heat.restore();
    heat.globalCompositeOperation = 'destination-in';
    heat.drawImage(clip.canvas, 0, 0, width, height);
    heat.globalCompositeOperation = 'source-over';
  }

  function draw() {
    if (!options || !bounds || resizeFrame != null || !width || !height) return;
    const phases = segments.map(row => Math.max(0, Math.min(254, Math.floor((options.time - row[0]) / (row[1] - row[0]) * 254))));
    const key = pieceCount + ':' + phases.join(',');
    if (lastFrame === key) return;
    lastFrame = key;
    surface.clearRect(0, 0, width, height);
    surface.save();
    if (coveragePath) {
      setWorldTransform(surface);
      surface.clip(coveragePath, 'evenodd');
      surface.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    if (options.scar && pieceCount > 0) {
      drawScar();
      surface.drawImage(scar.canvas, 0, 0, width, height);
    }
    for (const [i, row] of segments.entries()) paintMask(row, phases[i]);
    if (options.hot.length || options.infrared.length) {
      if (heatDirty) drawHeat();
      surface.globalAlpha = .56;
      surface.drawImage(active, 0, 0, width, height);
    }
    surface.restore();
  }

  function setSegments() {
    segments = options?.estimate && data ? data.growth.filter(row =>
      row[0] < options.time && options.time < row[1] && bounds.intersects(row[3])) : [];
  }

  function resize() {
    resizeFrame = null;
    if (!options) return;
    const size = map.getSize();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = size.x;
    height = size.y;
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    for (const ctx of [surface, heat, clip, scar]) {
      if (ctx.canvas.width !== pixelWidth) ctx.canvas.width = pixelWidth;
      if (ctx.canvas.height !== pixelHeight) ctx.canvas.height = pixelHeight;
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
    scarCount = null;
    clippedExtents = null;
    heatDirty = true;
    lastFrame = null;
    draw();
  }

  map.on('moveend resize', () => {
    if (resizeFrame == null && options) resizeFrame = requestAnimationFrame(resize);
  });
  return {
    set(nextData, nextOptions, count) {
      if (!options || !nextOptions || options.hot !== nextOptions.hot || options.infrared !== nextOptions.infrared) {
        heatDirty = true;
      }
      if (options?.coverage !== nextOptions?.coverage) {
        coveragePath = nextOptions?.coverage ? new Path2D() : null;
        for (const shape of nextOptions?.coverage ?? []) coveragePath.addPath(projectedPath(shape));
        lastFrame = null;
      }
      options = nextOptions;
      if (data !== nextData) masks.clear();
      data = nextData;
      pieceCount = count;
      if (!options) {
        canvas.remove();
        return;
      }
      if (!canvas.isConnected) {
        pane.append(canvas);
        if (resizeFrame == null) resize();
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
