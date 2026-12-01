// Automated verification of Geodemia GIS core geospatial, query, raster & format engines
global.self = global;
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const turf = require('@turf/turf');
const proj4 = require('proj4');
const shp = require('shpjs');

function buildSyntheticFixtures() {
  const zones = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { OBJECTID: 1, NAME: 'North Sector', SCORE: 85, ZONE: 'A' },
        geometry: { type: 'Polygon', coordinates: [[[-106.15, 39.55], [-105.95, 39.55], [-105.95, 39.70], [-106.15, 39.70], [-106.15, 39.55]]] }
      },
      {
        type: 'Feature',
        properties: { OBJECTID: 2, NAME: 'South Sector', SCORE: 42, ZONE: 'B' },
        geometry: { type: 'Polygon', coordinates: [[[-106.15, 39.42], [-105.95, 39.42], [-105.95, 39.55], [-106.15, 39.55], [-106.15, 39.42]]] }
      }
    ]
  };

  const overlay = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { OBJECTID: 1, CLASS: 'Urban' },
        geometry: { type: 'Polygon', coordinates: [[[-106.10, 39.50], [-105.98, 39.50], [-105.98, 39.65], [-106.10, 39.65], [-106.10, 39.50]]] }
      }
    ]
  };

  const corridors = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { OBJECTID: 1, NAME: 'Central Corridor' },
        geometry: { type: 'LineString', coordinates: [[-106.14, 39.48], [-106.05, 39.58], [-105.96, 39.68]] }
      }
    ]
  };

  const points = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { OBJECTID: 1, NAME: 'Site Alpha', VALUE: 10 }, geometry: { type: 'Point', coordinates: [-106.10, 39.62] } },
      { type: 'Feature', properties: { OBJECTID: 2, NAME: 'Site Beta', VALUE: 24 }, geometry: { type: 'Point', coordinates: [-106.02, 39.60] } },
      { type: 'Feature', properties: { OBJECTID: 3, NAME: 'Site Gamma', VALUE: 18 }, geometry: { type: 'Point', coordinates: [-106.06, 39.49] } },
      { type: 'Feature', properties: { OBJECTID: 4, NAME: 'Site Delta', VALUE: 31 }, geometry: { type: 'Point', coordinates: [-105.99, 39.52] } }
    ]
  };

  const rows = 30;
  const cols = 40;
  const data = [];
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let r = 0; r < rows; r++) {
    const rowArr = [];
    for (let c = 0; c < cols; c++) {
      const z = 1200 + r * 14 + Math.sin(c * 0.25) * 180 + Math.cos(r * 0.3) * 90;
      minVal = Math.min(minVal, z);
      maxVal = Math.max(maxVal, z);
      rowArr.push(Math.round(z * 10) / 10);
    }
    data.push(rowArr);
  }
  const dem = {
    type: 'GeodemiaRaster',
    bounds: [-106.16, 39.40, -105.94, 39.72],
    rows,
    cols,
    minVal,
    maxVal,
    data
  };

  return { zones, overlay, corridors, points, dem };
}

