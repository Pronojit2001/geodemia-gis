// Geodemia GIS Spatial Analysis, Query & Terrain Geoprocessing Engine

import { state, createVectorLayer, createRasterLayer } from './state.js';

// Safe SQL-like WHERE clause evaluator for ArcMap Select By Attributes & Definition Queries
export function evaluateWhereClause(props, rawExpr) {
  if (!rawExpr || !rawExpr.trim()) return true;
  const expr = rawExpr.trim();

  // Tokenize SQL expression cleanly
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '(' || ch === ')') { tokens.push({ type: ch }); i++; continue; }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      let val = '';
      while (j < expr.length && expr[j] !== quote) {
        val += expr[j];
        j++;
      }
      tokens.push({ type: quote === "'" ? 'STR' : 'IDENT', val });
      i = j + 1;
      continue;
    }
    if (ch === '[') {
      const end = expr.indexOf(']', i);
      if (end !== -1) {
        tokens.push({ type: 'IDENT', val: expr.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    const two = expr.slice(i, i + 2);
    if (['<=', '>=', '<>', '!='].includes(two)) {
      tokens.push({ type: 'OP', val: two });
      i += 2;
      continue;
    }
    if (['=', '<', '>'].includes(ch)) {
      tokens.push({ type: 'OP', val: ch });
      i++;
      continue;
    }
    const rest = expr.slice(i);
    const numMatch = rest.match(/^-?\d+(?:\.\d+)?/);
    if (numMatch && (tokens.length === 0 || ['OP', '(', 'LOGIC'].includes(tokens[tokens.length - 1].type))) {
      tokens.push({ type: 'NUM', val: Number(numMatch[0]) });
      i += numMatch[0].length;
      continue;
    }
    const wordMatch = rest.match(/^[A-Za-z_][A-Za-z0-9_.]*/);
    if (wordMatch) {
      const w = wordMatch[0];
      const up = w.toUpperCase();
      if (['AND', 'OR', 'NOT'].includes(up)) tokens.push({ type: 'LOGIC', val: up });
      else if (up === 'LIKE') tokens.push({ type: 'OP', val: 'LIKE' });
      else if (up === 'IS') tokens.push({ type: 'OP', val: 'IS' });
      else if (up === 'NULL') tokens.push({ type: 'NULL', val: null });
      else tokens.push({ type: 'IDENT', val: w });
      i += w.length;
      continue;
    }
    i++;
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function getFieldVal(tok) {
    if (!tok) return undefined;
    if (tok.type === 'STR' || tok.type === 'NUM' || tok.type === 'NULL') return tok.val;
    if (tok.type === 'IDENT') {
      if (Object.prototype.hasOwnProperty.call(props, tok.val)) return props[tok.val];
      const found = Object.keys(props).find((k) => k.toLowerCase() === tok.val.toLowerCase());
      return found ? props[found] : undefined;
    }
    return undefined;
  }

  function parseOr() {
    let left = parseAnd();
    while (peek()?.type === 'LOGIC' && peek().val === 'OR') {
      next();
      const right = parseAnd();
      left = left || right;
    }
    return left;
  }

  function parseAnd() {
    let left = parseNot();
    while (peek()?.type === 'LOGIC' && peek().val === 'AND') {
      next();
      const right = parseNot();
      left = left && right;
    }
    return left;
  }

  function parseNot() {
    if (peek()?.type === 'LOGIC' && peek().val === 'NOT') {
      next();
      return !parseNot();
    }
    return parsePrimary();
  }

  function parsePrimary() {
    if (peek()?.type === '(') {
      next();
      const res = parseOr();
      if (peek()?.type === ')') next();
      return res;
    }
    const leftTok = next();
    const opTok = next();
    if (!leftTok || !opTok) return false;

    const lv = getFieldVal(leftTok);

    if (opTok.val === 'IS') {
      let negate = false;
      if (peek()?.type === 'LOGIC' && peek().val === 'NOT') { next(); negate = true; }
      if (peek()?.type === 'NULL') next();
      const isNull = lv === null || lv === undefined || lv === '';
      return negate ? !isNull : isNull;
    }

    const rightTok = next();
    const rv = getFieldVal(rightTok);

    if (opTok.val === 'LIKE') {
      const pattern = String(rv ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
      return new RegExp(`^${pattern}$`, 'i').test(String(lv ?? ''));
    }

    const numL = Number(lv);
    const numR = Number(rv);
    const bothNum = lv !== '' && rv !== '' && lv !== null && rv !== null && !Number.isNaN(numL) && !Number.isNaN(numR);

    switch (opTok.val) {
      case '=': return bothNum ? numL === numR : String(lv ?? '').toLowerCase() === String(rv ?? '').toLowerCase();
      case '!=':
      case '<>': return bothNum ? numL !== numR : String(lv ?? '').toLowerCase() !== String(rv ?? '').toLowerCase();
      case '>': return bothNum ? numL > numR : String(lv ?? '') > String(rv ?? '');
      case '<': return bothNum ? numL < numR : String(lv ?? '') < String(rv ?? '');
      case '>=': return bothNum ? numL >= numR : String(lv ?? '') >= String(rv ?? '');
      case '<=': return bothNum ? numL <= numR : String(lv ?? '') <= String(rv ?? '');
      default: return false;
    }
  }

  return Boolean(parseOr());
}

// Spatial Selection
export function selectByLocation(targetLayer, sourceLayer, method = 'intersects', distanceKm = 1) {
  const turf = window.turf;
  const srcFeats = sourceLayer.selectedUids?.size
    ? sourceLayer.data.features.filter((f) => sourceLayer.selectedUids.has(f._uid))
    : sourceLayer.data.features;

  const matched = new Set();
  const bufferedSrc = method === 'within_distance'
    ? srcFeats.map((sf) => turf.buffer(sf, distanceKm, { units: 'kilometers' }))
    : srcFeats;

  for (const tf of targetLayer.data.features) {
    for (const sf of bufferedSrc) {
      try {
        let hit = false;
        if (method === 'intersects' || method === 'within_distance') {
          hit = turf.booleanIntersects(tf, sf);
        } else if (method === 'within') {
          hit = turf.booleanWithin(tf, sf);
        } else if (method === 'contains') {
          hit = turf.booleanContains(tf, sf);
        }
        if (hit) { matched.add(tf._uid); break; }
      } catch {}
    }
  }
  return matched;
}

// Toolbox Definitions (ArcToolbox-equivalent)
export const TOOLBOX_CATALOG = [
  {
    category: 'Analysis Tools — Proximity',
    tools: [
      { id: 'buffer', name: 'Buffer', desc: 'Creates buffer polygons around input features to a specified distance.' },
      { id: 'multi_ring_buffer', name: 'Multiple Ring Buffer', desc: 'Creates multiple concentric buffer rings at comma-separated distances.' },
      { id: 'near_distance', name: 'Near (Nearest Distance)', desc: 'Calculates distance from each input feature to the nearest feature in another layer.' }
    ]
  },
  {
    category: 'Analysis Tools — Overlay',
    tools: [
      { id: 'clip', name: 'Clip', desc: 'Extracts input features that overlay the clip polygon features.' },
      { id: 'intersect', name: 'Intersect', desc: 'Computes geometric intersection of two polygon layers.' },
      { id: 'union', name: 'Union', desc: 'Combines geometric features and attributes of two polygon layers.' },
      { id: 'erase', name: 'Erase (Difference)', desc: 'Removes areas of input polygons that overlap erase polygons.' },
      { id: 'spatial_join', name: 'Spatial Join', desc: 'Joins attributes from one layer to another based on spatial relationship.' }
    ]
  },
  {
    category: 'Analysis Tools — Statistics & Generalization',
    tools: [
      { id: 'dissolve', name: 'Dissolve', desc: 'Aggregates features based on a specified attribute field.' },
      { id: 'summary_stats', name: 'Summary Statistics', desc: 'Calculates summary statistics (Count, Sum, Mean, Min, Max) for a field.' },
      { id: 'simplify', name: 'Simplify Features', desc: 'Simplifies line or polygon geometries using Douglas-Peucker tolerance.' }
    ]
  },
  {
    category: 'Data Management — Features',
    tools: [
      { id: 'feature_to_point', name: 'Feature To Point (Centroids)', desc: 'Creates a point layer representing the centroids of input features.' },
      { id: 'merge_layers', name: 'Merge Layers', desc: 'Combines multiple input layers of the same geometry type into one new layer.' },
      { id: 'convex_hull', name: 'Minimum Bounding Geometry', desc: 'Creates convex hull polygon enclosing input features.' },
      { id: 'voronoi', name: 'Create Thiessen / Voronoi Polygons', desc: 'Generates proximal Voronoi polygons from input point features.' },
      { id: 'add_xy', name: 'Add XY Coordinates', desc: 'Adds POINT_X and POINT_Y fields to layer attributes.' },
      { id: 'fishnet', name: 'Create Fishnet Grid', desc: 'Generates a regular rectangular polygon grid over the active extent.' }
    ]
  },
  {
    category: 'Spatial Analyst — Surface & Zonal',
    tools: [
      { id: 'dem_hillshade', name: 'Hillshade', desc: 'Generates shaded relief raster from elevation DEM (azimuth & altitude).' },
      { id: 'dem_slope', name: 'Slope (Degrees)', desc: 'Calculates terrain slope steepness in degrees from elevation DEM.' },
      { id: 'dem_aspect', name: 'Aspect (Compass Direction)', desc: 'Calculates downslope compass direction (0–360°) from DEM.' },
      { id: 'dem_contours', name: 'Contour', desc: 'Extracts vector contour lines from DEM at specified elevation interval.' },
      { id: 'zonal_stats', name: 'Zonal Statistics as Table', desc: 'Computes Min, Max, Mean, and Sum of a raster inside polygon zones.' },
      { id: 'dem_flow_dir', name: 'Flow Direction (D8)', desc: 'Computes D8 steepest-descent flow direction raster from DEM.' },
      { id: 'dem_flow_accum', name: 'Flow Accumulation', desc: 'Computes accumulated upstream cell count raster from DEM.' }
    ]
  }
];

function getVectorLayer(id) {
  return state.layers.find((l) => l.id === id && l.kind === 'vector');
}
function getRasterLayer(id) {
  return state.layers.find((l) => l.id === id && l.kind === 'raster');
}

function getActiveFeatures(layer, onlySelected) {
  if (onlySelected && layer.selectedUids?.size) {
    return layer.data.features.filter((f) => layer.selectedUids.has(f._uid));
  }
  return layer.data.features;
}

export function runGeoprocessingTool(toolId, params) {
  const turf = window.turf;
  const t0 = performance.now();

  let outputLayer = null;
  let summaryMessage = '';

  if (toolId === 'buffer') {
    const inLayer = getVectorLayer(params.inputLayer);
    const dist = Number(params.distance) || 1;
    const units = params.units || 'kilometers';
    const feats = getActiveFeatures(inLayer, params.useSelected);
    let buffered = feats.map((f) => {
      const b = turf.buffer(f, dist, { units });
      b.properties = { ...f.properties, BUFF_DIST: dist, BUFF_UNITS: units };
      return b;
    });
    if (params.dissolve && buffered.length > 1) {
      let merged = buffered[0];
      for (let i = 1; i < buffered.length; i++) {
        try { merged = turf.union(turf.featureCollection([merged, buffered[i]])); } catch {}
      }
      buffered = [merged];
    }
    outputLayer = createVectorLayer(params.outputName || `${inLayer.name}_Buffer`, turf.featureCollection(buffered), {
      color: '#06D9FA'
    });
    summaryMessage = `Buffered ${feats.length} features by ${dist} ${units}.`;
  }

  else if (toolId === 'multi_ring_buffer') {
    const inLayer = getVectorLayer(params.inputLayer);
    const distances = String(params.distances || '0.5, 1, 2')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0)
      .sort((a, b) => b - a);
    const units = params.units || 'kilometers';
    const feats = getActiveFeatures(inLayer, params.useSelected);
    const ringFeatures = [];
    for (const d of distances) {
      for (const f of feats) {
        const b = turf.buffer(f, d, { units });
        b.properties = { ...f.properties, RING_DIST: d, UNITS: units };
        ringFeatures.push(b);
      }
    }
    outputLayer = createVectorLayer(params.outputName || `${inLayer.name}_MultiRing`, turf.featureCollection(ringFeatures), {
      color: '#4632DA'
    });
    summaryMessage = `Created ${ringFeatures.length} ring buffer features (${distances.join(', ')} ${units}).`;
  }

  else if (toolId === 'clip') {
    const inLayer = getVectorLayer(params.inputLayer);
    const clipLayer = getVectorLayer(params.clipLayer);
    const inFeats = getActiveFeatures(inLayer, params.useSelected);
    const clipPolys = clipLayer.data.features.filter((f) => f.geometry?.type.includes('Polygon'));
    const outFeats = [];
    for (const inf of inFeats) {
      for (const cf of clipPolys) {
        try {
          if (!turf.booleanIntersects(inf, cf)) continue;
          if (inf.geometry.type.includes('Polygon')) {
            const inter = turf.intersect(turf.featureCollection([inf, cf]));
            if (inter) {
              inter.properties = { ...inf.properties };
              outFeats.push(inter);
            }
          } else if (inf.geometry.type.includes('Point')) {
            if (turf.booleanPointInPolygon(inf, cf)) outFeats.push(JSON.parse(JSON.stringify(inf)));
          } else {
            // LineString clip via lineSplit or point-in-poly segments
            if (turf.booleanWithin(inf, cf)) {
              outFeats.push(JSON.parse(JSON.stringify(inf)));
            } else {
              const split = turf.lineSplit(inf, cf);
              if (split.features.length) {
                for (const seg of split.features) {
                  const mid = turf.along(seg, turf.length(seg) / 2);
                  if (turf.booleanPointInPolygon(mid, cf)) {
                    seg.properties = { ...inf.properties };
                    outFeats.push(seg);
                  }
                }
              } else {
                const mid = turf.along(inf, turf.length(inf) / 2);
                if (turf.booleanPointInPolygon(mid, cf)) outFeats.push(JSON.parse(JSON.stringify(inf)));
              }
            }
          }
        } catch {}
      }
    }
    outputLayer = createVectorLayer(params.outputName || `${inLayer.name}_Clip`, turf.featureCollection(outFeats), {
      color: '#7EAC63'
    });
    summaryMessage = `Clipped ${inLayer.name} against ${clipLayer.name}: ${outFeats.length} output features.`;
  }

  else if (toolId === 'intersect') {
    const l1 = getVectorLayer(params.inputLayer);
    const l2 = getVectorLayer(params.intersectLayer);
    const outFeats = [];
    for (const f1 of l1.data.features) {
      for (const f2 of l2.data.features) {
        try {
          if (!turf.booleanIntersects(f1, f2)) continue;
          const inter = turf.intersect(turf.featureCollection([f1, f2]));
          if (inter) {
            const p2 = {};
            Object.entries(f2.properties || {}).forEach(([k, v]) => {
              p2[k in f1.properties ? `${k}_2` : k] = v;
            });
            inter.properties = { ...f1.properties, ...p2 };
            outFeats.push(inter);
          }
        } catch {}
      }
    }
    outputLayer = createVectorLayer(params.outputName || `${l1.name}_Intersect`, turf.featureCollection(outFeats), {
      color: '#0576F8'
    });
    summaryMessage = `Intersect produced ${outFeats.length} overlapping features.`;
  }

  else if (toolId === 'union') {
    const l1 = getVectorLayer(params.inputLayer);
    const l2 = getVectorLayer(params.unionLayer);
    const combined = [...l1.data.features, ...l2.data.features].map((f, idx) => ({
      ...JSON.parse(JSON.stringify(f)),
      properties: { ...f.properties, UNION_OID: idx + 1 }
    }));
    outputLayer = createVectorLayer(params.outputName || `${l1.name}_Union`, turf.featureCollection(combined), {
      color: '#4632DA'
    });
    summaryMessage = `Combined ${combined.length} features from ${l1.name} and ${l2.name}.`;
  }

  else if (toolId === 'merge_layers') {
    const l1 = getVectorLayer(params.inputLayer);
    const l2 = getVectorLayer(params.mergeLayer);
    const combined = [...l1.data.features, ...l2.data.features].map((f, idx) => ({
      type: 'Feature',
      properties: { ...f.properties, MERGE_OID: idx + 1 },
      geometry: JSON.parse(JSON.stringify(f.geometry))
    }));
    outputLayer = createVectorLayer(params.outputName || `${l1.name}_Merge`, turf.featureCollection(combined), {
      color: '#0576F8'
    });
    summaryMessage = `Merged ${l1.name} + ${l2.name} (${combined.length} total features).`;
  }

  else if (toolId === 'erase') {
    const l1 = getVectorLayer(params.inputLayer);
    const l2 = getVectorLayer(params.eraseLayer);
    const outFeats = [];
    for (const f1 of l1.data.features) {
      let cur = f1;
      for (const f2 of l2.data.features) {
        try {
          if (cur && turf.booleanIntersects(cur, f2)) {
            cur = turf.difference(turf.featureCollection([cur, f2]));
          }
        } catch {}
      }
      if (cur) {
        cur.properties = { ...f1.properties };
        outFeats.push(cur);
      }
    }
    outputLayer = createVectorLayer(params.outputName || `${l1.name}_Erase`, turf.featureCollection(outFeats), {
      color: '#E69A28'
    });
    summaryMessage = `Erased overlap from ${l1.name}: ${outFeats.length} features remaining.`;
  }

  else if (toolId === 'spatial_join') {
    const target = getVectorLayer(params.targetLayer);
    const join = getVectorLayer(params.joinLayer);
    const outFeats = target.data.features.map((tf) => {
      const hits = join.data.features.filter((jf) => {
        try { return turf.booleanIntersects(tf, jf); } catch { return false; }
      });
      const extra = { JOIN_COUNT: hits.length };
      if (hits.length > 0) {
        Object.entries(hits[0].properties || {}).forEach(([k, v]) => {
          if (k !== 'OBJECTID') extra[k in tf.properties ? `JOIN_${k}` : k] = v;
        });
      }
      return {
        type: 'Feature',
        properties: { ...tf.properties, ...extra },
        geometry: JSON.parse(JSON.stringify(tf.geometry))
      };
    });
    outputLayer = createVectorLayer(params.outputName || `${target.name}_SpatialJoin`, turf.featureCollection(outFeats), {
      color: '#7EAC63'
    });
    summaryMessage = `Spatially joined ${target.name} with ${join.name} (${outFeats.length} features).`;
  }

  else if (toolId === 'dissolve') {
    const inLayer = getVectorLayer(params.inputLayer);
    const field = params.dissolveField || '';
    const groups = new Map();
    for (const f of inLayer.data.features) {
      const key = field ? String(f.properties?.[field] ?? 'NULL') : '__ALL__';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(f);
    }
    const outFeats = [];
    for (const [k, grp] of groups.entries()) {
      let acc = grp[0];
      for (let i = 1; i < grp.length; i++) {
        try {
          const u = turf.union(turf.featureCollection([acc, grp[i]]));
          if (u) acc = u;
        } catch {}
      }
      if (acc) {
        acc.properties = field ? { [field]: k, FEATURE_COUNT: grp.length } : { FEATURE_COUNT: grp.length };
        outFeats.push(acc);
      }
    }
    outputLayer = createVectorLayer(params.outputName || `${inLayer.name}_Dissolve`, turf.featureCollection(outFeats), {
      color: '#192E5B'
    });
    summaryMessage = `Dissolved ${inLayer.data.features.length} features into ${outFeats.length} group(s).`;
  }

  else if (toolId === 'summary_stats') {
    const inLayer = getVectorLayer(params.inputLayer);
    const field = params.statField;
    const vals = inLayer.data.features
      .map((f) => Number(f.properties?.[field]))
      .filter((v) => Number.isFinite(v));
    if (!vals.length) throw new Error(`Field "${field}" has no numeric values.`);
    const count = vals.length;
    const sum = vals.reduce((a, b) => a + b, 0);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const mean = sum / count;
    const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / count;
    const stddev = Math.sqrt(variance);
    summaryMessage = `Summary for ${inLayer.name}.${field}: Count=${count}, Min=${min.toFixed(2)}, Max=${max.toFixed(2)}, Sum=${sum.toFixed(2)}, Mean=${mean.toFixed(2)}, StdDev=${stddev.toFixed(2)}`;
  }

  else if (toolId === 'simplify') {
    const inLayer = getVectorLayer(params.inputLayer);
    const tol = Number(params.tolerance) || 0.005;
    const out = turf.simplify(inLayer.data, { tolerance: tol, highQuality: true });
    outputLayer = createVectorLayer(params.outputName || `${inLayer.name}_Simplified`, out);
    summaryMessage = `Simplified ${inLayer.name} with tolerance ${tol} deg.`;
  }

  else if (toolId === 'feature_to_point') {
    const inLayer = getVectorLayer(params.inputLayer);
    const pts = inLayer.data.features.map((f) => {
      const c = turf.centroid(f);
      c.properties = { ...f.properties };
      return c;
    });
    outputLayer = createVectorLayer(params.outputName || `${inLayer.name}_Centroids`, turf.featureCollection(pts), {
      color: '#06D9FA'
    });
    summaryMessage = `Generated ${pts.length} centroid points.`;
  }

  else if (toolId === 'convex_hull') {
    const inLayer = getVectorLayer(params.inputLayer);
    const hull = turf.convex(inLayer.data);
    if (!hull) throw new Error('Could not compute convex hull (need >= 3 non-collinear vertices).');
    hull.properties = { SOURCE_LAYER: inLayer.name, AREA_KM2: Number((turf.area(hull) / 1e6).toFixed(3)) };
    outputLayer = createVectorLayer(params.outputName || `${inLayer.name}_ConvexHull`, turf.featureCollection([hull]), {
      color: '#4632DA'
    });
    summaryMessage = `Created Minimum Bounding Convex Hull (${hull.properties.AREA_KM2} km²).`;
  }

  else if (toolId === 'voronoi') {
    const inLayer = getVectorLayer(params.inputLayer);
    if (inLayer.geomType !== 'point') throw new Error('Voronoi requires a Point layer.');
    const bbox = turf.bbox(inLayer.data);
    const padX = (bbox[2] - bbox[0]) * 0.25 || 0.05;
    const padY = (bbox[3] - bbox[1]) * 0.25 || 0.05;
    const vor = turf.voronoi(inLayer.data, { bbox: [bbox[0] - padX, bbox[1] - padY, bbox[2] + padX, bbox[3] + padY] });
    vor.features.forEach((vf, idx) => {
      vf.properties = { ...(inLayer.data.features[idx]?.properties || {}), VOR_ID: idx + 1 };
    });
    outputLayer = createVectorLayer(params.outputName || `${inLayer.name}_Voronoi`, vor, { color: '#0576F8' });
    summaryMessage = `Generated ${vor.features.length} Thiessen/Voronoi polygons.`;
  }

  else if (toolId === 'add_xy') {
    const inLayer = getVectorLayer(params.inputLayer);
    inLayer.data.features.forEach((f) => {
      const c = turf.centroid(f).geometry.coordinates;
      f.properties.POINT_X = Number(c[0].toFixed(6));
      f.properties.POINT_Y = Number(c[1].toFixed(6));
    });
    summaryMessage = `Added POINT_X and POINT_Y attributes to ${inLayer.data.features.length} features in ${inLayer.name}.`;
  }

  else if (toolId === 'fishnet') {
    const cols = Math.max(2, Math.min(40, Number(params.cols) || 6));
    const rows = Math.max(2, Math.min(40, Number(params.rows) || 6));
    const ext = state.extent;
    const dx = (ext.maxX - ext.minX) / cols;
    const dy = (ext.maxY - ext.minY) / rows;
    const cells = [];
    let id = 1;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x0 = ext.minX + c * dx;
        const y0 = ext.minY + r * dy;
        cells.push({
          type: 'Feature',
          properties: { OBJECTID: id++, ROW: r + 1, COL: c + 1 },
          geometry: { type: 'Polygon', coordinates: [[[x0, y0], [x0 + dx, y0], [x0 + dx, y0 + dy], [x0, y0 + dy], [x0, y0]]] }
        });
      }
    }
    outputLayer = createVectorLayer(params.outputName || 'Fishnet_Grid', turf.featureCollection(cells), {
      color: '#3D4459'
    });
    outputLayer.symbology.opacity = 0.15;
    summaryMessage = `Created ${cols}x${rows} Fishnet grid (${cells.length} cells).`;
  }

  else if (toolId === 'dem_hillshade' || toolId === 'dem_slope') {
    const rLayer = getRasterLayer(params.inputRaster);
    if (!rLayer) throw new Error('Select a valid Raster / DEM layer.');
    const r = rLayer.raster;
    const azRad = ((Number(params.azimuth) || 315) * Math.PI) / 180;
    const altRad = ((Number(params.altitude) || 45) * Math.PI) / 180;
    const cellMetersX = ((r.bounds[2] - r.bounds[0]) / r.cols) * 111320 * Math.cos(((r.bounds[1] + r.bounds[3]) / 2) * Math.PI / 180);
    const cellMetersY = ((r.bounds[3] - r.bounds[1]) / r.rows) * 110540;
    const outGrid = [];

    for (let y = 0; y < r.rows; y++) {
      const row = [];
      for (let x = 0; x < r.cols; x++) {
        const xm = Math.max(0, x - 1), xp = Math.min(r.cols - 1, x + 1);
        const ym = Math.max(0, y - 1), yp = Math.min(r.rows - 1, y + 1);
        const dzdx = (r.data[y][xp] - r.data[y][xm]) / (2 * cellMetersX);
        const dzdy = (r.data[ym][x] - r.data[yp][x]) / (2 * cellMetersY);
        const slopeRad = Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy));
        if (toolId === 'dem_slope') {
          row.push(Number(((slopeRad * 180) / Math.PI).toFixed(2)));
        } else {
          const aspectRad = Math.atan2(dzdy, -dzdx);
          let hs = Math.sin(altRad) * Math.cos(slopeRad) + Math.cos(altRad) * Math.sin(slopeRad) * Math.cos(azRad - aspectRad);
          hs = Math.max(0, Math.min(255, Math.round(hs * 255)));
          row.push(hs);
        }
      }
      outGrid.push(row);
    }
    const mode = toolId === 'dem_slope' ? 'risk' : 'gray';
    outputLayer = createRasterLayer(
      params.outputName || `${rLayer.name}_${toolId === 'dem_slope' ? 'Slope' : 'Hillshade'}`,
      { ...r, data: outGrid, unit: toolId === 'dem_slope' ? 'degrees' : 'illumination' },
      { mode }
    );
    summaryMessage = `Computed ${toolId === 'dem_slope' ? 'Slope (deg)' : 'Analytical Hillshade'} from ${rLayer.name}.`;
  }

  else if (toolId === 'dem_contours') {
    const rLayer = getRasterLayer(params.inputRaster);
    if (!rLayer) throw new Error('Select a valid Raster / DEM layer.');
    const r = rLayer.raster;
    const interval = Math.max(10, Number(params.interval) || 100);
    const startLvl = Math.ceil(r.minVal / interval) * interval;
    const contours = [];
    const dx = (r.bounds[2] - r.bounds[0]) / r.cols;
    const dy = (r.bounds[3] - r.bounds[1]) / r.rows;

    const interp = (x1, y1, v1, x2, y2, v2, lvl) => {
      const t = (lvl - v1) / ((v2 - v1) || 1e-9);
      return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
    };

    for (let lvl = startLvl; lvl <= r.maxVal; lvl += interval) {
      const segs = [];
      for (let row = 0; row < r.rows - 1; row++) {
        for (let col = 0; col < r.cols - 1; col++) {
          const v0 = r.data[row][col];
          const v1 = r.data[row][col + 1];
          const v2 = r.data[row + 1][col + 1];
          const v3 = r.data[row + 1][col];
          const x0 = r.bounds[0] + (col + 0.5) * dx;
          const x1 = x0 + dx;
          const y0 = r.bounds[3] - (row + 0.5) * dy;
          const y1 = y0 - dy;

          const pts = [];
          if ((v0 >= lvl) !== (v1 >= lvl)) pts.push(interp(x0, y0, v0, x1, y0, v1, lvl));
          if ((v1 >= lvl) !== (v2 >= lvl)) pts.push(interp(x1, y0, v1, x1, y1, v2, lvl));
          if ((v2 >= lvl) !== (v3 >= lvl)) pts.push(interp(x1, y1, v2, x0, y1, v3, lvl));
          if ((v3 >= lvl) !== (v0 >= lvl)) pts.push(interp(x0, y1, v3, x0, y0, v0, lvl));

          if (pts.length >= 2) segs.push([pts[0], pts[1]]);
          if (pts.length === 4) segs.push([pts[2], pts[3]]);
        }
      }
      if (segs.length) {
        contours.push({
          type: 'Feature',
          properties: { ELEVATION_M: lvl, INTERVAL_M: interval, INDEX_CONTOUR: lvl % (interval * 5) === 0 ? 'Yes' : 'No' },
          geometry: { type: 'MultiLineString', coordinates: segs }
        });
      }
    }
    outputLayer = createVectorLayer(params.outputName || `${rLayer.name}_Contours_${interval}m`, turf.featureCollection(contours), {
      color: '#8D6E63'
    });
    outputLayer.symbology.strokeWidth = 1.2;
    summaryMessage = `Extracted ${contours.length} contour elevation levels (interval ${interval}m).`;
  }

  else if (toolId === 'near_distance') {
    const inLayer = getVectorLayer(params.inputLayer);
    const nearLayer = getVectorLayer(params.nearLayer);
    const outFeats = inLayer.data.features.map((f) => {
      const c1 = turf.centroid(f);
      let bestKm = Infinity;
      let bestFid = null;
      nearLayer.data.features.forEach((nf) => {
        const c2 = turf.centroid(nf);
        const d = turf.distance(c1, c2, { units: 'kilometers' });
        if (d < bestKm) {
          bestKm = d;
          bestFid = nf.properties?.OBJECTID ?? nf.properties?.NAME ?? '';
        }
      });
      return {
        type: 'Feature',
        properties: { ...f.properties, NEAR_FID: bestFid, NEAR_DIST_KM: Number(bestKm.toFixed(4)) },
        geometry: JSON.parse(JSON.stringify(f.geometry))
      };
    });
    outputLayer = createVectorLayer(params.outputName || `${inLayer.name}_Near`, turf.featureCollection(outFeats));
    summaryMessage = `Calculated nearest distances for ${outFeats.length} features.`;
  }

  else if (toolId === 'dem_aspect') {
    const rLayer = getRasterLayer(params.inputRaster);
    if (!rLayer) throw new Error('Select a valid Raster / DEM layer.');
    const r = rLayer.raster;
    const outGrid = [];
    for (let y = 0; y < r.rows; y++) {
      const row = [];
      for (let x = 0; x < r.cols; x++) {
        const xm = Math.max(0, x - 1), xp = Math.min(r.cols - 1, x + 1);
        const ym = Math.max(0, y - 1), yp = Math.min(r.rows - 1, y + 1);
        const dzdx = (r.data[y][xp] - r.data[y][xm]) / 2;
        const dzdy = (r.data[yp][x] - r.data[ym][x]) / 2;
        let deg = (Math.atan2(dzdy, -dzdx) * 180) / Math.PI;
        deg = deg < 0 ? 90 - deg : deg > 90 ? 450 - deg : 90 - deg;
        row.push(Number(((deg + 360) % 360).toFixed(1)));
      }
      outGrid.push(row);
    }
    outputLayer = createRasterLayer(params.outputName || `${rLayer.name}_Aspect`, { ...r, data: outGrid, unit: 'degrees' }, { mode: 'geodemia' });
    summaryMessage = `Computed compass Aspect (0–360°) from ${rLayer.name}.`;
  }

  else if (toolId === 'dem_flow_dir' || toolId === 'dem_flow_accum') {
    const rLayer = getRasterLayer(params.inputRaster);
    if (!rLayer) throw new Error('Select a valid Raster / DEM layer.');
    const r = rLayer.raster;
    const dirs = [[0, 1, 1], [1, 1, 2], [1, 0, 4], [1, -1, 8], [0, -1, 16], [-1, -1, 32], [-1, 0, 64], [-1, 1, 128]];
    const flowDir = Array.from({ length: r.rows }, () => new Array(r.cols).fill(0));
    const nextCell = Array.from({ length: r.rows }, () => new Array(r.cols).fill(null));
    for (let y = 0; y < r.rows; y++) {
      for (let x = 0; x < r.cols; x++) {
        let maxDrop = 0, bestCode = 1, bestTarget = null;
        for (const [dy, dx, code] of dirs) {
          const ny = y + dy, nx = x + dx;
          if (ny < 0 || ny >= r.rows || nx < 0 || nx >= r.cols) continue;
          const dist = dy !== 0 && dx !== 0 ? Math.SQRT2 : 1;
          const drop = (r.data[y][x] - r.data[ny][nx]) / dist;
          if (drop > maxDrop) { maxDrop = drop; bestCode = code; bestTarget = [ny, nx]; }
        }
        flowDir[y][x] = bestCode;
        nextCell[y][x] = bestTarget;
      }
    }
    if (toolId === 'dem_flow_dir') {
      outputLayer = createRasterLayer(params.outputName || `${rLayer.name}_FlowDir`, { ...r, data: flowDir, unit: 'D8 code' }, { mode: 'geodemia' });
      summaryMessage = `Computed D8 Flow Direction grid from ${rLayer.name}.`;
    } else {
      const accum = Array.from({ length: r.rows }, () => new Array(r.cols).fill(1));
      const cells = [];
      for (let y = 0; y < r.rows; y++) for (let x = 0; x < r.cols; x++) cells.push([r.data[y][x], y, x]);
      cells.sort((a, b) => b[0] - a[0]);
      for (const [, y, x] of cells) {
        const tgt = nextCell[y][x];
        if (tgt) accum[tgt[0]][tgt[1]] += accum[y][x];
      }
      const logGrid = accum.map((row) => row.map((v) => Number(Math.log10(v).toFixed(2))));
      outputLayer = createRasterLayer(params.outputName || `${rLayer.name}_FlowAccum`, { ...r, data: logGrid, unit: 'log10(cells)' }, { mode: 'hydrology' });
      summaryMessage = `Computed D8 Flow Accumulation from ${rLayer.name}.`;
    }
  }

  else if (toolId === 'zonal_stats') {
    const zoneLayer = getVectorLayer(params.inputLayer);
    const rLayer = getRasterLayer(params.inputRaster);
    if (!zoneLayer || !rLayer) throw new Error('Select both a polygon Zone Layer and a Raster Layer.');
    const r = rLayer.raster;
    const dx = (r.bounds[2] - r.bounds[0]) / r.cols;
    const dy = (r.bounds[3] - r.bounds[1]) / r.rows;
    const outFeats = zoneLayer.data.features.map((zf) => {
      const vals = [];
      for (let row = 0; row < r.rows; row++) {
        const lat = r.bounds[3] - (row + 0.5) * dy;
        for (let col = 0; col < r.cols; col++) {
          const lon = r.bounds[0] + (col + 0.5) * dx;
          try {
            if (turf.booleanPointInPolygon([lon, lat], zf)) {
              const v = r.data[row][col];
              if (v !== r.noData && Number.isFinite(v)) vals.push(v);
            }
          } catch {}
        }
      }
      const cnt = vals.length;
      const sum = vals.reduce((a, b) => a + b, 0);
      const min = cnt ? Math.min(...vals) : 0;
      const max = cnt ? Math.max(...vals) : 0;
      const mean = cnt ? sum / cnt : 0;
      return {
        type: 'Feature',
        properties: {
          ...zf.properties,
          ZONE_COUNT: cnt,
          RASTER_MIN: Number(min.toFixed(2)),
          RASTER_MAX: Number(max.toFixed(2)),
          RASTER_MEAN: Number(mean.toFixed(2)),
          RASTER_SUM: Number(sum.toFixed(1))
        },
        geometry: JSON.parse(JSON.stringify(zf.geometry))
      };
    });
    outputLayer = createVectorLayer(params.outputName || `${zoneLayer.name}_ZonalStats`, turf.featureCollection(outFeats));
    summaryMessage = `Computed Zonal Statistics for ${outFeats.length} zone(s) against ${rLayer.name}.`;
  }

  const elapsedMs = Math.round(performance.now() - t0);
  if (outputLayer) {
    state.layers.unshift(outputLayer);
    state.activeLayerId = outputLayer.id;
    state.dirty = true;
  }

  const record = {
    id: `gp_${Date.now()}`,
    toolId,
    timestamp: new Date().toLocaleTimeString(),
    durationMs: elapsedMs,
    status: 'Succeeded',
    message: summaryMessage,
    outputLayerId: outputLayer?.id || null
  };
  state.gpResults.unshift(record);
  return record;
}

