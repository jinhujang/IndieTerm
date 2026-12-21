'use strict';
/* global el, $, App, Dialogs, Modal, field, Terminals, Tools, TermTab, toast, setStatus, formatBytes, ContextMenu */

// =====================================================================
// Ping 모니터 탭
// =====================================================================
const PING_HISTORY = 60;

class PingTab extends TermTab {
  _buildTerm() {
    this.term = null;
    this.kind = 'ping';
    this.interactive = false;
    this.broadcast = false;
    this.hosts = (this.options.hosts || []).slice();
    this.timeoutMs = this.options.timeout || 1000;
    this.size = this.options.size || 32;
    this.rows = new Map();
    this.running = false;
    this.body.classList.add('mon-body');
    const btn = (text, title, fn, cls) => el(`button${cls || ''}`, { text, title, on: { click: fn } });
    this.startBtn = btn(tx('■ 정지'), tx('모니터링 시작/정지'), () => (this.running ? this.stop() : this.connect()));
    this.onlyDown = el('input', { type: 'checkbox', on: { change: () => this.renderAll() } });
    this.beep = el('input', { type: 'checkbox', checked: !!this.options.beep });
    this.summary = el('span.mon-sum');
    this.bar = el('div.monbar', null,
      this.startBtn,
      btn(tx('대상 바꾸기…'), tx('IP 목록 편집'), () => this.editTargets()),
      btn(tx('통계 초기화'), tx('보냄/받음/손실 숫자를 0으로'), () => this.resetStats()),
      btn(tx('기록 저장'), tx('결과와 상태 변화 기록을 CSV로 저장'), () => this.exportCsv()),
      el('label', { title: tx('응답이 없는 대상만 보기') }, this.onlyDown, tx(' 끊긴 것만')),
      el('label', { title: tx('상태가 바뀌면 소리로 알림') }, this.beep, tx(' 소리 알림')),
      el('span.spacer'),
      this.summary);
    this.table = el('div.ping-table');
    this.log = el('div.ping-log');
    this.logTitle = el('div.ping-log-title', { text: tx('상태 변화 기록') });
    this.body.append(this.bar, this.table, this.logTitle, this.log);
    this.single = this.hosts.length === 1;
    this.body.classList.toggle('single', this.single);
    if (this.single) this.logTitle.textContent = tf`${this.hosts[0]} 응답 기록`;
    for (const h of this.hosts) this._row(h);
    this.renderAll();
  }

  scheduleFit() {}
  applySettings() {}
  _onContextMenu() {}
  focus() {}
  tabTooltip() { const h = this.options.hosts || []; return tf`Ping 모니터: ${h.slice(0, 8).join(', ')}${h.length > 8 ? ' …' : ''}`; }

  statusLine() {
    const st = this._stats();
    return tf`Ping 모니터 · 대상 ${this.hosts.length}개 · 응답 ${st.up} · 불안정 ${st.flaky} · 끊김 ${st.down}${this.running ? '' : tx(' · 정지됨')}`;
  }

  menuItems() {
    return [
      { label: this.running ? tx('정지') : tx('다시 시작'), action: () => (this.running ? this.stop() : this.connect()) },
      { label: tx('대상 바꾸기…'), action: () => this.editTargets() },
      { label: tx('통계 초기화'), action: () => this.resetStats() },
    ];
  }

  _row(host) {
    let r = this.rows.get(host);
    if (r) return r;
    r = { host, ip: '', sent: 0, recv: 0, last: null, min: null, max: null, sum: 0, streakFail: 0, hist: [], state: 'wait', since: Date.now(), ttl: null, text: '' };
    this.rows.set(host, r);
    return r;
  }

  setStatus(status) {
    this.status = status;
    for (const d of [this.dot, this.pDot]) d.className = `dot ${status}`;
    if (Terminals.active === this) Terminals.updateStatusText();
  }

  async connect() {
    if (!this.hosts.length) { this.editTargets(); return; }
    try {
      await window.api.ping.start(this.id, this.hosts, { timeout: this.timeoutMs, size: this.size });
      this.running = true;
      this.startBtn.textContent = tx('■ 정지');
      this.setStatus('connected');
      this._addLog(null, tf`모니터링 시작: ${this.hosts.length}개 대상, 1초마다, 응답 대기 ${this.timeoutMs}ms`);
    } catch (e) {
      this.setStatus('error');
      toast(e.message, 'error');
    }
  }

  stop() {
    window.api.ping.stop(this.id);
    this.running = false;
    this.startBtn.textContent = tx('▶ 시작');
    this.setStatus('closed');
    this._addLog(null, tx('모니터링을 멈췄습니다.'));
    this._tick();
  }

  reconnect() { if (this.running) window.api.ping.stop(this.id); this.connect(); }

  resetStats() {
    for (const r of this.rows.values()) Object.assign(r, { sent: 0, recv: 0, min: null, max: null, sum: 0, hist: [] });
    this.renderAll();
  }

  async editTargets() {
    const res = await Tools.pingDialog(this.hosts.join('\n'), { editing: true, timeout: this.timeoutMs, size: this.size });
    if (!res) return;
    if (this.running) window.api.ping.stop(this.id);
    this.hosts = res.hosts;
    this.timeoutMs = res.timeout;
    this.size = res.size;
    const old = this.rows;
    this.rows = new Map();
    for (const h of this.hosts) this.rows.set(h, old.get(h) || null);
    for (const h of this.hosts) if (!this.rows.get(h)) { this.rows.delete(h); this._row(h); }
    this.single = this.hosts.length === 1;
    this.body.classList.toggle('single', this.single);
    this.logTitle.textContent = this.single ? tf`${this.hosts[0]} 응답 기록` : tx('상태 변화 기록');
    this.setTitle(this.single ? `Ping ${this.hosts[0]}` : tf`Ping 모니터 (${this.hosts.length})`);
    this.renderAll();
    this.connect();
  }

  onPing(ev) {
    const r = this.rows.get(ev.host);
    if (!r) return;
    if (ev.info) { r.ip = ev.ip; this._schedule(); return; }
    r.sent++;
    r.text = ev.text || '';
    if (ev.ok) {
      r.recv++;
      r.last = ev.rtt;
      r.ttl = ev.ttl;
      r.sum += ev.rtt;
      r.min = r.min == null ? ev.rtt : Math.min(r.min, ev.rtt);
      r.max = r.max == null ? ev.rtt : Math.max(r.max, ev.rtt);
      r.streakFail = 0;
    } else {
      r.last = null;
      r.streakFail++;
      if (ev.resolveFailed) r.streakFail = Math.max(r.streakFail, 3);
    }
    r.hist.push(ev.ok ? ev.rtt : -1);
    if (r.hist.length > PING_HISTORY) r.hist.shift();
    // 상태: 응답(최근 성공) / 불안정(최근 실패, 하지만 3번 연속은 아님) / 끊김(3번 연속 실패)
    const prev = r.state;
    let state = ev.ok ? 'up' : r.streakFail >= 3 ? 'down' : (prev === 'wait' ? 'wait' : 'flaky');
    if (ev.ok && r.hist.slice(-10).some((x) => x < 0)) state = 'flaky';
    if (ev.ok && prev === 'down') state = 'up';
    if (state !== prev && !(prev === 'flaky' && state === 'up' && r.hist.slice(-10).some((x) => x < 0))) {
      const major = (prev === 'down' && state !== 'down') || state === 'down' || (prev === 'wait' && state === 'up');
      r.state = state;
      r.since = Date.now();
      if (major && prev !== 'wait') {
        this._addLog(r, state === 'down' ? tf`${r.host} 응답 없음 (끊김)` : tf`${r.host} 응답 다시 옴${ev.ok ? ` (${fmtMs(ev.rtt)})` : ''}`, state === 'down' ? 'bad' : 'good');
        if (this.beep.checked) beep(state === 'down' ? 330 : 880);
      } else if (prev === 'wait' && state === 'down') {
        this._addLog(r, tf`${r.host} 처음부터 응답 없음`, 'bad');
      }
    } else {
      r.state = state;
    }
    if (this.single) this._addLog(r, ev.ok ? tf`응답 ${r.ip || r.host}: ${fmtMs(ev.rtt)}${ev.ttl ? ` TTL=${ev.ttl}` : ''}` : (ev.text || tx('응답 없음')), ev.ok ? '' : 'bad', true);
    this._schedule();
  }

