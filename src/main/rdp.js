'use strict';
const { tx, tf } = require('../i18n');
// 원격 데스크톱(RDP): Windows에서는 mstsc.exe, 그 밖의 OS에서는 xfreerdp를 실행한다.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

function hostPort(host, port) {
  const h = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return Number(port) && Number(port) !== 3389 ? `${h}:${port}` : h;
}

// 전체 화면인지 (windowMode가 없으면 전체 화면)
function isFull(opt) { return (opt || {}).windowMode !== 'window'; }

// .rdp 파일 내용 만들기 (비밀번호는 넣지 않는다)
function buildRdpFile(o) {
  const opt = o.options || {};
  const full = isFull(opt);
  const lines = [
    `full address:s:${hostPort(o.host, o.port)}`,
    `screen mode id:i:${full ? 2 : 1}`,
  ];
  if (full) {
    // 전체 화면: 타이틀 바 없이 모니터 크기 그대로. 위쪽 연결 막대는 숨겨 두고 마우스를 맨 위로 올리면 나온다.
    lines.push('displayconnectionbar:i:1', 'pinconnectionbar:i:0');
  } else {
    lines.push(`desktopwidth:i:${opt.width || 1600}`, `desktopheight:i:${opt.height || 900}`);
  }
  lines.push(
    'session bpp:i:32',
    `use multimon:i:${opt.multimon ? 1 : 0}`,
    `administrative session:i:${opt.admin ? 1 : 0}`,
    `redirectclipboard:i:${opt.redirectClipboard === false ? 0 : 1}`,
    'smart sizing:i:1',
    'dynamic resolution:i:1',
    'autoreconnection enabled:i:1',
    'authentication level:i:2',
    'prompt for credentials:i:0',
  );
  if (opt.redirectDrives) lines.push('drivestoredirect:s:*');
  if (o.username) lines.push(`username:s:${o.username}`);
  return lines.join('\r\n') + '\r\n';
}

function run(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || stderr || (err && err.message) || '') }));
  });
}

/**
 * 원격 데스크톱 창을 연다.
 * @returns {Promise<{proc, cleanup}>}
 */
async function launch(o, log) {
  if (process.platform === 'win32') {
    const dir = path.join(os.tmpdir(), 'indieterm-rdp');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${crypto.randomBytes(6).toString('hex')}.rdp`);
    fs.writeFileSync(file, '\ufeff' + buildRdpFile(o), 'utf16le');
    let credTarget = null;
    if (o.username && o.password) {
      // mstsc가 비밀번호를 물어보지 않도록 Windows 자격 증명 관리자에 잠시 넣고, 창이 닫히면 지운다.
      credTarget = `TERMSRV/${o.host}`;
      const r = await run('cmdkey', [`/generic:${credTarget}`, `/user:${o.username}`, `/pass:${o.password}`]);
      if (!r.ok) { log(tf`자격 증명을 넣지 못해서 원격 데스크톱 창에서 비밀번호를 물어볼 수 있습니다.`); credTarget = null; }
    }
    const proc = spawn('mstsc.exe', [file], { detached: false, windowsHide: false });
    const cleanup = async () => {
      try { fs.unlinkSync(file); } catch { /* ignore */ }
      if (credTarget) await run('cmdkey', [`/delete:${credTarget}`]);
    };
    await started(proc, cleanup);
    return { proc, cleanup };
  }
  // Linux/macOS: FreeRDP
  const opt = o.options || {};
  const args = [`/v:${hostPort(o.host, o.port)}`, '/cert:tofu', '+auto-reconnect', '/dynamic-resolution'];
  if (o.username) args.push(`/u:${o.username}`);
  if (o.password) args.push(`/p:${o.password}`);
  if (isFull(opt)) args.push('/f'); else args.push(`/size:${opt.width || 1600}x${opt.height || 900}`);
  if (opt.multimon) args.push('/multimon');
  if (opt.admin) args.push('/admin');
  if (opt.redirectClipboard !== false) args.push('+clipboard');
  if (opt.redirectDrives) args.push(`/drive:home,${os.homedir()}`);
  const bin = ['xfreerdp3', 'xfreerdp', 'wlfreerdp'].find((b) => {
    try { require('child_process').execFileSync('which', [b], { stdio: 'ignore' }); return true; } catch { return false; }
  });
  if (!bin) throw new Error(tx('이 컴퓨터에는 원격 데스크톱 프로그램(xfreerdp)이 없습니다.'));
  const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const cleanup = async () => {};
  await started(proc, cleanup);
  return { proc, cleanup };
}

// 프로그램이 실제로 시작됐는지(또는 실행 실패) 기다린다.
function started(proc, cleanup) {
  return new Promise((resolve, reject) => {
    proc.once('spawn', resolve);
    proc.once('error', (e) => { cleanup(); reject(new Error(tf`원격 데스크톱을 실행할 수 없습니다: ${e.message}`)); });
  });
}

module.exports = { launch, buildRdpFile };
