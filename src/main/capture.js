'use strict';
const { tx, tf } = require('../i18n');
// 패킷 캡처: Windows는 Npcap(wpcap.dll), Linux는 libpcap을 koffi로 직접 불러 쓴다.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { dissect, writePcap, readCaptureFile } = require('./dissect');

const IS_WIN = process.platform === 'win32';
const MAX_PACKETS = 200000;
const MAX_BYTES = 512 * 1024 * 1024;

let koffi = null;
let pcap = null;
let loadError = '';

function npcapDir() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.join(root, 'System32', 'Npcap');
}

function npcapInstalled() {
  if (!IS_WIN) return true;
  return fs.existsSync(path.join(npcapDir(), 'wpcap.dll')) || fs.existsSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wpcap.dll'));
}

function loadPcap() {
  if (pcap) return pcap;
  if (loadError) return null;
  try {
    koffi = require('koffi');
    let lib = null;
    if (IS_WIN) {
      const dir = npcapDir();
      if (fs.existsSync(path.join(dir, 'wpcap.dll'))) {
        try {
          const k32 = koffi.load('kernel32.dll');
          const SetDllDirectoryW = k32.func('bool __stdcall SetDllDirectoryW(const char16_t *path)');
          SetDllDirectoryW(dir);
        } catch { /* 무시 */ }
        lib = koffi.load(path.join(dir, 'wpcap.dll'));
      } else {
        lib = koffi.load('wpcap.dll');
      }
    } else {
      const names = process.platform === 'darwin' ? ['libpcap.dylib', 'libpcap.A.dylib'] : ['libpcap.so.1', 'libpcap.so', 'libpcap.so.0.8'];
      let last;
      for (const n of names) {
        try { lib = koffi.load(n); break; } catch (e) { last = e; }
      }
      if (!lib) throw last;
    }
    const P = {};
    P.findalldevs = lib.func('int pcap_findalldevs(_Out_ void **alldevs, char *errbuf)');
    P.freealldevs = lib.func('void pcap_freealldevs(void *alldevs)');
    P.create = lib.func('void *pcap_create(const char *source, char *errbuf)');
    P.set_snaplen = lib.func('int pcap_set_snaplen(void *p, int snaplen)');
    P.set_promisc = lib.func('int pcap_set_promisc(void *p, int promisc)');
    P.set_timeout = lib.func('int pcap_set_timeout(void *p, int ms)');
    P.set_buffer_size = lib.func('int pcap_set_buffer_size(void *p, int size)');
    try { P.set_immediate_mode = lib.func('int pcap_set_immediate_mode(void *p, int on)'); } catch { P.set_immediate_mode = null; }
    P.activate = lib.func('int pcap_activate(void *p)');
    P.setnonblock = lib.func('int pcap_setnonblock(void *p, int nonblock, char *errbuf)');
    P.next_ex = lib.func('int pcap_next_ex(void *p, _Out_ void **hdr, _Out_ void **data)');
    P.compile = lib.func('int pcap_compile(void *p, void *prog, const char *str, int optimize, uint32 netmask)');
    P.setfilter = lib.func('int pcap_setfilter(void *p, void *prog)');
    P.freecode = lib.func('void pcap_freecode(void *prog)');
    P.geterr = lib.func('const char *pcap_geterr(void *p)');
    P.close = lib.func('void pcap_close(void *p)');
    P.datalink = lib.func('int pcap_datalink(void *p)');
    P.statustostr = lib.func('const char *pcap_statustostr(int err)');
    P.lib_version = lib.func('const char *pcap_lib_version()');
    P.pcap_if = koffi.struct('indieterm_pcap_if', {
      next: 'void *', name: 'char *', description: 'char *', addresses: 'void *', flags: 'uint32',
    });
    P.pcap_addr = koffi.struct('indieterm_pcap_addr', {
      next: 'void *', addr: 'void *', netmask: 'void *', broadaddr: 'void *', dstaddr: 'void *',
    });
    pcap = P;
    return pcap;
  } catch (e) {
    loadError = e.message || String(e);
    return null;
  }
}

