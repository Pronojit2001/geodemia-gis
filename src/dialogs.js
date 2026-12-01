// Interactive ArcMap-Style Dialogs for Geodemia GIS

import { state, CRS_DEFS, GEODEMIA_PALETTES, convertExtent, projectCoord } from './state.js';
import { computeSymbologyRules, getFullDataExtent } from './renderer.js';
import { evaluateWhereClause, selectByLocation, runGeoprocessingTool } from './geoprocessing.js';
import { parseCSV, csvToGeoJSON } from './formats.js';

const backdrop = () => document.getElementById('modalBackdrop');
const mTitle = () => document.getElementById('modalTitle');
const mBody = () => document.getElementById('modalBody');
const mFoot = () => document.getElementById('modalFoot');

export function closeModal() {
  backdrop().classList.remove('open');
}

export function openModal(title, bodyHtml, buttons = []) {
  mTitle().textContent = title;
  mBody().innerHTML = bodyHtml;
  mFoot().innerHTML = '';
  buttons.forEach((b) => {
    const btn = document.createElement('button');
    btn.className = `btn ${b.cls || ''}`;
    btn.textContent = b.label;
    btn.onclick = () => b.onClick?.();
    mFoot().appendChild(btn);
  });
  backdrop().classList.add('open');
}

// 1. Layer Properties Dialog (General, Source, Symbology, Labels, Definition Query)
export function showLayerPropertiesDialog(layer, hooks) {
  const fields = layer.kind === 'vector' && layer.data.features.length
    ? Object.keys(layer.data.features[0].properties || {})
    : [];
  const numFields = fields.filter((f) =>
    layer.data.features.some((ft) => typeof ft.properties?.[f] === 'number')
  );

  let extText = '';
  if (layer.kind === 'raster') {
    extText = `Bounds: [${layer.raster.bounds.join(', ')}] | Grid: ${layer.raster.cols} x ${layer.raster.rows} | Min/Max: ${layer.raster.minVal} .. ${layer.raster.maxVal} ${layer.raster.unit}`;
  } else if (layer.data.features.length) {
    try {
      const bb = window.turf.bbox(layer.data).map((n) => n.toFixed(4));
      extText = `Extent: [${bb.join(', ')}] | Features: ${layer.data.features.length} | Type: ${layer.geomType.toUpperCase()}`;
    } catch {}
  }

  const html = `
    <div class="prop-tabs">
      <button class="prop-tab active" data-ptab="sym">Symbology</button>
      ${layer.kind === 'vector' ? '<button class="prop-tab" data-ptab="lbl">Labels</button>' : ''}
      ${layer.kind === 'vector' ? '<button class="prop-tab" data-ptab="def">Definition Query</button>' : ''}
      <button class="prop-tab" data-ptab="src">Source</button>
    </div>

    <div class="ptab-pane" id="ptab-sym">
      <div class="form-group">
        <label class="form-label">Layer Name</label>
        <input class="form-control" id="propLayerName" value="${layer.name}" />
      </div>
      ${layer.kind === 'raster' ? `
        <div class="grid-2">
          <div class="form-group">
            <label class="form-label">Raster Renderer</label>
            <select class="form-control" id="propRasterMode">
              <option value="terrain" ${layer.symbology.mode === 'terrain' ? 'selected' : ''}>Elevation Terrain + Shade</option>
              <option value="hillshade" ${layer.symbology.mode === 'hillshade' ? 'selected' : ''}>Analytical Hillshade</option>
              <option value="geodemia" ${layer.symbology.mode === 'geodemia' ? 'selected' : ''}>Geodemia Indigo-Cyan</option>
              <option value="hydrology" ${layer.symbology.mode === 'hydrology' ? 'selected' : ''}>Hydrology Depth Blue</option>
              <option value="risk" ${layer.symbology.mode === 'risk' ? 'selected' : ''}>Risk / Slope Ramp</option>
              <option value="gray" ${layer.symbology.mode === 'gray' ? 'selected' : ''}>Grayscale</option>
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">Opacity (${Math.round((layer.symbology.opacity ?? 0.8) * 100)}%)</label>
            <input type="range" min="0.1" max="1" step="0.05" id="propOpacity" value="${layer.symbology.opacity ?? 0.8}" class="form-control" />
          </div>
        </div>
      ` : `
        <div class="grid-2">
          <div class="form-group">
            <label class="form-label">Symbology Mode</label>
            <select class="form-control" id="propSymMode">
              <option value="single" ${layer.symbology.mode === 'single' ? 'selected' : ''}>Single Symbol</option>
              <option value="categorized" ${layer.symbology.mode === 'categorized' ? 'selected' : ''}>Categories (Unique Values)</option>
              <option value="graduated" ${layer.symbology.mode === 'graduated' ? 'selected' : ''}>Quantities (Graduated Colors)</option>
              ${layer.geomType === 'point' ? `<option value="heatmap" ${layer.symbology.mode === 'heatmap' ? 'selected' : ''}>Heat Map (Kernel Density)</option>` : ''}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">Classification Field</label>
            <select class="form-control" id="propSymField">
              <option value="">-- Select Field --</option>
              ${fields.map((f) => `<option value="${f}" ${layer.symbology.field === f ? 'selected' : ''}>${f}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="grid-3">
          <div class="form-group">
            <label class="form-label">Fill / Symbol Color</label>
            <input type="color" id="propFillColor" value="${layer.symbology.fillColor}" class="form-control" style="height:32px;padding:2px;" />
          </div>
          <div class="form-group">
            <label class="form-label">Outline Color</label>
            <input type="color" id="propStrokeColor" value="${layer.symbology.strokeColor || '#192E5B'}" class="form-control" style="height:32px;padding:2px;" />
          </div>
          <div class="form-group">
            <label class="form-label">Color Ramp</label>
            <select class="form-control" id="propPalette">
              ${Object.keys(GEODEMIA_PALETTES).map((p) => `<option value="${p}" ${layer.symbology.palette === p ? 'selected' : ''}>${p.toUpperCase()}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="grid-3">
          <div class="form-group">
            <label class="form-label">Opacity (${Math.round((layer.symbology.opacity ?? 0.6) * 100)}%)</label>
            <input type="range" min="0.1" max="1" step="0.05" id="propOpacity" value="${layer.symbology.opacity ?? 0.6}" class="form-control" />
          </div>
          <div class="form-group">
            <label class="form-label">${layer.geomType === 'point' ? 'Point Size (px)' : 'Stroke Width (px)'}</label>
            <input type="number" min="1" max="20" step="0.5" id="propSize" value="${layer.geomType === 'point' ? (layer.symbology.pointSize || 6) : (layer.symbology.strokeWidth || 1.5)}" class="form-control" />
          </div>
          <div class="form-group">
            <label class="form-label">Classes / Method</label>
            <select class="form-control" id="propMethod">
              <option value="quantile" ${layer.symbology.method === 'quantile' ? 'selected' : ''}>Quantile (5)</option>
              <option value="equal" ${layer.symbology.method === 'equal' ? 'selected' : ''}>Equal Interval (5)</option>
            </select>
          </div>
        </div>
      `}
    </div>

    ${layer.kind === 'vector' ? `
    <div class="ptab-pane" id="ptab-lbl" style="display:none;">
      <div class="form-group">
        <label style="display:flex;align-items:center;gap:8px;font-weight:600;">
          <input type="checkbox" id="propLblEnabled" ${layer.labeling.enabled ? 'checked' : ''} />
          Label features in this layer
        </label>
      </div>
      <div class="grid-3">
        <div class="form-group">
          <label class="form-label">Label Field</label>
          <select class="form-control" id="propLblField">
            ${fields.map((f) => `<option value="${f}" ${layer.labeling.field === f ? 'selected' : ''}>${f}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Font Size</label>
          <input type="number" class="form-control" id="propLblSize" value="${layer.labeling.fontSize || 11}" min="8" max="24" />
        </div>
        <div class="form-group">
          <label class="form-label">Text Color</label>
          <input type="color" class="form-control" id="propLblColor" value="${layer.labeling.color || '#192E5B'}" style="height:32px;padding:2px;" />
        </div>
      </div>
      <label style="display:flex;align-items:center;gap:8px;">
        <input type="checkbox" id="propLblHalo" ${layer.labeling.halo ? 'checked' : ''} /> White text halo for readability
      </label>
    </div>

    <div class="ptab-pane" id="ptab-def" style="display:none;">
      <div class="form-group">
        <label class="form-label">SQL Definition Query (filters drawn features)</label>
        <textarea class="form-control" id="propDefQuery" rows="3" placeholder="e.g. FLOOD_RISK = 'High' AND AREA_KM2 > 100">${layer.definitionQuery || ''}</textarea>
      </div>
      <div style="font-size:11px;color:var(--geo-text-muted);">
        Available fields: ${fields.join(', ')}
      </div>
    </div>
    ` : ''}

    <div class="ptab-pane" id="ptab-src" style="display:none;">
      <div class="form-group">
        <label class="form-label">Data Source Path</label>
        <input class="form-control" readonly value="${layer.sourcePath}" />
      </div>
      <div class="form-group">
        <label class="form-label">Spatial Reference</label>
        <input class="form-control" readonly value="${layer.crs}" />
      </div>
      <div style="padding:8px;background:var(--geo-panel-alt);border-radius:4px;font-family:var(--font-mono);font-size:11px;">
        ${extText}
      </div>
    </div>
  `;

  openModal(`Layer Properties — ${layer.name}`, html, [
    { label: 'Cancel', onClick: closeModal },
    {
      label: 'Apply & OK',
      cls: 'btn-primary',
      onClick: () => {
        layer.name = document.getElementById('propLayerName').value.trim() || layer.name;
        layer.symbology.opacity = Number(document.getElementById('propOpacity').value);
        if (layer.kind === 'raster') {
          layer.symbology.mode = document.getElementById('propRasterMode').value;
        } else {
          layer.symbology.mode = document.getElementById('propSymMode').value;
          layer.symbology.field = document.getElementById('propSymField').value;
          layer.symbology.fillColor = document.getElementById('propFillColor').value;
          layer.symbology.strokeColor = document.getElementById('propStrokeColor').value;
          layer.symbology.palette = document.getElementById('propPalette').value;
          layer.symbology.method = document.getElementById('propMethod').value;
          const sz = Number(document.getElementById('propSize').value) || 2;
          if (layer.geomType === 'point') layer.symbology.pointSize = sz;
          else layer.symbology.strokeWidth = sz;
          layer.symbology.rules = computeSymbologyRules(layer);

          layer.labeling.enabled = document.getElementById('propLblEnabled').checked;
          layer.labeling.field = document.getElementById('propLblField').value;
          layer.labeling.fontSize = Number(document.getElementById('propLblSize').value) || 11;
          layer.labeling.color = document.getElementById('propLblColor').value;
          layer.labeling.halo = document.getElementById('propLblHalo').checked;
          layer.definitionQuery = document.getElementById('propDefQuery').value.trim();
        }
        closeModal();
        hooks.onUpdated();
        hooks.toast(`Updated properties for ${layer.name}`);
      }
    }
  ]);

  // Wire property tabs
  document.querySelectorAll('.prop-tab').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.prop-tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.ptab-pane').forEach((p) => (p.style.display = 'none'));
      btn.classList.add('active');
      document.getElementById(`ptab-${btn.dataset.ptab}`).style.display = 'block';
    };
  });
}

// 2. Select By Attributes Dialog (ArcMap SQL Builder)
export function showSelectByAttributesDialog(hooks) {
  const vecLayers = state.layers.filter((l) => l.kind === 'vector');
  if (!vecLayers.length) return hooks.toast('Add a vector layer first.');
  const defLayer = vecLayers.find((l) => l.id === state.activeLayerId) || vecLayers[0];

  const html = `
    <div class="grid-2">
      <div class="form-group">
        <label class="form-label">Target Layer</label>
        <select class="form-control" id="sbaLayer">
          ${vecLayers.map((l) => `<option value="${l.id}" ${l.id === defLayer.id ? 'selected' : ''}>${l.name}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">Selection Method</label>
        <select class="form-control" id="sbaMethod">
          <option value="new">Create a new selection</option>
          <option value="add">Add to current selection</option>
          <option value="remove">Remove from current selection</option>
        </select>
      </div>
    </div>
    <div class="grid-2">
      <div class="form-group">
        <label class="form-label">Fields (double-click to insert)</label>
        <select class="form-control" id="sbaFields" size="6"></select>
      </div>
      <div class="form-group">
        <label class="form-label">Unique Values (double-click to insert)</label>
        <select class="form-control" id="sbaValues" size="6"></select>
      </div>
    </div>
    <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px;">
      ${['=', '<>', '>', '<', '>=', '<=', 'LIKE', 'AND', 'OR', 'NOT'].map((op) => `<button type="button" class="btn sba-op" style="padding:3px 8px;">${op}</button>`).join('')}
    </div>
    <div class="form-group">
      <label class="form-label">SELECT * FROM Layer WHERE:</label>
      <textarea class="form-control" id="sbaWhere" rows="3" placeholder="e.g. FLOOD_RISK = 'High' OR FLOW_M3S > 20"></textarea>
    </div>
    <div id="sbaVerifyMsg" style="font-size:11px;color:var(--geo-text-muted);"></div>
  `;

  openModal('Select By Attributes', html, [
    {
      label: 'Verify',
      onClick: () => {
        const layer = state.layers.find((l) => l.id === document.getElementById('sbaLayer').value);
        const expr = document.getElementById('sbaWhere').value;
        try {
          const hits = layer.data.features.filter((f) => evaluateWhereClause(f.properties, expr)).length;
          document.getElementById('sbaVerifyMsg').textContent = `Valid expression — matches ${hits} feature(s).`;
          document.getElementById('sbaVerifyMsg').style.color = '#41682C';
        } catch (e) {
          document.getElementById('sbaVerifyMsg').textContent = `Error: ${e.message}`;
          document.getElementById('sbaVerifyMsg').style.color = '#D9534F';
        }
      }
    },
    { label: 'Cancel', onClick: closeModal },
    {
      label: 'Apply Selection',
      cls: 'btn-primary',
      onClick: () => {
        const layer = state.layers.find((l) => l.id === document.getElementById('sbaLayer').value);
        const method = document.getElementById('sbaMethod').value;
        const expr = document.getElementById('sbaWhere').value;
        const matched = layer.data.features.filter((f) => evaluateWhereClause(f.properties, expr));
        if (method === 'new') layer.selectedUids = new Set(matched.map((f) => f._uid));
        else if (method === 'add') matched.forEach((f) => layer.selectedUids.add(f._uid));
        else if (method === 'remove') matched.forEach((f) => layer.selectedUids.delete(f._uid));
        closeModal();
        hooks.onUpdated();
        hooks.toast(`Selected ${layer.selectedUids.size} feature(s) in ${layer.name}.`);
      }
    }
  ]);

  const populateFields = () => {
    const l = state.layers.find((x) => x.id === document.getElementById('sbaLayer').value);
    const fSel = document.getElementById('sbaFields');
    const vSel = document.getElementById('sbaValues');
    const keys = Object.keys(l?.data.features[0]?.properties || {});
    fSel.innerHTML = keys.map((k) => `<option value="${k}">${k}</option>`).join('');
    vSel.innerHTML = '';
    fSel.onchange = () => {
      const k = fSel.value;
      const uniq = Array.from(new Set(l.data.features.map((f) => f.properties?.[k]))).slice(0, 40);
      vSel.innerHTML = uniq.map((v) => {
        const fmt = typeof v === 'number' ? v : `'${v}'`;
        return `<option value="${fmt}">${fmt}</option>`;
      }).join('');
    };
    fSel.ondblclick = () => {
      const ta = document.getElementById('sbaWhere');
      ta.value += (ta.value ? ' ' : '') + fSel.value;
    };
    vSel.ondblclick = () => {
      const ta = document.getElementById('sbaWhere');
      ta.value += (ta.value ? ' ' : '') + vSel.value;
    };
  };
  document.getElementById('sbaLayer').onchange = populateFields;
  document.querySelectorAll('.sba-op').forEach((b) => {
    b.onclick = () => {
      const ta = document.getElementById('sbaWhere');
      ta.value += (ta.value ? ' ' : '') + b.textContent;
    };
  });
  populateFields();
}

// 3. Select By Location Dialog
export function showSelectByLocationDialog(hooks) {
  const vecLayers = state.layers.filter((l) => l.kind === 'vector');
  if (vecLayers.length < 1) return hooks.toast('Need vector layers.');

  const opts = vecLayers.map((l) => `<option value="${l.id}">${l.name}</option>`).join('');
  const html = `
    <div class="form-group">
      <label class="form-label">Target Layer (select features from):</label>
      <select class="form-control" id="sblTarget">${opts}</select>
    </div>
    <div class="form-group">
      <label class="form-label">Spatial Selection Method:</label>
      <select class="form-control" id="sblMethod">
        <option value="intersects">Intersect the source layer feature</option>
        <option value="within">Are completely within the source layer feature</option>
        <option value="contains">Contain the source layer feature</option>
        <option value="within_distance">Are within a distance of the source layer feature</option>
      </select>
    </div>
    <div class="form-group">
      <label class="form-label">Source Layer:</label>
      <select class="form-control" id="sblSource">${vecLayers.slice().reverse().map((l) => `<option value="${l.id}">${l.name}</option>`).join('')}</select>
    </div>
    <div class="form-group">
      <label class="form-label">Search Distance (km, for "within a distance"):</label>
      <input type="number" class="form-control" id="sblDist" value="2.0" step="0.5" min="0.01" />
    </div>
  `;

  openModal('Select By Location', html, [
    { label: 'Cancel', onClick: closeModal },
    {
      label: 'Apply Spatial Selection',
      cls: 'btn-primary',
      onClick: () => {
        const tLayer = state.layers.find((l) => l.id === document.getElementById('sblTarget').value);
        const sLayer = state.layers.find((l) => l.id === document.getElementById('sblSource').value);
        const method = document.getElementById('sblMethod').value;
        const dist = Number(document.getElementById('sblDist').value) || 1;
        tLayer.selectedUids = selectByLocation(tLayer, sLayer, method, dist);
        closeModal();
        hooks.onUpdated();
        hooks.toast(`Spatially selected ${tLayer.selectedUids.size} feature(s) in ${tLayer.name}.`);
      }
    }
  ]);
}

// 4. Geoprocessing Tool Form Builder (shared by Docked Geoprocessing Pane & Modal)
export function buildGeoprocessingForm(toolId) {
  const vecs = state.layers.filter((l) => l.kind === 'vector');
  const rasts = state.layers.filter((l) => l.kind === 'raster');
  const vecOpts = vecs.map((l) => `<option value="${l.id}">${l.name} (${l.geomType})</option>`).join('');
  const rastOpts = rasts.map((l) => `<option value="${l.id}">${l.name}</option>`).join('');

  const needsRaster = ['dem_hillshade', 'dem_slope', 'dem_aspect', 'dem_contours', 'dem_flow_dir', 'dem_flow_accum', 'zonal_stats'].includes(toolId);
  if (needsRaster && !rasts.length) return { error: 'Load a Raster / DEM layer first.' };
  if (!needsRaster && toolId !== 'fishnet' && !vecs.length) return { error: 'Load or create a Vector layer first.' };
  if (toolId === 'zonal_stats' && !vecs.length) return { error: 'Zonal Statistics requires a Polygon Zone layer and a Raster layer.' };

  let fieldsHtml = '';
  if (toolId === 'buffer') {
    fieldsHtml = `
      <div class="form-group"><label class="form-label">Input Features</label><select class="form-control" id="gpIn">${vecOpts}</select></div>
      <div class="grid-2">
        <div class="form-group"><label class="form-label">Distance</label><input type="number" class="form-control" id="gpDist" value="1.5" step="0.25" /></div>
        <div class="form-group"><label class="form-label">Linear Unit</label><select class="form-control" id="gpUnits"><option value="kilometers">Kilometers</option><option value="meters">Meters</option><option value="miles">Miles</option></select></div>
      </div>
      <label style="display:flex;gap:8px;margin-bottom:8px;"><input type="checkbox" id="gpDissolve" /> Dissolve overlapping buffers</label>
      <label style="display:flex;gap:8px;margin-bottom:8px;"><input type="checkbox" id="gpUseSel" /> Use selected features only</label>
      <div class="form-group"><label class="form-label">Output Feature Class</label><input class="form-control" id="gpOut" placeholder="Auto-generated if blank" /></div>
    `;
  } else if (toolId === 'multi_ring_buffer') {
    fieldsHtml = `
      <div class="form-group"><label class="form-label">Input Features</label><select class="form-control" id="gpIn">${vecOpts}</select></div>
      <div class="grid-2">
        <div class="form-group"><label class="form-label">Distances (comma-separated)</label><input class="form-control" id="gpDists" value="0.5, 1.0, 2.0" /></div>
        <div class="form-group"><label class="form-label">Units</label><select class="form-control" id="gpUnits"><option value="kilometers">Kilometers</option><option value="meters">Meters</option><option value="miles">Miles</option></select></div>
      </div>
      <div class="form-group"><label class="form-label">Output Feature Class</label><input class="form-control" id="gpOut" /></div>
    `;
  } else if (['clip', 'intersect', 'union', 'erase', 'spatial_join', 'merge_layers', 'near_distance'].includes(toolId)) {
    const secondLabel = toolId === 'clip' ? 'Clip Features (Polygon)'
      : toolId === 'spatial_join' ? 'Join Features'
      : toolId === 'merge_layers' ? 'Second Layer to Merge'
      : toolId === 'near_distance' ? 'Near Features' : 'Overlay Layer';
    fieldsHtml = `
      <div class="form-group"><label class="form-label">Input / Target Layer</label><select class="form-control" id="gpIn">${vecOpts}</select></div>
      <div class="form-group"><label class="form-label">${secondLabel}</label><select class="form-control" id="gpIn2">${vecs.slice().reverse().map((l) => `<option value="${l.id}">${l.name}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">Output Feature Class</label><input class="form-control" id="gpOut" /></div>
    `;
  } else if (toolId === 'zonal_stats') {
    fieldsHtml = `
      <div class="form-group"><label class="form-label">Input Zone Layer (Polygons)</label><select class="form-control" id="gpIn">${vecOpts}</select></div>
      <div class="form-group"><label class="form-label">Input Value Raster</label><select class="form-control" id="gpRast">${rastOpts}</select></div>
      <div class="form-group"><label class="form-label">Output Zonal Layer</label><input class="form-control" id="gpOut" /></div>
    `;
  } else if (toolId === 'dissolve' || toolId === 'summary_stats') {
    const first = vecs[0];
    const flds = Object.keys(first?.data.features[0]?.properties || {});
    fieldsHtml = `
      <div class="form-group"><label class="form-label">Input Layer</label><select class="form-control" id="gpIn">${vecOpts}</select></div>
      <div class="form-group"><label class="form-label">${toolId === 'dissolve' ? 'Dissolve Field (optional)' : 'Numeric Statistics Field'}</label>
        <select class="form-control" id="gpField">${toolId === 'dissolve' ? '<option value="">-- Dissolve All --</option>' : ''}${flds.map((f) => `<option value="${f}">${f}</option>`).join('')}</select>
      </div>
      ${toolId === 'dissolve' ? '<div class="form-group"><label class="form-label">Output Feature Class</label><input class="form-control" id="gpOut" /></div>' : ''}
    `;
  } else if (toolId === 'simplify') {
    fieldsHtml = `
      <div class="form-group"><label class="form-label">Input Layer</label><select class="form-control" id="gpIn">${vecOpts}</select></div>
      <div class="form-group"><label class="form-label">Tolerance (degrees)</label><input type="number" class="form-control" id="gpTol" value="0.005" step="0.001" /></div>
      <div class="form-group"><label class="form-label">Output Feature Class</label><input class="form-control" id="gpOut" /></div>
    `;
  } else if (toolId === 'fishnet') {
    fieldsHtml = `
      <div class="grid-2">
        <div class="form-group"><label class="form-label">Columns</label><input type="number" class="form-control" id="gpCols" value="6" min="2" max="30" /></div>
        <div class="form-group"><label class="form-label">Rows</label><input type="number" class="form-control" id="gpRows" value="6" min="2" max="30" /></div>
      </div>
      <div class="form-group"><label class="form-label">Output Feature Class</label><input class="form-control" id="gpOut" value="Fishnet_Grid" /></div>
    `;
  } else if (['feature_to_point', 'convex_hull', 'voronoi', 'add_xy'].includes(toolId)) {
    fieldsHtml = `
      <div class="form-group"><label class="form-label">Input Layer</label><select class="form-control" id="gpIn">${vecOpts}</select></div>
      ${toolId !== 'add_xy' ? '<div class="form-group"><label class="form-label">Output Feature Class</label><input class="form-control" id="gpOut" /></div>' : ''}
    `;
  } else if (['dem_hillshade', 'dem_slope', 'dem_aspect', 'dem_contours', 'dem_flow_dir', 'dem_flow_accum'].includes(toolId)) {
    fieldsHtml = `
      <div class="form-group"><label class="form-label">Input Surface Raster (DEM)</label><select class="form-control" id="gpRast">${rastOpts}</select></div>
      ${toolId === 'dem_hillshade' ? `
        <div class="grid-2">
          <div class="form-group"><label class="form-label">Sun Azimuth (deg)</label><input type="number" class="form-control" id="gpAz" value="315" /></div>
          <div class="form-group"><label class="form-label">Sun Altitude (deg)</label><input type="number" class="form-control" id="gpAlt" value="45" /></div>
        </div>
      ` : ''}
      ${toolId === 'dem_contours' ? `
        <div class="form-group"><label class="form-label">Contour Interval (meters)</label><input type="number" class="form-control" id="gpInt" value="150" min="10" step="25" /></div>
      ` : ''}
      <div class="form-group"><label class="form-label">Output Dataset Name</label><input class="form-control" id="gpOut" /></div>
    `;
  }
  return { html: fieldsHtml };
}

export function executeGeoprocessingFromForm(toolId, containerEl, hooks) {
  const val = (id) => containerEl.querySelector(`#${id}`)?.value;
  const chk = (id) => containerEl.querySelector(`#${id}`)?.checked;
  const res = runGeoprocessingTool(toolId, {
    inputLayer: val('gpIn'),
    clipLayer: val('gpIn2'),
    intersectLayer: val('gpIn2'),
    unionLayer: val('gpIn2'),
    mergeLayer: val('gpIn2'),
    eraseLayer: val('gpIn2'),
    joinLayer: val('gpIn2'),
    nearLayer: val('gpIn2'),
    targetLayer: val('gpIn'),
    inputRaster: val('gpRast'),
    distance: val('gpDist'),
    distances: val('gpDists'),
    units: val('gpUnits'),
    dissolve: chk('gpDissolve'),
    useSelected: chk('gpUseSel'),
    dissolveField: val('gpField'),
    statField: val('gpField'),
    tolerance: val('gpTol'),
    cols: val('gpCols'),
    rows: val('gpRows'),
    azimuth: val('gpAz'),
    altitude: val('gpAlt'),
    interval: val('gpInt'),
    outputName: val('gpOut')?.trim()
  });
  hooks.onUpdated();
  hooks.onResults();
  hooks.toast(res.message);
  return res;
}

export function showGeoprocessingDialog(toolId, toolTitle, hooks) {
  const built = buildGeoprocessingForm(toolId);
  if (built.error) return hooks.toast(built.error);

  openModal(`Geoprocessing — ${toolTitle}`, built.html, [
    { label: 'Cancel', onClick: closeModal },
    {
      label: 'Run',
      cls: 'btn-primary',
      onClick: () => {
        try {
          executeGeoprocessingFromForm(toolId, document.getElementById('modalBody'), hooks);
          closeModal();
        } catch (err) {
          hooks.toast(`Tool Error: ${err.message}`);
        }
      }
    }
  ]);

  const gpIn = document.getElementById('gpIn');
  const gpField = document.getElementById('gpField');
  if (gpIn && gpField) {
    gpIn.onchange = () => {
      const l = state.layers.find((x) => x.id === gpIn.value);
      const flds = Object.keys(l?.data.features[0]?.properties || {});
      gpField.innerHTML = (toolId === 'dissolve' ? '<option value="">-- Dissolve All --</option>' : '')
        + flds.map((f) => `<option value="${f}">${f}</option>`).join('');
    };
  }
}

export function showNewFeatureLayerDialog(hooks) {
  const html = `
    <div class="form-group"><label class="form-label">Feature Class / Layer Name</label><input class="form-control" id="nflName" value="New_Feature_Layer" /></div>
    <div class="form-group">
      <label class="form-label">Geometry Type</label>
      <select class="form-control" id="nflGeom">
        <option value="polygon">Polygon</option>
        <option value="line">Polyline</option>
        <option value="point">Point</option>
      </select>
    </div>
    <div class="form-group"><label class="form-label">Fill / Symbol Color</label><input type="color" class="form-control" id="nflColor" value="#4632DA" style="height:32px;padding:2px;" /></div>
  `;
  openModal('Create New Feature Layer', html, [
    { label: 'Cancel', onClick: closeModal },
    {
      label: 'Create & Start Editing',
      cls: 'btn-primary',
      onClick: () => {
        const name = document.getElementById('nflName').value.trim() || 'New_Layer';
        const geomType = document.getElementById('nflGeom').value;
        const color = document.getElementById('nflColor').value;
        hooks.createEmptyVectorLayer(name, geomType, color);
        closeModal();
      }
    }
  ]);
}

// 5. Field Calculator & Add Field & Statistics
export function showFieldCalculatorDialog(layer, hooks) {
  if (!layer || layer.kind !== 'vector') return hooks.toast('Select a vector layer.');
  const fields = Object.keys(layer.data.features[0]?.properties || {});
  const html = `
    <div class="form-group">
      <label class="form-label">Target Field (existing or new name)</label>
      <input class="form-control" id="fcTarget" list="fcFieldsList" value="${fields[fields.length - 1] || 'CALC_VAL'}" />
      <datalist id="fcFieldsList">${fields.map((f) => `<option value="${f}"></option>`).join('')}</datalist>
    </div>
    <div class="form-group">
      <label class="form-label">Expression (use [FIELD] or !FIELD! syntax + JS math)</label>
      <textarea class="form-control" id="fcExpr" rows="3" placeholder="e.g. Math.round([AREA_KM2] * 100) / 100"></textarea>
    </div>
    <div style="font-size:11px;color:var(--geo-text-muted);">Fields: ${fields.map((f) => `<code>[${f}]</code>`).join(', ')}</div>
  `;
  openModal(`Field Calculator — ${layer.name}`, html, [
    { label: 'Cancel', onClick: closeModal },
    {
      label: 'Calculate',
      cls: 'btn-primary',
      onClick: () => {
        const target = document.getElementById('fcTarget').value.trim();
        const raw = document.getElementById('fcExpr').value.trim();
        if (!target || !raw) return;
        const feats = layer.selectedUids?.size
          ? layer.data.features.filter((f) => layer.selectedUids.has(f._uid))
          : layer.data.features;
        try {
          feats.forEach((f) => {
            const code = raw
              .replace(/\[([^\]]+)\]/g, (_, k) => `props[${JSON.stringify(k)}]`)
              .replace(/!([^!]+)!/g, (_, k) => `props[${JSON.stringify(k)}]`);
            const fn = new Function('props', 'Math', `return (${code});`);
            f.properties[target] = fn(f.properties, Math);
          });
          closeModal();
          hooks.onUpdated();
          hooks.toast(`Calculated "${target}" for ${feats.length} row(s).`);
        } catch (err) {
          hooks.toast(`Expression error: ${err.message}`);
        }
      }
    }
  ]);
}

export function showAddFieldDialog(layer, hooks) {
  if (!layer || layer.kind !== 'vector') return;
  const html = `
    <div class="form-group"><label class="form-label">Field Name</label><input class="form-control" id="afName" placeholder="e.g. RISK_SCORE" /></div>
    <div class="form-group"><label class="form-label">Default Value</label><input class="form-control" id="afDefault" value="0" /></div>
  `;
  openModal(`Add Field — ${layer.name}`, html, [
    { label: 'Cancel', onClick: closeModal },
    {
      label: 'Add Field',
      cls: 'btn-primary',
      onClick: () => {
        const name = document.getElementById('afName').value.trim();
        const defRaw = document.getElementById('afDefault').value;
        if (!name) return;
        const val = defRaw !== '' && !Number.isNaN(Number(defRaw)) ? Number(defRaw) : defRaw;
        layer.data.features.forEach((f) => { f.properties[name] = val; });
        closeModal();
        hooks.onUpdated();
        hooks.toast(`Added field "${name}" to ${layer.name}.`);
      }
    }
  ]);
}

export function showFieldStatisticsDialog(layer) {
  if (!layer || layer.kind !== 'vector') return;
  const fields = Object.keys(layer.data.features[0]?.properties || {});
  const numFields = fields.filter((f) => layer.data.features.some((ft) => typeof ft.properties?.[f] === 'number'));
  if (!numFields.length) return;

  const html = `
    <div class="form-group">
      <label class="form-label">Numeric Field</label>
      <select class="form-control" id="statFieldSel">${numFields.map((f) => `<option value="${f}">${f}</option>`).join('')}</select>
    </div>
    <div id="statSummaryBox" style="padding:10px;background:var(--geo-panel-alt);border-radius:6px;font-family:var(--font-mono);font-size:11.5px;margin-bottom:10px;"></div>
    <canvas id="statHistCanvas" width="480" height="150" style="width:100%;border:1px solid var(--geo-border);border-radius:4px;background:#fff;"></canvas>
  `;
  openModal(`Statistics — ${layer.name}`, html, [{ label: 'Close', cls: 'btn-primary', onClick: closeModal }]);

  const renderStat = () => {
    const fld = document.getElementById('statFieldSel').value;
    const vals = layer.data.features.map((f) => Number(f.properties?.[fld])).filter((v) => Number.isFinite(v));
    const n = vals.length;
    const sum = vals.reduce((a, b) => a + b, 0);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const mean = sum / n;
    const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
    document.getElementById('statSummaryBox').innerHTML = `
      Count: <b>${n}</b> &nbsp;|&nbsp; Min: <b>${min.toFixed(2)}</b> &nbsp;|&nbsp; Max: <b>${max.toFixed(2)}</b><br/>
      Sum: <b>${sum.toFixed(2)}</b> &nbsp;|&nbsp; Mean: <b>${mean.toFixed(2)}</b> &nbsp;|&nbsp; StdDev: <b>${sd.toFixed(2)}</b>
    `;
    const c = document.getElementById('statHistCanvas');
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    const bins = 8;
    const counts = new Array(bins).fill(0);
    const span = max - min || 1;
    vals.forEach((v) => {
      const idx = Math.min(bins - 1, Math.floor(((v - min) / span) * bins));
      counts[idx]++;
    });
    const maxC = Math.max(...counts, 1);
    const bw = (c.width - 40) / bins;
    counts.forEach((cnt, i) => {
      const bh = (cnt / maxC) * (c.height - 35);
      const grad = ctx.createLinearGradient(0, c.height - 20 - bh, 0, c.height - 20);
      grad.addColorStop(0, '#06D9FA');
      grad.addColorStop(1, '#4632DA');
      ctx.fillStyle = grad;
      ctx.fillRect(20 + i * bw + 3, c.height - 20 - bh, bw - 6, bh);
      ctx.fillStyle = '#192E5B';
      ctx.font = '10px Montserrat';
      ctx.textAlign = 'center';
      ctx.fillText(String(cnt), 20 + i * bw + bw / 2, c.height - 24 - bh);
    });
  };
  document.getElementById('statFieldSel').onchange = renderStat;
  renderStat();
}

// 6. CRS Picker, Go To XY, Find, Bookmarks, Page Setup, Add XY CSV, About
export function showCRSDialog(hooks) {
  const html = `
    <div class="form-group">
      <label class="form-label">Data Frame Coordinate Reference System</label>
      <select class="form-control" id="crsSelect">
        ${Object.values(CRS_DEFS).map((c) => `<option value="${c.code}" ${state.crs === c.code ? 'selected' : ''}>${c.code} — ${c.name}</option>`).join('')}
      </select>
    </div>
    <p style="font-size:11px;color:var(--geo-text-muted);">Reprojects all map layers on-the-fly in Data View and Layout View using proj4.</p>
  `;
  openModal('Data Frame Coordinate System', html, [
    { label: 'Cancel', onClick: closeModal },
    {
      label: 'Apply CRS',
      cls: 'btn-primary',
      onClick: () => {
        const nextCrs = document.getElementById('crsSelect').value;
        if (nextCrs !== state.crs) {
          state.extent = convertExtent(state.extent, state.crs, nextCrs);
          state.crs = nextCrs;
        }
        closeModal();
        hooks.onUpdated();
        hooks.toast(`Coordinate system set to ${CRS_DEFS[nextCrs].name}`);
      }
    }
  ]);
}

export function showGoToXYDialog(hooks) {
  const centerLon = ((state.extent.minX + state.extent.maxX) / 2).toFixed(5);
  const centerLat = ((state.extent.minY + state.extent.maxY) / 2).toFixed(5);
  const html = `
    <div class="grid-2">
      <div class="form-group"><label class="form-label">Longitude (X)</label><input type="number" step="0.0001" class="form-control" id="xyLon" value="${centerLon}" /></div>
      <div class="form-group"><label class="form-label">Latitude (Y)</label><input type="number" step="0.0001" class="form-control" id="xyLat" value="${centerLat}" /></div>
    </div>
  `;
  openModal('Go To XY Coordinate', html, [
    { label: 'Cancel', onClick: closeModal },
    {
      label: 'Zoom & Pin Point',
      cls: 'btn-primary',
      onClick: () => {
        const lon = Number(document.getElementById('xyLon').value);
        const lat = Number(document.getElementById('xyLat').value);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
        const [wx, wy] = projectCoord(lon, lat);
        const halfW = (state.extent.maxX - state.extent.minX) * 0.25;
        const halfH = (state.extent.maxY - state.extent.minY) * 0.25;
        state.extent = { minX: wx - halfW, maxX: wx + halfW, minY: wy - halfH, maxY: wy + halfH };
        state.graphics.push({ kind: 'point', coords: [lon, lat], stroke: '#192E5B' });
        closeModal();
        hooks.onUpdated();
        hooks.toast(`Navigated to (${lon.toFixed(4)}, ${lat.toFixed(4)})`);
      }
    }
  ]);
}

export function showFindFeaturesDialog(hooks) {
  const html = `
    <div class="form-group"><label class="form-label">Find text across all loaded layers:</label><input class="form-control" id="findQueryInput" placeholder="e.g. Alpine or Floodplain" /></div>
    <div id="findResultsBox" style="max-height:240px;overflow-y:auto;"></div>
  `;
  openModal('Find Features', html, [{ label: 'Close', onClick: closeModal }]);
  const input = document.getElementById('findQueryInput');
  const box = document.getElementById('findResultsBox');
  input.oninput = () => {
    const q = input.value.trim().toLowerCase();
    if (!q) { box.innerHTML = ''; return; }
    const hits = [];
    for (const l of state.layers) {
      if (l.kind !== 'vector') continue;
      for (const f of l.data.features) {
        const matchEntry = Object.entries(f.properties || {}).find(([, v]) => String(v).toLowerCase().includes(q));
        if (matchEntry) hits.push({ layer: l, feature: f, field: matchEntry[0], val: matchEntry[1] });
      }
    }
    box.innerHTML = hits.length
      ? hits.slice(0, 40).map((h, i) => `<div class="tool-card find-hit" data-idx="${i}"><div class="tool-card-title">${h.val}</div><div class="tool-card-desc">${h.layer.name} — ${h.field}</div></div>`).join('')
      : '<div style="color:var(--geo-text-muted);">No matching features.</div>';
    box.querySelectorAll('.find-hit').forEach((el) => {
      el.onclick = () => {
        const h = hits[Number(el.dataset.idx)];
        h.layer.selectedUids = new Set([h.feature._uid]);
        hooks.zoomToFeature(h.feature);
        closeModal();
        hooks.onUpdated();
      };
    });
  };
  input.focus();
}

export function showBookmarksDialog(hooks) {
  const html = `
    <div id="bmList">${state.bookmarks.map((b, i) => `
      <div class="tool-card" style="display:flex;justify-content:space-between;align-items:center;">
        <span class="bm-jump" data-idx="${i}" style="cursor:pointer;font-weight:600;flex:1;">${b.name}</span>
        <button class="btn btn-danger bm-del" data-idx="${i}" style="padding:2px 8px;">Delete</button>
      </div>`).join('')}</div>
  `;
  openModal('Manage Spatial Bookmarks', html, [{ label: 'Close', cls: 'btn-primary', onClick: closeModal }]);
  document.querySelectorAll('.bm-jump').forEach((el) => {
    el.onclick = () => {
      state.extent = { ...state.bookmarks[Number(el.dataset.idx)].extent };
      closeModal();
      hooks.onUpdated();
    };
  });
  document.querySelectorAll('.bm-del').forEach((el) => {
    el.onclick = () => {
      state.bookmarks.splice(Number(el.dataset.idx), 1);
      showBookmarksDialog(hooks);
      hooks.onUpdated();
    };
  });
}

export function showPageSetupDialog(hooks) {
  const html = `
    <div class="grid-2">
      <div class="form-group">
        <label class="form-label">Paper Size</label>
        <select class="form-control" id="psSize">
          <option value="A4" ${state.pageSetup.size === 'A4' ? 'selected' : ''}>A4 (297 x 210 mm)</option>
          <option value="Letter" ${state.pageSetup.size === 'Letter' ? 'selected' : ''}>Letter (11 x 8.5 in)</option>
          <option value="A3" ${state.pageSetup.size === 'A3' ? 'selected' : ''}>A3 (420 x 297 mm)</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">Orientation</label>
        <select class="form-control" id="psOrient">
          <option value="landscape" ${state.pageSetup.orientation === 'landscape' ? 'selected' : ''}>Landscape</option>
          <option value="portrait" ${state.pageSetup.orientation === 'portrait' ? 'selected' : ''}>Portrait</option>
        </select>
      </div>
    </div>
  `;
  openModal('Page and Print Setup', html, [
    { label: 'Cancel', onClick: closeModal },
    {
      label: 'Apply',
      cls: 'btn-primary',
      onClick: () => {
        state.pageSetup.size = document.getElementById('psSize').value;
        state.pageSetup.orientation = document.getElementById('psOrient').value;
        closeModal();
        hooks.onUpdated();
      }
    }
  ]);
}

export async function showAddXYDialog(csvPath, hooks) {
  const text = await window.geodemiaAPI.readText(csvPath);
  const { headers } = parseCSV(text);
  const opts = headers.map((h) => `<option value="${h}">${h}</option>`).join('');
  const html = `
    <div class="form-group"><label class="form-label">CSV File</label><input class="form-control" readonly value="${csvPath}" /></div>
    <div class="grid-2">
      <div class="form-group"><label class="form-label">X Field (Longitude)</label><select class="form-control" id="xyXField">${opts}</select></div>
      <div class="form-group"><label class="form-label">Y Field (Latitude)</label><select class="form-control" id="xyYField">${opts}</select></div>
    </div>
  `;
  openModal('Add XY Data (CSV)', html, [
    { label: 'Cancel', onClick: closeModal },
    {
      label: 'Add Layer',
      cls: 'btn-primary',
      onClick: () => {
        const fc = csvToGeoJSON(text, document.getElementById('xyXField').value, document.getElementById('xyYField').value);
        hooks.addFeatureCollection(window.geodemiaAPI.pathBasename(csvPath).replace(/\.csv$/i, ''), fc, csvPath);
        closeModal();
      }
    }
  ]);
}

export function showAboutDialog() {
  const html = `
    <div style="text-align:center;padding:10px 6px;">
      <img src="../assets/icon.png" style="width:72px;height:72px;margin-bottom:8px;" />
      <h2 style="margin:4px 0;font-family:var(--font-display);color:var(--geo-navy);">Geodemia GIS Desktop</h2>
      <div style="font-size:12px;color:var(--geo-primary);font-weight:600;margin-bottom:10px;">Open-Source (MIT License) Spatial Intelligence &amp; Desktop GIS Studio</div>
      <p style="font-size:11.5px;line-height:1.55;color:var(--geo-text-muted);">
        Clean-room open-source desktop GIS built with the official Geodemia brand palette (<code>#4632DA</code> Primary Indigo, <code>#06D9FA</code> Electric Cyan, <code>#192E5B</code> Deep Navy, and <code>#7EAC63</code> Earth Green).
        Features Ribbon UI, 2D Mapping, Interactive 3D Terrain Scene, Shapefiles, GeoJSON, KML, CSV XY Tables, DEM Rasters, Vector Editing, SQL Queries, Geoprocessing, Attribute Tables, and Cartographic Print Layouts.
      </p>
    </div>
  `;
  openModal('About Geodemia GIS', html, [{ label: 'OK', cls: 'btn-primary', onClick: closeModal }]);
}

export function showJoinDataDialog(targetLayer, hooks) {
  const vecs = state.layers.filter((l) => l.kind === 'vector');
  const tFields = Object.keys(targetLayer.data.features[0]?.properties || {});
  const html = `
    <div class="form-group">
      <label class="form-label">1. Choose the field in <b>${targetLayer.name}</b> that the join will be based on:</label>
      <select class="form-control" id="jnTargetField">${tFields.map((f) => `<option value="${f}">${f}</option>`).join('')}</select>
    </div>
    <div class="form-group">
      <label class="form-label">2. Choose the layer or table to join to this layer:</label>
      <select class="form-control" id="jnSourceLayer">${vecs.map((l) => `<option value="${l.id}">${l.name}</option>`).join('')}</select>
    </div>
    <div class="form-group">
      <label class="form-label">3. Choose the field in the join layer to base the join on:</label>
      <select class="form-control" id="jnSourceField"></select>
    </div>
  `;
  openModal(`Join Data — ${targetLayer.name}`, html, [
    { label: 'Cancel', onClick: closeModal },
    {
      label: 'Join Attributes',
      cls: 'btn-primary',
      onClick: () => {
        const tf = document.getElementById('jnTargetField').value;
        const srcLayer = state.layers.find((l) => l.id === document.getElementById('jnSourceLayer').value);
        const sf = document.getElementById('jnSourceField').value;
        if (!srcLayer) return;
        const lookup = new Map();
        srcLayer.data.features.forEach((f) => {
          const key = String(f.properties?.[sf] ?? '');
          if (key && !lookup.has(key)) lookup.set(key, f.properties);
        });
        let matched = 0;
        targetLayer.data.features.forEach((f) => {
          const key = String(f.properties?.[tf] ?? '');
          const match = lookup.get(key);
          if (match) {
            matched++;
            Object.entries(match).forEach(([k, v]) => {
              if (k !== 'OBJECTID' && !(k in f.properties)) f.properties[k] = v;
              else if (k !== 'OBJECTID' && k !== tf) f.properties[`${srcLayer.name.slice(0, 6)}_${k}`] = v;
            });
          }
        });
        closeModal();
        hooks.onUpdated();
        hooks.toast(`Joined ${matched} matching records from ${srcLayer.name} into ${targetLayer.name}.`);
      }
    }
  ]);

  const srcSel = document.getElementById('jnSourceLayer');
  const sfSel = document.getElementById('jnSourceField');
  const fillSrcFields = () => {
    const sl = state.layers.find((l) => l.id === srcSel.value);
    const flds = Object.keys(sl?.data.features[0]?.properties || {});
    sfSel.innerHTML = flds.map((f) => `<option value="${f}">${f}</option>`).join('');
  };
  srcSel.onchange = fillSrcFields;
  fillSrcFields();
}
