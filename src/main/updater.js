'use strict';
// GitHub 릴리스에서 새 버전을 확인하고, 설치 파일을 받아 확인(sha512)한 뒤 조용히 설치한다.
// 공개 저장소의 릴리스만 쓰므로 토큰이 필요 없다.
const { tx, tf } = require('../i18n');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app, net, dialog, shell } = require('electron');

function cmpVersion(a, b) {
  const pa = String(a).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1; }
  return 0;
}

// electron-builder 형식 latest.yml에서 필요한 값만 읽는다.
function parseLatestYml(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^(version|path|sha512|releaseDate|size):\s*['"]?([^'"]*)['"]?\s*$/);
    if (m) out[m[1]] = m[2].trim();
    const s = line.match(/^\s+size:\s*(\d+)/);
    if (s && !out.size) out.size = s[1];
  }
  return out;
}

class Updater {
  constructor({ repo, store, send, getWindow }) {
    this.repo = repo; // 'owner/name'
    this.store = store;
    this.send = send;
    this.getWindow = getWindow;
    this.busy = false;
    this.pending = null; // 받아 둔 설치 파일 (나중에 설치)
    this.apiBase = process.env.INDIETERM_UPDATE_API || 'https://api.github.com';
  }

  status(text, extra = {}) { this.send('update:status', { text, ...extra }); }

