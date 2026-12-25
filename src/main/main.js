'use strict';
const i18n = require('../i18n');
const { tx, tf } = i18n;
const { app, BrowserWindow, ipcMain, dialog, clipboard, shell, nativeImage, Menu, webContents } = require('electron');
const { execFile } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { Store } = require('./store');
const { ConnectionManager, listSerialPorts } = require('./connections');
const { PingMonitor, expandTargets } = require('./ping');
const { CaptureManager } = require('./capture');
const scan = require('./scan');
const localshell = require('./localshell');
const csv = require('./csv');
const dhcp = require('./dhcp');
const { Updater } = require('./updater');
const { McpServer } = require('./mcp');
const windrop = require('./windrop');
const dhcpServer = new dhcp.DhcpServer();
const pinger = new PingMonitor();
const captures = new CaptureManager();

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let win = null;
let store = null;
let conns = null;
let updater = null;
let mcp = null;
const UPDATE_REPO = (require('../../package.json').indieterm || {}).updateRepo || 'jinhujang/IndieTerm';
const scans = new Map();
const transfers = new Map();
let dropWin = null;
let dropTarget = null;
const ICON = path.join(__dirname, '..', 'assets', 'icon.png');
const TITLEBAR_H = 40; // 메뉴 줄 높이 (styles.css의 --titlebar-h와 같게)

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  const s = store.data.settings;
  const b = s.windowBounds || { width: 1440, height: 900 };
  win = new BrowserWindow({
    ...b,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#1b1d23',
    // 1.4.6: Windows 기본 타이틀 바를 없애고, 최소화·최대화·닫기 버튼은 메뉴 줄 오른쪽에 겹쳐 그린다.
    // 메뉴 줄의 빈 곳을 끌면 창이 옮겨지고, 두 번 누르면 최대화된다(styles.css의 -webkit-app-region).
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#22252c', symbolColor: '#d7dae0', height: TITLEBAR_H },
    title: `IndieTerm ${app.getVersion()}`,
    icon: ICON,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webviewTag: true,
      additionalArguments: [`--indieterm-lang=${i18n.getLang()}`],
    },
  });
  if (s.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // 웹 탭(webview)은 항상 안전한 설정으로만 붙인다.
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.webSecurity = true;
    if (params.src && !/^(https?:|about:blank)/i.test(params.src)) e.preventDefault();
  });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
  });
  win.on('close', () => {
    try {
      store.data.settings.maximized = win.isMaximized();
      if (!win.isMaximized() && !win.isMinimized()) store.data.settings.windowBounds = win.getBounds();
      store.save();
    } catch { /* ignore */ }
  });
  win.on('closed', () => {
    win = null;
    if (dropWin && !dropWin.isDestroyed()) dropWin.close();
  });
}

// ---------------- 끌어 놓기 창 (1.5.2) ----------------
function dropStrings() {
  return {
    title: tx('IndieTerm 끌어 놓기'),
    drop: tx('여기에 파일이나 폴더를 끌어다 놓으세요'),
    to: tx('업로드 위치'),
    none: tx('파일 창에 열린 서버가 없습니다. SSH나 FTP 탭을 선택하세요.'),
    got: tx('개 항목을 업로드합니다'),
    why: tx('IndieTerm은 관리자 권한으로 실행되어 Windows가 탐색기에서 본 창으로 끌어 넣기를 막습니다. 이 창은 그 대신 파일을 받습니다.'),
    close: tx('닫기'),
  };
}

function openDropWindow() {
  if (dropWin && !dropWin.isDestroyed()) { dropWin.show(); dropWin.focus(); return; }
  const wb = win ? win.getBounds() : { x: 100, y: 100, width: 800, height: 600 };
  dropWin = new BrowserWindow({
    width: 360,
    height: 250,
    minWidth: 260,
    minHeight: 180,
    x: wb.x + 30,
    y: Math.max(wb.y + 60, wb.y + wb.height - 320),
    alwaysOnTop: true,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: tx('IndieTerm 끌어 놓기'),
    icon: ICON,
    backgroundColor: '#1b1d23',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'drop-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  dropWin.setMenu(null);
  // Windows: 관리자 권한이어도 탐색기 파일을 받을 수 있게 (이 창만)
  windrop.enableLegacyDrop(dropWin, (paths) => deliverDropped(paths));
  dropWin.once('ready-to-show', () => dropWin && dropWin.show());
  dropWin.webContents.on('will-navigate', (e) => e.preventDefault());
  dropWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  dropWin.loadFile(path.join(__dirname, '..', 'renderer', 'drop.html'));
  dropWin.on('closed', () => { dropWin = null; });
}

// 끌어 놓기 창에서 받은 경로를 본 창의 파일 창으로 넘긴다 (같은 이름 확인·업로드는 본 창이 한다)
function deliverDropped(paths) {
  const list = (Array.isArray(paths) ? paths : []).filter((x) => typeof x === 'string' && x && path.isAbsolute(x) && fs.existsSync(x));
  if (!list.length) return;
  if (dropWin && !dropWin.isDestroyed()) dropWin.webContents.send('drop:got', list.length);
  send('sftp:dropFiles', list);
}

// ---------------- IPC ----------------
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return { ok: true, value: await fn(event, ...args) };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  });
}

