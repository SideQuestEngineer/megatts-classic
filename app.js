// app.js — MegaTTS Classic. All inference local, in worker.js.
// Author: sidequestengineer.com
import { cleanText, chunkDocument, detectTitle, estimateMinutes } from "./text.js";
import { processChunk, encodeWav, concat } from "./audio.js";
const AUTHOR = "sidequestengineer.com";
const $ = (id) => document.getElementById(id);
const LANGS31 = [["en","English"],["ko","Korean"],["ja","Japanese"],["ar","Arabic"],["bg","Bulgarian"],["cs","Czech"],["da","Danish"],["de","German"],["el","Greek"],["es","Spanish"],["et","Estonian"],["fi","Finnish"],["fr","French"],["hi","Hindi"],["hr","Croatian"],["hu","Hungarian"],["id","Indonesian"],["it","Italian"],["lt","Lithuanian"],["lv","Latvian"],["nl","Dutch"],["pl","Polish"],["pt","Portuguese"],["ro","Romanian"],["ru","Russian"],["sk","Slovak"],["sl","Slovenian"],["sv","Swedish"],["tr","Turkish"],["uk","Ukrainian"],["vi","Vietnamese"]];
const LANGS5 = LANGS31.filter(([c]) => ["en","ko","es","pt","fr"].includes(c));
const VOICES = [["F1","Olivia — Crisp, Confident"],["F2","Amara — Warm, Unhurried"],["F3","Sofia — Bright, Conversational"],["F4","Nadia — Calm, Precise"],["F5","Elena — Soft, Reflective"],["M1","Marcus — Steady, Assured"],["M2","Theo — Light, Friendly"],["M3","Jonas — Deep, Measured"],["M4","Rafael — Warm, Expressive"],["M5","Kenji — Clear, Even"]];
const prefs = Object.assign({ lang:"en", voice:"F1", engine:"auto", speed:1.1, steps:8, deesser:"dynamic", format:"wav", mix:false, mixVoice:"M1", mixAmt:50, theme:"light" }, JSON.parse(localStorage.getItem("st-reader-prefs")||"{}"));
if (typeof prefs.mix === "number") { prefs.mixAmt = prefs.mix; prefs.mix = true; }
const savePrefs = () => localStorage.setItem("st-reader-prefs", JSON.stringify(prefs));

