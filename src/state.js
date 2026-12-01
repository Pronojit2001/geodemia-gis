// Central State & Spatial Reference Engine for Geodemia GIS

export const GEODEMIA_PALETTES = {
  geodemia: ['#192E5B', '#4632DA', '#0576F8', '#06D9FA', '#7EAC63'],
  hydrology: ['#E0F7FA', '#80DEEA', '#26C6DA', '#00838F', '#192E5B'],
  terrain: ['#2E7D32', '#7EAC63', '#DCE775', '#FFB74D', '#8D6E63', '#FFFFFF'],
  risk: ['#7EAC63', '#D4E157', '#FFEE58', '#FFA726', '#D9534F'],
  indigo: ['#EDE9FE', '#C4B5FD', '#8B5CF6', '#4632DA', '#192E5B']
};

export const CRS_DEFS = {
  'EPSG:4326': {
    code: 'EPSG:4326',
    name: 'WGS 84 (Geographic)',
    unit: 'deg',
    proj4: '+proj=longlat +datum=WGS84 +no_defs'
  },
  'EPSG:3857': {
    code: 'EPSG:3857',
    name: 'WGS 84 / Web Mercator',
    unit: 'm',
    proj4: '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs'
  },
  'EPSG:32613': {
    code: 'EPSG:32613',
    name: 'WGS 84 / UTM Zone 13N',
    unit: 'm',
    proj4: '+proj=utm +zone=13 +datum=WGS84 +units=m +no_defs'
  }
};

// Register CRS definitions in proj4
if (typeof window !== 'undefined' && window.proj4) {
  Object.values(CRS_DEFS).forEach((c) => {
    window.proj4.defs(c.code, c.proj4);
  });
}

let layerUid = 1;
export function nextLayerId() {
  return `layer_${layerUid++}`;
}

export const state = {
  projectPath: null,
  projectName: 'Untitled.gmx',
  dirty: false,
  theme: 'light',
  crs: 'EPSG:4326',
  viewMode: 'data', // 'data' | 'scene' | 'layout' | 'chart' | 'catalog'
  basemap: 'geodemia-light',
  showGrid: true,
  paused: false,
  coordFormat: 'DD', // 'DD' | 'DMS'

  // Viewport world bounds in current CRS: { minX, minY, maxX, maxY }
  extent: { minX: -65, minY: -32, maxX: 135, maxY: 65 },
  extentHistory: [],
  extentHistIdx: -1,

  // Active tool & TOC
  activeTool: 'pan',
  tocMode: 'order',
  activeLayerId: null,
  attrLayerId: null,
  attrFilterSelected: false,
  attrSearch: '',
  attrSort: { field: null, asc: true },

  // Layers & Graphics
  layers: [],
  graphics: [],
  bookmarks: [],

  // Swipe Compare Tool
  swipe: {
    enabled: false,
    x: 0.5,
    layerId: null
  },

  // Exploratory Elevation Profile
  elevationProfile: {
    points: [],
    finished: false,
    samples: [],
    hoverRatio: null
  },

  // Chart View
  chartConfig: {
    layerId: null,
    type: 'bar', // 'bar' | 'hist' | 'scatter'
    field: '',
    yField: ''
  },

  // Geoprocessing Environments
  gpEnv: {
    clipToExtent: false,
    useSelectedOnly: false
  },

  // Editing
  editing: {
    active: false,
    snapping: true,
    targetLayerId: null,
    sketchPoints: [],
    selectedVertex: null
  },

  // Measure
  measure: {
    mode: 'line',
    unit: 'km',
    points: [],
    finished: false
  },

  // Layout View state
  pageSetup: {
    size: 'A4',
    orientation: 'landscape'
  },
  layoutZoom: 1.0,
  layoutPan: { x: 0, y: 0 },
  layoutElements: [
    { id: 'el_frame', type: 'dataframe', x: 0.06, y: 0.14, w: 0.66, h: 0.76 },
    { id: 'el_title', type: 'title', text: 'Geodemia GIS Map', x: 0.06, y: 0.04, w: 0.66, h: 0.07, fontSize: 20 },
    { id: 'el_legend', type: 'legend', x: 0.75, y: 0.14, w: 0.20, h: 0.45 },
    { id: 'el_north', type: 'north', x: 0.81, y: 0.63, w: 0.08, h: 0.12 },
    { id: 'el_scalebar', type: 'scalebar', x: 0.74, y: 0.79, w: 0.21, h: 0.08 },
    { id: 'el_neatline', type: 'neatline', x: 0.03, y: 0.02, w: 0.94, h: 0.96 }
  ],
  selectedLayoutElId: null,

  // 3D Scene state
  scene3d: {
    mode: 'globe', // 'globe' | 'local'
    yaw: 1.25,
    pitch: 0.38,
    zoom: 1.15,
    exaggeration: 2.2,
    wireframe: false,
    extrudeField: ''
  },

  // Undo/Redo & Results
  undoStack: [],
  redoStack: [],
  clipboardFeatures: [],
  gpResults: [],
  catalogRoots: [],
  connectedFolders: [],
  flashFeature: null
};

