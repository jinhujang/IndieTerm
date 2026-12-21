'use strict';
const { tx, tf } = require('../i18n');
// SFTP 파일 작업: 목록, 폴더 만들기, 이름 바꾸기, 삭제, 업로드/다운로드(폴더 포함)
const fs = require('fs');
const path = require('path');

const posix = path.posix;

function p(fn) {
  return new Promise((resolve, reject) => fn((err, res) => (err ? reject(err) : resolve(res))));
}

function isDirMode(mode) { return (mode & 0o170000) === 0o040000; }
function isLinkMode(mode) { return (mode & 0o170000) === 0o120000; }

async function realpath(sftp, dir) {
  return p((cb) => sftp.realpath(dir || '.', cb));
}

async function list(sftp, dir) {
  const entries = await p((cb) => sftp.readdir(dir, cb));
  const out = [];
  for (const e of entries) {
    if (e.filename === '.' || e.filename === '..') continue;
    const mode = e.attrs.mode || 0;
    let isDir = isDirMode(mode);
    const isLink = isLinkMode(mode);
    let size = e.attrs.size || 0;
    if (isLink) {
      try {
        const st = await p((cb) => sftp.stat(posix.join(dir, e.filename), cb));
        isDir = isDirMode(st.mode);
        if (!isDir) size = st.size;
      } catch { /* 깨진 링크 */ }
    }
    out.push({
      name: e.filename,
      isDir,
      isLink,
      size,
      mtime: (e.attrs.mtime || 0) * 1000,
      mode,
      perm: e.longname ? e.longname.split(/\s+/)[0] : '',
    });
  }
  out.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
  return out;
}

async function mkdir(sftp, dir) {
  return p((cb) => sftp.mkdir(dir, cb));
}

async function rename(sftp, from, to) {
  return p((cb) => sftp.rename(from, to, cb));
}

async function removeRecursive(sftp, target) {
  const st = await p((cb) => sftp.lstat(target, cb));
  if (isDirMode(st.mode)) {
    const entries = await p((cb) => sftp.readdir(target, cb));
    for (const e of entries) {
      if (e.filename === '.' || e.filename === '..') continue;
      await removeRecursive(sftp, posix.join(target, e.filename));
    }
    await p((cb) => sftp.rmdir(target, cb));
  } else {
    await p((cb) => sftp.unlink(target, cb));
  }
}

// ---------- 전송 ----------
function walkLocal(localPath, remoteBase, plan) {
  const st = fs.statSync(localPath);
  const name = path.basename(localPath);
  const remote = posix.join(remoteBase, name);
  if (st.isDirectory()) {
    plan.dirs.push(remote);
    for (const child of fs.readdirSync(localPath)) walkLocal(path.join(localPath, child), remote, plan);
  } else if (st.isFile()) {
    plan.files.push({ local: localPath, remote, size: st.size });
    plan.total += st.size;
  }
}

async function walkRemote(sftp, remotePath, localBase, plan) {
  const st = await p((cb) => sftp.stat(remotePath, cb));
  const name = posix.basename(remotePath);
  const local = path.join(localBase, name);
  if (isDirMode(st.mode)) {
    plan.dirs.push(local);
    const entries = await p((cb) => sftp.readdir(remotePath, cb));
    for (const e of entries) {
      if (e.filename === '.' || e.filename === '..') continue;
      await walkRemote(sftp, posix.join(remotePath, e.filename), local, plan);
    }
  } else {
    plan.files.push({ remote: remotePath, local, size: st.size });
    plan.total += st.size;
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

async function upload(sftp, localPaths, remoteDir, onProgress, token) {
  const plan = { dirs: [], files: [], total: 0 };
  for (const lp of localPaths) walkLocal(lp, remoteDir, plan);
  const report = makeReporter(onProgress, {
    direction: 'up', total: plan.total, done: 0, fileCount: plan.files.length, filesDone: 0, current: '',
  });
  report({}, true);
  for (const d of plan.dirs) {
    if (token.cancelled) throw new Error(tx('취소됨'));
    try { await mkdir(sftp, d); } catch { /* 이미 있음 */ }
  }
  let doneBefore = 0;
  for (const f of plan.files) {
    if (token.cancelled) throw new Error(tx('취소됨'));
    report({ current: posix.basename(f.remote) }, true);
    await p((cb) => sftp.fastPut(f.local, f.remote, {
      step: (transferred) => report({ done: doneBefore + transferred }),
    }, cb));
    doneBefore += f.size;
    report({ done: doneBefore, filesDone: plan.files.indexOf(f) + 1 }, true);
  }
  return { files: plan.files.length, bytes: plan.total };
}

async function download(sftp, remotePaths, localDir, onProgress, token) {
  const plan = { dirs: [], files: [], total: 0 };
  for (const rp of remotePaths) await walkRemote(sftp, rp, localDir, plan);
  const report = makeReporter(onProgress, {
    direction: 'down', total: plan.total, done: 0, fileCount: plan.files.length, filesDone: 0, current: '',
  });
  report({}, true);
  for (const d of plan.dirs) fs.mkdirSync(d, { recursive: true });
  let doneBefore = 0;
  let i = 0;
  for (const f of plan.files) {
    if (token.cancelled) throw new Error(tx('취소됨'));
    report({ current: path.basename(f.local) }, true);
    fs.mkdirSync(path.dirname(f.local), { recursive: true });
    await p((cb) => sftp.fastGet(f.remote, f.local, {
      step: (transferred) => report({ done: doneBefore + transferred }),
    }, cb));
    doneBefore += f.size;
    i++;
    report({ done: doneBefore, filesDone: i }, true);
  }
  return { files: plan.files.length, bytes: plan.total, localPaths: remotePaths.map((r) => path.join(localDir, posix.basename(r))) };
}

module.exports = { realpath, list, mkdir, rename, removeRecursive, upload, download };
