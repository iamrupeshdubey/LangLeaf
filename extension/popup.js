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
  ur: "Urdu", vi: "Vietnamese", zh: "Chinese (Simplified)", zh_hant: "Chinese (Traditional)",
};

const langSelect = document.getElementById("langSelect");
const autoToggle = document.getElementById("autoToggle");
const skipSiteToggle = document.getElementById("skipSiteToggle");
const skipSiteLabel = document.getElementById("skipSiteLabel");
const translateBtn = document.getElementById("translateBtn");
const restoreBtn = document.getElementById("restoreBtn");
const statusEl = document.getElementById("status");
const statusDot = document.getElementById("statusDot");
const cacheList = document.getElementById("cacheList");
const clearBtn = document.getElementById("clearBtn");

let activeHost = "";

function labelFor(code) {
  return LANG_NAMES[code] || code;
}

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("error", isError);
}

function populateLanguages() {
  const entries = Object.entries(LANG_NAMES).sort((a, b) => a[1].localeCompare(b[1]));
  for (const [code, name] of entries) {
    const opt = document.createElement("option");
    opt.value = code;
    opt.textContent = name;
    langSelect.appendChild(opt);
  }
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function refreshCacheList() {
  const res = await chrome.runtime.sendMessage({ type: "RPT_LIST_CACHED_MODELS" });
  cacheList.replaceChildren();
  const models = res?.models || [];
  clearBtn.hidden = models.length === 0;
  if (models.length === 0) {
    const empty = document.createElement("span");
    empty.className = "empty";
    empty.textContent = "Downloaded automatically on first use.";
    cacheList.appendChild(empty);
    return;
  }
  for (const m of models) {
    const mb = (m.sizeBytes / (1024 * 1024)).toFixed(0);
    const chip = document.createElement("span");
    chip.className = "chip";

    const nameSpan = document.createElement("span");
    nameSpan.textContent = labelFor(m.lang);

    const sizeSpan = document.createElement("span");
    sizeSpan.className = "chip-size";
    sizeSpan.textContent = `${mb} MB`;

    const removeBtn = document.createElement("button");
    removeBtn.className = "chip-remove";
    removeBtn.type = "button";
    removeBtn.title = `Remove ${labelFor(m.lang)}`;
    removeBtn.setAttribute("aria-label", `Remove ${labelFor(m.lang)}`);
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", async () => {
      await chrome.runtime.sendMessage({
        type: "RPT_CLEAR_CACHE",
        lang: m.lang,
      });
      setStatus(`Removed ${labelFor(m.lang)}.`);
      await refreshCacheList();
    });

    chip.append(nameSpan, sizeSpan, removeBtn);
    cacheList.appendChild(chip);
  }
}

populateLanguages();

chrome.storage.local
  .get(["preferredLang", "autoTranslate", "skipHosts"])
  .then(async ({ preferredLang = "", autoTranslate = true, skipHosts = [] }) => {
    langSelect.value = preferredLang;
    autoToggle.checked = Boolean(autoTranslate);
    statusDot.classList.toggle("active", Boolean(autoTranslate));

    const tab = await getActiveTab();
    try {
      const url = tab?.url ? new URL(tab.url) : null;
      if (url && (url.protocol === "http:" || url.protocol === "https:")) {
        activeHost = url.hostname.replace(/^www\./, "");
        const fullHost = url.hostname;
        skipSiteLabel.textContent = `Skip ${activeHost}`;
        skipSiteToggle.checked = Array.isArray(skipHosts) && skipHosts.includes(fullHost);
        activeHost = fullHost;
      } else {
        skipSiteToggle.disabled = true;
        skipSiteLabel.classList.add("disabled");
        skipSiteLabel.textContent = "Skip this site";
      }
    } catch {
      skipSiteToggle.disabled = true;
      skipSiteLabel.classList.add("disabled");
    }
  });

langSelect.addEventListener("change", () => {
  chrome.storage.local.set({ preferredLang: langSelect.value });
});

autoToggle.addEventListener("change", () => {
  chrome.storage.local.set({ autoTranslate: autoToggle.checked });
  statusDot.classList.toggle("active", autoToggle.checked);
  setStatus(autoToggle.checked ? "Auto-translate is on." : "Auto-translate is off.");
});

skipSiteToggle.addEventListener("change", async () => {
  if (!activeHost) return;
  const { skipHosts = [] } = await chrome.storage.local.get("skipHosts");
  const next = new Set(Array.isArray(skipHosts) ? skipHosts : []);
  if (skipSiteToggle.checked) {
    next.add(activeHost);
    setStatus(`Skipped ${activeHost.replace(/^www\./, "")}.`);
  } else {
    next.delete(activeHost);
    setStatus(`Enabled on ${activeHost.replace(/^www\./, "")}.`);
  }
  await chrome.storage.local.set({ skipHosts: Array.from(next) });
});

translateBtn.addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  setStatus("Translating page…");
  const res = await chrome.runtime.sendMessage({
    type: "RPT_POPUP_TRANSLATE",
    tabId: tab.id,
    forcedLang: langSelect.value,
  });
  if (res?.ok) {
    setStatus(res.count ? `Translated ${res.count} blocks.` : "Done.");
  } else if (res?.cancelled) {
    setStatus("Cancelled.");
  } else {
    setStatus(res?.error || "Could not translate this page.", true);
  }
  await refreshCacheList();
});

restoreBtn.addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  await chrome.runtime.sendMessage({ type: "RPT_POPUP_RESTORE", tabId: tab.id });
  setStatus("Showing original page.");
});

clearBtn.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "RPT_CLEAR_CACHE" });
  setStatus("Cleared saved languages.");
  await refreshCacheList();
});

refreshCacheList();
