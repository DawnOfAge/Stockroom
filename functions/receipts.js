// Receipts: a foreman, crew member or manager takes a picture of a store receipt. Claude reads it,
// the person checks the items, and on Send the materials go on their truck and the cost goes on the job.
//
// Where things are kept:
//   wfReceipts/{id}       what the crew sees: store, date, job, items and quantities (no prices)
//   wfReceiptCosts/{id}   admin only: prices, taxes, total, payment, QuickBooks sync status
//   wfReceiptPhotos/{id}  the picture (the person who sent it and admins)
//   wfReceiptReads/{id}   server only: what Claude read, so prices never go back to a crew phone
//   wfReceiptUsage/{uid_day} server only: reads per person per day (cost guard)
//
//   POST ?action=read    { image: "data:image/jpeg;base64,..." }  -> items to check (no prices)
//   POST ?action=submit  { readId?, photo, vendor, date, job, lines, truckId? } -> saves, adds to the truck
//
// The Anthropic API key is a Firebase secret (ANTHROPIC_API_KEY), typed by an admin in the setup
// script; it is never in the app or this repo. Without it, reading is off and people type the items.

const crypto = require("crypto");
const { FieldValue } = require("firebase-admin/firestore");
const { default: Anthropic } = require("@anthropic-ai/sdk");
const { betaZodOutputFormat } = require("@anthropic-ai/sdk/helpers/beta/zod");
const { z } = require("zod");

const MODEL = "claude-opus-5-5";
const READS_PER_DAY = 60;        // per person; a guard against runaway cost
const MAX_IMAGE = 4.5e6;         // characters of base64 sent to be read
const MAX_PHOTO = 900000;        // the stored picture (same limit as other photos in the app)

const Item = z.object({
  description: z.string().describe("What was bought, in plain words (expand store abbreviations when obvious)"),
  sku: z.string().nullable().describe("Item or SKU number printed on the line, if any"),
  quantity: z.number().nullable(),
  unit: z.string().nullable().describe("Unit as printed or implied: ea, bag, box, ft, m, L, kg, roll, sheet..."),
  unitPrice: z.number().nullable(),
  lineTotal: z.number().nullable(),
  kind: z.enum(["material", "tool", "fuel", "food", "fee", "other"]).describe(
    "material = construction supplies or consumables used on a job (concrete, rebar, screws, membrane, lumber, sealant, gloves...); tool = a tool or equipment; fee = deposits, delivery, environmental fees"),
});
const ReceiptRead = z.object({
  isReceipt: z.boolean().describe("false if the picture is not a purchase receipt or invoice"),
  vendor: z.string().nullable(),
  storeAddress: z.string().nullable(),
  date: z.string().nullable().describe("Purchase date as YYYY-MM-DD"),
  receiptNumber: z.string().nullable(),
  currency: z.string().nullable(),
  items: z.array(Item),
  subtotal: z.number().nullable(),
  taxes: z.array(z.object({ name: z.string().describe("GST, HST, QST/TVQ, PST..."), amount: z.number() })),
  total: z.number().nullable(),
  paymentMethod: z.string().nullable().describe("Visa, Mastercard, debit, cash, account..."),
  cardLast4: z.string().nullable(),
  unreadable: z.string().nullable().describe("Anything you could not read or are unsure of"),
});
const PROMPT = `This is a photo of a store receipt from a foundation repair company's crew in Ontario or Québec (often Home Depot, Rona, Kent, Patrick Morin, Canac, BMR, Lowe's or a concrete or rebar supplier). The receipt may be in English or French.
Read every purchased line. Use the numbers printed on the receipt; do not invent any. If a value is missing or unreadable, use null and say so in "unreadable".
Skip lines that are not purchases (savings, loyalty points, change given, card authorisation details), but keep fees and deposits as kind "fee".
Quantities: when a line says "3 @ 12.98", quantity is 3 and unitPrice is 12.98.`;

