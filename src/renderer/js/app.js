'use strict';
/* global el, $, App, Dialogs, Sessions, Terminals, Sftp, Tools, toast, parseQuick, ContextMenu, isWebProto, defaultPort */

async function boot() {
  await App.reload();
  try { App.info = await window.api.appInfo(); } catch { App.info = {}; }
  if (App.info.isAdmin) $('#admin-badge').classList.remove('hidden');
  App.updateTitle();
  // 업데이트 진행 상황은 아래 상태 줄에 보여 준다.
  if (window.api.update) window.api.update.onStatus((p) => { if (p && p.text) setStatus(p.text); });
  Sessions.init();
  Terminals.init();
  Sftp.init();

  // 사이드바 너비
  const sidebar = $('#sidebar');
  sidebar.style.width = `${App.settings().sidebarWidth || 280}px`;
  const splitter = $('#splitter');
  splitter.addEventListener('mousedown', (e) => {
    e.preventDefault();
    splitter.classList.add('drag');
    const startX = e.clientX;
    const startW = sidebar.offsetWidth;
    const move = (ev) => { sidebar.style.width = `${Math.max(180, Math.min(600, startW + ev.clientX - startX))}px`; };
    const up = () => {
      splitter.classList.remove('drag');
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      window.api.store.saveSettings({ sidebarWidth: sidebar.offsetWidth });
      for (const t of Terminals.list()) t.scheduleFit();
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });

  // 빠른 접속
  const qcHost = $('#qc-host');
  const qcProto = $('#qc-proto');
  const qcCred = $('#qc-cred');
  const fillQcCred = () => {
    const v = qcCred.value;
    Dialogs.credentialOptions(qcCred, v, tx('계정 세트: 직접 입력'));
    qcCred.append(el('option', { value: '__manage', text: tx('계정 세트 관리…') }));
    if (!App.cred(v)) qcCred.value = '';
  };
  fillQcCred();
  App.onData(fillQcCred);
  qcCred.addEventListener('change', async () => {
    if (qcCred.value === '__manage') { qcCred.value = ''; await Dialogs.credentials(); fillQcCred(); }
    qcCred.title = qcCred.value ? tf`이 계정 세트로 접속: ${App.cred(qcCred.value).username}` : tx('계정 세트: 고르면 이 ID·비밀번호로 접속합니다');
  });
  const updateQcPlaceholder = async () => {
    const serial = qcProto.value === 'serial';
    qcHost.placeholder = serial ? tx('시리얼: COM3 또는 COM3:115200 (속도 생략하면 9600)') : tx('빠른 접속: user@host:port 또는 https://주소');
    qcCred.classList.toggle('hidden', serial);
    if (serial) {
      try {
        const ports = await window.api.serial.list();
        const dl = $('#qc-serial-list');
        dl.innerHTML = '';
        for (const pt of ports) dl.append(el('option', { value: pt.path, text: pt.label || pt.path }));
        if (!ports.length) toast(tx('연결된 COM 포트를 찾지 못했습니다. USB 콘솔 케이블을 확인하세요.'));
      } catch (e) { toast(tf`COM 포트 목록을 읽지 못했습니다: ${e.message}`, 'error'); }
    }
  };
  qcProto.addEventListener('change', updateQcPlaceholder);
  const quick = () => {
    const q = parseQuick(qcHost.value);
    if (!q || !q.host) { toast(tx('접속할 주소를 입력하세요. 예: root@192.168.0.10:22, https://192.168.0.1, COM3')); qcHost.focus(); return; }
    const protocol = q.protocol || qcProto.value;
    if (qcProto.value === 'serial' && !q.protocol) {
      toast(tx('시리얼은 COM3 또는 COM3:115200처럼 입력하세요.')); qcHost.focus(); return;
    }
    if (q.protocol && qcProto.value !== q.protocol) { qcProto.value = q.protocol; updateQcPlaceholder(); }
    if (protocol === 'serial') {
      Terminals.openQuick({ protocol: 'serial', host: q.host, port: 0, options: { baudRate: q.baudRate || 9600 } });
      return;
    }
    const credentialId = qcCred.value && qcCred.value !== '__manage' ? qcCred.value : '';
    if (isWebProto(protocol)) {
      const t = Terminals.openUrl(q.protocol ? qcHost.value.trim() : `${protocol}://${qcHost.value.trim()}`, { options: q.path && q.path !== '/' ? { path: q.path } : {}, quick: true, credentialId, auth: credentialId ? { credentialId } : null });
      if (t) t._saveQuickHistory(null);
      return;
    }
    Terminals.openQuick({ protocol, host: q.host, port: q.port || defaultPort(protocol), username: q.username, password: q.password, path: q.path, credentialId });
  };
  $('#qc-go').addEventListener('click', quick);
  qcHost.addEventListener('keydown', (e) => { if (e.key === 'Enter') quick(); });

  // 왼쪽 툴 탭 버튼
  $('#btn-new-server').addEventListener('click', () => Sessions.addServer());
  $('#btn-creds').addEventListener('click', () => Dialogs.credentials());
  $('#btn-portscan').addEventListener('click', () => Tools.portScan(Terminals.active && Terminals.active.protocol !== 'local' ? (Terminals.active.host || '') : ''));
  $('#btn-netscan').addEventListener('click', () => Tools.networkScan());
  $('#btn-dhcp').addEventListener('click', () => Tools.dhcp());
  $('#btn-pingmon').addEventListener('click', () => Tools.pingMonitor(Terminals.active && Terminals.active.host && !['local', 'serial'].includes(Terminals.active.protocol) && !Terminals.active.kind ? [Terminals.active.host] : []));
  $('#btn-capture').addEventListener('click', () => Tools.packetCapture());
  Tools.dhcpInit();
  $('#btn-settings').addEventListener('click', () => Dialogs.settings());
  $('#btn-help').addEventListener('click', () => Dialogs.help());
  let shells = [];
  try { shells = await window.api.shells.list(); } catch { shells = []; }
  const isWin = App.info.platform === 'win32';
  // 왼쪽 '툴' 탭의 로컬 셸 목록
  const shellIcon = (id) => ({ cmd: '⌨', powershell: '❯', pwsh: '❯', wsl: '🐧' }[id] || '▣');
  const toolItem = (icon, title, sub, onClick) => el('button.tool-item', { on: { click: onClick } },
    el('span.ti', { text: icon }), el('span.tt', null, el('b', { text: title }), el('small', { text: sub })));
  for (const sh of shells) {
    $('#shell-list').append(toolItem(shellIcon(sh.id), sh.label, App.info.isAdmin ? tx('관리자 권한 탭으로 열기') : tx('프로그램 안 탭으로 열기'), () => Terminals.openLocal(sh)));
  }
  if (!shells.length) $('#shell-list').append(el('div.tool-hint', { text: tx('사용할 수 있는 셸이 없습니다.') }));
  $('#admin-note').classList.toggle('hidden', !App.info.isAdmin);
  if (isWin && !App.info.isAdmin) {
    const adminShells = shells.filter((x) => x.id === 'cmd' || x.id === 'powershell' || x.id === 'pwsh');
    for (const sh of adminShells) $('#admin-shell-list').append(toolItem('🛡', tf`${sh.label} (관리자)`, tx('UAC 확인 후 관리자 권한으로 열기'), () => relaunchAdmin(sh)));
    $('#admin-sec').classList.toggle('hidden', !adminShells.length);
  }
  async function relaunchAdmin(sh) {
    const live = Terminals.list().filter((t) => t.status === 'connected').length;
    const ok = await Dialogs.confirm(tx('관리자 권한으로 다시 실행'),
      tx('Windows는 실행 중인 프로그램 안의 탭 하나만 관리자 권한으로 바꿀 수 없어서, IndieTerm 전체를 관리자 권한으로 다시 실행합니다. ')
      + tf`Windows 사용자 계정 컨트롤(UAC) 확인 창에서 "예"를 누르면 ${sh.label} 탭이 관리자 권한으로 열립니다.`
      + (live ? tf`\n\n지금 열려 있는 연결 ${live}개는 끊어집니다. 저장된 세션은 그대로 남습니다.` : ''),
      { okLabel: tx('다시 실행') });
    if (!ok) return;
    try { await window.api.shells.relaunchAdmin(sh.id); } catch (err) { toast(err.message, 'error'); }
  }
  if (App.info.startupOpen) {
    const sh = shells.find((x) => x.id === App.info.startupOpen);
    if (sh) setTimeout(() => Terminals.openLocal(sh), 300);
  }

  // 전역 단축키
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F1') { e.preventDefault(); Dialogs.help(); }
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 't') { e.preventDefault(); qcHost.focus(); qcHost.select(); }
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'm') { e.preventDefault(); Terminals.setMulti(!Terminals.multi); }
    if (e.ctrlKey && e.key === 'Tab' && !e.target.closest('.xterm')) { e.preventDefault(); Terminals.cycle(e.shiftKey ? -1 : 1); }
  });

  if (!App.data.encryption) toast(tx('이 컴퓨터에서는 운영체제 암호화를 쓸 수 없어 저장된 비밀번호가 약하게 보호됩니다.'), 'error', 8000);
  Sessions.render();
  Terminals.applyLayout();
}

boot().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('beforeend', tf`<div style="position:fixed;bottom:40px;left:10px;color:#f88">시작 오류: ${String(e.message)}</div>`);
});
