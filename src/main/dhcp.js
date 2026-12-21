'use strict';
const { tx, tf } = require('../i18n');
// 장비 초기 설정용 간단한 DHCP 서버 (IPv4, RFC 2131 기본 동작)
// 사용자가 고른 어댑터 한 곳에서만 응답한다. 기본은 꺼져 있다.
const dgram = require('dgram');
const os = require('os');
const { execFile } = require('child_process');
const { EventEmitter } = require('events');

const MAGIC = Buffer.from([99, 130, 83, 99]);
const MSG = { DISCOVER: 1, OFFER: 2, REQUEST: 3, DECLINE: 4, ACK: 5, NAK: 6, RELEASE: 7, INFORM: 8 };
const MSG_NAME = { 1: 'DISCOVER', 2: 'OFFER', 3: 'REQUEST', 4: 'DECLINE', 5: 'ACK', 6: 'NAK', 7: 'RELEASE', 8: 'INFORM' };

function ipToInt(ip) {
  const p = String(ip).trim().split('.');
  if (p.length !== 4) return NaN;
  let n = 0;
  for (const x of p) {
    if (!/^\d{1,3}$/.test(x) || Number(x) > 255) return NaN;
    n = n * 256 + Number(x);
  }
  return n >>> 0;
}
function intToIp(n) { return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'); }
function isIp(s) { return !Number.isNaN(ipToInt(s)); }
function maskBits(mask) { let n = ipToInt(mask), b = 0; while (n & 0x80000000) { b++; n = (n << 1) >>> 0; } return b; }
function validMask(mask) { const n = ipToInt(mask); if (Number.isNaN(n)) return false; const inv = (~n) >>> 0; return ((inv + 1) & inv) === 0; }

function macStr(buf) { return [...buf].map((b) => b.toString(16).padStart(2, '0')).join(':').toUpperCase(); }

// ---------- 어댑터 정보 ----------
function adapters() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      out.push({ name, address: a.address, netmask: a.netmask, mac: (a.mac || '').toUpperCase(), cidr: a.cidr });
    }
  }
  return out;
}

// Windows 'route print -4' 결과에서 기본 경로(0.0.0.0/0)가 걸린 어댑터 IP를 뽑는다.
function parseRoutePrint(out) {
  const set = new Set();
  for (const line of String(out).split(/\r?\n/)) {
    const m = line.trim().split(/\s+/);
    if (m.length >= 5 && m[0] === '0.0.0.0' && m[1] === '0.0.0.0' && isIp(m[2]) && isIp(m[3])) set.add(m[3]);
  }
  return set;
}

// 기본 게이트웨이(인터넷·회사망으로 나가는 길)가 걸린 어댑터 IP 목록
function gatewayAdapters() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('route', ['print', '-4'], { windowsHide: true, timeout: 5000 }, (err, out) => {
        resolve(err ? new Set() : parseRoutePrint(out));
      });
    } else {
      execFile('ip', ['-4', 'route', 'show', 'default'], { timeout: 5000 }, (err, out) => {
        const set = new Set();
        if (!err) {
          const devs = new Set([...String(out).matchAll(/\bdev\s+(\S+)/g)].map((m) => m[1]));
          const ifs = os.networkInterfaces();
          for (const d of devs) for (const a of ifs[d] || []) if (a.family === 'IPv4') set.add(a.address);
        }
        resolve(set);
      });
    }
  });
}

