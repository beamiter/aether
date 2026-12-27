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
            if let Some((text, hidden)) = block.selectable_output() {
                picker.scan_visible(text, Some(&block.sequence), hidden);
                scanned += 1;
            } else {
                picker.limited = true;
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
        self.scan_visible(text, sequence, &[]);
    }

    fn scan_visible(
        &mut self,
        text: &str,
        sequence: Option<&str>,
        hidden: &[std::ops::Range<usize>],
    ) {
        // Hidden ranges refer to the untrimmed capture. A masked span can
        // otherwise make both sides of one path look like separate items.
        let mut hidden = hidden.iter().rev().peekable();
        let mut line_end = text.strip_suffix('\n').unwrap_or(text).len();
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
            let line_start = line_end - line.len();
            while hidden.next_if(|span| span.start >= line_end).is_some() {}
            line_end = line_start.saturating_sub(1);
            if hidden.peek().is_some_and(|span| span.end > line_start) {
                self.limited = true;
                continue;
            }
            let line = line.strip_suffix('\r').unwrap_or(line);
            let mut rest = line;
            while !rest.is_empty() {
                if self.items.len() == MAX_ITEMS {
                    self.limited = true;
                    return;
                }
                let before = rest;
                rest = rest.trim_start_matches(separator);
                let Some(first) = rest.chars().next() else {
                    break;
                };
                if let Some(after) = skip_log_word(rest) {
                    rest = after;
                    continue;
                }
                // Preserve punctuation within visible artifacts. Generic word
                // splitting would truncate a name at e.g. a full-width '('.
                let prev = before[..before.len() - rest.len()].chars().next_back();
                let Some((value, kind, after)) =
                    next_token(rest, first, prev, before.len() == line.len())
                else {
                    break;
                };
                rest = after;
                if value.is_empty() || value.len() > MAX_VALUE {
                    self.limited |= value.len() > MAX_VALUE;
                    continue;
                }
                let Some(kind) = kind.or_else(|| classify(value)) else {
                    continue;
                };
                if self.seen.contains(value) || has_invisible_text(value) {
                    continue;
                }
                self.seen.insert(value.to_owned());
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
        ' ' | '\t'
            | '<'
            | '>'
            | '|'
            | '，'
            | '。'
            | '；'
            | '、'
            | '：'
            | '（'
            | '）'
            | '【'
            | '】'
            | '“'
            | '”'
            | '「'
            | '」'
            | '《'
            | '》'
            | '『'
            | '』'
    )
}

fn quote(ch: char) -> bool {
    matches!(ch, '"' | '\'' | '\x60')
}

// A token that failed artifact validation must still consume its whole
// wrapper. The classifier below rejects the full invalid URI, without
// offering an apparent path from the middle of the destination.
fn next_token(
    text: &str,
    first: char,
    prev: Option<char>,
    line_start: bool,
) -> Option<(&str, Option<&'static str>, &str)> {
    use crate::artifact_uri::{take, visible_uri, wrapped_body};
    let diagnostic = line_start && prev.is_none_or(char::is_whitespace);
    if diagnostic {
        if let Some((path, after)) = windows_diagnostic(text) {
            return Some((path, Some("Path"), after));
        }
    }
    if let Some((uri, after)) = take(text, prev) {
        return Some((uri, Some("Path"), after));
    }
    if let Some((left, right, body)) = wrapped_body(text, prev) {
        let (target, after) = wrapped_target(body, left, right, true)?;
        let target = crate::artifact_uri::markdown_destination(target);
        if let Some(inner) = target.strip_prefix('<').and_then(|s| s.strip_suffix('>')) {
            let kind = (visible_uri(&body[1..], Some('<'), false) == Some(inner)).then_some("Path");
            return Some((inner, kind, after));
        }
        return Some((target, None, after));
    }
    if quote(first) {
        // An unterminated quote must not turn a prefix into a match.
        let (token, after) = text[first.len_utf8()..].split_once(first)?;
        let kind = diagnostic_kind(token, followed_by_colon(after));
        return Some((token, kind, after));
    }
    // The generic separator pass consumed an opening CJK quote. Treat
    // only path-led text as a single filename, leaving quoted prose and
    // Markdown to the normal tokenizer. Never fall back to a clipped name.
    if let Some(left @ ('“' | '「' | '『')) = prev {
        let right = crate::artifact_uri::closing_bracket(left)?;
        let head = text.split(separator).next()?;
        let windows = windows_path(head);
        if windows || path_tail(head).is_some() {
            // A Windows directory can end with a backslash before the quote.
            let (token, after) = wrapped_target(text, left, right, !windows)?;
            return Some((token, None, after));
        }
    }
    let (token, after) = text.split_at(word_end(text));
    if diagnostic {
        if let Some(location) = grep_location(token) {
            return Some((location, Some("Path"), &text[location.len() + 1..]));
        }
    }
    let value = unquote(token);
    let kind = diagnostic_kind(value, token.ends_with("):") || followed_by_colon(after));
    Some((value, kind, after))
}

