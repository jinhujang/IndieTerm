'use strict';
/* global el, $, $$, App, Dialogs, ContextMenu, Sessions, Sftp, Tools, toast, setStatus, uid, Terminal, FitAddon, WebLinksAddon, PingTab, CaptureTab */

const XTERM_THEME = {
  background: '#14161b', foreground: '#d7dae0', cursor: '#e8e8e8', cursorAccent: '#14161b',
  selectionBackground: '#3d5f9e99',
  black: '#1e2127', red: '#e06c75', green: '#98c379', yellow: '#e5c07b', blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#d7dae0',
  brightBlack: '#5c6370', brightRed: '#ff7a85', brightGreen: '#b5e890', brightYellow: '#ffd68a', brightBlue: '#7cc2ff', brightMagenta: '#de93f2', brightCyan: '#74d0dc', brightWhite: '#ffffff',
};

const LAYOUT_SLOTS = { single: 1, v2: 2, h2: 2, grid4: 4, all: Infinity };

function serialDesc(o) {
  o = o || {};
  const par = { none: 'N', even: 'E', odd: 'O', mark: 'M', space: 'S' }[o.parity || 'none'] || 'N';
  return `${o.baudRate || 9600} ${o.dataBits || 8}${par}${o.stopBits || 1}`;
}

class TermTab {
  constructor(opts) {
    this.id = uid('t');
    this.serverId = opts.serverId || '';
    this.protocol = opts.protocol || 'ssh';
    this.host = opts.host;
    this.port = Number(opts.port) || defaultPort(this.protocol);
    this.options = opts.options || {};
    this.shell = opts.shell || '';
    this._initialUrl = opts.url || '';
    this.credentialId = opts.credentialId || '';
    this.title = opts.title || opts.host;
    this.username = opts.username || '';
    this.auth = opts.auth || null; // 로그인 창에서 고른 값 (메모리에만 보관)
    this.quick = !!opts.quick; // 빠른 연결로 연 탭
    this.logFile = '';
    this.status = 'idle';
    this.interactive = isTermProto(this.protocol);
    this.broadcast = this.interactive;
    this.cwd = '';
    this._buildDom();
    this._buildTerm();
  }

  _buildDom() {
    this.dot = el('span.dot');
    this.titleEl = el('span.title', { text: this.title, dataset: { noI18n: '' } });
    this.bcMark = el('span.bc.hidden', { text: '⌨', title: tx('동시 입력 대상') });
    this.tabEl = el('div.tab', {
      draggable: 'true',
      title: this.tabTooltip(),
      on: {
        click: () => Terminals.activate(this),
        auxclick: (e) => { if (e.button === 1) Terminals.close(this); },
        dblclick: () => this.rename(),
        contextmenu: (e) => { e.preventDefault(); Terminals.tabMenu(e, this); },
        dragstart: (e) => { Terminals.dragTab = this; e.dataTransfer.effectAllowed = 'move'; },
        dragend: () => { Terminals.dragTab = null; },
        dragover: (e) => { if (Terminals.dragTab && Terminals.dragTab !== this) { e.preventDefault(); this.tabEl.classList.add('drag-over'); } },
        dragleave: () => this.tabEl.classList.remove('drag-over'),
        drop: (e) => { e.preventDefault(); this.tabEl.classList.remove('drag-over'); Terminals.moveTab(Terminals.dragTab, this); },
      },
    }, this.dot, this.bcMark, this.titleEl, el('button.x', { text: '✕', title: tx('탭 닫기'), on: { click: (e) => { e.stopPropagation(); Terminals.close(this); } } }));

    this.pDot = el('span.dot');
    this.pTitle = el('span.ptitle', { text: this.title, dataset: { noI18n: '' } });
    this.bcBox = el('input', { type: 'checkbox', checked: true, on: { change: () => { this.broadcast = this.bcBox.checked; Terminals.refreshMulti(); } } });
    this.body = el('div.pane-body');
    this.pane = el(`div.pane.off${this.interactive ? '' : '.noterm'}`, { on: { mousedown: () => Terminals.focusPane(this) } },
      el('div.pane-head', null, this.pDot, this.pTitle,
        el('label.bc', { title: tx('동시 입력에 포함') }, this.bcBox, tx('동시 입력')),
        el('button', { text: '⟳', title: this.protocol === 'local' ? tx('다시 실행') : tx('다시 접속'), on: { click: () => this.reconnect() } }),
        el('button', { text: '✕', title: tx('닫기'), on: { click: () => Terminals.close(this) } })),
      this.body);
    this.body.addEventListener('contextmenu', (e) => this._onContextMenu(e));
  }


  tabTooltip() {
    if (this.protocol === 'local') return this.title;
    if (this.protocol === 'serial') return tf`시리얼 ${this.host} ${serialDesc(this.options)}`;
    return `${protoLabel(this.protocol)} ${this.host}:${this.port}`;
  }

