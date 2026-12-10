/* ================================================================
   Languages (v141). The app is written in English. When someone picks Français or Español
   (in their profile badge, or on the sign-in screen), this file swaps the app's own words as
   screens are drawn: text, placeholders, tooltips, button labels and pop-up questions, and shows
   dates, times and money the way that language writes them. Names, jobs, notes, instructions and
   anything people type stay exactly as typed. PDFs and files sent to the office stay in English.

   The dictionaries are lang/fr.js and lang/es.js: { "English": "translation" }. A {0} or {1}
   marks a part that changes (a name, a number); the translation puts it where it belongs.
   Text the dictionary doesn't know stays in English, so nothing is ever lost.
   ================================================================ */
(function () {
  "use strict";
  var KEY = "procore.lang", LANGS = { en: "English", fr: "Français", es: "Español" };
  var lang = "en";
  try { lang = localStorage.getItem(KEY) || "en"; } catch (e) {}
  if (!LANGS[lang]) lang = "en";
  var I = window.I18N = {
    lang: lang, LANGS: LANGS, ready: lang === "en",
    // Pick a language: saved on this device, then the app reloads in it. If this device can't save it
    // (private browsing), nothing changes, so a reload can never loop.
    set: function (l, noReload) {
      if (!LANGS[l]) return false;
      var okSaved = false; try { localStorage.setItem(KEY, l); okSaved = localStorage.getItem(KEY) === l; } catch (e) {}
      if (okSaved && l !== I.lang && !noReload) location.reload();
      return okSaved;
    },
    t: function (s) { return s; },
  };
  document.documentElement.lang = lang;
  if (lang === "en") return;

  // ---- Dates, times and money in the chosen language
  var LOC = { fr: "fr-CA", es: "es-MX" }[lang];
  var fix = function (l) { var f = Array.isArray(l) ? l[0] : l; return f == null || (typeof f === "string" && /^en/i.test(f)) ? LOC : l; };
  [[Date.prototype, "toLocaleDateString"], [Date.prototype, "toLocaleString"], [Date.prototype, "toLocaleTimeString"], [Number.prototype, "toLocaleString"]].forEach(function (x) {
    var o = x[0][x[1]]; x[0][x[1]] = function (l, opt) { return o.call(this, fix(l), opt); };
  });

  // ---- The dictionary
  var exact = new Map(), idx = new Map(), memo = new Map(), outs = new Set();
  var esc = function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); };
  I.load = function (D) {
    Object.keys(D).forEach(function (en) {
      var tr = D[en]; if (!tr) return;
      if (!/\{\d+\}/.test(en)) { exact.set(en, tr); return; }
      var parts = en.split(/(\{\d+\})/), lits = parts.filter(function (p, i) { return i % 2 === 0; });
      var litText = lits.join("");
      if (litText.replace(/[^A-Za-z]/g, "").length < 3) return;
      var order = parts.filter(function (p, i) { return i % 2 === 1; }).map(function (p) { return +p.slice(1, -1); });
      var re = new RegExp("^" + parts.map(function (p, i) { return i % 2 ? "([\\s\\S]*?)" : esc(p); }).join("") + "$");
      var words = litText.match(/[A-Za-z]{3,}/g) || litText.match(/[A-Za-z]{2,}/g);
      var anchor = words.reduce(function (a, b) { return b.length > a.length ? b : a; }).toLowerCase();
      var p = { re: re, order: order, tr: tr, score: litText.length };
      if (!idx.has(anchor)) idx.set(anchor, []);
      idx.get(anchor).push(p);
    });
    idx.forEach(function (l) { l.sort(function (a, b) { return b.score - a.score; }); });
    I.ready = true;
    if (document.body) walk(document.body);
  };

  function viaPattern(s, depth) {
    var words = s.match(/[A-Za-z]{2,}/g); if (!words) return null;
    var seen = new Set(), cands = [];
    words.forEach(function (w) { w = w.toLowerCase(); if (seen.has(w)) return; seen.add(w); var l = idx.get(w); if (l) cands = cands.concat(l); });
    if (!cands.length) return null;
    cands.sort(function (a, b) { return b.score - a.score; });
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i], m = c.re.exec(s); if (!m) continue;
      var vals = {};
      c.order.forEach(function (n, k) { var v = m[k + 1]; var y = depth < 3 && /[A-Za-z]/.test(v) ? core(v, depth + 1) : null; vals[n] = y == null ? v : y; });
      return c.tr.replace(/\{(\d+)\}/g, function (_, n) { return vals[n] == null ? "" : vals[n]; });
    }
    return null;
  }
  var SEPS = [" · ", " — ", " – ", " | ", " / ", ": ", ". ", ", ", " • "];
  function core(s, depth) {
    var v = exact.get(s); if (v != null) return v;
    if (depth > 4) return null;
    v = viaPattern(s, depth); if (v != null) return v;
    var p = s.match(/^([^A-Za-z0-9"'(¿¡]+)([\s\S]+)$/); if (p) { var y = core(p[2], depth + 1); if (y != null) return p[1] + y; }
    var q = s.match(/^([\s\S]+?)([\s.:…!?›»*,;)]+)$/); if (q) { var z = core(q[1], depth + 1); if (z != null) return z + q[2]; }
    if (/^[A-Z]/.test(s) === false && /^[a-z]/.test(s)) { var cap = s.charAt(0).toUpperCase() + s.slice(1), w = exact.get(cap); if (w != null) return w.charAt(0).toLowerCase() + w.slice(1); }
    var c = s.match(/^([\s\S]+?)(\s*\([^()A-Za-z]*\))$/); if (c) { var w2 = core(c[1], depth + 1); if (w2 != null) return w2 + c[2]; }   // "Label (12)"
    for (var i = 0; i < SEPS.length; i++) {
      var sep = SEPS[i]; if (s.indexOf(sep) < 0) continue;
      var any = false, out = s.split(sep).map(function (x) { var t = core(x, depth + 1); if (t != null) { any = true; return t; } return x; });
      if (any) return out.join(sep);
    }
    return null;
  }
  // Translate one piece of text (whitespace around it is kept). Unknown text comes back unchanged.
  function tr(raw) {
    if (raw == null) return raw;
    var s = String(raw);
    if (memo.has(s)) return memo.get(s);
    var r = s;
    if (/[A-Za-z]{2}/.test(s) && !outs.has(s)) {
      if (s.indexOf("\n") >= 0 && s.trim().indexOf("\n") >= 0) r = s.split("\n").map(tr).join("\n");
      else { var m = s.match(/^(\s*)([\s\S]*?)(\s*)$/), c = core(m[2].replace(/\s+/g, " "), 0); if (c != null) r = m[1] + c + m[3]; }
    }
    if (memo.size > 20000) memo.clear();
    memo.set(s, r); if (r !== s) outs.add(r);
    return r;
  }
  I.t = tr;

  // ---- The screen
  var SKIP = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, CODE: 1, PRE: 1, NOSCRIPT: 1, svg: 1, SVG: 1 };
  var ATTRS = ["placeholder", "title", "aria-label", "alt"];
  // Words the office or crews typed stay as typed (instructions, notes, reports, messages).
  var TYPED = /(^|\s)(co-text|sj-scope|rp-message|sc-note|ck-doc-note|ws-box-t|pr-note)(\s|$)/;
  var skipEl = function (e) { return SKIP[e.tagName] || e.isContentEditable || e.hasAttribute("data-notr") || e.getAttribute("translate") === "no" || TYPED.test(e.getAttribute("class") || ""); };
  var skipUp = function (e) { for (var x = e; x && x.nodeType === 1; x = x.parentElement) if (skipEl(x)) return true; return false; };
  function fixText(n) { var v = n.nodeValue; if (!v || outs.has(v)) return; var t = tr(v); if (t !== v) n.nodeValue = t; }
  function fixAttrs(e) { for (var i = 0; i < ATTRS.length; i++) { var a = ATTRS[i], v = e.getAttribute(a); if (v && !outs.has(v)) { var t = tr(v); if (t !== v) e.setAttribute(a, t); } } }
  function walk(root) {
    if (!I.ready) return;
    if (root.nodeType === 3) { if (!skipUp(root.parentElement)) fixText(root); return; }
    if (root.nodeType !== 1 || skipUp(root)) return;
    var tw = document.createTreeWalker(root, 5, { acceptNode: function (n) { return n.nodeType === 1 ? (skipEl(n) ? 2 : 1) : 1; } });
    fixAttrs(root);
    for (var n = tw.nextNode(); n; n = tw.nextNode()) { if (n.nodeType === 3) fixText(n); else fixAttrs(n); }
  }
  var mo = new MutationObserver(function (ms) {
    for (var i = 0; i < ms.length; i++) {
      var m = ms[i];
      if (m.type === "childList") for (var j = 0; j < m.addedNodes.length; j++) walk(m.addedNodes[j]);
      else if (m.type === "characterData") { if (!skipUp(m.target.parentElement)) fixText(m.target); }
      else if (m.type === "attributes" && !skipUp(m.target)) fixAttrs(m.target);
    }
  });
  var start = function () { walk(document.body); mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS }); };
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);

  // ---- Pop-up questions
  ["alert", "confirm", "prompt"].forEach(function (k) {
    var o = window[k]; window[k] = function (msg, def) { return o.call(window, msg == null ? msg : tr(String(msg)), def); };
  });

  // The dictionary itself (loaded right after this file, before the app starts).
  document.write('<script src="lang/' + lang + '.js"><\/script>');
})();