function registerIpc() {
  // 저장소
  handle('store:get', () => store.snapshot());
  handle('store:saveGroup', (e, g) => { store.saveGroup(g); return store.snapshot(); });
  handle('store:deleteGroup', (e, id) => { store.deleteGroup(id); return store.snapshot(); });
  handle('store:groupDeleteCount', (e, id) => store.groupDeleteCount(id));
  handle('store:deleteServers', (e, ids) => { store.deleteServers(Array.isArray(ids) ? ids : []); return store.snapshot(); });
  handle('store:moveServers', (e, ids, groupId) => { store.moveServers(Array.isArray(ids) ? ids : [], groupId); return store.snapshot(); });
  handle('store:reorderGroups', (e, ids) => { store.reorderGroups(ids); return store.snapshot(); });
  handle('store:moveGroup', (e, id, parentId, beforeId) => { store.moveGroup(id, parentId, beforeId); return store.snapshot(); });
  handle('store:setCredentialFor', (e, ids, credId) => { const n = store.setCredentialFor(ids, credId); return { count: n, snapshot: store.snapshot() }; });
  handle('store:saveServer', (e, s) => { const saved = store.saveServer(s); return { saved, snapshot: store.snapshot() }; });
  handle('store:addQuickHistory', (e, q) => {
    if (!store.data.settings.saveQuickHistory) return { snapshot: null };
    const r = store.addQuickHistory(q);
    return { server: r && r.server, created: !!(r && r.created), snapshot: store.snapshot() };
  });
  // DHCP 서버 (기본 꺼짐)
  handle('dhcp:adapters', async () => {
    const gw = await dhcp.gatewayAdapters();
    return dhcp.adapters().map((a) => ({ ...a, hasGateway: gw.has(a.address), apipa: /^169\.254\./.test(a.address), suggest: dhcp.suggest(a.address, a.netmask) }));
  });
  handle('dhcp:status', () => dhcpServer.status());
  handle('dhcp:start', (e, cfg) => dhcpServer.start(cfg));
  handle('dhcp:stop', () => dhcpServer.stop());
  handle('dhcp:clear', () => { dhcpServer.clearLeases(); return dhcpServer.status(); });
  handle('dhcp:openNetSettings', () => {
    if (process.platform === 'win32') execFile('control', ['ncpa.cpl'], { windowsHide: false }, () => {});
    return true;
  });
  handle('log:defaultDir', () => defaultLogDir());
  handle('log:pickDir', async (e, cur) => {
    const r = await dialog.showOpenDialog(win, { title: tx('작업 기록 저장 폴더'), properties: ['openDirectory', 'createDirectory'], defaultPath: cur || defaultLogDir() });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('log:openDir', async () => {
    const dir = store.data.settings.sessionLogDir || defaultLogDir();
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });
  handle('log:openFile', async (e, file) => {
    // 작업 기록 폴더 안의 txt만 연다.
    const dir = path.resolve(store.data.settings.sessionLogDir || defaultLogDir());
    const f = path.resolve(String(file || ''));
    if (!f.toLowerCase().endsWith('.txt') || !f.startsWith(dir + path.sep)) return tx('열 수 없는 파일입니다.');
    return shell.openPath(f);
  });
  handle('store:moveServer', (e, id, groupId, beforeId) => { store.moveServer(id, groupId, beforeId); return store.snapshot(); });
  handle('store:deleteServer', (e, id) => { store.deleteServer(id); return store.snapshot(); });
  handle('store:saveCredential', (e, c) => { const saved = store.saveCredential(c); return { saved, snapshot: store.snapshot() }; });
  handle('store:deleteCredential', (e, id) => { store.deleteCredential(id); return store.snapshot(); });
  handle('store:deleteCredentials', (e, ids) => { const count = store.deleteCredentials(Array.isArray(ids) ? ids : []); return { count, snapshot: store.snapshot() }; });
  handle('store:saveSettings', async (e, partial) => {
    const settings = store.saveSettings(partial);
    if (partial && 'mcpEnabled' in partial) await syncMcp();
    return settings;
  });
  // ---------- Claude 연결 (MCP) ----------
  handle('mcp:state', () => mcpInfo());
  handle('mcp:addToClaudeDesktop', () => addToClaudeDesktop());
  ipcMain.on('mcp:res', (e, msg) => {
    const p = msg && mcpPending.get(msg.reqId);
    if (!p) return;
    mcpPending.delete(msg.reqId);
    clearTimeout(p.timer);
    p.resolve(msg.result || {});
  });
  handle('store:export', async (e, opts) => {
    const format = opts && opts.format === 'json' ? 'json' : 'csv';
    const r = await dialog.showSaveDialog(win, {
      title: tx('세션 내보내기'),
      defaultPath: `indieterm-sessions.${format}`,
      filters: format === 'csv' ? [{ name: tx('CSV (엑셀)'), extensions: ['csv'] }] : [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return null;
    if (format === 'csv') fs.writeFileSync(r.filePath, csv.exportCsv(store, !!(opts && opts.includePasswords)), 'utf8');
    else fs.writeFileSync(r.filePath, JSON.stringify(store.exportSessions(), null, 2), 'utf8');
    return r.filePath;
  });
  handle('store:import', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: tx('세션 가져오기'), properties: ['openFile'],
      filters: [{ name: tx('CSV 또는 JSON'), extensions: ['csv', 'json'] }, { name: tx('모든 파일'), extensions: ['*'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    const buf = fs.readFileSync(file);
    if (/\.json$/i.test(file)) {
      const r = store.importSessions(JSON.parse(buf.toString('utf8').replace(/^\ufeff/, '')));
      return { count: r.count, skipped: r.skipped, credCount: 0, snapshot: store.snapshot() };
    }
    const res = csv.importCsv(store, buf);
    return { ...res, snapshot: store.snapshot() };
  });

  // 연결
  handle('conn:open', (e, params) => conns.open(params));
  ipcMain.on('conn:write', (e, id, data) => conns.write(id, data));
  ipcMain.on('conn:resize', (e, id, cols, rows) => conns.resize(id, cols, rows));
  ipcMain.on('conn:close', (e, id) => conns.close(id));
  handle('conn:break', (e, id) => conns.sendBreak(id));
  handle('serial:list', () => listSerialPorts());

  // Ping 모니터
  handle('ping:expand', (e, text) => expandTargets(String(text || '')));
  handle('ping:start', (e, monId, hosts, opts) => pinger.start(monId, hosts, opts || {}));
  handle('ping:stop', (e, monId) => { pinger.stop(monId); return true; });

  // 패킷 캡처
  handle('capture:status', () => captures.reload());
  handle('capture:devices', () => captures.devices());
  handle('capture:start', (e, capId, opts) => captures.start(capId, opts || {}));
  handle('capture:stop', (e, capId) => captures.stop(capId));
  handle('capture:clear', (e, capId) => captures.clear(capId));
  handle('capture:follow', (e, capId, no) => captures.follow(capId, no));
  handle('capture:detail', (e, capId, no) => captures.detail(capId, no));
  handle('capture:dispose', (e, capId) => captures.dispose(capId));
  handle('capture:save', async (e, capId, nos) => {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
    const r = await dialog.showSaveDialog(win, { title: tx('캡처 저장'), defaultPath: `capture-${stamp}.pcap`, filters: [{ name: tx('pcap (Wireshark에서 열림)'), extensions: ['pcap'] }] });
    if (r.canceled || !r.filePath) return null;
    const count = captures.save(capId, r.filePath, nos);
    return { file: r.filePath, count };
  });
  handle('capture:open', async (e, capId) => {
    const r = await dialog.showOpenDialog(win, { title: tx('캡처 파일 열기'), properties: ['openFile'], filters: [{ name: 'pcap / pcapng', extensions: ['pcap', 'pcapng', 'cap'] }, { name: tx('모든 파일'), extensions: ['*'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const res = captures.load(capId, r.filePaths[0]);
    return { file: r.filePaths[0], ...res };
  });
  handle('npcap:install', () => installNpcap());
  ipcMain.on('hostkey:answer', (e, reqId, accept) => conns.answerHostKey(reqId, accept));

  // SFTP
  const files = (id) => conns.getFiles(id);
  handle('sftp:home', async (e, id) => (await files(id)).realpath('.'));
  handle('sftp:realpath', async (e, id, dir) => (await files(id)).realpath(dir));
  handle('sftp:list', async (e, id, dir) => (await files(id)).list(dir));
  handle('sftp:mkdir', async (e, id, dir) => (await files(id)).mkdir(dir));
  handle('sftp:rename', async (e, id, from, to) => (await files(id)).rename(from, to));
  handle('sftp:delete', async (e, id, paths) => {
    const f = await files(id);
    for (const pth of paths) await f.remove(pth);
    return true;
  });
  handle('sftp:upload', async (e, id, localPaths, remoteDir) => runTransfer(id, 'up', localPaths, remoteDir));
  handle('sftp:download', async (e, id, remotePaths, localDir) => {
    let dir = localDir;
    if (!dir) {
      const r = await dialog.showOpenDialog(win, { title: tx('저장할 폴더 선택'), properties: ['openDirectory', 'createDirectory'], defaultPath: app.getPath('downloads') });
      if (r.canceled || !r.filePaths[0]) return null;
      dir = r.filePaths[0];
    }
    const res = await runTransfer(id, 'down', remotePaths, dir);
    return { ...res, dir };
  });
  handle('sftp:downloadToDownloads', async (e, id, remotePaths) => {
    const dir = app.getPath('downloads');
    const res = await runTransfer(id, 'down', remotePaths, dir);
    return { ...res, dir };
  });
  // 파일 목록에서 바탕화면/탐색기로 끌어내기: 임시 폴더에 받은 뒤 OS 드래그를 시작한다.
  ipcMain.on('sftp:dragOut', async (e, id, remotePaths) => {
    try {
      const dir = path.join(os.tmpdir(), 'indieterm-drag', crypto.randomBytes(4).toString('hex'));
      fs.mkdirSync(dir, { recursive: true });
      const res = await runTransfer(id, 'down', remotePaths, dir);
      const files = res.localPaths;
      const icon = nativeImage.createFromPath(ICON).resize({ width: 32, height: 32 });
      if (files.length === 1) e.sender.startDrag({ file: files[0], icon });
      else e.sender.startDrag({ file: files[0], files, icon });
    } catch (err) {
      send('toast', { kind: 'error', text: tx('끌어내기 실패: ') + err.message });
    }
  });
  // 1.5.2: 업로드할 로컬 파일 고르기 / 받을 폴더 고르기 / 같은 이름 확인 (덮어쓰기 묻기는 화면에서)
  handle('sftp:pickLocal', async (e, folders) => {
    const r = await dialog.showOpenDialog(win, {
      title: folders ? tx('업로드할 폴더 선택') : tx('업로드할 파일 선택'),
      properties: folders ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
    });
    return r.canceled ? [] : r.filePaths;
  });
  handle('fs:pickDir', async () => {
    const r = await dialog.showOpenDialog(win, { title: tx('저장할 폴더 선택'), properties: ['openDirectory', 'createDirectory'], defaultPath: app.getPath('downloads') });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  });
  handle('fs:downloadsDir', () => app.getPath('downloads'));
  handle('fs:existing', (e, dir, names) => (Array.isArray(names) ? names : [])
    .filter((n) => typeof n === 'string' && n && !/[\\/]/.test(n) && fs.existsSync(path.join(String(dir), n))));
  // 탐색기에서 복사(Ctrl+C)한 파일 목록
  handle('sftp:clipFiles', () => {
    if (process.platform === 'win32') return windrop.clipboardFilesWin();
    let list = '';
    try { list = clipboard.read('text/uri-list') || ''; } catch { /* 지원 안 함 */ }
    return list.split(/\r?\n/).map((x) => x.trim()).filter((x) => x.startsWith('file://')).map((x) => {
      try { return require('url').fileURLToPath(x); } catch { return ''; }
    }).filter(Boolean);
  });
  // 끌어 놓기 창: 관리자 권한 창에는 탐색기에서 끌어 넣을 수 없어서 따로 받는 작은 창
  handle('sftp:openDropWindow', () => { openDropWindow(); return true; });
  ipcMain.on('sftp:target', (e, target) => {
    if (e.sender !== (win && win.webContents)) return;
    dropTarget = target && typeof target === 'object' ? { label: String(target.label || ''), dir: String(target.dir || '') } : null;
    if (dropWin && !dropWin.isDestroyed()) dropWin.webContents.send('drop:target', dropTarget);
  });
  handle('drop:init', () => ({ strings: dropStrings(), target: dropTarget }));
  ipcMain.on('drop:files', (e, paths) => {
    if (!dropWin || dropWin.isDestroyed() || e.sender !== dropWin.webContents) return;
    deliverDropped(paths);
  });
  ipcMain.on('drop:close', (e) => { if (dropWin && !dropWin.isDestroyed() && e.sender === dropWin.webContents) dropWin.close(); });
  handle('win:focus', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } return true; });
  handle('xfer:cancel', (e, xferId) => {
    const t = transfers.get(xferId);
    if (t) t.cancelled = true;
    return true;
  });
  handle('shell:openPath', (e, p) => shell.openPath(p));

  // 스캔
  handle('scan:ports', async (e, scanId, params) => {
    const token = { cancelled: false };
    scans.set(scanId, token);
    try {
      return await scan.portScan(params, (ev) => send('scan:progress', { scanId, ...ev }), token);
    } finally { scans.delete(scanId); }
  });
  handle('scan:network', async (e, scanId, params) => {
    const token = { cancelled: false };
    scans.set(scanId, token);
    try {
      return await scan.networkScan(params, (ev) => send('scan:progress', { scanId, ...ev }), token);
    } finally { scans.delete(scanId); }
  });
  handle('scan:cancel', (e, scanId) => { const t = scans.get(scanId); if (t) t.cancelled = true; return true; });
  handle('net:interfaces', () => scan.localNetworks());

  // 로컬 셸 / 관리자 권한
  handle('shell:list', () => localshell.listShells().map(({ id, label }) => ({ id, label })));
  handle('app:relaunchAdmin', (e, openShell) => relaunchAsAdmin(openShell));
  handle('shell:openExternal', (e, url) => {
    if (!/^(https?|ftp):\/\//i.test(String(url))) throw new Error(tx('지원하지 않는 주소입니다.'));
    return shell.openExternal(String(url));
  });

  // 웹 탭
  handle('web:register', (e, wcId, info) => { webTabs.set(Number(wcId), { ...info, authTries: 0 }); return true; });
  ipcMain.on('web:unregister', (e, wcId) => webTabs.delete(Number(wcId)));
  // 저장된 로그인을 지금 페이지의 로그인 칸에 넣기 (주소창 옆 열쇠 단추)
  handle('web:fill', async (e, wcId) => {
    const id = Number(wcId);
    const contents = webContents.fromId(id);
    if (!contents || contents.isDestroyed() || !webTabs.get(id)) throw new Error(tx('웹 탭을 찾을 수 없습니다.'));
    return fillWebLogin(contents, { manual: true });
  });
  ipcMain.on('web:saveAnswer', (e, reqId, action) => {
    const r = pendingSaves.get(reqId);
    if (!r) return;
    pendingSaves.delete(reqId);
    clearTimeout(r.timer);
    try {
      if (action === 'save') store.saveWebLogin(r.origin, r.username, r.password);
      else if (action === 'never') store.addWebNever(r.origin);
    } catch (err) { dialog.showMessageBox(win, { type: 'error', message: err.message }); }
  });
  handle('weblogin:list', () => store.listWebLogins());
  handle('weblogin:delete', (e, id) => { store.deleteWebLogin(String(id)); return store.listWebLogins(); });
  handle('weblogin:unnever', (e, origin) => { store.removeWebNever(String(origin)); return store.listWebLogins(); });
  ipcMain.on('web:authAnswer', (e, reqId, answer) => {
    const r = pendingWebAuth.get(reqId);
    if (r) { pendingWebAuth.delete(reqId); r(answer); }
  });

  // 기타
  handle('clip:read', () => clipboard.readText());
  handle('clip:write', (e, text) => { clipboard.writeText(String(text)); return true; });
  handle('dialog:openFile', async (e, opts) => {
    const r = await dialog.showOpenDialog(win, { title: (opts && opts.title) || tx('파일 선택'), properties: ['openFile'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('dialog:saveText', async (e, defaultName, content) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: defaultName });
    if (r.canceled || !r.filePath) return null;
    // 엑셀에서 한글이 깨지지 않도록 BOM을 붙인다.
    fs.writeFileSync(r.filePath, '\ufeff' + content, 'utf8');
    return r.filePath;
  });
  handle('app:language', () => ({ setting: store.data.settings.language || 'auto', current: i18n.getLang(), next: resolveLanguage(store.data.settings.language) }));
  handle('app:restart', () => { setTimeout(restartApp, 100); return true; });
  // 설정에서 언어를 바꾸면 다시 시작하지 않고 바로 바꾼다. 저장하고 실제로 쓸 언어를 돌려준다.
  handle('app:setLanguage', (e, setting) => {
    const v = ['auto', 'ko', 'en'].includes(setting) ? setting : 'auto';
    const settings = store.saveSettings({ language: v });
    const lang = resolveLanguage(v);
    i18n.setLang(lang);
    return { setting: v, lang, settings };
  });
  // 원격 데스크톱을 탭 안에 표시할 때 탭 위치·크기 알려 주기, 창으로 떼기/다시 붙이기
  handle('dialog:saveBinary', async (e, defaultName, data, filters) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: defaultName, filters: Array.isArray(filters) ? filters : undefined });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, Buffer.from(data));
    return r.filePath;
  });
  handle('update:check', () => updater.check(true));
  // 도움말: 화면 언어에 맞는 README (영문은 README.en.md)
  handle('app:readme', (e, lang, kind) => {
    const root = path.join(__dirname, '..', '..');
    const base = kind === 'changelog' ? 'CHANGELOG' : 'README';
    const names = lang === 'en' ? [`${base}.en.md`, `${base}.md`] : [`${base}.md`, `${base}.en.md`];
    for (const n of names) {
      try { return { name: n, text: fs.readFileSync(path.join(root, n), 'utf8') }; } catch { /* 다음 파일 */ }
    }
    return { name: '', text: '' };
  });
  handle('app:info', async () => ({
    version: app.getVersion(), platform: process.platform, userData: app.getPath('userData'),
    isAdmin: await localshell.isAdmin(), startupOpen: startupOpen(), updateRepo: UPDATE_REPO,
  }));
}

// ---------------- 화면 언어 (한국어 / English) ----------------
// 설정이 '자동'이면 설치할 때 고른 언어(레지스트리), 없으면 Windows 표시 언어를 따른다.
function installerLanguage() {
  if (process.platform !== 'win32') return '';
  try {
    const out = require('child_process').execFileSync('reg.exe', ['query', 'HKCU\\Software\\IndieTerm', '/v', 'Language'], { windowsHide: true, encoding: 'utf8', timeout: 3000 });
    const m = out.match(/Language\s+REG_SZ\s+(\w+)/i);
    return m ? m[1].toLowerCase() : '';
  } catch { return ''; }
}

function resolveLanguage(setting) {
  if (setting === 'ko' || setting === 'en') return setting;
  const fromEnv = String(process.env.INDIETERM_LANG || '').toLowerCase();
  if (fromEnv === 'ko' || fromEnv === 'en') return fromEnv;
  const inst = installerLanguage();
  if (inst === 'ko' || inst === 'en') return inst;
  const locs = [app.getLocale(), ...(app.getPreferredSystemLanguages ? app.getPreferredSystemLanguages() : [])];
  return String(locs[0] || '').toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

function restartApp() {
  app.releaseSingleInstanceLock();
  app.relaunch({ args: process.argv.slice(1).filter((a) => !a.startsWith('--indieterm-open=')) });
  if (conns) conns.closeAll();
  app.quit();
}

// ---------------- Npcap 설치 도우미 ----------------
// npcap.com에서 받아 서명을 확인한 뒤 Npcap 자체 설치 창을 띄운다. 라이선스 동의는 사용자가 그 창에서 한다.
function installNpcap() {
  if (process.platform !== 'win32') throw new Error(tx('Npcap 설치는 Windows에서만 합니다.'));
  const script = app.isPackaged
    ? path.join(process.resourcesPath, 'npcap-install.ps1')
    : path.join(app.getAppPath(), 'resources', 'npcap-install.ps1');
  if (!fs.existsSync(script)) throw new Error(tx('Npcap 설치 도우미 파일이 없습니다.'));
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Lang', i18n.getLang()], { windowsHide: false }, (err) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      resolve({ code, status: captures.reload() });
    });
  });
}

// ---------------- 관리자 권한으로 다시 실행 ----------------
function startupOpen() {
  const a = process.argv.find((x) => x.startsWith('--indieterm-open='));
  return a ? a.split('=')[1] : '';
}

function psQuote(s) { return "'" + String(s).replace(/'/g, "''") + "'"; }

// Windows는 실행 중인 프로그램 안의 탭 하나만 관리자 권한으로 올릴 수 없어서,
// 프로그램 전체를 관리자 권한으로 다시 실행한다(UAC 확인 창이 뜬다).
function relaunchAsAdmin(openShell) {
  if (process.platform !== 'win32') throw new Error(tx('관리자 권한 다시 실행은 Windows에서만 됩니다.'));
  const args = [];
  if (!app.isPackaged) args.push(app.getAppPath());
  if (openShell) args.push(`--indieterm-open=${String(openShell).replace(/[^a-z0-9]/gi, '')}`);
  const cmd = `Start-Process -FilePath ${psQuote(process.execPath)}` + (args.length ? ` -ArgumentList ${args.map(psQuote).join(',')}` : '') + ' -Verb RunAs';
  app.releaseSingleInstanceLock();
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true }, (err) => {
      if (err) {
        app.requestSingleInstanceLock();
        reject(new Error(tx('관리자 권한 실행이 취소되었습니다.')));
        return;
      }
      resolve(true);
      setTimeout(() => { if (conns) conns.closeAll(); app.quit(); }, 300);
    });
  });
}

// ---------------- 웹 탭: 인증서 확인, 로그인 ----------------
const webTabs = new Map(); // webContentsId -> { tabId, host, ignoreCert, credentialId }
const allowedCerts = new Set();
const pendingWebAuth = new Map();
const pendingSaves = new Map();
const webNonces = new Map();
let webSaveSeq = 0;
let webAuthSeq = 0;

function setupWebHandlers() {
  app.on('web-contents-created', (e, contents) => {
    if (contents.getType() !== 'webview') return;
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) send('web:newWindow', { wcId: contents.id, url });
      return { action: 'deny' };
    });
    contents.on('will-navigate', (ev, url) => { if (!/^(https?:|about:)/i.test(url)) ev.preventDefault(); });
    contents.on('destroyed', () => webTabs.delete(contents.id));
    // Chrome처럼: 로그인하면 저장할지 묻고, 저장된 로그인은 다음에 열 때 ID·비밀번호 칸에 채운다(로그인 단추는 사용자가 누름).
    const nonce = 'IndieTermSave:' + require('crypto').randomBytes(12).toString('hex') + ':';
    webNonces.set(contents.id, nonce);
    const onLoad = () => {
      if (!webTabs.get(contents.id) || store.data.settings.webSavePasswords === false) return;
      prepareWebFrames(contents, nonce).catch(() => { /* ignore */ });
    };
    contents.on('did-finish-load', onLoad);
    contents.on('did-frame-finish-load', (ev, isMainFrame) => { if (!isMainFrame) onLoad(); });
    contents.on('did-navigate-in-page', (ev, url, isMainFrame) => { if (isMainFrame) onLoad(); });
    contents.on('did-stop-loading', () => checkPendingCapture(contents));
    contents.on('console-message', (ev) => {
      const message = ev && ev.message;
      if (typeof message !== 'string' || !message.startsWith(nonce)) return;
      onCapturedLogin(contents, ev && ev.frame, message.slice(nonce.length));
    });
    contents.on('did-navigate', (ev, url, code) => {
      const info = webTabs.get(contents.id);
      if (!info || !info.pendingBasic) return;
      const pb = info.pendingBasic;
      info.pendingBasic = null;
      if (code !== 401 && Date.now() - pb.at < 120000) offerWebSave(contents, info, pb.origin, pb.username, pb.password);
    });
    contents.on('destroyed', () => { webNonces.delete(contents.id); });
  });

  app.on('certificate-error', async (event, contents, url, error, cert, callback) => {
    const info = webTabs.get(contents.id);
    if (!info) { callback(false); return; }
    event.preventDefault();
    let host = '';
    try { host = new URL(url).host; } catch { /* ignore */ }
    const key = `${host}|${cert.fingerprint}`;
    if (info.ignoreCert || allowedCerts.has(key)) { callback(true); return; }
    const r = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: [tx('계속 연결'), tx('취소')],
      defaultId: 1,
      cancelId: 1,
      title: tx('인증서 경고'),
      message: tf`${host}의 인증서를 신뢰할 수 없습니다.`,
      detail: tf`오류: ${error}\n발급 대상: ${cert.subjectName}\n발급자: ${cert.issuerName}\n지문: ${cert.fingerprint}\n\n장비 관리 페이지처럼 직접 만든 인증서라면 계속 연결해도 됩니다. 이 프로그램을 닫을 때까지 기억합니다.`,
    });
    if (r.response === 0) { allowedCerts.add(key); callback(true); } else callback(false);
  });

  app.on('login', (event, contents, details, authInfo, callback) => {
    const info = contents ? webTabs.get(contents.id) : null;
    if (!info) return;
    event.preventDefault();
    info.authTries++;
    const origin = originOf(details && details.url);
    if (info.authTries === 1) {
      // 1) 이 사이트에 저장된 로그인 2) 세션에 고른 계정 세트
      const saved = origin && store.data.settings.webSavePasswords !== false && !authInfo.isProxy ? store.webLoginsFor(origin)[0] : null;
      if (saved && saved.username) { store.touchWebLogin(saved.id); callback(saved.username, saved.password); return; }
      if (info.credentialId) {
        const c = store.resolveCredential(info.credentialId);
        if (c && c.username) { callback(c.username, c.password || ''); return; }
      }
      if (!info.credentialId && info.serverId) {
        const srv = store.data.servers.find((x) => x.id === info.serverId);
        const pw = store.serverPassword(info.serverId);
        if (srv && srv.username && pw) { callback(srv.username, pw); return; }
      }
    }
    const reqId = ++webAuthSeq;
    pendingWebAuth.set(reqId, (answer) => {
      if (!answer) { callback(); return; }
      let user = answer.username || '';
      let pass = answer.password || '';
      if (answer.credentialId) {
        const c = store.resolveCredential(answer.credentialId);
        if (c) { user = c.username; pass = c.password || ''; }
      } else if (origin && user && !authInfo.isProxy) {
        // 직접 입력한 기본 인증 로그인: 페이지가 열리면(401이 아니면) 저장할지 묻는다.
        info.pendingBasic = { origin, username: user, password: pass, at: Date.now() };
      }
      callback(user, pass);
    });
    send('web:auth', { reqId, tabId: info.tabId, host: authInfo.host, port: authInfo.port, realm: authInfo.realm, retry: info.authTries > 1 });
  });
}

