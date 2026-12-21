'use strict';
const { tx, tf } = require('../i18n');
// SSH·텔넷 작업 기록을 사람이 읽을 수 있는 txt로 저장한다.
// 화면에 출력된 내용만 기록한다. 사용자가 친 키는 따로 기록하지 않으므로,
// 서버가 화면에 보여 주지 않는 비밀번호 입력은 파일에 남지 않는다.
const fs = require('fs');
const path = require('path');

function pad(n, w = 2) { return String(n).padStart(w, '0'); }
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function fileStamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
function safeName(s) {
  return String(s || 'session').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || 'session';
}

// 아주 작은 줄 단위 화면 흉내: 커서 이동(\r, \b, CSI C/D/G/K)만 처리해서
// 셸에서 지우고 다시 쓴 글자가 최종 모습 그대로 남게 한다.
class LineCleaner {
  constructor(onLine) {
    this.onLine = onLine;
    this.line = [];
    this.col = 0;
    this.state = 'text'; // text | esc | csi | osc | oscEsc | charset
    this.param = '';
    this.altScreen = false;
  }

  _put(ch) {
    if (this.altScreen) return;
    while (this.line.length < this.col) this.line.push(' ');
    this.line[this.col] = ch;
    this.col++;
  }

  _newline() {
    if (this.altScreen) return;
    this.onLine(this.line.join('').replace(/\s+$/, ''));
    this.line = [];
    this.col = 0;
  }

  _csi(final, param) {
    const n = Math.max(1, parseInt(param, 10) || 1);
    switch (final) {
      case 'C': this.col += n; break;
      case 'D': this.col = Math.max(0, this.col - n); break;
      case 'G': this.col = Math.max(0, n - 1); break;
      case 'K': {
        const mode = parseInt(param, 10) || 0;
        if (mode === 0) this.line.length = Math.min(this.line.length, this.col);
        else if (mode === 1) for (let i = 0; i < Math.min(this.col, this.line.length); i++) this.line[i] = ' ';
        else this.line = [];
        break;
      }
      case 'P': this.line.splice(this.col, n); break; // 글자 지우기
      case '@': if (this.col < this.line.length) this.line.splice(this.col, 0, ...' '.repeat(n)); break;
      case 'h': case 'l':
        if (/^\?(1049|1047|47)$/.test(param)) {
          const on = final === 'h';
          if (on && !this.altScreen) {
            if (this.line.length) this._newline();
            this.onLine(tx('[전체 화면 프로그램 화면은 기록하지 않음]'));
          }
          this.altScreen = on;
        }
        break;
      default: break; // 색상 등은 무시
    }
  }

  write(text) {
    for (const ch of text) {
      const c = ch.codePointAt(0);
      switch (this.state) {
        case 'text':
          if (ch === '\x1b') { this.state = 'esc'; }
          else if (ch === '\n') this._newline();
          else if (ch === '\r') this.col = 0;
          else if (ch === '\b') this.col = Math.max(0, this.col - 1);
          else if (ch === '\t') { const next = (Math.floor(this.col / 8) + 1) * 8; while (this.col < next) this._put(' '); }
          else if (c < 0x20 || c === 0x7f) { /* 벨 등 제어문자 무시 */ }
          else this._put(ch);
          break;
        case 'esc':
          if (ch === '[') { this.state = 'csi'; this.param = ''; }
          else if (ch === ']') { this.state = 'osc'; }
          else if ('()*+'.includes(ch)) { this.state = 'charset'; }
          else this.state = 'text';
          break;
        case 'charset':
          this.state = 'text';
          break;
        case 'csi':
          if (c >= 0x40 && c <= 0x7e) { this._csi(ch, this.param); this.state = 'text'; }
          else this.param += ch;
          break;
        case 'osc':
          if (ch === '\x07') this.state = 'text';
          else if (ch === '\x1b') this.state = 'oscEsc';
          break;
        case 'oscEsc':
          this.state = ch === '\\' ? 'text' : 'osc';
          break;
        default: this.state = 'text';
      }
    }
  }

  flushPartial() {
    if (this.line.length) this._newline();
  }
}

class SessionLogger {
  // info: { dir, name, protocol, host, port, username }
  constructor(info) {
    fs.mkdirSync(info.dir, { recursive: true });
    const base = `${fileStamp()}_${safeName(info.name || info.host)}`;
    let file = path.join(info.dir, `${base}.txt`);
    for (let i = 2; fs.existsSync(file); i++) file = path.join(info.dir, `${base}_${i}.txt`);
    this.file = file;
    this.stream = fs.createWriteStream(file, { flags: 'a', encoding: 'utf8' });
    this.stream.on('error', () => { this.closed = true; });
    this.closed = false;
    const who = `${info.username ? info.username + '@' : ''}${info.host}:${info.port}`;
    this.stream.write('\ufeff');
    this.stream.write(tf`===== IndieTerm 작업 기록 =====\r\n세션: ${info.name || info.host} (${String(info.protocol).toUpperCase()} ${who})\r\n시작: ${stamp()}\r\n==============================\r\n`);
    this.cleaner = new LineCleaner((line) => { if (!this.closed) this.stream.write(line + '\r\n'); });
  }

  write(text) {
    if (this.closed) return;
    try { this.cleaner.write(text); } catch { /* ignore */ }
  }

  end(reason) {
    if (this.closed) return;
    this.cleaner.flushPartial();
    this.closed = true;
    this.stream.end(tf`==============================\r\n끝: ${stamp()}${reason ? ` (${reason})` : ''}\r\n`);
  }
}

module.exports = { SessionLogger, LineCleaner };
