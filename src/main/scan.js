'use strict';
const { tx, tf } = require('../i18n');
// 포트 스캔과 네트워크(호스트) 스캔
const net = require('net');
const dns = require('dns');
const os = require('os');
const { execFile } = require('child_process');

const SERVICES = {
  20: 'ftp-data', 21: 'ftp', 22: 'ssh', 23: 'telnet', 25: 'smtp', 53: 'dns', 67: 'dhcp', 69: 'tftp', 80: 'http',
  88: 'kerberos', 110: 'pop3', 111: 'rpcbind', 123: 'ntp', 135: 'msrpc', 137: 'netbios-ns', 139: 'netbios-ssn',
  143: 'imap', 161: 'snmp', 162: 'snmptrap', 179: 'bgp', 389: 'ldap', 443: 'https', 445: 'smb', 465: 'smtps',
  514: 'syslog', 515: 'printer', 548: 'afp', 554: 'rtsp', 587: 'submission', 623: 'ipmi', 631: 'ipp', 636: 'ldaps',
  873: 'rsync', 902: 'vmware', 993: 'imaps', 995: 'pop3s', 1080: 'socks', 1433: 'mssql', 1521: 'oracle',
  1723: 'pptp', 1883: 'mqtt', 2049: 'nfs', 2375: 'docker', 2376: 'docker-tls', 3000: 'http-alt', 3128: 'squid',
  3260: 'iscsi', 3306: 'mysql', 3389: 'rdp', 4369: 'epmd', 5000: 'http-alt', 5060: 'sip', 5432: 'postgresql',
  5601: 'kibana', 5672: 'amqp', 5900: 'vnc', 5985: 'winrm', 5986: 'winrm-https', 6379: 'redis', 6443: 'kube-api',
  7001: 'weblogic', 8000: 'http-alt', 8006: 'proxmox', 8080: 'http-proxy', 8081: 'http-alt', 8443: 'https-alt',
  8888: 'http-alt', 9000: 'http-alt', 9090: 'http-alt', 9100: 'jetdirect', 9200: 'elasticsearch', 9443: 'https-alt',
  10000: 'webmin', 11211: 'memcached', 27017: 'mongodb',
};

const COMMON_PORTS = [
  21, 22, 23, 25, 53, 80, 110, 111, 135, 139, 143, 161, 389, 443, 445, 465, 514, 587, 623, 636, 873, 902, 993, 995,
  1433, 1521, 1723, 1883, 2049, 2375, 3000, 3128, 3260, 3306, 3389, 5000, 5060, 5432, 5601, 5672, 5900, 5985, 5986,
  6379, 6443, 7001, 8000, 8006, 8080, 8081, 8443, 8888, 9000, 9090, 9100, 9200, 9443, 10000, 11211, 27017,
];

const DEFAULT_PROBE_PORTS = [22, 23, 80, 443, 445, 135, 139, 3389, 8080];

function parsePorts(spec) {
  const s = String(spec || '').trim();
  if (!s || s === 'common') return COMMON_PORTS.slice();
  const set = new Set();
  for (const part of s.split(/[,\s]+/)) {
    if (!part) continue;
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new Error(tf`포트 형식이 잘못되었습니다: ${part}`);
    let a = Number(m[1]);
    let b = m[2] ? Number(m[2]) : a;
    if (a > b) [a, b] = [b, a];
    if (a < 1 || b > 65535) throw new Error(tf`포트는 1~65535 사이여야 합니다: ${part}`);
    for (let x = a; x <= b; x++) set.add(x);
  }
  return [...set].sort((x, y) => x - y);
}

function ipToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) throw new Error(tf`IP 주소가 잘못되었습니다: ${ip}`);
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function intToIp(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

// "192.168.0.0/24", "192.168.0.1-254", "192.168.0.1-192.168.1.20", "10.0.0.5" 를 여러 개(쉼표) 받는다.
function parseRange(spec, max = 4096) {
  const out = [];
  for (const raw of String(spec || '').split(/[,\s]+/)) {
    const part = raw.trim();
    if (!part) continue;
    let start; let end;
    let m;
    if ((m = part.match(/^([\d.]+)\/(\d{1,2})$/))) {
      const bits = Number(m[2]);
      if (bits < 16 || bits > 32) throw new Error(tx('CIDR은 /16 ~ /32 범위만 지원합니다.'));
      const base = ipToInt(m[1]);
      const mask = bits === 32 ? 0xffffffff : (~((1 << (32 - bits)) - 1)) >>> 0;
      const net0 = (base & mask) >>> 0;
      const bcast = (net0 | (~mask >>> 0)) >>> 0;
      if (bits >= 31) { start = net0; end = bcast; } else { start = net0 + 1; end = bcast - 1; }
    } else if ((m = part.match(/^([\d.]+)-([\d.]+)$/))) {
      start = ipToInt(m[1]);
      if (m[2].includes('.')) end = ipToInt(m[2]);
      else {
        const last = Number(m[2]);
        if (last > 255) throw new Error(tf`범위가 잘못되었습니다: ${part}`);
        end = ((start & 0xffffff00) >>> 0) + last;
      }
    } else {
      start = end = ipToInt(part);
    }
    if (end < start) [start, end] = [end, start];
    for (let n = start; n <= end; n++) {
      out.push(intToIp(n));
      if (out.length > max) throw new Error(tf`한 번에 ${max}개 호스트까지 스캔할 수 있습니다.`);
    }
  }
  if (!out.length) throw new Error(tx('스캔할 IP 범위를 입력하세요.'));
  return out;
}

function localNetworks() {
  const list = [];
  const ifs = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifs)) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const bits = a.cidr ? Number(a.cidr.split('/')[1]) : 24;
      const useBits = Math.max(bits, 22); // 너무 넓은 대역은 /22로 줄인다
      const mask = (~((1 << (32 - useBits)) - 1)) >>> 0;
      const netAddr = intToIp((ipToInt(a.address) & mask) >>> 0);
      list.push({ name, address: a.address, cidr: `${netAddr}/${useBits}` });
    }
  }
  return list;
}

// 동시 실행 개수를 제한하는 작업 풀
async function pool(items, concurrency, worker, token) {
  let idx = 0;
  const runners = new Array(Math.min(concurrency, items.length)).fill(0).map(async () => {
    while (idx < items.length && !token.cancelled) {
      const i = idx++;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}

function probePort(host, port, timeout, grabBanner) {
  return new Promise((resolve) => {
    const started = Date.now();
    const sock = new net.Socket();
    let finished = false;
    let connected = false;
    let banner = '';
    let connectMs = 0;
    const finish = (state) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      sock.destroy();
      resolve({ port, state, banner: banner.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim().slice(0, 120), ms: connectMs || Date.now() - started });
    };
    // 연결 대기 시간 초과 = 응답 없음(필터링)
    let timer = setTimeout(() => finish(connected ? 'open' : 'filtered'), timeout);
    sock.once('connect', () => {
      connected = true;
      connectMs = Date.now() - started;
      if (!grabBanner) return finish('open');
      clearTimeout(timer);
      timer = setTimeout(() => finish('open'), 900);
      sock.on('data', (d) => { banner += d.toString('latin1'); if (banner.length > 80 || banner.includes('\n')) finish('open'); });
    });
    sock.once('close', () => finish(connected ? 'open' : 'closed'));
    sock.once('error', (err) => finish(connected ? 'open' : err.code === 'ECONNREFUSED' ? 'closed' : 'filtered'));
    sock.connect(port, host);
  });
}

async function resolveHost(host) {
  if (net.isIP(host)) return host;
  const r = await dns.promises.lookup(host, { family: 4 });
  return r.address;
}

async function portScan(params, onProgress, token) {
  const ports = parsePorts(params.ports);
  const ip = await resolveHost(String(params.host || '').trim());
  const timeout = Math.max(100, Number(params.timeout) || 1000);
  const concurrency = Math.min(1000, Math.max(1, Number(params.concurrency) || 200));
  const open = [];
  let done = 0; let closed = 0; let filtered = 0;
  let last = 0;
  const started = Date.now();
  await pool(ports, concurrency, async (port) => {
    const r = await probePort(ip, port, timeout, !!params.banner);
    done++;
    if (r.state === 'open') {
      const item = { port, service: SERVICES[port] || '', banner: r.banner, ms: r.ms };
      open.push(item);
      onProgress({ type: 'open', item });
    } else if (r.state === 'closed') closed++;
    else filtered++;
    const now = Date.now();
    if (now - last > 120 || done === ports.length) {
      last = now;
      onProgress({ type: 'progress', done, total: ports.length });
    }
  }, token);
  open.sort((a, b) => a.port - b.port);
  return { host: params.host, ip, total: ports.length, done, open, closed, filtered, cancelled: !!token.cancelled, seconds: (Date.now() - started) / 1000 };
}

function ping(ip, timeout) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const args = isWin
      ? ['-n', '1', '-w', String(timeout), ip]
      : ['-c', '1', '-W', String(Math.max(1, Math.round(timeout / 1000))), ip];
    const started = Date.now();
    execFile('ping', args, { timeout: timeout + 2000, windowsHide: true }, (err, stdout) => {
      const out = String(stdout || '');
      // Windows는 "대상 호스트에 연결할 수 없습니다" 에도 0을 돌려줄 수 있어 TTL 문자열로 판단한다.
      const alive = /ttl[=:]/i.test(out);
      const m = out.match(/(?:time|시간)[=<]\s*([\d.]+)\s*ms/i);
      resolve({ alive, ms: m ? Number(m[1]) : (alive ? Date.now() - started : null) });
    });
  });
}

