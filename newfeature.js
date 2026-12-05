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
const get = (type, id) => (db[type] || []).find((x) => x.id === id) || null;
const crewName = (id) => (db.crews.find((c) => c.id === id) || {}).name || "No crew";

// ---------- store ----------
function save() { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* private mode: keeps working for this visit */ } }
function load() { try { const s = localStorage.getItem(KEY); return s ? JSON.parse(s) : null; } catch (e) { return null; } }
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
   changeOrders{ id, number, jobId, quoteId, lines[], status: draft|approved, approvedAt }
   visits      { id, jobId, date|null, crewStart, crewEnd, arrival, crewId, confirmedAt, completedAt, seriesId }
   time        { id, employee, rate, jobId, visitId, date, hours }
   materials   { id, jobId, visitId, kind: issue|return, item, qty, unitCost, at }       ← movement history, never edited
   invoices    { id, number, clientId, propertyId, kind: progress|final, jobIds[], visitIds[], lines[{ jobId, desc, amount }],
                 subtotal, tax, total, depositApplied[{ paymentId, amount }], issuedAt|null, readyAt }
   payments    { id, clientId, quoteId|null, invoiceId|null, kind: deposit|payment, amount, at, applied[{ invoiceId, amount }] }
   catalog     { id, name, unit, price }                                                    ← today's prices only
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
    q.jobIds = Object.values(jobs).map((j) => j.id); q.status = "converted"; q.convertedAt = Date.now();
    const req = q.requestId && get("requests", q.requestId); if (req) req.created.push(...q.jobIds.map((id) => ({ type: "jobs", id })));
    audit(s, "quote", q.id, `${qLabel(q)} converted into ${q.jobIds.length} job${q.jobIds.length === 1 ? "" : "s"}: ${Object.values(jobs).map(jLabel).join(", ")}`);
    return Object.values(jobs);
  },
  changeOrder(s, j, lines) {
    const co = { id: nid("co"), number: nextNo(s, "co"), company: COMPANY, jobId: j.id, quoteId: j.quoteId, lines: clone(lines), status: "draft", createdAt: Date.now(), approvedAt: null };
    s.changeOrders.push(co); audit(s, "changeOrder", co.id, `Change order #${co.number} drafted on ${jLabel(j)}${j.quoteId ? " (quote stays as approved)" : ""}`); return co;
  },
  approveCO(s, co, signature) { co.status = "approved"; co.approvedAt = Date.now(); co.signature = signature; audit(s, "changeOrder", co.id, `Change order #${co.number} approved by ${signature}`); },
  addVisits(s, j, o) {
    const out = []; const series = o.repeat && o.count > 1 ? nid("ser") : null;
    for (let i = 0; i < (series ? o.count : 1); i++) {
      const date = o.date ? addDays(o.date, i * (o.repeat === "weekly" ? 7 : o.repeat === "monthly" ? 30 : 1)) : null;
      const v = { id: nid("v"), company: COMPANY, jobId: j.id, date, crewStart: o.crewStart || "07:00", crewEnd: o.crewEnd || "15:30", arrival: o.arrival || "8:00–10:00 a.m.", crewId: o.crewId || "", confirmedAt: null, completedAt: null, seriesId: series };
      s.visits.push(v); out.push(v);
    }
    if (series) j.kind = "recurring";
    audit(s, "visit", out[0].id, `${out.length} visit${out.length === 1 ? "" : "s"} added to ${jLabel(j)}${o.date ? "" : " (not scheduled yet)"}`); return out;
  },
  completeVisit(s, v) { if (!v.date) throw new Error("Schedule the visit first."); v.completedAt = Date.now(); audit(s, "visit", v.id, `Visit on ${fmtD(v.date)} completed. The job stays open until you complete it.`); },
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
    j.visits.forEach((v) => see("visits", v.id, { date: v.date }, (m) => ({ jobId: m(k("jobs", j.id)), date: v.date, crewStart: "", crewEnd: "", arrival: "", crewId: "", confirmedAt: null, completedAt: v.completed ? Date.parse(v.date) : null, seriesId: null })));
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
  const s = { v: 1, company: COMPANY, counters: { quote: 200, job: 0, inv: 0, co: 0 }, crews: crews.length >= 2 ? crews : [{ id: "c1", name: "Crew A" }, { id: "c2", name: "Concrete Crew" }],
    clients: [], properties: [], requests: [], quotes: [], jobs: [], changeOrders: [], visits: [], time: [], materials: [], invoices: [], payments: [], audit: [],
    catalog: [{ id: "cat1", name: "Sump discharge line extension", unit: "ft", price: 55 }, { id: "cat2", name: "Discharge elbow & clamps", unit: "ea", price: 15 }, { id: "cat3", name: "Window well cover", unit: "ea", price: 120 }, { id: "cat4", name: "Crack injection", unit: "ea", price: 450 }, { id: "cat5", name: "Push pier", unit: "ea", price: 1850 }],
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
  const v1 = A.addVisits(s, job, { date: addDays(today(), -6), crewId: s.crews[0].id, arrival: "7:30–8:00 a.m." })[0];
  A.addVisits(s, job, { date: addDays(today(), 2), crewId: s.crews[0].id, arrival: "7:30–8:00 a.m." }); A.addVisits(s, job, { date: null });
  v1.confirmedAt = Date.now() - 864e5 * 8; A.completeVisit(s, v1);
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

// ---------- screens ----------
const office = () => ui.as === "office";
const go = (rec) => { ui.stack.push(rec); draw(); window.scrollTo(0, 0); };
const back = () => { ui.stack.pop(); draw(); };
const tab = (t) => { ui.tab = t; ui.stack = []; draw(); window.scrollTo(0, 0); };
const run = (f) => { try { f(); save(); draw(); } catch (e) { C.toast(e.message, 4500); } };
const chip = (type, id, text, cls) => h("button", { class: "nf-chip " + (cls || type), type: "button", onclick: () => go({ type, id }) }, text);
const STATUS = { draft: ["", "Draft"], sent: ["acc", "Sent"], changes: ["low", "Changes requested"], approved: ["ok", "Approved"], converted: ["ok", "Converted"], new: ["acc", "New"], open: ["acc", "Open"], complete: ["ok", "Complete"], closed: ["", "Closed"] };
const tag = (st) => { const t = STATUS[st] || ["", st]; return el("span", "tag " + t[0], t[1]); };
const card = (title, ...kids) => h("section", { class: "jv-card nf-card" }, title ? h("div", { class: "nf-card-h" }, el("h3", null, title)) : null, ...kids);
const kv = (pairs) => h("dl", { class: "kv" }, ...pairs.filter((p) => p[1] != null && p[1] !== "").flatMap(([k, v]) => [h("dt", { text: k }), h("dd", {}, v)]));
const recLabel = (type, x) => type === "quotes" ? qLabel(x) : type === "jobs" ? jLabel(x) + " · " + x.title : type === "invoices" ? iLabel(x) : type === "requests" ? "Request · " + (x.issue.length > 56 ? x.issue.slice(0, 54) + "…" : x.issue) : type === "visits" ? "Visit · " + fmtD(x.date) : type === "changeOrders" ? `Change order #${x.number}` : type === "properties" ? x.label + " · " + x.street : type === "clients" ? x.name : type;

// Where a record came from and what it made: every link opens.
function chain(type, x) {
  const from = [], made = [];
  const add = (arr, t, id) => { const r = id && get(t, id); if (r && !arr.some((a) => a.id === id)) arr.push({ t, id, r }); };
  if (x.clientId) add(from, "clients", x.clientId); if (x.propertyId) add(from, "properties", x.propertyId);
  if (type === "quotes") { add(from, "requests", x.requestId); x.jobIds.forEach((id) => add(made, "jobs", id)); }
  if (type === "requests") x.created.forEach((c) => add(made, c.type, c.id));
  if (type === "jobs") { add(from, "requests", x.requestId); add(from, "quotes", x.quoteId); db.changeOrders.filter((c) => c.jobId === x.id).forEach((c) => add(made, "changeOrders", c.id)); db.invoices.filter((i) => i.jobIds.includes(x.id)).forEach((i) => add(made, "invoices", i.id)); }
  if (type === "invoices") x.jobIds.forEach((id) => { add(from, "jobs", id); const j = get("jobs", id); if (j) add(from, "quotes", j.quoteId); });
  if (type === "changeOrders") { add(from, "jobs", x.jobId); add(from, "quotes", x.quoteId); }
  if (type === "visits") { const j = get("jobs", x.jobId); add(from, "jobs", x.jobId); if (j) { add(from, "clients", j.clientId); add(from, "properties", j.propertyId); } }
  return h("div", { class: "nf-chain" },
    from.length ? h("div", {}, el("small", null, "Came from"), ...from.map((a) => chip(a.t, a.id, recLabel(a.t, a.r)))) : null,
    made.length ? h("div", {}, el("small", null, "Created"), ...made.map((a) => chip(a.t, a.id, recLabel(a.t, a.r)))) : null,
    x.source ? h("div", {}, el("small", null, "Source"), el("span", "nf-src", "Jobber (read-only copy) · " + x.source.key.split(":")[1])) : null);
}

function draw() {
  if (!root) return; root.replaceChildren();
  const crewOpts = db.crews.map((c) => h("option", { value: c.id, selected: ui.as === c.id }, "Crew view: " + c.name));
  root.append(h("div", { class: "nf-top" },
    h("div", { class: "nf-banner" }, el("b", null, "New Feature · sandbox"), el("span", null, "Sample data on this device only. Nothing here changes the real app, Jobber, or your clients.")),
    h("div", { class: "nf-tools" },
      h("select", { class: "nf-as", onchange: (e) => { ui.as = e.target.value; ui.stack = []; ui.tab = ui.as === "office" ? "clients" : "crew"; draw(); } }, h("option", { value: "office", selected: office() }, "Office view"), ...crewOpts),
      h("button", { class: "secondary", type: "button", onclick: () => { if (!confirm("Put the sample data back? Everything you did in the sandbox is cleared.")) return; db = seed(); save(); ui = { tab: "clients", stack: [], as: "office" }; draw(); C.toast("Sample data reset"); } }, "Reset sample data"))));
  if (office()) {
    root.append(h("div", { class: "nf-tabs" }, ...[["clients", "Clients"], ["pipeline", "Work"], ["schedule", "Schedule"], ["sync", "Jobber sync"], ["checks", "Checks"], ["plan", "Plan"], ["log", "History"]].map(([k, l]) =>
      h("button", { class: "nf-tab" + (ui.tab === k && !ui.stack.length ? " on" : ""), type: "button", onclick: () => tab(k) }, l))));
  }
  const body = h("div", { class: "nf-body" }); root.append(body);
  const top = ui.stack[ui.stack.length - 1];
  if (top) { body.append(h("button", { class: "linkish ft-back", type: "button", onclick: back }, "‹ Back"));
    const x = get(top.type, top.id); if (!x) { body.append(el("p", "note", "That record isn't here any more.")); return; }
    ({ clients: clientPage, properties: propertyPage, requests: requestPage, quotes: quotePage, jobs: jobPage, visits: visitPage, invoices: invoicePage, changeOrders: coPage }[top.type])(body, x); return; }
  if (!office()) return crewHome(body);
  ({ clients: clientsTab, pipeline: pipelineTab, schedule: scheduleTab, sync: syncTab, checks: checksTab, plan: planTab, log: logTab }[ui.tab])(body);
}

// ----- Clients
function clientsTab(v) {
  v.append(h("div", { class: "nf-row-h" }, el("h2", null, "Clients"), h("button", { class: "primary", type: "button", onclick: newClientSheet }, "+ New client")));
  v.append(h("div", { class: "rows" }, ...db.clients.map((c) => { const props = db.properties.filter((p) => p.clientId === c.id);
    const open = db.jobs.filter((j) => j.clientId === c.id && j.status === "open").length, due = db.invoices.filter((i) => i.clientId === c.id).reduce((n, i) => n + Math.max(0, A.invBalance(db, i).due), 0);
    return h("button", { class: "row", type: "button", onclick: () => go({ type: "clients", id: c.id }) }, h("span", { class: "sds-row-main" }, el("b", null, c.name), el("small", null, `${props.length} propert${props.length === 1 ? "y" : "ies"} · ${open} open job${open === 1 ? "" : "s"}${due > 0 ? " · " + $m(due) + " owing" : ""}`)), c.source ? el("span", "tag", "From Jobber") : null, el("span", "chev", "›")); })));
}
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
function clientPage(v, c) {
  const props = db.properties.filter((p) => p.clientId === c.id);
  const invs = db.invoices.filter((i) => i.clientId === c.id), owing = r2(invs.reduce((n, i) => n + A.invBalance(db, i).due, 0));
  const dep = db.payments.filter((p) => p.clientId === c.id && p.kind === "deposit").reduce((n, p) => n + p.amount - p.applied.reduce((m, a) => m + a.amount, 0), 0);
  v.append(h("section", { class: "jv-hero nf-hero" }, el("div", "jv-num", c.source ? "Client · from Jobber" : "Client"), el("h2", "jv-title", c.name),
    h("div", { class: "jv-stats" }, h("div", {}, el("small", null, "Properties"), el("b", null, String(props.length))), h("div", {}, el("small", null, "Open jobs"), el("b", null, String(db.jobs.filter((j) => j.clientId === c.id && j.status === "open").length))),
      h("div", {}, el("small", null, "Owing"), el("b", null, $m(owing))), h("div", {}, el("small", null, "Deposits not applied yet"), el("b", null, $m(dep))))));
  v.append(card("Billing (kept apart from work addresses)", kv([["Phone", c.phone], ["Email", c.email], ["Bill to", [c.billing.street, c.billing.city, c.billing.postal].filter(Boolean).join(", ")]]),
    h("button", { class: "secondary", type: "button", onclick: () => editClient(c) }, "Edit")));
  props.forEach((p) => v.append(propertyBlock(p)));
  v.append(h("button", { class: "secondary", type: "button", onclick: () => addProperty(c) }, "+ Add a property"));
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
function propertyBlock(p) {
  const by = (t) => db[t].filter((x) => x.propertyId === p.id);
  const jobs = by("jobs"), visits = db.visits.filter((x) => jobs.some((j) => j.id === x.jobId));
  const row = (type, x, sub, st) => h("button", { class: "row", type: "button", onclick: () => go({ type, id: x.id }) }, h("span", { class: "sds-row-main" }, el("b", null, recLabel(type, x)), sub ? el("small", null, sub) : null), st ? tag(st) : null, el("span", "chev", "›"));
  const grp = (label, items) => h("div", { class: "nf-grp" }, el("div", "nf-grp-h", `${label} (${items.length})`), items.length ? h("div", { class: "rows" }, ...items) : el("small", "nf-none", "None"));
  return h("section", { class: "jv-card nf-prop" }, h("div", { class: "nf-card-h" }, h("div", {}, el("h3", null, `${p.label} · ${p.street}, ${p.city}`), p.access ? el("small", "t2", "Access: " + p.access) : null),
      h("button", { class: "secondary", type: "button", onclick: () => newRequest(p) }, "+ Request")),
    h("div", { class: "nf-grps" },
      grp("Requests", by("requests").map((r) => row("requests", r, r.assessment ? "Assessment " + fmtD(r.assessment.date) : "No assessment", r.status))),
      grp("Quotes", by("quotes").map((q) => row("quotes", q, $m((q.approved || quoteSums(curVersion(q).lines)).total), q.status))),
      grp("Jobs", jobs.map((j) => row("jobs", j, `${db.visits.filter((x) => x.jobId === j.id).length} visits · ${$m(A.jobBudget(db, j))}`, j.status))),
      grp("Visits", visits.sort((a, b) => (a.date || "9").localeCompare(b.date || "9")).map((x) => row("visits", x, (get("jobs", x.jobId) || {}).title + " · " + crewName(x.crewId), x.completedAt ? "complete" : null))),
      grp("Invoices", by("invoices").map((i) => { const b = A.invBalance(db, i); return row("invoices", i, `${$m(i.total)} · ${b.due > 0 ? $m(b.due) + " due" : "paid"}`, null); }))));
}
function propertyPage(v, p) { v.append(chain("properties", p), propertyBlock(p)); }
function newRequest(p) {
  const issue = h("textarea", { rows: "3", placeholder: "What the client says is wrong" }), date = h("input", { type: "date" }), win = h("input", { type: "text", value: "1:00–3:00 p.m." });
  C.openSheet([h("h2", { text: "New request · " + p.label }), h("div", { class: "fields" }, h("label", { class: "full" }, "Issue", issue), h("label", {}, "Assessment date (optional)", date), h("label", {}, "Arrival window", win)),
    el("p", "note", "Photos would attach here. In the sandbox they're placeholders."),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { if (!issue.value.trim()) return C.toast("Describe the issue.");
      const r = { id: nid("rq"), company: COMPANY, clientId: p.clientId, propertyId: p.id, issue: issue.value.trim(), photos: ["Client photo"], assessment: date.value ? { date: date.value, window: win.value, crewId: db.crews[0].id } : null, status: "new", created: [] };
      db.requests.push(r); audit(db, "request", r.id, "Request added"); save(); C.closeSheet(); go({ type: "requests", id: r.id }); } }, "Add request"))]);
}