fn followed_by_colon(after: &str) -> bool {
    after.trim_start().starts_with([':', '：'])
}

// A bare dotted call like console.log(1) is ambiguous. Require a diagnostic
// colon for sibling files. Leave absolute paths and URIs to classify.
fn diagnostic_kind(value: &str, colon: bool) -> Option<&'static str> {
    (value.ends_with(')')
        && !value.starts_with(r"\\")
        && !value.contains(['/', ':', '='])
        && (colon || value.contains('\\'))
        && diagnostic_location(value.rsplit('\\').next()?).is_some())
    .then_some("Path")
}

// Compilers often leave Windows paths with spaces unquoted. Only look
// ahead once, at the beginning of a line, up to the diagnostic colon.
fn windows_diagnostic(text: &str) -> Option<(&str, &str)> {
    // Parallel MSBuild jobs prefix each diagnostic with e.g. "12>".
    let text = text
        .trim_start_matches(|c: char| c.is_ascii_digit())
        .strip_prefix('>')
        .map_or(text, str::trim_start);
    if !windows_path(text) {
        return None;
    }
    let rest = text.get(2..)?;
    let (path, after) = text.split_at(2 + rest.find([':', '：'])?);
    let path = path.trim_end();
    // Prefer separate entries when the first word is already a file
    // or a complete location followed by a second diagnostic.
    if let Some((first, _)) = path.split_once(' ') {
        let leaf = first.rsplit(['/', '\\']).next()?;
        if leaf
            .rsplit_once('.')
            .is_some_and(|(stem, ext)| !stem.is_empty() && !ext.is_empty())
        {
            return None;
        }
    }
    if path.contains(['\t', '|', '"', '<', '>', '*', '?'])
        || [" /", " \\", " ./", " .\\", " ../", " ..\\", "\\ ", "/ "]
            .iter()
            .any(|s| path.contains(s))
    {
        return None;
    }
    diagnostic_location(path.rsplit(['/', '\\']).next()?)?;
    Some((path, after.strip_prefix([':', '：'])?))
}

// Consume one complete destination, leaving any adjacent link for the
// next iteration. Balanced parentheses and escaped delimiters are data.
fn wrapped_target(
    body: &str,
    left: char,
    right: char,
    backslash_escapes: bool,
) -> Option<(&str, &str)> {
    let mut depth = 0;
    let mut escaped = false;
    for (i, c) in body.char_indices() {
        if !escaped {
            if c == right {
                if depth == 0 {
                    return Some((&body[..i], &body[i + c.len_utf8()..]));
                }
                depth -= 1;
            } else if c == left {
                depth += 1;
            }
        }
        escaped = backslash_escapes && c == '\\' && !escaped;
    }
    None
}