  _buildTerm() {
    const s = App.settings();
    this.term = new Terminal({
      fontSize: s.fontSize || 14,
      fontFamily: s.fontFamily,
      scrollback: s.scrollback || 10000,
      cursorBlink: s.cursorBlink !== false,
      theme: XTERM_THEME,
      allowProposedApi: true,
      rightClickSelectsWord: false,
      macOptionIsMeta: true,
      windowsMode: false,
    });
    this.fit = new FitAddon.FitAddon();
    this.term.loadAddon(this.fit);
    try { this.term.loadAddon(new WebLinksAddon.WebLinksAddon((ev, uri) => window.open(uri))); } catch { /* 선택 */ }
    this.term.open(this.body);
    this.term.onData((d) => Terminals.input(this, d));
    this.term.onBinary((d) => Terminals.input(this, d));
    this.term.onResize(({ cols, rows }) => { if (this.status === 'connected') window.api.conn.resize(this.id, cols, rows); });
    this.term.onSelectionChange(() => {
      if (!App.settings().copyOnSelect) return;
      const sel = this.term.getSelection();
      if (sel) window.api.clip.write(sel);
    });
    this.term.attachCustomKeyEventHandler((ev) => this._onKey(ev));
    this.ro = new ResizeObserver(() => this.scheduleFit());
    this.ro.observe(this.body);
  }

  applySettings() {
    const s = App.settings();
    this.term.options.fontSize = s.fontSize || 14;
    this.term.options.fontFamily = s.fontFamily;
    this.term.options.scrollback = s.scrollback || 10000;
    this.term.options.cursorBlink = s.cursorBlink !== false;
    this.scheduleFit();
  }

  scheduleFit() {
    clearTimeout(this._fitT);
    this._fitT = setTimeout(() => {
      if (!this.body.offsetWidth || !this.body.offsetHeight) return;
      try { this.fit.fit(); } catch { /* 숨김 상태 */ }
    }, 30);
  }