export function projectCoord(lon, lat, targetCrs = state.crs) {
  if (targetCrs === 'EPSG:4326') return [lon, lat];
  if (window.proj4) {
    try {
      return window.proj4('EPSG:4326', targetCrs, [lon, lat]);
    } catch {
      return [lon, lat];
    }
  }
  return [lon, lat];
}

export function unprojectCoord(x, y, sourceCrs = state.crs) {
  if (sourceCrs === 'EPSG:4326') return [x, y];
  if (window.proj4) {
    try {
      return window.proj4(sourceCrs, 'EPSG:4326', [x, y]);
    } catch {
      return [x, y];
    }
  }
  return [x, y];
}

export function convertExtent(ext, fromCrs, toCrs) {
  if (fromCrs === toCrs) return { ...ext };
  const p1 = window.proj4(fromCrs, toCrs, [ext.minX, ext.minY]);
  const p2 = window.proj4(fromCrs, toCrs, [ext.maxX, ext.maxY]);
  return {
    minX: Math.min(p1[0], p2[0]),
    minY: Math.min(p1[1], p2[1]),
    maxX: Math.max(p1[0], p2[0]),
    maxY: Math.max(p1[1], p2[1])
  };
}

export function formatDMS(val, isLat) {
  const dir = isLat ? (val >= 0 ? 'N' : 'S') : (val >= 0 ? 'E' : 'W');
  const abs = Math.abs(val);
  const d = Math.floor(abs);
  const mFloat = (abs - d) * 60;
  const m = Math.floor(mFloat);
  const s = ((mFloat - m) * 60).toFixed(1);
  return `${d}°${String(m).padStart(2, '0')}'${s}"${dir}`;
}

export function inferGeomType(geojson) {
  const feats = geojson?.features || [];
  for (const f of feats) {
    const t = f?.geometry?.type;
    if (!t) continue;
    if (t.includes('Point')) return 'point';
    if (t.includes('Line')) return 'line';
    if (t.includes('Polygon')) return 'polygon';
  }
  return 'polygon';
}

