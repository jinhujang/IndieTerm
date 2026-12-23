'use strict';
const { tx, tf } = require('../i18n');
// 세션·그룹·자격증명·설정을 JSON 파일로 저장한다.
// 비밀번호와 키 암호는 Electron safeStorage(Windows에서는 DPAPI)로 암호화해 저장한다.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');

const DEFAULT_SETTINGS = {
  fontSize: 14,
  fontFamily: "Consolas, 'D2Coding', 'Cascadia Mono', 'Malgun Gothic', monospace",
  scrollback: 10000,
  cursorBlink: true,
  copyOnSelect: true,
  rightClick: 'paste', // 'paste' | 'menu'
  ctrlVPaste: true,
  pasteConfirm: false, // 여러 줄 붙여넣기 전에 확인
  pasteLineDelay: 20, // 여러 줄 붙여넣기 때 줄 사이 간격(ms), 0이면 한꺼번에
  sessionLog: true, // SSH·텔넷 작업 기록을 txt로 저장
  sessionLogDir: '', // 비어 있으면 문서\IndieTerm\logs
  saveQuickHistory: true, // 빠른 연결 기록을 세션 목록에 저장
  autoOpenSftp: true,
  webSavePasswords: true, // 웹 탭: 로그인 저장 제안과 자동 입력 (Chrome처럼)
  language: 'auto', // 'auto' | 'ko' | 'en' (auto: 설치할 때 고른 언어, 없으면 Windows 언어)
  autoUpdate: true, // 실행할 때 GitHub 릴리스에서 새 버전 확인
  mcpEnabled: false, // Claude 연결(로컬 MCP 서버). 기본은 꺼짐
  mcpAllowedSessions: [], // Claude 요청을 묻지 않고 허용할 세션 id (위험 명령은 계속 물음)
  updateLastCheck: 0,
  updateSkip: '', // '이 버전 건너뛰기'로 고른 버전
  sidebarWidth: 280,
  windowBounds: null,
  maximized: false,
};

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

const PROTOCOLS = ['ssh', 'telnet', 'rdp', 'http', 'https', 'ftp', 'ftps', 'serial'];
const DEFAULT_PORTS = { ssh: 22, telnet: 23, rdp: 3389, http: 80, https: 443, ftp: 21, ftps: 21, serial: 0 };
const BAUD_RATES = [300, 1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 115200, 230400, 460800, 921600];

// 프로토콜별 추가 옵션만 골라서 정리한다.
function cleanOptions(protocol, o) {
  o = o || {};
  if (protocol === 'http' || protocol === 'https') {
    let p = String(o.path || '').trim();
    if (p && !p.startsWith('/')) p = '/' + p;
    return { path: p, openMode: o.openMode === 'external' ? 'external' : 'tab', ignoreCert: !!o.ignoreCert };
  }
  if (protocol === 'rdp') {
    const n = (v, d) => { const x = parseInt(v, 10); return Number.isFinite(x) && x > 0 ? x : d; };
    return {
      // 1.4.5부터 기본은 타이틀 바 없는 전체 화면. 예전 세션(windowMode 없음)도 전체 화면으로 연다.
      windowMode: o.windowMode === 'window' ? 'window' : 'full',
      fullscreen: o.windowMode !== 'window',
      width: n(o.width, 1600), height: n(o.height, 900),
      multimon: !!o.multimon, admin: !!o.admin,
      redirectClipboard: o.redirectClipboard !== false, redirectDrives: !!o.redirectDrives, // 클립보드 공유는 기본으로 켬
    };
  }
  if (protocol === 'serial') {
    const baud = parseInt(o.baudRate, 10);
    const pick = (v, list, d) => (list.includes(v) ? v : d);
    return {
      baudRate: Number.isFinite(baud) && baud >= 50 && baud <= 4000000 ? baud : 9600,
      dataBits: pick(Number(o.dataBits), [5, 6, 7, 8], 8),
      parity: pick(String(o.parity || 'none'), ['none', 'even', 'odd', 'mark', 'space'], 'none'),
      stopBits: pick(Number(o.stopBits), [1, 1.5, 2], 1),
      flowControl: pick(String(o.flowControl || 'none'), ['none', 'rtscts', 'xonxoff'], 'none'),
      newline: pick(String(o.newline || 'cr'), ['cr', 'crlf', 'lf'], 'cr'),
      localEcho: !!o.localEcho,
    };
  }
  if (protocol === 'ftp' || protocol === 'ftps') {
    return { path: String(o.path || '').trim(), ignoreCert: !!o.ignoreCert, implicit: protocol === 'ftps' && !!o.implicit };
  }
  return {};
}

