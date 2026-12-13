//! Local, copy-only picker. The tokenizer follows the common terminal family
//! quick_select.rs. Aether receives the visible WebKit grid, freezes optional
//! output from the attached PTY, and returns inert text with its origin.
use super::{require_terminal_window, run_attached, Attachment, LocalSessions};
use serde::Serialize;
use std::{
    collections::HashSet,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
};

const MAX_BYTES: usize = 128 * 1024;
const MAX_ITEMS: usize = 128;
const MAX_VALUE: usize = 2048;
const HISTORY: usize = 32;

#[derive(Serialize)]
struct Item {
    kind: &'static str,
    value: String,
    sequence: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Snapshot {
    items: Vec<Item>,
    limited: bool,
    scanned: usize,
}

#[tauri::command]
pub(crate) async fn quick_select<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    owner: Option<Attachment>,
    grid: String,
    limited: bool,
) -> Result<Snapshot, String> {
    require_terminal_window(&window)?;
    if grid.len() > MAX_BYTES {
        return Err("The terminal grid exceeded the Quick Select limit.".into());
    }
    let history = if let Some(owner) = owner {
        run_attached(bridge.inner().clone(), owner, |bridge, epoch| {
            if bridge.command_activity(epoch)?.alternate_screen {
                return Ok(None);
            }
            bridge.command_blocks(epoch).map(Some)
        })
        .await?
    } else {
        None
    };
    // Scanning never holds a session lock. The only history source is
    // retained text output. Never use a command line or hyperlink target.
    let mut picker = Picker::new(limited);
    picker.scan(&grid, None);
    let mut scanned = 0;
    if let Some(history) = history {
        for block in history.retained_blocks().iter().take(HISTORY) {
            if picker.remaining == 0 || picker.items.len() == MAX_ITEMS {
                picker.limited = true;
                break;
            }
            if let Some(text) = block.captured_output() {
                picker.scan(text, Some(&block.sequence));
                scanned += 1;
            }
        }
    }
    Ok(Snapshot {
        items: picker.items,
        limited: picker.limited,
        scanned,
    })
}

struct Picker {
    items: Vec<Item>,
    seen: HashSet<String>,
    remaining: usize,
    limited: bool,
}

impl Picker {
    fn new(limited: bool) -> Self {
        Self {
            items: Vec::new(),
            seen: HashSet::new(),
            remaining: MAX_BYTES,
            limited,
        }
    }

    // Visit complete logical lines newest first. Never return the suffix
    // of a token cut by the byte limit, or join text from separate captures.
    fn scan(&mut self, text: &str, sequence: Option<&str>) {
        if self.remaining == 0 || self.items.len() == MAX_ITEMS {
            self.limited |= !text.is_empty();
            return;
        }
        let start = text.len().saturating_sub(self.remaining);
        let text = if start == 0 {
            text
        } else {
            self.limited = true;
            let start = text.ceil_char_boundary(start);
            if text.as_bytes()[start - 1] == b'\n' {
                &text[start..]
            } else {
                text[start..].split_once('\n').map_or("", |(_, tail)| tail)
            }
        };
        self.remaining = if start == 0 {
            self.remaining - text.len()
        } else {
            0
        };
        for line in text.rsplit_terminator('\n') {
            let mut rest = line.strip_suffix('\r').unwrap_or(line);
            while !rest.is_empty() {
                if self.items.len() == MAX_ITEMS {
                    self.limited = true;
                    return;
                }
                rest = rest.trim_start_matches(separator);
                let Some(first) = rest.chars().next() else {
                    break;
                };
                let value = if quote(first) {
                    // A quoted path may contain spaces. A missing closing
                    // quote cannot turn its leading fragment into a match.
                    let body = &rest[first.len_utf8()..];
                    let Some((token, after)) = body.split_once(first) else {
                        break;
                    };
                    rest = after;
                    token
                } else {
                    let (token, after) = rest.split_at(word_end(rest));
                    rest = after;
                    unquote(token)
                };
                if value.is_empty() || value.len() > MAX_VALUE {
                    self.limited |= value.len() > MAX_VALUE;
                    continue;
                }
                let Some(kind) = classify(value) else {
                    continue;
                };
                if value.chars().any(|ch| {
                    ch.is_control()
                        || ch == '\u{fffd}'
                        || jterm_core::review_input::is_terminal_visual_spoofing_character(ch)
                }) || !self.seen.insert(value.to_owned())
                {
                    continue;
                }
                self.items.push(Item {
                    value: value.to_owned(),
                    kind,
                    sequence: sequence.map(str::to_owned),
                });
            }
        }
    }
}