export function createVectorLayer(name, geojson, opts = {}) {
  const fc = {
    type: 'FeatureCollection',
    features: (geojson.features || []).map((f, i) => ({
      type: 'Feature',
      _uid: f._uid || `f_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      properties: { OBJECTID: i + 1, ...(f.properties || {}) },
      geometry: f.geometry
    }))
  };
  const geomType = opts.geomType || inferGeomType(fc);
  const defaultPalette = ['#4632DA', '#0576F8', '#7EAC63', '#192E5B', '#06D9FA', '#E69A28'];
  const color = opts.color || defaultPalette[(state.layers.length) % defaultPalette.length];

  return {
    id: opts.id || nextLayerId(),
    name,
    kind: 'vector',
    geomType,
    visible: opts.visible !== undefined ? opts.visible : true,
    selectable: opts.selectable !== undefined ? opts.selectable : true,
    sourcePath: opts.sourcePath || 'In-Memory Layer',
    crs: 'EPSG:4326',
    data: fc,
    selectedUids: new Set(),
    definitionQuery: opts.definitionQuery || '',
    symbology: opts.symbology || {
      mode: 'single', // 'single' | 'categorized' | 'graduated'
      field: '',
      palette: 'geodemia',
      classes: 5,
      method: 'quantile', // 'quantile' | 'equal'
      fillColor: color,
      strokeColor: geomType === 'polygon' ? '#192E5B' : color,
      strokeWidth: geomType === 'line' ? 2.4 : 1.3,
      pointSize: 6,
      opacity: geomType === 'polygon' ? 0.55 : 0.92,
      lineDash: 'solid', // 'solid' | 'dash' | 'dot'
      rules: [] // computed rules for categorized / graduated
    },
    labeling: opts.labeling || {
      enabled: false,
      field: Object.keys(fc.features[0]?.properties || {})[1] || 'OBJECTID',
      color: '#192E5B',
      fontSize: 11,
      halo: true
    }
  };
}

export function createRasterLayer(name, rasterObj, opts = {}) {
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (const row of rasterObj.data) {
    for (const v of row) {
      if (v === rasterObj.noData || v == null || Number.isNaN(v)) continue;
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
  }
  if (!Number.isFinite(minVal)) { minVal = 0; maxVal = 100; }

  return {
    id: opts.id || nextLayerId(),
    name,
    kind: 'raster',
    geomType: 'raster',
    visible: opts.visible !== undefined ? opts.visible : true,
    selectable: false,
    sourcePath: opts.sourcePath || 'In-Memory Raster',
    crs: rasterObj.crs || 'EPSG:4326',
    raster: {
      ...rasterObj,
      minVal,
      maxVal
    },
    symbology: opts.symbology || {
      mode: opts.mode || 'terrain', // 'terrain' | 'hillshade' | 'slope' | 'geodemia' | 'hydrology' | 'gray'
      opacity: opts.opacity !== undefined ? opts.opacity : 0.82,
      azimuth: 315,
      altitude: 45
    }
  };
}

export function pushUndo(label) {
  const snapshot = {
    label,
    layers: state.layers.map((l) => ({
      ...l,
      selectedUids: Array.from(l.selectedUids || []),
      data: l.data ? JSON.parse(JSON.stringify(l.data)) : undefined,
      symbology: JSON.parse(JSON.stringify(l.symbology)),
      labeling: l.labeling ? JSON.parse(JSON.stringify(l.labeling)) : undefined
    })),
    graphics: JSON.parse(JSON.stringify(state.graphics))
  };
  state.undoStack.push(snapshot);
  if (state.undoStack.length > 25) state.undoStack.shift();
  state.redoStack = [];
  state.dirty = true;
}

export function restoreSnapshot(snap) {
  state.layers = snap.layers.map((l) => ({
    ...l,
    selectedUids: new Set(l.selectedUids || [])
  }));
  state.graphics = JSON.parse(JSON.stringify(snap.graphics || []));
}

export function pushExtentHistory(ext) {
  const cur = state.extentHistory[state.extentHistIdx];
  if (cur && Math.abs(cur.minX - ext.minX) < 1e-9 && Math.abs(cur.maxX - ext.maxX) < 1e-9) return;
  state.extentHistory = state.extentHistory.slice(0, state.extentHistIdx + 1);
  state.extentHistory.push({ ...ext });
  if (state.extentHistory.length > 40) state.extentHistory.shift();
  state.extentHistIdx = state.extentHistory.length - 1;
}
