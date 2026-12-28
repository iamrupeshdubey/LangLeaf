//! Language normalization and zero-dependency script/stopword detection.

pub fn normalize_lang_code(raw: &str) -> String {
    let cleaned = raw.trim().to_ascii_lowercase().replace('_', "-");
    if cleaned.is_empty() {
        return String::new();
    }

    // Handle specific Mozilla model keys before falling back to primary subtag.
    if cleaned == "zh-hant"
        || cleaned == "zh-tw"
        || cleaned == "zh-hk"
        || cleaned == "zh-mo"
        || cleaned.starts_with("zh-hant-")
    {
        return "zh_hant".to_string();
    }
    if cleaned == "zh" || cleaned == "zh-hans" || cleaned.starts_with("zh-hans-") || cleaned == "zh-cn" || cleaned == "zh-sg" {
        return "zh".to_string();
    }
    if cleaned == "sr" || cleaned == "hr" || cleaned == "bs" || cleaned.starts_with("sr-")
        || cleaned.starts_with("hr-")
        || cleaned.starts_with("bs-")
        || cleaned == "hbs"
    {
        return "hbs".to_string();
    }
    if cleaned == "nn" || cleaned.starts_with("nn-") {
        return "nb".to_string();
    }

    let primary = cleaned.split('-').next().unwrap_or("");
    match primary {
        "in" => "id".to_string(),
        "iw" => "he".to_string(),
        "fil" => "tl".to_string(),
        "no" => "nb".to_string(),
        other => other.to_string(),
    }
}