// ----- Request
function requestPage(v, r) {
  v.append(h("section", { class: "jv-hero nf-hero" }, el("div", "jv-num", "Request"), el("h2", "jv-title", r.issue), h("div", { class: "jv-tags" }, tag(r.status))), chain("requests", r));
  v.append(card("Intake", kv([["Assessment", r.assessment ? `${fmtD(r.assessment.date)} · ${r.assessment.window} · ${crewName(r.assessment.crewId)}` : "None booked"]]),
    h("div", { class: "nf-photos" }, ...(r.photos || []).map((x) => h("figure", {}, el("div", "nf-ph"), el("figcaption", null, x))))));
  const hasQ = r.created.some((x) => x.type === "quotes"), hasJ = r.created.some((x) => x.type === "jobs");
  v.append(card("Next step", el("p", "note", "A quote isn't required. Small or emergency work can go straight to a job. The request stays linked either way."),
    h("div", { class: "btn-row" }, h("button", { class: "primary", type: "button", disabled: hasQ || hasJ, onclick: () => run(() => { const q = A.requestToQuote(db, r); ui.stack.push({ type: "quotes", id: q.id }); }) }, "Make a quote"),
      h("button", { class: "secondary", type: "button", disabled: hasQ || hasJ, onclick: () => run(() => { const j = A.requestToJob(db, r); ui.stack.push({ type: "jobs", id: j.id }); }) }, "Go straight to a job"))));
}

