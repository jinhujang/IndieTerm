'use strict';
/* global el, $, App, Modal, Dialogs, ContextMenu, Terminals, Sessions, toast, uid */

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const Tools = {
  // ---------------- 포트 스캔 ----------------
  portScan(defaultHost = '') {
    const host = el('input', { value: defaultHost, placeholder: tx('IP 또는 호스트 이름'), style: { width: '200px' } });
    const preset = el('select', null,
      el('option', { value: 'common', text: tx('주요 포트 (62개)') }),
      el('option', { value: '1-1024', text: '1-1024' }),
      el('option', { value: '1-10000', text: '1-10000' }),
      el('option', { value: '1-65535', text: tx('전체 (1-65535)') }),
      el('option', { value: 'custom', text: tx('직접 입력') }));
    const custom = el('input.hidden', { placeholder: tx('예: 22,80,443,8000-8100'), style: { width: '200px' } });
    preset.addEventListener('change', () => custom.classList.toggle('hidden', preset.value !== 'custom'));
    const timeout = el('input', { type: 'number', value: 1000, min: 100, step: 100, style: { width: '80px' }, title: tx('포트 하나당 기다리는 시간(ms)') });
    const conc = el('input', { type: 'number', value: 300, min: 1, max: 1000, style: { width: '70px' }, title: tx('동시에 시도하는 연결 수') });
    const banner = el('input', { type: 'checkbox', checked: true });
    const startBtn = el('button.primary', { text: tx('시작') });
    const bar = el('i');
    const statusText = el('span', { text: tx('대기 중') });
    const tbody = el('tbody');
    const table = el('table.grid', null,
      el('thead', null, el('tr', null, el('th', { text: tx('포트') }), el('th', { text: tx('서비스') }), el('th', { text: tx('응답(ms)') }), el('th', { text: tx('배너') }))),
      tbody);
    let rows = [];
    let scanId = null;
    let lastResult = null;
    let ipShown = '';

    const addRow = (item) => {
      rows.push(item);
      rows.sort((a, b) => a.port - b.port);
      tbody.innerHTML = '';
      for (const r of rows) {
        const tr = el('tr', { on: {
          dblclick: () => this.openPort(ipShown || host.value.trim(), r.port),
          contextmenu: (e) => { e.preventDefault(); this.portMenu(e, ipShown || host.value.trim(), r.port); },
        } }, el('td', { text: String(r.port) }), el('td', { text: r.service }), el('td', { text: String(r.ms) }), el('td.mono', { text: r.banner }));
        tbody.append(tr);
      }
    };

    const stop = () => { if (scanId) window.api.scan.cancel(scanId); };
    const run = async () => {
      if (scanId) { stop(); return; }
      const h = host.value.trim();
      if (!h) { toast(tx('호스트를 입력하세요.')); return; }
      const ports = preset.value === 'custom' ? custom.value.trim() : preset.value;
      if (!ports) { toast(tx('포트를 입력하세요.')); return; }
      rows = []; tbody.innerHTML = ''; bar.style.width = '0';
      scanId = uid('ps');
      startBtn.textContent = tx('중지'); startBtn.classList.remove('primary'); startBtn.classList.add('danger');
      statusText.textContent = tx('스캔 중…');
      const started = Date.now();
      const off = window.api.on('scan:progress', (ev) => {
        if (ev.scanId !== scanId) return;
        if (ev.type === 'open') addRow(ev.item);
        if (ev.type === 'progress') {
          bar.style.width = `${(ev.done / ev.total) * 100}%`;
          statusText.textContent = tf`${ev.done} / ${ev.total} · 열린 포트 ${rows.length}개 · ${((Date.now() - started) / 1000).toFixed(1)}초`;
        }
      });
      try {
        const r = await window.api.scan.ports(scanId, { host: h, ports, timeout: Number(timeout.value), concurrency: Number(conc.value), banner: banner.checked });
        lastResult = r;
        ipShown = r.ip;
        bar.style.width = '100%';
        statusText.textContent = tf`${r.cancelled ? tx('중지됨') : tx('완료')} · ${h}${r.ip !== h ? ` (${r.ip})` : ''} · 열린 ${r.open.length} · 닫힘 ${r.closed} · 응답 없음 ${r.filtered} · ${r.seconds.toFixed(1)}초`;
      } catch (e) {
        statusText.textContent = tf`오류: ${e.message}`;
      } finally {
        off();
        scanId = null;
        startBtn.textContent = tx('시작'); startBtn.classList.add('primary'); startBtn.classList.remove('danger');
      }
    };
    startBtn.addEventListener('click', run);

    Modal.open({
      title: tx('포트 스캔'),
      width: 820,
      body: el('div', null,
        el('div.scan-top', null, el('label', { text: tx('호스트') }), host, el('label', { text: tx('포트') }), preset, custom),
        el('div.scan-top', null, el('label', { text: tx('대기(ms)') }), timeout, el('label', { text: tx('동시 연결') }), conc,
          el('label', null, banner, tx(' 배너 읽기')), startBtn),
        el('div.scan-status', null, el('div.progress', null, bar), statusText),
        el('div.tbl-wrap', { style: { height: '380px' } }, table),
        el('div', { style: { color: 'var(--muted)', fontSize: '11px', marginTop: '6px' }, text: tx('행을 더블클릭하면 SSH(22)·Telnet(23)은 바로 접속, 웹 포트는 브라우저로 엽니다. 허가받은 장비에만 사용하세요.') })),
      buttons: [
        { label: tx('CSV 저장'), action: async () => {
          if (!rows.length) { toast(tx('저장할 결과가 없습니다.')); return false; }
          const csv = ['host,ip,port,service,ms,banner', ...rows.map((r) => [host.value.trim(), lastResult ? lastResult.ip : '', r.port, r.service, r.ms, r.banner].map(csvCell).join(','))].join('\r\n');
          const f = await window.api.dialog.saveText(`portscan-${host.value.trim()}.csv`, csv);
          if (f) toast(tf`저장했습니다: ${f}`, 'ok');
          return false;
        } },
        { label: tx('닫기') },
      ],
      onClose: stop,
    });
    if (defaultHost) setTimeout(() => startBtn.focus(), 50);
  },

  // ---------------- DHCP 서버 ----------------
  // 서버는 창을 닫아도 계속 돌고, 왼쪽 '툴' 탭에서 다시 열거나 끌 수 있다.
  dhcpInit() {
    this.dhcpLog = [];
    this.dhcpLeases = [];
    this.dhcpRunning = false;
    this.dhcpListeners = new Set();
    window.api.dhcp.onEvent((ev) => {
      if (ev.kind === 'log') {
        this.dhcpLog.push(ev);
        if (this.dhcpLog.length > 300) this.dhcpLog.shift();
      } else if (ev.kind === 'leases') { this.dhcpLeases = ev.leases; this.dhcpButton(); }
      else if (ev.kind === 'state') { this.dhcpRunning = ev.running; this.dhcpButton(); }
      for (const fn of this.dhcpListeners) fn(ev);
    });
    this.dhcpButton();
  },

  dhcpButton() {
    const b = $('#btn-dhcp');
    if (!b) return;
    const on = !!this.dhcpRunning;
    b.classList.toggle('on', on);
    const st = $('#dhcp-state');
    if (st) st.textContent = on ? tf`켜짐 · 장비 ${this.dhcpLeases.length}대에 IP를 줌` : tx('꺼짐 · 장비 초기 설정용');
    b.title = on ? tx('DHCP 서버가 켜져 있습니다. 눌러서 상태를 보거나 끄세요.') : tx('DHCP 서버 (장비 초기 설정용)');
    const dot = $('#tools-dot');
    if (dot) dot.classList.toggle('hidden', !on);
  },

  async dhcp() {
    let last = {};
    try { last = JSON.parse(localStorage.getItem('indieterm.dhcp') || '{}'); } catch { last = {}; }
    const adapterSel = el('select', { style: { flex: '1' } });
    const refreshBtn = el('button', { text: tx('새로 고침') });
    const netBtn = el('button', { text: tx('네트워크 연결 열기'), title: tx('어댑터 IP 설정 창(ncpa.cpl)을 엽니다') });
    const ipInfo = el('span.muted');
    const mask = el('input', { placeholder: '255.255.255.0', style: { width: '130px' } });
    const start = el('input', { placeholder: '192.168.1.100', style: { width: '130px' } });
    const end = el('input', { placeholder: '192.168.1.200', style: { width: '130px' } });
    const router = el('input', { placeholder: tx('비워 두면 안 줌'), style: { width: '130px' } });
    const dns = el('input', { placeholder: tx('예: 8.8.8.8, 1.1.1.1'), style: { width: '200px' } });
    const leaseMin = el('input', { type: 'number', min: 1, max: 43200, value: last.leaseMin || 60, style: { width: '70px' } });
    const domain = el('input', { value: last.domain || '', style: { width: '140px' } });
    const tftp = el('input', { value: last.tftp || '', placeholder: tx('IP 또는 이름'), style: { width: '130px' } });
    const bootfile = el('input', { value: last.bootfile || '', style: { width: '160px' } });
    const warn = el('div.warnbox.hidden');
    const startBtn = el('button.primary', { text: tx('켜기') });
    const statusText = el('span');
    const tbody = el('tbody');
    const logBox = el('pre.dhcp-log');
    let list = [];

    const cur = () => list.find((a) => a.address === adapterSel.value);
    const setInputsDisabled = (v) => { for (const x of [adapterSel, mask, start, end, router, dns, leaseMin, domain, tftp, bootfile, refreshBtn]) x.disabled = v; };

    const showWarn = () => {
      const a = cur();
      warn.classList.add('hidden');
      warn.textContent = '';
      if (!a) return;
      if (a.apipa) {
        warn.textContent = tx('이 어댑터는 IP를 받지 못한 상태(169.254.x.x)입니다. "네트워크 연결 열기"에서 이 어댑터에 고정 IP(예: 192.168.1.1 / 255.255.255.0)를 먼저 지정하세요.');
        warn.classList.remove('hidden');
      } else if (a.hasGateway) {
        warn.textContent = tf`주의: ${a.name}(${a.address})에는 기본 게이트웨이가 있어 회사망이나 인터넷에 연결된 어댑터로 보입니다. 여기서 켜면 같은 망의 다른 PC·장비가 이 PC에서 IP를 받아 IP가 겹치거나 통신이 끊길 수 있습니다. 장비와 직접 연결된 어댑터에서만 켜세요.`;
        warn.classList.remove('hidden');
      }
    };

    const fillFrom = (a, keep) => {
      if (!a) return;
      ipInfo.textContent = tf`이 PC 주소 ${a.address} / ${a.netmask}${a.mac ? ` · ${a.mac}` : ''}`;
      const sameAdapter = keep && last.serverIp === a.address;
      mask.value = sameAdapter && last.netmask ? last.netmask : a.netmask;
      start.value = sameAdapter && last.poolStart ? last.poolStart : a.suggest.poolStart;
      end.value = sameAdapter && last.poolEnd ? last.poolEnd : a.suggest.poolEnd;
      router.value = sameAdapter ? (last.router || '') : '';
      dns.value = sameAdapter ? (last.dns || []).join(', ') : '';
      showWarn();
    };

    const loadAdapters = async (keep) => {
      list = await window.api.dhcp.adapters();
      adapterSel.innerHTML = '';
      if (!list.length) adapterSel.append(el('option', { value: '', text: tx('사용할 수 있는 어댑터가 없습니다') }));
      for (const a of list) {
        adapterSel.append(el('option', { value: a.address, text: `${a.name} · ${a.address}${a.hasGateway ? tx(' · 게이트웨이 있음(회사망?)') : ''}${a.apipa ? tx(' · IP 없음') : ''}` }));
      }
      const st = await window.api.dhcp.status();
      const want = (st.running && st.config && st.config.serverIp) || last.serverIp;
      if (want && list.some((a) => a.address === want)) adapterSel.value = want;
      else {
        // 게이트웨이가 없는(장비와 직접 연결된) 어댑터를 먼저 고른다.
        const pick = list.find((a) => !a.hasGateway && !a.apipa) || list[0];
        if (pick) adapterSel.value = pick.address;
      }
      if (st.running && st.config) {
        const c = st.config;
        mask.value = c.netmask; start.value = c.poolStart; end.value = c.poolEnd; router.value = c.router; dns.value = c.dns.join(', ');
        leaseMin.value = Math.round(c.leaseSecs / 60); domain.value = c.domain; tftp.value = c.tftp; bootfile.value = c.bootfile;
        const a = cur();
        if (a) ipInfo.textContent = tf`이 PC 주소 ${a.address} / ${a.netmask}`;
        showWarn();
      } else fillFrom(cur(), keep);
    };

    const renderLeases = () => {
      tbody.innerHTML = '';
      const now = Date.now();
      const num = (ip) => ip.split('.').map(Number).reduce((x, y) => x * 256 + y, 0);
      const rows = [...this.dhcpLeases].sort((a, b) => num(a.ip) - num(b.ip));
      for (const l of rows) {
        const left = Math.max(0, Math.round((l.expires - now) / 60000));
        tbody.append(el('tr', { on: {
          dblclick: () => Terminals.openQuick({ protocol: 'ssh', host: l.ip, port: 22 }),
          contextmenu: (e) => { e.preventDefault(); this.hostMenu(e, l.ip); },
        } }, el('td', { text: l.ip }), el('td.mono', { text: l.mac }), el('td', { text: l.hostname || '' }), el('td', { text: tf`${left}분` })));
      }
      if (!rows.length) tbody.append(el('tr', null, el('td', { colSpan: 4, style: { color: 'var(--muted)' }, text: this.dhcpRunning ? tx('아직 IP를 받아 간 장비가 없습니다.') : tx('꺼져 있습니다.') })));
    };
    const renderLog = () => {
      logBox.textContent = this.dhcpLog.map((x) => `${new Date(x.at).toLocaleTimeString()}  ${x.text}`).join('\n');
      logBox.scrollTop = logBox.scrollHeight;
    };
    const renderState = () => {
      startBtn.textContent = this.dhcpRunning ? tx('끄기') : tx('켜기');
      startBtn.classList.toggle('primary', !this.dhcpRunning);
      startBtn.classList.toggle('danger', this.dhcpRunning);
      setInputsDisabled(this.dhcpRunning);
      statusText.textContent = this.dhcpRunning ? tf`켜짐 · 장비 ${this.dhcpLeases.length}대에 IP를 줬습니다` : tx('꺼짐');
    };

    const toggle = async () => {
      if (this.dhcpRunning) {
        await window.api.dhcp.stop();
        this.dhcpRunning = false; this.dhcpButton(); renderState(); renderLeases();
        return;
      }
      const a = cur();
      if (!a) { toast(tx('어댑터를 고르세요.')); return; }
      const cfg = {
        adapter: a.name, serverIp: a.address, netmask: mask.value.trim() || a.netmask,
        poolStart: start.value.trim(), poolEnd: end.value.trim(), router: router.value.trim(),
        dns: dns.value.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean),
        leaseSecs: Math.round(Number(leaseMin.value) * 60), domain: domain.value.trim(), tftp: tftp.value.trim(), bootfile: bootfile.value.trim(),
      };
      const msg = a.hasGateway
        ? tf`${a.name}(${a.address})에는 기본 게이트웨이가 있어 회사망이나 인터넷에 연결된 어댑터로 보입니다.\n\n여기서 DHCP 서버를 켜면 같은 망의 다른 PC·장비가 이 PC에서 IP를 받아 IP가 겹치거나 통신이 끊길 수 있습니다. 장비와 직접 연결된 어댑터라는 것이 확실할 때만 켜세요.\n\n나눠 줄 범위: ${cfg.poolStart} ~ ${cfg.poolEnd}`
        : tf`${a.name}(${a.address})에서 DHCP 서버를 켭니다. 나눠 줄 범위: ${cfg.poolStart} ~ ${cfg.poolEnd}\n\n이 어댑터가 회사망에 연결돼 있으면 다른 장비의 IP를 뺏을 수 있습니다. 장비와 직접 연결된 어댑터인지 확인하세요.`;
      const ok = await Dialogs.confirm(tx('DHCP 서버 켜기'), msg, { okLabel: a.hasGateway ? tx('그래도 켜기') : tx('켜기'), danger: a.hasGateway });
      if (!ok) return;
      try {
        await window.api.dhcp.start(cfg);
        this.dhcpRunning = true; this.dhcpButton();
        localStorage.setItem('indieterm.dhcp', JSON.stringify({ ...cfg, leaseMin: Number(leaseMin.value) }));
        last = { ...cfg, leaseMin: Number(leaseMin.value) };
      } catch (e) {
        Modal.open({ title: tx('DHCP 서버를 켤 수 없습니다'), width: 460, body: el('div', { style: { whiteSpace: 'pre-wrap', lineHeight: '1.5' }, text: e.message }), buttons: [{ label: tx('확인'), primary: true }] });
      }
      renderState(); renderLeases();
    };

    const listener = (ev) => {
      if (ev.kind === 'log') renderLog();
      else if (ev.kind === 'leases') { renderLeases(); renderState(); }
      else if (ev.kind === 'state') renderState();
    };
    this.dhcpListeners.add(listener);
    const timer = setInterval(renderLeases, 30000);

    adapterSel.addEventListener('change', () => fillFrom(cur(), true));
    refreshBtn.addEventListener('click', () => loadAdapters(true));
    netBtn.addEventListener('click', () => window.api.dhcp.openNetSettings());
    startBtn.addEventListener('click', toggle);

    const st = await window.api.dhcp.status();
    this.dhcpRunning = st.running;
    this.dhcpLeases = st.leases;

    Modal.open({
      title: tx('DHCP 서버'),
      width: 820,
      body: el('div', null,
        el('div.scan-top', null, el('label', { text: tx('어댑터') }), adapterSel, refreshBtn, netBtn),
        el('div.scan-top', null, ipInfo),
        warn,
        el('div.scan-top', null, el('label', { text: tx('IP 범위') }), start, el('span', { text: '~' }), end, el('label', { text: tx('서브넷 마스크') }), mask),
        el('div.scan-top', null, el('label', { text: tx('게이트웨이') }), router, el('label', { text: 'DNS' }), dns, el('label', { text: tx('임대(분)') }), leaseMin),
        el('details.dhcp-adv', null, el('summary', { text: tx('추가 옵션 (도메인, TFTP 서버, 부트 파일)') }),
          el('div.scan-top', null, el('label', { text: tx('도메인') }), domain, el('label', { text: tx('TFTP 서버') }), tftp, el('label', { text: tx('부트 파일') }), bootfile)),
        el('div.scan-status', null, startBtn, statusText),
        el('div.tbl-wrap', { style: { height: '200px' } }, el('table.grid', null,
          el('thead', null, el('tr', null, el('th', { text: 'IP' }), el('th', { text: 'MAC' }), el('th', { text: tx('이름') }), el('th', { text: tx('남은 임대') }))), tbody)),
        logBox,
        el('div', { style: { color: 'var(--muted)', fontSize: '11px', marginTop: '6px' }, text: tx('처음 켤 때 Windows 방화벽 창이 뜨면 개인·공용 네트워크를 모두 허용하세요(장비와 직접 연결한 망은 보통 공용으로 잡힙니다). 창을 닫아도 서버는 계속 켜져 있고, 프로그램을 끄면 함께 꺼집니다. 행을 더블클릭하면 SSH로 접속합니다.') })),
      buttons: [{ label: tx('닫기') }],
      onClose: () => { this.dhcpListeners.delete(listener); clearInterval(timer); },
    });
    await loadAdapters(true);
    renderState(); renderLeases(); renderLog();
  },

  hostMenu(e, ip) {
    ContextMenu.show(e.clientX, e.clientY, [
      { label: tx('SSH로 접속'), action: () => Terminals.openQuick({ protocol: 'ssh', host: ip, port: 22 }) },
      { label: tx('Telnet으로 접속'), action: () => Terminals.openQuick({ protocol: 'telnet', host: ip, port: 23 }) },
      { label: tx('웹(HTTP)으로 열기'), action: () => Terminals.openUrl(`http://${ip}/`) },
      { label: tx('웹(HTTPS)으로 열기'), action: () => Terminals.openUrl(`https://${ip}/`) },
      '-',
      { label: tx('포트 스캔'), action: () => this.portScan(ip) },
      { label: tx('IP 복사'), action: () => window.api.clip.write(ip) },
    ]);
  },

  guessProto(port) {
    if (port === 22) return 'ssh';
    if (port === 23) return 'telnet';
    if (port === 3389) return 'rdp';
    if (port === 21) return 'ftp';
    if (port === 990) return 'ftps';
    if ([443, 8443, 9443, 5986, 8006, 4443].includes(port)) return 'https';
    if ([80, 8080, 8000, 8081, 8888, 3000, 5000, 9000, 9090, 10000, 5601, 9200].includes(port)) return 'http';
    return '';
  },

  openPort(host, port) {
    const p = this.guessProto(port);
    if (!p) { toast(tf`${port}번 포트는 바로 열 수 있는 방식이 없습니다. 오른쪽 클릭 메뉴를 쓰세요.`); return; }
    if (isWebProto(p)) Terminals.openUrl(`${p}://${host}:${port}/`);
    else Terminals.openQuick({ protocol: p, host, port });
  },

  portMenu(e, host, port) {
    ContextMenu.show(e.clientX, e.clientY, [
      { label: tx('SSH로 접속'), action: () => Terminals.openQuick({ protocol: 'ssh', host, port }) },
      { label: tx('Telnet으로 접속'), action: () => Terminals.openQuick({ protocol: 'telnet', host, port }) },
      { label: tx('원격 데스크톱(RDP)으로 접속'), action: () => Terminals.openQuick({ protocol: 'rdp', host, port }) },
      { label: tx('FTP로 접속'), action: () => Terminals.openQuick({ protocol: 'ftp', host, port }) },
      { label: tx('웹 탭으로 열기 (http)'), action: () => Terminals.openUrl(`http://${host}:${port}/`) },
      { label: tx('웹 탭으로 열기 (https)'), action: () => Terminals.openUrl(`https://${host}:${port}/`) },
      '-',
      { label: tx('세션 목록에 추가'), action: () => Sessions.addServer('', { host, port, protocol: this.guessProto(port) || 'ssh', name: host }) },
      { label: tf`${host}:${port} 복사`, action: () => window.api.clip.write(`${host}:${port}`) },
    ]);
  },

  // ---------------- 네트워크 스캔 ----------------
  async networkScan() {
    const range = el('input', { placeholder: tx('예: 192.168.0.0/24 또는 192.168.0.1-254'), style: { width: '260px' } });
    const ifSel = el('select', null, el('option', { value: '', text: tx('내 네트워크 선택…') }));
    try {
      const nets = await window.api.scan.interfaces();
      for (const n of nets) ifSel.append(el('option', { value: n.cidr, text: `${n.name} · ${n.address} → ${n.cidr}` }));
      if (nets[0]) range.value = nets[0].cidr;
    } catch { /* ignore */ }
    ifSel.addEventListener('change', () => { if (ifSel.value) range.value = ifSel.value; });
    const ports = el('input', { value: '22,23,80,443,445,135,139,3389,8080', style: { width: '260px' }, title: tx('살아 있는지 확인할 때 두드려 볼 TCP 포트') });
    const usePing = el('input', { type: 'checkbox', checked: true });
    const names = el('input', { type: 'checkbox', checked: true });
    const timeout = el('input', { type: 'number', value: 800, min: 200, step: 100, style: { width: '80px' } });
    const conc = el('input', { type: 'number', value: 64, min: 1, max: 256, style: { width: '70px' } });
    const startBtn = el('button.primary', { text: tx('시작') });
    const bar = el('i');
    const statusText = el('span', { text: tx('대기 중') });
    const tbody = el('tbody');
    const table = el('table.grid', null,
      el('thead', null, el('tr', null, el('th', { text: 'IP' }), el('th', { text: tx('호스트 이름') }), el('th', { text: 'MAC' }), el('th', { text: tx('응답(ms)') }), el('th', { text: tx('열린 포트') }))),
      tbody);
    const hosts = new Map();
    let scanId = null;

    const ipNum = (ip) => ip.split('.').reduce((a, b) => a * 256 + Number(b), 0);
    const render = () => {
      tbody.innerHTML = '';
      const list = [...hosts.values()].sort((a, b) => ipNum(a.ip) - ipNum(b.ip));
      for (const h of list) {
        tbody.append(el('tr', { on: {
          dblclick: () => {
            const port = [22, 23, 3389, 443, 80, 21].find((x) => h.ports.includes(x));
            if (port) this.openPort(h.ip, port); else this.portScan(h.ip);
          },
          contextmenu: (e) => { e.preventDefault(); this.hostMenu(e, h); },
        } },
        el('td.mono', { text: h.ip }), el('td', { text: h.hostname }), el('td.mono', { text: h.mac }),
        el('td', { text: h.ms == null ? '' : String(Math.round(h.ms)) }), el('td', { text: h.ports.join(', ') })));
      }
    };

    const stop = () => { if (scanId) window.api.scan.cancel(scanId); };
    const run = async () => {
      if (scanId) { stop(); return; }
      hosts.clear(); render(); bar.style.width = '0';
      scanId = uid('ns');
      startBtn.textContent = tx('중지'); startBtn.classList.remove('primary'); startBtn.classList.add('danger');
      statusText.textContent = tx('스캔 중…');
      const off = window.api.on('scan:progress', (ev) => {
        if (ev.scanId !== scanId) return;
        if (ev.type === 'host' || ev.type === 'update') { hosts.set(ev.host.ip, ev.host); render(); }
        if (ev.type === 'progress') {
          bar.style.width = `${(ev.done / ev.total) * 100}%`;
          statusText.textContent = tf`${ev.done} / ${ev.total} · 찾은 호스트 ${hosts.size}개`;
        }
      });
      try {
        const r = await window.api.scan.network(scanId, {
          range: range.value, ports: ports.value, ping: usePing.checked, resolveNames: names.checked,
          timeout: Number(timeout.value), concurrency: Number(conc.value),
        });
        for (const h of r.hosts) hosts.set(h.ip, h);
        render();
        bar.style.width = '100%';
        statusText.textContent = tf`${r.cancelled ? tx('중지됨') : tx('완료')} · ${r.done}/${r.total}개 확인 · 응답한 호스트 ${r.hosts.length}개 · ${r.seconds.toFixed(1)}초`;
      } catch (e) {
        statusText.textContent = tf`오류: ${e.message}`;
      } finally {
        setTimeout(off, 2000); // 이름 조회 결과가 늦게 올 수 있음
        scanId = null;
        startBtn.textContent = tx('시작'); startBtn.classList.add('primary'); startBtn.classList.remove('danger');
      }
    };
    startBtn.addEventListener('click', run);

    Modal.open({
      title: tx('네트워크 스캔'),
      width: 900,
      body: el('div', null,
        el('div.scan-top', null, el('label', { text: tx('범위') }), range, ifSel),
        el('div.scan-top', null, el('label', { text: tx('확인 포트') }), ports, el('label', null, usePing, ' ping'), el('label', null, names, tx(' 이름 조회'))),
        el('div.scan-top', null, el('label', { text: tx('대기(ms)') }), timeout, el('label', { text: tx('동시') }), conc, startBtn),
        el('div.scan-status', null, el('div.progress', null, bar), statusText),
        el('div.tbl-wrap', { style: { height: '380px' } }, table),
        el('div', { style: { color: 'var(--muted)', fontSize: '11px', marginTop: '6px' }, text: tx('ping 응답이나 TCP 응답(열림/거부)이 있으면 살아 있는 호스트로 봅니다. 행을 더블클릭하면 SSH/Telnet 접속 또는 포트 스캔을 엽니다.') })),
      buttons: [
        { label: tx('CSV 저장'), action: async () => {
          if (!hosts.size) { toast(tx('저장할 결과가 없습니다.')); return false; }
          const list = [...hosts.values()].sort((a, b) => ipNum(a.ip) - ipNum(b.ip));
          const csv = ['ip,hostname,mac,ms,open_ports', ...list.map((h) => [h.ip, h.hostname, h.mac, h.ms == null ? '' : Math.round(h.ms), h.ports.join(' ')].map(csvCell).join(','))].join('\r\n');
          const f = await window.api.dialog.saveText('netscan.csv', csv);
          if (f) toast(tf`저장했습니다: ${f}`, 'ok');
          return false;
        } },
        { label: tx('닫기') },
      ],
      onClose: stop,
    });
  },

  hostMenu(e, h) {
    ContextMenu.show(e.clientX, e.clientY, [
      { label: tx('SSH로 접속'), action: () => Terminals.openQuick({ protocol: 'ssh', host: h.ip, port: 22 }) },
      { label: tx('Telnet으로 접속'), action: () => Terminals.openQuick({ protocol: 'telnet', host: h.ip, port: 23 }) },
      { label: tx('원격 데스크톱(RDP)으로 접속'), action: () => Terminals.openQuick({ protocol: 'rdp', host: h.ip, port: 3389 }) },
      { label: tx('웹 탭으로 열기'), action: () => Terminals.openUrl(h.ports.includes(443) && !h.ports.includes(80) ? `https://${h.ip}/` : `http://${h.ip}/`) },
      { label: tx('포트 스캔'), action: () => this.portScan(h.ip) },
      { label: tx('세션 목록에 추가'), action: () => {
        const port = [22, 23, 3389, 443, 80, 21].find((x) => h.ports.includes(x)) || 22;
        Sessions.addServer('', { host: h.ip, name: h.hostname || h.ip, protocol: this.guessProto(port), port });
      } },
      '-',
      { label: tx('IP 복사'), action: () => window.api.clip.write(h.ip) },
    ]);
  },
};
