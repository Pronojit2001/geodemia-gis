// File Format Loaders & Exporters for Geodemia GIS
// Supports GeoJSON, GeodemiaRaster DEM, Shapefile (.shp/.zip), KML, CSV XY, and .gmx Map Documents

import { state, createVectorLayer, createRasterLayer } from './state.js';

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function parseCSV(text) {
  const lines = text.trim().split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return { headers: [], rows: [] };
  const splitLine = (line) => {
    const out = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') inQ = !inQ;
      else if (ch === ',' && !inQ) { out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitLine(lines[0]);
  const rows = lines.slice(1).map((l) => {
    const vals = splitLine(l);
    const obj = {};
    headers.forEach((h, i) => {
      const raw = vals[i] ?? '';
      const num = Number(raw);
      obj[h] = raw !== '' && !Number.isNaN(num) ? num : raw;
    });
    return obj;
  });
  return { headers, rows };
}

export function csvToGeoJSON(text, xCol = null, yCol = null) {
  const { headers, rows } = parseCSV(text);
  if (!headers.length) throw new Error('Empty CSV file');
  const xCandidates = ['lon', 'lng', 'longitude', 'x', 'long', 'east', 'easting'];
  const yCandidates = ['lat', 'latitude', 'y', 'north', 'northing'];
  const findCol = (cands) => headers.find((h) => cands.includes(h.toLowerCase()));
  const xField = xCol || findCol(xCandidates);
  const yField = yCol || findCol(yCandidates);
  if (!xField || !yField) {
    throw new Error(`Could not auto-detect X/Y columns in CSV (${headers.join(', ')})`);
  }
  const features = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const x = Number(r[xField]);
    const y = Number(r[yField]);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      features.push({
        type: 'Feature',
        properties: { OBJECTID: i + 1, ...r },
        geometry: { type: 'Point', coordinates: [x, y] }
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

export function parseKML(xmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'text/xml');
  const placemarks = Array.from(doc.getElementsByTagName('Placemark'));
  const features = [];

  const parseCoords = (str) =>
    str
      .trim()
      .split(/\s+/)
      .map((pair) => pair.split(',').slice(0, 2).map(Number))
      .filter((c) => c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]));

  placemarks.forEach((pm, idx) => {
    const name = pm.getElementsByTagName('name')[0]?.textContent?.trim() || `Placemark ${idx + 1}`;
    const desc = pm.getElementsByTagName('description')[0]?.textContent?.trim() || '';
    const props = { OBJECTID: idx + 1, NAME: name, DESCRIPTION: desc };
    pm.querySelectorAll('SimpleData, Data').forEach((d) => {
      const k = d.getAttribute('name');
      const v = d.querySelector('value')?.textContent || d.textContent;
      if (k) props[k] = v?.trim();
    });

    const pt = pm.getElementsByTagName('Point')[0];
    const ls = pm.getElementsByTagName('LineString')[0];
    const pg = pm.getElementsByTagName('Polygon')[0];
    let geometry = null;
    if (pt) {
      const coords = parseCoords(pt.getElementsByTagName('coordinates')[0]?.textContent || '');
      if (coords.length) geometry = { type: 'Point', coordinates: coords[0] };
    } else if (ls) {
      const coords = parseCoords(ls.getElementsByTagName('coordinates')[0]?.textContent || '');
      if (coords.length >= 2) geometry = { type: 'LineString', coordinates: coords };
    } else if (pg) {
      const ringEl = pg.getElementsByTagName('outerBoundaryIs')[0]?.getElementsByTagName('coordinates')[0]
        || pg.getElementsByTagName('coordinates')[0];
      const coords = parseCoords(ringEl?.textContent || '');
      if (coords.length >= 3) {
        if (coords[0][0] !== coords[coords.length - 1][0] || coords[0][1] !== coords[coords.length - 1][1]) {
          coords.push([...coords[0]]);
        }
        geometry = { type: 'Polygon', coordinates: [coords] };
      }
    }
    if (geometry) features.push({ type: 'Feature', properties: props, geometry });
  });

  return { type: 'FeatureCollection', features };
}

export async function loadLayerFromPath(filePath, customOpts = {}) {
  const api = window.geodemiaAPI;
  const ext = api.pathExtname(filePath);
  const rawName = api.pathBasename(filePath).replace(/\.[^.]+$/, '');

  if (ext === '.geojson' || ext === '.json') {
    const text = await api.readText(filePath);
    const parsed = JSON.parse(text);
    if (parsed.type === 'GeodemiaRaster') {
      return createRasterLayer(parsed.name || rawName, parsed, { sourcePath: filePath, ...customOpts });
    }
    if (parsed.type === 'FeatureCollection') {
      return createVectorLayer(parsed.name || rawName, parsed, { sourcePath: filePath, ...customOpts });
    }
    if (parsed.type === 'Feature') {
      return createVectorLayer(rawName, { type: 'FeatureCollection', features: [parsed] }, { sourcePath: filePath, ...customOpts });
    }
    throw new Error('Unsupported JSON structure');
  }

  if (ext === '.csv') {
    const text = await api.readText(filePath);
    const fc = csvToGeoJSON(text, customOpts.xCol, customOpts.yCol);
    return createVectorLayer(rawName, fc, { sourcePath: filePath, ...customOpts });
  }

  if (ext === '.kml') {
    const text = await api.readText(filePath);
    const fc = parseKML(text);
    return createVectorLayer(rawName, fc, { sourcePath: filePath, ...customOpts });
  }

  if (ext === '.zip') {
    const b64 = await api.readBase64(filePath);
    const bytes = base64ToUint8Array(b64);
    const geojson = await window.shp(bytes.buffer);
    const fc = Array.isArray(geojson) ? geojson[0] : geojson;
    return createVectorLayer(rawName, fc, { sourcePath: filePath, ...customOpts });
  }

  if (ext === '.shp') {
    const bundle = await api.readShapefileBundle(filePath);
    if (!bundle.shp) throw new Error('Missing .shp binary');
    const shpBuf = base64ToUint8Array(bundle.shp).buffer;
    const geometries = window.shp.parseShp(shpBuf, bundle.prj || undefined);
    let rows = [];
    if (bundle.dbf) {
      const dbfBuf = base64ToUint8Array(bundle.dbf).buffer;
      rows = window.shp.parseDbf(dbfBuf, bundle.cpg || undefined);
    }
    const fc = window.shp.combine([geometries, rows]);
    return createVectorLayer(rawName, fc, { sourcePath: filePath, ...customOpts });
  }

  throw new Error(`Unsupported GIS file format: ${ext}`);
}

export function serializeProject() {
  return JSON.stringify({
    type: 'GeodemiaMapDocument',
    version: '1.0',
    projectName: state.projectName,
    crs: state.crs,
    basemap: state.basemap,
    showGrid: state.showGrid,
    viewMode: state.viewMode,
    extent: state.extent,
    bookmarks: state.bookmarks,
    graphics: state.graphics,
    pageSetup: state.pageSetup,
    layoutElements: state.layoutElements,
    layers: state.layers.map((l) => ({
      ...l,
      selectedUids: Array.from(l.selectedUids || [])
    }))
  }, null, 2);
}

export function loadProjectDocument(jsonText, filePath = null) {
  const doc = JSON.parse(jsonText);
  if (doc.type !== 'GeodemiaMapDocument') {
    throw new Error('Not a valid Geodemia Map Document (.gmx)');
  }
  state.projectPath = filePath;
  state.projectName = doc.projectName || (filePath ? window.geodemiaAPI.pathBasename(filePath) : 'Map.gmx');
  state.crs = doc.crs || 'EPSG:4326';
  state.basemap = doc.basemap || 'geodemia-light';
  state.showGrid = doc.showGrid !== undefined ? doc.showGrid : true;
  state.viewMode = doc.viewMode || 'data';
  state.extent = doc.extent || state.extent;
  state.bookmarks = doc.bookmarks || [];
  state.graphics = doc.graphics || [];
  state.pageSetup = doc.pageSetup || state.pageSetup;
  state.layoutElements = doc.layoutElements || state.layoutElements;
  state.layers = (doc.layers || []).map((l) => ({
    ...l,
    selectedUids: new Set(l.selectedUids || [])
  }));
  state.activeLayerId = state.layers[0]?.id || null;
  state.attrLayerId = state.layers.find((l) => l.kind === 'vector')?.id || null;
  state.dirty = false;
}

export function layerToGeoJSONString(layer, onlySelected = false) {
  let feats = layer.data.features;
  if (onlySelected && layer.selectedUids?.size) {
    feats = feats.filter((f) => layer.selectedUids.has(f._uid));
  }
  const clean = {
    type: 'FeatureCollection',
    name: layer.name,
    features: feats.map((f) => ({
      type: 'Feature',
      properties: { ...f.properties },
      geometry: f.geometry
    }))
  };
  return JSON.stringify(clean, null, 2);
}

export function layerToCSVString(layer, onlySelected = false) {
  let feats = layer.data.features;
  if (onlySelected && layer.selectedUids?.size) {
    feats = feats.filter((f) => layer.selectedUids.has(f._uid));
  }
  const keys = Array.from(new Set(feats.flatMap((f) => Object.keys(f.properties || {}))));
  const header = [...keys, 'CENTROID_X', 'CENTROID_Y', 'GEOM_TYPE'].join(',');
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = feats.map((f) => {
    let cx = '', cy = '';
    try {
      const c = window.turf.centroid(f).geometry.coordinates;
      cx = c[0].toFixed(6);
      cy = c[1].toFixed(6);
    } catch {}
    return [...keys.map((k) => esc(f.properties?.[k])), cx, cy, f.geometry?.type || ''].join(',');
  });
  return [header, ...lines].join('\n');
}