// ----- Quote
function quotePage(v, q) {
  const locked = q.status === "approved" || q.status === "converted", ver = curVersion(q), shown = q.approved ? q.approved.lines : ver.lines, sums = q.approved || quoteSums(ver.lines);
  v.append(h("section", { class: "jv-hero nf-hero" }, el("div", "jv-num", qLabel(q) + (q.source ? " · from Jobber" : "")), el("h2", "jv-title", (get("properties", q.propertyId) || {}).street || ""),
    h("div", { class: "jv-tags" }, tag(q.status)), h("div", { class: "jv-stats" }, h("div", {}, el("small", null, "Total"), el("b", null, $m(sums.total))), h("div", {}, el("small", null, "Version"), el("b", null, q.approved ? `v${q.approved.v} (approved)` : `v${ver.v}`)),
      q.approved ? h("div", {}, el("small", null, "Deposit"), el("b", null, `${q.approved.deposit.pct}% · ${$m(q.approved.deposit.amount)}`)) : null)), chain("quotes", q));
  v.append(card(q.approved ? `Approved version (v${q.approved.v}) · locked` : `Lines · v${ver.v}`, linesTable(shown, !!q.approved), totalsBox(sums),
    q.approved ? el("p", "note", `Signed by ${q.approved.signature.name} (${fmtW(q.approved.signature.at)}). This version never changes: prices here stay as approved even if the catalog changes. New scope goes on a change order.`) : null,
    q.changeNote && q.status === "changes" ? el("p", "nf-warn", "Client asked: " + q.changeNote) : null));
  const dep = A.depositLeft(db, q.id);
  const acts = h("div", { class: "btn-row" });
  if (!locked) acts.append(h("button", { class: "secondary", type: "button", onclick: () => editQuoteLines(q) }, q.status === "changes" ? "Make a new version" : "Edit lines"));
  if (q.status === "draft" || q.status === "changes") acts.append(h("button", { class: "primary", type: "button", disabled: !ver.lines.length, onclick: () => run(() => A.sendQuote(db, q)) }, "Mark as sent"));
  if (q.status === "sent") acts.append(h("button", { class: "secondary", type: "button", onclick: () => { const n = prompt("What changes did the client ask for?"); if (n) run(() => A.requestChanges(db, q, n)); } }, "Client asked for changes"), h("button", { class: "primary", type: "button", onclick: () => approveSheet(q) }, "Client approved"));
  if (q.status === "approved") { if (!dep) acts.append(h("button", { class: "secondary", type: "button", onclick: () => run(() => A.recordDeposit(db, q, q.approved.deposit.amount)) }, `Deposit received (${$m(q.approved.deposit.amount)})`)); acts.append(h("button", { class: "primary", type: "button", onclick: () => convertSheet(q) }, "Convert to job(s)")); }
  v.append(card("Status and money", kv([["Deposit", dep ? `${$m(dep.p.amount)} received ${fmtW(dep.p.at)} · ${$m(dep.left)} not applied yet` : q.approved ? "Not received yet" : "—"], ["Versions", q.versions.map((x) => "v" + x.v).join(", ")]]), acts));
}
function linesTable(lines, approved) {
  return h("div", { class: "nf-lines" }, h("div", { class: "nf-li nf-li-h" }, el("span", null, "Item"), el("span", null, "Qty"), el("span", null, "Unit"), el("span", null, "Total")),
    ...lines.map((l) => h("div", { class: "nf-li" + (l.optional && approved && !l.accepted ? " off" : "") }, h("span", {}, el("b", null, l.name), l.optional ? el("small", "nf-opt", approved ? (l.accepted ? "Optional · accepted" : "Optional · not accepted") : "Optional") : null, l.qty === 0 ? el("small", "nf-opt", "Removed (qty 0)") : null),
      el("span", "n", l.qty == null ? "—" : String(l.qty)), el("span", "n", l.unit == null ? "—" : $m(l.unit)), el("b", "n", lineTotal(l) == null ? "—" : $m(lineTotal(l))))));
}
const totalsBox = (s) => h("div", { class: "nf-tot" }, h("div", {}, el("span", null, "Subtotal"), el("b", null, $m(s.subtotal))), h("div", {}, el("span", null, `Tax (${TAX}%)`), el("b", null, $m(s.tax))), h("div", { class: "big" }, el("span", null, "Total"), el("b", null, $m(s.total))));
function editQuoteLines(q) {
  const lines = clone(curVersion(q).lines); const list = h("div", { class: "nf-edit" });
  const paint = () => list.replaceChildren(...lines.map((l, i) => h("div", { class: "nf-edit-row" }, h("input", { type: "text", value: l.name, oninput: (e) => { l.name = e.target.value; } }),
    h("input", { type: "number", value: l.qty ?? "", step: "any", oninput: (e) => { l.qty = e.target.value === "" ? null : Number(e.target.value); l.total = null; } }),
    h("input", { type: "number", value: l.unit ?? "", step: "any", oninput: (e) => { l.unit = e.target.value === "" ? null : Number(e.target.value); l.total = null; } }),
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: l.optional, onchange: (e) => { l.optional = e.target.checked; } }), " Optional"),
    h("button", { class: "linkish", type: "button", onclick: () => { lines.splice(i, 1); paint(); } }, "Remove"))));
  paint();
  const pick = h("select", {}, h("option", { value: "" }, "+ Add from catalog (today's price)"), ...db.catalog.map((c) => h("option", { value: c.id }, `${c.name} · ${$m(c.price)}/${c.unit}`)));
  pick.addEventListener("change", () => { const c = db.catalog.find((x) => x.id === pick.value); if (c) { lines.push({ id: nid("l"), name: c.name, desc: "", qty: 1, unit: c.price, total: null, optional: false }); paint(); } pick.value = ""; });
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