// ---------- 설정 확인 ----------
function checkConfig(c) {
  const errors = [];
  const ad = adapters().find((a) => a.address === c.serverIp);
  if (!ad) errors.push(tx('선택한 어댑터를 찾을 수 없습니다. 목록을 새로 고치세요.'));
  if (ad && /^169\.254\./.test(ad.address)) errors.push(tx('이 어댑터는 IP를 받지 못한 상태(169.254.x.x)입니다. 먼저 어댑터에 고정 IP를 지정하세요. 예: 192.168.1.1 / 255.255.255.0'));
  const netmask = c.netmask || (ad && ad.netmask);
  if (!validMask(netmask)) errors.push(tx('서브넷 마스크가 올바르지 않습니다.'));
  const s = ipToInt(c.poolStart), e = ipToInt(c.poolEnd), srv = ipToInt(c.serverIp), m = ipToInt(netmask);
  if (Number.isNaN(s) || Number.isNaN(e)) errors.push(tx('IP 범위를 올바르게 입력하세요.'));
  else if (s > e) errors.push(tx('IP 범위의 시작이 끝보다 큽니다.'));
  else if (!Number.isNaN(m) && !Number.isNaN(srv)) {
    const net = (srv & m) >>> 0;
    if (((s & m) >>> 0) !== net || ((e & m) >>> 0) !== net) errors.push(tf`IP 범위가 어댑터 대역(${intToIp(net)}/${maskBits(netmask)}) 안에 있어야 합니다.`);
    const bcast = (net | (~m >>> 0)) >>> 0;
    if (s === net || e === bcast) errors.push(tx('네트워크 주소나 브로드캐스트 주소는 나눠 줄 수 없습니다.'));
    if (e - s > 4096) errors.push(tx('IP 범위가 너무 넓습니다(최대 4096개).'));
  }
  if (c.router && !isIp(c.router)) errors.push(tx('게이트웨이 주소가 올바르지 않습니다.'));
  for (const d of c.dns || []) if (!isIp(d)) errors.push(tf`DNS 주소가 올바르지 않습니다: ${d}`);
  if (c.tftp && !isIp(c.tftp) && !/^[\w.-]+$/.test(c.tftp)) errors.push(tx('TFTP 서버 값이 올바르지 않습니다.'));
  const lease = Number(c.leaseSecs);
  if (!(lease >= 60 && lease <= 30 * 86400)) errors.push(tx('임대 시간은 60초 ~ 30일 사이로 입력하세요.'));
  return { errors, netmask };
}

// ---------- 패킷 ----------
function parsePacket(buf) {
  if (buf.length < 240 || buf[0] !== 1 || !buf.subarray(236, 240).equals(MAGIC)) return null;
  const hlen = Math.min(buf[2], 16);
  const p = {
    htype: buf[1], hlen, xid: buf.readUInt32BE(4), secs: buf.readUInt16BE(8), flags: buf.readUInt16BE(10),
    ciaddr: intToIp(buf.readUInt32BE(12)), giaddr: intToIp(buf.readUInt32BE(24)),
    chaddrBuf: Buffer.from(buf.subarray(28, 28 + 16)),
    mac: macStr(buf.subarray(28, 28 + hlen)),
    options: {},
  };
  let i = 240;
  while (i < buf.length) {
    const code = buf[i++];
    if (code === 0) continue;
    if (code === 255) break;
    if (i >= buf.length) break;
    const len = buf[i++];
    p.options[code] = buf.subarray(i, i + len);
    i += len;
  }
  const t = p.options[53];
  p.type = t && t.length ? t[0] : 0;
  const req = p.options[50];
  p.requestedIp = req && req.length === 4 ? intToIp(req.readUInt32BE(0)) : '';
  const sid = p.options[54];
  p.serverId = sid && sid.length === 4 ? intToIp(sid.readUInt32BE(0)) : '';
  const hn = p.options[12];
  p.hostname = hn ? hn.toString('utf8').replace(/[^\x20-\x7e가-힣]/g, '') : '';
  return p;
}

function ipBuf(ip) { const b = Buffer.alloc(4); b.writeUInt32BE(ipToInt(ip) >>> 0); return b; }
function u32(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }

function buildPacket(req, { type, yiaddr = '0.0.0.0', siaddr = '0.0.0.0', options }) {
  const head = Buffer.alloc(240);
  head[0] = 2; head[1] = req.htype || 1; head[2] = req.hlen || 6; head[3] = 0;
  head.writeUInt32BE(req.xid >>> 0, 4);
  head.writeUInt16BE(0, 8);
  head.writeUInt16BE(req.flags, 10);
  head.writeUInt32BE(type === MSG.ACK && req.type === MSG.INFORM ? ipToInt(req.ciaddr) : 0, 12);
  head.writeUInt32BE(ipToInt(yiaddr) >>> 0, 16);
  head.writeUInt32BE(ipToInt(siaddr) >>> 0, 20);
  head.writeUInt32BE(ipToInt(req.giaddr) >>> 0, 24);
  req.chaddrBuf.copy(head, 28);
  MAGIC.copy(head, 236);
  const parts = [head, Buffer.from([53, 1, type])];
  for (const [code, val] of options) {
    if (!val || !val.length) continue;
    for (let i = 0; i < val.length; i += 255) {
      const chunk = val.subarray(i, i + 255);
      parts.push(Buffer.from([code, chunk.length]), chunk);
    }
  }
  parts.push(Buffer.from([255]));
  let pkt = Buffer.concat(parts);
  if (pkt.length < 300) pkt = Buffer.concat([pkt, Buffer.alloc(300 - pkt.length)]);
  return pkt;
}

