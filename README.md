# LangLeaf

> **Note:** LangLeaf is a **personal project** I built for my own day-to-day use, not a commercial product or a promise of long-term support. I'm sharing it publicly in case anyone else with a similar setup finds it useful; feel free to use, fork, or adapt it however you like.

I use **Helium** (and other Chromium forks like Brave) that don't ship Chrome's built-in page translation. Most existing extensions either felt clunky, asked for API keys, or sent every page I read to a remote server—so I built a lightweight one for myself.

LangLeaf translates foreign-language web pages into English **right on your computer**—no cloud translation API, no API keys, no account, and no page text ever leaves your browser.

Works on **Helium**, **Brave**, **Vivaldi**, **Edge**, **Chrome**, and other Manifest V3 Chromium browsers.

---

## Features

- **Automatic translation on foreign pages:** Detects non-English pages after load and translates them directly into English.
- **No translation API required:** Zero external translation services, zero rate limits, zero subscriptions.
- **One-click revert:** A minimal floating pill stays in the top-right corner with an **Original** button to restore the exact original text at any time.
- **Dynamic content support:** After the initial pass, a lightweight `MutationObserver` and tab-click rescan pick up lazy-loaded feeds, carousels, and tabbed sections (and shut off immediately when you click **Original** or **×**).
- **Right-click menu:** Manually trigger **Translate page to English** or **Show original page** from any page's context menu.
- **Per-site & global controls:** Toggle **Auto-translate pages** on/off globally or **Skip `<site>`** for any domain from the popup.
- **On-device language management:** See every saved language pack with its size in the popup, remove individual languages with the **`×`** button, or clear all cached models at once.

---

## Privacy & What Connects to the Internet

Let's be exact about network behavior:

- **No page content, URLs, or browsing history are ever transmitted anywhere.** Translation runs 100% locally inside your browser.
- **No telemetry, analytics, or third-party translation APIs.**
- **One-time model downloads only:** The *first* time you translate a new language, LangLeaf fetches `models.json` and that language's quantized model pack from Mozilla's public Google Cloud Storage bucket (`storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data`). It decompresses and caches the files in `IndexedDB`. Every page in that language after that translates completely offline.

---

## Supported Languages

Mozilla's live production registry currently provides **55 released `*-en` translation pairs** (covering 54 entries in the LangLeaf popup dropdown, since Norwegian `no` normalizes to `nb`):

> Afrikaans, Arabic, Belarusian, Bengali, Bulgarian, Catalan, Chinese (Simplified & Traditional), Czech, Danish, Dutch, Estonian, Basque, Filipino, Finnish, French, Galician, German, Greek, Gujarati, Hebrew, Hindi, Hungarian, Icelandic, Indonesian, Italian, Japanese, Kannada, Korean, Latvian, Lithuanian, Malay, Malayalam, Marathi, Norwegian, Persian, Polish, Portuguese, Romanian, Russian, Serbo-Croatian, Slovak, Slovenian, Spanish, Swedish, Tamil, Telugu, Thai, Turkish, Ukrainian, Urdu, Uyghur, Vietnamese.

