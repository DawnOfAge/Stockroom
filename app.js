import * as fb from "./vendor/firebase.js";
import { firebaseConfig } from "./config.js";
import { SDS_LIBRARY } from "./sds/library.js";
import { TOOL_MANUALS, MANUAL_RULES } from "./manuals/library.js";

/* ================================================================
   Stockroom: shared inventory with sign-in, activity log,
   signed checkouts and monthly reports. Data lives in Firebase
   (Auth + Firestore with offline cache).
   ================================================================ */

const $ = (id) => document.getElementById(id);
const EMU = (location.hostname === "localhost" || location.hostname === "127.0.0.1") && new URLSearchParams(location.search).has("emu");
const USER_DOMAIN = "stockroom.local"; // usernames sign in as username@stockroom.local
const APP_VERSION = 72; // must match version.json and sw.js VERSION when publishing an update
const APP_DATE = "Dec 2, 2026";
const ROLE_LABEL = { admin: "Admin", staff: "Restocker", foreman: "Foreman", labourer: "Labourer", sub: "Subcontractor" };

// ---------- small helpers ----------
function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
function h(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "text") n.textContent = v;
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}
// Search match that ignores case and extra spaces ("Concrete Anchors  5/8" matches "concrete anchors 5/8").
const squash = (v) => String(v == null ? "" : v).toLowerCase().replace(/\s+/g, " ").trim();
const matches = (fields, q) => { const s = squash(q); return !s || fields.some((f) => squash(f).includes(s)); };
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round = (n) => Math.round(n * 1000) / 1000;
const fmtQty = (n) => (Math.round(n * 100) / 100).toLocaleString();
// All prices are Canadian dollars, shown the Canadian way ($1,234.56) whatever the phone's region.
const money = (n, frac = 2) => num(n).toLocaleString("en-CA", { style: "currency", currency: "CAD", minimumFractionDigits: frac, maximumFractionDigits: frac });
const fmtDate = (ms) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const fmtDateTime = (ms) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const initials = (name) => (name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0].toUpperCase()).join("");
const toEmail = (u) => (u.includes("@") ? u.trim() : `${u.trim().toLowerCase()}@${USER_DOMAIN}`);
const cleanUsername = (u) => u.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
const prefs = {
  get(k, d) { try { const v = localStorage.getItem("stockroom." + k); return v == null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("stockroom." + k, v); } catch (e) {} },
  del(k) { try { localStorage.removeItem("stockroom." + k); } catch (e) {} },
};
let toastTimer;
function toast(msg, ms = 2600) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms); }
function level(it) { const q = num(it.qty); if (q <= 0) return "out"; if (it.min != null && it.min !== "" && q <= num(it.min)) return "low"; return "ok"; }
function errText(e) {
  const c = (e && e.code) || "";
  if (c.includes("permission-denied")) return "You don't have permission to do that.";
  if (c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found") || c.includes("invalid-email")) return "That username or password isn't right.";
  if (c.includes("too-many-requests")) return "Too many tries. Wait a few minutes and try again.";
  if (c.includes("network") || c.includes("unavailable")) return "No connection. Check your signal and try again.";
  if (c.includes("email-already-in-use")) return "That username is already taken.";
  if (c.includes("weak-password")) return "Use a password with at least 6 characters.";
  if (c.includes("requires-recent-login")) return "Sign out and back in, then try again.";
  return "Something went wrong. Try again.";
}
// Writes resolve only when the server confirms, which never happens offline.
// So fire them, update the screen from the local cache, and report failures later.
function commit(batch, failMsg) { batch.commit().catch((e) => toast((failMsg ? failMsg + " " : "") + errText(e), 4000)); }

// ---------- state ----------
const S = {
  user: null, me: null, items: [], users: [], crews: [], jobs: [], log: [], checkouts: [],
  view: prefs.get("view", "items"), q: "", filter: "all", sort: prefs.get("sort", "name"),
  logFilter: "all", logQ: "", adminTab: "reports", reportMonth: null, report: null,
  cart: (() => { try { return JSON.parse(prefs.get("cart", "{}")) || {}; } catch (e) { return {}; } })(),
  checkoutForm: { crewId: "", jobId: "", jobOther: "", foremanUid: "", note: "", truckId: "" },
  orders: [], returns: [], ppe: [], reports: [], sessions: [], uaQ: "", tools: [], toolLoans: [], toolsLoaded: false, toolFilter: "all", toolQ: "", reportFilter: "open", cartMode: "out", returnCart: {}, returnQ: "", orderDraft: {}, orderSkip: {},
  returnForm: { truckId: "", byUid: "", crewId: "", jobId: "", jobOther: "", note: "" },
  trucks: [], truckId: null, truckPage: prefs.get("truckPage", "tools"), truckLines: [], truckLinesFor: null, truckShortOnly: false,
  editing: null, unsubs: [], clConfig: undefined, clPeriod: 30, ckDefs: [], ckRuns: [], ckLoaded: false, ckRunsLoaded: false, ckFill: null, ckEdit: null, ckFilter: "all",
  jobBook: [], jbLoaded: false, jbMeta: null, cos: [], cosLoaded: false, coFilter: "open", incidents: [], irLoaded: false, sched: [], schedLoaded: false, ccs: [], e1s: [], damages: [], warranties: [], drLoaded: false, wrLoaded: false, fleetTruck: null, myTruckId: null, schedOld: {}, schedWeek: null, irFilter: "open", onsiteTab: "co", noticeKnown: null, toReqs: [], writeUps: [], toLoaded: false, atTab: "timeoff", lb: {}, lbMonth: null, lbLoaded: false, employeesLoaded: false, alerts: [], alertSigns: [], alertsLoaded: false, alertSignsLoaded: false, employees: [], hr: null, empId: null, empQ: "", empFilter: "active", empTab: "jobs", crewFilter: "all",
};
const isStaff = () => S.me && (S.me.role === "admin" || S.me.role === "staff");
const isAdmin = () => S.me && S.me.role === "admin";
const isSub = () => !!(S.me && S.me.role === "sub");
const isLab = () => !!(S.me && S.me.role === "labourer");   // Labourer: sees only their own profile (time off, write-ups, PPE, damage) for now
const saveCart = () => prefs.set("cart", JSON.stringify(S.cart));
const cartCount = () => Object.keys(S.cart).filter((id) => S.cart[id] > 0).length;
const itemById = (id) => S.items.find((i) => i.id === id);
const userById = (id) => S.users.find((u) => u.id === id);

// ---------- Firebase ----------
let app, auth, db;
function initFirebase() {
  app = fb.initializeApp(firebaseConfig);
  auth = fb.getAuth(app);
  db = fb.initializeFirestore(app, { localCache: fb.persistentLocalCache({ tabManager: fb.persistentMultipleTabManager() }) });
  let wipe = false; try { wipe = localStorage.getItem(WIPE_KEY) === "1"; } catch (e) {}
  if (EMU) {
    fb.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    fb.connectFirestoreEmulator(db, "127.0.0.1", 8080);
  }
  // Someone signed out on this device: clear what Firestore saved for offline use before anything reads it.
  // (If another tab still has it open this fails; the flag stays and it's tried again next start.)
  if (wipe) S.wiping = fb.clearIndexedDbPersistence(db).then(() => { try { localStorage.removeItem(WIPE_KEY); } catch (e) {} }).catch((e) => console.warn("Offline copy not cleared yet", e)).finally(() => { S.wiping = null; });
}
const col = (name) => fb.collection(db, name);
const ref = (name, id) => fb.doc(db, name, id);
const newRef = (name) => fb.doc(fb.collection(db, name));

function logEntry(type, item, delta, extra) {
  return Object.assign({
    at: Date.now(), serverAt: fb.serverTimestamp(), uid: S.user.uid, userName: S.me.name, role: S.me.role, type,
    itemId: item ? item.id : null, itemName: item ? item.name || "" : null,
    delta: delta == null ? null : delta, qtyAfter: item && delta != null ? round(num(item.qty) + delta) : null,
    unitCost: item && item.cost != null ? num(item.cost) : null,
  }, extra || {});
}
function addLog(batch, entry) { batch.set(newRef("log"), entry); }

/* ================================================================
   Gate: setup needed / first admin / sign in / disabled
   ================================================================ */
/* Accounts made with Employees › Create sign-ins start on this password. Whoever signs in with it must pick their own before using the app. */
const START_PASS = "123456", MUST_CHANGE_KEY = "stockroom.mustChangePass";
function mustChangePass() { try { const u = localStorage.getItem(MUST_CHANGE_KEY); return !!u && !!S.me && cleanUsername(S.me.username || "") === u; } catch (e) { return false; } }
function gateNewPassword() {
  const err = h("div", { class: "error", hidden: true });
  const a = h("input", { type: "password", id: "np-1", autocomplete: "new-password" }), b = h("input", { type: "password", id: "np-2", autocomplete: "new-password" });
  const form = h("form", { novalidate: true },
    h("label", {}, "New password", a, h("span", { class: "hint", text: "At least 6 characters, and not 123456." })), h("label", {}, "Type it again", b), err,
    h("button", { class: "primary", type: "submit", id: "np-submit" }, "Save and continue"),
    h("button", { class: "linkish", type: "button", onclick: () => signOutClean() }, "Sign out"));
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); err.hidden = true;
    const fail = (t) => { err.textContent = t; err.hidden = false; $("np-submit").disabled = false; };
    if (a.value.length < 6) return fail("Use at least 6 characters.");
    if (a.value === START_PASS) return fail("Pick something other than the starting password.");
    if (a.value !== b.value) return fail("The two passwords don't match.");
    $("np-submit").disabled = true;
    try { await fb.updatePassword(auth.currentUser, a.value); try { localStorage.removeItem(MUST_CHANGE_KEY); } catch (x) {} toast("Password saved"); showApp(); }
    catch (ex) { if (String(ex.code || "").includes("recent-login")) { fail("For safety, sign in again with 123456, then set your new password."); setTimeout(() => signOutClean(), 2500); } else fail(errText(ex)); }
  });
  showGate([h("h1", { text: "Choose your password" }), h("p", { class: "lead", text: `Hi ${String(S.me.name || "").split(" ")[0]}. You signed in with the starting password. Pick your own to continue.` }), form]);
  setTimeout(() => a.focus(), 50);
}
function showGate(content) {
  $("app").hidden = true; $("gate").hidden = false;
  $("gateBody").replaceChildren(...[].concat(content));
}
function gateNotConfigured() {
  showGate([h("h1", { text: "ProCore Toolkit" }), h("p", { class: "lead", text: "This app isn't connected to its database yet. Follow the setup steps to connect Firebase, then reopen the app." })]);
}
function gateMessage(title, msg, withSignOut) {
  showGate([h("h1", { text: title }), h("p", { class: "lead", text: msg }),
    withSignOut ? h("button", { class: "secondary", type: "button", onclick: () => signOutClean() }, "Sign out") : null]);
}
async function gateSignedOut() {
  showGate([h("h1", { text: "ProCore Toolkit" }), h("p", { class: "lead", text: "Loading…" })]);
  let setupDone = true;
  try {
    const snap = await Promise.race([fb.getDoc(ref("meta", "setup")), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 8000))]);
    setupDone = snap.exists();
  } catch (e) { setupDone = true; } // offline or slow: assume setup is done and show sign-in
  if (auth.currentUser) return; // signed in while we waited
  if (!setupDone) gateFirstAdmin(); else gateSignIn();
}
function gateSignIn() {
  const remembered = prefs.get("username", "");
  const err = h("div", { class: "error", hidden: true });
  const form = h("form", { novalidate: true },
    h("label", {}, "Username", h("input", { id: "g-user", autocomplete: "username", autocapitalize: "none", autocorrect: "off", spellcheck: "false", value: remembered })),
    h("label", {}, "Password", h("input", { id: "g-pass", type: "password", autocomplete: "current-password" })),
    h("label", { class: "check" }, h("input", { id: "g-remember", type: "checkbox", checked: prefs.get("remember", "1") === "1" }), "Remember me on this phone"),
    err,
    h("button", { class: "primary", type: "submit", id: "g-submit" }, "Sign in"),
    h("p", { class: "note", text: "Forgot your password? Ask your admin to reset your account." }),
    h("p", { class: "note privacy", text: "For security, ProCore Toolkit records when you sign in and use the app, on which device, and your location at that time (if your phone allows it)." }));
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); err.hidden = true;
    const u = $("g-user").value.trim(), p = $("g-pass").value, remember = $("g-remember").checked;
    if (!u || !p) { err.textContent = "Enter your username and password."; err.hidden = false; return; }
    $("g-submit").disabled = true;
    try {
      await fb.setPersistence(auth, remember ? fb.browserLocalPersistence : fb.browserSessionPersistence);
      try { sessionStorage.setItem("stockroom.justSignedIn", "1"); } catch (e) {}
      await fb.signInWithEmailAndPassword(auth, toEmail(u), p);
      try { if (p === START_PASS) localStorage.setItem(MUST_CHANGE_KEY, cleanUsername(u)); else localStorage.removeItem(MUST_CHANGE_KEY); } catch (e) {}
      prefs.set("remember", remember ? "1" : "0");
      if (remember) prefs.set("username", u); else prefs.del("username");
    } catch (ex) { err.textContent = errText(ex); err.hidden = false; $("g-submit").disabled = false; }
  });
  showGate([h("h1", { text: "Sign in" }), h("p", { class: "lead", text: "ProCore Toolkit" }), form]);
  setTimeout(() => (remembered ? $("g-pass") : $("g-user")).focus(), 50);
}
function gateFirstAdmin() {
  const err = h("div", { class: "error", hidden: true });
  const form = h("form", { novalidate: true },
    h("label", {}, "Your name", h("input", { id: "a-name", autocomplete: "name", placeholder: "First and last name" })),
    h("label", {}, "Username", h("input", { id: "a-user", autocapitalize: "none", autocorrect: "off", spellcheck: "false", placeholder: "e.g. andre" }), h("span", { class: "hint", text: "Letters and numbers. You'll sign in with this." })),
    h("label", {}, "Password", h("input", { id: "a-pass", type: "password", autocomplete: "new-password" }), h("span", { class: "hint", text: "At least 6 characters." })),
    err,
    h("button", { class: "primary", type: "submit", id: "a-submit" }, "Create admin account"));
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); err.hidden = true;
    const name = $("a-name").value.trim(), username = cleanUsername($("a-user").value), pass = $("a-pass").value;
    if (!name || !username || pass.length < 6) { err.textContent = "Fill in your name, a username and a password of at least 6 characters."; err.hidden = false; return; }
    $("a-submit").disabled = true;
    try {
      await fb.setPersistence(auth, fb.browserLocalPersistence);
      try { sessionStorage.setItem("stockroom.justSignedIn", "1"); } catch (e) {}
      const cred = await fb.createUserWithEmailAndPassword(auth, toEmail(username), pass);
      const b = fb.writeBatch(db);
      b.set(ref("users", cred.user.uid), { name, username, role: "admin", crewId: "", active: true, createdAt: Date.now() });
      b.set(ref("meta", "setup"), { done: true, at: Date.now(), by: cred.user.uid });
      await b.commit();
      prefs.set("username", username); prefs.set("remember", "1");
    } catch (ex) { err.textContent = errText(ex); err.hidden = false; $("a-submit").disabled = false; }
  });
  showGate([h("h1", { text: "Set up ProCore Toolkit" }), h("p", { class: "lead", text: "Create the admin account. You'll add your staff and foremen after this." }), form]);
}

/* ================================================================
   Session start / stop
   ================================================================ */
let profileUnsub = null, splashChecked = false, homeShown = false;
function onAuth(user) {
  if (S.wiping) { S.wiping.then(() => onAuth(auth.currentUser)); return; }
  // Signed out in another tab: this tab reloads so its saved copy is cleared too.
  if (!user && S.user) { try { localStorage.setItem(WIPE_KEY, "1"); } catch (e) {} location.reload(); return; }
  stopData();
  if (profileUnsub) { profileUnsub(); profileUnsub = null; }
  S.user = user; S.me = null;
  if (!user) { sessionLogged = false; splashChecked = false; homeShown = false; prefs.del("lastActive"); gateSignedOut(); return; }
  showGate([h("h1", { text: "ProCore Toolkit" }), h("p", { class: "lead", text: "Signing in…" })]);
  let gotProfile = false;
  const slow = setTimeout(() => { if (!gotProfile) gateMessage("Can't reach ProCore Toolkit", "Check your connection. The app will continue when it connects.", true); }, 12000);
  profileUnsub = fb.onSnapshot(ref("users", user.uid), { includeMetadataChanges: true }, (snap) => {
    gotProfile = true; clearTimeout(slow);
    // Wait for the server to confirm the profile; reads are refused until it exists there.
    if (snap.metadata.hasPendingWrites) return;
    if (!snap.exists()) {
      if (snap.metadata.fromCache) return; // wait for the server
      gateMessage("No access yet", "Your sign-in works, but you haven't been added to ProCore Toolkit. Ask your admin to add you.", true); return;
    }
    const me = Object.assign({ id: snap.id }, snap.data());
    if (!me.active) { stopData(); S.me = null; gateMessage("Account turned off", "Your admin has turned off this account. Talk to them if you need access.", true); return; }
    if (S.me && !$("app").hidden && JSON.stringify(S.me) === JSON.stringify(me)) return;
    const roleChanged = !S.me || S.me.role !== me.role;
    if (roleChanged) feedRetries = 0;
    S.me = me;
    if (roleChanged) startData();
    showApp();
  }, (e) => { clearTimeout(slow); gateMessage("Can't load your account", errText(e), true); });
}

function stopData() { prCache.clear(); S.prDrill = null; S.unsubs.forEach((u) => u()); S.unsubs = []; S.items = []; S.users = []; S.crews = []; S.jobs = []; S.log = []; S.checkouts = []; S.trucks = []; S.orders = []; S.returns = []; S.ppe = []; S.reports = []; S.sessions = []; S.tools = []; S.toolLoans = []; S.toolsLoaded = false; S.clConfig = undefined; S.ckDefs = []; S.ckRuns = []; S.ckLoaded = false; S.ckRunsLoaded = false; S.ckFill = null; S.ckEdit = null; S.employees = []; S.hr = null; S.jobBook = []; S.jbLoaded = false; S.jbMeta = null; S.cos = []; S.cosLoaded = false; S.incidents = []; S.irLoaded = false; S.sched = []; S.schedLoaded = false; S.ccs = []; S.e1s = []; S.damages = []; S.warranties = []; S.drLoaded = false; S.wrLoaded = false; S.schedOld = {}; S.noticeKnown = null; S.toReqs = []; S.writeUps = []; S.toLoaded = false; S.lb = {}; S.lbLoaded = false; S.employeesLoaded = false; S.alerts = []; S.alertSigns = []; S.alertsLoaded = false; S.alertSignsLoaded = false; S.subJobs = []; S.subInv = []; S.subJobsLoaded = false; S.subInvLoaded = false; S.jbRaw = {}; stopSjPhotos(); stopTruckLines(); }
let retryTimer = null, feedRetries = 0;
function listen(q, fn) {
  S.unsubs.push(fb.onSnapshot(q, fn, (e) => {
    console.warn(e);
    // A refused feed stops for good. If the account is fine (e.g. it was just created or its role
    // just changed), start the feeds again shortly.
    if (String(e.code).includes("permission")) {
      clearTimeout(retryTimer);
      if (feedRetries < 3) retryTimer = setTimeout(() => { if (S.me && S.me.active) { feedRetries++; startData(); } }, 3000);
      return;
    }
    toast(errText(e));
  }));
}
function startData() {
  stopData();
  if (isSub()) { startSubData(); return; } // subcontractors only get their own jobs and invoices
  if (isLab()) {   // labourers: their own profile records and the crew names, nothing else
    listen(col("crews"), (s) => { S.crews = s.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (a.name || "").localeCompare(b.name || "")); render(); });
    startTimeOffData(); startDamageData(); return;
  }
  if (isAdmin()) startSubData();
  const docs = (snap) => snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
  listen(col("items"), (s) => { S.items = docs(s).map(applyPending); S.loaded = true; render(); });
  listen(col("users"), (s) => { S.users = docs(s); empCrewBackfill(); render(); });
  listen(col("crews"), (s) => { S.crews = docs(s).sort((a, b) => (a.name || "").localeCompare(b.name || "")); if (isAdmin()) { empCrewBackfill(); lbPublishSoon(); } render(); });
  if (isStaff()) listen(col("jobs"), (s) => { S.jobs = docs(s).sort((a, b) => num(b.createdAt) - num(a.createdAt)); render(); });
  else startCrewJobs();
  listen(col("tools"), (s) => { S.tools = docs(s); S.toolsLoaded = true; render(); });
  startChecklistData();
  startAlertData();
  startLeaderData();
  startTimeOffData();
  startOnsiteData();
  startIncidentData();
  startSchedData();
  startFleetData();
  startDamageData();
  startJobBookData();
  startHrData();
  listen(isStaff() ? fb.query(col("toolLoans"), fb.orderBy("at", "desc"), fb.limit(400)) : fb.query(col("toolLoans"), fb.where("uid", "==", S.user.uid)),
    (s) => { S.toolLoans = docs(s).sort((a, b) => b.at - a.at); });
  const truckSort = (a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true });
  listen(isStaff() ? col("trucks") : fb.query(col("trucks"), fb.where("assignedUid", "==", S.user.uid)),
    (s) => { S.trucks = docs(s).sort(truckSort); render(); });
  if (isStaff()) {
    listen(fb.query(col("log"), fb.orderBy("at", "desc"), fb.limit(400)), (s) => { S.log = docs(s); if (S.view === "log") render(); });
    listen(fb.query(col("checkouts"), fb.orderBy("at", "desc"), fb.limit(300)), (s) => { S.checkouts = docs(s); render(); });
    listen(fb.query(col("orders"), fb.orderBy("createdAt", "desc"), fb.limit(150)), (s) => { S.orders = docs(s); render(); });
    listen(fb.query(col("returns"), fb.orderBy("at", "desc"), fb.limit(200)), (s) => { S.returns = docs(s); render(); });
    listen(fb.query(col("ppeIssues"), fb.orderBy("at", "desc"), fb.limit(500)), (s) => { S.ppe = docs(s); if (S.view === "admin") render(); });
    if (isAdmin()) listen(fb.query(col("reports"), fb.orderBy("at", "desc"), fb.limit(200)), (s) => { S.reports = docs(s); render(); });
    if (isAdmin()) listen(fb.query(col("sessions"), fb.orderBy("at", "desc"), fb.limit(500)), (s) => { S.sessions = docs(s); if (S.view === "admintools" && S.atTab === "activity") render(); });
  } else {
    listen(fb.query(col("checkouts"), fb.where("foremanUid", "==", S.user.uid)), (s) => { S.checkouts = docs(s).sort((a, b) => b.at - a.at); render(); });
  }
}

function showApp() {
  if (mustChangePass()) { gateNewPassword(); return; }
  $("gate").hidden = true; $("app").hidden = false;
  setMeAvatar();
  if (!homeShown) { homeShown = true; S.view = "home"; autoSaveSheets(); } // the app opens on Home
  if (!allowedViews().includes(S.view)) S.view = "home";
  if (S.view === "clfill" && !S.ckFill) S.view = "checklist";
  if (S.view === "cledit" && !S.ckEdit) S.view = "admintools";
  render();
  if (isSub()) { ensureAgreement(); setTimeout(logAppOpen, 800); return; }
  if (isLab()) { ensureAgreement(); setTimeout(logAppOpen, 800); setTimeout(wuMaybeForce, 1600); setTimeout(() => toMaybePrompt(), 3600); return; }
  if (!splashChecked) { splashChecked = true; maybeSplashOnOpen(); }
  ensureAgreement();
  offerOldImport();
  setTimeout(showWhatsNewOnce, 1500);
  setTimeout(logAppOpen, 800);
  setTimeout(() => clMaybePrompt(), 2600);
  setTimeout(alertsMaybeForce, 1200); alertBadge(); setTimeout(wuMaybeForce, 1600);
  setTimeout(lbMaybeCelebrate, 3000);
  setTimeout(() => toMaybePrompt(), 3600);
  setTimeout(() => coMaybePrompt(), 3900);
  clScheduleMidnight();
}

/* ================================================================
   Navigation
   ================================================================ */
const ICONS = {
  home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  items: '<path d="M21 8 12 3 3 8v8l9 5 9-5V8z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
  cart: '<path d="M3 4h2l2.4 11.2a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.5L21 8H6"/><circle cx="10" cy="20" r="1.3"/><circle cx="17" cy="20" r="1.3"/>',
  history: '<path d="M9 4h6a2 2 0 0 1 2 2v14l-5-3-5 3V6a2 2 0 0 1 2-2z"/>',
  log: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  admin: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  trucks: '<path d="M2 6h12v10H2zM14 9h4.5L22 12.5V16h-8"/><circle cx="6" cy="17.5" r="1.8"/><circle cx="17.5" cy="17.5" r="1.8"/>',
  tools: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.2L3 17.8V21h3.2l6.3-6.3a4 4 0 0 0 5.2-5.4l-2.6 2.6-2.5-.5-.5-2.5z"/>',
};
function allowedViews() {
  if (isSub()) return ["home", "subjobs", "subinv", "subjob"];
  if (isLab()) return ["home"];
  if (isStaff()) return ["home", "items", "cart", "history", "trucks", "tools", "log", "admin", "checklist", "clfill", "leaders", "onsite", "schedule", "mytruck"].concat(isAdmin() ? ["subjob", "prodrep", "jobview", "checkadmin", "cledit", "employees", "crews", "admintools", "joblist"] : []);
  return ["home", "items", "cart", "history", "tools", "checklist", "clfill", "leaders", "onsite", "schedule", "mytruck"];
}
// The Stockroom's bottom bar / sidebar, unchanged. Home (the Toolkit main screen) sits above it.
const SECTION_VIEWS = ["prodrep", "jobview", "subjob", "subjobs", "subinv", "checklist", "clfill", "cledit", "checkadmin", "employees", "crews", "leaders", "admintools", "onsite", "joblist", "schedule", "mytruck"]; // Toolkit sections outside the Stockroom: no Stockroom bar
function navViews() { return allowedViews().filter((v) => v !== "home" && !SECTION_VIEWS.includes(v)); }
const VIEW_LABEL = { home: "Home", items: "Items", cart: "Checkout", history: "History", trucks: "Trucks", tools: "Tools", log: "Activity", admin: isAdminLabel() };
function isAdminLabel() { return "Admin"; }
// Desktop (1100px and wider, with a mouse or trackpad): the sidebar lists every Toolkit section, with the open section's pages under it.
const DESK_MQ = window.matchMedia("(min-width: 1100px) and (pointer: fine)");
DESK_MQ.addEventListener("change", () => render());
const SECTION_OF = { prodrep: "admintools", jobview: "admintools", subjob: "admintools", checklist: "checklist", clfill: "checklist", cledit: "admintools", checkadmin: "admintools", employees: "admintools", crews: "admintools", joblist: "admintools", admintools: "admintools", onsite: "onsite", schedule: "schedule", mytruck: "mytruck", leaders: "leaders" };
function curSection() {
  if (S.view === "home") return "home";
  if (S.view === "mytruck" && S.fleetTruck) return "admintools";
  if (S.view === "clfill" && S.ckFill && S.ckFill.preview) return "admintools";
  return SECTION_OF[S.view] || "stockroom";
}
function atToolActive(x) {
  if (x.key === "joblist" && S.view === "jobview") return true;
  if (["employees", "crews", "joblist", "checkadmin", "prodrep"].includes(x.key)) return S.view === x.key;
  if (x.key === "subjobs") return (S.view === "admintools" && S.atTab === "subjobs") || S.view === "subjob";
  if (x.key === "checklists") return (S.view === "admintools" && S.atTab === "checklists") || S.view === "cledit" || (S.view === "clfill" && S.ckFill && S.ckFill.preview);
  if (x.key === "trucks") return (S.view === "admintools" && S.atTab === "trucks") || (S.view === "mytruck" && !!S.fleetTruck);
  return S.view === "admintools" && S.atTab === x.key;
}
function renderDeskNav() {
  const box = $("deskNav"); if (!box) return;
  if (!DESK_MQ.matches || !S.me) { box.replaceChildren(); return; }
  const cur = curSection();
  const tagEl = (t) => t ? el("span", "dn-tag " + t[0], t[1]) : null;
  const top = (key, label, onclick, tag) => h("button", { type: "button", class: "dn-item", "aria-current": cur === key ? "page" : null, onclick },
    h("span", { class: "dn-ic" }, homeIcon(key)), el("span", "dn-l", label), tagEl(tag));
  const sub = (label, onclick, active, tag) => h("button", { type: "button", class: "dn-sub", "aria-current": active ? "page" : null, onclick }, el("span", "dn-l", label), tagEl(tag));
  const out = [top("home", "Home", () => go("home"))];
  if (isLab()) { box.replaceChildren(...out); return; }
  if (isSub()) { subSections().forEach((x) => out.push(h("button", { type: "button", class: "dn-item", "aria-current": S.view === x.key || (S.view === "subjob" && x.key === "subjobs") ? "page" : null, onclick: x.go }, h("span", { class: "dn-ic" }, homeIcon(x.key)), el("span", "dn-l", x.name), tagEl(x.tag)))); box.replaceChildren(...out); return; }
  for (const sct of toolkitSections()) {
    out.push(top(sct.key, sct.name, sct.go, sct.key === cur ? null : sct.tag));
    if (sct.key === "stockroom" && cur === "stockroom") {
      out.push(h("div", { class: "dn-subs" }, ...navViews().map((v) => {
        const label = v === "admin" ? (isAdmin() ? "Admin" : "Manage") : v === "cart" && S.cartMode === "return" && isStaff() ? "Return" : VIEW_LABEL[v];
        const n = v === "cart" ? cartCount() : v === "tools" && isStaff() ? damagedCount() : 0;
        return sub(label, () => go(v), S.view === v, n ? ["acc", String(n)] : null);
      })));
    }
    if (sct.key === "admintools" && cur === "admintools") {
      const subs = h("div", { class: "dn-subs" });
      atToolGroups().filter(([g]) => g !== "Stockroom").forEach(([g, tools]) => {
        subs.append(el("div", "dn-group", g), ...tools.map((x) => sub(x.name, x.open, atToolActive(x), x.tag)));
      });
      out.push(subs);
    }
    if (sct.key === "mytruck" && cur === "mytruck") {
      out.push(h("div", { class: "dn-subs" }, ...MT_TABS.map(([k, l]) => sub(l, () => { S.mtTab = k; S.mtQ = ""; go("mytruck"); }, (MT_TABS.some(([kk]) => kk === S.mtTab) ? S.mtTab : "truck") === k))));
    }
  }
  box.replaceChildren(...out);
}
function renderTabs() {
  renderDeskNav();
  const foot = $("sideFoot");
  if (foot) foot.replaceChildren(h("b", { text: S.me.name }), el("span", null, ROLE_LABEL[S.me.role] || ""), h("div", { style: "margin-top:6px" }, "Press ", h("kbd", { text: "/" }), " to search, ", h("kbd", { text: "Esc" }), " to close"));
  const tabs = $("tabs"); tabs.replaceChildren();
  for (const v of navViews()) {
    const label = v === "admin" ? (isAdmin() ? "Admin" : "Manage") : v === "cart" && S.cartMode === "return" && isStaff() ? "Return" : VIEW_LABEL[v];
    const b = h("button", { type: "button", "aria-current": S.view === v ? "page" : null, onclick: () => go(v) });
    b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICONS[v]}</svg>`;
    b.append(el("span", null, label));
    if (v === "cart" && cartCount()) b.append(el("span", "badge", String(cartCount())));
    if (v === "tools" && isStaff() && damagedCount()) b.append(el("span", "badge", String(damagedCount())));
    tabs.append(b);
  }
}
let lastView = null, sigBusy = false;
function go(v) {
  if (v === "trucks" && S.me && !isStaff()) { v = "mytruck"; S.mtTab = S.mtTab || "inventory"; S.fleetTruck = null; } // foremen manage their truck in My Truck
  if (S.view === "cledit" && v !== "cledit" && v !== "clfill" && S.ckEdit && S.ckEdit.dirty && !confirm("Leave the checklist builder without saving your changes?")) return;
  if (S.view === "cledit" && v !== "clfill") S.ckEdit = null;
  if (v === "trucks" && S.view === "trucks") S.truckId = null; S.view = v; prefs.set("view", v); window.scrollTo(0, 0); render(); }

function render() {
  if (!S.me || $("app").hidden) return;
  // Don't rebuild the screen under someone who is typing or signing; just refresh what's safe.
  const ae = document.activeElement;
  const inApp = ae && $("app").contains(ae);
  const textEntry = inApp && ((ae.tagName === "INPUT" && !/^(checkbox|radio|button|submit)$/.test(ae.type)) || ae.tagName === "TEXTAREA");
  const choosing = inApp && ae.tagName === "SELECT" && S.view !== "admin"; // admin's month picker must refresh
  // The checklist form and builder manage their own screen; data changes don't rebuild them.
  if ((S.view === "clfill" || S.view === "cledit") && S.view === lastView) { renderTabs(); return; }
  if ((textEntry || choosing || sigBusy) && S.view === lastView) {
    renderTabs();
    if (S.view === "items") renderItemList();
    else if (S.view === "log") drawLog();
    else if (S.view === "tools") drawToolList();
    return;
  }
  lastView = S.view;
  document.body.classList.toggle("on-home", S.view === "home");
  document.body.classList.toggle("in-section", SECTION_VIEWS.includes(S.view));
  document.body.dataset.view = S.view;
  document.body.classList.toggle("is-sub", isSub());
  document.body.classList.toggle("is-lab", isLab());
  renderTabs();
  $("offline").hidden = navigator.onLine !== false;
  $("addBtn").hidden = !(S.view === "items" && isStaff());
  const extra = $("headerExtra"); extra.replaceChildren();
  const view = $("view");
  const keepScroll = window.scrollY;
  if (isAdmin() && ["employees", "crews", "joblist", "checkadmin", "prodrep"].includes(S.view) && !(S.view === "employees" && S.empId)) extra.append(h("button", { class: "linkish at-back", type: "button", onclick: () => { S.atTab = null; go("admintools"); } }, "‹ Admin Tools"));
  ({ prodrep: renderProdReports, jobview: renderJobView, subjob: renderSubJob, subjobs: renderSubJobs, subinv: renderSubInvoices, home: renderHome, items: renderItems, cart: renderCart, history: renderHistory, trucks: renderTrucks, tools: renderTools, log: renderLog, admin: renderAdmin, checklist: renderChecklist, clfill: renderCkFill, cledit: renderCkEditor, checkadmin: renderCheckAdmin, employees: renderEmployees, crews: renderCrews, leaders: renderLeaders, admintools: renderAdminTools, onsite: renderOnsite, joblist: renderJobList, schedule: renderSchedule, mytruck: renderMyTruck }[S.view] || renderItems)(view, extra);
  window.scrollTo(0, keepScroll);
}
window.addEventListener("online", render);
// Late check-ins and arrival reminders change with the clock, not just with data: refresh once a minute.
setInterval(() => { const ae = document.activeElement; if (S.me && $("sheet").hidden && !(ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) && (S.view === "home" || S.view === "subjob" || S.view === "subjobs" || (S.view === "admintools" && S.atTab === "subjobs"))) render(); }, 60e3); window.addEventListener("offline", render);

/* ================================================================
   Items
   ================================================================ */
// Quick +/- taps are grouped per item for 1.5 s so the log shows one entry, not ten.
const pendingAdj = new Map();
function applyPending(it) { const p = pendingAdj.get(it.id); return p ? Object.assign({}, it, { qty: round(num(it.qty) + p.delta) }) : it; }
function quickAdjust(it, delta) {
  const cur = itemById(it.id); if (!cur) return;
  if (num(cur.qty) + delta < 0) return;
  const p = pendingAdj.get(it.id) || { delta: 0, timer: null, base: Object.assign({}, cur, { qty: round(num(cur.qty)) }) };
  p.delta = round(p.delta + delta); cur.qty = round(num(cur.qty) + delta);
  clearTimeout(p.timer);
  p.timer = setTimeout(() => flushAdjust(it.id), 1500);
  pendingAdj.set(it.id, p);
  render();
}
function flushAdjust(id) {
  const p = pendingAdj.get(id); pendingAdj.delete(id);
  if (!p || !p.delta) return;
  const base = Object.assign({}, p.base, { qty: round(num(p.base.qty)) });
  const b = fb.writeBatch(db);
  b.update(ref("items", id), { qty: fb.increment(p.delta), updatedAt: Date.now() });
  addLog(b, logEntry(p.delta > 0 ? "stock_in" : "stock_out", base, p.delta));
  commit(b, "Couldn't save the count.");
}
window.addEventListener("pagehide", () => [...pendingAdj.keys()].forEach(flushAdjust));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") [...pendingAdj.keys()].forEach(flushAdjust); });

function renderItems(view, extra) {
  $("viewTitle").textContent = "Stockroom";
  const items = S.items;
  const cats = [...new Set(items.map((i) => (i.category || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (S.filter.startsWith("cat:") && !cats.includes(S.filter.slice(4))) S.filter = "all";
  const lowCount = items.filter((i) => level(i) !== "ok").length;

  const search = h("input", { type: "search", placeholder: "Search items, barcode, supplier", value: S.q, autocomplete: "off", "aria-label": "Search" });
  search.addEventListener("input", (e) => { S.q = e.target.value; renderItemList(); });
  const sort = h("select", { "aria-label": "Sort" }, ...[["name", "A–Z"], ["qty", "Lowest qty"], ["recent", "Recent"]].map(([v, l]) => h("option", { value: v, selected: S.sort === v }, l)));
  sort.addEventListener("change", (e) => { S.sort = e.target.value; prefs.set("sort", S.sort); renderItemList(); });
  const chips = el("div", "chips");
  const mk = (key, label, n) => {
    const b = h("button", { class: "chip", type: "button", "aria-pressed": String(S.filter === key), onclick: () => { S.filter = S.filter === key ? "all" : key; render(); } }, label, el("span", "n", String(n)));
    chips.append(b);
  };
  mk("all", "All", items.length); mk("low", "Needs reorder", lowCount);
  cats.forEach((c) => mk("cat:" + c, c, items.filter((i) => (i.category || "").trim() === c).length));
  extra.append(h("div", { class: "toolbar" }, search, sort), chips);

  view.replaceChildren();
  if (isStaff()) {
    view.append(h("section", { class: "summary", "aria-label": "Totals" },
      h("div", {}, el("div", "k", "Items"), el("div", "v", items.length.toLocaleString())),
      h("div", {}, el("div", "k", "Units"), el("div", "v", (() => { const u = items.reduce((s, i) => s + num(i.qty), 0); return u >= 1000 ? Math.round(u).toLocaleString() : fmtQty(u); })())),
      h("div", {}, el("div", "k", "Reorder"), el("div", "v" + (lowCount ? " warn" : ""), String(lowCount))),
      h("div", {}, el("div", "k", "Value"), el("div", "v", money(items.reduce((s, i) => s + num(i.qty) * num(i.cost), 0), 0)))));
  }
  if (isStaff()) {
    const due = S.trucks.filter((t) => t.active !== false && (() => { const st = truckServiceState(t); return st && (st.state === "overdue" || st.state === "due"); })());
    if (due.length) view.append(h("button", { class: "reorder-banner svc", type: "button", onclick: () => { S.truckId = due.length === 1 ? due[0].id : null; go("trucks"); } },
      h("span", {}, h("b", { text: `${due.length} truck${due.length === 1 ? " needs" : "s need"} service` }), el("span", "t2", due.map((t) => t.name).join(", "))), el("span", "chev", "›")));
    const ready = reorderCandidates().length;
    if (ready) view.append(h("button", { class: "reorder-banner", type: "button", onclick: () => { S.adminTab = "orders"; go("admin"); } },
      h("span", {}, h("b", { text: `${ready} item${ready === 1 ? "" : "s"} to reorder` }), el("span", "t2", "Grouped by supplier, ready to send")), el("span", "chev", "›")));
  }
  if (isStaff()) { const np = photosNeeded("items").length;
    if (np) view.append(h("button", { class: "reorder-banner photo-banner", type: "button", onclick: () => openPhotoMode("items") },
      h("span", {}, h("b", { text: `${np} item${np === 1 ? "" : "s"} without a photo` }), el("span", "t2", "Walk the shelves: tap, snap, next")), el("span", "chev", "›"))); }
  view.append(h("p", { class: "status", id: "itemStatus" }), h("div", { class: "list", id: "itemList" }));
  renderItemList();

  const fill = (id, vals) => $(id).replaceChildren(...vals.map((v) => h("option", { value: v })));
  fill("catList", cats);
  fill("locList", [...new Set(items.map((i) => (i.location || "").trim()).filter(Boolean))].sort());
  fill("supList", [...new Set(items.map((i) => (i.supplier || "").trim()).filter(Boolean))].sort());
}
function renderItemList() {
  const list = $("itemList"); if (!list) return; list.replaceChildren();
  const items = S.items;
  if (!S.loaded) { $("itemStatus").textContent = "Loading items…"; return; }
  if (!items.length) {
    $("itemStatus").textContent = "";
    list.append(h("div", { class: "empty" }, h("h2", { text: "No items yet" }),
      h("p", { text: isStaff() ? "Tap Add item to record your first material or tool, or import your old Stockroom backup from Admin > Data." : "Your stockroom staff haven't added any items yet." })));
    return;
  }
  const q = S.q;
  const view = items.filter((i) => {
    if (S.filter === "low" && level(i) === "ok") return false;
    if (S.filter.startsWith("cat:") && (i.category || "").trim() !== S.filter.slice(4)) return false;
    return matches([i.name, i.sku, i.barcode, i.supplier, i.location, i.category, i.notes], q);
  });
  const byName = (a, b) => (a.name || "").localeCompare(b.name || "");
  if (S.sort === "qty") view.sort((a, b) => num(a.qty) - num(b.qty) || byName(a, b));
  else if (S.sort === "recent") view.sort((a, b) => num(b.updatedAt) - num(a.updatedAt));
  else view.sort(byName);
  $("itemStatus").textContent = view.length === items.length ? "" : `Showing ${view.length} of ${items.length}`;
  if (!view.length) { list.append(h("div", { class: "empty" }, h("p", { text: "Nothing matches that search or filter." }))); return; }

  for (const it of view) {
    const lv = level(it);
    const card = el("div", "card" + (lv === "ok" ? "" : " " + lv) + (it.photo ? "" : " nophoto"));
    if (it.photo) {
      const tb = h("button", { class: "thumb", type: "button", "aria-label": "Open " + (it.name || "item"), onclick: () => openItemDetail(it.id) });
      tb.append(h("img", { class: "thumb", src: it.photo, alt: "", loading: "lazy" })); card.append(tb);
    }
    const meta = el("div", "meta");
    if (lv === "out") meta.append(el("span", "tag out", "Out"));
    else if (lv === "low") meta.append(el("span", "tag low", "Reorder"));
    if (isStaff() && onOrder(it.id) > 0) meta.append(el("span", "tag acc", `${fmtQty(onOrder(it.id))} on order`));
    if (it.sku) meta.append(el("span", "sku", it.sku));
    if (it.location) meta.append(el("span", null, it.location));
    if (it.category) meta.append(el("span", null, it.category));
    card.append(h("button", { class: "info", type: "button", onclick: () => openItemDetail(it.id) }, el("div", "name", it.name || "Untitled"), meta));

    if (isStaff()) {
      const st = el("div", "stepper");
      st.append(h("button", { type: "button", "aria-label": "Remove one", onclick: () => quickAdjust(it, -1) }, "−"),
        h("div", { class: "qty" }, fmtQty(num(it.qty)), el("small", null, it.unit || "pcs")),
        h("button", { type: "button", "aria-label": "Add one", onclick: () => quickAdjust(it, 1) }, "+"));
      card.append(st);
    } else {
      const inCart = S.cart[it.id] > 0;
      card.append(h("div", { class: "take" },
        h("div", { class: "qty" }, fmtQty(num(it.qty)), el("small", null, it.unit || "pcs")),
        h("button", { class: "add-btn" + (inCart ? " in" : ""), type: "button", onclick: () => openItemDetail(it.id) }, inCart ? `In cart (${fmtQty(S.cart[it.id])})` : "Take")));
    }
    list.append(card);
  }
}

// ---------- item detail ----------
function openSheet(nodes) { $("sheetBody").replaceChildren(el("div", "grip"), ...nodes.flat().filter((n) => n != null && n !== false)); $("sheet").hidden = false; $("sheetBody").scrollTop = 0; }
function closeSheet() { $("sheet").hidden = true; }
$("sheet").addEventListener("click", (e) => { if (e.target === $("sheet")) closeSheet(); });

function openItemDetail(id) {
  const it = itemById(id); if (!it) return;
  const lv = level(it);
  let take = S.cart[id] > 0 ? S.cart[id] : 1;
  const takeQty = h("div", { class: "qty" }, fmtQty(take));
  const setTake = (v) => { take = Math.max(1, round(v)); takeQty.textContent = fmtQty(take); };
  const kv = h("dl", { class: "kv" });
  const add = (k, v) => { if (v != null && v !== "") kv.append(h("dt", { text: k }), h("dd", { text: String(v) })); };
  add("In stock", `${fmtQty(num(it.qty))} ${it.unit || "pcs"}` + (lv === "out" ? " (out)" : lv === "low" ? " (reorder)" : ""));
  add("Location", it.location); add("Category", it.category); add("SKU", it.sku); add("Barcode", it.barcode); add("Supplier", it.supplier);
  if (it.cost != null) add("Cost", money(it.cost) + " per " + (it.unit || "pcs"));
  if (isStaff() && it.min != null) add("Reorder at", fmtQty(it.min));
  add("Notes", it.notes);

  const nodes = [];
  if (it.photo) nodes.push(h("img", { class: "detail-photo", src: it.photo, alt: "" }));
  nodes.push(h("h2", { text: it.name || "Untitled" }), kv);
  const sds = sdsFor(it);
  if (sds) nodes.push(h("button", { class: "sds-item-btn", type: "button", onclick: () => openSdsDetail(sds, () => openItemDetail(id)) },
    homeIcon("safety"), h("span", { class: "sds-row-main" }, el("b", null, "Safety Data Sheet"), el("small", null, sds.link ? "Linked sheet" : (sds.hazards || []).slice(0, 2).join(" · "))), sdsSignalTag(sds), el("span", "chev", "›")));
  nodes.push(h("div", { class: "take-row" },
    h("div", { class: "stepper sm" },
      h("button", { type: "button", "aria-label": "Fewer", onclick: () => setTake(take - 1) }, "−"), takeQty,
      h("button", { type: "button", "aria-label": "More", onclick: () => setTake(take + 1) }, "+")),
    h("button", { class: "primary", type: "button", onclick: () => {
      S.cart[id] = take; saveCart(); closeSheet(); render();
      toast(`${fmtQty(take)} ${it.unit || "pcs"} added to checkout`);
    } }, S.cart[id] > 0 ? "Update checkout" : "Add to checkout")));
  if (S.cart[id] > 0) nodes.push(h("button", { class: "linkish", type: "button", onclick: () => { delete S.cart[id]; saveCart(); closeSheet(); render(); } }, "Remove from checkout"));
  if (isStaff()) {
    nodes.push(h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", style: "flex:1", onclick: () => { closeSheet(); openItemForm(it); } }, "Edit item")));
    const recent = S.log.filter((l) => l.itemId === id).slice(0, 8);
    if (recent.length) {
      nodes.push(el("div", "section-title", "Recent activity"));
      const rows = el("div", "rows"); recent.forEach((l) => rows.append(logRow(l))); nodes.push(rows);
    }
  }
  openSheet(nodes);
}

// ---------- item editor (staff) ----------
const F = ["name", "barcode", "sku", "supplier", "category", "location", "unit", "qty", "min", "cost", "notes"];
let formPhoto = null;
function showPhoto(src) {
  formPhoto = src || null;
  $("photoPreview").hidden = !formPhoto; $("photoEmpty").hidden = !!formPhoto;
  if (formPhoto) $("photoPreview").src = formPhoto; else $("photoPreview").removeAttribute("src");
  $("photoBtn").textContent = formPhoto ? "Change photo" : "Add photo";
  $("photoRm").hidden = !formPhoto;
}
function shrinkImage(file, max) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); res(c.toDataURL("image/jpeg", 0.75));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("bad image")); };
    img.src = url;
  });
}
$("photoBtn").onclick = () => $("photoFile").click();
$("photoRm").onclick = () => showPhoto(null);
$("photoFile").addEventListener("change", async (e) => {
  const f = e.target.files && e.target.files[0]; e.target.value = "";
  if (!f) return;
  try { showPhoto(await shrinkImage(f, 800)); } catch (err) { toast("Couldn't read that photo. Try another one."); }
});

function fillSdsField(it) {
  const sel = $("f-sds");
  if (!sel.options.length) {
    sel.append(h("option", { value: "auto" }, "Automatic (match by name)"));
    const g = h("optgroup", { label: "Sheets in the app" });
    SDS_LIBRARY.slice().sort((a, b) => a.name.localeCompare(b.name)).forEach((s) => g.append(h("option", { value: s.id }, s.name)));
    sel.append(g, h("option", { value: "link" }, "Link to a sheet on the web…"), h("option", { value: "none" }, "Not needed for this item"));
    sel.addEventListener("change", sdsFieldHint); $("f-name").addEventListener("input", sdsFieldHint);
  }
  sel.value = it && it.sdsId && (SDS_BY_ID[it.sdsId] || it.sdsId === "none") ? it.sdsId : it && it.sdsUrl ? "link" : "auto";
  $("f-sdsUrl").value = (it && it.sdsUrl) || "";
  sdsFieldHint();
}
function sdsFieldHint() {
  const v = $("f-sds").value; $("f-sdsUrl").hidden = v !== "link";
  let t = "";
  if (v === "auto") { const m = SDS_LIBRARY.find((s) => s.re.test($("f-name").value)); t = m ? "Matched: " + m.name : MAY_NEED_SDS.test($("f-name").value) ? "No sheet matches this name. Pick one, add a link, or choose Not needed." : "No sheet. Fine for tools and hardware."; }
  else if (v === "link") t = "Paste the manufacturer's SDS web address. It opens when there's signal.";
  else if (v === "none") t = "This item won't show as needing a sheet.";
  $("f-sdsHint").textContent = t;
}
function openItemForm(it, preset) {
  S.editing = it ? it.id : null;
  showPhoto(it ? it.photo : null);
  $("itemFormTitle").textContent = it ? "Edit item" : "Add item";
  $("itemDelBtn").hidden = !it; $("itemDelBtn").classList.remove("confirm"); $("itemDelBtn").textContent = "Delete";
  $("itemFormError").hidden = true;
  F.forEach((k) => { const v = it ? it[k] : (k === "qty" ? 0 : ""); $("f-" + k).value = v == null ? "" : v; });
  $("f-ppe").checked = !!(it && it.ppe);
  fillSdsField(it);
  if (!it && S.filter.startsWith("cat:")) $("f-category").value = S.filter.slice(4);
  if (preset) Object.keys(preset).forEach((k) => {
    if (k === "photo") { if (preset.photo) showPhoto(preset.photo); }
    else if (F.includes(k) && preset[k] != null && preset[k] !== "") $("f-" + k).value = preset[k];
  });
  $("itemSheet").hidden = false;
  if (!it && !(preset && preset.name)) setTimeout(() => $("f-name").focus(), 60);
}
function closeItemForm() { $("itemSheet").hidden = true; S.editing = null; }
$("itemCancelBtn").onclick = closeItemForm;
$("addBtn").onclick = () => openItemForm(null);
$("safetyBtn").onclick = () => openSafety();
$("alertBtn").onclick = () => openAlerts();
$("homeBtn").onclick = () => go("home");
$("itemSheet").addEventListener("click", (e) => { if (e.target === $("itemSheet")) closeItemForm(); });

$("itemForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("f-name").value.trim();
  if (!name) { $("itemFormError").textContent = "Give the item a name."; $("itemFormError").hidden = false; return; }
  const optNum = (k) => { const v = $("f-" + k).value.trim(); return v === "" ? null : Math.max(0, num(v)); };
  const existing = S.editing ? itemById(S.editing) : null;
  if (existing) flushAdjust(existing.id);
  const data = {
    name, barcode: $("f-barcode").value.trim(), sku: $("f-sku").value.trim(), supplier: $("f-supplier").value.trim(),
    photo: formPhoto, ppe: $("f-ppe").checked, category: $("f-category").value.trim(), location: $("f-location").value.trim(),
    unit: $("f-unit").value.trim() || "pcs", min: optNum("min"), cost: optNum("cost"), notes: $("f-notes").value.trim(), updatedAt: Date.now(),
  };
  const sdsChoice = $("f-sds").value, sdsLink = $("f-sdsUrl").value.trim();
  if (sdsChoice === "link" && !/^https?:\/\/\S+$/i.test(sdsLink)) { $("itemFormError").textContent = "Paste the web address of the SDS (starting with https://), or pick another option."; $("itemFormError").hidden = false; return; }
  data.sdsId = sdsChoice === "auto" || sdsChoice === "link" ? (existing ? fb.deleteField() : null) : sdsChoice;
  data.sdsUrl = sdsChoice === "link" ? sdsLink : (existing ? fb.deleteField() : null);
  if (!existing) { if (data.sdsId == null) delete data.sdsId; if (data.sdsUrl == null) delete data.sdsUrl; }
  const newQty = optNum("qty") || 0;
  const b = fb.writeBatch(db);
  if (existing) {
    const diff = round(newQty - num(existing.qty));
    // Quantity changes go through increment so they don't overwrite a checkout made at the same time.
    b.update(ref("items", existing.id), Object.assign({}, data, diff ? { qty: fb.increment(diff) } : {}));
    const changed = Object.keys(data).filter((k) => !["updatedAt", "photo", "sdsId", "sdsUrl"].includes(k) && String(existing[k] ?? "") !== String(data[k] ?? ""));
    const oldSds = existing.sdsId || (existing.sdsUrl ? "link:" + existing.sdsUrl : ""), newSds = sdsChoice === "auto" ? "" : sdsChoice === "link" ? "link:" + sdsLink : sdsChoice;
    if (oldSds !== newSds) changed.push("SDS");
    if (formPhoto !== (existing.photo || null)) changed.push("photo");
    if (changed.length) addLog(b, logEntry("edit", Object.assign({}, existing, { name }), null, { fields: changed }));
    if (diff) addLog(b, logEntry("count", Object.assign({}, existing, { name, cost: data.cost }), diff, { note: "Quantity corrected in item editor" }));
  } else {
    const r = newRef("items");
    b.set(r, Object.assign({ createdAt: Date.now(), qty: newQty }, data));
    addLog(b, logEntry("create", { id: r.id, name, qty: 0, cost: data.cost }, newQty));
  }
  commit(b, "Couldn't save the item.");
  closeItemForm(); toast(existing ? "Saved" : "Added " + name);
});
$("itemDelBtn").onclick = () => {
  const btn = $("itemDelBtn");
  if (!btn.classList.contains("confirm")) { btn.classList.add("confirm"); btn.textContent = "Tap again to delete"; return; }
  const it = itemById(S.editing); if (!it) return;
  const b = fb.writeBatch(db);
  b.delete(ref("items", it.id));
  addLog(b, logEntry("delete", it, null, { qtyAtDelete: num(it.qty) }));
  commit(b, "Couldn't delete.");
  delete S.cart[it.id]; saveCart();
  closeItemForm(); toast("Deleted");
};

/* ================================================================
   Checkout (cart + signature)
   ================================================================ */
let sig = null;
function renderCart(view) {
  if (isStaff() && S.cartMode === "return") return renderReturn(view);
  renderTakeOut(view);
  if (isStaff()) view.prepend(cartModeSwitch());
}
function cartModeSwitch() {
  const seg = h("div", { class: "seg mode-switch", role: "tablist" });
  [["out", "Take out"], ["return", "Return"]].forEach(([k, l]) => seg.append(h("button", { class: "chip", type: "button", "aria-pressed": String(S.cartMode === k), onclick: () => { S.cartMode = k; window.scrollTo(0, 0); render(); } }, l)));
  return seg;
}
function renderTakeOut(view) {
  $("viewTitle").textContent = "Checkout";
  view.replaceChildren();
  const lines = Object.keys(S.cart).filter((id) => S.cart[id] > 0).map((id) => ({ it: itemById(id), id, qty: S.cart[id] }));
  const missing = lines.filter((l) => !l.it);
  if (missing.length && S.loaded) { missing.forEach((l) => delete S.cart[l.id]); saveCart(); }
  const valid = lines.filter((l) => l.it);
  if (!valid.length) {
    view.append(h("div", { class: "empty" }, h("h2", { text: "Nothing selected" }),
      h("p", { text: "Go to Items, tap Take (or open an item) and choose how many. Everything you pick shows up here to sign for." }),
      h("button", { class: "secondary", type: "button", onclick: () => go("items") }, "Browse items")));
    return;
  }
  const f = S.checkoutForm;
  const rows = el("div", "rows");
  let total = 0;
  for (const l of valid) {
    const cost = num(l.it.cost) * l.qty; total += cost;
    const over = l.qty > num(l.it.qty);
    const qtyEl = h("div", { class: "qty" }, fmtQty(l.qty), el("small", null, l.it.unit || "pcs"));
    rows.append(h("div", { class: "cart-line" },
      h("div", { style: "min-width:0" }, el("div", "t1 name", l.it.name),
        h("div", { class: "sub" }, `${fmtQty(num(l.it.qty))} in stock · ${l.it.cost != null ? money(cost) : "no price"}`),
        over ? h("div", { class: "sub warn", text: "More than is in stock" }) : null),
      h("div", { class: "stepper sm" },
        h("button", { type: "button", "aria-label": "Fewer", onclick: () => { const v = round(l.qty - 1); if (v <= 0) delete S.cart[l.id]; else S.cart[l.id] = v; saveCart(); render(); } }, "−"),
        qtyEl,
        h("button", { type: "button", "aria-label": "More", onclick: () => { S.cart[l.id] = round(l.qty + 1); saveCart(); render(); } }, "+"))));
  }
  rows.append(h("div", { class: "cart-total" }, el("span", null, `${valid.length} item${valid.length === 1 ? "" : "s"}`), el("span", "amt", money(total))));
  // Two columns on tablets: materials on the left, details and signature on the right.
  const colA = el("div", "col"), colB = el("div", "col");
  view.append(h("div", { class: "split" }, colA, colB));
  colA.append(el("div", "section-title", "Materials"), rows);

  // Who / crew / job
  const crews = S.crews.filter((c) => c.active !== false);
  const jobs = S.jobs.filter((j) => j.active !== false);
  if (!f.crewId && S.me.crewId && crews.some((c) => c.id === S.me.crewId)) f.crewId = S.me.crewId;
  if (!isStaff()) f.foremanUid = S.user.uid;
  const card = el("div", "form-card");
  if (isStaff()) {
    const people = S.users.filter((u) => u.active).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    const sel = h("select", { id: "co-who" }, h("option", { value: "" }, "Choose a person…"),
      ...people.map((u) => h("option", { value: u.id, selected: f.foremanUid === u.id }, `${u.name} (${ROLE_LABEL[u.role] || u.role})`)));
    sel.addEventListener("change", (e) => {
      f.foremanUid = e.target.value; const u = userById(f.foremanUid);
      if (u && u.crewId && !f.crewId) { f.crewId = u.crewId; const cs = $("co-crew"); if (cs) cs.value = u.crewId; }
      setSigName();
      const tp = $("co-truck"); if (tp && !f.truckId) tp.value = autoTruckId(f) || "__none";
    });
    card.append(h("label", {}, "Who is taking the materials?", sel));
  } else {
    card.append(h("label", {}, "Taken by", h("input", { value: S.me.name, disabled: true })));
  }
  const crewSel = h("select", { id: "co-crew" }, h("option", { value: "" }, crews.length ? "Choose a crew…" : "No crews set up yet"),
    ...crews.map((c) => h("option", { value: c.id, selected: f.crewId === c.id }, c.name)));
  crewSel.addEventListener("change", (e) => (f.crewId = e.target.value));
  card.append(h("label", {}, "Crew", crewSel));
  card.append(truckPicker(f));
  const jobSel = h("select", { id: "co-job" }, h("option", { value: "" }, "Choose a job / PO…"),
    ...jobs.map((j) => h("option", { value: j.id, selected: f.jobId === j.id }, j.po ? `${j.po} · ${j.name}` : j.name)),
    h("option", { value: "__other", selected: f.jobId === "__other" }, "Other (type it in)"));
  const other = h("input", { id: "co-other", placeholder: "Job name or PO number", value: f.jobOther, hidden: f.jobId !== "__other" });
  jobSel.addEventListener("change", (e) => { f.jobId = e.target.value; other.hidden = f.jobId !== "__other"; if (!other.hidden) other.focus(); });
  other.addEventListener("input", (e) => (f.jobOther = e.target.value));
  card.append(h("label", {}, "Job / PO", jobSel, other));
  const note = h("textarea", { id: "co-note", placeholder: "Optional", maxlength: "500" }); note.value = f.note;
  note.addEventListener("input", (e) => (f.note = e.target.value));
  card.append(h("label", {}, "Note", note));
  colB.append(el("div", "section-title", "Details"), card);

  // Signature: the pad is created once and reused, so a re-render never wipes a signature.
  if (!sig) sig = signaturePad();
  const sigName = el("span", "hint");
  function setSigName() { const u = userById(f.foremanUid) || (f.foremanUid === S.user.uid ? S.me : null); sigName.textContent = u ? "Signature of " + u.name : "Signature"; }
  setSigName();
  colB.append(el("div", "section-title", "Signature"),
    h("div", { class: "form-card" }, sig.wrap,
      h("div", { class: "sig-actions" }, sigName, h("button", { class: "linkish", type: "button", onclick: () => sig && sig.clear() }, "Clear"))));
  const err = h("div", { class: "error", hidden: true });
  const submit = h("button", { class: "primary", type: "button", style: "width:100%" }, "Sign & check out");
  let overOk = false;
  submit.onclick = () => {
    err.hidden = true;
    const problems = [];
    if (!f.foremanUid) problems.push("choose who is taking the materials");
    if (!f.crewId) problems.push(crews.length ? "choose a crew" : "ask your admin to add crews");
    if (!f.jobId || (f.jobId === "__other" && !f.jobOther.trim())) problems.push("choose a job / PO");
    if (!sig || sig.isEmpty()) problems.push("sign in the box");
    if (problems.length) { err.textContent = "Before checking out, " + problems.join(", ") + "."; err.hidden = false; return; }
    const over = valid.filter((l) => l.qty > num(l.it.qty));
    if (over.length && !overOk) {
      overOk = true; submit.textContent = "Check out anyway";
      err.textContent = `${over.map((l) => l.it.name).join(", ")}: more than the stockroom shows in stock. Check the count, or tap Check out anyway.`;
      err.hidden = false; return;
    }
    doCheckout(valid, sig.toDataURL());
  };
  colB.append(h("div", { class: "actions" }, err, submit),
    h("button", { class: "linkish", type: "button", onclick: () => { S.cart = {}; saveCart(); sig.clear(); render(); } }, "Clear checkout"));
  requestAnimationFrame(() => sig.fit());
}

function signaturePad() {
  const canvas = h("canvas", { "aria-label": "Signature pad" });
  const wrap = h("div", { class: "sigwrap" }, canvas, el("div", "sigline"), el("div", "sighint", "Sign above the line"));
  const ctx = canvas.getContext("2d");
  let drawing = false, dirty = false, last = null, sizedW = 0;
  function fit() {
    const r = canvas.getBoundingClientRect(); if (!r.width) return;
    if (Math.round(r.width) === sizedW) return; // same size: keep what's drawn
    const d = window.devicePixelRatio || 1;
    canvas.width = Math.round(r.width * d); canvas.height = Math.round(r.height * d); sizedW = Math.round(r.width);
    ctx.setTransform(d, 0, 0, d, 0, 0); ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#111"; ctx.lineWidth = 2.4;
    dirty = false;
  }
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault(); fit(); canvas.setPointerCapture(e.pointerId); drawing = true; sigBusy = true;
    last = pos(e); ctx.beginPath(); ctx.arc(last.x, last.y, 1.1, 0, Math.PI * 2); ctx.fillStyle = "#111"; ctx.fill(); dirty = true;
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drawing) return; e.preventDefault();
    const p = pos(e); ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; dirty = true;
  });
  const end = () => { drawing = false; sigBusy = false; };
  canvas.addEventListener("pointerup", end); canvas.addEventListener("pointercancel", end);
  return {
    wrap, fit,
    isEmpty: () => !dirty,
    clear: () => { ctx.clearRect(0, 0, canvas.width, canvas.height); dirty = false; },
    toDataURL: () => {
      // Downscale onto white so the stored signature stays small (~10-20 KB).
      const out = document.createElement("canvas"); const w = 600; out.width = w; out.height = Math.round(w * canvas.height / canvas.width);
      const o = out.getContext("2d"); o.fillStyle = "#fff"; o.fillRect(0, 0, out.width, out.height); o.drawImage(canvas, 0, 0, out.width, out.height);
      return out.toDataURL("image/png");
    },
  };
}

function doCheckout(lines, signature) {
  const f = S.checkoutForm;
  const who = f.foremanUid === S.user.uid ? S.me : userById(f.foremanUid);
  const crew = S.crews.find((c) => c.id === f.crewId);
  const job = f.jobId === "__other" ? null : S.jobs.find((j) => j.id === f.jobId);
  const r = newRef("checkouts");
  const now = Date.now();
  const number = "CO-" + new Date(now).toISOString().slice(2, 10).replace(/-/g, "") + "-" + r.id.slice(0, 4).toUpperCase();
  const outLines = lines.map((l) => ({ itemId: l.it.id, name: l.it.name || "", sku: l.it.sku || "", unit: l.it.unit || "pcs", qty: l.qty, unitCost: l.it.cost != null ? num(l.it.cost) : null, lineTotal: Math.round(num(l.it.cost) * l.qty * 100) / 100 }));
  const doc = {
    at: now, serverAt: fb.serverTimestamp(), number,
    createdByUid: S.user.uid, createdByName: S.me.name,
    foremanUid: f.foremanUid, foremanName: who ? who.name : "",
    crewId: f.crewId, crewName: crew ? crew.name : "",
    jobId: job ? job.id : "", jobName: job ? job.name : f.jobOther.trim(), po: job ? job.po || "" : "",
    note: f.note.trim(), lines: outLines,
    totalQty: round(outLines.reduce((s, l) => s + l.qty, 0)), totalCost: Math.round(outLines.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100,
    signature,
  };
  const truck = S.trucks.find((t) => t.id === resolveTruckId(f));
  if (truck) { doc.truckId = truck.id; doc.truckName = truck.name; }
  const b = fb.writeBatch(db);
  b.set(r, doc);
  for (const l of lines) {
    flushAdjust(l.it.id);
    b.update(ref("items", l.it.id), { qty: fb.increment(-l.qty), updatedAt: now });
    addLog(b, logEntry("checkout", l.it, -l.qty, { checkoutId: r.id, checkoutNumber: number, takenBy: doc.foremanName, crewName: doc.crewName, jobName: doc.jobName, po: doc.po, truckName: doc.truckName || "" }));
    // Materials go onto the truck's consumables page (one line per stockroom item).
    if (truck) b.set(fb.doc(db, "trucks", truck.id, "lines", "item_" + l.it.id),
      { category: "consumable", name: l.it.name || "", itemId: l.it.id, unit: l.it.unit || "pcs", qty: fb.increment(l.qty), updatedAt: now }, { merge: true });
  }
  commit(b, "The checkout didn't save.");
  S.cart = {}; saveCart(); sig.clear();
  S.checkoutForm = { crewId: "", jobId: "", jobOther: "", foremanUid: "", note: "", truckId: "" };
  go("history");
  openCheckoutDetail(Object.assign({ id: r.id }, doc));
  toast(navigator.onLine === false ? "Checked out. It will sync when you're back online." : "Checked out " + number, 3500);
}

/* ================================================================
   History (checkouts)
   ================================================================ */
function renderHistory(view) {
  $("viewTitle").textContent = "History";
  view.replaceChildren();
  const list = S.checkouts.map((c) => Object.assign({ _k: "co" }, c)).concat(isStaff() ? S.returns.map((r) => Object.assign({ _k: "rt" }, r)) : []).sort((a, b) => b.at - a.at);
  if (!list.length) {
    view.append(h("div", { class: "empty" }, h("h2", { text: "No checkouts yet" }), h("p", { text: isStaff() ? "Signed checkouts appear here with who took what, for which crew and job." : "Materials you sign for appear here." })));
    return;
  }
  let curMonth = "";
  let rows = null;
  for (const c of list) {
    const m = new Date(c.at).toLocaleDateString(undefined, { month: "long", year: "numeric" });
    if (m !== curMonth) { curMonth = m; view.append(el("div", "section-title", m)); rows = el("div", "rows"); view.append(rows); }
    if (c._k === "rt") { rows.append(returnRow(c)); continue; }
    rows.append(h("button", { class: "row", type: "button", onclick: () => openCheckoutDetail(c) },
      h("div", { class: "grow" }, el("div", "t1", `${c.foremanName || "Unknown"} · ${c.crewName || "No crew"}`),
        el("div", "t2", `${fmtDateTime(c.at)} · ${c.po ? c.po + " · " : ""}${c.jobName || ""}`),
        el("div", "t2", `${c.lines.length} item${c.lines.length === 1 ? "" : "s"} · ${c.number}`)),
      h("div", { class: "amt" }, money(c.totalCost))));
  }
  if (isStaff() && list.length >= 300) view.append(h("p", { class: "note", text: "Showing the latest 300 checkouts. Use Admin > Reports for older months." }));
}
function openCheckoutDetail(c) {
  const kv = h("dl", { class: "kv" });
  const add = (k, v) => { if (v) kv.append(h("dt", { text: k }), h("dd", { text: v })); };
  add("Taken by", c.foremanName); add("Crew", c.crewName); add("Job", c.jobName); add("PO", c.po); add("Loaded onto", c.truckName);
  add("Date", new Date(c.at).toLocaleString()); if (c.createdByUid !== c.foremanUid) add("Recorded by", c.createdByName); add("Note", c.note);
  const table = h("table", {}, h("thead", {}, h("tr", {}, h("th", { text: "Item" }), h("th", { class: "n", text: "Qty" }), h("th", { class: "n", text: "Each" }), h("th", { class: "n", text: "Total" }))),
    h("tbody", {}, ...c.lines.map((l) => h("tr", {}, h("td", { text: l.name }), h("td", { class: "n", text: `${fmtQty(l.qty)} ${l.unit}` }), h("td", { class: "n", text: l.unitCost != null ? money(l.unitCost) : "–" }), h("td", { class: "n", text: money(l.lineTotal) }))),
      h("tr", { class: "total" }, h("td", { text: "Total" }), h("td", { class: "n", text: fmtQty(c.totalQty) }), h("td"), h("td", { class: "n", text: money(c.totalCost) }))));
  openSheet([h("h2", { text: "Checkout " + c.number }), kv,
    el("div", "section-title", "Materials"), h("div", { class: "tablewrap" }, table),
    el("div", "section-title", "Signature"), c.signature ? h("img", { class: "sig-img", src: c.signature, alt: "Signature of " + (c.foremanName || "") }) : h("p", { class: "note", text: "No signature" }),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", style: "flex:1", onclick: closeSheet }, "Done"))]);
}

/* ================================================================
   Activity log
   ================================================================ */
const LOG_TEXT = { stock_in: "Added stock", stock_out: "Removed stock", count: "Corrected count", create: "Created item", edit: "Edited item", delete: "Deleted item", checkout: "Checked out", import: "Imported item",
  truck_use: "Used from truck", truck_add: "Added to truck", truck_line: "Truck loadout", truck_move: "Moved tool", truck_remove: "Removed from truck",
  order: "Ordered", order_cancel: "Cancelled order", receive: "Received", return: "Returned",
  truck_service: "Service done", truck_odometer: "Odometer", ppe: "PPE issued",
  tool_out: "Tool signed out", tool_in: "Tool returned", tool_edit: "Tool", tool_assign: "Tool moved", tool_damage: "Tool damaged" };
function logRow(l) {
  let detail = l.itemName || "";
  if (l.type === "checkout") detail += ` · ${l.takenBy || ""}${l.crewName ? " · " + l.crewName : ""}${l.po ? " · " + l.po : l.jobName ? " · " + l.jobName : ""}${l.truckName ? " · to " + l.truckName : ""}`;
  if (l.type === "receive") detail += ` · ${l.supplier || ""}${l.orderNumber ? " · " + l.orderNumber : ""}`;
  if (l.type === "order" || l.type === "order_cancel") detail = `${l.orderNumber || ""} · ${l.supplier || ""}${l.lineCount ? " · " + l.lineCount + " items" : ""}`;
  if (String(l.type).startsWith("tool_")) detail = `${l.toolName || ""}${l.toolCode ? " (" + l.toolCode + ")" : ""}${l.personName && (l.type === "tool_out" || l.type === "tool_in") ? (l.type === "tool_out" ? " · to " : " · from ") + l.personName : ""}${l.po || l.jobName ? " · " + (l.po || l.jobName) : ""}${l.note ? " · " + l.note : ""}`;
  if (l.type === "ppe") detail += ` · to ${l.personName || ""}${l.crewName ? " · " + l.crewName : ""}`;
  if (l.type === "return") detail += ` · ${l.returnedBy || ""}${l.crewName ? " · " + l.crewName : ""}${l.truckName ? " · from " + l.truckName : ""}`;
  if (l.truckName && l.type.startsWith("truck_")) detail += " · " + l.truckName + (l.note ? " · " + l.note : "");
  if (l.type === "edit" && l.fields) detail += ` · changed ${l.fields.join(", ")}`;
  const right = l.delta != null && l.delta !== 0
    ? h("div", { class: "amt" }, h("span", { class: "delta " + (l.delta < 0 ? "neg" : "pos"), text: (l.delta > 0 ? "+" : "") + fmtQty(l.delta) }), l.qtyAfter != null ? el("small", null, "now " + fmtQty(l.qtyAfter)) : null)
    : null;
  detail = detail.replace(/^\s*·\s*/, "");
  return h("div", { class: "row" }, h("div", { class: "grow" }, el("div", "t1", `${LOG_TEXT[l.type] || l.type}: ${detail}`), el("div", "t2", `${l.userName || "Someone"} · ${fmtDateTime(l.at)}`)), right);
}
function renderLog(view, extra) {
  $("viewTitle").textContent = "Activity";
  const search = h("input", { type: "search", placeholder: "Search person, item, PO", value: S.logQ, "aria-label": "Search activity" });
  search.addEventListener("input", (e) => { S.logQ = e.target.value; drawLog(); });
  const chips = el("div", "chips");
  [["all", "All"], ["checkout", "Checkouts"], ["stock", "Orders, returns & counts"], ["trucks", "Trucks"], ["tools", "Tools"], ["items", "Item changes"]].forEach(([k, l]) =>
    chips.append(h("button", { class: "chip", type: "button", "aria-pressed": String(S.logFilter === k), onclick: () => { S.logFilter = k; render(); } }, l)));
  extra.append(h("div", { class: "toolbar" }, search), chips);
  view.replaceChildren(h("div", { id: "logList", style: "margin-top:12px" }));
  drawLog();
}
function drawLog() {
  const box = $("logList"); if (!box) return; box.replaceChildren();
  const q = S.logQ.trim().toLowerCase();
  const list = S.log.filter((l) => {
    if (S.logFilter === "checkout" && l.type !== "checkout") return false;
    if (S.logFilter === "stock" && !["stock_in", "stock_out", "count", "receive", "return", "order", "order_cancel", "ppe"].includes(l.type)) return false;
    if (S.logFilter === "items" && !["create", "edit", "delete", "import"].includes(l.type)) return false;
    if (S.logFilter === "tools" && !String(l.type).startsWith("tool_")) return false;
    if (S.logFilter === "trucks" && !String(l.type).startsWith("truck_") && !l.truckName) return false;
    return !q || [l.userName, l.itemName, l.takenBy, l.crewName, l.jobName, l.po, l.checkoutNumber, l.truckName, l.orderNumber, l.supplier, l.returnedBy, l.personName, l.task, l.toolName, l.toolCode].some((f) => (f || "").toLowerCase().includes(q));
  });
  if (!list.length) { box.append(h("div", { class: "empty" }, h("p", { text: S.log.length ? "Nothing matches." : "No activity yet. Every stock change and checkout is recorded here with who did it." }))); return; }
  const rows = el("div", "rows"); list.slice(0, 300).forEach((l) => rows.append(logRow(l))); box.append(rows);
  box.append(h("p", { class: "note", text: "Showing the latest activity. Older activity is kept and included in reports." }));
}

/* ================================================================
   Admin: reports, people, crews, jobs, data
   ================================================================ */
function renderAdmin(view) {
  $("viewTitle").textContent = isAdmin() ? "Admin" : "Manage";
  view.replaceChildren();
  const tabs = isAdmin() ? [["reports", "Reports"], ["orders", "Orders"], ["ppe", "PPE"], ["jobs", "Jobs / POs"], ["data", "Data"]] : [["orders", "Orders"], ["ppe", "PPE"], ["jobs", "Jobs / POs"]];
  if (!tabs.some(([k]) => k === S.adminTab)) S.adminTab = tabs[0][0];
  if (tabs.length > 1) {
    const seg = h("div", { class: "seg no-print" });
    tabs.forEach(([k, l]) => seg.append(h("button", { class: "chip", type: "button", "aria-pressed": String(S.adminTab === k), onclick: () => { S.adminTab = k; render(); } }, l)));
    view.append(seg);
  }
  if (isAdmin()) view.append(h("button", { class: "reorder-banner at-link", type: "button", onclick: () => { S.atTab = null; go("admintools"); } },
    h("span", {}, h("b", { text: "People, accounts, activity and bug reports" }), el("span", "t2", "Moved to Admin Tools")), el("span", "chev", "›")));
  const box = el("div"); view.append(box);
  ({ reports: adminReports, activity: adminUserActivity, agreements: adminAgreements, bugs: adminBugReports, orders: adminOrders, ppe: adminPPE, users: adminUsers, crews: adminCrews, jobs: adminJobs, data: adminData }[S.adminTab])(box);
}

// ---------- reports ----------
function monthKey(d) { d = d || new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); }
function monthRange(key) { const [y, m] = key.split("-").map(Number); return [new Date(y, m - 1, 1).getTime(), new Date(y, m, 1).getTime()]; }
function monthLabel(key) { const [y, m] = key.split("-").map(Number); return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" }); }
function adminReports(box) {
  const now = new Date();
  const months = []; for (let i = 0; i < 24; i++) months.push(monthKey(new Date(now.getFullYear(), now.getMonth() - i, 1)));
  if (!S.reportMonth) S.reportMonth = now.getDate() <= 7 ? months[1] : months[0];
  const sel = h("select", { "aria-label": "Month", class: "full" }, ...months.map((k, i) => h("option", { value: k, selected: k === S.reportMonth }, monthLabel(k) + (i === 0 ? " (so far)" : ""))));
  sel.addEventListener("change", (e) => { S.reportMonth = e.target.value; S.report = null; render(); });
  box.append(h("div", { class: "toolbar no-print" }, sel));
  box.append(h("p", { class: "note no-print", text: "A report is ready for each month as soon as it ends. Download it as a spreadsheet or save it as a PDF." }));
  const out = el("div"); box.append(out);
  if (!S.report || S.report.key !== S.reportMonth) {
    out.append(h("p", { class: "status", text: "Loading " + monthLabel(S.reportMonth) + "…" }));
    loadReport(S.reportMonth); return;
  }
  drawReport(out, S.report);
}
async function loadReport(key) {
  const [a, b] = monthRange(key);
  try {
    const snap = await fb.getDocs(fb.query(col("checkouts"), fb.where("at", ">=", a), fb.where("at", "<", b)));
    let rets = [];
    try { rets = (await fb.getDocs(fb.query(col("returns"), fb.where("at", ">=", a), fb.where("at", "<", b)))).docs.map((d) => Object.assign({ id: d.id }, d.data())); } catch (e) { console.warn(e); }
    if (S.reportMonth !== key) return;
    S.report = buildReport(key, snap.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((x, y) => x.at - y.at), rets.sort((x, y) => x.at - y.at));
  } catch (e) { S.report = { key, error: errText(e) }; }
  render();
}
function buildReport(key, checkouts, returns = []) {
  const add = (map, k, label, qty, cost, extra) => { const r = map.get(k) || Object.assign({ label, checkouts: new Set(), qty: 0, cost: 0 }, extra || {}); r.qty += qty; r.cost += cost; map.set(k, r); return r; };
  const byCrew = new Map(), byJob = new Map(), byPerson = new Map(), byItem = new Map(), crewItems = new Map();
  const lines = [];
  let total = 0, units = 0;
  for (const c of checkouts) {
    for (const l of c.lines || []) {
      const cost = num(l.lineTotal), qty = num(l.qty);
      total += cost; units += qty;
      const crewK = c.crewId || c.crewName || "none", crewL = c.crewName || "No crew";
      const jobK = c.jobId || "o:" + (c.po || c.jobName || "none"), jobL = [c.po, c.jobName].filter(Boolean).join(" · ") || "No job";
      add(byCrew, crewK, crewL, qty, cost).checkouts.add(c.id);
      add(byJob, jobK, jobL, qty, cost).checkouts.add(c.id);
      add(byPerson, c.foremanUid || c.foremanName, c.foremanName || "Unknown", qty, cost).checkouts.add(c.id);
      add(byItem, l.itemId || l.name, l.name, qty, cost, { unit: l.unit }).checkouts.add(c.id);
      if (!crewItems.has(crewK)) crewItems.set(crewK, new Map());
      add(crewItems.get(crewK), l.itemId || l.name, l.name, qty, cost, { unit: l.unit });
      lines.push({ date: new Date(c.at).toISOString().slice(0, 10), number: c.number, po: c.po || "", job: c.jobName || "", crew: crewL, takenBy: c.foremanName || "", recordedBy: c.createdByName || "", item: l.name, sku: l.sku || "", qty, unit: l.unit, unitCost: l.unitCost, lineTotal: cost });
    }
  }
  // Returns reduce what each crew, job, person and item is charged with.
  let returned = 0;
  for (const r of returns) {
    for (const l of r.lines || []) {
      const cost = -num(l.lineTotal), qty = -num(l.qty);
      total += cost; units += qty; returned -= cost;
      const crewK = r.crewId || r.crewName || "none", crewL = r.crewName || "No crew";
      const jobK = r.jobId || "o:" + (r.po || r.jobName || "none"), jobL = [r.po, r.jobName].filter(Boolean).join(" · ") || "No job";
      add(byCrew, crewK, crewL, qty, cost); add(byJob, jobK, jobL, qty, cost);
      add(byPerson, r.returnedByUid || r.returnedByName, r.returnedByName || "Unknown", qty, cost);
      add(byItem, l.itemId || l.name, l.name, qty, cost, { unit: l.unit });
      if (!crewItems.has(crewK)) crewItems.set(crewK, new Map());
      add(crewItems.get(crewK), l.itemId || l.name, l.name, qty, cost, { unit: l.unit });
      lines.push({ type: "Return", date: new Date(r.at).toISOString().slice(0, 10), number: r.number, po: r.po || "", job: r.jobName || "", crew: crewL, takenBy: r.returnedByName || "", recordedBy: r.createdByName || "", item: l.name, sku: l.sku || "", qty, unit: l.unit, unitCost: l.unitCost, lineTotal: cost });
    }
  }
  const sorted = (m) => [...m.entries()].map(([k, v]) => Object.assign({ key: k }, v, { checkouts: v.checkouts.size })).sort((a, b) => b.cost - a.cost || b.qty - a.qty);
  return { key, checkouts, returns, returned, total, units, lines, byCrew: sorted(byCrew), byJob: sorted(byJob), byPerson: sorted(byPerson), byItem: sorted(byItem),
    crewItems: new Map([...crewItems.entries()].map(([k, m]) => [k, [...m.values()].sort((a, b) => b.cost - a.cost)])) };
}
function drawReport(out, R) {
  if (R.error) { out.append(h("p", { class: "error", text: "Couldn't load the report. " + R.error })); return; }
  out.append(h("div", { class: "print-only" }, h("h2", { text: "Stockroom report: " + monthLabel(R.key) }), h("p", { text: "Generated " + new Date().toLocaleString() })));
  out.append(h("div", { class: "tiles" },
    h("div", { class: "tile" }, el("div", "k", R.returned ? "Net materials value" : "Materials value"), el("div", "v", money(R.total))),
    R.returned ? h("div", { class: "tile" }, el("div", "k", `Returned (${R.returns.length})`), el("div", "v", "−" + money(R.returned))) : null,
    h("div", { class: "tile" }, el("div", "k", "Checkouts"), el("div", "v", String(R.checkouts.length))),
    h("div", { class: "tile" }, el("div", "k", "Units taken"), el("div", "v", fmtQty(R.units))),
    R.returned ? null : h("div", { class: "tile" }, el("div", "k", "Crews"), el("div", "v", String(R.byCrew.length)))));
  if (R.returned) out.append(h("p", { class: "note", text: "Totals are net of returns: material brought back is taken off the crew, job, person and item it was returned for." }));
  out.append(h("div", { class: "btn-row no-print" },
    h("button", { class: "primary", type: "button", onclick: () => downloadReportCsv(R) }, "Download spreadsheet"),
    h("button", { class: "secondary", type: "button", onclick: () => window.print() }, "Save as PDF")));
  if (!R.checkouts.length) { out.append(h("div", { class: "empty" }, h("p", { text: "No materials were checked out in " + monthLabel(R.key) + "." }))); return; }

  const pct = (v) => (R.total ? Math.round((v / R.total) * 100) + "%" : "–");
  const table = (head, rows, foot) => h("div", { class: "tablewrap" }, h("table", {},
    h("thead", {}, h("tr", {}, ...head.map(([t, n]) => h("th", { class: n ? "n" : null, text: t })))),
    h("tbody", {}, ...rows.map((r) => h("tr", {}, ...r.map(([t, n]) => h("td", { class: n ? "n" : null, text: t })))), foot ? h("tr", { class: "total" }, ...foot.map(([t, n]) => h("td", { class: n ? "n" : null, text: t }))) : null)));
  const sumRows = (list) => list.map((r) => [[r.label], [String(r.checkouts), 1], [fmtQty(r.qty), 1], [money(r.cost), 1], [pct(r.cost), 1]]);
  const head = [["", 0], ["Checkouts", 1], ["Units", 1], ["Value", 1], ["Share", 1]];
  const foot = [["Total"], [String(R.checkouts.length), 1], [fmtQty(R.units), 1], [money(R.total), 1], ["100%", 1]];

  // On tablets these sit side by side.
  const grid = el("div", "report-grid"); out.append(grid);
  const block = (title, node) => grid.append(h("section", { class: "rblock" }, el("div", "section-title", title), node));
  block("By crew", table([["Crew", 0]].concat(head.slice(1)), sumRows(R.byCrew), foot));
  block("By job / PO", table([["Job / PO", 0]].concat(head.slice(1)), sumRows(R.byJob), foot));
  block("By person", table([["Taken by", 0]].concat(head.slice(1)), sumRows(R.byPerson), foot));
  out.append(el("div", "section-title", "What each crew used"));
  const crewGrid = el("div", "crew-grid"); out.append(crewGrid);
  for (const c of R.byCrew) {
    const items = R.crewItems.get(c.key) || [];
    crewGrid.append(h("div", { class: "crew-block" }, h("h3", {}, c.label, el("span", null, money(c.cost))),
      table([["Item", 0], ["Qty", 1], ["Value", 1]], items.map((i) => [[i.label], [`${fmtQty(i.qty)} ${i.unit || ""}`, 1], [money(i.cost), 1]]))));
  }
  out.append(el("div", "section-title", "By item"), table([["Item", 0], ["Checkouts", 1], ["Qty", 1], ["Value", 1]], R.byItem.map((r) => [[r.label], [String(r.checkouts), 1], [`${fmtQty(r.qty)} ${r.unit || ""}`, 1], [money(r.cost), 1]])));
}
const csvEsc = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const toCsv = (rows) => rows.map((r) => r.map(csvEsc).join(",")).join("\n");
function downloadReportCsv(R) {
  const rows = [["Stockroom report", monthLabel(R.key)], [], ["SUMMARY BY CREW"], ["Crew", "Checkouts", "Units", "Value (CAD)"]];
  R.byCrew.forEach((r) => rows.push([r.label, r.checkouts, round(r.qty), r.cost.toFixed(2)]));
  rows.push([], ["SUMMARY BY JOB / PO"], ["Job / PO", "Checkouts", "Units", "Value (CAD)"]);
  R.byJob.forEach((r) => rows.push([r.label, r.checkouts, round(r.qty), r.cost.toFixed(2)]));
  rows.push([], ["SUMMARY BY PERSON"], ["Taken by", "Checkouts", "Units", "Value (CAD)"]);
  R.byPerson.forEach((r) => rows.push([r.label, r.checkouts, round(r.qty), r.cost.toFixed(2)]));
  rows.push([], ["TOTAL (net of returns)", R.checkouts.length, round(R.units), R.total.toFixed(2)], [], ["ALL CHECKOUT AND RETURN LINES"],
    ["Type", "Date", "Checkout / return #", "PO", "Job", "Crew", "Taken / returned by", "Recorded by", "Item", "SKU", "Qty", "Unit", "Unit cost (CAD)", "Line total (CAD)"]);
  R.lines.sort((a, b) => a.date.localeCompare(b.date)).forEach((l) => rows.push([l.type || "Checkout", l.date, l.number, l.po, l.job, l.crew, l.takenBy, l.recordedBy, l.item, l.sku, l.qty, l.unit, l.unitCost == null ? "" : l.unitCost.toFixed(2), l.lineTotal.toFixed(2)]));
  shareFile(`stockroom-report-${R.key}.csv`, toCsv(rows), "text/csv");
}
async function shareFile(filename, text, type) {
  const file = new File([text], filename, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; } catch (e) { if (e && e.name === "AbortError") return false; }
  }
  const url = URL.createObjectURL(file); const a = h("a", { href: url, download: filename });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  return true;
}

// ---------- people ----------
function adminUsers(box) {
  box.append(h("div", { class: "btn-row" }, h("button", { class: "primary", type: "button", onclick: () => openUserForm(null) }, "Add person")));
  const groups = [["admin", "Admins"], ["staff", "Restockers"], ["foreman", "Foremen"], ["sub", "Subcontractors"]];
  for (const [role, label] of groups) {
    const list = S.users.filter((u) => u.role === role).sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0) || (a.name || "").localeCompare(b.name || ""));
    if (!list.length) continue;
    box.append(el("div", "section-title", label));
    const rows = el("div", "rows");
    list.forEach((u) => {
      const crew = S.crews.find((c) => c.id === u.crewId);
      const emp = empForUser(u);
      rows.append(h("button", { class: "row", type: "button", onclick: () => openUserForm(u) },
        h("div", { class: "grow" }, el("div", "t1", u.name + (u.id === S.user.uid ? " (you)" : "")), el("div", "t2", `@${u.username}${crew ? " · " + crew.name : ""}`)),
        emp && emp.payRate != null ? el("span", "tag acc", money(emp.payRate) + "/hr") : el("span", "tag", "No pay set"),
        u.active ? null : el("span", "tag out", "Off")));
    });
    box.append(rows);
  }
}

// ---- Pay for a person with an app account. Pay lives on their Employees record (admin-only),
// never on the account itself, which every signed-in user can read.
function empForUser(u) {
  return S.employees.find((e) => e.userUid === u.id) || S.employees.find((e) => !e.userUid && normName(e.name) === normName(u.name)) || null;
}
function openPayFor(u) {
  const emp = empForUser(u);
  const pay = h("input", { type: "number", inputmode: "decimal", min: "0", step: "0.01", placeholder: "e.g. 28.50" });
  if (emp && emp.payRate != null) pay.value = emp.payRate;
  const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: "Hourly pay" }), h("p", { class: "note", text: `${u.name}${emp ? "" : " (an Employees record will be created for them)"}. Only admins can see pay.` }),
    h("div", { class: "fields" }, h("label", { class: "full" }, "Hourly pay (CAD $)", pay)), err,
    emp ? h("button", { class: "linkish", type: "button", onclick: () => { closeSheet(); S.empId = emp.id; go("employees"); } }, "Open their full employee profile ›") : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => openUserForm(u) }, "Back"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const v = pay.value.trim();
      if (v === "" || !(num(v) >= 0)) { err.textContent = "Enter the hourly pay."; err.hidden = false; return; }
      const btn = ev.currentTarget; btn.disabled = true;
      const rate = Math.round(num(v) * 100) / 100;
      try {
        if (emp) await fb.updateDoc(ref("employees", emp.id), Object.assign({ payRate: rate, updatedAt: Date.now() }, emp.userUid ? {} : { userUid: u.id }));
        else await fb.setDoc(newRef("employees"), { name: u.name, userUid: u.id, crewId: u.crewId || "", payRate: rate, active: true, skills: {}, certs: [], jobs: [], timeOff: [], bonuses: [], createdAt: Date.now(), updatedAt: Date.now() });
        toast(`${u.name.split(" ")[0]}: ${money(rate)}/hr saved`); openUserForm(u);
      } catch (e) { err.textContent = errText(e); err.hidden = false; btn.disabled = false; }
    } }, "Save pay"))]);
  setTimeout(() => pay.focus(), 60);
}
function openUserForm(u) {
  const err = h("div", { class: "error", hidden: true });
  const crews = S.crews.filter((c) => c.active !== false || (u && c.id === u.crewId));
  const self = u && u.id === S.user.uid;
  const fields = h("div", { class: "fields" },
    h("label", { class: "full" }, "Name", h("input", { id: "u-name", value: u ? u.name : "", placeholder: "First and last name" })),
    u ? h("label", { class: "full" }, "Username", h("input", { value: u.username, disabled: true }))
      : h("label", { class: "full" }, "Username", h("input", { id: "u-user", autocapitalize: "none", autocorrect: "off", spellcheck: "false", placeholder: "e.g. mike.r" }), h("span", { class: "hint", text: "They sign in with this. Letters, numbers, dots." })),
    u ? null : h("label", { class: "full" }, "Starting password", h("input", { id: "u-pass", type: "text", autocomplete: "off", placeholder: "At least 6 characters" }), h("span", { class: "hint", text: "Give this to them. They can change it under their account." })),
    h("label", {}, "Role", h("select", { id: "u-role", disabled: self }, ...Object.entries(ROLE_LABEL).map(([k, l]) => h("option", { value: k, selected: u ? u.role === k : k === "foreman" }, l)))),
    h("label", {}, "Crew", h("select", { id: "u-crew" }, h("option", { value: "" }, "None"), ...crews.map((c) => h("option", { value: c.id, selected: u && u.crewId === c.id }, c.name)))),
    u && !self ? h("label", { class: "check full" }, h("input", { id: "u-active", type: "checkbox", checked: u.active }), "Can sign in") : null);
  const roleHelp = h("p", { class: "note", text: "Admin: everything. Restocker: manage items, check out for anyone, see activity. Foreman: take materials and sign for them. Labourer: only their own profile (time off, write-ups, PPE, damage); their labour cost counts in the foreman's labour %. Subcontractor: sees only their own jobs and invoices, nothing else." });
  const save = h("button", { class: "primary", type: "button" }, u ? "Save" : "Add person");
  save.onclick = async () => {
    err.hidden = true;
    const name = $("u-name").value.trim(); const role = $("u-role").value; const crewId = role === "sub" ? "" : $("u-crew").value;
    if (!name) { err.textContent = "Enter their name."; err.hidden = false; return; }
    if (u) {
      const upd = { name, role: self ? "admin" : role, crewId, active: self ? true : $("u-active").checked };
      fb.updateDoc(ref("users", u.id), upd).catch((e) => toast(errText(e)));
      // Keep their Employees file on the same crew (the Leaderboards and labour reports use it).
      if (isAdmin() && role !== "sub") {
        const emp = empForUser(Object.assign({}, u, { name }));   // their linked file, or an unlinked one with the same name
        const p = {}; if (emp && !emp.userUid) p.userUid = u.id; if (emp && (emp.crewId || "") !== (crewId || "")) p.crewId = crewId || "";
        if (!emp) linkNewPersonToEmployee(u.id, { name, role, crewId });
        else if (Object.keys(p).length) fb.updateDoc(ref("employees", emp.id), Object.assign(p, { updatedAt: Date.now() })).catch((e) => toast(errText(e)));
      }
      closeSheet(); toast("Saved"); return;
    }
    const username = cleanUsername($("u-user").value), pass = $("u-pass").value;
    if (!username) { err.textContent = "Enter a username."; err.hidden = false; return; }
    if (S.users.some((x) => x.username === username)) { err.textContent = "That username is already taken."; err.hidden = false; return; }
    if (pass.length < 6) { err.textContent = "Use a password with at least 6 characters."; err.hidden = false; return; }
    if (navigator.onLine === false) { err.textContent = "Adding people needs a connection."; err.hidden = false; return; }
    save.disabled = true; save.textContent = "Adding…";
    try { const emp = await createPerson({ name, username, pass, role, crewId }); closeSheet();
      toast(`Added ${name}. Username: ${username}` + (emp === "created" ? ". Employee record created" : emp === "matched" ? ". Linked to their employee record" : emp === "failed" ? ". Couldn't make their employee record: use Add from app accounts in Employees" : ""), 5000); }
    catch (e) { err.textContent = errText(e); err.hidden = false; save.disabled = false; save.textContent = "Add person"; }
  };
  const payBox = u ? (() => { const emp = empForUser(u);
    return h("div", { class: "pay-box" }, h("div", {}, el("div", "pay-k", "Hourly pay · private"), el("div", "pay-v", emp && emp.payRate != null ? money(emp.payRate) + " / hr" : "Not set")),
      h("button", { class: "secondary", type: "button", onclick: () => openPayFor(u) }, emp && emp.payRate != null ? "Change pay" : "Set pay")); })() : null;
  openSheet([h("h2", { text: u ? "Edit person" : "Add person" }), payBox, fields, roleHelp,
    u ? h("p", { class: "note", text: "To reset a forgotten password: turn off this account, then add them again with a new username (e.g. " + u.username + "2) and password. Their past activity stays on record." }) : null,
    err, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), save)]);
}
// Creating a sign-in normally signs the new person in. A second, throwaway Firebase
// instance does it instead, so the admin stays signed in.
async function createPerson({ name, username, pass, role, crewId }) {
  const sec = fb.initializeApp(firebaseConfig, "add-person-" + Date.now());
  try {
    const sAuth = fb.initializeAuth(sec, { persistence: fb.inMemoryPersistence });
    if (EMU) fb.connectAuthEmulator(sAuth, "http://127.0.0.1:9099", { disableWarnings: true });
    const cred = await fb.createUserWithEmailAndPassword(sAuth, toEmail(username), pass);
    await fb.setDoc(ref("users", cred.user.uid), { name, username, role, crewId, active: true, createdAt: Date.now(), createdBy: S.user.uid });
    await fb.signOut(sAuth);
    return await linkNewPersonToEmployee(cred.user.uid, { name, role, crewId });
  } finally { fb.deleteApp(sec).catch(() => {}); }
}
/* Every new account (except subcontractors) gets an Employees record, linked to it. An unlinked record with the same name is
   used instead of making a second one. Never blocks the account: if this fails, the "Add from app accounts" button still works. */
async function linkNewPersonToEmployee(uid, { name, role, crewId }) {
  if (role === "sub" || !isAdmin()) return "";
  try {
    const all = (await fb.getDocs(col("employees"))).docs.map((d) => Object.assign({ id: d.id }, d.data()));
    if (all.some((e) => e.userUid === uid)) return "linked";
    const same = all.find((e) => !e.userUid && e.active !== false && normName(e.name) === normName(name));
    if (same) { await fb.updateDoc(ref("employees", same.id), Object.assign({ userUid: uid, updatedAt: Date.now() }, same.crewId ? {} : { crewId: crewId || "" })); return "matched"; }
    await fb.setDoc(newRef("employees"), { name, userUid: uid, crewId: crewId || "", active: true, skills: {}, certs: [], jobs: [], timeOff: [], bonuses: [], createdAt: Date.now(), updatedAt: Date.now() });
    return "created";
  } catch (e) { console.warn("employee link", e); return "failed"; }
}

// ---------- crews & jobs ----------
function simpleList(box, { kind, placeholder, items, label, sub, onAdd, onEdit }) {
  const input = h("input", { placeholder, "aria-label": placeholder });
  const add = () => { const v = input.value.trim(); if (!v) return; onAdd(v); input.value = ""; input.blur(); };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
  box.append(h("div", { class: "inline-add", style: "margin-top:12px" }, input, h("button", { type: "button", onclick: add }, "Add")));
  if (!items.length) { box.append(h("div", { class: "empty" }, h("p", { text: `No ${kind} yet.` }))); return; }
  const rows = el("div", "rows");
  items.forEach((x) => rows.append(h("button", { class: "row", type: "button", onclick: () => onEdit(x) },
    h("div", { class: "grow" }, el("div", "t1", label(x)), sub && sub(x) ? el("div", "t2", sub(x)) : null),
    x.active === false ? el("span", "tag", "Archived") : null)));
  box.append(rows);
}
function adminCrews(box) {
  box.append(h("p", { class: "note", text: "Every checkout is charged to a crew. Reports group usage by crew." }));
  simpleList(box, {
    kind: "crews", placeholder: "New crew name", items: S.crews,
    label: (c) => c.name, sub: (c) => { const n = S.users.filter((u) => u.crewId === c.id && u.active).length; return n ? `${n} ${n === 1 ? "person" : "people"}` : ""; },
    onAdd: (name) => { fb.setDoc(newRef("crews"), { name, active: true, createdAt: Date.now() }).catch((e) => toast(errText(e))); toast("Added " + name); },
    onEdit: (c) => openNamedForm("crew", c, [["name", "Crew name", c.name]], (v) => fb.updateDoc(ref("crews", c.id), v)),
  });
}
function adminJobs(box) {
  box.append(h("p", { class: "note", text: "Jobs and PO numbers foremen choose from when they check out. Archive finished jobs to keep the list short." }));
  const po = h("input", { placeholder: "PO number (optional)", "aria-label": "PO number" });
  box.append(po);
  simpleList(box, {
    kind: "jobs", placeholder: "Job name / site", items: S.jobs,
    label: (j) => j.name, sub: (j) => (j.po ? "PO " + j.po : ""),
    onAdd: (name) => { fb.setDoc(newRef("jobs"), { name: name.slice(0, 120), po: po.value.trim(), active: true, allCrews: true, createdAt: Date.now() }).catch((e) => toast(errText(e))); po.value = ""; toast("Added " + name); },
    onEdit: (j) => openNamedForm("job", j, [["name", "Job name / site", j.name], ["po", "PO number", j.po || ""]], (v) => fb.updateDoc(ref("jobs", j.id), v)),
  });
  // keep the PO box directly above the name box
  const add = box.querySelector(".inline-add"); if (add) box.insertBefore(po, add);
  po.style.cssText = "width:100%;padding:11px 12px;border:1px solid var(--line);border-radius:10px;background:var(--surface);font-size:16px;margin:12px 0 8px";
}
function openNamedForm(kind, x, fields, save) {
  const inputs = fields.map(([k, l, v]) => [k, h("input", { value: v })]);
  const active = h("input", { type: "checkbox", checked: x.active !== false });
  openSheet([h("h2", { text: "Edit " + kind }),
    h("div", { class: "fields" }, ...inputs.map(([k, inp], i) => h("label", { class: "full" }, fields[i][1], inp)),
      h("label", { class: "check full" }, active, "Active (show in checkout)")),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"),
      h("button", { class: "primary", type: "button", onclick: () => {
        const v = { active: active.checked }; inputs.forEach(([k, inp]) => (v[k] = inp.value.trim()));
        if (!v.name) return;
        save(v).catch((e) => toast(errText(e))); closeSheet(); toast("Saved");
      } }, "Save"))]);
}

// ---------- data: import / export ----------
function adminData(box) {
  box.append(el("div", "section-title", "Bring in your old inventory"),
    h("p", { class: "note", text: "Load a backup file saved from the earlier one-phone version of Stockroom (stockroom-backup-….json). Items are added; nothing is deleted." }),
    h("div", { class: "btn-row" }, h("button", { class: "secondary", type: "button", onclick: () => pickFile(".json,application/json", importBackupFile) }, "Import backup file")),
    el("div", "section-title", "Export"),
    h("div", { class: "btn-row" },
      h("button", { class: "secondary", type: "button", onclick: exportItemsCsv }, "Items spreadsheet (CSV)"),
      h("button", { class: "secondary", type: "button", onclick: exportItemsJson }, "Items backup (JSON)")));
}
function pickFile(accept, fn) {
  const inp = h("input", { type: "file", accept }); inp.hidden = true; document.body.append(inp);
  inp.addEventListener("change", async () => { const f = inp.files && inp.files[0]; inp.remove(); if (f) fn(f); });
  inp.click();
}
async function importItems(items, source) {
  const valid = items.filter((i) => i && typeof i.name === "string" && i.name.trim());
  if (!valid.length) { toast("No items found to import."); return 0; }
  for (let i = 0; i < valid.length; i += 200) {
    const b = fb.writeBatch(db);
    for (const it of valid.slice(i, i + 200)) {
      const r = newRef("items");
      const data = { name: it.name.trim().slice(0, 120), barcode: it.barcode || "", sku: it.sku || "", supplier: it.supplier || "", photo: typeof it.photo === "string" && it.photo.startsWith("data:image/") && it.photo.length < 600000 ? it.photo : null,
        category: it.category || "", location: it.location || "", unit: it.unit || "pcs", qty: Math.max(0, num(it.qty)), min: it.min == null || it.min === "" ? null : num(it.min),
        cost: it.cost == null || it.cost === "" ? null : num(it.cost), notes: it.notes || "", createdAt: Date.now(), updatedAt: Date.now() };
      b.set(r, data);
      addLog(b, logEntry("import", { id: r.id, name: data.name, qty: 0, cost: data.cost }, data.qty, { note: "Imported from " + source }));
    }
    commit(b, "Import failed.");
  }
  toast(`Imported ${valid.length} items`); return valid.length;
}
async function importBackupFile(f) {
  try {
    const data = JSON.parse(await f.text());
    if (!data || data.app !== "stockroom" || !Array.isArray(data.items)) throw new Error("bad");
    await importItems(data.items, "backup file");
  } catch (e) { toast("That file isn't a Stockroom backup. Pick a file named stockroom-backup-….json.", 4000); }
}
// The earlier one-phone version kept items in this phone's browser storage. Offer to bring them over once.
async function offerOldImport() {
  if (!isAdmin() || prefs.get("oldImportDone", "") === "1" || !window.indexedDB) return;
  try {
    const dbs = indexedDB.databases ? await indexedDB.databases() : [{ name: "stockroom" }];
    if (!dbs.some((d) => d.name === "stockroom")) return;
    const old = await new Promise((res, rej) => { const r = indexedDB.open("stockroom"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onupgradeneeded = () => { r.transaction.abort(); rej(new Error("none")); }; });
    if (!old.objectStoreNames.contains("items")) { old.close(); return; }
    const items = await new Promise((res, rej) => { const t = old.transaction("items", "readonly").objectStore("items").getAll(); t.onsuccess = () => res(t.result); t.onerror = () => rej(t.error); });
    old.close();
    if (!items.length) return;
    openSheet([h("h2", { text: "Bring over your items?" }),
      h("p", { text: `This phone still has ${items.length} item${items.length === 1 ? "" : "s"} from the earlier version of Stockroom. Add them to the shared inventory so your team can see them?` }),
      h("div", { class: "actions" },
        h("button", { class: "secondary", type: "button", onclick: () => { prefs.set("oldImportDone", "1"); closeSheet(); } }, "Not now"),
        h("button", { class: "primary", type: "button", onclick: async () => { prefs.set("oldImportDone", "1"); closeSheet(); await importItems(items, "this phone"); } }, `Import ${items.length} items`))]);
  } catch (e) { /* nothing to import */ }
}
function exportItemsCsv() {
  const cols = ["name", "barcode", "sku", "supplier", "category", "location", "qty", "unit", "min", "cost", "notes"];
  const rows = [["Name", "Barcode", "SKU", "Supplier", "Category", "Location", "Quantity", "Unit", "Reorder at", "Cost per unit (CAD)", "Notes"]]
    .concat(S.items.slice().sort((a, b) => (a.name || "").localeCompare(b.name || "")).map((i) => cols.map((c) => i[c])));
  shareFile(`stockroom-items-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows), "text/csv");
}
function exportItemsJson() {
  const data = JSON.stringify({ app: "stockroom", version: 2, savedAt: new Date().toISOString(), items: S.items }, null, 1);
  shareFile(`stockroom-backup-${new Date().toISOString().slice(0, 10)}.json`, data, "application/json");
}

/* ================================================================
   Trucks: per-truck inventory on three pages (Tools, Hand tools,
   Consumables), a loadout ("should have") per line, tool IDs and
   serial numbers, and materials loaded automatically at checkout.
   Lines live in trucks/{truckId}/lines. A line linked to a stockroom
   item has the id "item_<itemId>" so checkouts add to the same line.
   ================================================================ */
const PAGES = [["tools", "Tools"], ["hand", "Hand tools"], ["consumable", "Consumables"]];
const PAGE_ADD = { tools: "Add tool", hand: "Add hand tool", consumable: "Add consumable" };
const linePage = (l) => l.page || l.category || "consumable";
const lineShort = (l) => (l.par != null && l.par !== "" ? Math.max(0, round(num(l.par) - num(l.qty))) : 0);
const canUseTruck = (t) => isStaff() || (t && t.assignedUid === S.user.uid);

let truckLinesUnsub = null;
function stopTruckLines() { if (truckLinesUnsub) truckLinesUnsub(); truckLinesUnsub = null; S.truckLines = []; S.truckLinesFor = null; }
function watchTruckLines(id) {
  if (S.truckLinesFor === id) return;
  stopTruckLines(); S.truckLinesFor = id; S.truckLinesLoaded = false;
  truckLinesUnsub = fb.onSnapshot(fb.collection(db, "trucks", id, "lines"), (snap) => {
    S.truckLines = snap.docs.map((d) => applyTruckPending(id, Object.assign({ id: d.id }, d.data())));
    S.truckLinesLoaded = true; render();
  }, (e) => { console.warn(e); S.truckLinesLoaded = true; toast(errText(e)); });
}
const truckRef = (t, lineId) => fb.doc(db, "trucks", t, "lines", lineId);
const newTruckLineRef = (t) => fb.doc(fb.collection(db, "trucks", t, "lines"));
function truckLog(type, truck, line, delta, extra) {
  return logEntry(type, { id: line.itemId || null, name: line.name, qty: line.qty, cost: null }, delta,
    Object.assign({ truckId: truck.id, truckName: truck.name, lineId: line.id || null }, extra || {}));
}

// ---------- truck list ----------
function renderTrucks(view, extra) {
  const visible = S.trucks.filter((t) => isStaff() || t.active !== false);
  if (S.truckId && !S.trucks.some((t) => t.id === S.truckId)) {
    if (S.truckId === S.pendingTruck) { $("viewTitle").textContent = "Trucks"; view.replaceChildren(h("p", { class: "status", text: "Opening truck…" })); return; }
    S.truckId = null;
  }
  if (S.truckId === S.pendingTruck) S.pendingTruck = null;
  if (!S.truckId && !isStaff() && visible.length === 1) S.truckId = visible[0].id;
  if (S.truckId) return renderTruckDetail(view, extra, S.trucks.find((t) => t.id === S.truckId));
  stopTruckLines();
  $("viewTitle").textContent = "Trucks";
  view.replaceChildren();
  if (isStaff()) view.append(h("div", { class: "btn-row" }, h("button", { class: "primary", type: "button", onclick: () => openTruckForm(null) }, "Add truck")));
  if (!visible.length) {
    view.append(h("div", { class: "empty" }, h("h2", { text: "No trucks yet" }),
      h("p", { text: isStaff() ? "Add each truck, assign it to a person, then set what it should carry on its Tools, Hand tools and Consumables pages." : "No truck is assigned to you yet." })));
    return;
  }
  const groups = [["Active", visible.filter((t) => t.active !== false)], ["Out of service", visible.filter((t) => t.active === false)]];
  for (const [label, list] of groups) {
    if (!list.length) continue;
    if (isStaff()) view.append(el("div", "section-title", label));
    const rows = el("div", "rows");
    list.forEach((t) => rows.append(h("button", { class: "row", type: "button", onclick: () => { S.truckId = t.id; window.scrollTo(0, 0); render(); } },
      h("div", { class: "truck-badge", "aria-hidden": "true" }, truckIcon()),
      h("div", { class: "grow" }, el("div", "t1", t.name), el("div", "t2", [t.plate, t.assignedName ? "Assigned to " + t.assignedName : "Not assigned"].filter(Boolean).join(" · "))),
      (() => { const st = truckServiceState(t); return st && st.state !== "ok" ? el("span", "tag " + STATE_TAG[st.state][0], "🔧 " + STATE_TAG[st.state][1]) : null; })(),
      el("span", "chev", "›"))));
    view.append(rows);
  }
}
function truckIcon() {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "1.9"); s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round");
  s.innerHTML = ICONS.trucks; return s;
}

// ---------- truck detail with three pages ----------
function renderTruckDetail(view, extra, t) {
  watchTruckLines(t.id);
  $("viewTitle").textContent = t.name;
  const lines = S.truckLines;
  const byPage = Object.fromEntries(PAGES.map(([k]) => [k, lines.filter((l) => linePage(l) === k)]));
  const shortTotal = lines.filter((l) => lineShort(l) > 0).length;

  const showBack = isStaff() || S.trucks.length > 1;
  extra.append(h("div", { class: "truck-head" },
    showBack ? h("button", { class: "linkish back", type: "button", onclick: () => { S.truckId = null; window.scrollTo(0, 0); render(); } }, "‹ All trucks") : null,
    h("div", { class: "t2" }, [t.plate, t.assignedName ? "Assigned to " + t.assignedName : "Not assigned", t.active === false ? "Out of service" : ""].filter(Boolean).join(" · ")),
    h("div", { class: "svc-row" }, serviceChip(t, () => openTruckService(t.id)), t.odometer != null ? el("span", "t2", fmtKm(t.odometer)) : null)));
  const tabs = h("div", { class: "chips page-tabs", role: "tablist" });
  PAGES.forEach(([k, label], i) => {
    const sh = byPage[k].filter((l) => lineShort(l) > 0).length;
    tabs.append(h("button", { class: "chip", type: "button", role: "tab", "data-page": k, "aria-pressed": String(S.truckPage === k), "aria-label": `${label}: ${byPage[k].length} items${sh ? ", " + sh + " short" : ""}`, onclick: () => showTruckPage(k, true) },
      label, sh ? el("span", "short-dot", String(sh)) : null));
  });
  extra.append(tabs);

  view.replaceChildren();
  if (!S.truckLinesLoaded) { view.append(h("p", { class: "status", text: "Loading truck…" })); return; }
  view.append(h("div", { class: "truck-summary" },
    shortTotal ? h("span", { class: "tag low", text: `${shortTotal} short` }) : lines.length ? h("span", { class: "tag ok", text: "Fully stocked" }) : null,
    h("label", { class: "check small" }, h("input", { type: "checkbox", checked: S.truckShortOnly, onchange: (e) => { S.truckShortOnly = e.target.checked; render(); } }), "Only show what's short")));

  const pages = h("div", { class: "pages", id: "truckPages" });
  for (const [k, label] of PAGES) {
    const page = h("section", { class: "page", "data-page": k, "aria-label": label },
      h("h3", { class: "page-title" }, label, (() => { const sh = byPage[k].filter((l) => lineShort(l) > 0).length; return sh ? h("span", { class: "tag low", text: `${sh} short` }) : null; })()));
    let list = byPage[k].slice().sort((a, b) => lineShort(b) > 0 && !(lineShort(a) > 0) ? 1 : lineShort(a) > 0 && !(lineShort(b) > 0) ? -1 : (a.name || "").localeCompare(b.name || "", undefined, { numeric: true }));
    if (S.truckShortOnly) list = list.filter((l) => lineShort(l) > 0);
    const reg = k === "consumable" ? [] : truckRegTools(t, k).filter((x) => !S.truckShortOnly || x.damaged).sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true }));
    if (isStaff()) {
      if (k === "consumable") page.append(h("button", { class: "secondary add-line", type: "button", onclick: () => openTruckLineForm(t, null, k) }, "+ " + PAGE_ADD[k]));
      else page.append(h("div", { class: "add-two" },
        h("button", { class: "secondary add-line", type: "button", onclick: () => openAssignToTruck(t, k) }, "+ Assign a tracked tool"),
        h("button", { class: "linkish", type: "button", onclick: () => openTruckLineForm(t, null, k) }, "or add a counted item")));
      const legacy = k === "consumable" ? [] : byPage[k].filter((l) => !l.itemId && (l.toolId || l.serial) && num(l.qty) <= 1);
      if (legacy.length) page.append(h("button", { class: "convert-banner", type: "button", onclick: (e) => { const b = e.currentTarget; if (!b.dataset.ok) { b.dataset.ok = "1"; b.querySelector("b").textContent = `Tap again to track ${legacy.length} tool${legacy.length === 1 ? "" : "s"}`; return; } convertTruckTools(t, legacy); } },
        h("b", { text: `Track ${legacy.length} tool${legacy.length === 1 ? "" : "s"} individually` }), el("span", "t2", "Tools with an ID or serial move to the tool register, still on this truck")));
    }
    if (reg.length) { const rr = el("div", "rows reg-rows"); reg.forEach((x) => rr.append(toolRow(x, () => openTool(x.id), true))); page.append(rr); }
    if (!list.length && reg.length) { pages.append(page); continue; }
    if (!list.length) {
      page.append(h("div", { class: "empty" }, h("p", { text: S.truckShortOnly ? "Nothing short on this page." : k === "consumable"
        ? "No consumables yet. Materials checked out to this truck show up here." + (isStaff() ? " You can also add what it should carry." : "")
        : `No ${label.toLowerCase()} on this truck yet.` })));
    } else {
      const rows = el("div", "rows");
      list.forEach((l) => rows.append(truckLineRow(t, l)));
      page.append(rows);
    }
    pages.append(page);
  }
  view.append(pages);

  if (isStaff()) {
    const restock = lines.filter((l) => l.itemId && lineShort(l) > 0);
    view.append(h("div", { class: "btn-row" },
      restock.length ? h("button", { class: "primary", type: "button", onclick: () => restockTruck(t, restock) }, `Restock ${restock.length} short item${restock.length === 1 ? "" : "s"}`) : null,
      h("button", { class: "secondary", type: "button", onclick: () => openTruckForm(t) }, "Truck settings")));
  }

  // Swipe between pages; the tabs follow.
  let st;
  pages.addEventListener("scroll", () => {
    clearTimeout(st);
    st = setTimeout(() => {
      const idx = Math.round(pages.scrollLeft / Math.max(1, pages.clientWidth));
      const k = (PAGES[idx] || PAGES[0])[0];
      if (k !== S.truckPage) { S.truckPage = k; prefs.set("truckPage", k); syncPageTabs(); }
    }, 90);
  }, { passive: true });
  requestAnimationFrame(() => showTruckPage(S.truckPage, false));
}
function syncPageTabs() { document.querySelectorAll(".page-tabs .chip").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.page === S.truckPage))); }
function showTruckPage(k, smooth) {
  S.truckPage = k; prefs.set("truckPage", k); syncPageTabs();
  const pages = $("truckPages"); if (!pages) return;
  const idx = PAGES.findIndex(([x]) => x === k);
  const reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  pages.scrollTo({ left: idx * pages.clientWidth, behavior: smooth && !reduce ? "smooth" : "auto" });
}
document.addEventListener("keydown", (e) => {
  if (S.view !== "trucks" || !S.truckId || !$("truckPages") || /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || "")) return;
  const i = PAGES.findIndex(([x]) => x === S.truckPage);
  if (e.key === "ArrowRight" && i < PAGES.length - 1) showTruckPage(PAGES[i + 1][0], true);
  if (e.key === "ArrowLeft" && i > 0) showTruckPage(PAGES[i - 1][0], true);
});

function truckLineRow(t, l) {
  const pg = linePage(l), short = lineShort(l), isTool = pg !== "consumable";
  const meta = el("div", "t2");
  const bits = [];
  const svc = (l.service || []).map((x) => taskState(x)); const svcW = svc.length ? worst(svc) : null;
  if (l.toolId) bits.push("ID " + l.toolId);
  if (l.serial) bits.push("SN " + l.serial);
  if (l.par != null && l.par !== "") bits.push(`should have ${fmtQty(l.par)}`);
  meta.textContent = bits.join(" · ");
  const info = h("button", { class: "info grow", type: "button", onclick: () => openTruckLine(t, l) },
    el("div", "t1", l.name || "Untitled"), bits.length ? meta : null,
    short ? h("span", { class: "tag " + (num(l.qty) <= 0 ? "out" : "low"), text: isTool && num(l.qty) <= 0 ? "Missing" : `Short ${fmtQty(short)}` }) : null,
    svcW && svcW !== "ok" ? h("span", { class: "tag " + STATE_TAG[svcW][0], text: "🔧 " + STATE_TAG[svcW][1] }) : null);
  let right;
  if (canUseTruck(t) && (pg === "consumable" || isStaff())) {
    right = h("div", { class: "stepper sm" },
      h("button", { type: "button", "aria-label": "One less on truck", onclick: () => truckAdjust(t, l, -1) }, "−"),
      h("div", { class: "qty" }, fmtQty(num(l.qty)), el("small", null, l.unit || "pcs")),
      h("button", { type: "button", "aria-label": "One more on truck", onclick: () => truckAdjust(t, l, 1) }, "+"));
  } else {
    right = h("div", { class: "qty" }, fmtQty(num(l.qty)), el("small", null, l.unit || (isTool ? "on truck" : "pcs")));
  }
  return h("div", { class: "row truck-line" + (short ? (num(l.qty) <= 0 ? " out" : " low") : "") }, info, right);
}

// Quick +/- on a truck line, grouped for 1.5 s into one log entry.
const truckPending = new Map();
function applyTruckPending(tid, l) { const p = truckPending.get(tid + "/" + l.id); return p ? Object.assign({}, l, { qty: round(num(l.qty) + p.delta) }) : l; }
function truckAdjust(t, l, delta) {
  const cur = S.truckLines.find((x) => x.id === l.id); if (!cur) return;
  if (num(cur.qty) + delta < 0) return;
  const key = t.id + "/" + l.id;
  const p = truckPending.get(key) || { delta: 0, timer: null, t, base: Object.assign({}, cur) };
  p.delta = round(p.delta + delta); cur.qty = round(num(cur.qty) + delta);
  clearTimeout(p.timer); p.timer = setTimeout(() => flushTruckAdjust(key), 1500);
  truckPending.set(key, p); render();
}
function flushTruckAdjust(key) {
  const p = truckPending.get(key); truckPending.delete(key);
  if (!p || !p.delta) return;
  const b = fb.writeBatch(db);
  b.update(truckRef(p.t.id, p.base.id), { qty: fb.increment(p.delta), updatedAt: Date.now() });
  addLog(b, truckLog(p.delta < 0 ? "truck_use" : "truck_add", p.t, p.base, p.delta));
  commit(b, "Couldn't save the truck count.");
}
const flushAllTruck = () => [...truckPending.keys()].forEach(flushTruckAdjust);
window.addEventListener("pagehide", flushAllTruck);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushAllTruck(); });

function openTruckLine(t, l) {
  if (isStaff()) return openTruckLineForm(t, l, linePage(l));
  const kv = h("dl", { class: "kv" });
  const add = (k, v) => { if (v != null && v !== "") kv.append(h("dt", { text: k }), h("dd", { text: String(v) })); };
  add("On truck", `${fmtQty(num(l.qty))} ${l.unit || "pcs"}`); add("Should have", l.par != null ? fmtQty(l.par) : "");
  add("Tool ID", l.toolId); add("Serial", l.serial); add("Notes", l.notes);
  openSheet([h("h2", { text: l.name }), kv, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", style: "flex:1", onclick: closeSheet }, "Done"))]);
}

// ---------- add / edit a truck line (staff) ----------
function openTruckLineForm(t, l, page) {
  const err = h("div", { class: "error", hidden: true });
  const linked = l && l.itemId;
  const pageSel = h("select", { id: "tl-page" }, ...PAGES.map(([k, label]) => h("option", { value: k, selected: (l ? linePage(l) : page) === k }, label)));
  const items = S.items.slice().sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const itemSel = h("select", { id: "tl-item", disabled: !!l }, h("option", { value: "" }, l ? (linked ? "" : "Not linked") : "Not linked (type a name below)"),
    ...items.map((i) => h("option", { value: i.id, selected: l && l.itemId === i.id }, i.name)));
  const name = h("input", { id: "tl-name", value: l ? l.name || "" : "", maxlength: "120" });
  const toolId = h("input", { id: "tl-toolid", value: l ? l.toolId || "" : "", maxlength: "40", autocapitalize: "characters", placeholder: "e.g. T-014" });
  const serial = h("input", { id: "tl-serial", value: l ? l.serial || "" : "", maxlength: "60", autocapitalize: "characters" });
  const qty = h("input", { id: "tl-qty", type: "number", inputmode: "decimal", min: "0", step: "any", value: l ? num(l.qty) : page === "tools" ? 1 : 0 });
  const par = h("input", { id: "tl-par", type: "number", inputmode: "decimal", min: "0", step: "any", value: l && l.par != null ? l.par : page === "tools" ? 1 : "" });
  const unit = h("input", { id: "tl-unit", value: l ? l.unit || "" : "", maxlength: "20", placeholder: "pcs" });
  const notes = h("textarea", { id: "tl-notes", maxlength: "500" }); notes.value = l ? l.notes || "" : "";
  const toolFields = [h("label", {}, "Tool ID", toolId), h("label", {}, "Serial number", serial, h("button", { class: "linkish", type: "button", onclick: () => openScanner((code) => { serial.value = code; }) }, "Scan serial barcode"))];
  const linkLabel = h("label", { class: "full" }, "Stockroom item", itemSel, h("span", { class: "hint", text: "Link it so checkouts to this truck add to this line." }));
  const syncPage = () => { const pg = pageSel.value; toolFields.forEach((f) => (f.hidden = pg === "consumable")); };
  itemSel.addEventListener("change", () => { const it = itemById(itemSel.value); if (it) { name.value = it.name || ""; if (!unit.value) unit.value = it.unit || ""; } });
  pageSel.addEventListener("change", syncPage);

  let moveSel = null;
  if (l && linePage(l) !== "consumable") {
    const others = S.trucks.filter((x) => x.id !== t.id && x.active !== false);
    if (others.length) moveSel = h("select", { id: "tl-move" }, h("option", { value: "" }, "Keep on " + t.name), ...others.map((x) => h("option", { value: x.id }, "Move to " + x.name)));
  }
  const save = h("button", { class: "primary", type: "button" }, l ? "Save" : PAGE_ADD[page]);
  save.onclick = () => {
    err.hidden = true;
    const it = itemById(itemSel.value);
    const nm = name.value.trim() || (it ? it.name : "");
    if (!nm) { err.textContent = "Give it a name."; err.hidden = false; return; }
    const pg = pageSel.value;
    const optN = (v) => (String(v).trim() === "" ? null : Math.max(0, num(v)));
    const data = { name: nm, unit: unit.value.trim() || (it ? it.unit || "pcs" : "pcs"), par: optN(par.value), notes: notes.value.trim(),
      toolId: pg === "consumable" ? "" : toolId.value.trim(), serial: pg === "consumable" ? "" : serial.value.trim(), updatedAt: Date.now() };
    const newQty = optN(qty.value) || 0;
    const b = fb.writeBatch(db);
    if (l) {
      flushAllTruck();
      const diff = round(newQty - num(l.qty));
      Object.assign(data, linked ? { category: "consumable", page: pg === "consumable" ? fb.deleteField() : pg } : { category: pg });
      if (diff) data.qty = fb.increment(diff);
      const target = moveSel && moveSel.value ? S.trucks.find((x) => x.id === moveSel.value) : null;
      if (target) {
        const moved = Object.assign({}, l, data, { qty: newQty, updatedAt: Date.now() }); delete moved.id;
        if (moved.page && typeof moved.page !== "string") delete moved.page;
        const dest = linked ? truckRef(target.id, l.id) : newTruckLineRef(target.id);
        b.set(dest, moved, { merge: !!linked }); b.delete(truckRef(t.id, l.id));
        addLog(b, truckLog("truck_move", t, l, null, { note: `to ${target.name}`, toTruckId: target.id }));
      } else {
        b.update(truckRef(t.id, l.id), data);
        addLog(b, truckLog("truck_line", t, Object.assign({}, l, { name: nm }), diff || null, { note: "Edited" }));
      }
    } else {
      let r;
      if (it) {
        r = truckRef(t.id, "item_" + it.id);
        if (S.truckLines.some((x) => x.id === r.id)) { err.textContent = "That stockroom item is already on this truck. Edit the existing line instead."; err.hidden = false; return; }
        Object.assign(data, { category: "consumable", itemId: it.id }, pg === "consumable" ? {} : { page: pg });
      } else {
        r = newTruckLineRef(t.id);
        data.category = pg;
      }
      data.qty = newQty; data.createdAt = Date.now();
      b.set(r, data);
      addLog(b, truckLog("truck_line", t, { id: r.id, itemId: data.itemId, name: nm, qty: 0 }, newQty || null, { note: "Added to loadout" }));
    }
    commit(b, "Couldn't save.");
    closeSheet(); toast("Saved");
  };
  const del = l ? h("button", { class: "danger", type: "button" }, "Remove") : null;
  if (del) del.onclick = () => {
    if (!del.classList.contains("confirm")) { del.classList.add("confirm"); del.textContent = "Tap again to remove"; return; }
    const b = fb.writeBatch(db); b.delete(truckRef(t.id, l.id));
    addLog(b, truckLog("truck_remove", t, l, null, { note: "Removed from loadout" }));
    commit(b, "Couldn't remove."); closeSheet(); toast("Removed");
  };
  openSheet([h("h2", { text: l ? "Edit " + (l.name || "item") : PAGE_ADD[page] + " · " + t.name }),
    h("div", { class: "fields" },
      h("label", {}, "Page", pageSel),
      h("label", {}, "Unit", unit),
      linkLabel,
      h("label", { class: "full" }, "Name", name),
      ...toolFields,
      h("label", {}, "On truck now", qty),
      h("label", {}, "Should have", par, h("span", { class: "hint", text: "Leave blank if there's no set amount." })),
      h("label", { class: "full" }, "Notes", notes),
      moveSel ? h("label", { class: "full" }, "Move tool", moveSel) : null),
    err, h("div", { class: "actions" }, del, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), save)]);
  syncPage();
}

// ---------- truck settings (staff) ----------
function openTruckForm(t) {
  const err = h("div", { class: "error", hidden: true });
  const name = h("input", { value: t ? t.name : "", maxlength: "60", placeholder: "e.g. Truck 12" });
  const plate = h("input", { value: t ? t.plate || "" : "", maxlength: "20", autocapitalize: "characters", placeholder: "Plate or unit #" });
  const code = h("input", { value: t ? t.code || "" : "", maxlength: "20", autocapitalize: "characters", placeholder: "e.g. V12" });
  const vehicle = h("input", { value: t ? t.vehicle || "" : "", maxlength: "60", placeholder: "e.g. 2021 Ford F-250" });
  let photo = t ? t.photo || null : null;
  const pimg = h("div", { class: "tf-photo" }); const pfile = h("input", { type: "file", accept: "image/*", hidden: "" });
  const drawP = () => pimg.replaceChildren(photo ? h("img", { src: photo, alt: "" }) : el("span", "t2", "No photo"), h("button", { class: "secondary", type: "button", onclick: () => pfile.click() }, photo ? "Change photo" : "Add photo"), photo ? h("button", { class: "linkish", type: "button", onclick: () => { photo = null; drawP(); } }, "Remove") : null);
  pfile.addEventListener("change", async () => { const f = pfile.files && pfile.files[0]; pfile.value = ""; if (!f) return; try { photo = await shrinkImage(f, 800); drawP(); } catch (e) { toast("Couldn't read that photo."); } });
  drawP();
  const people = S.users.filter((u) => u.active).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const who = h("select", {}, h("option", { value: "" }, "Not assigned"), ...people.map((u) => h("option", { value: u.id, selected: t && t.assignedUid === u.id }, u.name)));
  const notes = h("textarea", { maxlength: "500" }); notes.value = t ? t.notes || "" : "";
  const active = h("input", { type: "checkbox", checked: !t || t.active !== false });
  const copyFrom = h("select", {}, h("option", { value: "" }, "Don't copy"), ...S.trucks.filter((x) => !t || x.id !== t.id).map((x) => h("option", { value: x.id }, x.name)));
  const save = h("button", { class: "primary", type: "button" }, t ? "Save" : "Add truck");
  save.onclick = async () => {
    err.hidden = true;
    if (!name.value.trim()) { err.textContent = "Give the truck a name."; err.hidden = false; return; }
    const u = userById(who.value);
    const data = { name: name.value.trim(), plate: plate.value.trim(), code: code.value.trim(), vehicle: vehicle.value.trim(), photo, assignedUid: u ? u.id : "", assignedName: u ? u.name : "", notes: notes.value.trim(), active: active.checked, updatedAt: Date.now() };
    const r = t ? fb.doc(db, "trucks", t.id) : fb.doc(col("trucks"));
    if (t) fb.updateDoc(r, data).catch((e) => toast(errText(e)));
    else fb.setDoc(r, Object.assign({ createdAt: Date.now() }, data)).catch((e) => toast(errText(e)));
    if (copyFrom.value) {
      save.disabled = true;
      try { await copyLoadout(copyFrom.value, r.id, data.name); }
      catch (e) { toast("Couldn't copy the loadout. " + errText(e)); }
    }
    closeSheet(); toast(t ? "Saved" : "Added " + data.name);
    if (!t) { S.truckId = r.id; S.pendingTruck = r.id; render(); }
  };
  openSheet([h("h2", { text: t ? "Truck settings" : "Add truck" }),
    h("div", { class: "fields" },
      h("label", {}, "Name", name), h("label", {}, "Plate / unit #", plate), h("label", {}, "Truck code", code), h("label", {}, "Year, make & model", vehicle),
      h("div", { class: "full" }, el("div", "section-title", "Photo"), pimg, pfile),
      h("label", { class: "full" }, "Assigned to", who, h("span", { class: "hint", text: "They see this truck, and materials they check out load onto it." })),
      h("label", { class: "full" }, "Copy loadout from", copyFrom, h("span", { class: "hint", text: "Copies the list of what to carry and how many, with nothing on the truck yet. Tool IDs and serials aren't copied." })),
      h("label", { class: "full" }, "Notes", notes),
      h("label", { class: "check full" }, active, "In service")),
    err, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), save)]);
}
async function copyLoadout(fromId, toId, toName) {
  const snap = await fb.getDocs(fb.collection(db, "trucks", fromId, "lines"));
  const src = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
  for (let i = 0; i < src.length; i += 400) {
    const b = fb.writeBatch(db);
    for (const l of src.slice(i, i + 400)) {
      const data = { name: l.name || "", unit: l.unit || "pcs", par: l.par == null ? null : l.par, notes: "", toolId: "", serial: "", category: l.category || "consumable", updatedAt: Date.now() };
      if (l.page) data.page = l.page;
      if (l.itemId) { data.itemId = l.itemId; b.set(truckRef(toId, "item_" + l.itemId), data, { merge: true }); }
      else b.set(newTruckLineRef(toId), Object.assign({ qty: 0, createdAt: Date.now() }, data));
    }
    commit(b, "Copy failed.");
  }
  toast(`Copied ${src.length} lines to ${toName}`);
}

// Put the shortfall of linked consumables into the checkout, aimed at this truck.
function restockTruck(t, lines) {
  for (const l of lines) S.cart[l.itemId] = lineShort(l);
  saveCart();
  Object.assign(S.checkoutForm, { truckId: t.id, foremanUid: t.assignedUid || S.checkoutForm.foremanUid });
  const u = userById(t.assignedUid); if (u && u.crewId && !S.checkoutForm.crewId) S.checkoutForm.crewId = u.crewId;
  go("cart");
  toast(`Added ${lines.length} item${lines.length === 1 ? "" : "s"} to the checkout for ${t.name}`);
}

// ---------- checkout: which truck gets the materials ----------
function autoTruckId(f) {
  const uid = f.foremanUid || (!isStaff() ? S.user.uid : "");
  if (!uid) return ""; // nobody chosen yet: don't guess (unassigned trucks have an empty assignee)
  const t = S.trucks.find((x) => x.assignedUid === uid && x.active !== false);
  return t ? t.id : "";
}
function resolveTruckId(f) { return f.truckId === "__none" ? "" : f.truckId || autoTruckId(f); }
function truckPicker(f) {
  const trucks = S.trucks.filter((t) => t.active !== false);
  const sel = h("select", { id: "co-truck" }, h("option", { value: "__none" }, "Don't load onto a truck"),
    ...trucks.map((t) => h("option", { value: t.id }, t.name + (t.assignedName ? " · " + t.assignedName : ""))));
  sel.value = resolveTruckId(f) || "__none";
  sel.addEventListener("change", (e) => (f.truckId = e.target.value));
  return h("label", { hidden: !trucks.length }, "Load onto truck", sel);
}

/* ================================================================
   Orders: what to reorder (grouped by supplier), create and share
   an order, receive deliveries (partial is fine).
   ================================================================ */
const OPEN = ["ordered", "partial"];
const STATUS_LABEL = { ordered: "Ordered", partial: "Partly received", received: "Received", cancelled: "Cancelled" };
const remainingOf = (l) => Math.max(0, round(num(l.qty) - num(l.received)));
function onOrder(itemId) {
  let n = 0;
  for (const o of S.orders) if (OPEN.includes(o.status)) for (const l of o.lines || []) if (l.itemId === itemId) n += remainingOf(l);
  return round(n);
}
const doNotOrder = (it) => /do\s*not\s*order/i.test(it.notes || "");
// Items at or below their reorder level that aren't already covered by an open order.
// Suggested amount brings stock up to twice the reorder level.
function reorderCandidates() {
  const out = [];
  for (const it of S.items) {
    if (level(it) === "ok" || doNotOrder(it)) continue;
    const min = it.min != null && it.min !== "" ? num(it.min) : 0;
    const target = Math.max(min * 2, min + 1, 1);
    const suggest = Math.ceil(Math.max(0, target - num(it.qty) - onOrder(it.id)));
    if (suggest > 0) out.push({ it, suggest });
  }
  return out;
}
function orderNumber(id, at) { return "OR-" + new Date(at).toISOString().slice(2, 10).replace(/-/g, "") + "-" + id.slice(0, 4).toUpperCase(); }

function adminOrders(box) {
  const cands = reorderCandidates();
  const groups = new Map();
  for (const c of cands) { const k = (c.it.supplier || "").trim() || "No supplier"; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); }
  const skipped = S.items.filter((it) => level(it) !== "ok" && doNotOrder(it)).length;

  const open = S.orders.filter((o) => OPEN.includes(o.status));
  box.append(el("div", "section-title", `Open orders (${open.length})`));
  if (!open.length) box.append(h("p", { class: "note", text: "Nothing on order. Orders you create below appear here until they're received." }));
  else { const rows = el("div", "rows"); open.forEach((o) => rows.append(orderRow(o))); box.append(rows); }

  box.append(el("div", "section-title", `Ready to order (${cands.length})`));
  if (!cands.length) box.append(h("div", { class: "empty" }, h("p", { text: "Everything is above its reorder level or already on order." })));
  else box.append(h("p", { class: "note", text: "Items at or below their reorder level. The suggested amount brings stock to twice the reorder level, minus anything already on order. Change amounts or untick items before creating the order." }));
  const sortedGroups = [...groups.entries()].sort((a, b) => (a[0] === "No supplier") - (b[0] === "No supplier") || b[1].length - a[1].length);
  for (const [sup, list] of sortedGroups) {
    const card = el("div", "order-group");
    const est = () => list.reduce((s, c) => s + (S.orderSkip[c.it.id] ? 0 : num(c.it.cost) * (S.orderDraft[c.it.id] ?? c.suggest)), 0);
    const estEl = el("span", "amt");
    const count = () => list.filter((c) => !S.orderSkip[c.it.id]).length;
    const btn = h("button", { class: "primary", type: "button" });
    const refresh = () => { const e = est(), n = count(); estEl.textContent = e ? "≈ " + money(e, 0) : ""; btn.textContent = n ? `Create order (${n})` : "Nothing selected"; btn.disabled = !n || sup === "No supplier"; };
    card.append(h("div", { class: "order-head" }, h("h3", { text: sup }), estEl));
    for (const c of list) {
      const it = c.it, id = it.id;
      const qtyEl = h("div", { class: "qty" }, fmtQty(S.orderDraft[id] ?? c.suggest), el("small", null, it.unit || "pcs"));
      const setQ = (v) => { S.orderDraft[id] = Math.max(1, round(v)); qtyEl.firstChild.textContent = fmtQty(S.orderDraft[id]); refresh(); };
      const chk = h("input", { type: "checkbox", checked: !S.orderSkip[id], "aria-label": "Include " + it.name });
      chk.addEventListener("change", () => { S.orderSkip[id] = !chk.checked; row.classList.toggle("skipped", !chk.checked); refresh(); });
      const sub = [`${fmtQty(num(it.qty))} in stock`, it.min != null ? `reorder at ${fmtQty(it.min)}` : "", onOrder(id) ? `${fmtQty(onOrder(id))} on order` : "", it.location].filter(Boolean).join(" · ");
      const row = h("div", { class: "order-line" + (S.orderSkip[id] ? " skipped" : "") },
        h("label", { class: "order-check" }, chk),
        h("div", { class: "grow" }, el("div", "t1", it.name), el("div", "t2", sub)),
        h("div", { class: "stepper sm" },
          h("button", { type: "button", "aria-label": "Order fewer", onclick: () => setQ((S.orderDraft[id] ?? c.suggest) - 1) }, "−"), qtyEl,
          h("button", { type: "button", "aria-label": "Order more", onclick: () => setQ((S.orderDraft[id] ?? c.suggest) + 1) }, "+")));
      card.append(row);
    }
    if (sup === "No supplier") card.append(h("p", { class: "note", text: "Set a supplier on these items (Items › Edit) to order them." }));
    btn.onclick = () => createOrder(sup, list.filter((c) => !S.orderSkip[c.it.id]).map((c) => ({ it: c.it, qty: S.orderDraft[c.it.id] ?? c.suggest })));
    card.append(h("div", { class: "actions" }, btn));
    refresh();
    box.append(card);
  }
  if (skipped) box.append(h("p", { class: "note", text: `${skipped} low item${skipped === 1 ? " is" : "s are"} marked "Do not order" in its notes and left out.` }));

  const past = S.orders.filter((o) => !OPEN.includes(o.status)).slice(0, 25);
  if (past.length) {
    box.append(el("div", "section-title", "Recent orders"));
    const rows = el("div", "rows"); past.forEach((o) => rows.append(orderRow(o))); box.append(rows);
  }
}
function orderRow(o) {
  const lines = o.lines || [];
  const got = lines.filter((l) => num(l.received) > 0).length;
  const tag = o.status === "received" ? "ok" : o.status === "cancelled" ? "" : o.status === "partial" ? "low" : "acc";
  return h("button", { class: "row", type: "button", onclick: () => openOrder(o.id) },
    h("div", { class: "grow" }, el("div", "t1", `${o.supplier} · ${o.number}`),
      el("div", "t2", `${fmtDate(o.createdAt)} · ${lines.length} item${lines.length === 1 ? "" : "s"}${o.status === "partial" ? ` · ${got} of ${lines.length} arrived` : ""} · by ${o.createdByName || ""}`)),
    el("span", "tag " + tag, STATUS_LABEL[o.status] || o.status));
}
function createOrder(supplier, picks) {
  if (!picks.length) return;
  const r = fb.doc(col("orders")); const now = Date.now();
  const doc = {
    number: orderNumber(r.id, now), supplier, status: "ordered", createdAt: now, serverAt: fb.serverTimestamp(),
    createdByUid: S.user.uid, createdByName: S.me.name, note: "",
    lines: picks.map(({ it, qty }) => ({ itemId: it.id, name: it.name || "", sku: it.sku || "", unit: it.unit || "pcs", qty, received: 0, unitCost: it.cost != null ? num(it.cost) : null })),
  };
  const b = fb.writeBatch(db);
  b.set(r, doc);
  addLog(b, logEntry("order", null, null, { orderId: r.id, orderNumber: doc.number, supplier, lineCount: doc.lines.length }));
  commit(b, "The order didn't save.");
  picks.forEach(({ it }) => { delete S.orderDraft[it.id]; delete S.orderSkip[it.id]; });
  S.orders = [Object.assign({ id: r.id }, doc)].concat(S.orders);
  render(); openOrder(r.id, true);
  toast(`Created ${doc.number} for ${supplier}`);
}
function orderText(o) {
  const lines = (o.lines || []).filter((l) => remainingOf(l) > 0);
  return [`Order ${o.number}`, `ProCore Foundation Repair Systems`, `Supplier: ${o.supplier}`, `Date: ${fmtDate(o.createdAt)}`, "",
    ...lines.map((l) => `• ${fmtQty(remainingOf(l))} ${l.unit} — ${l.name}${l.sku ? " (" + l.sku + ")" : ""}`), "",
    "Please confirm availability and delivery date. Thank you."].join("\n");
}
async function shareOrder(o) {
  const text = orderText(o);
  if (navigator.share) { try { await navigator.share({ title: `Order ${o.number}`, text }); return; } catch (e) { if (e && e.name === "AbortError") return; } }
  try { await navigator.clipboard.writeText(text); toast("Order copied. Paste it into an email or text to your supplier.", 3500); }
  catch (e) { openSheet([h("h2", { text: "Copy this order" }), h("textarea", { class: "copybox", readonly: true, rows: "12" }, text), h("p", { class: "note", text: "Select all, copy, then paste into an email or message." }), h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", style: "flex:1", onclick: closeSheet }, "Done"))]); }
}
function openOrder(id, justCreated) {
  const o = S.orders.find((x) => x.id === id); if (!o) return;
  const lines = o.lines || [];
  const table = h("table", {}, h("thead", {}, h("tr", {}, h("th", { text: "Item" }), h("th", { class: "n", text: "Ordered" }), h("th", { class: "n", text: "Received" }))),
    h("tbody", {}, ...lines.map((l) => h("tr", {}, h("td", { text: l.name }), h("td", { class: "n", text: `${fmtQty(l.qty)} ${l.unit}` }), h("td", { class: "n", text: fmtQty(num(l.received)) })))));
  const isOpen = OPEN.includes(o.status);
  const anyReceived = lines.some((l) => num(l.received) > 0);
  const cancel = isOpen && !anyReceived ? h("button", { class: "danger", type: "button" }, "Cancel order") : null;
  if (cancel) cancel.onclick = () => {
    if (!cancel.classList.contains("confirm")) { cancel.classList.add("confirm"); cancel.textContent = "Tap again to cancel"; return; }
    const b = fb.writeBatch(db);
    b.update(fb.doc(db, "orders", o.id), { status: "cancelled", cancelledAt: Date.now(), cancelledByName: S.me.name });
    addLog(b, logEntry("order_cancel", null, null, { orderId: o.id, orderNumber: o.number, supplier: o.supplier }));
    commit(b, "Couldn't cancel."); closeSheet(); toast("Order cancelled");
  };
  openSheet([h("h2", { text: `${o.supplier} · ${o.number}` }),
    h("dl", { class: "kv" }, h("dt", { text: "Status" }), h("dd", { text: STATUS_LABEL[o.status] || o.status }), h("dt", { text: "Created" }), h("dd", { text: `${new Date(o.createdAt).toLocaleString()} by ${o.createdByName || ""}` }),
      o.receivedAt ? h("dt", { text: "Last delivery" }) : null, o.receivedAt ? h("dd", { text: `${new Date(o.receivedAt).toLocaleString()} by ${o.receivedByName || ""}` }) : null),
    justCreated ? h("p", { class: "note", text: "Next: send it to your supplier with Share order. When the delivery arrives, open it here and tap Receive delivery." }) : null,
    h("div", { class: "tablewrap", style: "margin-top:12px" }, table),
    h("div", { class: "btn-row" },
      isOpen ? h("button", { class: "primary", type: "button", onclick: () => openReceive(o.id) }, "Receive delivery") : null,
      isOpen ? h("button", { class: "secondary", type: "button", onclick: () => shareOrder(o) }, "Share order") : null),
    h("div", { class: "actions" }, cancel, h("button", { class: "secondary", type: "button", style: "flex:1", onclick: closeSheet }, "Done"))]);
}
function openReceive(id) {
  const o = S.orders.find((x) => x.id === id); if (!o) return;
  const lines = (o.lines || []).map((l, i) => Object.assign({ i }, l)).filter((l) => remainingOf(l) > 0);
  const inputs = lines.map((l) => {
    const it = itemById(l.itemId);
    const q = h("input", { type: "number", inputmode: "decimal", min: "0", step: "any", value: remainingOf(l), "aria-label": "Received " + l.name });
    const c = h("input", { type: "number", inputmode: "decimal", min: "0", step: "0.01", value: l.unitCost != null ? l.unitCost : it && it.cost != null ? it.cost : "", placeholder: "$", "aria-label": "Price paid each for " + l.name });
    return { l, it, q, c };
  });
  const err = h("div", { class: "error", hidden: true });
  const save = h("button", { class: "primary", type: "button" }, "Add to stock");
  save.onclick = () => {
    const got = inputs.map((x) => ({ x, qty: Math.max(0, num(x.q.value)), cost: x.c.value.trim() === "" ? null : Math.max(0, num(x.c.value)) })).filter((g) => g.qty > 0);
    if (!got.length) { err.textContent = "Enter how many of at least one item arrived."; err.hidden = false; return; }
    const now = Date.now();
    const newLines = (o.lines || []).map((l) => Object.assign({}, l));
    const b = fb.writeBatch(db);
    for (const { x, qty, cost } of got) {
      const nl = newLines[x.l.i]; nl.received = round(num(nl.received) + qty); if (cost != null) nl.unitCost = cost;
      if (x.it) {
        flushAdjust(x.it.id);
        const upd = { qty: fb.increment(qty), updatedAt: now };
        if (cost != null && cost !== num(x.it.cost) ) upd.cost = cost;
        b.update(ref("items", x.it.id), upd);
        addLog(b, logEntry("receive", x.it, qty, { orderId: o.id, orderNumber: o.number, supplier: o.supplier, unitCost: cost != null ? cost : x.it.cost ?? null }));
      }
    }
    const done = newLines.every((l) => remainingOf(l) === 0);
    b.update(fb.doc(db, "orders", o.id), { lines: newLines, status: done ? "received" : "partial", receivedAt: now, receivedByName: S.me.name });
    commit(b, "Couldn't record the delivery.");
    closeSheet(); toast(done ? `${o.number} fully received. Stock updated.` : `Partial delivery recorded. ${newLines.filter((l) => remainingOf(l) > 0).length} item(s) still to come.`, 3500);
  };
  openSheet([h("h2", { text: "Receive delivery" }), h("p", { class: "note", text: `${o.supplier} · ${o.number}. Enter what actually arrived. Anything left over stays on order. Price paid updates the item's cost.` }),
    h("div", { class: "receive-list" }, ...inputs.map(({ l, q, c }) => h("div", { class: "receive-line" },
      h("div", { class: "grow" }, el("div", "t1", l.name), el("div", "t2", `${fmtQty(remainingOf(l))} ${l.unit} expected`)),
      h("label", {}, "Arrived", q), h("label", {}, "Each $", c)))),
    err, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), save)]);
}

/* ================================================================
   Returns: material coming back to the stockroom from a truck or a
   job. Recorded by staff. Reports subtract returns.
   ================================================================ */
function renderReturn(view) {
  $("viewTitle").textContent = "Return";
  view.replaceChildren(cartModeSwitch());
  const f = S.returnForm;
  const trucks = S.trucks.filter((t) => t.active !== false);
  const src = h("select", { id: "rt-truck" }, h("option", { value: "" }, "Not from a truck (job site or shop)"), ...trucks.map((t) => h("option", { value: t.id, selected: f.truckId === t.id }, "From " + t.name + (t.assignedName ? " · " + t.assignedName : ""))));
  src.addEventListener("change", (e) => {
    f.truckId = e.target.value; S.returnCart = {};
    const t = S.trucks.find((x) => x.id === f.truckId);
    if (t && t.assignedUid) { f.byUid = t.assignedUid; const u = userById(t.assignedUid); if (u && u.crewId) f.crewId = u.crewId; }
    render();
  });
  const colA = el("div", "col"), colB = el("div", "col");
  view.append(h("div", { class: "split" }, colA, colB));
  colA.append(el("div", "section-title", "Coming back from"), h("div", { class: "form-card" }, h("label", {}, "Source", src)));

  const truck = S.trucks.find((t) => t.id === f.truckId);
  const lines = Object.keys(S.returnCart).filter((id) => S.returnCart[id] > 0).map((id) => ({ id, it: itemById(id), qty: S.returnCart[id] })).filter((l) => l.it);
  const box = el("div", "rows");
  const stepper = (id, max) => {
    const v = S.returnCart[id] || 0;
    return h("div", { class: "stepper sm" },
      h("button", { type: "button", "aria-label": "Fewer", onclick: () => { const n = round(v - 1); if (n <= 0) delete S.returnCart[id]; else S.returnCart[id] = n; render(); } }, "−"),
      h("div", { class: "qty" }, fmtQty(v)),
      h("button", { type: "button", "aria-label": "More", disabled: max != null && v >= max, onclick: () => { S.returnCart[id] = round(v + 1); render(); } }, "+"));
  };
  colA.append(el("div", "section-title", "Materials"));
  if (truck) {
    watchTruckLines(truck.id);
    const tl = S.truckLines.filter((l) => l.itemId && num(l.qty) > 0 && itemById(l.itemId));
    if (!S.truckLinesLoaded) box.append(h("p", { class: "status", text: "Loading truck…", style: "padding:12px 14px" }));
    else if (!tl.length) box.append(h("p", { class: "note", text: `${truck.name} has no stockroom materials on it to return.`, style: "padding:0 14px 12px" }));
    tl.forEach((l) => box.append(h("div", { class: "cart-line" },
      h("div", { style: "min-width:0" }, el("div", "t1 name", l.name), el("div", "sub", `${fmtQty(num(l.qty))} ${l.unit || "pcs"} on truck`)),
      stepper(l.itemId, num(l.qty)))));
  } else {
    const q = h("input", { type: "search", placeholder: "Find an item to return", value: S.returnQ, "aria-label": "Find an item to return", id: "rt-q" });
    q.addEventListener("input", (e) => { S.returnQ = e.target.value; drawPicks(); });
    const picks = el("div", "picks");
    function drawPicks() {
      picks.replaceChildren();
      const s = S.returnQ.trim().toLowerCase(); if (!s) return;
      S.items.filter((i) => [i.name, i.sku, i.barcode, i.location].some((x) => (x || "").toLowerCase().includes(s))).slice(0, 8)
        .forEach((i) => picks.append(h("button", { class: "pick", type: "button", onclick: () => { S.returnCart[i.id] = (S.returnCart[i.id] || 0) + 1; S.returnQ = ""; render(); } }, i.name, el("span", "t2", i.location || ""))));
    }
    drawPicks();
    colA.append(h("div", { class: "toolbar" }, q), picks);
    lines.forEach((l) => box.append(h("div", { class: "cart-line" },
      h("div", { style: "min-width:0" }, el("div", "t1 name", l.it.name), el("div", "sub", `${fmtQty(num(l.it.qty))} in stockroom${l.it.cost != null ? " · " + money(num(l.it.cost) * l.qty) : ""}`)),
      stepper(l.id, null))));
    if (!lines.length) box.append(h("p", { class: "note", text: "Search above and tap an item to add it.", style: "padding:12px 14px" }));
  }
  const total = lines.reduce((s, l) => s + num(l.it.cost) * l.qty, 0);
  if (lines.length) box.append(h("div", { class: "cart-total" }, el("span", null, `${lines.length} item${lines.length === 1 ? "" : "s"} back to stock`), el("span", "amt", money(total))));
  colA.append(box);

  const people = S.users.filter((u) => u.active).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const by = h("select", { id: "rt-by" }, h("option", { value: "" }, "Choose a person…"), ...people.map((u) => h("option", { value: u.id, selected: f.byUid === u.id }, u.name)));
  by.addEventListener("change", (e) => { f.byUid = e.target.value; const u = userById(f.byUid); if (u && u.crewId && !f.crewId) { f.crewId = u.crewId; const c = $("rt-crew"); if (c) c.value = u.crewId; } });
  const crews = S.crews.filter((c) => c.active !== false);
  const crew = h("select", { id: "rt-crew" }, h("option", { value: "" }, "Choose a crew…"), ...crews.map((c) => h("option", { value: c.id, selected: f.crewId === c.id }, c.name)));
  crew.addEventListener("change", (e) => (f.crewId = e.target.value));
  const jobs = S.jobs.filter((j) => j.active !== false);
  const job = h("select", { id: "rt-job" }, h("option", { value: "" }, "Not for a specific job"), ...jobs.map((j) => h("option", { value: j.id, selected: f.jobId === j.id }, j.po ? `${j.po} · ${j.name}` : j.name)));
  job.addEventListener("change", (e) => (f.jobId = e.target.value));
  const note = h("textarea", { id: "rt-note", placeholder: "Optional, e.g. condition", maxlength: "500" }); note.value = f.note;
  note.addEventListener("input", (e) => (f.note = e.target.value));
  colB.append(el("div", "section-title", "Details"), h("div", { class: "form-card" },
    h("label", {}, "Returned by", by), h("label", {}, "Crew", crew, h("span", { class: "hint", text: "The crew's usage in reports goes down by what they return." })),
    h("label", {}, "Job / PO", job), h("label", {}, "Note", note)));
  const err = h("div", { class: "error", hidden: true });
  const submit = h("button", { class: "primary", type: "button", style: "width:100%" }, "Record return");
  submit.onclick = () => {
    const problems = [];
    if (!lines.length) problems.push("add at least one item");
    if (!f.byUid) problems.push("choose who returned it");
    if (!f.crewId) problems.push("choose a crew");
    if (problems.length) { err.textContent = "Before saving, " + problems.join(", ") + "."; err.hidden = false; return; }
    doReturn(lines, truck);
  };
  colB.append(h("div", { class: "actions" }, err, submit));
}
function doReturn(lines, truck) {
  const f = S.returnForm;
  const who = userById(f.byUid); const crew = S.crews.find((c) => c.id === f.crewId); const job = S.jobs.find((j) => j.id === f.jobId);
  const r = fb.doc(col("returns")); const now = Date.now();
  const outLines = lines.map((l) => ({ itemId: l.it.id, name: l.it.name || "", sku: l.it.sku || "", unit: l.it.unit || "pcs", qty: l.qty, unitCost: l.it.cost != null ? num(l.it.cost) : null, lineTotal: Math.round(num(l.it.cost) * l.qty * 100) / 100 }));
  const doc = {
    at: now, serverAt: fb.serverTimestamp(), number: "RT-" + new Date(now).toISOString().slice(2, 10).replace(/-/g, "") + "-" + r.id.slice(0, 4).toUpperCase(),
    createdByUid: S.user.uid, createdByName: S.me.name, returnedByUid: f.byUid, returnedByName: who ? who.name : "",
    crewId: f.crewId, crewName: crew ? crew.name : "", jobId: job ? job.id : "", jobName: job ? job.name : "", po: job ? job.po || "" : "",
    truckId: truck ? truck.id : "", truckName: truck ? truck.name : "", note: f.note.trim(), lines: outLines,
    totalQty: round(outLines.reduce((s, l) => s + l.qty, 0)), totalCost: Math.round(outLines.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100,
  };
  const b = fb.writeBatch(db);
  b.set(r, doc);
  for (const l of lines) {
    flushAdjust(l.it.id);
    b.update(ref("items", l.it.id), { qty: fb.increment(l.qty), updatedAt: now });
    if (truck) b.update(fb.doc(db, "trucks", truck.id, "lines", "item_" + l.it.id), { qty: fb.increment(-l.qty), updatedAt: now });
    addLog(b, logEntry("return", l.it, l.qty, { returnId: r.id, returnNumber: doc.number, returnedBy: doc.returnedByName, crewName: doc.crewName, jobName: doc.jobName, po: doc.po, truckName: doc.truckName }));
  }
  commit(b, "The return didn't save.");
  S.returnCart = {}; S.returnForm = { truckId: "", byUid: "", crewId: "", jobId: "", jobOther: "", note: "" };
  S.returns = [Object.assign({ id: r.id }, doc)].concat(S.returns);
  render(); openReturnDetail(Object.assign({ id: r.id }, doc));
  toast(`Return ${doc.number} recorded. Stock updated.`, 3000);
}
function returnRow(r) {
  return h("button", { class: "row", type: "button", onclick: () => openReturnDetail(r) },
    h("div", { class: "grow" }, el("div", "t1", `Return · ${r.returnedByName || "Unknown"} · ${r.crewName || "No crew"}`),
      el("div", "t2", `${fmtDateTime(r.at)}${r.truckName ? " · from " + r.truckName : ""}${r.po ? " · " + r.po : r.jobName ? " · " + r.jobName : ""}`),
      el("div", "t2", `${r.lines.length} item${r.lines.length === 1 ? "" : "s"} · ${r.number}`)),
    h("div", { class: "amt ret" }, "−" + money(r.totalCost)));
}
function openReturnDetail(r) {
  const kv = h("dl", { class: "kv" });
  const add = (k, v) => { if (v) kv.append(h("dt", { text: k }), h("dd", { text: v })); };
  add("Returned by", r.returnedByName); add("Crew", r.crewName); add("From truck", r.truckName); add("Job", r.jobName); add("PO", r.po);
  add("Date", new Date(r.at).toLocaleString()); add("Recorded by", r.createdByName); add("Note", r.note);
  const table = h("table", {}, h("thead", {}, h("tr", {}, h("th", { text: "Item" }), h("th", { class: "n", text: "Qty" }), h("th", { class: "n", text: "Value" }))),
    h("tbody", {}, ...r.lines.map((l) => h("tr", {}, h("td", { text: l.name }), h("td", { class: "n", text: `${fmtQty(l.qty)} ${l.unit}` }), h("td", { class: "n", text: money(l.lineTotal) }))),
      h("tr", { class: "total" }, h("td", { text: "Total back to stock" }), h("td", { class: "n", text: fmtQty(r.totalQty) }), h("td", { class: "n", text: money(r.totalCost) }))));
  openSheet([h("h2", { text: "Return " + r.number }), kv, el("div", "section-title", "Materials"), h("div", { class: "tablewrap" }, table),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", style: "flex:1", onclick: closeSheet }, "Done"))]);
}

/* ================================================================
   Maintenance reminders for trucks and their tools.
   Truck tasks live on the truck doc (service: [...]); tool tasks live
   on the tool's line doc so they travel with the tool when it moves.
   Each task repeats every N km and/or N days.
   ================================================================ */
const DAY = 864e5, SOON_DAYS = 14, SOON_KM = 500;
const TRUCK_TEMPLATES = [
  { name: "Oil change", everyKm: 8000, everyDays: 180 }, { name: "Tire rotation", everyKm: 10000, everyDays: null },
  { name: "Brake check", everyKm: 20000, everyDays: 365 }, { name: "Safety inspection", everyKm: null, everyDays: 365 },
  { name: "Registration renewal", everyKm: null, everyDays: 365 }, { name: "Insurance renewal", everyKm: null, everyDays: 365 },
];
const TOOL_TEMPLATES = [{ name: "Inspection", everyKm: null, everyDays: 365 }, { name: "Service", everyKm: null, everyDays: 180 }];
const newTaskId = () => Math.random().toString(36).slice(2, 10);
const fmtKm = (n) => Math.round(num(n)).toLocaleString("en-CA") + " km";
function withNext(t) {
  const nextAt = t.lastAt && t.everyDays ? t.lastAt + t.everyDays * DAY : null;
  const nextKm = t.lastKm != null && t.everyKm ? num(t.lastKm) + num(t.everyKm) : null;
  return Object.assign({}, t, { nextAt, nextKm });
}
// "overdue" | "due" (no record yet) | "soon" | "ok"
function taskState(t, odo) {
  if (!t.lastAt && t.lastKm == null) return "due";
  const now = Date.now();
  if ((t.nextAt && now >= t.nextAt) || (t.nextKm && odo != null && num(odo) >= t.nextKm)) return "overdue";
  if ((t.nextAt && t.nextAt - now <= SOON_DAYS * DAY) || (t.nextKm && odo != null && t.nextKm - num(odo) <= SOON_KM)) return "soon";
  return "ok";
}
const STATE_RANK = { overdue: 3, due: 2, soon: 1, ok: 0 };
const STATE_TAG = { overdue: ["out", "Overdue"], due: ["low", "Needs first record"], soon: ["low", "Due soon"], ok: ["ok", "OK"] };
function worst(states) { return states.reduce((w, s) => (STATE_RANK[s] > STATE_RANK[w] ? s : w), "ok"); }
// Truck-level status from the truck doc alone (truck tasks + the tool summary saved on it).
function truckServiceState(t) {
  const states = (t.service || []).map((x) => taskState(x, t.odometer));
  const ts = t.toolSvc;
  if (ts) {
    if (ts.hasNew) states.push("due");
    if (ts.dueAt) states.push(Date.now() >= ts.dueAt ? "overdue" : ts.dueAt - Date.now() <= SOON_DAYS * DAY ? "soon" : "ok");
  }
  if (!states.length) return null;
  const w = worst(states);
  return { state: w, count: states.filter((s) => s === w).length };
}
function dueText(t, odo) {
  if (!t.lastAt && t.lastKm == null) return "No service recorded yet";
  const bits = [];
  if (t.nextAt) { const d = Math.round((t.nextAt - Date.now()) / DAY); bits.push(d < 0 ? `${-d} day${d === -1 ? "" : "s"} overdue (${fmtDate(t.nextAt)})` : d === 0 ? "due today" : `due ${fmtDate(t.nextAt)}`); }
  if (t.nextKm) { if (odo != null) { const k = t.nextKm - num(odo); bits.push(k <= 0 ? `${fmtKm(-k)} over (${fmtKm(t.nextKm)})` : `at ${fmtKm(t.nextKm)} (${fmtKm(k)} to go)`); } else bits.push(`at ${fmtKm(t.nextKm)}`); }
  return bits.join(" or ");
}
const everyText = (t) => "Every " + [t.everyKm ? fmtKm(t.everyKm) : "", t.everyDays ? (t.everyDays % 365 === 0 ? `${t.everyDays / 365} year${t.everyDays === 365 ? "" : "s"}` : `${t.everyDays} days`) : ""].filter(Boolean).join(" or ");
function toolSummary(lines) {
  let dueAt = null, hasNew = false;
  for (const l of lines) for (const x of l.service || []) {
    if (!x.lastAt && x.lastKm == null) hasNew = true;
    else if (x.nextAt && (dueAt == null || x.nextAt < dueAt)) dueAt = x.nextAt;
  }
  return { dueAt, hasNew };
}
function serviceChip(t, onclick) {
  const st = truckServiceState(t);
  const [cls, label] = st ? STATE_TAG[st.state] : ["", "No service schedule"];
  const txt = st && st.state !== "ok" ? `${label}${st.count > 1 ? " (" + st.count + ")" : ""}` : st ? "Service: all good" : label;
  return h("button", { class: "svc-chip tag " + cls, type: "button", onclick }, "🔧 " + txt);
}
const canOdometer = (t) => isStaff() || (t && t.assignedUid === S.user.uid);
const dateInputValue = (ms) => { const d = new Date(ms); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const parseDateInput = (v) => { const [y, m, d] = v.split("-").map(Number); return y ? new Date(y, m - 1, d, 12).getTime() : null; };
const optNum = (v) => (String(v).trim() === "" ? null : Math.max(0, num(v)));

function openTruckService(tid) {
  const t = S.trucks.find((x) => x.id === tid); if (!t) return;
  const lines = truckToolEntries(t);
  const nodes = [h("h2", { text: "Service · " + t.name })];
  // odometer
  const odoTxt = t.odometer != null ? fmtKm(t.odometer) : "Not recorded";
  const odoMeta = t.odometerAt ? `updated ${fmtDate(t.odometerAt)}${t.odometerBy ? " by " + t.odometerBy : ""}` : "";
  const odoBox = h("div", { class: "odo" }, h("div", {}, el("div", "k", "Odometer"), el("div", "v", odoTxt), odoMeta ? el("div", "t2", odoMeta) : null));
  if (canOdometer(t)) {
    const inp = h("input", { type: "number", inputmode: "numeric", min: "0", step: "1", placeholder: "km", value: t.odometer != null ? Math.round(t.odometer) : "", "aria-label": "Odometer in km" });
    const save = h("button", { class: "secondary", type: "button" }, "Update");
    save.onclick = () => {
      const v = optNum(inp.value); if (v == null) return;
      if (t.odometer != null && v < num(t.odometer) && !save.dataset.ok) { save.dataset.ok = "1"; save.textContent = "Lower than before. Save anyway?"; return; }
      const b = fb.writeBatch(db);
      b.update(fb.doc(db, "trucks", t.id), { odometer: v, odometerAt: Date.now(), odometerBy: S.me.name });
      addLog(b, logEntry("truck_odometer", null, null, { truckId: t.id, truckName: t.name, note: fmtKm(v) }));
      commit(b, "Couldn't save the odometer.");
      Object.assign(t, { odometer: v, odometerAt: Date.now(), odometerBy: S.me.name }); toast("Odometer saved"); openTruckService(t.id);
    };
    odoBox.append(h("div", { class: "odo-edit" }, inp, save));
  }
  nodes.push(odoBox);

  // truck tasks
  nodes.push(el("div", "section-title", "Truck"));
  const truckTasks = (t.service || []).slice().sort((a, b) => STATE_RANK[taskState(b, t.odometer)] - STATE_RANK[taskState(a, t.odometer)]);
  if (truckTasks.length) { const rows = el("div", "rows"); truckTasks.forEach((x) => rows.append(taskRow(t, null, x))); nodes.push(rows); }
  else nodes.push(h("p", { class: "note", text: isStaff() ? "No service tasks yet. Add oil changes, inspections and renewals below." : "No service schedule set up for this truck yet." }));
  if (isStaff()) nodes.push(h("button", { class: "secondary add-line", type: "button", onclick: () => openServiceTask(t.id, null, null) }, "+ Add truck service task"));

  // tool tasks
  nodes.push(el("div", "section-title", "Tools"));
  const toolRows = [];
  for (const l of lines) for (const x of l.service || []) toolRows.push({ l, x });
  toolRows.sort((a, b) => STATE_RANK[taskState(b.x)] - STATE_RANK[taskState(a.x)]);
  if (toolRows.length) { const rows = el("div", "rows"); toolRows.forEach(({ l, x }) => rows.append(taskRow(t, l, x))); nodes.push(rows); }
  else nodes.push(h("p", { class: "note", text: lines.length ? "No tool service set up yet." : "Add tools on the Tools page first." }));
  if (isStaff() && lines.length) nodes.push(h("button", { class: "secondary add-line", type: "button", onclick: () => openServiceTask(t.id, "pick", null) }, "+ Add tool service task"));

  // history (staff can read the log)
  if (isStaff()) {
    const hist = S.log.filter((l) => l.truckId === t.id && (l.type === "truck_service" || l.type === "truck_odometer")).slice(0, 10);
    if (hist.length) { nodes.push(el("div", "section-title", "Recent")); const rows = el("div", "rows"); hist.forEach((l) => rows.append(logRow(l))); nodes.push(rows); }
  }
  nodes.push(h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", style: "flex:1", onclick: closeSheet }, "Done")));
  openSheet(nodes);
}
function taskRow(t, line, x) {
  const st = taskState(x, t.odometer);
  const [cls, label] = STATE_TAG[st];
  return h("button", { class: "row", type: "button", onclick: () => openServiceTask(t.id, line ? line.id : null, x.id) },
    h("div", { class: "grow" }, el("div", "t1", line ? `${line.name}${line.toolId ? " (" + line.toolId + ")" : ""} · ${x.name}` : x.name),
      el("div", "t2", [everyText(x), dueText(x, line ? null : t.odometer)].filter(Boolean).join(" · "))),
    el("span", "tag " + cls, label));
}
// Save the task list for the truck (lineId null) or a tool line, plus the truck's tool summary.
function saveTasks(b, t, lineId, tasks) {
  if (lineId) {
    if (lineId.startsWith("reg:")) {
      const tool = S.tools.find((x) => x.id === lineId.slice(4));
      b.update(fb.doc(db, "tools", lineId.slice(4)), { service: tasks, updatedAt: Date.now() }); if (tool) tool.service = tasks;
    } else {
      b.update(truckRef(t.id, lineId), { service: tasks, updatedAt: Date.now() });
      const local = S.truckLines.find((l) => l.id === lineId); if (local) local.service = tasks;
    }
    const lines = truckToolEntries(t);
    b.update(fb.doc(db, "trucks", t.id), { toolSvc: toolSummary(lines) });
    t.toolSvc = toolSummary(lines);
  } else {
    b.update(fb.doc(db, "trucks", t.id), { service: tasks, updatedAt: Date.now() });
    t.service = tasks;
  }
}
function openServiceTask(tid, lineId, taskId) {
  const t = S.trucks.find((x) => x.id === tid); if (!t) return;
  const tools = truckToolEntries(t);
  let line = lineId && lineId !== "pick" ? tools.find((l) => l.id === lineId) : null;
  const list = () => (line ? line.service || [] : lineId === "pick" ? [] : t.service || []);
  const x = taskId ? list().find((k) => k.id === taskId) : null;
  const err = h("div", { class: "error", hidden: true });
  const nodes = [h("h2", { text: x ? x.name : lineId ? "Add tool service" : "Add truck service" })];
  if (x) {
    const st = taskState(x, line ? null : t.odometer);
    nodes.push(h("p", { class: "note" }, h("span", { class: "tag " + STATE_TAG[st][0], text: STATE_TAG[st][1] }), " ", [everyText(x), dueText(x, line ? null : t.odometer)].join(" · ")));
    if (x.lastAt || x.lastKm != null) nodes.push(h("p", { class: "note", text: `Last done ${x.lastAt ? fmtDate(x.lastAt) : ""}${x.lastKm != null ? " at " + fmtKm(x.lastKm) : ""}${x.lastBy ? " by " + x.lastBy : ""}` }));
  }
  // mark done (staff)
  if (x && isStaff()) {
    const d = h("input", { type: "date", value: dateInputValue(Date.now()) });
    const km = h("input", { type: "number", inputmode: "numeric", min: "0", step: "1", value: !line && t.odometer != null ? Math.round(t.odometer) : "", placeholder: "km" });
    const cost = h("input", { type: "number", inputmode: "decimal", min: "0", step: "0.01", placeholder: "$" });
    const note = h("input", { placeholder: "e.g. Shop name, parts replaced", maxlength: "200" });
    const done = h("button", { class: "primary", type: "button" }, "Mark done");
    done.onclick = () => {
      const at = parseDateInput(d.value); if (!at) { err.textContent = "Pick the date it was done."; err.hidden = false; return; }
      const k = line ? null : optNum(km.value);
      const tasks = list().map((y) => (y.id === x.id ? withNext(Object.assign({}, y, { lastAt: at, lastKm: k, lastBy: S.me.name, lastNote: note.value.trim() })) : y));
      const b = fb.writeBatch(db);
      saveTasks(b, t, line ? line.id : null, tasks);
      if (!line && k != null && (t.odometer == null || k > num(t.odometer))) { b.update(fb.doc(db, "trucks", t.id), { odometer: k, odometerAt: Date.now(), odometerBy: S.me.name }); t.odometer = k; }
      addLog(b, logEntry("truck_service", line ? { id: null, name: line.name, qty: 0 } : null, null,
        { truckId: t.id, truckName: t.name, task: x.name, km: k, cost: optNum(cost.value), note: [x.name, k != null ? fmtKm(k) : "", optNum(cost.value) != null ? money(optNum(cost.value)) : "", note.value.trim()].filter(Boolean).join(" · ") }));
      commit(b, "Couldn't save."); toast(`${x.name} recorded`); openTruckService(t.id);
    };
    nodes.push(el("div", "section-title", "Record service done"),
      h("div", { class: "fields" }, h("label", {}, "Date", d), line ? null : h("label", {}, "Odometer", km), h("label", {}, "Cost (CAD $)", cost), h("label", { class: line ? "" : "full" }, "Note", note)),
      h("div", { class: "actions" }, done));
  }
  if (!isStaff()) { nodes.push(h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", style: "flex:1", onclick: () => openTruckService(t.id) }, "Back"))); openSheet(nodes); return; }

  // add / edit schedule
  const name = h("input", { value: x ? x.name : "", maxlength: "60", placeholder: "e.g. Oil change" });
  const everyKm = h("input", { type: "number", inputmode: "numeric", min: "0", step: "1", value: x && x.everyKm ? x.everyKm : "", placeholder: "km" });
  const everyDays = h("input", { type: "number", inputmode: "numeric", min: "0", step: "1", value: x && x.everyDays ? x.everyDays : "", placeholder: "days" });
  const lastD = h("input", { type: "date" }); const lastK = h("input", { type: "number", inputmode: "numeric", min: "0", step: "1", placeholder: "km" });
  let toolSel = null;
  if (lineId === "pick") {
    toolSel = h("select", {}, ...tools.map((l) => h("option", { value: l.id }, `${l.name}${l.toolId ? " (" + l.toolId + ")" : ""}`)));
  }
  const templates = h("div", { class: "chips wrap" }, ...(lineId ? TOOL_TEMPLATES : TRUCK_TEMPLATES).map((tp) =>
    h("button", { class: "chip", type: "button", onclick: () => { name.value = tp.name; everyKm.value = tp.everyKm || ""; everyDays.value = tp.everyDays || ""; } }, tp.name)));
  const save = h("button", { class: x ? "secondary" : "primary", type: "button" }, x ? "Save schedule" : "Add task");
  save.onclick = () => {
    err.hidden = true;
    if (toolSel) line = tools.find((l) => l.id === toolSel.value);
    if (lineId === "pick" && !line) { err.textContent = "Choose a tool."; err.hidden = false; return; }
    const ek = lineId ? null : optNum(everyKm.value), ed = optNum(everyDays.value);
    if (!name.value.trim()) { err.textContent = "Name the task."; err.hidden = false; return; }
    if (!ek && !ed) { err.textContent = lineId ? "Enter how often, in days." : "Enter how often: every so many km, days, or both."; err.hidden = false; return; }
    let tasks;
    if (x) tasks = list().map((y) => (y.id === x.id ? withNext(Object.assign({}, y, { name: name.value.trim(), everyKm: ek, everyDays: ed })) : y));
    else {
      const la = parseDateInput(lastD.value), lk = lineId ? null : optNum(lastK.value);
      const base = { id: newTaskId(), name: name.value.trim(), everyKm: ek, everyDays: ed, lastAt: la || null, lastKm: lk, createdAt: Date.now() };
      tasks = (line ? line.service || [] : t.service || []).concat(withNext(base));
    }
    const b = fb.writeBatch(db);
    saveTasks(b, t, line ? line.id : null, tasks);
    if (!x) addLog(b, logEntry("truck_line", line ? { id: null, name: line.name, qty: 0 } : null, null, { truckId: t.id, truckName: t.name, note: "Service task added: " + name.value.trim() }));
    commit(b, "Couldn't save."); toast(x ? "Saved" : "Added"); openTruckService(t.id);
  };
  const del = x ? h("button", { class: "danger", type: "button" }, "Delete task") : null;
  if (del) del.onclick = () => {
    if (!del.classList.contains("confirm")) { del.classList.add("confirm"); del.textContent = "Tap again to delete"; return; }
    const b = fb.writeBatch(db); saveTasks(b, t, line ? line.id : null, list().filter((y) => y.id !== x.id));
    commit(b, "Couldn't delete."); toast("Deleted"); openTruckService(t.id);
  };
  nodes.push(el("div", "section-title", x ? "Schedule" : "What and how often"),
    x ? null : templates,
    h("div", { class: "fields" },
      toolSel ? h("label", { class: "full" }, "Tool", toolSel) : null,
      h("label", { class: "full" }, "Task", name),
      lineId ? null : h("label", {}, "Every (km)", everyKm),
      h("label", { class: lineId ? "full" : "" }, "Every (days)", everyDays, h("span", { class: "hint", text: "365 = once a year" })),
      x ? null : h("label", {}, "Last done (optional)", lastD),
      x || lineId ? null : h("label", {}, "At km (optional)", lastK)),
    err, h("div", { class: "actions" }, del, h("button", { class: "secondary", type: "button", onclick: () => openTruckService(t.id) }, "Back"), save));
  openSheet(nodes);
}

/* ================================================================
   PPE: issue protective equipment to a person (with or without an
   app account), signed for, and keep a per-person record.
   ================================================================ */
const PPE_WORDS = /mask|filter|respirat|glove|grease monkey|suit|coverall|tyvek|goggle|glasses|safety vest|hi-?vis|hard ?hat|helmet|ear ?plug|hearing|boot|knee pad/i;
const ppeItems = () => S.items.filter((i) => i.ppe).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
const personKey = (r) => r.personUid || "n:" + (r.personName || "").trim().toLowerCase();
function adminPPE(box) {
  const items = ppeItems();
  box.append(h("div", { class: "btn-row" },
    h("button", { class: "primary", type: "button", disabled: !items.length, onclick: () => openIssuePPE() }, "Issue PPE"),
    h("button", { class: "secondary", type: "button", onclick: downloadPPE }, "Download record")));
  box.append(el("div", "section-title", `PPE items (${items.length})`));
  if (!items.length) box.append(h("p", { class: "note", text: "Choose which stockroom items count as PPE (masks, filters, gloves, suits…). Then you can issue them to people." }));
  else box.append(h("p", { class: "note", text: items.map((i) => `${i.name} (${fmtQty(num(i.qty))} in stock)`).join(" · ") }));
  box.append(h("button", { class: "linkish", type: "button", onclick: openPPEItems }, items.length ? "Change PPE items" : "Choose PPE items"));

  const by = new Map();
  for (const r of S.ppe) { const k = personKey(r); if (!by.has(k)) by.set(k, { key: k, name: r.personName, crew: r.crewName, uid: r.personUid, list: [] }); by.get(k).list.push(r); }
  box.append(el("div", "section-title", `People (${by.size})`));
  if (!by.size) { box.append(h("div", { class: "empty" }, h("p", { text: "PPE you issue shows up here, person by person." }))); return; }
  const yearAgo = Date.now() - 365 * DAY;
  const rows = el("div", "rows");
  [...by.values()].sort((a, b) => b.list[0].at - a.list[0].at).forEach((p) => {
    const yr = p.list.filter((r) => r.at >= yearAgo);
    const units = yr.reduce((s, r) => s + (r.lines || []).reduce((t, l) => t + num(l.qty), 0), 0);
    rows.append(h("button", { class: "row", type: "button", onclick: () => openPersonPPE(p.key) },
      h("div", { class: "grow" }, el("div", "t1", p.name + (p.uid ? "" : " ·  no app account")), el("div", "t2", `${p.crew || "No crew"} · last issued ${fmtDate(p.list[0].at)}`)),
      h("div", { class: "amt" }, `${fmtQty(units)}`, el("small", null, "last 12 mo"))));
  });
  box.append(rows);
}
function openPPEItems() {
  const sel = new Set(S.items.filter((i) => i.ppe).map((i) => i.id));
  const suggested = S.items.filter((i) => !i.ppe && PPE_WORDS.test(i.name || ""));
  const all = S.items.slice().sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const q = h("input", { type: "search", placeholder: "Find an item", "aria-label": "Find an item" });
  const listBox = el("div", "rows");
  const row = (i) => { const c = h("input", { type: "checkbox", checked: sel.has(i.id) }); c.addEventListener("change", () => (c.checked ? sel.add(i.id) : sel.delete(i.id)));
    return h("label", { class: "row check" }, c, h("span", { class: "grow" }, i.name, el("span", "t2", " " + (i.location || "")))); };
  const draw = () => { listBox.replaceChildren(); const s = q.value.trim().toLowerCase(); all.filter((i) => !s || (i.name || "").toLowerCase().includes(s)).slice(0, 60).forEach((i) => listBox.append(row(i))); };
  q.addEventListener("input", draw); draw();
  const sugBox = el("div", "rows"); suggested.forEach((i) => sugBox.append(row(i)));
  const save = h("button", { class: "primary", type: "button" }, "Save");
  save.onclick = () => {
    const b = fb.writeBatch(db); let n = 0;
    for (const i of S.items) { const want = sel.has(i.id); if (!!i.ppe !== want) { b.update(ref("items", i.id), { ppe: want, updatedAt: Date.now() }); i.ppe = want; n++; } }
    if (n) commit(b, "Couldn't save."); closeSheet(); render(); toast(`${sel.size} PPE item${sel.size === 1 ? "" : "s"}`);
  };
  openSheet([h("h2", { text: "Which items are PPE?" }),
    suggested.length ? el("div", "section-title", "Suggested from your inventory") : null, suggested.length ? sugBox : null,
    suggested.length ? h("button", { class: "linkish", type: "button", onclick: () => { suggested.forEach((i) => sel.add(i.id)); sugBox.querySelectorAll("input").forEach((c) => (c.checked = true)); draw(); } }, "Tick all suggested") : null,
    el("div", "section-title", "All items"), q, listBox,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), save)]);
}
function openIssuePPE(preKey) {
  const items = ppeItems();
  const qty = {};
  const people = S.users.filter((u) => u.active).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const pastNames = [...new Set(S.ppe.filter((r) => !r.personUid).map((r) => r.personName))].sort();
  const who = h("select", {}, h("option", { value: "" }, "Choose a person…"), ...people.map((u) => h("option", { value: u.id, selected: preKey === u.id }, u.name)),
    h("option", { value: "__other", selected: preKey && preKey.startsWith("n:") }, "Someone without an app account…"));
  const otherName = h("input", { placeholder: "Their full name", list: "ppeNames", maxlength: "80", value: preKey && preKey.startsWith("n:") ? (S.ppe.find((r) => personKey(r) === preKey) || {}).personName || "" : "" });
  const names = h("datalist", { id: "ppeNames" }, ...pastNames.map((n) => h("option", { value: n })));
  const crews = S.crews.filter((c) => c.active !== false);
  const crew = h("select", {}, h("option", { value: "" }, "No crew"), ...crews.map((c) => h("option", { value: c.id }, c.name)));
  const otherBox = h("div", { class: "fields", hidden: who.value !== "__other" }, h("label", {}, "Name", otherName, names));
  const syncWho = () => {
    otherBox.hidden = who.value !== "__other";
    const u = userById(who.value); if (u && u.crewId) crew.value = u.crewId;
    if (who.value === "__other") { const prev = S.ppe.find((r) => !r.personUid && r.personName === otherName.value); if (prev && prev.crewId) crew.value = prev.crewId; }
  };
  who.addEventListener("change", syncWho); otherName.addEventListener("change", syncWho); syncWho();
  const list = el("div", "rows");
  items.forEach((i) => {
    const q = h("div", { class: "qty" }, "0", el("small", null, i.unit || "pcs"));
    const set = (v) => { qty[i.id] = Math.max(0, round(v)); q.firstChild.textContent = fmtQty(qty[i.id]); };
    list.append(h("div", { class: "cart-line" }, h("div", { style: "min-width:0" }, el("div", "t1 name", i.name), el("div", "sub", `${fmtQty(num(i.qty))} in stock`)),
      h("div", { class: "stepper sm" }, h("button", { type: "button", "aria-label": "Fewer", onclick: () => set((qty[i.id] || 0) - 1) }, "−"), q, h("button", { type: "button", "aria-label": "More", onclick: () => set((qty[i.id] || 0) + 1) }, "+"))));
  });
  const note = h("input", { placeholder: "Optional", maxlength: "200" });
  const pad = signaturePad();
  const err = h("div", { class: "error", hidden: true });
  const save = h("button", { class: "primary", type: "button" }, "Record");
  save.onclick = () => {
    const picks = items.filter((i) => qty[i.id] > 0);
    const u = userById(who.value);
    const name = u ? u.name : who.value === "__other" ? otherName.value.trim() : "";
    const p = [];
    if (!name) p.push("choose who receives it");
    if (!picks.length) p.push("set at least one quantity");
    if (pad.isEmpty()) p.push("have them sign");
    if (p.length) { err.textContent = "Before saving, " + p.join(", ") + "."; err.hidden = false; return; }
    const c = S.crews.find((x) => x.id === crew.value);
    const r = fb.doc(col("ppeIssues")); const now = Date.now();
    const doc = { at: now, serverAt: fb.serverTimestamp(), personUid: u ? u.id : "", personName: name, crewId: c ? c.id : "", crewName: c ? c.name : "",
      lines: picks.map((i) => ({ itemId: i.id, name: i.name, unit: i.unit || "pcs", qty: qty[i.id], unitCost: i.cost != null ? num(i.cost) : null })),
      note: note.value.trim(), signature: pad.toDataURL(), createdByUid: S.user.uid, createdByName: S.me.name };
    const b = fb.writeBatch(db); b.set(r, doc);
    for (const i of picks) {
      flushAdjust(i.id);
      b.update(ref("items", i.id), { qty: fb.increment(-qty[i.id]), updatedAt: now });
      addLog(b, logEntry("ppe", i, -qty[i.id], { ppeId: r.id, personName: name, crewName: doc.crewName }));
    }
    commit(b, "Couldn't record the PPE.");
    S.ppe = [Object.assign({ id: r.id }, doc)].concat(S.ppe);
    closeSheet(); render(); toast(`PPE recorded for ${name}`);
  };
  openSheet([h("h2", { text: "Issue PPE" }),
    h("div", { class: "fields" }, h("label", { class: "full" }, "Given to", who), h("label", { class: "full" }, "Crew", crew)), otherBox,
    el("div", "section-title", "Items"), list,
    h("div", { class: "fields", style: "margin-top:12px" }, h("label", { class: "full" }, "Note", note)),
    el("div", "section-title", "Signature of person receiving"), pad.wrap,
    h("div", { class: "sig-actions" }, el("span", "hint", "I received the PPE listed above."), h("button", { class: "linkish", type: "button", onclick: () => pad.clear() }, "Clear")),
    err, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), save)]);
  requestAnimationFrame(() => pad.fit());
}
function ppeSummaryNodes(list) {
  const per = new Map();
  for (const r of list) for (const l of r.lines || []) {
    const k = l.itemId || l.name; const x = per.get(k) || { name: l.name, unit: l.unit, qty12: 0, last: 0 };
    if (r.at >= Date.now() - 365 * DAY) x.qty12 += num(l.qty);
    x.last = Math.max(x.last, r.at); per.set(k, x);
  }
  const table = h("table", {}, h("thead", {}, h("tr", {}, h("th", { text: "Item" }), h("th", { class: "n", text: "Last 12 mo" }), h("th", { class: "n", text: "Last given" }))),
    h("tbody", {}, ...[...per.values()].sort((a, b) => b.last - a.last).map((x) => {
      const days = Math.floor((Date.now() - x.last) / DAY);
      return h("tr", {}, h("td", { text: x.name }), h("td", { class: "n", text: `${fmtQty(x.qty12)} ${x.unit || ""}` }), h("td", { class: "n", text: days === 0 ? "today" : `${days} day${days === 1 ? "" : "s"} ago` }));
    })));
  const hist = el("div", "rows");
  list.forEach((r) => hist.append(h("div", { class: "row" },
    h("div", { class: "grow" }, el("div", "t1", (r.lines || []).map((l) => `${fmtQty(l.qty)} × ${l.name}`).join(", ")), el("div", "t2", `${fmtDateTime(r.at)} · given by ${r.createdByName || ""}${r.note ? " · " + r.note : ""}`)),
    r.signature ? h("img", { class: "sig-thumb", src: r.signature, alt: "Signature" }) : null)));
  return [h("div", { class: "tablewrap" }, table), el("div", "section-title", "History"), hist];
}
function openPersonPPE(key) {
  const list = S.ppe.filter((r) => personKey(r) === key).sort((a, b) => b.at - a.at); if (!list.length) return;
  const p = list[0];
  openSheet([h("h2", { text: p.personName }), h("p", { class: "note", text: `${p.crewName || "No crew"}${p.personUid ? "" : " · no app account"}` }),
    ...ppeSummaryNodes(list),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Done"), h("button", { class: "primary", type: "button", onclick: () => openIssuePPE(p.personUid || key) }, "Issue more"))]);
}
async function openMyPPE() {
  openSheet([h("h2", { text: "My PPE" }), h("p", { class: "status", text: "Loading…" })]);
  try {
    const snap = await fb.getDocs(fb.query(col("ppeIssues"), fb.where("personUid", "==", S.user.uid)));
    const list = snap.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => b.at - a.at);
    openSheet([h("h2", { text: "My PPE" }), ...(list.length ? ppeSummaryNodes(list) : [h("p", { class: "note", text: "No PPE has been recorded for you yet." })]),
      h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", style: "flex:1", onclick: closeSheet }, "Done"))]);
  } catch (e) { openSheet([h("h2", { text: "My PPE" }), h("p", { class: "error", text: errText(e) })]); }
}
function downloadPPE() {
  const rows = [["Date", "Person", "App account", "Crew", "Item", "Qty", "Unit", "Unit cost (CAD)", "Given by", "Note"]];
  S.ppe.slice().sort((a, b) => a.at - b.at).forEach((r) => (r.lines || []).forEach((l) => rows.push([new Date(r.at).toISOString().slice(0, 10), r.personName, r.personUid ? "Yes" : "No", r.crewName, l.name, l.qty, l.unit, l.unitCost == null ? "" : l.unitCost.toFixed(2), r.createdByName, r.note])));
  shareFile(`ppe-record-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows), "text/csv");
}

/* ================================================================
   Problem reports: anyone signed in can report a problem with an
   optional screenshot; the app adds the screen, version, device and
   recent errors. Admins review them under Admin › Bug reports.
   ================================================================ */
const recentErrors = [];
window.addEventListener("error", (e) => { recentErrors.push(`${new Date().toISOString().slice(11, 19)} ${String(e.message || e.error || "error").slice(0, 200)}`); if (recentErrors.length > 5) recentErrors.shift(); });
window.addEventListener("unhandledrejection", (e) => { recentErrors.push(`${new Date().toISOString().slice(11, 19)} ${String((e.reason && (e.reason.code || e.reason.message)) || e.reason).slice(0, 200)}`); if (recentErrors.length > 5) recentErrors.shift(); });
const REPORT_STATUS = { new: ["acc", "New"], seen: ["low", "Seen"], fixed: ["ok", "Fixed"] };
function currentScreen() {
  const v = S.view;
  const bits = [VIEW_LABEL[v] || v];
  if (v === "admin") bits.push(S.adminTab);
  if (v === "cart" && S.cartMode === "return") bits.push("return");
  if (v === "trucks" && S.truckId) { const t = S.trucks.find((x) => x.id === S.truckId); if (t) bits.push(t.name); }
  return bits.filter(Boolean).join(" › ");
}
function deviceInfo() {
  const standalone = window.matchMedia && matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  return `${navigator.userAgent} | screen ${screen.width}×${screen.height} @${window.devicePixelRatio || 1}x | window ${innerWidth}×${innerHeight} | ${standalone ? "home-screen app" : "browser"} | ${navigator.onLine === false ? "offline" : "online"}`;
}
function openReportProblem(fromScreen) {
  const screenName = fromScreen || currentScreen();
  const msg = h("textarea", { id: "rp-msg", maxlength: "2000", rows: "5", placeholder: "What were you doing, and what went wrong? e.g. \"Tapped Sign & check out and nothing happened.\"" });
  let photo = null;
  const preview = h("img", { class: "rp-preview", alt: "Attached screenshot", hidden: true });
  const pick = h("button", { class: "secondary", type: "button" }, "Attach screenshot or photo");
  const rm = h("button", { class: "linkish", type: "button", hidden: true }, "Remove");
  pick.onclick = () => pickFile("image/*", async (f) => {
    try { photo = await shrinkImage(f, 1100); preview.src = photo; preview.hidden = false; rm.hidden = false; pick.textContent = "Change picture"; }
    catch (e) { toast("Couldn't read that picture. Try another one."); }
  });
  rm.onclick = () => { photo = null; preview.hidden = true; rm.hidden = true; pick.textContent = "Attach screenshot or photo"; };
  const err = h("div", { class: "error", hidden: true });
  const send = h("button", { class: "primary", type: "button" }, "Send report");
  send.onclick = () => {
    const text = msg.value.trim();
    if (text.length < 5) { err.textContent = "Describe the problem in a few words."; err.hidden = false; return; }
    const r = fb.doc(col("reports"));
    const doc = { at: Date.now(), serverAt: fb.serverTimestamp(), uid: S.user.uid, userName: S.me.name, role: S.me.role, message: text, screen: screenName,
      appVersion: APP_VERSION, device: deviceInfo(), errors: recentErrors.slice(), photo: photo && photo.length < 700000 ? photo : null, status: "new" };
    fb.setDoc(r, doc).catch((e) => toast("The report didn't send. " + errText(e), 4000));
    closeSheet();
    toast(navigator.onLine === false ? "Report saved. It will send when you're back online." : "Thanks. Your report was sent.", 3000);
  };
  openSheet([h("h2", { text: "Report a problem" }),
    h("p", { class: "note", text: `We'll include the screen you were on (${screenName}), your app version (${APP_VERSION}) and your device, to help track it down.` }),
    h("label", {}, "What happened?", msg),
    h("div", { class: "rp-photo" }, preview, h("div", { class: "photo-btns" }, pick, rm)),
    h("p", { class: "note", text: "Tip: take a screenshot first (side button + volume up), then attach it here." }),
    err, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), send)]);
  setTimeout(() => msg.focus(), 60);
}
async function openMyReports() {
  openSheet([h("h2", { text: "My reports" }), h("p", { class: "status", text: "Loading…" })]);
  try {
    const snap = await fb.getDocs(fb.query(col("reports"), fb.where("uid", "==", S.user.uid)));
    const list = snap.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => b.at - a.at);
    const rows = el("div", "rows");
    list.forEach((r) => rows.append(h("div", { class: "row" }, h("div", { class: "grow" }, el("div", "t1", r.message.length > 120 ? r.message.slice(0, 120) + "…" : r.message),
      el("div", "t2", `${fmtDateTime(r.at)}${r.adminNote ? " · Admin: " + r.adminNote : ""}`)), el("span", "tag " + REPORT_STATUS[r.status || "new"][0], REPORT_STATUS[r.status || "new"][1]))));
    openSheet([h("h2", { text: "My reports" }), list.length ? rows : h("p", { class: "note", text: "You haven't reported any problems." }),
      h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Done"), h("button", { class: "primary", type: "button", onclick: () => openReportProblem() }, "Report a problem"))]);
  } catch (e) { openSheet([h("h2", { text: "My reports" }), h("p", { class: "error", text: errText(e) })]); }
}
const newReports = () => S.reports.filter((r) => (r.status || "new") === "new").length;
function adminBugReports(box) {
  const filt = S.reportFilter || "open";
  const seg = h("div", { class: "chips" }, ...[["open", "Open"], ["new", `New (${newReports()})`], ["fixed", "Fixed"], ["all", "All"]].map(([k, l]) =>
    h("button", { class: "chip", type: "button", "aria-pressed": String(filt === k), onclick: () => { S.reportFilter = k; render(); } }, l)));
  box.append(h("div", { style: "margin-top:12px" }, seg));
  const list = S.reports.filter((r) => { const st = r.status || "new"; return filt === "all" || (filt === "open" ? st !== "fixed" : st === filt); });
  if (!list.length) { box.append(h("div", { class: "empty" }, h("p", { text: S.reports.length ? "Nothing here." : "No problems reported yet. Anyone can report one from My account › Report a problem." }))); return; }
  const rows = el("div", "rows"); rows.style.marginTop = "12px";
  list.forEach((r) => {
    const [cls, label] = REPORT_STATUS[r.status || "new"];
    rows.append(h("button", { class: "row" + ((r.status || "new") === "new" ? " unread" : ""), type: "button", onclick: () => openBugReport(r.id) },
      r.photo ? h("img", { class: "rp-thumb", src: r.photo, alt: "" }) : null,
      h("div", { class: "grow" }, el("div", "t1", r.message.length > 90 ? r.message.slice(0, 90) + "…" : r.message),
        el("div", "t2", `${r.userName || "Someone"} (${ROLE_LABEL[r.role] || r.role || ""}) · ${fmtDateTime(r.at)} · ${r.screen || ""}`)),
      el("span", "tag " + cls, label)));
  });
  box.append(rows);
}
function openBugReport(id) {
  const r = S.reports.find((x) => x.id === id); if (!r) return;
  if ((r.status || "new") === "new") setReportStatus(r, "seen", r.adminNote || "", true);
  const note = h("input", { value: r.adminNote || "", maxlength: "300", placeholder: "Optional note the person will see, e.g. Fixed in version 17" });
  const kv = h("dl", { class: "kv" });
  const add = (k, v) => { if (v) kv.append(h("dt", { text: k }), h("dd", { text: String(v) })); };
  add("From", `${r.userName || "Someone"} · ${ROLE_LABEL[r.role] || r.role || ""}`); add("When", new Date(r.at).toLocaleString()); add("Screen", r.screen); add("App version", r.appVersion);
  const status = r.status || "new";
  openSheet([h("h2", { text: "Problem report" }), h("p", { class: "rp-message", text: r.message }), kv,
    r.photo ? h("a", { href: r.photo, target: "_blank", rel: "noopener" }, h("img", { class: "rp-full", src: r.photo, alt: "Screenshot from " + (r.userName || "the user") })) : null,
    h("details", { class: "rp-tech" }, h("summary", { text: "Technical details" }), h("p", { text: r.device || "" }), r.errors && r.errors.length ? h("pre", { text: r.errors.join("\n") }) : h("p", { text: "No app errors recorded." })),
    h("label", {}, "Note to the person", note),
    h("div", { class: "actions" },
      h("button", { class: "danger", type: "button", onclick: (e) => { const b = e.currentTarget; if (!b.classList.contains("confirm")) { b.classList.add("confirm"); b.textContent = "Tap again to delete"; return; } fb.deleteDoc(fb.doc(db, "reports", r.id)).catch((x) => toast(errText(x))); closeSheet(); toast("Deleted"); } }, "Delete"),
      status === "fixed" ? h("button", { class: "secondary", type: "button", onclick: () => { setReportStatus(r, "seen", note.value.trim()); closeSheet(); toast("Reopened"); } }, "Reopen")
        : h("button", { class: "secondary", type: "button", onclick: () => { setReportStatus(r, "seen", note.value.trim()); closeSheet(); toast("Saved"); } }, "Save note"),
      status === "fixed" ? null : h("button", { class: "primary", type: "button", onclick: () => { setReportStatus(r, "fixed", note.value.trim()); closeSheet(); toast("Marked fixed"); } }, "Mark fixed"))]);
}
function setReportStatus(r, status, adminNote, quiet) {
  r.status = status; r.adminNote = adminNote;
  fb.updateDoc(fb.doc(db, "reports", r.id), { status, adminNote, statusAt: Date.now(), statusBy: S.me.name }).catch((e) => { if (!quiet) toast(errText(e)); });
  if (!quiet) render();
}

/* ================================================================
   Tool sign-out: shop tools (name, tool ID, serial) that crews sign
   out for a job with a reason, and return. tools/{id} holds the
   current state (and who has it); toolLoans/{id} is the record of
   each sign-out.
   ================================================================ */
/* ================================================================
   Tool register: every tracked tool has one home (assign): the shop
   (available to sign out), a truck, or a person. Staff move tools;
   crews report damage. Older tools without assign are in the shop.
   ================================================================ */
const TOOL_STATUS = { available: ["ok", "Available"], out: ["low", "Signed out"], assigned: ["acc", "Assigned"], repair: ["out", "Out for repair"], retired: ["", "Retired"], missing: ["out", "Missing"] };
const isGone = (t) => t.status === "retired" || t.status === "missing";
const REASONS = ["Job site use", "Replacing a broken tool", "Extra hands on site", "Testing / repair job"];
const isOverdue = (t) => t.status === "out" && t.loan && t.loan.dueAt && Date.now() > t.loan.dueAt;
const daysSince = (ms) => Math.max(0, Math.floor((Date.now() - ms) / DAY));
const sinceText = (ms) => { const d = daysSince(ms); return d === 0 ? "today" : d === 1 ? "1 day" : `${d} days`; };
const homeOf = (t) => (t.assign && t.assign.type) || "shop";
function locationText(t) {
  if (t.status === "retired") return "Retired";
  if (t.status === "missing") return "Missing";
  const a = t.assign || {};
  if (a.type === "truck") { const tr = S.trucks.find((x) => x.id === a.truckId); return `${tr ? tr.name : a.truckName || "Truck"}${tr && tr.assignedName ? " · " + tr.assignedName : ""}`; }
  if (a.type === "person") return a.name || "Person";
  return "Shop";
}
// Can this person report damage on this tool? (holder, their truck, or staff)
function canReportDamage(t) {
  if (isStaff()) return true;
  const a = t.assign || {};
  if (a.type === "person" && a.uid === S.user.uid) return true;
  if (a.type === "truck") { const tr = S.trucks.find((x) => x.id === a.truckId); if (tr && tr.assignedUid === S.user.uid) return true; }
  return t.status === "out" && t.loan && t.loan.uid === S.user.uid;
}
const isMine = (t) => (t.status === "out" && t.loan && t.loan.uid === S.user.uid) || ((t.assign || {}).type === "person" && t.assign.uid === S.user.uid)
  || ((t.assign || {}).type === "truck" && S.trucks.some((x) => x.id === t.assign.truckId && x.assignedUid === S.user.uid));
const damagedCount = () => S.tools.filter((t) => t.damaged && !isGone(t)).length;

function renderTools(view, extra) {
  $("viewTitle").textContent = "Tools";
  const q = h("input", { type: "search", placeholder: "Search name, ID, serial, truck or person", value: S.toolQ || "", "aria-label": "Search tools" });
  q.addEventListener("input", (e) => { S.toolQ = e.target.value; drawToolList(); });
  const live = S.tools.filter((t) => !isGone(t));
  const n = (f) => live.filter(f).length;
  const filters = [["all", "All", live.length]];
  if (!isStaff()) filters.push(["mine", "Mine", n(isMine)]);
  filters.push(["available", "Shop · available", n((t) => homeOf(t) === "shop" && t.status === "available")], ["out", "Signed out", n((t) => t.status === "out")]);
  if (isStaff()) filters.push(["truck", "On trucks", n((t) => homeOf(t) === "truck")], ["person", "With people", n((t) => homeOf(t) === "person")]);
  if (n((t) => t.damaged)) filters.push(["damaged", "Damaged", n((t) => t.damaged)]);
  if (n((t) => isOverdue(t))) filters.push(["overdue", "Overdue", n(isOverdue)]);
  if (n((t) => t.status === "repair")) filters.push(["repair", "Repair", n((t) => t.status === "repair")]);
  if (isStaff() && S.tools.some((t) => t.status === "missing")) filters.push(["missing", "Missing", S.tools.filter((t) => t.status === "missing").length]);
  if (isStaff() && S.tools.some((t) => t.status === "retired")) filters.push(["retired", "Retired", S.tools.filter((t) => t.status === "retired").length]);
  if (!filters.some(([k]) => k === (S.toolFilter || "all"))) S.toolFilter = "all";
  const chips = el("div", "chips");
  filters.forEach(([k, l, c]) => chips.append(h("button", { class: "chip" + (k === "damaged" ? " warn" : ""), type: "button", "aria-pressed": String((S.toolFilter || "all") === k), onclick: () => { S.toolFilter = k; render(); } }, l, el("span", "n", String(c)))));
  extra.append(h("div", { class: "toolbar" }, q), chips);
  view.replaceChildren();
  if (isAdmin()) view.append(toolValueCard());
  if (isStaff()) {
    const dmg = damagedCount();
    if (dmg) view.append(h("button", { class: "reorder-banner svc", type: "button", onclick: () => { S.toolFilter = "damaged"; render(); } },
      h("span", {}, h("b", { text: `${dmg} tool${dmg === 1 ? "" : "s"} reported damaged` }), el("span", "t2", "Decide: fixed, send to repair, or retire")), el("span", "chev", "›")));
    view.append(h("div", { class: "btn-row" },
      h("button", { class: "primary", type: "button", onclick: () => openToolForm(null) }, "Add tool"),
      h("button", { class: "secondary", type: "button", onclick: downloadToolRegister }, "Tool list"),
      h("button", { class: "secondary", type: "button", onclick: downloadToolLoans }, "Sign-out record"),
      isAdmin() ? h("button", { class: "secondary", type: "button", onclick: () => pickFile(".json,application/json", importToolsFile) }, "Import") : null,
      photosNeeded("tools").length ? h("button", { class: "secondary", type: "button", onclick: () => openPhotoMode("tools") }, `Photos needed (${photosNeeded("tools").length})`) : null));
  }
  view.append(h("div", { id: "toolList", class: "rows tool-list", style: "margin-top:12px" }));
  drawToolList();
}
function drawToolList() {
  const box = $("toolList"); if (!box) return; box.replaceChildren();
  const f = S.toolFilter || "all", s = (S.toolQ || "").trim().toLowerCase();
  const list = S.tools.filter((t) => {
    if (isGone(t)) return f === t.status;
    if (f === "retired" || f === "missing") return false;
    if (f === "mine" && !isMine(t)) return false;
    if (f === "available" && !(homeOf(t) === "shop" && t.status === "available")) return false;
    if (f === "out" && t.status !== "out") return false;
    if (f === "truck" && homeOf(t) !== "truck") return false;
    if (f === "person" && homeOf(t) !== "person") return false;
    if (f === "damaged" && !t.damaged) return false;
    if (f === "overdue" && !isOverdue(t)) return false;
    if (f === "repair" && t.status !== "repair") return false;
    return matches([t.name, t.toolId, t.serial, t.category, locationText(t), t.loan && t.loan.name, t.loan && t.loan.po], s);
  }).sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true }) || (a.toolId || "").localeCompare(b.toolId || "", undefined, { numeric: true }));
  if (!S.toolsLoaded) { box.append(h("p", { class: "status", text: "Loading tools…", style: "padding:12px 14px" })); return; }
  if (!list.length) {
    box.classList.remove("rows");
    box.append(h("div", { class: "empty" }, h("h2", { text: S.tools.length ? "No tools match" : "No tools yet" }),
      h("p", { text: S.tools.length ? "Try another search or filter." : isStaff() ? "Add your tools (name, tool ID, serial) and say where each one lives: the shop, a truck, or a person." : "Your stockroom staff haven't added any tools yet." })));
    return;
  }
  box.classList.add("rows");
  for (const t of list) box.append(toolRow(t, () => openTool(t.id)));
}
function toolRow(t, onclick, onTruckPage) {
  const meta = [t.toolId ? "ID " + t.toolId : "", t.serial ? "SN " + t.serial : ""].filter(Boolean).join(" · ");
  const tags = (t.damaged && !isGone(t)) ? [el("span", "tag out", "Damaged")] : [];
  let right;
  if (t.status === "out" && t.loan) {
    right = h("div", { class: "loan-info" }, el("span", "tag " + (isOverdue(t) ? "out" : "low"), isOverdue(t) ? "Overdue" : "Signed out"),
      el("div", "who", t.loan.name || ""), el("div", "t2", `${t.loan.po || t.loan.jobName || ""}${t.loan.po || t.loan.jobName ? " · " : ""}${sinceText(t.loan.at)}`));
  } else if (t.status === "repair" || isGone(t)) right = el("span", "tag " + TOOL_STATUS[t.status][0], TOOL_STATUS[t.status][1]);
  else if (onTruckPage) right = el("span", "tag ok", "On truck");
  else if (homeOf(t) === "shop") right = el("span", "tag ok", "Available");
  else right = h("div", { class: "loan-info" }, el("span", "tag acc", homeOf(t) === "truck" ? "On truck" : "Assigned"), el("div", "who", locationText(t)));
  return h("button", { class: "row tool-row" + (t.status === "out" ? " is-out" : "") + (t.damaged ? " is-damaged" : ""), type: "button", onclick },
    t.photo ? h("img", { class: "tool-thumb", src: t.photo, alt: "", loading: "lazy" }) : null,
    h("div", { class: "grow" }, el("div", "t1", t.name || "Unnamed tool"), meta ? el("div", "t2 mono", meta) : null, tags.length ? h("div", { class: "tagline" }, ...tags) : null), right);
}

// ---- Tool manuals (manuals/): the manufacturer's operator's manual for the tool's model.
const MANUAL_BY_ID = Object.fromEntries(TOOL_MANUALS.map((m) => [m.id, m]));
function manualFor(t) {
  if (!t || t.manualId === "none") return null;
  if (t.manualId && MANUAL_BY_ID[t.manualId]) return MANUAL_BY_ID[t.manualId];
  const n = (t.name || "").toLowerCase();
  const brand = (t.make || "").toLowerCase() || (n.includes("milwaukee") ? "milwaukee" : n.includes("hilti") ? "hilti" : "");
  for (const [rx, id] of MANUAL_RULES[brand] || []) if (rx.test(n)) return id ? MANUAL_BY_ID[id] : null;
  return null;
}
const openManual = (m) => openPdf("manuals/" + m.file, `${m.maker} ${m.title}`);
function openTool(id) {
  const t = S.tools.find((x) => x.id === id); if (!t) return;
  if (t.status === "available" && homeOf(t) === "shop" && !t.damaged && !isStaff()) return openSignOut(t);
  const kv = h("dl", { class: "kv" });
  const add = (k, v) => { if (v) kv.append(h("dt", { text: k }), h("dd", { text: String(v) })); };
  add("Tool ID", t.toolId); add("Serial", t.serial); add("Category", t.category);
  add("Home", homeOf(t) === "shop" ? "Shop (available to sign out)" : homeOf(t) === "truck" ? "Truck: " + locationText(t) : "Person: " + locationText(t));
  add("Status", (TOOL_STATUS[t.status] || [])[1]);
  if (t.status === "out" && t.loan) {
    add("Signed out to", t.loan.name + (t.loan.crewName ? " · " + t.loan.crewName : ""));
    add("Job", [t.loan.po, t.loan.jobName].filter(Boolean).join(" · ")); add("Reason", t.loan.reason);
    add("Since", `${new Date(t.loan.at).toLocaleString()} (${sinceText(t.loan.at)})`);
    if (t.loan.dueAt) add("Return by", fmtDate(t.loan.dueAt) + (isOverdue(t) ? " · overdue" : ""));
  }
  if (t.status === "repair" && t.repairNote) add("Repair note", t.repairNote);
  if (isGone(t) && t.loss) { add(t.status === "missing" ? "Missing since" : "Retired", `${fmtDate(t.loss.at)} · ${(LOSS_REASONS.find((x) => x[0] === t.loss.reason) || [, t.loss.reason])[1]}${t.loss.from ? " · was " + t.loss.from : ""}`); add("Loss note", t.loss.note); if (isAdmin()) add("Value lost", money(num(t.loss.value))); }
  if (isAdmin()) { add("Purchase cost", t.cost != null && t.cost !== "" ? money(num(t.cost)) : ""); add("Current value", t.value != null && t.value !== "" ? money(num(t.value)) : ""); add("Bought", t.boughtAt ? fmtDate(t.boughtAt) : ""); }
  add("Notes", t.notes);
  const nodes = [t.photo ? h("img", { class: "detail-photo", src: t.photo, alt: "" }) : null, t.photo && t.photoSource === "catalogue" ? el("div", "photo-cap", "Catalogue photo of this model · replace it with a photo of the actual tool any time (Edit)") : null, h("h2", { text: t.name }), kv];
  if (t.damaged && !isGone(t)) {
    nodes.push(h("div", { class: "damage-box" }, h("b", { text: "Reported damaged" }), h("p", { text: t.damaged.note }), el("div", "t2", `${t.damaged.name || ""} · ${fmtDateTime(t.damaged.at)}`),
      t.damaged.photo ? h("img", { class: "rp-full", src: t.damaged.photo, alt: "Damage photo" }) : null));
  }
  const man = manualFor(t);
  if (man) nodes.push(h("button", { class: "sds-item-btn manual-btn", type: "button", onclick: () => openManual(man) },
    manualIcon(), h("span", { class: "sds-row-main" }, el("b", null, "Tool manual"), el("small", null, `${man.maker} ${man.title} · ${man.pages} pages · ${man.langs}`)), el("span", "chev", "›")));
  else if (isStaff() && !isGone(t)) nodes.push(h("p", { class: "note", text: "No manual linked to this tool. Edit tool › Manual to pick one." }));
  const acts = el("div", "btn-row");
  if (t.status === "available" && homeOf(t) === "shop") acts.append(h("button", { class: "primary", type: "button", onclick: () => openSignOut(t) }, "Sign out"));
  if (t.status === "out" && t.loan && (isStaff() || t.loan.uid === S.user.uid)) acts.append(h("button", { class: "primary", type: "button", onclick: () => openToolReturn(t) }, "Return tool"));
  if (!t.damaged && !isGone(t) && canReportDamage(t)) acts.append(h("button", { class: "secondary", type: "button", onclick: () => openDamage(t) }, "Report damage"));
  if (acts.childNodes.length) nodes.push(acts);
  if (isStaff()) {
    const staff = el("div", "btn-row");
    if (t.damaged && !isGone(t)) {
      staff.append(h("button", { class: "secondary", type: "button", onclick: () => resolveDamage(t, "ok") }, "Fixed / OK"),
        h("button", { class: "secondary", type: "button", onclick: () => resolveDamage(t, "repair") }, "Send to repair"));
    }
    if (t.status === "repair") staff.append(h("button", { class: "primary", type: "button", onclick: () => setToolAvailable(t) }, "Back from repair"));
    if (t.status !== "out") staff.append(h("button", { class: isGone(t) ? "primary" : "secondary", type: "button", onclick: () => openAssign(t) }, t.status === "missing" ? "Found it" : t.status === "retired" ? "Bring back into use" : "Move / assign"));
    if (!isGone(t) && t.status !== "out") staff.append(h("button", { class: "danger", type: "button", onclick: () => openRetire(t) }, "Retire / mark missing"));
    staff.append(h("button", { class: "secondary", type: "button", onclick: () => openToolForm(t) }, "Edit"));
    nodes.push(el("div", "section-title", "Manage"), staff);
    const hist = toolHistory(t).slice(0, 12);
    if (hist.length) { nodes.push(el("div", "section-title", "History")); const rows = el("div", "rows"); hist.forEach((r) => rows.append(r)); nodes.push(rows); }
  }
  nodes.push(h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", style: "flex:1", onclick: closeSheet }, "Done")));
  openSheet(nodes);
}
function toolHistory(t) {
  const events = [];
  S.toolLoans.filter((l) => l.toolDocId === t.id).forEach((l) => events.push({ at: l.at, node: loanRow(l) }));
  S.log.filter((l) => l.toolDocId === t.id && l.type !== "tool_out" && l.type !== "tool_in").forEach((l) => events.push({ at: l.at, node: logRow(l) }));
  return events.sort((a, b) => b.at - a.at).map((e) => e.node);
}
function toolLog(type, t, extra) { return logEntry(type, null, null, Object.assign({ toolDocId: t.id, toolName: t.name, toolCode: t.toolId || "" }, extra || {})); }

// Move a tool to the shop, a truck or a person.
function openAssign(t, preset) {
  let type = preset ? preset.type : homeOf(t) === "none" ? "shop" : homeOf(t);
  const trucks = S.trucks.filter((x) => x.active !== false);
  const people = S.users.filter((u) => u.active).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const truckSel = h("select", {}, ...trucks.map((x) => h("option", { value: x.id, selected: (preset && preset.truckId === x.id) || ((t.assign || {}).truckId === x.id) }, x.name + (x.assignedName ? " · " + x.assignedName : ""))));
  const personSel = h("select", {}, ...people.map((u) => h("option", { value: u.id, selected: (t.assign || {}).uid === u.id }, u.name)));
  const kind = h("select", {}, h("option", { value: "tools", selected: (t.kind || "tools") === "tools" }, "Tools page"), h("option", { value: "hand", selected: t.kind === "hand" }, "Hand tools page"));
  const note = h("input", { placeholder: "Optional", maxlength: "200" });
  const opts = h("div", { class: "seg-3" });
  const truckBox = h("label", { class: "full" }, "Truck", truckSel, h("span", { class: "hint", text: "Shows on the truck's page:" }), kind);
  const personBox = h("label", { class: "full" }, "Person", personSel);
  const sync = () => { truckBox.hidden = type !== "truck"; personBox.hidden = type !== "person"; opts.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.k === type))); };
  [["shop", "Shop"], ["truck", "A truck"], ["person", "A person"]].forEach(([k, l]) => opts.append(h("button", { class: "chip", type: "button", "data-k": k, disabled: k === "truck" && !trucks.length, onclick: () => { type = k; sync(); } }, l)));
  const err = h("div", { class: "error", hidden: true });
  const save = h("button", { class: "primary", type: "button" }, "Save");
  save.onclick = () => {
    let assign;
    if (type === "truck") { const tr = trucks.find((x) => x.id === truckSel.value); if (!tr) { err.textContent = "Choose a truck."; err.hidden = false; return; } assign = { type, truckId: tr.id, truckName: tr.name }; }
    else if (type === "person") { const u = userById(personSel.value); if (!u) { err.textContent = "Choose a person."; err.hidden = false; return; } assign = { type, uid: u.id, name: u.name }; }
    else assign = { type: "shop" };
    assign.at = Date.now(); assign.by = S.me.name;
    const status = t.status === "repair" ? "repair" : type === "shop" ? "available" : "assigned"; // also brings retired / missing tools back
    const b = fb.writeBatch(db);
    b.update(fb.doc(db, "tools", t.id), Object.assign({ assign, status, updatedAt: Date.now() }, type === "truck" ? { kind: kind.value } : {}));
    const where = type === "truck" ? assign.truckName : type === "person" ? assign.name : "Shop";
    addLog(b, toolLog("tool_assign", t, { note: `to ${where}${note.value.trim() ? " · " + note.value.trim() : ""}`, truckName: type === "truck" ? assign.truckName : "", personName: type === "person" ? assign.name : "" }));
    commit(b, "Couldn't move the tool.");
    Object.assign(t, { assign, status }); if (type === "truck") t.kind = kind.value;
    closeSheet(); render(); toast(`${t.name} → ${where}`);
  };
  openSheet([h("h2", { text: t.status === "missing" ? `Found ${t.name}: where is it now?` : `Where is ${t.name}?` }),
    t.status === "out" ? h("p", { class: "error", text: "This tool is signed out. Return it first." }) : null,
    h("div", { class: "field-label", text: "Home" }), opts,
    h("div", { class: "fields", style: "margin-top:12px" }, truckBox, personBox, h("label", { class: "full" }, "Note", note)),
    h("p", { class: "note", text: "Shop tools can be signed out by crews. Tools on a truck show on that truck's page; tools with a person are their kit." }),
    err, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), save)]);
  sync();
}
function openDamage(t) {
  let photo = null;
  const note = h("textarea", { maxlength: "500", rows: "3", placeholder: "What's wrong? e.g. cord cut, chuck slipping, won't start" });
  const prev = h("img", { class: "rp-preview", alt: "Damage photo", hidden: true });
  const pick = h("button", { class: "secondary", type: "button" }, "Add a photo");
  pick.onclick = () => pickFile("image/*", async (f) => { try { photo = await shrinkImage(f, 900); prev.src = photo; prev.hidden = false; pick.textContent = "Change photo"; } catch (e) { toast("Couldn't read that photo."); } });
  const err = h("div", { class: "error", hidden: true });
  const save = h("button", { class: "primary", type: "button" }, "Report damage");
  save.onclick = () => {
    if (note.value.trim().length < 3) { err.textContent = "Say what's wrong so it can be fixed."; err.hidden = false; return; }
    const damaged = { note: note.value.trim(), photo: photo && photo.length < 600000 ? photo : null, uid: S.user.uid, name: S.me.name, at: Date.now() };
    const b = fb.writeBatch(db);
    b.update(fb.doc(db, "tools", t.id), { damaged, updatedAt: Date.now() });
    addLog(b, toolLog("tool_damage", t, { note: damaged.note, truckName: homeOf(t) === "truck" ? locationText(t) : "" }));
    commit(b, "The report didn't save.");
    t.damaged = damaged; closeSheet(); render(); toast(`${t.name} reported damaged. Staff will see it.`, 3000);
  };
  openSheet([h("h2", { text: "Report damage" }), h("div", { class: "tool-card" }, el("div", "t1", t.name), el("div", "t2 mono", [t.toolId ? "ID " + t.toolId : "", t.serial ? "SN " + t.serial : ""].filter(Boolean).join(" · "))),
    h("label", {}, "What's wrong?", note), h("div", { class: "rp-photo" }, prev, h("div", { class: "photo-btns" }, pick)),
    err, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), save)]);
  setTimeout(() => note.focus(), 60);
}
function resolveDamage(t, how) {
  const b = fb.writeBatch(db);
  const upd = { damaged: null, updatedAt: Date.now() };
  if (how === "repair") Object.assign(upd, { status: "repair", repairNote: t.damaged ? t.damaged.note : "" });
  b.update(fb.doc(db, "tools", t.id), upd);
  addLog(b, toolLog("tool_edit", t, { note: how === "repair" ? "Sent to repair: " + (t.damaged ? t.damaged.note : "") : "Damage cleared (fixed / OK)" }));
  commit(b, "Couldn't save."); Object.assign(t, upd); closeSheet(); render(); toast(how === "repair" ? `${t.name} sent to repair` : `${t.name} marked OK`);
}
function setToolAvailable(t) {
  const status = homeOf(t) === "shop" || homeOf(t) === "none" ? "available" : "assigned";
  const b = fb.writeBatch(db);
  b.update(fb.doc(db, "tools", t.id), { status, repairNote: "", updatedAt: Date.now() });
  addLog(b, toolLog("tool_edit", t, { note: "Back from repair" }));
  commit(b, "Couldn't save."); t.status = status; closeSheet(); render(); toast(`${t.name} is back in use`);
}
function downloadToolRegister() {
  const adm = isAdmin();
  const rows = [["Tool", "Tool ID", "Serial", "Category", "Home", "Status", "Signed out to", "Damaged"].concat(adm ? ["Purchase cost (CAD)", "Current value (CAD)", "Bought", "Lost / retired", "Value lost (CAD)"] : [], ["Notes"])];
  S.tools.slice().sort((a, b) => (a.name || "").localeCompare(b.name || "")).forEach((t) => rows.push([t.name, t.toolId, t.serial, t.category,
    homeOf(t) === "shop" ? "Shop" : locationText(t), (TOOL_STATUS[t.status] || [])[1] || t.status, t.status === "out" && t.loan ? t.loan.name : "", t.damaged ? t.damaged.note : ""]
    .concat(adm ? [t.cost ?? "", t.value ?? "", t.boughtAt ? new Date(t.boughtAt).toISOString().slice(0, 10) : "", isGone(t) && t.loss ? `${(LOSS_REASONS.find((x) => x[0] === t.loss.reason) || [, t.loss.reason])[1]} ${new Date(t.loss.at).toISOString().slice(0, 10)}` : "", isGone(t) && t.loss ? t.loss.value : ""] : [], [t.notes])));
  shareFile(`tool-list-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows), "text/csv");
}

// ---------- tracked tools on a truck's Tools / Hand tools pages ----------
const truckRegTools = (t, k) => S.tools.filter((x) => homeOf(x) === "truck" && x.assign.truckId === t.id && !isGone(x) && (!k || (x.kind || "tools") === k));
// For the service screen: a truck's tool lines plus its tracked tools.
function truckToolEntries(t) {
  return S.truckLines.filter((l) => linePage(l) !== "consumable")
    .concat(truckRegTools(t).map((x) => ({ id: "reg:" + x.id, name: x.name, toolId: x.toolId, service: x.service || [], _reg: x })));
}
function openAssignToTruck(t, kind) {
  const q = h("input", { type: "search", placeholder: "Search tools", "aria-label": "Search tools" });
  const list = el("div", "rows");
  const draw = () => {
    list.replaceChildren();
    const s = q.value.trim().toLowerCase();
    const cands = S.tools.filter((x) => x.status !== "retired" && x.status !== "out" && !(homeOf(x) === "truck" && x.assign.truckId === t.id))
      .filter((x) => !s || [x.name, x.toolId, x.serial].some((v) => (v || "").toLowerCase().includes(s)))
      .sort((a, b) => (homeOf(a) === "shop" ? 0 : 1) - (homeOf(b) === "shop" ? 0 : 1) || (a.name || "").localeCompare(b.name || ""));
    if (!cands.length) list.append(h("p", { class: "note", text: "No tools to assign. Add tools in the Tools tab first.", style: "padding:12px 14px" }));
    cands.slice(0, 40).forEach((x) => list.append(h("button", { class: "row", type: "button", onclick: () => openAssign(x, { type: "truck", truckId: t.id }) },
      h("div", { class: "grow" }, el("div", "t1", x.name), el("div", "t2 mono", [x.toolId ? "ID " + x.toolId : "", x.serial ? "SN " + x.serial : ""].filter(Boolean).join(" · "))),
      el("span", "t2", homeOf(x) === "shop" ? "In shop" : "Now: " + locationText(x)))));
  };
  q.addEventListener("input", draw); draw();
  openSheet([h("h2", { text: `Assign a tool to ${t.name}` }), q, list,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "linkish", type: "button", onclick: () => { closeSheet(); openToolForm(null, { type: "truck", truckId: t.id, kind }); } }, "New tool not in the list"))]);
}
// Older truck tool lines with an ID or serial become tracked tools on that truck.
function convertTruckTools(t, lines) {
  const b = fb.writeBatch(db); const now = Date.now(); let merged = 0;
  for (const l of lines) {
    // Same serial already in the register: move that tool onto this truck instead of making a duplicate.
    const same = l.serial && S.tools.find((x) => (x.serial || "").toLowerCase() === l.serial.toLowerCase() && x.status !== "retired");
    if (same && same.status !== "out") {
      b.update(fb.doc(db, "tools", same.id), { assign: { type: "truck", truckId: t.id, truckName: t.name, at: now, by: S.me.name }, status: same.status === "repair" ? "repair" : "assigned", kind: linePage(l) === "hand" ? "hand" : "tools",
        service: (same.service || []).concat(l.service || []), updatedAt: now });
      b.delete(truckRef(t.id, l.id));
      addLog(b, logEntry("tool_assign", null, null, { toolDocId: same.id, toolName: same.name, toolCode: same.toolId || "", truckName: t.name, note: `to ${t.name} (matched by serial ${l.serial})` }));
      merged++; continue;
    }
    const r = fb.doc(col("tools"));
    b.set(r, { name: l.name || "Tool", toolId: l.toolId || "", serial: l.serial || "", category: "", notes: l.notes || "", kind: linePage(l) === "hand" ? "hand" : "tools",
      service: l.service || [], status: "assigned", loan: null, damaged: num(l.qty) <= 0 ? { note: "Missing: count was 0 on the truck when it was moved to the register", uid: S.user.uid, name: S.me.name, at: now } : null,
      assign: { type: "truck", truckId: t.id, truckName: t.name, at: now, by: S.me.name }, createdAt: now, updatedAt: now });
    b.delete(truckRef(t.id, l.id));
    addLog(b, logEntry("tool_assign", null, null, { toolDocId: r.id, toolName: l.name, toolCode: l.toolId || "", truckName: t.name, note: `Now tracked individually, on ${t.name}` }));
  }
  commit(b, "Couldn't convert the tools.");
  toast(`${lines.length} tool${lines.length === 1 ? "" : "s"} now tracked individually${merged ? ` (${merged} matched an existing tool by serial)` : ""}`, 3500);
}

function loanRow(l) {
  return h("div", { class: "row" }, h("div", { class: "grow" },
    el("div", "t1", `${l.name} · ${[l.po, l.jobName].filter(Boolean).join(" · ") || "No job"}`),
    el("div", "t2", `${fmtDateTime(l.at)} → ${l.returnedAt ? fmtDateTime(l.returnedAt) + (l.condition === "repair" ? " · needs repair" : "") : "still out"} · ${l.reason || ""}`)),
    el("span", "tag " + (l.status === "out" ? "low" : l.condition === "repair" ? "out" : "ok"), l.status === "out" ? "Out" : l.condition === "repair" ? "Repair" : "Returned"));
}

function openSignOut(t) {
  const f = { uid: isStaff() ? "" : S.user.uid, jobId: "", jobOther: "", reason: "", due: "" };
  const err = h("div", { class: "error", hidden: true });
  const nodes = [h("h2", { text: "Sign out tool" }),
    h("div", { class: "tool-card" }, el("div", "t1", t.name), el("div", "t2 mono", [t.toolId ? "ID " + t.toolId : "", t.serial ? "SN " + t.serial : ""].filter(Boolean).join(" · ")))];
  const fields = el("div", "fields");
  if (isStaff()) {
    const people = S.users.filter((u) => u.active).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    const who = h("select", {}, h("option", { value: "" }, "Choose a person…"), ...people.map((u) => h("option", { value: u.id }, `${u.name} (${ROLE_LABEL[u.role] || u.role})`)));
    who.addEventListener("change", () => (f.uid = who.value));
    fields.append(h("label", { class: "full" }, "Signed out to", who));
  } else fields.append(h("label", { class: "full" }, "Signed out to", h("input", { value: S.me.name, disabled: true })));
  const jobs = S.jobs.filter((j) => j.active !== false);
  const job = h("select", {}, h("option", { value: "" }, "Choose a job / PO…"), ...jobs.map((j) => h("option", { value: j.id }, j.po ? `${j.po} · ${j.name}` : j.name)), h("option", { value: "__other" }, "Other (type the job number)"));
  const other = h("input", { placeholder: "Job number / PO", hidden: true, maxlength: "60" });
  job.addEventListener("change", () => { f.jobId = job.value; other.hidden = job.value !== "__other"; if (!other.hidden) other.focus(); });
  other.addEventListener("input", () => (f.jobOther = other.value));
  fields.append(h("label", { class: "full" }, "Job number", job, other));
  const reason = h("input", { placeholder: "Why is it needed?", maxlength: "200" });
  reason.addEventListener("input", () => (f.reason = reason.value));
  const reasons = h("div", { class: "chips wrap" }, ...REASONS.map((r) => h("button", { class: "chip", type: "button", onclick: () => { reason.value = r; f.reason = r; } }, r)));
  fields.append(h("label", { class: "full" }, "Reason", reason), h("div", { class: "full" }, reasons));
  const due = h("input", { type: "date", min: dateInputValue(Date.now()) });
  due.addEventListener("change", () => (f.due = due.value));
  fields.append(h("label", { class: "full" }, "Return by (optional)", due, h("span", { class: "hint", text: "It's flagged Overdue after this date." })));
  nodes.push(fields);
  const go = h("button", { class: "primary", type: "button" }, "Sign out");
  go.onclick = () => {
    const p = [];
    if (!f.uid) p.push("choose who is taking it");
    if (!f.jobId || (f.jobId === "__other" && !f.jobOther.trim())) p.push("choose the job number");
    if (!f.reason.trim()) p.push("enter a reason");
    if (p.length) { err.textContent = "Before signing out, " + p.join(", ") + "."; err.hidden = false; return; }
    const cur = S.tools.find((x) => x.id === t.id);
    if (!cur || cur.status !== "available" || homeOf(cur) !== "shop") { err.textContent = `This tool isn't available to sign out${cur && cur.loan ? " (signed out to " + cur.loan.name + ")" : ""}.`; err.hidden = false; return; }
    if (cur.damaged) { err.textContent = "This tool is reported damaged. Ask the stockroom to check it first."; err.hidden = false; return; }
    const u = f.uid === S.user.uid ? S.me : userById(f.uid);
    const crew = S.crews.find((c) => c.id === (u && u.crewId));
    const j = f.jobId === "__other" ? null : S.jobs.find((x) => x.id === f.jobId);
    const r = fb.doc(col("toolLoans")); const now = Date.now();
    const loan = { loanId: r.id, uid: f.uid, name: u ? u.name : "", crewName: crew ? crew.name : "", jobId: j ? j.id : "", jobName: j ? j.name : "", po: j ? j.po || "" : f.jobOther.trim(),
      reason: f.reason.trim(), at: now, dueAt: f.due ? parseDateInput(f.due) + 11 * 3600e3 : null, byName: S.me.name };
    const b = fb.writeBatch(db);
    b.update(fb.doc(db, "tools", t.id), { status: "out", loan, updatedAt: now });
    b.set(r, Object.assign({ toolDocId: t.id, toolName: t.name, toolCode: t.toolId || "", serial: t.serial || "", status: "out", createdByUid: S.user.uid, createdByName: S.me.name, serverAt: fb.serverTimestamp() }, loan));
    addLog(b, logEntry("tool_out", null, null, { toolDocId: t.id, toolName: t.name, toolCode: t.toolId || "", personName: loan.name, po: loan.po, jobName: loan.jobName, note: loan.reason }));
    commit(b, "The sign-out didn't save.");
    Object.assign(cur, { status: "out", loan });
    closeSheet(); render(); toast(`${t.name}${t.toolId ? " (" + t.toolId + ")" : ""} signed out to ${loan.name}`, 3000);
  };
  nodes.push(err, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), go));
  if (isStaff()) nodes.push(h("button", { class: "linkish", type: "button", onclick: () => { closeSheet(); openToolForm(t); } }, "Edit tool"));
  openSheet(nodes);
}
function openToolReturn(t) {
  let condition = "good";
  const err = h("div", { class: "error", hidden: true });
  const opts = h("div", { class: "seg-2" }, ...[["good", "Good"], ["repair", "Needs repair"]].map(([k, l]) => h("button", { class: "chip", type: "button", "aria-pressed": String(k === condition), "data-k": k, onclick: (e) => { condition = k; opts.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.k === k))); } }, l)));
  const note = h("input", { placeholder: "Optional, e.g. chuck sticking, missing case", maxlength: "200" });
  const save = h("button", { class: "primary", type: "button" }, "Return tool");
  save.onclick = () => {
    if (condition === "repair" && !note.value.trim()) { err.textContent = "Say what's wrong so it can be fixed."; err.hidden = false; return; }
    const now = Date.now(); const loan = t.loan || {};
    const b = fb.writeBatch(db);
    b.update(fb.doc(db, "tools", t.id), { status: condition === "repair" ? "repair" : "available", loan: null, updatedAt: now });
    if (condition === "repair" && isStaff()) b.update(fb.doc(db, "tools", t.id), { repairNote: note.value.trim() });
    if (loan.loanId) b.update(fb.doc(db, "toolLoans", loan.loanId), { status: "returned", returnedAt: now, returnedByUid: S.user.uid, returnedByName: S.me.name, condition, returnNote: note.value.trim() });
    addLog(b, logEntry("tool_in", null, null, { toolDocId: t.id, toolName: t.name, toolCode: t.toolId || "", personName: loan.name || "", po: loan.po || "", note: condition === "repair" ? "Needs repair: " + note.value.trim() : note.value.trim() }));
    commit(b, "The return didn't save.");
    Object.assign(t, { status: condition === "repair" ? "repair" : "available", loan: null });
    closeSheet(); render(); toast(condition === "repair" ? `${t.name} returned and flagged for repair` : `${t.name} returned`, 3000);
  };
  openSheet([h("h2", { text: "Return " + t.name }),
    h("p", { class: "note", text: `Signed out to ${t.loan ? t.loan.name : ""} ${t.loan ? sinceText(t.loan.at) + " ago" : ""}${t.loan && (t.loan.po || t.loan.jobName) ? " for " + (t.loan.po || t.loan.jobName) : ""}.` }),
    h("div", { class: "field-label", text: "Condition" }), opts,
    h("div", { class: "fields", style: "margin-top:12px" }, h("label", { class: "full" }, "Note", note)),
    err, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), save)]);
}

/* ================================================================
   Import tools (admin) from a file made from a tool tracker spreadsheet.
   Matches existing tools by Tool ID, then serial. Vehicle codes (V14…)
   are matched to trucks by name; missing trucks can be created.
   ================================================================ */
const truckCode = (s) => { const m = String(s || "").toUpperCase().match(/\bV?\s*-?\s*(\d{1,4})\b/); return m ? "V" + m[1] : ""; };
async function importToolsFile(f) {
  let data; try { data = JSON.parse(await f.text()); } catch (e) { toast("That isn't a tools import file."); return; }
  if (!data || data.kind !== "tools" || !Array.isArray(data.tools)) { toast("That isn't a tools import file."); return; }
  const codes = [...new Set(data.tools.filter((t) => t.place && t.place.type === "truck").map((t) => t.place.code))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const truckFor = {}; codes.forEach((c) => { const tr = S.trucks.find((x) => truckCode(x.name) === c || truckCode(x.plate) === c); if (tr) truckFor[c] = tr; });
  const missingTrucks = codes.filter((c) => !truckFor[c]);
  const plan = data.tools.map((t) => {
    const ex = S.tools.find((x) => (x.toolId || "").toLowerCase() === t.toolId.toLowerCase()) || (t.serial && t.serial.length > 5 ? S.tools.find((x) => (x.serial || "") === t.serial) : null);
    return { t, ex, out: ex && ex.status === "out" };
  });
  const adds = plan.filter((p) => !p.ex), upd = plan.filter((p) => p.ex);
  const cnt = (st) => data.tools.filter((t) => t.status === st).length;
  const mk = h("input", { type: "checkbox", checked: true });
  const sample = h("div", { class: "rows" });
  plan.slice(0, 400).forEach((p) => sample.append(h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, `${p.t.toolId} · ${p.t.name}`),
    el("small", null, [p.t.place.type === "truck" ? "Truck " + p.t.place.code + (truckFor[p.t.place.code] ? " (" + truckFor[p.t.place.code].name + ")" : "") : p.t.status === "missing" ? "Missing" + (p.t.lastSeen ? " · last on " + p.t.lastSeen : "") : p.t.status === "retired" ? "Retired (thrown out)" : "Shop", p.t.serial ? "SN " + p.t.serial : "", p.t.notes || "", p.out ? "signed out now: location kept" : ""].filter(Boolean).join(" · "))),
    el("span", "tag " + (p.ex ? "low" : "acc"), p.ex ? "Update" : "New"))));
  openSheet([h("h2", { text: "Import tools" }), h("p", { class: "note", text: "From " + (data.source || f.name) }),
    h("div", { class: "summary cl-sum" }, h("div", {}, el("div", "k", "New"), el("div", "v", String(adds.length))), h("div", {}, el("div", "k", "Updated"), el("div", "v", String(upd.length))), h("div", {}, el("div", "k", "On trucks"), el("div", "v", String(cnt("assigned")))), h("div", {}, el("div", "k", "Missing"), el("div", "v", String(cnt("missing"))))),
    codes.length ? h("p", { class: "note", text: "Trucks: " + codes.map((c) => truckFor[c] ? `${c} → ${truckFor[c].name}` : `${c} (new)`).join(", ") }) : null,
    missingTrucks.length ? h("label", { class: "check" }, mk, ` Create ${missingTrucks.length} truck${missingTrucks.length === 1 ? "" : "s"}: ${missingTrucks.join(", ")} (otherwise those tools go to the shop)`) : null,
    data.tools.some((t) => t.photo) ? h("p", { class: "note", text: `${data.tools.filter((t) => t.photo).length} tools come with a catalogue photo (only added where the tool has no photo yet).` }) : null,
    h("p", { class: "note", text: "Existing tools are matched by Tool ID, then serial number. Tools that are signed out right now keep their sign-out. Costs and values aren't in the spreadsheet; add them on each tool later." }),
    sample,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"),
      h("button", { class: "primary", type: "button", onclick: async (ev) => {
        const btn = ev.currentTarget; btn.disabled = true;
        const now = Date.now(); const ops = [];
        if (missingTrucks.length && mk.checked) missingTrucks.forEach((c) => { const r = fb.doc(col("trucks")); truckFor[c] = { id: r.id, name: c }; ops.push((b) => b.set(r, { name: c, plate: "", assignedUid: "", assignedName: "", notes: "Created by tool import", active: true, createdAt: now, updatedAt: now })); });
        for (const p of plan) {
          const t = p.t;
          const data = { name: t.name, toolId: t.toolId, serial: t.serial || "", category: t.category || "", make: t.make || "", kind: "tools", updatedAt: now };
          if (t.notes) data.notes = p.ex && p.ex.notes && !p.ex.notes.includes(t.notes) ? p.ex.notes + ". " + t.notes : t.notes;
          if (typeof t.photo === "string" && t.photo.startsWith("data:image/") && !(p.ex && p.ex.photo)) { data.photo = t.photo; data.photoSource = "catalogue"; }
          if (!p.out) {
            const tr = t.place.type === "truck" ? truckFor[t.place.code] : null;
            data.assign = tr ? { type: "truck", truckId: tr.id, truckName: tr.name, at: now, by: S.me.name } : { type: "shop", at: now, by: S.me.name };
            data.status = t.status === "assigned" ? (tr ? "assigned" : "available") : t.status;
            if (t.status === "missing" || t.status === "retired") data.loss = (p.ex && p.ex.loss) || { reason: t.status === "missing" ? "lost" : (t.lossReason || "broken"), note: t.status === "missing" ? "Marked missing in the tool tracker" : "Thrown out (tool tracker)", value: p.ex ? toolWorth(p.ex) : 0, at: now, by: S.me.name, from: t.lastSeen || "Tool tracker" };
          }
          if (p.ex) ops.push((b) => b.update(fb.doc(db, "tools", p.ex.id), data));
          else { const r = fb.doc(col("tools")); ops.push((b) => b.set(r, Object.assign({ loan: null, damaged: null, service: [], createdAt: now, status: "available", assign: { type: "shop", at: now, by: S.me.name } }, data))); }
        }
        try {
          for (let i = 0; i < ops.length; i += 150) { const b = fb.writeBatch(db); ops.slice(i, i + 150).forEach((fn) => fn(b)); if (i === 0) addLog(b, logEntry("tool_edit", null, null, { toolName: "Tool import", note: `Imported ${adds.length} new and updated ${upd.length} tools from ${data.source || "a file"}` })); await b.commit(); }
          closeSheet(); toast(`Imported ${adds.length} new, ${upd.length} updated`, 3500); S.toolFilter = "all"; render();
        } catch (e) { toast("Couldn't import. " + errText(e), 5000); btn.disabled = false; }
      } }, `Import ${plan.length} tools`))]);
}


/* ================================================================
   Photos needed (staff): walk the shop and photograph every item and
   tool that has no picture. Tap, snap, next. Admins can also import a
   file of catalogue photos (only fills in missing pictures).
   ================================================================ */
function photosNeeded(which) {
  const items = which === "tools" ? [] : S.items.filter((it) => !it.photo).map((it) => ({ kind: "item", id: it.id, name: it.name, sub: [it.location ? "Shelf " + it.location : "", it.category, it.supplier].filter(Boolean).join(" · "), sort: (it.location || "~") + it.name }));
  const tools = which === "items" ? [] : S.tools.filter((t) => !t.photo && !isGone(t)).map((t) => ({ kind: "tool", id: t.id, name: t.name, sub: [t.toolId ? "ID " + t.toolId : "", t.serial ? "SN " + t.serial : "", homeOf(t) === "shop" ? "Shop" : locationText(t)].filter(Boolean).join(" · "), sort: (homeOf(t) === "shop" ? "0" : "1" + locationText(t)) + (t.toolId || t.name) }));
  return items.concat(tools).sort((a, b) => a.sort.localeCompare(b.sort, undefined, { numeric: true }));
}
function openPhotoMode(which) {
  let mode = which || "items"; const skipped = new Set(); let done = 0;
  const box = h("div", { class: "pdf-viewer photo-mode", role: "dialog", "aria-label": "Photos needed" });
  const file = h("input", { type: "file", accept: "image/*", capture: "environment", hidden: "" });
  let cur = null;
  file.addEventListener("change", async () => {
    const fl = file.files && file.files[0]; file.value = ""; if (!fl || !cur) return;
    try {
      const photo = await shrinkImage(fl, 600);
      const r = cur.kind === "item" ? ref("items", cur.id) : fb.doc(db, "tools", cur.id);
      fb.updateDoc(r, { photo, photoSource: null, updatedAt: Date.now() }).catch((e) => toast(errText(e)));
      const x = cur.kind === "item" ? itemById(cur.id) : S.tools.find((y) => y.id === cur.id); if (x) x.photo = photo; // show progress right away
      done++; toast("Saved"); draw();
    } catch (e) { toast("Couldn't read that photo."); }
  });
  const draw = () => {
    const list = photosNeeded(mode === "both" ? null : mode).filter((x) => !skipped.has(x.kind + x.id));
    cur = list[0] || null;
    const seg = h("div", { class: "seg pm-seg" });
    [["items", "Items"], ["tools", "Tools"], ["both", "Both"]].forEach(([k, l]) => seg.append(h("button", { class: "chip", type: "button", "aria-pressed": String(mode === k), onclick: () => { mode = k; draw(); } }, l)));
    const left = photosNeeded(mode === "both" ? null : mode).length;
    box.replaceChildren(h("div", { class: "pdf-bar" }, h("button", { class: "secondary", type: "button", onclick: () => { box.remove(); render(); } }, "Done"), el("b", "pdf-title", "Photos needed"), el("span", "pm-left", `${left} left`)),
      h("div", { class: "pm-body" }, seg,
        cur ? h("div", { class: "pm-card" },
          el("div", "pm-kind", cur.kind === "item" ? "Stockroom item" : "Tool"), h("h2", { text: cur.name }), el("div", "t2", cur.sub || ""),
          h("button", { class: "primary pm-snap", type: "button", onclick: () => file.click() }, "📷  Take photo"),
          h("div", { class: "btn-row" }, h("button", { class: "secondary", type: "button", onclick: () => { skipped.add(cur.kind + cur.id); draw(); } }, "Skip for now")),
          list[1] ? el("div", "t2 pm-next", "Next: " + list[1].name) : null)
        : h("div", { class: "pm-card" }, h("h2", { text: left ? "All skipped" : "All done" }), h("p", { text: left ? `${left} still without a photo. Close and come back to them later.` : "Everything here has a photo." })),
        done ? el("p", "note pm-done", `${done} photo${done === 1 ? "" : "s"} added this time.`) : null,
        isAdmin() ? h("button", { class: "linkish", type: "button", onclick: () => pickFile(".json,application/json", async (f) => { await importPhotosFile(f); setTimeout(draw, 900); }) }, "Import catalogue photos (file) ›") : null),
      file);
  };
  draw(); document.body.append(box);
}
async function importPhotosFile(f) {
  let data; try { data = JSON.parse(await f.text()); } catch (e) { toast("That isn't a photos file."); return; }
  if (!data || data.kind !== "photos") { toast("That isn't a photos file."); return; }
  const norm = (s) => (s || "").toLowerCase().replace(/\s+/g, " ").trim();
  const ups = [];
  (data.items || []).forEach((p) => S.items.filter((it) => !it.photo && norm(it.name) === norm(p.name)).forEach((it) => ups.push({ r: ref("items", it.id), photo: p.photo, name: it.name })));
  (data.tools || []).forEach((p) => S.tools.filter((t) => !t.photo && (p.toolId ? (t.toolId || "").toLowerCase() === p.toolId.toLowerCase() : norm(t.name) === norm(p.name))).forEach((t) => ups.push({ r: fb.doc(db, "tools", t.id), photo: p.photo, name: t.name })));
  if (!ups.length) { toast("Nothing to add: those already have photos (or the names don't match)."); return; }
  if (!confirm(`Add catalogue photos to ${ups.length} items and tools that have no photo? Existing photos aren't changed.`)) return;
  try {
    for (let i = 0; i < ups.length; i += 100) { const b = fb.writeBatch(db); ups.slice(i, i + 100).forEach((u) => b.update(u.r, { photo: u.photo, photoSource: "catalogue", updatedAt: Date.now() })); await b.commit(); }
    toast(`Added ${ups.length} photos`, 3500);
  } catch (e) { toast("Couldn't add the photos. " + errText(e), 5000); }
}

function manualIcon() {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "1.8"); s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round"); s.setAttribute("aria-hidden", "true");
  s.innerHTML = '<path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H20v15H5.5A1.5 1.5 0 0 0 4 19.5z"/><path d="M4 19.5A1.5 1.5 0 0 0 5.5 21H20v-3M8 7h8M8 11h6"/>';
  return s;
}
function openToolForm(t, preset) {
  const err = h("div", { class: "error", hidden: true });
  const name = h("input", { value: t ? t.name : "", maxlength: "100", placeholder: "e.g. Hilti TE 30 hammer drill" });
  const tid = h("input", { value: t ? t.toolId || "" : "", maxlength: "40", autocapitalize: "characters", placeholder: "e.g. T-014" });
  const serial = h("input", { value: t ? t.serial || "" : "", maxlength: "60", autocapitalize: "characters" });
  const cats = [...new Set(S.tools.map((x) => x.category).filter(Boolean))].sort();
  const cat = h("input", { value: t ? t.category || "" : "", maxlength: "40", list: "toolCats", placeholder: "e.g. Power tools" });
  const catList = h("datalist", { id: "toolCats" }, ...cats.map((c) => h("option", { value: c })));
  const kind = h("select", {}, h("option", { value: "tools", selected: !t || (t.kind || "tools") === "tools" && !(preset && preset.kind === "hand") }, "Tools page"), h("option", { value: "hand", selected: (t && t.kind === "hand") || (!t && preset && preset.kind === "hand") }, "Hand tools page"));
  const notes = h("textarea", { maxlength: "500" }); notes.value = t ? t.notes || "" : "";
  const costIn = h("input", { type: "number", inputmode: "decimal", min: "0", step: "0.01", value: t && t.cost != null ? t.cost : "", placeholder: "$" });
  const valueIn = h("input", { type: "number", inputmode: "decimal", min: "0", step: "0.01", value: t && t.value != null ? t.value : "", placeholder: "Same as cost if blank" });
  const bought = h("input", { type: "date", value: t && t.boughtAt ? dateInputValue(t.boughtAt) : "" });
  const manSel = h("select", {}, h("option", { value: "auto" }, "Automatic (by brand and name)"),
    ...["Milwaukee", "Hilti"].map((mk) => h("optgroup", { label: mk }, ...TOOL_MANUALS.filter((m) => m.maker === mk).map((m) => h("option", { value: m.id }, m.title)))),
    h("option", { value: "none" }, "No manual for this tool"));
  manSel.value = t && t.manualId ? t.manualId : "auto";
  const manHint = el("span", "hint");
  const manShow = () => { const probe = Object.assign({}, t || {}, { name: name.value, manualId: manSel.value === "auto" ? "" : manSel.value }); const m = manualFor(probe); manHint.textContent = manSel.value === "auto" ? (m ? "Matched: " + m.title : "No match. Pick one if there's a manual for it.") : ""; };
  manSel.addEventListener("change", manShow); name.addEventListener("input", manShow); manShow();
  let tphoto = t ? t.photo || null : null;
  const tpv = h("div", { class: "emp-photo sq" });
  const tpBtn = h("button", { class: "secondary", type: "button" });
  const showTP = () => { tpv.replaceChildren(tphoto ? h("img", { src: tphoto, alt: "" }) : el("span", null, "No photo")); tpBtn.textContent = tphoto ? "Change photo" : "Add photo"; };
  const tpFile = h("input", { type: "file", accept: "image/*", hidden: "" });
  tpFile.addEventListener("change", async () => { const fl = tpFile.files && tpFile.files[0]; tpFile.value = ""; if (!fl) return; try { tphoto = await shrinkImage(fl, 600); showTP(); } catch (x) { toast("Couldn't read that photo."); } });
  tpBtn.onclick = () => tpFile.click(); showTP();
  let home = null;
  if (!t) {
    const trucks = S.trucks.filter((x) => x.active !== false); const people = S.users.filter((u) => u.active).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    const def = preset && preset.type === "truck" ? "truck:" + preset.truckId : "shop";
    home = h("select", {}, h("option", { value: "shop", selected: def === "shop" }, "Shop (crews can sign it out)"),
      trucks.length ? h("optgroup", { label: "Truck" }, ...trucks.map((x) => h("option", { value: "truck:" + x.id, selected: def === "truck:" + x.id }, x.name + (x.assignedName ? " · " + x.assignedName : "")))) : null,
      h("optgroup", { label: "Person" }, ...people.map((u) => h("option", { value: "person:" + u.id }, u.name))));
  }
  const save = h("button", { class: "primary", type: "button" }, t ? "Save" : "Add tool");
  save.onclick = () => {
    err.hidden = true;
    const nm = name.value.trim(), code = tid.value.trim();
    if (!nm) { err.textContent = "Give the tool a name."; err.hidden = false; return; }
    if (code && S.tools.some((x) => x.id !== (t && t.id) && (x.toolId || "").toLowerCase() === code.toLowerCase())) { err.textContent = `Tool ID ${code} is already used.`; err.hidden = false; return; }
    const data = { name: nm, toolId: code, serial: serial.value.trim(), category: cat.value.trim(), notes: notes.value.trim(), kind: kind.value, photo: tphoto, photoSource: t && tphoto === t.photo ? t.photoSource || null : null, manualId: manSel.value === "auto" ? (t ? fb.deleteField() : null) : manSel.value, updatedAt: Date.now() };
    if (!t && data.manualId == null) delete data.manualId;
    if (isAdmin()) { data.cost = optNum(costIn.value); data.value = optNum(valueIn.value); data.boughtAt = bought.value ? parseDateInput(bought.value) : null; }
    const b = fb.writeBatch(db);
    if (t) {
      b.update(fb.doc(db, "tools", t.id), data);
      addLog(b, toolLog("tool_edit", Object.assign({}, t, { name: nm, toolId: code }), { note: "Edited" }));
    } else {
      const [ht, hid] = home.value.split(":");
      let assign = { type: "shop" };
      if (ht === "truck") { const tr = S.trucks.find((x) => x.id === hid); assign = { type: "truck", truckId: hid, truckName: tr ? tr.name : "" }; }
      if (ht === "person") { const u = userById(hid); assign = { type: "person", uid: hid, name: u ? u.name : "" }; }
      Object.assign(assign, { at: Date.now(), by: S.me.name });
      const r = fb.doc(col("tools"));
      b.set(r, Object.assign({ status: assign.type === "shop" ? "available" : "assigned", loan: null, damaged: null, assign, service: [], createdAt: Date.now() }, data));
      addLog(b, toolLog("tool_edit", { id: r.id, name: nm, toolId: code }, { note: "Added" + (assign.type === "shop" ? " to the shop" : " · " + (assign.truckName || assign.name)) }));
    }
    commit(b, "Couldn't save the tool.");
    closeSheet(); toast(t ? "Saved" : `Added ${nm}`);
    if (!t) setTimeout(() => openToolForm(null, preset), 350); // quick entry of the next tool
  };
  openSheet([h("h2", { text: t ? "Edit tool" : "Add tool" }),
    h("div", { class: "emp-photo-row" }, tpv, h("div", { class: "btn-row" }, tpBtn, h("button", { class: "linkish", type: "button", onclick: () => { tphoto = null; showTP(); } }, "Remove"))),
    h("div", { class: "fields" }, h("label", { class: "full" }, "Tool name", name), h("label", {}, "Tool ID", tid),
      h("label", {}, "Serial number", serial, h("button", { class: "linkish", type: "button", onclick: () => openScanner((c) => { serial.value = c; }) }, "Scan serial")),
      h("label", {}, "Category", cat, catList), h("label", {}, "On a truck, show under", kind),
      h("label", { class: "full" }, "Manual", manSel, manHint),
      home ? h("label", { class: "full" }, "Where does it live?", home) : null,
      isAdmin() ? h("label", {}, "Purchase cost (CAD $)", costIn) : null, isAdmin() ? h("label", {}, "Current value (CAD $)", valueIn) : null,
      isAdmin() ? h("label", { class: "full" }, "Bought on", bought) : null,
      h("label", { class: "full" }, "Notes", notes)),
    t ? h("p", { class: "note", text: "To move it, use Move / assign. To retire it or mark it missing, use Retire / mark missing." }) : null,
    err, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, t ? "Cancel" : "Done"), save), tpFile]);
  setTimeout(() => name.focus(), 60);
}
function downloadToolLoans() {
  const rows = [["Signed out", "Tool", "Tool ID", "Serial", "Signed out to", "Crew", "Job / PO", "Reason", "Return by", "Returned", "Condition", "Return note", "Recorded by"]];
  S.toolLoans.slice().sort((a, b) => a.at - b.at).forEach((l) => rows.push([new Date(l.at).toLocaleString("en-CA"), l.toolName, l.toolCode, l.serial, l.name, l.crewName, [l.po, l.jobName].filter(Boolean).join(" · "), l.reason,
    l.dueAt ? new Date(l.dueAt).toISOString().slice(0, 10) : "", l.returnedAt ? new Date(l.returnedAt).toLocaleString("en-CA") : "Still out", l.condition || "", l.returnNote || "", l.createdByName]));
  shareFile(`tool-sign-outs-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows), "text/csv");
}

/* ================================================================
   How-to guide. Topics are shown by role: "all", "staff" (staff and
   admin), "admin". Each step is a short plain sentence.
   ================================================================ */
const HELP = [
  { id: "start", title: "Getting started", who: "all", steps: [
    "Install: open the ProCore Toolkit link in Safari, tap Share, then Add to Home Screen. Open it from the new icon.",
    "Sign in with the username and password your admin gave you. Tick Remember me so you stay signed in.",
    "The first time you sign in you'll be asked to read and accept the End User License Agreement.",
    "Change your password: tap your initials (top right) › Change password.",
    "The bottom bar has your sections. What you see depends on your role (Admin, Restocker, or Foreman). Home is your main screen with all your tools.",
    "The app works without signal. Changes save on the phone and sync when you're back online.",
  ] },
  { id: "home", title: "The Home screen", who: "all", steps: [
    "ProCore Toolkit opens on Home, your main screen. Tap the house button at the top left of any screen to get back to it.",
    "Needs attention lists anything waiting for you, like items to reorder, trucks due for service or tools signed out to you. Tap one to go straight there.",
    "Sections lists the parts of the Toolkit. Tap Stockroom to open the stockroom, which works just as it always has.",
    "Sections marked Coming soon are being built next.",
  ] },
  { id: "computer", title: "Using ProCore Toolkit on a computer (Windows or Mac)", who: "all", steps: [
    "Windows: open the ProCore Toolkit link in Microsoft Edge or Google Chrome. Click the install icon at the right end of the address bar (a screen with a down arrow), or the ⋯ menu › Apps › Install ProCore Toolkit.",
    "Mac: in Safari, choose File › Add to Dock. In Chrome or Edge, use the install icon in the address bar.",
    "Or tap your initials › Install ProCore Toolkit on this device, if your browser offers it.",
    "ProCore Toolkit then opens in its own window with the ProCore icon in your Start menu, taskbar or Dock, and updates itself like the phone app.",
    "On a computer the sections are in the sidebar on the left. Press / to jump to search and Esc to close a window.",
    "Scanning uses the computer's webcam if it has one. Sign-in, data and reports are the same as on your phone.",
  ] },
  { id: "checkout", title: "Taking materials (checkout)", who: "all", steps: [
    "Go to Items. Tap Take on an item (or open it), pick how many, then Add to checkout. Repeat for everything you need.",
    "Go to Checkout. Check the list, choose the crew and the job / PO, and the truck it's going on.",
    "Sign in the box, then tap Sign & check out. Stock goes down and the materials go onto your truck.",
    "Your signed checkouts are under History.",
  ] },
  { id: "scan", title: "Scanning barcodes", who: "all", steps: [
    "Tap Scan at the top and point the camera at a barcode.",
    "If the item is in Stockroom it opens. Staff scanning a new barcode get the product looked up online to fill in the name.",
    "The first time, allow camera access when your phone asks.",
  ] },
  { id: "trucks", title: "Your truck", who: "all", steps: [
    "Trucks shows the truck assigned to you, on three pages: Tools, Hand tools and Consumables. Swipe or tap the tabs.",
    "Short means the truck has less than it should; Missing means a tool isn't there.",
    "On Consumables, tap − to record material you used.",
    "Tap the 🔧 Service button to see service due and update the truck's odometer (km).",
  ] },
  { id: "tools", title: "Tools: sign out, return, report damage", who: "all", steps: [
    "Tool manual: tap any tool, then Tool manual to read the manufacturer's operator's manual (how to use it, safety, maintenance). Once you've opened a manual it also works without signal.",
    "Tools lists every tool and where it is: the shop, a truck, or a person. Signed-out tools show who has them and for which job.",
    "To sign out a shop tool: tap it, choose the job number, give a reason, optionally a return-by date, then Sign out.",
    "To return it: tap it › Return tool › Good or Needs repair.",
    "If a tool on your truck or in your kit is broken: tap it › Report damage, say what's wrong and add a photo. The stockroom will deal with it.",
    "Use the Mine filter to see everything you're responsible for.",
  ] },
  { id: "safety", title: "Safety: PPE and SDS", who: "all", steps: [
    "Tap the shield button at the top for Safety.",
    "My PPE record shows the protective equipment you've been given and when.",
    "Stockroom staff: Safety lists items that look like they need a sheet. Tap one to pick a sheet, paste a web link to the manufacturer's SDS, or mark Not needed.",
    "Safety Data Sheets (SDS): open Safety (shield button, or Safety Data Sheets on the main screen) and search by product. Each sheet shows the main hazards, what to wear and first aid, and Open full sheet shows the complete SDS.",
    "An item with a sheet shows Safety Data Sheet when you open it.",
    "Sheets are saved on your phone so they open without signal. If Safety says some aren't saved, tap Save all sheets on this device.",
    "Emergency: 911. Poison Centre: 1-844-764-7669 (tap to call from any sheet).",
  ] },
  { id: "joblist", title: "Job List (admin)", who: "admin", steps: [
    "Admin Tools › Job List. Each job is keyed by its job number, with customer, address, type of job, value, the date it was sold and, when finished, the date it was completed.",
    "At the top: days of work booked (open job value ÷ $ per day, $4,000 by default; change it with the $ per day button), open jobs, total value and average job.",
    "The graph shows the open backlog day by day for 30 days, 90 days or a year, in days or dollars, and whether it's increasing or declining. Tap or hover the graph to read any day.",
    "Open work by type tallies the number of jobs, value and days for each type of job.",
    "Import takes a spreadsheet saved as CSV with a Job number column plus any of Customer, Address, Type, Value, Date sold, Completed, Status, Notes. Jobs are matched by job number, so importing again updates them.",
    "Open jobs are also added to Jobs / POs so crews can pick them at checkout and on change orders.",
  ] },
  { id: "onsite", title: "Onsite Tools: change orders", who: "all", steps: [
    "Found something on site that changes the job? Main screen › Onsite Tools › Request change order.",
    "Choose the job (or type the job number), describe the problem, say whether the homeowner is aware, and what you think needs to be done.",
    "Add photos (up to 8) and measurements (what and how big, e.g. Crack length · 2.4 m), then Send request. The office sees it right away.",
    "Your requests stay in Onsite Tools with their status (New, In review, Approved, Declined) and the office's note.",
    "Admins: a new request pops up as Action required. Open it, look at the photos, then Approve or Decline with a note for the foreman.",
  ] },
  { id: "damage", title: "Damage reports and warranty callbacks", who: "all", steps: [
    "Damaged something at a job? Main screen › Onsite Tools › Report damage. Take at least one picture, choose the job, write what happened, say whether the client was made aware, and choose who caused it. The date and time are recorded automatically.",
    "The office sees it right away. The damage goes on the profile of whoever was selected: tap your photo or initials (top right) › Damage & warranty to see your tally and cost.",
    "Admins: open the report, and once it's repaired, enter the repair cost and Complete it (you can change who caused it). A cost shared by several people is split evenly.",
    "Admins: Admin Tools › Damage & warranty: + New warranty callback (job, issue, at fault or not, who did the original work), then complete it with the labour hours and cost to fix it.",
    "Admins: the same tab shows this month's cost, cost by month for the last 12 months, totals by person, and a CSV download. Each employee's page shows their damage and warranty cost too.",
  ] },
  { id: "mytruck", title: "My Truck: inventory, tools and maintenance", who: "all", steps: [
    "Main screen › My Truck is everything about your truck, in four tabs: Truck, Inventory, Tools and Maintenance.",
    "Truck: photo, truck code, plate, odometer and how many km until the next oil change. Tap the odometer to update it. Do today's circle check from here.",
    "Inventory: what's on the truck, laid out like the Stockroom. Search, filter by type or Short, and tap − when you use something or + when you add it. Materials you check out to your truck in the Stockroom are added here automatically.",
    "Tools: the power tools and hand tools on your truck. Tap a tool for its details or to report it damaged or missing.",
    "Maintenance: fill in an E1 form (Repair needed, or Maintenance done with date, cost and receipt photo; an oil change resets the oil count), open repairs, service coming up, maintenance done and recent circle checks.",
    "Circle check: before you drive, walk around the truck, enter the odometer, mark each item OK or Defect (say what's wrong), then Sign off. Tick Not safe to drive for a major defect; the office is told right away.",
    "Admins: Admin Tools › Trucks lists the whole fleet. Tap a truck to open the same four tabs; mark repairs Being fixed or Fixed, defects fixed, and logged maintenance reviewed. A crew's truck is assigned to its foreman.",
  ] },
  { id: "schedule", title: "Job Scheduling", who: "all", steps: [
    "Main screen › Job Scheduling shows the week: each day lists every crew and the job it's on. Use ‹ › to change weeks.",
    "On a crew? Your crew's job today (with a Maps link to the address) and what's coming up are at the top.",
    "Admins: tap a crew's day, choose the job from the Job List, and set how many days. It fills that many working days (weekends skipped), using the Job List's estimate to start.",
    "Admins: tap a scheduled day to change the job, address or note, clear that day, or clear the whole job for that crew. Show Saturday adds Saturdays to the board.",
  ] },
  { id: "incidents", title: "Incident and near-miss reports", who: "all", steps: [
    "Someone hurt, a close call, or damage to a house, truck or tool? Main screen › Onsite Tools › Report incident / near miss (also on the shield, top right).",
    "Choose what kind it was, when and where, and describe what happened. For an injury, say who was hurt, the injury and the treatment. Add witnesses and photos if you have them.",
    "The office sees it right away. Your reports stay in Onsite Tools; when the office follows up, you see what's being changed on your main screen.",
    "Admins: a new report pops up as Action required. Add the cause and corrective action, then Close report. Injuries that needed health care or time off are flagged for a WSIB Form 7 (within 3 business days); tick it off once filed.",
    "Admins: Onsite Tools › Incidents shows this year's counts, days since the last injury, and Download incident log (CSV).",
  ] },
  { id: "notices", title: "Updates for you", who: "all", steps: [
    "When the office answers something you sent (time off, a change order, an incident report), it shows under Updates for you at the top of the main screen.",
    "Tap it to see the details, or × to dismiss it. If the app is open when the answer comes in, a short message pops up too.",
  ] },
  { id: "timeoff", title: "Time off and write-ups", who: "all", steps: [
    "Tap your initials (top right), then Book time off. You get 14 vacation days per year; they reset on January 1.",
    "Tap Request time off, tap the day or days on the calendar, write the reason and tap Submit. You can't pick more days than you have left.",
    "Your request shows under Current requests as Pending. Once it's approved or declined it moves to Recent requests. You can cancel a request while it's still pending.",
    "Write-ups (also under your initials) shows your current status at the top (Good standing, Level 1 yellow, Level 2 red or Level 3 deep red) and every write-up you've received.",
    "When you're given a write-up, it opens by itself. Read it to the end, add your comments if you want, and sign. Signing confirms you received it, not that you agree.",
  ] },
  { id: "admintools", title: "Admin Tools (admin)", who: "admin", steps: [
    "Admin Tools on the main screen holds every admin tool, grouped: People, Jobs and checklists, Trucks and site, Stockroom, App. Time-off requests: each pending request shows the dates, reason and how many days the person has left. Tap Approve or Decline (a reason is needed to decline).",
    "Approving takes the days off their 14 for the year and adds them to their Employees record. The list below shows everyone's vacation days for the year.",
    "Write-ups: tap + New write-up and fill in the form: employee, incident date, type of action, level (1, 2 or 3), violations, what happened, the corrective action expected and the consequences. Their previous write-ups are listed for you. Sign it and tap Issue write-up.",
    "The employee must read the whole write-up and sign it (they can add comments) before they can keep using the app. Each write-up shows Signed or Waiting for signature; View full write-up shows both signatures, and Print / Save PDF gives you a paper copy.",
    "A person's status is their highest write-up in the last 12 months. A write-up can be withdrawn but not edited or deleted.",
  ] },
  { id: "leaders", title: "Leaderboards", who: "all", steps: [
    "Open Leaderboards on the main screen. Crews are ranked by labour % for the month: what the crew's hours cost compared with the value of the jobs they completed. Lower is better.",
    "1st place gets a gold crown, 2nd silver and 3rd bronze. Your crew is highlighted. Switch between This month and Last month, or pick any month from the past year under Earlier.",
    "On the first Monday of each month, everyone on last month's top three crews gets a celebration when they open the app.",
    "Admins: standings come from the completed jobs recorded in Employees (job value and hours) and the crews in Crews. Only admins see dollar amounts.",
  ] },
  { id: "alerts", title: "ProCore alerts", who: "all", steps: [
    "When the company posts a new ProCore alert, it opens by itself when you open the app. Read it to the end, tick the box, sign, and tap Sign & continue. You can't use the app until it's signed.",
    "Tap the warning-triangle button at the top (beside the shield) to see every company alert, past and current, and your signed copies.",
    "Admins: tap + New alert there, write it, pick who must sign it, and post. Open an alert to see who has signed, open anyone's signed copy, or download the sign-off.",
  ] },
  { id: "checklist", title: "Checklists", who: "all", steps: [
    "Open Checklists on the main screen. To do now lists the checklists you have today (or this week or month) with their due time. Fill in when needed lists ones you start yourself, like an inspection.",
    "Some checklists pop up as Action required until they're sent. Answers save as you go, so you can leave and come back.",
    "Questions can be ticks, Yes/No, Pass/Fail, text, numbers, choices, photos, a signature, date and time, stars, a job or truck to pick, your location, or instructions to read. Some only appear after a certain answer.",
    "Some checklists show as cards: answer the card, tap Next (one-tap answers move on by themselves), and check everything on the Review card before you send. Tap any answer on Review to change it. Mark the rest OK answers every unanswered Pass/Fail in that section at once.",
    "A flagged answer (like a Fail) may ask you to say what's wrong or add a photo. Some checklists end with a signature.",
    "A checklist not sent by the end of its day, week or month is recorded as Incomplete. Sent after its due time shows as Late. Your recent checklists are at the bottom.",
  ] },
  { id: "prodrep", title: "Production reports (admin)", who: "admin", steps: [
    "Admin Tools › Production reports. Pick a report along the top: Jobs closed, Labour costs, Materials costs, Checklist completion, Crew attendance, Disciplinary, Gas usage, Warranty costs, Hours worked, Banked hours or Upcoming jobs.",
    "Choose the dates (this week, last month, this quarter, year to date, last 12 months or your own dates) and, if you like, one crew. Chart sets whether the chart shows days, weeks or months (Auto picks for you).",
    "The boxes at the top compare the period with the one before it: green means better, red means worse. Highlights point out what stands out. Hover or tap a column in the chart to see its numbers.",
    "Tap a bar in a breakdown (a crew, a person, a type of job) to show only those rows in the table; tap it again or Show all to go back. Tap a column heading to sort. Download saves the table as a spreadsheet; Print / PDF prints the whole report.",
    "Gas usage: crews log fill-ups in My Truck › Maintenance (Log a fill-up). You can add one here, or import a fuel card statement saved as CSV with Date, Litres and Amount columns. The truck is matched by a vehicle/unit column, or by the fuel tag on the employee and their crew's truck.",
    "Banked hours: record hours banked, used as time off or paid out on each employee (Employees › profile › Banked hours), or with + Add banked hours in the report. The balance and its value at current pay are shown.",
    "Labour costs use Jobber's labour cost for completed Job List jobs that have one, and the completed-job records in Employees for everything else (never both for the same job). Hours come from the same places; attendance from the Job Schedule, sick and vacation days and lateness write-ups."]},
  { id: "checkadmin", title: "Checklist builder and results (admin)", who: "admin", steps: [
    "Admin Tools › Checklists is the checklist builder. It lists your current checklists. Tap + New checklist to start blank or from a template, or tap a checklist to edit it. Copy makes a duplicate.",
    "In Settings choose who fills it in (roles, crews or specific people), how often (workdays, every day, certain days, weekly, monthly, one time or when needed), a due time, whether it pops up, a sign-off, and how it's shown: Cards by section (each Section heading starts a new card), One question at a time, or One list. Turn it off to stop it without deleting it. Job types are saved now for later.",
    "Questions are grouped in cards (or sections in a list), like Investigation, Excavation, Wall prep or Site close out. Add a card from the quick names or type your own, then tap + Add field on that card. Use the arrows to reorder cards, or Copy and Delete. A field can be moved to another card from its settings.",
    "Tap + Add field and pick a type. Tap a field to change it: required, help text, flag rules (alert the office, require a note or photo when flagged), and Show this question only if an earlier answer matches. Use the arrows to reorder. Preview shows it exactly as the crew will see it.",
    "Admin Tools › Checklist results shows flagged answers to review, who's done what's open now, completion, late and flags by person for 7, 30 or 90 days, the most flagged questions, and recent checklists. Open one to see every answer, mark it reviewed, print a PDF, or download a CSV.",
    "Flagged answers set to alert pop up for admins as Action required.",
  ] },
  { id: "employees", title: "Employees and crews (admin)", who: "admin", steps: [
    "Admin Tools › Employees: add each employee with photo, gender, cell, phone for clients, email, emergency contact, fuel tag ID, insured to drive, hire date, hourly pay and crew. Add everyone with an app account in one tap.",
    "Import adds or updates a whole list at once: an import file, or a spreadsheet saved as CSV with a Name column plus any of Hourly pay, Cell, Email, Fuel tag, Hire date and so on. You see what will change before anything is saved.",
    "Pay can also be set from Admin Tools › App accounts: tap the person, then Set pay. It's saved on their Employees record, which only admins can see.",
    "Adding someone in App accounts makes their Employees record automatically, linked to their sign-in (subcontractors excepted). If an unlinked record with the same name is already there, that one is linked instead. For accounts made before this, use Add from app accounts at the bottom of Employees, or pick the account in the employee's App account field.",
    "Open an employee for their stat sheet: lifetime job value, labour cost %, checklist completion, sick and vacation days, and bonuses.",
    "Rate skills 1 to 5 by tapping the dots. Change the list of job types under Skill types.",
    "Add certifications with expiry dates; expired ones and ones expiring within 30 days are flagged on the main screen.",
    "Under Records, add completed jobs (value and hours), sick or vacation days, and bonuses. The stats update from these.",
    "Crews: create a crew with a name, division, foreman, truck and members. Manage the list of divisions under Divisions.",
    "Only admins can see Employees and Crews.",
  ] },
  { id: "photos", title: "Photos for items and tools", who: "staff", steps: [
    "Items shows how many items have no photo. Tap it (or Tools › Photos needed) to start.",
    "The app shows one item or tool at a time, sorted by shelf. Tap Take photo, snap it, and the next one comes up. Skip any you can't find right now.",
    "Tools can also get a photo from Edit tool. Photos show in the lists and when you open an item or tool.",
  ] },
  { id: "report", title: "Reporting a problem", who: "all", steps: [
    "Something not working? Tap your initials › Report a problem. Say what happened and attach a screenshot if you can.",
    "My reports shows whether it's New, Seen or Fixed.",
  ] },
  { id: "updates", title: "Updates and patch notes", who: "all", steps: [
    "When a new version is out, an orange Update available bar appears. Tap it and follow the update screen, then Restart.",
    "Or tap your initials › Check for updates. Patch notes lists what changed in every version.",
  ] },
  { id: "items", title: "Items and stock counts", who: "staff", steps: [
    "Add item: tap + Add item. Scan or type the barcode, add a photo, supplier, location (bin), unit, cost and reorder level.",
    "Quick count: tap − or + on an item. Every change is logged with your name.",
    "Reorder at: when stock reaches this number the item is flagged Reorder.",
    "Mark PPE items with the PPE tick in the item editor.",
  ] },
  { id: "returns", title: "Returns to the stockroom", who: "staff", steps: [
    "Checkout › Return. Choose where it's coming from: a truck, or a job / the shop.",
    "Set how many of each item came back, who returned it and the crew, then Record return.",
    "Stock goes back up, the truck's count goes down, and reports are net of returns.",
  ] },
  { id: "orders", title: "Ordering and receiving", who: "staff", steps: [
    "Admin (or Manage) › Orders shows everything at or below its reorder level, grouped by supplier.",
    "Adjust amounts, untick what you don't need, then Create order. Share order sends the list by email or text.",
    "When it arrives: open the order › Receive delivery. Enter what arrived and the price paid. Partial deliveries are fine.",
  ] },
  { id: "trucks-staff", title: "Setting up trucks", who: "staff", steps: [
    "Trucks › Add truck: name, plate, and who it's assigned to. Copy loadout copies another truck's list.",
    "On each page set Should have amounts so shortages show. Restock puts what's short into a checkout for that truck.",
    "🔧 Service: add oil changes, inspections and renewals by km and/or days, and record them when done.",
  ] },
  { id: "tools-staff", title: "Managing tools", who: "staff", steps: [
    "Tools › Add tool: name, tool ID, serial, and where it lives (shop, a truck, or a person).",
    "Tap a tool › Move / assign to move it between the shop, trucks and people. Every move is logged.",
    "On a truck's Tools page: + Assign a tracked tool, or Track tools individually to move older truck tools into the register.",
    "Damaged tools are flagged in red. Open one › Fixed / OK, Send to repair, or Retire.",
    "Retire / mark missing records why (worn out, broken, sold, lost, stolen).",
  ] },
  { id: "ppe", title: "Issuing PPE", who: "staff", steps: [
    "Admin (or Manage) › PPE › Choose PPE items once.",
    "Issue PPE: pick the person (or someone without an app account), set quantities, and have them sign.",
    "Tap a person to see what they've had and when. Download record gives a spreadsheet.",
  ] },
  { id: "activity", title: "History and Activity", who: "staff", steps: [
    "History lists signed checkouts and returns. Tap one to see the items and signature.",
    "Activity lists every change with who did it. Use the filters and search to narrow it down.",
  ] },
  { id: "admin-people", title: "People, crews and jobs", who: "admin", steps: [
    "Admin Tools › App accounts › Add person: name, username, starting password, role and crew.",
    "To lock someone out, open them and untick Can sign in. Their history is kept.",
    "Forgotten password: turn off their account and add them again with a new username.",
    "Crews and Jobs / POs are what people choose at checkout.",
  ] },
  { id: "admin-reports", title: "Reports and tool value", who: "admin", steps: [
    "Stockroom › Admin › Reports (also in Admin Tools › Stockroom): pick a month for usage by crew, job, person and item, net of returns. Download spreadsheet or Save as PDF.",
    "Tools › Tool value: what your tools are worth, where that value is, and what's been lost (missing or stolen) or retired.",
    "Enter a tool's purchase cost and current value when adding or editing it.",
  ] },
  { id: "admin-activity", title: "User activity", who: "admin", steps: [
    "Admin Tools › User activity lists everyone with when and where they last used the app.",
    "Tap a person to see their sign-ins (with date, time and location) and everything they've done. Search and filter by action or date.",
    "Admin Tools › Bug reports shows problems people have reported.",
    "Admin Tools › Agreements shows who has accepted the End User License Agreement and when. Export gives you the full record as a spreadsheet.",
  ] },
];
function helpTopicsForMe() { return HELP.filter((t) => t.who === "all" || (t.who === "staff" && isStaff()) || (t.who === "admin" && isAdmin())); }
function openHelp(focusId) {
  const topics = helpTopicsForMe();
  const q = h("input", { type: "search", placeholder: "Search the guide", "aria-label": "Search the guide" });
  const box = el("div", "help-list");
  const draw = () => {
    box.replaceChildren();
    const s = q.value.trim().toLowerCase();
    const list = topics.filter((t) => !s || (t.title + " " + t.steps.join(" ")).toLowerCase().includes(s));
    if (!list.length) box.append(h("p", { class: "note", text: "Nothing matches. Try another word, or Report a problem to ask." }));
    list.forEach((t) => box.append(h("details", { class: "help-topic", open: !!s || t.id === focusId },
      h("summary", { text: t.title }), h("ol", {}, ...t.steps.map((st) => h("li", { text: st }))))));
  };
  q.addEventListener("input", draw); draw();
  openSheet([h("h2", { text: "How to use ProCore Toolkit" }),
    h("p", { class: "note", text: `Showing the guide for ${ROLE_LABEL[S.me.role] || "your role"}.` }), q, box,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => { const scr = currentScreen(); closeSheet(); openReportProblem(scr); } }, "Ask / report a problem"), h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done"))]);
}

/* ================================================================
   Safety hub (shield button, and Safety Data Sheets on Home).
   The SDS library lives in sds/ (library.js + one PDF per product)
   so every sheet opens without signal. Items link to a sheet by name
   match, or staff pick one on the item (Edit item > Safety Data Sheet).
   ================================================================ */
const SDS_BY_ID = Object.fromEntries(SDS_LIBRARY.map((s) => [s.id, s]));
SDS_LIBRARY.forEach((s) => { s.re = new RegExp(s.match, "i"); });
const POISON = { label: "Poison Centre", tel: "1-844-764-7669" };
const MAY_NEED_SDS = /adhesive|caulk|sealant|epoxy|cement|mortar|grout|parging mix|spray foam|\boil\b|grease(?! ?monkey)|fuel|gasoline|solvent|\bpaint\b|primer|coating|waterproof|rub-?r-?wall|stain\b|thinner|cleaner|fluid|batter|glue|silicone|patch|mastic|asphalt|lubric|propane|bleach|acid/i;
function sdsFor(it) {
  if (!it || it.sdsId === "none") return null;
  if (it.sdsId && SDS_BY_ID[it.sdsId]) return SDS_BY_ID[it.sdsId];
  if (it.sdsUrl) return { id: "link:" + it.id, name: it.name, maker: it.supplier || "", files: [{ url: it.sdsUrl }], link: true, hazards: [], ppe: [], signal: "" };
  return SDS_LIBRARY.find((s) => s.re.test(it.name || "")) || null;
}
const sdsItems = (s) => S.items.filter((it) => { const x = sdsFor(it); return x && x.id === s.id; });
const sdsMissing = () => S.items.filter((it) => it.sdsId !== "none" && !sdsFor(it) && MAY_NEED_SDS.test(it.name || ""));
const sdsFileUrl = (f) => f.url || "sds/" + f.file;
function sdsSignalTag(s) {
  if (!s.signal) return null;
  return el("span", "tag " + (s.signal === "Danger" ? "out" : "low"), s.signal);
}
function fmtRev(d) { if (!d) return ""; const t = new Date(d + "T12:00:00"); return isNaN(t) ? d : t.toLocaleDateString("en-CA", { year: "numeric", month: "short", day: "numeric" }); }
function emergencyCard() {
  return h("div", { class: "sds-emerg" },
    h("a", { href: "tel:911", class: "sds-call" }, el("b", null, "911"), el("span", null, "Emergency")),
    h("a", { href: "tel:" + POISON.tel.replace(/-/g, ""), class: "sds-call" }, el("b", null, POISON.tel), el("span", null, POISON.label)));
}
// Every sheet: the library plus any web links staff added on items.
function allSheets() {
  const custom = S.items.filter((it) => it.sdsId !== "none" && !(it.sdsId && SDS_BY_ID[it.sdsId]) && it.sdsUrl).map(sdsFor);
  return SDS_LIBRARY.concat(custom).sort((a, b) => a.name.localeCompare(b.name));
}

function openSafety() {
  const q = h("input", { type: "search", placeholder: "Search products (e.g. epoxy, mortar, foam)", "aria-label": "Search Safety Data Sheets", class: "sds-search" });
  const list = h("div", { class: "rows sds-list" });
  const draw = () => {
    const t = q.value.trim().toLowerCase();
    list.replaceChildren();
    const sheets = allSheets().filter((s) => !t || [s.name, s.maker, ...(s.hazards || []), ...sdsItems(s).map((i) => i.name)].join(" ").toLowerCase().includes(t));
    if (!sheets.length) list.append(h("p", { class: "note", text: "No sheet matches. Try another word, or ask the stockroom." }));
    for (const s of sheets) {
      const used = [...new Set(sdsItems(s).map((i) => i.name))];
      list.append(h("button", { class: "row sds-row", type: "button", onclick: () => openSdsDetail(s) },
        h("div", { class: "sds-row-main" }, el("b", null, s.name),
          el("small", null, [s.maker, used.length ? "For: " + used.join(", ") : ""].filter(Boolean).join(" · "))),
        sdsSignalTag(s), el("span", "chev", "›")));
    }
  };
  q.addEventListener("input", draw); draw();
  const offline = h("p", { class: "note sds-offline" }, "Checking offline copies…");
  const saveBtn = h("button", { class: "secondary", type: "button", onclick: () => saveSheetsOffline(offline, saveBtn) }, "Save all sheets on this device");
  sheetsSavedCount().then((n) => { offline.textContent = n >= SDS_FILES().length ? `All ${n} sheets are saved on this device. They open without signal.` : `${n} of ${SDS_FILES().length} sheets saved on this device. Save them all so they open without signal.`; saveBtn.hidden = n >= SDS_FILES().length; });

  const nodes = [h("h2", { text: "Safety" }), emergencyCard(),
    h("button", { class: "secondary ir-safety-btn", type: "button", onclick: () => { closeSheet(); openIncidentForm(); } }, homeIcon("incident"), "Report an incident or near miss"),
    el("div", "section-title", `Safety Data Sheets (${SDS_LIBRARY.length})`), q, list, offline, saveBtn];
  if (isStaff()) {
    const miss = sdsMissing();
    nodes.push(el("div", "section-title", "SDS coverage"));
    const linked = S.items.filter((it) => sdsFor(it)).length;
    nodes.push(h("p", { class: "note", text: `${linked} stockroom item${linked === 1 ? " has" : "s have"} a sheet. ` + (miss.length ? `${miss.length} item${miss.length === 1 ? " looks like it needs" : "s look like they need"} one:` : "Nothing else looks like it needs one.") }));
    if (miss.length) {
      const r = h("div", { class: "rows" });
      miss.forEach((it) => r.append(h("button", { class: "row sds-row", type: "button", onclick: () => { closeSheet(); openItemForm(it); setTimeout(() => { const s = $("f-sds"); if (s) s.scrollIntoView({ block: "center" }); }, 120); } },
        h("div", { class: "sds-row-main" }, el("b", null, it.name), el("small", null, "Tap to pick a sheet, add a link, or mark Not needed")), el("span", "tag low", "No SDS"), el("span", "chev", "›"))));
      nodes.push(r);
    }
  }
  nodes.push(el("div", "section-title", "PPE"),
    h("div", { class: "btn-row" },
      h("button", { class: "secondary", type: "button", onclick: openMyPPE }, "My PPE record"),
      h("button", { class: "secondary", type: "button", onclick: () => { closeSheet(); openReportProblem("Safety"); } }, "Report a safety problem")),
    h("button", { class: "linkish", type: "button", onclick: () => openHelp("safety") }, "How safety works in the app ›"),
    h("div", { class: "actions" }, h("button", { class: "primary", type: "button", style: "flex:1", onclick: closeSheet }, "Done")));
  openSheet(nodes);
}

function openSdsDetail(s, from) {
  const back = from || openSafety;
  const nodes = [h("button", { class: "linkish sds-back", type: "button", onclick: back }, "‹ Back"),
    h("div", { class: "sds-title" }, h("h2", { text: s.name }), sdsSignalTag(s)),
    h("p", { class: "note", text: [s.maker, s.rev ? "Sheet revised " + fmtRev(s.rev) : ""].filter(Boolean).join(" · ") })];
  const used = sdsItems(s);
  if (s.link) {
    nodes.push(h("p", { text: "The stockroom linked this sheet from the manufacturer's website. It needs signal to open." }));
  } else {
    const sec = (title, arr) => arr && arr.length ? [el("div", "section-title", title), h("ul", { class: "sds-ul" }, ...arr.map((x) => h("li", { text: x })))] : [];
    nodes.push(...sec("Main hazards", s.hazards), ...sec("Wear", s.ppe));
    if (s.aid) {
      nodes.push(el("div", "section-title", "First aid"));
      const dl = h("dl", { class: "kv sds-aid" });
      [["Eyes", s.aid.eyes], ["Skin", s.aid.skin], ["Breathed in", s.aid.inhaled], ["Swallowed", s.aid.swallowed]].forEach(([k, v]) => { if (v) dl.append(h("dt", { text: k }), h("dd", { text: v })); });
      nodes.push(dl);
    }
    if (s.note) nodes.push(h("p", { class: "note", text: s.note }));
  }
  nodes.push(emergencyCard());
  nodes.push(h("div", { class: "sds-open" }, ...s.files.map((f) =>
    h("button", { class: "primary", type: "button", onclick: () => openPdf(sdsFileUrl(f), s.name + (f.label ? " · " + f.label : "")) }, s.files.length > 1 ? "Open full sheet: " + f.label : "Open full sheet"))));
  if (used.length) nodes.push(h("p", { class: "note", text: "Stockroom items: " + [...new Set(used.map((i) => i.name))].join(", ") }));
  if (!s.link) nodes.push(h("p", { class: "note t2", text: `This is a summary. The full sheet is the reference: read it before using the product. Source: ${s.source}.` }));
  openSheet(nodes);
}

// ---- Offline copies: the service worker caches anything fetched from the app, so fetching each sheet saves it.
const SDS_FILES = () => SDS_LIBRARY.flatMap((s) => s.files.map((f) => "sds/" + f.file));
async function sheetsSavedCount() {
  try {
    if (!("caches" in window)) return 0;
    let n = 0;
    for (const f of SDS_FILES()) if (await caches.match(new URL(f, location.href).href, { ignoreSearch: true })) n++;
    return n;
  } catch (e) { return 0; }
}
async function saveSheetsOffline(statusEl, btn) {
  if (!navigator.onLine) { toast("You're offline. Try again when you have signal."); return; }
  btn.disabled = true;
  const files = SDS_FILES(); let done = 0, failed = 0;
  for (const f of files) {
    statusEl.textContent = `Saving sheets… ${done + failed + 1} of ${files.length}`;
    try { const r = await fetch(f, { cache: "no-cache" }); if (!r.ok) throw new Error(r.status); await r.arrayBuffer(); done++; } catch (e) { failed++; }
  }
  // Also keep the viewer itself for offline use.
  try { await fetch(PDFJS_SRC); await fetch(PDFJS_WORKER); } catch (e) {}
  await new Promise((r) => setTimeout(r, 400));
  const n = await sheetsSavedCount();
  const all = n >= files.length;
  statusEl.textContent = all ? `All ${n} sheets are saved on this device. They open without signal.` : `Saved ${n} of ${files.length}. ${failed ? "Some didn't download; try again with better signal." : "Try again in a moment."}`;
  btn.disabled = false; btn.hidden = all;
  if (all) try { localStorage.setItem("sdsSaved", String(APP_VERSION)); } catch (e) {}
}
// Quietly keep the sheets on the device once per version, on Wi-Fi-ish connections.
function autoSaveSheets() {
  try {
    if (localStorage.getItem("sdsSaved") === String(APP_VERSION) || !navigator.onLine) return;
    const c = navigator.connection; if (c && (c.saveData || /2g/.test(c.effectiveType || ""))) return;
    setTimeout(async () => {
      for (const f of SDS_FILES()) { try { await fetch(f); } catch (e) { return; } }
      try { await fetch(PDFJS_SRC); await fetch(PDFJS_WORKER); } catch (e) {}
      localStorage.setItem("sdsSaved", String(APP_VERSION));
    }, 8000);
  } catch (e) {}
}

// ---- In-app PDF viewer (pdf.js). Works offline from the cache and keeps people inside the app.
const PDFJS_SRC = "vendor/pdfjs/pdf.min.js", PDFJS_WORKER = "vendor/pdfjs/pdf.worker.min.js";
let pdfjsReady = null;
function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!pdfjsReady) pdfjsReady = new Promise((res, rej) => {
    const sc = document.createElement("script"); sc.src = PDFJS_SRC;
    sc.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER; res(window.pdfjsLib); };
    sc.onerror = () => { pdfjsReady = null; rej(new Error("viewer")); };
    document.head.append(sc);
  });
  return pdfjsReady;
}
async function openPdf(url, title) {
  const isLocal = !/^https?:/i.test(url) || new URL(url, location.href).origin === location.origin;
  if (!isLocal) { window.open(url, "_blank", "noopener"); return; }
  let zoom = 1, doc = null, renderTok = 0;
  const pages = h("div", { class: "pdf-pages" }, h("p", { class: "pdf-msg", text: "Opening…" }));
  const zl = el("span", "pdf-zoom", "100%");
  const box = h("div", { class: "pdf-viewer", role: "dialog", "aria-label": title },
    h("div", { class: "pdf-bar" },
      h("button", { class: "secondary", type: "button", onclick: () => box.remove() }, "Close"),
      el("b", "pdf-title", title),
      h("div", { class: "pdf-zbtns" },
        h("button", { class: "icon-btn", type: "button", "aria-label": "Zoom out", onclick: () => setZoom(zoom / 1.25) }, "−"), zl,
        h("button", { class: "icon-btn", type: "button", "aria-label": "Zoom in", onclick: () => setZoom(zoom * 1.25) }, "+"))),
    pages);
  document.body.append(box);
  const setZoom = (z) => { zoom = Math.min(3, Math.max(0.6, z)); zl.textContent = Math.round(zoom * 100) + "%"; draw(); };
  async function draw() {
    if (!doc) return;
    const tok = ++renderTok;
    const w = Math.min(pages.clientWidth - 16, 1100) * zoom;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const frag = document.createDocumentFragment(); const jobs = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const c = document.createElement("canvas"); c.className = "pdf-page"; frag.append(c);
      jobs.push(async () => {
        const p = await doc.getPage(i); if (tok !== renderTok) return;
        const vp0 = p.getViewport({ scale: 1 }); const sc = w / vp0.width; const vp = p.getViewport({ scale: sc * dpr });
        c.width = vp.width; c.height = vp.height; c.style.width = Math.round(vp.width / dpr) + "px"; c.style.height = Math.round(vp.height / dpr) + "px";
        await p.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
      });
    }
    pages.replaceChildren(frag);
    for (const j of jobs) { if (tok !== renderTok) return; await j(); }
  }
  try {
    const lib = await loadPdfJs();
    const r = await fetch(url); if (!r.ok) throw new Error("missing");
    doc = await lib.getDocument({ data: new Uint8Array(await r.arrayBuffer()) }).promise;
    await draw();
  } catch (e) {
    pages.replaceChildren(h("div", { class: "pdf-msg" }, h("p", { text: navigator.onLine ? "Couldn't open this sheet here." : "This sheet isn't saved on this device yet. Open it once with signal (or tap Save all sheets in Safety) and it will work offline." }),
      navigator.onLine ? h("a", { class: "secondary btn", href: url, target: "_blank", rel: "noopener" }, "Open in browser") : null));
  }
}

/* ================================================================
   Sign-in records (admin only): sign-ins, app opens and sign-outs with
   date, time, device and location. Location comes from the phone (it
   asks permission) and is turned into a street address with
   OpenStreetMap; only the coordinates are sent for that lookup.
   ================================================================ */
const SESSION_TEXT = { signin: "Signed in", app_open: "Opened the app", signout: "Signed out" };
function getLocation(ms) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    const t = setTimeout(() => resolve(null), ms);
    navigator.geolocation.getCurrentPosition(
      (p) => { clearTimeout(t); resolve({ lat: Math.round(p.coords.latitude * 1e5) / 1e5, lng: Math.round(p.coords.longitude * 1e5) / 1e5, acc: Math.round(p.coords.accuracy || 0) }); },
      (e) => { clearTimeout(t); resolve({ denied: e && e.code === 1 }); },
      { enableHighAccuracy: false, timeout: ms - 500, maximumAge: 5 * 60e3 });
  });
}
async function reverseGeocode(lat, lng) {
  try {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat}&lon=${lng}`, { signal: ctrl.signal, headers: { "Accept-Language": "en-CA" } });
    clearTimeout(t); if (!res.ok) return "";
    const d = await res.json(); const a = d.address || {};
    const street = [a.house_number, a.road].filter(Boolean).join(" ");
    const city = a.city || a.town || a.village || a.municipality || a.county || "";
    const prov = { Ontario: "ON", Quebec: "QC", "Québec": "QC" }[a.state] || a.state || "";
    return [street, city, prov].filter(Boolean).join(", ") || String(d.display_name || "").slice(0, 160);
  } catch (e) { return ""; }
}
const shortDevice = () => { const u = navigator.userAgent; return /iPad/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1) ? "iPad" : /iPhone/.test(u) ? "iPhone" : /Android/.test(u) ? "Android" : /Mac/.test(u) ? "Mac" : /Windows/.test(u) ? "Windows" : "Browser"; };
async function recordSession(type, opts) {
  if (!S.user || !S.me) return;
  const doc = { uid: S.user.uid, userName: S.me.name, role: S.me.role, type, at: Date.now(), serverAt: fb.serverTimestamp(), device: shortDevice(), appVersion: APP_VERSION, online: navigator.onLine !== false };
  if (!(opts && opts.noLocation)) {
    const loc = await getLocation(9000);
    if (loc && loc.lat != null) { Object.assign(doc, loc); if (navigator.onLine !== false) doc.address = await reverseGeocode(loc.lat, loc.lng); }
    else doc.locationNote = loc && loc.denied ? "Location not shared" : "Location unavailable";
  } else doc.locationNote = "Not checked at sign-out";
  const p = fb.setDoc(fb.doc(col("sessions")), doc).catch(() => {});
  if (opts && opts.wait) await Promise.race([p, new Promise((r) => setTimeout(r, 1500))]);
}
let sessionLogged = false;
function logAppOpen() {
  if (sessionLogged) return; sessionLogged = true;
  let just = false; try { just = sessionStorage.getItem("stockroom.justSignedIn") === "1"; sessionStorage.removeItem("stockroom.justSignedIn"); } catch (e) {}
  if (just) { recordSession("signin"); prefs.set("lastOpen", String(Date.now())); return; }
  if (Date.now() - num(prefs.get("lastOpen", 0)) < 30 * 60e3) return; // don't record every few minutes
  prefs.set("lastOpen", String(Date.now()));
  recordSession("app_open");
}
const mapLink = (s) => (s.lat != null ? `https://www.google.com/maps?q=${s.lat},${s.lng}` : null);
const placeText = (s) => s.address || (s.lat != null ? `${s.lat}, ${s.lng}` : s.locationNote || "Location not recorded");

// ---------- Admin › User activity ----------
const ACT_FILTERS = [["all", "All"], ["signin", "Sign-ins"], ["checkout", "Checkouts"], ["return", "Returns"], ["stock", "Stock"], ["tools", "Tools"], ["trucks", "Trucks"], ["ppe", "PPE"], ["orders", "Orders"]];
function actCategory(e) {
  if (e._session) return "signin";
  const t = e.type || "";
  if (t === "checkout") return "checkout"; if (t === "return") return "return"; if (t === "ppe") return "ppe";
  if (t.startsWith("tool_")) return "tools"; if (t.startsWith("truck_")) return "trucks";
  if (t === "order" || t === "order_cancel" || t === "receive") return "orders";
  return "stock";
}
function adminUserActivity(box) {
  const q = h("input", { type: "search", placeholder: "Find a person", value: S.uaQ || "", "aria-label": "Find a person" });
  q.addEventListener("input", (e) => { S.uaQ = e.target.value; draw(); });
  const list = el("div", "rows");
  box.append(h("p", { class: "note", text: "Sign-ins and app opens are recorded with date, time, device and location. Tap a person for everything they've done." }), h("div", { class: "toolbar" }, q), list);
  function draw() {
    list.replaceChildren();
    const s = (S.uaQ || "").trim().toLowerCase();
    const lastBy = new Map(); for (const x of S.sessions) if (!lastBy.has(x.uid)) lastBy.set(x.uid, x);
    const weekAgo = Date.now() - 7 * DAY;
    const people = S.users.filter((u) => !s || (u.name + " " + u.username).toLowerCase().includes(s))
      .sort((a, b) => ((lastBy.get(b.id) || {}).at || 0) - ((lastBy.get(a.id) || {}).at || 0) || (a.name || "").localeCompare(b.name || ""));
    if (!people.length) { list.append(h("p", { class: "note", text: "No one matches.", style: "padding:12px 14px" })); return; }
    for (const u of people) {
      const last = lastBy.get(u.id);
      const n = S.sessions.filter((x) => x.uid === u.id && x.type !== "signout" && x.at >= weekAgo).length;
      list.append(h("button", { class: "row", type: "button", onclick: () => openUserActivity(u.id) },
        h("div", { class: "grow" }, el("div", "t1", u.name + (u.active ? "" : " · off")), el("div", "t2", last ? `${SESSION_TEXT[last.type] || last.type} ${fmtDateTime(last.at)} · ${placeText(last)}` : "No sign-ins recorded yet")),
        h("div", { class: "amt" }, String(n), el("small", null, "last 7 days"))));
    }
  }
  draw();
}
async function openUserActivity(uid) {
  const u = userById(uid) || { name: "Someone", role: "" };
  openSheet([h("h2", { text: u.name }), h("p", { class: "status", text: "Loading activity…" })]);
  let events = [];
  try {
    const [ss, ls] = await Promise.all([
      fb.getDocs(fb.query(col("sessions"), fb.where("uid", "==", uid))),
      fb.getDocs(fb.query(col("log"), fb.where("uid", "==", uid))),
    ]);
    events = ss.docs.map((d) => Object.assign({ id: d.id, _session: true }, d.data())).concat(ls.docs.map((d) => Object.assign({ id: d.id }, d.data())));
  } catch (e) { openSheet([h("h2", { text: u.name }), h("p", { class: "error", text: "Couldn't load activity. " + errText(e) })]); return; }
  events.sort((a, b) => b.at - a.at);
  const st = { f: "all", range: "30", q: "" };
  const crew = S.crews.find((c) => c.id === u.crewId);
  const chips = el("div", "chips wrap"), ranges = el("div", "chips"), list = el("div", "rows"), count = el("p", "note");
  const q = h("input", { type: "search", placeholder: "Search this person's activity (item, job, truck, address…)", "aria-label": "Search activity" });
  q.addEventListener("input", () => { st.q = q.value; draw(); });
  const textOf = (e) => e._session ? `${SESSION_TEXT[e.type] || e.type} ${placeText(e)} ${e.device || ""}` :
    [LOG_TEXT[e.type] || e.type, e.itemName, e.toolName, e.toolCode, e.truckName, e.crewName, e.jobName, e.po, e.personName, e.takenBy, e.returnedBy, e.supplier, e.orderNumber, e.checkoutNumber, e.note, e.task].filter(Boolean).join(" ");
  function draw() {
    const since = st.range === "all" ? 0 : Date.now() - num(st.range) * DAY;
    const s = st.q.trim().toLowerCase();
    chips.replaceChildren(...ACT_FILTERS.map(([k, l]) => { const n = events.filter((e) => e.at >= since && (k === "all" || actCategory(e) === k)).length;
      return h("button", { class: "chip", type: "button", "aria-pressed": String(st.f === k), onclick: () => { st.f = k; draw(); } }, l, el("span", "n", String(n))); }));
    ranges.replaceChildren(...[["1", "Today"], ["7", "7 days"], ["30", "30 days"], ["all", "All time"]].map(([k, l]) =>
      h("button", { class: "chip", type: "button", "aria-pressed": String(st.range === k), onclick: () => { st.range = k; draw(); } }, l)));
    const shown = events.filter((e) => e.at >= since && (st.f === "all" || actCategory(e) === st.f) && (!s || textOf(e).toLowerCase().includes(s)));
    count.textContent = `${shown.length} event${shown.length === 1 ? "" : "s"}`;
    list.replaceChildren(...shown.slice(0, 300).map((e) => {
      if (!e._session) return logRow(e);
      const link = mapLink(e);
      return h("div", { class: "row session-row" }, h("div", { class: "grow" },
        el("div", "t1", `${SESSION_TEXT[e.type] || e.type} · ${e.device || ""}`),
        el("div", "t2", `${new Date(e.at).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}`),
        h("div", { class: "t2 place" }, "📍 ", link ? h("a", { href: link, target: "_blank", rel: "noopener" }, placeText(e)) : placeText(e), e.acc ? ` (±${e.acc} m)` : "")),
        el("span", "tag " + (e.type === "signin" ? "acc" : e.type === "signout" ? "" : "ok"), e.type === "signin" ? "Sign-in" : e.type === "signout" ? "Sign-out" : "Open"));
    }));
    if (!shown.length) list.append(h("p", { class: "note", text: "Nothing in this range.", style: "padding:12px 14px" }));
  }
  const dl = () => {
    const rows = [["Date", "Time", "Action", "Details", "Location", "Latitude", "Longitude", "Device"]];
    events.forEach((e) => { const d = new Date(e.at); rows.push([d.toLocaleDateString("en-CA"), d.toLocaleTimeString("en-CA"), e._session ? SESSION_TEXT[e.type] : LOG_TEXT[e.type] || e.type, e._session ? "" : textOf(e), e._session ? placeText(e) : "", e.lat ?? "", e.lng ?? "", e.device || ""]); });
    shareFile(`activity-${(u.username || u.name || "user").replace(/\W+/g, "-")}-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows), "text/csv");
  };
  openSheet([h("h2", { text: u.name }), h("p", { class: "note", text: `${ROLE_LABEL[u.role] || u.role || ""}${crew ? " · " + crew.name : ""}${u.username ? " · @" + u.username : ""}` }),
    q, ranges, chips, count, list,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: dl }, "Download"), h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done"))]);
  draw();
}

/* ================================================================
   Tool value (admin): purchase cost, current value, and what's been
   lost (missing / stolen) or retired.
   ================================================================ */
const toolWorth = (t) => (t.value != null && t.value !== "" ? num(t.value) : num(t.cost));
const LOSS_REASONS = [["worn", "Worn out", "retired"], ["broken", "Broken beyond repair", "retired"], ["sold", "Sold / given away", "retired"], ["lost", "Lost", "missing"], ["stolen", "Stolen", "missing"]];
function toolValueCard() {
  const live = S.tools.filter((t) => t.status !== "retired" && t.status !== "missing");
  const total = live.reduce((s, t) => s + toolWorth(t), 0), cost = live.reduce((s, t) => s + num(t.cost), 0);
  const yr = new Date().getFullYear(), start = new Date(yr, 0, 1).getTime();
  const lostYr = S.tools.filter((t) => t.status === "missing" && t.loss && t.loss.at >= start);
  const retYr = S.tools.filter((t) => t.status === "retired" && t.loss && t.loss.at >= start);
  const sum = (l) => l.reduce((s, t) => s + num(t.loss && t.loss.value), 0);
  const unpriced = live.filter((t) => !toolWorth(t)).length;
  return h("button", { class: "value-card", type: "button", onclick: openToolValue },
    h("div", { class: "vc-main" }, el("div", "k", "Tool value"), el("div", "v", money(total, 0)), el("div", "t2", `${live.length} tools in use${cost && cost !== total ? " · paid " + money(cost, 0) : ""}${unpriced ? ` · ${unpriced} without a value` : ""}`)),
    h("div", { class: "vc-loss" }, el("div", "k", `Lost in ${yr}`), el("div", "v neg", money(sum(lostYr), 0)), el("div", "t2", `${lostYr.length} missing/stolen · ${money(sum(retYr), 0)} retired`)));
}
function openToolValue() {
  const live = S.tools.filter((t) => t.status !== "retired" && t.status !== "missing");
  const groups = new Map();
  for (const t of live) { const k = homeOf(t) === "shop" ? "Shop" : locationText(t); const g = groups.get(k) || { n: 0, v: 0 }; g.n++; g.v += toolWorth(t); groups.set(k, g); }
  const total = live.reduce((s, t) => s + toolWorth(t), 0);
  const tbl = (head, rows, foot) => h("div", { class: "tablewrap" }, h("table", {}, h("thead", {}, h("tr", {}, ...head.map(([x, n]) => h("th", { class: n ? "n" : null, text: x })))),
    h("tbody", {}, ...rows.map((r) => h("tr", {}, ...r.map(([x, n]) => h("td", { class: n ? "n" : null, text: x })))), foot ? h("tr", { class: "total" }, ...foot.map(([x, n]) => h("td", { class: n ? "n" : null, text: x }))) : null)));
  const where = [...groups.entries()].sort((a, b) => b[1].v - a[1].v).map(([k, g]) => [[k], [String(g.n), 1], [money(g.v, 0), 1]]);
  const losses = S.tools.filter((t) => (t.status === "retired" || t.status === "missing") && t.loss).sort((a, b) => b.loss.at - a.loss.at);
  const years = [...new Set(losses.map((t) => new Date(t.loss.at).getFullYear()))];
  const byYear = years.map((y) => { const l = losses.filter((t) => new Date(t.loss.at).getFullYear() === y); const m = l.filter((t) => t.status === "missing"), r = l.filter((t) => t.status === "retired");
    return [[String(y)], [`${m.length} · ${money(m.reduce((s, t) => s + num(t.loss.value), 0), 0)}`, 1], [`${r.length} · ${money(r.reduce((s, t) => s + num(t.loss.value), 0), 0)}`, 1]]; });
  const reasonLabel = (k) => (LOSS_REASONS.find((x) => x[0] === k) || [, k])[1];
  const lossRows = losses.slice(0, 50).map((t) => [[`${t.name}${t.toolId ? " (" + t.toolId + ")" : ""}`], [reasonLabel(t.loss.reason)], [fmtDate(t.loss.at)], [money(num(t.loss.value), 0), 1]]);
  openSheet([h("h2", { text: "Tool value" }),
    h("div", { class: "tiles" }, h("div", { class: "tile" }, el("div", "k", "Value in use"), el("div", "v", money(total, 0))), h("div", { class: "tile" }, el("div", "k", "Tools in use"), el("div", "v", String(live.length)))),
    el("div", "section-title", "Where the value is"), where.length ? tbl([["Home", 0], ["Tools", 1], ["Value", 1]], where, [["Total"], [String(live.length), 1], [money(total, 0), 1]]) : h("p", { class: "note", text: "No tools yet." }),
    el("div", "section-title", "Losses by year"), byYear.length ? tbl([["Year", 0], ["Missing / stolen", 1], ["Retired", 1]], byYear) : h("p", { class: "note", text: "No tools have been retired or gone missing." }),
    lossRows.length ? el("div", "section-title", "Recent losses") : null, lossRows.length ? tbl([["Tool", 0], ["Why", 0], ["When", 0], ["Value", 1]], lossRows) : null,
    h("p", { class: "note", text: "Value is the current value if set, otherwise the purchase cost. Add or change them in each tool's Edit screen." }),
    h("div", { class: "actions" }, h("button", { class: "primary", type: "button", style: "flex:1", onclick: closeSheet }, "Done"))]);
}
function openRetire(t) {
  let reason = "";
  const err = h("div", { class: "error", hidden: true });
  const opts = h("div", { class: "reason-grid" }, ...LOSS_REASONS.map(([k, l, st]) => h("button", { class: "chip" + (st === "missing" ? " warn" : ""), type: "button", "data-k": k, onclick: () => { reason = k; opts.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.k === k))); } }, l)));
  const val = h("input", { type: "number", inputmode: "decimal", min: "0", step: "0.01", value: toolWorth(t) || "", placeholder: "$" });
  const note = h("input", { maxlength: "300", placeholder: "Optional, e.g. left at 12 Elm St job, police report #" });
  const save = h("button", { class: "danger confirm", type: "button" }, "Save");
  save.onclick = () => {
    if (!reason) { err.textContent = "Choose why."; err.hidden = false; return; }
    const st = LOSS_REASONS.find((x) => x[0] === reason)[2];
    const loss = { reason, note: note.value.trim(), value: isAdmin() ? Math.max(0, num(val.value)) : toolWorth(t), at: Date.now(), by: S.me.name, from: homeOf(t) === "shop" ? "Shop" : locationText(t) };
    const b = fb.writeBatch(db);
    b.update(fb.doc(db, "tools", t.id), { status: st, loss, damaged: null, assign: { type: "none", at: Date.now(), by: S.me.name }, updatedAt: Date.now() });
    addLog(b, toolLog("tool_edit", t, { note: `${st === "missing" ? "Missing" : "Retired"}: ${LOSS_REASONS.find((x) => x[0] === reason)[1]}${loss.note ? " · " + loss.note : ""}` }));
    commit(b, "Couldn't save."); Object.assign(t, { status: st, loss }); closeSheet(); render();
    toast(`${t.name} ${st === "missing" ? "marked missing" : "retired"}`);
  };
  openSheet([h("h2", { text: `Retire or mark missing` }), h("div", { class: "tool-card" }, el("div", "t1", t.name), el("div", "t2 mono", [t.toolId ? "ID " + t.toolId : "", t.serial ? "SN " + t.serial : "", "Now: " + (homeOf(t) === "shop" ? "Shop" : locationText(t))].filter(Boolean).join(" · "))),
    h("div", { class: "field-label", text: "Why?" }), opts,
    h("div", { class: "fields", style: "margin-top:12px" }, isAdmin() ? h("label", {}, "Value lost (CAD $)", val) : null, h("label", { class: isAdmin() ? "" : "full" }, "Note", note)),
    h("p", { class: "note", text: "Lost or stolen tools are listed as Missing. If one turns up, open it and choose Found it." }),
    err, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), save)]);
}

/* ================================================================
   End User License Agreement. Shown full-screen until the signed-in
   person accepts the current version. Each acceptance is stored in
   agreements/{uid}_{version} (never edited or deleted) and admins can
   export them under Admin › Agreements. Change EULA_VERSION whenever
   the text changes so everyone accepts the new version.
   ================================================================ */
const EULA_VERSION = "1.1";
const EULA_DATE = "December 2, 2026";
const EULA = [
  ["", `STOCKROOM END USER LICENSE AGREEMENT (Version ${EULA_VERSION}, effective ${EULA_DATE})`],
  ["", "PLEASE READ THIS AGREEMENT CAREFULLY. BY SELECTING \"I AGREE\" YOU CONFIRM THAT YOU HAVE READ, UNDERSTOOD AND AGREE TO BE BOUND BY THIS AGREEMENT. IF YOU DO NOT AGREE, SELECT \"I DO NOT AGREE\" AND DO NOT USE THE APPLICATION."],
  ["1. Parties and Acceptance", "This End User License Agreement (the \"Agreement\") is a legal agreement between you (\"you\" or the \"User\") and Andre Larocque (the \"Developer\") governing your access to and use of the Stockroom application, including its web, mobile and desktop versions, its software, content, design, data structures and documentation (collectively, the \"Application\"). Your selection of \"I Agree\", or your continued access to or use of the Application, constitutes your acceptance of this Agreement. If you do not agree, you are not permitted to use the Application."],
  ["2. Ownership and Intellectual Property", "The Application was created by Andre Larocque. The Application and all intellectual property rights in and to it, including without limitation all copyright, source code, object code, designs, layouts, workflows, text, graphics, compilations and trade secrets, are and shall remain the exclusive property of Andre Larocque, who reserves all rights not expressly granted to you in this Agreement. The Application is protected by the copyright laws of Canada, including the Copyright Act (R.S.C. 1985, c. C-42), international treaties and other applicable laws. Nothing in this Agreement transfers or assigns to you any ownership interest in the Application. The ProCore name and logo are the property of their respective owner and are used with permission. © 2026 Andre Larocque. All rights reserved."],
  ["3. Limited License", "Subject to your continued compliance with this Agreement, the Developer grants you a limited, personal, non-exclusive, non-transferable, non-sublicensable and revocable license to access and use the Application solely for the internal business purposes of ProCore Foundation Repair Systems (the \"Company\") and solely within the scope of the role and permissions assigned to you. This license terminates automatically upon the end of your engagement with the Company, the deactivation of your account, or any breach of this Agreement."],
  ["4. Restrictions", "You shall not, and shall not permit any other person to: (a) copy, reproduce, modify, translate, adapt or create derivative works of the Application or any part of it; (b) reverse engineer, decompile, disassemble or otherwise attempt to derive the source code, structure, algorithms or underlying ideas of the Application, except to the extent this restriction is expressly prohibited by applicable law; (c) sell, rent, lease, lend, distribute, publish, sublicense or otherwise make the Application available to any third party; (d) share, disclose or allow others to use your username or password; (e) access or attempt to access any data, function or area of the Application that you are not authorized to access, or circumvent any security, permission or access control; (f) use any automated means to access, extract or scrape data from the Application; (g) use the Application for any unlawful, fraudulent or unauthorized purpose; (h) knowingly enter false, misleading or inaccurate information; or (i) remove, alter or obscure any copyright, ownership or confidentiality notice."],
  ["5. Accounts and Security", "Your account is personal to you. You are responsible for maintaining the confidentiality of your login credentials and for all activity that occurs under your account. You must promptly notify your administrator of any actual or suspected unauthorized use of your account or any other breach of security. Access may be suspended or revoked at any time at the discretion of the administrator."],
  ["6. Records and Electronic Signatures", "You agree that signatures, acknowledgements and approvals you provide through the Application, including signatures for material checkouts, personal protective equipment and tool sign-outs, are electronic signatures that have the same legal effect as handwritten signatures, in accordance with the Electronic Commerce Act, 2000 (Ontario), the Act to establish a legal framework for information technology (Quebec) and other applicable laws. You agree that records created through the Application are accurate business records and may be relied upon by the Company."],
  ["7. Collection of Information and Monitoring", "You acknowledge and consent that, for security, accountability and the operation of the Company's business, the Application collects and stores information about your use of it, including: your name, username and role; the date and time you sign in, open and sign out of the Application; the type of device you use; your approximate location at those times, where your device permits; the actions you take, including stock changes, checkouts, returns, orders, tool sign-outs and assignments, damage reports and maintenance records; signatures, photographs and notes you submit; and records of protective equipment issued to you. This information may be reviewed by the Company's administrators and used for inventory management, cost control, safety, security, auditing and the investigation of loss, damage or misuse. Location information is collected only when your device allows it; you may decline location access in your device settings. Information is handled in accordance with applicable Canadian privacy laws, including the Personal Information Protection and Electronic Documents Act (PIPEDA) and, where applicable, the Act respecting the protection of personal information in the private sector (Quebec). Questions about your information may be directed to your administrator."],
  ["8. Confidentiality", "Information made available through the Application, including inventory, pricing, supplier, customer, job, cost and personnel information, is confidential and proprietary. You shall use such information solely for performing your duties for the Company, shall not disclose it to any third party without authorization, and shall protect it with at least the same care you use to protect your own confidential information, and in no event less than reasonable care. These obligations survive the termination of this Agreement."],
  ["9. Third-Party Services", "The Application relies on third-party services, which may include Google Firebase (data storage and sign-in), GitHub Pages (hosting), OpenStreetMap (address lookup) and UPCitemdb (product lookup). Your use of the Application may involve the processing of information by these services under their own terms and privacy policies. The Developer is not responsible for the availability, accuracy or practices of third-party services."],
  ["10. Updates and Availability", "The Developer may update, modify, suspend or discontinue the Application or any feature at any time, with or without notice. Updates may be installed automatically or upon your confirmation. The Developer does not guarantee that the Application will be uninterrupted, timely, secure or error-free, or that any data will be preserved without loss."],
  ["11. Disclaimer of Warranties", "TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, THE APPLICATION IS PROVIDED \"AS IS\" AND \"AS AVAILABLE\", WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, WHETHER EXPRESS, IMPLIED, STATUTORY OR OTHERWISE, INCLUDING ANY IMPLIED WARRANTIES OR CONDITIONS OF MERCHANTABLE QUALITY, FITNESS FOR A PARTICULAR PURPOSE, TITLE, NON-INFRINGEMENT AND ACCURACY. THE APPLICATION IS AN INVENTORY AND RECORD-KEEPING TOOL ONLY AND DOES NOT REPLACE PROPER SAFETY PROCEDURES, TRAINING, SAFETY DATA SHEETS, OR THE JUDGMENT OF QUALIFIED PERSONS."],
  ["12. Limitation of Liability", "TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, IN NO EVENT SHALL THE DEVELOPER BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, EXEMPLARY OR PUNITIVE DAMAGES, OR FOR ANY LOSS OF DATA, PROFITS, REVENUE, GOODWILL OR BUSINESS OPPORTUNITY, ARISING OUT OF OR RELATED TO THIS AGREEMENT OR THE USE OF OR INABILITY TO USE THE APPLICATION, HOWEVER CAUSED AND UNDER ANY THEORY OF LIABILITY, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGES. NOTHING IN THIS AGREEMENT EXCLUDES OR LIMITS ANY LIABILITY THAT CANNOT BE EXCLUDED OR LIMITED UNDER APPLICABLE LAW."],
  ["13. Termination", "This Agreement remains in effect until terminated. Your rights under it terminate automatically, without notice, if you breach any of its terms, if your account is deactivated, or if your engagement with the Company ends. Upon termination you must immediately stop using the Application. Sections 2, 4, 6, 7, 8, 11, 12, 15 and 16 survive termination."],
  ["14. Changes to this Agreement", "The Developer may revise this Agreement from time to time. When a revised version takes effect, you will be asked to review and accept it before continuing to use the Application. If you do not accept a revised version, you must stop using the Application."],
  ["15. Remedies", "You acknowledge that any unauthorized use, copying or disclosure of the Application or confidential information may cause irreparable harm for which monetary damages would be an inadequate remedy, and that the Developer shall be entitled to seek injunctive or other equitable relief, in addition to any other remedies available at law or in equity."],
  ["16. Governing Law", "This Agreement is governed by and shall be construed in accordance with the laws of the Province of Ontario and the federal laws of Canada applicable therein, without regard to conflict-of-law principles. You irrevocably submit to the exclusive jurisdiction of the courts of the Province of Ontario in respect of any dispute arising out of or relating to this Agreement, subject to any mandatory provision of applicable law."],
  ["17. General", "This Agreement constitutes the entire agreement between you and the Developer concerning its subject matter and supersedes any prior understanding regarding the Application. If any provision is held invalid or unenforceable, that provision shall be enforced to the maximum extent permissible and the remaining provisions shall remain in full force and effect. No waiver of any term shall be deemed a further or continuing waiver. You may not assign this Agreement. The headings in this Agreement are for convenience only. This Agreement does not modify any separate employment or contractor agreement between you and the Company. The parties have expressly required that this Agreement be offered in both French and English; the User may choose which version to accept, and both versions are equally authoritative."],
  ["18. Contact", "Questions about this Agreement may be directed to Andre Larocque or to your Stockroom administrator."],
];
const EULA_DATE_FR = "2 décembre 2026";
const EULA_FR = [
  ["", `CONTRAT DE LICENCE D'UTILISATEUR FINAL DE STOCKROOM (version ${EULA_VERSION}, en vigueur le ${EULA_DATE_FR})`],
  ["", "VEUILLEZ LIRE ATTENTIVEMENT LE PRÉSENT CONTRAT. EN SÉLECTIONNANT « J'ACCEPTE », VOUS CONFIRMEZ AVOIR LU ET COMPRIS LE PRÉSENT CONTRAT ET ACCEPTER D'ÊTRE LIÉ PAR CELUI-CI. SI VOUS N'ACCEPTEZ PAS, SÉLECTIONNEZ « JE REFUSE » ET N'UTILISEZ PAS L'APPLICATION."],
  ["1. Parties et acceptation", "Le présent contrat de licence d'utilisateur final (le « Contrat ») est une entente juridique entre vous (« vous » ou l'« Utilisateur ») et Andre Larocque (le « Développeur ») régissant votre accès à l'application Stockroom et votre utilisation de celle-ci, y compris ses versions Web, mobile et de bureau, ses logiciels, son contenu, sa conception, ses structures de données et sa documentation (collectivement, l'« Application »). Le fait de sélectionner « J'accepte », ou de continuer à accéder à l'Application ou à l'utiliser, constitue votre acceptation du présent Contrat. Si vous n'acceptez pas, vous n'êtes pas autorisé à utiliser l'Application."],
  ["2. Propriété et propriété intellectuelle", "L'Application a été créée par Andre Larocque. L'Application et tous les droits de propriété intellectuelle s'y rapportant, notamment l'ensemble des droits d'auteur, le code source, le code objet, les conceptions, les mises en page, les processus, les textes, les éléments graphiques, les compilations et les secrets commerciaux, sont et demeurent la propriété exclusive d'Andre Larocque, qui se réserve tous les droits qui ne vous sont pas expressément accordés par le présent Contrat. L'Application est protégée par les lois du Canada sur le droit d'auteur, notamment la Loi sur le droit d'auteur (L.R.C. 1985, ch. C-42), par les traités internationaux et par les autres lois applicables. Aucune disposition du présent Contrat ne vous transfère ni ne vous cède un quelconque droit de propriété sur l'Application. Le nom et le logo ProCore appartiennent à leur propriétaire respectif et sont utilisés avec sa permission. © 2026 Andre Larocque. Tous droits réservés."],
  ["3. Licence limitée", "Sous réserve de votre respect continu du présent Contrat, le Développeur vous accorde une licence limitée, personnelle, non exclusive, non transférable, ne pouvant faire l'objet d'une sous-licence et révocable, vous permettant d'accéder à l'Application et de l'utiliser uniquement pour les besoins internes de ProCore Foundation Repair Systems (l'« Entreprise ») et uniquement dans les limites du rôle et des autorisations qui vous sont attribués. Cette licence prend fin automatiquement à la fin de votre lien avec l'Entreprise, à la désactivation de votre compte ou en cas de manquement au présent Contrat."],
  ["4. Restrictions", "Vous ne devez pas, et ne devez permettre à personne de : a) copier, reproduire, modifier, traduire ou adapter l'Application ou toute partie de celle-ci, ni créer des œuvres dérivées de celle-ci; b) procéder à l'ingénierie inverse, décompiler, désassembler ou autrement tenter d'obtenir le code source, la structure, les algorithmes ou les idées sous-jacentes de l'Application, sauf dans la mesure où cette restriction est expressément interdite par la loi applicable; c) vendre, louer, prêter, distribuer, publier, concéder en sous-licence ou autrement mettre l'Application à la disposition d'un tiers; d) communiquer ou divulguer votre nom d'utilisateur ou votre mot de passe, ou permettre à d'autres personnes de les utiliser; e) accéder ou tenter d'accéder à des données, fonctions ou zones de l'Application auxquelles vous n'êtes pas autorisé à accéder, ni contourner une mesure de sécurité, d'autorisation ou de contrôle d'accès; f) utiliser un moyen automatisé pour accéder à l'Application ou pour en extraire ou en moissonner des données; g) utiliser l'Application à des fins illégales, frauduleuses ou non autorisées; h) entrer sciemment des renseignements faux, trompeurs ou inexacts; ou i) supprimer, modifier ou masquer un avis de droit d'auteur, de propriété ou de confidentialité."],
  ["5. Comptes et sécurité", "Votre compte vous est personnel. Vous êtes responsable de la confidentialité de vos identifiants de connexion et de toute activité effectuée au moyen de votre compte. Vous devez aviser sans délai votre administrateur de toute utilisation non autorisée, réelle ou soupçonnée, de votre compte ou de toute autre atteinte à la sécurité. L'accès peut être suspendu ou révoqué en tout temps, à la discrétion de l'administrateur."],
  ["6. Registres et signatures électroniques", "Vous convenez que les signatures, attestations et approbations que vous fournissez au moyen de l'Application, y compris les signatures pour les sorties de matériel, l'équipement de protection individuelle et les sorties d'outils, constituent des signatures électroniques ayant le même effet juridique que des signatures manuscrites, conformément à la Loi de 2000 sur le commerce électronique (Ontario), à la Loi concernant le cadre juridique des technologies de l'information (Québec) et aux autres lois applicables. Vous convenez que les registres créés au moyen de l'Application sont des documents commerciaux exacts sur lesquels l'Entreprise peut se fonder."],
  ["7. Collecte de renseignements et surveillance", "Vous reconnaissez et consentez à ce que, à des fins de sécurité, de responsabilisation et d'exploitation des activités de l'Entreprise, l'Application recueille et conserve des renseignements sur votre utilisation de celle-ci, notamment : vos nom, nom d'utilisateur et rôle; la date et l'heure auxquelles vous vous connectez à l'Application, l'ouvrez et vous en déconnectez; le type d'appareil que vous utilisez; votre emplacement approximatif à ces moments, lorsque votre appareil le permet; les actions que vous effectuez, y compris les modifications de stock, les sorties, les retours, les commandes, les sorties et attributions d'outils, les signalements de dommages et les registres d'entretien; les signatures, photographies et notes que vous soumettez; ainsi que les registres de l'équipement de protection qui vous est remis. Ces renseignements peuvent être consultés par les administrateurs de l'Entreprise et utilisés pour la gestion des stocks, le contrôle des coûts, la santé et la sécurité, la sécurité informatique, la vérification et l'enquête sur les pertes, les dommages ou les mauvaises utilisations. Les renseignements de localisation ne sont recueillis que si votre appareil le permet; vous pouvez refuser l'accès à la localisation dans les réglages de votre appareil. Les renseignements sont traités conformément aux lois canadiennes applicables en matière de protection des renseignements personnels, notamment la Loi sur la protection des renseignements personnels et les documents électroniques (LPRPDE) et, le cas échéant, la Loi sur la protection des renseignements personnels dans le secteur privé (Québec). Vos questions concernant vos renseignements peuvent être adressées à votre administrateur."],
  ["8. Confidentialité", "Les renseignements rendus accessibles au moyen de l'Application, y compris les renseignements sur les stocks, les prix, les fournisseurs, les clients, les chantiers, les coûts et le personnel, sont confidentiels et exclusifs. Vous devez utiliser ces renseignements uniquement pour l'exécution de vos fonctions pour l'Entreprise, ne pas les communiquer à un tiers sans autorisation et les protéger avec au moins le même soin que celui que vous accordez à vos propres renseignements confidentiels, et en aucun cas avec moins qu'un soin raisonnable. Ces obligations survivent à la résiliation du présent Contrat."],
  ["9. Services de tiers", "L'Application s'appuie sur des services de tiers, qui peuvent comprendre Google Firebase (stockage des données et connexion), GitHub Pages (hébergement), OpenStreetMap (recherche d'adresses) et UPCitemdb (recherche de produits). Votre utilisation de l'Application peut entraîner le traitement de renseignements par ces services selon leurs propres conditions et politiques de confidentialité. Le Développeur n'est pas responsable de la disponibilité, de l'exactitude ou des pratiques des services de tiers."],
  ["10. Mises à jour et disponibilité", "Le Développeur peut mettre à jour, modifier, suspendre ou abandonner l'Application ou l'une de ses fonctions en tout temps, avec ou sans préavis. Les mises à jour peuvent être installées automatiquement ou après votre confirmation. Le Développeur ne garantit pas que l'Application sera ininterrompue, opportune, sécurisée ou exempte d'erreurs, ni qu'aucune donnée ne sera perdue."],
  ["11. Exclusion de garanties", "DANS TOUTE LA MESURE PERMISE PAR LA LOI APPLICABLE, L'APPLICATION EST FOURNIE « TELLE QUELLE » ET « SELON SA DISPONIBILITÉ », SANS GARANTIE NI CONDITION D'AUCUNE SORTE, EXPRESSE, IMPLICITE, LÉGALE OU AUTRE, Y COMPRIS TOUTE GARANTIE OU CONDITION IMPLICITE DE QUALITÉ MARCHANDE, D'ADAPTATION À UN USAGE PARTICULIER, DE TITRE, D'ABSENCE DE CONTREFAÇON ET D'EXACTITUDE. L'APPLICATION EST UNIQUEMENT UN OUTIL DE GESTION DES STOCKS ET DE TENUE DE REGISTRES ET NE REMPLACE PAS LES PROCÉDURES DE SÉCURITÉ APPROPRIÉES, LA FORMATION, LES FICHES DE DONNÉES DE SÉCURITÉ NI LE JUGEMENT DE PERSONNES QUALIFIÉES."],
  ["12. Limitation de responsabilité", "DANS TOUTE LA MESURE PERMISE PAR LA LOI APPLICABLE, LE DÉVELOPPEUR NE PEUT EN AUCUN CAS ÊTRE TENU RESPONSABLE DES DOMMAGES INDIRECTS, ACCESSOIRES, SPÉCIAUX, CONSÉCUTIFS, EXEMPLAIRES OU PUNITIFS, NI DE TOUTE PERTE DE DONNÉES, DE PROFITS, DE REVENUS, D'ACHALANDAGE OU D'OCCASIONS D'AFFAIRES, DÉCOULANT DU PRÉSENT CONTRAT OU DE L'UTILISATION OU DE L'IMPOSSIBILITÉ D'UTILISER L'APPLICATION, OU S'Y RAPPORTANT, QUELLE QU'EN SOIT LA CAUSE ET QUEL QUE SOIT LE FONDEMENT DE LA RESPONSABILITÉ, MÊME S'IL A ÉTÉ AVISÉ DE LA POSSIBILITÉ DE TELS DOMMAGES. AUCUNE DISPOSITION DU PRÉSENT CONTRAT N'EXCLUT NI NE LIMITE UNE RESPONSABILITÉ QUI NE PEUT ÊTRE EXCLUE OU LIMITÉE EN VERTU DE LA LOI APPLICABLE."],
  ["13. Résiliation", "Le présent Contrat demeure en vigueur jusqu'à sa résiliation. Vos droits aux termes de celui-ci prennent fin automatiquement, sans préavis, si vous manquez à l'une de ses dispositions, si votre compte est désactivé ou si votre lien avec l'Entreprise prend fin. À la résiliation, vous devez cesser immédiatement d'utiliser l'Application. Les articles 2, 4, 6, 7, 8, 11, 12, 15 et 16 survivent à la résiliation."],
  ["14. Modifications du présent Contrat", "Le Développeur peut réviser le présent Contrat à l'occasion. Lorsqu'une version révisée entre en vigueur, il vous sera demandé de la lire et de l'accepter avant de continuer à utiliser l'Application. Si vous n'acceptez pas une version révisée, vous devez cesser d'utiliser l'Application."],
  ["15. Recours", "Vous reconnaissez que toute utilisation, reproduction ou divulgation non autorisée de l'Application ou de renseignements confidentiels peut causer un préjudice irréparable pour lequel des dommages-intérêts ne constitueraient pas une réparation suffisante, et que le Développeur aura le droit de demander une injonction ou toute autre mesure de redressement en equity, en plus de tout autre recours dont il dispose en droit ou en equity."],
  ["16. Droit applicable", "Le présent Contrat est régi par les lois de la province d'Ontario et les lois fédérales du Canada qui s'y appliquent, et doit être interprété conformément à celles-ci, sans égard aux règles de conflits de lois. Vous vous soumettez irrévocablement à la compétence exclusive des tribunaux de la province d'Ontario à l'égard de tout différend découlant du présent Contrat ou s'y rapportant, sous réserve de toute disposition impérative de la loi applicable."],
  ["17. Dispositions générales", "Le présent Contrat constitue l'entente intégrale entre vous et le Développeur quant à son objet et remplace toute entente antérieure relative à l'Application. Si une disposition est jugée invalide ou inapplicable, elle sera appliquée dans toute la mesure permise et les autres dispositions demeureront pleinement en vigueur. Aucune renonciation à une disposition ne constitue une renonciation ultérieure ou continue. Vous ne pouvez pas céder le présent Contrat. Les titres du présent Contrat sont fournis pour des raisons de commodité seulement. Le présent Contrat ne modifie aucune entente distincte d'emploi ou de services conclue entre vous et l'Entreprise. Les parties ont expressément exigé que le présent Contrat soit offert en français et en anglais; l'Utilisateur peut choisir la version qu'il accepte, et les deux versions ont la même valeur."],
  ["18. Coordonnées", "Les questions concernant le présent Contrat peuvent être adressées à Andre Larocque ou à votre administrateur de Stockroom."],
];

const EULA_UI = {
  en: { title: "End User License Agreement", sub: `Version ${EULA_VERSION} · effective ${EULA_DATE} · Stockroom by Andre Larocque`, scroll: "Scroll to the end of the agreement to continue.", tick: "Tick the box to confirm, then select I agree.",
    check: "I have read and agree to the Stockroom End User License Agreement.", agree: "I agree", decline: "I do not agree", saving: "Saving…", thanks: "Thank you. Your agreement has been recorded.", lang: "English" },
  fr: { title: "Contrat de licence d'utilisateur final", sub: `Version ${EULA_VERSION} · en vigueur le ${EULA_DATE_FR} · Stockroom par Andre Larocque`, scroll: "Faites défiler jusqu'à la fin du contrat pour continuer.", tick: "Cochez la case pour confirmer, puis sélectionnez J'accepte.",
    check: "J'ai lu et j'accepte le Contrat de licence d'utilisateur final de Stockroom.", agree: "J'accepte", decline: "Je refuse", saving: "Enregistrement…", thanks: "Merci. Votre acceptation a été enregistrée.", lang: "Français" },
};
const eulaLangDefault = () => (prefs.get("eulaLang", "") || ((navigator.language || "").toLowerCase().startsWith("fr") ? "fr" : "en"));
const eulaSections = (lang) => (lang === "fr" ? EULA_FR : EULA);
const eulaText = (lang = "en") => eulaSections(lang).map(([h2, p]) => (h2 ? h2 + "\n" : "") + p).join("\n\n");
function eulaLangSwitch(lang, onPick) {
  return h("div", { class: "lang-switch", role: "group", "aria-label": "Language / Langue" }, ...["en", "fr"].map((k) =>
    h("button", { class: "chip", type: "button", lang: k, "aria-pressed": String(lang === k), onclick: () => onPick(k) }, EULA_UI[k].lang)));
}
// Read-only view (My account and Admin), with the language switch and a text download.
function openEulaView(lang = eulaLangDefault(), withDownload) {
  openSheet([h("h2", { text: EULA_UI[lang].title }), eulaLangSwitch(lang, (k) => openEulaView(k, withDownload)), eulaBody(lang),
    h("div", { class: "actions" }, withDownload ? h("button", { class: "secondary", type: "button", onclick: () => shareFile(`stockroom-eula-v${EULA_VERSION}-${lang}.txt`, eulaText(lang), "text/plain") }, lang === "fr" ? "Télécharger le texte" : "Download text") : null,
      h("button", { class: "primary", type: "button", style: withDownload ? "" : "flex:1", onclick: closeSheet }, lang === "fr" ? "Fermer" : "Done"))]);
}
async function eulaFingerprint(lang = "en") {
  try { const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(eulaText(lang))); return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join(""); }
  catch (e) { return ""; }
}
const eulaDocId = (uid) => `${uid}_${EULA_VERSION}`;
const eulaLocalKey = (uid) => "eula." + uid;
function eulaBody(lang = "en") {
  return h("div", { class: "eula-text", lang }, ...eulaSections(lang).map(([h2, p], i) => i === 0 ? h("h3", { text: p }) : h("section", {}, h2 ? h("h4", { text: h2 }) : null, h("p", { text: p }))));
}
// Show the agreement if this person hasn't accepted the current version.
const EULA_ON = false;   // the user agreement screen is turned off for now; set to true to ask everyone again
async function ensureAgreement() {
  if (!EULA_ON) return;
  if (!S.user || !S.me) return;
  if (prefs.get(eulaLocalKey(S.user.uid), "") === EULA_VERSION) return;
  try {
    const snap = await Promise.race([fb.getDoc(fb.doc(db, "agreements", eulaDocId(S.user.uid))), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 8000))]);
    if (snap.exists()) { prefs.set(eulaLocalKey(S.user.uid), EULA_VERSION); return; }
  } catch (e) { /* offline or slow: ask anyway; the acceptance saves when back online */ }
  showAgreement();
}
function showAgreement() {
  if ($("eula")) return;
  let lang = eulaLangDefault();
  const box = h("div", { id: "eula", class: "eula", role: "dialog", "aria-modal": "true", "aria-labelledby": "eula-title" });
  document.body.append(box);
  const draw = () => {
    const T = EULA_UI[lang];
    const scrollBox = eulaBody(lang);
    const chk = h("input", { type: "checkbox", id: "eula-chk", disabled: true });
    const agree = h("button", { class: "primary", type: "button", disabled: true }, T.agree);
    const hint = h("p", { class: "eula-hint", text: T.scroll });
    chk.addEventListener("change", () => (agree.disabled = !chk.checked));
    const reachedEnd = () => { if (scrollBox.scrollTop + scrollBox.clientHeight >= scrollBox.scrollHeight - 24) { chk.disabled = false; hint.textContent = T.tick; } };
    scrollBox.addEventListener("scroll", reachedEnd, { passive: true });
    agree.onclick = async () => {
      agree.disabled = true; agree.textContent = T.saving;
      const doc = { uid: S.user.uid, userName: S.me.name, username: S.me.username || "", role: S.me.role, version: EULA_VERSION, effective: lang === "fr" ? EULA_DATE_FR : EULA_DATE, language: lang,
        acceptedAt: Date.now(), serverAt: fb.serverTimestamp(), fingerprint: await eulaFingerprint(lang), device: deviceInfo(), appVersion: APP_VERSION, statement: T.check };
      fb.setDoc(fb.doc(db, "agreements", eulaDocId(S.user.uid)), doc).catch((e) => toast("Your agreement didn't save. " + errText(e), 5000));
      prefs.set(eulaLocalKey(S.user.uid), EULA_VERSION);
      box.remove(); toast(T.thanks, 3000);
    };
    const decline = h("button", { class: "secondary", type: "button", onclick: () => { box.remove(); signOutClean(); } }, T.decline);
    box.replaceChildren(h("div", { class: "eula-card", lang },
      h("div", { class: "eula-head" }, h("div", { class: "eula-title-row" }, h("h2", { id: "eula-title", text: T.title }), eulaLangSwitch(lang, (k) => { lang = k; prefs.set("eulaLang", k); draw(); })), el("div", "t2", T.sub)),
      scrollBox,
      h("div", { class: "eula-foot" }, hint, h("label", { class: "check" }, chk, T.check), h("div", { class: "actions" }, decline, agree))));
    requestAnimationFrame(reachedEnd); // short screens may already show the end
  };
  draw();
}

// ---------- Admin › Agreements ----------
async function adminAgreements(box) {
  box.append(h("p", { class: "note", text: `Current agreement: version ${EULA_VERSION}, effective ${EULA_DATE}. Everyone must accept it before using the app. Records can't be edited or deleted.` }));
  const status = h("p", { class: "status", text: "Loading agreements…" }); box.append(status);
  let list = [];
  try { list = (await fb.getDocs(col("agreements"))).docs.map((d) => Object.assign({ id: d.id }, d.data())); }
  catch (e) { status.textContent = "Couldn't load agreements. " + errText(e); return; }
  if (S.view !== "admintools" || S.atTab !== "agreements") return;
  status.remove();
  const current = new Map(list.filter((a) => a.version === EULA_VERSION).map((a) => [a.uid, a]));
  const people = S.users.slice().sort((a, b) => (current.has(a.id) ? 1 : 0) - (current.has(b.id) ? 1 : 0) || (a.name || "").localeCompare(b.name || ""));
  const accepted = people.filter((u) => current.has(u.id)).length;
  box.append(h("div", { class: "tiles" },
    h("div", { class: "tile" }, el("div", "k", "Accepted"), el("div", "v", `${accepted} / ${people.length}`)),
    h("div", { class: "tile" }, el("div", "k", "Waiting"), el("div", "v", String(people.length - accepted)))),
    h("div", { class: "btn-row" },
      h("button", { class: "primary", type: "button", onclick: () => exportAgreements(list) }, "Export acceptances"),
      h("button", { class: "secondary", type: "button", onclick: () => openEulaView("en", true) }, "View agreement (EN / FR)")));
  const rows = el("div", "rows"); rows.style.marginTop = "12px";
  for (const u of people) {
    const a = current.get(u.id);
    rows.append(h("button", { class: "row", type: "button", onclick: () => a && openAgreementRecord(a, u) },
      h("div", { class: "grow" }, el("div", "t1", u.name + (u.active ? "" : " · off")), el("div", "t2", a ? `Accepted ${new Date(a.acceptedAt).toLocaleString()}` : "Hasn't accepted yet (asked next time they open the app)")),
      el("span", "tag " + (a ? "ok" : "low"), a ? `v${a.version} · ${(a.language || "en").toUpperCase()}` : "Waiting")));
  }
  box.append(rows);
  const older = list.filter((a) => a.version !== EULA_VERSION).length;
  if (older) box.append(h("p", { class: "note", text: `${older} acceptance${older === 1 ? "" : "s"} of earlier versions are kept and included in the export.` }));
}
function openAgreementRecord(a, u) {
  openSheet([h("h2", { text: "Agreement record" }),
    h("dl", { class: "kv" }, ...[["Name", a.userName], ["Username", a.username ? "@" + a.username : ""], ["Role", ROLE_LABEL[a.role] || a.role], ["Agreement", `Version ${a.version} (effective ${a.effective || ""})`], ["Language", (a.language || "en") === "fr" ? "Français" : "English"],
      ["Accepted", new Date(a.acceptedAt).toLocaleString(undefined, { dateStyle: "full", timeStyle: "medium" })], ["Statement", a.statement], ["Text fingerprint", a.fingerprint], ["App version", a.appVersion], ["Device", a.device]]
      .filter(([, v]) => v).flatMap(([k, v]) => [h("dt", { text: k }), h("dd", { text: String(v) })])),
    h("div", { class: "actions" }, h("button", { class: "primary", type: "button", style: "flex:1", onclick: closeSheet }, "Done"))]);
}
function exportAgreements(list) {
  const byUid = new Map(S.users.map((u) => [u.id, u]));
  const rows = [["Name", "Username", "Role", "Agreement version", "Language", "Effective date", "Accepted (date)", "Accepted (time)", "Accepted (UTC)", "Statement", "Text fingerprint (SHA-256)", "App version", "Device", "Account active"]];
  list.slice().sort((a, b) => a.acceptedAt - b.acceptedAt).forEach((a) => { const d = new Date(a.acceptedAt); const u = byUid.get(a.uid);
    rows.push([a.userName, a.username, ROLE_LABEL[a.role] || a.role, a.version, (a.language || "en") === "fr" ? "French" : "English", a.effective, d.toLocaleDateString("en-CA"), d.toLocaleTimeString("en-CA"), d.toISOString(), a.statement, a.fingerprint, a.appVersion, a.device, u ? (u.active ? "Yes" : "No") : "Removed"]); });
  S.users.filter((u) => !list.some((a) => a.uid === u.id && a.version === EULA_VERSION)).forEach((u) => rows.push([u.name, u.username, ROLE_LABEL[u.role] || u.role, EULA_VERSION, "", EULA_DATE, "NOT YET ACCEPTED", "", "", "", "", "", "", u.active ? "Yes" : "No"]));
  shareFile(`stockroom-eula-acceptances-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows), "text/csv");
}

/* ================================================================
   Checklists. Admins build any number of checklists (checklists/{id})
   in the builder (Admin Tools › Checklists): who gets it, how often,
   a due time, whether it pops up, a sign-off, and questions of many
   types (checkbox, yes/no, pass/fail, text, number, choices, photo,
   signature, date/time, rating, pick a job/truck/person, location,
   instructions) with required, help text, flags (alert the office,
   note/photo when flagged) and "show only if". jobTypes is stored for
   later (checklists attached to job types).
   Each fill-in is a run: checklistRuns/{checklistId}__{uid}__{period}
   (period = the day, W<monday>, M<yyyy-mm>, O<date>, or od-<time> on
   demand). A scheduled run not submitted by the end of its period is
   Incomplete. The old single daily checklist (checklistConfig/main +
   checklistDays) is converted once, history included.
   ================================================================ */
const dayKey = (d) => { const x = d || new Date(); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };
const keyDate = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d, 12); };
const addDays = (k, n) => { const d = keyDate(k); d.setDate(d.getDate() + n); return dayKey(d); };
const fmtDay = (k, opts) => keyDate(k).toLocaleDateString("en-CA", opts || { weekday: "short", month: "short", day: "numeric" });
const CL_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const CK_TYPES = {
  check: { name: "Checkbox", group: "basic", ic: "☑", desc: "Tick it when it's done" },
  yesno: { name: "Yes / No", group: "basic", ic: "Y/N", desc: "Must answer yes or no" },
  passfail: { name: "Pass / Fail / N/A", group: "basic", ic: "✓✗", desc: "Inspection style" },
  text: { name: "Short text", group: "basic", ic: "Aa", desc: "One line, e.g. a job number" },
  longtext: { name: "Long text", group: "basic", ic: "¶", desc: "Notes or a description" },
  number: { name: "Number", group: "basic", ic: "123", desc: "With a unit, e.g. km or hours" },
  choice: { name: "Single choice", group: "basic", ic: "◉", desc: "Pick one from your list" },
  multi: { name: "Multiple choice", group: "basic", ic: "☰", desc: "Pick any from your list" },
  heading: { name: "Section heading", group: "basic", ic: "H", desc: "A title to group questions" },
  photo: { name: "Photo", group: "adv", ic: "📷", desc: "Take or attach pictures" },
  signature: { name: "Signature", group: "adv", ic: "✍", desc: "Sign with a finger" },
  datetime: { name: "Date / time", group: "adv", ic: "🕒", desc: "A date, a time, or both" },
  rating: { name: "Rating 1–5", group: "adv", ic: "★", desc: "Stars from 1 to 5" },
  pick: { name: "Pick from the app", group: "adv", ic: "⌕", desc: "A job, truck, person, crew or tool" },
  location: { name: "Location", group: "adv", ic: "📍", desc: "Records where the phone is" },
  info: { name: "Instructions", group: "adv", ic: "i", desc: "Text, picture, SDS or manual to read" },
};
const CK_NOQ = ["heading"]; // not a question
const PF_LABELS = { pass: ["Pass", "Fail", "N/A"], done: ["Done", "Issue", "N/A"], ok: ["OK", "Defect", "N/A"] };
const PF_KEYS = ["pass", "fail", "na"];
const PF_CLS = { pass: "done", fail: "issue", na: "na" };
const CK_FREQ = { workdays: "Every workday (Mon–Fri)", daily: "Every day", days: "On certain days", weekly: "Once a week", monthly: "Once a month", once: "One time", ondemand: "When needed (on demand)" };
const CK_DAILY = ["workdays", "daily", "days"];
const CK_LAYOUTS = { sections: ["Cards by section", "One card per section heading, with Next and Back"], single: ["One question at a time", "Each question on its own card; one-tap answers move on by themselves"], list: ["One list", "Everything on one scrolling page"] };
const CK_CARD_NAMES = ["Site set-up", "Investigation", "Excavation", "Wall prep", "Repair", "Backfill", "Site close out", "Photos"];
const CK_PICK = { job: "Job", truck: "Truck", person: "Person", crew: "Crew", tool: "Tool" };
const ckNewId = () => "q" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const ckById = (id) => S.ckDefs.find((c) => c.id === id);
const ckActive = () => S.ckDefs.filter((c) => c.active !== false);

function startChecklistData() {
  listen(col("checklists"), (s) => { S.ckDefs = s.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (a.name || "").localeCompare(b.name || "")); S.ckLoaded = true; ckMaybeMigrate(); if (!["cledit"].includes(S.view)) render(); clMaybePrompt(); });
  const since = addDays(dayKey(), -150);
  listen(isAdmin() ? fb.query(col("checklistRuns"), fb.where("date", ">=", since)) : fb.query(col("checklistRuns"), fb.where("uid", "==", S.user.uid)),
    (s) => { const before = new Set(S.ckRuns.filter(ckNeedsReview).map((r) => r.id));
      S.ckRuns = s.docs.map((d) => Object.assign({ id: d.id }, d.data()));
      const fresh = S.ckRunsLoaded && S.ckRuns.some((r) => ckNeedsReview(r) && !before.has(r.id) && r.uid !== S.user.uid); S.ckRunsLoaded = true;
      clFinalizeOld(); if (!["cledit", "clfill"].includes(S.view)) render(); clMaybePrompt(); ckReviewPrompt(fresh); });
  if (isAdmin()) listen(ref("checklistConfig", "main"), (s) => { S.clConfig = s.exists() ? s.data() : null; ckMaybeMigrate(); });
}

// ---- Schedule: the period a day falls in, and who's expected when.
function ckWindow(c, k) {
  const d = keyDate(k).getDay(), day = { period: k, start: k, end: k };
  switch (c.freq) {
    case "daily": return day;
    case "workdays": return d >= 1 && d <= 5 ? day : null;
    case "days": return (c.days || []).includes(d) ? day : null;
    case "weekly": { const mon = weekOf(k), s = addDays(mon, ((c.weekday == null ? 1 : c.weekday) + 6) % 7); return k >= s ? { period: "W" + mon, start: s, end: addDays(mon, 6) } : null; }
    case "monthly": { const m = k.slice(0, 7), s = m + "-" + String(Math.min(28, c.monthDay || 1)).padStart(2, "0"); const e = dayKey(new Date(+m.slice(0, 4), +m.slice(5, 7), 0)); return k >= s ? { period: "M" + m, start: s, end: e } : null; }
    case "once": { const s = c.onceDate; if (!s) return null; const e = addDays(s, 6); return k >= s && k <= e ? { period: "O" + s, start: s, end: e } : null; }
    default: return null;
  }
}
function ckFor(u, c) { const a = c.audience || {}; return !!u && u.active !== false && c.active !== false && u.role !== "labourer" && u.role !== "sub" && ((a.roles || []).includes(u.role) || (!!u.crewId && (a.crewIds || []).includes(u.crewId)) || (a.uids || []).includes(u.id)); }
function ckExpected(u, c, k) {
  if (!ckFor(u, c) || c.freq === "ondemand") return null;
  if (c.startDate && k < c.startDate) return null;
  if (u.createdAt && k < dayKey(new Date(u.createdAt))) return null;
  return ckWindow(c, k);
}
const ckRunId = (cid, uid, period) => `${cid}__${uid}__${period}`;
const ckRun = (cid, uid, period) => S.ckRuns.find((r) => r.id === ckRunId(cid, uid, period));
function ckStatus(c, uid, w) { const r = ckRun(c.id, uid, w.period); if (r && r.status === "complete") return "complete"; if (w.end >= dayKey()) return r ? "progress" : "todo"; return "incomplete"; }
function ckDueAt(c, w) {
  if (CK_DAILY.includes(c.freq) && c.dueTime) { const [hh, mm] = c.dueTime.split(":").map(Number); const d = keyDate(w.start); d.setHours(hh, mm, 0, 0); return d.getTime(); }
  const e = keyDate(w.end); e.setHours(23, 59, 59, 0); return e.getTime();
}
function ckMine() { if (!S.me) return []; const k = dayKey(); return ckActive().map((c) => { const w = ckExpected(S.me, c, k); return w ? { c, w, st: ckStatus(c, S.user.uid, w), dueAt: ckDueAt(c, w) } : null; }).filter(Boolean); }
const ckNeedsMe = () => ckMine().filter((x) => x.st !== "complete");
const ckOnDemand = () => (S.me ? ckActive().filter((c) => c.freq === "ondemand" && ckFor(S.me, c)) : []);
const ckNeedsReview = (r) => r.status === "complete" && r.alert && !r.reviewedAt;
// Kept for other parts of the app.
const clNeedsMe = () => ckNeedsMe().length > 0;
function clStats(u, days) { return ckStats(u, days); }
function clPeriodDays(n) { const out = []; for (let i = n; i >= 1; i--) out.push(addDays(dayKey(), -i)); return out; }

// A scheduled checklist left unfinished after its period is closed as Incomplete.
function clFinalizeOld() {
  const today = dayKey();
  S.ckRuns.filter((r) => r.uid === S.user.uid && r.status === "draft" && r.end && r.end < today).forEach((r) => fb.updateDoc(ref("checklistRuns", r.id), { status: "incomplete", closedAt: Date.now() }).catch(() => {}));
}
let clMidnight = null;
function clScheduleMidnight() {
  clearTimeout(clMidnight);
  const n = new Date(); const next = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 5);
  clMidnight = setTimeout(() => { clFinalizeOld(); clPromptedAt = 0; render(); clMaybePrompt(); clScheduleMidnight(); }, next - n);
}
// ---- Action required pop-up for checklists set to pop up.
let clPromptedAt = 0;
function clMaybePrompt(force) {
  if (!S.me || $("app").hidden || !S.ckLoaded || !S.ckRunsLoaded) return;
  const need = ckNeedsMe().filter((x) => x.c.force);
  if (!need.length || ["clfill", "cledit"].includes(S.view)) return;
  if (!force && Date.now() - clPromptedAt < 20 * 60e3) return;
  if (alertsPending().length || document.getElementById("palert") || wuPending().length || document.getElementById("pwu")) return;
  if (document.getElementById("celebrate")) { setTimeout(() => clMaybePrompt(force), 3000); return; }
  if (document.getElementById("splash") || document.getElementById("eula") || !$("sheet").hidden || !$("itemSheet").hidden) { setTimeout(() => clMaybePrompt(force), 2500); return; }
  clPromptedAt = Date.now();
  openSheet([h("div", { class: "cl-alert" }, homeIcon("checklist"), h("div", {}, el("div", "cl-alert-k", "Action required"), h("h2", { text: need.length > 1 ? `${need.length} checklists to do` : need[0].c.name }))),
    h("div", { class: "rows" }, ...need.map((x) => h("button", { class: "row cl-hrow", type: "button", onclick: () => { closeSheet(); ckOpenFill(x.c.id); } },
      h("span", { class: "sds-row-main" }, el("b", null, x.c.name), el("small", null, ckDueText(x))), ckTag(x.st, x.dueAt), el("span", "chev", "›")))),
    h("p", { class: "note", text: "A checklist that isn't submitted by the end of its day (or week, or month) is recorded as incomplete." }),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Later"),
      h("button", { class: "primary", type: "button", onclick: () => { closeSheet(); ckOpenFill(need[0].c.id); } }, "Start"))]);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") setTimeout(() => clMaybePrompt(), 2600); });
function ckDueText(x) {
  const r = ckRun(x.c.id, S.user.uid, x.w.period); const n = r ? Object.keys(r.answers || {}).length : 0;
  const due = CK_DAILY.includes(x.c.freq) ? (x.c.dueTime ? "Due by " + fmtTime(x.c.dueTime) : "Today") : `Due by ${fmtDay(x.w.end)}`;
  return [due, x.st === "complete" ? "Done" : n ? `${n} answered` : ""].filter(Boolean).join(" · ");
}
const fmtTime = (t) => { const [h_, m] = t.split(":").map(Number); const d = new Date(); d.setHours(h_, m); return d.toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" }); };
function ckTag(st, dueAt) {
  if (st !== "complete" && st !== "incomplete" && dueAt && Date.now() > dueAt) return el("span", "tag out", "Late");
  return el("span", "tag " + ({ complete: "ok", incomplete: "out", progress: "low", todo: "" }[st] || ""), { complete: "Done", incomplete: "Incomplete", progress: "In progress", todo: "To do" }[st] || st);
}

// ---- My checklists (view: checklist)
function renderChecklist(view) {
  $("viewTitle").textContent = "Checklists";
  view.replaceChildren();
  const mine = ckMine(), od = ckOnDemand();
  if (isAdmin()) view.append(h("div", { class: "btn-row" }, h("button", { class: "secondary", type: "button", onclick: () => { S.atTab = "checklists"; go("admintools"); } }, "Checklist builder"), h("button", { class: "secondary", type: "button", onclick: () => go("checkadmin") }, "Results")));
  view.append(el("div", "section-title", "To do now"));
  if (mine.length) view.append(h("div", { class: "ck-cards" }, ...mine.sort((a, b) => (a.st === "complete") - (b.st === "complete") || a.dueAt - b.dueAt).map((x) => h("button", { class: "ck-card" + (x.st === "complete" ? " done" : ""), type: "button", onclick: () => ckOpenFill(x.c.id) },
    h("span", { class: "ck-card-ic" }, x.st === "complete" ? "✓" : String(ckQuestions(x.c.items).length)),
    h("span", { class: "sds-row-main" }, el("b", null, x.c.name), el("small", null, ckDueText(x))), ckTag(x.st, x.dueAt), el("span", "chev", "›")))));
  else view.append(h("p", { class: "note", text: "Nothing scheduled for you right now." }));
  if (od.length) view.append(el("div", "section-title", "Fill in when needed"), h("div", { class: "ck-cards" }, ...od.map((c) => { const dr = S.ckRuns.find((r) => r.checklistId === c.id && r.uid === S.user.uid && r.status === "draft");
    return h("button", { class: "ck-card", type: "button", onclick: () => ckOpenFill(c.id, dr ? dr.period : null) }, h("span", { class: "ck-card-ic" }, "+"), h("span", { class: "sds-row-main" }, el("b", null, c.name), el("small", null, dr ? "Started, not sent yet" : c.description || `${ckQuestions(c.items).length} questions`)), el("span", "sr-go", dr ? "Continue ›" : "Start ›")); })));
  const hist = S.ckRuns.filter((r) => r.uid === S.user.uid && r.status !== "draft").sort((a, b) => (b.completedAt || b.startedAt || 0) - (a.completedAt || a.startedAt || 0)).slice(0, 20);
  if (hist.length) view.append(el("div", "section-title", "Your recent checklists"), h("div", { class: "rows" }, ...hist.map((r) => ckRunRow(r))));
}
function ckRunRow(r, showWho) {
  return h("button", { class: "row cl-hrow", type: "button", onclick: () => ckOpenRun(r) },
    h("span", { class: "sds-row-main" }, el("b", null, (showWho ? r.userName + " · " : "") + r.name), el("small", null, [ckPeriodText(r), r.completedAt ? "sent " + fmtWhen(r.completedAt) : "", r.flags ? `${r.flags} flagged` : ""].filter(Boolean).join(" · "))),
    r.flags ? el("span", "tag " + (ckNeedsReview(r) ? "out" : "low"), ckNeedsReview(r) ? "Review" : "Flagged") : null,
    el("span", "tag " + (r.status === "complete" ? (r.late ? "low" : "ok") : r.status === "incomplete" ? "out" : "low"), r.status === "complete" ? (r.late ? "Late" : "Done") : r.status === "incomplete" ? "Incomplete" : "In progress"), el("span", "chev", "›"));
}
function ckPeriodText(r) {
  const p = r.period || "";
  if (p.startsWith("W")) return "Week of " + fmtDay(p.slice(1), { month: "short", day: "numeric" });
  if (p.startsWith("M")) return new Date(+p.slice(1, 5), +p.slice(6, 8) - 1, 1).toLocaleDateString("en-CA", { month: "long", year: "numeric" });
  if (p.startsWith("O")) return fmtDay(p.slice(1));
  if (p.startsWith("od-")) return fmtDay(r.date);
  return fmtDay(p);
}

// ---- Answer logic
const ckQuestions = (items) => (items || []).filter((i) => !CK_NOQ.includes(i.type) && !(i.type === "info" && !i.ack));
function ckIsFlag(it, a) {
  if (!a) return false; const v = a.v;
  switch (it.type) {
    case "yesno": return !!it.flagOn && v === it.flagOn;
    case "passfail": return it.flag !== false && v === "fail";
    case "number": return v != null && v !== "" && ((it.min != null && it.min !== "" && num(v) < num(it.min)) || (it.max != null && it.max !== "" && num(v) > num(it.max)));
    case "rating": return !!it.flagBelow && v != null && v <= it.flagBelow;
    case "choice": return (it.flagOptions || []).includes(v);
    case "multi": return (v || []).some((x) => (it.flagOptions || []).includes(x));
    case "check": return !!it.flagUnchecked && a.v === false;
    default: return false;
  }
}
function ckFlaggable(it) { return (it.type === "yesno" && it.flagOn) || it.type === "passfail" && it.flag !== false || (it.type === "number" && ((it.min != null && it.min !== "") || (it.max != null && it.max !== ""))) || (it.type === "rating" && it.flagBelow) || (["choice", "multi"].includes(it.type) && (it.flagOptions || []).length); }
function ckAnswered(it, a) {
  if (!a) return false;
  switch (it.type) {
    case "check": return a.v === true;
    case "photo": return (a.photos || []).length >= Math.max(1, num(it.minPhotos) || 1);
    case "multi": return (a.v || []).length > 0;
    case "info": return a.v === true;
    case "text": case "longtext": return !!String(a.v || "").trim();
    case "pick": return !!(a.v && a.v.id);
    case "location": return !!(a.v && a.v.lat != null);
    default: return a.v != null && a.v !== "";
  }
}
function ckVisible(it, items, answers, depth) {
  if (!it.showIf || !it.showIf.item) return true;
  const src = items.find((x) => x.id === it.showIf.item); if (!src || (depth || 0) > 8) return true;
  if (!ckVisible(src, items, answers, (depth || 0) + 1)) return false;
  const a = answers[src.id]; const want = it.showIf.is;
  if (src.type === "check") return (want === "checked") === !!(a && a.v === true);
  if (!a) return false;
  if (src.type === "multi") return (a.v || []).includes(want);
  return a.v === want;
}
const ckCondSources = ["check", "yesno", "passfail", "choice", "multi"];
function ckCondValues(src) {
  if (!src) return [];
  if (src.type === "check") return [["checked", "is ticked"], ["unchecked", "is not ticked"]];
  if (src.type === "yesno") return [["yes", "is Yes"], ["no", "is No"]];
  if (src.type === "passfail") { const L = PF_LABELS[src.labels || "pass"]; return PF_KEYS.map((k, i) => [k, "is " + L[i]]); }
  return (src.options || []).filter(Boolean).map((o) => [o, (src.type === "multi" ? "includes " : "is ") + o]);
}
function ckAnswerText(it, a) {
  if (!a) return "";
  const v = a.v;
  switch (it.type) {
    case "check": return v === true ? "Ticked" : "Not ticked";
    case "yesno": return v === "yes" ? "Yes" : v === "no" ? "No" : "";
    case "passfail": return v ? PF_LABELS[it.labels || "pass"][PF_KEYS.indexOf(v)] : "";
    case "number": return v == null || v === "" ? "" : `${v}${it.unit ? " " + it.unit : ""}`;
    case "multi": return (v || []).join(", ");
    case "photo": return `${(a.photos || []).length} photo${(a.photos || []).length === 1 ? "" : "s"}`;
    case "signature": return v ? "Signed" : "";
    case "rating": return v ? `${v} of 5` : "";
    case "pick": return v ? v.label : "";
    case "location": return v && v.lat != null ? `${v.lat.toFixed(5)}, ${v.lng.toFixed(5)} (±${Math.round(v.acc || 0)} m)` : "";
    case "info": return v === true ? "Read and understood" : "";
    case "datetime": return v ? (it.mode === "time" ? fmtTime(v) : it.mode === "date" ? fmtDay(v, { weekday: "short", month: "short", day: "numeric", year: "numeric" }) : new Date(v).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })) : "";
    default: return v == null ? "" : String(v);
  }
}

// ---- Filling one in (view: clfill). S.ckFill = { cid, period, preview }
function ckOpenFill(cid, period) {
  const c = ckById(cid); if (!c) return;
  if (!period) { if (c.freq === "ondemand") period = "od-" + Date.now().toString(36); else { const w = ckExpected(S.me, c, dayKey()); if (!w) { toast("This checklist isn't due for you today."); return; } period = w.period; } }
  S.ckFill = { cid, period }; go("clfill");
}
// Preview: walk through it exactly as a crew member would (nothing is saved).
// Stages: "open" (how it reaches them) → "fill" (the real form) → "sent" (what happens after).
function ckPreview(def) { S.ckFill = { preview: JSON.parse(JSON.stringify(def)), back: S.view, stage: "open", d: null, page: null }; go("clfill"); }
function ckPreviewAgain() { const F = S.ckFill; F.d = null; F.run = null; F.stage = "open"; F.page = null; renderCkFill($("view")); window.scrollTo(0, 0); }
function ckPreviewBar(F) {
  return h("div", { class: "ck-pvbar" }, h("span", { class: "ck-pvtxt" }, el("b", null, "Preview"), el("small", null, "You're seeing it as a crew member. Nothing is saved.")),
    F.stage !== "open" ? h("button", { class: "linkish", type: "button", onclick: ckPreviewAgain }, "Start over") : null,
    h("button", { class: "secondary", type: "button", onclick: () => go(F.back || "cledit") }, "‹ Builder"));
}
function ckPreviewOpen(view, c, F) {
  const go2 = () => { F.stage = "fill"; renderCkFill($("view")); window.scrollTo(0, 0); };
  const n = ckQuestions(c.items).length;
  const due = c.freq === "ondemand" ? "Started when needed" : CK_DAILY.includes(c.freq) ? (c.dueTime ? "Due by " + fmtTime(c.dueTime) : "Today") : c.freq === "weekly" ? "Due by Sunday" : c.freq === "monthly" ? "Due by the end of the month" : "Due within 7 days";
  const how = c.freq === "ondemand" ? "They start it themselves from Checklists › Fill in when needed, as often as they need to."
    : c.force ? "It pops up by itself as Action required when they open the app, and keeps coming back until it's sent. It's also listed under Checklists on Home."
    : "It's listed under Checklists on Home with a To do tag. It doesn't pop up by itself.";
  view.append(el("div", "section-title", "1 · How it reaches them"), h("p", { class: "note", text: `${how} ${ckFreqText(c)}${CK_DAILY.includes(c.freq) && c.dueTime ? ", due by " + fmtTime(c.dueTime) : ""}. For: ${ckAudienceText(c)}.`.replace(/\.\./g, ".") }));
  if (c.force && c.freq !== "ondemand") view.append(h("div", { class: "ck-mock" }, el("div", "ck-mock-k", "The pop-up"),
    h("div", { class: "cl-alert" }, homeIcon("checklist"), h("div", {}, el("div", "cl-alert-k", "Action required"), h("h2", { text: c.name || "Untitled checklist" }))),
    h("div", { class: "rows" }, h("button", { class: "row cl-hrow", type: "button", onclick: go2 }, h("span", { class: "sds-row-main" }, el("b", null, c.name || "Untitled checklist"), el("small", null, due)), el("span", "tag", "To do"), el("span", "chev", "›"))),
    h("p", { class: "note", text: "A checklist that isn't submitted by the end of its day (or week, or month) is recorded as incomplete." }),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => toast("Later hides it for 20 minutes, then it comes back.") }, "Later"), h("button", { class: "primary", type: "button", onclick: go2 }, "Start"))));
  view.append(h("div", { class: "ck-mock" }, el("div", "ck-mock-k", "Their Checklists screen"), el("div", "section-title", c.freq === "ondemand" ? "Fill in when needed" : "To do now"),
    h("button", { class: "ck-card", type: "button", onclick: go2 }, h("span", { class: "ck-card-ic" }, c.freq === "ondemand" ? "+" : String(n)), h("span", { class: "sds-row-main" }, el("b", null, c.name || "Untitled checklist"), el("small", null, c.freq === "ondemand" ? c.description || `${n} questions` : due)),
      c.freq === "ondemand" ? el("span", "sr-go", "Start ›") : el("span", "tag", "To do"), el("span", "chev", "›"))));
  view.append(h("button", { class: "primary ck-pvgo", type: "button", onclick: go2 }, "Open it and fill it out ›"));
}
function ckPreviewSent(view, c, F) {
  const r = F.run;
  view.append(h("div", { class: "ck-sent" }, el("div", "ck-sent-ic", "✓"), h("div", {}, el("b", null, "Checklist sent. Thanks!"), el("small", null, "That's what they see when they submit. It's locked after this."))));
  const alerts = (r.flagList || []).filter((f) => f.alert);
  view.append(el("div", "section-title", "2 · What the office gets"));
  if (alerts.length) view.append(h("div", { class: "ck-mock" }, el("div", "ck-mock-k", "Admins get this pop-up"),
    h("div", { class: "cl-alert" }, homeIcon("checklist"), h("div", {}, el("div", "cl-alert-k", "Action required"), h("h2", { text: `Flagged on ${r.name}` }))),
    h("div", { class: "rows" }, ...r.flagList.map((f) => h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, f.label), el("small", null, [f.value, f.note].filter(Boolean).join(" · "))), el("span", "tag out", "Flagged"))))));
  else view.append(h("p", { class: "note", text: r.flags ? `${r.flags} flagged answer${r.flags === 1 ? "" : "s"}. None are set to alert you, so they show in Checklist Results without a pop-up.` : "Nothing was flagged, so there's no pop-up. It shows in Checklist Results." }));
  view.append(h("div", { class: "ck-mock" }, el("div", "ck-mock-k", "Their copy in Checklist Results"), ckRunDoc(r)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: ckPreviewAgain }, "Try it again"), h("button", { class: "primary", type: "button", onclick: () => go(F.back || "cledit") }, "Back to the builder")));
}
let ckSaveTimer = null;
function renderCkFill(view) {
  const F = S.ckFill || {}; const preview = !!F.preview;
  const c = preview ? F.preview : ckById(F.cid);
  view.replaceChildren();
  if (!c) { $("viewTitle").textContent = "Checklist"; view.append(h("p", { class: "note", text: "This checklist isn't available any more." })); return; }
  $("viewTitle").textContent = c.name || "Checklist";
  if (preview) { view.append(ckPreviewBar(F)); if (F.stage === "open") return ckPreviewOpen(view, c, F); if (F.stage === "sent" && F.run) return ckPreviewSent(view, c, F); }
  const runId = preview ? null : ckRunId(c.id, S.user.uid, F.period);
  const saved = preview ? null : S.ckRuns.find((r) => r.id === runId);
  const locked = saved && saved.status !== "draft";
  if (locked) { view.append(ckRunDoc(saved), h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => go("checklist") }, "‹ My checklists"))); return; }
  const w = preview ? null : c.freq === "ondemand" ? { period: F.period, start: dayKey(), end: null } : ckExpected(S.me, c, dayKey());
  if (!preview && c.freq !== "ondemand" && (!w || w.period !== F.period)) { view.append(h("p", { class: "note", text: "That checklist's time has passed." }), h("button", { class: "secondary", type: "button", onclick: () => go("checklist") }, "‹ My checklists")); return; }
  const items = saved && saved.items && saved.items.length && saved.status === "draft" ? c.items : c.items; // drafts follow the current version
  const d = preview ? (F.d = F.d || { answers: {}, notes: "", startedAt: Date.now() }) : saved ? JSON.parse(JSON.stringify({ answers: saved.answers || {}, notes: saved.notes || "", startedAt: saved.startedAt })) : { answers: {}, notes: "", startedAt: Date.now() };
  const top = h("section", { class: "cl-head" }, h("div", {}, el("div", "cl-date", c.name), el("div", "t2", [preview ? fmtDay(dayKey()) : ckPeriodText({ period: F.period, date: dayKey() }), S.me.name].join(" · "))),
    el("span", "tag out", "To do"));
  view.append(top);
  if (c.description) view.append(h("p", { class: "note", text: c.description }));
  const prog = h("div", { class: "cl-prog" }, h("div", { class: "cl-bar" }, el("span")), el("span", "cl-count"));
  const list = h("div", { class: "cl-list" });
  const cards = {};
  const vis = (it) => ckVisible(it, items, d.answers);
  const qs = () => ckQuestions(items).filter(vis);
  const layout = CK_LAYOUTS[c.layout] ? c.layout : "list", paged = layout !== "list";
  const upd = () => { items.forEach((it) => { if (cards[it.id]) cards[it.id].hidden = !vis(it); });
    const Q = qs(), n = Q.filter((it) => ckAnswered(it, d.answers[it.id])).length;
    if (paged) { const P = pagesVis().length; const at = Math.min(F.page, P); prog.querySelector(".cl-bar span").style.width = (P ? 100 * at / P : 100) + "%";
      prog.querySelector(".cl-count").textContent = at >= P ? "Review" : `Step ${at + 1} of ${P}`; }
    else { prog.querySelector(".cl-bar span").style.width = (Q.length ? 100 * n / Q.length : 100) + "%"; prog.querySelector(".cl-count").textContent = `${n} of ${Q.length}`; } };
  const queue = () => { if (preview) return; clearTimeout(ckSaveTimer); ckSaveTimer = setTimeout(() => ckSaveRun(c, w, d, "draft"), 900); };
  const set = (it, patch, rebuild) => { d.answers[it.id] = Object.assign({}, d.answers[it.id], patch); if (rebuild && cards[it.id]) { const nc = ckCard(it); cards[it.id].replaceWith(nc); cards[it.id] = nc; } upd(); queue(); if (rebuild) afterAnswer(it); };
  const qnum = {}; let qn = 0; items.forEach((it) => { if (it.type !== "heading" && it.type !== "info") qnum[it.id] = ++qn; });
  const ckCard = (it) => {
    const a = d.answers[it.id] || {}; const T = it.type;
    if (T === "heading") return h("div", { class: "ck-heading" }, el("h3", null, it.label || ""), it.help ? el("p", "t2", it.help) : null);
    const body = h("div", { class: "ck-body" });
    const chips = (opts, cur, onpick, cls) => h("div", { class: "cl-seg ck-seg" + (opts.length > 3 ? " wrap" : ""), style: opts.length <= 3 ? `grid-template-columns:repeat(${opts.length},1fr)` : null }, ...opts.map(([k, l]) => h("button", { type: "button", class: "cl-opt " + (cls ? cls(k) : ""), "aria-pressed": String(cur === k), onclick: () => onpick(k) }, l)));
    if (T === "check") body.append(h("button", { type: "button", class: "ck-check" + (a.v === true ? " on" : ""), onclick: () => set(it, { v: a.v === true ? false : true }, true) }, el("span", "ck-box", a.v === true ? "✓" : ""), el("span", null, a.v === true ? "Done" : "Tap when done")));
    else if (T === "yesno") body.append(chips([["yes", "Yes"], ["no", "No"]], a.v, (k) => set(it, { v: k }, true), (k) => (it.flagOn === k ? "issue" : "done")));
    else if (T === "passfail") { const L = PF_LABELS[it.labels || "pass"]; body.append(chips(PF_KEYS.map((k, i) => [k, L[i]]), a.v, (k) => set(it, { v: k }, true), (k) => PF_CLS[k])); }
    else if (T === "text" || T === "longtext") { const inp = h(T === "text" ? "input" : "textarea", { type: T === "text" ? "text" : null, rows: T === "longtext" ? "3" : null, maxlength: T === "text" ? "200" : "3000", placeholder: it.placeholder || "" }); inp.value = a.v || ""; inp.addEventListener("input", () => set(it, { v: inp.value })); body.append(inp); }
    else if (T === "number") { const inp = h("input", { type: "number", inputmode: "decimal", step: "any", value: a.v != null ? a.v : "" }); inp.addEventListener("input", () => { d.answers[it.id] = Object.assign({}, d.answers[it.id], { v: inp.value === "" ? null : num(inp.value) }); upd(); queue(); });
      inp.addEventListener("change", () => set(it, {}, true)); body.append(h("div", { class: "ck-num" }, inp, it.unit ? el("span", "ck-unit", it.unit) : null)); }
    else if (T === "choice") body.append(chips((it.options || []).filter(Boolean).map((o) => [o, o]), a.v, (k) => set(it, { v: k }, true), (k) => ((it.flagOptions || []).includes(k) ? "issue" : "done")));
    else if (T === "multi") { const cur = a.v || []; body.append(h("div", { class: "co-aware ck-multi" }, ...(it.options || []).filter(Boolean).map((o) => h("button", { type: "button", class: "chip", "aria-pressed": String(cur.includes(o)), onclick: () => set(it, { v: cur.includes(o) ? cur.filter((x) => x !== o) : cur.concat(o) }, true) }, o)))); }
    else if (T === "rating") body.append(h("div", { class: "ck-stars" }, ...[1, 2, 3, 4, 5].map((n) => h("button", { type: "button", class: "ck-star" + (a.v >= n ? " on" : ""), "aria-label": `${n} of 5`, onclick: () => set(it, { v: n }, true) }, "★"))));
    else if (T === "datetime") { const mode = it.mode || "datetime"; const inp = h("input", { type: mode === "datetime" ? "datetime-local" : mode, value: a.v || "" }); inp.addEventListener("change", () => set(it, { v: inp.value }));
      const now = () => { const n = new Date(), dk = dayKey(n), tm = String(n.getHours()).padStart(2, "0") + ":" + String(n.getMinutes()).padStart(2, "0"); set(it, { v: mode === "date" ? dk : mode === "time" ? tm : dk + "T" + tm }, true); };
      body.append(h("div", { class: "ck-num" }, inp, h("button", { class: "secondary", type: "button", onclick: now }, mode === "date" ? "Today" : "Now"))); }
    else if (T === "pick") { const k = it.pick || "job"; const src = { job: S.jobs.filter((j) => j.active !== false).map((j) => [j.id, j.po ? `${j.po} · ${j.name}` : j.name]), truck: S.trucks.filter((t) => t.active !== false).map((t) => [t.id, t.name + (t.plate ? " · " + t.plate : "")]),
        person: S.users.filter((u) => u.active !== false).map((u) => [u.id, u.name]), crew: S.crews.filter((x) => x.active !== false).map((x) => [x.id, x.name]), tool: S.tools.map((t) => [t.id, [t.toolId || t.code, t.name].filter(Boolean).join(" · ")]) }[k] || [];
      const sel = h("select", {}, h("option", { value: "" }, `Choose a ${CK_PICK[k].toLowerCase()}`), ...src.map(([id, l]) => h("option", { value: id, selected: a.v && a.v.id === id }, l)));
      sel.addEventListener("change", () => { const o = src.find((x) => x[0] === sel.value); set(it, { v: o ? { id: o[0], label: o[1], kind: k } : null }); }); body.append(sel); }
    else if (T === "location") { const out = el("span", "t2", a.v && a.v.lat != null ? ckAnswerText(it, a) : "Not recorded yet");
      body.append(h("div", { class: "ck-num" }, h("button", { class: "secondary", type: "button", onclick: (ev) => { const b = ev.currentTarget; if (!navigator.geolocation) { toast("This device can't share its location."); return; } b.disabled = true; b.textContent = "Finding you…";
        navigator.geolocation.getCurrentPosition((p) => set(it, { v: { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, at: Date.now() } }, true), () => { toast("Couldn't get your location. Allow location for this app and try again."); b.disabled = false; b.textContent = "Record my location"; }, { enableHighAccuracy: true, timeout: 15000 }); } }, a.v && a.v.lat != null ? "Record again" : "Record my location"), out),
        a.v && a.v.lat != null ? h("a", { href: `https://www.google.com/maps?q=${a.v.lat},${a.v.lng}`, target: "_blank", rel: "noopener" }, "Open in Maps") : ""); }
    else if (T === "signature") { if (a.v) body.append(h("div", { class: "ck-sig" }, h("img", { src: a.v, alt: "Signature" }), h("button", { class: "linkish", type: "button", onclick: () => set(it, { v: null }, true) }, "Sign again")));
      else { const pad = signaturePad(); body.append(pad.wrap, h("button", { class: "secondary", type: "button", onclick: () => { if (pad.isEmpty()) { toast("Sign in the box first."); return; } set(it, { v: pad.toDataURL() }, true); } }, "Save signature")); requestAnimationFrame(() => pad.fit()); } }
    else if (T === "photo") body.append(ckPhotoBox(a.photos || [], Math.max(1, num(it.maxPhotos) || 4), (ps) => set(it, { photos: ps, v: ps.length || null }, true)));
    else if (T === "info") { if (it.text) body.append(h("p", { class: "co-text ck-info-text", text: it.text })); if (it.image) body.append(h("img", { class: "ck-info-img", src: it.image, alt: "" }));
      const sds = it.sdsId && SDS_LIBRARY.find((s) => s.id === it.sdsId), man = it.manualId && TOOL_MANUALS.find((m) => m.id === it.manualId);
      if (sds) body.append(h("button", { class: "sds-item-btn", type: "button", onclick: () => openSdsDetail(sds) }, "Safety Data Sheet: " + sds.name));
      if (man) body.append(h("button", { class: "sds-item-btn manual-btn", type: "button", onclick: () => openManual(man) }, "Manual: " + man.title));
      if (it.ack) body.append(h("button", { type: "button", class: "ck-check" + (a.v === true ? " on" : ""), onclick: () => set(it, { v: a.v === true ? null : true }, true) }, el("span", "ck-box", a.v === true ? "✓" : ""), el("span", null, "I've read and understood this"))); }
    // Flag extras
    const flagged = ckIsFlag(it, a);
    if (flagged && (it.noteOnFlag || it.photoOnFlag)) {
      const ex = h("div", { class: "ck-flagbox" }, el("b", null, "Flagged: " + (it.noteOnFlag && it.photoOnFlag ? "say what's wrong and add a photo" : it.noteOnFlag ? "say what's wrong" : "add a photo")));
      if (it.noteOnFlag) { const n = h("textarea", { rows: "2", maxlength: "500", placeholder: "What's wrong?" }); n.value = a.note || ""; n.addEventListener("input", () => { d.answers[it.id] = Object.assign({}, d.answers[it.id], { note: n.value }); queue(); }); ex.append(n); }
      if (it.photoOnFlag) ex.append(ckPhotoBox(a.flagPhotos || [], 3, (ps) => set(it, { flagPhotos: ps }, true)));
      body.append(ex);
    } else if (flagged) body.append(el("div", "ck-flagline", "⚑ Flagged"));
    const num_ = qnum[it.id];
    return h("div", { class: "cl-item ck-item" + (flagged ? " flagged" : "") }, h("div", { class: "cl-q" }, el("span", "cl-n", T === "info" ? "i" : String(num_)), h("span", {}, el("span", null, it.label || CK_TYPES[T].name), (T === "info" ? !it.ack : it.required === false) ? el("span", "ck-opt", " (optional)") : null, it.help ? el("small", "ck-help", it.help) : null)), body);
  };
  // Pages for the card layouts: one per section (split at headings) or one per question.
  const pagesAll = () => { const out = []; let cur = null, head = null;
    items.forEach((it) => {
      if (layout === "single") { if (it.type === "heading") { head = it; return; } out.push({ head, items: [it] }); head = null; return; }
      if (it.type === "heading") { cur = { head: it, items: [] }; out.push(cur); return; }
      if (!cur) { cur = { head: null, items: [] }; out.push(cur); } cur.items.push(it); });
    return out; };
  const pagesVis = () => pagesAll().filter((pg) => pg.items.some(vis));
  // Problems that stop someone moving on (or sending), in order.
  const problem = (list) => {
    const visQ = list.filter((it) => vis(it) && ckQuestions([it]).length);
    const miss = visQ.filter((it) => it.required !== false && !ckAnswered(it, d.answers[it.id]));
    if (miss.length) return { m: miss.length === 1 ? `Answer "${miss[0].label}" first.` : `Answer every required question first (${miss.length} left: ${miss.slice(0, 2).map((i) => i.label).join(", ")}${miss.length > 2 ? "…" : ""}).`, it: miss[0] };
    const ph = visQ.find((it) => it.type === "photo" && ((d.answers[it.id] || {}).photos || []).length && d.answers[it.id].photos.length < (num(it.minPhotos) || 1));
    if (ph) return { m: `"${ph.label}" needs at least ${ph.minPhotos} photos.`, it: ph };
    const noNote = visQ.find((it) => it.noteOnFlag && ckIsFlag(it, d.answers[it.id]) && !String(d.answers[it.id].note || "").trim()); if (noNote) return { m: `Say what's wrong for "${noNote.label}".`, it: noNote };
    const noPh = visQ.find((it) => it.photoOnFlag && ckIsFlag(it, d.answers[it.id]) && !(d.answers[it.id].flagPhotos || []).length); if (noPh) return { m: `Add a photo for "${noPh.label}".`, it: noPh };
    return null;
  };
  // "Mark all OK" for a group with two or more Pass/Fail questions.
  const markAll = (group, redraw) => { const pf = group.filter((it) => it.type === "passfail" && vis(it)); if (pf.length < 2) return null;
    const L = PF_LABELS[pf[0].labels || "pass"];
    return h("button", { class: "secondary ck-markall", type: "button", onclick: () => { let n = 0; pf.forEach((it) => { if (!(d.answers[it.id] || {}).v) { d.answers[it.id] = Object.assign({}, d.answers[it.id], { v: "pass" }); n++; } });
      if (!n) { toast("They're all answered already."); return; } toast(`${n} marked ${L[0]}. Change any that aren't.`); redraw(); upd(); queue(); } }, `✓ Mark the rest ${L[0]}`); };
  const notes = h("textarea", { rows: "3", maxlength: "1000", placeholder: "Anything else to report? (optional)" }); notes.value = d.notes || ""; notes.addEventListener("input", () => { d.notes = notes.value; queue(); });
  let sig = null; const confirmBox = h("input", { type: "checkbox" });
  const signoff = c.signoff ? (() => { sig = signaturePad(); requestAnimationFrame(() => sig.fit()); return h("div", { class: "ck-signoff" }, el("div", "section-title", "Sign-off"), sig.wrap, h("label", { class: "check" }, confirmBox, el("span", null, "I confirm this checklist is accurate."))); })() : null;
  const err = h("div", { class: "error", hidden: "" });
  const stage = h("div", { class: "ck-stage" });
  const showErr = (pr) => { if (paged && pr.it) { const P = pagesVis(); const i = P.findIndex((pg) => pg.items.includes(pr.it)); if (i >= 0 && i !== F.page) { F.page = i; drawPage(); } }
    err.textContent = pr.m; err.hidden = false; (pr.it && cards[pr.it.id] ? cards[pr.it.id] : err).scrollIntoView({ block: "center", behavior: "smooth" }); };
  const sub = h("button", { class: "primary cl-submit", type: "button", onclick: async () => {
    const pr = problem(items); if (pr) return showErr(pr);
    if (c.signoff && (sig.isEmpty() || !confirmBox.checked)) return showErr({ m: "Sign at the bottom and tick the confirmation." });
    ckPrimeSound();
    const qCount = () => { const qs = ckQuestions(items).filter(vis); return { total: qs.length, answered: qs.filter((it) => ckAnswered(it, d.answers[it.id])).length }; };
    if (preview) {
      Object.keys(d.answers).forEach((k) => { const it = items.find((x) => x.id === k); if (!it || !vis(it)) delete d.answers[k]; });
      const flagList = ckQuestions(items).filter((it) => ckIsFlag(it, d.answers[it.id])).map((it) => ({ id: it.id, label: it.label, value: ckAnswerText(it, d.answers[it.id]), note: (d.answers[it.id] || {}).note || "", alert: !!it.alert }));
      F.run = { name: c.name || "Untitled checklist", userName: S.me.name, role: S.me.role, period: dayKey(), date: dayKey(), status: "complete", answers: d.answers, notes: d.notes, items: ckSnap(items), flags: flagList.length, flagList, completedAt: Date.now(), signature: c.signoff ? sig.toDataURL() : null };
      F.stage = "sent"; F.page = 0; renderCkFill($("view")); window.scrollTo(0, 0); showCkDone(Object.assign({ name: c.name || "Untitled checklist", preview: true }, qCount())); return;
    }
    clearTimeout(ckSaveTimer); sub.disabled = true; sub.textContent = "Sending…";
    // Drop answers to questions that ended up hidden.
    Object.keys(d.answers).forEach((k) => { const it = items.find((x) => x.id === k); if (!it || !vis(it)) delete d.answers[k]; });
    const qc = qCount();
    if (await ckSaveRun(c, w, d, "complete", c.signoff ? sig.toDataURL() : null)) { go("checklist"); showCkDone(Object.assign({ name: c.name || "Checklist" }, qc)); }
    else { sub.disabled = false; sub.textContent = "Submit checklist"; }
  } }, "Submit checklist");
  const notesBox = h("label", { class: "cl-notes" }, "Notes", notes);
  // Auto-advance: a card with one tap-to-answer question moves on once it's answered.
  let advT = null;
  function afterAnswer(it) {
    if (!paged) return; const P = pagesVis(), pg = P[F.page]; if (!pg) return;
    const vq = pg.items.filter((x) => vis(x) && ckQuestions([x]).length);
    if (vq.length !== 1 || vq[0] !== it || !["yesno", "passfail", "choice", "rating", "check", "info"].includes(it.type)) return;
    const a = d.answers[it.id]; if (!ckAnswered(it, a)) return;
    if (ckIsFlag(it, a) && (it.noteOnFlag || it.photoOnFlag)) return; // they still need to say what's wrong
    clearTimeout(advT); advT = setTimeout(() => { const pg2 = pagesVis()[F.page]; if (S.view === "clfill" && pg2 && pg2.items.includes(it)) next(); }, 450);
  }
  function next() { const P = pagesVis(); const pr = problem(P[F.page] ? P[F.page].items : []); if (pr) return showErr(pr); F.page = Math.min(F.page + 1, P.length); drawPage(); }
  function back() { F.page = Math.max(0, F.page - 1); drawPage(); }
  function drawPage() {
    clearTimeout(advT);
    const P = pagesVis(); if (F.page > P.length) F.page = P.length;
    Object.keys(cards).forEach((k) => delete cards[k]); err.hidden = true;
    const body = [];
    if (F.page < P.length) {
      const pg = P[F.page];
      const head = pg.head ? h("div", { class: "ck-pagehead" }, el(layout === "single" ? "div" : "h3", layout === "single" ? "ck-kicker" : null, pg.head.label), pg.head.help && layout !== "single" ? el("p", "t2", pg.head.help) : null) : null;
      const list = h("div", { class: "cl-list" }); pg.items.forEach((it) => { cards[it.id] = ckCard(it); list.append(cards[it.id]); });
      body.push(h("div", { class: "ck-page" + (layout === "single" ? " single" : "") }, head, list, markAll(pg.items, drawPage)), err);
      body.push(h("div", { class: "ck-nav" }, h("button", { class: "secondary", type: "button", disabled: F.page === 0 ? "" : null, onclick: back }, "‹ Back"),
        h("button", { class: "primary", type: "button", onclick: next }, F.page === P.length - 1 ? "Review ›" : "Next ›")));
    } else {
      // Review: every answer, flagged ones highlighted; tap one to go back and change it.
      const rows = []; P.forEach((pg, pi) => pg.items.filter((it) => vis(it) && ckQuestions([it]).length).forEach((it) => { const a = d.answers[it.id], fl = ckIsFlag(it, a), ok = ckAnswered(it, a);
        rows.push(h("button", { class: "row cl-hrow ck-rev" + (fl ? " flagged" : ""), type: "button", onclick: () => { F.page = pi; drawPage(); } },
          h("span", { class: "sds-row-main" }, el("b", null, it.label), el("small", ok ? null : "ck-miss", ok ? ckAnswerText(it, a) + (a && a.note ? " · " + a.note : "") : it.required === false ? "Skipped (optional)" : "Not answered")),
          fl ? el("span", "tag out", "Flagged") : null, el("span", "sr-go", "Change"))); }));
      body.push(h("div", { class: "ck-page" }, h("div", { class: "ck-pagehead" }, el("h3", null, "Review and send"), el("p", "t2", "Check your answers. Tap one to change it.")), h("div", { class: "rows ck-revlist" }, ...rows)),
        notesBox, signoff, err, sub, h("div", { class: "ck-nav" }, h("button", { class: "secondary", type: "button", onclick: back }, "‹ Back")));
    }
    stage.replaceChildren(...body.filter(Boolean));
    upd(); if (stage.isConnected) { const y = stage.getBoundingClientRect().top + window.scrollY - 140; if (window.scrollY > y) window.scrollTo(0, Math.max(0, y)); }
  }
  if (paged) {
    if (F.page == null) { const P = pagesVis(); const i = P.findIndex((pg) => problem(pg.items)); F.page = i >= 0 ? i : Object.keys(d.answers).length ? P.length : 0; } // a draft opens where they left off
    view.append(prog, stage); drawPage(); return; }
  // List layout: everything on one page, with "Mark all OK" after each section that has Pass/Fail questions.
  const groups = []; let g = []; items.forEach((it) => { if (it.type === "heading") { if (g.length) groups.push(g); g = []; } g.push(it); }); if (g.length) groups.push(g);
  groups.forEach((grp) => { grp.forEach((it) => { cards[it.id] = ckCard(it); list.append(cards[it.id]); });
    const redraw = () => grp.forEach((it) => { if (cards[it.id]) { const nc = ckCard(it); cards[it.id].replaceWith(nc); cards[it.id] = nc; } });
    const mb = markAll(grp, redraw); if (mb) list.append(mb); });
  view.append(...[prog, list, notesBox, signoff, err, sub].filter(Boolean));
  upd();
}
function ckPhotoBox(photos, max, onChange) {
  const list = photos.slice(); const file = h("input", { type: "file", accept: "image/*", multiple: "", hidden: "" });
  file.addEventListener("change", async () => { const fs = [...(file.files || [])]; file.value = ""; for (const f of fs) { if (list.length >= max) { toast(`Up to ${max} photo${max === 1 ? "" : "s"}.`); break; } try { list.push(await shrinkImage(f, 800)); } catch (e) { toast("Couldn't read a photo."); } } onChange(list); });
  return h("div", { class: "co-photos edit" }, ...list.map((p, i) => h("div", { class: "co-ph" }, h("img", { src: p, alt: "" }), h("button", { type: "button", class: "co-x", "aria-label": "Remove photo", onclick: () => { list.splice(i, 1); onChange(list); } }, "×"))),
    list.length < max ? h("button", { type: "button", class: "co-add", onclick: () => file.click() }, h("span", { text: "+" }), el("small", null, list.length ? "Add more" : "Add photo")) : null, file);
}
// Items as saved with a run: without the big instruction pictures.
const ckSnap = (items) => (items || []).map((i) => { const o = Object.assign({}, i); delete o.image; return o; });
// ---- Checklist done: card with drawn check, confetti rain, ding, streak (v60)
let ckAudio = null;
// Call from the tap itself: phones only allow sound that starts from a tap.
function ckPrimeSound() { try { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; if (!ckAudio) ckAudio = new AC(); if (ckAudio.state === "suspended") ckAudio.resume(); } catch (e) {} }
function ckDing() {
  try { const a = ckAudio; if (!a) return; const t = a.currentTime + 0.02;
    const out = a.createGain(); out.gain.value = 0.22; out.connect(a.destination);
    [[1318.5, 0], [1975.5, 0.11]].forEach(([f, d]) => {   // E6 then B6: a short, bright "ding-ding"
      [1, 2].forEach((m, k) => { const o = a.createOscillator(), g = a.createGain(); o.type = "sine"; o.frequency.value = f * m;
        g.gain.setValueAtTime(0, t + d); g.gain.linearRampToValueAtTime(k ? 0.12 : 0.9, t + d + 0.008); g.gain.exponentialRampToValueAtTime(0.0008, t + d + (k ? 0.25 : 0.7));
        o.connect(g); g.connect(out); o.start(t + d); o.stop(t + d + 0.75); }); });
  } catch (e) {}
}
// Workdays in a row (ending today) with at least one checklist sent. Weekends only count if something was sent.
function ckDayStreak(uid) {
  const days = new Set(S.ckRuns.filter((r) => r.uid === uid && r.status === "complete" && r.completedAt).map((r) => dayKey(new Date(r.completedAt))));
  days.add(dayKey());
  let n = 0, k = dayKey();
  for (let i = 0; i < 400; i++) { if (days.has(k)) n++; else if (!isWeekend(k)) break; k = addDays(k, -1); }
  return n;
}
function rainConfetti(canvas) {
  const ctx = canvas.getContext("2d"); let W, H, raf; const t0 = performance.now();
  const resize = () => { const d = Math.min(window.devicePixelRatio || 1, 2); W = canvas.width = innerWidth * d; H = canvas.height = innerHeight * d; };
  resize(); window.addEventListener("resize", resize);
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const colors = ["#1fb24a", "#f7941e", "#257de0", "#ec4647", "#f2c200", "#6a4ce2", "#00b894", "#ee7fac"];
  const parts = [];
  const add = (n, spread) => { for (let i = 0; i < n; i++) parts.push({ x: Math.random() * W, y: -Math.random() * H * spread - 20, vx: (Math.random() - .5) * W / 500, vy: H / 260 + Math.random() * H / 220,
    w: 7 + Math.random() * 7, h: 10 + Math.random() * 9, r: Math.random() * 6, vr: (Math.random() - .5) * .25, sw: Math.random() * 6, c: colors[(Math.random() * colors.length) | 0] }); };
  add(reduce ? 40 : 170, 0.9);
  const step = (t) => {
    ctx.clearRect(0, 0, W, H); const age = t - t0;
    for (const p of parts) { p.sw += 0.07; p.x += p.vx + Math.sin(p.sw) * 0.9; p.y += p.vy; p.r += p.vr; if (p.y > H + 30) p.dead = true;
      ctx.save(); ctx.globalAlpha = age > 3800 ? Math.max(0, 1 - (age - 3800) / 900) : 1; ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.scale(1, Math.cos(p.sw)); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore(); }
    if (age < 4700 && parts.some((p) => !p.dead)) raf = requestAnimationFrame(step); else ctx.clearRect(0, 0, W, H);
  };
  raf = requestAnimationFrame(step);
  return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", resize); };
}
function showCkDone({ name, answered, total, preview }) {
  if ($("celebrate")) $("celebrate").remove();
  const first = String((S.me && S.me.name) || "").trim().split(/\s+/)[0];
  const streak = preview ? 0 : ckDayStreak(S.user.uid);
  const canvas = h("canvas", { class: "confetti" });
  const svg = `<svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52" class="ckd-fill"/><circle cx="60" cy="60" r="52" class="ckd-ring" pathLength="1"/><path d="M38 62 l15 15 l30 -32" class="ckd-chk" pathLength="1"/></svg>`;
  const ic = h("div", { class: "ckd-ic" }); ic.innerHTML = svg;
  let stop = () => {};
  const close = () => { stop(); box.classList.add("out"); setTimeout(() => box.remove(), 220); };
  const chips = [total ? `✓ ${answered} of ${total} answered` : "", streak >= 2 ? `🔥 ${streak} days in a row` : ""].filter(Boolean);
  const box = h("div", { id: "celebrate", class: "ckdone", role: "dialog", "aria-modal": "true", "aria-label": "Checklist complete" }, canvas,
    h("div", { class: "ckd-card" }, ic,
      el("div", "ckd-t", first ? `Nice work, ${first}!` : "Nice work!"),
      el("div", "ckd-s", preview ? `${name} (preview, nothing was sent).` : `${name} is done and sent to the office.`),
      chips.length ? h("div", { class: "ckd-chips" }, ...chips.map((c) => el("span", "ckd-chip" + (c.startsWith("🔥") ? " hot" : ""), c))) : null,
      h("button", { class: "ckd-done", type: "button", onclick: close }, "Done")));
  box.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  document.body.append(box);
  box.querySelector(".ckd-done").focus({ preventScroll: true });
  stop = rainConfetti(canvas);
  setTimeout(ckDing, 520);   // as the check finishes drawing
  try { if (navigator.vibrate) navigator.vibrate([18, 60, 28]); } catch (e) {}
}
async function ckSaveRun(c, w, d, status, signature) {
  const flagList = ckQuestions(c.items).filter((it) => ckIsFlag(it, d.answers[it.id])).map((it) => ({ id: it.id, label: it.label, value: ckAnswerText(it, d.answers[it.id]), note: (d.answers[it.id] || {}).note || "", alert: !!it.alert }));
  const data = { checklistId: c.id, name: c.name, uid: S.user.uid, userName: S.me.name || "", role: S.me.role, crewId: S.me.crewId || "", period: w.period, date: w.start, end: w.end || null, freq: c.freq,
    status, answers: d.answers, notes: d.notes || "", items: ckSnap(c.items), flags: flagList.length, flagList, alert: flagList.some((f) => f.alert), startedAt: d.startedAt || Date.now(), updatedAt: Date.now(), savedAt: fb.serverTimestamp() };
  if (status === "complete") { const due = c.freq === "ondemand" ? null : ckDueAt(c, w); Object.assign(data, { completedAt: Date.now(), dueAt: due, late: !!due && Date.now() > due, signature: signature || null }); }
  if (JSON.stringify(data).length > 990000) { toast("Too many photos to send. Remove a few and try again."); return false; }
  return fb.setDoc(ref("checklistRuns", ckRunId(c.id, S.user.uid, w.period)), data).then(() => true).catch((e) => { toast(errText(e)); return false; });
}

// ---- A submitted checklist, read-only (also used for printing).
function ckRunDoc(r) {
  const items = r.items || []; const ans = r.answers || {};
  const st = r.status === "complete" ? (r.late ? ["low", "Done late"] : ["ok", "Done"]) : r.status === "incomplete" ? ["out", "Incomplete"] : ["low", "In progress"];
  const box = h("div", { class: "ck-doc" },
    h("div", { class: "sds-title" }, h("h2", { text: r.name }), el("span", "tag " + st[0], st[1])),
    h("p", { class: "note", text: [r.userName, ROLE_LABEL[r.role] || "", ckPeriodText(r), r.completedAt ? "sent " + new Date(r.completedAt).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "not sent"].filter(Boolean).join(" · ") }),
    r.reviewedAt ? h("div", { class: "co-decision approved" }, el("b", null, `Reviewed by ${r.reviewedBy} · ${fmtWhen(r.reviewedAt)}`), r.reviewNote ? h("p", { text: r.reviewNote }) : null) : null);
  let n = 0;
  items.forEach((it) => {
    if (it.type === "heading") { box.append(el("h3", "ck-doc-h", it.label)); return; }
    const a = ans[it.id]; if (!a && it.type === "info" && !it.ack) return;
    if (!a && it.showIf && it.showIf.item) return; // hidden by its condition
    const flagged = ckIsFlag(it, a);
    const val = h("div", { class: "ck-doc-a" }, a ? null : el("span", "t2", "Not answered"));
    if (a) {
      if (it.type === "signature" && a.v) val.append(h("img", { class: "ck-doc-sig", src: a.v, alt: "Signature" }));
      else if (it.type === "photo") val.append(h("div", { class: "co-photos" }, ...(a.photos || []).map((p, i) => h("a", { href: "#", onclick: (e) => { e.preventDefault(); openPhotoViewer(a.photos, i); } }, h("img", { src: p, alt: "" })))));
      else if (it.type === "location" && a.v) val.append(h("a", { href: `https://www.google.com/maps?q=${a.v.lat},${a.v.lng}`, target: "_blank", rel: "noopener" }, ckAnswerText(it, a)));
      else val.append(el("b", flagged ? "ck-bad" : "", ckAnswerText(it, a) || "–"));
      if (a.note) val.append(h("div", { class: "ck-doc-note", text: a.note }));
      if ((a.flagPhotos || []).length) val.append(h("div", { class: "co-photos" }, ...a.flagPhotos.map((p, i) => h("a", { href: "#", onclick: (e) => { e.preventDefault(); openPhotoViewer(a.flagPhotos, i); } }, h("img", { src: p, alt: "" })))));
    }
    box.append(h("div", { class: "ck-doc-row" + (flagged ? " flagged" : "") }, h("div", { class: "ck-doc-q" }, el("span", "cl-n", String(++n)), el("span", null, it.label), flagged ? el("span", "tag out", "Flagged") : null), val));
  });
  if (r.notes) box.append(el("div", "section-title", "Notes"), h("p", { class: "co-text", text: r.notes }));
  if (r.signature) box.append(el("div", "section-title", "Sign-off"), h("img", { class: "ck-doc-sig", src: r.signature, alt: "Signature" }), el("div", "t2", `${r.userName} confirmed this checklist is accurate.`));
  return box;
}
function ckOpenRun(r, back) {
  const note = h("textarea", { rows: "2", maxlength: "500", placeholder: "Note (optional): what was done about it" });
  openSheet([back ? h("button", { class: "linkish sds-back", type: "button", onclick: back }, "‹ Back") : null, ckRunDoc(r),
    isAdmin() && r.status === "complete" && r.flags && !r.reviewedAt ? h("div", {}, el("div", "section-title", "Review the flagged answers"), note, h("div", { class: "actions" }, h("button", { class: "primary", type: "button", onclick: async () => {
      try { await fb.updateDoc(ref("checklistRuns", r.id), { reviewedAt: Date.now(), reviewedBy: S.me.name, reviewNote: note.value.trim() }); toast("Marked reviewed"); closeSheet(); } catch (e) { toast(errText(e)); } } }, "Mark reviewed"))) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => ckPrintRun(r) }, "Print / PDF"), isAdmin() ? h("button", { class: "secondary", type: "button", onclick: () => ckDownload([r]) }, "CSV") : null, h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done"))]);
}
function ckPrintRun(r) {
  const doc = ckRunDoc(r); doc.querySelectorAll("a").forEach((a) => a.removeAttribute("href"));
  const css = [...document.querySelectorAll("style")].map((s) => s.textContent).join("\n");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${r.name} · ${r.userName}</title><base href="${location.href.replace(/[^/]*$/, "")}"><style>${css}
    body{background:#fff;color:#111;padding:24px;max-width:760px;margin:0 auto} .co-photos{grid-template-columns:repeat(4,1fr)} @page{margin:14mm}</style></head><body>
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px"><img src="brand/procore-mark.png" width="36" height="36" alt=""><b style="font-size:1.1rem">ProCore Foundation Repair Systems</b></div>${doc.outerHTML}</body></html>`;
  const f = document.createElement("iframe"); f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0"; document.body.append(f);
  f.contentDocument.open(); f.contentDocument.write(html); f.contentDocument.close();
  setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { toast("Couldn't open printing on this device."); } setTimeout(() => f.remove(), 60e3); }, 700);
}
function ckDownload(runs, name) {
  const rows = [["Checklist", "Period", "Person", "Role", "Status", "Sent", "Late", "Question", "Type", "Answer", "Flagged", "Note", "Notes"]];
  runs.forEach((r) => { const st = r.status === "complete" ? "Done" : r.status === "incomplete" ? "Incomplete" : "In progress";
    const qs = (r.items || []).filter((i) => i.type !== "heading");
    if (!qs.length || r.virtual) rows.push([r.name, ckPeriodText(r), r.userName, ROLE_LABEL[r.role] || "", st, "", "", "", "", "", "", "", ""]);
    else qs.forEach((it) => { const a = (r.answers || {})[it.id]; if (!a && it.type === "info" && !it.ack) return;
      rows.push([r.name, ckPeriodText(r), r.userName, ROLE_LABEL[r.role] || "", st, r.completedAt ? new Date(r.completedAt).toLocaleString("en-CA") : "", r.late ? "Yes" : "", it.label, CK_TYPES[it.type] ? CK_TYPES[it.type].name : it.type,
        ["signature", "photo"].includes(it.type) ? ckAnswerText(it, a) : ckAnswerText(it, a), ckIsFlag(it, a) ? "Yes" : "", (a && a.note) || "", r.notes || ""]); }); });
  if (rows.length === 1) { toast("Nothing to download."); return; }
  shareFile(`checklists-${(name || "export").replace(/\W+/g, "-")}-${dayKey()}.csv`, toCsv(rows), "text/csv");
}

// ---- Results (view: checkadmin)
function ckPeriods(u, days, cids) {
  const today = dayKey(), seen = new Map();
  ckActive().filter((c) => !cids || cids.includes(c.id)).forEach((c) => days.forEach((k) => { const w = ckExpected(u, c, k); if (w && w.end < today) seen.set(c.id + "|" + w.period, { c, w }); }));
  return [...seen.values()];
}
function ckStats(u, days, cids) {
  const ps = ckPeriods(u, days, cids);
  const runs = ps.map(({ c, w }) => ckRun(c.id, u.id, w.period));
  const done = runs.filter((r) => r && r.status === "complete");
  const inRange = S.ckRuns.filter((r) => r.uid === u.id && r.status === "complete" && (!cids || cids.includes(r.checklistId)) && r.date >= days[0]);
  const last = S.ckRuns.filter((r) => r.uid === u.id && r.status === "complete").map((r) => r.completedAt).sort((a, b) => b - a)[0];
  let streak = 0; ps.slice().sort((a, b) => a.w.end.localeCompare(b.w.end)).reverse().every(({ c, w }) => { const r = ckRun(c.id, u.id, w.period); if (r && r.status === "complete") { streak++; return true; } return false; });
  return { exp: ps.length, done: done.length, missed: ps.length - done.length, rate: ps.length ? Math.round(100 * done.length / ps.length) : null, late: done.filter((r) => r.late).length, flags: inRange.reduce((n, r) => n + (r.flags || 0), 0), extra: inRange.filter((r) => r.freq === "ondemand").length, streak, last, issues: inRange.reduce((n, r) => n + (r.flags || 0), 0) };
}
function renderCheckAdmin(view) {
  $("viewTitle").textContent = "Checklist Results";
  view.replaceChildren();
  view.append(h("div", { class: "btn-row" }, h("button", { class: "primary", type: "button", onclick: () => { S.atTab = "checklists"; go("admintools"); } }, "Checklist builder")));
  const defs = S.ckDefs;
  if (!defs.length) { view.append(h("div", { class: "empty" }, h("h2", { text: "No checklists yet" }), h("p", { text: "Build your first checklist in the checklist builder." }))); return; }
  const fsel = S.ckFilter && ckById(S.ckFilter) ? S.ckFilter : "all"; const cids = fsel === "all" ? null : [fsel];
  view.append(h("div", { class: "chips" }, h("button", { class: "chip", type: "button", "aria-pressed": String(fsel === "all"), onclick: () => { S.ckFilter = "all"; render(); } }, "All checklists"),
    ...defs.filter((c) => c.active !== false).map((c) => h("button", { class: "chip", type: "button", "aria-pressed": String(fsel === c.id), onclick: () => { S.ckFilter = c.id; render(); } }, c.name))));
  // Needs review
  const rev = S.ckRuns.filter((r) => ckNeedsReview(r) && (!cids || cids.includes(r.checklistId))).sort((a, b) => b.completedAt - a.completedAt);
  if (rev.length) view.append(el("div", "section-title", `Flagged answers to review (${rev.length})`), h("div", { class: "rows" }, ...rev.map((r) => ckRunRow(r, true))));
  // Today
  const today = dayKey(); const people = S.users.filter((u) => u.active !== false).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const rows = []; ckActive().filter((c) => !cids || cids.includes(c.id)).forEach((c) => people.forEach((u) => { const w = ckExpected(u, c, today); if (w) rows.push({ c, u, w, st: ckStatus(c, u.id, w), r: ckRun(c.id, u.id, w.period) }); }));
  const dn = rows.filter((x) => x.st === "complete").length;
  view.append(h("div", { class: "cl-top" }, h("div", {}, el("div", "section-title", "Open now · " + fmtDay(today)), el("div", "cl-big", `${dn} of ${rows.length} done`))));
  if (rows.length) view.append(h("div", { class: "rows" }, ...rows.sort((a, b) => (a.st === "complete") - (b.st === "complete")).map((x) => h("button", { class: "row cl-hrow", type: "button", onclick: () => x.r ? ckOpenRun(x.r) : toast("Not started yet.") },
    h("span", { class: "sds-row-main" }, el("b", null, `${x.u.name} · ${x.c.name}`), el("small", null, [ROLE_LABEL[x.u.role], x.r && x.st !== "complete" ? `${Object.keys(x.r.answers || {}).length} answered` : "", x.r && x.r.completedAt ? new Date(x.r.completedAt).toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" }) : "", x.r && x.r.flags ? `${x.r.flags} flagged` : ""].filter(Boolean).join(" · "))),
    ckTag(x.st, ckDueAt(x.c, x.w)), el("span", "chev", "›")))));
  else view.append(h("p", { class: "note", text: "Nothing open today." }));
  // Period analytics
  const P = S.clPeriod || 30; const days = clPeriodDays(P);
  const seg = h("div", { class: "seg" }); [[7, "7 days"], [30, "30 days"], [90, "90 days"]].forEach(([n, l]) => seg.append(h("button", { class: "chip", type: "button", "aria-pressed": String(P === n), onclick: () => { S.clPeriod = n; render(); } }, l)));
  const all = people.map((u) => Object.assign({ u }, ckStats(u, days, cids))).filter((x) => x.exp || x.extra);
  const tExp = all.reduce((n, x) => n + x.exp, 0), tDone = all.reduce((n, x) => n + x.done, 0);
  view.append(el("div", "section-title", "By person · last " + P + " days (to yesterday)"), seg,
    h("div", { class: "summary cl-sum" }, ...[["Completion", tExp ? Math.round(100 * tDone / tExp) + "%" : "–"], ["Incomplete", tExp - tDone], ["Late", all.reduce((n, x) => n + x.late, 0)], ["Flagged", all.reduce((n, x) => n + x.flags, 0)]].map(([k, v]) => h("div", {}, el("div", "k", k), el("div", "v", String(v))))));
  view.append(all.length ? h("div", { class: "rows" }, ...all.sort((a, b) => (a.rate ?? 101) - (b.rate ?? 101)).map((x) => h("button", { class: "row cl-prow", type: "button", onclick: () => ckOpenPerson(x.u, days, cids) },
    h("span", { class: "sds-row-main" }, el("b", null, x.u.name), el("small", null, [x.exp ? `${x.done} of ${x.exp} done` : "", x.missed ? `${x.missed} incomplete` : "", x.late ? `${x.late} late` : "", x.flags ? `${x.flags} flagged` : "", x.extra ? `${x.extra} on demand` : "", x.last ? "last " + fmtWhen(x.last) : ""].filter(Boolean).join(" · ")),
      x.exp ? h("span", { class: "cl-meter" }, h("span", { style: `width:${x.rate}%`, class: x.rate >= 90 ? "ok" : x.rate >= 60 ? "low" : "out" })) : null),
    el("span", "cl-rate " + (x.rate == null ? "" : x.rate >= 90 ? "ok" : x.rate >= 60 ? "low" : "out"), x.rate == null ? "–" : x.rate + "%"), el("span", "chev", "›")))) : h("p", { class: "note", text: "No checklists in this period." }));
  // Most flagged questions
  const fl = {}; S.ckRuns.filter((r) => r.status === "complete" && r.date >= days[0] && (!cids || cids.includes(r.checklistId))).forEach((r) => (r.flagList || []).forEach((f) => { const k = r.checklistId + "|" + f.id; fl[k] = fl[k] || { label: f.label, name: r.name, n: 0 }; fl[k].n++; }));
  const top = Object.values(fl).sort((a, b) => b.n - a.n).slice(0, 8);
  if (top.length) view.append(el("div", "section-title", "Most flagged questions"), h("div", { class: "rows" }, ...top.map((f) => h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, f.label), el("small", null, f.name)), el("span", "tag low", `${f.n}×`)))));
  // Recent
  const recent = S.ckRuns.filter((r) => r.status === "complete" && (!cids || cids.includes(r.checklistId))).sort((a, b) => b.completedAt - a.completedAt).slice(0, 25);
  if (recent.length) view.append(el("div", "section-title", "Recently sent"), h("div", { class: "rows" }, ...recent.map((r) => ckRunRow(r, true))));
  view.append(el("div", "section-title", "Download"), h("div", { class: "btn-row" },
    h("button", { class: "secondary", type: "button", onclick: () => ckDownload(S.ckRuns.filter((r) => r.date === addDays(today, -1) && (!cids || cids.includes(r.checklistId))), "yesterday") }, "Yesterday (CSV)"),
    h("button", { class: "secondary", type: "button", onclick: () => ckDownload(S.ckRuns.filter((r) => r.date >= days[0] && (!cids || cids.includes(r.checklistId))).sort((a, b) => a.date.localeCompare(b.date)), `last-${P}-days`) }, `Last ${P} days (CSV)`)));
}
function ckOpenPerson(u, days, cids) {
  const st = ckStats(u, days, cids);
  const ps = ckPeriods(u, days, cids).sort((a, b) => b.w.end.localeCompare(a.w.end));
  const od = S.ckRuns.filter((r) => r.uid === u.id && r.freq === "ondemand" && r.status === "complete" && r.date >= days[0] && (!cids || cids.includes(r.checklistId)));
  const items = ps.map(({ c, w }) => ({ at: w.end, c, w, r: ckRun(c.id, u.id, w.period) })).concat(od.map((r) => ({ at: r.date, r, c: ckById(r.checklistId) || { name: r.name } }))).sort((a, b) => b.at.localeCompare(a.at));
  const back = () => ckOpenPerson(u, days, cids);
  openSheet([h("h2", { text: u.name }), h("p", { class: "note", text: `${ROLE_LABEL[u.role]} · last ${days.length} days` }),
    h("div", { class: "summary cl-sum" }, ...[["Completion", st.rate == null ? "–" : st.rate + "%"], ["Done", st.done], ["Incomplete", st.missed], ["Late", st.late]].map(([k, v]) => h("div", {}, el("div", "k", k), el("div", "v", String(v))))),
    items.length ? h("div", { class: "rows" }, ...items.map((x) => h("button", { class: "row cl-hrow", type: "button", onclick: () => x.r ? ckOpenRun(x.r, back) : toast("Nothing was filled in.") },
      h("span", { class: "sds-row-main" }, el("b", null, `${x.c.name} · ${x.w ? ckPeriodText({ period: x.w.period }) : fmtDay(x.r.date)}`), el("small", null, x.r && x.r.completedAt ? "Sent " + fmtWhen(x.r.completedAt) + (x.r.flags ? ` · ${x.r.flags} flagged` : "") : x.r ? `${Object.keys(x.r.answers || {}).length} answered, not sent` : "Not started")),
      x.r && x.r.status === "complete" ? el("span", "tag " + (x.r.late ? "low" : "ok"), x.r.late ? "Late" : "Done") : el("span", "tag out", "Incomplete"), el("span", "chev", "›")))) : h("p", { class: "note", text: "Nothing in this period." }),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => ckDownload(items.filter((x) => x.r).map((x) => x.r), u.name) }, "Download"), h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done"))]);
}
// Admin: flagged answers that should alert pop up as Action required.
let ckRevPromptedAt = 0;
function ckReviewPrompt(force) {
  if (!isAdmin() || $("app").hidden) return;
  const rev = S.ckRuns.filter((r) => ckNeedsReview(r) && r.uid !== S.user.uid).sort((a, b) => b.completedAt - a.completedAt);
  if (!rev.length || (!force && Date.now() - ckRevPromptedAt < 20 * 60e3)) return;
  if ($("splash") || $("eula") || $("palert") || $("pwu") || $("celebrate") || !$("sheet").hidden || !$("itemSheet").hidden || ["cledit", "clfill"].includes(S.view)) { setTimeout(() => ckReviewPrompt(force), 3100); return; }
  ckRevPromptedAt = Date.now(); const r = rev[0];
  openSheet([h("div", { class: "cl-alert" }, homeIcon("checklist"), h("div", {}, el("div", "cl-alert-k", "Action required"), h("h2", { text: rev.length > 1 ? `${rev.length} checklists with flagged answers` : `Flagged on ${r.name}` }))),
    h("p", { class: "co-who", text: `${r.userName} · ${ckPeriodText(r)} · ${fmtWhen(r.completedAt)}` }),
    h("div", { class: "rows" }, ...(r.flagList || []).map((f) => h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, f.label), el("small", null, [f.value, f.note].filter(Boolean).join(" · "))), el("span", "tag out", "Flagged")))),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Later"), h("button", { class: "primary", type: "button", onclick: () => { closeSheet(); ckOpenRun(r); } }, "Open checklist"))]);
}

// ---- Builder: list (Admin Tools › Checklists)
function ckAudienceText(c) {
  const a = c.audience || {}; const parts = [];
  if ((a.roles || []).length) parts.push(a.roles.map((r) => ({ foreman: "Foremen", staff: "Restockers", admin: "Admins" })[r] || r).join(", "));
  if ((a.crewIds || []).length) parts.push(a.crewIds.map((id) => (S.crews.find((x) => x.id === id) || {}).name).filter(Boolean).join(", "));
  if ((a.uids || []).length) parts.push(a.uids.length <= 2 ? a.uids.map((id) => (S.users.find((x) => x.id === id) || {}).name).filter(Boolean).join(", ") : `${a.uids.length} people`);
  return parts.join(" + ") || "Nobody yet";
}
function ckFreqText(c) {
  if (c.freq === "days") return "On " + (c.days || []).map((d) => CL_DAYS[d]).join(", ");
  if (c.freq === "weekly") return "Weekly, from " + ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][c.weekday == null ? 1 : c.weekday];
  if (c.freq === "monthly") return `Monthly, from the ${ordinal(c.monthDay || 1)}`;
  if (c.freq === "once") return c.onceDate ? "One time, " + fmtDay(c.onceDate) : "One time";
  return CK_FREQ[c.freq] || c.freq;
}
function ckRenderBuilderList(view) {
  view.append(h("div", { class: "ck-blhead" }, h("div", {}, el("div", "cl-big", "Checklist builder"), el("div", "t2", "Build checklists, choose who fills them and when.")),
    h("button", { class: "primary", type: "button", onclick: ckNewPicker }, "+ New checklist")));
  const showOff = !!S.ckShowOff; const list = S.ckDefs.filter((c) => showOff || c.active !== false);
  const off = S.ckDefs.filter((c) => c.active === false).length;
  view.append(el("div", "section-title", `Current checklists (${S.ckDefs.filter((c) => c.active !== false).length})`));
  if (!list.length) view.append(h("div", { class: "empty" }, h("h2", { text: "No checklists yet" }), h("p", { text: "Start from a template or a blank checklist." })));
  view.append(h("div", { class: "ck-blist" }, ...list.map((c) => {
    const today = dayKey(); const exp = S.users.filter((u) => ckExpected(u, c, today)); const dn = exp.filter((u) => ckStatus(c, u.id, ckExpected(u, c, today)) === "complete").length;
    const q = ckQuestions(c.items).length, fl = (c.items || []).filter((i) => ckFlaggable(i)).length;
    return h("div", { class: "ck-bcard" + (c.active === false ? " off" : "") },
      h("button", { class: "ck-bmain", type: "button", onclick: () => ckEdit(c) },
        h("span", { class: "sds-row-main" }, el("b", null, c.name), el("small", null, `${ckFreqText(c)}${CK_DAILY.includes(c.freq) && c.dueTime ? " · due " + fmtTime(c.dueTime) : ""}`), el("small", null, `For: ${ckAudienceText(c)}`),
          h("span", { class: "ft-tags" }, el("span", "tag", `${q} question${q === 1 ? "" : "s"}`), el("span", "tag", CK_LAYOUTS[c.layout || "list"][0]), fl ? el("span", "tag low", `${fl} can flag`) : null, c.force ? el("span", "tag out", "Pops up") : null, c.signoff ? el("span", "tag", "Sign-off") : null,
            (c.jobTypes || []).length ? el("span", "tag acc", `${c.jobTypes.length} job type${c.jobTypes.length === 1 ? "" : "s"}`) : null, c.active === false ? el("span", "tag", "Turned off") : exp.length ? el("span", "tag " + (dn === exp.length ? "ok" : ""), `${dn}/${exp.length} done today`) : null)),
        el("span", "sr-go", "Edit ›")),
      h("div", { class: "ck-bacts" }, h("button", { class: "linkish", type: "button", onclick: () => ckPreview(c) }, "Preview"), h("button", { class: "linkish", type: "button", onclick: () => { S.ckFilter = c.id; go("checkadmin"); } }, "Results"),
        h("button", { class: "linkish", type: "button", onclick: () => ckEdit(Object.assign(JSON.parse(JSON.stringify(c)), { id: null, name: c.name + " (copy)", legacyRole: null }), true) }, "Copy")));
  })));
  if (off) view.append(h("button", { class: "linkish", type: "button", onclick: () => { S.ckShowOff = !showOff; render(); } }, showOff ? "Hide turned-off checklists" : `Show turned-off checklists (${off})`));
  view.append(h("p", { class: "note", text: "Coming later: attach checklists to job types, so a crew gets the right checklist for the job they're on. You can already tag job types in each checklist's settings." }));
}
function ckNewPicker() {
  openSheet([h("h2", { text: "New checklist" }), h("p", { class: "note", text: "Start blank or from a template. You can change everything after." }),
    h("div", { class: "ck-tpls" }, ...CK_TEMPLATES().map((t) => h("button", { class: "ck-tpl", type: "button", onclick: () => { closeSheet(); ckEdit(Object.assign(ckBlank(), t.def), true); } },
      el("span", "ck-tpl-ic", t.ic), h("span", { class: "sds-row-main" }, el("b", null, t.name), el("small", null, t.desc))))),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"))]);
}
function ckBlank() { return { id: null, name: "", description: "", active: true, audience: { roles: ["foreman"], crewIds: [], uids: [] }, freq: "workdays", days: [1, 2, 3, 4, 5], weekday: 1, monthDay: 1, onceDate: dayKey(), dueTime: "", layout: "sections", force: false, signoff: false, jobTypes: [], items: [] }; }
const ckQ = (type, label, o) => Object.assign({ id: ckNewId(), type, label, required: true }, o || {});
function CK_TEMPLATES() {
  return [
    { ic: "+", name: "Blank checklist", desc: "Start from nothing", def: { items: [] } },
    { ic: "▤", name: "Foundation job (cards)", desc: "Investigation, Excavation, Wall prep, Site close out · when needed", def: { name: "Foundation job", layout: "sections", freq: "ondemand", signoff: true, items: [
      ckQ("heading", "Investigation", { required: false, help: "Before any digging" }), ckQ("pick", "Job", { pick: "job" }), ckQ("photo", "Photos of the problem", { minPhotos: 1, maxPhotos: 6 }),
      ckQ("multi", "What did you find?", { options: ["Vertical crack", "Diagonal crack", "Horizontal crack", "Step crack", "Leaking tie", "Bowing wall", "Efflorescence"] }), ckQ("number", "Longest crack", { unit: "in", required: false }), ckQ("longtext", "Notes", { required: false }),
      ckQ("heading", "Excavation", { required: false }), ckQ("yesno", "Locates on site and checked?", { flagOn: "no", alert: true, noteOnFlag: true }), ckQ("number", "Dig depth", { unit: "ft", max: 4, help: "Over 4 ft needs shoring or sloping" }),
      ckQ("yesno", "Shoring or sloping in place?", { flagOn: "no", alert: true, noteOnFlag: true, photoOnFlag: true }), ckQ("photo", "Photo of the excavation", { minPhotos: 1, maxPhotos: 3 }),
      ckQ("heading", "Wall prep", { required: false }), ckQ("passfail", "Wall cleaned and dry", { labels: "done", noteOnFlag: true }), ckQ("passfail", "Cracks prepped", { labels: "done", noteOnFlag: true }), ckQ("photo", "Wall before the repair", { minPhotos: 1, maxPhotos: 3 }),
      ckQ("heading", "Site close out", { required: false }), ckQ("photo", "Finished work", { minPhotos: 1, maxPhotos: 6 }), ckQ("yesno", "Backfilled and compacted?", { flagOn: "no", noteOnFlag: true }),
      ckQ("yesno", "Site left clean?", { flagOn: "no", noteOnFlag: true, photoOnFlag: true }), ckQ("yesno", "Walked the client through it?", { flagOn: "no", noteOnFlag: true }), ckQ("signature", "Client signature", { required: false })] } },
    { ic: "☀", name: "Daily site start-up", desc: "Arrival, PPE, locates, hazards, weather · workdays, due 8:00", def: { name: "Daily site start-up", freq: "workdays", dueTime: "08:00", force: true, signoff: true, items: [
      ckQ("heading", "Arrival"), ckQ("pick", "Which job are you on?", { pick: "job" }), ckQ("datetime", "Time you arrived", { mode: "time" }), ckQ("location", "Check in at the site", { required: false }),
      ckQ("heading", "Safety"), ckQ("multi", "PPE worn by the crew", { options: ["Hard hat", "Safety boots", "Gloves", "Safety glasses", "Hi-vis vest", "Hearing protection"] }),
      ckQ("yesno", "Utility locates on site and checked?", { flagOn: "no", alert: true, noteOnFlag: true }), ckQ("passfail", "Site hazards reviewed with the crew (FLHA)", { labels: "done", noteOnFlag: true }),
      ckQ("yesno", "Any hazards to report?", { flagOn: "yes", noteOnFlag: true, alert: true }), ckQ("choice", "Weather", { options: ["Sunny", "Cloudy", "Rain", "Snow", "Extreme cold", "Extreme heat"] })] } },
    { ic: "☾", name: "End of day", desc: "Work done, hours, photos, site left clean · workdays", def: { name: "End of day", layout: "single", freq: "workdays", dueTime: "18:00", items: [
      ckQ("longtext", "Work done today"), ckQ("number", "Hours on site", { unit: "h", min: 0, max: 14 }), ckQ("photo", "Photos of today's work", { minPhotos: 1, maxPhotos: 4 }),
      ckQ("yesno", "Site left clean and secure?", { flagOn: "no", noteOnFlag: true, photoOnFlag: true }), ckQ("yesno", "Anything damaged today?", { flagOn: "yes", alert: true, noteOnFlag: true, photoOnFlag: true }),
      ckQ("rating", "How did the day go?", { flagBelow: 2 }), ckQ("longtext", "Materials needed for tomorrow", { required: false })] } },
    { ic: "🚚", name: "Weekly truck inspection", desc: "Tires, lights, brakes, fluids, safety kit · weekly", def: { name: "Weekly truck inspection", layout: "list", freq: "weekly", weekday: 1, items: [
      ckQ("pick", "Truck", { pick: "truck" }), ckQ("number", "Odometer", { unit: "km" }),
      ...["Tires and wheels", "Lights and signals", "Brakes", "Fluids and leaks", "Wipers and washer fluid", "Fire extinguisher", "First aid kit", "Body damage"].map((t) => ckQ("passfail", t, { labels: "ok", noteOnFlag: true, photoOnFlag: true, alert: true }))] } },
    { ic: "🔧", name: "Weekly tool check", desc: "Cords, guards, batteries, blades · weekly", def: { name: "Weekly tool check", layout: "list", freq: "weekly", weekday: 5, audience: { roles: ["foreman", "staff"], crewIds: [], uids: [] }, items: [
      ...["Cords and plugs undamaged", "Guards in place", "Batteries charged", "Blades and bits in good shape", "Tools cleaned and put away"].map((t) => ckQ("passfail", t, { labels: "ok", noteOnFlag: true })),
      ckQ("photo", "Photo of anything damaged", { required: false, maxPhotos: 3 })] } },
    { ic: "📄", name: "Read and sign (one time)", desc: "A policy or notice everyone reads and signs", def: { name: "Read and sign", layout: "single", freq: "once", signoff: true, force: true, audience: { roles: ["admin", "staff", "foreman"], crewIds: [], uids: [] }, items: [
      ckQ("info", "Please read", { text: "Write the policy or notice here.", ack: true })] } },
  ];
}

// ---- Builder: editing one checklist (view: cledit). S.ckEdit = { c, dirty, open }
function ckEdit(c, isNew) { S.ckEdit = { c: JSON.parse(JSON.stringify(c)), dirty: !!isNew, open: null, orig: c.id || null }; go("cledit"); }
function renderCkEditor(view) {
  const E = S.ckEdit; if (!E) { go("admintools"); return; }
  const c = E.c; c.audience = c.audience || { roles: [], crewIds: [], uids: [] }; c.items = c.items || [];
  $("viewTitle").textContent = c.id ? "Edit checklist" : "New checklist";
  view.replaceChildren();
  const dirty = () => { E.dirty = true; };
  const rerender = () => { const y = window.scrollY; renderCkEditor(view); window.scrollTo(0, y); };
  const leave = () => { if (E.dirty && !confirm("Leave without saving your changes?")) return; S.ckEdit = null; S.atTab = "checklists"; go("admintools"); };
  view.append(h("button", { class: "linkish sds-back", type: "button", onclick: leave }, "‹ All checklists"));
  const name = h("input", { class: "ck-name", type: "text", maxlength: "80", placeholder: "Checklist name, e.g. Daily site start-up", value: c.name || "" }); name.addEventListener("input", () => { c.name = name.value; dirty(); });
  const desc = h("input", { type: "text", maxlength: "200", placeholder: "Short description (optional)", value: c.description || "" }); desc.addEventListener("input", () => { c.description = desc.value; dirty(); });
  view.append(h("div", { class: "ck-namebox" }, name, desc));
  // Settings
  const chipSet = (list, has, toggle) => h("div", { class: "co-aware" }, ...list.map(([k, l]) => h("button", { type: "button", class: "chip", "aria-pressed": String(has(k)), onclick: () => { toggle(k); dirty(); rerender(); } }, l)));
  const tog = (arr, k) => (arr.includes(k) ? arr.filter((x) => x !== k) : arr.concat(k));
  const sw = (label, key, sub) => h("label", { class: "ck-switch" }, h("span", {}, el("b", null, label), sub ? el("small", null, sub) : null), (() => { const i = h("input", { type: "checkbox" }); i.checked = !!c[key]; i.addEventListener("change", () => { c[key] = i.checked; dirty(); }); return i; })());
  const freq = h("select", {}, ...Object.entries(CK_FREQ).map(([k, l]) => h("option", { value: k, selected: c.freq === k }, l))); freq.addEventListener("change", () => { c.freq = freq.value; dirty(); rerender(); });
  const freqExtra = h("div", {});
  if (c.freq === "days") freqExtra.append(chipSet(CL_DAYS.map((d, i) => [i, d]), (k) => (c.days || []).includes(k), (k) => { c.days = tog(c.days || [], k).sort(); }));
  if (c.freq === "weekly") { const s = h("select", {}, ...["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d, i) => h("option", { value: i, selected: (c.weekday == null ? 1 : c.weekday) === i }, d))); s.addEventListener("change", () => { c.weekday = +s.value; dirty(); }); freqExtra.append(h("label", { class: "cl-notes" }, "Shows from (until the end of the week)", s)); }
  if (c.freq === "monthly") { const s = h("input", { type: "number", min: "1", max: "28", value: c.monthDay || 1 }); s.addEventListener("input", () => { c.monthDay = Math.max(1, Math.min(28, Math.round(num(s.value)) || 1)); dirty(); }); freqExtra.append(h("label", { class: "cl-notes" }, "Shows from day of the month (until the month ends)", s)); }
  if (c.freq === "once") { const s = h("input", { type: "date", value: c.onceDate || dayKey() }); s.addEventListener("change", () => { c.onceDate = s.value; dirty(); }); freqExtra.append(h("label", { class: "cl-notes" }, "Date (open for 7 days)", s)); }
  if (CK_DAILY.includes(c.freq)) { const t = h("input", { type: "time", value: c.dueTime || "" }); t.addEventListener("change", () => { c.dueTime = t.value; dirty(); });
    freqExtra.append(h("label", { class: "cl-notes" }, "Due by (optional: shows as Late after this time)", h("div", { class: "ck-num" }, t, h("button", { class: "linkish", type: "button", onclick: () => { c.dueTime = ""; dirty(); rerender(); } }, "No due time")))); }
  const people = S.users.filter((u) => u.active !== false).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const showPpl = E.showPeople || (c.audience.uids || []).length > 0;
  const settings = h("details", { class: "ck-settings", open: E.settingsOpen !== false ? "" : null },
    h("summary", {}, el("b", null, "Settings"), el("span", "t2", `${ckFreqText(c)} · ${ckAudienceText(c)} · ${CK_LAYOUTS[c.layout || "list"][0]}`)),
    el("div", "section-title", "Who fills it in"), el("div", "t2", "Roles"),
    chipSet([["foreman", "Foremen"], ["staff", "Restockers"], ["admin", "Admins"]], (k) => c.audience.roles.includes(k), (k) => { c.audience.roles = tog(c.audience.roles, k); }),
    S.crews.filter((x) => x.active !== false).length ? h("div", {}, el("div", "t2", "Crews (everyone on the crew)"), chipSet(S.crews.filter((x) => x.active !== false).map((x) => [x.id, x.name]), (k) => (c.audience.crewIds || []).includes(k), (k) => { c.audience.crewIds = tog(c.audience.crewIds || [], k); })) : null,
    showPpl ? h("div", {}, el("div", "t2", "Specific people"), chipSet(people.map((u) => [u.id, u.name]), (k) => (c.audience.uids || []).includes(k), (k) => { c.audience.uids = tog(c.audience.uids || [], k); }))
      : h("button", { class: "linkish", type: "button", onclick: () => { E.showPeople = true; rerender(); } }, "+ Pick specific people"),
    el("div", "section-title", "How often"), freq, freqExtra,
    el("div", "section-title", "How it's shown"),
    h("div", { class: "ck-layouts" }, ...Object.entries(CK_LAYOUTS).map(([k, [l, sub]]) => h("button", { type: "button", class: "ck-layout", "aria-pressed": String((c.layout || "list") === k), onclick: () => { c.layout = k; dirty(); rerender(); } },
      h("span", { class: "ck-layout-pic " + k }, el("i"), el("i"), el("i")), h("span", {}, el("b", null, l), el("small", null, sub))))),
    (c.layout || "list") === "sections" && !c.items.some((i) => i.type === "heading") ? el("div", "t2 warn", "Add Section headings to split it into cards. Without any, it's one card.") : null,
    el("div", "section-title", "Options"),
    sw("Pop up as Action required", "force", "Opens by itself until it's done"), sw("Sign-off at the end", "signoff", "Signature and \"I confirm this is accurate\""), sw("Turned on", "active", "Turn off to stop it without deleting it"),
    el("div", "section-title", "Job types (for later)"), el("div", "t2", "Later, this checklist will show for crews on jobs of these types."),
    chipSet([...new Set(JB_TYPES.concat(S.jobBook.map((j) => j.type).filter(Boolean)))].map((t) => [t, t]), (k) => (c.jobTypes || []).includes(k), (k) => { c.jobTypes = tog(c.jobTypes || [], k); }));
  settings.addEventListener("toggle", () => { E.settingsOpen = settings.open; });
  view.append(settings);
  // Cards (a Section heading plus the fields under it). Leading fields with no heading form an unnamed first card.
  const term = (c.layout || "list") === "list" ? "Section" : "Card", termL = term.toLowerCase();
  const groups = []; { let cur = null;
    c.items.forEach((it, idx) => { if (it.type === "heading") { cur = { head: it, fields: [] }; groups.push(cur); } else { if (!cur) { cur = { head: null, fields: [] }; groups.push(cur); } cur.fields.push({ it, idx }); } }); }
  const flat = (gs) => gs.flatMap((g) => (g.head ? [g.head] : []).concat(g.fields.map((f) => f.it)));
  const setGroups = (gs) => { c.items = flat(gs); dirty(); rerender(); };
  const dropRefs = (ids) => c.items.forEach((x) => { if (x.showIf && ids.includes(x.showIf.item)) x.showIf = null; });
  const focusLater = (id, sel) => setTimeout(() => { const n = document.getElementById(id); if (n) { n.scrollIntoView({ block: "center" }); const i = n.querySelector(sel || "input"); if (i) { i.focus(); try { i.setSelectionRange(i.value.length, i.value.length); } catch (e) {} } } }, 60);
  const addField = (gi) => ckTypePicker((type) => {
    const it = ckQ(type, "", type === "choice" || type === "multi" ? { options: ["", ""] } : type === "info" ? { required: false } : {});
    const g = groups[gi]; const at = g.fields.length ? g.fields[g.fields.length - 1].idx + 1 : g.head ? c.items.indexOf(g.head) + 1 : 0;
    c.items.splice(at, 0, it); E.open = it.id; dirty(); rerender(); focusLater("ckq-" + it.id); }, ["heading"], `Add a field${g_name(groups[gi]) ? " to " + g_name(groups[gi]) : ""}`);
  function g_name(g) { return g && g.head ? (g.head.label || "").trim() : ""; }
  const addCard = (name) => { const hd = ckQ("heading", name || "", { required: false }); c.items.push(hd); E.cardId = hd.id; E.adding = false; dirty(); rerender(); window.scrollTo(0, 0); focusLater("ckg-" + hd.id, ".ck-gname"); };
  // Step-by-step builder: one card at a time, picked from the tabs (or All cards for the overview).
  const gid = (g) => (g.head ? g.head.id : "none");
  let si = groups.findIndex((g) => gid(g) === E.cardId); if (si < 0) si = 0;
  const pick = (i) => { E.cardId = groups[i] ? gid(groups[i]) : null; E.adding = false; E.open = null; rerender(); const t = document.querySelector(".ck-gtabbar"); const hd = document.querySelector("header.top"); if (t) window.scrollTo(0, Math.max(0, t.getBoundingClientRect().top + window.scrollY - (hd ? hd.offsetHeight : 0) - 10)); };
  if (!groups.length) E.adding = true;
  const nQ = ckQuestions(c.items).length, nCards = groups.length;
  view.append(h("div", { class: "ck-qhead" }, el("div", "section-title", `${term}s (${nCards}) · Fields (${nQ})`), c.items.length ? h("button", { class: "linkish", type: "button", onclick: () => { E.open = null; rerender(); } }, "Collapse all") : null));
  if ((c.layout || "list") !== "list") view.append(h("p", { class: "note ck-cardsnote", text: (c.layout === "single" ? "Each field shows on its own card; the card name shows above its fields." : "Each card is one step for the crew, like Excavation or Wall prep. Add the fields they fill in on that card.") }));
  const qbox = h("div", { class: "ck-gs" }); let qn = 0;
  groups.forEach((g, gi) => {
    const box = h("div", { class: "ck-gcard", id: g.head ? "ckg-" + g.head.id : "ckg-none" });
    // Card header: number, name, actions
    const nameIn = h("input", { class: "ck-gname", type: "text", maxlength: "80", placeholder: `${term} name, e.g. Excavation`, value: g.head ? g.head.label || "" : "" });
    nameIn.addEventListener("input", () => { if (!g.head) { g.head = ckQ("heading", nameIn.value, { required: false }); c.items.unshift(g.head); E.cardId = g.head.id; dirty(); rerender(); focusLater("ckg-" + g.head.id, ".ck-gname"); return; } g.head.label = nameIn.value; dirty(); });
    const helpIn = g.head ? h("input", { class: "ck-ghelp", type: "text", maxlength: "200", placeholder: "Instructions for this " + termL + " (optional)", value: g.head.help || "" }) : null;
    if (helpIn) helpIn.addEventListener("input", () => { g.head.help = helpIn.value; dirty(); });
    const canUp = gi > 0 && !(gi === 1 && !groups[0].head) && !!g.head, canDown = gi < groups.length - 1 && !!g.head;
    const mvG = (dir) => { const gs = groups.slice(); [gs[gi], gs[gi + dir]] = [gs[gi + dir], gs[gi]]; setGroups(gs); };
    const dupG = () => { const map = {}; const copy = (it) => { const x = JSON.parse(JSON.stringify(it)); x.id = ckNewId(); map[it.id] = x.id; return x; };
      const ng = { head: g.head ? Object.assign(copy(g.head), { label: (g.head.label || termL) + " (copy)" }) : ckQ("heading", "Copy", { required: false }), fields: g.fields.map((f) => ({ it: copy(f.it) })) };
      ng.fields.forEach((f) => { if (f.it.showIf && map[f.it.showIf.item]) f.it.showIf.item = map[f.it.showIf.item]; });
      const gs = groups.slice(); gs.splice(gi + 1, 0, ng); E.cardId = ng.head.id; setGroups(gs); };
    const delG = () => { const n = g.fields.length; if (n && !confirm(`Delete the ${termL} "${g_name(g) || "with no name"}" and its ${n} field${n === 1 ? "" : "s"}?`)) return;
      const ids = g.fields.map((f) => f.it.id); const gs = groups.filter((x) => x !== g); E.cardId = gs[Math.max(0, gi - 1)] ? gid(gs[Math.max(0, gi - 1)]) : null; c.items = flat(gs); dropRefs(ids); dirty(); rerender(); };
    box.append(h("div", { class: "ck-ghead" }, el("span", "ck-gnum", String(gi + 1)), h("div", { class: "ck-gtitle" }, nameIn, helpIn),
      h("div", { class: "ck-gacts" }, h("button", { class: "icon-btn", type: "button", "aria-label": `Move ${termL} up`, disabled: canUp ? null : "", onclick: () => mvG(-1) }, "↑"), h("button", { class: "icon-btn", type: "button", "aria-label": `Move ${termL} down`, disabled: canDown ? null : "", onclick: () => mvG(1) }, "↓"))));
    // Fields inside the card
    const fl = h("div", { class: "ck-qs" });
    g.fields.forEach(({ it, idx }) => {
      const T = CK_TYPES[it.type] || { name: it.type, ic: "?" }; const open = E.open === it.id;
      const badges = [it.type !== "info" && it.required !== false ? "Required" : "Optional", ckFlaggable(it) ? "⚑ Flags" + (it.alert ? " + alert" : "") : "", it.photoOnFlag ? "Photo if flagged" : "", it.showIf && it.showIf.item ? "Conditional" : ""].filter(Boolean);
      const head = h("button", { class: "ck-qcard-h", type: "button", onclick: () => { E.open = open ? null : it.id; rerender(); } },
        el("span", "ck-tic", T.ic), h("span", { class: "sds-row-main" }, el("b", null, (it.type === "info" ? "" : `${++qn}. `) + (it.label || "(no question text)")), el("small", null, [T.name, ...badges].join(" · "))), el("span", "chev", open ? "▾" : "›"));
      const card = h("div", { class: "ck-qcard" + (open ? " open" : ""), id: "ckq-" + it.id }, head);
      if (open) card.append(ckItemEditor(it, idx, c, dirty, rerender, groups.length > 1 ? { groups, gi, term, flat, setGroups } : null));
      fl.append(card);
    });
    if (!g.fields.length) fl.append(h("p", { class: "note ck-gempty", text: `No fields on this ${termL} yet.` }));
    box.append(fl, h("div", { class: "ck-gfoot" }, h("button", { class: "secondary ck-addfield", type: "button", onclick: () => addField(gi) }, "+ Add field"),
      h("button", { class: "linkish", type: "button", onclick: dupG }, "Copy " + termL), h("button", { class: "linkish danger-link", type: "button", onclick: delG }, "Delete " + termL)));
    if (E.allView || (!E.adding && gi === si)) qbox.append(box);
  });
  // Add a card: quick names or your own
  const own = h("input", { type: "text", maxlength: "80", placeholder: `Or type a ${termL} name` });
  const used = new Set(groups.map((g) => g_name(g).toLowerCase()));
  const sugg = CK_CARD_NAMES.filter((n) => !used.has(n.toLowerCase()));
  const adder = h("div", { class: "ck-gadd" }, el("b", null, `+ Add a ${termL}`),
    sugg.length ? h("div", { class: "co-aware" }, ...sugg.map((n) => h("button", { class: "chip", type: "button", onclick: () => addCard(n) }, n))) : null,
    h("div", { class: "ck-num" }, own, h("button", { class: "primary", type: "button", onclick: () => { const v = own.value.trim(); if (!v) { own.focus(); return; } addCard(v); } }, "Add")));
  own.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); const v = own.value.trim(); if (v) addCard(v); } });
  if (!groups.length) qbox.append(h("p", { class: "note", text: `Start with a ${termL}: pick a name below, then add its fields.` }));
  // Tabs: one per card, then + to add one, and All cards for the overview.
  const tabs = h("div", { class: "ck-gtabs", role: "tablist" },
    ...groups.map((g, i) => h("button", { type: "button", role: "tab", class: "ck-gtab" + (!g.fields.length ? " empty" : ""), "aria-selected": String(!E.allView && !E.adding && i === si), onclick: () => { E.allView = false; pick(i); } },
      el("span", "ck-gtab-n", String(i + 1)), el("span", "ck-gtab-l", g_name(g) || "(no name)"), el("small", null, String(g.fields.length)))),
    h("button", { type: "button", role: "tab", class: "ck-gtab add", "aria-selected": String(!E.allView && !!E.adding), onclick: () => { E.allView = false; E.adding = true; rerender(); setTimeout(() => { const i = document.querySelector(".ck-gadd input"); if (i) i.focus(); }, 60); } }, "+ " + term));
  const allBtn = groups.length > 1 ? h("button", { class: "linkish", type: "button", onclick: () => { E.allView = !E.allView; E.adding = false; rerender(); } }, E.allView ? "One " + termL + " at a time" : "See all " + termL + "s") : null;
  const stepNav = !E.allView && !E.adding && groups.length ? h("div", { class: "ck-gnav" },
    h("button", { class: "secondary", type: "button", disabled: si === 0 ? "" : null, onclick: () => pick(si - 1) }, si > 0 ? "‹ " + (g_name(groups[si - 1]) || "Back") : "‹ Back"),
    el("span", "t2", `${term} ${si + 1} of ${groups.length}`),
    si < groups.length - 1 ? h("button", { class: "primary", type: "button", onclick: () => pick(si + 1) }, (g_name(groups[si + 1]) || "Next") + " ›")
      : h("button", { class: "primary", type: "button", onclick: () => { E.adding = true; rerender(); setTimeout(() => { const i = document.querySelector(".ck-gadd input"); if (i) i.focus(); }, 60); } }, "+ Add a " + termL)) : null;
  view.append(...[groups.length ? h("div", { class: "ck-gtabbar" }, tabs, allBtn) : null, qbox, stepNav, E.adding || E.allView || !groups.length ? adder : null].filter(Boolean));
  // Bottom bar
  const err = h("div", { class: "error", hidden: "" });
  const save = async (ev) => {
    const fail = (m) => { err.textContent = m; err.hidden = false; err.scrollIntoView({ block: "center" }); };
    c.name = (c.name || "").trim();
    if (!c.name) return fail("Give the checklist a name.");
    if (!ckQuestions(c.items).length && !c.items.some((i) => i.type === "info")) return fail("Add at least one question.");
    const cardOf = (it) => { const k = c.items.indexOf(it); for (let x = k; x >= 0; x--) if (c.items[x].type === "heading") return c.items[x].id; return "none"; };
    const noName = c.items.find((i) => i.type === "heading" && !(i.label || "").trim()); if (noName) { E.cardId = noName.id; E.adding = false; E.allView = false; rerender(); const n = document.getElementById("ckg-" + noName.id); if (n) { n.scrollIntoView({ block: "center" }); n.querySelector(".ck-gname").focus(); } return fail("Give every card a name."); }
    const emptyCard = c.items.find((i, k) => i.type === "heading" && (!c.items[k + 1] || c.items[k + 1].type === "heading")); if (emptyCard) { E.cardId = emptyCard.id; E.adding = false; rerender(); return fail(`"${emptyCard.label}" has no fields. Add one or delete it.`); }
    const noLabel = c.items.find((i) => !(i.label || "").trim()); if (noLabel) { E.open = noLabel.id; E.cardId = cardOf(noLabel); E.adding = false; rerender(); const n = document.getElementById("ckq-" + noLabel.id); if (n) n.scrollIntoView({ block: "center" }); toast("Give this field a question."); return; }
    const badOpt = c.items.find((i) => ["choice", "multi"].includes(i.type) && (i.options || []).filter((o) => (o || "").trim()).length < 2); if (badOpt) { toast(`"${badOpt.label}" needs at least 2 choices.`); E.open = badOpt.id; E.cardId = cardOf(badOpt); E.adding = false; rerender(); return; }
    const a = c.audience; if (!(a.roles || []).length && !(a.crewIds || []).length && !(a.uids || []).length) return fail("Choose who fills it in (a role, a crew or specific people).");
    if (c.freq === "days" && !(c.days || []).length) return fail("Pick at least one day.");
    const btn = ev.currentTarget; btn.disabled = true;
    const data = Object.assign({}, c, { items: c.items.map((i) => Object.assign({}, i, { label: (i.label || "").trim(), options: i.options ? i.options.map((o) => (o || "").trim()).filter(Boolean) : undefined })).map((i) => { Object.keys(i).forEach((k) => i[k] === undefined && delete i[k]); return i; }),
      updatedAt: Date.now(), updatedBy: S.me.name, active: c.active !== false });
    delete data.id; data.startDate = c.startDate || dayKey();
    if (JSON.stringify(data).length > 900000) { btn.disabled = false; return fail("This checklist is too big (pictures in instructions). Use smaller or fewer pictures."); }
    try {
      if (c.id) await fb.setDoc(ref("checklists", c.id), data);
      else { const r = newRef("checklists"); data.createdAt = Date.now(); await fb.setDoc(r, data); c.id = r.id; }
      E.dirty = false; toast("Checklist saved"); S.ckEdit = null; S.atTab = "checklists"; go("admintools");
    } catch (e) { btn.disabled = false; fail(errText(e)); }
  };
  const del = c.id && !S.ckRuns.some((r) => r.checklistId === c.id) ? h("button", { class: "linkish danger-link", type: "button", onclick: async () => { if (!confirm(`Delete "${c.name}"? It has never been filled in.`)) return; try { await fb.deleteDoc(ref("checklists", c.id)); S.ckEdit = null; toast("Deleted"); S.atTab = "checklists"; go("admintools"); } catch (e) { toast(errText(e)); } } }, "Delete checklist") : null;
  view.append(...[err, del ? h("div", { class: "ck-del" }, del) : null].filter(Boolean),
    h("div", { class: "ck-bar" }, h("button", { class: "secondary", type: "button", onclick: () => ckPreview(c) }, "Preview"), h("button", { class: "primary", type: "button", onclick: save }, "Save checklist")));
}
function ckTypePicker(onPick, exclude, title) {
  const grid = (g) => h("div", { class: "ck-types" }, ...Object.entries(CK_TYPES).filter(([k, t]) => t.group === g && !(exclude || []).includes(k)).map(([k, t]) => h("button", { class: "ck-type", type: "button", onclick: () => { closeSheet(); onPick(k); } }, el("span", "ck-tic", t.ic), h("span", {}, el("b", null, t.name), el("small", null, t.desc)))));
  openSheet([h("h2", { text: title || "Add a question" }), el("div", "section-title", "Basic"), grid("basic"), el("div", "section-title", "Advanced"), grid("adv"),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"))]);
}
function ckItemEditor(it, idx, c, dirty, rerender, G) {
  const box = h("div", { class: "ck-qedit" });
  const field = (label, node, hint) => h("label", { class: "cl-notes" }, label, node, hint ? el("span", "hint", hint) : null);
  const inp = (key, attrs, onset) => { const i = h("input", Object.assign({ type: "text" }, attrs)); i.value = it[key] != null ? it[key] : ""; i.addEventListener("input", () => { it[key] = attrs && attrs.type === "number" ? (i.value === "" ? null : num(i.value)) : i.value; dirty(); if (onset) onset(); }); return i; };
  const chk = (label, key, sub, after) => h("label", { class: "ck-switch" }, h("span", {}, el("b", null, label), sub ? el("small", null, sub) : null), (() => { const i = h("input", { type: "checkbox" }); i.checked = key === "required" ? it.required !== false : !!it[key]; i.addEventListener("change", () => { it[key] = i.checked; dirty(); if (after) rerender(); }); return i; })());
  const typeSel = h("select", {}, ...Object.entries(CK_TYPES).filter(([k]) => k !== "heading" || it.type === "heading").map(([k, t]) => h("option", { value: k, selected: it.type === k }, t.name))); typeSel.addEventListener("change", () => { it.type = typeSel.value; if (["choice", "multi"].includes(it.type) && !(it.options || []).length) it.options = ["", ""]; dirty(); rerender(); });
  box.append(field(it.type === "heading" ? "Heading" : it.type === "info" ? "Title" : "Question", inp("label", { maxlength: "200", placeholder: it.type === "heading" ? "e.g. Before leaving the shop" : "e.g. Truck walk-around done?" })));
  if (it.type !== "heading") box.append(field("Help text (optional)", inp("help", { maxlength: "200", placeholder: "Shown under the question" })));
  box.append(field("Type", typeSel));
  const T = it.type;
  if (T === "passfail") { const s = h("select", {}, ...Object.entries(PF_LABELS).map(([k, l]) => h("option", { value: k, selected: (it.labels || "pass") === k }, l.join(" / ")))); s.addEventListener("change", () => { it.labels = s.value; dirty(); rerender(); }); box.append(field("Answer words", s)); }
  if (T === "number") box.append(h("div", { class: "fields" }, field("Unit", inp("unit", { maxlength: "12", placeholder: "km, h, psi…" })), field("Flag if below", inp("min", { type: "number", step: "any", placeholder: "—" }, () => {})), field("Flag if above", inp("max", { type: "number", step: "any", placeholder: "—" }))));
  if (T === "choice" || T === "multi") {
    const ol = h("div", { class: "ck-opts" }); it.options = it.options || [];
    it.options.forEach((o, i) => { const x = h("input", { type: "text", maxlength: "60", placeholder: `Choice ${i + 1}`, value: o }); x.addEventListener("input", () => { it.options[i] = x.value; dirty(); });
      ol.append(h("div", { class: "ck-opt-row" }, x, h("button", { class: "icon-btn", type: "button", "aria-label": "Remove choice", onclick: () => { it.options.splice(i, 1); it.flagOptions = (it.flagOptions || []).filter((f) => f !== o); dirty(); rerender(); } }, "×"))); });
    box.append(el("div", "t2", "Choices"), ol, h("button", { class: "linkish", type: "button", onclick: () => { it.options.push(""); dirty(); rerender(); } }, "+ Add a choice"));
  }
  if (T === "photo") box.append(h("div", { class: "fields" }, field("At least", inp("minPhotos", { type: "number", min: "1", max: "8", placeholder: "1" })), field("At most", inp("maxPhotos", { type: "number", min: "1", max: "8", placeholder: "4" }))));
  if (T === "datetime") { const s = h("select", {}, ...[["datetime", "Date and time"], ["date", "Date only"], ["time", "Time only"]].map(([k, l]) => h("option", { value: k, selected: (it.mode || "datetime") === k }, l))); s.addEventListener("change", () => { it.mode = s.value; dirty(); }); box.append(field("Ask for", s)); }
  if (T === "pick") { const s = h("select", {}, ...Object.entries(CK_PICK).map(([k, l]) => h("option", { value: k, selected: (it.pick || "job") === k }, l))); s.addEventListener("change", () => { it.pick = s.value; dirty(); }); box.append(field("Pick a", s)); }
  if (T === "text") box.append(field("Example shown in the box (optional)", inp("placeholder", { maxlength: "80" })));
  if (T === "info") {
    const ta = h("textarea", { rows: "4", maxlength: "4000", placeholder: "The instructions or notice people read" }); ta.value = it.text || ""; ta.addEventListener("input", () => { it.text = ta.value; dirty(); });
    const pf = h("input", { type: "file", accept: "image/*", hidden: "" }); pf.addEventListener("change", async () => { const f = pf.files && pf.files[0]; pf.value = ""; if (!f) return; try { it.image = await shrinkImage(f, 1000); dirty(); rerender(); } catch (e) { toast("Couldn't read that picture."); } });
    const sds = h("select", {}, h("option", { value: "" }, "No SDS"), ...SDS_LIBRARY.map((s) => h("option", { value: s.id, selected: it.sdsId === s.id }, s.name))); sds.addEventListener("change", () => { it.sdsId = sds.value || null; dirty(); });
    const man = h("select", {}, h("option", { value: "" }, "No manual"), ...TOOL_MANUALS.map((m) => h("option", { value: m.id, selected: it.manualId === m.id }, m.title))); man.addEventListener("change", () => { it.manualId = man.value || null; dirty(); });
    box.append(field("Text", ta), h("div", { class: "tf-photo" }, it.image ? h("img", { src: it.image, alt: "" }) : el("span", "t2", "No picture"), h("button", { class: "secondary", type: "button", onclick: () => pf.click() }, it.image ? "Change picture" : "Add a picture"), it.image ? h("button", { class: "linkish", type: "button", onclick: () => { it.image = null; dirty(); rerender(); } }, "Remove") : null, pf),
      field("Link a Safety Data Sheet", sds), field("Link a tool manual", man), chk("Must tick \"I've read this\"", "ack", "Counts as a question that must be answered"));
  }
  if (!["heading", "info"].includes(T)) box.append(chk("Required", "required", "Must be answered before sending"));
  if (T === "check") box.append(chk("Flag if left unticked", "flagUnchecked", "Only when the question is optional", true));
  // Flags
  const canFlag = ["yesno", "passfail", "number", "rating", "choice", "multi", "check"].includes(T);
  if (canFlag) {
    const fbx = h("div", { class: "ck-flagcfg" }, el("div", "section-title", "⚑ Flag an answer"));
    if (T === "yesno") fbx.append(h("div", { class: "co-aware" }, ...[["", "Never"], ["yes", "When Yes"], ["no", "When No"]].map(([k, l]) => h("button", { type: "button", class: "chip", "aria-pressed": String((it.flagOn || "") === k), onclick: () => { it.flagOn = k; dirty(); rerender(); } }, l))));
    if (T === "passfail") fbx.append(chk(`Flag "${PF_LABELS[it.labels || "pass"][1]}"`, "flag", null, true)), it.flag === undefined && (it.flag = true);
    if (T === "number") fbx.append(el("div", "t2", "Uses Flag if below / above."));
    if (T === "rating") { const s = h("select", {}, h("option", { value: "" }, "Never"), ...[1, 2, 3].map((n) => h("option", { value: n, selected: it.flagBelow === n }, `${n} star${n === 1 ? "" : "s"} or less`))); s.addEventListener("change", () => { it.flagBelow = s.value ? +s.value : null; dirty(); rerender(); }); fbx.append(field("Flag when rated", s)); }
    if (T === "choice" || T === "multi") { const opts = (it.options || []).filter((o) => (o || "").trim()); fbx.append(el("div", "t2", "Flag these answers"), opts.length ? h("div", { class: "co-aware" }, ...opts.map((o) => h("button", { type: "button", class: "chip", "aria-pressed": String((it.flagOptions || []).includes(o)), onclick: () => { it.flagOptions = (it.flagOptions || []).includes(o) ? it.flagOptions.filter((x) => x !== o) : (it.flagOptions || []).concat(o); dirty(); rerender(); } }, o))) : el("div", "t2", "Add choices first.")); }
    if (ckFlaggable(it) || (T === "check" && it.flagUnchecked)) fbx.append(chk("Alert me (Action required)", "alert", "Pops up for admins when it's flagged"), chk("Require a note when flagged", "noteOnFlag"), chk("Require a photo when flagged", "photoOnFlag"));
    if (T !== "check" || it.flagUnchecked) box.append(fbx);
  }
  // Show only if
  const earlier = c.items.slice(0, idx).filter((x) => ckCondSources.includes(x.type));
  if (earlier.length) {
    const src = earlier.find((x) => it.showIf && x.id === it.showIf.item);
    const s1 = h("select", {}, h("option", { value: "" }, "Always show"), ...earlier.map((x) => h("option", { value: x.id, selected: src && src.id === x.id }, `Only if: ${x.label || CK_TYPES[x.type].name}`)));
    s1.addEventListener("change", () => { const nsrc = earlier.find((x) => x.id === s1.value); it.showIf = nsrc ? { item: nsrc.id, is: (ckCondValues(nsrc)[0] || [""])[0] } : null; dirty(); rerender(); });
    const s2 = src ? h("select", {}, ...ckCondValues(src).map(([k, l]) => h("option", { value: k, selected: it.showIf.is === k }, l))) : null;
    if (s2) s2.addEventListener("change", () => { it.showIf.is = s2.value; dirty(); });
    box.append(...[el("div", "section-title", "Show this question"), s1, s2].filter(Boolean));
  }
  if (G) { const ms = h("select", {}, ...G.groups.map((g, i) => h("option", { value: i, selected: i === G.gi }, `${G.term} ${i + 1}: ${(g.head && g.head.label) || "(no name)"}`)));
    ms.addEventListener("change", () => { const to = +ms.value; const gs = G.groups.map((g) => ({ head: g.head, fields: g.fields.filter((f) => f.it !== it) })); gs[to].fields.push({ it }); S.ckEdit.open = it.id; S.ckEdit.cardId = gs[to].head ? gs[to].head.id : "none"; G.setGroups(gs); });
    box.append(h("label", { class: "cl-notes" }, "On " + G.term.toLowerCase(), ms)); }
  const mv = (dir) => { const j = idx + dir; if (j < 0 || j >= c.items.length) return; if (G && c.items[j].type === "heading") { toast(`It's at the ${dir < 0 ? "top" : "bottom"} of this ${G.term.toLowerCase()}. Use "On ${G.term.toLowerCase()}" to move it to another one.`); return; } [c.items[idx], c.items[j]] = [c.items[j], c.items[idx]]; dirty(); rerender(); };
  box.append(h("div", { class: "ck-qacts" },
    h("button", { class: "icon-btn", type: "button", "aria-label": "Move up", onclick: () => mv(-1) }, "↑"), h("button", { class: "icon-btn", type: "button", "aria-label": "Move down", onclick: () => mv(1) }, "↓"),
    h("button", { class: "linkish", type: "button", onclick: () => { const cp = Object.assign(JSON.parse(JSON.stringify(it)), { id: ckNewId() }); c.items.splice(idx + 1, 0, cp); S.ckEdit.open = cp.id; dirty(); rerender(); } }, "Duplicate"),
    h("button", { class: "linkish danger-link", type: "button", onclick: () => { c.items.splice(idx, 1); c.items.forEach((x) => { if (x.showIf && x.showIf.item === it.id) x.showIf = null; }); dirty(); rerender(); } }, "Delete"),
    h("button", { class: "primary", type: "button", onclick: () => { S.ckEdit.open = null; rerender(); } }, "Done")));
  return box;
}

// ---- One-time conversion of the old single daily checklist (with its history).
let ckMigrating = false;
async function ckMaybeMigrate() {
  if (!isAdmin() || ckMigrating || !S.ckLoaded || S.clConfig === undefined) return;
  const cfg = S.clConfig; if (!cfg || cfg.migratedAt || !(cfg.items || []).length) return;
  if (S.ckDefs.some((c) => c.legacyRole)) return;
  ckMigrating = true;
  try {
    const roles = [...new Set(cfg.items.flatMap((i) => i.roles || []))]; const days = cfg.days || [0, 1, 2, 3, 4, 5, 6];
    const freq = days.length === 7 ? "daily" : days.slice().sort().join() === "1,2,3,4,5" ? "workdays" : "days";
    const toItem = (i) => ({ id: i.id, type: "passfail", labels: "done", label: i.text, required: true, flag: true, noteOnFlag: true });
    const b = fb.writeBatch(db); const idFor = {}; const now = Date.now();
    roles.forEach((r) => { const rf = newRef("checklists"); idFor[r] = rf.id;
      b.set(rf, { name: roles.length > 1 ? `Daily checklist · ${ROLE_LABEL[r]}` : "Daily checklist", description: "", active: true, audience: { roles: [r], crewIds: [], uids: [] }, freq, days, weekday: 1, monthDay: 1, dueTime: "", force: true, signoff: false, jobTypes: [],
        startDate: cfg.startDate || dayKey(), items: cfg.items.filter((i) => (i.roles || []).includes(r) && (i.text || "").trim()).map(toItem), createdAt: now, updatedAt: now, updatedBy: "Converted from the old daily checklist", legacyRole: r }); });
    b.set(ref("checklistConfig", "main"), { migratedAt: now }, { merge: true });
    await b.commit();
    const old = await fb.getDocs(col("checklistDays"));
    const ops = []; const A = { done: "pass", issue: "fail", na: "na" };
    old.docs.forEach((s) => { const d = s.data(); const cid = idFor[d.role]; if (!cid) return;
      const items = (d.items && d.items.length ? d.items : cfg.items.filter((i) => (i.roles || []).includes(d.role))).map(toItem);
      const answers = {}; Object.entries(d.answers || {}).forEach(([k, a]) => { answers[k] = { v: A[a.a] || a.a, note: a.note || "" }; });
      const flagList = items.filter((it) => answers[it.id] && answers[it.id].v === "fail").map((it) => ({ id: it.id, label: it.label, value: "Issue", note: answers[it.id].note, alert: false }));
      ops.push([ref("checklistRuns", ckRunId(cid, d.uid, d.date)), { checklistId: cid, name: roles.length > 1 ? `Daily checklist · ${ROLE_LABEL[d.role]}` : "Daily checklist", uid: d.uid, userName: d.name || "", role: d.role, crewId: "", period: d.date, date: d.date, end: d.date, freq,
        status: d.status, answers, notes: d.notes || "", items, flags: flagList.length, flagList, alert: false, startedAt: d.startedAt || null, completedAt: d.completedAt || null, late: false, legacy: true, updatedAt: now }]); });
    for (let i = 0; i < ops.length; i += 400) { const bb = fb.writeBatch(db); ops.slice(i, i + 400).forEach(([r, v]) => bb.set(r, v)); await bb.commit(); }
    toast(`Your daily checklist moved to the new checklist builder${ops.length ? ` (${ops.length} past checklists kept)` : ""}.`, 4500);
  } catch (e) { console.warn(e); ckMigrating = false; }
}

/* ================================================================
   Employees and Crews (admin only, sections on Home).
   employees/{id}: profile, pay, certifications, skill ratings and logs
   (jobs completed, time off, bonuses) that feed the stat sheet.
   hrSettings/main: divisions and skill types. Crews keep their existing
   documents and gain division, foreman, truck and members.
   ================================================================ */
const HR_SKILLS_DEFAULT = ["Crack injection", "Carbon fibre / wall bracing", "Underpinning & piers", "Excavation & waterproofing", "Drainage & sump pumps", "Window wells", "Concrete & parging", "Equipment operation"];
const GENDERS = ["Male", "Female", "Non-binary", "Prefer not to say"];
const hrSet = () => S.hr || { divisions: [], skills: HR_SKILLS_DEFAULT };
const hrSkills = () => (hrSet().skills && hrSet().skills.length ? hrSet().skills : HR_SKILLS_DEFAULT);
const hrId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const empById = (id) => S.employees.find((e) => e.id === id);
const empCrew = (e) => S.crews.find((c) => c.id === e.crewId);
const empDivision = (e) => (empCrew(e) && empCrew(e).division) || e.division || "";
const thisYear = () => String(new Date().getFullYear());
function startHrData() {
  if (!isAdmin()) return;
  listen(col("employees"), (s) => { S.employees = s.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (a.name || "").localeCompare(b.name || "")); S.employeesLoaded = true; empCrewBackfill(); lbPublishSoon(); if (["employees", "crews", "home", "leaders", "admin", "admintools"].includes(S.view)) render(); });
  listen(ref("hrSettings", "main"), (s) => { S.hr = s.exists() ? s.data() : null; if (["employees", "crews"].includes(S.view)) render(); });
}
// Once per session: line up Employees files with app accounts and crews (fills gaps only; never moves anyone off a real crew).
//  - an account with no linked file is linked to the current file with the same name
//  - a file with no crew (or a deleted crew) takes the account's crew, or the crew the person is foreman of
//  - an account with no crew takes the file's crew
const crewLive = (id) => !!id && S.crews.some((c) => c.id === id);
const crewLedBy = (uid) => (S.crews.find((c) => c.active !== false && c.foremanUid === uid) || {}).id || "";
let empCrewFilled = false;
function empCrewBackfill() {
  if (empCrewFilled || !isAdmin() || !S.employeesLoaded || !S.users.length || !S.crews.length) return;   // wait until all three have loaded
  empCrewFilled = true;
  const b = fb.writeBatch(db), used = new Set(), now = Date.now(); let linked = 0, crewed = 0, writes = 0;
  S.users.filter((u) => u.active !== false && u.role !== "sub").forEach((u) => {
    const e = S.employees.find((x) => x.userUid === u.id) || S.employees.find((x) => !x.userUid && x.active !== false && !used.has(x.id) && normName(x.name) === normName(u.name));
    if (!e || e.active === false) return; used.add(e.id);
    const p = {}; if (!e.userUid) { p.userUid = u.id; linked++; }
    const crew = crewLive(u.crewId) ? u.crewId : crewLedBy(u.id);
    if (!crewLive(e.crewId) && crew) { p.crewId = crew; crewed++; }
    if (Object.keys(p).length) { p.updatedAt = now; b.update(ref("employees", e.id), p); writes++; }
    const fileCrew = p.crewId || e.crewId; if (!crewLive(u.crewId) && crewLive(fileCrew)) { b.update(ref("users", u.id), { crewId: fileCrew }); writes++; }
  });
  if (!writes) return;
  b.commit().then(() => { const m = [crewed ? `${crewed} put on a crew` : "", linked ? `${linked} linked to their app account` : ""].filter(Boolean).join(", "); toast(m ? "Employees: " + m : "Crews lined up with app accounts", 4500); })
    .catch((x) => { empCrewFilled = false; console.warn(x); });
}
// Who's still off a crew, and why (Employees › Not on a crew).
function empNoCrew() {
  return S.employees.filter((e) => e.active !== false && !crewLive(e.crewId)).map((e) => {
    const u = e.userUid && S.users.find((x) => x.id === e.userUid);
    const why = e.crewId ? "Their crew was deleted" : !e.userUid ? "No app account linked, so nothing to copy a crew from" : !u ? "Linked app account no longer exists" : u.role === "sub" ? "Subcontractor account" : "Their app account has no crew either";
    return { e, why };
  });
}
function openNoCrew() {
  const rows = empNoCrew(), loose = S.users.filter((u) => u.active !== false && u.role !== "sub" && !S.employees.some((e) => e.userUid === u.id));
  openSheet([h("h2", { text: "Not on a crew" }),
    h("p", { class: "note", text: "Labour for these people lands under \u201cNo crew\u201d, so it doesn't count on the Leaderboards. Open Crews, pick the crew, and tap their name under Members (or open the person here and set Crew)." }),
    rows.length ? h("div", { class: "list" }, ...rows.map(({ e, why }) => h("button", { class: "row", type: "button", onclick: () => { closeSheet(); openEmployeeForm(e); } }, h("span", { class: "sds-row-main" }, el("b", null, e.name), el("small", null, why)), el("span", "chev", "\u203a")))) : h("p", { class: "note", text: "Everyone in Employees is on a crew." }),
    loose.length ? el("div", "section-title", "App accounts with no Employees file") : null,
    loose.length ? h("p", { class: "note", text: "These names don't match anyone in Employees, so their crew can't be copied. Open the right person in Employees and set App account, or use \u201cAdd from app accounts\u201d." }) : null,
    loose.length ? h("div", { class: "list" }, ...loose.map((u) => h("div", { class: "row" }, h("span", { class: "sds-row-main" }, el("b", null, u.name), el("small", null, `@${u.username || ""} \u00b7 ${ROLE_LABEL[u.role] || u.role}`))))) : null,
    h("div", { class: "actions" }, h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done"))]);
}
function tenure(hire) {
  if (!hire) return "";
  const a = keyDate(hire), b = new Date(); let m = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth(); if (b.getDate() < a.getDate()) m--;
  if (m < 0) return "Starts " + fmtDay(hire, { month: "short", day: "numeric", year: "numeric" });
  const y = Math.floor(m / 12), mo = m % 12;
  return (y ? `${y} yr${y === 1 ? "" : "s"} ` : "") + (mo || !y ? `${mo} mo` : "").trim();
}
function certState(c) {
  if (!c.expires) return null;
  const days = Math.round((keyDate(c.expires) - keyDate(dayKey())) / 864e5);
  return days < 0 ? { cls: "out", text: "Expired" } : days <= 30 ? { cls: "low", text: `Expires in ${days} day${days === 1 ? "" : "s"}` } : { cls: "ok", text: "Valid" };
}
/* Labour records from both sources, one row per person per job (v68).
   Jobber: a completed Job List job with a labour cost is split between the people in its "Visits assigned to" column,
   in proportion to their hourly pay (same hours each, so a $40/hr person carries more than a $25/hr one). Someone with
   no pay set, or a name that matches nobody in Employees, is weighted at the job's average known rate (or evenly if none is known).
   Employees: the job records on each profile (hours x pay), left out for jobs that have a Jobber labour cost so nothing counts twice.
   a / b: day keys, or empty for all time. */
let labourMemo = null;
function labourRecords(a, b) {
  const key = (a || "") + "|" + (b || "");
  if (!labourMemo || labourMemo.jb !== S.jobBook || labourMemo.em !== S.employees || labourMemo.us !== S.users) labourMemo = { jb: S.jobBook, em: S.employees, us: S.users, m: new Map() };
  if (labourMemo.m.has(key)) return labourMemo.m.get(key);
  const inR = (d) => !!d && (!a || d >= a) && (!b || d <= b);
  const jbJobs = S.jobBook.filter((j) => j.status === "completed" && j.completedDate && jbLabour(j).cost != null);
  const jbNums = jbJobs.map((j) => String(j.jobNumber || "").trim()).filter(Boolean).map((n) => new RegExp("(^|[^0-9a-z])" + n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "($|[^0-9a-z])", "i"));
  const covered = (t) => !!t && jbNums.some((re) => re.test(t));
  const byName = new Map(); S.employees.forEach((e) => { if (e.name) byName.set(normName(e.name), e); });
  S.users.forEach((u) => { const e = S.employees.find((x) => x.userUid === u.id); if (e && u.name && !byName.has(normName(u.name))) byName.set(normName(u.name), e); });
  const out = [];
  S.employees.forEach((e) => (e.jobs || []).forEach((j) => { if (!inR(j.date) || covered(j.job)) return;
    const rate = j.rate != null ? num(j.rate) : e.payRate != null ? num(e.payRate) : null;
    out.push({ e, src: "Employees", date: j.date, job: j.job || "", hours: num(j.hours), rate, cost: rate != null ? num(j.hours) * rate : null, value: num(j.value), crew: e.crewId || "", key: (j.job || "").trim().toLowerCase() + "|" + j.date }); }));
  jbJobs.forEach((j) => { if (!inR(j.completedDate)) return;
    const L = jbLabour(j), jobCrew = (j.crewIds || [])[0] || "", label = [j.jobNumber, j.title || j.customer].filter(Boolean).join(" · ");
    const base = { src: "Jobber", date: j.completedDate, job: label, value: num(j.value), key: "jb|" + j.id, jobId: j.id };
    const names = [...new Set(String(j.visitsAssignedTo || "").split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean))];
    if (!names.length) { out.push(Object.assign({}, base, { e: null, who: "", hours: num(L.hours), rate: null, cost: L.cost, crew: jobCrew, split: "none" })); return; }
    const people = names.map((n) => { const e = byName.get(normName(n)) || null; return { n, e, rate: e && num(e.payRate) > 0 ? num(e.payRate) : null }; });
    const known = people.filter((p) => p.rate != null), avg = known.length ? known.reduce((s, p) => s + p.rate, 0) / known.length : 1;
    const wsum = people.reduce((s, p) => s + (p.rate != null ? p.rate : avg), 0);
    people.forEach((p) => { const w = (p.rate != null ? p.rate : avg) / wsum, hrs = num(L.hours) / people.length;
      out.push(Object.assign({}, base, { e: p.e, who: p.n, hours: hrs, cost: L.cost * w, rate: hrs > 0 ? (L.cost * w) / hrs : p.rate, crew: (p.e && p.e.crewId) || jobCrew,
        split: !p.e ? "unmatched" : p.rate == null ? "nopay" : "pay" })); });
  });
  // Labourers keep their own amount (what they earn), but their cost counts in the foreman's labour %:
  // on a Jobber job, the non-labourers named on it (by pay share); otherwise their crew's foreman.
  const crewForeman = (crewId) => { const c = S.crews.find((x) => x.id === crewId); return c && c.foremanUid ? S.employees.find((e) => e.userUid === c.foremanUid) || null : null; };
  out.forEach((x) => { x.lab = !!x.e && empIsLabourer(x.e); });
  out.forEach((x) => { if (!x.lab) return;
    const mates = x.src === "Jobber" ? out.filter((y) => y.key === x.key && y.e && !y.lab) : [];
    if (mates.length) { const tot = mates.reduce((s, y) => s + num(y.cost), 0) || mates.length; x.absorbBy = mates.map((y) => ({ e: y.e, frac: tot === mates.length && !mates.some((y) => num(y.cost)) ? 1 / mates.length : num(y.cost) / tot })); }
    else { const f = crewForeman(x.e.crewId) || crewForeman(x.crew); x.absorbBy = f && f !== x.e ? [{ e: f, frac: 1 }] : []; } });
  labourMemo.m.set(key, out); return out;
}
const empIsLabourer = (e) => { const u = e && e.userUid && S.users.find((x) => x.id === e.userUid); return !!u && u.role === "labourer"; };
function empStats(e) {
  const jobs = e.jobs || [], off = e.timeOff || [], bon = e.bonuses || [];
  const all = labourRecords("", "").filter((x) => x.e === e), allV = new Map(); all.forEach((x) => allV.set(x.key, Math.max(allV.get(x.key) || 0, num(x.value))));
  // records the Jobber split replaced still count as jobs worked if this person isn't named on that Jobber job
  jobs.forEach((j) => { const k = (j.job || "").trim().toLowerCase() + "|" + j.date; if (!all.some((x) => x.src === "Employees" && x.key === k) && !all.some((x) => x.src === "Jobber" && x.date === j.date)) allV.set(k, num(j.value)); });
  const value = [...allV.values()].reduce((p, q) => p + q, 0), jobCount = allV.size;
  const isLabr = empIsLabourer(e);
  const mine = all.filter((x) => x.cost != null && x.value > 0);
  const earned = all.reduce((n, x) => n + num(x.cost), 0);
  const theirs = isLabr ? [] : labourRecords("", "").filter((x) => x.lab && x.cost != null && (x.absorbBy || []).some((a) => a.e === e));
  const absorbed = theirs.reduce((n, x) => n + (x.absorbBy || []).filter((a) => a.e === e).reduce((s, a) => s + num(x.cost) * a.frac, 0), 0);
  const jv = new Map(); mine.forEach((x) => jv.set(x.key, Math.max(jv.get(x.key) || 0, x.value)));
  theirs.forEach((x) => { if (x.value > 0) jv.set(x.key, Math.max(jv.get(x.key) || 0, x.value)); });   // a labourer-only job counts for the foreman who carries its cost
  const labour = mine.reduce((n, x) => n + x.cost, 0), costedValue = [...jv.values()].reduce((p, q) => p + q, 0);
  const labourPct = isLabr ? null : costedValue > 0 && labour + absorbed > 0 ? Math.round(1000 * (labour + absorbed) / costedValue) / 10 : null;
  const yr = thisYear();
  const daysOf = (t, y) => off.filter((o) => o.type === t && (!y || (o.start || "").startsWith(y))).reduce((n, o) => n + num(o.days), 0);
  const u = e.userUid && S.users.find((x) => x.id === e.userUid);
  const cl = u ? clStats(u, clPeriodDays(30)) : null;
  const ratings = Object.values(e.skills || {}).filter((v) => v > 0);
  return { value, jobs: jobCount, labourPct, isLabr, earned, absorbed, sickYr: daysOf("sick", yr), vacYr: daysOf("vacation", yr), sickAll: daysOf("sick"), vacAll: daysOf("vacation"),
    bonusN: bon.length, bonusTotal: bon.reduce((n, b) => n + num(b.amount), 0), bonusYr: bon.filter((b) => (b.date || "").startsWith(yr)).reduce((n, b) => n + num(b.amount), 0),
    cl, skillAvg: ratings.length ? Math.round(10 * ratings.reduce((a, b) => a + b, 0) / ratings.length) / 10 : null,
    certBad: (e.certs || []).filter((c) => { const s = certState(c); return s && s.cls !== "ok"; }).length };
}
function avatar(e, cls) {
  const box = h("span", { class: "emp-av " + (cls || "") });
  if (e.photo) box.append(h("img", { src: e.photo, alt: "" })); else box.textContent = initials(e.name || "?");
  return box;
}
function skillDots(v, onSet) {
  const row = h("span", { class: "sk-dots", role: onSet ? "group" : null });
  for (let i = 1; i <= 5; i++) {
    const d = h(onSet ? "button" : "span", { class: "sk-dot" + (i <= v ? " on" : ""), type: onSet ? "button" : null, "aria-label": onSet ? `${i} of 5` : null, onclick: onSet ? () => onSet(i === v ? 0 : i) : null });
    row.append(d);
  }
  return row;
}
const empSave = (id, patch) => fb.updateDoc(ref("employees", id), Object.assign({ updatedAt: Date.now() }, patch)).catch((e) => toast(errText(e)));

// ---------- Employees list ----------
function renderEmployees(view) {
  if (S.empId && empById(S.empId)) return renderEmployee(view, empById(S.empId));
  S.empId = null;
  $("viewTitle").textContent = "Employees";
  view.replaceChildren();
  const q = h("input", { type: "search", placeholder: "Search name, crew, gas tag, phone", "aria-label": "Search employees", value: S.empQ || "" });
  const divs = [...new Set(S.employees.map(empDivision).filter(Boolean))].sort();
  const chips = h("div", { class: "chips" });
  const f = S.empFilter || "active";
  [["active", "Active"], ...divs.map((d) => ["div:" + d, d]), ["former", "Former"]].forEach(([k, l]) => chips.append(h("button", { class: "chip", type: "button", "aria-pressed": String(f === k), onclick: () => { S.empFilter = k; render(); } }, l)));
  const list = h("div", { class: "emp-list" });
  const draw = () => {
    const t = (S.empQ = q.value).trim().toLowerCase();
    list.replaceChildren();
    const rows = S.employees.filter((e) => (f === "former" ? e.active === false : e.active !== false) && (!f.startsWith("div:") || empDivision(e) === f.slice(4)))
      .filter((e) => !t || [e.name, e.phone, e.clientPhone, e.email, e.gasTag, (empCrew(e) || {}).name, empDivision(e)].join(" ").toLowerCase().includes(t));
    if (!rows.length) list.append(h("p", { class: "note", text: S.employees.length ? "Nobody matches." : "No employees yet. Add them one at a time, or add everyone who already has an app account." }));
    rows.forEach((e) => { const st = empStats(e); const c = empCrew(e);
      list.append(h("button", { class: "emp-card", type: "button", onclick: () => { S.empId = e.id; window.scrollTo(0, 0); render(); } }, avatar(e),
        h("span", { class: "sds-row-main" }, el("b", null, e.name), el("small", null, [c ? c.name : "No crew", empDivision(e), e.hireDate ? tenure(e.hireDate) : ""].filter(Boolean).join(" · ")),
          el("small", null, [st.skillAvg != null ? `Skill ${st.skillAvg}/5` : "", st.value ? money(st.value) + " jobs" : "", st.cl && st.cl.rate != null ? `Checklist ${st.cl.rate}%` : ""].filter(Boolean).join(" · ") || "No stats yet")),
        st.certBad ? el("span", "tag out", st.certBad + " cert" + (st.certBad === 1 ? "" : "s")) : null, el("span", "chev", "›"))); });
  };
  q.addEventListener("input", draw);
  const unlinked = S.users.filter((u) => u.active !== false && u.role !== "sub" && !S.employees.some((e) => e.userUid === u.id));
  view.append(h("div", { class: "emp-tools" }, q, h("button", { class: "primary", type: "button", onclick: () => openEmployeeForm(null) }, "+ Add employee")), chips, list);
  view.append(h("div", { class: "btn-row emp-foot" },
    unlinked.length ? h("button", { class: "secondary", type: "button", onclick: async () => {
      const b = fb.writeBatch(db);
      unlinked.forEach((u) => b.set(newRef("employees"), { name: u.name, userUid: u.id, crewId: u.crewId || "", active: true, skills: {}, certs: [], jobs: [], timeOff: [], bonuses: [], createdAt: Date.now() }));
      await commit(b, "Couldn't add them."); toast(`Added ${unlinked.length} from app accounts`);
    } }, `Add ${unlinked.length} from app accounts`) : null,
    S.employees.some((e) => e.active !== false && !e.userUid) ? h("button", { class: "secondary", type: "button", onclick: openCreateSignIns }, `Create sign-ins (${S.employees.filter((e) => e.active !== false && !e.userUid).length})`) : null,
    S.crews.length && empNoCrew().length ? h("button", { class: "secondary", type: "button", onclick: openNoCrew }, `Not on a crew (${empNoCrew().length})`) : null,
    h("button", { class: "secondary", type: "button", onclick: pickEmployeeImport }, "Import"),
    h("button", { class: "secondary", type: "button", onclick: openSkillTypes }, "Skill types"),
    h("button", { class: "secondary", type: "button", onclick: exportEmployees }, "Download (CSV)")));
  draw();
}
/* Employees › Create sign-ins: an app account for every current employee without one. Foreman, username = first name + last initial,
   password 123456 (they must change it the first time they sign in), crew copied from the employee record, and linked both ways. */
function empUsername(name, taken) {
  const parts = String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\(.*?\)/g, " ").trim().split(/\s+/).filter(Boolean);
  const base = cleanUsername((parts[0] || "user") + (parts.length > 1 ? parts[parts.length - 1][0] : "")) || "user";
  let u = base, n = 2; while (taken.has(u)) u = base + n++;
  taken.add(u); return u;
}
function openCreateSignIns() {
  const taken = new Set(S.users.map((u) => cleanUsername(u.username || "")));
  const list = S.employees.filter((e) => e.active !== false && !e.userUid).sort((a, b) => String(a.name).localeCompare(String(b.name))).map((e) => ({ e, username: empUsername(e.name, taken) }));
  if (!list.length) { toast("Everyone already has a sign-in"); return; }
  const err = h("div", { class: "error", hidden: true });
  const go = h("button", { class: "primary", type: "button" }, `Create ${list.length} sign-in${list.length === 1 ? "" : "s"}`);
  const rows = h("div", { class: "rows" }, ...list.map((x) => h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, x.e.name), el("small", null, `@${x.username} · Foreman${empCrew(x.e) ? " · " + empCrew(x.e).name : ""}`)), x.st = el("span", "tag", "New"))));
  go.onclick = async () => {
    go.disabled = true; err.hidden = true; let ok = 0; const bad = [];
    const sec = fb.initializeApp(firebaseConfig, "add-people-" + Date.now());
    try {
      const sAuth = fb.initializeAuth(sec, { persistence: fb.inMemoryPersistence });
      if (EMU) fb.connectAuthEmulator(sAuth, "http://127.0.0.1:9099", { disableWarnings: true });
      for (const x of list) {
        x.st.textContent = "Working…";
        try {
          let cred = null;
          for (let tries = 0; tries < 5 && !cred; tries++) {
            try { cred = await fb.createUserWithEmailAndPassword(sAuth, toEmail(x.username), START_PASS); }
            catch (ex) { if (String(ex.code || "").includes("email-already-in-use")) { x.username = empUsername(x.e.name, taken); continue; } throw ex; }
          }
          if (!cred) throw new Error("No free username");
          await fb.setDoc(ref("users", cred.user.uid), { name: x.e.name, username: x.username, role: "foreman", crewId: x.e.crewId || "", active: true, createdAt: Date.now(), createdBy: S.user.uid });
          await fb.updateDoc(ref("employees", x.e.id), { userUid: cred.user.uid, updatedAt: Date.now() });
          await fb.signOut(sAuth).catch(() => {});
          x.st.textContent = "@" + x.username; x.st.className = "tag ok"; ok++;
        } catch (ex) { x.st.textContent = "Failed"; x.st.className = "tag out"; bad.push(`${x.e.name}: ${errText(ex)}`); }
      }
    } finally { fb.deleteApp(sec).catch(() => {}); }
    toast(`${ok} sign-in${ok === 1 ? "" : "s"} created`, 4000);
    if (bad.length) { err.textContent = bad.join("\n"); err.hidden = false; }
    go.textContent = "Done"; go.disabled = false; go.onclick = () => { closeSheet(); render(); };
  };
  openSheet([h("h2", { text: "Create sign-ins" }),
    h("p", { class: "note", text: `An app account for each current employee without one: role Foreman, their crew from Employees, and the starting password ${START_PASS}. The first time they sign in, the app makes them choose their own password. Change anyone's role afterwards in App accounts.` }),
    rows, err, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), go)]);
}
function exportEmployees() {
  const sk = hrSkills();
  const rows = [["Name", "Active", "Gender", "Cell", "Phone for clients", "Insured to drive", "Email", "Address", "Emergency contact", "Gas tag ID", "Hire date", "Time employed", "Hourly pay", "Crew", "Division", "Lifetime job value", "Jobs", "Labour cost %", "Sick days (this year)", "Vacation days (this year)", "Bonuses", "Bonus total", "Checklist 30 days %", "Certifications", ...sk]];
  S.employees.forEach((e) => { const s = empStats(e); const c = empCrew(e);
    rows.push([e.name, e.active === false ? "No" : "Yes", e.gender || "", e.phone || "", e.clientPhone || "", e.insuredToDrive == null ? "" : e.insuredToDrive ? "Yes" : "No", e.email || "", e.address || "", [e.emergencyName, e.emergencyPhone].filter(Boolean).join(" "), e.gasTag || "", e.hireDate || "", tenure(e.hireDate), e.payRate ?? "", c ? c.name : "", empDivision(e), s.value, s.jobs, s.labourPct ?? "", s.sickYr, s.vacYr, s.bonusN, s.bonusTotal, s.cl && s.cl.rate != null ? s.cl.rate : "",
      (e.certs || []).map((x) => x.name + (x.expires ? " (exp " + x.expires + ")" : "")).join("; "), ...sk.map((k) => (e.skills || {})[k] || "")]); });
  shareFile(`employees-${dayKey()}.csv`, toCsv(rows), "text/csv");
}
function openSkillTypes() {
  const ta = h("textarea", { rows: "9" }); ta.value = hrSkills().join("\n");
  openSheet([h("h2", { text: "Skill types" }), h("p", { class: "note", text: "One type of job per line. Each employee is rated 1 to 5 on each." }), ta,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
      const skills = [...new Set(ta.value.split("\n").map((s) => s.trim()).filter(Boolean))];
      if (!skills.length) return toast("Add at least one.");
      await fb.setDoc(ref("hrSettings", "main"), Object.assign({}, hrSet(), { skills, updatedAt: Date.now() })).catch((e) => toast(errText(e))); closeSheet(); toast("Saved");
    } }, "Save"))]);
}


// ---------- Import employees from a file prepared from a spreadsheet ----------
const EMP_IMPORT_FIELDS = ["phone", "clientPhone", "email", "gasTag", "insuredToDrive", "gender", "address", "hireDate", "payRate", "emergencyName", "emergencyPhone", "notes"];
const normName = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z0-9]+/g, " ").trim();   // accents ignored: Stéphane = Stephane
// A spreadsheet saved as CSV: a header row, then one person per row. Recognised columns:
// Name (required), Hourly pay, Cell/Phone, Phone for clients, Email, Fuel tag/Gas tag, Insured to drive,
// Gender, Address, Hire date, Emergency contact, Emergency phone, Notes. Other columns are ignored.
function csvSep(text) {
  // The separator that appears most in the first few lines (outside quotes): , ; or tab.
  const n = { ",": 0, ";": 0, "\t": 0 }; let q = false, lines = 0;
  for (let i = 0; i < text.length && i < 40000 && lines < 6; i++) { const c = text[i]; if (c === '"') q = !q; else if (!q && c === "\n") lines++; else if (!q && c in n) n[c]++; }
  return n[";"] > n[","] && n[";"] >= n["\t"] ? ";" : n["\t"] > n[","] ? "\t" : ",";
}
function parseCsv(text, sep) {
  sep = sep || csvSep(text);
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) { const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"') q = true; else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c; }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim() !== ""));
}
function employeesFromCsv(text) {
  const rows = parseCsv(text.replace(/^\uFEFF/, "")); if (rows.length < 2) return null;
  const head = rows[0].map((x) => String(x).toLowerCase().trim());
  const col = (...pats) => head.findIndex((x) => pats.some((p) => p.test(x)));
  // pay: the most specific column first (Jobber's "labour cost (CAD per hour)"), never a status/notes column
  const payCol = (() => { const ok = (x) => !/status|note|type|date|currency/.test(x); for (const re of [/hourly pay|pay rate|wage/, /per hour|\/\s*h(ou)?r|hourly/, /labou?r cost/, /pay|rate|\$/]) { const i = head.findIndex((x) => ok(x) && re.test(x)); if (i >= 0) return i; } return -1; })();
  const C = { name: col(/^(employee )?name$/, /^name/, /employee/, /team member|^member|^staff|^worker|^person/), payRate: payCol, phone: col(/^cell/, /^phone( number)?$/, /mobile/), clientPhone: col(/client/),
    email: col(/e-?mail/), gasTag: col(/fuel|gas tag|gas card/), insuredToDrive: col(/insur/), gender: col(/gender|sex/), address: col(/address/), hireDate: col(/hire|start date|employed since/),
    emergencyName: col(/emergency( contact)?( name)?$/), emergencyPhone: col(/emergency.*(phone|number)/), notes: col(/note/) };
  if (C.name < 0) return null;
  const out = [];
  for (const r of rows.slice(1)) {
    const g = (k) => (C[k] >= 0 ? String(r[C[k]] ?? "").trim() : "");
    const name = g("name"); if (!name) continue;
    const e = { name };
    const pay = g("payRate").replace(/[$,\s]|\/h(ou)?r/gi, ""); if (pay !== "" && !isNaN(+pay) && +pay > 0) e.payRate = Math.round(+pay * 100) / 100;   // 0 or blank = no rate set
    else if (C.payRate >= 0) e._noPay = true;
    ["phone", "clientPhone", "gasTag", "gender", "address", "emergencyName", "emergencyPhone", "notes"].forEach((k) => { const v = g(k); if (v) e[k] = v; });
    const em = g("email"); if (em) e.email = em.toLowerCase();
    const ins = g("insuredToDrive").toLowerCase(); if (/^(y|yes|true|oui)$/.test(ins)) e.insuredToDrive = true; else if (/^(n|no|false|non)$/.test(ins)) e.insuredToDrive = false;
    const hd = g("hireDate"); if (hd) { const d = new Date(hd); if (/^\d{4}-\d{2}-\d{2}$/.test(hd)) e.hireDate = hd; else if (!isNaN(d)) e.hireDate = dayKey(d); }
    out.push(e);
  }
  return out;
}
function pickEmployeeImport() {
  const f = h("input", { type: "file", accept: ".json,.csv,text/csv,application/json", hidden: "" });
  f.addEventListener("change", async () => {
    const file = f.files && f.files[0]; if (!file) return;
    const text = await file.text();
    if (/\.csv$/i.test(file.name) || !/^\s*\{/.test(text)) {
      const list = employeesFromCsv(text);
      if (!list || !list.length) { toast("Couldn't read that spreadsheet. It needs a Name column (and e.g. Hourly pay).", 5000); return; }
      previewEmployeeImport({ kind: "employees", source: file.name, employees: list }); return;
    }
    let data; try { data = JSON.parse(text); } catch (x) { toast("That isn't an employee import file."); return; }
    if (!data || data.kind !== "employees" || !Array.isArray(data.employees)) { toast("That isn't an employee import file."); return; }
    previewEmployeeImport(data);
  });
  document.body.append(f); f.click(); setTimeout(() => f.remove(), 60e3);
}
function previewEmployeeImport(data) {
  const plan = [], skipped = [], noRate = [];
  for (const raw of data.employees) {
    const name = String(raw.name || "").trim(); if (!name) continue;
    const em = (raw.email || "").toLowerCase();
    const ex = S.employees.find((e) => em && (e.email || "").toLowerCase() === em) || S.employees.find((e) => normName(e.name) === normName(name));
    if (raw._noPay) { if (!ex) { skipped.push(name + " (not in Employees, no rate)"); continue; } noRate.push(name); }
    const patch = {};
    EMP_IMPORT_FIELDS.forEach((k) => { if (raw[k] !== undefined && raw[k] !== "" && raw[k] !== null && (!ex || String(ex[k] ?? "") !== String(raw[k]))) patch[k] = raw[k]; });
    let userUid = ex ? ex.userUid || "" : "";
    if (!userUid) { const u = S.users.find((u) => normName(u.name) === normName(name) && !S.employees.some((e) => e.userUid === u.id)); if (u) { userUid = u.id; patch.userUid = u.id; if (!ex) patch.crewId = u.crewId || ""; } }
    plan.push({ name, ex, patch, changes: Object.keys(patch) });
  }
  const adds = plan.filter((p) => !p.ex), upd = plan.filter((p) => p.ex && p.changes.length), same = plan.filter((p) => p.ex && !p.changes.length);
  const label = { phone: "cell", clientPhone: "client phone", email: "email", gasTag: "fuel tag", insuredToDrive: "insured to drive", userUid: "app account", crewId: "crew", payRate: "hourly pay", hireDate: "hire date", emergencyName: "emergency contact", emergencyPhone: "emergency phone" };
  const list = h("div", { class: "rows" });
  plan.forEach((p) => list.append(h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, p.name),
    el("small", null, !p.ex ? [p.patch.payRate != null ? money(p.patch.payRate) + "/hr" : "", p.patch.email, p.patch.phone, p.patch.gasTag ? "fuel tag " + p.patch.gasTag : "", p.patch.userUid ? "linked to app account" : ""].filter(Boolean).join(" · ") || "Name only" : p.changes.length ? "Updates: " + p.changes.map((k) => k === "payRate" ? `hourly pay ${p.ex.payRate != null ? money(p.ex.payRate) + " → " : ""}${money(p.patch.payRate)}` : label[k] || k).join(", ") : "Already up to date")),
    el("span", "tag " + (!p.ex ? "acc" : p.changes.length ? "low" : ""), !p.ex ? "New" : p.changes.length ? "Update" : "Same"))));
  openSheet([h("h2", { text: "Import employees" }), h("p", { class: "note", text: data.source ? "From " + data.source : "" }),
    h("div", { class: "summary cl-sum" }, h("div", {}, el("div", "k", "New"), el("div", "v", String(adds.length))), h("div", {}, el("div", "k", "Updated"), el("div", "v", String(upd.length))), h("div", {}, el("div", "k", "Same"), el("div", "v", String(same.length)))),
    h("p", { class: "note", text: "People already in Employees are matched by email or name. Only the details in the file are changed; nothing else on their profile is touched or removed." }),
    noRate.length ? h("p", { class: "note", text: `No rate in the file (0 or blank), so their pay is left as it is: ${noRate.join(", ")}.` }) : null,
    skipped.length ? h("p", { class: "note", text: `Not added: ${skipped.join(", ")}.` }) : null,
    list,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"),
      h("button", { class: "primary", type: "button", disabled: adds.length + upd.length ? null : "", onclick: () => {
        const b = fb.writeBatch(db);
        adds.forEach((p) => b.set(newRef("employees"), Object.assign({ name: p.name, active: true, crewId: "", skills: {}, certs: [], jobs: [], timeOff: [], bonuses: [], createdAt: Date.now(), updatedAt: Date.now() }, p.patch)));
        upd.forEach((p) => b.update(ref("employees", p.ex.id), Object.assign({ updatedAt: Date.now() }, p.patch)));
        commit(b, "Couldn't import."); closeSheet(); toast(`Imported: ${adds.length} new, ${upd.length} updated`);
      } }, `Import ${adds.length + upd.length}`))]);
}

// ---------- Employee profile / stat sheet ----------
function renderEmployee(view, e) {
  $("viewTitle").textContent = "Employee";
  view.replaceChildren();
  const s = empStats(e); const c = empCrew(e);
  const back = h("button", { class: "linkish sds-back", type: "button", onclick: () => { S.empId = null; render(); } }, "‹ All employees");
  const head = h("section", { class: "emp-head" }, avatar(e, "lg"),
    h("div", { class: "emp-hmain" }, h("h2", { text: e.name }),
      el("div", "t2", [e.gender, c ? c.name : "No crew", empDivision(e)].filter(Boolean).join(" · ")),
      el("div", "t2", e.hireDate ? `Employed ${tenure(e.hireDate)} · since ${fmtDay(e.hireDate, { month: "short", day: "numeric", year: "numeric" })}` : "Hire date not set"),
      h("div", { class: "emp-tags" }, e.active === false ? el("span", "tag out", "Former") : null, e.gasTag ? el("span", "tag", "Gas tag " + e.gasTag) : null, e.payRate != null ? el("span", "tag acc", money(e.payRate) + "/hr") : null, e.userUid ? el("span", "tag ok", "App account") : null,
        e.insuredToDrive === true ? el("span", "tag ok", "Insured to drive") : e.insuredToDrive === false ? el("span", "tag low", "Not insured to drive") : null)),
    h("button", { class: "secondary", type: "button", onclick: () => openEmployeeForm(e) }, "Edit"));
  const tile = (k, v, sub, cls) => h("div", { class: "emp-tile " + (cls || "") }, el("div", "k", k), el("div", "v", v), sub ? el("div", "t2", sub) : null);
  const clCls = s.cl && s.cl.rate != null ? (s.cl.rate >= 90 ? "ok" : s.cl.rate >= 60 ? "low" : "out") : "";
  const tiles = h("div", { class: "emp-tiles" },
    tile("Lifetime job value", money(s.value), `${s.jobs} job${s.jobs === 1 ? "" : "s"} completed`),
    s.isLabr ? tile("Labour (earned)", money(s.earned, 0), "on jobs · counts in the foreman's labour %", "")
      : tile("Labour cost", s.labourPct == null ? "–" : s.labourPct + "%", s.absorbed > 0 ? `of job value · includes ${money(s.absorbed, 0)} of labourers` : "of job value", s.labourPct == null ? "" : s.labourPct <= 25 ? "ok" : s.labourPct <= 40 ? "low" : "out"),
    tile("Checklist", s.cl && s.cl.rate != null ? s.cl.rate + "%" : "–", s.cl ? `${s.cl.done} of ${s.cl.exp} done (30 days)` : e.userUid ? "No checklists" : "No app account linked", clCls),
    tile("Sick days", String(s.sickYr), `this year · ${s.sickAll} total`),
    tile("Vacation days", String(s.vacYr), `this year · ${s.vacAll} total`),
    tile("Bonuses", String(s.bonusN), `${money(s.bonusTotal)} total · ${money(s.bonusYr)} this year`),
    (() => { if (!e.userUid) return tile("Damage & warranty", "–", "No app account linked"); const d = dmgStats(e.userUid); return tile("Damage & warranty", money(d.cost, 0), `${d.dN} damage · ${d.wN} warranty at fault`, d.n ? "out" : "ok"); })());
  // skills
  const skills = h("div", { class: "emp-skills" });
  hrSkills().forEach((k) => { const v = (e.skills || {})[k] || 0;
    skills.append(h("div", { class: "sk-row" }, el("span", "sk-name", k), skillDots(v, (n) => empSave(e.id, { skills: Object.assign({}, e.skills, { [k]: n }) })), el("span", "sk-v", v ? v + "/5" : "–"))); });
  // certifications
  const certs = h("div", { class: "rows" });
  (e.certs || []).slice().sort((a, b) => (a.expires || "9").localeCompare(b.expires || "9")).forEach((x) => { const st = certState(x);
    certs.append(h("button", { class: "row cl-hrow", type: "button", onclick: () => openCertForm(e, x) }, h("span", { class: "sds-row-main" }, el("b", null, x.name), el("small", null, [x.number ? "#" + x.number : "", x.issued ? "Issued " + fmtDay(x.issued, { month: "short", day: "numeric", year: "numeric" }) : "", x.expires ? "Expires " + fmtDay(x.expires, { month: "short", day: "numeric", year: "numeric" }) : "No expiry"].filter(Boolean).join(" · "))), st ? el("span", "tag " + st.cls, st.text) : null, el("span", "chev", "›"))); });
  // contact
  const kv = h("dl", { class: "kv" });
  const add = (k, v, href) => { if (v) kv.append(h("dt", { text: k }), h("dd", {}, href ? h("a", { href, text: v }) : v)); };
  add("Cell", e.phone, e.phone ? "tel:" + e.phone.replace(/[^\d+]/g, "") : null);
  add("Phone for clients", e.clientPhone, e.clientPhone ? "tel:" + e.clientPhone.replace(/[^\d+]/g, "") : null); add("Email", e.email, e.email ? "mailto:" + e.email : null); add("Address", e.address);
  add("Emergency contact", [e.emergencyName, e.emergencyPhone].filter(Boolean).join(" · ")); add("Notes", e.notes);
  // records
  const tab = S.empTab || "jobs";
  const seg = h("div", { class: "seg" });
  [["jobs", `Jobs (${(e.jobs || []).length})`], ["off", `Time off (${(e.timeOff || []).length})`], ["bonus", `Bonuses (${(e.bonuses || []).length})`], ["bank", `Banked hours (${prH(bankBalance(e))})`]].forEach(([k, l]) => seg.append(h("button", { class: "chip", type: "button", "aria-pressed": String(tab === k), onclick: () => { S.empTab = k; render(); } }, l)));
  const rec = h("div", { class: "rows" });
  const recRow = (main, sub, right, onclick) => h("button", { class: "row cl-hrow", type: "button", onclick }, h("span", { class: "sds-row-main" }, el("b", null, main), el("small", null, sub)), right ? el("span", "emp-rv", right) : null, el("span", "chev", "›"));
  if (tab === "jobs") (e.jobs || []).slice().sort((a, b) => (b.date || "").localeCompare(a.date || "")).forEach((j) => rec.append(recRow(j.job || "Job", [fmtDay(j.date, { month: "short", day: "numeric", year: "numeric" }), j.hours ? j.hours + " h" : "", j.hours && num(j.value) ? Math.round(1000 * num(j.hours) * num(j.rate != null ? j.rate : e.payRate) / num(j.value)) / 10 + "% labour" : ""].filter(Boolean).join(" · "), money(num(j.value)), () => openLogForm(e, "jobs", j))));
  if (tab === "off") (e.timeOff || []).slice().sort((a, b) => (b.start || "").localeCompare(a.start || "")).forEach((o) => rec.append(recRow(o.type === "sick" ? "Sick" : "Vacation", [fmtDay(o.start, { month: "short", day: "numeric", year: "numeric" }), o.note].filter(Boolean).join(" · "), `${o.days} day${num(o.days) === 1 ? "" : "s"}`, () => openLogForm(e, "timeOff", o))));
  if (tab === "bonus") (e.bonuses || []).slice().sort((a, b) => (b.date || "").localeCompare(a.date || "")).forEach((x) => rec.append(recRow(x.reason || "Bonus", fmtDay(x.date, { month: "short", day: "numeric", year: "numeric" }), money(num(x.amount)), () => openLogForm(e, "bonuses", x))));
  if (tab === "bank") (e.bank || []).slice().sort((a, b) => (b.date || "").localeCompare(a.date || "")).forEach((x) => rec.append(recRow((BANK_TYPES.find((t) => t[0] === x.type) || [, "Banked"])[1], [fmtDay(x.date, { month: "short", day: "numeric", year: "numeric" }), x.note].filter(Boolean).join(" · "), (x.type === "bank" ? "+" : "−") + prH(x.hours), () => openLogForm(e, "bank", x))));
  const addLbl = { jobs: "+ Add completed job", off: "+ Add sick / vacation days", bonus: "+ Add bonus", bank: "+ Add banked hours" }[tab];
  const shared = e.gasTag ? S.employees.filter((x) => x.id !== e.id && x.active !== false && x.gasTag === e.gasTag) : [];
  view.append(back, head, shared.length ? h("p", { class: "note warn-note", text: `Fuel tag ${e.gasTag} is also listed for ${shared.map((x) => x.name).join(", ")}.` }) : null, el("div", "section-title", "Stat sheet"), tiles,
    el("div", "section-title", "Skills by type of job"), skills,
    h("div", { class: "emp-sec" }, el("div", "section-title", "Certifications"), h("button", { class: "linkish", type: "button", onclick: () => openCertForm(e, null) }, "+ Add")),
    (e.certs || []).length ? certs : h("p", { class: "note", text: "None yet. Add Working at Heights, WHMIS, First Aid, licences…" }),
    el("div", "section-title", "Contact"), kv.children.length ? kv : h("p", { class: "note", text: "No contact info yet. Tap Edit." }),
    el("div", "section-title", "Records"), seg, rec.children.length ? rec : h("p", { class: "note", text: "Nothing recorded yet." }),
    h("button", { class: "secondary emp-add", type: "button", onclick: () => openLogForm(e, { jobs: "jobs", off: "timeOff", bonus: "bonuses", bank: "bank" }[tab], null) }, addLbl));
}
function field(label, input, cls) { return h("label", { class: cls || "" }, label, input); }
function inp(type, val, attrs) { const i = h("input", Object.assign({ type }, attrs || {})); if (val != null) i.value = val; return i; }
function openEmployeeForm(e) {
  let photo = e ? e.photo || null : null;
  const pv = h("div", { class: "emp-photo" });
  const showP = () => { pv.replaceChildren(photo ? h("img", { src: photo, alt: "" }) : el("span", null, "No photo")); };
  const file = h("input", { type: "file", accept: "image/*", hidden: "" });
  file.addEventListener("change", async () => { const fl = file.files && file.files[0]; file.value = ""; if (!fl) return; try { photo = await shrinkImage(fl, 480); showP(); } catch (x) { toast("Couldn't read that photo."); } });
  showP();
  const name = inp("text", e && e.name, { maxlength: "80" });
  const gender = h("select", {}, h("option", { value: "" }, "—"), ...GENDERS.map((g) => h("option", { value: g, selected: e && e.gender === g }, g)));
  const clientPhone = inp("tel", e && e.clientPhone, { maxlength: "30" });
  const insured = h("select", {}, h("option", { value: "" }, "—"), h("option", { value: "yes", selected: e && e.insuredToDrive === true }, "Yes"), h("option", { value: "no", selected: e && e.insuredToDrive === false }, "No"));
  const phone = inp("tel", e && e.phone, { maxlength: "30" }), email = inp("email", e && e.email, { maxlength: "100" }), address = inp("text", e && e.address, { maxlength: "200" });
  const ecn = inp("text", e && e.emergencyName, { maxlength: "80", placeholder: "Name and relationship" }), ecp = inp("tel", e && e.emergencyPhone, { maxlength: "30" });
  const gas = inp("text", e && e.gasTag, { maxlength: "40" }), hire = inp("date", e && e.hireDate), pay = inp("number", e && e.payRate, { min: "0", step: "0.01", inputmode: "decimal" });
  const crew = h("select", {}, h("option", { value: "" }, "No crew"), ...S.crews.filter((c) => c.active !== false || (e && e.crewId === c.id)).map((c) => h("option", { value: c.id, selected: e && e.crewId === c.id }, c.name + (c.division ? " · " + c.division : ""))));
  const acct = h("select", {}, h("option", { value: "" }, "Not linked"), ...S.users.filter((u) => (e && e.userUid === u.id) || !S.employees.some((x) => x.userUid === u.id)).map((u) => h("option", { value: u.id, selected: e && e.userUid === u.id }, `${u.name} (${ROLE_LABEL[u.role]})`)));
  const notes = h("textarea", { rows: "2", maxlength: "1000" }); notes.value = (e && e.notes) || "";
  const active = h("input", { type: "checkbox", checked: !e || e.active !== false });
  const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: e ? "Edit employee" : "Add employee" }),
    h("div", { class: "emp-photo-row" }, pv, h("div", { class: "btn-row" }, h("button", { class: "secondary", type: "button", onclick: () => file.click() }, photo ? "Change photo" : "Add photo"), h("button", { class: "linkish", type: "button", onclick: () => { photo = null; showP(); } }, "Remove")), file),
    h("div", { class: "fields" },
      field("Name", name, "full"), field("Gender", gender), field("Hire date", hire),
      field("Cell", phone), field("Phone for clients", clientPhone), field("Email", email), field("Insured to drive ProCore vehicles", insured), field("Address", address, "full"),
      field("Emergency contact", ecn), field("Emergency phone", ecp),
      field("Gas tag ID", gas), field("Hourly pay (CAD $)", pay),
      field("Crew", crew), field("App account", acct),
      field("Notes", notes, "full"), h("label", { class: "check full" }, active, " Currently employed")),
    h("p", { class: "note", text: "Pay, contact details and records are only visible to admins." }), err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
      if (!name.value.trim()) { err.textContent = "Enter a name."; err.hidden = false; return; }
      const data = { name: name.value.trim(), gender: gender.value, phone: phone.value.trim(), clientPhone: clientPhone.value.trim(), insuredToDrive: insured.value === "" ? null : insured.value === "yes", email: email.value.trim(), address: address.value.trim(), emergencyName: ecn.value.trim(), emergencyPhone: ecp.value.trim(),
        gasTag: gas.value.trim(), hireDate: hire.value, payRate: pay.value === "" ? null : Math.max(0, num(pay.value)), crewId: crew.value, userUid: acct.value, notes: notes.value.trim(), active: active.checked, photo, updatedAt: Date.now() };
      try {
        if (data.userUid && S.users.some((u) => u.id === data.userUid && (u.crewId || "") !== data.crewId)) await fb.updateDoc(ref("users", data.userUid), { crewId: data.crewId }).catch(() => {});
        if (e) await fb.updateDoc(ref("employees", e.id), data);
        else { const r = newRef("employees"); await fb.setDoc(r, Object.assign({ skills: {}, certs: [], jobs: [], timeOff: [], bonuses: [], createdAt: Date.now() }, data)); S.empId = r.id; }
        closeSheet(); toast(e ? "Saved" : "Added " + data.name); render();
      } catch (x) { err.textContent = errText(x); err.hidden = false; }
    } }, e ? "Save" : "Add employee"))]);
  if (!e) setTimeout(() => name.focus(), 60);
}
function openCertForm(e, c) {
  const name = inp("text", c && c.name, { maxlength: "80", list: "certList" });
  const dl = h("datalist", { id: "certList" }, ...["Working at Heights", "WHMIS", "First Aid / CPR", "Confined Space", "Fall Arrest", "Forklift", "Skid Steer / Excavator", "G Driver's Licence", "DZ Licence", "Ontario Basic Health & Safety"].map((v) => h("option", { value: v })));
  const number = inp("text", c && c.number, { maxlength: "60" }), issued = inp("date", c && c.issued), expires = inp("date", c && c.expires);
  const save = (certs) => empSave(e.id, { certs }).then(() => { closeSheet(); render(); });
  openSheet([h("h2", { text: c ? "Edit certification" : "Add certification" }), dl,
    h("div", { class: "fields" }, field("Certification", name, "full"), field("Certificate / licence #", number, "full"), field("Issued", issued), field("Expires", expires)),
    h("p", { class: "note", text: "Leave Expires empty if it doesn't expire. Expired and soon-to-expire certifications are flagged." }),
    h("div", { class: "actions" }, c ? h("button", { class: "danger", type: "button", onclick: () => save((e.certs || []).filter((x) => x.id !== c.id)) }, "Delete") : null,
      h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"),
      h("button", { class: "primary", type: "button", onclick: () => {
        if (!name.value.trim()) return toast("Enter the certification.");
        const x = { id: c ? c.id : hrId(), name: name.value.trim(), number: number.value.trim(), issued: issued.value, expires: expires.value };
        save(c ? (e.certs || []).map((y) => (y.id === c.id ? x : y)) : (e.certs || []).concat(x));
      } }, "Save"))]);
}
function openLogForm(e, kind, x) {
  const today = dayKey();
  let fields, read, title;
  if (kind === "jobs") {
    const job = inp("text", x ? x.job : "", { maxlength: "100", placeholder: "Job / PO or address", list: "jobList" });
    const jl = h("datalist", { id: "jobList" }, ...S.jobs.map((j) => h("option", { value: j.name })));
    const date = inp("date", x ? x.date : today), value = inp("number", x ? x.value : "", { min: "0", step: "0.01", inputmode: "decimal" }), hours = inp("number", x ? x.hours : "", { min: "0", step: "0.25", inputmode: "decimal" });
    title = "Completed job"; fields = [jl, field("Job", job, "full"), field("Date completed", date), field("Job value (CAD $)", value), field("Hours worked by this employee", hours, "full")];
    read = () => (job.value.trim() ? { job: job.value.trim(), date: date.value || today, value: Math.max(0, num(value.value)), hours: Math.max(0, num(hours.value)), rate: x && x.rate != null ? x.rate : e.payRate ?? null } : null);
  } else if (kind === "timeOff") {
    const type = h("select", {}, h("option", { value: "sick", selected: x && x.type === "sick" }, "Sick"), h("option", { value: "vacation", selected: x && x.type === "vacation" }, "Vacation"));
    const start = inp("date", x ? x.start : today), days = inp("number", x ? x.days : 1, { min: "0.5", step: "0.5", inputmode: "decimal" }), note = inp("text", x ? x.note : "", { maxlength: "120" });
    title = "Sick / vacation days"; fields = [field("Type", type), field("First day", start), field("Number of days", days), field("Note", note)];
    read = () => (num(days.value) > 0 ? { type: type.value, start: start.value || today, days: num(days.value), note: note.value.trim() } : null);
  } else if (kind === "bank") {
    const type = h("select", {}, ...BANK_TYPES.map(([k, l]) => h("option", { value: k, selected: (x ? x.type : "bank") === k }, l)));
    const date = inp("date", x ? x.date : today), hours = inp("number", x ? x.hours : "", { min: "0.25", step: "0.25", inputmode: "decimal" }), note = inp("text", x ? x.note : "", { maxlength: "120", placeholder: "e.g. Saturday pour at 25-310" });
    title = "Banked hours"; fields = [field("What happened", type, "full"), field("Date", date), field("Hours", hours), field("Note", note, "full"), h("p", { class: "note full", text: `Balance now: ${prH(bankBalance(e))}` })];
    read = () => (num(hours.value) > 0 ? { type: type.value, date: date.value || today, hours: Math.round(num(hours.value) * 100) / 100, note: note.value.trim() } : null);
  } else {
    const date = inp("date", x ? x.date : today), amount = inp("number", x ? x.amount : "", { min: "0", step: "0.01", inputmode: "decimal" }), reason = inp("text", x ? x.reason : "", { maxlength: "120", placeholder: "e.g. Safety record, job finished early" });
    title = "Bonus"; fields = [field("Date", date), field("Amount (CAD $)", amount), field("Reason", reason, "full")];
    read = () => (num(amount.value) > 0 ? { date: date.value || today, amount: num(amount.value), reason: reason.value.trim() } : null);
  }
  const list = e[kind] || [];
  const save = (arr) => empSave(e.id, { [kind]: arr }).then(() => { closeSheet(); render(); });
  openSheet([h("h2", { text: (x ? "Edit " : "Add ") + title.toLowerCase() }), h("p", { class: "note", text: e.name }), h("div", { class: "fields" }, ...fields),
    h("div", { class: "actions" }, x ? h("button", { class: "danger", type: "button", onclick: () => save(list.filter((y) => y.id !== x.id)) }, "Delete") : null,
      h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"),
      h("button", { class: "primary", type: "button", onclick: () => { const v = read(); if (!v) return toast("Fill in the details first."); v.id = x ? x.id : hrId(); save(x ? list.map((y) => (y.id === x.id ? v : y)) : list.concat(v)); } }, "Save"))]);
}

// ---------- Crews ----------
function renderCrews(view) {
  $("viewTitle").textContent = "Crews";
  view.replaceChildren();
  const divs = [...new Set([...(hrSet().divisions || []), ...S.crews.map((c) => c.division).filter(Boolean)])].sort();
  const f = S.crewFilter || "all";
  const chips = h("div", { class: "chips" });
  [["all", "All"], ...divs.map((d) => [d, d]), ["none", "No division"], ["inactive", "Inactive"]].forEach(([k, l]) => chips.append(h("button", { class: "chip", type: "button", "aria-pressed": String(f === k), onclick: () => { S.crewFilter = k; render(); } }, l)));
  const crews = S.crews.filter((c) => (f === "inactive" ? c.active === false : c.active !== false) && (f === "all" || f === "inactive" || (f === "none" ? !c.division : c.division === f)));
  const list = h("div", { class: "crew-list" });
  crews.forEach((c) => {
    const fm = S.users.find((u) => u.id === c.foremanUid); const tr = S.trucks.find((t) => t.id === c.truckId);
    const members = S.employees.filter((e) => e.crewId === c.id && e.active !== false);
    const fe = fm && S.employees.find((e) => e.userUid === fm.id);
    list.append(h("button", { class: "crew-card", type: "button", onclick: () => openCrewForm(c) },
      h("div", { class: "crew-top" }, h("b", { class: "crew-name", text: c.name }), c.division ? el("span", "tag acc", c.division) : el("span", "tag", "No division")),
      h("div", { class: "crew-kv" },
        h("div", {}, el("span", "k", "Foreman"), h("span", { class: "crew-fm" }, fe ? avatar(fe, "sm") : null, el("span", null, fm ? fm.name : "Not set"))),
        h("div", {}, el("span", "k", "Truck"), el("span", null, tr ? tr.name + (tr.plate ? " · " + tr.plate : "") : "Not set"))),
      h("div", { class: "crew-members" }, ...members.slice(0, 8).map((e) => avatar(e, "sm")), el("span", "t2", members.length ? `${members.length} member${members.length === 1 ? "" : "s"}` : "No members yet"))));
  });
  if (!crews.length) list.append(h("p", { class: "note", text: S.crews.length ? "No crews here." : "No crews yet." }));
  view.append(h("div", { class: "emp-tools" }, h("div", { class: "cl-big" }, `${S.crews.filter((c) => c.active !== false).length} crews`), h("button", { class: "primary", type: "button", onclick: () => openCrewForm(null) }, "+ New crew")), chips, list,
    h("div", { class: "btn-row emp-foot" }, h("button", { class: "secondary", type: "button", onclick: openDivisions }, "Divisions")));
}
function openDivisions() {
  const ta = h("textarea", { rows: "6" }); ta.value = (hrSet().divisions || []).join("\n");
  openSheet([h("h2", { text: "Divisions" }), h("p", { class: "note", text: "One per line, e.g. Residential, Commercial, Waterproofing, Ottawa East. Crews are tagged with a division." }), ta,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
      const divisions = [...new Set(ta.value.split("\n").map((s) => s.trim()).filter(Boolean))];
      await fb.setDoc(ref("hrSettings", "main"), Object.assign({}, hrSet(), { divisions, updatedAt: Date.now() })).catch((x) => toast(errText(x))); closeSheet(); toast("Saved");
    } }, "Save"))]);
}
function openCrewForm(c) {
  const name = inp("text", c && c.name, { maxlength: "60", placeholder: "e.g. Crew A, Underpinning crew" });
  const divs = [...new Set([...(hrSet().divisions || []), ...S.crews.map((x) => x.division).filter(Boolean)])].sort();
  const div = h("select", {}, h("option", { value: "" }, "No division"), ...divs.map((d) => h("option", { value: d, selected: c && c.division === d }, d)), h("option", { value: "__new" }, "+ New division…"));
  const newDiv = inp("text", "", { maxlength: "40", placeholder: "New division name", hidden: "" });
  div.addEventListener("change", () => { newDiv.hidden = div.value !== "__new"; if (!newDiv.hidden) newDiv.focus(); });
  const fms = S.users.filter((u) => u.active !== false && (u.role === "foreman" || u.role === "admin" || (c && c.foremanUid === u.id)));
  const fm = h("select", {}, h("option", { value: "" }, "Not set"), ...fms.map((u) => h("option", { value: u.id, selected: c && c.foremanUid === u.id }, `${u.name} (${ROLE_LABEL[u.role]})`)));
  const tr = h("select", {}, h("option", { value: "" }, "Not set"), ...S.trucks.filter((t) => t.active !== false || (c && c.truckId === t.id)).map((t) => h("option", { value: t.id, selected: c && c.truckId === t.id }, t.name + (t.plate ? " · " + t.plate : ""))));
  const sel = new Set(S.employees.filter((e) => c && e.crewId === c.id).map((e) => e.id));
  const mem = h("div", { class: "cl-roles" });
  S.employees.filter((e) => e.active !== false).forEach((e) => { const other = e.crewId && (!c || e.crewId !== c.id) ? empCrew(e) : null;
    mem.append(h("button", { type: "button", class: "chip", "aria-pressed": String(sel.has(e.id)), title: other ? "Now on " + other.name : null, onclick: (ev) => { sel.has(e.id) ? sel.delete(e.id) : sel.add(e.id); ev.currentTarget.setAttribute("aria-pressed", String(sel.has(e.id))); } }, e.name + (other ? ` (${other.name})` : ""))); });
  const active = h("input", { type: "checkbox", checked: !c || c.active !== false });
  const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: c ? "Edit crew" : "New crew" }),
    h("div", { class: "fields" }, field("Crew name", name, "full"), h("label", { class: "full" }, "Division", div, newDiv), field("Foreman", fm), field("Truck", tr)),
    el("div", "section-title", "Members"), S.employees.length ? mem : h("p", { class: "note", text: "Add employees in Employees first, then pick them here." }),
    h("label", { class: "check" }, active, " Active crew"), err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
      if (!name.value.trim()) { err.textContent = "Enter a crew name."; err.hidden = false; return; }
      let division = div.value === "__new" ? newDiv.value.trim() : div.value;
      const u = S.users.find((x) => x.id === fm.value); const t = S.trucks.find((x) => x.id === tr.value);
      const data = { name: name.value.trim(), division, foremanUid: fm.value, foremanName: u ? u.name : "", truckId: tr.value, truckName: t ? t.name : "", active: active.checked, updatedAt: Date.now() };
      const b = fb.writeBatch(db); const r = c ? ref("crews", c.id) : newRef("crews");
      if (c) b.update(r, data); else b.set(r, Object.assign({ createdAt: Date.now() }, data));
      // The crew's truck goes to the foreman (they see it under My Truck and can do its circle checks).
      if (t && u && t.assignedUid !== u.id) b.update(ref("trucks", t.id), { assignedUid: u.id, assignedName: u.name, updatedAt: Date.now() });
      // Keep the person's app account on the same crew (it's what checkouts use).
      const syncUser = (e, crewId) => { if (e.userUid && S.users.some((u) => u.id === e.userUid)) b.update(ref("users", e.userUid), { crewId }); };
      const fmEmp = u && empForUser(u);   // the foreman is on their own crew (file matched by link, or by name and linked now)
      if (fmEmp && fmEmp.active !== false) { sel.add(fmEmp.id); if (!fmEmp.userUid) b.update(ref("employees", fmEmp.id), { userUid: u.id, updatedAt: Date.now() }); }
      if (u && u.crewId !== r.id) b.update(ref("users", u.id), { crewId: r.id });
      S.employees.forEach((e) => { if (sel.has(e.id) && e.crewId !== r.id) { b.update(ref("employees", e.id), { crewId: r.id, updatedAt: Date.now() }); syncUser(e, r.id); } else if (!sel.has(e.id) && c && e.crewId === c.id) { b.update(ref("employees", e.id), { crewId: "", updatedAt: Date.now() }); syncUser(e, ""); } });
      if (division && !(hrSet().divisions || []).includes(division)) b.set(ref("hrSettings", "main"), Object.assign({}, hrSet(), { divisions: (hrSet().divisions || []).concat(division) }));
      await commit(b, "Couldn't save the crew."); closeSheet(); toast(c ? "Saved" : "Added " + data.name);
    } }, c ? "Save" : "Create crew"))]);
  if (!c) setTimeout(() => name.focus(), 60);
}

/* ================================================================
   ProCore Alerts. Admins post company alerts (alerts/{id}). Everyone the
   alert is for must read and sign it before they can keep using the app;
   the signed copy is kept on their account (alertSigns/{alertId}_{uid}).
   The bell at the top lists every alert and each person's signed copies.
   ================================================================ */
const ALERT_CATS = ["Safety", "Policy", "Operations", "Equipment", "Vehicles", "HR", "General"];
const ALERT_STATEMENT = "I have read and understand this ProCore alert, and I will follow it.";
const alertSignId = (alertId, uid) => `${alertId}_${uid}`;
const alertForMe = (a) => a && a.active !== false && (!a.roles || !a.roles.length || a.roles.includes(S.me.role));
const mySign = (a) => S.alertSigns.find((s) => s.alertId === a.id && s.uid === S.user.uid);
const alertsPending = () => (S.me && S.alertsLoaded && S.alertSignsLoaded ? S.alerts.filter((a) => alertForMe(a) && a.createdByUid !== S.user.uid && !mySign(a)).sort((a, b) => a.createdAt - b.createdAt) : []);
function startAlertData() {
  listen(fb.query(col("alerts"), fb.orderBy("createdAt", "desc"), fb.limit(300)), (s) => { S.alerts = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); S.alertsLoaded = true; alertBadge(); alertsMaybeForce(); });
  listen(fb.query(col("alertSigns"), fb.where("uid", "==", S.user.uid)), (s) => { S.alertSigns = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); S.alertSignsLoaded = true; alertBadge(); alertsMaybeForce(); });
}
function alertBadge() {
  const b = $("alertBtn"); if (!b) return;
  const n = alertsPending().length;
  let dot = b.querySelector(".badge"); if (dot) dot.remove();
  if (n) b.append(el("span", "badge", String(n)));
  b.classList.toggle("has-alert", !!n);
}
const fmtWhen = (ms) => new Date(ms).toLocaleString("en-CA", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
function alertBody(a) {
  return h("div", { class: "pa-body" },
    h("div", { class: "pa-meta" }, el("span", "tag " + (a.urgent ? "out" : "acc"), a.urgent ? "Urgent" : (a.category || "General")), a.urgent && a.category ? el("span", "tag", a.category) : null,
      el("span", "t2", `${a.number ? a.number + " · " : ""}Issued ${fmtWhen(a.createdAt)} by ${a.createdByName || "ProCore"}`)),
    h("h2", { class: "pa-title", text: a.title }),
    a.photo ? h("img", { class: "pa-photo", src: a.photo, alt: "Picture for this alert" }) : null,
    ...String(a.body || "").split(/\n{2,}/).map((p) => h("p", { text: p })));
}

// ---- Forced read-and-sign: shown on open (and on coming back) until every alert for you is signed.
function alertsMaybeForce() {
  if (!S.me || $("app").hidden || $("palert") || $("pwu")) return;
  const pending = alertsPending(); if (!pending.length) return;
  if ($("eula") || $("splash")) { setTimeout(alertsMaybeForce, 1500); return; }
  closeSheet(); showAlertGate(pending);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") setTimeout(alertsMaybeForce, 800); });
function showAlertGate(pending) {
  const a = pending[0];
  const box = h("div", { id: "palert", class: "eula palert", role: "dialog", "aria-modal": "true", "aria-label": "ProCore alert" });
  const scroll = h("div", { class: "eula-text pa-scroll" }, alertBody(a), h("div", { class: "pa-end", text: "— End of alert —" }));
  const chk = h("input", { type: "checkbox", disabled: true });
  const hint = h("p", { class: "eula-hint", text: "Read to the end of the alert to sign it." });
  const sig = signaturePad();
  const err = h("div", { class: "error", hidden: "" });
  const sign = h("button", { class: "primary", type: "button", disabled: true }, pending.length > 1 ? "Sign & next alert" : "Sign & continue");
  const ready = () => { sign.disabled = !chk.checked; };
  chk.addEventListener("change", ready);
  const toSign = h("button", { class: "primary", type: "button", disabled: true }, "I've read it · sign ›");
  const reachedEnd = () => { if (scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 24) { toSign.disabled = false; chk.disabled = false; hint.textContent = "You've reached the end. Tap to sign."; } };
  scroll.addEventListener("scroll", reachedEnd, { passive: true });
  sign.onclick = () => {
    if (sig.isEmpty()) { err.textContent = "Sign in the box first."; err.hidden = false; return; }
    sign.disabled = true; sign.textContent = "Saving…";
    const doc = { alertId: a.id, uid: S.user.uid, name: S.me.name || "", username: S.me.username || "", role: S.me.role,
      title: a.title || "", body: a.body || "", category: a.category || "", urgent: !!a.urgent, number: a.number || "", alertCreatedAt: a.createdAt || null, alertBy: a.createdByName || "",
      statement: ALERT_STATEMENT, signature: sig.toDataURL(), signedAt: Date.now(), serverAt: fb.serverTimestamp(), device: deviceInfo(), appVersion: APP_VERSION };
    // Saves offline too (it syncs when back online); count it as signed right away.
    fb.setDoc(ref("alertSigns", alertSignId(a.id, S.user.uid)), doc).catch((e) => toast("Your signature didn't save. " + errText(e), 5000));
    S.alertSigns = S.alertSigns.concat(Object.assign({ id: alertSignId(a.id, S.user.uid) }, doc));
    box.remove(); alertBadge();
    const rest = alertsPending();
    if (rest.length) showAlertGate(rest); else { toast("Signed. Thanks for reading it.", 3000); setTimeout(() => clMaybePrompt(), 1500); }
  };
  const out = h("button", { class: "secondary", type: "button", onclick: () => { box.remove(); signOutClean(); } }, "Sign out");
  // Step 1: read the whole alert. Step 2: tick, sign and submit.
  const readFoot = h("div", { class: "eula-foot pa-foot" }, hint, h("div", { class: "actions" }, out, toSign));
  const back = h("button", { class: "secondary", type: "button" }, "‹ Read again");
  const signFoot = h("div", { class: "eula-foot pa-foot pa-signstep", hidden: "" }, h("div", { class: "pa-signtitle" }, el("div", "pa-k", "Sign this alert"), el("b", null, a.title)),
    h("label", { class: "check" }, chk, ALERT_STATEMENT), sig.wrap,
    h("div", { class: "btn-row pa-sigrow" }, h("button", { class: "linkish", type: "button", onclick: () => sig.clear() }, "Clear signature"), el("span", "t2", `Signing as ${S.me.name}`)),
    err, h("div", { class: "actions" }, back, sign));
  toSign.onclick = () => { scroll.hidden = true; readFoot.hidden = true; signFoot.hidden = false; requestAnimationFrame(() => sig.fit()); };
  back.onclick = () => { scroll.hidden = false; readFoot.hidden = false; signFoot.hidden = true; };
  box.append(h("div", { class: "eula-card pa-card" + (a.urgent ? " urgent" : "") },
    h("div", { class: "pa-head" }, alertIcon(), h("div", {}, el("div", "pa-k", "ProCore alert · action required"), el("div", "t2", pending.length > 1 ? `${pending.length} alerts to read and sign` : "Read and sign to continue"))),
    scroll,
    readFoot, signFoot));
  document.body.append(box);
  requestAnimationFrame(reachedEnd);
}
function alertIcon() {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "2"); s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round"); s.setAttribute("aria-hidden", "true");
  s.innerHTML = '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>';
  return s;
}

// ---- The alerts list (bell at the top)
function openAlerts() {
  const mine = S.alerts.filter((a) => !a.roles || !a.roles.length || a.roles.includes(S.me.role) || isAdmin());
  const act = mine.filter((a) => a.active !== false), past = mine.filter((a) => a.active === false);
  const row = (a) => { const s = mySign(a); const forMe = (!a.roles || !a.roles.length || a.roles.includes(S.me.role)) && a.createdByUid !== S.user.uid;
    return h("button", { class: "row cl-hrow pa-row", type: "button", onclick: () => openAlert(a) },
      h("span", { class: "sds-row-main" }, el("b", null, a.title), el("small", null, [a.category, fmtDay(dayKey(new Date(a.createdAt)), { month: "short", day: "numeric", year: "numeric" }), a.number].filter(Boolean).join(" · "))),
      a.urgent ? el("span", "tag out", "Urgent") : null,
      s ? el("span", "tag ok", "Signed") : forMe && a.active !== false ? el("span", "tag low", "To sign") : null, el("span", "chev", "›")); };
  const nodes = [h("div", { class: "sds-title" }, h("h2", { text: "ProCore alerts" }), isAdmin() ? h("button", { class: "primary", type: "button", onclick: openAlertForm }, "+ New alert") : null),
    h("p", { class: "note", text: "Company alerts and notices. New ones must be read and signed before using the app. Your signed copies are kept on your account." })];
  nodes.push(act.length ? h("div", { class: "rows" }, ...act.map(row)) : h("p", { class: "note", text: "No current alerts." }));
  if (past.length) nodes.push(el("div", "section-title", "Past alerts"), h("div", { class: "rows" }, ...past.map(row)));
  const signedCount = S.alertSigns.length;
  if (signedCount) nodes.push(h("p", { class: "note", text: `You've signed ${signedCount} alert${signedCount === 1 ? "" : "s"}.` }));
  nodes.push(h("div", { class: "actions" }, h("button", { class: "primary", type: "button", style: "flex:1", onclick: closeSheet }, "Done")));
  openSheet(nodes);
}
async function openAlert(a) {
  const s = mySign(a);
  const nodes = [h("button", { class: "linkish sds-back", type: "button", onclick: openAlerts }, "‹ All alerts"), alertBody(a)];
  if (s) nodes.push(h("div", { class: "pa-signed" }, el("div", "section-title", "Your signed copy"), el("p", null, s.statement || ALERT_STATEMENT),
    s.signature ? h("img", { class: "pa-sig", src: s.signature, alt: "Your signature" }) : null, el("div", "t2", `Signed by ${s.name} · ${fmtWhen(s.signedAt)}`)));
  else if (alertForMe(a) && a.createdByUid !== S.user.uid) nodes.push(h("button", { class: "primary", type: "button", onclick: () => { closeSheet(); showAlertGate([a]); } }, "Read and sign"));
  let statusBox = null;
  if (isAdmin()) { statusBox = h("div", {}, el("p", "status", "Loading signatures…")); nodes.push(el("div", "section-title", "Who has signed"), statusBox); }
  nodes.push(h("div", { class: "actions" },
    isAdmin() ? h("button", { class: "secondary", type: "button", onclick: async () => { await fb.updateDoc(ref("alerts", a.id), a.active === false ? { active: true, archivedAt: null } : { active: false, archivedAt: Date.now() }).catch((e) => toast(errText(e))); toast(a.active === false ? "Alert is current again" : "Moved to past alerts"); closeSheet(); } }, a.active === false ? "Make current again" : "Archive") : null,
    h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done")));
  openSheet(nodes);
  if (!statusBox) return;
  try {
    const signs = (await fb.getDocs(fb.query(col("alertSigns"), fb.where("alertId", "==", a.id)))).docs.map((d) => d.data());
    const who = S.users.filter((u) => u.active !== false && u.id !== a.createdByUid && (!a.roles || !a.roles.length || a.roles.includes(u.role)));
    const by = new Map(signs.map((x) => [x.uid, x]));
    const done = who.filter((u) => by.has(u.id)), todo = who.filter((u) => !by.has(u.id));
    const r = h("div", { class: "rows" });
    done.sort((x, y) => by.get(x.id).signedAt - by.get(y.id).signedAt).forEach((u) => { const x = by.get(u.id);
      r.append(h("button", { class: "row cl-hrow", type: "button", onclick: () => openSignedCopy(a, x) }, h("span", { class: "sds-row-main" }, el("b", null, u.name), el("small", null, `${ROLE_LABEL[u.role]} · ${fmtWhen(x.signedAt)}`)), el("span", "tag ok", "Signed"), el("span", "chev", "›"))); });
    todo.forEach((u) => r.append(h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, u.name), el("small", null, ROLE_LABEL[u.role] + " · will be asked next time they open the app")), el("span", "tag low", "Not yet"))));
    statusBox.replaceChildren(h("div", { class: "summary cl-sum" }, h("div", {}, el("div", "k", "Signed"), el("div", "v", `${done.length} / ${who.length}`)), h("div", {}, el("div", "k", "Waiting"), el("div", "v", String(todo.length)))),
      r, h("button", { class: "secondary", type: "button", onclick: () => exportAlertSigns(a, who, by) }, "Download sign-off (CSV)"));
  } catch (e) { statusBox.replaceChildren(h("p", { class: "note", text: "Couldn't load signatures. " + errText(e) })); }
}
function openSignedCopy(a, x) {
  openSheet([h("button", { class: "linkish sds-back", type: "button", onclick: () => openAlert(a) }, "‹ Back"),
    h("div", { class: "pa-signed" }, el("div", "pa-k", "Signed copy"), h("h2", { text: x.title }),
      a && a.photo ? h("img", { class: "pa-photo", src: a.photo, alt: "Picture for this alert" }) : null,
      ...String(x.body || "").split(/\n{2,}/).map((p) => h("p", { text: p })),
      el("p", null, x.statement || ALERT_STATEMENT), x.signature ? h("img", { class: "pa-sig", src: x.signature, alt: "Signature of " + x.name }) : null,
      el("div", "t2", `${x.name} (${ROLE_LABEL[x.role] || x.role}) · signed ${fmtWhen(x.signedAt)}`), x.device ? el("div", "t2 pa-dev", "Device: " + (x.device.split(" | ").slice(1).join(" · ") || x.device).slice(0, 140)) : null),
    h("div", { class: "actions" }, h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done"))]);
}
function exportAlertSigns(a, who, by) {
  const rows = [["Alert", "Number", "Issued", "Person", "Role", "Status", "Signed at", "Statement", "Device"]];
  who.forEach((u) => { const x = by.get(u.id); rows.push([a.title, a.number || "", new Date(a.createdAt).toLocaleString("en-CA"), u.name, ROLE_LABEL[u.role] || u.role, x ? "Signed" : "Not signed", x ? new Date(x.signedAt).toLocaleString("en-CA") : "", x ? x.statement : "", x ? x.device || "" : ""]); });
  shareFile(`alert-signoff-${(a.number || a.title).replace(/\W+/g, "-").slice(0, 40)}.csv`, toCsv(rows), "text/csv");
}
function openAlertForm() {
  const title = h("input", { type: "text", maxlength: "120", placeholder: "e.g. New fall protection rule on all job sites" });
  const cat = h("select", {}, ...ALERT_CATS.map((c) => h("option", { value: c }, c)));
  const urgent = h("input", { type: "checkbox" });
  const body = h("textarea", { rows: "8", maxlength: "6000", placeholder: "What everyone needs to know and do. Leave a blank line between paragraphs." });
  const roles = new Set(["admin", "staff", "foreman"]);
  const rc = h("div", { class: "cl-roles" });
  ["admin", "staff", "foreman"].forEach((r) => rc.append(h("button", { type: "button", class: "chip", "aria-pressed": "true", onclick: (e) => { roles.has(r) ? roles.delete(r) : roles.add(r); e.currentTarget.setAttribute("aria-pressed", String(roles.has(r))); } }, ROLE_LABEL[r])));
  let photo = null; const pv = h("div", { class: "emp-photo sq pa-pv" }, el("span", null, "No picture yet"));
  const picBtn = h("button", { class: "secondary", type: "button", onclick: () => file.click() }, "📷  Add picture");
  const file = h("input", { type: "file", accept: "image/*", hidden: "" });
  file.addEventListener("change", async () => { const f = file.files && file.files[0]; file.value = ""; if (!f) return; try { photo = await shrinkImage(f, 900); pv.replaceChildren(h("img", { src: photo, alt: "" })); picBtn.textContent = "Change picture"; err.hidden = true; } catch (e) { toast("Couldn't read that picture."); } });
  const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: "New ProCore alert" }),
    h("div", { class: "fields" }, h("label", { class: "full" }, "Title", title)),
    el("div", "section-title", "Picture (required)"), h("div", { class: "emp-photo-row" }, pv, h("div", { class: "pa-picside" }, picBtn, el("span", "hint", "Take a photo or pick one: the hazard, the equipment, a sign, a diagram."))),
    h("div", { class: "fields" }, h("label", {}, "Category", cat), h("label", { class: "check" }, urgent, " Urgent"),
      h("label", { class: "full" }, "Message", body)),
    el("div", "section-title", "Who must read and sign it"), rc,
    h("p", { class: "note", text: "Everyone you picked must read it to the end and sign it the next time they open the app (right away if it's open). Their signed copy is kept on their account. Alerts can't be edited once posted, so check it first." }),
    err, file,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: openAlerts }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      if (!title.value.trim() || !body.value.trim()) { err.textContent = "Write a title and a message."; err.hidden = false; return; }
      if (!photo) { err.textContent = "Add a picture. Every ProCore alert needs one."; err.hidden = false; pv.scrollIntoView({ block: "center" }); return; }
      if (!roles.size) { err.textContent = "Pick at least one role."; err.hidden = false; return; }
      const btn = ev.currentTarget; btn.disabled = true;
      const r = newRef("alerts"); const now = Date.now();
      const number = "PA-" + new Date(now).toISOString().slice(2, 10).replace(/-/g, "") + "-" + r.id.slice(0, 3).toUpperCase();
      try {
        await fb.setDoc(r, { number, title: title.value.trim(), body: body.value.trim(), category: cat.value, urgent: urgent.checked, roles: [...roles], photo, active: true, createdAt: now, serverAt: fb.serverTimestamp(), createdByUid: S.user.uid, createdByName: S.me.name });
        toast("Alert posted: " + number, 3000); openAlerts();
      } catch (e) { err.textContent = errText(e); err.hidden = false; btn.disabled = false; }
    } }, "Post alert"))]);
  setTimeout(() => title.focus(), 60);
}

/* ================================================================
   Leaderboards: crews ranked by labour % for the month (labour cost
   divided by job value, lower is better). The numbers come from the
   completed jobs recorded on each employee (admin-only, they include
   pay), so the admin's app works out the standings and publishes only
   the crew names, labour % and job counts to leaderboard/{YYYY-MM},
   which everyone can read. On the first Monday of each month the top
   three crews from last month get a celebration when they open the app.
   ================================================================ */
const prevMonthKey = (k) => { const [y, m] = (k || monthKey()).split("-").map(Number); return monthKey(new Date(y, m - 2, 1)); };
// Leaderboard months: this month and the 12 before it (a full year back).
const LB_BACK = 12;
const lbMonths = () => { const out = [monthKey()]; while (out.length <= LB_BACK) out.push(prevMonthKey(out[out.length - 1])); return out; };
const monthName = (k) => { const [y, m] = k.split("-").map(Number); return new Date(y, m - 1, 1).toLocaleDateString("en-CA", { month: "long", year: "numeric" }); };
const PLACE = ["gold", "silver", "bronze"];
const ordinal = (n) => n + (["th", "st", "nd", "rd"][(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10] || "th");

// Admin: work out a month's standings from the employee job records.
function lbCompute(mk) {
  const rows = S.crews.filter((c) => c.active !== false).map((c) => {
    const members = S.employees.filter((e) => e.crewId === c.id);
    const jobs = new Map(); let labour = 0, hours = 0;
    labourRecords(mk + "-01", mk + "-31").filter((x) => x.crew === c.id && x.cost != null && x.value > 0).forEach((x) => {
      jobs.set(x.key, Math.max(jobs.get(x.key) || 0, x.value));   // a job worked by several members counts its value once
      labour += x.cost; hours += num(x.hours);
    });
    const value = [...jobs.values()].reduce((a, b) => a + b, 0);
    const fm = S.users.find((u) => u.id === c.foremanUid);
    return { crewId: c.id, name: c.name, division: c.division || "", foreman: fm ? fm.name : (c.foremanName || ""), jobs: jobs.size,
      labourPct: value > 0 && labour > 0 ? Math.round(1000 * labour / value) / 10 : null, _value: Math.round(value), _labour: Math.round(labour), _hours: hours };
  });
  const ranked = rows.filter((r) => r.labourPct != null).sort((a, b) => a.labourPct - b.labourPct || b.jobs - a.jobs);
  ranked.forEach((r, i) => { r.rank = i + 1; });
  return rows.sort((a, b) => (a.rank || 999) - (b.rank || 999) || a.name.localeCompare(b.name));
}
// Admin: publish the standings for this month and the 12 before it (only months that changed).
let lbTimer = null;
function lbPublishSoon() {
  if (!isAdmin()) return;
  clearTimeout(lbTimer);
  lbTimer = setTimeout(() => {
    if (!S.employeesLoaded) return;
    if (!S.jbLoaded) return;   // wait for the Job List, or Jobber labour would be missing from the standings
    lbMonths().forEach((mk) => {
      const crews = lbCompute(mk).map(({ _value, _labour, _hours, ...pub }) => pub);
      const old = S.lb[mk];
      if (old && JSON.stringify(old.crews) === JSON.stringify(crews)) return;
      if (!old && !crews.some((c) => c.rank)) return;   // nothing to show yet
      fb.setDoc(ref("leaderboard", mk), { month: mk, crews, updatedAt: Date.now(), updatedBy: S.me.name }).catch((e) => console.warn(e));
    });
  }, 2500);
}
function startLeaderData() {
  S.lb = {};
  lbMonths().forEach((mk) => listen(ref("leaderboard", mk), (s) => { S.lb[mk] = s.exists() ? s.data() : null; S.lbLoaded = true; if (S.view === "leaders" || S.view === "home") render(); lbMaybeCelebrate(); }));
}

function crownIcon(place) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 64 52"); s.setAttribute("aria-hidden", "true"); s.setAttribute("class", "crown " + place);
  s.innerHTML = '<path class="c-body" d="M6 18l12 12 14-22 14 22 12-12-5 26H11z"/><rect class="c-band" x="11" y="40" width="42" height="8" rx="2"/>' +
    '<circle class="c-gem" cx="32" cy="6" r="4.5"/><circle class="c-gem" cx="5" cy="16" r="4"/><circle class="c-gem" cx="59" cy="16" r="4"/><circle class="c-jewel" cx="32" cy="44" r="2.6"/>';
  return s;
}
function renderLeaders(view) {
  $("viewTitle").textContent = "Leaderboards";
  view.replaceChildren();
  const cur = monthKey(), mk = S.lbMonth || cur;
  const live = isAdmin() && S.employeesLoaded;
  const data = live ? { crews: lbCompute(mk) } : S.lb[mk];
  const seg = h("div", { class: "seg lb-seg" });
  [[cur, "This month"], [prevMonthKey(), "Last month"]].forEach(([k, l]) => seg.append(h("button", { class: "chip", type: "button", "aria-pressed": String(mk === k), onclick: () => { S.lbMonth = k; render(); } }, l)));
  const older = lbMonths().slice(2), pick = h("select", { class: "lb-pick", "aria-label": "Earlier month" }, h("option", { value: "" }, "Earlier…"),
    ...older.map((k) => h("option", { value: k, selected: mk === k }, monthName(k))));
  pick.addEventListener("change", () => { if (pick.value) { S.lbMonth = pick.value; render(); } });
  seg.append(pick);
  view.append(h("div", { class: "lb-head" }, h("div", {}, el("div", "lb-k", "Crew leaderboard"), el("div", "lb-month", monthName(mk) + (mk === cur ? " · so far" : " · final"))), seg));
  const crews = data && data.crews ? data.crews : [];
  const ranked = crews.filter((c) => c.rank), unranked = crews.filter((c) => !c.rank);
  if (!ranked.length) {
    view.append(h("div", { class: "empty" }, h("h2", { text: "No standings yet" }),
      h("p", { text: isAdmin() ? "Standings come from the completed jobs you record on each employee (job value and hours, in Employees › Records). Put people on crews in Crews and record jobs this month to start the leaderboard." : "The leaderboard fills in as completed jobs are recorded this month. Check back soon." })));
  }
  const mine = S.me && S.me.crewId;
  if (ranked.length) {
    const top = h("div", { class: "lb-podium" });
    [1, 0, 2].map((i) => ranked[i]).forEach((c) => { if (!c) return;
      top.append(h("button", { class: "lb-pod p" + c.rank + (c.crewId === mine ? " mine" : ""), type: "button", onclick: () => lbOpenCrew(c, mk) },
        crownIcon(PLACE[c.rank - 1]), el("div", "lb-pod-name", c.name), el("div", "lb-pod-pct", c.labourPct + "%"), el("div", "lb-pod-place", ordinal(c.rank)))); });
    view.append(top);
  }
  const list = h("div", { class: "rows lb-list" });
  ranked.forEach((c) => list.append(h("button", { class: "row lb-row" + (c.crewId === mine ? " mine" : ""), type: "button", onclick: () => lbOpenCrew(c, mk) },
    c.rank <= 3 ? h("span", { class: "lb-rank crowned" }, crownIcon(PLACE[c.rank - 1])) : el("span", "lb-rank", String(c.rank)),
    h("span", { class: "sds-row-main" }, el("b", null, c.name + (c.crewId === mine ? " (your crew)" : "")), el("small", null, [c.division, c.foreman ? "Foreman " + c.foreman : "", `${c.jobs} job${c.jobs === 1 ? "" : "s"}`].filter(Boolean).join(" · "))),
    el("span", "lb-pct" + (c.rank === 1 ? " gold" : ""), c.labourPct + "%"))));
  unranked.forEach((c) => list.append(h("div", { class: "row lb-row dim" }, el("span", "lb-rank", "–"),
    h("span", { class: "sds-row-main" }, el("b", null, c.name), el("small", null, [c.division, "No completed jobs recorded yet"].filter(Boolean).join(" · "))), el("span", "lb-pct", "–"))));
  if (crews.length) view.append(list);
  view.append(h("p", { class: "note lb-note", text: "Ranked by labour %: what the crew's hours cost compared with the value of the jobs they completed this month. Lower is better. The top three crews at the end of the month are celebrated on the first Monday of the next month." }));
  if (isAdmin()) view.append(h("div", { class: "btn-row" },
    h("button", { class: "secondary", type: "button", onclick: () => { lbPublishSoon(); toast("Standings updated for everyone"); } }, "Update standings now"),
    h("button", { class: "secondary", type: "button", onclick: () => { const c = ranked[0]; showCelebration(c ? 1 : 1, c ? c.name : (S.crews[0] || {}).name || "Your crew", prevMonthKey(), true); } }, "Preview celebration")),
    h("p", { class: "note", text: "Only you see dollar amounts. Everyone else sees crew names, labour % and number of jobs. Standings update when your app is open." }));
}
function lbOpenCrew(c, mk) {
  const nodes = [h("div", { class: "lb-detail" }, c.rank <= 3 ? crownIcon(PLACE[c.rank - 1]) : el("div", "lb-big-rank", "#" + c.rank),
    h("div", {}, h("h2", { text: c.name }), el("div", "t2", `${ordinal(c.rank)} place · ${monthName(mk)}`)))];
  const kv = h("dl", { class: "kv" }); const add = (k, v) => { if (v !== "" && v != null) kv.append(h("dt", { text: k }), h("dd", { text: String(v) })); };
  add("Labour %", c.labourPct + "%"); add("Jobs completed", c.jobs); add("Division", c.division); add("Foreman", c.foreman);
  if (isAdmin() && S.employeesLoaded) { const full = lbCompute(mk).find((x) => x.crewId === c.crewId); if (full) { add("Job value", money(full._value, 0)); add("Labour cost", money(full._labour, 0)); add("Hours", Math.round(full._hours)); } }
  const members = isAdmin() ? S.employees.filter((e) => e.crewId === c.crewId && e.active !== false).map((e) => e.name) : S.users.filter((u) => u.crewId === c.crewId && u.active !== false).map((u) => u.name);
  add("Members", members.join(", "));
  nodes.push(kv, h("div", { class: "actions" }, h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done")));
  openSheet(nodes);
}

// ---- First Monday of the month: celebrate last month's top three crews.
function firstMonday(d) { const x = new Date(d.getFullYear(), d.getMonth(), 1); while (x.getDay() !== 1) x.setDate(x.getDate() + 1); return x; }
function lbMaybeCelebrate() {
  if (!S.me || !S.me.crewId || $("app").hidden || $("celebrate")) return;
  const fake = EMU && new URLSearchParams(location.search).get("today"); // test servers only
  const now = fake ? new Date(fake + "T10:00:00") : new Date(), fm = firstMonday(now);
  const start = new Date(fm.getFullYear(), fm.getMonth(), fm.getDate()), end = new Date(start); end.setDate(end.getDate() + 7);
  if (now < start || now >= end) return;   // the week starting on the first Monday (in case they don't open the app that day)
  const pk = prevMonthKey(monthKey(now)), seenKey = "celebrated-" + pk;
  if (prefs.get(seenKey, "")) return;
  const board = S.lb[pk]; if (!board) return;
  const mine = (board.crews || []).find((c) => c.crewId === S.me.crewId && c.rank && c.rank <= 3);
  if (!mine) return;
  if ($("splash") || $("eula") || $("palert") || $("pwu")) { setTimeout(lbMaybeCelebrate, 2500); return; }
  prefs.set(seenKey, "1");
  showCelebration(mine.rank, mine.name, pk, false, mine.labourPct);
}
function showCelebration(rank, crewName, mk, preview, pct) {
  const place = PLACE[rank - 1];
  const words = ["Congratulations!", "Great work!", "Well done!"][rank - 1];
  const from = (S.users.find((u) => u.role === "admin" && /andre/i.test(u.name || "")) || S.users.find((u) => u.role === "admin") || {}).name || "the office";
  const canvas = h("canvas", { class: "confetti" });
  const box = h("div", { id: "celebrate", class: "celebrate " + place, role: "dialog", "aria-label": "Leaderboard celebration" }, canvas,
    h("div", { class: "cel-inner" }, crownIcon(place), el("div", "cel-place", `${ordinal(rank)} place · ${monthName(mk)}`), el("div", "cel-crew", crewName),
      el("div", "cel-words", words), el("p", "cel-msg", rank === 1 ? `Your crew had the best labour % of every crew${pct != null ? " (" + pct + "%)" : ""}. Thank you for the hard work and smart work this month.` : `Your crew finished ${ordinal(rank)} on the leaderboard${pct != null ? " with " + pct + "% labour" : ""}. Keep it up!`),
      el("div", "cel-from", "From " + from.split(" ")[0] + " and everyone at ProCore"),
      h("button", { class: "primary cel-btn", type: "button", onclick: () => { stop(); box.remove(); } }, preview ? "Close preview" : "Thanks!")));
  document.body.append(box);
  const stop = confetti(canvas, place);
}
function confetti(canvas, place) {
  const ctx = canvas.getContext("2d"); let W, H, raf, t0 = performance.now();
  const resize = () => { const d = Math.min(window.devicePixelRatio || 1, 2); W = canvas.width = innerWidth * d; H = canvas.height = innerHeight * d; };
  resize(); window.addEventListener("resize", resize);
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const base = { gold: ["#f7c948", "#f7941e", "#fff3c4"], silver: ["#d9dee3", "#aab4be", "#ffffff"], bronze: ["#d08a4e", "#a85d2a", "#f3c9a1"] }[place];
  const colors = base.concat(["#f7941e", "#2f9e44", "#1c7ed6", "#e03131", "#ffffff"]);
  const parts = [];
  const burst = (x, dir) => { for (let i = 0; i < (reduce ? 30 : 110); i++) { const a = (-Math.PI / 2) + dir * (0.25 + Math.random() * 0.6); const v = (0.9 + Math.random() * 1.1) * H / 55;
    parts.push({ x, y: H, vx: Math.cos(a) * v, vy: Math.sin(a) * v, w: 6 + Math.random() * 8, h: 4 + Math.random() * 6, r: Math.random() * 6, vr: (Math.random() - .5) * .4, c: colors[(Math.random() * colors.length) | 0], life: 1 }); } };
  burst(W * 0.08, 1); burst(W * 0.92, -1);
  let wave = 0;
  const step = (t) => {
    ctx.clearRect(0, 0, W, H);
    if (!reduce && t - t0 > 1100 * (wave + 1) && wave < 3) { wave++; burst(W * (0.08 + Math.random() * 0.1), 1); burst(W * (0.82 + Math.random() * 0.1), -1); }
    for (const p of parts) { p.vy += H / 4200; p.vx *= 0.992; p.x += p.vx; p.y += p.vy; p.r += p.vr; if (p.y > H + 40) p.life = 0;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2))); ctx.restore(); }
    for (let i = parts.length - 1; i >= 0; i--) if (!parts[i].life) parts.splice(i, 1);
    if (parts.length || wave < 3) raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", resize); };
}

/* ================================================================
   Time off and write-ups (profile button), with Admin Tools on Home.
   timeOffRequests/{id}: an employee picks dates on a calendar and gives
   a reason; it waits as Pending until an admin approves or declines it.
   Everyone gets 14 vacation days per calendar year (resets Jan 1).
   writeUps/{id}: admins write people up at level 1, 2 or 3; people see
   their own write-ups and their current level.
   ================================================================ */
const VAC_PER_YEAR = 14;
const WU_LEVEL = { 1: { name: "Level 1", cls: "wu1", word: "Yellow" }, 2: { name: "Level 2", cls: "wu2", word: "Red" }, 3: { name: "Level 3", cls: "wu3", word: "Deep red" } };
const WU_REASONS = ["Safety violation", "Attendance / lateness", "Conduct", "Equipment misuse or damage", "Quality of work", "Policy violation", "Other"];
const TO_STATUS = { pending: ["low", "Pending"], approved: ["ok", "Approved"], declined: ["out", "Declined"], cancelled: ["", "Cancelled"] };
function startTimeOffData() {
  listen(isAdmin() ? fb.query(col("timeOffRequests"), fb.orderBy("createdAt", "desc"), fb.limit(600)) : fb.query(col("timeOffRequests"), fb.where("uid", "==", S.user.uid)),
    (s) => { const before = new Set(S.toReqs.filter((r) => r.status === "pending").map((r) => r.id));
      S.toReqs = s.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => b.createdAt - a.createdAt);
      const fresh = S.toLoaded && S.toReqs.some((r) => r.status === "pending" && !before.has(r.id)); S.toLoaded = true;
      if (["home", "admintools"].includes(S.view)) render(); toMaybePrompt(fresh); noticesCheck(); });
  listen(isAdmin() ? fb.query(col("writeUps"), fb.orderBy("createdAt", "desc"), fb.limit(600)) : fb.query(col("writeUps"), fb.where("uid", "==", S.user.uid)),
    (s) => { S.writeUps = s.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.incidentDate || "").localeCompare(a.incidentDate || "") || b.createdAt - a.createdAt); if (["home", "admintools"].includes(S.view)) render(); wuMaybeForce(); });
}
// Vacation days for a person in a year: approved, waiting, and what's left.
function vacation(uid, year) {
  const y = String(year || new Date().getFullYear());
  const count = (st) => S.toReqs.filter((r) => r.uid === uid && r.status === st).reduce((n, r) => n + (r.dates || []).filter((d) => d.startsWith(y)).length, 0);
  const used = count("approved"), pending = count("pending");
  return { year: y, used, pending, left: Math.max(0, VAC_PER_YEAR - used), canRequest: Math.max(0, VAC_PER_YEAR - used - pending) };
}
const takenDates = (uid) => new Set(S.toReqs.filter((r) => r.uid === uid && (r.status === "pending" || r.status === "approved")).flatMap((r) => r.dates || []));
function fmtDates(dates) {
  const ds = (dates || []).slice().sort(); if (!ds.length) return "";
  const groups = []; let s = ds[0], p = ds[0];
  for (const d of ds.slice(1)) { if (d === addDays(p, 1)) { p = d; continue; } groups.push([s, p]); s = p = d; }
  groups.push([s, p]);
  const f = (k) => fmtDay(k, { month: "short", day: "numeric" });
  return groups.map(([a, b]) => (a === b ? f(a) : `${f(a)}–${f(b)}`)).join(", ") + (ds[0].slice(0, 4) !== String(new Date().getFullYear()) ? " " + ds[0].slice(0, 4) : "");
}
function toRow(r, onclick, showName) {
  const st = TO_STATUS[r.status] || ["", r.status];
  return h(onclick ? "button" : "div", { class: "row cl-hrow to-row", type: onclick ? "button" : null, onclick },
    h("span", { class: "sds-row-main" }, el("b", null, (showName ? r.name + " · " : "") + fmtDates(r.dates)),
      el("small", null, [`${r.days} day${r.days === 1 ? "" : "s"}`, r.reason, r.status !== "pending" && r.decidedByName ? `${st[1]} by ${r.decidedByName}` : "", r.decisionNote ? "“" + r.decisionNote + "”" : ""].filter(Boolean).join(" · "))),
    el("span", "tag " + st[0], st[1]), onclick ? el("span", "chev", "›") : null);
}

// ---- Employee: Book time off
function openTimeOff() {
  const v = vacation(S.user.uid);
  const mine = S.toReqs.filter((r) => r.uid === S.user.uid);
  const pending = mine.filter((r) => r.status === "pending"), past = mine.filter((r) => r.status !== "pending").slice(0, 30);
  openSheet([h("h2", { text: "Time off" }),
    h("div", { class: "to-bal" }, h("div", {}, el("div", "to-left", String(v.left)), el("div", "t2", `vacation days left in ${v.year}`)),
      h("div", { class: "to-meter" }, h("span", { style: `width:${Math.min(100, 100 * v.used / VAC_PER_YEAR)}%` }), h("span", { class: "pend", style: `width:${Math.min(100, 100 * v.pending / VAC_PER_YEAR)}%` })),
      el("div", "t2", `${v.used} used · ${v.pending} pending · ${VAC_PER_YEAR} per year, resets January 1`),
      (() => { const ny = String(new Date().getFullYear() + 1); if (!mine.some((r) => (r.status === "pending" || r.status === "approved") && (r.dates || []).some((d) => d.startsWith(ny)))) return null;
        const n = vacation(S.user.uid, ny); return el("div", "to-next", `${ny}: ${n.left} of ${VAC_PER_YEAR} left · ${n.used} used · ${n.pending} pending`); })()),
    h("button", { class: "primary to-req", type: "button", disabled: v.canRequest ? null : "", onclick: openTimeOffForm }, v.canRequest ? "Request time off" : "No days left to request"),
    el("div", "section-title", "Current requests"),
    pending.length ? h("div", { class: "rows" }, ...pending.map((r) => toRow(r, () => openMyRequest(r)))) : h("p", { class: "note", text: "No requests waiting for approval." }),
    el("div", "section-title", "Recent requests"),
    past.length ? h("div", { class: "rows" }, ...past.map((r) => toRow(r, () => openMyRequest(r)))) : h("p", { class: "note", text: "Approved and declined requests show here." }),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => $("meBtn").click() }, "‹ Back"), h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done"))]);
}
function openMyRequest(r) {
  const st = TO_STATUS[r.status] || ["", r.status];
  openSheet([h("button", { class: "linkish sds-back", type: "button", onclick: openTimeOff }, "‹ Time off"),
    h("div", { class: "sds-title" }, h("h2", { text: fmtDates(r.dates) }), el("span", "tag " + st[0], st[1])),
    h("dl", { class: "kv" }, h("dt", { text: "Days" }), h("dd", { text: String(r.days) }), h("dt", { text: "Dates" }), h("dd", { text: (r.dates || []).map((d) => fmtDay(d, { weekday: "short", month: "short", day: "numeric" })).join(", ") }),
      h("dt", { text: "Reason" }), h("dd", { text: r.reason || "" }), h("dt", { text: "Requested" }), h("dd", { text: fmtWhen(r.createdAt) }),
      r.decidedAt ? h("dt", { text: st[1] }) : null, r.decidedAt ? h("dd", { text: `${fmtWhen(r.decidedAt)} by ${r.decidedByName || "admin"}` }) : null,
      r.decisionNote ? h("dt", { text: "Note" }) : null, r.decisionNote ? h("dd", { text: r.decisionNote }) : null),
    h("div", { class: "actions" }, r.status === "pending" && r.uid === S.user.uid ? h("button", { class: "danger", type: "button", onclick: async () => {
      if (!confirm("Cancel this time-off request?")) return;
      await fb.updateDoc(ref("timeOffRequests", r.id), { status: "cancelled", cancelledAt: Date.now() }).catch((e) => toast(errText(e))); toast("Request cancelled"); openTimeOff();
    } }, "Cancel request") : null, h("button", { class: "primary", type: "button", onclick: openTimeOff }, "Done"))]);
}
function openTimeOffForm() {
  const sel = new Set(); const taken = takenDates(S.user.uid); const today = dayKey();
  let view = new Date(); view = new Date(view.getFullYear(), view.getMonth(), 1);
  const cal = h("div", { class: "cal" }), info = h("div", { class: "cal-info" }), err = h("div", { class: "error", hidden: "" });
  const reason = h("textarea", { rows: "3", maxlength: "500", placeholder: "e.g. Family vacation, appointment, wedding" });
  const submit = h("button", { class: "primary", type: "button" }, "Submit request");
  const leftFor = (y) => vacation(S.user.uid, y).canRequest;
  const overBy = () => { const by = {}; sel.forEach((d) => { const y = d.slice(0, 4); by[y] = (by[y] || 0) + 1; }); return Object.entries(by).find(([y, n]) => n > leftFor(y)); };
  const draw = () => {
    const y = view.getFullYear(), m = view.getMonth();
    const days = h("div", { class: "cal-grid" }, ...["S", "M", "T", "W", "T", "F", "S"].map((d) => el("span", "cal-dow", d)));
    for (let i = 0; i < new Date(y, m, 1).getDay(); i++) days.append(el("span", "cal-pad"));
    const n = new Date(y, m + 1, 0).getDate();
    for (let d = 1; d <= n; d++) {
      const k = dayKey(new Date(y, m, d)); const past = k < today, tk = taken.has(k), on = sel.has(k);
      days.append(h("button", { type: "button", class: "cal-day" + (on ? " on" : "") + (tk ? " taken" : "") + (k === today ? " today" : "") + ([0, 6].includes(new Date(y, m, d).getDay()) ? " wkend" : ""), disabled: past || tk ? "" : null, "aria-pressed": String(on), "aria-label": fmtDay(k, { weekday: "long", month: "long", day: "numeric" }) + (tk ? " (already requested)" : ""),
        onclick: () => {
          if (on) sel.delete(k);
          else { if ((sel.size ? [...sel].filter((x) => x.startsWith(k.slice(0, 4))).length : 0) + 1 > leftFor(k.slice(0, 4))) { err.textContent = `You only have ${leftFor(k.slice(0, 4))} day${leftFor(k.slice(0, 4)) === 1 ? "" : "s"} left to request in ${k.slice(0, 4)}.`; err.hidden = false; return; } sel.add(k); }
          err.hidden = true; draw();
        } }, String(d)));
    }
    const canPrev = new Date(y, m, 1) > new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    cal.replaceChildren(h("div", { class: "cal-head" }, h("button", { class: "icon-btn", type: "button", "aria-label": "Previous month", disabled: canPrev ? null : "", onclick: () => { view = new Date(y, m - 1, 1); draw(); } }, "‹"),
      el("b", null, new Date(y, m, 1).toLocaleDateString("en-CA", { month: "long", year: "numeric" })),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Next month", onclick: () => { view = new Date(y, m + 1, 1); draw(); } }, "›")), days);
    const yr = String(y);
    info.replaceChildren(el("b", null, sel.size ? `${sel.size} day${sel.size === 1 ? "" : "s"} selected` : "Tap the days you want off"),
      el("span", "t2", sel.size ? fmtDates([...sel]) : `${leftFor(yr)} day${leftFor(yr) === 1 ? "" : "s"} left to request in ${yr}`));
    submit.disabled = !sel.size;
  };
  submit.onclick = async () => {
    if (!sel.size) return;
    if (!reason.value.trim()) { err.textContent = "Give a reason for the time off."; err.hidden = false; return; }
    const ov = overBy(); if (ov) { err.textContent = `That's more days than you have left in ${ov[0]} (${leftFor(ov[0])}).`; err.hidden = false; return; }
    submit.disabled = true;
    const dates = [...sel].sort();
    const r = newRef("timeOffRequests");
    try {
      await fb.setDoc(r, { uid: S.user.uid, name: S.me.name || "", role: S.me.role, crewId: S.me.crewId || "", dates, days: dates.length, start: dates[0], end: dates[dates.length - 1], year: dates[0].slice(0, 4),
        reason: reason.value.trim(), type: "vacation", status: "pending", createdAt: Date.now(), serverAt: fb.serverTimestamp() });
      toast("Request sent. It's pending until it's approved."); openTimeOff();
    } catch (e) { err.textContent = errText(e); err.hidden = false; submit.disabled = false; }
  };
  draw();
  openSheet([h("button", { class: "linkish sds-back", type: "button", onclick: openTimeOff }, "‹ Time off"), h("h2", { text: "Request time off" }),
    h("p", { class: "note", text: `Pick the day or days you want off. You have ${vacation(S.user.uid).canRequest} vacation day${vacation(S.user.uid).canRequest === 1 ? "" : "s"} left to request this year.` }),
    cal, info, h("label", { class: "cl-notes" }, "Reason", reason), err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: openTimeOff }, "Cancel"), submit)]);
}

// ---- Employee: Write-ups
function wuCurrent(uid) {
  const cutoff = addDays(dayKey(), -365);
  const act = S.writeUps.filter((w) => w.uid === uid && w.status !== "void" && (w.incidentDate || "") >= cutoff);
  return act.reduce((m, w) => Math.max(m, w.level || 0), 0);
}
function wuBadge(level) { return level ? el("span", "wu-badge " + WU_LEVEL[level].cls, WU_LEVEL[level].name) : el("span", "wu-badge wu0", "Good standing"); }
function openWriteUps() {
  const mine = S.writeUps.filter((w) => w.uid === S.user.uid);
  const lvl = wuCurrent(S.user.uid);
  openSheet([h("h2", { text: "Write-ups" }),
    h("div", { class: "wu-status " + (lvl ? WU_LEVEL[lvl].cls : "wu0") }, el("div", "wu-k", "Current status"), el("div", "wu-big", lvl ? WU_LEVEL[lvl].name : "Good standing"),
      el("div", "wu-sub", lvl ? `Your highest write-up in the last 12 months is ${WU_LEVEL[lvl].name}.` : "No write-ups in the last 12 months.")),
    h("div", { class: "wu-legend" }, wuBadge(1), wuBadge(2), wuBadge(3)),
    el("div", "section-title", `All write-ups (${mine.length})`),
    mine.length ? h("div", { class: "wu-list" }, ...mine.map((w) => wuCard(w))) : h("p", { class: "note", text: "You have no write-ups." }),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => $("meBtn").click() }, "‹ Back"), h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done"))]);
}

// ---- Admin: pop up pending vacation requests when the app opens (and on coming back) until they're decided.
let toPromptedAt = 0;
function toMaybePrompt(force) {
  if (!isAdmin() || !S.toLoaded || $("app").hidden || S.view === "admintools") return;
  const pend = S.toReqs.filter((r) => r.status === "pending").sort((x, y) => x.createdAt - y.createdAt);
  if (!pend.length) return;
  if (!force && Date.now() - toPromptedAt < 20 * 60e3) return;
  if ($("splash") || $("eula") || $("palert") || $("pwu") || $("celebrate") || !$("sheet").hidden || !$("itemSheet").hidden) { setTimeout(() => toMaybePrompt(force), 2500); return; }
  toPromptedAt = Date.now();
  openSheet([h("div", { class: "cl-alert" }, homeIcon("admintools"), h("div", {}, el("div", "cl-alert-k", "Action required"), h("h2", { text: pend.length === 1 ? "Vacation request" : `${pend.length} vacation requests` }))),
    h("div", { class: "rows" }, ...pend.slice(0, 4).map((r) => h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, r.name), el("small", null, `${fmtDates(r.dates)} · ${r.days} day${r.days === 1 ? "" : "s"} · ${r.reason}`)), el("span", "tag low", "Pending")))),
    pend.length > 4 ? h("p", { class: "note", text: `and ${pend.length - 4} more.` }) : null,
    h("p", { class: "note", text: "They're waiting to hear back. Approve or decline in Admin Tools." }),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Later"),
      h("button", { class: "primary", type: "button", onclick: () => { closeSheet(); S.atTab = "timeoff"; go("admintools"); } }, "Review now"))]);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") setTimeout(() => toMaybePrompt(), 3200); });

// ---- Admin Tools (Home): time-off approvals and write-ups
// Every admin tool in one place, grouped. Tools that are their own screens open there with a way back.
function atToolGroups() {
  const pend = S.toReqs.filter((r) => r.status === "pending").length, rv = S.ckRuns.filter(ckNeedsReview).length, bugs = newReports();
  const act = S.employees.filter((e) => e.active !== false), certBad = act.reduce((n, e) => n + (e.certs || []).filter((c) => { const s = certState(c); return s && s.cls !== "ok"; }).length, 0);
  const op = S.jobBook.filter((j) => (j.status || "open") === "open");
  const rep_ = e1Open().length, dmg = S.damages.filter((x) => x.status !== "done").length;
  const T = (key, name, desc, tag, open) => ({ key, name, desc, tag, open: open || (() => { S.atTab = key; if (S.view !== "admintools") go("admintools"); else { render(); window.scrollTo(0, 0); } }) });
  const V = (view, key, name, desc, tag, pre) => T(key, name, desc, tag, () => { if (pre) pre(); go(view); });
  return [
    ["Reports", [V("prodrep", "prodrep", "Production reports", "Jobs closed, labour, materials, checklists, attendance, fuel, warranty, hours and what's coming up")]],
    ["People", [
      V("employees", "employees", "Employees", act.length ? `${act.length} employees · contact, pay, certifications, skills` : "Contact info, pay, certifications, skills and stats", certBad ? ["low", `${certBad} cert${certBad === 1 ? "" : "s"}`] : null, () => { S.empId = null; }),
      V("crews", "crews", "Crews", `${S.crews.filter((c) => c.active !== false).length} crews · foreman, truck and division`),
      T("users", "App accounts", `${S.users.filter((u) => u.active).length} people can sign in · roles, crews, passwords`),
      T("timeoff", "Time-off requests", pend ? `${pend} waiting for a decision` : "Requests and vacation days left", pend ? ["out", `${pend} new`] : null),
      T("writeups", "Write-ups", "Written warnings and signatures"),
      T("activity", "User activity", "Sign-ins, devices and locations"),
      T("agreements", "Agreements", "Who has accepted the user agreement"),
      T("alerts", "Company alerts", "Post a ProCore alert everyone must read and sign", null, () => openAlerts())]],
    ["Jobs and checklists", [
      V("joblist", "joblist", "Job List", op.length ? `${op.length} open jobs · ${money(op.reduce((n, j) => n + num(j.value), 0), 0)}` : "Jobs by type, value and days of work"),
      T("checklists", "Checklist builder", `${S.ckDefs.filter((c) => c.active !== false).length} checklists · build and edit`),
      V("checkadmin", "checkadmin", "Checklist results", "Completion by person, flagged answers, downloads", rv ? ["out", `${rv} to review`] : null)]],
    ["Trucks and site", [
      T("trucks", "Trucks", `${S.trucks.filter((t) => t.active !== false).length} trucks · circle checks, E1 forms, oil`, rep_ ? ["low", `${rep_} repair${rep_ === 1 ? "" : "s"}`] : null),
      T("damage", "Damage and warranty", "Damage reports, warranty callbacks and costs", dmg ? ["low", `${dmg} open`] : null)]],
    ["Stockroom", [
      V("admin", "s-reports", "Monthly reports", "Materials used by crew and job", null, () => { S.adminTab = "reports"; }),
      V("admin", "s-orders", "Orders", reorderCandidates().length ? `${reorderCandidates().length} items to reorder` : "Reorder list and supplier orders", null, () => { S.adminTab = "orders"; }),
      V("admin", "s-ppe", "PPE", "Who was given what", null, () => { S.adminTab = "ppe"; }),
      V("admin", "s-jobs", "Jobs / POs", "Jobs that checkouts are charged to", null, () => { S.adminTab = "jobs"; }),
      V("admin", "s-data", "Data", "Import, export and backups", null, () => { S.adminTab = "data"; })]],
    ["Subcontractors", [
      T("subjobs", "Subcontractor jobs", (() => { const o = S.subJobs.filter(sjOpen).length; return o ? `${o} open · assign work to subcontractors` : "Assign work to subcontractors"; })(), (() => { const n = S.subJobs.filter((j) => sjLate(j)).length; return n ? ["out", `${n} not checked in`] : null; })()),
      T("subinv", "Subcontractor invoices", (() => { const n = S.subInv.filter((i) => i.status === "submitted").length; return n ? `${n} waiting for review` : "Review, approve and mark paid"; })(), (() => { const n = S.subInv.filter((i) => i.status === "submitted").length; return n ? ["out", `${n} to review`] : null; })())]],
    ["App", [T("bugs", "Bug reports", bugs ? `${bugs} new` : "Problems people reported in the app", bugs ? ["acc", `${bugs} new`] : null)]],
  ];
}
const AT_INLINE = { subjobs: adminSubJobs, subinv: adminSubInvoices, users: adminUsers, activity: adminUserActivity, agreements: adminAgreements, bugs: adminBugReports };
function renderAdminTools(view) {
  view.replaceChildren();
  const groups = atToolGroups(), all = groups.flatMap((g) => g[1]);
  if (!S.atTab || !all.some((x) => x.key === S.atTab)) {
    S.atTab = null; $("viewTitle").textContent = "Admin Tools";
    groups.forEach(([g, tools]) => view.append(el("div", "section-title", g), h("div", { class: "at-grid" }, ...tools.map((x) => h("button", { class: "at-tile", type: "button", onclick: x.open },
      h("span", { class: "sds-row-main" }, el("b", null, x.name), el("small", null, x.desc)), x.tag ? el("span", "tag " + x.tag[0], x.tag[1]) : null, el("span", "chev", "›"))))));
    return;
  }
  const tab = S.atTab, cur = all.find((x) => x.key === tab);
  $("viewTitle").textContent = cur.name;
  view.append(h("button", { class: "linkish at-back", type: "button", onclick: () => { S.atTab = null; render(); window.scrollTo(0, 0); } }, "‹ Admin Tools"));
  if (AT_INLINE[tab]) { const box = el("div"); view.append(box); AT_INLINE[tab](box); return; }
  const pend = S.toReqs.filter((r) => r.status === "pending");
  const seg = h("div", { class: "seg", hidden: "" });
  [["timeoff", `Time-off requests${pend.length ? " (" + pend.length + ")" : ""}`], ["writeups", "Write-ups"], ["checklists", "Checklists"], ["trucks", "Trucks"], ["damage", "Damage & warranty"]].forEach(([k, l]) => seg.append(h("button", { class: "chip", type: "button", "aria-pressed": String(tab === k), onclick: () => { S.atTab = k; render(); } }, l)));
  view.append(seg);
  if (tab === "checklists") { ckRenderBuilderList(view); return; }
  if (tab === "trucks") { renderFleet(view); return; }
  if (tab === "damage") { renderDamageAdmin(view); return; }
  if (tab === "timeoff") {
    view.append(el("div", "section-title", `Waiting for a decision (${pend.length})`));
    if (!pend.length) view.append(h("p", { class: "note", text: "No requests waiting." }));
    pend.slice().sort((a, b) => a.start.localeCompare(b.start)).forEach((r) => { const v = vacation(r.uid, r.year); const over = r.days > v.left;
      view.append(h("div", { class: "to-card" },
        h("div", { class: "to-card-top" }, h("div", {}, el("b", null, r.name), el("div", "t2", `${ROLE_LABEL[r.role] || ""} · requested ${fmtWhen(r.createdAt)}`)), el("span", "tag low", "Pending")),
        h("div", { class: "to-dates" }, el("b", null, fmtDates(r.dates)), el("span", "t2", `${r.days} day${r.days === 1 ? "" : "s"}`)),
        h("p", { text: r.reason }),
        el("div", "t2" + (over ? " warn" : ""), `${r.name.split(" ")[0]} has ${v.left} of ${VAC_PER_YEAR} days left in ${r.year}${over ? " (this is more than they have left)" : ""}.`),
        h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => toDecide(r, "declined") }, "Decline"), h("button", { class: "primary", type: "button", onclick: () => toDecide(r, "approved") }, "Approve")))); });
    const yr = String(new Date().getFullYear());
    const people = S.users.filter((u) => u.active !== false).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    const ny = String(+yr + 1), years = [yr].concat(S.toReqs.some((r) => (r.status === "pending" || r.status === "approved") && (r.dates || []).some((d) => d.startsWith(ny))) ? [ny] : []);
    years.forEach((y) => view.append(el("div", "section-title", `Vacation days ${y}`), h("div", { class: "rows" }, ...people.map((u) => { const v = vacation(u.id, y);
      return h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, u.name), el("small", null, `${v.used} used · ${v.pending} pending`)), h("span", { class: "to-leftpill" + (v.left <= 2 ? " low" : "") }, `${v.left} left`)); }))));
    const hist = S.toReqs.filter((r) => r.status !== "pending").slice(0, 60);
    view.append(el("div", "section-title", "Decided requests"), hist.length ? h("div", { class: "rows" }, ...hist.map((r) => toRow(r, null, true))) : h("p", { class: "note", text: "None yet." }),
      h("button", { class: "secondary", type: "button", onclick: exportTimeOff }, "Download all requests (CSV)"));
  } else {
    view.append(h("div", { class: "emp-tools" }, h("div", { class: "cl-big" }, "Write-ups"), h("button", { class: "primary", type: "button", onclick: () => openWriteUpForm() }, "+ New write-up")));
    const people = S.users.filter((u) => u.active !== false).map((u) => ({ u, lvl: wuCurrent(u.id), n: S.writeUps.filter((w) => w.uid === u.id && w.status !== "void").length }))
      .sort((a, b) => b.lvl - a.lvl || b.n - a.n || (a.u.name || "").localeCompare(b.u.name || ""));
    view.append(h("div", { class: "rows" }, ...people.map(({ u, lvl, n }) => h("button", { class: "row cl-hrow", type: "button", onclick: () => openPersonWriteUps(u) },
      h("span", { class: "sds-row-main" }, el("b", null, u.name), el("small", null, `${ROLE_LABEL[u.role]} · ${n} write-up${n === 1 ? "" : "s"}${(() => { const w = S.writeUps.filter((x) => x.uid === u.id && x.status !== "void" && !x.signedAt).length; return w ? ` · ${w} waiting for signature` : ""; })()}`)), wuBadge(lvl), el("span", "chev", "›")))));
    view.append(h("p", { class: "note", text: "A person's status is their highest active write-up in the last 12 months. Withdrawn write-ups stay on record but don't count." }));
  }
}
async function toDecide(r, status) {
  const note = h("textarea", { rows: "2", maxlength: "300", placeholder: status === "declined" ? "Why it's declined (they'll see this)" : "Optional note (they'll see this)" });
  const v = vacation(r.uid, r.year);
  openSheet([h("h2", { text: (status === "approved" ? "Approve" : "Decline") + " time off" }),
    h("p", { text: `${r.name}: ${fmtDates(r.dates)} (${r.days} day${r.days === 1 ? "" : "s"})` }),
    status === "approved" ? h("p", { class: "note", text: `After approving, ${r.name.split(" ")[0]} will have ${Math.max(0, v.left - r.days)} of ${VAC_PER_YEAR} vacation days left in ${r.year}.` }) : null,
    h("label", { class: "cl-notes" }, "Note", note),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: status === "approved" ? "primary" : "danger confirm", type: "button", onclick: async (ev) => {
      if (status === "declined" && !note.value.trim()) { toast("Say why it's declined."); return; }
      const btn = ev.currentTarget; btn.disabled = true;
      try {
        await fb.updateDoc(ref("timeOffRequests", r.id), { status, decidedAt: Date.now(), decidedByUid: S.user.uid, decidedByName: S.me.name, decisionNote: note.value.trim(), requesterSeenAt: null });
        const emp = status === "approved" && S.employees.find((e) => e.userUid === r.uid);
        if (emp) fb.updateDoc(ref("employees", emp.id), { timeOff: (emp.timeOff || []).concat({ id: "req-" + r.id, type: "vacation", start: r.start, days: r.days, note: "Approved request: " + fmtDates(r.dates) }), updatedAt: Date.now() }).catch(() => {});
        closeSheet(); toast(status === "approved" ? "Approved" : "Declined");
      } catch (e) { toast(errText(e)); btn.disabled = false; }
    } }, status === "approved" ? "Approve" : "Decline"))]);
}
function exportTimeOff() {
  const rows = [["Person", "Role", "Dates", "Days", "Year", "Reason", "Status", "Requested", "Decided", "Decided by", "Note"]];
  S.toReqs.forEach((r) => rows.push([r.name, ROLE_LABEL[r.role] || r.role, (r.dates || []).join(" "), r.days, r.year, r.reason, (TO_STATUS[r.status] || [, r.status])[1], new Date(r.createdAt).toLocaleString("en-CA"), r.decidedAt ? new Date(r.decidedAt).toLocaleString("en-CA") : "", r.decidedByName || "", r.decisionNote || ""]));
  shareFile(`time-off-requests-${dayKey()}.csv`, toCsv(rows), "text/csv");
}
function openPersonWriteUps(u) {
  const list = S.writeUps.filter((w) => w.uid === u.id); const lvl = wuCurrent(u.id);
  openSheet([h("div", { class: "sds-title" }, h("h2", { text: u.name }), wuBadge(lvl)),
    h("button", { class: "primary", type: "button", onclick: () => openWriteUpForm(u) }, "+ New write-up for " + u.name.split(" ")[0]),
    list.length ? h("div", { class: "wu-list" }, ...list.map((w) => wuCard(w, true))) : h("p", { class: "note", text: "No write-ups." }),
    h("div", { class: "actions" }, h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done"))]);
}
const WU_TYPES = ["Verbal warning (documented)", "Written warning", "Final written warning", "Suspension"];
const WU_VIOLATIONS = ["Attendance / lateness", "Safety violation", "Conduct / behaviour", "Insubordination", "Work performance / quality", "Policy violation", "Equipment misuse or damage", "Other"];
const WU_CONSEQ = {
  1: "Further incidents of this kind may lead to a Level 2 write-up.",
  2: "Any further incident may lead to a Level 3 (final) write-up, suspension or termination of employment.",
  3: "This is a final warning. Any further incident may result in suspension or termination of employment.",
};
const WU_ACK = "My signature confirms that I have received and read this write-up and that it was explained to me. It does not mean that I agree with it.";
const wuNumber = (w) => w.number || "WU-" + String(w.id || "").slice(0, 6).toUpperCase();
function wuSignedTag(w) { return w.status === "void" ? null : w.signedAt ? el("span", "tag ok", "Signed") : el("span", "tag low", "Waiting for signature"); }
function wuCard(w, admin) {
  return h("div", { class: "wu-card " + WU_LEVEL[w.level].cls + (w.status === "void" ? " void" : "") },
    h("div", { class: "wu-top" }, wuBadge(w.level), w.status === "void" ? el("span", "tag", "Withdrawn") : wuSignedTag(w), el("span", "t2", fmtDay(w.incidentDate, { month: "short", day: "numeric", year: "numeric" }))),
    h("b", { class: "wu-reason", text: (admin ? w.name + " · " : "") + (w.type ? w.type + " · " : "") + w.reason }),
    ...String(w.details || "").split(/\n{2,}/).slice(0, 2).map((p) => h("p", { text: p })),
    el("div", "t2", `${wuNumber(w)} · issued by ${w.createdByName || "admin"} · ${fmtWhen(w.createdAt)}`),
    h("div", { class: "btn-row" }, h("button", { class: "linkish", type: "button", onclick: () => openWriteUpDoc(w, admin) }, "View full write-up ›"),
      admin && w.status !== "void" ? h("button", { class: "linkish", type: "button", onclick: async () => { if (!confirm("Withdraw this write-up? It stays on record as withdrawn and no longer counts.")) return; await fb.updateDoc(ref("writeUps", w.id), { status: "void", voidedAt: Date.now(), voidedBy: S.me.name }).catch((e) => toast(errText(e))); toast("Write-up withdrawn"); closeSheet(); render(); } }, "Withdraw") : null));
}
// The write-up as a document: used on screen, in the sign screen and for printing.
function wuDocument(w) {
  const sec = (t, body) => body ? h("div", { class: "wd-sec" }, el("div", "wd-h", t), ...(Array.isArray(body) ? body : String(body).split(/\n{2,}/).map((p) => h("p", { text: p })))) : null;
  const kv = (k, v) => [h("dt", { text: k }), h("dd", { text: v || "—" })];
  return h("div", { class: "wd" },
    h("div", { class: "wd-head" }, h("img", { src: "brand/procore-logo-dark.png", alt: "ProCore", class: "wd-logo" }), h("div", {}, el("div", "wd-title", "Employee write-up"), el("div", "t2", wuNumber(w)))),
    h("div", { class: "wd-level" }, wuBadge(w.level), el("b", null, w.type || ""), w.status === "void" ? el("span", "tag", "Withdrawn") : null),
    h("dl", { class: "kv wd-kv" }, ...kv("Employee", `${w.name} (${ROLE_LABEL[w.role] || w.role || ""})`), ...kv("Date of incident", fmtDay(w.incidentDate, { month: "long", day: "numeric", year: "numeric" })),
      ...kv("Date issued", new Date(w.createdAt).toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" })), ...kv("Issued by", w.createdByName)),
    sec("Violation", (w.violations && w.violations.length ? w.violations : [w.reason]).map((v) => h("div", { class: "wd-check" }, "☑ " + v))),
    sec("Description of the incident", w.details),
    sec("Previous write-ups", w.prior && w.prior.length ? w.prior.map((p) => h("div", { class: "wd-prior" }, p)) : [h("p", { text: "None on record." })]),
    sec("Corrective action expected", w.actionPlan),
    sec("Consequences if not corrected", w.consequences),
    h("div", { class: "wd-sigs" },
      h("div", { class: "wd-sig" }, el("div", "wd-h", "Issued by"), w.issuerSignature ? h("img", { src: w.issuerSignature, alt: "Signature of " + (w.createdByName || "issuer") }) : el("div", "wd-blank", "—"), el("div", "t2", `${w.createdByName || ""} · ${fmtWhen(w.createdAt)}`)),
      h("div", { class: "wd-sig" }, el("div", "wd-h", "Employee"), w.employeeSignature ? h("img", { src: w.employeeSignature, alt: "Signature of " + w.name }) : el("div", "wd-blank", w.status === "void" ? "Withdrawn before signing" : "Not signed yet"),
        el("div", "t2", w.signedAt ? `${w.name} · ${fmtWhen(w.signedAt)}` : w.name))),
    w.signedAt ? sec("Employee comments", w.employeeComment || "No comments.") : null,
    w.signedAt ? h("p", { class: "wd-ack", text: WU_ACK }) : null);
}
function openWriteUpDoc(w, admin) {
  openSheet([h("button", { class: "linkish sds-back", type: "button", onclick: () => admin ? openPersonWriteUps(S.users.find((u) => u.id === w.uid) || { id: w.uid, name: w.name }) : openWriteUps() }, "‹ Back"),
    wuDocument(w),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => printWriteUp(w) }, "Print / Save PDF"), h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done"))]);
}
function printWriteUp(w) {
  const doc = wuDocument(w);
  const css = [...document.querySelectorAll("style")].map((s) => s.textContent).join("\n");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${wuNumber(w)} · ${w.name}</title><base href="${location.href.replace(/[^/]*$/, "")}"><style>${css}
    body{background:#fff;color:#111;padding:24px;max-width:760px;margin:0 auto} .wd{box-shadow:none;border:0} @page{margin:16mm}</style></head><body>${doc.outerHTML}</body></html>`;
  const f = document.createElement("iframe"); f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0"; document.body.append(f);
  f.contentDocument.open(); f.contentDocument.write(html); f.contentDocument.close();
  setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { toast("Couldn't open printing on this device."); } setTimeout(() => f.remove(), 60e3); }, 600);
}

// ---- The employee must sign a new write-up before using the app.
const wuSignedHere = new Set(); // signed on this device; the database confirms a moment later
const wuPending = () => (S.me ? S.writeUps.filter((w) => w.uid === S.user.uid && w.status !== "void" && !w.signedAt && !wuSignedHere.has(w.id)).sort((a, b) => a.createdAt - b.createdAt) : []);
function wuMaybeForce() {
  if (!S.me || $("app").hidden || $("pwu")) return;
  const pending = wuPending(); if (!pending.length) return;
  if ($("eula") || $("splash") || $("palert")) { setTimeout(wuMaybeForce, 1500); return; }
  closeSheet(); showWriteUpGate(pending);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") setTimeout(wuMaybeForce, 1000); });
function showWriteUpGate(pending) {
  const w = pending[0];
  const box = h("div", { id: "pwu", class: "eula palert pwu", role: "dialog", "aria-modal": "true", "aria-label": "Write-up to sign" });
  const scroll = h("div", { class: "eula-text pa-scroll" }, wuDocument(w), h("div", { class: "pa-end", text: "— End of write-up —" }));
  const toSign = h("button", { class: "primary", type: "button", disabled: true }, "I've read it · sign ›");
  const hint = h("p", { class: "eula-hint", text: "Read the whole write-up to continue." });
  const reachedEnd = () => { if (scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 24) { toSign.disabled = false; hint.textContent = "You've reached the end. Tap to sign."; } };
  scroll.addEventListener("scroll", reachedEnd, { passive: true });
  const chk = h("input", { type: "checkbox" });
  const comment = h("textarea", { rows: "3", maxlength: "2000", placeholder: "Optional: your side of what happened, or anything you want on record." });
  const sig = signaturePad();
  const err = h("div", { class: "error", hidden: "" });
  const sign = h("button", { class: "primary", type: "button", disabled: true }, pending.length > 1 ? "Sign & next" : "Sign & continue");
  chk.addEventListener("change", () => { sign.disabled = !chk.checked; });
  const out = h("button", { class: "secondary", type: "button", onclick: () => { box.remove(); signOutClean(); } }, "Sign out");
  const readFoot = h("div", { class: "eula-foot pa-foot" }, hint, h("div", { class: "actions" }, out, toSign));
  const back = h("button", { class: "secondary", type: "button" }, "‹ Read again");
  const signFoot = h("div", { class: "eula-foot pa-foot pa-signstep", hidden: "" },
    h("div", { class: "pa-signtitle" }, el("div", "pa-k", "Sign this write-up"), h("div", {}, wuBadge(w.level), " ", el("b", null, (w.type ? w.type + " · " : "") + w.reason))),
    h("label", { class: "cl-notes" }, "Your comments (optional)", comment),
    h("label", { class: "check" }, chk, WU_ACK), sig.wrap,
    h("div", { class: "btn-row pa-sigrow" }, h("button", { class: "linkish", type: "button", onclick: () => sig.clear() }, "Clear signature"), el("span", "t2", `Signing as ${S.me.name}`)),
    err, h("div", { class: "actions" }, back, sign));
  toSign.onclick = () => { scroll.hidden = true; readFoot.hidden = true; signFoot.hidden = false; requestAnimationFrame(() => sig.fit()); };
  back.onclick = () => { scroll.hidden = false; readFoot.hidden = false; signFoot.hidden = true; };
  sign.onclick = () => {
    if (sig.isEmpty()) { err.textContent = "Sign in the box first."; err.hidden = false; return; }
    sign.disabled = true;
    const upd = { employeeSignature: sig.toDataURL(), employeeComment: comment.value.trim(), signedAt: Date.now(), signedDevice: deviceInfo(), signedStatement: WU_ACK };
    fb.updateDoc(ref("writeUps", w.id), upd).catch((e) => toast("Your signature didn't save. " + errText(e), 5000));
    wuSignedHere.add(w.id); Object.assign(w, upd); box.remove();
    const rest = wuPending(); if (rest.length) showWriteUpGate(rest); else { toast("Signed. A copy is under your write-ups.", 3000); setTimeout(() => clMaybePrompt(), 1500); }
  };
  box.append(h("div", { class: "eula-card pa-card pwu-card " + WU_LEVEL[w.level].cls },
    h("div", { class: "pa-head pwu-head " + WU_LEVEL[w.level].cls }, alertIcon(), h("div", {}, el("div", "pa-k", "Write-up · action required"), el("div", "t2", "Read and sign to continue using the app"))),
    scroll, readFoot, signFoot));
  document.body.append(box);
  requestAnimationFrame(reachedEnd);
}

function openWriteUpForm(person) {
  const who = h("select", {}, h("option", { value: "" }, "Choose a person"), ...S.users.filter((u) => u.active !== false && u.id !== S.user.uid).sort((a, b) => (a.name || "").localeCompare(b.name || "")).map((u) => h("option", { value: u.id, selected: person && person.id === u.id }, `${u.name} (${ROLE_LABEL[u.role]})`)));
  let level = 0;
  const lv = h("div", { class: "wu-pick" });
  const conseq = h("textarea", { rows: "2", maxlength: "1000" });
  const type = h("select", {}, h("option", { value: "" }, "Choose…"), ...WU_TYPES.map((t) => h("option", { value: t }, t)));
  let typeTouched = false; type.addEventListener("change", () => { typeTouched = true; });
  const drawLv = () => { lv.replaceChildren(...[1, 2, 3].map((n) => h("button", { type: "button", class: "wu-opt " + WU_LEVEL[n].cls, "aria-pressed": String(level === n), onclick: () => {
    level = n; drawLv();
    if (!conseq.value.trim() || Object.values(WU_CONSEQ).includes(conseq.value.trim())) conseq.value = WU_CONSEQ[n];
    if (!typeTouched) type.value = WU_TYPES[n - 1];
  } }, WU_LEVEL[n].name))); };
  drawLv();
  const viol = new Set();
  const vbox = h("div", { class: "wu-viol" }, ...WU_VIOLATIONS.map((v) => h("label", { class: "check" }, h("input", { type: "checkbox", onchange: (e) => { e.target.checked ? viol.add(v) : viol.delete(v); } }), " " + v)));
  const date = h("input", { type: "date", value: dayKey(), max: dayKey() });
  const details = h("textarea", { rows: "5", maxlength: "4000", placeholder: "What happened: when, where, who was involved, and what was said or done." });
  const plan = h("textarea", { rows: "3", maxlength: "2000", placeholder: "What the employee must do from now on, and by when." });
  const prior = h("div", { class: "wu-prior" });
  const showPrior = () => { const u = S.users.find((x) => x.id === who.value); const list = u ? S.writeUps.filter((w) => w.uid === u.id && w.status !== "void") : [];
    prior.replaceChildren(u ? (list.length ? h("div", { class: "rows" }, ...list.map((w) => h("div", { class: "row cl-hrow" }, wuBadge(w.level), h("span", { class: "sds-row-main" }, el("b", null, (w.type ? w.type + " · " : "") + w.reason), el("small", null, fmtDay(w.incidentDate, { month: "short", day: "numeric", year: "numeric" })))))) : h("p", { class: "note", text: "None on record." })) : h("p", { class: "note", text: "Choose the employee to see their previous write-ups." })); };
  who.addEventListener("change", showPrior); showPrior();
  const isig = signaturePad();
  const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: "New write-up" }),
    h("div", { class: "fields" }, h("label", { class: "full" }, "Employee", who), h("label", {}, "Date of incident", date), h("label", {}, "Type of action", type)),
    el("div", "section-title", "Level"), lv,
    el("div", "section-title", "Violation (tick all that apply)"), vbox,
    h("label", { class: "cl-notes" }, "Description of the incident", details),
    el("div", "section-title", "Previous write-ups"), prior,
    h("label", { class: "cl-notes" }, "Corrective action expected", plan),
    h("label", { class: "cl-notes" }, "Consequences if not corrected", conseq),
    el("div", "section-title", "Your signature (issued by)"), isig.wrap,
    h("button", { class: "linkish", type: "button", onclick: () => isig.clear() }, "Clear signature"),
    h("p", { class: "note", text: "When you issue it, the employee must read and sign it the next time they open the app (right away if it's open). It can be withdrawn later but not edited or deleted." }), err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const u = S.users.find((x) => x.id === who.value);
      const fail = (m) => { err.textContent = m; err.hidden = false; };
      if (!u) return fail("Choose the employee.");
      if (!level) return fail("Choose the level.");
      if (!type.value) return fail("Choose the type of action.");
      if (!viol.size) return fail("Tick at least one violation.");
      if (!details.value.trim()) return fail("Describe the incident.");
      if (!plan.value.trim()) return fail("Write the corrective action expected.");
      if (isig.isEmpty()) return fail("Sign as the issuer.");
      const btn = ev.currentTarget; btn.disabled = true;
      const r = newRef("writeUps"); const now = Date.now();
      const priorList = S.writeUps.filter((w) => w.uid === u.id && w.status !== "void").map((w) => `${WU_LEVEL[w.level].name} · ${w.type ? w.type + " · " : ""}${w.reason} · ${fmtDay(w.incidentDate, { month: "short", day: "numeric", year: "numeric" })}`);
      try {
        await fb.setDoc(r, { number: "WU-" + new Date(now).toISOString().slice(2, 10).replace(/-/g, "") + "-" + r.id.slice(0, 3).toUpperCase(),
          uid: u.id, name: u.name, role: u.role, level, type: type.value, violations: [...viol], reason: [...viol].join(", "), details: details.value.trim(), actionPlan: plan.value.trim(), consequences: conseq.value.trim(),
          prior: priorList, incidentDate: date.value || dayKey(), issuerSignature: isig.toDataURL(), status: "active", createdAt: now, serverAt: fb.serverTimestamp(), createdByUid: S.user.uid, createdByName: S.me.name });
        toast(`${WU_LEVEL[level].name} write-up issued to ${u.name}. They'll be asked to sign it.`, 3500); S.atTab = "writeups"; closeSheet(); render();
      } catch (e) { fail(errText(e)); btn.disabled = false; }
    } }, "Issue write-up"))]);
  requestAnimationFrame(() => isig.fit());
}

/* ================================================================
   Onsite Tools (Home). Request change order: a foreman describes a
   problem found on site (job, what's wrong, whether the homeowner
   knows, what they think needs doing, photos, measurements). It goes
   to the office right away: admins get an Action required pop-up and
   decide (In review / Approved / Declined) with a note the foreman sees.
   changeOrders/{id}.
   ================================================================ */
const CO_STATUS = { new: ["out", "New"], review: ["low", "In review"], approved: ["ok", "Approved"], declined: ["", "Declined"] };
const CO_AWARE = { yes: "Yes, they know", no: "No, not yet", unsure: "Not sure" };
function startOnsiteData() {
  listen(isAdmin() ? fb.query(col("changeOrders"), fb.orderBy("createdAt", "desc"), fb.limit(300)) : fb.query(col("changeOrders"), fb.where("createdByUid", "==", S.user.uid)),
    (s) => { const before = new Set(S.cos.filter((c) => c.status === "new").map((c) => c.id));
      S.cos = s.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => b.createdAt - a.createdAt);
      const fresh = S.cosLoaded && S.cos.some((c) => c.status === "new" && !before.has(c.id) && c.createdByUid !== S.user.uid); S.cosLoaded = true;
      if (["home", "onsite"].includes(S.view)) render(); coMaybePrompt(fresh); noticesCheck(); });
}
const coJob = (c) => [c.po, c.jobName].filter(Boolean).join(" · ") || "No job given";
function coRow(c, showWho) {
  const st = CO_STATUS[c.status] || ["", c.status];
  return h("button", { class: "row cl-hrow co-row", type: "button", onclick: () => openChangeOrder(c) },
    c.photos && c.photos[0] ? h("img", { class: "tool-thumb", src: c.photos[0], alt: "" }) : null,
    h("span", { class: "sds-row-main" }, el("b", null, `${c.number} · ${coJob(c)}`), el("small", null, [showWho ? c.createdByName : "", fmtWhen(c.createdAt), (c.problem || "").slice(0, 70)].filter(Boolean).join(" · "))),
    el("span", "tag " + st[0], st[1]), el("span", "chev", "›"));
}
function renderOnsite(view) {
  $("viewTitle").textContent = "Onsite Tools";
  view.replaceChildren();
  const tile = (icon, name, desc, go) => h("button", { class: "onsite-tile", type: "button", onclick: go },
    h("span", { class: "sr-icon" }, homeIcon(icon)), h("span", { class: "sr-text" }, el("span", "sr-name", name), el("span", "sr-desc", desc)), el("span", "sr-go", "Start ›"));
  view.append(h("div", { class: "onsite-tiles" },
    tile("changeorder", "Request change order", "Found something on site that changes the job? Send it to the office with photos and measurements.", openChangeOrderForm),
    tile("incident", "Report incident / near miss", "Someone hurt, a close call, or a near miss? Report it the same day.", openIncidentForm),
    tile("damage", "Report damage", "Damaged something at a job? Take a picture, say what happened and who caused it.", openDamageForm)));
  if (isAdmin()) {
    const tab = ["ir", "dr"].includes(S.onsiteTab) ? S.onsiteTab : "co";
    const nCo = S.cos.filter((c) => c.status === "new" || c.status === "review").length, nIr = S.incidents.filter((r) => r.status !== "closed").length, nDr = S.damages.filter((x) => x.status !== "done").length;
    view.append(h("div", { class: "seg onsite-tabs" },
      h("button", { class: "chip", type: "button", "aria-pressed": String(tab === "co"), onclick: () => { S.onsiteTab = "co"; render(); } }, `Change orders${nCo ? ` (${nCo})` : ""}`),
      h("button", { class: "chip", type: "button", "aria-pressed": String(tab === "ir"), onclick: () => { S.onsiteTab = "ir"; render(); } }, `Incidents${nIr ? ` (${nIr})` : ""}`),
      h("button", { class: "chip", type: "button", "aria-pressed": String(tab === "dr"), onclick: () => { S.onsiteTab = "dr"; render(); } }, `Damage${nDr ? ` (${nDr})` : ""}`)));
    if (tab === "dr") {
      const f = S.drFilter || "open"; const seg = h("div", { class: "seg" });
      [["open", "To complete"], ["done", "Completed"], ["all", "All"]].forEach(([k, l]) => seg.append(h("button", { class: "chip", type: "button", "aria-pressed": String(f === k), onclick: () => { S.drFilter = k; render(); } }, l)));
      const list = S.damages.filter((x) => f === "all" || (f === "open" ? x.status !== "done" : x.status === "done"));
      view.append(el("div", "section-title", "Damage reports"), seg, list.length ? h("div", { class: "rows" }, ...list.map((x) => drRow(x, true))) : h("p", { class: "note", text: "Nothing here." }),
        h("button", { class: "linkish", type: "button", onclick: () => { S.atTab = "damage"; go("admintools"); } }, "Monthly costs and warranty callbacks › Admin Tools"));
    } else
    if (tab === "co") {
      const f = S.coFilter || "open";
      const seg = h("div", { class: "seg" });
      [["open", "To handle"], ["approved", "Approved"], ["declined", "Declined"], ["all", "All"]].forEach(([k, l]) => seg.append(h("button", { class: "chip", type: "button", "aria-pressed": String(f === k), onclick: () => { S.coFilter = k; render(); } }, l)));
      const list = S.cos.filter((c) => f === "all" || (f === "open" ? c.status === "new" || c.status === "review" : c.status === f));
      view.append(el("div", "section-title", "Change order requests"), seg,
        list.length ? h("div", { class: "rows" }, ...list.map((c) => coRow(c, true))) : h("p", { class: "note", text: "Nothing here." }));
    } else {
      const f = S.irFilter || "open";
      const seg = h("div", { class: "seg" });
      [["open", "To follow up"], ["closed", "Closed"], ["injury", "Injuries"], ["nearmiss", "Near misses"], ["all", "All"]].forEach(([k, l]) => seg.append(h("button", { class: "chip", type: "button", "aria-pressed": String(f === k), onclick: () => { S.irFilter = k; render(); } }, l)));
      const list = S.incidents.filter((r) => f === "all" || (f === "open" ? r.status !== "closed" : f === "closed" ? r.status === "closed" : r.kind === f));
      const yr = String(new Date().getFullYear()), thisYear = S.incidents.filter((r) => (r.date || "").startsWith(yr));
      const cnt = (k) => thisYear.filter((r) => r.kind === k).length;
      view.append(el("div", "section-title", `This year (${yr})`),
        h("div", { class: "ir-stats" }, ...[["injury", "Injuries"], ["nearmiss", "Near misses"], ["property", "Property"], ["vehicle", "Vehicle"]].map(([k, l]) => h("div", { class: "ir-stat" }, el("b", null, String(cnt(k))), el("span", null, l)))),
        h("p", { class: "note", text: (() => { const last = S.incidents.filter((r) => r.kind === "injury").map((r) => r.date).sort().pop(); if (!last) return "No injuries reported yet."; const d = Math.round((keyDate(dayKey()) - keyDate(last)) / 864e5); return `${d} day${d === 1 ? "" : "s"} since the last reported injury.`; })() }),
        el("div", "section-title", "Incident reports"), seg,
        list.length ? h("div", { class: "rows" }, ...list.map((r) => irRow(r, true))) : h("p", { class: "note", text: "Nothing here." }),
        S.incidents.length ? h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: exportIncidents }, "Download incident log (CSV)")) : null);
    }
  } else {
    const mine = S.cos.filter((c) => c.createdByUid === S.user.uid), myIr = S.incidents.filter((r) => r.createdByUid === S.user.uid);
    view.append(el("div", "section-title", "My change order requests"),
      mine.length ? h("div", { class: "rows" }, ...mine.map((c) => coRow(c))) : h("p", { class: "note", text: "Requests you send show here with the office's answer." }),
      el("div", "section-title", "My incident reports"),
      myIr.length ? h("div", { class: "rows" }, ...myIr.map((r) => irRow(r))) : h("p", { class: "note", text: "Reports you send show here with the office's follow-up." }),
      el("div", "section-title", "My damage reports"),
      (() => { const myDr = S.damages.filter((x) => x.createdByUid === S.user.uid); return myDr.length ? h("div", { class: "rows" }, ...myDr.map((x) => drRow(x))) : h("p", { class: "note", text: "Damage you report shows here." }); })());
  }
  view.append(h("div", { class: "section-row disabled onsite-soon" }, h("span", { class: "sr-icon" }, homeIcon("documents")), h("span", { class: "sr-text" }, el("span", "sr-name", "More onsite tools"), el("span", "sr-desc", "Daily site reports, job photos and more")), el("span", "tag acc", "Coming soon")));
}
function coDetail(c) {
  const kv = h("dl", { class: "kv" }); const add = (k, v) => { if (v) kv.append(h("dt", { text: k }), h("dd", { text: v })); };
  add("Job", coJob(c)); add("Requested by", `${c.createdByName}${c.crewName ? " · " + c.crewName : ""} (${ROLE_LABEL[c.createdByRole] || ""})`); add("Sent", fmtWhen(c.createdAt));
  add("Homeowner aware", CO_AWARE[c.homeownerAware] || c.homeownerAware);
  return [kv,
    el("div", "section-title", "The problem"), h("p", { class: "co-text", text: c.problem }),
    el("div", "section-title", "What needs to be done"), h("p", { class: "co-text", text: c.recommendation }),
    c.measurements && c.measurements.length ? h("div", {}, el("div", "section-title", "Measurements"), h("table", { class: "co-meas" }, ...c.measurements.map((m) => h("tr", {}, h("td", { text: m.label }), h("td", { text: m.value }))))) : null,
    c.measureNotes ? h("p", { class: "note", text: c.measureNotes }) : null,
    c.photos && c.photos.length ? h("div", {}, el("div", "section-title", `Photos (${c.photos.length})`), h("div", { class: "co-photos" }, ...c.photos.map((p, i) => h("a", { href: "#", onclick: (e) => { e.preventDefault(); openPhotoViewer(c.photos, i); } }, h("img", { src: p, alt: `Photo ${i + 1}` }))))) : null];
}
function openPhotoViewer(list, i) {
  const img = h("img", { src: list[i], alt: "" });
  const box = h("div", { class: "pdf-viewer co-viewer", role: "dialog" },
    h("div", { class: "pdf-bar" }, h("button", { class: "secondary", type: "button", onclick: () => box.remove() }, "Close"), el("b", "pdf-title", `Photo ${i + 1} of ${list.length}`),
      h("div", { class: "pdf-zbtns" }, h("button", { class: "icon-btn", type: "button", "aria-label": "Previous", disabled: i ? null : "", onclick: () => { box.remove(); openPhotoViewer(list, i - 1); } }, "‹"),
        h("button", { class: "icon-btn", type: "button", "aria-label": "Next", disabled: i < list.length - 1 ? null : "", onclick: () => { box.remove(); openPhotoViewer(list, i + 1); } }, "›"))),
    h("div", { class: "pdf-pages" }, img));
  document.body.append(box);
}
function openChangeOrder(c) {
  const st = CO_STATUS[c.status] || ["", c.status];
  if (isAdmin() && c.status === "new") fb.updateDoc(ref("changeOrders", c.id), { status: "review", seenAt: Date.now(), seenBy: S.me.name }).catch(() => {});
  const note = h("textarea", { rows: "2", maxlength: "1000", placeholder: "Note for the foreman (e.g. approved: go ahead, price to follow)" });
  const decide = (status) => async (ev) => {
    if (status === "declined" && !note.value.trim()) { toast("Say why it's declined."); return; }
    const btn = ev.currentTarget; btn.disabled = true;
    try { await fb.updateDoc(ref("changeOrders", c.id), { status, decidedAt: Date.now(), decidedBy: S.me.name, decidedByUid: S.user.uid, decisionNote: note.value.trim(), requesterSeenAt: null }); toast(status === "approved" ? "Approved" : "Declined"); closeSheet(); }
    catch (e) { toast(errText(e)); btn.disabled = false; }
  };
  openSheet([h("div", { class: "sds-title" }, h("h2", { text: "Change order " + c.number }), el("span", "tag " + (isAdmin() && c.status === "new" ? "low" : st[0]), isAdmin() && c.status === "new" ? "In review" : st[1])),
    c.decidedAt ? h("div", { class: "co-decision " + c.status }, el("b", null, `${st[1]} by ${c.decidedBy} · ${fmtWhen(c.decidedAt)}`), c.decisionNote ? h("p", { text: c.decisionNote }) : null) : null,
    ...coDetail(c),
    isAdmin() && (c.status === "new" || c.status === "review") ? h("div", {}, el("div", "section-title", "Your answer"), note,
      h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: decide("declined") }, "Decline"), h("button", { class: "primary", type: "button", onclick: decide("approved") }, "Approve"))) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Done"))]);
}
function openChangeOrderForm() {
  const jobs = S.jobs.filter((j) => j.active !== false);
  const job = h("select", {}, h("option", { value: "" }, "Choose the job"), ...jobs.map((j) => h("option", { value: j.id }, j.po ? `${j.po} · ${j.name}` : j.name)), h("option", { value: "__other" }, "Not listed: type the job number"));
  const jobOther = h("input", { type: "text", maxlength: "80", placeholder: "Job number / address", hidden: "" });
  job.addEventListener("change", () => { jobOther.hidden = job.value !== "__other"; if (!jobOther.hidden) jobOther.focus(); });
  const problem = h("textarea", { rows: "4", maxlength: "3000", placeholder: "What did you find? e.g. Second crack on the north wall, bigger than quoted, water coming in at the footing." });
  let aware = "";
  const aw = h("div", { class: "co-aware" });
  const drawAw = () => aw.replaceChildren(...Object.entries(CO_AWARE).map(([k, l]) => h("button", { type: "button", class: "chip", "aria-pressed": String(aware === k), onclick: () => { aware = k; drawAw(); } }, l)));
  drawAw();
  const rec = h("textarea", { rows: "4", maxlength: "3000", placeholder: "What you think needs to be done: extra piers, more injection, excavation, materials…" });
  const photos = [];
  const pv = h("div", { class: "co-photos edit" });
  const file = h("input", { type: "file", accept: "image/*", multiple: "", hidden: "" });
  const drawPv = () => { pv.replaceChildren(...photos.map((p, i) => h("div", { class: "co-ph" }, h("img", { src: p, alt: "" }), h("button", { type: "button", class: "co-x", "aria-label": "Remove photo", onclick: () => { photos.splice(i, 1); drawPv(); } }, "×"))),
    photos.length < 8 ? h("button", { type: "button", class: "co-add", onclick: () => file.click() }, h("span", { text: "+" }), el("small", null, photos.length ? "Add more" : "Add photos")) : null); };
  file.addEventListener("change", async () => { const fs = [...(file.files || [])]; file.value = "";
    for (const f of fs) { if (photos.length >= 8) { toast("Up to 8 photos."); break; } try { photos.push(await shrinkImage(f, 900)); } catch (e) { toast("Couldn't read a photo."); } } drawPv(); });
  drawPv();
  const meas = [];
  const mbox = h("div", { class: "co-mlist" });
  const addMeas = (label = "", value = "") => { const r = { label, value }; meas.push(r);
    const l = h("input", { type: "text", maxlength: "60", placeholder: "What (e.g. Crack length)", value: label }), v = h("input", { type: "text", maxlength: "40", placeholder: "Size (e.g. 2.4 m)", value: value });
    l.addEventListener("input", () => { r.label = l.value; }); v.addEventListener("input", () => { r.value = v.value; });
    const row = h("div", { class: "co-mrow" }, l, v, h("button", { type: "button", class: "icon-btn", "aria-label": "Remove", onclick: () => { meas.splice(meas.indexOf(r), 1); row.remove(); } }, "×"));
    mbox.append(row); };
  addMeas(); addMeas();
  const mnotes = h("input", { type: "text", maxlength: "200", placeholder: "Notes on the measurements (optional)" });
  const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: "Request change order" }),
    h("label", { class: "cl-notes" }, "Job number", job, jobOther),
    h("label", { class: "cl-notes" }, "What is the problem?", problem),
    el("div", "section-title", "Is the homeowner aware?"), aw,
    h("label", { class: "cl-notes" }, "What do you think needs to be done?", rec),
    el("div", "section-title", "Pictures"), pv, file,
    el("div", "section-title", "Measurements"), mbox, h("button", { class: "linkish", type: "button", onclick: () => addMeas() }, "+ Add a measurement"), mnotes,
    err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const fail = (m) => { err.textContent = m; err.hidden = false; err.scrollIntoView({ block: "center" }); };
      const j = jobs.find((x) => x.id === job.value);
      if (!j && !(job.value === "__other" && jobOther.value.trim())) return fail("Choose the job (or type the job number).");
      if (!problem.value.trim()) return fail("Describe the problem.");
      if (!aware) return fail("Say whether the homeowner is aware.");
      if (!rec.value.trim()) return fail("Say what you think needs to be done.");
      if (!photos.length) return fail("Add at least one photo.");
      const size = photos.reduce((n, p) => n + p.length, 0); if (size > 900000) return fail("The photos are too big together. Remove one or two.");
      const btn = ev.currentTarget; btn.disabled = true; btn.textContent = "Sending…";
      const r = newRef("changeOrders"); const now = Date.now(); const crew = S.crews.find((c) => c.id === S.me.crewId);
      try {
        await fb.setDoc(r, { number: "CR-" + new Date(now).toISOString().slice(2, 10).replace(/-/g, "") + "-" + r.id.slice(0, 3).toUpperCase(),
          jobId: j ? j.id : "", jobName: j ? j.name : jobOther.value.trim(), po: j ? j.po || "" : "",
          problem: problem.value.trim(), homeownerAware: aware, recommendation: rec.value.trim(), photos,
          measurements: meas.filter((m) => (m.label || "").trim() || (m.value || "").trim()).map((m) => ({ label: m.label.trim(), value: m.value.trim() })), measureNotes: mnotes.value.trim(),
          status: "new", createdAt: now, serverAt: fb.serverTimestamp(), createdByUid: S.user.uid, createdByName: S.me.name, createdByRole: S.me.role, crewName: crew ? crew.name : "" });
        closeSheet(); toast("Change order request sent to the office."); S.view !== "onsite" && go("onsite");
      } catch (e) { fail(errText(e)); btn.disabled = false; btn.textContent = "Send request"; }
    } }, "Send request"))]);
}
// ---- Admin: new change order requests pop up right away (and when the app opens).
let coPromptedAt = 0;
function coMaybePrompt(force) {
  if (!isAdmin() || !S.cosLoaded || $("app").hidden) return;
  const fresh = S.cos.filter((c) => c.status === "new" && c.createdByUid !== S.user.uid).sort((a, b) => b.createdAt - a.createdAt);
  if (!fresh.length) return;
  if (!force && Date.now() - coPromptedAt < 20 * 60e3) return;
  if ($("splash") || $("eula") || $("palert") || $("pwu") || $("celebrate") || !$("sheet").hidden || !$("itemSheet").hidden) { setTimeout(() => coMaybePrompt(force), 2500); return; }
  coPromptedAt = Date.now();
  const c = fresh[0];
  openSheet([h("div", { class: "cl-alert" }, homeIcon("changeorder"), h("div", {}, el("div", "cl-alert-k", "Action required"), h("h2", { text: fresh.length > 1 ? `${fresh.length} change order requests` : "Change order request" }))),
    h("p", { class: "co-who", text: `${c.createdByName}${c.crewName ? " (" + c.crewName + ")" : ""} · ${c.number} · ${fmtWhen(c.createdAt)}` }),
    ...coDetail(c),
    fresh.length > 1 ? h("p", { class: "note", text: `and ${fresh.length - 1} more waiting in Onsite Tools.` }) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Later"),
      h("button", { class: "primary", type: "button", onclick: () => { closeSheet(); go("onsite"); openChangeOrder(c); } }, "Review & answer"))]);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") setTimeout(() => coMaybePrompt(), 3400); });

/* ================================================================
   Incident & near-miss reports (Onsite Tools, and the Safety shield).
   Anyone reports what happened: kind, when, where, what happened, who
   was hurt and how it was treated, witnesses, what was done right away,
   photos. It goes to the office right away (Action required pop-up);
   admins add the cause and corrective action, tick off a WSIB Form 7
   when one is needed, and close it. incidents/{id}.
   ================================================================ */
const IR_KIND = { injury: ["out", "Injury"], nearmiss: ["low", "Near miss"], property: ["acc", "Property damage"], vehicle: ["acc", "Vehicle"], other: ["", "Other"] };
const IR_TREAT = { none: "No treatment needed", firstaid: "First aid on site", medical: "Saw a doctor, clinic or hospital", losttime: "Missed work after the day it happened" };
const IR_STATUS = { new: ["out", "New"], review: ["low", "In review"], closed: ["ok", "Closed"] };
const irWsib = (r) => r.kind === "injury" && (r.treatment === "medical" || r.treatment === "losttime");
const irWhere = (r) => [r.po, r.jobName].filter(Boolean).join(" · ") || r.location || "No place given";
const irWhen = (r) => fmtDay(r.date, { weekday: "short", month: "short", day: "numeric", year: "numeric" }) + (r.time ? " · " + r.time : "");
function startIncidentData() {
  listen(isAdmin() ? fb.query(col("incidents"), fb.orderBy("createdAt", "desc"), fb.limit(400)) : fb.query(col("incidents"), fb.where("createdByUid", "==", S.user.uid)),
    (s) => { const before = new Set(S.incidents.filter((r) => r.status === "new").map((r) => r.id));
      S.incidents = s.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => b.createdAt - a.createdAt);
      const fresh = S.irLoaded && S.incidents.some((r) => r.status === "new" && !before.has(r.id) && r.createdByUid !== S.user.uid); S.irLoaded = true;
      if (["home", "onsite"].includes(S.view)) render(); irMaybePrompt(fresh); noticesCheck(); });
}
function irRow(r, showWho) {
  const st = IR_STATUS[r.status] || ["", r.status], k = IR_KIND[r.kind] || ["", r.kind];
  return h("button", { class: "row cl-hrow co-row ir-row", type: "button", onclick: () => openIncident(r) },
    r.photos && r.photos[0] ? h("img", { class: "tool-thumb", src: r.photos[0], alt: "" }) : h("span", { class: "ir-ic " + k[0] }, homeIcon("incident")),
    h("span", { class: "sds-row-main" }, el("b", null, `${k[1]} · ${irWhere(r)}`), el("small", null, [r.number, showWho ? r.createdByName : "", irWhen(r), (r.description || "").slice(0, 60)].filter(Boolean).join(" · "))),
    el("span", "tag " + st[0], st[1]), el("span", "chev", "›"));
}
function irDetail(r) {
  const kv = h("dl", { class: "kv" }); const add = (k, v) => { if (v) kv.append(h("dt", { text: k }), h("dd", { text: v })); };
  add("What", (IR_KIND[r.kind] || ["", r.kind])[1]); add("When", irWhen(r)); add("Where", irWhere(r));
  if (r.location && (r.po || r.jobName)) add("Exact spot", r.location);
  add("Reported by", `${r.createdByName}${r.crewName ? " · " + r.crewName : ""} · ${fmtWhen(r.createdAt)}`);
  if (r.kind === "injury") { add("Who was hurt", r.injured); add("Injury", r.injury); add("Treatment", IR_TREAT[r.treatment] || r.treatment); }
  add("Witnesses", r.witnesses);
  return [kv,
    irWsib(r) ? h("div", { class: "ir-wsib" + (r.form7At ? " done" : "") }, el("b", null, r.form7At ? `WSIB Form 7 filed ${fmtDay(r.form7At)}` : "WSIB: this injury needed health care or time off"),
      r.form7At ? null : h("p", { text: "The employer may need to file a Form 7 with WSIB within 3 business days of learning about it." })) : null,
    el("div", "section-title", "What happened"), h("p", { class: "co-text", text: r.description }),
    r.immediate ? h("div", {}, el("div", "section-title", "What was done right away"), h("p", { class: "co-text", text: r.immediate })) : null,
    r.photos && r.photos.length ? h("div", {}, el("div", "section-title", `Photos (${r.photos.length})`), h("div", { class: "co-photos" }, ...r.photos.map((p, i) => h("a", { href: "#", onclick: (e) => { e.preventDefault(); openPhotoViewer(r.photos, i); } }, h("img", { src: p, alt: `Photo ${i + 1}` }))))) : null];
}
function irClosure(r) {
  if (r.status !== "closed") return null;
  return h("div", { class: "co-decision approved" }, el("b", null, `Closed by ${r.closedByName} · ${fmtWhen(r.closedAt)}`),
    r.cause ? h("p", {}, el("b", null, "Cause: "), document.createTextNode(r.cause)) : null,
    r.corrective ? h("p", {}, el("b", null, "What we're changing: "), document.createTextNode(r.corrective)) : null,
    r.closeNote ? h("p", { text: r.closeNote }) : null);
}
function openIncident(r) {
  const st = IR_STATUS[r.status] || ["", r.status];
  if (isAdmin() && r.status === "new" && r.createdByUid !== S.user.uid) fb.updateDoc(ref("incidents", r.id), { status: "review", seenAt: Date.now(), seenBy: S.me.name }).catch(() => {});
  const open = r.status !== "closed";
  const cause = h("textarea", { rows: "2", maxlength: "2000", placeholder: "Why did it happen? e.g. no spotter while backing up, wet plank, missing guard" }); cause.value = r.cause || "";
  const fix = h("textarea", { rows: "2", maxlength: "2000", placeholder: "What we're changing so it doesn't happen again (crews see this)" }); fix.value = r.corrective || "";
  const note = h("textarea", { rows: "2", maxlength: "1000", placeholder: "Note for the person who reported it (optional)" }); note.value = r.closeNote || "";
  const f7 = h("input", { type: "checkbox" }); f7.checked = !!r.form7At;
  const f7d = h("input", { type: "date", value: r.form7At || dayKey() });
  const save = (close) => async (ev) => {
    if (close && !fix.value.trim()) { toast("Say what's being changed before closing it."); return; }
    const btn = ev.currentTarget; btn.disabled = true;
    const up = { cause: cause.value.trim(), corrective: fix.value.trim(), closeNote: note.value.trim(), updatedAt: Date.now() };
    if (irWsib(r)) up.form7At = f7.checked ? f7d.value || dayKey() : null;
    if (close) Object.assign(up, { status: "closed", closedAt: Date.now(), closedByUid: S.user.uid, closedByName: S.me.name, requesterSeenAt: null });
    else if (r.status === "new") up.status = "review";
    try { await fb.updateDoc(ref("incidents", r.id), up); toast(close ? "Report closed" : "Saved"); closeSheet(); }
    catch (e) { toast(errText(e)); btn.disabled = false; }
  };
  openSheet([h("div", { class: "sds-title" }, h("h2", { text: "Incident report " + r.number }), el("span", "tag " + (isAdmin() && r.status === "new" ? "low" : st[0]), isAdmin() && r.status === "new" ? "In review" : st[1])),
    irClosure(r),
    ...irDetail(r),
    isAdmin() && open ? h("div", { class: "ir-admin" }, el("div", "section-title", "Follow-up (office)"),
      h("label", { class: "cl-notes" }, "Cause", cause), h("label", { class: "cl-notes" }, "Corrective action", fix),
      irWsib(r) ? h("label", { class: "check ir-f7" }, f7, el("span", null, "WSIB Form 7 filed on"), f7d) : null,
      h("label", { class: "cl-notes" }, "Note for the reporter", note),
      h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: save(false) }, "Save"), h("button", { class: "primary", type: "button", onclick: save(true) }, "Close report"))) : null,
    isAdmin() && !open ? h("div", { class: "actions" }, h("button", { class: "linkish", type: "button", onclick: async () => { try { await fb.updateDoc(ref("incidents", r.id), { status: "review", reopenedAt: Date.now() }); toast("Reopened"); closeSheet(); } catch (e) { toast(errText(e)); } } }, "Reopen")) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Done"))]);
}
function openIncidentForm() {
  const jobs = S.jobs.filter((j) => j.active !== false);
  let kind = "";
  const kinds = h("div", { class: "co-aware ir-kinds" });
  const injBox = h("div", { class: "ir-inj", hidden: "" });
  const drawK = () => { kinds.replaceChildren(...Object.entries(IR_KIND).map(([k, v]) => h("button", { type: "button", class: "chip", "aria-pressed": String(kind === k), onclick: () => { kind = k; drawK(); } }, v[1]))); injBox.hidden = kind !== "injury"; };
  const now = new Date();
  const date = h("input", { type: "date", value: dayKey(), max: dayKey() });
  const time = h("input", { type: "time", value: String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0") });
  const job = h("select", {}, h("option", { value: "" }, "Not at a job / not listed"), ...jobs.map((j) => h("option", { value: j.id }, j.po ? `${j.po} · ${j.name}` : j.name)));
  const place = h("input", { type: "text", maxlength: "120", placeholder: "Where exactly? e.g. basement stairs, shop, Hwy 417 on-ramp" });
  const desc = h("textarea", { rows: "4", maxlength: "3000", placeholder: "What happened, step by step. e.g. Carrying a bag of mortar down the stairs, the bottom step was wet and I slipped." });
  const injured = h("input", { type: "text", maxlength: "120", placeholder: "Name(s)", value: S.me.name });
  const injury = h("input", { type: "text", maxlength: "200", placeholder: "e.g. Cut on left hand, sore lower back" });
  let treat = "";
  const tr = h("div", { class: "ir-treat" });
  const drawT = () => tr.replaceChildren(...Object.entries(IR_TREAT).map(([k, l]) => h("button", { type: "button", class: "chip", "aria-pressed": String(treat === k), onclick: () => { treat = k; drawT(); } }, l)));
  drawT();
  injBox.append(h("label", { class: "cl-notes" }, "Who was hurt?", injured), h("label", { class: "cl-notes" }, "What's the injury?", injury), el("div", "section-title", "Treatment"), tr);
  drawK();
  const wit = h("input", { type: "text", maxlength: "300", placeholder: "Names (and phone if they're not with ProCore)" });
  const imm = h("textarea", { rows: "2", maxlength: "2000", placeholder: "e.g. Cleaned and bandaged the cut, dried the stairs, put a mat down" });
  const photos = [];
  const pv = h("div", { class: "co-photos edit" });
  const file = h("input", { type: "file", accept: "image/*", multiple: "", hidden: "" });
  const drawPv = () => { pv.replaceChildren(...photos.map((p, i) => h("div", { class: "co-ph" }, h("img", { src: p, alt: "" }), h("button", { type: "button", class: "co-x", "aria-label": "Remove photo", onclick: () => { photos.splice(i, 1); drawPv(); } }, "×"))),
    photos.length < 6 ? h("button", { type: "button", class: "co-add", onclick: () => file.click() }, h("span", { text: "+" }), el("small", null, photos.length ? "Add more" : "Add photos")) : null); };
  file.addEventListener("change", async () => { const fs = [...(file.files || [])]; file.value = "";
    for (const f of fs) { if (photos.length >= 6) { toast("Up to 6 photos."); break; } try { photos.push(await shrinkImage(f, 900)); } catch (e) { toast("Couldn't read a photo."); } } drawPv(); });
  drawPv();
  const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: "Report an incident or near miss" }),
    h("p", { class: "note ir-911" }, "Someone hurt badly? Call ", h("a", { href: "tel:911" }, "911"), " first. Report it here after."),
    el("div", "section-title", "What kind?"), kinds,
    h("div", { class: "fields" }, h("label", {}, "Date", date), h("label", {}, "Time", time)),
    h("label", { class: "cl-notes" }, "Job", job), h("label", { class: "cl-notes" }, "Where exactly?", place),
    h("label", { class: "cl-notes" }, "What happened?", desc),
    injBox,
    h("label", { class: "cl-notes" }, "Witnesses (optional)", wit),
    h("label", { class: "cl-notes" }, "What was done right away? (optional)", imm),
    el("div", "section-title", "Pictures (optional)"), pv, file,
    err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const fail = (m) => { err.textContent = m; err.hidden = false; err.scrollIntoView({ block: "center" }); };
      const j = jobs.find((x) => x.id === job.value);
      if (!kind) return fail("Choose what kind of incident it was.");
      if (!date.value || date.value > dayKey()) return fail("Choose the date it happened.");
      if (!j && !place.value.trim()) return fail("Choose the job or say where it happened.");
      if (!desc.value.trim()) return fail("Describe what happened.");
      if (kind === "injury" && !injured.value.trim()) return fail("Say who was hurt.");
      if (kind === "injury" && !injury.value.trim()) return fail("Describe the injury.");
      if (kind === "injury" && !treat) return fail("Choose the treatment.");
      const size = photos.reduce((n, p) => n + p.length, 0); if (size > 900000) return fail("The photos are too big together. Remove one or two.");
      const btn = ev.currentTarget; btn.disabled = true; btn.textContent = "Sending…";
      const r = newRef("incidents"); const t = Date.now(); const crew = S.crews.find((c) => c.id === S.me.crewId);
      try {
        await fb.setDoc(r, { number: "IR-" + new Date(t).toISOString().slice(2, 10).replace(/-/g, "") + "-" + r.id.slice(0, 3).toUpperCase(),
          kind, date: date.value, time: time.value, jobId: j ? j.id : "", jobName: j ? j.name : "", po: j ? j.po || "" : "", location: place.value.trim(),
          description: desc.value.trim(), injured: kind === "injury" ? injured.value.trim() : "", injury: kind === "injury" ? injury.value.trim() : "", treatment: kind === "injury" ? treat : "",
          witnesses: wit.value.trim(), immediate: imm.value.trim(), photos,
          status: "new", createdAt: t, serverAt: fb.serverTimestamp(), createdByUid: S.user.uid, createdByName: S.me.name, createdByRole: S.me.role, crewName: crew ? crew.name : "" });
        closeSheet(); toast("Report sent to the office. Thank you for reporting it."); S.onsiteTab = "ir"; S.view !== "onsite" ? go("onsite") : render();
      } catch (e) { fail(errText(e)); btn.disabled = false; btn.textContent = "Send report"; }
    } }, "Send report"))]);
}
function exportIncidents() {
  const rows = [["Number", "Kind", "Date", "Time", "Job number", "Job", "Location", "What happened", "Who was hurt", "Injury", "Treatment", "WSIB Form 7 needed", "Form 7 filed", "Witnesses", "Done right away", "Photos", "Reported by", "Crew", "Reported at", "Status", "Cause", "Corrective action", "Closed by", "Closed at"]];
  for (const r of S.incidents) rows.push([r.number, (IR_KIND[r.kind] || ["", r.kind])[1], r.date, r.time, r.po, r.jobName, r.location, r.description, r.injured, r.injury, IR_TREAT[r.treatment] || "", irWsib(r) ? "Yes" : "", r.form7At || "", r.witnesses, r.immediate, (r.photos || []).length,
    r.createdByName, r.crewName, new Date(r.createdAt).toLocaleString("en-CA"), (IR_STATUS[r.status] || ["", r.status])[1], r.cause, r.corrective, r.closedByName, r.closedAt ? new Date(r.closedAt).toLocaleString("en-CA") : ""]);
  shareFile(`incident-log-${dayKey()}.csv`, toCsv(rows), "text/csv");
}
// ---- Admin: new incident reports pop up right away (and when the app opens).
let irPromptedAt = 0;
function irMaybePrompt(force) {
  if (!isAdmin() || !S.irLoaded || $("app").hidden) return;
  const fresh = S.incidents.filter((r) => r.status === "new" && r.createdByUid !== S.user.uid).sort((a, b) => (b.kind === "injury") - (a.kind === "injury") || b.createdAt - a.createdAt);
  if (!fresh.length) return;
  if (!force && Date.now() - irPromptedAt < 20 * 60e3) return;
  if ($("splash") || $("eula") || $("palert") || $("pwu") || $("celebrate") || !$("sheet").hidden || !$("itemSheet").hidden) { setTimeout(() => irMaybePrompt(force), 2700); return; }
  irPromptedAt = Date.now();
  const r = fresh[0], k = IR_KIND[r.kind] || ["", r.kind];
  openSheet([h("div", { class: "cl-alert" }, homeIcon("incident"), h("div", {}, el("div", "cl-alert-k", "Action required"), h("h2", { text: fresh.length > 1 ? `${fresh.length} incident reports` : `${k[1]} reported` }))),
    h("p", { class: "co-who", text: `${r.createdByName}${r.crewName ? " (" + r.crewName + ")" : ""} · ${r.number} · ${fmtWhen(r.createdAt)}` }),
    ...irDetail(r),
    fresh.length > 1 ? h("p", { class: "note", text: `and ${fresh.length - 1} more waiting in Onsite Tools.` }) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Later"),
      h("button", { class: "primary", type: "button", onclick: () => { closeSheet(); S.onsiteTab = "ir"; go("onsite"); openIncident(r); } }, "Review & follow up"))]);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") setTimeout(() => irMaybePrompt(), 3800); });

/* ================================================================
   Decision notices: when the office answers something you sent (time
   off, a change order, an incident report), a line shows on your main
   screen until you open or dismiss it (requesterSeenAt on the record),
   plus a quick message if the app is open when it happens.
   ================================================================ */
const NOTICE_DAYS = 30;
function myNotices() {
  if (!S.user) return [];
  const me = S.user.uid, recent = (t) => t && Date.now() - t < NOTICE_DAYS * 864e5;
  const n = [];
  S.toReqs.filter((r) => r.uid === me && (r.status === "approved" || r.status === "declined") && !r.requesterSeenAt && r.decidedByUid !== me && recent(r.decidedAt))
    .forEach((r) => n.push({ col: "timeOffRequests", id: r.id, at: r.decidedAt, cls: r.status === "approved" ? "ok" : "no", title: `Time off ${r.status}: ${fmtDates(r.dates)}`, by: r.decidedByName, note: r.decisionNote, open: openTimeOff }));
  S.cos.filter((c) => c.createdByUid === me && (c.status === "approved" || c.status === "declined") && !c.requesterSeenAt && c.decidedByUid !== me && recent(c.decidedAt))
    .forEach((c) => n.push({ col: "changeOrders", id: c.id, at: c.decidedAt, cls: c.status === "approved" ? "ok" : "no", title: `Change order ${c.status}: ${coJob(c)}`, by: c.decidedBy, note: c.decisionNote, open: () => openChangeOrder(c) }));
  S.incidents.filter((r) => r.createdByUid === me && r.status === "closed" && !r.requesterSeenAt && r.closedByUid !== me && recent(r.closedAt))
    .forEach((r) => n.push({ col: "incidents", id: r.id, at: r.closedAt, cls: "ok", title: `Incident report followed up: ${(IR_KIND[r.kind] || ["", r.kind])[1]} · ${irWhen(r)}`, by: r.closedByName, note: r.corrective || r.closeNote, open: () => openIncident(r) }));
  S.damages.filter((x) => x.createdByUid === me && x.status === "done" && !x.requesterSeenAt && x.completedByUid !== me && recent(x.completedAt))
    .forEach((x) => n.push({ col: "damageReports", id: x.id, at: x.completedAt, cls: "ok", title: `Damage repaired: ${coJob(x)}`, by: x.completedBy, note: x.repairNote, open: () => openDamageReport(x) }));
  return n.sort((a, b) => b.at - a.at);
}
function noticeSeen(x) {
  const list = { timeOffRequests: S.toReqs, changeOrders: S.cos, incidents: S.incidents, damageReports: S.damages }[x.col]; const d = list && list.find((r) => r.id === x.id); if (d) d.requesterSeenAt = Date.now();
  fb.updateDoc(ref(x.col, x.id), { requesterSeenAt: Date.now() }).catch(() => {});
}
function noticesCheck() {
  if (!S.toLoaded || !S.cosLoaded || !S.irLoaded || !S.drLoaded) return;
  const ns = myNotices();
  if (S.noticeKnown) { const f = ns.find((x) => !S.noticeKnown.has(x.col + "/" + x.id)); if (f) toast(`${f.title}. See your main screen.`, 4500); }
  S.noticeKnown = new Set(ns.map((x) => x.col + "/" + x.id));
}
function noticesBlock() {
  const ns = myNotices(); if (!ns.length) return null;
  const rows = ns.map((x) => h("div", { class: "notice " + x.cls },
    h("button", { class: "notice-main", type: "button", onclick: () => { noticeSeen(x); x.open(); if (S.view === "home") render(); } },
      el("span", "notice-ic", x.cls === "ok" ? "✓" : "✕"),
      h("span", { class: "notice-text" }, el("b", null, x.title), el("small", null, [x.by ? "By " + x.by : "", fmtWhen(x.at), x.note ? "“" + x.note + "”" : ""].filter(Boolean).join(" · ")))),
    h("button", { class: "notice-x", type: "button", "aria-label": "Dismiss", onclick: () => { noticeSeen(x); render(); } }, "×")));
  return h("div", {}, h("div", { class: "section-title notice-head" }, el("span", null, "Updates for you"),
      ns.length > 1 ? h("button", { class: "linkish", type: "button", onclick: () => { ns.forEach(noticeSeen); render(); } }, "Clear all") : null),
    h("div", { class: "notices" }, ...rows));
}

/* ================================================================
   Job List (admin, Home). The book of sold work: one record per job,
   keyed by job number (jobBook/{jobNumber}), with type, value, sold
   date and completed date. Tallies by type, total value, days of work
   (value ÷ $ per day, $4,000 by default) and a day-by-day graph of the
   open backlog, rebuilt from sold/completed dates. Open jobs are also
   kept in Jobs / POs so crews can pick them at checkout.
   ================================================================ */
const JB_TYPES = ["Crack injection", "Wall bracing / carbon fibre", "Underpinning / piers", "Waterproofing (exterior)", "Interior drainage / sump", "Window wells", "Concrete / parging", "Other"];
const JB_STATUS = { open: ["acc", "Open"], completed: ["ok", "Completed"], cancelled: ["", "Cancelled"] };
const jbId = (n) => String(n || "").trim().replace(/[\/#?\[\]\s]+/g, "-").slice(0, 100);
const jbPerDay = () => num((S.jbMeta && S.jbMeta.perDay) || 4000) || 4000;
const jbDays = (v) => Math.round(10 * num(v) / jbPerDay()) / 10;
const fmtDays = (d) => (d >= 100 ? Math.round(d).toLocaleString("en-CA") : d.toLocaleString("en-CA", { maximumFractionDigits: 1 })) + " day" + (d === 1 ? "" : "s");
function startJobBookData() {
  if (!isAdmin()) return;
  listen(col("jobBook"), (s) => { S.jobBook = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); S.jbLoaded = true; lbPublishSoon(); if (["joblist", "home", "jobview"].includes(S.view)) render(); });
  listen(ref("jobBookMeta", "settings"), (s) => { S.jbMeta = s.exists() ? s.data() : null; if (S.view === "joblist") render(); });
}
// Jobber has no sold date; its created date stands in for reports (the job record keeps sold date blank).
const jbSold = (j) => j.soldDate || j.createdDate || (j.createdAt ? dayKey(new Date(j.createdAt)) : dayKey());
// Was this job sold and not yet finished (or cancelled) on day k?
const jbOpenOn = (j, k) => jbSold(j) <= k && !(j.completedDate && j.completedDate <= k) && !(j.status === "completed" && !j.completedDate)
  && !(j.status === "cancelled" && (!j.cancelledDate || j.cancelledDate <= k));
function jbSeries(days) {
  const out = []; const today = dayKey();
  for (let i = days; i >= 0; i--) { const k = addDays(today, -i); const v = S.jobBook.filter((j) => jbOpenOn(j, k)).reduce((n, j) => n + num(j.value), 0); out.push({ k, v, d: jbDays(v) }); }
  return out;
}
function renderJobList(view) {
  $("viewTitle").textContent = "Job List";
  view.replaceChildren();
  const open = S.jobBook.filter((j) => (j.status || "open") === "open");
  const total = open.reduce((n, j) => n + num(j.value), 0);
  view.append(h("div", { class: "jb-tiles" },
    h("div", { class: "jb-tile hero" }, el("div", "k", "Days of work booked"), el("div", "v", fmtDays(jbDays(total))), el("div", "t2", `at ${money(jbPerDay(), 0)} a day`)),
    h("div", { class: "jb-tile" }, el("div", "k", "Open jobs"), el("div", "v", String(open.length))),
    h("div", { class: "jb-tile" }, el("div", "k", "Total value"), el("div", "v", money(total, 0))),
    h("div", { class: "jb-tile" }, el("div", "k", "Average job"), el("div", "v", open.length ? money(total / open.length, 0) : "–"))));
  // History graph
  const range = S.jbRange || 90, metric = S.jbMetric || "days";
  const chips = h("div", { class: "jb-ctrl" },
    h("div", { class: "seg" }, ...[[30, "30 days"], [90, "90 days"], [365, "1 year"]].map(([n, l]) => h("button", { class: "chip", type: "button", "aria-pressed": String(range === n), onclick: () => { S.jbRange = n; render(); } }, l))),
    h("div", { class: "seg" }, ...[["days", "Days"], ["value", "$ value"]].map(([k, l]) => h("button", { class: "chip", type: "button", "aria-pressed": String(metric === k), onclick: () => { S.jbMetric = k; render(); } }, l))));
  const series = jbSeries(range);
  const first = series[0], last = series[series.length - 1];
  const dv = last.v - first.v, dd = Math.round(10 * (last.d - first.d)) / 10;
  const trend = h("div", { class: "jb-trend " + (dv > 0 ? "up" : dv < 0 ? "down" : "flat") },
    el("b", null, dv > 0 ? "▲ Increasing" : dv < 0 ? "▼ Declining" : "● No change"),
    el("span", null, ` ${dd > 0 ? "+" : ""}${dd.toLocaleString("en-CA")} days (${dv >= 0 ? "+" : "−"}${money(Math.abs(dv), 0)}) since ${fmtDay(first.k, { month: "short", day: "numeric", year: range > 300 ? "numeric" : undefined })}`));
  const chartBox = h("div", { class: "jb-chart" });
  view.append(h("section", { class: "jb-card" }, h("div", { class: "jb-card-head" }, h("div", {}, el("div", "jb-ct", metric === "days" ? "Backlog: days of work" : "Backlog: value of open jobs"), trend), chips), chartBox,
    h("details", { class: "jb-table" }, h("summary", { text: "Show as a table" }), h("table", {}, h("thead", {}, h("tr", {}, h("th", { text: "Date" }), h("th", { class: "n", text: "Days" }), h("th", { class: "n", text: "Value" }))),
      h("tbody", {}, ...series.slice().reverse().filter((_, i) => range <= 30 || i % 7 === 0).map((p) => h("tr", {}, h("td", { text: fmtDay(p.k, { month: "short", day: "numeric", year: "numeric" }) }), h("td", { class: "n", text: String(p.d) }), h("td", { class: "n", text: money(p.v, 0) }))))))));
  requestAnimationFrame(() => jbDrawChart(chartBox, series, metric));
  // By type
  const types = new Map(); open.forEach((j) => { const t = j.type || "Not set"; const g = types.get(t) || { n: 0, v: 0 }; g.n++; g.v += num(j.value); types.set(t, g); });
  const rows = [...types.entries()].sort((a, b) => b[1].v - a[1].v); const max = rows.length ? rows[0][1].v : 1;
  view.append(h("section", { class: "jb-card" }, el("div", "jb-ct", "Open work by type of job"),
    rows.length ? h("div", { class: "jb-types" }, ...rows.map(([t, g]) => h("div", { class: "jb-type" },
      h("div", { class: "jb-type-top" }, el("b", null, t), el("span", "t2", `${g.n} job${g.n === 1 ? "" : "s"}`)),
      h("div", { class: "jb-bar" }, h("span", { style: `width:${Math.max(2, 100 * g.v / max)}%` })),
      h("div", { class: "jb-type-nums" }, el("span", null, money(g.v, 0)), el("span", null, fmtDays(jbDays(g.v))), el("span", "t2", total ? Math.round(100 * g.v / total) + "%" : "")))))
      : h("p", { class: "note", text: "No open jobs yet. Add jobs or import your job list." })));
  // List
  const q = h("input", { type: "search", placeholder: "Search job number, customer, address, type", value: S.jbQ || "", "aria-label": "Search jobs" });
  const f = S.jbFilter || "open";
  const seg = h("div", { class: "seg" }, ...[["open", `Open (${open.length})`], ["completed", "Completed"], ["cancelled", "Cancelled"], ["all", "All"]].map(([k, l]) => h("button", { class: "chip", type: "button", "aria-pressed": String(f === k), onclick: () => { S.jbFilter = k; render(); } }, l)));
  const list = h("div", { class: "rows" });
  const draw = () => { const t = (S.jbQ = q.value).trim().toLowerCase(); list.replaceChildren();
    const items = S.jobBook.filter((j) => f === "all" || (j.status || "open") === f).filter((j) => !t || [j.jobNumber, j.customer, j.address, j.type, j.notes, j.title, j.clientPhone, j.clientEmail, j.visitsAssignedTo, j.leadSource].join(" ").toLowerCase().includes(t))
      .sort((a, b) => jbSold(b).localeCompare(jbSold(a)) || String(b.jobNumber).localeCompare(String(a.jobNumber), undefined, { numeric: true }));
    if (!items.length) list.append(h("p", { class: "note", text: S.jobBook.length ? "No jobs match." : "No jobs yet." }));
    items.slice(0, 300).forEach((j) => { const st = JB_STATUS[j.status || "open"];
      list.append(h("button", { class: "row cl-hrow jb-row", type: "button", onclick: () => openJobView(j) },
        h("span", { class: "sds-row-main" }, el("b", null, `${j.jobNumber}${j.customer ? " · " + j.customer : ""}`), el("small", null, [j.title && j.title !== j.type ? j.title : "", j.type || "Type not set", j.address, (j.soldDate ? "Sold " : "Created ") + fmtDay(jbSold(j), { month: "short", day: "numeric", year: "numeric" }), j.completedDate ? "Done " + fmtDay(j.completedDate, { month: "short", day: "numeric" }) : ""].filter(Boolean).join(" · "))),
        h("span", { class: "jb-rv" }, el("b", null, money(num(j.value), 0)), el("small", null, fmtDays(jbDays(j.value)))), j.status && j.status !== "open" ? el("span", "tag " + st[0], st[1]) : null)); }); };
  q.addEventListener("input", draw);
  const jcN = S.jobs.length ? jcPlan().length : 0;
  if (jcN) view.append(h("div", { class: "banner warn jb-jcbanner" }, el("span", null, `${jcN} entr${jcN === 1 ? "y" : "ies"} in Jobs / POs (the crew checkout list) need${jcN === 1 ? "s" : ""} checking against the new crew rules.`),
    h("button", { class: "secondary", type: "button", onclick: openJcCheck }, "Review")));
  view.append(h("div", { class: "emp-tools jb-listhead" }, h("div", { class: "cl-big" }, "Jobs"), h("button", { class: "primary", type: "button", onclick: () => openJobForm(null) }, "+ Add job")), q, seg, list,
    h("div", { class: "btn-row emp-foot" }, h("button", { class: "secondary", type: "button", onclick: pickJobImport }, "Import"), h("button", { class: "secondary", type: "button", onclick: exportJobBook }, "Download (CSV)"),
      h("button", { class: "secondary", type: "button", onclick: openJobBookSettings }, `$ per day: ${money(jbPerDay(), 0)}`), h("button", { class: "secondary", type: "button", onclick: openJcCheck }, "Check crew job list"), h("button", { class: "danger", type: "button", onclick: openJbErase }, "Erase job list")));
  draw();
}
// Single-series line chart: backlog per day. Crosshair + tooltip on hover/touch.
function jbDrawChart(box, series, metric) {
  const W = Math.max(280, box.clientWidth || 600), H = 220, pl = 46, pr = 12, pt = 12, pb = 26;
  const vals = series.map((p) => (metric === "days" ? p.d : p.v));
  // Round axis steps (1, 2, 2.5, 5 × 10ⁿ) so the grid reads 10 / 20 / 30 or $25k / $50k.
  const raw = Math.max(1, ...vals) / 4, mag = Math.pow(10, Math.floor(Math.log10(raw))), step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const ticks = Math.max(1, Math.ceil(Math.max(1, ...vals) / step)), maxV = step * ticks;
  const x = (i) => pl + (W - pl - pr) * (series.length > 1 ? i / (series.length - 1) : 0), y = (v) => pt + (H - pt - pb) * (1 - v / maxV);
  const fmtV = (v) => (metric === "days" ? (Math.round(v * 10) / 10).toLocaleString("en-CA") : v >= 1e6 ? "$" + (v / 1e6).toFixed(1) + "M" : v >= 1e3 ? "$" + Math.round(v / 1e3) + "k" : "$" + Math.round(v));
  const NS = "http://www.w3.org/2000/svg"; const mk = (t, a) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const svg = mk("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "aria-label": `Backlog ${metric === "days" ? "days of work" : "value"} over the last ${series.length - 1} days` });
  for (let i = 0; i <= ticks; i++) { const v = step * i, yy = y(v);
    svg.append(mk("line", { x1: pl, x2: W - pr, y1: yy, y2: yy, class: "jb-grid" })); const t = mk("text", { x: pl - 6, y: yy + 4, class: "jb-ax", "text-anchor": "end" }); t.textContent = fmtV(v); svg.append(t); }
  const nLab = W < 420 ? 3 : 5; for (let i = 0; i < nLab; i++) { const idx = Math.round((series.length - 1) * i / (nLab - 1)); const t = mk("text", { x: x(idx), y: H - 6, class: "jb-ax", "text-anchor": i === 0 ? "start" : i === nLab - 1 ? "end" : "middle" }); t.textContent = fmtDay(series[idx].k, { month: "short", day: "numeric" }); svg.append(t); }
  const pts = series.map((p, i) => `${x(i).toFixed(1)},${y(vals[i]).toFixed(1)}`);
  svg.append(mk("path", { d: `M${x(0)},${y(0)} L${pts.join(" L")} L${x(series.length - 1)},${y(0)} Z`, class: "jb-area" }));
  svg.append(mk("polyline", { points: pts.join(" "), class: "jb-line" }));
  const end = mk("circle", { cx: x(series.length - 1), cy: y(vals[vals.length - 1]), r: 4.5, class: "jb-dot" }); svg.append(end);
  const cross = mk("line", { y1: pt, y2: H - pb, class: "jb-cross", visibility: "hidden" }), dot = mk("circle", { r: 5, class: "jb-dot", visibility: "hidden" });
  svg.append(cross, dot);
  const tip = h("div", { class: "jb-tip", hidden: "" });
  const move = (ev) => { const r = svg.getBoundingClientRect(); const px = (ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left; const sx = px * W / r.width;
    const i = Math.max(0, Math.min(series.length - 1, Math.round((sx - pl) / (W - pl - pr) * (series.length - 1)))); const p = series[i];
    cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible"); dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(vals[i])); dot.setAttribute("visibility", "visible");
    tip.hidden = false; tip.replaceChildren(el("b", null, fmtDay(p.k, { weekday: "short", month: "short", day: "numeric", year: "numeric" })), el("span", null, `${fmtDays(p.d)} · ${money(p.v, 0)}`));
    const left = Math.min(Math.max(x(i) * r.width / W - 70, 0), r.width - 150); tip.style.left = left + "px"; };
  const leave = () => { cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); tip.hidden = true; };
  svg.addEventListener("pointermove", move); svg.addEventListener("pointerdown", move); svg.addEventListener("pointerleave", leave);
  box.replaceChildren(svg, tip);
}
// Keep Jobs / POs (used at checkout and for change orders) in step with the book.
function openJobForm(j) {
  const num_ = h("input", { type: "text", maxlength: "60", value: j ? j.jobNumber : "", disabled: j ? "" : null, placeholder: "e.g. 24-118" });
  const cust = h("input", { type: "text", maxlength: "100", value: j ? j.customer || "" : "", placeholder: "Customer / homeowner" });
  const title = h("input", { type: "text", maxlength: "160", value: j ? j.title || "" : "", placeholder: "e.g. Crack injection – north wall" });
  const phone = h("input", { type: "tel", maxlength: "40", value: j ? j.clientPhone || "" : "" }), email = h("input", { type: "email", maxlength: "120", value: j ? j.clientEmail || "" : "" });
  const lead = h("input", { type: "text", maxlength: "80", value: j ? j.leadSource || "" : "", placeholder: "e.g. Google, referral" });
  const addr = h("input", { type: "text", maxlength: "160", value: j ? j.address || "" : "" });
  const types = [...new Set(JB_TYPES.concat(S.jobBook.map((x) => x.type).filter(Boolean)))];
  const type = h("input", { type: "text", maxlength: "60", list: "jbTypes", value: j ? j.type || "" : "" }); const tl = h("datalist", { id: "jbTypes" }, ...types.map((t) => h("option", { value: t })));
  const val = h("input", { type: "number", inputmode: "decimal", min: "0", step: "0.01", value: j && j.value != null ? j.value : "" });
  const sold = h("input", { type: "date", value: j ? j.soldDate || "" : dayKey() });
  const crewSel = new Set(j ? j.crewIds || [] : []);
  const crewBox = h("div", { class: "jb-crews" }, ...S.crews.filter((c) => c.active !== false).map((c) => { const cb = h("input", { type: "checkbox", checked: crewSel.has(c.id) ? "" : null });
    cb.addEventListener("change", () => { cb.checked ? crewSel.add(c.id) : crewSel.delete(c.id); }); return h("label", { class: "check" }, cb, el("span", null, c.name)); }));
  const status = h("select", {}, ...Object.entries(JB_STATUS).map(([k, [, l]]) => h("option", { value: k, selected: (j ? j.status || "open" : "open") === k }, l)));
  const done = h("input", { type: "date", value: j && (j.completedDate || j.cancelledDate) || dayKey() });
  const doneL = h("label", {}, "Completed / cancelled on", done);
  const notes = h("textarea", { rows: "2", maxlength: "1000" }); notes.value = j ? j.notes || "" : "";
  const daysHint = el("span", "hint"); const upd = () => { daysHint.textContent = val.value ? fmtDays(jbDays(val.value)) + " of work" : ""; doneL.hidden = status.value === "open"; };
  val.addEventListener("input", upd); status.addEventListener("change", upd); upd();
  const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: j ? "Job " + j.jobNumber : "Add job" }), tl,
    h("div", { class: "fields" }, h("label", {}, "Job number", num_), h("label", {}, "Type of job", type), h("label", { class: "full" }, "Title", title), h("label", { class: "full" }, "Customer", cust), h("label", {}, "Client phone", phone), h("label", {}, "Client email", email), h("label", { class: "full" }, "Address", addr), h("label", { class: "full" }, "Lead source", lead),
      h("label", {}, "Job value (CAD $)", val, daysHint), h("label", {}, "Sold on", sold, j && !j.soldDate ? el("span", "hint", "Not in the Jobber export; leave blank if unknown") : null), h("label", {}, "Status", status, j && j.statusSource === "inferred" ? el("span", "hint", "From Jobber's closed date (a guess)") : null), doneL,
      h("div", { class: "full" }, el("div", "lbl", "Crews"), crewBox, el("span", "hint", "Crews see this job in Jobs / POs at checkout (job #, title and street only) while it's open.")), h("label", { class: "full" }, "Notes", notes)), err,
    h("div", { class: "actions" }, j ? h("button", { class: "danger", type: "button", onclick: async () => { if (!confirm(`Delete job ${j.jobNumber} from the job list?`)) return; const b = fb.writeBatch(db); b.delete(ref("jobBook", j.id)); b.delete(ref("jobBookRaw", j.id)); jbSyncJobs(b, Object.assign({}, j, { status: "cancelled" })); await b.commit().catch((e) => toast(errText(e))); closeSheet(); toast("Deleted"); if (S.view === "jobview") go("joblist"); } }, "Delete") : null,
      h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
        const n = (j ? j.jobNumber : num_.value).trim();
        if (!n) { err.textContent = "Enter the job number."; err.hidden = false; return; }
        if (!j && S.jobBook.some((x) => x.id === jbId(n))) { err.textContent = `Job ${n} is already in the list.`; err.hidden = false; return; }
        if (val.value === "" || !(num(val.value) >= 0)) { err.textContent = "Enter the job value."; err.hidden = false; return; }
        const st = status.value;
        const data = { jobNumber: n, customer: cust.value.trim(), address: addr.value.trim(), type: type.value.trim(), value: Math.round(num(val.value) * 100) / 100, soldDate: sold.value || null, crewIds: [...crewSel],
          status: st, completedDate: st === "completed" ? done.value || dayKey() : null, cancelledDate: st === "cancelled" ? done.value || dayKey() : null, notes: notes.value.trim(), updatedAt: Date.now(),
          title: title.value.trim(), clientPhone: phone.value.trim(), clientEmail: email.value.trim(), leadSource: lead.value.trim() };
        const b = fb.writeBatch(db); if (j && status.value !== (j.status || "open")) data.statusSource = "manual";
        if (!j || data.address !== (j.address || "")) data.street = data.address.split(",")[0].trim();
        b.set(ref("jobBook", jbId(n)), Object.assign(j ? {} : { createdAt: Date.now() }, data), { merge: true }); jbSyncJobs(b, Object.assign({}, j || {}, data));
        try { await b.commit(); closeSheet(); toast(j ? "Saved" : "Added job " + n); } catch (e) { err.textContent = errText(e); err.hidden = false; }
      } }, j ? "Save" : "Add job"))]);
}
function openJobBookSettings() {
  const pd = h("input", { type: "number", min: "1", step: "1", value: jbPerDay() });
  openSheet([h("h2", { text: "Days of work" }), h("p", { class: "note", text: "Days of work = job value ÷ this amount. It's what a day of crew work is worth." }),
    h("div", { class: "fields" }, h("label", { class: "full" }, "$ per day", pd)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
      if (!(num(pd.value) > 0)) return toast("Enter an amount."); await fb.setDoc(ref("jobBookMeta", "settings"), { perDay: num(pd.value), updatedAt: Date.now() }).catch((e) => toast(errText(e))); closeSheet(); toast("Saved"); } }, "Save"))]);
}
function exportJobBook() {
  const rows = [["Job number", "Title", "Customer", "Client phone", "Client email", "Address", "Billing address", "Lead source", "Salesperson", "Type", "Value", "Subtotal", "Discount", "Tax", "Invoiced", "Days of work", "Created", "Sold", "First visit", "Last visit", "Status", "Jobber status", "Completed / cancelled", "Visits assigned to", "Line items", "Instructions", "Notes"]];
  S.jobBook.slice().sort((a, b) => String(a.jobNumber).localeCompare(String(b.jobNumber), undefined, { numeric: true })).forEach((j) => rows.push([j.jobNumber, j.title || "", j.customer || "", j.clientPhone || "", j.clientEmail || "", j.address || "", j.billingAddress || "", j.leadSource || "", j.salesperson || "", j.type || "", j.value ?? "", j.subtotal ?? "", j.discount ?? "", j.tax ?? "", j.invoiced ?? "", jbDays(j.value), j.createdDate || "", jbSold(j), j.startDate || "", j.endDate || "", (JB_STATUS[j.status || "open"] || [, j.status])[1], j.jobberStatus || "", j.completedDate || j.cancelledDate || "", j.visitsAssignedTo || "", (j.lineItems || []).join("; "), j.instructions || "", j.notes || ""]));
  const jk = []; S.jobBook.forEach((j) => (j.jobberColumns || Object.keys(j.jobber || {})).forEach((k) => { if (!jk.includes(k)) jk.push(k); }));
  if (jk.length) { rows[0] = rows[0].concat(jk.map((k) => "Jobber: " + k)); const sorted = S.jobBook.slice().sort((a, b) => String(a.jobNumber).localeCompare(String(b.jobNumber), undefined, { numeric: true }));
    for (let i = 1; i < rows.length; i++) rows[i] = rows[i].concat(jk.map((k) => ((sorted[i - 1] || {}).jobber || {})[k] ?? "")); }
  shareFile(`job-list-${dayKey()}.csv`, toCsv(rows), "text/csv");
}
// Import a spreadsheet (CSV) or a job list file: matched by job number.
function pickJobImport() {
  const f = h("input", { type: "file", accept: ".csv,.json,text/csv,application/json", hidden: "" });
  f.addEventListener("change", async () => {
    const file = f.files && f.files[0]; if (!file) return;
    const text = await jbReadFile(file); let res = null;
    if (/^\s*\{/.test(text)) { try { const d = JSON.parse(text); if (d.kind === "jobs" && Array.isArray(d.jobs)) res = { format: "own", name: "Job List file", cols: 0, unmapped: [], rejected: [], rows: d.jobs.filter((x) => x && x.jobNumber).map((x, i) => ({ line: i + 1, r: x })) }; } catch (e) {} }
    else res = jobsFromCsv(text);
    if (!res) res = { error: "That file isn't a job list. " + JB_HELP };
    if (res.error) { openSheet([h("h2", { text: "Can't import that file" }), h("p", { text: res.error }), h("div", { class: "actions" }, h("button", { class: "primary", type: "button", onclick: closeSheet }, "OK"))]); return; }
    if (!res.rows.length && !res.rejected.length) { toast("That file has no job rows.", 4000); return; }
    if (!(await jbRulesReady())) return jbRulesSheet();
    previewJobImport(res, file.name);
  });
  document.body.append(f); f.click(); setTimeout(() => f.remove(), 60e3);
}
function jbDate(s) {
  s = String(s || "").trim(); if (!s) return "";
  const ok = (y, m, d) => { const t = new Date(+y, m - 1, d); return t.getFullYear() === +y && t.getMonth() === m - 1 && t.getDate() === +d ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : ""; };
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/); if (m) return ok(m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})(?:\s.*)?$/);
  if (m) { const y = m[3].length === 2 ? "20" + m[3] : m[3]; return ok(y, +m[1], +m[2]) || ok(y, +m[2], +m[1]); }   // month/day first, day/month if that's the only valid reading
  const d = new Date(s.replace(/(\d)(st|nd|rd|th)\b/, "$1")); return isNaN(d) ? "" : dayKey(d);
}
const jbMoney = (s) => { let t = String(s ?? "").replace(/[$\s\u00a0]/g, "").replace(/^\((.*)\)$/, "-$1");
  if (/^-?[\d.]*\d,\d{1,2}$/.test(t) && !/\.\d{1,2}$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");   // 1 200,00 / 1.200,00
  t = t.replace(/,/g, ""); return t === "" || isNaN(+t) ? null : Math.round(+t * 100) / 100; };
function jbLineItems(s) { const t = String(s || "").trim(); if (!t) return []; let parts = t.split(/\r?\n|;\s*|\s\|\s/).map((x) => x.trim()).filter(Boolean); if (parts.length === 1 && /\),\s/.test(t)) parts = t.split(/(?<=\)),\s*/).map((x) => x.trim()); return parts.slice(0, 60); }
/* ---- Job import (v61). Three formats, told apart by their exact column names:
   Jobber "One-off jobs" report, Jobber "Recurring jobs" report, and the Job List's own export.
   Anything else is refused rather than guessed at. Jobber columns are matched by exact name only;
   every column (mapped or not) is also kept word for word in jobBookRaw/{job}, admins only. */
const jbNorm = (s) => String(s ?? "").replace(/^﻿/, "").trim().replace(/\s+/g, " ").toLowerCase();
/* Jobber columns the app uses, by exact name (after trimming and lower-casing), most likely first.
   A column is only ever used for one field. Everything in the file, used or not, is stored on the job
   (jobBook.jobber, one entry per column) and word for word in jobBookRaw. */
const JB_JOBNO = ["job #", "job number", "job no.", "job no", "job num", "job id", "job#", "#"];
const JB_MAP = {
  title: ["title", "job title", "job name"],
  customer: ["client name", "client", "customer name", "customer"],
  value: ["total ($)", "total", "job total ($)", "job total", "total price ($)", "total price", "job value ($)", "job value"],
  type: ["job type", "type of job", "service type", "work type", "type"],
  status: ["job status", "status"],
  street1: ["service street", "service street 1", "service address line 1", "service address 1", "property street", "street", "street 1", "address line 1"],
  street2: ["service street 2", "service address line 2", "service address 2", "property street 2", "street 2", "address line 2"],
  city: ["service city", "property city", "city"], province: ["service province", "service state", "property province", "province", "state"],
  zip: ["service zip", "service postal code", "service zip code", "property postal code", "postal code", "zip", "zip code"],
  fullAddress: ["service address", "property address", "job address", "address", "full address"],
  bStreet1: ["billing street", "billing street 1", "billing address line 1"], bStreet2: ["billing street 2", "billing address line 2"], bCity: ["billing city"],
  bProvince: ["billing province", "billing state"], bZip: ["billing zip", "billing postal code", "billing zip code"], bFull: ["billing address"],
  propertyName: ["service property name", "property name"],
  createdDate: ["created date", "date created", "created", "created at"],
  startDate: ["schedule start date", "scheduled start date", "start date", "first visit", "first visit date", "scheduled date", "start"],
  endDate: ["schedule end date", "scheduled end date", "end date", "last visit", "last visit date", "end"],
  closedDate: ["closed date", "date closed", "closed", "completed date", "date completed", "completed on"],
  clientEmail: ["client email", "client e-mail", "email", "e-mail"], clientPhone: ["client phone", "client phone number", "phone", "phone number", "mobile"],
  leadSource: ["lead source", "source"], salesperson: ["salesperson", "sales person", "sales rep"],
  lineItems: ["line items", "line item", "products / services", "products/services", "products & services"],
  subtotal: ["subtotal ($)", "subtotal"], discount: ["discount ($)", "discount"], tax: ["tax ($)", "tax", "taxes ($)", "taxes"],
  invoiced: ["invoiced ($)", "total invoiced ($)", "invoiced", "total invoiced", "invoiced total ($)"], expenses: ["expenses total ($)", "expenses ($)", "expenses", "total expenses ($)"],
  visitsAssignedTo: ["visits assigned to", "assigned to", "assigned team", "team"], instructions: ["instructions", "job instructions", "description", "job description"],
  frequency: ["frequency", "visit frequency", "recurrence", "repeats"],
  labourCost: ["labour cost ($)", "labor cost ($)", "labour costs ($)", "labor costs ($)", "total labour cost ($)", "total labor cost ($)", "labour cost", "labor cost", "labour costs", "labor costs",
    "total labour cost", "total labor cost", "labour ($)", "labor ($)", "labour", "labor"],
  labourHours: ["labour hours", "labor hours", "total labour hours", "total labor hours", "labour (hours)", "labor (hours)", "labour hrs", "labor hrs"],
};
// Labour columns under a name not listed above: any column that says labour/labor and cost/$ (or hours).
const JB_LABOUR_RE = { labourCost: (k) => /labou?r/i.test(k) && /cost|\$/i.test(k) && !/hour|hrs|%|percent|margin/i.test(k), labourHours: (k) => /labou?r/i.test(k) && /hour|hrs/i.test(k) };
const JB_FIELD_LABEL = { title: "Title", customer: "Client", value: "Job value", type: "Type of job", status: "Status", street1: "Street", street2: "Street (line 2)", city: "City", province: "Province",
  zip: "Postal code", fullAddress: "Address", bStreet1: "Billing street", bStreet2: "Billing street 2", bCity: "Billing city", bProvince: "Billing province", bZip: "Billing postal code", bFull: "Billing address",
  propertyName: "Property name", createdDate: "Created", startDate: "Start / first visit", endDate: "End / last visit", closedDate: "Closed", clientEmail: "Client email", clientPhone: "Client phone",
  leadSource: "Lead source", salesperson: "Salesperson", lineItems: "Line items", subtotal: "Subtotal", discount: "Discount", tax: "Tax", invoiced: "Invoiced", expenses: "Expenses",
  visitsAssignedTo: "Visits assigned to", instructions: "Instructions", frequency: "Frequency", labourCost: "Labour cost", labourHours: "Labour hours" };
// The Job List's own export (both the 10- and 27-column versions).
const JB_OWN = { "job number": "jobNumber", title: "title", customer: "customer", "client phone": "clientPhone", "client email": "clientEmail", address: "address", "billing address": "billingAddress",
  "lead source": "leadSource", salesperson: "salesperson", type: "type", value: "value", subtotal: "subtotal", discount: "discount", tax: "tax", invoiced: "invoiced", "days of work": "", created: "createdDate",
  sold: "soldDate", "first visit": "startDate", "last visit": "endDate", status: "status", "jobber status": "", "completed / cancelled": "doneDate", "visits assigned to": "visitsAssignedTo",
  "line items": "lineItems", instructions: "instructions", notes: "notes" };
// Fields a Jobber import sets (or clears) every time, unless you changed them by hand since the last import.
const JB_OWNED = ["customer", "title", "value", "type", "address", "street", "billingAddress", "propertyName", "createdDate", "startDate", "endDate", "closedDate", "completedDate", "status", "statusSource",
  "jobberStatus", "clientEmail", "clientPhone", "leadSource", "salesperson", "lineItems", "subtotal", "discount", "tax", "invoiced", "expenses", "labourCost", "labourHours", "visitsAssignedTo", "instructions", "frequency", "jobberKind"];
/* Line items on the job page, one entry each like Jobber's Product / Service list: picture, name, description, quantity, unit price, total.
   Reads the original "Line items" cell when it was stored, so jobs imported earlier are split again with these rules. */
function jvSplitTop(s) {   // split on , ; | only outside brackets, and only where a new item starts (capital, digit, * or P-)
  const out = []; let depth = 0, cur = "";
  for (let i = 0; i < s.length; i++) { const c = s[i];
    if (c === "(" || c === "[") depth++; else if ((c === ")" || c === "]") && depth) depth--;
    if (depth === 0 && (c === "," || c === ";" || c === "|") && /^\s+[A-Z0-9*"'(]/.test(s.slice(i + 1, i + 3)) && !(c === "," && /\d$/.test(cur) && /^\s?\d{3}\b/.test(s.slice(i + 1)))) { out.push(cur); cur = ""; continue; }
    cur += c; }
  out.push(cur); return out.map((x) => x.trim()).filter(Boolean);
}
function jvParseItem(t) {
  const it = { name: t.trim(), desc: "", qty: null, unit: null, total: null };
  const money = (x) => jbMoney(String(x).replace(/^\$/, ""));
  let m = it.name.match(/^(.*?)\s*[(\[]\s*(\d+(?:\.\d+)?)\s*(?:×|x|X|\*|@)\s*\$?\s*([\d,]+(?:\.\d+)?)\s*(?:=\s*\$?\s*([\d,]+(?:\.\d+)?))?\s*[)\]]\s*$/);
  if (m) { it.name = m[1]; it.qty = num(m[2]); it.unit = money(m[3]); it.total = m[4] ? money(m[4]) : null; }
  else if ((m = it.name.match(/^(.*?)\s*[-–:]\s*(\d+(?:\.\d+)?)\s*(?:×|x|X|@)\s*\$\s*([\d,]+(?:\.\d+)?)\s*$/))) { it.name = m[1]; it.qty = num(m[2]); it.unit = money(m[3]); }
  else if ((m = it.name.match(/^(.*?)\s*[-–:]\s*\$\s*([\d,]+(?:\.\d+)?)\s*$/))) { it.name = m[1]; it.total = money(m[2]); }
  if (it.total == null && it.qty != null && it.unit != null) it.total = Math.round(it.qty * it.unit * 100) / 100;
  return it;
}
function jvLineItems(j) {
  const rawKey = j.jobber && Object.keys(j.jobber).find((k) => JB_MAP.lineItems.includes(jbNorm(k)));
  const text = rawKey && String(j.jobber[rawKey]).trim() ? String(j.jobber[rawKey]) : (j.lineItems || []).join("\n");
  const items = [];
  String(text).replace(/\r/g, "").split("\n").forEach((line) => {
    const t = line.trim(); if (!t) return;
    // a line starting with - • * or a small letter belongs to the item above (its description)
    if (items.length && (/^[-•*–]/.test(t) || /^[a-z]/.test(t) || /^\s/.test(line))) { const p = items[items.length - 1]; p.desc = (p.desc ? p.desc + "\n" : "") + t; return; }
    const priced = /[(\[]\s*\d+(?:\.\d+)?\s*(?:×|x|X|@)\s*\$/.test(t);   // "Name (2 × $10.00), Next (1 × $5.00)": split only after the brackets
    (priced ? t.split(/(?<=[)\]])\s*[,;|]\s+/).map((x) => x.trim()).filter(Boolean) : jvSplitTop(t)).forEach((x) => items.push(jvParseItem(x)));
  });
  return items.slice(0, 200);
}
const JV_ITEM_PIC = `<svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect width="48" height="48" rx="8" fill="#e4e9ee"/><rect x="10" y="20" width="28" height="18" rx="2" fill="#b9c1c8"/><path d="M10 20 24 11 38 20" fill="#c97b52"/><path d="M10 29H38M17 20V29M24 29V38M31 20V29" stroke="#a2aab2" stroke-width="1.4"/><path d="M26 21l-2 4 2 2-3 4" fill="none" stroke="#4a4f54" stroke-width="1.6" stroke-linecap="round"/></svg>`;
function jvLineItemList(j) {
  const items = jvLineItems(j); if (!items.length) return null;
  const anyNums = items.some((x) => x.qty != null || x.unit != null || x.total != null);
  return h("div", { class: "jv-li-list" },
    anyNums ? h("div", { class: "jv-li-head" }, el("span", null, "Line item"), el("span", null, "Qty"), el("span", null, "Unit price"), el("span", null, "Total")) : h("div", { class: "jv-li-head names" }, el("span", null, "Line items")),
    ...items.map((x) => { const pic = el("span", "jv-li-pic"); pic.innerHTML = JV_ITEM_PIC; pic.title = "Stock picture";
      return h("div", { class: "jv-li" + (anyNums ? "" : " names") },
        h("div", { class: "jv-li-main" }, pic, h("div", {}, el("b", null, x.name), x.desc ? h("p", { class: "jv-li-desc" }, x.desc) : null)),
        anyNums ? el("span", "jv-li-n q", x.qty != null ? String(x.qty) : "") : null,
        anyNums ? el("span", "jv-li-n u", x.unit != null ? money(x.unit) : "") : null,
        anyNums ? el("b", "jv-li-n t", x.total != null ? money(x.total) : "") : null); }));
}
/* Job photos: a stock picture holds the spot until photos can come over from Jobber or be added in the Toolkit. */
const JV_STOCK_PHOTO = `<svg viewBox="0 0 320 180" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Stock picture of a house foundation">
<defs><linearGradient id="jvsky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#bfe0f2"/><stop offset="1" stop-color="#eaf5fb"/></linearGradient></defs>
<rect width="320" height="180" fill="url(#jvsky)"/><circle cx="268" cy="38" r="16" fill="#ffd27a"/>
<path d="M0 120 Q80 108 160 116 T320 112 V180 H0Z" fill="#8cbf6e"/>
<polygon points="92,70 160,30 228,70" fill="#8a3b2a"/><rect x="104" y="70" width="112" height="44" fill="#f3e7d3"/>
<rect x="148" y="86" width="22" height="28" fill="#6b4a33"/><rect x="118" y="80" width="20" height="16" fill="#9fd0ea" stroke="#fff" stroke-width="2"/><rect x="182" y="80" width="20" height="16" fill="#9fd0ea" stroke="#fff" stroke-width="2"/>
<rect x="96" y="114" width="128" height="30" fill="#a9adb1"/><g stroke="#8f9499" stroke-width="1.2"><path d="M96 124H224M96 134H224"/><path d="M118 114V124M150 114V124M182 114V124M210 114V124M104 124V134M134 124V134M166 124V134M198 124V134M118 134V144M150 134V144M182 134V144M210 134V144"/></g>
<path d="M172 116 l-6 8 5 4 -7 9 4 6" fill="none" stroke="#4a4f54" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M0 146 H320 V180 H0Z" fill="#7a5a3c"/><path d="M0 146 H320" stroke="#5f4630" stroke-width="2"/></svg>`;
function jvPhotoSlot() {
  const fig = h("figure", { class: "jv-photo" }); fig.innerHTML = JV_STOCK_PHOTO;
  fig.append(h("figcaption", {}, el("b", null, "Photos"), el("small", null, "Stock picture. Job photos will show here once they can come over from Jobber or be added in the Toolkit.")));
  return fig;
}
/* Jobber's labour numbers for a job: the imported fields, or (for jobs imported before v64) read from the stored columns. */
function jbLabour(j) {
  let cost = j.labourCost != null ? num(j.labourCost) : null, hours = j.labourHours != null ? num(j.labourHours) : null;
  if ((cost == null || hours == null) && j.jobber) { const ks = Object.keys(j.jobber);
    const find = (f) => { const names = JB_MAP[f]; let k = ks.find((x) => names.includes(jbNorm(x))) || ks.find((x) => JB_LABOUR_RE[f](jbNorm(x))); return k == null ? null : jbMoney(j.jobber[k]); };
    if (cost == null) cost = find("labourCost"); if (hours == null) hours = find("labourHours"); }
  return { cost, hours };
}
const jbBlank = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
const jbSame = (a, b) => (jbBlank(a) && jbBlank(b)) || JSON.stringify(a) === JSON.stringify(b);
const jbHash = (cols) => { let x = 5381; const s = JSON.stringify(cols); for (let i = 0; i < s.length; i++) x = ((x << 5) + x + s.charCodeAt(i)) | 0; return (x >>> 0).toString(36) + ":" + s.length; };
const JB_HELP = "From Jobber: export your jobs as a CSV with all columns. The file needs a Job # (or Job number) column.";
// Read a CSV the way Excel or Jobber may have saved it: UTF-8, UTF-16 or Windows-1252.
async function jbReadFile(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch (e) { return new TextDecoder("windows-1252").decode(buf); }
}
// Column names used as keys on the job: never blank, never repeated, no Firestore-reserved names.
function jbKeys(raw) {
  const seen = {};
  return raw.map((x, i) => { let k = String(x || "").trim().replace(/^__+|__+$/g, "").slice(0, 200) || `Column ${i + 1}`;
    if (seen[k.toLowerCase()]) { let n = 2; while (seen[`${k} (${n})`.toLowerCase()]) n++; k = `${k} (${n})`; } seen[k.toLowerCase()] = 1; return k; });
}
function jobsFromCsv(text) {
  const rows = parseCsv(String(text || "").replace(/^﻿/, ""));
  if (!rows.length) return { error: "That file is empty." };
  // The header row is the first row (of the first 15) with a job number column.
  const hi = rows.slice(0, 15).findIndex((r) => r.some((x) => JB_JOBNO.includes(jbNorm(x))) || (r.map(jbNorm).includes("job number") && r.map(jbNorm).includes("customer")));
  if (hi < 0) return { error: "Couldn't find a Job # column in the first rows of that file. " + JB_HELP };
  const raw = rows[hi].map((x) => String(x ?? "").replace(/^﻿/, "").trim()), head = raw.map(jbNorm), keys = jbKeys(raw);
  const body = rows.slice(hi + 1), lineOf = (n) => hi + n + 2;
  const has = (n) => head.includes(n);
  const out = [], rejected = [], seen = new Map();
  if (has("job number") && has("customer") && has("value") && !has("job #")) {
    const idx = {}; head.forEach((x, i) => { const f = JB_OWN[x]; if (f && idx[f] == null) idx[f] = i; });
    const unmapped = raw.filter((x, i) => x && !(head[i] in JB_OWN));
    body.forEach((cells, n) => { const line = lineOf(n);
      const g = (f) => (idx[f] == null ? "" : String(cells[idx[f]] ?? "").trim());
      const jobNumber = g("jobNumber"); if (!jobNumber || !jbId(jobNumber)) { rejected.push({ line, why: "No job number" }); return; }
      if (seen.has(jbId(jobNumber))) { rejected.push({ line, jobNumber, why: `Same job number as row ${seen.get(jbId(jobNumber))}` }); return; }
      seen.set(jbId(jobNumber), line);
      const stTxt = g("status").toLowerCase(), st = Object.keys(JB_STATUS).find((k) => k === stTxt || JB_STATUS[k][1].toLowerCase() === stTxt) || "";
      const r = { jobNumber, title: g("title"), customer: g("customer"), clientPhone: g("clientPhone"), clientEmail: g("clientEmail"), address: g("address"), billingAddress: g("billingAddress"),
        leadSource: g("leadSource"), salesperson: g("salesperson"), type: g("type"), value: jbMoney(g("value")), subtotal: jbMoney(g("subtotal")), discount: jbMoney(g("discount")), tax: jbMoney(g("tax")), invoiced: jbMoney(g("invoiced")),
        createdDate: jbDate(g("createdDate")), soldDate: jbDate(g("soldDate")), startDate: jbDate(g("startDate")), endDate: jbDate(g("endDate")), status: st,
        completedDate: st === "completed" ? jbDate(g("doneDate")) : "", cancelledDate: st === "cancelled" ? jbDate(g("doneDate")) : "",
        visitsAssignedTo: g("visitsAssignedTo"), lineItems: g("lineItems") ? g("lineItems").split(/;\s*/).filter(Boolean) : [], instructions: g("instructions"), notes: g("notes") };
      out.push({ line, r }); });
    return { format: "own", name: "Job List export", rows: out, rejected, unmapped, mapping: [], cols: raw.length };
  }
  // Jobber (any jobs export)
  const used = new Set(), idx = {}, mapping = [];
  const pick = (names) => { for (const n of names) { const i = head.findIndex((x, k) => x === n && !used.has(k)); if (i >= 0) { used.add(i); return i; } } return -1; };
  idx.jobNumber = pick(JB_JOBNO);
  Object.entries(JB_MAP).forEach(([f, names]) => { let i = pick(names);
    if (i < 0 && JB_LABOUR_RE[f]) { i = head.findIndex((x, k) => x && !used.has(k) && JB_LABOUR_RE[f](x)); if (i >= 0) used.add(i); }
    if (i >= 0) { idx[f] = i; mapping.push([JB_FIELD_LABEL[f] || f, raw[i]]); } });
  const unmapped = keys.filter((k, i) => !used.has(i) && raw[i]);
  const kindName = has("title") && has("total ($)") ? "Jobber one-off jobs" : has("job title") && !has("title") ? "Jobber recurring jobs" : "Jobber jobs";
  const joinA = (a) => a.filter(Boolean).join(", ");
  body.forEach((cells, n) => { const line = lineOf(n);
    const g = (f) => (idx[f] == null || idx[f] < 0 ? "" : String(cells[idx[f]] ?? "").trim());
    const all = {}; keys.forEach((k, i) => { all[k] = String(cells[i] ?? ""); });
    const rawCols = keys.map((k, i) => ({ k: raw[i] || k, v: String(cells[i] ?? "") }));
    if (cells.length > keys.length) cells.slice(keys.length).forEach((v, i) => { if (String(v).trim()) { all[`Extra column ${keys.length + i + 1}`] = String(v); rawCols.push({ k: `Extra column ${keys.length + i + 1}`, v: String(v) }); } });
    const jobNumber = g("jobNumber"); if (!jobNumber || !jbId(jobNumber)) { rejected.push({ line, why: "No Job #" }); return; }
    const id = jbId(jobNumber), warn = [];
    const d = (f) => { const t = g(f), k = jbDate(t); if (t && !k) warn.push(`${JB_FIELD_LABEL[f]} "${t}" isn't a date I can read (kept as text)`); return k; };
    const m = (f) => { const t = g(f), v = jbMoney(t); if (t && v == null) warn.push(`${JB_FIELD_LABEL[f]} "${t}" isn't an amount (kept as text)`); return v; };
    const street = [g("street1"), g("street2")].filter(Boolean).join(" ");
    const address = joinA([street, g("city"), g("province"), g("zip")]) || g("fullAddress");
    const closed = d("closedDate"), stTxt = g("status"), typeTxt = g("type");
    const kindFromType = /^(one[- ]?off|recurring)( job)?$/i.test(typeTxt);
    let status, statusSource;
    if (stTxt) { status = /cancel/i.test(stTxt) ? "cancelled" : /archiv|complet|closed|done|finish/i.test(stTxt) ? "completed" : "open"; statusSource = "jobber"; }
    else { status = closed ? "completed" : "open"; statusSource = "inferred"; }   // no status column: closed date → completed, otherwise open (a guess)
    const r = { jobNumber, customer: g("customer"), title: g("title"), value: m("value"), type: kindFromType ? "" : typeTxt, street: street || String(address).split(",")[0].trim(), address,
      billingAddress: joinA([[g("bStreet1"), g("bStreet2")].filter(Boolean).join(" "), g("bCity"), g("bProvince"), g("bZip")]) || g("bFull"), propertyName: g("propertyName"),
      createdDate: d("createdDate"), startDate: d("startDate"), endDate: d("endDate"), closedDate: closed, completedDate: status === "completed" ? closed : "",
      status, statusSource, jobberStatus: stTxt, clientEmail: g("clientEmail"), clientPhone: g("clientPhone"), leadSource: g("leadSource"), salesperson: g("salesperson"), lineItems: jbLineItems(g("lineItems")),
      subtotal: m("subtotal"), discount: m("discount"), tax: m("tax"), invoiced: m("invoiced"), expenses: m("expenses"), labourCost: m("labourCost"), labourHours: m("labourHours"),
      visitsAssignedTo: g("visitsAssignedTo"), instructions: g("instructions"), frequency: g("frequency"),
      jobberKind: kindFromType ? typeTxt : kindName === "Jobber recurring jobs" || g("frequency") ? "Recurring" : kindName === "Jobber one-off jobs" ? "One-off" : "" };
    // The same Job # on several rows (e.g. one row per visit or line item): combined into one job, nothing dropped.
    if (seen.has(id)) { const p = seen.get(id);
      Object.keys(r).forEach((k) => { if (k === "lineItems") p.r.lineItems = [...new Set(p.r.lineItems.concat(r.lineItems))].slice(0, 200); else if (jbBlank(p.r[k]) && !jbBlank(r[k])) p.r[k] = r[k]; });
      Object.keys(all).forEach((k) => { if (!String(p.all[k] || "").trim() && String(all[k]).trim()) p.all[k] = all[k]; });
      p.extra.push(Object.fromEntries(rawCols.filter((c) => String(c.v).trim()).map((c) => [c.k, c.v]))); p.rowsMerged++; p.warn.push(...warn); return; }
    const entry = { line, r, warn, all, raw: rawCols, extra: [], rowsMerged: 1 }; seen.set(id, entry); out.push(entry);
  });
  out.forEach((e) => { if (e.rowsMerged > 1) e.warn.unshift(`${e.rowsMerged} rows with this Job # were combined`); e.r.jobber = e.all; delete e.all; });
  return { format: "jobber", name: kindName, rows: out, rejected, unmapped, mapping, jobNoCol: raw[idx.jobNumber], cols: raw.length };
}
// What an import would do to each job, without writing anything.
function jbPlan(res) {
  return res.rows.map(({ r, raw, extra, warn, line }) => {
    const id = jbId(r.jobNumber), ex = S.jobBook.find((x) => x.id === id) || null;
    const set = {}, del = [], kept = [], fixed = [];
    if (res.format === "own") {   // own export: only filled-in cells change a job (as before)
      Object.entries(r).forEach(([k, v]) => { if (k === "jobNumber" || jbBlank(v)) return; if (!ex || !jbSame(ex[k], v)) set[k] = v; });
      return { id, ex, r, line, warn: warn || [], set, del, kept, fixed, kind: !ex ? "new" : Object.keys(set).length ? "updated" : "same" };
    }
    const last = ex && ex.importVals;   // what the last import wrote; anything different since then was changed by hand
    JB_OWNED.forEach((k) => {
      const v = r[k], cur = ex ? ex[k] : undefined;
      if (ex && last && !jbSame(cur, last[k]) && !jbSame(cur, v)) { kept.push(k); return; }
      if (jbBlank(v)) { if (ex && !jbBlank(cur)) del.push(k); return; }
      if (!ex || !jbSame(cur, v)) { set[k] = v; if (ex && !last && !jbBlank(cur)) fixed.push(k); }
    });
    if (ex) {
      ["jobberCols", "visits"].forEach((k) => { if (k in ex) del.push(k); });   // left by the v59 importer
      if (!last && ex.source === "Jobber" && "soldDate" in ex) { del.push("soldDate"); fixed.push("soldDate"); }   // v59 copied the created date here
    }
    const iv = {}; JB_OWNED.forEach((k) => { iv[k] = jbBlank(r[k]) ? null : r[k]; });
    const rawHash = jbHash([raw, extra || []]);
    if (!ex || ex.source !== "Jobber") set.source = "Jobber";
    if (!ex || ex.format !== res.format) set.format = res.format;
    const ivSame = !!(ex && ex.importVals) && JB_OWNED.every((k) => jbSame(ex.importVals[k], iv[k]));   // key order isn't kept by Firestore
    const changed = Object.keys(set).length || del.length || !ex || !ivSame || ex.rawHash !== rawHash;
    return { id, ex, r, raw, extra: extra || [], line, warn: warn || [], set, del: [...new Set(del)], kept, fixed: [...new Set(fixed)], iv, rawHash, kind: !ex ? "new" : changed ? "updated" : "same" };
  });
}
const JB_LABEL = { customer: "Client", title: "Title", value: "Total", type: "Job type", address: "Address", street: "Street", billingAddress: "Billing address", createdDate: "Created", startDate: "Start",
  endDate: "End", closedDate: "Closed", completedDate: "Completed", status: "Status", statusSource: "Status source", soldDate: "Sold date", lineItems: "Line items", subtotal: "Subtotal", tax: "Tax",
  invoiced: "Invoiced", expenses: "Expenses", labourCost: "Labour cost", labourHours: "Labour hours", propertyName: "Property name", frequency: "Frequency", salesperson: "Salesperson", leadSource: "Lead source", discount: "Discount", clientEmail: "Client email", clientPhone: "Client phone", visitsAssignedTo: "Visits assigned to", instructions: "Instructions", jobberKind: "One-off / recurring" };
function previewJobImport(res, file) {
  const plan = jbPlan(res), isJ = res.format !== "own";
  const by = (k) => plan.filter((p) => p.kind === k);
  const adds = by("new"), upd = by("updated"), same = by("same");
  const fixedN = plan.filter((p) => p.fixed.length).length, keptN = plan.filter((p) => p.kept.length).length;
  const isComb = (w) => / rows with this Job # were combined$/.test(w);
  const warnN = plan.filter((p) => p.warn.some((w) => !isComb(w))).length, combN = plan.filter((p) => p.warn.some(isComb)).length;
  // Effect on the crew checkout list (Jobs / POs)
  const crew = { hide: 0, rename: 0 };
  if (isJ) adds.concat(upd).forEach((p) => { const ex = S.jobs.find((x) => x.fromJobList && jbSamePo(x.po, p.r.jobNumber)); if (!ex) return;
    const d = jbCrewDoc(Object.assign({}, p.ex || {}, p.r)); if (ex.active !== false && !d.active) crew.hide++; else if (ex.name !== d.name) crew.rename++; });
  const tile = (k, v) => h("div", {}, el("div", "k", k), el("div", "v", String(v)));
  const desc = (p) => {
    if (p.kind === "same") return "No changes";
    if (!p.ex) return [p.r.type, p.r.value != null ? money(p.r.value, 0) : "No total", p.r.status === "completed" ? "Completed" + (p.r.closedDate ? " " + p.r.closedDate : "") : p.r.status === "cancelled" ? "Cancelled" : p.r.statusSource === "inferred" ? "Open (no closed date)" : "Open", p.warn.length ? "⚠ " + p.warn[0] : ""].filter(Boolean).join(" · ");
    const ks = Object.keys(p.set).filter((k) => !["source", "format"].includes(k)).concat(p.del.filter((k) => JB_LABEL[k]));
    return [ks.length ? "Changes: " + [...new Set(ks)].map((k) => JB_LABEL[k] || k).slice(0, 6).join(", ") + (ks.length > 6 ? "…" : "") : "Columns kept on file updated",
      p.fixed.length ? "fixes v59 guess" : "", p.kept.length ? "keeps your edit to " + p.kept.map((k) => JB_LABEL[k] || k).join(", ") : ""].filter(Boolean).join(" · ");
  };
  const shown = adds.concat(upd).slice(0, 150);
  openSheet([h("h2", { text: isJ ? "Import from Jobber" : "Import jobs" }),
    h("p", { class: "note", text: `${file} · ${res.name} · ${res.cols} columns · nothing is saved until you tap Import` }),
    h("div", { class: "summary cl-sum" }, tile("New", adds.length), tile("Updated", upd.length), tile("Unchanged", same.length), tile("Rejected", res.rejected.length)),
    isJ ? h("ul", { class: "jb-imp-notes" },
      h("li", {}, "Job value is Jobber's ", el("b", null, "Total ($)"), " (with tax). Expenses, subtotal and revenue are kept separately."),
      plan.some((p) => p.r.statusSource === "inferred") ? h("li", {}, "This file has no status column. A job with a closed date is marked completed; the rest are marked open, shown as a guess.") : h("li", {}, "Open / completed comes from the file's status column."),
      h("li", {}, "Every column in the file is stored on the job, including ones the app doesn't show yet. Sold date is left blank (Jobber doesn't export one)."),
      h("li", {}, "Crews only see a job in Jobs / POs once you assign their crew to it (Edit job › Crews). They see the job #, title and street, nothing else."),
      fixedN ? h("li", {}, `${fixedN} job${fixedN === 1 ? "" : "s"} from the earlier (v59) import will be corrected.`) : null,
      keptN ? h("li", {}, `${keptN} job${keptN === 1 ? " has" : "s have"} changes you made by hand since the last import; those are kept.`) : null,
      crew.hide || crew.rename ? h("li", {}, `Jobs / POs: ${[crew.hide ? crew.hide + " hidden until a crew is assigned" : "", crew.rename ? crew.rename + " renamed to the job title" : ""].filter(Boolean).join(", ")}. Checkout history isn't changed.`) : null,
      combN ? h("li", {}, `${combN} job${combN === 1 ? " has" : "s have"} more than one row in the file (e.g. one per visit); each was combined into one job and every row is kept.`) : null,
      warnN ? h("li", {}, `${warnN} job${warnN === 1 ? " has" : "s have"} a date or amount that couldn't be read; it's left blank on the job and the original text is kept with the job's columns.`) : null) : null,
    (res.mapping || []).length ? h("details", { class: "jb-imp-more" }, h("summary", {}, `How the columns were matched (${res.mapping.length})`),
      h("ul", {}, h("li", { text: "Job # ← " + (res.jobNoCol || "Job #") }), ...res.mapping.map(([f, c]) => h("li", { text: `${f} ← ${c}` })))) : null,
    res.unmapped.length ? h("details", { class: "jb-imp-more" }, h("summary", {}, `${res.unmapped.length} column${res.unmapped.length === 1 ? "" : "s"} stored but not shown in the app yet`),
      h("p", { class: "note", text: res.unmapped.join(" · ") })) : null,
    res.rejected.length ? h("details", { class: "jb-imp-more", open: "" }, h("summary", {}, `${res.rejected.length} row${res.rejected.length === 1 ? "" : "s"} won't be imported`),
      h("ul", {}, ...res.rejected.slice(0, 50).map((x) => h("li", { text: `Row ${x.line}${x.jobNumber ? " (Job " + x.jobNumber + ")" : ""}: ${x.why}` })))) : null,
    h("div", { class: "rows" }, ...shown.map((p) => h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, `${p.r.jobNumber}${p.r.title ? " · " + p.r.title : ""}${p.r.customer ? " · " + p.r.customer : ""}`), el("small", null, desc(p))),
      el("span", "tag " + (p.kind === "new" ? "acc" : "low"), p.kind === "new" ? "New" : "Updated")))),
    adds.length + upd.length > shown.length ? h("p", { class: "note", text: `…and ${adds.length + upd.length - shown.length} more.` }) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"),
      h("button", { class: "primary", type: "button", disabled: adds.length + upd.length ? null : "", onclick: (ev) => { ev.currentTarget.disabled = true; jbWrite(adds.concat(upd), res, file); } }, `Import ${adds.length + upd.length}`))]);
}
// Writes in batches. A batch that fails is tried twice more; anything still failing is listed with a Retry button.
async function jbWrite(ops, res, file, prev) {
  const now = Date.now(), CH = 100, failed = [], done = prev ? prev.done : 0;
  const prog = h("p", { class: "note", text: "Saving…" });
  openSheet([h("h2", { text: "Importing" }), prog]);
  for (let i = 0; i < ops.length; i += CH) {
    const part = ops.slice(i, i + CH); let ok = false, why = "";
    for (let t = 0; t < 3 && !ok; t++) {
      if (t) await new Promise((r) => setTimeout(r, 1200 * t));
      const b = fb.writeBatch(db);
      part.forEach((p) => {
        const data = Object.assign({}, p.set, { importedAt: now, updatedAt: now });
        p.del.forEach((k) => { data[k] = fb.deleteField(); });
        if (res.format !== "own") Object.assign(data, { importVals: p.iv, rawHash: p.rawHash, importFile: String(file).slice(0, 120) });
        if (!p.ex) Object.assign(data, { jobNumber: p.r.jobNumber, notes: p.r.notes || "", crewIds: [], createdAt: now });
        b.set(ref("jobBook", p.id), data, { merge: true });
        if (p.r.jobber) b.update(ref("jobBook", p.id), { jobber: p.r.jobber, jobberColumns: Object.keys(p.r.jobber) });   // every column of the file, replaced as a whole
        if (p.raw) b.set(ref("jobBookRaw", p.id), { jobNumber: p.r.jobNumber, format: res.format, file: String(file).slice(0, 120), importedAt: now, cols: p.raw, extraRows: p.extra || [] });
        const merged = Object.assign({}, p.ex || { crewIds: [] }, p.set, { jobNumber: p.r.jobNumber }); p.del.forEach((k) => delete merged[k]);
        jbSyncJobs(b, merged);
      });
      try { await Promise.race([b.commit(), new Promise((_, rej) => setTimeout(() => rej(new Error("No answer from the server (connection?)")), 45000))]); ok = true; }
      catch (e) { why = errText(e); if (e && e.code === "permission-denied") { t = 3; why = "Firebase refused it: publish the latest rules file, then Retry."; } }
    }
    if (ok) prog.textContent = `Saved ${Math.min(i + CH, ops.length)} of ${ops.length}…`; else failed.push(...part.map((p) => Object.assign(p, { why })));
  }
  const saved = done + ops.length - failed.length; S.jbRaw = {};
  if (!failed.length) { closeSheet(); toast(`Imported ${saved} job${saved === 1 ? "" : "s"}${res.rejected.length ? `, ${res.rejected.length} rejected` : ""}.`, 4000); return; }
  openSheet([h("h2", { text: "Some jobs weren't saved" }), h("p", { class: "note", text: `${saved} saved, ${failed.length} not saved. Saving again is safe; nothing is doubled.` }),
    h("ul", { class: "jb-imp-fail" }, ...failed.slice(0, 40).map((p) => h("li", { text: `Job ${p.r.jobNumber} (row ${p.line}): ${p.why}` }))),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Close"),
      h("button", { class: "primary", type: "button", onclick: () => jbWrite(failed, res, file, { done: saved }) }, `Retry ${failed.length}`))]);
}
/* ---- Crew checkout list (jobs). Only these fields, enforced by the rules. Jobs from the Job List go
   there only once a crew is assigned; foremen see their own crew's jobs plus jobs marked for all crews. */
const JOB_KEYS = ["name", "po", "title", "street", "active", "crewIds", "allCrews", "createdAt", "updatedAt", "fromJobList"];
const jbSamePo = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
const jbStreet = (j) => String(j.street || String(j.address || "").split(",")[0] || "").trim();
function jbCrewDoc(j) {
  const po = String(j.jobNumber || "").trim(), title = String(j.title || j.type || "").trim().slice(0, 120);
  const crewIds = [...new Set((j.crewIds || []).filter(Boolean))].slice(0, 20);
  return { name: (title || "Job " + po).slice(0, 120), title, street: jbStreet(j).slice(0, 120), po, crewIds, allCrews: false, active: (j.status || "open") === "open" && crewIds.length > 0, fromJobList: true };
}
const jbCrewDiff = (ex, d) => Object.keys(ex).some((k) => k !== "id" && !JOB_KEYS.includes(k)) || Object.keys(d).some((k) => !jbSame(ex[k], d[k]));
function jbSyncJobs(b, j) {
  const ex = S.jobs.find((x) => x.fromJobList && jbSamePo(x.po, j.jobNumber));
  const d = jbCrewDoc(j), now = Date.now();
  if (ex) { if (jbCrewDiff(ex, d)) b.set(ref("jobs", ex.id), Object.assign({ createdAt: ex.createdAt || now }, d, { updatedAt: now })); }
  else if (d.active && !S.jobs.some((x) => !x.fromJobList && jbSamePo(x.po, j.jobNumber))) b.set(newRef("jobs"), Object.assign({ createdAt: now }, d, { updatedAt: now }));
}
// What needs fixing in Jobs / POs (from the v59 import, or entries made before crews were tracked). Read-only until Apply.
function jcPlan() {
  const out = [];
  S.jobs.forEach((x) => {
    const extra = Object.keys(x).filter((k) => k !== "id" && !JOB_KEYS.includes(k));
    if (x.fromJobList) {
      const jb = S.jobBook.find((j) => jbSamePo(j.jobNumber, x.po));
      const d = jb ? jbCrewDoc(jb) : Object.assign(jbCrewDoc({ jobNumber: x.po, crewIds: x.crewIds || [] }), { name: "Job " + String(x.po || "").trim(), active: false });
      if (!jbCrewDiff(x, d)) return;
      const why = [];
      if (x.name !== d.name) why.push(`Shows "${x.name || ""}" → will show "${d.name}"`);
      if (x.active !== false && !d.active) why.push(!jb ? "Not in the Job List any more: hidden" : (jb.status || "open") !== "open" ? "Job is closed: hidden" : "No crew assigned yet: hidden until you assign one");
      if (extra.length) why.push("Removes " + extra.join(", "));
      if (!why.length) why.push("Adds the street and crew fields");
      out.push({ x, data: Object.assign({ createdAt: x.createdAt || Date.now() }, d), why, kind: x.active !== false && !d.active ? "hide" : "fix" });
    } else if (x.allCrews !== true || extra.length) {
      const data = { name: String(x.name || "").slice(0, 120), po: String(x.po || ""), active: x.active !== false, allCrews: true, createdAt: x.createdAt || Date.now() };
      out.push({ x, data, why: [extra.length ? "Removes " + extra.join(", ") : "", "Added by hand: stays visible to every crew (no change in who sees it)"].filter(Boolean), kind: "keep" });
    }
  });
  return out;
}
// Erase the whole Job List (and the Jobs / POs entries it made) so it can be imported again from scratch.
// Hand-added Jobs / POs entries and past checkouts (which keep their own job name) are left alone.
// Are the v61+ Firestore rules published? (Older rules have no jobBookRaw section, so even an admin is refused.)
async function jbRulesReady() {
  try { await fb.getDoc(ref("jobBookRaw", "__rules_check")); return true; }
  catch (e) { return !(e && e.code === "permission-denied"); }
}
function jbRulesSheet() {
  openSheet([h("h2", { text: "Publish the new Firebase rules first" }),
    h("p", { text: "The Firebase rules for this project are older than this version of the app, so Firebase refuses the import (nothing was changed)." }),
    h("ol", { class: "jb-imp-notes" }, h("li", {}, "Open the rules file I sent (firestore-rules-v63.txt) and copy all of it."),
      h("li", {}, "Firebase console › stockroom-743b4 › Firestore Database › Rules: replace everything, then Publish."),
      h("li", {}, "Check the first line reads: // stockroom-rules v61 (or newer). Wait a minute, then try again.")),
    h("div", { class: "actions" }, h("button", { class: "primary", type: "button", onclick: closeSheet }, "OK"))]);
}
async function openJbErase() {
  if (!(await jbRulesReady())) return jbRulesSheet();
  const crewN = S.jobs.filter((x) => x.fromJobList).length, n = S.jobBook.length;
  if (!n && !crewN) { toast("The job list is already empty."); return; }
  const typed = h("input", { type: "text", autocomplete: "off", placeholder: "Type ERASE", "aria-label": "Type ERASE to confirm" });
  const go_ = h("button", { class: "danger", type: "button", disabled: "" }, `Erase ${n} job${n === 1 ? "" : "s"}`);
  typed.addEventListener("input", () => { go_.disabled = typed.value.trim().toUpperCase() !== "ERASE"; });
  const err = h("div", { class: "error", hidden: "" });
  go_.addEventListener("click", async () => {
    go_.disabled = true; typed.disabled = true; let done = 0, bad = 0;
    const refs = S.jobBook.flatMap((j) => [ref("jobBook", j.id), ref("jobBookRaw", j.id)]).concat(S.jobs.filter((x) => x.fromJobList).map((x) => ref("jobs", x.id)));
    for (let i = 0; i < refs.length; i += 400) { const b = fb.writeBatch(db); const part = refs.slice(i, i + 400); part.forEach((x) => b.delete(x));
      try { await b.commit(); done += part.length; go_.textContent = `Erasing… ${Math.min(100, Math.round(100 * done / refs.length))}%`; } catch (e) { bad += part.length; err.textContent = errText(e); err.hidden = false; } }
    S.jbRaw = {};
    if (bad) { go_.textContent = "Try again"; go_.disabled = false; typed.disabled = false; return; }
    closeSheet(); toast("Job list erased. You can import again now.", 4000); if (S.view === "jobview") go("joblist");
  });
  openSheet([h("h2", { text: "Erase the job list?" }),
    h("p", { text: `This deletes all ${n} job${n === 1 ? "" : "s"} in the Job List (with their Jobber columns)${crewN ? ` and the ${crewN} entr${crewN === 1 ? "y" : "ies"} they added to Jobs / POs` : ""}. It can't be undone.` }),
    h("p", { class: "note", text: "Kept: jobs added by hand in Jobs / POs, and all past checkouts (they keep the job name they were saved with). Production reports that use job values will be empty until you import again." }),
    h("button", { class: "secondary", type: "button", onclick: exportJobBook }, "Download a copy first (CSV)"),
    h("label", {}, "To confirm, type ERASE", typed), err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), go_)]);
}
function openJcCheck() {
  const plan = jcPlan();
  if (!plan.length) { toast("Jobs / POs is already up to date."); return; }
  const n = (k) => plan.filter((p) => p.kind === k).length;
  openSheet([h("h2", { text: "Check crew job list" }),
    h("p", { class: "note", text: "These are the entries in Jobs / POs (what crews pick at checkout) that don't match the new rules yet. Nothing is deleted, and past checkouts keep the job name they were saved with." }),
    h("div", { class: "summary cl-sum" }, h("div", {}, el("div", "k", "Hidden"), el("div", "v", String(n("hide")))), h("div", {}, el("div", "k", "Corrected"), el("div", "v", String(n("fix")))), h("div", {}, el("div", "k", "Marked all crews"), el("div", "v", String(n("keep"))))),
    h("div", { class: "rows" }, ...plan.slice(0, 200).map((p) => h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, `${p.x.po ? p.x.po + " · " : ""}${p.x.name || ""}`), el("small", null, p.why.join(" · "))),
      el("span", "tag " + (p.kind === "hide" ? "low" : ""), p.kind === "hide" ? "Hide" : p.kind === "fix" ? "Fix" : "Keep")))),
    plan.length > 200 ? h("p", { class: "note", text: `…and ${plan.length - 200} more.` }) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"),
      h("button", { class: "primary", type: "button", onclick: async (ev) => { const btn = ev.currentTarget; btn.disabled = true; let ok = 0, bad = 0;
        for (let i = 0; i < plan.length; i += 300) { const b = fb.writeBatch(db); const part = plan.slice(i, i + 300); part.forEach((p) => b.set(ref("jobs", p.x.id), Object.assign({}, p.data, { updatedAt: Date.now() })));
          try { await b.commit(); ok += part.length; } catch (e) { bad += part.length; toast(errText(e), 5000); } }
        closeSheet(); toast(bad ? `${ok} fixed, ${bad} not saved. Try again.` : `${ok} fixed.`, 4000); } }, `Apply ${plan.length}`))]);
}
// Foremen (and anyone not office/restock): only their crew's jobs plus jobs for all crews.
const crewSeesJob = (j) => j.allCrews === true || (S.me && S.me.crewId && (j.crewIds || []).includes(S.me.crewId)) || (!j.fromJobList && j.allCrews === undefined);
function startCrewJobs() {
  const sets = {}, mine = S.me && S.me.crewId;
  const push = () => { const m = new Map(); Object.values(sets).forEach((l) => l.forEach((j) => m.set(j.id, j))); S.jobs = [...m.values()].filter(crewSeesJob).sort((a, b) => num(b.createdAt) - num(a.createdAt)); render(); };
  const map = (s) => s.docs.map((d) => Object.assign({ id: d.id }, d.data()));
  let queries = false;
  const useQueries = () => { if (queries) return; queries = true; delete sets.all;
    listen(fb.query(col("jobs"), fb.where("allCrews", "==", true)), (s) => { sets.a = map(s); push(); });
    if (mine) listen(fb.query(col("jobs"), fb.where("crewIds", "array-contains", mine)), (s) => { sets.c = map(s); push(); }); };
  // Before the v61 rules are published the whole list is readable (filtered here); after, only the two queries are.
  const un = fb.onSnapshot(col("jobs"), (s) => { if (!queries) { sets.all = map(s); push(); } }, () => useQueries());
  S.unsubs.push(un);
}
/* ---- Sign out: send anything unsent, then wipe what this device saved for offline use. */
const WIPE_KEY = "stockroom.wipeCache";
async function signOutClean(before) {
  if (before) await Promise.resolve().then(before).catch(() => {});
  try { await Promise.race([fb.waitForPendingWrites(db), new Promise((_, rej) => setTimeout(() => rej(new Error("t")), 8000))]); }
  catch (e) { if (!confirm("Some of your changes haven't reached the office yet (no connection?).\n\nSign out anyway? Those changes will be lost.")) return false; }
  try { localStorage.setItem(WIPE_KEY, "1"); } catch (e) {}
  await fb.signOut(auth).catch(() => {});
  location.reload();
  return true;
}
// ---- One job, as its own page (view: jobview).
function openJobView(j) { S.jbId = j.id; go("jobview"); window.scrollTo(0, 0); }
function renderJobView(view) {
  view.replaceChildren();
  const j = S.jobBook.find((x) => x.id === S.jbId);
  view.append(h("button", { class: "linkish ft-back", type: "button", onclick: () => { S.jbId = null; go("joblist"); } }, "‹ Job List"));
  if (!j) { $("viewTitle").textContent = "Job"; view.append(h("div", { class: "empty" }, h("h2", { text: S.jbLoaded ? "This job isn't in the list any more" : "Loading…" }))); return; }
  $("viewTitle").textContent = "Job " + j.jobNumber;
  const st = JB_STATUS[j.status || "open"] || ["", j.status];
  const jn = String(j.jobNumber).trim().toLowerCase();
  const sched = S.sched.filter((s) => String(s.jobNumber || "").trim().toLowerCase() === jn).sort((a, b) => a.date.localeCompare(b.date));
  const kv = (label, value, href) => (value == null || value === "" ? [] : [h("dt", { text: label }), h("dd", {}, href ? h("a", { href, target: href.startsWith("http") ? "_blank" : null, rel: "noopener" }, value) : value)]);
  const fd = (k) => (k ? fmtDay(k, { weekday: "short", month: "short", day: "numeric", year: "numeric" }) : "");
  // Hero
  const daysW = jbDays(j.value);
  view.append(h("section", { class: "jv-hero" },
    h("div", { class: "jv-hero-top" }, h("div", { class: "jv-id" }, el("span", "jv-num", "#" + j.jobNumber), j.source === "Jobber" ? el("span", "jv-src", "From Jobber") : null),
      h("div", { class: "jv-tags" }, el("span", "tag " + st[0], st[1] + (j.statusSource === "inferred" ? " (guess)" : "")))),
    el("h2", "jv-title", j.title || j.type || "Job"),
    h("div", { class: "jv-who" }, j.customer ? el("b", null, j.customer) : null, j.address ? h("a", { class: "jv-addr", href: mapsUrl(j.address), target: "_blank", rel: "noopener" }, j.address + " ↗") : null),
    h("div", { class: "jv-stats" },
      h("div", {}, el("small", null, "Job value"), el("b", null, money(num(j.value), 0))),
      h("div", {}, el("small", null, "Days of work"), el("b", null, fmtDays(daysW))),
      h("div", {}, el("small", null, "Type of job"), el("b", null, j.type || "Not set")),
      sched.length ? h("div", {}, el("small", null, "On the schedule"), el("b", null, `${sched.length} day${sched.length === 1 ? "" : "s"}`)) : j.visits != null ? h("div", {}, el("small", null, "Visits"), el("b", null, String(j.visits))) : null)));
  // Timeline
  const steps = [["Created", j.createdDate], ["Sold", j.soldDate && j.soldDate !== j.createdDate ? j.soldDate : null], ["First visit", j.startDate || (sched[0] && sched[0].date)], ["Last visit", j.endDate || (sched.length > 1 ? sched[sched.length - 1].date : null)],
    [j.status === "cancelled" ? "Cancelled" : "Closed", j.completedDate || j.cancelledDate]].filter((s) => s[1]);
  const today = dayKey();
  if (steps.length) view.append(h("section", { class: "jv-card" }, el("h3", null, "Timeline"), h("ol", { class: "jv-time" }, ...steps.map(([l, k]) => h("li", { class: k <= today ? "done" : "" }, el("span", "jv-dot"), h("div", {}, el("b", null, l), el("small", null, fd(k))))))));
  const crewNames = (j.crewIds || []).map((id) => (S.crews.find((c) => c.id === id) || {}).name).filter(Boolean);
  const onList = S.jobs.find((x) => x.fromJobList && jbSamePo(x.po, j.jobNumber) && x.active !== false);
  view.append(h("section", { class: "jv-card jv-crewbar" }, h("div", {}, el("h3", null, "Crews"),
      el("small", null, crewNames.length ? (onList ? "On their checkout list as: " + onList.name + (onList.street ? " · " + onList.street : "") : (j.status || "open") !== "open" ? "Job is closed, so it's off the checkout list." : "Will show on their checkout list.") : "No crew yet. Crews don't see this job until you assign one.")),
    h("div", { class: "jv-chips" }, ...crewNames.map((c) => el("span", "jv-chip crew", c))),
    h("button", { class: "secondary", type: "button", onclick: () => openJobForm(j) }, crewNames.length ? "Change" : "Assign crews")));
  const grid = h("div", { class: "jv-grid" }); view.append(grid);
  // Client
  if (j.customer || j.clientPhone || j.clientEmail || j.leadSource || j.salesperson || j.billingAddress)
    grid.append(h("section", { class: "jv-card" }, el("h3", null, "Client"), h("dl", { class: "kv" }, ...kv("Name", j.customer), ...kv("Phone", j.clientPhone, j.clientPhone ? "tel:" + j.clientPhone.replace(/[^\d+]/g, "") : null),
      ...kv("Email", j.clientEmail, j.clientEmail ? "mailto:" + j.clientEmail : null), ...kv("Lead source", j.leadSource), ...kv("Salesperson", j.salesperson), ...kv("Billing address", j.billingAddress))));
  // Money
  const lines = [["Subtotal", j.subtotal], ["Discount", j.discount != null && j.discount ? -Math.abs(j.discount) : null], ["Tax", j.tax], ["Total", j.value], ["Invoiced", j.invoiced], ["Labour cost", jbLabour(j).cost]].filter((x) => x[1] != null);
  grid.append(h("section", { class: "jv-card" }, el("h3", null, "Money"), h("div", { class: "jv-money" }, ...lines.map(([l, v]) => h("div", { class: l === "Total" ? "tot" : "" }, el("span", null, l), el("b", null, money(v))))),
    j.invoiced != null && num(j.value) > 0 ? h("div", { class: "jv-meter" }, h("div", { class: "jv-meter-top" }, el("small", null, "Invoiced"), el("small", null, Math.round(100 * num(j.invoiced) / num(j.value)) + "%")), h("div", { class: "pr-track" }, h("span", { style: `width:${Math.min(100, 100 * num(j.invoiced) / num(j.value))}%` }))) : null));
  // Work: line items, team, instructions
  const team = String(j.visitsAssignedTo || "").split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
  const crews = [...new Set(sched.map((s) => s.crewName || prCrewName(s.crewId)))];
  grid.append(h("section", { class: "jv-card jv-wide" }, el("h3", null, "The work"),
      jvLineItemList(j),
      team.length || crews.length ? h("div", { class: "jv-chips" }, ...crews.map((c) => el("span", "jv-chip crew", c)), ...team.map((t) => el("span", "jv-chip", t))) : null,
      j.instructions ? h("p", { class: "jv-pre" }, j.instructions) : null,
      jvPhotoSlot()));
  // In the Toolkit: schedule, subcontractors, warranty, change orders
  const subs = S.subJobs.filter((x) => String(x.jobNumber || "").trim().toLowerCase() === jn);
  const wr = S.warranties.filter((x) => String(x.po || "").trim().toLowerCase() === jn);
  const cos = S.cos.filter((x) => String(x.po || "").trim().toLowerCase() === jn);
  const rel = [];
  if (sched.length) rel.push(h("button", { class: "row cl-hrow", type: "button", onclick: () => go("schedule") }, h("span", { class: "sds-row-main" }, el("b", null, "Job Schedule"), el("small", null, `${crews.join(", ")} · ${fmtDay(sched[0].date, { month: "short", day: "numeric" })}${sched.length > 1 ? " to " + fmtDay(sched[sched.length - 1].date, { month: "short", day: "numeric" }) : ""}`)), el("span", "tag acc", `${sched.length} day${sched.length === 1 ? "" : "s"}`), el("span", "chev", "›")));
  subs.forEach((x) => rel.push(sjRow(x, () => openSubJob(x), true)));
  wr.forEach((x) => rel.push(h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, `Warranty ${x.number || ""}`), el("small", null, [fmtDay(x.date), x.atFault ? "At fault" : "Not at fault", x.cost != null ? money(x.cost) : ""].filter(Boolean).join(" · "))), el("span", "tag " + (x.status === "done" ? "ok" : "low"), x.status === "done" ? "Done" : "Open"))));
  cos.forEach((x) => rel.push(h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, `Change order ${x.number || ""}`), el("small", null, [x.createdAt ? "Sent " + new Date(x.createdAt).toLocaleDateString("en-CA", { month: "short", day: "numeric" }) : "", x.createdByName || ""].filter(Boolean).join(" · "))), el("span", "tag " + (CO_STATUS[x.status] || [""])[0], (CO_STATUS[x.status] || ["", x.status || ""])[1]))));
  if (rel.length) view.append(el("div", "section-title", "In the Toolkit"), h("div", { class: "rows" }, ...rel));
  if (j.notes) view.append(h("section", { class: "jv-card" }, el("h3", null, "Notes"), h("p", { class: "jv-pre" }, j.notes)));
  // Every column from the import
  S.jbRaw = S.jbRaw || {};
  if (!(j.id in S.jbRaw)) { S.jbRaw[j.id] = undefined; fb.getDoc(ref("jobBookRaw", j.id)).then((s) => { S.jbRaw[j.id] = s.exists() ? s.data() : null; if (S.view === "jobview" && S.jbId === j.id) render(); }).catch(() => { S.jbRaw[j.id] = null; }); }
  const rawDoc = S.jbRaw[j.id];
  const cols = rawDoc ? (rawDoc.cols || []).filter((c) => String(c.v).trim()) : j.jobber ? (j.jobberColumns || Object.keys(j.jobber)).map((k) => ({ k, v: j.jobber[k] })).filter((c) => String(c.v).trim()) : j.jobberCols || [];
  if (cols.length) {
    const mapped = new Set(Object.values(JB_MAP).flat().concat(JB_JOBNO));
    const custom = rawDoc ? cols.filter((c) => !mapped.has(jbNorm(c.k))) : cols.filter((c) => c.custom);
    if (custom.length) view.append(h("section", { class: "jv-card" }, el("h3", null, "Other Jobber columns"), h("dl", { class: "kv" }, ...custom.flatMap((c) => kv(c.k, c.v)))));
    view.append(h("details", { class: "jv-card jv-all" }, h("summary", {}, el("b", null, `All ${j.source === "Jobber" ? "Jobber " : ""}columns (${cols.length})`), el("small", null, j.importedAt ? "Imported " + new Date(j.importedAt).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : "")),
      h("dl", { class: "kv" }, ...cols.flatMap((c) => kv(c.k, c.v)))));
  }
  view.append(h("div", { class: "btn-row jv-actions" }, h("button", { class: "primary", type: "button", onclick: () => openJobForm(j) }, "Edit job")));
}

/* ================================================================
   Job Scheduling (Home). A week board: each crew gets one job per day.
   Admins tap a day to put a crew on a job from the Job List (it fills
   as many working days as the job needs); everyone sees the board, and
   a foreman sees their own crew's days at the top with the address.
   schedule/{date_crewId}. No dollar values are stored here.
   ================================================================ */
const SCHED_BACK = 70; // days of history kept live; older weeks load on demand
const weekOf = (k) => addDays(k, -((keyDate(k).getDay() + 6) % 7)); // Monday
const isWeekend = (k) => [0, 6].includes(keyDate(k).getDay());
const schedId = (date, crewId) => `${date}_${crewId}`;
const mapsUrl = (a) => "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(a);
function startSchedData() {
  listen(fb.query(col("schedule"), fb.where("date", ">=", addDays(dayKey(), -SCHED_BACK))),
    (s) => { S.sched = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); S.schedLoaded = true; if (["home", "schedule"].includes(S.view)) render(); });
}
const schedCrews = () => S.crews.filter((c) => c.active !== false).sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true }));
function schedAt(date, crewId) {
  const live = S.sched.find((x) => x.date === date && x.crewId === crewId); if (live) return live;
  const old = S.schedOld[weekOf(date)]; return old ? old.find((x) => x.date === date && x.crewId === crewId) : null;
}
async function schedLoadOld(wk) {
  if (wk >= addDays(dayKey(), -SCHED_BACK) || S.schedOld[wk]) return;
  S.schedOld[wk] = [];
  try { const s = await fb.getDocs(fb.query(col("schedule"), fb.where("date", ">=", wk), fb.where("date", "<=", addDays(wk, 6))));
    S.schedOld[wk] = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); if (S.view === "schedule") render(); } catch (e) { delete S.schedOld[wk]; }
}
const schedLabel = (x) => [x.jobNumber, x.customer].filter(Boolean).join(" · ") || "Job";
// The run of days in a row (skipping weekends) a crew is on the same job.
function schedRun(x) {
  const same = (k) => { const y = schedAt(k, x.crewId); return y && y.jobNumber === x.jobNumber; };
  const step = (k, d) => { let n = addDays(k, d); while (isWeekend(n) && !same(n)) n = addDays(n, d); return n; };
  const out = [x.date]; let k = step(x.date, -1); while (same(k) && out.length < 120) { out.unshift(k); k = step(k, -1); }
  k = step(x.date, 1); while (same(k) && out.length < 240) { out.push(k); k = step(k, 1); }
  return out;
}
// Working days from a start day: weekends skipped (a Saturday start counts as its own day).
function schedDays(start, n) { const out = [start]; let k = start; while (out.length < n) { k = addDays(k, 1); if (!isWeekend(k)) out.push(k); } return out; }
const fmtRange = (ks) => ks.length === 1 ? fmtDay(ks[0]) : `${fmtDay(ks[0])} – ${fmtDay(ks[ks.length - 1])}`;
function renderSchedule(view) {
  $("viewTitle").textContent = "Job Scheduling";
  view.replaceChildren();
  const today = dayKey(), wk = S.schedWeek || weekOf(today);
  schedLoadOld(wk);
  const showSat = prefs.get("schedSat", "0") === "1";
  const days = Array.from({ length: 6 }, (_, i) => addDays(wk, i)).filter((k, i) => i < 5 || showSat || schedCrews().some((c) => schedAt(k, c.id)));
  const crews = schedCrews();
  // My crew first (foremen and anyone on a crew)
  const myCrew = S.me.crewId && crews.find((c) => c.id === S.me.crewId);
  if (myCrew && wk === weekOf(today)) {
    const up = Array.from({ length: 14 }, (_, i) => addDays(today, i)).map((k) => schedAt(k, myCrew.id)).filter(Boolean);
    const t = schedAt(today, myCrew.id);
    view.append(h("section", { class: "sc-mine" }, el("div", "sc-mine-k", `${myCrew.name} · Today`),
      t ? h("div", {}, el("div", "sc-mine-job", schedLabel(t)), t.address ? h("a", { class: "sc-addr", href: mapsUrl(t.address), target: "_blank", rel: "noopener" }, "📍 " + t.address) : null,
        t.type ? el("div", "t2", t.type) : null, t.note ? h("p", { class: "sc-note", text: t.note }) : null)
        : el("div", "sc-mine-job none", "Nothing scheduled today"),
      up.filter((x) => x.date !== today).length ? h("div", { class: "sc-next" }, el("div", "sc-mine-k", "Coming up"),
        ...up.filter((x) => x.date !== today).slice(0, 6).map((x) => h("button", { class: "sc-next-row", type: "button", onclick: () => openSchedSlot(x.date, myCrew) }, el("b", null, fmtDay(x.date)), el("span", null, schedLabel(x))))) : null));
  }
  // Week bar
  view.append(h("div", { class: "sc-week" },
    h("button", { class: "icon-btn", type: "button", "aria-label": "Previous week", onclick: () => { S.schedWeek = addDays(wk, -7); render(); } }, "‹"),
    h("div", { class: "sc-week-t" }, el("b", null, `${fmtDay(wk, { month: "short", day: "numeric" })} – ${fmtDay(addDays(wk, 5), { month: "short", day: "numeric" })}`),
      wk === weekOf(today) ? el("span", "t2", "This week") : h("button", { class: "linkish", type: "button", onclick: () => { S.schedWeek = null; render(); } }, "Back to this week")),
    h("button", { class: "icon-btn", type: "button", "aria-label": "Next week", onclick: () => { S.schedWeek = addDays(wk, 7); render(); } }, "›")));
  if (!crews.length) { view.append(h("p", { class: "note", text: isAdmin() ? "Add your crews first (Admin Tools › Crews); each crew gets a row here." : "No crews yet." })); return; }
  const board = h("div", { class: "sc-board", style: `--sc-cols:${days.length}` });
  for (const k of days) {
    const card = h("section", { class: "sc-day" + (k === today ? " today" : "") + (k < today ? " past" : "") },
      h("div", { class: "sc-day-h" }, el("b", null, fmtDay(k, { weekday: "long" })), el("span", null, fmtDay(k, { month: "short", day: "numeric" }))));
    for (const c of crews) {
      const x = schedAt(k, c.id);
      card.append(h("button", { class: "sc-slot" + (x ? " on" : "") + (c.id === S.me.crewId ? " mine" : ""), type: "button", disabled: !x && !isAdmin() ? "" : null, onclick: () => openSchedSlot(k, c) },
        el("span", "sc-crew", c.name), x ? h("span", { class: "sc-job" }, el("b", null, schedLabel(x)), x.address ? el("small", null, x.address) : null) : el("span", "sc-empty", isAdmin() ? "+ Assign" : "—")));
    }
    board.append(card);
  }
  view.append(board);
  if (!days.some((k) => keyDate(k).getDay() === 6)) view.append(h("button", { class: "linkish sc-sat", type: "button", onclick: () => { prefs.set("schedSat", "1"); render(); } }, "Show Saturday"));
  else if (showSat) view.append(h("button", { class: "linkish sc-sat", type: "button", onclick: () => { prefs.set("schedSat", "0"); render(); } }, "Hide Saturday"));
  if (isAdmin()) { const filled = days.filter((k) => !isWeekend(k)).reduce((n, k) => n + crews.filter((c) => schedAt(k, c.id)).length, 0), total = days.filter((k) => !isWeekend(k)).length * crews.length;
    view.append(h("p", { class: "note", text: `${filled} of ${total} crew-days filled this week. Tap a day to put a crew on a job.` })); }
}
function schedJobChoices() {
  const open = S.jobBook.filter((j) => (j.status || "open") === "open").sort((a, b) => String(a.jobNumber).localeCompare(String(b.jobNumber), undefined, { numeric: true }))
    .map((j) => ({ key: "jb:" + j.id, jobNumber: String(j.jobNumber), customer: j.customer || "", address: j.address || "", type: j.type || "", est: j.value ? Math.max(1, Math.ceil(jbDays(j.value))) : 1 }));
  const known = new Set(open.map((o) => o.jobNumber.toLowerCase()));
  const jobs = S.jobs.filter((j) => j.active !== false && !known.has(String(j.po || j.name).toLowerCase()))
    .map((j) => ({ key: "j:" + j.id, jobNumber: j.po || "", customer: j.name || "", address: "", type: "", est: 1 }));
  return open.concat(jobs);
}
function openSchedSlot(date, crew) {
  const x = schedAt(date, crew.id);
  if (!isAdmin()) {
    if (!x) return;
    const run = schedRun(x);
    openSheet([h("h2", { text: schedLabel(x) }),
      h("dl", { class: "kv" }, h("dt", { text: "Crew" }), h("dd", { text: crew.name }), h("dt", { text: "Days" }), h("dd", { text: `${fmtRange(run)} (${run.length} day${run.length === 1 ? "" : "s"})` }),
        x.type ? h("dt", { text: "Work" }) : null, x.type ? h("dd", { text: x.type }) : null),
      x.address ? h("a", { class: "sc-addr big", href: mapsUrl(x.address), target: "_blank", rel: "noopener" }, "📍 " + x.address + " · Open in Maps") : null,
      x.note ? h("div", {}, el("div", "section-title", "Note from the office"), h("p", { class: "co-text", text: x.note })) : null,
      h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Done"))]);
    return;
  }
  const choices = schedJobChoices();
  const sel = h("select", {}, h("option", { value: "" }, "Choose a job"), ...choices.map((o) => h("option", { value: o.key }, [o.jobNumber, o.customer, o.type].filter(Boolean).join(" · ") + (o.est > 1 ? ` · ~${o.est} days` : ""))), h("option", { value: "__other" }, "Other: type it"));
  const other = h("input", { type: "text", maxlength: "80", placeholder: "Job number and name", hidden: "" });
  const addr = h("input", { type: "text", maxlength: "160", placeholder: "Address (crews get a Maps link)" });
  const ndays = h("input", { type: "number", min: "1", max: "30", value: "1", inputmode: "numeric", class: "sc-n" });
  const note = h("textarea", { rows: "2", maxlength: "500", placeholder: "Note for the crew (optional): start time, what to bring…" });
  const preview = h("p", { class: "note" });
  let run = [];
  if (x) { run = schedRun(x); const m = choices.find((o) => o.jobNumber === x.jobNumber); sel.value = m ? m.key : "__other"; if (!m) { other.hidden = false; other.value = schedLabel(x); }
    addr.value = x.address || ""; note.value = x.note || ""; ndays.value = String(run.length - run.indexOf(date)); }
  const pick = () => choices.find((o) => o.key === sel.value);
  sel.addEventListener("change", () => { other.hidden = sel.value !== "__other"; const o = pick(); if (o) { addr.value = o.address || addr.value; ndays.value = String(o.est); } upd(); });
  const upd = () => {
    const n = Math.max(1, Math.min(30, Math.round(num(ndays.value)) || 1)); const ks = schedDays(date, n);
    const label = pick() ? pick().jobNumber : other.value.trim();
    const clash = ks.map((k) => schedAt(k, crew.id)).filter((y) => y && y.jobNumber !== label);
    preview.textContent = `${crew.name}: ${fmtRange(ks)} (${n} working day${n === 1 ? "" : "s"}, weekends skipped).` + (clash.length ? ` Replaces ${clash.map((y) => fmtDay(y.date, { weekday: "short" }) + " " + schedLabel(y)).join(", ")}.` : "");
  };
  ndays.addEventListener("input", upd); other.addEventListener("input", upd); upd();
  const err = h("div", { class: "error", hidden: "" });
  const save = async (ev) => {
    const o = pick(); const typed = other.value.trim();
    if (!o && !(sel.value === "__other" && typed)) { err.textContent = "Choose a job."; err.hidden = false; return; }
    const n = Math.max(1, Math.min(30, Math.round(num(ndays.value)) || 1)); const ks = schedDays(date, n);
    const btn = ev.currentTarget; btn.disabled = true;
    const b = fb.writeBatch(db); const now = Date.now();
    // Changing an existing run: clear the rest of the old run from this day on.
    if (x) run.filter((k) => k >= date && !ks.includes(k)).forEach((k) => b.delete(ref("schedule", schedId(k, crew.id))));
    const base = o ? { jobNumber: o.jobNumber, customer: o.customer, type: o.type } : { jobNumber: typed, customer: "", type: "" };
    ks.forEach((k) => b.set(ref("schedule", schedId(k, crew.id)), Object.assign({ date: k, crewId: crew.id, crewName: crew.name, address: addr.value.trim(), note: note.value.trim(), updatedAt: now, updatedBy: S.me.name }, base)));
    try { await b.commit(); toast(`${crew.name} scheduled: ${fmtRange(ks)}`); closeSheet(); }
    catch (e) { err.textContent = errText(e); err.hidden = false; btn.disabled = false; }
  };
  const remove = (ks) => async () => { const b = fb.writeBatch(db); ks.forEach((k) => b.delete(ref("schedule", schedId(k, crew.id))));
    try { await b.commit(); toast(ks.length === 1 ? "Day cleared" : `${ks.length} days cleared`); closeSheet(); } catch (e) { toast(errText(e)); } };
  openSheet([h("h2", { text: `${crew.name} · ${fmtDay(date, { weekday: "long", month: "short", day: "numeric" })}` }),
    h("label", { class: "cl-notes" }, "Job", sel, other),
    h("label", { class: "cl-notes" }, "Address", addr),
    h("label", { class: "cl-notes sc-nl" }, "How many days?", h("div", { class: "sc-step" },
      h("button", { class: "icon-btn", type: "button", "aria-label": "One less day", onclick: () => { ndays.value = String(Math.max(1, num(ndays.value) - 1)); upd(); } }, "−"), ndays,
      h("button", { class: "icon-btn", type: "button", "aria-label": "One more day", onclick: () => { ndays.value = String(Math.min(30, num(ndays.value) + 1)); upd(); } }, "+"))),
    preview,
    h("label", { class: "cl-notes" }, "Note", note),
    err,
    x ? h("div", { class: "sc-remove" }, h("button", { class: "linkish danger-link", type: "button", onclick: remove([date]) }, "Clear this day"),
      run.length > 1 ? h("button", { class: "linkish danger-link", type: "button", onclick: remove(run) }, `Clear all ${run.length} days of this job`) : null) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: save }, x ? "Save" : "Schedule"))]);
}

/* ================================================================
   Fleet: My Truck (Home, for whoever a truck is assigned to) and the
   Trucks tab in Admin Tools (the whole fleet). Each truck shows its
   photo, truck code, plate, odometer and km to the next oil change.
   Drivers do a daily circle check (circleChecks/{id}) and fill E1
   maintenance forms (truckForms/{id}): a repair that's needed, or
   maintenance that was done. Admins review both.
   ================================================================ */
const CC_ITEMS = [
  ["lights", "Lights & signals", "Headlights, brake lights, turn signals, hazards"],
  ["tires", "Tires & wheels", "Pressure, cuts or bulges, lug nuts"],
  ["brakes", "Brakes & parking brake", "Pedal feel, parking brake holds"],
  ["steering", "Steering", "No play, no pulling"],
  ["glass", "Windshield, windows & mirrors", "No cracks in view, mirrors set"],
  ["wipers", "Wipers & washer fluid", ""],
  ["horn", "Horn", ""],
  ["fluids", "Fluids & leaks", "Oil, coolant, nothing dripping under the truck"],
  ["belts", "Seat belts", ""],
  ["body", "Body, doors & tailgate", "New damage, doors close and lock"],
  ["fire", "Fire extinguisher", "Charged and secured"],
  ["firstaid", "First aid kit", "Stocked"],
  ["trailer", "Trailer & hitch", "Pin, chains, lights, if towing", true],
  ["load", "Load secured", "Tools and materials strapped or stowed"],
];
const E1_CATS = ["Oil change", "Tires", "Brakes", "Lights", "Engine / warning light", "Battery", "Body / glass", "Other"];
const E1_DRIVE = { yes: ["ok", "Safe to drive"], care: ["low", "Drive with care"], no: ["out", "Do not drive"] };
const E1_STATUS = { open: ["out", "Open"], progress: ["low", "Being fixed"], fixed: ["ok", "Fixed"], done: ["ok", "Done"], reviewed: ["ok", "Reviewed"] };
function startFleetData() {
  listen(fb.query(col("circleChecks"), fb.orderBy("createdAt", "desc"), fb.limit(400)), (s) => { S.ccs = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); if (["home", "mytruck", "admintools"].includes(S.view)) render(); });
  listen(fb.query(col("truckForms"), fb.orderBy("createdAt", "desc"), fb.limit(400)), (s) => { S.e1s = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); if (["home", "mytruck", "admintools"].includes(S.view)) render(); });
}
const myTrucks = () => S.trucks.filter((t) => t.assignedUid === S.user.uid && t.active !== false);
const ccToday = (t) => S.ccs.find((c) => c.truckId === t.id && c.date === dayKey());
const e1Open = (t) => S.e1s.filter((f) => (!t || f.truckId === t.id) && f.kind === "repair" && f.status !== "fixed");
const isWorkday = () => ![0, 6].includes(new Date().getDay());
// Next oil change: the service schedule's oil task, plus any oil change done on an E1 since.
function oilStatus(t) {
  const task = (t.service || []).find((x) => /oil/i.test(x.name || ""));
  const every = task && task.everyKm ? num(task.everyKm) : 8000;
  const e1 = S.e1s.filter((f) => f.truckId === t.id && f.kind === "done" && f.category === "Oil change" && f.odometer != null).sort((a, b) => num(b.odometer) - num(a.odometer))[0];
  const lastKm = Math.max(task && task.lastKm != null ? num(task.lastKm) : -1, e1 ? num(e1.odometer) : -1);
  if (lastKm < 0 || t.odometer == null) return { known: false, every, lastKm: lastKm < 0 ? null : lastKm };
  const next = lastKm + every, left = next - num(t.odometer);
  return { known: true, every, lastKm, next, left, pct: Math.max(0, Math.min(1, (num(t.odometer) - lastKm) / every)), cls: left <= 0 ? "out" : left <= 1000 ? "low" : "ok" };
}
const oilText = (o) => !o.known ? (o.lastKm == null ? "No oil change on record" : "Record the odometer") : o.left <= 0 ? `Oil change overdue by ${fmtKm(-o.left)}` : `Oil change in ${fmtKm(o.left)}`;
// Update the truck's odometer if this reading is higher (drivers may do this).
function bumpOdo(b, t, km) { if (km != null && (t.odometer == null || km > num(t.odometer))) { b.update(ref("trucks", t.id), { odometer: km, odometerAt: Date.now(), odometerBy: S.me.name }); t.odometer = km; } }
function truckPhotoEl(t, cls) { return t.photo ? h("img", { class: cls, src: t.photo, alt: t.name }) : h("div", { class: cls + " none" }, truckIcon()); }

// My Truck: the whole truck in one place. Tabs: Truck (photo and info), Inventory (what's on it,
// laid out like the Stockroom), Tools, and Maintenance (E1 forms, service, history, circle checks).
const MT_TABS = [["truck", "Truck"], ["inventory", "Inventory"], ["tools", "Tools"], ["maint", "Maintenance"]];
function renderMyTruck(view) {
  const list = S.fleetTruck ? S.trucks.filter((t) => t.id === S.fleetTruck) : myTrucks();
  const t = list.find((x) => x.id === S.myTruckId) || list[0];
  $("viewTitle").textContent = S.fleetTruck ? "Truck" : list.length > 1 ? "My Trucks" : "My Truck";
  view.replaceChildren();
  if (S.fleetTruck) view.append(h("button", { class: "linkish ft-back", type: "button", onclick: () => { S.fleetTruck = null; S.atTab = "trucks"; go("admintools"); } }, "‹ All trucks"));
  if (!t) { view.append(h("div", { class: "empty" }, h("h2", { text: "No truck assigned to you" }), h("p", { text: "When the office assigns you a truck (or your crew's truck), it shows here." }))); return; }
  if (list.length > 1) view.append(h("div", { class: "chips" }, ...list.map((x) => h("button", { class: "chip", type: "button", "aria-pressed": String(x.id === t.id), onclick: () => { S.myTruckId = x.id; render(); } }, x.name))));
  watchTruckLines(t.id);
  const tab = MT_TABS.some(([k]) => k === S.mtTab) ? S.mtTab : "truck";
  const lines = S.truckLinesFor === t.id ? S.truckLines : [];
  const inv = lines.filter((l) => linePage(l) === "consumable"), toolLines = lines.filter((l) => linePage(l) !== "consumable");
  const reg = [...truckRegTools(t, "tools"), ...truckRegTools(t, "hand")];
  const invShort = inv.filter((l) => lineShort(l) > 0).length, toolShort = toolLines.filter((l) => lineShort(l) > 0).length + reg.filter((x) => x.damaged).length;
  const open = e1Open(t), o = oilStatus(t), cc = ccToday(t);
  const badge = { inventory: invShort, tools: toolShort, maint: open.length + (o.known && o.left <= 0 ? 1 : 0) };
  view.append(h("div", { class: "mt-tabs", role: "tablist" }, ...MT_TABS.map(([k, l]) => h("button", { class: "mt-tab", type: "button", role: "tab", "aria-selected": String(tab === k), onclick: () => { S.mtTab = k; S.mtQ = ""; render(); window.scrollTo(0, 0); } },
    l, badge[k] ? el("span", "mt-tab-n", String(badge[k])) : null))));
  if (tab === "inventory") return mtInventory(view, t, inv);
  if (tab === "tools") return mtTools(view, t, toolLines);
  if (tab === "maint") return mtMaint(view, t);
  // ---- Truck: photo, plate, odometer, oil, circle check, and a summary of the other tabs.
  const mtSide = h("div", { class: "mt-side" });
  view.append(h("div", { class: "mt-top" }, h("section", { class: "mt-card" },
    h("div", { class: "mt-photo-wrap" }, truckPhotoEl(t, "mt-photo"),
      isStaff() ? h("button", { class: "mt-edit", type: "button", onclick: () => openTruckForm(t) }, t.photo ? "Edit" : "Add photo") : null),
    h("div", { class: "mt-head" }, h("div", {}, el("div", "mt-name", t.name), t.vehicle ? el("div", "t2", t.vehicle) : null),
      t.code ? h("div", { class: "mt-code" }, el("small", null, "Truck code"), el("b", null, t.code)) : null),
    h("div", { class: "mt-stats" },
      h("div", { class: "mt-plate" }, el("small", null, "ONTARIO"), el("b", null, t.plate || "—")),
      h("button", { class: "mt-odo", type: "button", onclick: () => openOdoForm(t) }, el("small", null, "Odometer"), el("b", null, t.odometer != null ? fmtKm(t.odometer) : "Not set"), el("span", "t2", "Tap to update"))),
    h("div", { class: "mt-oil " + (o.cls || "") }, h("div", { class: "mt-oil-top" }, el("b", null, oilText(o)), o.known ? el("span", "t2", `every ${fmtKm(o.every)} · next at ${fmtKm(o.next)}`) : null),
      o.known ? h("div", { class: "mt-bar" }, h("span", { style: `width:${Math.round(o.pct * 100)}%` })) : null)), mtSide));
  mtSide.append(h("div", { class: "mt-actions" },
    h("button", { class: "mt-btn", type: "button", onclick: () => openFuelForm(t, null) }, el("span", "mt-btn-ic", "⛽"), h("span", {}, el("b", null, "Log a fill-up"), el("small", null, "Litres, cost and odometer"))),
    h("button", { class: "mt-btn" + (!cc && isWorkday() ? " due" : ""), type: "button", onclick: () => openCircleCheck(t) }, el("span", "mt-btn-ic", "✓"), h("span", {}, el("b", null, "Circle check"),
      el("small", null, cc ? `Done today by ${cc.createdByName}${cc.defects ? ` · ${cc.defects} defect${cc.defects === 1 ? "" : "s"}` : ""}` : "Not done today"))),
    h("button", { class: "mt-btn", type: "button", onclick: () => openE1Form(t) }, el("span", "mt-btn-ic", "E1"), h("span", {}, el("b", null, "E1 maintenance form"), el("small", null, open.length ? `${open.length} repair${open.length === 1 ? "" : "s"} open` : "Report a repair or log maintenance")))));
  const loaded = S.truckLinesFor === t.id && S.truckLinesLoaded;
  const tile = (k, ic, title, sub, warn) => h("button", { class: "mt-sum" + (warn ? " warn" : ""), type: "button", onclick: () => { S.mtTab = k; render(); window.scrollTo(0, 0); } }, el("span", "mt-sum-ic", ic), h("span", {}, el("b", null, title), el("small", null, sub)), el("span", "chev", "›"));
  mtSide.append(h("div", { class: "mt-sums" },
    tile("inventory", "▦", "Inventory", !loaded ? "Loading…" : inv.length ? `${inv.length} item${inv.length === 1 ? "" : "s"}${invShort ? ` · ${invShort} short` : " · stocked"}` : "Nothing on the truck yet", invShort),
    tile("tools", "🔧", "Tools", !loaded ? "Loading…" : `${reg.length + toolLines.length} tool${reg.length + toolLines.length === 1 ? "" : "s"}${toolShort ? ` · ${toolShort} missing or damaged` : ""}`, toolShort),
    tile("maint", "E1", "Maintenance", [open.length ? `${open.length} repair${open.length === 1 ? "" : "s"} open` : "No open repairs", o.known ? oilText(o) : ""].filter(Boolean).join(" · "), open.length || (o.known && o.left <= 0))));
}
// Inventory: the truck's materials, shown like the Stockroom (search, filters, photo cards, +/−).
function mtInventory(view, t, inv) {
  const cats = [...new Set(inv.map((l) => mtCat(l)))].sort();
  const f = S.mtFilter && (S.mtFilter === "short" || cats.includes(S.mtFilter)) ? S.mtFilter : "all";
  const search = h("input", { type: "search", placeholder: "Search this truck", value: S.mtQ || "", autocomplete: "off", "aria-label": "Search this truck" });
  const chips = el("div", "chips");
  const mk = (k, l, n) => chips.append(h("button", { class: "chip", type: "button", "aria-pressed": String(f === k), onclick: () => { S.mtFilter = f === k ? "all" : k; render(); } }, l, el("span", "n", String(n))));
  mk("all", "All", inv.length); mk("short", "Short", inv.filter((l) => lineShort(l) > 0).length); if (cats.length > 1) cats.forEach((c) => mk(c, c, inv.filter((l) => mtCat(l) === c).length));
  view.append(h("div", { class: "toolbar" }, search), chips);
  if (isStaff()) { const restock = inv.filter((l) => l.itemId && lineShort(l) > 0);
    view.append(h("div", { class: "btn-row" }, h("button", { class: "secondary", type: "button", onclick: () => openTruckLineForm(t, null, "consumable") }, "+ Add an item"),
      restock.length ? h("button", { class: "primary", type: "button", onclick: () => restockTruck(t, restock) }, `Restock ${restock.length} short`) : null)); }
  const status = h("p", { class: "status" }), box = h("div", { class: "list" });
  const draw = () => { box.replaceChildren(); const q = S.mtQ || "";
    if (S.truckLinesFor !== t.id || !S.truckLinesLoaded) { status.textContent = "Loading the truck…"; return; }
    const show = inv.filter((l) => (f === "all" || (f === "short" ? lineShort(l) > 0 : mtCat(l) === f)) && matches([l.name, l.toolId, l.serial, l.notes, mtCat(l)], q))
      .sort((a, b) => (lineShort(b) > 0) - (lineShort(a) > 0) || (a.name || "").localeCompare(b.name || "", undefined, { numeric: true }));
    status.textContent = show.length === inv.length ? "" : `Showing ${show.length} of ${inv.length}`;
    if (!inv.length) { box.append(h("div", { class: "empty" }, h("h2", { text: "Nothing on this truck yet" }), h("p", { text: "Materials checked out to this truck in the Stockroom show up here automatically." + (isStaff() ? " You can also add what it should carry." : "") }))); return; }
    if (!show.length) { box.append(h("div", { class: "empty" }, h("p", { text: "Nothing matches that search or filter." }))); return; }
    show.forEach((l) => box.append(mtLineCard(t, l))); };
  search.addEventListener("input", () => { S.mtQ = search.value; draw(); });
  view.append(status, box, h("p", { class: "note", text: canUseTruck(t) ? "Tap − when you use something and + when you add it. Changes save by themselves." : "Only the truck's driver and the stockroom can change these counts." }));
  draw();
}
const mtCat = (l) => { const it = l.itemId && itemById(l.itemId); return (it && (it.category || "").trim()) || "Other"; };
function mtLineCard(t, l) {
  const it = l.itemId && itemById(l.itemId), photo = it && it.photo, short = lineShort(l), pg = linePage(l), isTool = pg !== "consumable";
  const lv = short ? (num(l.qty) <= 0 ? "out" : "low") : "ok";
  const card = el("div", "card" + (lv === "ok" ? "" : " " + lv) + (photo ? "" : " nophoto"));
  if (photo) card.append(h("button", { class: "thumb", type: "button", "aria-label": "Open " + (l.name || "item"), onclick: () => openTruckLine(t, l) }, h("img", { class: "thumb", src: photo, alt: "", loading: "lazy" })));
  const meta = el("div", "meta");
  if (short) meta.append(el("span", "tag " + lv, isTool && num(l.qty) <= 0 ? "Missing" : `Short ${fmtQty(short)}`));
  if (l.par != null && l.par !== "") meta.append(el("span", null, `should have ${fmtQty(l.par)}`));
  if (l.toolId) meta.append(el("span", "sku", "ID " + l.toolId)); if (l.serial) meta.append(el("span", null, "SN " + l.serial));
  if (it && it.category && !isTool) meta.append(el("span", null, it.category));
  card.append(h("button", { class: "info", type: "button", onclick: () => openTruckLine(t, l) }, el("div", "name", l.name || "Untitled"), meta));
  if (canUseTruck(t) && (pg === "consumable" || isStaff())) card.append(h("div", { class: "stepper" },
    h("button", { type: "button", "aria-label": "One less on truck", onclick: () => truckAdjust(t, l, -1) }, "−"),
    h("div", { class: "qty" }, fmtQty(num(l.qty)), el("small", null, l.unit || "pcs")),
    h("button", { type: "button", "aria-label": "One more on truck", onclick: () => truckAdjust(t, l, 1) }, "+")));
  else card.append(h("div", { class: "take" }, h("div", { class: "qty" }, fmtQty(num(l.qty)), el("small", null, l.unit || (isTool ? "on truck" : "pcs")))));
  return card;
}
// Tools: tracked tools assigned to the truck plus counted tools, for power tools and hand tools.
function mtTools(view, t, toolLines) {
  if (S.truckLinesFor !== t.id || !S.truckLinesLoaded) { view.append(h("p", { class: "status", text: "Loading the truck…" })); return; }
  [["tools", "Power tools"], ["hand", "Hand tools"]].forEach(([k, label]) => {
    const reg = truckRegTools(t, k).sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true }));
    const ls = toolLines.filter((l) => linePage(l) === k).sort((a, b) => (lineShort(b) > 0) - (lineShort(a) > 0) || (a.name || "").localeCompare(b.name || "", undefined, { numeric: true }));
    const bad = reg.filter((x) => x.damaged).length + ls.filter((l) => lineShort(l) > 0).length;
    view.append(h("div", { class: "mt-sec" }, el("div", "section-title", `${label} (${reg.length + ls.length})`), bad ? el("span", "tag low", `${bad} missing or damaged`) : null));
    if (isStaff()) view.append(h("div", { class: "btn-row" }, h("button", { class: "secondary", type: "button", onclick: () => openAssignToTruck(t, k) }, "+ Assign a tracked tool"), h("button", { class: "linkish", type: "button", onclick: () => openTruckLineForm(t, null, k) }, "or add a counted tool")));
    if (!reg.length && !ls.length) { view.append(h("p", { class: "note", text: `No ${label.toLowerCase()} on this truck yet.` })); return; }
    if (reg.length) view.append(h("div", { class: "rows reg-rows" }, ...reg.map((x) => toolRow(x, () => openTool(x.id), true))));
    if (ls.length) view.append(h("div", { class: "list" }, ...ls.map((l) => mtLineCard(t, l))));
  });
  view.append(h("p", { class: "note", text: "Tap a tool to see its details, report it damaged or missing, or see its service." }));
}
// Maintenance: E1 form, service coming up, history and circle checks.
function mtMaint(view, t) {
  const open = e1Open(t), cc = ccToday(t), o = oilStatus(t);
  view.append(h("div", { class: "mt-actions" },
    h("button", { class: "mt-btn", type: "button", onclick: () => openE1Form(t) }, el("span", "mt-btn-ic", "E1"), h("span", {}, el("b", null, "Fill in an E1 form"), el("small", null, open.length ? `${open.length} repair${open.length === 1 ? "" : "s"} open` : "Report a repair or log maintenance done"))),
    h("button", { class: "mt-btn", type: "button", onclick: () => openFuelForm(t, null) }, el("span", "mt-btn-ic", "⛽"), h("span", {}, el("b", null, "Log a fill-up"), el("small", null, "Litres, cost and odometer"))),
    h("button", { class: "mt-btn" + (!cc && isWorkday() ? " due" : ""), type: "button", onclick: () => openCircleCheck(t) }, el("span", "mt-btn-ic", "✓"), h("span", {}, el("b", null, "Circle check"), el("small", null, cc ? `Done today by ${cc.createdByName}` : "Not done today")))));
  if (o.known) view.append(h("div", { class: "mt-oil " + (o.cls || "") }, h("div", { class: "mt-oil-top" }, el("b", null, oilText(o)), el("span", "t2", `every ${fmtKm(o.every)} · next at ${fmtKm(o.next)}`)), h("div", { class: "mt-bar" }, h("span", { style: `width:${Math.round(o.pct * 100)}%` }))));
  if (open.length) view.append(el("div", "section-title", `Open repairs (${open.length})`), h("div", { class: "rows" }, ...open.map(e1Row)));
  const st = (t.service || []).filter((x) => !/oil/i.test(x.name || "")).map((x) => ({ x, s: taskState(x, t.odometer) })).filter((y) => y.s !== "ok");
  if (st.length) view.append(el("div", "section-title", "Service coming up"), h("div", { class: "rows" }, ...st.map(({ x, s }) => h("div", { class: "row" }, h("div", { class: "grow" }, el("div", "t1", x.name), el("div", "t2", dueText(x, t.odometer))), el("span", "tag " + STATE_TAG[s][0], STATE_TAG[s][1])))));
  // History
  const hist = S.e1s.filter((f) => f.truckId === t.id && !(f.kind === "repair" && f.status !== "fixed")).map((f) => ({ at: f.kind === "done" && f.doneDate ? keyDate(f.doneDate).getTime() : f.createdAt, f }))
    .concat((t.service || []).filter((x) => x.lastAt && !S.e1s.some((f) => f.appliedTask === x.id && f.truckId === t.id && Math.abs((f.appliedAt || 0) - x.lastAt) < 864e5)).map((x) => ({ at: x.lastAt, svc: x })))
    .sort((a, b) => b.at - a.at).slice(0, 25);
  view.append(el("div", "section-title", "Maintenance done"),
    hist.length ? h("div", { class: "rows" }, ...hist.map((y) => y.f ? e1Row(y.f) : h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, y.svc.name), el("small", null, [fmtDate(y.svc.lastAt), y.svc.lastKm != null ? fmtKm(y.svc.lastKm) : "", y.svc.lastBy, y.svc.lastNote].filter(Boolean).join(" · "))), el("span", "tag ok", "Done")))) : h("p", { class: "note", text: "Nothing yet. Maintenance logged on E1 forms shows here." }));
  const ccs = S.ccs.filter((c) => c.truckId === t.id).slice(0, 10);
  view.append(el("div", "section-title", "Recent circle checks"),
    ccs.length ? h("div", { class: "rows" }, ...ccs.map(ccRow)) : h("p", { class: "note", text: "No circle checks yet." }));
  if (isStaff()) view.append(h("div", { class: "btn-row" }, h("button", { class: "secondary", type: "button", onclick: () => openTruckService(t.id) }, "Service schedule"), h("button", { class: "secondary", type: "button", onclick: () => openTruckForm(t) }, "Truck settings")));
}
function ccRow(c) {
  return h("button", { class: "row cl-hrow", type: "button", onclick: () => openCircleCheckDoc(c) },
    h("span", { class: "sds-row-main" }, el("b", null, `${fmtDay(c.date, { weekday: "short", month: "short", day: "numeric" })} · ${c.createdByName}`), el("small", null, [S.fleetTruck || S.view === "admintools" ? c.truckName : "", c.odometer != null ? fmtKm(c.odometer) : "", c.defects ? (c.items || []).filter((i) => i.state === "defect").map((i) => i.label).join(", ") : "All OK"].filter(Boolean).join(" · "))),
    el("span", "tag " + (c.unsafe ? "out" : c.defects ? (c.fixedAt ? "ok" : "low") : "ok"), c.unsafe && !c.fixedAt ? "Not safe" : c.defects ? (c.fixedAt ? "Fixed" : `${c.defects} defect${c.defects === 1 ? "" : "s"}`) : "OK"), el("span", "chev", "›"));
}
function e1Row(f) {
  const st = E1_STATUS[f.status] || ["", f.status];
  return h("button", { class: "row cl-hrow", type: "button", onclick: () => openE1Doc(f) },
    h("span", { class: "sds-row-main" }, el("b", null, `${f.kind === "repair" ? "Repair" : "Maintenance"}: ${f.category}${S.view === "admintools" ? " · " + f.truckName : ""}`),
      el("small", null, [f.number, f.kind === "done" && f.doneDate ? fmtDay(f.doneDate) : fmtWhen(f.createdAt), f.odometer != null ? fmtKm(f.odometer) : "", f.createdByName, (f.description || "").slice(0, 50)].filter(Boolean).join(" · "))),
    f.kind === "repair" && f.status !== "fixed" && f.drive ? el("span", "tag " + E1_DRIVE[f.drive][0], E1_DRIVE[f.drive][1]) : el("span", "tag " + st[0], st[1]), el("span", "chev", "›"));
}
function odoInput(t) { return h("input", { type: "number", inputmode: "numeric", min: "0", step: "1", placeholder: "km", value: t.odometer != null ? Math.round(t.odometer) : "" }); }
function openOdoForm(t) {
  const inp = odoInput(t); const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: `${t.name}: odometer` }), h("label", { class: "cl-notes" }, "Reading on the dash (km)", inp), err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const v = optNum(inp.value); if (v == null || v < 0) { err.textContent = "Enter the km."; err.hidden = false; return; }
      if (t.odometer != null && v < num(t.odometer) && !ev.currentTarget.dataset.ok) { ev.currentTarget.dataset.ok = "1"; ev.currentTarget.textContent = "Lower than before. Save anyway?"; return; }
      try { await fb.updateDoc(ref("trucks", t.id), { odometer: v, odometerAt: Date.now(), odometerBy: S.me.name }); t.odometer = v; toast("Odometer saved"); closeSheet(); render(); } catch (e) { err.textContent = errText(e); err.hidden = false; }
    } }, "Save"))]);
  setTimeout(() => inp.select(), 80);
}
function photoPicker(max) {
  const photos = []; const pv = h("div", { class: "co-photos edit" }); const file = h("input", { type: "file", accept: "image/*", multiple: "", hidden: "" });
  const draw = () => pv.replaceChildren(...photos.map((p, i) => h("div", { class: "co-ph" }, h("img", { src: p, alt: "" }), h("button", { type: "button", class: "co-x", "aria-label": "Remove photo", onclick: () => { photos.splice(i, 1); draw(); } }, "×"))),
    photos.length < max ? h("button", { type: "button", class: "co-add", onclick: () => file.click() }, h("span", { text: "+" }), el("small", null, photos.length ? "Add more" : "Add photos")) : null);
  file.addEventListener("change", async () => { const fs = [...(file.files || [])]; file.value = ""; for (const f of fs) { if (photos.length >= max) break; try { photos.push(await shrinkImage(f, 900)); } catch (e) { toast("Couldn't read a photo."); } } draw(); });
  draw(); return { photos, nodes: [pv, file] };
}
function openCircleCheck(t) {
  const st = {}; const notes = {};
  const box = h("div", { class: "cc-list" });
  const draw = () => box.replaceChildren(...CC_ITEMS.map(([k, label, hint, na]) => {
    const n = h("input", { type: "text", maxlength: "200", placeholder: "What's wrong?", value: notes[k] || "" }); n.addEventListener("input", () => { notes[k] = n.value; });
    const b = (v, l) => h("button", { type: "button", class: "cc-b " + v, "aria-pressed": String(st[k] === v), onclick: () => { st[k] = v; draw(); } }, l);
    return h("div", { class: "cc-item" + (st[k] === "defect" ? " bad" : "") }, h("div", { class: "cc-top" }, h("div", { class: "cc-l" }, el("b", null, label), hint ? el("small", null, hint) : null),
      h("div", { class: "cc-bs" }, b("ok", "OK"), b("defect", "Defect"), na ? b("na", "N/A") : null)), st[k] === "defect" ? n : null);
  }));
  draw();
  const odo = odoInput(t); const unsafe = h("input", { type: "checkbox" }); const pp = photoPicker(4);
  const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: `Circle check · ${t.name}` }), h("p", { class: "note", text: "Walk around the truck before you drive. Mark each item, then sign off." }),
    h("label", { class: "cl-notes" }, "Odometer (km)", odo),
    h("button", { class: "secondary cc-all", type: "button", onclick: () => { CC_ITEMS.forEach(([k, , , na]) => { if (!st[k]) st[k] = na ? "na" : "ok"; }); draw(); } }, "Mark the rest OK"),
    box,
    el("div", "section-title", "Photos of any defect (optional)"), ...pp.nodes,
    h("label", { class: "check cc-unsafe" }, unsafe, el("span", null, "Not safe to drive (major defect). The office is told right away.")),
    err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const fail = (m) => { err.textContent = m; err.hidden = false; err.scrollIntoView({ block: "center" }); };
      const km = optNum(odo.value); if (km == null) return fail("Enter the odometer reading.");
      const miss = CC_ITEMS.filter(([k]) => !st[k]); if (miss.length) return fail(`Check every item (${miss.length} left: ${miss.slice(0, 3).map((m) => m[1]).join(", ")}${miss.length > 3 ? "…" : ""}).`);
      const bad = CC_ITEMS.filter(([k]) => st[k] === "defect" && !(notes[k] || "").trim()); if (bad.length) return fail(`Say what's wrong with: ${bad.map((m) => m[1]).join(", ")}.`);
      const btn = ev.currentTarget; btn.disabled = true;
      const items = CC_ITEMS.map(([k, label]) => ({ key: k, label, state: st[k], note: st[k] === "defect" ? notes[k].trim() : "" }));
      const defects = items.filter((i) => i.state === "defect").length;
      const b = fb.writeBatch(db); const r = newRef("circleChecks");
      b.set(r, { truckId: t.id, truckName: t.name, date: dayKey(), odometer: km, items, defects, unsafe: unsafe.checked, photos: pp.photos, createdAt: Date.now(), createdByUid: S.user.uid, createdByName: S.me.name });
      bumpOdo(b, t, km);
      try { await b.commit(); toast(defects ? `Circle check saved with ${defects} defect${defects === 1 ? "" : "s"}. The office will see it.` : "Circle check done. Drive safe."); closeSheet(); render(); }
      catch (e) { fail(errText(e)); btn.disabled = false; }
    } }, "Sign off"))]);
}
function openCircleCheckDoc(c) {
  const note = h("textarea", { rows: "2", maxlength: "500", placeholder: "What was done (e.g. replaced the left brake light)" });
  openSheet([h("h2", { text: `Circle check · ${c.truckName}` }),
    h("dl", { class: "kv" }, h("dt", { text: "Date" }), h("dd", { text: fmtDay(c.date, { weekday: "long", month: "long", day: "numeric" }) }), h("dt", { text: "By" }), h("dd", { text: `${c.createdByName} · ${fmtWhen(c.createdAt)}` }), h("dt", { text: "Odometer" }), h("dd", { text: c.odometer != null ? fmtKm(c.odometer) : "—" })),
    c.unsafe ? h("div", { class: "ir-wsib" + (c.fixedAt ? " done" : "") }, el("b", null, c.fixedAt ? "Was marked not safe to drive · fixed" : "Marked NOT SAFE TO DRIVE")) : null,
    c.fixedAt ? h("div", { class: "co-decision approved" }, el("b", null, `Fixed · ${c.fixedBy} · ${fmtWhen(c.fixedAt)}`), c.fixNote ? h("p", { text: c.fixNote }) : null) : null,
    h("div", { class: "rows cc-doc" }, ...(c.items || []).map((i) => h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, i.label), i.note ? el("small", null, i.note) : null), el("span", "tag " + (i.state === "defect" ? "out" : i.state === "ok" ? "ok" : ""), i.state === "defect" ? "Defect" : i.state === "ok" ? "OK" : "N/A")))),
    c.photos && c.photos.length ? h("div", { class: "co-photos" }, ...c.photos.map((p, i) => h("a", { href: "#", onclick: (e) => { e.preventDefault(); openPhotoViewer(c.photos, i); } }, h("img", { src: p, alt: "" })))) : null,
    isAdmin() && c.defects && !c.fixedAt ? h("div", {}, el("div", "section-title", "Mark the defects fixed"), note, h("div", { class: "actions" }, h("button", { class: "primary", type: "button", onclick: async () => {
      try { await fb.updateDoc(ref("circleChecks", c.id), { fixedAt: Date.now(), fixedBy: S.me.name, fixNote: note.value.trim() }); toast("Marked fixed"); closeSheet(); } catch (e) { toast(errText(e)); } } }, "Mark fixed"))) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Done"))]);
}
function openE1Form(t) {
  let kind = "repair", cat = "", drive = "";
  const kinds = h("div", { class: "seg e1-kind" }); const cats = h("div", { class: "co-aware" }); const drv = h("div", { class: "co-aware" });
  const repairBox = h("div", {}), doneBox = h("div", { hidden: "" });
  const draw = () => {
    kinds.replaceChildren(...[["repair", "Repair needed"], ["done", "Maintenance done"]].map(([k, l]) => h("button", { class: "chip", type: "button", "aria-pressed": String(kind === k), onclick: () => { kind = k; draw(); } }, l)));
    cats.replaceChildren(...E1_CATS.map((c) => h("button", { class: "chip", type: "button", "aria-pressed": String(cat === c), onclick: () => { cat = c; draw(); } }, c)));
    drv.replaceChildren(...Object.entries(E1_DRIVE).map(([k, v]) => h("button", { class: "chip", type: "button", "aria-pressed": String(drive === k), onclick: () => { drive = k; draw(); } }, v[1])));
    repairBox.hidden = kind !== "repair"; doneBox.hidden = kind !== "done";
  };
  const odo = odoInput(t);
  const desc = h("textarea", { rows: "3", maxlength: "2000" });
  const dd = h("input", { type: "date", value: dayKey(), max: dayKey() }); const shop = h("input", { type: "text", maxlength: "100", placeholder: "e.g. Canadian Tire Merivale, or done in the shop" });
  const cost = h("input", { type: "number", inputmode: "decimal", min: "0", step: "0.01", placeholder: "$ (optional)" });
  repairBox.append(el("div", "section-title", "Can it be driven?"), drv);
  doneBox.append(h("div", { class: "fields" }, h("label", {}, "Date done", dd), h("label", {}, "Cost", cost), h("label", { class: "full" }, "Who did it", shop)));
  draw();
  const pp = photoPicker(4); const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: `E1 maintenance form · ${t.name}` }), kinds,
    el("div", "section-title", "What is it about?"), cats,
    h("label", { class: "cl-notes" }, "Odometer (km)", odo),
    h("label", { class: "cl-notes" }, "Details", desc),
    repairBox, doneBox,
    el("div", "section-title", "Photos or receipt (optional)"), ...pp.nodes, err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const fail = (m) => { err.textContent = m; err.hidden = false; err.scrollIntoView({ block: "center" }); };
      if (!cat) return fail("Choose what it's about.");
      const km = optNum(odo.value); if (km == null) return fail("Enter the odometer reading.");
      if (!desc.value.trim()) return fail(kind === "repair" ? "Describe what's wrong." : "Describe what was done.");
      if (kind === "repair" && !drive) return fail("Say whether it can be driven.");
      if (kind === "done" && !dd.value) return fail("Choose the date it was done.");
      const btn = ev.currentTarget; btn.disabled = true;
      const b = fb.writeBatch(db); const r = newRef("truckForms"); const now = Date.now();
      b.set(r, { number: "E1-" + new Date(now).toISOString().slice(2, 10).replace(/-/g, "") + "-" + r.id.slice(0, 3).toUpperCase(), kind, category: cat, truckId: t.id, truckName: t.name, odometer: km, description: desc.value.trim(),
        drive: kind === "repair" ? drive : "", doneDate: kind === "done" ? dd.value : "", shop: kind === "done" ? shop.value.trim() : "", cost: kind === "done" ? optNum(cost.value) : null, photos: pp.photos,
        status: kind === "repair" ? "open" : "done", createdAt: now, createdByUid: S.user.uid, createdByName: S.me.name });
      bumpOdo(b, t, km);
      try { await b.commit(); toast(kind === "repair" ? "Repair reported to the office." : "Maintenance logged."); closeSheet(); render(); }
      catch (e) { fail(errText(e)); btn.disabled = false; }
    } }, "Submit E1"))]);
}
function openE1Doc(f) {
  const st = E1_STATUS[f.status] || ["", f.status]; const t = S.trucks.find((x) => x.id === f.truckId);
  const note = h("textarea", { rows: "2", maxlength: "500", placeholder: f.kind === "repair" ? "What was done / who's fixing it" : "Note (optional)" });
  const set = (status) => async () => {
    const up = { status, updatedAt: Date.now(), handledBy: S.me.name, handledNote: note.value.trim() || f.handledNote || "" };
    if (status === "fixed") up.fixedAt = Date.now();
    const b = fb.writeBatch(db);
    // A logged oil change (or other matching service) resets that item on the truck's service schedule.
    if (status === "reviewed" && t) { const task = (t.service || []).find((x) => (f.category === "Oil change" ? /oil/i : /^$/).test(x.name || "") || (f.category === "Tires" && /tire/i.test(x.name || "")) || (f.category === "Brakes" && /brake/i.test(x.name || "")));
      if (task) { const at = f.doneDate ? keyDate(f.doneDate).getTime() : f.createdAt; saveTasks(b, t, null, t.service.map((x) => x.id === task.id ? withNext(Object.assign({}, x, { lastAt: at, lastKm: f.odometer, lastBy: f.createdByName, lastNote: `${f.number}${f.shop ? " · " + f.shop : ""}` })) : x)); up.appliedTask = task.id; up.appliedAt = at; } }
    b.update(ref("truckForms", f.id), up);
    try { await b.commit(); toast("Saved"); closeSheet(); } catch (e) { toast(errText(e)); }
  };
  openSheet([h("div", { class: "sds-title" }, h("h2", { text: `E1 ${f.number}` }), el("span", "tag " + st[0], st[1])),
    h("dl", { class: "kv" }, h("dt", { text: "Truck" }), h("dd", { text: f.truckName }), h("dt", { text: "Type" }), h("dd", { text: (f.kind === "repair" ? "Repair needed · " : "Maintenance done · ") + f.category }),
      h("dt", { text: "Odometer" }), h("dd", { text: f.odometer != null ? fmtKm(f.odometer) : "—" }), h("dt", { text: "By" }), h("dd", { text: `${f.createdByName} · ${fmtWhen(f.createdAt)}` }),
      f.drive ? h("dt", { text: "Can it be driven?" }) : null, f.drive ? h("dd", { text: E1_DRIVE[f.drive][1] }) : null,
      f.doneDate ? h("dt", { text: "Done" }) : null, f.doneDate ? h("dd", { text: [fmtDay(f.doneDate), f.shop, f.cost != null && isAdmin() ? money(f.cost) : ""].filter(Boolean).join(" · ") }) : null),
    h("p", { class: "co-text", text: f.description }),
    f.handledBy ? h("div", { class: "co-decision approved" }, el("b", null, `${st[1]} · ${f.handledBy}`), f.handledNote ? h("p", { text: f.handledNote }) : null) : null,
    f.photos && f.photos.length ? h("div", { class: "co-photos" }, ...f.photos.map((p, i) => h("a", { href: "#", onclick: (e) => { e.preventDefault(); openPhotoViewer(f.photos, i); } }, h("img", { src: p, alt: "" })))) : null,
    isAdmin() && f.kind === "repair" && f.status !== "fixed" ? h("div", {}, el("div", "section-title", "Update"), note, h("div", { class: "actions" }, f.status === "open" ? h("button", { class: "secondary", type: "button", onclick: set("progress") }, "Being fixed") : null, h("button", { class: "primary", type: "button", onclick: set("fixed") }, "Fixed"))) : null,
    isAdmin() && f.kind === "done" && f.status === "done" ? h("div", { class: "actions" }, h("button", { class: "primary", type: "button", onclick: set("reviewed") }, "Mark reviewed")) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Done"))]);
}
// Admin Tools › Trucks: the whole fleet at a glance.
function renderFleet(view) {
  const trucks = S.trucks.filter((t) => t.active !== false).sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true }));
  const ccN = trucks.filter((t) => ccToday(t)).length, openR = e1Open(), badCc = S.ccs.filter((c) => c.defects && !c.fixedAt), toReview = S.e1s.filter((f) => f.kind === "done" && f.status === "done");
  view.append(h("div", { class: "ft-sum" }, ...[[trucks.length, "Trucks"], [`${ccN}/${trucks.length}`, "Circle checks today"], [badCc.length, "Defects to fix", badCc.length ? "out" : ""], [openR.length, "Open repairs", openR.length ? "out" : ""]]
    .map(([v, l, c]) => h("div", { class: "ir-stat " + (c || "") }, el("b", null, String(v)), el("span", null, l)))),
    h("div", { class: "btn-row" }, h("button", { class: "secondary", type: "button", onclick: () => openTruckForm(null) }, "Add truck"), h("button", { class: "secondary", type: "button", onclick: exportFleet }, "Download fleet list (CSV)")));
  const tbl = h("div", { class: "rows ft-list" });
  for (const t of trucks) {
    const o = oilStatus(t), cc = ccToday(t), rep = e1Open(t).length;
    tbl.append(h("button", { class: "row ft-row", type: "button", onclick: () => { S.fleetTruck = t.id; go("mytruck"); } },
      truckPhotoEl(t, "ft-thumb"),
      h("span", { class: "sds-row-main" }, el("b", null, [t.name, t.code].filter(Boolean).join(" · ")),
        el("small", null, [t.plate, t.assignedName || "Not assigned", t.odometer != null ? fmtKm(t.odometer) : "No odometer"].filter(Boolean).join(" · ")),
        h("span", { class: "ft-tags" }, el("span", "tag " + (o.cls || ""), o.known ? (o.left <= 0 ? "Oil overdue" : `Oil ${fmtKm(o.left)}`) : "Oil: no record"),
          el("span", "tag " + (cc ? (cc.defects ? "low" : "ok") : ""), cc ? (cc.defects ? `Check: ${cc.defects} defect${cc.defects === 1 ? "" : "s"}` : "Checked today") : "No check today"),
          rep ? el("span", "tag out", `${rep} repair${rep === 1 ? "" : "s"}`) : null)),
      el("span", "chev", "›")));
  }
  view.append(el("div", "section-title", "Fleet"), trucks.length ? tbl : h("p", { class: "note", text: "No trucks yet." }));
  if (openR.length) view.append(el("div", "section-title", "Open repairs (E1)"), h("div", { class: "rows" }, ...openR.map(e1Row)));
  if (badCc.length) view.append(el("div", "section-title", "Circle check defects"), h("div", { class: "rows" }, ...badCc.map(ccRow)));
  if (toReview.length) view.append(el("div", "section-title", "Maintenance logged by drivers"), h("div", { class: "rows" }, ...toReview.map(e1Row)));
  view.append(el("div", "section-title", "Latest circle checks"), h("div", { class: "rows" }, ...S.ccs.slice(0, 15).map(ccRow)));
}
function exportFleet() {
  const rows = [["Truck", "Code", "Plate", "Vehicle", "Assigned to", "Odometer (km)", "Last oil change (km)", "Next oil change (km)", "Km to oil change", "Circle check today", "Open repairs"]];
  S.trucks.forEach((t) => { const o = oilStatus(t), cc = ccToday(t);
    rows.push([t.name, t.code || "", t.plate || "", t.vehicle || "", t.assignedName || "", t.odometer != null ? Math.round(t.odometer) : "", o.lastKm != null ? o.lastKm : "", o.known ? o.next : "", o.known ? o.left : "", cc ? (cc.defects ? cc.defects + " defects" : "OK") : "No", e1Open(t).length]); });
  shareFile(`fleet-${dayKey()}.csv`, toCsv(rows), "text/csv");
}

/* ================================================================
   Damage reports (Onsite Tools) and warranty callbacks (Admin Tools).
   Crews report damage on a job: photos, what happened, job number,
   whether the client knows, and who caused it (people in the app).
   It pops up for the office (Action required). When it's repaired the
   admin completes it with the cost. Warranty callbacks are created by
   admins as at fault / not at fault and completed with the labour cost.
   Both count on each person's profile (tally and cost; a shared cost is
   split evenly) and in the monthly metrics.
   damageReports/{id}, warranties/{id}.
   ================================================================ */
const DR_STATUS = { new: ["out", "New"], review: ["low", "Being repaired"], done: ["ok", "Completed"] };
const WR_STATUS = { open: ["low", "Open"], done: ["ok", "Completed"] };
const drShare = (x, uid) => { const n = (x.blameUids || []).length; return n && (x.blameUids || []).includes(uid) && x.cost != null ? num(x.cost) / n : 0; };
function startDamageData() {
  const mergeInto = (key, loadedKey, coll) => { const parts = {}; return (part) => (s) => {
    const before = new Set((S[key] || []).filter((x) => x.status === "new").map((x) => x.id));
    parts[part] = s.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    const m = new Map(); Object.values(parts).flat().forEach((x) => m.set(x.id, x)); S[key] = [...m.values()].sort((a, b) => b.createdAt - a.createdAt);
    const fresh = coll === "damageReports" && S[loadedKey] && S[key].some((x) => x.status === "new" && !before.has(x.id) && x.createdByUid !== S.user.uid); S[loadedKey] = true;
    if (["home", "onsite", "admintools", "employees"].includes(S.view)) render(); if (coll === "damageReports") { drMaybePrompt(fresh); noticesCheck(); } }; };
  const dr = mergeInto("damages", "drLoaded", "damageReports"), wr = mergeInto("warranties", "wrLoaded", "warranties");
  if (isAdmin()) { listen(fb.query(col("damageReports"), fb.orderBy("createdAt", "desc"), fb.limit(600)), dr("all")); listen(fb.query(col("warranties"), fb.orderBy("createdAt", "desc"), fb.limit(600)), wr("all")); return; }
  listen(fb.query(col("damageReports"), fb.where("createdByUid", "==", S.user.uid)), dr("mine"));
  listen(fb.query(col("damageReports"), fb.where("blameUids", "array-contains", S.user.uid)), dr("blamed"));
  listen(fb.query(col("warranties"), fb.where("blameUids", "array-contains", S.user.uid)), wr("blamed"));
}
// A person's tally and cost (their share) from damage and at-fault warranty work.
function dmgStats(uid, year) {
  const inY = (x) => !year || new Date(x.createdAt).getFullYear() === +year;
  const d = S.damages.filter((x) => (x.blameUids || []).includes(uid) && inY(x)), w = S.warranties.filter((x) => x.atFault && (x.blameUids || []).includes(uid) && inY(x));
  const dc = d.reduce((n, x) => n + drShare(x, uid), 0), wc = w.reduce((n, x) => n + drShare(x, uid), 0);
  return { dN: d.length, dCost: dc, wN: w.length, wCost: wc, n: d.length + w.length, cost: dc + wc, open: d.filter((x) => x.status !== "done").length + w.filter((x) => x.status !== "done").length };
}
const whoText = (x) => (x.blameNames || []).length ? x.blameNames.join(", ") : x.blameOther || "Not an employee / unknown";
function drRow(x, showWho) {
  const st = DR_STATUS[x.status] || ["", x.status];
  return h("button", { class: "row cl-hrow co-row", type: "button", onclick: () => openDamageReport(x) },
    x.photos && x.photos[0] ? h("img", { class: "tool-thumb", src: x.photos[0], alt: "" }) : null,
    h("span", { class: "sds-row-main" }, el("b", null, `${x.number} · ${coJob(x)}`),
      el("small", null, [showWho ? "By " + x.createdByName : "", fmtWhen(x.createdAt), "Caused by " + whoText(x), x.cost != null ? money(x.cost) : ""].filter(Boolean).join(" · "))),
    el("span", "tag " + st[0], st[1]), el("span", "chev", "›"));
}
function drDetail(x) {
  const kv = h("dl", { class: "kv" }); const add = (k, v) => { if (v) kv.append(h("dt", { text: k }), h("dd", { text: v })); };
  add("Job", coJob(x)); add("When", new Date(x.createdAt).toLocaleString("en-CA", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }));
  add("Reported by", `${x.createdByName}${x.crewName ? " · " + x.crewName : ""}`); add("Client aware", CO_AWARE[x.clientAware] || x.clientAware); add("Caused by", whoText(x));
  return [kv, el("div", "section-title", "What happened"), h("p", { class: "co-text", text: x.statement }),
    x.photos && x.photos.length ? h("div", {}, el("div", "section-title", `Photos (${x.photos.length})`), h("div", { class: "co-photos" }, ...x.photos.map((p, i) => h("a", { href: "#", onclick: (e) => { e.preventDefault(); openPhotoViewer(x.photos, i); } }, h("img", { src: p, alt: `Photo ${i + 1}` }))))) : null];
}
function peoplePicker(selected) {
  const people = S.users.filter((u) => u.active !== false).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const box = h("div", { class: "co-aware dr-people" });
  const draw = () => box.replaceChildren(...people.map((u) => h("button", { type: "button", class: "chip", "aria-pressed": String(selected.has(u.id)), onclick: () => { selected.has(u.id) ? selected.delete(u.id) : selected.add(u.id); draw(); } }, u.name)));
  draw(); return { box, people };
}
function openDamageForm() {
  const jobs = S.jobs.filter((j) => j.active !== false);
  const job = h("select", {}, h("option", { value: "" }, "Choose the job"), ...jobs.map((j) => h("option", { value: j.id }, j.po ? `${j.po} · ${j.name}` : j.name)), h("option", { value: "__other" }, "Not listed: type the job number"));
  const jobOther = h("input", { type: "text", maxlength: "80", placeholder: "Job number / address", hidden: "" });
  job.addEventListener("change", () => { jobOther.hidden = job.value !== "__other"; });
  const stmt = h("textarea", { rows: "4", maxlength: "3000", placeholder: "What was damaged and how. e.g. Backed the skid steer into the garage door frame while moving the bin; frame cracked, door still closes." });
  let aware = ""; const aw = h("div", { class: "co-aware" });
  const drawAw = () => aw.replaceChildren(...Object.entries(CO_AWARE).map(([k, l]) => h("button", { type: "button", class: "chip", "aria-pressed": String(aware === k), onclick: () => { aware = k; drawAw(); } }, l))); drawAw();
  const sel = new Set(); const pp = peoplePicker(sel);
  let unknown = false; const unk = h("button", { type: "button", class: "chip", "aria-pressed": "false", onclick: () => { unknown = !unknown; unk.setAttribute("aria-pressed", String(unknown)); other.hidden = !unknown; } }, "Someone else / not sure");
  const other = h("input", { type: "text", maxlength: "100", placeholder: "Who? (e.g. subcontractor, homeowner, don't know)", hidden: "" });
  const photos = photoPicker(6); const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: "Report damage" }),
    el("div", "section-title", "Pictures (at least one)"), ...photos.nodes,
    h("label", { class: "cl-notes" }, "Job number", job, jobOther),
    h("label", { class: "cl-notes" }, "What happened?", stmt),
    el("div", "section-title", "Was the client made aware?"), aw,
    el("div", "section-title", "Who caused the damage?"), pp.box, h("div", { class: "co-aware" }, unk), other,
    h("p", { class: "note", text: "The date and time are recorded when you send it. The damage goes on the profile of whoever is selected." }),
    err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const fail = (m) => { err.textContent = m; err.hidden = false; err.scrollIntoView({ block: "center" }); };
      if (!photos.photos.length) return fail("Take at least one picture of the damage.");
      const j = jobs.find((x) => x.id === job.value);
      if (!j && !(job.value === "__other" && jobOther.value.trim())) return fail("Choose the job (or type the job number).");
      if (!stmt.value.trim()) return fail("Write what happened.");
      if (!aware) return fail("Say whether the client was made aware.");
      if (!sel.size && !(unknown && other.value.trim())) return fail("Choose who caused the damage (or Someone else / not sure, and say who).");
      if (photos.photos.reduce((n, p) => n + p.length, 0) > 900000) return fail("The photos are too big together. Remove one or two.");
      const btn = ev.currentTarget; btn.disabled = true; btn.textContent = "Sending…";
      const r = newRef("damageReports"); const now = Date.now(); const crew = S.crews.find((c) => c.id === S.me.crewId); const ppl = pp.people.filter((u) => sel.has(u.id));
      try {
        await fb.setDoc(r, { number: "DR-" + new Date(now).toISOString().slice(2, 10).replace(/-/g, "") + "-" + r.id.slice(0, 3).toUpperCase(),
          jobId: j ? j.id : "", jobName: j ? j.name : jobOther.value.trim(), po: j ? j.po || "" : "", statement: stmt.value.trim(), clientAware: aware,
          blameUids: ppl.map((u) => u.id), blameNames: ppl.map((u) => u.name), blameOther: unknown ? other.value.trim() : "", photos: photos.photos,
          status: "new", createdAt: now, serverAt: fb.serverTimestamp(), createdByUid: S.user.uid, createdByName: S.me.name, crewName: crew ? crew.name : "" });
        closeSheet(); toast("Damage report sent to the office."); S.onsiteTab = "dr"; S.view !== "onsite" ? go("onsite") : render();
      } catch (e) { fail(errText(e)); btn.disabled = false; btn.textContent = "Send report"; }
    } }, "Send report"))]);
}
function openDamageReport(x) {
  const st = DR_STATUS[x.status] || ["", x.status];
  if (isAdmin() && x.status === "new" && x.createdByUid !== S.user.uid) fb.updateDoc(ref("damageReports", x.id), { status: "review", seenAt: Date.now(), seenBy: S.me.name }).catch(() => {});
  const cost = h("input", { type: "number", inputmode: "decimal", min: "0", step: "0.01", placeholder: "$", value: x.cost != null ? x.cost : "" });
  const note = h("textarea", { rows: "2", maxlength: "1000", placeholder: "What was repaired, by whom (optional)" }); note.value = x.repairNote || "";
  const sel = new Set(x.blameUids || []); const pp = peoplePicker(sel);
  const complete = async (ev) => {
    const c = optNum(cost.value); if (c == null) { toast("Enter what the repair cost."); return; }
    const btn = ev.currentTarget; btn.disabled = true; const ppl = pp.people.filter((u) => sel.has(u.id));
    try { await fb.updateDoc(ref("damageReports", x.id), { status: "done", cost: c, repairNote: note.value.trim(), blameUids: ppl.map((u) => u.id), blameNames: ppl.map((u) => u.name), completedAt: Date.now(), completedBy: S.me.name, completedByUid: S.user.uid, requesterSeenAt: null }); toast("Damage completed"); closeSheet(); }
    catch (e) { toast(errText(e)); btn.disabled = false; }
  };
  openSheet([h("div", { class: "sds-title" }, h("h2", { text: "Damage " + x.number }), el("span", "tag " + (isAdmin() && x.status === "new" ? "low" : st[0]), isAdmin() && x.status === "new" ? "Being repaired" : st[1])),
    x.status === "done" ? h("div", { class: "co-decision approved" }, el("b", null, `Repaired · ${money(x.cost)} · ${x.completedBy} · ${fmtWhen(x.completedAt)}`), x.repairNote ? h("p", { text: x.repairNote }) : null,
      (x.blameUids || []).length > 1 ? h("p", { class: "t2", text: `Split between ${x.blameUids.length} people: ${money(num(x.cost) / x.blameUids.length)} each.` }) : null) : null,
    ...drDetail(x),
    isAdmin() ? h("div", { class: "ir-admin" }, el("div", "section-title", x.status === "done" ? "Change the cost or who caused it" : "Complete once it's repaired"),
      h("div", { class: "fields" }, h("label", {}, "Repair cost", cost)), h("label", { class: "cl-notes" }, "Repair note", note),
      el("div", "section-title", "Who caused it (goes on their profile)"), pp.box,
      h("div", { class: "actions" }, h("button", { class: "primary", type: "button", onclick: complete }, x.status === "done" ? "Save" : "Complete"))) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Done"))]);
}
let drPromptedAt = 0;
function drMaybePrompt(force) {
  if (!isAdmin() || !S.drLoaded || $("app").hidden) return;
  const fresh = S.damages.filter((x) => x.status === "new" && x.createdByUid !== S.user.uid);
  if (!fresh.length) return;
  if (!force && Date.now() - drPromptedAt < 20 * 60e3) return;
  if ($("splash") || $("eula") || $("palert") || $("pwu") || $("celebrate") || !$("sheet").hidden || !$("itemSheet").hidden) { setTimeout(() => drMaybePrompt(force), 2900); return; }
  drPromptedAt = Date.now(); const x = fresh[0];
  openSheet([h("div", { class: "cl-alert" }, homeIcon("damage"), h("div", {}, el("div", "cl-alert-k", "Action required"), h("h2", { text: fresh.length > 1 ? `${fresh.length} damage reports` : "Damage reported" }))),
    h("p", { class: "co-who", text: `${x.createdByName}${x.crewName ? " (" + x.crewName + ")" : ""} · ${x.number} · ${fmtWhen(x.createdAt)}` }),
    ...drDetail(x),
    fresh.length > 1 ? h("p", { class: "note", text: `and ${fresh.length - 1} more waiting in Onsite Tools.` }) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Later"),
      h("button", { class: "primary", type: "button", onclick: () => { closeSheet(); S.onsiteTab = "dr"; go("onsite"); openDamageReport(x); } }, "Open report"))]);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") setTimeout(() => drMaybePrompt(), 4200); });

// ---- Warranty callbacks (admin)
function wrRow(x) {
  const st = WR_STATUS[x.status] || ["", x.status];
  return h("button", { class: "row cl-hrow", type: "button", onclick: () => openWarrantyForm(x) },
    h("span", { class: "sds-row-main" }, el("b", null, `${x.number} · ${coJob(x)}`),
      el("small", null, [x.atFault ? "At fault" : "Not at fault", fmtDay(x.date), x.atFault ? whoText(x) : "", x.cost != null ? `${money(x.cost)} labour${x.hours ? " · " + x.hours + " h" : ""}` : ""].filter(Boolean).join(" · "))),
    el("span", "tag " + (x.atFault ? "out" : "acc"), x.atFault ? "At fault" : "Not at fault"), el("span", "tag " + st[0], st[1]), el("span", "chev", "›"));
}
function openWarrantyForm(x) {
  if (!isAdmin()) { openSheet([h("h2", { text: "Warranty " + x.number }), h("dl", { class: "kv" }, h("dt", { text: "Job" }), h("dd", { text: coJob(x) }), h("dt", { text: "Date" }), h("dd", { text: fmtDay(x.date) }), h("dt", { text: "Labour cost" }), h("dd", { text: x.cost != null ? money(x.cost) : "Not completed yet" })), h("p", { class: "co-text", text: x.issue }), h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Done"))]); return; }
  const books = S.jobBook.slice().sort((a, b) => String(b.jobNumber).localeCompare(String(a.jobNumber), undefined, { numeric: true }));
  const jn = h("input", { type: "text", maxlength: "80", list: "wrJobs", placeholder: "e.g. 25-310", value: x ? x.po || "" : "" });
  const dl = h("datalist", { id: "wrJobs" }, ...books.map((j) => h("option", { value: j.jobNumber }, [j.customer, j.address].filter(Boolean).join(" · "))));
  const cust = h("input", { type: "text", maxlength: "120", placeholder: "Customer / address", value: x ? x.jobName || "" : "" });
  jn.addEventListener("change", () => { const j = books.find((b) => String(b.jobNumber) === jn.value.trim()); if (j && !cust.value) cust.value = [j.customer, j.address].filter(Boolean).join(" · "); });
  const date = h("input", { type: "date", value: x ? x.date : dayKey(), max: dayKey() });
  const issue = h("textarea", { rows: "3", maxlength: "3000", placeholder: "What the client called about, e.g. crack injected in May is leaking again at the bottom" }); issue.value = x ? x.issue || "" : "";
  let atFault = x ? !!x.atFault : null; const fb_ = h("div", { class: "seg e1-kind" });
  const sel = new Set(x ? x.blameUids || [] : []); const pp = peoplePicker(sel); const who = h("div", {}, el("div", "section-title", "Who did the original work (goes on their profile)"), pp.box);
  const drawF = () => { fb_.replaceChildren(...[[true, "At fault"], [false, "Not at fault"]].map(([v, l]) => h("button", { class: "chip", type: "button", "aria-pressed": String(atFault === v), onclick: () => { atFault = v; drawF(); } }, l))); who.hidden = atFault !== true; };
  drawF();
  const hours = h("input", { type: "number", inputmode: "decimal", min: "0", step: "0.25", placeholder: "h", value: x && x.hours != null ? x.hours : "" });
  const cost = h("input", { type: "number", inputmode: "decimal", min: "0", step: "0.01", placeholder: "$", value: x && x.cost != null ? x.cost : "" });
  const note = h("input", { type: "text", maxlength: "300", placeholder: "What was done to fix it", value: x ? x.fixNote || "" : "" });
  const err = h("div", { class: "error", hidden: "" });
  const save = (complete) => async (ev) => {
    const fail = (m) => { err.textContent = m; err.hidden = false; };
    if (!jn.value.trim()) return fail("Enter the job number."); if (!issue.value.trim()) return fail("Describe the warranty issue."); if (atFault == null) return fail("Choose at fault or not at fault.");
    if (complete && optNum(cost.value) == null) return fail("Enter the labour cost to fix it.");
    const btn = ev.currentTarget; btn.disabled = true; const ppl = atFault ? pp.people.filter((u) => sel.has(u.id)) : [];
    const data = { po: jn.value.trim(), jobName: cust.value.trim(), date: date.value || dayKey(), issue: issue.value.trim(), atFault, blameUids: ppl.map((u) => u.id), blameNames: ppl.map((u) => u.name),
      hours: optNum(hours.value), cost: optNum(cost.value), fixNote: note.value.trim(), updatedAt: Date.now() };
    if (complete) Object.assign(data, { status: "done", completedAt: Date.now(), completedBy: S.me.name });
    try {
      if (x) await fb.updateDoc(ref("warranties", x.id), data);
      else { const r = newRef("warranties"); await fb.setDoc(r, Object.assign({ number: "WC-" + new Date().toISOString().slice(2, 10).replace(/-/g, "") + "-" + r.id.slice(0, 3).toUpperCase(), status: complete ? "done" : "open", createdAt: Date.now(), createdByUid: S.user.uid, createdByName: S.me.name }, data)); }
      toast(complete ? "Warranty completed" : "Saved"); closeSheet();
    } catch (e) { fail(errText(e)); btn.disabled = false; }
  };
  openSheet([h("h2", { text: x ? "Warranty " + x.number : "New warranty callback" }),
    h("div", { class: "fields" }, h("label", {}, "Job number", jn, dl), h("label", {}, "Date", date), h("label", { class: "full" }, "Customer / address", cust)),
    h("label", { class: "cl-notes" }, "Warranty issue", issue),
    el("div", "section-title", "Fault"), fb_, who,
    el("div", "section-title", "Labour to fix it"), h("div", { class: "fields" }, h("label", {}, "Hours", hours), h("label", {}, "Labour cost", cost), h("label", { class: "full" }, "Note", note)),
    err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"),
      !x || x.status !== "done" ? h("button", { class: "secondary", type: "button", onclick: save(false) }, "Save as open") : null,
      h("button", { class: "primary", type: "button", onclick: save(true) }, x && x.status === "done" ? "Save" : "Complete"))]);
}
// ---- Admin Tools › Damage & warranty: monthly cost and per-person totals.
function renderDamageAdmin(view) {
  const mk = (t) => monthKey(new Date(t));
  const months = Array.from({ length: 12 }, (_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i); return monthKey(d); });
  const sum = (arr) => arr.reduce((n, x) => n + num(x.cost), 0);
  const row = (m) => { const d = S.damages.filter((x) => mk(x.createdAt) === m), wa = S.warranties.filter((x) => x.atFault && (x.date || "").slice(0, 7) === m), wn = S.warranties.filter((x) => !x.atFault && (x.date || "").slice(0, 7) === m);
    return { m, d, wa, wn, total: sum(d) + sum(wa) + sum(wn) }; };
  const all12 = months.map(row); let lastUsed = 0; all12.forEach((r, i) => { if (r.d.length || r.wa.length || r.wn.length) lastUsed = i; }); const rows = all12.slice(0, Math.max(6, lastUsed + 1)); const cur = rows[0]; const max = Math.max(1, ...rows.map((r) => r.total));
  const mName = (m) => new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1).toLocaleDateString("en-CA", { month: "short", year: "numeric" });
  view.append(h("div", { class: "btn-row" }, h("button", { class: "primary", type: "button", onclick: () => openWarrantyForm(null) }, "+ New warranty callback"), h("button", { class: "secondary", type: "button", onclick: exportDamage }, "Download (CSV)")),
    el("div", "section-title", `This month (${mName(cur.m)})`),
    h("div", { class: "ft-sum" }, ...[[money(sum(cur.d), 0), `Damage · ${cur.d.length}`], [money(sum(cur.wa), 0), `Warranty at fault · ${cur.wa.length}`], [money(sum(cur.wn), 0), `Not at fault · ${cur.wn.length}`], [money(cur.total, 0), "Total cost"]]
      .map(([v, l]) => h("div", { class: "ir-stat" }, el("b", null, v), el("span", null, l)))),
    el("div", "section-title", "Cost by month"),
    h("div", { class: "dm-months" }, ...rows.map((r) => h("div", { class: "dm-m" }, el("span", "dm-ml", mName(r.m)),
      h("span", { class: "dm-bar", title: `Damage ${money(sum(r.d))} · Warranty at fault ${money(sum(r.wa))} · Not at fault ${money(sum(r.wn))}` },
        ...[[sum(r.d), "d"], [sum(r.wa), "wa"], [sum(r.wn), "wn"]].map(([v, c]) => v ? h("span", { class: "dm-seg " + c, style: `width:${(100 * v / max).toFixed(1)}%` }) : null)),
      el("span", "dm-v", r.total ? money(r.total, 0) : "–"),
      el("span", "dm-n", `${r.d.length} dmg · ${r.wa.length + r.wn.length} wty`)))),
    h("div", { class: "dm-legend" }, h("span", {}, h("i", { class: "dm-seg d" }), "Damage"), h("span", {}, h("i", { class: "dm-seg wa" }), "Warranty at fault"), h("span", {}, h("i", { class: "dm-seg wn" }), "Not at fault")));
  const yr = String(new Date().getFullYear());
  const ppl = S.users.map((u) => ({ u, s: dmgStats(u.id, yr) })).filter((p) => p.s.n).sort((a, b) => b.s.cost - a.s.cost || b.s.n - a.s.n);
  view.append(el("div", "section-title", `By person (${yr})`),
    ppl.length ? h("div", { class: "rows" }, ...ppl.map(({ u, s }) => h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, u.name), el("small", null, `${s.dN} damage · ${s.wN} warranty at fault${s.open ? ` · ${s.open} not completed` : ""}`)), el("span", "emp-rv", money(s.cost))))) : h("p", { class: "note", text: "Nothing this year." }));
  const openW = S.warranties.filter((x) => x.status !== "done");
  view.append(el("div", "section-title", `Warranty callbacks${openW.length ? ` (${openW.length} open)` : ""}`),
    S.warranties.length ? h("div", { class: "rows" }, ...S.warranties.slice(0, 60).map(wrRow)) : h("p", { class: "note", text: "None yet. Create one when a client calls back about work we did." }),
    el("div", "section-title", "Damage reports"),
    S.damages.length ? h("div", { class: "rows" }, ...S.damages.slice(0, 60).map((x) => drRow(x, true))) : h("p", { class: "note", text: "None yet." }));
}
function exportDamage() {
  const rows = [["Type", "Number", "Date", "Job number", "Job", "Fault", "Caused by", "Status", "Cost", "Hours", "What happened", "Reported by", "Client aware"]];
  S.damages.forEach((x) => rows.push(["Damage", x.number, dayKey(new Date(x.createdAt)), x.po, x.jobName, "", whoText(x), DR_STATUS[x.status][1], x.cost != null ? x.cost : "", "", x.statement, x.createdByName, CO_AWARE[x.clientAware] || ""]));
  S.warranties.forEach((x) => rows.push(["Warranty", x.number, x.date, x.po, x.jobName, x.atFault ? "At fault" : "Not at fault", x.atFault ? whoText(x) : "", WR_STATUS[x.status][1], x.cost != null ? x.cost : "", x.hours != null ? x.hours : "", x.issue, x.createdByName, ""]));
  shareFile(`damage-warranty-${dayKey()}.csv`, toCsv(rows), "text/csv");
}
// ---- Profile: my damage and warranty record.
function dmgBox(uid, title) {
  const all = dmgStats(uid), yr = dmgStats(uid, new Date().getFullYear());
  const items = S.damages.filter((x) => (x.blameUids || []).includes(uid)).map((x) => ({ x, t: "d", at: x.createdAt })).concat(S.warranties.filter((x) => x.atFault && (x.blameUids || []).includes(uid)).map((x) => ({ x, t: "w", at: keyDate(x.date).getTime() }))).sort((a, b) => b.at - a.at);
  return h("div", { class: "dm-me" }, title ? el("div", "section-title", title) : null,
    h("div", { class: "ft-sum dm-tiles" }, ...[[String(all.dN), "Damage reports"], [money(all.dCost, 0), "Damage cost"], [String(all.wN), "Warranty at fault"], [money(all.wCost, 0), "Warranty labour"]].map(([v, l]) => h("div", { class: "ir-stat" }, el("b", null, v), el("span", null, l)))),
    h("p", { class: "note", text: `This year: ${yr.n} (${money(yr.cost)}). Costs shared between people are split evenly.` }),
    items.length ? h("div", { class: "rows" }, ...items.map(({ x, t }) => h("button", { class: "row cl-hrow", type: "button", onclick: () => (t === "d" ? openDamageReport(x) : openWarrantyForm(x)) },
      h("span", { class: "sds-row-main" }, el("b", null, `${t === "d" ? "Damage" : "Warranty"} · ${coJob(x)}`), el("small", null, [t === "d" ? fmtWhen(x.createdAt) : fmtDay(x.date), (t === "d" ? x.statement : x.issue || "").slice(0, 60)].filter(Boolean).join(" · "))),
      el("span", "emp-rv", x.cost != null ? money(drShare(x, uid)) : "Pending"), el("span", "chev", "›")))) : h("p", { class: "note", text: "Nothing on record." }));
}
function openMyDamage() {
  openSheet([h("h2", { text: "Damage & warranty" }), dmgBox(S.user.uid),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => $("meBtn").click() }, "‹ Back"), h("button", { class: "primary", type: "button", onclick: closeSheet }, "Done"))]);
}

/* ================================================================
   Home: the ProCore Toolkit main screen. A greeting, what needs
   attention, and a grid of the tools this person can use (by role),
   plus tools that are coming soon.
   ================================================================ */
const HOME_ICONS = {
  subjobs: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/>',
  subinv: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  stockroom: ICONS.items, checkout: ICONS.cart, history: ICONS.history, trucks: ICONS.trucks, tools: ICONS.tools, activity: ICONS.log,
  orders: '<path d="M9 3h6l1 2h3v16H5V5h3l1-2z"/><path d="M9 11h6M9 15h4"/>',
  ppe: '<path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3z"/><path d="M12 8v8M8 12h8"/>',
  reports: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  people: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c.6-3.4 3-5.3 6-5.3s5.4 1.9 6 5.3"/><path d="M16 4.6a3.2 3.2 0 0 1 0 6.2M18.5 14.9c1.4.8 2.3 2.4 2.5 5.1"/>',
  useract: '<circle cx="12" cy="10" r="3"/><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/>',
  agreements: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h5"/>',
  bugs: '<rect x="7" y="7" width="10" height="13" rx="5"/><path d="M9 7V5a3 3 0 0 1 6 0v2M4 12h3M17 12h3M4 18l3-2M20 18l-3-2M4 6l3 2M20 6l-3 2"/>',
  safety: '<path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3z"/><path d="M9 12l2 2 4-4"/>',
  jobs: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  schedule: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  timesheets: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  documents: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5"/>',
  checklist: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M8.5 10l1.5 1.5L13 8.5M8.5 16l1.5 1.5 3-3M15 10.5h1.5M15 16.5h1.5"/>',
  checkadmin: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/><path d="M15 6l2 2 4-4"/>',
  prodrep: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/><circle cx="19" cy="8" r="1.2"/>',
  onsite: '<path d="M2 20h20M4 20V10l8-6 8 6v10"/><path d="M9 20v-5h6v5"/><path d="M12 4V2"/>',
  joblist: '<path d="M8 4h11v16H5V7z"/><path d="M8 4v3H5M9 11h7M9 15h5"/><path d="M3 21l4-5 3 2 4-6"/>',
  changeorder: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5"/><path d="M9 13h3M9 17h7"/><path d="M15.5 11.5l1.5 1.5-3 3h-1.5V14.5z"/>',
  damage: '<path d="M3 21h18"/><path d="M5 21V8l7-5 7 5v13"/><path d="M12 8l-1.5 3.5L13 13l-2 4"/>',
  incident: '<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4"/><circle cx="12" cy="17" r=".6" fill="currentColor"/><path d="M7 7.5 5.5 6M17 7.5 18.5 6"/>',
  admintools: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.2L3 17.8V21h3.2l6.3-6.3a4 4 0 0 0 5.2-5.4l-2.6 2.6-2.5-.5-.5-2.5z"/><circle cx="18.5" cy="18.5" r="2.5"/>',
  leaders: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4"/>',
  employees: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-4 3.5-6 7-6s6.2 2 7 6"/>',
  crews: '<circle cx="8" cy="9" r="2.8"/><circle cx="16" cy="9" r="2.8"/><path d="M2.5 19c.6-3 2.7-4.6 5.5-4.6s4.9 1.6 5.5 4.6M12.5 15c.9-.4 2.2-.6 3.5-.6 2.8 0 4.9 1.6 5.5 4.6"/>',
};
function homeIcon(key) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "1.8"); s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round"); s.setAttribute("aria-hidden", "true");
  s.innerHTML = HOME_ICONS[key] || ICONS.items; return s;
}
const openAdmin = (tab) => () => { if (["users", "activity", "agreements", "bugs"].includes(tab)) { S.atTab = tab; go("admintools"); return; } S.adminTab = tab; go("admin"); };
// Sections of the Toolkit. Each opens its own area; the Stockroom opens exactly as it always has.
function toolkitSections() {
  const desc = isAdmin() ? "Inventory, checkouts, trucks, tools, orders, PPE, reports and admin" : isStaff() ? "Inventory, checkouts, returns, orders, trucks and tools" : "Materials, checkouts, your truck and tools";
  const cl = [];
  { const mine = ckMine(), need = mine.filter((x) => x.st !== "complete"), od = ckOnDemand();
    if (mine.length || od.length || isAdmin()) cl.push({ key: "checklist", name: "Checklists", desc: need.length ? need.map((x) => x.c.name).slice(0, 2).join(", ") + (need.length > 2 ? "…" : "") : mine.length ? "All done for now" : od.length ? `${od.length} to fill in when needed` : "Nothing scheduled for you", go: () => go("checklist"),
      tag: need.length ? ["out", `${need.length} to do`] : mine.length ? ["ok", "Done"] : null }); }
  if (isAdmin()) { const pn = S.toReqs.filter((r) => r.status === "pending").length, rv = S.ckRuns.filter(ckNeedsReview).length, bg = newReports();
    const bits = [pn ? `${pn} time-off request${pn === 1 ? "" : "s"}` : "", rv ? `${rv} checklist${rv === 1 ? "" : "s"} to review` : "", bg ? `${bg} bug report${bg === 1 ? "" : "s"}` : ""].filter(Boolean);
    cl.push({ key: "admintools", name: "Admin Tools", desc: bits.length ? bits.join(" · ") : "Employees, crews, accounts, job list, checklists, trucks, damage, stockroom reports", go: () => { S.atTab = null; go("admintools"); },
      tag: pn + rv + bg ? ["out", `${pn + rv + bg} to do`] : null }); }
  { const nNew = S.cos.filter((c) => c.status === "new" && c.createdByUid !== S.user.uid).length + S.incidents.filter((r) => r.status === "new" && r.createdByUid !== S.user.uid).length + S.damages.filter((x) => x.status === "new" && x.createdByUid !== S.user.uid).length;
    const mineOpen = S.cos.filter((c) => c.createdByUid === S.user.uid && (c.status === "new" || c.status === "review")).length;
    cl.push({ key: "onsite", name: "Onsite Tools", desc: isAdmin() ? "Change orders, incidents and damage reports from the crews" : "Change orders, incidents and damage reports", go: () => go("onsite"),
      tag: isAdmin() && nNew ? ["out", `${nNew} new`] : !isAdmin() && mineOpen ? ["low", `${mineOpen} waiting`] : null }); }
  { const myC = S.me.crewId && S.crews.find((c) => c.id === S.me.crewId), t = myC && schedAt(dayKey(), myC.id);
    const wk = weekOf(dayKey()), ks = [0, 1, 2, 3, 4].map((i) => addDays(wk, i)), cr = schedCrews();
    const filled = ks.reduce((n, k) => n + cr.filter((c) => schedAt(k, c.id)).length, 0);
    cl.push({ key: "schedule", name: "Job Scheduling", desc: t ? `Today: ${schedLabel(t)}${t.address ? " · " + t.address : ""}` : myC ? "Nothing scheduled for your crew today" : isAdmin() ? `This week: ${filled} of ${ks.length * cr.length} crew-days filled` : "Which crew is on which job, by day",
      go: () => { S.schedWeek = null; go("schedule"); }, tag: t ? ["acc", "Today"] : null }); }
  { const mt = myTrucks();
    if (mt.length) { const t = mt[0], o = oilStatus(t), need = mt.some((x) => !ccToday(x)) && isWorkday();
      cl.push({ key: "mytruck", name: mt.length > 1 ? "My Trucks" : "My Truck", desc: [t.name + (t.plate ? " · " + t.plate : ""), t.odometer != null ? fmtKm(t.odometer) : "", o.known ? oilText(o) : ""].filter(Boolean).join(" · "),
        go: () => { S.fleetTruck = null; go("mytruck"); }, tag: need ? ["out", "Circle check"] : o.known && o.left <= 0 ? ["out", "Oil overdue"] : null }); } }
  const lbNow = S.lb[monthKey()], myLb = lbNow && S.me && S.me.crewId && (lbNow.crews || []).find((c) => c.crewId === S.me.crewId && c.rank);
  const leader = lbNow && (lbNow.crews || []).find((c) => c.rank === 1);
  cl.push({ key: "leaders", name: "Leaderboards", desc: myLb ? `Your crew is ${ordinal(myLb.rank)} this month · ${myLb.labourPct}% labour` : leader ? `${leader.name} leads this month · ${leader.labourPct}% labour` : "Crews ranked by labour %. Lowest wins.", go: () => { S.lbMonth = null; go("leaders"); }, tag: myLb && myLb.rank <= 3 ? ["acc", ["🥇 1st", "🥈 2nd", "🥉 3rd"][myLb.rank - 1]] : null });
  return [{ key: "stockroom", name: "Stockroom", desc, go: () => go("items") }, ...cl,
    { key: "safety", name: "Safety Data Sheets", desc: `SDS for ${SDS_LIBRARY.length} products, first aid and PPE. Works without signal.`, go: openSafety }];
}
const COMING_SOON = [
  { key: "timesheets", name: "Timesheets", desc: "Hours by person and job" },
  { key: "documents", name: "Documents & Forms", desc: "Forms, permits and photos" },
];
function attentionItems() {
  const a = [];
  if (isAdmin()) S.subJobs.filter((j) => sjLate(j)).forEach((j) => a.push({ cls: "out", text: `${j.subName || "Subcontractor"} hasn't checked in · ${sjLabel(j)} · due ${fmtClock(j.arriveAt)}`, go: () => openSubJob(j) }));
  if (isAdmin()) { const nn = S.cos.filter((c) => c.status === "new" && c.createdByUid !== S.user.uid);
    if (nn.length === 1) a.push({ text: `Change order request from ${nn[0].createdByName} · ${coJob(nn[0])}`, cls: "out", go: () => { go("onsite"); openChangeOrder(nn[0]); } });
    else if (nn.length) a.push({ text: `${nn.length} change order requests to review`, cls: "out", go: () => go("onsite") }); }
  if (isAdmin()) { const nd = S.damages.filter((x) => x.status === "new" && x.createdByUid !== S.user.uid);
    if (nd.length === 1) a.push({ text: `Damage reported by ${nd[0].createdByName} · ${coJob(nd[0])}`, cls: "out", go: () => { S.onsiteTab = "dr"; go("onsite"); openDamageReport(nd[0]); } });
    else if (nd.length) a.push({ text: `${nd.length} damage reports to review`, cls: "out", go: () => { S.onsiteTab = "dr"; go("onsite"); } }); }
  if (isAdmin()) { const ni = S.incidents.filter((r) => r.status === "new" && r.createdByUid !== S.user.uid);
    if (ni.length === 1) a.push({ text: `${(IR_KIND[ni[0].kind] || ["", "Incident"])[1]} reported by ${ni[0].createdByName} · ${irWhere(ni[0])}`, cls: "out", go: () => { S.onsiteTab = "ir"; go("onsite"); openIncident(ni[0]); } });
    else if (ni.length) a.push({ text: `${ni.length} incident reports to review`, cls: "out", go: () => { S.onsiteTab = "ir"; go("onsite"); } });
    const f7 = S.incidents.filter((r) => irWsib(r) && !r.form7At && r.status !== "closed").length;
    if (f7) a.push({ text: `${f7} injur${f7 === 1 ? "y" : "ies"} may need a WSIB Form 7`, cls: "out", go: () => { S.onsiteTab = "ir"; S.irFilter = "injury"; go("onsite"); } }); }
  if (isAdmin()) { const pend = S.toReqs.filter((r) => r.status === "pending");
    if (pend.length === 1) a.push({ text: `${pend[0].name}: vacation request · ${fmtDates(pend[0].dates)} · needs your approval`, cls: "out", go: () => { S.atTab = "timeoff"; go("admintools"); } });
    else if (pend.length) a.push({ text: `${pend.length} vacation requests need your approval`, cls: "out", go: () => { S.atTab = "timeoff"; go("admintools"); } }); }
  for (const t of myTrucks()) {
    if (isWorkday() && !ccToday(t)) a.push({ text: `${t.name}: circle check not done today`, cls: "low", go: () => { S.fleetTruck = null; S.myTruckId = t.id; go("mytruck"); openCircleCheck(t); } });
    const o = oilStatus(t); if (o.known && o.left <= 0) a.push({ text: `${t.name}: oil change overdue by ${fmtKm(-o.left)}`, cls: "out", go: () => { S.fleetTruck = null; S.myTruckId = t.id; go("mytruck"); } });
  }
  if (isAdmin()) { const ns = S.e1s.filter((f) => f.kind === "repair" && f.status === "open" && f.drive === "no").concat(S.ccs.filter((c) => c.unsafe && !c.fixedAt));
    ns.forEach((x) => a.push({ text: `${x.truckName}: NOT SAFE TO DRIVE (${x.number ? "E1 " + x.category : "circle check"}, ${x.createdByName})`, cls: "out", go: () => (x.number ? openE1Doc(x) : openCircleCheckDoc(x)) }));
    const op = S.e1s.filter((f) => f.kind === "repair" && f.status === "open" && f.drive !== "no").length, dc = S.ccs.filter((c) => c.defects && !c.fixedAt && !c.unsafe).length;
    if (op || dc) a.push({ text: [op ? `${op} truck repair${op === 1 ? "" : "s"} reported` : "", dc ? `${dc} circle check${dc === 1 ? "" : "s"} with defects` : ""].filter(Boolean).join(" · "), cls: "low", go: () => { S.atTab = "trucks"; go("admintools"); } }); }
  { const need = ckNeedsMe(); if (need.length) a.push({ text: need.length === 1 ? `${need[0].c.name}: to do` : `${need.length} checklists to do`, cls: need.some((x) => x.c.force || Date.now() > x.dueAt) ? "out" : "low", go: () => (need.length === 1 ? ckOpenFill(need[0].c.id) : go("checklist")) }); }
  if (isAdmin()) { const rv = S.ckRuns.filter(ckNeedsReview).length; if (rv) a.push({ text: `${rv} checklist${rv === 1 ? "" : "s"} with flagged answers to review`, cls: "out", go: () => go("checkadmin") }); }
  if (isStaff()) {
    const r = reorderCandidates().length; if (r) a.push({ text: `${r} item${r === 1 ? "" : "s"} to reorder`, cls: "low", go: openAdmin("orders") });
    const due = S.trucks.filter((t) => t.active !== false && (() => { const st = truckServiceState(t); return st && (st.state === "overdue" || st.state === "due"); })()).length;
    if (due) a.push({ text: `${due} truck${due === 1 ? " needs" : "s need"} service`, cls: "out", go: () => { S.truckId = null; go("trucks"); } });
    const dmg = damagedCount(); if (dmg) a.push({ text: `${dmg} tool${dmg === 1 ? "" : "s"} damaged`, cls: "out", go: () => { S.toolFilter = "damaged"; go("tools"); } });
    const od = S.tools.filter(isOverdue).length; if (od) a.push({ text: `${od} tool${od === 1 ? "" : "s"} overdue`, cls: "out", go: () => { S.toolFilter = "overdue"; go("tools"); } });
  }
  if (isAdmin()) { const bad = S.employees.filter((e) => e.active !== false).reduce((n, e) => n + (e.certs || []).filter((c) => { const s = certState(c); return s && s.cls !== "ok"; }).length, 0);
    if (bad) a.push({ text: `${bad} certification${bad === 1 ? "" : "s"} expired or expiring soon`, cls: "low", go: () => { S.empId = null; go("employees"); } }); }
  if (isAdmin() && newReports()) a.push({ text: `${newReports()} new bug report${newReports() === 1 ? "" : "s"}`, cls: "acc", go: openAdmin("bugs") });
  if (!isStaff()) {
    const mine = S.tools.filter((t) => t.status === "out" && t.loan && t.loan.uid === S.user.uid).length;
    if (mine) a.push({ text: `${mine} tool${mine === 1 ? "" : "s"} signed out to you`, cls: "low", go: () => { S.toolFilter = "mine"; go("tools"); } });
    const myTruck = S.trucks.find((t) => t.assignedUid === S.user.uid);
    const st = myTruck && truckServiceState(myTruck);
    if (st && (st.state === "overdue" || st.state === "due")) a.push({ text: `${myTruck.name} needs service`, cls: "out", go: () => { S.mtTab = "maint"; S.fleetTruck = null; go("mytruck"); } });
  }
  if (cartCount()) a.push({ text: `${cartCount()} item${cartCount() === 1 ? "" : "s"} waiting in your checkout`, cls: "acc", go: () => go("cart") });
  return a;
}
function renderHome(view) {
  if (isSub()) return renderSubHome(view);
  if (isLab()) return renderLabHome(view);
  $("viewTitle").textContent = "ProCore Toolkit";
  view.replaceChildren();
  const hr = new Date().getHours();
  const hello = hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening";
  const crew = S.crews.find((c) => c.id === S.me.crewId);
  view.append(h("section", { class: "home-hello" },
    h("div", {}, el("div", "hh-greet", `${hello},`), el("div", "hh-name", (S.me.name || "").split(" ")[0] || S.me.name)),
    h("div", { class: "hh-meta" }, el("span", "hh-title", [ROLE_LABEL[S.me.role], crew ? crew.name : ""].filter(Boolean).join(" · ")),
      el("span", "t2", new Date().toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric" })))));
  const nb = noticesBlock(); if (nb) view.append(nb);
  const att = attentionItems();
  if (att.length) view.append(el("div", "section-title", "Needs attention"),
    h("div", { class: "attn" }, ...att.map((x) => h("button", { class: "attn-item " + x.cls, type: "button", onclick: x.go }, el("span", "dot"), el("span", null, x.text), el("span", "chev", "›")))));
  view.append(el("div", "section-title", "Sections"));
  const list = h("div", { class: "section-list" });
  for (const sct of toolkitSections()) list.append(h("button", { class: "section-row", type: "button", onclick: sct.go },
    h("span", { class: "sr-icon ic-" + sct.key }, homeIcon(sct.key)),
    h("span", { class: "sr-text" }, el("span", "sr-name", sct.name), el("span", "sr-desc", sct.desc)),
    sct.tag ? el("span", "tag " + sct.tag[0], sct.tag[1]) : el("span", "sr-go", "Open ›")));
  for (const sct of COMING_SOON) list.append(h("div", { class: "section-row disabled", "aria-disabled": "true" },
    h("span", { class: "sr-icon" }, homeIcon(sct.key)),
    h("span", { class: "sr-text" }, el("span", "sr-name", sct.name), el("span", "sr-desc", sct.desc)),
    el("span", "tag acc", "Coming soon")));
  view.append(list);
}

/* ================================================================
   Subcontractors: their own simple app (Jobs, Invoices) and the office side.
   ================================================================ */
const SJ_STATUS = { assigned: ["acc", "New"], started: ["low", "In progress"], done: ["ok", "Done"], cancelled: ["", "Cancelled"] };
const SI_STATUS = { submitted: ["low", "Submitted"], approved: ["acc", "Approved"], paid: ["ok", "Paid"], rejected: ["out", "Sent back"] };
const SUB_HST = 13;
const sjOpen = (j) => j.status === "assigned" || j.status === "started";
const sjLabel = (j) => [j.title || "Job", j.jobNumber ? "#" + j.jobNumber : ""].filter(Boolean).join(" · ");
const sjWhere = (j) => [j.customer, j.address].filter(Boolean).join(" · ");
const sjDates = (j) => [j.startDate ? "Starts " + fmtDay(j.startDate) : "", j.dueDate ? "Due " + fmtDay(j.dueDate) : ""].filter(Boolean).join(" · ");
const siTotals = (lines, taxRate) => { const sub = Math.round(lines.reduce((n, l) => n + num(l.q) * num(l.r), 0) * 100) / 100; const tax = Math.round(sub * num(taxRate)) / 100; return { subtotal: sub, tax, total: Math.round((sub + tax) * 100) / 100 }; };
const subUsers = () => S.users.filter((u) => u.role === "sub");

function startSubData() {
  const docs = (snap) => snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
  const q = (c) => isSub() ? fb.query(col(c), fb.where("subUid", "==", S.user.uid)) : col(c);
  listen(q("subJobs"), (s) => { S.subJobs = docs(s).sort((a, b) => (a.startDate || "9").localeCompare(b.startDate || "9") || num(b.createdAt) - num(a.createdAt)); S.subJobsLoaded = true; render(); });
  listen(q("subInvoices"), (s) => { S.subInv = docs(s).sort((a, b) => num(b.createdAt) - num(a.createdAt)); S.subInvLoaded = true; render(); });
}

// ---- The labourer's Home: their own records only.
function renderLabHome(view) {
  $("viewTitle").textContent = "ProCore Toolkit";
  view.replaceChildren();
  const hr = new Date().getHours(), crew = S.crews.find((c) => c.id === S.me.crewId);
  view.append(h("section", { class: "home-hello" },
    h("div", {}, el("div", "hh-greet", `${hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening"},`), el("div", "hh-name", (S.me.name || "").split(" ")[0] || S.me.name)),
    h("div", { class: "hh-meta" }, el("span", "hh-title", ROLE_LABEL.labourer + (crew ? " · " + crew.name : "")), el("span", "t2", new Date().toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric" })))));
  const v = vacation(S.user.uid), lvl = wuCurrent(S.user.uid), d = dmgStats(S.user.uid);
  view.append(h("div", { class: "me-tiles lab-tiles" },
    h("button", { class: "me-tile", type: "button", onclick: openTimeOff }, el("b", null, "Book time off"), el("span", "t2", `${v.left} of ${VAC_PER_YEAR} days left${v.pending ? ` · ${v.pending} pending` : ""}`)),
    h("button", { class: "me-tile", type: "button", onclick: openWriteUps }, el("b", null, "Write-ups"), wuBadge(lvl)),
    h("button", { class: "me-tile", type: "button", onclick: openMyPPE }, el("b", null, "My PPE"), el("span", "t2", "What you've been issued")),
    h("button", { class: "me-tile", type: "button", onclick: openMyDamage }, el("b", null, "Damage & warranty"), el("span", "t2", d.n ? `${d.n} on record` : "Nothing on record")),
    h("button", { class: "me-tile", type: "button", onclick: () => $("meBtn").onclick() }, el("b", null, "My account"), el("span", "t2", "Photo, password, sign out"))));
}
// ---- The subcontractor's Home: two sections, like the Toolkit Home.
function subSections() {
  const open = S.subJobs.filter(sjOpen), nw = open.filter((j) => j.status === "assigned").length;
  const waiting = S.subInv.filter((i) => i.status === "submitted" || i.status === "approved").length, back = S.subInv.filter((i) => i.status === "rejected").length;
  const next = open.find((j) => j.startDate);
  return [
    { key: "subjobs", name: "Jobs", desc: !S.subJobsLoaded ? "Loading…" : open.length ? `${open.length} open job${open.length === 1 ? "" : "s"}${next ? ` · next: ${next.title || "job"} ${fmtDay(next.startDate)}` : ""}` : "No open jobs right now", go: () => go("subjobs"), tag: nw ? ["out", `${nw} new`] : null },
    { key: "subinv", name: "Invoices", desc: !S.subInvLoaded ? "Loading…" : S.subInv.length ? `${S.subInv.length} sent${waiting ? ` · ${waiting} waiting for payment` : ""}` : "Send an invoice for work you've done", go: () => go("subinv"), tag: back ? ["out", `${back} sent back`] : null },
  ];
}
function renderSubHome(view) {
  $("viewTitle").textContent = "ProCore Toolkit";
  view.replaceChildren();
  const hr = new Date().getHours();
  view.append(h("section", { class: "home-hello" },
    h("div", {}, el("div", "hh-greet", `${hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening"},`), el("div", "hh-name", (S.me.name || "").split(" ")[0] || S.me.name)),
    h("div", { class: "hh-meta" }, el("span", "hh-title", ROLE_LABEL.sub), el("span", "t2", new Date().toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric" })))));
  const nw = S.subJobs.filter((j) => j.status === "assigned"), back = S.subInv.filter((i) => i.status === "rejected");
  const soon = S.subJobs.filter((j) => sjOpen(j) && j.arriveAt && !sjCheckedToday(j) && j.arriveAt - Date.now() < 3 * 3600e3 && Date.now() - j.arriveAt < 12 * 3600e3);
  const noTime = S.subJobs.filter((j) => sjOpen(j) && !j.arriveAt);
  const att = [...soon.map((j) => ({ cls: "out", text: sjLate(j) ? `You haven't checked in at ${sjLabel(j)}` : `Check in at ${sjLabel(j)} · ${fmtArrive(j.arriveAt)}`, go: () => openSubJob(j) })),
    ...nw.filter((j) => !soon.includes(j)).map((j) => ({ cls: "out", text: `New job: ${sjLabel(j)}`, go: () => openSubJob(j) })),
    ...noTime.filter((j) => j.status !== "assigned").map((j) => ({ cls: "low", text: `Tell the office when you'll be at ${sjLabel(j)}`, go: () => openSubJob(j) })), ...back.map((i) => ({ cls: "out", text: `Invoice ${i.number} was sent back`, go: () => openSubInvoice(i) }))];
  if (att.length) view.append(el("div", "section-title", "Needs attention"),
    h("div", { class: "attn" }, ...att.map((x) => h("button", { class: "attn-item " + x.cls, type: "button", onclick: x.go }, el("span", "dot"), el("span", null, x.text), el("span", "chev", "›")))));
  view.append(el("div", "section-title", "Sections"), h("div", { class: "section-list" }, ...subSections().map((sct) => h("button", { class: "section-row", type: "button", onclick: sct.go },
    h("span", { class: "sr-icon ic-" + sct.key }, homeIcon(sct.key)),
    h("span", { class: "sr-text" }, el("span", "sr-name", sct.name), el("span", "sr-desc", sct.desc)),
    sct.tag ? el("span", "tag " + sct.tag[0], sct.tag[1]) : el("span", "sr-go", "Open ›")))));
}

// ---- Jobs (the subcontractor's list)
function sjRow(j, onclick, showSub) {
  const st = sjLate(j) ? ["out", "Not checked in"] : SJ_STATUS[j.status] || ["", j.status], sc = sjScope(j);
  const when = sjOpen(j) && j.arriveAt ? (sjCheckedToday(j) ? `Checked in ${fmtClock(sjLastIn(j).at)}` : `Arriving ${fmtArrive(j.arriveAt)}`) : sjDates(j);
  return h("button", { class: "row cl-hrow sj-row", type: "button", onclick },
    h("span", { class: "sds-row-main" }, el("b", null, sjLabel(j) + (showSub ? " · " + (j.subName || "") : "")),
      el("small", null, [sjWhere(j), when, sc.n ? `${sc.d}/${sc.n} done` : ""].filter(Boolean).join(" · ") || "No details yet")),
    el("span", "tag " + st[0], st[1]), el("span", "chev", "›"));
}
function renderSubJobs(view) {
  $("viewTitle").textContent = "Jobs";
  view.replaceChildren();
  const f = S.sjFilter || "open";
  const sets = { open: S.subJobs.filter(sjOpen), done: S.subJobs.filter((j) => j.status === "done"), all: S.subJobs };
  view.append(h("div", { class: "chips" }, ...[["open", "Open"], ["done", "Done"], ["all", "All"]].map(([k, l]) =>
    h("button", { class: "chip", type: "button", "aria-pressed": String(f === k), onclick: () => { S.sjFilter = k; render(); } }, l, el("span", "n", String(sets[k].length))))));
  if (!S.subJobsLoaded) { view.append(h("p", { class: "status", text: "Loading your jobs…" })); return; }
  const list = sets[f];
  if (!list.length) { view.append(h("div", { class: "empty" }, h("h2", { text: f === "open" ? "No open jobs" : "Nothing here yet" }), h("p", { text: "When the ProCore office gives you a job, it shows up here." }))); return; }
  view.append(h("div", { class: "rows sj-list" }, ...list.map((j) => sjRow(j, () => openSubJob(j)))));
}
// ---- One job, as its own page: arrival + check-in, scope checklist, photos, details.
const SJ_LATE_MIN = 10;
const fmtClock = (ms) => new Date(ms).toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" });
const fmtArrive = (ms) => new Date(ms).toLocaleString("en-CA", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const sjLastIn = (j) => (j.checkIns || []).slice(-1)[0];
const sjInSince = (j, t) => (j.checkIns || []).some((c) => c.at >= t);
// Late: the arrival time was more than 10 minutes ago and nobody has checked in for that visit.
const sjLate = (j, now) => sjOpen(j) && !!j.arriveAt && (now || Date.now()) > j.arriveAt + SJ_LATE_MIN * 60e3 && !sjInSince(j, j.arriveAt - 12 * 3600e3);
const sjCheckedToday = (j) => { const c = sjLastIn(j); return !!c && dayKey(new Date(c.at)) === dayKey(); };
const sjScope = (j) => { const it = j.scopeItems || []; return { n: it.length, d: it.filter((x) => x.done).length }; };
function openSubJob(j) { S.sjId = j.id; go("subjob"); }
let sjPhotoUnsub = null;
function stopSjPhotos() { if (sjPhotoUnsub) sjPhotoUnsub(); sjPhotoUnsub = null; S.sjPhotosFor = null; S.sjPhotos = []; S.sjPhotosLoaded = false; }
function watchSjPhotos(id) {
  if (S.sjPhotosFor === id) return;
  stopSjPhotos(); S.sjPhotosFor = id;
  sjPhotoUnsub = fb.onSnapshot(fb.query(fb.collection(db, "subJobs", id, "photos"), fb.orderBy("at", "asc")), (s) => {
    S.sjPhotos = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); S.sjPhotosLoaded = true; if (S.view === "subjob") render();
  }, (e) => { console.warn(e); S.sjPhotosLoaded = true; });
}
async function sjCheckIn(j, btn) {
  if (btn) { btn.disabled = true; btn.textContent = "Checking in…"; }
  const pos = await new Promise((res) => { if (!navigator.geolocation) return res(null); navigator.geolocation.getCurrentPosition((p) => res(p), () => res(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }); });
  const c = { at: Date.now(), by: S.me.name };
  if (pos) { c.lat = Math.round(pos.coords.latitude * 1e5) / 1e5; c.lng = Math.round(pos.coords.longitude * 1e5) / 1e5; c.acc = Math.round(pos.coords.accuracy || 0); }
  if (j.arriveAt && c.at > j.arriveAt + SJ_LATE_MIN * 60e3 && j.arriveAt > c.at - 12 * 3600e3) c.lateMin = Math.round((c.at - j.arriveAt) / 60e3);
  try {
    await fb.updateDoc(ref("subJobs", j.id), Object.assign({ checkIns: (j.checkIns || []).concat([c]), updatedAt: Date.now() }, j.status === "assigned" ? { status: "started", startedAt: c.at } : {}));
    toast(`Checked in at ${fmtClock(c.at)}`);
  } catch (e) { toast(errText(e)); if (btn) { btn.disabled = false; btn.textContent = "Check in"; } }
}
function openArrival(j) {
  const cur = j.arriveAt ? new Date(j.arriveAt) : null;
  const d = inp("date", cur ? dayKey(cur) : (j.startDate && j.startDate >= dayKey() ? j.startDate : dayKey()));
  const t = inp("time", cur ? `${String(cur.getHours()).padStart(2, "0")}:${String(cur.getMinutes()).padStart(2, "0")}` : "07:00");
  const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: "When will you be there?" }),
    h("p", { class: "note", text: `The office is told if nobody checks in ${SJ_LATE_MIN} minutes after this time.` }),
    h("div", { class: "fields" }, h("label", {}, "Day", d), h("label", {}, "Time", t)), err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
      if (!d.value || !t.value) { err.textContent = "Pick the day and the time."; err.hidden = false; return; }
      const at = new Date(`${d.value}T${t.value}`).getTime();
      try { await fb.updateDoc(ref("subJobs", j.id), { arriveAt: at, arriveSetBy: S.me.name, arriveSetAt: Date.now(), updatedAt: Date.now() }); closeSheet(); toast(`Arrival set: ${fmtArrive(at)}`); }
      catch (e) { err.textContent = errText(e); err.hidden = false; }
    } }, "Save"))]);
}
async function sjAddPhotos(j, files) {
  let n = 0;
  for (const f of files) {
    try { const photo = await shrinkImage(f, 1600); await fb.setDoc(fb.doc(fb.collection(db, "subJobs", j.id, "photos")), { photo, at: Date.now(), uid: S.user.uid, by: S.me.name }); n++; }
    catch (e) { toast(errText(e)); }
  }
  if (n) toast(`${n} photo${n === 1 ? "" : "s"} posted`);
}
function renderSubJob(view) {
  const office = !isSub();
  view.replaceChildren();
  view.append(h("button", { class: "linkish ft-back", type: "button", onclick: () => { S.sjId = null; if (office) { S.atTab = "subjobs"; go("admintools"); } else go("subjobs"); } }, office ? "‹ Subcontractor jobs" : "‹ Jobs"));
  const j = S.subJobs.find((x) => x.id === S.sjId);
  if (!j) { $("viewTitle").textContent = "Job"; view.append(h("div", { class: "empty" }, h("h2", { text: S.subJobsLoaded ? "This job isn't here any more" : "Loading…" }))); return; }
  $("viewTitle").textContent = j.title || "Job";
  watchSjPhotos(j.id);
  const st = SJ_STATUS[j.status] || ["", j.status], open = sjOpen(j), late = sjLate(j), last = sjLastIn(j), sc = sjScope(j);
  // Header: what, where, status
  view.append(h("section", { class: "sj-head" },
    h("div", { class: "sj-head-top" }, h("div", {}, el("div", "sj-title", sjLabel(j)), office ? el("div", "t2", j.subName || "") : null),
      h("div", { class: "sj-tags" }, late ? el("span", "tag out", "Not checked in") : null, el("span", "tag " + st[0], st[1]))),
    j.customer ? el("div", "sj-cust", j.customer) : null,
    j.address ? h("a", { class: "sj-addr", href: mapsUrl(j.address), target: "_blank", rel: "noopener" }, j.address + " ↗") : null));
  // Arrival + check-in
  const arr = h("section", { class: "sj-card sj-arrive" + (late ? " late" : "") });
  arr.append(h("div", { class: "sj-arr-row" }, h("div", {}, el("small", null, office ? "Arriving" : "You'll be there"), el("b", null, j.arriveAt ? fmtArrive(j.arriveAt) : "Not set yet")),
    open ? h("button", { class: "secondary", type: "button", onclick: () => openArrival(j) }, j.arriveAt ? "Change" : "Set time") : null));
  if (late) arr.append(h("p", { class: "sj-late", text: office ? `No check-in. ${Math.round((Date.now() - j.arriveAt) / 60e3)} minutes past the arrival time.` : "You haven't checked in yet. The office has been told." }));
  if (!office && open) {
    if (sjCheckedToday(j)) arr.append(h("div", { class: "sj-in-ok" }, el("span", "sj-in-ic", "✓"), el("b", null, `Checked in today at ${fmtClock(last.at)}`),
      h("button", { class: "linkish", type: "button", onclick: (e) => sjCheckIn(j, e.currentTarget) }, "Check in again")));
    else { const b = h("button", { class: "primary sj-checkin", type: "button", onclick: (e) => sjCheckIn(j, e.currentTarget) }, "Check in"); arr.append(b, h("p", { class: "note", text: "Tap when you arrive on site. Your location is saved with the check-in if your phone allows it." })); }
  }
  const ins = (j.checkIns || []).slice().reverse();
  if (ins.length && (office || ins.length > 1)) arr.append(el("div", "section-title", "Check-ins"), h("div", { class: "sj-ins" }, ...ins.slice(0, office ? 20 : 5).map((c) =>
    h("div", { class: "sj-in" }, el("span", null, new Date(c.at).toLocaleString("en-CA", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })),
      c.lateMin ? el("span", "tag low", `${c.lateMin} min late`) : el("span", "tag ok", "On time"),
      c.lat != null ? h("a", { href: `https://www.google.com/maps/search/?api=1&query=${c.lat},${c.lng}`, target: "_blank", rel: "noopener" }, "Location ↗") : el("span", "t2", "No location")))));
  view.append(arr);
  // Scope of work
  const items = (j.scopeItems || []).map((x) => Object.assign({}, x));
  const scope = h("section", { class: "sj-card" }, h("div", { class: "sj-sec-h" }, el("h3", null, "Scope of work"), sc.n ? el("span", "tag " + (sc.d === sc.n ? "ok" : "acc"), `${sc.d} of ${sc.n} done`) : null));
  if (sc.n) {
    scope.append(h("div", { class: "sj-prog" }, h("span", { style: `width:${Math.round(sc.d / sc.n * 100)}%` })));
    const canTick = !office && open;
    scope.append(h("div", { class: "sj-scope-list" }, ...items.map((it, k) => h("label", { class: "sj-item" + (it.done ? " done" : "") },
      h("input", { type: "checkbox", checked: !!it.done, disabled: canTick ? null : "", onchange: async (e) => {
        items[k] = Object.assign({}, it, { done: e.target.checked, doneAt: e.target.checked ? Date.now() : null, doneBy: e.target.checked ? S.me.name : null });
        try { await fb.updateDoc(ref("subJobs", j.id), { scopeItems: items, updatedAt: Date.now() }); } catch (x) { toast(errText(x)); e.target.checked = !e.target.checked; }
      } }), h("span", {}, el("span", "sj-item-t", it.t), it.done && it.doneAt ? el("small", null, `Done ${new Date(it.doneAt).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`) : null)))));
  } else if (!j.scope) scope.append(h("p", { class: "note", text: office ? "No scope yet. Edit the job to add a checklist." : "The office hasn't added a scope of work yet." }));
  if (j.scope) scope.append(h("p", { class: "sj-scope", text: j.scope }));
  view.append(scope);
  // Photos
  const file = h("input", { type: "file", accept: "image/*", multiple: "", hidden: "" });
  file.addEventListener("change", () => { const fs = [...file.files]; file.value = ""; if (fs.length) sjAddPhotos(j, fs); });
  const ph = S.sjPhotosFor === j.id ? S.sjPhotos : [];
  view.append(h("section", { class: "sj-card" }, h("div", { class: "sj-sec-h" }, el("h3", null, `Photos${ph.length ? ` (${ph.length})` : ""}`),
      !office && j.status !== "cancelled" ? h("button", { class: "primary", type: "button", onclick: () => file.click() }, "+ Add photos") : null), file,
    ph.length ? h("div", { class: "sj-photos" }, ...ph.map((p, k) => h("div", { class: "sj-ph" },
      h("button", { type: "button", class: "sj-ph-img", onclick: () => openPhotoViewer(ph.map((x) => x.photo), k) }, h("img", { src: p.photo, alt: "", loading: "lazy" })),
      el("small", null, `${p.by || ""} · ${new Date(p.at).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`),
      (p.uid === S.user.uid || office) ? h("button", { type: "button", class: "co-x", "aria-label": "Delete photo", onclick: async () => { if (!confirm("Delete this photo?")) return; await fb.deleteDoc(fb.doc(db, "subJobs", j.id, "photos", p.id)).catch((e) => toast(errText(e))); } }, "×") : null)))
      : h("p", { class: "note", text: !S.sjPhotosLoaded ? "Loading photos…" : office ? "No photos yet." : "Post photos as you work: before, during and after." })));
  // Details
  const kv = (k, v) => v ? [h("dt", { text: k }), h("dd", {}, v)] : [];
  view.append(h("section", { class: "sj-card" }, el("h3", null, "Details"), h("dl", { class: "kv" }, ...kv("Job number", j.jobNumber), ...kv("Type of job", j.type),
    ...kv("Start", j.startDate ? fmtDay(j.startDate, { weekday: "long", month: "long", day: "numeric" }) : ""), ...kv("Due", j.dueDate ? fmtDay(j.dueDate, { weekday: "long", month: "long", day: "numeric" }) : ""),
    ...kv("Agreed price", j.amount != null && j.amount !== "" ? money(j.amount) + " + HST" : ""),
    ...kv("Contact", j.contactName || j.contactPhone ? h("span", {}, j.contactName || "", j.contactPhone ? h("a", { href: "tel:" + j.contactPhone.replace(/[^\d+]/g, ""), style: "margin-left:6px" }, j.contactPhone) : null) : ""),
    ...kv("Started", j.startedAt ? fmtWhen(j.startedAt) : ""), ...kv("Finished", j.doneAt ? fmtWhen(j.doneAt) : ""))));
  // Note
  if (office) { if (j.subNote) view.append(h("section", { class: "sj-card" }, el("h3", null, "Note from " + (j.subName || "the subcontractor")), h("p", { class: "sj-scope", text: j.subNote }))); }
  else {
    const note = h("textarea", { class: "sub-ta", rows: "3", maxlength: "1000", placeholder: "Anything the office should know", oninput: () => { S.sjDraft = { id: j.id, v: note.value }; } }); note.value = S.sjDraft && S.sjDraft.id === j.id ? S.sjDraft.v : j.subNote || "";
    view.append(h("section", { class: "sj-card" }, el("h3", null, "Note to the office"), note, h("div", { class: "btn-row" }, h("button", { class: "secondary", type: "button", onclick: async () => {
      try { await fb.updateDoc(ref("subJobs", j.id), { subNote: note.value.trim(), updatedAt: Date.now() }); S.sjDraft = null; toast("Note saved"); } catch (e) { toast(errText(e)); } } }, "Save note"))));
  }
  const invs = S.subInv.filter((i) => i.jobId === j.id);
  if (invs.length) view.append(el("div", "section-title", "Invoices for this job"), h("div", { class: "rows" }, ...invs.map((i) => siRow(i, () => openSubInvoice(i, office)))));
  // Actions
  view.append(h("div", { class: "btn-row sj-actions" },
    office ? h("button", { class: "primary", type: "button", onclick: () => openSubJobForm(j) }, "Edit job") : null,
    !office && j.status === "started" ? h("button", { class: "primary", type: "button", onclick: async () => {
      const left = sc.n - sc.d; if (!confirm(left ? `${left} scope item${left === 1 ? " isn't" : "s aren't"} ticked off. Mark the job done anyway?` : "Mark this job as done?")) return;
      try { await fb.updateDoc(ref("subJobs", j.id), { status: "done", doneAt: Date.now(), updatedAt: Date.now() }); toast("Marked as done"); } catch (e) { toast(errText(e)); } } }, "Mark job done") : null,
    !office && j.status !== "cancelled" ? h("button", { class: j.status === "done" ? "primary" : "secondary", type: "button", onclick: () => openSubInvoiceForm(null, j) }, "Create invoice") : null));
}

// ---- Invoices (the subcontractor's list and form)
function siRow(i, onclick, showSub) {
  const st = SI_STATUS[i.status] || ["", i.status];
  return h("button", { class: "row cl-hrow", type: "button", onclick },
    h("span", { class: "sds-row-main" }, el("b", null, `Invoice ${i.number || ""}${showSub ? " · " + (i.subName || "") : ""}`),
      el("small", null, [i.jobLabel || "No job", i.date ? fmtDay(i.date) : "", money(i.total)].filter(Boolean).join(" · "))),
    el("span", "tag " + st[0], st[1]), el("span", "chev", "›"));
}
function renderSubInvoices(view) {
  $("viewTitle").textContent = "Invoices";
  view.replaceChildren();
  view.append(h("div", { class: "emp-tools" }, h("div", { class: "cl-big" }, `${S.subInv.length} invoice${S.subInv.length === 1 ? "" : "s"}`),
    h("button", { class: "primary", type: "button", onclick: () => openSubInvoiceForm(null, null) }, "+ New invoice")));
  if (!S.subInvLoaded) { view.append(h("p", { class: "status", text: "Loading your invoices…" })); return; }
  const owed = S.subInv.filter((i) => i.status === "submitted" || i.status === "approved").reduce((n, i) => n + num(i.total), 0);
  const paid = S.subInv.filter((i) => i.status === "paid").reduce((n, i) => n + num(i.total), 0);
  if (S.subInv.length) view.append(h("div", { class: "si-sum" }, h("div", {}, el("small", null, "Waiting for payment"), el("b", null, money(owed))), h("div", {}, el("small", null, "Paid"), el("b", null, money(paid)))));
  if (!S.subInv.length) { view.append(h("div", { class: "empty" }, h("h2", { text: "No invoices yet" }), h("p", { text: "Tap + New invoice when you've done work. You can also start one from a job." }))); return; }
  view.append(h("div", { class: "rows" }, ...S.subInv.map((i) => siRow(i, () => openSubInvoice(i)))));
}
function siTable(i) {
  return h("table", { class: "si-table" }, h("thead", {}, h("tr", {}, h("th", { text: "Description" }), h("th", { text: "Qty" }), h("th", { text: "Rate" }), h("th", { text: "Amount" }))),
    h("tbody", {}, ...(i.lines || []).map((l) => h("tr", {}, h("td", { text: l.d }), h("td", { text: fmtQty(num(l.q)) }), h("td", { text: money(l.r) }), h("td", { text: money(num(l.q) * num(l.r)) })))),
    h("tfoot", {}, h("tr", {}, h("td", { colspan: "3", text: "Subtotal" }), h("td", { text: money(i.subtotal) })),
      i.tax ? h("tr", {}, h("td", { colspan: "3", text: `HST ${i.taxRate}%` }), h("td", { text: money(i.tax) })) : null,
      h("tr", { class: "si-total" }, h("td", { colspan: "3", text: "Total" }), h("td", { text: money(i.total) }))));
}
function openSubInvoice(i0, office) {
  const i = (office ? S.subInv : S.subInv).find((x) => x.id === i0.id) || i0;
  const st = SI_STATUS[i.status] || ["", i.status];
  const kv = (k, v) => v ? [h("dt", { text: k }), h("dd", {}, v)] : [];
  const reason = h("textarea", { class: "sub-ta", rows: "2", maxlength: "500", placeholder: "Why it's being sent back (the subcontractor sees this)" });
  const act = async (data, msg) => { try { await fb.updateDoc(ref("subInvoices", i.id), Object.assign({ updatedAt: Date.now() }, data)); toast(msg); closeSheet(); } catch (e) { toast(errText(e)); } };
  openSheet([h("h2", { text: `Invoice ${i.number}` }), h("div", {}, el("span", "tag " + st[0], st[1])),
    h("dl", { class: "kv" }, ...kv("From", office ? i.subName : ""), ...kv("Job", i.jobLabel || "Not for a specific job"), ...kv("Invoice date", i.date ? fmtDay(i.date, { month: "long", day: "numeric", year: "numeric" }) : ""),
      ...kv("Sent", fmtWhen(i.createdAt)), ...kv("Approved", i.approvedAt ? fmtWhen(i.approvedAt) : ""), ...kv("Paid", i.paidAt ? fmtWhen(i.paidAt) : ""), ...kv("Sent back because", i.status === "rejected" ? i.reason || "No reason given" : "")),
    siTable(i),
    i.notes ? h("p", { class: "note", text: i.notes }) : null,
    i.photo ? h("button", { class: "si-photo", type: "button", onclick: () => openPhotoViewer([i.photo], 0) }, h("img", { src: i.photo, alt: "Attached invoice" }), el("span", "t2", "Attached copy · tap to enlarge")) : null,
    office && i.status === "submitted" ? h("div", {}, el("div", "section-title", "Send back"), reason) : null,
    h("div", { class: "actions" },
      !office && (i.status === "submitted" || i.status === "rejected") ? h("button", { class: "primary", type: "button", onclick: () => { closeSheet(); openSubInvoiceForm(i, null); } }, i.status === "rejected" ? "Fix and resend" : "Edit") : null,
      office && i.status === "submitted" ? h("button", { class: "danger", type: "button", onclick: () => { if (!reason.value.trim()) { reason.focus(); toast("Say why it's being sent back"); return; } act({ status: "rejected", reason: reason.value.trim(), decidedAt: Date.now(), decidedBy: S.me.name }, "Sent back"); } }, "Send back") : null,
      office && i.status === "submitted" ? h("button", { class: "primary", type: "button", onclick: () => act({ status: "approved", approvedAt: Date.now(), decidedAt: Date.now(), decidedBy: S.me.name }, "Approved") }, "Approve") : null,
      office && i.status === "approved" ? h("button", { class: "primary", type: "button", onclick: () => act({ status: "paid", paidAt: Date.now() }, "Marked paid") }, "Mark paid") : null,
      h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Close"))]);
}
function openSubInvoiceForm(i, job) {
  const jobs = S.subJobs.filter((j) => j.status !== "cancelled" || (i && i.jobId === j.id));
  const number = inp("text", i ? i.number : "", { maxlength: "40", placeholder: "Your invoice number" });
  const date = inp("date", i ? i.date : dayKey());
  const jobSel = h("select", {}, h("option", { value: "" }, "Not for a specific job"), ...jobs.map((j) => h("option", { value: j.id, selected: (i ? i.jobId : job && job.id) === j.id }, sjLabel(j) + (j.customer ? " · " + j.customer : ""))));
  const lines = (i ? i.lines : [{ d: job ? job.title || "" : "", q: 1, r: job && job.amount ? job.amount : "" }]).map((l) => Object.assign({}, l));
  const hst = h("input", { type: "checkbox" }); hst.checked = i ? num(i.taxRate) > 0 : true;
  const notes = h("textarea", { class: "sub-ta", rows: "2", maxlength: "1000", placeholder: "Notes (optional)" }); notes.value = i ? i.notes || "" : "";
  let photo = i ? i.photo || null : null;
  const box = h("div", { class: "si-lines" }), tot = h("div", { class: "si-tot" }), phBox = h("div", { class: "co-photos edit si-ph" });
  const file = h("input", { type: "file", accept: "image/*", hidden: "" });
  const drawTot = () => { const t = siTotals(lines, hst.checked ? SUB_HST : 0); tot.replaceChildren(h("div", {}, el("span", null, "Subtotal"), el("b", null, money(t.subtotal))), hst.checked ? h("div", {}, el("span", null, `HST ${SUB_HST}%`), el("b", null, money(t.tax))) : null, h("div", { class: "si-total" }, el("span", null, "Total"), el("b", null, money(t.total)))); };
  const drawLines = () => { box.replaceChildren(...lines.map((l, k) => {
      const d = inp("text", l.d, { maxlength: "200", placeholder: "Work done or material", "aria-label": "Description" }); d.addEventListener("input", () => { l.d = d.value; });
      const q = inp("number", l.q, { inputmode: "decimal", min: "0", step: "any", "aria-label": "Quantity" }); q.addEventListener("input", () => { l.q = q.value; drawTot(); });
      const r = inp("number", l.r, { inputmode: "decimal", min: "0", step: "0.01", placeholder: "$", "aria-label": "Rate" }); r.addEventListener("input", () => { l.r = r.value; drawTot(); });
      return h("div", { class: "si-line" }, d, h("label", {}, el("small", null, "Qty"), q), h("label", {}, el("small", null, "Rate $"), r),
        lines.length > 1 ? h("button", { type: "button", class: "icon-btn si-x", "aria-label": "Remove line", onclick: () => { lines.splice(k, 1); drawLines(); } }, "×") : el("span", "si-x"));
    }), h("button", { type: "button", class: "linkish", onclick: () => { lines.push({ d: "", q: 1, r: "" }); drawLines(); box.querySelectorAll(".si-line input")[(lines.length - 1) * 3].focus(); } }, "+ Add a line")); drawTot(); };
  const drawPh = () => phBox.replaceChildren(photo ? h("div", { class: "co-ph" }, h("img", { src: photo, alt: "" }), h("button", { type: "button", class: "co-x", "aria-label": "Remove photo", onclick: () => { photo = null; drawPh(); } }, "×"))
    : h("button", { type: "button", class: "co-add", onclick: () => file.click() }, h("span", { text: "+" }), el("small", null, "Photo of your invoice")));
  file.addEventListener("change", async () => { const f = file.files[0]; file.value = ""; if (!f) return; try { photo = await shrinkImage(f, 1400); drawPh(); } catch (e) { toast("Couldn't read that picture"); } });
  hst.addEventListener("change", drawTot);
  const err = h("div", { class: "error", hidden: "" });
  drawLines(); drawPh();
  openSheet([h("h2", { text: i ? `Invoice ${i.number}` : "New invoice" }),
    i && i.status === "rejected" ? h("p", { class: "note", text: "Sent back: " + (i.reason || "") }) : null,
    h("div", { class: "fields" }, h("label", {}, "Invoice number", number), h("label", {}, "Invoice date", date), h("label", { class: "full" }, "Job", jobSel)),
    el("div", "section-title", "What you're charging for"), box,
    h("label", { class: "check-row" }, hst, " Add HST (13%)"), tot,
    el("div", "section-title", "Attach your invoice (optional)"), phBox, file, notes, err,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      err.hidden = true;
      const ls = lines.map((l) => ({ d: String(l.d || "").trim(), q: num(l.q), r: Math.round(num(l.r) * 100) / 100 })).filter((l) => l.d || l.r);
      if (!number.value.trim()) { err.textContent = "Enter your invoice number."; err.hidden = false; return; }
      if (!ls.length || ls.some((l) => !l.d || !(l.q > 0) || !(l.r >= 0))) { err.textContent = "Each line needs a description, a quantity and a rate."; err.hidden = false; return; }
      const t = siTotals(ls, hst.checked ? SUB_HST : 0);
      if (!(t.total > 0)) { err.textContent = "The total has to be more than $0."; err.hidden = false; return; }
      const j = S.subJobs.find((x) => x.id === jobSel.value);
      const data = { number: number.value.trim(), date: date.value || dayKey(), jobId: j ? j.id : "", jobLabel: j ? sjLabel(j) + (j.customer ? " · " + j.customer : "") : "", lines: ls, taxRate: hst.checked ? SUB_HST : 0, subtotal: t.subtotal, tax: t.tax, total: t.total,
        notes: notes.value.trim(), photo: photo || null, status: "submitted", updatedAt: Date.now() };
      ev.currentTarget.disabled = true;
      try {
        if (i) await fb.updateDoc(ref("subInvoices", i.id), Object.assign(data, { reason: "" }));
        else await fb.setDoc(newRef("subInvoices"), Object.assign(data, { subUid: S.user.uid, subName: S.me.name, createdAt: Date.now(), reason: "" }));
        closeSheet(); toast(i ? "Invoice resent" : "Invoice sent to the office"); if (S.view !== "subinv") go("subinv");
      } catch (e) { err.textContent = errText(e); err.hidden = false; ev.currentTarget.disabled = false; }
    } }, i ? "Send again" : "Send invoice"))]);
}
function openSubMe() {
  const err = h("div", { class: "error", hidden: true });
  const cur = h("input", { type: "password", autocomplete: "current-password" }), nw = h("input", { type: "password", autocomplete: "new-password" });
  const change = h("button", { class: "secondary", type: "button" }, "Change password");
  change.onclick = async () => {
    err.hidden = true; if (nw.value.length < 6) { err.textContent = "Use a new password with at least 6 characters."; err.hidden = false; return; }
    change.disabled = true;
    try { await fb.reauthenticateWithCredential(auth.currentUser, fb.EmailAuthProvider.credential(auth.currentUser.email, cur.value)); await fb.updatePassword(auth.currentUser, nw.value); closeSheet(); toast("Password changed"); }
    catch (e) { err.textContent = String(e.code || "").includes("credential") || String(e.code || "").includes("wrong-password") ? "Your current password isn't right." : errText(e); err.hidden = false; change.disabled = false; }
  };
  openSheet([h("h2", { text: S.me.name }),
    h("dl", { class: "kv" }, h("dt", { text: "Username" }), h("dd", { text: "@" + S.me.username }), h("dt", { text: "Role" }), h("dd", { text: ROLE_LABEL.sub })),
    el("div", "section-title", "Change password"),
    h("div", { class: "fields" }, h("label", { class: "full" }, "Current password", cur), h("label", { class: "full" }, "New password", nw)), err, h("div", { class: "actions" }, change),
    h("div", { class: "actions" }, h("button", { class: "danger confirm", type: "button", style: "flex:1", onclick: async () => { closeSheet(); await signOutClean(() => recordSession("signout")); } }, "Sign out")),
    installButton(),
    h("button", { class: "linkish", type: "button", onclick: () => openEulaView() }, "Read the End User License Agreement / Contrat de licence ›"),
    h("div", { class: "version-row" }, h("div", {}, el("div", "t1", `Version ${APP_VERSION}`), el("div", "t2", `Released ${APP_DATE}`)),
      h("button", { class: "secondary", type: "button", onclick: () => { closeSheet(); runUpdater(); } }, "Check for updates"))]);
}

// ---- Office side (Admin Tools › Subcontractors)
function adminSubJobs(box) {
  const subs = subUsers().filter((u) => u.active);
  box.append(h("p", { class: "note", text: "Give subcontractors jobs. They see only their own jobs here and in their app, and send their invoices against them." }));
  if (!subs.length) box.append(h("p", { class: "note", text: "No subcontractors yet. Add one in App accounts with the role Subcontractor." }));
  box.append(h("div", { class: "btn-row" }, h("button", { class: "primary", type: "button", disabled: subs.length ? null : "", onclick: () => openSubJobForm(null) }, "+ Assign a job")));
  const f = S.sjAdminFilter || "open", who = S.sjAdminSub || "";
  const base = S.subJobs.filter((j) => !who || j.subUid === who);
  const sets = { open: base.filter(sjOpen), done: base.filter((j) => j.status === "done"), all: base };
  const subSel = h("select", { "aria-label": "Subcontractor" }, h("option", { value: "" }, "All subcontractors"), ...subUsers().map((u) => h("option", { value: u.id, selected: who === u.id }, u.name)));
  subSel.addEventListener("change", () => { S.sjAdminSub = subSel.value; render(); });
  box.append(h("div", { class: "toolbar" }, subSel), h("div", { class: "chips" }, ...[["open", "Open"], ["done", "Done"], ["all", "All"]].map(([k, l]) =>
    h("button", { class: "chip", type: "button", "aria-pressed": String(f === k), onclick: () => { S.sjAdminFilter = k; render(); } }, l, el("span", "n", String(sets[k].length))))));
  const list = sets[f];
  box.append(list.length ? h("div", { class: "rows" }, ...list.map((j) => sjRow(j, () => openSubJob(j), true))) : h("p", { class: "note", text: S.subJobsLoaded ? "No jobs here." : "Loading…" }));
}
function openSubJobForm(j) {
  const subs = subUsers().filter((u) => u.active || (j && j.subUid === u.id));
  const sub = h("select", {}, h("option", { value: "" }, "Choose a subcontractor"), ...subs.map((u) => h("option", { value: u.id, selected: j && j.subUid === u.id }, u.name)));
  const fromList = h("select", {}, h("option", { value: "" }, "Fill in from the Job List…"), ...S.jobBook.filter((x) => (x.status || "open") === "open").map((x) => h("option", { value: x.id }, `${x.jobNumber} · ${x.customer || ""}`)));
  const title = inp("text", j ? j.title : "", { maxlength: "80", placeholder: "e.g. Excavation, Waterproofing, Concrete" });
  const jn = inp("text", j ? j.jobNumber : "", { maxlength: "40" }), cust = inp("text", j ? j.customer : "", { maxlength: "100" }), addr = inp("text", j ? j.address : "", { maxlength: "160" });
  const type = inp("text", j ? j.type : "", { maxlength: "60" });
  const start = inp("date", j ? j.startDate : ""), due = inp("date", j ? j.dueDate : "");
  const arrD = j && j.arriveAt ? new Date(j.arriveAt) : null;
  const arrive = inp("time", arrD ? `${String(arrD.getHours()).padStart(2, "0")}:${String(arrD.getMinutes()).padStart(2, "0")}` : "");
  const items = h("textarea", { rows: "5", maxlength: "4000", placeholder: "One step per line, e.g.\nExcavate north wall to footing\nInstall membrane\nBackfill and compact" }); items.value = j ? (j.scopeItems || []).map((x) => x.t).join("\n") : "";
  const amt = inp("number", j && j.amount != null ? j.amount : "", { inputmode: "decimal", min: "0", step: "0.01", placeholder: "Optional" });
  const cn = inp("text", j ? j.contactName : S.me.name, { maxlength: "80" }), cp = inp("tel", j ? j.contactPhone : "", { maxlength: "30" });
  const scope = h("textarea", { rows: "4", maxlength: "3000", placeholder: "What they're doing, materials, access, anything they need to know" }); scope.value = j ? j.scope || "" : "";
  const status = h("select", {}, ...Object.entries(SJ_STATUS).map(([k, [, l]]) => h("option", { value: k, selected: (j ? j.status : "assigned") === k }, l)));
  fromList.addEventListener("change", () => { const x = S.jobBook.find((y) => y.id === fromList.value); if (!x) return; jn.value = x.jobNumber || ""; cust.value = x.customer || ""; addr.value = x.address || ""; type.value = x.type || ""; });
  const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: j ? sjLabel(j) : "Assign a job" }),
    j && j.subNote ? h("p", { class: "note", text: "Note from " + (j.subName || "the subcontractor") + ": " + j.subNote }) : null,
    h("div", { class: "fields" }, h("label", { class: "full" }, "Subcontractor", sub), S.jobBook.length ? h("label", { class: "full" }, "Job List", fromList) : null,
      h("label", { class: "full" }, "What they're doing", title), h("label", {}, "Job number", jn), h("label", {}, "Type of job", type),
      h("label", { class: "full" }, "Customer", cust), h("label", { class: "full" }, "Address", addr),
      h("label", {}, "Start", start), h("label", {}, "Arrival time", arrive), h("label", {}, "Due", due), h("label", {}, "Agreed price (before HST)", amt), j ? h("label", {}, "Status", status) : null,
      h("label", {}, "Office contact", cn), h("label", {}, "Contact phone", cp), h("label", { class: "full" }, "Scope checklist (they tick these off)", items), h("label", { class: "full" }, "Other details", scope)), err,
    h("div", { class: "actions" },
      j ? h("button", { class: "danger", type: "button", onclick: async () => { if (!confirm("Delete this job? The subcontractor will no longer see it.")) return; await fb.deleteDoc(ref("subJobs", j.id)).catch((e) => toast(errText(e))); closeSheet(); toast("Deleted"); } }, "Delete") : null,
      h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
        const u = subs.find((x) => x.id === sub.value);
        if (!u) { err.textContent = "Choose the subcontractor."; err.hidden = false; return; }
        if (!title.value.trim()) { err.textContent = "Say what they're doing."; err.hidden = false; return; }
        const data = { subUid: u.id, subName: u.name, title: title.value.trim(), jobNumber: jn.value.trim(), customer: cust.value.trim(), address: addr.value.trim(), type: type.value.trim(),
          startDate: start.value || "", dueDate: due.value || "", amount: amt.value === "" ? null : Math.round(num(amt.value) * 100) / 100, contactName: cn.value.trim(), contactPhone: cp.value.trim(), scope: scope.value.trim(), updatedAt: Date.now() };
        if (j) data.status = status.value;
        const old = j ? j.scopeItems || [] : [];
        data.scopeItems = items.value.split("\n").map((t) => t.trim()).filter(Boolean).slice(0, 60).map((t) => { const o = old.find((x) => x.t === t); return o ? o : { t, done: false }; });
        if (start.value && arrive.value) { const at = new Date(`${start.value}T${arrive.value}`).getTime(); if (!j || at !== j.arriveAt) Object.assign(data, { arriveAt: at, arriveSetBy: S.me.name, arriveSetAt: Date.now() }); }
        else if (j && j.arriveAt && !arrive.value) data.arriveAt = null;
        try {
          if (j) await fb.updateDoc(ref("subJobs", j.id), data);
          else await fb.setDoc(newRef("subJobs"), Object.assign(data, { status: "assigned", subNote: "", createdAt: Date.now(), createdBy: S.me.name }));
          closeSheet(); toast(j ? "Saved" : `Sent to ${u.name}`);
        } catch (e) { err.textContent = errText(e); err.hidden = false; }
      } }, j ? "Save" : "Assign job"))]);
}
function adminSubInvoices(box) {
  const f = S.siAdminFilter || "submitted";
  const sets = { submitted: S.subInv.filter((i) => i.status === "submitted"), approved: S.subInv.filter((i) => i.status === "approved"), paid: S.subInv.filter((i) => i.status === "paid"), rejected: S.subInv.filter((i) => i.status === "rejected"), all: S.subInv };
  const owed = S.subInv.filter((i) => i.status === "approved").reduce((n, i) => n + num(i.total), 0);
  box.append(h("p", { class: "note", text: "Invoices subcontractors send from their app. Approve them, send them back with a reason, and mark them paid." }),
    h("div", { class: "si-sum" }, h("div", {}, el("small", null, "To review"), el("b", null, String(sets.submitted.length))), h("div", {}, el("small", null, "Approved, not paid"), el("b", null, money(owed)))),
    h("div", { class: "chips" }, ...[["submitted", "To review"], ["approved", "Approved"], ["paid", "Paid"], ["rejected", "Sent back"], ["all", "All"]].map(([k, l]) =>
      h("button", { class: "chip", type: "button", "aria-pressed": String(f === k), onclick: () => { S.siAdminFilter = k; render(); } }, l, el("span", "n", String(sets[k].length))))));
  const list = sets[f];
  box.append(list.length ? h("div", { class: "rows" }, ...list.map((i) => siRow(i, () => openSubInvoice(i, true), true))) : h("p", { class: "note", text: S.subInvLoaded ? "No invoices here." : "Loading…" }),
    S.subInv.length ? h("div", { class: "btn-row" }, h("button", { class: "secondary", type: "button", onclick: () => {
      const rows = [["Subcontractor", "Invoice", "Date", "Job", "Subtotal", "HST", "Total", "Status", "Sent", "Paid"]].concat(S.subInv.map((i) => [i.subName, i.number, i.date, i.jobLabel, i.subtotal, i.tax, i.total, (SI_STATUS[i.status] || [, i.status])[1], new Date(i.createdAt).toLocaleDateString("en-CA"), i.paidAt ? new Date(i.paidAt).toLocaleDateString("en-CA") : ""]));
      shareFile(`subcontractor-invoices-${dayKey()}.csv`, toCsv(rows), "text/csv");
    } }, "Download (CSV)")) : null);
}

/* ================================================================
   Account
   ================================================================ */

// ---- Profile photo: shown on the account button (top right) instead of initials.
function setMeAvatar() {
  const b = $("meBtn"); if (!b || !S.me) return;
  b.classList.toggle("has-photo", !!S.me.photo);
  if (S.me.photo) b.replaceChildren(h("img", { src: S.me.photo, alt: "" })); else b.textContent = initials(S.me.name);
  b.setAttribute("aria-label", "My account: " + (S.me.name || ""));
}
// Centre-crop a picture to a small square (keeps the account record tiny).
function squareImage(file, size) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => { const s = Math.min(img.naturalWidth, img.naturalHeight); const c = document.createElement("canvas"); c.width = c.height = size;
      c.getContext("2d").drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size); URL.revokeObjectURL(url); res(c.toDataURL("image/jpeg", 0.8)); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("bad image")); };
    img.src = url;
  });
}
function profilePhotoBox() {
  const file = h("input", { type: "file", accept: "image/*", hidden: "" });
  const pic = h("span", { class: "me-av" });
  const draw = () => { pic.replaceChildren(S.me.photo ? h("img", { src: S.me.photo, alt: "Your photo" }) : document.createTextNode(initials(S.me.name))); btn.textContent = S.me.photo ? "Change photo" : "Add a photo"; rm.hidden = !S.me.photo; };
  const save = (photo) => fb.updateDoc(ref("users", S.user.uid), { photo, photoAt: Date.now() }).then(() => { S.me.photo = photo; setMeAvatar(); draw(); toast(photo ? "Photo saved" : "Photo removed"); }).catch((e) => toast(errText(e)));
  file.addEventListener("change", async () => { const f = file.files && file.files[0]; file.value = ""; if (!f) return; try { await save(await squareImage(f, 256)); } catch (e) { toast("Couldn't read that photo."); } });
  const btn = h("button", { class: "secondary", type: "button", onclick: () => file.click() });
  const rm = h("button", { class: "linkish", type: "button", onclick: () => save(null) }, "Remove");
  draw();
  return h("div", { class: "me-photo" }, pic, h("div", { class: "me-photo-side" }, h("div", { class: "btn-row" }, btn, rm), el("span", "hint", "Shows on your account button, top right.")), file);
}
$("meBtn").onclick = () => {
  if (isSub()) return openSubMe();
  const err = h("div", { class: "error", hidden: true });
  const cur = h("input", { type: "password", autocomplete: "current-password" });
  const nw = h("input", { type: "password", autocomplete: "new-password" });
  const crew = S.crews.find((c) => c.id === S.me.crewId);
  const change = h("button", { class: "secondary", type: "button" }, "Change password");
  change.onclick = async () => {
    err.hidden = true;
    if (nw.value.length < 6) { err.textContent = "Use a new password with at least 6 characters."; err.hidden = false; return; }
    change.disabled = true;
    try {
      await fb.reauthenticateWithCredential(auth.currentUser, fb.EmailAuthProvider.credential(auth.currentUser.email, cur.value));
      await fb.updatePassword(auth.currentUser, nw.value);
      closeSheet(); toast("Password changed");
    } catch (e) { err.textContent = String(e.code || "").includes("credential") || String(e.code || "").includes("wrong-password") ? "Your current password isn't right." : errText(e); err.hidden = false; change.disabled = false; }
  };
  openSheet([h("h2", { text: S.me.name }), profilePhotoBox(),
    h("dl", { class: "kv" }, h("dt", { text: "Username" }), h("dd", { text: "@" + S.me.username }), h("dt", { text: "Role" }), h("dd", { text: ROLE_LABEL[S.me.role] }), crew ? h("dt", { text: "Crew" }) : null, crew ? h("dd", { text: crew.name }) : null),
    el("div", "section-title", "Time off & write-ups"),
    (() => { const v = vacation(S.user.uid); const pn = v.pending; const lvl = wuCurrent(S.user.uid);
      return h("div", { class: "me-tiles" },
        h("button", { class: "me-tile", type: "button", onclick: openTimeOff }, el("b", null, "Book time off"), el("span", "t2", `${v.left} of ${VAC_PER_YEAR} days left${pn ? ` · ${pn} pending` : ""}`)),
        h("button", { class: "me-tile", type: "button", onclick: openWriteUps }, el("b", null, "Write-ups"), wuBadge(lvl)),
        (() => { const d = dmgStats(S.user.uid); return h("button", { class: "me-tile", type: "button", onclick: openMyDamage }, el("b", null, "Damage & warranty"), el("span", "t2", d.n ? `${d.n} on record · ${money(d.cost, 0)}` : "Nothing on record")); })()); })(),
    el("div", "section-title", "Change password"),
    h("div", { class: "fields" }, h("label", { class: "full" }, "Current password", cur), h("label", { class: "full" }, "New password", nw)),
    err, h("div", { class: "actions" }, change),
    el("div", "section-title", "Safety"),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", style: "flex:1", onclick: openMyPPE }, "My PPE record")),
    h("div", { class: "actions" }, h("button", { class: "danger confirm", type: "button", style: "flex:1", onclick: async () => { [...pendingAdj.keys()].forEach(flushAdjust); closeSheet(); await signOutClean(() => recordSession("signout", { noLocation: true, wait: true })); } }, "Sign out")),
    el("div", "section-title", "Help"),
    installButton(),
    h("button", { class: "primary", type: "button", style: "width:100%", onclick: () => openHelp() }, "How to use ProCore Toolkit"),
    h("button", { class: "linkish", type: "button", onclick: () => openEulaView() }, "Read the End User License Agreement / Contrat de licence ›"),
    h("div", { class: "btn-row" },
      h("button", { class: "secondary", type: "button", onclick: () => { const scr = currentScreen(); closeSheet(); openReportProblem(scr); } }, "Report a problem"),
      h("button", { class: "secondary", type: "button", onclick: openMyReports }, "My reports")),
    el("div", "section-title", "App version"),
    h("div", { class: "version-row" }, h("div", {}, el("div", "t1", `Version ${APP_VERSION}`), el("div", "t2", `Released ${APP_DATE}`)),
      h("button", { class: "secondary", type: "button", onclick: () => { closeSheet(); runUpdater(); } }, "Check for updates")),
    h("button", { class: "linkish", type: "button", onclick: openPatchNotes }, "Patch notes: see what changed in each update ›")]);
};

/* ================================================================
   Production reports (Admin Tools). Pick a report, a date range and a
   crew. Each report shows headline numbers with the change from the
   previous period, a few plain-language highlights, a trend chart,
   breakdown bars (tap one to filter the table), and a sortable table
   that downloads as a spreadsheet or prints / saves as PDF.
   Data comes from what the app already records; fuel fill-ups
   (fuelLogs) and banked hours (on the Employees record) are new.
   ================================================================ */
const PR_TYPES = [
  { key: "closed", name: "Jobs closed", ic: "✓", desc: "Completed jobs, their value and how long they took" },
  { key: "labour", name: "Labour costs", ic: "$", desc: "Jobber's labour cost per job, plus hours × pay from the job records in Employees" },
  { key: "materials", name: "Materials costs", ic: "▦", desc: "Stockroom checkouts less returns" },
  { key: "checklists", name: "Checklist completion", ic: "☑", desc: "Done, late and missed scheduled checklists" },
  { key: "attendance", name: "Crew attendance", ic: "◷", desc: "Scheduled days, sick and vacation days, lateness" },
  { key: "discipline", name: "Disciplinary", ic: "!", desc: "Write-ups by level, reason and person" },
  { key: "gas", name: "Gas usage", ic: "⛽", desc: "Fuel fill-ups: litres, cost and L/100 km" },
  { key: "warranty", name: "Warranty costs", ic: "↺", desc: "Callbacks, labour cost and who was at fault" },
  { key: "hours", name: "Hours worked", ic: "⏱", desc: "Hours by person and crew" },
  { key: "banked", name: "Banked hours", ic: "▣", desc: "Hours banked, used, paid out and owed" },
  { key: "upcoming", name: "Upcoming jobs", ic: "→", desc: "What's booked, crew load and jobs not scheduled yet", future: true },
];
const PR_PAST = [["week", "This week"], ["lweek", "Last week"], ["month", "This month"], ["lmonth", "Last month"], ["quarter", "This quarter"], ["lquarter", "Last quarter"], ["ytd", "Year to date"], ["lyear", "Last year"], ["12m", "Last 12 months"], ["custom", "Custom dates"]];
const PR_FUTURE = [["n7", "Next 7 days"], ["n14", "Next 2 weeks"], ["n30", "Next 30 days"], ["n90", "Next 90 days"], ["custom", "Custom dates"]];
const prDays = (a, b) => Math.round((keyDate(b) - keyDate(a)) / 864e5) + 1;
const prYmd = (y, m, d) => dayKey(new Date(y, m, d, 12));
function prRange(st) {
  const t = dayKey(), d = keyDate(t), y = d.getFullYear(), m = d.getMonth(), q = Math.floor(m / 3) * 3;
  const r = st.range;
  let a, b, pa, pb;
  if (r === "custom") { a = st.from || addDays(t, -29); b = st.to || t; if (b < a) [a, b] = [b, a]; }
  else if (r === "week") { a = weekOf(t); b = t; pa = addDays(a, -7); pb = addDays(b, -7); }
  else if (r === "lweek") { a = addDays(weekOf(t), -7); b = addDays(a, 6); }
  else if (r === "month") { a = prYmd(y, m, 1); b = t; pa = prYmd(y, m - 1, 1); pb = dayKey(new Date(Math.min(keyDate(prYmd(y, m, 0)), keyDate(addDays(pa, prDays(a, b) - 1))))); }
  else if (r === "lmonth") { a = prYmd(y, m - 1, 1); b = prYmd(y, m, 0); pa = prYmd(y, m - 2, 1); pb = prYmd(y, m - 1, 0); }
  else if (r === "quarter") { a = prYmd(y, q, 1); b = t; pa = prYmd(y, q - 3, 1); pb = addDays(pa, prDays(a, b) - 1); }
  else if (r === "lquarter") { a = prYmd(y, q - 3, 1); b = prYmd(y, q, 0); pa = prYmd(y, q - 6, 1); pb = prYmd(y, q - 3, 0); }
  else if (r === "ytd") { a = prYmd(y, 0, 1); b = t; pa = prYmd(y - 1, 0, 1); pb = prYmd(y - 1, m, d.getDate()); }
  else if (r === "lyear") { a = prYmd(y - 1, 0, 1); b = prYmd(y - 1, 11, 31); pa = prYmd(y - 2, 0, 1); pb = prYmd(y - 2, 11, 31); }
  else if (r === "12m") { a = addDays(t, -364); b = t; }
  else if (/^n\d+$/.test(r)) { a = t; b = addDays(t, +r.slice(1) - 1); }
  else { a = addDays(t, -29); b = t; }
  if (!pa) { const n = prDays(a, b); pb = addDays(a, -1); pa = addDays(pb, -(n - 1)); }
  return { a, b, pa, pb, n: prDays(a, b) };
}
const prFmtRange = (a, b) => { const sy = a.slice(0, 4) === b.slice(0, 4); return a === b ? fmtDay(a, { month: "short", day: "numeric", year: "numeric" }) : `${fmtDay(a, sy ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" })} – ${fmtDay(b, { month: "short", day: "numeric", year: "numeric" })}`; };
function prGroup(st, n) { const g = st.group || "auto"; return g !== "auto" ? g : n <= 16 ? "day" : n <= 120 ? "week" : "month"; }
const prBucketOf = (k, g) => (g === "day" ? k : g === "week" ? weekOf(k) : k.slice(0, 7));
function prBuckets(a, b, g) {
  const out = []; const seen = new Set();
  for (let k = a; k <= b; k = addDays(k, 1)) { const x = prBucketOf(k, g); if (seen.has(x)) continue; seen.add(x);
    out.push({ k: x, short: g === "month" ? keyDate(x + "-01").toLocaleDateString("en-CA", { month: "short" }) + (a.slice(0, 4) !== b.slice(0, 4) ? " " + x.slice(2, 4) : "") : fmtDay(x, { month: "short", day: "numeric" }),
      long: g === "month" ? keyDate(x + "-01").toLocaleDateString("en-CA", { month: "long", year: "numeric" }) : g === "week" ? "Week of " + fmtDay(x, { month: "short", day: "numeric", year: "numeric" }) : fmtDay(x, { weekday: "short", month: "short", day: "numeric", year: "numeric" }) }); }
  return out;
}
const prIn = (k, a, b) => !!k && k >= a && k <= b;
const prMsKey = (ms) => (ms ? dayKey(new Date(ms)) : "");
const prCrewName = (id) => (S.crews.find((c) => c.id === id) || {}).name || "No crew";
const prEmpOfUid = (uid) => S.employees.find((e) => e.userUid === uid);
const prUserCrew = (uid) => { const u = S.users.find((x) => x.id === uid); const e = prEmpOfUid(uid); return (u && u.crewId) || (e && e.crewId) || ""; };
const prH = (n) => (Math.round(num(n) * 10) / 10).toLocaleString("en-CA") + " h";
const prPct = (n) => (n == null ? "–" : (Math.round(n * 10) / 10).toLocaleString("en-CA") + "%");
const prN = (n) => Math.round(num(n)).toLocaleString("en-CA");
const PR_FMT = { money: (v) => money(v, Math.abs(v) >= 1000 ? 0 : 2), money0: (v) => money(v, 0), num: prN, h: prH, pct: prPct, days: (v) => fmtDays(Math.round(num(v) * 10) / 10), l: (v) => prN(v) + " L", text: (v) => (v == null ? "" : String(v)) };
const prFmt = (f, v) => (v == null || (typeof v === "number" && isNaN(v)) ? "–" : (PR_FMT[f] || PR_FMT.text)(v));
const prSum = (arr, f) => arr.reduce((n, x) => n + num(f(x)), 0);
function prGroupBy(arr, keyFn, labelFn) { const m = new Map(); arr.forEach((x) => { const k = keyFn(x); if (!m.has(k)) m.set(k, { key: k, label: labelFn(x), items: [] }); m.get(k).items.push(x); }); return [...m.values()]; }

// ---- On-demand loads for collections the app doesn't keep live over long ranges.
const prCache = new Map();
function prGet(colName, field, a, b, ms) {
  const key = `${colName}|${field}|${a}|${b}`;
  const c = prCache.get(key); if (c && c.data && Date.now() - c.at < 5 * 60e3) return c.data; if (c && c.err) return c;
  if (!c || (!c.loading && Date.now() - c.at >= 5 * 60e3)) {
    const lo = ms ? keyDate(a).setHours(0, 0, 0, 0) : a, hi = ms ? keyDate(b).setHours(23, 59, 59, 999) : b;
    const ent = { loading: true, at: Date.now(), data: c && c.data }; prCache.set(key, ent);
    fb.getDocs(fb.query(col(colName), fb.where(field, ">=", lo), fb.where(field, "<=", hi)))
      .then((s) => { ent.data = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); ent.loading = false; ent.at = Date.now(); if (S.view === "prodrep") render(); })
      .catch((e) => { ent.err = errText(e); ent.loading = false; if (S.view === "prodrep") render(); });
  }
  return prCache.get(key).data || null;
}
const prForget = (colName) => { [...prCache.keys()].filter((k) => k.startsWith(colName + "|")).forEach((k) => prCache.delete(k)); };

// ---- The reports. Each returns { kpis, insights, trend, bars, tables, note, actions } or { loading }.
// ctx: { a, b, pa, pb, g, crew, crewOk(id), buckets }
function prDelta(cur, prev) { return prev == null || cur == null || isNaN(prev) || isNaN(cur) ? null : prev === 0 ? (cur === 0 ? 0 : null) : (cur - prev) / Math.abs(prev) * 100; }
const PR_BUILD = {
  closed(x) {
    const sched = prGet("schedule", "date", addDays(x.pa, -240), x.b); if (!sched) return { loading: true };
    const crewDays = new Map(); sched.forEach((s) => { if (!s.jobNumber) return; const k = String(s.jobNumber).trim().toLowerCase(); const m = crewDays.get(k) || new Map(); m.set(s.crewId, (m.get(s.crewId) || 0) + 1); crewDays.set(k, m); });
    const crewOf = (j) => { const m = crewDays.get(String(j.jobNumber).trim().toLowerCase()); if (!m) return ""; return [...m.entries()].sort((p, q) => q[1] - p[1])[0][0]; };
    const pick = (a, b) => S.jobBook.filter((j) => j.status === "completed" && prIn(j.completedDate, a, b)).map((j) => Object.assign({}, j, { _crew: crewOf(j), _days: j.completedDate && jbSold(j) ? Math.max(0, prDays(jbSold(j), j.completedDate) - 1) : null })).filter((j) => x.crewOk(j._crew));
    const cur = pick(x.a, x.b), prev = pick(x.pa, x.pb);
    const subs = (a, b) => S.subJobs.filter((j) => j.status === "done" && prIn(prMsKey(j.doneAt), a, b)).length;
    const val = (l) => prSum(l, (j) => j.value), avgDays = (l) => { const d = l.filter((j) => j._days != null); return d.length ? prSum(d, (j) => j._days) / d.length : null; };
    const byType = prGroupBy(cur, (j) => j.type || "Other", (j) => j.type || "Other").map((g) => ({ label: g.label, v: val(g.items), sub: `${g.items.length} job${g.items.length === 1 ? "" : "s"}` }));
    const byCrew = prGroupBy(cur, (j) => j._crew, (j) => (j._crew ? prCrewName(j._crew) : "Not on the schedule")).map((g) => ({ label: g.label, v: val(g.items), sub: `${g.items.length} job${g.items.length === 1 ? "" : "s"}`, crew: g.key }));
    const ins = [];
    if (cur.length) { const big = cur.slice().sort((p, q) => num(q.value) - num(p.value))[0]; ins.push(`Biggest job closed: ${big.jobNumber}${big.customer ? " · " + big.customer : ""} at ${money(big.value, 0)}.`); }
    if (byType.length > 1) { const t = byType.slice().sort((p, q) => q.v - p.v)[0]; ins.push(`${t.label} brought in the most: ${money(t.v, 0)} (${Math.round(100 * t.v / Math.max(1, val(cur)))}% of the total).`); }
    const slow = cur.filter((j) => j._days != null).sort((p, q) => q._days - p._days)[0]; if (slow && slow._days > 30) ins.push(`Longest from sold (or created) to done: ${slow.jobNumber} took ${slow._days} days.`);
    return {
      kpis: [{ label: "Jobs closed", v: cur.length, p: prev.length, f: "num", good: "up" }, { label: "Value closed", v: val(cur), p: val(prev), f: "money0", good: "up" },
        { label: "Average job", v: cur.length ? val(cur) / cur.length : null, p: prev.length ? val(prev) / prev.length : null, f: "money0", good: "up" },
        { label: "Days from sold to done", v: avgDays(cur), p: avgDays(prev), f: "days", good: "down", hint: "average; Jobber jobs count from their created date" }, { label: "Subcontractor jobs done", v: subs(x.a, x.b), p: subs(x.pa, x.pb), f: "num", good: "up" }],
      insights: ins,
      trend: { title: "Value of jobs closed", f: "money0", series: [{ name: "Value", vals: x.buckets.map((bk) => val(cur.filter((j) => prBucketOf(j.completedDate, x.g) === bk.k))) }], extra: (i) => { const n = cur.filter((j) => prBucketOf(j.completedDate, x.g) === x.buckets[i].k).length; return `${n} job${n === 1 ? "" : "s"}`; } },
      bars: [{ title: "By type of job", f: "money0", rows: byType, by: "type" }, { title: "By crew (most days on the schedule)", f: "money0", rows: byCrew, by: "crew" }],
      tables: [{ title: "Jobs closed", cols: [["jobNumber", "Job #"], ["customer", "Customer"], ["type", "Type"], ["crew", "Crew"], ["value", "Value", "money"], ["sold", "Sold / created"], ["completed", "Completed"], ["days", "Days", "num"]],
        rows: cur.map((j) => ({ jobNumber: j.jobNumber, customer: j.customer || "", type: j.type || "", crew: j._crew ? prCrewName(j._crew) : "", value: num(j.value), sold: jbSold(j), completed: j.completedDate, days: j._days, _type: j.type || "Other", _crew: j._crew })), sort: ["completed", -1] }],
      note: "From the Job List (jobs marked Completed, by completed date). The crew is the one with the most days on the schedule for that job.",
    };
  },
  labour(x) {
    const recs = (a, b) => labourRecords(a, b).filter((r) => x.crewOk(r.crew));
    const tot = (l) => { const jobs = new Map(); l.forEach((r) => { if (r.value > 0) jobs.set(r.key, Math.max(jobs.get(r.key) || 0, r.value)); }); const cost = prSum(l, (r) => r.cost), value = [...jobs.values()].reduce((p, q) => p + q, 0); return { cost, hours: prSum(l, (r) => r.hours), value, pct: value > 0 ? 100 * cost / value : null }; };
    const cur = recs(x.a, x.b), prev = recs(x.pa, x.pb), T = tot(cur), P = tot(prev);
    const byCrew = prGroupBy(cur, (r) => r.crew, (r) => prCrewName(r.crew)).map((g) => { const t = tot(g.items); return { label: g.label, v: t.cost, sub: `${prH(t.hours)}${t.pct != null ? " · " + prPct(t.pct) + " labour" : ""}`, crew: g.key, pct: t.pct }; });
    const byPerson = prGroupBy(cur.filter((r) => r.e), (r) => r.e.id, (r) => r.e.name).map((g) => { const t = tot(g.items); return { label: g.label, v: t.cost, sub: prH(t.hours), person: g.key }; });
    const noRate = cur.filter((r) => r.src === "Employees" && r.rate == null).length, fromJb = new Set(cur.filter((r) => r.src === "Jobber").map((r) => r.key)).size;
    const unmatched = [...new Set(cur.filter((r) => r.split === "unmatched").map((r) => r.who))], noPay = [...new Set(cur.filter((r) => r.split === "nopay").map((r) => r.e.name))], noNames = cur.filter((r) => r.split === "none").length;
    const ins = [];
    const ranked = byCrew.filter((c) => c.pct != null).sort((p, q) => p.pct - q.pct);
    if (ranked.length > 1) ins.push(`Best labour %: ${ranked[0].label} at ${prPct(ranked[0].pct)}. Highest: ${ranked[ranked.length - 1].label} at ${prPct(ranked[ranked.length - 1].pct)}.`);
    if (unmatched.length) ins.push(`Not in Employees, so their share isn't on anyone's profile: ${unmatched.slice(0, 8).join(", ")}${unmatched.length > 8 ? ` and ${unmatched.length - 8} more` : ""}. Add them in Employees with the same name as in Jobber.`);
    if (noPay.length) ins.push(`No hourly pay set, so their share used the job's average rate: ${noPay.slice(0, 8).join(", ")}${noPay.length > 8 ? ` and ${noPay.length - 8} more` : ""}.`);
    if (noNames) ins.push(`${noNames} Jobber job${noNames === 1 ? " has" : "s have"} nobody in Visits assigned to, so ${noNames === 1 ? "it stays" : "they stay"} with the crew only.`);
    if (noRate) ins.push(`${noRate} record${noRate === 1 ? " has" : "s have"} no hourly pay set, so ${noRate === 1 ? "it isn't" : "they aren't"} in the cost. Set pay in Employees.`);
    return {
      kpis: [{ label: "Labour cost", v: T.cost, p: P.cost, f: "money0", good: "none" }, { label: "Hours", v: T.hours, p: P.hours, f: "h", good: "none" }, { label: "Value of the jobs", v: T.value, p: P.value, f: "money0", good: "up" }, { label: "Labour %", v: T.pct, p: P.pct, f: "pct", good: "down", hint: "cost ÷ job value" }],
      insights: ins,
      trend: { title: "Labour cost", f: "money0", series: [{ name: "Labour cost", vals: x.buckets.map((bk) => prSum(cur.filter((r) => prBucketOf(r.date, x.g) === bk.k), (r) => r.cost)) }], extra: (i) => prH(prSum(cur.filter((r) => prBucketOf(r.date, x.g) === x.buckets[i].k), (r) => r.hours)) },
      bars: [{ title: "By crew", f: "money0", rows: byCrew, by: "crew" }, { title: "By person", f: "money0", rows: byPerson, by: "person" }],
      tables: [{ title: "Job records", cols: [["date", "Date"], ["src", "From"], ["name", "Employee"], ["crew", "Crew"], ["job", "Job"], ["hours", "Hours", "num"], ["rate", "Rate", "money"], ["cost", "Cost", "money"], ["value", "Job value", "money"], ["pct", "Labour %", "pct"]],
        rows: cur.map((r) => ({ date: r.date, src: r.src, name: r.e ? r.e.name : r.who ? r.who + " (not in Employees)" : "", crew: prCrewName(r.crew), job: r.job, hours: r.hours, rate: r.rate, cost: r.cost, value: r.value || null, pct: !r.lab && r.value > 0 && r.cost != null ? 100 * r.cost / r.value : null, _crew: r.crew, _person: r.e ? r.e.id : "" })), sort: ["date", -1] }],
      note: `Jobber jobs${fromJb ? ` (${fromJb} in this range)` : ""}: each completed Job List job's labour cost is split between the people in Visits assigned to, by hourly pay (same hours each), on the completed date, under each person's crew. Employees hour records for those jobs are left out so nothing counts twice. Everything else comes from the job records in Employees (hours × that person's hourly pay). A job worked by several people counts its value once. Labourers show what they earned but no labour % of their own: their cost counts in the labour % of the foreman on the same job (or their crew's foreman).`,
    };
  },
  materials(x) {
    const outs = prGet("checkouts", "at", x.pa, x.b, true), rets = prGet("returns", "at", x.pa, x.b, true); if (!outs || !rets) return { loading: true };
    const lines = (a, b) => outs.filter((c) => prIn(prMsKey(c.at), a, b) && x.crewOk(c.crewId)).map((c) => ({ kind: "Checkout", c, date: prMsKey(c.at), crew: c.crewId || "", job: [c.po, c.jobName].filter(Boolean).join(" · ") || "No job", who: c.foremanName || "", cost: prSum(c.lines || [], (l) => l.lineTotal), n: (c.lines || []).length }))
      .concat(rets.filter((r) => prIn(prMsKey(r.at), a, b) && x.crewOk(r.crewId)).map((r) => ({ kind: "Return", c: r, date: prMsKey(r.at), crew: r.crewId || "", job: [r.po, r.jobName].filter(Boolean).join(" · ") || "No job", who: r.returnedByName || "", cost: -prSum(r.lines || [], (l) => l.lineTotal), n: (r.lines || []).length })));
    const cur = lines(x.a, x.b), prev = lines(x.pa, x.pb);
    const net = (l) => prSum(l, (r) => r.cost), back = (l) => Math.abs(prSum(l.filter((r) => r.kind === "Return"), (r) => r.cost));
    const closedVal = prSum(S.jobBook.filter((j) => j.status === "completed" && prIn(j.completedDate, x.a, x.b)), (j) => j.value);
    const items = new Map(); cur.forEach((r) => (r.c.lines || []).forEach((l) => { const k = l.itemId || l.name; const o = items.get(k) || { label: l.name, v: 0, q: 0, unit: l.unit || "" }; const s = r.kind === "Return" ? -1 : 1; o.v += s * num(l.lineTotal); o.q += s * num(l.qty); items.set(k, o); }));
    const byCrew = prGroupBy(cur, (r) => r.crew, (r) => prCrewName(r.crew)).map((g) => ({ label: g.label, v: net(g.items), sub: `${g.items.filter((r) => r.kind === "Checkout").length} checkouts`, crew: g.key }));
    const byJob = prGroupBy(cur, (r) => r.job, (r) => r.job).map((g) => ({ label: g.label, v: net(g.items), job: g.key }));
    const ins = [];
    if (items.size) { const top = [...items.values()].sort((p, q) => q.v - p.v)[0]; ins.push(`Most spent on: ${top.label} (${money(top.v, 0)}, ${fmtQty(top.q)} ${top.unit}).`); }
    if (closedVal > 0 && net(cur) > 0) ins.push(`Materials were ${prPct(100 * net(cur) / closedVal)} of the value of jobs closed in this period (${money(closedVal, 0)}).`);
    const noJob = cur.filter((r) => r.job === "No job" && r.kind === "Checkout"); if (noJob.length) ins.push(`${noJob.length} checkout${noJob.length === 1 ? " wasn't" : "s weren't"} charged to a job (${money(net(noJob), 0)}).`);
    return {
      kpis: [{ label: "Net materials cost", v: net(cur), p: net(prev), f: "money0", good: "none" }, { label: "Checkouts", v: cur.filter((r) => r.kind === "Checkout").length, p: prev.filter((r) => r.kind === "Checkout").length, f: "num", good: "none" },
        { label: "Returned (credited)", v: back(cur), p: back(prev), f: "money0", good: "none" }, { label: "% of value closed", v: closedVal > 0 ? 100 * net(cur) / closedVal : null, p: null, f: "pct", good: "down", hint: "materials ÷ jobs closed" }],
      insights: ins,
      trend: { title: "Net materials cost", f: "money0", series: [{ name: "Net cost", vals: x.buckets.map((bk) => net(cur.filter((r) => prBucketOf(r.date, x.g) === bk.k))) }] },
      bars: [{ title: "By crew", f: "money0", rows: byCrew, by: "crew" }, { title: "Top jobs", f: "money0", rows: byJob, by: "job" }, { title: "Top items", f: "money0", rows: [...items.values()].map((o) => ({ label: o.label, v: o.v, sub: `${fmtQty(o.q)} ${o.unit}` })) }],
      tables: [{ title: "Checkouts and returns", cols: [["date", "Date"], ["kind", "Type"], ["number", "#"], ["crew", "Crew"], ["job", "Job"], ["who", "Taken / returned by"], ["n", "Lines", "num"], ["cost", "Cost", "money"]],
        rows: cur.map((r) => ({ date: r.date, kind: r.kind, number: r.c.number || "", crew: prCrewName(r.crew), job: r.job, who: r.who, n: r.n, cost: r.cost, _crew: r.crew, _job: r.job })), sort: ["date", -1] }],
      note: "From Stockroom checkouts at item cost, less returns.",
    };
  },
  checklists(x) {
    const runs = prGet("checklistRuns", "date", addDays(x.pa, -40), addDays(x.b, 40)); if (!runs) return { loading: true };
    const byId = new Map(runs.map((r) => [r.id, r])); const today = dayKey();
    const people = S.users.filter((u) => u.active !== false && u.role !== "sub" && x.crewOk(u.crewId));
    const periods = (a, b) => { const out = [], seen = new Set();
      people.forEach((u) => ckActive().forEach((c) => { for (let k = a; k <= b; k = addDays(k, 1)) { const w = ckExpected(u, c, k); if (!w || w.end >= today || w.start < a || w.start > b) continue; const id = ckRunId(c.id, u.id, w.period); if (seen.has(id)) continue; seen.add(id);
        const r = byId.get(id); out.push({ u, c, w, r, st: r && r.status === "complete" ? (r.late ? "late" : "done") : "missed" }); } }));
      return out; };
    const cur = periods(x.a, x.b), prev = periods(x.pa, x.pb);
    const rate = (l) => (l.length ? 100 * l.filter((p) => p.st !== "missed").length / l.length : null);
    const flags = (l) => prSum(l, (p) => (p.r && p.r.flags) || 0);
    const grp = (keyFn, labelFn, extra) => prGroupBy(cur, keyFn, labelFn).map((g) => Object.assign({ label: g.label, v: rate(g.items), sub: `${g.items.filter((p) => p.st !== "missed").length} of ${g.items.length} done` }, extra ? extra(g) : {})).sort((p, q) => p.v - q.v);
    const byPerson = grp((p) => p.u.id, (p) => p.u.name, (g) => ({ person: g.key })), byCk = grp((p) => p.c.id, (p) => p.c.name || "Checklist", (g) => ({ ck: g.key }));
    const ins = [];
    const worst = byPerson.filter((p) => p.v < 100)[0]; if (worst) ins.push(`Lowest completion: ${worst.label} at ${prPct(worst.v)} (${worst.sub}).`);
    const perfect = byPerson.filter((p) => p.v === 100).length; if (perfect) ins.push(`${perfect} ${perfect === 1 ? "person" : "people"} did every checklist on time or late, with none missed.`);
    if (flags(cur)) ins.push(`${flags(cur)} flagged answer${flags(cur) === 1 ? "" : "s"} in this period. See Checklist results to review them.`);
    const inB = (st, i) => cur.filter((p) => p.st === st && prBucketOf(p.w.start, x.g) === x.buckets[i].k).length;
    return {
      kpis: [{ label: "Completion rate", v: rate(cur), p: rate(prev), f: "pct", good: "up" }, { label: "Done on time", v: cur.filter((p) => p.st === "done").length, p: prev.filter((p) => p.st === "done").length, f: "num", good: "up" },
        { label: "Done late", v: cur.filter((p) => p.st === "late").length, p: prev.filter((p) => p.st === "late").length, f: "num", good: "down" }, { label: "Missed", v: cur.filter((p) => p.st === "missed").length, p: prev.filter((p) => p.st === "missed").length, f: "num", good: "down" },
        { label: "Flagged answers", v: flags(cur), p: flags(prev), f: "num", good: "down" }],
      insights: ins,
      trend: { title: "Scheduled checklists", f: "num", stacked: true, series: [{ name: "On time", cls: "s-good", vals: x.buckets.map((_, i) => inB("done", i)) }, { name: "Late", cls: "s-warn", vals: x.buckets.map((_, i) => inB("late", i)) }, { name: "Missed", cls: "s-bad", vals: x.buckets.map((_, i) => inB("missed", i)) }] },
      bars: [{ title: "By person (lowest first)", f: "pct", rows: byPerson, by: "person", keepOrder: true, max: 100 }, { title: "By checklist", f: "pct", rows: byCk, by: "ck", keepOrder: true, max: 100 }],
      tables: [{ title: "Every scheduled checklist", cols: [["due", "Period"], ["name", "Person"], ["crew", "Crew"], ["ck", "Checklist"], ["status", "Status"], ["at", "Completed"], ["flags", "Flags", "num"]],
        rows: cur.map((p) => ({ due: p.w.start === p.w.end ? p.w.start : `${p.w.start} to ${p.w.end}`, name: p.u.name, crew: prCrewName(p.u.crewId), ck: p.c.name || "", status: { done: "On time", late: "Late", missed: "Missed" }[p.st], at: p.r && p.r.completedAt ? new Date(p.r.completedAt).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "", flags: (p.r && p.r.flags) || 0, _person: p.u.id, _ck: p.c.id })), sort: ["due", -1] }],
      note: "Counts checklists set to a schedule (not on-demand ones), for periods that have ended. A checklist is missed if it wasn't finished by the end of its period.",
    };
  },
  attendance(x) {
    const sched = prGet("schedule", "date", x.pa, x.b); if (!sched) return { loading: true };
    const emps = S.employees.filter((e) => e.active !== false && x.crewOk(e.crewId));
    const crewDays = (a, b) => sched.filter((s) => prIn(s.date, a, b) && x.crewOk(s.crewId) && !isWeekend(s.date));
    const personDays = (a, b) => crewDays(a, b).reduce((n, s) => n + emps.filter((e) => e.crewId === s.crewId).length, 0);
    const offIn = (e, t, a, b) => (e.timeOff || []).filter((o) => o.type === t && prIn(o.start, a, b)).reduce((n, o) => n + num(o.days), 0);
    const late = (a, b) => S.writeUps.filter((w) => w.status !== "void" && prIn(w.incidentDate, a, b) && (w.violations || [w.reason]).some((v) => /attendance|late/i.test(v || "")) && x.crewOk(prUserCrew(w.uid)));
    const subs = (a, b) => S.subJobs.flatMap((j) => (j.checkIns || []).filter((c) => prIn(prMsKey(c.at), a, b)));
    const tot = (a, b) => { const pd = personDays(a, b), sick = prSum(emps, (e) => offIn(e, "sick", a, b)); return { cd: crewDays(a, b).length, pd, sick, vac: prSum(emps, (e) => offIn(e, "vacation", a, b)), late: late(a, b).length, rate: pd ? Math.max(0, 100 * (pd - sick) / pd) : null, subs: subs(a, b) }; };
    const T = tot(x.a, x.b), P = tot(x.pa, x.pb);
    const onTime = (l) => (l.length ? 100 * l.filter((c) => !c.lateMin).length / l.length : null);
    const rows = emps.map((e) => { const cd = crewDays(x.a, x.b).filter((s) => s.crewId === e.crewId).length, sick = offIn(e, "sick", x.a, x.b), vac = offIn(e, "vacation", x.a, x.b), lt = late(x.a, x.b).filter((w) => prEmpOfUid(w.uid) === e).length;
      return { e, cd, sick, vac, lt, rate: cd ? Math.max(0, 100 * (cd - sick) / cd) : null }; });
    const ins = [];
    const most = rows.slice().sort((p, q) => q.sick - p.sick)[0]; if (most && most.sick) ins.push(`Most sick days: ${most.e.name} with ${fmtDays(most.sick)}.`);
    if (T.late) ins.push(`${T.late} write-up${T.late === 1 ? "" : "s"} for attendance or lateness.`);
    if (T.subs.length) ins.push(`Subcontractors checked in ${T.subs.length} time${T.subs.length === 1 ? "" : "s"}; ${prPct(onTime(T.subs))} on time.`);
    ins.push("For exact daily attendance, a crew clock-in would be needed. Ask if you'd like one added.");
    const inB = (t, i) => prSum(emps, (e) => (e.timeOff || []).filter((o) => o.type === t && prIn(o.start, x.a, x.b) && prBucketOf(o.start, x.g) === x.buckets[i].k).reduce((n, o) => n + num(o.days), 0));
    return {
      kpis: [{ label: "Attendance", v: T.rate, p: P.rate, f: "pct", good: "up", hint: "scheduled days not lost to sickness" }, { label: "Crew-days scheduled", v: T.cd, p: P.cd, f: "num", good: "none" },
        { label: "Sick days", v: T.sick, p: P.sick, f: "num", good: "down" }, { label: "Vacation days", v: T.vac, p: P.vac, f: "num", good: "none" }, { label: "Lateness write-ups", v: T.late, p: P.late, f: "num", good: "down" },
        { label: "Subcontractors on time", v: onTime(T.subs), p: onTime(P.subs), f: "pct", good: "up", hint: "check-ins" }],
      insights: ins,
      trend: { title: "Days off", f: "num", stacked: true, series: [{ name: "Sick", cls: "s-bad", vals: x.buckets.map((_, i) => inB("sick", i)) }, { name: "Vacation", cls: "s-1", vals: x.buckets.map((_, i) => inB("vacation", i)) }] },
      bars: [{ title: "Sick days by person", f: "num", rows: rows.filter((r) => r.sick).map((r) => ({ label: r.e.name, v: r.sick, sub: prCrewName(r.e.crewId), person: r.e.id })), by: "person" },
        { title: "Days scheduled by crew", f: "num", rows: prGroupBy(crewDays(x.a, x.b), (s) => s.crewId, (s) => prCrewName(s.crewId)).map((g) => ({ label: g.label, v: g.items.length, crew: g.key })), by: "crew" }],
      tables: [{ title: "By person", cols: [["name", "Employee"], ["crew", "Crew"], ["cd", "Crew days scheduled", "num"], ["sick", "Sick days", "num"], ["vac", "Vacation days", "num"], ["lt", "Lateness write-ups", "num"], ["rate", "Attendance", "pct"]],
        rows: rows.map((r) => ({ name: r.e.name, crew: prCrewName(r.e.crewId), cd: r.cd, sick: r.sick, vac: r.vac, lt: r.lt, rate: r.rate, _person: r.e.id, _crew: r.e.crewId })), sort: ["sick", -1] }],
      note: "Built from the Job Schedule (weekdays each crew was booked), sick and vacation days in Employees (approved time-off requests are included), and write-ups for attendance or lateness. Crew is each person's current crew.",
    };
  },
  discipline(x) {
    const pick = (a, b) => S.writeUps.filter((w) => prIn(w.incidentDate, a, b) && x.crewOk(prUserCrew(w.uid)));
    const all = pick(x.a, x.b), cur = all.filter((w) => w.status !== "void"), prev = pick(x.pa, x.pb).filter((w) => w.status !== "void");
    const viol = new Map(); cur.forEach((w) => (w.violations && w.violations.length ? w.violations : [w.reason || "Other"]).forEach((v) => viol.set(v, (viol.get(v) || 0) + 1)));
    const byPerson = prGroupBy(cur, (w) => w.uid, (w) => w.name || "").map((g) => ({ label: g.label, v: g.items.length, sub: `highest: Level ${Math.max(...g.items.map((w) => num(w.level)))}`, person: g.key }));
    const byCrew = prGroupBy(cur, (w) => prUserCrew(w.uid), (w) => prCrewName(prUserCrew(w.uid))).map((g) => ({ label: g.label, v: g.items.length, crew: g.key }));
    const ins = [];
    const rep = byPerson.filter((p) => p.v > 1).sort((p, q) => q.v - p.v); if (rep.length) ins.push(`${rep.length === 1 ? rep[0].label + " has" : rep.length + " people have"} more than one write-up in this period.`);
    const unsigned = cur.filter((w) => !w.signedAt).length; if (unsigned) ins.push(`${unsigned} write-up${unsigned === 1 ? " is" : "s are"} still waiting for the employee's signature.`);
    if (viol.size) { const t = [...viol.entries()].sort((p, q) => q[1] - p[1])[0]; ins.push(`Most common reason: ${t[0]} (${t[1]}).`); }
    const inB = (lv, i) => cur.filter((w) => num(w.level) === lv && prBucketOf(w.incidentDate, x.g) === x.buckets[i].k).length;
    return {
      kpis: [{ label: "Write-ups", v: cur.length, p: prev.length, f: "num", good: "down" }, { label: "People", v: new Set(cur.map((w) => w.uid)).size, p: new Set(prev.map((w) => w.uid)).size, f: "num", good: "down" },
        { label: "Level 2 or 3", v: cur.filter((w) => num(w.level) >= 2).length, p: prev.filter((w) => num(w.level) >= 2).length, f: "num", good: "down" }, { label: "Waiting for signature", v: cur.filter((w) => !w.signedAt).length, p: null, f: "num", good: "down" }],
      insights: ins,
      trend: { title: "Write-ups by level", f: "num", stacked: true, series: [{ name: "Level 1", cls: "s-warn", vals: x.buckets.map((_, i) => inB(1, i)) }, { name: "Level 2", cls: "s-serious", vals: x.buckets.map((_, i) => inB(2, i)) }, { name: "Level 3", cls: "s-bad", vals: x.buckets.map((_, i) => inB(3, i)) }] },
      bars: [{ title: "By reason", f: "num", rows: [...viol.entries()].map(([k, v]) => ({ label: k, v, reason: k })), by: "reason" }, { title: "By person", f: "num", rows: byPerson, by: "person" }, { title: "By crew", f: "num", rows: byCrew, by: "crew" }],
      tables: [{ title: "Write-ups", cols: [["date", "Date"], ["number", "#"], ["name", "Employee"], ["crew", "Crew"], ["level", "Level"], ["reason", "Reason"], ["signed", "Signed"]],
        rows: all.map((w) => ({ date: w.incidentDate, number: w.number || "", name: w.name || "", crew: prCrewName(prUserCrew(w.uid)), level: w.status === "void" ? "Void" : "Level " + w.level, reason: w.reason || "", signed: w.status === "void" ? "" : w.signedAt ? "Yes" : "Waiting", _person: w.uid, _crew: prUserCrew(w.uid), _reasons: w.violations || [w.reason] })), sort: ["date", -1] }],
      note: "From Write-ups, by the date of the incident. Voided write-ups are listed but not counted.",
    };
  },
  gas(x) {
    const logs = prGet("fuelLogs", "date", addDays(x.pa, -60), x.b); if (!logs) return { loading: true };
    const ok = logs.filter((f) => x.crewOk(f.crewId || (S.crews.find((c) => c.truckId === f.truckId) || {}).id));
    // L/100 km per truck from consecutive fill-ups with odometer readings.
    const eff = new Map(); prGroupBy(ok.filter((f) => f.odometer != null && f.truckId), (f) => f.truckId, () => "").forEach((g) => { const s = g.items.sort((p, q) => num(p.odometer) - num(q.odometer));
      for (let i = 1; i < s.length; i++) { const km = num(s[i].odometer) - num(s[i - 1].odometer); if (km > 0 && km < 3000) eff.set(s[i].id, 100 * num(s[i].litres) / km); } });
    const pick = (a, b) => ok.filter((f) => prIn(f.date, a, b));
    const cur = pick(x.a, x.b), prev = pick(x.pa, x.pb);
    const L = (l) => prSum(l, (f) => f.litres), C = (l) => prSum(l, (f) => f.cost), ppl = (l) => (L(l) > 0 ? C(l) / L(l) : null);
    const avgEff = (l) => { const v = l.map((f) => eff.get(f.id)).filter((n) => n != null); return v.length ? v.reduce((p, q) => p + q, 0) / v.length : null; };
    const byTruck = prGroupBy(cur, (f) => f.truckId || "", (f) => f.truckName || "No truck").map((g) => ({ label: g.label, v: C(g.items), sub: `${prN(L(g.items))} L${avgEff(g.items) != null ? " · " + (Math.round(avgEff(g.items) * 10) / 10) + " L/100 km" : ""}`, truck: g.key, eff: avgEff(g.items) }));
    const byPerson = prGroupBy(cur, (f) => f.uid || f.name || "", (f) => f.name || "Unknown").map((g) => ({ label: g.label, v: C(g.items), sub: `${prN(L(g.items))} L`, person: g.key }));
    const ins = [];
    const thirsty = byTruck.filter((t) => t.eff != null).sort((p, q) => q.eff - p.eff); if (thirsty.length > 1) ins.push(`Thirstiest truck: ${thirsty[0].label} at ${Math.round(thirsty[0].eff * 10) / 10} L/100 km; best: ${thirsty[thirsty.length - 1].label} at ${Math.round(thirsty[thirsty.length - 1].eff * 10) / 10}.`);
    if (ppl(cur) != null && ppl(prev) != null) ins.push(`Average price ${money(ppl(cur))}/L, ${ppl(cur) > ppl(prev) ? "up" : "down"} from ${money(ppl(prev))}/L.`);
    if (!logs.length) ins.push("No fill-ups recorded yet. Crews can log them in My Truck › Maintenance, or import your fuel card statement here.");
    return {
      kpis: [{ label: "Fuel cost", v: C(cur), p: C(prev), f: "money0", good: "down" }, { label: "Litres", v: L(cur), p: L(prev), f: "l", good: "down" }, { label: "Average price", v: ppl(cur), p: ppl(prev), f: "money", good: "down", hint: "per litre" },
        { label: "L/100 km", v: avgEff(cur), p: avgEff(prev), f: "text", good: "down", show: (v) => (v == null ? "–" : String(Math.round(v * 10) / 10)) }, { label: "Fill-ups", v: cur.length, p: prev.length, f: "num", good: "none" }],
      insights: ins,
      trend: { title: "Fuel cost", f: "money0", series: [{ name: "Fuel cost", vals: x.buckets.map((bk) => C(cur.filter((f) => prBucketOf(f.date, x.g) === bk.k))) }], extra: (i) => prN(L(cur.filter((f) => prBucketOf(f.date, x.g) === x.buckets[i].k))) + " L" },
      bars: [{ title: "By truck", f: "money0", rows: byTruck, by: "truck" }, { title: "By person", f: "money0", rows: byPerson, by: "person" }],
      tables: [{ title: "Fill-ups", cols: [["date", "Date"], ["truck", "Truck"], ["name", "Who"], ["litres", "Litres", "num1"], ["ppl", "$/L", "money"], ["cost", "Cost", "money"], ["odo", "Odometer", "num"], ["eff", "L/100 km", "num1"], ["src", "From"]],
        rows: cur.map((f) => ({ date: f.date, truck: f.truckName || "", name: f.name || "", litres: num(f.litres), ppl: num(f.litres) > 0 ? num(f.cost) / num(f.litres) : null, cost: num(f.cost), odo: f.odometer, eff: eff.get(f.id) != null ? Math.round(eff.get(f.id) * 10) / 10 : null, src: f.source === "import" ? "Fuel card" : "App", _truck: f.truckId || "", _person: f.uid || f.name || "", _id: f.id })), sort: ["date", -1], open: (r) => { const f = logs.find((y) => y.id === r._id); if (f) openFuelForm(null, f); } }],
      actions: [["+ Add a fill-up", () => openFuelForm(null, null)], ["Import fuel card statement", () => pickFile(".csv,text/csv", importFuelCsv)]],
      note: "From fuel fill-ups logged in My Truck or imported from a fuel card statement (CSV). L/100 km is worked out between fill-ups with odometer readings.",
    };
  },
  warranty(x) {
    const crewOkW = (w) => !x.crew || (w.blameUids || []).some((u) => prUserCrew(u) === x.crew);
    const pick = (a, b) => S.warranties.filter((w) => prIn(w.date, a, b) && crewOkW(w));
    const cur = pick(x.a, x.b), prev = pick(x.pa, x.pb);
    const C = (l) => prSum(l, (w) => w.cost), H = (l) => prSum(l, (w) => w.hours), fault = (l) => (l.length ? 100 * l.filter((w) => w.atFault).length / l.length : null);
    const typeOf = (w) => (S.jobBook.find((j) => String(j.jobNumber).trim() === String(w.po || "").trim()) || {}).type || "Unknown";
    const per = new Map(); cur.filter((w) => w.atFault).forEach((w) => { const ids = w.blameUids || []; ids.forEach((u, i) => { const o = per.get(u) || { label: (w.blameNames || [])[i] || "", v: 0, n: 0, person: u }; o.v += num(w.cost) / ids.length; o.n++; per.set(u, o); }); });
    const ins = [];
    if (cur.length) ins.push(`${prPct(fault(cur))} of callbacks were our fault, costing ${money(C(cur.filter((w) => w.atFault)), 0)}.`);
    const top = [...per.values()].sort((p, q) => q.v - p.v)[0]; if (top) ins.push(`Most at-fault cost: ${top.label} (${money(top.v, 0)} across ${top.n} callback${top.n === 1 ? "" : "s"}).`);
    const open = cur.filter((w) => w.status !== "done").length; if (open) ins.push(`${open} callback${open === 1 ? " is" : "s are"} still open, so the cost isn't final.`);
    const inB = (f, i) => C(cur.filter((w) => !!w.atFault === f && prBucketOf(w.date, x.g) === x.buckets[i].k));
    return {
      kpis: [{ label: "Warranty cost", v: C(cur), p: C(prev), f: "money0", good: "down" }, { label: "Callbacks", v: cur.length, p: prev.length, f: "num", good: "down" }, { label: "Hours", v: H(cur), p: H(prev), f: "h", good: "down" }, { label: "At fault", v: fault(cur), p: fault(prev), f: "pct", good: "down" }],
      insights: ins,
      trend: { title: "Warranty cost", f: "money0", stacked: true, series: [{ name: "At fault", cls: "s-bad", vals: x.buckets.map((_, i) => inB(true, i)) }, { name: "Not at fault", cls: "s-1", vals: x.buckets.map((_, i) => inB(false, i)) }] },
      bars: [{ title: "At-fault cost by person (shared evenly)", f: "money0", rows: [...per.values()].map((o) => Object.assign(o, { sub: `${o.n} callback${o.n === 1 ? "" : "s"}` })), by: "person" },
        { title: "By type of job", f: "money0", rows: prGroupBy(cur, typeOf, typeOf).map((g) => ({ label: g.label, v: C(g.items), sub: `${g.items.length} callback${g.items.length === 1 ? "" : "s"}`, type: g.key })), by: "type" }],
      tables: [{ title: "Warranty callbacks", cols: [["date", "Date"], ["number", "#"], ["job", "Job"], ["fault", "At fault"], ["who", "Original work by"], ["hours", "Hours", "num1"], ["cost", "Cost", "money"], ["status", "Status"]],
        rows: cur.map((w) => ({ date: w.date, number: w.number || "", job: [w.po, w.jobName].filter(Boolean).join(" · "), fault: w.atFault ? "Yes" : "No", who: (w.blameNames || []).join(", "), hours: w.hours, cost: w.cost, status: w.status === "done" ? "Done" : "Open", _people: w.blameUids || [], _type: typeOf(w) })), sort: ["date", -1] }],
      note: "From Damage and warranty › warranty callbacks, by callback date. With a crew picked, only callbacks blamed on someone in that crew are shown.",
    };
  },
  hours(x) {
    const recs = (a, b) => S.employees.flatMap((e) => (e.jobs || []).filter((j) => prIn(j.date, a, b) && x.crewOk(e.crewId)).map((j) => ({ e, date: j.date, hours: num(j.hours), key: (j.job || "").trim().toLowerCase() + "|" + j.date, job: j.job || "" })));
    const cur = recs(x.a, x.b), prev = recs(x.pa, x.pb), H = (l) => prSum(l, (r) => r.hours), ppl = (l) => new Set(l.filter((r) => r.hours > 0).map((r) => r.e.id)).size;
    const weeks = Math.max(1, x.n / 7), pweeks = Math.max(1, prDays(x.pa, x.pb) / 7);
    const perWeek = (l, w) => (ppl(l) ? H(l) / ppl(l) / w : null);
    const byPerson = prGroupBy(cur, (r) => r.e.id, (r) => r.e.name).map((g) => ({ label: g.label, v: H(g.items), sub: `${new Set(g.items.map((r) => r.key)).size} jobs · ${prH(H(g.items) / weeks)}/week`, person: g.key, crew: g.items[0].e.crewId }));
    const byCrew = prGroupBy(cur, (r) => r.e.crewId || "", (r) => prCrewName(r.e.crewId)).map((g) => ({ label: g.label, v: H(g.items), sub: `${new Set(g.items.map((r) => r.e.id)).size} people`, crew: g.key }));
    const ins = [];
    const top = byPerson.slice().sort((p, q) => q.v - p.v)[0]; if (top) ins.push(`Most hours: ${top.label} with ${prH(top.v)}.`);
    const none = S.employees.filter((e) => e.active !== false && x.crewOk(e.crewId) && !cur.some((r) => r.e.id === e.id)).length; if (none && cur.length) ins.push(`${none} active employee${none === 1 ? " has" : "s have"} no hours recorded in this period.`);
    return {
      kpis: [{ label: "Hours worked", v: H(cur), p: H(prev), f: "h", good: "none" }, { label: "People", v: ppl(cur), p: ppl(prev), f: "num", good: "none" }, { label: "Per person per week", v: perWeek(cur, weeks), p: perWeek(prev, pweeks), f: "h", good: "none", hint: "average" }, { label: "Jobs", v: new Set(cur.map((r) => r.key)).size, p: new Set(prev.map((r) => r.key)).size, f: "num", good: "up" }],
      insights: ins,
      trend: { title: "Hours worked", f: "h", series: [{ name: "Hours", vals: x.buckets.map((bk) => H(cur.filter((r) => prBucketOf(r.date, x.g) === bk.k))) }] },
      bars: [{ title: "By person", f: "h", rows: byPerson, by: "person" }, { title: "By crew", f: "h", rows: byCrew, by: "crew" }],
      tables: [{ title: "By person", cols: [["name", "Employee"], ["crew", "Crew"], ["hours", "Hours", "num1"], ["jobs", "Jobs", "num"], ["pw", "Hours per week", "num1"]],
        rows: prGroupBy(cur, (r) => r.e.id, (r) => r.e.name).map((g) => ({ name: g.label, crew: prCrewName(g.items[0].e.crewId), hours: H(g.items), jobs: new Set(g.items.map((r) => r.key)).size, pw: Math.round(10 * H(g.items) / weeks) / 10, _person: g.key, _crew: g.items[0].e.crewId || "" })), sort: ["hours", -1] }],
      note: "From the hours on completed-job records in Employees. Crew is each person's current crew.",
    };
  },
  banked(x) {
    const emps = S.employees.filter((e) => x.crewOk(e.crewId) && (e.active !== false || (e.bank || []).length));
    const sig = (b) => (b.type === "bank" ? 1 : -1) * num(b.hours);
    const sumT = (e, t, a, b) => (e.bank || []).filter((y) => y.type === t && prIn(y.date, a, b)).reduce((n, y) => n + num(y.hours), 0);
    const bal = (e, upto) => (e.bank || []).filter((y) => (y.date || "") <= upto).reduce((n, y) => n + sig(y), 0);
    const T = (t, a, b) => prSum(emps, (e) => sumT(e, t, a, b));
    const owed = (upto) => prSum(emps, (e) => Math.max(0, bal(e, upto)));
    const owedVal = (upto) => prSum(emps, (e) => Math.max(0, bal(e, upto)) * num(e.payRate));
    const rows = emps.map((e) => ({ e, bank: sumT(e, "bank", x.a, x.b), use: sumT(e, "use", x.a, x.b), pay: sumT(e, "payout", x.a, x.b), bal: bal(e, x.b) })).filter((r) => r.bank || r.use || r.pay || r.bal);
    const ins = [];
    const top = rows.slice().sort((p, q) => q.bal - p.bal)[0]; if (top && top.bal > 0) ins.push(`Biggest balance: ${top.e.name} with ${prH(top.bal)}${top.e.payRate != null ? " (" + money(top.bal * num(top.e.payRate), 0) + ")" : ""}.`);
    const neg = rows.filter((r) => r.bal < 0); if (neg.length) ins.push(`${neg.length} ${neg.length === 1 ? "person has" : "people have"} used more than they banked.`);
    if (!S.employees.some((e) => (e.bank || []).length)) ins.push("No banked hours recorded yet. Add them here or on each employee's profile (Banked hours tab).");
    const inB = (t, i) => prSum(emps, (e) => (e.bank || []).filter((y) => (t === "bank" ? y.type === "bank" : y.type !== "bank") && prIn(y.date, x.a, x.b) && prBucketOf(y.date, x.g) === x.buckets[i].k).reduce((n, y) => n + num(y.hours), 0));
    return {
      kpis: [{ label: "Balance owed", v: owed(x.b), p: owed(x.pb), f: "h", good: "down", hint: "as of " + fmtDay(x.b, { month: "short", day: "numeric" }) }, { label: "Value of balance", v: owedVal(x.b), p: owedVal(x.pb), f: "money0", good: "down", hint: "at current pay" },
        { label: "Banked", v: T("bank", x.a, x.b), p: T("bank", x.pa, x.pb), f: "h", good: "none" }, { label: "Used as time off", v: T("use", x.a, x.b), p: T("use", x.pa, x.pb), f: "h", good: "none" }, { label: "Paid out", v: T("payout", x.a, x.b), p: T("payout", x.pa, x.pb), f: "h", good: "none" }],
      insights: ins,
      trend: { title: "Hours banked and taken", f: "h", stacked: false, series: [{ name: "Banked", cls: "s-1", vals: x.buckets.map((_, i) => inB("bank", i)) }, { name: "Used or paid out", cls: "s-2", vals: x.buckets.map((_, i) => inB("out", i)) }] },
      bars: [{ title: "Balance by person", f: "h", rows: rows.filter((r) => r.bal).map((r) => ({ label: r.e.name, v: r.bal, sub: r.e.payRate != null ? money(r.bal * num(r.e.payRate), 0) : "no pay set", person: r.e.id })), by: "person" }],
      tables: [{ title: "By person", cols: [["name", "Employee"], ["crew", "Crew"], ["bank", "Banked", "num1"], ["use", "Used", "num1"], ["pay", "Paid out", "num1"], ["bal", "Balance", "num1"], ["val", "Value", "money"]],
        rows: rows.map((r) => ({ name: r.e.name, crew: prCrewName(r.e.crewId), bank: r.bank, use: r.use, pay: r.pay, bal: r.bal, val: r.e.payRate != null ? r.bal * num(r.e.payRate) : null, _person: r.e.id, _crew: r.e.crewId || "", _eid: r.e.id })), sort: ["bal", -1], open: (r) => { S.empId = r._eid; S.empTab = "bank"; go("employees"); } }],
      actions: [["+ Add banked hours", () => openBankPick()]],
      note: "From the Banked hours records on each employee (Employees › profile › Banked hours). The balance counts everything up to the end of the period.",
    };
  },
  upcoming(x) {
    const sched = prGet("schedule", "date", dayKey(), addDays(x.b, 1)); if (!sched) return { loading: true };
    const days = sched.filter((s) => prIn(s.date, x.a, x.b) && x.crewOk(s.crewId));
    const book = (jn) => S.jobBook.find((j) => String(j.jobNumber).trim().toLowerCase() === String(jn || "").trim().toLowerCase());
    // Runs: consecutive bookings of the same job by the same crew.
    const runs = []; prGroupBy(days, (s) => s.crewId + "|" + s.jobNumber, () => "").forEach((g) => { g.items.sort((p, q) => p.date.localeCompare(q.date)).forEach((s) => { const last = runs[runs.length - 1];
      if (last && last.crewId === s.crewId && last.jobNumber === s.jobNumber && prDays(last.last, s.date) <= 4) { last.last = s.date; last.n++; } else runs.push({ crewId: s.crewId, jobNumber: s.jobNumber, first: s.date, last: s.date, n: 1, s }); }); });
    const jobsIn = new Set(days.map((s) => String(s.jobNumber || "").trim().toLowerCase()).filter(Boolean));
    const val = [...jobsIn].reduce((n, k) => n + num((book(k) || {}).value), 0);
    const crews = S.crews.filter((c) => c.active !== false && x.crewOk(c.id));
    let work = 0; for (let k = x.a; k <= x.b; k = addDays(k, 1)) if (!isWeekend(k)) work++;
    const cap = work * crews.length, util = cap ? 100 * days.filter((s) => !isWeekend(s.date)).length / cap : null;
    const allFuture = new Set(sched.filter((s) => s.date >= dayKey()).map((s) => String(s.jobNumber || "").trim().toLowerCase()));
    const unsched = S.jobBook.filter((j) => (j.status || "open") === "open" && !allFuture.has(String(j.jobNumber).trim().toLowerCase()));
    const subs = S.subJobs.filter((j) => sjOpen(j) && prIn(j.startDate, x.a, x.b));
    const byCrew = crews.map((c) => { const n = days.filter((s) => s.crewId === c.id && !isWeekend(s.date)).length; return { label: c.name, v: work ? 100 * n / work : 0, sub: `${n} of ${work} working days booked`, crew: c.id }; }).sort((p, q) => p.v - q.v);
    const ins = [];
    const free = byCrew.filter((c) => c.v < 50); if (free.length) ins.push(`${free.map((c) => c.label).join(", ")} ${free.length === 1 ? "is" : "are"} less than half booked in this window.`);
    if (unsched.length) ins.push(`${unsched.length} open job${unsched.length === 1 ? "" : "s"} (${money(prSum(unsched, (j) => j.value), 0)}) ${unsched.length === 1 ? "isn't" : "aren't"} on the schedule yet. The oldest was sold ${fmtDay(unsched.map(jbSold).sort()[0], { month: "short", day: "numeric", year: "numeric" })}.`);
    if (subs.length) ins.push(`${subs.length} subcontractor job${subs.length === 1 ? "" : "s"} start${subs.length === 1 ? "s" : ""} in this window.`);
    return {
      kpis: [{ label: "Crew-days booked", v: days.length, p: null, f: "num" }, { label: "Jobs scheduled", v: jobsIn.size, p: null, f: "num" }, { label: "Value scheduled", v: val, p: null, f: "money0" },
        { label: "Crew load", v: util, p: null, f: "pct", hint: `of ${cap} crew working days` }, { label: "Open jobs not scheduled", v: unsched.length, p: null, f: "num", hint: money(prSum(unsched, (j) => j.value), 0) }],
      insights: ins,
      trend: { title: "Crew-days booked", f: "num", series: [{ name: "Crew-days", vals: x.buckets.map((bk) => days.filter((s) => prBucketOf(s.date, x.g) === bk.k).length) }], extra: (i) => { const ks = new Set(days.filter((s) => prBucketOf(s.date, x.g) === x.buckets[i].k).map((s) => s.jobNumber)); return `${ks.size} job${ks.size === 1 ? "" : "s"}`; } },
      bars: [{ title: "Crew load (least booked first)", f: "pct", rows: byCrew, by: "crew", keepOrder: true, max: 100 },
        { title: "Days by type of job", f: "num", rows: prGroupBy(days, (s) => s.type || (book(s.jobNumber) || {}).type || "Other", (s) => s.type || (book(s.jobNumber) || {}).type || "Other").map((g) => ({ label: g.label, v: g.items.length, type: g.key })), by: "type" }],
      tables: [{ title: "Booked", cols: [["first", "Starts"], ["last", "Ends"], ["crew", "Crew"], ["jobNumber", "Job #"], ["customer", "Customer"], ["type", "Type"], ["address", "Address"], ["n", "Days", "num"]],
        rows: runs.map((r) => ({ first: r.first, last: r.last, crew: prCrewName(r.crewId), jobNumber: r.jobNumber || "", customer: r.s.customer || (book(r.jobNumber) || {}).customer || "", type: r.s.type || (book(r.jobNumber) || {}).type || "", address: r.s.address || (book(r.jobNumber) || {}).address || "", n: r.n, _crew: r.crewId, _type: r.s.type || (book(r.jobNumber) || {}).type || "Other" })), sort: ["first", 1], open: () => go("schedule") },
        { title: "Open jobs not on the schedule", cols: [["jobNumber", "Job #"], ["customer", "Customer"], ["type", "Type"], ["value", "Value", "money"], ["days", "Days of work", "num1"], ["sold", "Sold / created"]],
          rows: unsched.map((j) => ({ jobNumber: j.jobNumber, customer: j.customer || "", type: j.type || "", value: num(j.value), days: jbDays(j.value), sold: jbSold(j), _type: j.type || "Other" })), sort: ["sold", 1] },
        subs.length ? { title: "Subcontractor jobs starting", cols: [["start", "Starts"], ["sub", "Subcontractor"], ["job", "Job"], ["amount", "Price", "money"]], rows: subs.map((j) => ({ start: j.startDate, sub: j.subName || "", job: sjLabel(j), amount: j.amount != null ? num(j.amount) : null })), sort: ["start", 1] } : null].filter(Boolean),
      note: "From the Job Schedule and the Job List. Crew load is booked weekdays ÷ (crews × weekdays in the window).",
    };
  },
};

// ---- Drawing
const PR_SVG = "http://www.w3.org/2000/svg";
const prMk = (t, a) => { const e = document.createElementNS(PR_SVG, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
function prTicks(max, whole) { const raw = Math.max(whole ? 0.25 : 1e-9, max) / 4, mag = Math.pow(10, Math.floor(Math.log10(raw))); let step = (whole ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).map((m) => m * mag).find((s) => s >= raw); if (whole) step = Math.max(1, step); const n = Math.max(1, Math.ceil(max / step)); return { step, n, top: step * n }; }
function prAxisFmt(f, v) { if (f === "money0" || f === "money") return v >= 1e6 ? "$" + (v / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : v >= 1e4 ? "$" + Math.round(v / 1e3) + "K" : "$" + Math.round(v).toLocaleString("en-CA"); if (f === "pct") return Math.round(v) + "%"; if (f === "h") return Math.round(v * 10) / 10 + " h"; return v >= 1e4 ? Math.round(v / 1e3) + "K" : (Math.round(v * 10) / 10).toLocaleString("en-CA"); }
// Columns over time. One series, or several stacked / side by side. Hover or tap shows the values.
function prColumns(box, tr, buckets) {
  const W = Math.max(300, box.clientWidth || 640), H = 230, pl = 52, pr = 10, pt = 14, pb = 28;
  const series = tr.series, n = buckets.length, stacked = tr.stacked && series.length > 1, side = !tr.stacked && series.length > 1;
  const totals = buckets.map((_, i) => (stacked ? series.reduce((s, x) => s + Math.max(0, x.vals[i] || 0), 0) : Math.max(...series.map((x) => x.vals[i] || 0))));
  const T = prTicks(Math.max(1e-9, ...totals) || 1, tr.f === "num"); const y = (v) => pt + (H - pt - pb) * (1 - v / T.top);
  const band = (W - pl - pr) / n, groupW = Math.min(side ? 34 : 24, band * 0.7), bw = side ? Math.max(2, (groupW - 2 * (series.length - 1)) / series.length) : groupW;
  const svg = prMk("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "aria-label": tr.title });
  for (let i = 0; i <= T.n; i++) { const v = T.step * i, yy = y(v); svg.append(prMk("line", { x1: pl, x2: W - pr, y1: yy, y2: yy, class: "pr-grid" })); const t = prMk("text", { x: pl - 6, y: yy + 4, class: "pr-ax", "text-anchor": "end" }); t.textContent = prAxisFmt(tr.f, v); svg.append(t); }
  const every = Math.ceil(n / Math.max(2, Math.floor((W - pl - pr) / 58)));
  buckets.forEach((bk, i) => { if (i % every) return; const t = prMk("text", { x: pl + band * (i + 0.5), y: H - 8, class: "pr-ax", "text-anchor": "middle" }); t.textContent = bk.short; svg.append(t); });
  const bar = (x0, y0, w, hgt, cls, round) => { if (hgt <= 0.3) return null; const r = Math.min(4, w / 2, hgt);
    const d = round ? `M${x0},${y0 + hgt} V${y0 + r} Q${x0},${y0} ${x0 + r},${y0} H${x0 + w - r} Q${x0 + w},${y0} ${x0 + w},${y0 + r} V${y0 + hgt} Z` : `M${x0},${y0 + hgt} V${y0} H${x0 + w} V${y0 + hgt} Z`;
    return prMk("path", { d, class: "pr-bar " + cls }); };
  const hits = [];
  buckets.forEach((bk, i) => { const cx = pl + band * (i + 0.5);
    if (stacked) { let acc = 0; const segs = series.map((s, si) => ({ s, si, v: Math.max(0, s.vals[i] || 0) })).filter((z) => z.v > 0); segs.forEach((z, j) => { const y1 = y(acc + z.v), y0 = y(acc); const p = bar(cx - bw / 2, y1, bw, Math.max(0, y0 - y1 - (j ? 2 : 0)), z.s.cls || "s-" + (z.si + 1), j === segs.length - 1); if (p) svg.append(p); acc += z.v; }); }
    else series.forEach((s, si) => { const v = Math.max(0, s.vals[i] || 0); const x0 = side ? cx - groupW / 2 + si * (bw + 2) : cx - bw / 2; const p = bar(x0, y(v), bw, y(0) - y(v), s.cls || (series.length > 1 ? "s-" + (si + 1) : "s-main"), true); if (p) svg.append(p); });
    const hit = prMk("rect", { x: pl + band * i, y: pt, width: band, height: H - pt - pb, class: "pr-hit" }); hits.push(hit); svg.append(hit); });
  svg.append(prMk("line", { x1: pl, x2: W - pr, y1: y(0), y2: y(0), class: "pr-base" }));
  const tip = h("div", { class: "pr-tip", hidden: "" });
  const show = (i) => { hits.forEach((x, j) => x.classList.toggle("on", j === i)); tip.hidden = false;
    tip.replaceChildren(...[el("b", null, buckets[i].long), ...series.map((s, si) => h("span", {}, series.length > 1 ? el("i", "pr-key " + (s.cls || "s-" + (si + 1))) : null, `${series.length > 1 ? s.name + ": " : ""}${prFmt(tr.f, s.vals[i] || 0)}`)),
      stacked ? el("span", "pr-tip-tot", "Total: " + prFmt(tr.f, totals[i])) : null, tr.extra ? el("span", "pr-tip-x", tr.extra(i)) : null].filter(Boolean));
    const r = svg.getBoundingClientRect(), cx = (pl + band * (i + 0.5)) * r.width / W; tip.style.left = Math.min(Math.max(cx - 80, 0), Math.max(0, r.width - 170)) + "px"; };
  hits.forEach((x, i) => { x.addEventListener("pointerenter", () => show(i)); x.addEventListener("pointerdown", () => show(i)); });
  svg.addEventListener("pointerleave", () => { tip.hidden = true; hits.forEach((x) => x.classList.remove("on")); });
  box.replaceChildren(svg, tip);
}
function prLegend(series) { return series.length > 1 ? h("div", { class: "pr-legend" }, ...series.map((s, si) => h("span", {}, el("i", "pr-key " + (s.cls || "s-" + (si + 1))), s.name))) : null; }
// Horizontal bars: label, value at the end, tap to filter the table.
function prBarList(b, onPick, picked) {
  const rows = (b.keepOrder ? b.rows.slice() : b.rows.slice().sort((p, q) => Math.abs(q.v) - Math.abs(p.v))).filter((r) => r.v != null);
  const max = b.max || Math.max(1e-9, ...rows.map((r) => Math.abs(r.v)));
  const all = S.prAll && S.prAll[b.title], show = all ? rows : rows.slice(0, 8);
  const sec = h("section", { class: "pr-card" }, el("h3", "pr-ct", b.title));
  if (!rows.length) { sec.append(h("p", { class: "note", text: "Nothing in this period." })); return sec; }
  sec.append(h("div", { class: "pr-bars" }, ...show.map((r) => { const key = b.by && r[b.by] != null ? String(r[b.by]) : null; const on = key != null && picked && picked.by === b.by && picked.key === key;
    return h(key != null ? "button" : "div", Object.assign({ class: "pr-brow" + (on ? " on" : "") + (r.v < 0 ? " neg" : "") }, key != null ? { type: "button", onclick: () => onPick(on ? null : { by: b.by, key, label: r.label }), "aria-pressed": String(on) } : {}),
      h("div", { class: "pr-btop" }, el("span", "pr-bl", r.label || "—"), el("b", null, prFmt(b.f, r.v))),
      h("div", { class: "pr-track" }, h("span", { style: `width:${Math.max(r.v ? 1.5 : 0, Math.min(100, 100 * Math.abs(r.v) / max))}%` })), r.sub ? el("small", null, r.sub) : null); })));
  if (rows.length > 8) sec.append(h("button", { class: "linkish", type: "button", onclick: () => { S.prAll = Object.assign({}, S.prAll, { [b.title]: !all }); render(); } }, all ? "Show top 8" : `Show all ${rows.length}`));
  return sec;
}
const PR_DRILL = { crew: "_crew", person: "_person", type: "_type", job: "_job", ck: "_ck", truck: "_truck", reason: "_reasons" };
function prTable(t, idx, drill) {
  const st = S.prSort && S.prSort[t.title] || t.sort || [t.cols[0][0], 1];
  let rows = t.rows.slice();
  if (drill && idx === 0) { const f = PR_DRILL[drill.by]; if (f && rows.some((r) => f in r)) rows = rows.filter((r) => (Array.isArray(r[f]) ? r[f].map(String).includes(drill.key) : String(r[f] ?? "") === drill.key)); }
  const [sk, sd] = st; rows.sort((p, q) => { const a = p[sk], b = q[sk]; if (a == null && b == null) return 0; if (a == null) return 1; if (b == null) return -1; return (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true })) * sd; });
  const fmtCell = (c, v) => { const f = c[2]; if (v == null || v === "") return ""; if (f === "money") return money(v); if (f === "pct") return prPct(v); if (f === "num1") return (Math.round(num(v) * 10) / 10).toLocaleString("en-CA"); if (f === "num") return prN(v); if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return fmtDay(v, { month: "short", day: "numeric", year: "numeric" }); return String(v); };
  const lim = S.prRows && S.prRows[t.title] ? rows.length : 50;
  const sec = h("section", { class: "pr-card pr-tcard" }, h("div", { class: "pr-thead" }, el("h3", "pr-ct", `${t.title} (${rows.length})`),
    h("button", { class: "secondary pr-dl no-print", type: "button", onclick: () => shareFile(`${(PR_TYPES.find((p) => p.key === S.prType) || {}).key || "report"}-${t.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${prRange(S.prSt).a}.csv`, toCsv([t.cols.map((c) => c[1])].concat(rows.map((r) => t.cols.map((c) => (r[c[0]] == null ? "" : typeof r[c[0]] === "number" ? Math.round(r[c[0]] * 100) / 100 : r[c[0]]))))), "text/csv") }, "Download")));
  if (!rows.length) { sec.append(h("p", { class: "note", text: "Nothing to show." })); return sec; }
  const table = h("table", { class: "pr-table" }, h("thead", {}, h("tr", {}, ...t.cols.map((c) => h("th", { class: c[2] ? "n" : "", "aria-sort": c[0] === sk ? (sd > 0 ? "ascending" : "descending") : null },
    h("button", { type: "button", onclick: () => { S.prSort = Object.assign({}, S.prSort, { [t.title]: [c[0], c[0] === sk ? -sd : c[2] ? -1 : 1] }); render(); } }, c[1], c[0] === sk ? el("span", "pr-arr", sd > 0 ? "▲" : "▼") : null))))),
    h("tbody", {}, ...rows.slice(0, lim).map((r) => h("tr", t.open ? { class: "pr-open", onclick: () => t.open(r) } : {}, ...t.cols.map((c) => h("td", { class: c[2] ? "n" : "", text: fmtCell(c, r[c[0]]) }))))));
  sec.append(h("div", { class: "pr-tscroll" }, table));
  if (rows.length > 50) sec.append(h("button", { class: "linkish no-print", type: "button", onclick: () => { S.prRows = Object.assign({}, S.prRows, { [t.title]: !S.prRows?.[t.title] }); render(); } }, lim < rows.length ? `Show all ${rows.length} rows` : "Show fewer"));
  return sec;
}
function prKpi(k, compare) {
  const d = compare ? prDelta(k.v, k.p) : null, show = k.show || ((v) => prFmt(k.f, v));
  let cls = "flat", arrow = "";
  if (d != null && Math.abs(d) >= 0.5) { arrow = d > 0 ? "▲" : "▼"; cls = !k.good || k.good === "none" ? "flat" : (d > 0) === (k.good === "up") ? "good" : "bad"; }
  return h("div", { class: "pr-kpi" }, el("div", "pr-kl", k.label), el("div", "pr-kv", show(k.v)),
    compare && k.p != null ? h("div", { class: "pr-kd " + cls }, d == null ? el("span", null, `was ${show(k.p)}`) : h("span", {}, arrow ? el("b", null, `${arrow} ${Math.abs(Math.round(d))}%`) : el("b", null, "No change"), ` vs ${show(k.p)}`)) : k.hint ? el("div", "pr-kd flat", k.hint) : null);
}
function renderProdReports(view) {
  $("viewTitle").textContent = "Production reports";
  view.replaceChildren();
  if (!S.prType) S.prType = prefs.get("prType", "closed");
  const T = PR_TYPES.find((p) => p.key === S.prType) || PR_TYPES[0];
  if (!S.prSt) S.prSt = { range: prefs.get("prRange", "month"), crew: "", group: "auto" };
  const st = S.prSt; const opts = T.future ? PR_FUTURE : PR_PAST;
  if (!opts.some((o) => o[0] === st.range)) st.range = T.future ? "n30" : "month";
  // Report picker
  const pick = h("div", { class: "pr-types no-print", role: "tablist" }, ...PR_TYPES.map((p) => h("button", { class: "pr-type", type: "button", role: "tab", "aria-selected": String(p.key === T.key), onclick: () => { S.prType = p.key; prefs.set("prType", p.key); S.prDrill = null; render(); window.scrollTo(0, 0); } }, el("span", "pr-tic", p.ic), el("span", null, p.name))));
  view.append(pick);
  // Filters
  const R = prRange(st), g = prGroup(st, R.n);
  const rangeSel = h("select", { "aria-label": "Dates" }, ...opts.map(([k, l]) => h("option", { value: k, selected: st.range === k }, l)));
  rangeSel.addEventListener("change", () => { st.range = rangeSel.value; if (st.range === "custom") { st.from = R.a; st.to = R.b; } else prefs.set("prRange", st.range); S.prDrill = null; render(); });
  const crewSel = h("select", { "aria-label": "Crew" }, h("option", { value: "" }, "All crews"), ...S.crews.filter((c) => c.active !== false).sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true })).map((c) => h("option", { value: c.id, selected: st.crew === c.id }, c.name)));
  crewSel.addEventListener("change", () => { st.crew = crewSel.value; S.prDrill = null; render(); });
  const grpSel = h("select", { "aria-label": "Group by" }, ...[["auto", "Auto"], ["day", "By day"], ["week", "By week"], ["month", "By month"]].map(([k, l]) => h("option", { value: k, selected: (st.group || "auto") === k }, l)));
  grpSel.addEventListener("change", () => { st.group = grpSel.value; render(); });
  const bar = h("div", { class: "pr-filters no-print" }, h("label", {}, el("small", null, "Dates"), rangeSel));
  if (st.range === "custom") { const f = inp("date", R.a), t = inp("date", R.b); f.addEventListener("change", () => { st.from = f.value; render(); }); t.addEventListener("change", () => { st.to = t.value; render(); }); bar.append(h("label", {}, el("small", null, "From"), f), h("label", {}, el("small", null, "To"), t)); }
  bar.append(h("label", {}, el("small", null, "Crew"), crewSel), h("label", {}, el("small", null, "Chart"), grpSel),
    h("div", { class: "pr-fbtns" }, h("button", { class: "secondary", type: "button", onclick: () => window.print() }, "Print / PDF")));
  view.append(bar);
  const head = h("div", { class: "pr-head" }, h("div", {}, h("h2", { class: "pr-title", text: T.name }), el("div", "pr-sub", `${prFmtRange(R.a, R.b)}${st.crew ? " · " + prCrewName(st.crew) : ""}${T.future ? "" : " · compared with " + prFmtRange(R.pa, R.pb)}`)));
  view.append(h("div", { class: "print-only" }, h("p", { text: "ProCore Foundation Repair Systems · printed " + new Date().toLocaleString("en-CA") })), head);
  const ctx = Object.assign({ g, crew: st.crew, crewOk: (id) => !st.crew || id === st.crew, buckets: prBuckets(R.a, R.b, g) }, R);
  let rep;
  try { rep = PR_BUILD[T.key](ctx); } catch (e) { console.error(e); view.append(h("p", { class: "error", text: "Couldn't build this report. " + e.message })); return; }
  const err = [...prCache.values()].find((c) => c.err);
  if (err) view.append(h("p", { class: "error", text: "Couldn't load some data: " + err.err }));
  if (rep.loading) { view.append(h("p", { class: "status", text: "Loading…" })); return; }
  if (rep.actions) view.append(h("div", { class: "btn-row pr-acts no-print" }, ...rep.actions.map(([l, fn], i) => h("button", { class: i ? "secondary" : "primary", type: "button", onclick: fn }, l))));
  view.append(h("div", { class: "pr-kpis" }, ...rep.kpis.map((k) => prKpi(k, !T.future))));
  if (rep.insights && rep.insights.length) view.append(h("section", { class: "pr-card pr-ins" }, el("h3", "pr-ct", "Highlights"), h("ul", {}, ...rep.insights.map((s) => h("li", { text: s })))));
  const tr = rep.trend, chart = h("div", { class: "pr-chart" });
  const total = tr.series.reduce((n, s) => n + s.vals.reduce((p, q) => p + Math.abs(q || 0), 0), 0);
  view.append(h("section", { class: "pr-card pr-trend" }, h("div", { class: "pr-thead" }, h("div", {}, el("h3", "pr-ct", tr.title), el("small", "pr-cs", { day: "By day", week: "By week", month: "By month" }[g])), prLegend(tr.series)),
    total ? chart : h("p", { class: "note", text: "Nothing in this period." })));
  if (total) requestAnimationFrame(() => prColumns(chart, tr, ctx.buckets));
  const onPick = (d) => { S.prDrill = d; render(); const t = document.querySelector(".pr-tcard"); if (d && t) t.scrollIntoView({ behavior: "smooth", block: "start" }); };
  if (rep.bars && rep.bars.length) view.append(h("div", { class: "pr-bgrid" }, ...rep.bars.map((b) => prBarList(b, onPick, S.prDrill))));
  if (S.prDrill) view.append(h("div", { class: "pr-drill no-print" }, el("span", null, `Showing only: ${S.prDrill.label}`), h("button", { class: "linkish", type: "button", onclick: () => onPick(null) }, "Show all")));
  (rep.tables || []).forEach((t, i) => view.append(prTable(t, i, S.prDrill)));
  if (rep.note) view.append(h("p", { class: "note pr-note", text: rep.note }));
}

// ---- Fuel fill-ups (fuelLogs): crews log them from My Truck, the office adds or imports them.
function openFuelForm(t, x) {
  const office = isAdmin();
  const trucks = S.trucks.filter((y) => y.active !== false || (x && x.truckId === y.id));
  const truck = h("select", {}, h("option", { value: "" }, "Choose a truck"), ...trucks.map((y) => h("option", { value: y.id, selected: (x ? x.truckId : t && t.id) === y.id }, y.name)));
  const date = inp("date", x ? x.date : dayKey(), { max: dayKey() }), litres = inp("number", x ? x.litres : "", { min: "0", step: "0.01", inputmode: "decimal", placeholder: "L" });
  const cost = inp("number", x ? x.cost : "", { min: "0", step: "0.01", inputmode: "decimal", placeholder: "$" }), odo = inp("number", x && x.odometer != null ? x.odometer : "", { min: "0", step: "1", inputmode: "numeric", placeholder: "km (optional)" });
  const note = inp("text", x ? x.note || "" : "", { maxlength: "120", placeholder: "Station, receipt # (optional)" });
  const err = h("div", { class: "error", hidden: "" });
  openSheet([h("h2", { text: x ? "Fill-up" : "Log a fill-up" }), x ? h("p", { class: "note", text: `${x.name || ""}${x.source === "import" ? " · from fuel card import" : ""}` }) : null,
    h("div", { class: "fields" }, t && !office ? null : field("Truck", truck, "full"), field("Date", date), field("Litres", litres), field("Total cost (CAD $, tax in)", cost), field("Odometer", odo), field("Note", note, "full")), err,
    h("div", { class: "actions" }, x && office ? h("button", { class: "danger", type: "button", onclick: async () => { if (!confirm("Delete this fill-up?")) return; try { await fb.deleteDoc(ref("fuelLogs", x.id)); prForget("fuelLogs"); closeSheet(); render(); } catch (e) { toast(errText(e)); } } }, "Delete") : null,
      h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"),
      h("button", { class: "primary", type: "button", onclick: async (ev) => {
        const tr = S.trucks.find((y) => y.id === (t && !office ? t.id : truck.value));
        const fail = (m) => { err.textContent = m; err.hidden = false; };
        if (!tr) return fail("Choose the truck."); if (!(num(litres.value) > 0)) return fail("Enter the litres."); if (!(num(cost.value) > 0)) return fail("Enter the total cost.");
        const btn = ev.currentTarget; btn.disabled = true;
        const crew = S.crews.find((c) => c.truckId === tr.id);
        const data = { date: date.value || dayKey(), truckId: tr.id, truckName: tr.name, crewId: crew ? crew.id : "", litres: Math.round(num(litres.value) * 100) / 100, cost: Math.round(num(cost.value) * 100) / 100, odometer: optNum(odo.value), note: note.value.trim(), updatedAt: Date.now() };
        try {
          if (x) await fb.updateDoc(ref("fuelLogs", x.id), data);
          else await fb.setDoc(newRef("fuelLogs"), Object.assign(data, { uid: S.user.uid, name: S.me.name, source: "app", createdAt: Date.now() }));
          prForget("fuelLogs"); closeSheet(); toast(x ? "Saved" : `Fill-up logged: ${data.litres} L, ${money(data.cost)}`); render();
        } catch (e) { btn.disabled = false; fail(errText(e)); }
      } }, "Save"))]);
}
// Fuel card statement (CSV): a date, litres and amount column; the truck from a vehicle/unit column or the card's fuel tag (Employees).
async function importFuelCsv(file) {
  let rows; try { rows = parseCsv((await file.text()).replace(/^﻿/, "")); } catch (e) { toast("Couldn't read that file."); return; }
  if (rows.length < 2) { toast("That file has no rows."); return; }
  const head = rows[0].map((x) => String(x).toLowerCase().trim()); const colI = (...p) => head.findIndex((x) => p.some((r) => r.test(x)));
  const C = { date: colI(/date/), litres: colI(/lit|qty|quantity|volume|^l$/), cost: colI(/amount|total|cost|\$/), odo: colI(/odo|km|mileage/), unit: colI(/vehicle|unit|truck|plate/), tag: colI(/card|tag|driver|fuel id/), station: colI(/site|station|location|merchant/) };
  if (C.date < 0 || C.litres < 0 || C.cost < 0) { toast("The file needs Date, Litres and Amount columns.", 4000); return; }
  const normDate = (s) => { s = String(s).trim(); let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`; m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/); if (m) { const y = m[3].length === 2 ? "20" + m[3] : m[3]; const a = +m[1], b = +m[2]; const [mo, d] = a > 12 ? [b, a] : [a, b]; return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`; } const d = new Date(s); return isNaN(d) ? "" : dayKey(d); };
  const findTruck = (u, tg) => { const s = String(u || "").trim().toLowerCase(); let tr = s && S.trucks.find((y) => [y.name, y.plate, y.unit].filter(Boolean).some((z) => String(z).toLowerCase() === s || String(z).toLowerCase().includes(s) || s.includes(String(z).toLowerCase()))); if (tr) return { tr };
    const e = tg && S.employees.find((y) => y.gasTag && String(y.gasTag).trim().toLowerCase() === String(tg).trim().toLowerCase()); const crew = e && S.crews.find((c) => c.id === e.crewId); tr = crew && S.trucks.find((y) => y.id === crew.truckId); return { tr, e }; };
  const plan = rows.slice(1).map((r) => { const g = (k) => (C[k] >= 0 ? r[C[k]] : ""); const f = findTruck(g("unit"), g("tag"));
    return { date: normDate(g("date")), litres: Math.abs(num(String(g("litres")).replace(/[^\d.-]/g, ""))), cost: Math.abs(num(String(g("cost")).replace(/[^\d.-]/g, ""))), odometer: g("odo") !== "" ? Math.round(num(String(g("odo")).replace(/[^\d.]/g, ""))) || null : null, tr: f.tr, e: f.e, station: String(g("station") || "").trim(), raw: [g("unit"), g("tag")].filter(Boolean).join(" · ") }; })
    .filter((p) => p.date && p.litres > 0);
  if (!plan.length) { toast("No fill-ups found in that file."); return; }
  const miss = plan.filter((p) => !p.tr).length;
  openSheet([h("h2", { text: "Import fuel card statement" }),
    h("div", { class: "summary cl-sum" }, h("div", {}, el("div", "k", "Fill-ups"), el("div", "v", String(plan.length))), h("div", {}, el("div", "k", "Litres"), el("div", "v", prN(prSum(plan, (p) => p.litres)))), h("div", {}, el("div", "k", "Cost"), el("div", "v", money(prSum(plan, (p) => p.cost), 0)))),
    miss ? h("p", { class: "note warn-note", text: `${miss} row${miss === 1 ? "" : "s"} couldn't be matched to a truck (by vehicle/unit, or the fuel tag on an employee and their crew's truck). They're imported with no truck.` }) : null,
    h("div", { class: "rows" }, ...plan.slice(0, 60).map((p) => h("div", { class: "row cl-hrow" }, h("span", { class: "sds-row-main" }, el("b", null, `${fmtDay(p.date, { month: "short", day: "numeric", year: "numeric" })} · ${p.tr ? p.tr.name : "No truck"}`), el("small", null, [`${p.litres} L`, money(p.cost), p.odometer ? fmtKm(p.odometer) : "", p.raw].filter(Boolean).join(" · ")))))),
    plan.length > 60 ? h("p", { class: "note", text: `…and ${plan.length - 60} more.` }) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const btn = ev.currentTarget; btn.disabled = true; const now = Date.now();
      try {
        for (let i = 0; i < plan.length; i += 400) { const b = fb.writeBatch(db); plan.slice(i, i + 400).forEach((p) => { const crew = p.tr && S.crews.find((c) => c.truckId === p.tr.id);
          b.set(newRef("fuelLogs"), { date: p.date, truckId: p.tr ? p.tr.id : "", truckName: p.tr ? p.tr.name : "", crewId: crew ? crew.id : "", litres: Math.round(p.litres * 100) / 100, cost: Math.round(p.cost * 100) / 100, odometer: p.odometer, note: p.station, uid: p.e && p.e.userUid ? p.e.userUid : "", name: p.e ? p.e.name : "", source: "import", createdAt: now, createdBy: S.me.name }); }); await b.commit(); }
        prForget("fuelLogs"); closeSheet(); toast(`Imported ${plan.length} fill-ups`); render();
      } catch (e) { btn.disabled = false; toast(errText(e), 5000); }
    } }, `Import ${plan.length}`))]);
}
// ---- Banked hours on an employee (admin-only, like pay).
function openBankPick() {
  const emps = S.employees.filter((e) => e.active !== false);
  const sel = h("select", {}, h("option", { value: "" }, "Choose an employee"), ...emps.map((e) => h("option", { value: e.id }, e.name)));
  openSheet([h("h2", { text: "Banked hours" }), h("div", { class: "fields" }, field("Employee", sel, "full")),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { const e = emps.find((y) => y.id === sel.value); if (!e) return toast("Choose an employee."); openLogForm(e, "bank", null); } }, "Next"))]);
}
const BANK_TYPES = [["bank", "Banked (worked extra)"], ["use", "Used as time off"], ["payout", "Paid out"]];
const bankBalance = (e) => (e.bank || []).reduce((n, y) => n + (y.type === "bank" ? 1 : -1) * num(y.hours), 0);

/* ================================================================
   Barcode scanner + product lookup
   ================================================================ */
let scanner = null, scanDone = null;
async function stopScanner() {
  const s = scanner; scanner = null;
  if (s) { try { await s.stop(); } catch (e) {} try { s.clear(); } catch (e) {} }
  $("scanner").hidden = true;
}
async function openScanner(onCode) {
  if (!window.Html5Qrcode) { toast("Scanner is still loading. Try again in a moment."); return; }
  scanDone = onCode;
  $("scanMsg").textContent = "Point the camera at a barcode.";
  $("scanner").hidden = false;
  const FMT = window.Html5QrcodeSupportedFormats;
  const formats = ["EAN_13", "EAN_8", "UPC_A", "UPC_E", "CODE_128", "CODE_39", "CODE_93", "ITF", "CODABAR", "QR_CODE", "DATA_MATRIX"].map((k) => FMT[k]).filter((v) => v != null);
  try {
    scanner = new window.Html5Qrcode("reader", { formatsToSupport: formats, verbose: false, experimentalFeatures: { useBarCodeDetectorIfSupported: true } });
    await scanner.start({ facingMode: "environment" }, { fps: 12, qrbox: (w, hh) => ({ width: Math.floor(w * 0.85), height: Math.floor(Math.min(w, hh) * 0.5) }) },
      async (text) => {
        if (!scanner) return;
        if (navigator.vibrate) navigator.vibrate(60);
        const done = scanDone; scanDone = null;
        await stopScanner();
        if (done) done(String(text).trim());
      }, () => {});
  } catch (err) {
    const msg = String((err && (err.name || err.message)) || err);
    $("scanMsg").textContent = /NotAllowed|Permission/i.test(msg)
      ? "Camera access is blocked. On your iPhone go to Settings > Privacy & Security > Camera (or Settings > Safari > Camera) and allow it, then try again."
      : "Couldn't start the camera. Close other apps using it and try again.";
    scanner = null;
  }
}
$("scanClose").onclick = () => { scanDone = null; stopScanner(); };
const findByCode = (code) => S.items.find((i) => i.barcode === code) || S.items.find((i) => i.sku && i.sku === code);

// UPCitemdb free tier: 100 lookups/day, good coverage of tools and hardware. Only the barcode number is sent.
const lookupCache = new Map();
const clean = (s, max) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, max);
async function lookupProduct(code) {
  if (!/^\d{8,14}$/.test(code)) return { found: false, reason: "notRetail" };
  if (lookupCache.has(code)) return lookupCache.get(code);
  if (navigator.onLine === false) return { error: "offline" };
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch("https://api.upcitemdb.com/prod/trial/lookup?upc=" + encodeURIComponent(code), { signal: ctrl.signal, headers: { Accept: "application/json" } });
    if (res.status === 429) return { error: "limit" };
    const data = await res.json().catch(() => ({}));
    const item = data && Array.isArray(data.items) && data.items[0];
    let out;
    if (!res.ok && !item) out = res.status === 400 || res.status === 404 ? { found: false } : { error: "service" };
    else if (!item || !item.title) out = { found: false };
    else {
      const cat = String(item.category || "").split(">").map((s) => s.trim()).filter(Boolean);
      const img = (Array.isArray(item.images) ? item.images : []).find((u) => typeof u === "string" && /^https:\/\//.test(u)) || "";
      out = { found: true, name: clean(item.title, 120), brand: clean(item.brand, 60), model: clean(item.model, 60), category: clean(cat[cat.length - 1] || "", 60), imageUrl: img };
    }
    lookupCache.set(code, out); return out;
  } catch (e) { return { error: navigator.onLine === false ? "offline" : "service" }; }
  finally { clearTimeout(t); }
}
async function fetchPhoto(url) {
  if (!url) return null;
  try {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(url, { mode: "cors", signal: ctrl.signal }); clearTimeout(t);
    if (!res.ok) return null;
    const blob = await res.blob(); if (!/^image\//.test(blob.type)) return null;
    return await shrinkImage(blob, 800);
  } catch (e) { return null; }
}
const lookupMsg = {
  offline: "You're offline, so the product couldn't be looked up. Type the name in, or scan again when you have signal.",
  limit: "The free lookup limit (100 a day) is used up. Type the name in, or try again tomorrow.",
  service: "The product lookup isn't responding right now. Type the name in, or try again later.",
  notFound: "Not found in the product database. That's common for bulk and contractor items. Type the name in, or search Google.",
  notRetail: "This isn't a store product barcode, so there's nothing to look up. Type the name in.",
};
let lookupRun = 0;
async function showNewCode(code) {
  const run = ++lookupRun;
  let preset = { barcode: code };
  const title = h("h2", { text: "New item" });
  const img = h("img", { class: "lookup-img", alt: "", hidden: true });
  const name = h("div", { class: "lookup-name", hidden: true }), sub = h("div", { class: "lookup-sub", hidden: true });
  const status = h("div", { class: "lookup-status", text: "Looking up product…" });
  const addBtn = h("button", { class: "primary", type: "button" }, "Add as new item");
  addBtn.onclick = () => { lookupRun++; closeSheet(); openItemForm(null, preset); if (preset.name) setTimeout(() => { $("f-qty").focus(); $("f-qty").select(); }, 60); };
  openSheet([title,
    h("div", { class: "scan-result" }, h("div", { class: "lookup" }, img, h("div", { class: "lookup-text" }, h("div", { class: "field-label", text: "Barcode" }), h("div", { class: "code", text: code }), name, sub)), status),
    h("a", { class: "web-search", href: "https://www.google.com/search?q=" + encodeURIComponent(code), target: "_blank", rel: "noopener" }, "Search this barcode on Google"),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => { lookupRun++; closeSheet(); } }, "Cancel"), addBtn)]);
  const r = await lookupProduct(code);
  if (run !== lookupRun) return;
  if (r.error) { status.textContent = lookupMsg[r.error]; return; }
  if (!r.found) { status.textContent = lookupMsg[r.reason || "notFound"]; return; }
  title.textContent = "Product found";
  name.textContent = r.name; name.hidden = false;
  const s = [r.brand, r.model && "Model " + r.model, r.category].filter(Boolean).join(" · ");
  if (s) { sub.textContent = s; sub.hidden = false; }
  if (r.imageUrl) { img.src = r.imageUrl; img.hidden = false; img.onerror = () => (img.hidden = true); }
  status.textContent = "Check the details on the next screen, then add how many you have.";
  addBtn.textContent = "Add this item";
  preset = { barcode: code, name: r.name, sku: r.model, category: r.category, notes: r.brand ? "Brand: " + r.brand : "" };
  fetchPhoto(r.imageUrl).then((p) => { if (run === lookupRun && p) preset.photo = p; });
}
$("scanBtn").onclick = () => openScanner((code) => {
  const hit = findByCode(code);
  if (hit) { openItemDetail(hit.id); return; }
  if (isStaff()) showNewCode(code);
  else toast("That barcode isn't in the stockroom inventory.", 3500);
});
$("formScanBtn").onclick = () => openScanner(async (code) => {
  $("f-barcode").value = code;
  const hit = findByCode(code);
  if (hit && hit.id !== S.editing) { toast("Heads up: " + (hit.name || "another item") + " already has this barcode."); return; }
  if (S.editing || $("f-name").value.trim()) return;
  toast("Looking up product…");
  const r = await lookupProduct(code);
  if ($("itemSheet").hidden || $("f-barcode").value !== code || $("f-name").value.trim()) return;
  if (!r.found) { toast(r.error ? lookupMsg[r.error] : "Not found in the product database. Type the name in."); return; }
  $("f-name").value = r.name;
  if (!$("f-sku").value && r.model) $("f-sku").value = r.model;
  if (!$("f-category").value && r.category) $("f-category").value = r.category;
  if (!$("f-notes").value && r.brand) $("f-notes").value = "Brand: " + r.brand;
  toast("Filled in from product lookup");
  if (!formPhoto) fetchPhoto(r.imageUrl).then((p) => { if (p && !formPhoto && !$("itemSheet").hidden) showPhoto(p); });
});

/* ================================================================
   Welcome splash: on opening the app, or coming back after 5+ minutes
   away. Logo, welcome with name and title, today's date; then it
   slides off to the left. Tap to skip.
   ================================================================ */
const SPLASH_AWAY_MS = 5 * 60e3;
const markActive = () => prefs.set("lastActive", String(Date.now()));
function showSplash() {
  if (!S.me || $("splash")) return;
  const fr = (navigator.language || "").toLowerCase().startsWith("fr");
  const titleText = () => { const crew = S.crews.find((c) => c.id === S.me.crewId); return [ROLE_LABEL[S.me.role] || "", crew ? crew.name : ""].filter(Boolean).join(" · "); };
  const title = titleText();
  const date = new Date().toLocaleDateString(fr ? "fr-CA" : "en-CA", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const box = h("div", { id: "splash", class: "splash", role: "status", "aria-live": "polite" },
    h("div", { class: "splash-inner" },
      h("img", { class: "splash-logo", src: "brand/procore-logo-white.png", alt: "ProCore Foundation Repair Systems", width: "480", height: "119" }),
      el("div", "splash-app", "Toolkit"),
      el("div", "splash-rule"),
      el("div", "splash-welcome", fr ? "Bienvenue," : "Welcome,"),
      el("div", "splash-name", S.me.name || ""),
      title ? h("div", { class: "splash-title", id: "splashTitle" }, title) : null,
      el("div", "splash-date", date.charAt(0).toUpperCase() + date.slice(1))));
  let gone = false;
  const leave = () => {
    if (gone) return; gone = true;
    box.classList.add("leave");
    const done = () => box.remove();
    box.addEventListener("transitionend", done, { once: true });
    setTimeout(done, 900); // in case the transition event doesn't fire
  };
  box.addEventListener("click", leave);
  document.body.append(box);
  // Right after sign-in the crew list may still be loading: add the crew name when it arrives.
  if (S.me.crewId && !S.crews.some((c) => c.id === S.me.crewId)) {
    const t0 = Date.now();
    const iv = setInterval(() => { const t = $("splashTitle"); if (!t || Date.now() - t0 > 2000) return clearInterval(iv); const txt = titleText(); if (txt !== t.textContent) { t.textContent = txt; clearInterval(iv); } }, 100);
  }
  setTimeout(leave, 2200);
}
// Opening the app: splash if it's been 5+ minutes (or never). Coming back to it: same rule.
function maybeSplashOnOpen() {
  const last = num(prefs.get("lastActive", 0));
  if (!last || Date.now() - last >= SPLASH_AWAY_MS) showSplash();
  markActive();
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") { markActive(); return; }
  const last = num(prefs.get("lastActive", 0));
  if (S.me && !$("app").hidden && last && Date.now() - last >= SPLASH_AWAY_MS) showSplash();
  markActive();
});
window.addEventListener("pagehide", markActive);
setInterval(() => { if (document.visibilityState === "visible" && S.me) markActive(); }, 60e3);

/* ================================================================
   Desktop: keyboard shortcuts and installing as an app
   ================================================================ */
document.addEventListener("keydown", (e) => {
  const tag = (document.activeElement || {}).tagName || "";
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(tag);
  if (e.key === "Escape") {
    if (!$("scanner").hidden) { $("scanClose").click(); return; }
    if (!$("itemSheet").hidden) { closeItemForm(); return; }
    if (!$("sheet").hidden) { closeSheet(); return; }
    if (typing) document.activeElement.blur();
    return;
  }
  if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && $("sheet").hidden && !$("app").hidden) {
    const q = document.querySelector("#headerExtra input[type=search]");
    if (q) { e.preventDefault(); q.focus(); q.select(); }
  }
});
// Chrome and Edge (Windows, Mac, Android) offer "install"; we keep the offer for an Install button.
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; });
window.addEventListener("appinstalled", () => { installPrompt = null; toast("ProCore Toolkit installed. Open it from your Start menu, taskbar or Dock."); });
const runningAsApp = () => (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
function installButton() {
  if (runningAsApp()) return null;
  if (installPrompt) return h("button", { class: "primary", type: "button", style: "width:100%", onclick: async () => { const p = installPrompt; installPrompt = null; p.prompt(); try { await p.userChoice; } catch (e) {} closeSheet(); } }, "Install ProCore Toolkit on this device");
  return h("button", { class: "secondary", type: "button", style: "width:100%", onclick: () => openHelp("computer") }, "How to install ProCore Toolkit on this device");
}

/* ================================================================
   Start
   ================================================================ */
/* ================================================================
   Updates: the published version is in version.json. "Check for
   updates" (My account) and the "Update available" bar run the
   update screen: checking, downloading, installing, ready.
   ================================================================ */
let swReg = null, updating = false;
if ("serviceWorker" in navigator && (!EMU || new URLSearchParams(location.search).has("sw"))) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((reg) => { swReg = reg; }).catch(() => {});
  });
}
async function latestVersion() {
  const res = await fetch("version.json?t=" + Date.now(), { cache: "no-store" });
  if (!res.ok) throw new Error("status " + res.status);
  const v = await res.json();
  try { localStorage.setItem("stockroom.versionInfo", JSON.stringify(v)); } catch (e) {}
  return v;
}
function cachedVersionInfo() { try { return JSON.parse(localStorage.getItem("stockroom.versionInfo") || "null"); } catch (e) { return null; } }
const fmtRelDate = (d) => { const [y, m, dd] = String(d || "").split("-").map(Number); return y ? new Date(y, m - 1, dd).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : ""; };
function releaseCard(r, current) {
  return h("article", { class: "release" + (current ? " current" : "") },
    h("div", { class: "rel-head" }, h("div", {}, h("b", { text: `Version ${r.version}` }), r.title ? el("span", "rel-title", " · " + r.title) : null),
      current ? el("span", "tag ok", "You're on this") : el("span", "t2", fmtRelDate(r.date))),
    current ? el("div", "t2", fmtRelDate(r.date)) : null,
    h("ul", {}, ...(r.notes || []).map((n) => h("li", { text: String(n) }))));
}
// Patch notes: every release, newest first. Works offline from the last downloaded list.
async function openPatchNotes() {
  const draw = (info, offline) => {
    const rels = (info && Array.isArray(info.releases) ? info.releases : []).slice().sort((a, b) => num(b.version) - num(a.version));
    const newer = info && num(info.version) > APP_VERSION;
    openSheet([h("h2", { text: "Patch notes" }),
      newer ? h("button", { class: "reorder-banner", type: "button", onclick: () => { closeSheet(); runUpdater(); } }, h("span", {}, h("b", { text: `Version ${info.version} is available` }), el("span", "t2", "Tap to update")), el("span", "chev", "›")) : null,
      offline ? h("p", { class: "note", text: "You're offline. Showing the last list downloaded." }) : null,
      rels.length ? h("div", { class: "releases" }, ...rels.map((r) => releaseCard(r, num(r.version) === APP_VERSION))) : h("p", { class: "note", text: "Patch notes will appear here once the app can reach the update server." }),
      h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", style: "flex:1", onclick: closeSheet }, "Done"))]);
  };
  const cached = cachedVersionInfo();
  if (cached) draw(cached, false); else openSheet([h("h2", { text: "Patch notes" }), h("p", { class: "status", text: "Loading…" })]);
  if (navigator.onLine === false) { draw(cached, true); return; }
  try { const v = await latestVersion(); if (!$("sheet").hidden) draw(v, false); } catch (e) { if (!cached) draw(null, true); }
}
// After an update, show that version's notes once.
async function showWhatsNewOnce() {
  let seen = 0; try { seen = num(localStorage.getItem("stockroom.seenVersion")); } catch (e) {}
  try { localStorage.setItem("stockroom.seenVersion", String(APP_VERSION)); } catch (e) {}
  if (!seen || seen >= APP_VERSION) return; // first install, or nothing new
  let info = cachedVersionInfo();
  try { if (navigator.onLine !== false) info = await latestVersion(); } catch (e) {}
  const rels = (info && info.releases || []).filter((r) => num(r.version) > seen && num(r.version) <= APP_VERSION).sort((a, b) => num(b.version) - num(a.version));
  if (!rels.length || !$("sheet").hidden) return;
  openSheet([h("h2", { text: `What's new in version ${APP_VERSION}` }),
    h("div", { class: "releases" }, ...rels.map((r) => releaseCard(r, num(r.version) === APP_VERSION))),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => { closeSheet(); openPatchNotes(); } }, "All patch notes"), h("button", { class: "primary", type: "button", onclick: closeSheet }, "Got it"))]);
}
// Quietly look for a newer version when the app opens or comes back on screen.
async function quietCheck() {
  if (navigator.onLine === false || updating) return;
  try { const v = await latestVersion(); if (num(v.version) > APP_VERSION) showUpdateBar(v); } catch (e) {}
}
window.addEventListener("load", () => setTimeout(quietCheck, 3000));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") quietCheck(); });
function showUpdateBar(v) {
  if ($("updateBar")) return;
  const bar = h("button", { id: "updateBar", class: "update-bar", type: "button", onclick: () => { bar.remove(); runUpdater(); } },
    h("b", { text: "Update available" }), el("span", null, `Version ${v.version} · tap to update`));
  document.body.append(bar);
}
function waitForNewWorker(reg, ms) {
  return new Promise((resolve) => {
    const done = (ok) => { clearTimeout(t); resolve(ok); };
    const t = setTimeout(() => done(false), ms);
    const watch = (w) => { if (!w) return false; if (w.state === "activated") { done(true); return true; } w.addEventListener("statechange", () => { if (w.state === "activated") done(true); if (w.state === "redundant") done(false); }); return true; };
    if (watch(reg.installing) || watch(reg.waiting)) return;
    reg.addEventListener("updatefound", () => watch(reg.installing), { once: true });
  });
}
async function runUpdater() {
  if (updating) return; updating = true;
  const steps = [["check", "Checking for updates"], ["download", "Downloading update"], ["install", "Installing"], ["ready", "Ready"]];
  const list = h("ol", { class: "upd-steps" }, ...steps.map(([k, l]) => h("li", { "data-step": k }, el("span", "dot"), el("span", null, l))));
  const title = h("h2", { text: "Checking for updates…" });
  const msg = h("p", { class: "upd-msg" });
  const notes = h("ul", { class: "upd-notes", hidden: true });
  const bar = h("div", { class: "upd-bar" }, h("div", { class: "upd-fill" }));
  const btn = h("button", { class: "primary", type: "button", hidden: true });
  const close = h("button", { class: "secondary", type: "button", hidden: true, onclick: () => { screen.remove(); updating = false; } }, "Close");
  const screen = h("div", { class: "updater", role: "dialog", "aria-modal": "true", "aria-label": "Update ProCore Toolkit" },
    h("div", { class: "upd-card" }, h("img", { src: "icon-192.png", alt: "", class: "upd-icon" }), title, bar, list, msg, notes, h("div", { class: "actions" }, close, btn)));
  document.body.append(screen);
  const step = (k) => {
    const i = steps.findIndex(([x]) => x === k);
    const end = k === "ready";
    list.querySelectorAll("li").forEach((li, j) => { li.className = j < i || end ? "done" : j === i ? "now" : ""; });
    screen.querySelector(".upd-fill").style.width = Math.round(((i + (k === "ready" ? 1 : 0.5)) / steps.length) * 100) + "%";
  };
  const finish = (t, m, button) => { title.textContent = t; msg.textContent = m || ""; close.hidden = false; if (button) { btn.textContent = button[0]; btn.onclick = button[1]; btn.hidden = false; } };
  step("check");
  if (navigator.onLine === false) { list.hidden = true; bar.hidden = true; return finish("No connection", "Connect to Wi-Fi or cellular data, then check again."); }
  let v;
  try { v = await latestVersion(); }
  catch (e) { list.hidden = true; bar.hidden = true; return finish("Couldn't check for updates", "The update server didn't answer. Try again in a minute."); }
  if (num(v.version) <= APP_VERSION) {
    list.hidden = true; screen.querySelector(".upd-fill").style.width = "100%";
    return finish("You're up to date", `Stockroom version ${APP_VERSION} is the latest.`);
  }
  if (Array.isArray(v.notes) && v.notes.length) { notes.replaceChildren(h("li", { class: "hd", text: `What's new in version ${v.version}` }), ...v.notes.map((n) => h("li", { text: String(n) }))); notes.hidden = false; }
  title.textContent = `Updating to version ${v.version}…`;
  step("download");
  const reg = swReg || (navigator.serviceWorker && await navigator.serviceWorker.getRegistration().catch(() => null));
  if (reg) {
    const waiting = waitForNewWorker(reg, 30000);
    try { await reg.update(); } catch (e) {}
    step("install");
    await waiting; // installs the new files for offline use (or times out and we reload anyway)
  } else { step("install"); await new Promise((r) => setTimeout(r, 600)); }
  [...pendingAdj.keys()].forEach(flushAdjust); flushAllTruck();
  step("ready");
  finish(`Version ${v.version} is ready`, "Restart to start using it. Items already in your checkout are kept.",
    ["Restart now", () => { btn.disabled = true; location.reload(); }]);
  close.hidden = true;
}
if (!firebaseConfig) gateNotConfigured();
else {
  try { initFirebase(); fb.onAuthStateChanged(auth, onAuth); }
  catch (e) { console.error(e); gateMessage("Stockroom", "The app couldn't start. Close it and open it again."); }
}