  _onKey(ev) {
    if (ev.type !== 'keydown') return true;
    const k = ev.key.toLowerCase();
    const s = App.settings();
    const stop = () => { ev.preventDefault(); return false; };
    if (ev.ctrlKey && ev.shiftKey && k === 'c') { this.copy(); return stop(); }
    if (ev.ctrlKey && ev.shiftKey && k === 'v') { this.pasteFromClipboard(); return stop(); }
    if (ev.shiftKey && !ev.ctrlKey && ev.key === 'Insert') { this.pasteFromClipboard(); return stop(); }
    if (ev.ctrlKey && !ev.shiftKey && ev.key === 'Insert') { this.copy(); return stop(); }
    if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && k === 'v' && s.ctrlVPaste) { this.pasteFromClipboard(); return stop(); }
    if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && k === 'c' && this.term.hasSelection()) { this.copy(); this.term.clearSelection(); return stop(); }
    if (ev.ctrlKey && ev.key === 'Tab') { Terminals.cycle(ev.shiftKey ? -1 : 1); return stop(); }
    if (ev.ctrlKey && ev.shiftKey && k === 'w') { Terminals.close(this); return stop(); }
    return true;
  }

  _onContextMenu(e) {
    e.preventDefault();
    Terminals.focusPane(this);
    if (App.settings().rightClick === 'paste' && !e.shiftKey) {
      if (this.term.hasSelection() && !App.settings().copyOnSelect) { this.copy(); this.term.clearSelection(); return; }
      this.pasteFromClipboard();
      return;
    }
    this.showMenu(e);
  }

  showMenu(e) {
    ContextMenu.show(e.clientX, e.clientY, [
      { label: tx('복사'), shortcut: 'Ctrl+Shift+C', disabled: !this.term.hasSelection(), action: () => this.copy() },
      { label: tx('붙여넣기'), shortcut: 'Shift+Insert', action: () => this.pasteFromClipboard() },
      { label: tx('모두 선택'), action: () => this.term.selectAll() },
      { label: tx('화면 지우기'), action: () => this.term.clear() },
      '-',
      { label: tx('다시 접속'), action: () => this.reconnect() },
      { label: Terminals.multi ? (this.broadcast ? tx('동시 입력에서 빼기') : tx('동시 입력에 넣기')) : tx('동시 입력 켜기'), action: () => {
        if (!Terminals.multi) Terminals.setMulti(true);
        else { this.broadcast = !this.broadcast; this.bcBox.checked = this.broadcast; Terminals.refreshMulti(); }
      } },
      { label: tx('탭 닫기'), shortcut: 'Ctrl+Shift+W', action: () => Terminals.close(this) },
    ]);
  }

  copy() {
    const sel = this.term.getSelection();
    if (sel) window.api.clip.write(sel);
  }

  async pasteFromClipboard() {
    const text = await window.api.clip.read();
    if (!text) return;
    await Terminals.paste(this, text);
  }

  setTitle(t) {
    this.title = t;
    this.titleEl.textContent = t;
    this.pTitle.textContent = t;
  }

  async rename() {
    const name = await Dialogs.prompt(tx('탭 이름 바꾸기'), tx('이름'), this.title);
    if (name) this.setTitle(name);
  }

  setStatus(status, message) {
    this.status = status;
    for (const d of [this.dot, this.pDot]) d.className = `dot ${status}`;
    if (status === 'closed' || status === 'error') {
      if (message) this.term.write(`\r\n\x1b[31m${message}\x1b[0m`);
      this.term.write(tx('\r\n\x1b[33m[R 키를 누르면 다시 접속합니다]\x1b[0m\r\n'));
      Sftp.onTabClosed(this);
    }
    Terminals.refreshMulti();
    Sessions.render();
    if (Terminals.active === this) Terminals.updateStatusText();
  }

  async connect() {
    if (this.status === 'connecting') return;
    const srv = this.serverId ? App.server(this.serverId) : null;
    if (srv) {
      // 서버 정보가 바뀌었을 수 있으니 최신 값 사용
      this.protocol = srv.protocol; this.host = srv.host; this.port = srv.port; this.options = srv.options || {};
      if (!this.username) this.username = srv.username;
    }
    const needsLogin = this.protocol === 'ssh' || this.protocol === 'ftp' || this.protocol === 'ftps';
    let auth = this.protocol === 'serial' ? null : this.auth;
    if (!auth && srv && srv.credentialId && App.cred(srv.credentialId) && this.protocol !== 'serial') auth = { credentialId: srv.credentialId };
    // 세션에만 저장된 비밀번호가 있으면 로그인 창 없이 접속한다 (비밀번호는 메인 프로세스가 넣음)
    if (!auth && srv && srv.hasPassword && srv.username && this.protocol !== 'serial') auth = { username: srv.username };
    if (!auth && needsLogin && !(this.protocol !== 'ssh' && /^anonymous$/i.test(this.username))) {
      auth = await Dialogs.login({ host: this.host, port: this.port, protocol: this.protocol, username: this.username, serverId: this.serverId });
      if (!auth) { this.setStatus('closed', tx('접속을 취소했습니다.')); return; }
      this.auth = auth;
    }
    if (!auth && this.username && this.protocol !== 'serial') auth = { username: this.username };
    this.setStatus('connecting');
    this.scheduleFit();
    if (this.protocol === 'local') this.term.write(tf`\x1b[90m${this.title} 실행 중...\x1b[0m\r\n`);
    else if (this.protocol === 'serial') this.term.write(tf`\x1b[90m시리얼 ${this.host} (${serialDesc(this.options)}) 여는 중...\x1b[0m\r\n`);
    else this.term.write(tf`\x1b[90m${protoLabel(this.protocol)} ${this.host}:${this.port} 접속 중...\x1b[0m\r\n`);
    let r;
    try {
      r = await window.api.conn.open({
        id: this.id, protocol: this.protocol, host: this.host, port: this.port, options: this.options, shell: this.shell,
        label: srv ? srv.name : this.title, serverId: this.serverId || '',
        cols: this.term.cols, rows: this.term.rows, ...(auth || {}),
      });
    } catch (e) {
      r = { ok: false, error: e.message };
    }
    if (r.ok) {
      this.setStatus('connected');
      if (r.username) this.username = r.username;
      this.logFile = r.logFile || '';
      window.api.conn.resize(this.id, this.term.cols, this.term.rows);
      if (this.quick && !this.serverId) this._saveQuickHistory(auth);
      if (isFileProto(this.protocol) && (App.settings().autoOpenSftp || this.protocol !== 'ssh') && Terminals.active === this) Sftp.show(true);
      Sftp.onActiveChanged(Terminals.active);
      if (Terminals.active === this) this.term.focus();
      return;
    }
    if ((r.authFailed || r.needAuth) && needsLogin) {
      const cur = auth && auth.credentialId ? App.cred(auth.credentialId) : null;
      const again = await Dialogs.login({
        host: this.host, port: this.port, protocol: this.protocol,
        username: (cur && cur.username) || (auth && auth.username) || this.username,
        error: r.error, serverId: this.serverId,
      });
      if (again) {
        this.auth = again;
        this.status = 'idle';
        return this.connect();
      }
    }
    this.setStatus('error', tf`접속 실패: ${r.error}`);
  }

  async _saveQuickHistory(auth) {
    try {
      const r = await window.api.store.addQuickHistory({
        protocol: this.protocol, host: this.host, port: this.port, options: this.options,
        username: this.username || (auth && auth.username) || '',
        credentialId: (auth && auth.credentialId) || '',
      });
      if (r && r.snapshot) {
        App.setData(r.snapshot);
        if (r.server) { this.serverId = r.server.id; if (typeof Claude !== 'undefined') Claude.refreshMarks(); }
        if (r.created) toast(tf`빠른 연결 기록에 '${r.server.name}' 세션을 저장했습니다.`);
      }
    } catch { /* 기록 저장 실패는 접속에 영향 없음 */ }
  }

  focus() { if (this.term) this.term.focus(); }

  reconnect() {
    window.api.conn.close(this.id);
    this.status = 'idle';
    this.term.write('\r\n');
    this.connect();
  }

  dispose() {
    window.api.conn.close(this.id);
    this.ro.disconnect();
    this.term.dispose();
    this.pane.remove();
    this.tabEl.remove();
  }
}

