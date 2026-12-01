const speedColors = ['#537781', '#16766a', '#2665a6', '#713b95'];

function colorFor(speed) {
  return speedColors[speed < 5 ? 0 : speed < 10 ? 1 : speed < 20 ? 2 : 3];
}

export function windField({ west, south, dx, dy, nx, ny, hours, data }) {
  const binary = Uint8Array.from(atob(data), c => c.charCodeAt(0));
  if (binary.byteLength !== nx * ny * hours * 4) throw new Error('Wind grid has an invalid size.');
  const grid = new DataView(binary.buffer);
  const read = (hour, x, y, component) => {
    const offset = ((hour * ny + y) * nx + x) * 4 + component * 2;
    const value = grid.getInt16(offset, true);
    return value === -32768 ? NaN : value / 10;
  };
  return {
    sample(lat, lon, hour) {
      const x = (lon - west) / dx;
      const y = (lat - south) / dy;
      if (x < 0 || y < 0 || x > nx - 1 || y > ny - 1) return null;
      const i = Math.min(nx - 2, Math.floor(x));
      const j = Math.min(ny - 2, Math.floor(y));
      const time = Math.max(0, Math.min(hours - 1, hour));
      const h0 = Math.floor(time);
      const h1 = Math.min(hours - 1, h0 + 1);
      const mix = (a, b, f) => f === 0 ? a : f === 1 ? b : a + (b - a) * f;
      function component(band) {
        function spatial(h) {
          const low = mix(read(h, i, j, band), read(h, i + 1, j, band), x - i);
          const high = mix(read(h, i, j + 1, band), read(h, i + 1, j + 1, band), x - i);
          return mix(low, high, y - j);
        }
        return mix(spatial(h0), spatial(h1), time - h0);
      }
      const east = component(0);
      const north = component(1);
      return Number.isFinite(east) && Number.isFinite(north) ? {
        east, north, speed: Math.hypot(east, north),
        from: (Math.atan2(-east, -north) * 180 / Math.PI + 360) % 360,
        edge: Math.min(1, x, y, nx - 1 - x, ny - 1 - y)
      } : null;
    }
  };
}

