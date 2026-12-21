'use strict';
/* global el, $, $$, App, Dialogs, ContextMenu, Terminals, Tools, toast, Groups, Modal, field, PROTOS, protoLabel, isWebProto, serverUrl */

const Sessions = {
  selectedId: null, // 마지막으로 누른 세션 (Shift 범위 선택의 기준)
  selected: new Set(), // 고른 세션들 (Ctrl·Shift 클릭으로 여러 개)
  filter: '',
  dragServerId: null,
  dragServerIds: null,
  dragGroupId: null,

  init() {
    $('#session-filter').addEventListener('input', (e) => { this.filter = e.target.value.trim().toLowerCase(); this.render(); });
    $('#btn-add-group').addEventListener('click', () => this.addGroup());
    $('#btn-add-server').addEventListener('click', () => this.addServer());
    $('#btn-export').addEventListener('click', () => this.exportDialog());
    $('#btn-import').addEventListener('click', async () => {
      try {
        const r = await window.api.store.importSessions();
        if (r) {
          App.setData(r.snapshot);
          toast(tf`${r.count}개 세션을 가져왔습니다.${r.skipped ? tf` 이미 있는 같은 세션 ${r.skipped}개는 건너뛰었습니다.` : ''}${r.credCount ? tf` 계정 세트 ${r.credCount}개도 암호화해서 저장했습니다.` : ''}`, 'ok');
        }
      } catch (e) { toast(e.message, 'error'); }
    });
    $('#session-tree').addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); this.selectAllVisible(); return; }
      if (e.key === 'Escape') { this.setSelection(this.selectedId ? [this.selectedId] : []); return; }
      const many = this.selectedServers();
      if (many.length > 1) {
        if (e.key === 'Delete') this.deleteServers(many);
        if (e.key === 'Enter') many.forEach((x) => Terminals.openServer(x, { forceNew: true }));
        return;
      }
      const s = App.server(this.selectedId);
      if (!s) return;
      if (e.key === 'Enter') Terminals.openServer(s);
      if (e.key === 'Delete') this.deleteServer(s);
      if (e.key === 'F2') this.editServer(s);
    });
    $('#session-tree').addEventListener('contextmenu', (e) => {
      if (e.target.closest('.srv, .grp-head')) return;
      e.preventDefault();
      ContextMenu.show(e.clientX, e.clientY, [
        { label: tx('세션 추가'), action: () => this.addServer() },
        { label: tx('그룹 추가'), action: () => this.addGroup() },
      ]);
    });
    // 그룹을 빈 곳에 떨어뜨리면 맨 위 단계로
    $('#session-tree').addEventListener('dragover', (e) => { if (this.dragGroupId && !e.target.closest('.grp-head')) e.preventDefault(); });
    $('#session-tree').addEventListener('drop', async (e) => {
      if (!this.dragGroupId || e.target.closest('.grp-head')) return;
      e.preventDefault();
      const id = this.dragGroupId; this.dragGroupId = null;
      const g = Groups.byId(id);
      if (g && g.parentId) { try { App.setData(await window.api.store.moveGroup(id, '', null)); } catch (er) { toast(er.message, 'error'); } }
    });
    App.onData(() => this.render());
  },

  async addGroup(parentId = '') {
    const g = await Dialogs.newGroup(parentId);
    return g;
  },

  exportDialog() {
    const fmt = el('select', null, el('option', { value: 'csv', text: tx('CSV (엑셀에서 열 수 있음)') }), el('option', { value: 'json', text: tx('JSON (IndieTerm 백업)') }));
    const withPw = el('input', { type: 'checkbox' });
    const warn = el('div.errbox.hidden', { text: tx('비밀번호가 CSV 파일에 암호화되지 않은 글자 그대로 저장됩니다. 파일을 다른 사람과 공유하거나 메일로 보내지 마세요.') });
    const pwRow = el('label', null, withPw, tx(' 저장된 비밀번호도 함께 넣기'));
    withPw.addEventListener('change', () => warn.classList.toggle('hidden', !withPw.checked));
    fmt.addEventListener('change', () => {
      pwRow.classList.toggle('hidden', fmt.value !== 'csv');
      if (fmt.value !== 'csv') { withPw.checked = false; warn.classList.add('hidden'); }
    });
    Modal.open({
      title: tx('세션 내보내기'),
      width: 460,
      body: el('div', null,
        el('div.form', null, field(tx('형식'), fmt), field('', pwRow, tx('기본으로는 비밀번호를 넣지 않습니다. 사용자명은 들어갑니다.'))),
        el('div', { style: { height: '8px' } }), warn),
      buttons: [
        { label: tx('취소') },
        { label: tx('내보내기'), primary: true, action: async () => {
          if (withPw.checked && !(await Dialogs.confirm(tx('비밀번호 포함'), tx('비밀번호를 평문으로 CSV에 저장합니다. 계속할까요?'), { okLabel: tx('평문으로 저장'), danger: true }))) return false;
          const f = await window.api.store.exportSessions({ format: fmt.value, includePasswords: withPw.checked });
          if (f) toast(tf`세션을 내보냈습니다${withPw.checked ? tx(' (비밀번호 포함)') : tx(' (비밀번호 제외)')}: ${f}`, 'ok');
          return true;
        } },
      ],
    });
  },

  async addServer(groupId, defaults = {}) {
    const s = await Dialogs.server(null, { groupId: groupId || '', ...defaults });
    if (s) { this.selectedId = s.id; this.selected = new Set([s.id]); this.render(); }
    return s;
  },

  async editServer(s) { await Dialogs.server(s); },

  async deleteServer(s) {
    if (!(await Dialogs.confirm(tx('서버 삭제'), tf`"${s.name}" 을(를) 목록에서 삭제할까요?`, { okLabel: tx('삭제'), danger: true }))) return;
    this.selected.delete(s.id);
    App.setData(await window.api.store.deleteServer(s.id));
  },

  // ---------- 여러 세션 고르기 ----------
  selectedServers() {
    return [...this.selected].map((id) => App.server(id)).filter(Boolean);
  },

  setSelection(ids, anchor) {
    this.selected = new Set(ids);
    if (anchor !== undefined) this.selectedId = anchor;
    this.paintSelection();
  },

  paintSelection() {
    // 지워진 세션은 고른 목록에서도 뺀다.
    for (const id of [...this.selected]) if (!App.server(id)) this.selected.delete(id);
    for (const row of $$('#session-tree .srv')) row.classList.toggle('selected', this.selected.has(row.dataset.id));
    const n = this.selected.size;
    if (n > 1) { setStatus(tf`세션 ${n}개 선택됨 · 오른쪽 클릭으로 한꺼번에 삭제·이동`); this.selStatus = true; }
    else if (this.selStatus) { this.selStatus = false; Terminals.updateStatusText(); }
  },

  visibleServerIds() {
    return $$('#session-tree .srv').map((r) => r.dataset.id);
  },

  selectAllVisible() {
    const ids = this.visibleServerIds();
    this.setSelection(ids, ids[0] || null);
  },

  // 클릭: 하나만 / Ctrl+클릭: 더하거나 빼기 / Shift+클릭: 범위
  clickServer(e, s) {
    const multi = e.ctrlKey || e.metaKey;
    if (e.shiftKey && this.selectedId) {
      const ids = this.visibleServerIds();
      const a = ids.indexOf(this.selectedId); const b = ids.indexOf(s.id);
      if (a >= 0 && b >= 0) {
        const range = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
        this.setSelection(multi ? [...this.selected, ...range] : range);
        return;
      }
    }
    if (multi) {
      const next = new Set(this.selected);
      if (next.has(s.id)) next.delete(s.id); else next.add(s.id);
      this.setSelection([...next], s.id);
      return;
    }
    this.setSelection([s.id], s.id);
  },

  async deleteServers(list) {
    if (!list.length) return;
    if (!(await Dialogs.confirm(tx('세션 여러 개 삭제'), tf`고른 세션 ${list.length}개를 목록에서 삭제할까요?\n되돌릴 수 없습니다.`, { okLabel: tf`${list.length}개 삭제`, danger: true }))) return;
    try {
      this.selected.clear();
      App.setData(await window.api.store.deleteServers(list.map((x) => x.id)));
      this.paintSelection();
      toast(tf`세션 ${list.length}개를 삭제했습니다.`, 'ok');
    } catch (er) { toast(er.message, 'error'); }
  },

  async moveServersTo(list, groupId) {
    try {
      App.setData(await window.api.store.moveServers(list.map((x) => x.id), groupId));
      const g = groupId ? Groups.byId(groupId) : null;
      toast(tf`세션 ${list.length}개를 "${g ? Groups.path(g.id) : tx('미분류')}"(으)로 옮겼습니다.`, 'ok');
    } catch (er) { toast(er.message, 'error'); }
  },

  async moveServersDialog(list) {
    const sel = el('select');
    Groups.fillSelect(sel, '', { emptyLabel: tx('(미분류)') });
    const ok = await Dialogs.custom(tx('다른 그룹으로 옮기기'), el('div.form', null, field(tx('옮길 그룹'), sel, tf`고른 세션 ${list.length}개를 이 그룹으로 옮깁니다.`)), tx('옮기기'));
    if (!ok) return;
    await this.moveServersTo(list, sel.value);
  },

  multiMenu(e, list) {
    e.preventDefault();
    ContextMenu.show(e.clientX, e.clientY, [
      { label: tf`고른 세션 ${list.length}개`, disabled: true },
      '-',
      { label: tx('모두 접속'), shortcut: 'Enter', action: () => list.forEach((x) => Terminals.openServer(x, { forceNew: true })) },
      { label: tx('다른 그룹으로 옮기기…'), action: () => this.moveServersDialog(list) },
      { label: tx('계정 세트 한 번에 지정…'), action: () => this.bulkCredential(null, list, true) },
      '-',
      { label: tf`${list.length}개 삭제`, shortcut: 'Del', action: () => this.deleteServers(list) },
    ]);
  },

  async duplicateServer(s) {
    const copy = { ...s, id: undefined, name: tf`${s.name} (복사)` };
    const r = await window.api.store.saveServer(copy);
    App.setData(r.snapshot);
  },

  serverMenu(e, s) {
    e.preventDefault();
    if (this.selected.size > 1 && this.selected.has(s.id)) { this.multiMenu(e, this.selectedServers()); return; }
    this.setSelection([s.id], s.id);
    ContextMenu.show(e.clientX, e.clientY, [
      { label: tx('접속'), shortcut: 'Enter', action: () => Terminals.openServer(s) },
      { label: tx('새 탭에서 한 번 더 접속'), action: () => Terminals.openServer(s, { forceNew: true }) },
      ['ssh', 'telnet', 'ftp', 'ftps', 'rdp', 'http', 'https'].includes(s.protocol) ? { label: tx('계정 세트 골라서 접속…'), action: () => this.connectWithSet(s) } : null,
      '-',
      { label: tx('편집'), shortcut: 'F2', action: () => this.editServer(s) },
      { label: tx('복제'), action: () => this.duplicateServer(s) },
      isWebProto(s.protocol) ? { label: tx('기본 웹 브라우저로 열기'), action: () => window.api.openExternal(serverUrl(s)).catch((er) => toast(er.message, 'error')) } : null,
      s.protocol !== 'serial' ? { label: tx('포트 스캔'), action: () => Tools.portScan(s.host) } : null,
      s.protocol !== 'serial' ? { label: tx('Ping 모니터'), action: () => Tools.pingMonitor([s.host]) } : null,
      { label: tx('주소 복사'), action: () => window.api.clip.write(isWebProto(s.protocol) ? serverUrl(s) : s.host) },
      '-',
      { label: tx('삭제'), shortcut: 'Del', action: () => this.deleteServer(s) },
    ]);
  },

  async connectWithSet(s) {
    const pick = await Dialogs.pickCredential(tf`${s.name}: 계정 세트 골라서 접속`, s.credentialId, { serverId: s.id });
    if (!pick) return;
    Terminals.openServer(App.server(s.id) || s, { forceNew: true, credentialId: pick.id });
  },

  groupMenu(e, g) {
    e.preventDefault();
    const gid = g ? g.id : '';
    const all = () => (g ? this.serversUnder(g.id) : this.serversOf(''));
    const items = [
      { label: tx('이 그룹에 세션 추가'), action: () => this.addServer(gid) },
      g ? { label: tx('하위 그룹 추가'), action: () => this.addGroup(g.id) } : null,
      { label: g && Groups.children(g.id).length ? tx('그룹과 하위 그룹의 모든 서버 접속') : tx('그룹의 모든 서버 접속'), action: () => all().forEach((s) => Terminals.openServer(s, { forceNew: true })) },
      { label: tx('이 그룹 서버 Ping 모니터'), action: () => { const hosts = [...new Set(all().filter((s) => !['serial', 'local'].includes(s.protocol) && s.host).map((s) => s.host))]; if (hosts.length) Tools.pingMonitor(hosts); else toast(tx('Ping 할 서버가 없습니다.')); } },
      { label: tx('이 그룹 세션에 계정 세트 한 번에 지정…'), action: () => this.bulkCredential(g, all()) },
    ];
    if (g) {
      const sibs = Groups.children(g.parentId);
      const i = sibs.findIndex((x) => x.id === g.id);
      items.push('-',
        { label: tx('이름 바꾸기'), action: async () => {
          const name = await Dialogs.prompt(tx('그룹 이름 바꾸기'), tx('그룹 이름'), g.name);
          if (name) { try { App.setData(await window.api.store.saveGroup({ id: g.id, name })); } catch (er) { toast(er.message, 'error'); } }
        } },
        { label: tx('다른 그룹 안으로 옮기기…'), action: () => this.moveGroupInto(g) },
        g.parentId ? { label: tx('맨 위 단계로 꺼내기'), action: async () => App.setData(await window.api.store.moveGroup(g.id, '', null)) } : null,
        { label: tx('위로 이동'), disabled: i <= 0, action: () => this.moveGroup(g, -1) },
        { label: tx('아래로 이동'), disabled: i >= sibs.length - 1, action: () => this.moveGroup(g, 1) },
        { label: tx('그룹 삭제'), action: () => this.deleteGroup(g) });
    }
    ContextMenu.show(e.clientX, e.clientY, items);
  },

  // 그룹을 지우면 하위 그룹과 그 안의 세션도 모두 지운다. 지우기 전에 몇 개가 함께 지워지는지 보여 준다.
  async deleteGroup(g) {
    let n = { groups: 0, servers: 0 };
    try { n = await window.api.store.groupDeleteCount(g.id); } catch { /* 개수를 못 세도 확인은 받는다 */ }
    const msg = n.groups || n.servers
      ? tf`"${g.name}" 그룹을 삭제할까요?\n\n안에 있는 하위 그룹 ${n.groups}개와 세션 ${n.servers}개도 함께 삭제됩니다. 되돌릴 수 없습니다.`
      : tf`"${g.name}" 그룹을 삭제할까요? 비어 있는 그룹입니다.`;
    const ok = await Dialogs.confirm(tx('그룹 삭제'), msg, { okLabel: n.servers ? tf`세션 ${n.servers}개와 함께 삭제` : tx('삭제'), danger: true });
    if (!ok) return;
    try {
      App.setData(await window.api.store.deleteGroup(g.id));
      if (n.groups || n.servers) toast(tf`"${g.name}" 그룹과 하위 그룹 ${n.groups}개, 세션 ${n.servers}개를 삭제했습니다.`, 'ok');
    } catch (er) { toast(er.message, 'error'); }
  },

  async moveGroupInto(g) {
    const sel = el('select');
    Groups.fillSelect(sel, g.parentId || '', { emptyLabel: tx('(맨 위 단계)'), excludeId: g.id });
    const ok = await Dialogs.custom(tx('그룹 옮기기'), el('div.form', null, field(tx('옮길 곳'), sel, tf`"${g.name}" 그룹을 고른 그룹 안으로 옮깁니다. 하위 그룹과 서버도 함께 옮겨집니다.`)), tx('옮기기'));
    if (!ok) return;
    try { App.setData(await window.api.store.moveGroup(g.id, sel.value, null)); } catch (er) { toast(er.message, 'error'); }
  },

  async bulkCredential(g, servers, picked = false) {
    const targets = servers.filter((s) => ['ssh', 'telnet', 'ftp', 'ftps', 'rdp', 'http', 'https'].includes(s.protocol));
    if (!targets.length) { toast(tx('계정 세트를 쓸 세션이 없습니다.')); return; }
    const sel = el('select');
    Dialogs.credentialOptions(sel, '', tx('— 계정 세트 지정 해제 (접속할 때 묻기) —'));
    const manage = el('button', { text: tx('관리…'), on: { click: async () => { await Dialogs.credentials(); Dialogs.credentialOptions(sel, sel.value, tx('— 계정 세트 지정 해제 (접속할 때 묻기) —')); } } });
    const name = g ? Groups.path(g.id) : tx('미분류');
    const what = picked ? tf`고른 세션 ${targets.length}개에 이 계정 세트를 지정합니다. 시리얼·로컬 셸 세션은 빠집니다.`
      : tf`"${name}"${g && Groups.children(g.id).length ? tx('와 하위 그룹') : ''}의 세션 ${targets.length}개에 이 계정 세트를 지정합니다. 시리얼·로컬 셸 세션은 빠집니다.`;
    const ok = await Dialogs.custom(tx('계정 세트 한 번에 지정'), el('div.form', null,
      field(tx('계정 세트'), el('div.row', null, sel, manage), what)), tx('지정'));
    if (!ok) return;
    try {
      const r = await window.api.store.setCredentialFor(targets.map((s) => s.id), sel.value);
      App.setData(r.snapshot);
      toast(tf`세션 ${r.count}개에 ${sel.value ? tx('계정 세트를 지정했습니다') : tx('계정 세트 지정을 풀었습니다')}.`, 'ok');
    } catch (er) { toast(er.message, 'error'); }
  },

  async moveGroup(g, dir) {
    const sibs = Groups.children(g.parentId);
    const i = sibs.findIndex((x) => x.id === g.id);
    const other = sibs[i + dir];
    if (!other) return;
    const ids = App.data.groups.map((x) => x.id);
    const a = ids.indexOf(g.id); const b = ids.indexOf(other.id);
    [ids[a], ids[b]] = [ids[b], ids[a]];
    App.setData(await window.api.store.reorderGroups(ids));
  },

  serversOf(groupId) {
    return App.data.servers.filter((s) => (s.groupId || '') === groupId && this.matches(s));
  },

  serversUnder(groupId) {
    const ids = new Set(Groups.subtree(groupId));
    return App.data.servers.filter((s) => ids.has(s.groupId || '') && this.matches(s));
  },

  matches(s) {
    if (!this.filter) return true;
    const cred = s.credentialId ? App.cred(s.credentialId) : null;
    return [s.name, s.host, s.username, s.note, cred && cred.name, cred && cred.username].some((v) => String(v || '').toLowerCase().includes(this.filter));
  },

  render() {
    const tree = $('#session-tree');
    const scroll = tree.scrollTop;
    tree.innerHTML = '';
    const liveIds = new Set(Terminals.list().filter((t) => t.status === 'connected').map((t) => t.serverId));
    const known = new Set(App.data.groups.map((g) => g.id));
    // 상위 그룹이 사라진 그룹이나 서버는 맨 위/미분류로 보여 준다.
    const countCache = new Map();
    const countUnder = (gid) => {
      if (countCache.has(gid)) return countCache.get(gid);
      const n = this.serversUnder(gid).length;
      countCache.set(gid, n);
      return n;
    };
    const renderServer = (s, g) => {
      const cred = s.credentialId ? App.cred(s.credentialId) : null;
      const row = el('div.srv', {
        draggable: 'true',
        dataset: { id: s.id },
        title: `${protoLabel(s.protocol)} ${s.protocol === 'serial' ? `${s.host} ${(s.options && s.options.baudRate) || 9600}bps` : `${s.username ? s.username + '@' : ''}${s.host}:${s.port}`}${cred ? tf`\n계정 세트: ${cred.name}` : ''}${s.note ? '\n' + s.note : ''}`,
        on: {
          click: (e) => this.clickServer(e, s),
          dblclick: () => Terminals.openServer(s),
          contextmenu: (e) => this.serverMenu(e, s),
          dragstart: (e) => {
            this.dragServerId = s.id;
            // 고른 세션 여러 개 중 하나를 끌면 고른 것 전부를 옮긴다.
            this.dragServerIds = this.selected.size > 1 && this.selected.has(s.id) ? [...this.selected] : null;
            e.dataTransfer.setData('text/x-indieterm-server', s.id); e.dataTransfer.effectAllowed = 'move';
          },
          dragend: () => { this.dragServerId = null; this.dragServerIds = null; },
          dragover: (e) => { if (this.dragServerId && this.dragServerId !== s.id) { e.preventDefault(); e.stopPropagation(); row.classList.add('drop-before'); } },
          dragleave: () => row.classList.remove('drop-before'),
          drop: async (e) => {
            row.classList.remove('drop-before');
            if (!this.dragServerId || this.dragServerId === s.id) return;
            e.preventDefault(); e.stopPropagation();
            if (this.dragServerIds) { await this.moveServersTo(this.dragServerIds.map((id) => App.server(id)).filter(Boolean), g ? g.id : ''); return; }
            App.setData(await window.api.store.moveServer(this.dragServerId, g ? g.id : '', s.id));
          },
        },
      },
      el(`span.proto.p-${s.protocol}`, { text: (PROTOS[s.protocol] || PROTOS.ssh).short }),
      el('span.name', { text: s.name }),
      el('span.host', { text: s.protocol === 'serial' ? `${s.host} ${(s.options && s.options.baudRate) || 9600}` : s.host }),
      cred ? el('span.credmark', { text: '🔑', title: tf`계정 세트: ${cred.name}` }) : null,
      liveIds.has(s.id) ? el('span.live', { title: tx('접속 중') }) : null);
      if (this.selected.has(s.id)) row.classList.add('selected');
      return row;
    };
    const renderGroup = (g, depth, seen) => {
      const servers = this.serversOf(g.id);
      const total = countUnder(g.id);
      if (this.filter && !total) return null;
      const collapsed = !!g.collapsed && !this.filter;
      const box = el('div.grp');
      box.style.setProperty('--depth', depth);
      if (collapsed) box.classList.add('collapsed');
      const head = el('div.grp-head', {
        draggable: 'true',
        title: Groups.path(g.id),
        on: {
          click: async () => { App.setData(await window.api.store.saveGroup({ id: g.id, name: g.name, collapsed: !g.collapsed })); },
          contextmenu: (e) => this.groupMenu(e, g),
          dragstart: (e) => { if (e.target !== head) return; this.dragGroupId = g.id; e.dataTransfer.setData('text/x-indieterm-group', g.id); e.dataTransfer.effectAllowed = 'move'; e.stopPropagation(); },
          dragend: () => { this.dragGroupId = null; },
          dragover: (e) => {
            if (this.dragServerId || (this.dragGroupId && this.dragGroupId !== g.id && !Groups.subtree(this.dragGroupId).includes(g.id))) {
              e.preventDefault(); e.stopPropagation(); head.classList.add('drop-target');
            }
          },
          dragleave: () => head.classList.remove('drop-target'),
          drop: async (e) => {
            head.classList.remove('drop-target');
            e.preventDefault(); e.stopPropagation();
            try {
              if (this.dragServerIds) await this.moveServersTo(this.dragServerIds.map((id) => App.server(id)).filter(Boolean), g.id);
              else if (this.dragServerId) App.setData(await window.api.store.moveServer(this.dragServerId, g.id, null));
              else if (this.dragGroupId && this.dragGroupId !== g.id) {
                const id = this.dragGroupId; this.dragGroupId = null;
                App.setData(await window.api.store.moveGroup(id, g.id, null));
                toast(tf`"${Groups.byId(id)?.name}" 그룹을 "${g.name}" 안으로 옮겼습니다.`, 'ok');
              }
            } catch (er) { toast(er.message, 'error'); }
          },
        },
      }, el('span.caret', { text: collapsed ? '▶' : '▼' }), el('span.gname', { text: `📁 ${g.name}` }), el('span.count', { text: String(total) }));
      head.style.paddingLeft = `${6 + depth * 14}px`;
      const items = el('div.grp-items');
      for (const c of Groups.children(g.id)) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        const sub = renderGroup(c, depth + 1, seen);
        if (sub) items.append(sub);
      }
      for (const s of servers) {
        const row = renderServer(s, g);
        row.style.paddingLeft = `${22 + depth * 14}px`;
        items.append(row);
      }
      box.append(head, items);
      return box;
    };
    const seen = new Set();
    const roots = App.data.groups.filter((g) => !g.parentId || !known.has(g.parentId) || g.parentId === g.id);
    for (const g of roots) {
      seen.add(g.id);
      const node = renderGroup(g, 0, seen);
      if (node) tree.append(node);
    }
    // 미분류
    const loose = App.data.servers.filter((s) => (!s.groupId || !known.has(s.groupId)) && this.matches(s));
    if (loose.length || !App.data.groups.length) {
      if (!(this.filter && !loose.length)) {
        const box = el('div.grp');
        const head = el('div.grp-head', {
          on: {
            contextmenu: (e) => this.groupMenu(e, null),
            dragover: (e) => { if (this.dragServerId) { e.preventDefault(); head.classList.add('drop-target'); } },
            dragleave: () => head.classList.remove('drop-target'),
            drop: async (e) => {
              head.classList.remove('drop-target');
              if (!this.dragServerId) return;
              e.preventDefault(); e.stopPropagation();
              if (this.dragServerIds) { await this.moveServersTo(this.dragServerIds.map((id) => App.server(id)).filter(Boolean), ''); return; }
              App.setData(await window.api.store.moveServer(this.dragServerId, '', null));
            },
          },
        }, el('span.caret', { text: '▼' }), el('span.gname', { text: tx('📁 미분류') }), el('span.count', { text: String(loose.length) }));
        const items = el('div.grp-items');
        for (const s of loose) items.append(renderServer(s, null));
        box.append(head, items);
        tree.append(box);
      }
    }
    if (!App.data.servers.length && !App.data.groups.length) {
      tree.append(el('div.empty-note', { html: tx('저장된 세션이 없습니다.<br>＋세션 버튼으로 추가하세요.') }));
    }
    tree.scrollTop = scroll;
    if (this.selected.size) this.paintSelection();
  },
};
