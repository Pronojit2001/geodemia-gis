// High-DPI Canvas Renderer for Geodemia GIS (Data View, Layout View, Raster, Vector, Overview & Export)

import { state, GEODEMIA_PALETTES, projectCoord, unprojectCoord, convertExtent } from './state.js';
import { WORLD_COUNTRIES, INDIA_BOUNDARY, INDIA_STATES, WORLD_CITIES } from './world_basemap.js';

const tileCache = new Map();
let tileRedrawTimer = null;
const SORTED_WORLD_CITIES = [...WORLD_CITIES].sort((a, b) => (b.p || 0) - (a.p || 0));

function safeProject(lon, lat) {
  const safeLat = state.crs === 'EPSG:3857' ? Math.max(-85, Math.min(85, lat)) : lat;
  return projectCoord(lon, safeLat);
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function interpolateRamp(rampColors, t) {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (rampColors.length - 1);
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const c1 = hexToRgb(rampColors[idx]);
  const c2 = hexToRgb(rampColors[Math.min(rampColors.length - 1, idx + 1)]);
  return [
    Math.round(c1[0] + (c2[0] - c1[0]) * frac),
    Math.round(c1[1] + (c2[1] - c1[1]) * frac),
    Math.round(c1[2] + (c2[2] - c1[2]) * frac)
  ];
}

// Compute classification rules for categorized/graduated symbology
export function computeSymbologyRules(layer) {
  if (!layer || layer.kind !== 'vector') return [];
  const sym = layer.symbology;
  if (sym.mode === 'single' || !sym.field) return [];
  const ramp = GEODEMIA_PALETTES[sym.palette] || GEODEMIA_PALETTES.geodemia;
  const feats = layer.data.features;

  if (sym.mode === 'categorized') {
    const uniq = Array.from(new Set(feats.map((f) => String(f.properties?.[sym.field] ?? 'NULL')))).sort();
    return uniq.map((val, i) => {
      const t = uniq.length <= 1 ? 0.5 : i / (uniq.length - 1);
      const [r, g, b] = interpolateRamp(ramp, t);
      return { value: val, label: val, color: `rgb(${r},${g},${b})` };
    });
  }

  if (sym.mode === 'graduated') {
    const vals = feats.map((f) => Number(f.properties?.[sym.field])).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
    if (!vals.length) return [];
    const k = Math.max(2, Math.min(8, Number(sym.classes) || 5));
    const minV = vals[0];
    const maxV = vals[vals.length - 1];
    const breaks = [];
    for (let i = 0; i <= k; i++) {
      if (sym.method === 'equal') {
        breaks.push(minV + (i / k) * (maxV - minV));
      } else {
        const idx = Math.min(vals.length - 1, Math.floor((i / k) * (vals.length - 1)));
        breaks.push(vals[idx]);
      }
    }
    const rules = [];
    const decimals = Math.abs(maxV - minV) < 10 ? 2 : 1;
    for (let i = 0; i < k; i++) {
      const [r, g, b] = interpolateRamp(ramp, i / (k - 1));
      rules.push({
        min: breaks[i],
        max: breaks[i + 1],
        label: `${breaks[i].toFixed(decimals)} – ${breaks[i + 1].toFixed(decimals)}`,
        color: `rgb(${r},${g},${b})`
      });
    }
    return rules;
  }
  return [];
}

export function getFeatureColor(layer, feat) {
  const sym = layer.symbology;
  if (sym.mode === 'single' || !sym.field) return sym.fillColor;
  if (!sym.rules || !sym.rules.length) sym.rules = computeSymbologyRules(layer);

  if (sym.mode === 'categorized') {
    const v = String(feat.properties?.[sym.field] ?? 'NULL');
    const rule = sym.rules.find((r) => r.value === v);
    return rule ? rule.color : sym.fillColor;
  }
  if (sym.mode === 'graduated') {
    const v = Number(feat.properties?.[sym.field]);
    if (!Number.isFinite(v)) return sym.fillColor;
    for (let i = 0; i < sym.rules.length; i++) {
      const r = sym.rules[i];
      if (i === sym.rules.length - 1 ? v >= r.min && v <= r.max : v >= r.min && v < r.max) {
        return r.color;
      }
    }
  }
  return sym.fillColor;
}

// Viewport transform helpers
export function getFittedExtent(ext, width, height) {
  const aspect = width / Math.max(1, height);
  const w = ext.maxX - ext.minX;
  const h = ext.maxY - ext.minY;
  const cx = (ext.minX + ext.maxX) / 2;
  const cy = (ext.minY + ext.maxY) / 2;
  if (w / h > aspect) {
    const newH = w / aspect;
    return { minX: cx - w / 2, maxX: cx + w / 2, minY: cy - newH / 2, maxY: cy + newH / 2 };
  } else {
    const newW = h * aspect;
    return { minX: cx - newW / 2, maxX: cx + newW / 2, minY: cy - h / 2, maxY: cy + h / 2 };
  }
}

export function createTransform(ext, rect) {
  const fitted = getFittedExtent(ext, rect.w, rect.h);
  const spanX = fitted.maxX - fitted.minX || 1e-6;
  const spanY = fitted.maxY - fitted.minY || 1e-6;

  return {
    fitted,
    toScreen(wx, wy) {
      const sx = rect.x + ((wx - fitted.minX) / spanX) * rect.w;
      const sy = rect.y + ((fitted.maxY - wy) / spanY) * rect.h;
      return [sx, sy];
    },
    toWorld(sx, sy) {
      const wx = fitted.minX + ((sx - rect.x) / rect.w) * spanX;
      const wy = fitted.maxY - ((sy - rect.y) / rect.h) * spanY;
      return [wx, wy];
    }
  };
}

export function computeMapScale(ext, pixelWidth) {
  const p1 = unprojectCoord(ext.minX, (ext.minY + ext.maxY) / 2);
  const p2 = unprojectCoord(ext.maxX, (ext.minY + ext.maxY) / 2);
  let meters = 1000;
  try {
    meters = window.turf.distance(p1, p2, { units: 'meters' });
  } catch {}
  const screenMeters = (pixelWidth / 96) * 0.0254;
  return Math.max(100, Math.round(meters / Math.max(0.01, screenMeters)));
}

// Raster offscreen bitmap cache
const rasterCanvasCache = new WeakMap();

function getRasterCanvas(layer) {
  const r = layer.raster;
  const key = `${layer.symbology.mode}_${layer.symbology.azimuth}_${layer.symbology.altitude}`;
  const cached = rasterCanvasCache.get(layer);
  if (cached && cached.key === key) return cached.canvas;

  const canvas = document.createElement('canvas');
  canvas.width = r.cols;
  canvas.height = r.rows;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(r.cols, r.rows);
  const d = img.data;

  const rampMap = {
    terrain: GEODEMIA_PALETTES.terrain,
    geodemia: GEODEMIA_PALETTES.geodemia,
    hydrology: GEODEMIA_PALETTES.hydrology,
    risk: GEODEMIA_PALETTES.risk,
    gray: ['#111827', '#E5E7EB']
  };
  const ramp = rampMap[layer.symbology.mode] || GEODEMIA_PALETTES.terrain;
  const span = r.maxVal - r.minVal || 1;
  const azRad = ((layer.symbology.azimuth || 315) * Math.PI) / 180;
  const altRad = ((layer.symbology.altitude || 45) * Math.PI) / 180;

  for (let y = 0; y < r.rows; y++) {
    for (let x = 0; x < r.cols; x++) {
      const val = r.data[y][x];
      const idx = (y * r.cols + x) * 4;
      if (val === r.noData || val == null || Number.isNaN(val)) {
        d[idx + 3] = 0;
        continue;
      }

      // Compute subtle hillshade for terrain & hillshade modes
      const xm = Math.max(0, x - 1), xp = Math.min(r.cols - 1, x + 1);
      const ym = Math.max(0, y - 1), yp = Math.min(r.rows - 1, y + 1);
      const dzdx = (r.data[y][xp] - r.data[y][xm]) / 180;
      const dzdy = (r.data[ym][x] - r.data[yp][x]) / 180;
      const slope = Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy));
      const aspect = Math.atan2(dzdy, -dzdx);
      const shade = Math.max(0.2, Math.min(1.15, Math.sin(altRad) * Math.cos(slope) + Math.cos(altRad) * Math.sin(slope) * Math.cos(azRad - aspect) + 0.15));

      if (layer.symbology.mode === 'hillshade') {
        const g = Math.max(0, Math.min(255, Math.round(shade * 220)));
        d[idx] = g; d[idx + 1] = g; d[idx + 2] = g; d[idx + 3] = 255;
      } else {
        const t = (val - r.minVal) / span;
        const [cr, cg, cb] = interpolateRamp(ramp, t);
        const factor = layer.symbology.mode === 'terrain' ? 0.72 + 0.35 * shade : 1.0;
        d[idx] = Math.min(255, Math.round(cr * factor));
        d[idx + 1] = Math.min(255, Math.round(cg * factor));
        d[idx + 2] = Math.min(255, Math.round(cb * factor));
        d[idx + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  rasterCanvasCache.set(layer, { key, canvas });
  return canvas;
}

// Built-in Offline Natural Earth World Vector Basemap (Countries, Coastlines, Cities)
function drawOfflineWorldVector(ctx, rect, fitted, isDark) {
  const oceanGrad = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h);
  if (isDark) {
    oceanGrad.addColorStop(0, '#0B1324');
    oceanGrad.addColorStop(1, '#121E36');
  } else {
    oceanGrad.addColorStop(0, '#B9DCE8');
    oceanGrad.addColorStop(1, '#CFE7F2');
  }
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);

  const tf = createTransform(fitted, rect);
  const landFill = isDark ? '#1D2940' : '#EEF2E6';
  const landStroke = isDark ? '#32486E' : '#96ACC0';

  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();

  ctx.fillStyle = landFill;
  ctx.strokeStyle = landStroke;
  ctx.lineWidth = 0.85;

  const drawWorldRing = (ring) => {
    for (let i = 0; i < ring.length; i++) {
      const [wx, wy] = safeProject(ring[i][0], ring[i][1]);
      const [sx, sy] = tf.toScreen(wx, wy);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
  };

  for (const country of WORLD_COUNTRIES) {
    ctx.beginPath();
    if (country.t === 'Polygon') {
      for (const ring of country.g) {
        drawWorldRing(ring);
        ctx.closePath();
      }
    } else if (country.t === 'MultiPolygon') {
      for (const poly of country.g) {
        for (const ring of poly) {
          drawWorldRing(ring);
          ctx.closePath();
        }
      }
    }
    ctx.fill();
    ctx.stroke();
  }

  // Indian State boundaries (Survey of India aligned)
  ctx.strokeStyle = isDark ? 'rgba(6, 217, 250, 0.22)' : 'rgba(130, 148, 170, 0.45)';
  ctx.lineWidth = 0.55;
  for (const st of INDIA_STATES) {
    ctx.beginPath();
    if (st.t === 'Polygon') {
      for (const ring of st.g) { drawWorldRing(ring); ctx.closePath(); }
    } else if (st.t === 'MultiPolygon') {
      for (const poly of st.g) for (const ring of poly) { drawWorldRing(ring); ctx.closePath(); }
    }
    ctx.stroke();
  }

  // Emphasize corrected Survey of India outer boundary
  ctx.strokeStyle = isDark ? 'rgba(6, 217, 250, 0.72)' : '#647C94';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  for (const poly of INDIA_BOUNDARY.g) {
    for (const ring of poly) { drawWorldRing(ring); ctx.closePath(); }
  }
  ctx.stroke();

  // Country labels when zoomed into a continent/region
  const [lonA] = unprojectCoord(fitted.minX, fitted.minY);
  const [lonB] = unprojectCoord(fitted.maxX, fitted.maxY);
  const spanLon = Math.abs(lonB - lonA) || 120;

  if (spanLon < 110) {
    ctx.font = '600 9.5px Montserrat, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = isDark ? 'rgba(203, 213, 225, 0.55)' : 'rgba(61, 68, 89, 0.58)';
    for (const country of WORLD_COUNTRIES) {
      const rings = country.t === 'Polygon' ? [country.g[0]] : country.g.map((p) => p[0]);
      const ring = rings.filter(Boolean).reduce((best, r) => (r.length > (best?.length || 0) ? r : best), null);
      if (!ring || ring.length < 4) continue;
      let sx = 0, sy = 0;
      for (const pt of ring) { sx += pt[0]; sy += pt[1]; }
      const cLon = sx / ring.length;
      const cLat = sy / ring.length;
      const [wx, wy] = safeProject(cLon, cLat);
      if (wx < fitted.minX || wx > fitted.maxX || wy < fitted.minY || wy > fitted.maxY) continue;
      const [px, py] = tf.toScreen(wx, wy);
      ctx.fillText(country.n, px, py);
    }
  }

  // Major World Cities
  const cityLimit = spanLon > 160 ? 22 : spanLon > 70 ? 48 : SORTED_WORLD_CITIES.length;
  const placedBoxes = [];
  ctx.font = '500 9.5px Montserrat, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  for (let i = 0; i < Math.min(cityLimit, SORTED_WORLD_CITIES.length); i++) {
    const c = SORTED_WORLD_CITIES[i];
    const [wx, wy] = safeProject(c.x, c.y);
    if (wx < fitted.minX || wx > fitted.maxX || wy < fitted.minY || wy > fitted.maxY) continue;
    const [sx, sy] = tf.toScreen(wx, wy);

    ctx.beginPath();
    ctx.arc(sx, sy, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = isDark ? '#06D9FA' : '#4632DA';
    ctx.fill();
    ctx.strokeStyle = isDark ? '#0F172A' : '#FFFFFF';
    ctx.lineWidth = 1;
    ctx.stroke();

    const tw = ctx.measureText(c.n).width;
    const bx0 = sx + 5, by0 = sy - 6, bx1 = bx0 + tw + 6, by1 = sy + 6;
    if (placedBoxes.some((b) => !(bx1 < b[0] || bx0 > b[2] || by1 < b[1] || by0 > b[3]))) continue;
    placedBoxes.push([bx0, by0, bx1, by1]);

    ctx.strokeStyle = isDark ? 'rgba(11, 19, 36, 0.85)' : 'rgba(255, 255, 255, 0.88)';
    ctx.lineWidth = 2.6;
    ctx.strokeText(c.n, sx + 6, sy);
    ctx.fillStyle = isDark ? '#E2E8F0' : '#192E5B';
    ctx.fillText(c.n, sx + 6, sy);
  }
  ctx.restore();
}

// Web Tile + Offline Vector Basemap Rendering
function drawWebBasemap(ctx, rect, fitted, onTileLoad) {
  if (state.basemap === 'none') return;

  const isDark = state.basemap === 'geodemia-dark' || state.basemap === 'carto-dark' || state.theme === 'dark';
  drawOfflineWorldVector(ctx, rect, fitted, isDark);

  if (state.basemap === 'geodemia-light' || state.basemap === 'geodemia-dark') return;

  const urls = {
    osm: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
    'carto-light': (z, x, y) => `https://a.basemaps.cartocdn.com/light_all/${z}/${x}/${y}.png`,
    'carto-dark': (z, x, y) => `https://a.basemaps.cartocdn.com/dark_all/${z}/${x}/${y}.png`,
    'esri-imagery': (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`
  };
  const tmpl = urls[state.basemap];
  if (!tmpl) return;

  const [rawLonMin, rawLatMin] = unprojectCoord(fitted.minX, fitted.minY);
  const [rawLonMax, rawLatMax] = unprojectCoord(fitted.maxX, fitted.maxY);
  const lonMin = Math.max(-179.9, Math.min(179.9, Math.min(rawLonMin, rawLonMax)));
  const lonMax = Math.max(-179.9, Math.min(179.9, Math.max(rawLonMin, rawLonMax)));
  const latMin = Math.max(-85, Math.min(85, Math.min(rawLatMin, rawLatMax)));
  const latMax = Math.max(-85, Math.min(85, Math.max(rawLatMin, rawLatMax)));

  const lonSpan = Math.max(0.001, lonMax - lonMin);
  const zoom = Math.max(1, Math.min(18, Math.round(Math.log2((360 / lonSpan) * (rect.w / 256)))));
  const n = Math.pow(2, zoom);

  const lon2tile = (lon) => Math.floor(((lon + 180) / 360) * n);
  const lat2tile = (lat) => {
    const clamped = Math.max(-85, Math.min(85, lat));
    const rad = (clamped * Math.PI) / 180;
    return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  };
  const tile2lon = (x) => (x / n) * 360 - 180;
  const tile2lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;

  const tx0 = Math.max(0, lon2tile(lonMin));
  const tx1 = Math.min(n - 1, lon2tile(lonMax));
  const ty0 = Math.max(0, lat2tile(latMax));
  const ty1 = Math.min(n - 1, lat2tile(latMin));

  if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 80) return;

  const tf = createTransform(fitted, rect);
  const loadTileImage = (url, entry, useCors) => {
    const img = new Image();
    if (useCors) img.crossOrigin = 'anonymous';
    entry.img = img;
    img.onload = () => {
      entry.ready = true;
      entry.failed = false;
      clearTimeout(tileRedrawTimer);
      tileRedrawTimer = setTimeout(onTileLoad, 50);
    };
    img.onerror = () => {
      if (useCors && !entry.retriedNoCors) {
        entry.retriedNoCors = true;
        loadTileImage(url, entry, false);
      } else {
        entry.failed = true;
      }
    };
    img.src = url;
  };

  for (let tx = tx0; tx <= tx1; tx++) {
    for (let ty = ty0; ty <= ty1; ty++) {
      const url = tmpl(zoom, tx, ty);
      let entry = tileCache.get(url);
      if (!entry) {
        entry = { img: null, ready: false, failed: false, retriedNoCors: false };
        tileCache.set(url, entry);
        loadTileImage(url, entry, true);
      }
      if (entry.ready && entry.img) {
        const pNW = projectCoord(tile2lon(tx), tile2lat(ty));
        const pSE = projectCoord(tile2lon(tx + 1), tile2lat(ty + 1));
        const [sx0, sy0] = tf.toScreen(pNW[0], pNW[1]);
        const [sx1, sy1] = tf.toScreen(pSE[0], pSE[1]);
        ctx.drawImage(entry.img, sx0, sy0, sx1 - sx0 + 0.8, sy1 - sy0 + 0.8);
      }
    }
  }

  // Overlay corrected official Survey of India boundary on top of web tiles
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  const drawOverlayRing = (ring) => {
    for (let i = 0; i < ring.length; i++) {
      const [wx, wy] = safeProject(ring[i][0], ring[i][1]);
      const [sx, sy] = tf.toScreen(wx, wy);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
  };
  ctx.strokeStyle = isDark || state.basemap === 'esri-imagery' ? '#06D9FA' : '#192E5B';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  for (const poly of INDIA_BOUNDARY.g) {
    for (const ring of poly) { drawOverlayRing(ring); ctx.closePath(); }
  }
  ctx.stroke();
  ctx.restore();
}

function drawGraticule(ctx, rect, tf) {
  if (!state.showGrid) return;
  const { fitted } = tf;
  const spanX = fitted.maxX - fitted.minX;
  const rawStep = spanX / 6;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const nice = [1, 2, 5, 10].find((m) => m * mag >= rawStep) * mag;

  ctx.save();
  ctx.strokeStyle = state.theme === 'dark' ? 'rgba(148, 163, 184, 0.18)' : 'rgba(25, 46, 91, 0.12)';
  ctx.fillStyle = state.theme === 'dark' ? 'rgba(203, 213, 225, 0.7)' : 'rgba(61, 68, 89, 0.65)';
  ctx.lineWidth = 1;
  ctx.font = '10px Consolas, monospace';

  const startX = Math.ceil(fitted.minX / nice) * nice;
  for (let x = startX; x <= fitted.maxX; x += nice) {
    const [sx] = tf.toScreen(x, fitted.minY);
    ctx.beginPath();
    ctx.moveTo(sx, rect.y);
    ctx.lineTo(sx, rect.y + rect.h);
    ctx.stroke();
    ctx.fillText(state.crs === 'EPSG:4326' ? `${x.toFixed(2)}°` : `${Math.round(x)}m`, sx + 3, rect.y + 12);
  }

  const startY = Math.ceil(fitted.minY / nice) * nice;
  for (let y = startY; y <= fitted.maxY; y += nice) {
    const [, sy] = tf.toScreen(fitted.minX, y);
    ctx.beginPath();
    ctx.moveTo(rect.x, sy);
    ctx.lineTo(rect.x + rect.w, sy);
    ctx.stroke();
    ctx.fillText(state.crs === 'EPSG:4326' ? `${y.toFixed(2)}°` : `${Math.round(y)}m`, rect.x + 4, sy - 3);
  }
  ctx.restore();
}

// Draw geometry primitives
function traceRing(ctx, ring, tf) {
  for (let i = 0; i < ring.length; i++) {
    const [wx, wy] = projectCoord(ring[i][0], ring[i][1]);
    const [sx, sy] = tf.toScreen(wx, wy);
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  }
}

function drawFeatureGeometry(ctx, feat, tf) {
  const g = feat.geometry;
  if (!g) return;
  if (g.type === 'Polygon') {
    ctx.beginPath();
    g.coordinates.forEach((ring) => traceRing(ctx, ring, tf));
    ctx.closePath();
  } else if (g.type === 'MultiPolygon') {
    ctx.beginPath();
    g.coordinates.forEach((poly) => poly.forEach((ring) => traceRing(ctx, ring, tf)));
  } else if (g.type === 'LineString') {
    ctx.beginPath();
    traceRing(ctx, g.coordinates, tf);
  } else if (g.type === 'MultiLineString') {
    ctx.beginPath();
    g.coordinates.forEach((line) => traceRing(ctx, line, tf));
  }
}

// Render Map Data Frame inside any target rectangle (shared by Data View, Layout View & Exports)
export function renderMapFrame(ctx, rect, ext, onTileLoad, evaluateWhereFn) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();

  const tf = createTransform(ext, rect);
  drawWebBasemap(ctx, rect, tf.fitted, onTileLoad);
  drawGraticule(ctx, rect, tf);

  if (!state.paused) {
    const labelBoxes = [];
    const swipeTargetId = state.swipe.enabled ? (state.swipe.layerId || state.layers.find((x) => x.visible)?.id) : null;
    // Draw layers bottom-to-top (ArcMap TOC order: index 0 is topmost!)
    for (let li = state.layers.length - 1; li >= 0; li--) {
      const layer = state.layers[li];
      if (!layer.visible) continue;

      const isSwiped = swipeTargetId && layer.id === swipeTargetId;
      if (isSwiped) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(rect.x, rect.y, rect.w * state.swipe.x, rect.h);
        ctx.clip();
      }

      if (layer.kind === 'raster') {
        const rCanvas = getRasterCanvas(layer);
        const [minX, minY, maxX, maxY] = layer.raster.bounds;
        const pNW = projectCoord(minX, maxY);
        const pSE = projectCoord(maxX, minY);
        const [sx0, sy0] = tf.toScreen(pNW[0], pNW[1]);
        const [sx1, sy1] = tf.toScreen(pSE[0], pSE[1]);
        ctx.save();
        ctx.globalAlpha = layer.symbology.opacity ?? 0.8;
        ctx.drawImage(rCanvas, sx0, sy0, sx1 - sx0, sy1 - sy0);
        ctx.restore();
        if (isSwiped) ctx.restore();
        continue;
      }

      // Vector layer
      const sym = layer.symbology;
      const feats = layer.data.features;

      // Heatmap / Kernel Density rendering for Point layers
      if (sym.mode === 'heatmap' && layer.geomType === 'point') {
        ctx.save();
        for (const feat of feats) {
          if (feat.geometry?.type !== 'Point') continue;
          const [wx, wy] = projectCoord(feat.geometry.coordinates[0], feat.geometry.coordinates[1]);
          const [sx, sy] = tf.toScreen(wx, wy);
          const rad = (sym.pointSize || 6) * 6;
          const rg = ctx.createRadialGradient(sx, sy, 2, sx, sy, rad);
          rg.addColorStop(0, 'rgba(217, 83, 79, 0.75)');
          rg.addColorStop(0.45, 'rgba(6, 217, 250, 0.45)');
          rg.addColorStop(1, 'rgba(70, 50, 218, 0)');
          ctx.fillStyle = rg;
          ctx.beginPath();
          ctx.arc(sx, sy, rad, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
        if (isSwiped) ctx.restore();
        continue;
      }

      ctx.save();
      if (sym.lineDash === 'dash') ctx.setLineDash([7, 5]);
      else if (sym.lineDash === 'dot') ctx.setLineDash([2, 4]);

      for (const feat of feats) {
        if (layer.definitionQuery && evaluateWhereFn && !evaluateWhereFn(feat.properties, layer.definitionQuery)) {
          continue;
        }
        const g = feat.geometry;
        if (!g) continue;
        const color = getFeatureColor(layer, feat);
        const isSel = layer.selectedUids?.has(feat._uid);

        if (g.type === 'Point' || g.type === 'MultiPoint') {
          const pts = g.type === 'Point' ? [g.coordinates] : g.coordinates;
          for (const pt of pts) {
            const [wx, wy] = projectCoord(pt[0], pt[1]);
            const [sx, sy] = tf.toScreen(wx, wy);
            const r = sym.pointSize || 6;
            if (isSel) {
              ctx.beginPath();
              ctx.arc(sx, sy, r + 4, 0, Math.PI * 2);
              ctx.fillStyle = 'rgba(6, 217, 250, 0.38)';
              ctx.fill();
              ctx.strokeStyle = '#06D9FA';
              ctx.lineWidth = 2;
              ctx.stroke();
            }
            ctx.beginPath();
            ctx.arc(sx, sy, r, 0, Math.PI * 2);
            ctx.globalAlpha = sym.opacity ?? 0.9;
            ctx.fillStyle = color;
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
        } else if (g.type.includes('Polygon')) {
          drawFeatureGeometry(ctx, feat, tf);
          ctx.globalAlpha = sym.opacity ?? 0.55;
          ctx.fillStyle = color;
          ctx.fill('evenodd');
          ctx.globalAlpha = 1;
          ctx.strokeStyle = isSel ? '#06D9FA' : (sym.strokeColor || '#192E5B');
          ctx.lineWidth = isSel ? (sym.strokeWidth || 1.3) + 2 : (sym.strokeWidth || 1.3);
          ctx.stroke();
        } else if (g.type.includes('Line')) {
          drawFeatureGeometry(ctx, feat, tf);
          if (isSel) {
            ctx.strokeStyle = '#06D9FA';
            ctx.lineWidth = (sym.strokeWidth || 2.4) + 4;
            ctx.stroke();
          }
          ctx.globalAlpha = sym.opacity ?? 0.95;
          ctx.strokeStyle = color;
          ctx.lineWidth = sym.strokeWidth || 2.4;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
      ctx.restore();

      // Vector Labels
      if (layer.labeling?.enabled && layer.labeling.field) {
        ctx.save();
        const fs = layer.labeling.fontSize || 11;
        ctx.font = `600 ${fs}px Montserrat, "Segoe UI", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const feat of feats) {
          if (layer.definitionQuery && evaluateWhereFn && !evaluateWhereFn(feat.properties, layer.definitionQuery)) continue;
          const txt = feat.properties?.[layer.labeling.field];
          if (txt === null || txt === undefined || txt === '') continue;
          let cx, cy;
          try {
            const c = window.turf.centroid(feat).geometry.coordinates;
            const p = projectCoord(c[0], c[1]);
            [cx, cy] = tf.toScreen(p[0], p[1]);
          } catch { continue; }
          if (layer.geomType === 'point') cy -= (sym.pointSize || 6) + 9;
          const labelStr = String(txt);
          const w = ctx.measureText(labelStr).width + 12;
          const box = { x: cx - w / 2, y: cy - (fs + 8) / 2, w, h: fs + 8 };
          const overlaps = labelBoxes.some((b) => !(box.x + box.w < b.x || box.x > b.x + b.w || box.y + box.h < b.y || box.y > b.y + b.h));
          if (overlaps) continue;
          labelBoxes.push(box);
          if (layer.labeling.halo) {
            ctx.strokeStyle = state.theme === 'dark' ? '#141824' : '#FFFFFF';
            ctx.lineWidth = 3;
            ctx.strokeText(labelStr, cx, cy);
          }
          ctx.fillStyle = state.theme === 'dark' ? '#F8FAFC' : (layer.labeling.color || '#192E5B');
          ctx.fillText(labelStr, cx, cy);
        }
        ctx.restore();
      }
      if (isSwiped) ctx.restore();
    }
  }

  // Draw Swipe divider if enabled
  if (state.swipe.enabled) {
    const sx = rect.x + rect.w * state.swipe.x;
    ctx.save();
    ctx.strokeStyle = '#06D9FA';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(sx, rect.y);
    ctx.lineTo(sx, rect.y + rect.h);
    ctx.stroke();
    ctx.fillStyle = '#192E5B';
    ctx.beginPath();
    ctx.arc(sx, rect.y + rect.h / 2, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#06D9FA';
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('◄►', sx, rect.y + rect.h / 2);
    ctx.restore();
  }

  // Draw Toolbar Graphics
  for (const gr of state.graphics) {
    ctx.save();
    ctx.strokeStyle = gr.stroke || '#4632DA';
    ctx.fillStyle = gr.fill || 'rgba(70, 50, 218, 0.22)';
    ctx.lineWidth = 2;
    if (gr.kind === 'point') {
      const [wx, wy] = projectCoord(gr.coords[0], gr.coords[1]);
      const [sx, sy] = tf.toScreen(wx, wy);
      ctx.beginPath();
      ctx.arc(sx, sy, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#06D9FA';
      ctx.fill();
      ctx.stroke();
    } else if (gr.kind === 'text') {
      const [wx, wy] = projectCoord(gr.coords[0], gr.coords[1]);
      const [sx, sy] = tf.toScreen(wx, wy);
      ctx.font = '700 13px "Varela Round", sans-serif';
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 3;
      ctx.strokeText(gr.text, sx, sy);
      ctx.fillStyle = '#192E5B';
      ctx.fillText(gr.text, sx, sy);
    } else if (gr.kind === 'line') {
      ctx.beginPath();
      traceRing(ctx, gr.coords, tf);
      ctx.stroke();
    } else if (gr.kind === 'polygon') {
      ctx.beginPath();
      traceRing(ctx, gr.coords, tf);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // Flash feature highlight
  if (state.flashFeature && Date.now() < state.flashFeature.until) {
    ctx.save();
    const f = state.flashFeature.feature;
    ctx.strokeStyle = '#FF2E93';
    ctx.fillStyle = 'rgba(255, 46, 147, 0.35)';
    ctx.lineWidth = 4;
    if (f.geometry.type === 'Point') {
      const [wx, wy] = projectCoord(f.geometry.coordinates[0], f.geometry.coordinates[1]);
      const [sx, sy] = tf.toScreen(wx, wy);
      ctx.beginPath();
      ctx.arc(sx, sy, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      drawFeatureGeometry(ctx, f, tf);
      if (f.geometry.type.includes('Polygon')) ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // Editing vertex handles on selected features
  if (state.editing.active && state.activeTool === 'edit-move') {
    ctx.save();
    for (const l of state.layers) {
      if (l.kind !== 'vector' || !l.selectedUids?.size) continue;
      for (const f of l.data.features) {
        if (!l.selectedUids.has(f._uid)) continue;
        const coords = window.turf.coordAll(f);
        coords.forEach((c) => {
          const [wx, wy] = projectCoord(c[0], c[1]);
          const [sx, sy] = tf.toScreen(wx, wy);
          ctx.fillStyle = '#7EAC63';
          ctx.strokeStyle = '#192E5B';
          ctx.lineWidth = 1.4;
          ctx.fillRect(sx - 3.5, sy - 3.5, 7, 7);
          ctx.strokeRect(sx - 3.5, sy - 3.5, 7, 7);
        });
      }
    }
    ctx.restore();
  }

  ctx.restore();
  return tf;
}

// Render Layout View (Paper Page + Rulers + Data Frame + Legend + North Arrow + Scale Bar + Title)
export function renderLayoutView(ctx, width, height, onTileLoad, evaluateWhereFn) {
  ctx.save();
  ctx.fillStyle = state.theme === 'dark' ? '#1E2436' : '#CBD5E1';
  ctx.fillRect(0, 0, width, height);

  const isLand = state.pageSetup.orientation === 'landscape';
  const ratios = { A4: [297, 210], Letter: [279.4, 215.9], A3: [420, 297] };
  const [rw, rh] = ratios[state.pageSetup.size] || ratios.A4;
  const pageAspect = isLand ? rw / rh : rh / rw;

  const pad = 44;
  let pageW = (width - pad * 2) * state.layoutZoom;
  let pageH = pageW / pageAspect;
  if (pageH > (height - pad * 2) * state.layoutZoom) {
    pageH = (height - pad * 2) * state.layoutZoom;
    pageW = pageH * pageAspect;
  }

  const pageX = (width - pageW) / 2 + state.layoutPan.x;
  const pageY = (height - pageH) / 2 + state.layoutPan.y;

  // Paper drop shadow & sheet
  ctx.shadowColor = 'rgba(15, 23, 42, 0.28)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 5;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(pageX, pageY, pageW, pageH);
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 1;
  ctx.strokeRect(pageX, pageY, pageW, pageH);

  const pageRect = { x: pageX, y: pageY, w: pageW, h: pageH };

  for (const el of state.layoutElements) {
    const ex = pageX + el.x * pageW;
    const ey = pageY + el.y * pageH;
    const ew = el.w * pageW;
    const eh = el.h * pageH;
    const elRect = { x: ex, y: ey, w: ew, h: eh };

    if (el.type === 'dataframe') {
      renderMapFrame(ctx, elRect, state.extent, onTileLoad, evaluateWhereFn);
      ctx.strokeStyle = '#192E5B';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(ex, ey, ew, eh);
    } else if (el.type === 'neatline') {
      ctx.strokeStyle = '#192E5B';
      ctx.lineWidth = 2;
      ctx.strokeRect(ex, ey, ew, eh);
      ctx.strokeStyle = '#4632DA';
      ctx.lineWidth = 0.7;
      ctx.strokeRect(ex + 4, ey + 4, ew - 8, eh - 8);
    } else if (el.type === 'title') {
      ctx.fillStyle = '#192E5B';
      ctx.font = `700 ${Math.max(12, Math.round((el.fontSize || 20) * (pageW / 900)))}px "Varela Round", "Segoe UI", sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(el.text || 'Geodemia GIS Map', ex + 6, ey + eh / 2);
      // Gradient underline
      const g = ctx.createLinearGradient(ex, ey, ex + ew * 0.45, ey);
      g.addColorStop(0, '#4632DA');
      g.addColorStop(1, '#06D9FA');
      ctx.fillStyle = g;
      ctx.fillRect(ex + 6, ey + eh - 4, Math.min(ew - 12, 240), 3);
    } else if (el.type === 'text') {
      ctx.fillStyle = '#353535';
      ctx.font = `500 ${Math.max(10, Math.round(12 * (pageW / 900)))}px Montserrat, sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(el.text || 'Text', ex + 4, ey + 4);
    } else if (el.type === 'legend') {
      ctx.fillStyle = '#F9FAFB';
      ctx.fillRect(ex, ey, ew, eh);
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1;
      ctx.strokeRect(ex, ey, ew, eh);

      ctx.fillStyle = '#192E5B';
      ctx.font = `700 ${Math.max(10, Math.round(12 * (pageW / 900)))}px Montserrat, sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('LEGEND', ex + 10, ey + 8);

      let curY = ey + 28;
      for (const layer of state.layers) {
        if (!layer.visible || curY > ey + eh - 18) continue;
        if (layer.kind === 'raster') {
          const grad = ctx.createLinearGradient(ex + 10, 0, ex + 34, 0);
          grad.addColorStop(0, '#2E7D32');
          grad.addColorStop(0.5, '#DCE775');
          grad.addColorStop(1, '#8D6E63');
          ctx.fillStyle = grad;
          ctx.fillRect(ex + 10, curY + 2, 20, 10);
        } else if (layer.geomType === 'point') {
          ctx.beginPath();
          ctx.arc(ex + 20, curY + 7, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = layer.symbology.fillColor;
          ctx.fill();
        } else if (layer.geomType === 'line') {
          ctx.strokeStyle = layer.symbology.fillColor;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(ex + 10, curY + 7);
          ctx.lineTo(ex + 30, curY + 7);
          ctx.stroke();
        } else {
          ctx.fillStyle = layer.symbology.fillColor;
          ctx.globalAlpha = 0.7;
          ctx.fillRect(ex + 10, curY + 2, 20, 10);
          ctx.globalAlpha = 1;
          ctx.strokeStyle = '#192E5B';
          ctx.strokeRect(ex + 10, curY + 2, 20, 10);
        }
        ctx.fillStyle = '#353535';
        ctx.font = `500 ${Math.max(9, Math.round(10.5 * (pageW / 900)))}px Montserrat, sans-serif`;
        ctx.fillText(layer.name.slice(0, 22), ex + 36, curY + 1);
        curY += 20;
      }
    } else if (el.type === 'north') {
      const cx = ex + ew / 2;
      const cy = ey + eh / 2;
      const r = Math.min(ew, eh) * 0.36;
      ctx.save();
      ctx.fillStyle = '#192E5B';
      ctx.font = `700 ${Math.max(10, Math.round(12 * (pageW / 900)))}px Montserrat, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('N', cx, ey + 10);
      // Left dark half, right cyan half
      ctx.beginPath();
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx - r * 0.42, cy + r * 0.8);
      ctx.lineTo(cx, cy + r * 0.42);
      ctx.closePath();
      ctx.fillStyle = '#192E5B';
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r * 0.42, cy + r * 0.8);
      ctx.lineTo(cx, cy + r * 0.42);
      ctx.closePath();
      ctx.fillStyle = '#06D9FA';
      ctx.fill();
      ctx.restore();
    } else if (el.type === 'scalebar') {
      const df = state.layoutElements.find((e) => e.type === 'dataframe');
      const dfW = df ? df.w * pageW : pageW * 0.65;
      const scale = computeMapScale(state.extent, dfW);
      const kmPerPx = (scale * 0.0254) / 96 / 1000;
      const barPx = ew * 0.82;
      const rawKm = barPx * kmPerPx;
      const niceKm = Math.max(0.5, Math.round(rawKm * 2) / 2);

      const bx = ex + 8;
      const by = ey + eh * 0.45;
      const segW = barPx / 4;
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = i % 2 === 0 ? '#192E5B' : '#FFFFFF';
        ctx.fillRect(bx + i * segW, by, segW, 7);
        ctx.strokeStyle = '#192E5B';
        ctx.strokeRect(bx + i * segW, by, segW, 7);
      }
      ctx.fillStyle = '#353535';
      ctx.font = `600 ${Math.max(7.5, Math.round(8.5 * (pageW / 900)))}px Montserrat, sans-serif`;
      const fmtKm = (v) => (v >= 100 ? Math.round(v).toLocaleString() : v.toFixed(1));
      ctx.textAlign = 'left';
      ctx.fillText('0', bx, by + 16);
      ctx.textAlign = 'right';
      ctx.fillText(`${fmtKm(niceKm)} km`, bx + barPx, by + 16);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#4632DA';
      ctx.fillText(`Scale 1 : ${scale.toLocaleString()}`, bx, by - 12);
    }

    if (state.selectedLayoutElId === el.id) {
      ctx.strokeStyle = '#06D9FA';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(ex - 2, ey - 2, ew + 4, eh + 4);
      ctx.setLineDash([]);
      // 8-point ArcMap-style resize handles
      const pts = [
        [ex - 2, ey - 2], [ex + ew / 2, ey - 2], [ex + ew + 2, ey - 2],
        [ex - 2, ey + eh / 2], [ex + ew + 2, ey + eh / 2],
        [ex - 2, ey + eh + 2], [ex + ew / 2, ey + eh + 2], [ex + ew + 2, ey + eh + 2]
      ];
      pts.forEach(([hx, hy]) => {
        ctx.fillStyle = '#06D9FA';
        ctx.strokeStyle = '#192E5B';
        ctx.lineWidth = 1;
        ctx.fillRect(hx - 3.5, hy - 3.5, 7, 7);
        ctx.strokeRect(hx - 3.5, hy - 3.5, 7, 7);
      });
    }
  }

  // ArcMap Layout View Top & Left Rulers (cm)
  const rSize = 18;
  ctx.fillStyle = state.theme === 'dark' ? '#1B2131' : '#F1F5F9';
  ctx.fillRect(0, 0, width, rSize);
  ctx.fillRect(0, 0, rSize, height);
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, rSize); ctx.lineTo(width, rSize);
  ctx.moveTo(rSize, 0); ctx.lineTo(rSize, height);
  ctx.stroke();

  const cmWidth = (isLand ? rw : rh) / 10;
  const cmHeight = (isLand ? rh : rw) / 10;
  ctx.fillStyle = state.theme === 'dark' ? '#CBD5E1' : '#475569';
  ctx.font = '9px Consolas, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  for (let cm = 0; cm <= Math.ceil(cmWidth); cm += 2) {
    const rx = pageX + (cm / cmWidth) * pageW;
    if (rx >= rSize && rx <= width) {
      ctx.beginPath(); ctx.moveTo(rx, rSize - 6); ctx.lineTo(rx, rSize); ctx.stroke();
      ctx.fillText(String(cm), rx + 2, 2);
    }
  }
  for (let cm = 0; cm <= Math.ceil(cmHeight); cm += 2) {
    const ry = pageY + (cm / cmHeight) * pageH;
    if (ry >= rSize && ry <= height) {
      ctx.beginPath(); ctx.moveTo(rSize - 6, ry); ctx.lineTo(rSize, ry); ctx.stroke();
      ctx.fillText(String(cm), 2, ry + 2);
    }
  }

  ctx.restore();
  return pageRect;
}

export function renderMagnifierWindow(magCanvas, centerWorld, evaluateWhereFn) {
  if (!magCanvas || !centerWorld) return;
  const ctx = magCanvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = magCanvas.clientWidth;
  const h = magCanvas.clientHeight;
  if (!w || !h) return;
  magCanvas.width = w * dpr;
  magCanvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const spanX = (state.extent.maxX - state.extent.minX) * 0.12;
  const spanY = (state.extent.maxY - state.extent.minY) * 0.12;
  const magExt = {
    minX: centerWorld[0] - spanX,
    maxX: centerWorld[0] + spanX,
    minY: centerWorld[1] - spanY,
    maxY: centerWorld[1] + spanY
  };
  renderMapFrame(ctx, { x: 0, y: 0, w, h }, magExt, () => {}, evaluateWhereFn);
  // Crosshair
  ctx.strokeStyle = '#4632DA';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(w / 2 - 10, h / 2); ctx.lineTo(w / 2 + 10, h / 2);
  ctx.moveTo(w / 2, h / 2 - 10); ctx.lineTo(w / 2, h / 2 + 10);
  ctx.stroke();
}

export function renderOverviewMap(overviewCanvas) {
  if (!overviewCanvas) return;
  const ctx = overviewCanvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = overviewCanvas.clientWidth;
  const h = overviewCanvas.clientHeight;
  if (!w || !h) return;
  overviewCanvas.width = w * dpr;
  overviewCanvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = '#EEF2F8';
  ctx.fillRect(0, 0, w, h);

  const full = getFullDataExtent();
  const tf = createTransform(full, { x: 4, y: 4, w: w - 8, h: h - 8 });

  for (let i = state.layers.length - 1; i >= 0; i--) {
    const l = state.layers[i];
    if (!l.visible || l.kind !== 'vector') continue;
    ctx.strokeStyle = l.symbology.fillColor;
    ctx.fillStyle = l.symbology.fillColor;
    ctx.globalAlpha = 0.5;
    for (const f of l.data.features) {
      if (f.geometry?.type === 'Point') {
        const [wx, wy] = projectCoord(f.geometry.coordinates[0], f.geometry.coordinates[1]);
        const [sx, sy] = tf.toScreen(wx, wy);
        ctx.fillRect(sx - 1.5, sy - 1.5, 3, 3);
      } else {
        drawFeatureGeometry(ctx, f, tf);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  // Current viewport rectangle
  const [x0, y0] = tf.toScreen(state.extent.minX, state.extent.maxY);
  const [x1, y1] = tf.toScreen(state.extent.maxX, state.extent.minY);
  ctx.strokeStyle = '#4632DA';
  ctx.fillStyle = 'rgba(6, 217, 250, 0.22)';
  ctx.lineWidth = 1.8;
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
}

export function getFullDataExtent() {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const l of state.layers) {
    if (l.kind === 'raster') {
      const [b0, b1, b2, b3] = l.raster.bounds;
      const p1 = projectCoord(b0, b1);
      const p2 = projectCoord(b2, b3);
      minX = Math.min(minX, p1[0], p2[0]);
      minY = Math.min(minY, p1[1], p2[1]);
      maxX = Math.max(maxX, p1[0], p2[0]);
      maxY = Math.max(maxY, p1[1], p2[1]);
    } else if (l.kind === 'vector' && l.data.features.length) {
      try {
        const [b0, b1, b2, b3] = window.turf.bbox(l.data);
        const p1 = projectCoord(b0, b1);
        const p2 = projectCoord(b2, b3);
        minX = Math.min(minX, p1[0], p2[0]);
        minY = Math.min(minY, p1[1], p2[1]);
        maxX = Math.max(maxX, p1[0], p2[0]);
        maxY = Math.max(maxY, p1[1], p2[1]);
      } catch {}
    }
  }
  if (!Number.isFinite(minX)) {
    const p1 = projectCoord(-65, -32);
    const p2 = projectCoord(135, 65);
    return { minX: Math.min(p1[0], p2[0]), minY: Math.min(p1[1], p2[1]), maxX: Math.max(p1[0], p2[0]), maxY: Math.max(p1[1], p2[1]) };
  }
  const padX = (maxX - minX) * 0.08 || 0.05;
  const padY = (maxY - minY) * 0.08 || 0.05;
  return { minX: minX - padX, minY: minY - padY, maxX: maxX + padX, maxY: maxY + padY };
}

export function exportMapToSVG(width = 1200, height = 800, evaluateWhereFn) {
  const tf = createTransform(state.extent, { x: 0, y: 0, w: width, h: height });
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`];
  parts.push(`<rect width="${width}" height="${height}" fill="#F4F7FC"/>`);

  const ringToPath = (ring) =>
    ring.map((c, i) => {
      const [wx, wy] = projectCoord(c[0], c[1]);
      const [sx, sy] = tf.toScreen(wx, wy);
      return `${i === 0 ? 'M' : 'L'}${sx.toFixed(1)},${sy.toFixed(1)}`;
    }).join(' ');

  for (let li = state.layers.length - 1; li >= 0; li--) {
    const l = state.layers[li];
    if (!l.visible || l.kind !== 'vector') continue;
    parts.push(`<g id="${l.name.replace(/"/g, '')}" opacity="${l.symbology.opacity ?? 0.9}">`);
    for (const f of l.data.features) {
      if (l.definitionQuery && evaluateWhereFn && !evaluateWhereFn(f.properties, l.definitionQuery)) continue;
      const color = getFeatureColor(l, f);
      const g = f.geometry;
      if (!g) continue;
      if (g.type === 'Point') {
        const [wx, wy] = projectCoord(g.coordinates[0], g.coordinates[1]);
        const [sx, sy] = tf.toScreen(wx, wy);
        parts.push(`<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="${l.symbology.pointSize || 6}" fill="${color}" stroke="#fff" stroke-width="1.5"/>`);
      } else if (g.type === 'LineString') {
        parts.push(`<path d="${ringToPath(g.coordinates)}" fill="none" stroke="${color}" stroke-width="${l.symbology.strokeWidth || 2}"/>`);
      } else if (g.type === 'MultiLineString') {
        const d = g.coordinates.map(ringToPath).join(' ');
        parts.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${l.symbology.strokeWidth || 2}"/>`);
      } else if (g.type === 'Polygon') {
        const d = g.coordinates.map((r) => ringToPath(r) + ' Z').join(' ');
        parts.push(`<path d="${d}" fill="${color}" stroke="${l.symbology.strokeColor || '#192E5B'}" stroke-width="${l.symbology.strokeWidth || 1.2}"/>`);
      } else if (g.type === 'MultiPolygon') {
        const d = g.coordinates.flatMap((p) => p.map((r) => ringToPath(r) + ' Z')).join(' ');
        parts.push(`<path d="${d}" fill="${color}" stroke="${l.symbology.strokeColor || '#192E5B'}" stroke-width="${l.symbology.strokeWidth || 1.2}"/>`);
      }
    }
    parts.push('</g>');
  }
  parts.push('</svg>');
  return parts.join('\n');
}

// Clean-Room 3D Scene Renderer (Global 3D Globe OR Local Terrain + Extruded Vector Features)
export function render3DScene(ctx, width, height) {
  ctx.save();
  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, '#090F1F');
  bgGrad.addColorStop(0.6, '#15223F');
  bgGrad.addColorStop(1, state.scene3d.mode === 'globe' ? '#0C1428' : (state.theme === 'dark' ? '#1E293B' : '#CBD5E1'));
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  const demLayer = state.layers.find((l) => l.kind === 'raster' && l.visible) || state.layers.find((l) => l.kind === 'raster');
  const { yaw, pitch, zoom, exaggeration, mode, extrudeField } = state.scene3d;

  if (mode === 'globe') {
    // True 3D Spherical Globe Mode with Natural Earth Continents, Countries & Cities
    const cx = width / 2;
    const cy = height / 2;
    const R = Math.min(width, height) * 0.36 * zoom;
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch), sinP = Math.sin(pitch);

    const projectSphere = (lonDeg, latDeg, alt = 0) => {
      const lam = (lonDeg * Math.PI) / 180;
      const phi = (latDeg * Math.PI) / 180;
      const r = R * (1 + alt);
      const x0 = r * Math.cos(phi) * Math.sin(lam);
      const y0 = r * Math.sin(phi);
      const z0 = r * Math.cos(phi) * Math.cos(lam);
      const x1 = x0 * cosY - z0 * sinY;
      const z1 = x0 * sinY + z0 * cosY;
      const y2 = y0 * cosP - z1 * sinP;
      const z2 = y0 * sinP + z1 * cosP;
      return { sx: cx + x1, sy: cy - y2, z: z2 };
    };

    const isNightGlobe = state.basemap === 'geodemia-dark' || state.basemap === 'carto-dark' || state.theme === 'dark';

    // Atmosphere & Ocean Sphere
    const atm = ctx.createRadialGradient(cx - R * 0.28, cy - R * 0.28, R * 0.15, cx, cy, R * 1.15);
    atm.addColorStop(0, isNightGlobe ? '#1A3462' : '#2C6CA8');
    atm.addColorStop(0.84, isNightGlobe ? '#0E1C38' : '#163566');
    atm.addColorStop(0.88, 'rgba(6, 217, 250, 0.5)');
    atm.addColorStop(1, 'rgba(6, 217, 250, 0)');
    ctx.fillStyle = atm;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.15, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();

    // Base World Continents & Countries on 3D Globe
    ctx.fillStyle = isNightGlobe ? '#1F314D' : '#6F9F6E';
    ctx.strokeStyle = isNightGlobe ? 'rgba(6, 217, 250, 0.48)' : 'rgba(235, 244, 226, 0.55)';
    ctx.lineWidth = 0.8;

    const projectGlobeRings = (rings) => {
      for (const ring of rings) {
        let frontPts = 0;
        const projected = ring.map((c) => {
          const p = projectSphere(c[0], c[1], 0.002);
          if (p.z > 0) frontPts++;
          return p;
        });
        if (!frontPts) continue;

        ctx.beginPath();
        let started = false;
        for (const p of projected) {
          if (p.z > -R * 0.18) {
            if (!started) { ctx.moveTo(p.sx, p.sy); started = true; }
            else ctx.lineTo(p.sx, p.sy);
          } else {
            started = false;
          }
        }
        if (started) {
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      }
    };

    for (const country of WORLD_COUNTRIES) {
      if (country.t === 'Polygon') projectGlobeRings(country.g);
      else if (country.t === 'MultiPolygon') {
        for (const poly of country.g) projectGlobeRings(poly);
      }
    }

    // Crisp Survey of India States & Corrected Outer Boundary on 3D Globe
    ctx.strokeStyle = isNightGlobe ? 'rgba(6, 217, 250, 0.24)' : 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = 0.55;
    for (const st of INDIA_STATES) {
      const rings = st.t === 'Polygon' ? st.g : st.g.flat();
      for (const ring of rings) {
        let frontPts = 0;
        const projected = ring.map((c) => {
          const p = projectSphere(c[0], c[1], 0.0025);
          if (p.z > 0) frontPts++;
          return p;
        });
        if (!frontPts) continue;
        ctx.beginPath();
        let started = false;
        for (const p of projected) {
          if (p.z > -R * 0.1) {
            if (!started) { ctx.moveTo(p.sx, p.sy); started = true; }
            else ctx.lineTo(p.sx, p.sy);
          } else started = false;
        }
        if (started) ctx.stroke();
      }
    }

    ctx.strokeStyle = isNightGlobe ? '#06D9FA' : '#F8FAFC';
    ctx.lineWidth = 1.3;
    for (const poly of INDIA_BOUNDARY.g) {
      for (const ring of poly) {
        let frontPts = 0;
        const projected = ring.map((c) => {
          const p = projectSphere(c[0], c[1], 0.003);
          if (p.z > 0) frontPts++;
          return p;
        });
        if (!frontPts) continue;
        ctx.beginPath();
        let started = false;
        for (const p of projected) {
          if (p.z > -R * 0.1) {
            if (!started) { ctx.moveTo(p.sx, p.sy); started = true; }
            else ctx.lineTo(p.sx, p.sy);
          } else started = false;
        }
        if (started) { ctx.closePath(); ctx.stroke(); }
      }
    }

    // Graticule meridians & parallels
    ctx.strokeStyle = 'rgba(6, 217, 250, 0.22)';
    ctx.lineWidth = 0.7;
    for (let lon = -180; lon < 180; lon += 30) {
      ctx.beginPath();
      let started = false;
      for (let lat = -85; lat <= 85; lat += 5) {
        const p = projectSphere(lon, lat);
        if (p.z > 0) {
          if (!started) { ctx.moveTo(p.sx, p.sy); started = true; }
          else ctx.lineTo(p.sx, p.sy);
        } else started = false;
      }
      ctx.stroke();
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      ctx.strokeStyle = lat === 0 ? 'rgba(6, 217, 250, 0.5)' : 'rgba(6, 217, 250, 0.22)';
      ctx.beginPath();
      let started = false;
      for (let lon = -180; lon <= 180; lon += 5) {
        const p = projectSphere(lon, lat);
        if (p.z > 0) {
          if (!started) { ctx.moveTo(p.sx, p.sy); started = true; }
          else ctx.lineTo(p.sx, p.sy);
        } else started = false;
      }
      ctx.stroke();
    }

    // Major Cities on Front Hemisphere
    ctx.font = '500 9px Montserrat, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const globeLabels = [];
    for (let i = 0; i < Math.min(45, SORTED_WORLD_CITIES.length); i++) {
      const city = SORTED_WORLD_CITIES[i];
      const p = projectSphere(city.x, city.y, 0.005);
      if (p.z <= R * 0.22) continue;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, 2.3, 0, Math.PI * 2);
      ctx.fillStyle = '#06D9FA';
      ctx.fill();
      const tw = ctx.measureText(city.n).width;
      const box = [p.sx + 4, p.sy - 5, p.sx + tw + 8, p.sy + 5];
      if (!globeLabels.some((b) => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) {
        globeLabels.push(box);
        ctx.fillStyle = 'rgba(255,255,255,0.88)';
        ctx.fillText(city.n, p.sx + 5, p.sy);
      }
    }

    // Subtle 3D specular shading & terminator shadow on globe
    const limb = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.3, R * 0.35, cx, cy, R);
    limb.addColorStop(0, 'rgba(255,255,255,0.06)');
    limb.addColorStop(0.75, 'rgba(0,0,0,0)');
    limb.addColorStop(1, 'rgba(4, 10, 24, 0.55)');
    ctx.fillStyle = limb;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    // User Vector layers projected onto 3D Globe
    for (let li = state.layers.length - 1; li >= 0; li--) {
      const layer = state.layers[li];
      if (!layer.visible || layer.kind !== 'vector') continue;
      for (const feat of layer.data.features) {
        const color = getFeatureColor(layer, feat);
        const g = feat.geometry;
        if (!g) continue;
        if (g.type === 'Point') {
          const p = projectSphere(g.coordinates[0], g.coordinates[1], 0.008);
          if (p.z > 0) {
            ctx.beginPath();
            ctx.arc(p.sx, p.sy, 4.5, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill();
            ctx.strokeStyle = '#fff';
            ctx.stroke();
          }
        } else if (g.type.includes('Polygon') || g.type.includes('Line')) {
          const rings = g.type === 'Polygon' ? [g.coordinates[0]]
            : g.type === 'MultiPolygon' ? g.coordinates.map((p) => p[0])
            : g.type === 'LineString' ? [g.coordinates] : g.coordinates;
          rings.forEach((ring) => {
            ctx.beginPath();
            let any = false;
            ring.forEach((c) => {
              const p = projectSphere(c[0], c[1], 0.008);
              if (p.z > -R * 0.1) {
                if (!any) { ctx.moveTo(p.sx, p.sy); any = true; }
                else ctx.lineTo(p.sx, p.sy);
              }
            });
            if (any) {
              if (g.type.includes('Polygon')) {
                ctx.fillStyle = color;
                ctx.globalAlpha = 0.55;
                ctx.fill();
                ctx.globalAlpha = 1;
              }
              ctx.strokeStyle = g.type.includes('Line') ? color : '#06D9FA';
              ctx.lineWidth = 1.6;
              ctx.stroke();
            }
          });
        }
      }
    }

    ctx.restore();
    ctx.save();
    ctx.fillStyle = 'rgba(25, 46, 91, 0.85)';
    ctx.fillRect(14, 14, 330, 30);
    ctx.strokeStyle = '#06D9FA';
    ctx.strokeRect(14, 14, 330, 30);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '600 11px Montserrat, sans-serif';
    ctx.fillText('3D Global Scene  |  Drag: Rotate Globe  |  Wheel: Zoom', 24, 33);
    ctx.restore();
    return;
  }

  const full = getFullDataExtent();
  const bounds = demLayer ? demLayer.raster.bounds : [full.minX, full.minY, full.maxX, full.maxY];
  const [bMinX, bMinY, bMaxX, bMaxY] = bounds;
  const minZ = demLayer ? demLayer.raster.minVal : 0;
  const maxZ = demLayer ? demLayer.raster.maxVal : 100;
  const zSpan = maxZ - minZ || 1;

  const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
  const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
  const scale = Math.min(width, height) * 0.48 * zoom;
  const cx = width / 2;
  const cy = height * 0.54;

  const sampleElev = (lon, lat) => {
    if (!demLayer) return 0;
    const r = demLayer.raster;
    const u = Math.max(0, Math.min(1, (lon - bMinX) / (bMaxX - bMinX || 1)));
    const v = Math.max(0, Math.min(1, (bMaxY - lat) / (bMaxY - bMinY || 1)));
    const col = Math.min(r.cols - 1, Math.floor(u * (r.cols - 1)));
    const row = Math.min(r.rows - 1, Math.floor(v * (r.rows - 1)));
    return ((r.data[row][col] - minZ) / zSpan) * 0.28 * exaggeration;
  };

  const project3D = (lon, lat, extraZ = 0) => {
    const nx = ((lon - bMinX) / (bMaxX - bMinX || 1) - 0.5) * 1.8;
    const ny = ((lat - bMinY) / (bMaxY - bMinY || 1) - 0.5) * 1.4;
    const nz = sampleElev(lon, lat) + extraZ;

    const rx = nx * cosY - ny * sinY;
    const ry = nx * sinY + ny * cosY;
    const ty = ry * cosP - nz * sinP;
    const tz = ry * sinP + nz * cosP;

    const fov = 3.2;
    const persp = fov / (fov + ty + 1.6);
    return {
      sx: cx + rx * scale * persp,
      sy: cy - tz * scale * persp,
      depth: ty
    };
  };

  // Terrain or Base Ground Grid
  const gx = 40, gy = 30;
  const quads = [];
  const ramp = GEODEMIA_PALETTES[demLayer?.symbology?.mode] || GEODEMIA_PALETTES.terrain;

  for (let iy = 0; iy < gy; iy++) {
    const lat0 = bMinY + (iy / gy) * (bMaxY - bMinY);
    const lat1 = bMinY + ((iy + 1) / gy) * (bMaxY - bMinY);
    for (let ix = 0; ix < gx; ix++) {
      const lon0 = bMinX + (ix / gx) * (bMaxX - bMinX);
      const lon1 = bMinX + ((ix + 1) / gx) * (bMaxX - bMinX);
      const p00 = project3D(lon0, lat0);
      const p10 = project3D(lon1, lat0);
      const p11 = project3D(lon1, lat1);
      const p01 = project3D(lon0, lat1);
      const avgDepth = (p00.depth + p10.depth + p11.depth + p01.depth) / 4;
      if (!demLayer) {
        quads.push({ pts: [p00, p10, p11, p01], depth: avgDepth, fill: (ix + iy) % 2 === 0 ? '#1E293B' : '#253349' });
      } else {
        const eNorm = Math.min(1, Math.max(0, sampleElev((lon0 + lon1) / 2, (lat0 + lat1) / 2) / (0.28 * exaggeration || 1)));
        const [cr, cg, cb] = interpolateRamp(ramp, eNorm);
        const slopeShade = 0.78 + 0.35 * ((sampleElev(lon1, lat1) - sampleElev(lon0, lat0)) * 4);
        quads.push({
          pts: [p00, p10, p11, p01],
          depth: avgDepth,
          fill: `rgb(${Math.min(255, Math.max(20, Math.round(cr * slopeShade)))},${Math.min(255, Math.max(20, Math.round(cg * slopeShade)))},${Math.min(255, Math.max(20, Math.round(cb * slopeShade)))})`
        });
      }
    }
  }
  quads.sort((a, b) => b.depth - a.depth);

  for (const q of quads) {
    ctx.beginPath();
    ctx.moveTo(q.pts[0].sx, q.pts[0].sy);
    ctx.lineTo(q.pts[1].sx, q.pts[1].sy);
    ctx.lineTo(q.pts[2].sx, q.pts[2].sy);
    ctx.lineTo(q.pts[3].sx, q.pts[3].sy);
    ctx.closePath();
    ctx.fillStyle = q.fill;
    ctx.fill();
    if (state.scene3d.wireframe || !demLayer) {
      ctx.strokeStyle = 'rgba(6, 217, 250, 0.2)';
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }
  }

  // Drape world landmasses on Local 3D Scene base plate when no DEM raster is loaded
  if (!demLayer) {
    ctx.save();
    ctx.fillStyle = 'rgba(126, 172, 99, 0.72)';
    ctx.strokeStyle = '#06D9FA';
    ctx.lineWidth = 0.9;
    const drawLocalRing = (ring) => {
      if (!ring.length) return;
      ctx.beginPath();
      ring.forEach((c, idx) => {
        const cxClamped = Math.max(bMinX, Math.min(bMaxX, c[0]));
        const cyClamped = Math.max(bMinY, Math.min(bMaxY, c[1]));
        const p = project3D(cxClamped, cyClamped, 0.004);
        if (idx === 0) ctx.moveTo(p.sx, p.sy);
        else ctx.lineTo(p.sx, p.sy);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    };
    for (const country of WORLD_COUNTRIES) {
      const firstPt = country.t === 'Polygon' ? country.g[0]?.[0] : country.g[0]?.[0]?.[0];
      if (!firstPt) continue;
      if (country.t === 'Polygon') {
        if (country.g[0].some((pt) => pt[0] >= bMinX && pt[0] <= bMaxX && pt[1] >= bMinY && pt[1] <= bMaxY)) {
          drawLocalRing(country.g[0]);
        }
      } else if (country.t === 'MultiPolygon') {
        for (const poly of country.g) {
          if (poly[0]?.some((pt) => pt[0] >= bMinX && pt[0] <= bMaxX && pt[1] >= bMinY && pt[1] <= bMaxY)) {
            drawLocalRing(poly[0]);
          }
        }
      }
    }
    ctx.restore();
  }

  // Drape / Extrude visible vector layers onto 3D surface
  for (let li = state.layers.length - 1; li >= 0; li--) {
    const layer = state.layers[li];
    if (!layer.visible || layer.kind !== 'vector') continue;
    let maxExt = 1;
    if (extrudeField) {
      const vals = layer.data.features.map((f) => Number(f.properties?.[extrudeField])).filter(Number.isFinite);
      if (vals.length) maxExt = Math.max(...vals) || 1;
    }

    for (const feat of layer.data.features) {
      const color = getFeatureColor(layer, feat);
      const g = feat.geometry;
      if (!g) continue;
      if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
        const rings = g.type === 'Polygon' ? [g.coordinates[0]] : g.coordinates.map((p) => p[0]);
        const extVal = extrudeField ? Number(feat.properties?.[extrudeField]) : 0;
        const extH = Number.isFinite(extVal) && extVal > 0 ? (extVal / maxExt) * 0.25 * exaggeration : 0;

        for (const ring of rings) {
          if (extH > 0) {
            // Draw 3D extruded side walls
            for (let i = 0; i < ring.length - 1; i++) {
              const b0 = project3D(ring[i][0], ring[i][1], 0.01);
              const b1 = project3D(ring[i + 1][0], ring[i + 1][1], 0.01);
              const t0 = project3D(ring[i][0], ring[i][1], 0.01 + extH);
              const t1 = project3D(ring[i + 1][0], ring[i + 1][1], 0.01 + extH);
              ctx.beginPath();
              ctx.moveTo(b0.sx, b0.sy); ctx.lineTo(b1.sx, b1.sy); ctx.lineTo(t1.sx, t1.sy); ctx.lineTo(t0.sx, t0.sy);
              ctx.closePath();
              ctx.fillStyle = color;
              ctx.globalAlpha = 0.72;
              ctx.fill();
              ctx.strokeStyle = 'rgba(25,46,91,0.45)';
              ctx.lineWidth = 0.8;
              ctx.stroke();
            }
          }
          ctx.beginPath();
          ring.forEach((c, i) => {
            const p = project3D(c[0], c[1], 0.015 + extH);
            if (i === 0) ctx.moveTo(p.sx, p.sy);
            else ctx.lineTo(p.sx, p.sy);
          });
          ctx.closePath();
          ctx.fillStyle = color;
          ctx.globalAlpha = extH > 0 ? 0.85 : 0.38;
          ctx.fill();
          ctx.globalAlpha = 0.95;
          ctx.strokeStyle = '#192E5B';
          ctx.lineWidth = 1.3;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      } else if (g.type === 'LineString' || g.type === 'MultiLineString') {
        const lines = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
        for (const line of lines) {
          ctx.beginPath();
          line.forEach((c, i) => {
            const p = project3D(c[0], c[1], 0.02);
            if (i === 0) ctx.moveTo(p.sx, p.sy);
            else ctx.lineTo(p.sx, p.sy);
          });
          ctx.strokeStyle = color;
          ctx.lineWidth = (layer.symbology.strokeWidth || 2) + 0.6;
          ctx.stroke();
        }
      } else if (g.type === 'Point') {
        const base = project3D(g.coordinates[0], g.coordinates[1], 0.01);
        const top = project3D(g.coordinates[0], g.coordinates[1], 0.14);
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.moveTo(base.sx, base.sy); ctx.lineTo(top.sx, top.sy); ctx.stroke();
        ctx.beginPath(); ctx.arc(top.sx, top.sy, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = '#06D9FA'; ctx.fill(); ctx.strokeStyle = '#192E5B'; ctx.stroke();
        const lbl = feat.properties?.[layer.labeling?.field || 'NAME'];
        if (lbl) {
          ctx.font = '600 10px Montserrat, sans-serif';
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.fillText(String(lbl), top.sx, top.sy - 10);
        }
      }
    }
  }

  ctx.fillStyle = 'rgba(25, 46, 91, 0.82)';
  ctx.fillRect(14, 14, 340, 30);
  ctx.strokeStyle = '#06D9FA';
  ctx.strokeRect(14, 14, 340, 30);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '600 11px Montserrat, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`3D Local Scene  |  Drag: Orbit  |  Wheel: Zoom  |  Exag: ${exaggeration.toFixed(1)}x`, 24, 29);
  ctx.restore();
}

// Interactive Chart View Renderer (Bar Chart, Histogram, Scatter Plot)
export function renderChartView(ctx, width, height) {
  ctx.save();
  ctx.fillStyle = state.theme === 'dark' ? '#141824' : '#F8FAFC';
  ctx.fillRect(0, 0, width, height);

  const layer = state.layers.find((l) => l.id === state.chartConfig.layerId && l.kind === 'vector')
    || state.layers.find((l) => l.kind === 'vector');
  if (!layer || !layer.data.features.length) {
    ctx.fillStyle = state.theme === 'dark' ? '#94A3B8' : '#64748B';
    ctx.font = '600 14px Montserrat, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Add a vector layer with attributes to visualize Charts.', width / 2, height / 2);
    ctx.restore();
    return;
  }

  const feats = layer.data.features;
  const numFields = Object.keys(feats[0].properties || {}).filter((k) => feats.some((f) => typeof f.properties?.[k] === 'number'));
  const allFields = Object.keys(feats[0].properties || {});
  const field = state.chartConfig.field && allFields.includes(state.chartConfig.field) ? state.chartConfig.field : (numFields[0] || allFields[0]);
  const yField = state.chartConfig.yField && numFields.includes(state.chartConfig.yField) ? state.chartConfig.yField : (numFields[1] || numFields[0]);
  const mode = state.chartConfig.type || 'bar';

  const pad = { l: 70, r: 40, t: 65, b: 65 };
  const plotW = Math.max(100, width - pad.l - pad.r);
  const plotH = Math.max(100, height - pad.t - pad.b);

  ctx.fillStyle = state.theme === 'dark' ? '#F8FAFC' : '#192E5B';
  ctx.font = '700 16px "Varela Round", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(`${layer.name} — ${mode.toUpperCase()} (${field}${mode === 'scatter' ? ' vs ' + yField : ''})`, pad.l, 34);

  // Axes
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(pad.l, pad.t);
  ctx.lineTo(pad.l, pad.t + plotH);
  ctx.lineTo(pad.l + plotW, pad.t + plotH);
  ctx.stroke();

  if (mode === 'scatter' && numFields.length >= 1) {
    const xs = feats.map((f) => Number(f.properties?.[field])).filter(Number.isFinite);
    const ys = feats.map((f) => Number(f.properties?.[yField])).filter(Number.isFinite);
    const minX = Math.min(...xs), maxX = Math.max(...xs) || 1;
    const minY = Math.min(...ys), maxY = Math.max(...ys) || 1;
    feats.forEach((f) => {
      const xv = Number(f.properties?.[field]), yv = Number(f.properties?.[yField]);
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) return;
      const sx = pad.l + ((xv - minX) / (maxX - minX || 1)) * plotW;
      const sy = pad.t + plotH - ((yv - minY) / (maxY - minY || 1)) * plotH;
      const isSel = layer.selectedUids?.has(f._uid);
      ctx.beginPath();
      ctx.arc(sx, sy, isSel ? 7 : 5, 0, Math.PI * 2);
      ctx.fillStyle = isSel ? '#06D9FA' : '#4632DA';
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.stroke();
    });
  } else {
    // Bar or Histogram
    const vals = feats.map((f) => Number(f.properties?.[field]));
    const isNum = vals.some(Number.isFinite);
    let bars = [];
    if (mode === 'hist' && isNum) {
      const nums = vals.filter(Number.isFinite);
      const minV = Math.min(...nums), maxV = Math.max(...nums);
      const bins = 8;
      const counts = new Array(bins).fill(0);
      const span = maxV - minV || 1;
      nums.forEach((v) => counts[Math.min(bins - 1, Math.floor(((v - minV) / span) * bins))]++);
      bars = counts.map((c, i) => ({ label: (minV + (i / bins) * span).toFixed(1), val: c }));
    } else if (isNum) {
      bars = feats.slice(0, 20).map((f, i) => ({
        label: String(f.properties?.NAME || f.properties?.OBJECTID || i + 1).slice(0, 12),
        val: Number(f.properties?.[field]) || 0,
        sel: layer.selectedUids?.has(f._uid)
      }));
    } else {
      const freq = new Map();
      feats.forEach((f) => {
        const k = String(f.properties?.[field] ?? 'NULL');
        freq.set(k, (freq.get(k) || 0) + 1);
      });
      bars = Array.from(freq.entries()).slice(0, 20).map(([k, v]) => ({ label: k.slice(0, 14), val: v }));
    }

    const maxVal = Math.max(...bars.map((b) => b.val), 1);
    const bw = plotW / Math.max(1, bars.length);
    bars.forEach((b, i) => {
      const bh = (b.val / maxVal) * (plotH - 12);
      const bx = pad.l + i * bw + bw * 0.14;
      const by = pad.t + plotH - bh;
      const grad = ctx.createLinearGradient(0, by, 0, pad.t + plotH);
      grad.addColorStop(0, b.sel ? '#06D9FA' : '#0576F8');
      grad.addColorStop(1, '#4632DA');
      ctx.fillStyle = grad;
      ctx.fillRect(bx, by, Math.max(4, bw * 0.72), bh);

      ctx.fillStyle = state.theme === 'dark' ? '#CBD5E1' : '#353535';
      ctx.font = '10px Montserrat, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(b.val), bx + bw * 0.36, by - 5);
      ctx.fillText(b.label, bx + bw * 0.36, pad.t + plotH + 14);
    });
  }
  ctx.restore();
}
