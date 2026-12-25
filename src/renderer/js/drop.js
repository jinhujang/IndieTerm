'use strict';
/* global drop */
(async () => {
  const { strings: S, target } = await window.drop.init();
  const zone = document.getElementById('zone');
  const tgt = document.getElementById('target');
  const msg = document.getElementById('msg');
  document.title = S.title || 'IndieTerm';
  document.getElementById('dropText').textContent = S.drop || '';
  document.getElementById('why').textContent = S.why || '';
  let current = target;
  const showTarget = (t) => {
    current = t;
    tgt.classList.toggle('none', !t);
    tgt.textContent = t ? `${S.to}: ${t.label} · ${t.dir}` : S.none;
  };
  showTarget(target);
  window.drop.onTarget(showTarget);
  let timer = null;
  window.drop.onGot((n) => {
    msg.textContent = `${n}${S.got}`;
    clearTimeout(timer);
    timer = setTimeout(() => { msg.textContent = ''; }, 4000);
  });
  // 일반 권한으로 실행했을 때(또는 Windows가 아닐 때)는 보통 끌어 놓기로 받는다.
  zone.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('over');
    const files = e.dataTransfer ? [...e.dataTransfer.files] : [];
    if (files.length) window.drop.sendPaths(files.map((f) => window.drop.pathFor(f)).filter(Boolean));
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.drop.close(); });
})();
