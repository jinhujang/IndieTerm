'use strict';
const { tx, tf } = require('../i18n');
// FTP / FTPS 파일 작업. SFTP 탐색기와 같은 함수 모양으로 맞춘다.
const fs = require('fs');
const path = require('path');
const ftp = require('basic-ftp');

const posix = path.posix;

class FtpSession {
  constructor(cfg, log) {
    this.cfg = cfg; // { host, port, user, password, secure, ignoreCert }
    this.log = log || (() => {});
    this.client = null;
    this.queue = Promise.resolve();
    this.home = '/';
    this.closedByUser = false;
  }

  async connect() {
    if (this.client && !this.client.closed) return this.client;
    const c = new ftp.Client(30000);
    c.ftp.verbose = true;
    c.ftp.log = (msg) => {
      const line = String(msg).replace(/^> PASS .*/i, '> PASS ****');
      this.log(line);
    };
    const { host, port, user, password, secure, ignoreCert } = this.cfg;
    await c.access({
      host, port, user: user || 'anonymous', password: user ? (password || '') : 'anonymous@',
      secure: secure || false,
      secureOptions: { rejectUnauthorized: !ignoreCert, servername: host },
    });
    try { await c.sendIgnoringError('OPTS UTF8 ON'); } catch { /* 지원 안 함 */ }
    this.client = c;
    try { this.home = await c.pwd(); } catch { this.home = '/'; }
    return c;
  }

  // basic-ftp는 한 번에 한 작업만 가능하므로 순서대로 실행한다. 끊겼으면 한 번 다시 붙는다.
  run(fn) {
    const job = this.queue.then(async () => {
      const c = await this.connect();
      try {
        return await fn(c);
      } catch (e) {
        if (c.closed && !this.closedByUser) {
          const c2 = await this.connect();
          return fn(c2);
        }
        throw e;
      }
    });
    this.queue = job.catch(() => {});
    return job;
  }

  close() {
    this.closedByUser = true;
    try { if (this.client) this.client.close(); } catch { /* ignore */ }
  }

  abortCurrent() {
    // 진행 중 전송 중단: 연결을 닫고, 다음 작업에서 다시 접속한다.
    try { if (this.client) this.client.close(); } catch { /* ignore */ }
  }

  // ---------- 탐색기 작업 ----------
  realpath(dir) {
    if (!dir || dir === '.') return this.run(async () => this.home || '/');
    return Promise.resolve(posix.normalize(dir.startsWith('/') ? dir : posix.join(this.home || '/', dir)));
  }

  list(dir) {
    return this.run(async (c) => {
      const items = await c.list(dir);
      const out = items
        .filter((e) => e.name !== '.' && e.name !== '..')
        .map((e) => ({
          name: e.name,
          isDir: e.type === ftp.FileType.Directory,
          isLink: e.type === ftp.FileType.SymbolicLink,
          size: e.size || 0,
          mtime: e.modifiedAt ? e.modifiedAt.getTime() : (e.rawModifiedAt ? Date.parse(e.rawModifiedAt) || 0 : 0),
          mode: 0,
          perm: e.permissions ? permString(e) : '',
        }));
      out.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
      return out;
    });
  }

  mkdir(dir) { return this.run((c) => c.send('MKD ' + dir)); }
  rename(from, to) { return this.run((c) => c.rename(from, to)); }

  removeRecursive(target) {
    return this.run(async (c) => {
      const parent = posix.dirname(target);
      const name = posix.basename(target);
      let isDir = false;
      try {
        const items = await c.list(parent);
        const it = items.find((x) => x.name === name);
        isDir = !!(it && it.type === ftp.FileType.Directory);
      } catch { /* 목록 실패 시 파일로 처리 */ }
      if (isDir) await c.removeDir(target);
      else await c.remove(target);
    });
  }