function unavailableMessage() {
  if (IS_WIN && !npcapInstalled()) return tx('Npcap이 설치되어 있지 않습니다. 패킷 캡처를 쓰려면 Npcap을 설치하세요.');
  return tf`패킷 캡처 라이브러리를 불러오지 못했습니다. ${loadError}`.trim();
}

function sockaddrToIp(ptr) {
  if (!ptr) return '';
  try {
    const fam = koffi.decode(ptr, 'uint16');
    if (fam === 2) {
      const b = koffi.decode(ptr, 4, 'uint8', 4);
      return b.join('.');
    }
    if (fam === 23 || fam === 10) {
      const b = Buffer.from(koffi.decode(ptr, 8, 'uint8', 16));
      const { ip6 } = require('./dissect');
      return ip6(b, 0);
    }
  } catch { /* 무시 */ }
  return '';
}

function listDevices() {
  const P = loadPcap();
  if (!P) return { ok: false, error: unavailableMessage(), npcap: npcapInstalled() };
  const err = Buffer.alloc(512);
  const out = [null];
  const r = P.findalldevs(out, err);
  if (r !== 0) return { ok: false, error: tf`장치 목록을 읽지 못했습니다: ${cstr(err)}` };
  const devs = [];
  let cur = out[0];
  let guard = 0;
  while (cur && guard++ < 256) {
    const d = koffi.decode(cur, P.pcap_if);
    const addrs = [];
    let a = d.addresses; let g2 = 0;
    while (a && g2++ < 32) {
      const ad = koffi.decode(a, P.pcap_addr);
      const ip = sockaddrToIp(ad.addr);
      if (ip) addrs.push(ip);
      a = ad.next;
    }
    const flags = d.flags >>> 0;
    devs.push({
      name: d.name,
      description: d.description || '',
      addresses: addrs,
      loopback: !!(flags & 1),
      up: !!(flags & 2),
      running: !!(flags & 4),
      wireless: !!(flags & 8),
      connected: (flags & 0x30) === 0x10 ? 'yes' : (flags & 0x30) === 0x20 ? 'no' : (flags & 0x30) === 0x30 ? 'na' : 'unknown',
    });
    cur = d.next;
  }
  if (out[0]) P.freealldevs(out[0]);
  // 연결되어 있고 주소가 있는 어댑터를 위로
  const score = (d) => (d.addresses.some((x) => x.includes('.')) ? 4 : 0) + (d.connected === 'yes' || d.running ? 2 : 0) - (d.loopback ? 3 : 0) - (/any|bluetooth|dbus|nflog|nfqueue|usbmon/i.test(d.name) ? 5 : 0);
  devs.sort((x, y) => score(y) - score(x));
  let version = '';
  try { version = P.lib_version(); } catch { /* 무시 */ }
  return { ok: true, devices: devs, version };
}

function cstr(buf) {
  const i = buf.indexOf(0);
  return buf.toString('utf8', 0, i < 0 ? buf.length : i).trim();
}

class CaptureSession {
  constructor(id, mgr) {
    this.id = id;
    this.mgr = mgr;
    this.packets = [];
    this.firstNo = 1;
    this.nextNo = 1;
    this.bytes = 0;
    this.linktype = 1;
    this.handle = null;
    this.timer = null;
    this.running = false;
    this.dropped = 0;
    this.device = '';
    this.filter = '';
    this.t0 = 0;
  }

  start({ device, filter = '', promisc = true, snaplen = 65535 }) {
    const P = loadPcap();
    if (!P) throw new Error(unavailableMessage());
    if (this.running) this.stop();
    const err = Buffer.alloc(512);
    const h = P.create(device, err);
    if (!h) throw new Error(tf`장치를 열지 못했습니다: ${cstr(err)}`);
    P.set_snaplen(h, snaplen);
    P.set_promisc(h, promisc ? 1 : 0);
    P.set_timeout(h, 100);
    P.set_buffer_size(h, 8 * 1024 * 1024);
    if (P.set_immediate_mode) P.set_immediate_mode(h, 1);
    const ar = P.activate(h);
    if (ar < 0) {
      const msg = P.geterr(h) || P.statustostr(ar);
      P.close(h);
      throw new Error(friendlyOpenError(msg));
    }
    if (filter && filter.trim()) {
      const prog = Buffer.alloc(16);
      if (P.compile(h, prog, filter.trim(), 1, 0xffffffff) !== 0) {
        const msg = P.geterr(h);
        P.close(h);
        throw new Error(tf`캡처 필터가 올바르지 않습니다: ${msg}`);
      }
      const sr = P.setfilter(h, prog);
      P.freecode(prog);
      if (sr !== 0) { const msg = P.geterr(h); P.close(h); throw new Error(tf`캡처 필터를 적용하지 못했습니다: ${msg}`); }
    }
    P.setnonblock(h, 1, err);
    this.handle = h;
    this.linktype = P.datalink(h);
    this.device = device;
    this.filter = filter;
    this.running = true;
    this.timer = setInterval(() => this._poll(), 40);
    this.mgr.emit('state', { capId: this.id, running: true, linktype: this.linktype });
    return { linktype: this.linktype };
  }

