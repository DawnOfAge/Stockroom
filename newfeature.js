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
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const $m = (n) => (n == null ? "—" : C.money(n));
const clone = (o) => JSON.parse(JSON.stringify(o));
const nid = (p) => p + "_" + Math.random().toString(36).slice(2, 9);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const addDays = (k, n) => { const d = new Date(k + "T12:00:00"); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const fmtD = (k) => (k ? new Date(k + "T12:00:00").toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" }) : "Not scheduled");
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
   jobber      { payload, index{ "account:type:id": localId }, snap{ key: lastSyncedFields }, runs[] }   */

// ---------- quote math ----------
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
function defaultSettings() {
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
  defs.forEach((x) => { if (!d.catalog.some((c) => c.id === x.id || c.name === x.name)) d.catalog.push(x); }); return d; }
const workTypesFor = (st, name) => { const n = String(name || "").toLowerCase(); return st.workTypes.filter((w) => w.match.some((k) => k && n.includes(String(k).toLowerCase()))); };
// Stages the lines call for, in stage-library order, each once. Lines with quantity or total 0 add nothing.
function stagePlan(st, lines) {
  const want = new Map(), live = lines.filter((l) => l.qty !== 0 && lineTotal(l) !== 0);
  live.forEach((l) => workTypesFor(st, l.name).forEach((w) => w.stages.forEach((id) => { if (!want.has(id)) want.set(id, []); if (!want.get(id).includes(l.name)) want.get(id).push(l.name); })));
  if (!want.size && live.length && st.fallback) want.set(st.fallback, live.map((l) => l.name));
  return st.stages.filter((x) => want.has(x.id)).map((def) => ({ def, from: want.get(def.id) }));
}
const stagesOf = (s, jobId) => s.visits.filter((x) => x.jobId === jobId).sort((a, b) => (a.order ?? 500) - (b.order ?? 500) || (a.date || "9").localeCompare(b.date || "9"));
const whoAmI = () => (C && C.me && C.me.name) || "You";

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
  approveQuote(s, q, { signature, acceptedIds, depositPct }) {
    if (q.status !== "sent" && q.status !== "changes") throw new Error("Send the quote before it's approved.");
    const v = curVersion(q); const lines = clone(v.lines).map((l) => Object.assign(l, { accepted: !l.optional || acceptedIds.includes(l.id) }));
    const sums = quoteSums(lines, true); const pct = Number(depositPct) || 0;
    q.approved = Object.freeze({ v: v.v, at: Date.now(), lines, ...sums, signature: { name: signature, at: Date.now() }, deposit: { pct, amount: r2(sums.total * pct / 100) } });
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
  approveCO(s, co, signature) { if (co.status !== "draft") throw new Error("Already approved."); co.status = "approved"; co.approvedAt = Date.now(); co.signature = signature; audit(s, "changeOrder", co.id, `Change order #${co.number} approved by ${signature}`); const j = s.jobs.find((x) => x.id === co.jobId); if (j) A.buildStages(s, j); },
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
    const left = v.checklist.filter((c) => !c.done).length; if (left && !force) throw new Error(`${left} checklist item${left === 1 ? " is" : "s are"} still open.`);
    v.completedAt = Date.now(); audit(s, "visit", v.id, `Stage "${v.name}" completed${left ? ` with ${left} checklist item${left === 1 ? "" : "s"} open` : ""}. The job stays open until you complete it.`);
  },
  completeJob(s, j) { j.status = "complete"; j.completedAt = Date.now(); audit(s, "job", j.id, `${jLabel(j)} marked complete`); },
  readyForInvoicing(s, j) { j.readyForInvoicing = { at: Date.now(), by: (C && C.me && C.me.name) || "You" }; audit(s, "job", j.id, `${jLabel(j)} handed off: ready for invoicing (nothing sent)`); },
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
  const s = { v: 4, settings: Object.assign(defaultSettings(), { materials: defaultMaterials() }), company: COMPANY, counters: { quote: 200, job: 0, inv: 0, co: 0 }, crews: crews.length >= 2 ? crews : [{ id: "c1", name: "Crew A" }, { id: "c2", name: "Concrete Crew" }],
    clients: [], properties: [], requests: [], quotes: [], jobs: [], changeOrders: [], visits: [], time: [], materials: [], invoices: [], payments: [], audit: [],
    catalog: defaultCatalog(),
    jobber: { payload: jobberSample(), index: {}, snap: {}, runs: [] } };
  db = s;   // the workflow functions read the store being built (callers keep or restore db)
  syncApply(s, syncPlan(s));   // Gina came in from Jobber
  // A client made in Stockroom, with a job in progress (shows visits, labour, materials, billing).
  const cl = { id: "cl_north", company: COMPANY, name: "Northside Property Mgmt (sample)", phone: "613-555-0199", email: "office@northside.example", billing: { street: "200 Bank St, Suite 4", city: "Ottawa", postal: "K2P 1X1" } };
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
  v1.checklist.forEach((c, i) => A.tick(s, v1, i, true, "Sample Foreman")); A.completeStage(s, v1);
  Object.assign(stg[1], { date: addDays(today(), 1), crewId: (s.crews[1] || s.crews[0]).id });
  Object.assign(stg[2], { date: addDays(today(), 2), crewId: s.crews[0].id, arrival: "7:30–8:00 a.m." }); A.tick(s, stg[2], 0, true, "Office");
  [["Sample Foreman", 34], ["Sample Labourer", 24]].forEach(([n, rate]) => s.time.push({ id: nid("t"), employee: n, rate, jobId: job.id, visitId: v1.id, date: v1.date, hours: 8 }));
  s.materials.push({ id: nid("m"), jobId: job.id, visitId: v1.id, kind: "issue", item: "Pier bracket kit", qty: 6, unitCost: 610, at: Date.now() - 864e5 * 6 }, { id: nid("m"), jobId: job.id, visitId: v1.id, kind: "issue", item: "Hydraulic cement (bag)", qty: 5, unitCost: 22.5, at: Date.now() - 864e5 * 6 }, { id: nid("m"), jobId: job.id, visitId: v1.id, kind: "return", item: "Hydraulic cement (bag)", qty: 1, unitCost: 22.5, at: Date.now() - 864e5 * 5 });
  job.photos.push({ stage: "Before", label: "NE corner" }, { stage: "During", label: "Piers 1–3" });
  const inv = A.createInvoice(s, { jobIds: [job.id], kind: "progress", pct: 40, applyDeposit: true }); A.issueInvoice(s, inv);
  // A request nobody has quoted yet, at Gina's rental (a quote isn't required: it can go straight to a job).
  const g = s.clients.find((c) => c.name.startsWith("Gina")), rental = s.properties.find((p) => p.clientId === g.id && p.label === "Rental");
  s.requests.push({ id: "rq_gina2", company: COMPANY, clientId: g.id, propertyId: rental.id, issue: "New hairline crack by the rear window", photos: ["Rear wall crack"], assessment: null, status: "new", created: [] });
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
  const used = new Set(), realNow = Date.now; let clock = realNow();
  Date.now = () => clock;
  try {
    plans.forEach(({ kind, off }) => {
      let d = addDays(t0, -off); clock = at(d, int(8, 16));
      const step = (n) => { d = addDays(d, n); if (d > t0) d = t0; clock = at(d, int(8, 17)); };
      const company = chance(0.1); let first, last; do { first = pick(FIRST); last = pick(LAST); } while (!company && used.has(first + last) && used.size < FIRST.length * LAST.length); used.add(first + last); const plain = (x) => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");
      const name = company ? pick([`${last} Property Management`, `${last} Holdings`, `${pick(STREETS)} Condominium Corp. ${int(100, 999)}`, `${last} Rentals`]) : `${first} ${last}`;
      const addr = () => `${int(10, 2999)} ${pick(STREETS)} ${pick(SUF)}`, city = pick(CITIES);
      const cl = { id: nid("cl"), company: COMPANY, name, phone: `613-555-01${String(int(0, 99)).padStart(2, "0")}`, email: `${company ? plain(last) + ".office" : plain(first) + "." + plain(last)}@example.com`, billing: { street: chance(0.15) ? `PO Box ${int(10, 900)}` : "", city, postal: `K${int(1, 4)}${pick("ABCEGHJKLMNPRSTVXY")} ${int(1, 9)}${pick("ABCEGHJKLMNPRSTVXY")}${int(1, 9)}` }, bulk: true };
      s.clients.push(cl);
      const props = Array.from({ length: company ? int(1, 3) : chance(0.1) ? 2 : 1 }, (_, i) => ({ id: nid("pr"), company: COMPANY, clientId: cl.id, label: company ? `Building ${"ABC"[i]}` : ["Home", "Rental", "Cottage"][i], street: addr(), city: i ? pick(CITIES) : city, access: pick(ACCESS) }));
      if (!cl.billing.street) cl.billing.street = props[0].street;
      s.properties.push(...props);
      const p = pick(props), sd = pick(SIDES), main = pkPick(), second = chance(0.25) ? pkPick(main) : null;
      const lines = PK[main].lines(sd).concat(second ? PK[second].lines(pick(SIDES)) : []);
      if (chance(0.25)) { const o = PK[pkPick(main)].lines(pick(SIDES))[0]; o.optional = true; lines.push(o); }
      const rq = { id: nid("rq"), company: COMPANY, clientId: cl.id, propertyId: p.id, issue: PK[main].issue(sd), photos: chance(0.6) ? ["Client photo"] : [], assessment: null, status: "new", created: [] };
      s.requests.push(rq);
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
          if (i < k) { clock = at(x.date, 15); x.checklist.forEach((c, n) => A.tick(s, x, n, true, jcrew.name)); A.completeStage(s, x);
            EMP.slice().sort(() => R() - 0.5).slice(0, int(2, 3)).forEach(([e, rate]) => s.time.push({ id: nid("t"), employee: e, rate, jobId: j.id, visitId: x.id, date: x.date, hours: int(6, 10) })); }
          else if (i === k && x.date && x.date <= t0) x.checklist.slice(0, int(1, Math.max(1, x.checklist.length - 1))).forEach((c, n) => A.tick(s, x, n, true, jcrew.name));
        });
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
        if (done && lastDone) { d = lastDone.date; clock = at(d, 16); j.checklist.forEach((c) => { c.by = jcrew.name; c.at = clock; }); j.photos.push({ stage: "Before", label: "Site" }, { stage: "After", label: "Finished" }); A.completeJob(s, j); step(int(0, 2)); A.readyForInvoicing(s, j); }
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
const recLabel = (type, x) => type === "quotes" ? qLabel(x) : type === "jobs" ? jLabel(x) + " · " + x.title : type === "invoices" ? iLabel(x) : type === "requests" ? "Request · " + (x.issue.length > 56 ? x.issue.slice(0, 54) + "…" : x.issue) : type === "visits" ? "Visit · " + fmtD(x.date) : type === "changeOrders" ? `Change order #${x.number}` : type === "properties" ? x.label + " · " + x.street : type === "clients" ? x.name : type;
const short = (type, x) => !x ? "…" : type === "clients" ? x.name : type === "properties" ? x.label : type === "requests" ? "Request" : type === "quotes" ? qLabel(x) : type === "jobs" ? jLabel(x) : type === "visits" ? x.name || "Stage" : type === "invoices" ? iLabel(x) : `Change order #${x.number}`;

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
  db: '<ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v13c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-13M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>',
};
const ico = (k, cls) => { const s = el("span", "nf-ic" + (cls ? " " + cls : "")); s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k] || ""}</svg>`; return s; };
const TYPE = { clients: ["Client", "user"], properties: ["Property", "home"], requests: ["Request", "inbox"], quotes: ["Quote", "file"], jobs: ["Job", "brief"], visits: ["Stage", "layers"], invoices: ["Invoice", "receipt"], changeOrders: ["Change order", "swap"] };
const TABS = [["clients", "Clients", "users"], ["pipeline", "Pipeline", "columns"], ["jobsTab", "Jobs", "brief"], ["schedule", "Schedule", "calendar"], ["settings", "Settings", "gear"], ["sync", "Jobber sync", "refresh"], ["checks", "Checks", "check"], ["plan", "Plan", "map"], ["log", "Activity", "clock"]];
const BADGE = { draft: ["neutral", "Draft"], sent: ["info", "Awaiting response"], changes: ["warn", "Changes requested"], approved: ["ok", "Approved"], converted: ["ok", "Converted"], new: ["info", "New"],
  open: ["accent", "Active"], complete: ["ok", "Completed"], closed: ["neutral", "Archived"], scheduled: ["info", "Scheduled"], confirmed: ["accent", "Confirmed"], done: ["ok", "Completed"], inprog: ["accent", "In progress"], unscheduled: ["warn", "Unscheduled"],
  issued: ["warn", "Awaiting payment"], paid: ["ok", "Paid"], invdraft: ["neutral", "Draft"], covered: ["ok", "Covered by deposit"], ready: ["warn", "Ready to invoice"], recurring: ["neutral", "Recurring"], jobber: ["neutral", "From Jobber"], codraft: ["neutral", "Awaiting approval"], merged: ["info", "Merged into job"] };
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
  const asSel = h("select", { class: "nf-select", "aria-label": "View as", onchange: (e) => { ui.as = e.target.value; ui.stack = []; if (ui.as === "office") ui.tab = "clients"; draw(); } },
    h("option", { value: "office", selected: office() }, "Office view"), ...db.crews.map((c) => h("option", { value: c.id, selected: ui.as === c.id }, "Crew view · " + c.name)));
  root.append(h("div", { class: "nf-top" },
    h("div", { class: "nf-top-row" }, h("div", { class: "nf-brand" }, el("span", "nf-logo", "W"), h("div", {}, el("b", null, "Workflow"), el("small", null, "Clients, quotes, jobs and billing"))),
      h("div", { class: "nf-top-acts" }, el("span", "nf-sandbox", "Sandbox · sample data on this device"), asSel,
        btn("Reset", () => { if (!confirm("Put the sample data back? Everything you did in the sandbox is cleared.")) return; db = fullSample(); save(); ui = { tab: "clients", stack: [], as: "office" }; draw(); C.toast("Sample data reset: 1,000 test clients"); }, "ghost", { icon: "refresh" }))),
    office() ? h("nav", { class: "nf-nav" }, ...TABS.map(([k, l, i]) => h("button", { class: "nf-nav-i" + (ui.tab === k ? " on" : ""), type: "button", onclick: () => tab(k) }, ico(i), el("span", null, l)))) : null));
  const body = h("div", { class: "nf-body" }); root.append(body);
  const top = ui.stack[ui.stack.length - 1];
  if (top) { body.append(crumbs()); const x = get(top.type, top.id); if (!x) { body.append(empty("info", "Not found", "That record isn't here any more.")); return; }
    ({ clients: clientPage, properties: propertyPage, requests: requestPage, quotes: quotePage, jobs: jobPage, visits: visitPage, invoices: invoicePage, changeOrders: coPage }[top.type])(body, x); return; }
  if (!office()) return crewHome(body);
  ({ clients: clientsTab, pipeline: pipelineTab, jobsTab: jobsTab, schedule: scheduleTab, settings: settingsTab, sync: syncTab, checks: checksTab, plan: planTab, log: logTab }[ui.tab])(body);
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
    const list = db.clients.filter((c) => (ui.cf === "all" || states.get(c.id) === ui.cf) && (!q || hay.get(c.id).includes(q))).sort((a, b) => a.name.localeCompare(b.name));
    const shown = list.slice(0, ui.cn);
    box.replaceChildren(list.length ? table([{ l: "Client" }, { l: "Properties", cls: "hide-sm" }, { l: "Status" }, { l: "Jobs", cls: "num hide-sm" }, { l: "Outstanding", cls: "num hide-sm" }, { l: "", cls: "chev" }],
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
    [panel("Billing", { icon: "receipt", sub: "Invoices go here. Work addresses are kept per property.", action: btn("Edit", () => editClient(c), "ghost") }, kv([["Bill to", [c.billing.street, c.billing.city, c.billing.postal].filter(Boolean).join(", ") || "—"], ["Phone", c.phone], ["Email", c.email]])),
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
  const done = r.created.length > 0;
  v.append(recHead({ type: "requests", title: r.issue, badges: [badge(r.status)], sub: where(r),
    actions: done ? [] : [btn("Go straight to a job", () => run(() => { const j = A.requestToJob(db, r); ui.stack.push({ type: "jobs", id: j.id }); }), "secondary"), btn("Create quote", () => run(() => { const q = A.requestToQuote(db, r); ui.stack.push({ type: "quotes", id: q.id }); }), "primary", { icon: "file" })] }));
  v.append(layout([
    panel("Details", { icon: "inbox" }, kv([["Issue", r.issue], ["Assessment", r.assessment ? `${fmtD(r.assessment.date)} · ${r.assessment.window} · ${crewName(r.assessment.crewId)}` : "None booked"], ["Status", done ? "Converted. This request stays linked to what it became." : "Waiting for the next step"]])),
    panel("Photos", { icon: "camera", sub: `${(r.photos || []).length} from the client` }, (r.photos || []).length ? h("div", { class: "nf-photos" }, ...r.photos.map((x) => h("figure", {}, el("div", "nf-shot"), el("figcaption", null, x)))) : el("p", "nf-muted", "No photos.")),
    !done ? panel("Next step", { icon: "chev" }, h("div", { class: "nf-choices" },
      h("button", { class: "nf-choice", type: "button", onclick: () => run(() => { const q = A.requestToQuote(db, r); ui.stack.push({ type: "quotes", id: q.id }); }) }, ico("file", "t-quotes"), el("b", null, "Create a quote"), el("small", null, "Price it, send it, get it approved and signed.")),
      h("button", { class: "nf-choice", type: "button", onclick: () => run(() => { const j = A.requestToJob(db, r); ui.stack.push({ type: "jobs", id: j.id }); }) }, ico("brief", "t-jobs"), el("b", null, "Go straight to a job"), el("small", null, "For small or urgent work. A quote isn't required.")))) : null],
    [tracker("requests", r), sideClient(r), sideActivity([r.id])]));
}

// ----- Quote
function lineRows(lines, approved) {
  return lines.map((l) => ({ cls: l.optional && approved && !l.accepted ? "muted" : "", cells: [cellMain(l.name, [l.desc, l.optional ? (approved ? (l.accepted ? "Optional · accepted" : "Optional · declined") : "Optional") : "", l.qty === 0 ? "Removed (quantity 0)" : "", l.srcCoNo ? `From change order #${l.srcCoNo}` : ""].filter(Boolean).join(" · ")),
    l.qty == null ? "—" : String(l.qty), l.unit == null ? "—" : $m(l.unit), h("b", {}, lineTotal(l) == null ? "—" : $m(lineTotal(l)))] }));
}
const LINE_COLS = [{ l: "Item" }, { l: "Qty", cls: "num" }, { l: "Unit price", cls: "num hide-sm" }, { l: "Total", cls: "num" }];
const LINE_TPL = "minmax(0,1fr) 70px 120px 120px";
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
  if (q.status === "sent") acts.push(btn("Changes requested", () => { const n = prompt("What changes did the client ask for?"); if (n) run(() => A.requestChanges(db, q, n)); }, "secondary"), btn("Mark approved", () => approveSheet(q), "primary", { icon: "check" }));
  if (q.status === "approved") { if (!dep) acts.push(btn("Record deposit", () => run(() => A.recordDeposit(db, q, q.approved.deposit.amount)), "secondary", { icon: "dollar" })); acts.push(btn("Convert to jobs", () => convertSheet(q), "primary", { icon: "brief" })); }
  v.append(recHead({ type: "quotes", title: qLabel(q), eyebrow: q.source ? "Quote · synced from Jobber" : "Quote", badges: [badge(q.status), el("span", "nf-ver", q.approved ? `v${q.approved.v} approved` : `v${ver.v}`)], sub: where(q), actions: acts,
    kpis: [["Total", $m(sums.total)], ["Subtotal", $m(sums.subtotal)], ["Deposit", q.approved ? `${$m(q.approved.deposit.amount)}` : "—", q.approved ? `${q.approved.deposit.pct}% · ${dep ? "received" : "not received"}` : null, q.approved && !dep ? "warn" : ""], ["Jobs created", String(q.jobIds.length)]] }));
  const main = [];
  if (q.status === "changes" && q.changeNote) main.push(callout("warn", "msg", el("b", null, "Client asked for changes"), el("p", null, q.changeNote)));
  main.push(panel("Line items", { icon: "file", sub: q.approved ? `Approved version v${q.approved.v}. Locked: prices stay as approved even if the catalog changes.` : `Draft version v${ver.v}`, action: q.approved ? h("span", { class: "nf-lock" }, ico("lock"), "Locked") : null },
    shown.length ? table(LINE_COLS, lineRows(shown, !!q.approved), LINE_TPL) : empty("file", "No line items yet", "Add items from the catalog.", btn("Edit lines", () => editQuoteLines(q), "primary", { icon: "plus" })),
    shown.length ? totals([["Subtotal", $m(sums.subtotal)], [`Tax (${TAX}%)`, $m(sums.tax)], ["Total", $m(sums.total), "grand"]]) : null));
  main.push(matsPanel(q.approved ? q.approved.lines.filter((l) => !l.optional || l.accepted) : ver.lines, null, (q.approved || quoteSums(ver.lines)).subtotal));
  if (q.approved) main.push(panel("Approval", { icon: "check" }, h("div", { class: "nf-sign" }, h("div", { class: "nf-sig" }, el("span", "nf-sig-name", q.approved.signature.name), el("small", null, "Signed " + fmtW(q.approved.signature.at))),
    kv([["Accepted options", q.approved.lines.filter((l) => l.optional && l.accepted).map((l) => l.name).join(", ") || "None"], ["Declined options", q.approved.lines.filter((l) => l.optional && !l.accepted).map((l) => l.name).join(", ") || "None"], ["Deposit required", `${q.approved.deposit.pct}% · ${$m(q.approved.deposit.amount)}`], ["Deposit received", dep ? `${$m(dep.p.amount)} on ${fmtW(dep.p.at)} · ${$m(dep.left)} not applied yet` : "Not yet"]])),
    q.status === "converted" ? callout("info", "info", el("p", null, "Converted. This quote can't be changed; new scope goes on a change order from the job.")) : null));
  v.append(layout(main, [tracker("quotes", q), panel("Versions", { icon: "clock" }, h("ol", { class: "nf-feed" }, ...q.versions.slice().reverse().map((x) => h("li", {}, el("span", null, `Version ${x.v}${q.approved && q.approved.v === x.v ? " · approved" : ""}${x.from ? " · from Jobber" : ""}`), el("small", null, `${x.lines.length} lines · ${$m(quoteSums(x.lines).total)} · ${fmtW(x.at)}`))))), sideClient(q), sideActivity([q.id])]));
}