// 'com3', '\\\\.\\COM10' → 'COM3', 'COM10'. 리눅스(/dev/ttyUSB0)는 그대로.
function normSerialPort(v) {
  let p = String(v || '').trim().replace(/^\\\\\.\\/, '');
  if (/^com\d+$/i.test(p)) p = p.toUpperCase();
  return p;
}

function cleanServer(s) {
  const protocol = PROTOCOLS.includes(s.protocol) ? s.protocol : 'ssh';
  return {
    name: String(s.name || s.host).trim(),
    groupId: s.groupId || '',
    protocol,
    host: protocol === 'serial' ? normSerialPort(s.host) : String(s.host).trim(),
    port: protocol === 'serial' ? 0 : (Number(s.port) || DEFAULT_PORTS[protocol]),
    credentialId: s.credentialId || '',
    username: String(s.username || '').trim(),
    note: String(s.note || ''),
    options: cleanOptions(protocol, s.options),
  };
}

class Store {
  constructor(dir) {
    this.dir = dir || app.getPath('userData');
    this.file = path.join(this.dir, 'indieterm-data.json');
    this.data = this._load();
  }

  _empty() {
    return { version: 1, groups: [], servers: [], credentials: [], knownHosts: {}, webLogins: [], webNever: [], settings: { ...DEFAULT_SETTINGS } };
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const d = this._empty();
      Object.assign(d, raw);
      d.settings = { ...DEFAULT_SETTINGS, ...(raw.settings || {}) };
      d.groups = Array.isArray(d.groups) ? d.groups : [];
      d.servers = Array.isArray(d.servers) ? d.servers : [];
      d.credentials = Array.isArray(d.credentials) ? d.credentials : [];
      d.knownHosts = d.knownHosts || {};
      d.webLogins = Array.isArray(d.webLogins) ? d.webLogins : [];
      d.webNever = Array.isArray(d.webNever) ? d.webNever : [];
      return d;
    } catch (e) {
      return this._empty();
    }
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  // ---------- 암호화 ----------
  encryptionAvailable() {
    try { return safeStorage.isEncryptionAvailable(); } catch { return false; }
  }

  encrypt(text) {
    if (text == null || text === '') return '';
    if (this.encryptionAvailable()) {
      return 'enc:' + safeStorage.encryptString(String(text)).toString('base64');
    }
    // 암호화를 쓸 수 없는 환경(일부 리눅스)에서는 난독화만 한다.
    return 'b64:' + Buffer.from(String(text), 'utf8').toString('base64');
  }