// ----- Job
function jobPage(v, j) {
  const vs = db.visits.filter((x) => x.jobId === j.id).sort((a, b) => (a.date || "9").localeCompare(b.date || "9"));
  const cos = db.changeOrders.filter((c) => c.jobId === j.id), budget = A.jobBudget(db, j), billed = A.jobBilled(db, j);
  const tm = db.time.filter((t) => t.jobId === j.id), lab = r2(tm.reduce((n, t) => n + t.hours * t.rate, 0));
  const mat = db.materials.filter((m) => m.jobId === j.id), matCost = r2(mat.reduce((n, m) => n + (m.kind === "issue" ? 1 : -1) * m.qty * m.unitCost, 0));
  const prop = get("properties", j.propertyId) || {}, done = vs.filter((x) => x.completedAt).length;
  v.append(h("section", { class: "jv-hero nf-hero" }, el("div", "jv-num", jLabel(j) + " · internal number"), el("h2", "jv-title", j.title), h("div", { class: "jv-who" }, el("b", null, (get("clients", j.clientId) || {}).name), el("span", null, `${prop.label} · ${prop.street}, ${prop.city}`)),
    h("div", { class: "jv-tags" }, tag(j.status), j.readyForInvoicing ? el("span", "tag low", "Ready for invoicing") : null, j.kind === "recurring" ? el("span", "tag", "Recurring") : null),
    h("div", { class: "jv-stats" }, h("div", {}, el("small", null, "Budget"), el("b", null, $m(budget))), h("div", {}, el("small", null, "Visits done"), el("b", null, `${done} of ${vs.length}`)), h("div", {}, el("small", null, "Billed"), el("b", null, $m(billed))),
      h("div", {}, el("small", null, "Margin so far"), el("b", null, budget && (lab || matCost) ? Math.round(100 * (budget - lab - matCost) / budget) + "%" : "No costs yet")))), chain("jobs", j));
  // Scope
  v.append(card("Scope (from the approved quote)", j.lines.length ? linesTable(j.lines, false) : el("p", "note", "No lines yet."),
    ...cos.map((co) => h("div", { class: "nf-co" }, h("div", { class: "nf-card-h" }, el("b", null, `Change order #${co.number}`), tag(co.status === "approved" ? "approved" : "draft")), linesTable(co.lines, false),
      co.status !== "approved" ? h("button", { class: "secondary", type: "button", onclick: () => { const n = prompt("Client's name as signed"); if (n) run(() => A.approveCO(db, co, n)); } }, "Client approved") : null)),
    h("button", { class: "secondary", type: "button", onclick: () => coSheet(j) }, "+ Change order (new scope)")));
  // Visits
  v.append(card("Visits (crew bookings)", el("p", "note", "Completing a visit doesn't complete the job. Crew hours, the client's arrival window, confirmation and completion are kept separately."),
    h("div", { class: "rows" }, ...vs.map((x) => h("button", { class: "row", type: "button", onclick: () => go({ type: "visits", id: x.id }) }, h("span", { class: "sds-row-main" }, el("b", null, fmtD(x.date)), el("small", null, x.date ? `${crewName(x.crewId)} · crew ${x.crewStart}–${x.crewEnd} · client window ${x.arrival}` : "Unscheduled")),
      x.completedAt ? el("span", "tag ok", "Completed") : x.confirmedAt ? el("span", "tag acc", "Confirmed") : x.date ? el("span", "tag", "Booked") : el("span", "tag low", "To schedule"), el("span", "chev", "›")))),
    h("button", { class: "secondary", type: "button", onclick: () => visitSheet(j) }, "+ Add visit(s)")));
  // Labour + materials
  v.append(h("div", { class: "nf-two" },
    card("Labour", tm.length ? h("div", { class: "nf-lines" }, ...tm.map((t) => h("div", { class: "nf-li" }, h("span", {}, el("b", null, t.employee), el("small", null, fmtD(t.date) + " · visit")), el("span", "n", t.hours + " h"), el("span", "n", $m(t.rate) + "/h"), el("b", "n", $m(t.hours * t.rate)))), h("div", { class: "nf-li nf-li-h" }, el("span", null, "Total"), el("span"), el("span"), el("b", "n", $m(lab)))) : el("p", "note", "No time yet. Time entries link to the employee, the visit and the job.")),
    card("Materials (Stockroom movements)", mat.length ? h("div", { class: "nf-lines" }, ...mat.map((m) => h("div", { class: "nf-li" + (m.kind === "return" ? " ret" : "") }, h("span", {}, el("b", null, m.item), el("small", null, (m.kind === "issue" ? "Issued " : "Returned ") + fmtW(m.at))), el("span", "n", (m.kind === "return" ? "−" : "") + m.qty), el("span", "n", $m(m.unitCost)), el("b", "n", (m.kind === "return" ? "−" : "") + $m(m.qty * m.unitCost)))), h("div", { class: "nf-li nf-li-h" }, el("span", null, "Net"), el("span"), el("span"), el("b", "n", $m(matCost)))) : el("p", "note", "Nothing issued yet."),
      el("p", "note", "Each issue and return is a separate history entry; nothing is edited in place."))));
  // Photos, checklist, communications
  v.append(h("div", { class: "nf-two" },
    card("Stage photos & closeout checklist", h("div", { class: "nf-photos" }, ...["Before", "During", "After"].map((st) => { const p = j.photos.find((x) => x.stage === st); return h("figure", { class: p ? "" : "empty" }, el("div", "nf-ph"), el("figcaption", null, p ? `${st}: ${p.label}` : `${st}: none yet`)); })),
      h("div", { class: "nf-check" }, ...j.checklist.map((c) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!c.by, onchange: (e) => { c.by = e.target.checked ? ((C.me && C.me.name) || "You") : null; c.at = e.target.checked ? Date.now() : null; save(); draw(); } }), ` ${c.t}${c.by ? ` · signed off by ${c.by}` : ""}`)))),
    card("Communications (internal: crews never see this)", ...j.internal.map((n) => h("div", { class: "nf-note" }, el("small", null, `${n.by} · ${fmtW(n.at)}`), el("p", null, n.text))),
      h("button", { class: "secondary", type: "button", onclick: () => { const t = prompt("Internal note"); if (t) { j.internal.push({ at: Date.now(), by: (C.me && C.me.name) || "You", text: t }); save(); draw(); } } }, "+ Internal note"),
      vs.find((x) => x.date && !x.completedAt) ? h("div", { class: "nf-msg" }, el("small", null, "Client message preview (not sent)"), el("p", null, clientMsg(j, vs.find((x) => x.date && !x.completedAt)))) : null)));
  // Billing
  const invs = db.invoices.filter((i) => i.jobIds.includes(j.id)), dep = j.quoteId && A.depositLeft(db, j.quoteId);
  const allChecked = j.checklist.every((c) => c.by), allVisits = vs.length && vs.every((x) => x.completedAt);
  v.append(card("Billing", kv([["Budget", `${$m(budget)} (job lines${cos.some((c) => c.status === "approved") ? " + approved change orders" : ""})`], ["Billed so far", $m(billed)], ["Left to bill", $m(budget - billed)], ["Deposit on the quote", dep ? `${$m(dep.p.amount)} · ${$m(dep.left)} not applied yet` : "None"], ["Costs so far", `${$m(lab)} labour + ${$m(matCost)} materials`]]),
    h("div", { class: "rows" }, ...invs.map((i) => { const b = A.invBalance(db, i); return h("button", { class: "row", type: "button", onclick: () => go({ type: "invoices", id: i.id }) }, h("span", { class: "sds-row-main" }, el("b", null, `${iLabel(i)} · ${i.kind}`), el("small", null, `${$m(i.total)} · ${i.issuedAt ? "issued" : "draft"} · ${b.due > 0 ? $m(b.due) + " due" : "paid"}`)), el("span", "chev", "›")); })),
    h("div", { class: "btn-row" },
      !j.readyForInvoicing ? h("button", { class: "secondary", type: "button", onclick: () => run(() => A.readyForInvoicing(db, j)) }, "Ready for invoicing (hand-off)") : null,
      h("button", { class: "primary", type: "button", onclick: () => invoiceSheet(j) }, "+ Invoice"),
      j.status === "open" ? h("button", { class: "secondary", type: "button", onclick: () => { if (!allVisits && !confirm("Some visits aren't completed. Complete the job anyway?")) return; if (!allChecked && !confirm("The closeout checklist isn't signed off. Complete anyway?")) return; run(() => A.completeJob(db, j)); } }, "Complete job") : null)));
}
// Client-facing text: property and time window only. No internal job number, notes, prices or margins.
const clientMsg = (j, x) => { const p = get("properties", j.propertyId) || {}, c = get("clients", j.clientId) || {}; return `Hi ${String(c.name || "").split(" ")[0]}, ProCore Foundation Repair is booked at ${p.street} on ${fmtD(x.date)}. Our crew will arrive between ${String(x.arrival || "").replace(/\.$/, "")}. Reply to this message if you need to change it.`; };
function coSheet(j) {
  const name = h("input", { type: "text", placeholder: "New work" }), qty = h("input", { type: "number", value: "1", step: "any" }), unit = h("input", { type: "number", step: "any" });
  C.openSheet([h("h2", { text: "Change order · " + j.title }), el("p", "note", j.quoteId ? "The approved quote isn't touched. This change order points to the job and the original quote." : "Points to this job."),
    h("div", { class: "fields" }, h("label", { class: "full" }, "Item", name), h("label", {}, "Qty", qty), h("label", {}, "Unit price", unit)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { if (!name.value.trim() || unit.value === "") return C.toast("Enter the item and price."); C.closeSheet();
      run(() => A.changeOrder(db, j, [{ id: nid("col"), name: name.value.trim(), qty: Number(qty.value), unit: Number(unit.value), total: r2(Number(qty.value) * Number(unit.value)) }])); } }, "Draft change order"))]);
}
function visitSheet(j) {
  const date = h("input", { type: "date" }), crew = h("select", {}, ...db.crews.map((c) => h("option", { value: c.id }, c.name))), s1 = h("input", { type: "time", value: "07:00" }), s2 = h("input", { type: "time", value: "15:30" }), win = h("input", { type: "text", value: "8:00–9:00 a.m." });
  const rep = h("select", {}, h("option", { value: "" }, "One-off"), h("option", { value: "daily" }, "Several days in a row"), h("option", { value: "weekly" }, "Weekly (recurring)"), h("option", { value: "monthly" }, "Monthly (recurring)")), count = h("input", { type: "number", value: "3", min: "1", max: "24" });
  C.openSheet([h("h2", { text: "Add visits · " + j.title }), h("div", { class: "fields" }, h("label", {}, "Date (leave blank = unscheduled)", date), h("label", {}, "Crew", crew), h("label", {}, "Crew on site from", s1), h("label", {}, "until", s2), h("label", { class: "full" }, "Client arrival window (what the client sees)", win), h("label", {}, "Repeat", rep), h("label", {}, "How many", count)),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { C.closeSheet();
      run(() => A.addVisits(db, j, { date: date.value || null, crewId: date.value ? crew.value : "", crewStart: s1.value, crewEnd: s2.value, arrival: win.value, repeat: date.value ? rep.value : "", count: Number(count.value) || 1 })); } }, "Add"))]);
}
function visitPage(v, x) {
  const j = get("jobs", x.jobId);
  v.append(h("section", { class: "jv-hero nf-hero" }, el("div", "jv-num", "Visit"), el("h2", "jv-title", fmtD(x.date)), h("div", { class: "jv-tags" }, x.completedAt ? el("span", "tag ok", "Completed") : x.confirmedAt ? el("span", "tag acc", "Confirmed with client") : el("span", "tag", x.date ? "Booked" : "Unscheduled"))), chain("visits", x));
  const date = h("input", { type: "date", value: x.date || "" }), crew = h("select", {}, h("option", { value: "" }, "No crew"), ...db.crews.map((c) => h("option", { value: c.id, selected: c.id === x.crewId }, c.name)));
  v.append(card("Booking", h("div", { class: "fields" }, h("label", {}, "Date", date), h("label", {}, "Crew", crew)), kv([["Crew hours", x.crewStart ? `${x.crewStart}–${x.crewEnd}` : "—"], ["Client arrival window", x.arrival || "—"], ["Confirmed with client", x.confirmedAt ? fmtW(x.confirmedAt) : "Not yet"], ["Completed", x.completedAt ? fmtW(x.completedAt) : "Not yet"]]),
    h("div", { class: "btn-row" }, h("button", { class: "secondary", type: "button", onclick: () => run(() => { x.date = date.value || null; x.crewId = crew.value; audit(db, "visit", x.id, "Visit rescheduled to " + fmtD(x.date)); }) }, "Save booking"),
      !x.confirmedAt && x.date ? h("button", { class: "secondary", type: "button", onclick: () => run(() => { x.confirmedAt = Date.now(); audit(db, "visit", x.id, "Client confirmed the visit"); }) }, "Client confirmed") : null,
      !x.completedAt ? h("button", { class: "primary", type: "button", onclick: () => run(() => A.completeVisit(db, x)) }, "Visit complete") : null),
    j && x.date ? h("div", { class: "nf-msg" }, el("small", null, "Client message preview (not sent)"), el("p", null, clientMsg(j, x))) : null));
}
function invoiceSheet(j) {
  const jobs = db.jobs.filter((x) => x.propertyId === j.propertyId && x.status !== "closed"), boxes = jobs.map((x) => ({ x, b: h("input", { type: "checkbox", checked: x.id === j.id }) }));
  const kind = h("select", {}, h("option", { value: "progress" }, "Progress (part of the job)"), h("option", { value: "final" }, "Final (what's left)")), pct = h("input", { type: "number", value: "50", min: "1", max: "100" }), dep = h("input", { type: "checkbox", checked: true });
  C.openSheet([h("h2", { text: "New invoice" }), el("p", "note", "Bills chosen jobs at this property. Linked by job, never by client name."), ...boxes.map(({ x, b }) => h("label", { class: "check" }, b, ` ${jLabel(x)} · ${x.title} · ${$m(A.jobBudget(db, x) - A.jobBilled(db, x))} left`)),
    h("div", { class: "fields" }, h("label", {}, "Kind", kind), h("label", {}, "Progress %", pct)), h("label", { class: "check" }, dep, " Apply the quote's deposit (only what hasn't been applied yet)"),
    h("div", { class: "actions" }, h("button", { class: "secondary", type: "button", onclick: C.closeSheet }, "Cancel"), h("button", { class: "primary", type: "button", onclick: () => { C.closeSheet();
      run(() => { const inv = A.createInvoice(db, { jobIds: boxes.filter((o) => o.b.checked).map((o) => o.x.id), kind: kind.value, pct: pct.value, applyDeposit: dep.checked }); ui.stack.push({ type: "invoices", id: inv.id }); }); } }, "Draft invoice"))]);
}
function invoicePage(v, i) {
  const b = A.invBalance(db, i), pays = db.payments.filter((p) => p.kind === "payment" && p.applied.some((a) => a.invoiceId === i.id));
  v.append(h("section", { class: "jv-hero nf-hero" }, el("div", "jv-num", iLabel(i) + " · " + i.kind + (i.source ? " · from Jobber" : "")), el("h2", "jv-title", $m(i.total)), h("div", { class: "jv-tags" }, el("span", "tag " + (!i.issuedAt ? "" : b.due <= 0 ? "ok" : "low"), !i.issuedAt ? (b.due <= 0 ? "Draft · covered by the deposit" : "Draft") : b.due <= 0 ? "Paid" : "Issued"))), chain("invoices", i));
  v.append(card("How the balance is worked out", h("div", { class: "nf-lines" }, ...i.lines.map((l) => h("div", { class: "nf-li" }, h("span", {}, el("b", null, l.desc), el("small", null, jLabel(get("jobs", l.jobId) || { number: "?" }))), el("span"), el("span"), el("b", "n", $m(l.amount))))),
    h("div", { class: "nf-tot" }, h("div", {}, el("span", null, "Subtotal"), el("b", null, $m(i.subtotal))), h("div", {}, el("span", null, `Tax (${TAX}%)`), el("b", null, $m(i.tax))), h("div", {}, el("span", null, "Invoice total"), el("b", null, $m(i.total))),
      ...i.depositApplied.map((d) => h("div", {}, el("span", null, `Less deposit (received ${fmtW((db.payments.find((p) => p.id === d.paymentId) || {}).at || Date.now())}, applied once)`), el("b", null, "−" + $m(d.amount)))),
      ...pays.map((p) => h("div", {}, el("span", null, `Less payment ${fmtW(p.at)}`), el("b", null, "−" + $m(p.applied.find((a) => a.invoiceId === i.id).amount)))),
      h("div", { class: "big" }, el("span", null, "Balance due"), el("b", null, $m(b.due))))));
  v.append(card("Events", kv([["Job ready for invoicing", i.jobIds.map((id) => get("jobs", id)).filter((j) => j && j.readyForInvoicing).map((j) => fmtW(j.readyForInvoicing.at)).join(", ") || "—"], ["Invoice issued", i.issuedAt ? fmtW(i.issuedAt) : "Not yet"], ["Cash collected", pays.length ? pays.map((p) => `${$m(p.amount)} on ${fmtW(p.at)}`).join(" · ") : "None yet"]]),
    h("div", { class: "btn-row" }, !i.issuedAt ? h("button", { class: "primary", type: "button", onclick: () => run(() => A.issueInvoice(db, i)) }, "Issue invoice") : null,
      i.issuedAt && b.due > 0 ? h("button", { class: "secondary", type: "button", onclick: () => { const a = prompt("Amount received", String(b.due)); if (a) run(() => A.recordPayment(db, i, Number(a))); } }, "Record payment") : null)));
}
function coPage(v, co) { v.append(h("section", { class: "jv-hero nf-hero" }, el("div", "jv-num", "Change order #" + co.number), el("h2", "jv-title", $m(co.lines.reduce((n, l) => n + lineTotal(l), 0))), h("div", { class: "jv-tags" }, tag(co.status === "approved" ? "approved" : "draft"))), chain("changeOrders", co), card("Lines", linesTable(co.lines, false))); }

