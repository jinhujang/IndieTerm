'use strict';
const { tx, tf } = require('../i18n');
// SSH / 텔넷 연결 관리
const fs = require('fs');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');
const { Client } = require('ssh2');
const { TelnetClient } = require('./telnet');
const { FtpSession } = require('./ftp');
const rdp = require('./rdp');
const localshell = require('./localshell');
const sftpOps = require('./sftp');
const { SessionLogger } = require('./sessionlog');

let SerialPortLib = null;
function loadSerial() {
  if (!SerialPortLib) SerialPortLib = require('serialport');
  return SerialPortLib;
}

// 연결된 COM 포트 목록 (USB-시리얼 변환기 이름 포함)
async function listSerialPorts() {
  const { SerialPort } = loadSerial();
  let ports = [];
  try { ports = await SerialPort.list(); } catch { ports = []; } // 목록을 못 읽어도 포트 이름은 직접 입력할 수 있다
  const num = (p) => { const m = /(\d+)$/.exec(p.path || ''); return m ? Number(m[1]) : 0; };
  return ports
    .map((p) => ({
      path: p.path,
      label: [p.friendlyName || p.manufacturer || '', p.serialNumber ? `S/N ${p.serialNumber}` : ''].filter(Boolean).join(' · '),
      vendorId: p.vendorId || '', productId: p.productId || '',
    }))
    .sort((a, b) => a.path.replace(/\d+$/, '').localeCompare(b.path.replace(/\d+$/, '')) || num(a) - num(b));
}

// 오래된 네트워크 장비 접속을 위해 예전 알고리즘도 뒤쪽 순위로 허용한다.
const LEGACY_ALGORITHMS = {
  kex: { append: ['diffie-hellman-group14-sha1', 'diffie-hellman-group-exchange-sha1', 'diffie-hellman-group1-sha1'] },
  cipher: { append: ['aes128-cbc', 'aes192-cbc', 'aes256-cbc', '3des-cbc'] },
  serverHostKey: { append: ['ssh-rsa', 'ssh-dss'] },
  hmac: { append: ['hmac-sha1'] },
};

function keyType(keyBuf) {
  try {
    const len = keyBuf.readUInt32BE(0);
    return keyBuf.subarray(4, 4 + len).toString('ascii');
  } catch {
    return 'unknown';
  }
}

function fingerprint(keyBuf) {
  return 'SHA256:' + crypto.createHash('sha256').update(keyBuf).digest('base64').replace(/=+$/, '');
}

class ConnectionManager {
  constructor(store, send) {
    this.store = store;
    this.send = send; // (channel, payload) => void
    this.conns = new Map();
    this.pendingHostKey = new Map();
    this.reqSeq = 0;
  }

  // ---------- 출력 묶음 전송 (IPC 부하 감소) ----------
  _emitData(conn, text) {
    if (!text) return;
    if (conn.logger) conn.logger.write(text);
    conn.outBuf += text;
    if (!conn.flushTimer) {
      conn.flushTimer = setTimeout(() => {
        conn.flushTimer = null;
        const data = conn.outBuf;
        conn.outBuf = '';
        if (data) this.send('conn:data', { id: conn.id, data });
      }, 8);
    }
  }

  _flush(conn) {
    if (!conn) return;
    if (conn.flushTimer) { clearTimeout(conn.flushTimer); conn.flushTimer = null; }
    if (conn.outBuf) { this.send('conn:data', { id: conn.id, data: conn.outBuf }); conn.outBuf = ''; }
  }

  _status(id, status, message, conn) {
    this._flush(conn);
    if (conn && conn.logger && (status === 'closed' || status === 'error')) conn.logger.end(message);
    this.send('conn:status', { id, status, message: message || '' });
  }

  // 작업 기록(txt) 시작. 설정에서 끈 경우나 폴더를 만들 수 없으면 조용히 넘어간다.
  _startLog(conn, p, username) {
    const st = (this.store.data && this.store.data.settings) || {};
    if (!st.sessionLog || p.noLog) return null;
    const dir = st.sessionLogDir || (this.defaultLogDir ? this.defaultLogDir() : null);
    if (!dir) return null;
    try {
      conn.logger = new SessionLogger({ dir, name: p.label || p.name || p.host, protocol: p.protocol, host: conn.host, port: conn.port, username });
      return conn.logger.file;
    } catch (e) {
      this._emitData(conn, tf`\x1b[33m작업 기록 파일을 만들 수 없습니다: ${e.message}\x1b[0m\r\n`);
      return null;
    }
  }

