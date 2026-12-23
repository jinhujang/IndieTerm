'use strict';
const { tx, tf } = require('../i18n');
// 세션 목록 CSV 내보내기/가져오기
const { DEFAULT_PORTS, PROTOCOLS } = require('./store');

const COLUMNS = [
  'group', 'name', 'protocol', 'host', 'port', 'username', 'password', 'credential_set', 'note',
  'path', 'open_mode', 'ignore_cert', 'rdp_fullscreen', 'rdp_width', 'rdp_height', 'rdp_multimon', 'rdp_admin', 'ftps_implicit',
  'baud_rate', 'data_bits', 'parity', 'stop_bits', 'flow_control', 'rdp_clipboard',
];
// group 열은 '상위그룹/하위그룹' 처럼 /로 계층을 나눈다. credential_set 은 계정 세트 이름.

// 한글 머리글도 받는다
const ALIASES = {
  그룹: 'group', 이름: 'name', 세션: 'name', 프로토콜: 'protocol', 호스트: 'host', 주소: 'host', ip: 'host',
  포트: 'port', 사용자: 'username', 사용자명: 'username', 아이디: 'username', id: 'username', user: 'username',
  비밀번호: 'password', 암호: 'password', 메모: 'note', 설명: 'note', 경로: 'path',
  '계정 세트': 'credential_set', 계정세트: 'credential_set', 계정: 'credential_set', 속도: 'baud_rate', 'baud': 'baud_rate', 보드레이트: 'baud_rate',
  'com 포트': 'host', com포트: 'host',
};