module.exports = function makeReceipts({ db, KEY, TZ }) {
  const fail = (status, msg, code) => Object.assign(new Error(msg), { status, code: code || "" });
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
  const keyVal = () => { const v = String(KEY.value() || "").trim(); return v && v !== "unset" ? v : ""; };
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
  const money = (x) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 100) / 100 : null);

  async function who(req, getAuth) {
    const tok = String(req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!tok) throw fail(401, "Sign in first.");
    let t; try { t = await getAuth().verifyIdToken(tok); } catch (e) { throw fail(401, "Sign in again."); }
    const me = (await db.collection("users").doc(t.uid).get()).data();
    if (!me || me.active !== true || ["sub", "temp"].includes(me.role)) throw fail(403, "Your account can't send receipts.");
    return Object.assign({ uid: t.uid }, me);
  }

  // ---------- reading ----------
  async function read(me, body) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image || ""));
    if (!m) throw fail(400, "That isn't a picture.");
    if (m[2].length > MAX_IMAGE) throw fail(413, "The picture is too big. Try again.");
    if (!keyVal()) throw fail(503, "Receipt reading isn't set up yet. Type the items instead.", "nokey");
    const uref = db.collection("wfReceiptUsage").doc(`${me.uid}_${today()}`);
    const n = await db.runTransaction(async (tx) => { const s = await tx.get(uref); const c = (s.exists ? s.data().n : 0) + 1;
      if (c > READS_PER_DAY) return c; tx.set(uref, { n: c, uid: me.uid, day: today(), at: Date.now() }); return c; });
    if (n > READS_PER_DAY) throw fail(429, "That's a lot of receipts today. Type the items instead.", "limit");

    const client = new Anthropic({ apiKey: keyVal(), maxRetries: 2, timeout: 90e3 });
    let r;
    try {
      r = await client.beta.messages.parse({
        model: MODEL, max_tokens: 16000,
        betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
        output_config: { effort: "medium", format: betaZodOutputFormat(ReceiptRead) },
        messages: [{ role: "user", content: [
          { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } },
          { type: "text", text: PROMPT }] }],
      });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw fail(503, "The receipt reader's key was refused. Type the items instead; the office can fix the key.", "badkey");
      if (e instanceof Anthropic.RateLimitError) throw fail(503, "The receipt reader is busy. Try again in a minute, or type the items.", "busy");
      if (e instanceof Anthropic.APIError) { console.error("receipt read", e.status, e.message); throw fail(502, "Couldn't read the receipt. Type the items instead.", "readfail"); }
      throw e;
    }
    if (r.stop_reason === "refusal" || !r.parsed_output) throw fail(422, "Couldn't read this receipt. Type the items instead.", "unread");
    const o = r.parsed_output;
    if (!o.isReceipt) throw fail(422, "That doesn't look like a receipt. Take the picture again, flat and in good light.", "notreceipt");
    const ref = db.collection("wfReceiptReads").doc();
    await ref.set({ uid: me.uid, at: Date.now(), model: r.model || MODEL, read: o, usage: { in: r.usage.input_tokens, out: r.usage.output_tokens } });
    // Back to the phone: no prices (admins get them on the review screen).
    return { readId: ref.id, vendor: o.vendor || "", date: o.date || "", unreadable: o.unreadable || "",
      items: o.items.map((x, i) => ({ i, name: clean(x.description, 120), sku: clean(x.sku, 40), qty: x.quantity, unit: clean(x.unit, 16), kind: x.kind, toTruck: x.kind === "material" })) };
  }

  // ---------- which truck the materials go on ----------
  async function truckFor(me, asked) {
    const mine = (await db.collection("trucks").where("assignedUid", "==", me.uid).get()).docs.filter((d) => d.data().active !== false);
    const staff = ["admin", "staff", "fieldmgr"].includes(me.role);
    if (asked) {
      const d = await db.collection("trucks").doc(String(asked)).get();
      if (!d.exists) throw fail(400, "That truck isn't there any more.");
      if (staff || mine.some((x) => x.id === d.id)) return d;
      throw fail(403, "You can only add to your own truck.");
    }
    if (mine.length) return mine.sort((a, b) => String(a.data().name || "").localeCompare(String(b.data().name || ""), undefined, { numeric: true }))[0];
    if (me.role === "labourer" && me.crewId) {   // a crew member: their foreman's truck
      const f = (await db.collection("users").where("crewId", "==", me.crewId).get()).docs.find((u) => u.data().role === "foreman" && u.data().active !== false);
      if (f) { const t = (await db.collection("trucks").where("assignedUid", "==", f.id).get()).docs.filter((d) => d.data().active !== false);
        if (t.length) return t.sort((a, b) => String(a.data().name || "").localeCompare(String(b.data().name || ""), undefined, { numeric: true }))[0]; }
    }
    return null;
  }

  // ---------- sending ----------
  async function submit(me, body) {
    const photo = String(body.photo || "");
    if (!/^data:image\/(jpeg|png|webp);base64,/.test(photo) || photo.length > MAX_PHOTO) throw fail(400, "The picture is missing or too big.");
    const hash = crypto.createHash("sha256").update(photo).digest("hex").slice(0, 40);
    const dup = await db.collection("wfReceipts").where("photoHash", "==", hash).limit(1).get();
    if (!dup.empty) throw fail(409, "This receipt was already sent.", "dup");
    const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 80).map((l) => ({
      name: clean(l.name, 120), unit: clean(l.unit, 16) || "ea", qty: Number.isFinite(+l.qty) && +l.qty > 0 ? Math.round(+l.qty * 1000) / 1000 : 0,
      toTruck: l.toTruck === true, i: Number.isInteger(l.i) ? l.i : null })).filter((l) => l.name);
    if (!lines.length) throw fail(400, "Add at least one item.");
    const job = body.job && typeof body.job === "object" ? body.job : {};
    const jobNumber = clean(job.jobNumber, 40).replace(/^#\s*/, "");
    let read = null;
    if (body.readId) { const s = await db.collection("wfReceiptReads").doc(String(body.readId)).get(); if (s.exists && s.data().uid === me.uid) read = s.data().read; }
    const truck = lines.some((l) => l.toTruck) ? await truckFor(me, body.truckId) : null;
    const now = Date.now(), id = db.collection("wfReceipts").doc().id;
    const number = "RC-" + new Date(now).toISOString().slice(2, 10).replace(/-/g, "") + "-" + id.slice(0, 3).toUpperCase();
    // Truck: add to a line with the same name, or a new consumable line.
    const applied = [];
    if (truck) {
      const have = (await truck.ref.collection("lines").get()).docs;
      for (const l of lines.filter((x) => x.toTruck && x.qty > 0)) {
        const hit = have.find((d) => norm(d.data().name) === norm(l.name) && (d.data().category || "consumable") === "consumable");
        const ref = hit ? hit.ref : truck.ref.collection("lines").doc();
        applied.push({ lineId: ref.id, name: l.name, qty: l.qty, unit: l.unit, isNew: !hit });
        if (!hit) have.push({ ref, data: () => ({ name: l.name, category: "consumable" }) });
      }
    }
    // Prices from what Claude read (matched to the lines the person kept), for the admin.
    const priced = lines.map((l) => { const x = read && l.i != null ? read.items[l.i] : null;
      return { name: l.name, qty: l.qty, unit: l.unit, unitPrice: x ? money(x.unitPrice) : null, lineTotal: x ? money(x.lineTotal) : null, sku: x ? clean(x.sku, 40) : "", kind: x ? x.kind : "" }; });
    const base = { number, byUid: me.uid, byName: me.name || me.username || "", byRole: me.role, crewId: me.crewId || "",
      vendor: clean(body.vendor, 80), date: /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || "")) ? body.date : today(),
      jobNumber, jobName: clean(job.jobName, 120), asgId: clean(job.asgId, 160), wfJobId: clean(job.wfJobId, 80), note: clean(body.note, 500),
      truckId: truck ? truck.id : "", truckName: truck ? truck.data().name || "" : "", truckApplied: applied,
      lines: lines.map((l) => ({ name: l.name, qty: l.qty, unit: l.unit, toTruck: l.toTruck })), readBy: read ? "claude" : "typed",
      status: "new", photoHash: hash, createdAt: now, updatedAt: now };
    const b = db.batch();
    b.set(db.collection("wfReceipts").doc(id), base);
    b.set(db.collection("wfReceiptPhotos").doc(id), { byUid: me.uid, data: photo, createdAt: now });
    b.set(db.collection("wfReceiptCosts").doc(id), { number, jobNumber, status: "new", vendor: base.vendor, date: base.date, byName: base.byName,
      lines: priced, subtotal: read ? money(read.subtotal) : null, taxes: read ? (read.taxes || []).map((t) => ({ name: clean(t.name, 30), amount: money(t.amount) })) : [],
      total: read ? money(read.total) : null, paymentMethod: read ? clean(read.paymentMethod, 40) : "", cardLast4: read ? clean(read.cardLast4, 4) : "",
      receiptNumber: read ? clean(read.receiptNumber, 60) : "", unreadable: read ? clean(read.unreadable, 500) : "",
      qb: { status: "off" }, createdAt: now, updatedAt: now });
    for (const a of applied) {
      const ref = truck.ref.collection("lines").doc(a.lineId);
      if (a.isNew) b.set(ref, { category: "consumable", name: a.name, unit: a.unit, qty: a.qty, updatedAt: now, fromReceipt: id });
      else b.update(ref, { qty: FieldValue.increment(a.qty), updatedAt: now });
    }
    await b.commit();
    return { ok: true, id, number, truck: truck ? truck.data().name || "" : "", added: applied.length };
  }

  return async function handler(req, res, getAuth) {
    try {
      if (req.method !== "POST") throw fail(405, "Use POST.");
      const me = await who(req, getAuth);
      const action = String(req.query.action || "");
      if (action === "read") return res.json(await read(me, req.body || {}));
      if (action === "submit") return res.json(await submit(me, req.body || {}));
      throw fail(400, "Unknown action.");
    } catch (e) {
      if (!e.status) console.error(e);
      return res.status(e.status || 500).json({ error: String(e.status ? e.message : "Something went wrong. Try again."), code: e.code || "" });
    }
  };
};