  answerHostKey(reqId, accept) {
    const r = this.pendingHostKey.get(reqId);
    if (r) {
      this.pendingHostKey.delete(reqId);
      r(!!accept);
    }
  }

  _askHostKey(info) {
    const reqId = ++this.reqSeq;
    return new Promise((resolve) => {
      this.pendingHostKey.set(reqId, resolve);
      this.send('hostkey:ask', { reqId, ...info });
    });
  }

  _resolveAuth(p) {
    let auth = { username: p.username || '', password: p.password || '', keyPath: p.keyPath || '', passphrase: p.passphrase || '' };
    if (p.credentialId) {
      const c = this.store.resolveCredential(p.credentialId);
      if (c) auth = c;
    } else if (!auth.password && !auth.keyPath && p.serverId) {
      // 계정 세트 없이 세션에만 저장된 비밀번호
      const pw = this.store.serverPassword(p.serverId);
      if (pw) auth.password = pw;
    }
    return auth;
  }

  async open(p) {
    const id = String(p.id);
    this.close(id);
    if (p.protocol === 'telnet') return this._openTelnet(id, p);
    if (p.protocol === 'ftp' || p.protocol === 'ftps') return this._openFtp(id, p);
    if (p.protocol === 'rdp') return this._openRdp(id, p);
    if (p.protocol === 'local') return this._openLocal(id, p);
    if (p.protocol === 'serial') return this._openSerial(id, p);
    return this._openSsh(id, p);
  }