// ----- Job
function jobPage(v, j) {
  const vs = stagesOf(db, j.id);
  const cos = db.changeOrders.filter((c) => c.jobId === j.id), budget = A.jobBudget(db, j), billed = A.jobBilled(db, j);
  const tm = db.time.filter((t) => t.jobId === j.id), lab = r2(tm.reduce((n, t) => n + t.hours * t.rate, 0));
  const mat = db.materials.filter((m) => m.jobId === j.id), matCost = r2(mat.reduce((n, m) => n + (m.kind === "issue" ? 1 : -1) * m.qty * m.unitCost, 0));
  const done = vs.filter((x) => x.completedAt).length, margin = budget && (lab || matCost) ? Math.round(100 * (budget - lab - matCost) / budget) : null;
  const invs = db.invoices.filter((i) => i.jobIds.includes(j.id)), dep = j.quoteId && A.depositLeft(db, j.quoteId);
  const completeBtn = j.status === "open" ? btn("Complete job", () => { if (!(vs.length && vs.every((x) => x.completedAt)) && !confirm("Some stages aren't completed. Complete the job anyway?")) return; if (!j.checklist.every((c) => c.by) && !confirm("The closeout checklist isn't signed off. Complete anyway?")) return; run(() => A.completeJob(db, j)); }, "ghost", { icon: "check" }) : null;
  v.append(recHead({ type: "jobs", title: j.title, eyebrow: `${jLabel(j)} · internal number`, badges: [badge(j.status), j.readyForInvoicing && billed < budget ? badge("ready") : null, j.kind === "recurring" ? badge("recurring") : null, j.source ? badge("jobber") : null], sub: where(j),
    actions: [completeBtn, btn("Add stage", () => stageSheet(j), "secondary", { icon: "layers" }), btn("New invoice", () => invoiceSheet(j), "primary", { icon: "receipt" })],
    kpis: [["Contract value", $m(budget), cos.some((c) => c.status !== "draft") ? "incl. change orders" : null], ["Stages", `${done} of ${vs.length}`, vs.length && done < vs.length ? (vs.find((x) => !x.completedAt) || {}).name + " next" : null], ["Invoiced", $m(billed), budget ? Math.round(100 * billed / budget) + "% of contract" : null], ["Margin so far", margin == null ? "—" : margin + "%", margin == null ? "no costs yet" : `${$m(budget - lab - matCost)} profit`, margin != null && margin < 30 ? "warn" : margin != null ? "ok" : ""]] }));
  const scope = panel("Scope", { icon: "file", sub: (j.quoteId ? "Copied from the approved quote. Prices are as sold." : "Job lines") + (j.lines.some((l) => l.srcCoId) ? " Includes merged change orders." : ""), action: btn("Change order", () => coSheet(j), "ghost", { icon: "plus" }) },
    j.lines.length ? table(LINE_COLS, lineRows(j.lines, false), LINE_TPL, { foot: ["Job lines", "", "", $m(j.lines.reduce((n, l) => n + (lineTotal(l) || 0), 0))] }) : el("p", "nf-muted", "No lines."),
    ...cos.map((co) => co.status === "merged"
      ? h("div", { class: "nf-sub merged" }, h("div", { class: "nf-sub-h" }, ico("swap", "t-changeOrders"), h("button", { type: "button", class: "nf-link", onclick: () => go({ type: "changeOrders", id: co.id }) }, `Change order #${co.number}`), badge("merged"), el("small", "nf-muted", `${co.lines.length} line${co.lines.length === 1 ? "" : "s"} · ${$m(co.lines.reduce((n, l) => n + (lineTotal(l) || 0), 0))} · ${fmtW(co.mergedAt)}`), btn("Undo merge", () => run(() => A.unmergeCO(db, co)), "ghost")))
      : h("div", { class: "nf-sub" }, h("div", { class: "nf-sub-h" }, ico("swap", "t-changeOrders"), h("button", { type: "button", class: "nf-link", onclick: () => go({ type: "changeOrders", id: co.id }) }, `Change order #${co.number}`), badge(co.status === "approved" ? "approved" : "codraft"),
          co.status === "draft" ? btn("Mark approved", () => { const n = prompt("Client's name as signed"); if (n) run(() => A.approveCO(db, co, n)); }, "secondary") : btn("Merge into job lines", () => mergeAsk(co), "secondary", { icon: "swap" })),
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
    h("div", { class: "nf-checklist" }, ...j.checklist.map((c) => h("label", { class: "nf-chk-row" + (c.by ? " on" : "") }, h("input", { type: "checkbox", checked: !!c.by, onchange: (e) => { c.by = e.target.checked ? ((C.me && C.me.name) || "You") : null; c.at = e.target.checked ? Date.now() : null; save(); draw(); } }), h("span", {}, el("b", null, c.t), c.by ? el("small", null, `Signed off by ${c.by} · ${fmtW(c.at)}`) : el("small", null, "Not signed off"))))));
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
  v.append(layout([scope, visits, costing, matsPanel(j.lines.concat(...cos.filter((c) => c.status === "approved").map((c) => c.lines)), mat, budget), closeout, comms, billing], [tracker("jobs", j), sideClient(j), sideActivity([j.id, ...vs.map((x) => x.id), ...invs.map((i) => i.id), ...cos.map((c) => c.id)])]));
}
// Client-facing text: property and time window only. No internal job number, notes, prices or margins.
const clientMsg = (j, x) => { const p = get("properties", j.propertyId) || {}, c = get("clients", j.clientId) || {}; return `Hi ${String(c.name || "").split(" ")[0]}, ProCore Foundation Repair is booked at ${p.street} on ${fmtD(x.date)}. Our crew will arrive between ${String(x.arrival || "").replace(/\.$/, "")}. Reply to this message if you need to change it.`; };

function visitPage(v, x) {
  const j = get("jobs", x.jobId) || {}, all = stagesOf(db, x.jobId), n = all.findIndex((y) => y.id === x.id) + 1, left = x.checklist.filter((c) => !c.done).length;
  const finish = () => { if (left && !confirm(`${left} checklist item${left === 1 ? " is" : "s are"} still open. Complete the stage anyway?`)) return; run(() => A.completeStage(db, x, true)); };
  v.append(recHead({ type: "visits", title: x.name, eyebrow: `Stage ${n} of ${all.length}${j.number ? " · " + jLabel(j) : ""}`, badges: [badge(visitState(x))], sub: [j.id ? link("jobs", j.id, j.title) : null, ...where(j).slice(1)],
    actions: [!x.confirmedAt && x.date ? btn("Client confirmed", () => run(() => { x.confirmedAt = Date.now(); audit(db, "visit", x.id, `Client confirmed the ${x.name.toLowerCase()} date`); }), "secondary", { icon: "check" }) : null, !x.completedAt ? btn("Complete stage", finish, "primary", { icon: "check" }) : null],
    kpis: [["Date", x.date ? fmtD(x.date) : "Not scheduled"], ["Crew", x.crewId ? crewName(x.crewId) : "Not assigned"], ["Checklist", x.checklist.length ? chkCount(x) : "—", left && x.checklist.length ? `${left} open` : x.checklist.length ? "all done" : null, x.checklist.length && !left ? "ok" : ""], ["Client window", x.arrival || "—"]] }));
  const chk = panel("Checklist", { icon: "list", sub: x.stageId ? "Copied from Settings when the stage was made. Editing Settings won't change it." : "Imported from Jobber: no checklist." },
    x.checklist.length ? h("div", { class: "nf-checklist" }, ...x.checklist.map((c, i) => h("label", { class: "nf-chk-row" + (c.done ? " on" : "") }, h("input", { type: "checkbox", checked: c.done, disabled: !!x.completedAt, onchange: (e) => run(() => A.tick(db, x, i, e.target.checked)) }),
      h("span", {}, el("b", null, c.t), el("small", null, c.done ? `${c.by} · ${fmtW(c.at)}` : "Open"))))) : el("p", "nf-muted", "No checklist on this stage."),
    x.from && x.from.length ? callout("info", "info", el("p", null, "This stage is here because of: " + x.from.join(", "))) : null);
  const date = h("input", { type: "date", value: x.date || "" }), crew = h("select", {}, h("option", { value: "" }, "No crew"), ...db.crews.map((c) => h("option", { value: c.id, selected: c.id === x.crewId }, c.name)));
  const s1 = h("input", { type: "time", value: x.crewStart || "07:00" }), s2 = h("input", { type: "time", value: x.crewEnd || "15:30" });
  v.append(layout([chk, panel("Booking", { icon: "calendar" }, h("div", { class: "nf-form" }, h("label", {}, el("span", null, "Date"), date), h("label", {}, el("span", null, "Crew"), crew), h("label", {}, el("span", null, "On site from"), s1), h("label", {}, el("span", null, "Until"), s2)),
      h("div", { class: "nf-form-a" }, btn("Save booking", () => run(() => { x.date = date.value || null; x.crewId = crew.value; x.crewStart = s1.value; x.crewEnd = s2.value; audit(db, "visit", x.id, `${x.name} booked for ${fmtD(x.date)}`); }), "primary"))),
    j.id && x.date ? panel("Client message", { icon: "msg", sub: "Preview only. Nothing is sent from the sandbox." }, h("div", { class: "nf-msg" }, el("p", null, clientMsg(j, x)))) : null],
    [tracker("visits", x), sideClient(j), sideActivity([x.id])]));
}
function invoicePage(v, i) {
  const b = A.invBalance(db, i), pays = db.payments.filter((p) => p.kind === "payment" && p.applied.some((a) => a.invoiceId === i.id)), c = get("clients", i.clientId) || { billing: {} }, p = get("properties", i.propertyId) || {};
  v.append(recHead({ type: "invoices", title: iLabel(i), eyebrow: `Invoice · ${i.kind === "final" ? "final" : "progress"}${i.source ? " · from Jobber" : ""}`, badges: [badge(invState(i))], sub: where(i),
    actions: [!i.issuedAt ? btn("Issue invoice", () => run(() => A.issueInvoice(db, i)), "primary", { icon: "receipt" }) : null, i.issuedAt && b.due > 0 ? btn("Record payment", () => { const a = prompt("Amount received", String(b.due)); if (a) run(() => A.recordPayment(db, i, Number(a))); }, "primary", { icon: "dollar" }) : null],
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
function mergeAsk(co) {
  const j = get("jobs", co.jobId), total = co.lines.reduce((n, l) => n + (lineTotal(l) || 0), 0);
  if (!confirm(`Merge change order #${co.number} (${$m(total)}) into ${j.title}'s lines?\n\nThe contract value stays ${$m(A.jobBudget(db, j))}. Invoices, payments and deposits don't change. The change order stays on file as the signed record, and you can undo the merge.`)) return;
  run(() => A.mergeCO(db, co)); C.toast(`Change order #${co.number} merged into the job lines`);
}
function coPage(v, co) {
  const j = get("jobs", co.jobId) || {};
  v.append(recHead({ type: "changeOrders", title: `Change order #${co.number}`, badges: [badge(co.status === "merged" ? "merged" : co.status === "approved" ? "approved" : "codraft")], sub: [j.id ? link("jobs", j.id, j.title) : null],
    actions: [co.status === "draft" ? btn("Mark approved", () => { const n = prompt("Client's name as signed"); if (n) run(() => A.approveCO(db, co, n)); }, "primary") : co.status === "approved" ? btn("Merge into job lines", () => mergeAsk(co), "primary", { icon: "swap" }) : btn("Undo merge", () => run(() => A.unmergeCO(db, co)), "secondary")],
    kpis: [["Value", $m(co.lines.reduce((n, l) => n + (lineTotal(l) || 0), 0))], ["Approved", co.approvedAt ? fmtW(co.approvedAt) : "Not yet", co.signature ? "by " + co.signature : null], ["Merged into job", co.mergedAt ? fmtW(co.mergedAt) : "No"]] }),
    co.status === "merged" ? callout("info", "info", el("p", null, "These lines are now part of the job's scope. This change order stays on file as the record of what the client signed, and it no longer counts on its own, so nothing is billed twice.")) : null,
    layout([panel("Lines", { icon: "swap", sub: "New scope. The original quote isn't changed." }, table(LINE_COLS, lineRows(co.lines, false), LINE_TPL))], [tracker("changeOrders", co)]));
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
  const rows = db.jobs.filter((j) => f.status === "all" || j.status === f.status).map((j) => ({ j, ...jobStage(j) }));
  const numOf = (r) => !r.st.length ? "none" : r.i < 0 ? "alldone" : r.i >= 2 ? "3" : String(r.i + 1);
  const count = (k) => rows.filter((r) => numOf(r) === k).length;
  const names = [...new Set(rows.filter((r) => r.cur).map((r) => r.cur.name))].sort((a, b) => (db.settings.stages.findIndex((x) => x.name === a) + 1 || 99) - (db.settings.stages.findIndex((x) => x.name === b) + 1 || 99));
  const list = rows.filter((r) => (f.num === "all" || numOf(r) === f.num) && (f.name === "all" || (r.cur && r.cur.name === f.name)))
    .sort((a, b) => (a.cur && a.cur.date || "9999").localeCompare(b.cur && b.cur.date || "9999") || a.j.number.localeCompare(b.j.number));
  const set = (k, val) => { f[k] = val; ui.jn = 50; draw(); };
  v.append(pageHead("Jobs", "Filter by the stage each job is on. A job's current stage is its first stage that isn't done."));
  const seg = (k, opts) => h("div", { class: "nf-seg nf-filter", role: "tablist" }, ...opts.map(([val, l, n]) => h("button", { type: "button", role: "tab", "aria-selected": String(f[k] === val), class: f[k] === val ? "on" : "", onclick: () => set(k, val) }, l, n != null ? el("span", "nf-count", n.toLocaleString("en-CA")) : null)));
  const nameSel = h("select", { class: "nf-select", "aria-label": "Current stage", onchange: (e) => set("name", e.target.value) }, h("option", { value: "all" }, "Any current stage"), ...names.map((n) => h("option", { value: n, selected: f.name === n }, `On ${n} (${rows.filter((r) => r.cur && r.cur.name === n).length})`)));
  const statusSel = h("select", { class: "nf-select", "aria-label": "Job status", onchange: (e) => set("status", e.target.value) }, ...[["open", "Active jobs"], ["complete", "Completed jobs"], ["all", "All jobs"]].map(([val, l]) => h("option", { value: val, selected: f.status === val }, l)));
  const shown = list.slice(0, ui.jn);
  v.append(panel(null, null, h("div", { class: "nf-listbar" }, seg("num", [["all", "All", rows.length], ["1", "Stage 1", count("1")], ["2", "Stage 2", count("2")], ["3", "Stage 3+", count("3")], ["alldone", "All stages done", count("alldone")], ["none", "No stages", count("none")]].filter(([k, , n]) => k === "all" || k === f.num || n)),
      h("div", { class: "nf-acts" }, nameSel, statusSel)),
    list.length ? table([{ l: "Job" }, { l: "Current stage" }, { l: "Progress", cls: "hide-sm" }, { l: "Next date", cls: "hide-sm" }, { l: "Value", cls: "num hide-sm" }, { l: "", cls: "chev" }],
      shown.map((r) => { const c = get("clients", r.j.clientId) || {}, p = get("properties", r.j.propertyId) || {};
        return { go: () => go({ type: "jobs", id: r.j.id }), cells: [cellMain(r.j.title, `${jLabel(r.j)} · ${c.name || ""} · ${p.city || ""}`),
          r.cur ? h("span", { class: "nf-cur" }, el("span", "nf-num", String(r.i + 1)), h("span", {}, el("b", null, r.cur.name), h("small", {}, `Stage ${r.i + 1} of ${r.st.length} · `, badge(visitState(r.cur))))) : el("span", "nf-muted", r.st.length ? "All stages done" : "No stages"),
          r.st.length ? h("span", { class: "nf-prog" }, h("span", { class: "nf-bar" }, h("i", { style: `width:${Math.round(100 * r.done / r.st.length)}%` })), el("small", null, `${r.done} of ${r.st.length}`)) : "—",
          r.cur ? (r.cur.date ? cellMain(fmtD(r.cur.date), r.cur.crewId ? crewName(r.cur.crewId) : "No crew") : el("span", "nf-warn-t", "Not scheduled")) : "—", $m(A.jobBudget(db, r.j)), ico("chev")] }; }),
      "minmax(0,1.6fr) minmax(0,1.5fr) 120px minmax(0,1fr) 110px 24px") : empty("brief", "No jobs match", "Try another stage or status."),
    list.length ? h("div", { class: "nf-more" }, el("span", null, `Showing ${shown.length.toLocaleString("en-CA")} of ${list.length.toLocaleString("en-CA")}`), shown.length < list.length ? btn("Show 50 more", () => { ui.jn += 50; draw(); }, "secondary") : null) : null));
}
function scheduleTab(v) {
  const open = new Set(db.jobs.filter((j) => j.status === "open").map((j) => j.id));
  const t1 = today(), from = addDays(t1, ui.past ? -30 : -7);
  const vs = db.visits.filter((x) => x.date ? x.date >= from && (!x.completedAt || x.date >= from) : open.has(x.jobId)).sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999") || (a.order ?? 500) - (b.order ?? 500)), t = today(), groups = new Map();
  vs.forEach((x) => { const k = x.date || "none"; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); });
  const label = (k) => k === "none" ? "To be scheduled" : k === t ? "Today · " + fmtD(k) : k === addDays(t, 1) ? "Tomorrow · " + fmtD(k) : new Date(k + "T12:00:00").toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric", year: k.slice(0, 4) !== t.slice(0, 4) ? "numeric" : undefined });
  v.append(pageHead("Schedule", `${vs.filter((x) => x.date && x.date >= t && !x.completedAt).length} upcoming stages · ${vs.filter((x) => !x.date).length} to schedule · showing from ${fmtD(from)}`, [btn(ui.past ? "Last 7 days only" : "Show last 30 days", () => { ui.past = !ui.past; draw(); }, "secondary", { icon: "clock" })]));
  [...groups.entries()].forEach(([k, list]) => v.append(h("section", { class: "nf-day" + (k !== "none" && k < t ? " past" : "") + (k === t ? " today" : "") }, el("h3", null, label(k)),
    h("div", { class: "nf-day-list" }, ...list.map((x) => { const j = get("jobs", x.jobId) || {}, p = get("properties", j.propertyId) || {};
      return h("button", { class: "nf-visit", type: "button", onclick: () => go({ type: "visits", id: x.id }) }, h("span", { class: "nf-visit-time" }, el("b", null, x.date ? x.crewStart || "—" : "—"), el("small", null, x.date ? x.crewEnd : "")),
        h("span", { class: "nf-visit-main" }, el("b", null, `${x.name} · ${j.title}`), h("small", {}, ico("pin"), `${p.street || ""}, ${p.city || ""}`)), x.crewId ? el("span", "nf-crew", crewName(x.crewId)) : null, badge(visitState(x))); })))));
}
// ----- Crew view: only their visits, only what they need on site.
function crewHome(v) {
  const mine = db.visits.filter((x) => x.crewId === ui.as && x.date && (!x.completedAt || x.date >= addDays(today(), -3))).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  v.append(pageHead("My stages · " + crewName(ui.as), "What this crew sees on their phone"), callout("info", "lock", el("p", null, "Only this crew's stages and checklists. No prices, pay rates, margins, internal notes or billing.")));
  if (!mine.length) v.append(empty("layers", "Nothing booked", "No stages booked for this crew."));
  v.append(h("div", { class: "nf-crewlist" }, ...mine.map((x) => { const j = get("jobs", x.jobId) || { lines: [] }, p = get("properties", j.propertyId) || {}, c = get("clients", j.clientId) || {}, left = x.checklist.filter((k) => !k.done).length;
    return h("article", { class: "nf-crewcard" + (x.completedAt ? " done" : "") }, h("header", {}, h("div", {}, el("b", null, fmtD(x.date)), el("small", null, `On site ${x.crewStart}–${x.crewEnd}`)), badge(visitState(x))),
      el("h3", null, x.name), el("small", "nf-muted", j.title), h("div", { class: "nf-addr" }, ico("pin"), `${p.street}, ${p.city}`), el("small", "nf-muted", "Client: " + c.name),
      p.access ? callout("warn", "alert", el("p", null, p.access)) : null,
      x.checklist.length ? h("div", {}, el("div", "nf-label", `Checklist · ${chkCount(x)}`), h("div", { class: "nf-checklist" }, ...x.checklist.map((k, i) => h("label", { class: "nf-chk-row" + (k.done ? " on" : "") }, h("input", { type: "checkbox", checked: k.done, disabled: !!x.completedAt, onchange: (e) => run(() => A.tick(db, x, i, e.target.checked, crewName(ui.as))) }), h("span", {}, el("b", null, k.t)))))) : null,
      el("div", "nf-label", "Job scope"), h("ul", { class: "nf-scope" }, ...j.lines.filter((l) => (l.qty ?? 1) !== 0).map((l) => h("li", {}, el("span", null, l.name), l.qty != null ? el("b", null, "× " + l.qty) : null))),
      !x.completedAt && x.date ? btn(left ? `${left} item${left === 1 ? "" : "s"} left to check` : "Mark stage done", () => run(() => A.completeStage(db, x)), "primary", { icon: "check", disabled: !!left }) : null); })));
}
// ----- Settings: stage library, checklists, and which line items bring which stages
function settingsTab(v) {
  ui.st = ui.st || "items";
  const sub = h("div", { class: "nf-seg nf-subnav", role: "tablist" }, ...[["items", "Line items", "file", db.catalog.length], ["materials", "Materials", "truck", db.settings.materials.length], ["stages", "Stages & checklists", "layers", db.settings.stages.length]].map(([k, l, i, n]) =>
    h("button", { type: "button", role: "tab", "aria-selected": String(ui.st === k), class: ui.st === k ? "on" : "", onclick: () => { ui.st = k; draw(); } }, ico(i), l, el("span", "nf-count", String(n)))));
  v.append(sub);
  if (ui.st === "items") return itemsSettings(v);
  if (ui.st === "materials") return materialsSettings(v);
  const st = db.settings, nameOf = (id) => (st.stages.find((x) => x.id === id) || { name: "?" }).name;
  v.append(pageHead("Stages & checklists", "Line items decide a job's stages, and each stage brings its own checklist. Changes apply to stages made from now on; jobs already set up keep theirs.",
    [btn("New stage", () => stageDefSheet(), "secondary", { icon: "plus" }), btn("New work type", () => workTypeSheet(), "primary", { icon: "plus" })]));
  const move = (i, d) => run(() => { const k = i + d; if (k < 0 || k >= st.stages.length) return; [st.stages[i], st.stages[k]] = [st.stages[k], st.stages[i]]; });
  const lib = h("ol", { class: "nf-lib" }, ...st.stages.map((x, i) => { const used = st.workTypes.filter((w) => w.stages.includes(x.id)).map((w) => w.name);
    return h("li", { class: "nf-libcard" }, h("header", {}, el("span", "nf-num", String(i + 1)), h("div", { class: "nf-lib-t" }, el("b", null, x.name), el("small", null, `${x.checklist.length} checks`)),
      h("div", { class: "nf-lib-a" }, h("button", { type: "button", class: "nf-icbtn", "aria-label": "Move up", disabled: i === 0, onclick: () => move(i, -1) }, ico("up")), h("button", { type: "button", class: "nf-icbtn", "aria-label": "Move down", disabled: i === st.stages.length - 1, onclick: () => move(i, 1) }, ico("down")), btn("Edit", () => stageDefSheet(x), "secondary", { icon: "edit" }))),
      h("div", { class: "nf-lib-meta" }, el("span", null, used.length ? "Used by" : x.id === st.fallback ? "Default stage" : "Not used by a work type yet"), ...used.map((u) => el("span", "nf-tag", u))),
      h("ul", { class: "nf-lib-list" }, ...x.checklist.map((t) => h("li", {}, ico("check"), el("span", null, t))))); }));
  const types = table([{ l: "Work type" }, { l: "Line items containing", cls: "hide-sm" }, { l: "Stages" }, { l: "", cls: "chev" }],
    st.workTypes.map((w) => ({ go: () => workTypeSheet(w), cells: [h("b", {}, w.name), el("span", "nf-muted", w.match.map((m) => `“${m}”`).join(", ")), h("span", { class: "nf-flow" }, ...st.stages.filter((x) => w.stages.includes(x.id)).flatMap((x, i) => [i ? ico("chev", "nf-flow-sep") : null, el("span", "nf-chip", x.name)]).filter(Boolean)), ico("chev")] })),
    "minmax(0,1fr) minmax(0,1fr) minmax(0,1.7fr) 28px");
  const tryIn = h("input", { type: "search", placeholder: "e.g. Exterior membrane, north wall", value: ui.tryLine || "" }), out = h("div", { class: "nf-try" });
  const paint = () => { const n = tryIn.value.trim(); ui.tryLine = n; if (!n) { out.replaceChildren(el("p", "nf-muted", "Type a line item to see which stages it makes.")); return; }
    const w = workTypesFor(st, n), plan = stagePlan(st, [{ name: n, qty: 1, total: 1 }]);
    out.replaceChildren(el("small", null, w.length ? "Work type: " + w.map((x) => x.name).join(", ") : "No work type matches. The job gets the default stage."), h("ol", { class: "nf-try-list" }, ...plan.map((x) => h("li", {}, el("b", null, x.def.name), el("small", null, x.def.checklist.length + " checks"))))); };
  tryIn.addEventListener("input", paint); paint();
  const fb = h("select", { class: "nf-select", onchange: (e) => run(() => { st.fallback = e.target.value; }) }, ...st.stages.map((x) => h("option", { value: x.id, selected: x.id === st.fallback }, x.name)));
  v.append(layout([panel("Work types", { icon: "brief", sub: "A line item whose name contains one of these words gets the work type's stages. A job with several work types gets each stage once, in library order." }, types),
      panel("Stage library", { icon: "layers", sub: "The order here is the order stages run on a job." }, lib)],
    [panel("Try a line item", { icon: "search" }, h("label", { class: "nf-search" }, ico("search"), tryIn), out),
      panel("Default stage", { icon: "info", sub: "Used when none of a job's lines match a work type" }, fb),
      panel("Test data", { icon: "db", sub: "Everything is made up and stays on this device" }, kv([["Clients", db.clients.length.toLocaleString("en-CA")], ["Jobs", db.jobs.length.toLocaleString("en-CA")], ["Stages", db.visits.length.toLocaleString("en-CA")], ["Invoices", db.invoices.length.toLocaleString("en-CA")]]),
        h("div", { class: "nf-acts" }, btn("1,000 test clients", () => { if (!confirm("Replace the sandbox with 1,000 test clients? What you did here is cleared.")) return; db = fullSample(); save(); draw(); C.toast("1,000 test clients loaded"); }, "secondary"), btn("Small sample", () => { if (!confirm("Replace the sandbox with the small 2-client sample?")) return; db = seed(); save(); draw(); C.toast("Small sample loaded"); }, "ghost"))),
      callout("info", "lock", el("p", null, "In the real app only admins can change these, and everyone shares the same settings."))]));
}
function stageDefSheet(x) {
  const st = db.settings, name = h("input", { type: "text", value: x ? x.name : "", placeholder: "e.g. Parging" }), list = h("textarea", { rows: "8", placeholder: "One checklist item per line" }); list.value = x ? x.checklist.join("\n") : "";
  const save1 = () => { const n = name.value.trim(), items = list.value.split("\n").map((t) => t.trim()).filter(Boolean); if (!n) return C.toast("Give the stage a name.");
    C.closeSheet(); run(() => { if (x) { x.name = n; x.checklist = items; } else st.stages.splice(Math.max(0, st.stages.length - 1), 0, { id: nid("st"), name: n, checklist: items }); audit(db, "settings", "", `Stage "${n}" ${x ? "updated" : "added"} (${items.length} checks)`); }); };
  const del = x && x.id !== st.fallback ? h("button", { class: "secondary", type: "button", onclick: () => { if (!confirm(`Delete the "${x.name}" stage? Jobs that already have it keep it.`)) return; C.closeSheet(); run(() => { st.stages = st.stages.filter((y) => y !== x); st.workTypes.forEach((w) => { w.stages = w.stages.filter((id) => id !== x.id); }); audit(db, "settings", "", `Stage "${x.name}" deleted`); }); } }, "Delete") : null;
  C.openSheet([h("h2", { text: x ? "Edit stage" : "New stage" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Stage name", name), h("label", { class: "full" }, "Checklist (one item per line)", list)),
    el("p", "note", "Jobs that already have this stage keep the checklist they were given."), h("div", { class: "actions" }, del, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: save1 }, "Save"))]);
}
function workTypeSheet(w) {
  const st = db.settings, name = h("input", { type: "text", value: w ? w.name : "", placeholder: "e.g. Interior waterproofing" }), words = h("input", { type: "text", value: w ? w.match.join(", ") : "", placeholder: "e.g. interior membrane, dimple" });
  const boxes = st.stages.map((x) => ({ x, b: h("input", { type: "checkbox", checked: !!(w && w.stages.includes(x.id)) }) }));
  const save1 = () => { const n = name.value.trim(), m = words.value.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean), ids = boxes.filter((b) => b.b.checked).map((b) => b.x.id);
    if (!n || !m.length || !ids.length) return C.toast("Give it a name, at least one word to match and at least one stage.");
    C.closeSheet(); run(() => { if (w) Object.assign(w, { name: n, match: m, stages: ids }); else st.workTypes.push({ id: nid("wt"), name: n, match: m, stages: ids }); audit(db, "settings", "", `Work type "${n}" ${w ? "updated" : "added"}`); }); };
  const del = w ? h("button", { class: "secondary", type: "button", onclick: () => { if (!confirm(`Delete the "${w.name}" work type?`)) return; C.closeSheet(); run(() => { st.workTypes = st.workTypes.filter((y) => y !== w); audit(db, "settings", "", `Work type "${w.name}" deleted`); }); } }, "Delete") : null;
  C.openSheet([h("h2", { text: w ? "Edit work type" : "New work type" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Name", name), h("label", { class: "full" }, "Line items containing (comma between words)", words)),
    el("p", "note", "Stages it adds (they run in stage-library order):"), ...boxes.map(({ x, b }) => h("label", { class: "check" }, b, " " + x.name)),
    h("div", { class: "actions" }, del, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: save1 }, "Save"))]);
}

function itemsSettings(v) {
  const S2 = db.settings, matName = (id) => (S2.materials.find((m) => m.id === id) || { name: "?", unit: "" });
  v.append(pageHead("Line items", "Your master list. Each item has today's price and the materials one unit uses. Quotes add items from here; prices on sent and approved quotes never change when you edit this.", [btn("New line item", () => itemSheet(), "primary", { icon: "plus" })]));
  const search = h("label", { class: "nf-search" }, ico("search"), h("input", { type: "search", placeholder: "Search line items", value: ui.iq || "" })), box = h("div");
  const paint = () => { const q = (ui.iq || "").toLowerCase().trim(), list = db.catalog.filter((c) => !q || c.name.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name));
    box.replaceChildren(list.length ? table([{ l: "Line item" }, { l: "Price", cls: "num" }, { l: "Materials per unit", cls: "hide-sm" }, { l: "Mat. cost", cls: "num hide-sm" }, { l: "", cls: "chev" }],
      list.map((c) => { const mc = r2(c.materials.reduce((n, m) => n + m.qty * (matName(m.matId).cost || 0), 0)), stg = stagePlan(S2, [{ name: c.name, qty: 1, total: 1 }]).map((x) => x.def.name);
        return { go: () => itemSheet(c), cells: [cellMain(c.name, [c.desc, stg.length ? "Stages: " + stg.join(" → ") : "No stages"].filter(Boolean).join(" · ")), h("span", {}, el("b", null, $m(c.price)), el("small", "nf-muted", " /" + c.unit)),
          c.materials.length ? h("span", { class: "nf-flow" }, ...c.materials.map((m) => el("span", "nf-chip mat", `${m.qty} ${matName(m.matId).unit} · ${matName(m.matId).name}`))) : el("span", "nf-muted", "None tagged"),
          c.materials.length ? h("span", {}, $m(mc), el("small", "nf-muted", ` (${c.price ? Math.round(100 * mc / c.price) : 0}%)`)) : "—", ico("chev")] }; }),
      "minmax(0,1.3fr) 110px minmax(0,1.8fr) 120px 24px") : empty("search", "No line items match", ""), el("p", "nf-muted nf-foot", "Lines on quotes match an item by the item they were added from, or by name (a line called “Crack injection, east wall” uses “Crack injection”)."));
  };
  search.querySelector("input").addEventListener("input", (e) => { ui.iq = e.target.value; paint(); });
  v.append(panel(null, null, search, box)); paint();
}
function itemSheet(c) {
  const S2 = db.settings, name = h("input", { type: "text", value: c ? c.name : "", placeholder: "e.g. Parging" }), unit = h("input", { type: "text", value: c ? c.unit : "ea", placeholder: "ft, ea, job" }), price = h("input", { type: "number", step: "any", value: c ? c.price : "" }), desc = h("input", { type: "text", value: c ? c.desc || "" : "", placeholder: "Shown under the line on quotes (optional)" });
  const mats = (c ? c.materials : []).map((m) => ({ ...m })), box = h("div", { class: "nf-edit" }), cost = el("p", "note");
  const paint = () => { box.replaceChildren(...mats.map((m, i) => h("div", { class: "nf-edit-row nf-mat-row" },
      h("select", { onchange: (e) => { m.matId = e.target.value; paint(); } }, ...S2.materials.map((x) => h("option", { value: x.id, selected: x.id === m.matId }, `${x.name} (${$m(x.cost)}/${x.unit})`))),
      h("input", { type: "number", step: "any", min: "0", value: m.qty, "aria-label": "Quantity per unit", oninput: (e) => { m.qty = Number(e.target.value) || 0; showCost(); } }),
      el("span", "nf-muted", `${(S2.materials.find((x) => x.id === m.matId) || {}).unit || ""} per ${unit.value || "unit"}`),
      h("button", { class: "linkish", type: "button", onclick: () => { mats.splice(i, 1); paint(); } }, "Remove")))); showCost(); };
  const showCost = () => { const mc = r2(mats.reduce((n, m) => n + m.qty * ((S2.materials.find((x) => x.id === m.matId) || {}).cost || 0), 0)); cost.textContent = mats.length ? `Materials per ${unit.value || "unit"}: ${$m(mc)}${Number(price.value) ? ` · ${Math.round(100 * mc / Number(price.value))}% of the price` : ""}` : "No materials tagged yet."; };
  unit.addEventListener("input", paint); price.addEventListener("input", showCost);
  const addMat = h("button", { class: "secondary", type: "button", onclick: () => { const used = new Set(mats.map((m) => m.matId)), x = S2.materials.find((y) => !used.has(y.id)) || S2.materials[0]; if (!x) return C.toast("Add a material first (Settings › Materials)."); mats.push({ matId: x.id, qty: 1 }); paint(); } }, "+ Add material");
  const save1 = () => { const n = name.value.trim(), p = Number(price.value); if (!n || price.value === "" || !(p >= 0)) return C.toast("Give the item a name and a price.");
    if (db.catalog.some((x) => x !== c && x.name.toLowerCase() === n.toLowerCase())) return C.toast("There's already a line item with that name.");
    const clean = mats.filter((m) => m.qty > 0); C.closeSheet();
    run(() => { if (c) { const was = c.price; Object.assign(c, { name: n, unit: unit.value.trim() || "ea", price: r2(p), desc: desc.value.trim(), materials: clean }); audit(db, "settings", "", `Line item "${n}" updated${was !== c.price ? ` (${$m(was)} → ${$m(c.price)})` : ""}`); }
      else { db.catalog.push({ id: nid("cat"), name: n, unit: unit.value.trim() || "ea", price: r2(p), desc: desc.value.trim(), materials: clean }); audit(db, "settings", "", `Line item "${n}" added`); } }); };
  const del = c ? h("button", { class: "secondary", type: "button", onclick: () => { if (!confirm(`Delete "${c.name}" from the master list? Quotes and jobs that already have it keep their lines.`)) return; C.closeSheet(); run(() => { db.catalog = db.catalog.filter((x) => x !== c); audit(db, "settings", "", `Line item "${c.name}" deleted`); }); } }, "Delete") : null;
  C.openSheet([h("h2", { text: c ? "Edit line item" : "New line item" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Name", name), h("label", {}, "Unit", unit), h("label", {}, "Price per unit", price), h("label", { class: "full" }, "Description", desc)),
    el("p", "note", "Materials one unit uses (decimals are fine, e.g. 0.14 roll per ft):"), box, addMat, cost,
    el("p", "note", "Changing the price here doesn't change quotes already sent or approved."),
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
  const del = m ? h("button", { class: "secondary", type: "button", onclick: () => { if (!confirm(used.length ? `"${m.name}" is used by ${used.length} line item(s). Delete it and take it off those items?` : `Delete "${m.name}"?`)) return; C.closeSheet(); run(() => { S2.materials = S2.materials.filter((x) => x !== m); db.catalog.forEach((c) => { c.materials = c.materials.filter((x) => x.matId !== m.id); }); audit(db, "settings", "", `Material "${m.name}" deleted`); }); } }, "Delete") : null;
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

// ---------- forms (sheets) and checks ----------
function newClientSheet() {
  const name = h("input", { type: "text", placeholder: "Client name" }), phone = h("input", { type: "tel" }), bill = h("input", { type: "text", placeholder: "Billing address" }), lab = h("input", { type: "text", value: "Home" }), street = h("input", { type: "text", placeholder: "Work address" }), city = h("input", { type: "text", value: "Ottawa" });
  C.openSheet([h("h2", { text: "New client (sandbox)" }), h("div", { class: "fields" }, h("label", { class: "full" }, "Name", name), h("label", {}, "Phone", phone), h("label", { class: "full" }, "Billing address (where invoices go)", bill),
    el("div", "section-title full", "First property (where the work is)"), h("label", {}, "Label", lab), h("label", {}, "City", city), h("label", { class: "full" }, "Street", street)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => {
      if (!name.value.trim() || !street.value.trim()) { C.toast("Enter the name and the work address."); return; }
      const c = { id: nid("cl"), company: COMPANY, name: name.value.trim(), phone: phone.value.trim(), email: "", billing: { street: bill.value.trim(), city: "", postal: "" } };
      db.clients.push(c); db.properties.push({ id: nid("pr"), company: COMPANY, clientId: c.id, label: lab.value.trim() || "Property", street: street.value.trim(), city: city.value.trim(), access: "" });
      audit(db, "client", c.id, `Client ${c.name} added`); save(); C.closeSheet(); go({ type: "clients", id: c.id }); } }, "Add client"))]);
}
function editClient(c) {
  const phone = h("input", { type: "tel", value: c.phone || "" }), bill = h("input", { type: "text", value: c.billing.street || "" });
  C.openSheet([h("h2", { text: c.name }), h("div", { class: "fields" }, h("label", {}, "Phone", phone), h("label", { class: "full" }, "Billing street", bill)),
    c.source ? el("p", "note", "This client came from Jobber. Your edit is kept: if Jobber changes the same field later, the sync shows a conflict instead of overwriting you.") : null,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { c.phone = phone.value.trim(); c.billing.street = bill.value.trim(); audit(db, "client", c.id, `${c.name}: phone / billing edited here`); save(); C.closeSheet(); draw(); } }, "Save"))]);
}
function addProperty(c) {
  const lab = h("input", { type: "text", placeholder: "e.g. Cottage" }), street = h("input", { type: "text" }), city = h("input", { type: "text" }), acc = h("input", { type: "text", placeholder: "Gate code, pets, parking…" });
  C.openSheet([h("h2", { text: "New property for " + c.name }), h("div", { class: "fields" }, h("label", {}, "Label", lab), h("label", {}, "City", city), h("label", { class: "full" }, "Street", street), h("label", { class: "full" }, "Access notes (crews see these)", acc)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { if (!street.value.trim()) return C.toast("Enter the street.");
      db.properties.push({ id: nid("pr"), company: COMPANY, clientId: c.id, label: lab.value.trim() || "Property", street: street.value.trim(), city: city.value.trim(), access: acc.value.trim() }); save(); C.closeSheet(); draw(); } }, "Add"))]);
}
function newRequest(p) {
  const issue = h("textarea", { rows: "3", placeholder: "What the client says is wrong" }), date = h("input", { type: "date" }), win = h("input", { type: "text", value: "1:00–3:00 p.m." });
  C.openSheet([h("h2", { text: "New request · " + p.label }), h("div", { class: "fields" }, h("label", { class: "full" }, "Issue", issue), h("label", {}, "Assessment date (optional)", date), h("label", {}, "Arrival window", win)),
    el("p", "note", "Photos would attach here. In the sandbox they're placeholders."),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { if (!issue.value.trim()) return C.toast("Describe the issue.");
      const r = { id: nid("rq"), company: COMPANY, clientId: p.clientId, propertyId: p.id, issue: issue.value.trim(), photos: ["Client photo"], assessment: date.value ? { date: date.value, window: win.value, crewId: db.crews[0].id } : null, status: "new", created: [] };
      db.requests.push(r); audit(db, "request", r.id, "Request added"); save(); C.closeSheet(); go({ type: "requests", id: r.id }); } }, "Add request"))]);
}

