(() => {
  if (globalThis.__RPT_CONTENT_LOADED__) return;
  globalThis.__RPT_CONTENT_LOADED__ = true;

  let wasmPromise = null;
  let activeRunId = 0;
  let isTranslating = false;
  let activeLang = "";
  let observer = null;
  let rescanTimer = null;
  let rescanRunning = false;
  let rescanQueued = false;
  let clickBound = false;

  const LANG_NAMES = {
    af: "Afrikaans", ar: "Arabic", be: "Belarusian", bg: "Bulgarian", bn: "Bengali",
    ca: "Catalan", cs: "Czech", da: "Danish", de: "German", el: "Greek",
    es: "Spanish", et: "Estonian", eu: "Basque", fa: "Persian", fi: "Finnish",
    fr: "French", gl: "Galician", gu: "Gujarati", hbs: "Serbo-Croatian", he: "Hebrew",
    hi: "Hindi", hu: "Hungarian", id: "Indonesian", is: "Icelandic", it: "Italian",
    ja: "Japanese", kn: "Kannada", ko: "Korean", lt: "Lithuanian", lv: "Latvian",
    ml: "Malayalam", mr: "Marathi", ms: "Malay", nb: "Norwegian", nl: "Dutch",
    pl: "Polish", pt: "Portuguese", ro: "Romanian", ru: "Russian", sk: "Slovak",
    sl: "Slovenian", sq: "Albanian", sv: "Swedish", ta: "Tamil", te: "Telugu",
    th: "Thai", tl: "Filipino", tr: "Turkish", ug: "Uyghur", uk: "Ukrainian",
    ur: "Urdu", vi: "Vietnamese", zh: "Chinese", zh_hant: "Chinese (Trad.)",
  };

  function labelFor(code) {
    return LANG_NAMES[code] || code.toUpperCase();
  }

  async function getWasm() {
    if (!wasmPromise) {
      wasmPromise = (async () => {
        const modUrl = chrome.runtime.getURL("pkg/langleaf.js");
        const mod = await import(modUrl);
        await mod.default({
          module_or_path: chrome.runtime.getURL("pkg/langleaf_bg.wasm"),
        });
        return mod;
      })();
    }
    return wasmPromise;
  }

  function ensureToast() {
    let host = document.getElementById("rpt-toast-root");
    if (host && host.shadowRoot) {
      return host.shadowRoot;
    }
    host = document.createElement("div");
    host.id = "rpt-toast-root";
    host.setAttribute("translate", "no");
    host.className = "notranslate";
    host.style.cssText =
      "all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Inter','Segoe UI',sans-serif;";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        .pill {
          display: flex;
          align-items: center;
          gap: 9px;
          padding: 7px 8px 7px 11px;
          border-radius: 999px;
          background: rgba(15, 22, 21, 0.9);
          color: #eef4f2;
          font-size: 12.5px;
          font-weight: 500;
          line-height: 1.2;
          box-shadow: 0 10px 30px rgba(0, 0, 0, 0.28), 0 1px 0 rgba(255, 255, 255, 0.08) inset;
          border: 1px solid rgba(255, 255, 255, 0.1);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
          max-width: 340px;
          transition: border-color 0.2s ease;
        }
        .leaf {
          width: 15px;
          height: 15px;
          flex-shrink: 0;
          fill: #10b981;
        }
        .pill.err .leaf {
          fill: #f87171;
        }
        .msg {
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          letter-spacing: -0.01em;
        }
        button {
          all: unset;
          cursor: pointer;
          font-size: 11.5px;
          font-weight: 600;
          padding: 4px 10px;
          border-radius: 999px;
          background: rgba(16, 185, 129, 0.18);
          color: #34d399;
          transition: background 0.15s ease, color 0.15s ease;
          flex-shrink: 0;
        }
        button:hover {
          background: rgba(16, 185, 129, 0.3);
          color: #ecfdf5;
        }
        button.close {
          padding: 3px 6px;
          background: transparent;
          color: #839590;
          font-size: 15px;
          line-height: 1;
        }
        button.close:hover {
          color: #eef4f2;
          background: rgba(255, 255, 255, 0.1);
        }
        .pill.err {
          border-color: rgba(248, 113, 113, 0.45);
        }
      </style>
      <div class="pill" id="pill">
        <svg class="leaf" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M19.5 4.5C12.8 4.2 7.2 6.8 5.4 11.9c-.6 1.8-.6 3.7-.1 5.3l4.1-4.1a1 1 0 1 1 1.4 1.4l-4.2 4.2c1.6.5 3.6.5 5.4-.1 5.2-1.8 7.8-7.4 7.5-14.1Z" />
        </svg>
        <span class="msg" id="msg">Translating…</span>
        <button id="restore" hidden>Original</button>
        <button class="close" id="close" aria-label="Close">×</button>
      </div>
    `;
    shadow.getElementById("restore").addEventListener("click", () => {
      restorePage();
    });
    shadow.getElementById("close").addEventListener("click", () => {
      activeRunId++;
      isTranslating = false;
      stopDynamicWatcher();
      host.remove();
    });
    (document.documentElement || document.body).appendChild(host);
    return shadow;
  }

  function showToast(text, { showRestore = false, isError = false } = {}) {
    const shadow = ensureToast();
    const pill = shadow.getElementById("pill");
    const msg = shadow.getElementById("msg");
    const restoreBtn = shadow.getElementById("restore");
    msg.textContent = text;
    msg.title = text;
    restoreBtn.hidden = !showRestore;
    pill.classList.toggle("err", isError);
    if (isError) {
      console.error("[LangLeaf]", text);
    }
  }

  function hideToast() {
    document.getElementById("rpt-toast-root")?.remove();
  }

  function stopDynamicWatcher() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (rescanTimer) {
      clearTimeout(rescanTimer);
      rescanTimer = null;
    }
    activeLang = "";
    rescanQueued = false;
  }

  function scheduleDynamicRescan(delayMs = 350) {
    if (!activeLang) return;
    if (rescanTimer) clearTimeout(rescanTimer);
    rescanTimer = setTimeout(() => {
      rescanTimer = null;
      runIncrementalScan();
    }, delayMs);
  }

  async function translateBatchesWithDedup(wasm, lang, batches, runId, onProgress) {
    const uniqueCache = new Map();
    const inflight = new Map();
    let done = 0;

    // Kick off up to 2 IPC requests in flight so the worker never idles waiting on DOM/IPC hops.
    const dispatchBatch = (batch) => {
      const uncachedTexts = [];
      for (const item of batch.items) {
        if (!uniqueCache.has(item.text) && !inflight.has(item.text)) {
          const p = { done: false };
          inflight.set(item.text, p);
          uncachedTexts.push(item.text);
        }
      }
      if (uncachedTexts.length === 0) {
        return Promise.resolve({ ok: true, uncachedTexts: [], translations: [] });
      }
      const reqPromise = chrome.runtime
        .sendMessage({
          type: "RPT_TRANSLATE_BATCH",
          from: lang,
          texts: uncachedTexts,
        })
        .then((res) => {
          if (!res?.ok) {
            throw new Error(res?.error || "Translation failed");
          }
          const outputs = res.translations || [];
          for (let i = 0; i < uncachedTexts.length; i++) {
            const val = typeof outputs[i] === "string" ? outputs[i] : "";
            uniqueCache.set(uncachedTexts[i], val);
            inflight.delete(uncachedTexts[i]);
          }
          return res;
        })
        .catch((err) => {
          for (const t of uncachedTexts) inflight.delete(t);
          throw err;
        });
      for (const t of uncachedTexts) inflight.set(t, reqPromise);
      return reqPromise;
    };

    const windowSize = 2;
    const queue = [];
    for (let i = 0; i < Math.min(windowSize, batches.length); i++) {
      queue.push({ batch: batches[i], promise: dispatchBatch(batches[i]) });
    }
    let nextIdx = queue.length;

    while (queue.length > 0) {
      if (runId !== activeRunId) {
        for (const q of queue) q.promise.catch(() => {});
        return { cancelled: true, done };
      }
      const current = queue.shift();
      try {
        await current.promise;
      } catch (err) {
        for (const q of queue) q.promise.catch(() => {});
        throw err;
      }
      if (runId !== activeRunId) {
        for (const q of queue) q.promise.catch(() => {});
        return { cancelled: true, done };
      }

      if (nextIdx < batches.length) {
        const upcoming = batches[nextIdx++];
        queue.push({ batch: upcoming, promise: dispatchBatch(upcoming) });
      }

      // Wait for any duplicate text that was already dispatched in the previous overlapping batch.
      const pendingDupes = [];
      for (const item of current.batch.items) {
        const p = inflight.get(item.text);
        if (p && typeof p.then === "function") {
          pendingDupes.push(p);
        }
      }
      if (pendingDupes.length > 0) {
        await Promise.all(pendingDupes);
        if (runId !== activeRunId) return { cancelled: true, done };
      }

      const ids = new Uint32Array(current.batch.items.length);
      const mapped = new Array(current.batch.items.length);
      for (let i = 0; i < current.batch.items.length; i++) {
        ids[i] = current.batch.items[i].id;
        mapped[i] = uniqueCache.get(current.batch.items[i].text) || "";
      }
      wasm.apply_translations(ids, mapped);
      done += current.batch.items.length;
      if (onProgress) onProgress(done);
    }

    return { cancelled: false, done };
  }

  async function runIncrementalScan() {
    if (!activeLang) return;
    if (rescanRunning || isTranslating) {
      rescanQueued = true;
      return;
    }
    const lang = activeLang;
    const runId = activeRunId;
    rescanRunning = true;
    try {
      const wasm = await getWasm();
      if (runId !== activeRunId || !activeLang) return;
      const batches = wasm.collect_new_batches(400, 4);
      if (!batches || batches.length === 0) return;

      await translateBatchesWithDedup(wasm, lang, batches, runId, null);
    } catch {
      // Ignore transient DOM mutation scan errors.
    } finally {
      rescanRunning = false;
      if (rescanQueued && activeLang) {
        rescanQueued = false;
        scheduleDynamicRescan(300);
      }
    }
  }

  function startDynamicWatcher(lang) {
    stopDynamicWatcher();
    activeLang = lang;
    if (!document.body) return;

    observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.target?.id === "rpt-toast-root" || m.target?.closest?.("#rpt-toast-root")) {
          continue;
        }
        if (m.addedNodes && m.addedNodes.length > 0) {
          scheduleDynamicRescan(350);
          return;
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    if (!clickBound) {
      clickBound = true;
      // Catch newly revealed text after tab switches or carousel clicks.
      document.addEventListener("click", () => {
        if (activeLang) scheduleDynamicRescan(280);
      }, { passive: true });
    }
  }

  async function restorePage() {
    activeRunId++;
    isTranslating = false;
    stopDynamicWatcher();
    try {
      const wasm = await getWasm();
      const restored = wasm.restore_original();
      hideToast();
      chrome.runtime.sendMessage({ type: "RPT_BADGE", text: "" });
      return { ok: true, restored };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  }

  async function translatePage(forcedLang = "", { silentIfEnglish = false } = {}) {
    const runId = ++activeRunId;
    isTranslating = true;
    stopDynamicWatcher();

    try {
      if (!silentIfEnglish) {
        showToast("Preparing translation…");
      }
      const wasm = await getWasm();
      if (runId !== activeRunId) return { ok: false, cancelled: true };

      const htmlLang = document.documentElement?.getAttribute("lang") || "";
      const sample = wasm.get_sample_text(3500);
      const detected = forcedLang
        ? wasm.normalize_lang_code(forcedLang)
        : wasm.detect_language(sample, htmlLang);

      if (!detected || detected === "en") {
        if (silentIfEnglish) {
          return { ok: false, skipped: true };
        }
        const msg =
          detected === "en"
            ? "Already in English."
            : "Couldn't detect language — pick one in LangLeaf.";
        showToast(msg, { isError: true });
        chrome.runtime.sendMessage({ type: "RPT_BADGE", text: "" });
        return { ok: false, error: msg };
      }

      const langLabel = labelFor(detected);
      showToast(`Loading ${langLabel}…`);

      // Single Rust->JS call extracts, filters, sorts by (priority, length), and packs batches.
      // OFFSCREEN_TRANSLATE_BATCH already ensures the model is loaded (saves an extra IPC hop).
      const batches = wasm.collect_batches(400, 4);
      if (runId !== activeRunId) return { ok: false, cancelled: true };
      if (!batches || batches.length === 0) {
        showToast("Nothing to translate.", { isError: false });
        chrome.runtime.sendMessage({ type: "RPT_BADGE", text: "" });
        return { ok: true, count: 0 };
      }

      const total = batches.reduce((sum, b) => sum + b.items.length, 0);
      let lastToastAt = 0;
      const result = await translateBatchesWithDedup(
        wasm,
        detected,
        batches,
        runId,
        (doneCount) => {
          const now = performance.now();
          if (doneCount < total && now - lastToastAt < 120) return;
          lastToastAt = now;
          const pct = Math.round((doneCount / total) * 100);
          showToast(`Translating ${langLabel} · ${pct}%`, { showRestore: doneCount > 0 });
        },
      );
      if (result.cancelled) return { ok: false, cancelled: true };
      const done = result.done;

      showToast(`${langLabel} → English`, { showRestore: true });
      chrome.runtime.sendMessage({ type: "RPT_BADGE", text: "EN", color: "#10b981" });
      startDynamicWatcher(detected);
      // Run one follow-up sweep shortly after to catch feeds that finished hydrating mid-pass.
      scheduleDynamicRescan(450);
      return { ok: true, from: detected, count: done };
    } catch (err) {
      if (runId !== activeRunId) return { ok: false, cancelled: true };
      const msg = err?.message || String(err);
      showToast(msg, { showRestore: true, isError: true });
      chrome.runtime.sendMessage({ type: "RPT_BADGE", text: "!", color: "#dc2626" });
      return { ok: false, error: msg };
    } finally {
      if (runId === activeRunId) {
        isTranslating = false;
      }
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message) return false;
    switch (message.type) {
      case "RPT_PING":
        sendResponse({ ok: true, isTranslating });
        return false;
      case "RPT_START_TRANSLATE":
        translatePage(message.forcedLang || "", {
          silentIfEnglish: Boolean(message.silentIfEnglish),
        }).then(sendResponse);
        return true;
      case "RPT_RESTORE":
        restorePage().then(sendResponse);
        return true;
      case "RPT_PROGRESS":
        if (message.text) {
          showToast(message.text);
        }
        sendResponse({ ok: true });
        return false;
      default:
        return false;
    }
  });
})();
