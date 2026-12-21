/* IndieTerm 언어 선택 (한국어 / English)
 * 화면 글자는 한글 원문을 열쇠로 쓰고, 영어일 때만 i18n-en.js 사전에서 바꿔 씁니다.
 * tx('한글 {0}', 값)  ·  tf`한글 ${값}`  두 가지로 씁니다. */
(function (root) {
  const isNode = typeof module === 'object' && module.exports;
  const EN = isNode ? require('./i18n-en') : (root.I18N_EN || {});
  let lang = 'ko';
  if (!isNode && root.api && root.api.lang) lang = root.api.lang === 'en' ? 'en' : 'ko';

  function fill(s, args) {
    return s.replace(/\{(\d+)\}/g, (m, i) => (args[i] === undefined ? m : String(args[i])));
  }
  function tx(key, ...args) {
    const s = lang === 'en' && Object.prototype.hasOwnProperty.call(EN, key) ? EN[key] : key;
    return args.length ? fill(s, args) : s;
  }
  function tf(strings, ...vals) {
    let key = '';
    strings.forEach((s, i) => { key += s + (i < vals.length ? `{${i}}` : ''); });
    return tx(key, ...vals);
  }
  function setLang(l) { lang = l === 'en' ? 'en' : 'ko'; }
  function getLang() { return lang; }

  // index.html처럼 HTML에 직접 적힌 글자를 바꾼다.
  function translateDom(rootEl) {
    if (lang !== 'en' || !rootEl) return;
    const doc = rootEl.ownerDocument || rootEl;
    const w = doc.createTreeWalker(rootEl, 4 /* NodeFilter.SHOW_TEXT */);
    const hangul = /[가-힣]/;
    let n;
    while ((n = w.nextNode())) {
      const v = n.nodeValue;
      if (!hangul.test(v)) continue;
      const key = v.trim().replace(/\s+/g, ' ');
      if (!Object.prototype.hasOwnProperty.call(EN, key)) continue;
      const lead = v.match(/^\s*/)[0]; const trail = v.match(/\s*$/)[0];
      n.nodeValue = (lead ? ' ' : '') + EN[key] + (trail ? ' ' : '');
    }
    for (const attr of ['placeholder', 'title', 'aria-label']) {
      rootEl.querySelectorAll(`[${attr}]`).forEach((e) => {
        const v = e.getAttribute(attr);
        if (hangul.test(v) && Object.prototype.hasOwnProperty.call(EN, v)) e.setAttribute(attr, EN[v]);
      });
    }
  }

  // ---------- 다시 시작하지 않고 화면 글자 바꾸기 ----------
  // 지금 화면에 있는 글자를 사전으로 찾아 다른 언어로 바꾼다. {0} 같은 자리가 있는 문장도 맞춰 본다.
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  let maps = null;
  function buildMaps() {
    if (maps) return maps;
    const ko2en = new Map(); const en2ko = new Map(); const tplKo = []; const tplEn = [];
    const esc = (x) => x.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/[{}]/g, (c) => '\\' + c);
    const toRe = (t) => {
      const order = [];
      const src = t.split(/(\{\d+\})/).map((part) => {
        const m = part.match(/^\{(\d+)\}$/);
        if (m) { order.push(Number(m[1])); return '([\\s\\S]+?)'; }
        return esc(part);
      }).join('');
      return { re: new RegExp('^' + src + '$'), order };
    };
    for (const k of Object.keys(EN)) {
      const ko = k.trim().replace(/\s+/g, ' '); const en = String(EN[k]).trim().replace(/\s+/g, ' ');
      if (!ko || !en) continue;
      if (/\{\d+\}/.test(k)) {
        const lit = (x) => x.replace(/\{\d+\}/g, '').replace(/[\s\d.,:·()/]/g, '').length;
        if (lit(ko) >= 1) { const a = toRe(ko); tplKo.push({ re: a.re, order: a.order, to: en, w: lit(ko) }); }
        if (lit(en) >= 2) { const b = toRe(en); tplEn.push({ re: b.re, order: b.order, to: ko, w: lit(en) }); }
        continue;
      }
      // 사전 문장이 공백으로 시작하면(앞 낱말에 붙는 조각) 그 공백도 문장의 일부로 본다.
      const koLead = /^\s/.test(k); const enLead = /^\s/.test(String(EN[k]));
      if (!ko2en.has(ko)) ko2en.set(ko, { to: en, lead: enLead, srcLead: koLead });
      if (!en2ko.has(en)) en2ko.set(en, { to: ko, lead: koLead, srcLead: enLead });
    }
    // 글자가 많이 고정된 문장부터 맞춰 본다 (더 구체적인 것이 먼저).
    tplKo.sort((a, b) => b.w - a.w); tplEn.sort((a, b) => b.w - a.w);
    maps = { ko2en, en2ko, tplKo, tplEn };
    return maps;
  }
  function convert(text, from, detail) {
    const m = buildMaps();
    const key = text.trim().replace(/\s+/g, ' ');
    if (!key) return null;
    const direct = from === 'ko' ? m.ko2en : m.en2ko;
    if (direct.has(key)) { const d = direct.get(key); return detail ? d : d.to; }
    if (key.length > 400) return null;
    if (from === 'ko' && !/[가-힣]/.test(key)) return null;
    if (from === 'en' && !/[A-Za-z]{2}/.test(key)) return null;
    for (const t of (from === 'ko' ? m.tplKo : m.tplEn)) {
      const r = key.match(t.re);
      if (!r) continue;
      const args = [];
      t.order.forEach((n, i) => { args[n] = r[i + 1]; });
      const out = fill(t.to, args);
      return detail ? { to: out, lead: false, srcLead: false } : out;
    }
    return null;
  }
  // rootEl 아래 글자를 from 언어에서 지금 언어로 바꾼다. 터미널(xterm) 안 글자는 건드리지 않는다.
  function switchDom(rootEl, from) {
    if (!rootEl || from === lang) return;
    const doc = rootEl.ownerDocument || rootEl;
    const skip = (node) => node && node.closest && node.closest('.xterm, script, style, textarea, [data-no-i18n]');
    const w = doc.createTreeWalker(rootEl, 4);
    const todo = [];
    let n;
    while ((n = w.nextNode())) {
      if (skip(n.parentElement)) continue;
      const v = n.nodeValue;
      if (!v || !v.trim()) continue;
      const out = convert(v, from, true);
      if (out == null) continue;
      const lead = out.lead || (/^\s/.test(v) && !out.srcLead);
      todo.push([n, (lead ? ' ' : '') + out.to + (/\s$/.test(v) ? ' ' : '')]);
    }
    for (const [node, val] of todo) node.nodeValue = val;
    for (const attr of ['placeholder', 'title', 'aria-label']) {
      rootEl.querySelectorAll(`[${attr}]`).forEach((e) => {
        if (skip(e)) return;
        const out = convert(e.getAttribute(attr) || '', from);
        if (out != null) e.setAttribute(attr, out);
      });
    }
    // 입력 칸에 들어 있는 값은 바꾸지 않지만, 버튼 모양 input의 글자는 바꾼다.
    rootEl.querySelectorAll('input[type=button], input[type=submit]').forEach((e) => {
      const out = convert(e.value || '', from);
      if (out != null) e.value = out;
    });
    if (doc.documentElement) doc.documentElement.lang = lang;
  }

  const api = { tx, tf, setLang, getLang, translateDom, switchDom, convert };
  if (isNode) module.exports = api;
  else {
    root.I18N = api; root.tx = tx; root.tf = tf;
    // index.html 맨 아래에서 읽히므로 이때 화면 글자를 한 번에 바꾼다.
    if (root.document && root.document.body) { root.document.documentElement.lang = lang; translateDom(root.document.body); }
  }
})(this);
