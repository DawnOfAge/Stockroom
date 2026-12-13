// Job Scheduling: Jobber → app sync (v212). Jobber is the master schedule. This only READS Jobber visits; it never
// writes, moves or deletes anything in Jobber.
//
// Each run (every 30 minutes, or "Refresh from Jobber" in the app) reads the visits from 2 weeks back to 6 weeks
// ahead and:
//   wfBookings/{visit}         one record per Jobber visit: job, client, address, days, which crews (from the crew's
//                              linked Jobber team members). No prices.
//   schedule/{date_crewId}     the board the rest of the app already reads (time clock, dispatch, job costing,
//                              production reports, materials ahead). Jobber wins: a visit replaces a hand entry on the
//                              same crew-day, and the replaced entry is kept in a flag so the office can see it.
//                              Jobber days that disappear from Jobber (from today on) are taken off the board.
//                              The office note on a day stays as long as the job doesn't change.
//   wfSchedFlags/{id}          what needs a look: "replaced" (a hand entry Jobber replaced), "double" (two Jobber visits
//                              for one crew on one day), "notInJobber" (a hand entry, today or later, for a crew that's
//                              linked to Jobber, with no Jobber visit that day). Someone ticks "Got it" to dismiss one.
//   wfSchedPlans/{id}          planned moves (switched off for now): cleared once Jobber shows the move.
//   wfSchedSync/status         when it last ran, what it found, visits no linked crew is on, crews with no link.
//
// Records are only written when something changed, so a sync that finds nothing new writes almost nothing.

const BACK = 14, AHEAD = 42, MAX_DAYS = 60;

