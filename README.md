# Geodemia GIS

**Geodemia GIS** is a free, open-source (MIT License), standalone desktop Geographic Information System for Windows. Built from clean-room web and Electron technologies, it runs 100% offline with bundled geospatial libraries, fonts, and world basemap data while supporting online map tile overlays when connected.

![License](https://img.shields.io/badge/license-MIT-blue) ![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey)

---

## Download & Use (Windows x64)

Download pre-built Windows binaries from the **[Releases](https://github.com/Pronojit2001/geodemia-gis/releases)** page:

- **Windows Installer**: [Geodemia.GIS.Setup.1.0.0.exe](https://github.com/Pronojit2001/geodemia-gis/releases/download/v1.0.0/Geodemia.GIS.Setup.1.0.0.exe) — full installer with desktop shortcut and `.gmx` project file association.
- **Portable Executable**: [Geodemia-GIS-Portable-1.0.0.exe](https://github.com/Pronojit2001/geodemia-gis/releases/download/v1.0.0/Geodemia-GIS-Portable-1.0.0.exe) — single-file executable requiring no installation.

---

## Key Features

- **Start Page & Disk Catalog**: Blank project templates (**Map**, **Global Scene**, **Local Scene**, **Start Without Template**), Recent Projects history, and direct browsing of `Desktop`, `Documents`, `Downloads`, `User Home`, local drives, and connected folders.
- **Ribbon UI with Dynamic Contextual Tabs**: `Map`, `Insert`, `Analysis`, `View`, `Edit`, `Imagery`, `Share`, plus contextual `Feature Layer`, `Raster Layer`, and `Layout` tabs.
- **Built-in World & Corrected India Basemaps**:
  - Offline **Geodemia World Topo** & **Geodemia Dark Slate** powered by Natural Earth 50m countries, **Survey of India corrected official boundaries & 33 Indian States**, and 206 major cities.
  - Live online **World Satellite**, **OpenStreetMap**, and **Carto** tile layers with automatic corrected boundary overlays.
- **2D Map, 3D Scenes, Print Layouts & Charts**:
  - **2D Map**: Pan/zoom, Swipe comparison divider, Heatmap kernel density & graduated/categorized symbology, vertex snapping feature editing, Identify, Measure, and **Elevation Profile** transect charting.
  - **3D Scene**: Interactive rotating **3D Global Globe** and **Local 3D Terrain** with elevation exaggeration, polygon attribute extrusion, and wireframe mode.
  - **Layout View**: Cartographic print composer with A4/Letter/A3 setup, Legend, North Arrow, Scale Bar, rulers, and **PNG / SVG** export.
  - **Chart View**: Interactive Bar Charts, Histograms, and Scatter Plots linked to layer attributes.
- **Docked Geoprocessing Pane (24 Tools) & Scripting Console**:
  - **Proximity**: Buffer, Multi-Ring Buffer, Near Distance.
  - **Overlay**: Clip, Intersect, Union, Erase, Spatial Join, Merge Layers.
  - **Statistics & Generalization**: Dissolve, Summary Statistics, Feature To Point, Simplify, Minimum Bounding Geometry, Thiessen/Voronoi Polygons, Create Fishnet Grid, Add XY Coordinates.
  - **Surface & Zonal (Spatial Analyst)**: DEM Hillshade, Slope, Aspect, Elevation Contours, Flow Direction (D8), Flow Accumulation, and Zonal Statistics.
- **Supported Formats**: GeoJSON (`.geojson`, `.json`), Shapefile (`.shp`, `.zip`), KML (`.kml`), CSV XY Tables (`.csv`), Geodemia Rasters, and Geodemia Map Documents (`.gmx`), with GeoJSON & CSV export.

---

## Run & Build from Source

Requires **Node.js 18+** and npm:

```bash
git clone https://github.com/Pronojit2001/geodemia-gis.git
cd geodemia-gis
npm install
npm test      # Run core geospatial, SQL, raster, and geoprocessing tests
npm start     # Launch Geodemia GIS in development mode
npm run build # Build Windows NSIS installer and Portable .exe into dist/
```

---

## Open-Source Stack & Attributions

- Core runtime & libraries: **Electron**, **@turf/turf**, **proj4**, **shpjs**
- Basemap data: Natural Earth (Public Domain) and DataMeet Survey of India composite/state boundaries
- License: **MIT** — see [LICENSE](./LICENSE)