  decrypt(value) {
    if (!value) return '';
    try {
      if (value.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'));
      if (value.startsWith('b64:')) return Buffer.from(value.slice(4), 'base64').toString('utf8');
    } catch (e) {
      return '';
    }
    return '';
  }

  // ---------- 화면에 넘기는 값 (비밀번호는 빼고) ----------
  publicCredential(c) {
    return {
      id: c.id,
      name: c.name,
      username: c.username || '',
      hasPassword: !!c.password,
      keyPath: c.keyPath || '',
      hasPassphrase: !!c.passphrase,
    };
  }

  snapshot() {
    return {
      groups: this.data.groups,
      // 세션에만 저장된 비밀번호(secret)는 화면에 넘기지 않고 있다는 표시만 한다.
      servers: this.data.servers.map(({ secret, ...rest }) => ({ ...rest, hasPassword: !!secret })),
      credentials: this.data.credentials.map((c) => this.publicCredential(c)),
      settings: this.data.settings,
      encryption: this.encryptionAvailable(),
    };
  }

  // ---------- 그룹 (그룹 안에 그룹을 둘 수 있음: parentId) ----------
  _cleanGroupName(name) {
    const n = String(name || '').trim();
    if (!n) throw new Error(tx('그룹 이름을 입력하세요.'));
    if (n.includes('/')) throw new Error(tx("그룹 이름에는 '/'를 쓸 수 없습니다. ('/'는 CSV에서 상위/하위 그룹을 나누는 데 씁니다.)"));
    return n;
  }

  _validParent(id, parentId) {
    if (!parentId) return '';
    if (!this.data.groups.some((g) => g.id === parentId)) return '';
    // 자기 자신이나 자기 하위 그룹 안으로는 옮길 수 없다.
    let cur = parentId;
    const seen = new Set();
    while (cur && !seen.has(cur)) {
      if (cur === id) throw new Error(tx('그룹을 자기 자신이나 그 하위 그룹 안으로 옮길 수 없습니다.'));
      seen.add(cur);
      const g = this.data.groups.find((x) => x.id === cur);
      cur = g ? g.parentId || '' : '';
    }
    return parentId;
  }

  saveGroup(g) {
    if (!g) throw new Error(tx('잘못된 값입니다.'));
    if (g.id) {
      const cur = this.data.groups.find((x) => x.id === g.id);
      if (!cur) throw new Error(tx('그룹을 찾을 수 없습니다.'));
      if ('name' in g) cur.name = this._cleanGroupName(g.name);
      if ('collapsed' in g) cur.collapsed = !!g.collapsed;
      if ('parentId' in g) cur.parentId = this._validParent(cur.id, g.parentId);
      this.save();
      return cur;
    }
    const created = { id: newId('grp'), name: this._cleanGroupName(g.name), collapsed: false, parentId: this._validParent(null, g.parentId) };
    this.data.groups.push(created);
    this.save();
    return created;
  }

  childGroups(parentId) {
    return this.data.groups.filter((g) => (g.parentId || '') === (parentId || ''));
  }

  // 그룹과 모든 하위 그룹의 id
  subtreeIds(id) {
    const out = [id];
    for (let i = 0; i < out.length; i++) for (const c of this.childGroups(out[i])) if (!out.includes(c.id)) out.push(c.id);
    return out;
  }

  groupPath(id) {
    const names = [];
    const seen = new Set();
    let cur = id;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const g = this.data.groups.find((x) => x.id === cur);
      if (!g) break;
      names.unshift(g.name);
      cur = g.parentId || '';
    }
    return names.join('/');
  }

  // '본사/서버실/랙1' 같은 경로를 받아 없는 그룹은 만들고 마지막 그룹 id를 돌려준다.
  ensureGroupPath(pathStr) {
    const parts = String(pathStr || '').split('/').map((x) => x.trim()).filter(Boolean);
    let parent = '';
    let changed = false;
    for (const name of parts) {
      let g = this.data.groups.find((x) => x.name === name && (x.parentId || '') === parent);
      if (!g) { g = { id: newId('grp'), name, collapsed: false, parentId: parent }; this.data.groups.push(g); changed = true; }
      parent = g.id;
    }
    if (changed) this.save();
    return parent;
  }

  // 그룹을 지우면 하위 그룹과 그 안의 세션도 모두 지운다.
  groupDeleteCount(id) {
    const ids = new Set(this.subtreeIds(id));
    return {
      groups: Math.max(0, ids.size - 1),
      servers: this.data.servers.filter((s) => ids.has(s.groupId || '')).length,
    };
  }

  deleteGroup(id) {
    if (!this.data.groups.some((x) => x.id === id)) return { groups: 0, servers: 0 };
    const ids = new Set(this.subtreeIds(id));
    const before = { g: this.data.groups.length, s: this.data.servers.length };
    this.data.groups = this.data.groups.filter((x) => !ids.has(x.id));
    this.data.servers = this.data.servers.filter((s) => !ids.has(s.groupId || ''));
    this._pruneMcpAllowed();
    this.save();
    return { groups: before.g - this.data.groups.length, servers: before.s - this.data.servers.length };
  }