module.exports = function makeSchedSync({ db, TZ }) {
  const dayOf = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
  const addDays = (k, n) => { const d = new Date(k + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const isWeekend = (k) => [0, 6].includes(new Date(k + "T12:00:00Z").getUTCDay());
  const norm = (s) => String(s == null ? "" : s).trim().toLowerCase();
  const safeId = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120);
  const addr = (p) => { const a = p && p.address; return a ? [a.street, a.city, a.province].filter(Boolean).join(", ") : ""; };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // The days a visit covers, in Ontario time. A visit that runs over a weekend skips Saturday and Sunday unless it
  // starts or ends on one. An end at midnight belongs to the day before.
  function visitDays(v) {
    const s = Date.parse(v.startAt); if (!isFinite(s)) return [];
    let e = Date.parse(v.endAt); if (!isFinite(e) || e <= s) e = s; else e -= 1;
    const first = dayOf(s), last = dayOf(e), out = [];
    for (let k = first; k <= last && out.length < MAX_DAYS; k = addDays(k, 1)) if (!isWeekend(k) || k === first || k === last) out.push(k);
    return out;
  }

  // Pure part: Jobber visits + crews → bookings and wanted board days. Exported for the tests.
  function plan(visits, crews, today) {
    const from = addDays(today, -BACK), to = addDays(today, AHEAD);
    const byUser = new Map();
    for (const c of crews) for (const u of c.jobberUserIds || []) { if (!byUser.has(u)) byUser.set(u, []); byUser.get(u).push(c); }
    const bookings = new Map(), want = new Map(), unassigned = [];
    for (const v of visits) {
      if (!v || !v.id || !v.startAt) continue;
      const j = v.job || {};
      const days = visitDays(v).filter((k) => k >= from && k <= to); if (!days.length) continue;
      const users = ((v.assignedUsers && v.assignedUsers.nodes) || []).filter(Boolean);
      const cs = []; for (const u of users) for (const c of byUser.get(u.id) || []) if (!cs.includes(c)) cs.push(c);
      const b = { source: "jobber", jobberVisitId: String(v.id), jobberJobId: j.id ? String(j.id) : "",
        jobNumber: j.jobNumber != null ? String(j.jobNumber) : "", title: String(v.title || j.title || "").slice(0, 200),
        customer: String((j.client && j.client.name) || "").slice(0, 160), address: addr(j.property).slice(0, 200),
        startAt: Date.parse(v.startAt), endAt: v.endAt ? Date.parse(v.endAt) : null, allDay: !!v.allDay,
        days, firstDay: days[0], lastDay: days[days.length - 1], crewIds: cs.map((c) => c.id),
        jobberUsers: users.map((u) => (u.name && u.name.full) || "").filter(Boolean).slice(0, 20),
        instructions: String(v.instructions || "").slice(0, 2000) };
      bookings.set(safeId(v.id), b);
      if (!cs.length && b.lastDay >= today) unassigned.push({ visitId: b.jobberVisitId, jobNumber: b.jobNumber, customer: b.customer, firstDay: b.firstDay, lastDay: b.lastDay, users: b.jobberUsers });
      for (const k of days) for (const c of cs) {
        const id = `${k}_${c.id}`; if (!want.has(id)) want.set(id, { date: k, crew: c, list: [] });
        want.get(id).list.push(b);
      }
    }
    for (const w of want.values()) w.list.sort((a, b) => a.startAt - b.startAt || a.jobNumber.localeCompare(b.jobNumber));
    unassigned.sort((a, b) => a.firstDay.localeCompare(b.firstDay));
    return { from, to, bookings, want, unassigned };
  }

  // Firestore writes in batches of up to 400.
  function writer() {
    let b = db.batch(), n = 0; const done = [];
    const flush = () => { if (n) { done.push(b.commit()); b = db.batch(); n = 0; } };
    return { set(r, d, o) { o ? b.set(r, d, o) : b.set(r, d); if (++n >= 400) flush(); }, del(r) { b.delete(r); if (++n >= 400) flush(); },
      async end() { flush(); await Promise.all(done); } };
  }

  async function run({ visits, by }) {
    const now = Date.now(), today = dayOf(now);
    const crews = (await db.collection("crews").get()).docs.map((d) => Object.assign({ id: d.id }, d.data())).filter((c) => c.active !== false);
    const linked = new Set(crews.filter((c) => (c.jobberUserIds || []).length).map((c) => c.id));
    const p = plan(visits, crews, today);
    const w = writer(), stats = { visits: p.bookings.size, days: 0, added: 0, changed: 0, removed: 0, replaced: 0 };

    // ---------- bookings ----------
    const oldB = new Map((await db.collection("wfBookings").where("lastDay", ">=", p.from).get()).docs.map((d) => [d.id, d.data()]));
    for (const [id, b] of p.bookings) {
      const o = oldB.get(id), keep = o ? Object.assign({}, o) : null;
      if (keep) { delete keep.syncedAt; delete keep.firstSeenAt; }
      if (!keep || !same(keep, b)) w.set(db.collection("wfBookings").doc(id), Object.assign({}, b, { syncedAt: now, firstSeenAt: (o && o.firstSeenAt) || now }));
    }
    // Gone from Jobber: drop it if it was still to come (past ones stay as history).
    for (const [id, o] of oldB) if (!p.bookings.has(id) && o.lastDay >= today) w.del(db.collection("wfBookings").doc(id));

    // ---------- board days (Jobber wins) ----------
    const oldS = new Map((await db.collection("schedule").where("date", ">=", p.from).where("date", "<=", p.to).get()).docs.map((d) => [d.id, d.data()]));
    const flags = new Map(); // id -> flag
    for (const [id, x] of p.want) {
      stats.days++;
      const main = x.list[0], prev = oldS.get(id);
      const sameJob = prev && norm(prev.jobNumber) === norm(main.jobNumber) && (main.jobNumber || norm(prev.customer) === norm(main.customer));
      const d = { date: x.date, crewId: x.crew.id, crewName: x.crew.name || "", jobNumber: main.jobNumber, customer: main.customer, address: main.address,
        type: sameJob ? prev.type || "" : "", note: sameJob ? prev.note || "" : "", source: "jobber", jobberVisitId: main.jobberVisitId, jobberJobId: main.jobberJobId,
        title: main.title, startAt: main.startAt, endAt: main.endAt, allDay: main.allDay,
        also: x.list.slice(1).map((b) => ({ jobNumber: b.jobNumber, customer: b.customer, address: b.address, jobberVisitId: b.jobberVisitId, startAt: b.startAt })) };
      // A different job on that day: the workflow stages booked there for the old job no longer apply (the flag keeps them).
      if (!sameJob) Object.assign(d, { wfStageIds: [], noteFromWf: false });
      if (prev && prev.source !== "jobber" && !sameJob && x.date >= today) {
        stats.replaced++;
        flags.set(`${x.date}_${x.crew.id}_replaced`, { kind: "replaced", date: x.date, crewId: x.crew.id, crewName: x.crew.name || "",
          sig: `${norm(prev.jobNumber)}>${norm(main.jobNumber)}`, now: { jobNumber: main.jobNumber, customer: main.customer },
          was: { jobNumber: prev.jobNumber || "", customer: prev.customer || "", address: prev.address || "", note: prev.note || "", by: prev.updatedBy || "", stages: (prev.wfStageIds || []).length } });
      }
      if (x.list.length > 1 && x.date >= today) flags.set(`${x.date}_${x.crew.id}_double`, { kind: "double", date: x.date, crewId: x.crew.id, crewName: x.crew.name || "",
        sig: x.list.map((b) => b.jobberVisitId).join(","), jobs: x.list.map((b) => ({ jobNumber: b.jobNumber, customer: b.customer })).slice(0, 6) });
      const cmp = (o) => ["date", "crewId", "crewName", "jobNumber", "customer", "address", "type", "note", "source", "jobberVisitId", "jobberJobId", "title", "startAt", "endAt", "allDay", "also"]
        .map((k) => o[k] === undefined ? (k === "also" ? [] : k === "allDay" ? false : k === "startAt" || k === "endAt" ? null : "") : o[k]);
      if (prev && same(cmp(prev), cmp(d))) continue;
      prev ? stats.changed++ : stats.added++;
      // Merge keeps the map pin (lat/lng/geoAddr) and the workflow links; the address change makes the app re-pin it.
      w.set(db.collection("schedule").doc(id), Object.assign(d, { updatedAt: now, updatedBy: "Jobber" }), { merge: true });
    }
    for (const [id, prev] of oldS) {
      if (p.want.has(id) || prev.date < today) continue;
      if (prev.source === "jobber") { stats.removed++; w.del(db.collection("schedule").doc(id)); continue; }
      if (linked.has(prev.crewId)) flags.set(`${prev.date}_${prev.crewId}_notInJobber`, { kind: "notInJobber", date: prev.date, crewId: prev.crewId, crewName: prev.crewName || "",
        sig: norm(prev.jobNumber) + "|" + norm(prev.customer), was: { jobNumber: prev.jobNumber || "", customer: prev.customer || "", by: prev.updatedBy || "" } });
    }

    // ---------- flags ----------
    const oldF = new Map((await db.collection("wfSchedFlags").get()).docs.map((d) => [d.id, d.data()]));
    for (const [id, f] of flags) {
      const o = oldF.get(id);
      if (o && o.sig === f.sig) continue; // same thing, still flagged (or already dismissed)
      w.set(db.collection("wfSchedFlags").doc(id), Object.assign(f, { at: now, dismissedAt: null, dismissedBy: "" }));
    }
    for (const [id, o] of oldF) {
      if (flags.has(id)) continue;
      // A replaced hand entry stays listed until someone ticks it (it can't come back by itself). Others clear
      // themselves once fixed. Anything for a day that's past drops off after the 2-week window.
      if (o.kind === "replaced" && o.date >= p.from) continue;
      w.del(db.collection("wfSchedFlags").doc(id));
    }

    // ---------- planned moves: done once Jobber shows them ----------
    const plans = (await db.collection("wfSchedPlans").where("done", "==", false).get()).docs;
    let plansDone = 0;
    for (const d of plans) {
      const pl = d.data(), b = p.bookings.get(safeId(pl.visitId || ""));
      const moved = b && b.firstDay === pl.toStart && b.crewIds.includes(pl.toCrewId);
      const gone = !b && (pl.fromDays || [])[0] >= today;
      if (moved || gone) { plansDone++; w.set(d.ref, { done: true, doneAt: now, doneHow: moved ? "moved" : "gone" }, { merge: true }); }
    }

    const status = { ok: true, at: now, by: by || "auto", from: p.from, to: p.to, stats, plansDone,
      unassigned: p.unassigned.slice(0, 60), unassignedCount: p.unassigned.length,
      unlinkedCrews: crews.filter((c) => !linked.has(c.id)).map((c) => c.name || c.id).slice(0, 40), error: "" };
    w.set(db.collection("wfSchedSync").doc("status"), status);
    await w.end();
    return status;
  }

  async function failed(by, msg) {
    await db.collection("wfSchedSync").doc("status").set({ ok: false, failedAt: Date.now(), by: by || "auto", error: String(msg || "").slice(0, 300) }, { merge: true });
  }
  return { run, failed, plan, visitDays, BACK, AHEAD };
};