fn separator(ch: char) -> bool {
    matches!(
        ch,
        ' ' | '\t' | '<' | '>' | '|' | '，' | '。' | '；' | '、' | '：' | '（' | '）'
    )
}

fn quote(ch: char) -> bool {
    matches!(ch, '"' | '\'' | '\x60')
}

/// Shell quoting is recognized at token boundaries. An apostrophe in
/// "can't open" or in a filename must not swallow the rest of the line.
fn word_end(text: &str) -> usize {
    let mut previous = '\0';
    let mut escaped = false;
    for (offset, ch) in text.char_indices() {
        let in_word = ch == '\'' && !matches!(previous, '=' | ':' | '(' | '[' | '{' | ',');
        if (separator(ch) && !(escaped && ch == ' ')) || (quote(ch) && !in_word) {
            return offset;
        }
        escaped = ch == '\\' && !escaped;
        previous = ch;
    }
    text.len()
}

/// Strip prose and shell punctuation only at the boundary. An internal
/// query, anchor, balanced URL parentheses or IPv6 brackets are data.
fn unquote(token: &str) -> &str {
    let mut value = token.trim_start_matches(['(', '{']);
    if let Some((_, target)) = value.split_once("](") {
        value = target;
    }
    if let Some((key, rhs)) = value.split_once('=') {
        if key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            value = rhs;
        }
    }
    value = value.trim_end_matches([',', ';', '}', '!']);
    if !value.ends_with("/..") && !value.ends_with("/.") {
        value = value.trim_end_matches('.');
    }
    if !value.ends_with("::") {
        value = value.strip_suffix(':').unwrap_or(value);
    }
    if value.ends_with(')') {
        let opens = value.matches('(').count();
        let closes = value.matches(')').count();
        let trim = closes
            .saturating_sub(opens)
            .min(value.len() - value.trim_end_matches(')').len());
        value = &value[..value.len() - trim];
    }
    if let Some(inner) = value.strip_prefix('[').and_then(|v| v.strip_suffix(']')) {
        return inner;
    }
    value
}