// ---------- 웹(HTTP/HTTPS) 탭 ----------
class WebTab extends TermTab {
  _buildTerm() {
    this.term = null;
    this.interactive = false;
    this.broadcast = false;
    this.url = this._initialUrl || '';
    this.body.classList.add('web-body');
    const btn = (text, title, fn) => el('button', { text, title, on: { click: fn } });
    this.urlInput = el('input.urlbar', { spellcheck: 'false', on: { keydown: (e) => {
      if (e.key === 'Enter') {
        let u = this.urlInput.value.trim();
        if (u && !/^https?:\/\//i.test(u)) u = 'http://' + u;
        if (u) this.navigate(u);
      }
    } } });
    this.nav = el('div.webnav', null,
      btn('◀', tx('뒤로'), () => { if (this.webview.canGoBack()) this.webview.goBack(); }),
      btn('▶', tx('앞으로'), () => { if (this.webview.canGoForward()) this.webview.goForward(); }),
      btn('⟳', tx('새로 고침'), () => this.webview.reload()),
      this.urlInput,
      btn('🔑', tx('저장된 로그인을 이 페이지에 넣기'), () => this.fillLogin()),
      btn('↗', tx('기본 브라우저로 열기'), () => window.api.openExternal(this.currentUrl || this.url).catch((e) => toast(e.message, 'error'))),
      btn('🔧', tx('개발자 도구'), () => { try { this.webview.isDevToolsOpened() ? this.webview.closeDevTools() : this.webview.openDevTools(); } catch { /* ignore */ } }));
    this.errBox = el('div.weberr.hidden');
    this.saveBar = el('div.websave.hidden');
    this.webview = document.createElement('webview');
    this.webview.setAttribute('partition', 'persist:indieterm-web');
    this.webview.setAttribute('allowpopups', '');
    this.webview.setAttribute('src', 'about:blank');
    this.body.append(this.nav, this.saveBar, this.errBox, this.webview);
    this.attached = new Promise((resolve) => { this._resolveAttached = resolve; });
    this.webview.addEventListener('dom-ready', () => {
      if (!this.wcId) {
        this.wcId = this.webview.getWebContentsId();
        this._resolveAttached();
      }
    });
    this.webview.addEventListener('did-start-loading', () => { if (this.status !== 'connected') this.setStatus('connecting'); });
    this.webview.addEventListener('did-stop-loading', () => { if (this.started) this.setStatus('connected'); });
    this.webview.addEventListener('did-navigate', (e) => this._onNav(e.url));
    this.webview.addEventListener('did-navigate-in-page', (e) => { if (e.isMainFrame) this._onNav(e.url); });
    this.webview.addEventListener('page-title-updated', (e) => { this.tabEl.title = `${e.title}\n${this.currentUrl || ''}`; });
    this.webview.addEventListener('did-fail-load', (e) => {
      if (!e.isMainFrame || e.errorCode === -3) return;
      this._showError(tf`페이지를 열 수 없습니다: ${e.errorDescription || e.errorCode}\n${e.validatedURL || ''}`);
    });
  }

  async fillLogin() {
    if (!this.wcId) return;
    try {
      const n = await window.api.web.fill(this.wcId);
      if (n) toast(tx('저장된 로그인을 넣었습니다.'));
      else toast(tx('이 사이트에 저장된 로그인이 없거나 로그인 칸을 찾지 못했습니다. 로그인하면 저장할지 묻습니다.'));
    } catch (e) { toast(e.message, 'error'); }
  }

  // Chrome처럼 "로그인 정보를 저장할까요?" 막대
  showSavePrompt({ reqId, origin, username, update }) {
    if (this._saveReq) window.api.web.answerSave(this._saveReq, 'dismiss');
    this._saveReq = reqId;
    const answer = (action) => {
      if (this._saveReq !== reqId) return;
      this._saveReq = null;
      window.api.web.answerSave(reqId, action);
      this.saveBar.classList.add('hidden');
      if (action === 'save') toast(tx('로그인을 저장했습니다. 다음 접속 때 자동으로 넣습니다.'));
    };
    this.saveBar.innerHTML = '';
    this.saveBar.append(
      el('span.websave-text', { text: update ? tf`${origin}에 저장된 ${username || tx('(ID 없음)')}의 비밀번호를 바꿀까요?` : tf`${origin}의 로그인 정보(${username || tx('(ID 없음)')})를 저장할까요?` }),
      el('button.primary', { text: update ? tx('바꾸기') : tx('저장'), on: { click: () => answer('save') } }),
      update ? null : el('button', { text: tx('이 사이트는 저장 안 함'), on: { click: () => answer('never') } }),
      el('button', { text: tx('닫기'), on: { click: () => answer('dismiss') } }));
    this.saveBar.classList.remove('hidden');
  }

  _onNav(url) {
    if (!url || url === 'about:blank') return;
    this.currentUrl = url;
    if (document.activeElement !== this.urlInput) this.urlInput.value = url;
    this.errBox.classList.add('hidden');
    if (Terminals.active === this) Terminals.updateStatusText();
  }

  _showError(msg) {
    this.errBox.textContent = msg;
    this.errBox.classList.remove('hidden');
    this.setStatus('error');
  }

  scheduleFit() {}
  applySettings() {}
  _onContextMenu() {}
  focus() { try { this.webview.focus(); } catch { /* ignore */ } }

  setStatus(status) {
    this.status = status;
    for (const d of [this.dot, this.pDot]) d.className = `dot ${status}`;
    Sessions.render();
    if (Terminals.active === this) Terminals.updateStatusText();
  }

  async connect() {
    const srv = this.serverId ? App.server(this.serverId) : null;
    if (srv) {
      this.protocol = srv.protocol; this.host = srv.host; this.port = srv.port; this.options = srv.options || {};
      this.credentialId = (this.auth && this.auth.credentialId) || srv.credentialId || '';
      this.url = serverUrl(srv);
    }
    if (!this.url) this.url = serverUrl({ protocol: this.protocol, host: this.host, port: this.port, options: this.options });
    this.urlInput.value = this.url;
    this.setStatus('connecting');
    await this.attached;
    await window.api.web.register(this.wcId, {
      tabId: this.id, host: this.host, ignoreCert: !!(this.options && this.options.ignoreCert), credentialId: this.credentialId || '',
      serverId: this.serverId || '',
    });
    this.navigate(this.url);
  }

  navigate(url) {
    this.started = true;
    this.errBox.classList.add('hidden');
    this.webview.loadURL(url).catch(() => { /* did-fail-load에서 처리 */ });
  }

  reconnect() {
    if (!this.started) { this.connect(); return; }
    this.errBox.classList.add('hidden');
    if (this.currentUrl) this.webview.reload(); else this.navigate(this.url);
  }

  dispose() {
    if (this.wcId) window.api.web.unregister(this.wcId);
    this.pane.remove();
    this.tabEl.remove();
  }
}

const Terminals = {
  tabs: [],
  active: null,
  layout: 'single',
  visible: [],
  multi: false,
  dragTab: null,
  history: [],
  histPos: -1,

  init() {
    window.api.on('conn:data', ({ id, data }) => { const t = this.byId(id); if (t && t.term) t.term.write(data); });
    window.api.ping.onResult((ev) => { const t = this.byId(ev.monId); if (t && t.onPing) t.onPing(ev); });
    window.api.capture.onPackets((ev) => { const t = this.byId(ev.capId); if (t && t.onPackets) t.onPackets(ev); });
    window.api.capture.onState((ev) => { const t = this.byId(ev.capId); if (t && t.onCaptureState) t.onCaptureState(ev); });
    window.api.on('web:auth', async ({ reqId, tabId, host, port, realm, retry }) => {
      const t = this.byId(tabId);
      if (t) this.activate(t);
      const a = await Dialogs.login({
        title: tx('웹 로그인'), host, port, protocol: (t && t.protocol) || 'http', username: '',
        error: retry ? tx('로그인에 실패했습니다. 다시 입력하세요.') : (realm ? tf`영역: ${realm}` : ''),
      });
      window.api.web.answerAuth(reqId, a);
    });
    window.api.on('web:savePrompt', (ev) => {
      const t = this.byId(ev.tabId);
      if (t && t.showSavePrompt) t.showSavePrompt(ev); else window.api.web.answerSave(ev.reqId, 'dismiss');
    });
    window.api.on('web:newWindow', ({ wcId, url }) => {
      const src = this.tabs.find((t) => t.wcId === wcId);
      this.openUrl(url, src ? { options: { ignoreCert: src.options.ignoreCert }, credentialId: src.credentialId } : {});
    });
    window.api.on('conn:status', ({ id, status, message }) => {
      const t = this.byId(id);
      if (t && (status === 'closed' || status === 'error') && t.status === 'connected') t.setStatus(status, message);
    });
    window.api.on('hostkey:ask', async (info) => {
      const ok = await Dialogs.hostKey(info);
      window.api.conn.answerHostKey(info.reqId, ok);
    });
    $('#layout-select').addEventListener('change', (e) => this.setLayout(e.target.value));
    $('#btn-multi').addEventListener('click', () => this.setMulti(!this.multi));
    $('#mb-all').addEventListener('click', () => this.setAllBroadcast(true));
    $('#mb-none').addEventListener('click', () => this.setAllBroadcast(false));
    $('#tab-add').addEventListener('click', () => { $('#qc-host').focus(); $('#qc-host').select(); });
    const cmd = $('#mb-cmd');
    cmd.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const line = cmd.value;
        const targets = this.broadcastTargets();
        if (!targets.length) { toast(tx('동시 입력 대상으로 체크된 접속 중 터미널이 없습니다.')); return; }
        for (const t of targets) window.api.conn.write(t.id, line + '\r');
        if (line) this.history.unshift(line);
        this.histPos = -1;
        cmd.value = '';
      } else if (e.key === 'ArrowUp') {
        if (this.histPos < this.history.length - 1) { this.histPos++; cmd.value = this.history[this.histPos]; }
        e.preventDefault();
      } else if (e.key === 'ArrowDown') {
        if (this.histPos > 0) { this.histPos--; cmd.value = this.history[this.histPos]; } else { this.histPos = -1; cmd.value = ''; }
        e.preventDefault();
      }
    });
    App.onData(() => { for (const t of this.tabs) t.applySettings(); });
  },

  list() { return this.tabs; },
  byId(id) { return this.tabs.find((t) => t.id === id); },

  openServer(s, { forceNew = false, credentialId = '' } = {}) {
    if (!forceNew) {
      const existing = this.tabs.find((t) => t.serverId === s.id && (t.status === 'connected' || t.status === 'connecting'));
      if (existing) { this.activate(existing); return existing; }
    }
    if (isWebProto(s.protocol) && s.options && s.options.openMode === 'external') {
      window.api.openExternal(serverUrl(s)).catch((e) => toast(e.message, 'error'));
      return null;
    }
    const t = this.create({ serverId: s.id, protocol: s.protocol, host: s.host, port: s.port, title: s.name, username: s.username, options: s.options, auth: credentialId ? { credentialId } : null, credentialId });
    t.connect();
    return t;
  },

  openLocal(shell) {
    const t = this.create({ protocol: 'local', host: 'localhost', port: 0, shell: shell.id, title: shell.label });
    t.connect();
    return t;
  },

  openUrl(url, extra = {}) {
    const q = parseQuick(url);
    if (!q) return null;
    const t = this.create({ protocol: q.protocol, host: q.host, port: q.port || defaultPort(q.protocol), title: q.host, url, ...extra });
    t.connect();
    return t;
  },

  openQuick({ protocol, host, port, username, password, path, credentialId, options: extraOptions }) {
    const options = { ...(path ? { path } : {}), ...(extraOptions || {}) };
    let auth = username && password ? { username, password } : null;
    if (credentialId && protocol !== 'serial') {
      auth = { credentialId };
      const c = App.cred(credentialId);
      if (c && !username) username = c.username;
    }
    const title = protocol === 'serial' ? host : (username ? `${username}@${host}` : host);
    const t = this.create({ protocol, host, port, title, username, options, auth, quick: true });
    t.connect();
    return t;
  },

  create(opts) {
    const Cls = opts.kind === 'ping' ? PingTab : opts.kind === 'capture' ? CaptureTab : isWebProto(opts.protocol) ? WebTab : TermTab;
    const t = new Cls(opts);
    this.tabs.push(t);
    $('#tabs').append(t.tabEl);
    $('#term-area').append(t.pane);
    $('#welcome').classList.add('hidden');
    t.bcBox.checked = t.broadcast;
    if (typeof Claude !== 'undefined' && t.serverId) Claude.refreshMarks();
    this.activate(t);
    return t;
  },

  activate(t) {
    if (!t) return;
    const prev = this.active;
    this.active = t;
    for (const x of this.tabs) x.tabEl.classList.toggle('active', x === t);
    this.ensureVisible(t, prev);
    this.applyLayout();
    t.tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    setTimeout(() => t.focus(), 0);
    this.updateStatusText();
    Sftp.onActiveChanged(t);
  },

  focusPane(t) {
    if (this.active !== t) {
      this.active = t;
      for (const x of this.tabs) x.tabEl.classList.toggle('active', x === t);
      for (const x of this.tabs) x.pane.classList.toggle('focused', x === t);
      this.updateStatusText();
      Sftp.onActiveChanged(t);
    }
  },

  ensureVisible(t, prev) {
    const slots = LAYOUT_SLOTS[this.layout];
    this.visible = this.visible.filter((x) => this.tabs.includes(x));
    if (slots === Infinity) { this.visible = [...this.tabs]; return; }
    if (this.visible.includes(t)) return;
    if (this.visible.length < slots) { this.visible.push(t); return; }
    const idx = prev ? this.visible.indexOf(prev) : -1;
    this.visible[idx >= 0 ? idx : 0] = t;
  },

  fillVisible() {
    const slots = LAYOUT_SLOTS[this.layout];
    if (slots === Infinity) { this.visible = [...this.tabs]; return; }
    this.visible = this.visible.filter((x) => this.tabs.includes(x)).slice(0, slots);
    if (this.active && !this.visible.includes(this.active)) {
      if (this.visible.length >= slots) this.visible.pop();
      this.visible.unshift(this.active);
    }
    const start = Math.max(0, this.tabs.indexOf(this.active));
    for (let i = 0; i < this.tabs.length && this.visible.length < slots; i++) {
      const t = this.tabs[(start + i) % this.tabs.length];
      if (!this.visible.includes(t)) this.visible.push(t);
    }
  },

  setLayout(layout) {
    this.layout = layout;
    $('#layout-select').value = layout;
    this.fillVisible();
    this.applyLayout();
  },

  applyLayout() {
    const area = $('#term-area');
    area.className = '';
    area.style.gridTemplateColumns = '';
    area.style.gridTemplateRows = '';
    if (this.layout === 'all') {
      const n = Math.max(1, this.tabs.length);
      const cols = Math.ceil(Math.sqrt(n));
      const rows = Math.ceil(n / cols);
      area.classList.add('layout-all');
      area.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
      area.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
    } else {
      area.classList.add(`layout-${this.layout}`);
    }
    if (this.layout === 'single') this.visible = this.active ? [this.active] : [];
    const order = this.layout === 'all' ? this.tabs : this.visible;
    for (const t of this.tabs) {
      const i = order.indexOf(t);
      t.pane.classList.toggle('off', i < 0);
      t.pane.style.order = String(i < 0 ? 999 : i);
      t.pane.classList.toggle('focused', t === this.active);
      t.tabEl.classList.toggle('visible', i >= 0);
      if (i >= 0) t.scheduleFit();
    }
    $('#welcome').classList.toggle('hidden', this.tabs.length > 0);
  },

  moveTab(from, to) {
    if (!from || !to || from === to) return;
    const fi = this.tabs.indexOf(from);
    this.tabs.splice(fi, 1);
    const ti = this.tabs.indexOf(to);
    this.tabs.splice(ti, 0, from);
    to.tabEl.before(from.tabEl);
    this.applyLayout();
  },

  cycle(dir) {
    if (this.tabs.length < 2) return;
    const i = this.tabs.indexOf(this.active);
    this.activate(this.tabs[(i + dir + this.tabs.length) % this.tabs.length]);
  },

  close(t) {
    const i = this.tabs.indexOf(t);
    if (i < 0) return;
    Sftp.onTabClosed(t);
    t.dispose();
    this.tabs.splice(i, 1);
    this.visible = this.visible.filter((x) => x !== t);
    if (this.active === t) {
      this.active = null;
      const next = this.tabs[Math.min(i, this.tabs.length - 1)];
      if (next) { this.fillVisible(); this.activate(next); }
      else { this.applyLayout(); Sftp.onActiveChanged(null); this.updateStatusText(); }
    } else {
      this.fillVisible();
      this.applyLayout();
    }
    this.refreshMulti();
    Sessions.render();
  },

  tabMenu(e, t) {
    if (t.kind) {
      ContextMenu.show(e.clientX, e.clientY, [
        { label: tx('이름 바꾸기'), action: () => t.rename() },
        ...(t.menuItems ? t.menuItems() : []),
        '-',
        { label: tx('닫기'), action: () => this.close(t) },
      ]);
      return;
    }
    const netHost = t.protocol !== 'local' && t.protocol !== 'serial';
    ContextMenu.show(e.clientX, e.clientY, [
      { label: tx('이름 바꾸기'), action: () => t.rename() },
      { label: tx('다시 접속'), action: () => t.reconnect() },
      { label: tx('같은 서버 새 탭으로 열기'), action: () => {
        const n = this.create({ serverId: t.serverId, protocol: t.protocol, host: t.host, port: t.port, title: t.title, username: t.username, auth: t.auth, options: t.options, shell: t.shell, url: t.url });
        n.connect();
      } },
      t.protocol === 'serial' ? { label: tx('Break 신호 보내기'), disabled: t.status !== 'connected', action: () => window.api.conn.sendBreak(t.id).then(() => toast(tx('Break 신호를 보냈습니다.'))).catch((er) => toast(er.message, 'error')) } : null,
      netHost ? { label: tx('포트 스캔'), action: () => Tools.portScan(t.host) } : null,
      netHost ? { label: tx('Ping 모니터'), action: () => Tools.pingMonitor([t.host]) } : null,
      t.logFile ? '-' : null,
      t.logFile ? { label: tx('작업 기록 파일 열기'), action: async () => { const err = await window.api.log.openFile(t.logFile); if (err) toast(err); } } : null,
      t.logFile ? { label: tx('작업 기록 폴더 열기'), action: () => window.api.log.openDir() } : null,
      t.claudeAllow ? '-' : null,
      t.claudeAllow ? { label: tx('Claude 계속 허용 그만'), action: () => Claude.setTabAllowed(t, false) } : null,
      '-',
      { label: tx('닫기'), action: () => this.close(t) },
      { label: tx('다른 탭 모두 닫기'), action: async () => {
        const others = this.tabs.filter((x) => x !== t);
        if (others.length && await Dialogs.confirm(tx('탭 닫기'), tf`다른 탭 ${others.length}개를 닫을까요?`, { okLabel: tx('닫기') })) others.forEach((x) => this.close(x));
      } },
    ]);
  },

  // ---------- 입력 / 동시 입력 ----------
  broadcastTargets() {
    return this.tabs.filter((t) => t.interactive && t.broadcast && t.status === 'connected');
  },

  input(t, data) {
    if (t.status !== 'connected') {
      if ((t.status === 'closed' || t.status === 'error') && /^[rR\r]$/.test(data)) t.reconnect();
      return;
    }
    if (!t.interactive) return;
    this.send(t, data);
  },

  // 동시 입력이 켜져 있으면 체크된 모든 터미널로, 아니면 이 터미널로 보낸다.
  send(t, data) {
    if (this.multi && t.broadcast) {
      for (const x of this.broadcastTargets()) window.api.conn.write(x.id, data);
    } else {
      window.api.conn.write(t.id, data);
    }
  },

  async paste(t, text) {
    if (!text) return;
    const norm = text.replace(/\r\n?/g, '\n');
    const lines = norm.split('\n');
    const endsWithNewline = norm.endsWith('\n');
    if (endsWithNewline) lines.pop();
    const multiLine = lines.length > 1 || (lines.length === 1 && endsWithNewline);
    const targets = this.multi && t.broadcast ? this.broadcastTargets().length : 1;
    const st = App.settings();
    // 아주 많은 줄이거나, 설정에서 확인을 켠 경우에만 한 번 묻는다.
    if (multiLine && (st.pasteConfirm || lines.length > 500)) {
      const preview = lines.slice(0, 8).join('\n') + (lines.length > 8 ? tf`\n… (${lines.length}줄)` : '');
      const ok = await Dialogs.confirm(tx('여러 줄 붙여넣기'),
        tf`${lines.length}줄을 ${targets > 1 ? tf`${targets}개 터미널에 동시에` : tx('이 터미널에')} 붙여넣을까요? 각 줄이 바로 실행됩니다.\n\n${preview}`,
        { okLabel: tx('붙여넣기') });
      if (!ok) return;
    }
    if (!multiLine || !t.interactive || t.status !== 'connected') {
      t.term.paste(text);
      t.term.focus();
      return;
    }
    // 여러 줄: 한 줄씩 Enter를 붙여 바로 실행되게 보낸다(브래킷 붙여넣기 모드를 쓰지 않음).
    // 장비가 빠른 입력을 놓치지 않도록 줄 사이에 설정한 만큼 쉰다(0이면 한꺼번에).
    const delay = Math.max(0, Number(st.pasteLineDelay) || 0);
    const chunks = lines.map((ln, i) => (i < lines.length - 1 || endsWithNewline) ? ln + '\r' : ln);
    t.term.focus();
    if (!delay) { this.send(t, chunks.join('')); return; }
    if (t._pasting) t._pasting.cancel = true;
    const job = { cancel: false };
    t._pasting = job;
    for (let i = 0; i < chunks.length; i++) {
      if (job.cancel || t.status !== 'connected') break;
      if (chunks[i]) this.send(t, chunks[i]);
      if (i < chunks.length - 1) await new Promise((r) => setTimeout(r, delay));
    }
    if (t._pasting === job) t._pasting = null;
  },

  setMulti(on) {
    this.multi = on;
    document.body.classList.toggle('multi', on);
    $('#btn-multi').classList.toggle('on', on);
    $('#multibar').classList.toggle('hidden', !on);
    if (on && this.layout === 'single' && this.tabs.length > 1) this.setLayout('all');
    this.refreshMulti();
    for (const t of this.tabs) t.scheduleFit();
    if (on) toast(tx('동시 입력이 켜졌습니다. 체크된 모든 터미널에 같은 키 입력이 전송됩니다.'));
  },

  setAllBroadcast(v) {
    for (const t of this.tabs) { if (!t.interactive) continue; t.broadcast = v; t.bcBox.checked = v; }
    this.refreshMulti();
  },

  refreshMulti() {
    for (const t of this.tabs) {
      t.bcMark.classList.toggle('hidden', !(this.multi && t.broadcast));
      t.pane.classList.toggle('broadcast', this.multi && t.broadcast);
    }
    $('#mb-count').textContent = String(this.broadcastTargets().length);
  },

  updateStatusText() {
    const t = this.active;
    if (!t) { setStatus(tx('준비')); return; }
    const state = { idle: tx('대기'), connecting: tx('접속 중'), connected: tx('접속됨'), closed: tx('끊김'), error: tx('오류') }[t.status] || t.status;
    if (t.statusLine) { setStatus(t.statusLine()); return; }
    const where = t.protocol === 'local' ? t.title : t.protocol === 'serial' ? tf`시리얼 ${t.host} (${serialDesc(t.options)})` : isWebProto(t.protocol) ? (t.currentUrl || t.url || t.host) : `${protoLabel(t.protocol)} ${t.username ? t.username + '@' : ''}${t.host}:${t.port}`;
    setStatus(tf`${where} · ${state} · 탭 ${this.tabs.length}개`);
  },
};