// ----- Work pipeline, schedule
function pipelineTab(v) {
  const col = (title, items) => h("section", { class: "nf-col" }, el("h3", null, `${title} (${items.length})`), ...items);
  const it = (type, x, sub, st) => h("button", { class: "nf-pcard", type: "button", onclick: () => go({ type, id: x.id }) }, el("b", null, recLabel(type, x)), el("small", null, sub), st ? tag(st) : null);
  const cn = (x) => (get("clients", x.clientId) || {}).name;
  v.append(h("div", { class: "nf-pipe" },
    col("Requests", db.requests.filter((r) => r.status === "new").map((r) => it("requests", r, cn(r), r.status))),
    col("Quotes", db.quotes.filter((q) => q.status !== "converted").map((q) => it("quotes", q, cn(q), q.status))),
    col("Jobs", db.jobs.filter((j) => j.status === "open").map((j) => it("jobs", j, cn(j) + (j.readyForInvoicing ? " · ready for invoicing" : ""), j.status))),
    col("Invoices owing", db.invoices.filter((i) => A.invBalance(db, i).due > 0).map((i) => it("invoices", i, `${cn(i)} · ${$m(A.invBalance(db, i).due)} due`, null)))));
}
function scheduleTab(v) {
  const vs = db.visits.slice().sort((a, b) => (a.date || "9").localeCompare(b.date || "9"));
  v.append(el("h2", null, "Visits"), h("div", { class: "rows" }, ...vs.map((x) => { const j = get("jobs", x.jobId) || {}; return h("button", { class: "row", type: "button", onclick: () => go({ type: "visits", id: x.id }) }, h("span", { class: "sds-row-main" }, el("b", null, `${fmtD(x.date)} · ${crewName(x.crewId)}`), el("small", null, `${j.title} · ${(get("properties", j.propertyId) || {}).street || ""}`)), x.completedAt ? el("span", "tag ok", "Completed") : x.date ? null : el("span", "tag low", "To schedule"), el("span", "chev", "›")); })));
}
// ----- Crew view: only their visits, only what they need on site.
function crewHome(v) {
  const mine = db.visits.filter((x) => x.crewId === ui.as).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  v.append(h("div", { class: "nf-banner crew" }, el("b", null, "What " + crewName(ui.as) + " sees"), el("span", null, "Only their visits. No prices, pay rates, margins, internal notes or billing.")));
  if (!mine.length) v.append(el("p", "note", "No visits for this crew."));
  mine.forEach((x) => { const j = get("jobs", x.jobId) || { lines: [], checklist: [] }, p = get("properties", j.propertyId) || {}, c = get("clients", j.clientId) || {};
    v.append(card(`${fmtD(x.date)} · on site ${x.crewStart}–${x.crewEnd}`, kv([["Job", j.title], ["Client", c.name], ["Address", `${p.street}, ${p.city}`], ["Access", p.access]]),
      el("div", "section-title", "Scope"), h("ul", { class: "nf-ul" }, ...j.lines.filter((l) => (l.qty ?? 1) !== 0).map((l) => el("li", null, `${l.name}${l.qty != null ? " × " + l.qty : ""}`))),
      el("div", "section-title", "Closeout checklist"), h("ul", { class: "nf-ul" }, ...j.checklist.map((c2) => el("li", null, (c2.by ? "✓ " : "☐ ") + c2.t))),
      x.completedAt ? el("span", "tag ok", "Completed") : el("p", "note", "Crews mark their visit complete and sign the checklist from here (sandbox shows it read-only).")));
  });
}

