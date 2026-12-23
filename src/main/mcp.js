'use strict';
// Claude 데스크톱 앱·Claude Code가 IndieTerm을 다룰 수 있게 하는 로컬 MCP 서버.
// - 127.0.0.1에서만 듣고, 시작할 때마다 새로 만든 토큰(Bearer)이 있어야 답한다.
// - 브라우저에서 온 요청(Origin 헤더가 있는 요청)은 받지 않는다.
// - 포트와 토큰은 실행 중에만 사용자 설정 폴더의 mcp.json에 두고, 끄거나 끝낼 때 지운다.
// - 접속과 명령 실행은 IndieTerm 창에서 사용자가 허용해야 한다 (renderer가 묻는다).
// Claude 쪽은 resources/mcp/indieterm-mcp.ps1(표준 입출력 ↔ HTTP 다리)을 실행해 붙는다.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tx } = require('../i18n');

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 1024 * 1024;

// 되돌리기 어렵거나 장비를 멈출 수 있는 명령. 승인 창에 빨갛게 따로 표시한다.
const DANGER_RULES = [
  [/\b(reboot|shutdown|halt|poweroff)\b/i, '재부팅·종료'],
  [/\binit\s+[06]\b/i, '재부팅·종료'],
  [/\brm\s+(-[a-z]*[rf][a-z]*\b|--recursive|--force)/i, '파일 삭제'],
  [/\b(mkfs(\.\w+)?|fdisk|parted|wipefs)\b/i, '디스크 포맷·파티션'],
  [/\bdd\s+[^|]*\bof=/i, '디스크에 직접 쓰기'],
  [/\bdd\s+if=/i, '디스크에 직접 쓰기'],
  [/(^|[\s;|&])(format|del|erase|rmdir|rd)\s/i, '파일·디스크 삭제'],
  [/\bwrite\s+erase\b|\berase\s+(startup|nvram|flash)/i, '장비 설정 지우기'],
  [/\breload\b/i, '장비 재시작'],
  [/\b(delete|no\s+vlan|no\s+interface)\b/i, '설정·파일 삭제'],
  [/\b(drop|truncate)\s+(table|database|schema)\b/i, '데이터베이스 삭제'],
  [/\bkill(all)?\s+(-9|-KILL|-s\s*KILL)\b|\bpkill\b|\btaskkill\b/i, '프로세스 강제 종료'],
  [/\bsystemctl\s+(stop|disable|mask|isolate)\b|\bservice\s+\S+\s+stop\b/i, '서비스 중지'],
  [/\b(chmod|chown)\s+-[a-z]*R/i, '권한 일괄 변경'],
  [/\b(iptables|nft|ufw)\b.*\b(-F|flush|--flush|reset|disable)\b/i, '방화벽 규칙 지우기'],
  [/\b(ip\s+link\s+set\s+\S+\s+down|ifdown|shutdown)\b/i, '인터페이스 끄기'],
  [/>\s*\/dev\/(sd|nvme|hd)/i, '디스크에 직접 쓰기'],
  [/\b(passwd|userdel|deluser)\b/i, '계정 변경·삭제'],
  [/\b(Remove-Item|Stop-Computer|Restart-Computer|Format-Volume|Clear-Disk)\b/i, '파일 삭제·재부팅'],
];

function dangerReasons(command) {
  const out = [];
  for (const [re, why] of DANGER_RULES) {
    if (re.test(command) && !out.includes(why)) out.push(why);
  }
  return out;
}

