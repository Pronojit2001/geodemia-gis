// Main Application Controller for Geodemia GIS

import {
  state,
  CRS_DEFS,
  GEODEMIA_PALETTES,
  projectCoord,
  unprojectCoord,
  formatDMS,
  createVectorLayer,
  pushUndo,
  restoreSnapshot,
  pushExtentHistory
} from './state.js';
import {
  loadLayerFromPath,
  serializeProject,
  loadProjectDocument,
  layerToGeoJSONString,
  layerToCSVString
} from './formats.js';
import {
  computeSymbologyRules,
  createTransform,
  computeMapScale,
  renderMapFrame,
  renderLayoutView,
  render3DScene,
  renderChartView,
  renderOverviewMap,
  renderMagnifierWindow,
  getFullDataExtent,
  exportMapToSVG
} from './renderer.js';
import { ICONS } from './icons.js';
import {
  TOOLBOX_CATALOG,
  evaluateWhereClause,
  runGeoprocessingTool,
  sampleElevationProfile
} from './geoprocessing.js';
import {
  openModal,
  closeModal,
  showLayerPropertiesDialog,
  showSelectByAttributesDialog,
  showSelectByLocationDialog,
  showGeoprocessingDialog,
  buildGeoprocessingForm,
  executeGeoprocessingFromForm,
  showFieldCalculatorDialog,
  showAddFieldDialog,
  showFieldStatisticsDialog,
  showCRSDialog,
  showGoToXYDialog,
  showFindFeaturesDialog,
  showBookmarksDialog,
  showPageSetupDialog,
  showAddXYDialog,
  showJoinDataDialog,
  showNewFeatureLayerDialog,
  showAboutDialog
} from './dialogs.js';

const canvas = document.getElementById('mapCanvas');
const ctx = canvas.getContext('2d');
const overviewCanvas = document.getElementById('overviewCanvas');
const magnifierCanvas = document.getElementById('magnifierCanvas');
let attrActiveRowIdx = 0;

let activeTransform = null;
let lastPageRect = null;
let dragState = null; // { type, startX, startY, curX, curY, startExt, targetEl, dragFeature }
let hoverWorld = null;
let drawRubberPoints = [];

