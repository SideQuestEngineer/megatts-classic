// audio.js — PCM post-processing: peak normalize + de-esser (functional equivalent of the reference app's DSP)
// De-esser modes: off | light (static HF softening) | dynamic (sibilance-triggered HF gain reduction)
export function peakNormalize(samples, ceiling = 0.89) {
  let peak = 0; for (let i = 0; i < samples.length; i++) { const a = Math.abs(samples[i]); if (a > peak) peak = a; }
  if (peak <= ceiling || peak === 0) return samples;
  const g = ceiling / peak, out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * g;
  return out;
}
function lowpass(x, alpha) { const out = new Float32Array(x.length); let y = 0; for (let i = 0; i < x.length; i++) { y += alpha * (x[i] - y); out[i] = y; } return out; }
export function deEss(samples, rate, mode) {
  if (mode === "off" || !samples.length) return samples;
  const lp = lowpass(samples, 0.22); // ~ separates body from HF hiss at 44.1k
  const out = new Float32Array(samples.length);
  if (mode === "light") { for (let i = 0; i < samples.length; i++) out[i] = samples[i] - 0.18 * (samples[i] - lp[i]); return out; }
  // dynamic: block-wise — when HF energy dominates, pull HF down smoothly
  const B = 512; let gain = 1;
  for (let s = 0; s < samples.length; s += B) {
    const e = Math.min(samples.length, s + B);
    let hf = 0, tot = 0;
    for (let i = s; i < e; i++) { const h = samples[i] - lp[i]; hf += h * h; tot += samples[i] * samples[i]; }
    const ratio = Math.sqrt(hf / (tot + 1e-9));
    const target = ratio > 0.42 ? Math.max(0.35, 1 - (ratio - 0.42) * 1.6) : 1;
    for (let i = s; i < e; i++) { gain += (target - gain) * 0.08; out[i] = lp[i] + (samples[i] - lp[i]) * gain; }
  }
  return out;
}
export function processChunk(samples, rate, deesser) { return peakNormalize(deEss(samples, rate, deesser), 0.89); }
export function encodeWav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); ws(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  ws(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) { const s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s * 0x7fff, true); }
  return new Blob([buf], { type: "audio/wav" });
}
export function concat(chunks) { let n = 0; for (const c of chunks) n += c.length; const out = new Float32Array(n); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; } return out; }