// ---------- IndexedDB history (metadata + text + settings; audio stays in memory by design for v1, readings re-synthesize from the cached model) ----------
const idb = () => new Promise((res, rej) => { const r = indexedDB.open("megatts-reader", 1); r.onupgradeneeded = () => r.result.createObjectStore("readings", { keyPath:"id", autoIncrement:true }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function historyAdd(item) { const db = await idb(); db.transaction("readings","readwrite").objectStore("readings").add(item); }
async function historyAll() { const db = await idb(); return new Promise((res) => { const out = []; const c = db.transaction("readings").objectStore("readings").openCursor(null,"prev"); c.onsuccess = () => { if (c.result) { out.push({ id:c.result.key, ...c.result.value }); c.result.continue(); } else res(out); }; }); }
async function historyDel(id) { const db = await idb(); db.transaction("readings","readwrite").objectStore("readings").delete(id); }

// ---------- File import: PDF / DOCX / Markdown / plain text, all parsed on-device ----------
function loadScriptOnce(src, globalName) {
  if (window[globalName]) return Promise.resolve();
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Couldn't load the file reader library — check your connection and try again.")); document.head.appendChild(s); });
}
async function extractPdfText(file) {
  const pdfjs = await import("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.7.76/build/pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.7.76/build/pdf.worker.min.mjs";
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    $("fileStatus").textContent = `Reading PDF — page ${p} of ${doc.numPages}…`;
    const tc = await (await doc.getPage(p)).getTextContent();
    let lastY = null, line = "", lines = [];
    for (const it of tc.items) {
      const y = Math.round(it.transform[5]);
      if (lastY !== null && Math.abs(y - lastY) > 2) { lines.push(line); line = ""; }
      line += (line && !line.endsWith(" ") && !it.str.startsWith(" ") ? " " : "") + it.str;
      if (it.hasEOL) { lines.push(line); line = ""; lastY = null; } else lastY = y;
    }
    if (line) lines.push(line);
    pages.push(lines.join("\n"));
  }
  return pages.join("\n\n");
}
async function extractDocxText(file) {
  await loadScriptOnce("https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.8.0/mammoth.browser.min.js", "mammoth");
  const r = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return r.value || "";
}
async function extractFileText(file) {
  const name = file.name || "";
  const ext = (name.split(".").pop() || "").toLowerCase();
  $("fileStatus").textContent = `Reading ${name}…`;
  if (ext === "pdf" || file.type === "application/pdf") return extractPdfText(file);
  if (ext === "docx") return extractDocxText(file);
  if (["txt", "md", "markdown", "text"].includes(ext) || file.type.startsWith("text/")) return file.text();
  throw new Error("That file type isn't supported — use PDF, DOCX, Markdown, or plain text.");
}

// ---------- Worker ----------
let worker = null, seq = 0; const pending = new Map();
function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./worker.js", import.meta.url), { type:"module" });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === "progress") { $("loadBar").style.width = (m.pct||0)+"%"; if (state.modelLoading) $("loadStatus").textContent = `Loading model — cached files first — ${m.file} ${Math.round(m.pct||0)}%${m.total ? ` (${(m.loaded/1048576).toFixed(0)} / ${(m.total/1048576).toFixed(0)} MB)` : ""}`; return; }
    if (m.type === "loaded") { state.modelLoaded = m.engineId; $("modelStatus").textContent = `Loaded: ${m.engineId} in ${(m.ms/1000).toFixed(1)}s — cached by your browser for next time.`; $("loadBar").style.width = "100%"; return; }
    if (m.type === "synthStart") { $("loadStatus").textContent = "Synthesizing… (first chunk also warms up the vocoder)"; return; }
    const p = pending.get(m.id); if (!p) return; pending.delete(m.id);
    if (m.type === "audio" || m.type === "loadDone") p.res(m); else if (m.type === "warn") { toast(m.msg); p.warn = true; }
    else if (m.type === "error") p.rej(new Error(m.msg));
  };
  worker.onerror = (e) => { $("loadStatus").textContent = "Worker error: " + (e.message||"failed to start"); };
  return worker;
}
function killWorker() { try { worker?.terminate(); } catch {} worker = null; for (const p of pending.values()) p.rej(new Error("Worker restarted")); pending.clear(); }
function workerCall(msg, timeoutMs) { const id = ++seq; return new Promise((res, rej) => { pending.set(id, { res, rej }); getWorker().postMessage({ ...msg, id }); if (timeoutMs) setTimeout(() => { if (pending.has(id)) { pending.delete(id); killWorker(); rej(new Error(`Timed out after ${Math.round(timeoutMs/1000)}s — the load stalled with no progress`)); } }, timeoutMs); }); }
async function resolveEngine() {
  if (prefs.engine !== "auto") return prefs.engine;
  if (navigator.gpu) return "st3-webgpu";
  return "st3-wasm";
}
let loadInFlight = null;
function loadModel() {
  if (state.engineUsed) return Promise.resolve(state.engineUsed);
  if (loadInFlight) return loadInFlight;
  loadInFlight = (async () => {
    state.modelLoading = true;
    try {
      const primary = await resolveEngine();
      const chain = [primary, "st3-wasm", "st2-webgpu", "st2"].filter((v,i,a)=>a.indexOf(v)===i);
      let last;
      for (const eng of chain) {
        try { $("loadStatus").textContent = `Loading ${eng} — using your browser's cached model files first; anything missing downloads once.`; await workerCall({ type:"load", engineId: eng }, 180000); state.engineUsed = eng; return eng; }
        catch (e) { last = e; $("loadStatus").textContent = `${eng} didn't load (${e.message}). Trying the next engine…`; }
      }
      throw last || new Error("No engine could load on this device.");
    } finally { state.modelLoading = false; loadInFlight = null; }
  })();
  return loadInFlight;
}
// Hard gate: NO generation (reading, preview, export fill-in) ever starts before the model is loaded.
async function ensureModelLoaded() {
  if (state.engineUsed) return state.engineUsed;
  $("modelStatus").textContent = "Loading the model before generating anything…";
  return loadModel();
}
async function synthChunk(text, o) {
  const eng = await ensureModelLoaded();
  const m = await workerCall({ type:"synth", engineId: eng, text, lang:o.lang, voice:o.voice, mixVoice:o.mixEnabled?o.mixVoice:null, mix:(o.mixAmt??50)/100, speed:o.speed, steps:o.steps }, 300000);
  $("loadStatus").textContent = `Chunk synthesized in ${((m.ms||0)/1000).toFixed(1)}s · ${eng}`;
  return { samples: processChunk(m.audio, m.rate, o.deesser), rate: m.rate };
}

// ---------- State / player ----------
const state = { chapters:[], flat:[], cache:new Map(), current:-1, playing:false, engineUsed:null, modelLoaded:null, startedAt:0, synthBusy:false, queue:[], sleepTimer:null, title:"", offsetInChunk:0, startedAtCtx:0, playSeq:0, scrubbing:false };
let actx = null, currentSrc = null, gainNode = null;
function audioCtx() { if (!actx) { actx = new (window.AudioContext||window.webkitAudioContext)(); gainNode = actx.createGain(); gainNode.connect(actx.destination); } if (actx.state==="suspended") actx.resume(); return actx; }
function flatBuild(chapters) { const out=[]; chapters.forEach((c,ci)=>c.chunks.forEach((t,ki)=>out.push({ text:t, chapter:ci, chapterTitle:c.title, key: out.length }))); return out; }
// Durations: exact for synthesized chunks, estimated (~14.7 chars/sec at 1.0x) for the rest — enough for a working scrub bar.
function chunkDur(i) { const c = state.cache.get(i); if (c) return c.samples.length / c.rate; const f = state.flat[i]; return f ? Math.max(0.6, f.text.length / (14.7 * (prefs.speed || 1.1))) : 0; }
function totalDur() { let s = 0; for (let i = 0; i < state.flat.length; i++) s += chunkDur(i); return s; }
function elapsedBefore(i) { let s = 0; for (let k = 0; k < i && k < state.flat.length; k++) s += chunkDur(k); return s; }
function positionNow() {
  if (state.current < 0) return 0;
  let off = state.offsetInChunk || 0;
  if (state.playing && actx && state.startedAtCtx) off += actx.currentTime - state.startedAtCtx;
  return elapsedBefore(state.current) + Math.min(off, chunkDur(state.current));
}
function fmtTime(s) { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s/3600), m = Math.floor((s%3600)/60), ss = s%60; return (h ? h+":" + String(m).padStart(2,"0") : m) + ":" + String(ss).padStart(2,"0"); }
function renderChunks() {
  const el = $("chunkList"); el.innerHTML = "";
  let lastChapter = -1;
  state.flat.forEach((c, i) => {
    if (c.chapter !== lastChapter) { lastChapter = c.chapter; const h = document.createElement("div"); h.className="chapter-card"; h.textContent = c.chapterTitle; el.appendChild(h); }
    const b = document.createElement("button"); b.className = "chunk" + (i===state.current?" active":"") + (state.cache.has(i)?" ready":""); b.dataset.i = i;
    b.innerHTML = `<small>${i+1} / ${state.flat.length}${state.cache.has(i)?" · ready":""}</small>`; b.appendChild(document.createTextNode(c.text));
    b.onclick = () => playFrom(i); el.appendChild(b);
  });
  $("progressText").textContent = `${Math.max(0,state.current+1)} / ${state.flat.length} chunks`;
  const cl = $("chapterList"); cl.innerHTML = "<strong>Chapters</strong>";
  state.chapters.forEach((c,ci)=>{ const b=document.createElement("button"); b.textContent = `${c.title} — chunk ${state.flat.findIndex(f=>f.chapter===ci)+1}`; b.onclick=()=>playFrom(state.flat.findIndex(f=>f.chapter===ci)); cl.appendChild(b); });
  document.body.classList.toggle("has-reading", state.flat.length > 0);
  updateTransport();
}
function markActive() { document.querySelectorAll(".chunk").forEach(el=>{ const i=+el.dataset.i; el.classList.toggle("active", i===state.current); el.classList.toggle("ready", state.cache.has(i)); const sm = el.querySelector("small"); if (sm) sm.textContent = `${i+1} / ${state.flat.length}${state.cache.has(i)?" · ready":""}`; if (i===state.current) el.scrollIntoView({ block:"nearest", behavior:"smooth" }); }); $("progressText").textContent = `${state.current+1} / ${state.flat.length} chunks`; const c = state.flat[state.current]; if (c) { $("npChapter").textContent = c.chapterTitle; } updateTransport(); }
async function ensureChunk(i) {
  if (state.cache.has(i)) return state.cache.get(i);
  const o = currentOpts();
  const r = await synthChunk(state.flat[i].text, o);
  state.cache.set(i, r); markActive(); return r;
}
function currentOpts() { return { lang:prefs.lang, voice:prefs.voice, mixEnabled:prefs.mix, mixVoice:prefs.mixVoice, mixAmt:prefs.mixAmt ?? 50, speed:prefs.speed, steps:prefs.steps, deesser:prefs.deesser }; }
function stopSource() { state.playSeq++; try { currentSrc?.stop(); } catch {} currentSrc = null; }
async function playFrom(i, offset = 0) {
  if (!state.flat.length || i < 0) return;
  await ensureModelLoaded();
  const mySeq = ++state.playSeq;
  try { currentSrc?.stop(); } catch {} currentSrc = null;
  state.current = i; state.playing = true; state.offsetInChunk = offset || 0; syncPlayButtons(); markActive();
  try {
    const { samples, rate } = await ensureChunk(i);
    if (!state.playing || mySeq !== state.playSeq) return;
    const ctx = audioCtx(); const buf = ctx.createBuffer(1, samples.length, rate); buf.getChannelData(0).set(samples);
    const dur = samples.length / rate;
    if (state.offsetInChunk >= dur) state.offsetInChunk = 0;
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(gainNode); currentSrc = src;
    src.onended = () => { if (!state.playing || mySeq !== state.playSeq) return; state.offsetInChunk = 0; if (state.sleepChapterEnd && state.flat[state.current+1]?.chapter !== state.flat[state.current]?.chapter) { pause(); return; } if (state.current+1 < state.flat.length) playFrom(state.current+1); else { state.playing=false; syncPlayButtons(); onReadingFinished(); updateTransport(); } };
    state.startedAtCtx = ctx.currentTime;
    src.start(0, state.offsetInChunk);
    // lookahead: synthesize next two in background
    for (const n of [i+1, i+2]) if (n < state.flat.length && !state.cache.has(n)) ensureChunk(n).catch(()=>{});
    updateMediaSession(); updateTransport();
  } catch (e) { if (mySeq === state.playSeq) { state.playing=false; syncPlayButtons(); $("loadStatus").textContent = "That chunk didn't synthesize: " + e.message + " — press play to retry."; } }
}
function pause() {
  if (state.playing && actx && state.startedAtCtx) state.offsetInChunk = Math.min((state.offsetInChunk || 0) + (actx.currentTime - state.startedAtCtx), chunkDur(state.current));
  state.playing = false; stopSource(); syncPlayButtons(); updateTransport();
}
function resume() { if (state.flat.length) playFrom(Math.max(0, state.current), state.offsetInChunk || 0); }
function stopPlayback(clear=true) { stopSource(); if (clear) { state.playing=false; state.offsetInChunk = 0; syncPlayButtons(); } }
function syncPlayButtons() { const t = state.playing ? "⏸" : "▶"; $("playBtn").textContent = t; const m = $("mPlayBtn"); if (m) m.textContent = t; }
function chapterStart(ci) { return state.flat.findIndex(f => f.chapter === ci); }
function currentChapter() { const c = state.flat[state.current]; return c ? c.chapter : 0; }
function nextChapter() { const ci = currentChapter(); const n = chapterStart(ci + 1); if (n >= 0) playFrom(n); }
function prevChapter() {
  const ci = currentChapter(); const start = chapterStart(ci);
  const intoChapter = elapsedBefore(state.current) - elapsedBefore(Math.max(0, start)) + (state.offsetInChunk || 0);
  if (state.current > start || intoChapter > 3) playFrom(start);            // restart this chapter first
  else if (ci > 0) playFrom(chapterStart(ci - 1));                          // then step back a chapter
}
function seekTo(globalSec) {
  if (!state.flat.length) return;
  let t = Math.max(0, Math.min(globalSec, totalDur() - 0.05));
  let i = 0; while (i < state.flat.length - 1 && t > chunkDur(i)) { t -= chunkDur(i); i++; }
  const wasPlaying = state.playing;
  const off = state.cache.has(i) ? t : 0; // un-synthesized chunks start at their top; the estimate can't place us inside audio that doesn't exist yet
  if (wasPlaying) playFrom(i, off);
  else { stopSource(); state.current = i; state.offsetInChunk = off; markActive(); updateTransport(); }
}
function seekBy(delta) { seekTo(positionNow() + delta); }
function updateTransport() {
  const total = totalDur(), pos = positionNow();
  if (!state.scrubbing) { $("seekBar").value = total ? Math.round(pos / total * 1000) : 0; const m = $("mSeek"); if (m) m.value = total ? Math.round(pos / total * 1000) : 0; }
  $("playBar").style.width = total ? (pos / total * 100) + "%" : "0%";
  $("timeText").textContent = state.flat.length ? `${fmtTime(pos)} / ${fmtTime(total)}` : "";
  const mt = $("mTime"); if (mt) mt.textContent = state.flat.length ? `${fmtTime(pos)} / ${fmtTime(total)}` : "";
  const c = state.flat[state.current];
  const mTitle = $("mTitle"); if (mTitle) mTitle.textContent = state.title || "Nothing yet";
  const mCh = $("mChapter"); if (mCh) mCh.textContent = c ? c.chapterTitle : "";
  if ("mediaSession" in navigator && state.flat.length && total > 0) { try { navigator.mediaSession.setPositionState({ duration: total, playbackRate: 1, position: Math.min(pos, total) }); } catch {} }
}
setInterval(() => { if (state.playing || state.current >= 0) updateTransport(); }, 250);
function updateMediaSession() {
  if (!("mediaSession" in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({ title: state.title || "MegaTTS Reader", artist: AUTHOR, album: "MegaTTS Reader" });
  const set = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch {} };
  set("play", resume); set("pause", pause);
  set("nexttrack", nextChapter); set("previoustrack", prevChapter);
  set("seekto", (d) => { if (d.seekTime != null) seekTo(d.seekTime); });
  set("seekbackward", (d) => seekBy(-(d.seekOffset || 10))); set("seekforward", (d) => seekBy(d.seekOffset || 10));
}
async function onReadingFinished() { $("saveStatus").textContent = "Finished — Save exports the cached audio instantly, no re-synthesis."; try { await historyAdd({ title: state.title, date: new Date().toISOString(), text: $("text").value, opts: currentOpts(), chunks: state.flat.length }); } catch {} }
function toast(msg) { $("saveStatus").textContent = msg; }

// ---------- Export (cached PCM only — the fix for the video's slow save) ----------
function id3v2Tag(title, artist) {
  const frame = (id, text) => { const bytes = [0]; for (const ch of String(text).replace(/[^\x20-\x7E]/g, "")) bytes.push(ch.charCodeAt(0)); const f = []; for (const ch of id) f.push(ch.charCodeAt(0)); f.push(0, 0, (bytes.length >> 8) & 255, bytes.length & 255, 0, 0, ...bytes); return f; };
  const body = [...frame("TIT2", title || "MegaTTS Reader"), ...frame("TPE1", artist)];
  const size = body.length;
  return new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, (size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127, size & 127, ...body]);
}
async function exportAudio() {
  if (!state.flat.length) return;
  $("saveStatus").textContent = "Preparing export from cached chunks…";
  const missing = []; state.flat.forEach((c,i)=>{ if(!state.cache.has(i)) missing.push(i); });
  if (missing.length) { const ok = confirm(`${missing.length} chunks haven't been synthesized yet. Synthesize them now to export the complete reading? (Cancel exports only what's ready.)`); if (ok) { await ensureModelLoaded(); for (const i of missing) { $("saveStatus").textContent = `Synthesizing ${i+1} / ${state.flat.length} for export…`; await ensureChunk(i); } } }
  const parts = []; state.flat.forEach((c,i)=>{ if (state.cache.has(i)) parts.push(state.cache.get(i)); });
  if (!parts.length) { toast("Nothing synthesized yet."); return; }
  const rate = parts[0].rate; const all = concat(parts.map(p=>p.samples));
  let blob;
  if (prefs.format === "mp3") {
    const Enc = (window.lamejs && window.lamejs.Mp3Encoder) || window.Mp3Encoder;
    if (!Enc) { toast("MP3 encoder still loading — exported WAV instead."); blob = encodeWav(all, rate); }
    else { const enc = new Enc(1, rate, 128); const chunks=[]; for (let i=0;i<all.length;i+=1152){ const s=new Int16Array(Math.min(1152,all.length-i)); for(let j=0;j<s.length;j++) s[j]=Math.max(-32768,Math.min(32767,all[i+j]*32767)); const d=enc.encodeBuffer(s); if(d.length)chunks.push(new Int8Array(d)); } const end=enc.flush(); if(end.length)chunks.push(new Int8Array(end)); blob=new Blob([id3v2Tag(state.title, AUTHOR), ...chunks],{type:"audio/mpeg"}); }
  } else blob = encodeWav(all, rate);
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = (state.title||"reading").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"") + "." + (blob.type==="audio/mpeg"?"mp3":"wav"); a.click(); setTimeout(()=>URL.revokeObjectURL(a.href), 4000);
  toast(`Saved — ${(blob.size/1048576).toFixed(2)} MB, assembled from cache with no re-synthesis.`);
}

