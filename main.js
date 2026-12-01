const { app, BrowserWindow, ipcMain, dialog, Menu, session } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

let mainWindow = null;

function resolveResource(rel) {
  const unpacked = path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), rel);
  if (fs.existsSync(unpacked)) return unpacked;
  if (process.resourcesPath) {
    const res = path.join(process.resourcesPath, rel);
    if (fs.existsSync(res)) return res;
  }
  return path.join(__dirname, rel);
}

function createWindow() {
  const iconPath = resolveResource(path.join('assets', 'icon.png'));
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    frame: false,
    title: 'Geodemia GIS',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: '#F9F9F9',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  Menu.setApplicationMenu(null);
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  if (process.argv.includes('--smoke-test')) {
    const errors = [];
    mainWindow.webContents.on('console-message', (_e, level, message) => {
      if (level >= 2 && !message.includes('Electron Security Warning')) errors.push(message);
    });
    mainWindow.webContents.on('did-finish-load', () => {
      setTimeout(async () => {
        const shotIdx = process.argv.indexOf('--shot');
        const shotPath = shotIdx !== -1
          ? process.argv[shotIdx + 1]
          : path.join(app.getPath('temp'), 'geodemia_smoke.png');
        try {
          const initial = await mainWindow.webContents.executeJavaScript(`
            ({
              startOpen: document.getElementById('startPage').classList.contains('open'),
              initialLayers: document.querySelectorAll('#tocLayersList .toc-layer').length,
              tools: document.querySelectorAll('#toolboxTree .tool-card').length,
              catalog: document.querySelectorAll('#catalogTree .tree-node').length
            })
          `);
          const startImg = await mainWindow.webContents.capturePage();
          fs.writeFileSync(shotPath.replace(/\.png$/i, '_start.png'), startImg.toPNG());

          // Choose Map blank template -> create empty layer -> test contextual tab & views
          await mainWindow.webContents.executeJavaScript(`
            document.getElementById('tplMap').click();
            document.querySelector('[data-action="new-feature-layer"]').click();
          `);
          await new Promise((r) => setTimeout(r, 150));
          await mainWindow.webContents.executeJavaScript(`
            document.getElementById('nflName').value = 'Smoke_Layer';
            document.querySelector('#modalFoot .btn-primary').click();
          `);
          await new Promise((r) => setTimeout(r, 900));

          const check = await mainWindow.webContents.executeJavaScript(`
            ({
              startOpenAfterTpl: document.getElementById('startPage').classList.contains('open'),
              layers: document.querySelectorAll('#tocLayersList .toc-layer').length,
              featureTabVisible: !document.getElementById('ctab-feature').classList.contains('hidden'),
              tools: document.querySelectorAll('#toolboxTree .tool-card').length,
              catalog: document.querySelectorAll('#catalogTree .tree-node').length,
              canvasW: document.getElementById('mapCanvas').width
            })
          `);

          const mapImg = await mainWindow.webContents.capturePage();
          fs.writeFileSync(shotPath, mapImg.toPNG());

          // Test 3D Scene (Globe + Local) + Docked Geoproc runner
          await mainWindow.webContents.executeJavaScript(`
            document.getElementById('btnSceneView').click();
            document.querySelector('#toolboxTree .tool-card').click();
          `);
          await new Promise((r) => setTimeout(r, 350));
          const sceneImg = await mainWindow.webContents.capturePage();
          fs.writeFileSync(shotPath.replace(/\.png$/i, '_scene3d.png'), sceneImg.toPNG());

          // Test Chart View + Layout View + Contextual Layout Tab
          await mainWindow.webContents.executeJavaScript(`
            document.getElementById('btnChartView').click();
          `);
          await new Promise((r) => setTimeout(r, 250));
          await mainWindow.webContents.executeJavaScript(`
            document.querySelector('[data-action="toggle-attr"]').click();
            document.getElementById('btnLayoutView').click();
          `);
          await new Promise((r) => setTimeout(r, 350));
          const layoutImg = await mainWindow.webContents.capturePage();
          fs.writeFileSync(shotPath.replace(/\.png$/i, '_layout.png'), layoutImg.toPNG());

          fs.writeFileSync(shotPath + '.json', JSON.stringify({ initial, check, errors }, null, 2));
          console.log('SMOKE_INITIAL:', JSON.stringify(initial), 'SMOKE_CHECK:', JSON.stringify(check), 'ERRORS:', JSON.stringify(errors));
          app.exit(errors.length ? 1 : 0);
        } catch (err) {
          fs.writeFileSync(path.join(path.dirname(shotPath), 'smoke_error.txt'), String(err.stack || err) + '\nERRORS: ' + JSON.stringify(errors));
          console.error('SMOKE_FAIL:', err, 'ERRORS:', JSON.stringify(errors));
          app.exit(1);
        }
      }, 1500);
    });
  }

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window-maximized', true);
  });
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window-maximized', false);
  });
}

