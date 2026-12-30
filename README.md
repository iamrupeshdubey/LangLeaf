# LangLeaf

Just a small personal project I put together because I use Helium (and sometimes Brave), and neither ships Chrome's built-in page translation. Most translation extensions either felt slow, asked for API keys, or shipped every page I opened off to someone else's server.

So I built this for myself. I'm putting it on GitHub in case anyone else runs into the same annoyance. It's not a commercial product and I'm not promising active maintenance—feel free to use it, fork it, or tweak it however you want.

Works on Helium, Brave, Vivaldi, Edge, Chrome, and other MV3 Chromium browsers.

## What it does

- Automatically translates non-English pages to English after they load.
- Keeps a small pill in the top-right corner with an **Original** button if you want to switch back.
- Picks up dynamically loaded feeds, tabs, and carousels after the initial pass (and stops watching as soon as you hit **Original** or close the pill).
- Adds right-click options to translate or restore a page manually.
- Lets you turn auto-translate off or skip specific sites from the popup.
- Caches downloaded language packs locally in IndexedDB and lets you remove them one by one or clear them all.

## Privacy and network usage

No translation APIs, no API keys, no accounts, no analytics, and no page text or URLs ever leave your browser.

The only time LangLeaf touches the network is the first time you translate a new language. It grabs `models.json` and that language's compressed model files from Mozilla's public Firefox Translations bucket (`storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data`), decompresses them, and saves them in IndexedDB. After that, that language runs completely offline.

## Supported languages

Mozilla's production registry currently has **55 released `*-en` pairs** (54 options in the popup dropdown since `no` maps to `nb`):

Afrikaans, Arabic, Belarusian, Bengali, Bulgarian, Catalan, Chinese (Simplified & Traditional), Czech, Danish, Dutch, Estonian, Basque, Filipino, Finnish, French, Galician, German, Greek, Gujarati, Hebrew, Hindi, Hungarian, Icelandic, Indonesian, Italian, Japanese, Kannada, Korean, Latvian, Lithuanian, Malay, Malayalam, Marathi, Norwegian, Persian, Polish, Portuguese, Romanian, Russian, Serbo-Croatian, Slovak, Slovenian, Spanish, Swedish, Tamil, Telugu, Thai, Turkish, Ukrainian, Urdu, Uyghur, Vietnamese.

## Size, memory, and CPU

Being upfront about what it takes:

- The extension package itself (`langleaf.zip` / `langleaf.crx`) is about **1.86 MiB**. Most of that is the Bergamot translation engine (`4.93 MiB` uncompressed WASM). The Rust extension core is `106 KiB`, and the initial `auto-detect.js` check is `3.4 KiB`.
- Language packs download once and live in IndexedDB. Just the model weights range from **16.3 MiB** (Hindi `tiny`) to **30.1 MiB** (Spanish, French, German, Russian, Arabic) up to **41.9 MiB** (Japanese, Korean, Chinese). Once vocab and shortlist files are added, expect roughly **20 to 50 MiB per language** on disk (Chinese Traditional took ~49 MiB in my browser).
- On English pages, only the tiny `auto-detect.js` check runs once and exits—the WASM core and translation worker never even load.
- While translating, CPU spikes briefly inside an offscreen Web Worker so scrolling doesn't freeze, and RAM goes up while the active language model is loaded. I haven't run formal browser benchmarks across machines, so exact numbers will depend on your CPU and page size.

## Known quirks

- Modern Chromium blocks drag-and-drop installs of self-signed `.crx` files (`CRX_REQUIRED_PROOF_MISSING`). Load the unzipped folder with **Load unpacked** instead.
- Some sites use fixed-width boxes with `overflow: hidden` built for shorter scripts like Chinese, so longer English headlines can get clipped by the site's own CSS.
- Very short or mixed-language pages can trip up auto-detect; you can pick the language manually from the popup.
- Offline quantized models are fast and private, though large cloud models still read more naturally on tricky idioms.
- Only tested on Chromium (Helium and Brave) so far—not packaged for Safari yet.

## How it works

A tiny JS pre-check (`auto-detect.js`) runs after load and bails right away on English pages. When a page looks non-English, `background.js` injects the extension core, which is written in **Rust** and compiled to **WebAssembly** (`src/`). Rust handles DOM walking, skipping code/inputs/hidden nodes, viewport-first length-sorted batching, incremental tracking for dynamic sections, and instant restore.

Actual translation runs off the main thread in an MV3 offscreen document using **Bergamot** (`vendor/bergamot/`), downloading language files in parallel chunks when supported and reusing a local IndexedDB cache.

## Install

1. Download and unzip `langleaf.zip` from Releases (or use `dist/`).
2. Open `chrome://extensions` (or `brave://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and pick the extracted folder.
5. Make sure **Site access** is set to **On all sites** if you want auto-translate on load.

## Building from source

You'll need `rustup` with the `wasm32-unknown-unknown` target, `wasm-pack`, and `node`.

```bash
rustup target add wasm32-unknown-unknown
./build.sh
```

`build.sh` compiles the Rust core, copies everything into `dist/`, zips `langleaf.zip`, and signs `langleaf.crx` with a local `extension-key.pem` (gitignored).

## Credits & license

My code is under the [MIT License](LICENSE). See [PRIVACY.md](PRIVACY.md) for the short privacy policy.

- `vendor/bergamot/` comes from [`@browsermt/bergamot-translator`](https://github.com/browsermt/bergamot-translator) (`0.4.9`), licensed under **MPL-2.0**. (The unused Node.js compatibility shim was stripped from `translator-worker.js` so the extension bundle stays browser-only.)
- Translation models are fetched at runtime from Mozilla's public Firefox Translations bucket and aren't bundled in this repo.
