#![cfg(target_os = "linux")]
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};
const HOST: &str = env!("CARGO_BIN_EXE_aether-terminal-host");
struct Host {
    dir: tempfile::TempDir,
    child: Child,
    id: String,
}
impl Host {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
        let child = Command::new(HOST)
            .arg("serve")
            .arg(dir.path().join("owner.sock"))
            .stdin(Stdio::null())
            .spawn()
            .unwrap();
        let mut host = Self {
            dir,
            child,
            id: String::new(),
        };
        wait(|| host.socket().exists());
        let caps = host
            .raw(json!({"kind":"identify"}), None, u32::MAX)
            .unwrap();
        assert_eq!(caps["projected_history_version"], 1);
        assert_eq!(caps["projected_history_relay_version"], 1);
        assert_eq!(caps["history_navigation_version"], 1);
        assert_eq!(caps["history_navigation_relay_version"], 1);
        host.id = caps["instance"].as_str().unwrap().into();
        host
    }
    fn socket(&self) -> PathBuf {
        self.dir.path().join("owner.sock")
    }
    fn raw(&self, command: Value, identity: Option<&str>, request: u32) -> Result<Value, String> {
        let mut relay = Command::new(HOST)
            .arg("stdio")
            .arg(self.socket())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut record = json!({"protocol":1,"request":request,"command":command});
        if let Some(id) = identity {
            record["host"] = id.into();
        }
        let mut stdin = relay.stdin.take().unwrap();
        serde_json::to_writer(&mut stdin, &record).unwrap();
        stdin.write_all(b"\n").unwrap();
        drop(stdin);
        let output = relay.wait_with_output().unwrap();
        assert!(output.status.success());
        let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
        if let Some(error) = reply["result"]["Err"].as_str() {
            Err(error.into())
        } else {
            Ok(reply["result"]["Ok"].clone())
        }
    }
    fn call(&self, command: Value) -> Value {
        self.raw(command, Some(&self.id), 1).unwrap()
    }
    fn projected(&self, owner: &Value, offset: usize, anchor: Option<Value>) -> Value {
        let text=self.call(json!({"kind":"history_projected","owner":owner,"offset":offset,"frameVersion":8,"compactOffsets":true,"anchor":anchor}));
        serde_json::from_str(text.as_str().unwrap()).unwrap()
    }
}
impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
fn wait(mut ready: impl FnMut() -> bool) {
    let until = Instant::now() + Duration::from_secs(10);
    while !ready() {
        assert!(Instant::now() < until, "history fixture timeout");
        std::thread::sleep(Duration::from_millis(5));
    }
}
fn utf16_slice(text: &str, start: usize, end: usize) -> String {
    String::from_utf16(&text.encode_utf16().collect::<Vec<_>>()[start..end]).unwrap()
}

