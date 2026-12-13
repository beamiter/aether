//! Transform the selected copy, never the PTY screen or retained history.
//! Preview has no access to the terminal. The independent edit action needs
//! the exact local, acknowledged, clean prompt from when the dialog opened.
use super::{expression, Attachment, LocalSessions, Permit, SearchOptions};
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::protocol_v4::Counter;

const LIMIT: usize = 256 * 1024;
const MAX_MARKS: usize = 200;
const TOO_LARGE: &str = "The selection or result exceeds 256 KiB. Choose a smaller range.";
const CHANGED: &str = "The original local prompt changed. Reopen the selection to insert it.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Request {
    text: String,
    find: String,
    replacement: String,
    regex: bool,
    match_case: bool,
    whole_word: bool,
    all: bool,
}

#[derive(Serialize)]
pub(crate) struct Preview {
    text: String,
    count: usize,
    // UTF-16 offsets for the browser. The result always includes all
    // replacements, even when only the first 200 are highlighted.
    marks: Vec<[usize; 4]>,
}

fn append(output: &mut String, text: &str) -> Result<(), String> {
    if text.len() > LIMIT - output.len() {
        return Err(TOO_LARGE.into());
    }
    output.push_str(text);
    Ok(())
}

// Bound each part before appending. Captures::expand would first allocate
// the entire expansion of a user-controlled string such as "$0$0…".
fn expand(
    output: &mut String,
    captures: &regex::Captures<'_>,
    mut rest: &str,
) -> Result<(), String> {
    while let Some(dollar) = rest.find('$') {
        append(output, &rest[..dollar])?;
        rest = &rest[dollar + 1..];
        if let Some(after) = rest.strip_prefix('$') {
            append(output, "$")?;
            rest = after;
            continue;
        }
        let name = if let Some(braced) = rest.strip_prefix('{') {
            let Some((name, after)) = braced.split_once('}') else {
                append(output, "$")?;
                continue;
            };
            rest = after;
            name
        } else {
            let len = rest
                .bytes()
                .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_')
                .count();
            if len == 0 {
                append(output, "$")?;
                continue;
            }
            let (name, after) = rest.split_at(len);
            rest = after;
            name
        };
        let capture = match name.parse::<usize>() {
            Ok(index) => captures.get(index),
            Err(_) => captures.name(name),
        };
        if let Some(found) = capture {
            append(output, found.as_str())?;
        }
    }
    append(output, rest)
}

fn preview(request: &Request) -> Result<Preview, String> {
    let text = &request.text;
    if text.is_empty() || text.contains('\0') || request.replacement.contains('\0') {
        return Err("Select nonempty text without NUL characters.".into());
    }
    if text.len() > LIMIT {
        return Err(TOO_LARGE.into());
    }
    if request.replacement.len() > 8192 {
        return Err("The replacement is limited to 8 KiB.".into());
    }
    let regex = expression(
        &request.find,
        SearchOptions {
            regex: request.regex,
            match_case: request.match_case,
            whole_word: request.whole_word,
            ..Default::default()
        },
    )?
    .ok_or("Enter text to find.")?;
    let started = Instant::now();
    let mut result = Preview {
        text: String::new(),
        count: 0,
        marks: vec![],
    };
    let (mut offset, mut before, mut after) = (0, 0, 0);
    for captures in regex.captures_iter(text) {
        if started.elapsed() > Duration::from_millis(200) {
            return Err(
                "Replacement timed out. Use a smaller selection or a simpler pattern.".into(),
            );
        }
        let found = captures.get(0).expect("a full match");
        let prefix = &text[offset..found.start()];
        append(&mut result.text, prefix)?;
        let start = result.text.len();
        if request.regex {
            expand(&mut result.text, &captures, &request.replacement)?;
        } else {
            append(&mut result.text, &request.replacement)?;
        }
        if result.marks.len() < MAX_MARKS {
            let skip = prefix.encode_utf16().count();
            let left = before + skip;
            let right = after + skip;
            before = left + found.as_str().encode_utf16().count();
            after = right + result.text[start..].encode_utf16().count();
            result.marks.push([left, before, right, after]);
        }
        result.count += 1;
        offset = found.end();
        if !request.all {
            break;
        }
    }
    append(&mut result.text, &text[offset..])?;
    Ok(result)
}