  _poll() {
    const P = pcap;
    if (!this.handle) return;
    const hdrOut = [null]; const dataOut = [null];
    const batch = [];
    const tsec = IS_WIN ? 4 : 8;
    for (let i = 0; i < 5000; i++) {
      const r = P.next_ex(this.handle, hdrOut, dataOut);
      if (r === 1) {
        const hp = hdrOut[0];
        const sec = IS_WIN ? koffi.decode(hp, 'uint32') : Number(koffi.decode(hp, 'int64'));
        const usec = IS_WIN ? koffi.decode(hp, 4, 'uint32') : Number(koffi.decode(hp, 8, 'int64'));
        const caplen = koffi.decode(hp, tsec * 2, 'uint32');
        const len = koffi.decode(hp, tsec * 2 + 4, 'uint32');
        // Electron은 외부 메모리를 가리키는 버퍼(koffi.view)를 허용하지 않으므로 복사해서 읽는다.
        const arr = caplen ? koffi.decode(dataOut[0], 'uint8', caplen) : new Uint8Array(0);
        const copy = Buffer.from(arr.buffer ? new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength) : arr);
        batch.push(this._add({ ts: sec * 1000 + usec / 1000, len, data: copy }));
      } else if (r === 0) {
        break;
      } else {
        const msg = r === -1 ? P.geterr(this.handle) : '';
        this.stop();
        if (r === -1) this.mgr.emit('state', { capId: this.id, running: false, error: tf`캡처가 멈췄습니다: ${msg}` });
        break;
      }
    }
    if (batch.length) this.mgr.emit('packets', { capId: this.id, packets: batch, total: this.packets.length, firstNo: this.firstNo });
  }

  _add(p) {
    if (!this.t0) this.t0 = p.ts;
    p.no = this.nextNo++;
    const s = dissect(p.data, p.linktype || this.linktype, false);
    if (s.tcp) p.sk = streamKey(s.tcp);
    this.packets.push(p);
    this.bytes += p.data.length;
    while (this.packets.length > MAX_PACKETS || this.bytes > MAX_BYTES) {
      const old = this.packets.shift();
      this.bytes -= old.data.length;
      this.firstNo = this.packets.length ? this.packets[0].no : this.nextNo;
      this.dropped++;
    }
    return { no: p.no, ts: p.ts, len: p.len, src: s.src, dst: s.dst, proto: s.proto, info: s.info, tags: s.tags, sport: s.sport, dport: s.dport, warn: s.warn, vlan: s.vlan };
  }

  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.handle) {
      try { pcap.close(this.handle); } catch { /* 무시 */ }
      this.handle = null;
    }
    if (this.running) {
      this.running = false;
      this.mgr.emit('state', { capId: this.id, running: false });
    }
  }

  clear() {
    this.packets = [];
    this.bytes = 0;
    this.nextNo = 1;
    this.firstNo = this.nextNo;
    this.t0 = 0;
  }

  get(no) {
    const i = no - this.firstNo;
    if (i < 0 || i >= this.packets.length) return null;
    const p = this.packets[i];
    return p && p.no === no ? p : this.packets.find((x) => x.no === no) || null;
  }

  detail(no) {
    const p = this.get(no);
    if (!p) return null;
    const d = dissect(p.data, p.linktype || this.linktype, true);
    return { no, ts: p.ts, len: p.len, caplen: p.data.length, linktype: p.linktype || this.linktype, layers: (d.layers || []).map((L) => ({ title: L.title, start: L.start, len: L.len, fields: L.fields })), hex: p.data.toString('hex'), proto: d.proto, info: d.info };
  }

  followStream(no) {
    const sel = this.get(no);
    if (!sel) throw new Error(tx('패킷을 찾지 못했습니다. 오래된 패킷은 목록에서 지워졌을 수 있습니다.'));
    if (!sel.sk) throw new Error(tx('TCP 패킷이 아닙니다. TCP 패킷을 고르세요.'));
    const segs = [];
    for (const p of this.packets) {
      if (p.sk !== sel.sk) continue;
      const d = dissect(p.data, p.linktype || this.linktype, false);
      if (d.tcp) segs.push({ p, t: d.tcp });
    }
    return reassemble(segs, sel.sk);
  }

  save(file, nos) {
    const set = nos ? new Set(nos) : null;
    const list = set ? this.packets.filter((p) => set.has(p.no)) : this.packets;
    fs.writeFileSync(file, writePcap(list, this.linktype));
    return list.length;
  }

  load(file) {
    this.stop();
    const { linktype, packets } = readCaptureFile(fs.readFileSync(file));
    this.clear();
    this.linktype = linktype;
    const out = [];
    for (const p of packets) out.push(this._add(p));
    return { linktype, packets: out };
  }
}