// ---------- Toast & UI Helpers ----------
export function toast(msg) {
  const box = document.getElementById('toastBox');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

function updateHeaderTitle() {
  document.getElementById('docTitleLabel').textContent = state.projectName + (state.dirty ? ' *' : '');
}

function updateBookmarksMenu() {
  const menu = document.getElementById('bookmarksMenuDropdown');
  if (!menu) return;
  menu.querySelectorAll('.bm-dynamic').forEach((e) => e.remove());
  state.bookmarks.forEach((bm) => {
    const item = document.createElement('div');
    item.className = 'dropdown-item bm-dynamic';
    item.innerHTML = `<span>&#128278; ${bm.name}</span>`;
    item.onclick = () => {
      state.extent = { ...bm.extent };
      pushExtentHistory(state.extent);
      redraw();
    };
    menu.appendChild(item);
  });
}

function updateStatusBar() {
  const totalSel = state.layers.reduce((acc, l) => acc + (l.selectedUids?.size || 0), 0);
  document.getElementById('statusSelectedPill').textContent = `Selected: ${totalSel}`;
  document.getElementById('statusCrs').textContent = `${CRS_DEFS[state.crs]?.name || state.crs}`;
  document.getElementById('tocCrsBtn').textContent = state.crs;

  const w = canvas.clientWidth || 800;
  const scale = computeMapScale(state.extent, w);
  document.getElementById('statusScale').textContent = `1 : ${scale.toLocaleString()}`;

  const badge = document.getElementById('statusDrawingBadge');
  badge.innerHTML = state.paused ? '&#10074;&#10074; Paused' : '&#9679; Active';
  badge.style.color = state.paused ? '#E69A28' : '#7EAC63';
}

// ---------- Canvas Redraw ----------
function redraw() {
  const wrap = document.getElementById('viewportWrap');
  const dpr = window.devicePixelRatio || 1;
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  if (!w || !h) return;

  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (state.viewMode === 'data') {
    activeTransform = renderMapFrame(ctx, { x: 0, y: 0, w, h }, state.extent, redraw, evaluateWhereClause);
    drawInteractiveOverlays();
  } else if (state.viewMode === 'scene') {
    render3DScene(ctx, w, h);
  } else if (state.viewMode === 'chart') {
    renderChartView(ctx, w, h);
  } else {
    lastPageRect = renderLayoutView(ctx, w, h, redraw, evaluateWhereClause);
  }

  if (!document.getElementById('overviewHud').classList.contains('hidden')) {
    renderOverviewMap(overviewCanvas);
  }
  updateContextualTabs();
  updateStatusBar();
  updateHeaderTitle();
}

function drawInteractiveOverlays() {
  if (!activeTransform) return;

  // Rubberband zoom/select box
  if (dragState && (dragState.type === 'box-zoom-in' || dragState.type === 'box-zoom-out' || dragState.type === 'box-select')) {
    const x = Math.min(dragState.startX, dragState.curX);
    const y = Math.min(dragState.startY, dragState.curY);
    const w = Math.abs(dragState.curX - dragState.startX);
    const h = Math.abs(dragState.curY - dragState.startY);
    ctx.save();
    ctx.fillStyle = dragState.type === 'box-select' ? 'rgba(6, 217, 250, 0.18)' : 'rgba(70, 50, 218, 0.16)';
    ctx.strokeStyle = dragState.type === 'box-select' ? '#06D9FA' : '#4632DA';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 3]);
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  // Measure path
  if (state.activeTool === 'measure' && state.measure.points.length) {
    const pts = [...state.measure.points];
    if (!state.measure.finished && hoverWorld) {
      const [lon, lat] = unprojectCoord(hoverWorld[0], hoverWorld[1]);
      pts.push([lon, lat]);
    }
    ctx.save();
    ctx.strokeStyle = '#4632DA';
    ctx.fillStyle = 'rgba(6, 217, 250, 0.22)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const [wx, wy] = projectCoord(p[0], p[1]);
      const [sx, sy] = activeTransform.toScreen(wx, wy);
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    if (state.measure.mode === 'area' && pts.length >= 3) {
      ctx.closePath();
      ctx.fill();
    }
    ctx.stroke();
    pts.forEach((p) => {
      const [wx, wy] = projectCoord(p[0], p[1]);
      const [sx, sy] = activeTransform.toScreen(wx, wy);
      ctx.beginPath();
      ctx.arc(sx, sy, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#06D9FA';
      ctx.fill();
      ctx.stroke();
    });
    ctx.restore();
    updateMeasureHud(pts);
  }

  // Sketch / Draw rubberband
  const sketchPts = state.editing.active && state.activeTool === 'create-feature'
    ? state.editing.sketchPoints
    : drawRubberPoints;
  if (sketchPts.length) {
    const pts = [...sketchPts];
    if (hoverWorld) {
      const [lon, lat] = unprojectCoord(hoverWorld[0], hoverWorld[1]);
      pts.push([lon, lat]);
    }
    ctx.save();
    ctx.strokeStyle = '#06D9FA';
    ctx.fillStyle = 'rgba(70, 50, 218, 0.2)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const [wx, wy] = projectCoord(p[0], p[1]);
      const [sx, sy] = activeTransform.toScreen(wx, wy);
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.stroke();
    pts.forEach((p) => {
      const [wx, wy] = projectCoord(p[0], p[1]);
      const [sx, sy] = activeTransform.toScreen(wx, wy);
      ctx.fillStyle = '#4632DA';
      ctx.fillRect(sx - 3, sy - 3, 6, 6);
    });
    ctx.restore();
  }

  // Elevation Profile transect overlay
  if (state.activeTool === 'elev-profile' && state.elevationProfile.points.length) {
    const pts = [...state.elevationProfile.points];
    if (!state.elevationProfile.finished && hoverWorld) {
      const [lon, lat] = unprojectCoord(hoverWorld[0], hoverWorld[1]);
      pts.push([lon, lat]);
    }
    ctx.save();
    ctx.strokeStyle = '#E69A28';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const [wx, wy] = projectCoord(p[0], p[1]);
      const [sx, sy] = activeTransform.toScreen(wx, wy);
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.stroke();
    pts.forEach((p) => {
      const [wx, wy] = projectCoord(p[0], p[1]);
      const [sx, sy] = activeTransform.toScreen(wx, wy);
      ctx.beginPath();
      ctx.arc(sx, sy, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#06D9FA';
      ctx.fill();
      ctx.stroke();
    });
    if (state.elevationProfile.hoverRatio !== null && state.elevationProfile.samples.length) {
      const idx = Math.min(
        state.elevationProfile.samples.length - 1,
        Math.max(0, Math.round(state.elevationProfile.hoverRatio * (state.elevationProfile.samples.length - 1)))
      );
      const sp = state.elevationProfile.samples[idx];
      if (sp) {
        const [wx, wy] = projectCoord(sp.lon, sp.lat);
        const [sx, sy] = activeTransform.toScreen(wx, wy);
        ctx.beginPath();
        ctx.arc(sx, sy, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = '#4632DA';
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}

function drawElevationProfileChart() {
  const elevCanvas = document.getElementById('elevProfileCanvas');
  const statsEl = document.getElementById('elevStatsLine');
  if (!elevCanvas || !statsEl) return;
  const ectx = elevCanvas.getContext('2d');
  const w = elevCanvas.width;
  const h = elevCanvas.height;
  ectx.clearRect(0, 0, w, h);

  const valid = state.elevationProfile.samples.filter((s) => s.elev !== null && Number.isFinite(s.elev));
  if (!valid.length) {
    statsEl.textContent = 'No DEM/Raster values underneath transect line.';
    return;
  }
  const elevs = valid.map((s) => s.elev);
  const minE = Math.min(...elevs);
  const maxE = Math.max(...elevs);
  const spanE = maxE - minE || 1;
  const totalKm = state.elevationProfile.samples[state.elevationProfile.samples.length - 1]?.distKm || 0;
  statsEl.textContent = `Distance: ${totalKm.toFixed(2)} km | Min: ${minE.toFixed(1)} m | Max: ${maxE.toFixed(1)} m | Relief: ${(maxE - minE).toFixed(1)} m`;

  const pad = { l: 42, r: 12, t: 12, b: 22 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;

  ectx.strokeStyle = '#CBD5E1';
  ectx.lineWidth = 1;
  ectx.beginPath();
  ectx.moveTo(pad.l, pad.t);
  ectx.lineTo(pad.l, pad.t + ph);
  ectx.lineTo(pad.l + pw, pad.t + ph);
  ectx.stroke();

  const samples = state.elevationProfile.samples;
  ectx.beginPath();
  let started = false;
  samples.forEach((s) => {
    if (s.elev === null) return;
    const x = pad.l + s.ratio * pw;
    const y = pad.t + ph - ((s.elev - minE) / spanE) * ph;
    if (!started) {
      ectx.moveTo(x, pad.t + ph);
      ectx.lineTo(x, y);
      started = true;
    } else {
      ectx.lineTo(x, y);
    }
  });
  const lastValid = valid[valid.length - 1];
  ectx.lineTo(pad.l + lastValid.ratio * pw, pad.t + ph);
  ectx.closePath();
  const grad = ectx.createLinearGradient(0, pad.t, 0, pad.t + ph);
  grad.addColorStop(0, 'rgba(6, 217, 250, 0.45)');
  grad.addColorStop(1, 'rgba(70, 50, 218, 0.08)');
  ectx.fillStyle = grad;
  ectx.fill();

  ectx.beginPath();
  started = false;
  samples.forEach((s) => {
    if (s.elev === null) return;
    const x = pad.l + s.ratio * pw;
    const y = pad.t + ph - ((s.elev - minE) / spanE) * ph;
    if (!started) { ectx.moveTo(x, y); started = true; }
    else ectx.lineTo(x, y);
  });
  ectx.strokeStyle = '#4632DA';
  ectx.lineWidth = 2;
  ectx.stroke();

  ectx.fillStyle = '#475569';
  ectx.font = '10px Montserrat, sans-serif';
  ectx.textAlign = 'right';
  ectx.fillText(`${Math.round(maxE)}m`, pad.l - 4, pad.t + 8);
  ectx.fillText(`${Math.round(minE)}m`, pad.l - 4, pad.t + ph);
}

function updateContextualTabs() {
  const activeLayer = state.layers.find((l) => l.id === state.activeLayerId);
  const cFeat = document.getElementById('ctab-feature');
  const cRast = document.getElementById('ctab-raster');
  const cLay = document.getElementById('ctab-layout');
  if (cFeat) cFeat.classList.toggle('hidden', activeLayer?.kind !== 'vector');
  if (cRast) cRast.classList.toggle('hidden', activeLayer?.kind !== 'raster');
  if (cLay) cLay.classList.toggle('hidden', state.viewMode !== 'layout');

  const activeTab = document.querySelector('.ribbon-tab.active');
  if (activeTab && activeTab.classList.contains('hidden')) {
    document.querySelector('.ribbon-tab[data-rtab="map"]')?.click();
  }
}

function updateMeasureHud(pts) {
  const out = document.getElementById('measureOutput');
  if (pts.length < 2) {
    out.textContent = 'Click points on the map. Double-click to finish.';
    return;
  }
  const turf = window.turf;
  const line = turf.lineString(pts);
  const km = turf.length(line, { units: 'kilometers' });
  const unit = state.measure.unit;
  let distStr = `${km.toFixed(3)} km`;
  if (unit === 'm') distStr = `${(km * 1000).toFixed(1)} m`;
  else if (unit === 'mi') distStr = `${(km * 0.621371).toFixed(3)} mi`;

  let areaStr = '';
  if (state.measure.mode === 'area' && pts.length >= 3) {
    const ring = [...pts, pts[0]];
    const sqM = turf.area(turf.polygon([ring]));
    if (unit === 'km') areaStr = `\nArea: ${(sqM / 1e6).toFixed(3)} km²`;
    else if (unit === 'm') areaStr = `\nArea: ${(sqM / 10000).toFixed(2)} ha (${Math.round(sqM)} m²)`;
    else areaStr = `\nArea: ${(sqM / 2589988.11).toFixed(3)} mi²`;
  }
  out.textContent = `Length: ${distStr}${areaStr}`;
}

// ---------- Table of Contents (TOC) ----------
function renderTOC() {
  const container = document.getElementById('tocLayersList');
  container.innerHTML = '';

  const layersToRender = state.tocMode === 'visibility'
    ? [...state.layers].sort((a, b) => Number(b.visible) - Number(a.visible))
    : state.layers;

  if (!layersToRender.length) {
    container.innerHTML = '<div style="padding:12px;color:var(--geo-text-muted);font-size:11px;">No layers loaded. Click <b>+ Add Data</b> or browse <b>Catalog</b>.</div>';
    return;
  }

  layersToRender.forEach((layer) => {
    const idx = state.layers.indexOf(layer);
    const card = document.createElement('div');
    card.className = `toc-layer ${state.activeLayerId === layer.id ? 'selected' : ''}`;
    card.draggable = state.tocMode === 'order';

    const head = document.createElement('div');
    head.className = 'toc-layer-head';

    const expBtn = document.createElement('button');
    expBtn.className = 'toc-expand-btn';
    expBtn.textContent = layer._collapsed ? '+' : '−';
    expBtn.title = 'Expand / Collapse Legend';
    expBtn.onclick = (e) => {
      e.stopPropagation();
      layer._collapsed = !layer._collapsed;
      renderTOC();
    };

    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = state.tocMode === 'selection' ? layer.selectable : layer.visible;
    chk.title = state.tocMode === 'selection' ? 'Toggle Selectable' : 'Toggle Visibility';
    chk.onclick = (e) => {
      e.stopPropagation();
      if (state.tocMode === 'selection') layer.selectable = chk.checked;
      else layer.visible = chk.checked;
      redraw();
    };

    const nameSpan = document.createElement('span');
    nameSpan.className = 'toc-layer-name';
    nameSpan.textContent = layer.name;

    const countSpan = document.createElement('span');
    countSpan.className = 'toc-layer-count';
    countSpan.textContent = layer.kind === 'raster' ? 'DEM' : layer.data.features.length;

    const acts = document.createElement('div');
    acts.className = 'toc-layer-actions';
    acts.innerHTML = `
      <button class="mini-icon-btn" title="Move Up">&#9650;</button>
      <button class="mini-icon-btn" title="Move Down">&#9660;</button>
    `;
    const [upBtn, dnBtn] = acts.querySelectorAll('button');
    upBtn.onclick = (e) => {
      e.stopPropagation();
      if (idx > 0) {
        [state.layers[idx - 1], state.layers[idx]] = [state.layers[idx], state.layers[idx - 1]];
        refreshAll();
      }
    };
    dnBtn.onclick = (e) => {
      e.stopPropagation();
      if (idx < state.layers.length - 1) {
        [state.layers[idx + 1], state.layers[idx]] = [state.layers[idx], state.layers[idx + 1]];
        refreshAll();
      }
    };

    head.append(expBtn, chk, nameSpan, countSpan, acts);
    head.onclick = () => {
      state.activeLayerId = layer.id;
      if (layer.kind === 'vector') state.attrLayerId = layer.id;
      renderTOC();
      renderAttributeTable();
    };
    head.ondblclick = () => showLayerPropertiesDialog(layer, dialogHooks);
    head.oncontextmenu = (e) => {
      e.preventDefault();
      state.activeLayerId = layer.id;
      showLayerContextMenu(e.clientX, e.clientY, layer);
    };

    card.appendChild(head);

    // Sub-info / Legend swatch
    const legend = document.createElement('div');
    legend.className = `toc-legend ${layer._collapsed ? 'collapsed' : ''}`;
    if (state.tocMode === 'source') {
      legend.textContent = layer.sourcePath;
    } else if (layer.kind === 'raster') {
      legend.innerHTML = `
        <div class="legend-item">
          <span class="legend-swatch" style="background:linear-gradient(90deg,#2E7D32,#DCE775,#8D6E63);width:26px;"></span>
          <span>${layer.raster.minVal} – ${layer.raster.maxVal} ${layer.raster.unit}</span>
        </div>`;
    } else if (layer.symbology.mode === 'single' || !layer.symbology.rules?.length) {
      const cls = layer.geomType === 'point' ? 'point' : layer.geomType === 'line' ? 'line' : '';
      legend.innerHTML = `
        <div class="legend-item">
          <span class="legend-swatch ${cls}" style="background:${layer.symbology.fillColor};border-color:${layer.symbology.strokeColor};"></span>
          <span>${layer.geomType.toUpperCase()} Symbol</span>
        </div>`;
    } else {
      legend.innerHTML = `<div style="margin-bottom:2px;font-weight:600;">${layer.symbology.field}</div>` +
        layer.symbology.rules.slice(0, 6).map((r) => `
          <div class="legend-item">
            <span class="legend-swatch ${layer.geomType === 'point' ? 'point' : layer.geomType === 'line' ? 'line' : ''}" style="background:${r.color};"></span>
            <span>${r.label}</span>
          </div>`).join('');
    }
    card.appendChild(legend);

    // Drag reorder
    card.ondragstart = (e) => e.dataTransfer.setData('text/plain', layer.id);
    card.ondragover = (e) => e.preventDefault();
    card.ondrop = (e) => {
      e.preventDefault();
      const srcId = e.dataTransfer.getData('text/plain');
      const fromIdx = state.layers.findIndex((l) => l.id === srcId);
      const toIdx = state.layers.findIndex((l) => l.id === layer.id);
      if (fromIdx !== -1 && toIdx !== -1 && fromIdx !== toIdx) {
        const [moved] = state.layers.splice(fromIdx, 1);
        state.layers.splice(toIdx, 0, moved);
        refreshAll();
      }
    };

    container.appendChild(card);
  });
}

function showLayerContextMenu(x, y, layer) {
  const cm = document.getElementById('layerContextMenu');
  const items = [
    layer.kind === 'vector' ? { label: 'Open Attribute Table', fn: () => { state.attrLayerId = layer.id; openBottomPanel('attr'); } } : null,
    layer.kind === 'vector' ? { label: 'Joins and Relates -> Join...', fn: () => showJoinDataDialog(layer, dialogHooks) } : null,
    { label: 'Zoom To Layer', fn: () => zoomToLayer(layer) },
    layer.kind === 'vector' ? { label: `${layer.labeling.enabled ? 'Disable' : 'Enable'} Labels`, fn: () => { layer.labeling.enabled = !layer.labeling.enabled; redraw(); } } : null,
    layer.kind === 'vector' ? { label: 'Select All Features', fn: () => { layer.data.features.forEach((f) => layer.selectedUids.add(f._uid)); refreshAll(); } } : null,
    layer.kind === 'vector' ? { label: 'Clear Selection', fn: () => { layer.selectedUids.clear(); refreshAll(); } } : null,
    layer.kind === 'vector' && layer.selectedUids?.size ? {
      label: 'Selection -> Create Layer From Selected',
      fn: () => {
        const sub = layer.data.features.filter((f) => layer.selectedUids.has(f._uid));
        const nl = createVectorLayer(`${layer.name}_Selection`, { type: 'FeatureCollection', features: JSON.parse(JSON.stringify(sub)) });
        state.layers.unshift(nl);
        refreshAll();
        toast(`Created layer ${nl.name} (${sub.length} features)`);
      }
    } : null,
    layer.kind === 'vector' ? { label: 'Data -> Export GeoJSON...', fn: () => exportVectorLayer(layer, 'geojson') } : null,
    layer.kind === 'vector' ? { label: 'Data -> Export CSV...', fn: () => exportVectorLayer(layer, 'csv') } : null,
    { label: 'Properties...', fn: () => showLayerPropertiesDialog(layer, dialogHooks) },
    {
      label: 'Remove Layer',
      fn: () => {
        pushUndo(`Remove ${layer.name}`);
        state.layers = state.layers.filter((l) => l.id !== layer.id);
        refreshAll();
      }
    }
  ].filter(Boolean);

  cm.innerHTML = items.map((it, i) => `<div class="dropdown-item" data-cidx="${i}"><span>${it.label}</span></div>`).join('');
  cm.style.left = `${Math.min(window.innerWidth - 220, x)}px`;
  cm.style.top = `${Math.min(window.innerHeight - 260, y)}px`;
  cm.classList.add('open');
  cm.querySelectorAll('.dropdown-item').forEach((el) => {
    el.onclick = () => {
      cm.classList.remove('open');
      items[Number(el.dataset.cidx)].fn();
    };
  });
}

// ---------- Attribute Table ----------
function renderAttributeTable() {
  const vecs = state.layers.filter((l) => l.kind === 'vector');
  const sel = document.getElementById('attrLayerSelect');
  sel.innerHTML = vecs.map((l) => `<option value="${l.id}">${l.name} (${l.data.features.length})</option>`).join('');

  if (!vecs.length) {
    document.getElementById('attrTable').innerHTML = '';
    document.getElementById('attrCountLabel').textContent = '0 records';
    return;
  }

  let layer = vecs.find((l) => l.id === state.attrLayerId) || vecs[0];
  state.attrLayerId = layer.id;
  sel.value = layer.id;
  document.getElementById('attrLayerTitle').textContent = layer.name;

  const feats = layer.data.features;
  const cols = Array.from(new Set(feats.flatMap((f) => Object.keys(f.properties || {}))));
  let rows = feats.filter((f) => {
    if (state.attrFilterSelected && !layer.selectedUids.has(f._uid)) return false;
    if (state.attrSearch) {
      const q = state.attrSearch.toLowerCase();
      return Object.values(f.properties || {}).some((v) => String(v).toLowerCase().includes(q));
    }
    return true;
  });

  if (state.attrSort.field) {
    const fld = state.attrSort.field;
    const asc = state.attrSort.asc ? 1 : -1;
    rows = [...rows].sort((a, b) => {
      const va = a.properties?.[fld] ?? '';
      const vb = b.properties?.[fld] ?? '';
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * asc;
      return String(va).localeCompare(String(vb)) * asc;
    });
  }

  const tbl = document.getElementById('attrTable');
  tbl.innerHTML = `
    <thead>
      <tr>
        <th style="width:26px;"></th>
        ${cols.map((c) => `<th data-col="${c}">${c}${state.attrSort.field === c ? (state.attrSort.asc ? ' ▲' : ' ▼') : ''}</th>`).join('')}
      </tr>
    </thead>
    <tbody>
      ${rows.map((f, rIdx) => `
        <tr data-uid="${f._uid}" data-ridx="${rIdx}" class="${layer.selectedUids.has(f._uid) ? 'selected' : ''}">
          <td class="attr-row-sel">${rIdx === attrActiveRowIdx ? '&#9654;' : rIdx + 1}</td>
          ${cols.map((c) => `<td data-field="${c}">${f.properties?.[c] ?? ''}</td>`).join('')}
        </tr>`).join('')}
    </tbody>
  `;

  document.getElementById('attrCountLabel').textContent = `${layer.selectedUids.size} of ${feats.length} selected`;
  document.getElementById('attrRecIndicator').textContent = `${rows.length ? Math.min(attrActiveRowIdx + 1, rows.length) : 0} / ${rows.length}`;
  document.getElementById('attrFooterCount').textContent = `(${layer.selectedUids.size} out of ${feats.length} Selected)`;

  tbl.querySelectorAll('th[data-col]').forEach((th) => {
    th.onclick = () => {
      const c = th.dataset.col;
      if (state.attrSort.field === c) state.attrSort.asc = !state.attrSort.asc;
      else { state.attrSort.field = c; state.attrSort.asc = true; }
      renderAttributeTable();
    };
  });

  tbl.querySelectorAll('tbody tr').forEach((tr) => {
    tr.onclick = (e) => {
      const uid = tr.dataset.uid;
      attrActiveRowIdx = Number(tr.dataset.ridx) || 0;
      if (!e.ctrlKey && !e.shiftKey) layer.selectedUids.clear();
      if (layer.selectedUids.has(uid)) layer.selectedUids.delete(uid);
      else layer.selectedUids.add(uid);
      const feat = feats.find((f) => f._uid === uid);
      if (feat) flashFeature(feat);
      renderEditAttributesHud();
      renderAttributeTable();
      redraw();
    };
    tr.ondblclick = (e) => {
      const td = e.target.closest('td[data-field]');
      const feat = feats.find((f) => f._uid === tr.dataset.uid);
      if (!feat) return;
      if (state.editing.active && td) {
        const fld = td.dataset.field;
        const inp = document.createElement('input');
        inp.className = 'attr-cell-input';
        inp.value = feat.properties?.[fld] ?? '';
        td.innerHTML = '';
        td.appendChild(inp);
        inp.focus();
        const commit = () => {
          const raw = inp.value;
          feat.properties[fld] = raw !== '' && !Number.isNaN(Number(raw)) ? Number(raw) : raw;
          state.dirty = true;
          renderAttributeTable();
          renderEditAttributesHud();
          redraw();
        };
        inp.onblur = commit;
        inp.onkeydown = (ke) => { if (ke.key === 'Enter') commit(); };
        return;
      }
      zoomToFeature(feat);
      flashFeature(feat);
    };
  });
}

function renderEditAttributesHud() {
  const hud = document.getElementById('editAttrsHud');
  const body = document.getElementById('editAttrsBody');
  if (!state.editing.active || hud.classList.contains('hidden')) return;
  let selLayer = null, selFeat = null;
  for (const l of state.layers) {
    if (l.kind === 'vector' && l.selectedUids?.size) {
      selLayer = l;
      const uid = Array.from(l.selectedUids)[0];
      selFeat = l.data.features.find((f) => f._uid === uid);
      break;
    }
  }
  if (!selFeat) {
    body.innerHTML = '<div style="color:var(--geo-text-muted);">Select a feature to edit its attributes.</div>';
    return;
  }
  body.innerHTML = `<div style="font-weight:700;color:var(--geo-primary);margin-bottom:6px;">${selLayer.name}</div>` +
    Object.entries(selFeat.properties || {}).map(([k, v]) => `
      <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
        <span style="width:42%;font-size:10.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;">${k}</span>
        <input class="tb-input edit-attr-input" data-k="${k}" value="${v ?? ''}" style="flex:1;" />
      </div>
    `).join('');
  body.querySelectorAll('.edit-attr-input').forEach((inp) => {
    inp.onchange = () => {
      const k = inp.dataset.k;
      const raw = inp.value;
      selFeat.properties[k] = raw !== '' && !Number.isNaN(Number(raw)) ? Number(raw) : raw;
      state.dirty = true;
      renderAttributeTable();
      redraw();
    };
  });
}

// ---------- Catalog, Toolbox, Search, Results ----------
async function initCatalog() {
  const roots = await window.geodemiaAPI.getCatalogRoots();
  state.catalogRoots = [...roots, ...state.connectedFolders];
  renderCatalog();
}

function renderCatalog() {
  const container = document.getElementById('catalogTree');
  container.innerHTML = '';
  state.catalogRoots.forEach((root) => {
    const grp = document.createElement('div');
    grp.className = 'tree-group';
    const node = document.createElement('div');
    node.className = 'tree-node';
    node.innerHTML = `<span>${root.kind === 'gdb' ? '&#128452;' : '&#128193;'}</span><span style="font-weight:600;">${root.name}</span>`;
    const children = document.createElement('div');
    children.className = 'tree-children';
    children.style.display = root.kind === 'gdb' ? 'block' : 'none';

    const loadChildren = async () => {
      const items = await window.geodemiaAPI.listDirectory(root.path);
      children.innerHTML = '';
      if (!items.length) {
        children.innerHTML = '<div style="font-size:10.5px;color:var(--geo-text-muted);padding:3px 6px;">(No supported GIS files)</div>';
      }
      items.forEach((it) => renderCatalogItem(children, it));
    };

    if (root.kind === 'gdb') loadChildren();
    node.onclick = async () => {
      if (children.style.display === 'none') {
        await loadChildren();
        children.style.display = 'block';
      } else {
        children.style.display = 'none';
      }
    };
    grp.append(node, children);
    container.appendChild(grp);
  });
}

function renderCatalogItem(parentEl, item) {
  const row = document.createElement('div');
  row.className = 'tree-group';
  const node = document.createElement('div');
  node.className = 'tree-node';
  const icon = item.isDir ? '&#128193;' : item.ext === '.gmx' ? '&#128506;' : item.ext === '.json' ? '&#127748;' : '&#128204;';
  node.innerHTML = `<span>${icon}</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${item.name}</span>` +
    (!item.isDir ? '<button class="mini-icon-btn" title="Add to Map">+</button>' : '');

  if (item.isDir) {
    const sub = document.createElement('div');
    sub.className = 'tree-children';
    sub.style.display = 'none';
    node.onclick = async () => {
      if (sub.style.display === 'none') {
        const items = await window.geodemiaAPI.listDirectory(item.path);
        sub.innerHTML = '';
        items.forEach((c) => renderCatalogItem(sub, c));
        sub.style.display = 'block';
      } else {
        sub.style.display = 'none';
      }
    };
    row.append(node, sub);
  } else {
    const addFn = () => addDataFromPath(item.path);
    node.ondblclick = addFn;
    node.querySelector('button')?.addEventListener('click', (e) => { e.stopPropagation(); addFn(); });
    row.appendChild(node);
  }
  parentEl.appendChild(row);
}

function renderToolbox(filterText = '') {
  const box = document.getElementById('toolboxTree');
  const q = filterText.trim().toLowerCase();
  box.innerHTML = '';
  TOOLBOX_CATALOG.forEach((cat) => {
    const matching = cat.tools.filter((t) => !q || t.name.toLowerCase().includes(q) || t.desc.toLowerCase().includes(q) || cat.category.toLowerCase().includes(q));
    if (!matching.length) return;
    const grp = document.createElement('div');
    grp.className = 'tree-group';
    const header = document.createElement('div');
    header.className = 'tree-node';
    header.innerHTML = `<span>&#129520;</span><span style="font-weight:700;">${cat.category}</span>`;
    const list = document.createElement('div');
    list.className = 'tree-children';
    matching.forEach((t) => {
      const card = document.createElement('div');
      card.className = 'tool-card';
      card.innerHTML = `<div class="tool-card-title">&#9881; ${t.name}</div><div class="tool-card-desc">${t.desc}</div>`;
      card.onclick = () => openToolInGeoprocPane(t.id, t.name);
      list.appendChild(card);
    });
    header.onclick = () => {
      list.style.display = list.style.display === 'none' ? 'block' : 'none';
    };
    grp.append(header, list);
    box.appendChild(grp);
  });
}

function openToolInGeoprocPane(toolId, toolTitle) {
  openRightTab('toolbox');
  const listView = document.getElementById('gpToolListView');
  const runnerView = document.getElementById('gpToolRunnerView');
  const built = buildGeoprocessingForm(toolId);
  if (built.error) {
    toast(built.error);
    return;
  }
  listView.classList.add('hidden');
  runnerView.classList.remove('hidden');
  runnerView.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid var(--geo-border);">
      <button class="btn" id="btnGpBackToList" style="padding:3px 8px;font-size:11px;">&#8592; Tools</button>
      <div style="font-weight:700;color:var(--geo-primary);font-size:12.5px;">${toolTitle}</div>
    </div>
    <div id="gpDockedForm">${built.html}</div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;padding-top:8px;border-top:1px solid var(--geo-border);">
      <button class="btn" id="btnGpPopupModal" style="font-size:11px;">Pop Out</button>
      <button class="btn btn-primary" id="btnGpRunDocked">Run Tool</button>
    </div>
  `;
  document.getElementById('btnGpBackToList').onclick = () => {
    runnerView.classList.add('hidden');
    listView.classList.remove('hidden');
  };
  document.getElementById('btnGpPopupModal').onclick = () => {
    showGeoprocessingDialog(toolId, toolTitle, dialogHooks);
  };
  const gpIn = runnerView.querySelector('#gpIn');
  const gpField = runnerView.querySelector('#gpField');
  if (gpIn && gpField) {
    gpIn.onchange = () => {
      const l = state.layers.find((x) => x.id === gpIn.value);
      const flds = Object.keys(l?.data.features[0]?.properties || {});
      gpField.innerHTML = (toolId === 'dissolve' ? '<option value="">-- Dissolve All --</option>' : '') +
        flds.map((f) => `<option value="${f}">${f}</option>`).join('');
    };
  }
  document.getElementById('btnGpRunDocked').onclick = () => {
    try {
      executeGeoprocessingFromForm(toolId, runnerView, dialogHooks);
    } catch (err) {
      toast(`Tool Error: ${err.message}`);
    }
  };
}

function renderGpResults() {
  const el = document.getElementById('gpResultsList');
  if (!state.gpResults.length) {
    el.innerHTML = '<div style="color:var(--geo-text-muted);font-size:11px;">No geoprocessing tools executed yet.</div>';
    return;
  }
  el.innerHTML = state.gpResults.map((r) => `
    <div class="tool-card">
      <div style="display:flex;justify-content:space-between;">
        <span class="tool-card-title" style="color:#41682C;">&#10004; ${r.toolId}</span>
        <span style="font-size:10px;color:var(--geo-text-muted);">${r.timestamp} (${r.durationMs}ms)</span>
      </div>
      <div class="tool-card-desc">${r.message}</div>
      ${r.outputLayerId ? `<button class="btn gp-zoom-btn" data-lid="${r.outputLayerId}" style="margin-top:5px;padding:2px 8px;font-size:10.5px;">Zoom To Output</button>` : ''}
    </div>
  `).join('');
  el.querySelectorAll('.gp-zoom-btn').forEach((b) => {
    b.onclick = () => {
      const l = state.layers.find((x) => x.id === b.dataset.lid);
      if (l) zoomToLayer(l);
    };
  });
}

// ---------- Navigation & Spatial Actions ----------
function zoomToLayer(layer) {
  if (!layer) return;
  if (layer.kind === 'raster') {
    const [b0, b1, b2, b3] = layer.raster.bounds;
    const p1 = projectCoord(b0, b1);
    const p2 = projectCoord(b2, b3);
    state.extent = { minX: Math.min(p1[0], p2[0]), minY: Math.min(p1[1], p2[1]), maxX: Math.max(p1[0], p2[0]), maxY: Math.max(p1[1], p2[1]) };
  } else if (layer.data.features.length) {
    const [b0, b1, b2, b3] = window.turf.bbox(layer.data);
    const p1 = projectCoord(b0, b1);
    const p2 = projectCoord(b2, b3);
    const padX = (Math.abs(p2[0] - p1[0]) * 0.1) || 0.02;
    const padY = (Math.abs(p2[1] - p1[1]) * 0.1) || 0.02;
    state.extent = {
      minX: Math.min(p1[0], p2[0]) - padX,
      minY: Math.min(p1[1], p2[1]) - padY,
      maxX: Math.max(p1[0], p2[0]) + padX,
      maxY: Math.max(p1[1], p2[1]) + padY
    };
  }
  pushExtentHistory(state.extent);
  redraw();
}

function zoomToFeature(feat) {
  const [b0, b1, b2, b3] = window.turf.bbox(feat);
  const p1 = projectCoord(b0, b1);
  const p2 = projectCoord(b2, b3);
  const spanX = Math.max(Math.abs(p2[0] - p1[0]), (state.extent.maxX - state.extent.minX) * 0.12);
  const spanY = Math.max(Math.abs(p2[1] - p1[1]), (state.extent.maxY - state.extent.minY) * 0.12);
  const cx = (p1[0] + p2[0]) / 2;
  const cy = (p1[1] + p2[1]) / 2;
  state.extent = { minX: cx - spanX, maxX: cx + spanX, minY: cy - spanY, maxY: cy + spanY };
  pushExtentHistory(state.extent);
  redraw();
}

function flashFeature(feat) {
  state.flashFeature = { feature: feat, until: Date.now() + 900 };
  redraw();
  setTimeout(redraw, 920);
}

function zoomByFactor(factor, centerWorld = null) {
  const cx = centerWorld ? centerWorld[0] : (state.extent.minX + state.extent.maxX) / 2;
  const cy = centerWorld ? centerWorld[1] : (state.extent.minY + state.extent.maxY) / 2;
  const halfW = ((state.extent.maxX - state.extent.minX) / 2) * factor;
  const halfH = ((state.extent.maxY - state.extent.minY) / 2) * factor;
  state.extent = {
    minX: cx - (cx - state.extent.minX) * factor,
    maxX: cx + (state.extent.maxX - cx) * factor,
    minY: cy - (cy - state.extent.minY) * factor,
    maxY: cy + (state.extent.maxY - cy) * factor
  };
  if (Number.isNaN(state.extent.minX)) {
    state.extent = { minX: cx - halfW, maxX: cx + halfW, minY: cy - halfH, maxY: cy + halfH };
  }
  pushExtentHistory(state.extent);
  redraw();
}

// ---------- Data Loading & Saving ----------
async function addDataFromPath(filePath) {
  try {
    document.getElementById('startPage')?.classList.remove('open');
    const ext = window.geodemiaAPI.pathExtname(filePath);
    if (ext === '.gmx') {
      const txt = await window.geodemiaAPI.readText(filePath);
      loadProjectDocument(txt, filePath);
      recordRecentProject(filePath, state.projectName);
      updateBookmarksMenu();
      refreshAll();
      toast(`Opened map document: ${state.projectName}`);
      return;
    }
    if (ext === '.csv') {
      await showAddXYDialog(filePath, dialogHooks);
      return;
    }
    pushUndo(`Add ${window.geodemiaAPI.pathBasename(filePath)}`);
    const layer = await loadLayerFromPath(filePath);
    state.layers.unshift(layer);
    state.activeLayerId = layer.id;
    if (layer.kind === 'vector') state.attrLayerId = layer.id;
    refreshAll();
    zoomToLayer(layer);
    toast(`Added layer: ${layer.name}`);
  } catch (err) {
    toast(`Failed to load file: ${err.message}`);
  }
}

async function exportVectorLayer(layer, fmt) {
  const api = window.geodemiaAPI;
  const onlySel = layer.selectedUids?.size > 0;
  const defExt = fmt === 'csv' ? 'csv' : 'geojson';
  const target = await api.saveExportDialog({
    title: `Export ${layer.name}`,
    defaultName: `${layer.name}.${defExt}`,
    filters: [{ name: fmt.toUpperCase(), extensions: [defExt] }]
  });
  if (!target) return;
  const content = fmt === 'csv' ? layerToCSVString(layer, onlySel) : layerToGeoJSONString(layer, onlySel);
  await api.writeText(target, content);
  toast(`Exported ${layer.name} to ${api.pathBasename(target)}`);
}

function getRecentProjects() {
  try {
    return JSON.parse(localStorage.getItem('geodemia_recent_projects') || '[]');
  } catch {
    return [];
  }
}

function recordRecentProject(filePath, name) {
  if (!filePath) return;
  const next = [{ path: filePath, name: name || filePath.split(/[\\/]/).pop(), date: new Date().toLocaleDateString() }]
    .concat(getRecentProjects().filter((r) => r.path !== filePath))
    .slice(0, 6);
  try {
    localStorage.setItem('geodemia_recent_projects', JSON.stringify(next));
  } catch {}
  renderRecentProjects();
}

function renderRecentProjects() {
  const box = document.getElementById('recentProjectsList');
  if (!box) return;
  const list = getRecentProjects();
  if (!list.length) {
    box.innerHTML = `<div style="padding:16px;border:1px dashed var(--geo-border-strong);border-radius:6px;color:var(--geo-text-muted);font-size:12px;">
      No recent projects yet. Choose a blank template on the right or open an existing <code>.gmx</code> / GIS file.
    </div>`;
    return;
  }
  box.innerHTML = list.map((r, i) => `
    <div class="tool-card recent-proj-item" data-idx="${i}" style="display:flex;justify-content:space-between;align-items:center;">
      <div>
        <div class="tool-card-title">${r.name}</div>
        <div class="tool-card-desc">${r.path}</div>
      </div>
      <span style="font-size:10.5px;color:var(--geo-text-muted);">${r.date || ''}</span>
    </div>
  `).join('');
  box.querySelectorAll('.recent-proj-item').forEach((el) => {
    el.onclick = () => {
      const rec = list[Number(el.dataset.idx)];
      if (rec?.path) addDataFromPath(rec.path);
    };
  });
}

function createEmptyVectorLayer(name, geomType = 'polygon', color = '#4632DA') {
  pushUndo(`New Layer ${name}`);
  const layer = createVectorLayer(name, { type: 'FeatureCollection', features: [] }, {
    geomType,
    color
  });
  state.layers.unshift(layer);
  state.activeLayerId = layer.id;
  state.attrLayerId = layer.id;
  document.getElementById('startPage')?.classList.remove('open');
  refreshAll();
  toast(`Created empty ${geomType} layer "${name}"`);
  return layer;
}

function startBlankWorkspace(viewMode = 'data', sceneMode = 'globe', openTab = null) {
  state.layers = [];
  state.graphics = [];
  state.projectPath = null;
  state.projectName = 'Untitled.gmx';
  state.bookmarks = [];
  state.extent = { minX: -65, minY: -32, maxX: 135, maxY: 65 };
  state.extentHistory = [{ ...state.extent }];
  state.extentHistIdx = 0;
  state.scene3d.mode = sceneMode;
  state.dirty = false;
  document.getElementById('startPage')?.classList.remove('open');
  setViewMode(viewMode);
  if (openTab) openRightTab(openTab);
  refreshAll();
}

// ---------- Editing Helpers ----------
function toggleEditing() {
  state.editing.active = !state.editing.active;
  const btn = document.getElementById('btnToggleEditing');
  const saveBtn = document.getElementById('btnSaveEdits');
  const hud = document.getElementById('createFeaturesHud');
  document.querySelectorAll('.editor-only').forEach((el) => (el.disabled = !state.editing.active));
  saveBtn.disabled = !state.editing.active;

  if (state.editing.active) {
    btn.textContent = 'Stop Editing';
    btn.classList.add('active');
    const vecs = state.layers.filter((l) => l.kind === 'vector');
    const sel = document.getElementById('editTargetLayer');
    sel.innerHTML = vecs.map((l) => `<option value="${l.id}">${l.name} (${l.geomType})</option>`).join('');
    state.editing.targetLayerId = state.activeLayerId && vecs.some((v) => v.id === state.activeLayerId)
      ? state.activeLayerId
      : vecs[0]?.id;
    if (state.editing.targetLayerId) sel.value = state.editing.targetLayerId;
    hud.classList.remove('hidden');
    setTool('create-feature');
    toast('Edit Session Started — Sketch or Edit features');
  } else {
    btn.innerHTML = '&#9998; Start Editing';
    btn.classList.remove('active');
    state.editing.sketchPoints = [];
    hud.classList.add('hidden');
    setTool('pan');
    toast('Edit Session Stopped');
  }
  redraw();
}

function snapLonLat(lon, lat) {
  if (!state.editing.snapping || !activeTransform) return [lon, lat];
  const [wx, wy] = projectCoord(lon, lat);
  const [sx, sy] = activeTransform.toScreen(wx, wy);
  let best = null;
  let bestDist = 14;
  for (const l of state.layers) {
    if (!l.visible || l.kind !== 'vector') continue;
    for (const f of l.data.features) {
      const coords = window.turf.coordAll(f);
      for (const c of coords) {
        const [cwx, cwy] = projectCoord(c[0], c[1]);
        const [csx, csy] = activeTransform.toScreen(cwx, cwy);
        const d = Math.hypot(csx - sx, csy - sy);
        if (d < bestDist) {
          bestDist = d;
          best = [c[0], c[1]];
        }
      }
    }
  }
  return best || [lon, lat];
}

// ---------- Canvas Interaction ----------
function findFeatureAtScreen(sx, sy) {
  if (!activeTransform) return null;
  const [wx, wy] = activeTransform.toWorld(sx, sy);
  const [lon, lat] = unprojectCoord(wx, wy);
  const pt = window.turf.point([lon, lat]);
  const tolKm = Math.max(0.05, ((activeTransform.fitted.maxX - activeTransform.fitted.minX) * 1.4));

  for (const layer of state.layers) {
    if (!layer.visible || layer.kind !== 'vector') continue;
    for (const feat of layer.data.features) {
      if (layer.definitionQuery && !evaluateWhereClause(feat.properties, layer.definitionQuery)) continue;
      const g = feat.geometry;
      if (!g) continue;
      if (g.type === 'Point') {
        const [fwx, fwy] = projectCoord(g.coordinates[0], g.coordinates[1]);
        const [fsx, fsy] = activeTransform.toScreen(fwx, fwy);
        if (Math.hypot(fsx - sx, fsy - sy) <= 10) return { layer, feat };
      } else if (g.type.includes('Polygon')) {
        try {
          if (window.turf.booleanPointInPolygon(pt, feat)) return { layer, feat };
        } catch {}
      } else if (g.type.includes('Line')) {
        try {
          const d = window.turf.pointToLineDistance(pt, feat, { units: 'kilometers' });
          if (d < tolKm) return { layer, feat };
        } catch {}
      }
    }
  }
  return null;
}

function showIdentifyResult(hit, lon, lat) {
  const hud = document.getElementById('identifyHud');
  const body = document.getElementById('identifyBody');
  hud.classList.remove('hidden');

  if (!hit) {
    // Check DEM raster value at cursor!
    const dem = state.layers.find((l) => l.visible && l.kind === 'raster');
    if (dem) {
      const r = dem.raster;
      if (lon >= r.bounds[0] && lon <= r.bounds[2] && lat >= r.bounds[1] && lat <= r.bounds[3]) {
        const col = Math.min(r.cols - 1, Math.max(0, Math.floor(((lon - r.bounds[0]) / (r.bounds[2] - r.bounds[0])) * r.cols)));
        const row = Math.min(r.rows - 1, Math.max(0, Math.floor(((r.bounds[3] - lat) / (r.bounds[3] - r.bounds[1])) * r.rows)));
        const val = r.data[row][col];
        body.innerHTML = `
          <div style="font-weight:700;color:var(--geo-primary);margin-bottom:6px;">${dem.name} (Raster Pixel)</div>
          <table class="identify-table">
            <tr><td>Location</td><td>${lon.toFixed(5)}, ${lat.toFixed(5)}</td></tr>
            <tr><td>Grid Cell</td><td>Row ${row}, Col ${col}</td></tr>
            <tr><td>Value</td><td>${val} ${r.unit}</td></tr>
          </table>`;
        return;
      }
    }
    body.innerHTML = `<div style="color:var(--geo-text-muted);">No feature at (${lon.toFixed(4)}, ${lat.toFixed(4)}).</div>`;
    return;
  }

  const { layer, feat } = hit;
  flashFeature(feat);
  let geomMetric = feat.geometry.type;
  try {
    if (feat.geometry.type.includes('Polygon')) geomMetric += ` (${(window.turf.area(feat) / 1e6).toFixed(2)} km²)`;
    else if (feat.geometry.type.includes('Line')) geomMetric += ` (${window.turf.length(feat).toFixed(2)} km)`;
  } catch {}

  body.innerHTML = `
    <div style="font-weight:700;color:var(--geo-primary);margin-bottom:4px;">${layer.name}</div>
    <div style="font-size:10.5px;color:var(--geo-text-muted);margin-bottom:6px;">${geomMetric}</div>
    <table class="identify-table">
      ${Object.entries(feat.properties || {}).map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}
    </table>
  `;
}

canvas.addEventListener('mousedown', (e) => {
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;

  if (state.viewMode === 'chart') return;

  if (state.viewMode === 'scene') {
    dragState = { type: 'scene-orbit', startX: sx, startY: sy, origYaw: state.scene3d.yaw, origPitch: state.scene3d.pitch };
    canvas.classList.add('grabbing');
    return;
  }

  if (state.viewMode === 'data' && state.swipe.enabled && Math.abs(sx - state.swipe.x * rect.width) <= 14) {
    dragState = { type: 'swipe-drag' };
    canvas.style.cursor = 'ew-resize';
    return;
  }

  if (state.viewMode === 'layout') {
    if (lastPageRect) {
      // Check bottom-right resize handle of selected element first
      if (state.selectedLayoutElId) {
        const selEl = state.layoutElements.find((el) => el.id === state.selectedLayoutElId);
        if (selEl) {
          const rx = lastPageRect.x + (selEl.x + selEl.w) * lastPageRect.w;
          const ry = lastPageRect.y + (selEl.y + selEl.h) * lastPageRect.h;
          if (Math.hypot(sx - rx, sy - ry) <= 10) {
            dragState = { type: 'layout-resize', startX: sx, startY: sy, el: selEl, origW: selEl.w, origH: selEl.h };
            return;
          }
        }
      }
      const hitEl = [...state.layoutElements].reverse().find((el) => {
        if (el.type === 'neatline') return false;
        const ex = lastPageRect.x + el.x * lastPageRect.w;
        const ey = lastPageRect.y + el.y * lastPageRect.h;
        return sx >= ex && sx <= ex + el.w * lastPageRect.w && sy >= ey && sy <= ey + el.h * lastPageRect.h;
      });
      if (hitEl) {
        state.selectedLayoutElId = hitEl.id;
        dragState = { type: 'layout-move', startX: sx, startY: sy, el: hitEl, origX: hitEl.x, origY: hitEl.y };
        redraw();
        return;
      }
    }
    state.selectedLayoutElId = null;
    dragState = { type: 'layout-pan', startX: sx, startY: sy, origPan: { ...state.layoutPan } };
    redraw();
    return;
  }

  if (!activeTransform) return;
  const [wx, wy] = activeTransform.toWorld(sx, sy);
  const [rawLon, rawLat] = unprojectCoord(wx, wy);
  const [lon, lat] = snapLonLat(rawLon, rawLat);

  if (e.button === 1 || state.activeTool === 'pan') {
    dragState = { type: 'pan', startX: sx, startY: sy, startExt: { ...state.extent } };
    canvas.classList.add('grabbing');
  } else if (state.activeTool === 'zoom-in') {
    dragState = { type: 'box-zoom-in', startX: sx, startY: sy, curX: sx, curY: sy };
  } else if (state.activeTool === 'zoom-out') {
    dragState = { type: 'box-zoom-out', startX: sx, startY: sy, curX: sx, curY: sy };
  } else if (state.activeTool === 'select-features') {
    dragState = { type: 'box-select', startX: sx, startY: sy, curX: sx, curY: sy, shift: e.shiftKey };
  } else if (state.activeTool === 'identify') {
    const hit = findFeatureAtScreen(sx, sy);
    showIdentifyResult(hit, lon, lat);
  } else if (state.activeTool === 'measure') {
    if (state.measure.finished) {
      state.measure.points = [];
      state.measure.finished = false;
    }
    state.measure.points.push([lon, lat]);
    redraw();
  } else if (state.activeTool === 'elev-profile') {
    if (state.elevationProfile.finished) {
      state.elevationProfile.points = [];
      state.elevationProfile.samples = [];
      state.elevationProfile.finished = false;
      state.elevationProfile.hoverRatio = null;
    }
    state.elevationProfile.points.push([lon, lat]);
    redraw();
  } else if (state.activeTool === 'create-feature' && state.editing.active) {
    const tLayer = state.layers.find((l) => l.id === state.editing.targetLayerId);
    if (!tLayer) return toast('Select an editable target layer.');
    if (tLayer.geomType === 'point') {
      pushUndo('Create Point');
      const oid = tLayer.data.features.length + 1;
      tLayer.data.features.push({
        type: 'Feature',
        _uid: `f_${Date.now()}`,
        properties: { OBJECTID: oid, NAME: `New Point ${oid}` },
        geometry: { type: 'Point', coordinates: [lon, lat] }
      });
      refreshAll();
    } else {
      state.editing.sketchPoints.push([lon, lat]);
      redraw();
    }
  } else if (state.activeTool === 'edit-move' && state.editing.active) {
    const hit = findFeatureAtScreen(sx, sy);
    if (hit) {
      pushUndo('Move Feature');
      dragState = { type: 'edit-drag-feature', layer: hit.layer, feat: hit.feat, lastLon: lon, lastLat: lat };
      hit.layer.selectedUids = new Set([hit.feat._uid]);
      redraw();
    }
  } else if (state.activeTool === 'draw-point') {
    pushUndo('Draw Marker');
    state.graphics.push({ kind: 'point', coords: [lon, lat] });
    redraw();
  } else if (state.activeTool === 'draw-text') {
    openModal('Add Map Annotation Text', '<div class="form-group"><label class="form-label">Text</label><input class="form-control" id="drawTxtVal" value="Annotation" /></div>', [
      { label: 'Cancel', onClick: closeModal },
      {
        label: 'Insert',
        cls: 'btn-primary',
        onClick: () => {
          const val = document.getElementById('drawTxtVal').value.trim();
          if (val) {
            pushUndo('Draw Text');
            state.graphics.push({ kind: 'text', coords: [lon, lat], text: val });
          }
          closeModal();
          redraw();
        }
      }
    ]);
  } else if (state.activeTool === 'draw-rect') {
    dragState = { type: 'draw-rect', startLon: lon, startLat: lat, curLon: lon, curLat: lat };
  } else if (state.activeTool === 'draw-line' || state.activeTool === 'draw-polygon') {
    drawRubberPoints.push([lon, lat]);
    redraw();
  }
});

canvas.addEventListener('mousemove', (e) => {
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;

  if (state.viewMode === 'data' && activeTransform) {
    const [wx, wy] = activeTransform.toWorld(sx, sy);
    hoverWorld = [wx, wy];
    const [lon, lat] = unprojectCoord(wx, wy);
    document.getElementById('statusCoords').textContent = state.coordFormat === 'DMS'
      ? `${formatDMS(lat, true)}, ${formatDMS(lon, false)}`
      : `${lon.toFixed(4)}, ${lat.toFixed(4)} DD`;
    if (!document.getElementById('magnifierHud').classList.contains('hidden')) {
      renderMagnifierWindow(magnifierCanvas, hoverWorld, evaluateWhereClause);
    }
  }

  if (!dragState) {
    if (state.viewMode === 'data' && state.swipe.enabled && Math.abs(sx - state.swipe.x * rect.width) <= 14) {
      canvas.style.cursor = 'ew-resize';
    } else {
      canvas.style.cursor = '';
    }
    if ((state.activeTool === 'measure' && state.measure.points.length && !state.measure.finished) ||
        (state.activeTool === 'elev-profile' && state.elevationProfile.points.length && !state.elevationProfile.finished) ||
        state.editing.sketchPoints.length || drawRubberPoints.length) {
      redraw();
    }
    return;
  }

  if (dragState.type === 'swipe-drag') {
    state.swipe.x = Math.max(0.05, Math.min(0.95, sx / rect.width));
    redraw();
  } else if (dragState.type === 'scene-orbit') {
    state.scene3d.yaw = dragState.origYaw + (sx - dragState.startX) * 0.008;
    state.scene3d.pitch = Math.max(-1.4, Math.min(1.4, dragState.origPitch + (sy - dragState.startY) * 0.006));
    redraw();
  } else if (dragState.type === 'pan') {
    const dx = sx - dragState.startX;
    const dy = sy - dragState.startY;
    const spanX = activeTransform.fitted.maxX - activeTransform.fitted.minX;
    const spanY = activeTransform.fitted.maxY - activeTransform.fitted.minY;
    const wxShift = -(dx / rect.width) * spanX;
    const wyShift = (dy / rect.height) * spanY;
    state.extent = {
      minX: dragState.startExt.minX + wxShift,
      maxX: dragState.startExt.maxX + wxShift,
      minY: dragState.startExt.minY + wyShift,
      maxY: dragState.startExt.maxY + wyShift
    };
    redraw();
  } else if (dragState.type.startsWith('box-')) {
    dragState.curX = sx;
    dragState.curY = sy;
    redraw();
  } else if (dragState.type === 'layout-pan') {
    state.layoutPan = {
      x: dragState.origPan.x + (sx - dragState.startX),
      y: dragState.origPan.y + (sy - dragState.startY)
    };
    redraw();
  } else if (dragState.type === 'layout-move' && lastPageRect) {
    dragState.el.x = dragState.origX + (sx - dragState.startX) / lastPageRect.w;
    dragState.el.y = dragState.origY + (sy - dragState.startY) / lastPageRect.h;
    redraw();
  } else if (dragState.type === 'layout-resize' && lastPageRect) {
    dragState.el.w = Math.max(0.05, dragState.origW + (sx - dragState.startX) / lastPageRect.w);
    dragState.el.h = Math.max(0.04, dragState.origH + (sy - dragState.startY) / lastPageRect.h);
    redraw();
  } else if (dragState.type === 'edit-drag-feature' && activeTransform) {
    const [wx, wy] = activeTransform.toWorld(sx, sy);
    const [lon, lat] = unprojectCoord(wx, wy);
    const dLon = lon - dragState.lastLon;
    const dLat = lat - dragState.lastLat;
    dragState.lastLon = lon;
    dragState.lastLat = lat;
    window.turf.coordEach(dragState.feat, (coord) => {
      coord[0] += dLon;
      coord[1] += dLat;
    });
    state.dirty = true;
    redraw();
  }
});

canvas.addEventListener('mouseup', (e) => {
  if (!dragState) return;
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;

  if (dragState.type === 'scene-orbit') {
    canvas.classList.remove('grabbing');
  } else if (dragState.type === 'pan') {
    canvas.classList.remove('grabbing');
    pushExtentHistory(state.extent);
  } else if (dragState.type === 'box-zoom-in' || dragState.type === 'box-zoom-out') {
    const moved = Math.hypot(sx - dragState.startX, sy - dragState.startY);
    if (moved < 6) {
      const worldPt = activeTransform.toWorld(sx, sy);
      zoomByFactor(dragState.type === 'box-zoom-in' ? 0.6 : 1.5, worldPt);
    } else if (dragState.type === 'box-zoom-in') {
      const p1 = activeTransform.toWorld(dragState.startX, dragState.startY);
      const p2 = activeTransform.toWorld(sx, sy);
      state.extent = {
        minX: Math.min(p1[0], p2[0]),
        maxX: Math.max(p1[0], p2[0]),
        minY: Math.min(p1[1], p2[1]),
        maxY: Math.max(p1[1], p2[1])
      };
      pushExtentHistory(state.extent);
    } else {
      zoomByFactor(1.7);
    }
  } else if (dragState.type === 'box-select') {
    const moved = Math.hypot(sx - dragState.startX, sy - dragState.startY);
    if (!dragState.shift) state.layers.forEach((l) => l.selectedUids?.clear());
    if (moved < 6) {
      const hit = findFeatureAtScreen(sx, sy);
      if (hit && hit.layer.selectable) {
        if (hit.layer.selectedUids.has(hit.feat._uid)) hit.layer.selectedUids.delete(hit.feat._uid);
        else hit.layer.selectedUids.add(hit.feat._uid);
      }
    } else {
      const p1 = activeTransform.toWorld(dragState.startX, dragState.startY);
      const p2 = activeTransform.toWorld(sx, sy);
      const ll1 = unprojectCoord(p1[0], p1[1]);
      const ll2 = unprojectCoord(p2[0], p2[1]);
      const boxPoly = window.turf.bboxPolygon([Math.min(ll1[0], ll2[0]), Math.min(ll1[1], ll2[1]), Math.max(ll1[0], ll2[0]), Math.max(ll1[1], ll2[1])]);
      state.layers.forEach((l) => {
        if (!l.visible || !l.selectable || l.kind !== 'vector') return;
        l.data.features.forEach((f) => {
          try { if (window.turf.booleanIntersects(f, boxPoly)) l.selectedUids.add(f._uid); } catch {}
        });
      });
    }
    refreshAll();
  } else if (dragState.type === 'draw-rect' && activeTransform) {
    const [wx, wy] = activeTransform.toWorld(sx, sy);
    const [lon, lat] = unprojectCoord(wx, wy);
    const x0 = Math.min(dragState.startLon, lon), x1 = Math.max(dragState.startLon, lon);
    const y0 = Math.min(dragState.startLat, lat), y1 = Math.max(dragState.startLat, lat);
    if (Math.abs(x1 - x0) > 1e-5) {
      pushUndo('Draw Rectangle');
      state.graphics.push({ kind: 'polygon', coords: [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]] });
    }
  }
  dragState = null;
  redraw();
});

canvas.addEventListener('dblclick', (e) => {
  if (state.viewMode === 'layout' && state.selectedLayoutElId) {
    const el = state.layoutElements.find((x) => x.id === state.selectedLayoutElId);
    if (el && (el.type === 'title' || el.type === 'text')) {
      openModal('Edit Layout Text', `<div class="form-group"><label class="form-label">Text</label><input class="form-control" id="layTxtIn" value="${el.text}" /></div>`, [
        { label: 'Cancel', onClick: closeModal },
        { label: 'Update', cls: 'btn-primary', onClick: () => { el.text = document.getElementById('layTxtIn').value; closeModal(); redraw(); } }
      ]);
    }
    return;
  }

  if (state.activeTool === 'measure' && state.measure.points.length >= 2) {
    state.measure.finished = true;
    redraw();
    return;
  }

  if (state.activeTool === 'elev-profile' && state.elevationProfile.points.length >= 2) {
    state.elevationProfile.finished = true;
    state.elevationProfile.samples = sampleElevationProfile(state.elevationProfile.points, 60);
    document.getElementById('elevProfileHud').classList.remove('hidden');
    drawElevationProfileChart();
    redraw();
    return;
  }

  if (state.activeTool === 'create-feature' && state.editing.active && state.editing.sketchPoints.length >= 2) {
    const tLayer = state.layers.find((l) => l.id === state.editing.targetLayerId);
    const pts = [...state.editing.sketchPoints];
    state.editing.sketchPoints = [];
    if (!tLayer) return;
    pushUndo(`Create ${tLayer.geomType}`);
    const oid = tLayer.data.features.length + 1;
    let geometry = null;
    if (tLayer.geomType === 'line') {
      geometry = { type: 'LineString', coordinates: pts };
    } else if (tLayer.geomType === 'polygon' && pts.length >= 3) {
      geometry = { type: 'Polygon', coordinates: [[...pts, pts[0]]] };
    }
    if (geometry) {
      tLayer.data.features.push({
        type: 'Feature',
        _uid: `f_${Date.now()}`,
        properties: { OBJECTID: oid, NAME: `New Feature ${oid}` },
        geometry
      });
      refreshAll();
      toast(`Created new ${tLayer.geomType} feature in ${tLayer.name}`);
    }
  }

  if ((state.activeTool === 'draw-line' || state.activeTool === 'draw-polygon') && drawRubberPoints.length >= 2) {
    pushUndo('Draw Graphic');
    state.graphics.push({
      kind: state.activeTool === 'draw-polygon' ? 'polygon' : 'line',
      coords: [...drawRubberPoints]
    });
    drawRubberPoints = [];
    redraw();
  }
});

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (state.viewMode === 'scene') {
    state.scene3d.zoom = Math.max(0.45, Math.min(3.0, state.scene3d.zoom * (e.deltaY < 0 ? 1.1 : 0.91)));
    redraw();
    return;
  }

  if (state.viewMode === 'layout') {
    state.layoutZoom = Math.max(0.35, Math.min(3.0, state.layoutZoom * (e.deltaY < 0 ? 1.12 : 0.89)));
    redraw();
    return;
  }
  if (!activeTransform) return;
  const rect = canvas.getBoundingClientRect();
  const worldPt = activeTransform.toWorld(e.clientX - rect.left, e.clientY - rect.top);
  zoomByFactor(e.deltaY < 0 ? 0.8 : 1.25, worldPt);
}, { passive: false });

// ---------- Tool & Panel Controllers ----------
function setTool(toolName) {
  state.activeTool = toolName;
  drawRubberPoints = [];
  state.editing.sketchPoints = [];
  document.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === toolName));

  canvas.className = toolName === 'pan' ? '' : toolName === 'identify' ? 'pointer' : 'crosshair';
  document.getElementById('measureHud').classList.toggle('hidden', toolName !== 'measure');
  document.getElementById('elevProfileHud').classList.toggle('hidden', toolName !== 'elev-profile');

  const hints = {
    pan: 'Pan: Drag map to move',
    'zoom-in': 'Zoom In: Click or drag a rectangle',
    'zoom-out': 'Zoom Out: Click or drag a rectangle',
    'select-features': 'Select Features: Click or drag box (Shift to add)',
    'select-elements': 'Select Elements: Click or drag layout/graphic items',
    identify: 'Identify: Click any feature or DEM pixel to inspect',
    measure: 'Measure: Click vertices, double-click to finish',
    'elev-profile': 'Elevation Profile: Click across a Raster/DEM layer, double-click to profile',
    'create-feature': 'Sketch: Click to digitize vertices, double-click to finish',
    'edit-move': 'Edit Tool: Drag features to reposition'
  };
  document.getElementById('statusToolHint').textContent = hints[toolName] || `Tool: ${toolName}`;
  redraw();
}

function populateSceneHud() {
  const modeSel = document.getElementById('sceneModeSelect');
  const extSel = document.getElementById('sceneExtrudeSelect');
  if (modeSel) modeSel.value = state.scene3d.mode || 'globe';
  if (extSel) {
    const activeVec = state.layers.find((l) => l.id === state.activeLayerId && l.kind === 'vector') || state.layers.find((l) => l.kind === 'vector');
    const feats = activeVec?.data.features || [];
    const numFields = feats.length
      ? Object.keys(feats[0].properties || {}).filter((k) => feats.some((f) => typeof f.properties?.[k] === 'number'))
      : [];
    extSel.innerHTML = `<option value="">None</option>` + numFields.map((f) => `<option value="${f}">${f}</option>`).join('');
    extSel.value = numFields.includes(state.scene3d.extrudeField) ? state.scene3d.extrudeField : '';
  }
}

function populateChartHud() {
  const layerSel = document.getElementById('chartLayerSelect');
  const typeSel = document.getElementById('chartTypeSelect');
  const fieldSel = document.getElementById('chartFieldSelect');
  const ySel = document.getElementById('chartYFieldSelect');
  if (!layerSel) return;

  const vecs = state.layers.filter((l) => l.kind === 'vector');
  layerSel.innerHTML = vecs.map((l) => `<option value="${l.id}">${l.name}</option>`).join('');
  if (vecs.length && (!state.chartConfig.layerId || !vecs.some((v) => v.id === state.chartConfig.layerId))) {
    state.chartConfig.layerId = vecs[0].id;
  }
  if (state.chartConfig.layerId) layerSel.value = state.chartConfig.layerId;
  typeSel.value = state.chartConfig.type || 'bar';

  const curLayer = vecs.find((v) => v.id === state.chartConfig.layerId);
  const allFields = Object.keys(curLayer?.data.features[0]?.properties || {});
  const numFields = allFields.filter((k) => curLayer.data.features.some((f) => typeof f.properties?.[k] === 'number'));
  fieldSel.innerHTML = allFields.map((f) => `<option value="${f}">${f}</option>`).join('');
  ySel.innerHTML = numFields.map((f) => `<option value="${f}">${f}</option>`).join('');

  if (allFields.length) {
    if (!allFields.includes(state.chartConfig.field)) state.chartConfig.field = numFields[0] || allFields[0];
    fieldSel.value = state.chartConfig.field;
  }
  if (numFields.length) {
    if (!numFields.includes(state.chartConfig.yField)) state.chartConfig.yField = numFields[1] || numFields[0];
    ySel.value = state.chartConfig.yField;
  }
  ySel.classList.toggle('hidden', state.chartConfig.type !== 'scatter');
}

function setViewMode(mode) {
  state.viewMode = mode;
  document.getElementById('btnDataView').classList.toggle('active', mode === 'data');
  document.getElementById('btnSceneView').classList.toggle('active', mode === 'scene');
  document.getElementById('btnLayoutView').classList.toggle('active', mode === 'layout');
  document.getElementById('btnChartView')?.classList.toggle('active', mode === 'chart');
  document.getElementById('scene3dHud').classList.toggle('hidden', mode !== 'scene');
  document.getElementById('chartHud')?.classList.toggle('hidden', mode !== 'chart');
  if (mode === 'scene') populateSceneHud();
  if (mode === 'chart') populateChartHud();
  redraw();
}

function openRightTab(tabName) {
  document.getElementById('dockRight').classList.remove('hidden');
  document.querySelectorAll('.dock-tab').forEach((t) => t.classList.toggle('active', t.dataset.rightTab === tabName));
  document.querySelectorAll('.dock-pane').forEach((p) => p.classList.toggle('active', p.id === `pane-${tabName}`));
  if (tabName === 'symbology') renderSymbologyPane();
}

function renderSymbologyPane() {
  const box = document.getElementById('symbologySideBody');
  if (!box) return;
  const layer = state.layers.find((l) => l.id === state.activeLayerId) || state.layers[0];
  if (!layer) {
    box.innerHTML = '<div style="color:var(--geo-text-muted);font-size:11px;">No layer selected in Contents.</div>';
    return;
  }
  if (layer.kind === 'raster') {
    box.innerHTML = `
      <div style="font-weight:700;color:var(--geo-primary);margin-bottom:8px;">${layer.name} (Raster)</div>
      <div class="form-group">
        <label class="form-label">Color Stretch / Mode</label>
        <select class="form-control" id="sideRastMode">
          <option value="terrain" ${layer.symbology.mode === 'terrain' ? 'selected' : ''}>Elevation Terrain</option>
          <option value="hillshade" ${layer.symbology.mode === 'hillshade' ? 'selected' : ''}>Analytical Hillshade</option>
          <option value="geodemia" ${layer.symbology.mode === 'geodemia' ? 'selected' : ''}>Geodemia Indigo-Cyan</option>
          <option value="hydrology" ${layer.symbology.mode === 'hydrology' ? 'selected' : ''}>Hydrology Blue</option>
          <option value="risk" ${layer.symbology.mode === 'risk' ? 'selected' : ''}>Risk / Slope Ramp</option>
          <option value="gray" ${layer.symbology.mode === 'gray' ? 'selected' : ''}>Grayscale</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">Opacity (${Math.round((layer.symbology.opacity ?? 0.8) * 100)}%)</label>
        <input type="range" min="0.1" max="1" step="0.05" id="sideRastOp" value="${layer.symbology.opacity ?? 0.8}" class="form-control" />
      </div>
    `;
    document.getElementById('sideRastMode').onchange = (e) => { layer.symbology.mode = e.target.value; refreshAll(); };
    document.getElementById('sideRastOp').oninput = (e) => { layer.symbology.opacity = Number(e.target.value); redraw(); };
    return;
  }

  const fields = Object.keys(layer.data.features[0]?.properties || {});
  box.innerHTML = `
    <div style="font-weight:700;color:var(--geo-primary);margin-bottom:8px;">${layer.name}</div>
    <div class="form-group">
      <label class="form-label">Primary Symbology</label>
      <select class="form-control" id="sideSymMode">
        <option value="single" ${layer.symbology.mode === 'single' ? 'selected' : ''}>Single Symbol</option>
        <option value="categorized" ${layer.symbology.mode === 'categorized' ? 'selected' : ''}>Unique Values</option>
        <option value="graduated" ${layer.symbology.mode === 'graduated' ? 'selected' : ''}>Graduated Colors</option>
        ${layer.geomType === 'point' ? `<option value="heatmap" ${layer.symbology.mode === 'heatmap' ? 'selected' : ''}>Heatmap (Kernel Density)</option>` : ''}
      </select>
    </div>
    <div class="form-group">
      <label class="form-label">Field</label>
      <select class="form-control" id="sideSymField">
        <option value="">-- Select Field --</option>
        ${fields.map((f) => `<option value="${f}" ${layer.symbology.field === f ? 'selected' : ''}>${f}</option>`).join('')}
      </select>
    </div>
    <div class="grid-2">
      <div class="form-group">
        <label class="form-label">Color</label>
        <input type="color" id="sideSymColor" value="${layer.symbology.fillColor}" class="form-control" style="height:30px;padding:2px;" />
      </div>
      <div class="form-group">
        <label class="form-label">Ramp</label>
        <select class="form-control" id="sideSymRamp">
          ${Object.keys(GEODEMIA_PALETTES).map((p) => `<option value="${p}" ${layer.symbology.palette === p ? 'selected' : ''}>${p}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-group">
      <label class="form-label">Opacity (${Math.round((layer.symbology.opacity ?? 0.6) * 100)}%)</label>
      <input type="range" min="0.1" max="1" step="0.05" id="sideSymOp" value="${layer.symbology.opacity ?? 0.6}" class="form-control" />
    </div>
    <label style="display:flex;align-items:center;gap:6px;margin-top:6px;">
      <input type="checkbox" id="sideSymLbl" ${layer.labeling?.enabled ? 'checked' : ''} /> Show Map Labels
    </label>
  `;
  const apply = () => {
    layer.symbology.mode = document.getElementById('sideSymMode').value;
    layer.symbology.field = document.getElementById('sideSymField').value;
    layer.symbology.fillColor = document.getElementById('sideSymColor').value;
    layer.symbology.palette = document.getElementById('sideSymRamp').value;
    layer.symbology.opacity = Number(document.getElementById('sideSymOp').value);
    layer.symbology.rules = computeSymbologyRules(layer);
    layer.labeling.enabled = document.getElementById('sideSymLbl').checked;
    refreshAll();
  };
  ['sideSymMode', 'sideSymField', 'sideSymColor', 'sideSymRamp', 'sideSymLbl'].forEach((id) => {
    document.getElementById(id).onchange = apply;
  });
  document.getElementById('sideSymOp').oninput = apply;
}

function openBottomPanel(tabName) {
  document.getElementById('dockBottom').classList.remove('hidden');
  document.querySelectorAll('.bottom-tab').forEach((t) => t.classList.toggle('active', t.dataset.bottomTab === tabName));
  document.getElementById('bottomAttrPane').style.display = tabName === 'attr' ? 'flex' : 'none';
  document.getElementById('bottomConsolePane').classList.toggle('active', tabName === 'console');
  if (tabName === 'attr') renderAttributeTable();
  setTimeout(redraw, 20);
}

function refreshAll() {
  renderTOC();
  renderAttributeTable();
  renderGpResults();
  if (state.viewMode === 'scene') populateSceneHud();
  if (state.viewMode === 'chart') populateChartHud();
  if (document.getElementById('pane-symbology')?.classList.contains('active')) renderSymbologyPane();
  redraw();
}

const dialogHooks = {
  onUpdated: refreshAll,
  onResults: () => {
    renderGpResults();
    openRightTab('results');
  },
  toast,
  zoomToFeature,
  createEmptyVectorLayer,
  addFeatureCollection: (name, fc, sourcePath) => {
    pushUndo(`Add ${name}`);
    const layer = createVectorLayer(name, fc, { sourcePath });
    state.layers.unshift(layer);
    state.activeLayerId = layer.id;
    refreshAll();
    zoomToLayer(layer);
    toast(`Added layer ${name} (${fc.features.length} features)`);
  }
};

// ---------- Action Dispatcher ----------
async function handleAction(action) {
  const api = window.geodemiaAPI;
  switch (action) {
    case 'show-start-page':
      renderRecentProjects();
      document.getElementById('startPage')?.classList.add('open');
      break;
    case 'new-map':
      pushUndo('New Map');
      startBlankWorkspace('data', 'globe');
      toast('Created blank map document');
      break;
    case 'new-feature-layer':
      showNewFeatureLayerDialog(dialogHooks);
      break;
    case 'open-map': {
      const p = await api.openProjectDialog();
      if (p) {
        loadProjectDocument(await api.readText(p), p);
        recordRecentProject(p, state.projectName);
        document.getElementById('startPage')?.classList.remove('open');
        updateBookmarksMenu();
        refreshAll();
        toast(`Opened ${state.projectName}`);
      }
      break;
    }
    case 'save-map':
    case 'save-map-as': {
      let target = action === 'save-map' ? state.projectPath : null;
      if (!target) target = await api.saveProjectDialog(state.projectName);
      if (target) {
        state.projectPath = target;
        state.projectName = api.pathBasename(target);
        await api.writeText(target, serializeProject());
        recordRecentProject(target, state.projectName);
        state.dirty = false;
        updateHeaderTitle();
        toast(`Saved ${state.projectName}`);
      }
      break;
    }
    case 'add-data': {
      const paths = await api.openDataDialog();
      for (const p of paths) await addDataFromPath(p);
      break;
    }
    case 'add-xy': {
      const paths = await api.openDataDialog();
      const csv = paths.find((p) => p.toLowerCase().endsWith('.csv'));
      if (csv) await showAddXYDialog(csv, dialogHooks);
      else if (paths.length) toast('Select a .csv file for Add XY Data.');
      break;
    }
    case 'export-map-png': {
      const target = await api.saveExportDialog({
        title: 'Export Map as PNG',
        defaultName: `${state.projectName.replace(/\.gmx$/i, '')}.png`,
        filters: [{ name: 'PNG Image (*.png)', extensions: ['png'] }]
      });
      if (target) {
        const dataUrl = canvas.toDataURL('image/png');
        await api.writeBase64(target, dataUrl.split(',')[1]);
        toast(`Exported map PNG to ${api.pathBasename(target)}`);
      }
      break;
    }
    case 'export-map-svg': {
      const target = await api.saveExportDialog({
        title: 'Export Map as SVG',
        defaultName: `${state.projectName.replace(/\.gmx$/i, '')}.svg`,
        filters: [{ name: 'SVG Vector (*.svg)', extensions: ['svg'] }]
      });
      if (target) {
        await api.writeText(target, exportMapToSVG(1200, 800, evaluateWhereClause));
        toast(`Exported SVG vector map to ${api.pathBasename(target)}`);
      }
      break;
    }
    case 'exit-app':
      api.close();
      break;

    // Edit
    case 'undo':
      if (state.undoStack.length) {
        state.redoStack.push({
          layers: state.layers.map((l) => ({ ...l, selectedUids: Array.from(l.selectedUids || []) })),
          graphics: state.graphics
        });
        restoreSnapshot(state.undoStack.pop());
        refreshAll();
        toast('Undid last action');
      }
      break;
    case 'redo':
      if (state.redoStack.length) {
        restoreSnapshot(state.redoStack.pop());
        refreshAll();
        toast('Redid action');
      }
      break;
    case 'copy-features': {
      const copied = [];
      state.layers.forEach((l) => {
        if (l.kind === 'vector' && l.selectedUids?.size) {
          l.data.features.forEach((f) => {
            if (l.selectedUids.has(f._uid)) copied.push(JSON.parse(JSON.stringify(f)));
          });
        }
      });
      state.clipboardFeatures = copied;
      toast(`Copied ${copied.length} feature(s)`);
      break;
    }
    case 'paste-features': {
      const target = state.layers.find((l) => l.id === state.activeLayerId && l.kind === 'vector');
      if (target && state.clipboardFeatures.length) {
        pushUndo('Paste Features');
        state.clipboardFeatures.forEach((f) => {
          f._uid = `f_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
          target.data.features.push(f);
        });
        refreshAll();
        toast(`Pasted ${state.clipboardFeatures.length} feature(s) into ${target.name}`);
      }
      break;
    }
    case 'delete-selected':
      pushUndo('Delete Selected');
      state.layers.forEach((l) => {
        if (l.kind === 'vector' && l.selectedUids?.size) {
          l.data.features = l.data.features.filter((f) => !l.selectedUids.has(f._uid));
          l.selectedUids.clear();
        }
      });
      refreshAll();
      break;
    case 'clear-selection':
      state.layers.forEach((l) => l.selectedUids?.clear());
      refreshAll();
      break;

    // View & Nav
    case 'view-data': setViewMode('data'); break;
    case 'view-scene': setViewMode('scene'); break;
    case 'view-scene-globe':
      state.scene3d.mode = 'globe';
      setViewMode('scene');
      break;
    case 'view-scene-local':
      state.scene3d.mode = 'local';
      setViewMode('scene');
      break;
    case 'view-layout': setViewMode('layout'); break;
    case 'view-chart': setViewMode('chart'); break;
    case 'toggle-swipe': {
      state.swipe.enabled = !state.swipe.enabled;
      if (state.swipe.enabled) {
        state.swipe.layerId = state.activeLayerId || state.layers[0]?.id || null;
        if (!state.swipe.layerId) {
          state.swipe.enabled = false;
          toast('Load at least one layer to use Layer Swipe.');
          break;
        }
      }
      document.getElementById('btnSwipeToggleImg')?.classList.toggle('active', state.swipe.enabled);
      document.getElementById('btnSwipeToggleFeat')?.classList.toggle('active', state.swipe.enabled);
      setViewMode('data');
      toast(state.swipe.enabled ? 'Layer Swipe active — drag the vertical divider across the map.' : 'Layer Swipe disabled.');
      break;
    }
    case 'full-extent':
      state.extent = getFullDataExtent();
      pushExtentHistory(state.extent);
      redraw();
      break;
    case 'fixed-zoom-in': zoomByFactor(0.72); break;
    case 'fixed-zoom-out': zoomByFactor(1.38); break;
    case 'prev-extent':
      if (state.extentHistIdx > 0) {
        state.extentHistIdx--;
        state.extent = { ...state.extentHistory[state.extentHistIdx] };
        redraw();
      }
      break;
    case 'next-extent':
      if (state.extentHistIdx < state.extentHistory.length - 1) {
        state.extentHistIdx++;
        state.extent = { ...state.extentHistory[state.extentHistIdx] };
        redraw();
      }
      break;
    case 'refresh': redraw(); break;
    case 'toggle-pause':
      state.paused = !state.paused;
      document.getElementById('btnPauseDraw').classList.toggle('active', state.paused);
      redraw();
      break;
    case 'toggle-grid': state.showGrid = !state.showGrid; redraw(); break;
    case 'toggle-theme':
      state.theme = state.theme === 'light' ? 'dark' : 'light';
      document.body.classList.toggle('theme-dark', state.theme === 'dark');
      redraw();
      break;

    // Bookmarks
    case 'create-bookmark':
      openModal('Create Spatial Bookmark', '<div class="form-group"><label class="form-label">Bookmark Name</label><input class="form-control" id="bmNameIn" placeholder="e.g. Floodplain Focus" /></div>', [
        { label: 'Cancel', onClick: closeModal },
        {
          label: 'Create',
          cls: 'btn-primary',
          onClick: () => {
            const nm = document.getElementById('bmNameIn').value.trim();
            if (nm) {
              state.bookmarks.push({ name: nm, extent: { ...state.extent } });
              updateBookmarksMenu();
              toast(`Saved bookmark "${nm}"`);
            }
            closeModal();
          }
        }
      ]);
      break;
    case 'manage-bookmarks': showBookmarksDialog(dialogHooks); break;

    // Insert (Layout Elements)
    case 'insert-title':
      setViewMode('layout');
      state.layoutElements.push({ id: `el_${Date.now()}`, type: 'title', text: 'New Map Title', x: 0.08, y: 0.04, w: 0.55, h: 0.06, fontSize: 18 });
      redraw();
      break;
    case 'insert-text':
      setViewMode('layout');
      state.layoutElements.push({ id: `el_${Date.now()}`, type: 'text', text: 'Source: Geodemia GIS Lab', x: 0.08, y: 0.91, w: 0.4, h: 0.04 });
      redraw();
      break;
    case 'insert-legend':
      setViewMode('layout');
      if (!state.layoutElements.some((e) => e.type === 'legend')) {
        state.layoutElements.push({ id: `el_${Date.now()}`, type: 'legend', x: 0.75, y: 0.14, w: 0.2, h: 0.45 });
      }
      redraw();
      break;
    case 'insert-north':
      setViewMode('layout');
      state.layoutElements.push({ id: `el_${Date.now()}`, type: 'north', x: 0.82, y: 0.62, w: 0.08, h: 0.12 });
      redraw();
      break;
    case 'insert-scalebar':
      setViewMode('layout');
      state.layoutElements.push({ id: `el_${Date.now()}`, type: 'scalebar', x: 0.74, y: 0.79, w: 0.21, h: 0.08 });
      redraw();
      break;
    case 'insert-neatline':
      setViewMode('layout');
      if (!state.layoutElements.some((e) => e.type === 'neatline')) {
        state.layoutElements.push({ id: `el_${Date.now()}`, type: 'neatline', x: 0.03, y: 0.02, w: 0.94, h: 0.96 });
      }
      redraw();
      break;

    // Layout Controls
    case 'layout-whole-page':
      state.layoutZoom = 1.0;
      state.layoutPan = { x: 0, y: 0 };
      redraw();
      break;
    case 'layout-zoom-100':
      state.layoutZoom = 1.35;
      state.layoutPan = { x: 0, y: 0 };
      redraw();
      break;
    case 'page-setup': showPageSetupDialog(dialogHooks); break;

    // Selection
    case 'select-by-attributes': showSelectByAttributesDialog(dialogHooks); break;
    case 'select-by-location': showSelectByLocationDialog(dialogHooks); break;
    case 'zoom-selected': {
      const selFeats = state.layers.flatMap((l) =>
        l.kind === 'vector' ? l.data.features.filter((f) => l.selectedUids?.has(f._uid)) : []
      );
      if (selFeats.length) zoomToFeature(window.turf.featureCollection(selFeats));
      else toast('No features currently selected.');
      break;
    }
    case 'switch-selection': {
      const layer = state.layers.find((l) => l.id === state.activeLayerId && l.kind === 'vector');
      if (layer) {
        const next = new Set();
        layer.data.features.forEach((f) => {
          if (!layer.selectedUids.has(f._uid)) next.add(f._uid);
        });
        layer.selectedUids = next;
        refreshAll();
      }
      break;
    }

    // Geoprocessing (Docked Tool Runner)
    case 'gp-buffer': openToolInGeoprocPane('buffer', 'Buffer'); break;
    case 'gp-clip': openToolInGeoprocPane('clip', 'Clip'); break;
    case 'gp-intersect': openToolInGeoprocPane('intersect', 'Intersect'); break;
    case 'gp-union': openToolInGeoprocPane('union', 'Union'); break;
    case 'gp-merge': openToolInGeoprocPane('merge_layers', 'Merge Layers'); break;
    case 'gp-dissolve': openToolInGeoprocPane('dissolve', 'Dissolve'); break;
    case 'gp-spatial-join': openToolInGeoprocPane('spatial_join', 'Spatial Join'); break;
    case 'gp-near': openToolInGeoprocPane('near_distance', 'Near Distance'); break;
    case 'gp-hillshade': openToolInGeoprocPane('dem_hillshade', 'DEM Hillshade'); break;
    case 'gp-slope': openToolInGeoprocPane('dem_slope', 'DEM Slope (Degrees)'); break;
    case 'gp-aspect': openToolInGeoprocPane('dem_aspect', 'DEM Aspect (Degrees)'); break;
    case 'gp-flow-dir': openToolInGeoprocPane('dem_flow_dir', 'Flow Direction (D8)'); break;
    case 'gp-flow-accum': openToolInGeoprocPane('dem_flow_accum', 'Flow Accumulation'); break;
    case 'gp-zonal': openToolInGeoprocPane('zonal_stats', 'Zonal Statistics'); break;
    case 'gp-contours': openToolInGeoprocPane('dem_contours', 'Elevation Contours'); break;
    case 'gp-stats': openToolInGeoprocPane('summary_stats', 'Summary Statistics'); break;
    case 'gp-centroids': openToolInGeoprocPane('feature_to_point', 'Feature To Point (Centroids)'); break;
    case 'gp-voronoi': openToolInGeoprocPane('voronoi', 'Thiessen / Voronoi Polygons'); break;
    case 'gp-hull': openToolInGeoprocPane('convex_hull', 'Minimum Bounding Geometry'); break;
    case 'gp-fishnet': openToolInGeoprocPane('fishnet', 'Create Fishnet Grid'); break;
    case 'layer-props': {
      const l = state.layers.find((x) => x.id === state.activeLayerId) || state.layers[0];
      if (l) showLayerPropertiesDialog(l, dialogHooks);
      else toast('Select a layer in Contents first.');
      break;
    }
    case 'zoom-active-layer': {
      const l = state.layers.find((x) => x.id === state.activeLayerId) || state.layers[0];
      if (l) zoomToLayer(l);
      break;
    }
    case 'toggle-active-labels': {
      const l = state.layers.find((x) => x.id === state.activeLayerId && x.kind === 'vector');
      if (!l) return toast('Select a vector layer first.');
      l.labeling.enabled = !l.labeling.enabled;
      refreshAll();
      toast(`Labels ${l.labeling.enabled ? 'enabled' : 'disabled'} for ${l.name}`);
      break;
    }
    case 'join-active-layer': {
      const l = state.layers.find((x) => x.id === state.activeLayerId && x.kind === 'vector');
      if (l) showJoinDataDialog(l, dialogHooks);
      else toast('Select a vector layer first.');
      break;
    }
    case 'create-from-selected': {
      const l = state.layers.find((x) => x.id === state.activeLayerId && x.kind === 'vector');
      if (!l || !l.selectedUids?.size) return toast('Select features in the active vector layer first.');
      const sel = l.data.features.filter((f) => l.selectedUids.has(f._uid));
      const copy = JSON.parse(JSON.stringify({ type: 'FeatureCollection', features: sel }));
      dialogHooks.addFeatureCollection(`${l.name}_Selected`, copy);
      break;
    }
    case 'export-layer-geojson': {
      const l = state.layers.find((x) => x.id === state.activeLayerId && x.kind === 'vector') || state.layers.find((x) => x.kind === 'vector');
      if (l) await exportVectorLayer(l, 'geojson');
      else toast('No vector layer available to export.');
      break;
    }
    case 'raster-terrain':
    case 'raster-hydro':
    case 'raster-geodemia':
    case 'raster-hillshade': {
      const rLayer = state.layers.find((l) => l.kind === 'raster');
      if (!rLayer) return toast('No DEM / Raster layer loaded.');
      const modeMap = { 'raster-terrain': 'terrain', 'raster-hydro': 'hydrology', 'raster-geodemia': 'geodemia', 'raster-hillshade': 'hillshade' };
      rLayer.symbology.mode = modeMap[action];
      refreshAll();
      toast(`Raster renderer set to ${rLayer.symbology.mode}`);
      break;
    }

    // Editor
    case 'toggle-editing': toggleEditing(); break;
    case 'save-edits':
      state.dirty = false;
      updateHeaderTitle();
      toast('Edits saved to workspace memory. Use File > Save Map (.gmx) to persist on disk.');
      break;
    case 'toggle-snapping':
      state.editing.snapping = !state.editing.snapping;
      document.getElementById('btnSnapping').classList.toggle('active', state.editing.snapping);
      toast(`Vertex snapping ${state.editing.snapping ? 'enabled' : 'disabled'}`);
      break;
    case 'merge-selected': {
      const l = state.layers.find((x) => x.id === state.editing.targetLayerId && x.kind === 'vector');
      if (!l || l.selectedUids.size < 2) return toast('Select at least 2 polygons in the target layer to merge.');
      const sel = l.data.features.filter((f) => l.selectedUids.has(f._uid));
      try {
        let merged = sel[0];
        for (let i = 1; i < sel.length; i++) merged = window.turf.union(window.turf.featureCollection([merged, sel[i]]));
        pushUndo('Merge Features');
        merged._uid = `f_${Date.now()}`;
        merged.properties = { ...sel[0].properties };
        l.data.features = l.data.features.filter((f) => !l.selectedUids.has(f._uid));
        l.data.features.push(merged);
        l.selectedUids = new Set([merged._uid]);
        refreshAll();
        toast(`Merged ${sel.length} features.`);
      } catch (e) {
        toast(`Merge failed: ${e.message}`);
      }
      break;
    }
    case 'clear-graphics':
      pushUndo('Clear Graphics');
      state.graphics = [];
      redraw();
      break;

    // Windows & Toolbars
    case 'toggle-toc':
      document.getElementById('dockLeft').classList.toggle('hidden');
      setTimeout(redraw, 20);
      break;
    case 'close-right':
      document.getElementById('dockRight').classList.add('hidden');
      setTimeout(redraw, 20);
      break;
    case 'show-catalog': openRightTab('catalog'); break;
    case 'show-toolbox': openRightTab('toolbox'); break;
    case 'show-symbology': openRightTab('symbology'); break;
    case 'show-search': openRightTab('search'); document.getElementById('searchSidebarInput').focus(); break;
    case 'show-results': openRightTab('results'); break;
    case 'toggle-attr':
      if (document.getElementById('dockBottom').classList.contains('hidden')) openBottomPanel('attr');
      else { document.getElementById('dockBottom').classList.add('hidden'); setTimeout(redraw, 20); }
      break;
    case 'toggle-console': openBottomPanel('console'); break;
    case 'close-bottom':
      document.getElementById('dockBottom').classList.add('hidden');
      setTimeout(redraw, 20);
      break;
    case 'toggle-overview':
      document.getElementById('overviewHud').classList.toggle('hidden');
      redraw();
      break;
    case 'toggle-magnifier': {
      const magHud = document.getElementById('magnifierHud');
      magHud.classList.toggle('hidden');
      if (!magHud.classList.contains('hidden')) {
        const cx = (state.extent.minX + state.extent.maxX) / 2;
        const cy = (state.extent.minY + state.extent.maxY) / 2;
        renderMagnifierWindow(magnifierCanvas, hoverWorld || [cx, cy], evaluateWhereClause);
      }
      break;
    }
    case 'toggle-edit-attrs':
      document.getElementById('editAttrsHud').classList.toggle('hidden');
      renderEditAttributesHud();
      break;
    case 'toggle-tb-standard': document.getElementById('tb-standard').classList.toggle('hidden'); break;
    case 'toggle-tb-tools': document.getElementById('tb-tools').classList.toggle('hidden'); break;
    case 'toggle-tb-editor': document.getElementById('tb-editor').classList.toggle('hidden'); break;
    case 'toggle-tb-draw': document.getElementById('tb-draw').classList.toggle('hidden'); break;
    case 'toggle-tb-layout': document.getElementById('tb-layout').classList.toggle('hidden'); break;

    case 'connect-folder': {
      const dir = await api.openFolderDialog();
      if (dir) {
        state.connectedFolders.push({ name: api.pathBasename(dir), path: dir, kind: 'folder' });
        initCatalog();
        toast(`Connected folder: ${dir}`);
      }
      break;
    }
    case 'refresh-catalog': initCatalog(); break;

    // Table Actions
    case 'field-calculator': showFieldCalculatorDialog(state.layers.find((l) => l.id === state.attrLayerId), dialogHooks); break;
    case 'add-field': showAddFieldDialog(state.layers.find((l) => l.id === state.attrLayerId), dialogHooks); break;
    case 'field-stats': showFieldStatisticsDialog(state.layers.find((l) => l.id === state.attrLayerId)); break;
    case 'export-layer-csv': {
      const l = state.layers.find((x) => x.id === state.attrLayerId);
      if (l) await exportVectorLayer(l, 'csv');
      break;
    }

    // Dialogs
    case 'crs-dialog': showCRSDialog(dialogHooks); break;
    case 'find-features': showFindFeaturesDialog(dialogHooks); break;
    case 'go-to-xy': showGoToXYDialog(dialogHooks); break;
    case 'about-app': showAboutDialog(); break;
    case 'help-guide':
      openModal('Geodemia GIS Quick Guide', `
        <ul style="line-height:1.7;padding-left:18px;font-size:12px;">
          <li><b>Navigation:</b> Scroll wheel to zoom, drag with Pan tool, use Spatial Bookmarks or Overview map.</li>
          <li><b>Symbology &amp; Labels:</b> Double-click or right-click any layer in the Table of Contents.</li>
          <li><b>Selection:</b> Use Select Features tool, Select By Attributes (SQL), or Select By Location.</li>
          <li><b>Geoprocessing:</b> Open <b>Toolbox</b> on the right to run Buffer, Clip, Intersect, Spatial Join, Dissolve, Voronoi, DEM Hillshade, Slope, or Elevation Contours.</li>
          <li><b>Editing:</b> Click <b>Start Editing</b> on the Editor toolbar to sketch new points/lines/polygons or move existing features.</li>
          <li><b>Cartographic Layout:</b> Switch to <b>Layout View</b> (bottom-left) to arrange Title, Legend, North Arrow, and Scale Bar, then export PNG/SVG.</li>
        </ul>
      `, [{ label: 'Got It', cls: 'btn-primary', onClick: closeModal }]);
      break;
  }
}

// ---------- Geodemia Scripting Console ----------
function runConsoleCommand(raw) {
  const out = document.getElementById('consoleOutput');
  const log = (html) => {
    const div = document.createElement('div');
    div.innerHTML = html;
    out.appendChild(div);
    out.scrollTop = out.scrollHeight;
  };
  log(`<span style="color:#06D9FA;">&gt;&gt;&gt;</span> ${raw}`);

  const env = {
    help: () => log('Commands: <code>layers()</code>, <code>zoomTo("name")</code>, <code>buffer("name", km)</code>, <code>select("name", "SQL")</code>, <code>contours("dem", intervalM)</code>, <code>clear()</code>'),
    layers: () => log(state.layers.map((l, i) => `[${i}] <b>${l.name}</b> (${l.kind}${l.kind === 'vector' ? ', ' + l.data.features.length + ' feats' : ''})`).join('<br/>')),
    zoomTo: (name) => {
      const l = state.layers.find((x) => x.name.toLowerCase().includes(String(name).toLowerCase()));
      if (!l) return log('<span style="color:#D9534F;">Layer not found.</span>');
      zoomToLayer(l);
      log(`Zoomed to <b>${l.name}</b>`);
    },
    buffer: (name, km = 1) => {
      const l = state.layers.find((x) => x.name.toLowerCase().includes(String(name).toLowerCase()) && x.kind === 'vector');
      if (!l) return log('<span style="color:#D9534F;">Vector layer not found.</span>');
      const r = runGeoprocessingTool('buffer', { inputLayer: l.id, distance: km, units: 'kilometers' });
      refreshAll();
      log(`<span style="color:#7EAC63;">${r.message}</span>`);
    },
    select: (name, where) => {
      const l = state.layers.find((x) => x.name.toLowerCase().includes(String(name).toLowerCase()) && x.kind === 'vector');
      if (!l) return log('<span style="color:#D9534F;">Vector layer not found.</span>');
      const hits = l.data.features.filter((f) => evaluateWhereClause(f.properties, where));
      l.selectedUids = new Set(hits.map((f) => f._uid));
      refreshAll();
      log(`Selected <b>${hits.length}</b> features in ${l.name}`);
    },
    contours: (name, interval = 150) => {
      const l = state.layers.find((x) => x.name.toLowerCase().includes(String(name).toLowerCase()) && x.kind === 'raster');
      if (!l) return log('<span style="color:#D9534F;">Raster layer not found.</span>');
      const r = runGeoprocessingTool('dem_contours', { inputRaster: l.id, interval });
      refreshAll();
      log(`<span style="color:#7EAC63;">${r.message}</span>`);
    },
    clear: () => { out.innerHTML = ''; }
  };

  try {
    const fn = new Function(...Object.keys(env), `return (${raw});`);
    const res = fn(...Object.values(env));
    if (res !== undefined && typeof res !== 'object') log(`<span style="color:#CBD5E1;">${res}</span>`);
  } catch (err) {
    log(`<span style="color:#D9534F;">Error: ${err.message}</span>`);
  }
}

// ---------- Resizers ----------
function setupResizers() {
  const dragResize = (resizerId, onMove) => {
    const el = document.getElementById(resizerId);
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const move = (ev) => { onMove(ev); redraw(); };
      const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  };
  dragResize('resizerLeft', (ev) => {
    const w = Math.max(210, Math.min(480, ev.clientX));
    document.getElementById('dockLeft').style.width = `${w}px`;
  });
  dragResize('resizerRight', (ev) => {
    const w = Math.max(240, Math.min(520, window.innerWidth - ev.clientX));
    document.getElementById('dockRight').style.width = `${w}px`;
  });
  dragResize('resizerBottom', (ev) => {
    const h = Math.max(140, Math.min(500, window.innerHeight - ev.clientY - 24));
    document.getElementById('dockBottom').style.height = `${h}px`;
  });
}

// ---------- Bootstrap Event Listeners ----------
function bindEvents() {
  // Window buttons
  document.getElementById('btnWinMin').onclick = () => window.geodemiaAPI.minimize();
  document.getElementById('btnWinMax').onclick = () => window.geodemiaAPI.maximize();
  document.getElementById('btnWinClose').onclick = () => window.geodemiaAPI.close();

  // Menu dropdowns
  document.querySelectorAll('.menu-trigger').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const item = btn.parentElement;
      const wasOpen = item.classList.contains('open');
      document.querySelectorAll('.menu-item').forEach((m) => m.classList.remove('open'));
      if (!wasOpen) item.classList.add('open');
    };
  });
  document.addEventListener('click', () => {
    document.querySelectorAll('.menu-item').forEach((m) => m.classList.remove('open'));
    document.getElementById('layerContextMenu').classList.remove('open');
  });

  // Global action delegation (also closes Project Backstage when triggered)
  document.querySelectorAll('[data-action]').forEach((el) => {
    el.addEventListener('click', () => {
      document.getElementById('projectBackstage')?.classList.remove('open');
      handleAction(el.dataset.action);
    });
  });
  document.querySelectorAll('.tool-btn').forEach((el) => {
    el.addEventListener('click', () => setTool(el.dataset.tool));
  });

  // Ribbon Tabs & Backstage
  document.querySelectorAll('.ribbon-tab[data-rtab]').forEach((t) => {
    t.onclick = () => {
      document.querySelectorAll('.ribbon-tab').forEach((x) => x.classList.remove('active'));
      t.classList.add('active');
      document.querySelectorAll('.ribbon-panel').forEach((p) => p.classList.toggle('active', p.id === `rpanel-${t.dataset.rtab}`));
      document.getElementById('ribbonBody').classList.remove('collapsed');
    };
  });
  document.getElementById('btnCollapseRibbon')?.addEventListener('click', () => {
    const body = document.getElementById('ribbonBody');
    body.classList.toggle('collapsed');
    document.getElementById('btnCollapseRibbon').innerHTML = body.classList.contains('collapsed') ? '&#9660;' : '&#9650;';
    setTimeout(redraw, 20);
  });
  document.getElementById('btnProjectTab')?.addEventListener('click', () => {
    document.getElementById('projectBackstage').classList.add('open');
  });
  document.getElementById('btnCloseBackstage')?.addEventListener('click', () => {
    document.getElementById('projectBackstage').classList.remove('open');
  });

  // 3D Scene HUD Controls
  document.getElementById('sceneModeSelect')?.addEventListener('change', (e) => {
    state.scene3d.mode = e.target.value;
    redraw();
  });
  document.getElementById('sceneExtrudeSelect')?.addEventListener('change', (e) => {
    state.scene3d.extrudeField = e.target.value;
    redraw();
  });
  document.getElementById('sceneExagSlider')?.addEventListener('input', (e) => {
    state.scene3d.exaggeration = Number(e.target.value);
    redraw();
  });
  document.getElementById('sceneWireframeChk')?.addEventListener('change', (e) => {
    state.scene3d.wireframe = e.target.checked;
    redraw();
  });
  document.getElementById('btnReset3DCam')?.addEventListener('click', () => {
    state.scene3d.yaw = 1.25;
    state.scene3d.pitch = 0.38;
    state.scene3d.zoom = 1.15;
    state.scene3d.exaggeration = 2.2;
    state.scene3d.wireframe = false;
    document.getElementById('sceneExagSlider').value = '2.2';
    document.getElementById('sceneWireframeChk').checked = false;
    redraw();
  });

  // Chart View HUD Controls
  document.getElementById('chartLayerSelect')?.addEventListener('change', (e) => {
    state.chartConfig.layerId = e.target.value;
    populateChartHud();
    redraw();
  });
  document.getElementById('chartTypeSelect')?.addEventListener('change', (e) => {
    state.chartConfig.type = e.target.value;
    document.getElementById('chartYFieldSelect')?.classList.toggle('hidden', e.target.value !== 'scatter');
    redraw();
  });
  document.getElementById('chartFieldSelect')?.addEventListener('change', (e) => {
    state.chartConfig.field = e.target.value;
    redraw();
  });
  document.getElementById('chartYFieldSelect')?.addEventListener('change', (e) => {
    state.chartConfig.yField = e.target.value;
    redraw();
  });

  // Geoprocessing filter & Elevation Profile HUD
  document.getElementById('gpFilterInput')?.addEventListener('input', (e) => {
    renderToolbox(e.target.value);
  });
  document.getElementById('btnCloseElevProfile')?.addEventListener('click', () => {
    document.getElementById('elevProfileHud').classList.add('hidden');
    if (state.activeTool === 'elev-profile') setTool('pan');
  });
  document.getElementById('elevProfileCanvas')?.addEventListener('mousemove', (e) => {
    const c = e.currentTarget;
    const rect = c.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * c.width;
    const ratio = Math.max(0, Math.min(1, (x - 42) / Math.max(1, c.width - 54)));
    state.elevationProfile.hoverRatio = ratio;
    redraw();
  });
  document.getElementById('elevProfileCanvas')?.addEventListener('mouseleave', () => {
    state.elevationProfile.hoverRatio = null;
    redraw();
  });

  // Start Page Templates
  document.getElementById('tplMap')?.addEventListener('click', () => startBlankWorkspace('data', 'globe'));
  document.getElementById('tplGlobe')?.addEventListener('click', () => startBlankWorkspace('scene', 'globe'));
  document.getElementById('tplLocal')?.addEventListener('click', () => startBlankWorkspace('scene', 'local'));
  document.getElementById('tplCatalog')?.addEventListener('click', () => startBlankWorkspace('data', 'globe', 'catalog'));
  document.getElementById('btnCloseStartPage')?.addEventListener('click', () => {
    document.getElementById('startPage')?.classList.remove('open');
    redraw();
  });

  // TOC mode tabs
  document.querySelectorAll('.toc-mode-btn').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.toc-mode-btn').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      state.tocMode = b.dataset.tocMode;
      renderTOC();
    };
  });

  // Right dock tabs
  document.querySelectorAll('.dock-tab').forEach((t) => {
    t.onclick = () => openRightTab(t.dataset.rightTab);
  });

  // Bottom dock tabs
  document.querySelectorAll('.bottom-tab').forEach((t) => {
    t.onclick = () => openBottomPanel(t.dataset.bottomTab);
  });

  // Basemap selector
  const bmSelect = document.getElementById('basemapSelect');
  if (bmSelect) {
    bmSelect.value = state.basemap;
    bmSelect.onchange = (e) => {
      state.basemap = e.target.value;
      redraw();
    };
  }

  // Scale selector
  document.getElementById('scaleCombo').onchange = (e) => {
    const targetScale = Number(e.target.value);
    if (!Number.isFinite(targetScale)) return;
    const curScale = computeMapScale(state.extent, canvas.clientWidth || 800);
    if (curScale > 0) zoomByFactor(targetScale / curScale);
  };

  // Hydrate crisp ArcMap-style SVG icons
  document.querySelectorAll('[data-icon]').forEach((el) => {
    const svg = ICONS[el.dataset.icon];
    if (svg) {
      const txt = el.textContent.trim();
      el.innerHTML = svg + (txt ? `<span>${txt}</span>` : '');
    }
  });

  // Attribute Table controls
  document.getElementById('attrLayerSelect').onchange = (e) => {
    state.attrLayerId = e.target.value;
    attrActiveRowIdx = 0;
    renderAttributeTable();
  };
  document.getElementById('attrSearchInput').oninput = (e) => {
    state.attrSearch = e.target.value;
    renderAttributeTable();
  };
  document.getElementById('btnAttrAll').onclick = () => { state.attrFilterSelected = false; renderAttributeTable(); };
  document.getElementById('btnAttrSelected').onclick = () => { state.attrFilterSelected = true; renderAttributeTable(); };
  document.getElementById('btnAttrAllFooter').onclick = () => { state.attrFilterSelected = false; renderAttributeTable(); };
  document.getElementById('btnAttrSelFooter').onclick = () => { state.attrFilterSelected = true; renderAttributeTable(); };
  document.getElementById('btnCloseEditAttrs').onclick = () => document.getElementById('editAttrsHud').classList.add('hidden');

  const jumpRec = (delta, absolute = false) => {
    const l = state.layers.find((x) => x.id === state.attrLayerId);
    if (!l || !l.data.features.length) return;
    const maxIdx = l.data.features.length - 1;
    attrActiveRowIdx = absolute ? (delta < 0 ? 0 : maxIdx) : Math.max(0, Math.min(maxIdx, attrActiveRowIdx + delta));
    const f = l.data.features[attrActiveRowIdx];
    l.selectedUids = new Set([f._uid]);
    zoomToFeature(f);
    flashFeature(f);
    renderAttributeTable();
  };
  document.getElementById('btnRecFirst').onclick = () => jumpRec(-1, true);
  document.getElementById('btnRecPrev').onclick = () => jumpRec(-1, false);
  document.getElementById('btnRecNext').onclick = () => jumpRec(1, false);
  document.getElementById('btnRecLast').onclick = () => jumpRec(1, true);

  // Measure HUD controls
  document.getElementById('btnCloseMeasure').onclick = () => setTool('pan');
  document.getElementById('btnMeasureLine').onclick = () => { state.measure.mode = 'line'; state.measure.points = []; redraw(); };
  document.getElementById('btnMeasureArea').onclick = () => { state.measure.mode = 'area'; state.measure.points = []; redraw(); };
  document.getElementById('measureUnitSelect').onchange = (e) => { state.measure.unit = e.target.value; redraw(); };

  // Identify & Create Features HUD close
  document.getElementById('btnCloseIdentify').onclick = () => document.getElementById('identifyHud').classList.add('hidden');
  document.getElementById('btnCloseCreateFeatures').onclick = () => document.getElementById('createFeaturesHud').classList.add('hidden');
  document.getElementById('editTargetLayer').onchange = (e) => { state.editing.targetLayerId = e.target.value; };

  // Search sidebar
  document.getElementById('searchSidebarInput').oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    const out = document.getElementById('searchSidebarResults');
    if (!q) { out.innerHTML = ''; return; }
    const hits = [];
    TOOLBOX_CATALOG.forEach((cat) => {
      cat.tools.forEach((t) => {
        if (t.name.toLowerCase().includes(q) || t.desc.toLowerCase().includes(q)) {
          hits.push({ kind: 'tool', title: t.name, desc: cat.category, run: () => showGeoprocessingDialog(t.id, t.name, dialogHooks) });
        }
      });
    });
    state.layers.forEach((l) => {
      if (l.kind === 'vector') {
        l.data.features.forEach((f) => {
          const val = Object.values(f.properties || {}).find((v) => String(v).toLowerCase().includes(q));
          if (val !== undefined) {
            hits.push({ kind: 'feat', title: String(val), desc: `Feature in ${l.name}`, run: () => { l.selectedUids = new Set([f._uid]); zoomToFeature(f); flashFeature(f); } });
          }
        });
      }
    });
    out.innerHTML = hits.slice(0, 30).map((h, i) => `<div class="tool-card search-hit" data-i="${i}"><div class="tool-card-title">${h.kind === 'tool' ? '&#9881;' : '&#128205;'} ${h.title}</div><div class="tool-card-desc">${h.desc}</div></div>`).join('');
    out.querySelectorAll('.search-hit').forEach((el) => { el.onclick = () => hits[Number(el.dataset.i)].run(); });
  };

  // Results clear
  document.getElementById('btnClearResults').onclick = () => { state.gpResults = []; renderGpResults(); };

  // Console input
  document.getElementById('consoleInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.value.trim()) {
      runConsoleCommand(e.target.value.trim());
      e.target.value = '';
    }
  });

  // Coords DD/DMS toggle
  document.getElementById('statusCoords').onclick = () => {
    state.coordFormat = state.coordFormat === 'DD' ? 'DMS' : 'DD';
    toast(`Coordinate display: ${state.coordFormat}`);
  };

  // Modal close
  document.getElementById('modalCloseBtn').onclick = closeModal;
  document.getElementById('modalBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modalBackdrop') closeModal();
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (e.ctrlKey && e.key.toLowerCase() === 'n') { e.preventDefault(); handleAction('new-map'); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'o') { e.preventDefault(); handleAction('open-map'); }
    else if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); handleAction('save-map'); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'd') { e.preventDefault(); handleAction('add-data'); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'z') { e.preventDefault(); handleAction('undo'); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'y') { e.preventDefault(); handleAction('redo'); }
    else if (e.key === 'Delete') handleAction('delete-selected');
    else if (e.key === 'F5') { e.preventDefault(); redraw(); }
    else if (e.altKey && e.key.toLowerCase() === 'v') setViewMode('data');
    else if (e.altKey && e.key.toLowerCase() === 'l') setViewMode('layout');
    else if (e.key === 'Escape') {
      drawRubberPoints = [];
      state.editing.sketchPoints = [];
      closeModal();
      redraw();
    }
  });

  window.addEventListener('resize', redraw);
  setupResizers();
}

// ---------- App Startup ----------
async function main() {
  bindEvents();
  renderToolbox();
  renderRecentProjects();
  updateBookmarksMenu();
  await initCatalog();
  const launchFile = await window.geodemiaAPI.getLaunchFile?.();
  if (launchFile) {
    document.getElementById('startPage')?.classList.remove('open');
    await addDataFromPath(launchFile);
  } else {
    refreshAll();
  }
}

main();