  reorderGroups(ids) {
    const map = new Map(this.data.groups.map((g) => [g.id, g]));
    const out = ids.map((id) => map.get(id)).filter(Boolean);
    for (const g of this.data.groups) if (!out.includes(g)) out.push(g);
    this.data.groups = out;
    this.save();
  }

  // 그룹을 다른 그룹 안(또는 맨 위)으로 옮긴다. beforeId가 있으면 그 그룹 앞에 둔다.
  moveGroup(id, parentId, beforeId) {
    const idx = this.data.groups.findIndex((x) => x.id === id);
    if (idx < 0) return;
    const g = this.data.groups[idx];
    g.parentId = this._validParent(id, parentId || '');
    if (beforeId && beforeId !== id) {
      this.data.groups.splice(idx, 1);
      const bi = this.data.groups.findIndex((x) => x.id === beforeId);
      if (bi >= 0) this.data.groups.splice(bi, 0, g); else this.data.groups.push(g);
    }
    this.save();
  }

  // 여러 세션의 계정 세트를 한 번에 바꾼다.
  setCredentialFor(serverIds, credentialId) {
    if (credentialId && !this.data.credentials.some((c) => c.id === credentialId)) throw new Error(tx('계정 세트를 찾을 수 없습니다.'));
    const ids = new Set(serverIds || []);
    let n = 0;
    for (const s of this.data.servers) if (ids.has(s.id)) { s.credentialId = credentialId || ''; n++; }
    this.save();
    return n;
  }

  // ---------- 서버 ----------
  saveServer(s) {
    if (!s || !String(s.host || '').trim()) throw new Error(tx('호스트(IP 또는 이름)를 입력하세요.'));
    const clean = cleanServer(s);
    if (s.id) {
      const cur = this.data.servers.find((x) => x.id === s.id);
      if (!cur) throw new Error(tx('서버를 찾을 수 없습니다.'));
      Object.assign(cur, clean);
      if (s.clearPassword) delete cur.secret;
      this.save();
      return cur;
    }
    const created = { id: newId('srv'), ...clean };
    if (s.password) created.secret = this.encrypt(s.password);
    this.data.servers.push(created);
    this.save();
    return created;
  }

  // 빠른 연결로 접속한 기록을 '빠른 연결 기록' 그룹에 세션으로 남긴다.
  // 같은 종류·주소·포트·사용자의 세션이 이미 있으면 새로 만들지 않는다.
  addQuickHistory(q) {
    if (!q || !String(q.host || '').trim()) return null;
    const protocol = PROTOCOLS.includes(q.protocol) ? q.protocol : 'ssh';
    const host = String(q.host).trim();
    const port = Number(q.port) || DEFAULT_PORTS[protocol];
    const username = String(q.username || '').trim();
    const same = (x) => x.protocol === protocol && x.host.toLowerCase() === host.toLowerCase() && Number(x.port) === port && (x.username || '') === username;
    let srv = this.data.servers.find(same);
    if (!srv && !username) srv = this.data.servers.find((x) => x.protocol === protocol && x.host.toLowerCase() === host.toLowerCase() && Number(x.port) === port);
    const now = new Date().toISOString();
    if (srv) {
      if (q.credentialId && !srv.credentialId && this.data.credentials.some((c) => c.id === q.credentialId)) srv.credentialId = q.credentialId;
      srv.lastUsed = now;
      this.save();
      return { server: srv, created: false };
    }
    const GROUP = tx('빠른 연결 기록');
    let g = this.data.groups.find((x) => [GROUP, '빠른 연결 기록', 'Quick connect history'].includes(x.name) && !x.parentId);
    if (!g) { g = { id: newId('grp'), name: GROUP, collapsed: false, parentId: '' }; this.data.groups.push(g); }
    const def = DEFAULT_PORTS[protocol] === port;
    const created = {
      id: newId('srv'),
      ...cleanServer({
        name: `${username ? username + '@' : ''}${host}${def ? '' : ':' + port}`,
        groupId: g.id, protocol, host, port, username,
        credentialId: q.credentialId && this.data.credentials.some((c) => c.id === q.credentialId) ? q.credentialId : '',
        note: tf`빠른 연결 ${now.slice(0, 10)}`,
        options: q.options,
      }),
      lastUsed: now,
    };
    this.data.servers.push(created);
    // 기록 그룹은 최근 100개까지만 둔다.
    const hist = this.data.servers.filter((x) => x.groupId === g.id).sort((a, b) => String(b.lastUsed || '').localeCompare(String(a.lastUsed || '')));
    if (hist.length > 100) {
      const drop = new Set(hist.slice(100).map((x) => x.id));
      this.data.servers = this.data.servers.filter((x) => !drop.has(x.id));
    }
    this.save();
    return { server: created, created: true };
  }

