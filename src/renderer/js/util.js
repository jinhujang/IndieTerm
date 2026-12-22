'use strict';
/* global window, document */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// el('div.cls#id', {attrs, on:{click}}, children...)
function el(spec, props, ...children) {
  const m = spec.match(/^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i);
  const node = document.createElement((m && m[1]) || 'div');
  if (m && m[2]) {
    for (const part of m[2].match(/[.#][\w-]+/g) || []) {
      if (part[0] === '.') node.classList.add(part.slice(1));
      else node.id = part.slice(1);
    }
  }
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'on') for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k in node && typeof v !== 'string') node[k] = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatBytes(n) {
  if (n == null || isNaN(n)) return '';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

function formatDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

let _uid = 0;
function uid(prefix = 'u') { return `${prefix}${Date.now().toString(36)}${(++_uid).toString(36)}`; }

function toast(text, kind = 'info', ms = 3500) {
  const t = el('div.toast', { text });
  if (kind) t.classList.add(kind);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), ms);
}

function setStatus(text) { $('#status-text').textContent = text; }

// ---------- 오른쪽 클릭 메뉴 ----------
const ContextMenu = {
  show(x, y, items) {
    const menu = $('#ctx-menu');
    menu.innerHTML = '';
    for (const it of items.filter(Boolean)) {
      if (!it) continue;
      if (it === '-') { menu.append(el('div.sep')); continue; }
      const mi = el('div.mi', { on: { click: () => { this.hide(); it.action && it.action(); } } },
        el('span', { text: it.label }), it.shortcut ? el('span.sc', { text: it.shortcut }) : null);
      if (it.disabled) mi.classList.add('disabled');
      menu.append(mi);
    }
    menu.classList.remove('hidden');
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.min(x, window.innerWidth - r.width - 4) + 'px';
    menu.style.top = Math.min(y, window.innerHeight - r.height - 4) + 'px';
  },
  hide() { $('#ctx-menu').classList.add('hidden'); },
};
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#ctx-menu')) ContextMenu.hide(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') ContextMenu.hide(); });
window.addEventListener('blur', () => ContextMenu.hide());

// 창 아무 곳에나 파일을 떨어뜨려도 페이지가 바뀌지 않게 막는다.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

// 빠른 접속 문자열 해석: user@host:port
// 프로토콜 정보
const PROTOS = {
  ssh: { label: 'SSH', port: 22, short: 'SSH' },
  telnet: { label: 'Telnet', port: 23, short: 'TEL' },
  rdp: { label: tx('원격 데스크톱 (RDP)'), port: 3389, short: 'RDP' },
  http: { label: 'HTTP', port: 80, short: 'WEB' },
  https: { label: 'HTTPS', port: 443, short: 'WEB' },
  ftp: { label: 'FTP', port: 21, short: 'FTP' },
  ftps: { label: 'FTPS (TLS)', port: 21, short: 'FTP' },
  serial: { label: tx('시리얼 (COM 포트)'), port: 0, short: 'COM' },
  local: { label: tx('로컬 셸'), port: 0, short: 'CMD' },
};
const BAUD_RATES = [300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];
function protoLabel(p) { return (PROTOS[p] && PROTOS[p].label) || String(p || '').toUpperCase(); }
function defaultPort(p) { return PROTOS[p] ? PROTOS[p].port : 22; }
function isTermProto(p) { return p === 'ssh' || p === 'telnet' || p === 'local' || p === 'serial'; }
function isSerialHost(h) { return /^(com\d+|\/dev\/\S+)$/i.test(String(h || '').trim()); }
function isWebProto(p) { return p === 'http' || p === 'https'; }
function isFileProto(p) { return p === 'ssh' || p === 'ftp' || p === 'ftps'; }
function serverUrl(s) {
  const def = defaultPort(s.protocol);
  const h = String(s.host).includes(':') ? `[${s.host}]` : s.host;
  const port = s.port && Number(s.port) !== def ? `:${s.port}` : '';
  const path = (s.options && s.options.path) || '';
  return `${s.protocol}://${h}${port}${path && !path.startsWith('/') ? '/' + path : path}`;
}

