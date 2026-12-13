// ProCore Toolkit server functions (Firebase Cloud Functions, 2nd gen).
//
// OneStepGPS truck locations. The OneStepGPS API key lives only here, as a Firebase secret
// (ONESTEPGPS_KEY); it is never sent to phones and never stored in the app or this repo.
//   osgSync  - every 5 minutes: latest position of every tracker -> wfGpsDevices/{deviceId}
//              (street address looked up only when the truck has moved), status -> wfGpsMeta/sync.
//   osgApi   - for the app (admin and Field Manager only, checked against their account):
//              ?action=refresh             sync now
//              ?action=history&device=&day=YYYY-MM-DD   the truck's drives and stops that day
//
// Setup (once): firebase functions:secrets:set ONESTEPGPS_KEY, then firebase deploy --only functions.
// Jobber (see jobber.js): secrets JOBBER_CLIENT_ID and JOBBER_CLIENT_SECRET.
// Receipts (see receipts.js): secret ANTHROPIC_API_KEY.

const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onRequest } = require("firebase-functions/v2/https");
const { setGlobalOptions } = require("firebase-functions/v2");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");

initializeApp();
const db = getFirestore();
setGlobalOptions({ region: "northamerica-northeast1", maxInstances: 2 });

const OSG_KEY = defineSecret("ONESTEPGPS_KEY");
const OSG_BASE = process.env.OSG_BASE || "https://track.onestepgps.com/v3/api/public";
const GEO_BASE = process.env.GEO_BASE || "https://nominatim.openstreetmap.org";
const TZ = "America/Toronto";
const MOVED_M = 75; // look the address up again once the truck has moved this far

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function osg(path, params) {
  const key = OSG_KEY.value();
  if (!key) throw Object.assign(new Error("The OneStepGPS API key isn't set up yet."), { code: "nokey" });
  const u = new URL(OSG_BASE + path);
  Object.entries(params || {}).forEach(([k, v]) => u.searchParams.set(k, String(v)));
  const res = await fetch(u, { headers: { Authorization: "Bearer " + key, Accept: "application/json" } });
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error("OneStepGPS refused the API key (" + res.status + ")."), { code: "badkey" });
  if (!res.ok) throw new Error("OneStepGPS error " + res.status);
  return res.json();
}