  moveServer(id, groupId, beforeId) {
    const idx = this.data.servers.findIndex((x) => x.id === id);
    if (idx < 0) return;
    const [s] = this.data.servers.splice(idx, 1);
    s.groupId = groupId || '';
    const bi = beforeId ? this.data.servers.findIndex((x) => x.id === beforeId) : -1;
    if (bi >= 0) this.data.servers.splice(bi, 0, s);
    else this.data.servers.push(s);
    this.save();
  }

  deleteServer(id) {
    this.data.servers = this.data.servers.filter((s) => s.id !== id);
    this._pruneMcpAllowed();
    this.save();
  }

  // 지운 세션은 Claude '항상 허용' 목록에서도 뺀다.
  _pruneMcpAllowed() {
    const list = this.data.settings.mcpAllowedSessions;
    if (!Array.isArray(list) || !list.length) return;
    const ids = new Set(this.data.servers.map((s) => s.id));
    this.data.settings.mcpAllowedSessions = list.filter((id) => ids.has(id));
  }

  // 계정 세트 없이 이 세션에만 둔 비밀번호 (CSV 가져오기에서 계정 세트 이름이 빈 줄)
  serverPassword(id) {
    const s = this.data.servers.find((x) => x.id === id);
    return s && s.secret ? this.decrypt(s.secret) : '';
  }

  clearServerPassword(id) {
    const s = this.data.servers.find((x) => x.id === id);
    if (s && s.secret) { delete s.secret; this.save(); }
  }

  deleteCredentials(ids) {
    const set = new Set(ids || []);
    const before = this.data.credentials.length;
    this.data.credentials = this.data.credentials.filter((c) => !set.has(c.id));
    for (const s of this.data.servers) if (set.has(s.credentialId)) s.credentialId = '';
    this.save();
    return before - this.data.credentials.length;
  }

  deleteServers(ids) {
    const set = new Set(ids || []);
    const before = this.data.servers.length;
    this.data.servers = this.data.servers.filter((s) => !set.has(s.id));
    this._pruneMcpAllowed();
    this.save();
    return before - this.data.servers.length;
  }

  // 여러 세션을 한 그룹으로 옮긴다 (목록 순서는 유지).
  moveServers(ids, groupId) {
    const gid = groupId && this.data.groups.some((g) => g.id === groupId) ? groupId : '';
    const set = new Set(ids || []);
    let n = 0;
    for (const s of this.data.servers) if (set.has(s.id)) { s.groupId = gid; n++; }
    this.save();
    return n;
  }

  // 가져오기 때 같은 세션인지 가리는 열쇠: 그룹·종류·주소·포트·사용자명이 같으면 같은 세션
  sessionKey(s) {
    let user = String(s.username || '').trim();
    if (!user && s.credentialId) {
      const c = this.data.credentials.find((x) => x.id === s.credentialId);
      if (c) user = c.username || '';
    }
    const protocol = PROTOCOLS.includes(s.protocol) ? s.protocol : 'ssh';
    const port = Number(s.port) || DEFAULT_PORTS[protocol];
    return [s.groupId || '', protocol, String(s.host || '').trim().toLowerCase(), port, user.toLowerCase()].join('|');
  }

