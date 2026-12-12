// Job Work Sheets (v199): the office adds a photo or scan of the hand-drawn ProCore Job Work Sheet to an
// assignment's Action plan, and Claude turns it into a clean drawing: the foundation outline on the grid, the
// numbered cracks / test pits / posts, the measurements, the written labels and the Issues/Solutions list.
// The app draws it and the office checks it before the crew sees it. The original always stays attached.
//
//   POST ?action=read   { file: "data:image/jpeg;base64,..." | "data:application/pdf;base64,..." } -> { draw }
//
// Admins only (they are the ones who make assignments). The customer's name and address are not read: the
// assignment already has them. Same Firebase secret as receipts (ANTHROPIC_API_KEY); nothing is kept here
// except a count per person per day (wfSheetUsage), a guard against runaway cost.

const { default: Anthropic } = require("@anthropic-ai/sdk");
const { betaZodOutputFormat } = require("@anthropic-ai/sdk/helpers/beta/zod");
const { z } = require("zod");

const MODEL = "claude-opus-5-5";
const READS_PER_DAY = 40;
const MAX_FILE = 7.2e6;          // characters of base64 (about 5 MB)

const P = z.number().describe("0 to 1 across the grid");
const Pt = { x: P, y: P };
const Seg = { x1: P, y1: P, x2: P, y2: P };
const SheetRead = z.object({
  isWorkSheet: z.boolean().describe("false if this is not a hand-drawn job sheet or site sketch"),
  turned: z.enum(["0", "90", "180", "270"]).describe("How far the photo must be turned clockwise to read the sheet upright"),
  gridCols: z.number().int().describe("Number of grid squares across the drawing area"),
  gridRows: z.number().int().describe("Number of grid squares down the drawing area"),
  date: z.string().nullable().describe("The date written on the sheet, as written"),
  foundationHeight: z.string().nullable().describe("Foundation height as written, e.g. 8'"),
  humidity: z.string().nullable(),
  foundationType: z.enum(["poured", "cinderblock", "rubble", "none"]).describe("The ticked foundation type box"),
  walls: z.array(z.object(Seg)).describe("Each straight run of the foundation / building outline the person drew, one segment per straight run"),
  lines: z.array(z.object({ ...Seg, kind: z.enum(["beam", "joist", "driveway", "wall", "other"]) })).describe("Other drawn lines that are not the foundation outline: beams, joists, driveway edges, interior walls"),
  markers: z.array(z.object({ ...Pt,
    number: z.number().int().nullable().describe("The circled number, if any"),
    kind: z.enum(["crack", "testPit", "dig", "post", "window", "other"]),
    label: z.string().describe("Short words written for it, e.g. Crack, Test pit, Post"),
    colour: z.enum(["pink", "green", "yellow", "orange", "blue", "none"]).describe("Highlighter colour on or next to it"),
  })).describe("Each numbered or highlighted spot: cracks, test pits, dig spots, posts. x,y = where the spot is on the drawing (not where the number is written)"),
  measurements: z.array(z.object({ ...Seg, text: z.string().describe("e.g. 42', 14', 163\"") })).describe("Each written measurement and the line or arrow it runs along. If there is no line, put both ends at the text"),
  labels: z.array(z.object({ ...Pt, text: z.string() })).describe("Other words written on the drawing (Driveway, New addition, Crawl space...). Not the printed FRONT"),
  issues: z.array(z.object({ number: z.number().int().nullable(), text: z.string(), colour: z.enum(["pink", "green", "yellow", "orange", "blue", "none"]) })).describe("The Issues/Solutions list at the bottom"),
  notes: z.array(z.string()).describe("Any other handwriting on the sheet outside the drawing, except the customer's name and address"),
  unsure: z.string().nullable().describe("What you could not read or are unsure of"),
});
const PROMPT = `This is a ProCore Foundation Repair Systems "Job Work Sheet" filled in by hand by an estimator. It may be photographed sideways, at an angle or on a clipboard; read it as if it were upright with the printed word FRONT at the bottom of the grid.
Turn the hand drawing on the grid into data so it can be redrawn cleanly. Every position is a fraction of the printed grid area (the squared drawing box only, not the whole page): x = 0 at its left edge to 1 at its right edge, y = 0 at its top edge to 1 at its bottom edge (FRONT side), both measured with the sheet upright.
Hand-drawn walls follow the grid lines, so put their ends on grid lines where they clearly are. Give one segment per straight run, joined end to end where the drawing is joined.
Numbered circles point to a spot (with an arrow, a short mark across the wall, or a highlighter mark): give the spot's position, not the circle's.
Do not read or return the customer's name or the address. Use only what is on the sheet; do not invent anything. If something is unclear, leave it out and say so in "unsure".`;

