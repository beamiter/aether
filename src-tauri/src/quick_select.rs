//! Copy-only picker. The WebView supplies visible text, and the shared
//! scanner freezes it together with eligible output from the attached PTY.
use super::{require_terminal_window, run_attached, Attachment, LocalSessions};
use jterm_core::quick_select::{copy_path, path_components, Scanner, MAX_BYTES};
#[cfg(test)]
use jterm_core::quick_select::{grep_location, MAX_ITEMS, MAX_VALUE};
use serde::Serialize;
use std::sync::{Arc, Mutex};

const HISTORY: usize = 32;

#[derive(Serialize)]
struct Item {
    kind: &'static str,
    value: String,
    sequence: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<PathProjection>,
}

/// Offsets in the original JavaScript string. Keep parsing in the shared
/// scanner and avoid a second copy of the path or its filename in the IPC.
#[derive(Debug, PartialEq, Serialize)]
struct PathProjection {
    end: usize,
    name: Option<(usize, usize)>,
}

impl PathProjection {
    fn new(kind: &str, value: &str) -> Option<Self> {
        let path = copy_path(kind, value)?;
        let end = path.encode_utf16().count();
        let name = path_components(path).map(|parts| {
            // Fragments on a sandbox URI can contain additional slashes.
            let stop = if path.starts_with(jterm_core::artifact_uri::PREFIX) {
                path.split_once('#')
                    .map_or(end, |(file, _)| file.encode_utf16().count())
            } else {
                end
            };
            (stop - parts.name.encode_utf16().count(), stop)
        });
        Some(Self { end, name })
    }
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
            if picker.scanner.exhausted() {
                picker.scanner.mark_limited();
                break;
            }
            if let Some((text, hidden)) = block.selectable_output() {
                picker.scan_visible(text, Some(&block.sequence), hidden);
                scanned += 1;
            } else {
                picker.scanner.mark_limited();
            }
        }
    }
    Ok(Snapshot {
        items: picker.items,
        limited: picker.scanner.limited(),
        scanned,
    })
}

struct Picker {
    items: Vec<Item>,
    scanner: Scanner,
}

impl Picker {
    fn new(limited: bool) -> Self {
        let mut scanner = Scanner::default();
        if limited {
            scanner.mark_limited();
        }
        Self {
            items: Vec::new(),
            scanner,
        }
    }

    fn scan(&mut self, text: &str, sequence: Option<&str>) {
        self.scan_visible(text, sequence, &[]);
    }

    fn scan_visible(
        &mut self,
        text: &str,
        sequence: Option<&str>,
        hidden: &[std::ops::Range<usize>],
    ) {
        self.scanner.scan(text, hidden.iter().cloned(), |item| {
            self.items.push(Item {
                value: item.value.to_string(),
                kind: item.kind,
                sequence: sequence.map(str::to_owned),
                path: PathProjection::new(item.kind, &item.value),
            });
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_copy_offsets_preserve_original_utf16_spelling() {
        for (value, path, name) in [
            ("./İ/🦀中.rs:5:9", "./İ/🦀中.rs", Some("🦀中.rs")),
            ("C:\\src\\𐐀.cs(7,2)", "C:\\src\\𐐀.cs", Some("𐐀.cs")),
            ("./a.rs#L1-L5", "./a.rs", Some("a.rs")),
            ("./a.rs:0", "./a.rs:0", Some("a.rs:0")),
            (
                "sandbox:/mnt/data/a#ref/a",
                "sandbox:/mnt/data/a#ref/a",
                Some("a"),
            ),
            ("./trailing/", "./trailing/", None),
            (r"\\server\share", r"\\server\share", None),
        ] {
            let projection = PathProjection::new("Path", value).unwrap();
            let units: Vec<_> = value.encode_utf16().collect();
            let slice = |(start, end)| String::from_utf16(&units[start..end]).unwrap();
            assert_eq!(slice((0, projection.end)), path, "{value}");
            assert_eq!(projection.name.map(slice).as_deref(), name, "{value}");
            if value.starts_with("sandbox:") {
                assert_eq!(projection.name.unwrap().0, "sandbox:/mnt/data/".len());
            }
        }
        assert_eq!(PathProjection::new("URL", "https://test.test/a:5"), None);
    }

    #[test]
    fn trace_locations_are_copied_with_their_original_paths() {
        let text = concat!(
            "  File \"/work/项目 甲/code.py\", line 14, in run\n",
            "    at parse (/work/a b.ts:14:2)\n",
            "  --> src/子 文件.rs:18:6\n",
            "./*️⃣.rs:8:7 ./1️⃣.rs:8:7\n",
        );
        let mut picker = Picker::new(false);
        picker.scan(text, Some("42"));
        assert_eq!(
            values(&picker),
            [
                "./*️⃣.rs:8:7",
                "./1️⃣.rs:8:7",
                "src/子 文件.rs:18:6",
                "/work/a b.ts:14:2",
                "/work/项目 甲/code.py:14",
            ]
        );
        assert!(picker
            .items
            .iter()
            .all(|item| item.kind == "Path" && item.sequence.as_deref() == Some("42")));
    }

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
        picker.scanner = Scanner::with_budget(text.len() - 3);
        picker.scan_visible(text, Some("7"), std::slice::from_ref(&(gap..gap + 4)));
        assert!(picker.scanner.limited());
        assert_eq!(values(&picker), ["./new", "./目录.rs:7"]);
        assert!(picker
            .items
            .iter()
            .all(|item| item.sequence.as_deref() == Some("7")));

        let mut picker = Picker::new(false);
        picker.scan_visible("./a    ./b\n./safe\n   ./z", Some("8"), &[3..7, 18..21]);
        assert_eq!(values(&picker), ["./safe"]);
        assert!(picker.scanner.limited());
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
        assert!(picker.scanner.limited());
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
            let padding =
                " ".repeat(jterm_core::artifact_uri::MAX_URI - link.len() - "./src".len());
            let line = format!("{link}{padding}./src中文.rs ./last");
            let mut picker = Picker::new(false);
            picker.scan(&line, None);
            assert_eq!(values(&picker), [target, "./src中文.rs", "./last"]);
            assert!(!picker.scanner.limited());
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
        assert!(picker.scanner.limited());
        let mut picker = Picker::new(false);
        picker.scan(
            &format!("https://test/{}a/b\n/tmp/end", "界".repeat(MAX_BYTES)),
            None,
        );
        picker.scan("https://earlier", Some("2"));
        assert_eq!(values(&picker), ["/tmp/end"]);
        assert!(picker.scanner.limited());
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
        assert!(picker.scanner.limited());
        let mut picker = Picker::new(false);
        picker.scan(&" ".repeat(MAX_BYTES - 4), None);
        picker.scan("ignored\n/ok\n", Some("2"));
        assert_eq!(values(&picker), ["/ok"]);
        assert!(picker.scanner.limited());
    }
}
