// Jobber link for foremen's daily assignments.
//
// The Jobber app's client ID and secret live only here, as Firebase secrets (JOBBER_CLIENT_ID,
// JOBBER_CLIENT_SECRET). The access and refresh tokens Jobber hands back are kept in
// wfJobberAuth/token, which the app can't read (rules deny it). Nothing here edits or deletes
// anything in Jobber: the only write is adding a note to a job at the end of the day.
//
//   ?action=connect   admin    -> the Jobber sign-in link (an admin approves the app once)
//   /callback         Jobber   -> sends the browser back to the app after approving (the redirect URL)
//   ?action=status    admin    -> connected or not
//   ?action=users     admin    -> Jobber team members, to link each crew to its Jobber people
//   ?action=load      foreman  -> today's Jobber visits for their crew become assignments
//   ?action=end       foreman  -> builds the day's PDF and adds a note to the Jobber job
//   ?action=sync      admin, field manager -> reads Jobber visits into Job Scheduling (read-only; also every 30 min)
//   ?action=report&k= anyone with the link in the Jobber note -> that day's PDF
//
// Multi-day jobs: the note ends with a "PROCORE-DATA:" line (day number, what's left). The next
// load reads the job's notes and carries that over, so the crew picks up where they left off.

const crypto = require("crypto");
const PDFDocument = require("pdfkit");

const API = process.env.JOBBER_BASE || "https://api.getjobber.com";
const GQL_VERSION = process.env.JOBBER_GQL_VERSION || "2025-04-16";
const APP_URL = process.env.APP_URL || "https://dawnofage.github.io/Stockroom/";
const SELF_URL = process.env.JOBBER_SELF_URL || "https://northamerica-northeast1-stockroom-743b4.cloudfunctions.net/jobberApi";
const DATA_TAG = "PROCORE-DATA:";
// The address to enter as the redirect URL in the Jobber Developer Center (exactly this).
const CALLBACK = SELF_URL + "/callback";