module.exports = function makeSheets({ db, KEY, TZ }) {
  const fail = (status, msg, code) => Object.assign(new Error(msg), { status, code: code || "" });
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
  const keyVal = () => { const v = String(KEY.value() || "").trim(); return v && v !== "unset" ? v : ""; };
  const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
  const f01 = (x) => (typeof x === "number" && Number.isFinite(x) ? Math.round(Math.min(1, Math.max(0, x)) * 1000) / 1000 : 0);
  const seg = (s) => ({ x1: f01(s.x1), y1: f01(s.y1), x2: f01(s.x2), y2: f01(s.y2) });

  async function who(req, getAuth) {
    const tok = String(req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!tok) throw fail(401, "Sign in first.");
    let t; try { t = await getAuth().verifyIdToken(tok); } catch (e) { throw fail(401, "Sign in again."); }
    const me = (await db.collection("users").doc(t.uid).get()).data();
    if (!me || me.active !== true || me.role !== "admin") throw fail(403, "Only the office can digitize sheets.");
    return Object.assign({ uid: t.uid }, me);
  }

  // What goes back to the app (and is saved on the assignment): tidy, bounded, no names or addresses.
  function shape(o) {
    const col = (c) => (["pink", "green", "yellow", "orange", "blue"].includes(c) ? c : "");
    return {
      v: 1, turned: Number(o.turned) || 0,
      cols: Math.max(4, Math.min(60, Math.round(o.gridCols) || 20)), rows: Math.max(4, Math.min(60, Math.round(o.gridRows) || 22)),
      date: clean(o.date, 40), height: clean(o.foundationHeight, 30), humidity: clean(o.humidity, 30), type: o.foundationType === "none" ? "" : o.foundationType,
      walls: (o.walls || []).slice(0, 120).map(seg),
      lines: (o.lines || []).slice(0, 120).map((l) => Object.assign(seg(l), { kind: l.kind })),
      pins: (o.markers || []).slice(0, 40).map((m, i) => ({ id: "p" + (i + 1), n: Number.isInteger(m.number) && m.number > 0 && m.number < 100 ? m.number : null,
        x: f01(m.x), y: f01(m.y), kind: m.kind, label: clean(m.label, 60), colour: col(m.colour) })),
      dims: (o.measurements || []).slice(0, 60).map((d) => Object.assign(seg(d), { text: clean(d.text, 30) })).filter((d) => d.text),
      labels: (o.labels || []).slice(0, 60).map((l) => ({ x: f01(l.x), y: f01(l.y), text: clean(l.text, 60) })).filter((l) => l.text),
      issues: (o.issues || []).slice(0, 20).map((s) => ({ n: Number.isInteger(s.number) && s.number > 0 && s.number < 100 ? s.number : null, text: clean(s.text, 200), colour: col(s.colour) })).filter((s) => s.text),
      notes: (o.notes || []).slice(0, 12).map((s) => clean(s, 200)).filter(Boolean),
      unsure: clean(o.unsure, 400),
    };
  }

  async function read(me, body) {
    const m = /^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.file || ""));
    if (!m) throw fail(400, "That isn't a photo or a PDF.");
    const set = (await db.collection("wfSettings").doc("sheets").get()).data() || {};
    if (set.digitize !== true) throw fail(403, "Sheet digitizing is off. Upload it as it is.", "off");
    if (m[2].length > MAX_FILE) throw fail(413, "The file is too big. Use a smaller photo or a PDF under 5 MB.");
    if (!keyVal()) throw fail(503, "Sheet reading isn't set up yet. Upload it as it is.", "nokey");
    const uref = db.collection("wfSheetUsage").doc(`${me.uid}_${today()}`);
    const n = await db.runTransaction(async (tx) => { const s = await tx.get(uref); const c = (s.exists ? s.data().n : 0) + 1;
      if (c > READS_PER_DAY) return c; tx.set(uref, { n: c, uid: me.uid, day: today(), at: Date.now() }); return c; });
    if (n > READS_PER_DAY) throw fail(429, "That's a lot of sheets today. Upload this one as it is.", "limit");

    const client = new Anthropic({ apiKey: keyVal(), maxRetries: 2, timeout: 150e3 });
    const src = m[1] === "application/pdf" ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: m[2] } }
      : { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } };
    let r;
    try {
      r = await client.beta.messages.parse({
        model: MODEL, max_tokens: 32000,
        betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
        output_config: { effort: "high", format: betaZodOutputFormat(SheetRead) },
        messages: [{ role: "user", content: [src, { type: "text", text: PROMPT }] }],
      });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw fail(503, "The sheet reader's key was refused. Upload it as it is.", "badkey");
      if (e instanceof Anthropic.RateLimitError) throw fail(503, "The sheet reader is busy. Try again in a minute, or upload it as it is.", "busy");
      if (e instanceof Anthropic.APIError) { console.error("sheet read", e.status, e.message); throw fail(502, "Couldn't read the sheet. Upload it as it is.", "readfail"); }
      throw e;
    }
    if (r.stop_reason === "refusal" || !r.parsed_output) throw fail(422, "Couldn't read this sheet. Upload it as it is.", "unread");
    const o = r.parsed_output;
    if (!o.isWorkSheet) throw fail(422, "That doesn't look like a job sheet. Upload it as it is, or take the photo again flat and in good light.", "notsheet");
    const draw = shape(o);
    if (!draw.walls.length && !draw.lines.length && !draw.pins.length) throw fail(422, "No drawing found on the sheet. Upload it as it is.", "empty");
    return { draw, model: r.model || MODEL };
  }

  return async function handler(req, res, getAuth) {
    try {
      if (req.method !== "POST") throw fail(405, "Use POST.");
      const me = await who(req, getAuth);
      if (String(req.query.action || "") === "read") return res.json(await read(me, req.body || {}));
      throw fail(400, "Unknown action.");
    } catch (e) {
      if (!e.status) console.error(e);
      return res.status(e.status || 500).json({ error: String(e.status ? e.message : "Something went wrong. Try again."), code: e.code || "" });
    }
  };
};