// 페이지 안에서 로그인 칸을 찾아 채우는 스크립트. 비밀번호는 JSON 문자열로만 넣고 로그에 남기지 않는다.
function webFillScript(user, pass, manual) {
  return `(() => {
  const U = ${JSON.stringify(user || '')}, P = ${JSON.stringify(pass || '')}, MANUAL = ${manual ? 'true' : 'false'};
  if (!MANUAL && window.__indietermFilled) return 'done';
  const vis = (e) => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && !e.disabled && !e.readOnly; };
  const setVal = (e, v) => {
    const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    e.focus();
    d.set.call(e, v);
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const userTypes = ['', 'text', 'email', 'tel', 'number'];
  const fill = () => {
    const pw = [...document.querySelectorAll('input[type=password i]')].filter(vis);
    let u = null;
    const texts = [...document.querySelectorAll('input')].filter((e) => vis(e) && userTypes.includes((e.getAttribute('type') || '').toLowerCase()));
    const hint = (e) => /user|login|id|name|mail|account|계정|아이디/i.test([e.name, e.id, e.autocomplete, e.placeholder].join(' '));
    if (pw.length) {
      const p = pw[0];
      if (!MANUAL && p.value) return 'typed';
      const scope = p.form ? [...p.form.elements] : null;
      for (const e of texts) if ((e.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING) && (!scope || scope.includes(e))) u = e;
      if (!u) u = texts.find(hint) || null;
      if (u && U && (MANUAL || !u.value)) setVal(u, U);
      if (P) setVal(p, P);
      try { p.focus(); } catch (e) { /* ignore */ }
      return 'filled';
    }
    // 아이디를 먼저 묻고 다음 화면에서 비밀번호를 묻는 로그인
    if (MANUAL || !texts.some((e) => e.value)) {
      const only = texts.filter(hint);
      if (only.length === 1 && U) { setVal(only[0], U); return 'user'; }
    }
    return '';
  };
  const r = fill();
  if (r === 'filled' || r === 'typed') { window.__indietermFilled = true; return r; }
  if (MANUAL || window.__indietermWatching) return r;
  window.__indietermWatching = true;
  const obs = new MutationObserver(() => {
    const x = fill();
    if (x === 'filled' || x === 'typed') { window.__indietermFilled = true; obs.disconnect(); }
  });
  obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
  setTimeout(() => obs.disconnect(), 20000);
  return r || 'waiting';
})()`;
}

function originOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : '';
  } catch { return ''; }
}

function webFrames(contents) {
  try { return contents.mainFrame ? contents.mainFrame.framesInSubtree : []; } catch { return []; }
}

// 로그인할 때 입력한 ID·비밀번호를 잡아 이 창(main)으로 넘기는 스크립트. 콘솔 메시지에 탭마다 다른 표시를 붙인다.
function webCaptureScript(nonce) {
  return `(() => {
  if (window.__indietermCap) return;
  window.__indietermCap = true;
  const N = ${JSON.stringify(nonce)};
  const out = console.debug.bind(console);
  const vis = (e) => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none'; };
  const userTypes = ['', 'text', 'email', 'tel', 'number'];
  const hint = (e) => /user|login|id|name|mail|account|계정|아이디/i.test([e.name, e.id, e.autocomplete, e.placeholder].join(' '));
  let last = '';
  const grab = () => {
    const pw = [...document.querySelectorAll('input[type=password i]')].filter((e) => vis(e) && e.value);
    if (pw.length !== 1) return; // 비밀번호 바꾸기처럼 칸이 여러 개면 묻지 않는다
    const p = pw[0];
    if (String(p.autocomplete || '').toLowerCase() === 'new-password') return;
    const texts = [...document.querySelectorAll('input')].filter((e) => vis(e) && e.value && userTypes.includes((e.getAttribute('type') || '').toLowerCase()));
    const scope = p.form ? [...p.form.elements] : null;
    let u = null;
    for (const e of texts) if ((e.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING) && (!scope || scope.includes(e))) u = e;
    if (!u) u = texts.find(hint) || null;
    const key = (u ? u.value : '') + '\\n' + p.value;
    if (key === last) return;
    last = key;
    out(N + JSON.stringify({ o: location.origin, u: u ? u.value : '', p: p.value }));
  };
  document.addEventListener('submit', grab, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') grab(); }, true);
  document.addEventListener('click', (e) => {
    const b = e.target && e.target.closest && e.target.closest('button, input[type=submit i], input[type=button i], input[type=image i], a, [role=button]');
    if (b) grab();
  }, true);
})()`;
}