// ----- Jobber sync
function syncTab(v) {
  const s = db.jobber, ops = syncPlan(db), n = (op) => ops.filter((o) => o.op === op);
  v.append(card("Read-only Jobber sync (simulated)", el("p", "note", `Connected account: ${s.payload.account}. Records are matched by Jobber's own ids scoped to this account, never by names or display numbers. Line quantities, unit prices and totals come from Jobber's line data as they are: blanks stay blank, zeros stay zero, today's catalog prices are never used to fill history. Nothing is written to Jobber and no messages or invoices go out. In the real app the Jobber token would live in a server function, not on the phone.`),
    kv([["Last run", s.runs[0] ? `${fmtW(s.runs[0].at)} · ${s.runs[0].insert} new, ${s.runs[0].update} updated, ${s.runs[0].conflict} conflicts, ${s.runs[0].same} unchanged` : "Never"], ["Runs", String(s.runs.length)]])));
  const row = (o) => h("div", { class: "nf-op " + o.op }, el("span", "tag " + ({ insert: "acc", update: "low", conflict: "out", same: "" })[o.op], { insert: "New", update: "Update", conflict: "Conflict", same: "Same" }[o.op]), h("span", {}, el("b", null, `${o.type.replace(/s$/, "")} · ${o.localId && get(o.type, o.localId) ? recLabel(o.type, get(o.type, o.localId)) : o.fields.name || o.fields.title || o.fields.issue || o.fields.label || o.fields.date || ""}`),
    ...(o.changes || []).map((c) => el("small", null, `${c.f}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`)), ...(o.conflicts || []).map((c) => el("small", "nf-warn", `${c.f}: ${c.why}`)), o.why ? el("small", "nf-warn", o.why) : null));
  v.append(card(`Preview of the next run: ${n("insert").length} new · ${n("update").length} updates · ${n("conflict").length} conflicts · ${n("same").length} unchanged`,
    h("div", { class: "nf-ops" }, ...ops.filter((o) => o.op !== "same").map(row)), ops.every((o) => o.op === "same") ? el("p", "note", "Everything matches. Running again changes nothing.") : null,
    h("div", { class: "btn-row" }, h("button", { class: "primary", type: "button", onclick: () => run(() => { const r = syncApply(db, syncPlan(db)); C.toast(`Sync: ${r.insert} new, ${r.update} updated, ${r.conflict} conflicts`, 3500); }) }, "Run sync"))));
  v.append(card("Pretend something changed in Jobber", el("p", "note", "Each button edits the simulated Jobber data only, so you can see what the next sync does."),
    h("div", { class: "btn-row" },
      h("button", { class: "secondary", type: "button", onclick: () => run(() => { s.payload.productsOrServices[0].defaultUnitPrice = 62; s.payload.productsOrServices[1].defaultUnitPrice = 18; db.catalog[0].price = 62; db.catalog[1].price = 18; audit(db, "catalog", "", "Catalog: discharge line now $62/ft, elbow kit $18"); }) }, "Raise catalog prices"),
      h("button", { class: "secondary", type: "button", onclick: () => run(() => { s.payload.clients[0].phone = "613-555-0177"; }) }, "Gina's phone changes in Jobber"),
      h("button", { class: "secondary", type: "button", onclick: () => run(() => { s.payload.quotes[0].lineItems[0].quantity = 18; s.payload.quotes[0].lineItems[0].totalPrice = 990; }) }, "Someone edits Gina's approved quote in Jobber"),
      h("button", { class: "secondary", type: "button", onclick: () => run(() => { s.payload.jobs[0].visits.push({ id: gid("Visit", 800 + s.payload.jobs[0].visits.length + 2), date: "2024-07-02", completed: true }); }) }, "A visit is added in Jobber"))));
}