  _schedule() {
    if (this._raf) return;
    this._raf = setTimeout(() => { this._raf = null; this._tick(); }, 200);
  }

  _stats() {
    let up = 0; let down = 0; let flaky = 0;
    for (const r of this.rows.values()) { if (r.state === 'up') up++; else if (r.state === 'down') down++; else if (r.state === 'flaky') flaky++; }
    return { up, down, flaky };
  }

  _tick() {
    this.renderAll();
    const st = this._stats();
    this.summary.textContent = tf`응답 ${st.up} · 불안정 ${st.flaky} · 끊김 ${st.down} / ${this.rows.size}`;
    const worst = st.down ? 'error' : st.flaky ? 'connecting' : 'connected';
    if (this.running) for (const d of [this.dot, this.pDot]) d.className = `dot ${worst}`;
    if (Terminals.active === this) Terminals.updateStatusText();
  }

  renderAll() {
    const t = this.table;
    const head = el('div.pr.ph', null, el('span.c-st', { text: '' }), el('span.c-host', { text: tx('대상') }), el('span.c-last', { text: tx('응답') }),
      el('span.c-num', { text: tx('평균') }), el('span.c-num', { text: tx('최소') }), el('span.c-num', { text: tx('최대') }),
      el('span.c-num', { text: tx('보냄') }), el('span.c-num', { text: tx('손실') }), el('span.c-since', { text: tx('상태 유지') }), el('span.c-hist', { text: tf`최근 ${PING_HISTORY}회` }));
    const frag = document.createDocumentFragment();
    frag.append(head);
    const now = Date.now();
    for (const r of this.rows.values()) {
      if (this.onlyDown.checked && r.state === 'up') continue;
      const loss = r.sent ? Math.round(((r.sent - r.recv) / r.sent) * 1000) / 10 : 0;
      const hist = el('span.c-hist');
      const maxRtt = Math.max(5, ...r.hist.filter((x) => x >= 0));
      for (const x of r.hist) {
        const b = el('i');
        if (x < 0) { b.className = 'fail'; b.style.height = '100%'; } else { b.style.height = `${Math.max(12, Math.round((x / maxRtt) * 100))}%`; if (x > 100) b.className = 'slow'; }
        hist.append(b);
      }
      const stLabel = { up: tx('응답'), down: tx('끊김'), flaky: tx('불안정'), wait: tx('대기') }[r.state];
      frag.append(el(`div.pr.s-${r.state}`, { title: `${r.host}${r.ip && r.ip !== r.host ? ` (${r.ip})` : ''}\n${r.text || ''}`, on: { contextmenu: (e) => this._rowMenu(e, r) } },
        el('span.c-st', null, el('b.sd'), el('small', { text: stLabel })),
        el('span.c-host', null, el('span', { text: r.host }), r.ip && r.ip !== r.host ? el('small', { text: r.ip }) : null),
        el('span.c-last', { text: r.last != null ? fmtMs(r.last) : (r.sent ? tx('시간 초과') : '-') }),
        el('span.c-num', { text: r.recv ? fmtMs(r.sum / r.recv) : '-' }),
        el('span.c-num', { text: r.min != null ? fmtMs(r.min) : '-' }),
        el('span.c-num', { text: r.max != null ? fmtMs(r.max) : '-' }),
        el('span.c-num', { text: `${r.recv}/${r.sent}` }),
        el('span.c-num', { text: `${loss}%` }),
        el('span.c-since', { text: r.sent ? fmtDur(now - r.since) : '-' }),
        hist));
    }
    t.innerHTML = '';
    t.append(frag);
  }

  _rowMenu(e, r) {
    e.preventDefault();
    ContextMenu.show(e.clientX, e.clientY, [
      { label: tf`${r.host}만 따로 창으로 보기`, action: () => Tools.openPingTabs([r.host], { timeout: this.timeoutMs, size: this.size, beep: this.beep.checked }) },
      { label: tx('포트 스캔'), action: () => Tools.portScan(r.ip || r.host) },
      { label: tx('주소 복사'), action: () => window.api.clip.write(r.ip || r.host) },
    ]);
  }

  _addLog(r, text, cls = '', perReply = false) {
    const d = new Date();
    const ts = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    this.events = this.events || [];
    if (!perReply) this.events.push({ ts: d.toISOString(), host: r ? r.host : '', text });
    const line = el(`div${cls ? '.' + cls : ''}`, null, el('span.ts', { text: ts }), ` ${text}`);
    const stick = this.log.scrollTop + this.log.clientHeight >= this.log.scrollHeight - 4;
    this.log.append(line);
    while (this.log.childNodes.length > 1000) this.log.firstChild.remove();
    if (stick) this.log.scrollTop = this.log.scrollHeight;
  }

  async exportCsv() {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [tx('대상,IP,상태,보냄,받음,손실(%),평균(ms),최소(ms),최대(ms)')];
    for (const r of this.rows.values()) {
      const loss = r.sent ? Math.round(((r.sent - r.recv) / r.sent) * 1000) / 10 : 0;
      lines.push([q(r.host), q(r.ip), q({ up: tx('응답'), down: tx('끊김'), flaky: tx('불안정'), wait: tx('대기') }[r.state]), r.sent, r.recv, loss,
        r.recv ? (r.sum / r.recv).toFixed(1) : '', r.min ?? '', r.max ?? ''].join(','));
    }
    lines.push('', tx('시각,대상,내용'));
    for (const ev of this.events || []) lines.push([q(ev.ts), q(ev.host), q(ev.text)].join(','));
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const f = await window.api.dialog.saveText(`ping-monitor-${stamp}.csv`, lines.join('\r\n'));
    if (f) toast(tf`저장했습니다: ${f}`, 'ok');
  }

  dispose() {
    window.api.ping.stop(this.id);
    clearTimeout(this._raf);
    this.pane.remove();
    this.tabEl.remove();
  }
}

function fmtMs(v) { return v < 1 ? '<1ms' : v < 10 ? `${v.toFixed(1)}ms` : `${Math.round(v)}ms`; }
function fmtDur(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return tf`${s}초`;
  if (s < 3600) return tf`${Math.floor(s / 60)}분 ${s % 60}초`;
  return tf`${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`;
}
let _audio = null;
function beep(freq) {
  try {
    _audio = _audio || new AudioContext();
    const o = _audio.createOscillator(); const g = _audio.createGain();
    o.frequency.value = freq; g.gain.value = 0.08;
    o.connect(g); g.connect(_audio.destination);
    o.start(); o.stop(_audio.currentTime + 0.18);
  } catch { /* 소리 장치 없음 */ }
}