/// Shell quoting is recognized at token boundaries. An apostrophe in
/// "can't open" or in a filename must not swallow the rest of the line.
fn word_end(text: &str) -> usize {
    let mut previous = '\0';
    let mut escaped = false;
    let mut path = false;
    let mut nested = Vec::new();
    for (offset, ch) in text.char_indices() {
        // Only scan a potential label at an unescaped opening bracket.
        // This keeps runs of escaped brackets linear in the input size.
        if offset > 0
            && !escaped
            && matches!(ch, '[' | '(')
            && (text[offset + 1..].starts_with(crate::artifact_uri::PREFIX)
                || (!path
                    && ch == '['
                    && crate::artifact_uri::markdown_body(&text[offset..]).is_some()))
        {
            return offset;
        }
        let in_word = ch == '\'' && !matches!(previous, '=' | ':' | '(' | '[' | '{' | ',');
        // After a directory separator, CJK brackets can be part of the
        // filename. Keep paired delimiters but stop at the outer prose wrapper.
        if path && !ch.is_ascii() && separator(ch) {
            if nested.last() == Some(&ch) {
                nested.pop();
            } else if let Some(close) = crate::artifact_uri::closing_bracket(ch) {
                if text[offset + ch.len_utf8()..].starts_with(crate::artifact_uri::PREFIX) {
                    return offset;
                }
                nested.push(close);
            } else {
                return offset;
            }
        } else if (separator(ch) && !(escaped && ch == ' ' && !windows_path(text)))
            || (quote(ch) && !in_word)
        {
            return offset;
        }
        path |= matches!(ch, '/' | '\\');
        escaped = ch == '\\' && !escaped;
        previous = ch;
    }
    text.len()
}

/// Strip prose and shell punctuation only at the boundary. An internal
/// query, anchor, balanced URL parentheses or IPv6 brackets are data.
fn unquote(token: &str) -> &str {
    let mut value = token.trim_start_matches(['(', '{']);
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

fn position(value: &str) -> Option<u32> {
    value
        .parse()
        .ok()
        .filter(|&n| n > 0 && !value.starts_with('+'))
}

fn has_invisible_text(text: &str) -> bool {
    text.chars().any(|ch| {
        ch.is_control()
            || ch == '\u{fffd}'
            || jterm_core::review_input::is_terminal_visual_spoofing_character(ch)
    })
}

fn diagnostic_file(name: &str) -> bool {
    let Some((stem, extension)) = name.rsplit_once('.') else {
        return false;
    };
    !stem.is_empty()
        && !name.contains([':', '#', '?', '='])
        && extension.bytes().any(|b| b.is_ascii_alphabetic())
        && extension
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'+' | b'-'))
}

// rg -n and git grep can attach the match directly to the coordinates.
// Only separate an unquoted, line-leading path with a directory component:
// a dotted hostname and a port are otherwise indistinguishable from a file.
fn grep_location(token: &str) -> Option<&str> {
    let local = if token.as_bytes().get(1) == Some(&b':') && windows_path(token) {
        &token[2..]
    } else {
        token
    };
    let (path, fields) = local.split_once(':')?;
    let (line, body) = fields.split_once(':')?;
    position(line)?;
    let body = match body.split_once(':') {
        Some((column, rest)) if column.bytes().all(|b| b.is_ascii_digit()) => {
            // A bare IPv6 address may start with a plausible column. Never
            // split it into two different, independently copyable values.
            if body.parse::<std::net::Ipv6Addr>().is_ok() {
                return None;
            }
            position(column)?;
            rest
        }
        _ => body,
    };
    let first = *body.as_bytes().first()?;
    // Only accept a digit-led match when the entire payload can stand on
    // its own. Extra coordinates and invalid ports stay ambiguous.
    if (first.is_ascii_digit()
        && body.parse::<std::net::Ipv4Addr>().is_err()
        && body.parse::<std::net::SocketAddrV4>().is_err()
        && !(body.len() == 36 && uuid::Uuid::try_parse(body).is_ok()))
        || matches!(first, b':' | b'+' | b'-')
        || path.starts_with(['(', '[', '{'])
        || (path.starts_with(r"\\") && !windows_path(path))
        || path.contains(['=', '#', '?'])
        || !diagnostic_file(path.rsplit_once(['/', '\\'])?.1)
        // Do not turn either side of an inadmissible token into a match.
        || has_invisible_text(token)
    {
        return None;
    }
    Some(&token[..token.len() - body.len() - 1])
}

