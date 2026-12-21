// node-pty의 Windows 출력 처리 워커가 app.asar 안에서는 실행되지 않으므로,
// 풀려 있는 폴더(app.asar.unpacked)의 워커를 쓰도록 경로를 고친다.
const fs = require('fs');
const path = require('path');
const file = path.join(__dirname, '..', 'node_modules', '@lydell', 'node-pty', 'windowsConoutConnection.js');
try {
  let s = fs.readFileSync(file, 'utf8');
  const from = "__dirname.replace('node_modules.asar', 'node_modules.asar.unpacked')";
  const to = "__dirname.replace(/app\\.asar([\\\\/])/, 'app.asar.unpacked$1')";
  if (s.includes(from)) { s = s.replace(from, to); fs.writeFileSync(file, s); console.log('node-pty patched'); }
} catch (e) { console.log('node-pty patch skipped:', e.message); }
