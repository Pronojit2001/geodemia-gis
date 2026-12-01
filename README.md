<p align="center">
  <img src="assets/geodemia_logo.png" alt="Geodemia Logo" width="210" />
</p>

<h1 align="center">Geodemia GIS</h1>

<p align="center">
  <strong>Open-Source (MIT) Standalone Desktop Geographic Information System for Windows</strong><br/>
  Powered by <a href="https://geodemia.com/"><strong>Geodemia.com</strong></a> — <em>"Exploring the Boundaries of Geography, Geoinformatics, Hydrogeology, Hydrology and Beyond"</em>
</p>

<p align="center">
  <a href="https://geodemia.com/"><img src="https://img.shields.io/badge/Website-geodemia.com-4632DA?style=for-the-badge" alt="Geodemia Website" /></a>
  <a href="https://github.com/Pronojit2001/geodemia-gis/releases/tag/v1.0.0"><img src="https://img.shields.io/badge/Download-v1.0.0%20Windows%20x64-0576F8?style=for-the-badge" alt="Download Release v1.0.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-7EAC63?style=for-the-badge" alt="MIT License" /></a>
</p>

---

## About Geodemia ([geodemia.com](https://geodemia.com/))

**[Geodemia](https://geodemia.com/)** is a comprehensive hub for Spatial Sciences dedicated to helping organizations and researchers *"go beyond their wildest dreams"* in geography, geoinformatics, hydrology, and spatial engineering:

- **GIS Consulting & Strategy** — Implementing and optimizing cost-effective geospatial architectures aligned with business and engineering goals.
- **Hydrological Modeling & Survey** — Watershed delineation, runoff modeling, flood risk prediction, and streamflow analysis for sustainable planning.
- **Geospatial Application Development** — Custom desktop, web, and mobile GIS applications for field data collection, asset tracking, and spatial visualization.
- **Geocoding & Address Verification** — High-precision conversion of street addresses into coordinates for logistics, CRM, and spatial analytics.
- **Geospatial Dashboards, Geodemia Tools & Geodemia AI** — Transforming complex geographic datasets into actionable intelligence.

**Geodemia GIS** brings this spatial workspace into a standalone, 100% offline-capable open-source desktop application built with standard web technologies and bundled local fonts, geospatial libraries, and world basemaps.

---

## Download & Install (Windows x64)

Download pre-built Windows binaries directly from **[Releases v1.0.0](https://github.com/Pronojit2001/geodemia-gis/releases/tag/v1.0.0)**:

| Package | Description | Download |
| :--- | :--- | :--- |
| **Windows Installer** | Full Windows x64 installer with Start Menu & Desktop shortcuts and `.gmx` project association | [Geodemia.GIS.Setup.1.0.0.exe](https://github.com/Pronojit2001/geodemia-gis/releases/download/v1.0.0/Geodemia.GIS.Setup.1.0.0.exe) |
| **Portable App** | Single-file executable ready to run anywhere with no installation | [Geodemia-GIS-Portable-1.0.0.exe](https://github.com/Pronojit2001/geodemia-gis/releases/download/v1.0.0/Geodemia-GIS-Portable-1.0.0.exe) |

---

## Core Desktop GIS Features

### Workspace, Start Page & Real Disk Catalog
- **Start Page & Project Templates**: Open cleanly into **Map**, **Global Scene**, **Local Scene**, or **Start Without Template** alongside `localStorage`-backed Recent Projects.
- **Ribbon UI with Dynamic Contextual Tabs**: Organized workflow tabs (`Project`, `Map`, `Insert`, `Analysis`, `View`, `Edit`, `Imagery`, `Share`) with contextual tabs that appear automatically for active layers and views (`Feature Layer`, `Raster Layer`, `Layout`).
- **Real File System Catalog**: Browse `Desktop`, `Documents`, `Downloads`, `User Home`, local drives (`C:\`, `D:\`, `E:\`), and custom connected folders directly inside the Catalog dock.
- **Themes & Offline Packaging**: Instant Light & Dark Studio themes, bundled offline fonts (`Varela Round`, `Montserrat`), and offline vendor engines (`@turf/turf`, `proj4`, `shpjs`).

### Mapping, Corrected India & World Basemaps, 3D Scenes, Layouts & Charts
- **Built-in Corrected World & India Basemap**:
  - Offline **Geodemia World Topo** & **Geodemia Dark Slate** built from Natural Earth 50m countries, **Survey of India corrected official boundaries**, **33 Indian State/UT boundaries**, and **206 major world & Indian cities**.
  - Live online **World Satellite (Esri Imagery)**, **OpenStreetMap**, and **Carto Light/Dark** tile basemaps with automatic official India boundary overlays.
- **2D Map Tools & Symbology**:
  - Single Symbol, Unique Values (`categorized`), Quantile/Equal-Interval Graduated Colors, and **Heatmap (Kernel Density)** rendering.
  - Interactive **Layer Swipe** comparison divider, **Elevation Profile** transect chart synced to the map, Identify popup, Line/Area Measure, Overview map, 3x Magnifier, and vertex-snapping vector creation/editing.
- **3D Global Globe & Local 3D Terrain Scene**:
  - Rotating spherical **3D Global Globe** with ocean shading, atmosphere glow, continents, country borders, Indian state lines, cities, and draped vector layers.
  - Interactive **Local 3D Terrain Scene** with elevation exaggeration slider, polygon attribute extrusion, wireframe mesh mode, and drag/wheel camera orbit.
- **Cartographic Print Layout & Charts**:
  - Page Setup (A4, Letter, A3 — Portrait & Landscape), draggable/resizable Data Frame, Title, Dynamic Text, Legend, North Arrow, Scale Bar, Neatline, top/left cm rulers, and **PNG / SVG** export.
  - Built-in **Chart View** supporting Bar Charts, Histograms, and Scatter Plots bound to any vector layer's attributes.

### 24 Built-in Geoprocessing Tools & Interactive Console
Run tools from the docked **Geoprocessing Parameters Pane** (with search filter, execution history, and modal pop-out) or via the **Geodemia Scripting Console**:

| Category | Included Tools |
| :--- | :--- |
| **Analysis — Proximity** | Buffer, Multi-Ring Buffer, Near (Nearest Distance) |
| **Analysis — Overlay** | Clip, Intersect, Union, Erase (Difference), Spatial Join, Merge Layers |
| **Statistics & Generalization** | Dissolve, Summary Statistics, Feature To Point (Centroids), Simplify Polygon/Line, Minimum Bounding Geometry (Convex Hull), Thiessen / Voronoi Polygons, Create Fishnet Grid, Add XY Coordinates |
| **Spatial Analyst — Surface & Zonal** | DEM Hillshade, DEM Slope (Degrees), DEM Aspect, Elevation Contours, Flow Direction (D8), Flow Accumulation, Zonal Statistics |

### Supported Formats, Tables & Spatial Reference
- **Import**: GeoJSON (`.geojson`, `.json`), Shapefile (`.shp`, `.zip`), KML (`.kml`), CSV XY Tables (`.csv`), Geodemia Rasters (`GeodemiaRaster`), and Geodemia Map Documents (`.gmx`).
- **Export**: High-DPI PNG, Vector SVG, GeoJSON (`.geojson`), CSV Attribute/Centroid Tables (`.csv`), and `.gmx` Project Files.
- **Attribute Table Engine**: Live search/filter, SQL `Select By Attributes` (`AND`, `OR`, `LIKE`, comparisons), `Select By Location`, Join Attributes, Add Field, Field Calculator (`[FIELD]` expressions), and Field Statistics.
- **Coordinate Systems**: `EPSG:4326` (WGS 84), `EPSG:3857` (Web Mercator), and `EPSG:32613` (UTM Zone 13N) via `proj4`.

---

## Brand Palette

Built around the official [geodemia.com](https://geodemia.com/) identity:
- Primary Indigo: `#4632DA`
- Electric Cyan Accent: `#06D9FA`
- Deep Navy: `#192E5B`
- Earth Green: `#7EAC63`
- Slate Navy: `#3D4459`
- Action Blue: `#0576F8`

---

## Run & Build from Source

Requires **Node.js 18+** and **npm**:

```bash
git clone https://github.com/Pronojit2001/geodemia-gis.git
cd geodemia-gis
npm install
npm test      # Run core geospatial, SQL, raster, and geoprocessing verification tests
npm start     # Launch Geodemia GIS desktop app
npm run build # Build Windows NSIS installer and Portable .exe into dist/
```

---

## Links & License

- **Official Website**: https://geodemia.com/
- **GitHub Releases**: https://github.com/Pronojit2001/geodemia-gis/releases
- **License**: **MIT** — see [LICENSE](./LICENSE)
- **Public Map Data Attribution**: Natural Earth 50m (Public Domain) & DataMeet Survey of India composite/state boundaries
