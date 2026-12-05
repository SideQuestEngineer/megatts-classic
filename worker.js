// worker.js — MegaTTS Classic inference in a Web Worker via Transformers.js. Nothing leaves the device:
// the pipeline is loaded from the HF CDN once and cached by the browser; text is only ever in this worker.
import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/+esm";
env.allowLocalModels = false;
env.useBrowserCache = true; // cached model files are always used first — a download happens only for files the browser doesn't already hold
// Pin the ONNX Runtime WASM binaries to the matching CDN dist — without this, the runtime
// resolves them relative to the (bundled) script URL and can stall before any model file loads.
if (env.backends?.onnx?.wasm) env.backends.onnx.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/";

export const ENGINES = {
  "st3-webgpu": { repo: "open-world-group/Supertonic-3-ONNX", device: "webgpu", dtype: "fp16", label: "Studio (WebGPU fp16, ~200 MB)", langs: 31 },
  "st3-wasm":   { repo: "open-world-group/Supertonic-3-ONNX", device: "wasm", dtype: { text_encoder: "fp32", latent_denoiser: "q8", voice_decoder: "fp32" }, label: "Fast (WASM mixed, q8 denoiser only — vocoder never quantized)", langs: 31 },
  "st2":        { repo: "onnx-community/Supertonic-TTS-ONNX", device: "wasm", dtype: "fp32", label: "Compatible v2 (WASM fp32, ~262 MB, 5 languages)", langs: 5 },
  "st2-webgpu": { repo: "onnx-community/Supertonic-TTS-ONNX", device: "webgpu", dtype: "fp32", label: "Studio v2 (WebGPU fp32, ~262 MB, 5 languages)", langs: 5 },
};
let tts = null, loadedId = null, loading = null;

async function load(engineId) {
  if (tts && loadedId === engineId) return;
  if (loading) { try { await loading; } catch {} if (tts && loadedId === engineId) return; }
  const cfg = ENGINES[engineId]; if (!cfg) throw new Error("Unknown engine " + engineId);
  const t0 = performance.now();
  const p = (async () => {
    if (tts) { try { await tts.dispose?.(); } catch {} tts = null; loadedId = null; }
    tts = await pipeline("text-to-speech", cfg.repo, {
      device: cfg.device, dtype: cfg.dtype,
      progress_callback: (p) => { if (p.status === "progress") postMessage({ type: "progress", file: p.file, loaded: p.loaded, total: p.total, pct: p.progress }); },
    });
    loadedId = engineId;
    postMessage({ type: "loaded", engineId, ms: Math.round(performance.now() - t0) });
  })();
  loading = p;
  try { await p; } finally { if (loading === p) loading = null; }
}
async function blendEmbeddings(repo, a, b, mix) {
  const get = async (v) => new Float32Array(await (await fetch(`https://huggingface.co/${repo}/resolve/main/voices/${v}.bin`, { cache: "force-cache" })).arrayBuffer());
  const [fa, fb] = await Promise.all([get(a), get(b)]);
  const out = new Float32Array(fa.length); let norm = 0, na = 0;
  for (let i = 0; i < fa.length; i++) { out[i] = fa[i] * (1 - mix) + fb[i] * mix; norm += out[i] * out[i]; na += fa[i] * fa[i]; }
  const scale = Math.sqrt(na) / (Math.sqrt(norm) || 1);
  for (let i = 0; i < out.length; i++) out[i] *= scale;
  return out;
}
let synthChain = Promise.resolve(); // serialize inference: concurrent pipeline calls corrupt/stall each other
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === "load") { await load(m.engineId); postMessage({ type: "loadDone", id: m.id || null }); return; }
    if (m.type === "unload") { try { await tts?.dispose?.(); } catch {} tts = null; loadedId = null; postMessage({ type: "unloaded" }); return; }
    if (m.type === "synth") {
      const run = async () => {
       try {
      const t0 = performance.now();
      postMessage({ type: "synthStart", id: m.id });
      await load(m.engineId);
      const cfg = ENGINES[loadedId];
      let speaker = `https://huggingface.co/${cfg.repo}/resolve/main/voices/${m.voice}.bin`;
      if (m.mixVoice) { try { speaker = await blendEmbeddings(cfg.repo, m.voice, m.mixVoice, m.mix ?? 0.5); } catch { postMessage({ type: "warn", id: m.id, msg: "Voice mix unavailable for this chunk — used the primary voice." }); } }
      const input = `<${m.lang}>${m.text}</${m.lang}>`;
      const opts = { speaker_embeddings: speaker, num_inference_steps: m.steps, speed: m.speed };
      let out;
      try { out = await tts(input, opts); }
      catch (err) { if (m.mixVoice) { opts.speaker_embeddings = speaker = `https://huggingface.co/${cfg.repo}/resolve/main/voices/${m.voice}.bin`; out = await tts(input, opts); } else throw err; }
      const audio = out.audio instanceof Float32Array ? out.audio : new Float32Array(out.audio);
      postMessage({ type: "audio", id: m.id, rate: out.sampling_rate || 44100, ms: Math.round(performance.now() - t0), audio }, [audio.buffer]);
       } catch (err) { postMessage({ type: "error", id: m.id || null, msg: String(err?.message || err) }); }
      };
      synthChain = synthChain.then(run, run);
      await synthChain;
    }
  } catch (err) {
    postMessage({ type: "error", id: m.id || null, msg: String(err?.message || err) });
  }
};
