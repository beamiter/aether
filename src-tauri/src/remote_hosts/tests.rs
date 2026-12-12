use super::*;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

fn fixture() -> (tempfile::TempDir, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("remote-hosts.toml");
    (temp, path)
}

fn profile(mut fields: Value) -> Profile {
    fields
        .as_object_mut()
        .unwrap()
        .entry("host")
        .or_insert(json!("work"));
    serde_json::from_value(fields).unwrap()
}

fn request(path: &Path, body: Value) -> Result<Value, String> {
    let action: Action = serde_json::from_value(body).unwrap();
    execute(path, action).map(|response| serde_json::to_value(response).unwrap())
}

fn selection(path: &Path, index: usize) -> Selection {
    Selection {
        index,
        revision: store::read(path).unwrap().revision,
    }
}

#[test]
fn list_save_resolve_and_delete_use_the_reviewed_native_profile() {
    let (_temp, path) = fixture();
    let empty = request(&path, json!({"operation":"list"})).unwrap();
    assert_eq!(empty["limit"], 128);
    assert_eq!(empty["total"], 0);
    assert_eq!(empty["entries"], json!([]));
    assert!(!path.exists());
    let saved = request(&path, json!({
        "operation":"save", "revision":empty["revision"], "index":null,
        "profile":{"connection":"aether", "host":"2001:db8::1", "user":"dev", "ssh_args":["-p", "2200"]}
    })).unwrap();
    assert_eq!(saved["total"], 1);
    assert_ne!(saved["revision"], empty["revision"]);
    let resolved = request(
        &path,
        json!({
            "operation":"resolve", "selection":{"index":0, "revision":saved["revision"]}
        }),
    )
    .unwrap();
    assert_eq!(resolved, saved["entries"][0]);
    assert_eq!(resolved["files"], "ssh://dev@[2001:db8::1]:2200");
    assert_eq!(resolved["profile"]["connection"], "aether");
    // The helper route cannot be redirected into a plain remote shell tab.
    assert!(argv(&path, &selection(&path, 0)).is_err());
    let removed = request(
        &path,
        json!({
            "operation":"delete", "index":0, "revision":saved["revision"]
        }),
    )
    .unwrap();
    assert_eq!(removed["total"], 0);
    assert_eq!(removed["entries"], json!([]));
}

#[test]
fn actions_cannot_override_the_destination_or_omit_a_revision() {
    for action in [
        json!({"operation":"launch", "argv":["other"]}),
        json!({"operation":"delete", "index":0}),
        json!({"operation":"save", "profile":{"host":"work"}}),
        json!({"operation":"resolve","selection":{"index":0}}),
        json!({"operation":"resolve","selection":{"index":-1, "revision":"r"}}),
        json!({"operation":"resolve","selection":{"index":0, "revision":"r", "host":"other"}}),
        json!({"operation":"resolve","selection":{"index":0, "revision":"r"}, "argv":["other"]}),
    ] {
        assert!(
            serde_json::from_value::<Action>(action.clone()).is_err(),
            "{action}"
        );
    }
}

#[test]
fn sibling_tables_import_as_plain_ssh_or_docker_with_their_exact_argv() {
    let (_temp, path) = fixture();
    let text = r#"
[[remote_hosts]]
name = "工作"
host = "work"
user = "dev"
ssh_args = ["-p2222"]
session = "build-1"
[[remote_hosts]]
host = "build_box"
docker = true
remote_shell = "/bin/bash"
[[remote_hosts]]
host = "build_box"
docker = true
user = "1000:1000"
session = "build_2"
"#;
    fs::write(&path, text).unwrap();
    let library = request(&path, json!({"operation":"list"})).unwrap();
    let entries = &library["entries"];
    assert_eq!(entries[0]["profile"]["connection"], "jsh");
    assert_eq!(entries[0]["profile"]["deploy"], "off");
    assert_eq!(entries[0]["files"], "ssh://dev@work:2222");
    assert_eq!(entries[1]["files"], "build_box");
    assert!(entries[2]["files"].is_null());
    let command = |index| argv(&path, &selection(&path, index)).unwrap();
    assert_eq!(
        command(0),
        [
            "ssh",
            "-t",
            "-p2222",
            "--",
            "dev@work",
            "jsh --session build-1"
        ]
        .map(OsString::from)
    );
    assert_eq!(
        command(1),
        ["docker", "exec", "-it", "build_box", "/bin/bash"].map(OsString::from)
    );
    assert_eq!(
        command(2),
        [
            "docker",
            "exec",
            "-it",
            "-u",
            "1000:1000",
            "build_box",
            "jsh",
            "--session",
            "build_2"
        ]
        .map(OsString::from)
    );
    assert_eq!(fs::read_to_string(path).unwrap(), text);
}