async function runTests() {
  console.log('1. Verifying clean-room app configuration (no sample_data)...');
  assert.strictEqual(fs.existsSync(path.join(__dirname, '..', 'sample_data')), false, 'sample_data must remain removed');

  const { zones, overlay, corridors, points, dem } = buildSyntheticFixtures();

  console.log('2. Verifying proj4 coordinate transformations (4326 <-> 3857 <-> 32613)...');
  proj4.defs('EPSG:32613', '+proj=utm +zone=13 +datum=WGS84 +units=m +no_defs');
  const [mx, my] = proj4('EPSG:4326', 'EPSG:3857', [-106.0, 39.6]);
  assert(Math.abs(mx) > 1000000 && Math.abs(my) > 1000000);
  const [ux, uy] = proj4('EPSG:4326', 'EPSG:32613', [-106.0, 39.6]);
  assert(ux > 300000 && uy > 4000000);

  console.log('3. Verifying Turf spatial operations (Buffer, Intersect, Voronoi, Convex Hull)...');
  const buffered = turf.buffer(corridors.features[0], 1.5, { units: 'kilometers' });
  assert(turf.area(buffered) > 0);
  const inter = turf.intersect(turf.featureCollection([zones.features[0], overlay.features[0]]));
  assert(inter && turf.area(inter) > 0);
  const hull = turf.convex(points);
  assert(hull && turf.area(hull) > 0);
  const vor = turf.voronoi(points, { bbox: [-106.2, 39.4, -105.9, 39.72] });
  assert.strictEqual(vor.features.length, 4);

  console.log('4. Verifying ESM modules syntax & SQL evaluator via dynamic import...');
  global.window = { turf, proj4, shp };
  const gp = await import('../src/geoprocessing.js');
  const st = await import('../src/state.js');
  const fmt = await import('../src/formats.js');

  assert.strictEqual(gp.evaluateWhereClause({ ZONE: 'A', SCORE: 85 }, "ZONE = 'A' AND SCORE > 80"), true);
  assert.strictEqual(gp.evaluateWhereClause({ ZONE: 'B', SCORE: 118 }, "ZONE = 'A' OR SCORE > 100"), true);
  assert.strictEqual(gp.evaluateWhereClause({ NAME: 'Central Corridor' }, "NAME LIKE '%Corridor%'"), true);
  assert.strictEqual(gp.evaluateWhereClause({ NAME: 'South Sector' }, "NAME LIKE '%Corridor%'"), false);

  console.log('5. Verifying Geoprocessing end-to-end pipeline (Vector + Spatial Analyst + Profile)...');
  const lZones = st.createVectorLayer('Zones', zones);
  const lPoints = st.createVectorLayer('Points', points);
  const lDem = st.createRasterLayer('DEM', dem);
  st.state.layers.push(lPoints, lZones, lDem);

  assert.strictEqual(gp.runGeoprocessingTool('buffer', { inputLayer: lPoints.id, distance: 1.5, units: 'kilometers' }).status, 'Succeeded');
  assert.strictEqual(gp.runGeoprocessingTool('spatial_join', { targetLayer: lZones.id, joinLayer: lPoints.id }).status, 'Succeeded');
  assert.strictEqual(gp.runGeoprocessingTool('near_distance', { inputLayer: lPoints.id, nearLayer: lZones.id }).status, 'Succeeded');
  assert.strictEqual(gp.runGeoprocessingTool('merge_layers', { inputLayer: lZones.id, mergeLayer: lZones.id }).status, 'Succeeded');
  assert.strictEqual(gp.runGeoprocessingTool('dem_hillshade', { inputRaster: lDem.id, azimuth: 315, altitude: 45 }).status, 'Succeeded');
  assert.strictEqual(gp.runGeoprocessingTool('dem_slope', { inputRaster: lDem.id }).status, 'Succeeded');
  assert.strictEqual(gp.runGeoprocessingTool('dem_aspect', { inputRaster: lDem.id }).status, 'Succeeded');
  assert.strictEqual(gp.runGeoprocessingTool('dem_flow_dir', { inputRaster: lDem.id }).status, 'Succeeded');
  assert.strictEqual(gp.runGeoprocessingTool('dem_flow_accum', { inputRaster: lDem.id }).status, 'Succeeded');
  assert.strictEqual(gp.runGeoprocessingTool('dem_contours', { inputRaster: lDem.id, interval: 100 }).status, 'Succeeded');
  assert.strictEqual(gp.runGeoprocessingTool('zonal_stats', { inputLayer: lZones.id, inputRaster: lDem.id }).status, 'Succeeded');

  const profileSamples = gp.sampleElevationProfile([[-106.14, 39.45], [-105.96, 39.68]], 20);
  assert.strictEqual(profileSamples.length, 21);
  assert(profileSamples.some((s) => s.elev !== null));

  console.log('6. Verifying .gmx project serialization & CSV export...');
  const csvOut = fmt.layerToCSVString(lPoints);
  assert(csvOut.includes('CENTROID_X'));
  const gmx = fmt.serializeProject();
  assert(gmx.includes('GeodemiaMapDocument'));

  console.log('ALL GEODEMIA GIS CORE TESTS PASSED!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