export function windOverlay(map, pane, exposurePane) {
  const canvas = document.createElement('canvas');
  canvas.className = 'wind-flow';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  const arrows = document.createElement('canvas');
  arrows.className = 'wind-flow wind-exposure';
  arrows.setAttribute('aria-hidden', 'true');
  const arrowContext = arrows.getContext('2d');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let width = 0;
  let height = 0;
  let field, exposures = [], particles = [], frame, previous, hour = 0;
  let moving = false;
  let resizeFrame;

  function sample(x, y) {
    const ll = map.containerPointToLatLng([x, y]);
    return field?.sample(ll.lat, ll.lng, hour);
  }

  function seed() {
    return { x: Math.random() * width, y: Math.random() * height, life: 0.8 + Math.random() * 1.6 };
  }

  function resize() {
    if (!field) return;
    const size = map.getSize();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = size.x;
    height = size.y;
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    const origin = map.containerPointToLayerPoint([0, 0]);
    const transform = 'translate3d(' + origin.x + 'px,' + origin.y + 'px,0)';
    for (const context of [ctx, arrowContext]) {
      const target = context.canvas;
      target.style.width = width + 'px';
      target.style.height = height + 'px';
      if (target.width !== pixelWidth) target.width = pixelWidth;
      if (target.height !== pixelHeight) target.height = pixelHeight;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      target.style.transform = transform;
    }
    const count = Math.min(210, Math.max(50, Math.round(width * height / 3400)));
    particles = Array.from({ length: count }, seed);
    previous = null;
    ctx.clearRect(0, 0, width, height);
    if (reduced.matches) drawArrows();
    drawExposure();
  }

  function drawExposure() {
    arrowContext.clearRect(0, 0, width, height);
    if (!field || exposures.length === 0) return;
    const cellSize = 62;
    const bounds = map.getBounds();
    arrowContext.beginPath();
    for (const exposure of exposures) {
      // Thin arrows within each footprint so nearby fires retain their own arrows at wide zoom.
      const anchors = new Map();
      for (const point of exposure.pointsIn(bounds)) {
        const { x, y } = map.latLngToContainerPoint(point);
        if (x < 0 || y < 0 || x > width || y > height) continue;
        const column = Math.floor(x / cellSize);
        const row = Math.floor(y / cellSize);
        const key = row + ':' + column;
        const center = (x - (column + .5) * cellSize) ** 2 + (y - (row + .5) * cellSize) ** 2;
        if (center < (anchors.get(key)?.center ?? Infinity)) anchors.set(key, { point, x, y, center });
      }
      for (const { point, x, y } of anchors.values()) {
        const wind = exposure.windAt(...point);
        if (!wind || wind.speed < .5) continue;
        const east = wind.east / wind.speed;
        const south = -wind.north / wind.speed;
        const tipX = x + 11 * east;
        const tipY = y + 11 * south;
        arrowContext.moveTo(x - 12 * east, y - 12 * south);
        arrowContext.lineTo(tipX, tipY);
        arrowContext.moveTo(tipX - 7 * east - 5 * south, tipY - 7 * south + 5 * east);
        arrowContext.lineTo(tipX, tipY);
        arrowContext.lineTo(tipX - 7 * east + 5 * south, tipY - 7 * south - 5 * east);
      }
    }
    arrowContext.lineCap = 'round';
    arrowContext.lineJoin = 'round';
    arrowContext.strokeStyle = '#fff8e9';
    arrowContext.lineWidth = 6.5;
    arrowContext.stroke();
    arrowContext.strokeStyle = '#b32326';
    arrowContext.lineWidth = 3.2;
    arrowContext.stroke();
  }

  function drawArrows() {
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 1.5;
    for (let y = 30; y < height; y += 48) for (let x = 30; x < width; x += 48) {
      const value = sample(x, y);
      if (!value || value.speed < .5) continue;
      const length = Math.min(20, 7 + value.speed);
      const a = value.east / value.speed;
      const b = -value.north / value.speed;
      const tipX = x + a * length;
      const tipY = y + b * length;
      ctx.globalAlpha = .8 * value.edge;
      ctx.strokeStyle = colorFor(value.speed);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(tipX, tipY);
      ctx.moveTo(tipX - a * 5 - b * 3, tipY - b * 5 + a * 3);
      ctx.lineTo(tipX, tipY);
      ctx.lineTo(tipX - a * 5 + b * 3, tipY - b * 5 - a * 3);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function animate(now) {
    frame = requestAnimationFrame(animate);
    if (previous !== null && now - previous < 1000 / 30 - 2) return;
    const elapsed = previous === null ? 1 / 30 : Math.min(.08, (now - previous) / 1000);
    previous = now;
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = 'rgb(0 0 0 / ' + Math.exp(-4.6 * elapsed) + ')';
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineWidth = 1.9;
    ctx.lineCap = 'round';
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const value = sample(p.x, p.y);
      if (!value || value.speed < .35 || p.life <= 0 || p.x < 0 || p.y < 0 || p.x > width || p.y > height) {
        particles[i] = seed();
        continue;
      }
      const nextX = p.x + value.east * elapsed * 3.8;
      const nextY = p.y - value.north * elapsed * 3.8;
      ctx.globalAlpha = .86 * value.edge;
      ctx.strokeStyle = colorFor(value.speed);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(nextX, nextY);
      ctx.stroke();
      p.x = nextX;
      p.y = nextY;
      p.life -= elapsed;
    }
    ctx.globalAlpha = 1;
  }

  function stop() {
    cancelAnimationFrame(frame);
    frame = null;
    previous = null;
  }

  function start() {
    if (!field || moving || reduced.matches || frame) return;
    frame = requestAnimationFrame(animate);
  }

  map.on('movestart zoomstart', () => { moving = true; stop(); });
  map.on('moveend resize', () => {
    moving = false;
    if (!field || resizeFrame != null) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = null;
      resize();
      start();
    });
  });
  reduced.addEventListener('change', () => {
    stop();
    resize();
    start();
  });
  return {
    setExposure(next) {
      exposures = next;
      if (exposures.length) exposurePane.append(arrows);
      else arrows.remove();
      drawExposure();
    },
    set(next, atHour) {
      hour = atHour;
      if (!next) {
        stop();
        canvas.remove();
        arrows.remove();
        field = null;
        return;
      }
      if (next !== field) {
        field = next;
        pane.append(canvas);
        if (exposures.length) exposurePane.append(arrows);
        resize();
      } else if (reduced.matches) drawArrows();
      start();
    }
  };
}
