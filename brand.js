/* ================================================================
   Other branding for temp workers (v170). Once a temp signs in on a
   device, that device shows a neutral name and logo everywhere, from
   then on (the sign-in screen too), instead of ProCore's. It goes
   back to ProCore when anyone else signs in on it.
   Logo files: brand/alt-logo-dark.png (light screens),
   brand/alt-logo-white.png (dark screens), brand/alt-mark.png (the
   square mark) and brand/alt-icon-180/192/512.png (app icons).
   Replace those files with the real logo; the name is ALT_NAME below.
   ================================================================ */
(function () {
  "use strict";
  var KEY = "stockroom.altBrand", ALT_NAME = "Aurora Aevi";
  var on = false; try { on = localStorage.getItem(KEY) === "1"; } catch (e) {}
  var lang = "en"; try { lang = localStorage.getItem("procore.lang") || "en"; } catch (e) {}
  var EMP = { fr: "votre employeur", es: "su empleador" }[lang] || "your employer";
  var IMG = { "procore-logo-dark.png": "brand/alt-logo-dark.png", "procore-logo-white.png": "brand/alt-logo-white.png", "procore-mark.png": "brand/alt-mark.png" };
  var B = window.BRAND = { alt: on, name: ALT_NAME };
  var HIT = /procore|foundation repair/i;
  function fix(s) {
    if (!s || !HIT.test(s)) return s;
    var lead = /^ProCore alert/.test(s);
    s = s.replace(/ProCore Foundation Repair Systems/gi, EMP).replace(/ProCore Toolkit/g, ALT_NAME).replace(/ProCore alert/g, "company alert");
    if (lead) s = "C" + s.slice(1);
    return s.replace(/FOUNDATION REPAIR SYSTEMS/g, "").replace(/PROCORE/g, ALT_NAME.toUpperCase()).replace(/ProCore/gi, ALT_NAME);
  }
  B.fix = function (s) { return B.alt ? fix(s) : s; };
  var ATTRS = ["alt", "title", "aria-label", "placeholder", "content"];
  function fixEl(e) {
    if (e.tagName === "IMG") { var src = e.getAttribute("src") || "", f = src.split("/").pop(); if (IMG[f]) e.setAttribute("src", IMG[f]); }
    for (var i = 0; i < ATTRS.length; i++) { var v = e.getAttribute(ATTRS[i]); if (v && HIT.test(v)) e.setAttribute(ATTRS[i], fix(v)); }
  }
  function fixText(n) { var p = n.parentNode; if (p && (p.tagName === "SCRIPT" || p.tagName === "STYLE" || p.tagName === "TEXTAREA")) return; var v = n.nodeValue; if (v && HIT.test(v)) n.nodeValue = fix(v); }
  function walk(root) {
    if (root.nodeType === 3) return fixText(root);
    if (root.nodeType !== 1) return;
    fixEl(root);
    var tw = document.createTreeWalker(root, 5, null);
    for (var n = tw.nextNode(); n; n = tw.nextNode()) { if (n.nodeType === 3) fixText(n); else fixEl(n); }
  }
  function links() {
    var set = function (sel, attr, v) { var l = document.querySelector(sel); if (l) l.setAttribute(attr, v); };
    set('link[rel="manifest"]', "href", "manifest-alt.webmanifest"); set('link[rel="apple-touch-icon"]', "href", "brand/alt-icon-180.png"); set('link[rel="icon"]', "href", "brand/alt-icon-192.png");
    set('meta[name="apple-mobile-web-app-title"]', "content", ALT_NAME);
    var ft = "\u00a9 " + new Date().getFullYear() + " " + ALT_NAME + " Technologies\u2122";
    Array.prototype.forEach.call(document.querySelectorAll(".alt-foot"), function (e) { if (e.textContent !== ft) e.textContent = ft; });
    document.title = fix(document.title);
  }
  var mo = null;
  function start() {
    if (mo) return;
    document.documentElement.classList.add("alt-brand");
    links(); walk(document.documentElement);
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { links(); walk(document.documentElement); });   // the icon and manifest tags come after this file
    mo = new MutationObserver(function (ms) {
      for (var i = 0; i < ms.length; i++) { var m = ms[i];
        if (m.type === "childList") for (var j = 0; j < m.addedNodes.length; j++) walk(m.addedNodes[j]);
        else if (m.type === "characterData") fixText(m.target);
        else if (m.type === "attributes") fixEl(m.target); }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS.concat(["src"]) });
  }
  ["alert", "confirm", "prompt"].forEach(function (k) { var o = window[k]; window[k] = function (msg, def) { return o.call(window, B.alt && msg != null ? fix(String(msg)) : msg, def); }; });
  // Signed in: a temp's device keeps the other branding from now on; anyone else's goes back to ProCore.
  B.remember = function (alt) {
    try { if (alt) localStorage.setItem(KEY, "1"); else localStorage.removeItem(KEY); } catch (e) {}
    B.show(alt);
  };
  // What this screen shows right now (also an admin trying out the Temp role). Going back to ProCore reloads once.
  B.show = function (alt) {
    if (alt && !B.alt) { B.alt = true; start(); }
    else if (!alt && B.alt) { var kept = false; try { kept = localStorage.getItem(KEY) === "1"; } catch (e) {} if (!kept) { B.alt = false; location.reload(); } }
  };
  if (on) { if (document.documentElement) start(); }
})();