// =====================================================================
// 패킷 캡처 탭
// =====================================================================
const CAP_ROW_H = 20;
const CAP_MAX_ROWS = 200000;

class CaptureTab extends TermTab {
  _buildTerm() {
    this.term = null;
    this.kind = 'capture';
    this.interactive = false;
    this.broadcast = false;
    this.packets = [];
    this.view = [];
    this.selectedNo = 0;
    this.running = false;
    this.t0 = 0;
    this.filterFn = null;
    this.body.classList.add('cap-body');
    const btn = (text, title, fn) => el('button', { text, title, on: { click: fn } });

    this.devSel = el('select.cap-dev', { title: tx('캡처할 네트워크 어댑터') });
    this.bpf = el('input.cap-bpf', { placeholder: tx('캡처 필터 (선택): host 192.168.0.1, port 22, not arp'), spellcheck: 'false', title: tx('캡처할 때부터 거를 조건 (BPF 문법)') });
    this.promisc = el('input', { type: 'checkbox', checked: true });
    this.startBtn = btn(tx('▶ 시작'), tx('캡처 시작'), () => (this.running ? this.stopCapture() : this.startCapture()));
    this.startBtn.classList.add('primary');
    this.countEl = el('span.cap-count', { text: '' });
    this.bar1 = el('div.monbar', null,
      this.devSel, btn('⟳', tx('어댑터 목록 새로 읽기'), () => this.loadDevices()), this.bpf,
      el('label', { title: tx('내 PC로 오지 않는 패킷도 받기 (미러 포트 분석에 필요)') }, this.promisc, tx(' 모든 패킷')),
      this.startBtn,
      btn(tx('지우기'), tx('목록 비우기'), () => this.clearAll()),
      btn(tx('열기…'), tx('pcap/pcapng 파일 열기'), () => this.openFile()),
      btn(tx('저장…'), tx('pcap 파일로 저장 (Wireshark에서 열 수 있음)'), () => this.saveFile()));

    this.dfilter = el('input.cap-df', { placeholder: tx('표시 필터: arp, dhcp, icmp, dns, stp, lldp, cdp, tcp.port==22, ip.addr==192.168.0.10, !arp'), spellcheck: 'false' });
    this.dfilter.addEventListener('input', () => { clearTimeout(this._dfT); this._dfT = setTimeout(() => this.applyFilter(), 250); });
    this.autoscroll = el('input', { type: 'checkbox', checked: true });
    const chip = (label, f) => el('button.chip', { text: label, title: f, on: { click: () => { this.dfilter.value = f; this.applyFilter(); } } });
    this.bar2 = el('div.monbar', null, this.dfilter,
      chip('ARP', 'arp'), chip('DHCP', 'dhcp'), chip('ICMP', 'icmp or icmpv6'), chip('DNS', 'dns'),
      chip('STP·LLDP·CDP', 'stp or lldp or cdp or pvst+'), chip(tx('오류'), 'warn'), chip(tx('전체'), ''),
      el('label', null, this.autoscroll, tx(' 자동 스크롤')), el('span.spacer'),
      btn(tx('TCP 스트림 따라가기'), tx('고른 패킷이 속한 TCP 연결의 데이터를 순서대로 모아 봅니다'), () => this.followStream()), this.countEl);

    this.listHead = el('div.cap-row.cap-head', null,
      el('span.c-no', { text: 'No.' }), el('span.c-time', { text: tx('시간(초)') }), el('span.c-src', { text: tx('출발지') }),
      el('span.c-dst', { text: tx('목적지') }), el('span.c-proto', { text: tx('프로토콜') }), el('span.c-len', { text: tx('길이') }), el('span.c-info', { text: tx('정보') }));
    this.spacer = el('div.cap-spacer');
    this.rowsBox = el('div.cap-rows');
    this.list = el('div.cap-list', { tabindex: '0', dataset: { noI18n: '' }, on: { scroll: () => this.renderRows(), keydown: (e) => this._listKey(e) } }, this.spacer, this.rowsBox);
    this.detail = el('div.cap-detail');
    this.hex = el('div.cap-hex');
    this.npcapBox = el('div.cap-npcap.hidden');
    this.lower = el('div.cap-lower', null, this.detail, this.hex);
    this.splitter = el('div.cap-split', { title: tx('끌어서 크기 조절') });
    this._initSplit();
    this.body.append(this.bar1, this.bar2, this.npcapBox, this.listHead, this.list, this.splitter, this.lower);
    this.ro = new ResizeObserver(() => this.renderRows());
    this.ro.observe(this.list);
    this.loadDevices();
  }

  scheduleFit() {}
  applySettings() {}
  _onContextMenu() {}
  focus() {}
  tabTooltip() { return tx('패킷 캡처'); }

  setStatus(status) {
    this.status = status;
    for (const d of [this.dot, this.pDot]) d.className = `dot ${status}`;
    if (Terminals.active === this) Terminals.updateStatusText();
  }

  statusLine() {
    const dev = this.devSel.selectedOptions[0];
    return tf`패킷 캡처 · ${this.running ? tx('캡처 중') : tx('멈춤')} · ${dev ? dev.textContent : ''} · 패킷 ${this.packets.length}개${this.view.length !== this.packets.length ? tf` (표시 ${this.view.length})` : ''}`;
  }

  menuItems() {
    return [
      { label: this.running ? tx('캡처 정지') : tx('캡처 시작'), action: () => (this.running ? this.stopCapture() : this.startCapture()) },
      { label: tx('pcap으로 저장…'), action: () => this.saveFile() },
      { label: tx('TCP 스트림 따라가기'), action: () => this.followStream() },
    ];
  }

  connect() { /* 탭을 열 때는 어댑터만 읽는다 */ }
  reconnect() { if (!this.running) this.startCapture(); }