// Distance in metres between two points.
function metres(a, b) {
  const R = 6371000, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Street address for a point (OpenStreetMap). Cached by ~10 m grid so the same place is looked up once.
// OpenStreetMap allows one lookup a second, so callers space them out.
let lastGeo = 0;
async function address(lat, lng) {
  const id = `${lat.toFixed(4)}_${lng.toFixed(4)}`.replace(/\./g, "p");
  const ref = db.collection("wfGpsGeo").doc(id);
  const hit = await ref.get();
  if (hit.exists) return hit.data().address || "";
  const wait = lastGeo + 1100 - Date.now(); if (wait > 0) await sleep(wait);
  lastGeo = Date.now();
  try {
    const res = await fetch(`${GEO_BASE}/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat}&lon=${lng}`, { headers: { "User-Agent": "ProCore-Toolkit-fleet/1.0", "Accept-Language": "en-CA" } });
    if (!res.ok) return "";
    const d = await res.json(); const a = d.address || {};
    const street = [a.house_number, a.road].filter(Boolean).join(" ");
    const city = a.city || a.town || a.village || a.municipality || a.county || "";
    const prov = { Ontario: "ON", Quebec: "QC", "Québec": "QC" }[a.state] || a.state || "";
    const text = [street, city, prov].filter(Boolean).join(", ") || String(d.display_name || "").slice(0, 160);
    await ref.set({ address: text, lat, lng, at: Date.now() });
    return text;
  } catch (e) { return ""; }
}

const ms = (t) => { const v = Date.parse(t || ""); return Number.isFinite(v) ? v : null; };

async function syncOnce() {
  const meta = db.collection("wfGpsMeta").doc("sync");
  try {
    const list = await osg("/device-info", { device_id: 1, display_name: 1, license_plate: 1, lat_lng: 1, dt_tracker: 1, drive_status: 1,
      drive_status_duration_s: 1, speed_kph: 1, offline: 1, odometer_km: 1, active_state: 1 });
    const devices = Array.isArray(list) ? list : (list && list.result_list) || [];
    let n = 0;
    for (const d of devices) {
      if (!d || !d.device_id) continue;
      const ref = db.collection("wfGpsDevices").doc(String(d.device_id));
      const prev = (await ref.get()).data() || {};
      const has = Number.isFinite(d.lat) && Number.isFinite(d.lng) && !(d.lat === 0 && d.lng === 0);
      const data = { deviceId: String(d.device_id), name: d.display_name || "", plate: d.license_plate || "", activeState: d.active_state || "",
        drive: d.drive_status || "", driveForS: Number.isFinite(d.drive_status_duration_s) ? Math.round(d.drive_status_duration_s) : null,
        speedKph: Number.isFinite(d.speed_kph) ? Math.round(d.speed_kph) : null, offline: !!d.offline,
        odoKm: Number.isFinite(d.odometer_km) ? Math.round(d.odometer_km) : null, syncedAt: Date.now() };
      if (has) {
        Object.assign(data, { lat: d.lat, lng: d.lng, at: ms(d.dt_tracker) });
        const moved = !Number.isFinite(prev.lat) || metres(prev, d) > MOVED_M || !prev.address;
        data.address = moved ? await address(d.lat, d.lng) || prev.address || "" : prev.address;
      }
      await ref.set(data, { merge: true }); n++;
    }
    await meta.set({ lastAt: Date.now(), ok: true, devices: n, error: "" });
    return n;
  } catch (e) {
    await meta.set({ lastAt: Date.now(), ok: false, error: String(e.message || e).slice(0, 200), code: e.code || "" }, { merge: true });
    throw e;
  }
}

exports.osgSync = onSchedule({ schedule: "every 5 minutes", timeZone: TZ, secrets: [OSG_KEY], timeoutSeconds: 120 }, async () => { await syncOnce(); });

// Midnight-to-midnight in Ontario/Québec time for a YYYY-MM-DD day, as RFC3339 UTC strings.
function dayRange(day) {
  const [y, m, d] = day.split("-").map(Number);
  const hourAt = (t) => Number(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(new Date(t)));
  const start = (yy, mm, dd) => { for (const off of [4, 5, 3, 6]) { const t = Date.UTC(yy, mm - 1, dd, off); if (hourAt(t) === 0) return t; } return Date.UTC(yy, mm - 1, dd, 5); };
  const a = start(y, m, d), next = new Date(Date.UTC(y, m - 1, d + 1));
  const b = start(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
  return [new Date(a).toISOString(), new Date(Math.min(b, Date.now())).toISOString()];
}
const km = (q) => (!q || !Number.isFinite(q.value) ? null : q.unit === "mi" ? q.value * 1.609344 : q.unit === "m" ? q.value / 1000 : q.value);
const kph = (q) => (!q || !Number.isFinite(q.value) ? null : q.unit === "mph" ? q.value * 1.609344 : q.value);
const secs = (q) => (!q || !Number.isFinite(q.value) ? null : q.value);

async function history(deviceId, day) {
  const [from, to] = dayRange(day);
  if (Date.parse(from) > Date.now()) return { day, items: [] };
  const r = await osg("/route/drive-stop", { device_id: deviceId, dt_tracker_from: from, dt_tracker_to: to, stop_duration: "5m0s", include_incomplete_drive_stops: true });
  const items = []; let looked = 0;
  for (const x of r.drive_stop_list || []) {
    const it = { type: x.type === "drive" ? "drive" : x.type === "stop" ? "stop" : String(x.type || ""), from: ms(x.time_from), to: ms(x.time_to), durS: secs(x.duration) };
    if (it.type === "drive") Object.assign(it, { km: km(x.distance), avgKph: kph(x.average_speed), topKph: kph(x.top_speed) });
    const p = x.lat_lng_to && x.lat_lng_to.ok !== false ? x.lat_lng_to : x.lat_lng_from;
    if (p && Number.isFinite(p.lat) && Number.isFinite(p.lng)) { it.lat = p.lat; it.lng = p.lng;
      if (it.type === "stop" && looked < 30) { it.address = await address(p.lat, p.lng); looked++; } }
    items.push(it);
  }
  return { day, items, km: km(r.distance), driveS: secs(r.engine_work_duration), topKph: kph(r.top_speed) };
}

// The app calls this with the signed-in person's Firebase ID token.
exports.osgApi = onRequest({ secrets: [OSG_KEY], timeoutSeconds: 120,
  cors: ["https://dawnofage.github.io", /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/] }, async (req, res) => {
  try {
    const tok = String(req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!tok) return res.status(401).json({ error: "Sign in first." });
    let who; try { who = await getAuth().verifyIdToken(tok); } catch (e) { return res.status(401).json({ error: "Sign in again." }); }
    const me = (await db.collection("users").doc(who.uid).get()).data();
    if (!me || me.active !== true || !["admin", "fieldmgr"].includes(me.role)) return res.status(403).json({ error: "Only admins and Field Managers can see truck locations." });
    const action = String(req.query.action || "");
    if (action === "refresh") {
      const m = (await db.collection("wfGpsMeta").doc("sync").get()).data() || {};
      if (m.ok && Date.now() - (m.lastAt || 0) < 60e3) return res.json({ ok: true, fresh: true });
      const n = await syncOnce(); return res.json({ ok: true, devices: n });
    }
    if (action === "history") {
      const device = String(req.query.device || ""), day = String(req.query.day || "");
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(device) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return res.status(400).json({ error: "Bad request." });
      return res.json(await history(device, day));
    }
    return res.status(400).json({ error: "Unknown action." });
  } catch (e) {
    console.error(e);
    return res.status(e.code === "nokey" || e.code === "badkey" ? 503 : 502).json({ error: String(e.message || "Couldn't reach OneStepGPS."), code: e.code || "" });
  }
});

// Jobber: foremen load today's Jobber visits as assignments; End adds the day's report as a note on the job.
const JOBBER_ID = defineSecret("JOBBER_CLIENT_ID");
const JOBBER_SECRET = defineSecret("JOBBER_CLIENT_SECRET");
const jobberHandler = require("./jobber")({ db, TZ, getAuth, ID: JOBBER_ID, SECRET: JOBBER_SECRET });
exports.jobberApi = onRequest({ secrets: [JOBBER_ID, JOBBER_SECRET], timeoutSeconds: 300, memory: "1GiB",
  cors: ["https://dawnofage.github.io", /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/] }, jobberHandler);
// Job Scheduling (v212): every 30 minutes, Jobber visits are read into the schedule. Read-only: nothing goes to Jobber.
exports.jobberSchedSync = onSchedule({ schedule: "every 30 minutes", timeZone: TZ, secrets: [JOBBER_ID, JOBBER_SECRET], timeoutSeconds: 300, memory: "512MiB" },
  async () => { const r = await jobberHandler.autoSync(); if (r && r.skipped) console.log("schedule sync skipped:", r.skipped); });

// Receipts: Claude reads a receipt picture; Send adds the materials to the truck and the cost to the job.
const ANTHROPIC_KEY = defineSecret("ANTHROPIC_API_KEY");
const receiptHandler = require("./receipts")({ db, KEY: ANTHROPIC_KEY, TZ });
exports.receiptApi = onRequest({ secrets: [ANTHROPIC_KEY], timeoutSeconds: 120, memory: "512MiB",
  cors: ["https://dawnofage.github.io", /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/] }, (req, res) => receiptHandler(req, res, getAuth));
// Job Work Sheets (v199): Claude turns a photo of the hand-drawn sheet into a clean drawing for the Action plan.
const sheetHandler = require("./sheets")({ db, KEY: ANTHROPIC_KEY, TZ });
exports.sheetApi = onRequest({ secrets: [ANTHROPIC_KEY], timeoutSeconds: 300, memory: "512MiB",
  cors: ["https://dawnofage.github.io", /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/] }, (req, res) => sheetHandler(req, res, getAuth));
// QuickBooks Online sync for receipts is written but turned off: see quickbooks.js and QUICKBOOKS.md.

// Crew view summaries (rules v125, see crewview.js): the only writer of wfAsgSummary and wfSchedCrew, the read-only
// copies labourers and temp workers get instead of the full assignment and schedule records.
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const crewview = require("./crewview");
exports.asgSummarySync = onDocumentWritten({ document: "wfAssignments/{id}", retry: true }, async (ev) => {
  // Reads the record as it is now (not the event's copy), so a late or retried event can't bring back old data.
  const snap = await db.collection("wfAssignments").doc(ev.params.id).get();
  await crewview.syncAsgSummary(db, ev.params.id, snap.exists ? snap.data() : null);
});
exports.schedSummarySync = onDocumentWritten({ document: "schedule/{id}", retry: true }, async (ev) => {
  const snap = await db.collection("schedule").doc(ev.params.id).get();
  await crewview.syncSchedSummary(db, ev.params.id, snap.exists ? snap.data() : null);
});