  async fetchJson(url) {
    const r = await net.fetch(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'IndieTerm-updater' } });
    if (r.status === 404) { const e = new Error(tx('이 저장소에 공개된 릴리스가 아직 없습니다.')); e.code = 'NO_RELEASE'; throw e; }
    if (r.status === 403 || r.status === 429) throw new Error(tx('GitHub 요청 한도에 걸렸습니다. 잠시 뒤 다시 확인하세요.'));
    if (!r.ok) throw new Error(tf`GitHub 응답 오류 ${r.status}`);
    return r.json();
  }

  async fetchText(url) {
    const r = await net.fetch(url, { headers: { 'User-Agent': 'IndieTerm-updater' } });
    if (!r.ok) throw new Error(tf`내려받기 오류 ${r.status}`);
    return r.text();
  }

  // 새 버전 정보. 없으면 null
  async latest() {
    const rel = await this.fetchJson(`${this.apiBase}/repos/${this.repo}/releases/latest`);
    const version = String(rel.tag_name || '').replace(/^v/i, '');
    const assets = rel.assets || [];
    const exe = assets.find((a) => /^IndieTerm-Setup-.*\.exe$/i.test(a.name));
    const yml = assets.find((a) => a.name === 'latest.yml');
    return { version, notes: String(rel.body || '').slice(0, 1500), page: rel.html_url, exe, yml };
  }

  // manual: 설정의 "업데이트 확인" 버튼에서 부른 경우 (결과를 항상 알려 줌)
  async check(manual = false) {
    if (this.busy) { if (manual) this.status(tx('업데이트를 이미 확인하고 있습니다.')); return { busy: true }; }
    this.busy = true;
    try {
      const cur = app.getVersion();
      if (manual) this.status(tx('새 버전을 확인하는 중...'));
      let info;
      try { info = await this.latest(); } catch (e) {
        if (manual) { this.status(''); return { ok: false, error: e.message }; }
        return { ok: false, error: e.message };
      }
      this.store.saveSettings({ updateLastCheck: Date.now() });
      if (!info.version || cmpVersion(info.version, cur) <= 0) {
        if (manual) this.status(tf`지금 쓰는 IndieTerm ${cur}이(가) 최신입니다.`);
        return { ok: true, latest: info.version, current: cur, newer: false };
      }
      if (!manual && this.store.data.settings.updateSkip === info.version) return { ok: true, newer: true, skipped: true };
      if (process.platform !== 'win32' || !info.exe) {
        this.status('');
        const r = await this.ask({
          message: tf`IndieTerm ${info.version}이(가) 나왔습니다 (지금 ${cur}).`,
          detail: tx('이 컴퓨터에서는 자동 설치를 할 수 없습니다. 릴리스 페이지에서 받아 설치하세요.'),
          buttons: [tx('릴리스 페이지 열기'), tx('닫기')],
        });
        if (r === 0 && info.page) shell.openExternal(info.page);
        return { ok: true, newer: true, latest: info.version };
      }
      this.status('');
      const r = await this.ask({
        message: tf`IndieTerm ${info.version}이(가) 나왔습니다 (지금 ${cur}).`,
        detail: (info.notes ? info.notes + '\n\n' : '') + tx('받아서 설치할까요? 설치하는 동안 IndieTerm이 잠시 닫혔다가 다시 열립니다.'),
        buttons: [tx('받아서 설치'), tx('나중에'), tx('이 버전 건너뛰기')],
      });
      if (r === 2) { this.store.saveSettings({ updateSkip: info.version }); return { ok: true, newer: true, skipped: true }; }
      if (r !== 0) return { ok: true, newer: true, later: true };
      const file = await this.download(info);
      await this.offerInstall(file, info.version);
      return { ok: true, newer: true, downloaded: true };
    } catch (e) {
      this.status('');
      if (manual) await this.ask({ type: 'error', message: tx('업데이트하지 못했습니다.'), detail: e.message, buttons: [tx('확인')] });
      return { ok: false, error: e.message };
    } finally {
      this.busy = false;
    }
  }

  async ask(opts) {
    const w = this.getWindow();
    const o = { type: 'info', title: 'IndieTerm', noLink: true, defaultId: 0, cancelId: opts.buttons.length - 1, ...opts };
    const r = w && !w.isDestroyed() ? await dialog.showMessageBox(w, o) : await dialog.showMessageBox(o);
    return r.response;
  }

  async download(info) {
    if (!info.yml) throw new Error(tx('릴리스에 latest.yml이 없어 받은 파일을 확인할 수 없습니다.'));
    const meta = parseLatestYml(await this.fetchText(info.yml.browser_download_url));
    if (!meta.sha512) throw new Error(tx('latest.yml에 sha512 값이 없습니다.'));
    const dir = path.join(app.getPath('temp'), 'IndieTerm-update');
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* 쓰는 중이면 둔다 */ } }
    const file = path.join(dir, info.exe.name.replace(/[^\w.-]/g, '_'));
    const res = await net.fetch(info.exe.browser_download_url, { headers: { 'User-Agent': 'IndieTerm-updater' } });
    if (!res.ok || !res.body) throw new Error(tf`내려받기 오류 ${res.status}`);
    const total = Number(res.headers.get('content-length')) || info.exe.size || 0;
    const hash = crypto.createHash('sha512');
    const out = fs.createWriteStream(file);
    let got = 0; let last = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      hash.update(buf);
      got += buf.length;
      if (!out.write(buf)) await new Promise((ok) => out.once('drain', ok));
      const now = Date.now();
      if (now - last > 300) {
        last = now;
        const pct = total ? Math.floor((got / total) * 100) : 0;
        this.status(total ? tf`IndieTerm ${info.version} 받는 중... ${pct}%` : tf`IndieTerm ${info.version} 받는 중... ${Math.round(got / 1048576)}MB`, { progress: pct });
      }
    }
    await new Promise((ok, bad) => out.end((e) => (e ? bad(e) : ok())));
    const digest = hash.digest('base64');
    if (digest !== meta.sha512) {
      try { fs.unlinkSync(file); } catch { /* 없음 */ }
      throw new Error(tx('받은 설치 파일이 릴리스 정보(sha512)와 다릅니다. 설치하지 않았습니다.'));
    }
    this.status(tf`IndieTerm ${info.version} 설치 파일을 받았습니다.`);
    return file;
  }

  async offerInstall(file, version) {
    const r = await this.ask({
      message: tf`IndieTerm ${version} 설치 준비가 됐습니다.`,
      detail: tx('지금 설치하면 IndieTerm이 닫히고, 설치가 끝나면 다시 열립니다. 열려 있는 접속은 끊어집니다.'),
      buttons: [tx('지금 설치'), tx('IndieTerm을 닫을 때 설치')],
    });
    if (r === 0) { this.runInstaller(file, true); app.quit(); return; }
    this.pending = file;
    this.status(tf`IndieTerm ${version}은(는) IndieTerm을 닫을 때 설치됩니다.`);
  }

  runInstaller(file, relaunch) {
    const args = ['/S', '/UPDATE'];
    if (relaunch) args.push('/RUN');
    const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => { /* 실행 못 하면 다음 확인 때 다시 받는다 */ });
    child.unref();
  }

  // 앱이 닫힐 때 받아 둔 설치 파일이 있으면 설치한다 (다시 열지는 않음).
  onQuit() {
    if (this.pending && fs.existsSync(this.pending)) { const f = this.pending; this.pending = null; this.runInstaller(f, false); }
  }
}

module.exports = { Updater, cmpVersion, parseLatestYml };