function editQuoteLines(q) {
  const lines = clone(curVersion(q).lines); const list = h("div", { class: "nf-edit" });
  const paint = () => list.replaceChildren(...lines.map((l, i) => h("div", { class: "nf-edit-row" }, h("input", { type: "text", value: l.name, oninput: (e) => { l.name = e.target.value; } }),
    h("input", { type: "number", value: l.qty ?? "", step: "any", oninput: (e) => { l.qty = e.target.value === "" ? null : Number(e.target.value); l.total = null; } }),
    h("input", { type: "number", value: l.unit ?? "", step: "any", oninput: (e) => { l.unit = e.target.value === "" ? null : Number(e.target.value); l.total = null; } }),
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: l.optional, onchange: (e) => { l.optional = e.target.checked; } }), " Optional"),
    h("button", { class: "linkish", type: "button", onclick: () => { lines.splice(i, 1); paint(); } }, "Remove"))));
  paint();
  const pick = h("select", {}, h("option", { value: "" }, "+ Add from the master list (today's price)"), ...db.catalog.slice().sort((a, b) => a.name.localeCompare(b.name)).map((c) => h("option", { value: c.id }, `${c.name} · ${$m(c.price)}/${c.unit}`)));
  pick.addEventListener("change", () => { const c = db.catalog.find((x) => x.id === pick.value); if (c) { lines.push({ id: nid("l"), itemId: c.id, name: c.name, desc: c.desc || "", qty: 1, unit: c.price, total: null, optional: false }); paint(); } pick.value = ""; });
  C.openSheet([h("h2", { text: `${qLabel(q)} · lines` }), el("p", "note", "Name · Qty · Unit price. A new version is saved each time; earlier versions are kept."), list, pick,
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { C.closeSheet(); run(() => A.reviseQuote(db, q, lines.map((l) => Object.assign(l, { total: lineTotal(l) })))); } }, "Save version"))]);
}
function approveSheet(q) {
  const ver = curVersion(q), sig = h("input", { type: "text", placeholder: "Client's name as signed" }), dep = h("input", { type: "number", value: "30", min: "0", max: "100" });
  const opts = ver.lines.filter((l) => l.optional).map((l) => ({ l, box: h("input", { type: "checkbox" }) }));
  C.openSheet([h("h2", { text: `Approve ${qLabel(q)} v${ver.v}` }), opts.length ? el("div", "section-title", "Optional items the client accepted") : null, ...opts.map((o) => h("label", { class: "check" }, o.box, ` ${o.l.name} · ${$m(lineTotal(o.l))}`)),
    h("div", { class: "fields" }, h("label", {}, "Signature", sig), h("label", {}, "Deposit %", dep)), el("p", "note", "Approving freezes this version: lines, accepted options, tax, signature and deposit are stored apart from the drafts."),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { if (!sig.value.trim()) return C.toast("Enter the signature name."); C.closeSheet();
      run(() => A.approveQuote(db, q, { signature: sig.value.trim(), acceptedIds: opts.filter((o) => o.box.checked).map((o) => o.l.id), depositPct: dep.value })); } }, "Approve"))]);
}
function convertSheet(q) {
  const lines = q.approved.lines.filter((l) => l.accepted && (lineTotal(l) || 0) !== 0), alloc = {}, titles = { A: "Job A", B: "Job B", C: "Job C" };
  lines.forEach((l) => { alloc[l.id] = "A"; });
  const prev = h("div", { class: "nf-prev" });
  const paint = () => { const keys = ["A", "B", "C"].filter((k) => lines.some((l) => alloc[l.id] === k));
    prev.replaceChildren(...keys.map((k) => { const ls = lines.filter((l) => alloc[l.id] === k); return h("div", { class: "nf-prev-job" }, h("input", { type: "text", value: titles[k], oninput: (e) => { titles[k] = e.target.value; } }),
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
    const vs = stagesOf(s, jobs[1].id); Object.assign(vs[0], { date: today(), crewId: s.crews[0].id }); vs[0].checklist.forEach((c, i) => A.tick(s, vs[0], i, true)); A.completeStage(s, vs[0]);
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
  } catch (e) { ok("Checks crashed", false, e.message); }
  db = saved; return out;
}

// ---------- styles ----------
const CSS = `
.nf { --nf-info: #1f62d0; --nf-info-soft: #e5eefc; --nf-violet: #6a4cc9; --nf-violet-soft: #eee9fb; --nf-teal: #0d8072; --nf-teal-soft: #dcf2ee; --nf-r: 14px; --nf-shadow: 0 1px 2px rgba(16,24,32,.05), 0 2px 8px rgba(16,24,32,.04);
  --nf-lab: #257de0; --nf-mat: #f47230; --nf-left: #00b894; font-variant-numeric: tabular-nums; padding-bottom: 32px; }
@media (prefers-color-scheme: dark) { .nf { --nf-info: #7aa9ff; --nf-info-soft: #182841; --nf-violet: #b19cff; --nf-violet-soft: #272040; --nf-teal: #4fd1bf; --nf-teal-soft: #12302c; --nf-shadow: 0 1px 2px rgba(0,0,0,.35); --nf-lab: #338ced; --nf-mat: #e76624; --nf-left: #00a888; } }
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
.nf-select { height: 38px; padding: 0 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); font-size: .9rem; }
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
.nf .nf-search input { flex: 1; height: 100%; min-width: 0; width: auto; margin: 0; padding: 0; border: 0; border-radius: 0; background: none; box-shadow: none; outline: none; font-size: .95rem; color: var(--fg); }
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
@media (max-width: 560px) { .nf-costbar { grid-template-columns: 1fr 1fr; } }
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
.nf-edit { display: grid; gap: 8px; margin-bottom: 8px; } .nf-edit-row { display: grid; grid-template-columns: minmax(0, 1fr) 70px 90px auto auto; gap: 6px; align-items: center; }
.nf-edit-row input[type=text], .nf-edit-row input[type=number] { width: 100%; padding: 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--fg); }
@media (max-width: 560px) { .nf-edit-row { grid-template-columns: 1fr 1fr; } .nf-edit-row > :first-child { grid-column: 1 / -1; } }
.nf-alloc { display: flex; justify-content: space-between; gap: 10px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); } .nf-alloc select { padding: 6px 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); }
.nf-prev { display: grid; gap: 10px; } .nf-prev-job { border: 1px solid var(--line); border-radius: 12px; padding: 12px; } .nf-prev-job input { width: 100%; font-weight: 700; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; margin-bottom: 8px; background: var(--surface); color: var(--fg); }
.nf-prev-l { display: flex; justify-content: space-between; gap: 10px; font-size: .9rem; padding: 4px 0; } .nf-prev-l.tot { border-top: 1px solid var(--line); margin-top: 4px; padding-top: 8px; font-weight: 600; }
`;

// ---------- entry ----------
let loading = null;
export function renderNewFeature(view, ctx) {
  C = ctx;
  if (!document.getElementById("nf-style")) { const st = document.createElement("style"); st.id = "nf-style"; st.textContent = CSS; document.head.append(st); }
  const mount = () => { view.replaceChildren(); root = h("div", { class: "nf" }); view.append(root); draw(); };
  if (db) return mount();
  view.replaceChildren(h("p", { class: "note", text: "Loading the sandbox…" }));
  loading = loading || load().then((d) => { db = d && d.v === 4 ? migrate(d) : null; if (!db) { view.replaceChildren(h("p", { class: "note", text: "Making 1,000 test clients… (first time only)" })); return new Promise((r) => setTimeout(r, 30)).then(() => { db = fullSample(); save(); }); } });
  loading.then(() => { if (view.isConnected || !root) mount(); });
}
export const _test = { A, seed, bulk, margins: () => { const b = {}; db.jobs.filter((j) => j.status === "complete").forEach((j) => { const c = db.time.filter((t) => t.jobId === j.id).reduce((n, t) => n + t.hours * t.rate, 0) + db.materials.filter((m) => m.jobId === j.id).reduce((n, m) => n + (m.kind === "issue" ? 1 : -1) * m.qty * m.unitCost, 0), bud = A.jobBudget(db, j), k = bud ? Math.floor(100 * (bud - c) / bud / 10) * 10 : "x"; b[k] = (b[k] || 0) + 1; }); return b; }, size: () => JSON.stringify(db || {}).length, counts: () => db && Object.fromEntries(["clients", "properties", "requests", "quotes", "jobs", "visits", "invoices", "payments", "time", "materials"].map((k) => [k, db[k].length])), syncPlan, syncApply, runChecks: () => { if (!db) db = seed(); return runChecks(); } };