  // ---------- 전송 ----------
  upload(localPaths, remoteDir, onProgress, token) {
    return this.run(async (c) => {
      const plan = { dirs: [], files: [], total: 0 };
      for (const lp of localPaths) walkLocal(lp, remoteDir, plan);
      const report = makeReporter(onProgress, { direction: 'up', total: plan.total, done: 0, fileCount: plan.files.length, filesDone: 0, current: '' });
      report({}, true);
      for (const d of plan.dirs) {
        if (token.cancelled) throw new Error(tx('취소됨'));
        try { await c.send('MKD ' + d); } catch { /* 이미 있음 */ }
      }
      let doneBefore = 0;
      let i = 0;
      for (const f of plan.files) {
        if (token.cancelled) throw new Error(tx('취소됨'));
        report({ current: posix.basename(f.remote) }, true);
        c.trackProgress((info) => {
          if (token.cancelled) this.abortCurrent();
          report({ done: doneBefore + info.bytes });
        });
        try {
          await c.uploadFrom(f.local, f.remote);
        } finally { c.trackProgress(); }
        doneBefore += f.size;
        i++;
        report({ done: doneBefore, filesDone: i }, true);
      }
      return { files: plan.files.length, bytes: plan.total };
    });
  }

  download(remotePaths, localDir, onProgress, token) {
    return this.run(async (c) => {
      const plan = { dirs: [], files: [], total: 0 };
      for (const rp of remotePaths) await walkRemote(c, rp, localDir, plan);
      const report = makeReporter(onProgress, { direction: 'down', total: plan.total, done: 0, fileCount: plan.files.length, filesDone: 0, current: '' });
      report({}, true);
      for (const d of plan.dirs) fs.mkdirSync(d, { recursive: true });
      let doneBefore = 0;
      let i = 0;
      for (const f of plan.files) {
        if (token.cancelled) throw new Error(tx('취소됨'));
        report({ current: path.basename(f.local) }, true);
        fs.mkdirSync(path.dirname(f.local), { recursive: true });
        c.trackProgress((info) => {
          if (token.cancelled) this.abortCurrent();
          report({ done: doneBefore + info.bytes });
        });
        try {
          await c.downloadTo(f.local, f.remote);
        } finally { c.trackProgress(); }
        doneBefore += f.size;
        i++;
        report({ done: doneBefore, filesDone: i }, true);
      }
      return { files: plan.files.length, bytes: plan.total, localPaths: remotePaths.map((r) => path.join(localDir, posix.basename(r))) };
    });
  }
}

function permString(e) {
  const p = e.permissions;
  const f = (x) => `${x & 4 ? 'r' : '-'}${x & 2 ? 'w' : '-'}${x & 1 ? 'x' : '-'}`;
  const t = e.type === ftp.FileType.Directory ? 'd' : e.type === ftp.FileType.SymbolicLink ? 'l' : '-';
  return t + f(p.user || 0) + f(p.group || 0) + f(p.world || 0);
}

function walkLocal(localPath, remoteBase, plan) {
  const st = fs.statSync(localPath);
  const remote = posix.join(remoteBase, path.basename(localPath));
  if (st.isDirectory()) {
    plan.dirs.push(remote);
    for (const child of fs.readdirSync(localPath)) walkLocal(path.join(localPath, child), remote, plan);
  } else if (st.isFile()) {
    plan.files.push({ local: localPath, remote, size: st.size });
    plan.total += st.size;
  }
}

async function walkRemote(c, remotePath, localBase, plan) {
  const parent = posix.dirname(remotePath);
  const name = posix.basename(remotePath);
  const local = path.join(localBase, name);
  let entry = null;
  try { entry = (await c.list(parent)).find((x) => x.name === name); } catch { /* ignore */ }
  if (entry && entry.type === ftp.FileType.Directory) {
    plan.dirs.push(local);
    const items = await c.list(remotePath);
    for (const e of items) {
      if (e.name === '.' || e.name === '..') continue;
      await walkRemote(c, posix.join(remotePath, e.name), local, plan);
    }
  } else {
    const size = entry ? entry.size : 0;
    plan.files.push({ remote: remotePath, local, size });
    plan.total += size;
  }
}

function makeReporter(onProgress, base) {
  let last = 0;
  return (patch, force) => {
    Object.assign(base, patch);
    const now = Date.now();
    if (force || now - last > 150) {
      last = now;
      onProgress({ ...base });
    }
  };
}

module.exports = { FtpSession };
