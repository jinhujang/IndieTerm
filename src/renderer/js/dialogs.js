'use strict';
/* global el, $, App, toast, escapeHtml, Groups, BAUD_RATES, protoLabel, defaultPort, isWebProto */

const Modal = {
  stack: [],
  open({ title, body, buttons = [], width = 460, onClose, footLeft }) {
    const root = $('#modal-root');
    let closed = false;
    const close = (result) => {
      if (closed) return;
      closed = true;
      Modal.stack = Modal.stack.filter((x) => x !== token);
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      if (onClose) onClose(result);
    };
    const foot = el('div.foot', null, footLeft ? el('div.left', null, footLeft) : null);
    for (const b of buttons) {
      const btn = el('button', { text: b.label, on: { click: async () => {
        if (b.action) {
          btn.disabled = true;
          try {
            const r = await b.action(close);
            if (r === false) { btn.disabled = false; return; }
          } catch (e) {
            btn.disabled = false;
            toast(e.message, 'error');
            return;
          }
        }
        close(b.value);
      } } });
      if (b.primary) { btn.classList.add('primary'); btn.dataset.primary = '1'; }
      if (b.danger) btn.classList.add('danger');
      if (b.id) btn.id = b.id;
      foot.append(btn);
    }
    const modal = el('div.modal', { style: { width: typeof width === 'number' ? width + 'px' : width } },
      el('h2', null, el('span', { text: title }), el('button.close', { text: '✕', title: tx('닫기'), on: { click: () => close(undefined) } })),
      el('div.body', null, body),
      buttons.length ? foot : null);
    const backdrop = el('div.backdrop', null, modal);
    root.append(backdrop);
    const token = {};
    Modal.stack.push(token);
    const onKey = (e) => {
      if (Modal.stack[Modal.stack.length - 1] !== token) return;
      if (e.key === 'Escape') { e.stopPropagation(); close(undefined); }
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.target.dataset.noenter) {
        const primary = modal.querySelector('.foot button[data-primary]');
        if (primary && !primary.disabled) { e.preventDefault(); primary.click(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    setTimeout(() => {
      const first = modal.querySelector('.body input:not([type=checkbox]):not([disabled]), .body select, .body textarea');
      if (first) first.focus();
    }, 30);
    return { close, modal };
  },
};

function field(label, input, hint) {
  const h = hint instanceof Node ? hint : (hint ? el('div.hint', { text: hint }) : null);
  return [el('label.k', { text: label }), input, h];
}

const Dialogs = {
  confirm(title, message, { okLabel = tx('확인'), danger = false } = {}) {
    return new Promise((resolve) => {
      Modal.open({
        title, width: 420,
        body: el('div', { style: { whiteSpace: 'pre-wrap', lineHeight: '1.5' }, text: message }),
        buttons: [
          { label: tx('취소'), value: false },
          { label: okLabel, value: true, primary: !danger, danger },
        ],
        onClose: (v) => resolve(!!v),
      });
    });
  },

  prompt(title, label, value = '') {
    return new Promise((resolve) => {
      const input = el('input', { value });
      let result = null;
      Modal.open({
        title, width: 400,
        body: el('div.form', null, field(label, input)),
        buttons: [
          { label: tx('취소') },
          { label: tx('확인'), primary: true, action: () => { result = input.value.trim(); if (!result) return false; return true; } },
        ],
        onClose: () => resolve(result),
      });
      setTimeout(() => input.select(), 40);
    });
  },

  // 내용과 확인 버튼만 있는 창. 확인을 누르면 true
  custom(title, body, okLabel = tx('확인'), { width = 460, danger = false } = {}) {
    return new Promise((resolve) => {
      let ok = false;
      Modal.open({
        title, width, body,
        buttons: [{ label: tx('취소') }, { label: okLabel, primary: !danger, danger, action: () => { ok = true; return true; } }],
        onClose: () => resolve(ok),
      });
    });
  },

  // 새 그룹 (상위 그룹 고르기)
  newGroup(parentId = '') {
    return new Promise((resolve) => {
      const name = el('input', { placeholder: tx('예: 본사 서버실') });
      const parent = el('select');
      Groups.fillSelect(parent, parentId, { emptyLabel: tx('(맨 위 단계)') });
      let saved = null;
      Modal.open({
        title: parentId ? tx('하위 그룹 추가') : tx('그룹 추가'),
        width: 420,
        body: el('div.form', null, field(tx('그룹 이름'), name), field(tx('넣을 곳'), parent, tx('다른 그룹을 고르면 그 그룹 안에 하위 그룹으로 만듭니다.'))),
        buttons: [
          { label: tx('취소') },
          { label: tx('만들기'), primary: true, action: async () => {
            if (!name.value.trim()) { toast(tx('그룹 이름을 입력하세요.')); return false; }
            const before = new Set(App.data.groups.map((g) => g.id));
            App.setData(await window.api.store.saveGroup({ name: name.value.trim(), parentId: parent.value }));
            saved = App.data.groups.find((g) => !before.has(g.id)) || null;
            return true;
          } },
        ],
        onClose: () => resolve(saved),
      });
    });
  },

  // 계정 세트 하나 고르기 → { id } 또는 null
  pickCredential(title, selectedId, { serverId } = {}) {
    return new Promise((resolve) => {
      const sel = el('select');
      const fill = (v) => this.credentialOptions(sel, v, tx('— 계정 세트를 고르세요 —'));
      fill(selectedId);
      const manage = el('button', { text: tx('관리…'), on: { click: async () => { await Dialogs.credentials(); fill(sel.value); } } });
      const add = el('button', { text: tx('새로…'), on: { click: async () => { const c = await Dialogs.credentialEdit(null); if (c) fill(c.id); } } });
      const bind = el('input', { type: 'checkbox' });
      let result = null;
      Modal.open({
        title, width: 480,
        body: el('div.form', null,
          field(tx('계정 세트'), el('div.row', null, sel, add, manage)),
          serverId ? field('', el('label', null, bind, tx(' 이 세션의 기본 계정 세트로 저장'))) : null),
        buttons: [
          { label: tx('취소') },
          { label: tx('접속'), primary: true, action: async () => {
            if (!sel.value) { toast(tx('계정 세트를 고르세요.')); return false; }
            result = { id: sel.value };
            if (serverId && bind.checked) {
              const r = await window.api.store.setCredentialFor([serverId], sel.value);
              App.setData(r.snapshot);
            }
            return true;
          } },
        ],
        onClose: () => resolve(result),
      });
    });
  },

  credentialOptions(select, selectedId, emptyLabel) {
    select.innerHTML = '';
    select.append(el('option', { value: '', text: emptyLabel }));
    for (const c of App.data.credentials) {
      const label = c.name && c.name !== c.username ? `${c.name} (${c.username})` : c.username;
      if (!c.username && !c.name) continue;
      select.append(el('option', { value: c.id, text: label + (c.hasPassword || c.keyPath ? '' : tx(' - 비밀번호 없음')) }));
    }
    select.value = selectedId || '';
  },

  // ---------- 서버 추가/편집 ----------
  server(server, defaults = {}) {
    const s = { protocol: 'ssh', port: 22, groupId: '', ...defaults, ...(server || {}) };
    return new Promise((resolve) => {
      const name = el('input', { value: s.name || '' , placeholder: tx('비워 두면 호스트 이름 사용') });
      const group = el('select');
      const fillGroups = (sel) => Groups.fillSelect(group, sel, { emptyLabel: tx('(미분류)'), extra: [{ value: '__new', text: tx('+ 새 그룹 만들기…') }] });
      fillGroups(s.groupId);
      let lastGroup = group.value;
      group.addEventListener('change', async () => {
        if (group.value !== '__new') { lastGroup = group.value; return; }
        const g = await Dialogs.newGroup(lastGroup);
        fillGroups(g ? g.id : lastGroup);
        lastGroup = group.value;
      });
      const proto = el('select', null, ...['ssh', 'telnet', 'serial', 'rdp', 'http', 'https', 'ftp', 'ftps'].map((p) => el('option', { value: p, text: protoLabel(p) })));
      proto.value = s.protocol;
      const host = el('input', { value: s.host || '', placeholder: tx('예: 192.168.0.10 또는 server.example.com'), list: 'dlg-serial-ports' });
      const serialList = el('datalist#dlg-serial-ports');
      const serialInfo = el('div.hint');
      const refreshPorts = async () => {
        serialInfo.textContent = tx('COM 포트를 찾는 중…');
        try {
          const ports = await window.api.serial.list();
          serialList.innerHTML = '';
          for (const pt of ports) serialList.append(el('option', { value: pt.path, text: pt.label || pt.path }));
          serialInfo.textContent = ports.length
            ? tf`찾은 포트: ${ports.map((pt) => pt.label ? `${pt.path} (${pt.label})` : pt.path).join(', ')}`
            : tx('연결된 COM 포트가 없습니다. USB 콘솔 케이블을 꽂고 ⟳를 누르세요. 직접 입력해도 됩니다.');
          if (!host.value && ports.length) host.value = ports[0].path;
        } catch (e) { serialInfo.textContent = tf`COM 포트 목록을 읽지 못했습니다: ${e.message}`; }
      };
      const portsBtn = el('button', { text: '⟳', title: tx('COM 포트 다시 찾기'), on: { click: refreshPorts } });
      const hostLabel = el('label.k', { text: tx('호스트') });
      const port = el('input', { value: s.port || defaultPort(s.protocol), type: 'number', min: 1, max: 65535, style: { width: '90px', flex: 'none' } });
      // 프로토콜별 추가 옵션
      const o = s.options || {};
      const chk = (v) => el('input', { type: 'checkbox', checked: !!v });
      const ui = {
        path: el('input', { value: o.path || '', placeholder: tx('예: /admin (선택 사항)') }),
        openMode: el('select', null, el('option', { value: 'tab', text: tx('프로그램 안 탭') }), el('option', { value: 'external', text: tx('기본 웹 브라우저') })),
        ignoreCert: chk(o.ignoreCert),
        windowMode: el('select', null, el('option', { value: 'full', text: tx('전체 화면 (타이틀 바 없음)') }), el('option', { value: 'window', text: tx('창 (타이틀 바 있음)') })),
        width: el('input', { type: 'number', value: o.width || 1600, min: 640, max: 7680, style: { width: '90px', flex: 'none' } }),
        height: el('input', { type: 'number', value: o.height || 900, min: 480, max: 4320, style: { width: '90px', flex: 'none' } }),
        multimon: chk(o.multimon),
        admin: chk(o.admin),
        redirectClipboard: chk(o.redirectClipboard !== false),
        redirectDrives: chk(o.redirectDrives),
        implicit: chk(o.implicit),
        baudRate: el('input', { value: o.baudRate || 9600, list: 'dlg-baud-list', style: { width: '110px', flex: 'none' } }),
        dataBits: el('select', null, ...[8, 7, 6, 5].map((v) => el('option', { value: v, text: v }))),
        parity: el('select', { style: { flex: 'none', width: '104px' } }, ...[['none', tx('없음 (N)')], ['even', tx('짝수 (E)')], ['odd', tx('홀수 (O)')], ['mark', 'Mark'], ['space', 'Space']].map(([v, t]) => el('option', { value: v, text: t }))),
        stopBits: el('select', null, ...[1, 1.5, 2].map((v) => el('option', { value: v, text: v }))),
        flowControl: el('select', null, el('option', { value: 'none', text: tx('없음') }), el('option', { value: 'rtscts', text: tx('하드웨어 (RTS/CTS)') }), el('option', { value: 'xonxoff', text: tx('소프트웨어 (XON/XOFF)') })),
        newline: el('select', { style: { flex: 'none', width: '170px' } }, el('option', { value: 'cr', text: tx('CR (보통 장비 콘솔)') }), el('option', { value: 'crlf', text: 'CR+LF' }), el('option', { value: 'lf', text: 'LF' })),
        localEcho: chk(o.localEcho),
      };
      ui.dataBits.value = String(o.dataBits || 8);
      ui.parity.value = o.parity || 'none';
      ui.stopBits.value = String(o.stopBits || 1);
      ui.flowControl.value = o.flowControl || 'none';
      ui.newline.value = o.newline || 'cr';
      const baudList = el('datalist#dlg-baud-list', null, ...BAUD_RATES.map((b) => el('option', { value: b })));
      ui.openMode.value = o.openMode === 'external' ? 'external' : 'tab';
      ui.windowMode.value = o.windowMode === 'window' ? 'window' : 'full';
      // 전체 화면이면 모니터 크기를 그대로 쓰므로 창 크기 칸은 끈다.
      const syncRdpWindow = () => { const off = ui.windowMode.value !== 'window'; ui.width.disabled = off; ui.height.disabled = off; };
      ui.windowMode.addEventListener('change', syncRdpWindow);
      ui.implicit.addEventListener('change', () => {
        if (ui.implicit.checked && Number(port.value) === 21) port.value = 990;
        if (!ui.implicit.checked && Number(port.value) === 990) port.value = 21;
      });
      const optBox = el('div.form.full', { style: { gridColumn: '1 / 3' } });
      const credHint = el('div.hint');
      const renderOptions = () => {
        optBox.innerHTML = '';
        const p = proto.value;
        const add = (...nodes) => { for (const n of nodes.flat()) if (n) optBox.append(n); };
        const serial = p === 'serial';
        hostLabel.textContent = serial ? tx('COM 포트') : tx('호스트');
        host.placeholder = serial ? tx('예: COM3 (Linux는 /dev/ttyUSB0)') : tx('예: 192.168.0.10 또는 server.example.com');
        host.setAttribute('list', serial ? 'dlg-serial-ports' : '');
        portsBtn.classList.toggle('hidden', !serial);
        serialInfo.classList.toggle('hidden', !serial);
        portWrap.classList.toggle('hidden', serial);
        credRow.forEach((n) => n && n.classList && n.classList.toggle('hidden', serial));
        userRow.forEach((n) => n && n.classList && n.classList.toggle('hidden', serial));
        if (serial) {
          add(field(tx('속도 (baud)'), el('div.row', null, ui.baudRate, el('span.muted', { text: tx('대부분의 스위치·라우터 콘솔은 9600') }))));
          add(field(tx('데이터 형식'), el('div.row', null, el('span.muted', { text: tx('데이터') }), ui.dataBits, el('span.muted', { text: tx('패리티') }), ui.parity, el('span.muted', { text: tx('정지 비트') }), ui.stopBits)));
          add(field(tx('흐름 제어'), ui.flowControl));
          add(field(tx('Enter 키'), el('div.row', null, ui.newline, el('label', null, ui.localEcho, tx(' 입력한 글자 화면에 표시(로컬 에코)')))));
          if (!serialScanned) { serialScanned = true; refreshPorts(); }
        } else if (isWebProto(p)) {
          add(field(tx('경로'), ui.path), field(tx('열기'), ui.openMode));
          if (p === 'https') add(field('', el('label', null, ui.ignoreCert, tx(' 인증서 오류 무시 (장비 자체 인증서)'))));
          credHint.textContent = tx('계정 세트를 고르면 웹 기본 인증(Basic) 창에 자동으로 넣습니다.');
        } else if (p === 'rdp') {
          add(field(tx('화면'), ui.windowMode), field(tx('창 크기'), el('div.row', null, ui.width, el('span', { text: '×' }), ui.height, el('span', { text: tx('창으로 열 때만 씁니다'), style: { color: 'var(--muted)' } }))));
          syncRdpWindow();
          add(field('', el('div.row', { style: { flexWrap: 'wrap', gap: '14px' } },
            el('label', null, ui.multimon, tx(' 모니터 여러 개 사용')), el('label', null, ui.admin, tx(' 관리자(콘솔) 세션')),
            el('label', null, ui.redirectClipboard, tx(' 클립보드 공유')), el('label', null, ui.redirectDrives, tx(' 내 PC 드라이브 연결')))));
          credHint.textContent = tx('계정 세트를 고르면 원격 데스크톱 창에서 비밀번호를 묻지 않고 바로 접속합니다. 도메인 계정은 사용자명에 DOMAIN\\user 형식으로 적으세요.');
        } else if (p === 'ftp' || p === 'ftps') {
          add(field(tx('시작 폴더'), ui.path));
          if (p === 'ftps') add(field('', el('div.row', { style: { gap: '14px' } }, el('label', null, ui.implicit, tx(' 암시적 TLS (보통 990 포트)')), el('label', null, ui.ignoreCert, tx(' 인증서 오류 무시')))));
          credHint.textContent = tx('계정 세트를 고르지 않으면 접속할 때 묻습니다. 익명 접속은 사용자명에 anonymous를 넣으세요.');
        } else {
          credHint.textContent = tx('저장해 둔 ID·비밀번호 세트를 고르면 그 계정으로 바로 접속합니다.');
        }
        optBox.classList.toggle('hidden', !optBox.childNodes.length);
      };
      let serialScanned = false;
      const portWrap = el('span.row', { style: { gap: '6px' } }, el('span', { text: tx('포트'), style: { color: 'var(--muted)' } }), port);
      const credRow = [];
      const userRow = [];
      let lastProto = proto.value;
      proto.addEventListener('change', () => {
        if (!port.value || Number(port.value) === defaultPort(lastProto) || (lastProto === 'ftps' && Number(port.value) === 990)) port.value = defaultPort(proto.value);
        lastProto = proto.value;
        renderOptions();
      });
      const collectOptions = () => ({
        path: ui.path.value, openMode: ui.openMode.value, ignoreCert: ui.ignoreCert.checked,
        windowMode: ui.windowMode.value, width: Number(ui.width.value), height: Number(ui.height.value),
        multimon: ui.multimon.checked, admin: ui.admin.checked, redirectClipboard: ui.redirectClipboard.checked,
        redirectDrives: ui.redirectDrives.checked, implicit: ui.implicit.checked,
        baudRate: Number(ui.baudRate.value) || 9600, dataBits: Number(ui.dataBits.value), parity: ui.parity.value,
        stopBits: Number(ui.stopBits.value), flowControl: ui.flowControl.value, newline: ui.newline.value, localEcho: ui.localEcho.checked,
      });
      const cred = el('select');
      this.credentialOptions(cred, s.credentialId, tx('— 접속할 때 묻기 —'));
      const newCred = el('button', { text: tx('새로…'), title: tx('새 ID·비밀번호 세트 만들기'), on: { click: async () => {
        const c = await Dialogs.credentialEdit(null, { username: username.value.trim() });
        if (c) this.credentialOptions(cred, c.id, tx('— 접속할 때 묻기 —'));
      } } });
      const manageCred = el('button', { text: tx('관리…'), title: tx('계정 세트 목록'), on: { click: async () => {
        await Dialogs.credentials();
        this.credentialOptions(cred, cred.value, tx('— 접속할 때 묻기 —'));
      } } });
      const username = el('input', { value: s.username || '', placeholder: tx('선택 사항') });
      const note = el('input', { value: s.note || '', placeholder: tx('선택 사항') });
      credRow.push(...field(tx('계정 세트'), el('div.row', null, cred, newCred, manageCred), credHint));
      userRow.push(...field(tx('사용자명'), username, tx('계정 세트를 고르지 않았을 때 로그인 창에 미리 채워집니다.')));
      const clearOwnPw = el('input', { type: 'checkbox' });
      if (s.id && s.hasPassword) userRow.push(...field('', el('label', null, clearOwnPw, tx(' 이 세션에만 저장된 비밀번호 지우기')), tx('CSV로 가져올 때 계정 세트 없이 들어온 비밀번호입니다. 계정 세트를 고르면 세트가 먼저 쓰입니다.')));
      renderOptions();
      let saved = null;
      Modal.open({
        title: server && server.id ? tx('세션 편집') : tx('세션 추가'),
        width: 520,
        body: el('div.form', null,
          field(tx('이름'), name),
          field(tx('그룹'), group),
          field(tx('프로토콜'), el('div.row', null, proto, portWrap)),
          hostLabel, el('div.row', null, host, portsBtn), serialInfo,
          optBox,
          ...credRow,
          ...userRow,
          field(tx('메모'), note), serialList, baudList),
        buttons: [
          { label: tx('취소') },
          { label: tx('저장'), primary: true, action: async () => {
            const isSerial = proto.value === 'serial';
            const r = await window.api.store.saveServer({
              id: s.id, name: name.value, groupId: group.value === '__new' ? '' : group.value, protocol: proto.value,
              host: host.value, port: isSerial ? 0 : Number(port.value), credentialId: isSerial ? '' : cred.value, username: isSerial ? '' : username.value, note: note.value,
              options: collectOptions(), clearPassword: clearOwnPw.checked,
            });
            App.setData(r.snapshot);
            saved = r.saved;
            return true;
          } },
        ],
        onClose: () => resolve(saved),
      });
    });
  },

  // ---------- 계정 세트(ID·비밀번호) 편집 ----------
  credentialEdit(cred, defaults = {}) {
    const c = { ...defaults, ...(cred || {}) };
    return new Promise((resolve) => {
      const name = el('input', { value: c.name || '', placeholder: tx('예: 스위치 공통 admin (비워 두면 ID 사용)') });
      const username = el('input', { value: c.username || '' });
      const password = el('input', { type: 'password', placeholder: c.hasPassword ? tx('바꾸지 않으려면 비워 두세요') : '' });
      const show = el('input', { type: 'checkbox', on: { change: () => { password.type = show.checked ? 'text' : 'password'; } } });
      const clearPw = el('input', { type: 'checkbox' });
      const keyPath = el('input', { value: c.keyPath || '', placeholder: tx('선택 사항 (OpenSSH 형식 개인키)') });
      const browse = el('button', { text: tx('찾아보기'), on: { click: async () => {
        const f = await window.api.dialog.openFile({ title: tx('개인키 파일 선택') });
        if (f) keyPath.value = f;
      } } });
      const passphrase = el('input', { type: 'password', placeholder: c.hasPassphrase ? tx('바꾸지 않으려면 비워 두세요') : tx('키에 암호가 있을 때만') });
      let saved = null;
      const warn = App.data.encryption ? null
        : el('div.warnbox', { text: tx('이 컴퓨터에서는 운영체제 암호화를 쓸 수 없어 비밀번호가 약하게 보호됩니다.') });
      Modal.open({
        title: cred && cred.id ? tx('계정 세트 편집') : tx('계정 세트 추가'),
        width: 500,
        body: el('div', null, warn, el('div.form', null,
          field(tx('세트 이름'), name),
          field(tx('ID (사용자명)'), username),
          field(tx('비밀번호'), el('div.row', null, password, el('label', null, show, tx(' 보기')))),
          cred && cred.hasPassword ? field('', el('label', null, clearPw, tx(' 저장된 비밀번호 지우기'))) : null,
          field(tx('개인키 파일'), el('div.row', null, keyPath, browse)),
          field(tx('키 암호'), passphrase),
          el('div.hint.full', { text: tx('비밀번호는 Windows 계정 암호화(DPAPI)로 암호화해 이 PC에만 저장됩니다.'), style: { gridColumn: '1 / 3' } }))),
        buttons: [
          { label: tx('취소') },
          { label: tx('저장'), primary: true, action: async () => {
            const payload = { id: c.id, name: name.value, username: username.value, keyPath: keyPath.value };
            if (clearPw.checked) payload.password = '';
            else if (password.value || !c.id) payload.password = password.value;
            if (passphrase.value || !c.id) payload.passphrase = passphrase.value;
            const r = await window.api.store.saveCredential(payload);
            App.setData(r.snapshot);
            saved = r.saved;
            return true;
          } },
        ],
        onClose: () => resolve(saved),
      });
    });
  },

  // ---------- Claude 연결 (MCP) 방법 ----------
  async claudeConnect() {
    let info = await window.api.mcp.state();
    const status = el('div.mcp-status');
    const toggle = el('button');
    const paint = () => {
      status.textContent = info.running
        ? (info.client ? tf`켜짐: ${info.client}이(가) 연결되어 있습니다. (요청 ${info.calls || 0}번)` : tx('켜짐: Claude가 연결되기를 기다리는 중입니다.'))
        : (info.error ? tf`꺼짐: ${info.error}` : tx('꺼짐: 켜야 Claude가 IndieTerm을 쓸 수 있습니다.'));
      toggle.textContent = info.running ? tx('끄기') : tx('켜기');
      toggle.classList.toggle('primary', !info.running);
    };
    toggle.addEventListener('click', async () => {
      toggle.disabled = true;
      try {
        const settings = await window.api.store.saveSettings({ mcpEnabled: !info.running });
        App.setData({ ...App.data, settings });
      } catch (e) { toast(e.message, 'error'); }
      info = await window.api.mcp.state();
      toggle.disabled = false;
      paint();
    });
    const prevHook = Claude.onChange;
    Claude.onChange = async () => { info = await window.api.mcp.state(); paint(); };
    paint();
    const copyBtn = (text) => el('button', { text: tx('복사'), on: { click: async () => { await window.api.clip.write(text); toast(tx('복사했습니다.')); } } });
    const addBtn = el('button.primary', { text: tx('Claude 데스크톱 앱 설정에 추가'), on: { click: async () => {
      addBtn.disabled = true;
      try {
        const done = await window.api.mcp.addToClaudeDesktop();
        const lines = done.map((d) => d.file + (d.backup ? '\n  ' + tf`백업: ${d.backup}` : '')).join('\n');
        await Dialogs.confirm(tx('Claude 데스크톱 앱 설정에 추가했습니다'), tf`아래 파일에 IndieTerm을 넣었습니다.\n${lines}\n\nClaude 데스크톱 앱을 완전히 끄고(작업 표시줄 트레이에서 종료) 다시 켜면 도구 목록에 IndieTerm이 보입니다.`, { okLabel: tx('확인') });
      } catch (e) { toast(e.message, 'error'); }
      addBtn.disabled = false;
    } } });
    const body = el('div.mcp-setup', null,
      el('div.row', null, status, toggle),
      el('div.hint', { text: tx('Claude 데스크톱 앱이나 Claude Code에서 "IndieTerm 세션 목록 보여 줘", "스위치1에 접속해서 show version 실행해 줘"처럼 말하면 됩니다. Claude 구독으로 쓰며 API 키는 필요 없습니다.') }),
      el('h3', { text: tx('1. Claude 데스크톱 앱') }),
      el('div.hint', { text: tx('아래 단추를 누르면 Claude 데스크톱 앱 설정 파일(claude_desktop_config.json)에 IndieTerm을 넣습니다. 원래 파일은 먼저 백업합니다. 직접 넣으려면 아래 내용을 설정 → 개발자 → 설정 편집에서 mcpServers 안에 넣으세요.') }),
      el('div.row', null, addBtn, copyBtn(info.desktopJson)),
      el('pre', { text: info.desktopJson, dataset: { noI18n: '' } }),
      el('h3', { text: tx('2. Claude Code') }),
      el('div.hint', { text: tx('명령 프롬프트나 PowerShell에서 아래 명령을 한 번 실행하세요.') }),
      el('div.row', null, copyBtn(info.codeCommand)),
      el('pre', { text: info.codeCommand, dataset: { noI18n: '' } }),
      el('h3', { text: tx('안전') }),
      el('div.hint', { text: tx('IndieTerm이 켜져 있고 이 기능이 켜져 있을 때만 연결됩니다. 접속, 명령 실행, 키 입력은 IndieTerm 창에서 허용해야 합니다. 승인 창에서 "이 탭은 계속 허용"(탭을 닫을 때까지)이나 "이 세션은 항상 허용"(다시 켜도)을 고르면 그다음부터는 묻지 않지만, 재부팅·삭제 같은 위험할 수 있는 명령은 빨갛게 표시하고 매번 묻습니다. 비밀번호는 Claude에 넘기지 않습니다.') }),
      el('div.row', null, el('button', { text: tx('허용 목록…'), on: { click: () => Dialogs.claudeAllowed() } })),
      info.bridgeExists ? null : el('div.warnbox', { text: tf`연결 도우미 파일이 없습니다: ${info.bridge}` }));
    return new Promise((resolve) => {
      Modal.open({
        title: tx('Claude 연결 (MCP)'), width: 680, body,
        buttons: [{ label: tx('닫기'), primary: true }],
        onClose: () => { Claude.onChange = prevHook; resolve(); },
      });
    });
  },

  // ---------- Claude 계속 허용 목록 ----------
  claudeAllowed() {
    return new Promise((resolve) => {
      const wrap = el('div.mcp-allowed');
      const paint = () => {
        wrap.replaceChildren();
        const tabs = (Terminals.tabs || []).filter((t) => t.claudeAllow);
        const sessions = Claude.allowedSessions().map((id) => App.server(id)).filter(Boolean);
        wrap.append(el('h3', { text: tx('이 탭은 계속 허용 (탭을 닫으면 없어짐)') }));
        if (!tabs.length) wrap.append(el('div.muted', { text: tx('없음') }));
        for (const t of tabs) {
          wrap.append(el('div.row.mcp-allow-row', null,
            el('span.grow', { text: `${t.title}  (${(t.protocol || '').toUpperCase()} ${t.host || ''})`, dataset: { noI18n: '' } }),
            el('button', { text: tx('빼기'), on: { click: () => { Claude.setTabAllowed(t, false); paint(); } } })));
        }
        wrap.append(el('h3', { text: tx('이 세션은 항상 허용 (다시 켜도 유지)') }));
        if (!sessions.length) wrap.append(el('div.muted', { text: tx('없음') }));
        for (const s of sessions) {
          wrap.append(el('div.row.mcp-allow-row', null,
            el('span.grow', { text: `${s.name}  (${s.protocol.toUpperCase()} ${s.host}${s.port ? ':' + s.port : ''})`, dataset: { noI18n: '' } }),
            el('button', { text: tx('빼기'), on: { click: async () => {
              try { await Claude.setSessionAllowed(s.id, false); } catch (e) { toast(e.message, 'error'); }
              paint();
            } } })));
        }
        wrap.append(el('div.hint', { text: tx('여기 있는 탭과 세션에서는 Claude의 접속·명령 실행·키 입력을 묻지 않고 허용합니다. 위험할 수 있는 명령은 계속 묻습니다.') }));
      };
      paint();
      Modal.open({
        title: tx('Claude 계속 허용 목록'), width: 560, body: wrap,
        buttons: [{ label: tx('닫기'), primary: true }],
        onClose: () => resolve(),
      });
    });
  },

  // ---------- 계정 세트 목록 ----------
  credentials() {
    return new Promise((resolveList) => {
    const wrap = el('div.tbl-wrap.cred-list');
    const picked = new Set(); // 고른 세트 (체크 칸, Ctrl·Shift 누르고 클릭)
    let anchor = null;
    const ids = () => App.data.credentials.map((c) => c.id);
    const info = el('div.cred-pickinfo');
    const render = () => {
      for (const id of [...picked]) if (!App.cred(id)) picked.delete(id);
      wrap.innerHTML = '';
      const tbl = el('table.grid');
      const all = el('input', { type: 'checkbox', title: tx('모두 고르기') });
      all.checked = App.data.credentials.length > 0 && picked.size === App.data.credentials.length;
      all.indeterminate = picked.size > 0 && !all.checked;
      all.addEventListener('change', () => { if (all.checked) ids().forEach((id) => picked.add(id)); else picked.clear(); render(); });
      tbl.append(el('tr', null, el('th.chk', null, all), el('th', { text: tx('세트 이름') }), el('th', { text: 'ID' }), el('th', { text: tx('비밀번호') }), el('th', { text: tx('키 파일') }), el('th', { text: tx('쓰는 세션') })));
      for (const c of App.data.credentials) {
        const used = App.data.servers.filter((s) => s.credentialId === c.id).length;
        const box = el('input', { type: 'checkbox' });
        box.checked = picked.has(c.id);
        box.addEventListener('click', (e) => { e.stopPropagation(); if (box.checked) picked.add(c.id); else picked.delete(c.id); anchor = c.id; render(); });
        const tr = el('tr', { on: {
          click: (e) => {
            if (e.shiftKey && anchor) {
              const list = ids(); const i = list.indexOf(anchor); const j = list.indexOf(c.id);
              if (!e.ctrlKey && !e.metaKey) picked.clear();
              list.slice(Math.min(i, j), Math.max(i, j) + 1).forEach((id) => picked.add(id));
            } else if (e.ctrlKey || e.metaKey) {
              if (picked.has(c.id)) picked.delete(c.id); else picked.add(c.id);
              anchor = c.id;
            } else {
              picked.clear(); picked.add(c.id); anchor = c.id;
            }
            render();
          },
          dblclick: async () => { await Dialogs.credentialEdit(c); render(); },
        } },
        el('td.chk', null, box),
        el('td', { text: c.name }), el('td', { text: c.username }), el('td', { text: c.hasPassword ? tx('저장됨') : '-' }),
        el('td', { text: c.keyPath ? c.keyPath.split(/[\\/]/).pop() : '-' }), el('td', { text: used ? tf`${used}개` : '-' }));
        if (picked.has(c.id)) tr.classList.add('sel');
        tbl.append(tr);
      }
      if (!App.data.credentials.length) tbl.append(el('tr', null, el('td', { colSpan: 6, text: tx('저장된 계정 세트가 없습니다. "추가"를 눌러 ID와 비밀번호를 세트로 저장하세요.'), style: { color: 'var(--muted)', padding: '20px' } })));
      wrap.append(tbl);
      info.textContent = picked.size ? tf`${picked.size}개 고름` : tx('Ctrl 또는 Shift를 누르고 클릭하면 여러 개를 고를 수 있습니다.');
    };
    render();
    Modal.open({
      title: tx('계정 세트 (ID·비밀번호 목록)'),
      width: 720,
      body: el('div', null, wrap, info),
      footLeft: App.data.encryption ? tx('🔒 DPAPI로 암호화되어 저장됨') : tx('⚠ 운영체제 암호화 사용 불가'),
      buttons: [
        { label: tx('추가'), action: async () => { await Dialogs.credentialEdit(null); render(); return false; } },
        { label: tx('편집'), action: async () => {
          if (picked.size !== 1) { toast(tx('편집할 항목을 하나만 고르세요.')); return false; }
          const c = App.cred([...picked][0]);
          if (!c) { toast(tx('편집할 항목을 고르세요.')); return false; }
          await Dialogs.credentialEdit(c); render(); return false;
        } },
        { label: tx('삭제'), danger: true, action: async () => {
          const list = App.data.credentials.filter((c) => picked.has(c.id));
          if (!list.length) { toast(tx('삭제할 항목을 고르세요.')); return false; }
          const set = new Set(list.map((c) => c.id));
          const users = App.data.servers.filter((s) => set.has(s.credentialId));
          const names = list.slice(0, 8).map((c) => '· ' + c.name).join('\n') + (list.length > 8 ? '\n' + tf`· 외 ${list.length - 8}개` : '');
          let msg = tf`계정 세트 ${list.length}개를 삭제할까요?` + '\n' + names;
          if (users.length) {
            const sn = users.slice(0, 8).map((s) => '· ' + s.name).join('\n') + (users.length > 8 ? '\n' + tf`· 외 ${users.length - 8}개` : '');
            msg += '\n\n' + tf`이 세트를 쓰는 세션 ${users.length}개는 다음 접속 때 ID·비밀번호를 다시 묻습니다.` + '\n' + sn;
          } else {
            msg += '\n\n' + tx('이 세트를 쓰는 세션은 없습니다.');
          }
          if (await Dialogs.confirm(tx('계정 세트 삭제'), msg, { okLabel: tf`${list.length}개 삭제`, danger: true })) {
            const r = await window.api.store.deleteCredentials([...set]);
            App.setData(r.snapshot);
            picked.clear(); anchor = null; render();
            toast(tf`계정 세트 ${r.count}개를 삭제했습니다.`);
          }
          return false;
        } },
        { label: tx('닫기'), primary: true },
      ],
      onClose: () => resolveList(),
    });
    });
  },

  // ---------- 접속할 때 로그인 ----------
  login({ title, host, port, protocol, username, error, serverId }) {
    return new Promise((resolve) => {
      const sel = el('select');
      this.credentialOptions(sel, '', tx('— 직접 입력 —'));
      const user = el('input', { value: username || '' });
      const pw = el('input', { type: 'password' });
      const bind = el('input', { type: 'checkbox', checked: !!serverId });
      const manual = el('div.form', null,
        field(tx('사용자명'), user),
        field(tx('비밀번호'), pw),
        field('', el('div', { style: { color: 'var(--muted)', fontSize: '12px' }, text: tx('직접 입력한 ID·비밀번호는 이번 접속에만 쓰고 저장하지 않습니다. 저장하려면 계정 세트를 만드세요.') })));
      const bindRow = serverId ? el('div.form', { style: { marginTop: '8px' } }, field('', el('label', null, bind, tx(' 이 세션의 기본 계정 세트로 지정')))) : null;
      const toggle = () => { manual.classList.toggle('hidden', !!sel.value); };
      sel.addEventListener('change', toggle);
      toggle();
      let result = null;
      Modal.open({
        title: title || tx('로그인'),
        width: 460,
        body: el('div', null,
          error ? el('div.errbox', { text: error }) : null,
          el('div', { style: { marginBottom: '10px', color: 'var(--muted)' }, text: `${protoLabel(protocol)}  ${host}:${port}` }),
          el('div.form', null, field(tx('계정 세트'), sel)),
          el('div', { style: { height: '8px' } }),
          manual, bindRow),
        buttons: [
          { label: tx('취소') },
          { label: tx('접속'), primary: true, action: async () => {
            if (sel.value) {
              result = { credentialId: sel.value };
            } else {
              if (!user.value.trim()) { toast(tx('사용자명을 입력하세요.')); return false; }
              result = { username: user.value.trim(), password: pw.value };
            }
            if (serverId && bind.checked && result.credentialId) {
              const s = App.server(serverId);
              if (s) {
                const r = await window.api.store.saveServer({ ...s, credentialId: result.credentialId });
                App.setData(r.snapshot);
              }
            }
            return true;
          } },
        ],
        onClose: () => resolve(result),
      });
      setTimeout(() => { if (username) pw.focus(); }, 50);
    });
  },

  hostKey(info) {
    return new Promise((resolve) => {
      const changed = !!info.previous;
      const body = el('div', { style: { lineHeight: '1.6' } },
        changed
          ? el('div.errbox', { text: tx('경고: 이 서버의 호스트 키가 예전에 저장한 것과 다릅니다. 서버를 다시 설치했거나 IP가 바뀐 경우가 아니라면, 누군가 중간에서 연결을 가로채고 있을 수 있습니다.') })
          : el('div', { text: tx('처음 접속하는 서버입니다. 아래 지문이 서버의 것이 맞는지 확인하세요.') }),
        el('div', { style: { marginTop: '8px' } }, el('b', { text: `${info.host}:${info.port}` })),
        el('div', { text: tf`키 종류: ${info.keyType}` }),
        el('div.mono', { text: tf`지문: ${info.fingerprint}`, style: { wordBreak: 'break-all' } }),
        changed ? el('div.mono', { text: tf`이전 지문: ${info.previous}`, style: { wordBreak: 'break-all', color: 'var(--muted)' } }) : null);
      Modal.open({
        title: changed ? tx('호스트 키가 바뀌었습니다') : tx('새 서버 호스트 키 확인'),
        width: 560,
        body,
        buttons: [
          { label: tx('접속 안 함'), value: false },
          { label: changed ? tx('새 키를 믿고 접속') : tx('저장하고 접속'), value: true, primary: !changed, danger: changed },
        ],
        onClose: (v) => resolve(!!v),
      });
    });
  },

  // 도움말: 화면 언어에 맞는 README(한글 README.md / 영문 README.en.md)와 변경 이력(CHANGELOG)을 보여 준다.
  async help(kind = 'readme') {
    const box = el('div.md-help', { text: tx('불러오는 중…') });
    const repo = (App.info && App.info.updateRepo) || 'jinhujang/IndieTerm';
    const tabs = {};
    const show = async (k) => {
      for (const [key, b] of Object.entries(tabs)) b.classList.toggle('on', key === k);
      box.textContent = tx('불러오는 중…');
      try {
        const r = await window.api.help.readme(I18N.getLang(), k);
        if (!r.text) { box.textContent = tx('도움말 파일을 찾지 못했습니다.'); return; }
        box.innerHTML = renderMarkdown(r.text);
        box.scrollTop = 0;
      } catch (e) { box.textContent = e.message; }
    };
    tabs.readme = el('button', { text: tx('설명서'), on: { click: () => show('readme') } });
    tabs.changelog = el('button', { text: tx('변경 이력'), on: { click: () => show('changelog') } });
    Modal.open({
      title: tf`도움말 · IndieTerm ${(App.info && App.info.version) || ''}`.trim(),
      body: el('div', null, el('div.help-tabs', null, tabs.readme, tabs.changelog), box), width: 'min(920px, 92vw)',
      footLeft: el('a', { text: tf`GitHub: ${repo}`, href: `https://github.com/${repo}`, target: '_blank', rel: 'noopener' }),
      buttons: [{ label: tx('닫기'), primary: true }],
    });
    show(kind === 'changelog' ? 'changelog' : 'readme');
  },

  // 웹 탭에 저장된 로그인 보기·지우기
  async webLogins() {
    let data;
    try { data = await window.api.web.logins(); } catch (e) { toast(e.message, 'error'); return; }
    const box = el('div.weblogins');
    const fmt = (t) => (t ? new Date(t).toLocaleString() : '');
    const paint = () => {
      box.innerHTML = '';
      if (!data.logins.length) box.append(el('div.muted', { text: tx('저장된 로그인이 없습니다. 웹 탭에서 로그인하면 저장할지 묻습니다.') }));
      else {
        box.append(el('table.list', null,
          el('thead', null, el('tr', null, el('th', { text: tx('사이트') }), el('th', { text: 'ID' }), el('th', { text: tx('저장한 때') }), el('th'))),
          el('tbody', null, ...data.logins.map((w) => el('tr', null,
            el('td', { text: w.origin, dataset: { noI18n: '' } }), el('td', { text: w.username || tx('(ID 없음)'), dataset: { noI18n: '' } }), el('td.muted', { text: fmt(w.updatedAt) }),
            el('td', null, el('button', { text: tx('삭제'), on: { click: async () => {
              try { data = await window.api.web.deleteLogin(w.id); paint(); } catch (e) { toast(e.message, 'error'); }
            } } })))))));
      }
      if (data.never.length) {
        box.append(el('h4', { text: tx('저장 안 함으로 고른 사이트') }));
        box.append(el('table.list', null, el('tbody', null, ...data.never.map((o) => el('tr', null,
          el('td', { text: o, dataset: { noI18n: '' } }),
          el('td', null, el('button', { text: tx('목록에서 빼기'), on: { click: async () => {
            try { data = await window.api.web.removeNever(o); paint(); } catch (e) { toast(e.message, 'error'); }
          } } })))))));
      }
    };
    paint();
    Modal.open({ title: tx('저장된 웹 로그인'), width: 640, body: el('div', null, box,
      el('div.hint', { text: tx('비밀번호는 화면에 보여 주지 않습니다. 바꾸려면 웹 탭에서 새 비밀번호로 로그인하고 "바꾸기"를 누르세요.') })),
    buttons: [{ label: tx('닫기'), primary: true }] });
  },

  settings() {
    const s = { ...App.settings() };
    const fontSize = el('input', { type: 'number', min: 8, max: 32, value: s.fontSize });
    const fontFamily = el('input', { value: s.fontFamily });
    const scrollback = el('input', { type: 'number', min: 500, max: 200000, step: 500, value: s.scrollback });
    const cb = (v) => el('input', { type: 'checkbox', checked: !!v });
    const cursorBlink = cb(s.cursorBlink);
    const copyOnSelect = cb(s.copyOnSelect);
    const ctrlVPaste = cb(s.ctrlVPaste);
    const pasteConfirm = cb(s.pasteConfirm);
    const pasteLineDelay = el('input', { type: 'number', min: 0, max: 2000, step: 10, value: s.pasteLineDelay ?? 20, style: { flex: '0 0 80px' } });
    const sessionLog = cb(s.sessionLog);
    const logDir = el('input', { value: s.sessionLogDir || '', placeholder: tx('기본: 문서\\IndieTerm\\logs') });
    const saveQuickHistory = cb(s.saveQuickHistory);
    const autoOpenSftp = cb(s.autoOpenSftp);
    const autoUpdate = cb(s.autoUpdate !== false);
    const webSave = cb(s.webSavePasswords !== false);
    const mcpOn = cb(!!s.mcpEnabled);
    const updNote = el('span.muted.upd-note');
    const updBtn = el('button', { text: tx('지금 업데이트 확인'), on: { click: async () => {
      updBtn.disabled = true; updNote.textContent = tx('확인하는 중...');
      try {
        const r = await window.api.update.check();
        if (r && r.error) updNote.textContent = r.error;
        else if (r && r.newer === false) updNote.textContent = tf`최신 버전입니다 (${r.current}).`;
        else if (r && r.newer) updNote.textContent = tf`새 버전 ${r.latest || ''}이(가) 있습니다.`;
        else updNote.textContent = '';
      } catch (e) { updNote.textContent = e.message; }
      updBtn.disabled = false;
    } } });
    const rightClick = el('select', null, el('option', { value: 'paste', text: tx('바로 붙여넣기') }), el('option', { value: 'menu', text: tx('메뉴 보이기') }));
    rightClick.value = s.rightClick;
    // 화면 언어: 누르면 바로 바뀐다 (다시 시작할 필요 없음)
    let langSetting = s.language || 'auto';
    const langBtns = {};
    const paintLang = () => { for (const [k, b] of Object.entries(langBtns)) b.classList.toggle('on', k === langSetting); };
    const pickLang = async (v) => {
      if (v === langSetting) return;
      try {
        await App.setLanguage(v);
        langSetting = v;
        paintLang();
      } catch (e) { toast(e.message, 'error'); }
    };
    langBtns.ko = el('button', { text: '한국어', on: { click: () => pickLang('ko') } });
    langBtns.en = el('button', { text: 'English', on: { click: () => pickLang('en') } });
    langBtns.auto = el('button', { text: tx('자동'), title: tx('설치할 때 고른 언어, 없으면 Windows 언어'), on: { click: () => pickLang('auto') } });
    const language = el('div.lang-pick', { dataset: { noI18n: '' } }, langBtns.ko, langBtns.en, langBtns.auto);
    paintLang();
    Modal.open({
      title: tx('설정'),
      width: 700,
      body: el('div.form', null,
        field('한/영 · Language', language, tx('누르면 바로 화면 언어가 바뀝니다. 터미널에 이미 나온 글자는 그대로입니다.')),
        field(tx('글자 크기'), fontSize),
        field(tx('글꼴'), fontFamily, tx('쉼표로 여러 개 지정, 앞쪽부터 사용')),
        field(tx('스크롤 줄 수'), scrollback),
        field(tx('오른쪽 클릭'), rightClick),
        field('', el('label', null, copyOnSelect, tx(' 드래그로 선택하면 자동 복사'))),
        field('', el('label', null, ctrlVPaste, tx(' Ctrl+V로 붙여넣기 (끄면 Ctrl+V가 서버로 전송됨)'))),
        field(tx('줄 사이 간격'), el('div.row', null, pasteLineDelay, el('span.muted', { text: tx(' ms (여러 줄 붙여넣기 때 한 줄씩 보내는 간격, 0이면 한꺼번에)') }))),
        field('', el('label', null, pasteConfirm, tx(' 여러 줄 붙여넣기 전에 확인'))),
        field('', el('label', null, sessionLog, tx(' SSH·텔넷 작업 기록을 txt로 자동 저장'))),
        field(tx('기록 폴더'), el('div.row', null, logDir,
          el('button', { text: tx('찾기…'), on: { click: async () => { const d = await window.api.log.pickDir(logDir.value); if (d) logDir.value = d; } } }),
          el('button', { text: tx('열기'), on: { click: () => window.api.log.openDir() } })),
          tx('화면에 출력된 내용만 저장하므로 화면에 보이지 않는 비밀번호 입력은 남지 않습니다.')),
        field('', el('label', null, saveQuickHistory, tx(" 빠른 연결로 접속한 곳을 세션 목록 '빠른 연결 기록' 그룹에 저장"))),
        field('', el('label', null, cursorBlink, tx(' 커서 깜빡임'))),
        field('', el('label', null, autoOpenSftp, tx(' SSH 접속하면 왼쪽에 파일 탐색기 자동 열기'))),
        field(tx('웹 로그인'), el('div.row', null, el('label', null, webSave, tx(' 웹 탭에서 로그인하면 저장할지 묻고, 다음에 자동으로 넣기')),
          el('button', { text: tx('저장된 로그인…'), on: { click: () => Dialogs.webLogins() } })),
          tx('비밀번호는 Windows 계정 암호화(DPAPI)로 저장해서 이 PC의 이 Windows 사용자만 풀 수 있습니다.')),
        field(tx('Claude 연결'), el('div.row', null, el('label', null, mcpOn, tx(' Claude 데스크톱 앱·Claude Code가 IndieTerm을 쓰게 하기 (MCP)')),
          el('button', { text: tx('연결 방법…'), on: { click: () => Dialogs.claudeConnect() } }),
          el('button', { text: tx('허용 목록…'), on: { click: () => Dialogs.claudeAllowed() } })),
          tx('이 PC 안에서만 열립니다. 접속과 명령 실행은 이 창에서 허용해야 하고, 탭이나 세션을 "계속 허용"해 두면 위험할 수 있는 명령만 다시 묻습니다.')),
        field(tx('업데이트'), el('div.row', null, el('label', null, autoUpdate, tx(' 실행할 때 새 버전 자동 확인')), updBtn),
          el('div.hint', null, tf`GitHub 릴리스(${(App.info && App.info.updateRepo) || ''})에서 받습니다. `, updNote)),
        el('div.settings-ver', { style: { gridColumn: '1 / 3' }, dataset: { noI18n: '' }, text: `IndieTerm ${(App.info && App.info.version) || ''}` })),
      buttons: [
        { label: tx('취소') },
        { label: tx('저장'), primary: true, action: async () => {
          const settings = await window.api.store.saveSettings({
            fontSize: Number(fontSize.value) || 14, fontFamily: fontFamily.value, scrollback: Number(scrollback.value) || 10000,
            cursorBlink: cursorBlink.checked, copyOnSelect: copyOnSelect.checked, ctrlVPaste: ctrlVPaste.checked,
            pasteConfirm: pasteConfirm.checked, pasteLineDelay: Math.max(0, Math.min(2000, Number(pasteLineDelay.value) || 0)),
            sessionLog: sessionLog.checked, sessionLogDir: logDir.value.trim(), saveQuickHistory: saveQuickHistory.checked,
            autoOpenSftp: autoOpenSftp.checked, rightClick: rightClick.value, autoUpdate: autoUpdate.checked, webSavePasswords: webSave.checked,
            mcpEnabled: mcpOn.checked,
          });
          App.setData({ ...App.data, settings });
          return true;
        } },
      ],
    });
  },
};