#[tauri::command]
pub(crate) async fn replace_selection<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: Request,
) -> Result<Preview, String> {
    crate::require_terminal_window(&window)?;
    let permit = Permit::acquire()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        preview(&request)
    })
    .await
    .map_err(|_| "The replacement worker is unavailable.")?
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Prompt {
    generation: Counter,
    input_revision: String,
}

#[tauri::command]
pub(crate) async fn selection_prompt<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Prompt, String> {
    crate::require_terminal_window(&window)?;
    if crate::cli::launch_options().safe_mode {
        return Err(CHANGED.into());
    }
    crate::run_bridge(sessions.inner().clone(), move |sessions| {
        let (generation, revision) = sessions.agent_prompt(&owner)?;
        Ok(Prompt {
            generation,
            input_revision: revision.to_string(),
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn insert_selection<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    prompt: Prompt,
    text: String,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    crate::require_terminal_window(&window)?;
    if crate::cli::launch_options().safe_mode {
        return Err(CHANGED.into());
    }
    let revision = prompt.input_revision.parse::<u64>().map_err(|_| CHANGED)?;
    crate::run_bridge(sessions.inner().clone(), move |sessions| {
        if !sessions.retains_agent_owner(&owner) {
            return Err(CHANGED.into());
        }
        sessions.input(&owner, |bridge, _| {
            bridge.insert_agent_command(&owner, prompt.generation, revision, &text)
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(text: &str, find: &str, replacement: &str) -> Request {
        Request {
            text: text.into(),
            find: find.into(),
            replacement: replacement.into(),
            regex: false,
            match_case: false,
            whole_word: false,
            all: true,
        }
    }

    #[test]
    fn offsets_follow_utf16_for_non_bmp_replacements_on_both_sides() {
        let mut r = request("🧪文 word Word sword", "word", "🌊");
        r.whole_word = true;
        let result = preview(&r).unwrap();
        assert_eq!(result.text, "🧪文 🌊 🌊 sword");
        assert_eq!(result.marks, [[4, 8, 4, 6], [9, 13, 7, 9]]);
        r.match_case = true;
        assert_eq!(preview(&r).unwrap().count, 1);
        r.whole_word = false;
        r.all = false;
        r.replacement = "$0word".into();
        assert_eq!(preview(&r).unwrap().text, "🧪文 $0word Word sword");
    }

    #[test]
    fn expansions_follow_rust_regex_including_empty_and_malformed_references() {
        let mut r = request("🧪abc\nabc\n", r"(?P<first>ab)(c)(d)?", "");
        r.regex = true;
        let matcher = regex::Regex::new(&r.find).unwrap();
        for value in [
            "$0",
            "$first!",
            "$2$1",
            "${first}ab",
            "$$2",
            "$3",
            "${}",
            "$00",
            "$01",
            "$a/b",
            "$",
            "${bad",
            "${first}$0$",
            "$🧪",
            "${🧪}",
            "${999999999999999999999}",
            "$1ed",
            "$2$2",
            "$$$2",
            "",
        ] {
            r.replacement = value.into();
            assert_eq!(
                preview(&r).unwrap().text,
                matcher.replace_all(&r.text, value),
                "{value}"
            );
        }
        r.find = "^".into();
        r.replacement = "> ".into();
        assert_eq!(preview(&r).unwrap().text, "> 🧪abc\n> abc\n> ");
    }

    #[test]
    fn empty_patterns_invalid_input_and_overflow_never_return_partial_results() {
        let mut r = request("text", "", "");
        assert!(preview(&r).is_err());
        r.regex = true;
        r.find = "(".into();
        assert!(preview(&r).is_err());
        r.find = ".+".into();
        r.text = "x".repeat(LIMIT);
        r.replacement = "$0".into();
        assert_eq!(preview(&r).unwrap().text.len(), LIMIT);
        r.replacement = "$0".repeat(4096);
        assert_eq!(preview(&r).err().unwrap(), TOO_LARGE);
        r.replacement.clear();
        r.text.push('a');
        assert!(preview(&r).is_err());
        let invalid = request("a\0b", "a", "b");
        assert!(preview(&invalid).is_err());
        let marks = preview(&request(&"a".repeat(201), "a", "b")).unwrap();
        assert_eq!(marks.count, 201);
        assert_eq!(marks.marks.len(), MAX_MARKS);
        assert_eq!(marks.text, "b".repeat(201));
    }
}
