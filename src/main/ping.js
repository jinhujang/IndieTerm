'use strict';
const { tx, tf } = require('../i18n');
// Ping 모니터: 여러 IP를 동시에 계속 ping 하고 결과를 화면으로 보낸다.
// Windows에서는 시스템 ping.exe -t 를 호스트마다 하나씩 띄우고 출력 줄을 읽는다.
// (한국어·영어 Windows 모두 성공 줄에는 'TTL=' 이 있고, 시간은 '=12ms' 또는 '<1ms' 로 나온다.)
const { spawn } = require('child_process');
const dns = require('dns');
const net = require('net');
const { EventEmitter } = require('events');

const MAX_HOSTS = 256;

// "192.168.0.1-20", "192.168.0.0/28", "10.0.0.5 10.0.0.9", "router.local" → 대상 목록
function expandTargets(text) {
  const out = [];
  const tokens = String(text || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  const ipToInt = (ip) => ip.split('.').reduce((a, b) => (a << 8) + Number(b), 0) >>> 0;
  const intToIp = (n) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
  for (const t of tokens) {
    let m;
    if ((m = t.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/)) && net.isIPv4(m[1])) {
      const bits = Number(m[2]);
      if (bits < 22 || bits > 32) throw new Error(tf`${t}: 대역은 /22 ~ /32 까지만 넣을 수 있습니다.`);
      const size = 2 ** (32 - bits);
      const base = (ipToInt(m[1]) & ~(size - 1)) >>> 0;
      const from = size > 2 ? 1 : 0;
      const to = size > 2 ? size - 2 : size - 1;
      for (let i = from; i <= to; i++) out.push(intToIp((base + i) >>> 0));
    } else if ((m = t.match(/^(\d+\.\d+\.\d+\.)(\d+)-(\d+)$/)) && net.isIPv4(m[1] + m[2])) {
      const a = Number(m[2]); const b = Number(m[3]);
      if (b < a || b > 255) throw new Error(tf`${t}: 범위가 잘못되었습니다.`);
      for (let i = a; i <= b; i++) out.push(m[1] + i);
    } else if ((m = t.match(/^(\d+\.\d+\.\d+\.\d+)-(\d+\.\d+\.\d+\.\d+)$/)) && net.isIPv4(m[1]) && net.isIPv4(m[2])) {
      const a = ipToInt(m[1]); const b = ipToInt(m[2]);
      if (b < a || b - a > 1023) throw new Error(tf`${t}: 범위가 잘못되었거나 너무 큽니다.`);
      for (let i = a; i <= b; i++) out.push(intToIp(i));
    } else if (/^[\w.\-:]+$/.test(t)) {
      out.push(t);
    } else {
      throw new Error(tf`알 수 없는 형식: ${t}`);
    }
    if (out.length > MAX_HOSTS) throw new Error(tf`한 번에 ${MAX_HOSTS}개까지만 모니터링할 수 있습니다.`);
  }
  return [...new Set(out)];
}

// ping 출력 한 줄 해석. 결과가 아닌 줄이면 null.
function parseLine(line, state) {
  const l = String(line || '').trim();
  if (!l) return null;
  if (!state.headerSeen) { state.headerSeen = true; return null; } // "Pinging x ..." / "x 32바이트 데이터 사용:" / "PING x (...)"
  if (state.stats || /statistics|통계|packets transmitted|패킷: 보냄/i.test(l)) { state.stats = true; return null; }
  if (/^(control-c|\^c)/i.test(l)) return null;
  // 리눅스는 같은 순번이 두 줄(From ... / no answer yet)로 나올 수 있다.
  const seq = l.match(/icmp_seq=(\d+)/);
  if (seq) { if (state.lastSeq === seq[1]) return null; state.lastSeq = seq[1]; }
  const ttl = l.match(/ttl[=:]\s*(\d+)/i);
  if (ttl) {
    const t = l.match(/[=<]\s*([\d.]+)\s*ms/i);
    const lt = /<\s*1\s*ms/i.test(l);
    return { ok: true, rtt: t ? (lt ? 0.5 : Number(t[1])) : null, ttl: Number(ttl[1]) };
  }
  // 리눅스 ping -O: "no answer yet for icmp_seq=3"
  if (/^From |^Request|^요청|no answer|unreachable|도달할 수 없|General failure|일반 오류|transmit failed|전송하지 못|TTL expired|TTL이 만료|timed out|시간이 만료/i.test(l)) {
    return { ok: false, text: l };
  }
  // 그 밖의 줄(로케일 차이)은 실패로 본다. 단 빈 결과 줄은 무시.
  return { ok: false, text: l };
}