  _openSsh(id, p) {
    const auth = this._resolveAuth(p);
    if (!auth.username) return Promise.resolve({ ok: false, needAuth: true, error: tx('사용자명이 필요합니다.') });
    const host = p.host;
    const port = Number(p.port) || 22;
    const client = new Client();
    const conn = {
      id, type: 'ssh', client, stream: null, sftp: null, sftpPromise: null,
      host, port, username: auth.username, outBuf: '', flushTimer: null, closed: false,
    };
    this.conns.set(id, conn);
    this._status(id, 'connecting', tf`${auth.username}@${host}:${port} 접속 중...`);

    const cfg = {
      host, port,
      username: auth.username,
      readyTimeout: 20000,
      keepaliveInterval: 30000,
      keepaliveCountMax: 4,
      tryKeyboard: true,
      algorithms: LEGACY_ALGORITHMS,
      hostVerifier: (key, verify) => {
        const fp = fingerprint(key);
        const type = keyType(key);
        const known = this.store.getHostKey(host, port);
        if (known && known.fingerprint === fp) return verify(true);
        this._askHostKey({ host, port, keyType: type, fingerprint: fp, previous: known ? known.fingerprint : null })
          .then((ok) => {
            if (ok) this.store.setHostKey(host, port, { keyType: type, fingerprint: fp, savedAt: new Date().toISOString() });
            verify(ok);
          });
      },
    };
    if (auth.password) cfg.password = auth.password;
    if (auth.keyPath) {
      try {
        cfg.privateKey = fs.readFileSync(auth.keyPath);
        if (auth.passphrase) cfg.passphrase = auth.passphrase;
      } catch (e) {
        this.conns.delete(id);
        return Promise.resolve({ ok: false, error: tf`키 파일을 읽을 수 없습니다: ${e.message}` });
      }
    }
    if (!cfg.password && !cfg.privateKey) {
      this.conns.delete(id);
      return Promise.resolve({ ok: false, needAuth: true, error: tx('비밀번호가 필요합니다.') });
    }

    return new Promise((resolve) => {
      let settled = false;
      const done = (r) => { if (!settled) { settled = true; resolve(r); } };

      client.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
        finish(prompts.map(() => auth.password || ''));
      });

      client.on('ready', () => {
        client.shell({ term: 'xterm-256color', cols: p.cols || 80, rows: p.rows || 24 }, (err, stream) => {
          if (err) {
            this._status(id, 'error', err.message);
            client.end();
            return done({ ok: false, error: err.message });
          }
          conn.stream = stream;
          const logFile = this._startLog(conn, p, auth.username);
          const dec = new StringDecoder('utf8');
          const decErr = new StringDecoder('utf8');
          stream.on('data', (d) => this._emitData(conn, dec.write(d)));
          stream.stderr.on('data', (d) => this._emitData(conn, decErr.write(d)));
          stream.on('close', () => client.end());
          conn.opened = true;
          this._status(id, 'connected', `${auth.username}@${host}:${port}`);
          done({ ok: true, protocol: 'ssh', username: auth.username, logFile });
        });
      });

      client.on('error', (err) => {
        const msg = err.level === 'client-authentication'
          ? tx('인증에 실패했습니다. 사용자명과 비밀번호를 확인하세요.')
          : err.message;
        if (!settled) {
          this.conns.delete(id);
          done({ ok: false, error: msg, authFailed: err.level === 'client-authentication' });
        } else if (conn.opened) {
          this._status(id, 'error', msg, conn);
        }
      });

      client.on('close', () => {
        if (conn.closed) return;
        conn.closed = true;
        if (this.conns.get(id) === conn) this.conns.delete(id);
        if (conn.opened) this._status(id, 'closed', tx('연결이 끊어졌습니다.'), conn);
        else done({ ok: false, error: tx('서버가 연결을 닫았습니다.') });
      });

      try {
        client.connect(cfg);
      } catch (e) {
        this.conns.delete(id);
        done({ ok: false, error: e.message });
      }
    });
  }

  _openTelnet(id, p) {
    const auth = this._resolveAuth(p);
    const host = p.host;
    const port = Number(p.port) || 23;
    const tc = new TelnetClient();
    tc.cols = p.cols || 80;
    tc.rows = p.rows || 24;
    const conn = {
      id, type: 'telnet', client: tc, host, port, outBuf: '', flushTimer: null, closed: false,
      // 저장된 자격증명이 있으면 login:/Password: 프롬프트에 자동 입력
      autoLogin: auth.username ? { user: auth.username, pass: auth.password, userSent: false, passSent: false, tail: '' } : null,
    };
    this.conns.set(id, conn);
    this._status(id, 'connecting', tf`${host}:${port} 텔넷 접속 중...`);
    const dec = new StringDecoder('utf8');

    return new Promise((resolve) => {
      let settled = false;
      const done = (r) => { if (!settled) { settled = true; resolve(r); } };
      tc.on('ready', () => {
        conn.opened = true;
        const logFile = this._startLog(conn, p, auth.username);
        this._status(id, 'connected', `telnet ${host}:${port}`);
        done({ ok: true, protocol: 'telnet', logFile });
      });
      tc.on('data', (buf) => {
        const text = dec.write(buf);
        this._emitData(conn, text);
        const al = conn.autoLogin;
        if (al && !(al.userSent && al.passSent)) {
          al.tail = (al.tail + text).slice(-200);
          if (!al.userSent && /(login|username|user name)\s*:\s*$/i.test(al.tail)) {
            al.userSent = true; al.tail = '';
            tc.write(al.user + '\r');
          } else if (!al.passSent && al.pass && /password\s*:\s*$/i.test(al.tail)) {
            al.passSent = true; al.userSent = true; al.tail = '';
            tc.write(al.pass + '\r');
          }
        }
      });
      tc.on('error', (err) => {
        if (!settled) {
          this.conns.delete(id);
          done({ ok: false, error: err.message });
        } else if (conn.opened) this._status(id, 'error', err.message, conn);
      });
      tc.on('close', () => {
        if (conn.closed) return;
        conn.closed = true;
        if (this.conns.get(id) === conn) this.conns.delete(id);
        if (conn.opened) this._status(id, 'closed', tx('연결이 끊어졌습니다.'), conn);
        else done({ ok: false, error: tx('연결할 수 없습니다.') });
      });
      tc.connect({ host, port });
    });
  }

  // ---------- FTP / FTPS ----------
  async _openFtp(id, p) {
    const auth = this._resolveAuth(p);
    const opt = p.options || {};
    const host = p.host;
    const port = Number(p.port) || (opt.implicit ? 990 : 21);
    const conn = { id, type: 'ftp', host, port, outBuf: '', flushTimer: null, closed: false, username: auth.username || 'anonymous' };
    const log = (line) => {
      if (conn.closed) return;
      if (!/^[<>]/.test(line)) return; // 명령과 응답만 보여 준다
      const color = line.startsWith('>') ? '\x1b[36m' : line.startsWith('<') ? '\x1b[0m' : '\x1b[90m';
      this._emitData(conn, color + line.replace(/\r?\n/g, '\r\n') + '\x1b[0m\r\n');
    };
    const session = new FtpSession({
      host, port, user: auth.username, password: auth.password,
      secure: p.protocol === 'ftps' ? (opt.implicit ? 'implicit' : true) : false,
      ignoreCert: !!opt.ignoreCert,
    }, log);
    conn.session = session;
    this.conns.set(id, conn);
    try {
      await session.connect();
    } catch (e) {
      this.conns.delete(id);
      session.close();
      const code = e && e.code;
      const authFailed = code === 530;
      return { ok: false, authFailed, error: authFailed ? tx('로그인에 실패했습니다. 사용자명과 비밀번호를 확인하세요.') : (e.message || String(e)) };
    }
    conn.opened = true;
    if (opt.path) { try { session.home = await session.realpath(opt.path); } catch { /* ignore */ } }
    this._emitData(conn, tf`\x1b[32m${p.protocol.toUpperCase()} ${conn.username}@${host}:${port} 접속됨. 왼쪽 '파일' 탭에서 파일을 관리하세요.\x1b[0m\r\n`);
    this._status(id, 'connected', `${p.protocol} ${host}:${port}`, conn);
    return { ok: true, protocol: p.protocol, username: conn.username };
  }

  // ---------- 원격 데스크톱 ----------
  async _openRdp(id, p) {
    const auth = this._resolveAuth(p);
    const conn = { id, type: 'rdp', host: p.host, port: Number(p.port) || 3389, outBuf: '', flushTimer: null, closed: false };
    this.conns.set(id, conn);
    let launched;
    try {
      launched = await rdp.launch({
        host: p.host, port: conn.port, username: auth.username, password: auth.password, options: p.options,
      }, (m) => this._emitData(conn, `\x1b[33m${m}\x1b[0m\r\n`));
    } catch (e) {
      this.conns.delete(id);
      return { ok: false, error: e.message };
    }
    const { proc, cleanup } = launched;
    conn.proc = proc;
    if (proc.stdout) proc.stdout.on('data', (d) => this._emitData(conn, '\x1b[90m' + String(d).replace(/\r?\n/g, '\r\n') + '\x1b[0m'));
    if (proc.stderr) proc.stderr.on('data', (d) => this._emitData(conn, '\x1b[90m' + String(d).replace(/\r?\n/g, '\r\n') + '\x1b[0m'));
    conn.opened = true;
    proc.on('exit', (code) => {
      cleanup();
      if (conn.closed) return;
      conn.closed = true;
      if (this.conns.get(id) === conn) this.conns.delete(id);
      this._status(id, 'closed', tf`원격 데스크톱 창이 닫혔습니다${code ? tf` (코드 ${code})` : ''}.`, conn);
    });
    this._emitData(conn, tf`\x1b[32m원격 데스크톱 창을 열었습니다: ${auth.username ? auth.username + '@' : ''}${p.host}:${conn.port}\x1b[0m\r\n\x1b[90m이 탭을 닫으면 원격 데스크톱 창도 닫힙니다.\x1b[0m\r\n`);
    if ((p.options || {}).windowMode !== 'window') {
      this._emitData(conn, '\x1b[90m' + tx('전체 화면으로 열었습니다. 마우스를 화면 맨 위 가운데로 올리면 연결 막대(최소화·창 모드·닫기)가 나옵니다. Ctrl+Alt+Break로 창 모드와 전체 화면을 오갑니다.') + '\x1b[0m\r\n');
    }
    this._status(id, 'connected', `rdp ${p.host}`, conn);
    return { ok: true, protocol: 'rdp', username: auth.username };
  }

  // ---------- 시리얼 (COM 포트) ----------
  _openSerial(id, p) {
    const o = p.options || {};
    let SerialPort;
    try { ({ SerialPort } = loadSerial()); } catch (e) { return Promise.resolve({ ok: false, error: tf`시리얼 모듈을 불러올 수 없습니다: ${e.message}` }); }
    let pathName = String(p.host || '').trim();
    if (!pathName) return Promise.resolve({ ok: false, error: tx('COM 포트를 고르세요.') });
    // COM10 이상은 \\.\COM10 형식이 필요하다 (serialport가 처리하지만 확실히).
    if (process.platform === 'win32' && /^COM\d{2,}$/i.test(pathName)) pathName = `\\\\.\\${pathName.toUpperCase()}`;
    const baudRate = Number(o.baudRate) || 9600;
    const conn = {
      id, type: 'serial', host: p.host, port: baudRate, outBuf: '', flushTimer: null, closed: false,
      newline: o.newline || 'cr', localEcho: !!o.localEcho, port_: null,
    };
    this.conns.set(id, conn);
    const dec = new StringDecoder('utf8');
    return new Promise((resolve) => {
      let settled = false;
      const done = (r) => { if (!settled) { settled = true; resolve(r); } };
      let sp;
      try {
        sp = new SerialPort({
          path: pathName, baudRate,
          dataBits: Number(o.dataBits) || 8,
          parity: o.parity || 'none',
          stopBits: Number(o.stopBits) || 1,
          rtscts: o.flowControl === 'rtscts',
          xon: o.flowControl === 'xonxoff', xoff: o.flowControl === 'xonxoff',
          autoOpen: false,
        });
      } catch (e) {
        this.conns.delete(id);
        return done({ ok: false, error: e.message });
      }
      conn.port_ = sp;
      sp.on('data', (buf) => this._emitData(conn, dec.write(buf)));
      sp.on('error', (err) => {
        if (!conn.opened) return;
        if (!conn.closed) this._status(id, 'error', tf`시리얼 오류: ${err.message}`, conn);
      });
      sp.on('close', (err) => {
        if (conn.closed) return;
        conn.closed = true;
        if (this.conns.get(id) === conn) this.conns.delete(id);
        if (conn.opened) this._status(id, 'closed', err && err.disconnected ? tx('COM 포트가 분리되었습니다.') : tx('시리얼 연결이 닫혔습니다.'), conn);
      });
      sp.open((err) => {
        if (err) {
          this.conns.delete(id);
          let msg = err.message || String(err);
          if (/access denied|EBUSY|resource busy/i.test(msg)) msg = tf`${p.host}를 다른 프로그램이 쓰고 있습니다. 다른 터미널 프로그램을 닫고 다시 시도하세요. (${msg})`;
          else if (/file not found|ENOENT|cannot find|no such file/i.test(msg)) msg = tf`${p.host}를 찾을 수 없습니다. 케이블 연결과 장치 관리자의 COM 번호를 확인하세요. (${msg})`;
          return done({ ok: false, error: msg });
        }
        conn.opened = true;
        const parityShort = { none: 'N', even: 'E', odd: 'O', mark: 'M', space: 'S' }[o.parity || 'none'] || 'N';
        const desc = `${p.host} ${baudRate} ${Number(o.dataBits) || 8}${parityShort}${Number(o.stopBits) || 1}`;
        const logFile = this._startLog(conn, { ...p, host: p.host }, '');
        this._emitData(conn, tf`\x1b[32m${desc} 열림. 아무 키나 누르거나 Enter를 눌러 장비 프롬프트를 확인하세요.\x1b[0m\r\n`);
        this._status(id, 'connected', desc, conn);
        done({ ok: true, protocol: 'serial', logFile, desc });
      });
    });
  }

  sendBreak(id, ms = 300) {
    const c = this.conns.get(String(id));
    if (!c || c.type !== 'serial' || !c.port_) return false;
    c.port_.set({ brk: true }, () => setTimeout(() => c.port_ && c.port_.set({ brk: false }, () => {}), ms));
    return true;
  }

  // ---------- 로컬 셸 ----------
  async _openLocal(id, p) {
    let spawned;
    try {
      spawned = localshell.spawnShell(p.shell, p.cols, p.rows);
    } catch (e) {
      return { ok: false, error: tf`셸을 실행할 수 없습니다: ${e.message}` };
    }
    const { proc, shell } = spawned;
    const conn = { id, type: 'local', proc, outBuf: '', flushTimer: null, closed: false, opened: true };
    this.conns.set(id, conn);
    proc.onData((d) => this._emitData(conn, d));
    proc.onExit(({ exitCode }) => {
      if (conn.closed) return;
      conn.closed = true;
      if (this.conns.get(id) === conn) this.conns.delete(id);
      this._status(id, 'closed', tf`${shell.label}이(가) 종료되었습니다${exitCode ? tf` (코드 ${exitCode})` : ''}.`, conn);
    });
    this._status(id, 'connected', shell.label);
    return { ok: true, protocol: 'local', shell: shell.id, label: shell.label };
  }

  write(id, data) {
    const c = this.conns.get(String(id));
    if (!c) return;
    if (c.type === 'ssh' && c.stream) c.stream.write(data);
    else if (c.type === 'telnet') c.client.write(data);
    else if (c.type === 'local') { try { c.proc.write(data); } catch { /* 종료됨 */ } }
    else if (c.type === 'serial' && c.port_) {
      let out = String(data);
      if (c.newline === 'crlf') out = out.replace(/\r(?!\n)/g, '\r\n');
      else if (c.newline === 'lf') out = out.replace(/\r\n?/g, '\n');
      c.port_.write(out);
      if (c.localEcho) this._emitData(c, out.replace(/\r\n|\r|\n/g, '\r\n'));
    }
  }

  resize(id, cols, rows) {
    const c = this.conns.get(String(id));
    if (!c || !cols || !rows) return;
    if (c.type === 'ssh' && c.stream) c.stream.setWindow(rows, cols, 0, 0);
    else if (c.type === 'telnet') c.client.resize(cols, rows);
    else if (c.type === 'local') { try { c.proc.resize(cols, rows); } catch { /* 종료됨 */ } }
  }

  close(id) {
    const c = this.conns.get(String(id));
    if (!c) return;
    c.closed = true;
    this.conns.delete(String(id));
    if (c.logger) { this._flush(c); c.logger.end(tx('탭 닫음')); }
    try {
      if (c.type === 'ssh' || c.type === 'telnet') c.client.end();
      else if (c.type === 'ftp') c.session.close();
      else if (c.type === 'rdp') c.proc.kill();
      else if (c.type === 'local') c.proc.kill();
      else if (c.type === 'serial' && c.port_ && c.port_.isOpen) c.port_.close(() => {});
    } catch { /* ignore */ }
  }

  closeAll() {
    for (const id of [...this.conns.keys()]) this.close(id);
  }

  getSftp(id) {
    const c = this.conns.get(String(id));
    if (!c || c.type !== 'ssh') return Promise.reject(new Error(tx('SSH 연결이 아닙니다.')));
    if (c.sftp) return Promise.resolve(c.sftp);
    if (!c.sftpPromise) {
      c.sftpPromise = new Promise((resolve, reject) => {
        c.client.sftp((err, sftp) => {
          if (err) { c.sftpPromise = null; return reject(new Error(tx('SFTP를 열 수 없습니다: ') + err.message)); }
          c.sftp = sftp;
          sftp.on('close', () => { c.sftp = null; c.sftpPromise = null; });
          resolve(sftp);
        });
      });
    }
    return c.sftpPromise;
  }

  // 파일 탐색기용: SFTP와 FTP를 같은 모양으로 감싼다.
  async getFiles(id) {
    const c = this.conns.get(String(id));
    if (c && c.type === 'ftp') {
      const f = c.session;
      return {
        realpath: (d) => f.realpath(d),
        list: (d) => f.list(d),
        mkdir: (d) => f.mkdir(d),
        rename: (a, b) => f.rename(a, b),
        remove: (pth) => f.removeRecursive(pth),
        upload: (src, dir, prog, tok) => f.upload(src, dir, prog, tok),
        download: (src, dir, prog, tok) => f.download(src, dir, prog, tok),
      };
    }
    const sftp = await this.getSftp(id);
    return {
      realpath: (d) => sftpOps.realpath(sftp, d),
      list: (d) => sftpOps.list(sftp, d),
      mkdir: (d) => sftpOps.mkdir(sftp, d),
      rename: (a, b) => sftpOps.rename(sftp, a, b),
      remove: (pth) => sftpOps.removeRecursive(sftp, pth),
      upload: (src, dir, prog, tok) => sftpOps.upload(sftp, src, dir, prog, tok),
      download: (src, dir, prog, tok) => sftpOps.download(sftp, src, dir, prog, tok),
    };
  }
}

module.exports = { ConnectionManager, fingerprint, listSerialPorts };