const HAS_LOGIN_FORM = `(() => [...document.querySelectorAll('input[type=password i]')].some((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }))()`;

// 페이지가 열릴 때: 입력 잡기 스크립트를 넣고, 저장된 로그인이 있으면 채운다.
async function prepareWebFrames(contents, nonce) {
  const cap = webCaptureScript(nonce);
  for (const f of webFrames(contents)) {
    if (!originOf(f.url)) continue;
    try { await f.executeJavaScript(cap); } catch { /* ignore */ }
  }
  await fillWebLogin(contents, { manual: false });
}

// 자동: 프레임마다 그 사이트(origin)에 저장된 로그인을 넣는다. 수동(열쇠 단추): 이미 채워진 칸도 다시 넣는다.
async function fillWebLogin(contents, { manual }) {
  let filled = 0;
  for (const f of webFrames(contents)) {
    const origin = originOf(f.url);
    if (!origin) continue;
    const saved = store.webLoginsFor(origin)[0];
    if (!saved) continue;
    try {
      const r = await f.executeJavaScript(webFillScript(saved.username, saved.password, manual));
      if (r === 'filled' || r === 'user') { filled++; store.touchWebLogin(saved.id); }
    } catch { /* ignore */ }
  }
  return filled;
}

// 페이지 안 스크립트가 잡은 로그인. 로그인 화면이 사라지면(성공으로 보고) 저장할지 묻는다.
function onCapturedLogin(contents, frame, json) {
  const info = webTabs.get(contents.id);
  if (!info || store.data.settings.webSavePasswords === false) return;
  let d;
  try { d = JSON.parse(json); } catch { return; }
  const origin = originOf(frame && frame.url ? frame.url : contents.getURL());
  if (!origin || d.o !== origin || typeof d.p !== 'string' || !d.p) return;
  const state = store.webLoginState(origin, String(d.u || ''), d.p);
  if (state === 'never' || state === 'same') return;
  info.pendingCapture = { origin, username: String(d.u || '').slice(0, 256), password: d.p.slice(0, 1024), at: Date.now(), checks: 0 };
  setTimeout(() => checkPendingCapture(contents), 2500);
}