function parseQuick(str) {
  let s = String(str || '').trim();
  if (!s) return null;
  // 시리얼: COM3 또는 COM3:115200
  const sm = s.match(/^(com\d+|\/dev\/[\w./-]+)(?::(\d+))?$/i);
  if (sm) return { protocol: 'serial', host: /^com/i.test(sm[1]) ? sm[1].toUpperCase() : sm[1], port: 0, baudRate: sm[2] ? Number(sm[2]) : 0, username: '' };
  // 주소 형식(https://..., ftp://..., rdp://...)
  const um = s.match(/^(ssh|telnet|rdp|https?|ftps?):\/\/(.+)$/i);
  if (um) {
    const protocol = um[1].toLowerCase();
    let rest = um[2];
    let path = '';
    const slash = rest.indexOf('/');
    if (slash >= 0) { path = rest.slice(slash); rest = rest.slice(0, slash); }
    const q = parseQuick(rest) || {};
    let password = '';
    if (q.username && q.username.includes(':')) { [q.username, password] = [q.username.split(':')[0], q.username.split(':').slice(1).join(':')]; }
    return { ...q, protocol, path, password };
  }
  let user = ''; let rest = s;
  const at = s.lastIndexOf('@');
  if (at > 0) { user = s.slice(0, at); rest = s.slice(at + 1); }
  let host = rest; let port = 0;
  const m = rest.match(/^\[(.+)\](?::(\d+))?$/) || rest.match(/^([^:]+)(?::(\d+))?$/);
  if (m) { host = m[1]; port = m[2] ? Number(m[2]) : 0; }
  return { username: user, host, port };
}

// ---------- 그룹 계층 ----------
const Groups = {
  byId(id) { return App.data.groups.find((g) => g.id === id) || null; },
  children(parentId) { return App.data.groups.filter((g) => (g.parentId || '') === (parentId || '')); },
  path(id) {
    const names = []; const seen = new Set();
    let g = this.byId(id);
    while (g && !seen.has(g.id)) { seen.add(g.id); names.unshift(g.name); g = this.byId(g.parentId); }
    return names.join(' / ');
  },
  depth(id) { let d = 0; let g = this.byId(id); const seen = new Set(); while (g && g.parentId && !seen.has(g.id)) { seen.add(g.id); d++; g = this.byId(g.parentId); } return d; },
  // 자기 자신과 모든 하위 그룹 id
  subtree(id) {
    const out = [id]; const seen = new Set(out);
    for (let i = 0; i < out.length; i++) for (const c of this.children(out[i])) if (!seen.has(c.id)) { seen.add(c.id); out.push(c.id); }
    return out;
  },
  // 계층 순서대로 펼친 목록 [{group, depth}]
  flat(excludeId) {
    const out = [];
    const walk = (pid, depth, seen) => {
      for (const g of this.children(pid)) {
        if (g.id === excludeId || seen.has(g.id)) continue;
        seen.add(g.id);
        out.push({ group: g, depth });
        walk(g.id, depth + 1, seen);
      }
    };
    walk('', 0, new Set());
    return out;
  },
  // <select>에 계층을 들여쓰기로 채운다.
  fillSelect(select, selectedId, { emptyLabel = tx('(미분류)'), excludeId = null, extra = [] } = {}) {
    select.innerHTML = '';
    if (emptyLabel != null) select.append(el('option', { value: '', text: emptyLabel }));
    for (const { group, depth } of this.flat(excludeId)) {
      select.append(el('option', { value: group.id, text: `${'\u00a0\u00a0\u00a0'.repeat(depth)}${depth ? '└ ' : ''}${group.name}` }));
    }
    for (const x of extra) select.append(el('option', { value: x.value, text: x.text }));
    select.value = selectedId || '';
    if (select.value !== (selectedId || '')) select.value = '';
  },
};

