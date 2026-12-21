'use strict';
const { tx, tf } = require('../i18n');
// 간단한 텔넷 클라이언트 (RFC 854). ECHO, SGA, BINARY, TTYPE, NAWS 옵션을 처리한다.
const net = require('net');
const { EventEmitter } = require('events');

const IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251, SB = 250, SE = 240;
const OPT_BINARY = 0, OPT_ECHO = 1, OPT_SGA = 3, OPT_TTYPE = 24, OPT_NAWS = 31;
const TTYPE_IS = 0, TTYPE_SEND = 1;

class TelnetClient extends EventEmitter {
  constructor() {
    super();
    this.socket = null;
    this.state = 'data'; // data | iac | cmd | sb | sb-iac
    this.cmd = 0;
    this.sbBuf = [];
    this.cols = 80;
    this.rows = 24;
    this.nawsEnabled = false;
    this.sentWill = new Set();
    this.sentDo = new Set();
    this.binary = false;
  }

  connect({ host, port, timeout = 15000 }) {
    this.socket = net.connect({ host, port: port || 23 });
    this.socket.setNoDelay(true);
    this.socket.setTimeout(timeout);
    this.socket.on('connect', () => {
      this.socket.setTimeout(0);
      this.emit('ready');
    });
    this.socket.on('timeout', () => {
      this.socket.destroy(new Error(tx('연결 시간이 초과되었습니다.')));
    });
    this.socket.on('data', (buf) => this._onData(buf));
    this.socket.on('error', (err) => this.emit('error', err));
    this.socket.on('close', () => this.emit('close'));
  }

  _send(bytes) {
    if (this.socket && !this.socket.destroyed) this.socket.write(Buffer.from(bytes));
  }

  _onData(buf) {
    const out = [];
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      switch (this.state) {
        case 'data':
          if (b === IAC) this.state = 'iac';
          else out.push(b);
          break;
        case 'iac':
          if (b === IAC) { out.push(255); this.state = 'data'; }
          else if (b === DO || b === DONT || b === WILL || b === WONT) { this.cmd = b; this.state = 'cmd'; }
          else if (b === SB) { this.sbBuf = []; this.state = 'sb'; }
          else this.state = 'data'; // GA, NOP 등은 무시
          break;
        case 'cmd':
          this._negotiate(this.cmd, b);
          this.state = 'data';
          break;
        case 'sb':
          if (b === IAC) this.state = 'sb-iac';
          else this.sbBuf.push(b);
          break;
        case 'sb-iac':
          if (b === SE) { this._subneg(this.sbBuf); this.state = 'data'; }
          else if (b === IAC) { this.sbBuf.push(255); this.state = 'sb'; }
          else this.state = 'sb';
          break;
      }
    }
    if (out.length) this.emit('data', Buffer.from(out));
  }

  _negotiate(cmd, opt) {
    if (cmd === WILL) {
      // 서버가 옵션을 켜겠다고 함
      const ok = opt === OPT_ECHO || opt === OPT_SGA || opt === OPT_BINARY;
      if (opt === OPT_BINARY) this.binary = true;
      if (!this.sentDo.has(opt)) {
        this.sentDo.add(opt);
        this._send([IAC, ok ? DO : DONT, opt]);
      }
    } else if (cmd === DO) {
      // 서버가 클라이언트에게 옵션을 켜 달라고 함
      const ok = opt === OPT_TTYPE || opt === OPT_NAWS || opt === OPT_SGA || opt === OPT_BINARY;
      if (!this.sentWill.has(opt)) {
        this.sentWill.add(opt);
        this._send([IAC, ok ? WILL : WONT, opt]);
      }
      if (opt === OPT_NAWS) {
        this.nawsEnabled = true;
        this._sendNaws();
      }
    } else if (cmd === DONT) {
      if (opt === OPT_NAWS) this.nawsEnabled = false;
    }
  }

  _subneg(bytes) {
    if (bytes[0] === OPT_TTYPE && bytes[1] === TTYPE_SEND) {
      const name = Buffer.from('XTERM-256COLOR', 'ascii');
      this._send([IAC, SB, OPT_TTYPE, TTYPE_IS, ...name, IAC, SE]);
    }
  }

  _sendNaws() {
    if (!this.nawsEnabled) return;
    const w = Math.max(1, Math.min(65535, this.cols));
    const h = Math.max(1, Math.min(65535, this.rows));
    const vals = [w >> 8, w & 255, h >> 8, h & 255];
    const esc = [];
    for (const v of vals) { esc.push(v); if (v === 255) esc.push(255); }
    this._send([IAC, SB, OPT_NAWS, ...esc, IAC, SE]);
  }

  resize(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    this._sendNaws();
  }

  write(str) {
    if (!this.socket || this.socket.destroyed) return;
    let buf = Buffer.from(str, 'utf8');
    // Enter(CR)는 텔넷 줄바꿈(CR LF)으로 보낸다.
    if (!this.binary && buf.includes(13)) {
      const arr = [];
      for (let i = 0; i < buf.length; i++) {
        arr.push(buf[i]);
        if (buf[i] === 13 && buf[i + 1] !== 10) arr.push(10);
      }
      buf = Buffer.from(arr);
    }
    // 0xFF 바이트는 두 번 보내야 한다.
    if (buf.includes(255)) {
      const arr = [];
      for (const b of buf) { arr.push(b); if (b === 255) arr.push(255); }
      buf = Buffer.from(arr);
    }
    this.socket.write(buf);
  }

  end() {
    if (this.socket) this.socket.destroy();
  }
}

module.exports = { TelnetClient };