async function checkPendingCapture(contents) {
  if (!contents || contents.isDestroyed()) return;
  const info = webTabs.get(contents.id);
  const pc = info && info.pendingCapture;
  if (!pc || pc.busy) return;
  if (Date.now() - pc.at > 60000) { info.pendingCapture = null; return; }
  pc.busy = true;
  let stillLogin = false;
  for (const f of webFrames(contents)) {
    if (originOf(f.url) !== pc.origin) continue;
    try { if (await f.executeJavaScript(HAS_LOGIN_FORM)) stillLogin = true; } catch { /* ignore */ }
  }
  pc.busy = false;
  if (info.pendingCapture !== pc) return;
  if (!stillLogin) {
    info.pendingCapture = null;
    offerWebSave(contents, info, pc.origin, pc.username, pc.password);
    return;
  }
  // 로그인 화면이 그대로면(실패했거나 아직 넘어가는 중) 몇 번 더 보고 그만둔다.
  pc.checks++;
  if (pc.checks < 4) setTimeout(() => checkPendingCapture(contents), 2000);
  else info.pendingCapture = null;
}

function offerWebSave(contents, info, origin, username, password) {
  if (store.data.settings.webSavePasswords === false || !store.encryptionAvailable()) return;
  const state = store.webLoginState(origin, username, password);
  if (state === 'never' || state === 'same') return;
  const reqId = ++webSaveSeq;
  const timer = setTimeout(() => pendingSaves.delete(reqId), 10 * 60 * 1000);
  pendingSaves.set(reqId, { origin, username, password, timer });
  send('web:savePrompt', { reqId, tabId: info.tabId, origin, username, update: state === 'update' });
}