// ---------- 공용 상태 ----------
const App = {
  data: { groups: [], servers: [], credentials: [], settings: {}, encryption: true },
  _listeners: [],
  setData(d) {
    if (!d) return;
    this.data = d;
    for (const f of this._listeners) { try { f(d); } catch (e) { console.error(e); } }
  },
  onData(f) { this._listeners.push(f); },
  settings() { return this.data.settings || {}; },
  server(id) { return this.data.servers.find((s) => s.id === id) || null; },
  cred(id) { return this.data.credentials.find((c) => c.id === id) || null; },
  async reload() { this.setData(await window.api.store.get()); },

  // 창 제목과 왼쪽 위에 버전 표시
  updateTitle() {
    const v = (this.info && this.info.version) || '';
    document.title = this.info && this.info.isAdmin ? tf`IndieTerm ${v} (관리자)` : `IndieTerm ${v}`.trim();
    const ve = document.getElementById('app-version');
    if (ve) { ve.textContent = v ? `v${v}` : ''; ve.title = tf`IndieTerm 버전 ${v}`; }
  },

  // 설정에서 언어를 바꾸면 다시 시작하지 않고 바로 화면 글자를 바꾼다.
  async setLanguage(setting) {
    const from = I18N.getLang();
    const r = await window.api.shells.setLanguage(setting);
    I18N.setLang(r.lang);
    if (from !== r.lang) {
      refreshProtoLabels();
      I18N.switchDom(document.body, from);
    }
    this.setData({ ...this.data, settings: r.settings });
    this.updateTitle();
    if (from !== r.lang) {
      try { Terminals.updateStatusText(); } catch { /* 아직 준비 전 */ }
      window.dispatchEvent(new CustomEvent('indieterm-language', { detail: { lang: r.lang, from } }));
    }
    return r;
  },
};

function refreshProtoLabels() {
  PROTOS.rdp.label = tx('원격 데스크톱 (RDP)');
  PROTOS.serial.label = tx('시리얼 (COM 포트)');
  PROTOS.local.label = tx('로컬 셸');
}

// 도움말용 아주 작은 Markdown 변환기 (README에 쓰는 것만: 제목, 문단, 목록, 표, 코드, 굵게, 링크)
function renderMarkdown(md) {
  const esc = (s) => escapeHtml(s);
  const inline = (s) => {
    const codes = [];
    let t = s.replace(/`([^`]+)`/g, (m, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
    t = esc(t);
    t = t.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (m, txt, url) => `<a href="${url}" target="_blank" rel="noopener">${txt}</a>`);
    t = t.replace(/(^|[\s(])(https?:\/\/[^\s<)]*[^\s<).,])/g, (m, pre, url) => `${pre}<a href="${url}" target="_blank" rel="noopener">${url}</a>`);
    return t.replace(/\u0000(\d+)\u0000/g, (m, i) => `<code>${esc(codes[Number(i)])}</code>`);
  };
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { const n = h[1].length; out.push(`<h${n + 1}>${inline(h[2])}</h${n + 1}>`); i++; continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      let html = '<table>';
      rows.forEach((r, k) => {
        if (/^\s*\|[\s:|-]+\|\s*$/.test(r)) return;
        const tag = k === 0 ? 'th' : 'td';
        html += '<tr>' + cells(r).map((c) => `<${tag}>${inline(c)}</${tag}>`).join('') + '</tr>';
      });
      out.push(html + '</table>');
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ''));
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*]|\d+\.)\s+/.test(lines[i])) items[items.length - 1] += ' ' + lines[i++].trim();
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>` + items.map((t) => `<li>${inline(t)}</li>`).join('') + `</${tag}>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\s*\||\s*([-*]|\d+\.)\s+)/.test(lines[i])) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}
