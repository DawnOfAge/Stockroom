// Crew view summaries (rules v125). The trusted writer for the two read-only collections that labourers and temp
// workers read instead of the full records:
//
//   wfAsgSummary/{assignmentId}  from wfAssignments/{assignmentId}
//   wfSchedCrew/{date_crewId}    from schedule/{date_crewId}
//
// Only the fields in the allowlists below are ever written. Phones can't write either collection (the rules say
// "allow write: if false"); these Firestore triggers and the one-time backfill script are the only writers.
//
// An assignment summary exists only while the assignment is open (assigned or started) and is addressed to a crew
// (kind "crew") or to one person (kind "person"). Subcontractor work (kind "sub") never gets one. A crew summary has
// assigneeUid "" and a person summary has crewId "", so a person's own assignment can never match a crew read.
// Reassigning rewrites the summary (the old crew or person loses it at once); finishing, cancelling or deleting the
// assignment deletes it.

const ASG_SUMMARY_FIELDS = ["clientName", "address", "date", "foremanName", "crewId", "assigneeUid"];
const SCHED_SUMMARY_FIELDS = ["date", "crewId", "address", "lat", "lng", "jobNumber", "customer"];

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const day = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
const numOrNull = (v) => (typeof v === "number" && isFinite(v) ? v : null);
// Copies only the allowlisted keys, in a fixed order. Anything else on the input is dropped.
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));

// Who an assignment is addressed to, for the summary's routing fields. null = no summary.
function asgRoute(a) {
  if (!a || !["assigned", "started"].includes(a.status)) return null;
  const crewId = str(a.crewId, 120), uid = str(a.assigneeUid, 128);
  if (a.kind === "crew" && crewId) return { crewId, assigneeUid: "" };
  if (a.kind === "person" && uid) return { crewId: "", assigneeUid: uid };
  return null;
}
function asgSummaryFor(a, foremanName) {
  const r = asgRoute(a); if (!r) return null;
  return pick({ clientName: str(a.clientName, 120), address: str(a.address, 300), date: day(a.date), foremanName: str(foremanName, 160), crewId: r.crewId, assigneeUid: r.assigneeUid }, ASG_SUMMARY_FIELDS);
}
function schedSummaryFor(s) {
  if (!s || !str(s.crewId, 120) || !day(s.date)) return null;
  return pick({ date: day(s.date), crewId: str(s.crewId, 120), address: str(s.address, 300), lat: numOrNull(s.lat), lng: numOrNull(s.lng),
    jobNumber: s.jobNumber == null ? "" : str(String(s.jobNumber), 40), customer: str(s.customer, 120) }, SCHED_SUMMARY_FIELDS);
}

// The foreman (display names only) of the crew the work is for: the assignment's crew, or the assignee's own crew.
async function foremanNameFor(db, a) {
  let cid = a.kind === "crew" ? str(a.crewId, 120) : "";
  if (!cid && a.assigneeUid) { const u = await db.collection("users").doc(String(a.assigneeUid)).get(); cid = u.exists ? str(u.get("crewId"), 120) : ""; }
  if (!cid) return "";
  const q = await db.collection("users").where("crewId", "==", cid).where("role", "==", "foreman").get();
  const names = q.docs.map((d) => d.data()).filter((u) => u.active !== false).map((u) => str(u.name || u.username, 80)).filter(Boolean).sort();
  if (names.length) return names.join(", ");
  const c = await db.collection("crews").doc(cid).get();
  return c.exists ? str(c.get("foremanName"), 80) : "";
}

async function syncAsgSummary(db, id, a) {
  const ref = db.collection("wfAsgSummary").doc(id);
  if (!asgRoute(a)) { await ref.delete(); return "deleted"; }
  await ref.set(asgSummaryFor(a, await foremanNameFor(db, a)));   // a full replace, so no old field survives
  return "written";
}
async function syncSchedSummary(db, id, s) {
  const ref = db.collection("wfSchedCrew").doc(id), out = schedSummaryFor(s);
  if (!out) { await ref.delete(); return "deleted"; }
  await ref.set(out);
  return "written";
}

module.exports = { ASG_SUMMARY_FIELDS, SCHED_SUMMARY_FIELDS, asgRoute, asgSummaryFor, schedSummaryFor, foremanNameFor, syncAsgSummary, syncSchedSummary };