  _initSplit() {
    this.splitter.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startY = e.clientY; const startH = this.lower.offsetHeight;
      const move = (ev) => { this.lower.style.height = `${Math.max(80, Math.min(this.body.offsetHeight - 150, startH - (ev.clientY - startY)))}px`; };
      const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); this.renderRows(); };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }

  async loadDevices() {
    let st;
    try { st = await window.api.capture.status(); } catch (e) { st = { available: false, error: e.message }; }
    this.showNpcap(st);
    if (!st.available) return;
    let r;
    try { r = await window.api.capture.devices(); } catch (e) { r = { ok: false, error: e.message }; }
    const cur = this.devSel.value || App.settings().captureDevice || '';
    this.devSel.innerHTML = '';
    if (!r.ok) { this.devSel.append(el('option', { value: '', text: r.error })); return; }
    for (const d of r.devices) {
      const name = d.description || d.name;
      const ips = d.addresses.filter((a) => a.includes('.')).join(', ') || d.addresses[0] || '';
      const label = `${name}${ips ? ` · ${ips}` : ''}${d.loopback ? tx(' (루프백)') : ''}${d.connected === 'no' ? tx(' (연결 안 됨)') : ''}`;
      this.devSel.append(el('option', { value: d.name, text: label, title: d.name }));
    }
    if (cur && r.devices.some((d) => d.name === cur)) this.devSel.value = cur;
    this.libVersion = r.version || '';
  }

  showNpcap(st) {
    const box = this.npcapBox;
    box.innerHTML = '';
    if (st.available) { box.classList.add('hidden'); this.startBtn.disabled = false; return; }
    this.startBtn.disabled = true;
    box.classList.remove('hidden');
    const isWin = st.platform === 'win32';
    if (isWin && !st.npcap) {
      box.append(
        el('b', { text: tx('패킷 캡처를 쓰려면 Npcap이 필요합니다.') }),
        el('p', { text: tx('Npcap은 Wireshark도 쓰는 Windows용 패킷 캡처 드라이버입니다. "Npcap 설치"를 누르면 npcap.com에서 최신 설치 파일을 받아 서명을 확인한 뒤 Npcap 설치 창을 띄웁니다. Npcap 라이선스는 그 창에서 직접 읽고 동의하세요.') }),
        el('p.muted', { text: tx('무료 Npcap은 PC 5대까지 쓸 수 있습니다. 회사에서 그보다 많은 PC에 설치하려면 Npcap 유료 라이선스가 필요합니다. 저장해 둔 pcap 파일 열어 보기는 Npcap 없이도 됩니다.') }),
        el('div.row', null,
          el('button.primary', { text: tx('Npcap 설치'), on: { click: (e) => this.installNpcap(e.target) } }),
          el('button', { text: tx('다시 확인'), on: { click: () => this.loadDevices() } }),
          el('button', { text: tx('npcap.com 열기'), on: { click: () => window.api.openExternal('https://npcap.com/#download') } })));
    } else {
      box.append(el('b', { text: tx('패킷 캡처 기능을 쓸 수 없습니다.') }), el('p', { text: st.error || '' }),
        el('div.row', null, el('button', { text: tx('다시 확인'), on: { click: () => this.loadDevices() } })));
    }
  }

  async installNpcap(btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = tx('Npcap 설치 진행 중…');
    toast(tx('Npcap을 내려받고 있습니다. 잠시 뒤 Npcap 설치 창이 뜨면 안내에 따라 설치하세요.'), 'info', 8000);
    try {
      const r = await window.api.capture.installNpcap();
      if (r.status && r.status.available) toast(tx('Npcap이 설치되었습니다. 이제 캡처할 수 있습니다.'), 'ok');
      else if (r.code === 3) toast(tx('Npcap 설치를 취소했습니다.'));
      else toast(tx('Npcap이 아직 설치되지 않았습니다. 설치를 마쳤다면 "다시 확인"을 누르세요.'), 'error', 6000);
    } catch (e) { toast(e.message, 'error'); }
    this.loadDevices();
    Tools.updateCaptureState();
  }

  async startCapture() {
    const device = this.devSel.value;
    if (!device) { toast(tx('캡처할 어댑터를 고르세요.')); return; }
    if (this.packets.length && !(await Dialogs.confirm(tx('새 캡처'), tf`지금 목록의 패킷 ${this.packets.length}개를 지우고 새로 캡처할까요?\n남기려면 먼저 "저장…"을 누르세요.`, { okLabel: tx('지우고 시작') }))) return;
    this.clearAll(true);
    try {
      await window.api.capture.start(this.id, { device, filter: this.bpf.value.trim(), promisc: this.promisc.checked });
      window.api.store.saveSettings({ captureDevice: device }).catch(() => {});
      this.running = true;
      this.fileName = '';
      this.startBtn.textContent = tx('■ 정지');
      this.setStatus('connected');
      this.setTitle(tf`캡처 ${(this.devSel.selectedOptions[0] || {}).textContent?.split(' · ')[0] || ''}`.slice(0, 40));
    } catch (e) {
      toast(e.message, 'error', 8000);
      this.setStatus('error');
    }
    Tools.updateCaptureState();
  }

  async stopCapture() {
    try { await window.api.capture.stop(this.id); } catch { /* 무시 */ }
    this.running = false;
    this.startBtn.textContent = tx('▶ 시작');
    this.setStatus('closed');
    Tools.updateCaptureState();
  }

  onCaptureState(ev) {
    if (!ev.running && this.running) {
      this.running = false;
      this.startBtn.textContent = tx('▶ 시작');
      this.setStatus(ev.error ? 'error' : 'closed');
      if (ev.error) toast(ev.error, 'error', 8000);
      Tools.updateCaptureState();
    }
  }

  clearAll(silent) {
    window.api.capture.clear(this.id).catch(() => {});
    this.packets = [];
    this.view = [];
    this.selectedNo = 0;
    this.t0 = 0;
    this.detail.innerHTML = '';
    this.hex.innerHTML = '';
    this.renderRows(true);
    if (!silent) this._count();
  }

  onPackets(ev) {
    this._add(ev.packets);
  }

  _add(list) {
    if (!this.t0 && list.length) this.t0 = list[0].ts;
    for (const p of list) {
      this.packets.push(p);
      if (!this.filterFn || this.filterFn(p)) this.view.push(p);
    }
    if (this.packets.length > CAP_MAX_ROWS) {
      const cut = this.packets.length - CAP_MAX_ROWS;
      const firstKept = this.packets[cut].no;
      this.packets.splice(0, cut);
      this.view = this.view.filter((p) => p.no >= firstKept);
    }
    clearTimeout(this._renderT);
    this._renderT = setTimeout(() => {
      this.renderRows(true);
      if (this.autoscroll.checked) this.list.scrollTop = this.list.scrollHeight;
      this._count();
    }, 60);
  }

  _count() {
    const n = this.packets.length;
    this.countEl.textContent = this.view.length !== n ? tf`표시 ${this.view.length} / 전체 ${n}` : tf`패킷 ${n}`;
    if (Terminals.active === this) Terminals.updateStatusText();
    Tools.updateCaptureState();
  }

  applyFilter() {
    const text = this.dfilter.value.trim();
    try {
      this.filterFn = text ? compileDisplayFilter(text) : null;
      this.dfilter.classList.remove('bad');
      this.dfilter.title = '';
    } catch (e) {
      this.dfilter.classList.add('bad');
      this.dfilter.title = e.message;
      return;
    }
    this.view = this.filterFn ? this.packets.filter(this.filterFn) : this.packets.slice();
    this.renderRows(true);
    const i = this.view.findIndex((p) => p.no === this.selectedNo);
    if (i >= 0) this.list.scrollTop = Math.max(0, i * CAP_ROW_H - this.list.clientHeight / 2);
    this._count();
  }

  renderRows(force) {
    const total = this.view.length;
    this.spacer.style.height = `${total * CAP_ROW_H}px`;
    const h = this.list.clientHeight || 300;
    const first = Math.max(0, Math.floor(this.list.scrollTop / CAP_ROW_H) - 5);
    const last = Math.min(total, first + Math.ceil(h / CAP_ROW_H) + 10);
    if (!force && this._range && this._range[0] === first && this._range[1] === last) return;
    this._range = [first, last];
    this.rowsBox.style.transform = `translateY(${first * CAP_ROW_H}px)`;
    const frag = document.createDocumentFragment();
    for (let i = first; i < last; i++) {
      const p = this.view[i];
      const cls = `cap-row pc-${protoClass(p)}${p.warn ? ' warn' : ''}${p.no === this.selectedNo ? ' sel' : ''}`;
      const row = el('div', { class: cls, dataset: { no: p.no }, on: { click: () => this.select(p.no), contextmenu: (e) => this._rowMenu(e, p) } },
        el('span.c-no', { text: p.no }),
        el('span.c-time', { text: ((p.ts - this.t0) / 1000).toFixed(6), title: clockTime(p.ts) }),
        el('span.c-src', { text: p.src, title: p.src }),
        el('span.c-dst', { text: p.dst, title: p.dst }),
        el('span.c-proto', { text: p.proto }),
        el('span.c-len', { text: p.len }),
        el('span.c-info', { text: p.info, title: p.info }));
      frag.append(row);
    }
    this.rowsBox.innerHTML = '';
    this.rowsBox.append(frag);
  }

  _rowMenu(e, p) {
    e.preventDefault();
    this.select(p.no);
    const items = [];
    const isIp = (x) => /^[\d.]+$|:/.test(x) && !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(x);
    if (isIp(p.src)) items.push({ label: tf`${p.src} 주고받은 것만 보기`, action: () => { this.dfilter.value = `ip.addr==${p.src}`; this.applyFilter(); } });
    if (isIp(p.dst)) items.push({ label: tf`${p.dst} 주고받은 것만 보기`, action: () => { this.dfilter.value = `ip.addr==${p.dst}`; this.applyFilter(); } });
    if (p.sport && p.dport) items.push({ label: tf`이 대화만 보기 (${p.src}:${p.sport} ↔ ${p.dst}:${p.dport})`, action: () => { this.dfilter.value = `ip.addr==${p.src} and ip.addr==${p.dst} and port==${p.sport} and port==${p.dport}`; this.applyFilter(); } });
    if (this.isTcp(p)) items.unshift({ label: tx('TCP 스트림 따라가기'), action: () => this.followStream(p.no) }, '-');
    items.push({ label: tf`${p.proto}만 보기`, action: () => { this.dfilter.value = p.proto.toLowerCase(); this.applyFilter(); } });
    items.push('-', { label: tx('정보 복사'), action: () => window.api.clip.write(`${p.no}\t${p.src}\t${p.dst}\t${p.proto}\t${p.len}\t${p.info}`) });
    ContextMenu.show(e.clientX, e.clientY, items);
  }

  isTcp(p) { return !!p && ` ${p.tags || ''} `.includes(' tcp '); }

  // ---------- TCP 스트림 따라가기 ----------
  async followStream(no) {
    no = no || this.selectedNo;
    const p = this.packets.find((x) => x.no === no);
    if (!no || !p) { toast(tx('먼저 목록에서 TCP 패킷을 고르세요.'), 'error'); return; }
    if (!this.isTcp(p)) { toast(tx('TCP 패킷이 아닙니다. TCP 패킷을 고르세요.'), 'error'); return; }
    let st;
    try { st = await window.api.capture.follow(this.id, no); } catch (e) { toast(e.message, 'error'); return; }
    const chunks = st.chunks.map((c) => ({ ...c, data: c.data instanceof Uint8Array ? c.data : new Uint8Array(c.data || []) }));
    const cName = `${st.client.ip.includes(':') ? `[${st.client.ip}]` : st.client.ip}:${st.client.port}`;
    const sName = `${st.server.ip.includes(':') ? `[${st.server.ip}]` : st.server.ip}:${st.server.port}`;
    const fmtB = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : tf`${n} 바이트`);
    const notes = [];
    if (st.retrans) notes.push(tf`재전송 ${st.retrans}개 건너뜀`);
    if (st.gaps) notes.push(tf`빠진 구간 ${st.gaps}곳`);
    if (st.reset) notes.push(tx('RST로 끊김'));
    else if (st.closed) notes.push(tx('연결 종료(FIN)'));
    if (st.truncated) notes.push(tx('32 MB까지만 모음'));

    const viewSel = el('select', null,
      el('option', { value: 'ascii', text: 'ASCII' }), el('option', { value: 'utf8', text: 'UTF-8' }),
      el('option', { value: 'euckr', text: tx('EUC-KR (한글)') }), el('option', { value: 'hexdump', text: tx('Hex 덤프') }),
      el('option', { value: 'raw', text: tx('원본 (Hex 문자열)') }));
    const dirSel = el('select', null,
      el('option', { value: 'all', text: tf`양쪽 모두 (${fmtB(st.bytes[0] + st.bytes[1])})` }),
      el('option', { value: '0', text: tf`${cName} → ${sName} (${fmtB(st.bytes[0])})` }),
      el('option', { value: '1', text: tf`${sName} → ${cName} (${fmtB(st.bytes[1])})` }));
    const findBox = el('input', { placeholder: tx('찾기'), spellcheck: 'false', style: { flex: '0 0 140px', width: '140px' } });
    dirSel.style.maxWidth = '340px';
    const out = el('div.fs-out', { tabindex: '0' });
    const info = el('div.fs-info');
    const RENDER_MAX = 2 * 1024 * 1024;

    const decoders = {};
    const dec = (name) => decoders[name] || (decoders[name] = new TextDecoder(name === 'euckr' ? 'euc-kr' : 'utf-8', { fatal: false }));
    const ascii = (u8) => {
      let s = '';
      for (let i = 0; i < u8.length; i++) {
        const b = u8[i];
        s += b === 10 || b === 9 ? String.fromCharCode(b) : b === 13 ? '' : b >= 32 && b < 127 ? String.fromCharCode(b) : '.';
      }
      return s;
    };
    const clean = (s) => s.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '.');
    const hexdump = (u8, base) => {
      const lines = [];
      for (let o = 0; o < u8.length; o += 16) {
        let h = ''; let a = '';
        for (let i = 0; i < 16; i++) {
          const k = o + i;
          if (k < u8.length) { h += u8[k].toString(16).padStart(2, '0') + ' '; a += u8[k] >= 32 && u8[k] < 127 ? String.fromCharCode(u8[k]) : '.'; } else h += '   ';
          if (i === 7) h += ' ';
        }
        lines.push(`${(base + o).toString(16).padStart(8, '0')}  ${h} ${a}`);
      }
      return lines.join('\n') + '\n';
    };
    const textOf = (c, mode, off) => {
      if (mode === 'ascii') return ascii(c.data);
      if (mode === 'utf8' || mode === 'euckr') return clean(dec(mode).decode(c.data));
      if (mode === 'hexdump') return hexdump(c.data, off);
      let s = '';
      for (let i = 0; i < c.data.length; i++) s += c.data[i].toString(16).padStart(2, '0');
      return s + '\n';
    };
    const selected = () => chunks.filter((c) => dirSel.value === 'all' || String(c.dir) === dirSel.value);
    let lastText = '';

    const render = () => {
      const mode = viewSel.value;
      const frag = document.createDocumentFragment();
      const offs = [0, 0];
      let size = 0; let cut = false; const parts = [];
      for (const c of selected()) {
        if (c.gap) {
          const t = tf`[${c.dir === 0 ? cName : sName}: ${c.gap} 바이트 빠짐 (캡처되지 않음)]\n`;
          frag.append(el('span.fs-gap', { text: t }));
          parts.push(t);
          continue;
        }
        if (size >= RENDER_MAX) { cut = true; break; }
        let t = textOf(c, mode, offs[c.dir]);
        offs[c.dir] += c.data.length;
        if (mode !== 'hexdump' && mode !== 'raw' && t && !t.endsWith('\n') && dirSel.value === 'all') t += '\n';
        if (size + t.length > RENDER_MAX) { t = t.slice(0, RENDER_MAX - size); cut = true; }
        size += t.length;
        parts.push(t);
        frag.append(el(`span.${c.dir === 0 ? 'fs-c' : 'fs-s'}`, { text: t, title: tf`패킷 ${c.no} · ${clockTime(c.ts)} · ${c.dir === 0 ? `${cName} → ${sName}` : `${sName} → ${cName}`} · ${c.data.length} 바이트`, dataset: { no: c.no } }));
      }
      if (cut) frag.append(el('div.fs-cut', { text: tx('표시할 내용이 많아 처음 2 MB만 보여 줍니다. 전체는 "저장…"으로 받으세요.') }));
      if (!chunks.some((c) => c.data.length)) frag.append(el('div.muted', { text: tx('이 연결에는 주고받은 데이터가 없습니다 (연결·확인 패킷만 있음).') }));
      out.innerHTML = '';
      out.append(frag);
      lastText = parts.join('');
      out.scrollTop = 0;
    };
    viewSel.addEventListener('change', render);
    dirSel.addEventListener('change', render);
    out.addEventListener('click', (e) => {
      const s = e.target.closest('[data-no]');
      if (s) this.revealPacket(Number(s.dataset.no));
    });
    findBox.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !findBox.value) return;
      if (!window.find || !window.find(findBox.value, false, e.shiftKey, true)) toast(tx('찾는 글자가 없습니다.'));
    });

    info.append(
      el('span.fs-c', { text: tf`클라이언트 ${cName}` }), ' ⇄ ', el('span.fs-s', { text: tf`서버 ${sName}` }),
      el('span.muted', { text: tf` · 패킷 ${st.packets}개${notes.length ? ' · ' + notes.join(' · ') : ''}` }));

    const saveAs = async (kind) => {
      const base = `tcp-stream-${st.client.ip}_${st.client.port}-${st.server.ip}_${st.server.port}`.replace(/[^\w.-]+/g, '_');
      if (kind === 'text') {
        const f = await window.api.dialog.saveText(`${base}.txt`, lastText);
        if (f) toast(tf`저장했습니다: ${f}`);
        return;
      }
      const list = selected().filter((c) => !c.gap);
      const total = list.reduce((n, c) => n + c.data.length, 0);
      const buf = new Uint8Array(total);
      let o = 0;
      for (const c of list) { buf.set(c.data, o); o += c.data.length; }
      const f = await window.api.dialog.saveBinary(`${base}.bin`, buf, [{ name: tx('원본 데이터'), extensions: ['bin', 'dat'] }, { name: tx('모든 파일'), extensions: ['*'] }]);
      if (f) toast(tf`저장했습니다: ${f}`);
    };
    const saveBtn = el('button', { text: tx('저장…'), on: { click: (e) => {
      const r = e.target.getBoundingClientRect();
      ContextMenu.show(r.left, r.bottom, [
        { label: tx('보이는 내용을 텍스트로 저장 (.txt)'), action: () => saveAs('text') },
        { label: tx('원본 바이트로 저장 (.bin)'), action: () => saveAs('raw') },
      ]);
    } } });
    const copyBtn = el('button', { text: tx('복사'), on: { click: () => { window.api.clip.write(lastText); toast(tx('복사했습니다.')); } } });
    const filterBtn = el('button', { text: tx('이 스트림만 보기'), title: tx('패킷 목록에 이 연결만 보이도록 표시 필터를 겁니다'), on: { click: () => {
      this.dfilter.value = `tcp and ip.addr==${st.client.ip} and ip.addr==${st.server.ip} and port==${st.client.port} and port==${st.server.port}`;
      this.applyFilter();
      toast(tx('패킷 목록에 이 스트림만 보이도록 필터를 걸었습니다.'));
    } } });

    const body = el('div.fs-body', null, info,
      el('div.monbar', null, el('span.muted', { text: tx('보기') }), viewSel, el('span.muted', { text: tx('방향') }), dirSel, findBox, el('span.spacer'), filterBtn, copyBtn, saveBtn),
      out,
      el('div.muted.fs-hint', { text: tx('빨간색은 클라이언트가 보낸 데이터, 파란색은 서버가 보낸 데이터입니다. 글자를 누르면 그 패킷으로 이동합니다.') }));
    render();
    Modal.open({ title: tf`TCP 스트림 따라가기 · ${cName} ⇄ ${sName}`, width: 'min(1000px, 94vw)', body, buttons: [{ label: tx('닫기') }] });
  }

  revealPacket(no) {
    const i = this.view.findIndex((p) => p.no === no);
    if (i < 0) { toast(tx('이 패킷은 지금 표시 필터에 걸려 목록에 보이지 않습니다.')); return; }
    this.autoscroll.checked = false;
    this.list.scrollTop = Math.max(0, i * CAP_ROW_H - this.list.clientHeight / 2);
    this.select(no);
  }

  _listKey(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    let i = this.view.findIndex((p) => p.no === this.selectedNo);
    if (e.key === 'ArrowDown') i = Math.min(this.view.length - 1, i + 1);
    if (e.key === 'ArrowUp') i = Math.max(0, i - 1);
    if (e.key === 'Home') i = 0;
    if (e.key === 'End') i = this.view.length - 1;
    const p = this.view[i];
    if (!p) return;
    this.autoscroll.checked = false;
    this.select(p.no);
    const top = i * CAP_ROW_H;
    if (top < this.list.scrollTop) this.list.scrollTop = top;
    else if (top + CAP_ROW_H > this.list.scrollTop + this.list.clientHeight) this.list.scrollTop = top + CAP_ROW_H - this.list.clientHeight;
  }

  async select(no) {
    this.selectedNo = no;
    this.autoscroll.checked = false;
    this.renderRows(true);
    let d;
    try { d = await window.api.capture.detail(this.id, no); } catch (e) { d = null; }
    if (this.selectedNo !== no) return;
    this.detail.innerHTML = '';
    this.hex.innerHTML = '';
    if (!d) { this.detail.append(el('div.muted', { text: tx('이 패킷은 더 이상 메모리에 없습니다.') })); return; }
    const bytes = hexToBytes(d.hex);
    this.detail.append(el('div.cap-frame', { text: tf`Frame ${d.no}: ${d.len} 바이트 (저장 ${d.caplen} 바이트) · ${clockTime(d.ts)}` }));
    for (const L of d.layers || []) {
      const head = el('div.cap-lh', { text: `▾ ${L.title}` });
      const fields = el('div.cap-fields');
      for (const [k, v] of L.fields) fields.append(el('div', null, k ? el('span.k', { text: `${k}: ` }) : null, el('span', { text: v })));
      const box = el('div.cap-layer', null, head, fields);
      head.addEventListener('click', () => {
        // 처음 누르면 해당 바이트를 강조하고, 강조된 상태에서 다시 누르면 접고 편다.
        if (head.classList.contains('on')) {
          const open = !box.classList.toggle('closed');
          head.textContent = `${open ? '▾' : '▸'} ${L.title}`;
        }
        this._renderHex(bytes, L.start, L.len);
        for (const x of this.detail.querySelectorAll('.cap-lh.on')) x.classList.remove('on');
        head.classList.add('on');
      });
      this.detail.append(box);
    }
    this._renderHex(bytes, -1, 0);
  }

  _renderHex(bytes, hs, hl) {
    const lines = [];
    for (let o = 0; o < bytes.length; o += 16) {
      const row = el('div');
      row.append(el('span.off', { text: o.toString(16).padStart(4, '0') + '  ' }));
      let asc = '';
      for (let i = 0; i < 16; i++) {
        const k = o + i;
        if (k >= bytes.length) { row.append('   '); continue; }
        const b = bytes[k];
        const span = el('span', { text: b.toString(16).padStart(2, '0') + (i === 7 ? '  ' : ' ') });
        if (k >= hs && k < hs + hl) span.className = 'hl';
        row.append(span);
        asc += b >= 32 && b < 127 ? String.fromCharCode(b) : '.';
      }
      row.append(el('span.asc', { text: ' ' + asc }));
      lines.push(row);
    }
    this.hex.innerHTML = '';
    this.hex.append(...lines);
  }

  async saveFile() {
    if (!this.packets.length) { toast(tx('저장할 패킷이 없습니다.')); return; }
    let nos = null;
    if (this.filterFn && this.view.length !== this.packets.length) {
      const choice = await new Promise((resolve) => {
        let v = null;
        Modal.open({
          title: tx('pcap 저장'), width: 420,
          body: el('div', { text: tf`표시 필터가 걸려 있습니다. 화면에 보이는 ${this.view.length}개만 저장할까요, 전체 ${this.packets.length}개를 저장할까요?` }),
          buttons: [{ label: tx('취소') }, { label: tf`전체 ${this.packets.length}개`, action: () => { v = 'all'; return true; } }, { label: tf`보이는 ${this.view.length}개`, primary: true, action: () => { v = 'view'; return true; } }],
          onClose: () => resolve(v),
        });
      });
      if (!choice) return;
      if (choice === 'view') nos = this.view.map((p) => p.no);
    }
    try {
      const r = await window.api.capture.save(this.id, nos);
      if (r) toast(tf`패킷 ${r.count}개를 저장했습니다: ${r.file}`, 'ok');
    } catch (e) { toast(e.message, 'error'); }
  }

  async openFile() {
    if (this.running) await this.stopCapture();
    try {
      const r = await window.api.capture.open(this.id);
      if (!r) return;
      this.packets = []; this.view = []; this.t0 = 0; this.selectedNo = 0;
      this.detail.innerHTML = ''; this.hex.innerHTML = '';
      this._add(r.packets);
      this.autoscroll.checked = false;
      setTimeout(() => { this.list.scrollTop = 0; this.renderRows(true); }, 80);
      this.fileName = r.file.split(/[\\/]/).pop();
      this.setTitle(tf`캡처 ${this.fileName}`.slice(0, 40));
      toast(tf`${this.fileName}: 패킷 ${r.packets.length}개를 열었습니다.`, 'ok');
    } catch (e) { toast(tf`파일을 열지 못했습니다: ${e.message}`, 'error'); }
  }

  dispose() {
    window.api.capture.dispose(this.id).catch(() => {});
    if (this.ro) this.ro.disconnect();
    this.pane.remove();
    this.tabEl.remove();
    setTimeout(() => Tools.updateCaptureState(), 50);
  }
}

