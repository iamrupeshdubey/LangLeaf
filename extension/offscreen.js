const REGISTRY_URL =
  "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/db/models.json";
const DB_NAME = "langleaf-models";
const DB_VERSION = 2;
const STORE_MODELS = "models";
const STORE_META = "meta";

const REGISTRY_CACHE_KEY = "registryCache";
const REGISTRY_TTL_MS = 4 * 60 * 60 * 1000; // Matches GCS cache-control max-age=14400
const PARALLEL_DOWNLOAD_MIN_BYTES = 4 * 1024 * 1024;
const PARALLEL_DOWNLOAD_PARTS = 4;

let dbPromise = null;
let worker = null;
let workerReady = null;
let workerSeq = 1;
const pendingCalls = new Map();
const loadedLangs = new Set();
const loadingLangs = new Map();
let cachedRegistry = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_MODELS)) {
          db.createObjectStore(STORE_MODELS, { keyPath: "lang" });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
  }
  return dbPromise;
}

async function dbGet(lang) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MODELS, "readonly");
    const req = tx.objectStore(STORE_MODELS).get(lang);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(record) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MODELS, "readwrite");
    tx.objectStore(STORE_MODELS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbList() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MODELS, "readonly");
    const req = tx.objectStore(STORE_MODELS).getAll();
    req.onsuccess = () => {
      const rows = (req.result || []).map((r) => ({
        lang: r.lang,
        sizeBytes: r.sizeBytes,
        updatedAt: r.updatedAt,
        architecture: r.architecture || "base-memory",
      }));
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

async function dbDelete(lang) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MODELS, "readwrite");
    const store = tx.objectStore(STORE_MODELS);
    if (lang) {
      store.delete(lang);
    } else {
      store.clear();
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function callWorker(name, args, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = workerSeq++;
    pendingCalls.set(id, { resolve, reject });
    worker.postMessage({ id, name, args }, transfer);
  });
}

async function ensureWorker() {
  if (workerReady) return workerReady;
  workerReady = (async () => {
    const workerUrl = chrome.runtime.getURL("bergamot/translator-worker.js");
    worker = new Worker(workerUrl);
    worker.addEventListener("message", ({ data }) => {
      const entry = pendingCalls.get(data.id);
      if (!entry) return;
      pendingCalls.delete(data.id);
      if (data.error) {
        entry.reject(new Error(data.error.message || "Worker error"));
      } else {
        entry.resolve(data.result);
      }
    });
    worker.addEventListener("error", (err) => {
      for (const [, entry] of pendingCalls) {
        entry.reject(new Error(err.message || "Worker crashed"));
      }
      pendingCalls.clear();
      worker = null;
      workerReady = null;
      loadedLangs.clear();
    });
    await callWorker("initialize", [{ cacheSize: 32768 }]);
  })();
  return workerReady;
}