function reverseDns(ip, timeout = 1500) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(''), timeout);
    dns.reverse(ip, (err, names) => {
      clearTimeout(t);
      resolve(!err && names && names[0] ? names[0] : '');
    });
  });
}

function arpTable() {
  return new Promise((resolve) => {
    const map = {};
    const isWin = process.platform === 'win32';
    const cmd = isWin ? 'arp' : 'ip';
    const args = isWin ? ['-a'] : ['neigh'];
    execFile(cmd, args, { timeout: 5000, windowsHide: true }, (err, stdout) => {
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const m = line.match(/(\d+\.\d+\.\d+\.\d+)\s+.*?([0-9a-f]{2}[-:][0-9a-f]{2}[-:][0-9a-f]{2}[-:][0-9a-f]{2}[-:][0-9a-f]{2}[-:][0-9a-f]{2})/i);
        if (m) map[m[1]] = m[2].replace(/-/g, ':').toUpperCase();
      }
      resolve(map);
    });
  });
}

async function networkScan(params, onProgress, token) {
  const ips = parseRange(params.range);
  const timeout = Math.max(200, Number(params.timeout) || 800);
  const concurrency = Math.min(256, Math.max(1, Number(params.concurrency) || 64));
  const probePorts = params.ports ? parsePorts(params.ports).slice(0, 50) : DEFAULT_PROBE_PORTS;
  const usePing = params.ping !== false;
  const hosts = [];
  let done = 0; let last = 0;
  const started = Date.now();

  await pool(ips, concurrency, async (ip) => {
    let alive = false; let ms = null;
    const openPorts = [];
    if (usePing) {
      const r = await ping(ip, timeout);
      if (r.alive) { alive = true; ms = r.ms; }
    }
    if (!token.cancelled) {
      const results = await Promise.all(probePorts.map((port) => probePort(ip, port, timeout, false)));
      for (const r of results) {
        if (r.state === 'open') { openPorts.push(r.port); alive = true; if (ms == null) ms = r.ms; }
        else if (r.state === 'closed') { alive = true; if (ms == null) ms = r.ms; } // 거부 응답 = 호스트 있음
      }
    }
    done++;
    if (alive) {
      const host = { ip, ms, ports: openPorts, hostname: '', mac: '' };
      hosts.push(host);
      onProgress({ type: 'host', host });
      if (params.resolveNames !== false) {
        reverseDns(ip).then((name) => {
          if (name) { host.hostname = name; onProgress({ type: 'update', host }); }
        });
      }
    }
    const now = Date.now();
    if (now - last > 150 || done === ips.length) {
      last = now;
      onProgress({ type: 'progress', done, total: ips.length });
    }
  }, token);

  const arp = await arpTable();
  for (const h of hosts) {
    if (arp[h.ip]) { h.mac = arp[h.ip]; onProgress({ type: 'update', host: h }); }
  }
  hosts.sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));
  return { total: ips.length, done, hosts, cancelled: !!token.cancelled, seconds: (Date.now() - started) / 1000 };
}

module.exports = { parsePorts, parseRange, portScan, networkScan, localNetworks, COMMON_PORTS, SERVICES };
