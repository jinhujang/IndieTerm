'use strict';
/* global el, $, tx, tf, toast, App, Modal, Dialogs, Terminals, field, setStatus */

// Claude 연결 (MCP): 메인 프로세스의 로컬 MCP 서버가 넘긴 요청을 처리한다.
// 접속·명령 실행·키 입력(일부 제외)은 이 창에서 사용자가 허용해야 한다.
const Claude = {
  state: { running: false },
  queue: Promise.resolve(),
  APPROVE_SECONDS: 120,

  init() {
    if (!window.api.mcp) return;
    this.badge = el('span#claude-badge.hidden', { title: tx('Claude 연결이 켜져 있습니다. 누르면 연결 방법을 봅니다.'), on: { click: () => Dialogs.claudeConnect() } });
    const bar = $('#statusbar');
    bar.insertBefore(this.badge, $('#transfers'));
    window.api.mcp.onState((s) => this.setState(s));
    window.api.mcp.state().then((s) => this.setState(s)).catch(() => {});
    window.api.mcp.onRequest(async ({ reqId, op, params }) => {
      let result;
      try { result = await this.handle(op, params || {}); } catch (e) { result = { error: e.message || String(e) }; }
      window.api.mcp.respond(reqId, result);
    });
  },

  setState(s) {
    this.state = s || { running: false };
    if (!this.badge) return;
    this.badge.classList.toggle('hidden', !this.state.running);
    this.badge.textContent = this.state.client ? tf`🤖 Claude 연결됨 (${this.state.client})` : tx('🤖 Claude 연결 켜짐');
    if (this.onChange) this.onChange(this.state);
  },

  clientName() { return this.state.client || 'Claude'; },

  async handle(op, p) {
    switch (op) {
      case 'list': return this.listTabs();
      case 'open': return this.open(p);
      case 'run': return this.run(p);
      case 'read': return this.read(p);
      case 'key': return this.key(p);
      default: return { error: `unknown request: ${op}` };
    }
  },

  listTabs() {
    const tabs = Terminals.list().map((t) => ({
      terminal_id: t.id,
      title: t.title,
      kind: t.kind || t.protocol,
      protocol: t.protocol,
      host: t.host,
      port: t.port || undefined,
      session_id: t.serverId || undefined,
      status: t.status,
      accepts_commands: !!(t.interactive && t.term && t.status === 'connected'),
      active: Terminals.active === t,
    }));
    return { count: tabs.length, terminals: tabs };
  },

  tab(id, needCommand) {
    const t = Terminals.byId(String(id || ''));
    if (!t) throw new Error(`No open terminal with terminal_id "${id}". Use list_open_terminals.`);
    if (needCommand) {
      if (!t.interactive || !t.term) throw new Error(`"${t.title}" is a ${t.protocol} tab and does not take commands.`);
      if (t.status !== 'connected') throw new Error(`"${t.title}" is not connected (status: ${t.status}).`);
    }
    return t;
  },

  // 승인 창을 하나씩 차례로 띄운다. true면 허용.
  approve(opts) {
    const run = () => new Promise((resolve) => {
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      let left = this.APPROVE_SECONDS;
      const countEl = el('div.mcp-count');
      const paint = () => { countEl.textContent = tf`${left}초 안에 답하지 않으면 거부합니다.`; };
      paint();
      let timedOut = false;
      let m = null;
      const timer = setInterval(() => {
        left--; paint();
        if (left <= 0) { clearInterval(timer); timedOut = true; m.close(false); }
      }, 1000);
      const danger = opts.danger && opts.danger.length;
      const body = el('div.mcp-approve', null,
        el('div.mcp-who', { text: opts.message }),
        opts.target ? el('div.mcp-target', { text: opts.target }) : null,
        opts.code ? el('pre.mcp-cmd', { text: opts.code, dataset: { noI18n: '' } }) : null,
        danger ? el('div.mcp-danger', { text: tf`⚠ 위험할 수 있는 명령입니다: ${opts.danger.join(', ')}` }) : null,
        countEl);
      m = Modal.open({
        title: tx('Claude 요청 승인'),
        width: 560,
        body,
        buttons: [
          { label: tx('거부'), value: false },
          { label: opts.okLabel || tx('허용'), value: true, primary: !danger, danger: !!danger },
        ],
        onClose: (v) => { clearInterval(timer); resolve({ ok: v === true, timedOut }); },
      });
    });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  },

  refusal(r) {
    return r.timedOut
      ? { error: 'The user did not answer the approval prompt in IndieTerm within 2 minutes, so it was cancelled.' }
      : { error: 'The user rejected this request in IndieTerm. Do not retry it unless the user asks.' };
  },

  async open(p) {
    const s = App.server(p.serverId);
    if (!s) return { error: 'Session not found.' };
    const r = await this.approve({
      message: tf`${this.clientName()}이(가) 세션에 접속하려고 합니다.`,
      target: `${s.name}  (${s.protocol.toUpperCase()} ${s.host}${s.port ? ':' + s.port : ''})`,
      okLabel: tx('접속 허용'),
    });
    if (!r.ok) return this.refusal(r);
    const t = Terminals.openServer(s);
    if (!t) return { status: 'opened outside IndieTerm (external browser)', session: s.name };
    // 접속이 끝날 때까지(로그인 창은 사용자가 처리) 최대 90초 기다린다.
    const until = Date.now() + 90000;
    while (Date.now() < until && (t.status === 'idle' || t.status === 'connecting')) await new Promise((res) => setTimeout(res, 300));
    return {
      terminal_id: t.id, title: t.title, protocol: t.protocol, status: t.status,
      accepts_commands: !!(t.interactive && t.term && t.status === 'connected'),
      note: t.protocol === 'rdp' ? 'Remote Desktop opens in its own window; it cannot be controlled through IndieTerm.' : undefined,
    };
  },

  // 화면 버퍼에서 줄을 읽는다 (줄바꿈으로 이어진 줄은 하나로 합침).
  linesFrom(t, start) {
    const buf = t.term.buffer.active;
    const out = [];
    for (let i = Math.max(0, start); i < buf.length; i++) {
      const line = buf.getLine(i);
      if (!line) continue;
      const s = line.translateToString(true);
      if (line.isWrapped && out.length) out[out.length - 1] += s;
      else out.push(s);
    }
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return out;
  },

  limit(text) {
    const MAX = 30000;
    return text.length > MAX ? `[... ${text.length - MAX} characters cut ...]\n` + text.slice(-MAX) : text;
  },

  async run(p) {
    const t = this.tab(p.terminalId, true);
    Terminals.activate(t);
    const r = await this.approve({
      message: tf`${this.clientName()}이(가) 이 터미널에서 명령을 실행하려고 합니다.`,
      target: `${t.title}  (${t.protocol.toUpperCase()} ${t.host || ''})`,
      code: p.command,
      danger: p.danger,
      okLabel: tx('실행'),
    });
    if (!r.ok) return this.refusal(r);
    if (t.status !== 'connected') return { error: `"${t.title}" is no longer connected.` };
    const term = t.term;
    const marker = term.registerMarker(0);
    let last = Date.now();
    const sub = term.onWriteParsed(() => { last = Date.now(); });
    const startedAt = Date.now();
    window.api.conn.write(t.id, p.command.replace(/\r?\n/g, '\r') + '\r');
    setStatus(tf`${this.clientName()} 명령 실행: ${p.command.slice(0, 60)}`);
    const maxMs = (Number(p.wait) || 5) * 1000;
    let gotOutput = false;
    const subAny = term.onWriteParsed(() => { gotOutput = true; });
    for (;;) {
      await new Promise((res) => setTimeout(res, 200));
      const now = Date.now();
      if (now - startedAt >= maxMs) break;
      if (gotOutput && now - last >= 1500) break;
      if (t.status !== 'connected') break;
    }
    sub.dispose(); subAny.dispose();
    const start = marker.isDisposed || marker.line < 0 ? 0 : marker.line;
    marker.dispose();
    const output = this.linesFrom(t, start).join('\n');
    const timedOut = Date.now() - startedAt >= maxMs && Date.now() - last < 1500;
    return {
      output: this.limit(output) + (timedOut ? '\n[still running or waiting: use read_output to see more, or send_key ctrl_c to stop]' : ''),
    };
  },

  read(p) {
    const t = this.tab(p.terminalId, false);
    if (!t.term) return { error: `"${t.title}" is a ${t.protocol} tab and has no terminal text.` };
    const buf = t.term.buffer.active;
    const n = Math.max(1, Math.min(2000, Number(p.lines) || 100));
    // 화면 아래 빈 줄은 건너뛰고, 넉넉히 읽은 뒤 마지막 n줄만 돌려준다 (이어진 줄 때문에)
    let end = buf.length - 1;
    while (end > 0) { const l = buf.getLine(end); if (l && l.translateToString(true).trim()) break; end--; }
    const lines = this.linesFrom(t, end + 1 - n * 3);
    return { output: this.limit(lines.slice(-n).join('\n')) };
  },

  async key(p) {
    const t = this.tab(p.terminalId, true);
    const app = t.term.modes && t.term.modes.applicationCursorKeysMode;
    const keys = {
      ctrl_c: '\x03', ctrl_d: '\x04', ctrl_z: '\x1a', enter: '\r', esc: '\x1b', tab: '\t', space: ' ', q: 'q', y: 'y', n: 'n',
      up: app ? '\x1bOA' : '\x1b[A', down: app ? '\x1bOB' : '\x1b[B', right: app ? '\x1bOC' : '\x1b[C', left: app ? '\x1bOD' : '\x1b[D',
      page_up: '\x1b[5~', page_down: '\x1b[6~',
    };
    const seq = keys[p.key];
    if (!seq) return { error: `Unknown key "${p.key}".` };
    if (!['ctrl_c', 'q', 'space', 'esc'].includes(p.key)) {
      Terminals.activate(t);
      const names = { enter: 'Enter', tab: 'Tab', y: 'y', n: 'n', ctrl_d: 'Ctrl+D', ctrl_z: 'Ctrl+Z', up: '↑', down: '↓', left: '←', right: '→', page_up: 'Page Up', page_down: 'Page Down' };
      const r = await this.approve({
        message: tf`${this.clientName()}이(가) 이 터미널에 키를 보내려고 합니다.`,
        target: `${t.title}  (${t.protocol.toUpperCase()} ${t.host || ''})`,
        code: names[p.key] || p.key,
        okLabel: tx('보내기'),
      });
      if (!r.ok) return this.refusal(r);
    }
    window.api.conn.write(t.id, seq);
    await new Promise((res) => setTimeout(res, 800));
    return { sent: p.key, screen: this.limit(this.linesFrom(t, t.term.buffer.active.length - 40).join('\n')) };
  },
};
