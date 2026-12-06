// Background theme: an original, slow and dark cinematic loop, made entirely in code with Web Audio
// (no audio file). 64 bpm, 16 bars in D minor: a low string pad, a sub drone, a soft heartbeat pulse,
// quiet ticking in the second half and a sparse bell line. Started and stopped from the music button.
let ctx = null, master = null, verb = null, timer = null, nextBar = 0, barT = 0, playing = false;
const BPM = 64, BEAT = 60 / BPM, BAR = BEAT * 4, BARS = 16, VOL = 0.3;
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
// Chords (MIDI notes), two bars each: Dm(add9) · Bb(maj7) · Gm7 · A(sus4→) · Dm · F/C · Bb(add9) · A
const CHORDS = [[38, 50, 53, 57, 64], [34, 46, 50, 53, 57], [31, 43, 50, 53, 58], [33, 45, 50, 52, 57], [38, 50, 53, 57, 62], [36, 48, 53, 57, 60], [34, 46, 53, 57, 60], [33, 45, 49, 52, 57]];
// Bell line for bars 9–16: [bar, beat, note]. Original, sparse.
const BELL = [[8, 0, 74], [8, 2.5, 72], [9, 1, 69], [10, 0, 70], [10, 3, 74], [11, 2, 73], [12, 0, 77], [12, 2, 76], [13, 0.5, 74], [14, 0, 72], [14, 2, 70], [15, 1, 69]];

function impulse(sec, decay) {
  const n = Math.floor(ctx.sampleRate * sec), b = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, decay); }
  return b;
}
function setup() {
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  master = ctx.createGain(); master.gain.value = 0;
  const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -18; comp.ratio.value = 3;
  master.connect(comp).connect(ctx.destination);
  verb = ctx.createConvolver(); verb.buffer = impulse(4.5, 2.6);
  const wet = ctx.createGain(); wet.gain.value = 0.45; verb.connect(wet).connect(master);
}
const out = (node, dry, wet) => { const d = ctx.createGain(); d.gain.value = dry; node.connect(d).connect(master); if (wet) { const w = ctx.createGain(); w.gain.value = wet; node.connect(w).connect(verb); } };

function pad(notes, t, dur) {
  const f = ctx.createBiquadFilter(); f.type = "lowpass"; f.Q.value = 0.7;
  f.frequency.setValueAtTime(420, t); f.frequency.linearRampToValueAtTime(1100, t + dur * 0.55); f.frequency.linearRampToValueAtTime(500, t + dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.09, t + 1.8); g.gain.setValueAtTime(0.09, t + dur - 1.2); g.gain.linearRampToValueAtTime(0, t + dur + 1.6);
  f.connect(g); out(g, 0.8, 0.9);
  notes.slice(1).forEach((m) => [-7, 6].forEach((det) => { const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = hz(m); o.detune.value = det; o.connect(f); o.start(t); o.stop(t + dur + 1.7); }));
  // the root, an octave down, as a soft sine drone
  const s = ctx.createOscillator(), sg = ctx.createGain(); s.type = "sine"; s.frequency.value = hz(notes[0]);
  sg.gain.setValueAtTime(0, t); sg.gain.linearRampToValueAtTime(0.16, t + 1.2); sg.gain.setValueAtTime(0.16, t + dur - 0.8); sg.gain.linearRampToValueAtTime(0, t + dur + 1);
  s.connect(sg); out(sg, 1, 0); s.start(t); s.stop(t + dur + 1.1);
}
function thump(t, level) {
  const o = ctx.createOscillator(), g = ctx.createGain(); o.type = "sine";
  o.frequency.setValueAtTime(92, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.25);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(level, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
  o.connect(g); out(g, 1, 0.15); o.start(t); o.stop(t + 0.55);
}
let noiseBuf = null;
function tick(t, level) {
  if (!noiseBuf) { noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.05, ctx.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  const n = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(); n.buffer = noiseBuf; f.type = "highpass"; f.frequency.value = 6500;
  g.gain.setValueAtTime(level, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
  n.connect(f).connect(g); out(g, 1, 0.2); n.start(t); n.stop(t + 0.05);
}
function bell(t, m) {
  [[1, 0.07, 3.2], [2.01, 0.025, 1.6], [3.98, 0.012, 0.8]].forEach(([mul, lv, dec]) => { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = "sine"; o.frequency.value = hz(m) * mul;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(lv, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + dec);
    o.connect(g); out(g, 0.6, 1); o.start(t); o.stop(t + dec + 0.05); });
}
function scheduleBar(i, t) {
  if (i % 2 === 0) pad(CHORDS[(i / 2) % CHORDS.length], t, BAR * 2);
  thump(t, 0.5); thump(t + BEAT * 0.55, 0.28); thump(t + BEAT * 2, 0.4);
  if (i >= 8) for (let k = 0; k < 8; k++) tick(t + k * BEAT / 2, k % 2 ? 0.018 : 0.03);
  BELL.filter((b) => b[0] === i).forEach((b) => bell(t + b[1] * BEAT, b[2]));
}
function pump() { while (barT < ctx.currentTime + 1.5) { scheduleBar(nextBar, barT); nextBar = (nextBar + 1) % BARS; barT += BAR; } }

export function start() {
  if (!ctx) setup();
  ctx.resume();
  if (playing) return; playing = true;
  nextBar = 0; barT = ctx.currentTime + 0.1; pump(); timer = setInterval(pump, 250);
  master.gain.cancelScheduledValues(ctx.currentTime); master.gain.setValueAtTime(master.gain.value, ctx.currentTime); master.gain.linearRampToValueAtTime(VOL, ctx.currentTime + 3);
}
export function stop() {
  if (!ctx || !playing) return; playing = false; clearInterval(timer);
  const t = ctx.currentTime; master.gain.cancelScheduledValues(t); master.gain.setValueAtTime(master.gain.value, t); master.gain.linearRampToValueAtTime(0, t + 1.2);
  setTimeout(() => { if (!playing) ctx.suspend(); }, 1500);
}
export function pause() { if (ctx && playing) { clearInterval(timer); ctx.suspend(); } }
export function resume() { if (ctx && playing) { ctx.resume().then(() => { barT = Math.max(barT, ctx.currentTime + 0.1); pump(); clearInterval(timer); timer = setInterval(pump, 250); }); } }
export const isPlaying = () => playing;