// MSVC, Roslyn and tsc print file.ext(line[,column]). Reject malformed
// positions as a whole so filename filters never strip a partial suffix.
fn diagnostic_location(leaf: &str) -> Option<(&str, u32)> {
    let (name, location) = leaf.strip_suffix(')')?.rsplit_once('(')?;
    if !diagnostic_file(name) {
        return None;
    }
    let (line, column) = location.split_once(',').unwrap_or((location, "1"));
    position(column)?;
    Some((name, position(line)?))
}

fn windows_path(value: &str) -> bool {
    if let Some(unc) = value.strip_prefix(r"\\") {
        return unc.split_once('\\').is_some_and(|(host, share)| {
            !host.is_empty()
                && !host.contains(['/', ':', ' ', '\t'])
                && !matches!(host, "?" | ".")
                && !share.is_empty()
                && !share.starts_with('\\')
        });
    }
    matches!(
        value.as_bytes(),
        [b'a'..=b'z' | b'A'..=b'Z', b':', b'\\' | b'/', ..]
    ) && value.as_bytes().get(1..4) != Some(b"://")
}

// Dates and fractions in prose are not path prefixes. A quoted directory
// prefix may end at the slash when the filename starts with a space.
fn path_tail(value: &str) -> Option<&str> {
    let (dir, tail) = value.split_once('/')?;
    (!dir.contains(['=', ':']) && !value.bytes().all(|b| b.is_ascii_digit() || b == b'/'))
        .then_some(tail)
}

// These whitespace-delimited log words lack the punctuation needed
// for paths, URLs or addresses. A hash or UUID can still be surrounded
// by parentheses or prose punctuation. Check its normal spelling before
// skipping it, and leave all oversized words to the regular limit check.
fn skip_log_word(text: &str) -> Option<&str> {
    let mut end = 0;
    let mut decorated = false;
    for byte in text.bytes().take(MAX_VALUE + 1) {
        match byte {
            b' ' | b'\t' => break,
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'_' | b'-' => {}
            b'+' | b'#' | b'!' | b';' | b',' | b'(' | b')' | b'{' | b'}' => decorated = true,
            _ => return None,
        }
        end += 1;
    }
    if end == 0 || end > MAX_VALUE {
        return None;
    }
    let word = &text[..end];
    if end >= 7 && identifier(if decorated { unquote(word) } else { word }).is_some() {
        return None;
    }
    Some(&text[end..])
}

fn identifier(value: &str) -> Option<&'static str> {
    if matches!(value.len(), 7..=40 | 64)
        && value.bytes().all(|b| b.is_ascii_hexdigit())
        && (value.len() >= 40 || value.bytes().any(|b| b.is_ascii_alphabetic()))
    {
        return Some("Hash");
    }
    if value.len() == 36 && uuid::Uuid::try_parse(value).is_ok() {
        return Some("UUID");
    }
    None
}