#[test]
fn files_never_drops_extra_ssh_options_and_accepts_both_port_spellings() {
    for (fields, address) in [
        (json!({}), "work"),
        (json!({"user":"dev"}), "dev@work"),
        (json!({"ssh_args":["-p1"]}), "ssh://work:1"),
        (json!({"ssh_args":["-p","65535"]}), "ssh://work:65535"),
        (json!({"host":"::1", "ssh_args":["-p22"]}), "ssh://[::1]:22"),
    ] {
        assert_eq!(
            profile(fields).validate().unwrap().as_deref(),
            Some(address)
        );
    }
    let (_temp, path) = fixture();
    let args = [
        "-C",
        "-4",
        "-i",
        "/keys/work key",
        "-o",
        "IdentitiesOnly=yes",
        "-p",
        "2222",
    ];
    let p = profile(json!({"ssh_args":args}));
    assert_eq!(p.validate().unwrap(), None);
    let empty = selection(&path, 0);
    execute(
        &path,
        Action::Save {
            revision: empty.revision,
            index: None,
            profile: Box::new(p),
        },
    )
    .unwrap();
    let current = selection(&path, 0);
    assert!(resolve(&path, &current).unwrap().files.is_none());
    let expected: Vec<_> = ["ssh", "-t"]
        .into_iter()
        .chain(args)
        .chain(["--", "work", "jsh"])
        .map(OsString::from)
        .collect();
    assert_eq!(argv(&path, &current).unwrap(), expected);
}

#[test]
fn untrusted_ssh_options_and_ambiguous_ports_are_rejected() {
    for args in [
        json!(["-p"]),
        json!(["-p0"]),
        json!(["-p+22"]),
        json!(["-p65536"]),
        json!(["-p", "22 ", "-C"]),
        json!(["-p22", "-p", "22"]),
        json!(["-i"]),
        json!(["-i", "relative"]),
        json!(["-i", "/keys/%h"]),
        json!(["-i", "/keys/$USER"]),
        json!(["-o"]),
        json!(["-o", "StrictHostKeyChecking=no"]),
        json!(["-o", "ProxyCommand=other"]),
        json!(["-o", "HostName=other"]),
        json!(["-o", "ForwardAgent=yes"]),
        json!(["-F", "/tmp/config"]),
        json!(["-A"]),
        json!(["--", "other"]),
        json!(["other"]),
    ] {
        let p = profile(json!({"ssh_args":args}));
        assert!(p.validate().is_err(), "accepted {args}");
    }
}

#[test]
fn invalid_edits_do_not_create_configuration_or_downgrade_connections() {
    let (_temp, path) = fixture();
    let empty = selection(&path, 0);
    for fields in [
        json!({"host":""}),
        json!({"host":"-bad"}),
        json!({"host":"dev@work"}),
        json!({"host":"work:22"}),
        json!({"host":"work;other"}),
        json!({"host":"a".repeat(256)}),
        json!({"user":"-bad"}),
        json!({"user":"dev:group"}),
        json!({"name":"name\u{202e}hidden"}),
        json!({"session":"two words"}),
        json!({"session":"main", "remote_shell":"/bin/bash"}),
        json!({"remote_shell":"jsh;other"}),
        json!({"remote_shell":"$(other)"}),
        json!({"remote_shell":"-c"}),
        json!({"docker":true, "user":"a:b:c"}),
        json!({"docker":true, "host":"_bad"}),
        json!({"docker":true, "ssh_args":["-p22"]}),
        json!({"connection":"unknown"}),
        json!({"connection":"aether", "remote_shell":"bash"}),
        json!({"connection":"aether", "session":"main"}),
        json!({"connection":"aether", "docker":true}),
        json!({"connection":"aether", "ssh_args":["-C"]}),
        json!({"connection":"aether", "deploy":"incognito"}),
        json!({"deploy":"unknown"}),
        json!({"deploy":"incognito", "ssh_args":["-i", "/keys/work key"]}),
        json!({"deploy":"persist", "ssh_args":["-i", "/keys/*"]}),
        json!({"deploy":"persist", "remote_shell":"bash"}),
        json!({"deploy":"persist", "deploy_artifact":"relative"}),
        json!({"deploy_artifact":"/bundle"}),
    ] {
        let action = Action::Save {
            revision: empty.revision.clone(),
            index: None,
            profile: Box::new(profile(fields.clone())),
        };
        assert!(execute(&path, action).is_err(), "accepted {fields}");
        assert!(!path.exists());
    }
}