// ---------- 서버 ----------
class DhcpServer extends EventEmitter {
  constructor() {
    super();
    this.sock = null;
    this.cfg = null;
    this.leases = new Map(); // mac -> { mac, ip, hostname, expires, state }
    this.declined = new Map(); // ip -> until
    this.running = false;
  }

  status() {
    return {
      running: this.running,
      config: this.cfg,
      leases: [...this.leases.values()].filter((l) => l.state === 'bound').map((l) => ({ ...l })),
    };
  }

  _log(text, level = 'info') { this.emit('event', { kind: 'log', level, text, at: Date.now() }); }
  _changed() { this.emit('event', { kind: 'leases', leases: this.status().leases }); }

  start(cfg) {
    if (this.running) throw new Error(tx('이미 실행 중입니다.'));
    const { errors, netmask } = checkConfig(cfg);
    if (errors.length) throw new Error(errors.join('\n'));
    this.cfg = {
      adapter: cfg.adapter || '', serverIp: cfg.serverIp, netmask,
      poolStart: cfg.poolStart, poolEnd: cfg.poolEnd, router: cfg.router || '',
      dns: (cfg.dns || []).filter(Boolean), leaseSecs: Number(cfg.leaseSecs) || 3600,
      domain: cfg.domain || '', tftp: cfg.tftp || '', bootfile: cfg.bootfile || '',
    };
    // 같은 어댑터·범위로 다시 켜면 이전 임대 기록을 이어서 쓴다.
    for (const [mac, l] of this.leases) if (!this._inPool(l.ip)) this.leases.delete(mac);
    return new Promise((resolve, reject) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: false });
      let started = false;
      sock.on('error', (err) => {
        if (!started) {
          try { sock.close(); } catch { /* ignore */ }
          const msg = err.code === 'EADDRINUSE'
            ? tx('UDP 67번 포트를 다른 프로그램이 쓰고 있습니다. 다른 DHCP 서버나 "인터넷 연결 공유"를 끄고 다시 시도하세요.')
            : err.code === 'EACCES' ? tx('UDP 67번 포트를 열 권한이 없습니다. 관리자 권한으로 실행해 보세요.')
              : err.code === 'EADDRNOTAVAIL' ? tx('어댑터 IP를 사용할 수 없습니다. 케이블 연결과 IP 설정을 확인하세요.')
                : err.message;
          return reject(new Error(msg));
        }
        this._log(tf`오류: ${err.message}`, 'error');
      });
      sock.on('message', (buf, rinfo) => {
        try { this._onMessage(buf, rinfo); } catch (e) { this._log(tf`패킷 처리 오류: ${e.message}`, 'error'); }
      });
      // Windows는 어댑터 IP에 묶으면 그 어댑터로 들어온 브로드캐스트만 받는다.
      // 다른 OS는 모든 주소로 받고, 어댑터 대역이 아닌 요청은 무시한다.
      const bindAddr = process.platform === 'win32' ? this.cfg.serverIp : '0.0.0.0';
      sock.bind({ address: bindAddr, port: 67, exclusive: false }, () => {
        started = true;
        try { sock.setBroadcast(true); } catch { /* ignore */ }
        this.sock = sock;
        this.running = true;
        this._log(tf`DHCP 서버 시작: ${this.cfg.adapter || ''} ${this.cfg.serverIp}, 범위 ${this.cfg.poolStart} ~ ${this.cfg.poolEnd}`);
        this.emit('event', { kind: 'state', running: true, config: this.cfg });
        resolve(this.status());
      });
    });
  }

  stop() {
    if (!this.running) return this.status();
    try { this.sock.close(); } catch { /* ignore */ }
    this.sock = null;
    this.running = false;
    this._log(tx('DHCP 서버를 껐습니다.'));
    this.emit('event', { kind: 'state', running: false, config: this.cfg });
    return this.status();
  }

  clearLeases() { this.leases.clear(); this._changed(); }

  _inPool(ip) {
    const n = ipToInt(ip);
    return !Number.isNaN(n) && n >= ipToInt(this.cfg.poolStart) && n <= ipToInt(this.cfg.poolEnd) && n !== ipToInt(this.cfg.serverIp);
  }

  _inSubnet(ip) {
    const m = ipToInt(this.cfg.netmask);
    return ((ipToInt(ip) & m) >>> 0) === ((ipToInt(this.cfg.serverIp) & m) >>> 0);
  }

  _usedBy(ip) {
    const now = Date.now();
    for (const l of this.leases.values()) if (l.ip === ip && l.expires > now) return l.mac;
    return null;
  }

  _free(ip, mac) {
    if (!this._inPool(ip)) return false;
    const until = this.declined.get(ip);
    if (until && until > Date.now()) return false;
    const user = this._usedBy(ip);
    return !user || user === mac;
  }

  _pick(mac, requested) {
    const cur = this.leases.get(mac);
    if (cur && this._free(cur.ip, mac)) return cur.ip;
    if (requested && this._free(requested, mac)) return requested;
    const s = ipToInt(this.cfg.poolStart), e = ipToInt(this.cfg.poolEnd);
    // 만료된 임대보다 한 번도 안 쓴 주소를 먼저 준다.
    const known = new Set([...this.leases.values()].map((l) => l.ip));
    let fallback = null;
    for (let n = s; n <= e; n++) {
      const ip = intToIp(n);
      if (!this._free(ip, mac)) continue;
      if (!known.has(ip)) return ip;
      if (!fallback) fallback = ip;
    }
    return fallback;
  }

  _options(type) {
    const c = this.cfg;
    const lease = c.leaseSecs;
    const opts = [[54, ipBuf(c.serverIp)]];
    if (type === MSG.NAK) return opts;
    opts.push([51, u32(lease)], [58, u32(Math.floor(lease / 2))], [59, u32(Math.floor(lease * 7 / 8))]);
    opts.push([1, ipBuf(c.netmask)]);
    if (c.router) opts.push([3, ipBuf(c.router)]);
    if (c.dns.length) opts.push([6, Buffer.concat(c.dns.map(ipBuf))]);
    if (c.domain) opts.push([15, Buffer.from(c.domain)]);
    if (c.tftp) opts.push([66, Buffer.from(c.tftp)]);
    if (c.tftp && isIp(c.tftp)) opts.push([150, ipBuf(c.tftp)]); // 시스코 장비용 TFTP 주소
    if (c.bootfile) opts.push([67, Buffer.from(c.bootfile)]);
    return opts;
  }

  _send(req, pkt, type) {
    let addr = '255.255.255.255', port = 68;
    if (req.giaddr !== '0.0.0.0') { addr = req.giaddr; port = 67; }
    else if (req.ciaddr !== '0.0.0.0' && type !== MSG.NAK) addr = req.ciaddr;
    this.sock.send(pkt, port, addr, (err) => { if (err) this._log(tf`보내기 실패(${addr}): ${err.message}`, 'error'); });
  }

  _onMessage(buf, rinfo) {
    if (!this.running) return;
    const req = parsePacket(buf);
    if (!req || !req.type) return;
    // 다른 OS에서 0.0.0.0으로 받을 때: 다른 대역의 릴레이·갱신 요청은 무시
    if (req.giaddr !== '0.0.0.0' && !this._inSubnet(req.giaddr)) return;
    if (req.ciaddr !== '0.0.0.0' && !this._inSubnet(req.ciaddr) && req.type !== MSG.DISCOVER) return;
    const mac = req.mac;
    const name = req.hostname ? ` (${req.hostname})` : '';
    const now = Date.now();
    switch (req.type) {
      case MSG.DISCOVER: {
        const ip = this._pick(mac, req.requestedIp);
        if (!ip) { this._log(tf`${mac}${name}: 남은 IP가 없습니다.`, 'warn'); return; }
        const cur = this.leases.get(mac);
        this.leases.set(mac, { mac, ip, hostname: req.hostname || (cur && cur.hostname) || '', expires: Math.max(now + 60000, cur && cur.ip === ip ? cur.expires : 0), state: cur && cur.ip === ip && cur.state === 'bound' ? 'bound' : 'offered' });
        this._send(req, buildPacket(req, { type: MSG.OFFER, yiaddr: ip, options: this._options(MSG.OFFER) }), MSG.OFFER);
        this._log(`${mac}${name}: DISCOVER → OFFER ${ip}`);
        break;
      }
      case MSG.REQUEST: {
        if (req.serverId && req.serverId !== this.cfg.serverIp) {
          // 다른 DHCP 서버를 골랐다. 우리 쪽 제안은 거둔다.
          const cur = this.leases.get(mac);
          if (cur && cur.state === 'offered') this.leases.delete(mac);
          this._log(tf`${mac}${name}: 다른 DHCP 서버(${req.serverId})를 골랐습니다. 같은 망에 DHCP 서버가 또 있습니다.`, 'warn');
          return;
        }
        const ip = req.requestedIp || (req.ciaddr !== '0.0.0.0' ? req.ciaddr : '');
        if (!ip) return;
        if (this._free(ip, mac)) {
          const cur = this.leases.get(mac);
          this.leases.set(mac, { mac, ip, hostname: req.hostname || (cur && cur.hostname) || '', expires: now + this.cfg.leaseSecs * 1000, state: 'bound', since: (cur && cur.ip === ip && cur.since) || now });
          this._send(req, buildPacket(req, { type: MSG.ACK, yiaddr: ip, options: this._options(MSG.ACK) }), MSG.ACK);
          this._log(`${mac}${name}: REQUEST → ACK ${ip}`);
          this._changed();
        } else if (req.serverId === this.cfg.serverIp || (this._inSubnet(ip) && this._usedBy(ip))) {
          // 우리 제안을 고른 경우, 또는 우리 대역에서 남이 쓰는 주소를 달라는 경우에만 거절한다.
          this._send(req, buildPacket(req, { type: MSG.NAK, options: this._options(MSG.NAK) }), MSG.NAK);
          this._log(tf`${mac}${name}: REQUEST ${ip} → NAK (줄 수 없는 주소)`, 'warn');
        }
        break;
      }
      case MSG.DECLINE: {
        const ip = req.requestedIp;
        if (ip) {
          this.declined.set(ip, now + 10 * 60000);
          this._log(tf`${mac}${name}: ${ip} 주소가 이미 다른 장비에서 쓰이고 있다고 알려 왔습니다. 10분 동안 이 주소를 건너뜁니다.`, 'warn');
        }
        this.leases.delete(mac);
        this._changed();
        break;
      }
      case MSG.RELEASE: {
        const cur = this.leases.get(mac);
        if (cur) { this.leases.delete(mac); this._log(tf`${mac}${name}: ${cur.ip} 반납`); this._changed(); }
        break;
      }
      case MSG.INFORM: {
        this._send(req, buildPacket(req, { type: MSG.ACK, options: this._options(MSG.ACK).filter(([c]) => ![51, 58, 59].includes(c)) }), MSG.ACK);
        this._log(`${mac}${name}: INFORM → ACK`);
        break;
      }
      default:
        this._log(tf`${mac}: 알 수 없는 메시지 ${MSG_NAME[req.type] || req.type}`, 'warn');
    }
  }
}

// 어댑터 IP와 마스크로 기본 범위를 제안한다.
function suggest(address, netmask) {
  const ip = ipToInt(address), m = ipToInt(netmask || '255.255.255.0');
  const net = (ip & m) >>> 0, bcast = (net | (~m >>> 0)) >>> 0;
  const size = bcast - net - 1;
  let start, end;
  if (size >= 200) { start = net + 100; end = Math.min(net + 200, bcast - 1); }
  else { start = net + 1; end = bcast - 1; }
  if (ip >= start && ip <= end) {
    // 어댑터 IP가 범위 안이면 그 위쪽부터
    if (ip + 1 <= end) start = ip + 1; else end = ip - 1;
  }
  return { poolStart: intToIp(start), poolEnd: intToIp(end) };
}

module.exports = { DhcpServer, adapters, gatewayAdapters, parseRoutePrint, checkConfig, suggest, parsePacket, buildPacket, MSG, ipToInt, intToIp };
