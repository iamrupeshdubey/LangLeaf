mod lang;

use std::cell::RefCell;
use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{window, Element, HtmlElement, Node, Text};

struct StoredNode {
    node: Text,
    original: String,
    leading: String,
    trailing: String,
}

#[wasm_bindgen]
extern "C" {
    type WeakSet;

    #[wasm_bindgen(constructor)]
    fn new() -> WeakSet;

    #[wasm_bindgen(method, js_name = add)]
    fn add(this: &WeakSet, value: &JsValue) -> WeakSet;

    #[wasm_bindgen(method, js_name = has)]
    fn has(this: &WeakSet, value: &JsValue) -> bool;
}

thread_local! {
    static NODES: RefCell<HashMap<u32, StoredNode>> = RefCell::new(HashMap::new());
    static TRACKED_SET: RefCell<WeakSet> = RefCell::new(WeakSet::new());
    static NEXT_ID: RefCell<u32> = const { RefCell::new(1) };
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Segment {
    pub id: u32,
    pub text: String,
    /// 0 = inside current viewport (translate first), 1 = offscreen
    pub priority: u8,
}

#[derive(Serialize, Deserialize)]
pub struct Batch {
    pub priority: u8,
    pub items: Vec<Segment>,
}

const SKIP_TAGS: &[&str] = &[
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "CODE",
    "PRE",
    "KBD",
    "SAMP",
    "VAR",
    "TEXTAREA",
    "INPUT",
    "SELECT",
    "OPTION",
    "SVG",
    "MATH",
    "CANVAS",
    "AUDIO",
    "VIDEO",
    "IFRAME",
];

fn should_skip_element(el: &Element) -> bool {
    let tag = el.tag_name();
    if SKIP_TAGS.iter().any(|t| t.eq_ignore_ascii_case(&tag)) {
        return true;
    }
    if el.id() == "rpt-toast-root" {
        return true;
    }
    if let Some(attr) = el.get_attribute("translate") {
        if attr.eq_ignore_ascii_case("no") {
            return true;
        }
    }
    if let Some(attr) = el.get_attribute("contenteditable") {
        if attr.is_empty() || attr.eq_ignore_ascii_case("true") {
            return true;
        }
    }
    if let Some(class_name) = el.get_attribute("class") {
        if class_name.split_whitespace().any(|c| c == "notranslate") {
            return true;
        }
    }
    false
}

fn has_skipped_ancestor(node: &Node) -> bool {
    let mut cur = node.parent_element();
    while let Some(el) = cur {
        if should_skip_element(&el) {
            return true;
        }
        cur = el.parent_element();
    }
    false
}

fn is_element_hidden(win: &web_sys::Window, el: &Element) -> bool {
    if let Ok(Some(style)) = win.get_computed_style(el) {
        if let Ok(display) = style.get_property_value("display") {
            if display == "none" {
                return true;
            }
        }
        if let Ok(visibility) = style.get_property_value("visibility") {
            if visibility == "hidden" || visibility == "collapse" {
                return true;
            }
        }
    }
    false
}

fn split_whitespace(raw: &str) -> (&str, &str, &str) {
    let start = raw
        .char_indices()
        .find(|(_, c)| !c.is_whitespace())
        .map(|(i, _)| i)
        .unwrap_or(raw.len());
    let end = raw
        .char_indices()
        .rev()
        .find(|(_, c)| !c.is_whitespace())
        .map(|(i, c)| i + c.len_utf8())
        .unwrap_or(start);
    (&raw[..start], &raw[start..end], &raw[end..])
}

fn starts_with_ignore_ascii_case(s: &str, prefix: &str) -> bool {
    s.len() >= prefix.len()
        && s.is_char_boundary(prefix.len())
        && s[..prefix.len()].eq_ignore_ascii_case(prefix)
}

fn is_worth_translating(core: &str) -> bool {
    if core.len() < 2 {
        return false;
    }
    if !core.chars().any(|c| c.is_alphabetic()) {
        return false;
    }
    // Skip bare URLs and email addresses without heap-allocating a lowercased copy.
    if !core.contains(' ')
        && (starts_with_ignore_ascii_case(core, "http://")
            || starts_with_ignore_ascii_case(core, "https://")
            || starts_with_ignore_ascii_case(core, "www.")
            || (core.contains('@') && core.contains('.')))
    {
        return false;
    }
    true
}

/// Walk the page DOM, stash original text nodes, and return priority+length-sorted batches
/// in a single Rust->JS serialization (avoids the segments roundtrip).
#[wasm_bindgen]
pub fn collect_batches(max_chars: usize, max_items: usize) -> Result<JsValue, JsValue> {
    let already_tracked = NODES.with(|map| !map.borrow().is_empty());
    if already_tracked {
        let _ = restore_original();
    }
    let mut segments = collect_segments_vec(false)?;
    let batches = pack_batches(&mut segments, max_chars, max_items);
    serde_wasm_bindgen::to_value(&batches).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Incremental version of `collect_batches` for MutationObserver / tab switches.
#[wasm_bindgen]
pub fn collect_new_batches(max_chars: usize, max_items: usize) -> Result<JsValue, JsValue> {
    let mut segments = collect_segments_vec(true)?;
    let batches = pack_batches(&mut segments, max_chars, max_items);
    serde_wasm_bindgen::to_value(&batches).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Walk the page DOM, stash original text nodes in Rust memory, and return
/// translatable segments tagged with viewport priority (0 = visible, 1 = below fold).
#[wasm_bindgen]
pub fn collect_translatable_segments() -> Result<JsValue, JsValue> {
    // If nodes are already tracked (e.g. re-run), restore originals first rather than
    // overwriting them with already-translated strings.
    let already_tracked = NODES.with(|map| !map.borrow().is_empty());
    if already_tracked {
        let _ = restore_original();
    }
    let mut segments = collect_segments_vec(false)?;
    segments.sort_by_key(|s| s.priority);
    serde_wasm_bindgen::to_value(&segments).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Collect only newly added or newly visible text nodes that have not been tracked yet.
/// Used by the MutationObserver on dynamic feeds, tabs, and infinite-scroll pages.
#[wasm_bindgen]
pub fn collect_new_segments() -> Result<JsValue, JsValue> {
    let mut segments = collect_segments_vec(true)?;
    segments.sort_by_key(|s| s.priority);
    serde_wasm_bindgen::to_value(&segments).map_err(|e| JsValue::from_str(&e.to_string()))
}

fn collect_segments_vec(incremental: bool) -> Result<Vec<Segment>, JsValue> {
    let win = window().ok_or_else(|| JsValue::from_str("No window object"))?;
    let doc = win
        .document()
        .ok_or_else(|| JsValue::from_str("No document object"))?;
    let body = doc
        .body()
        .ok_or_else(|| JsValue::from_str("No document body"))?;
    let viewport_h = win.inner_height()?.as_f64().unwrap_or(900.0);

    const SHOW_TEXT: u32 = 0x4;
    let walker = doc.create_tree_walker_with_what_to_show(
        &body,
        SHOW_TEXT,
    )?;

    let mut segments: Vec<Segment> = Vec::new();

    // Per-pass element caches prevent repeated ancestor walks, getComputedStyle, and layout flushes.
    let skip_cache = WeakSet::new();
    let ok_cache = WeakSet::new();
    let mut last_parent: Option<Element> = None;
    let mut last_skip = false;
    let mut last_hidden = false;
    let mut last_priority = 1u8;

    NODES.with(|nodes_cell| {
        TRACKED_SET.with(|set_cell| {
            NEXT_ID.with(|id_cell| {
                let mut nodes = nodes_cell.borrow_mut();
                let mut seen = set_cell.borrow_mut();
                let mut next_id = id_cell.borrow_mut();
                if !incremental {
                    nodes.clear();
                    *seen = WeakSet::new();
                    *next_id = 1;
                }

                while let Ok(Some(node)) = walker.next_node() {
                    if incremental && seen.has(node.as_ref()) {
                        continue;
                    }
                    let text_node: Text = match node.dyn_into() {
                        Ok(t) => t,
                        Err(_) => continue,
                    };
                    let raw = text_node.data();
                    let (leading, core, trailing) = split_whitespace(&raw);
                    if !is_worth_translating(core) {
                        continue;
                    }

                    let parent = text_node.parent_element();
                    let same_parent = match (&last_parent, &parent) {
                        (Some(prev), Some(curr)) => prev.is_same_node(Some(curr)),
                        _ => false,
                    };

                    let priority = if same_parent {
                        if last_skip || last_hidden {
                            continue;
                        }
                        last_priority
                    } else if let Some(el) = parent.as_ref() {
                        let skip = if skip_cache.has(el.as_ref()) {
                            true
                        } else if ok_cache.has(el.as_ref()) {
                            false
                        } else {
                            let is_skip = has_skipped_ancestor(&text_node);
                            if is_skip {
                                skip_cache.add(el.as_ref());
                            } else {
                                ok_cache.add(el.as_ref());
                            }
                            is_skip
                        };

                        let mut hidden = false;
                        let mut prio = 1u8;
                        if !skip {
                            if is_element_hidden(&win, el) {
                                hidden = true;
                            } else {
                                let rect = el.get_bounding_client_rect();
                                if rect.width() == 0.0 && rect.height() == 0.0 {
                                    if let Ok(html_el) = el.clone().dyn_into::<HtmlElement>() {
                                        if html_el.offset_parent().is_none() {
                                            hidden = true;
                                        }
                                    }
                                }
                                if !hidden && rect.bottom() >= 0.0 && rect.top() <= viewport_h {
                                    prio = 0;
                                }
                            }
                        }

                        last_parent = parent;
                        last_skip = skip;
                        last_hidden = hidden;
                        last_priority = prio;

                        if skip || hidden {
                            continue;
                        }
                        prio
                    } else {
                        1u8
                    };

                    let leading_s = leading.to_string();
                    let core_s = core.to_string();
                    let trailing_s = trailing.to_string();

                    let id = *next_id;
                    *next_id += 1;

                    seen.add(text_node.as_ref());
                    nodes.insert(
                        id,
                        StoredNode {
                            node: text_node,
                            original: raw,
                            leading: leading_s,
                            trailing: trailing_s,
                        },
                    );

                    segments.push(Segment {
                        id,
                        text: core_s,
                        priority,
                    });
                }
            });
        });
    });

    Ok(segments)
}

/// Apply a single translated string back to its DOM text node, keeping original whitespace.
#[wasm_bindgen]
pub fn apply_translation(id: u32, translated: &str) -> bool {
    NODES.with(|nodes_cell| {
        let nodes = nodes_cell.borrow();
        if let Some(stored) = nodes.get(&id) {
            let mut next = String::with_capacity(
                stored.leading.len() + translated.len() + stored.trailing.len(),
            );
            next.push_str(&stored.leading);
            next.push_str(translated.trim());
            next.push_str(&stored.trailing);
            stored.node.set_data(&next);
            true
        } else {
            false
        }
    })
}

/// Restore every tracked text node back to its exact original string.
#[wasm_bindgen]
pub fn restore_original() -> u32 {
    TRACKED_SET.with(|set_cell| {
        *set_cell.borrow_mut() = WeakSet::new();
    });
    NODES.with(|nodes_cell| {
        let mut nodes = nodes_cell.borrow_mut();
        let count = nodes.len() as u32;
        for stored in nodes.values() {
            stored.node.set_data(&stored.original);
        }
        nodes.clear();
        count
    })
}

/// Group segments into priority- and length-ordered batches bounded by character and item count.
/// Sorting by length within each priority tier avoids Marian/Bergamot padding short labels to long sentences.
#[wasm_bindgen]
pub fn build_batches(
    segments_js: JsValue,
    max_chars: usize,
    max_items: usize,
) -> Result<JsValue, JsValue> {
    let mut segments: Vec<Segment> = serde_wasm_bindgen::from_value(segments_js)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    let batches = pack_batches(&mut segments, max_chars, max_items);
    serde_wasm_bindgen::to_value(&batches).map_err(|e| JsValue::from_str(&e.to_string()))
}

fn pack_batches(segments: &mut [Segment], max_chars: usize, max_items: usize) -> Vec<Batch> {
    segments.sort_by_key(|s| (s.priority, s.text.len()));

    let max_chars = max_chars.max(200);
    let max_items = max_items.max(1);

    let mut batches: Vec<Batch> = Vec::new();
    let mut current: Vec<Segment> = Vec::new();
    let mut cur_chars = 0usize;
    let mut cur_priority = 0u8;

    for seg in segments.iter() {
        let seg_len = seg.text.len();
        let flush = !current.is_empty()
            && (seg.priority != cur_priority
                || current.len() >= max_items
                || cur_chars + seg_len > max_chars);

        if flush {
            batches.push(Batch {
                priority: cur_priority,
                items: std::mem::take(&mut current),
            });
            cur_chars = 0;
        }
        if current.is_empty() {
            cur_priority = seg.priority;
        }
        cur_chars += seg_len;
        current.push(seg.clone());
    }

    if !current.is_empty() {
        batches.push(Batch {
            priority: cur_priority,
            items: current,
        });
    }

    batches
}

/// Apply a whole batch of translated strings in one JS->WASM call.
#[wasm_bindgen]
pub fn apply_translations(ids: &[u32], translations: Vec<String>) -> u32 {
    let mut applied = 0u32;
    NODES.with(|nodes_cell| {
        let nodes = nodes_cell.borrow();
        for (id, translated) in ids.iter().zip(translations.iter()) {
            let trimmed = translated.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(stored) = nodes.get(id) {
                let mut next = String::with_capacity(
                    stored.leading.len() + trimmed.len() + stored.trailing.len(),
                );
                next.push_str(&stored.leading);
                next.push_str(trimmed);
                next.push_str(&stored.trailing);
                stored.node.set_data(&next);
                applied += 1;
            }
        }
    });
    applied
}

/// Extract a sample of visible text from the page using a bounded TreeWalker
/// to avoid forcing a full-page layout flush from `inner_text()`.
#[wasm_bindgen]
pub fn get_sample_text(max_chars: usize) -> String {
    let Some(win) = window() else {
        return String::new();
    };
    let Some(doc) = win.document() else {
        return String::new();
    };
    let Some(body) = doc.body() else {
        return String::new();
    };
    const SHOW_TEXT: u32 = 0x4;
    let Ok(walker) = doc.create_tree_walker_with_what_to_show(&body, SHOW_TEXT) else {
        return String::new();
    };
    let mut out = String::with_capacity(max_chars.min(4096));
    let mut char_count = 0usize;
    while let Ok(Some(node)) = walker.next_node() {
        if let Some(parent) = node.parent_element() {
            let tag = parent.tag_name();
            if tag.eq_ignore_ascii_case("SCRIPT")
                || tag.eq_ignore_ascii_case("STYLE")
                || tag.eq_ignore_ascii_case("NOSCRIPT")
                || tag.eq_ignore_ascii_case("CODE")
                || tag.eq_ignore_ascii_case("PRE")
            {
                continue;
            }
        }
        let Ok(text_node) = node.dyn_into::<Text>() else {
            continue;
        };
        let raw = text_node.data();
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
            char_count += 1;
        }
        for ch in trimmed.chars() {
            if char_count >= max_chars {
                return out;
            }
            out.push(ch);
            char_count += 1;
        }
    }
    out
}

/// Normalize a BCP-47 language tag to Mozilla's Bergamot model key.
#[wasm_bindgen]
pub fn normalize_lang_code(raw: &str) -> String {
    lang::normalize_lang_code(raw)
}

/// Detect the page's source language code from sample text and `<html lang>`.
#[wasm_bindgen]
pub fn detect_language(sample: &str, html_lang: &str) -> String {
    lang::detect_language(sample, html_lang)
}

/// Return the number of currently translated/tracked nodes on the page.
#[wasm_bindgen]
pub fn tracked_count() -> u32 {
    NODES.with(|nodes_cell| nodes_cell.borrow().len() as u32)
}
