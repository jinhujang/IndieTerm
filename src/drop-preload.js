'use strict';
// 끌어 놓기 창 전용 preload: 받은 파일의 경로만 본 프로그램으로 넘긴다.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('drop', {
  init: async () => {
    const r = await ipcRenderer.invoke('drop:init');
    return r && r.ok ? r.value : { strings: {}, target: null };
  },
  pathFor: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  sendPaths: (paths) => {
    const list = (Array.isArray(paths) ? paths : []).filter((x) => typeof x === 'string' && x);
    if (list.length) ipcRenderer.send('drop:files', list);
    return list.length;
  },
  close: () => ipcRenderer.send('drop:close'),
  onTarget: (fn) => ipcRenderer.on('drop:target', (e, t) => fn(t)),
  onGot: (fn) => ipcRenderer.on('drop:got', (e, n) => fn(n)),
});
