(() => {
  if (globalThis.__RPT_AUTO_DETECT_RAN__) return;
  globalThis.__RPT_AUTO_DETECT_RAN__ = true;

  const NON_LATIN_RE =
    /[\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u0900-\u097F\u0980-\u09FF\u0A80-\u0AFF\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F\u0E00-\u0E7F\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/g;

  const EN_STOPS = new Set([
    "the", "and", "that", "with", "for", "this", "from", "have", "not", "are", "you", "was",
  ]);
  const OTHER_STOPS = {
    es: ["el", "la", "los", "las", "que", "para", "por", "una", "con", "del"],
    fr: ["le", "la", "les", "des", "une", "pour", "dans", "que", "est", "avec"],
    de: ["der", "die", "das", "und", "ist", "ein", "eine", "nicht", "mit", "für"],
    pt: ["o", "os", "uma", "para", "com", "que", "não", "por", "mais", "dos"],
    it: ["il", "la", "gli", "che", "per", "una", "con", "non", "del", "della"],
    nl: ["de", "het", "een", "van", "dat", "met", "voor", "niet", "zijn", "op"],
    pl: ["się", "nie", "jest", "oraz", "dla", "jak", "tylko", "przez", "jako", "czy"],
    tr: ["ve", "bir", "bu", "için", "ile", "olarak", "daha", "çok", "gibi", "var"],
    vi: ["của", "và", "là", "các", "trong", "cho", "với", "một", "được", "không"],
    id: ["dan", "yang", "di", "untuk", "dengan", "dari", "ini", "itu", "pada", "tidak"],
    sv: ["och", "att", "det", "som", "för", "med", "inte", "till", "har", "den"],
  };

  function looksNonEnglish() {
    const htmlLang = (document.documentElement?.getAttribute("lang") || "").trim().toLowerCase();
    const primary = htmlLang.split("-")[0];
    if (primary && primary !== "en" && primary !== "und" && primary !== "zxx") {
      return true;
    }

    const bodyText = document.body?.innerText || "";
    if (bodyText.length < 40) return false;
    const sample = bodyText.slice(0, 2000);

    const nonLatinMatches = sample.match(NON_LATIN_RE);
    if (nonLatinMatches && nonLatinMatches.length >= 8) {
      return true;
    }

    // Quick stopword check only when <html lang> is missing or looks suspicious.
    const words = sample.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean).slice(0, 300);
    if (words.length < 15) return false;

    let enScore = 0;
    for (const w of words) {
      if (EN_STOPS.has(w)) enScore++;
    }

    let bestOther = 0;
    for (const stops of Object.values(OTHER_STOPS)) {
      let score = 0;
      for (const w of words) {
        if (stops.includes(w)) score++;
      }
      if (score > bestOther) bestOther = score;
    }

    return bestOther >= 4 && bestOther > enScore * 1.5;
  }

  async function run() {
    if (!document.body) return;
    const host = location.hostname;
    const { autoTranslate = true, skipHosts = [] } =
      await chrome.storage.local.get(["autoTranslate", "skipHosts"]);

    if (!autoTranslate) return;
    if (host && Array.isArray(skipHosts) && skipHosts.includes(host)) return;
    if (!looksNonEnglish()) return;

    try {
      const res = await chrome.runtime.sendMessage({
        type: "RPT_AUTO_TRANSLATE",
      });
      if (res && !res.ok && !res.skipped && !res.cancelled) {
        console.warn("[LangLeaf] Auto-translate error:", res.error);
      }
    } catch (err) {
      console.warn("[LangLeaf] Auto-translate message failed:", err);
    }
  }

  // Slight settle delay lets SPAs/frameworks paint initial headings.
  setTimeout(run, 350);
})();