export function sampleElevationProfile(points, steps = 60) {
  if (!points || points.length < 2) return [];
  const rLayer = state.layers.find((l) => l.kind === 'raster' && l.visible) || state.layers.find((l) => l.kind === 'raster');
  if (!rLayer) return [];
  const r = rLayer.raster;
  const line = window.turf.lineString(points);
  const totalKm = window.turf.length(line, { units: 'kilometers' });
  const samples = [];
  for (let i = 0; i <= steps; i++) {
    const distKm = (i / steps) * totalKm;
    const pt = window.turf.along(line, distKm, { units: 'kilometers' }).geometry.coordinates;
    const [lon, lat] = pt;
    let elev = null;
    if (lon >= r.bounds[0] && lon <= r.bounds[2] && lat >= r.bounds[1] && lat <= r.bounds[3]) {
      const col = Math.min(r.cols - 1, Math.max(0, Math.floor(((lon - r.bounds[0]) / (r.bounds[2] - r.bounds[0])) * r.cols)));
      const row = Math.min(r.rows - 1, Math.max(0, Math.floor(((r.bounds[3] - lat) / (r.bounds[3] - r.bounds[1])) * r.rows)));
      elev = r.data[row][col];
    }
    samples.push({ ratio: i / steps, distKm, lon, lat, elev });
  }
  return samples;
}