fn classify(value: &str) -> Option<&'static str> {
    // Device namespaces are not UNC file shares.
    if value.starts_with(r"\\.\") || value.starts_with(r"\\?\") {
        return None;
    }
    // Only the bounded URI parser above can admit an artifact. A broken
    // wrapper or invalid escape must never fall back to a shorter token.
    if value.starts_with(crate::artifact_uri::PREFIX) {
        return None;
    }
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
    if let Some(kind) = identifier(value) {
        return Some(kind);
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
    // Markdown source links often omit the directory for sibling files.
    // Keep the complete line anchor, without treating a bare #L42 as a path.
    if let Some((name, range)) = value.split_once("#L") {
        let line = |s: &str| {
            s.parse::<u32>()
                .ok()
                .filter(|&n| n > 0 && !s.starts_with('+'))
        };
        let (start, end) = range.split_once("-L").unwrap_or((range, range));
        if std::path::Path::new(name)
            .extension()
            .is_some_and(|ext| !ext.is_empty())
            && !name.contains([':', '=', '#'])
            && name.parse::<IpAddr>().is_err()
            && line(start).zip(line(end)).is_some_and(|(a, b)| a <= b)
        {
            return Some("Path");
        }
    }
    let base = value
        .rsplit_once(':')
        .filter(|(_, suffix)| !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit()));
    if base.is_some_and(|(path, _)| path.parse::<IpAddr>().is_ok()) {
        // An invalid port on an IP cannot be a source file line number.
        return None;
    }
    if base.is_some_and(|(path, _)| path.contains('.') && !path.starts_with(':'))
        || path_tail(value).is_some_and(|name| !name.is_empty())
        || windows_path(value)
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
    fn masked_history_omits_entire_lines_across_the_snapshot_cut() {
        let text = "./old\n./目录.rs:7\r\n./left    ./right\n./new\n";
        let gap = text.find("    ").unwrap();
        let mut picker = Picker::new(false);
        picker.remaining = text.len() - 3;
        picker.scan_visible(text, Some("7"), std::slice::from_ref(&(gap..gap + 4)));
        assert!(picker.limited);
        assert_eq!(values(&picker), ["./new", "./目录.rs:7"]);
        assert!(picker
            .items
            .iter()
            .all(|item| item.sequence.as_deref() == Some("7")));

        let mut picker = Picker::new(false);
        picker.scan_visible("./a    ./b\n./safe\n   ./z", Some("8"), &[3..7, 18..21]);
        assert_eq!(values(&picker), ["./safe"]);
        assert!(picker.limited);
    }

    #[test]
    fn plain_log_words_preserve_identifiers_and_the_snapshot_limit() {
        let hash = "1".repeat(40);
        let uuid = "550e8400-e29b-41d4-a716-446655440000";
        let text = format!(
            "build_tag warning -n 01234567 (abcdef0),\t{{{uuid}}} {hash}; abcdef0 ./ok {}",
            "x".repeat(MAX_VALUE + 1)
        );
        let mut picker = Picker::new(false);
        picker.scan(&text, None);
        assert_eq!(values(&picker), ["abcdef0", uuid, hash.as_str(), "./ok"]);
        assert!(picker.limited);
    }

    #[test]
    fn ambiguous_coordinates_and_invalid_addresses_never_imply_a_column() {
        for token in [
            "src/log.ini:8:2001:db8::1",
            "src/log.ini:8:1:2:3:4:5:6:7:8",
            "src/log.ini:8:127.0.0.1:65536",
            "src/log.ini:8:0:127.0.0.1",
            "src/log.ini:8:3:127.0.0.256",
            "src/log.ini:8:3:1:2",
            "src/log.ini:8:1234567890123456789012345678901234567890",
        ] {
            assert_eq!(grep_location(token), None, "{token}");
        }
    }

    #[test]
    fn grep_lines_keep_the_location_and_scan_the_result_separately() {
        let cases = [
            (
                "src/库/reader_test.rs:25:let path = \"./a\";",
                "src/库/reader_test.rs:25\n./a",
            ),
            ("  ./src/lib.rs:32:9:fn helper() {}", "./src/lib.rs:32:9"),
            (
                "./src/lib.rs:41:https://example.test/x",
                "./src/lib.rs:41\nhttps://example.test/x",
            ),
            ("src/读取.rs:6:提示：完成", "src/读取.rs:6"),
            ("src/log.ini:8:127.0.0.1", "src/log.ini:8\n127.0.0.1"),
            (
                "src/log.ini:8:127.0.0.1:8000",
                "src/log.ini:8\n127.0.0.1:8000",
            ),
            (
                "src/log.ini:8:3:127.0.0.1:80",
                "src/log.ini:8:3\n127.0.0.1:80",
            ),
            (
                "src/list.txt:9:4:16fd2706-8baf-433b-82eb-8c7fada847da",
                "src/list.txt:9:4\n16fd2706-8baf-433b-82eb-8c7fada847da",
            ),
            (r"C:\src\mod.cpp:18:4:error: failed", r"C:\src\mod.cpp:18:4"),
            (
                "src/test.ts:14:./docs/ref.md#L1",
                "src/test.ts:14\n./docs/ref.md#L1",
            ),
        ];
        for (row, expected) in cases {
            let mut picker = Picker::new(false);
            picker.scan(row, None);
            assert_eq!(values(&picker).join("\n"), expected, "{row}");
        }
    }

    #[test]
    fn ambiguous_grep_prefixes_stay_intact() {
        for token in [
            "src/x.rs:7:0:fn",
            "src/x.rs:7:4:3:fn",
            "src/x.rs:7:-1:fn",
            "example.test:443:fn",
            "https://example.test/x.rs:7:fn",
            "src/x.rs?x=5:7:fn",
            r"\\.\pipe\bad.cs:7:alert",
            "src/x.rs:7:\u{fffd}",
            "src/x.rs:7:5:./other\0.txt",
            "src/\u{202e}x.rs:7:./other",
        ] {
            assert_eq!(grep_location(token), None, "{token}");
        }
        let mut picker = Picker::new(false);
        picker.scan("'./src/x.rs:7:fn' ./src/y.rs:8:literal", None);
        assert_eq!(values(&picker), ["./src/x.rs:7:fn", "./src/y.rs:8:literal"]);
    }

    #[test]
    fn windows_diagnostics_keep_spaces_without_swallowing_neighbours() {
        let cases = [
            (
                r"12>C:\Program Files\src\foo.cs(3): error",
                r"C:\Program Files\src\foo.cs(3)",
            ),
            (
                r"C:\one.cs(1) Program.cs(8,3): error",
                "C:\\one.cs(1)\nProgram.cs(8,3)",
            ),
            (
                r"C:\file.txt src/next.rs(3): error",
                "C:\\file.txt\nsrc/next.rs(3)",
            ),
            (
                r"\\.\pipe\bad.cs:3 \\?\UNC/srv/share/bad.cs(7) ./ok",
                "./ok",
            ),
            (
                r"C:/Program Files/src/Foo.cs(12,7): error",
                "C:/Program Files/src/Foo.cs(12,7)",
            ),
            (
                r"  \\server\share\My Project\主程序.cs(8,3) : error",
                r"\\server\share\My Project\主程序.cs(8,3)",
            ),
            (
                r"C:\Program Files (x86)\App\main.cpp(42)：错误",
                r"C:\Program Files (x86)\App\main.cpp(42)",
            ),
            (
                r#" "src\My Lib.cs(3,1)" "Program.cs(8,3)": error"#,
                "src\\My Lib.cs(3,1)\nProgram.cs(8,3)",
            ),
            (
                r"\\server\share\ ./next C:\dir\ ./end",
                "\\\\server\\share\\\n./next\nC:\\dir\\\n./end",
            ),
            (
                r"C:\other ./src/next.rs(3): error",
                "C:\\other\n./src/next.rs(3)",
            ),
            (
                r"\\.\pipe\bad.cs(7) \\?\UNC\srv\share\bad.cs(7) ./ok",
                "./ok",
            ),
        ];
        for (text, expected) in cases {
            let mut picker = Picker::new(false);
            picker.scan(text, None);
            assert_eq!(values(&picker).join("\n"), expected, "{text}");
        }
    }

    #[test]
    fn compiler_locations_preserve_coordinates_and_require_a_valid_suffix() {
        let text = concat!(
            r"Program.cs(8,3): error index.ts(5,6) : note 主程序.cs(23)：错误 ",
            r"src\Lib.cs(3,1) C:/src/Main.cpp(42) 「C:/项目 甲/源.cpp(12,7)」 ",
            r"\\server\share\readme.txt console.log(1) Math.min(1,2) 192.0.2.1(8): ",
            r"bad.cs(0): bad.cs(1,0): bad.cs(+1): bad.cs(2,): bad.cs(1,2,3): ",
            r"bad.cs(4294967296): report(2026): .cs(7): c://invalid ",
            r"./x.cs(0) ./x.cs(2,3,4) ./x.cs(backup) https://host/x.cs(7) ./src/值.cs(4294967295,9)",
        );
        let expected = [
            "Program.cs(8,3)",
            "index.ts(5,6)",
            "主程序.cs(23)",
            r"src\Lib.cs(3,1)",
            "C:/src/Main.cpp(42)",
            "C:/项目 甲/源.cpp(12,7)",
            r"\\server\share\readme.txt",
            "./x.cs(0)",
            "./x.cs(2,3,4)",
            "./x.cs(backup)",
            "https://host/x.cs(7)",
            "./src/值.cs(4294967295,9)",
        ];
        let mut picker = Picker::new(false);
        picker.scan(text, Some("14"));
        assert_eq!(values(&picker), expected);
        assert!(picker
            .items
            .iter()
            .all(|item| item.sequence.as_deref() == Some("14")));
    }

    #[test]
    fn paired_cjk_quotes_keep_path_spaces_and_do_not_join_neighbors() {
        let text = concat!(
            r#"报告：“./本月 报告（终稿）.pdf”「src/示例 1.rs:9」『C:\My Files\图.png』，./next "#,
            r#"「C:\」 “C:\My Files\” ./later “2026/12/26 ./note” “说明 ./normal” "#,
            r#"“"./A B" ./last” “./坏� /tmp/leak” “./open suffix"#,
        );
        let expected = [
            "./本月 报告（终稿）.pdf",
            "src/示例 1.rs:9",
            r"C:\My Files\图.png",
            "./next",
            r"C:\",
            r"C:\My Files\",
            "./later",
            "./note",
            "./normal",
            "./A B",
            "./last",
        ];
        let mut picker = Picker::new(false);
        picker.scan(text, None);
        assert_eq!(values(&picker), expected);
    }

    #[test]
    fn markdown_label_limit_never_splits_later_paths_on_a_long_line() {
        for target in ["./intro.md", "sandbox:/mnt/data/intro.md"] {
            let link = format!("[说明]({target})");
            // The old label window ended inside 中, making "./src" copyable.
            let padding = " ".repeat(crate::artifact_uri::MAX_URI - link.len() - "./src".len());
            let line = format!("{link}{padding}./src中文.rs ./last");
            let mut picker = Picker::new(false);
            picker.scan(&line, None);
            assert_eq!(values(&picker), [target, "./src中文.rs", "./last"]);
            assert!(!picker.limited);
        }
    }

    #[test]
    fn inline_links_are_separate_even_inside_prose_and_invalid_targets_are_atomic() {
        let sample = "查看[报告](sandbox:/mnt/data/report v2.pdf \"下载报告\")或其他 [源码](./src/file name.rs#L1-L2)[索引](docs/info.md#L2) [link](sandbox:/mnt/data/bad%xx /tmp/real) ./safe sandbox:/mnt/data/a.pdf【sandbox:/mnt/data/b.pdf】 sandbox:/mnt/data/O'Brien.pdf [nested](./x(1)/a b.rs) [site](https://example.test/a_(b))";
        let expected = [
            "sandbox:/mnt/data/report v2.pdf",
            "./src/file name.rs#L1-L2",
            "docs/info.md#L2",
            "./safe",
            "sandbox:/mnt/data/a.pdf",
            "sandbox:/mnt/data/b.pdf",
            "sandbox:/mnt/data/O'Brien.pdf",
            "./x(1)/a b.rs",
            "https://example.test/a_(b)",
        ];
        let mut picker = Picker::new(false);
        picker.scan(sample, None);
        assert_eq!(values(&picker), expected);
    }

    #[test]
    fn wrappers_consume_invalid_artifacts_without_leaking_inner_paths() {
        let sample = r"【sandbox:/mnt/data/bad%zz /tmp/false】 [docs](<./d/file one.md>) [artifact](<sandbox:/mnt/data/valid link.md>) ./src/file[1](2).rs [docs](https://docs.test/a 'help') 详见[节\[1\]](./section1.rs) ./ok";
        let expected = [
            "./d/file one.md",
            "sandbox:/mnt/data/valid link.md",
            "./src/file[1](2).rs",
            "https://docs.test/a",
            "./section1.rs",
            "./ok",
        ];
        let mut picker = Picker::new(false);
        picker.scan(sample, None);
        assert_eq!(values(&picker), expected);
    }

    #[test]
    fn paths_keep_internal_brackets_and_bare_artifacts_stop_at_pipes() {
        let sample = r#"【./报告【终稿】.pdf】 https://x/a【b】.zip ./图“甲《乙》”.png sandbox:/mnt/data/a.txt|./next "sandbox:/mnt/data/one|two.csv""#;
        let expected = [
            "./报告【终稿】.pdf",
            "https://x/a【b】.zip",
            "./图“甲《乙》”.png",
            "sandbox:/mnt/data/a.txt",
            "./next",
            "sandbox:/mnt/data/one|two.csv",
        ];
        let mut picker = Picker::new(false);
        picker.scan(sample, None);
        assert_eq!(values(&picker), expected);
    }

    #[test]
    fn artifact_tokens_match_hover_boundaries_and_reject_invisible_text() {
        let sample = "附件【sandbox:/mnt/data/报告（第 2 版）.pdf】 [report](sandbox:/mnt/data/report%201.pdf) sandbox:/mnt/data/表（甲）.csv,sandbox:/mnt/data/b.md sandbox:/mnt/data/%E2%80%AE.txt sandbox:/mnt/data/表（坏%zz）.csv \"sandbox:/mnt/data/note 2.txt\" ./next";
        let expected = [
            "sandbox:/mnt/data/报告（第 2 版）.pdf",
            "sandbox:/mnt/data/report%201.pdf",
            "sandbox:/mnt/data/表（甲）.csv",
            "sandbox:/mnt/data/b.md",
            "sandbox:/mnt/data/note 2.txt",
            "./next",
        ];
        let mut picker = Picker::new(false);
        picker.scan(sample, None);
        assert_eq!(values(&picker), expected);
    }

    #[test]
    fn source_anchors_and_artifacts_keep_their_visible_spelling() {
        let sample = "[code](main.rs#L2-L5) README.md#L7 #L8 invalid.rs#L7-L .#L7 127.0.0.1#L7 main.rs#L7#L8 main.rs#L0 main.rs#L7-L2 (sandbox:/mnt/data/报告%201.pdf) sandbox:/mnt/data/ https://docs.test/a#L7";
        let expected = [
            "main.rs#L2-L5",
            "README.md#L7",
            "sandbox:/mnt/data/报告%201.pdf",
            "https://docs.test/a#L7",
        ];
        let mut picker = Picker::new(false);
        picker.scan(sample, None);
        assert_eq!(values(&picker), expected);
        assert_eq!(picker.items[2].kind, "Path");
        assert_eq!(picker.items[3].kind, "URL");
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