async function metaGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, "readonly");
    const req = tx.objectStore(STORE_META).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function metaPut(record) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, "readwrite");
    tx.objectStore(STORE_META).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getRegistry() {
  if (cachedRegistry) return cachedRegistry;
  try {
    const entry = await metaGet(REGISTRY_CACHE_KEY);
    if (entry?.data && entry.savedAt && Date.now() - entry.savedAt < REGISTRY_TTL_MS) {
      cachedRegistry = entry.data;
      return cachedRegistry;
    }
  } catch {
    // IndexedDB cache unavailable; fall through to network fetch.
  }
  const res = await fetch(REGISTRY_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch model registry (HTTP ${res.status})`);
  }
  cachedRegistry = await res.json();
  metaPut({ key: REGISTRY_CACHE_KEY, data: cachedRegistry, savedAt: Date.now() }).catch(() => {});
  return cachedRegistry;
}

function pickModelEntry(registry, lang) {
  const key = `${lang}-en`;
  const candidates = registry.models?.[key];
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return null;
  }
  // Prefer compact released base-memory models, including Release Android/Desktop (ja, ko, zh).
  return (
    candidates.find((m) => m.releaseStatus === "Release" && m.architecture === "base-memory") ||
    candidates.find((m) => m.releaseStatus === "Release Android" && m.architecture === "base-memory") ||
    candidates.find((m) => m.releaseStatus === "Release") ||
    candidates.find((m) => m.releaseStatus === "Release Desktop") ||
    candidates.find((m) => m.releaseStatus === "Release Android") ||
    candidates.find((m) => m.releaseStatus === "Nightly") ||
    candidates[0]
  );
}

async function decompressGzipBuffer(compressedBuffer) {
  const ds = new DecompressionStream("gzip");
  const stream = new Response(compressedBuffer).body.pipeThrough(ds);
  return new Response(stream).arrayBuffer();
}

async function fetchAndDecompressGzip(url, allowParallel = false) {
  if (allowParallel) {
    try {
      const head = await fetch(url, { method: "HEAD" });
      const total = Number(head.headers.get("content-length") || 0);
      const acceptsRanges = (head.headers.get("accept-ranges") || "").toLowerCase() === "bytes";
      if (head.ok && acceptsRanges && total >= PARALLEL_DOWNLOAD_MIN_BYTES) {
        const chunkSize = Math.ceil(total / PARALLEL_DOWNLOAD_PARTS);
        const ranges = Array.from({ length: PARALLEL_DOWNLOAD_PARTS }, (_, i) => {
          const start = i * chunkSize;
          const end = Math.min(total - 1, start + chunkSize - 1);
          return fetch(url, { headers: { Range: `bytes=${start}-${end}` } }).then((r) => {
            if (r.status !== 206) {
              throw new Error(`Range request returned HTTP ${r.status}`);
            }
            return r.arrayBuffer();
          });
        });
        const chunks = await Promise.all(ranges);
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(new Uint8Array(chunk), offset);
          offset += chunk.byteLength;
        }
        return decompressGzipBuffer(merged);
      }
    } catch {
      // Fall back to standard single-stream fetch below.
    }
  }

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Model download failed (HTTP ${res.status})`);
  }
  const ds = new DecompressionStream("gzip");
  const decompressedStream = res.body.pipeThrough(ds);
  return new Response(decompressedStream).arrayBuffer();
}

function reportProgress(tabId, text) {
  if (!tabId) return;
  chrome.runtime.sendMessage({ type: "RPT_MODEL_PROGRESS", tabId, text }).catch(() => {});
}