*(Availability and model architecture come directly from Mozilla's public Firefox Translations registry and may expand over time.)*

---

## Storage Footprint (Honest Numbers)

### Extension Size
| Item | Size |
| :--- | :--- |
| Packaged extension (`langleaf.zip` / `langleaf.crx`) | **1.85 MiB** (`1,938,093` B zip / `1,938,686` B crx) |
| Rust extension core (`dist/pkg/langleaf_bg.wasm`) | **97.0 KiB** (`99,329` B) |
| Translation engine (`dist/bergamot/bergamot-translator-worker.wasm`) | **4.93 MiB** (`5,174,294` B uncompressed) |
| Pre-check detector (`dist/auto-detect.js`) | **3.4 KiB** (`3,450` B) |

### Cached Language Packs (`IndexedDB`)
Each language you translate is downloaded **once** and stored separately in `IndexedDB`. Total cached size equals the uncompressed **model weights** plus a small **lexical shortlist + vocabulary** (typically **~3–8 MiB** extra).

From Mozilla's live `models.json`, the uncompressed **model weights alone** range from **16.3 MiB** to **41.9 MiB** (median **30.1 MiB**):

| Language | Architecture | Model Weights Only | Typical Total w/ Vocab + Lex |
| :--- | :--- | :--- | :--- |
| Hindi (`hi`) | `tiny` | 16.3 MiB | ~20–24 MiB |
| Spanish, French, German, Russian, Arabic | `base-memory` | 30.1 MiB | ~34–38 MiB |
| Chinese Traditional (`zh_hant`) | `base-memory` | 41.8 MiB | ~49 MiB *(observed in browser)* |
| Japanese (`ja`), Korean (`ko`), Chinese Simplified (`zh`) | `base-memory` | 41.9 MiB | ~45–50 MiB |

*(You only store the languages you actually use, and you can delete any single language pack or clear all from the popup at any time.)*

---

## CPU & Memory Usage

I haven't run formal synthetic benchmarks, so here is accurately what happens under the hood:

- **English pages (idle):** Only `auto-detect.js` (3.4 KiB) runs once after load to check `<html lang>`, non-Latin characters, and basic stopwords, then exits immediately. Neither the Rust core nor the translation engine is loaded—essentially **zero** ongoing CPU or RAM overhead.
- **Active translation:** Translation runs on your CPU inside a Manifest V3 **offscreen document Web Worker**, so page scrolling stays responsive. CPU spikes briefly while batches translate; RAM rises to hold the WASM runtime plus the active loaded language pack(s) until the model is removed or the offscreen worker unloads.
- **After translation finishes:** The page sits idle aside from a lightweight `childList`-only `MutationObserver` watching for newly injected content (and a click listener for tab switches). Clicking **Original** or **×** disconnects both immediately.

---

## Known Limitations

- **Self-signed `.crx` files:** Modern Chromium browsers block drag-and-drop installation of self-signed `.crx` files with `CRX_REQUIRED_PROOF_MISSING` unless distributed through the Chrome Web Store or allowed via enterprise policy. Use **Load unpacked** with `dist/` (or an extracted release zip).
- **Fixed-width site layouts:** Some sites use fixed-width `overflow: hidden` boxes designed for shorter scripts (such as Chinese), so longer translated English headlines can occasionally clip inside the site's own CSS.
- **Auto-detect edge cases:** Very short pages or mixed-language pages may need you to select the source language manually from the popup.
- **Translation quality:** Offline quantized models are fast and private, though large cloud models can still sound more natural on rare idioms or complex literary phrasing.

---

## How It Works

```text
auto-detect.js (3.4 KiB)   ── exits immediately on English pages
        │ (foreign page detected, or manual right-click / popup)
        ▼
background.js (MV3 worker) ── injects content-loader.js & routes messages
        │
        ├─▶ Rust WASM core (src/, ~97 KiB)
        │     • TreeWalker DOM extraction (skips code, scripts, inputs, hidden nodes)
        │     • Whitespace-preserving in-place replacement + WeakSet incremental tracking
        │     • Viewport-first batching, language detection, instant Original restore
        │
        └─▶ Offscreen Web Worker (vendor/bergamot/ + IndexedDB)
              • Bergamot / Marian NMT WASM engine
              • One-time gzip model download + native DecompressionStream
              • Persistent per-language IndexedDB cache
```

---

## Install

### From a Release (No Build Tools Needed)
1. Download and unzip `langleaf.zip` (or use `dist/`).
2. Open `chrome://extensions` (or `brave://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the extracted folder.

*(On Helium/Brave, confirm **Site access** for LangLeaf is set to **On all sites** so automatic translation can run on page load.)*

---

## Build From Source

Prerequisites: `rustup` with `wasm32-unknown-unknown` target, `wasm-pack`, and `node`.

```bash
rustup target add wasm32-unknown-unknown
./build.sh
```

`build.sh` compiles the Rust WASM core (`wasm-pack build --target web --release`), copies `extension/` and `vendor/bergamot/` into `dist/`, creates `langleaf.zip`, and signs `langleaf.crx` using a locally generated `extension-key.pem` (ignored by `.gitignore`—keep it private if you want stable extension IDs across rebuilds).

---

## License & Third-Party Notices

LangLeaf source code is licensed under the [MIT License](LICENSE).

- `vendor/bergamot/` is redistributed from [`@browsermt/bergamot-translator`](https://github.com/browsermt/bergamot-translator) (`0.4.9`), licensed under **MPL-2.0**.
- Quantized translation models are downloaded at runtime from Mozilla's public Firefox Translations model bucket (not bundled in this repository).