#[test]
fn deployment_arguments_preserve_privacy_mode_without_publishing_a_launcher() {
    for mode in ["incognito", "persist"] {
        let p = profile(json!({
            "user":"dev", "deploy":mode, "session":"main", "deploy_artifact":"/local/jsh",
            "ssh_args":["-p", "2200"]
        }));
        p.validate().unwrap();
        let args = deployment_command(&p.config(), Path::new("/test/launcher"));
        let mut expected = vec!["/bin/sh", "/test/launcher", "--fallback", "fail"];
        if mode == "incognito" {
            expected.push("--no-rc");
        }
        let mode = format!("--{mode}");
        expected.extend([
            mode.as_str(),
            "--session",
            "main",
            "--artifact",
            "/local/jsh",
            "dev@work",
            "--",
            "-p",
            "2200",
        ]);
        assert_eq!(args, expected);
    }
}

#[test]
fn invalid_imports_cannot_launch_but_ordinary_errors_can_be_repaired_in_place() {
    let (_temp, path) = fixture();
    let text = r#"
[[remote_hosts]]
host = 42
[[remote_hosts]]
host = "example"
name = "hidden\u202etext"
[[remote_hosts]]
host = "example"
ssh_args = ["-o", "ProxyCommand=other"]
[[remote_hosts]]
host = "work"
"#;
    fs::write(&path, text).unwrap();
    let library = request(&path, json!({"operation":"list"})).unwrap();
    let entries = &library["entries"];
    assert!(entries[0]["profile"].is_null());
    assert!(entries[1]["profile"].is_null());
    assert_eq!(entries[2]["profile"]["host"], "example");
    for index in 0..3 {
        assert!(entries[index]["issue"].is_string());
        assert!(entries[index]["files"].is_null());
        let current = selection(&path, index);
        assert!(resolve(&path, &current).is_err());
        assert!(argv(&path, &current).is_err());
    }
    assert!(argv(&path, &selection(&path, 3)).is_ok());
    assert!(resolve(&path, &selection(&path, 4)).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), text);
    let repaired = request(
        &path,
        json!({
            "operation":"save", "index":2, "revision":library["revision"],
            "profile":{"host":"corrected"}
        }),
    )
    .unwrap();
    assert_eq!(repaired["total"], 4);
    assert_eq!(repaired["entries"][2]["files"], "corrected");
    assert!(argv(&path, &selection(&path, 2)).is_ok());
}

#[test]
fn a_changed_target_requires_review_before_resolve_or_launch() {
    let (_temp, path) = fixture();
    fs::write(&path, "[[remote_hosts]]\nhost = 'first'\n").unwrap();
    let reviewed = selection(&path, 0);
    fs::write(&path, "[[remote_hosts]]\nhost = 'second'\n").unwrap();
    assert!(matches!(resolve(&path, &reviewed), Err(error) if error == STALE));
    assert_eq!(argv(&path, &reviewed).unwrap_err(), STALE);
    let current = selection(&path, 0);
    assert_eq!(
        resolve(&path, &current).unwrap().files.as_deref(),
        Some("second")
    );
}

#[test]
fn excess_hosts_stay_visible_for_cleanup_but_cannot_connect_until_in_range() {
    let (_temp, path) = fixture();
    let text =
        "[[remote_hosts]]\nhost = 'work'\n".repeat(128) + "[[remote_hosts]]\nhost = 'overflow'\n";
    fs::write(&path, text).unwrap();
    let library = request(&path, json!({"operation":"list"})).unwrap();
    assert_eq!(library["total"], 129);
    assert!(library["entries"][128]["issue"].is_string());
    assert!(library["entries"][128]["files"].is_null());
    assert_eq!(library["entries"][128]["profile"]["host"], "overflow");
    assert!(argv(&path, &selection(&path, 127)).is_ok());
    let overflow = selection(&path, 128);
    assert!(resolve(&path, &overflow).is_err());
    assert!(argv(&path, &overflow).is_err());
    let reduced = request(
        &path,
        json!({
            "operation":"delete", "revision":overflow.revision, "index":0
        }),
    )
    .unwrap();
    assert_eq!(reduced["entries"][127]["files"], "overflow");
    assert!(argv(&path, &selection(&path, 127)).is_ok());
}

#[test]
fn explicit_artifact_must_be_an_executable_binary_before_transport() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let (temp, path) = fixture();
    fs::write(&path, "not a binary").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(check_artifact(&path).is_err());
    let binary = std::env::current_exe().unwrap();
    check_artifact(&binary).unwrap();
    let link = temp.path().join("link");
    symlink(&binary, &link).unwrap();
    assert!(check_artifact(&link).is_err());
    assert!(check_artifact(temp.path()).is_err());
}