#[test]
fn real_owner_projects_beyond_legacy_cutoff_and_finds_copies_and_retires_exact_sources() {
    let host = Host::new();
    let owner = host.call(json!({"kind":"open","rows":8,"cols":48}));
    let script = host.dir.path().join("archive.py");
    fs::write(&script,"import sys\nfor i in range(1400): print('ROW%04d 雪 é 🙂'%i)\nprint('ARCHIVE-DONE')\nprint('\\n'*32)\nsys.stdout.flush()\n").unwrap();
    let command = format!("/usr/bin/python3 '{}'\n", script.display());
    host.call(json!({"kind":"write","owner":owner,"bytes":command.as_bytes()}));
    wait(|| {
        host.projected(&owner, 0, None)["text"]
            .as_str()
            .unwrap()
            .contains("ARCHIVE-DONE")
    });
    let latest = host.projected(&owner, 0, None);
    assert!(latest["total_rows"].as_u64().unwrap() > 1024);
    let legacy = host.call(json!({"kind":"history","owner":owner,"offset":1024}));
    assert_eq!(legacy["total_rows"], 1024);
    assert!(legacy["offset"].as_u64().unwrap() <= 896);
    let old = host.projected(&owner, 1100, None);
    let anchor = old["rows"][0]["source"].clone();
    let text = old["text"].as_str().unwrap();
    let first = text.split('\n').next().unwrap();
    let width = first
        .chars()
        .filter(|ch| *ch != '\u{301}')
        .map(|ch| if matches!(ch, '雪' | '🙂') { 2 } else { 1 })
        .sum::<usize>();
    let selection = json!({"anchor":anchor,"columns":old["cols"],"start_row":0,"start_col":0,"end_row":0,"end_col":width,"expected":first});
    let copied = host.call(json!({"kind":"history_copy","owner":owner,"selection":selection}));
    assert_eq!(copied["text"], first);
    assert_eq!(copied["owner"], owner);
    let mut wrong_source = selection.clone();
    wrong_source["anchor"]["column"] = 1.into();
    assert!(host
        .raw(
            json!({"kind":"history_copy","owner":owner,"selection":wrong_source}),
            Some(&host.id),
            7
        )
        .unwrap_err()
        .contains("source changed"));
    assert!(host
        .raw(
            json!({"kind":"history_projected","owner":owner,"offset":0,"frame_version":8}),
            None,
            3
        )
        .is_err());
    let status = host.call(json!({"kind":"status","owner":owner}));
    assert_eq!(status["projected_history_version"], 1);
    assert!(status["history_oldest_row"].is_string());
    let mut hit = Value::Null;
    wait(|| {
        hit=host.call(json!({"kind":"search_history","owner":owner,"frame_version":8,"compact_offsets":true,
        "search":{"id":1,"query":"row0000.*雪","restart":hit.is_null(),"regex":true,"match_case":false}}));
        hit["kind"] != "more"
    });
    assert_eq!(hit["kind"], "match");
    assert!(hit["snapshot"]["offset"].as_u64().unwrap() > 1024);
    let expected = utf16_slice(
        hit["snapshot"]["text"].as_str().unwrap(),
        hit["start"].as_u64().unwrap() as usize,
        hit["end"].as_u64().unwrap() as usize,
    );
    let search_copy = json!({"search_id":1,"position":hit["position"],"revision":hit["snapshot"]["revision"],
        "start":hit["start"],"end":hit["end"],"expected_sha256":format!("{:x}",Sha256::digest(expected.as_bytes()))});
    assert_eq!(
        host.call(json!({"kind":"history_copy","owner":owner,"selection":search_copy}))["text"],
        expected
    );
    let mut wrong = search_copy.clone();
    wrong["expected_sha256"] = "0".repeat(64).into();
    assert!(host
        .raw(
            json!({"kind":"history_copy","owner":owner,"selection":wrong}),
            Some(&host.id),
            4
        )
        .unwrap_err()
        .contains("changed"));
    host.call(json!({"kind":"write","owner":owner,"bytes":"printf 'APPENDED\\n\\n\\n\\n\\n\\n\\n\\n\\n\\n'\n".as_bytes()}));
    wait(|| {
        host.projected(&owner, 0, None)["text"]
            .as_str()
            .unwrap()
            .contains("APPENDED")
    });
    assert_eq!(
        host.call(json!({"kind":"history_copy","owner":owner,"selection":selection}))["text"],
        first
    );
    assert_eq!(
        host.call(json!({"kind":"history_copy","owner":owner,"selection":search_copy}))["text"],
        expected
    );
    // The current stdio relay must preserve omitted false `pending` and the
    // desktop's typed response decoder must accept it before the older hit.
    let mut literal = Value::Null;
    let mut omitted_more = false;
    let query = "ROW0000 雪 é 🙂";
    wait(|| {
        literal=host.call(json!({"kind":"search_history","owner":owner,"frame_version":8,"compact_offsets":true,
            "search":{"id":2,"query":query,"restart":literal.is_null(),"regex":false,"match_case":true}}));
        let _: tauri_terminal_frame_bridge::history_search::HistorySearchResponse =
            serde_json::from_value(literal.clone()).unwrap();
        if literal["kind"] == "more" && literal.get("pending").is_none() {
            omitted_more = true;
        }
        literal["kind"] != "more"
    });
    assert!(omitted_more, "literal search never crossed an older window");
    assert_eq!(literal["kind"], "match");
    let literal_text = utf16_slice(
        literal["snapshot"]["text"].as_str().unwrap(),
        literal["start"].as_u64().unwrap() as usize,
        literal["end"].as_u64().unwrap() as usize,
    );
    assert_eq!(literal_text, query);
    let literal_copy = json!({"search_id":2,"position":literal["position"],"revision":literal["snapshot"]["revision"],
        "start":literal["start"],"end":literal["end"],"expected":query});
    assert_eq!(
        host.call(json!({"kind":"history_copy","owner":owner,"selection":literal_copy}))["text"],
        query
    );
    let mut newest = Value::Null;
    let common = "雪 é 🙂";
    wait(|| {
        newest=host.call(json!({"kind":"search_history","owner":owner,"frame_version":8,"compact_offsets":true,
        "search":{"id":3,"query":common,"restart":newest.is_null(),"regex":false,"match_case":true}}));
        let _: tauri_terminal_frame_bridge::history_search::HistorySearchResponse =
            serde_json::from_value(newest.clone()).unwrap();
        newest["kind"] != "more"
    });
    assert_eq!(newest["kind"], "match");
    assert_eq!(newest["position"], 1);
    let older = host.call(
        json!({"kind":"search_history","owner":owner,"frame_version":8,"compact_offsets":true,
        "search":{"id":3,"query":common,"restart":false,"regex":false,"match_case":true}}),
    );
    let _: tauri_terminal_frame_bridge::history_search::HistorySearchResponse =
        serde_json::from_value(older.clone()).unwrap();
    assert_eq!(older["kind"], "match");
    assert_eq!(older["position"], 2);
    let newer=host.call(json!({"kind":"search_history","owner":owner,"frame_version":8,"compact_offsets":true,
        "search":{"id":3,"query":common,"restart":false,"direction":"newer","regex":false,"match_case":true}}));
    let _: tauri_terminal_frame_bridge::history_search::HistorySearchResponse =
        serde_json::from_value(newer.clone()).unwrap();
    assert_eq!(newer["kind"], "match");
    assert_eq!(newer["position"], 1);
    assert_eq!(
        (newer["start"].clone(), newer["end"].clone()),
        (newest["start"].clone(), newest["end"].clone())
    );
    let newest_copy = json!({"search_id":3,"position":1,"revision":newer["snapshot"]["revision"],
        "start":newer["start"],"end":newer["end"],"expected":common});
    assert_eq!(
        host.call(json!({"kind":"history_copy","owner":owner,"selection":newest_copy}))["text"],
        common
    );
    let reused = host.call(
        json!({"kind":"search_history","owner":owner,"frame_version":8,"compact_offsets":true,
        "search":{"id":3,"query":common,"restart":false,"reuse_page":newer["page_id"]}}),
    );
    let _: tauri_terminal_frame_bridge::history_search::HistorySearchResponse =
        serde_json::from_value(reused.clone()).unwrap();
    assert_eq!(reused["kind"], "page_match");
    assert_eq!(reused["owner"], owner);
    assert_eq!(reused["page_id"], newer["page_id"]);
    assert!(reused.get("projection").is_none() && reused.get("snapshot").is_none());
    assert_eq!(reused["position"], 2);
    assert_eq!(reused["start"], older["start"]);
    assert_eq!(reused["end"], older["end"]);
    let copied = json!({"search_id":3,"position":2,"revision":newer["snapshot"]["revision"],
        "start":reused["start"],"end":reused["end"],"expected":common});
    assert_eq!(
        host.call(json!({"kind":"history_copy","owner":owner,"selection":copied}))["text"],
        common
    );
    // Keep the original position active for the owner rotation check below.
    let restored=host.call(json!({"kind":"search_history","owner":owner,"frame_version":8,"compact_offsets":true,
        "search":{"id":3,"query":common,"restart":false,"direction":"newer","reuse_page":reused["page_id"]}}));
    assert_eq!(restored["kind"], "page_match");
    assert_eq!(restored["position"], 1);
    assert_eq!(newest["can_seek"], true);
    let mut edge = Value::Null;
    wait(|| {
        edge=host.call(json!({"kind":"search_history","owner":owner,"frame_version":8,"compact_offsets":true,
            "search":{"id":3,"query":common,"restart":false,"direction":"oldest","reuse_page":restored["page_id"]}}));
        edge["kind"] != "more"
    });
    assert_eq!(edge["kind"], "match");
    assert_eq!(edge["position"], 1400);
    assert_eq!(edge["found"], 1400);
    assert_eq!(edge["complete"], true);
    assert!(edge["snapshot"]["text"]
        .as_str()
        .unwrap()
        .contains("ROW0000"));
    let copy_edge = json!({"search_id":3,"position":1400,"revision":edge["snapshot"]["revision"],
        "start":edge["start"],"end":edge["end"],"expected":common});
    assert_eq!(
        host.call(json!({"kind":"history_copy","owner":owner,"selection":copy_edge}))["text"],
        common
    );
    let latest=host.call(json!({"kind":"search_history","owner":owner,"frame_version":8,"compact_offsets":true,
        "search":{"id":3,"query":common,"restart":false,"direction":"newest","reuse_page":edge["page_id"]}}));
    assert_eq!(latest["kind"], "match");
    assert_eq!(latest["position"], 1);
    assert_eq!(latest["found"], 1400);
    assert_eq!(latest["complete"], true);
    assert_eq!(
        host.call(json!({"kind":"history_copy","owner":owner,"selection":newest_copy}))["text"],
        common
    );
    host.call(json!({"kind":"resize","owner":owner,"rows":8,"cols":256}));
    let large_script = host.dir.path().join("large.py");
    fs::write(&large_script,"import sys\nfor _ in range(200): print('x'*210)\nprint('LARGE-DONE')\nprint('\\n'*32)\nsys.stdout.flush()\n").unwrap();
    let command = format!("/usr/bin/python3 '{}'\n", large_script.display());
    host.call(json!({"kind":"write","owner":owner,"bytes":command.as_bytes()}));
    wait(|| {
        host.projected(&owner, 0, None)["text"]
            .as_str()
            .unwrap()
            .contains("LARGE-DONE")
    });
    let large = host.projected(&owner, 0, None);
    let large_text = large["text"].as_str().unwrap();
    assert!(large_text.len() > 16384);
    let large_copy = json!({"anchor":large["rows"][0]["source"],"columns":large["cols"],"start_row":0,"start_col":0,
        "end_row":large["rows"].as_array().unwrap().len(),"end_col":0,"expected_sha256":format!("{:x}",Sha256::digest(large_text.as_bytes()))});
    assert_eq!(
        host.call(json!({"kind":"history_copy","owner":owner,"selection":large_copy}))["text"],
        large_text
    );
    let resumed = host.call(json!({"kind":"recover","owner":owner}));
    let next = resumed["owner"].clone();
    assert!(host
        .raw(
            json!({"kind":"history_copy","owner":owner,"selection":selection}),
            Some(&host.id),
            5
        )
        .is_err());
    let expired_search = newest_copy.clone();
    assert!(host
        .raw(
            json!({"kind":"history_copy","owner":next,"selection":expired_search}),
            Some(&host.id),
            6
        )
        .is_err());
    let readonly = host
        .call(json!({"kind":"attach_read_only","session":next["session"],"epoch":next["epoch"]}));
    let reader = readonly["owner"].clone();
    assert_eq!(host.projected(&reader, 0, None)["owner"], reader);
    assert!(host
        .raw(
            json!({"kind":"write","owner":reader,"bytes":[120]}),
            Some(&host.id),
            8
        )
        .is_err());
    host.call(json!({"kind":"close_guarded","owner":reader,"confirmed":true}));
}
