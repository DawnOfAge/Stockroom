// One-time backfill (rules v125): writes wfAsgSummary for every open crew or person assignment and wfSchedCrew for
// every schedule day, and deletes summaries whose source is gone, finished, cancelled or no longer eligible.
// Uses the same allowlists as the triggers in crewview.js. Safe to run more than once.
//
// In Google Cloud Shell, signed in as a project owner:
//   cd Stockroom/functions && npm ci && gcloud auth application-default login
//   GOOGLE_CLOUD_PROJECT=stockroom-743b4 node backfill-crewview.js --dry-run     (counts only, writes nothing)
//   GOOGLE_CLOUD_PROJECT=stockroom-743b4 node backfill-crewview.js
// Against the emulator: FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 GOOGLE_CLOUD_PROJECT=demo-stockroom node backfill-crewview.js
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const cv = require("./crewview");

(async () => {
  const dry = process.argv.includes("--dry-run");
  initializeApp({ projectId: process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT });
  const db = getFirestore();
  const n = { asgWrite: 0, asgDelete: 0, schedWrite: 0, schedDelete: 0 };
  const asg = await db.collection("wfAssignments").get(), asgIds = new Set();
  for (const d of asg.docs) {
    const a = d.data();
    if (cv.asgRoute(a)) { asgIds.add(d.id); n.asgWrite++; if (!dry) await cv.syncAsgSummary(db, d.id, a); }
  }
  for (const d of (await db.collection("wfAsgSummary").get()).docs) if (!asgIds.has(d.id)) { n.asgDelete++; if (!dry) await d.ref.delete(); }
  const sch = await db.collection("schedule").get(), schIds = new Set();
  for (const d of sch.docs) { if (cv.schedSummaryFor(d.data())) { schIds.add(d.id); n.schedWrite++; if (!dry) await cv.syncSchedSummary(db, d.id, d.data()); } }
  for (const d of (await db.collection("wfSchedCrew").get()).docs) if (!schIds.has(d.id)) { n.schedDelete++; if (!dry) await d.ref.delete(); }
  console.log((dry ? "DRY RUN, nothing written. " : "") + `Assignment summaries: ${n.asgWrite} written, ${n.asgDelete} removed. Schedule summaries: ${n.schedWrite} written, ${n.schedDelete} removed.`);
  console.log(`Checked ${asg.size} assignments and ${sch.size} schedule days.`);
})().catch((e) => { console.error(e); process.exit(1); });