function esc(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows) {
  return rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

// 엑셀이 저장한 CSV(한국어 Windows는 보통 CP949)도 읽는다.
function decode(buf) {
  let text = buf.toString('utf8');
  if (text.includes('\ufffd')) {
    try { text = new TextDecoder('euc-kr').decode(buf); } catch { /* 그대로 */ }
  }
  return text.replace(/^\ufeff/, '');
}

const yes = (v) => /^(1|y|yes|true|o|예|네)$/i.test(String(v || '').trim());

function exportCsv(store, includePasswords) {
  const rows = [COLUMNS];
  for (const s of store.data.servers) {
    const o = s.options || {};
    let username = s.username || '';
    let password = '';
    let setName = '';
    if (s.credentialId) {
      const c = store.resolveCredential(s.credentialId);
      const pub = store.data.credentials.find((x) => x.id === s.credentialId);
      if (pub) setName = pub.name || '';
      if (c) { username = c.username || username; if (includePasswords) password = c.password || ''; }
    }
    else if (includePasswords && s.secret) password = store.serverPassword(s.id);
    const ser = s.protocol === 'serial';
    rows.push([
      s.groupId ? store.groupPath(s.groupId) : '', s.name, s.protocol, s.host, ser ? '' : s.port, username, password, setName, s.note || '',
      o.path || '', o.openMode || '', o.ignoreCert ? 1 : '', s.protocol === 'rdp' ? (o.windowMode === 'window' ? 0 : 1) : '', s.protocol === 'rdp' ? o.width : '', s.protocol === 'rdp' ? o.height : '',
      o.multimon ? 1 : '', o.admin ? 1 : '', o.implicit ? 1 : '',
      ser ? o.baudRate : '', ser ? o.dataBits : '', ser ? o.parity : '', ser ? o.stopBits : '', ser ? o.flowControl : '',
      s.protocol === 'rdp' ? (o.redirectClipboard === false ? 0 : 1) : '',
    ]);
  }
  return '\ufeff' + toCsv(rows);
}

function importCsv(store, buf) {
  const rows = parseCsv(decode(buf));
  if (rows.length < 2) throw new Error(tx('CSV에 가져올 행이 없습니다.'));
  const head = rows[0].map((h) => {
    const k = h.trim().toLowerCase();
    return ALIASES[k] || ALIASES[h.trim()] || k;
  });
  if (!head.includes('host')) throw new Error(tx('CSV 첫 줄에 host(호스트) 열이 필요합니다.'));
  let count = 0;
  let credCount = 0;
  let skipped = 0;
  const keys = store.sessionKeys(); // 이미 있는 세션(같은 그룹·종류·주소·포트·사용자)은 건너뛴다
  for (const r of rows.slice(1)) {
    const v = {};
    head.forEach((h, i) => { v[h] = (r[i] || '').trim(); });
    if (!v.host) continue;
    let protocol = (v.protocol || 'ssh').toLowerCase();
    if (protocol === 'web') protocol = 'http';
    if (protocol === 'com' || protocol === 'console' || protocol === '시리얼') protocol = 'serial';
    if (!PROTOCOLS.includes(protocol)) protocol = 'ssh';
    const groupId = v.group ? store.ensureGroupPath(v.group) : '';
    const key = store.sessionKey({ groupId, protocol, host: v.host, port: Number(v.port) || DEFAULT_PORTS[protocol], username: v.username || '' });
    // 사용자명 없이 계정 세트 이름만 적힌 줄은 그 세트의 사용자명으로 비교한다.
    const named0 = !v.username && v.credential_set ? store.data.credentials.find((c) => c.name === v.credential_set) : null;
    const key2 = named0 ? store.sessionKey({ groupId, protocol, host: v.host, port: Number(v.port) || DEFAULT_PORTS[protocol], credentialId: named0.id }) : key;
    if (keys.has(key) || keys.has(key2)) { skipped++; continue; }
    keys.add(key); keys.add(key2);
    let credentialId = '';
    const named = v.credential_set ? store.data.credentials.find((c) => c.name === v.credential_set) : null;
    if (named && (!v.password || (store.resolveCredential(named.id) || {}).password === v.password)) {
      credentialId = named.id;
    } else if (v.credential_set && v.username && v.password) {
      // 계정 세트 이름이 적힌 줄만 세트를 만든다 (같은 이름·사용자·비밀번호 세트가 있으면 그것을 쓴다).
      const existing = store.data.credentials.find((c) => {
        if (c.name !== v.credential_set || c.username !== v.username) return false;
        const full = store.resolveCredential(c.id);
        return full && full.password === v.password;
      });
      if (existing) credentialId = existing.id;
      else {
        const c = store.saveCredential({ name: v.credential_set, username: v.username, password: v.password });
        credentialId = c.id;
        credCount++;
      }
    }
    // 계정 세트 이름이 비어 있으면 세트를 만들지 않고 비밀번호는 이 세션에만 둔다.
    const ownPassword = !credentialId && v.password ? v.password : '';
    store.saveServer({
      name: v.name || v.host, groupId, protocol, host: v.host,
      port: Number(v.port) || DEFAULT_PORTS[protocol], username: v.username || '', credentialId, password: ownPassword, note: v.note || '',
      options: {
        path: v.path, openMode: v.open_mode, ignoreCert: yes(v.ignore_cert),
        windowMode: String(v.rdp_fullscreen || '').trim() === '' || yes(v.rdp_fullscreen) ? 'full' : 'window', width: v.rdp_width, height: v.rdp_height,
        multimon: yes(v.rdp_multimon), admin: yes(v.rdp_admin), implicit: yes(v.ftps_implicit),
        baudRate: v.baud_rate || (protocol === 'serial' ? v.port : ''), dataBits: v.data_bits, parity: (v.parity || '').toLowerCase(),
        stopBits: v.stop_bits, flowControl: (v.flow_control || '').toLowerCase(),
        redirectClipboard: v.rdp_clipboard === undefined || v.rdp_clipboard === '' ? true : yes(v.rdp_clipboard),
      },
    });
    count++;
  }
  return { count, credCount, skipped };
}

module.exports = { exportCsv, importCsv, parseCsv, COLUMNS };