// ----- Acceptance checks: run on a fresh copy of the sample data, through the same functions the screens use.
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
    const vs = A.addVisits(s, jobs[1], { date: today(), crewId: s.crews[0].id, repeat: "daily", count: 3 }); A.completeVisit(s, vs[0]);
    ok("A job with several visits stays open after the first visit", jobs[1].status === "open" && vs.length === 3, `${vs.length} visits, 1 completed → job is "${jobs[1].status}".`);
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
function checksTab(v) {
  const res = runChecks(), pass = res.filter((r) => r.pass).length;
  v.append(card(`Acceptance checks: ${pass} of ${res.length} pass`, el("p", "note", "Run on a fresh copy of the sample data through the same code the screens use. Your sandbox data isn't touched."),
    h("div", { class: "nf-checks" }, ...res.map((r) => h("div", { class: "nf-chk " + (r.pass ? "pass" : "fail") }, el("span", "nf-chk-i", r.pass ? "✓" : "✗"), h("div", {}, el("b", null, r.name), el("small", null, r.detail))))),
    h("button", { class: "secondary", type: "button", onclick: draw }, "Run again")));
}
function logTab(v) { v.append(card("History (audit trail)", h("div", { class: "nf-log" }, ...db.audit.slice(0, 120).map((a) => h("div", {}, el("small", null, `${fmtW(a.at)} · ${a.by}`), el("span", null, a.text)))))); }

// ----- Plan: what stays, what's added, record model, screens, migration, open questions
function planTab(v) {
  const list = (items) => h("ul", { class: "nf-ul" }, ...items.map((t) => el("li", null, t)));
  v.append(card("What I'd keep", list([
    "Stockroom as it is: items, checkouts and returns (already linked by job number), trucks, tools, orders.",
    "Time clock and Jobber timesheet import: entries get a visit id as well as the job number.",
    "Line items (price book) and the per-job frozen copy: becomes the approved quote's lines.",
    "Job page costing (labour, materials, profit), Job Scheduling (becomes visits), checklists, write-ups, change orders, warranty, crews, roles."])),
    card("What I'd add, and why", list([
      "Clients and Properties as their own records. Today the Job List stores a customer name and address on each job; billing and site get mixed and two sites of one client can't be told apart.",
      "Requests, Quotes (versions + a frozen approved copy), Visits, Invoices and Payments, each linked by id to where it came from.",
      "Change orders linked to the job and the original quote (today they're linked by PO text).",
      "An audit trail on every record, and import keys (account + Jobber id) instead of job numbers or names.",
      "A server function for the Jobber connection so the token never sits on a phone."])),
    card("Record model", el("pre", { class: "nf-pre" }, `Company
 └ Client (billing)          ── 1..n ─▶ Property (work address, access)
     Property ─▶ Request (issue, photos, assessment) ─▶ Quote? ─▶ Job(s)
                                         └────────────────────▶ Job (no quote)
     Quote: versions[] + approved (frozen: lines, options, tax, signature, deposit)
            lineToJob{} so each approved line lands on one job only
     Job: lines (copied from the quote) + change orders ─▶ budget
          ├ Visits (date | unscheduled, crew hours, client window, confirmed, completed)
          ├ Time entries (employee, visit, job)      ├ Material movements (issue / return)
          ├ Photos by stage, closeout checklist      └ Internal notes
     Invoice (one property): lines → jobs/visits, deposit applied (once), issued
     Payment: deposit (on the quote) | payment (on an invoice), applied[]`)),
    card("Screen flow", list(["Home › Clients › Client (billing + each property with its requests, quotes, jobs, visits, invoices).", "Any record shows Came from / Created chips that open the linked records.",
      "Request › Make a quote or Go straight to a job. Quote › versions › Sent › Changes / Approved (sign, options, deposit) › Convert (preview per job).", "Job › scope, change orders, visits, labour, materials, photos and checklist, internal notes, billing (ready for invoicing › invoice › payment).",
      "Crews: My visits only (address, access, scope without prices, checklist).", "Admin › Jobber sync: preview › run, conflicts listed."])),
    card("Migration plan (nothing changes in production until you say so)", list(["1. Read-only Jobber sync into new collections (clients, properties, requests, quotes, jobs, visits, invoices, payments) keyed by account + Jobber id. Today's Job List keeps working.",
      "2. Link existing records: Job List entries, Job Scheduling days, punches, checkouts and change orders get the new job id next to the job number. Preview and audit first; nothing is overwritten.",
      "3. Switch screens one at a time (client page, job page, schedule → visits), with the old screen still there until you're happy.", "4. New Firestore rules for the new collections: crews read only their visits and the job details they need; pay, margins, internal notes and billing stay admin-only.", "5. Only then: creating quotes, jobs and invoices here (if Stockroom becomes the replacement)."])),
    card("Questions for you (the sandbox assumes the answer shown)", list(["1. Companion to Jobber or eventual replacement? Sandbox assumes companion first: read-only from Jobber, built so it can replace Jobber later.",
      "2. Who can approve quotes, schedule crews, close jobs and release invoices? Sandbox assumes: admin does all four; foremen complete visits and sign checklists.",
      "3. What must work offline, and will other companies use the app? Sandbox assumes: crew side (visits, checklist, photos, time, materials) offline; office side online; one company, but every record carries a company id so others could be added."])));
}

