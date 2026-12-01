const { contextBridge, ipcRenderer } = require('electron');
const path = require('path');

contextBridge.exposeInMainWorld('geodemiaAPI', {
  // Window
  minimize: () => ipcRenderer.invoke('win:minimize'),
  maximize: () => ipcRenderer.invoke('win:maximize'),
  close: () => ipcRenderer.invoke('win:close'),
  isMaximized: () => ipcRenderer.invoke('win:is-maximized'),
  onMaximized: (cb) => ipcRenderer.on('window-maximized', (_e, val) => cb(val)),

  // Dialogs
  openDataDialog: () => ipcRenderer.invoke('dialog:open-data'),
  openProjectDialog: () => ipcRenderer.invoke('dialog:open-project'),
  saveProjectDialog: (name) => ipcRenderer.invoke('dialog:save-project', name),
  saveExportDialog: (opts) => ipcRenderer.invoke('dialog:save-export', opts),
  openFolderDialog: () => ipcRenderer.invoke('dialog:open-folder'),

  // Filesystem
  readText: (p) => ipcRenderer.invoke('fs:read-text', p),
  readBase64: (p) => ipcRenderer.invoke('fs:read-base64', p),
  readShapefileBundle: (p) => ipcRenderer.invoke('fs:read-shapefile-bundle', p),
  writeText: (p, c) => ipcRenderer.invoke('fs:write-text', p, c),
  writeBase64: (p, b) => ipcRenderer.invoke('fs:write-base64', p, b),

  // Catalog
  getCatalogRoots: () => ipcRenderer.invoke('catalog:roots'),
  listDirectory: (p) => ipcRenderer.invoke('catalog:list', p),
  getLaunchFile: () => ipcRenderer.invoke('app:launch-file'),
  pathJoin: (...parts) => path.join(...parts),
  pathBasename: (p) => path.basename(p),
  pathExtname: (p) => path.extname(p).toLowerCase()
});