/// Detect the most likely source language code for a sample of page text.
/// Returns an empty string when the page already looks English or is ambiguous.
pub fn detect_language(sample: &str, html_lang: &str) -> String {
    // 1. Trust explicit non-English <html lang> when present.
    let declared = normalize_lang_code(html_lang);
    if !declared.is_empty() && declared != "en" && declared != "und" {
        return declared;
    }

    // 2. Unicode script counting for non-Latin languages.
    let mut devanagari = 0u32;
    let mut bengali = 0u32;
    let mut gujarati = 0u32;
    let mut tamil = 0u32;
    let mut telugu = 0u32;
    let mut kannada = 0u32;
    let mut malayalam = 0u32;
    let mut arabic = 0u32;
    let mut hebrew = 0u32;
    let mut greek = 0u32;
    let mut cyrillic = 0u32;
    let mut thai = 0u32;
    let mut kana = 0u32;
    let mut hangul = 0u32;
    let mut han = 0u32;
    let mut latin = 0u32;

    for ch in sample.chars().take(4000) {
        let code = ch as u32;
        match code {
            0x0900..=0x097F => devanagari += 1,
            0x0980..=0x09FF => bengali += 1,
            0x0A80..=0x0AFF => gujarati += 1,
            0x0B80..=0x0BFF => tamil += 1,
            0x0C00..=0x0C7F => telugu += 1,
            0x0C80..=0x0CFF => kannada += 1,
            0x0D00..=0x0D7F => malayalam += 1,
            0x0600..=0x06FF | 0x0750..=0x077F => arabic += 1,
            0x0590..=0x05FF => hebrew += 1,
            0x0370..=0x03FF => greek += 1,
            0x0400..=0x04FF => cyrillic += 1,
            0x0E00..=0x0E7F => thai += 1,
            0x3040..=0x30FF => kana += 1,
            0xAC00..=0xD7AF | 0x1100..=0x11FF | 0x3130..=0x318F => hangul += 1,
            0x4E00..=0x9FFF | 0x3400..=0x4DBF => han += 1,
            0x0041..=0x007A | 0x00C0..=0x024F => latin += 1,
            _ => {}
        }
    }

    // Japanese mixes Kanji (Han) with Hiragana/Katakana.
    if kana >= 8 && (kana + han) * 3 >= latin {
        return "ja".to_string();
    }
    if hangul >= 10 && hangul * 3 >= latin {
        return "ko".to_string();
    }

    let script_hits = [
        ("hi", devanagari),
        ("bn", bengali),
        ("gu", gujarati),
        ("ta", tamil),
        ("te", telugu),
        ("kn", kannada),
        ("ml", malayalam),
        ("ar", arabic),
        ("he", hebrew),
        ("el", greek),
        ("ru", cyrillic),
        ("th", thai),
        ("zh", han),
    ];

    if let Some((lang, count)) = script_hits.into_iter().max_by_key(|(_, c)| *c) {
        if count >= 12 && count * 3 >= latin {
            return match lang {
                "ru" => refine_cyrillic(sample),
                "ar" => refine_arabic_script(sample),
                "hi" => refine_devanagari(sample),
                other => other.to_string(),
            };
        }
    }

    // 3. Lightweight stopword scoring for major Latin-script languages.
    if latin >= 20 {
        let lower = sample.to_lowercase();
        let words: Vec<&str> = lower
            .split(|c: char| !c.is_alphabetic() && c != '\'')
            .filter(|w| !w.is_empty())
            .take(500)
            .collect();

        if !words.is_empty() {
            let candidates: [(&str, &[&str]); 12] = [
                ("en", &["the", "and", "that", "with", "for", "this", "from", "have", "not", "are"]),
                ("es", &["el", "la", "los", "las", "que", "para", "por", "una", "con", "del"]),
                ("fr", &["le", "la", "les", "des", "une", "pour", "dans", "que", "est", "avec"]),
                ("de", &["der", "die", "das", "und", "ist", "ein", "eine", "nicht", "mit", "für"]),
                ("pt", &["o", "os", "uma", "para", "com", "que", "não", "por", "mais", "dos"]),
                ("it", &["il", "la", "gli", "che", "per", "una", "con", "non", "del", "della"]),
                ("nl", &["de", "het", "een", "van", "dat", "met", "voor", "niet", "zijn", "op"]),
                ("pl", &["się", "nie", "jest", "oraz", "dla", "jak", "tylko", "przez", "jako", "czy"]),
                ("tr", &["ve", "bir", "bu", "için", "ile", "olarak", "daha", "çok", "gibi", "var"]),
                ("vi", &["của", "và", "là", "các", "trong", "cho", "với", "một", "được", "không"]),
                ("id", &["dan", "yang", "di", "untuk", "dengan", "dari", "ini", "itu", "pada", "tidak"]),
                ("sv", &["och", "att", "det", "som", "för", "med", "inte", "till", "har", "den"]),
            ];

            let mut best_lang = "en";
            let mut best_score = 0usize;
            for (code, stops) in candidates {
                let score = words.iter().filter(|w| stops.contains(w)).count();
                if score > best_score {
                    best_score = score;
                    best_lang = code;
                }
            }
            if best_lang != "en" && best_score >= 3 {
                return best_lang.to_string();
            }
        }
    }

    declared
}

fn refine_cyrillic(sample: &str) -> String {
    let uk_chars = sample.chars().filter(|c| matches!(c, 'і' | 'ї' | 'є' | 'ґ' | 'І' | 'Ї' | 'Є' | 'Ґ')).count();
    let be_chars = sample.chars().filter(|c| matches!(c, 'ў' | 'Ў')).count();
    if be_chars >= 2 {
        "be".to_string()
    } else if uk_chars >= 2 {
        "uk".to_string()
    } else {
        "ru".to_string()
    }
}

fn refine_arabic_script(sample: &str) -> String {
    let ur_chars = sample.chars().filter(|c| matches!(c, 'ٹ' | 'ڈ' | 'ڑ' | 'ں' | 'ے' | 'ہ')).count();
    let fa_chars = sample.chars().filter(|c| matches!(c, 'پ' | 'چ' | 'ژ' | 'گ')).count();
    if ur_chars >= 2 {
        "ur".to_string()
    } else if fa_chars >= 2 {
        "fa".to_string()
    } else {
        "ar".to_string()
    }
}

fn refine_devanagari(sample: &str) -> String {
    let mr_markers = sample.chars().filter(|c| *c == 'ळ').count();
    if mr_markers >= 2 {
        "mr".to_string()
    } else {
        "hi".to_string()
    }
}