function hexToBytes(h) {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}
function clockTime(ts) {
  const d = new Date(ts);
  const p = (x, n = 2) => String(x).padStart(n, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(Math.floor(ts % 1000), 3)}`;
}
function protoClass(p) {
  const t = ` ${p.tags} `;
  if (/ (arp) /.test(t)) return 'arp';
  if (/ (dhcp|dhcpv6) /.test(t)) return 'dhcp';
  if (/ (icmp|icmpv6) /.test(t)) return 'icmp';
  if (/ (dns|mdns|llmnr|nbns) /.test(t)) return 'dns';
  if (/ (stp|rstp|mstp|lldp|cdp|pvst\+|lacp|dtp|vtp) /.test(t)) return 'l2';
  if (/ (http|tls) /.test(t)) return 'web';
  if (/ tcp /.test(t)) return 'tcp';
  if (/ udp /.test(t)) return 'udp';
  return 'other';
}

// ---------- 표시 필터 ----------
// 예: arp / tcp.port==22 / ip.addr==10.0.0.1 and not dns / host 10.0.0.1 / port 161 / "문자열"
function compileDisplayFilter(text) {
  const toks = [];
  const re = /\s*(\(|\)|&&|\|\||!=|==|>=|<=|>|<|!|"[^"]*"|[^\s()!=<>"]+)/y;
  let m; let pos = 0;
  while (pos < text.length) {
    re.lastIndex = pos;
    m = re.exec(text);
    if (!m) { if (/^\s*$/.test(text.slice(pos))) break; throw new Error(tf`필터를 이해하지 못했습니다: ${text.slice(pos)}`); }
    toks.push(m[1]);
    pos = re.lastIndex;
  }
  let i = 0;
  const peek = () => toks[i];
  const next = () => toks[i++];
  const isOp = (t) => ['==', '!=', '>=', '<=', '>', '<'].includes(t);
  const lc = (x) => String(x || '').toLowerCase();
  const num = (v) => { const n = Number(v); if (Number.isNaN(n)) throw new Error(tf`숫자가 아닙니다: ${v}`); return n; };
  const cmp = (a, op, b) => (op === '==' ? a === b : op === '!=' ? a !== b : op === '>' ? a > b : op === '<' ? a < b : op === '>=' ? a >= b : a <= b);
  const strip = (v) => (v && v[0] === '"' ? v.slice(1, -1) : v);
  const field = (name, op, rawv) => {
    const v = strip(rawv);
    const n = lc(name);
    if (['ip.addr', 'ip', 'host', 'addr', 'ipv6.addr', 'eth.addr'].includes(n)) return (p) => (op === '!=' ? p.src !== v && p.dst !== v : (p.src === v || p.dst === v));
    if (['ip.src', 'src', 'ipv6.src', 'eth.src'].includes(n)) return (p) => cmp(p.src, op, v);
    if (['ip.dst', 'dst', 'ipv6.dst', 'eth.dst'].includes(n)) return (p) => cmp(p.dst, op, v);
    if (['port', 'tcp.port', 'udp.port'].includes(n)) {
      const x = num(v); const want = n === 'tcp.port' ? 'tcp' : n === 'udp.port' ? 'udp' : '';
      return (p) => (!want || ` ${p.tags} `.includes(` ${want} `)) && (op === '!=' ? p.sport !== x && p.dport !== x : (cmp(p.sport, op, x) || cmp(p.dport, op, x)));
    }
    if (['sport', 'tcp.srcport', 'udp.srcport'].includes(n)) { const x = num(v); return (p) => cmp(p.sport, op, x); }
    if (['dport', 'tcp.dstport', 'udp.dstport'].includes(n)) { const x = num(v); return (p) => cmp(p.dport, op, x); }
    if (['len', 'frame.len', 'length'].includes(n)) { const x = num(v); return (p) => cmp(p.len, op, x); }
    if (['vlan', 'vlan.id'].includes(n)) { const x = num(v); return (p) => cmp(p.vlan || 0, op, x); }
    if (['proto', 'protocol'].includes(n)) return (p) => cmp(lc(p.proto), op, lc(v));
    if (['info'].includes(n)) return (p) => cmp(lc(p.info), op, lc(v));
    throw new Error(tf`모르는 항목입니다: ${name}`);
  };
  const word = (w) => {
    const s = lc(strip(w));
    if (w[0] === '"') return (p) => [p.info, p.src, p.dst, p.proto].some((x) => lc(x).includes(s));
    if (s === 'warn' || s === '오류' || s === 'error') return (p) => !!p.warn;
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(s) || /^[0-9a-f:]+:[0-9a-f:]*$/.test(s)) return (p) => p.src === s || p.dst === s;
    if (/^[a-z0-9.+-]+$/.test(s)) return (p) => ` ${p.tags} `.includes(` ${s} `) || lc(p.proto) === s;
    return (p) => [p.info, p.src, p.dst, p.proto].some((x) => lc(x).includes(s));
  };
  const primary = () => {
    const t = next();
    if (t === undefined) throw new Error(tx('필터가 덜 끝났습니다.'));
    if (t === '(') { const e = orExpr(); if (next() !== ')') throw new Error(tx("')'가 빠졌습니다.")); return e; }
    if (t === '!' || lc(t) === 'not') { const e = primary(); return (p) => !e(p); }
    if (isOp(peek())) { const op = next(); const v = next(); if (v === undefined) throw new Error(tx('비교할 값이 없습니다.')); return field(t, op, v); }
    if (lc(peek()) === 'contains') { next(); const v = strip(next() || ''); const f = lc(t); return (p) => lc(f === 'info' ? p.info : [p.info, p.src, p.dst].join(' ')).includes(lc(v)); }
    // tcpdump 식: host 1.2.3.4, port 22, src 1.2.3.4, vlan 10
    if (['host', 'port', 'src', 'dst', 'vlan'].includes(lc(t)) && peek() && !['and', 'or', 'not', '&&', '||', ')', '('].includes(lc(peek()))) return field(t, '==', next());
    return word(t);
  };
  const andExpr = () => {
    let left = primary();
    while (i < toks.length) {
      const t = lc(peek());
      if (t === 'and' || t === '&&') { next(); const r = primary(); const l = left; left = (p) => l(p) && r(p); continue; }
      if (t === 'or' || t === '||' || t === ')') break;
      const r = primary(); const l = left; left = (p) => l(p) && r(p);
    }
    return left;
  };
  const orExpr = () => {
    let left = andExpr();
    while (i < toks.length && (lc(peek()) === 'or' || peek() === '||')) { next(); const r = andExpr(); const l = left; left = (p) => l(p) || r(p); }
    return left;
  };
  const f = orExpr();
  if (i < toks.length) throw new Error(tf`필터를 이해하지 못했습니다: ${toks.slice(i).join(' ')}`);
  return f;
}

// =====================================================================
// 툴 탭에서 여는 대화상자
// =====================================================================
Object.assign(Tools, {
  pingDialog(prefill, { editing = false, timeout = 1000, size = 32 } = {}) {
    return new Promise((resolve) => {
      const ta = el('textarea', { rows: 7, spellcheck: 'false', placeholder: tx('한 줄에 하나씩, 또는 쉼표로 구분\n예:\n192.168.0.1\n192.168.0.10-20\n10.0.0.0/28\nswitch01.example.com') });
      ta.value = prefill || '';
      ta.dataset.noenter = '1';
      const info = el('div.hint', { text: '' });
      const mode = el('select', null, el('option', { value: 'one', text: tx('한 창에 모두 (표로 보기)') }), el('option', { value: 'each', text: tx('IP마다 창 하나씩 (화면 나눠 보기)') }));
      const to = el('input', { type: 'number', min: 200, max: 10000, step: 100, value: timeout, style: { width: '90px', flex: 'none' } });
      const sz = el('input', { type: 'number', min: 0, max: 1400, value: size, style: { width: '90px', flex: 'none' } });
      const beepCb = el('input', { type: 'checkbox' });
      let hosts = [];
      const check = async () => {
        try {
          hosts = await window.api.ping.expand(ta.value);
          info.textContent = hosts.length ? tf`대상 ${hosts.length}개${hosts.length >= 256 ? tx(' (한 번에 256개까지)') : ''}: ${hosts.slice(0, 6).join(', ')}${hosts.length > 6 ? ' …' : ''}` : tx('대상을 입력하세요.');
        } catch (e) { info.textContent = e.message; hosts = []; }
      };
      ta.addEventListener('input', () => { clearTimeout(ta._t); ta._t = setTimeout(check, 200); });
      check();
      let result = null;
      Modal.open({
        title: editing ? tx('Ping 모니터 대상 바꾸기') : tx('Ping 모니터'),
        width: 520,
        body: el('div.form', null,
          field(tx('대상'), ta, info),
          editing ? null : field(tx('보기'), mode),
          field(tx('응답 대기'), el('div.row', null, to, el('span.muted', { text: tx('ms (1초마다 한 번씩 보냅니다)') }))),
          field(tx('패킷 크기'), el('div.row', null, sz, el('span.muted', { text: tx('바이트') }))),
          editing ? null : field('', el('label', null, beepCb, tx(' 끊기거나 다시 살아나면 소리로 알림')))),
        buttons: [
          { label: tx('취소') },
          { label: editing ? tx('적용') : tx('시작'), primary: true, action: async () => {
            await check();
            if (!hosts.length) { toast(tx('대상 IP를 입력하세요.')); return false; }
            if (mode.value === 'each' && hosts.length > 16 && !editing
              && !(await Dialogs.confirm(tx('창이 많습니다'), tf`${hosts.length}개 창이 열립니다. 대상이 많으면 "한 창에 모두"가 보기 편합니다. 그래도 창을 따로 열까요?`, { okLabel: tx('창 따로 열기') }))) return false;
            result = { hosts, mode: mode.value, timeout: Number(to.value) || 1000, size: Number(sz.value) || 32, beep: beepCb.checked };
            return true;
          } },
        ],
        onClose: () => resolve(result),
      });
    });
  },

  async pingMonitor(prefillHosts = []) {
    const r = await this.pingDialog((prefillHosts || []).filter(Boolean).join('\n'));
    if (!r) return;
    if (r.mode === 'each' && r.hosts.length > 1) {
      this.openPingTabs(r.hosts, r, true);
    } else {
      this.openPingTabs(r.hosts, r, false);
    }
  },

  openPingTabs(hosts, opts = {}, each = false) {
    const make = (list) => {
      const t = Terminals.create({ kind: 'ping', protocol: 'ping', host: list.length === 1 ? list[0] : '', port: 0,
        title: list.length === 1 ? `Ping ${list[0]}` : tf`Ping 모니터 (${list.length})`,
        options: { hosts: list, timeout: opts.timeout, size: opts.size, beep: opts.beep } });
      t.connect();
      return t;
    };
    if (each && hosts.length > 1) {
      for (const h of hosts) make([h]);
      Terminals.setLayout('all');
    } else {
      make(hosts);
    }
  },

  packetCapture() {
    const t = Terminals.create({ kind: 'capture', protocol: 'capture', host: '', port: 0, title: tx('패킷 캡처') });
    t.setStatus('idle');
    return t;
  },

  updateCaptureState() {
    const el2 = $('#capture-state');
    if (!el2) return;
    const caps = Terminals.list().filter((t) => t.kind === 'capture');
    const running = caps.filter((t) => t.running);
    const item = $('#btn-capture');
    if (running.length) {
      const n = running.reduce((a, t) => a + t.packets.length, 0);
      el2.textContent = tf`캡처 중 · 패킷 ${n}개`;
      item.classList.add('on');
    } else {
      el2.textContent = tx('네트워크 패킷 잡아서 보기 (Npcap)');
      item.classList.remove('on');
    }
  },
});