let xferSeq = 0;
async function runTransfer(connId, direction, sources, target) {
  const xferId = `x${++xferSeq}`;
  const token = { cancelled: false };
  transfers.set(xferId, token);
  const label = sources.length === 1 ? path.basename(sources[0]) : tf`${sources.length}개 항목`;
  send('xfer:progress', { xferId, direction, label, done: 0, total: 0, state: 'running' });
  try {
    const f = await conns.getFiles(connId);
    const onProgress = (p) => send('xfer:progress', { xferId, label, ...p, state: 'running' });
    const res = direction === 'up'
      ? await f.upload(sources, target, onProgress, token)
      : await f.download(sources, target, onProgress, token);
    send('xfer:progress', { xferId, direction, label, done: res.bytes, total: res.bytes, state: 'done', target });
    return res;
  } catch (err) {
    send('xfer:progress', { xferId, direction, label, state: token.cancelled ? 'cancelled' : 'error', error: err.message });
    throw err;
  } finally {
    transfers.delete(xferId);
  }
}

function defaultLogDir() {
  return path.join(app.getPath('documents'), 'IndieTerm', 'logs');
}

// ---------------- Claude 연결 (로컬 MCP 서버) ----------------
const mcpPending = new Map();
let mcpSeq = 0;

// renderer에 일을 맡기고 답을 기다린다. 승인 창은 사용자가 답할 때까지 기다리므로 넉넉히 둔다.
function mcpAsk(op, params) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) { resolve({ error: 'IndieTerm window is not open.' }); return; }
    const reqId = ++mcpSeq;
    const timer = setTimeout(() => { mcpPending.delete(reqId); resolve({ error: 'IndieTerm did not answer in time.' }); }, 5 * 60 * 1000);
    mcpPending.set(reqId, { resolve, timer });
    if (['open', 'run', 'key'].includes(op) && !win.isFocused()) {
      try { win.flashFrame(true); win.once('focus', () => { if (!win.isDestroyed()) win.flashFrame(false); }); } catch { /* 무시 */ }
    }
    send('mcp:req', { reqId, op, params });
  });
}

