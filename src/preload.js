'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

async function call(channel, ...args) {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function on(channel, fn) {
  const h = (e, payload) => fn(payload);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
}

// 화면 언어는 창을 만들 때 main이 정해서 넘겨준다 (스크립트가 읽히는 순간부터 필요하다).
const langArg = (process.argv || []).find((a) => a.startsWith('--indieterm-lang='));
const LANG = langArg && langArg.split('=')[1] === 'en' ? 'en' : 'ko';

contextBridge.exposeInMainWorld('api', {
  lang: LANG,
  store: {
    get: () => call('store:get'),
    saveGroup: (g) => call('store:saveGroup', g),
    deleteGroup: (id) => call('store:deleteGroup', id),
    reorderGroups: (ids) => call('store:reorderGroups', ids),
    moveGroup: (id, parentId, beforeId) => call('store:moveGroup', id, parentId, beforeId),
    setCredentialFor: (ids, credId) => call('store:setCredentialFor', ids, credId),
    saveServer: (s) => call('store:saveServer', s),
    moveServer: (id, groupId, beforeId) => call('store:moveServer', id, groupId, beforeId),
    deleteServer: (id) => call('store:deleteServer', id),
    deleteServers: (ids) => call('store:deleteServers', ids),
    moveServers: (ids, groupId) => call('store:moveServers', ids, groupId),
    groupDeleteCount: (id) => call('store:groupDeleteCount', id),
    saveCredential: (c) => call('store:saveCredential', c),
    deleteCredential: (id) => call('store:deleteCredential', id),
    deleteCredentials: (ids) => call('store:deleteCredentials', ids),
    saveSettings: (s) => call('store:saveSettings', s),
    addQuickHistory: (q) => call('store:addQuickHistory', q),
    exportSessions: (opts) => call('store:export', opts),
    importSessions: () => call('store:import'),
  },
  conn: {
    open: (params) => call('conn:open', params),
    write: (id, data) => ipcRenderer.send('conn:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('conn:resize', id, cols, rows),
    close: (id) => ipcRenderer.send('conn:close', id),
    answerHostKey: (reqId, accept) => ipcRenderer.send('hostkey:answer', reqId, accept),
    sendBreak: (id) => call('conn:break', id),
  },
  serial: {
    list: () => call('serial:list'),
  },
  ping: {
    expand: (text) => call('ping:expand', text),
    start: (monId, hosts, opts) => call('ping:start', monId, hosts, opts),
    stop: (monId) => call('ping:stop', monId),
    onResult: (fn) => on('ping:result', fn),
  },
  capture: {
    status: () => call('capture:status'),
    devices: () => call('capture:devices'),
    start: (capId, opts) => call('capture:start', capId, opts),
    stop: (capId) => call('capture:stop', capId),
    clear: (capId) => call('capture:clear', capId),
    detail: (capId, no) => call('capture:detail', capId, no),
    follow: (capId, no) => call('capture:follow', capId, no),
    dispose: (capId) => call('capture:dispose', capId),
    save: (capId, nos) => call('capture:save', capId, nos),
    open: (capId) => call('capture:open', capId),
    installNpcap: () => call('npcap:install'),
    onPackets: (fn) => on('capture:packets', fn),
    onState: (fn) => on('capture:state', fn),
  },
  sftp: {
    home: (id) => call('sftp:home', id),
    realpath: (id, dir) => call('sftp:realpath', id, dir),
    list: (id, dir) => call('sftp:list', id, dir),
    mkdir: (id, dir) => call('sftp:mkdir', id, dir),
    rename: (id, from, to) => call('sftp:rename', id, from, to),
    remove: (id, paths) => call('sftp:delete', id, paths),
    upload: (id, localPaths, remoteDir) => call('sftp:upload', id, localPaths, remoteDir),
    pickLocal: (folders) => call('sftp:pickLocal', folders),
    clipFiles: () => call('sftp:clipFiles'),
    openDropWindow: () => call('sftp:openDropWindow'),
    setTarget: (target) => ipcRenderer.send('sftp:target', target),
    onDropFiles: (fn) => on('sftp:dropFiles', fn),
    download: (id, remotePaths, localDir) => call('sftp:download', id, remotePaths, localDir),
    downloadToDownloads: (id, remotePaths) => call('sftp:downloadToDownloads', id, remotePaths),
    dragOut: (id, remotePaths) => ipcRenderer.send('sftp:dragOut', id, remotePaths),
    cancel: (xferId) => call('xfer:cancel', xferId),
  },
  scan: {
    ports: (scanId, params) => call('scan:ports', scanId, params),
    network: (scanId, params) => call('scan:network', scanId, params),
    cancel: (scanId) => call('scan:cancel', scanId),
    interfaces: () => call('net:interfaces'),
  },
  clip: {
    read: () => call('clip:read'),
    write: (t) => call('clip:write', t),
  },
  dialog: {
    openFile: (opts) => call('dialog:openFile', opts),
    saveText: (name, content) => call('dialog:saveText', name, content),
    saveBinary: (name, data, filters) => call('dialog:saveBinary', name, data, filters),
  },
  help: {
    readme: (lang, kind) => call('app:readme', lang, kind),
  },
  update: {
    check: () => call('update:check'),
    onStatus: (fn) => on('update:status', fn),
  },
  shells: {
    list: () => call('shell:list'),
    relaunchAdmin: (openShell) => call('app:relaunchAdmin', openShell),
    language: () => call('app:language'),
    restart: () => call('app:restart'),
    setLanguage: (setting) => call('app:setLanguage', setting),
  },
  web: {
    register: (wcId, info) => call('web:register', wcId, info),
    unregister: (wcId) => ipcRenderer.send('web:unregister', wcId),
    answerAuth: (reqId, answer) => ipcRenderer.send('web:authAnswer', reqId, answer),
    fill: (wcId) => call('web:fill', wcId),
    answerSave: (reqId, action) => ipcRenderer.send('web:saveAnswer', reqId, action),
    logins: () => call('weblogin:list'),
    deleteLogin: (id) => call('weblogin:delete', id),
    removeNever: (origin) => call('weblogin:unnever', origin),
  },
  openExternal: (url) => call('shell:openExternal', url),
  openPath: (p) => call('shell:openPath', p),
  dhcp: {
    adapters: () => call('dhcp:adapters'),
    status: () => call('dhcp:status'),
    start: (cfg) => call('dhcp:start', cfg),
    stop: () => call('dhcp:stop'),
    clear: () => call('dhcp:clear'),
    openNetSettings: () => call('dhcp:openNetSettings'),
    onEvent: (fn) => on('dhcp:event', fn),
  },
  log: {
    defaultDir: () => call('log:defaultDir'),
    pickDir: (cur) => call('log:pickDir', cur),
    openDir: () => call('log:openDir'),
    openFile: (f) => call('log:openFile', f),
  },
  appInfo: () => call('app:info'),
  fs: {
    pickDir: () => call('fs:pickDir'),
    downloadsDir: () => call('fs:downloadsDir'),
    existing: (dir, names) => call('fs:existing', dir, names),
  },
  focusWindow: () => call('win:focus'),
  mcp: {
    state: () => call('mcp:state'),
    addToClaudeDesktop: () => call('mcp:addToClaudeDesktop'),
    onState: (fn) => on('mcp:state', fn),
    onRequest: (fn) => on('mcp:req', fn),
    respond: (reqId, result) => ipcRenderer.send('mcp:res', { reqId, result }),
  },
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },
  hasWebUtils: !!(webUtils && webUtils.getPathForFile),
  on,
});