  sessionKeys() {
    // 사용자명까지 같은 열쇠와, 사용자명을 뺀 열쇠(그룹·종류·주소·포트)를 함께 담는다.
    // 가져오는 줄에 사용자명이 없으면 사용자명을 뺀 열쇠로 비교한다.
    const keys = new Set();
    for (const s of this.data.servers) {
      const k = this.sessionKey(s);
      keys.add(k);
      keys.add(k.slice(0, k.lastIndexOf('|')) + '|*');
    }
    return {
      has: (k) => keys.has(k) || (k.endsWith('|') && keys.has(k.slice(0, -1) + '|*')),
      add: (k) => { keys.add(k); keys.add(k.slice(0, k.lastIndexOf('|')) + '|*'); },
    };
  }

  getServer(id) {
    return this.data.servers.find((s) => s.id === id) || null;
  }

  // ---------- 자격증명 (사용자명/비밀번호) ----------
  saveCredential(c) {
    if (!c) throw new Error(tx('잘못된 값입니다.'));
    const username = String(c.username || '').trim();
    if (!username) throw new Error(tx('ID(사용자명)를 입력하세요.'));
    let cur = c.id ? this.data.credentials.find((x) => x.id === c.id) : null;
    if (c.id && !cur) throw new Error(tx('계정 세트를 찾을 수 없습니다.'));
    if (!cur) {
      cur = { id: newId('cred'), name: '', username: '', password: '', keyPath: '', passphrase: '' };
      this.data.credentials.push(cur);
    }
    cur.name = String(c.name || '').trim() || username;
    cur.username = username;
    cur.keyPath = String(c.keyPath || '').trim();
    // undefined 이면 기존 값을 유지한다. 빈 문자열이면 지운다.
    if (c.password !== undefined) cur.password = this.encrypt(c.password);
    if (c.passphrase !== undefined) cur.passphrase = this.encrypt(c.passphrase);
    this.save();
    return this.publicCredential(cur);
  }

  deleteCredential(id) {
    this.data.credentials = this.data.credentials.filter((c) => c.id !== id);
    for (const s of this.data.servers) if (s.credentialId === id) s.credentialId = '';
    this.save();
  }

  // 메인 프로세스 안에서만 쓰는 함수 (비밀번호 평문 반환)
  resolveCredential(id) {
    const c = this.data.credentials.find((x) => x.id === id);
    if (!c) return null;
    return {
      username: c.username,
      password: this.decrypt(c.password),
      keyPath: c.keyPath,
      passphrase: this.decrypt(c.passphrase),
    };
  }

  // ---------- 웹 로그인 저장 (Chrome처럼, 비밀번호는 Windows 계정 암호화) ----------
  webLoginsFor(origin) {
    return this.data.webLogins
      .filter((w) => w.origin === origin)
      .sort((a, b) => (b.usedAt || b.updatedAt || 0) - (a.usedAt || a.updatedAt || 0))
      .map((w) => ({ id: w.id, username: w.username || '', password: this.decrypt(w.password) }));
  }

  webLoginState(origin, username, password) {
    if (this.data.webNever.includes(origin)) return 'never';
    const cur = this.data.webLogins.find((w) => w.origin === origin && (w.username || '') === (username || ''));
    if (!cur) return 'new';
    return this.decrypt(cur.password) === password ? 'same' : 'update';
  }

  saveWebLogin(origin, username, password) {
    if (!this.encryptionAvailable()) throw new Error(tx('이 PC에서는 Windows 계정 암호화를 쓸 수 없어 로그인을 저장하지 않았습니다.'));
    const now = Date.now();
    let cur = this.data.webLogins.find((w) => w.origin === origin && (w.username || '') === (username || ''));
    if (!cur) {
      cur = { id: newId('web'), origin, username: username || '', createdAt: now };
      this.data.webLogins.push(cur);
    }
    cur.password = this.encrypt(password);
    cur.updatedAt = now;
    cur.usedAt = now;
    this.save();
    return cur.id;
  }

  touchWebLogin(id) {
    const cur = this.data.webLogins.find((w) => w.id === id);
    if (cur) { cur.usedAt = Date.now(); this.save(); }
  }

