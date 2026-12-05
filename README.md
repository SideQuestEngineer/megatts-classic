# MegaTTS Classic

**Listen to documents with on-device AI narration — no server, no uploads, no account.**

MegaTTS Classic is a browser-based text-to-speech reader that runs
on-device speech models **entirely on your device** with ONNX Runtime Web (WebGPU or WASM).
Paste text or import a document, press **Synthesize**, and listen in a
streaming reader with chapters, a sleep timer, and lock-screen controls.
Your text and audio never leave your device — there is no backend at all.

**Live demo:** [megatts.com/reader.html](https://megatts.com/reader.html)

![MegaTTS Classic](docs/screenshot.png)

## Features

- **100% local inference** — the speech model runs in a Web Worker via
  Transformers.js / ONNX Runtime Web. Text and audio are never sent anywhere.
- **Document import** — PDF, DOCX, Markdown, and plain text files, extracted
  in the browser (PDF.js / Mammoth from CDN).
- **Speech-friendly text cleaning** — citations, bracketed asides, stage
  directions, URLs, Markdown tables, and code fences are stripped before
  synthesis, so the narration reads like prose, not markup.
- **Streaming chapter player** — lookahead synthesis (chunks n+1, n+2 are
  generated while n plays), pause/resume from the exact offset, scrub bar,
  previous/next chapter, and a mobile now-playing bar.
- **Media Session controls** — play/pause, seek, and chapter skip from your
  lock screen or headset.
- **Voices** — 10 built-in voice personas (F1–F5, M1–M5), plus an
  experimental two-voice blend (Mix Voices).
- **Audio polish** — per-chunk peak normalization and a de-esser
  (light static / dynamic sibilance-triggered).
- **Export from cache** — save the finished reading as WAV or MP3. Export is
  assembled from already-generated audio, so it never re-synthesizes.
- **Sleep timer** — with a 5-second fade-out, or "end of chapter" mode.
- **Reading history** — finished readings are kept in IndexedDB on your
  device only.
- **PWA** — installable; the service worker caches only the app shell. Model
  files are cached by the browser after the first download.

## Requirements

- A modern browser (Chrome or Edge recommended; WebGPU gives the best
  performance, WASM fallback works everywhere modern).
- A one-time model download on first use (~200 MB).
  Models are fetched from the Hugging Face CDN and cached by the browser.
- Some phones can't hold a ~200 MB model in a browser tab — the app will say
  so honestly rather than fail silently. Desktop Chrome/Edge is the most
  reliable experience.

## Install & run

There is **no build step and no server code**. The app is plain static
files — serve the folder with anything.

### Run locally

```bash
git clone https://github.com/SideQuestEngineer/megatts-classic.git
cd megatts-classic

# Python
python3 -m http.server 8080

# …or Node
npx serve .
```

Then open <http://localhost:8080>.

> **Performance note:** multi-threaded WASM needs cross-origin isolation
> (COOP/COEP headers). Without them the app still works — WASM runs
> single-threaded and WebGPU is unaffected. The included `vercel.json`
> sets the headers for Vercel; for other hosts, add:
>
> ```
> Cross-Origin-Opener-Policy: same-origin
> Cross-Origin-Embedder-Policy: require-corp
> ```

### Deploy

| Host | How |
| --- | --- |
| **Vercel** | `vercel` from this folder (framework preset: *Other / static*). `vercel.json` already sets COOP/COEP and cache headers. Or import the repo from the Vercel dashboard. |
| **Netlify** | Drag-and-drop the folder, or connect the repo with no build command and publish directory `.`. Add the COOP/COEP headers above in a `_headers` file for multi-threaded WASM. |
| **GitHub Pages** | Push to a repo and enable Pages on the root. (Pages can't set COOP/COEP, so WASM runs single-threaded; WebGPU still works.) |
| **Any static host / nginx / Apache / S3** | Copy the files as-is. No PHP, no database, no environment variables. |

## How it works

```
index.html            App shell and UI
style.css             Warm plum/coral design, light + dark, responsive
app.js                UI, player, export, history
worker.js             Inference worker (Transformers.js text-to-speech)
text.js               Cleaning, chapter detection, chunking (≤280 chars; ≤110 for ko/ja)
audio.js              Peak normalization, de-esser, WAV assembly
sw.js                 App-shell cache only (models are cached by Transformers.js)
manifest.webmanifest  PWA manifest
vercel.json           COOP/COEP + cache headers for Vercel deploys
```

**Engine fallback chain** (selected automatically, best first):

1. **Studio · WebGPU fp16** (~200 MB, 31 languages) —
   [`open-world-group/Supertonic-3-ONNX`](https://huggingface.co/open-world-group/Supertonic-3-ONNX)
2. **Fast · WASM mixed precision** — fp32 encoder/vocoder with a
   quantized (q8) latent denoiser only; the vocoder is never quantized
   (full-q8 output is unintelligible per the model card).
3. **v2 engines · WebGPU / WASM fp32** (~262 MB, 5 languages) —
   [`onnx-community/Supertonic-TTS-ONNX`](https://huggingface.co/onnx-community/Supertonic-TTS-ONNX)

Synthesis is gated on the model being fully loaded first, and model files
are loaded cache-first — a reload with a cached model starts in seconds.

## Privacy

There is no server component, no analytics in this codebase, and no network
traffic except the one-time model download from Hugging Face (and the
PDF.js/Mammoth libraries from CDN). Documents, generated audio, settings,
and history stay in your browser's storage on your device.

## Honest limits

- Speed and even loadability depend on the device. First load is the slow
  part — the UI shows per-file download progress.
- Readings are re-synthesized when reopened from history (the model is
  cached, the audio is regenerated); exports are the way to keep audio.

## License

The code in this repository is released under the [MIT License](LICENSE).

The **speech model weights are not covered by this license** — they are
Supertonic, OpenRAIL-M, © Supertone Inc., and are downloaded at runtime
from Hugging Face under their own terms. The voice persona names in the
UI are this app's labels, not Supertone product names.

## Author

Built by [Charles Kim](https://sidequestengineer.com) —
[SideQuest Engineer](https://sidequestengineer.com). Part of the
[MegaTTS](https://megatts.com) family of browser-local TTS tools.

MegaTTS Classic began as an homage to a favorite mobile reader app and has
grown well past it — document import, a chapter player with exact-offset
resume, cache-only export, and on-device history are all original to this
app.