async function ensureModelLoaded(lang, tabId) {
  // Start initializing the WASM worker in parallel with IndexedDB lookup / network download.
  const workerInitPromise = ensureWorker();
  if (loadedLangs.has(lang)) {
    await workerInitPromise;
    return;
  }
  if (loadingLangs.has(lang)) {
    return loadingLangs.get(lang);
  }

  const task = (async () => {
    let record = await dbGet(lang);
    if (!record) {
      reportProgress(tabId, `Preparing ${lang.toUpperCase()} language pack…`);
      const registry = await getRegistry();
      const entry = pickModelEntry(registry, lang);
      if (!entry) {
        throw new Error(`No language pack available for "${lang}".`);
      }
      const estMb = entry.files?.model?.uncompressedSize
        ? ` (${Math.round(entry.files.model.uncompressedSize / (1024 * 1024))} MB)`
        : "";
      reportProgress(tabId, `Downloading ${lang.toUpperCase()}${estMb}…`);
      const base = registry.baseUrl;
      const files = entry.files || {};
      if (!files.model?.path || !files.lexicalShortlist?.path) {
        throw new Error(`Model files missing for "${lang}" → English.`);
      }

      const hasSplitVocab = Boolean(files.srcVocab?.path && files.trgVocab?.path);
      if (!hasSplitVocab && !files.vocab?.path) {
        throw new Error(`Vocabulary files missing for "${lang}" → English.`);
      }

      const downloads = [
        fetchAndDecompressGzip(`${base}/${files.model.path}`, true),
        fetchAndDecompressGzip(`${base}/${files.lexicalShortlist.path}`, false),
      ];
      if (hasSplitVocab) {
        downloads.push(
          fetchAndDecompressGzip(`${base}/${files.srcVocab.path}`, false),
          fetchAndDecompressGzip(`${base}/${files.trgVocab.path}`, false),
        );
      } else {
        downloads.push(fetchAndDecompressGzip(`${base}/${files.vocab.path}`, false));
      }

      const buffers = await Promise.all(downloads);
      const model = buffers[0];
      const lex = buffers[1];
      const srcVocab = buffers[2];
      const trgVocab = hasSplitVocab ? buffers[3] : null;
      const sizeBytes =
        model.byteLength +
        lex.byteLength +
        srcVocab.byteLength +
        (trgVocab ? trgVocab.byteLength : 0);

      record = {
        lang,
        architecture: entry.architecture,
        model,
        lex,
        vocab: hasSplitVocab ? null : srcVocab,
        srcVocab: hasSplitVocab ? srcVocab : null,
        trgVocab: hasSplitVocab ? trgVocab : null,
        sizeBytes,
        updatedAt: Date.now(),
      };
      reportProgress(tabId, `Saving ${lang.toUpperCase()} for offline use…`);
      await dbPut(record);
    } else {
      reportProgress(tabId, `Loading ${lang.toUpperCase()}…`);
    }

    await workerInitPromise;
    const vocabs =
      record.srcVocab && record.trgVocab
        ? [record.srcVocab, record.trgVocab]
        : [record.vocab, record.vocab];
    const transferList = Array.from(new Set([record.model, record.lex, ...vocabs]));

    await callWorker(
      "loadTranslationModel",
      [
        { from: lang, to: "en" },
        {
          model: record.model,
          shortlist: record.lex,
          vocabs,
        },
      ],
      transferList,
    );
    loadedLangs.add(lang);
  })();

  loadingLangs.set(lang, task);
  try {
    await task;
  } finally {
    loadingLangs.delete(lang);
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== "offscreen") {
    return false;
  }

  (async () => {
    switch (message.type) {
      case "OFFSCREEN_ENSURE_MODEL": {
        await ensureModelLoaded(message.from, message.tabId);
        sendResponse({ ok: true, from: message.from });
        return;
      }

      case "OFFSCREEN_TRANSLATE_BATCH": {
        await ensureModelLoaded(message.from, message.tabId);
        const texts = (message.texts || []).map((text) => ({ text, html: false }));
        const results = await callWorker("translate", [
          {
            models: [{ from: message.from, to: "en" }],
            texts,
          },
        ]);
        const translations = results.map((r) => r?.target?.text ?? "");
        sendResponse({ ok: true, translations });
        return;
      }

      case "OFFSCREEN_LIST_CACHED": {
        const models = await dbList();
        sendResponse({ ok: true, models });
        return;
      }

      case "OFFSCREEN_LIST_AVAILABLE": {
        const registry = await getRegistry();
        const allowed = new Set(["Release", "Release Desktop", "Release Android"]);
        const langs = Object.keys(registry.models || {})
          .filter((k) => k.endsWith("-en") && registry.models[k].some((m) => allowed.has(m.releaseStatus)))
          .map((k) => k.slice(0, -3))
          .sort();
        sendResponse({ ok: true, langs });
        return;
      }

      case "OFFSCREEN_CLEAR_CACHE": {
        if (worker && loadedLangs.size > 0) {
          if (message.lang && loadedLangs.has(message.lang)) {
            await callWorker("freeTranslationModel", [{ from: message.lang, to: "en" }]);
            loadedLangs.delete(message.lang);
          } else if (!message.lang) {
            for (const lang of Array.from(loadedLangs)) {
              await callWorker("freeTranslationModel", [{ from: lang, to: "en" }]);
            }
            loadedLangs.clear();
          }
        }
        await dbDelete(message.lang || null);
        sendResponse({ ok: true });
        return;
      }

      default:
        sendResponse({ ok: false, error: `Unknown offscreen message: ${message.type}` });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err?.message || String(err) });
  });

  return true;
});
