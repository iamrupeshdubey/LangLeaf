const MENU_TRANSLATE = "rpt-translate-to-en";
const MENU_RESTORE = "rpt-restore-original";
const OFFSCREEN_URL = "offscreen.html";

let creatingOffscreen = null;

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_TRANSLATE,
      title: "Translate page to English",
      contexts: ["page", "selection", "frame"],
    });
    chrome.contextMenus.create({
      id: MENU_RESTORE,
      title: "Show original page",
      contexts: ["page", "selection", "frame"],
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenus();
});

async function ensureOffscreenDocument() {
  if (chrome.offscreen?.hasDocument && (await chrome.offscreen.hasDocument())) {
    return;
  }
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  if (contexts.length > 0) {
    return;
  }
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ["WORKERS"],
    justification: "Run offline translation worker and local language cache off the main thread.",
  });
  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function sendToOffscreen(payload) {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage({ ...payload, target: "offscreen" });
}

async function ensureContentScript(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: "RPT_PING" });
    if (res?.ok) return;
  } catch {
    // Content script not yet injected on this tab.
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content-loader.js"],
  });
}

async function startTabTranslation(tabId, forcedLang = "", options = {}) {
  const silentIfEnglish = Boolean(options.silentIfEnglish);
  if (!tabId) return { ok: false, error: "No active tab" };
  try {
    if (!silentIfEnglish) {
      await chrome.action.setBadgeText({ tabId, text: "..." });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#10b981" });
    }
    await ensureContentScript(tabId);
    const res = await chrome.tabs.sendMessage(tabId, {
      type: "RPT_START_TRANSLATE",
      forcedLang,
      silentIfEnglish,
    });
    return res ?? { ok: true };
  } catch (err) {
    console.warn("[LangLeaf] startTabTranslation failed:", err);
    if (!silentIfEnglish) {
      await chrome.action.setBadgeText({ tabId, text: "!" });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#dc2626" });
    }
    return { ok: false, error: err?.message || String(err) };
  }
}

async function restoreTabOriginal(tabId) {
  if (!tabId) return { ok: false, error: "No active tab" };
  try {
    await ensureContentScript(tabId);
    const res = await chrome.tabs.sendMessage(tabId, { type: "RPT_RESTORE" });
    await chrome.action.setBadgeText({ tabId, text: "" });
    return res ?? { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === MENU_TRANSLATE) {
    const { preferredLang = "" } = await chrome.storage.local.get("preferredLang");
    await startTabTranslation(tab.id, preferredLang);
  } else if (info.menuItemId === MENU_RESTORE) {
    await restoreTabOriginal(tab.id);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.target === "offscreen") {
    return false;
  }

  (async () => {
    const tabId = message.tabId ?? sender.tab?.id;

    switch (message.type) {
      case "RPT_TRANSLATE_BATCH": {
        const result = await sendToOffscreen({
          type: "OFFSCREEN_TRANSLATE_BATCH",
          from: message.from,
          texts: message.texts,
          tabId,
        });
        sendResponse(result);
        return;
      }

      case "RPT_ENSURE_MODEL": {
        const result = await sendToOffscreen({
          type: "OFFSCREEN_ENSURE_MODEL",
          from: message.from,
          tabId,
        });
        sendResponse(result);
        return;
      }

      case "RPT_MODEL_PROGRESS": {
        if (tabId) {
          try {
            await chrome.tabs.sendMessage(tabId, {
              type: "RPT_PROGRESS",
              text: message.text,
            });
          } catch {
            // Tab may have navigated away.
          }
        }
        sendResponse({ ok: true });
        return;
      }

      case "RPT_BADGE": {
        if (tabId) {
          await chrome.action.setBadgeText({ tabId, text: message.text || "" });
          if (message.color) {
            await chrome.action.setBadgeBackgroundColor({ tabId, color: message.color });
          }
        }
        sendResponse({ ok: true });
        return;
      }

      case "RPT_AUTO_TRANSLATE": {
        if (!tabId) {
          sendResponse({ ok: false, error: "No tabId" });
          return;
        }
        const { autoTranslate = true } = await chrome.storage.local.get("autoTranslate");
        if (!autoTranslate) {
          sendResponse({ ok: false, skipped: true });
          return;
        }
        const res = await startTabTranslation(tabId, "", {
          silentIfEnglish: true,
        });
        sendResponse(res);
        return;
      }

      case "RPT_POPUP_TRANSLATE": {
        const res = await startTabTranslation(message.tabId, message.forcedLang || "");
        sendResponse(res);
        return;
      }

      case "RPT_POPUP_RESTORE": {
        const res = await restoreTabOriginal(message.tabId);
        sendResponse(res);
        return;
      }

      case "RPT_LIST_CACHED_MODELS": {
        const res = await sendToOffscreen({ type: "OFFSCREEN_LIST_CACHED" });
        sendResponse(res);
        return;
      }

      case "RPT_LIST_AVAILABLE_MODELS": {
        const res = await sendToOffscreen({ type: "OFFSCREEN_LIST_AVAILABLE" });
        sendResponse(res);
        return;
      }

      case "RPT_CLEAR_CACHE": {
        const res = await sendToOffscreen({
          type: "OFFSCREEN_CLEAR_CACHE",
          lang: message.lang || null,
        });
        sendResponse(res);
        return;
      }

      default:
        sendResponse({ ok: false, error: `Unknown message: ${message.type}` });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err?.message || String(err) });
  });

  return true;
});