fn classify(value: &str) -> Option<&'static str> {
    if let Some((scheme, rest)) = value.split_once("://") {
        return (!rest.is_empty()
            && !value.contains(' ')
            && (!rest.starts_with('/') || scheme.eq_ignore_ascii_case("file"))
            && [
                "https", "http", "ws", "wss", "ssh", "git", "git+ssh", "ftp", "sftp", "file",
            ]
            .iter()
            .any(|s| scheme.eq_ignore_ascii_case(s)))
        .then_some("URL");
    }
    if matches!(value.len(), 7..=40 | 64)
        && value.bytes().all(|b| b.is_ascii_hexdigit())
        && (value.len() >= 40 || value.bytes().any(|b| b.is_ascii_alphabetic()))
    {
        return Some("Hash");
    }
    if value.len() == 36 && uuid::Uuid::try_parse(value).is_ok() {
        return Some("UUID");
    }
    if (value.contains('.') || value.contains(':'))
        && (value.parse::<IpAddr>().is_ok()
            || value.parse::<SocketAddr>().is_ok()
            || value
                .strip_prefix("localhost:")
                .is_some_and(|p| p.parse::<u16>().is_ok()))
    {
        return Some("Address");
    }
    let base = value
        .rsplit_once(':')
        .filter(|(_, suffix)| !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit()));
    if base.is_some_and(|(path, _)| path.parse::<IpAddr>().is_ok()) {
        // An invalid port on an IP cannot be a source file line number.
        return None;
    }
    if base.is_some_and(|(path, _)| path.contains('.') && !path.starts_with(':'))
        || value.split_once('/').is_some_and(|(dir, name)| {
            !name.is_empty()
                && !dir.contains(['=', ':'])
                && !value.bytes().all(|b| b.is_ascii_digit() || b == b'/')
        })
        || (value.as_bytes().get(1..3) == Some(b":\\") && value.as_bytes()[0].is_ascii_alphabetic())
    {
        return Some("Path");
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn values(picker: &Picker) -> Vec<&str> {
        picker
            .items
            .iter()
            .map(|item| item.value.as_str())
            .collect()
    }

    #[test]
    fn newest_exact_spelling_wins_and_sources_remain_distinct() {
        let mut picker = Picker::new(false);
        picker.scan("a2bc124 ./old https://host/x\n  --> src/中文.rs:9:4: (https://host/a_(b)?x=1&y=2#f).\r\nhttps://host/x a2bc124", None);
        picker.scan("a2bc124 [docs](https://x/a_(b)#z) ./old ./Old", Some("6"));
        assert_eq!(
            values(&picker),
            [
                "https://host/x",
                "a2bc124",
                "src/中文.rs:9:4",
                "https://host/a_(b)?x=1&y=2#f",
                "./old",
                "https://x/a_(b)#z",
                "./Old",
            ]
        );
        assert_eq!(picker.items[0].sequence, None);
        assert_eq!(picker.items[5].sequence.as_deref(), Some("6"));
    }

    #[test]
    fn atomic_paths_addresses_and_identifiers_match_the_terminal_family() {
        let mut picker = Picker::new(false);
        picker.scan(r#"IP=127.0.0.1:8080 [2001:db8::1]:443 localhost:3000 "/tmp/a b.rs" "C:\Users\me\a.rs" tests.rs:12 550e8400-e29b-41d4-a716-446655440000 20261212 1/2"#,None);
        picker.scan(r#"can't open ./O'Brien.rs:10:2. FILE='/tmp/b c' /tmp/some\ file /tmp/.. 192.0.2.1:65536 wss://example.test/chat https:///broken"#,None);
        assert_eq!(
            values(&picker),
            [
                "127.0.0.1:8080",
                "[2001:db8::1]:443",
                "localhost:3000",
                "/tmp/a b.rs",
                r"C:\Users\me\a.rs",
                "tests.rs:12",
                "550e8400-e29b-41d4-a716-446655440000",
                "./O'Brien.rs:10:2",
                "/tmp/b c",
                r"/tmp/some\ file",
                "/tmp/..",
                "wss://example.test/chat",
            ]
        );
    }

    #[test]
    fn visual_controls_and_clipped_or_incomplete_tokens_are_not_copyable() {
        let mut picker = Picker::new(false);
        let exact = format!("/{}", "x".repeat(MAX_VALUE - 1));
        picker.scan(&format!("{exact}x /tmp/a\u{202e}b /tmp/c\u{200b}d /tmp/e\u{fff9}f /tmp/g\u{fffd}h /bad\0path {exact} '/tmp/incomplete"),None);
        assert_eq!(values(&picker), [exact.as_str()]);
        assert!(picker.limited);
        let mut picker = Picker::new(false);
        picker.scan(
            &format!("https://test/{}a/b\n/tmp/end", "界".repeat(MAX_BYTES)),
            None,
        );
        picker.scan("https://earlier", Some("2"));
        assert_eq!(values(&picker), ["/tmp/end"]);
        assert!(picker.limited);
    }

    #[test]
    fn scan_limits_are_shared_by_the_grid_and_all_records() {
        let mut picker = Picker::new(false);
        picker.scan("/grid", None);
        for i in 0..MAX_ITEMS {
            picker.scan(&format!("/item{i}"), Some("7"));
        }
        assert_eq!(picker.items.len(), MAX_ITEMS);
        assert_eq!(picker.items[0].value, "/grid");
        assert!(picker.limited);
        let mut picker = Picker::new(false);
        picker.scan(&" ".repeat(MAX_BYTES - 4), None);
        picker.scan("ignored\n/ok\n", Some("2"));
        assert_eq!(values(&picker), ["/ok"]);
        assert!(picker.limited);
    }
}
