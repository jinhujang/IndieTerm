'use strict';
// 관리자 권한으로 실행 중인 IndieTerm으로 탐색기 파일을 넘겨받기 위한 Windows 도우미.
//
// Windows(UIPI)는 일반 권한의 탐색기에서 관리자 권한 창으로 끌어다 놓기(OLE)를 막는다.
// 그래서 IndieTerm 본 창에는 끌어 넣을 수 없고, 다음 두 길을 연다.
//  1) 끌어 놓기 창: 이 창만 OLE 놓기 대상을 해제하고 예전 방식(WM_DROPFILES)을 받게 한 뒤,
//     그 메시지가 낮은 권한 창에서도 들어오도록 메시지 필터를 연다. 본 창의 탭·세션 끌기는 그대로다.
//  2) 붙여넣기: 탐색기에서 복사(Ctrl+C)한 파일 목록(CF_HDROP)을 클립보드에서 읽는다.
// Windows가 아니면 아무것도 하지 않는다.

const WM_DROPFILES = 0x0233;
const WM_COPYDATA = 0x004A;
const WM_COPYGLOBALDATA = 0x0049;
const MSGFLT_ALLOW = 1;
const CF_HDROP = 15;

let api = null;
let loadError = null;

function load() {
  if (api || loadError) return api;
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const shell32 = koffi.load('shell32.dll');
    const ole32 = koffi.load('ole32.dll');
    api = {
      filter: user32.func('int __stdcall ChangeWindowMessageFilterEx(uintptr_t hwnd, uint32_t msg, uint32_t action, void *info)'),
      acceptFiles: shell32.func('void __stdcall DragAcceptFiles(uintptr_t hwnd, int accept)'),
      queryFile: shell32.func('uint32_t __stdcall DragQueryFileW(uintptr_t hdrop, uint32_t i, void *buf, uint32_t cch)'),
      finish: shell32.func('void __stdcall DragFinish(uintptr_t hdrop)'),
      revoke: ole32.func('int32_t __stdcall RevokeDragDrop(uintptr_t hwnd)'),
      openClip: user32.func('int __stdcall OpenClipboard(uintptr_t hwnd)'),
      closeClip: user32.func('int __stdcall CloseClipboard()'),
      hasFormat: user32.func('int __stdcall IsClipboardFormatAvailable(uint32_t fmt)'),
      getClip: user32.func('uintptr_t __stdcall GetClipboardData(uint32_t fmt)'),
    };
  } catch (e) {
    loadError = e;
    api = null;
  }
  return api;
}

// Electron이 주는 창 핸들·메시지 인자(Buffer)를 정수로
function handleFrom(buf) {
  if (!buf || !buf.length) return 0;
  const v = buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0));
  return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
}

function hdropPaths(a, hdrop) {
  const out = [];
  const count = a.queryFile(hdrop, 0xFFFFFFFF, null, 0);
  for (let i = 0; i < count; i++) {
    const len = a.queryFile(hdrop, i, null, 0);
    if (!len) continue;
    const buf = Buffer.alloc((len + 1) * 2);
    const got = a.queryFile(hdrop, i, buf, len + 1);
    if (got) out.push(buf.toString('utf16le', 0, got * 2));
  }
  return out;
}

// 끌어 놓기 창 준비: 이 창은 탐색기 파일을 WM_DROPFILES로 받는다. onPaths(경로 배열)
function enableLegacyDrop(bw, onPaths) {
  if (process.platform !== 'win32') return false;
  const a = load();
  if (!a) return false;
  const hwnd = handleFrom(bw.getNativeWindowHandle());
  const apply = () => {
    try {
      a.revoke(hwnd); // Chromium의 OLE 놓기 대상 해제 (이 창만)
      for (const m of [WM_DROPFILES, WM_COPYDATA, WM_COPYGLOBALDATA]) a.filter(hwnd, m, MSGFLT_ALLOW, null);
      a.acceptFiles(hwnd, 1);
    } catch { /* ignore */ }
  };
  apply();
  bw.once('ready-to-show', apply);
  bw.on('show', apply);
  bw.hookWindowMessage(WM_DROPFILES, (wParam) => {
    const hdrop = handleFrom(wParam);
    let paths = [];
    try { paths = hdropPaths(a, hdrop); } catch { /* ignore */ }
    try { a.finish(hdrop); } catch { /* ignore */ }
    if (paths.length) onPaths(paths);
  });
  return true;
}

// 탐색기에서 복사한 파일 목록 읽기 (Windows). 없으면 []
function clipboardFilesWin() {
  const a = load();
  if (!a) return [];
  if (!a.hasFormat(CF_HDROP)) return [];
  if (!a.openClip(0)) return [];
  try {
    const h = a.getClip(CF_HDROP);
    return h ? hdropPaths(a, h) : [];
  } finally {
    a.closeClip();
  }
}

module.exports = { enableLegacyDrop, clipboardFilesWin, handleFrom };