// ---------- styles ----------
const CSS = `
.nf-top { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; margin: 8px 0 10px; }
.nf-banner { display: flex; flex-direction: column; gap: 2px; padding: 10px 14px; border-radius: 14px; background: var(--accent-soft); border: 1px dashed var(--accent); flex: 1 1 320px; }
.nf-banner span { font-size: .85rem; color: var(--muted); } .nf-banner.crew { margin-bottom: 12px; }
.nf-tools { display: flex; gap: 8px; flex-wrap: wrap; } .nf-as { padding: 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--surface); }
.nf-tabs { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 4px; margin-bottom: 12px; }
.nf-tab { flex: none; padding: 8px 14px; border-radius: 999px; border: 1px solid var(--line); background: var(--surface); font-weight: 600; }
.nf-tab.on { background: var(--fg); color: var(--bg); border-color: var(--fg); }
.nf-row-h, .nf-card-h { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 10px; } .nf-row-h h2 { margin: 0; } .nf-card-h h3 { margin: 0; }
.nf-hero .jv-num { position: relative; z-index: 1; display: inline-block; font-size: .8rem; color: rgba(255,255,255,.7); }
.nf-chain { display: flex; flex-direction: column; gap: 6px; margin: 0 0 12px; padding: 10px 12px; border-radius: 12px; background: var(--sunk); }
.nf-chain > div { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; } .nf-chain small { width: 76px; color: var(--muted); font-weight: 700; font-size: .72rem; text-transform: uppercase; letter-spacing: .04em; }
.nf-chip { border: 1px solid var(--line); background: var(--surface); border-radius: 999px; padding: 4px 10px; font-size: .82rem; font-weight: 600; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nf-chip.quotes { border-color: #8bb6ef; } .nf-chip.jobs { border-color: var(--accent); } .nf-chip.invoices { border-color: #7fd18f; }
.nf-src { font-size: .82rem; color: var(--muted); }
.nf-grps { display: grid; gap: 10px; } @media (min-width: 900px) { .nf-grps { grid-template-columns: 1fr 1fr; } }
.nf-grp-h { font-size: .78rem; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; margin: 4px 0 6px; } .nf-none { color: var(--muted); }
.nf-lines { border: 1px solid var(--line); border-radius: 12px; overflow: hidden; margin-bottom: 10px; }
.nf-li { display: grid; grid-template-columns: minmax(0, 1fr) 60px 90px 100px; gap: 8px; padding: 9px 12px; align-items: center; font-variant-numeric: tabular-nums; } .nf-li + .nf-li { border-top: 1px solid var(--line); }
.nf-li small { display: block; color: var(--muted); font-size: .78rem; } .nf-li .n { text-align: right; } .nf-li.off { opacity: .55; } .nf-li.ret { color: var(--muted); }
.nf-li-h { background: var(--sunk); font-size: .8rem; font-weight: 700; color: var(--muted); } .nf-opt { color: var(--accent-ink) !important; }
@media (max-width: 560px) { .nf-li { grid-template-columns: minmax(0, 1fr) auto auto; } .nf-li > :nth-child(3) { display: none; } }
.nf-tot { display: grid; gap: 4px; margin: 4px 0 10px; } .nf-tot > div { display: flex; justify-content: space-between; gap: 10px; } .nf-tot span { color: var(--muted); } .nf-tot .big { border-top: 1px solid var(--line); padding-top: 6px; font-size: 1.1rem; } .nf-tot .big span { color: var(--fg); font-weight: 700; }
.nf-warn { color: var(--low); } .nf-co { border: 1px dashed var(--line); border-radius: 12px; padding: 10px; margin: 10px 0; }
.nf-two { display: grid; gap: 0 12px; } @media (min-width: 900px) { .nf-two { grid-template-columns: 1fr 1fr; } }
.nf-photos { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; } .nf-photos figure { margin: 0; width: 110px; } .nf-photos figcaption { font-size: .75rem; color: var(--muted); margin-top: 4px; }
.nf-ph { height: 76px; border-radius: 10px; background: linear-gradient(135deg, #9aa7b2, #6d7a86); } .nf-photos figure.empty .nf-ph { background: var(--sunk); border: 1px dashed var(--line); }
.nf-check { display: grid; gap: 6px; } .nf-note { border-left: 3px solid var(--accent); padding: 4px 10px; margin-bottom: 8px; } .nf-note p { margin: 2px 0 0; } .nf-note small, .nf-msg small { color: var(--muted); }
.nf-msg { margin-top: 10px; padding: 10px 12px; border-radius: 12px; background: var(--sunk); } .nf-msg p { margin: 4px 0 0; }
.nf-edit { display: grid; gap: 8px; margin-bottom: 8px; } .nf-edit-row { display: grid; grid-template-columns: minmax(0, 1fr) 70px 90px auto auto; gap: 6px; align-items: center; } .nf-edit-row input[type=text], .nf-edit-row input[type=number] { width: 100%; padding: 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); }
@media (max-width: 560px) { .nf-edit-row { grid-template-columns: 1fr 1fr; } .nf-edit-row > :first-child { grid-column: 1 / -1; } }
.nf-alloc { display: flex; justify-content: space-between; gap: 10px; align-items: center; padding: 6px 0; border-bottom: 1px solid var(--line); } .nf-alloc select { padding: 6px; border-radius: 8px; }
.nf-prev { display: grid; gap: 10px; } .nf-prev-job { border: 1px solid var(--line); border-radius: 12px; padding: 10px; } .nf-prev-job input { width: 100%; font-weight: 700; padding: 6px 8px; border: 1px solid var(--line); border-radius: 8px; margin-bottom: 6px; background: var(--surface); }
.nf-prev-l { display: flex; justify-content: space-between; gap: 10px; font-size: .9rem; padding: 3px 0; } .nf-prev-l.tot { border-top: 1px solid var(--line); margin-top: 4px; padding-top: 6px; }
.nf-pipe { display: grid; gap: 12px; } @media (min-width: 900px) { .nf-pipe { grid-template-columns: repeat(4, 1fr); } }
.nf-col { background: var(--sunk); border-radius: 14px; padding: 10px; } .nf-col h3 { margin: 2px 4px 8px; font-size: .95rem; }
.nf-pcard { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; width: 100%; text-align: left; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 10px; margin-bottom: 8px; } .nf-pcard small { color: var(--muted); }
.nf-ops { display: grid; gap: 6px; max-height: 420px; overflow: auto; margin-bottom: 10px; } .nf-op { display: flex; gap: 10px; align-items: flex-start; } .nf-op small { display: block; font-size: .8rem; color: var(--muted); overflow-wrap: anywhere; } .nf-op small.nf-warn { color: var(--low); }
.nf-checks { display: grid; gap: 8px; margin-bottom: 10px; } .nf-chk { display: flex; gap: 12px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--line); } .nf-chk small { display: block; color: var(--muted); margin-top: 2px; }
.nf-chk-i { flex: none; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; font-weight: 800; color: #fff; } .nf-chk.pass .nf-chk-i { background: #2b7a3d; } .nf-chk.fail .nf-chk-i { background: #d40000; } .nf-chk.fail { border-color: var(--out); }
.nf-log { display: grid; gap: 6px; } .nf-log > div { display: flex; flex-direction: column; } .nf-log small { color: var(--muted); }
.nf-ul { margin: 0 0 6px; padding-left: 20px; } .nf-ul li { margin: 3px 0; }
.nf-pre { white-space: pre; overflow-x: auto; font-family: var(--f-mono); font-size: .8rem; background: var(--sunk); padding: 12px; border-radius: 10px; margin: 0; }
`;

// ---------- entry ----------
export function renderNewFeature(view, ctx) {
  C = ctx;
  if (!document.getElementById("nf-style")) { const st = document.createElement("style"); st.id = "nf-style"; st.textContent = CSS; document.head.append(st); }
  if (!db) { db = load(); if (!db || db.v !== 1) { db = seed(); save(); } }
  view.replaceChildren(); root = h("div", { class: "nf" }); view.append(root); draw();
}
export const _test = { A, seed, syncPlan, syncApply, runChecks: () => { if (!db) db = seed(); return runChecks(); } };