module.exports = function makeJobber({ db, TZ, getAuth, ID, SECRET }) {
  const schedSync = require("./schedsync")({ db, TZ });
  const val = (x) => { const v = String(x.value() || "").trim(); return v && v !== "unset" ? v : ""; };
  const backTo = (r) => { const u = new URL(APP_URL); u.searchParams.set("jobber", r); return u.toString(); };
  const fail = (status, msg, code) => Object.assign(new Error(msg), { status, code: code || "" });
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const dayOf = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
  const clock = (t) => !t ? "" : new Date(t).toLocaleTimeString("en-CA", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  const longDay = (k) => new Date(k + "T12:00:00Z").toLocaleDateString("en-CA", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const authRef = db.collection("wfJobberAuth").doc("token");
  const stateRef = db.collection("wfJobberAuth").doc("state");
  const metaRef = db.collection("wfJobberMeta").doc("status");
  const cfgRef = db.collection("wfJobberMeta").doc("config");

  // ---------- OAuth ----------
  const jwtExp = (t) => { try { const p = JSON.parse(Buffer.from(String(t).split(".")[1], "base64url").toString()); return p.exp ? p.exp * 1000 : null; } catch (e) { return null; } };
  async function tokenCall(form) {
    const res = await fetch(API + "/api/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(Object.assign({ client_id: val(ID), client_secret: val(SECRET) }, form)).toString() });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.access_token) throw fail(502, "Jobber didn't accept the sign-in (" + res.status + "). Connect Jobber again in Admin Tools.", "auth");
    return { access: d.access_token, refresh: d.refresh_token || "", exp: jwtExp(d.access_token) || Date.now() + 55 * 60e3 };
  }
  let tokCache = null;
  async function accessToken() {
    if (!val(ID) || !val(SECRET)) throw fail(503, "The Jobber app keys aren't set up yet.", "nokey");
    if (tokCache && tokCache.exp - Date.now() > 120e3) return tokCache.access;
    return db.runTransaction(async (tx) => {
      const s = await tx.get(authRef); const t = s.data();
      if (!t || !t.refresh) throw fail(503, "Jobber isn't connected yet. An admin connects it in Admin Tools › Jobber.", "notconnected");
      if (t.exp - Date.now() > 120e3) { tokCache = t; return t.access; }
      // Jobber may rotate the refresh token: save the new one before anything else uses the old one.
      const n = await tokenCall({ grant_type: "refresh_token", refresh_token: t.refresh });
      const save = { access: n.access, refresh: n.refresh || t.refresh, exp: n.exp, refreshedAt: Date.now(), connectedAt: t.connectedAt || null, connectedBy: t.connectedBy || "" };
      tx.set(authRef, save); tokCache = save; return n.access;
    });
  }

  // ---------- GraphQL (every Jobber query and mutation is in this block) ----------
  async function gql(query, variables) {
    let res, tries = 0;
    for (;;) {
      res = await fetch(API + "/api/graphql", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json",
        Authorization: "Bearer " + await accessToken(), "X-JOBBER-GRAPHQL-VERSION": GQL_VERSION }, body: JSON.stringify({ query, variables: variables || {} }) });
      if (res.status === 401 && tries++ < 1) { tokCache = null; await authRef.set({ exp: 0 }, { merge: true }); continue; }
      if (res.status === 429 && tries++ < 3) { await new Promise((r) => setTimeout(r, 1500 * tries)); continue; }
      break;
    }
    const d = await res.json().catch(() => ({}));
    const throttled = (d.errors || []).some((e) => /throttl/i.test(e.message || "") || (e.extensions && e.extensions.code === "THROTTLED"));
    if (!res.ok || (d.errors && d.errors.length && !d.data)) {
      console.error("jobber gql", res.status, JSON.stringify(d.errors || d).slice(0, 800));
      throw fail(502, throttled ? "Jobber is busy. Try again in a minute." : "Jobber returned an error (" + res.status + "): " + String(((d.errors || [])[0] || {}).message || "").slice(0, 160), "jobber");
    }
    return d.data;
  }
  const Q_USERS = `query Users($cursor: String) { users(first: 100, after: $cursor) { nodes { id name { full } email { raw } } pageInfo { hasNextPage endCursor } } }`;
  const Q_VISITS = `query Visits($after: ISO8601DateTime!, $before: ISO8601DateTime!, $cursor: String) {
    visits(first: 50, after: $cursor, filter: { startAt: { after: $after, before: $before } }) {
      nodes { id title startAt endAt allDay instructions
        assignedUsers { nodes { id name { full } } }
        job { id jobNumber title instructions client { name } property { address { street city province postalCode } } } }
      pageInfo { hasNextPage endCursor } } }`;
  const Q_NOTES = `query JobNotes($id: EncodedId!) { job(id: $id) { id notes(first: 30) { nodes { ... on JobNote { id message createdAt } } } } }`;
  const M_NOTE = `mutation AddNote($jobId: EncodedId!, $input: JobCreateNoteInput!) { jobCreateNote(jobId: $jobId, input: $input) { jobNote { id } userErrors { message path } } }`;

  async function allPages(query, vars, pick) {
    const out = []; let cursor = null;
    for (let i = 0; i < 20; i++) {
      const c = pick(await gql(query, Object.assign({}, vars, { cursor })));
      out.push(...((c && c.nodes) || []));
      if (!c || !c.pageInfo || !c.pageInfo.hasNextPage) break; cursor = c.pageInfo.endCursor;
    }
    return out;
  }
  const jobberUsers = () => allPages(Q_USERS, {}, (d) => d.users).then((l) => l.map((u) => ({ id: u.id, name: (u.name && u.name.full) || "", email: (u.email && u.email.raw) || "" })));
  async function jobNotes(jobId) { const d = await gql(Q_NOTES, { id: jobId }); return ((d.job && d.job.notes && d.job.notes.nodes) || []).filter((n) => n && n.message); }
  async function addNote(jobId, message) {
    const d = await gql(M_NOTE, { jobId, input: { message } });
    const r = d && d.jobCreateNote; const errs = (r && r.userErrors) || [];
    if (!r || errs.length) throw fail(502, "Jobber didn't add the note: " + (errs.map((e) => e.message).join("; ") || "no answer"), "jobber");
    return (r.jobNote && r.jobNote.id) || "";
  }

  // ---------- who's asking ----------
  async function who(req) {
    const tok = String(req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!tok) throw fail(401, "Sign in first.");
    let t; try { t = await getAuth().verifyIdToken(tok); } catch (e) { throw fail(401, "Sign in again."); }
    const me = (await db.collection("users").doc(t.uid).get()).data();
    if (!me || me.active !== true) throw fail(403, "Your account isn't active.");
    return Object.assign({ uid: t.uid }, me);
  }
  const needAdmin = (me) => { if (me.role !== "admin") throw fail(403, "Only admins can do this."); };
  const needForeman = (me) => { if (me.role !== "foreman" || !me.crewId) throw fail(403, "Only a foreman with a crew can load Jobber assignments."); };

  // ---------- progress code inside the note ----------
  const encodeData = (o) => DATA_TAG + Buffer.from(JSON.stringify(o)).toString("base64url");
  function readData(message) {
    const m = String(message || "").match(new RegExp(DATA_TAG.replace(/[-]/g, "\\-") + "([A-Za-z0-9_-]+)"));
    if (!m) return null; try { return JSON.parse(Buffer.from(m[1], "base64url").toString()); } catch (e) { return null; }
  }

  // ---------- load: today's visits for the foreman's crew ----------
  const addr = (p) => { const a = p && p.address; return a ? [a.street, a.city, a.province].filter(Boolean).join(", ") : ""; };
  async function load(me) {
    needForeman(me);
    await accessToken(); // "not connected" comes before "crew not linked"
    const crew = (await db.collection("crews").doc(me.crewId).get()).data() || {};
    const ids = new Set(crew.jobberUserIds || []);
    if (!ids.size) throw fail(409, "The office hasn't linked your crew to its Jobber team members yet.", "nomap");
    const day = today(), [dayStart, dayEnd] = range(day);
    // Look back two weeks for visits that started earlier and run through today (multi-day visits).
    const from = new Date(Date.parse(dayStart) - 14 * 864e5).toISOString();
    const visits = await allPages(Q_VISITS, { after: from, before: dayEnd }, (d) => d.visits);
    const mine = visits.filter((v) => v && v.job && ((v.assignedUsers && v.assignedUsers.nodes) || []).some((u) => ids.has(u.id))
      && Date.parse(v.startAt) < Date.parse(dayEnd) && (!v.endAt || Date.parse(v.endAt) >= Date.parse(dayStart)));
    const cfg = (await cfgRef.get()).data() || {};
    const out = [];
    for (const v of mine) {
      const id = `jb_${String(v.id).replace(/[^A-Za-z0-9_-]/g, "")}_${day}`.slice(0, 140);
      const ref = db.collection("wfAssignments").doc(id);
      const prev = (await ref.get()).data();
      const j = v.job;
      let carry = null;
      try {
        const notes = await jobNotes(j.id);
        const past = notes.map((n) => ({ n, d: readData(n.message) })).filter((x) => x.d && x.d.date && x.d.date < day).sort((a, b) => (b.d.date + (b.d.at || 0)).localeCompare(a.d.date + (a.d.at || 0)));
        if (past.length) { const p = past[0].d; carry = { fromDate: p.date, day: (Number(p.day) || 1) + 1, left: String(p.left || "").slice(0, 2000), note: String(p.note || "").slice(0, 2000), final: !!p.final, crew: (p.crew || []).slice(0, 20), report: p.k ? SELF_URL + "?action=report&k=" + p.k : "" }; }
      } catch (e) { console.warn("notes", j.id, e.message); }
      const base = { kind: "crew", source: "jobber", crewId: me.crewId, assigneeUid: "", jobberJobId: j.id, jobberVisitId: v.id,
        jobNumber: j.jobNumber != null ? String(j.jobNumber) : "", title: v.title || j.title || "Jobber job", jobTitle: j.title || "",
        clientName: (j.client && j.client.name) || "", address: addr(j.property), instructions: [v.instructions, j.instructions].filter(Boolean).join("\n\n").slice(0, 4000),
        date: day, days: 1, stageId: id, carry, jobberUsers: ((v.assignedUsers && v.assignedUsers.nodes) || []).map((u) => (u.name && u.name.full) || "").filter(Boolean),
        updatedAt: Date.now(), updatedBy: "Jobber" };
      if (!prev) await ref.set(Object.assign(base, { status: "assigned", checklistIds: (cfg.checklistIds || []).slice(0, 20), createdAt: Date.now(), createdBy: "Jobber", files: [] }));
      else await ref.set(base, { merge: true }); // keep status, checklists and times already on it
      out.push(id);
    }
    return { day, ids: out, crew: crew.name || "" };
  }

  // ---------- the day's report ----------
  const PF = { pass: ["Pass", "Fail", "N/A"], done: ["Done", "Issue", "N/A"], ok: ["OK", "Defect", "N/A"] }, PFK = ["pass", "fail", "na"];
  function answerText(it, a) {
    if (!a) return ""; const v = a.v;
    switch (it.type) {
      case "check": return v === true ? "Ticked" : "Not ticked";
      case "yesno": return v === "yes" ? "Yes" : v === "no" ? "No" : "";
      case "passfail": return v ? (PF[it.labels || "pass"] || PF.pass)[PFK.indexOf(v)] || String(v) : "";
      case "number": return v == null || v === "" ? "" : `${v}${it.unit ? " " + it.unit : ""}`;
      case "multi": return (v || []).join(", ");
      case "photo": return `${(a.photos || []).length} photo${(a.photos || []).length === 1 ? "" : "s"}`;
      case "signature": return v ? "Signed" : "";
      case "rating": return v ? `${v} of 5` : "";
      case "pick": return v ? v.label || "" : "";
      case "location": return v && v.lat != null ? `${Number(v.lat).toFixed(5)}, ${Number(v.lng).toFixed(5)}` : "";
      case "info": return v === true ? "Read and understood" : "";
      case "datetime": return v ? (it.mode === "time" ? String(v) : it.mode === "date" ? String(v) : `${dayOf(v)} ${clock(v)}`) : "";
      default: return v == null ? "" : typeof v === "object" ? "" : String(v);
    }
  }
  const SKIP = new Set(["heading", "info"]);
  async function compile(a, present) {
    const day = a.date;
    // Crew: everyone in the crew, who was there (foreman's pick), and their punches that day.
    const users = (await db.collection("users").where("crewId", "==", a.crewId).get()).docs.map((d) => Object.assign({ id: d.id }, d.data())).filter((u) => u.active !== false && u.role !== "sub");
    const punches = (await db.collection("punches").where("date", "==", day).get()).docs.map((d) => d.data()).filter((p) => p.crewId === a.crewId || users.some((u) => u.id === p.uid));
    const pick = new Set(present && present.length ? present : punches.map((p) => p.uid));
    const crew = users.filter((u) => pick.has(u.id)).map((u) => { const ps = punches.filter((p) => p.uid === u.id).sort((x, y) => x.inAt - y.inAt);
      return { name: u.name || u.username || "", role: u.role === "foreman" ? "Foreman" : "Crew", in: ps.length ? ps[0].inAt : null, out: ps.length ? ps[ps.length - 1].outAt || null : null }; });
    // Checklists: the ones on this assignment, plus anything the crew completed that day.
    const runs = new Map();
    (await db.collection("checklistRuns").where("period", "==", "od-wf" + a.stageId).get()).docs.forEach((d) => runs.set(d.id, d.data()));
    (await db.collection("checklistRuns").where("date", "==", day).get()).docs.forEach((d) => { const r = d.data(); if (pick.has(r.uid) || users.some((u) => u.id === r.uid)) runs.set(d.id, r); });
    const checklists = [...runs.entries()].filter(([, r]) => r.status === "complete").sort((x, y) => (x[1].completedAt || 0) - (y[1].completedAt || 0)).map(([id, r]) => {
      const items = (r.items || []).filter((it) => !SKIP.has(it.type) && it.id && r.answers && r.answers[it.id]);
      return { runId: id, name: r.name || "Checklist", by: r.userName || "", at: r.completedAt || null, flags: (r.flagList || []).map((f) => ({ label: f.label || "", value: f.value || "", note: f.note || "" })),
        notes: typeof r.notes === "string" ? r.notes : "", rows: items.map((it) => ({ q: it.label || "", a: answerText(it, r.answers[it.id]), note: (r.answers[it.id] || {}).note || "",
          photos: it.type === "photo" ? (r.answers[it.id].photos || []).length : 0, item: it.id })) };
    });
    // Onsite reports filed against this assignment (no prices: change orders here carry none).
    const reports = [];
    const rq = async (col, kind, text) => (await db.collection(col).where("asgId", "==", a.id).get()).docs.forEach((d) => { const x = d.data(); reports.push({ kind, number: x.number || "", text: text(x).slice(0, 1500), by: x.createdByName || "", at: x.createdAt || null, photos: (x.photos || []).length || (x.photos && x.photos.length) || 0 }); });
    await rq("changeOrders", "Change order", (x) => [x.problem && "Problem: " + x.problem, x.recommendation && "Recommendation: " + x.recommendation].filter(Boolean).join("\n"));
    await rq("incidents", "Incident", (x) => [x.kind ? "Type: " + x.kind : "", x.description || ""].filter(Boolean).join("\n"));
    await rq("damageReports", "Damage", (x) => x.statement || "");
    // Photos posted on the assignment.
    const photos = (await db.collection("wfAssignPhotos").where("assignmentId", "==", a.id).get()).docs.map((d) => ({ id: d.id, at: d.data().at || 0, by: d.data().byName || "" })).sort((x, y) => x.at - y.at);
    return { crew, checklists, reports, photos };
  }

  // Draw the PDF. Photos are read back from Firestore, so the stored snapshot stays small.
  async function pdf(snap) {
    const doc = new PDFDocument({ size: "LETTER", margin: 48, info: { Title: `Daily report ${snap.jobNumber ? "#" + snap.jobNumber : ""} ${snap.date}`, Author: "ProCore Foundation Repair Systems" } });
    const bufs = []; doc.on("data", (b) => bufs.push(b)); const done = new Promise((r) => doc.on("end", r));
    const W = doc.page.width - 96, ink = "#1d2733", soft = "#5b6775", red = "#b42318";
    const h2 = (t) => { if (doc.y > doc.page.height - 140) doc.addPage(); doc.moveDown(0.8).font("Helvetica-Bold").fontSize(13).fillColor(ink).text(t); doc.moveTo(48, doc.y + 2).lineTo(48 + W, doc.y + 2).lineWidth(0.6).strokeColor("#c9d1da").stroke(); doc.moveDown(0.5); };
    const kv = (k, v) => { if (!v) return; doc.font("Helvetica-Bold").fontSize(10).fillColor(soft).text(k + ": ", { continued: true }).font("Helvetica").fillColor(ink).text(String(v)); };
    const p = (t, o) => doc.font((o && o.bold) ? "Helvetica-Bold" : "Helvetica").fontSize((o && o.size) || 10).fillColor((o && o.color) || ink).text(String(t || ""), o && o.indent ? { indent: o.indent } : undefined);
    doc.font("Helvetica-Bold").fontSize(18).fillColor(ink).text("ProCore Foundation Repair Systems");
    doc.font("Helvetica").fontSize(11).fillColor(soft).text(`Daily job report · ${longDay(snap.date)}${snap.dayN > 1 ? ` · Day ${snap.dayN}` : ""}`);
    doc.moveDown(0.6);
    kv("Job", [snap.jobNumber ? "#" + snap.jobNumber : "", snap.title].filter(Boolean).join(" · "));
    kv("Client", snap.clientName); kv("Address", snap.address); kv("Crew", snap.crewName);
    kv("Started", clock(snap.startedAt)); kv("Ended", clock(snap.endedAt));
    kv("Status", snap.final ? "Job finished" : "Day ended, work continues next scheduled day");
    h2("Who was there");
    if (!snap.crew.length) p("Not recorded.", { color: soft });
    snap.crew.forEach((c) => p(`${c.name} (${c.role})${c.in ? ` · in ${clock(c.in)}` : ""}${c.out ? ` · out ${clock(c.out)}` : ""}`));
    if (snap.note || snap.left) { h2("Foreman's notes"); if (snap.note) p(snap.note); if (snap.left) { doc.moveDown(0.3); p("What's left / next day:", { bold: true }); p(snap.left); } }
    const flags = []; snap.checklists.forEach((c) => c.flags.forEach((f) => flags.push(`${c.name}: ${f.label}${f.value ? " - " + f.value : ""}${f.note ? " (" + f.note + ")" : ""}`)));
    snap.reports.forEach((r) => flags.push(`${r.kind} ${r.number} filed by ${r.by}`));
    h2(`Flagged items and issues (${flags.length})`);
    if (!flags.length) p("Nothing flagged.", { color: soft }); else flags.forEach((f) => p("• " + f, { color: red }));
    h2(`Checklists (${snap.checklists.length})`);
    if (!snap.checklists.length) p("No checklists completed.", { color: soft });
    for (const c of snap.checklists) {
      if (doc.y > doc.page.height - 120) doc.addPage();
      p(`${c.name}`, { bold: true, size: 11 }); p(`Completed ${c.at ? clock(c.at) : ""}${c.by ? " by " + c.by : ""}`, { color: soft, size: 9 });
      for (const r of c.rows) {
        if (doc.y > doc.page.height - 70) doc.addPage();
        const y = doc.y; doc.font("Helvetica").fontSize(9.5).fillColor(soft).text(r.q, 60, y, { width: W * 0.58 }); const yq = doc.y;
        doc.font("Helvetica-Bold").fillColor(ink).text(r.a || "-", 60 + W * 0.6, y, { width: W * 0.4 - 12 }); doc.y = Math.max(yq, doc.y); doc.x = 48;
        if (r.note) p("Note: " + r.note, { indent: 24, size: 9, color: soft }); }
      if (c.notes) p("Notes: " + c.notes, { size: 9.5 });
      doc.moveDown(0.6);
    }
    if (snap.reports.length) { h2("Onsite reports"); snap.reports.forEach((r) => { p(`${r.kind} ${r.number}${r.by ? " · " + r.by : ""}${r.at ? " · " + clock(r.at) : ""}`, { bold: true }); if (r.text) p(r.text, { size: 9.5 }); doc.moveDown(0.4); }); }
    // Photos: assignment photos, then checklist photo answers.
    const imgs = [];
    for (const ph of snap.photos) { const d = (await db.collection("wfAssignPhotos").doc(ph.id).get()).data(); if (d && d.data) imgs.push({ data: d.data, cap: `${ph.by} · ${clock(ph.at)}` }); }
    for (const c of snap.checklists) { const r = (await db.collection("checklistRuns").doc(c.runId).get()).data(); if (!r) continue;
      for (const row of c.rows.filter((x) => x.photos)) ((r.answers[row.item] || {}).photos || []).forEach((u) => imgs.push({ data: typeof u === "string" ? u : u && u.data, cap: `${c.name}: ${row.q}` })); }
    if (imgs.length && doc.y + 260 > doc.page.height - 48) doc.addPage();
    h2(`Photos (${imgs.length})`);
    if (!imgs.length) p("No photos.", { color: soft });
    let col = 0, rowY = doc.y; const cw = (W - 12) / 2, chh = 190;
    for (const im of imgs) {
      const m = /^data:image\/(jpe?g|png);base64,(.+)$/.exec(String(im.data || "")); if (!m) continue;
      if (col === 0 && rowY + chh + 24 > doc.page.height - 48) { doc.addPage(); rowY = 48; }
      const x = 48 + col * (cw + 12);
      try { doc.image(Buffer.from(m[2], "base64"), x, rowY, { fit: [cw, chh], align: "center", valign: "center" }); } catch (e) { continue; }
      doc.font("Helvetica").fontSize(8).fillColor(soft).text(im.cap, x, rowY + chh + 3, { width: cw, height: 12, ellipsis: true });
      col = (col + 1) % 2; if (col === 0) rowY += chh + 22;
    }
    doc.y = col ? rowY + chh + 22 : rowY; doc.x = 48;
    doc.moveDown(1).font("Helvetica").fontSize(8).fillColor(soft).text(`Made by the ProCore Toolkit on ${longDay(dayOf(snap.endedAt))} at ${clock(snap.endedAt)}. No prices are included in this report.`);
    doc.end(); await done; return Buffer.concat(bufs);
  }

  // ---------- end of day ----------
  async function end(me, body) {
    needForeman(me);
    const id = String(body.id || ""); if (!/^jb_[A-Za-z0-9_-]{1,140}$/.test(id)) throw fail(400, "Bad request.");
    const ref = db.collection("wfAssignments").doc(id);
    // Lock so a double tap can't post two notes.
    const a = await db.runTransaction(async (tx) => {
      const s = await tx.get(ref); const x = s.data();
      if (!x || x.source !== "jobber" || x.crewId !== me.crewId) throw fail(404, "This assignment isn't yours.");
      if (x.status !== "started") throw fail(409, x.status === "done" ? "This day is already ended." : "Tap Start first.");
      if (x.endingAt && Date.now() - x.endingAt < 120e3) throw fail(409, "Already sending. Wait a moment.");
      tx.update(ref, { endingAt: Date.now() }); return Object.assign({ id }, x);
    });
    try {
      const present = Array.isArray(body.present) ? body.present.filter((x) => typeof x === "string").slice(0, 40) : [];
      const c = await compile(a, present);
      const crewDoc = (await db.collection("crews").doc(a.crewId).get()).data() || {};
      const key = crypto.randomBytes(24).toString("base64url");
      const snap = Object.assign({ asgId: id, date: a.date, jobNumber: a.jobNumber || "", title: a.title || "", clientName: a.clientName || "", address: a.address || "",
        crewName: crewDoc.name || "", startedAt: a.startedAt || null, endedAt: Date.now(), final: !!body.final, dayN: (a.carry && a.carry.day) || 1,
        note: String(body.note || "").slice(0, 2000), left: body.final ? "" : String(body.left || "").slice(0, 2000), by: me.name || "" }, c);
      await db.collection("wfJobberReports").doc(key).set(Object.assign({ createdAt: Date.now(), jobberJobId: a.jobberJobId }, snap));
      const link = SELF_URL + "?action=report&k=" + key;
      const nFlags = snap.checklists.reduce((n, x) => n + x.flags.length, 0) + snap.reports.length;
      const lines = [
        `ProCore daily report - ${longDay(a.date)}${snap.dayN > 1 ? ` (day ${snap.dayN})` : ""}`,
        `${snap.final ? "JOB FINISHED" : "Day ended - work continues"} · ${snap.crewName}`,
        `Start ${clock(snap.startedAt) || "-"} · End ${clock(snap.endedAt)}`,
        `On site: ${snap.crew.map((x) => x.name).join(", ") || "not recorded"}`,
        `Checklists: ${snap.checklists.length ? snap.checklists.map((x) => x.name).join(", ") : "none"} · Photos: ${snap.photos.length} · Flagged: ${nFlags}`,
        snap.note ? `Notes: ${snap.note}` : "", snap.left ? `Left for next day: ${snap.left}` : "",
        `Full report (PDF): ${link}`, "",
        encodeData({ v: 1, date: a.date, day: snap.dayN, final: snap.final, left: snap.left.slice(0, 600), note: snap.note.slice(0, 600), crew: snap.crew.map((x) => x.name).slice(0, 12), k: key, at: snap.endedAt }),
      ].filter((l, i) => l !== "" || i === 8);
      const noteId = await addNote(a.jobberJobId, lines.join("\n"));
      await ref.update({ status: "done", doneAt: snap.endedAt, doneNote: snap.note, endKind: body.final ? "final" : "day", left: snap.left, present, reportKey: key,
        jobberNoteId: noteId, jobberNoteAt: Date.now(), endingAt: null, updatedAt: Date.now(), updatedBy: me.name || "" });
      return { ok: true, key, link };
    } catch (e) { await ref.update({ endingAt: null }).catch(() => {}); throw e; }
  }

  // Midnight-to-midnight Ontario time for a day, as UTC ISO strings.
  function range(day) {
    const [y, m, d] = day.split("-").map(Number);
    const hourAt = (t) => Number(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(new Date(t)));
    const start = (yy, mm, dd) => { for (const off of [4, 5, 3, 6]) { const t = Date.UTC(yy, mm - 1, dd, off); if (hourAt(t) === 0) return t; } return Date.UTC(yy, mm - 1, dd, 5); };
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    return [new Date(start(y, m, d)).toISOString(), new Date(start(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate())).toISOString()];
  }

  // ---------- Job Scheduling sync (v212): read-only, Jobber visits -> the app's schedule (see schedsync.js) ----------
  let syncing = null;
  async function syncSchedule(by) {
    if (syncing) return syncing; // one at a time per server
    syncing = (async () => {
      const day = today();
      const [after] = range(new Date(Date.parse(day + "T12:00:00Z") - (schedSync.BACK + 30) * 864e5).toISOString().slice(0, 10));
      const [, before] = range(new Date(Date.parse(day + "T12:00:00Z") + schedSync.AHEAD * 864e5).toISOString().slice(0, 10));
      let visits;
      try { visits = await allPages(Q_VISITS, { after, before }, (d) => d.visits); }
      catch (e) { await schedSync.failed(by, e.message); throw e; }
      return schedSync.run({ visits, by });
    })();
    try { return await syncing; } finally { syncing = null; }
  }
  // The 30-minute job: quietly does nothing until an admin switches it on and Jobber is connected.
  async function autoSync() {
    const st = (await db.collection("wfSchedSettings").doc("main").get()).data() || {};
    if (st.autoSync !== true) return { skipped: "off" };   // off until an admin turns it on (Scheduler settings)
    const t = (await authRef.get()).data();
    if (!val(ID) || !val(SECRET) || !t || !t.refresh) return { skipped: "notconnected" };
    return syncSchedule("auto");
  }

  // ---------- the HTTP handler ----------
  const handler = async function handler(req, res) {
    const action = /\/callback\/?$/.test(req.path || "") ? "callback" : String(req.query.action || "");
    try {
      if (action === "callback") {
        const st = (await stateRef.get()).data();
        const ok = st && st.value && req.query.state === st.value && Date.now() - st.at < 15 * 60e3;
        if (!ok || !req.query.code) return res.redirect(backTo("failed"));
        const t = await tokenCall({ grant_type: "authorization_code", code: String(req.query.code), redirect_uri: CALLBACK });
        await authRef.set({ access: t.access, refresh: t.refresh, exp: t.exp, connectedAt: Date.now(), connectedBy: st.by || "" });
        await stateRef.delete(); tokCache = null;
        await metaRef.set({ connected: true, connectedAt: Date.now(), connectedBy: st.by || "", error: "" }, { merge: true });
        return res.redirect(backTo("connected"));
      }
      if (action === "report") {
        const k = String(req.query.k || ""); if (!/^[A-Za-z0-9_-]{20,64}$/.test(k)) return res.status(404).send("Not found");
        const s = (await db.collection("wfJobberReports").doc(k).get()).data(); if (!s) return res.status(404).send("Not found");
        const buf = await pdf(s);
        res.set("Content-Type", "application/pdf"); res.set("Content-Disposition", `inline; filename="ProCore-${s.jobNumber || "job"}-${s.date}.pdf"`); res.set("Cache-Control", "private, max-age=300");
        return res.send(buf);
      }
      const me = await who(req);
      if (action === "connect") {
        needAdmin(me); if (!val(ID) || !val(SECRET)) throw fail(503, "The Jobber app keys aren't set up yet.", "nokey");
        const value = crypto.randomBytes(24).toString("base64url");
        await stateRef.set({ value, at: Date.now(), by: me.name || "" });
        const u = new URL(API + "/api/oauth/authorize");
        u.searchParams.set("response_type", "code"); u.searchParams.set("client_id", val(ID)); u.searchParams.set("redirect_uri", CALLBACK); u.searchParams.set("state", value);
        return res.json({ url: u.toString() });
      }
      if (action === "status") { needAdmin(me); const t = (await authRef.get()).data(); return res.json({ connected: !!(t && t.refresh), connectedAt: t ? t.connectedAt || null : null, connectedBy: t ? t.connectedBy || "" : "", keys: !!(val(ID) && val(SECRET)) }); }
      if (action === "users") { needAdmin(me); return res.json({ users: await jobberUsers() }); }
      if (action === "load") return res.json(await load(me));
      if (action === "sync") {
        if (!["admin", "fieldmgr"].includes(me.role)) throw fail(403, "Only admins and field managers can refresh the schedule from Jobber.");
        const last = (await db.collection("wfSchedSync").doc("status").get()).data();
        if (last && last.ok && Date.now() - (last.at || 0) < 60e3) return res.json(Object.assign({ recent: true }, last));
        return res.json(await syncSchedule(me.name || "office"));
      }
      if (action === "end") { if (req.method !== "POST") throw fail(405, "Use POST."); return res.json(await end(me, req.body || {})); }
      throw fail(400, "Unknown action.");
    } catch (e) {
      if (!e.status) console.error(e);
      if (action === "callback") return res.redirect(backTo("failed"));
      return res.status(e.status || 502).json({ error: String(e.message || "Couldn't reach Jobber."), code: e.code || "" });
    }
  };
  handler.autoSync = autoSync;
  return handler;
};