// ---------- UI wiring ----------
function fillSelects() {
  $("lang").innerHTML = LANGS31.map(([c,n])=>`<option value="${c}">${n}</option>`).join("");
  $("voice").innerHTML = VOICES.map(([id,n])=>`<option value="${id}">${n} · ${id}</option>`).join("");
  $("mixVoice").innerHTML = VOICES.map(([id,n])=>`<option value="${id}">${n} · ${id}</option>`).join("");
  $("lang").value = prefs.lang; $("voice").value = prefs.voice; $("mixVoice").value = prefs.mixVoice; $("engine").value = prefs.engine;
  $("speed").value = prefs.speed; $("steps").value = prefs.steps; $("deesser").value = prefs.deesser; $("format").value = prefs.format;
  $("mixToggle").checked = prefs.mix; $("mix").value = prefs.mixAmt ?? 50; $("mixPanel").hidden = !prefs.mix;
  document.documentElement.dataset.theme = prefs.theme;
  syncLabels();
}
function syncLabels() {
  const s = +prefs.speed; $("speedVal").textContent = `${s.toFixed(2)}× · ${s<0.95?"Unhurried":s<=1.15?"Natural":s<=1.25?"Brisk":"Fast"}`; $("speedBadge").textContent = s.toFixed(2)+"×";
  const st = +prefs.steps; $("stepsVal").textContent = `${st} steps · ${st<=4?"Draft — fastest":st<=8?"Balanced":st<=12?"High":"Maximum — slowest"}`;
  $("mixVal").textContent = (prefs.mixAmt ?? 50) + "%";
  const n = $("text").value.length; $("charCount").textContent = `${n.toLocaleString()} / 30,000 characters`;
  $("estTime").textContent = n ? `≈ ${estimateMinutes(n, s).toFixed(1)} min listening · ≈ ${chunkDocument($("text").value, prefs.lang, { dropBracketTags: $("cleanToggle").checked }).reduce((a,c)=>a+c.chunks.length,0)} chunks` : "";
  const isV2 = prefs.engine === "st2" || prefs.engine === "st2-webgpu";
  if (isV2 && !$("lang").dataset.v2) { $("lang").innerHTML = LANGS5.map(([c,n])=>`<option value="${c}">${n}</option>`).join(""); $("lang").dataset.v2="1"; if(!LANGS5.some(([c])=>c===prefs.lang)) { prefs.lang="en"; $("lang").value="en"; } }
  if (!isV2 && $("lang").dataset.v2) { delete $("lang").dataset.v2; $("lang").innerHTML = LANGS31.map(([c,n])=>`<option value="${c}">${n}</option>`).join(""); $("lang").value = prefs.lang; }
}
function bind(id, ev, fn) { $(id).addEventListener(ev, fn); }
fillSelects();
bind("text","input",()=>{ syncLabels(); if(!$("docTitle").value) $("docTitle").placeholder = detectTitle(cleanText($("text").value)); });
bind("lang","change",e=>{prefs.lang=e.target.value;savePrefs();});
bind("voice","change",e=>{prefs.voice=e.target.value;savePrefs();state.cache.clear();});
bind("mixVoice","change",e=>{prefs.mixVoice=e.target.value;savePrefs();});
bind("engine","change",e=>{prefs.engine=e.target.value;savePrefs();syncLabels();state.engineUsed=null;state.modelLoaded=null;$("modelStatus").textContent="Engine changed — it loads before the next generation.";});
bind("speed","input",e=>{prefs.speed=+e.target.value;savePrefs();syncLabels();});
bind("steps","input",e=>{prefs.steps=+e.target.value;savePrefs();syncLabels();});
bind("deesser","change",e=>{prefs.deesser=e.target.value;savePrefs();state.cache.clear();renderChunks();});
bind("format","change",e=>{prefs.format=e.target.value;savePrefs();});
bind("mixToggle","change",e=>{prefs.mix=e.target.checked;$("mixPanel").hidden=!prefs.mix;savePrefs();state.cache.clear();});
bind("mix","input",e=>{prefs.mixAmt=+e.target.value;savePrefs();syncLabels();});
bind("themeBtn","click",()=>{prefs.theme=prefs.theme==="dark"?"light":"dark";document.documentElement.dataset.theme=prefs.theme;savePrefs();});
bind("collapseBtn","click",e=>{const t=$("text");t.classList.toggle("collapsed");e.target.textContent=t.classList.contains("collapsed")?"Show more":"Show less";});
bind("clearBtn","click",()=>{$("text").value="";syncLabels();});
bind("pasteBtn","click",async()=>{try{$("text").value=await navigator.clipboard.readText();syncLabels();}catch{toast("Clipboard permission denied — paste manually.");}});
bind("openFileBtn","click",()=>$("fileInput").click());
bind("fileInput","change",async e=>{
  const f=e.target.files[0]; e.target.value=""; if(!f) return;
  try {
    let txt = await extractFileText(f);
    let note = "";
    if (txt.length > 30000) { txt = txt.slice(0, 30000); note = " (first 30,000 characters — the reader's current limit)"; }
    $("text").value = txt;
    $("docTitle").value = f.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
    $("fileStatus").textContent = `Loaded ${f.name} — ${txt.length.toLocaleString()} characters${note}. Press Synthesize when you're ready.`;
    syncLabels();
  } catch (err) { $("fileStatus").textContent = "Couldn't read that file: " + err.message; }
});
bind("cleanPreviewBtn","click",()=>{const p=$("cleanPreview");p.hidden=!p.hidden;if(!p.hidden)p.textContent=cleanText($("text").value,{dropBracketTags:$("cleanToggle").checked});});
bind("loadBtn","click",async()=>{try{await loadModel();}catch(e){$("loadStatus").textContent="Couldn't load any engine on this device: "+e.message;}});
bind("unloadBtn","click",()=>{workerCall({type:"unload"}).catch(()=>{});state.engineUsed=null;state.modelLoaded=null;$("modelStatus").textContent="Model unloaded (browser cache kept).";});
bind("storageBtn","click",async()=>{try{const est=await navigator.storage.estimate();$("storageText").textContent=`Browser storage used: ${(est.usage/1048576).toFixed(0)} MB of ${(est.quota/1073741824).toFixed(1)} GB (includes the cached model).`;}catch{$("storageText").textContent="Storage estimate unavailable in this browser.";}});
bind("previewBtn","click",async()=>{ $("previewStatus").textContent="Loading the model first (cached files first), then generating your preview…"; try{ await ensureModelLoaded(); const r=await synthChunk("Hello. This is the voice you selected, generated entirely on your device.", currentOpts()); const ctx=audioCtx(); const buf=ctx.createBuffer(1,r.samples.length,r.rate); buf.getChannelData(0).set(r.samples); const s=ctx.createBufferSource(); s.buffer=buf; s.connect(gainNode); s.start(); $("previewStatus").textContent="Playing preview — "+prefs.voice; }catch(e){ $("previewStatus").textContent="Preview failed: "+e.message; } });
bind("synthBtn","click",async()=>{
  const raw=$("text").value.trim(); if(!raw){toast("Add some text first.");return;}
  $("synthBtn").disabled=true; $("synthBtn").textContent="Loading model…";
  try{
    await ensureModelLoaded(); // model first — generation is never attempted before this resolves
    $("synthBtn").textContent="Preparing…";
    state.chapters = chunkDocument(raw, prefs.lang, { dropBracketTags: $("cleanToggle").checked });
    state.flat = flatBuild(state.chapters); state.cache.clear(); state.offsetInChunk = 0; state.title = $("docTitle").value.trim() || detectTitle(cleanText(raw));
    $("npTitle").textContent = state.title; $("npAuthor").textContent = "by " + AUTHOR; renderChunks();
    $("synthBtn").textContent="🎙 Synthesize";
    await playFrom(0);
  }catch(e){ $("loadStatus").textContent = e.message; }
  $("synthBtn").disabled=false; $("synthBtn").textContent="🎙 Synthesize";
});
bind("playBtn","click",()=>{ if(state.playing) pause(); else resume(); });
bind("mPlayBtn","click",()=>{ if(state.playing) pause(); else resume(); });
bind("stopBtn","click",()=>{stopPlayback(true); state.current=-1; state.offsetInChunk=0; markActive(); updateTransport();});
bind("prevBtn","click",()=>playFrom(Math.max(0,state.current-1)));
bind("nextBtn","click",()=>playFrom(Math.min(state.flat.length-1,state.current+1)));
bind("prevChBtn","click",prevChapter);
bind("nextChBtn","click",nextChapter);
bind("mPrevChBtn","click",prevChapter);
bind("mNextChBtn","click",nextChapter);
const scrubStart = () => { state.scrubbing = true; };
const scrubEnd = (el) => { state.scrubbing = false; if (state.flat.length) seekTo(+el.value / 1000 * totalDur()); };
bind("seekBar","pointerdown",scrubStart); bind("seekBar","input",()=>{ if(state.flat.length) $("timeText").textContent = `${fmtTime(+$("seekBar").value/1000*totalDur())} / ${fmtTime(totalDur())}`; }); bind("seekBar","change",()=>scrubEnd($("seekBar")));
bind("mSeek","pointerdown",scrubStart); bind("mSeek","change",()=>scrubEnd($("mSeek")));
bind("chaptersBtn","click",()=>{ $("chapterList").hidden = !$("chapterList").hidden; });
bind("saveBtn","click",exportAudio);
bind("speedBadge","click",()=>{ const opts=[0.9,1.0,1.1,1.25]; const nx=opts[(opts.indexOf(+prefs.speed.toFixed(2))+1)%opts.length]||1.1; prefs.speed=nx; $("speed").value=nx; savePrefs(); syncLabels(); toast("Speed for chunks not yet synthesized: "+nx.toFixed(2)+"×. Already-synthesized chunks keep their recorded speed."); });
bind("timer","change",e=>{ clearTimeout(state.sleepTimer); state.sleepChapterEnd = e.target.value==="-1"; const mins=+e.target.value; if(mins>0){ state.sleepTimer=setTimeout(()=>{ if(gainNode){ const t=actx.currentTime; gainNode.gain.cancelScheduledValues(t); gainNode.gain.setValueAtTime(gainNode.gain.value,t); gainNode.gain.linearRampToValueAtTime(0,t+5); setTimeout(()=>{pause(); if(gainNode)gainNode.gain.value=1;},5200);} }, mins*60000); toast(`Sleep timer: ${mins} min, with a 5-second fade.`);} });
bind("historyBtn","click",async()=>{ const items=await historyAll(); $("historyList").innerHTML = items.length? "" : "<p class='muted'>No readings yet. Finished readings are saved here automatically.</p>"; items.forEach(it=>{ const d=document.createElement("div"); d.className="hist-item"; d.innerHTML=`<span><strong></strong><br><small class='muted'>${new Date(it.date).toLocaleString()} · ${it.chunks} chunks</small></span>`; d.querySelector("strong").textContent=it.title; const load=document.createElement("button"); load.className="small"; load.textContent="Open"; load.onclick=()=>{ $("text").value=it.text; $("docTitle").value=it.title; syncLabels(); $("historyDlg").close(); }; const del=document.createElement("button"); del.className="small danger"; del.textContent="Delete"; del.onclick=async()=>{await historyDel(it.id); d.remove();}; d.append(load,del); $("historyList").appendChild(d); }); $("historyDlg").showModal(); });
bind("modelsBtn","click",()=>{ document.querySelector(".compose").scrollIntoView({behavior:"smooth"}); $("loadBtn").focus(); });
// ---------- One-time welcome lightbox ----------
const WELCOME_KEY = "megatts-reader-welcome-v1";
function showWelcome() { const d = $("welcomeDlg"); if (d && !d.open) d.showModal(); }
bind("welcomeCloseBtn","click",()=>{ localStorage.setItem(WELCOME_KEY, "seen"); $("welcomeDlg").close(); });
bind("helpBtn","click",showWelcome);
$("welcomeDlg").addEventListener("close",()=>localStorage.setItem(WELCOME_KEY, "seen"));
if (!localStorage.getItem(WELCOME_KEY)) showWelcome();
document.addEventListener("keydown",e=>{ if(e.target.matches("input,textarea,select"))return; if(e.code==="Space"){e.preventDefault();$("playBtn").click();} if(e.key==="ArrowRight")$("nextBtn").click(); if(e.key==="ArrowLeft")$("prevBtn").click(); });
$("isolatedBadge").textContent = self.crossOriginIsolated ? "Local · cross-origin isolated (fast WASM)" : "Local processing";
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(()=>{});
syncLabels();
