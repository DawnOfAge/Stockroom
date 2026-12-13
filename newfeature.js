/* ================================================================
   New Feature (sandbox): a Jobber-style workflow to try out before it goes into the app.
   Client → Properties → Requests → Quotes → Jobs → Visits → Invoices → Payments, with real links
   both ways, change orders, crew view, job costing, and a read-only Jobber sync simulator.
   Everything here is SAMPLE DATA kept on this device only (localStorage). Nothing reads or writes
   Firestore, Jobber, or sends anything to a client. Reset puts the sample data back.
   ================================================================ */
const KEY = "stockroom.newfeature.v1";
const COMPANY = "procore";             // every record and every import key is scoped to the company
const JB_ACCOUNT = "jobber-acct-demo"; // the connected Jobber account (simulated)
const TAX = 13;
let C = null;                          // app helpers passed in: { money, toast, openSheet, closeSheet, crews, me }
let db = null;                         // the sandbox store
let ui = { tab: "clients", stack: [], as: "office" };
let root = null;

// ---------- tiny helpers ----------
function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
function h(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v; else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (k === "text") n.textContent = v; else n.setAttribute(k, v === true ? "" : v);
  }
  // v178: search boxes on phones: no auto-capitals or autocorrect (part numbers, names), and a Search key.
  if (tag === "input" && n.type === "search") for (const [k, v] of [["autocapitalize", "off"], ["autocorrect", "off"], ["spellcheck", "false"], ["enterkeyhint", "search"], ["autocomplete", "off"]]) if (!n.hasAttribute(k)) n.setAttribute(k, v);
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const $m = (n) => (n == null ? "—" : C.money(n));
const clone = (o) => JSON.parse(JSON.stringify(o));
// v178: search boxes ignore case, accents and extra spaces; each word typed must be there, in any order (same as app.js).
const sFold = (v) => String(v == null ? "" : v).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[\u2018\u2019`]/g, "'").replace(/\s+/g, " ").trim();
const hit = (text, q) => { const w = sFold(q).split(" ").filter(Boolean); if (!w.length) return true;
  const t = sFold(Array.isArray(text) ? text.filter((x) => x != null && x !== false).join(" ") : text); return w.every((x) => t.includes(x)); };
// replaceChildren without the empty slots (a bare null would show as the text "null").
const fill = (n, ...k) => n.replaceChildren(...k.filter((x) => x != null && x !== false));
const nid = (p) => p + "_" + Math.random().toString(36).slice(2, 9);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const addDays = (k, n) => { const d = new Date(k + "T12:00:00"); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const fmtD = (k) => (k ? new Date(k + "T12:00:00").toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" }) : "Not scheduled");
const fmtY = (k) => (k ? new Date(k + "T12:00:00").toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : "");
const fmtW = (ms) => new Date(ms).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const T = (type) => db[type];
const IDX = new WeakMap();
const get = (type, id) => { const arr = db[type] || []; let m = IDX.get(arr); if (!m) { m = { n: 0, map: new Map() }; IDX.set(arr, m); }
  if (m.n > arr.length) { m.n = 0; m.map.clear(); } for (; m.n < arr.length; m.n++) m.map.set(arr[m.n].id, arr[m.n]);
  const x = m.map.get(id); return x || arr.find((y) => y.id === id) || null; };
// Per-draw groupings (by client, by job…) so lists of 1,000 clients don't rescan every record.
let IXC = null;
const ix = () => IXC || (IXC = (() => { const g = (arr, k) => { const m = new Map(); arr.forEach((x) => { const v = x[k]; if (!m.has(v)) m.set(v, []); m.get(v).push(x); }); return m; };
  const paid = new Map(); db.payments.forEach((p) => p.applied.forEach((a) => paid.set(a.invoiceId, r2((paid.get(a.invoiceId) || 0) + (p.kind === "payment" ? a.amount : 0)))));
  return { props: g(db.properties, "clientId"), jobs: g(db.jobs, "clientId"), invs: g(db.invoices, "clientId"), reqs: g(db.requests, "clientId"), quotes: g(db.quotes, "clientId"), stages: g(db.visits, "jobId"), paid }; })());
const dueOf = (i) => r2(i.total - i.depositApplied.reduce((n, d) => n + d.amount, 0) - (ix().paid.get(i.id) || 0));
const crewName = (id) => (db.crews.find((c) => c.id === id) || {}).name || "No crew";

// ---------- store ----------
// Kept in IndexedDB on this device (the 1,000-client sample is several MB, more than localStorage holds). Never sent anywhere.
let idbP = null, saveT = null;
const idb = () => idbP || (idbP = new Promise((res, rej) => { const r = indexedDB.open("stockroom-newfeature", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
function save() { IXC = null; clearTimeout(saveT); const snap = db; saveT = setTimeout(() => saveNow(snap), 300); }
async function saveNow(snap) { try { const d = await idb(); d.transaction("kv", "readwrite").objectStore("kv").put(JSON.stringify(snap), KEY); try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ } } catch (e) { /* private mode: keeps working for this visit */ } }
async function load() { try { const d = await idb(); const v = await new Promise((res, rej) => { const r = d.transaction("kv").objectStore("kv").get(KEY); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); if (v) return JSON.parse(v); } catch (e) { /* fall through */ }
  try { const s = localStorage.getItem(KEY); return s ? JSON.parse(s) : null; } catch (e) { return null; } }
function audit(store, type, ref, text) { store.audit.unshift({ at: Date.now(), by: (C && C.me && C.me.name) || "You", type, ref, text }); if (store.audit.length > 400) store.audit.length = 400; }
const nextNo = (store, k) => { store.counters[k] = (store.counters[k] || 0) + 1; return store.counters[k]; };

/* ---------- record model (one place, used by every screen and by the checks) ----------
   clients     { id, company, name, phone, email, billing:{street, city, postal}, source? }
   properties  { id, company, clientId, label, street, city, access }                 ← all work links here
   requests    { id, clientId, propertyId, issue, photos[], assessment{date, window, crewId}|null, status, created[] }
   quotes      { id, number, clientId, propertyId, requestId, status: draft|sent|changes|approved|converted,
                 versions[{ v, at, lines[{ id, name, desc, qty, unit, total, optional }] }],
                 approved{ v, at, lines[…+accepted], subtotal, tax, total, signature{name, at}, deposit{pct, amount} } (frozen),
                 jobIds[], lineToJob{ lineId: jobId } }
   jobs        { id, number (internal), clientId, propertyId, quoteId, requestId, title, lines[{ id, srcQuoteId, srcLineId, name, qty, unit, total }],
                 kind: oneoff|recurring, status: open|complete|closed, readyForInvoicing{at,by}|null, internal[], checklist[], photos[] }
   changeOrders{ id, number, jobId, quoteId, lines[], status: draft|approved|merged, approvedAt, mergedAt }   ← merged: its lines now live in job.lines (tagged srcCoId), counted once
   visits      (shown as Stages) { id, jobId, stageId, name, order, from[], checklist[{ t, done, by, at }], date|null, crewStart, crewEnd, arrival, crewId, confirmedAt, completedAt }
   settings    { stages[{ id, name, checklist[] }], workTypes[{ id, name, match[], stages[] }], fallback }   ← line items → work types → stages
   time        { id, employee, rate, jobId, visitId, date, hours }
   materials   { id, jobId, visitId, kind: issue|return, item, qty, unitCost, at }       ← movement history, never edited
   invoices    { id, number, clientId, propertyId, kind: progress|final, jobIds[], visitIds[], lines[{ jobId, desc, amount }],
                 subtotal, tax, total, depositApplied[{ paymentId, amount }], issuedAt|null, readyAt }
   payments    { id, clientId, quoteId|null, invoiceId|null, kind: deposit|payment, amount, at, applied[{ invoiceId, amount }] }
   catalog     { id, name, unit, price, desc, materials[{ matId, qty }] }   ← the master list of line items: today's prices, materials per 1 unit
   settings.materials [{ id, name, unit, cost }]                             ← what line items use (in the real app: Stockroom items)
   audit       [{ at, by, type, ref, text }]
   jobs also   locate{ ticket, requested, marked, expires, utilities{gas,hydro,bell,water,sewer} (older: telecom = bell, water = water and sewer) }|null, permit{ required, number, issued }|null, signoff{ name, at, img, by }|null
   warranties  { id, number, jobId, clientId, propertyId, start, holder, items[{ name, term, years, transferable, ends, endedAt }], transfers[{ date, from, to }], claims[{ id, issue, requestId, status, outcome }] }
   followups   { "kind:id": { snooze, log[{ at, by, how }] } }   clients.leadSource · requests.leadSource, warrantyId, at · catalog.warranty{ term, years, transferable }
   jobber      { payload, index{ "account:type:id": localId }, snap{ key: lastSyncedFields }, runs[] }   */

// ---------- quote math ----------
// What a line's price is per (v108): "ft" shows as "$500.00 / ft" and "10 ft".
const PERS = [["", "—"], ["each", "each"], ["ft", "ft"], ["sq ft", "sq ft"], ["cu yd", "cu yd"], ["hr", "hour"], ["day", "day"], ["lump", "lump sum"]];
const perOf = (l) => (l && l.per && PERS.some((x) => x[0] === l.per) ? l.per : "");
const qtyTxt = (l) => l.qty == null ? "—" : perOf(l) && !["each", "lump"].includes(perOf(l)) ? `${l.qty} ${perOf(l)}` : String(l.qty);
const unitTxt = (l) => l.unit == null ? "—" : $m(l.unit) + (perOf(l) && perOf(l) !== "lump" ? " / " + (PERS.find((x) => x[0] === perOf(l))[1]) : "");
function lineTotal(l) { return l.total != null ? l.total : l.qty != null && l.unit != null ? r2(l.qty * l.unit) : null; }
function quoteSums(lines, acceptedOnly) {
  const inc = lines.filter((l) => !l.optional || (acceptedOnly ? l.accepted : true));
  const sub = r2(inc.reduce((n, l) => n + (lineTotal(l) || 0), 0)); const tax = r2(sub * TAX / 100);
  return { subtotal: sub, tax, total: r2(sub + tax) };
}
const curVersion = (q) => q.versions[q.versions.length - 1];
const qLabel = (q) => `Quote #${q.number}`;
const jLabel = (j) => `Job ${j.number}`;
const iLabel = (i) => `Invoice #${i.number}`;

// ---------- stages: a job's line items decide its stages; each stage brings its checklist from Settings ----------
function baseSettings() {
  const st = (id, name, checklist) => ({ id, name, checklist });
  return {
    stages: [
      st("st_exc", "Excavation", ["Locates (Ontario One Call) on site and still valid", "Gas, hydro and water lines marked and kept clear", "Trench sloped or shored for the depth", "Landscaping, walkways and window wells protected", "Dug down to the footing and footing cleaned", "Before photos taken"]),
      st("st_crack", "Crack injection", ["Crack cleaned and ports set", "Surface seal cured", "Injected until material shows at the next port", "Ports removed and surface finished", "Photos taken"]),
      st("st_pier", "Pier installation", ["Brackets fastened to the footing as per plan", "Piers driven to load-bearing soil", "Install pressure recorded for every pier", "Lift monitored at each corner", "Photos of every pier taken"]),
      st("st_wp", "Waterproofing", ["Wall cleaned, dry and cracks patched", "Membrane applied with proper overlaps", "Termination bar sealed at grade", "Dimple board installed over the membrane", "Photos taken before backfill"]),
      st("st_tile", "Drain tile", ["Weeping tile laid on the footing with slope to the outlet", "Filter sock on and clear stone around the pipe", "Connected to the sump or outlet", "Water test: flows to the outlet"]),
      st("st_sump", "Sump & discharge", ["Pit set level and secured", "Pump and check valve installed", "Discharge line run and clamped", "Outlet at least 2 m from the foundation", "Pump tested with water"]),
      st("st_ww", "Window well", ["Well fastened to the foundation", "Gravel base in the well", "Cover fitted"]),
      st("st_back", "Backfill", ["Inspection photos taken before backfill", "Backfilled in lifts and compacted", "Grade slopes away from the house", "Site cleaned and debris removed", "After photos taken"]),
      st("st_gen", "Work", ["Work done as quoted", "Site cleaned", "Photos taken"])],
    workTypes: [
      { id: "wt_wp", name: "Exterior waterproofing", match: ["membrane", "waterproof"], stages: ["st_exc", "st_wp", "st_back"] },
      { id: "wt_tile", name: "Drain tile", match: ["drain tile", "weeping"], stages: ["st_exc", "st_tile", "st_back"] },
      { id: "wt_pier", name: "Piering", match: ["pier", "underpin"], stages: ["st_exc", "st_pier", "st_back"] },
      { id: "wt_dig", name: "Excavation only", match: ["excavat", "backfill"], stages: ["st_exc", "st_back"] },
      { id: "wt_crack", name: "Crack repair", match: ["crack", "injection"], stages: ["st_crack"] },
      { id: "wt_sump", name: "Sump & discharge", match: ["sump", "discharge"], stages: ["st_sump"] },
      { id: "wt_ww", name: "Window well", match: ["window well"], stages: ["st_ww"] }],
    fallback: "st_gen",
  };
}
const defaultSettings = () => upgradeSettings(baseSettings());
// ---------- master list of line items: each item says what materials one unit uses ----------
function defaultMaterials() {
  const m = (id, name, unit, cost) => ({ id, name, unit, cost });
  return [m("m_memb", "Membrane roll", "roll", 240), m("m_dimp", "Dimple board roll", "roll", 180), m("m_term", "Termination bar (10 ft)", "ea", 18), m("m_tile", "Weeping tile with sock (100 ft)", "roll", 145),
    m("m_stone", "Clear stone (tonne)", "tonne", 48), m("m_epox", "Epoxy injection kit", "kit", 85), m("m_port", "Injection ports (bag of 10)", "bag", 22), m("m_brkt", "Pier bracket kit", "ea", 610), m("m_tube", "Pier tube (7 ft)", "ea", 95),
    m("m_pump", "Sump pump 1/2 HP", "ea", 310), m("m_pit", "Sump pit liner", "ea", 95), m("m_cval", "Check valve", "ea", 28), m("m_abs", "ABS pipe (10 ft)", "ea", 32), m("m_fit", "ABS fittings & clamps", "set", 6),
    m("m_well", "Steel window well", "ea", 145), m("m_cover", "Polycarbonate cover", "ea", 88), m("m_cem", "Hydraulic cement (bag)", "bag", 22.5)];
}
function defaultCatalog() {
  const c = (id, name, unit, price, mats, desc) => ({ id, name, unit, price, desc: desc || "", materials: mats.map(([matId, qty]) => ({ matId, qty })) });
  return [c("cat1", "Sump discharge line extension", "ft", 55, [["m_abs", 0.1]]), c("cat2", "Discharge elbow & clamps", "ea", 15, [["m_fit", 1]]), c("cat3", "Window well cover", "ea", 120, [["m_cover", 1]]),
    c("cat4", "Crack injection", "ea", 450, [["m_epox", 1], ["m_port", 0.5]], "Per crack, up to 8 ft"), c("cat5", "Push pier", "ea", 1850, [["m_brkt", 1], ["m_tube", 3]], "Installed to load-bearing soil"),
    c("cat6", "Exterior waterproofing membrane", "ft", 195, [["m_memb", 0.14], ["m_dimp", 0.08], ["m_term", 0.1]], "Per linear foot of wall, dig to footing included"), c("cat7", "Exterior drain tile", "ft", 85, [["m_tile", 0.01], ["m_stone", 0.1]]),
    c("cat8", "Excavation & backfill", "job", 2400, [["m_stone", 2]]), c("cat9", "Sump pump & pit installation", "ea", 1450, [["m_pump", 1], ["m_pit", 1], ["m_cval", 1]]), c("cat10", "Window well & cover", "ea", 490, [["m_well", 1], ["m_cover", 1], ["m_stone", 0.2]]),
    c("cat11", "Interior crack repair", "ea", 450, [["m_epox", 1], ["m_cem", 1]])];
}
// Which master-list item a line is: the one it was added from, else the longest item name the line starts with.
function itemFor(s, l) { if (l.itemId) { const x = s.catalog.find((c) => c.id === l.itemId); if (x) return x; }
  const n = String(l.name || "").toLowerCase(); return s.catalog.filter((c) => n.startsWith(c.name.toLowerCase())).sort((a, b) => b.name.length - a.name.length)[0] || null; }
// Materials the lines call for: qty per unit × line qty, summed per material. Lines with qty 0 or blank qty add nothing.
function materialsFor(s, lines) {
  const out = new Map(), missing = [];
  lines.filter((l) => l.qty !== 0 && !(l.optional && l.accepted === false)).forEach((l) => { const it = itemFor(s, l); if (!it) { missing.push(l.name); return; } if (!it.materials.length) return;
    it.materials.forEach((m) => { const mat = s.settings.materials.find((x) => x.id === m.matId); if (!mat) return; const q = (l.qty == null ? 1 : l.qty) * m.qty; const o = out.get(mat.id) || { mat, qty: 0, from: [] }; o.qty += q; if (!o.from.includes(it.name)) o.from.push(it.name); out.set(mat.id, o); }); });
  const rows = [...out.values()].map((o) => ({ ...o, qty: Math.round(o.qty * 100) / 100, order: Math.ceil(o.qty - 1e-9), cost: r2(Math.ceil(o.qty - 1e-9) * o.mat.cost) }));
  return { rows, missing, cost: r2(rows.reduce((n, r) => n + r.cost, 0)) };
}
// Older sandbox data: add the master-list fields without touching anything else.
function migrate(d) { if (!d) return d; if (!d.settings.materials) d.settings.materials = defaultMaterials();
  const defs = defaultCatalog(); d.catalog.forEach((c) => { if (!c.materials) { const x = defs.find((y) => y.id === c.id); c.materials = x ? x.materials : []; c.desc = c.desc || (x ? x.desc : ""); } });
  defs.forEach((x) => { if (!d.catalog.some((c) => c.id === x.id || c.name === x.name)) d.catalog.push(x); });
  upgradeSettings(d.settings); upgradeCatalog(d.catalog); if (!d.warranties) d.warranties = []; if (!d.followups) d.followups = {}; return d; }
const workTypesFor = (st, name) => { const n = String(name || "").toLowerCase(); return st.workTypes.filter((w) => w.match.some((k) => k && n.includes(String(k).toLowerCase()))); };
// Stages the lines call for, in stage-library order, each once. Lines with quantity or total 0 add nothing.
function stagePlan(st, lines) {
  const want = new Map(), live = lines.filter((l) => l.qty !== 0 && lineTotal(l) !== 0);
  live.forEach((l) => workTypesFor(st, l.name).forEach((w) => w.stages.forEach((id) => { if (!want.has(id)) want.set(id, []); if (!want.get(id).includes(l.name)) want.get(id).push(l.name); })));
  if (!want.size && live.length && st.fallback) want.set(st.fallback, live.map((l) => l.name));
  return st.stages.filter((x) => want.has(x.id)).map((def) => ({ def, from: want.get(def.id) }));
}
const stagesOf = (s, jobId) => s.visits.filter((x) => x.jobId === jobId).sort((a, b) => (a.order ?? 500) - (b.order ?? 500) || (a.date || "9").localeCompare(b.date || "9"));
const callB = (n) => (C && C.callBtn ? C.callBtn(n) : null);
const whoAmI = () => (C && C.me && C.me.name) || "You";

// ---------- defaults added in v86: digging stages, quote templates, lead sources, follow-up rules, warranty terms ----------
const LEADS = ["Google search", "Google ads", "Referral", "Repeat client", "Home inspector", "Realtor", "Facebook", "Truck/yard sign", "Home show", "Other"];
const TEMPLATES = { wt_wp: [["cat6", 30]], wt_tile: [["cat7", 40], ["cat8", 1]], wt_pier: [["cat5", 6], ["cat8", 1]], wt_dig: [["cat8", 1]], wt_crack: [["cat4", 1]], wt_sump: [["cat9", 1], ["cat1", 15], ["cat2", 1]], wt_ww: [["cat10", 1]] };
const WTY = { cat1: ["years", 2, false], cat2: ["years", 2, false], cat3: ["years", 5, true], cat4: ["lifetime", 0, true], cat5: ["lifetime", 0, true], cat6: ["lifetime", 0, true], cat7: ["years", 25, true], cat8: ["none", 0, false], cat9: ["years", 5, false], cat10: ["years", 10, true], cat11: ["years", 10, false] };
function upgradeSettings(st) {
  st.stages.forEach((x) => { if (x.needsLocate == null) x.needsLocate = x.id === "st_exc" || x.id === "st_ww"; });
  st.workTypes.forEach((w) => { if (!w.items) w.items = (TEMPLATES[w.id] || []).map(([itemId, qty]) => ({ itemId, qty })); });
  if (st.locateDays == null) st.locateDays = 60;
  if (!st.leadSources) st.leadSources = LEADS.slice();
  if (!st.followUp) st.followUp = { quoteDays: 7, terms: 30 };
  return st;
}
function upgradeCatalog(cat) { cat.forEach((c) => { if (!c.warranty) { const x = WTY[c.id]; c.warranty = x ? { term: x[0], years: x[1], transferable: x[2] } : { term: "none", years: 0, transferable: false }; } }); return cat; }
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const addYears = (k, n) => { const md = k.slice(4) === "-02-29" ? "-02-28" : k.slice(4); return `${Number(k.slice(0, 4)) + n}${md}`; };
const jobOf = (s, id) => (s === db ? get("jobs", id) : s.jobs.find((x) => x.id === id));

// ---------- locates (Ontario One Call) and permits: a digging stage needs a locate that's valid on its date ----------
const UTIL_ALL = [["gas", "Gas"], ["hydro", "Hydro"], ["bell", "Bell"], ["water", "Water"], ["sewer", "Sewer"]];
// v163: Water and Sewer are switched off for now (no slot, not needed for a valid locate). Take them out of this list to bring them back (app.js ASG_UTIL_OFF too).
const UTIL_OFF = ["water", "sewer"];
const UTIL = UTIL_ALL.filter(([k]) => !UTIL_OFF.includes(k));
// v164: a utility can be "cleared" (the locator found nothing of theirs, or the note says it's clear): no sheet, and it counts as marked.
// Stored on the job's locate as cleared{ gas: "2026-12-10" } next to utilities{ gas: true }.
const clrOf = (L, k) => (L && L.cleared && L.cleared[k]) || "";
// Written with every utility spelled out (false when not cleared), because the job is saved with merge and a missing key wouldn't remove an old one.
const clrAll = (L) => Object.fromEntries(UTIL_ALL.map(([k]) => [k, clrOf(L, k) || false]));
const utilLbl = (L, k, l) => clrOf(L, k) ? l + " · cleared" : l;
// v160: five slots. Before that there were four boxes: "Telecom / cable" (now Bell) and "Water / sewer" (counts for both).
const utilMap = (u) => { u = u || {}; return { gas: !!u.gas, hydro: !!u.hydro, bell: !!(u.bell ?? u.telecom), water: !!u.water, sewer: !!(u.sewer ?? u.water) }; };
// The slots a locate sheet fills: its slot, or (older sheets) the boxes ticked on it.
const docUtils = (d) => d && Array.isArray(d.slots) ? d.slots : [...new Set((d && d.utilities || []).flatMap((k) => k === "telecom" ? ["bell"] : k === "water" && !(d.utilities || []).includes("sewer") ? ["water", "sewer"] : [k]))];
const digs = (s, v) => !!(s.settings.stages.find((x) => x.id === v.stageId) || {}).needsLocate;
const locExpiry = (s, L) => !L ? null : L.expires || (L.marked ? addDays(L.marked, s.settings.locateDays || 60) : null);
const LOCTXT = { missing: "no locate ticket yet", requested: "requested, not all utilities marked", expired: "the locate has expired", expiring: "expires soon", valid: "valid" };
const LOCRANK = ["missing", "expired", "requested", "expiring", "valid"];
// State of a job's locate on a given day (default: today).
function locateState(s, j, on) {
  const L = j && j.locate, d = on || dayKey(Date.now());
  if (!L || !L.ticket) return "missing";
  if (!L.marked || L.marked > d || UTIL.some(([k]) => !utilMap(L.utilities)[k])) return "requested";
  const exp = locExpiry(s, L);
  if (exp < d) return "expired";
  return exp <= addDays(d, 10) ? "expiring" : "valid";
}
const locOk = (s, v) => !digs(s, v) || ["valid", "expiring"].includes(locateState(s, jobOf(s, v.jobId), v.date || dayKey(Date.now())));
// The job's worst locate problem among its digging stages that aren't done (null when nothing on the job digs).
function jobLocate(s, j, stages) {
  if (j.status !== "open") return null; const t = dayKey(Date.now());
  const open = (stages || stagesOf(s, j.id)).filter((v) => !v.completedAt && digs(s, v)); if (!open.length) return null;
  return open.map((v) => ({ v, state: locateState(s, j, v.date && v.date > t ? v.date : t) })).sort((a, b) => LOCRANK.indexOf(a.state) - LOCRANK.indexOf(b.state))[0];
}

// ---------- warranties: started when a job is completed, from the master-list terms of its lines ----------
const wtyText = (w) => w.term === "lifetime" ? "Lifetime" : w.term === "years" ? `${w.years} year${w.years === 1 ? "" : "s"}` : "None";
const itemActive = (it, d) => !it.endedAt && (it.term === "lifetime" || it.ends >= d);
const wState = (w, d) => w.claims.some((c) => c.status === "open") ? "claim" : w.items.some((it) => itemActive(it, d || dayKey(Date.now()))) ? "active" : "expired";
function warrantyItems(s, j) {
  const lines = j.lines.concat(...s.changeOrders.filter((c) => c.jobId === j.id && c.status === "approved").map((c) => c.lines));
  return lines.filter((l) => l.qty !== 0 && (lineTotal(l) || 0) !== 0).map((l) => { const it = itemFor(s, l), w = it && it.warranty; return w && w.term !== "none" ? { name: l.name, term: w.term, years: w.years, transferable: !!w.transferable } : null; }).filter(Boolean);
}
// Lines from a work type's template, at today's master-list prices.
const templateLines = (s, w) => (w.items || []).map((x) => { const c = s.catalog.find((y) => y.id === x.itemId); return c ? { id: nid("l"), itemId: c.id, name: c.name, desc: c.desc || "", qty: x.qty, unit: c.price, total: r2(x.qty * c.price), optional: false } : null; }).filter(Boolean);

// ---------- duplicate clients: same phone, email, name or street (spelling of St/Street, Dr/Drive… ignored) ----------
const digits = (p) => String(p || "").replace(/\D/g, "").slice(-10);
const SUFX = { street: "st", avenue: "ave", av: "ave", road: "rd", crescent: "cres", cr: "cres", drive: "dr", court: "crt", ct: "crt", place: "pl", boulevard: "blvd", lane: "ln", terrace: "terr", circle: "cir", private: "pvt" };
const plainTxt = (x) => String(x || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const normStreet = (x) => plainTxt(x).replace(/[.,#]/g, " ").split(/\s+/).filter(Boolean).map((w) => SUFX[w] || w).join(" ");
const normName = (x) => plainTxt(x).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
function dupesFor(s, f, exceptId) {
  const ph = digits(f.phone), em = String(f.email || "").trim().toLowerCase(), st = normStreet(f.street), nm = normName(f.name), out = new Map();
  const add = (c, why) => { if (!c || c.id === exceptId) return; const o = out.get(c.id) || { c, why: [] }; if (!o.why.includes(why)) o.why.push(why); out.set(c.id, o); };
  s.clients.forEach((c) => { if (ph.length >= 7 && digits(c.phone) === ph) add(c, "same phone"); if (em && String(c.email || "").toLowerCase() === em) add(c, "same email");
    if (nm && normName(c.name) === nm) add(c, "same name"); if (st && normStreet(c.billing && c.billing.street) === st) add(c, "same billing address"); });
  if (st) s.properties.forEach((p) => { if (normStreet(p.street) === st) add(s.clients.find((c) => c.id === p.clientId), `same work address (${p.label})`); });
  return [...out.values()];
}

// ---------- follow-ups: who to call next. Nothing is sent: copy the message, make the call, log it. ----------
const FU = { quote: ["file", "Quotes with no answer"], deposit: ["dollar", "Deposits not received"], overdue: ["receipt", "Overdue invoices"], uninvoiced: ["brief", "Done, not fully invoiced"], assess: ["inbox", "No assessment booked"], locate: ["alert", "Locates"], claim: ["shield", "Warranty claims"] };
const AGING = ["1–30", "31–60", "61–90", "90+"];
function followUps(s) {
  const cfg = s.settings.followUp, now = Date.now(), t = dayKey(now), out = [], days = (ms) => Math.floor((now - ms) / 864e5);
  const cl = (x) => s.clients.find((c) => c.id === x.clientId) || {}, pr = (x) => s.properties.find((p) => p.id === x.propertyId) || {}, fn = (c) => String(c.name || "").split(" ")[0];
  const add = (kind, x, o) => out.push(Object.assign({ key: `${kind}:${x.id}`, kind, id: x.id, client: cl(x).name || "", where: pr(x).street || "" }, o));
  s.quotes.forEach((q) => { if (q.status === "sent" && q.sentAt && days(q.sentAt) >= cfg.quoteDays) { const c = cl(q);
    add("quote", q, { rec: { type: "quotes", id: q.id }, title: `${qLabel(q)} · ${c.name}`, sub: `Sent ${days(q.sentAt)} days ago, no answer yet`, age: days(q.sentAt), amount: quoteSums(curVersion(q).lines).total,
      msg: `Hi ${fn(c)}, just checking in on the quote we sent for ${pr(q).street}. Happy to answer any questions or go over the options. ProCore Foundation Repair` }); } });
  s.quotes.forEach((q) => { if (q.status === "approved" && q.approved.deposit.pct > 0 && !s.payments.some((p) => p.kind === "deposit" && p.quoteId === q.id)) { const c = cl(q);
    add("deposit", q, { rec: { type: "quotes", id: q.id }, title: `Deposit on ${qLabel(q)} · ${c.name}`, sub: `Approved ${days(q.approved.at)} days ago · ${q.approved.deposit.pct}% deposit`, age: days(q.approved.at), amount: q.approved.deposit.amount,
      msg: `Hi ${fn(c)}, thanks again for choosing ProCore. To book your work at ${pr(q).street}, we just need the ${$m(q.approved.deposit.amount)} deposit. Let us know if you have any questions.` }); } });
  s.invoices.forEach((i) => { if (!i.issuedAt) return; const due = A.invBalance(s, i).due, over = days(i.issuedAt) - cfg.terms; if (due <= 0 || over < 1) return; const c = cl(i);
    add("overdue", i, { rec: { type: "invoices", id: i.id }, title: `${iLabel(i)} · ${c.name}`, sub: `${over} days overdue · issued ${fmtY(dayKey(i.issuedAt))}`, age: over, amount: due, bucket: over > 90 ? "90+" : over > 60 ? "61–90" : over > 30 ? "31–60" : "1–30",
      msg: `Hi ${fn(c)}, a friendly reminder that ${iLabel(i).toLowerCase()} for the work at ${pr(i).street} has a balance of ${$m(due)}, due ${new Date(addDays(dayKey(i.issuedAt), cfg.terms) + "T12:00:00").toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" })}. If it's already on its way, thank you!` }); });
  s.jobs.forEach((j) => { if (j.status !== "complete") return; const left = r2(A.jobBudget(s, j) - A.jobBilled(s, j)); if (left <= 0) return;
    add("uninvoiced", j, { rec: { type: "jobs", id: j.id }, title: `${j.title} · ${cl(j).name}`, sub: `Completed ${j.completedAt ? days(j.completedAt) + " days ago" : ""} · ${$m(left)} not invoiced`, age: j.completedAt ? days(j.completedAt) : 0, amount: left, msg: null }); });
  s.requests.forEach((r) => { if (r.status !== "new" || r.assessment || r.created.length) return; const c = cl(r);
    add("assess", r, { rec: { type: "requests", id: r.id }, title: `${c.name} · ${r.issue.length > 60 ? r.issue.slice(0, 58) + "…" : r.issue}`, sub: r.at ? `Came in ${days(r.at)} days ago · no assessment booked` : "No assessment booked", age: r.at ? days(r.at) : 0,
      msg: `Hi ${fn(c)}, thanks for reaching out to ProCore. When's a good time for us to come take a look at ${pr(r).street}?` }); });
  s.jobs.forEach((j) => { const L = jobLocate(s, j); if (!L || L.state === "valid") return; const soon = L.v.date && L.v.date <= addDays(t, 21);
    if (!soon && L.state !== "missing") return; if (L.state === "requested" && !soon) return;
    add("locate", j, { rec: { type: "jobs", id: j.id }, title: `${j.title} · ${cl(j).name}`, sub: `${L.v.name}${L.v.date ? " on " + fmtD(L.v.date) : " (not scheduled)"}: ${LOCTXT[L.state]}`, age: L.v.date ? daysBetween(t, L.v.date) : 99, state: L.state, msg: null }); });
  s.warranties.forEach((w) => w.claims.forEach((c) => { if (c.status !== "open") return; const k = cl(w);
    out.push({ key: `claim:${c.id}`, kind: "claim", id: c.id, client: k.name || "", where: pr(w).street || "", rec: { type: "warranties", id: w.id }, title: `Warranty ${w.number} · ${w.holder}`, sub: `Claim: ${c.issue} · logged ${days(c.at)} days ago`, age: days(c.at),
      msg: `Hi ${String(w.holder).split(" ")[0]}, we got your warranty claim for ${pr(w).street}. We'll call you to book a visit to look at it.` }); }));
  return out;
}
const daysBetween = (a, b) => Math.round((new Date(b + "T12:00:00") - new Date(a + "T12:00:00")) / 864e5);
const fuState = (s, key) => s.followups[key] || { snooze: null, log: [] };
const fuHidden = (s, key) => { const f = s.followups[key]; return !!(f && f.snooze && f.snooze > dayKey(Date.now())); };
const monday = (k) => addDays(k, -((new Date(k + "T12:00:00").getDay() + 6) % 7));

// ---------- workflow actions (all checks run through these same functions) ----------
const A = {
  requestToQuote(s, r) {
    if (r.created.some((x) => x.type === "quotes")) throw new Error("This request already has a quote.");
    const q = { id: nid("q"), number: nextNo(s, "quote"), company: COMPANY, clientId: r.clientId, propertyId: r.propertyId, requestId: r.id, status: "draft",
      versions: [{ v: 1, at: Date.now(), lines: [] }], approved: null, jobIds: [], lineToJob: {} };
    s.quotes.push(q); r.created.push({ type: "quotes", id: q.id }); r.status = "converted"; audit(s, "quote", q.id, `Quote #${q.number} made from a request`); return q;
  },
  requestToJob(s, r, title) {
    if (r.created.some((x) => x.type === "jobs")) throw new Error("This request already has a job.");
    const j = A.newJob(s, { clientId: r.clientId, propertyId: r.propertyId, requestId: r.id, quoteId: null, title: title || r.issue.slice(0, 60), lines: [] });
    r.created.push({ type: "jobs", id: j.id }); r.status = "converted"; audit(s, "job", j.id, `${jLabel(j)} made straight from a request (no quote)`); return j;
  },
  newJob(s, o) {
    const j = Object.assign({ id: nid("j"), number: "J-" + (4000 + nextNo(s, "job")), company: COMPANY, kind: "oneoff", status: "open", readyForInvoicing: null, internal: [],
      checklist: [["Site left clean", null], ["Stage photos: before / during / after", null], ["Client walkthrough done", null]].map(([t, by]) => ({ t, by, at: null })), photos: [] }, o);
    s.jobs.push(j); return j;
  },
  reviseQuote(s, q, lines) {
    if (q.status === "approved" || q.status === "converted") throw new Error("An approved quote can't be changed. Use a change order on the job for new scope.");
    q.versions.push({ v: q.versions.length + 1, at: Date.now(), lines: clone(lines) }); q.status = "draft"; audit(s, "quote", q.id, `${qLabel(q)} version ${q.versions.length} saved`);
  },
  sendQuote(s, q) { if (!["draft", "changes"].includes(q.status)) throw new Error("Only a draft can be sent."); q.status = "sent"; q.sentAt = Date.now(); audit(s, "quote", q.id, `${qLabel(q)} v${curVersion(q).v} marked as sent (sandbox: nothing is emailed)`); },
  requestChanges(s, q, note) { if (q.status !== "sent") throw new Error("Only a sent quote can get change requests."); q.status = "changes"; q.changeNote = note; audit(s, "quote", q.id, `Client asked for changes: ${note}`); },
  approveQuote(s, q, { signature, acceptedIds, depositPct, sigImg }) {
    if (q.status !== "sent" && q.status !== "changes") throw new Error("Send the quote before it's approved.");
    const v = curVersion(q); const lines = clone(v.lines).map((l) => Object.assign(l, { accepted: !l.optional || acceptedIds.includes(l.id) }));
    const sums = quoteSums(lines, true); const pct = Number(depositPct) || 0;
    q.approved = Object.freeze({ v: v.v, at: Date.now(), lines, ...sums, signature: { name: signature, at: Date.now(), img: sigImg || null }, deposit: { pct, amount: r2(sums.total * pct / 100) } });
    q.status = "approved"; audit(s, "quote", q.id, `${qLabel(q)} v${v.v} approved and signed by ${signature} · ${$m(sums.total)}`);
  },
  recordDeposit(s, q, amount) {
    if (!q.approved) throw new Error("Approve the quote first.");
    if (s.payments.some((p) => p.kind === "deposit" && p.quoteId === q.id)) throw new Error("The deposit for this quote is already recorded.");
    const p = { id: nid("pay"), company: COMPANY, clientId: q.clientId, quoteId: q.id, invoiceId: null, kind: "deposit", amount: r2(amount), at: Date.now(), applied: [] };
    s.payments.push(p); audit(s, "payment", p.id, `Deposit received ${$m(p.amount)} on ${qLabel(q)}`); return p;
  },
  // Approved lines → one or more jobs. alloc: { lineId: "A" | "B" | … | "" (not included) }, titles: { A: "…" }.
  convertQuote(s, q, alloc, titles) {
    if (q.status === "converted") throw new Error("This quote was already converted. Make a change order on the job for new scope.");
    if (q.status !== "approved") throw new Error("Only an approved quote can be converted.");
    const lines = q.approved.lines.filter((l) => l.accepted && (lineTotal(l) || 0) !== 0);
    const keys = [...new Set(lines.map((l) => alloc[l.id]).filter(Boolean))]; if (!keys.length) throw new Error("Put at least one line on a job.");
    const jobs = {};
    keys.forEach((k) => { jobs[k] = A.newJob(s, { clientId: q.clientId, propertyId: q.propertyId, quoteId: q.id, requestId: q.requestId, title: (titles && titles[k]) || `Job ${k}`, lines: [] }); });
    lines.forEach((l) => { const k = alloc[l.id]; if (!k) return; if (q.lineToJob[l.id]) throw new Error("A line can only go on one job.");
      jobs[k].lines.push({ id: nid("jl"), srcQuoteId: q.id, srcLineId: l.id, name: l.name, desc: l.desc || "", qty: l.qty, unit: l.unit, total: lineTotal(l) }); q.lineToJob[l.id] = jobs[k].id; });
    Object.values(jobs).forEach((j) => A.buildStages(s, j));
    q.jobIds = Object.values(jobs).map((j) => j.id); q.status = "converted"; q.convertedAt = Date.now();
    const req = q.requestId && get("requests", q.requestId); if (req) req.created.push(...q.jobIds.map((id) => ({ type: "jobs", id })));
    audit(s, "quote", q.id, `${qLabel(q)} converted into ${q.jobIds.length} job${q.jobIds.length === 1 ? "" : "s"}: ${Object.values(jobs).map(jLabel).join(", ")}`);
    return Object.values(jobs);
  },
  changeOrder(s, j, lines) {
    const co = { id: nid("co"), number: nextNo(s, "co"), company: COMPANY, jobId: j.id, quoteId: j.quoteId, lines: clone(lines), status: "draft", createdAt: Date.now(), approvedAt: null };
    s.changeOrders.push(co); audit(s, "changeOrder", co.id, `Change order #${co.number} drafted on ${jLabel(j)}${j.quoteId ? " (quote stays as approved)" : ""}`); return co;
  },
  approveCO(s, co, signature, img) { if (co.status !== "draft") throw new Error("Already approved."); co.status = "approved"; co.approvedAt = Date.now(); co.signature = signature; co.sigImg = img || null; audit(s, "changeOrder", co.id, `Change order #${co.number} approved by ${signature}`); const j = s.jobs.find((x) => x.id === co.jobId); if (j) A.buildStages(s, j); },
  // Adds the stages the job's lines call for (job lines + approved change orders). Never removes or repeats one.
  buildStages(s, j) {
    const lines = j.lines.concat(...s.changeOrders.filter((c) => c.jobId === j.id && c.status === "approved").map((c) => c.lines));
    const have = s.visits.filter((v) => v.jobId === j.id);
    const added = stagePlan(s.settings, lines).filter((p) => !have.some((v) => v.stageId === p.def.id)).map((p) => A.addStage(s, j, p.def, { from: p.from, quiet: true }));
    if (added.length) audit(s, "job", j.id, `${added.length === 1 ? "Stage" : "Stages"} set from the line items on ${jLabel(j)}: ${added.map((x) => x.name).join(", ")}`);
    return added;
  },
  // Approved change order → its lines become regular job lines. The contract value doesn't move: a merged change order stops counting on its own.
  mergeCO(s, co) {
    if (co.status === "merged") throw new Error("Already merged into the job.");
    if (co.status !== "approved") throw new Error("Only an approved change order can be merged.");
    const j = s.jobs.find((x) => x.id === co.jobId), before = A.jobBudget(s, j);
    const add = co.lines.map((l) => Object.assign(clone(l), { id: nid("jl"), srcCoId: co.id, srcCoNo: co.number }));
    j.lines.push(...add); co.status = "merged"; co.mergedAt = Date.now();
    if (A.jobBudget(s, j) !== before) { j.lines = j.lines.filter((l) => !add.includes(l)); co.status = "approved"; co.mergedAt = null; throw new Error("Merge would change the contract value. Nothing was changed."); }
    audit(s, "changeOrder", co.id, `Change order #${co.number} merged into the lines of ${jLabel(j)} (contract value unchanged: ${$m(before)})`);
  },
  unmergeCO(s, co) {
    if (co.status !== "merged") throw new Error("This change order isn't merged.");
    const j = s.jobs.find((x) => x.id === co.jobId), before = A.jobBudget(s, j);
    j.lines = j.lines.filter((l) => l.srcCoId !== co.id); co.status = "approved"; co.mergedAt = null;
    if (A.jobBudget(s, j) !== before) throw new Error("Undo would change the contract value.");
    audit(s, "changeOrder", co.id, `Change order #${co.number} taken back out of the job lines`);
  },
  addStage(s, j, def, o = {}) {
    const lib = s.settings.stages.findIndex((x) => x.id === def.id);
    const v = { id: nid("v"), company: COMPANY, jobId: j.id, stageId: def.id || null, name: def.name, from: o.from || [], order: lib >= 0 ? lib : 100 + s.visits.filter((x) => x.jobId === j.id).length,
      checklist: (def.checklist || []).map((t) => ({ t, done: false, by: null, at: null })), date: o.date || null, crewStart: o.crewStart || "07:00", crewEnd: o.crewEnd || "15:30", arrival: o.arrival || "8:00–10:00 a.m.", crewId: o.crewId || "", confirmedAt: null, completedAt: null };
    s.visits.push(v); if (!o.quiet) audit(s, "visit", v.id, `Stage "${v.name}" added to ${jLabel(j)}${v.date ? " for " + fmtD(v.date) : ""}`); return v;
  },
  tick(s, v, i, on, by) { const c = v.checklist[i]; c.done = !!on; c.by = on ? by || whoAmI() : null; c.at = on ? Date.now() : null; },
  completeStage(s, v, force) {
    if (!v.date) throw new Error("Schedule the stage first.");
    if (digs(s, v)) { const st = locateState(s, jobOf(s, v.jobId), v.date); if (st !== "valid" && st !== "expiring") throw new Error(`${v.name} needs a locate that's valid on ${fmtD(v.date)} (${LOCTXT[st]}). Add or renew the locate on the job.`); }
    const left = v.checklist.filter((c) => !c.done).length; if (left && !force) throw new Error(`${left} checklist item${left === 1 ? " is" : "s are"} still open.`);
    v.completedAt = Date.now(); audit(s, "visit", v.id, `Stage "${v.name}" completed${left ? ` with ${left} checklist item${left === 1 ? "" : "s"} open` : ""}. The job stays open until you complete it.`);
  },
  completeJob(s, j) { if (j.status !== "open") throw new Error("This job is already completed."); j.status = "complete"; j.completedAt = Date.now(); audit(s, "job", j.id, `${jLabel(j)} marked complete`); A.makeWarranty(s, j); },
  readyForInvoicing(s, j) { j.readyForInvoicing = { at: Date.now(), by: (C && C.me && C.me.name) || "You" }; audit(s, "job", j.id, `${jLabel(j)} handed off: ready for invoicing (nothing sent)`); },
  // Locates and permits. A digging stage can be booked without one, but not completed.
  setLocate(s, j, L) {
    if (!L.ticket) throw new Error("Enter the locate ticket number.");
    if (L.marked && L.requested && L.marked < L.requested) throw new Error("Marked can't be before requested.");
    j.locate = { ticket: L.ticket, requested: L.requested || null, marked: L.marked || null, expires: L.expires || null, utilities: utilMap(L.utilities) };
    audit(s, "job", j.id, `Locate ${L.ticket} saved on ${jLabel(j)}${L.marked ? ", marked " + fmtD(L.marked) + ", valid until " + fmtD(locExpiry(s, j.locate)) : ", not marked yet"}`);
  },
  setPermit(s, j, P) { j.permit = { required: !!P.required, number: P.number || "", issued: P.issued || null }; audit(s, "job", j.id, P.required ? `Permit ${P.number || "(no number yet)"} recorded on ${jLabel(j)}` : `${jLabel(j)}: no permit needed`); },
  moveStage(s, v, date, crewId) {
    if (v.completedAt) throw new Error("A completed stage can't be moved.");
    const was = v.date; v.date = date || null; v.crewId = date ? crewId || "" : v.crewId; if (was !== v.date) v.confirmedAt = null;
    const j = jobOf(s, v.jobId);
    audit(s, "visit", v.id, date ? `${v.name}${j ? " (" + jLabel(j) + ")" : ""} moved to ${fmtD(date)}${v.crewId ? " · " + ((s.crews.find((c) => c.id === v.crewId) || {}).name || "") : ""}` : `${v.name} taken off the schedule`);
    return digs(s, v) && v.date && !locOk(s, v) ? `Booked, but there's no valid locate for ${fmtD(v.date)} (${LOCTXT[locateState(s, j, v.date)]}). The crew can't complete it until there is.` : null;
  },
  // Warranties
  makeWarranty(s, j) {
    if (s.warranties.some((w) => w.jobId === j.id)) return null; const items = warrantyItems(s, j); if (!items.length) return null;
    const start = dayKey(j.completedAt || Date.now()), c = s.clients.find((x) => x.id === j.clientId) || {};
    const w = { id: nid("w"), number: "W-" + (1000 + nextNo(s, "war")), company: COMPANY, jobId: j.id, clientId: j.clientId, propertyId: j.propertyId, start, holder: c.name || "",
      items: items.map((it) => ({ ...it, ends: it.term === "lifetime" ? null : addYears(start, it.years), endedAt: null })), transfers: [], claims: [] };
    s.warranties.push(w); audit(s, "warranty", w.id, `Warranty ${w.number} started for ${jLabel(j)}: ${w.items.map((it) => `${it.name} (${wtyText(it).toLowerCase()})`).join(", ")}`); return w;
  },
  transferWarranty(s, w, to, date) {
    if (!to) throw new Error("Enter the new owner's name."); const d = date || dayKey(Date.now());
    if (!w.items.some((it) => it.transferable && itemActive(it, d))) throw new Error("Nothing on this warranty can be transferred.");
    const ended = w.items.filter((it) => !it.transferable && itemActive(it, d)); ended.forEach((it) => { it.endedAt = d; });
    w.transfers.push({ at: Date.now(), date: d, from: w.holder, to }); const from = w.holder; w.holder = to;
    audit(s, "warranty", w.id, `Warranty ${w.number} transferred from ${from} to ${to}${ended.length ? `; ended (not transferable): ${ended.map((it) => it.name).join(", ")}` : ""}`);
  },
  claimWarranty(s, w, issue) {
    if (!issue) throw new Error("Describe the problem.");
    const r = { id: nid("rq"), company: COMPANY, clientId: w.clientId, propertyId: w.propertyId, issue: "Warranty claim: " + issue, photos: [], assessment: null, status: "new", created: [], warrantyId: w.id, at: Date.now() };
    s.requests.push(r); const c = { id: nid("wc"), at: Date.now(), issue, requestId: r.id, status: "open", outcome: null, closedAt: null }; w.claims.push(c);
    audit(s, "warranty", w.id, `Claim logged on warranty ${w.number}: ${issue}`); return r;
  },
  closeClaim(s, w, c, outcome) { if (c.status !== "open") throw new Error("This claim is already closed."); c.status = "closed"; c.outcome = outcome || "Closed"; c.closedAt = Date.now();
    const r = s.requests.find((x) => x.id === c.requestId); if (r && r.status === "new") r.status = "closed"; audit(s, "warranty", w.id, `Claim on warranty ${w.number} closed: ${c.outcome}`); },
  // Client sign-off on the finished work
  signOff(s, j, name, img) { if (!name) throw new Error("Enter the client's name."); j.signoff = { name, at: Date.now(), img: img || null, by: whoAmI() }; audit(s, "job", j.id, `${name} signed off the work on ${jLabel(j)}${img ? " (signed on screen)" : ""}`); },
  // Follow-ups: snooze or log a contact. Nothing is sent.
  snooze(s, key, days) { const f = s.followups[key] = fuState(s, key); f.snooze = addDays(dayKey(Date.now()), days); },
  contacted(s, item, how) { const f = s.followups[item.key] = fuState(s, item.key); f.log.unshift({ at: Date.now(), by: whoAmI(), how: how || "Contacted" }); f.snooze = addDays(dayKey(Date.now()), 3);
    audit(s, "followup", item.id, `Follow-up: ${how || "contacted"} ${item.client} about ${FU[item.kind][1].toLowerCase()} (${item.title.split(" · ")[0]})`); },
  // Budget = job lines + approved change orders. Billed = what earlier invoices put on this job.
  jobBudget(s, j) { return r2(j.lines.reduce((n, l) => n + (lineTotal(l) || 0), 0) + s.changeOrders.filter((c) => c.jobId === j.id && c.status === "approved").reduce((n, c) => n + c.lines.reduce((m, l) => m + (lineTotal(l) || 0), 0), 0)); },
  jobBilled(s, j) { return r2(s.invoices.reduce((n, i) => n + i.lines.filter((l) => l.jobId === j.id).reduce((m, l) => m + l.amount, 0), 0)); },
  depositLeft(s, quoteId) { const p = s.payments.find((x) => x.kind === "deposit" && x.quoteId === quoteId); return p ? { p, left: r2(p.amount - p.applied.reduce((n, a) => n + a.amount, 0)) } : null; },
  createInvoice(s, { jobIds, kind, pct, visitIds, applyDeposit }) {
    const jobs = jobIds.map((id) => get("jobs", id)); if (!jobs.length) throw new Error("Pick a job.");
    if (new Set(jobs.map((j) => j.propertyId)).size > 1) throw new Error("An invoice covers one property. Make one per property.");
    const lines = jobs.map((j) => { const left = r2(A.jobBudget(s, j) - A.jobBilled(s, j)); const amt = kind === "final" ? left : r2(Math.min(left, A.jobBudget(s, j) * (Number(pct) || 0) / 100));
      return { jobId: j.id, desc: `${j.title}${kind === "final" ? " (balance of the work)" : ` (${pct}% progress)`}`, amount: amt }; }).filter((l) => l.amount > 0);
    if (!lines.length) throw new Error("Nothing left to bill on that job.");
    const subtotal = r2(lines.reduce((n, l) => n + l.amount, 0)), tax = r2(subtotal * TAX / 100), total = r2(subtotal + tax);
    const inv = { id: nid("inv"), number: 2000 + nextNo(s, "inv"), company: COMPANY, clientId: jobs[0].clientId, propertyId: jobs[0].propertyId, kind, jobIds: jobs.map((j) => j.id), visitIds: visitIds || [], lines, subtotal, tax, total, depositApplied: [], issuedAt: null, createdAt: Date.now() };
    if (applyDeposit) { let need = total;
      [...new Set(jobs.map((j) => j.quoteId).filter(Boolean))].forEach((qid) => { const d = A.depositLeft(s, qid); if (!d || d.left <= 0 || need <= 0) return; const amt = r2(Math.min(d.left, need)); d.p.applied.push({ invoiceId: inv.id, amount: amt }); inv.depositApplied.push({ paymentId: d.p.id, amount: amt }); need = r2(need - amt); }); }
    s.invoices.push(inv); audit(s, "invoice", inv.id, `${iLabel(inv)} drafted (${kind}) for ${jobs.map(jLabel).join(", ")} · ${$m(total)}`); return inv;
  },
  issueInvoice(s, inv) { if (inv.issuedAt) throw new Error("Already issued."); inv.issuedAt = Date.now(); audit(s, "invoice", inv.id, `${iLabel(inv)} issued (sandbox: nothing is sent)`); },
  recordPayment(s, inv, amount) {
    if (!inv.issuedAt) throw new Error("Issue the invoice before recording a payment.");
    const p = { id: nid("pay"), company: COMPANY, clientId: inv.clientId, quoteId: null, invoiceId: inv.id, kind: "payment", amount: r2(amount), at: Date.now(), applied: [{ invoiceId: inv.id, amount: r2(amount) }] };
    s.payments.push(p); audit(s, "payment", p.id, `Payment received ${$m(p.amount)} on ${iLabel(inv)}`); return p;
  },
  invBalance(s, inv) {
    const dep = r2(inv.depositApplied.reduce((n, d) => n + d.amount, 0)); const paid = r2(s.payments.filter((p) => p.kind === "payment").reduce((n, p) => n + p.applied.filter((a) => a.invoiceId === inv.id).reduce((m, a) => m + a.amount, 0), 0));
    return { dep, paid, due: r2(inv.total - dep - paid) };
  },
};

/* ---------- Jobber read-only sync (simulated payload; real one would come from a server function holding the token) ---------- */
const gid = (type, n) => btoa(`gid://Jobber/${type}/${n}`);   // Jobber's encoded ids: stable, never the name or display number
function jobberSample() {
  const L = (n, name, qty, unitPrice, totalPrice, extra) => Object.assign({ id: gid("QuoteLineItem", n), name, quantity: qty, unitPrice, totalPrice }, extra || {});
  return {
    account: JB_ACCOUNT, fetchedAt: Date.now(),
    productsOrServices: [{ id: gid("ProductOrService", 1), name: "Sump discharge line extension", unit: "ft", defaultUnitPrice: 55 }, { id: gid("ProductOrService", 2), name: "Discharge elbow & clamps", unit: "ea", defaultUnitPrice: 15 }, { id: gid("ProductOrService", 3), name: "Window well cover", unit: "ea", defaultUnitPrice: 120 }],
    clients: [{ id: gid("Client", 9001), name: "Gina Test (sample)", phone: "613-555-0142", email: "gina.sample@example.com", billingAddress: { street: "PO Box 77", city: "Ottawa", postalCode: "K1A 0A1" },
      properties: [{ id: gid("Property", 501), label: "Home", street: "12 Maple Cres", city: "Ottawa", access: "Side gate, dog in yard" }, { id: gid("Property", 502), label: "Rental", street: "48 Birch St", city: "Gatineau", access: "Tenant: call 30 min before" }] }],
    requests: [{ id: gid("Request", 301), clientId: gid("Client", 9001), propertyId: gid("Property", 501), title: "Water in basement after rain; sump discharge freezes", createdAt: "2026-11-02" }],
    quotes: [{ id: gid("Quote", 7001), quoteNumber: 118, clientId: gid("Client", 9001), propertyId: gid("Property", 501), requestId: gid("Request", 301), quoteStatus: "approved", approvedAt: "2026-11-12", signature: "Gina Test", depositPct: 30,
      lineItems: [L(1, "Sump discharge line extension", 15, 55, 825), L(2, "Discharge elbow & clamps", 19, 15, 285), L(3, "Window well cover", 0, 120, 0), L(4, "Exterior membrane, north wall", 1, 4800, 4800, { optional: true, accepted: true }), L(5, "Interior drain tile", 1, 3900, 3900, { optional: true, accepted: false })] }],
    // A 2024 job at the rental, already invoiced in Jobber. One line has no quantity or unit price in Jobber: it stays blank here.
    jobs: [{ id: gid("Job", 6001), jobNumber: 1042, clientId: gid("Client", 9001), propertyId: gid("Property", 502), title: "Crack injection, east wall", status: "archived",
      lineItems: [{ id: gid("JobLineItem", 11), name: "Crack injection", quantity: null, unitPrice: null, totalPrice: 450 }, { id: gid("JobLineItem", 12), name: "Service call", quantity: 1, unitPrice: 0, totalPrice: 0 }],
      visits: [{ id: gid("Visit", 801), date: "2024-06-18", completed: true }] }],
    invoices: [{ id: gid("Invoice", 9101), invoiceNumber: 1650, clientId: gid("Client", 9001), propertyId: gid("Property", 502), jobIds: [gid("Job", 6001)], subtotal: 450, tax: 58.5, total: 508.5, issuedAt: "2024-06-20", paid: 508.5 }],
  };
}
// Turns the payload into planned operations without touching the store.
function syncPlan(s) {
  const P = s.jobber.payload, ops = [], k = (type, id) => `${P.account}:${type}:${id}`;
  const see = (type, id, fields, build) => {
    const key = k(type, id), localId = s.jobber.index[key];
    if (!localId) { ops.push({ op: "insert", type, key, fields, build }); return; }
    const snap = s.jobber.snap[key] || {}, local = get(type, localId); if (!local) { ops.push({ op: "conflict", type, key, why: "Deleted here; left deleted." }); return; }
    const changes = [], conflicts = [];
    for (const [f, v] of Object.entries(fields)) {
      if (JSON.stringify(v) === JSON.stringify(snap[f])) continue;                     // Jobber didn't change it
      let mine = f.split(".").reduce((o, p) => (o ? o[p] : undefined), local);
      if (type === "quotes" && f === "lines") { if (local.approved) { conflicts.push({ f, why: "The approved version is locked here. Jobber's change isn't applied." }); continue; } mine = curVersion(local).lines; }
      if (type === "jobs" && f === "lines") mine = local.lines.filter((l) => l.srcLineId).map((l) => ({ name: l.name, qty: l.qty, unit: l.unit, total: l.total }));
      if (JSON.stringify(mine) !== JSON.stringify(snap[f])) conflicts.push({ f, mine, theirs: v, why: "Changed here and in Jobber. Your edit is kept." });
      else changes.push({ f, from: mine, to: v });
    }
    ops.push({ op: conflicts.length ? "conflict" : changes.length ? "update" : "same", type, key, localId, changes, conflicts, fields });
  };
  const ql = (li) => li.map((x) => ({ id: x.id, name: x.name, desc: "", qty: x.quantity, unit: x.unitPrice, total: x.totalPrice, optional: !!x.optional, accepted: x.optional ? !!x.accepted : true }));
  P.clients.forEach((c) => {
    see("clients", c.id, { name: c.name, phone: c.phone, email: c.email, "billing.street": c.billingAddress.street, "billing.city": c.billingAddress.city }, (m) => ({ name: c.name, phone: c.phone, email: c.email, billing: { street: c.billingAddress.street, city: c.billingAddress.city, postal: c.billingAddress.postalCode } }));
    c.properties.forEach((p) => see("properties", p.id, { label: p.label, street: p.street, city: p.city }, (m) => ({ clientId: m(k("clients", c.id)), label: p.label, street: p.street, city: p.city, access: p.access || "" })));
  });
  P.requests.forEach((r) => see("requests", r.id, { issue: r.title }, (m) => ({ clientId: m(k("clients", r.clientId)), propertyId: m(k("properties", r.propertyId)), issue: r.title, photos: [], assessment: null, status: "converted", created: [] })));
  P.quotes.forEach((q) => see("quotes", q.id, { lines: ql(q.lineItems), status: q.quoteStatus }, (m) => {
    const lines = ql(q.lineItems), sums = quoteSums(lines, true);
    return { number: q.quoteNumber, clientId: m(k("clients", q.clientId)), propertyId: m(k("properties", q.propertyId)), requestId: m(k("requests", q.requestId)), status: q.quoteStatus,
      versions: [{ v: 1, at: Date.now(), lines: clone(lines) }], approved: q.quoteStatus === "approved" ? { v: 1, at: Date.parse(q.approvedAt), lines, ...sums, signature: { name: q.signature, at: Date.parse(q.approvedAt) }, deposit: { pct: q.depositPct, amount: r2(sums.total * q.depositPct / 100) } } : null, jobIds: [], lineToJob: {} }; }));
  P.jobs.forEach((j) => {
    see("jobs", j.id, { title: j.title, lines: j.lineItems.map((x) => ({ name: x.name, qty: x.quantity, unit: x.unitPrice, total: x.totalPrice })) }, (m) => ({ number: "JB-" + j.jobNumber, clientId: m(k("clients", j.clientId)), propertyId: m(k("properties", j.propertyId)), quoteId: null, requestId: null, title: j.title, kind: "oneoff", status: j.status === "archived" ? "closed" : "open", readyForInvoicing: null, internal: [], checklist: [], photos: [],
      lines: j.lineItems.map((x) => ({ id: nid("jl"), srcLineId: x.id, name: x.name, qty: x.quantity, unit: x.unitPrice, total: x.totalPrice })) }));
    j.visits.forEach((v) => see("visits", v.id, { date: v.date }, (m) => ({ jobId: m(k("jobs", j.id)), stageId: null, name: "Visit (from Jobber)", order: null, from: [], checklist: [], date: v.date, crewStart: "", crewEnd: "", arrival: "", crewId: "", confirmedAt: null, completedAt: v.completed ? Date.parse(v.date) : null })));
  });
  P.invoices.forEach((i) => see("invoices", i.id, { total: i.total }, (m) => ({ number: i.invoiceNumber, clientId: m(k("clients", i.clientId)), propertyId: m(k("properties", i.propertyId)), kind: "final", jobIds: i.jobIds.map((x) => m(k("jobs", x))), visitIds: [],
    lines: i.jobIds.map((x) => ({ jobId: m(k("jobs", x)), desc: "From Jobber", amount: i.subtotal })), subtotal: i.subtotal, tax: i.tax, total: i.total, depositApplied: [], issuedAt: Date.parse(i.issuedAt), createdAt: Date.parse(i.issuedAt), jobberPaid: i.paid })));
  return ops;
}
function syncApply(s, ops) {
  const m = (key) => s.jobber.index[key] || null; const n = { insert: 0, update: 0, conflict: 0, same: 0 };
  ops.forEach((o) => { n[o.op]++;
    if (o.op === "insert") { const rec = Object.assign({ id: nid(o.type.slice(0, 2)), company: COMPANY, source: { system: "jobber", account: s.jobber.payload.account, key: o.key } }, o.build(m));
      s[o.type].push(rec); s.jobber.index[o.key] = rec.id; s.jobber.snap[o.key] = clone(o.fields);
      if (o.type === "requests") { /* links to its quote are filled below */ } }
    else if (o.op === "update") { const rec = get(o.type, o.localId); o.changes.forEach((c) => {
      if (o.type === "quotes" && c.f === "lines") { rec.versions.push({ v: rec.versions.length + 1, at: Date.now(), lines: clone(c.to), from: "Jobber" }); s.jobber.snap[o.key][c.f] = clone(c.to); return; }
      if (o.type === "jobs" && c.f === "lines") { s.jobber.snap[o.key][c.f] = clone(c.to); rec.lines = rec.lines.filter((l) => !l.srcLineId).concat(c.to.map((l, i) => Object.assign({ id: nid("jl"), srcLineId: "jobber-" + i }, l))); return; }
      const ps = c.f.split("."); let t = rec; ps.slice(0, -1).forEach((p) => { t = t[p]; }); t[ps[ps.length - 1]] = clone(c.to); s.jobber.snap[o.key][c.f] = clone(c.to); }); }
    else if (o.op === "conflict" && o.conflicts) { o.conflicts.forEach((c) => { s.jobber.snap[o.key][c.f] = clone(c.theirs !== undefined ? c.theirs : o.fields[c.f]); }); }
  });
  // request → quote links for imported records
  s.quotes.filter((q) => q.source && q.requestId).forEach((q) => { const r = get("requests", q.requestId); if (r && !r.created.some((x) => x.id === q.id)) r.created.push({ type: "quotes", id: q.id }); });
  // Jobber invoices paid in full: the payment is history too
  s.invoices.filter((i) => i.source && i.jobberPaid && !s.payments.some((p) => p.invoiceId === i.id)).forEach((i) => s.payments.push({ id: nid("pay"), company: COMPANY, clientId: i.clientId, quoteId: null, invoiceId: i.id, kind: "payment", amount: i.jobberPaid, at: i.issuedAt, applied: [{ invoiceId: i.id, amount: i.jobberPaid }], source: { system: "jobber" } }));
  s.jobber.runs.unshift({ at: Date.now(), ...n }); audit(s, "sync", "", `Jobber sync (read-only): ${n.insert} new, ${n.update} updated, ${n.conflict} conflicts kept as they are here, ${n.same} unchanged`);
  return n;
}

// ---------- sample data ----------
function seed() {
  const crews = (C && C.crews && C.crews.length ? C.crews.filter((c) => c.active !== false).slice(0, 3).map((c) => ({ id: "c_" + c.id, name: c.name })) : []);
  const s = { v: 5, settings: Object.assign(defaultSettings(), { materials: defaultMaterials() }), company: COMPANY, counters: { quote: 200, job: 0, inv: 0, co: 0 }, crews: crews.length >= 2 ? crews : [{ id: "c1", name: "Crew A" }, { id: "c2", name: "Concrete Crew" }],
    clients: [], properties: [], requests: [], quotes: [], jobs: [], changeOrders: [], visits: [], time: [], materials: [], invoices: [], payments: [], audit: [],
    catalog: upgradeCatalog(defaultCatalog()), warranties: [], followups: {},
    jobber: { payload: jobberSample(), index: {}, snap: {}, runs: [] } };
  db = s;   // the workflow functions read the store being built (callers keep or restore db)
  syncApply(s, syncPlan(s));   // Gina came in from Jobber
  // A client made in Stockroom, with a job in progress (shows visits, labour, materials, billing).
  const cl = { id: "cl_north", company: COMPANY, name: "Northside Property Mgmt (sample)", phone: "613-555-0199", email: "office@northside.example", billing: { street: "200 Bank St, Suite 4", city: "Ottawa", postal: "K2P 1X1" }, leadSource: "Referral" };
  const pr = { id: "pr_north1", company: COMPANY, clientId: cl.id, label: "Building B", street: "75 Riverside Dr", city: "Ottawa", access: "Super: Marc, unit 101. Park in visitor spots." };
  s.clients.push(cl); s.properties.push(pr);
  const rq = { id: "rq_north", company: COMPANY, clientId: cl.id, propertyId: pr.id, issue: "Corner settling, door frames sticking", photos: ["Settled corner", "Door gap"], assessment: { date: addDays(today(), -20), window: "1:00–3:00 p.m.", crewId: s.crews[0].id }, status: "new", created: [] };
  s.requests.push(rq);
  const q = A.requestToQuote(s, rq);
  A.reviseQuote(s, q, [{ id: "l1", name: "Push pier", desc: "Installed to load-bearing soil", qty: 6, unit: 1850, total: 11100, optional: false }, { id: "l2", name: "Excavation & backfill", qty: 1, unit: 2400, total: 2400, optional: false }, { id: "l3", name: "Interior crack repair", qty: 2, unit: 450, total: 900, optional: true }]);
  q.versions.shift(); q.versions[0].v = 1;
  A.sendQuote(s, q); A.approveQuote(s, q, { signature: "Marc Sample", acceptedIds: ["l3"], depositPct: 25 }); A.recordDeposit(s, q, q.approved.deposit.amount);
  const [job] = A.convertQuote(s, q, { l1: "A", l2: "A", l3: "A" }, { A: "Pier stabilization, Building B" });
  job.internal.push({ at: Date.now() - 864e5 * 5, by: "Office", text: "Super is fine with early starts. Margin target 45%." });
  // Its stages came from the lines: Excavation, Crack injection, Pier installation, Backfill. The first is done.
  const stg = stagesOf(s, job.id), v1 = stg[0];
  Object.assign(v1, { date: addDays(today(), -6), crewId: s.crews[0].id, arrival: "7:30–8:00 a.m.", confirmedAt: Date.now() - 864e5 * 8 });
  A.setLocate(s, job, { ticket: "OOC 261121-4821", requested: addDays(today(), -12), marked: addDays(today(), -8), utilities: { gas: true, hydro: true, bell: true, water: true, sewer: true } });
  A.setPermit(s, job, { required: true, number: "26-118734 BLD", issued: addDays(today(), -15) });
  v1.checklist.forEach((c, i) => A.tick(s, v1, i, true, "Sample Foreman")); A.completeStage(s, v1);
  Object.assign(stg[1], { date: addDays(today(), 1), crewId: (s.crews[1] || s.crews[0]).id });
  Object.assign(stg[2], { date: addDays(today(), 2), crewId: s.crews[0].id, arrival: "7:30–8:00 a.m." }); A.tick(s, stg[2], 0, true, "Office");
  [["Sample Foreman", 34], ["Sample Labourer", 24]].forEach(([n, rate]) => s.time.push({ id: nid("t"), employee: n, rate, jobId: job.id, visitId: v1.id, date: v1.date, hours: 8 }));
  s.materials.push({ id: nid("m"), jobId: job.id, visitId: v1.id, kind: "issue", item: "Pier bracket kit", qty: 6, unitCost: 610, at: Date.now() - 864e5 * 6 }, { id: nid("m"), jobId: job.id, visitId: v1.id, kind: "issue", item: "Hydraulic cement (bag)", qty: 5, unitCost: 22.5, at: Date.now() - 864e5 * 6 }, { id: nid("m"), jobId: job.id, visitId: v1.id, kind: "return", item: "Hydraulic cement (bag)", qty: 1, unitCost: 22.5, at: Date.now() - 864e5 * 5 });
  job.photos.push({ stage: "Before", label: "NE corner" }, { stage: "During", label: "Piers 1–3" });
  const inv = A.createInvoice(s, { jobIds: [job.id], kind: "progress", pct: 40, applyDeposit: true }); A.issueInvoice(s, inv);
  // A request nobody has quoted yet, at Gina's rental (a quote isn't required: it can go straight to a job).
  const g = s.clients.find((c) => c.name.startsWith("Gina")), rental = s.properties.find((p) => p.clientId === g.id && p.label === "Rental");
  s.requests.push({ id: "rq_gina2", company: COMPANY, clientId: g.id, propertyId: rental.id, issue: "New hairline crack by the rear window", photos: ["Rear wall crack"], assessment: null, status: "new", created: [], at: Date.now() - 864e5 * 3 });
  s.audit = s.audit.slice(0, 40);
  return s;
}

// ---------- bulk test data: 1,000 made-up clients (800 finished, 200 spread over every step) ----------
// Names, streets and numbers are invented (phones 613-555-01xx, emails @example.com). Same output every time.
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function bulk(s, total = 1000) {
  const R = rng(20261205), pick = (a) => a[Math.floor(R() * a.length)], int = (lo, hi) => lo + Math.floor(R() * (hi - lo + 1)), chance = (p) => R() < p;
  const FIRST = ["Marc", "Julie", "Sophie", "Daniel", "Sarah", "Kevin", "Nathalie", "Chris", "Emily", "Ryan", "Isabelle", "Mark", "Jennifer", "Luc", "Amanda", "Patrick", "Mélanie", "Jason", "Karen", "Eric", "Priya", "Omar", "Wei", "Linh", "Fatima", "Tom", "Megan", "Steve", "Chantal", "Brian", "Lisa", "Michel", "Hannah", "Paul", "Rachel", "Alain", "Diane", "Greg", "Natalie", "Sam", "Josée", "Raj", "Ahmed", "Olivia", "Liam", "Noah", "Émilie", "Gabriel"];
  const LAST = ["Tremblay", "Gagnon", "Roy", "Côté", "Bouchard", "Gauthier", "Morin", "Lavoie", "Fortin", "Gagné", "Ouellet", "Pelletier", "Bélanger", "Lévesque", "Bergeron", "Leblanc", "Paquette", "Girard", "Simard", "Boucher", "Smith", "Brown", "Wilson", "MacDonald", "Taylor", "Campbell", "Anderson", "Johnston", "Stewart", "Thompson", "Martin", "Clarke", "Patel", "Singh", "Nguyen", "Chen", "Wong", "Ali", "Haddad", "Kowalski", "O'Brien", "Murphy", "Fraser", "Dubois", "Lambert", "Bisson", "Charron", "Lalonde"];
  const STREETS = ["Maple", "Cedar", "Birch", "Elm", "Pine", "Oak", "Willow", "Spruce", "Rideau", "Carling", "Merivale", "Baseline", "Woodroffe", "Greenbank", "Fallowfield", "Riverside", "Somerset", "Gladstone", "Holland", "Kirkwood", "Churchill", "Dovercourt", "Alta Vista", "Smyth", "Russell", "Innes", "St. Joseph", "Jeanne d'Arc", "Tenth Line", "Hazeldean", "March", "Eagleson", "Moodie", "Strandherd", "Longfields", "Prince of Wales", "Bridle Path", "Meadowlands", "Fisher", "Navaho", "Ridgewood", "Heron", "Walkley", "Cyrville", "Orchard", "Lakeview", "Hillcrest", "Parkdale"];
  const SUF = ["St", "Ave", "Rd", "Cres", "Dr", "Way", "Crt", "Pl", "Blvd"];
  const CITIES = ["Ottawa", "Ottawa", "Ottawa", "Ottawa", "Kanata", "Kanata", "Orléans", "Orléans", "Nepean", "Nepean", "Barrhaven", "Gatineau", "Stittsville", "Manotick", "Rockland", "Carleton Place", "Gloucester", "Arnprior", "Embrun", "Aylmer"];
  const ACCESS = ["", "", "", "Side gate on the left", "Dog in the yard", "Park on the street", "Tenant: call 30 min ahead", "Lockbox, code from the office", "Low hydro wires over the driveway", "Narrow side yard: hand dig only", "Shared driveway, keep it clear", "Deck over the work area"];
  const SIDES = ["north", "south", "east", "west", "front", "back"];
  const EMP = [["Jordan P.", 34], ["Alex R.", 30], ["Mathieu G.", 32], ["Tyler B.", 24], ["Dylan M.", 23], ["Kyle S.", 26], ["Samuel L.", 28], ["Nick D.", 25], ["Owen C.", 22], ["Ben T.", 29]];
  const L = (name, qty, unit, optional) => ({ id: nid("l"), name, desc: "", qty, unit, total: r2(qty * unit), optional: !!optional });
  const PK = {
    crack: { w: 30, title: (sd) => `Crack injection, ${sd} wall`, issue: (sd) => pick([`Crack in the ${sd} wall leaking every spring`, `Vertical crack by the ${sd} window, wet after rain`, `Hairline crack in the poured wall letting water in`, `Water on the floor below a crack on the ${sd} side`]), lines: (sd) => [L(`Crack injection, ${sd} wall`, int(1, 3), int(45, 65) * 10)], mat: [["Epoxy injection kit", 85, 1, 3]] },
    wp: { w: 24, title: (sd) => `Exterior waterproofing, ${sd} wall`, issue: (sd) => pick([`Water coming in along the ${sd} wall after heavy rain`, `Damp ${sd} wall with white staining`, `Wet carpet in the basement every spring`, `Musty smell and damp drywall on the ${sd} side`]), lines: (sd) => [L(`Exterior waterproofing membrane, ${sd} wall`, int(18, 60), int(165, 230))], mat: [["Membrane roll", 240, 2, 6], ["Dimple board roll", 180, 1, 4], ["Termination bar (10 ft)", 18, 4, 10]] },
    pier: { w: 12, title: () => "Foundation stabilization", issue: (sd) => pick([`${sd[0].toUpperCase() + sd.slice(1)} corner is sinking, cracks over the doors`, `Doors sticking and floor sloping to the ${sd}`, `Stair-step cracks in the ${sd} wall`]), lines: () => [L("Push pier", int(4, 12), int(175, 195) * 10), L("Excavation & backfill", 1, int(18, 36) * 100)], mat: [["Pier bracket kit", 610, 4, 12], ["Pier tube (7 ft)", 95, 8, 30]] },
    sump: { w: 13, title: () => "Sump pump & discharge", issue: () => pick(["Sump pump failed during the last storm", "Pit overflowing, pump runs non-stop", "Discharge line freezes every winter", "No sump pit, water at the floor drain"]), lines: () => [L("Sump pump & pit installation", 1, int(125, 165) * 10), L("Sump discharge line extension", int(10, 30), 55)], mat: [["Sump pump 1/2 HP", 310, 1, 1], ["Sump pit liner", 95, 1, 1], ["ABS pipe (10 ft)", 32, 2, 4]] },
    tile: { w: 10, title: (sd) => `Drain tile, ${sd} side`, issue: () => pick(["Water at the floor and wall joint all around", "Old clay weeping tile collapsed", "Basement floods after snowmelt"]), lines: (sd) => [L(`Exterior drain tile, ${sd} wall`, int(20, 60), int(75, 95))], mat: [["Weeping tile with sock (100 ft)", 145, 1, 2], ["Clear stone (tonne)", 48, 2, 6]] },
    ww: { w: 11, title: () => "Window wells", issue: () => pick(["Window well fills with water, leak at the basement window", "Rotten window well, soil against the window"]), lines: () => [L("Window well & cover", int(1, 3), int(42, 56) * 10)], mat: [["Steel window well", 145, 1, 3], ["Polycarbonate cover", 88, 1, 3]] },
  };
  const keys = Object.keys(PK), wsum = keys.reduce((n, k) => n + PK[k].w, 0);
  const pkPick = (not) => { for (;;) { let r = R() * wsum; for (const k of keys) { r -= PK[k].w; if (r < 0) { if (k !== not) return k; break; } } } };
  const plan = [["paid", 770], ["owing", 30], ["request", 35], ["quote", 30], ["approved", 20], ["inprog", 85], ["toinvoice", 30]].flatMap(([k, n]) => Array(Math.round(n * total / 1000)).fill(k));
  const t0 = today(), at = (key, hr) => new Date(`${key}T${String(hr).padStart(2, "0")}:${String(int(0, 59)).padStart(2, "0")}:00`).getTime();
  const offset = (k) => { for (;;) { const o = k === "paid" ? int(120, 1095) : k === "owing" ? int(110, 300) : k === "toinvoice" ? int(45, 80) : k === "inprog" ? int(25, 55) : k === "approved" ? int(3, 25) : k === "quote" ? int(2, 30) : int(0, 20); const m = Number(addDays(t0, -o).slice(5, 7)); if (o < 100 || ![12, 1, 2, 3].includes(m) || chance(0.2)) return o; } };
  const plans = plan.map((kind) => ({ kind, off: offset(kind) })).sort((a, b) => b.off - a.off);
  // Phone numbers: the fictional 555-01xx range, one per client, mostly Ottawa-area codes.
  const AREA = [[613, 6], [343, 3], [819, 2], [873, 1], [705, 0.4], [905, 0.4], [416, 0.3], [647, 0.3], [289, 0.3], [249, 0.3], [226, 0.3]];
  const pool = new Map(AREA.map(([a]) => [a, Array.from({ length: 100 }, (_, i) => i).filter((n) => !(a === 613 && (n === 42 || n === 99))).sort(() => R() - 0.5)]));
  const wpick = (arr) => { let r = R() * arr.reduce((n, x) => n + x[1], 0); return (arr.find((x) => (r -= x[1]) < 0) || arr[0])[0]; };
  const phoneNo = () => { const a = wpick(AREA.filter(([c]) => pool.get(c).length)); return `${a}-555-01${String(pool.get(a).pop()).padStart(2, "0")}`; };
  // Lead sources: clients who became work lean on referrals and search; open leads lean on ads and Facebook.
  const SRC_WON = [["Google search", 26], ["Referral", 24], ["Repeat client", 10], ["Google ads", 9], ["Home inspector", 10], ["Realtor", 7], ["Facebook", 4], ["Truck/yard sign", 5], ["Home show", 3], ["Other", 2]];
  const SRC_OPEN = [["Google search", 24], ["Referral", 8], ["Repeat client", 3], ["Google ads", 24], ["Home inspector", 8], ["Realtor", 8], ["Facebook", 16], ["Truck/yard sign", 5], ["Home show", 3], ["Other", 1]];
  const leadFor = (kind) => (chance(0.06) ? null : wpick(kind === "request" || kind === "quote" ? SRC_OPEN : SRC_WON));
  // Locates: "good" is marked a few days before the dig, "old" was marked about two months back, "req" isn't marked yet.
  const giveLocate = (j, on, mode) => { const marked = mode === "req" ? null : addDays(on, -(mode === "old" ? int(52, 75) : int(2, 6))), requested = marked ? addDays(marked, -int(3, 6)) : addDays(t0, -int(1, 5));
    j.locate = { ticket: `OOC ${requested.replace(/-/g, "").slice(2)}-${int(1000, 9999)}`, requested, marked, expires: null, utilities: mode === "req" ? { gas: chance(0.6), hydro: chance(0.5), bell: false, water: chance(0.6), sewer: chance(0.6) } : { gas: true, hydro: true, bell: true, water: true, sewer: true } }; };
  const CLAIMS = ["Damp spot where the crack was injected", "Water at the floor by the repaired wall", "Sump pump not starting", "New crack near the piers", "Window well cover cracked", "Discharge line came loose"];
  const used = new Set(), realNow = Date.now; let clock = realNow();
  Date.now = () => clock;
  try {
    plans.forEach(({ kind, off }) => {
      let d = addDays(t0, -off); clock = at(d, int(8, 16));
      const step = (n) => { d = addDays(d, n); if (d > t0) d = t0; clock = at(d, int(8, 17)); };
      const company = chance(0.1); let first, last; do { first = pick(FIRST); last = pick(LAST); } while (!company && used.has(first + last) && used.size < FIRST.length * LAST.length); used.add(first + last); const plain = (x) => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");
      const name = company ? pick([`${last} Property Management`, `${last} Holdings`, `${pick(STREETS)} Condominium Corp. ${int(100, 999)}`, `${last} Rentals`]) : `${first} ${last}`;
      const addr = () => `${int(10, 2999)} ${pick(STREETS)} ${pick(SUF)}`, city = pick(CITIES);
      const cl = { id: nid("cl"), company: COMPANY, name, phone: phoneNo(), email: `${company ? plain(last) + ".office" : plain(first) + "." + plain(last)}@example.com`, billing: { street: chance(0.15) ? `PO Box ${int(10, 900)}` : "", city, postal: `K${int(1, 4)}${pick("ABCEGHJKLMNPRSTVXY")} ${int(1, 9)}${pick("ABCEGHJKLMNPRSTVXY")}${int(1, 9)}` }, bulk: true, leadSource: leadFor(kind) };
      s.clients.push(cl);
      const props = Array.from({ length: company ? int(1, 3) : chance(0.1) ? 2 : 1 }, (_, i) => ({ id: nid("pr"), company: COMPANY, clientId: cl.id, label: company ? `Building ${"ABC"[i]}` : ["Home", "Rental", "Cottage"][i], street: addr(), city: i ? pick(CITIES) : city, access: pick(ACCESS) }));
      if (!cl.billing.street) cl.billing.street = props[0].street;
      s.properties.push(...props);
      const p = pick(props), sd = pick(SIDES), main = pkPick(), second = chance(0.25) ? pkPick(main) : null;
      const lines = PK[main].lines(sd).concat(second ? PK[second].lines(pick(SIDES)) : []);
      if (chance(0.25)) { const o = PK[pkPick(main)].lines(pick(SIDES))[0]; o.optional = true; lines.push(o); }
      const rq = { id: nid("rq"), company: COMPANY, clientId: cl.id, propertyId: p.id, issue: PK[main].issue(sd), photos: chance(0.6) ? ["Client photo"] : [], assessment: null, status: "new", created: [], at: clock, leadSource: null };
      s.requests.push(rq); rq.leadSource = cl.leadSource;
      const crew = pick(s.crews), win = pick(["8:00–10:00 a.m.", "10:00 a.m.–12:00 p.m.", "1:00–3:00 p.m."]);
      if (kind === "request") { if (chance(0.5)) rq.assessment = { date: addDays(t0, int(0, 14)), window: win, crewId: crew.id }; return; }
      step(int(1, 4)); rq.assessment = { date: d, window: win, crewId: crew.id };
      step(int(1, 6)); const q = A.requestToQuote(s, rq); A.reviseQuote(s, q, lines); q.versions.shift(); q.versions[0].v = 1;
      if (chance(0.15)) { step(int(1, 3)); A.reviseQuote(s, q, lines.map((l) => Object.assign({}, l, { unit: r2(l.unit * 0.95), total: r2(l.qty * l.unit * 0.95) }))); }
      if (kind === "quote") { const sub = pick(["draft", "sent", "sent", "changes"]); if (sub !== "draft") { step(1); A.sendQuote(s, q); } if (sub === "changes") { step(int(2, 6)); A.requestChanges(s, q, pick(["Can you split it into two phases?", "Is the window well optional?", "Need it done before the fall", "Please price a cheaper membrane"])); } return; }
      step(1); A.sendQuote(s, q); step(int(2, 15));
      const pct = chance(0.6) ? pick([25, 30]) : 0, acc = curVersion(q).lines.filter((l) => l.optional && chance(0.5)).map((l) => l.id);
      A.approveQuote(s, q, { signature: company ? `${first} ${last}` : name, acceptedIds: acc, depositPct: pct });
      if (pct && (kind !== "approved" || chance(0.5))) A.recordDeposit(s, q, q.approved.deposit.amount);
      if (kind === "approved") return;
      step(int(1, 4));
      const live = q.approved.lines.filter((l) => l.accepted && (lineTotal(l) || 0) !== 0), split = second && chance(0.3);
      const alloc = {}; live.forEach((l, i) => { alloc[l.id] = split && i >= PK[main].lines(sd).length ? "B" : "A"; });
      const jobs = A.convertQuote(s, q, alloc, { A: PK[main].title(sd), B: second ? PK[second].title(pick(SIDES)) : "" });
      const done = kind === "paid" || kind === "owing" || kind === "toinvoice";
      let sdate = done ? addDays(d, int(5, 30)) : null;
      jobs.forEach((j) => {
        const stg = stagesOf(s, j.id), jcrew = chance(0.7) ? crew : pick(s.crews), k = done ? stg.length : int(0, stg.length - 1);
        stg.forEach((x, i) => {
          if (done) { x.date = sdate > t0 ? t0 : sdate; sdate = addDays(sdate, int(1, 3)); }
          else if (i < k) x.date = addDays(t0, -(k - i) * int(2, 4));
          else x.date = i === stg.length - 1 && i > k && chance(0.25) ? null : addDays(t0, (i - k) * 2 + int(0, 8));
          x.crewId = x.date ? jcrew.id : ""; x.arrival = win; if (x.date && chance(0.8) && (done || i <= k)) x.confirmedAt = at(addDays(x.date, -2), 10);
          if (i < k) { if (!locOk(s, x)) giveLocate(j, x.date, "good"); clock = at(x.date, 15); x.checklist.forEach((c, n) => A.tick(s, x, n, true, jcrew.name)); A.completeStage(s, x);
            EMP.slice().sort(() => R() - 0.5).slice(0, int(2, 3)).forEach(([e, rate]) => s.time.push({ id: nid("t"), employee: e, rate, jobId: j.id, visitId: x.id, date: x.date, hours: int(6, 10) })); }
          else if (i === k && x.date && x.date <= t0) x.checklist.slice(0, int(1, Math.max(1, x.checklist.length - 1))).forEach((c, n) => A.tick(s, x, n, true, jcrew.name));
        });
        if (!done) { const od = stg.find((x) => !x.completedAt && digs(s, x)); if (od && !locOk(s, od)) { const r0 = R(), on = od.date && od.date < t0 ? od.date : t0;
          if (r0 < 0.45) giveLocate(j, on, "good"); else if (r0 < 0.62) giveLocate(j, on, "req"); else if (r0 >= 0.88) giveLocate(j, on, "old"); } }
        if (j.lines.some((l) => /pier/i.test(l.name))) { const f0 = stg.find((x) => x.date), base = f0 ? f0.date : t0; j.permit = { required: true, number: done || chance(0.75) ? `${base.slice(2, 4)}-${int(100000, 999999)} BLD` : "", issued: null }; if (j.permit.number) j.permit.issued = addDays(base, -int(5, 25)); }
        const first1 = stg.find((x) => x.date && x.date <= t0);
        // Stockroom issues what the master list says the lines need (rounded up), with the odd extra or return.
        if (first1) materialsFor(s, j.lines).rows.forEach((r) => { const qn = r.order + (chance(0.15) ? 1 : 0); s.materials.push({ id: nid("m"), jobId: j.id, visitId: first1.id, kind: "issue", item: r.mat.name, qty: qn, unitCost: r.mat.cost, at: at(first1.date, 7) });
          if (qn > 1 && chance(0.2)) s.materials.push({ id: nid("m"), jobId: j.id, visitId: first1.id, kind: "return", item: r.mat.name, qty: 1, unitCost: r.mat.cost, at: at(first1.date, 17) }); });
        // Costs sized to the job: most land at 35–65% of the price, a few run over.
        const budget = A.jobBudget(s, j), ratio = chance(0.08) ? 0.8 + R() * 0.35 : 0.35 + R() * 0.3, mine = (arr) => arr.filter((x) => x.jobId === j.id);
        const mats = mine(s.materials), matCost = () => mats.reduce((n, m) => n + (m.kind === "issue" ? 1 : -1) * m.qty * m.unitCost, 0);
        const tm = mine(s.time), have = tm.reduce((n, x) => n + x.hours * x.rate, 0), share = stg.filter((x) => x.completedAt).length / stg.length;
        if (have) { const f = Math.max(budget * ratio - Math.max(0, matCost()), budget * 0.12) * share / have; tm.forEach((x) => { x.hours = Math.max(1, Math.round(x.hours * f * 2) / 2); }); }
        const lastDone = stg.filter((x) => x.completedAt).pop();
        if (done && lastDone) { d = lastDone.date; clock = at(d, 16); j.checklist.forEach((c) => { c.by = jcrew.name; c.at = clock; }); j.photos.push({ stage: "Before", label: "Site" }, { stage: "After", label: "Finished" });
          if (chance(0.9)) j.signoff = { name: company ? `${first} ${last}` : name, at: clock, img: null, by: jcrew.name };
          A.completeJob(s, j);
          const w = s.warranties[s.warranties.length - 1];
          if (w && w.jobId === j.id && kind === "paid") { const ck = clock;
            if (chance(0.05)) { const td = addDays(lastDone.date, int(150, 900)); if (td < t0 && w.items.some((it) => it.transferable && itemActive(it, td))) { clock = at(td, 11); let nl; do { nl = pick(LAST); } while (nl === last); A.transferWarranty(s, w, `${pick(FIRST)} ${nl}`, td); } }
            if (chance(0.05)) { const cd = addDays(lastDone.date, int(40, 700)); if (cd < t0) { clock = at(cd, 10); A.claimWarranty(s, w, pick(CLAIMS)); const c = w.claims[w.claims.length - 1], cl2 = addDays(cd, int(4, 20));
              if (cl2 < t0 && chance(0.7)) { clock = at(cl2, 14); A.closeClaim(s, w, c, pick(["Fixed under warranty", "Fixed under warranty", "Not a defect: no work needed", "Not covered: explained to the client"])); } } }
            clock = ck; }
          step(int(0, 2)); A.readyForInvoicing(s, j); }
        if (kind === "toinvoice") { if (chance(0.4)) A.createInvoice(s, { jobIds: [j.id], kind: "final", applyDeposit: true }); return; }
        if (kind === "inprog") { if (k && chance(0.3)) { clock = at(addDays(t0, -int(1, 10)), 11); const inv = A.createInvoice(s, { jobIds: [j.id], kind: "progress", pct: pick([40, 50]), applyDeposit: true }); A.issueInvoice(s, inv); const due = A.invBalance(s, inv).due; if (due > 0 && chance(0.6)) { clock += 864e5 * int(1, 5); A.recordPayment(s, inv, due); } } return; }
        if (!done) return;
        step(int(0, 3)); const inv = A.createInvoice(s, { jobIds: [j.id], kind: "final", applyDeposit: true }); A.issueInvoice(s, inv);
        const due = A.invBalance(s, inv).due; if (due <= 0) return;
        if (kind === "paid") { step(int(3, 30)); A.recordPayment(s, inv, due); }
        else if (chance(0.5)) { step(int(5, 20)); A.recordPayment(s, inv, r2(due / 2)); }
      });
    });
  } finally { Date.now = realNow; }
  s.audit.sort((a, b) => b.at - a.at); s.bulk = { clients: total, at: Date.now() };
  return s;
}
const fullSample = () => { const s = seed(); bulk(s, 1000); db = s; return s; };

// ---------- screens ----------
const office = () => ui.as === "office";
const go = (rec) => { ui.stack.push(rec); draw(); window.scrollTo(0, 0); };
const tab = (t) => { ui.tab = t; ui.stack = []; draw(); window.scrollTo(0, 0); };
const run = (f) => { try { f(); save(); draw(); } catch (e) { C.toast(e.message, 4500); } };
const kv = (pairs) => h("dl", { class: "nf-kv" }, ...pairs.filter((p) => p[1] != null && p[1] !== "").flatMap(([k, v]) => [h("dt", { text: k }), h("dd", {}, v)]));
const recLabel = (type, x) => type === "quotes" ? qLabel(x) : type === "jobs" ? jLabel(x) + " · " + x.title : type === "invoices" ? iLabel(x) : type === "requests" ? "Request · " + (x.issue.length > 56 ? x.issue.slice(0, 54) + "…" : x.issue) : type === "visits" ? "Visit · " + fmtD(x.date) : type === "changeOrders" ? `Change order #${x.number}` : type === "properties" ? x.label + " · " + x.street : type === "clients" ? x.name : type === "warranties" ? `Warranty ${x.number}` : type;
const short = (type, x) => !x ? "…" : type === "clients" ? x.name : type === "properties" ? x.label : type === "requests" ? "Request" : type === "quotes" ? qLabel(x) : type === "jobs" ? jLabel(x) : type === "visits" ? x.name || "Stage" : type === "invoices" ? iLabel(x) : type === "warranties" ? `Warranty ${x.number}` : `Change order #${x.number}`;

// Icons (stroke, 24px grid)
const ICON = {
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  columns: '<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="11" rx="1.5"/><rect x="17" y="4" width="4" height="7" rx="1.5"/>',
  calendar: '<rect x="3" y="4.5" width="18" height="16.5" rx="2"/><path d="M16 2.5v4M8 2.5v4M3 10h18"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.3-4.6L4 8M4 13a8 8 0 0 0 14.3 4.6L20 16"/><path d="M4 3.5V8h4.5M20 20.5V16h-4.5"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8.2 12.2 2.6 2.6 5-5.6"/>',
  map: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z"/><path d="M9 4v14M15 6v14"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  home: '<path d="M3 11.2 12 4l9 7.2"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5h4v5"/>',
  inbox: '<path d="M3 13h5l1.2 3h5.6l1.2-3h5"/><path d="M5.5 5h13L21 13v6H3v-6z"/>',
  file: '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  brief: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M3 12.5h18"/>',
  receipt: '<path d="M6 3h12v18l-3-1.8-3 1.8-3-1.8L6 21z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  edit: '<path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17z"/>',
  pin: '<path d="M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="9" r="2.5"/>',
  phone: '<path d="M5 4h3.5l2 5L8 10.5a11 11 0 0 0 5.5 5.5L15 13.5l5 2V19a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 6.5 8.5 6 8.5-6"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/>',
  swap: '<path d="M4 8h14l-3.5-3.5M20 16H6l3.5 3.5"/>',
  alert: '<path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.2v.1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.1"/>',
  camera: '<path d="M4 8h3.2L9 5h6l1.8 3H20v11H4z"/><circle cx="12" cy="13.2" r="3.4"/>',
  msg: '<path d="M4 5h16v11H9l-5 4z"/>',
  dollar: '<path d="M12 3v18M16.5 7H10a3 3 0 0 0 0 6h4a3 3 0 0 1 0 6H7"/>',
  truck: '<path d="M2 6h12v10H2zM14 9.5h4.2L22 13v3h-8"/><circle cx="6" cy="17.5" r="1.8"/><circle cx="17.5" cy="17.5" r="1.8"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  x: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  list: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="m3.5 6 1.3 1.3L7.2 5M3.5 12l1.3 1.3 2.4-2.3M3.5 18l1.3 1.3 2.4-2.3"/>',
  up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/>',
  shield: '<path d="M12 3 4.5 6v5.6c0 4.5 3.1 8.3 7.5 9.4 4.4-1.1 7.5-4.9 7.5-9.4V6z"/><path d="m8.8 12 2.2 2.2 4.2-4.4"/>',
  bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.6 2H4.4z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>', left: '<path d="m15 6-6 6 6 6"/>',
  pen: '<path d="M14.5 4.5 19.5 9.5 9 20H4v-5z"/><path d="M3 21.5h18"/>',
  db: '<ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v13c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-13M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>',
};
const ico = (k, cls) => { const s = el("span", "nf-ic" + (cls ? " " + cls : "")); s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k] || ""}</svg>`; return s; };
const TYPE = { clients: ["Client", "user"], properties: ["Property", "home"], requests: ["Request", "inbox"], quotes: ["Quote", "file"], jobs: ["Job", "brief"], visits: ["Stage", "layers"], invoices: ["Invoice", "receipt"], changeOrders: ["Change order", "swap"], warranties: ["Warranty", "shield"] };
const TABS = [["clients", "Clients", "users"], ["pipeline", "Pipeline", "columns"], ["followups", "Follow-ups", "bell"], ["jobsTab", "Jobs", "brief"], ["schedule", "Schedule", "calendar"], ["warranties", "Warranties", "shield"], ["settings", "Settings", "gear"], ["sync", "Jobber sync", "refresh"], ["checks", "Checks", "check"], ["plan", "Plan", "map"], ["log", "Activity", "clock"]];
const BADGE = { draft: ["neutral", "Draft"], sent: ["info", "Awaiting response"], changes: ["warn", "Changes requested"], approved: ["ok", "Approved"], converted: ["ok", "Converted"], new: ["info", "New"],
  open: ["accent", "Active"], complete: ["ok", "Completed"], closed: ["neutral", "Archived"], scheduled: ["info", "Scheduled"], confirmed: ["accent", "Confirmed"], done: ["ok", "Completed"], inprog: ["accent", "In progress"], unscheduled: ["warn", "Unscheduled"],
  issued: ["warn", "Awaiting payment"], paid: ["ok", "Paid"], invdraft: ["neutral", "Draft"], covered: ["ok", "Covered by deposit"], ready: ["warn", "Ready to invoice"], recurring: ["neutral", "Recurring"], jobber: ["neutral", "From Jobber"], codraft: ["neutral", "Awaiting approval"], merged: ["info", "Merged into job"],
  loc_missing: ["danger", "No locate"], loc_requested: ["warn", "Locate requested"], loc_expired: ["danger", "Locate expired"], loc_expiring: ["warn", "Locate expiring"], loc_valid: ["ok", "Locate valid"],
  w_active: ["ok", "Active"], w_expired: ["neutral", "Expired"], w_claim: ["warn", "Claim open"], w_danger: ["danger", "Overdue"], w_void: ["danger", "Void"], transferred: ["info", "Transferred"] };
const badge = (k, text) => { const b = BADGE[k] || ["neutral", k]; return h("span", { class: "nf-badge " + b[0] }, el("i"), text || b[1]); };
const visitState = (x) => x.completedAt ? "done" : x.checklist && x.checklist.some((c) => c.done) ? "inprog" : x.confirmedAt ? "confirmed" : x.date ? "scheduled" : "unscheduled";
const chkCount = (x) => `${(x.checklist || []).filter((c) => c.done).length} of ${(x.checklist || []).length}`;
const invState = (i) => { const b = A.invBalance(db, i); return !i.issuedAt ? (b.due <= 0 ? "covered" : "invdraft") : b.due <= 0 ? "paid" : "issued"; };
const btn = (label, onclick, kind, o) => h("button", { class: "nf-btn " + (kind || "secondary"), type: "button", onclick, disabled: o && o.disabled }, o && o.icon ? ico(o.icon) : null, label);
const AV = ["info", "violet", "teal", "accent", "ok"];
const avatar = (name, cls) => { let x = 0; for (const ch of String(name)) x = (x * 31 + ch.charCodeAt(0)) >>> 0; return el("span", `nf-av ${AV[x % AV.length]} ${cls || ""}`, String(name || "?").split(/\s+/).filter((w) => /\w/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join("")); };
const panel = (title, o, ...kids) => h("section", { class: "nf-panel" + (o && o.cls ? " " + o.cls : "") }, title ? h("header", { class: "nf-ph" }, h("div", { class: "nf-ph-t" }, o && o.icon ? ico(o.icon) : null, h("div", {}, el("h3", null, title), o && o.sub ? el("p", null, o.sub) : null)), o && o.action ? h("div", { class: "nf-ph-a" }, ...[].concat(o.action)) : null) : null, h("div", { class: "nf-pb" }, ...kids));
const empty = (icon, title, text, action) => h("div", { class: "nf-empty" }, ico(icon), el("b", null, title), text ? el("p", null, text) : null, action || null);
const callout = (kind, icon, ...kids) => h("div", { class: "nf-callout " + kind }, ico(icon), h("div", {}, ...kids));
const link = (type, id, text) => h("button", { class: "nf-link", type: "button", onclick: () => go({ type, id }) }, text);
const pageHead = (title, sub, actions) => h("div", { class: "nf-pagehead" }, h("div", {}, el("h1", null, title), sub ? el("p", null, sub) : null), actions && actions.length ? h("div", { class: "nf-acts" }, ...actions) : null);
const layout = (main, side) => h("div", { class: "nf-layout" }, h("div", { class: "nf-main" }, ...main.filter(Boolean)), h("aside", { class: "nf-side" }, ...side.filter(Boolean)));
// Table: cols [{ l, cls: "num" | "hide-sm" … }], rows [{ cells, go?, cls? }]
function table(cols, rows, tpl, o) {
  const t = h("div", { class: "nf-table" + (o && o.cls ? " " + o.cls : ""), style: `--cols:${tpl}` }, h("div", { class: "nf-tr nf-thead" }, ...cols.map((c) => el("span", c.cls || "", c.l))));
  rows.forEach((r) => t.append(h(r.go ? "button" : "div", { class: "nf-tr" + (r.go ? " click" : "") + (r.cls ? " " + r.cls : ""), type: r.go ? "button" : null, onclick: r.go || null }, ...r.cells.map((c, i) => h("span", { class: (cols[i] && cols[i].cls) || "" }, c)))));
  if (o && o.foot) t.append(h("div", { class: "nf-tr nf-tfoot" }, ...o.foot.map((c, i) => h("span", { class: (cols[i] && cols[i].cls) || "" }, c))));
  return t;
}
const cellMain = (title, sub, lead) => h("span", { class: "nf-cell" }, lead || null, h("span", {}, el("b", null, title), sub ? el("small", null, sub) : null));
function recHead({ type, title, eyebrow, sub, badges, actions, kpis, lead }) {
  const [tl, ic] = TYPE[type];
  return h("header", { class: "nf-rh" },
    h("div", { class: "nf-rh-top" },
      h("div", { class: "nf-rh-id" }, lead || ico(ic, "nf-tile t-" + type),
        h("div", { class: "nf-rh-text" }, el("div", "nf-eyebrow", eyebrow || tl), h("div", { class: "nf-rh-title" }, el("h1", null, title), ...(badges || []).filter(Boolean)),
          sub && sub.length ? h("div", { class: "nf-rh-sub" }, ...sub.filter(Boolean).map((s) => h("span", {}, s))) : null)),
      actions && actions.filter(Boolean).length ? h("div", { class: "nf-acts" }, ...actions.filter(Boolean)) : null),
    kpis && kpis.length ? h("div", { class: "nf-kpis" }, ...kpis.map(([l, v, note, cls]) => h("div", { class: "nf-kpi " + (cls || "") }, el("span", null, l), el("b", null, v), note ? el("small", null, note) : null))) : null);
}
const where = (x) => { const c = get("clients", x.clientId), p = get("properties", x.propertyId); return [c ? link("clients", c.id, c.name) : null, p ? h("span", { class: "nf-addr" }, ico("pin"), `${p.street}, ${p.city}`) : null]; };

// The workflow a record belongs to, start to finish.
function flowOf(type, x) {
  let quote = null, request = null, jobs = [];
  if (type === "quotes") quote = x; if (type === "requests") request = x; if (type === "jobs") jobs = [x];
  if (type === "visits" || type === "changeOrders") jobs = [get("jobs", x.jobId)].filter(Boolean);
  if (type === "invoices") jobs = x.jobIds.map((id) => get("jobs", id)).filter(Boolean);
  if (!quote && jobs[0] && jobs[0].quoteId) quote = get("quotes", jobs[0].quoteId);
  if (!request) request = get("requests", (quote && quote.requestId) || (jobs[0] && jobs[0].requestId));
  if (request && !quote) { const q = request.created.find((c) => c.type === "quotes"); if (q) quote = get("quotes", q.id); }
  if ((type === "quotes" || type === "requests") && quote && quote.jobIds.length) jobs = quote.jobIds.map((id) => get("jobs", id)).filter(Boolean);
  if (type === "requests" && !jobs.length) jobs = request.created.filter((c) => c.type === "jobs").map((c) => get("jobs", c.id)).filter(Boolean);
  return { request, quote, jobs, visits: db.visits.filter((v) => jobs.some((j) => j.id === v.jobId)), invoices: db.invoices.filter((i) => i.jobIds.some((id) => jobs.some((j) => j.id === id))) };
}
function tracker(type, x) {
  const f = flowOf(type, x), steps = [];
  const node = (t, r, title, meta, b) => h("button", { class: "nf-step-rec" + (r.id === x.id ? " cur" : ""), type: "button", onclick: () => r.id !== x.id && go({ type: t, id: r.id }) }, h("span", {}, el("b", null, title), meta ? el("small", null, meta) : null), b || null);
  const step = (t, label, kids, none) => steps.push(h("li", { class: "nf-step" + (kids.length ? " has" : "") }, ico(TYPE[t][1], "nf-step-ic t-" + t), h("div", { class: "nf-step-b" }, el("span", "nf-step-l", label), ...(kids.length ? kids : [el("small", "nf-step-none", none)]))));
  step("requests", "Request", f.request ? [node("requests", f.request, f.request.issue.length > 44 ? f.request.issue.slice(0, 42) + "…" : f.request.issue, f.request.assessment ? "Assessment " + fmtD(f.request.assessment.date) : "", badge(f.request.status))] : [], "None (optional)");
  step("quotes", "Quote", f.quote ? [node("quotes", f.quote, qLabel(f.quote), $m((f.quote.approved || quoteSums(curVersion(f.quote).lines)).total), badge(f.quote.status))] : [], "None (optional)");
  step("jobs", f.jobs.length > 1 ? `Jobs (${f.jobs.length})` : "Job", f.jobs.map((j) => node("jobs", j, j.title, `${jLabel(j)} · ${$m(A.jobBudget(db, j))}`, badge(j.status))), "Not converted yet");
  const vd = f.visits.filter((v) => v.completedAt).length, vs = f.jobs.flatMap((j) => stagesOf(db, j.id));
  step("visits", `Stages${vs.length ? ` · ${vd} of ${vs.length} done` : ""}`, vs.slice(0, 8).map((v) => node("visits", v, (f.jobs.length > 1 ? (get("jobs", v.jobId) || {}).title + " · " : "") + v.name, v.date ? `${fmtD(v.date)}${v.crewId ? " · " + crewName(v.crewId) : ""}` : "Not scheduled", badge(visitState(v)))), "No stages yet");
  step("invoices", "Invoices", f.invoices.map((i) => node("invoices", i, iLabel(i), `${i.kind === "final" ? "Final" : "Progress"} · ${$m(i.total)}`, badge(invState(i)))), "Nothing billed yet");
  return panel("Workflow", { icon: "columns", sub: "Where this came from and what it led to" }, h("ol", { class: "nf-steps" }, ...steps));
}
function sideClient(x) {
  const c = get("clients", x.clientId), p = get("properties", x.propertyId); if (!c) return null;
  return panel("Client", { icon: "user" }, h("button", { class: "nf-who", type: "button", onclick: () => go({ type: "clients", id: c.id }) }, avatar(c.name), h("span", {}, el("b", null, c.name), el("small", null, c.phone || ""))),
    p ? h("div", { class: "nf-site" }, el("span", "nf-label", "Service property"), el("b", null, p.label), el("span", null, `${p.street}, ${p.city}`), p.access ? el("small", null, "Access: " + p.access) : null) : null);
}
function sideActivity(ids) {
  const set = new Set(ids), items = db.audit.filter((a) => set.has(a.ref)).slice(0, 8);
  return panel("Activity", { icon: "clock" }, items.length ? h("ol", { class: "nf-feed" }, ...items.map((a) => h("li", {}, el("span", null, a.text), el("small", null, `${fmtW(a.at)} · ${a.by}`)))) : el("p", "nf-muted", "Nothing yet."));
}
const crumbs = () => { const items = [h("button", { type: "button", onclick: () => tab(ui.tab) }, (TABS.find((t) => t[0] === ui.tab) || ["", "Home"])[1])];
  ui.stack.forEach((s, i) => { items.push(ico("chev", "nf-sep")); const x = get(s.type, s.id); items.push(i === ui.stack.length - 1 ? el("span", "cur", short(s.type, x)) : h("button", { type: "button", onclick: () => { ui.stack = ui.stack.slice(0, i + 1); draw(); } }, short(s.type, x))); });
  return h("nav", { class: "nf-crumbs", "aria-label": "Breadcrumb" }, ...items); };

function draw() {
  if (!root) return; IXC = null; root.replaceChildren();
  const live = ui.mode === "live" && C.fb;
  const modeSeg = C.fb ? h("div", { class: "nf-seg nf-mode", role: "tablist", "aria-label": "Data" }, ...[["live", "Live data", "db"], ["sandbox", "Sandbox", "layers"]].map(([k, l, i]) =>
    h("button", { type: "button", role: "tab", "aria-selected": String((live ? "live" : "sandbox") === k), class: (live ? "live" : "sandbox") === k ? "on" : "", onclick: () => { ui.mode = k; ui.stack = []; try { localStorage.setItem("nf-mode", k); } catch (e) { /* private mode */ } draw(); window.scrollTo(0, 0); } }, ico(i), l))) : null;
  if (live) {
    root.append(h("div", { class: "nf-top" },
      h("div", { class: "nf-top-row" }, h("div", { class: "nf-brand" }, el("span", "nf-logo", "W"), h("div", {}, el("b", null, "Workflow (beta)"), el("small", null, "Clients, quotes, jobs and billing"))),
        h("div", { class: "nf-top-acts" }, el("span", "nf-sandbox nf-live", "Live data · admins only"), modeSeg)),
      h("nav", { class: "nf-nav" }, ...LTABS.map(([k, l, i]) => h("button", { class: "nf-nav-i" + ((ui.ltab || "lclients") === k && !ui.stack.length ? " on" : ""), type: "button", onclick: () => { ui.ltab = k; ui.stack = []; draw(); window.scrollTo(0, 0); } }, ico(i), el("span", null, l))))));
    const lb = h("div", { class: "nf-body" }); root.append(lb); drawLive(lb); return;
  }
  if (!db) return renderNewFeature(lastView, C);   // switched to the sandbox before its sample data was loaded
  const asSel = h("select", { class: "nf-select", "aria-label": "View as", onchange: (e) => { ui.as = e.target.value; ui.stack = []; if (ui.as === "office") ui.tab = "clients"; draw(); } },
    h("option", { value: "office", selected: office() }, "Office view"), ...db.crews.map((c) => h("option", { value: c.id, selected: ui.as === c.id }, "Crew view · " + c.name)));
  root.append(h("div", { class: "nf-top" },
    h("div", { class: "nf-top-row" }, h("div", { class: "nf-brand" }, el("span", "nf-logo", "W"), h("div", {}, el("b", null, "Workflow"), el("small", null, "Clients, quotes, jobs and billing"))),
      h("div", { class: "nf-top-acts" }, el("span", "nf-sandbox", "Sandbox · sample data on this device"), modeSeg, asSel,
        btn("Reset", async () => { if (!(await uiConfirm("Put the sample data back? Everything you did in the sandbox is cleared."))) return; db = fullSample(); save(); ui = { tab: "clients", stack: [], as: "office", mode: "sandbox" }; draw(); C.toast("Sample data reset: 1,000 test clients"); }, "ghost", { icon: "refresh" }))),
    office() ? h("nav", { class: "nf-nav" }, ...TABS.map(([k, l, i]) => h("button", { class: "nf-nav-i" + (ui.tab === k ? " on" : ""), type: "button", onclick: () => tab(k) }, ico(i), el("span", null, l)))) : null));
  const body = h("div", { class: "nf-body" }); root.append(body);
  const top = ui.stack[ui.stack.length - 1]; if (!top || top.type !== "ljob") ui.jcSeen = null;
  if (top) { body.append(crumbs()); const x = get(top.type, top.id); if (!x) { body.append(empty("info", "Not found", "That record isn't here any more.")); return; }
    ({ clients: clientPage, properties: propertyPage, requests: requestPage, quotes: quotePage, jobs: jobPage, visits: visitPage, invoices: invoicePage, changeOrders: coPage, warranties: warrantyPage }[top.type])(body, x); return; }
  if (!office()) return crewHome(body);
  ({ clients: clientsTab, pipeline: pipelineTab, jobsTab: jobsTab, schedule: scheduleTab, settings: settingsTab, followups: followTab, warranties: warrantiesTab, sync: syncTab, checks: checksTab, plan: planTab, log: logTab }[ui.tab])(body);
}

// ----- Clients
const clientMoney = (c) => { const invs = ix().invs.get(c.id) || []; return { owing: r2(invs.filter((i) => i.issuedAt).reduce((n, i) => n + Math.max(0, dueOf(i)), 0)), billed: r2(invs.reduce((n, i) => n + i.total, 0)) }; };
// Where a client stands: active work, money owing, or all done.
function clientState(c) { const X = ix(), jobs = X.jobs.get(c.id) || [], m = clientMoney(c);
  if (m.owing > 0) return "owing";
  if (jobs.some((j) => j.status === "open") || (X.reqs.get(c.id) || []).some((r) => r.status === "new") || (X.quotes.get(c.id) || []).some((q) => q.status !== "converted") || jobs.some((j) => j.status === "complete" && !(X.invs.get(c.id) || []).some((i) => i.jobIds.includes(j.id) && i.kind === "final" && i.issuedAt))) return "active";
  return jobs.length ? "finished" : "active"; }
const CSTATE = { active: ["accent", "Active"], owing: ["warn", "Owes money"], finished: ["ok", "Completed"] };
function clientsTab(v) {
  const states = new Map(db.clients.map((c) => [c.id, clientState(c)])), n = (k) => [...states.values()].filter((x) => x === k).length;
  v.append(pageHead("Clients", `${db.clients.length.toLocaleString("en-CA")} clients · ${db.properties.length.toLocaleString("en-CA")} properties`, [btn("New client", newClientSheet, "primary", { icon: "plus" })]));
  const search = h("label", { class: "nf-search" }, ico("search"), h("input", { type: "search", placeholder: "Search by name, address, phone or email", value: ui.q || "" }));
  ui.cf = ui.cf || "all"; ui.cn = ui.cn || 50;
  const filters = h("div", { class: "nf-seg nf-filter", role: "tablist" }, ...[["all", "All", db.clients.length], ["active", "Active", n("active")], ["owing", "Owes money", n("owing")], ["finished", "Completed", n("finished")]].map(([k, l, c]) =>
    h("button", { type: "button", role: "tab", "aria-selected": String(ui.cf === k), class: ui.cf === k ? "on" : "", onclick: () => { ui.cf = k; ui.cn = 50; draw(); } }, l, el("span", "nf-count", c.toLocaleString("en-CA")))));
  const box = h("div"); const inp = search.querySelector("input"), X = ix();
  const hay = new Map(db.clients.map((c) => [c.id, [c.name, c.phone, c.email, ...(X.props.get(c.id) || []).map((p) => p.street + " " + p.city)].join(" ").toLowerCase()]));
  const paint = () => { const q = (ui.q || "").toLowerCase().trim();
    const list = db.clients.filter((c) => (ui.cf === "all" || states.get(c.id) === ui.cf) && (!q || hit(hay.get(c.id), q))).sort((a, b) => a.name.localeCompare(b.name));
    const shown = list.slice(0, ui.cn);
    fill(box, list.length ? table([{ l: "Client" }, { l: "Properties", cls: "hide-sm" }, { l: "Status" }, { l: "Jobs", cls: "num hide-sm" }, { l: "Outstanding", cls: "num hide-sm" }, { l: "", cls: "chev" }],
      shown.map((c) => { const props = X.props.get(c.id) || [], jobs = X.jobs.get(c.id) || [], m = clientMoney(c), st = CSTATE[states.get(c.id)];
        return { go: () => go({ type: "clients", id: c.id }), cells: [cellMain(c.name, [c.email, c.phone].filter(Boolean).join(" · "), avatar(c.name)), props.map((p) => p.label).join(", "), h("span", { class: "nf-badge " + st[0] }, el("i"), st[1]), String(jobs.length), m.owing > 0 ? h("b", { class: "nf-warn-t" }, $m(m.owing)) : "—", ico("chev")] }; }),
      "minmax(0,2.2fr) minmax(0,1fr) 130px 70px 120px 28px") : empty("search", "No clients match", "Try another name, street or phone number."),
      list.length ? h("div", { class: "nf-more" }, el("span", null, `Showing ${shown.length.toLocaleString("en-CA")} of ${list.length.toLocaleString("en-CA")}`), shown.length < list.length ? btn(`Show ${Math.min(50, list.length - shown.length)} more`, () => { ui.cn += 50; paint(); }, "secondary") : null) : null); };
  inp.addEventListener("input", () => { ui.q = inp.value; ui.cn = 50; paint(); });
  v.append(panel(null, null, h("div", { class: "nf-listbar" }, search, filters), box)); paint();
}
function clientPage(v, c) {
  const props = db.properties.filter((p) => p.clientId === c.id), m = clientMoney(c), open = db.jobs.filter((j) => j.clientId === c.id && j.status === "open").length;
  ui.propOf = ui.propOf || {}; if (!props.some((p) => p.id === ui.propOf[c.id])) ui.propOf[c.id] = props[0] && props[0].id; const p = get("properties", ui.propOf[c.id]);
  const dep = db.payments.filter((x) => x.clientId === c.id && x.kind === "deposit").reduce((n, x) => n + x.amount - x.applied.reduce((k, a) => k + a.amount, 0), 0);
  v.append(recHead({ type: "clients", lead: avatar(c.name, "lg"), title: c.name, badges: [c.source ? badge("jobber") : null], sub: [c.phone ? h("span", { class: "nf-addr" }, ico("phone"), c.phone) : null, c.email ? h("span", { class: "nf-addr" }, ico("mail"), c.email) : null],
    actions: [btn("Edit", () => editClient(c), "secondary", { icon: "edit" }), p ? btn("New request", () => newRequest(p), "primary", { icon: "plus" }) : null],
    kpis: [["Properties", String(props.length)], ["Active jobs", String(open)], ["Outstanding", $m(m.owing), null, m.owing > 0 ? "warn" : ""], ["Billed to date", $m(m.billed)], ["Unapplied deposits", $m(dep)]] }));
  const switcher = h("div", { class: "nf-seg", role: "tablist" }, ...props.map((x) => h("button", { type: "button", role: "tab", "aria-selected": String(x.id === ui.propOf[c.id]), class: x.id === ui.propOf[c.id] ? "on" : "", onclick: () => { ui.propOf[c.id] = x.id; draw(); } }, ico("home"), x.label)),
    h("button", { type: "button", class: "add", onclick: () => addProperty(c) }, ico("plus"), "Add property"));
  v.append(layout([switcher, p ? propertyWork(p) : empty("home", "No properties yet", "Add the address where the work happens.")],
    [panel("Billing", { icon: "receipt", sub: "Invoices go here. Work addresses are kept per property.", action: btn("Edit", () => editClient(c), "ghost") }, kv([["Bill to", [c.billing.street, c.billing.city, c.billing.postal].filter(Boolean).join(", ") || "—"], ["Phone", c.phone], ["Email", c.email], ["Lead source", c.leadSource || "Not recorded"]])),
      c.source ? panel("Source", { icon: "refresh" }, el("p", "nf-muted", "Read-only copy from Jobber, matched by Jobber's client ID. Your edits here are kept; if Jobber changes the same field, the sync flags a conflict.")) : null,
      sideActivity([c.id, ...db.requests.filter((r) => r.clientId === c.id).map((r) => r.id), ...db.quotes.filter((q) => q.clientId === c.id).map((q) => q.id), ...db.jobs.filter((j) => j.clientId === c.id).map((j) => j.id)])]));
}
function propertyWork(p) {
  const jobs = db.jobs.filter((x) => x.propertyId === p.id);
  const groups = [
    ["requests", "Requests", db.requests.filter((x) => x.propertyId === p.id).map((r) => ({ go: () => go({ type: "requests", id: r.id }), cells: [cellMain(r.issue, r.assessment ? "Assessment " + fmtD(r.assessment.date) : "No assessment booked"), badge(r.status), "", ico("chev")] }))],
    ["quotes", "Quotes", db.quotes.filter((x) => x.propertyId === p.id).map((q) => ({ go: () => go({ type: "quotes", id: q.id }), cells: [cellMain(qLabel(q), q.approved ? "Approved " + new Date(q.approved.at).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : `Version ${curVersion(q).v}`), badge(q.status), $m((q.approved || quoteSums(curVersion(q).lines)).total), ico("chev")] }))],
    ["jobs", "Jobs", jobs.map((j) => { const vs = db.visits.filter((x) => x.jobId === j.id); return { go: () => go({ type: "jobs", id: j.id }), cells: [cellMain(j.title, `${jLabel(j)} · ${vs.filter((x) => x.completedAt).length} of ${vs.length} stages done`), badge(j.status), $m(A.jobBudget(db, j)), ico("chev")] }; })],
    ["visits", "Stages", jobs.filter((j) => j.status === "open").flatMap((j) => stagesOf(db, j.id)).map((x) => ({ go: () => go({ type: "visits", id: x.id }), cells: [cellMain(x.name, `${(get("jobs", x.jobId) || {}).title} · ${x.date ? fmtD(x.date) + (x.crewId ? " · " + crewName(x.crewId) : "") : "Not scheduled"}`), badge(visitState(x)), "", ico("chev")] }))],
    ["warranties", "Warranties", db.warranties.filter((w) => w.propertyId === p.id).map((w) => ({ go: () => go({ type: "warranties", id: w.id }), cells: [cellMain(`Warranty ${w.number} · ${w.holder}`, `${w.items.map((it) => it.name).join(", ")} · from ${fmtY(w.start)}`), badge("w_" + wState(w)), "", ico("chev")] }))],
    ["invoices", "Invoices", db.invoices.filter((x) => x.propertyId === p.id).map((i) => ({ go: () => go({ type: "invoices", id: i.id }), cells: [cellMain(iLabel(i), `${i.kind === "final" ? "Final" : "Progress"} · ${fmtW(i.createdAt).split(",")[0]} ${new Date(i.createdAt).getFullYear()} · ${A.invBalance(db, i).due > 0 ? $m(A.invBalance(db, i).due) + " due" : "nothing due"}`), badge(invState(i)), $m(i.total), ico("chev")] }))],
  ];
  const body = groups.filter((g) => g[2].length);
  return panel(`${p.label}`, { icon: "home", sub: `${p.street}, ${p.city}${p.access ? " · Access: " + p.access : ""}`, action: btn("New request", () => newRequest(p), "secondary", { icon: "plus" }) },
    body.length ? h("div", { class: "nf-groups" }, ...body.map(([t, l, rows]) => h("div", { class: "nf-group" }, h("div", { class: "nf-group-h" }, ico(TYPE[t][1], "t-" + t), el("span", null, l), el("span", "nf-count", String(rows.length))),
      table([{ l: "" }, { l: "" }, { l: "", cls: "num" }, { l: "", cls: "chev" }], rows, "minmax(0,1fr) auto 120px 28px", { cls: "bare" })))) : empty("inbox", "No work here yet", "Start with a request for this property.", btn("New request", () => newRequest(p), "primary", { icon: "plus" })));
}
function propertyPage(v, p) {
  const c = get("clients", p.clientId);
  v.append(recHead({ type: "properties", title: `${p.label} · ${p.street}`, sub: [c ? link("clients", c.id, c.name) : null, `${p.city}`] }), layout([propertyWork(p)], [sideClient({ clientId: p.clientId, propertyId: p.id })]));
}

// ----- Request
function requestPage(v, r) {
  const done = r.created.length > 0 || r.status === "closed", wr = r.warrantyId && get("warranties", r.warrantyId);
  v.append(recHead({ type: "requests", title: r.issue, badges: [r.status === "closed" ? badge("closed", "Closed") : badge(r.status), wr ? badge("w_claim", "Warranty claim") : null], sub: where(r),
    actions: done ? [] : [btn("Go straight to a job", () => run(() => { const j = A.requestToJob(db, r); ui.stack.push({ type: "jobs", id: j.id }); }), "secondary"), btn("Create quote", () => run(() => { const q = A.requestToQuote(db, r); ui.stack.push({ type: "quotes", id: q.id }); }), "primary", { icon: "file" })] }));
  v.append(layout([wr ? callout("info", "shield", el("b", null, "Warranty claim"), h("p", {}, "Logged on ", link("warranties", wr.id, `warranty ${wr.number}`), ` (${wr.holder}). Assess it like any request; close the claim on the warranty when it's settled.`)) : null,
    panel("Details", { icon: "inbox" }, kv([["Issue", r.issue], ["Lead source", r.leadSource || null], ["Assessment", r.assessment ? `${fmtD(r.assessment.date)} · ${r.assessment.window} · ${crewName(r.assessment.crewId)}` : "None booked"], ["Status", done ? "Converted. This request stays linked to what it became." : "Waiting for the next step"]])),
    panel("Photos", { icon: "camera", sub: `${(r.photos || []).length} from the client` }, (r.photos || []).length ? h("div", { class: "nf-photos" }, ...r.photos.map((x) => h("figure", {}, el("div", "nf-shot"), el("figcaption", null, x)))) : el("p", "nf-muted", "No photos.")),
    !done ? panel("Next step", { icon: "chev" }, h("div", { class: "nf-choices" },
      h("button", { class: "nf-choice", type: "button", onclick: () => run(() => { const q = A.requestToQuote(db, r); ui.stack.push({ type: "quotes", id: q.id }); }) }, ico("file", "t-quotes"), el("b", null, "Create a quote"), el("small", null, "Price it, send it, get it approved and signed.")),
      h("button", { class: "nf-choice", type: "button", onclick: () => run(() => { const j = A.requestToJob(db, r); ui.stack.push({ type: "jobs", id: j.id }); }) }, ico("brief", "t-jobs"), el("b", null, "Go straight to a job"), el("small", null, "For small or urgent work. A quote isn't required.")))) : null],
    [tracker("requests", r), sideClient(r), sideActivity([r.id])]));
}

// ----- Quote
function lineRows(lines, approved) {
  return lines.map((l) => ({ cls: l.optional && approved && !l.accepted ? "muted" : "", cells: [cellMain(l.name, [l.desc, l.optional ? (approved ? (l.accepted ? "Optional · accepted" : "Optional · declined") : "Optional") : "", l.qty === 0 ? "Removed (quantity 0)" : "", l.srcCoNo ? `From change order #${l.srcCoNo}` : ""].filter(Boolean).join(" · ")),
    qtyTxt(l), unitTxt(l), h("b", {}, lineTotal(l) == null ? "—" : $m(lineTotal(l)))] }));
}
const LINE_COLS = [{ l: "Item" }, { l: "Qty", cls: "num" }, { l: "Unit price", cls: "num hide-sm" }, { l: "Total", cls: "num" }];
const LINE_TPL = "minmax(0,1fr) 80px 140px 120px";
const totals = (rows) => h("div", { class: "nf-totals" }, ...rows.filter(Boolean).map(([l, v, cls]) => h("div", { class: cls || "" }, el("span", null, l), el("b", null, v))));
function matsPanel(lines, used, price) {
  const est = materialsFor(db, lines);
  const usedBy = new Map(); (used || []).forEach((m) => usedBy.set(m.item, (usedBy.get(m.item) || 0) + (m.kind === "issue" ? 1 : -1) * m.qty));
  const sub = used ? "Estimate from the line items, next to what Stockroom issued to this job" : "Estimate from the line items and the master list";
  return panel("Materials", { icon: "truck", sub, action: btn("Master list", () => { ui.tab = "settings"; ui.st = "items"; ui.stack = []; draw(); }, "ghost", { icon: "gear" }) },
    est.rows.length ? table([{ l: "Material" }, { l: "Needed", cls: "num" }, used ? { l: "Issued", cls: "num" } : { l: "Order", cls: "num hide-sm" }, { l: "Est. cost", cls: "num hide-sm" }],
      est.rows.map((r) => { const u = usedBy.get(r.mat.name); return { cells: [cellMain(r.mat.name, "For: " + r.from.join(", ")), `${r.qty} ${r.mat.unit}`, used ? (u == null ? el("span", "nf-muted", "—") : h("span", { class: u > r.order ? "nf-warn-t" : "" }, `${u} ${r.mat.unit}`)) : `${r.order} ${r.mat.unit}`, $m(r.cost)] }; }),
      "minmax(0,1.6fr) 110px 100px 110px", { foot: ["Estimated materials", "", "", $m(est.cost)] }) : el("p", "nf-muted", "No materials tagged on these line items."),
    price ? h("div", { class: "nf-kvline" }, el("span", null, "Materials as a share of the price"), el("b", null, `${Math.round(100 * est.cost / price)}%`)) : null,
    est.missing.length ? callout("warn", "alert", el("p", null, `Not in the master list, so no materials counted: ${est.missing.join(", ")}`)) : null);
}
function quotePage(v, q) {
  const locked = q.status === "approved" || q.status === "converted", ver = curVersion(q), shown = q.approved ? q.approved.lines : ver.lines, sums = q.approved || quoteSums(ver.lines), dep = A.depositLeft(db, q.id);
  const acts = [];
  if (!locked) acts.push(btn(q.status === "changes" ? "New version" : "Edit lines", () => editQuoteLines(q), "secondary", { icon: "edit" }));
  if (q.status === "draft" || q.status === "changes") acts.push(btn("Mark as sent", () => run(() => A.sendQuote(db, q)), "primary", { disabled: !ver.lines.length }));
  if (q.status === "sent") acts.push(btn("Changes requested", async () => { const n = (await uiPrompt("What changes did the client ask for?")); if (n) run(() => A.requestChanges(db, q, n)); }, "secondary"), btn("Mark approved", () => approveSheet(q), "primary", { icon: "check" }));
  if (q.status === "approved") { if (!dep) acts.push(btn("Record deposit", () => run(() => A.recordDeposit(db, q, q.approved.deposit.amount)), "secondary", { icon: "dollar" })); acts.push(btn("Convert to jobs", () => convertSheet(q), "primary", { icon: "brief" })); }
  v.append(recHead({ type: "quotes", title: qLabel(q), eyebrow: q.source ? "Quote · synced from Jobber" : "Quote", badges: [badge(q.status), el("span", "nf-ver", q.approved ? `v${q.approved.v} approved` : `v${ver.v}`)], sub: where(q), actions: acts,
    kpis: [["Total", $m(sums.total)], ["Subtotal", $m(sums.subtotal)], ["Deposit", q.approved ? `${$m(q.approved.deposit.amount)}` : "—", q.approved ? `${q.approved.deposit.pct}% · ${dep ? "received" : "not received"}` : null, q.approved && !dep ? "warn" : ""], ["Jobs created", String(q.jobIds.length)]] }));
  const main = [];
  if (q.status === "changes" && q.changeNote) main.push(callout("warn", "msg", el("b", null, "Client asked for changes"), el("p", null, q.changeNote)));
  main.push(panel("Line items", { icon: "file", sub: q.approved ? `Approved version v${q.approved.v}. Locked: prices stay as approved even if the catalog changes.` : `Draft version v${ver.v}`, action: q.approved ? h("span", { class: "nf-lock" }, ico("lock"), "Locked") : null },
    shown.length ? table(LINE_COLS, lineRows(shown, !!q.approved), LINE_TPL) : empty("file", "No line items yet", "Add items from the catalog.", btn("Edit lines", () => editQuoteLines(q), "primary", { icon: "plus" })),
    shown.length ? totals([["Subtotal", $m(sums.subtotal)], [`Tax (${TAX}%)`, $m(sums.tax)], ["Total", $m(sums.total), "grand"]]) : null));
  main.push(matsPanel(q.approved ? q.approved.lines.filter((l) => !l.optional || l.accepted) : ver.lines, null, (q.approved || quoteSums(ver.lines)).subtotal));
  if (q.approved) main.push(panel("Approval", { icon: "check" }, h("div", { class: "nf-sign" }, sigBlock(q.approved.signature),
    kv([["Accepted options", q.approved.lines.filter((l) => l.optional && l.accepted).map((l) => l.name).join(", ") || "None"], ["Declined options", q.approved.lines.filter((l) => l.optional && !l.accepted).map((l) => l.name).join(", ") || "None"], ["Deposit required", `${q.approved.deposit.pct}% · ${$m(q.approved.deposit.amount)}`], ["Deposit received", dep ? `${$m(dep.p.amount)} on ${fmtW(dep.p.at)} · ${$m(dep.left)} not applied yet` : "Not yet"]])),
    q.status === "converted" ? callout("info", "info", el("p", null, "Converted. This quote can't be changed; new scope goes on a change order from the job.")) : null));
  v.append(layout(main, [tracker("quotes", q), panel("Versions", { icon: "clock" }, h("ol", { class: "nf-feed" }, ...q.versions.slice().reverse().map((x) => h("li", {}, el("span", null, `Version ${x.v}${q.approved && q.approved.v === x.v ? " · approved" : ""}${x.from ? " · from Jobber" : ""}`), el("small", null, `${x.lines.length} lines · ${$m(quoteSums(x.lines).total)} · ${fmtW(x.at)}`))))), sideClient(q), sideActivity([q.id])]));
}

// ----- Job
function jobPage(v, j) {
  const vs = stagesOf(db, j.id), jl = jobLocate(db, j, vs);
  const cos = db.changeOrders.filter((c) => c.jobId === j.id), budget = A.jobBudget(db, j), billed = A.jobBilled(db, j);
  const tm = db.time.filter((t) => t.jobId === j.id), lab = r2(tm.reduce((n, t) => n + t.hours * t.rate, 0));
  const mat = db.materials.filter((m) => m.jobId === j.id), matCost = r2(mat.reduce((n, m) => n + (m.kind === "issue" ? 1 : -1) * m.qty * m.unitCost, 0));
  const done = vs.filter((x) => x.completedAt).length, margin = budget && (lab || matCost) ? Math.round(100 * (budget - lab - matCost) / budget) : null;
  const invs = db.invoices.filter((i) => i.jobIds.includes(j.id)), dep = j.quoteId && A.depositLeft(db, j.quoteId);
  const completeBtn = j.status === "open" ? btn("Complete job", async () => { if (!(vs.length && vs.every((x) => x.completedAt)) && !(await uiConfirm("Some stages aren't completed. Complete the job anyway?"))) return; if (!j.checklist.every((c) => c.by) && !(await uiConfirm("The closeout checklist isn't signed off. Complete anyway?"))) return; if (!j.signoff && !(await uiConfirm("The client hasn't signed off on the work. Complete anyway?"))) return; run(() => A.completeJob(db, j)); }, "ghost", { icon: "check" }) : null;
  v.append(recHead({ type: "jobs", title: j.title, eyebrow: `${jLabel(j)} · internal number`, badges: [badge(j.status), jl && jl.state !== "valid" ? badge("loc_" + jl.state) : null, j.readyForInvoicing && billed < budget ? badge("ready") : null, j.kind === "recurring" ? badge("recurring") : null, j.source ? badge("jobber") : null], sub: where(j),
    actions: [completeBtn, btn("Add stage", () => stageSheet(j), "secondary", { icon: "layers" }), btn("New invoice", () => invoiceSheet(j), "primary", { icon: "receipt" })],
    kpis: [["Contract value", $m(budget), cos.some((c) => c.status !== "draft") ? "incl. change orders" : null], ["Stages", `${done} of ${vs.length}`, vs.length && done < vs.length ? (vs.find((x) => !x.completedAt) || {}).name + " next" : null], ["Invoiced", $m(billed), budget ? Math.round(100 * billed / budget) + "% of contract" : null], ["Margin so far", margin == null ? "—" : margin + "%", margin == null ? "no costs yet" : `${$m(budget - lab - matCost)} profit`, margin != null && margin < 30 ? "warn" : margin != null ? "ok" : ""]] }));
  const scope = panel("Scope", { icon: "file", sub: (j.quoteId ? "Copied from the approved quote. Prices are as sold." : "Job lines") + (j.lines.some((l) => l.srcCoId) ? " Includes merged change orders." : ""), action: btn("Change order", () => coSheet(j), "ghost", { icon: "plus" }) },
    j.lines.length ? table(LINE_COLS, lineRows(j.lines, false), LINE_TPL, { foot: ["Job lines", "", "", $m(j.lines.reduce((n, l) => n + (lineTotal(l) || 0), 0))] }) : el("p", "nf-muted", "No lines."),
    ...cos.map((co) => co.status === "merged"
      ? h("div", { class: "nf-sub merged" }, h("div", { class: "nf-sub-h" }, ico("swap", "t-changeOrders"), h("button", { type: "button", class: "nf-link", onclick: () => go({ type: "changeOrders", id: co.id }) }, `Change order #${co.number}`), badge("merged"), el("small", "nf-muted", `${co.lines.length} line${co.lines.length === 1 ? "" : "s"} · ${$m(co.lines.reduce((n, l) => n + (lineTotal(l) || 0), 0))} · ${fmtW(co.mergedAt)}`), btn("Undo merge", () => run(() => A.unmergeCO(db, co)), "ghost")))
      : h("div", { class: "nf-sub" }, h("div", { class: "nf-sub-h" }, ico("swap", "t-changeOrders"), h("button", { type: "button", class: "nf-link", onclick: () => go({ type: "changeOrders", id: co.id }) }, `Change order #${co.number}`), badge(co.status === "approved" ? "approved" : "codraft"),
          co.status === "draft" ? btn("Get signature", () => coApproveSheet(co), "secondary", { icon: "pen" }) : btn("Merge into job lines", () => mergeAsk(co), "secondary", { icon: "swap" })),
        table(LINE_COLS, lineRows(co.lines, false), LINE_TPL))));
  const visits = panel("Stages", { icon: "layers", sub: "Set by the line items. Each stage has its own checklist from Settings.", action: btn("Add stage", () => stageSheet(j), "ghost", { icon: "plus" }) },
    vs.length ? table([{ l: "#" }, { l: "Stage" }, { l: "When", cls: "hide-sm" }, { l: "Checklist", cls: "hide-sm" }, { l: "Status" }, { l: "", cls: "chev" }],
      vs.map((x, i) => ({ go: () => go({ type: "visits", id: x.id }), cells: [el("span", "nf-num" + (x.completedAt ? " done" : ""), String(i + 1)), cellMain(x.name, x.from && x.from.length ? "From: " + x.from.join(", ") : x.stageId ? "Added by hand" : ""), x.date ? cellMain(fmtD(x.date), x.crewId ? crewName(x.crewId) : "No crew yet") : el("span", "nf-muted", "Not scheduled"), x.checklist.length ? chkCount(x) : "—", badge(visitState(x)), ico("chev")] })), "30px minmax(0,2fr) minmax(0,1fr) 76px 116px 24px")
      : empty("layers", "No stages yet", "Stages come from the line items. None of this job's lines match a work type in Settings.", btn("Add stage", () => stageSheet(j), "primary", { icon: "plus" })));
  const costing = panel("Job costing", { icon: "dollar", sub: "Time and Stockroom movements linked to this job" },
    h("div", { class: "nf-costbar" }, ...[["Contract", budget, ""], ["Labour", lab, "lab"], ["Materials", matCost, "mat"], ["Left", r2(budget - lab - matCost), "left"]].map(([l, n, c]) => h("div", { class: c }, el("span", null, l), el("b", null, $m(n))))),
    budget ? h("div", { class: "nf-stack", role: "img", "aria-label": `Labour ${$m(lab)}, materials ${$m(matCost)}, left ${$m(budget - lab - matCost)}` }, ...[["lab", lab], ["mat", matCost], ["left", Math.max(0, budget - lab - matCost)]].map(([c, n]) => h("i", { class: c, style: `flex:${Math.max(0, n)}` }))) : null,
    h("div", { class: "nf-split" },
      h("div", {}, el("div", "nf-label", "Labour"), tm.length ? table([{ l: "Employee" }, { l: "Hours", cls: "num" }, { l: "Cost", cls: "num" }], tm.map((t) => ({ cells: [cellMain(t.employee, `${fmtD(t.date)} · ${$m(t.rate)}/h`), String(t.hours), $m(t.hours * t.rate)] })), "minmax(0,1fr) 60px 100px", { foot: ["Total", String(tm.reduce((n, t) => n + t.hours, 0)), $m(lab)] }) : el("p", "nf-muted", "No time entries yet.")),
      h("div", {}, el("div", "nf-label", "Materials"), mat.length ? table([{ l: "Item" }, { l: "Qty", cls: "num" }, { l: "Cost", cls: "num" }], mat.map((m) => ({ cls: m.kind === "return" ? "muted" : "", cells: [cellMain(m.item, `${m.kind === "issue" ? "Issued" : "Returned"} ${fmtW(m.at)}`), (m.kind === "return" ? "−" : "") + m.qty, (m.kind === "return" ? "−" : "") + $m(m.qty * m.unitCost)] })), "minmax(0,1fr) 60px 100px", { foot: ["Net", "", $m(matCost)] }) : el("p", "nf-muted", "Nothing issued yet."))));
  const closeout = panel("Closeout", { icon: "camera", sub: "Stage photos and checklist sign-off" },
    h("div", { class: "nf-photos" }, ...["Before", "During", "After"].map((st) => { const ph = j.photos.find((x) => x.stage === st); return h("figure", { class: ph ? "" : "empty" }, ph ? el("div", "nf-shot") : h("div", { class: "nf-shot" }, ico("camera")), el("figcaption", null, ph ? `${st} · ${ph.label}` : `${st} · none yet`)); })),
    h("div", { class: "nf-checklist" }, ...j.checklist.map((c) => h("label", { class: "nf-chk-row" + (c.by ? " on" : "") }, h("input", { type: "checkbox", checked: !!c.by, onchange: (e) => { c.by = e.target.checked ? ((C.me && C.me.name) || "You") : null; c.at = e.target.checked ? Date.now() : null; save(); draw(); } }), h("span", {}, el("b", null, c.t), c.by ? el("small", null, `Signed off by ${c.by} · ${fmtW(c.at)}`) : el("small", null, "Not signed off"))))),
    j.signoff ? h("div", { class: "nf-sign one" }, sigBlock(j.signoff, "Client signed off")) : h("div", { class: "nf-signoff" }, h("p", {}, el("b", null, "Client sign-off"), el("br"), el("small", "nf-muted", "The client signs on the phone when the work is done.")), btn("Get client sign-off", () => signoffSheet(j), "secondary", { icon: "pen" })));
  const noteIn = h("textarea", { rows: "2", placeholder: "Add an internal note (crews and the client never see these)" });
  const next = vs.find((x) => x.date && !x.completedAt);
  const comms = panel("Communications", { icon: "msg" },
    el("div", "nf-label", "Internal notes"), j.internal.length ? h("ol", { class: "nf-notes" }, ...j.internal.map((n) => h("li", {}, avatar(n.by, "sm"), h("div", {}, h("div", { class: "nf-note-h" }, el("b", null, n.by), el("small", null, fmtW(n.at))), el("p", null, n.text))))) : el("p", "nf-muted", "No notes yet."),
    h("div", { class: "nf-compose" }, noteIn, btn("Add note", () => { const t = noteIn.value.trim(); if (!t) return; j.internal.push({ at: Date.now(), by: (C.me && C.me.name) || "You", text: t }); save(); draw(); }, "secondary")),
    next ? h("div", { class: "nf-msg" }, h("div", { class: "nf-msg-h" }, el("span", "nf-label", "Client message preview"), el("small", null, "Not sent · no internal numbers")), el("p", null, clientMsg(j, next))) : null);
  const billing = panel("Billing", { icon: "receipt", action: [!j.readyForInvoicing ? btn("Ready for invoicing", () => run(() => A.readyForInvoicing(db, j)), "ghost") : null, btn("New invoice", () => invoiceSheet(j), "secondary", { icon: "plus" })].filter(Boolean) },
    h("div", { class: "nf-progress" }, h("div", { class: "nf-progress-top" }, el("span", null, `${$m(billed)} invoiced of ${$m(budget)}`), el("b", null, budget ? Math.round(100 * billed / budget) + "%" : "—")), h("div", { class: "nf-bar" }, h("i", { style: `width:${budget ? Math.min(100, 100 * billed / budget) : 0}%` }))),
    kv([["Left to bill", $m(budget - billed)], ["Deposit on the quote", dep ? `${$m(dep.p.amount)} received · ${$m(dep.left)} still to apply` : "None"], ["Ready for invoicing", j.readyForInvoicing ? `Handed off ${fmtW(j.readyForInvoicing.at)} by ${j.readyForInvoicing.by}` : "Not yet"]]),
    invs.length ? table([{ l: "Invoice" }, { l: "Status" }, { l: "Total", cls: "num" }, { l: "Due", cls: "num hide-sm" }, { l: "", cls: "chev" }], invs.map((i) => ({ go: () => go({ type: "invoices", id: i.id }), cells: [cellMain(iLabel(i), i.kind === "final" ? "Final" : "Progress"), badge(invState(i)), $m(i.total), $m(Math.max(0, A.invBalance(db, i).due)), ico("chev")] })), "minmax(0,1fr) 170px 110px 110px 28px") : null);
  v.append(layout([scope, visits, locatePanel(j, vs), costing, matsPanel(j.lines.concat(...cos.filter((c) => c.status === "approved").map((c) => c.lines)), mat, budget), closeout, comms, billing], [tracker("jobs", j), warrantySide(j), sideClient(j), sideActivity([j.id, ...vs.map((x) => x.id), ...invs.map((i) => i.id), ...cos.map((c) => c.id)])]));
}
// Client-facing text: property and time window only. No internal job number, notes, prices or margins.
const clientMsg = (j, x) => { const p = get("properties", j.propertyId) || {}, c = get("clients", j.clientId) || {}; return `Hi ${String(c.name || "").split(" ")[0]}, ProCore Foundation Repair is booked at ${p.street} on ${fmtD(x.date)}. Our crew will arrive between ${String(x.arrival || "").replace(/\.$/, "")}. Reply to this message if you need to change it.`; };

function visitPage(v, x) {
  const j = get("jobs", x.jobId) || {}, all = stagesOf(db, x.jobId), n = all.findIndex((y) => y.id === x.id) + 1, left = x.checklist.filter((c) => !c.done).length;
  const finish = async () => { if (left && !(await uiConfirm(`${left} checklist item${left === 1 ? " is" : "s are"} still open. Complete the stage anyway?`))) return; run(() => A.completeStage(db, x, true)); };
  v.append(recHead({ type: "visits", title: x.name, eyebrow: `Stage ${n} of ${all.length}${j.number ? " · " + jLabel(j) : ""}`, badges: [badge(visitState(x))], sub: [j.id ? link("jobs", j.id, j.title) : null, ...where(j).slice(1)],
    actions: [!x.confirmedAt && x.date ? btn("Client confirmed", () => run(() => { x.confirmedAt = Date.now(); audit(db, "visit", x.id, `Client confirmed the ${x.name.toLowerCase()} date`); }), "secondary", { icon: "check" }) : null, !x.completedAt ? btn("Complete stage", finish, "primary", { icon: "check" }) : null],
    kpis: [["Date", x.date ? fmtD(x.date) : "Not scheduled"], ["Crew", x.crewId ? crewName(x.crewId) : "Not assigned"], ["Checklist", x.checklist.length ? chkCount(x) : "—", left && x.checklist.length ? `${left} open` : x.checklist.length ? "all done" : null, x.checklist.length && !left ? "ok" : ""], ["Client window", x.arrival || "—"]] }));
  const chk = panel("Checklist", { icon: "list", sub: x.stageId ? "Copied from Settings when the stage was made. Editing Settings won't change it." : "Imported from Jobber: no checklist." },
    x.checklist.length ? h("div", { class: "nf-checklist" }, ...x.checklist.map((c, i) => h("label", { class: "nf-chk-row" + (c.done ? " on" : "") }, h("input", { type: "checkbox", checked: c.done, disabled: !!x.completedAt, onchange: (e) => run(() => A.tick(db, x, i, e.target.checked)) }),
      h("span", {}, el("b", null, c.t), el("small", null, c.done ? `${c.by} · ${fmtW(c.at)}` : "Open"))))) : el("p", "nf-muted", "No checklist on this stage."),
    x.from && x.from.length ? callout("info", "info", el("p", null, "This stage is here because of: " + x.from.join(", "))) : null);
  const date = h("input", { type: "date", value: x.date || "" }), crew = h("select", {}, h("option", { value: "" }, "No crew"), ...db.crews.map((c) => h("option", { value: c.id, selected: c.id === x.crewId }, c.name)));
  const s1 = h("input", { type: "time", value: x.crewStart || "07:00" }), s2 = h("input", { type: "time", value: x.crewEnd || "15:30" });
  const lc = digs(db, x) && !x.completedAt ? (locOk(db, x) ? callout("info", "check", el("p", null, `Locate ${j.locate.ticket} is valid ${x.date ? "on " + fmtD(x.date) : "today"} (until ${fmtD(locExpiry(db, j.locate))}).`))
    : callout("danger", "alert", el("b", null, "No valid locate for this dig"), h("p", {}, `${LOCTXT[locateState(db, j, x.date || today())]}. It can be booked, but it can't be completed until there's a locate valid on its date. `, link("jobs", j.id, "Open the job to add it")))) : null;
  v.append(layout([lc, chk, panel("Booking", { icon: "calendar" }, h("div", { class: "nf-form" }, h("label", {}, el("span", null, "Date"), date), h("label", {}, el("span", null, "Crew"), crew), h("label", {}, el("span", null, "On site from"), s1), h("label", {}, el("span", null, "Until"), s2)),
      h("div", { class: "nf-form-a" }, btn("Save booking", () => { run(() => { x.date = date.value || null; x.crewId = crew.value; x.crewStart = s1.value; x.crewEnd = s2.value; audit(db, "visit", x.id, `${x.name} booked for ${fmtD(x.date)}`); }); if (x.date && !x.completedAt && !locOk(db, x)) C.toast("Booked. There's no valid locate for that day yet, so the stage can't be completed until there is.", 5000); }, "primary"))),
    j.id && x.date ? panel("Client message", { icon: "msg", sub: "Preview only. Nothing is sent from the sandbox." }, h("div", { class: "nf-msg" }, el("p", null, clientMsg(j, x)))) : null],
    [tracker("visits", x), sideClient(j), sideActivity([x.id])]));
}
function invoicePage(v, i) {
  const b = A.invBalance(db, i), pays = db.payments.filter((p) => p.kind === "payment" && p.applied.some((a) => a.invoiceId === i.id)), c = get("clients", i.clientId) || { billing: {} }, p = get("properties", i.propertyId) || {};
  v.append(recHead({ type: "invoices", title: iLabel(i), eyebrow: `Invoice · ${i.kind === "final" ? "final" : "progress"}${i.source ? " · from Jobber" : ""}`, badges: [badge(invState(i))], sub: where(i),
    actions: [!i.issuedAt ? btn("Issue invoice", () => run(() => A.issueInvoice(db, i)), "primary", { icon: "receipt" }) : null, i.issuedAt && b.due > 0 ? btn("Record payment", async () => { const a = (await uiPrompt("Amount received", String(b.due))); if (a) run(() => A.recordPayment(db, i, Number(a))); }, "primary", { icon: "dollar" }) : null],
    kpis: [["Invoice total", $m(i.total)], ["Deposit applied", $m(b.dep)], ["Paid", $m(b.paid)], ["Balance due", $m(Math.max(0, b.due)), null, b.due > 0 ? "warn" : "ok"]] }));
  const doc = h("div", { class: "nf-doc" },
    h("div", { class: "nf-doc-top" }, h("div", {}, el("span", "nf-label", "Bill to"), el("b", null, c.name), el("span", null, [c.billing.street, c.billing.city, c.billing.postal].filter(Boolean).join(", "))),
      h("div", {}, el("span", "nf-label", "Service address"), el("b", null, p.label), el("span", null, `${p.street}, ${p.city}`)),
      h("div", {}, el("span", "nf-label", "Issued"), el("b", null, i.issuedAt ? new Date(i.issuedAt).toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" }) : "Not issued yet"))),
    table([{ l: "Description" }, { l: "Amount", cls: "num" }], i.lines.map((l) => ({ cells: [cellMain(l.desc, jLabel(get("jobs", l.jobId) || { number: "?" })), $m(l.amount)] })), "minmax(0,1fr) 140px"),
    totals([["Subtotal", $m(i.subtotal)], [`Tax (${TAX}%)`, $m(i.tax)], ["Invoice total", $m(i.total), "strong"],
      ...i.depositApplied.map((d) => [`Less deposit received ${fmtW((db.payments.find((x) => x.id === d.paymentId) || {}).at || Date.now())} (applied once)`, "−" + $m(d.amount)]),
      ...pays.map((x) => [`Less payment ${fmtW(x.at)}`, "−" + $m(x.applied.find((a) => a.invoiceId === i.id).amount)]), ["Balance due", $m(Math.max(0, b.due)), "grand"]]));
  const ev = [["Ready for invoicing", i.jobIds.map((id) => get("jobs", id)).filter((j) => j && j.readyForInvoicing).map((j) => j.readyForInvoicing.at)[0]], ["Invoice drafted", i.createdAt], ["Invoice issued", i.issuedAt], ...pays.map((x) => [`Payment ${$m(x.amount)}`, x.at])];
  v.append(layout([panel("Invoice", { icon: "receipt", sub: "Linked to the jobs below, never matched by client name." }, doc)],
    [panel("Billing events", { icon: "clock", sub: "Each step is recorded separately" }, h("ol", { class: "nf-timeline" }, ...ev.map(([l, at]) => h("li", { class: at ? "on" : "" }, el("b", null, l), el("small", null, at ? fmtW(at) : "Not yet"))))), tracker("invoices", i), sideActivity([i.id, ...pays.map((x) => x.id)])]));
}
async function mergeAsk(co) {
  const j = get("jobs", co.jobId), total = co.lines.reduce((n, l) => n + (lineTotal(l) || 0), 0);
  if (!(await uiConfirm(`Merge change order #${co.number} (${$m(total)}) into ${j.title}'s lines?\n\nThe contract value stays ${$m(A.jobBudget(db, j))}. Invoices, payments and deposits don't change. The change order stays on file as the signed record, and you can undo the merge.`))) return;
  run(() => A.mergeCO(db, co)); C.toast(`Change order #${co.number} merged into the job lines`);
}
function coPage(v, co) {
  const j = get("jobs", co.jobId) || {};
  v.append(recHead({ type: "changeOrders", title: `Change order #${co.number}`, badges: [badge(co.status === "merged" ? "merged" : co.status === "approved" ? "approved" : "codraft")], sub: [j.id ? link("jobs", j.id, j.title) : null],
    actions: [co.status === "draft" ? btn("Get signature", () => coApproveSheet(co), "primary", { icon: "pen" }) : co.status === "approved" ? btn("Merge into job lines", () => mergeAsk(co), "primary", { icon: "swap" }) : btn("Undo merge", () => run(() => A.unmergeCO(db, co)), "secondary")],
    kpis: [["Value", $m(co.lines.reduce((n, l) => n + (lineTotal(l) || 0), 0))], ["Approved", co.approvedAt ? fmtW(co.approvedAt) : "Not yet", co.signature ? "by " + co.signature : null], ["Merged into job", co.mergedAt ? fmtW(co.mergedAt) : "No"]] }),
    co.status === "merged" ? callout("info", "info", el("p", null, "These lines are now part of the job's scope. This change order stays on file as the record of what the client signed, and it no longer counts on its own, so nothing is billed twice.")) : null,
    layout([panel("Lines", { icon: "swap", sub: "New scope. The original quote isn't changed." }, table(LINE_COLS, lineRows(co.lines, false), LINE_TPL)), co.approvedAt ? panel("Approval", { icon: "check" }, h("div", { class: "nf-sign one" }, sigBlock({ name: co.signature, at: co.approvedAt, img: co.sigImg }))) : null], [tracker("changeOrders", co)]));
}

// ----- Pipeline, schedule
function pipelineTab(v) {
  const cn = (x) => (get("clients", x.clientId) || {}).name || "";
  const cols = [
    ["requests", "Requests", db.requests.filter((r) => r.status === "new"), (r) => [r.issue, null, badge(r.status)]],
    ["quotes", "Quotes", db.quotes.filter((q) => q.status !== "converted"), (q) => [qLabel(q), (q.approved || quoteSums(curVersion(q).lines)).total, badge(q.status)]],
    ["jobs", "Active jobs", db.jobs.filter((j) => j.status === "open"), (j) => [j.title, A.jobBudget(db, j), j.readyForInvoicing ? badge("ready") : badge(j.status)]],
    ["invoices", "Awaiting payment", db.invoices.filter((i) => i.issuedAt && dueOf(i) > 0), (i) => [iLabel(i), dueOf(i), badge(invState(i))]]];
  ui.pipe = ui.pipe || {};
  v.append(pageHead("Pipeline", "Everything in progress, from the first call to the last payment"));
  v.append(h("div", { class: "nf-board" }, ...cols.map(([t, l, items, f]) => { const sum = items.reduce((n, x) => n + (f(x)[1] || 0), 0);
    return h("section", { class: "nf-col" }, h("header", {}, ico(TYPE[t][1], "t-" + t), el("b", null, l), el("span", "nf-count", String(items.length)), sum ? el("span", "nf-col-sum", $m(sum, 0)) : null),
      ...(items.length ? items.slice().reverse().slice(0, ui.pipe[t] ? 9999 : 12).map((x) => { const [title, amt, b] = f(x), p = get("properties", x.propertyId) || {}; return h("button", { class: "nf-kcard", type: "button", onclick: () => go({ type: t, id: x.id }) },
        h("div", { class: "nf-kcard-top" }, el("span", null, cn(x)), amt != null ? el("b", null, $m(amt, 0)) : null), el("b", "nf-kcard-t", title), h("div", { class: "nf-kcard-f" }, b, el("small", null, p.label || ""))); }).concat(items.length > 12 && !ui.pipe[t] ? [h("button", { class: "nf-col-more", type: "button", onclick: () => { ui.pipe[t] = true; draw(); } }, `Show all ${items.length}`)] : []) : [el("p", "nf-col-empty", "Nothing here")])); })));
}
// ----- Jobs by stage: where each job is right now (its first stage that isn't done)
function jobStage(j) { const st = ix().stages.get(j.id) ? ix().stages.get(j.id).slice().sort((a, b) => (a.order ?? 500) - (b.order ?? 500) || (a.date || "9").localeCompare(b.date || "9")) : [];
  const i = st.findIndex((x) => !x.completedAt); return { st, i, cur: i >= 0 ? st[i] : null, done: st.filter((x) => x.completedAt).length }; }
function jobsTab(v) {
  ui.jf = ui.jf || { status: "open", num: "all", name: "all" }; ui.jn = ui.jn || 50; const f = ui.jf;
  const rows = db.jobs.filter((j) => f.status === "all" || j.status === f.status).map((j) => { const r = { j, ...jobStage(j) }; r.loc = jobLocate(db, j, r.st); return r; });
  const locBad = (r) => r.loc && r.loc.state !== "valid", nLoc = rows.filter(locBad).length;
  const numOf = (r) => !r.st.length ? "none" : r.i < 0 ? "alldone" : r.i >= 2 ? "3" : String(r.i + 1);
  const count = (k) => rows.filter((r) => numOf(r) === k).length;
  const names = [...new Set(rows.filter((r) => r.cur).map((r) => r.cur.name))].sort((a, b) => (db.settings.stages.findIndex((x) => x.name === a) + 1 || 99) - (db.settings.stages.findIndex((x) => x.name === b) + 1 || 99));
  const list = rows.filter((r) => (f.num === "all" || numOf(r) === f.num) && (f.name === "all" || (r.cur && r.cur.name === f.name)) && (!f.loc || locBad(r)))
    .sort((a, b) => (a.cur && a.cur.date || "9999").localeCompare(b.cur && b.cur.date || "9999") || a.j.number.localeCompare(b.j.number));
  const set = (k, val) => { f[k] = val; ui.jn = 50; draw(); };
  v.append(pageHead("Jobs", "Filter by the stage each job is on. A job's current stage is its first stage that isn't done."));
  const seg = (k, opts) => h("div", { class: "nf-seg nf-filter", role: "tablist" }, ...opts.map(([val, l, n]) => h("button", { type: "button", role: "tab", "aria-selected": String(f[k] === val), class: f[k] === val ? "on" : "", onclick: () => set(k, val) }, l, n != null ? el("span", "nf-count", n.toLocaleString("en-CA")) : null)));
  const nameSel = h("select", { class: "nf-select", "aria-label": "Current stage", onchange: (e) => set("name", e.target.value) }, h("option", { value: "all" }, "Any current stage"), ...names.map((n) => h("option", { value: n, selected: f.name === n }, `On ${n} (${rows.filter((r) => r.cur && r.cur.name === n).length})`)));
  const statusSel = h("select", { class: "nf-select", "aria-label": "Job status", onchange: (e) => set("status", e.target.value) }, ...[["open", "Active jobs"], ["complete", "Completed jobs"], ["all", "All jobs"]].map(([val, l]) => h("option", { value: val, selected: f.status === val }, l)));
  const shown = list.slice(0, ui.jn);
  v.append(panel(null, null, h("div", { class: "nf-listbar" }, seg("num", [["all", "All", rows.length], ["1", "Stage 1", count("1")], ["2", "Stage 2", count("2")], ["3", "Stage 3+", count("3")], ["alldone", "All stages done", count("alldone")], ["none", "No stages", count("none")]].filter(([k, , n]) => k === "all" || k === f.num || n)),
      h("div", { class: "nf-acts" }, btn(`Locate issues (${nLoc})`, () => set("loc", !f.loc), f.loc ? "primary" : "secondary", { icon: "alert" }), nameSel, statusSel)),
    list.length ? table([{ l: "Job" }, { l: "Current stage" }, { l: "Progress", cls: "hide-sm" }, { l: "Next date", cls: "hide-sm" }, { l: "Value", cls: "num hide-sm" }, { l: "", cls: "chev" }],
      shown.map((r) => { const c = get("clients", r.j.clientId) || {}, p = get("properties", r.j.propertyId) || {};
        return { go: () => go({ type: "jobs", id: r.j.id }), cells: [cellMain(r.j.title, `${jLabel(r.j)} · ${c.name || ""} · ${p.city || ""}`),
          r.cur ? h("span", { class: "nf-cur" }, el("span", "nf-num", String(r.i + 1)), h("span", {}, el("b", null, r.cur.name), h("small", {}, `Stage ${r.i + 1} of ${r.st.length} · `, badge(visitState(r.cur)), locBad(r) ? badge("loc_" + r.loc.state) : null))) : el("span", "nf-muted", r.st.length ? "All stages done" : "No stages"),
          r.st.length ? h("span", { class: "nf-prog" }, h("span", { class: "nf-bar" }, h("i", { style: `width:${Math.round(100 * r.done / r.st.length)}%` })), el("small", null, `${r.done} of ${r.st.length}`)) : "—",
          r.cur ? (r.cur.date ? cellMain(fmtD(r.cur.date), r.cur.crewId ? crewName(r.cur.crewId) : "No crew") : el("span", "nf-warn-t", "Not scheduled")) : "—", $m(A.jobBudget(db, r.j)), ico("chev")] }; }),
      "minmax(0,1.6fr) minmax(0,1.5fr) 120px minmax(0,1fr) 110px 24px") : empty("brief", "No jobs match", "Try another stage or status."),
    list.length ? h("div", { class: "nf-more" }, el("span", null, `Showing ${shown.length.toLocaleString("en-CA")} of ${list.length.toLocaleString("en-CA")}`), shown.length < list.length ? btn("Show 50 more", () => { ui.jn += 50; draw(); }, "secondary") : null) : null));
}
function scheduleTab(v) {
  const modeSeg = h("div", { class: "nf-seg", role: "tablist" }, ...[["list", "List", "list"], ["week", "Crew week", "calendar"]].map(([k, l, i]) => h("button", { type: "button", role: "tab", "aria-selected": String((ui.sv || "list") === k), class: (ui.sv || "list") === k ? "on" : "", onclick: () => { ui.sv = k; draw(); } }, ico(i), l)));
  if (ui.sv === "week") { v.append(pageHead("Schedule", "Each crew's week. Drag a stage to another day or crew.", [modeSeg])); return weekView(v); }
  const open = new Set(db.jobs.filter((j) => j.status === "open").map((j) => j.id));
  const t1 = today(), from = addDays(t1, ui.past ? -30 : -7);
  const vs = db.visits.filter((x) => x.date ? x.date >= from && (!x.completedAt || x.date >= from) : open.has(x.jobId)).sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999") || (a.order ?? 500) - (b.order ?? 500)), t = today(), groups = new Map();
  vs.forEach((x) => { const k = x.date || "none"; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); });
  const label = (k) => k === "none" ? "To be scheduled" : k === t ? "Today · " + fmtD(k) : k === addDays(t, 1) ? "Tomorrow · " + fmtD(k) : new Date(k + "T12:00:00").toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric", year: k.slice(0, 4) !== t.slice(0, 4) ? "numeric" : undefined });
  v.append(pageHead("Schedule", `${vs.filter((x) => x.date && x.date >= t && !x.completedAt).length} upcoming stages · ${vs.filter((x) => !x.date).length} to schedule · showing from ${fmtD(from)}`, [modeSeg, btn(ui.past ? "Last 7 days only" : "Show last 30 days", () => { ui.past = !ui.past; draw(); }, "secondary", { icon: "clock" })]));
  [...groups.entries()].forEach(([k, list]) => v.append(h("section", { class: "nf-day" + (k !== "none" && k < t ? " past" : "") + (k === t ? " today" : "") }, el("h3", null, label(k)),
    h("div", { class: "nf-day-list" }, ...list.map((x) => { const j = get("jobs", x.jobId) || {}, p = get("properties", j.propertyId) || {};
      return h("button", { class: "nf-visit", type: "button", onclick: () => go({ type: "visits", id: x.id }) }, h("span", { class: "nf-visit-time" }, el("b", null, x.date ? x.crewStart || "—" : "—"), el("small", null, x.date ? x.crewEnd : "")),
        h("span", { class: "nf-visit-main" }, el("b", null, `${x.name} · ${j.title}`), h("small", {}, ico("pin"), `${p.street || ""}, ${p.city || ""}`), digs(db, x) && !x.completedAt && !locOk(db, x) ? badge("loc_" + locateState(db, j, x.date || t)) : null), x.crewId ? el("span", "nf-crew", crewName(x.crewId)) : null, badge(visitState(x))); })))));
}
// ----- Crew view: only their visits, only what they need on site.
function crewHome(v) {
  const mine = db.visits.filter((x) => x.crewId === ui.as && x.date && (!x.completedAt || x.date >= addDays(today(), -3))).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  v.append(pageHead("My stages · " + crewName(ui.as), "What this crew sees on their phone"), callout("info", "lock", el("p", null, "Only this crew's stages and checklists. No prices, pay rates, margins, internal notes or billing.")));
  if (!mine.length) v.append(empty("layers", "Nothing booked", "No stages booked for this crew."));
  v.append(h("div", { class: "nf-crewlist" }, ...mine.map((x) => { const j = get("jobs", x.jobId) || { lines: [] }, p = get("properties", j.propertyId) || {}, c = get("clients", j.clientId) || {}, left = x.checklist.filter((k) => !k.done).length, dig = digs(db, x), lok = !!x.completedAt || locOk(db, x), lastOne = j.id && stagesOf(db, j.id).every((y) => y.id === x.id || y.completedAt);
    return h("article", { class: "nf-crewcard" + (x.completedAt ? " done" : "") }, h("header", {}, h("div", {}, el("b", null, fmtD(x.date)), el("small", null, `On site ${x.crewStart}–${x.crewEnd}`)), badge(visitState(x))),
      el("h3", null, x.name), el("small", "nf-muted", j.title), h("div", { class: "nf-addr" }, ico("pin"), `${p.street}, ${p.city}`), el("small", "nf-muted", "Client: " + c.name),
      p.access ? callout("warn", "alert", el("p", null, p.access)) : null,
      dig && !x.completedAt ? (lok ? h("div", { class: "nf-locline" }, ico("check"), el("span", null, `Locate ${j.locate.ticket} · good until ${fmtD(locExpiry(db, j.locate))}`)) : callout("danger", "alert", el("b", null, "No valid locate for this day"), el("p", null, "Don't dig. Call the office."))) : null,
      x.checklist.length ? h("div", {}, el("div", "nf-label", `Checklist · ${chkCount(x)}`), h("div", { class: "nf-checklist" }, ...x.checklist.map((k, i) => h("label", { class: "nf-chk-row" + (k.done ? " on" : "") }, h("input", { type: "checkbox", checked: k.done, disabled: !!x.completedAt, onchange: (e) => run(() => A.tick(db, x, i, e.target.checked, crewName(ui.as))) }), h("span", {}, el("b", null, k.t)))))) : null,
      el("div", "nf-label", "Job scope"), h("ul", { class: "nf-scope" }, ...j.lines.filter((l) => (l.qty ?? 1) !== 0).map((l) => h("li", {}, el("span", null, l.name), l.qty != null ? el("b", null, "× " + l.qty) : null))),
      !x.completedAt && x.date ? btn(!lok ? "No valid locate: don't dig" : left ? `${left} item${left === 1 ? "" : "s"} left to check` : "Mark stage done", () => run(() => A.completeStage(db, x)), "primary", { icon: lok ? "check" : "alert", disabled: !!left || !lok }) : null,
      lastOne && j.status === "open" && (x.completedAt || x.date <= today()) ? (j.signoff ? el("small", "nf-muted", `Client signed off · ${j.signoff.name}`) : btn("Client sign-off", () => signoffSheet(j), "secondary", { icon: "pen" })) : null); })));
}
// ----- Settings: stage library, checklists, and which line items bring which stages
function settingsTab(v) {
  ui.st = ui.st || "items";
  const sub = h("div", { class: "nf-seg nf-subnav", role: "tablist" }, ...[["items", "Line items", "file", db.catalog.length], ["materials", "Materials", "truck", db.settings.materials.length], ["stages", "Stages & checklists", "layers", db.settings.stages.length], ["sources", "Lead sources", "users", db.settings.leadSources.length]].map(([k, l, i, n]) =>
    h("button", { type: "button", role: "tab", "aria-selected": String(ui.st === k), class: ui.st === k ? "on" : "", onclick: () => { ui.st = k; draw(); } }, ico(i), l, el("span", "nf-count", String(n)))));
  v.append(sub);
  if (ui.st === "items") return itemsSettings(v);
  if (ui.st === "materials") return materialsSettings(v);
  if (ui.st === "sources") return sourcesSettings(v);
  stagesView(v, SBX);
}
// Stage and work-type editors work on either the sandbox or the live settings through E:
// E.st() current settings, E.cat() line items [{ id, name, price, unit }], E.commit(fn(settings), note) saves a change, E.side extra side panels.
const SBX = { st: () => db.settings, cat: () => db.catalog, commit: (f, note) => run(() => { f(db.settings); if (note) audit(db, "settings", "", note); }),
  side: () => [panel("Test data", { icon: "db", sub: "Everything is made up and stays on this device" }, kv([["Clients", db.clients.length.toLocaleString("en-CA")], ["Jobs", db.jobs.length.toLocaleString("en-CA")], ["Stages", db.visits.length.toLocaleString("en-CA")], ["Invoices", db.invoices.length.toLocaleString("en-CA")]]),
      h("div", { class: "nf-acts" }, btn("1,000 test clients", async () => { if (!(await uiConfirm("Replace the sandbox with 1,000 test clients? What you did here is cleared."))) return; db = fullSample(); save(); draw(); C.toast("1,000 test clients loaded"); }, "secondary"), btn("Small sample", async () => { if (!(await uiConfirm("Replace the sandbox with the small 2-client sample?"))) return; db = seed(); save(); draw(); C.toast("Small sample loaded"); }, "ghost"))),
    callout("info", "lock", el("p", null, "In the real app only admins can change these, and everyone shares the same settings."))] };
// Live stages use the checklists built in the app (Admin Tools › Checklists), by id. The sandbox keeps its own text checklists.
const ckQs = (c) => (c.items || []).filter((q) => q.type !== "heading" && q.type !== "info");
const stageCks = (E, x) => (x.checklistIds || []).map((id) => E.ck().find((c) => c.id === id) || { id, name: "(checklist deleted)", gone: true, items: [] });
const stageSize = (E, x) => E.ck ? (() => { const cs = stageCks(E, x); return cs.length ? cs.map((c) => `${c.name} · ${ckQs(c).length} question${ckQs(c).length === 1 ? "" : "s"}`).join(", ") : "No checklist"; })() : `${x.checklist.length} checks`;
const catName = (E, id) => (E.cat().find((c) => c.id === id) || { name: "(line item removed)" }).name;
const perUnit = (c) => `${$m(c.price)}${c.unit ? "/" + c.unit : ""}`;
function stagesView(v, E) {
  const st = E.st();
  v.append(pageHead("Stages & checklists", "Line items decide a job's stages, and each stage brings its own checklist. Changes apply to stages made from now on; jobs already set up keep theirs.",
    [btn("New stage", () => stageDefSheet(E), "secondary", { icon: "plus" }), btn("New work type", () => workTypeSheet(E), "primary", { icon: "plus" })]));
  const legacy = E.ck ? st.stages.filter((x) => !(x.checklistIds || []).length && (x.checklist || []).length) : [];
  if (E.ck) v.append(callout(legacy.length ? "warn" : "info", "list", el("p", null, legacy.length ? `${legacy.length} stage${legacy.length === 1 ? " still has" : "s still have"} the sandbox's text checklist (${legacy.map((x) => x.name).join(", ")}). Edit ${legacy.length === 1 ? "it" : "each one"} to pick one of your app checklists.` : "Each stage uses checklists you build in Admin Tools › Checklists. Build or change a checklist there; stages pick it up right away."),
    btn("Open Checklists", () => C.openChecklists(), "secondary", { icon: "list" })));
  const move = (i, d) => E.commit((S2) => { const k = i + d; if (k < 0 || k >= S2.stages.length) return; [S2.stages[i], S2.stages[k]] = [S2.stages[k], S2.stages[i]]; });
  const lib = h("ol", { class: "nf-lib" }, ...st.stages.map((x, i) => { const used = st.workTypes.filter((w) => w.stages.includes(x.id)).map((w) => w.name);
    return h("li", { class: "nf-libcard" }, h("header", {}, el("span", "nf-num", String(i + 1)), h("div", { class: "nf-lib-t" }, el("b", null, x.name), el("small", null, stageSize(E, x))),
      h("div", { class: "nf-lib-a" }, h("button", { type: "button", class: "nf-icbtn", "aria-label": "Move up", disabled: i === 0, onclick: () => move(i, -1) }, ico("up")), h("button", { type: "button", class: "nf-icbtn", "aria-label": "Move down", disabled: i === st.stages.length - 1, onclick: () => move(i, 1) }, ico("down")), btn("Edit", () => stageDefSheet(E, x), "secondary", { icon: "edit" }))),
      h("div", { class: "nf-lib-meta" }, el("span", null, used.length ? "Used by" : x.id === st.fallback ? "Default stage" : "Not used by a work type yet"), ...used.map((u) => el("span", "nf-tag", u)), x.needsLocate ? el("span", "nf-tag dig", "Digs: needs a locate") : null),
      E.ck ? stageCkList(E, x) : h("ul", { class: "nf-lib-list" }, ...x.checklist.map((t) => h("li", {}, ico("check"), el("span", null, t))))); }));
  const types = st.workTypes.length ? table([{ l: "Work type" }, { l: "Line items containing", cls: "hide-sm" }, { l: "Stages" }, { l: "", cls: "chev" }],
    st.workTypes.map((w) => ({ go: () => workTypeSheet(E, w), cells: [cellMain(w.name, w.items && w.items.length ? "Template: " + w.items.map((x) => `${catName(E, x.itemId)} × ${x.qty}`).join(", ") : "No quote template"), el("span", "nf-muted", w.match.map((m) => `“${m}”`).join(", ")), h("span", { class: "nf-flow" }, ...st.stages.filter((x) => w.stages.includes(x.id)).flatMap((x, i) => [i ? ico("chev", "nf-flow-sep") : null, el("span", "nf-chip", x.name)]).filter(Boolean)), ico("chev")] })),
    "minmax(0,1fr) minmax(0,1fr) minmax(0,1.7fr) 28px") : el("p", "nf-muted", "No work types yet.");
  const tryIn = h("input", { type: "search", placeholder: "e.g. Exterior membrane, north wall", value: ui.tryLine || "" }), out = h("div", { class: "nf-try" });
  const paint = () => { const n = tryIn.value.trim(); ui.tryLine = n; if (!n) { fill(out, el("p", "nf-muted", "Type a line item to see which stages it makes.")); return; }
    const w = workTypesFor(st, n), plan = stagePlan(st, [{ name: n, qty: 1, total: 1 }]);
    fill(out, el("small", null, w.length ? "Work type: " + w.map((x) => x.name).join(", ") : "No work type matches. The job gets the default stage."), h("ol", { class: "nf-try-list" }, ...plan.map((x) => h("li", {}, el("b", null, x.def.name), el("small", null, stageSize(E, x.def)))))); };
  tryIn.addEventListener("input", paint); paint();
  const fbSel = h("select", { class: "nf-select", "aria-label": "Default stage", onchange: (e) => E.commit((S2) => { S2.fallback = e.target.value; }, "Default stage changed") }, ...st.stages.map((x) => h("option", { value: x.id, selected: x.id === st.fallback }, x.name)));
  v.append(layout([panel("Work types", { icon: "brief", sub: "A line item whose name contains one of these words gets the work type's stages. A job with several work types gets each stage once, in library order." }, types),
      panel("Stage library", { icon: "layers", sub: "The order here is the order stages run on a job." }, lib)],
    [panel("Try a line item", { icon: "search" }, h("label", { class: "nf-search" }, ico("search"), tryIn), out),
      panel("Default stage", { icon: "info", sub: "Used when none of a job's lines match a work type" }, fbSel), ...(E.side ? E.side() : [])]));
}
function stageCkList(E, x) {
  const cs = stageCks(E, x);
  if (!cs.length) return (x.checklist || []).length ? h("div", { class: "nf-lib-list" }, el("small", "nf-warn-t", `Sandbox text checklist (${x.checklist.length} checks): pick an app checklist instead`)) : el("p", "nf-muted nf-lib-none", "No checklist yet.");
  return h("ul", { class: "nf-lib-list nf-lib-cks" }, ...cs.map((c) => h("li", {}, ico(c.gone ? "alert" : "list"), h("div", {}, c.gone ? el("span", "nf-warn-t", "A checklist that was deleted: edit the stage to pick another") : h("button", { class: "nf-link", type: "button", onclick: () => C.editChecklist(c.id) }, c.name),
    c.active === false ? el("span", "nf-tag", "Turned off") : null, c.gone ? null : el("small", null, ckQs(c).slice(0, 4).map((q) => q.label || "(no text)").join(" · ") + (ckQs(c).length > 4 ? ` · +${ckQs(c).length - 4} more` : ""))))));
}
function stageDefSheet(E, x) {
  if (E.ck) return stageCkSheet(E, x);
  const st = E.st(), name = h("input", { type: "text", value: x ? x.name : "", placeholder: "e.g. Parging" }), list = h("textarea", { rows: "8", placeholder: "One checklist item per line" }), dig = h("input", { type: "checkbox", checked: !!(x && x.needsLocate) }); list.value = x ? x.checklist.join("\n") : "";
  const save1 = () => { const n = name.value.trim(), items = list.value.split("\n").map((t) => t.trim()).filter(Boolean).slice(0, 40); if (!n) return C.toast("Give the stage a name.");
    C.closeSheet(); E.commit((S2) => { const y = x && S2.stages.find((z) => z.id === x.id); if (y) Object.assign(y, { name: n.slice(0, 80), checklist: items, needsLocate: dig.checked }); else S2.stages.splice(Math.max(0, S2.stages.length - 1), 0, { id: nid("st"), name: n.slice(0, 80), checklist: items, needsLocate: dig.checked }); }, `Stage "${n}" ${x ? "updated" : "added"} (${items.length} checks)`); };
  const del = x && x.id !== st.fallback ? h("button", { class: "secondary", type: "button", onclick: async () => { if (!(await uiConfirm(`Delete the "${x.name}" stage? Jobs that already have it keep it.`))) return; C.closeSheet(); E.commit((S2) => { S2.stages = S2.stages.filter((y) => y.id !== x.id); S2.workTypes.forEach((w) => { w.stages = w.stages.filter((id) => id !== x.id); }); }, `Stage "${x.name}" deleted`); } }, "Delete") : null;
  C.openSheet([h("h2", { text: x ? "Edit stage" : "New stage" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Stage name", name), h("label", { class: "full" }, "Checklist (one item per line)", list)), h("label", { class: "check" }, dig, " This stage digs: it needs a valid locate before it can be completed"),
    el("p", "note", "Jobs that already have this stage keep the checklist they were given."), h("div", { class: "actions" }, del, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: save1 }, "Save"))]);
}
function stageCkSheet(E, x) {
  const st = E.st(), name = h("input", { type: "text", value: x ? x.name : "", placeholder: "e.g. Parging" }), dig = h("input", { type: "checkbox", checked: !!(x && x.needsLocate) });
  const all = E.ck().slice().sort((a, b) => (a.active === false) - (b.active === false) || String(a.name || "").localeCompare(String(b.name || ""))), on = new Set(x ? x.checklistIds || [] : []);
  const q = h("input", { type: "search", placeholder: "Search your checklists" }), box = h("div", { class: "nf-ckpick" });
  const paint = () => { const t = q.value.toLowerCase().trim(), list = all.filter((c) => !t || hit(c.name, t));
    fill(box, ...(list.length ? list.map((c) => { const b = h("input", { type: "checkbox", checked: on.has(c.id), onchange: (e) => { if (e.target.checked) on.add(c.id); else on.delete(c.id); } });
      return h("label", { class: "check nf-ckrow" }, b, h("span", {}, el("b", null, c.name || "(no name)"), el("small", null, `${ckQs(c).length} question${ckQs(c).length === 1 ? "" : "s"}${c.active === false ? " · turned off" : ""}${c.description ? " · " + c.description : ""}`))); })
      : [el("p", "nf-muted", all.length ? "No checklist matches." : "You haven't built any checklists yet.")])); };
  q.addEventListener("input", paint); paint();
  const save1 = () => { const n = name.value.trim(); if (!n) return C.toast("Give the stage a name."); const ids = [...on].filter((id) => all.some((c) => c.id === id));   // in the order picked; a deleted checklist drops off when the stage is saved
    C.closeSheet(); E.commit((S2) => { const y = x && S2.stages.find((z) => z.id === x.id), d = { name: n.slice(0, 80), checklistIds: ids, checklist: [], needsLocate: dig.checked };
      if (y) Object.assign(y, d); else S2.stages.splice(Math.max(0, S2.stages.length - 1), 0, Object.assign({ id: nid("st") }, d)); }); };
  const del = x && x.id !== st.fallback ? h("button", { class: "secondary", type: "button", onclick: async () => { if (!(await uiConfirm(`Delete the "${x.name}" stage? Jobs that already have it keep it.`))) return; C.closeSheet(); E.commit((S2) => { S2.stages = S2.stages.filter((y) => y.id !== x.id); S2.workTypes.forEach((w) => { w.stages = w.stages.filter((id) => id !== x.id); }); }); } }, "Delete") : null;
  C.openSheet([h("h2", { text: x ? "Edit stage" : "New stage" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Stage name", name)),
    el("div", "section-title", "Checklists the crew fills in for this stage"), el("p", "note", "From Admin Tools › Checklists. Pick one or more; on the job they come in the order you tick them."), all.length > 6 ? h("div", { class: "fields" }, h("label", { class: "full" }, "Find a checklist", q)) : null, box,
    h("button", { class: "linkish", type: "button", onclick: () => { C.closeSheet(); C.openChecklists(); } }, "Build a new checklist in Admin Tools ›"),
    h("label", { class: "check" }, dig, " This stage digs: it needs a valid locate before it can be completed"),
    h("div", { class: "actions" }, del, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: save1 }, "Save"))]);
}
function workTypeSheet(E, w) {
  const st = E.st(), cat = E.cat().slice().sort((a, b) => a.name.localeCompare(b.name)), name = h("input", { type: "text", value: w ? w.name : "", placeholder: "e.g. Interior waterproofing" }), words = h("input", { type: "text", value: w ? w.match.join(", ") : "", placeholder: "e.g. interior membrane, dimple" });
  const boxes = st.stages.map((x) => ({ x, b: h("input", { type: "checkbox", checked: !!(w && w.stages.includes(x.id)) }) }));
  const items = (w && w.items ? w.items : []).map((x) => ({ ...x })), ibox = h("div", { class: "nf-edit" });
  const ipaint = () => fill(ibox, ...items.map((it, i) => h("div", { class: "nf-edit-row nf-mat-row" }, h("select", { "aria-label": "Line item", onchange: (e) => { it.itemId = e.target.value; } }, ...cat.map((c) => h("option", { value: c.id, selected: c.id === it.itemId }, `${c.name} · ${perUnit(c)}`))),
    h("input", { type: "number", step: "any", min: "0", value: it.qty, "aria-label": "Default quantity", oninput: (e) => { it.qty = Number(e.target.value) || 0; } }), el("span", "nf-muted", "default qty"), h("button", { class: "linkish", type: "button", onclick: () => { items.splice(i, 1); ipaint(); } }, "Remove"))));
  ipaint(); const addIt = h("button", { class: "secondary", type: "button", onclick: () => { const c = cat[0]; if (!c) return C.toast("There are no line items yet."); items.push({ itemId: c.id, qty: 1 }); ipaint(); } }, "+ Add line item");
  const save1 = () => { const n = name.value.trim(), m = words.value.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean), ids = boxes.filter((b) => b.b.checked).map((b) => b.x.id);
    if (!n || !m.length || !ids.length) return C.toast("Give it a name, at least one word to match and at least one stage.");
    const its = items.filter((x) => x.qty > 0 && cat.some((c) => c.id === x.itemId)); C.closeSheet();
    E.commit((S2) => { const y = w && S2.workTypes.find((z) => z.id === w.id); if (y) Object.assign(y, { name: n, match: m, stages: ids, items: its }); else S2.workTypes.push({ id: nid("wt"), name: n, match: m, stages: ids, items: its }); }, `Work type "${n}" ${w ? "updated" : "added"}`); };
  const del = w ? h("button", { class: "secondary", type: "button", onclick: async () => { if (!(await uiConfirm(`Delete the "${w.name}" work type?`))) return; C.closeSheet(); E.commit((S2) => { S2.workTypes = S2.workTypes.filter((y) => y.id !== w.id); }, `Work type "${w.name}" deleted`); } }, "Delete") : null;
  C.openSheet([h("h2", { text: w ? "Edit work type" : "New work type" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Name", name), h("label", { class: "full" }, "Line items containing (comma between words)", words)),
    el("p", "note", "Stages it adds (they run in stage-library order):"), ...boxes.map(({ x, b }) => h("label", { class: "check" }, b, " " + x.name)),
    el("div", "section-title", "Quote template"), el("p", "note", "Line items a new quote can start from for this kind of work. Prices come from the line item list on the day you use it."), ibox, addIt,
    h("div", { class: "actions" }, del, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: save1 }, "Save"))]);
}

function itemsSettings(v) {
  const S2 = db.settings, matName = (id) => (S2.materials.find((m) => m.id === id) || { name: "?", unit: "" });
  v.append(pageHead("Line items", "Your master list. Each item has today's price and the materials one unit uses. Quotes add items from here; prices on sent and approved quotes never change when you edit this.", [btn("New line item", () => itemSheet(), "primary", { icon: "plus" })]));
  const search = h("label", { class: "nf-search" }, ico("search"), h("input", { type: "search", placeholder: "Search line items", value: ui.iq || "" })), box = h("div");
  const paint = () => { const q = (ui.iq || "").toLowerCase().trim(), list = db.catalog.filter((c) => !q || hit(c.name, q)).sort((a, b) => a.name.localeCompare(b.name));
    fill(box, list.length ? table([{ l: "Line item" }, { l: "Price", cls: "num" }, { l: "Materials per unit", cls: "hide-sm" }, { l: "Mat. cost", cls: "num hide-sm" }, { l: "", cls: "chev" }],
      list.map((c) => { const mc = r2(c.materials.reduce((n, m) => n + m.qty * (matName(m.matId).cost || 0), 0)), stg = stagePlan(S2, [{ name: c.name, qty: 1, total: 1 }]).map((x) => x.def.name);
        return { go: () => itemSheet(c), cells: [cellMain(c.name, [c.desc, stg.length ? "Stages: " + stg.join(" → ") : "No stages", c.warranty && c.warranty.term !== "none" ? `Warranty: ${wtyText(c.warranty).toLowerCase()}${c.warranty.transferable ? ", transferable" : ""}` : "No warranty"].filter(Boolean).join(" · ")), h("span", {}, el("b", null, $m(c.price)), el("small", "nf-muted", " /" + c.unit)),
          c.materials.length ? h("span", { class: "nf-flow" }, ...c.materials.map((m) => el("span", "nf-chip mat", `${m.qty} ${matName(m.matId).unit} · ${matName(m.matId).name}`))) : el("span", "nf-muted", "None tagged"),
          c.materials.length ? h("span", {}, $m(mc), el("small", "nf-muted", ` (${c.price ? Math.round(100 * mc / c.price) : 0}%)`)) : "—", ico("chev")] }; }),
      "minmax(0,1.3fr) 110px minmax(0,1.8fr) 120px 24px") : empty("search", "No line items match", ""), el("p", "nf-muted nf-foot", "Lines on quotes match an item by the item they were added from, or by name (a line called “Crack injection, east wall” uses “Crack injection”)."));
  };
  search.querySelector("input").addEventListener("input", (e) => { ui.iq = e.target.value; paint(); });
  v.append(panel(null, null, search, box)); paint();
}
function itemSheet(c) {
  const S2 = db.settings, name = h("input", { type: "text", value: c ? c.name : "", placeholder: "e.g. Parging" }), unit = h("input", { type: "text", value: c ? c.unit : "ea", placeholder: "ft, ea, job" }), price = h("input", { type: "number", step: "any", value: c ? c.price : "" }), desc = h("input", { type: "text", value: c ? c.desc || "" : "", placeholder: "Shown under the line on quotes (optional)" });
  const W0 = (c && c.warranty) || { term: "none", years: 0, transferable: false }, wterm = h("select", {}, ...[["none", "No warranty"], ["years", "Years"], ["lifetime", "Lifetime"]].map(([k, l]) => h("option", { value: k, selected: W0.term === k }, l))), wyears = h("input", { type: "number", min: "1", value: W0.years || 10 }), wtr = h("input", { type: "checkbox", checked: !!W0.transferable });
  const mats = (c ? c.materials : []).map((m) => ({ ...m })), box = h("div", { class: "nf-edit" }), cost = el("p", "note");
  const paint = () => { fill(box, ...mats.map((m, i) => h("div", { class: "nf-edit-row nf-mat-row" },
      h("select", { onchange: (e) => { m.matId = e.target.value; paint(); } }, ...S2.materials.map((x) => h("option", { value: x.id, selected: x.id === m.matId }, `${x.name} (${$m(x.cost)}/${x.unit})`))),
      h("input", { type: "number", step: "any", min: "0", value: m.qty, "aria-label": "Quantity per unit", oninput: (e) => { m.qty = Number(e.target.value) || 0; showCost(); } }),
      el("span", "nf-muted", `${(S2.materials.find((x) => x.id === m.matId) || {}).unit || ""} per ${unit.value || "unit"}`),
      h("button", { class: "linkish", type: "button", onclick: () => { mats.splice(i, 1); paint(); } }, "Remove")))); showCost(); };
  const showCost = () => { const mc = r2(mats.reduce((n, m) => n + m.qty * ((S2.materials.find((x) => x.id === m.matId) || {}).cost || 0), 0)); cost.textContent = mats.length ? `Materials per ${unit.value || "unit"}: ${$m(mc)}${Number(price.value) ? ` · ${Math.round(100 * mc / Number(price.value))}% of the price` : ""}` : "No materials tagged yet."; };
  unit.addEventListener("input", paint); price.addEventListener("input", showCost);
  const addMat = h("button", { class: "secondary", type: "button", onclick: () => { const used = new Set(mats.map((m) => m.matId)), x = S2.materials.find((y) => !used.has(y.id)) || S2.materials[0]; if (!x) return C.toast("Add a material first (Settings › Materials)."); mats.push({ matId: x.id, qty: 1 }); paint(); } }, "+ Add material");
  const save1 = () => { const n = name.value.trim(), p = Number(price.value); if (!n || price.value === "" || !(p >= 0)) return C.toast("Give the item a name and a price.");
    if (db.catalog.some((x) => x !== c && x.name.toLowerCase() === n.toLowerCase())) return C.toast("There's already a line item with that name.");
    const clean = mats.filter((m) => m.qty > 0), wty = { term: wterm.value, years: wterm.value === "years" ? Math.max(1, Number(wyears.value) || 1) : 0, transferable: wterm.value !== "none" && wtr.checked }; C.closeSheet();
    run(() => { if (c) { const was = c.price; Object.assign(c, { name: n, unit: unit.value.trim() || "ea", price: r2(p), desc: desc.value.trim(), materials: clean, warranty: wty }); audit(db, "settings", "", `Line item "${n}" updated${was !== c.price ? ` (${$m(was)} → ${$m(c.price)})` : ""}`); }
      else { db.catalog.push({ id: nid("cat"), name: n, unit: unit.value.trim() || "ea", price: r2(p), desc: desc.value.trim(), materials: clean, warranty: wty }); audit(db, "settings", "", `Line item "${n}" added`); } }); };
  const del = c ? h("button", { class: "secondary", type: "button", onclick: async () => { if (!(await uiConfirm(`Delete "${c.name}" from the master list? Quotes and jobs that already have it keep their lines.`))) return; C.closeSheet(); run(() => { db.catalog = db.catalog.filter((x) => x !== c); audit(db, "settings", "", `Line item "${c.name}" deleted`); }); } }, "Delete") : null;
  C.openSheet([h("h2", { text: c ? "Edit line item" : "New line item" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Name", name), h("label", {}, "Unit", unit), h("label", {}, "Price per unit", price), h("label", { class: "full" }, "Description", desc)),
    el("p", "note", "Materials one unit uses (decimals are fine, e.g. 0.14 roll per ft):"), box, addMat, cost,
    el("div", "section-title", "Warranty"), h("div", { class: "fields" }, h("label", {}, "Term", wterm), h("label", {}, "Years (if not lifetime)", wyears)), h("label", { class: "check" }, wtr, " Transfers to a new owner if the house is sold"),
    el("p", "note", "Changing the price here doesn't change quotes already sent or approved. Warranty terms apply to jobs completed from now on."),
    h("div", { class: "actions" }, del, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: save1 }, "Save"))]);
  paint();
}
function materialsSettings(v) {
  const S2 = db.settings;
  v.append(pageHead("Materials", "What line items use. In the real app these would be your Stockroom items.", [btn("New material", () => materialSheet(), "primary", { icon: "plus" })]));
  v.append(panel(null, null, table([{ l: "Material" }, { l: "Unit", cls: "hide-sm" }, { l: "Cost", cls: "num" }, { l: "Used by" }, { l: "", cls: "chev" }],
    S2.materials.slice().sort((a, b) => a.name.localeCompare(b.name)).map((m) => { const by = db.catalog.filter((c) => c.materials.some((x) => x.matId === m.id)).map((c) => c.name);
      return { go: () => materialSheet(m), cells: [h("b", {}, m.name), m.unit, $m(m.cost), by.length ? el("small", null, by.join(", ")) : el("span", "nf-muted", "Not used yet"), ico("chev")] }; }),
    "minmax(0,1.3fr) 80px 100px minmax(0,1.6fr) 24px")));
}
function materialSheet(m) {
  const S2 = db.settings, name = h("input", { type: "text", value: m ? m.name : "", placeholder: "e.g. Parging mix (bag)" }), unit = h("input", { type: "text", value: m ? m.unit : "ea" }), cost = h("input", { type: "number", step: "any", value: m ? m.cost : "" });
  const save1 = () => { const n = name.value.trim(); if (!n || cost.value === "") return C.toast("Give the material a name and a cost."); C.closeSheet();
    run(() => { if (m) Object.assign(m, { name: n, unit: unit.value.trim() || "ea", cost: r2(Number(cost.value)) }); else S2.materials.push({ id: nid("mat"), name: n, unit: unit.value.trim() || "ea", cost: r2(Number(cost.value)) }); audit(db, "settings", "", `Material "${n}" ${m ? "updated" : "added"}`); }); };
  const used = m ? db.catalog.filter((c) => c.materials.some((x) => x.matId === m.id)) : [];
  const del = m ? h("button", { class: "secondary", type: "button", onclick: async () => { if (!(await uiConfirm(used.length ? `"${m.name}" is used by ${used.length} line item(s). Delete it and take it off those items?` : `Delete "${m.name}"?`))) return; C.closeSheet(); run(() => { S2.materials = S2.materials.filter((x) => x !== m); db.catalog.forEach((c) => { c.materials = c.materials.filter((x) => x.matId !== m.id); }); audit(db, "settings", "", `Material "${m.name}" deleted`); }); } }, "Delete") : null;
  C.openSheet([h("h2", { text: m ? "Edit material" : "New material" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Name", name), h("label", {}, "Unit", unit), h("label", {}, "Cost per unit", cost)),
    h("div", { class: "actions" }, del, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: save1 }, "Save"))]);
}

// ----- Jobber sync
function syncTab(v) {
  const s = db.jobber, ops = syncPlan(db), n = (op) => ops.filter((o) => o.op === op).length, changed = ops.filter((o) => o.op !== "same");
  const nameOf = (o) => o.localId && get(o.type, o.localId) ? recLabel(o.type, get(o.type, o.localId)) : o.fields.name || o.fields.title || o.fields.issue || o.fields.label || o.fields.date || "";
  const what = (o) => o.op === "insert" ? "New in Jobber: will be added" : [...(o.changes || []).map((c) => `${c.f}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`), ...(o.conflicts || []).map((c) => `${c.f}: ${c.why}`), o.why || ""].filter(Boolean).join(" · ");
  const OPB = { insert: ["info", "New"], update: ["accent", "Update"], conflict: ["danger", "Conflict"] };
  v.append(pageHead("Jobber sync", "Read-only. Records are matched by Jobber's own IDs, never by names or display numbers.", [btn("Run sync", () => run(() => { const r = syncApply(db, syncPlan(db)); C.toast(`Sync: ${r.insert} new, ${r.update} updated, ${r.conflict} conflicts`, 3500); }), "primary", { icon: "refresh" })]));
  v.append(layout([
    panel("Next run preview", { icon: "refresh", sub: "Nothing is written until you run it" },
      h("div", { class: "nf-stats" }, ...[["New", n("insert"), "info"], ["Updates", n("update"), "accent"], ["Conflicts", n("conflict"), "danger"], ["Unchanged", n("same"), "neutral"]].map(([l, c, k]) => h("div", { class: "nf-stat " + k }, el("b", null, String(c)), el("span", null, l)))),
      changed.length ? table([{ l: "Change" }, { l: "Record" }, { l: "Details", cls: "hide-sm" }], changed.map((o) => ({ cells: [h("span", { class: "nf-badge " + OPB[o.op][0] }, el("i"), OPB[o.op][1]), cellMain(nameOf(o), o.type.replace(/s$/, "")), el("small", "nf-muted", what(o))] })), "120px minmax(0,1fr) minmax(0,1.4fr)")
        : empty("check", "Everything matches", "Running the sync again changes nothing.")),
    panel("Simulate a change in Jobber", { icon: "db", sub: "Edits the simulated Jobber data only, so you can see what the next run does" },
      h("div", { class: "nf-scen" }, ...[
        ["Catalog prices go up", "Discharge line $55 → $62/ft, elbow kit $15 → $18. Sold quotes and jobs keep their prices.", () => { s.payload.productsOrServices[0].defaultUnitPrice = 62; s.payload.productsOrServices[1].defaultUnitPrice = 18; db.catalog[0].price = 62; db.catalog[1].price = 18; audit(db, "catalog", "", "Catalog: discharge line now $62/ft, elbow kit $18"); }],
        ["Client phone changes", "Gina's phone is updated in Jobber. Shows as an update, or a conflict if you edited it here.", () => { s.payload.clients[0].phone = "613-555-0177"; }],
        ["Approved quote edited in Jobber", "Someone changes a line on Gina's approved quote. The approved copy here stays locked.", () => { s.payload.quotes[0].lineItems[0].quantity = 18; s.payload.quotes[0].lineItems[0].totalPrice = 990; }],
        ["Visit added in Jobber", "A new visit on the 2024 rental job comes in as a stage (no checklist).", () => { s.payload.jobs[0].visits.push({ id: gid("Visit", 800 + s.payload.jobs[0].visits.length + 2), date: "2024-07-02", completed: true }); }]].map(([t, d, f]) =>
        h("div", { class: "nf-scen-c" }, el("b", null, t), el("p", null, d), btn("Simulate", () => run(f), "secondary"))))) ],
    [panel("Connection", { icon: "db" }, kv([["Account", s.payload.account], ["Mode", "Read-only"], ["Writes to Jobber", "Never"], ["Messages / invoices sent", "Never"], ["Token", "Server-side in the real app"]])),
      panel("Import rules", { icon: "info" }, h("ul", { class: "nf-rules" }, ...["Match on Jobber's IDs, scoped to this account", "Quantities, unit prices and totals come from Jobber's line data as-is", "Blanks stay blank; zeros stay zero", "Today's catalog prices never fill in history", "Edits made here are kept; a change on both sides is a conflict", "Approved quotes are locked", "Every run is recorded in Activity"].map((t) => h("li", {}, ico("check"), el("span", null, t))))),
      panel("Run history", { icon: "clock" }, s.runs.length ? h("ol", { class: "nf-feed" }, ...s.runs.slice(0, 8).map((r) => h("li", {}, el("span", null, `${r.insert} new · ${r.update} updated · ${r.conflict} conflicts · ${r.same} unchanged`), el("small", null, fmtW(r.at))))) : el("p", "nf-muted", "Never run."))]));
}
function checksTab(v) {
  const res = runChecks(), pass = res.filter((r) => r.pass).length;
  v.append(pageHead("Acceptance checks", "Run on a fresh copy of the sample data, through the same code the screens use. Your sandbox data isn't touched.", [btn("Run again", draw, "secondary", { icon: "refresh" })]));
  v.append(panel(null, null, h("div", { class: "nf-score" + (pass === res.length ? " ok" : " bad") }, h("div", {}, el("b", null, `${pass} of ${res.length}`), el("span", null, pass === res.length ? "All checks passing" : "Some checks failing")), h("div", { class: "nf-bar" }, h("i", { style: `width:${100 * pass / res.length}%` }))),
    h("ol", { class: "nf-checks" }, ...res.map((r, i) => h("li", { class: r.pass ? "pass" : "fail" }, ico(r.pass ? "check" : "x"), h("div", {}, h("div", { class: "nf-check-h" }, el("span", "nf-check-n", String(i + 1).padStart(2, "0")), el("b", null, r.name), badge(r.pass ? "paid" : "changes", r.pass ? "Pass" : "Fail")), el("p", null, r.detail)))))));
}
function logTab(v) {
  v.append(pageHead("Activity", "Every action in the sandbox, newest first"));
  const byDay = new Map(); db.audit.slice(0, 150).forEach((a) => { const k = new Date(a.at).toDateString(); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(a); });
  v.append(panel(null, null, ...[...byDay.entries()].map(([k, list]) => h("div", { class: "nf-logday" }, el("div", "nf-label", new Date(k).toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric" })), h("ol", { class: "nf-feed" }, ...list.map((a) => h("li", {}, el("span", null, a.text), el("small", null, `${new Date(a.at).toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" })} · ${a.by}`))))))));
}
function planTab(v) {
  const list = (items) => h("ul", { class: "nf-rules" }, ...items.map((t) => h("li", {}, ico("chev"), el("span", null, t))));
  v.append(pageHead("Plan", "What changes in the app if you like the sandbox, and in what order"));
  v.append(h("div", { class: "nf-plan" },
    panel("1 · What I'd keep", { icon: "check" }, list(["Stockroom as it is: items, checkouts and returns (already linked by job number), trucks, tools, orders.", "Time clock and the Jobber timesheet import: entries get a visit ID as well as the job number.", "Line items (price book) and the frozen copy on each job: it becomes the approved quote's lines.", "Job costing, Job Scheduling (becomes visits), checklists, write-ups, change orders, warranty, crews and roles."])),
    panel("2 · What I'd add, and why", { icon: "plus" }, list(["Clients and Properties as their own records. Today a job stores a customer name and address, so billing and site get mixed and two sites of one client can't be told apart.", "Requests, Quotes (versions plus a frozen approved copy), Visits, Invoices and Payments, each linked by ID to where it came from.", "Change orders linked to the job and the original quote (today they're linked by PO text).", "An audit trail on every record, and import keys (account + Jobber ID) instead of job numbers or names.", "A server function for the Jobber connection, so the token never sits on a phone."])),
    panel("3 · Record model", { icon: "db" }, el("pre", "nf-pre", `Company
 └ Client (billing)  ──1..n──▶  Property (work address, access)
     Property ─▶ Request (issue, photos, assessment) ─▶ Quote? ─▶ Job(s)
                                         └──────────────────▶ Job (no quote)
     Quote   versions[] + approved (frozen: lines, options, tax, signature, deposit)
             lineToJob{}: each approved line lands on exactly one job
     Job     lines (copied from the quote) + change orders ─▶ budget
             ├ Stages (from line items → work types in Settings; checklist; date | unscheduled, crew, completed)
             ├ Time entries (employee, visit, job)   ├ Material movements (issue / return)
             ├ Photos by stage, closeout checklist   └ Internal notes
     Invoice one property · lines → jobs/visits · deposit applied once · issued
     Payment deposit (on the quote) | payment (on an invoice) · applied[]`)),
    panel("4 · Screens", { icon: "columns" }, list(["Home › Clients › Client: billing, then each property with its requests, quotes, jobs, visits and invoices.", "Every record has a Workflow panel linking where it came from and what it led to.", "Request › Create a quote or Go straight to a job. Quote › versions › Sent › Changes / Approved (signature, options, deposit) › Convert, with a preview per job.", "Job › scope and change orders, visits, costing, closeout, notes, billing (ready for invoicing › invoice › payment).", "Crews: their visits only (address, access, scope without prices, checklist).", "Admin › Jobber sync: preview, run, conflicts listed."])),
    panel("5 · Migration (nothing changes in production until you say so)", { icon: "refresh" }, h("ol", { class: "nf-numbered" }, ...["Read-only Jobber sync into new collections keyed by account + Jobber ID. Today's Job List keeps working.", "Link existing records: Job List entries, scheduled days, punches, checkouts and change orders get the new job ID next to the job number. Preview and audit first; nothing is overwritten.", "Switch screens one at a time (client page, job page, schedule → visits), keeping the old screen until you're happy.", "New Firestore rules: crews read only their visits and what they need; pay, margins, internal notes and billing stay admin-only.", "Only then: creating quotes, jobs and invoices here, if Stockroom becomes the replacement."].map((t) => el("li", null, t)))),
    panel("6 · Questions for you", { icon: "msg", sub: "The sandbox assumes the answers shown" }, ...[["Companion to Jobber, or eventual replacement?", "Companion first: read-only from Jobber, built so it can replace Jobber later."], ["Who approves quotes, schedules crews, closes jobs and releases invoices?", "Admins do all four; foremen complete visits and sign checklists."], ["What must work offline, and will other companies use the app?", "Crew side (visits, checklist, photos, time, materials) offline, office side online. One company, but every record carries a company ID."]].map(([q, a]) => h("div", { class: "nf-qa" }, el("b", null, q), h("p", {}, el("span", "nf-label", "Sandbox assumes"), a))))));
}

// ----- Locates & permits (job page panel and sheets)
const LOCCALL = { missing: "danger", expired: "danger", requested: "warn", expiring: "warn" };
function locatePanel(j, vs) {
  const dig = vs.filter((x) => digs(db, x)), L = j.locate, P = j.permit, jl = jobLocate(db, j, vs), exp = locExpiry(db, L);
  const util = L ? h("div", { class: "nf-flow" }, ...UTIL.map(([k, l]) => el("span", "nf-chip util" + (utilMap(L.utilities)[k] ? " ok" : " pend"), (utilMap(L.utilities)[k] ? "✓ " : "Waiting · ") + l))) : null;
  const msg = jl && jl.state !== "valid" ? callout(LOCCALL[jl.state], "alert", el("b", null, jl.state === "missing" ? "No locate yet" : jl.state === "expired" ? "Locate not valid for the dig date" : jl.state === "requested" ? "Waiting for the utilities to mark" : "Locate expires soon"),
    el("p", null, `${jl.v.name}${jl.v.date ? " is booked " + fmtD(jl.v.date) : " isn't scheduled yet"}. ${jl.state === "expiring" ? `The locate is good until ${fmtD(exp)}.` : "Digging stages can be booked, but they can't be completed until there's a locate valid on that day."}`)) : null;
  return panel("Locates & permits", { icon: "alert", sub: dig.length ? "Needed for: " + dig.map((x) => x.name).join(", ") : "No stage on this job digs, so no locate is needed.",
    action: [btn(L ? "Edit locate" : "Add locate", () => locateSheet(j), "ghost", { icon: "edit" }), btn(P ? "Edit permit" : "Permit", () => permitSheet(j), "ghost")] }, msg,
    kv([["Locate ticket", L && L.ticket ? h("span", { class: "nf-inline" }, el("b", null, L.ticket), dig.length ? badge("loc_" + locateState(db, j)) : null) : "None"], ["Requested", L && L.requested ? fmtD(L.requested) : null], ["Marked", L && L.marked ? fmtD(L.marked) : null],
      ["Valid until", exp ? `${fmtD(exp)} ${L.expires ? "(date on the ticket)" : `(${db.settings.locateDays} days from marking)`}` : null], ["Utilities", util],
      ["Permit", P ? (P.required ? (P.number ? `${P.number}${P.issued ? " · issued " + fmtD(P.issued) : " · not issued yet"}` : "Needed · not applied for yet") : "Not needed") : "Not recorded"]]));
}
function locateSheet(j) {
  const L = j.locate || {}, ticket = h("input", { type: "text", value: L.ticket || "", placeholder: "Ontario One Call ticket number" }), req = h("input", { type: "date", value: L.requested || today() }), mk = h("input", { type: "date", value: L.marked || "" }), ex = h("input", { type: "date", value: L.expires || "" });
  const boxes = UTIL.map(([k, l]) => ({ k, b: h("input", { type: "checkbox", checked: utilMap(L.utilities)[k] }), l }));
  C.openSheet([h("h2", { text: "Locate · " + j.title }), h("div", { class: "fields" }, h("label", { class: "full" }, "Ticket number", ticket), h("label", {}, "Requested", req), h("label", {}, "Marked / cleared", mk), h("label", { class: "full" }, "Expires (leave blank to use the default)", ex)),
    el("p", "note", `Without an expiry date, a locate counts as valid for ${db.settings.locateDays} days from marking. Check the ticket: its own expiry date wins.`),
    el("div", "section-title", "Utilities marked or cleared"), ...boxes.map((x) => h("label", { class: "check" }, x.b, " " + x.l)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => {
      try { A.setLocate(db, j, { ticket: ticket.value.trim(), requested: req.value, marked: mk.value, expires: ex.value, utilities: Object.fromEntries(boxes.map((x) => [x.k, x.b.checked])) }); } catch (e) { return C.toast(e.message); }
      save(); C.closeSheet(); draw(); } }, "Save locate"))]);
}
function permitSheet(j) {
  const P = j.permit || {}, need = h("input", { type: "checkbox", checked: P.required !== false }), num = h("input", { type: "text", value: P.number || "", placeholder: "e.g. 26-123456 BLD" }), iss = h("input", { type: "date", value: P.issued || "" });
  C.openSheet([h("h2", { text: "Permit · " + j.title }), h("label", { class: "check" }, need, " This job needs a building permit"), h("div", { class: "fields" }, h("label", {}, "Permit number", num), h("label", {}, "Issued", iss)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { C.closeSheet(); run(() => A.setPermit(db, j, { required: need.checked, number: num.value.trim(), issued: iss.value })); } }, "Save"))]);
}

// ----- Signatures: drawn on the phone or with a mouse, kept as an image next to the typed name
function sigPad() {
  const cv = h("canvas", { class: "nf-pad", width: "720", height: "240", "aria-label": "Signature pad" }), cx = cv.getContext("2d"); let drawn = false, last = null;
  const pt = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
  const pen = () => { cx.lineWidth = 4; cx.lineCap = "round"; cx.lineJoin = "round"; cx.strokeStyle = "#111"; cx.fillStyle = "#111"; };
  const wrap = h("div", { class: "nf-padwrap" });
  cv.addEventListener("pointerdown", (e) => { e.preventDefault(); try { cv.setPointerCapture(e.pointerId); } catch (x) { /* not supported */ } pen(); last = pt(e); cx.beginPath(); cx.arc(last[0], last[1], 2, 0, Math.PI * 2); cx.fill(); drawn = true; wrap.classList.add("on"); });
  cv.addEventListener("pointermove", (e) => { if (!last) return; const p = pt(e); cx.beginPath(); cx.moveTo(last[0], last[1]); cx.lineTo(p[0], p[1]); cx.stroke(); last = p; });
  ["pointerup", "pointercancel"].forEach((k) => cv.addEventListener(k, () => { last = null; }));
  wrap.append(cv, h("div", { class: "nf-pad-f" }, el("span", null, "Sign above with a finger or mouse"), h("button", { class: "linkish", type: "button", onclick: () => { cx.clearRect(0, 0, cv.width, cv.height); drawn = false; wrap.classList.remove("on"); } }, "Clear")));
  return { node: wrap, empty: () => !drawn, data: () => (drawn ? cv.toDataURL("image/png") : null) };
}
const sigBlock = (sig, what) => h("div", { class: "nf-sig" }, sig.img ? h("img", { class: "nf-sig-img", src: sig.img, alt: "Signature of " + sig.name }) : null, el("span", "nf-sig-name" + (sig.img ? " typed" : ""), sig.name), el("small", null, `${what || "Signed"} ${fmtW(sig.at)}${sig.img ? " · signed on screen" : " · typed name only"}`));
// Name + pad. done(name, img) runs when the client has signed (or the office accepts a typed name).
function signFields(o) {
  const name = h("input", { type: "text", value: o.name || "", placeholder: "Client's full name" }), pad = sigPad();
  return { nodes: [h("div", { class: "fields" }, h("label", { class: "full" }, "Client's name", name)), pad.node],
    read: async () => { const n = name.value.trim(); if (!n) { C.toast("Enter the client's name."); return null; }
      if (pad.empty() && !(await uiConfirm("Nothing was drawn on the pad. Save with the typed name only (for example, signed on paper)?"))) return null; return { name: n, img: pad.data() }; } };
}
function signoffSheet(j) {
  const p = get("properties", j.propertyId) || {}, c = get("clients", j.clientId) || {}, f = signFields({ name: c.name && !/ (holdings|management|rentals|corp)/i.test(c.name) ? c.name : "" });
  C.openSheet([h("h2", { text: "Client sign-off" }), el("p", "note", `I confirm the work at ${p.street || "the property"} is complete as described below, and the site was left clean.`),
    h("ul", { class: "nf-scope" }, ...j.lines.filter((l) => (l.qty ?? 1) !== 0).map((l) => h("li", {}, el("span", null, l.name), l.qty != null ? el("b", null, "× " + l.qty) : null))), ...f.nodes,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => { const r = await f.read(); if (!r) return; C.closeSheet(); run(() => A.signOff(db, j, r.name, r.img)); C.toast("Sign-off saved. Nothing was sent."); } }, "Save sign-off"))]);
}
function coApproveSheet(co) {
  const j = get("jobs", co.jobId) || {}, f = signFields({});
  C.openSheet([h("h2", { text: `Approve change order #${co.number}` }), el("p", "note", `${j.title || ""} · adds ${$m(co.lines.reduce((n, l) => n + (lineTotal(l) || 0), 0))} before tax. The original quote isn't changed.`),
    h("ul", { class: "nf-scope" }, ...co.lines.map((l) => h("li", {}, el("span", null, l.name), el("b", null, $m(lineTotal(l) || 0))))), ...f.nodes,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => { const r = await f.read(); if (!r) return; C.closeSheet(); run(() => A.approveCO(db, co, r.name, r.img)); } }, "Approve"))]);
}

// ----- Warranties
function warrantySide(j) {
  const w = db.warranties.find((x) => x.jobId === j.id);
  if (w) return panel("Warranty", { icon: "shield" }, h("button", { class: "nf-who", type: "button", onclick: () => go({ type: "warranties", id: w.id }) }, ico("shield", "t-warranties"), h("span", {}, el("b", null, `Warranty ${w.number}`), el("small", null, `${w.items.length} item${w.items.length === 1 ? "" : "s"} · from ${fmtY(w.start)} · ${w.holder}`))), badge("w_" + wState(w)));
  const items = warrantyItems(db, j);
  return panel("Warranty", { icon: "shield", sub: "Starts when the job is completed" }, items.length ? h("ul", { class: "nf-rules" }, ...items.map((it) => h("li", {}, ico("check"), el("span", null, `${it.name}: ${wtyText(it).toLowerCase()}${it.transferable ? ", transferable" : ""}`)))) : el("p", "nf-muted", "None of these line items carry a warranty in the master list."));
}
function warrantyPage(v, w) {
  const j = get("jobs", w.jobId) || {}, p = get("properties", w.propertyId) || {}, d = today(), open = w.claims.filter((c) => c.status === "open").length, active = w.items.filter((it) => itemActive(it, d));
  v.append(recHead({ type: "warranties", title: `Warranty ${w.number}`, badges: [badge("w_" + wState(w)), w.transfers.length ? badge("transferred") : null], sub: [j.id ? link("jobs", j.id, j.title) : null, ...where(w).slice(1)],
    actions: [btn("Transfer to new owner", () => transferSheet(w), "secondary", { icon: "swap", disabled: !active.some((it) => it.transferable) }), btn("Log a claim", () => claimSheet(w), "primary", { icon: "plus" })],
    kpis: [["Holder", w.holder], ["Started", fmtY(w.start)], ["Covered", `${active.length} of ${w.items.length} active`], ["Claims", String(w.claims.length), open ? `${open} open` : null, open ? "warn" : ""]] }));
  const blk = (l, b, s2) => h("div", {}, el("span", "nf-label", l), el("b", null, b), s2 ? el("span", null, s2) : null);
  const cert = h("div", { class: "nf-cert" },
    h("div", { class: "nf-cert-top" }, ico("shield"), el("span", "nf-label", "ProCore Foundation Repair Systems"), el("h2", null, "Certificate of warranty"), el("small", null, "No. " + w.number)),
    h("div", { class: "nf-doc-top" }, blk("Issued to", w.holder, w.transfers.length ? `Transferred from ${w.transfers[w.transfers.length - 1].from}` : "Original owner"), blk("Property", p.label || "", `${p.street || ""}, ${p.city || ""}`), blk("Work completed", fmtY(w.start), j.number ? jLabel(j) : "")),
    table([{ l: "Covered work" }, { l: "Term" }, { l: "Until", cls: "hide-sm" }, { l: "Transferable", cls: "hide-sm" }], w.items.map((it) => ({ cls: itemActive(it, d) ? "" : "muted",
      cells: [cellMain(it.name, it.endedAt ? `Ended ${fmtY(it.endedAt)} at transfer (not transferable)` : !itemActive(it, d) ? "Expired" : ""), wtyText(it), it.term === "lifetime" ? "Lifetime" : fmtY(it.ends), it.transferable ? "Yes" : "No"] })), "minmax(0,1.6fr) 100px minmax(0,1fr) 110px"),
    el("p", "nf-cert-fine", "Covers the work listed above at the property shown. When the property is sold, transferable items move to the new owner; the others end on the transfer date. Sandbox sample, not a real warranty."),
    h("div", { class: "nf-cert-sign" }, h("div", {}, el("span", "nf-sig-name", "ProCore"), el("small", null, "Authorized signature")), h("div", {}, el("b", null, fmtY(w.start)), el("small", null, "Date issued"))));
  const claims = panel("Claims", { icon: "inbox", sub: "Each claim opens a request at this property, linked to the warranty", action: btn("Log a claim", () => claimSheet(w), "ghost", { icon: "plus" }) },
    w.claims.length ? table([{ l: "Claim" }, { l: "Status" }, { l: "", cls: "num" }], w.claims.slice().reverse().map((c) => ({ cells: [cellMain(c.issue, `Logged ${fmtW(c.at)}${c.outcome ? " · " + c.outcome : ""}`), c.status === "open" ? badge("w_claim", "Open") : badge("closed", "Closed"),
      h("span", { class: "nf-inline" }, link("requests", c.requestId, "Request"), c.status === "open" ? btn("Close", () => closeClaimSheet(w, c), "ghost") : null)] })), "minmax(0,1fr) 110px 150px") : el("p", "nf-muted", "No claims."));
  const hist = panel("Transfers", { icon: "swap" }, w.transfers.length ? h("ol", { class: "nf-feed" }, ...w.transfers.slice().reverse().map((t) => h("li", {}, el("span", null, `${t.from} → ${t.to}`), el("small", null, fmtY(t.date))))) : el("p", "nf-muted", "Still with the original owner."));
  v.append(layout([panel(null, { cls: "nf-cert-wrap" }, cert), claims], [hist, sideClient(w), sideActivity([w.id])]));
}
function transferSheet(w) {
  const to = h("input", { type: "text", placeholder: "New owner's name" }), date = h("input", { type: "date", value: today() }), d = today();
  const moves = w.items.filter((it) => itemActive(it, d));
  C.openSheet([h("h2", { text: `Transfer warranty ${w.number}` }), el("p", "note", `From ${w.holder}. Use this when the house is sold.`), h("div", { class: "fields" }, h("label", { class: "full" }, "New owner", to), h("label", {}, "Transfer date", date)),
    h("ul", { class: "nf-rules" }, ...moves.map((it) => h("li", { class: it.transferable ? "" : "no" }, ico(it.transferable ? "check" : "x"), el("span", null, `${it.name}: ${it.transferable ? "moves to the new owner" : "ends on the transfer date"}`)))),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { if (!to.value.trim()) return C.toast("Enter the new owner's name."); C.closeSheet(); run(() => A.transferWarranty(db, w, to.value.trim(), date.value || today())); } }, "Transfer"))]);
}
function claimSheet(w) {
  const issue = h("textarea", { rows: "3", placeholder: "What's wrong (e.g. damp spot at the injected crack)" });
  C.openSheet([h("h2", { text: `Claim on warranty ${w.number}` }), el("p", "note", "This opens a request at the property, linked to the warranty, so it goes through the normal assessment."), h("div", { class: "fields" }, h("label", { class: "full" }, "Problem", issue)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { if (!issue.value.trim()) return C.toast("Describe the problem."); C.closeSheet(); run(() => { const r = A.claimWarranty(db, w, issue.value.trim()); ui.stack.push({ type: "requests", id: r.id }); }); } }, "Log claim"))]);
}
function closeClaimSheet(w, c) {
  const out = h("select", {}, ...["Fixed under warranty", "Not covered: explained to the client", "Not a defect: no work needed", "Covered by a new quote"].map((t) => h("option", { value: t }, t)));
  C.openSheet([h("h2", { text: "Close claim" }), el("p", "note", c.issue), h("div", { class: "fields" }, h("label", { class: "full" }, "Outcome", out)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { C.closeSheet(); run(() => A.closeClaim(db, w, c, out.value)); } }, "Close claim"))]);
}
function warrantiesTab(v) {
  const d = today(), st = new Map(db.warranties.map((w) => [w.id, wState(w, d)])); ui.wf = ui.wf || "all"; ui.wn = ui.wn || 50;
  const test = { all: () => true, active: (w) => st.get(w.id) !== "expired", claim: (w) => st.get(w.id) === "claim", transferred: (w) => w.transfers.length > 0, expired: (w) => st.get(w.id) === "expired" };
  v.append(pageHead("Warranties", `${db.warranties.length.toLocaleString("en-CA")} warranties · started automatically when a job is completed, from the terms on each line item`));
  const search = h("label", { class: "nf-search" }, ico("search"), h("input", { type: "search", placeholder: "Search by holder, number or address", value: ui.wq || "" })), box = h("div");
  const filters = h("div", { class: "nf-seg nf-filter", role: "tablist" }, ...[["all", "All"], ["active", "Active"], ["claim", "Claim open"], ["transferred", "Transferred"], ["expired", "Expired"]].map(([k, l]) =>
    h("button", { type: "button", role: "tab", "aria-selected": String(ui.wf === k), class: ui.wf === k ? "on" : "", onclick: () => { ui.wf = k; ui.wn = 50; draw(); } }, l, el("span", "nf-count", db.warranties.filter(test[k]).length.toLocaleString("en-CA")))));
  const paint = () => { const q = (ui.wq || "").toLowerCase().trim();
    const list = db.warranties.filter((w) => test[ui.wf](w) && (!q || hit([w.number, w.holder, (get("properties", w.propertyId) || {}).street, (get("properties", w.propertyId) || {}).city, (get("clients", w.clientId) || {}).name], q))).sort((a, b) => b.start.localeCompare(a.start));
    const shown = list.slice(0, ui.wn);
    fill(box, list.length ? table([{ l: "Warranty" }, { l: "Covers", cls: "hide-sm" }, { l: "Started", cls: "hide-sm" }, { l: "Status" }, { l: "", cls: "chev" }],
      shown.map((w) => { const p = get("properties", w.propertyId) || {}; return { go: () => go({ type: "warranties", id: w.id }), cells: [cellMain(`${w.number} · ${w.holder}`, `${p.street || ""}, ${p.city || ""}`), el("small", null, w.items.map((it) => `${it.name} (${wtyText(it).toLowerCase()})`).join(", ")), fmtY(w.start), h("span", { class: "nf-inline" }, badge("w_" + st.get(w.id)), w.transfers.length ? badge("transferred") : null), ico("chev")] }; }),
      "minmax(0,1.3fr) minmax(0,1.6fr) 130px 190px 24px") : empty("shield", "No warranties match", "Try another name, number or filter."),
      list.length ? h("div", { class: "nf-more" }, el("span", null, `Showing ${shown.length.toLocaleString("en-CA")} of ${list.length.toLocaleString("en-CA")}`), shown.length < list.length ? btn("Show 50 more", () => { ui.wn += 50; paint(); }, "secondary") : null) : null); };
  search.querySelector("input").addEventListener("input", (e) => { ui.wq = e.target.value; ui.wn = 50; paint(); });
  v.append(panel(null, null, h("div", { class: "nf-listbar" }, search, filters), box)); paint();
}

// ----- Follow-ups
function followTab(v) {
  const all = followUps(db), hidden = all.filter((x) => fuHidden(db, x.key)), items = ui.fsn ? hidden : all.filter((x) => !fuHidden(db, x.key)); ui.ff = ui.ff || "all"; ui.fn = ui.fn || 40;
  const kinds = Object.keys(FU).filter((k) => items.some((x) => x.kind === k)); if (ui.ff !== "all" && !kinds.includes(ui.ff)) ui.ff = "all";
  const order = Object.keys(FU), list = items.filter((x) => ui.ff === "all" || x.kind === ui.ff).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.age - a.age);
  v.append(pageHead("Follow-ups", "Who to call next. Nothing is sent from here: copy the message, call or email, then log it.", [btn(ui.fsn ? "Back to the list" : `Snoozed (${hidden.length})`, () => { ui.fsn = !ui.fsn; ui.fn = 40; draw(); }, "secondary", { icon: "clock" })]));
  const od = all.filter((x) => x.kind === "overdue"), cfg = db.settings.followUp;
  v.append(panel("Money owed", { icon: "receipt", sub: `Invoices past their ${cfg.terms}-day terms, by days overdue` }, h("div", { class: "nf-stats" }, ...AGING.map((b) => { const xs = od.filter((x) => x.bucket === b); return h("div", { class: "nf-stat" + (b === "90+" && xs.length ? " danger" : "") }, el("b", null, $m(xs.reduce((n, x) => n + x.amount, 0), 0)), el("span", null, `${b} days · ${xs.length} invoice${xs.length === 1 ? "" : "s"}`)); }))));
  const seg = h("div", { class: "nf-seg nf-filter", role: "tablist" }, h("button", { type: "button", role: "tab", "aria-selected": String(ui.ff === "all"), class: ui.ff === "all" ? "on" : "", onclick: () => { ui.ff = "all"; ui.fn = 40; draw(); } }, "All", el("span", "nf-count", String(items.length))),
    ...kinds.map((k) => h("button", { type: "button", role: "tab", "aria-selected": String(ui.ff === k), class: ui.ff === k ? "on" : "", onclick: () => { ui.ff = k; ui.fn = 40; draw(); } }, FU[k][1], el("span", "nf-count", String(items.filter((x) => x.kind === k).length)))));
  const row = (x) => { const f = fuState(db, x.key), last = f.log[0];
    return h("div", { class: "nf-fu" }, ico(FU[x.kind][0], "nf-fu-ic k-" + x.kind),
      h("button", { class: "nf-fu-main", type: "button", onclick: () => go(x.rec) }, el("b", null, x.title), el("small", null, x.sub), last ? el("small", "nf-fu-last", `Last: ${last.how.toLowerCase()} ${fmtW(last.at)} by ${last.by}`) : null, ui.fsn && f.snooze ? el("small", "nf-fu-last", "Snoozed until " + fmtD(f.snooze)) : null),
      h("div", { class: "nf-fu-amt" }, x.amount != null ? el("b", null, $m(x.amount, 0)) : null, x.kind === "overdue" ? badge(x.bucket === "90+" || x.bucket === "61–90" ? "w_danger" : "issued", x.bucket + " days") : x.kind === "locate" ? badge("loc_" + x.state) : null),
      h("div", { class: "nf-fu-a" }, x.msg ? btn("Message", () => msgSheet(x), "ghost", { icon: "msg" }) : null, btn("Contacted", () => contactSheet(x), "secondary", { icon: "check" }), ui.fsn ? btn("Unsnooze", () => run(() => { fuState(db, x.key); db.followups[x.key] = Object.assign(fuState(db, x.key), { snooze: null }); }), "ghost") : btn("Snooze", () => snoozeSheet(x), "ghost", { icon: "clock" }))); };
  const shown = list.slice(0, ui.fn);
  v.append(layout([panel(null, null, seg, list.length ? h("div", { class: "nf-fulist" }, ...shown.map(row)) : empty("check", ui.fsn ? "Nothing snoozed" : "All caught up", ui.fsn ? "" : "Nothing needs a follow-up right now."),
      list.length > shown.length ? h("div", { class: "nf-more" }, el("span", null, `Showing ${shown.length} of ${list.length}`), btn("Show 40 more", () => { ui.fn += 40; draw(); }, "secondary")) : null)],
    [panel("Rules", { icon: "gear", sub: "When something shows up here" }, (() => { const qd = h("input", { type: "number", min: "1", value: cfg.quoteDays }), tm = h("input", { type: "number", min: "0", value: cfg.terms }), ld = h("input", { type: "number", min: "1", value: db.settings.locateDays });
      return h("div", { class: "nf-form one" }, h("label", {}, el("span", null, "Quote with no answer after (days)"), qd), h("label", {}, el("span", null, "Invoice payment terms (days)"), tm), h("label", {}, el("span", null, "Locate valid for (days, if the ticket has no date)"), ld),
        h("div", { class: "nf-form-a" }, btn("Save rules", () => run(() => { cfg.quoteDays = Math.max(1, Number(qd.value) || 7); cfg.terms = Math.max(0, Number(tm.value) || 0); db.settings.locateDays = Math.max(1, Number(ld.value) || 60); audit(db, "settings", "", `Follow-up rules: quotes after ${cfg.quoteDays} days, terms ${cfg.terms} days, locates ${db.settings.locateDays} days`); }), "secondary"))); })()),
      callout("info", "lock", el("p", null, "Sandbox: no email or text is ever sent. Messages are there to copy."))]));
}
function msgSheet(x) {
  const ta = h("textarea", { rows: "6", readonly: true }); ta.value = x.msg;
  C.openSheet([h("h2", { text: "Message for " + x.client }), el("p", "note", "Copy this into a text or email. Nothing is sent from the sandbox."), ta,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Close"), h("button", { class: "primary", type: "button", onclick: () => { ta.select(); const done = () => C.toast("Copied. Nothing was sent.");
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(x.msg).then(done, () => { document.execCommand("copy"); done(); }); else { document.execCommand("copy"); done(); } } }, "Copy"))]);
}
function contactSheet(x) {
  const how = h("select", {}, ...["Called", "Left a voicemail", "Texted", "Emailed", "Spoke in person"].map((t) => h("option", { value: t }, t)));
  C.openSheet([h("h2", { text: "Log a follow-up" }), el("p", "note", `${x.title}. It leaves the list for 3 days.`), h("div", { class: "fields" }, h("label", { class: "full" }, "How", how)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { C.closeSheet(); run(() => A.contacted(db, x, how.value)); } }, "Log it"))]);
}
function snoozeSheet(x) {
  C.openSheet([h("h2", { text: "Snooze" }), el("p", "note", x.title), h("div", { class: "nf-snz" }, ...[[1, "Tomorrow"], [3, "3 days"], [7, "1 week"], [14, "2 weeks"]].map(([n, l]) => h("button", { class: "secondary", type: "button", onclick: () => { C.closeSheet(); run(() => A.snooze(db, x.key, n)); } }, l))),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"))]);
}

// ----- Crew calendar: a week per crew; drag a stage to another day or crew (tap to move on a phone)
function doMove(x, date, crewId) { if (x.date === (date || null) && (x.crewId || "") === (crewId || "")) return; let w = null; run(() => { w = A.moveStage(db, x, date, crewId); }); if (w) C.toast(w, 5000); }
function moveSheet(x) {
  const j = get("jobs", x.jobId) || {}, date = h("input", { type: "date", value: x.date || "" }), crew = h("select", {}, h("option", { value: "" }, "No crew"), ...db.crews.map((c) => h("option", { value: c.id, selected: c.id === x.crewId }, c.name)));
  C.openSheet([h("h2", { text: `${x.name} · ${j.title || ""}` }), x.completedAt ? el("p", "note", "Completed stages stay where they are.") : el("p", "note", digs(db, x) ? "Digging stage: it can be booked without a locate, but not completed." : "Moving the date clears the client's confirmation."),
    h("div", { class: "fields" }, h("label", {}, "Date", date), h("label", {}, "Crew", crew)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => { C.closeSheet(); go({ type: "visits", id: x.id }); } }, "Open stage"), h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"),
      x.completedAt ? null : h("button", { class: "primary", type: "button", onclick: () => { C.closeSheet(); doMove(x, date.value, crew.value); } }, "Save"))]);
}
function weekView(v) {
  ui.wk = ui.wk || monday(today()); const t = today(), days = Array.from({ length: 7 }, (_, i) => addDays(ui.wk, i)), end = days[6];
  const crewIds = new Set(db.crews.map((c) => c.id)), rowOf = (x) => (crewIds.has(x.crewId) ? x.crewId : "");
  const vs = db.visits.filter((x) => x.date && x.date >= ui.wk && x.date <= end), open = new Set(db.jobs.filter((j) => j.status === "open").map((j) => j.id));
  const unsched = db.visits.filter((x) => !x.date && open.has(x.jobId)).sort((a, b) => (a.order ?? 500) - (b.order ?? 500));
  const chip = (x) => { const j = get("jobs", x.jobId) || {}, p = get("properties", j.propertyId) || {}, bad = digs(db, x) && !x.completedAt && !locOk(db, x);
    const b = h("div", { class: `nf-wchip s-${visitState(x)}${bad ? " bad" : ""}`, role: "button", tabindex: "0", draggable: x.completedAt ? "false" : "true", title: `${x.name} · ${j.title || ""}${bad ? " · no valid locate" : ""}`, onclick: () => moveSheet(x), onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); moveSheet(x); } } },
      h("b", {}, bad ? ico("alert") : null, x.name), el("small", null, `${p.city || ""} · ${(get("clients", j.clientId) || {}).name || ""}`));
    b.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/plain", x.id); e.dataTransfer.effectAllowed = "move"; b.classList.add("drag"); });
    b.addEventListener("dragend", () => b.classList.remove("drag")); return b; };
  const drop = (node, date, crewId) => { node.addEventListener("dragover", (e) => { e.preventDefault(); node.classList.add("over"); }); node.addEventListener("dragleave", () => node.classList.remove("over"));
    node.addEventListener("drop", (e) => { e.preventDefault(); node.classList.remove("over"); const x = get("visits", e.dataTransfer.getData("text/plain")); if (x) doMove(x, date, crewId); }); return node; };
  const rows = [...db.crews.map((c) => [c.id, c.name]), ["", "No crew"]];
  const grid = h("div", { class: "nf-week" }, el("div", "nf-wk-h corner", "Crew"),
    ...days.map((d) => h("div", { class: "nf-wk-h" + (d === t ? " today" : "") }, el("b", null, new Date(d + "T12:00:00").toLocaleDateString("en-CA", { weekday: "short" })), el("small", null, new Date(d + "T12:00:00").toLocaleDateString("en-CA", { month: "short", day: "numeric" })))),
    ...rows.flatMap(([id, name]) => { const mine = vs.filter((x) => rowOf(x) === id); return [h("div", { class: "nf-wk-crew" }, id ? avatar(name, "sm") : ico("users"), h("span", {}, el("b", null, name), el("small", null, `${mine.length} stage${mine.length === 1 ? "" : "s"}`))),
      ...days.map((d) => drop(h("div", { class: "nf-wk-cell" + (d === t ? " today" : "") + (d < t ? " past" : "") }, ...mine.filter((x) => x.date === d).map(chip)), d, id))]; }));
  const lbl = `${new Date(ui.wk + "T12:00:00").toLocaleDateString("en-CA", { month: "short", day: "numeric" })} – ${new Date(end + "T12:00:00").toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" })}`;
  const bad = vs.filter((x) => digs(db, x) && !x.completedAt && !locOk(db, x)).length;
  v.append(panel(null, null, h("div", { class: "nf-wk-bar" }, h("div", { class: "nf-inline" }, h("button", { class: "nf-icbtn", type: "button", "aria-label": "Previous week", onclick: () => { ui.wk = addDays(ui.wk, -7); draw(); } }, ico("left")), h("button", { class: "nf-icbtn", type: "button", "aria-label": "Next week", onclick: () => { ui.wk = addDays(ui.wk, 7); draw(); } }, ico("chev")), el("b", null, lbl)),
      h("div", { class: "nf-inline" }, bad ? h("span", { class: "nf-badge danger" }, el("i"), `${bad} without a valid locate`) : null, btn("This week", () => { ui.wk = monday(today()); draw(); }, "ghost"))),
    h("div", { class: "nf-weekwrap" }, grid), el("p", "nf-muted nf-foot", "Drag a stage to another day or crew. On a phone, tap it to move it. Completed stages stay put.")));
  const shown = ui.trayAll ? unsched : unsched.slice(0, 24);
  v.append(panel("To be scheduled", { icon: "inbox", sub: `${unsched.length} stage${unsched.length === 1 ? "" : "s"} on active jobs with no date. Drag one onto the week, or drag a booked stage here to take it off.` },
    drop(h("div", { class: "nf-tray" }, ...(shown.length ? shown.map(chip) : [el("p", "nf-muted", "Nothing waiting.")])), null, ""), unsched.length > shown.length ? btn(`Show all ${unsched.length}`, () => { ui.trayAll = true; draw(); }, "secondary") : null));
}

// ----- Lead sources (Settings) and the pickers on client and request forms
const sourceSelect = (val) => h("select", {}, h("option", { value: "" }, "Not asked"), ...db.settings.leadSources.map((x) => h("option", { value: x, selected: x === val }, x)), val && !db.settings.leadSources.includes(val) ? h("option", { value: val, selected: true }, val) : null);
function sourceStats() {
  const X = ix(), m = new Map(), row = (k) => m.get(k) || m.set(k, { name: k, clients: 0, quoted: 0, won: 0, invoiced: 0 }).get(k);
  db.settings.leadSources.forEach(row);
  db.clients.forEach((c) => { const r = row(c.leadSource || ""); r.clients++; if ((X.quotes.get(c.id) || []).some((q) => q.status !== "draft")) r.quoted++; if ((X.jobs.get(c.id) || []).length) r.won++; r.invoiced += (X.invs.get(c.id) || []).filter((i) => i.issuedAt).reduce((n, i) => n + i.subtotal, 0); });
  return [...m.values()];
}
function sourcesSettings(v) {
  const st = sourceStats(), max = Math.max(1, ...st.map((r) => r.invoiced)), tot = st.reduce((n, r) => n + r.invoiced, 0);
  v.append(pageHead("Lead sources", "How clients heard about you. Pick one on each new client or request; this page shows which sources turn into work.", [btn("New source", () => sourceSheet(), "primary", { icon: "plus" })]));
  v.append(panel(null, null, table([{ l: "Source" }, { l: "Clients", cls: "num" }, { l: "Quoted", cls: "num hide-sm" }, { l: "Won", cls: "num" }, { l: "Close rate", cls: "num" }, { l: "Invoiced (before tax)", cls: "hide-sm" }, { l: "", cls: "chev" }],
    st.sort((a, b) => b.invoiced - a.invoiced || b.clients - a.clients).map((r) => ({ go: r.name ? () => sourceSheet(r.name) : null, cls: r.name ? "" : "muted", cells: [h("b", {}, r.name || "Not recorded"), r.clients.toLocaleString("en-CA"), r.quoted.toLocaleString("en-CA"), r.won.toLocaleString("en-CA"),
      r.quoted ? Math.round(100 * r.won / r.quoted) + "%" : "—", h("span", { class: "nf-srcbar" }, h("span", { class: "nf-bar" }, h("i", { style: `width:${Math.round(100 * r.invoiced / max)}%` })), el("b", null, $m(r.invoiced, 0)), el("small", null, tot ? Math.round(100 * r.invoiced / tot) + "%" : "")), r.name ? ico("chev") : ""] })),
    "minmax(0,1.2fr) 80px 80px 70px 90px minmax(0,1.6fr) 24px"), el("p", "nf-muted nf-foot", "Quoted: clients with a quote sent. Won: clients with at least one job. Close rate = won ÷ quoted.")));
}
function sourceSheet(name) {
  const S2 = db.settings, inp = h("input", { type: "text", value: name || "", placeholder: "e.g. Kijiji" }), n = name ? db.clients.filter((c) => c.leadSource === name).length : 0;
  const del = name ? h("button", { class: "secondary", type: "button", onclick: async () => { if (!(await uiConfirm(`Remove "${name}" from the list? ${n} client${n === 1 ? "" : "s"} keep it on their record.`))) return; C.closeSheet(); run(() => { S2.leadSources = S2.leadSources.filter((x) => x !== name); audit(db, "settings", "", `Lead source "${name}" removed from the list`); }); } }, "Remove") : null;
  C.openSheet([h("h2", { text: name ? "Edit lead source" : "New lead source" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Name", inp)), name ? el("p", "note", `Renaming updates the ${n} client${n === 1 ? "" : "s"} who have it.`) : null,
    h("div", { class: "actions" }, del, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { const x = inp.value.trim(); if (!x) return C.toast("Enter a name.");
      if (x !== name && S2.leadSources.includes(x)) return C.toast("That source is already on the list."); C.closeSheet();
      run(() => { if (name) { S2.leadSources = S2.leadSources.map((y) => (y === name ? x : y)); db.clients.forEach((c) => { if (c.leadSource === name) c.leadSource = x; }); audit(db, "settings", "", `Lead source "${name}" renamed "${x}"`); } else { S2.leadSources.push(x); audit(db, "settings", "", `Lead source "${x}" added`); } }); } }, "Save"))]);
}

// ----- Duplicate check on the client and property forms
function dupeWatch(fields, exceptId) {
  const box = h("div", { class: "nf-dupes", "aria-live": "polite" }); let last = [], tm = null;
  const paint = () => { last = dupesFor(db, fields(), exceptId);
    fill(box, ...(last.length ? [callout("warn", "users", el("b", null, last.length === 1 ? "This may already be a client" : `This may match ${last.length} clients`),
      h("ul", { class: "nf-dupe-list" }, ...last.slice(0, 5).map((d) => h("li", {}, h("button", { class: "nf-link", type: "button", onclick: () => { C.closeSheet(); ui.stack = []; go({ type: "clients", id: d.c.id }); } }, "Open " + d.c.name), el("small", null, " · " + d.why.join(", "))))),
      last.length > 5 ? el("small", null, `and ${last.length - 5} more`) : null)] : [])); };
  return { box, kick: () => { clearTimeout(tm); tm = setTimeout(paint, 180); }, list: () => { clearTimeout(tm); paint(); return last; } };
}

// ---------- forms (sheets) and checks ----------
function newClientSheet() {
  const name = h("input", { type: "text", placeholder: "Client name" }), phone = h("input", { type: "tel" }), email = h("input", { type: "email" }), bill = h("input", { type: "text", placeholder: "Billing address" }), lab = h("input", { type: "text", value: "Home" }), street = h("input", { type: "text", placeholder: "Work address" }), city = h("input", { type: "text", value: "Ottawa" }), src = sourceSelect("");
  const dw = dupeWatch(() => ({ name: name.value, phone: phone.value, email: email.value, street: street.value || bill.value })); [name, phone, email, street, bill].forEach((x) => x.addEventListener("input", dw.kick));
  C.openSheet([h("h2", { text: "New client (sandbox)" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Name", name), h("label", {}, "Phone", phone), h("label", {}, "Email", email), h("label", { class: "full" }, "How they heard about us", src), h("label", { class: "full" }, "Billing address (where invoices go)", bill),
    el("div", "section-title full", "First property (where the work is)"), h("label", {}, "Label", lab), h("label", {}, "City", city), h("label", { class: "full" }, "Street", street)), dw.box,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
      if (!name.value.trim() || !street.value.trim()) { C.toast("Enter the name and the work address."); return; }
      const dup = dw.list(); if (dup.length && !(await uiConfirm(`This may already be a client: ${dup.slice(0, 3).map((d) => `${d.c.name} (${d.why.join(", ")})`).join("; ")}${dup.length > 3 ? "…" : ""}.\n\nAdd a new client anyway?`))) return;
      const c = { id: nid("cl"), company: COMPANY, name: name.value.trim(), phone: phone.value.trim(), email: email.value.trim(), billing: { street: bill.value.trim(), city: "", postal: "" }, leadSource: src.value || null };
      db.clients.push(c); db.properties.push({ id: nid("pr"), company: COMPANY, clientId: c.id, label: lab.value.trim() || "Property", street: street.value.trim(), city: city.value.trim(), access: "" });
      audit(db, "client", c.id, `Client ${c.name} added`); save(); C.closeSheet(); go({ type: "clients", id: c.id }); } }, "Add client"))]);
}
function editClient(c) {
  const phone = h("input", { type: "tel", value: c.phone || "" }), email = h("input", { type: "email", value: c.email || "" }), bill = h("input", { type: "text", value: c.billing.street || "" }), src = sourceSelect(c.leadSource || "");
  const dw = dupeWatch(() => ({ phone: phone.value, email: email.value }), c.id); [phone, email].forEach((x) => x.addEventListener("input", dw.kick));
  C.openSheet([h("h2", { text: c.name }), h("div", { class: "fields" }, h("label", {}, "Phone", phone), h("label", {}, "Email", email), h("label", { class: "full" }, "Billing street", bill), h("label", { class: "full" }, "How they heard about us", src)), dw.box,
    c.source ? el("p", "note", "This client came from Jobber. Your edit is kept: if Jobber changes the same field later, the sync shows a conflict instead of overwriting you.") : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => { const dup = dw.list(); if (dup.length && !(await uiConfirm(`${dup[0].c.name} has the ${dup[0].why.join(" and ").replace(/same /g, "")} too. Save anyway?`))) return;
      c.phone = phone.value.trim(); c.email = email.value.trim(); c.billing.street = bill.value.trim(); c.leadSource = src.value || null; audit(db, "client", c.id, `${c.name}: contact details edited here`); save(); C.closeSheet(); draw(); } }, "Save"))]);
}
function addProperty(c) {
  const lab = h("input", { type: "text", placeholder: "e.g. Cottage" }), street = h("input", { type: "text" }), city = h("input", { type: "text" }), acc = h("input", { type: "text", placeholder: "Gate code, pets, parking…" });
  const mine = () => db.properties.find((p) => p.clientId === c.id && street.value.trim() && normStreet(p.street) === normStreet(street.value)), dw = dupeWatch(() => ({ street: street.value }), c.id), own = h("div", { class: "nf-dupes" });
  street.addEventListener("input", () => { dw.kick(); const m = mine(); fill(own, ...(m ? [callout("warn", "home", el("p", null, `${c.name} already has this address: ${m.label}.`))] : [])); });
  C.openSheet([h("h2", { text: "New property for " + c.name }), h("div", { class: "fields" }, h("label", {}, "Label", lab), h("label", {}, "City", city), h("label", { class: "full" }, "Street", street), h("label", { class: "full" }, "Access notes (crews see these)", acc)), own, dw.box,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => { if (!street.value.trim()) return C.toast("Enter the street.");
      const m = mine(), dup = dw.list(); if (m && !(await uiConfirm(`${c.name} already has this address (${m.label}). Add it again?`))) return; if (!m && dup.length && !(await uiConfirm(`This address is already on file for ${dup.map((d) => d.c.name).slice(0, 3).join(", ")}. Add it here too?`))) return;
      db.properties.push({ id: nid("pr"), company: COMPANY, clientId: c.id, label: lab.value.trim() || "Property", street: street.value.trim(), city: city.value.trim(), access: acc.value.trim() }); save(); C.closeSheet(); draw(); } }, "Add"))]);
}
function newRequest(p) {
  const cl = get("clients", p.clientId) || {}, issue = h("textarea", { rows: "3", placeholder: "What the client says is wrong" }), date = h("input", { type: "date" }), win = h("input", { type: "text", value: "1:00–3:00 p.m." }), src = sourceSelect(cl.leadSource || "");
  C.openSheet([h("h2", { text: "New request · " + p.label }), h("div", { class: "fields" }, h("label", { class: "full" }, "Issue", issue), h("label", {}, "Assessment date (optional)", date), h("label", {}, "Arrival window", win), h("label", { class: "full" }, "How they heard about us (this time)", src)),
    el("p", "note", "Photos would attach here. In the sandbox they're placeholders."),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { if (!issue.value.trim()) return C.toast("Describe the issue.");
      const r = { id: nid("rq"), company: COMPANY, clientId: p.clientId, propertyId: p.id, issue: issue.value.trim(), photos: ["Client photo"], assessment: date.value ? { date: date.value, window: win.value, crewId: db.crews[0].id } : null, status: "new", created: [], at: Date.now(), leadSource: src.value || null };
      if (src.value && !cl.leadSource) cl.leadSource = src.value; db.requests.push(r); audit(db, "request", r.id, "Request added"); save(); C.closeSheet(); go({ type: "requests", id: r.id }); } }, "Add request"))]);
}

function editQuoteLines(q) {
  const lines = clone(curVersion(q).lines); const list = h("div", { class: "nf-edit" });
  const paint = () => fill(list, ...lines.map((l, i) => h("div", { class: "nf-edit-row" }, h("input", { type: "text", value: l.name, oninput: (e) => { l.name = e.target.value; } }),
    h("input", { type: "number", value: l.qty ?? "", step: "any", oninput: (e) => { l.qty = e.target.value === "" ? null : Number(e.target.value); l.total = null; } }),
    h("input", { type: "number", value: l.unit ?? "", step: "any", oninput: (e) => { l.unit = e.target.value === "" ? null : Number(e.target.value); l.total = null; } }),
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: l.optional, onchange: (e) => { l.optional = e.target.checked; } }), " Optional"),
    h("button", { class: "linkish", type: "button", onclick: () => { lines.splice(i, 1); paint(); } }, "Remove"))));
  paint();
  const pick = h("select", {}, h("option", { value: "" }, "+ Add from the master list (today's price)"), ...db.catalog.slice().sort((a, b) => a.name.localeCompare(b.name)).map((c) => h("option", { value: c.id }, `${c.name} · ${$m(c.price)}/${c.unit}`)));
  const tpl = h("select", { "aria-label": "Start from a template" }, h("option", { value: "" }, "Start from a template…"), ...db.settings.workTypes.filter((w) => w.items && w.items.length).map((w) => h("option", { value: w.id }, `${w.name} (${w.items.length} item${w.items.length === 1 ? "" : "s"})`)));
  tpl.addEventListener("change", async () => { const w = db.settings.workTypes.find((x) => x.id === tpl.value); tpl.value = ""; if (!w) return; if (lines.length && !(await uiConfirm(`Add the ${w.name} lines to the ${lines.length} already here?`))) return; lines.push(...templateLines(db, w)); paint(); });
  pick.addEventListener("change", () => { const c = db.catalog.find((x) => x.id === pick.value); if (c) { lines.push({ id: nid("l"), itemId: c.id, name: c.name, desc: c.desc || "", qty: 1, unit: c.price, total: null, optional: false }); paint(); } pick.value = ""; });
  C.openSheet([h("h2", { text: `${qLabel(q)} · lines` }), el("p", "note", "Name · Qty · Unit price. A new version is saved each time; earlier versions are kept."), tpl, list, pick,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { C.closeSheet(); run(() => A.reviseQuote(db, q, lines.map((l) => Object.assign(l, { total: lineTotal(l) })))); } }, "Save version"))]);
}
function approveSheet(q) {
  const ver = curVersion(q), sf = signFields({}), dep = h("input", { type: "number", value: "30", min: "0", max: "100" });
  const opts = ver.lines.filter((l) => l.optional).map((l) => ({ l, box: h("input", { type: "checkbox" }) }));
  C.openSheet([h("h2", { text: `Approve ${qLabel(q)} v${ver.v}` }), opts.length ? el("div", "section-title", "Optional items the client accepted") : null, ...opts.map((o) => h("label", { class: "check" }, o.box, ` ${o.l.name} · ${$m(lineTotal(o.l))}`)),
    h("div", { class: "fields" }, h("label", {}, "Deposit %", dep)), el("div", "section-title", "Client signature"), ...sf.nodes, el("p", "note", "Approving freezes this version: lines, accepted options, tax, signature and deposit are stored apart from the drafts."),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => { const sg = await sf.read(); if (!sg) return; C.closeSheet();
      run(() => A.approveQuote(db, q, { signature: sg.name, sigImg: sg.img, acceptedIds: opts.filter((o) => o.box.checked).map((o) => o.l.id), depositPct: dep.value })); } }, "Approve"))]);
}
function convertSheet(q) {
  const lines = q.approved.lines.filter((l) => l.accepted && (lineTotal(l) || 0) !== 0), alloc = {}, titles = { A: "Job A", B: "Job B", C: "Job C" };
  lines.forEach((l) => { alloc[l.id] = "A"; });
  const prev = h("div", { class: "nf-prev" });
  const paint = () => { const keys = ["A", "B", "C"].filter((k) => lines.some((l) => alloc[l.id] === k));
    fill(prev, ...keys.map((k) => { const ls = lines.filter((l) => alloc[l.id] === k); return h("div", { class: "nf-prev-job" }, h("input", { type: "text", value: titles[k], oninput: (e) => { titles[k] = e.target.value; } }),
      ...ls.map((l) => h("div", { class: "nf-prev-l" }, el("span", null, `${l.name} · ${l.qty} × ${$m(l.unit)}`), el("b", null, $m(lineTotal(l))))), h("div", { class: "nf-prev-l tot" }, el("span", null, "Job value (before tax)"), el("b", null, $m(ls.reduce((n, l) => n + lineTotal(l), 0))))); }),
      el("p", "note", `Every approved line goes on exactly one job, so nothing is billed twice. Removed lines (qty 0) and declined options stay on the quote. The deposit (${$m(q.approved.deposit.amount)}) stays with the quote and is applied once, on the first invoice you choose.`)); };
  const rows = lines.map((l) => h("div", { class: "nf-alloc" }, el("span", null, `${l.name} · ${$m(lineTotal(l))}`), h("select", { onchange: (e) => { alloc[l.id] = e.target.value; paint(); } }, ...["A", "B", "C"].map((k) => h("option", { value: k }, "Job " + k)), h("option", { value: "" }, "Not now"))));
  paint();
  C.openSheet([h("h2", { text: `Convert ${qLabel(q)} into jobs` }), el("p", "note", "Pick which job each approved line goes to. Preview below."), ...rows, el("div", "section-title", "Preview"), prev,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { C.closeSheet(); run(() => { const js = A.convertQuote(db, q, alloc, titles); ui.stack.push({ type: "jobs", id: js[0].id }); }); } }, "Create jobs"))]);
}

function coSheet(j) {
  const name = h("input", { type: "text", placeholder: "New work" }), qty = h("input", { type: "number", value: "1", step: "any" }), unit = h("input", { type: "number", step: "any" });
  C.openSheet([h("h2", { text: "Change order · " + j.title }), el("p", "note", j.quoteId ? "The approved quote isn't touched. This change order points to the job and the original quote." : "Points to this job."),
    h("div", { class: "fields" }, h("label", { class: "full" }, "Item", name), h("label", {}, "Qty", qty), h("label", {}, "Unit price", unit)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { if (!name.value.trim() || unit.value === "") return C.toast("Enter the item and price."); C.closeSheet();
      run(() => A.changeOrder(db, j, [{ id: nid("col"), name: name.value.trim(), qty: Number(qty.value), unit: Number(unit.value), total: r2(Number(qty.value) * Number(unit.value)) }])); } }, "Draft change order"))]);
}
function stageSheet(j) {
  const st = db.settings, have = new Set(db.visits.filter((x) => x.jobId === j.id).map((x) => x.stageId));
  const pick = h("select", {}, ...st.stages.map((x) => h("option", { value: x.id }, x.name + (have.has(x.id) ? " (already on this job)" : ""))), h("option", { value: "" }, "Custom stage…"));
  const first = st.stages.find((x) => !have.has(x.id)); if (first) pick.value = first.id;
  const custom = h("input", { type: "text", placeholder: "Custom stage name" }), date = h("input", { type: "date" }), crew = h("select", {}, h("option", { value: "" }, "No crew yet"), ...db.crews.map((c) => h("option", { value: c.id }, c.name)));
  C.openSheet([h("h2", { text: "Add stage · " + j.title }), el("p", "note", "Stages normally come from the line items. Add one here for extra work. Library stages bring their checklist."),
    h("div", { class: "fields" }, h("label", { class: "full" }, "Stage", pick), h("label", { class: "full" }, "Custom name (only for a custom stage)", custom), h("label", {}, "Date (optional)", date), h("label", {}, "Crew", crew)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => {
      const def = pick.value ? st.stages.find((x) => x.id === pick.value) : { id: null, name: custom.value.trim(), checklist: [] }; if (!def.name) return C.toast("Name the custom stage.");
      C.closeSheet(); run(() => A.addStage(db, j, def, { date: date.value || null, crewId: crew.value })); } }, "Add stage"))]);
}
function invoiceSheet(j) {
  const jobs = db.jobs.filter((x) => x.propertyId === j.propertyId && x.status !== "closed"), boxes = jobs.map((x) => ({ x, b: h("input", { type: "checkbox", checked: x.id === j.id }) }));
  const kind = h("select", {}, h("option", { value: "progress" }, "Progress (part of the job)"), h("option", { value: "final" }, "Final (what's left)")), pct = h("input", { type: "number", value: "50", min: "1", max: "100" }), dep = h("input", { type: "checkbox", checked: true });
  C.openSheet([h("h2", { text: "New invoice" }), el("p", "note", "Bills chosen jobs at this property. Linked by job, never by client name."), ...boxes.map(({ x, b }) => h("label", { class: "check" }, b, ` ${jLabel(x)} · ${x.title} · ${$m(A.jobBudget(db, x) - A.jobBilled(db, x))} left`)),
    h("div", { class: "fields" }, h("label", {}, "Kind", kind), h("label", {}, "Progress %", pct)), h("label", { class: "check" }, dep, " Apply the quote's deposit (only what hasn't been applied yet)"),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { C.closeSheet();
      run(() => { const inv = A.createInvoice(db, { jobIds: boxes.filter((o) => o.b.checked).map((o) => o.x.id), kind: kind.value, pct: pct.value, applyDeposit: dep.checked }); ui.stack.push({ type: "invoices", id: inv.id }); }); } }, "Draft invoice"))]);
}
function runChecks() {
  const saved = db; const s = seed(); db = s; const out = [];
  const ok = (name, pass, detail) => out.push({ name, pass: !!pass, detail });
  try {
    const g = s.clients.find((c) => c.name.startsWith("Gina")), props = s.properties.filter((p) => p.clientId === g.id);
    const recs = ["requests", "quotes", "jobs", "invoices"].flatMap((t) => s[t].filter((x) => x.clientId === g.id).map((x) => ({ t, x })));
    const byProp = props.map((p) => ({ p, n: recs.filter((r) => r.x.propertyId === p.id).length }));
    ok("One client with two properties stays separated", props.length === 2 && recs.every((r) => props.some((p) => p.id === r.x.propertyId)) && byProp.every((b) => b.n > 0),
      `${g.name}: ${byProp.map((b) => `${b.p.label} has ${b.n} records`).join(", ")}; every request, quote, job and invoice points to exactly one property.`);
    const q = s.quotes.find((x) => x.clientId === g.id);
    const discharge = q.approved.lines.filter((l) => /discharge/i.test(l.name)).map((l) => `${l.qty} × ${$m(l.unit)}`);
    const alloc = {}; q.approved.lines.forEach((l) => { alloc[l.id] = /discharge/i.test(l.name) ? "A" : "B"; });
    A.recordDeposit(s, q, q.approved.deposit.amount);
    const jobs = A.convertQuote(s, q, alloc, { A: "Discharge line", B: "Membrane" });
    let twice = false; try { A.convertQuote(s, q, alloc, {}); } catch (e) { twice = true; }
    const jobSum = r2(jobs.reduce((n, j) => n + A.jobBudget(s, j), 0));
    const i1 = A.createInvoice(s, { jobIds: [jobs[0].id], kind: "final", applyDeposit: true }), i2 = A.createInvoice(s, { jobIds: [jobs[1].id], kind: "final", applyDeposit: true });
    const applied = r2(i1.depositApplied.concat(i2.depositApplied).reduce((n, d) => n + d.amount, 0));
    ok("One accepted quote feeds two jobs without duplicating scope or deposits", jobs.length === 2 && jobSum === q.approved.subtotal && twice && applied === q.approved.deposit.amount,
      `Jobs ${jobs.map((j) => $m(A.jobBudget(s, j))).join(" + ")} = ${$m(jobSum)} = approved subtotal ${$m(q.approved.subtotal)}. Second conversion refused: ${twice ? "yes" : "NO"}. Deposit ${$m(q.approved.deposit.amount)} applied ${$m(applied)} in total across both invoices.`);
    const vs = stagesOf(s, jobs[1].id), loc = {}; { const warn = A.moveStage(s, vs[0], today(), s.crews[0].id); loc.booked = vs[0].date === today() && !!warn; } vs[0].checklist.forEach((c, i) => A.tick(s, vs[0], i, true));
    try { A.completeStage(s, vs[0]); } catch (e) { loc.refused = /locate/i.test(e.message) && !vs[0].completedAt; }
    A.setLocate(s, jobs[1], { ticket: "OOC-TEST-1", requested: addDays(today(), -5), marked: addDays(today(), -2), utilities: { gas: true, hydro: true, bell: true, water: true, sewer: true } }); A.completeStage(s, vs[0]); loc.done = !!vs[0].completedAt;
    ok("A job with several stages stays open after the first stage", jobs[1].status === "open" && vs.length === 3 && !!vs[0].completedAt, `${vs.length} stages, "${vs[0].name}" completed → job is "${jobs[1].status}".`);
    const names = (j) => stagesOf(s, j.id).map((x) => x.name), exc = s.settings.stages.find((x) => x.id === "st_exc"), before = { a: names(jobs[0]), b: names(jobs[1]) };
    const co = A.changeOrder(s, jobs[1], [{ id: "cot", name: "Exterior drain tile, north wall", qty: 1, unit: 2600, total: 2600 }]); A.approveCO(s, co, "Gina Test");
    const n0 = vs[0].checklist.length; exc.checklist.push("A new check added later"); const kept = vs[0].checklist.length === n0 && n0 === exc.checklist.length - 1; exc.checklist.pop();
    ok("Stages come from the line items, each once, with its checklist from Settings", JSON.stringify(before.a) === '["Sump & discharge"]' && JSON.stringify(before.b) === '["Excavation","Waterproofing","Backfill"]' && JSON.stringify(names(jobs[1])) === '["Excavation","Waterproofing","Drain tile","Backfill"]' && kept && !names(jobs[0]).includes("Window well"),
      `Discharge job: ${before.a.join(", ")}. Membrane job: ${before.b.join(" → ")}. A drain tile change order adds only Drain tile: ${names(jobs[1]).join(" → ")}. Excavation has ${n0} checks; adding one in Settings leaves this job's ${vs[0].checklist.length}. The qty-0 window well line makes no stage.`);
    { const j = jobs[1], b0 = A.jobBudget(s, j), bill0 = A.jobBilled(s, j), st0 = stagesOf(s, j.id).length, due0 = s.invoices.filter((i) => i.jobIds.includes(j.id)).map((i) => A.invBalance(s, i).due).join(",");
      const draft = A.changeOrder(s, j, [{ id: "cox", name: "Extra elbow", qty: 2, unit: 15, total: 30 }]); let draftRefused = false; try { A.mergeCO(s, draft); } catch (e) { draftRefused = true; }
      A.mergeCO(s, co); let twice = false; try { A.mergeCO(s, co); } catch (e) { twice = true; }
      const b1 = A.jobBudget(s, j), bill1 = A.jobBilled(s, j), st1 = stagesOf(s, j.id).length, due1 = s.invoices.filter((i) => i.jobIds.includes(j.id)).map((i) => A.invBalance(s, i).due).join(","), moved = j.lines.filter((l) => l.srcCoId === co.id).length;
      A.unmergeCO(s, co); const b2 = A.jobBudget(s, j); A.mergeCO(s, co);
      ok("Merging an approved change order into the job doesn't change billing", b0 === b1 && b1 === b2 && bill0 === bill1 && due0 === due1 && st0 === st1 && moved === co.lines.length && twice && draftRefused,
        `Contract ${$m(b0)} before, ${$m(b1)} after merging, ${$m(b2)} after undo. Invoiced ${$m(bill0)} → ${$m(bill1)}; balances due unchanged; stages ${st0} → ${st1}. ${moved} line moved, tagged with the change order. Second merge refused: ${twice ? "yes" : "NO"}. Unapproved change order refused: ${draftRefused ? "yes" : "NO"}.`); }
    { const memb = s.catalog.find((c) => c.name === "Exterior waterproofing membrane"), lines = [{ id: "t1", name: "Exterior waterproofing membrane, west wall", qty: 30, unit: 195 }, { id: "t2", itemId: "cat4", name: "Crack fix (renamed)", qty: 2, unit: 450 }, { id: "t3", name: "Window well & cover", qty: 0, unit: 490 }, { id: "t4", name: "Something custom", qty: 1, unit: 100 }];
      const e = materialsFor(s, lines), q = (id) => (e.rows.find((r) => r.mat.id === id) || {}).qty;
      const before = q("m_memb"); memb.materials.find((m) => m.matId === "m_memb").qty = 0.2; const after = q2 => (materialsFor(s, lines).rows.find((r) => r.mat.id === "m_memb") || {}).qty; const changed = after();
      memb.materials.find((m) => m.matId === "m_memb").qty = 0.14;
      ok("Line items bring their materials from the master list", before === 4.2 && q("m_dimp") === 2.4 && q("m_epox") === 2 && q("m_port") === 1 && !q("m_well") && e.missing.join() === "Something custom" && changed === 6,
        `30 ft of membrane at 0.14 roll/ft → ${before} rolls (order ${Math.ceil(before)}), dimple board ${q("m_dimp")}; 2 crack injections (matched by the item they came from, even renamed) → ${q("m_epox")} kits, ${q("m_port")} bag of ports. The qty-0 window well adds nothing. "Something custom" isn't in the list and is flagged. Changing membrane to 0.2/ft → ${changed} rolls.`); }
    s.jobber.payload.productsOrServices[0].defaultUnitPrice = 62; s.jobber.payload.productsOrServices[1].defaultUnitPrice = 18; s.catalog[0].price = 62; s.catalog[1].price = 18; syncApply(s, syncPlan(s));
    const after = (ls) => ls.filter((l) => /discharge/i.test(l.name)).map((l) => `${l.qty} × ${$m(l.unit)}`);
    const qa = after(q.approved.lines), ja = after(jobs[0].lines);
    ok("Gina's discharge lines stay 15 × $55 and 19 × $15 after catalog prices change", JSON.stringify(qa) === JSON.stringify(["15 × $55.00", "19 × $15.00"]) && JSON.stringify(ja) === JSON.stringify(qa),
      `Before: ${discharge.join(", ")}. Catalog now $62 and $18. Quote: ${qa.join(", ")}. Job: ${ja.join(", ")}.`);
    const zero = q.approved.lines.find((l) => l.qty === 0), inJob = jobs.some((j) => j.lines.some((l) => l.srcLineId === (zero && zero.id)));
    const hist = s.jobs.find((j) => j.source && j.lines.some((l) => l.total === 450)), blank = hist && hist.lines.find((l) => l.total === 450);
    ok("A removed line with quantity 0 stays at 0 (and blanks stay blank)", zero && zero.qty === 0 && lineTotal(zero) === 0 && !inJob && blank && blank.qty === null && blank.unit === null,
      `"${zero && zero.name}": qty ${zero && zero.qty}, total ${$m(zero && lineTotal(zero))}, not copied onto a job. Historical "${blank && blank.name}" from Jobber: qty ${blank && blank.qty}, unit ${blank && blank.unit} (not guessed), total ${$m(blank && blank.total)}.`);
    const count = () => ["clients", "properties", "requests", "quotes", "jobs", "visits", "invoices", "payments"].map((t) => s[t].length).join(",");
    const c0 = count(), r1 = syncApply(s, syncPlan(s)), r2x = syncApply(s, syncPlan(s));
    ok("Running the same import twice creates no duplicates", r1.insert === 0 && r2x.insert === 0 && r2x.update === 0 && count() === c0, `Record counts ${c0} before and after; runs: ${r1.insert} new / ${r2x.insert} new, ${r2x.update} updates.`);
    { const t = today(), all = { gas: true, hydro: true, bell: true, water: true, sewer: true }, fj = (L) => ({ id: "fake", status: "open", locate: L });
      const st = {
        expired: locateState(s, fj({ ticket: "T1", requested: addDays(t, -75), marked: addDays(t, -70), utilities: all }), t),
        ticketDate: locateState(s, fj({ ticket: "T2", requested: addDays(t, -10), marked: addDays(t, -3), expires: addDays(t, 5), utilities: all }), t),
        valid: locateState(s, fj({ ticket: "T3", requested: addDays(t, -10), marked: addDays(t, -3), utilities: all }), t),
        farOut: locateState(s, fj({ ticket: "T3", requested: addDays(t, -10), marked: addDays(t, -3), utilities: all }), addDays(t, 70)),
        partial: locateState(s, fj({ ticket: "T4", requested: addDays(t, -2), marked: addDays(t, -1), utilities: { gas: true, hydro: false, bell: true, water: true, sewer: true } }), t) };
      ok("Digging needs a locate that's valid on the day", loc.refused && loc.done && st.expired === "expired" && st.ticketDate === "expiring" && st.valid === "valid" && st.farOut === "expired" && st.partial === "requested" && loc.booked,
        `Excavation with no ticket: completing refused (${loc.refused ? "yes" : "NO"}); booking it was still allowed (${loc.booked ? "yes" : "NO"}). With ticket OOC-TEST-1 marked 2 days ago it completed (${loc.done ? "yes" : "NO"}). Marked 70 days ago: ${st.expired}. The ticket's own expiry in 5 days: ${st.ticketDate}. Marked 3 days ago: ${st.valid} today, ${st.farOut} for a dig 70 days out. Hydro not marked yet: ${st.partial}.`); }
    { const nj = s.jobs.find((j) => j.clientId === "cl_north"), n0 = s.warranties.length; A.completeJob(s, nj); const w = s.warranties.find((x) => x.jobId === nj.id);
      let twice = false; try { A.completeJob(s, nj); } catch (e) { twice = true; }
      const names = w ? w.items.map((it) => `${it.name}: ${wtyText(it)}${it.transferable ? " (transferable)" : ""}`) : [];
      const dig = A.newJob(s, { clientId: nj.clientId, propertyId: nj.propertyId, title: "Dig only", lines: [{ id: "dg", name: "Excavation & backfill", qty: 1, unit: 2400, total: 2400 }] }); A.completeJob(s, dig);
      A.transferWarranty(s, w, "New Owner (sample)", today()); const pier = w.items.find((it) => it.name === "Push pier"), crack = w.items.find((it) => /crack/i.test(it.name));
      const r = A.claimWarranty(s, w, "Damp spot by the north corner");
      ok("Completing a job starts its warranty; transfers and claims follow the terms", w && s.warranties.length === n0 + 1 && twice && names.length === 2 && !names.some((x) => /Excavation/.test(x)) && w.holder === "New Owner (sample)" && itemActive(pier, today()) && crack.endedAt === today() && r.warrantyId === w.id && r.propertyId === nj.propertyId && w.claims.length === 1 && !s.warranties.some((x) => x.jobId === dig.id),
        `${w ? w.number : "none"} covers ${names.join("; ")}. Excavation carries no warranty, and a dig-only job got none. Completing twice refused: ${twice ? "yes" : "NO"}. After the transfer to ${w && w.holder}: push piers still covered, crack repair ended ${crack && crack.endedAt} (not transferable). The claim opened a request at the same property, linked to the warranty.`); }
    { const d = (f) => dupesFor(s, f).map((x) => `${x.c.name} (${x.why.join(", ")})`);
      const a = d({ phone: "(613) 555-0199" }), b = d({ street: "75 riverside drive" }), c = d({ name: "northside property MGMT (sample)" }), e = d({ email: "OFFICE@northside.example" }), none = d({ name: "Brand New Person", phone: "343-555-0100", street: "1 Nowhere Lane" });
      ok("A new client that matches an existing one is flagged", [a, b, c, e].every((x) => x.length === 1 && x[0].startsWith("Northside")) && !none.length,
        `Phone typed as (613) 555-0199 → ${a.join("; ")}. "75 riverside drive" → ${b.join("; ")}. Name in other case → ${c[0]}. Email in capitals → ${e[0]}. A new person at a new address → ${none.length ? none.join("; ") : "no match"}.`); }
    { const wt = s.settings.workTypes.find((x) => x.id === "wt_wp"), ls = templateLines(s, wt), cat = s.catalog.find((c) => c.id === "cat6"), was = cat.price;
      cat.price = 205; const ls2 = templateLines(s, wt); cat.price = was; const plan = stagePlan(s.settings, ls).map((x) => x.def.name), mats = materialsFor(s, ls).rows.map((r) => `${r.qty} ${r.mat.unit} ${r.mat.name.toLowerCase()}`);
      ok("A quote template brings its line items, stages and materials", ls.length === 1 && ls[0].qty === 30 && ls[0].unit === 195 && ls[0].total === 5850 && ls2[0].unit === 205 && JSON.stringify(plan) === '["Excavation","Waterproofing","Backfill"]' && mats.length === 3,
        `"${wt.name}" template → ${ls.map((l) => `${l.name} ${l.qty} × ${$m(l.unit)}`).join(", ")}. Stages: ${plan.join(" → ")}. Materials: ${mats.join(", ")}. Template lines use today's price (${$m(ls2[0].unit)} after a price change) and become plain quote lines, so a sent quote never moves.`); }
    { const inv = s.invoices.find((i) => i.clientId === "cl_north" && i.issuedAt); inv.issuedAt = Date.now() - 864e5 * 75;
      const key = "overdue:" + inv.id, f1 = followUps(s), item = f1.find((x) => x.key === key), ask = f1.some((x) => x.kind === "assess" && x.id === "rq_gina2");
      A.snooze(s, key, 3); const hid = fuHidden(s, key); s.followups[key].snooze = null; A.contacted(s, item, "Called"); const logged = s.followups[key].log.length === 1 && fuHidden(s, key);
      A.recordPayment(s, inv, A.invBalance(s, inv).due); const gone = !followUps(s).some((x) => x.key === key);
      ok("Follow-ups: overdue aging, snooze, logged calls, and paid invoices drop off", item && item.bucket === "31–60" && ask && hid && logged && gone && !!item.msg,
        `Invoice issued 75 days ago on 30-day terms → ${item && item.age} days overdue, in the ${item && item.bucket} column. Gina's request with no assessment is listed: ${ask ? "yes" : "NO"}. Snoozed → hidden: ${hid ? "yes" : "NO"}. "Called" logged and off the list for 3 days: ${logged ? "yes" : "NO"}. Paid in full → gone: ${gone ? "yes" : "NO"}. Message text is only shown to copy.`); }
    { const IMG = "data:image/png;base64,iVBORw0KGgo=", r = s.requests.find((x) => x.id === "rq_gina2"), q = A.requestToQuote(s, r);
      A.reviseQuote(s, q, [{ id: "sg1", name: "Crack injection", qty: 1, unit: 450, total: 450 }]); A.sendQuote(s, q); A.approveQuote(s, q, { signature: "Gina Test", acceptedIds: [], depositPct: 0, sigImg: IMG });
      const j = s.jobs.find((x) => x.clientId === "cl_north"), co = A.changeOrder(s, j, [{ id: "sg2", name: "Extra port", qty: 1, unit: 20, total: 20 }]); A.approveCO(s, co, "Marc Sample", IMG); A.signOff(s, j, "Marc Sample", IMG);
      let edit = false; try { q.approved.signature = null; } catch (e) { edit = true; }
      ok("Signatures are kept with the approval, the change order and the sign-off", q.approved.signature.img === IMG && q.approved.signature.name === "Gina Test" && co.sigImg === IMG && j.signoff.img === IMG && j.signoff.name === "Marc Sample" && Object.isFrozen(q.approved) && q.approved.signature !== null,
        `Quote approval: ${q.approved.signature.name} + drawn signature, inside the frozen approved copy (can't be replaced: ${q.approved.signature ? "yes" : "NO"}). Change order #${co.number}: ${co.signature} + signature. Job sign-off: ${j.signoff.name} + signature.`); }
  } catch (e) { ok("Checks crashed", false, e.message); }
  db = saved; return out;
}

// ---------- styles ----------

/* ================= Workflow (beta) · LIVE data — step 1: clients and properties =================
   Real shared records in Firestore, admins only while in beta. Built from the Job List after a review.
   wfClients    { name, phone, email, billing{ street, city, postal }, leadSource, jobNumbers[], source: joblist|manual, mergedInto?, createdAt, updatedAt, createdBy, updatedBy }
   wfProperties { clientId, label, street, city, postal, access, jobNumbers[], source, createdAt, updatedAt, createdBy, updatedBy }
   Nothing in the Job List, Jobs / POs or the schedule is changed: links are kept on these records by job number. */
let L = null, IXL = null;
const LTABS = [["lclients", "Clients", "users"], ["lpipe", "Pipeline", "columns"], ["lfollow", "Follow-ups", "bell"], ["ljobs", "Jobs", "brief"], ["lweek", "Schedule", "calendar"], ["lcrew", "Crew phone view", "phone"], ["lwarr", "Warranties", "shield"], ["lbuild", "Build from Job List", "refresh"], ["lsettings", "Settings", "gear"]];
function liveStart() {
  if (L && L.uid === C.uid && L.gen === C.unsubs) return; L = { uid: C.uid, gen: C.unsubs, clients: [], props: [], cOk: false, pOk: false, err: "", settings: null, sOk: false, extras: new Map(), xOk: false, serr: "", jobs: new Map(), stages: [], jOk: false, stOk: false, jerr: "", signoffs: new Map(), warr: new Map(), sgOk: false, wOk: false, sgErr: "", quotes: [], invs: [], pays: [], cos: [], fu: new Map(), ctr: null, bOk: {}, bErr: "" }; IXL = null;
  const fb = C.fb, redraw = () => { IXL = null; if (root && root.isConnected && ui.mode === "live") draw(); }; L.redraw = redraw; APH.clear();
  const fail = (e) => { L.err = String(e && e.code || e).includes("permission") ? "Firebase refused it: publish the latest rules file (stockroom-rules v76), then reload." : String(e && e.message || e); redraw(); };
  // Own listeners (not the app's listen()): a refusal here must not restart the app's other feeds. Stopped with them on sign-out.
  C.unsubs.push(fb.onSnapshot(fb.collection(C.db, "wfClients"), (s) => { L.clients = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); L.cOk = true; redraw(); }, fail));
  C.unsubs.push(fb.onSnapshot(fb.collection(C.db, "wfProperties"), (s) => { L.props = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); L.pOk = true; redraw(); }, fail));
  // Settings (step 2) fail on their own: clients keep working if only the older rules are published.
  const sfail = (e) => { L.serr = settingsErr(e); redraw(); };
  C.unsubs.push(fb.onSnapshot(fb.doc(C.db, "wfSettings", "main"), (d) => { L.settings = d.exists() ? upgradeSettings(Object.assign({ stages: [], workTypes: [] }, d.data())) : null; L.sOk = true; redraw(); }, sfail));
  // Jobs and stages (step 3) fail on their own too.
  const jfail = (e) => { L.jerr = String(e && e.code || e).includes("permission") ? "Firebase refused it: publish the latest rules file (stockroom-rules v78), then reload." : String(e && e.message || e); redraw(); };
  C.unsubs.push(fb.onSnapshot(fb.collection(C.db, "wfJobs"), (s) => { L.jobs = new Map(s.docs.map((d) => [d.id, d.data()])); L.jOk = true; redraw(); asgSyncSoon(); }, jfail));
  C.unsubs.push(fb.onSnapshot(fb.collection(C.db, "wfStages"), (s) => { L.stages = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); L.stOk = true; redraw(); asgSyncSoon(); }, jfail));
  // Sign-offs and warranties (step 4) fail on their own too.
  const wfail = (e) => { L.sgErr = String(e && e.code || e).includes("permission") ? "Firebase refused it: publish the latest rules file (stockroom-rules v79), then reload." : String(e && e.message || e); redraw(); };
  C.unsubs.push(fb.onSnapshot(fb.collection(C.db, "wfSignoffs"), (s) => { L.signoffs = new Map(s.docs.map((d) => [d.id, Object.assign({ id: d.id }, d.data())])); L.sgOk = true; redraw(); }, wfail));
  C.unsubs.push(fb.onSnapshot(fb.collection(C.db, "wfWarranties"), (s) => { L.warr = new Map(s.docs.map((d) => [d.id, Object.assign({ id: d.id }, d.data())])); L.wOk = true; redraw(); }, wfail));
  // Quotes, invoices, payments (step 5) fail on their own too.
  const bfail = (e) => { L.bErr = String(e && e.code || e).includes("permission") ? "Firebase refused it: publish the latest rules file (stockroom-rules v80), then reload." : String(e && e.message || e); redraw(); };
  const arr = (k) => (s) => { L[k] = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); L.bOk[k] = true; redraw(); };
  ["quotes:wfQuotes", "invs:wfInvoices", "pays:wfPayments", "cos:wfChangeOrders"].forEach((x) => { const [k, c] = x.split(":"); C.unsubs.push(fb.onSnapshot(fb.collection(C.db, c), arr(k), bfail)); });
  C.unsubs.push(fb.onSnapshot(fb.collection(C.db, "wfFollowups"), (s) => { L.fu = new Map(s.docs.map((d) => [d.id, d.data()])); L.bOk.fu = true; redraw(); }, bfail));
  C.unsubs.push(fb.onSnapshot(fb.doc(C.db, "wfCounters", "main"), (d) => { L.ctr = d.exists() ? d.data() : null; L.bOk.ctr = true; redraw(); }, bfail));
  // Assignments (v104) fail on their own too.
  C.unsubs.push(fb.onSnapshot(fb.collection(C.db, "wfAssignments"), (s) => { L.asg = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); L.aOk = true; redraw(); asgSyncSoon(); }, (e) => { L.aErr = aErr(e); L.aOk = true; redraw(); }));
  // Project files (v102) fail on their own too.
  C.unsubs.push(fb.onSnapshot(fb.collection(C.db, "wfFiles"), (s) => { L.files = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); L.fOk = true; redraw(); asgSyncSoon(); }, (e) => { L.fErr = fErr(e); L.fOk = true; redraw(); }));
  // Locate sheets (v96) fail on their own too.
  C.unsubs.push(fb.onSnapshot(fb.collection(C.db, "wfLocateDocs"), (s) => { L.ldocs = s.docs.map((d) => Object.assign({ id: d.id }, d.data())); L.ldOk = true; redraw(); asgSyncSoon(); }, (e) => { L.ldErr = ldErr(e); L.ldOk = true; redraw(); }));
  C.unsubs.push(fb.onSnapshot(fb.collection(C.db, "wfItems"), (s) => { L.extras = new Map(s.docs.map((d) => [d.id, d.data()])); L.xOk = true; redraw(); }, sfail));
}
// Same Jobber CSV import as Admin Tools › Job List (it updates the Job List; linking to clients is the next step here).
const impBtn = (kind) => C.importJobs ? btn("Import from Jobber (CSV)", () => C.importJobs(), kind || "secondary", { icon: "file" }) : null;
const liveJobs = () => (C.jobBook ? C.jobBook() : []) || [];
const lix = () => IXL || (IXL = (() => { const props = new Map(), job = new Map(), linked = new Map();
  L.props.forEach((p) => { if (!props.has(p.clientId)) props.set(p.clientId, []); props.get(p.clientId).push(p); });
  liveJobs().forEach((j) => job.set(String(j.jobNumber), j));
  L.clients.forEach((c) => (c.jobNumbers || []).forEach((n) => { if (!c.mergedInto) linked.set(String(n), c.id); }));
  return { props, job, linked, clients: L.clients.filter((c) => !c.mergedInto) }; })());
const lget = (id) => L.clients.find((c) => c.id === id);
const lstore = () => { const ok = new Set(lix().clients.map((c) => c.id)); return { clients: lix().clients, properties: L.props.filter((p) => ok.has(p.clientId)) }; };
const union = (a, b) => [...new Set((a || []).map(String).concat((b || []).map(String)))];
const lsources = () => [...new Set(((L.settings && L.settings.leadSources) || LEADS).concat(liveJobs().map((j) => String(j.leadSource || "").trim()), L.clients.map((c) => c.leadSource || "")).filter(Boolean))];
const lsourceSelect = (val) => h("select", {}, h("option", { value: "" }, "Not recorded"), ...lsources().map((x) => h("option", { value: x, selected: x === val }, x)));
const stamp = (o, isNew) => Object.assign(o, { updatedAt: Date.now(), updatedBy: whoAmI() }, isNew ? { createdAt: Date.now(), createdBy: whoAmI() } : {});
const lcity = (addr) => { const p = String(addr || "").split(",").map((x) => x.trim()).filter(Boolean); return p.length >= 2 ? p[1] : ""; };
const fmtPhone = (p) => { const d = digits(p).replace(/^1(?=\d{10}$)/, ""); return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : String(p || "").trim(); };
const linkable = (j) => j.jobNumber && (normName(j.customer) || digits(j.clientPhone).length >= 7 || String(j.clientEmail || "").trim());
const lpostal = (addr) => (String(addr || "").toUpperCase().match(/[A-Z]\d[A-Z] ?\d[A-Z]\d/) || [""])[0];

// ---- Build from the Job List: group jobs into clients and properties. decisions{ key: true|false } override the defaults on flagged cases.
function planBuild(jobs, clients, props, decisions) {
  const D = decisions || {}, linked = new Set(clients.flatMap((c) => (c.jobNumbers || []).map(String)));
  const recs = jobs.filter((j) => j.jobNumber && !linked.has(String(j.jobNumber))).map((j) => ({ n: String(j.jobNumber), name: String(j.customer || "").trim(), nm: normName(j.customer), ph: digits(j.clientPhone), em: String(j.clientEmail || "").trim().toLowerCase(),
    phone: fmtPhone(j.clientPhone), street: String(j.street || String(j.address || "").split(",")[0] || "").trim(), city: lcity(j.address), postal: lpostal(j.address), label: String(j.propertyName || "").trim(), bill: String(j.billingAddress || "").trim(),
    lead: String(j.leadSource || "").trim(), date: j.createdDate || j.startDate || "" }));
  const noName = recs.filter((r) => !r.nm && r.ph.length < 7 && !r.em), use = recs.filter((r) => !noName.includes(r));
  // 1. Same phone or email → same client (union-find).
  const par = use.map((_, i) => i), find = (i) => (par[i] === i ? i : (par[i] = find(par[i]))), uni = (a, b) => { par[find(a)] = find(b); };
  const seen = new Map(); use.forEach((r, i) => [r.ph.length >= 7 ? "p" + r.ph : null, r.em ? "e" + r.em : null].filter(Boolean).forEach((k) => { if (seen.has(k)) uni(i, seen.get(k)); else seen.set(k, i); }));
  let groups = [...use.reduce((m, r, i) => { const k = find(i); if (!m.has(k)) m.set(k, []); m.get(k).push(r); return m; }, new Map()).values()];
  const flags = [], fkey = (kind, g) => kind + ":" + g.map((r) => r.n).sort()[0];
  const names = (g) => [...new Set(g.map((r) => r.name).filter(Boolean))], contact = (g) => ({ ph: new Set(g.map((r) => r.ph).filter((x) => x.length >= 7)), em: new Set(g.map((r) => r.em).filter(Boolean)) });
  // 2. One phone or email shared by different names (couples, property managers, a typo): together unless you split it.
  groups = groups.flatMap((g) => { const ns = new Set(g.map((r) => r.nm).filter(Boolean)); if (ns.size < 2) return [g]; const k = fkey("shared", g), split = D[k] === false;
    flags.push({ key: k, kind: "shared", together: !split, text: `${names(g).join(" · ")} share a phone number or email`, detail: `${g.length} jobs` });
    return split ? [...g.reduce((m, r) => { const x = r.nm || "?"; if (!m.has(x)) m.set(x, []); m.get(x).push(r); return m; }, new Map()).values()] : [g]; });
  // 3. Same name: joined when nothing disagrees (one side has no phone or email); otherwise flagged and kept apart unless you join them.
  const byName = new Map(); groups.forEach((g) => { const ns = [...new Set(g.map((r) => r.nm).filter(Boolean))]; if (ns.length === 1) { if (!byName.has(ns[0])) byName.set(ns[0], []); byName.get(ns[0]).push(g); } });
  byName.forEach((gs) => { if (gs.length < 2) return; let base = gs[0];
    gs.slice(1).forEach((g) => { const a = contact(base), b = contact(g), quiet = (!a.ph.size && !a.em.size) || (!b.ph.size && !b.em.size), k = fkey("name", base) + "+" + g.map((r) => r.n).sort()[0];
      const join = quiet ? D[k] !== false : D[k] === true;
      if (!quiet || D[k] === false) flags.push({ key: k, kind: "name", together: join, text: `Two clients named ${g[0].name}`, detail: `different ${[[...a.ph].join() !== [...b.ph].join() ? "phone" : "", [...a.em].join() !== [...b.em].join() ? "email" : ""].filter(Boolean).join(" and ") || "details"}` });
      if (join) { base.push(...g); g.length = 0; } }); });
  groups = groups.filter((g) => g.length);
  // 4. Match each group to a client already built: same phone or email → add to it. Same name only → flagged, kept new unless you say so.
  const live = clients.filter((c) => !c.mergedInto), out = { create: [], attach: [], flags, noName: noName.map((r) => r.n), jobs: use.length };
  groups.forEach((g) => { const ct = contact(g), nm = g.find((r) => r.nm);
    let to = live.find((c) => (ct.ph.size && ct.ph.has(digits(c.phone))) || (ct.em.size && ct.em.has(String(c.email || "").toLowerCase())));
    if (!to && nm) { const same = live.find((c) => normName(c.name) === nm.nm); if (same) { const k = "existing:" + same.id + "+" + g.map((r) => r.n).sort()[0], quiet = !digits(same.phone) && !same.email || (!ct.ph.size && !ct.em.size);
      const join = quiet ? D[k] !== false : D[k] === true; flags.push({ key: k, kind: "existing", together: join, text: `${nm.name} is already a client`, detail: join ? "jobs will be added to that client" : "different phone or email, so a new client" }); if (join) to = same; } }
    const sorted = g.slice().sort((a, b) => String(b.date).localeCompare(String(a.date))), first = (f) => (sorted.find((r) => r[f]) || {})[f] || "";
    const pmap = new Map(); g.forEach((r) => { const k = normStreet(r.street) || "(no address)"; if (!pmap.has(k)) pmap.set(k, []); pmap.get(k).push(r); });
    const plist = [...pmap.values()].map((rs) => { const s = rs.slice().sort((a, b) => String(b.date).localeCompare(String(a.date))); const f = (x) => (s.find((r) => r[x]) || {})[x] || "";
      return { key: normStreet(f("street")), fields: { label: f("label"), street: f("street"), city: f("city"), postal: f("postal"), access: "" }, jobNumbers: rs.map((r) => r.n) }; });
    if (to) { const have = props.filter((p) => p.clientId === to.id);
      out.attach.push({ clientId: to.id, name: to.name, jobNumbers: g.map((r) => r.n), props: plist.map((p) => ({ ...p, propId: (have.find((x) => normStreet(x.street) === p.key && p.key) || {}).id || null })) }); return; }
    const bill = first("bill"); out.create.push({ fields: { name: (first("name") || "(no name)").slice(0, 160), phone: first("phone"), email: first("em"), billing: { street: (bill.split(",")[0] || "").trim(), city: lcity(bill), postal: lpostal(bill) }, leadSource: first("lead") }, jobNumbers: g.map((r) => r.n), props: plist }); });
  const per = new Map(); out.attach.forEach((a) => { const x = per.get(a.clientId); if (!x) return per.set(a.clientId, a);
    x.jobNumbers = union(x.jobNumbers, a.jobNumbers); a.props.forEach((p) => { const y = x.props.find((q) => (q.propId && q.propId === p.propId) || (p.key && q.key === p.key)); if (y) y.jobNumbers = union(y.jobNumbers, p.jobNumbers); else x.props.push(p); }); });
  out.attach = [...per.values()];
  return out;
}
async function writeBuild(plan, prog) {
  const fb = C.fb, ops = [], col = (n) => fb.collection(C.db, n);
  plan.create.forEach((c) => { const cr = fb.doc(col("wfClients")); ops.push(["set", cr, stamp({ ...c.fields, jobNumbers: c.jobNumbers, source: "joblist" }, true)]);
    c.props.forEach((p) => ops.push(["set", fb.doc(col("wfProperties")), stamp({ clientId: cr.id, ...p.fields, jobNumbers: p.jobNumbers, source: "joblist" }, true)])); });
  plan.attach.forEach((a) => { ops.push(["update", fb.doc(C.db, "wfClients", a.clientId), stamp({ jobNumbers: union((lget(a.clientId) || {}).jobNumbers, a.jobNumbers) })]);
    a.props.forEach((p) => ops.push(p.propId ? ["update", fb.doc(C.db, "wfProperties", p.propId), stamp({ jobNumbers: union((L.props.find((x) => x.id === p.propId) || {}).jobNumbers, p.jobNumbers) })] : ["set", fb.doc(col("wfProperties")), stamp({ clientId: a.clientId, ...p.fields, jobNumbers: p.jobNumbers, source: "joblist" }, true)])); });
  for (let i = 0; i < ops.length; i += 400) { const b = fb.writeBatch(C.db); ops.slice(i, i + 400).forEach(([k, r, d]) => (k === "set" ? b.set(r, d) : b.update(r, d))); await b.commit(); if (prog) prog(Math.min(ops.length, i + 400), ops.length); }
  return ops.length;
}

// ---- Screens
// Step 5 screens need every feed they add up from; returns what to show instead while they load or fail.
function bReady() {
  if (L.bErr) return callout("danger", "lock", el("b", null, "Can't read quotes and invoices"), el("p", null, L.bErr));
  if (L.jerr) return callout("danger", "lock", el("p", null, L.jerr));
  if (!["quotes", "invs", "pays", "cos", "fu", "ctr"].every((k) => L.bOk[k]) || !L.jOk || !L.stOk || !L.sOk || !L.wOk) return empty("refresh", "Loading…", "");
  return null;
}
function drawLive(body) {
  liveStart();
  if (L.err) return body.append(callout("danger", "lock", el("b", null, "Can't read the live records"), el("p", null, L.err)));
  if (!L.cOk || !L.pOk) return body.append(empty("refresh", "Loading clients…", ""));
  const top = ui.stack[ui.stack.length - 1];
  if (top) { const base = LTABS.find((x) => x[0] === (ui.ltab || "lclients")) || LTABS[0], lab = (r) => r.type === "ljob" ? "Job " + ((jbById(r.id) || {}).jobNumber || "") : r.type === "lstage" ? ((L.stages.find((x) => x.id === r.id) || {}).name || "Stage") : r.type === "lwarr" ? "Warranty " + ((L.warr.get(r.id) || {}).number || "") : r.type === "lquote" ? "Quote #" + ((qById(r.id) || {}).number || "") : r.type === "linv" ? iL(invById(r.id) || {}) : (lget(r.id) || {}).name || "…";
    body.append(h("nav", { class: "nf-crumbs" }, h("button", { type: "button", onclick: () => { ui.stack = []; draw(); } }, base[1]), ...ui.stack.flatMap((r, i) => [ico("chev", "nf-sep"), i === ui.stack.length - 1 ? el("span", "cur", lab(r)) : h("button", { type: "button", onclick: () => { ui.stack = ui.stack.slice(0, i + 1); draw(); } }, lab(r))])));
    if (top.type === "lquote" || top.type === "linv") { const e = bReady(); if (e) return body.append(e); const x = top.type === "lquote" ? qById(top.id) : invById(top.id); return !x ? body.append(empty("info", "Not found", "")) : top.type === "lquote" ? liveQuotePage(body, x) : liveInvoicePage(body, x); }
    if (top.type === "lwarr") { if (L.sgErr) return body.append(callout("danger", "lock", el("p", null, L.sgErr))); if (!L.wOk || !L.sgOk) return body.append(empty("refresh", "Loading…", "")); const w = L.warr.get(top.id); return w ? liveWarrantyPage(body, w) : body.append(empty("info", "Not found", "That warranty isn't here.")); }
    if (top.type === "lstage") { if (L.jerr) return body.append(callout("danger", "lock", el("p", null, L.jerr))); if (!L.stOk || !L.jOk) return body.append(empty("refresh", "Loading…", "")); const sx = L.stages.find((x) => x.id === top.id && x.status !== "cancelled"); return sx ? liveStagePage(body, sx) : body.append(empty("info", "Not found", "That stage was removed.")); }
    if (top.type === "ljob") { const j = jbById(top.id); if (!j) return body.append(empty("info", "Not found", "That job isn't in the Job List any more.")); if (L.jerr) return body.append(callout("danger", "lock", el("p", null, L.jerr))); if (!L.jOk || !L.stOk || !L.sOk) return body.append(empty("refresh", "Loading…", ""));
      if (!L.settings) return body.append(empty("gear", "Set up the settings first", "")); return liveJobPage(body, j); }
    const c = lget(top.id); if (!c) return body.append(empty("info", "Not found", "That client isn't here any more.")); if (c.mergedInto) return body.append(callout("info", "swap", h("p", {}, "This client was merged into ", h("button", { class: "nf-link", type: "button", onclick: () => { ui.stack = [{ type: "lclient", id: c.mergedInto }]; draw(); } }, (lget(c.mergedInto) || {}).name || "another client"), ".")));
    return liveClientPage(body, c); }
  if ((ui.ltab || "lclients") === "lbuild") return liveBuildTab(body);
  if (ui.ltab === "lsettings") return liveSettingsTab(body);
  if (ui.ltab === "ljobs") return liveJobsTab(body);
  if (ui.ltab === "lweek") return liveScheduleTab(body);
  if (ui.ltab === "lcrew") return liveCrewTab(body);
  if (ui.ltab === "lwarr") return liveWarrTab(body);
  if (ui.ltab === "lpipe" || ui.ltab === "lfollow") { const e = bReady(); if (e) return body.append(e); return ui.ltab === "lpipe" ? livePipeTab(body) : liveFollowTab(body); }
  return liveClientsTab(body);
}
function liveEditClient(c) {
  const B = c.billing || {}, name = h("input", { type: "text", value: c.name || "" }), phone = h("input", { type: "tel", value: c.phone || "" }), email = h("input", { type: "email", value: c.email || "" }), bs = h("input", { type: "text", value: B.street || "" }), bc = h("input", { type: "text", value: B.city || "" }), bp = h("input", { type: "text", value: B.postal || "" }), src = lsourceSelect(c.leadSource || "");
  const dw = liveDupes(() => ({ name: name.value, phone: phone.value, email: email.value }), c.id); [name, phone, email].forEach((x) => x.addEventListener("input", dw.kick));
  C.openSheet([h("h2", { text: "Edit client" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Name", name), h("label", {}, "Phone", phone), h("label", {}, "Email", email), h("label", { class: "full" }, "Billing street", bs), h("label", {}, "Billing city", bc), h("label", {}, "Postal code", bp), h("label", { class: "full" }, "Lead source", src)), dw.box,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => { if (!name.value.trim()) return C.toast("Enter the name.");
      const d = dw.list(); if (d.length && !(await uiConfirm(`${d[0].c.name} has the ${d[0].why.join(" and ").replace(/same /g, "")} too. Save anyway? (Use Merge into… if they're the same client.)`))) return;
      ev.currentTarget.disabled = true; try { await C.fb.updateDoc(C.fb.doc(C.db, "wfClients", c.id), stamp({ name: name.value.trim().slice(0, 160), phone: phone.value.trim(), email: email.value.trim(), billing: { street: bs.value.trim(), city: bc.value.trim(), postal: bp.value.trim() }, leadSource: src.value })); C.closeSheet(); C.toast("Saved"); } catch (e) { ev.currentTarget.disabled = false; C.toast(e.message); } } }, "Save"))]);
}
function liveNewClient() {
  const name = h("input", { type: "text" }), phone = h("input", { type: "tel" }), email = h("input", { type: "email" }), src = lsourceSelect(""), lab = h("input", { type: "text", placeholder: "e.g. Home, Building B (optional)" }), street = h("input", { type: "text" }), city = h("input", { type: "text", value: "Ottawa" });
  const dw = liveDupes(() => ({ name: name.value, phone: phone.value, email: email.value, street: street.value })); [name, phone, email, street].forEach((x) => x.addEventListener("input", dw.kick));
  C.openSheet([h("h2", { text: "New client" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Name", name), h("label", {}, "Phone", phone), h("label", {}, "Email", email), h("label", { class: "full" }, "How they heard about us", src),
    el("div", "section-title full", "First property (where the work is)"), h("label", {}, "Label", lab), h("label", {}, "City", city), h("label", { class: "full" }, "Street", street)), dw.box,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => { if (!name.value.trim()) return C.toast("Enter the name.");
      const d = dw.list(); if (d.length && !(await uiConfirm(`This may already be a client: ${d.slice(0, 3).map((x) => `${x.c.name} (${x.why.join(", ")})`).join("; ")}.\n\nAdd a new client anyway?`))) return;
      ev.currentTarget.disabled = true; const fb = C.fb, b = fb.writeBatch(C.db), cr = fb.doc(fb.collection(C.db, "wfClients"));
      b.set(cr, stamp({ name: name.value.trim().slice(0, 160), phone: phone.value.trim(), email: email.value.trim(), billing: { street: "", city: "", postal: "" }, leadSource: src.value, jobNumbers: [], source: "manual" }, true));
      if (street.value.trim()) b.set(fb.doc(fb.collection(C.db, "wfProperties")), stamp({ clientId: cr.id, label: lab.value.trim(), street: street.value.trim(), city: city.value.trim(), postal: "", access: "", jobNumbers: [], source: "manual" }, true));
      try { await b.commit(); C.closeSheet(); ui.stack = [{ type: "lclient", id: cr.id }]; draw(); } catch (e) { ev.currentTarget.disabled = false; C.toast(e.message); } } }, "Add client"))]);
}
function livePropSheet(c, p) {
  const X = lix(), lab = h("input", { type: "text", value: p ? p.label || "" : "", placeholder: "e.g. Home, Cottage, Building B" }), street = h("input", { type: "text", value: p ? p.street || "" : "" }), city = h("input", { type: "text", value: p ? p.city || "" : "" }), postal = h("input", { type: "text", value: p ? p.postal || "" : "" }), acc = h("input", { type: "text", value: p ? p.access || "" : "", placeholder: "Gate code, pets, parking…" });
  const mine = () => (X.props.get(c.id) || []).find((x) => x !== p && street.value.trim() && normStreet(x.street) === normStreet(street.value)), dw = liveDupes(() => ({ street: street.value }), c.id), own = h("div", { class: "nf-dupes" });
  street.addEventListener("input", () => { dw.kick(); const m = mine(); fill(own, ...(m ? [callout("warn", "home", el("p", null, `${c.name} already has this address${m.label ? ": " + m.label : ""}.`))] : [])); });
  C.openSheet([h("h2", { text: (p ? "Edit property · " : "New property · ") + c.name }), h("div", { class: "fields" }, h("label", {}, "Label", lab), h("label", {}, "City", city), h("label", { class: "full" }, "Street", street), h("label", {}, "Postal code", postal), h("label", { class: "full" }, "Access notes (crews will see these)", acc)), own, dw.box,
    p && (p.jobNumbers || []).length ? el("p", "note", `Jobs at this address: ${p.jobNumbers.join(", ")}`) : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => { if (!street.value.trim()) return C.toast("Enter the street.");
      const m = mine(), d = dw.list(); if (m && !(await uiConfirm(`${c.name} already has this address. Save anyway?`))) return; if (!m && d.length && !(await uiConfirm(`This address is on file for ${d.map((x) => x.c.name).slice(0, 3).join(", ")}. Save it here too?`))) return;
      const data = { label: lab.value.trim().slice(0, 80), street: street.value.trim().slice(0, 160), city: city.value.trim().slice(0, 80), postal: postal.value.trim().slice(0, 12), access: acc.value.trim().slice(0, 300) };
      ev.currentTarget.disabled = true; try { if (p) await C.fb.updateDoc(C.fb.doc(C.db, "wfProperties", p.id), stamp(data)); else await C.fb.setDoc(C.fb.doc(C.fb.collection(C.db, "wfProperties")), stamp({ clientId: c.id, ...data, jobNumbers: [], source: "manual" }, true)); C.closeSheet(); C.toast("Saved"); } catch (e) { ev.currentTarget.disabled = false; C.toast(e.message); } } }, "Save"))]);
}
// Merge: the other client keeps a "merged into" marker (nothing is deleted); its jobs and properties move.
function liveMergeSheet(c) {
  const X = lix(), q = h("input", { type: "search", placeholder: "Search for the client to keep" }), list = h("div", { class: "nf-pick" });
  const paint = () => { const t = q.value.toLowerCase().trim(), sug = dupesFor(lstore(), { name: c.name, phone: c.phone, email: c.email }, c.id).map((d) => d.c);
    const xs = (t ? X.clients.filter((x) => x.id !== c.id && hit([x.name, x.phone, x.email], t)) : sug).slice(0, 12);
    fill(list, ...(xs.length ? xs.map((x) => h("button", { class: "nf-pick-i", type: "button", onclick: () => doMerge(x) }, el("b", null, x.name), el("small", null, [x.phone, x.email, `${(x.jobNumbers || []).length} jobs`].filter(Boolean).join(" · ")))) : [el("p", "nf-muted", t ? "No match." : "Type a name, phone or email.")])); };
  const doMerge = async (to) => { const tag = (x) => x.name + (x.phone || x.email ? ` (${x.phone || x.email})` : ""); if (!(await uiConfirm(`Merge ${tag(c)} into ${tag(to)}?\n\n${c.name}'s ${(c.jobNumbers || []).length} jobs and ${(X.props.get(c.id) || []).length} properties move to ${to.name}. ${c.name} is kept on file, marked as merged.`))) return;
    const fb = C.fb, b = fb.writeBatch(C.db); b.update(fb.doc(C.db, "wfClients", to.id), stamp({ jobNumbers: union(to.jobNumbers, c.jobNumbers), phone: to.phone || c.phone || "", email: to.email || c.email || "", leadSource: to.leadSource || c.leadSource || "" }));
    b.update(fb.doc(C.db, "wfClients", c.id), stamp({ mergedInto: to.id })); (X.props.get(c.id) || []).forEach((p) => b.update(fb.doc(C.db, "wfProperties", p.id), stamp({ clientId: to.id })));
    try { await b.commit(); C.closeSheet(); ui.stack = [{ type: "lclient", id: to.id }]; draw(); C.toast(`Merged into ${to.name}`); } catch (e) { C.toast(e.message); } };
  q.addEventListener("input", paint); paint();
  C.openSheet([h("h2", { text: "Merge " + c.name }), el("p", "note", "Pick the client to keep. Suggestions are clients with the same name, phone or email."), q, list, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"))]);
}
function liveDupes(fields, exceptId) {
  const box = h("div", { class: "nf-dupes", "aria-live": "polite" }); let last = [], tm = null;
  const paint = () => { last = dupesFor(lstore(), fields(), exceptId); fill(box, ...(last.length ? [callout("warn", "users", el("b", null, last.length === 1 ? "This may already be a client" : `This may match ${last.length} clients`),
    h("ul", { class: "nf-dupe-list" }, ...last.slice(0, 5).map((d) => h("li", {}, h("button", { class: "nf-link", type: "button", onclick: () => { C.closeSheet(); ui.stack = [{ type: "lclient", id: d.c.id }]; draw(); } }, "Open " + d.c.name), el("small", null, " · " + d.why.join(", "))))))] : [])); };
  return { box, kick: () => { clearTimeout(tm); tm = setTimeout(paint, 180); }, list: () => { clearTimeout(tm); paint(); return last; } };
}
function liveBuildTab(v) {
  ui.ldec = ui.ldec || {}; const jobs = liveJobs();
  v.append(pageHead("Build from Job List", "Groups your Job List into clients and properties. Same phone or email = same client; jobs at the same street = same property. Nothing is saved until you tap Build.",
    [impBtn(), btn("Back to clients", () => { ui.ltab = "lclients"; draw(); }, "secondary")]));
  if (C.jbLoaded && !C.jbLoaded()) return v.append(empty("refresh", "Loading the Job List…", ""));
  const plan = planBuild(jobs, L.clients, L.props, ui.ldec), nProps = plan.create.reduce((n, c) => n + c.props.length, 0) + plan.attach.reduce((n, a) => n + a.props.filter((p) => !p.propId).length, 0);
  const linked = plan.create.reduce((n, c) => n + c.jobNumbers.length, 0) + plan.attach.reduce((n, a) => n + a.jobNumbers.length, 0);
  if (!linked) return v.append(panel(null, null, empty("check", "Everything is linked", jobs.length ? `All ${jobs.length.toLocaleString("en-CA")} jobs in the Job List belong to a client. After your next Jobber import, come back here to link the new jobs.` : "The Job List is empty. Import Jobber's jobs report first.", impBtn("primary"))));
  v.append(panel(null, null, h("div", { class: "nf-stats" }, ...[["New clients", plan.create.length, "info"], ["Added to existing", plan.attach.length, "accent"], ["New properties", nProps, "neutral"], ["Jobs linked", linked, "neutral"]].map(([l, n, k]) => h("div", { class: "nf-stat " + k }, el("b", null, n.toLocaleString("en-CA")), el("span", null, l)))),
    plan.noName.length ? callout("warn", "alert", el("p", null, `${plan.noName.length} job${plan.noName.length === 1 ? " has" : "s have"} no client name, phone or email, so ${plan.noName.length === 1 ? "it isn't" : "they aren't"} linked: ${plan.noName.slice(0, 10).join(", ")}${plan.noName.length > 10 ? "…" : ""}`)) : null,
    h("div", { class: "nf-form-a" }, btn(`Build ${plan.create.length.toLocaleString("en-CA")} clients and link ${linked.toLocaleString("en-CA")} jobs`, async (ev) => { const bt = ev.currentTarget; bt.disabled = true;
      try { const n = await writeBuild(planBuild(liveJobs(), L.clients, L.props, ui.ldec), (a, b) => { bt.textContent = `Saving… ${a} of ${b}`; }); ui.ldec = {}; if (ui.ltab === "lbuild" && !ui.stack.length) ui.ltab = "lclients"; C.toast(`Done: ${n} records saved`); draw(); }
      catch (e) { bt.disabled = false; bt.textContent = "Try again"; C.toast(String(e.code || "").includes("permission") ? "Firebase refused it: publish the latest rules file (v76), then try again." : e.message, 6000); } }, "primary", { icon: "check" }))));
  const fl = plan.flags;
  v.append(panel("Check these matches", { icon: "users", sub: fl.length ? `${fl.length} case${fl.length === 1 ? "" : "s"} where the Job List could go either way. The default is shown; change any you know better.` : "Nothing unclear: every match is by phone or email." },
    fl.length ? h("div", { class: "nf-fulist" }, ...fl.map((f) => h("div", { class: "nf-fu nf-flag" }, ico(f.kind === "shared" ? "users" : f.kind === "existing" ? "user" : "swap", "nf-fu-ic"), h("div", { class: "nf-fu-main" }, el("b", null, f.text), el("small", null, f.detail)),
      h("div", { class: "nf-seg" }, ...[[true, f.kind === "shared" ? "One client" : "Same client"], [false, f.kind === "shared" ? "Split by name" : "Different"]].map(([val, l]) => h("button", { type: "button", class: f.together === val ? "on" : "", onclick: () => { ui.ldec[f.key] = val; draw(); } }, l)))))) : null));
  const prev = plan.create.slice(0, 40);
  v.append(panel("Preview", { icon: "file", sub: `First ${prev.length} of ${plan.create.length} new clients` }, table([{ l: "Client" }, { l: "Properties" }, { l: "Jobs", cls: "num" }, { l: "Lead source", cls: "hide-sm" }],
    prev.map((c) => ({ cells: [cellMain(c.fields.name, [c.fields.phone, c.fields.email].filter(Boolean).join(" · ")), el("small", null, c.props.map((p) => [p.fields.label, p.fields.street].filter(Boolean).join(" · ") || "(no address)").join("; ")), String(c.jobNumbers.length), c.fields.leadSource || "—"] })), "minmax(0,1.5fr) minmax(0,2fr) 60px minmax(0,1fr)"),
    plan.attach.length ? el("p", "nf-muted nf-foot", `Also: new jobs added to ${plan.attach.slice(0, 6).map((a) => a.name).join(", ")}${plan.attach.length > 6 ? "…" : ""}.`) : null));
}

/* ================= Workflow (beta) · LIVE — step 2: settings =================
   wfSettings/main  { stages[], workTypes[] (templates point at price book ids), fallback, locateDays, leadSources[], followUp{ quoteDays, terms }, updatedAt, updatedBy }
   wfItems/{pricebookId}  { materials[{ itemId: Stockroom item id, qty per unit }], warranty{ term, years, transferable }, updatedAt, updatedBy }
   The price book (names, prices) and Stockroom items are not changed here: they're only linked. */
const NOWTY = { term: "none", years: 0, transferable: false };
const pbList = () => ((C.pb ? C.pb() : []) || []).filter((b) => b.active !== false);
const stockItems = () => ((C.items ? C.items() : []) || []).filter((x) => x.name);
const lextra = (id) => L.extras.get(id) || { materials: [], warranty: NOWTY };
const LIVE_E = { ck: () => (C.ckDefs ? C.ckDefs() : []) || [], st: () => L.settings, cat: () => pbList().map((b) => ({ id: b.id, name: b.name || "(no name)", price: b.price, unit: "" })), commit: (f) => saveSettings(f) };
async function saveSettings(f) {
  const next = JSON.parse(JSON.stringify(L.settings)); f(next); delete next.createdAt; delete next.createdBy;
  try { await C.fb.setDoc(C.fb.doc(C.db, "wfSettings", "main"), Object.assign(next, { updatedAt: Date.now(), updatedBy: whoAmI() })); C.toast("Saved"); }
  catch (e) { C.toast(String(e.code || "").includes("permission") ? "Firebase refused it: publish the latest rules (v77), then try again." : e.message, 6000); }
}
const settingsErr = (e) => String(e && e.code || e).includes("permission") ? "Firebase refused it: publish the latest rules file (stockroom-rules v77), then reload." : String(e && e.message || e);
// Price book item that a sandbox line item stands for: same name once spacing, case and punctuation are ignored.
const pbMatch = (name) => { const n = normName(name); return n ? pbList().find((b) => normName(b.name) === n) : null; };
function liveSettingsTab(v) {
  if (L.serr) return v.append(callout("danger", "lock", el("b", null, "Can't read the settings"), el("p", null, L.serr)));
  if (!L.sOk || !L.xOk) return v.append(empty("refresh", "Loading settings…", ""));
  if (!L.settings) return liveSettingsSetup(v);
  const st = L.settings; ui.lst = ui.lst || "items";
  v.append(h("div", { class: "nf-seg nf-subnav", role: "tablist" }, ...[["items", "Line items", "file", pbList().length], ["materials", "Materials", "truck", new Set([...L.extras.values()].flatMap((x) => (x.materials || []).map((m) => m.itemId))).size], ["stages", "Stages & checklists", "layers", st.stages.length], ["sources", "Lead sources & follow-ups", "users", st.leadSources.length]].map(([k, l, i, n]) =>
    h("button", { type: "button", role: "tab", "aria-selected": String(ui.lst === k), class: ui.lst === k ? "on" : "", onclick: () => { ui.lst = k; draw(); } }, ico(i), l, el("span", "nf-count", String(n))))));
  if (ui.lst === "stages") return stagesView(v, LIVE_E);
  if (ui.lst === "materials") return liveMaterials(v);
  if (ui.lst === "sources") return liveSources(v);
  return liveItems(v);
}
// First time: start from the sandbox (what you set up there on this device) or from the standard defaults.
function liveSettingsSetup(v) {
  v.append(pageHead("Settings", "Stages, checklists, work types, quote templates, warranty terms, lead sources and follow-up rules: one shared set for everyone. Not set up yet."));
  const box = h("div"); v.append(panel("Start the live settings", { icon: "gear", sub: "Pick where to start. You can change everything afterwards." }, box));
  const paint = async () => { fill(box, el("p", "nf-muted", "Reading the sandbox…"));
    let sb = db; if (!sb) { try { const d = await load(); sb = d && d.v === 5 ? migrate(d) : null; } catch (e) { sb = null; } }
    const plan = (src) => { const st = JSON.parse(JSON.stringify(src === "sandbox" && sb ? sb.settings : defaultSettings())), cat = src === "sandbox" && sb ? sb.catalog : upgradeCatalog(defaultCatalog());
      let kept = 0, dropped = []; st.workTypes.forEach((w) => { w.items = (w.items || []).map((it) => { const c = cat.find((x) => x.id === it.itemId), b = c && pbMatch(c.name); if (b) { kept++; return { itemId: b.id, qty: it.qty }; } dropped.push(c ? c.name : "?"); return null; }).filter(Boolean); });
      const wty = cat.filter((c) => c.warranty && c.warranty.term !== "none").map((c) => ({ c, b: pbMatch(c.name) })), wOk = wty.filter((x) => x.b && !L.extras.has(x.b.id));
      const cks = (C.ckDefs ? C.ckDefs() : []) || [], ckFor = (n) => cks.filter((c) => c.active !== false && normName(c.name).includes(normName(n))).map((c) => c.id);
      const out = { stages: st.stages.map((x) => ({ id: x.id, name: x.name, checklistIds: ckFor(x.name), checklist: [], needsLocate: !!x.needsLocate })), workTypes: st.workTypes.map((w) => ({ id: w.id, name: w.name, match: w.match, stages: w.stages, items: w.items })),
        fallback: st.fallback, locateDays: st.locateDays || 60, leadSources: st.leadSources || LEADS.slice(), followUp: st.followUp || { quoteDays: 7, terms: 30 } };
      return { out, ckMatched: out.stages.filter((x) => x.checklistIds.length).length, kept, dropped: [...new Set(dropped)], wty: wOk, wMiss: wty.filter((x) => !x.b).map((x) => x.c.name) }; };
    const pick = h("div", { class: "nf-seg" }), det = h("div"); ui.lsrc = ui.lsrc || (sb ? "sandbox" : "defaults");
    const show = () => { const p = plan(ui.lsrc);
      fill(pick, ...[["sandbox", "My sandbox settings", !sb], ["defaults", "Standard defaults", false]].map(([k, l, dis]) => h("button", { type: "button", class: ui.lsrc === k ? "on" : "", disabled: dis, onclick: () => { ui.lsrc = k; show(); } }, l)));
      fill(det, kv([["Stages", `${p.out.stages.length}: ${p.out.stages.map((x) => x.name).join(", ")}`], ["Work types", `${p.out.workTypes.length}: ${p.out.workTypes.map((w) => w.name).join(", ")}`], ["Lead sources", String(p.out.leadSources.length)], ["Follow-ups", `quotes after ${p.out.followUp.quoteDays} days, terms ${p.out.followUp.terms} days, locates last ${p.out.locateDays} days`],
          ["Checklists", `${p.ckMatched} of ${p.out.stages.length} stages matched one of your app checklists by name; pick the rest after`], ["Quote templates", `${p.kept} line${p.kept === 1 ? "" : "s"} matched your price book`], ["Warranty terms", `${p.wty.length} price book item${p.wty.length === 1 ? "" : "s"} get a warranty term`]]),
        p.dropped.length || p.wMiss.length ? callout("warn", "alert", el("p", null, `Not in your price book by that exact name, so left out: ${[...new Set(p.dropped.concat(p.wMiss))].slice(0, 12).join(", ")}${p.dropped.length + p.wMiss.length > 12 ? "…" : ""}. Add them to templates or set their warranty after.`)) : null,
        !pbList().length ? callout("warn", "file", el("p", null, "Your price book is empty, so templates and warranty terms have nothing to link to yet. Import it in Admin Tools › Line items first, or set these up after.")) : null,
        h("div", { class: "nf-form-a" }, btn("Save as the live settings", async (ev) => { const bt = ev.currentTarget; bt.disabled = true; const fb = C.fb, b = fb.writeBatch(C.db), now = Date.now();
          b.set(fb.doc(C.db, "wfSettings", "main"), Object.assign(p.out, { createdAt: now, createdBy: whoAmI(), updatedAt: now, updatedBy: whoAmI() }));
          p.wty.forEach(({ c, b: pb }) => b.set(fb.doc(C.db, "wfItems", pb.id), { materials: [], warranty: { term: c.warranty.term, years: c.warranty.years || 0, transferable: !!c.warranty.transferable }, createdAt: now, createdBy: whoAmI(), updatedAt: now, updatedBy: whoAmI() }));
          try { await b.commit(); C.toast("Settings saved"); } catch (e) { bt.disabled = false; C.toast(settingsErr(e), 6000); } }, "primary", { icon: "check" }))); };
    fill(box, el("p", "note", sb ? "Your sandbox on this device has settings you may have changed while trying it out. Start from those, or from the standard set." : "There's no sandbox on this device, so this starts from the standard set."), pick, det); show(); };
  paint();
}
function liveItems(v) {
  const st = L.settings, all = pbList(), stock = new Map(stockItems().map((x) => [x.id, x]));
  v.append(pageHead("Line items", "Your price book. Names and prices are edited in Admin Tools › Line items; here each item gets the materials one unit uses (from the Stockroom) and its warranty. Stages come from the work types."));
  if (!all.length) return v.append(panel(null, null, empty("file", "No line items yet", "Import your Jobber products and services in Admin Tools › Line items. They show up here.")));
  const search = h("label", { class: "nf-search" }, ico("search"), h("input", { type: "search", placeholder: "Search line items", value: ui.liq || "" })), box = h("div"); ui.lin = ui.lin || 50;
  const paint = () => { const q = (ui.liq || "").toLowerCase().trim(), list = all.filter((b) => !q || hit([b.name, b.desc], q)), shown = list.slice(0, ui.lin);
    fill(box, list.length ? table([{ l: "Line item" }, { l: "Price", cls: "num" }, { l: "Materials per unit", cls: "hide-sm" }, { l: "Mat. cost", cls: "num hide-sm" }, { l: "", cls: "chev" }],
      shown.map((b) => { const x = lextra(b.id), mats = (x.materials || []).map((m) => ({ m, it: stock.get(m.itemId) })), mc = r2(mats.reduce((n, o) => n + o.m.qty * (Number(o.it && o.it.cost) || 0), 0)), stg = stagePlan(st, [{ name: b.name, qty: 1, total: 1 }]).map((p) => p.def.name);
        return { go: () => liveItemSheet(b), cells: [cellMain(b.name || "(no name)", [stg.length ? "Stages: " + stg.join(" → ") : "", x.warranty && x.warranty.term !== "none" ? `Warranty: ${wtyText(x.warranty).toLowerCase()}${x.warranty.transferable ? ", transferable" : ""}` : "No warranty"].filter(Boolean).join(" · ")), b.price != null ? $m(b.price) : "—",
          mats.length ? h("span", { class: "nf-flow" }, ...mats.map((o) => el("span", "nf-chip mat" + (o.it ? "" : " gone"), o.it ? `${o.m.qty} ${o.it.unit || "pcs"} · ${o.it.name}` : "Stockroom item removed"))) : el("span", "nf-muted", "None tagged"),
          mats.length ? h("span", {}, $m(mc), b.price ? el("small", "nf-muted", ` (${Math.round(100 * mc / b.price)}%)`) : null) : "—", ico("chev")] }; }),
      "minmax(0,1.4fr) 110px minmax(0,1.7fr) 120px 24px") : empty("search", "No line items match", ""),
      list.length > shown.length ? h("div", { class: "nf-more" }, el("span", null, `Showing ${shown.length} of ${list.length}`), btn("Show 50 more", () => { ui.lin += 50; paint(); }, "secondary")) : null); };
  search.querySelector("input").addEventListener("input", (e) => { ui.liq = e.target.value; ui.lin = 50; paint(); });
  v.append(panel(null, null, search, box)); paint();
}
function liveItemSheet(b) {
  const x = lextra(b.id), stock = stockItems().slice().sort((p, q) => p.name.localeCompare(q.name)), mats = (x.materials || []).map((m) => ({ ...m })), box = h("div", { class: "nf-edit" }), cost = el("p", "note");
  const W0 = x.warranty || NOWTY, wterm = h("select", {}, ...[["none", "No warranty"], ["years", "Years"], ["lifetime", "Lifetime"]].map(([k, l]) => h("option", { value: k, selected: W0.term === k }, l))), wyears = h("input", { type: "number", min: "1", value: W0.years || 10 }), wtr = h("input", { type: "checkbox", checked: !!W0.transferable });
  const itOf = (id) => stock.find((s) => s.id === id);
  const showCost = () => { const mc = r2(mats.reduce((n, m) => n + m.qty * (Number((itOf(m.itemId) || {}).cost) || 0), 0)); cost.textContent = mats.length ? `Materials per unit: ${$m(mc)}${b.price ? ` · ${Math.round(100 * mc / b.price)}% of the price` : ""}${mats.some((m) => itOf(m.itemId) && itOf(m.itemId).cost == null) ? " · some Stockroom items have no cost yet" : ""}` : "No materials tagged yet."; };
  const paint = () => { fill(box, ...mats.map((m, i) => h("div", { class: "nf-edit-row nf-mat-row" },
      h("select", { "aria-label": "Stockroom item", onchange: (e) => { m.itemId = e.target.value; paint(); } }, ...(itOf(m.itemId) ? [] : [h("option", { value: m.itemId, selected: true }, "(removed from the Stockroom)")]), ...stock.map((s) => h("option", { value: s.id, selected: s.id === m.itemId }, `${s.name}${s.cost != null ? ` (${$m(s.cost)}/${s.unit || "pcs"})` : ""}`))),
      h("input", { type: "number", step: "any", min: "0", value: m.qty, "aria-label": "Quantity per unit", oninput: (e) => { m.qty = Number(e.target.value) || 0; showCost(); } }),
      el("span", "nf-muted", `${(itOf(m.itemId) || {}).unit || "pcs"} per unit`), h("button", { class: "linkish", type: "button", onclick: () => { mats.splice(i, 1); paint(); } }, "Remove")))); showCost(); };
  const addMat = h("button", { class: "secondary", type: "button", onclick: () => { const used = new Set(mats.map((m) => m.itemId)), s = stock.find((y) => !used.has(y.id)); if (!s) return C.toast("There are no Stockroom items to pick from."); mats.push({ itemId: s.id, qty: 1 }); paint(); } }, "+ Add material");
  const save1 = async (ev) => { const clean = mats.filter((m) => m.qty > 0 && m.itemId).slice(0, 40).map((m) => ({ itemId: m.itemId, qty: Math.round(m.qty * 10000) / 10000 })), wty = { term: wterm.value, years: wterm.value === "years" ? Math.max(1, Math.round(Number(wyears.value) || 1)) : 0, transferable: wterm.value !== "none" && wtr.checked };
    ev.currentTarget.disabled = true; const now = Date.now();
    try { await C.fb.setDoc(C.fb.doc(C.db, "wfItems", b.id), Object.assign({ materials: clean, warranty: wty, updatedAt: now, updatedBy: whoAmI() }, L.extras.has(b.id) ? { createdAt: L.extras.get(b.id).createdAt || now, createdBy: L.extras.get(b.id).createdBy || whoAmI() } : { createdAt: now, createdBy: whoAmI() })); C.closeSheet(); C.toast("Saved"); }
    catch (e) { ev.currentTarget.disabled = false; C.toast(settingsErr(e), 6000); } };
  const stg = stagePlan(L.settings, [{ name: b.name, qty: 1, total: 1 }]).map((p) => p.def.name);
  C.openSheet([h("h2", { text: b.name || "Line item" }), el("p", "note", `${b.price != null ? $m(b.price) : "No price"}${b.category ? " · " + b.category : ""}. Name and price are edited in Admin Tools › Line items.`), el("p", "note", stg.length ? `Stages it makes: ${stg.join(" → ")} (from the work types)` : "It makes no stages (no work type matches its name)."),
    el("div", "section-title", "Materials one unit uses (Stockroom items)"), box, addMat, cost,
    el("div", "section-title", "Warranty"), h("div", { class: "fields" }, h("label", {}, "Term", wterm), h("label", {}, "Years (if not lifetime)", wyears)), h("label", { class: "check" }, wtr, " Transfers to a new owner if the house is sold"),
    el("p", "note", "Warranty terms apply to jobs completed from now on."), h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: save1 }, "Save"))]);
  paint();
}
function liveMaterials(v) {
  const byItem = new Map(), pb = new Map(pbList().map((b) => [b.id, b])); L.extras.forEach((x, id) => (x.materials || []).forEach((m) => { if (!byItem.has(m.itemId)) byItem.set(m.itemId, []); if (pb.has(id)) byItem.get(m.itemId).push(pb.get(id).name); }));
  v.append(pageHead("Materials", "Your Stockroom items. Line items use them per unit, so a job's materials come from what you actually stock. Add or change items in the Stockroom."));
  const search = h("label", { class: "nf-search" }, ico("search"), h("input", { type: "search", placeholder: "Search Stockroom items", value: ui.lmq || "" })), box = h("div"); ui.lmn = ui.lmn || 50;
  const paint = () => { const q = (ui.lmq || "").toLowerCase().trim(), list = stockItems().filter((x) => !q || hit([x.name, x.sku], q)).sort((a, b) => (byItem.has(b.id) - byItem.has(a.id)) || a.name.localeCompare(b.name)), shown = list.slice(0, ui.lmn);
    fill(box, list.length ? table([{ l: "Stockroom item" }, { l: "Unit", cls: "hide-sm" }, { l: "Cost", cls: "num" }, { l: "Used by" }], shown.map((x) => ({ cells: [cellMain(x.name, x.sku || ""), x.unit || "pcs", x.cost != null ? $m(x.cost) : el("span", "nf-muted", "no cost"), byItem.has(x.id) ? el("small", null, byItem.get(x.id).join(", ")) : el("span", "nf-muted", "Not used yet")] })),
      "minmax(0,1.3fr) 80px 100px minmax(0,1.6fr)") : empty("truck", q ? "No items match" : "No Stockroom items", ""),
      list.length > shown.length ? h("div", { class: "nf-more" }, el("span", null, `Showing ${shown.length} of ${list.length}`), btn("Show 50 more", () => { ui.lmn += 50; paint(); }, "secondary")) : null); };
  search.querySelector("input").addEventListener("input", (e) => { ui.lmq = e.target.value; ui.lmn = 50; paint(); });
  v.append(panel(null, null, search, box)); paint();
}
function liveSources(v) {
  const st = L.settings, cnt = (x) => L.clients.filter((c) => !c.mergedInto && c.leadSource === x).length, jb = (x) => liveJobs().filter((j) => String(j.leadSource || "").trim() === x).length;
  const extra = [...new Set(liveJobs().map((j) => String(j.leadSource || "").trim()).filter((x) => x && !st.leadSources.includes(x)))];
  v.append(pageHead("Lead sources & follow-ups", "The list people pick from on a client. Clients keep their source even if you take it off the list.", [btn("New source", () => liveSourceSheet(), "primary", { icon: "plus" })]));
  const qd = h("input", { type: "number", min: "1", value: st.followUp.quoteDays }), tm = h("input", { type: "number", min: "0", value: st.followUp.terms }), ld = h("input", { type: "number", min: "1", value: st.locateDays });
  v.append(layout([panel(null, null, table([{ l: "Source" }, { l: "Clients", cls: "num" }, { l: "Job List jobs", cls: "num" }, { l: "", cls: "chev" }], st.leadSources.map((x) => ({ go: () => liveSourceSheet(x), cells: [h("b", {}, x), String(cnt(x)), String(jb(x)), ico("chev")] })), "minmax(0,1.4fr) 90px 110px 24px"),
      extra.length ? h("div", { class: "nf-srcx" }, el("p", "nf-muted", "In your Job List but not on this list:"), ...extra.slice(0, 20).map((x) => btn(`+ ${x}`, () => saveSettings((S2) => { if (!S2.leadSources.includes(x)) S2.leadSources.push(x); }), "ghost"))) : null)],
    [panel("Follow-up rules", { icon: "bell" }, h("div", { class: "nf-form one" }, h("label", {}, "Follow up a quote after (days)", qd), h("label", {}, "Invoice payment terms (days)", tm), h("label", {}, "A locate lasts (days from marking)", ld)),
      h("div", { class: "nf-form-a" }, btn("Save rules", () => saveSettings((S2) => { S2.followUp = { quoteDays: Math.max(1, Math.round(Number(qd.value) || 7)), terms: Math.max(0, Math.round(Number(tm.value) || 0)) }; S2.locateDays = Math.max(1, Math.round(Number(ld.value) || 60)); }), "secondary")))]));
}
function liveSourceSheet(name) {
  const st = L.settings, inp = h("input", { type: "text", value: name || "", placeholder: "e.g. Kijiji" }), n = name ? L.clients.filter((c) => !c.mergedInto && c.leadSource === name).length : 0;
  const del = name ? h("button", { class: "secondary", type: "button", onclick: async () => { if (!(await uiConfirm(`Take "${name}" off the list? ${n} client${n === 1 ? "" : "s"} keep it on their record.`))) return; C.closeSheet(); saveSettings((S2) => { S2.leadSources = S2.leadSources.filter((x) => x !== name); }); } }, "Remove") : null;
  C.openSheet([h("h2", { text: name ? "Edit lead source" : "New lead source" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Name", inp)), name && n ? el("p", "note", `Renaming changes the list only. The ${n} client${n === 1 ? "" : "s"} with "${name}" keep it as it is.`) : null,
    h("div", { class: "actions" }, del, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { const x = inp.value.trim().slice(0, 80); if (!x) return C.toast("Enter a name.");
      if (x !== name && st.leadSources.includes(x)) return C.toast("That source is already on the list."); C.closeSheet(); saveSettings((S2) => { if (name) S2.leadSources = S2.leadSources.map((y) => (y === name ? x : y)); else S2.leadSources.push(x); }); } }, "Save"))]);
}

/* ================= Workflow (beta) · LIVE — step 3: jobs, stages, locates, crew week =================
   wfJobs/{jobBook id}  admin: { jobNumber, locate{ ticket, requested, marked, expires, utilities{} }, permit{ status, number, issued, note }, notes, ... }
   wfStages/{id}  what a crew needs, no money: { jobNumber, jobId, defId, name, order, checklistIds[], needsLocate, locateUntilMs, date, days, crewId, crewName,
                  status open|inprog|done|cancelled, title, clientName, clientPhone, address, access, startedAt, completedAt, completedBy, completedUid, ... }
   Booking a stage also writes Job Scheduling's schedule/{date_crewId} (the time clock and Job Scheduling read it); wfStageIds on that entry says which stages it's for.
   Completing a digging stage needs a locate valid on that day: the rules check locateUntilMs. Checklists are the app's own, filled in as runs with period od-wf<stage id>. */
const ST_STATE = { open: ["neutral", "Not booked"], booked: ["info", "Booked"], inprog: ["accent", "In progress"], done: ["ok", "Done"], cancelled: ["neutral", "Removed"], review: ["warn", "For review"], waiting: ["neutral", "Waiting on previous stage"] };
// v112: a stage sent out is "For review" once every live assignment on it is marked done; it is completed when you approve it.
// A stage is "waiting" (locked) while an earlier stage of the same job isn't done; it can still be booked.
const stReview = (s) => { if (s.status === "done" || s.status === "cancelled") return false; const live = asgOf(s).filter((a) => a.status !== "cancelled"); return live.some((a) => a.status === "done") && !live.some((a) => a.status === "assigned" || a.status === "started"); };
const stBlocker = (s) => { if (s.status === "done" || s.status === "cancelled") return null; const all = jobStagesL(s.jobNumber), i = all.findIndex((x) => x.id === s.id); return i > 0 ? all.slice(0, i).find((x) => x.status !== "done") || null : null; };
const stLabelN = (x) => { const all = jobStagesL(x.jobNumber); return `Stage ${all.findIndex((y) => y.id === x.id) + 1}: ${x.name}`; };
const stState = (s) => stReview(s) ? "review" : s.status === "open" ? (stBlocker(s) ? "waiting" : s.date && s.crewId ? "booked" : "open") : s.status;
const stBadge = (s) => { const k = ST_STATE[stState(s)]; return h("span", { class: "nf-badge " + k[0] }, el("i"), k[1]); };
const jbById = (id) => liveJobs().find((j) => j.id === id);
const jobStagesL = (jn) => L.stages.filter((s) => s.jobNumber === String(jn) && s.status !== "cancelled").sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
const wfJob = (j) => (j && L.jobs.get(j.id)) || {};
const locS = (j, on) => locateState({ settings: L.settings || { locateDays: 60 } }, { locate: wfJob(j).locate }, on);
const dayEnd = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d, 23, 59, 59, 999).getTime(); };
// Last moment a dig may be completed: the end of the day the locate expires; null unless every utility is marked.
const locUntilMs = (loc) => { if (!loc || !loc.ticket || !loc.marked || UTIL.some(([k]) => !utilMap(loc.utilities)[k])) return null; const e = locExpiry({ settings: L.settings || { locateDays: 60 } }, loc); return e ? dayEnd(e) : null; };
const stDays = (s) => (s.date ? (C.schedDays ? C.schedDays(s.date, s.days || 1) : [s.date]) : []);
const stLocOk = (s, on) => !s.needsLocate || (s.locateUntilMs != null && dayEnd(on || today()) - 1 <= s.locateUntilMs && (on || today()) >= ((wfJob(jbById(s.jobId)).locate || {}).marked || "9999"));
const crewsL = () => (C.crewsF ? C.crewsF() : C.crews) || [];
const schedAt = (k, crewId) => ((C.sched ? C.sched() : []) || []).find((x) => x.id === `${k}_${crewId}`);
const runKey = (s) => "od-wf" + s.id;
const ckRunsFor = (s, cid) => ((C.ckRuns ? C.ckRuns() : []) || []).filter((r) => r.checklistId === cid && r.period === runKey(s));
const ckDone = (s, cid) => ckRunsFor(s, cid).find((r) => r.status === "complete");
// Who the job is for and where: the client and property records when the job is linked, else the Job List row.
function jobInfo(j) {
  const X = lix(), cid = X.linked.get(String(j.jobNumber)), c = cid && lget(cid), p = c && (X.props.get(c.id) || []).find((x) => (x.jobNumbers || []).map(String).includes(String(j.jobNumber)));
  return { c, p, name: (c && c.name) || j.customer || "", phone: (c && c.phone) || fmtPhone(j.clientPhone) || "", address: p ? [p.street, p.city].filter(Boolean).join(", ") : j.address || j.street || "", access: (p && p.access) || "" };
}
const jobLines = (j) => (Array.isArray(j.items) && j.items.length ? j.items : C.lineItems ? C.lineItems(j) : []).map((l) => ({ name: l.name, qty: l.qty == null ? 1 : l.qty, unit: l.unit, total: l.total == null ? 1 : l.total, desc: l.desc }));
const stamp2 = (o, isNew) => Object.assign(o, { updatedAt: Date.now(), updatedBy: whoAmI() }, isNew ? { createdAt: Date.now(), createdBy: whoAmI() } : {});
const QUOTA_MSG = "Firebase's free plan has hit its daily limit. It resets at 3 a.m. Ottawa time; until then saving may fail. Check Usage in the Firebase console.";
const quota = (e) => /resource-exhausted/.test(String(e && e.code)) || /quota exceeded/i.test(String(e && e.message || e));
const jobErr = (e) => quota(e) ? QUOTA_MSG : (String(e && e.code || e).includes("permission") ? "Firebase refused it: publish the latest rules, then try again." : e.message || String(e));
function stageDocFor(j, def, order) {
  const I = jobInfo(j), loc = wfJob(j).locate;
  return stamp2({ jobNumber: String(j.jobNumber), jobId: j.id, defId: def.id || "", name: String(def.name || "Stage").slice(0, 80), order, checklistIds: (def.checklistIds || []).slice(0, 10), needsLocate: !!def.needsLocate, locateUntilMs: def.needsLocate ? locUntilMs(loc) : null,
    date: null, days: 1, crewId: null, crewName: "", status: "open", title: String(j.title || "").slice(0, 160), clientName: I.name.slice(0, 160), clientPhone: I.phone.slice(0, 60), address: I.address.slice(0, 200), access: I.access.slice(0, 300) }, true);
}
async function createStages(j, defs) {
  const fb = C.fb, b = fb.writeBatch(C.db), have = jobStagesL(j.jobNumber), base = have.reduce((n, s) => Math.max(n, s.order || 0), 0);
  defs.forEach((d, i) => b.set(fb.doc(fb.collection(C.db, "wfStages")), stageDocFor(j, d, base + i + 1)));
  b.set(fb.doc(C.db, "wfJobs", j.id), stamp2({ jobNumber: String(j.jobNumber) }, !L.jobs.has(j.id)), { merge: true });
  await b.commit();
}
// Book (or move, or clear) a stage: the stage doc plus Job Scheduling's day entries, in one write.
async function bookStage(s, to) {
  const fb = C.fb, b = fb.writeBatch(C.db), j = jbById(s.jobId) || { jobNumber: s.jobNumber, type: "" }, now = Date.now(), crew = to && crewsL().find((c) => c.id === to.crewId);
  const oldKs = s.crewId ? stDays(s).map((k) => [k, s.crewId]) : [], newKs = to ? (C.schedDays ? C.schedDays(to.date, to.days) : [to.date]).map((k) => [k, to.crewId]) : [];
  const names = (ids) => ids.map((id) => (L.stages.find((x) => x.id === id) || { name: "" }).name).filter(Boolean).join(" + ");
  // v212: a day that comes from Jobber stays (Jobber is the master schedule). A stage can sit on a Jobber day for the same
  // job; a different job on that crew-day has to be booked in Jobber.
  const jbDay = newKs.map(([k, c]) => schedAt(k, c)).find((x) => x && x.source === "jobber" && String(x.jobNumber) !== String(s.jobNumber));
  if (jbDay) throw new Error(`${jbDay.crewName || "That crew"} has Jobber job ${[jbDay.jobNumber, jbDay.customer].filter(Boolean).join(" · ")} on ${jbDay.date}. Jobber is the master schedule: book it in Jobber, or pick another day or crew.`);
  oldKs.filter(([k, c]) => !newKs.some(([k2, c2]) => k2 === k && c2 === c)).forEach(([k, c]) => { const x = schedAt(k, c); if (!x || !(x.wfStageIds || []).includes(s.id)) return;
    const rest = x.wfStageIds.filter((id) => id !== s.id); if (rest.length || x.source === "jobber") b.update(fb.doc(C.db, "schedule", x.id), { wfStageIds: rest, note: x.noteFromWf ? (rest.length ? "Stages: " + names(rest) : "") : x.note || "", noteFromWf: !!x.noteFromWf && rest.length > 0, updatedAt: now, updatedBy: whoAmI() }); else b.delete(fb.doc(C.db, "schedule", x.id)); });
  newKs.forEach(([k, c]) => { const x = schedAt(k, c), same = x && String(x.jobNumber) === String(s.jobNumber), ids = union(same ? x.wfStageIds : [], [s.id]), keepNote = same && x.note && !x.noteFromWf;
    if (x && x.source === "jobber") { b.update(fb.doc(C.db, "schedule", x.id), { wfStageIds: ids, note: keepNote ? x.note : "Stages: " + names(ids.filter((id) => id !== s.id).concat(s.id)).replace(/^\+ /, ""), noteFromWf: !keepNote, updatedAt: now, updatedBy: whoAmI() }); return; }
    b.set(fb.doc(C.db, "schedule", `${k}_${c}`), { date: k, crewId: c, crewName: crew ? crew.name : "", address: (same && x.address) || s.address || "", note: keepNote ? x.note : "Stages: " + names(ids.filter((id) => id !== s.id).concat(s.id)).replace(/^\+ /, ""), noteFromWf: !keepNote,
      jobNumber: String(s.jobNumber), customer: s.clientName || "", type: j.type || "", wfStageIds: ids, updatedAt: now, updatedBy: whoAmI() }); });
  b.update(fb.doc(C.db, "wfStages", s.id), stamp2(to ? { date: to.date, days: to.days, crewId: to.crewId, crewName: crew ? crew.name : "" } : { date: null, days: s.days || 1, crewId: null, crewName: "" }));
  await b.commit();
}
async function setStageStatus(s, status) {
  if (status === "inprog") { const b0 = stBlocker(s); if (b0) throw new Error(`Waiting on ${stLabelN(b0)}. It has to be done first.`); }
  const fb = C.fb, now = Date.now(), d = status === "done" ? { status, completedAt: now, completedBy: whoAmI(), completedUid: C.uid || "" } : status === "inprog" ? { status, startedAt: now } : { status: "open", completedAt: null, completedBy: null, completedUid: null };
  await fb.updateDoc(fb.doc(C.db, "wfStages", s.id), stamp2(d));
}
// Approve a stage that was sent out (v112): the stage is completed, its assignments become Approved and its checklists are marked reviewed.
async function approveStage(s) {
  if (s.needsLocate && !stLocOk(s)) return C.toast("This stage digs and there's no valid locate for today. Record the locate on the job first.", 6000);
  const b0 = stBlocker(s); if (b0) return C.toast(`${stLabelN(b0)} isn't done yet. Approve that one first.`, 6000);
  const open = (s.checklistIds || []).filter((cid) => !ckDone(s, cid)).map((cid) => (((C.ckDefs ? C.ckDefs() : []) || []).find((c) => c.id === cid) || { name: "a checklist" }).name);
  if (open.length && !(await uiConfirm(`Not filled in yet: ${open.join(", ")}.\n\nApprove "${s.name}" anyway?`))) return;
  const fb = C.fb, b = fb.writeBatch(C.db), now = Date.now(), who = whoAmI();
  b.update(fb.doc(C.db, "wfStages", s.id), stamp2({ status: "done", completedAt: now, completedBy: who, completedUid: C.uid || "", approvedAt: now, approvedBy: who }));
  asgOf(s).filter((a) => a.status === "done").forEach((a) => b.update(fb.doc(C.db, "wfAssignments", a.id), stamp2({ status: "approved", approvedAt: now, approvedBy: who, reviewNote: "" })));
  const appr = asgOf(s).filter((a) => a.status === "done");
  (s.checklistIds || []).forEach((cid) => ckRunsFor(s, cid).filter((r) => r.status === "complete" && !r.reviewedAt).forEach((r) => b.update(fb.doc(C.db, "checklistRuns", r.id), { reviewedAt: now, reviewedBy: who, reviewNote: "Approved with the stage" })));
  try { await b.commit(); appr.forEach((a) => asgEvt(a, "approved")); const all = jobStagesL(s.jobNumber), nx = all[all.findIndex((x) => x.id === s.id) + 1];
    C.toast(nx ? `${s.name} approved. ${nx.name} is now available.` : `${s.name} approved. That was the last stage.`, 5000); } catch (e) { C.toast(aErr(e), 7000); }
}
// v187: approve / send back also go in the assignment start-end log (wfAsgEvents). Saved after the approval goes
// through, on their own, so a failed log save never blocks the approval.
function asgEvt(a, kind) {
  const fb = C.fb;
  return fb.setDoc(fb.doc(fb.collection(C.db, "wfAsgEvents")), { asgId: a.id, stageId: String(a.stageId || ""), jobId: String(a.jobId || ""), jobNumber: String(a.jobNumber || "").slice(0, 40),
    asgTitle: String(a.title || "").slice(0, 200), kind, prevStatus: String(a.status || ""), endKind: "", source: a.source === "jobber" ? "jobber" : "app",
    crewId: String(a.crewId || ""), assigneeUid: String(a.assigneeUid || ""), byUid: C.uid || "", byName: String(whoAmI()).slice(0, 80),
    people: [], notOnSite: [], at: Date.now(), day: new Date().toLocaleDateString("en-CA"), serverAt: fb.serverTimestamp() }).catch((e) => console.warn("wfAsgEvents", e && e.message));
}
function sendBackSheet(s) {
  const done = asgOf(s).filter((a) => a.status === "done"), note = h("textarea", { rows: "3", maxlength: "1000", placeholder: "What needs fixing? They see this on their phone." });
  C.openSheet([h("h2", { text: "Send it back" }), el("p", "note", `${done.map((a) => a.assigneeName).join(", ")} will see it as Started again, with your note.`), h("div", { class: "fields" }, h("label", { class: "full" }, "Note", note)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      if (!note.value.trim()) return C.toast("Say what needs fixing."); ev.currentTarget.disabled = true; const fb = C.fb, b = fb.writeBatch(C.db);
      done.forEach((a) => b.update(fb.doc(C.db, "wfAssignments", a.id), stamp2({ status: "started", doneAt: null, reviewNote: note.value.trim().slice(0, 1000), sentBackAt: Date.now(), sentBackBy: whoAmI() })));
      try { await b.commit(); done.forEach((a) => asgEvt(a, "sentBack")); C.closeSheet(); C.toast("Sent back"); } catch (e) { ev.currentTarget.disabled = false; C.toast(aErr(e), 7000); } } }, "Send back"))]);
}
function reviewPanel(s) {
  if (!stReview(s)) return null;
  const done = asgOf(s).filter((a) => a.status === "done"), cks = (s.checklistIds || []).map((cid) => ({ cid, c: ((C.ckDefs ? C.ckDefs() : []) || []).find((x) => x.id === cid), run: ckDone(s, cid) }));
  return panel("For review", { icon: "check", cls: "nf-review", sub: "Marked done by the people you sent it to. Look over the checklists and photos, then approve it to complete the stage." },
    h("div", { class: "nf-rv" }, ...done.map((a) => h("div", { class: "nf-rv-who" }, ico("user"), h("span", {}, el("b", null, a.assigneeName), el("small", null, `Done ${fmtW(a.doneAt)}${a.doneNote ? " · “" + a.doneNote + "”" : ""}`)))),
      cks.length ? h("div", { class: "nf-rv-cks" }, ...cks.map((x) => h("div", { class: "nf-rv-ck" + (x.run ? " ok" : "") }, ico(x.run ? "check" : "alert"), h("span", {}, el("b", null, x.c ? x.c.name : "(checklist deleted)"), el("small", null, x.run ? `Sent by ${x.run.userName || "?"} · ${fmtW(x.run.completedAt)}${x.run.flags ? ` · ${x.run.flags} flagged` : ""}` : "Not filled in")),
        x.run && C.openRun ? btn("View", () => C.openRun(x.run), "secondary") : null))) : el("p", "nf-muted", "No checklist on this stage."),
      el("p", "nf-muted", "Photos are under Sent out below.")),
    h("div", { class: "nf-form-a" }, btn("Send back", () => sendBackSheet(s), "ghost"), btn("Approve and complete", () => approveStage(s), "primary", { icon: "check" })));
}
async function tryComplete(s) {
  const b0 = stBlocker(s); if (b0) return C.toast(`Waiting on ${stLabelN(b0)}. Complete that one first.`, 6000);
  if (stReview(s)) return approveStage(s);
  if (s.needsLocate && !stLocOk(s)) return C.toast("This stage digs and there's no valid locate for today. Record the locate on the job first.", 6000);
  const open = (s.checklistIds || []).filter((cid) => !ckDone(s, cid)).map((cid) => (((C.ckDefs ? C.ckDefs() : []) || []).find((c) => c.id === cid) || { name: "a checklist" }).name);
  if (open.length && !(await uiConfirm(`Not filled in yet: ${open.join(", ")}.\n\nMark "${s.name}" done anyway?`))) return;
  try { await setStageStatus(s, "done"); C.toast(`${s.name} done`); } catch (e) { C.toast(jobErr(e), 6000); }
}

// ---- Jobs list

// ---- One job
function stageRow(s, j) {
  const cks = (s.checklistIds || []).map((cid) => ({ cid, c: ((C.ckDefs ? C.ckDefs() : []) || []).find((x) => x.id === cid), run: ckDone(s, cid) })), on = s.date && s.date > today() ? s.date : today();
  const locBad = s.needsLocate && s.status !== "done" && !stLocOk(s, on);
  return h("div", { class: "nf-st" + (s.status === "done" ? " done" : "") }, h("div", { class: "nf-st-h" }, el("b", null, s.name), stBadge(s), s.needsLocate ? (locBad ? badge("loc_missing", s.locateUntilMs ? "Locate not valid that day" : "Needs a locate") : el("span", "nf-tag dig", "Digs · locate OK")) : null),
    el("small", null, s.date ? `${s.crewName || "No crew"} · ${(stDays(s).length > 1 ? `${fmtD(stDays(s)[0])} – ${fmtD(stDays(s).slice(-1)[0])}` : fmtD(s.date))}` : "Not booked yet"),
    cks.length ? h("ul", { class: "nf-st-cks" }, ...cks.map((x) => h("li", { class: x.run ? "ok" : "" }, ico(x.run ? "check" : "list"), el("span", null, x.c ? x.c.name : "(checklist deleted)"), el("small", null, x.run ? `done by ${x.run.userName || "?"}` : "not filled in")))) : el("small", "nf-muted", "No checklist"),
    s.status === "done" ? el("small", "nf-muted", `Done ${fmtW(s.completedAt)} by ${s.completedBy || "?"}`) : null,
    h("div", { class: "nf-st-a" }, s.status !== "done" ? btn(s.date ? "Change booking" : "Book", () => bookSheet(s), s.date ? "secondary" : "primary", { icon: "calendar" }) : null,
      s.status === "open" && s.date ? btn("Start", async () => { try { await setStageStatus(s, "inprog"); } catch (e) { C.toast(jobErr(e)); } }, "ghost") : null,
      s.status !== "done" ? btn("Mark done", () => tryComplete(s), "ghost", { icon: "check" }) : btn("Reopen", async () => { if (!(await uiConfirm(`Reopen "${s.name}"?`))) return; try { await setStageStatus(s, "open"); } catch (e) { C.toast(jobErr(e)); } }, "ghost"),
      s.status !== "done" ? btn("Remove", async () => { if (!(await uiConfirm(`Remove the "${s.name}" stage from this job?${s.date ? " Its Job Scheduling days are cleared too." : ""}`))) return; try { if (s.date) await bookStage(s, null); await C.fb.updateDoc(C.fb.doc(C.db, "wfStages", s.id), stamp2({ status: "cancelled" })); } catch (e) { C.toast(jobErr(e)); } }, "ghost") : null));
}
function addStageSheet(j) {
  const st = L.settings, sel = h("select", {}, ...st.stages.map((x) => h("option", { value: x.id }, `${x.name}${x.needsLocate ? " (digs)" : ""}`)));
  C.openSheet([h("h2", { text: "Add a stage · Job " + j.jobNumber }), h("div", { class: "fields" }, h("label", { class: "full" }, "Stage from the library", sel)), el("p", "note", "It brings the checklists set on that stage in Settings and goes at the end of the job's stages."),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => { ev.currentTarget.disabled = true; const d = st.stages.find((x) => x.id === sel.value);
      try { await createStages(j, [d]); C.closeSheet(); } catch (e) { ev.currentTarget.disabled = false; C.toast(jobErr(e), 6000); } } }, "Add"))]);
}
function bookSheet(s, preset) {
  const crews = crewsL(), date = h("input", { type: "date", value: (preset && preset.date) || s.date || today() }), crew = h("select", {}, ...crews.map((c) => h("option", { value: c.id, selected: c.id === ((preset && preset.crewId) || s.crewId) }, c.name))), days = h("input", { type: "number", min: "1", max: "30", value: (preset && preset.days) || s.days || 1 });
  const note = el("div", "nf-booknote");
  const plan = () => { const n = Math.max(1, Math.min(30, Math.round(Number(days.value)) || 1)); return { date: date.value, crewId: crew.value, days: n, ks: date.value && C.schedDays ? C.schedDays(date.value, n) : [date.value] }; };
  const upd = () => { const p = plan(); if (!p.date || !p.crewId) return fill(note);
    const clash = p.ks.map((k) => schedAt(k, p.crewId)).filter((x) => x && String(x.jobNumber) !== String(s.jobNumber)), bad = s.needsLocate ? p.ks.filter((k) => !stLocOk(s, k)) : [];
    fill(note, el("p", "note", `${(crews.find((c) => c.id === p.crewId) || {}).name}: ${p.ks.map((k) => fmtD(k)).join(", ")} (weekends skipped).`),
      clash.length ? callout("warn", "calendar", el("p", null, `Job Scheduling already has ${clash.map((x) => `#${x.jobNumber} on ${fmtD(x.date)}`).join(", ")} for this crew. Saving replaces ${clash.length === 1 ? "it" : "them"}.`)) : null,
      bad.length ? callout("danger", "alert", el("p", null, `No valid locate on ${bad.map(fmtD).join(", ")}. You can book it, but it can't be marked done until there is one.`)) : null); };
  [date, crew, days].forEach((x) => x.addEventListener("input", upd)); upd();
  if (!crews.length) return C.toast("Add crews first (Admin Tools › Crews).");
  C.openSheet([h("h2", { text: `Book ${s.name} · Job ${s.jobNumber}` }), h("div", { class: "fields" }, h("label", {}, "First day", date), h("label", {}, "Working days", days), h("label", { class: "full" }, "Crew", crew)), note,
    el("p", "note", "This also puts the crew on the job in Job Scheduling, so the time clock and the schedule board see it."),
    h("div", { class: "actions" }, s.date ? h("button", { class: "secondary", type: "button", onclick: async () => { C.closeSheet(); try { await bookStage(s, null); C.toast("Booking cleared"); } catch (e) { C.toast(jobErr(e), 6000); } } }, "Clear booking") : null,
      h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => { const p = plan(); if (!p.date) return C.toast("Pick a day.");
        const clash = p.ks.map((k) => schedAt(k, p.crewId)).filter((x) => x && String(x.jobNumber) !== String(s.jobNumber)); if (clash.length && !(await uiConfirm(`Replace ${clash.map((x) => "#" + x.jobNumber + " on " + fmtD(x.date)).join(", ")} in Job Scheduling?`))) return;
        ev.currentTarget.disabled = true; try { await bookStage(s, p); C.closeSheet(); C.toast(`${s.name} booked`); } catch (e) { ev.currentTarget.disabled = false; C.toast(jobErr(e), 6000); } } }, "Save"))]);
}
function liveLocatePanel(j) {
  const W = wfJob(j), Lc = W.locate || {}, st = locS(j), exp = locExpiry({ settings: L.settings }, Lc), dig = jobStagesL(j.jobNumber).some((s) => s.needsLocate);
  return panel("Locate", { icon: "map", sub: dig ? "This job digs: Ontario One Call" : "No digging stage on this job", action: btn(Lc.ticket ? "Edit" : "Record", () => locateSheetL(j), "ghost", { icon: "edit" }) },
    h("div", { class: "nf-locline" }, badge("loc_" + st), Lc.ticket ? el("span", null, "Ticket " + Lc.ticket) : null),
    kv([["Requested", Lc.requested ? fmtD(Lc.requested) : null], ["Marked", Lc.marked ? fmtD(Lc.marked) : null], ["Good until", exp ? fmtY(exp) : null]]),
    Lc.ticket ? h("div", { class: "nf-inline" }, ...UTIL.map(([k, l]) => el("span", "nf-chip util " + (utilMap(Lc.utilities)[k] ? "ok" : "pend"), (utilMap(Lc.utilities)[k] ? "✓ " : "") + utilLbl(Lc, k, l)))) : null);
}
function locateSheetL(j) {
  const Lc = wfJob(j).locate || {}, tk = h("input", { type: "text", value: Lc.ticket || "", placeholder: "One Call ticket number" }), rq = h("input", { type: "date", value: Lc.requested || "" }), mk = h("input", { type: "date", value: Lc.marked || "" }), ex = h("input", { type: "date", value: Lc.expires || "" });
  const boxes = UTIL.map(([k, l]) => ({ k, l, b: h("select", { "aria-label": l }, ...[["", "Not marked yet"], ["m", "Marked"], ["c", "Cleared"]].map(([v, t]) => h("option", { value: v, selected: (clrOf(Lc, k) ? "c" : utilMap(Lc.utilities)[k] ? "m" : "") === v }, t))) }));
  C.openSheet([h("h2", { text: "Locate · Job " + j.jobNumber }), h("div", { class: "fields" }, h("label", { class: "full" }, "Ticket number", tk), h("label", {}, "Requested", rq), h("label", {}, "Marked", mk), h("label", { class: "full" }, `Ticket's own expiry (if it says one; otherwise ${(L.settings && L.settings.locateDays) || 60} days from marking)`, ex)),
    el("div", "section-title", "Utilities"), h("div", { class: "fields" }, ...boxes.map((x) => h("label", {}, x.l, x.b))),
    el("p", "note", "Digging stages can only be marked done while every utility is marked and the locate hasn't expired."),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const loc = { ticket: tk.value.trim().slice(0, 60), requested: rq.value || null, marked: mk.value || null, expires: ex.value || null, utilities: Object.fromEntries(boxes.map((x) => [x.k, !!x.b.value])),
        cleared: Object.fromEntries(boxes.filter((x) => x.b.value === "c").map((x) => [x.k, clrOf(Lc, x.k) || mk.value || today()])) };
      if (Object.values(loc.cleared).some(Boolean) && !loc.marked) loc.marked = today(); loc.cleared = clrAll(loc);
      if (!loc.ticket && (loc.marked || loc.requested)) return C.toast("Enter the ticket number.");
      ev.currentTarget.disabled = true; const fb = C.fb, b = fb.writeBatch(C.db), until = locUntilMs(loc);
      b.set(fb.doc(C.db, "wfJobs", j.id), stamp2({ jobNumber: String(j.jobNumber), locate: loc }, !L.jobs.has(j.id)), { merge: true });
      jobStagesL(j.jobNumber).filter((s) => s.needsLocate && s.status !== "done").forEach((s) => b.update(fb.doc(C.db, "wfStages", s.id), stamp2({ locateUntilMs: until })));
      try { await b.commit(); C.closeSheet(); C.toast("Locate saved"); } catch (e) { ev.currentTarget.disabled = false; C.toast(jobErr(e), 6000); } } }, "Save"))]);
}
const PERMIT = { none: ["neutral", "Not needed"], needed: ["warn", "Needed, not applied"], applied: ["info", "Applied"], issued: ["ok", "Issued"] };
function livePermitPanel(j) {
  const P = wfJob(j).permit || { status: "none" }, k = PERMIT[P.status] || PERMIT.none;
  return panel("Building permit", { icon: "shield", action: btn("Edit", () => permitSheetL(j), "ghost", { icon: "edit" }) }, h("span", { class: "nf-badge " + k[0] }, el("i"), k[1]), kv([["Permit #", P.number || null], ["Issued", P.issued ? fmtD(P.issued) : null], ["Note", P.note || null]]));
}
function permitSheetL(j) {
  const P = wfJob(j).permit || { status: "none" }, stt = h("select", {}, ...Object.entries(PERMIT).map(([k, v]) => h("option", { value: k, selected: P.status === k }, v[1]))), num = h("input", { type: "text", value: P.number || "" }), iss = h("input", { type: "date", value: P.issued || "" }), note = h("input", { type: "text", value: P.note || "", placeholder: "e.g. City of Ottawa, pier permit" });
  C.openSheet([h("h2", { text: "Building permit · Job " + j.jobNumber }), h("div", { class: "fields" }, h("label", { class: "full" }, "Status", stt), h("label", {}, "Permit number", num), h("label", {}, "Issued", iss), h("label", { class: "full" }, "Note", note)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => { ev.currentTarget.disabled = true;
      try { await C.fb.setDoc(C.fb.doc(C.db, "wfJobs", j.id), stamp2({ jobNumber: String(j.jobNumber), permit: { status: stt.value, number: num.value.trim().slice(0, 60), issued: iss.value || null, note: note.value.trim().slice(0, 200) } }, !L.jobs.has(j.id)), { merge: true }); C.closeSheet(); C.toast("Saved"); }
      catch (e) { ev.currentTarget.disabled = false; C.toast(jobErr(e), 6000); } } }, "Save"))]);
}

// ---- Crew week: stages on crews by day, with Job Scheduling's other entries shown in grey. Drag a stage to move it.
function liveWeekTab(v) {
  if (L.jerr) return v.append(callout("danger", "lock", el("p", null, L.jerr)));
  if (!L.jOk || !L.stOk) return v.append(empty("refresh", "Loading…", ""));
  ui.lwk = ui.lwk || monday(today()); const ks = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(ui.lwk, i)), crews = crewsL(), t = today(), sched = (C.sched ? C.sched() : []) || [];
  const live = L.stages.filter((s) => s.status !== "cancelled"), on = (s, k, c) => s.crewId === c && stDays(s).includes(k);
  v.append(pageHead("Crew week", `Week of ${fmtD(ui.lwk)}. Drag a stage to another day or crew, or tap it to change the booking. Grey entries are from Job Scheduling.`,
    [btn("‹", () => { ui.lwk = addDays(ui.lwk, -7); draw(); }, "secondary"), btn("This week", () => { ui.lwk = monday(today()); draw(); }, "secondary"), btn("›", () => { ui.lwk = addDays(ui.lwk, 7); draw(); }, "secondary")]));
  if (!crews.length) return v.append(panel(null, null, empty("users", "No crews yet", "Add crews in Admin Tools › Crews.")));
  let drag = null;
  const chip = (s, k) => { const bad = s.needsLocate && s.status !== "done" && !stLocOk(s, k), c = h("div", { class: `nf-wchip s-${stState(s) === "booked" ? "confirmed" : stState(s) === "open" ? "unscheduled" : stState(s)}${bad ? " bad" : ""}`, role: "button", tabindex: "0", draggable: s.status !== "done" ? "true" : "false", title: `${s.name} · Job ${s.jobNumber}`,
      onclick: () => (s.status === "done" ? go({ type: "ljob", id: s.jobId }) : bookSheet(s)), onkeydown: (e) => { if (e.key === "Enter") c.click(); } }, h("b", {}, bad ? ico("alert") : null, `#${s.jobNumber} ${s.name}`), el("small", null, s.clientName || s.title || ""));
    c.addEventListener("dragstart", (e) => { drag = s; c.classList.add("drag"); e.dataTransfer.setData("text/plain", s.id); }); c.addEventListener("dragend", () => c.classList.remove("drag")); return c; };
  const drop = (cell, k, crewId) => { cell.addEventListener("dragover", (e) => { e.preventDefault(); cell.classList.add("over"); }); cell.addEventListener("dragleave", () => cell.classList.remove("over"));
    cell.addEventListener("drop", async (e) => { e.preventDefault(); cell.classList.remove("over"); const s = drag || L.stages.find((x) => x.id === e.dataTransfer.getData("text/plain")); drag = null; if (!s) return;
      const to = { date: k, crewId, days: s.days || 1 }, ksN = C.schedDays ? C.schedDays(k, to.days) : [k], clash = ksN.map((d) => schedAt(d, crewId)).filter((x) => x && String(x.jobNumber) !== String(s.jobNumber));
      if (clash.length && !(await uiConfirm(`Replace ${clash.map((x) => "#" + x.jobNumber + " on " + fmtD(x.date)).join(", ")} in Job Scheduling?`))) return;
      try { await bookStage(s, to); C.toast(`${s.name} → ${(crews.find((c) => c.id === crewId) || {}).name}, ${fmtD(k)}${s.needsLocate && ksN.some((d) => !stLocOk(s, d)) ? ". No valid locate that day yet" : ""}`, 4000); } catch (err) { C.toast(jobErr(err), 6000); } }); };
  const grid = h("div", { class: "nf-week" }, el("div", "nf-wk-h corner", "Crew"), ...ks.map((k) => h("div", { class: "nf-wk-h" + (k === t ? " today" : "") }, el("b", null, new Date(k + "T12:00:00").toLocaleDateString("en-CA", { weekday: "short" })), el("small", null, new Date(k + "T12:00:00").toLocaleDateString("en-CA", { month: "short", day: "numeric" })))));
  crews.forEach((c) => { grid.append(h("div", { class: "nf-wk-crew" }, ico("users"), h("div", {}, el("b", null, c.name))));
    ks.forEach((k) => { const cell = h("div", { class: "nf-wk-cell" + (k === t ? " today" : k < t ? " past" : "") }), mine = live.filter((s) => on(s, k, c.id)), other = sched.find((x) => x.date === k && x.crewId === c.id && !(x.wfStageIds || []).some((id) => mine.some((s) => s.id === id)));
      mine.forEach((s) => cell.append(chip(s, k))); if (other) cell.append(h("div", { class: "nf-wchip other", title: "From Job Scheduling" }, h("b", {}, `#${other.jobNumber || "?"}`), el("small", null, other.customer || other.note || "Job Scheduling")));
      drop(cell, k, c.id); grid.append(cell); }); });
  const pending = live.filter((s) => s.status !== "done" && !s.date && (jbById(s.jobId) || {}).status !== "completed").sort((a, b) => String(a.jobNumber).localeCompare(String(b.jobNumber), undefined, { numeric: true }) || (a.order || 0) - (b.order || 0));
  const tray = h("div", { class: "nf-tray" }, ...pending.slice(0, 60).map((s) => chip(s, ui.lwk)));
  tray.addEventListener("dragover", (e) => { e.preventDefault(); tray.classList.add("over"); }); tray.addEventListener("dragleave", () => tray.classList.remove("over"));
  tray.addEventListener("drop", async (e) => { e.preventDefault(); tray.classList.remove("over"); const s = drag; drag = null; if (s && s.date && (await uiConfirm(`Clear the booking for ${s.name} (Job ${s.jobNumber})?`))) { try { await bookStage(s, null); } catch (err) { C.toast(jobErr(err), 6000); } } });
  v.append(panel("Not booked yet", { icon: "inbox", sub: pending.length ? `${pending.length} stage${pending.length === 1 ? "" : "s"} on open jobs${pending.length > 60 ? " (first 60)" : ""}. Drag one onto a crew and day.` : "Every stage on an open job is booked." }, pending.length ? tray : null),
    panel(null, null, h("div", { class: "nf-weekwrap" }, grid)));
}

// ---- What a foreman will see on their phone (preview; crews don't have this screen until it's switched on for them).
function liveCrewTab(v) {
  if (!L.jOk || !L.stOk) return v.append(empty("refresh", "Loading…", ""));
  const crews = crewsL(); ui.lcrew = ui.lcrew || (crews[0] && crews[0].id); const t = today();
  const sel = h("select", { class: "nf-select", "aria-label": "Crew", onchange: (e) => { ui.lcrew = e.target.value; draw(); } }, ...crews.map((c) => h("option", { value: c.id, selected: c.id === ui.lcrew }, c.name)));
  v.append(pageHead("Crew phone view", "What a foreman sees for their crew. Preview for now: crews get this screen when you switch it on for them.", [sel]));
  const mine = L.stages.filter((s) => s.crewId === ui.lcrew && s.status !== "cancelled" && (s.status === "inprog" || (s.date && stDays(s).some((k) => k >= t && k <= addDays(t, 6))) || (s.status === "done" && stDays(s).includes(t))))
    .sort((a, b) => (a.date || "").localeCompare(b.date || "") || (a.order || 0) - (b.order || 0));
  if (!mine.length) return v.append(panel(null, null, empty("calendar", "Nothing booked this week", "Stages booked on this crew for the next 7 days show here.")));
  const box = h("div", { class: "nf-phone" }); v.append(box);
  mine.forEach((s) => { const cks = (s.checklistIds || []).map((cid) => ({ cid, c: ((C.ckDefs ? C.ckDefs() : []) || []).find((x) => x.id === cid), run: ckDone(s, cid) })), ks = stDays(s), now = ks.includes(t), bad = s.needsLocate && s.status !== "done" && !stLocOk(s, ks.find((k) => k >= t) || t);
    box.append(h("div", { class: "nf-pcard" + (now ? " now" : "") }, h("div", { class: "nf-pc-h" }, el("small", null, now ? "Today" : fmtD(ks.find((k) => k >= t) || s.date)), stBadge(s)),
      el("b", "nf-pc-t", `${s.name} · Job ${s.jobNumber}`), s.title ? el("small", "nf-muted", s.title) : null,
      h("div", { class: "nf-pc-rows" }, s.clientName ? h("div", {}, ico("user"), el("span", null, s.clientName)) : null, s.clientPhone ? h("a", { href: "tel:" + digits(s.clientPhone) }, ico("phone"), el("span", null, s.clientPhone)) : null, s.clientPhone ? callB(s.clientPhone) : null,
        s.address ? h("a", { href: "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(s.address), target: "_blank", rel: "noopener" }, ico("pin"), el("span", null, s.address)) : null, s.access ? h("div", {}, ico("info"), el("span", null, "Access: " + s.access)) : null),
      s.needsLocate ? (bad ? callout("danger", "alert", el("p", null, "Digging stage: no valid locate. Don't dig; call the office.")) : el("p", "nf-pc-ok", "✓ Locate valid")) : null,
      cks.length ? h("div", { class: "nf-pc-cks" }, ...cks.map((x) => h("div", { class: "nf-pc-ck" + (x.run ? " ok" : "") }, ico(x.run ? "check" : "list"), el("span", null, x.c ? x.c.name : "(checklist deleted)"),
        x.run ? el("small", null, "Done") : x.c && C.openFill && s.status !== "done" ? btn("Fill in", () => C.openFill(x.cid, runKey(s)), "secondary") : null))) : null,
      s.status === "done" ? el("p", "nf-pc-ok", `✓ Done ${fmtW(s.completedAt)}`) : stBlocker(s) ? callout("info", "lock", el("p", null, `Not ready yet: waiting on ${stLabelN(stBlocker(s))}.`)) : h("div", { class: "nf-pc-a" }, s.status === "open" && now ? btn("Start", async () => { try { await setStageStatus(s, "inprog"); } catch (e) { C.toast(jobErr(e)); } }, "secondary") : null,
        btn("Mark done", () => tryComplete(s), "primary", { icon: "check", disabled: bad })))); });
}

// ===== Live step 4: client sign-off, warranty certificates, claims linked to the warranty callbacks
const CERT_TERMS = "Covers the work listed above at the property shown, from the date the work was completed. When the property is sold, transferable items move to the new owner; the others end on the transfer date.";
const signoffOf = (j) => j && L.signoffs.get(j.id);
const warrOf = (j) => j && L.warr.get(j.id);
const callbacks = () => (C.callbacks ? C.callbacks() : []) || [];
const cbFor = (jn) => callbacks().filter((x) => String(x.po || "").trim() === String(jn).trim());
const s4Err = (e) => (String(e && e.code || e).includes("permission") ? "Firebase refused it: publish the latest rules (v79), then try again." : e.message || String(e));
// Warranty items for a job: its line items whose price book item has a warranty term in Settings › Line items.
function liveWarrantyItems(j, start) {
  return jobLines(j).filter((l) => l.qty !== 0 && l.total !== 0).map((l) => { const b = pbMatch(l.name), w = b && lextra(b.id).warranty;
    return w && w.term && w.term !== "none" ? { name: String(l.name).slice(0, 160), term: w.term, years: w.term === "years" ? Number(w.years) || 1 : 0, transferable: !!w.transferable, ends: w.term === "years" ? addYears(start, Number(w.years) || 1) : null, endedAt: null } : null; }).filter(Boolean);
}
const wStateL = (w, d) => w.status === "void" ? "void" : cbFor(w.jobNumber).some((x) => x.status !== "done") ? "claim" : w.items.some((it) => itemActive(it, d || today())) ? "active" : "expired";

// ---- Job page panel
function liveSignPanel(j) {
  const sg = signoffOf(j), w = warrOf(j), I = jobInfo(j), cbs = cbFor(j.jobNumber);
  if (!L.sgErr && (!L.sgOk || !L.wOk)) return panel("Sign-off and warranty", { icon: "shield" }, el("p", "nf-muted", "Loading…"));
  const signPart = L.sgErr ? callout("danger", "lock", el("p", null, L.sgErr)) : sg ? h("div", { class: "nf-sign one" }, sigBlock(sg, "Client signed off"), el("small", "nf-muted", `Taken by ${sg.by}${sg.stagesTotal ? ` · ${sg.stagesDone} of ${sg.stagesTotal} stages were done` : ""}`))
    : h("div", { class: "nf-signoff" }, h("p", {}, el("b", null, "Client sign-off"), el("br"), el("small", "nf-muted", "The client signs on this screen when the work is done. It's kept as signed and can't be edited.")), btn("Get client sign-off", () => liveSignoffSheet(j), "secondary", { icon: "pen" }));
  let wPart;
  if (w) wPart = h("button", { class: "nf-who", type: "button", onclick: () => go({ type: "lwarr", id: j.id }) }, ico("shield", "t-warranties"), h("span", {}, el("b", null, `Warranty ${w.number}`), el("small", null, `${w.items.length} item${w.items.length === 1 ? "" : "s"} · from ${fmtY(w.start)} · ${w.holder}`)), wBadge(w));
  else { const items = liveWarrantyItems(j, (sg && dayKey(sg.at)) || today());
    wPart = h("div", {}, items.length ? h("ul", { class: "nf-rules" }, ...items.map((it) => h("li", {}, ico("check"), el("span", null, `${it.name}: ${wtyText(it).toLowerCase()}${it.transferable ? ", transferable" : ""}`)))) : el("p", "nf-muted", "None of this job's line items has a warranty term. Set terms in Settings › Line items."),
      items.length ? h("div", { class: "nf-form-a" }, btn("Issue warranty certificate", () => issueSheet(j), sg ? "primary" : "secondary", { icon: "shield" })) : null); }
  return panel("Sign-off and warranty", { icon: "shield", sub: "Kept with the job. Nothing is sent to the client." }, signPart, el("div", "nf-label nf-gap", "Warranty"), wPart,
    cbs.length ? h("div", {}, el("div", "nf-label nf-gap", `Warranty callbacks on job ${j.jobNumber}`), ...cbs.map(cbRow)) : null);
}
const cbRow = (x) => h("button", { class: "nf-who", type: "button", onclick: () => C.openCallback && C.openCallback(x) }, ico("inbox"), h("span", {}, el("b", null, `${x.number} · ${fmtD(x.date)}`), el("small", null, x.issue || "")),
  badge(x.status === "done" ? "done" : "w_claim", x.status === "done" ? "Completed" : "Open"));
const wBadge = (w) => { const k = wStateL(w); return k === "void" ? h("span", { class: "nf-badge danger" }, el("i"), "Void") : badge("w_" + k); };

function liveSignoffSheet(j) {
  const I = jobInfo(j), ss = jobStagesL(j.jobNumber), open = ss.filter((s) => s.status !== "done"), lines = jobLines(j).filter((l) => l.qty !== 0);
  const statement = `I confirm the work at ${I.address || "the property"} is complete as described below, and the site was left clean.`;
  const f = signFields({ name: I.name && !/ (holdings|management|rentals|corp|inc|ltd)\b/i.test(I.name) ? I.name : "" });
  C.openSheet([h("h2", { text: "Client sign-off" }), open.length ? callout("warn", "info", el("p", null, `${open.length} stage${open.length === 1 ? " isn't" : "s aren't"} marked done yet: ${open.map((s) => s.name).join(", ")}.`)) : null,
    el("p", "note", statement), lines.length ? h("ul", { class: "nf-scope" }, ...lines.map((l) => h("li", {}, el("span", null, l.name), l.qty != null ? el("b", null, "× " + l.qty) : null))) : null, ...f.nodes,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const b = ev.currentTarget; const r = await f.read(); if (!r) return; b.disabled = true;
      const doc = { jobNumber: String(j.jobNumber), jobId: j.id, name: r.name.slice(0, 160), img: r.img, statement: statement.slice(0, 1000), scope: lines.slice(0, 200).map((l) => `${l.name}${l.qty != null && l.qty !== 1 ? " × " + l.qty : ""}`.slice(0, 300)),
        stagesDone: ss.length - open.length, stagesTotal: ss.length, at: Date.now(), by: whoAmI(), byUid: C.uid || "" };
      try { await C.fb.setDoc(C.fb.doc(C.db, "wfSignoffs", j.id), doc); C.closeSheet(); C.toast("Sign-off saved. Nothing was sent."); } catch (e) { b.disabled = false; C.toast(s4Err(e), 6000); } } }, "Save sign-off"))]);
}
function issueSheet(j) {
  const sg = signoffOf(j), I = jobInfo(j), start = h("input", { type: "date", value: (sg && dayKey(sg.at)) || today(), max: today() });
  const holder = h("input", { type: "text", maxlength: "160", value: (sg && sg.name) || I.name || "", placeholder: "Owner's name" }), list = h("div");
  const paint = () => { const items = liveWarrantyItems(j, start.value || today());
    fill(list, table([{ l: "Covered work" }, { l: "Term" }, { l: "Until" }], items.map((it) => ({ cells: [cellMain(it.name, it.transferable ? "Transferable" : "Not transferable"), wtyText(it), it.term === "lifetime" ? "Lifetime" : fmtY(it.ends)] })), "minmax(0,1.6fr) 90px 110px", { cls: "bare" })); };
  start.addEventListener("change", paint); paint();
  C.openSheet([h("h2", { text: `Warranty for job ${j.jobNumber}` }), !sg ? callout("warn", "info", el("p", null, "There's no client sign-off on this job yet. You can still issue it (for example for work signed on paper).")) : null,
    h("div", { class: "fields" }, h("label", {}, "Work completed on", start), h("label", {}, "Issued to", holder)), list,
    el("p", "note", "The number, job and dates can't be changed afterwards. Terms come from Settings › Line items."),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const items = liveWarrantyItems(j, start.value || today()); if (!items.length) return C.toast("No line item on this job carries a warranty.");
      if (!holder.value.trim()) return C.toast("Enter who the warranty is issued to."); const b = ev.currentTarget; b.disabled = true;
      const doc = { number: ("W-" + j.jobNumber).slice(0, 40), jobNumber: String(j.jobNumber), jobId: j.id, clientId: I.c ? I.c.id : null, propertyId: I.p ? I.p.id : null, clientName: I.name.slice(0, 160), address: I.address.slice(0, 200),
        start: start.value || today(), items, holder: holder.value.trim().slice(0, 160), transfers: [], claims: [], status: "active", voidReason: "", issuedAt: Date.now(), issuedBy: whoAmI(), issuedUid: C.uid || "", updatedAt: Date.now(), updatedBy: whoAmI() };
      try { await C.fb.setDoc(C.fb.doc(C.db, "wfWarranties", j.id), doc); C.closeSheet(); C.toast("Warranty issued. Nothing was sent."); go({ type: "lwarr", id: j.id }); } catch (e) { b.disabled = false; C.toast(s4Err(e), 6000); } } }, "Issue warranty"))]);
}

// ---- One warranty
async function updWarr(w, patch, msg) {
  try { await C.fb.updateDoc(C.fb.doc(C.db, "wfWarranties", w.id), Object.assign(patch, { updatedAt: Date.now(), updatedBy: whoAmI() })); if (msg) C.toast(msg); return true; } catch (e) { C.toast(s4Err(e), 6000); return false; }
}
function printCert(node) {
  document.body.classList.add("nf-printing"); node.classList.add("nf-print-me");
  const done = () => { document.body.classList.remove("nf-printing"); node.classList.remove("nf-print-me"); window.removeEventListener("afterprint", done); };
  window.addEventListener("afterprint", done); window.print(); setTimeout(done, 1500);
}
function liveWarrantyPage(v, w) {
  const j = jbById(w.jobId), d = today(), cbs = cbFor(w.jobNumber), open = cbs.filter((x) => x.status !== "done").length, active = w.items.filter((it) => itemActive(it, d)), sg = L.signoffs.get(w.jobId), isVoid = w.status === "void";
  const blk = (l, b, s2) => h("div", {}, el("span", "nf-label", l), el("b", null, b), s2 ? el("span", null, s2) : null);
  const cert = h("div", { class: "nf-cert" + (isVoid ? " void" : "") },
    h("div", { class: "nf-cert-top" }, ico("shield"), el("span", "nf-label", "ProCore Foundation Repair Systems"), el("h2", null, "Certificate of warranty"), el("small", null, "No. " + w.number + (isVoid ? " · VOID" : ""))),
    h("div", { class: "nf-doc-top" }, blk("Issued to", w.holder, w.transfers.length ? `Transferred from ${w.transfers[w.transfers.length - 1].from}` : "Original owner"), blk("Property", w.address || "—"), blk("Work completed", fmtY(w.start), "Job " + w.jobNumber)),
    table([{ l: "Covered work" }, { l: "Term" }, { l: "Until", cls: "hide-sm" }, { l: "Transferable", cls: "hide-sm" }], w.items.map((it) => ({ cls: itemActive(it, d) ? "" : "muted",
      cells: [cellMain(it.name, it.endedAt ? `Ended ${fmtY(it.endedAt)} at transfer (not transferable)` : !itemActive(it, d) ? "Expired" : ""), wtyText(it), it.term === "lifetime" ? "Lifetime" : fmtY(it.ends), it.transferable ? "Yes" : "No"] })), "minmax(0,1.6fr) 100px minmax(0,1fr) 110px"),
    el("p", "nf-cert-fine", (L.settings && L.settings.certTerms) || CERT_TERMS),
    h("div", { class: "nf-cert-sign" }, h("div", {}, el("span", "nf-sig-name", w.issuedBy), el("small", null, "ProCore · authorized signature")), h("div", {}, el("b", null, fmtY(dayKey(w.issuedAt))), el("small", null, "Date issued"))));
  v.append(recHead({ type: "warranties", title: `Warranty ${w.number}`, badges: [wBadge(w), w.transfers.length ? badge("transferred") : null],
    sub: [j ? h("button", { class: "nf-link", type: "button", onclick: () => go({ type: "ljob", id: j.id }) }, `Job ${w.jobNumber}`) : el("span", null, `Job ${w.jobNumber}`), w.clientId && lget(w.clientId) ? h("button", { class: "nf-link", type: "button", onclick: () => go({ type: "lclient", id: w.clientId }) }, w.clientName) : el("span", null, w.clientName), w.address ? h("span", { class: "nf-addr" }, ico("pin"), w.address) : null],
    actions: [btn("Print or save PDF", () => printCert(cert), "secondary", { icon: "file" }), !isVoid ? btn("Transfer to new owner", () => liveTransferSheet(w), "secondary", { icon: "swap", disabled: !active.some((it) => it.transferable) }) : null,
      !isVoid && C.newCallback ? btn("Log a claim", () => C.newCallback({ po: w.jobNumber, jobName: [w.clientName, w.address].filter(Boolean).join(" · ") }), "primary", { icon: "plus" }) : null],
    kpis: [["Holder", w.holder], ["Started", fmtY(w.start)], ["Covered", `${active.length} of ${w.items.length} active`], ["Claims", String(cbs.length), open ? `${open} open` : null, open ? "warn" : ""]] }));
  if (isVoid) v.append(callout("danger", "x", el("b", null, "This certificate was voided"), el("p", null, w.voidReason || "")));
  const dec = new Map((w.claims || []).map((c) => [c.callbackId, c]));
  const claims = panel("Claims", { icon: "inbox", sub: "Warranty callbacks on this job number (Admin Tools › Damage & warranty). Claims stay there; here you record whether each one was covered." },
    cbs.length ? table([{ l: "Callback" }, { l: "Status" }, { l: "Warranty decision" }], cbs.map((x) => { const c = dec.get(x.id);
      return { cells: [h("button", { class: "nf-link nf-cell", type: "button", onclick: () => C.openCallback && C.openCallback(x) }, h("span", {}, el("b", null, `${x.number} · ${fmtD(x.date)}`), el("small", null, x.issue || ""))),
        badge(x.status === "done" ? "done" : "w_claim", x.status === "done" ? "Completed" : "Open"),
        isVoid ? el("span", "nf-muted", c ? c.decision : "—") : h("span", { class: "nf-inline" }, c ? el("small", null, `${c.decision}${c.item ? " · " + c.item : ""}`) : el("small", "nf-muted", "Not decided"), btn(c ? "Change" : "Decide", () => claimDecisionSheet(w, x), "ghost"))] }; }), "minmax(0,1.4fr) 110px minmax(0,1.2fr)")
      : el("p", "nf-muted", `No warranty callbacks with job number ${w.jobNumber}.`));
  const hist = panel("Transfers", { icon: "swap" }, w.transfers.length ? h("ol", { class: "nf-feed" }, ...w.transfers.slice().reverse().map((t) => h("li", {}, el("span", null, `${t.from} → ${t.to}`), el("small", null, `${fmtY(t.date)} · by ${t.by || "?"}`)))) : el("p", "nf-muted", "Still with the original owner."));
  const signP = panel("Client sign-off", { icon: "pen" }, sg ? sigBlock(sg, "Signed off") : el("p", "nf-muted", "No sign-off on record for this job."));
  const meta = panel("Record", { icon: "info" }, kv([["Issued", `${fmtW(w.issuedAt)} by ${w.issuedBy}`], ["Last change", `${fmtW(w.updatedAt)} by ${w.updatedBy}`]]),
    !isVoid ? h("div", { class: "nf-form-a" }, btn("Void certificate", () => voidSheet(w), "ghost")) : null);
  v.append(layout([panel(null, { cls: "nf-cert-wrap" }, cert), claims], [hist, signP, meta]));
}
function liveTransferSheet(w) {
  const to = h("input", { type: "text", maxlength: "160", placeholder: "New owner's name" }), date = h("input", { type: "date", value: today() }), d = today(), moves = w.items.filter((it) => itemActive(it, d));
  C.openSheet([h("h2", { text: `Transfer warranty ${w.number}` }), el("p", "note", `From ${w.holder}. Use this when the house is sold.`), h("div", { class: "fields" }, h("label", { class: "full" }, "New owner", to), h("label", {}, "Transfer date", date)),
    h("ul", { class: "nf-rules" }, ...moves.map((it) => h("li", { class: it.transferable ? "" : "no" }, ico(it.transferable ? "check" : "x"), el("span", null, `${it.name}: ${it.transferable ? "moves to the new owner" : "ends on the transfer date"}`)))),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
      const n = to.value.trim(), on = date.value || today(); if (!n) return C.toast("Enter the new owner's name.");
      const items = w.items.map((it) => (itemActive(it, on) && !it.transferable ? Object.assign({}, it, { endedAt: on }) : it));
      if (await updWarr(w, { holder: n.slice(0, 160), items, transfers: (w.transfers || []).concat({ from: w.holder, to: n.slice(0, 160), date: on, at: Date.now(), by: whoAmI() }) }, "Transferred")) C.closeSheet(); } }, "Transfer"))]);
}
const DECISIONS = ["Covered under warranty", "Not covered: explained to the client", "Not a defect: no work needed", "Covered by a new quote"];
function claimDecisionSheet(w, x) {
  const cur = (w.claims || []).find((c) => c.callbackId === x.id) || {};
  const dsel = h("select", {}, ...DECISIONS.map((t) => h("option", { value: t, selected: cur.decision === t }, t)));
  const isel = h("select", {}, h("option", { value: "" }, "—"), ...w.items.map((it) => h("option", { value: it.name, selected: cur.item === it.name }, it.name)));
  C.openSheet([h("h2", { text: `Claim ${x.number}` }), el("p", "note", x.issue || ""), h("div", { class: "fields" }, h("label", { class: "full" }, "Decision", dsel), h("label", { class: "full" }, "Warranty item", isel)),
    el("p", "note", "The callback itself (cost, who's at fault) stays in Admin Tools and isn't changed here."),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
      const rest = (w.claims || []).filter((c) => c.callbackId !== x.id);
      if (await updWarr(w, { claims: rest.concat({ callbackId: x.id, number: x.number || "", decision: dsel.value, item: isel.value, at: Date.now(), by: whoAmI() }) }, "Saved")) C.closeSheet(); } }, "Save"))]);
}
function voidSheet(w) {
  const why = h("textarea", { rows: "2", maxlength: "300", placeholder: "Why (e.g. issued on the wrong job)" });
  C.openSheet([h("h2", { text: `Void warranty ${w.number}` }), el("p", "note", "The certificate stays on record marked VOID. It can't be un-voided or issued again for this job."), h("label", { class: "cl-notes" }, "Reason", why),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "danger confirm", type: "button", onclick: async () => {
      if (!why.value.trim()) return C.toast("Enter the reason."); if (await updWarr(w, { status: "void", voidReason: why.value.trim().slice(0, 300) }, "Voided")) C.closeSheet(); } }, "Void"))]);
}

// ---- Warranties tab
function liveWarrTab(v) {
  if (L.sgErr) return v.append(callout("danger", "lock", el("b", null, "Can't read sign-offs and warranties"), el("p", null, L.sgErr)));
  if (!L.wOk || !L.sgOk || !L.sOk || !L.jOk) return v.append(empty("refresh", "Loading warranties…", ""));
  const all = [...L.warr.values()], d = today(), st = new Map(all.map((w) => [w.id, wStateL(w, d)])); ui.lwf = ui.lwf || "all"; ui.lwn = ui.lwn || 50;
  const toIssue = [...L.signoffs.values()].filter((s) => !L.warr.has(s.jobId)).map((s) => ({ s, j: jbById(s.jobId) })).filter((x) => x.j && liveWarrantyItems(x.j, dayKey(x.s.at)).length);
  const test = { all: (w) => st.get(w.id) !== "void", active: (w) => st.get(w.id) === "active", claim: (w) => st.get(w.id) === "claim", transferred: (w) => w.transfers.length > 0 && st.get(w.id) !== "void", expired: (w) => st.get(w.id) === "expired", void: (w) => st.get(w.id) === "void" };
  v.append(pageHead("Warranties", `${all.length.toLocaleString("en-CA")} certificate${all.length === 1 ? "" : "s"} · issued from a job once the client signs off`, [btn("Certificate wording", () => certTermsSheet(), "secondary", { icon: "pen" })]));
  if (toIssue.length) v.append(panel("Signed off, warranty not issued yet", { icon: "pen" }, table([{ l: "Job" }, { l: "Signed", cls: "hide-sm" }, { l: "", cls: "chev" }],
    toIssue.map(({ s, j }) => ({ go: () => go({ type: "ljob", id: j.id }), cells: [cellMain(`${j.jobNumber}${j.title ? " · " + j.title : ""}`, s.name), fmtW(s.at), ico("chev")] })), "minmax(0,1fr) 160px 24px")));
  const search = h("label", { class: "nf-search" }, ico("search"), h("input", { type: "search", placeholder: "Search by holder, number, job # or address", value: ui.lwq || "" })), box = h("div");
  const filters = h("div", { class: "nf-seg nf-filter", role: "tablist" }, ...[["all", "All"], ["active", "Active"], ["claim", "Claim open"], ["transferred", "Transferred"], ["expired", "Expired"], ["void", "Void"]].map(([k, l]) =>
    h("button", { type: "button", role: "tab", "aria-selected": String(ui.lwf === k), class: ui.lwf === k ? "on" : "", onclick: () => { ui.lwf = k; ui.lwn = 50; draw(); } }, l, el("span", "nf-count", all.filter(test[k]).length.toLocaleString("en-CA")))));
  const paint = () => { const q = (ui.lwq || "").toLowerCase().trim();
    const list = all.filter((w) => test[ui.lwf](w) && (!q || hit([w.number, w.holder, w.clientName, w.address, w.jobNumber], q))).sort((a, b) => b.start.localeCompare(a.start) || b.issuedAt - a.issuedAt), shown = list.slice(0, ui.lwn);
    fill(box, list.length ? table([{ l: "Warranty" }, { l: "Covers", cls: "hide-sm" }, { l: "Started", cls: "hide-sm" }, { l: "Status" }, { l: "", cls: "chev" }],
      shown.map((w) => ({ go: () => go({ type: "lwarr", id: w.id }), cells: [cellMain(`${w.number} · ${w.holder}`, w.address || ""), el("small", null, w.items.map((it) => `${it.name} (${wtyText(it).toLowerCase()})`).join(", ")), fmtY(w.start), h("span", { class: "nf-inline" }, wBadge(w), w.transfers.length ? badge("transferred") : null), ico("chev")] })),
      "minmax(0,1.3fr) minmax(0,1.6fr) 130px 190px 24px") : empty("shield", all.length ? "No warranties match" : "No warranties yet", all.length ? "Try another name, number or filter." : "Open a job, get the client's sign-off, then issue the warranty."),
      list.length > shown.length ? h("div", { class: "nf-more" }, el("span", null, `Showing ${shown.length} of ${list.length}`), btn("Show 50 more", () => { ui.lwn += 50; paint(); }, "secondary")) : null); };
  search.querySelector("input").addEventListener("input", (e) => { ui.lwq = e.target.value; ui.lwn = 50; paint(); });
  v.append(panel(null, null, h("div", { class: "nf-listbar" }, search, filters), box)); paint();
}
function certTermsSheet() {
  if (!L.settings) return C.toast("Set up the settings first.");
  const t = h("textarea", { rows: "5", maxlength: "2000" }); t.value = L.settings.certTerms || CERT_TERMS;
  C.openSheet([h("h2", { text: "Certificate wording" }), el("p", "note", "The small print on every warranty certificate, including ones already issued."), h("label", { class: "cl-notes" }, "Wording", t),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: () => { t.value = CERT_TERMS; } }, "Use the default"), h("button", { class: "primary", type: "button", onclick: () => { const x = t.value.trim(); C.closeSheet(); saveSettings((s) => { s.certTerms = x === CERT_TERMS ? "" : x.slice(0, 2000); }); } }, "Save"))]);
}

// ===== Live step 5: quotes, change orders, invoices, payments, follow-ups. Nothing is sent to clients and nothing goes to Jobber.
const NUM0 = { quote: 1001, invoice: 1001, co: 1 };
const b5Err = (e) => quota(e) ? QUOTA_MSG : (String(e && e.code || e).includes("permission") ? "Firebase refused it: publish the latest rules (v80), then try again." : e.message || String(e));
const qL = (q) => `Quote #${q.number}`, iL = (i) => i.number ? `Invoice #${i.number}` : "Draft invoice", coL = (c) => `Change order #${c.number}`;
const qCur = (q) => q.versions[q.versions.length - 1];
const qSums = (q) => q.approved || quoteSums(qCur(q).lines);
const qById = (id) => L.quotes.find((q) => q.id === id);
const invById = (id) => L.invs.find((i) => i.id === id);
const jobQuote = (j) => j && (L.quotes.find((q) => q.jobId === j.id) || qById(wfJob(j).quoteId));
const jobCOs = (j) => L.cos.filter((c) => c.jobId === j.id && c.status !== "void").sort((a, b) => a.number - b.number);
const coSum = (c) => r2(c.lines.reduce((n, l) => n + (lineTotal(l) || 0), 0));
const jobBudget = (j) => r2((Number(j.value) || 0) + jobCOs(j).filter((c) => c.status === "approved").reduce((n, c) => n + coSum(c), 0));
const jobInvs = (j) => L.invs.filter((i) => i.jobId === j.id && i.status !== "void");
const invSub = (i) => r2(i.lines.reduce((n, l) => n + (Number(l.amount) || 0), 0));
const jobBilled = (j) => r2((Number(wfJob(j).billedBefore) || 0) + jobInvs(j).reduce((n, i) => n + invSub(i), 0));
const okPays = () => L.pays.filter((p) => p.status !== "void");
const depositOf = (q) => q && okPays().find((p) => p.kind === "deposit" && p.quoteId === q.id);
const depLeft = (p) => p ? r2(p.amount - L.invs.filter((i) => i.status !== "void").reduce((n, i) => n + (i.depositApplied || []).filter((d) => d.paymentId === p.id).reduce((m, d) => m + d.amount, 0), 0)) : 0;
function invBal(i) {
  const ok = new Set(okPays().map((p) => p.id)), dep = r2((i.depositApplied || []).filter((d) => ok.has(d.paymentId)).reduce((n, d) => n + d.amount, 0));
  const paid = r2(okPays().filter((p) => p.kind === "payment" && p.invoiceId === i.id).reduce((n, p) => n + p.amount, 0));
  return { dep, paid, due: r2(i.total - dep - paid) };
}
const invStateL = (i) => i.status === "void" ? "void" : i.status === "draft" ? "invdraft" : invBal(i).due <= 0 ? "paid" : "issued";
const invBadge = (i) => invStateL(i) === "void" ? h("span", { class: "nf-badge danger" }, el("i"), "Void") : badge(invStateL(i));
const qBadge = (q) => q.status === "declined" ? badge("closed", "Declined") : badge(q.status);
// Bigger number for a counter, in one transaction so two people never get the same one.
async function nextNumber(kind, then) {
  const fb = C.fb, r = fb.doc(C.db, "wfCounters", "main");
  return fb.runTransaction(C.db, async (tx) => { const s = await tx.get(r), cur = s.exists() ? s.data()[kind] : null, n = cur != null ? cur + 1 : NUM0[kind];
    tx.set(r, { [kind]: n, updatedAt: Date.now(), updatedBy: whoAmI() }, { merge: true }); if (then) then(tx, n); return n; });
}
const nextJobNumber = () => { const ns = liveJobs().map((j) => String(j.jobNumber || "")).filter((n) => /^\d+$/.test(n)).map(Number); return String(ns.length ? Math.max(...ns) + 1 : 1001); };
const clean = (lines) => lines.filter((l) => String(l.name || "").trim()).slice(0, 150).map((l) => ({ id: l.id || nid("l"), pbId: l.pbId || "", name: String(l.name).trim().slice(0, 200), desc: String(l.desc || "").slice(0, 1000), qty: l.qty == null ? null : Number(l.qty), unit: l.unit == null ? null : Number(l.unit), per: perOf(l), total: lineTotal(l), optional: !!l.optional }));

// ---- Line editor (quotes and change orders): the price book at today's price, or a line typed in
function lineEditor(start, o) {
  const lines = clone(start || []), list = h("div", { class: "nf-edit" }), sum = h("div", { class: "nf-edit-sum" }), count = el("span", "nf-count");
  const paintSum = () => { const s = quoteSums(lines); fill(sum, totals([["Subtotal", $m(s.subtotal)], [`HST (${TAX}%)`, $m(s.tax)], ["Total", $m(s.total), "grand"]])); count.textContent = String(lines.filter((l) => String(l.name || "").trim()).length); };
  const num = (v, label, set, ph, pre) => h("label", { class: "nf-ef" }, el("span", "nf-ef-l", label), h("span", { class: "nf-ef-in" + (pre ? " pre" : "") }, pre ? el("i", null, pre) : null,
    h("input", { type: "number", inputmode: "decimal", value: v ?? "", step: "any", "aria-label": label, placeholder: ph || "", oninput: (e) => set(e.target.value === "" ? null : Number(e.target.value)) })));
  const paint = (focusLast) => {
    fill(list, lines.length ? h("div", { class: "nf-edit-row nf-ln nf-edit-h" }, el("span", null, "Item"), el("span", null, "Qty"), el("span", null, "Per"), el("span", null, "Price per"), el("span", null, "Line total"), el("span", null, "")) : el("p", "nf-edit-none", "No lines yet. Search the price book below, or type a line."),
      ...lines.map((l, i) => { const tot = el("b", "nf-edit-tot"), upd = () => { const t = lineTotal(l); tot.textContent = t == null ? "—" : $m(t); paintSum(); };
        const r = h("div", { class: "nf-edit-row nf-ln" + (l.pbId ? " pb" : "") },
          h("label", { class: "nf-ef nf-ef-name" }, el("span", "nf-ef-l", "Item"), h("input", { type: "text", value: l.name, "aria-label": "Item", placeholder: "What's the work?", oninput: (e) => { l.name = e.target.value; paintSum(); } })),
          num(l.qty, "Qty", (v) => { l.qty = v; l.total = null; upd(); }, "Qty"),
          h("label", { class: "nf-ef" }, el("span", "nf-ef-l", "Per"), h("select", { "aria-label": "Priced per", onchange: (e) => { l.per = e.target.value; } }, ...PERS.map(([k, t]) => h("option", { value: k, selected: perOf(l) === k }, t)))),
          num(l.unit, "Price per", (v) => { l.unit = v; l.total = null; upd(); }, "0.00", "$"),
          h("div", { class: "nf-ef nf-ef-tot" }, el("span", "nf-ef-l", "Line total"), tot),
          h("div", { class: "nf-ef-acts" }, o && o.optional ? h("label", { class: "nf-ef-opt" }, h("input", { type: "checkbox", checked: l.optional, onchange: (e) => { l.optional = e.target.checked; paintSum(); } }), el("span", null, "Optional")) : null,
            h("button", { class: "nf-ef-x", type: "button", "aria-label": "Remove " + (l.name || "line"), title: "Remove", onclick: () => { lines.splice(i, 1); paint(); } }, ico("x"))));
        upd(); return r; }));
    paintSum();
    if (focusLast) { const rows = list.querySelectorAll(".nf-ln:not(.nf-edit-h)"), last = rows[rows.length - 1]; if (last) { last.classList.add("added"); last.scrollIntoView({ block: "nearest", behavior: "smooth" }); const q = last.querySelector(focusLast === "name" ? "input[type=text]" : "input[aria-label=Qty]"); if (q) setTimeout(() => { q.focus(); if (q.select) q.select(); }, 250); } }
  };
  const addPb = (b, qty) => { lines.push({ id: nid("l"), pbId: b.id, name: b.name || "", desc: b.desc || "", qty: qty || 1, unit: b.price != null ? Number(b.price) : null, per: b.per || "", total: null, optional: false }); };
  // The price book: a search box and a list you tap (name, description, price per).
  const all = pbList().slice().sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true }));
  const cats = [...new Set(all.map((b) => b.category).filter(Boolean))].sort();
  let cat = "";
  const q = h("input", { type: "search", class: "nf-pbp-q", placeholder: all.length ? `Search ${all.length} price book items…` : "The price book is empty", autocomplete: "off", "aria-label": "Search the price book", enterkeyhint: "search" });
  const res = h("div", { class: "nf-pbp-list", role: "list" });
  const chips = cats.length > 1 ? h("div", { class: "nf-pbp-cats" }) : null;
  const drawChips = () => chips && fill(chips, ...[["", "All"]].concat(cats.map((c) => [c, c])).map(([k, t]) => h("button", { type: "button", class: "nf-pbp-cat" + (cat === k ? " on" : ""), "aria-pressed": String(cat === k), onclick: () => { cat = k; drawChips(); draw(); } }, t)));
  const draw = () => { const ws = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = all.filter((b) => (!cat || b.category === cat) && hit([b.name, b.desc, b.category], ws.join(" ")));
    fill(res, ...hits.slice(0, 80).map((b) => h("button", { type: "button", class: "nf-pbp-item", role: "listitem", onclick: (e) => { addPb(b); paint("qty"); const t = e.currentTarget; t.classList.add("hit"); setTimeout(() => t.classList.remove("hit"), 700); } },
        b.thumb ? h("img", { src: b.thumb, alt: "", loading: "lazy" }) : h("span", { class: "nf-pbp-ic" }, ico("receipt")),
        h("span", { class: "nf-pbp-t" }, el("b", null, b.name || "(no name)"), h("small", {}, b.category || "", b.category && b.desc ? el("span", "nf-pbp-d", " · " + b.desc) : b.desc ? el("span", "nf-pbp-d", b.desc) : null, !b.category && !b.desc ? " " : null),
          b.desc ? h("span", { class: "nf-pbp-more" }, h("span", {}, el("span", "nf-pbp-more-k", "Description"), el("span", null, b.desc))) : null),
        h("span", { class: "nf-pbp-p" }, el("b", null, b.price != null ? $m(b.price) : "—"), b.per && b.per !== "lump" ? el("small", null, "per " + (PERS.find((x) => x[0] === b.per) || ["", b.per])[1]) : null),
        h("span", { class: "nf-pbp-add", "aria-hidden": "true" }, ico("plus")))),
      hits.length > 80 ? el("p", "nf-muted", `${hits.length - 80} more. Keep typing to narrow it down.`) : null,
      !hits.length ? el("p", "nf-muted nf-pbp-none", all.length ? "Nothing matches. Try another word, or type a line." : "Add items under Admin Tools › Price book.") : null); };
  q.addEventListener("input", draw); drawChips(); draw();
  const wts = ((L.settings && L.settings.workTypes) || []).filter((w) => w.items && w.items.length);
  const tpl = wts.length ? h("select", { "aria-label": "Start from a template", class: "nf-edit-tpl" }, h("option", { value: "" }, "Add a work type's lines…"), ...wts.map((w) => h("option", { value: w.id }, `${w.name} (${w.items.length})`))) : null;
  if (tpl) tpl.addEventListener("change", () => { const w = wts.find((x) => x.id === tpl.value); tpl.value = ""; if (!w) return;
    w.items.forEach((it) => { const b = pbList().find((x) => x.id === it.itemId); if (b) addPb(b, Number(it.qty) || 1); }); paint(); });
  const custom = btn("Type a line", () => { lines.push({ id: nid("l"), pbId: "", name: "", desc: "", qty: 1, unit: null, per: "", total: null, optional: false }); paint("name"); }, "secondary", { icon: "pen" });
  paint();
  const picker = h("section", { class: "nf-pbp" }, h("div", { class: "nf-pbp-h" }, el("b", null, "Add from the price book"), el("small", null, "Today's prices · tap to add")), h("div", { class: "nf-pbp-search" }, ico("search"), q), chips, res,
    h("div", { class: "nf-edit-add" }, custom, tpl));
  return { nodes: [h("div", { class: "nf-edit-lh" }, el("b", null, "Lines"), count), list, picker, sum], get: () => clean(lines) };
}

// ---- Quotes
function newQuoteSheet(c0) {
  const cs = L.clients.filter((c) => !c.mergedInto).sort((a, b) => a.name.localeCompare(b.name));
  const who = h("select", {}, h("option", { value: "" }, "Pick the client…"), h("option", { value: "__new" }, "+ New client (not in the list yet)"), ...cs.map((c) => h("option", { value: c.id, selected: c0 && c.id === c0.id }, c.name + (c.phone ? " · " + c.phone : ""))));
  const prop = h("select", {}), title = h("input", { type: "text", maxlength: "160", placeholder: "e.g. Piers on the north wall" });
  // A new client is added with the quote (v106): name, contact and where the work is.
  const nm = h("input", { type: "text", maxlength: "160" }), phone = h("input", { type: "tel" }), email = h("input", { type: "email" }), src = lsourceSelect(""), street = h("input", { type: "text" }), city = h("input", { type: "text", value: "Ottawa" });
  const dw = liveDupes(() => ({ name: nm.value, phone: phone.value, email: email.value, street: street.value })); [nm, phone, email, street].forEach((x) => x.addEventListener("input", dw.kick));
  const newBox = h("div", { class: "fields", hidden: true }, el("div", "section-title full", "New client"), h("label", { class: "full" }, "Name", nm), h("label", {}, "Phone", phone), h("label", {}, "Email", email),
    h("label", { class: "full" }, "How they heard about us", src), h("label", { class: "full" }, "Street (where the work is)", street), h("label", {}, "City", city), h("div", { class: "full" }, dw.box));
  const propLab = h("label", { class: "full" }, "Property", prop);
  const fillProps = () => { const isNew = who.value === "__new"; newBox.hidden = !isNew; propLab.hidden = isNew; if (isNew) { setTimeout(() => nm.focus(), 50); return; }
    const ps = (lix().props.get(who.value) || []); fill(prop, ...ps.map((p) => h("option", { value: p.id }, [p.label, p.street].filter(Boolean).join(" · "))), h("option", { value: "" }, ps.length ? "No property" : "No property yet (add one on the client)")); };
  who.addEventListener("change", fillProps); fillProps();
  C.openSheet([h("h2", { text: "New quote" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Client", who)), newBox, h("div", { class: "fields" }, propLab, h("label", { class: "full" }, "Title", title)),
    el("p", "note", "You add the line items next. Nothing is sent to the client."),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const b = ev.currentTarget, fb = C.fb; let c, p;
      if (who.value === "__new") {
        if (!nm.value.trim()) return C.toast("Enter the client's name.");
        const d = dw.list(); if (d.length && !(await uiConfirm(`This may already be a client: ${d.slice(0, 3).map((x) => `${x.c.name} (${x.why.join(", ")})`).join("; ")}.\n\nAdd a new client anyway?`))) return;
        b.disabled = true; const bt = fb.writeBatch(C.db), cr = fb.doc(fb.collection(C.db, "wfClients"));
        c = stamp({ name: nm.value.trim().slice(0, 160), phone: phone.value.trim(), email: email.value.trim(), billing: { street: "", city: "", postal: "" }, leadSource: src.value, jobNumbers: [], source: "manual" }, true); bt.set(cr, c); c = Object.assign({ id: cr.id }, c);
        if (street.value.trim()) { const pr = fb.doc(fb.collection(C.db, "wfProperties")); p = stamp({ clientId: cr.id, label: "", street: street.value.trim(), city: city.value.trim(), postal: "", access: "", jobNumbers: [], source: "manual" }, true); bt.set(pr, p); p = Object.assign({ id: pr.id }, p); }
        try { await bt.commit(); } catch (e) { b.disabled = false; return C.toast(b5Err(e), 6000); }
      } else { c = lget(who.value); if (!c) return C.toast("Pick the client."); p = (lix().props.get(c.id) || []).find((x) => x.id === prop.value); b.disabled = true; }
      try { const n = await nextNumber("quote"), r = fb.doc(fb.collection(C.db, "wfQuotes"));
        await fb.setDoc(r, stamp2({ number: n, clientId: c.id, propertyId: p ? p.id : null, clientName: c.name.slice(0, 160), address: p ? [p.street, p.city].filter(Boolean).join(", ").slice(0, 200) : "", title: title.value.trim().slice(0, 160) || "Quote",
          status: "draft", versions: [{ v: 1, at: Date.now(), by: whoAmI(), lines: [] }], approved: null, sentAt: null, changeNote: "", jobId: null, jobNumber: null }, true));
        C.closeSheet(); go({ type: "lquote", id: r.id }); const q = { id: r.id, number: n, versions: [{ v: 1, lines: [] }] }; setTimeout(() => editLinesSheet(qById(r.id) || q), 300);
      } catch (e) { b.disabled = false; C.toast(b5Err(e), 6000); } } }, "Create quote"))]);
}
async function updQuote(q, patch, msg) { try { await C.fb.updateDoc(C.fb.doc(C.db, "wfQuotes", q.id), stamp2(patch)); if (msg) C.toast(msg); return true; } catch (e) { C.toast(b5Err(e), 6000); return false; } }
function editLinesSheet(q) {
  const ed = lineEditor(qCur(q).lines, { optional: true });
  C.openSheet([h("h2", { text: `${qL(q)} · line items` }), el("p", "note", "Each save keeps a new version; earlier versions stay on the quote."), ...ed.nodes,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
      const lines = ed.get(), fresh = qById(q.id) || q; if (fresh.approved) return C.toast("This quote is approved. New scope goes on a change order.");
      const first = fresh.versions.length === 1 && !fresh.versions[0].lines.length;   // the empty version a new quote starts with is filled in, not kept
      if (await updQuote(fresh, { versions: first ? [{ v: 1, at: Date.now(), by: whoAmI(), lines }] : fresh.versions.concat({ v: fresh.versions.length + 1, at: Date.now(), by: whoAmI(), lines }), status: "draft" }, "Saved")) C.closeSheet(); } }, "Save version"))]);
}
function approveQuoteSheet(q) {
  const ver = qCur(q), sf = signFields({ name: q.clientName }), dep = h("input", { type: "number", value: "30", min: "0", max: "100", step: "any" });
  const opts = ver.lines.filter((l) => l.optional).map((l) => ({ l, box: h("input", { type: "checkbox" }) }));
  C.openSheet([h("h2", { text: `Approve ${qL(q)} v${ver.v}` }), opts.length ? el("div", "section-title", "Optional items the client accepted") : null, ...opts.map((o) => h("label", { class: "check" }, o.box, ` ${o.l.name} · ${$m(lineTotal(o.l))}`)),
    h("div", { class: "fields" }, h("label", {}, "Deposit %", dep)), el("div", "section-title", "Client signature"), ...sf.nodes, el("p", "note", "Approving locks this version: lines, accepted options, tax, signature and deposit can't be changed after."),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => { const sg = await sf.read(); if (!sg) return;
      const acc = new Set(opts.filter((o) => o.box.checked).map((o) => o.l.id)), lines = ver.lines.map((l) => Object.assign({}, l, { accepted: !l.optional || acc.has(l.id) })), s = quoteSums(lines, true), pct = Math.min(100, Math.max(0, Number(dep.value) || 0));
      const approved = { v: ver.v, at: Date.now(), lines, subtotal: s.subtotal, tax: s.tax, total: s.total, signature: { name: sg.name.slice(0, 160), img: sg.img, at: Date.now() }, deposit: { pct, amount: r2(s.total * pct / 100) }, by: whoAmI() };
      if (await updQuote(q, { status: "approved", approved }, "Approved. Nothing was sent.")) C.closeSheet(); } }, "Approve"))]);
}
function convertQuoteSheet(q) {
  const lines = q.approved.lines.filter((l) => l.accepted && (lineTotal(l) || 0) !== 0), c = lget(q.clientId) || {}, p = L.props.find((x) => x.id === q.propertyId);
  const num = h("input", { type: "text", maxlength: "40", value: nextJobNumber() }), title = h("input", { type: "text", maxlength: "160", value: q.title || "" }), type = h("input", { type: "text", maxlength: "80", placeholder: "e.g. Piering", value: (workTypesFor(L.settings, lines.map((l) => l.name).join(" "))[0] || {}).name || "" });
  C.openSheet([h("h2", { text: `Make a job from ${qL(q)}` }), el("p", "note", "Adds the job to the Job List with these line items at the approved prices. The quote is then locked; new scope goes on a change order."),
    h("div", { class: "fields" }, h("label", {}, "Job number", num), h("label", {}, "Type of job", type), h("label", { class: "full" }, "Title", title)),
    table(LINE_COLS, lineRows(lines, false), LINE_TPL, { cls: "bare", foot: ["Job value (before tax)", "", "", $m(q.approved.subtotal)] }),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const n = num.value.trim(); if (!n) return C.toast("Enter the job number."); if (liveJobs().some((j) => String(j.jobNumber).trim().toLowerCase() === n.toLowerCase())) return C.toast(`Job ${n} is already in the Job List.`);
      const b = ev.currentTarget; b.disabled = true;
      try { const fb = C.fb, bt = fb.writeBatch(C.db), now = Date.now();
        const data = { jobNumber: n, customer: q.clientName, address: q.address || "", street: (q.address || "").split(",")[0].trim(), type: type.value.trim(), value: q.approved.subtotal, soldDate: today(), crewIds: [], status: "open", completedDate: null, cancelledDate: null,
          notes: `From Workflow ${qL(q)}`, title: title.value.trim(), clientPhone: c.phone || "", clientEmail: c.email || "", leadSource: c.leadSource || "", updatedAt: now,
          items: lines.map((l) => ({ pbId: l.pbId || "", name: l.name, desc: l.desc || "", qty: l.qty ?? null, unit: l.unit ?? null, total: lineTotal(l), priceFrom: "quote" })), itemsAt: now, itemsSource: "edited", itemsBy: whoAmI(), lineItems: lines.map((l) => l.name) };
        const jid = C.addJob(bt, data);
        bt.update(fb.doc(C.db, "wfQuotes", q.id), stamp2({ status: "converted", jobId: jid, jobNumber: n, convertedAt: now }));
        bt.set(fb.doc(C.db, "wfJobs", jid), stamp2({ jobNumber: n, quoteId: q.id }, true), { merge: true });
        if (c.id) bt.update(fb.doc(C.db, "wfClients", c.id), stamp2({ jobNumbers: union(c.jobNumbers, [n]) }));
        if (p) bt.update(fb.doc(C.db, "wfProperties", p.id), stamp2({ jobNumbers: union(p.jobNumbers, [n]) }));
        await bt.commit(); C.closeSheet(); C.toast(`Job ${n} added to the Job List`); ui.stack = [{ type: "ljob", id: jid }]; ui.ltab = "ljobs"; draw();
      } catch (e) { b.disabled = false; C.toast(b5Err(e), 6000); } } }, "Create job"))]);
}
function liveQuotePage(v, q) {
  const locked = !!q.approved, ver = qCur(q), shown = q.approved ? q.approved.lines : ver.lines, sums = qSums(q), dep = depositOf(q), j = q.jobId && jbById(q.jobId), acts = [];
  if (!locked && q.status !== "declined") acts.push(btn(q.status === "changes" ? "New version" : "Edit lines", () => editLinesSheet(q), "secondary", { icon: "edit" }));
  if (q.status === "draft" || q.status === "changes") acts.push(btn("Mark as sent", () => updQuote(q, { status: "sent", sentAt: Date.now() }, "Marked as sent. Nothing was emailed."), "primary", { disabled: !ver.lines.length }));
  if (q.status === "sent") acts.push(btn("Client wants changes", async () => { const n = (await uiPrompt("What changes did the client ask for?")); if (n) updQuote(q, { status: "changes", changeNote: n.slice(0, 1000) }); }, "secondary"), btn("Mark approved", () => approveQuoteSheet(q), "primary", { icon: "check" }));
  if (q.status === "approved") { if (!dep && q.approved.deposit.amount > 0) acts.push(btn("Record deposit", () => paymentSheet({ kind: "deposit", quote: q, amount: q.approved.deposit.amount }), "secondary", { icon: "dollar" })); acts.push(btn("Make the job", () => convertQuoteSheet(q), "primary", { icon: "brief" })); }
  if (!locked && q.status !== "declined") acts.push(btn("Declined", async () => { const n = (await uiPrompt("Why did the client decline? (optional)", "")); if (n !== null) updQuote(q, { status: "declined", changeNote: n.slice(0, 1000) }); }, "ghost"));
  acts.push(btn("Print or save PDF", () => printCert(v.querySelector(".nf-doc")), "ghost", { icon: "file" }));
  v.append(recHead({ type: "quotes", title: qL(q), eyebrow: "Quote · " + (q.title || ""), badges: [qBadge(q), el("span", "nf-ver", q.approved ? `v${q.approved.v} approved` : `v${ver.v}`)], sub: whereL(q), actions: acts,
    kpis: [["Total", $m(sums.total)], ["Subtotal", $m(sums.subtotal)], ["Deposit", q.approved ? $m(q.approved.deposit.amount) : "—", q.approved ? `${q.approved.deposit.pct}% · ${dep ? "received" : "not received"}` : null, q.approved && !dep && q.approved.deposit.amount > 0 ? "warn" : ""], ["Job", j ? String(j.jobNumber) : "Not made yet"]] }));
  const main = [];
  if ((q.status === "changes" || q.status === "declined") && q.changeNote) main.push(callout("warn", "msg", el("b", null, q.status === "declined" ? "Declined" : "Client asked for changes"), el("p", null, q.changeNote)));
  const c = lget(q.clientId) || { billing: {} };
  const doc = h("div", { class: "nf-doc" }, h("div", { class: "nf-doc-brand" }, el("b", null, "ProCore Foundation Repair Systems"), el("span", null, `${qL(q)}${q.title ? " · " + q.title : ""}`)),
    h("div", { class: "nf-doc-top" }, h("div", {}, el("span", "nf-label", "Prepared for"), el("b", null, q.clientName), el("span", null, [c.phone, c.email].filter(Boolean).join(" · "))), h("div", {}, el("span", "nf-label", "Property"), el("b", null, q.address || "—")),
      h("div", {}, el("span", "nf-label", q.approved ? "Approved" : "Date"), el("b", null, fmtY(dayKey(q.approved ? q.approved.at : ver.at))))),
    shown.length ? table(LINE_COLS, lineRows(shown, !!q.approved), LINE_TPL) : empty("file", "No line items yet", "Add items from the price book.", btn("Edit lines", () => editLinesSheet(q), "primary", { icon: "plus" })),
    shown.length ? totals([["Subtotal", $m(sums.subtotal)], [`HST (${TAX}%)`, $m(sums.tax)], ["Total", $m(sums.total), "grand"], q.approved && q.approved.deposit.amount ? [`Deposit (${q.approved.deposit.pct}%)`, $m(q.approved.deposit.amount)] : null]) : null,
    q.approved ? h("div", { class: "nf-sign one" }, sigBlock(q.approved.signature, "Approved")) : null);
  main.push(panel("Quote", { icon: "file", sub: q.approved ? `Approved version v${q.approved.v}. Locked at the approved prices.` : `Draft version v${ver.v}. Prices from the price book when each line was added.`, action: q.approved ? h("span", { class: "nf-lock" }, ico("lock"), "Locked") : null }, doc));
  if (q.approved) main.push(panel("Approval", { icon: "check" }, kv([["Signed by", `${q.approved.signature.name} · ${fmtW(q.approved.at)}`], ["Accepted options", q.approved.lines.filter((l) => l.optional && l.accepted).map((l) => l.name).join(", ") || "None"], ["Declined options", q.approved.lines.filter((l) => l.optional && !l.accepted).map((l) => l.name).join(", ") || "None"],
    ["Deposit", `${q.approved.deposit.pct}% · ${$m(q.approved.deposit.amount)}`], ["Deposit received", dep ? `${$m(dep.amount)} on ${fmtY(dep.date)} (${dep.method}) · ${$m(depLeft(dep))} not applied to an invoice yet` : "Not yet"]]),
    dep ? h("div", { class: "nf-form-a" }, btn("Void deposit", () => voidPaySheet(dep), "ghost")) : null));
  v.append(layout(main, [liveTracker({ quote: q, job: j }), panel("Versions", { icon: "clock" }, h("ol", { class: "nf-feed" }, ...q.versions.slice().reverse().map((x) => h("li", {}, el("span", null, `Version ${x.v}${q.approved && q.approved.v === x.v ? " · approved" : ""}`), el("small", null, `${x.lines.length} lines · ${$m(quoteSums(x.lines).total)} · ${fmtW(x.at)}${x.by ? " · " + x.by : ""}`))))), sideClientL(q)]));
}
const whereL = (x) => [x.clientId && lget(x.clientId) ? h("button", { class: "nf-link", type: "button", onclick: () => go({ type: "lclient", id: x.clientId }) }, x.clientName) : el("span", null, x.clientName || ""), x.address ? h("span", { class: "nf-addr" }, ico("pin"), x.address) : null];
function sideClientL(x) {
  const c = lget(x.clientId), p = L.props.find((y) => y.id === x.propertyId); if (!c) return null;
  return panel("Client", { icon: "user" }, h("button", { class: "nf-who", type: "button", onclick: () => go({ type: "lclient", id: c.id }) }, avatar(c.name), h("span", {}, el("b", null, c.name), el("small", null, c.phone || ""))),
    p ? h("div", { class: "nf-site" }, el("span", "nf-label", "Service property"), el("b", null, p.label || p.street), el("span", null, [p.street, p.city].filter(Boolean).join(", ")), p.access ? el("small", null, "Access: " + p.access) : null) : null);
}
// Where a record came from and what it led to: quote → job → stages → invoices.
function liveTracker({ quote, job }) {
  const q = quote || jobQuote(job), j = job || (q && q.jobId && jbById(q.jobId)), steps = [], cur = quote ? "q" : "j";
  const node = (k, onclick, title, meta, b) => h("button", { class: "nf-step-rec" + (k === cur ? " cur" : ""), type: "button", onclick: k === cur ? null : onclick }, h("span", {}, el("b", null, title), meta ? el("small", null, meta) : null), b || null);
  const step = (t, label, kids, none) => steps.push(h("li", { class: "nf-step" + (kids.length ? " has" : "") }, ico(TYPE[t][1], "nf-step-ic t-" + t), h("div", { class: "nf-step-b" }, el("span", "nf-step-l", label), ...(kids.length ? kids : [el("small", "nf-step-none", none)]))));
  step("quotes", "Quote", q ? [node("q", () => go({ type: "lquote", id: q.id }), qL(q), $m(qSums(q).total), qBadge(q))] : [], j ? "Came from Jobber" : "None");
  step("jobs", "Job", j ? [node("j", () => go({ type: "ljob", id: j.id }), `Job ${j.jobNumber}`, `${j.title || ""} · ${$m(jobBudget(j))}`)] : [], "Not made yet");
  const ss = j ? jobStagesL(j.jobNumber) : [];
  step("visits", `Stages${ss.length ? ` · ${ss.filter((s) => s.status === "done").length} of ${ss.length} done` : ""}`, ss.slice(0, 8).map((s) => node("s" + s.id, () => go({ type: "ljob", id: j.id }), s.name, s.date ? `${fmtD(s.date)}${s.crewName ? " · " + s.crewName : ""}` : "Not booked", stBadge(s))), "No stages yet");
  const is = j ? jobInvs(j) : [];
  step("invoices", "Invoices", is.map((i) => node("i" + i.id, () => go({ type: "linv", id: i.id }), iL(i), `${i.kind === "final" ? "Final" : i.kind === "progress" ? "Progress" : "Invoice"} · ${$m(i.total)}`, invBadge(i))), "Nothing billed yet");
  return panel("Workflow", { icon: "columns", sub: "Where this came from and what it led to" }, h("ol", { class: "nf-steps" }, ...steps));
}

// ---- Change orders (separate from the crews' change order requests in Onsite Tools)
function coSheetL(j, co) {
  const ed = lineEditor(co ? co.lines : []), title = h("input", { type: "text", maxlength: "160", value: co ? co.title || "" : "", placeholder: "e.g. Two extra piers at the corner" });
  C.openSheet([h("h2", { text: co ? `${coL(co)} · job ${j.jobNumber}` : `New change order · job ${j.jobNumber}` }), el("p", "note", "New scope on this job. The approved quote and the Job List line items aren't changed; once signed, it adds to what this job can be billed."),
    h("div", { class: "fields" }, h("label", { class: "full" }, "What it's for", title)), ...ed.nodes,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const lines = ed.get(); if (!lines.length) return C.toast("Add at least one line."); const b = ev.currentTarget; b.disabled = true;
      try { if (co) await C.fb.updateDoc(C.fb.doc(C.db, "wfChangeOrders", co.id), stamp2({ lines, title: title.value.trim().slice(0, 160) }));
        else { const n = await nextNumber("co"); await C.fb.setDoc(C.fb.doc(C.fb.collection(C.db, "wfChangeOrders")), stamp2({ number: n, jobId: j.id, jobNumber: String(j.jobNumber), quoteId: (jobQuote(j) || {}).id || null, clientId: (jobInfo(j).c || {}).id || null, title: title.value.trim().slice(0, 160), lines, status: "draft", signature: null, approvedAt: null, voidReason: "" }, true)); }
        C.closeSheet(); C.toast(co ? "Saved" : "Change order drafted. Nothing was sent."); } catch (e) { b.disabled = false; C.toast(b5Err(e), 6000); } } }, co ? "Save" : "Draft change order"))]);
}
function coView(j, co) {
  const sf = co.status === "draft" ? signFields({ name: jobInfo(j).name }) : null;
  C.openSheet([h("h2", { text: `${coL(co)} · job ${j.jobNumber}` }), co.title ? el("p", "note", co.title) : null, table(LINE_COLS, lineRows(co.lines, false), LINE_TPL, { cls: "bare" }),
    totals([["Subtotal", $m(coSum(co))], [`HST (${TAX}%)`, $m(r2(coSum(co) * TAX / 100))], ["Total", $m(r2(coSum(co) * (1 + TAX / 100))), "grand"]]),
    co.status === "approved" ? h("div", { class: "nf-sign one" }, sigBlock(co.signature, "Approved")) : co.status === "void" ? callout("danger", "x", el("p", null, "Void: " + (co.voidReason || ""))) : h("div", {}, el("div", "section-title", "Client signature"), ...sf.nodes),
    h("div", { class: "actions" }, co.status !== "void" ? h("button", { class: "danger", type: "button", onclick: async () => { const r = (await uiPrompt("Why is this change order void?")); if (!r) return;
        try { await C.fb.updateDoc(C.fb.doc(C.db, "wfChangeOrders", co.id), stamp2({ status: "void", voidReason: r.slice(0, 300) })); C.closeSheet(); } catch (e) { C.toast(b5Err(e), 6000); } } }, "Void") : null,
      co.status === "draft" ? h("button", { class: "secondary", type: "button", onclick: () => coSheetL(j, co) }, "Edit lines") : h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Close"),
      co.status === "draft" ? h("button", { class: "primary", type: "button", onclick: async () => { const sg = await sf.read(); if (!sg) return;
        try { await C.fb.updateDoc(C.fb.doc(C.db, "wfChangeOrders", co.id), stamp2({ status: "approved", approvedAt: Date.now(), signature: { name: sg.name.slice(0, 160), img: sg.img, at: Date.now() } })); C.closeSheet(); C.toast("Approved. Nothing was sent."); } catch (e) { C.toast(b5Err(e), 6000); } } }, "Approve") : null)]);
}

// ---- Invoices and payments
function newInvoiceSheet(j) {
  const q = jobQuote(j), dep = depositOf(q), left = r2(jobBudget(j) - jobBilled(j)), I = jobInfo(j);
  const kind = h("select", {}, h("option", { value: "progress" }, "Progress (a % of the job)"), h("option", { value: "final" }, "Final (everything left)"), h("option", { value: "custom" }, "Set amount"));
  const pct = h("input", { type: "number", value: "50", min: "1", max: "100", step: "any" }), amt = h("input", { type: "number", min: "0", step: "0.01" }), desc = h("input", { type: "text", maxlength: "300" });
  const useDep = h("input", { type: "checkbox", checked: depLeft(dep) > 0, disabled: !(depLeft(dep) > 0) }), prev = h("div");
  const calc = () => { const k = kind.value, a = k === "final" ? left : k === "progress" ? r2(Math.min(left, jobBudget(j) * (Number(pct.value) || 0) / 100)) : r2(Number(amt.value) || 0);
    const d = desc.value.trim() || `${j.title || "Job " + j.jobNumber}${k === "final" ? " (balance of the work)" : k === "progress" ? ` (${Number(pct.value) || 0}% progress)` : ""}`; return { a, d, k }; };
  const paint = () => { const { a } = calc(), tax = r2(a * TAX / 100), tot = r2(a + tax), dp = useDep.checked ? r2(Math.min(depLeft(dep), tot)) : 0;
    pct.closest("label").hidden = kind.value !== "progress"; amt.closest("label").hidden = kind.value !== "custom";
    fill(prev, totals([["Amount", $m(a)], [`HST (${TAX}%)`, $m(tax)], ["Invoice total", $m(tot), "strong"], dp ? ["Less deposit", "−" + $m(dp)] : null, ["Balance due", $m(r2(tot - dp)), "grand"]]), a > left + 0.005 ? callout("warn", "alert", el("p", null, `That's more than the ${$m(left)} left to bill on this job.`)) : null); };
  [kind, pct, amt, desc, useDep].forEach((x) => x.addEventListener("input", paint)); kind.addEventListener("change", paint);
  C.openSheet([h("h2", { text: `New invoice · job ${j.jobNumber}` }), el("p", "note", `${$m(jobBudget(j))} job value${jobCOs(j).some((c) => c.status === "approved") ? " (with change orders)" : ""} · ${$m(jobBilled(j))} billed · ${$m(left)} left. It's saved as a draft; the number is given when you issue it.`),
    h("div", { class: "fields" }, h("label", {}, "Kind", kind), h("label", {}, "Progress %", pct), h("label", {}, "Amount before tax", amt), h("label", { class: "full" }, "Description (optional)", desc)),
    dep ? h("label", { class: "check" }, useDep, ` Apply the deposit from ${qL(q)} (${$m(depLeft(dep))} not applied yet)`) : null, prev,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const { a, d, k } = calc(); if (!(a > 0)) return C.toast("Nothing to bill."); const tax = r2(a * TAX / 100), total = r2(a + tax), dp = useDep.checked ? r2(Math.min(depLeft(dep), total)) : 0; const b = ev.currentTarget; b.disabled = true;
      const c = I.c || {}, r = C.fb.doc(C.fb.collection(C.db, "wfInvoices"));
      try { await C.fb.setDoc(r, stamp2({ number: null, status: "draft", kind: k, clientId: c.id || null, propertyId: I.p ? I.p.id : null, clientName: I.name.slice(0, 160), billTo: [c.billing && c.billing.street, c.billing && c.billing.city, c.billing && c.billing.postal].filter(Boolean).join(", ").slice(0, 200), address: I.address.slice(0, 200),
          jobId: j.id, jobNumber: String(j.jobNumber), quoteId: q ? q.id : null, lines: [{ desc: d.slice(0, 300), amount: a }], subtotal: a, tax, total, depositApplied: dp ? [{ paymentId: dep.id, amount: dp }] : [], issuedAt: null, issuedBy: null, dueDate: null, voidReason: "" }, true));
        C.closeSheet(); go({ type: "linv", id: r.id }); } catch (e) { b.disabled = false; C.toast(b5Err(e), 6000); } } }, "Save draft"))]);
  paint();
}
async function issueInvoice(i) {
  const terms = (L.settings && L.settings.followUp && L.settings.followUp.terms) || 30;
  if (!(await uiConfirm(`Issue this invoice for ${$m(i.total)}? It gets the next invoice number and can't be edited after (only voided). Nothing is sent to the client.`))) return;
  try { const n = await nextNumber("invoice", (tx, n) => tx.update(C.fb.doc(C.db, "wfInvoices", i.id), stamp2({ status: "issued", number: n, issuedAt: Date.now(), issuedBy: whoAmI(), dueDate: addDays(today(), terms) }))); C.toast(`Invoice #${n} issued. Nothing was sent.`); } catch (e) { C.toast(b5Err(e), 6000); }
}
const METHODS = ["E-transfer", "Cheque", "Cash", "Credit card", "Debit", "Financing", "Other"];
function paymentSheet({ kind, quote, inv, amount }) {
  const amt = h("input", { type: "number", min: "0.01", step: "0.01", value: amount > 0 ? String(amount) : "" }), date = h("input", { type: "date", value: today(), max: today() }), how = h("select", {}, ...METHODS.map((m) => h("option", { value: m }, m))), refx = h("input", { type: "text", maxlength: "120", placeholder: "Cheque # or reference (optional)" });
  const x = quote || inv;
  C.openSheet([h("h2", { text: kind === "deposit" ? `Deposit on ${qL(quote)}` : `Payment on ${iL(inv)}` }), el("p", "note", "Records money you've received. It can be voided but not edited."),
    h("div", { class: "fields" }, h("label", {}, "Amount", amt), h("label", {}, "Received on", date), h("label", {}, "How", how), h("label", {}, "Reference", refx)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
      const a = r2(Number(amt.value)); if (!(a > 0)) return C.toast("Enter the amount."); const b = ev.currentTarget; b.disabled = true;
      try { await C.fb.setDoc(C.fb.doc(C.fb.collection(C.db, "wfPayments")), { kind, amount: a, method: how.value, ref: refx.value.trim().slice(0, 120), date: date.value || today(), clientId: x.clientId || null, clientName: (x.clientName || "").slice(0, 160),
          quoteId: quote ? quote.id : inv.quoteId || null, invoiceId: inv ? inv.id : null, jobNumber: (inv && inv.jobNumber) || (quote && quote.jobNumber) || null, status: "ok", voidReason: "", at: Date.now(), by: whoAmI(), byUid: C.uid || "" });
        C.closeSheet(); C.toast("Recorded"); } catch (e) { b.disabled = false; C.toast(b5Err(e), 6000); } } }, "Record"))]);
}
function voidPaySheet(p) {
  const why = h("textarea", { rows: "2", maxlength: "300", placeholder: "e.g. cheque bounced, entered twice" });
  C.openSheet([h("h2", { text: `Void ${p.kind} of ${$m(p.amount)}` }), el("p", "note", "It stays on record marked void and stops counting."), h("label", { class: "cl-notes" }, "Reason", why),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "danger confirm", type: "button", onclick: async () => { if (!why.value.trim()) return C.toast("Enter the reason.");
      try { await C.fb.updateDoc(C.fb.doc(C.db, "wfPayments", p.id), { status: "void", voidReason: why.value.trim().slice(0, 300), voidedAt: Date.now(), voidedBy: whoAmI() }); C.closeSheet(); C.toast("Voided"); } catch (e) { C.toast(b5Err(e), 6000); } } }, "Void"))]);
}
function liveInvoicePage(v, i) {
  const b = invBal(i), pays = L.pays.filter((p) => p.kind === "payment" && p.invoiceId === i.id), j = jbById(i.jobId), st = invStateL(i);
  v.append(recHead({ type: "invoices", title: iL(i), eyebrow: `Invoice · ${i.kind === "final" ? "final" : i.kind === "progress" ? "progress" : "set amount"}`, badges: [invBadge(i)], sub: whereL(i),
    actions: [i.status === "draft" ? btn("Issue invoice", () => issueInvoice(i), "primary", { icon: "receipt" }) : null, i.status === "issued" && b.due > 0 ? btn("Record payment", () => paymentSheet({ kind: "payment", inv: i, amount: b.due }), "primary", { icon: "dollar" }) : null,
      btn("Print or save PDF", () => printCert(v.querySelector(".nf-doc")), "secondary", { icon: "file" }), i.status !== "void" ? btn("Void", async () => { const r = (await uiPrompt(i.status === "draft" ? "Why throw this draft away?" : "Why is this invoice void? Payments on it stay recorded.")); if (!r) return;
        try { await C.fb.updateDoc(C.fb.doc(C.db, "wfInvoices", i.id), stamp2({ status: "void", voidReason: r.slice(0, 300), voidedAt: Date.now() })); } catch (e) { C.toast(b5Err(e), 6000); } }, "ghost") : null],
    kpis: [["Invoice total", $m(i.total)], ["Deposit applied", $m(b.dep)], ["Paid", $m(b.paid)], ["Balance due", $m(Math.max(0, b.due)), i.dueDate && st === "issued" ? "Due " + fmtY(i.dueDate) : null, st === "issued" ? (i.dueDate && i.dueDate < today() ? "warn" : "") : "ok"]] }));
  if (i.status === "void") v.append(callout("danger", "x", el("b", null, "Void"), el("p", null, i.voidReason || "")));
  const doc = h("div", { class: "nf-doc" }, h("div", { class: "nf-doc-brand" }, el("b", null, "ProCore Foundation Repair Systems"), el("span", null, i.number ? `Invoice #${i.number}` : "DRAFT · not issued")),
    h("div", { class: "nf-doc-top" }, h("div", {}, el("span", "nf-label", "Bill to"), el("b", null, i.clientName), el("span", null, i.billTo || "")), h("div", {}, el("span", "nf-label", "Service address"), el("b", null, i.address || "—"), el("span", null, "Job " + i.jobNumber)),
      h("div", {}, el("span", "nf-label", "Issued"), el("b", null, i.issuedAt ? fmtY(dayKey(i.issuedAt)) : "Not issued yet"), i.dueDate ? el("span", null, "Due " + fmtY(i.dueDate)) : null)),
    table([{ l: "Description" }, { l: "Amount", cls: "num" }], i.lines.map((l) => ({ cells: [cellMain(l.desc, ""), $m(l.amount)] })), "minmax(0,1fr) 140px"),
    totals([["Subtotal", $m(i.subtotal)], [`HST (${TAX}%)`, $m(i.tax)], ["Invoice total", $m(i.total), "strong"],
      ...(i.depositApplied || []).map((d) => { const p = L.pays.find((x) => x.id === d.paymentId); return [`Less deposit received ${p ? fmtY(p.date) : ""}${p && p.status === "void" ? " (void)" : ""}`, "−" + $m(d.amount)]; }),
      ...pays.filter((p) => p.status !== "void").map((p) => [`Less payment ${fmtY(p.date)} (${p.method})`, "−" + $m(p.amount)]), ["Balance due", $m(Math.max(0, b.due)), "grand"]]));
  const ev = [["Drafted", i.createdAt, i.createdBy], ["Issued", i.issuedAt, i.issuedBy], ...pays.map((p) => [`Payment ${$m(p.amount)} · ${p.method}${p.ref ? " · " + p.ref : ""}${p.status === "void" ? " · VOID: " + p.voidReason : ""}`, p.at, p.by, p])];
  v.append(layout([panel("Invoice", { icon: "receipt", sub: "Linked to its job by job number, never matched by client name." }, doc)],
    [panel("Billing events", { icon: "clock" }, h("ol", { class: "nf-timeline" }, ...ev.map(([l, at, by, p]) => h("li", { class: at ? "on" : "" }, el("b", null, l), el("small", null, at ? `${fmtW(at)}${by ? " · " + by : ""}` : "Not yet"), p && p.status !== "void" ? btn("Void payment", () => voidPaySheet(p), "ghost") : null)))),
      j ? liveTracker({ job: j }) : null, sideClientL(i)]));
}
// Job page panels
function liveScopePanel(j) {
  const cos = jobCOs(j), q = jobQuote(j), lines = Array.isArray(j.items) && j.items.length ? j.items : C.lineItems ? C.lineItems(j) : [];
  return panel("Scope", { icon: "file", sub: q ? `From ${qL(q)} at the approved prices` : "From the Job List", action: btn("Change order", () => coSheetL(j), "ghost", { icon: "plus" }) },
    lines.length ? table(LINE_COLS, lineRows(lines, false), LINE_TPL, { foot: ["Job value", "", "", $m(Number(j.value) || 0)] }) : el("p", "nf-muted", "No line items on the Job List row."),
    cos.length ? h("div", {}, el("div", "nf-label nf-gap", "Change orders"), table([{ l: "Change order" }, { l: "Status" }, { l: "Amount", cls: "num" }, { l: "", cls: "chev" }], cos.map((c) => ({ go: () => coView(j, c), cells: [cellMain(coL(c), c.title || c.lines.map((l) => l.name).join(", ")), c.status === "approved" ? badge("approved", "Signed") : badge("codraft"), $m(coSum(c)), ico("chev")] })), "minmax(0,1fr) 150px 120px 24px")) : null);
}

// ---- Pipeline
function livePipeTab(v) {
  const t = today(), jobsToBill = liveJobs().filter((j) => j.jobNumber && j.status !== "cancelled" && billable(j) && r2(jobBudget(j) - jobBilled(j)) > 0.005 && workDone(j));
  const toBill = new Set(jobsToBill.map((j) => j.id)), activeJobs = liveJobs().filter((j) => j.jobNumber && (j.status || "open") === "open" && !toBill.has(j.id))
    .map((j) => [j, jobStageInfo(j).next || "9"]).sort((a, b) => a[1].localeCompare(b[1]) || String(b[0].jobNumber).localeCompare(String(a[0].jobNumber), undefined, { numeric: true })).map((x) => x[0]);
  const cols = [
    ["quotes", "Quotes", L.quotes.filter((q) => ["draft", "sent", "changes", "approved"].includes(q.status)).sort((x, y) => (x.status === "approved" ? 0 : 1) - (y.status === "approved" ? 0 : 1) || y.number - x.number),
      (q) => [q.clientName, qL(q) + (q.title ? " · " + q.title : ""), qSums(q).total, q.status === "approved" ? (depositOf(q) || !q.approved.deposit.amount ? badge("approved", "Approved · make the job") : badge("issued", "Approved · no deposit yet")) : qBadge(q), () => go({ type: "lquote", id: q.id })]],
    ["jobs", "Active jobs", activeJobs, (j) => { const r = jobStageInfo(j); return [j.customer || "", `Job ${j.jobNumber}${j.title ? " · " + j.title : ""}`, jobBudget(j), h("span", { class: "nf-inline" }, h("span", { class: "nf-badge " + JKB[r.k][0] }, el("i"), JKB[r.k][1]), r.next ? el("small", null, fmtD(r.next)) : null), () => go({ type: "ljob", id: j.id })]; }],
    ["jobs", "Done, to invoice", jobsToBill, (j) => [j.customer || "", `Job ${j.jobNumber}${j.title ? " · " + j.title : ""}`, r2(jobBudget(j) - jobBilled(j)), badge("ready"), () => go({ type: "ljob", id: j.id })]],
    ["invoices", "Invoices out", L.invs.filter((i) => i.status === "draft" || (i.status === "issued" && invBal(i).due > 0)), (i) => [i.clientName, `${iL(i)} · job ${i.jobNumber}`, i.status === "draft" ? i.total : invBal(i).due, i.status === "issued" && i.dueDate < t ? badge("w_danger", "Overdue") : invBadge(i), () => go({ type: "linv", id: i.id })]]];
  ui.pipe = ui.pipe || {};
  v.append(pageHead("Pipeline", "From the quote to the last payment. Nothing here is sent to clients or Jobber.", [btn("Numbering", numberingSheet, "secondary", { icon: "gear" }), btn("New quote", () => newQuoteSheet(), "primary", { icon: "plus" })]));
  v.append(h("div", { class: "nf-board" }, ...cols.map(([ty, l, items, f], ci) => { const sum = items.reduce((n, x) => n + (f(x)[2] || 0), 0), all = ui.pipe[ci];
    return h("section", { class: "nf-col" }, h("header", {}, ico(TYPE[ty][1], "t-" + ty), el("b", null, l), el("span", "nf-count", String(items.length)), sum ? el("span", "nf-col-sum", $m(sum, 0)) : null),
      ...(items.length ? items.slice(0, all ? 9999 : 12).map((x) => { const [who, title, amt, b, open] = f(x); return h("button", { class: "nf-kcard", type: "button", onclick: open }, h("div", { class: "nf-kcard-top" }, el("span", null, who), amt != null ? el("b", null, $m(amt, 0)) : null), el("b", "nf-kcard-t", title), h("div", { class: "nf-kcard-f" }, b)); })
        .concat(items.length > 12 && !all ? [h("button", { class: "nf-col-more", type: "button", onclick: () => { ui.pipe[ci] = true; draw(); } }, `Show all ${items.length}`)] : []) : [el("p", "nf-col-empty", "Nothing here")])); })));
  if (!L.quotes.length && !L.invs.length) v.append(callout("info", "info", el("p", null, "Jobs from Jobber only show under \"Done, to invoice\" once you've set what was already billed in Jobber (on the job, under Billing), so nothing billed there is counted twice.")));
}
// Where an open job stands, the same way the Jobs tab shows it.
const JKB = { setup: ["warn", "Needs stages"], unbooked: ["info", "Stages to book"], locate: ["danger", "Locate issue"], booked: ["accent", "Booked"], done: ["ok", "Stages done"] };
function jobStageInfo(j) {
  const ss = jobStagesL(j.jobNumber), t = today(), done = ss.filter((s) => s.status === "done").length, next = ss.filter((s) => s.status !== "done" && s.date).map((s) => s.date).sort()[0];
  const locBad = ss.some((s) => s.needsLocate && s.status !== "done" && s.date && !stLocOk(s, s.date < t ? t : s.date));
  return { next, k: !ss.length ? "setup" : done === ss.length ? "done" : locBad ? "locate" : ss.some((s) => s.status !== "done" && !s.date) ? "unbooked" : "booked" };
}
const billable = (j) => !!(jobQuote(j) || jobInvs(j).length || wfJob(j).billedBefore != null);
const workDone = (j) => j.status === "completed" || (() => { const ss = jobStagesL(j.jobNumber); return ss.length > 0 && ss.every((s) => s.status === "done"); })();
function numberingSheet() {
  const ctr = L.ctr || {}, q = h("input", { type: "number", min: "1", value: String(ctr.quote != null ? ctr.quote + 1 : NUM0.quote) }), i = h("input", { type: "number", min: "1", value: String(ctr.invoice != null ? ctr.invoice + 1 : NUM0.invoice) });
  C.openSheet([h("h2", { text: "Numbering" }), el("p", "note", "Set these above the last quote and invoice numbers you used in Jobber, so numbers never repeat."), h("div", { class: "fields" }, h("label", {}, "Next quote number", q), h("label", {}, "Next invoice number", i)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async () => {
      const nq = Math.floor(Number(q.value)), ni = Math.floor(Number(i.value)); if (!(nq >= 1 && ni >= 1)) return C.toast("Enter whole numbers.");
      const usedI = Math.max(0, ...L.invs.map((x) => x.number || 0)), usedQ = Math.max(0, ...L.quotes.map((x) => x.number || 0)); if (ni <= usedI || nq <= usedQ) return C.toast(`Already used: quote #${usedQ}, invoice #${usedI}. Pick higher numbers.`, 6000);
      try { await C.fb.setDoc(C.fb.doc(C.db, "wfCounters", "main"), { quote: nq - 1, invoice: ni - 1, updatedAt: Date.now(), updatedBy: whoAmI() }, { merge: true }); C.closeSheet(); C.toast("Saved"); } catch (e) { C.toast(b5Err(e), 6000); } } }, "Save"))]);
}

// ---- Follow-ups
function liveFollowUps() {
  const cfg = (L.settings && L.settings.followUp) || { quoteDays: 7, terms: 30 }, now = Date.now(), t = today(), days = (ms) => Math.floor((now - ms) / 864e5), out = [], fn = (n) => String(n || "").split(" ")[0];
  const add = (kind, id, o) => out.push(Object.assign({ key: `${kind}:${id}`, kind, id }, o));
  L.quotes.forEach((q) => { if (q.status === "sent" && q.sentAt && days(q.sentAt) >= cfg.quoteDays) add("quote", q.id, { client: q.clientName, rec: { type: "lquote", id: q.id }, title: `${qL(q)} · ${q.clientName}`, sub: `Sent ${days(q.sentAt)} days ago, no answer yet`, age: days(q.sentAt), amount: qSums(q).total,
    msg: `Hi ${fn(q.clientName)}, just checking in on the quote we sent for ${(q.address || "your property").split(",")[0]}. Happy to answer any questions or go over the options. ProCore Foundation Repair` }); });
  L.quotes.forEach((q) => { if (["approved", "converted"].includes(q.status) && q.approved.deposit.amount > 0 && !depositOf(q)) add("deposit", q.id, { client: q.clientName, rec: { type: "lquote", id: q.id }, title: `Deposit on ${qL(q)} · ${q.clientName}`, sub: `Approved ${days(q.approved.at)} days ago · ${q.approved.deposit.pct}% deposit`, age: days(q.approved.at), amount: q.approved.deposit.amount,
    msg: `Hi ${fn(q.clientName)}, thanks again for choosing ProCore. To book your work at ${(q.address || "your property").split(",")[0]}, we just need the ${$m(q.approved.deposit.amount)} deposit. Let us know if you have any questions.` }); });
  L.invs.forEach((i) => { if (i.status !== "issued") return; const due = invBal(i).due, over = i.dueDate ? daysBetween(i.dueDate, t) : 0; if (due <= 0.005 || over < 1) return;
    add("overdue", i.id, { client: i.clientName, rec: { type: "linv", id: i.id }, title: `${iL(i)} · ${i.clientName}`, sub: `${over} days overdue · issued ${fmtY(dayKey(i.issuedAt))}`, age: over, amount: due, bucket: over > 90 ? "90+" : over > 60 ? "61–90" : over > 30 ? "31–60" : "1–30",
      msg: `Hi ${fn(i.clientName)}, a friendly reminder that invoice #${i.number} for the work at ${(i.address || "your property").split(",")[0]} has a balance of ${$m(due)}, due ${new Date(i.dueDate + "T12:00:00").toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" })}. If it's already on its way, thank you!` }); });
  liveJobs().forEach((j) => { if (!j.jobNumber || j.status === "cancelled" || !billable(j) || !workDone(j)) return; const left = r2(jobBudget(j) - jobBilled(j)); if (left <= 0.005) return;
    add("uninvoiced", j.id, { client: j.customer || "", rec: { type: "ljob", id: j.id }, title: `Job ${j.jobNumber}${j.title ? " · " + j.title : ""} · ${j.customer || ""}`, sub: `Work done · ${$m(left)} not invoiced`, age: 0, amount: left, msg: null }); });
  L.stages.forEach((s) => { if (!s.needsLocate || s.status === "done" || s.status === "cancelled" || !s.date || s.date > addDays(t, 21) || stLocOk(s, s.date < t ? t : s.date)) return; const j = jbById(s.jobId); if (!j) return;
    add("locate", s.id, { client: s.clientName, rec: { type: "ljob", id: j.id }, title: `Job ${s.jobNumber} · ${s.clientName}`, sub: `${s.name} on ${fmtD(s.date)}: no valid locate for that day`, age: daysBetween(t, s.date), state: "missing", msg: null }); });
  callbacks().forEach((x) => { if (x.status === "done") return; const j = liveJobs().find((y) => String(y.jobNumber).trim() === String(x.po || "").trim()); const w = j && L.warr.get(j.id);
    add("claim", x.id, { client: x.jobName || "", rec: w ? { type: "lwarr", id: w.id } : j ? { type: "ljob", id: j.id } : null, title: `${x.number} · ${x.jobName || "job " + x.po}`, sub: `Warranty callback: ${x.issue || ""}`, age: x.createdAt ? days(x.createdAt) : 0, msg: null }); });
  return out;
}
const lfu = (key) => L.fu.get(key) || { snooze: null, log: [] };
const lfuHidden = (key) => { const f = L.fu.get(key); return !!(f && f.snooze && f.snooze > today()); };
async function setFu(key, patch) { const f = lfu(key); try { await C.fb.setDoc(C.fb.doc(C.db, "wfFollowups", key.replace(/[\/]/g, "_")), { snooze: patch.snooze !== undefined ? patch.snooze : f.snooze || null, log: (patch.log || f.log || []).slice(0, 30), updatedAt: Date.now(), updatedBy: whoAmI() }); } catch (e) { C.toast(b5Err(e), 6000); } }
function liveFollowTab(v) {
  const all = liveFollowUps(), hidden = all.filter((x) => lfuHidden(x.key)), items = ui.lfsn ? hidden : all.filter((x) => !lfuHidden(x.key)); ui.lff = ui.lff || "all"; ui.lfn = ui.lfn || 40;
  const kinds = Object.keys(FU).filter((k) => items.some((x) => x.kind === k)); if (ui.lff !== "all" && !kinds.includes(ui.lff)) ui.lff = "all";
  const order = Object.keys(FU), list = items.filter((x) => ui.lff === "all" || x.kind === ui.lff).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.age - a.age), cfg = (L.settings && L.settings.followUp) || { quoteDays: 7, terms: 30 };
  v.append(pageHead("Follow-ups", "Who to call next. Nothing is sent from here: copy the message, call or email, then log it.", [btn(ui.lfsn ? "Back to the list" : `Snoozed (${hidden.length})`, () => { ui.lfsn = !ui.lfsn; ui.lfn = 40; draw(); }, "secondary", { icon: "clock" })]));
  const od = all.filter((x) => x.kind === "overdue");
  v.append(panel("Money owed", { icon: "receipt", sub: "Issued invoices past their due date, by days overdue" }, h("div", { class: "nf-stats" }, ...AGING.map((b) => { const xs = od.filter((x) => x.bucket === b); return h("div", { class: "nf-stat" + (b === "90+" && xs.length ? " danger" : "") }, el("b", null, $m(xs.reduce((n, x) => n + x.amount, 0), 0)), el("span", null, `${b} days · ${xs.length} invoice${xs.length === 1 ? "" : "s"}`)); }))));
  const seg = h("div", { class: "nf-seg nf-filter", role: "tablist" }, h("button", { type: "button", role: "tab", "aria-selected": String(ui.lff === "all"), class: ui.lff === "all" ? "on" : "", onclick: () => { ui.lff = "all"; ui.lfn = 40; draw(); } }, "All", el("span", "nf-count", String(items.length))),
    ...kinds.map((k) => h("button", { type: "button", role: "tab", "aria-selected": String(ui.lff === k), class: ui.lff === k ? "on" : "", onclick: () => { ui.lff = k; ui.lfn = 40; draw(); } }, FU[k][1], el("span", "nf-count", String(items.filter((x) => x.kind === k).length)))));
  const row = (x) => { const f = lfu(x.key), last = (f.log || [])[0];
    return h("div", { class: "nf-fu" }, ico(FU[x.kind][0], "nf-fu-ic k-" + x.kind),
      h("button", { class: "nf-fu-main", type: "button", onclick: () => x.rec && go(x.rec) }, el("b", null, x.title), el("small", null, x.sub), last ? el("small", "nf-fu-last", `Last: ${last.how.toLowerCase()} ${fmtW(last.at)} by ${last.by}`) : null, ui.lfsn && f.snooze ? el("small", "nf-fu-last", "Snoozed until " + fmtD(f.snooze)) : null),
      h("div", { class: "nf-fu-amt" }, x.amount != null ? el("b", null, $m(x.amount, 0)) : null, x.kind === "overdue" ? badge(x.bucket === "90+" || x.bucket === "61–90" ? "w_danger" : "issued", x.bucket + " days") : x.kind === "locate" ? badge("loc_" + x.state) : null),
      h("div", { class: "nf-fu-a" }, x.msg ? btn("Message", () => msgSheet(x), "ghost", { icon: "msg" }) : null, btn("Contacted", () => liveContactSheet(x), "secondary", { icon: "check" }),
        ui.lfsn ? btn("Unsnooze", () => setFu(x.key, { snooze: null }), "ghost") : btn("Snooze", () => liveSnoozeSheet(x), "ghost", { icon: "clock" }))); };
  const shown = list.slice(0, ui.lfn), qd = h("input", { type: "number", min: "1", value: cfg.quoteDays }), tm = h("input", { type: "number", min: "0", value: cfg.terms });
  v.append(layout([panel(null, null, seg, list.length ? h("div", { class: "nf-fulist" }, ...shown.map(row)) : empty("check", ui.lfsn ? "Nothing snoozed" : "All caught up", ui.lfsn ? "" : "Nothing needs a follow-up right now."),
      list.length > shown.length ? h("div", { class: "nf-more" }, el("span", null, `Showing ${shown.length} of ${list.length}`), btn("Show 40 more", () => { ui.lfn += 40; draw(); }, "secondary")) : null)],
    [panel("Rules", { icon: "gear", sub: "When something shows up here" }, h("div", { class: "nf-form one" }, h("label", {}, el("span", null, "Quote with no answer after (days)"), qd), h("label", {}, el("span", null, "Invoice payment terms (days)"), tm),
        h("div", { class: "nf-form-a" }, btn("Save rules", () => L.settings ? saveSettings((s) => { s.followUp = Object.assign({}, s.followUp, { quoteDays: Math.max(1, Math.floor(Number(qd.value)) || 7), terms: Math.max(0, Math.floor(Number(tm.value)) || 0) }); }) : C.toast("Set up the settings first."), "secondary")))),
      callout("info", "lock", el("p", null, "No email or text is ever sent from here. Messages are there to copy."))]));
}
function liveContactSheet(x) {
  const how = h("select", {}, ...["Called", "Left a voicemail", "Texted", "Emailed", "Spoke in person"].map((t) => h("option", { value: t }, t)));
  C.openSheet([h("h2", { text: "Log a follow-up" }), el("p", "note", `${x.title}. It leaves the list for 3 days.`), h("div", { class: "fields" }, h("label", { class: "full" }, "How", how)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { C.closeSheet(); setFu(x.key, { snooze: addDays(today(), 3), log: [{ at: Date.now(), by: whoAmI(), how: how.value }].concat(lfu(x.key).log || []) }); } }, "Log it"))]);
}
function liveSnoozeSheet(x) {
  C.openSheet([h("h2", { text: "Snooze" }), el("p", "note", x.title), h("div", { class: "nf-snz" }, ...[[1, "Tomorrow"], [3, "3 days"], [7, "1 week"], [14, "2 weeks"]].map(([n, l]) => h("button", { class: "secondary", type: "button", onclick: () => { C.closeSheet(); setFu(x.key, { snooze: addDays(today(), n) }); } }, l))),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"))]);
}
// Client page: quotes and invoices
function liveClientMoney(c) {
  const qs = L.quotes.filter((q) => q.clientId === c.id).sort((a, b) => b.number - a.number), is = L.invs.filter((i) => i.clientId === c.id && i.status !== "void"), owed = is.filter((i) => i.status === "issued").reduce((n, i) => n + Math.max(0, invBal(i).due), 0);
  return panel("Quotes and invoices", { icon: "receipt", sub: owed > 0 ? `${$m(owed)} owed on issued invoices` : null, action: btn("New quote", () => newQuoteSheet(c), "ghost", { icon: "plus" }) },
    qs.length || is.length ? table([{ l: "Record" }, { l: "Status" }, { l: "Amount", cls: "num" }, { l: "", cls: "chev" }],
      qs.map((q) => ({ go: () => go({ type: "lquote", id: q.id }), cells: [cellMain(qL(q), q.title || ""), qBadge(q), $m(qSums(q).total), ico("chev")] })).concat(is.map((i) => ({ go: () => go({ type: "linv", id: i.id }), cells: [cellMain(iL(i), "Job " + i.jobNumber), invBadge(i), $m(i.total), ico("chev")] }))), "minmax(0,1fr) 150px 120px 24px", { cls: "bare" })
      : el("p", "nf-muted", "No Workflow quotes or invoices yet."));
}

// ===== Live screens on the sandbox's layouts (v95): same pages, real records.
const rawLines = (j) => (Array.isArray(j.items) && j.items.length ? j.items : C.lineItems ? C.lineItems(j) : []);
const jStatus = (j) => (j.status || "open") === "open" ? "open" : j.status === "completed" ? "complete" : "closed";
const jBadge = (j) => badge(jStatus(j), { open: "Active", complete: "Completed", closed: "Cancelled" }[jStatus(j)]);
const cityOf = (a) => String(a || "").split(",").map((x) => x.trim()).filter(Boolean)[1] || "";
function curStage(j) {
  const ss = jobStagesL(j.jobNumber), i = ss.findIndex((s) => s.status !== "done"), t = today();
  const locBad = ss.some((s) => s.needsLocate && s.status !== "done" && s.date && !stLocOk(s, s.date < t ? t : s.date));
  return { ss, i, cur: i >= 0 ? ss[i] : null, done: ss.filter((s) => s.status === "done").length, locBad };
}
const ckFilled = (s) => (s.checklistIds || []).filter((cid) => ckDone(s, cid)).length;
const money5 = () => !bReady();

// ---- Clients list
function lclientState(c) {
  const jobs = (c.jobNumbers || []).map((n) => lix().job.get(String(n))).filter(Boolean);
  if (money5() && L.invs.some((i) => i.clientId === c.id && i.status === "issued" && invBal(i).due > 0.005)) return "owing";
  if (jobs.some((j) => jStatus(j) === "open") || (money5() && L.quotes.some((q) => q.clientId === c.id && ["draft", "sent", "changes", "approved"].includes(q.status)))) return "active";
  return jobs.length ? "finished" : "active";
}
const lowed = (c) => !money5() ? 0 : r2(L.invs.filter((i) => i.clientId === c.id && i.status === "issued").reduce((n, i) => n + Math.max(0, invBal(i).due), 0));
function liveClientsTab(v) {
  const X = lix(), cs = X.clients, states = new Map(cs.map((c) => [c.id, lclientState(c)])), n = (k) => [...states.values()].filter((x) => x === k).length, un = liveJobs().filter((j) => linkable(j) && !X.linked.has(String(j.jobNumber))).length;
  v.append(pageHead("Clients", `${cs.length.toLocaleString("en-CA")} clients · ${lstore().properties.length.toLocaleString("en-CA")} properties · live records, admins only`,
    [impBtn(), un ? btn(`Link ${un} new job${un === 1 ? "" : "s"} from the Job List`, () => { ui.ltab = "lbuild"; draw(); }, cs.length ? "secondary" : "primary", { icon: "refresh" }) : null, money5() ? btn("New quote", () => newQuoteSheet(), "secondary", { icon: "file" }) : null, btn("New client", liveNewClient, "primary", { icon: "plus" })].filter(Boolean)));
  if (!cs.length) return v.append(panel(null, null, empty("users", "No clients yet", "Build them from the Job List first.", btn("Build from Job List", () => { ui.ltab = "lbuild"; draw(); }, "primary"))));
  const search = h("label", { class: "nf-search" }, ico("search"), h("input", { type: "search", placeholder: "Search by name, address, phone, email or job #", value: ui.lq || "" }));
  ui.lcf = ui.lcf || "all"; ui.lcn = ui.lcn || 50;
  const filters = h("div", { class: "nf-seg nf-filter", role: "tablist" }, ...[["all", "All", cs.length], ["active", "Active", n("active")], ["owing", "Owes money", n("owing")], ["finished", "Completed", n("finished")]].map(([k, l, c]) =>
    h("button", { type: "button", role: "tab", "aria-selected": String(ui.lcf === k), class: ui.lcf === k ? "on" : "", onclick: () => { ui.lcf = k; ui.lcn = 50; draw(); } }, l, el("span", "nf-count", c.toLocaleString("en-CA")))));
  const box = h("div"), inp = search.querySelector("input"), CST = { active: ["accent", "Active"], owing: ["warn", "Owes money"], finished: ["ok", "Completed"] };
  const hay = new Map(cs.map((c) => [c.id, [c.name, c.phone, digits(c.phone), c.email, ...(c.jobNumbers || []), ...(X.props.get(c.id) || []).map((p) => `${p.street} ${p.city} ${p.label || ""}`)].join(" ").toLowerCase()]));
  const paint = () => { const q = (ui.lq || "").toLowerCase().trim(), list = cs.filter((c) => (ui.lcf === "all" || states.get(c.id) === ui.lcf) && (!q || hit(hay.get(c.id), q))).sort((a, b) => a.name.localeCompare(b.name)), shown = list.slice(0, ui.lcn);
    fill(box, list.length ? table([{ l: "Client" }, { l: "Properties", cls: "hide-sm" }, { l: "Status" }, { l: "Jobs", cls: "num hide-sm" }, { l: "Outstanding", cls: "num hide-sm" }, { l: "", cls: "chev" }],
      shown.map((c) => { const ps = X.props.get(c.id) || [], st = CST[states.get(c.id)], owed = lowed(c);
        return { go: () => go({ type: "lclient", id: c.id }), cells: [cellMain(c.name, [c.email, c.phone].filter(Boolean).join(" · "), avatar(c.name)), ps.map((p) => p.label || p.street).join(", "), h("span", { class: "nf-badge " + st[0] }, el("i"), st[1]), String((c.jobNumbers || []).length), owed > 0 ? h("b", { class: "nf-warn-t" }, $m(owed)) : "—", ico("chev")] }; }),
      "minmax(0,2.2fr) minmax(0,1fr) 130px 70px 120px 28px") : empty("search", "No clients match", "Try another name, street, phone or job number."),
      list.length ? h("div", { class: "nf-more" }, el("span", null, `Showing ${shown.length.toLocaleString("en-CA")} of ${list.length.toLocaleString("en-CA")}`), shown.length < list.length ? btn(`Show ${Math.min(50, list.length - shown.length)} more`, () => { ui.lcn += 50; paint(); }, "secondary") : null) : null); };
  inp.addEventListener("input", () => { ui.lq = inp.value; ui.lcn = 50; paint(); });
  v.append(panel(null, null, h("div", { class: "nf-listbar" }, search, filters), box)); paint();
}

// ---- One client: a tab per property, everything at that address grouped like the sandbox
function liveClientPage(v, c) {
  const X = lix(), ps = (X.props.get(c.id) || []).slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)), jobs = (c.jobNumbers || []).map((n) => X.job.get(String(n))).filter(Boolean), m = money5();
  const inProp = new Set(ps.flatMap((p) => (p.jobNumbers || []).map(String))), loose = (c.jobNumbers || []).filter((n) => !inProp.has(String(n)));
  ui.lpropOf = ui.lpropOf || {}; const keys = ps.map((p) => p.id).concat(loose.length ? ["_other"] : []); if (!keys.includes(ui.lpropOf[c.id])) ui.lpropOf[c.id] = keys[0];
  const pid = ui.lpropOf[c.id], p = ps.find((x) => x.id === pid), owed = lowed(c);
  const billed = m ? r2(L.invs.filter((i) => i.clientId === c.id && i.status === "issued").reduce((n, i) => n + i.total, 0)) : 0;
  const unapplied = m ? r2(L.quotes.filter((q) => q.clientId === c.id).reduce((n, q) => n + depLeft(depositOf(q)), 0)) : 0;
  v.append(recHead({ type: "clients", lead: avatar(c.name, "lg"), title: c.name, badges: [c.source === "joblist" ? badge("jobber", "From the Job List") : null], sub: [c.phone ? h("a", { class: "nf-addr", href: "tel:" + digits(c.phone) }, ico("phone"), c.phone) : null, c.phone ? callB(c.phone) : null, c.email ? h("span", { class: "nf-addr" }, ico("mail"), c.email) : null],
    actions: [btn("Edit", () => liveEditClient(c), "secondary", { icon: "edit" }), btn("Merge into…", () => liveMergeSheet(c), "secondary", { icon: "swap" }), m ? btn("New quote", () => newQuoteSheet(c), "primary", { icon: "plus" }) : null],
    kpis: [["Properties", String(ps.length)], ["Active jobs", String(jobs.filter((j) => jStatus(j) === "open").length)], ["Outstanding", m ? $m(owed) : "—", null, owed > 0 ? "warn" : ""], ["Billed to date", m ? $m(billed) : "—", "Workflow invoices"], ["Unapplied deposits", m ? $m(unapplied) : "—"]] }));
  const switcher = h("div", { class: "nf-seg", role: "tablist" }, ...ps.map((x) => h("button", { type: "button", role: "tab", "aria-selected": String(x.id === pid), class: x.id === pid ? "on" : "", onclick: () => { ui.lpropOf[c.id] = x.id; draw(); } }, ico("home"), x.label || x.street || "Property")),
    loose.length ? h("button", { type: "button", role: "tab", "aria-selected": String(pid === "_other"), class: pid === "_other" ? "on" : "", onclick: () => { ui.lpropOf[c.id] = "_other"; draw(); } }, ico("brief"), `Jobs without a property (${loose.length})`) : null,
    h("button", { type: "button", class: "add", onclick: () => livePropSheet(c) }, ico("plus"), "Add property"));
  const merged = L.clients.filter((x) => x.mergedInto === c.id), missing = (c.jobNumbers || []).filter((n) => !X.job.has(String(n)));
  v.append(layout([switcher, p ? livePropertyWork(c, p) : pid === "_other" ? livePropertyWork(c, null, loose) : empty("home", "No properties yet", "Add the address where the work happens.", btn("Add property", () => livePropSheet(c), "primary", { icon: "plus" })),
      missing.length ? callout("warn", "alert", el("p", null, `${missing.length} linked job number${missing.length === 1 ? " is" : "s are"} no longer in the Job List: ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? "…" : ""}`)) : null, filesPanel(c, null)],
    [panel("Billing", { icon: "receipt", sub: "Invoices go here. Work addresses are kept per property.", action: btn("Edit", () => liveEditClient(c), "ghost") }, kv([["Bill to", [c.billing && c.billing.street, c.billing && c.billing.city, c.billing && c.billing.postal].filter(Boolean).join(", ") || "—"], ["Phone", c.phone || "—"], ["Email", c.email || "—"], ["Lead source", c.leadSource || "Not recorded"], ["Merged in", merged.length ? merged.map((x) => x.name).join(", ") : null]])),
      panel("Source", { icon: "refresh" }, el("p", "nf-muted", c.source === "joblist" ? "Built from the Job List (Jobber CSV) and linked by job number. Your edits here are kept; the Job List itself isn't changed." : "Added by hand in Workflow.")),
      liveActivity(clientEvents(c, jobs))]));
}
function livePropertyWork(c, p, nums) {
  const X = lix(), jns = (p ? p.jobNumbers || [] : nums).map(String), jobs = jns.map((n) => X.job.get(n)).filter(Boolean), m = money5(), ids = new Set(jobs.map((j) => j.id));
  const qs = m ? L.quotes.filter((q) => q.clientId === c.id && (p ? q.propertyId === p.id : !q.propertyId)) : [], is = m ? L.invs.filter((i) => ids.has(i.jobId) && i.status !== "void") : [];
  const groups = [
    ["quotes", "Quotes", qs.map((q) => ({ go: () => go({ type: "lquote", id: q.id }), cells: [cellMain(qL(q) + (q.title ? " · " + q.title : ""), q.approved ? "Approved " + fmtY(dayKey(q.approved.at)) : `Version ${qCur(q).v}`), qBadge(q), $m(qSums(q).total), ico("chev")] }))],
    ["jobs", "Jobs", jobs.sort((a, b) => String(b.jobNumber).localeCompare(String(a.jobNumber), undefined, { numeric: true })).map((j) => { const r = curStage(j); return { go: () => go({ type: "ljob", id: j.id }), cells: [cellMain(j.title || j.type || "Job " + j.jobNumber, `Job ${j.jobNumber} · ${r.done} of ${r.ss.length} stages done`), jBadge(j), $m(m ? jobBudget(j) : Number(j.value) || 0), ico("chev")] }; })],
    ["visits", "Stages", jobs.filter((j) => jStatus(j) === "open").flatMap((j) => jobStagesL(j.jobNumber).map((s) => ({ go: () => go({ type: "lstage", id: s.id }), cells: [cellMain(s.name, `Job ${s.jobNumber} · ${s.date ? fmtD(s.date) + (s.crewName ? " · " + s.crewName : "") : "Not booked"}`), stBadge(s), "", ico("chev")] })))],
    ["warranties", "Warranties", jobs.map((j) => L.warr.get(j.id)).filter(Boolean).map((w) => ({ go: () => go({ type: "lwarr", id: w.id }), cells: [cellMain(`Warranty ${w.number} · ${w.holder}`, `${w.items.map((it) => it.name).join(", ")} · from ${fmtY(w.start)}`), wBadge(w), "", ico("chev")] }))],
    ["invoices", "Invoices", is.map((i) => ({ go: () => go({ type: "linv", id: i.id }), cells: [cellMain(iL(i), `Job ${i.jobNumber} · ${invBal(i).due > 0.005 ? $m(invBal(i).due) + " due" : "nothing due"}`), invBadge(i), $m(i.total), ico("chev")] }))]];
  const body = groups.filter((g) => g[2].length);
  return panel(p ? p.label || p.street || "Property" : "Jobs without a property", { icon: "home", sub: p ? [[p.label ? p.street : "", p.city, p.postal].filter(Boolean).join(", "), p.access ? "Access: " + p.access : ""].filter(Boolean).join(" · ") : "Linked to this client but not to one of its addresses",
      action: p ? [btn("Edit", () => livePropSheet(c, p), "ghost", { icon: "edit" }), m ? btn("New quote", () => newQuoteSheet(c, p), "secondary", { icon: "plus" }) : null].filter(Boolean) : null },
    body.length ? h("div", { class: "nf-groups" }, ...body.map(([t, l, rows]) => h("div", { class: "nf-group" }, h("div", { class: "nf-group-h" }, ico(TYPE[t][1], "t-" + t), el("span", null, l), el("span", "nf-count", String(rows.length))),
      table([{ l: "" }, { l: "" }, { l: "", cls: "num" }, { l: "", cls: "chev" }], rows, "minmax(0,1fr) auto 120px 28px", { cls: "bare" })))) : empty("inbox", "No work here yet", m ? "Start with a quote for this property." : "", m && p ? btn("New quote", () => newQuoteSheet(c, p), "primary", { icon: "plus" }) : null));
}

// ---- Jobs: filter by the stage each job is on
function liveJobsTab(v) {
  if (L.jerr) return v.append(callout("danger", "lock", el("b", null, "Can't read jobs and stages"), el("p", null, L.jerr)));
  if (!L.jOk || !L.stOk || !L.sOk) return v.append(empty("refresh", "Loading jobs…", ""));
  if (!L.settings) return v.append(panel(null, null, empty("gear", "Set up the settings first", "Stages come from the stage library in Settings.", btn("Open Settings", () => { ui.ltab = "lsettings"; draw(); }, "primary"))));
  ui.ljf2 = ui.ljf2 || { status: "open", num: "all", name: "all", loc: false }; ui.ljn = ui.ljn || 50; const f = ui.ljf2, m = money5();
  const rows = liveJobs().filter((j) => j.jobNumber && (f.status === "all" || jStatus(j) === f.status)).map((j) => ({ j, ...curStage(j) }));
  const numOf = (r) => !r.ss.length ? "none" : r.i < 0 ? "alldone" : r.i >= 2 ? "3" : String(r.i + 1), count = (k) => rows.filter((r) => numOf(r) === k).length, nLoc = rows.filter((r) => r.locBad).length;
  const order = (L.settings.stages || []).map((x) => x.name), names = [...new Set(rows.filter((r) => r.cur).map((r) => r.cur.name))].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  const q = (ui.ljq || "").toLowerCase().trim();
  const list = rows.filter((r) => (f.num === "all" || numOf(r) === f.num) && (f.name === "all" || (r.cur && r.cur.name === f.name)) && (!f.loc || r.locBad) && (!q || hit([r.j.jobNumber, r.j.customer, r.j.title, r.j.address], q)))
    .sort((a, b) => (a.cur && a.cur.date || "9999").localeCompare(b.cur && b.cur.date || "9999") || String(b.j.jobNumber).localeCompare(String(a.j.jobNumber), undefined, { numeric: true }));
  const set = (k, val) => { f[k] = val; ui.ljn = 50; draw(); };
  v.append(pageHead("Jobs", "Filter by the stage each job is on. A job's current stage is its first stage that isn't done.", [impBtn()]));
  const seg = (k, opts) => h("div", { class: "nf-seg nf-filter", role: "tablist" }, ...opts.map(([val, l, n]) => h("button", { type: "button", role: "tab", "aria-selected": String(f[k] === val), class: f[k] === val ? "on" : "", onclick: () => set(k, val) }, l, n != null ? el("span", "nf-count", n.toLocaleString("en-CA")) : null)));
  const nameSel = h("select", { class: "nf-select", "aria-label": "Current stage", onchange: (e) => set("name", e.target.value) }, h("option", { value: "all" }, "Any current stage"), ...names.map((n) => h("option", { value: n, selected: f.name === n }, `On ${n} (${rows.filter((r) => r.cur && r.cur.name === n).length})`)));
  const statusSel = h("select", { class: "nf-select", "aria-label": "Job status", onchange: (e) => set("status", e.target.value) }, ...[["open", "Active jobs"], ["complete", "Completed jobs"], ["all", "All jobs"]].map(([val, l]) => h("option", { value: val, selected: f.status === val }, l)));
  const search = h("label", { class: "nf-search" }, ico("search"), h("input", { type: "search", placeholder: "Search by job #, client, title or address", value: ui.ljq || "" }));
  const sIn = search.querySelector("input"); sIn.addEventListener("input", () => { clearTimeout(ui.ljqT); ui.ljqT = setTimeout(() => { ui.ljq = sIn.value; ui.ljn = 50; ui.ljqFocus = true; draw(); }, 250); });
  if (ui.ljqFocus) { ui.ljqFocus = false; setTimeout(() => { const x = document.querySelector(".nf-body .nf-search input"); if (x) { x.focus(); x.setSelectionRange(x.value.length, x.value.length); } }, 0); }
  const shown = list.slice(0, ui.ljn);
  v.append(panel(null, null, h("div", { class: "nf-listbar" }, seg("num", [["all", "All", rows.length], ["1", "Stage 1", count("1")], ["2", "Stage 2", count("2")], ["3", "Stage 3+", count("3")], ["alldone", "All stages done", count("alldone")], ["none", "No stages", count("none")]].filter(([k, , n]) => k === "all" || k === f.num || n)),
      h("div", { class: "nf-acts" }, btn(`Locate issues (${nLoc})`, () => set("loc", !f.loc), f.loc ? "primary" : "secondary", { icon: "alert" }), nameSel, statusSel)), search,
    list.length ? table([{ l: "Job" }, { l: "Current stage" }, { l: "Progress", cls: "hide-sm" }, { l: "Next date", cls: "hide-sm" }, { l: "Value", cls: "num hide-sm" }, { l: "", cls: "chev" }],
      shown.map((r) => ({ go: () => go({ type: "ljob", id: r.j.id }), cells: [cellMain(r.j.title || r.j.type || "Job " + r.j.jobNumber, [`Job ${r.j.jobNumber}`, r.j.customer, cityOf(r.j.address)].filter(Boolean).join(" · ")),
        r.cur ? h("span", { class: "nf-cur" }, el("span", "nf-num", String(r.i + 1)), h("span", {}, el("b", null, r.cur.name), h("small", {}, `Stage ${r.i + 1} of ${r.ss.length} · `, stBadge(r.cur), r.locBad ? badge("loc_missing", "Locate issue") : null))) : el("span", "nf-muted", r.ss.length ? "All stages done" : "No stages"),
        r.ss.length ? h("span", { class: "nf-prog" }, h("span", { class: "nf-bar" }, h("i", { style: `width:${Math.round(100 * r.done / r.ss.length)}%` })), el("small", null, `${r.done} of ${r.ss.length}`)) : "—",
        r.cur ? (r.cur.date ? cellMain(fmtD(r.cur.date), r.cur.crewName || "No crew") : el("span", "nf-warn-t", "Not booked")) : "—", $m(m ? jobBudget(r.j) : Number(r.j.value) || 0), ico("chev")] })),
      "minmax(0,1.6fr) minmax(0,1.5fr) 120px minmax(0,1fr) 110px 24px") : empty("brief", "No jobs match", "Try another stage, status or search."),
    list.length ? h("div", { class: "nf-more" }, el("span", null, `Showing ${shown.length.toLocaleString("en-CA")} of ${list.length.toLocaleString("en-CA")}`), shown.length < list.length ? btn("Show 50 more", () => { ui.ljn += 50; draw(); }, "secondary") : null) : null));
}

// ---- One job
function liveJobPage(v, j) {
  const I = jobInfo(j), W = wfJob(j), ss = jobStagesL(j.jobNumber), m = money5(), lines = rawLines(j), t = today(), st = curStage(j);
  const cos = m ? jobCOs(j) : [], bud = m ? jobBudget(j) : Number(j.value) || 0, billed = m ? jobBilled(j) : 0, jc = C.jobCost ? C.jobCost(j, ui.jcSeen !== j.id) : { ready: false }; ui.jcSeen = j.id;
  const lab = jc.ready ? jc.labourCost : 0, mat = jc.ready ? jc.matCost : 0, dmg = jc.ready ? jc.dmgCost || 0 : 0, margin = jc.ready && bud && (lab || mat || dmg) ? Math.round(100 * (bud - lab - mat - dmg) / bud) : null, sg = signoffOf(j);
  const completeBtn = jStatus(j) === "open" && C.completeJob ? btn("Complete job", async () => {
    if (!(ss.length && ss.every((s) => s.status === "done")) && !(await uiConfirm("Some stages aren't done. Complete the job anyway?"))) return;
    if (!sg && !(await uiConfirm("The client hasn't signed off on the work. Complete the job anyway?"))) return;
    try { await C.completeJob(j); C.toast(`Job ${j.jobNumber} completed in the Job List`); } catch (e) { C.toast(jobErr(e), 6000); } }, "ghost", { icon: "check" }) : null;
  v.append(recHead({ type: "jobs", title: j.title || j.type || `Job ${j.jobNumber}`, eyebrow: `Job ${j.jobNumber}${j.type && j.title ? " · " + j.type : ""}`, badges: [jBadge(j), st.locBad ? badge("loc_missing", "Locate issue") : null, j.statusSource === "jobber" || !j.statusSource ? null : null],
    sub: [I.c ? h("button", { class: "nf-link", type: "button", onclick: () => go({ type: "lclient", id: I.c.id }) }, I.name) : el("span", null, I.name), I.phone ? h("a", { class: "nf-addr", href: "tel:" + digits(I.phone) }, ico("phone"), I.phone) : null, I.phone ? callB(I.phone) : null, I.address ? h("span", { class: "nf-addr" }, ico("pin"), I.address) : null],
    actions: [completeBtn, C.openJob ? btn("Open in Job List", () => C.openJob(j), "ghost", { icon: "brief" }) : null, btn("Add stage", () => addStageSheet(j), "secondary", { icon: "layers" }), m ? btn("New invoice", () => newInvoiceSheet(j), "primary", { icon: "receipt" }) : null],
    kpis: [["Contract value", $m(bud), cos.some((c) => c.status === "approved") ? "incl. change orders" : null], ["Stages", `${st.done} of ${ss.length}`, st.cur ? st.cur.name + " next" : null], ["Invoiced", m ? $m(billed) : "—", m && bud ? Math.round(100 * billed / bud) + "% of contract" : null],
      ["Margin so far", margin == null ? "—" : margin + "%", margin == null ? (jc.ready ? "no costs yet" : "loading costs…") : `${$m(bud - lab - mat - dmg)} ${bud - lab - mat - dmg < 0 ? "loss" : "profit"}${dmg ? " after damage" : ""}`, margin != null && margin < 30 ? "warn" : margin != null ? "ok" : ""]] }));
  // Scope
  const q = m ? jobQuote(j) : null;
  const scope = panel("Scope", { icon: "file", sub: q ? `Copied from the approved ${qL(q)}. Prices are as sold.` : "Line items from the Job List", action: m ? btn("Change order", () => coSheetL(j), "ghost", { icon: "plus" }) : null },
    lines.length ? table(LINE_COLS, lineRows(lines, false), LINE_TPL, { foot: ["Job value", "", "", $m(Number(j.value) || 0)] }) : el("p", "nf-muted", "No line items on the Job List row."),
    ...cos.map((co) => h("div", { class: "nf-sub" }, h("div", { class: "nf-sub-h" }, ico("swap", "t-changeOrders"), h("button", { type: "button", class: "nf-link", onclick: () => coView(j, co) }, coL(co)), co.status === "approved" ? badge("approved", "Signed") : badge("codraft"),
        el("small", "nf-muted", `${co.title ? co.title + " · " : ""}${$m(coSum(co))}`), co.status === "draft" ? btn("Get signature", () => coView(j, co), "secondary", { icon: "pen" }) : null), table(LINE_COLS, lineRows(co.lines, false), LINE_TPL))));
  // Stages
  let stages;
  if (!ss.length) { const plan = stagePlan(L.settings, jobLines(j));
    stages = panel("Stages", { icon: "layers", sub: "Set by the line items. Each stage has its own checklists from Settings.", action: btn("Add stage", () => addStageSheet(j), "ghost", { icon: "plus" }) },
      plan.length ? table([{ l: "#" }, { l: "Stage" }, { l: "Checklists", cls: "hide-sm" }], plan.map((p, i) => ({ cells: [el("span", "nf-num", String(i + 1)), cellMain(p.def.name, "From: " + p.from.join(", ")), stageSize(LIVE_E, p.def)] })), "30px minmax(0,2fr) minmax(0,1fr)") : null,
      plan.length ? h("div", { class: "nf-form-a" }, btn(`Create ${plan.length} stage${plan.length === 1 ? "" : "s"}`, async (ev) => { ev.currentTarget.disabled = true; try { await createStages(j, plan.map((p) => p.def)); C.toast("Stages created"); } catch (e) { ev.currentTarget.disabled = false; C.toast(jobErr(e), 6000); } }, "primary", { icon: "check" }))
        : empty("layers", "No stages yet", "None of this job's line items match a work type in Settings.", btn("Add stage", () => addStageSheet(j), "primary", { icon: "plus" })));
  } else stages = panel("Stages", { icon: "layers", sub: "Set by the line items. Each stage has its own checklists from Settings.", action: btn("Add stage", () => addStageSheet(j), "ghost", { icon: "plus" }) },
    table([{ l: "#" }, { l: "Stage" }, { l: "When", cls: "hide-sm" }, { l: "Checklist", cls: "hide-sm" }, { l: "Status" }, { l: "", cls: "chev" }],
      ss.map((s, i) => ({ go: () => go({ type: "lstage", id: s.id }), cells: [el("span", "nf-num" + (s.status === "done" ? " done" : ""), String(i + 1)), cellMain(s.name, s.needsLocate ? "Digs: needs a locate" : ""),
        s.date ? cellMain(stDays(s).length > 1 ? `${fmtD(stDays(s)[0])} – ${fmtD(stDays(s).slice(-1)[0])}` : fmtD(s.date), s.crewName || "No crew yet") : el("span", "nf-muted", "Not booked"),
        (s.checklistIds || []).length ? `${ckFilled(s)} of ${s.checklistIds.length}` : "—", h("span", { class: "nf-inline" }, stBadge(s), s.needsLocate && s.status !== "done" && s.date && !stLocOk(s, s.date < t ? t : s.date) ? badge("loc_missing", "No locate") : null), ico("chev")] })),
      "30px minmax(0,2fr) minmax(0,1fr) 76px 150px 24px"));
  const main = [scope, stages, liveLocPermitPanel(j, ss), liveCostingPanel(j, jc, bud), liveMatsPanel(j, lines, cos, jc, bud), liveCloseout(j, ss), liveOnsitePanel(j), liveComms(j, ss), filesPanel(jobInfo(j).c || null, j), m ? liveBillingPanel(j) : null];
  v.append(layout(main, [m ? liveTracker({ job: j }) : null, liveWarrantySide(j), liveJobClient(j, I), liveActivity(jobEvents(j))]));
}
function liveLocPermitPanel(j, ss) {
  const W = wfJob(j), Lc = W.locate, P = W.permit, dig = ss.filter((s) => s.needsLocate && s.status !== "cancelled"), state = locS(j), exp = Lc ? locExpiry({ settings: L.settings || { locateDays: 60 } }, Lc) : null, t = today();
  const bad = dig.find((s) => s.status !== "done" && (s.date ? !stLocOk(s, s.date < t ? t : s.date) : state !== "valid" && state !== "expiring"));
  const msg = bad ? callout(LOCCALL[state] || "danger", "alert", el("b", null, state === "missing" ? "No locate yet" : state === "requested" ? "Waiting for the utilities to mark" : state === "expiring" ? "Locate expires soon" : "Locate not valid for the dig date"),
    el("p", null, `${bad.name}${bad.date ? " is booked " + fmtD(bad.date) : " isn't booked yet"}. Digging stages can be booked, but they can't be completed until there's a locate valid on that day.`)) : null;
  const pk = P ? (PERMIT[P.status] || PERMIT.none) : null;
  return panel("Locates & permits", { icon: "alert", sub: dig.length ? "Needed for: " + dig.map((x) => x.name).join(", ") : "No stage on this job digs, so no locate is needed.",
    action: [btn("Locate sheets", () => locUploadSheet(j), "secondary", { icon: "file" }), btn(Lc && Lc.ticket ? "Edit locate" : "Add locate", () => locateSheetL(j), "ghost", { icon: "edit" }), btn(P ? "Edit permit" : "Permit", () => permitSheetL(j), "ghost")] }, msg, locDocsBlock(j),
    kv([["Locate ticket", Lc && Lc.ticket ? h("span", { class: "nf-inline" }, el("b", null, Lc.ticket), dig.length ? badge("loc_" + state) : null) : "None"], ["Requested", Lc && Lc.requested ? fmtD(Lc.requested) : null], ["Marked", Lc && Lc.marked ? fmtD(Lc.marked) : null],
      ["Valid until", exp ? `${fmtD(exp)} ${Lc.fromDocs && Lc.expires ? "(first sheet to run out)" : Lc.expires ? "(date on the ticket)" : `(${(L.settings && L.settings.locateDays) || 60} days from marking)`}` : null],
      ["Utilities", Lc && Lc.ticket ? h("div", { class: "nf-flow" }, ...UTIL.map(([k, l]) => el("span", "nf-chip util" + (utilMap(Lc.utilities)[k] ? " ok" : " pend"), (utilMap(Lc.utilities)[k] ? "✓ " : "Waiting · ") + utilLbl(Lc, k, l)))) : null],
      ["Permit", P ? h("span", { class: "nf-inline" }, h("span", { class: "nf-badge " + pk[0] }, el("i"), pk[1]), P.number ? el("span", null, P.number + (P.issued ? " · issued " + fmtD(P.issued) : "")) : null) : "Not recorded"]]));
}
// v113: change orders, incidents and damage reports from Onsite Tools filed on this job. Completed damage counts in Job costing.
const OS_KIND = { co: ["swap", "Change order request"], dr: ["alert", "Damage"], ir: ["shield", "Incident"], ji: ["check", "Jobsite inspection"], ws: ["shield", "Warranty visit"] };
const OS_ST = { new: ["warn", "New"], review: ["info", "In review"], approved: ["ok", "Approved"], declined: ["neutral", "Declined"], done: ["ok", "Completed"], closed: ["ok", "Closed"], complete: ["ok", "Done"] };
function liveOnsitePanel(j) {
  if (!C.onsite || !C.onsiteOnJob) return null;
  const o = C.onsite(), rows = [["co", o.cos], ["dr", o.dr], ["ir", o.ir], ["ji", o.ji || []], ["ws", o.ws || []]].flatMap(([k, list]) => C.onsiteOnJob(j, list).map((x) => ({ k, x }))).sort((a, b) => b.x.createdAt - a.x.createdAt);
  const dmg = rows.filter((r) => r.k === "dr" && r.x.status === "done" && r.x.cost != null).reduce((n, r) => n + Number(r.x.cost || 0), 0), open = rows.filter((r) => ["new", "review"].includes(r.x.status)).length;
  return panel("Onsite reports", { icon: "alert", sub: "Change orders, incidents and damage the crews filed on this job from Onsite Tools, and jobsite inspections. Completed damage is counted in Job costing." },
    rows.length ? h("div", { class: "nf-kvline" }, el("span", null, `${rows.length} report${rows.length === 1 ? "" : "s"}${open ? ` · ${open} to handle` : ""}`), dmg ? el("b", null, `Damage cost ${$m(dmg)}`) : null) : null,
    rows.length ? table([{ l: "Report" }, { l: "From", cls: "hide-sm" }, { l: "Status" }, { l: "Cost", cls: "num" }, { l: "", cls: "chev" }],
      rows.map(({ k, x }) => ({ go: () => C.openOnsite(k, x), cells: [h("span", { class: "nf-inline" }, ico(OS_KIND[k][0]), cellMain(`${OS_KIND[k][1]} ${x.number || ""}`, String(k === "ji" ? `${x.summary || ""} · foreman ${x.foremanName || ""}` : k === "ws" ? `${x.summary || ""} · ${x.reason || ""}` : x.problem || x.statement || x.what || x.description || "").slice(0, 80))),
        cellMain(x.createdByName || "—", fmtW(x.createdAt)), h("span", { class: "nf-badge " + (OS_ST[x.status] || ["neutral"])[0] }, el("i"), (OS_ST[x.status] || ["", x.status])[1]), k === "dr" && x.cost != null ? $m(x.cost) : el("span", "nf-muted", "—"), ico("chev")] })),
      "minmax(0,2fr) minmax(0,1fr) 120px 100px 24px") : el("p", "nf-muted", o.loaded ? "Nothing filed on this job." : "Loading…"));
}
function liveCostingPanel(j, jc, bud) {
  if (!jc.ready) return panel("Job costing", { icon: "dollar", sub: "Time clock hours and Stockroom checkouts on this job number" }, el("p", "nf-muted", jc.error ? "Couldn't load: " + jc.error : "Loading time and Stockroom movements…"));
  const lab = jc.labourCost, mat = jc.matCost, dmg = jc.dmgCost || 0, left = r2(bud - lab - mat - dmg);
  return panel("Job costing", { icon: "dollar", sub: "Time clock hours × pay rates, Stockroom checkouts less returns, and completed damage on this job number. Admins only." },
    h("div", { class: "nf-costbar" + (dmg ? " five" : "") }, ...[["Contract", bud, ""], ["Labour", lab, "lab"], ["Materials", mat, "mat"], dmg ? ["Damage", dmg, "dmg"] : null, ["Left", left, "left"]].filter(Boolean).map(([l, n, c]) => h("div", { class: c }, el("span", null, l), el("b", null, $m(n))))),
    bud ? h("div", { class: "nf-stack", role: "img", "aria-label": `Labour ${$m(lab)}, materials ${$m(mat)}${dmg ? `, damage ${$m(dmg)}` : ""}, left ${$m(left)}` }, ...[["lab", lab], ["mat", mat], ["dmg", dmg], ["left", Math.max(0, left)]].filter(([, n]) => n > 0).map(([c, n]) => h("i", { class: c, style: `flex:${n}` }))) : null,
    dmg ? h("div", {}, el("div", "nf-label", "Damage"), table([{ l: "Report" }, { l: "Caused by", cls: "hide-sm" }, { l: "Cost", cls: "num" }], jc.damages.map((x) => ({ go: C.openOnsite ? () => C.openOnsite("dr", x) : null, cells: [cellMain(x.number || "Damage", String(x.statement || "").slice(0, 70)), (x.blameNames || []).join(", ") || x.blameOther || "—", $m(x.cost)] })), "minmax(0,2fr) minmax(0,1fr) 100px", { foot: ["Total", "", $m(dmg)] })) : null,
    h("div", { class: "nf-split" },
      h("div", {}, el("div", "nf-label", "Labour"), jc.labour.length ? table([{ l: "Employee" }, { l: "Hours", cls: "num" }, { l: "Cost", cls: "num" }], jc.labour.map((r) => ({ cells: [cellMain(r.name, r.rate != null ? `${$m(r.rate)}/h · ${r.days.length} day${r.days.length === 1 ? "" : "s"}` : "No pay rate on file"), (Math.round(r.hours * 10) / 10).toString(), r.cost != null ? $m(r.cost) : "—"] })), "minmax(0,1fr) 60px 100px", { foot: ["Total", (Math.round(jc.hours * 10) / 10).toString(), $m(lab)] })
        : el("p", "nf-muted", jc.labourFrom === "jobber" && lab ? `${$m(lab)} labour from the Jobber export.` : "No time entries yet.")),
      h("div", {}, el("div", "nf-label", "Materials"), jc.materials.length ? table([{ l: "Item" }, { l: "Qty", cls: "num" }, { l: "Cost", cls: "num" }], jc.materials.map((x) => ({ cells: [cellMain(x.name, `${x.moves.length} movement${x.moves.length === 1 ? "" : "s"}`), String(x.qty), $m(x.cost)] })), "minmax(0,1fr) 60px 100px", { foot: ["Net", "", $m(mat)] }) : el("p", "nf-muted", "Nothing issued yet."))),
    jc.noRate && jc.noRate.length ? callout("warn", "alert", el("p", null, `No pay rate on file for ${jc.noRate.map((r) => r.name).join(", ")}, so their hours aren't costed. Add it in Employees.`)) : null);
}
function liveMatsPanel(j, lines, cos, jc, bud) {
  const items = stockItems(), all = lines.concat(...cos.filter((c) => c.status === "approved").map((c) => c.lines)), need = new Map(), missing = [];
  all.forEach((l) => { const b = l.pbId ? pbList().find((x) => x.id === l.pbId) || pbMatch(l.name) : pbMatch(l.name); const mats = b ? lextra(b.id).materials || [] : [];
    if (!b || !mats.length) { if (l.name) missing.push(l.name); return; }
    mats.forEach((mm) => { const it = items.find((x) => x.id === mm.itemId); if (!it) return; const r = need.get(it.id) || { it, qty: 0, from: [] }; r.qty += (Number(mm.qty) || 0) * (l.qty == null ? 1 : Number(l.qty) || 0); if (!r.from.includes(l.name)) r.from.push(l.name); need.set(it.id, r); }); });
  const issued = new Map((jc.ready ? jc.materials : []).map((x) => [x.key, x])), rows = [...need.values()], cost = r2(rows.reduce((n, r) => n + r.qty * (Number(r.it.cost) || 0), 0));
  return panel("Materials", { icon: "truck", sub: "Estimate from the line items (Settings › Line items), next to what Stockroom issued to this job", action: btn("Line items", () => { ui.ltab = "lsettings"; ui.stack = []; draw(); }, "ghost", { icon: "gear" }) },
    rows.length ? table([{ l: "Material" }, { l: "Needed", cls: "num" }, { l: "Issued", cls: "num" }, { l: "Est. cost", cls: "num hide-sm" }],
      rows.map((r) => { const u = issued.get(r.it.id) || [...issued.values()].find((x) => normName(x.name) === normName(r.it.name)), unit = r.it.unit || "pcs";
        return { cells: [cellMain(r.it.name, "For: " + r.from.join(", ")), `${Math.round(r.qty * 100) / 100} ${unit}`, u ? h("span", { class: u.qty > r.qty ? "nf-warn-t" : "" }, `${u.qty} ${unit}`) : el("span", "nf-muted", "—"), $m(r2(r.qty * (Number(r.it.cost) || 0)))] }; }),
      "minmax(0,1.6fr) 110px 100px 110px", { foot: ["Estimated materials", "", "", $m(cost)] }) : el("p", "nf-muted", "None of these line items has materials set in Settings › Line items."),
    rows.length && bud ? h("div", { class: "nf-kvline" }, el("span", null, "Materials as a share of the price"), el("b", null, `${Math.round(100 * cost / bud)}%`)) : null,
    missing.length && rows.length ? callout("warn", "alert", el("p", null, `No materials set for: ${[...new Set(missing)].join(", ")}`)) : null);
}
function liveCloseout(j, ss) {
  const sg = signoffOf(j), cks = ss.flatMap((s) => (s.checklistIds || []).map((cid) => ({ s, cid, c: ((C.ckDefs ? C.ckDefs() : []) || []).find((x) => x.id === cid), run: ckDone(s, cid) })));
  return panel("Closeout", { icon: "camera", sub: "Each stage's checklists (photos are in each filled checklist) and the client's sign-off" },
    cks.length ? h("div", { class: "nf-checklist" }, ...cks.map((x) => h("button", { class: "nf-chk-row" + (x.run ? " on" : ""), type: "button", onclick: () => go({ type: "lstage", id: x.s.id }) }, ico(x.run ? "check" : "list"), h("span", {}, el("b", null, `${x.s.name} · ${x.c ? x.c.name : "(checklist deleted)"}`), el("small", null, x.run ? `Filled in by ${x.run.userName || "?"}${x.run.completedAt ? " · " + fmtW(x.run.completedAt) : ""}` : "Not filled in"))))) : el("p", "nf-muted", "No checklists on this job's stages."),
    L.sgErr ? callout("danger", "lock", el("p", null, L.sgErr)) : !L.sgOk ? el("p", "nf-muted", "Loading…") : sg ? h("div", { class: "nf-sign one" }, sigBlock(sg, "Client signed off"), el("small", "nf-muted", `Taken by ${sg.by}${sg.stagesTotal ? ` · ${sg.stagesDone} of ${sg.stagesTotal} stages were done` : ""}`))
      : h("div", { class: "nf-signoff" }, h("p", {}, el("b", null, "Client sign-off"), el("br"), el("small", "nf-muted", "The client signs on the phone when the work is done. It's kept as signed.")), btn("Get client sign-off", () => liveSignoffSheet(j), "secondary", { icon: "pen" })));
}
const clientMsgL = (j, s) => { const I = jobInfo(j); return `Hi ${String(I.name || "").split(" ")[0]}, ProCore Foundation Repair is booked at ${(I.address || "your property").split(",")[0]} on ${fmtD(s.date)}. Reply to this message if you need to change it.`; };
function liveComms(j, ss) {
  const notes = Array.isArray(wfJob(j).notes) ? wfJob(j).notes : [], noteIn = h("textarea", { rows: "2", placeholder: "Add an internal note (crews and the client never see these)", maxlength: "2000" }), next = ss.find((s) => s.date && s.status !== "done" && s.date >= today());
  return panel("Communications", { icon: "msg" },
    el("div", "nf-label", "Internal notes"), notes.length ? h("ol", { class: "nf-notes" }, ...notes.slice().reverse().map((n) => h("li", {}, avatar(n.by, "sm"), h("div", {}, h("div", { class: "nf-note-h" }, el("b", null, n.by), el("small", null, fmtW(n.at))), el("p", null, n.text))))) : el("p", "nf-muted", "No notes yet."),
    h("div", { class: "nf-compose" }, noteIn, btn("Add note", async () => { const tx = noteIn.value.trim(); if (!tx) return;
      try { await C.fb.setDoc(C.fb.doc(C.db, "wfJobs", j.id), stamp2({ jobNumber: String(j.jobNumber), notes: notes.concat({ at: Date.now(), by: whoAmI(), text: tx.slice(0, 2000) }).slice(-100) }, !L.jobs.has(j.id)), { merge: true }); } catch (e) { C.toast(jobErr(e), 6000); } }, "secondary")),
    next ? h("div", { class: "nf-msg" }, h("div", { class: "nf-msg-h" }, el("span", "nf-label", "Client message preview"), el("small", null, "Not sent · no internal numbers")), el("p", null, clientMsgL(j, next)), btn("Copy", () => msgSheet({ client: jobInfo(j).name, msg: clientMsgL(j, next) }), "ghost", { icon: "msg" })) : null);
}
function liveBillingPanel(j) {
  const bud = jobBudget(j), billed = jobBilled(j), is = jobInvs(j), q = jobQuote(j), dep = depositOf(q), before = wfJob(j).billedBefore;
  return panel("Billing", { icon: "receipt", action: btn("New invoice", () => newInvoiceSheet(j), "secondary", { icon: "plus" }) },
    h("div", { class: "nf-progress" }, h("div", { class: "nf-progress-top" }, el("span", null, `${$m(billed)} invoiced of ${$m(bud)}`), el("b", null, bud ? Math.round(100 * billed / bud) + "%" : "—")), h("div", { class: "nf-bar" }, h("i", { style: `width:${bud ? Math.min(100, 100 * billed / bud) : 0}%` }))),
    kv([["Left to bill", $m(r2(bud - billed))], ["Deposit on the quote", q && q.approved ? (dep ? `${$m(dep.amount)} received · ${$m(depLeft(dep))} still to apply` : `${$m(q.approved.deposit.amount)} not received`) : "None"], ["Billed before Workflow", before != null ? $m(before) : "Not set"]]),
    is.length ? table([{ l: "Invoice" }, { l: "Status" }, { l: "Total", cls: "num" }, { l: "Due", cls: "num hide-sm" }, { l: "", cls: "chev" }], is.map((i) => ({ go: () => go({ type: "linv", id: i.id }), cells: [cellMain(iL(i), i.kind === "final" ? "Final" : i.kind === "progress" ? "Progress" : "Set amount"), invBadge(i), $m(i.total), $m(Math.max(0, invBal(i).due)), ico("chev")] })), "minmax(0,1fr) 170px 110px 110px 28px") : null,
    h("div", { class: "nf-form-a" }, btn(before != null ? "Change billed before Workflow" : "Set billed before Workflow", async () => { const x = (await uiPrompt(`How much of job ${j.jobNumber} was already invoiced (in Jobber), before tax? Leave empty to clear.`, before != null ? String(before) : "")); if (x === null) return; const n = x.trim() === "" ? null : r2(Number(x)); if (n != null && !(n >= 0)) return C.toast("Enter an amount.");
      C.fb.setDoc(C.fb.doc(C.db, "wfJobs", j.id), stamp2({ jobNumber: String(j.jobNumber), billedBefore: n }, !L.jobs.has(j.id)), { merge: true }).catch((e) => C.toast(b5Err(e), 6000)); }, "ghost")));
}
function liveWarrantySide(j) {
  const w = warrOf(j), sg = signoffOf(j), cbs = cbFor(j.jobNumber);
  const body = w ? [h("button", { class: "nf-who", type: "button", onclick: () => go({ type: "lwarr", id: j.id }) }, ico("shield", "t-warranties"), h("span", {}, el("b", null, `Warranty ${w.number}`), el("small", null, `${w.items.length} item${w.items.length === 1 ? "" : "s"} · from ${fmtY(w.start)} · ${w.holder}`)), wBadge(w))]
    : (() => { const items = L.sOk ? liveWarrantyItems(j, (sg && dayKey(sg.at)) || today()) : []; return [items.length ? h("ul", { class: "nf-rules" }, ...items.map((it) => h("li", {}, ico("check"), el("span", null, `${it.name}: ${wtyText(it).toLowerCase()}${it.transferable ? ", transferable" : ""}`)))) : el("p", "nf-muted", "None of these line items carry a warranty in Settings › Line items."),
      items.length ? h("div", { class: "nf-form-a" }, btn("Issue certificate", () => issueSheet(j), sg ? "primary" : "secondary", { icon: "shield" })) : null]; })();
  return panel("Warranty", { icon: "shield", sub: w ? null : "Issued once the client signs off" }, ...body, cbs.length ? h("div", {}, el("div", "nf-label nf-gap", "Warranty callbacks"), ...cbs.map(cbRow)) : null);
}
function liveJobClient(j, I) {
  return panel("Client", { icon: "user" }, I.c ? h("button", { class: "nf-who", type: "button", onclick: () => go({ type: "lclient", id: I.c.id }) }, avatar(I.name), h("span", {}, el("b", null, I.name), el("small", null, I.phone || ""))) : h("div", { class: "nf-who" }, avatar(I.name || "?"), h("span", {}, el("b", null, I.name || "—"), el("small", null, I.phone || ""))),
    h("div", { class: "nf-site" }, el("span", "nf-label", "Service property"), el("b", null, (I.p && I.p.label) || I.address.split(",")[0] || "—"), el("span", null, I.address || ""), I.access ? el("small", null, "Access: " + I.access) : null),
    I.c ? null : el("p", "nf-muted nf-foot", "Not linked to a client yet: use Build from Job List."));
}
// Activity: rebuilt from the records' own dates (who did what, when).
function liveActivity(evs) {
  const items = evs.filter((e) => e.at).sort((a, b) => b.at - a.at).slice(0, 10);
  return panel("Activity", { icon: "clock" }, items.length ? h("ol", { class: "nf-feed" }, ...items.map((a) => h("li", {}, el("span", null, a.text), el("small", null, `${fmtW(a.at)}${a.by ? " · " + a.by : ""}`)))) : el("p", "nf-muted", "Nothing yet."));
}
function jobEvents(j) {
  const out = [], add = (at, text, by) => out.push({ at, text, by }), m = money5(), q = m ? jobQuote(j) : null, sg = signoffOf(j), w = warrOf(j);
  if (q) { add(q.createdAt, `${qL(q)} created`, q.createdBy); if (q.approved) add(q.approved.at, `${qL(q)} approved by ${q.approved.signature.name}`, q.approved.by); if (q.convertedAt) add(q.convertedAt, `Job ${j.jobNumber} made from ${qL(q)}`, q.updatedBy); }
  jobStagesL(j.jobNumber).forEach((s) => { add(s.createdAt, `Stage "${s.name}" added`, s.createdBy); if (s.startedAt) add(s.startedAt, `${s.name} started`, null); if (s.completedAt) add(s.completedAt, `${s.name} done`, s.completedBy); });
  if (sg) add(sg.at, `${sg.name} signed off the work`, sg.by); if (w) add(w.issuedAt, `Warranty ${w.number} issued`, w.issuedBy);
  if (m) { jobCOs(j).forEach((c) => { add(c.createdAt, `${coL(c)} drafted`, c.createdBy); if (c.approvedAt) add(c.approvedAt, `${coL(c)} signed by ${c.signature.name}`, null); });
    L.invs.filter((i) => i.jobId === j.id).forEach((i) => { add(i.createdAt, `Invoice drafted · ${$m(i.total)}`, i.createdBy); if (i.issuedAt) add(i.issuedAt, `${iL(i)} issued`, i.issuedBy); if (i.voidedAt) add(i.voidedAt, `${iL(i)} voided`, null); });
    okPays().filter((p) => L.invs.some((i) => i.id === p.invoiceId && i.jobId === j.id) || (q && p.quoteId === q.id && p.kind === "deposit")).forEach((p) => add(p.at, `${p.kind === "deposit" ? "Deposit" : "Payment"} of ${$m(p.amount)} recorded`, p.by)); }
  return out;
}
function clientEvents(c, jobs) {
  const out = [{ at: c.createdAt, text: `${c.name} added${c.source === "joblist" ? " from the Job List" : ""}`, by: c.createdBy }];
  if (money5()) L.quotes.filter((q) => q.clientId === c.id).forEach((q) => { out.push({ at: q.createdAt, text: `${qL(q)} created`, by: q.createdBy }); if (q.approved) out.push({ at: q.approved.at, text: `${qL(q)} approved`, by: q.approved.by }); });
  jobs.forEach((j) => out.push(...jobEvents(j).filter((e) => !/^Quote/.test(e.text))));
  return out;
}

// ---- One stage
function liveStagePage(v, s) {
  const j = jbById(s.jobId) || { id: s.jobId, jobNumber: s.jobNumber, title: s.title }, all = jobStagesL(s.jobNumber), n = all.findIndex((y) => y.id === s.id) + 1, t = today();
  const cks = (s.checklistIds || []).map((cid) => ({ cid, c: ((C.ckDefs ? C.ckDefs() : []) || []).find((x) => x.id === cid), run: ckDone(s, cid), runs: ckRunsFor(s, cid) })), left = cks.filter((x) => !x.run).length;
  const on = s.date && s.date > t ? s.date : t, locBad = s.needsLocate && s.status !== "done" && !stLocOk(s, on);
  v.append(recHead({ type: "visits", title: s.name, eyebrow: `Stage ${n} of ${all.length} · Job ${s.jobNumber}`, badges: [stBadge(s)], sub: [j.id ? h("button", { class: "nf-link", type: "button", onclick: () => go({ type: "ljob", id: j.id }) }, j.title || "Job " + s.jobNumber) : null, s.clientName ? el("span", null, s.clientName) : null, s.address ? h("span", { class: "nf-addr" }, ico("pin"), s.address) : null],
    actions: [s.status === "open" && s.date && !stBlocker(s) ? btn("Start", async () => { try { await setStageStatus(s, "inprog"); } catch (e) { C.toast(jobErr(e)); } }, "secondary") : null,
      s.status !== "done" ? (stBlocker(s) ? null : stReview(s) ? btn("Approve and complete", () => approveStage(s), "primary", { icon: "check" }) : btn("Complete stage", () => tryComplete(s), "primary", { icon: "check" })) : btn("Reopen", async () => { if (!(await uiConfirm(`Reopen "${s.name}"?`))) return; try { await setStageStatus(s, "open"); } catch (e) { C.toast(jobErr(e)); } }, "ghost")],
    kpis: [["Date", s.date ? (stDays(s).length > 1 ? `${fmtD(stDays(s)[0])} – ${fmtD(stDays(s).slice(-1)[0])}` : fmtD(s.date)) : "Not booked"], ["Crew", s.crewName || "Not assigned"], ["Checklists", cks.length ? `${cks.length - left} of ${cks.length}` : "—", cks.length ? (left ? `${left} not filled in` : "all filled in") : null, cks.length && !left ? "ok" : ""], ["Days", String(s.days || 1)]] }));
  const lc = s.needsLocate && s.status !== "done" ? (locBad ? callout("danger", "alert", el("b", null, "No valid locate for this dig"), h("p", {}, `${LOCTXT[locS(j, on)]}. It can be booked, but it can't be completed until there's a locate valid on its date. `, j.id ? h("button", { class: "nf-link", type: "button", onclick: () => go({ type: "ljob", id: j.id }) }, "Open the job to add it") : null))
    : callout("info", "check", el("p", null, `Locate ${(wfJob(j).locate || {}).ticket || ""} is valid ${s.date ? "on " + fmtD(on) : "today"}${locExpiry({ settings: L.settings || { locateDays: 60 } }, wfJob(j).locate) ? `; relocate by ${fmtD(locExpiry({ settings: L.settings || { locateDays: 60 } }, wfJob(j).locate))}` : ""}.`))) : null;
  const chk = panel("Checklists", { icon: "list", sub: "The checklists you built in the app, set on this stage in Settings. Filled in on the phone like any other checklist." },
    cks.length ? h("div", { class: "nf-checklist" }, ...cks.map((x) => h("div", { class: "nf-chk-row" + (x.run ? " on" : "") }, ico(x.run ? "check" : "list"), h("span", {}, el("b", null, x.c ? x.c.name : "(checklist deleted)"), el("small", null, x.run ? `Filled in by ${x.run.userName || "?"}${x.run.completedAt ? " · " + fmtW(x.run.completedAt) : ""}` : x.runs.length ? "Started, not sent yet" : "Not filled in")),
      x.c && C.openFill ? btn(x.run ? "Open" : "Fill in", () => C.openFill(x.cid, runKey(s)), x.run ? "ghost" : "secondary") : null))) : el("p", "nf-muted", "No checklist on this stage."));
  const date = h("input", { type: "date", value: s.date || "" }), days = h("input", { type: "number", min: "1", max: "30", value: String(s.days || 1) }), crew = h("select", {}, h("option", { value: "" }, "No crew"), ...crewsL().filter((c) => c.active !== false).map((c) => h("option", { value: c.id, selected: c.id === s.crewId }, c.name)));
  const booking = s.status === "done" ? null : panel("Booking", { icon: "calendar", sub: "Booking here also fills Job Scheduling for that crew and day." }, h("div", { class: "nf-form" }, h("label", {}, el("span", null, "First day"), date), h("label", {}, el("span", null, "Days"), days), h("label", {}, el("span", null, "Crew"), crew)),
    h("div", { class: "nf-form-a" }, s.date ? btn("Clear booking", async () => { if (!(await uiConfirm("Take this stage off the schedule? Its Job Scheduling days are cleared too."))) return; try { await bookStage(s, null); } catch (e) { C.toast(jobErr(e), 6000); } }, "ghost") : null,
      btn("Save booking", () => { if (!date.value || !crew.value) return C.toast("Pick the day and the crew."); bookSheet(s, { date: date.value, days: Math.max(1, Math.min(30, Number(days.value) || 1)), crewId: crew.value }); }, "primary")),
    btn("Remove stage from the job", async () => { if (!(await uiConfirm(`Remove the "${s.name}" stage from this job?${s.date ? " Its Job Scheduling days are cleared too." : ""}`))) return; try { if (s.date) await bookStage(s, null); await C.fb.updateDoc(C.fb.doc(C.db, "wfStages", s.id), stamp2({ status: "cancelled" })); ui.stack.pop(); draw(); } catch (e) { C.toast(jobErr(e)); } }, "ghost"));
  const wb = stBlocker(s), waitC = wb ? callout("info", "lock", el("b", null, `Waiting on ${stLabelN(wb)}`), el("p", null, "This stage opens when that one is completed or approved. You can still book it and send it out; they see it as not ready yet.")) : null;
  v.append(layout([waitC, reviewPanel(s), lc, chk, booking, asgPanel(s), s.date && j.id && jbById(j.id) ? panel("Client message", { icon: "msg", sub: "Preview only. Nothing is sent." }, h("div", { class: "nf-msg" }, el("p", null, clientMsgL(j, s))), btn("Copy", () => msgSheet({ client: s.clientName, msg: clientMsgL(j, s) }), "ghost", { icon: "msg" })) : null],
    [!money5() || !jbById(s.jobId) ? null : liveTracker({ job: jbById(s.jobId) }), panel("On site", { icon: "users", sub: "What the crew sees with this stage" }, kv([["Client", s.clientName || "—"], ["Phone", s.clientPhone || "—"], ["Address", s.address || "—"], ["Access", s.access || "—"]])),
      liveActivity([{ at: s.createdAt, text: "Stage added", by: s.createdBy }, { at: s.startedAt, text: "Started" }, { at: s.completedAt, text: "Done", by: s.completedBy }])]));
}

// ---- Schedule: list by day, or the crew week
function liveScheduleTab(v) {
  const modeSeg = h("div", { class: "nf-seg", role: "tablist" }, ...[["list", "List", "list"], ["week", "Crew week", "calendar"]].map(([k, l, i]) => h("button", { type: "button", role: "tab", "aria-selected": String((ui.lsv || "list") === k), class: (ui.lsv || "list") === k ? "on" : "", onclick: () => { ui.lsv = k; draw(); } }, ico(i), l)));
  if (ui.lsv === "week") { const box = h("div"); liveWeekTab(box); const ph = box.querySelector(".nf-pagehead .nf-acts"); if (ph) ph.prepend(modeSeg); else v.append(modeSeg); return v.append(...box.childNodes); }
  if (L.jerr) return v.append(callout("danger", "lock", el("p", null, L.jerr))); if (!L.stOk) return v.append(empty("refresh", "Loading…", ""));
  const t = today(), from = addDays(t, ui.lpast ? -30 : -7), open = new Set(liveJobs().filter((j) => jStatus(j) === "open").map((j) => j.id));
  const vs = L.stages.filter((s) => s.status !== "cancelled" && (s.date ? s.date >= from : open.has(s.jobId) && s.status !== "done")).sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999") || (a.order ?? 99) - (b.order ?? 99)), groups = new Map();
  vs.forEach((s) => { const k = s.date || "none"; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); });
  const label = (k) => k === "none" ? "To be booked" : k === t ? "Today · " + fmtD(k) : k === addDays(t, 1) ? "Tomorrow · " + fmtD(k) : new Date(k + "T12:00:00").toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric", year: k.slice(0, 4) !== t.slice(0, 4) ? "numeric" : undefined });
  v.append(pageHead("Schedule", `${vs.filter((s) => s.date && s.date >= t && s.status !== "done").length} upcoming stages · ${vs.filter((s) => !s.date).length} to book · showing from ${fmtD(from)}`, [modeSeg, btn(ui.lpast ? "Last 7 days only" : "Show last 30 days", () => { ui.lpast = !ui.lpast; draw(); }, "secondary", { icon: "clock" })]));
  if (!vs.length) v.append(empty("calendar", "Nothing booked", "Book stages from a job."));
  [...groups.entries()].forEach(([k, list]) => v.append(h("section", { class: "nf-day" + (k !== "none" && k < t ? " past" : "") + (k === t ? " today" : "") }, el("h3", null, label(k)),
    h("div", { class: "nf-day-list" }, ...list.map((s) => h("button", { class: "nf-visit", type: "button", onclick: () => go({ type: "lstage", id: s.id }) }, h("span", { class: "nf-visit-time" }, el("b", null, s.date ? `Day ${stDays(s).indexOf(k) + 1 || 1}` : "—"), el("small", null, s.date && (s.days || 1) > 1 ? `of ${s.days}` : "")),
      h("span", { class: "nf-visit-main" }, el("b", null, `${s.name} · Job ${s.jobNumber}${s.title ? " · " + s.title : ""}`), h("small", {}, ico("pin"), s.address || ""), s.needsLocate && s.status !== "done" && s.date && !stLocOk(s, s.date < t ? t : s.date) ? badge("loc_missing", "No locate") : null), s.crewName ? el("span", "nf-crew", s.crewName) : null, stBadge(s)))))));
}

// ===== Locate PDFs (v96): read the ticket, utilities and dates from an emailed locate sheet.
const MON3 = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const LOC_UTIL = [["gas", /enbridge|union gas|\bgas\b|natural gas/i], ["hydro", /hydro|electric|power|\bhol\b|alectra|\bhydro one\b/i], ["bell", /\bbell\b|rogers|telus|videotron|cogeco|cable|fib(?:re|er)|telecom|communications/i], ["water", /water|city of ottawa|municipal/i], ["sewer", /sewer|storm|sanitary|city of ottawa|municipal/i]];
const isoOk = (y, m, d) => { if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null; const t = new Date(y, m - 1, d); return t.getMonth() === m - 1 ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null; };
// Every date in the text, with where it sits. Numeric a/b/yyyy is read month-first (how locators print it) unless that can't be a date.
function locDates(text) {
  const out = [], push = (i, len, iso) => iso && out.push({ i, len, iso });
  const MN = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
  let m, r = /\b(20\d\d)[-\/.](\d{1,2})[-\/.](\d{1,2})\b/g; while ((m = r.exec(text))) push(m.index, m[0].length, isoOk(+m[1], +m[2], +m[3]));
  r = /\b(\d{1,2})[-\/.](\d{1,2})[-\/.](20\d\d)\b/g; while ((m = r.exec(text))) push(m.index, m[0].length, isoOk(+m[3], +m[1], +m[2]) || isoOk(+m[3], +m[2], +m[1]));
  r = new RegExp(`\\b${MN}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d\\d)\\b`, "gi"); while ((m = r.exec(text))) push(m.index, m[0].length, isoOk(+m[3], MON3[m[1].toLowerCase().slice(0, m[1].toLowerCase().startsWith("sept") ? 4 : 3)] || MON3[m[1].toLowerCase().slice(0, 3)], +m[2]));
  r = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[-\\s]${MN}[-,\\s]+(20\\d\\d)\\b`, "gi"); while ((m = r.exec(text))) push(m.index, m[0].length, isoOk(+m[3], MON3[m[2].toLowerCase().slice(0, 3)], +m[1]));
  return out.sort((a, b) => a.i - b.i);
}
const LOC_LABELS = [["expires", /(expir\w*|valid\s+(?:until|to|thru|through)|good\s+(?:until|to|thru)|re-?locate\s+(?:by|before|date)|void\s+after)/i], ["marked", /(complet\w*|marked|located|locate(?:d)?\s+(?:on|date)|date\s+(?:of\s+)?locat\w*|work\s+date|field\s+date|cleared?|date\s+marked)/i], ["requested", /(request\w*|received|submitted|ticket\s+date|call\s+date|notif\w*|issued|created)/i]];
function parseLocate(text, locateDays) {
  const t = String(text || "").replace(/\s+/g, " "), res = { ticket: "", utilities: [], marked: null, expires: null, requested: null, days: null, dates: [], text: t.length };
  const tk = t.match(/(?:ticket|request|locate|one\s*call|ref(?:erence)?)\s*(?:#|no\.?|number|num\.?|id)?\s*[:#]?\s*([A-Z]{0,4}\d[\dA-Z-]{5,19})\b/i); if (tk) res.ticket = tk[1].toUpperCase();
  LOC_UTIL.forEach(([k, re]) => { if (re.test(t)) res.utilities.push(k); });
  const vd = t.match(/valid\s+(?:for\s+)?(\d{2,3})\s+(?:calendar\s+)?days/i); if (vd) res.days = +vd[1];
  const ds = locDates(t);
  ds.forEach((d) => { const before = t.slice(Math.max(0, d.i - 50), d.i), hit = LOC_LABELS.map(([k, re]) => { const all = [...before.matchAll(new RegExp(re.source, "gi"))]; return all.length ? [k, all[all.length - 1].index] : null; }).filter(Boolean).sort((a, b) => b[1] - a[1])[0];
    res.dates.push({ iso: d.iso, kind: hit ? hit[0] : "" }); if (hit && !res[hit[0]]) res[hit[0]] = d.iso; });
  if (!res.marked) { const un = res.dates.filter((d) => !d.kind).map((d) => d.iso).sort(); if (un.length) res.marked = un[un.length - 1]; }
  if (!res.expires && res.marked) { res.expires = addDays(res.marked, res.days || locateDays || 60); res.expiresFrom = res.days ? "ticket" : "rule"; } else if (res.expires) res.expiresFrom = "ticket";
  return res;
}
// Stored in Firestore: a small record per PDF (wfLocateDocs) and the file itself in pieces (wfLocateFiles). Admins only.
const LDOC_MAX = 5 * 1024 * 1024, LCHUNK = 700000;
const jobLocDocs = (j) => (L.ldocs || []).filter((d) => d.jobId === j.id).sort((a, b) => String(a.marked || "").localeCompare(String(b.marked || "")) || (a.createdAt || 0) - (b.createdAt || 0));
const b64of = (buf) => { const u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const utilNames = (ks) => (ks || []).map((k) => (UTIL_ALL.find((u) => u[0] === k) || [k, k])[1]).join(", ") || "—";
const ldErr = (e) => (String(e && e.code || e).includes("permission") ? "Firebase refused it: publish the latest rules file (stockroom-rules v108), then try again." : e.message || String(e));
// The job's locate, rebuilt from its sheets: marked when the last utility marked, valid until the first one runs out.
function locFromDocs(j, docs, removed) {
  const cur = Object.assign({ utilities: {} }, wfJob(j).locate || {}); if (!docs.length) return cur;
  const mk = docs.map((d) => d.marked).filter(Boolean).sort(), ex = docs.map((d) => d.expires).filter(Boolean).sort(), rq = docs.map((d) => d.requested).filter(Boolean).sort();
  const util = utilMap(cur.utilities); if (removed) docUtils(removed).forEach((k) => { if (!clrOf(cur, k)) util[k] = false; }); docs.forEach((d) => docUtils(d).forEach((k) => { if (d.marked) util[k] = true; }));
  return { ticket: cur.ticket || (docs.find((d) => d.ticket) || {}).ticket || "", requested: cur.requested || rq[0] || null, marked: mk.length ? mk[mk.length - 1] : cur.marked || null, expires: ex.length ? ex[0] : cur.expires || null, utilities: util, cleared: Object.assign({}, cur.cleared || {}), fromDocs: true };
}
// Save the job's locate and carry its last valid moment onto the digging stages, in one write.
function locBatch(b, j, loc) {
  const fb = C.fb, until = locUntilMs(loc); loc = Object.assign({}, loc, { cleared: clrAll(loc) });
  b.set(fb.doc(C.db, "wfJobs", j.id), stamp2({ jobNumber: String(j.jobNumber), locate: loc }, !L.jobs.has(j.id)), { merge: true });
  jobStagesL(j.jobNumber).filter((s) => s.needsLocate && s.status !== "done").forEach((s) => b.update(fb.doc(C.db, "wfStages", s.id), stamp2({ locateUntilMs: until })));
}
// v160: one slot per utility (Gas, Hydro, Bell, Water, Sewer). A PDF goes into a slot, so the utility on it is always right when it goes to an assignment.
const slotDoc = (j, k) => { const ds = jobLocDocs(j).filter((d) => docUtils(d).includes(k)); return ds[ds.length - 1] || null; };
function locUploadSheet(j) {
  const days = (L.settings && L.settings.locateDays) || 60, staged = {}, box = h("div", { class: "nf-slots" }), t = today(), cur = wfJob(j).locate || {}, jt = cur.ticket || "";
  const saveBtn = h("button", { class: "primary", type: "button", disabled: true }, "Save");
  const upd = () => { saveBtn.disabled = !Object.keys(staged).length; fill(box, ...UTIL.map(([k, l]) => slotRow(k, l))); };
  async function pick(k, f) {
    if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") return C.toast(`${f.name} isn't a PDF.`);
    if (f.size > LDOC_MAX) return C.toast(`${f.name} is over 5 MB. Save a smaller copy and try again.`, 6000);
    staged[k] = { reading: true, f }; upd();
    const buf = await f.arrayBuffer(); let text = "";
    try { text = C.pdfText ? await C.pdfText(buf.slice(0)) : ""; } catch (e) { text = ""; }
    if (!staged[k] || staged[k].f !== f) return;
    const p = parseLocate(text, days), found = text.replace(/\s/g, "").length > 30;
    const tk = h("input", { type: "text", value: p.ticket || jt, placeholder: "Ticket number", maxlength: "60" }), mk = h("input", { type: "date", value: p.marked || "" }), ex = h("input", { type: "date", value: p.expires || "" }), rq = h("input", { type: "date", value: p.requested || "" });
    const why = el("small", "nf-muted"), r = { f, buf, p, tk, mk, ex, rq, why, auto: p.expiresFrom !== "ticket", found };
    const setWhy = () => fill(why, !ex.value ? "No expiry yet: enter the marked date." : r.auto ? `${days} days from marking (no expiry date found on the sheet)` : "From the sheet");
    mk.addEventListener("input", () => { if (r.auto && mk.value) ex.value = addDays(mk.value, p.days || days); setWhy(); }); ex.addEventListener("input", () => { r.auto = false; setWhy(); }); setWhy();
    const pu = p.utilities.filter((x) => UTIL.some((u) => u[0] === x)), other = pu.length && !pu.includes(k) ? utilNames(pu) : "";
    r.info = !found ? callout("warn", "alert", el("p", null, "This PDF has no text in it (a scan or a picture), so nothing could be read. Enter the dates from the sheet."))
      : other ? callout("warn", "alert", el("p", null, `This sheet mentions ${other}, not ${utilNames([k])}. Check it's in the right slot.`))
      : callout(p.marked ? "info" : "warn", p.marked ? "check" : "alert", el("p", null, p.marked ? `Read from the PDF: ${[p.ticket ? "ticket " + p.ticket : "", "marked " + fmtD(p.marked), p.expires && p.expiresFrom === "ticket" ? "expires " + fmtD(p.expires) : ""].filter(Boolean).join(" · ")}. Check it before saving.` : "No locate date found in this PDF. Enter the dates from the sheet."));
    staged[k] = r; upd();
  }
  // v164: "Cleared" instead of a sheet: the date it was cleared (and the ticket, when the job has none yet).
  const clearIt = (k) => { const dt = h("input", { type: "date", value: t }), tk = jt || jobLocDocs(j).some((d) => d.ticket) ? null : h("input", { type: "text", placeholder: "Ticket number", maxlength: "60" });
    staged[k] = { cleared: true, dt, tk }; upd(); };
  const unclear = (k) => { staged[k] = { uncleared: true }; upd(); };
  function slotRow(k, l) {
    const d = slotDoc(j, k), r = staged[k], inp = h("input", { type: "file", accept: "application/pdf,.pdf" }), cl = clrOf(cur, k);
    if (r && (r.cleared || r.uncleared)) return clearRow(k, l, d, r, inp);
    inp.addEventListener("change", () => { const f = inp.files[0]; inp.value = ""; if (f) pick(k, f); });
    const bad = d && d.expires && d.expires < t, soon = d && d.expires && !bad && daysBetween(t, d.expires) <= 10, others = d ? docUtils(d).filter((x) => x !== k) : [];
    if (!r && cl) return clearRow(k, l, d, null, inp, cl);
    const state = r ? el("span", "nf-chip util ok", "New sheet") : !d ? el("span", "nf-chip util pend", "Empty") : el("span", "nf-chip util " + (bad ? "bad" : soon ? "pend" : "ok"), bad ? "Ran out " + fmtD(d.expires) : d.expires ? "Until " + fmtD(d.expires) : "On file");
    return h("div", { class: "nf-slot" + (r ? " new" : d ? (bad ? " bad" : " full") : " empty"), "data-slot": k },
      h("div", { class: "nf-slot-h" }, el("b", null, l), state, h("span", { class: "nf-slot-acts" }, !r ? h("button", { class: "nf-slot-pick nf-slot-clr", type: "button", onclick: () => clearIt(k) }, "Mark cleared") : null, h("label", { class: "nf-slot-pick" }, ico("file"), r ? "Pick another" : d ? "Replace" : "Upload PDF", inp))),
      r ? (r.reading ? el("small", "nf-muted", `Reading ${r.f.name}…`) : h("div", { class: "nf-slot-b" }, h("div", { class: "nf-ldoc-h" }, el("b", null, r.f.name), el("small", "nf-muted", `${Math.round(r.f.size / 1024)} KB`),
          h("button", { class: "nf-link", type: "button", onclick: () => { delete staged[k]; upd(); } }, "Remove")), r.info,
        d ? el("small", "nf-muted", `Replaces ${d.name}${others.length ? ` in this slot only (it stays in ${utilNames(others)})` : ""}.`) : null,
        h("div", { class: "fields" }, h("label", { class: "full" }, "Ticket number", r.tk), h("label", {}, "Requested", r.rq), h("label", {}, "Marked (located)", r.mk), h("label", { class: "full" }, "Valid until (relocate by)", r.ex, r.why))))
      : d ? h("div", { class: "nf-slot-b" }, h("button", { class: "nf-link nf-cell", type: "button", onclick: () => openLocDoc(d) }, h("span", {}, el("b", null, d.name),
          el("small", null, [d.ticket ? "Ticket " + d.ticket : "", d.marked ? "marked " + fmtD(d.marked) : "", others.length ? "also in " + utilNames(others) : ""].filter(Boolean).join(" · ")))))
      : null);
  }
  function clearRow(k, l, d, r, inp, cl) {
    inp.addEventListener("change", () => { const f = inp.files[0]; inp.value = ""; if (f) pick(k, f); });
    const undo = r && r.uncleared, pick2 = h("label", { class: "nf-slot-pick" }, ico("file"), d ? "Replace" : "Upload PDF", inp);
    return h("div", { class: "nf-slot " + (undo ? "empty" : r ? "new" : "full"), "data-slot": k },
      h("div", { class: "nf-slot-h" }, el("b", null, l), el("span", "nf-chip util " + (undo ? "pend" : "ok"), undo ? "Not cleared" : cl ? "Cleared " + fmtD(cl) : "Cleared"), h("span", { class: "nf-slot-acts" }, pick2)),
      r && r.cleared ? h("div", { class: "nf-slot-b" }, el("small", "nf-muted", "No sheet needed: this utility counts as marked." + (d ? ` ${d.name} stays on the job.` : "")),
          h("div", { class: "fields" }, h("label", { class: r.tk ? "" : "full" }, "Cleared on", r.dt), r.tk ? h("label", {}, "Ticket number", r.tk) : null),
          h("button", { class: "nf-link", type: "button", onclick: () => { delete staged[k]; upd(); } }, "Cancel"))
      : undo ? h("div", { class: "nf-slot-b" }, el("small", "nf-muted", d ? `Back to the sheet: ${d.name}.` : "This utility will need a sheet or to be cleared again."), h("button", { class: "nf-link", type: "button", onclick: () => { delete staged[k]; upd(); } }, "Keep it cleared"))
      : h("div", { class: "nf-slot-b" }, el("small", "nf-muted", "Cleared: no sheet needed." + (d ? ` (${d.name} is also on file.)` : "")), h("button", { class: "nf-link", type: "button", onclick: () => unclear(k) }, "Not cleared after all")));
  }
  saveBtn.onclick = async () => {
    const all = UTIL.map((u) => u[0]).filter((k) => staged[k]); if (!all.length) return;
    const ks = all.filter((k) => !staged[k].cleared && !staged[k].uncleared), cks = all.filter((k) => staged[k].cleared), uks = all.filter((k) => staged[k].uncleared);
    if (ks.some((k) => staged[k].reading)) return C.toast("Still reading a PDF. Try again in a moment.");
    if (ks.some((k) => !staged[k].mk.value || !staged[k].ex.value)) return C.toast("Each new sheet needs its marked date and valid-until date.");
    if (cks.some((k) => !staged[k].dt.value)) return C.toast("Enter the date it was cleared.");
    const ctk = (cks.map((k) => staged[k].tk && staged[k].tk.value.trim()).find(Boolean) || "").slice(0, 60);
    if (cks.length && !jt && !ctk && !ks.some((k) => staged[k].tk.value.trim())) return C.toast("Enter the locate ticket number, so the locate counts.");
    saveBtn.disabled = true; const fb = C.fb, made = [], gone = new Set(), changed = new Map();
    try {
      for (const k of ks) {
        const r = staged[k], data = b64of(r.buf), n = Math.ceil(data.length / LCHUNK), ref = fb.doc(fb.collection(C.db, "wfLocateDocs")), b = fb.writeBatch(C.db);
        const meta = stamp2({ jobId: j.id, jobNumber: String(j.jobNumber), name: r.f.name.slice(0, 200), size: r.f.size, chunks: n, ticket: r.tk.value.trim().slice(0, 60), slots: [k], utilities: [k], marked: r.mk.value, expires: r.ex.value, requested: r.rq.value || null, expiresFrom: r.auto ? "rule" : "ticket", textFound: r.found }, true);
        for (let i = 0; i < n; i++) b.set(fb.doc(C.db, "wfLocateFiles", `${ref.id}_${i}`), { docId: ref.id, i, data: data.slice(i * LCHUNK, (i + 1) * LCHUNK) });
        b.set(ref, meta); await b.commit(); made.push(Object.assign({ id: ref.id }, meta)); delete staged[k];
      }
      // What was in those slots before comes out: deleted, or (a sheet that was in other slots too) taken out of these ones.
      const b = fb.writeBatch(C.db);
      jobLocDocs(j).filter((d) => !made.some((m) => m.id === d.id)).forEach((d) => {
        const left = docUtils(d).filter((x) => !ks.includes(x)); if (left.length === docUtils(d).length) return;
        if (!left.length) { gone.add(d.id); b.delete(fb.doc(C.db, "wfLocateDocs", d.id)); for (let i = 0; i < d.chunks; i++) b.delete(fb.doc(C.db, "wfLocateFiles", `${d.id}_${i}`)); }
        else { const u = stamp2({ slots: left, utilities: left }); changed.set(d.id, u); b.update(fb.doc(C.db, "wfLocateDocs", d.id), u); }
      });
      const docsNow = jobLocDocs(j).filter((d) => !gone.has(d.id) && !made.some((m) => m.id === d.id)).map((d) => changed.has(d.id) ? Object.assign({}, d, changed.get(d.id)) : d).concat(made);
      const loc = JSON.parse(JSON.stringify(locFromDocs(j, docsNow))); loc.utilities = utilMap(loc.utilities); loc.cleared = Object.assign({}, loc.cleared || {});
      ks.forEach((k) => { delete loc.cleared[k]; });   // a sheet put in the slot takes over from "cleared"
      cks.forEach((k) => { loc.cleared[k] = staged[k].dt.value; loc.utilities[k] = true; if (!loc.marked || loc.marked < staged[k].dt.value) loc.marked = staged[k].dt.value; });
      uks.forEach((k) => { delete loc.cleared[k]; loc.utilities[k] = docsNow.some((d) => d.marked && docUtils(d).includes(k)); });
      if (!loc.ticket && ctk) loc.ticket = ctk;
      if (cks.length || uks.length) { loc.requested = loc.requested || null; loc.expires = loc.expires || null; }
      locBatch(b, j, loc); await b.commit();
      C.closeSheet(); C.toast([made.length ? `${made.length} locate sheet${made.length === 1 ? "" : "s"} saved` : "", cks.length ? `${utilNames(cks)} cleared` : "", uks.length ? `${utilNames(uks)} no longer cleared` : ""].filter(Boolean).join(" · "));
    } catch (e) { saveBtn.disabled = false; upd(); C.toast(ldErr(e), 7000); }
  };
  upd();
  C.openSheet([h("h2", { text: "Locate sheets · Job " + j.jobNumber }), el("p", "note", "One slot per utility. Put each PDF from Ontario One Call or the locator in its slot; the app reads the ticket and dates, check them, then save. If a utility was cleared (in the Jobber note, say), tap Mark cleared instead: no sheet needed. The job's relocate date is the first sheet to run out, and assignments get each sheet under its utility."),
    box, h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Close"), saveBtn)]);
}
async function openLocDoc(d) {
  try { const fb = C.fb, parts = await Promise.all(Array.from({ length: d.chunks }, (_, i) => fb.getDoc(fb.doc(C.db, "wfLocateFiles", `${d.id}_${i}`))));
    if (parts.some((p) => !p.exists())) return C.toast("Part of this file is missing.");
    const bin = atob(parts.map((p) => p.data().data).join("")), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([u], { type: "application/pdf" })); if (C.openPdf) C.openPdf(url, d.name); else window.open(url, "_blank");
  } catch (e) { C.toast(ldErr(e), 6000); }
}
function locDocEditSheet(j, d) {
  const tk = h("input", { type: "text", value: d.ticket || "", maxlength: "60" }), rq = h("input", { type: "date", value: d.requested || "" }), mk = h("input", { type: "date", value: d.marked || "" }), ex = h("input", { type: "date", value: d.expires || "" });
  const ub = UTIL.map(([k, l]) => ({ k, b: h("input", { type: "checkbox", checked: docUtils(d).includes(k) }), l }));
  C.openSheet([h("h2", { text: d.name }), h("div", { class: "fields" }, h("label", { class: "full" }, "Ticket number", tk), h("label", {}, "Requested", rq), h("label", {}, "Marked (located)", mk), h("label", { class: "full" }, "Valid until (relocate by)", ex)),
    el("div", "section-title", "Slots this sheet is in"), h("div", { class: "nf-inline" }, ...ub.map((x) => h("label", { class: "check" }, x.b, " " + x.l))),
    el("p", "note", "Usually one. Tick more only when one sheet covers several utilities (the City's water and sewer, say)."),
    h("div", { class: "actions" }, h("button", { class: "danger", type: "button", onclick: async () => { if (!(await uiConfirm(`Delete ${d.name} from this job?`))) return; const fb = C.fb, b = fb.writeBatch(C.db);
        b.delete(fb.doc(C.db, "wfLocateDocs", d.id)); for (let i = 0; i < d.chunks; i++) b.delete(fb.doc(C.db, "wfLocateFiles", `${d.id}_${i}`));
        const rest = jobLocDocs(j).filter((x) => x.id !== d.id); if (rest.length) locBatch(b, j, locFromDocs(j, rest, d));
        try { await b.commit(); C.closeSheet(); C.toast(rest.length ? "Deleted" : "Deleted. The locate on the job is unchanged; edit it if it no longer applies."); } catch (e) { C.toast(ldErr(e), 6000); } } }, "Delete"),
      h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => {
        if (!mk.value || !ex.value) return C.toast("Enter the marked and valid-until dates."); ev.currentTarget.disabled = true; const fb = C.fb, b = fb.writeBatch(C.db);
        const upd = stamp2({ ticket: tk.value.trim().slice(0, 60), requested: rq.value || null, marked: mk.value, expires: ex.value, utilities: ub.filter((x) => x.b.checked).map((x) => x.k).concat(docUtils(d).filter((k) => UTIL_OFF.includes(k))) }); upd.slots = upd.utilities;
        if (!upd.slots.length) { ev.currentTarget.disabled = false; return C.toast("Tick the slot this sheet is in."); }
        b.update(fb.doc(C.db, "wfLocateDocs", d.id), upd); locBatch(b, j, locFromDocs(j, jobLocDocs(j).map((x) => x.id === d.id ? Object.assign({}, x, upd) : x), { slots: docUtils(d).filter((k) => !upd.slots.includes(k)) }));
        try { await b.commit(); C.closeSheet(); } catch (e) { ev.currentTarget.disabled = false; C.toast(ldErr(e), 6000); } } }, "Save"))]);
}
// Relocate-by line and the sheets table, for the job's Locates & permits panel.
function locDocsBlock(j) {
  if (L.ldErr) return callout("warn", "lock", el("p", null, L.ldErr)); if (!L.ldOk) return null;
  const ds = jobLocDocs(j), t = today(); if (!ds.length) return null;
  const first = ds.map((d) => d.expires).filter(Boolean).sort()[0], left = first ? daysBetween(t, first) : null, ask = first ? (() => { let k = addDays(first, -7); while ([0, 6].includes(new Date(k + "T12:00:00").getDay())) k = addDays(k, -1); return k; })() : null;
  return h("div", {}, first ? callout(left < 0 ? "danger" : left <= 10 ? "warn" : "info", "calendar", el("b", null, left < 0 ? `Locate ran out ${fmtD(first)}: relocate before digging` : `Relocate by ${fmtD(first)} (${left === 0 ? "today" : left === 1 ? "tomorrow" : `${left} days`})`),
      el("p", null, left < 0 ? "Request a new locate from Ontario One Call, then upload the new sheets." : `If any digging is still to do after that, ask Ontario One Call for a relocate by ${fmtD(ask)} (it can take 5 working days).`)) : null,
    el("div", "nf-label nf-gap", "Locate sheets"),
    table([{ l: "Sheet" }, { l: "Utilities", cls: "hide-sm" }, { l: "Marked" }, { l: "Valid until" }, { l: "", cls: "chev" }],
      ds.map((d) => ({ cells: [h("button", { class: "nf-link nf-cell", type: "button", onclick: () => openLocDoc(d) }, h("span", {}, el("b", null, d.name), el("small", null, [d.ticket ? "Ticket " + d.ticket : "", d.expiresFrom === "rule" ? "expiry by the 60-day rule" : ""].filter(Boolean).join(" · ")))),
        utilNames(docUtils(d)), d.marked ? fmtD(d.marked) : "—", h("span", { class: d.expires && d.expires < t ? "nf-danger-t" : d.expires && daysBetween(t, d.expires) <= 10 ? "nf-warn-t" : "" }, d.expires ? fmtD(d.expires) : "—"), btn("Edit", () => locDocEditSheet(j, d), "ghost")] })),
      "minmax(0,1.6fr) minmax(0,1fr) 100px 110px 70px"));
}

// ===== Project files (v102): files kept on a client, each one for a job (project) or for the client in general. Admins only.
// Stored like the locate sheets: a record per file (wfFiles) and the file in pieces (wfFileParts).
const FILE_MAX = 5 * 1024 * 1024;
const fErr = (e) => quota(e) ? QUOTA_MSG : (String(e && e.code || e).includes("permission") ? "Firebase refused it: publish the latest rules file (stockroom-rules v82), then try again." : e.message || String(e));
const fKind = (f) => /^image\//.test(f.type) ? "photo" : f.type === "application/pdf" || /\.pdf$/i.test(f.name) ? "pdf" : /sheet|excel|csv/i.test(f.type + f.name) ? "sheet" : /word|document|rtf|\.docx?$/i.test(f.type + f.name) ? "doc" : "file";
const FKIND = { photo: ["camera", "Photo"], pdf: ["file", "PDF"], sheet: ["list", "Spreadsheet"], doc: ["file", "Document"], file: ["file", "File"] };
const fSize = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
const filesOf = (pred) => (L.files || []).filter(pred).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
const dataUrlBytes = (u) => { const bin = atob(u.split(",")[1]), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return a.buffer; };
async function fileBytes(f) {
  if (fKind(f) === "photo" && f.size > 600 * 1024 && C.shrinkImage && !/gif|svg/i.test(f.type)) { try { const u = await C.shrinkImage(f, 2400); return { buf: dataUrlBytes(u), type: "image/jpeg", name: f.name.replace(/\.(heic|heif|png|webp|jpe?g)$/i, "") + ".jpg" }; } catch (e) { /* keep the original */ } }
  return { buf: await f.arrayBuffer(), type: f.type || "application/octet-stream", name: f.name };
}
async function fileBlob(d) {
  const fb = C.fb, parts = await Promise.all(Array.from({ length: d.chunks }, (_, i) => fb.getDoc(fb.doc(C.db, "wfFileParts", `${d.id}_${i}`))));
  if (parts.some((p) => !p.exists())) throw new Error("Part of this file is missing.");
  const bin = atob(parts.map((p) => p.data().data).join("")), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Blob([u], { type: d.type || "application/octet-stream" });
}
async function openFile(d) {
  try { const url = URL.createObjectURL(await fileBlob(d)), k = d.kind || "file";
    if (k === "pdf" && C.openPdf) return C.openPdf(url, d.name);
    if (k === "photo") return C.openSheet([h("h2", { text: d.name }), h("img", { class: "nf-fview", src: url, alt: d.name }), d.note ? el("p", "note", d.note) : null,
      h("div", { class: "actions" }, h("a", { class: "nf-btn secondary", href: url, download: d.name }, "Download"), h("button", { class: "primary", type: "button", onclick: C.closeSheet }, "Close"))]);
    const a = h("a", { href: url, download: d.name }); document.body.append(a); a.click(); a.remove();
  } catch (e) { C.toast(fErr(e), 6000); }
}
const projOpts = (c, sel) => { const X = lix(), js = (c ? c.jobNumbers || [] : []).map((n) => X.job.get(String(n))).filter(Boolean).concat(sel && jbById(sel) && !(c && (c.jobNumbers || []).map(String).includes(String(jbById(sel).jobNumber))) ? [jbById(sel)] : []).sort((a, b) => String(b.jobNumber).localeCompare(String(a.jobNumber), undefined, { numeric: true }));
  return h("select", {}, h("option", { value: "" }, "General (the whole client)"), ...js.map((j) => h("option", { value: j.id, selected: j.id === sel }, `Job ${j.jobNumber}${j.title ? " · " + j.title : ""}`))); };
function fileUploadSheet(c, j) {
  const inp = h("input", { type: "file", multiple: true }), list = h("div", { class: "nf-ldocs-new" }), picked = [], proj = projOpts(c, j && j.id), note = h("input", { type: "text", maxlength: "300", placeholder: "Optional, e.g. signed contract, before photos" });
  const save = h("button", { class: "primary", type: "button", disabled: true }, "Save");
  inp.addEventListener("change", () => { [...inp.files].forEach((f) => { if (f.size > FILE_MAX * 4) return C.toast(`${f.name} is too big.`, 5000);
    const r = { f }, row = h("div", { class: "nf-frow" }, ico(FKIND[fKind(f)][0]), h("span", {}, el("b", null, f.name), el("small", null, `${FKIND[fKind(f)][1]} · ${fSize(f.size)}${fKind(f) === "photo" && f.size > 600 * 1024 ? " · will be made smaller" : f.size > FILE_MAX ? " · over 5 MB, can't be saved" : ""}`)),
      h("button", { class: "nf-link", type: "button", onclick: () => { picked.splice(picked.indexOf(r), 1); row.remove(); save.disabled = !picked.length; } }, "Remove"));
    picked.push(r); list.append(row); }); inp.value = ""; save.disabled = !picked.length; });
  save.onclick = async () => {
    save.disabled = true; const fb = C.fb, jb = proj.value ? jbById(proj.value) : null; let n = 0;
    try {
      for (const r of picked) { fill(save, `Saving ${n + 1} of ${picked.length}…`);
        const x = await fileBytes(r.f); if (x.buf.byteLength > FILE_MAX) { C.toast(`${r.f.name} is over 5 MB, skipped.`, 6000); continue; }
        const data = b64of(x.buf), k = Math.ceil(data.length / LCHUNK), ref = fb.doc(fb.collection(C.db, "wfFiles")), b = fb.writeBatch(C.db);
        for (let i = 0; i < k; i++) b.set(fb.doc(C.db, "wfFileParts", `${ref.id}_${i}`), { fileId: ref.id, i, data: data.slice(i * LCHUNK, (i + 1) * LCHUNK) });
        b.set(ref, stamp2({ clientId: c ? c.id : "", jobId: jb ? jb.id : "", jobNumber: jb ? String(jb.jobNumber) : "", name: x.name.slice(0, 200), type: x.type.slice(0, 100), kind: fKind({ type: x.type, name: x.name }), size: x.buf.byteLength, chunks: k, note: note.value.trim().slice(0, 300) }, true));
        await b.commit(); n++; }
      C.closeSheet(); C.toast(`${n} file${n === 1 ? "" : "s"} saved`);
    } catch (e) { save.disabled = false; fill(save, "Save"); C.toast(fErr(e), 7000); }
  };
  C.openSheet([h("h2", { text: `Add files · ${c ? c.name : "Job " + j.jobNumber}` }),
    h("label", { class: "nf-drop" }, ico("file"), el("b", null, "Choose files"), el("small", null, "Photos, PDFs, documents · up to 5 MB each (photos are made smaller)"), inp), list,
    h("div", { class: "fields" }, h("label", { class: "full" }, "Which project", proj), h("label", { class: "full" }, "Note", note)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), save)]);
}
function fileEditSheet(c, d) {
  const name = h("input", { type: "text", value: d.name, maxlength: "200" }), proj = projOpts(c, d.jobId), note = h("input", { type: "text", value: d.note || "", maxlength: "300" });
  C.openSheet([h("h2", { text: "File" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Name", name), h("label", { class: "full" }, "Which project", proj), h("label", { class: "full" }, "Note", note)),
    el("p", "note", `${FKIND[d.kind || "file"][1]} · ${fSize(d.size)} · added ${fmtW(d.createdAt)} by ${d.createdBy || "?"}`),
    h("div", { class: "actions" }, h("button", { class: "secondary tcx-del", type: "button", onclick: async () => { if (!(await uiConfirm(`Delete ${d.name}? This can't be undone.`))) return; const fb = C.fb, b = fb.writeBatch(C.db);
        b.delete(fb.doc(C.db, "wfFiles", d.id)); for (let i = 0; i < d.chunks; i++) b.delete(fb.doc(C.db, "wfFileParts", `${d.id}_${i}`)); try { await b.commit(); C.closeSheet(); C.toast("Deleted"); } catch (e) { C.toast(fErr(e), 6000); } } }, "Delete"),
      h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: async (ev) => { if (!name.value.trim()) return C.toast("Give it a name.");
        const jb = proj.value ? jbById(proj.value) : null; ev.currentTarget.disabled = true;
        try { await C.fb.updateDoc(C.fb.doc(C.db, "wfFiles", d.id), stamp2({ name: name.value.trim().slice(0, 200), jobId: jb ? jb.id : "", jobNumber: jb ? String(jb.jobNumber) : "", note: note.value.trim().slice(0, 300) })); C.closeSheet(); } catch (e) { ev.currentTarget.disabled = false; C.toast(fErr(e), 6000); } } }, "Save"))]);
}
const fileRow = (c, d, showJob) => ({ go: () => openFile(d), cells: [cellMain(d.name, [showJob ? (d.jobNumber ? "Job " + d.jobNumber : "General") : "", d.note || ""].filter(Boolean).join(" · "), ico(FKIND[d.kind || "file"][0], "nf-ftile k-" + (d.kind || "file"))),
  el("span", "nf-muted", `${fmtD(dayKey(d.createdAt))} · ${fSize(d.size)}`), h("span", { onclick: (e) => e.stopPropagation() }, btn("Edit", () => fileEditSheet(c, d), "ghost"))] });
function filesPanel(c, j) {
  if (L.fErr) return panel("Files", { icon: "file" }, callout("warn", "lock", el("p", null, L.fErr)));
  const list = !L.fOk ? null : j ? filesOf((d) => d.jobId === j.id) : filesOf((d) => d.clientId === c.id);
  const groups = !list || j ? null : [["", "General"]].concat([...new Set(list.filter((d) => d.jobId).map((d) => d.jobNumber))].sort((a, b) => String(b).localeCompare(String(a), undefined, { numeric: true })).map((n) => [n, "Job " + n]));
  return panel("Files", { icon: "file", sub: j ? "Files for this project, kept on the client" : "Contracts, photos, drawings and anything else, by project", action: btn("Add files", () => fileUploadSheet(c, j), "secondary", { icon: "plus" }) },
    !L.fOk ? el("p", "nf-muted", "Loading…") : !list.length ? empty("file", "No files yet", j ? "Add the contract, photos or drawings for this job." : "Add files and choose which project each one is for.") :
      j ? table([{ l: "" }, { l: "", cls: "hide-sm" }, { l: "" }], list.map((d) => fileRow(c, d, false)), "minmax(0,1fr) auto 70px", { cls: "bare" })
        : h("div", { class: "nf-groups" }, ...groups.map(([n, l]) => { const fs = list.filter((d) => (d.jobNumber || "") === n); return fs.length ? h("div", { class: "nf-group" }, h("div", { class: "nf-group-h" }, ico(n ? "brief" : "user"), el("span", null, l), el("span", "nf-count", String(fs.length))),
          table([{ l: "" }, { l: "", cls: "hide-sm" }, { l: "" }], fs.map((d) => fileRow(c, d, false)), "minmax(0,1fr) auto 70px", { cls: "bare" })) : null; })));
}

// ===== Assignments (v104): send a stage's work to a subcontractor or to the booked crew's foreman.
// wfAssignments holds what they see; wfShares lets them open the chosen project files; wfAssignPhotos holds their photos.
const aErr = (e) => quota(e) ? QUOTA_MSG : (String(e && e.code || e).includes("permission") ? "Firebase refused it: publish the latest rules file (stockroom-rules v85), then try again." : e.message || String(e));
const ASG_ST = { assigned: ["info", "Sent"], started: ["accent", "Started"], done: ["warn", "Done · for review"], approved: ["ok", "Approved"], cancelled: ["neutral", "Cancelled"] };
const asgBadge = (a) => { const b = ASG_ST[a.status] || ["neutral", a.status]; return h("span", { class: "nf-badge " + b[0] }, el("i"), b[1]); };
const asgOf = (s) => (L.asg || []).filter((a) => a.stageId === s.id).sort((a, b) => (a.status === "cancelled") - (b.status === "cancelled") || (b.createdAt || 0) - (a.createdAt || 0));
const shareKey = (a) => a.kind === "crew" ? "crew_" + a.crewId : a.assigneeUid; // sub or one person (v153): their own uid
const APH = new Map();
// The stage's checklists go with the assignment: their ids (the rules check them) and a copy of each one, because subcontractors can't read the checklist library.
const asgCkIds = (s) => ((s.checklistIds || []).filter((id) => ((C.ckDefs ? C.ckDefs() : []) || []).some((c) => c.id === id)));
const asgCkCopies = (s) => asgCkIds(s).map((id) => { const c = JSON.parse(JSON.stringify(((C.ckDefs ? C.ckDefs() : []) || []).find((x) => x.id === id)));
  ["audience", "createdAt", "createdBy", "updatedAt", "updatedBy", "active"].forEach((k) => delete c[k]); return c; });
const asgCkStale = (s, a) => asgCkIds(s).join() !== (a.checklistIds || []).join();
function asgPhotos(a) {
  if (!APH.has(a.id)) { APH.set(a.id, { ok: false, list: [] }); const fb = C.fb;
    C.unsubs.push(fb.onSnapshot(fb.query(fb.collection(C.db, "wfAssignPhotos"), fb.where("assignmentId", "==", a.id)), (q) => { APH.set(a.id, { ok: true, list: q.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((x, y) => x.at - y.at) }); L.redraw && L.redraw(); },
      (e) => { APH.set(a.id, { ok: true, list: [], err: aErr(e) }); L.redraw && L.redraw(); })); }
  return APH.get(a.id);
}
// Keep each open assignment's "not ready yet" note and its checklists in step with the stages (v112, v114). Runs after the stages or assignments change.
let asgSyncT = null;
function asgSyncSoon() { clearTimeout(asgSyncT); asgSyncT = setTimeout(asgSync, 900); }
let asgSyncRun = false, asgSyncWarned = false; const asgSyncFail = new Map(); // id → the change Firebase refused (not retried until it changes)
async function asgSync() {
  if (!L || !L.aOk || !L.stOk || L.aErr || !C.fb) return;
  if (asgSyncRun) return asgSyncSoon(); asgSyncRun = true;
  const fb = C.fb, todo = [];
  const exOk = L.jOk && L.fOk && L.ldOk && L.sOk && !L.fErr && !L.ldErr;
  (L.asg || []).filter((a) => a.status === "assigned" || a.status === "started").forEach((a) => { const s = a.stageId ? L.stages.find((x) => x.id === a.stageId) : null; if (a.stageId && !s) return;
    const d = {};
    if (s) { const want = stBlocker(s) ? stLabelN(stBlocker(s)) : "";
      if ((a.blockedBy || "") !== want) d.blockedBy = want;
      // v114: an open assignment always carries the stage's current checklists (older ones were sent without them).
      if (C.ckLoaded && C.ckLoaded() && asgCkStale(s, a)) { d.checklistIds = asgCkIds(s); d.checklists = asgCkCopies(s); } }
    // v156: and the job's current locate, locate sheets and photos.
    const ex = exOk ? asgExtrasL(a, s) : null;
    if (ex && C.asgExtras && !C.asgExtrasSame(a, ex)) Object.assign(d, ex);
    if (Object.keys(d).length) todo.push([a, d]); });
  // v162: one write per assignment, so one that Firebase refuses doesn't stop all the others; and say so when it happens.
  let bad = 0, why = "";
  for (const [a, d] of todo.filter(([a, d]) => asgSyncFail.get(a.id) !== JSON.stringify(d)).slice(0, 150)) {
    const b = fb.writeBatch(C.db); if ("locateDocs" in d || "jobPhotos" in d) asgShares(b, Object.assign({}, a, d), a);
    b.update(fb.doc(C.db, "wfAssignments", a.id), d);
    try { await b.commit(); asgSyncFail.delete(a.id); } catch (e) { bad++; why = String(e && e.code || e); asgSyncFail.set(a.id, JSON.stringify(d)); console.warn("assignment sync", a.id, e); }
  }
  asgSyncRun = false;
  if (bad && !asgSyncWarned) { asgSyncWarned = true; C.toast(`${bad} assignment${bad === 1 ? "" : "s"} couldn't get the job's latest locate and photos${why.includes("permission") ? ": Firebase refused it. Publish the latest rules file (stockroom-rules v108)." : ". Try again in a moment."}`, 9000); }
}
// Write the shares an assignment needs, and remove the ones no other live assignment for the same person/crew still uses.
// v156: the job's photos and locate sheets are shared the same way as the chosen files.
const shIds = (a) => [...new Set([...(a.files || []), ...(a.jobPhotos || []), ...(a.locateDocs || [])].map((f) => f.id).filter(Boolean))];
function asgShares(b, a, oldA) {
  const fb = C.fb, live = (L.asg || []).filter((x) => x.id !== a.id && x.status !== "cancelled"), keep = (key, fid) => live.some((x) => shareKey(x) === key && shIds(x).includes(fid)), now = shIds(a);
  if (oldA) shIds(oldA).forEach((id) => { const key = shareKey(oldA); if ((a.status === "cancelled" || shareKey(a) !== key || !now.includes(id)) && !keep(key, id)) b.delete(fb.doc(C.db, "wfShares", `${key}_${id}`)); });
  if (a.status !== "cancelled") now.forEach((id) => b.set(fb.doc(C.db, "wfShares", `${shareKey(a)}_${id}`), { fileId: id, key: shareKey(a), assignmentId: a.id }));
}
// v156: the job's locate, locate sheets and photos go with every assignment on it, kept up to date (app.js builds the copy).
const jnKey = (x) => String(x == null ? "" : x).trim().toLowerCase();
// v162: the job number typed on an assignment, matched loosely; where a number is in the job list more than once, the one with the locate wins.
const asgJobOf = (a) => { const k = jnKey(a.jobNumber), byId = jbById(a.jobId); if (byId || !k) return byId || null;
  const js = liveJobs().filter((j) => jnKey(j.jobNumber) === k); return js.find((j) => (wfJob(j).locate || {}).ticket) || js.find((j) => L.jobs.has(j.id)) || js[0] || null; };
function asgExtrasL(a, s) {
  const j = asgJobOf(a); if (!j || !C.asgExtras) return null;
  return C.asgExtras({ loc: wfJob(j).locate, locateDays: (L.settings && L.settings.locateDays) || 60, ldocs: (L.ldocs || []).filter((d) => d.jobId === j.id || jnKey(d.jobNumber) === jnKey(j.jobNumber)),
    files: (L.files || []).filter((f) => f.jobId === j.id || (f.jobNumber && jnKey(f.jobNumber) === jnKey(j.jobNumber))),
    digs: s ? !!s.needsLocate : jobStagesL(j.jobNumber).some((x) => x.needsLocate && x.status !== "done") });
}
function asgSheet(s, old) {
  const j = jbById(s.jobId) || {}, subs = (C.subUsers ? C.subUsers() : []) || [];
  const crew0 = old ? old.crewId : s.crewId || "", kind = { v: old ? old.kind : subs.length ? "sub" : "crew" };
  const subSel = h("select", {}, h("option", { value: "" }, subs.length ? "Pick a subcontractor" : "No subcontractor accounts yet"), ...subs.map((u) => h("option", { value: u.id, selected: old && old.assigneeUid === u.id }, u.name || u.username || u.id)));
  const crewSel = h("select", {}, h("option", { value: "" }, "Pick a crew"), ...crewsL().filter((c) => c.active !== false).map((c) => h("option", { value: c.id, selected: c.id === crew0 }, c.name)));
  const who = h("div", { class: "nf-form" }), seg = h("div", { class: "nf-seg", role: "tablist" });
  const drawWho = () => { seg.replaceChildren(...[["sub", "Subcontractor"], ["crew", "Our crew (foreman)"]].map(([k, l]) => h("button", { type: "button", role: "tab", "aria-selected": String(kind.v === k), class: kind.v === k ? "on" : "", onclick: () => { kind.v = k; drawWho(); } }, l)));
    who.replaceChildren(kind.v === "sub" ? h("label", { class: "full" }, el("span", null, "Subcontractor"), subSel) : h("label", { class: "full" }, el("span", null, "Crew"), crewSel),
      kind.v === "crew" ? el("p", "nf-muted", "The crew's foreman sees it on their phone under Assignments.") : el("p", "nf-muted", "They see it when they sign in, under Assignments.")); };
  drawWho();
  const instr = h("textarea", { rows: "4", maxlength: "3000", placeholder: "What needs doing, anything they should know" }); instr.value = old ? old.instructions || "" : "";
  const phone = h("input", { type: "checkbox", checked: old ? !!old.phone : false });
  const files = filesOf((d) => d.jobId === s.jobId || (!d.jobId && j.id && (L.clients || []).some((c) => c.id === d.clientId && (c.jobNumbers || []).map(String).includes(String(s.jobNumber)))));
  const picked = new Set(old ? (old.files || []).map((f) => f.id) : []);
  const fl = files.length ? h("div", { class: "nf-asg-files" }, ...files.map((d) => { const cb = h("input", { type: "checkbox", checked: picked.has(d.id), onchange: () => cb.checked ? picked.add(d.id) : picked.delete(d.id) });
    return h("label", { class: "nf-asg-file" }, cb, ico(FKIND[d.kind || "file"][0]), h("span", {}, el("b", null, d.name), el("small", null, [d.jobNumber ? "Job " + d.jobNumber : "General", fSize(d.size)].join(" · ")))); })) : el("p", "nf-muted", "No files on this job yet. Add them under the job's Files.");
  const save = h("button", { class: "primary", type: "button" }, old ? "Save" : "Send");
  save.onclick = async () => {
    const isSub = kind.v === "sub", uid = isSub ? subSel.value : "", crewId = isSub ? "" : crewSel.value;
    if (isSub && !uid) return C.toast("Pick the subcontractor."); if (!isSub && !crewId) return C.toast("Pick the crew.");
    const u = subs.find((x) => x.id === uid), cr = crewsL().find((c) => c.id === crewId), fb = C.fb, ref = old ? fb.doc(C.db, "wfAssignments", old.id) : fb.doc(fb.collection(C.db, "wfAssignments"));
    const a = stamp2({ stageId: s.id, jobId: s.jobId || "", jobNumber: String(s.jobNumber || ""), kind: kind.v, assigneeUid: uid, crewId, assigneeName: isSub ? (u && (u.name || u.username)) || "Subcontractor" : (cr && cr.name) || "Crew",
      title: s.name || "Stage", jobTitle: j.title || s.title || "", clientName: s.clientName || j.customer || "", address: s.address || j.address || "", phone: phone.checked ? s.clientPhone || "" : "",
      date: s.date || "", days: Number(s.days) || 1, instructions: instr.value.trim().slice(0, 3000),
      files: files.filter((d) => picked.has(d.id)).map((d) => ({ id: d.id, name: d.name, kind: d.kind || "file", type: d.type || "", chunks: d.chunks, size: d.size })),
      checklistIds: asgCkIds(s), checklists: asgCkCopies(s), ...(asgExtrasL({ jobId: s.jobId, jobNumber: s.jobNumber }, s) || {}), blockedBy: stBlocker(s) ? stLabelN(stBlocker(s)) : "",
      status: old ? old.status : "assigned", startedAt: old ? old.startedAt || null : null, doneAt: old ? old.doneAt || null : null, doneNote: old ? old.doneNote || "" : "" }, !old);
    a.id = ref.id;
    const b = fb.writeBatch(C.db); asgShares(b, a, old); const data = Object.assign({}, a); delete data.id;
    if (old) { data.createdAt = old.createdAt || Date.now(); data.createdBy = old.createdBy || whoAmI(); }
    b.set(ref, data); save.disabled = true;
    try { await b.commit(); C.closeSheet(); C.toast(old ? "Assignment updated" : `Sent to ${a.assigneeName}`); } catch (e) { save.disabled = false; C.toast(aErr(e), 7000); }
  };
  C.openSheet([h("h2", { text: old ? "Edit assignment" : `Send "${s.name}" out` }), el("p", "note", `Job ${s.jobNumber}${s.address ? " · " + s.address : ""}${s.date ? " · " + fmtD(s.date) + (Number(s.days) > 1 ? ` for ${s.days} days` : "") : " · not booked yet"}`),
    seg, who, h("div", { class: "fields" }, h("label", { class: "full" }, "Instructions", instr),
      h("label", { class: "nf-check full" }, phone, el("span", null, s.clientPhone ? `Share the client's phone (${s.clientPhone})` : "Share the client's phone (none on this stage)"))),
    el("div", "section-title", "Files they can open"), fl,
    el("div", "section-title", "Checklists"), asgCkIds(s).length ? el("p", "nf-muted", `Goes with it: ${asgCkIds(s).map((id) => (C.ckDefs().find((c) => c.id === id) || {}).name).join(", ")}. They fill it in on their phone and it shows on this stage.`) : el("p", "nf-muted", "This stage has no checklist."),
    (() => { const ex = asgExtrasL({ jobId: s.jobId, jobNumber: s.jobNumber }, s); if (!ex) return null; const lc = ex.locate;
      const okL = lc && lc.ticket && lc.marked && Object.values(lc.utilities).every(Boolean) && (!lc.until || lc.until >= (s.date && s.date > today() ? s.date : today()));
      return h("div", {}, el("div", "section-title", "Locate and job photos"), lc ? callout(okL ? "info" : "danger", okL ? "check" : "alert", el("p", null, okL ? `Locate ${lc.ticket} goes with it: valid${lc.until ? " until " + fmtD(lc.until) : ""}. They see it green.` : "They'll see the locate in red: it isn't valid yet. Record or renew it on the job.")) : el("p", "nf-muted", "No locate on this job."),
        el("p", "nf-muted", [ex.locateDocs.length ? `${ex.locateDocs.length} locate sheet${ex.locateDocs.length === 1 ? "" : "s"}` : "", ex.jobPhotos.length ? `${ex.jobPhotos.length} photo${ex.jobPhotos.length === 1 ? "" : "s"} of the job` : ""].filter(Boolean).join(" and ") + (ex.locateDocs.length || ex.jobPhotos.length ? " go with it too. New ones are added on their own." : "No job photos yet. Photos you add to the job's files go with it on their own."))); })(),
    el("p", "nf-muted", "They see the job, address, dates, your instructions and these files. Never prices, pay or billing."),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), save)]);
}
async function asgCancel(a) {
  if (!(await uiConfirm(`Cancel the assignment for ${a.assigneeName}? They stop seeing it and its files.`))) return;
  const fb = C.fb, b = fb.writeBatch(C.db), n = Object.assign({}, a, { status: "cancelled" }); asgShares(b, n, a);
  b.update(fb.doc(C.db, "wfAssignments", a.id), stamp2({ status: "cancelled" }));
  try { await b.commit(); C.toast("Assignment cancelled"); } catch (e) { C.toast(aErr(e), 7000); }
}
function asgPhotoView(p) { C.openSheet([h("h2", { text: p.caption || "Photo" }), h("img", { class: "nf-fview", src: p.data, alt: p.caption || "Photo" }), el("p", "note", `${p.byName || "?"} · ${fmtW(p.at)}`),
  h("div", { class: "actions" }, h("a", { class: "nf-btn secondary", href: p.data, download: `photo-${dayKey(p.at)}.jpg` }, "Download"), h("button", { class: "primary", type: "button", onclick: C.closeSheet }, "Close"))]); }
function asgPanel(s) {
  if (L.aErr) return panel("Sent out", { icon: "users" }, callout("warn", "lock", el("p", null, L.aErr)));
  const list = L.aOk ? asgOf(s) : null, live = (list || []).filter((a) => a.status !== "cancelled");
  return panel("Sent out", { icon: "users", sub: "Send this stage to a subcontractor or a crew's foreman. They see it on their phone and post photos.", action: s.status === "done" ? null : btn(live.length ? "Send to another" : "Send out", () => asgSheet(s), "secondary", { icon: "plus" }) },
    !list ? el("p", "nf-muted", "Loading…") : !list.length ? empty("users", "Not sent to anyone", "Send it to a subcontractor or a crew and they'll see it under Assignments.") :
      h("div", { class: "nf-asg-list" }, ...list.map((a) => { const ph = a.status === "cancelled" ? null : asgPhotos(a), moved = ["assigned", "started"].includes(a.status) && (a.date || "") !== (s.date || ""), ckOld = ["assigned", "started"].includes(a.status) && asgCkStale(s, a);
        return h("div", { class: "nf-asg" + (a.status === "cancelled" ? " off" : "") },
          h("div", { class: "nf-asg-h" }, h("span", {}, el("b", null, a.assigneeName), el("small", null, [a.kind === "sub" ? "Subcontractor" : "Crew", `sent ${fmtW(a.createdAt)}`, a.startedAt ? `started ${fmtW(a.startedAt)}` : "", a.doneAt ? `done ${fmtW(a.doneAt)}` : "", (a.files || []).length ? `${a.files.length} file${a.files.length === 1 ? "" : "s"}` : "", (a.checklistIds || []).length ? `checklists ${(a.checklistIds || []).filter((id) => ckDone(s, id)).length} of ${a.checklistIds.length} sent` : ""].filter(Boolean).join(" · "))), asgBadge(a)),
          moved ? callout("warn", "calendar", el("p", null, `The stage is now ${s.date ? fmtD(s.date) : "not booked"}; they still see ${a.date ? fmtD(a.date) : "no date"}.`), btn("Update it", () => asgSheet(s, a), "secondary")) : null,
          ckOld && !moved ? callout("warn", "list", el("p", null, "The stage's checklists changed since you sent this."), btn("Update it", () => asgSheet(s, a), "secondary")) : null,
          a.doneNote ? el("p", "nf-asg-note", `“${a.doneNote}”`) : null, a.reviewNote && a.status === "started" ? el("p", "nf-asg-note", `Sent back: ${a.reviewNote}`) : null,
          a.blockedBy && ["assigned", "started"].includes(a.status) ? el("p", "nf-muted", `They see it as not ready yet (waiting on ${a.blockedBy}).`) : null,
          ph && ph.err ? el("p", "nf-muted", ph.err) : ph && ph.list.length ? h("div", { class: "nf-asg-ph" }, ...ph.list.map((p) => h("button", { type: "button", onclick: () => asgPhotoView(p), title: p.caption || "" }, h("img", { src: p.data, alt: p.caption || "Photo", loading: "lazy" })))) : null,
          a.status === "cancelled" || a.status === "approved" ? null : h("div", { class: "nf-form-a" }, btn("Cancel", () => asgCancel(a), "ghost"), btn("Edit", () => asgSheet(s, a), "secondary"))); })));
}

const CSS = `
.nf { --nf-info: #1f62d0; --nf-info-soft: #e5eefc; --nf-violet: #6a4cc9; --nf-violet-soft: #eee9fb; --nf-teal: #0d8072; --nf-teal-soft: #dcf2ee; --nf-r: 14px; --nf-shadow: 0 1px 2px rgba(16,24,32,.05), 0 2px 8px rgba(16,24,32,.04);
  --nf-lab: #257de0; --nf-mat: #f47230; --nf-left: #00b894; --nf-dmg: #c2347a; font-variant-numeric: tabular-nums; padding-bottom: 32px; }
:root[data-scheme="dark"] .nf { --nf-info: #7aa9ff; --nf-info-soft: #182841; --nf-violet: #b19cff; --nf-violet-soft: #272040; --nf-teal: #4fd1bf; --nf-teal-soft: #12302c; --nf-shadow: 0 1px 2px rgba(0,0,0,.35); --nf-dmg: #d94a8f; --nf-lab: #338ced; --nf-mat: #e76624; --nf-left: #00a888; }
.nf * { box-sizing: border-box; }
.nf-ic { display: inline-flex; width: 18px; height: 18px; flex: none; } .nf-ic svg { width: 100%; height: 100%; }
.t-requests { color: var(--nf-violet); } .t-quotes { color: var(--nf-info); } .t-jobs { color: var(--accent-ink); } .t-visits { color: var(--nf-teal); } .t-invoices { color: var(--ok); } .t-changeOrders { color: var(--low); } .t-clients, .t-properties { color: var(--muted); }
/* top bar */
.nf-top { margin: 6px 0 18px; border-bottom: 1px solid var(--line); }
.nf-top-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding-bottom: 12px; }
.nf-brand { display: flex; align-items: center; gap: 10px; } .nf-brand b { display: block; font-size: 1.05rem; } .nf-brand small { color: var(--muted); font-size: .8rem; }
.nf-logo { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: var(--fg); color: var(--bg); font-weight: 800; }
.nf-top-acts { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.nf-sandbox { font-size: .74rem; font-weight: 700; letter-spacing: .02em; padding: 5px 10px; border-radius: 999px; background: var(--accent-soft); color: var(--accent-ink); }
.nf-select { height: 38px; padding: 0 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); font-size: 16px; }
.nf-nav { display: flex; gap: 2px; overflow-x: auto; scrollbar-width: none; margin-bottom: -1px; } .nf-nav::-webkit-scrollbar { display: none; }
.nf-nav-i { flex: none; display: inline-flex; align-items: center; gap: 7px; padding: 10px 12px; border: 0; border-bottom: 2px solid transparent; background: none; color: var(--muted); font-weight: 600; font-size: .9rem; }
.nf-nav-i:hover { color: var(--fg); } .nf-nav-i.on { color: var(--fg); border-bottom-color: var(--accent); } .nf-nav-i .nf-ic { width: 17px; height: 17px; }
/* buttons */
.nf-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 38px; padding: 0 14px; border-radius: 10px; font-weight: 600; font-size: .9rem; border: 1px solid transparent; white-space: nowrap; }
.nf-btn .nf-ic { width: 16px; height: 16px; }
.nf-btn.primary { background: var(--fg); color: var(--bg); } .nf-btn.primary:hover:not(:disabled) { opacity: .9; }
.nf-btn.secondary { background: var(--surface); color: var(--fg); border-color: var(--line); box-shadow: var(--nf-shadow); } .nf-btn.secondary:hover:not(:disabled) { background: var(--sunk); }
.nf-btn.ghost { background: none; color: var(--fg); } .nf-btn.ghost:hover:not(:disabled) { background: var(--sunk); }
.nf-btn:disabled { opacity: .45; }
.nf-link { background: none; border: 0; padding: 0; color: var(--fg); font-weight: 600; text-decoration: underline; text-decoration-color: var(--line); text-underline-offset: 3px; } .nf-link:hover { text-decoration-color: currentColor; }
/* badges, avatars */
.nf-badge { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 9px; border-radius: 999px; font-size: .74rem; font-weight: 700; white-space: nowrap; background: var(--sunk); color: var(--muted); }
.nf-badge i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.nf-badge.info { background: var(--nf-info-soft); color: var(--nf-info); } .nf-badge.ok { background: var(--ok-soft); color: var(--ok); } .nf-badge.warn { background: var(--low-soft); color: var(--low); } .nf-badge.danger { background: var(--out-soft); color: var(--out); } .nf-badge.accent { background: var(--accent-soft); color: var(--accent-ink); }
.nf-av { flex: none; width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; font-size: .78rem; font-weight: 700; }
.nf-av.lg { width: 52px; height: 52px; font-size: 1.05rem; } .nf-av.sm { width: 28px; height: 28px; font-size: .7rem; }
.nf-av.info { background: var(--nf-info-soft); color: var(--nf-info); } .nf-av.violet { background: var(--nf-violet-soft); color: var(--nf-violet); } .nf-av.teal { background: var(--nf-teal-soft); color: var(--nf-teal); } .nf-av.accent { background: var(--accent-soft); color: var(--accent-ink); } .nf-av.ok { background: var(--ok-soft); color: var(--ok); }
/* page + record headers */
.nf-pagehead { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
.nf-pagehead h1, .nf-rh h1 { margin: 0; font-size: 1.5rem; line-height: 1.2; letter-spacing: -.015em; } .nf-pagehead p { margin: 4px 0 0; color: var(--muted); font-size: .92rem; max-width: 70ch; }
.nf-acts { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.nf-crumbs { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 14px; font-size: .86rem; }
.nf-crumbs button { background: none; border: 0; padding: 0; color: var(--muted); font-weight: 500; } .nf-crumbs button:hover { color: var(--fg); } .nf-crumbs .cur { color: var(--fg); font-weight: 600; } .nf-sep { width: 14px; height: 14px; color: var(--muted); opacity: .6; }
.nf-rh { background: var(--surface); border: 1px solid var(--line); border-radius: var(--nf-r); box-shadow: var(--nf-shadow); margin-bottom: 16px; overflow: hidden; }
.nf-rh-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; padding: 18px 20px; flex-wrap: wrap; }
.nf-rh-id { display: flex; gap: 14px; min-width: 0; flex: 1 1 360px; }
.nf-tile { width: 52px; height: 52px; padding: 13px; border-radius: 14px; background: var(--sunk); }
.nf-rh-text { min-width: 0; } .nf-eyebrow { font-size: .74rem; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); margin-bottom: 3px; }
.nf-rh-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; } .nf-rh-title h1 { overflow-wrap: anywhere; }
.nf-ver { font-size: .78rem; font-weight: 600; color: var(--muted); border: 1px solid var(--line); border-radius: 6px; padding: 2px 6px; }
.nf-rh-sub { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 8px; color: var(--muted); font-size: .9rem; }
.nf-addr { display: inline-flex; align-items: center; gap: 5px; } .nf-addr .nf-ic { width: 15px; height: 15px; }
.nf-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); border-top: 1px solid var(--line); background: color-mix(in srgb, var(--sunk) 45%, var(--surface)); }
.nf-kpi { padding: 12px 20px; display: flex; flex-direction: column; gap: 2px; border-right: 1px solid var(--line); min-width: 0; } .nf-kpi:last-child { border-right: 0; }
.nf-kpi span { font-size: .74rem; font-weight: 600; color: var(--muted); } .nf-kpi b { font-size: 1.15rem; letter-spacing: -.01em; } .nf-kpi small { font-size: .76rem; color: var(--muted); }
.nf-kpi.warn b { color: var(--low); } .nf-kpi.ok b { color: var(--ok); }
/* layout + panels */
.nf-layout { display: grid; gap: 16px; align-items: start; } @media (min-width: 1000px) { .nf-layout { grid-template-columns: minmax(0, 1fr) 330px; } }
.nf-main, .nf-side { display: grid; gap: 16px; min-width: 0; }
.nf-panel { background: var(--surface); border: 1px solid var(--line); border-radius: var(--nf-r); box-shadow: var(--nf-shadow); min-width: 0; }
.nf-ph { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding: 14px 18px 0; flex-wrap: wrap; }
.nf-ph-t { display: flex; gap: 10px; align-items: flex-start; min-width: 0; } .nf-ph-t > .nf-ic { margin-top: 2px; color: var(--muted); }
.nf-ph h3 { margin: 0; font-size: .98rem; } .nf-ph p { margin: 2px 0 0; color: var(--muted); font-size: .84rem; }
.nf-ph-a { display: flex; gap: 6px; flex-wrap: wrap; }
.nf-pb { padding: 14px 18px 18px; display: grid; gap: 14px; min-width: 0; }
.nf-panel > .nf-pb:only-child { padding-top: 18px; }
.nf-muted { color: var(--muted); margin: 0; } .nf-warn-t { color: var(--low); }
.nf-label { display: block; font-size: .72rem; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
.nf-kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; margin: 0; font-size: .9rem; } .nf-kv dt { color: var(--muted); } .nf-kv dd { margin: 0; overflow-wrap: anywhere; }
.nf-empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 6px; padding: 26px 12px; color: var(--muted); } .nf-empty > .nf-ic { width: 30px; height: 30px; padding: 6px; box-sizing: content-box; background: var(--sunk); border-radius: 12px; }
.nf-empty b { color: var(--fg); } .nf-empty p { margin: 0 0 6px; font-size: .88rem; }
.nf-callout { display: flex; gap: 10px; padding: 12px 14px; border-radius: 12px; font-size: .9rem; } .nf-callout p { margin: 2px 0 0; } .nf-callout > .nf-ic { margin-top: 1px; }
.nf-callout.info { background: var(--nf-info-soft); color: var(--fg); } .nf-callout.info > .nf-ic { color: var(--nf-info); } .nf-callout.warn { background: var(--low-soft); } .nf-callout.warn > .nf-ic { color: var(--low); }
/* tables */
.nf-table { border: 1px solid var(--line); border-radius: 12px; overflow: hidden; min-width: 0; }
.nf-tr { display: grid; grid-template-columns: var(--cols); gap: 12px; align-items: center; padding: 11px 14px; width: 100%; text-align: left; background: none; border: 0; color: var(--fg); font: inherit; font-size: .92rem; }
.nf-tr + .nf-tr { border-top: 1px solid var(--line); } .nf-tr > span { min-width: 0; overflow-wrap: anywhere; }
.nf-tr.click { cursor: pointer; } .nf-tr.click:hover { background: color-mix(in srgb, var(--sunk) 60%, transparent); }
.nf-thead { background: color-mix(in srgb, var(--sunk) 55%, var(--surface)); font-size: .74rem; font-weight: 700; color: var(--muted); letter-spacing: .03em; text-transform: uppercase; padding-top: 8px; padding-bottom: 8px; }
.nf-tfoot { background: color-mix(in srgb, var(--sunk) 55%, var(--surface)); font-weight: 700; }
.nf-tr .num { text-align: right; } .nf-tr .chev { color: var(--muted); display: flex; justify-content: flex-end; } .nf-tr.muted { color: var(--muted); } .nf-tr.muted b { font-weight: 500; }
.nf-table.bare { border: 0; border-radius: 0; } .nf-table.bare .nf-thead { display: none; } .nf-table.bare .nf-tr { padding-left: 0; padding-right: 0; } .nf-table.bare .nf-tr + .nf-tr { border-top: 1px solid var(--line); }
.nf-cell { display: flex; align-items: center; gap: 10px; min-width: 0; } .nf-cell > span { min-width: 0; } .nf-cell b { display: block; font-weight: 600; overflow-wrap: anywhere; } .nf-cell small { display: block; color: var(--muted); font-size: .8rem; margin-top: 1px; }
@media (max-width: 680px) { .nf-tr { grid-template-columns: minmax(0, 1fr) auto auto; } .nf-tr .hide-sm { display: none; } .nf-tr .chev { display: none; } .nf-thead { display: none; } }
.nf-totals { display: grid; gap: 6px; margin-left: auto; width: min(100%, 380px); font-size: .92rem; }
.nf-totals > div { display: flex; justify-content: space-between; gap: 16px; } .nf-totals span { color: var(--muted); } .nf-totals .strong { font-weight: 700; } .nf-totals .strong span { color: var(--fg); }
.nf-totals .grand { border-top: 1px solid var(--line); padding-top: 10px; margin-top: 4px; font-size: 1.15rem; } .nf-totals .grand span { color: var(--fg); font-weight: 700; }
.nf-totals > div > :last-child { white-space: nowrap; } .nf-step-rec .nf-badge { flex: none; } .nf-step-rec > span { flex: 1 1 auto; } .nf-ph-a .nf-btn.ghost { height: 32px; padding: 0 10px; }
/* label fixes: the app styles every label as a column */
.nf label.nf-search { display: flex; flex-direction: row; align-items: center; gap: 8px; height: 42px; padding: 0 12px; margin: 0; font-size: .95rem; font-weight: 400; color: var(--muted); }
.nf .nf-search input { flex: 1; height: 100%; min-width: 0; width: auto; margin: 0; padding: 0; border: 0; border-radius: 0; background: none; box-shadow: none; outline: none; font-size: 16px; color: var(--fg); }
.nf .nf-search input::-webkit-search-cancel-button { cursor: pointer; } .nf-search:focus-within { border-color: var(--fg); }
.nf label.nf-chk-row { flex-direction: row; font-size: inherit; font-weight: 400; color: var(--fg); } .nf label.nf-chk-row input { flex: none; padding: 0; }
.nf-chk-row input:disabled { opacity: .7; }
/* stages */
.nf-num { width: 26px; height: 26px; border-radius: 50%; display: inline-grid; place-items: center; font-size: .78rem; font-weight: 700; background: var(--sunk); color: var(--muted); flex: none; } .nf-num.done { background: var(--ok-soft); color: var(--ok); }
.nf-flow { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; } .nf-flow-sep { width: 13px; height: 13px; color: var(--muted); opacity: .6; }
.nf-chip { display: inline-flex; align-items: center; height: 24px; padding: 0 9px; border-radius: 7px; background: var(--nf-teal-soft); color: var(--nf-teal); font-size: .78rem; font-weight: 700; white-space: nowrap; }
.nf-lib { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(min(100%, 330px), 1fr)); }
.nf-libcard { border: 1px solid var(--line); border-radius: 12px; padding: 12px; display: grid; gap: 10px; align-content: start; min-width: 0; }
.nf-libcard header { display: flex; gap: 10px; align-items: flex-start; } .nf-lib-t { flex: 1; min-width: 0; } .nf-lib-t b { display: block; } .nf-lib-t small { color: var(--muted); font-size: .76rem; }
.nf-lib-a { display: flex; gap: 2px; align-items: center; } .nf-lib-a .nf-btn { height: 30px; padding: 0 10px; margin-left: 4px; }
.nf-icbtn { width: 30px; height: 30px; display: grid; place-items: center; border: 0; border-radius: 8px; background: none; color: var(--muted); } .nf-icbtn:hover:not(:disabled) { background: var(--sunk); color: var(--fg); } .nf-icbtn:disabled { opacity: .3; } .nf-icbtn .nf-ic { width: 16px; height: 16px; }
.nf-lib-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 5px; font-size: .84rem; } .nf-lib-list li { display: flex; gap: 7px; align-items: flex-start; } .nf-lib-list .nf-ic { width: 15px; height: 15px; margin-top: 1px; color: var(--nf-teal); }
.nf-lib-meta { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; font-size: .76rem; color: var(--muted); padding-bottom: 8px; border-bottom: 1px solid var(--line); } .nf-tag { padding: 2px 7px; border-radius: 6px; background: var(--sunk); color: var(--fg); font-weight: 600; }
.nf-lib-t b { overflow-wrap: normal; }
.nf-try { display: grid; gap: 8px; margin-top: 10px; } .nf-try > small { color: var(--muted); font-size: .8rem; }
.nf-try-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; counter-reset: s; } .nf-try-list li { counter-increment: s; display: flex; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 10px; }
.nf-try-list li::before { content: counter(s); width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: .72rem; font-weight: 700; background: var(--nf-teal-soft); color: var(--nf-teal); } .nf-try-list small { margin-left: auto; color: var(--muted); font-size: .76rem; }
.nf-crewcard > .nf-btn { justify-self: start; margin-top: 4px; }
.nf-listbar { display: grid; gap: 10px; } .nf-listbar > .nf-acts .nf-select { height: 34px; }
.nf-cur { display: flex; gap: 10px; align-items: center; min-width: 0; } .nf-cur b { display: block; font-weight: 600; } .nf-cur small { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; color: var(--muted); font-size: .78rem; margin-top: 2px; } .nf-cur .nf-badge { height: 20px; font-size: .7rem; }
.nf-prog { display: grid; gap: 4px; } .nf-prog small { color: var(--muted); font-size: .76rem; } .nf-filter button { height: 32px; } .nf-filter .nf-count { margin-left: 2px; } .nf-filter button.on .nf-count { background: color-mix(in srgb, var(--bg) 25%, transparent); color: inherit; }
.nf-more { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 12px; font-size: .86rem; color: var(--muted); }
.nf-col-more { border: 1px dashed var(--line); background: none; border-radius: 10px; padding: 8px; color: var(--muted); font-weight: 600; font-size: .84rem; } .nf-col-more:hover { color: var(--fg); border-color: var(--muted); }
.nf-subnav { margin-bottom: 16px; } .nf-subnav button .nf-count { margin-left: 2px; } .nf-subnav button.on .nf-count { background: color-mix(in srgb, var(--bg) 25%, transparent); color: inherit; }
.nf-chip.mat { background: var(--accent-soft); color: var(--accent-ink); font-weight: 600; white-space: normal; height: auto; min-height: 24px; padding: 3px 8px; }
.nf-kvline { display: flex; justify-content: space-between; gap: 10px; font-size: .88rem; color: var(--muted); } .nf-kvline b { color: var(--fg); }
.nf-foot { font-size: .8rem; margin-top: 10px; }
.nf-mat-row { grid-template-columns: minmax(0, 1fr) 80px auto auto; } .nf-mat-row select { width: 100%; padding: 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--fg); min-width: 0; }
@media (max-width: 560px) { .nf-mat-row { grid-template-columns: 1fr 80px; } .nf-mat-row > select { grid-column: 1 / -1; } }
/* clients */
.nf-search { border: 1px solid var(--line); border-radius: 10px; background: var(--bg); }
.nf-seg { display: flex; gap: 6px; flex-wrap: wrap; } .nf-seg button { display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--line); background: var(--surface); color: var(--muted); font-weight: 600; font-size: .88rem; }
.nf-seg button.on { background: var(--fg); border-color: var(--fg); color: var(--bg); } .nf-seg button.add { border-style: dashed; } .nf-seg .nf-ic { width: 15px; height: 15px; }
.nf-groups { display: grid; gap: 18px; } .nf-group-h { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: .88rem; padding-bottom: 4px; border-bottom: 1px solid var(--line); } .nf-group-h .nf-ic { width: 16px; height: 16px; }
.nf-count { font-size: .72rem; font-weight: 700; color: var(--muted); background: var(--sunk); border-radius: 999px; padding: 1px 8px; }
.nf-who { display: flex; align-items: center; gap: 10px; width: 100%; background: none; border: 0; padding: 0; text-align: left; color: var(--fg); } .nf-who b { display: block; } .nf-who small { color: var(--muted); }
.nf-site { display: grid; gap: 2px; padding-top: 12px; border-top: 1px solid var(--line); font-size: .9rem; } .nf-site small { color: var(--muted); margin-top: 4px; }
/* workflow tracker */
.nf-steps { list-style: none; margin: 0; padding: 0; display: grid; }
.nf-step { display: grid; grid-template-columns: 32px minmax(0, 1fr); gap: 10px; position: relative; padding-bottom: 14px; }
.nf-step:not(:last-child)::before { content: ""; position: absolute; left: 15px; top: 32px; bottom: 0; width: 2px; background: var(--line); }
.nf-step-ic { width: 32px; height: 32px; padding: 7px; border-radius: 50%; background: var(--sunk); box-sizing: border-box; } .nf-step:not(.has) .nf-step-ic { color: var(--muted); opacity: .6; }
.nf-step-b { display: grid; gap: 6px; min-width: 0; padding-top: 5px; } .nf-step-l { font-size: .74rem; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: var(--muted); } .nf-step-none { color: var(--muted); font-size: .84rem; }
.nf-step-rec { display: flex; justify-content: space-between; align-items: center; gap: 8px; width: 100%; text-align: left; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); }
.nf-step-rec:hover { background: var(--sunk); } .nf-step-rec.cur { border-color: var(--fg); box-shadow: inset 3px 0 0 var(--accent); cursor: default; }
.nf-step-rec > span { min-width: 0; } .nf-step-rec b { display: block; font-size: .86rem; font-weight: 600; overflow-wrap: anywhere; } .nf-step-rec small { display: block; color: var(--muted); font-size: .76rem; }
.nf-feed { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; } .nf-feed li { display: grid; gap: 1px; font-size: .86rem; padding-left: 12px; border-left: 2px solid var(--line); } .nf-feed small { color: var(--muted); font-size: .76rem; }
/* quote */
.nf-lock { display: inline-flex; align-items: center; gap: 5px; font-size: .8rem; font-weight: 700; color: var(--muted); } .nf-lock .nf-ic { width: 15px; height: 15px; }
.nf-sign { display: grid; gap: 16px; } @media (min-width: 700px) { .nf-sign { grid-template-columns: 240px minmax(0, 1fr); } }
.nf-sig { border: 1px dashed var(--line); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; justify-content: flex-end; min-height: 96px; background: color-mix(in srgb, var(--sunk) 40%, transparent); }
.nf-sig-name { font-family: "Segoe Script", "Bradley Hand", "Brush Script MT", cursive; font-size: 1.6rem; border-bottom: 1px solid var(--muted); padding-bottom: 4px; } .nf-sig small { color: var(--muted); margin-top: 6px; font-size: .78rem; }
/* job */
.nf-sub.merged { background: color-mix(in srgb, var(--nf-info-soft) 45%, transparent); } .nf-sub.merged .nf-sub-h small { margin-left: 4px; }
.nf-sub { border: 1px solid var(--line); border-radius: 12px; padding: 12px; display: grid; gap: 10px; } .nf-sub-h { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; } .nf-sub-h .nf-btn { margin-left: auto; height: 32px; }
.nf-costbar { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; } .nf-costbar > div { padding: 10px 12px; border-radius: 10px; background: color-mix(in srgb, var(--sunk) 55%, var(--surface)); display: grid; gap: 2px; }
.nf-costbar span { font-size: .74rem; font-weight: 600; color: var(--muted); display: flex; align-items: center; gap: 6px; } .nf-costbar b { font-size: 1.02rem; }
.nf-costbar .lab span::before, .nf-costbar .mat span::before, .nf-costbar .left span::before { content: ""; width: 8px; height: 8px; border-radius: 2px; } .nf-costbar .lab span::before { background: var(--nf-lab); } .nf-costbar .mat span::before { background: var(--nf-mat); } .nf-costbar .left span::before { background: var(--nf-left); }
.nf-costbar.five { grid-template-columns: repeat(5, minmax(0, 1fr)); } .nf-costbar .dmg span::before { content: ""; width: 8px; height: 8px; border-radius: 2px; background: var(--nf-dmg); } .nf-stack i.dmg { background: var(--nf-dmg); }
@media (max-width: 560px) { .nf-costbar, .nf-costbar.five { grid-template-columns: 1fr 1fr; } }
.nf-stack { display: flex; height: 10px; border-radius: 999px; overflow: hidden; gap: 2px; background: var(--sunk); } .nf-stack i.lab { background: var(--nf-lab); } .nf-stack i.mat { background: var(--nf-mat); } .nf-stack i.left { background: var(--nf-left); }
.nf-split { display: grid; gap: 16px; } @media (min-width: 760px) { .nf-split { grid-template-columns: 1fr 1fr; } } .nf-split .nf-label { margin-bottom: 8px; }
.nf-photos { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 10px; } .nf-photos figure { margin: 0; } .nf-photos figcaption { font-size: .78rem; color: var(--muted); margin-top: 6px; }
.nf-shot { aspect-ratio: 4 / 3; border-radius: 10px; background: linear-gradient(135deg, #8d9aa6, #5d6a76); display: grid; place-items: center; color: var(--muted); }
.nf-photos figure.empty .nf-shot { background: var(--sunk); border: 1px dashed var(--line); } .nf-shot .nf-ic { width: 22px; height: 22px; }
.nf-checklist { display: grid; gap: 8px; } .nf-chk-row { display: flex; gap: 12px; align-items: flex-start; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; cursor: pointer; }
.nf-chk-row input { width: 18px; height: 18px; margin-top: 2px; accent-color: var(--ok); } .nf-chk-row b { display: block; font-weight: 600; font-size: .9rem; } .nf-chk-row small { color: var(--muted); font-size: .78rem; } .nf-chk-row.on { background: var(--ok-soft); border-color: transparent; }
.nf-notes { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; } .nf-notes li { display: flex; gap: 10px; } .nf-note-h { display: flex; gap: 8px; align-items: baseline; } .nf-note-h small { color: var(--muted); font-size: .76rem; } .nf-notes p { margin: 2px 0 0; font-size: .9rem; }
.nf-compose { display: grid; gap: 8px; } .nf-compose textarea { width: 100%; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); color: var(--fg); font: inherit; resize: vertical; } .nf-compose .nf-btn { justify-self: end; }
.nf-msg { border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; background: color-mix(in srgb, var(--nf-info-soft) 60%, var(--surface)); } .nf-msg-h { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; } .nf-msg-h small { color: var(--muted); font-size: .76rem; } .nf-msg p { margin: 6px 0 0; font-size: .92rem; }
.nf-progress-top { display: flex; justify-content: space-between; font-size: .88rem; color: var(--muted); margin-bottom: 6px; } .nf-progress-top b { color: var(--fg); }
.nf-bar { height: 8px; border-radius: 999px; background: var(--sunk); overflow: hidden; } .nf-bar i { display: block; height: 100%; background: var(--ok); border-radius: 999px; }
.nf-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; } .nf-form label { display: grid; gap: 6px; font-size: .84rem; font-weight: 600; color: var(--muted); }
.nf-form input, .nf-form select { height: 40px; padding: 0 10px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); color: var(--fg); font: inherit; } .nf-form-a { display: flex; justify-content: flex-end; }
/* invoice */
.nf-doc { display: grid; gap: 16px; } .nf-doc-top { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); padding-bottom: 14px; border-bottom: 1px solid var(--line); }
.nf-doc-top > div { display: grid; gap: 3px; font-size: .9rem; } .nf-doc-top span:not(.nf-label) { color: var(--muted); }
.nf-timeline { list-style: none; margin: 0; padding: 0; display: grid; gap: 0; } .nf-timeline li { position: relative; padding: 0 0 14px 24px; display: grid; } .nf-timeline li::before { content: ""; position: absolute; left: 4px; top: 4px; width: 10px; height: 10px; border-radius: 50%; border: 2px solid var(--line); background: var(--surface); }
.nf-timeline li:not(:last-child)::after { content: ""; position: absolute; left: 9px; top: 18px; bottom: 0; width: 2px; background: var(--line); } .nf-timeline li.on::before { background: var(--ok); border-color: var(--ok); } .nf-timeline b { font-size: .88rem; } .nf-timeline small { color: var(--muted); font-size: .78rem; } .nf-timeline li:not(.on) b { color: var(--muted); font-weight: 500; }
/* request */
.nf-choices { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }
.nf-choice { display: grid; gap: 4px; justify-items: start; text-align: left; padding: 16px; border-radius: 12px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); } .nf-choice:hover { border-color: var(--fg); } .nf-choice .nf-ic { width: 24px; height: 24px; margin-bottom: 4px; } .nf-choice small { color: var(--muted); }
/* pipeline */
.nf-board { display: grid; gap: 14px; } @media (min-width: 900px) { .nf-board { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.nf-col { background: color-mix(in srgb, var(--sunk) 60%, var(--bg)); border-radius: var(--nf-r); padding: 10px; display: grid; gap: 8px; align-content: start; }
.nf-col header { display: flex; align-items: center; gap: 8px; padding: 4px 4px 6px; } .nf-col header b { font-size: .9rem; } .nf-col-sum { margin-left: auto; font-size: .82rem; font-weight: 700; color: var(--muted); }
.nf-kcard { display: grid; gap: 6px; text-align: left; padding: 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); box-shadow: var(--nf-shadow); } .nf-kcard:hover { border-color: var(--muted); }
.nf-kcard-top { display: flex; justify-content: space-between; gap: 8px; font-size: .8rem; color: var(--muted); } .nf-kcard-top b { color: var(--fg); } .nf-kcard-t { font-size: .9rem; font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
.nf-kcard-f { display: flex; justify-content: space-between; align-items: center; gap: 8px; } .nf-kcard-f small { color: var(--muted); font-size: .76rem; } .nf-col-empty { color: var(--muted); font-size: .84rem; text-align: center; margin: 8px 0; }
/* schedule */
.nf-day { margin-bottom: 18px; } .nf-day h3 { font-size: .82rem; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; color: var(--muted); margin: 0 0 8px; } .nf-day.today h3 { color: var(--accent-ink); } .nf-day.past { opacity: .75; }
.nf-day-list { display: grid; gap: 8px; } .nf-visit { display: grid; grid-template-columns: 64px minmax(0, 1fr) auto auto; gap: 14px; align-items: center; text-align: left; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); box-shadow: var(--nf-shadow); }
.nf-visit:hover { border-color: var(--muted); } .nf-visit-time { display: grid; border-right: 1px solid var(--line); padding-right: 10px; } .nf-visit-time small { color: var(--muted); font-size: .78rem; }
.nf-visit-main b { display: block; font-weight: 600; } .nf-visit-main small { display: flex; align-items: center; gap: 4px; color: var(--muted); font-size: .8rem; } .nf-visit-main .nf-ic { width: 14px; height: 14px; }
.nf-crew { font-size: .78rem; font-weight: 600; padding: 4px 9px; border-radius: 8px; background: var(--sunk); }
@media (max-width: 600px) { .nf-visit { grid-template-columns: 56px minmax(0, 1fr); } .nf-visit .nf-crew { grid-column: 2; justify-self: start; } .nf-visit .nf-badge { grid-column: 2; justify-self: start; } }
/* crew */
.nf-crewlist { display: grid; gap: 14px; margin-top: 14px; } @media (min-width: 900px) { .nf-crewlist { grid-template-columns: 1fr 1fr; } }
.nf-crewcard { background: var(--surface); border: 1px solid var(--line); border-radius: var(--nf-r); padding: 16px; display: grid; gap: 8px; box-shadow: var(--nf-shadow); } .nf-crewcard.done { opacity: .7; }
.nf-crewcard header { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; } .nf-crewcard header small { display: block; color: var(--muted); font-size: .8rem; } .nf-crewcard h3 { margin: 4px 0 0; font-size: 1.05rem; }
.nf-scope { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; } .nf-scope li { display: flex; justify-content: space-between; gap: 8px; padding: 8px 10px; border-radius: 8px; background: color-mix(in srgb, var(--sunk) 55%, var(--surface)); font-size: .9rem; }
.nf-scope.chk li { justify-content: flex-start; align-items: center; } .nf-scope.chk li .nf-ic { color: var(--muted); width: 16px; height: 16px; } .nf-scope.chk li.on .nf-ic { color: var(--ok); }
/* sync, checks, plan */
.nf-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; } .nf-stat { padding: 12px; border-radius: 10px; background: color-mix(in srgb, var(--sunk) 55%, var(--surface)); display: grid; gap: 2px; } .nf-stat b { font-size: 1.4rem; } .nf-stat span { font-size: .78rem; font-weight: 600; color: var(--muted); }
.nf-stat.info b { color: var(--nf-info); } .nf-stat.accent b { color: var(--accent-ink); } .nf-stat.danger b { color: var(--out); } @media (max-width: 560px) { .nf-stats { grid-template-columns: 1fr 1fr; } }
.nf-scen { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); } .nf-scen-c { display: grid; gap: 6px; align-content: start; padding: 14px; border: 1px solid var(--line); border-radius: 12px; } .nf-scen-c p { margin: 0 0 4px; color: var(--muted); font-size: .84rem; } .nf-scen-c .nf-btn { justify-self: start; height: 34px; }
.nf-rules { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; font-size: .9rem; } .nf-rules li { display: flex; gap: 8px; } .nf-rules .nf-ic { width: 16px; height: 16px; margin-top: 2px; color: var(--ok); }
.nf-score { display: grid; gap: 10px; padding-bottom: 6px; } .nf-score > div:first-child { display: flex; align-items: baseline; gap: 10px; } .nf-score b { font-size: 1.8rem; letter-spacing: -.02em; } .nf-score span { color: var(--muted); } .nf-score.bad .nf-bar i { background: var(--out); }
.nf-checks { list-style: none; margin: 0; padding: 0; display: grid; } .nf-checks li { display: flex; gap: 12px; padding: 14px 0; border-top: 1px solid var(--line); } .nf-checks li > .nf-ic { width: 22px; height: 22px; margin-top: 1px; } .nf-checks .pass > .nf-ic { color: var(--ok); } .nf-checks .fail > .nf-ic { color: var(--out); }
.nf-check-h { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; } .nf-check-n { font-family: var(--f-mono); font-size: .76rem; color: var(--muted); } .nf-checks p { margin: 4px 0 0; color: var(--muted); font-size: .86rem; }
.nf-logday { display: grid; gap: 10px; } .nf-logday + .nf-logday { margin-top: 18px; }
.nf-plan { display: grid; gap: 16px; max-width: 900px; min-width: 0; } .nf-plan > *, .nf-pb > * { min-width: 0; }
.nf-numbered { margin: 0; padding-left: 20px; display: grid; gap: 8px; font-size: .9rem; }
.nf-qa { padding: 12px 0; border-top: 1px solid var(--line); } .nf-qa:first-child { border-top: 0; padding-top: 0; } .nf-qa p { margin: 6px 0 0; font-size: .9rem; } .nf-qa .nf-label { margin-bottom: 2px; }
.nf-pre { white-space: pre; overflow-x: auto; max-width: 100%; font-family: var(--f-mono); font-size: .78rem; line-height: 1.55; background: color-mix(in srgb, var(--sunk) 55%, var(--surface)); padding: 14px; border-radius: 10px; margin: 0; }
/* sheets (forms that open from the sandbox) */
.nf-edit { display: grid; gap: 8px; margin-bottom: 8px; }
.nf-edit-lh { display: flex; align-items: center; gap: 8px; margin: 4px 0 6px; } .nf-edit-lh b { font-size: 1rem; }
.nf-edit-none { margin: 0; padding: 14px; border: 1px dashed var(--line); border-radius: 12px; color: var(--muted); text-align: center; font-size: .9rem; }
.nf-edit-row { display: grid; grid-template-columns: minmax(0, 1fr) 70px 86px 96px 92px auto auto; gap: 6px; align-items: center; }
.nf-edit-row input[type=text], .nf-edit-row input[type=number], .nf-edit-row select { width: 100%; min-width: 0; padding: 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--fg); font: inherit; }
.nf-edit-row select { padding: 8px 4px; }
.nf-edit-row.nf-ln { grid-template-columns: minmax(0, 1fr) 70px 86px 104px 96px auto; }
.nf-ef { display: block; min-width: 0; } .nf-ef-l { display: none; }
.nf-ef-in { display: block; position: relative; } .nf-ef-in.pre i { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); font-style: normal; color: var(--muted); pointer-events: none; } .nf-ef-in.pre input { padding-left: 20px; }
.nf-edit-tot { display: block; text-align: right; font-variant-numeric: tabular-nums; } .nf-edit-h span:nth-child(5) { text-align: right; }
.nf-ef-acts { display: flex; align-items: center; gap: 6px; } .nf-ef-opt { display: inline-flex !important; flex-direction: row !important; align-items: center; gap: 5px; font-size: .82rem; color: var(--muted); white-space: nowrap; margin: 0; } .nf-ef-opt input { width: 18px !important; height: 18px; margin: 0; flex: none; }
.nf-ef-x { width: 34px; height: 34px; display: grid; place-items: center; border-radius: 9px; border: 1px solid transparent; background: none; color: var(--muted); cursor: pointer; } .nf-ef-x:hover { color: var(--danger, #c0392b); border-color: var(--line); } .nf-ef-x .nf-ic { width: 16px; height: 16px; }
.nf-edit-row.added { animation: nfAdded 1.2s ease-out; } @keyframes nfAdded { from { background: color-mix(in srgb, var(--accent, #f39c12) 22%, transparent); } to { background: transparent; } }
.nf-pbp { border: 1px solid var(--line); border-radius: 14px; padding: 12px; margin: 12px 0 10px; background: var(--sunk, rgba(127,127,127,.06)); display: grid; gap: 10px; }
.nf-pbp-h { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap; } .nf-pbp-h small { color: var(--muted); }
.nf-pbp-search { display: flex; align-items: center; gap: 8px; padding: 0 12px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); } .nf-pbp-search .nf-ic { color: var(--muted); width: 18px; height: 18px; flex: none; }
.nf-pbp-q { flex: 1; min-width: 0; border: 0; background: none; color: var(--fg); font: inherit; font-size: 16px; padding: 12px 0; outline: none; }
.nf-pbp-search:focus-within { border-color: var(--accent, #f39c12); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent, #f39c12) 25%, transparent); }
.nf-pbp-cats { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 2px; scrollbar-width: none; } .nf-pbp-cat { flex: none; padding: 6px 12px; border-radius: 999px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); font: inherit; font-size: .84rem; cursor: pointer; } .nf-pbp-cat.on { background: var(--fg); color: var(--bg); border-color: var(--fg); }
.nf-pbp-list { display: grid; gap: 6px; max-height: 260px; overflow-y: auto; overscroll-behavior: contain; padding-right: 2px; }
.nf-pbp-item { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto 30px; align-items: center; gap: 10px; width: 100%; text-align: left; padding: 8px 10px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); color: var(--fg); font: inherit; cursor: pointer; transition: transform .1s, border-color .2s, background .3s; }
.nf-pbp-item:active { transform: scale(.98); } .nf-pbp-item:hover { border-color: var(--accent, #f39c12); }
.nf-pbp-item.hit { background: color-mix(in srgb, #2ecc71 18%, var(--surface)); border-color: #2ecc71; }
.nf-pbp-item img, .nf-pbp-ic { width: 40px; height: 40px; border-radius: 9px; object-fit: cover; display: grid; place-items: center; background: var(--sunk, #eef1f4); color: var(--muted); }
.nf-pbp-t { display: grid; min-width: 0; } .nf-pbp-t b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .nf-pbp-t small { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: .8rem; }
/* Desktop: hovering an item opens its full description (v110). Touch screens skip it. */
.nf-pbp-more { display: grid; grid-template-rows: 0fr; transition: grid-template-rows .2s ease .25s; }
.nf-pbp-more > span { overflow: hidden; display: grid; gap: 2px; font-size: .84rem; line-height: 1.4; color: var(--fg); white-space: pre-wrap; overflow-wrap: anywhere; }
.nf-pbp-more-k { font-size: .7rem; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); margin-top: 6px; }
@media (hover: hover) and (pointer: fine) {
  .nf-pbp-item:hover .nf-pbp-more, .nf-pbp-item:focus-visible .nf-pbp-more { grid-template-rows: 1fr; }
  .nf-pbp-item:hover .nf-pbp-t > small, .nf-pbp-item:focus-visible .nf-pbp-t > small { white-space: normal; }
  .nf-pbp-item:hover .nf-pbp-d, .nf-pbp-item:focus-visible .nf-pbp-d { display: none; }
  .nf-pbp-item:hover { align-items: start; box-shadow: 0 4px 14px rgba(16,24,32,.12); }
}
.nf-pbp-p { display: grid; justify-items: end; font-variant-numeric: tabular-nums; } .nf-pbp-p small { color: var(--muted); font-size: .76rem; }
.nf-pbp-add { width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center; background: var(--accent, #f39c12); color: #fff; } .nf-pbp-add .nf-ic { width: 16px; height: 16px; }
.nf-pbp-none { margin: 4px 0; text-align: center; }
.nf-edit-sum { position: sticky; bottom: -1px; background: var(--surface); padding: 8px 0 4px; z-index: 2; border-top: 1px solid var(--line); box-shadow: 0 -8px 12px -8px rgba(16,24,32,.18); }
@media (max-width: 560px) {
  .nf-edit-row { grid-template-columns: 1fr 1fr 1fr; } .nf-edit-row > :first-child { grid-column: 1 / -1; } .nf-edit-h { display: none; }
  .nf-edit-row.nf-ln { grid-template-columns: 1fr 1fr 1fr; gap: 8px 8px; padding: 12px; border: 1px solid var(--line); border-radius: 14px; background: var(--surface); box-shadow: 0 1px 2px rgba(16,24,32,.05); }
  .nf-ln.pb { border-left: 4px solid var(--accent, #f39c12); }
  .nf-ef-name { grid-column: 1 / -1; } .nf-ef-name input { font-weight: 600; font-size: 16px; }
  .nf-ef-l { display: block; font-size: .7rem; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); margin-bottom: 3px; }
  .nf-ln input[type=text], .nf-ln input[type=number], .nf-ln select { font-size: 16px; padding: 0 8px; height: 44px; box-sizing: border-box; } .nf-ef-in.pre input { padding-left: 22px; }
  .nf-ef-tot { grid-column: 1 / 3; align-self: end; } .nf-ef-tot .nf-edit-tot { text-align: left; font-size: 1.15rem; }
  .nf-ef-acts { grid-column: 3; justify-content: flex-end; align-self: end; }
  .nf-pbp { margin-left: -4px; margin-right: -4px; padding: 10px; }
  .nf-pbp-list { max-height: 46vh; }
}
.nf-alloc { display: flex; justify-content: space-between; gap: 10px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); } .nf-alloc select { padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); }
.nf-prev { display: grid; gap: 10px; } .nf-prev-job { border: 1px solid var(--line); border-radius: 12px; padding: 12px; } .nf-prev-job input { width: 100%; font-weight: 700; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; margin-bottom: 8px; background: var(--surface); color: var(--fg); }
.nf-prev-l { display: flex; justify-content: space-between; gap: 10px; font-size: .9rem; padding: 4px 0; } .nf-prev-l.tot { border-top: 1px solid var(--line); margin-top: 4px; padding-top: 8px; font-weight: 600; }
/* v86: locates, warranties, follow-ups, week calendar, signatures, lead sources, duplicates */
.t-warranties { color: var(--ok); }
.nf-callout.danger { background: color-mix(in srgb, var(--out) 11%, var(--surface)); } .nf-callout.danger > .nf-ic { color: var(--out); }
.nf-inline { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.nf-chip.util.ok { background: color-mix(in srgb, var(--ok) 14%, var(--surface)); color: var(--ok); } .nf-chip.util.pend { background: var(--low-soft); color: var(--fg); font-weight: 600; }
.nf-locline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: .86rem; }
.nf-visit-main .nf-badge { margin-top: 4px; }
.nf-form.one { grid-template-columns: 1fr; }
/* certificate */
.nf-cert-wrap .nf-pb { padding: 0; }
.nf-doc-brand { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; flex-wrap: wrap; padding-bottom: 10px; border-bottom: 2px solid var(--fg); } .nf-doc-brand b { font-size: 1.05rem; } .nf-doc-brand span { color: var(--muted); font-family: var(--f-mono); font-size: .85rem; }
.nf-edit-h { font-size: .74rem; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; } .nf-edit-add { display: flex; gap: 8px; flex-wrap: wrap; } .nf-edit-add select { flex: 1 1 200px; min-width: 0; padding: 8px; border-radius: 10px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); }
.nf-timeline .nf-btn { margin-top: 4px; }
.nf-danger-t { color: var(--danger, #c0392b); font-weight: 600; } .nf-drop { display: grid; justify-items: center; gap: 4px; padding: 18px; border: 2px dashed var(--line); border-radius: 12px; cursor: pointer; margin: 8px 0 12px; text-align: center; } .nf-drop input { max-width: 100%; }
.nf-slots { display: grid; gap: 10px; margin: 8px 0 4px; } .nf-slot { border: 1px solid var(--line); border-left: 5px solid var(--line); border-radius: 12px; padding: 10px 12px; display: grid; gap: 8px; }
.nf-slot.full { border-left-color: var(--ok); } .nf-slot.bad { border-left-color: var(--out, #c0392b); } .nf-slot.new { border-left-color: var(--accent); } .nf-slot-h { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; } .nf-slot-h > b { min-width: 52px; font-size: 1rem; }
.nf-slot .nf-slot-pick { margin: 0 0 0 auto; flex-direction: row; font-size: .9rem; display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 9px; border: 1px solid var(--line); font-weight: 600; cursor: pointer; background: var(--surface); } .nf-slot-pick input { display: none; }
.nf-slot-b { display: grid; gap: 8px; justify-items: start; } .nf-slot-b .fields, .nf-slot-b .nf-callout { justify-self: stretch; } .nf-slot-acts { margin-left: auto; display: inline-flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; } .nf-slot .nf-slot-acts .nf-slot-pick { margin: 0; } .nf-slot-clr { color: var(--ok); } .nf-chip.util.bad { background: color-mix(in srgb, var(--out, #c0392b) 14%, var(--surface)); color: var(--out, #c0392b); }
.nf-ldocs-new { display: grid; gap: 12px; } .nf-ldoc { border: 1px solid var(--line); border-radius: 12px; padding: 12px; display: grid; gap: 10px; } .nf-ldoc-h { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; } .nf-ldoc-h b { overflow-wrap: anywhere; } .nf-ldoc-h .nf-link { margin-left: auto; }
.nf-frow { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 10px; } .nf-frow > span:nth-child(2) { flex: 1; min-width: 0; display: grid; } .nf-frow b { overflow-wrap: anywhere; } .nf-frow small { color: var(--muted); }
.nf-ftile { width: 34px; height: 34px; border-radius: 9px; display: grid; place-items: center; background: var(--sunk, #eef1f4); flex: none; } .nf-ftile.k-photo { color: #2f7d4f; } .nf-ftile.k-pdf { color: #c0392b; } .nf-ftile.k-sheet { color: #2f7d4f; } .nf-ftile.k-doc { color: #2c5fa8; }
.nf-asg-list { display: grid; gap: 10px; }
.nf-review { border-color: color-mix(in srgb, #e0a800 55%, var(--line)); box-shadow: 0 0 0 3px color-mix(in srgb, #e0a800 14%, transparent); }
.nf-rv { display: grid; gap: 10px; margin-bottom: 10px; } .nf-rv-who, .nf-rv-ck { display: flex; gap: 10px; align-items: center; } .nf-rv-who > span:not(.nf-ic), .nf-rv-ck > span:not(.nf-ic) { display: grid; min-width: 0; flex: 1; } .nf-rv-who > .nf-ic, .nf-rv-ck > .nf-ic { flex: none; }
.nf-rv-who small, .nf-rv-ck small { color: var(--muted); } .nf-rv-cks { display: grid; gap: 8px; padding: 10px; border-radius: 12px; background: var(--sunk, rgba(127,127,127,.06)); }
.nf-rv-ck .nf-ic { color: #c0392b; } .nf-rv-ck.ok .nf-ic { color: #2f7d4f; }
.nf-asg { border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px; display: grid; gap: 8px; }
.nf-asg.off { opacity: .6; }
.nf-asg-h { display: flex; gap: 10px; align-items: flex-start; justify-content: space-between; }
.nf-asg-h > span:first-child { display: grid; min-width: 0; } .nf-asg-h small { color: var(--muted); }
.nf-asg-note { margin: 0; font-style: italic; color: var(--muted); }
.nf-asg-ph { display: grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: 6px; }
.nf-asg-ph button { padding: 0; border: 0; background: none; border-radius: 8px; overflow: hidden; aspect-ratio: 1; cursor: pointer; }
.nf-asg-ph img { width: 100%; height: 100%; object-fit: cover; display: block; }
.nf-asg-files { display: grid; gap: 6px; margin-bottom: 8px; }
.nf-asg-file { display: flex; gap: 10px; align-items: center; padding: 8px 10px; border: 1px solid var(--line); border-radius: 10px; }
.nf-asg-file > span:last-child { display: grid; min-width: 0; } .nf-asg-file b { overflow-wrap: anywhere; } .nf-asg-file small { color: var(--muted); }
.nf-check { display: flex !important; gap: 8px; align-items: center; flex-direction: row !important; }
.nf-fview { display: block; max-width: 100%; max-height: 65vh; margin: 8px auto; border-radius: 10px; object-fit: contain; }
.nf-link.nf-cell { text-align: left; text-decoration: none; } .nf-label.nf-gap { display: block; margin: 16px 0 8px; } .nf-cert.void { opacity: .6; } .nf-cert.void .nf-cert-top small { color: var(--danger, #c0392b); font-weight: 700; }
@media print { body.nf-printing * { visibility: hidden !important; } body.nf-printing .nf-print-me, body.nf-printing .nf-print-me * { visibility: visible !important; }
  body.nf-printing .nf-print-me { position: fixed; left: 0; top: 0; width: 100%; margin: 0; background: #fff !important; color: #000 !important; box-shadow: none; }
  body.nf-printing .nf-print-me * { color: #000 !important; } }
.nf-cert { margin: 14px; padding: 26px 24px 22px; border: 1px solid var(--line); outline: 3px double color-mix(in srgb, var(--ok) 45%, var(--line)); outline-offset: -9px; border-radius: 10px; display: grid; gap: 18px; background: var(--surface); }
.nf-cert-top { display: grid; justify-items: center; text-align: center; gap: 2px; } .nf-cert-top > .nf-ic { width: 34px; height: 34px; color: var(--ok); margin-bottom: 4px; }
.nf-cert-top h2 { margin: 2px 0 0; font-family: Georgia, "Times New Roman", serif; font-weight: 600; font-size: 1.6rem; letter-spacing: .01em; } .nf-cert-top small { color: var(--muted); font-family: var(--f-mono); font-size: .8rem; }
.nf-cert-fine { margin: 0; font-size: .8rem; color: var(--muted); }
.nf-cert-sign { display: flex; justify-content: space-between; gap: 20px; flex-wrap: wrap; } .nf-cert-sign > div { display: grid; gap: 4px; min-width: 160px; } .nf-cert-sign > div:last-child { text-align: right; } .nf-cert-sign small { color: var(--muted); font-size: .78rem; border-top: 1px solid var(--muted); padding-top: 4px; }
@media (max-width: 560px) { .nf-cert { margin: 8px; padding: 22px 14px 18px; } .nf-cert-top h2 { font-size: 1.3rem; } }
.nf-rules li.no .nf-ic { color: var(--out); }
/* signatures */
.nf-padwrap { display: grid; gap: 6px; margin: 10px 0 4px; } .nf-pad { width: 100%; aspect-ratio: 3 / 1; height: auto; display: block; touch-action: none; background: #fff; border: 1.5px dashed #a9b1bb; border-radius: 12px; cursor: crosshair; }
.nf-padwrap.on .nf-pad { border-style: solid; border-color: #6b7580; } .nf-pad-f { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-size: .8rem; color: var(--muted); }
.nf-sig-img { display: block; width: 100%; max-width: 260px; aspect-ratio: 3 / 1; object-fit: contain; background: #fff; border-radius: 8px; margin-bottom: 4px; } .nf-sig-name.typed { font-family: inherit; font-size: .95rem; font-weight: 700; border-bottom: 0; padding-bottom: 0; }
.nf-signoff { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 14px; border: 1px dashed var(--line); border-radius: 12px; margin-top: 12px; } .nf-signoff p { margin: 0; }
.nf-sign.one { grid-template-columns: minmax(0, 300px); margin-top: 12px; }
/* follow-ups */
.nf-fulist { display: grid; margin-top: 12px; }
.nf-fu { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 12px 0; border-top: 1px solid var(--line); }
.nf-fu-ic { width: 34px; height: 34px; padding: 8px; border-radius: 10px; background: var(--sunk); color: var(--muted); } .nf-fu-ic.k-overdue, .nf-fu-ic.k-locate { color: var(--out); } .nf-fu-ic.k-deposit, .nf-fu-ic.k-quote { color: var(--nf-info); } .nf-fu-ic.k-claim { color: var(--ok); }
.nf-fu-main { display: grid; gap: 2px; text-align: left; border: 0; background: none; padding: 0; color: var(--fg); min-width: 0; } .nf-fu-main b { overflow-wrap: anywhere; } .nf-fu-main small { color: var(--muted); font-size: .82rem; } .nf-fu-main .nf-fu-last { color: var(--accent-ink); }
.nf-fu-main:hover b { text-decoration: underline; } .nf-fu-amt { display: grid; justify-items: end; gap: 4px; } .nf-fu-a { display: flex; gap: 6px; flex-wrap: wrap; grid-column: 2 / -1; margin-top: -4px; }
@media (max-width: 760px) { .nf-fu { grid-template-columns: 34px minmax(0, 1fr); } .nf-fu-amt { grid-column: 2; justify-items: start; grid-auto-flow: column; align-items: center; justify-content: start; }  }
.nf-snz { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 10px 0; }
.nf-stat.danger b { color: var(--out); }
/* week calendar */
.nf-wk-bar { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
.nf-weekwrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 12px; }
.nf-week { display: grid; grid-template-columns: 150px repeat(7, minmax(112px, 1fr)); min-width: 940px; }
.nf-wk-h { padding: 8px 10px; border-bottom: 1px solid var(--line); border-left: 1px solid var(--line); display: grid; background: color-mix(in srgb, var(--sunk) 50%, var(--surface)); } .nf-wk-h.corner { border-left: 0; font-size: .78rem; font-weight: 700; color: var(--muted); align-content: center; }
.nf-wk-h b { font-size: .84rem; } .nf-wk-h small { color: var(--muted); font-size: .76rem; } .nf-wk-h.today { box-shadow: inset 0 -2px 0 var(--accent); } .nf-wk-h.today b { color: var(--accent-ink); }
.nf-wk-crew { display: flex; align-items: flex-start; gap: 8px; padding: 10px; border-bottom: 1px solid var(--line); } .nf-wk-crew b { display: block; font-size: .86rem; } .nf-wk-crew small { color: var(--muted); font-size: .76rem; } .nf-wk-crew > .nf-ic { width: 26px; height: 26px; padding: 4px; color: var(--muted); }
.nf-wk-cell { min-height: 92px; padding: 6px; display: grid; gap: 6px; align-content: start; border-bottom: 1px solid var(--line); border-left: 1px solid var(--line); transition: background .12s; } .nf-wk-cell.today { background: color-mix(in srgb, var(--accent) 6%, transparent); } .nf-wk-cell.past { background: color-mix(in srgb, var(--sunk) 35%, transparent); }
.nf-wk-cell.over, .nf-tray.over { background: color-mix(in srgb, var(--accent) 16%, transparent); outline: 2px dashed var(--accent); outline-offset: -3px; }
.nf-wchip { display: grid; gap: 1px; text-align: left; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); border-left: 3px solid var(--nf-info); background: var(--surface); color: var(--fg); font-size: .78rem; cursor: grab; min-width: 0; box-shadow: var(--nf-shadow); }
.nf-wchip b { display: flex; align-items: center; gap: 4px; font-size: .78rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; } .nf-wchip small { color: var(--muted); font-size: .72rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .nf-wchip .nf-ic { width: 13px; height: 13px; color: var(--out); flex: none; }
.nf-wchip.s-confirmed { border-left-color: var(--accent); } .nf-wchip.s-inprog { border-left-color: var(--nf-teal); } .nf-wchip.s-done { border-left-color: var(--ok); opacity: .6; cursor: pointer; } .nf-wchip.s-unscheduled { border-left-color: var(--low); }
.nf-wchip.bad { border-color: color-mix(in srgb, var(--out) 55%, var(--line)); border-left-color: var(--out); } .nf-wchip.drag { opacity: .4; } .nf-wchip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; } .nf-wchip:hover { border-color: var(--muted); }
.nf-tray { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 8px; min-height: 60px; padding: 4px; border-radius: 10px; margin-bottom: 8px; }
/* lead sources */
.nf-srcbar { display: grid; grid-template-columns: minmax(40px, 1fr) auto 36px; gap: 8px; align-items: center; } .nf-srcbar .nf-bar { height: 8px; } .nf-srcbar small { color: var(--muted); font-size: .76rem; text-align: right; }
/* duplicates */
.nf-dupes:empty { display: none; } .nf-dupes { margin: 4px 0 8px; } .nf-dupe-list { margin: 6px 0 0; padding-left: 16px; display: grid; gap: 4px; } .nf-dupe-list small { color: var(--muted); }
/* v87: live data */
.nf-live { background: color-mix(in srgb, var(--ok) 14%, var(--surface)); color: var(--ok); }
.nf-mode button { height: 32px; padding: 0 10px; font-size: .82rem; }
.nf-pick { display: grid; gap: 6px; margin: 10px 0; max-height: 50vh; overflow: auto; } .nf-pick-i { display: grid; gap: 2px; text-align: left; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--fg); } .nf-pick-i small { color: var(--muted); font-size: .8rem; } .nf-pick-i:hover { border-color: var(--muted); }
.nf-chip.gone { color: var(--out); }
/* v91: live jobs, stages, crew week, crew phone view */
.nf-chip.st-done { background: color-mix(in srgb, var(--ok) 14%, var(--surface)); color: var(--ok); } .nf-chip.st-inprog { background: color-mix(in srgb, var(--accent) 16%, var(--surface)); } .nf-chip.st-booked { background: color-mix(in srgb, var(--nf-info) 14%, var(--surface)); } .nf-chip.st-open { border: 1px dashed var(--line); background: none; }
.nf-stlist { display: grid; gap: 10px; } .nf-st { display: grid; gap: 6px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; } .nf-st.done { background: color-mix(in srgb, var(--ok) 5%, var(--surface)); }
.nf-st-h { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; } .nf-st > small { color: var(--muted); font-size: .84rem; } .nf-st-a { display: flex; gap: 6px; flex-wrap: wrap; }
.nf-st-cks { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; } .nf-st-cks li { display: flex; align-items: center; gap: 6px; font-size: .86rem; } .nf-st-cks li .nf-ic { width: 15px; height: 15px; color: var(--muted); } .nf-st-cks li.ok .nf-ic { color: var(--ok); } .nf-st-cks small { color: var(--muted); }
.nf-wchip.other { border-left-color: var(--line); background: color-mix(in srgb, var(--sunk) 60%, var(--surface)); color: var(--muted); cursor: default; box-shadow: none; }
.nf-phone { display: grid; gap: 12px; max-width: 420px; } .nf-pcard { display: grid; gap: 8px; padding: 14px; border: 1px solid var(--line); border-radius: 16px; background: var(--surface); box-shadow: var(--nf-shadow); } .nf-pcard.now { border-color: var(--accent); }
.nf-pc-h { display: flex; justify-content: space-between; align-items: center; } .nf-pc-h small { font-weight: 700; color: var(--muted); text-transform: uppercase; font-size: .74rem; letter-spacing: .04em; } .nf-pc-t { font-size: 1.05rem; }
.nf-pc-rows { display: grid; gap: 6px; } .nf-pc-rows > * { display: flex; align-items: flex-start; gap: 8px; color: var(--fg); text-decoration: none; font-size: .92rem; } .nf-pc-rows a { color: var(--accent-ink); font-weight: 600; } .nf-pc-rows .nf-ic { width: 17px; height: 17px; flex: none; margin-top: 2px; color: var(--muted); }
.nf-pc-ok { margin: 0; color: var(--ok); font-weight: 600; font-size: .88rem; } .nf-pc-cks { display: grid; gap: 6px; } .nf-pc-ck { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 10px; background: var(--sunk); } .nf-pc-ck span { flex: 1; font-weight: 600; font-size: .9rem; } .nf-pc-ck.ok { color: var(--ok); } .nf-pc-ck .nf-ic { width: 16px; height: 16px; }
.nf-pc-a { display: flex; gap: 8px; } .nf-pc-a .nf-btn { flex: 1; justify-content: center; } .nf-booknote { display: grid; gap: 8px; }
.nf-ckpick { display: grid; gap: 2px; max-height: 42vh; overflow: auto; margin: 8px 0; border: 1px solid var(--line); border-radius: 10px; padding: 4px 10px; } .nf-ckrow { align-items: flex-start; padding: 8px 0; border-bottom: 1px solid var(--line); margin: 0; } .nf-ckrow:last-child { border-bottom: 0; } .nf-ckrow span { display: grid; gap: 2px; } .nf-ckrow small { color: var(--muted); font-size: .8rem; }
.nf-lib-cks li { align-items: flex-start; } .nf-lib-cks li > div { display: grid; gap: 2px; justify-items: start; } .nf-lib-cks small { color: var(--muted); font-size: .8rem; } .nf-lib-none { margin: 8px 0 0; font-size: .86rem; } .nf-srcx { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 12px; } .nf-srcx p { margin: 0 6px 0 0; font-size: .84rem; }
.nf-flag { grid-template-columns: 34px minmax(0, 1fr) auto; } @media (max-width: 760px) { .nf-flag .nf-seg { grid-column: 2; } }
`;

// ---------- entry ----------
let loading = null, lastView = null;
export function renderNewFeature(view, ctx) {
  C = ctx; lastView = view; IXL = null;
  asgSyncSoon();
  { const t = C.takeTarget && C.takeTarget(); if (t) { ui.mode = "live"; ui.ltab = "ljobs"; ui.stack = t.jobId && jbById(t.jobId) ? [{ type: "ljob", id: t.jobId }, { type: "lstage", id: t.id }] : [{ type: "lstage", id: t.id }]; } }
  if (!document.getElementById("nf-style")) { const st = document.createElement("style"); st.id = "nf-style"; st.textContent = CSS; document.head.append(st); }
  const mount = () => { view.replaceChildren(); root = h("div", { class: "nf" }); view.append(root); draw(); };
  if (!ui.mode) { let m = null; try { m = localStorage.getItem("nf-mode"); } catch (e) { /* private mode */ } ui.mode = C.fb && m !== "sandbox" ? "live" : "sandbox"; }
  if (ui.mode === "live" && C.fb) return mount();   // live screens don't need the sandbox data
  if (db) return mount();
  fill(view, h("p", { class: "note", text: "Loading the sandbox…" }));
  loading = loading || load().then((d) => { db = d && d.v === 5 ? migrate(d) : null; if (!db) { fill(view, h("p", { class: "note", text: "Making 1,000 test clients… (first time only)" })); return new Promise((r) => setTimeout(r, 30)).then(() => { db = fullSample(); save(); }); } });
  loading.then(() => { if (view.isConnected || !root) mount(); });
}
export const _test = { A, seed, bulk, margins: () => { const b = {}; db.jobs.filter((j) => j.status === "complete").forEach((j) => { const c = db.time.filter((t) => t.jobId === j.id).reduce((n, t) => n + t.hours * t.rate, 0) + db.materials.filter((m) => m.jobId === j.id).reduce((n, m) => n + (m.kind === "issue" ? 1 : -1) * m.qty * m.unitCost, 0), bud = A.jobBudget(db, j), k = bud ? Math.floor(100 * (bud - c) / bud / 10) * 10 : "x"; b[k] = (b[k] || 0) + 1; }); return b; }, size: () => JSON.stringify(db || {}).length, counts: () => db && Object.fromEntries(["clients", "properties", "requests", "quotes", "jobs", "visits", "invoices", "payments", "time", "materials"].map((k) => [k, db[k].length])), syncPlan, syncApply, runChecks: () => { if (!db) db = seed(); return runChecks(); } };
