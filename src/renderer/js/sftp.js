'use strict';
/* global el, $, $$, App, Dialogs, Modal, ContextMenu, Terminals, toast, formatBytes, formatDate */

function rjoin(dir, name) { return dir === '/' ? `/${name}` : `${dir.replace(/\/+$/, '')}/${name}`; }
function rdirname(p) {
  const s = p.replace(/\/+$/, '');
  const i = s.lastIndexOf('/');
  return i <= 0 ? '/' : s.slice(0, i);
}
function lbasename(p) { return String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop(); }
function shQuote(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

const Sftp = {
  tab: null,
  entries: [],
  selected: new Set(),
  anchor: -1,
  loading: false,

  init() {
    for (const b of $$('.side-tabs button')) {
      b.addEventListener('click', () => this.switchSide(b.dataset.side));
    }
    $('#sftp-up').addEventListener('click', () => this.tab && this.load(rdirname(this.tab.cwd)));
    $('#sftp-home').addEventListener('click', () => this.goHome());
    $('#sftp-refresh').addEventListener('click', () => this.refresh());
    $('#sftp-mkdir').addEventListener('click', () => this.mkdir());
    $('#sftp-upload').addEventListener('click', (e) => {
      ContextMenu.show(e.clientX, e.clientY, [
        { label: tx('파일 업로드…'), action: () => this.uploadPick(false) },
        { label: tx('폴더 업로드…'), action: () => this.uploadPick(true) },
        { label: tx('복사한 파일 붙여넣기'), shortcut: 'Ctrl+V', action: () => this.pasteFiles() },
        '-',
        { label: tx('끌어 놓기 창 열기'), action: () => this.openDropWindow() },
      ]);
    });
    $('#sftp-download').addEventListener('click', () => this.download(false));
    $('#sftp-path').addEventListener('keydown', (e) => { if (e.key === 'Enter' && this.tab) this.load(e.target.value.trim() || '/'); });

    const list = $('#sftp-list');
    list.addEventListener('keydown', (e) => this.onKey(e));
    list.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.fe')) return;
      e.preventDefault();
      this.selected.clear(); this.paintSelection();
      this.menu(e, null);
    });
    list.addEventListener('mousedown', (e) => { if (!e.target.closest('.fe')) { this.selected.clear(); this.paintSelection(); } });
    // 두 번 누르기: 폴더는 열고, 파일은 다운로드 폴더로 받는다.
    // (1.5.1까지는 누를 때마다 목록을 새로 그려서 두 번째 클릭이 다른 줄에 떨어져 폴더가 안 열렸다)
    list.addEventListener('dblclick', (e) => {
      const row = e.target.closest('.fe');
      if (!row || !this.tab) return;
      this.openEntry(row.dataset.name);
    });
    // 탐색기에서 파일을 끌어와 업로드
    list.addEventListener('dragover', (e) => {
      if (!this.tab || !e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      list.classList.add('dragover');
    });
    list.addEventListener('dragleave', (e) => { if (e.target === list) list.classList.remove('dragover'); });
    list.addEventListener('drop', (e) => {
      list.classList.remove('dragover');
      $$('.fe.drop-target', list).forEach((x) => x.classList.remove('drop-target'));
      if (!this.tab || !e.dataTransfer.files.length) return;
      e.preventDefault();
      const target = e.target.closest('.fe.dir');
      const dir = target ? rjoin(this.tab.cwd, target.dataset.name) : this.tab.cwd;
      const paths = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean);
      if (!paths.length) { toast(tx('끌어온 파일의 경로를 읽을 수 없습니다.'), 'error'); return; }
      this.upload(paths, dir);
    });
    // 끌어 놓기 창에서 받은 파일 (관리자 권한일 때 탐색기에서 올리는 길)
    window.api.sftp.onDropFiles((paths) => {
      if (!this.tab) { toast(tx('파일 창에 열린 서버가 없습니다. SSH나 FTP 탭을 선택하세요.'), 'error'); return; }
      this.upload(paths, this.tab.cwd);
    });
    $('#sftp-hint-drop').addEventListener('click', () => this.openDropWindow());

    window.api.on('xfer:progress', (p) => this.onTransfer(p));
    window.api.on('toast', (t) => toast(t.text, t.kind));
  },

  switchSide(side) {
    for (const b of $$('.side-tabs button')) b.classList.toggle('active', b.dataset.side === side);
    $('#side-sessions').classList.toggle('active', side === 'sessions');
    $('#side-files').classList.toggle('active', side === 'files');
    $('#side-toolbox').classList.toggle('active', side === 'tools');
  },

  show() { this.switchSide('files'); },

  isUsable(t) { return t && isFileProto(t.protocol) && t.status === 'connected'; },

  onActiveChanged(t) {
    if (this.isUsable(t)) {
      if (this.tab !== t) {
        this.tab = t;
        this.entries = [];
        this.selected.clear();
        this.renderShell();
        if (t.cwd) this.load(t.cwd); else this.goHome();
      }
    } else {
      this.tab = null;
      this.renderShell();
    }
  },

  onTabClosed(t) {
    if (this.tab === t) { this.tab = null; this.renderShell(); }
  },

  renderShell() {
    const has = !!this.tab;
    $('#sftp-empty').classList.toggle('hidden', has);
    $('#sftp-view').classList.toggle('hidden', !has);
    if (has) $('#sftp-title').textContent = `${this.tab.title} · ${this.tab.username ? this.tab.username + '@' : ''}${this.tab.host}`;
    this.hint();
    this.sendTarget();
  },

  sendTarget() {
    const t = this.tab;
    window.api.sftp.setTarget(t && t.cwd ? { label: t.title, dir: t.cwd } : null);
  },

  hint() {
    const info = App.info || {};
    $('#sftp-hint-text').textContent = info.platform === 'win32' && info.isAdmin
      ? tx('탐색기에서 끌어 넣기는 관리자 권한 때문에 Windows가 막습니다. 탐색기에서 복사(Ctrl+C)한 뒤 여기서 Ctrl+V 하거나 끌어 놓기 창을 쓰세요.')
      : tx('탐색기 파일은 끌어 넣거나, 복사(Ctrl+C)한 뒤 여기서 Ctrl+V로 올릴 수 있습니다.');
  },

  openDropWindow() {
    window.api.sftp.openDropWindow().catch((e) => toast(e.message, 'error'));
  },

  async goHome() {
    if (!this.tab) return;
    const t = this.tab;
    try {
      const home = await window.api.sftp.home(t.id);
      if (this.tab === t) this.load(home);
    } catch (e) {
      this.showError(e.message);
    }
  },

  refresh() { if (this.tab) this.load(this.tab.cwd || '.'); },

  showError(msg) {
    const list = $('#sftp-list');
    list.innerHTML = '';
    list.append(el('div.sftp-loading', { text: tf`오류: ${msg}` }));
  },

  async load(dir) {
    const t = this.tab;
    if (!t) return;
    const list = $('#sftp-list');
    if (!this.entries.length) { list.innerHTML = ''; list.append(el('div.sftp-loading', { text: tx('불러오는 중…') })); }
    try {
      const real = await window.api.sftp.realpath(t.id, dir);
      const entries = await window.api.sftp.list(t.id, real);
      if (this.tab !== t) return;
      if (t.cwd !== real) { this.selected.clear(); this.anchor = -1; }
      t.cwd = real;
      this.entries = entries;
      $('#sftp-path').value = real;
      this.renderList();
      this.sendTarget();
    } catch (e) {
      if (this.tab === t) { toast(tf`폴더를 열 수 없습니다: ${e.message}`, 'error'); if (!this.entries.length) this.showError(e.message); }
    }
  },

  renderList() {
    const list = $('#sftp-list');
    const scroll = list.scrollTop;
    list.innerHTML = '';
    if (this.tab && this.tab.cwd !== '/') {
      list.append(el('div.fe.dir.up', { dataset: { name: '..' }, title: tx('상위 폴더') },
        el('span.ic', { text: '📁' }), el('span.nm', { text: '..' }), el('span.sz', { text: '' })));
    }
    this.entries.forEach((f, i) => {
      const row = el(`div.fe${f.isDir ? '.dir' : ''}`, {
        draggable: 'true',
        dataset: { name: f.name },
        title: `${f.name}\n${f.isDir ? tx('폴더') : formatBytes(f.size)} · ${formatDate(f.mtime)}${f.perm ? ' · ' + f.perm : ''}`,
        on: {
          mousedown: (e) => { if (e.button === 0 || !this.selected.has(f.name)) this.clickSelect(e, i); },
          contextmenu: (e) => { e.preventDefault(); this.menu(e, f); },
          dragstart: (e) => {
            // 바탕화면/탐색기로 끌어내기: OS 드래그는 메인 프로세스가 시작한다.
            e.preventDefault();
            if (!this.selected.has(f.name)) { this.selected = new Set([f.name]); this.paintSelection(); }
            const paths = [...this.selected].map((n) => rjoin(this.tab.cwd, n));
            window.api.sftp.dragOut(this.tab.id, paths);
          },
          dragover: (e) => { if (f.isDir && e.dataTransfer.types.includes('Files')) row.classList.add('drop-target'); },
          dragleave: () => row.classList.remove('drop-target'),
        },
      },
      el('span.ic', { text: f.isDir ? '📁' : f.isLink ? '🔗' : '📄' }),
      el('span.nm', { text: f.name }),
      el('span.sz', { text: f.isDir ? '' : formatBytes(f.size) }));
      if (this.selected.has(f.name)) row.classList.add('selected');
      list.append(row);
    });
    if (!this.entries.length) list.append(el('div.sftp-loading', { text: tx('(빈 폴더)') }));
    list.scrollTop = scroll;
  },

  clickSelect(e, i) {
    const name = this.entries[i].name;
    if (e.shiftKey && this.anchor >= 0) {
      const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
      this.selected = new Set(this.entries.slice(a, b + 1).map((x) => x.name));
    } else if (e.ctrlKey) {
      if (this.selected.has(name)) this.selected.delete(name); else this.selected.add(name);
      this.anchor = i;
    } else {
      this.selected = new Set([name]);
      this.anchor = i;
    }
    this.paintSelection();
  },

  // 목록을 다시 그리지 않고 선택 표시만 바꾼다 (두 번 누르기가 끊기지 않게)
  paintSelection() {
    for (const row of $$('#sftp-list .fe')) row.classList.toggle('selected', this.selected.has(row.dataset.name));
    const first = [...this.selected][0];
    const row = first && $$('#sftp-list .fe').find((x) => x.dataset.name === first);
    if (row && this.selected.size === 1) row.scrollIntoView({ block: 'nearest' });
  },

  // 폴더면 열고, 파일이면 다운로드 폴더로 받는다. FTP 링크는 폴더인지 먼저 열어 본다.
  async openEntry(name) {
    if (!this.tab) return;
    if (name === '..') { this.load(rdirname(this.tab.cwd)); return; }
    const f = this.entries.find((x) => x.name === name);
    if (!f) return;
    const full = rjoin(this.tab.cwd, f.name);
    if (f.isDir) { this.load(full); return; }
    if (f.isLink) {
      const t = this.tab;
      try { await window.api.sftp.list(t.id, full); if (this.tab === t) this.load(full); return; } catch { /* 파일 링크 */ }
    }
    this.downloadNames([f.name], true);
  },

  selectedPaths() {
    return [...this.selected].map((n) => rjoin(this.tab.cwd, n));
  },

  onKey(e) {
    if (!this.tab) return;
    if (e.key === 'Delete') this.remove();
    else if (e.key === 'F2') { const n = [...this.selected][0]; if (n) this.rename(n); }
    else if (e.key === 'Backspace') this.load(rdirname(this.tab.cwd));
    else if (e.key === 'F5') this.refresh();
    else if (e.ctrlKey && e.key.toLowerCase() === 'a') { e.preventDefault(); this.selected = new Set(this.entries.map((x) => x.name)); this.paintSelection(); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'v') { e.preventDefault(); this.pasteFiles(); }
    else if (e.key === 'Enter') {
      const n = [...this.selected][0];
      if (n) this.openEntry(n);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) && this.entries.length) {
      e.preventDefault();
      const cur = this.entries.findIndex((x) => this.selected.has(x.name));
      const last = this.entries.length - 1;
      let i = e.key === 'Home' ? 0 : e.key === 'End' ? last
        : cur < 0 ? 0 : Math.max(0, Math.min(last, cur + (e.key === 'ArrowDown' ? 1 : -1)));
      if (e.shiftKey && this.anchor >= 0) {
        const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
        this.selected = new Set(this.entries.slice(a, b + 1).map((x) => x.name));
      } else { this.selected = new Set([this.entries[i].name]); this.anchor = i; }
      this.paintSelection();
    }
  },

  menu(e, f) {
    const has = this.selected.size > 0;
    ContextMenu.show(e.clientX, e.clientY, [
      f && f.isDir ? { label: tx('열기'), shortcut: 'Enter', action: () => this.openEntry(f.name) } : null,
      { label: tx('다운로드… (폴더 선택)'), disabled: !has, action: () => this.download(false) },
      { label: tx('다운로드 폴더로 받기'), disabled: !has, action: () => this.download(true) },
      { label: tx('여기에 파일 업로드…'), action: () => this.uploadPick(false) },
      { label: tx('여기에 폴더 업로드…'), action: () => this.uploadPick(true) },
      { label: tx('복사한 파일 붙여넣기'), shortcut: 'Ctrl+V', action: () => this.pasteFiles(f && f.isDir ? rjoin(this.tab.cwd, f.name) : null) },
      { label: tx('끌어 놓기 창 열기'), action: () => this.openDropWindow() },
      '-',
      { label: tx('이름 바꾸기'), shortcut: 'F2', disabled: this.selected.size !== 1, action: () => this.rename([...this.selected][0]) },
      { label: tx('삭제'), shortcut: 'Del', disabled: !has, action: () => this.remove() },
      { label: tx('새 폴더'), action: () => this.mkdir() },
      '-',
      { label: tx('경로 복사'), action: () => window.api.clip.write(f ? rjoin(this.tab.cwd, f.name) : this.tab.cwd) },
      { label: tx('터미널에서 이 폴더로 이동 (cd)'), disabled: this.tab.protocol !== 'ssh', action: () => {
        const dir = f && f.isDir ? rjoin(this.tab.cwd, f.name) : this.tab.cwd;
        window.api.conn.write(this.tab.id, `cd ${shQuote(dir)}\r`);
        this.tab.term.focus();
      } },
      { label: tx('새로고침'), shortcut: 'F5', action: () => this.refresh() },
    ]);
  },

  async mkdir() {
    if (!this.tab) return;
    const name = await Dialogs.prompt(tx('새 폴더'), tx('폴더 이름'));
    if (!name) return;
    if (/[/]/.test(name) || name === '.' || name === '..') { toast(tx('이름에 / 는 쓸 수 없습니다.'), 'error'); return; }
    if (this.entries.some((x) => x.name === name)) { toast(tf`같은 이름이 이미 있습니다: ${name}`, 'error'); return; }
    try { await window.api.sftp.mkdir(this.tab.id, rjoin(this.tab.cwd, name)); this.refresh(); }
    catch (e) { toast(tf`폴더를 만들 수 없습니다: ${e.message}`, 'error'); }
  },

  async rename(name) {
    const nn = await Dialogs.prompt(tx('이름 바꾸기'), tx('새 이름'), name);
    if (!nn || nn === name) return;
    if (/[/]/.test(nn) || nn === '.' || nn === '..') { toast(tx('이름에 / 는 쓸 수 없습니다.'), 'error'); return; }
    if (this.entries.some((x) => x.name === nn)) { toast(tf`같은 이름이 이미 있습니다: ${nn}`, 'error'); return; }
    try { await window.api.sftp.rename(this.tab.id, rjoin(this.tab.cwd, name), rjoin(this.tab.cwd, nn)); this.selected = new Set([nn]); this.anchor = -1; this.refresh(); }
    catch (e) { toast(tf`이름을 바꿀 수 없습니다: ${e.message}`, 'error'); }
  },

  async remove() {
    const names = [...this.selected];
    if (!names.length) return;
    const ok = await Dialogs.confirm(tx('삭제'), tf`${names.length === 1 ? `"${names[0]}"` : tf`${names.length}개 항목`}을(를) 서버에서 삭제할까요?\n폴더는 안의 내용까지 모두 삭제되며 되돌릴 수 없습니다.`, { okLabel: tx('삭제'), danger: true });
    if (!ok) return;
    try { await window.api.sftp.remove(this.tab.id, names.map((n) => rjoin(this.tab.cwd, n))); this.selected.clear(); this.refresh(); toast(tx('삭제했습니다.'), 'ok'); }
    catch (e) { toast(tf`삭제 실패: ${e.message}`, 'error'); this.refresh(); }
  },

  // 같은 이름이 있으면 덮어쓸지 묻는다. 'all' | 'skip' | null(취소)
  askOverwrite(conflicts, where) {
    return new Promise((resolve) => {
      const shown = conflicts.slice(0, 8).join('\n') + (conflicts.length > 8 ? `\n… (+${conflicts.length - 8})` : '');
      let v = null;
      Modal.open({
        title: tx('같은 이름이 있습니다'), width: 440,
        body: el('div', { style: { whiteSpace: 'pre-wrap', lineHeight: '1.5' } },
          el('div', { text: tf`${where}에 같은 이름이 ${conflicts.length}개 있습니다. 덮어쓸까요?` }),
          el('div.mono-list', { text: shown })),
        buttons: [
          { label: tx('취소') },
          { label: tx('같은 이름은 건너뛰기'), action: () => { v = 'skip'; return true; } },
          { label: tx('덮어쓰기'), danger: true, action: () => { v = 'all'; return true; } },
        ],
        onClose: () => resolve(v),
      });
    });
  },

  async upload(paths, dir) {
    const t = this.tab;
    if (!t || !paths || !paths.length) return;
    const target = dir || t.cwd;
    let list = paths;
    try {
      const existing = target === t.cwd ? this.entries : await window.api.sftp.list(t.id, target);
      const names = new Set(existing.map((x) => x.name));
      const conflicts = list.map(lbasename).filter((n) => names.has(n));
      if (conflicts.length) {
        if (!document.hasFocus()) await window.api.focusWindow().catch(() => {});
        const how = await this.askOverwrite(conflicts, target);
        if (!how) return;
        if (how === 'skip') list = list.filter((x) => !names.has(lbasename(x)));
        if (!list.length) { toast(tx('올릴 새 파일이 없습니다.')); return; }
      }
    } catch { /* 목록을 못 읽으면 그냥 올린다 */ }
    try {
      await window.api.sftp.upload(t.id, list, target);
      if (this.tab === t) this.refresh();
    } catch (e) { toast(tf`업로드 실패: ${e.message}`, 'error'); }
  },

  async uploadPick(folders) {
    if (!this.tab) return;
    try {
      const paths = await window.api.sftp.pickLocal(folders);
      if (paths && paths.length) await this.upload(paths, this.tab && this.tab.cwd);
    } catch (e) { toast(tf`업로드 실패: ${e.message}`, 'error'); }
  },

  // 탐색기에서 복사(Ctrl+C)한 파일을 여기에 올린다
  async pasteFiles(dir) {
    if (!this.tab) return;
    let paths = [];
    try { paths = await window.api.sftp.clipFiles(); } catch { /* ignore */ }
    if (!paths.length) { toast(tx('클립보드에 복사한 파일이 없습니다. 탐색기에서 파일을 고르고 Ctrl+C 하세요.')); return; }
    this.upload(paths, dir || this.tab.cwd);
  },

  download(toDownloads) {
    const names = [...this.selected];
    if (!names.length) { toast(tx('다운로드할 항목을 고르세요.')); return; }
    this.downloadNames(names, toDownloads);
  },

  async downloadNames(names, toDownloads) {
    const t = this.tab;
    if (!t) return;
    try {
      const dir = toDownloads ? await window.api.fs.downloadsDir() : await window.api.fs.pickDir();
      if (!dir) return;
      let list = names;
      const conflicts = await window.api.fs.existing(dir, list);
      if (conflicts.length) {
        const how = await this.askOverwrite(conflicts, dir);
        if (!how) return;
        if (how === 'skip') list = list.filter((n) => !conflicts.includes(n));
        if (!list.length) { toast(tx('받을 새 파일이 없습니다.')); return; }
      }
      const r = await window.api.sftp.download(t.id, list.map((n) => rjoin(t.cwd, n)), dir);
      if (r) toast(tf`${r.files}개 파일을 받았습니다: ${r.dir}`, 'ok', 5000);
    } catch (e) { toast(tf`다운로드 실패: ${e.message}`, 'error'); }
  },

  // ---------- 상태 표시줄의 전송 진행 ----------
  xfers: new Map(),
  onTransfer(p) {
    let item = this.xfers.get(p.xferId);
    if (!item) {
      const bar = el('i');
      const lbl = el('span.lbl');
      const cancel = el('button', { text: tx('취소'), on: { click: () => window.api.sftp.cancel(p.xferId) } });
      const node = el('div.xfer', null, el('span', { text: p.direction === 'up' ? '⤒' : '⤓' }), lbl, el('span.bar', null, bar), cancel);
      item = { node, bar, lbl, cancel };
      this.xfers.set(p.xferId, item);
      $('#transfers').prepend(node);
    }
    const pct = p.total ? Math.floor((p.done / p.total) * 100) : (p.state === 'done' ? 100 : 0);
    item.bar.style.width = pct + '%';
    const files = p.fileCount > 1 ? ` (${p.filesDone || 0}/${p.fileCount})` : '';
    item.lbl.textContent = `${p.current || p.label}${files} ${pct}%`;
    if (p.state !== 'running') {
      item.node.classList.add(p.state);
      item.cancel.remove();
      item.lbl.textContent = `${p.label} ${p.state === 'done' ? tx('완료') : p.state === 'cancelled' ? tx('취소됨') : tx('실패')}`;
      setTimeout(() => { item.node.remove(); this.xfers.delete(p.xferId); }, p.state === 'done' ? 4000 : 8000);
    }
  },
};