app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['https://*.openstreetmap.org/*', 'https://*.basemaps.cartocdn.com/*', 'https://server.arcgisonline.com/*'] },
    (details, callback) => {
      details.requestHeaders['User-Agent'] = 'GeodemiaGIS/1.0 (Desktop GIS; https://geodemia.com)';
      callback({ requestHeaders: details.requestHeaders });
    }
  );
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Window Controls
ipcMain.handle('win:minimize', () => mainWindow?.minimize());
ipcMain.handle('win:maximize', () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return mainWindow.isMaximized();
});
ipcMain.handle('win:close', () => mainWindow?.close());
ipcMain.handle('win:is-maximized', () => mainWindow?.isMaximized() || false);

// Dialogs
ipcMain.handle('dialog:open-data', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Add Data to Geodemia GIS',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'All Supported GIS Data', extensions: ['geojson', 'json', 'shp', 'zip', 'kml', 'csv'] },
      { name: 'GeoJSON / DEM JSON', extensions: ['geojson', 'json'] },
      { name: 'Shapefile (.shp / .zip)', extensions: ['shp', 'zip'] },
      { name: 'KML / CSV XY Table', extensions: ['kml', 'csv'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  return res.canceled ? [] : res.filePaths;
});

ipcMain.handle('dialog:open-project', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Open Geodemia Map Document (.gmx)',
    properties: ['openFile'],
    filters: [{ name: 'Geodemia Map Document (*.gmx)', extensions: ['gmx', 'json'] }]
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('dialog:save-project', async (_e, defaultName) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Geodemia Map Document',
    defaultPath: defaultName || 'Untitled.gmx',
    filters: [{ name: 'Geodemia Map Document (*.gmx)', extensions: ['gmx'] }]
  });
  return res.canceled ? null : res.filePath;
});

ipcMain.handle('dialog:save-export', async (_e, opts) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    title: opts?.title || 'Export Data',
    defaultPath: opts?.defaultName || 'export.geojson',
    filters: opts?.filters || [{ name: 'All Files', extensions: ['*'] }]
  });
  return res.canceled ? null : res.filePath;
});

ipcMain.handle('dialog:open-folder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Connect Folder in Geodemia Catalog',
    properties: ['openDirectory']
  });
  return res.canceled ? null : res.filePaths[0];
});

// File I/O
ipcMain.handle('fs:read-text', async (_e, filePath) => {
  return fs.promises.readFile(filePath, 'utf-8');
});

ipcMain.handle('fs:read-base64', async (_e, filePath) => {
  const buf = await fs.promises.readFile(filePath);
  return buf.toString('base64');
});

ipcMain.handle('fs:read-shapefile-bundle', async (_e, shpPath) => {
  // Read .shp, .dbf, .prj alongside shpPath if present
  const dir = path.dirname(shpPath);
  const base = path.basename(shpPath, path.extname(shpPath));
  const result = {};
  for (const ext of ['.shp', '.dbf', '.prj', '.cpg']) {
    const candidate = path.join(dir, base + ext);
    if (fs.existsSync(candidate)) {
      const buf = await fs.promises.readFile(candidate);
      result[ext.slice(1)] = ext === '.prj' || ext === '.cpg' ? buf.toString('utf-8') : buf.toString('base64');
    }
  }
  return result;
});

ipcMain.handle('fs:write-text', async (_e, filePath, content) => {
  await fs.promises.writeFile(filePath, content, 'utf-8');
  return true;
});

ipcMain.handle('fs:write-base64', async (_e, filePath, b64) => {
  const buf = Buffer.from(b64, 'base64');
  await fs.promises.writeFile(filePath, buf);
  return true;
});

// Catalog Browser
const GIS_EXTS = new Set(['.geojson', '.json', '.shp', '.zip', '.kml', '.csv', '.gmx']);

ipcMain.handle('catalog:roots', async () => {
  const home = os.homedir();
  const roots = [];
  const desktop = path.join(home, 'Desktop');
  const docs = path.join(home, 'Documents');
  const downloads = path.join(home, 'Downloads');
  if (fs.existsSync(desktop)) roots.push({ name: 'Desktop', path: desktop, kind: 'folder' });
  if (fs.existsSync(docs)) roots.push({ name: 'Documents', path: docs, kind: 'folder' });
  if (fs.existsSync(downloads)) roots.push({ name: 'Downloads', path: downloads, kind: 'folder' });
  roots.push({ name: 'User Home', path: home, kind: 'folder' });
  for (const drv of ['C:\\', 'D:\\', 'E:\\']) {
    if (fs.existsSync(drv)) roots.push({ name: `Local Disk (${drv.slice(0, 2)})`, path: drv, kind: 'drive' });
  }
  return roots;
});

ipcMain.handle('catalog:list', async (_e, dirPath) => {
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    const items = [];
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const fullPath = path.join(dirPath, ent.name);
      if (ent.isDirectory()) {
        items.push({ name: ent.name, path: fullPath, isDir: true, ext: '' });
      } else {
        const ext = path.extname(ent.name).toLowerCase();
        if (GIS_EXTS.has(ext)) {
          items.push({ name: ent.name, path: fullPath, isDir: false, ext });
        }
      }
    }
    items.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
    return items;
  } catch {
    return [];
  }
});

ipcMain.handle('app:launch-file', () => {
  const arg = process.argv.find((a) => /\.(gmx|geojson|json|shp|kml|csv)$/i.test(a) && fs.existsSync(a));
  return arg || null;
});