  listWebLogins() {
    return {
      logins: this.data.webLogins
        .map((w) => ({ id: w.id, origin: w.origin, username: w.username || '', updatedAt: w.updatedAt || 0 }))
        .sort((a, b) => a.origin.localeCompare(b.origin) || a.username.localeCompare(b.username)),
      never: [...this.data.webNever].sort(),
    };
  }

  deleteWebLogin(id) {
    this.data.webLogins = this.data.webLogins.filter((w) => w.id !== id);
    this.save();
  }

  addWebNever(origin) {
    if (!this.data.webNever.includes(origin)) this.data.webNever.push(origin);
    this.save();
  }

  removeWebNever(origin) {
    this.data.webNever = this.data.webNever.filter((o) => o !== origin);
    this.save();
  }

  // ---------- 호스트 키 ----------
  getHostKey(host, port) {
    return this.data.knownHosts[`${host}:${port}`] || null;
  }

  setHostKey(host, port, info) {
    this.data.knownHosts[`${host}:${port}`] = info;
    this.save();
  }

  // ---------- 설정 ----------
  saveSettings(partial) {
    const allowed = Object.keys(DEFAULT_SETTINGS);
    for (const k of Object.keys(partial || {})) {
      if (allowed.includes(k)) this.data.settings[k] = partial[k];
    }
    const al = this.data.settings.mcpAllowedSessions;
    this.data.settings.mcpAllowedSessions = Array.isArray(al) ? [...new Set(al.filter((x) => typeof x === 'string'))] : [];
    this._pruneMcpAllowed();
    this.save();
    return this.data.settings;
  }

  // ---------- 내보내기/가져오기 (비밀번호 제외) ----------
  exportSessions() {
    return {
      app: 'IndieTerm',
      version: 1,
      exportedAt: new Date().toISOString(),
      groups: this.data.groups,
      servers: this.data.servers.map((s) => {
        // 계정 세트는 빼고, 세트의 사용자명만 남긴다 (비밀번호는 넣지 않음).
        let username = s.username || '';
        if (!username && s.credentialId) {
          const c = this.data.credentials.find((x) => x.id === s.credentialId);
          if (c) username = c.username || '';
        }
        return { ...s, username, credentialId: '' };
      }),
    };
  }

  importSessions(obj) {
    if (!obj || !Array.isArray(obj.servers)) throw new Error(tx('IndieTerm 세션 파일이 아닙니다.'));
    const groupMap = new Map();
    const src = (obj.groups || []).filter((g) => g && g.id);
    const byId = new Map(src.map((g) => [g.id, g]));
    // 상위 그룹부터 차례로 만든다 (같은 이름·같은 상위면 기존 그룹을 씀).
    const resolve = (g, depth = 0) => {
      if (groupMap.has(g.id)) return groupMap.get(g.id);
      const parentSrc = g.parentId && depth < 50 ? byId.get(g.parentId) : null;
      const parent = parentSrc ? resolve(parentSrc, depth + 1) : '';
      const name = String(g.name || tx('가져온 그룹')).replace(/\//g, '-').trim() || tx('가져온 그룹');
      let existing = this.data.groups.find((x) => x.name === name && (x.parentId || '') === parent);
      if (!existing) {
        existing = { id: newId('grp'), name, collapsed: false, parentId: parent };
        this.data.groups.push(existing);
      }
      groupMap.set(g.id, existing.id);
      return existing.id;
    };
    for (const g of src) resolve(g);
    let count = 0;
    let skipped = 0;
    const keys = this.sessionKeys();
    for (const s of obj.servers) {
      if (!s || !s.host) continue;
      const clean = cleanServer({ ...s, credentialId: '', groupId: groupMap.get(s.groupId) || '' });
      const key = this.sessionKey(clean);
      if (keys.has(key)) { skipped++; continue; }
      keys.add(key);
      this.data.servers.push({ id: newId('srv'), ...clean });
      count++;
    }
    this.save();
    return { count, skipped };
  }
}

module.exports = { Store, DEFAULT_SETTINGS, PROTOCOLS, DEFAULT_PORTS, BAUD_RATES };