function ep(ip, port) { return `${ip}#${port}`; }
function streamKey(t) {
  const a = ep(t.src, t.sport); const b = ep(t.dst, t.dport);
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

const FOLLOW_MAX_BYTES = 32 * 1024 * 1024;
const SYN = 2; const ACK = 16; const FIN = 1; const RST = 4;

// TCP 한 연결의 양쪽 데이터를 순서대로 다시 맞춘다 (Wireshark의 "TCP 스트림 따라가기"와 같은 방식).
function reassemble(segs, key) {
  let client = null;
  for (const { t } of segs) {
    if ((t.flags & SYN) && !(t.flags & ACK)) { client = ep(t.src, t.sport); break; }
    if ((t.flags & SYN) && (t.flags & ACK)) { client = ep(t.dst, t.dport); break; }
  }
  if (!client && segs.length) client = ep(segs[0].t.src, segs[0].t.sport);
  const first = segs.find(({ t }) => ep(t.src, t.sport) === client) || segs[0];
  const cInfo = first ? (ep(first.t.src, first.t.sport) === client ? { ip: first.t.src, port: first.t.sport } : { ip: first.t.dst, port: first.t.dport }) : null;
  const other = first ? (ep(first.t.src, first.t.sport) === client ? { ip: first.t.dst, port: first.t.dport } : { ip: first.t.src, port: first.t.sport }) : null;
  const st = [{ next: null, pending: [], fin: false, rst: false }, { next: null, pending: [], fin: false, rst: false }];
  const chunks = [];
  const bytes = [0, 0];
  let total = 0; let truncated = false; let gaps = 0; let retrans = 0;
  const nos = [];
  const emit = (dir, data, p) => {
    if (!data.length) return;
    if (total + data.length > FOLLOW_MAX_BYTES) { truncated = true; data = data.subarray(0, Math.max(0, FOLLOW_MAX_BYTES - total)); if (!data.length) return; }
    total += data.length; bytes[dir] += data.length;
    const last = chunks[chunks.length - 1];
    if (last && last.dir === dir && !last.gap) { last.parts.push(data); last.len += data.length; return; }
    chunks.push({ dir, ts: p.ts, no: p.no, parts: [data], len: data.length });
  };
  const take = (s, dir, seq, data, p) => {
    const d = (seq - s.next) | 0;
    if (d > 0) return false;
    if (d + data.length <= 0) { retrans++; return true; }
    emit(dir, data.subarray(-d), p);
    s.next = (seq + data.length) >>> 0;
    return true;
  };
  const drain = (s, dir) => {
    let moved = true;
    while (moved && s.pending.length) {
      moved = false;
      for (let i = 0; i < s.pending.length; i++) {
        const g = s.pending[i];
        if (((g.seq - s.next) | 0) <= 0) { take(s, dir, g.seq, g.data, g.p); s.pending.splice(i, 1); moved = true; break; }
      }
    }
  };
  for (const { p, t } of segs) {
    nos.push(p.no);
    const dir = ep(t.src, t.sport) === client ? 0 : 1;
    const s = st[dir];
    if (t.flags & RST) s.rst = true;
    if (t.flags & SYN) { s.next = (t.seq + 1) >>> 0; s.pending = []; continue; }
    if (t.flags & FIN) s.fin = true;
    if (!t.len) continue;
    const data = p.data.subarray(t.off, t.off + t.len);
    if (s.next === null) s.next = t.seq >>> 0;
    if (take(s, dir, t.seq >>> 0, data, p)) drain(s, dir);
    else s.pending.push({ seq: t.seq >>> 0, data, p });
  }
  // 빠진 구간(캡처되지 않은 데이터)이 있으면 표시하고 남은 데이터를 이어 붙인다.
  for (let dir = 0; dir < 2; dir++) {
    const s = st[dir];
    while (s.pending.length) {
      s.pending.sort((a, z) => ((a.seq - z.seq) | 0));
      const g = s.pending[0];
      const miss = (g.seq - s.next) >>> 0;
      gaps++;
      chunks.push({ dir, ts: g.p.ts, no: g.p.no, gap: miss, parts: [], len: 0 });
      s.next = g.seq;
      drain(s, dir);
    }
  }
  chunks.sort((a, z) => a.no - z.no);
  return {
    key,
    client: cInfo, server: other,
    chunks: chunks.map((c) => ({ dir: c.dir, ts: c.ts, no: c.no, gap: c.gap || 0, data: c.parts.length === 1 ? c.parts[0] : Buffer.concat(c.parts) })),
    bytes, packets: segs.length, nos, gaps, retrans, truncated,
    closed: st[0].fin || st[1].fin, reset: st[0].rst || st[1].rst,
  };
}

function friendlyOpenError(msg) {
  const m = String(msg || '');
  if (/permission|operation not permitted|access is denied|액세스/i.test(m)) {
    return IS_WIN
      ? tf`캡처 권한이 없습니다. Npcap을 "관리자만 사용" 옵션으로 설치했다면 IndieTerm을 관리자 모드로 다시 실행하세요. (${m})`
      : tf`캡처 권한이 없습니다. 관리자(root) 권한이 필요합니다. (${m})`;
  }
  return tf`장치를 열지 못했습니다: ${m}`;
}

class CaptureManager extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map();
  }

  _s(id) {
    let s = this.sessions.get(id);
    if (!s) { s = new CaptureSession(id, this); this.sessions.set(id, s); }
    return s;
  }

  status() {
    const P = loadPcap();
    let version = '';
    if (P) { try { version = P.lib_version(); } catch { /* 무시 */ } }
    return { available: !!P, npcap: npcapInstalled(), error: P ? '' : unavailableMessage(), version, platform: process.platform };
  }

  // Npcap을 새로 설치한 뒤 다시 불러올 수 있게
  reload() { if (!pcap) loadError = ''; return this.status(); }

  devices() { return listDevices(); }
  start(id, opts) { return this._s(id).start(opts); }
  stop(id) { const s = this.sessions.get(id); if (s) s.stop(); return true; }
  clear(id) { const s = this.sessions.get(id); if (s) s.clear(); return true; }
  follow(id, no) { const s = this.sessions.get(id); if (!s) throw new Error(tx('캡처한 패킷이 없습니다.')); return s.followStream(no); }
  detail(id, no) { const s = this.sessions.get(id); return s ? s.detail(no) : null; }
  save(id, file, nos) { const s = this.sessions.get(id); if (!s) throw new Error(tx('저장할 패킷이 없습니다.')); return s.save(file, nos); }
  load(id, file) { return this._s(id).load(file); }
  dispose(id) { const s = this.sessions.get(id); if (s) { s.stop(); this.sessions.delete(id); } return true; }
  stopAll() { for (const s of this.sessions.values()) s.stop(); }
}

module.exports = { CaptureManager, npcapInstalled, npcapDir };
