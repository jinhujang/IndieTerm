'use strict';
// 로컬 셸(CMD, PowerShell 등)을 프로그램 안 터미널 탭에서 실행한다.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

let pty = null;
function loadPty() {
  if (!pty) pty = require('@lydell/node-pty');
  return pty;
}

function which(bin) {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, [bin], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).toString().split(/\r?\n/)[0].trim();
    return out || null;
  } catch { return null; }
}

let cachedShells = null;
function listShells() {
  if (cachedShells) return cachedShells;
  const out = [];
  if (process.platform === 'win32') {
    const sys = process.env.SystemRoot || 'C:\\Windows';
    out.push({ id: 'cmd', label: 'CMD', file: process.env.ComSpec || path.join(sys, 'System32', 'cmd.exe'), args: [] });
    out.push({ id: 'powershell', label: 'PowerShell', file: path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoLogo'] });
    const pwsh = which('pwsh.exe');
    if (pwsh) out.push({ id: 'pwsh', label: 'PowerShell 7', file: pwsh, args: ['-NoLogo'] });
    const wsl = path.join(sys, 'System32', 'wsl.exe');
    if (fs.existsSync(wsl)) out.push({ id: 'wsl', label: 'WSL', file: wsl, args: [] });
  } else {
    const sh = process.env.SHELL || '/bin/bash';
    out.push({ id: 'shell', label: path.basename(sh), file: sh, args: ['-l'] });
    const pw = which('pwsh');
    if (pw) out.push({ id: 'pwsh', label: 'PowerShell 7', file: pw, args: ['-NoLogo'] });
  }
  cachedShells = out;
  return out;
}

let adminCache = null;
function isAdmin() {
  if (adminCache !== null) return Promise.resolve(adminCache);
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      // 관리자 권한이 있을 때만 성공하는 명령
      execFile('net', ['session'], { windowsHide: true }, (err) => { adminCache = !err; resolve(adminCache); });
    } else {
      adminCache = typeof process.getuid === 'function' && process.getuid() === 0;
      resolve(adminCache);
    }
  });
}

function spawnShell(shellId, cols, rows) {
  const shells = listShells();
  const sh = shells.find((s) => s.id === shellId) || shells[0];
  const p = loadPty();
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  delete env.ELECTRON_RUN_AS_NODE;
  const proc = p.spawn(sh.file, sh.args, {
    name: 'xterm-256color',
    cols: cols || 80,
    rows: rows || 24,
    cwd: os.homedir(),
    env,
    useConpty: true,
  });
  return { proc, shell: sh };
}

module.exports = { listShells, isAdmin, spawnShell };