const TOOLS = [
  {
    name: 'list_sessions',
    description: 'List the sessions saved in IndieTerm (name, group, protocol, host, port, user). Passwords are never returned. Use the id with open_session.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Optional text to filter by name, group or host.' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_open_terminals',
    description: 'List the tabs that are open in IndieTerm. terminal_id is used by run_command, read_output and send_key. Only SSH, Telnet, serial and local shell tabs accept commands.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'open_session',
    description: 'Open a saved session in a new IndieTerm tab and connect. The user must allow it in the IndieTerm window. If a login is needed, the user types it in IndieTerm. Returns the terminal_id.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: { type: 'string', description: 'Session id from list_sessions.' },
        name: { type: 'string', description: 'Session name, if you do not have the id.' },
      },
    },
  },
  {
    name: 'run_command',
    description: 'Type a command into an open terminal tab, press Enter, wait for the output and return it. The user must allow every command in the IndieTerm window; dangerous commands are marked for the user. Returns the new screen output.',
    inputSchema: {
      type: 'object',
      properties: {
        terminal_id: { type: 'string' },
        command: { type: 'string', description: 'The command line to run.' },
        wait_seconds: { type: 'number', description: 'Longest time to wait for the output (default 5, max 60). Returns early when the output has been quiet for 1.5 seconds.' },
      },
      required: ['terminal_id', 'command'],
    },
  },
  {
    name: 'read_output',
    description: 'Read the last lines shown in a terminal tab (screen and scroll-back).',
    inputSchema: {
      type: 'object',
      properties: { terminal_id: { type: 'string' }, lines: { type: 'number', description: 'How many lines (default 100, max 2000).' } },
      required: ['terminal_id'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'send_key',
    description: 'Send one key to a terminal tab, for pagers and prompts. ctrl_c, q, space and esc are sent without asking; other keys need the user\'s approval in IndieTerm.',
    inputSchema: {
      type: 'object',
      properties: {
        terminal_id: { type: 'string' },
        key: { type: 'string', enum: ['ctrl_c', 'ctrl_d', 'ctrl_z', 'enter', 'esc', 'tab', 'space', 'q', 'y', 'n', 'up', 'down', 'left', 'right', 'page_up', 'page_down'] },
      },
      required: ['terminal_id', 'key'],
    },
  },
];

class McpServer {
  // ask(op, params): renderer에 물어보고 결과를 돌려받는 함수 (Promise)
  constructor({ dir, version, store, ask, onState }) {
    this.dir = dir;
    this.file = path.join(dir, 'mcp.json');
    this.version = version;
    this.store = store;
    this.ask = ask;
    this.onState = onState || (() => {});
    this.server = null;
    this.port = 0;
    this.token = '';
    this.lastClient = '';
    this.calls = 0;
  }

  state() {
    return { running: !!this.server, port: this.port, client: this.lastClient, calls: this.calls, configFile: this.file };
  }

  start() {
    if (this.server) return Promise.resolve(this.state());
    this.token = crypto.randomBytes(24).toString('hex');
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => this._onRequest(req, res));
      srv.on('error', (e) => { if (!this.server) reject(e); });
      srv.listen(0, '127.0.0.1', () => {
        this.server = srv;
        this.port = srv.address().port;
        try {
          fs.mkdirSync(this.dir, { recursive: true });
          fs.writeFileSync(this.file, JSON.stringify({ port: this.port, token: this.token, pid: process.pid, version: this.version }), { encoding: 'utf8', mode: 0o600 });
        } catch (e) {
          srv.close(); this.server = null; this.port = 0;
          reject(e); return;
        }
        this.onState(this.state());
        resolve(this.state());
      });
    });
  }

  stop() {
    try {
      const cur = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (cur && cur.token === this.token) fs.unlinkSync(this.file);
    } catch { /* 없으면 그만 */ }
    if (this.server) { try { this.server.close(); } catch { /* 무시 */ } }
    this.server = null;
    this.port = 0;
    this.token = '';
    this.onState(this.state());
  }

  _deny(res, code, msg) {
    res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(msg);
  }

  _onRequest(req, res) {
    // 브라우저 페이지가 보낸 요청은 막는다 (DNS 리바인딩, CSRF).
    if (req.headers.origin) return this._deny(res, 403, 'Forbidden');
    const host = String(req.headers.host || '');
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return this._deny(res, 403, 'Forbidden');
    const auth = String(req.headers.authorization || '');
    const want = Buffer.from(`Bearer ${this.token}`);
    const got = Buffer.from(auth);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return this._deny(res, 401, 'Unauthorized');
    const url = String(req.url || '').split('?')[0];
    if (url !== '/mcp') return this._deny(res, 404, 'Not found');
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); res.end(); return; }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { this._deny(res, 413, 'Too large'); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', async () => {
      if (size > MAX_BODY) return;
      let msg;
      try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
        return this._json(res, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
      const list = Array.isArray(msg) ? msg : [msg];
      const out = [];
      for (const m of list) {
        const r = await this._handle(m);
        if (r) out.push(r);
      }
      if (!out.length) { res.writeHead(202); res.end(); return; }
      this._json(res, Array.isArray(msg) ? out : out[0]);
    });
  }

  _json(res, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  }

  async _handle(m) {
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') {
      if (m && m.id !== undefined && m.method === undefined) return null; // 클라이언트의 응답은 무시
      return { jsonrpc: '2.0', id: m && m.id !== undefined ? m.id : null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const isNote = m.id === undefined || m.id === null;
    const ok = (result) => (isNote ? null : { jsonrpc: '2.0', id: m.id, result });
    const fail = (code, message) => (isNote ? null : { jsonrpc: '2.0', id: m.id, error: { code, message } });
    try {
      switch (m.method) {
        case 'initialize': {
          const want = m.params && m.params.protocolVersion;
          const info = (m.params && m.params.clientInfo) || {};
          this.lastClient = [info.name, info.version].filter(Boolean).join(' ');
          this.onState(this.state());
          return ok({
            protocolVersion: PROTOCOL_VERSIONS.includes(want) ? want : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'indieterm', title: 'IndieTerm', version: this.version },
            instructions: 'IndieTerm is the user\'s terminal program. Use list_sessions or list_open_terminals first. '
              + 'open_session and run_command show an approval prompt in the IndieTerm window, so the call waits until the user answers; '
              + 'if the user rejects, do not retry the same command. Prefer read-only commands, and explain what a command does before running anything that changes a device.',
          });
        }
        case 'ping': return ok({});
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return null;
        case 'tools/list': return ok({ tools: TOOLS });
        case 'tools/call': {
          const p = m.params || {};
          this.calls++;
          this.onState(this.state());
          const r = await this._call(String(p.name || ''), p.arguments || {});
          return ok(r);
        }
        default:
          if (m.method.startsWith('notifications/')) return null;
          return fail(-32601, `Method not found: ${m.method}`);
      }
    } catch (e) {
      return fail(-32603, e.message || String(e));
    }
  }

  async _call(name, args) {
    const text = (t, isError = false) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }], isError });
    try {
      switch (name) {
        case 'list_sessions': return text(this._sessions(args.query));
        case 'list_open_terminals': return text(await this.ask('list', {}));
        case 'open_session': {
          const s = this._findSession(args);
          const r = await this.ask('open', { serverId: s.id, name: s.name, protocol: s.protocol, host: s.host, port: s.port });
          return text(r, !!r.error);
        }
        case 'run_command': {
          const command = String(args.command || '');
          if (!command.trim()) throw new Error('command is empty');
          if (command.length > 4000) throw new Error('command is too long (max 4000 characters)');
          const wait = Math.max(1, Math.min(60, Number(args.wait_seconds) || 5));
          const r = await this.ask('run', { terminalId: String(args.terminal_id || ''), command, wait, danger: dangerReasons(command).map((d) => tx(d)) });
          return text(r.output !== undefined ? r.output : r, !!r.error);
        }
        case 'read_output': {
          const lines = Math.max(1, Math.min(2000, Number(args.lines) || 100));
          const r = await this.ask('read', { terminalId: String(args.terminal_id || ''), lines });
          return text(r.output !== undefined ? r.output : r, !!r.error);
        }
        case 'send_key': {
          const r = await this.ask('key', { terminalId: String(args.terminal_id || ''), key: String(args.key || '') });
          return text(r, !!r.error);
        }
        default: return text(`Unknown tool: ${name}`, true);
      }
    } catch (e) {
      return text(e.message || String(e), true);
    }
  }

  _sessions(query) {
    const q = String(query || '').trim().toLowerCase();
    const out = [];
    for (const s of this.store.data.servers) {
      const group = s.groupId ? this.store.groupPath(s.groupId) : '';
      const cred = s.credentialId ? this.store.data.credentials.find((c) => c.id === s.credentialId) : null;
      const row = {
        id: s.id, name: s.name, group, protocol: s.protocol, host: s.host,
        port: s.protocol === 'serial' ? undefined : s.port,
        user: (cred && cred.username) || s.username || '',
        login: cred ? 'saved credential set' : (s.secret ? 'saved password' : 'asks when connecting'),
      };
      if (q && ![row.name, row.group, row.host].some((v) => String(v || '').toLowerCase().includes(q))) continue;
      out.push(row);
    }
    return { count: out.length, sessions: out };
  }

  _findSession(args) {
    const servers = this.store.data.servers;
    if (args.session_id) {
      const s = servers.find((x) => x.id === String(args.session_id));
      if (s) return s;
    }
    const n = String(args.name || args.session_id || '').trim().toLowerCase();
    if (!n) throw new Error('Give session_id or name (see list_sessions).');
    const exact = servers.filter((x) => x.name.toLowerCase() === n);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) throw new Error(`More than one session is named "${args.name}". Use session_id from list_sessions.`);
    const part = servers.filter((x) => x.name.toLowerCase().includes(n) || x.host.toLowerCase() === n);
    if (part.length === 1) return part[0];
    if (part.length > 1) throw new Error(`"${args.name}" matches ${part.length} sessions. Use session_id from list_sessions.`);
    throw new Error(`No session matches "${args.name || args.session_id}".`);
  }
}

module.exports = { McpServer, dangerReasons, TOOLS };