class PingMonitor extends EventEmitter {
  constructor() {
    super();
    this.mons = new Map(); // monId -> { hosts: Map(host -> worker) }
  }

  start(monId, hosts, opts = {}) {
    this.stop(monId);
    const list = (hosts || []).slice(0, MAX_HOSTS);
    if (!list.length) throw new Error(tx('모니터링할 IP를 입력하세요.'));
    const mon = { hosts: new Map(), timeout: Math.max(200, Math.min(10000, Number(opts.timeout) || 1000)), size: Math.max(0, Math.min(1400, Number(opts.size) || 32)) };
    this.mons.set(monId, mon);
    list.forEach((h, i) => setTimeout(() => { if (this.mons.get(monId) === mon) this._startHost(monId, mon, h); }, i * 15));
    return { hosts: list };
  }

  _emit(monId, host, r) {
    this.emit('result', { monId, host, ts: Date.now(), ...r });
  }

  async _startHost(monId, mon, host) {
    const w = { host, proc: null, ip: '', retry: null, stopped: false };
    mon.hosts.set(host, w);
    const run = async () => {
      if (w.stopped) return;
      let ip = host;
      if (!net.isIP(host)) {
        try {
          ip = (await dns.promises.lookup(host, { family: 4 })).address;
        } catch {
          this._emit(monId, host, { ok: false, text: tx('이름을 찾을 수 없습니다.'), resolveFailed: true });
          w.retry = setTimeout(run, 5000);
          return;
        }
      }
      if (w.stopped) return;
      w.ip = ip;
      this._emit(monId, host, { info: true, ip });
      const win = process.platform === 'win32';
      const args = win
        ? ['-t', '-w', String(mon.timeout), '-l', String(mon.size), ...(net.isIPv6(ip) ? ['-6'] : ['-4']), ip]
        : ['-n', '-O', '-i', '1', '-W', String(Math.max(1, Math.round(mon.timeout / 1000))), '-s', String(mon.size), ip];
      const proc = spawn(win ? 'ping.exe' : 'ping', args, { windowsHide: true, env: { ...process.env, LANG: 'C', LC_ALL: 'C' } });
      w.proc = proc;
      const state = { headerSeen: false, stats: false };
      let buf = '';
      // Windows ping 은 콘솔 코드 페이지(한국어 Windows는 CP949)로 출력한다.
      let decoder = null;
      try { decoder = new TextDecoder(win ? 'euc-kr' : 'utf-8'); } catch { decoder = null; }
      const onData = (d) => {
        buf += decoder ? decoder.decode(d, { stream: true }) : d.toString('latin1');
        let i;
        while ((i = buf.search(/\r?\n/)) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + (buf[i] === '\r' && buf[i + 1] === '\n' ? 2 : 1));
          const r = parseLine(line, state);
          if (r && !w.stopped) this._emit(monId, host, r);
        }
      };
      proc.stdout.on('data', onData);
      proc.stderr.on('data', onData);
      proc.on('error', (e) => {
        if (w.stopped) return;
        this._emit(monId, host, { ok: false, text: tf`ping을 실행할 수 없습니다: ${e.message}` });
      });
      proc.on('exit', () => {
        if (w.stopped) return;
        // ping 이 스스로 끝났으면(이름 오류, 네트워크 끊김 등) 잠시 뒤 다시 시작
        w.retry = setTimeout(run, 3000);
      });
    };
    run();
  }

  stop(monId) {
    const mon = this.mons.get(monId);
    if (!mon) return;
    this.mons.delete(monId);
    for (const w of mon.hosts.values()) {
      w.stopped = true;
      clearTimeout(w.retry);
      if (w.proc) { try { w.proc.kill(); } catch { /* ignore */ } }
    }
  }

  stopAll() {
    for (const id of [...this.mons.keys()]) this.stop(id);
  }
}

module.exports = { PingMonitor, expandTargets, parseLine, MAX_HOSTS };