function mcpBridgePath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'mcp', 'indieterm-mcp.ps1')
    : path.join(__dirname, '..', '..', 'resources', 'mcp', 'indieterm-mcp.ps1');
}

function mcpClientEntry() {
  return { command: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', mcpBridgePath()] };
}

// Claude 데스크톱 앱 설정 파일 후보: 일반 설치(%APPDATA%\Claude)와 스토어(MSIX) 설치
function claudeDesktopConfigs() {
  const out = [path.join(app.getPath('appData'), 'Claude', 'claude_desktop_config.json')];
  const local = process.env.LOCALAPPDATA;
  if (local) {
    try {
      for (const d of fs.readdirSync(path.join(local, 'Packages'))) {
        if (/^Claude_/i.test(d)) out.push(path.join(local, 'Packages', d, 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json'));
      }
    } catch { /* 없음 */ }
  }
  return out;
}

function mcpInfo() {
  const entry = mcpClientEntry();
  const q = (a) => (/\s/.test(a) ? `"${a}"` : a);
  return {
    ...(mcp ? mcp.state() : { running: false }),
    enabled: !!store.data.settings.mcpEnabled,
    bridge: entry.args[entry.args.length - 1],
    bridgeExists: fs.existsSync(mcpBridgePath()),
    desktopJson: JSON.stringify({ mcpServers: { indieterm: entry } }, null, 2),
    codeCommand: `claude mcp add indieterm --scope user -- ${[entry.command, ...entry.args].map(q).join(' ')}`,
  };
}

// 사용자가 설정 창에서 단추를 눌렀을 때만 Claude 데스크톱 앱 설정에 IndieTerm을 넣는다 (먼저 백업).
function addToClaudeDesktop() {
  const files = claudeDesktopConfigs();
  let targets = files.filter((f) => fs.existsSync(f) || fs.existsSync(path.dirname(f)));
  if (!targets.length) targets = [files[0]];
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const done = [];
  for (const f of targets) {
    let cfg = {};
    let backup = '';
    if (fs.existsSync(f)) {
      const raw = fs.readFileSync(f, 'utf8').replace(/^\ufeff/, '');
      if (raw.trim()) {
        try { cfg = JSON.parse(raw); } catch { throw new Error(tf`Claude 설정 파일을 읽을 수 없어 바꾸지 않았습니다: ${f}`); }
      }
      backup = `${f}.indieterm-backup-${stamp}`;
      fs.copyFileSync(f, backup);
    } else {
      fs.mkdirSync(path.dirname(f), { recursive: true });
    }
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) cfg = {};
    if (!cfg.mcpServers || typeof cfg.mcpServers !== 'object') cfg.mcpServers = {};
    cfg.mcpServers.indieterm = mcpClientEntry();
    fs.writeFileSync(f, JSON.stringify(cfg, null, 2), 'utf8');
    done.push({ file: f, backup });
  }
  return done;
}

async function syncMcp() {
  if (!mcp) {
    mcp = new McpServer({
      dir: app.getPath('userData'), version: app.getVersion(), store, ask: mcpAsk,
      onState: () => send('mcp:state', mcpInfo()),
    });
  }
  if (store.data.settings.mcpEnabled) {
    try { await mcp.start(); } catch (e) { send('mcp:state', { ...mcpInfo(), error: e.message }); throw e; }
  } else {
    mcp.stop();
  }
}

app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  store = new Store();
  i18n.setLang(resolveLanguage(store.data.settings.language));
  conns = new ConnectionManager(store, send);
  conns.defaultLogDir = defaultLogDir;
  dhcpServer.on('event', (ev) => send('dhcp:event', ev));
  pinger.on('result', (ev) => send('ping:result', ev));
  captures.on('packets', (ev) => send('capture:packets', ev));
  captures.on('state', (ev) => send('capture:state', ev));
  updater = new Updater({ repo: UPDATE_REPO, store, send, getWindow: () => win });
  registerIpc();
  setupWebHandlers();
  createWindow();
  if (store.data.settings.mcpEnabled) syncMcp().catch(() => { /* 설정 창에서 오류를 보여 줌 */ });
  // 설치된 프로그램이면 시작하고 조금 뒤, 그다음 6시간마다 새 버전을 확인한다.
  const autoCheck = () => { if (store.data.settings.autoUpdate !== false && (app.isPackaged || process.env.INDIETERM_UPDATE_API)) updater.check(false); };
  setTimeout(autoCheck, 8000);
  setInterval(autoCheck, 6 * 3600 * 1000);
});

app.on('will-quit', () => { if (updater) updater.onQuit(); if (mcp) mcp.stop(); });

app.on('window-all-closed', () => {
  if (conns) conns.closeAll();
  dhcpServer.stop();
  pinger.stopAll();
  captures.stopAll();
  app.quit();
});
