use super::*;
use std::os::unix::fs::PermissionsExt;

fn local() -> Desktop {
    Desktop {
        backend: Backend::Ollama,
        port: Some(11434),
        model: "local-model".into(),
        temperature: Some(0.25),
        ..Desktop::default()
    }
}

#[test]
fn only_an_explicit_provider_or_an_enabled_private_profile_can_send() {
    assert!(matches!(
        initial(true, Some("ollama".into()), || unreachable!()),
        Err(OFF)
    ));
    assert!(matches!(
        initial(false, Some(" oLLama ".into()), || unreachable!()),
        Ok(Source::Environment(Provider::Ollama))
    ));
    for bad in [" ", "unsupported"] {
        assert!(initial(false, Some(bad.into()), || unreachable!()).is_err());
    }
    let disabled = Active {
        source: initial(false, None, || Ok(Desktop::default())),
        version: Uuid::new_v4(),
    };
    assert!(disabled.target().provider.is_none());
    assert!(matches!(
        disabled.clone().client(disabled.version),
        Err(OFF)
    ));
    let enabled = Active {
        source: initial(false, None, || Ok(local())),
        version: Uuid::new_v4(),
    };
    assert!(matches!(
        enabled.clone().client(disabled.version),
        Err(STALE)
    ));
    assert!(enabled.clone().client(enabled.version).is_ok());
}

#[test]
fn local_backends_are_loopback_only_and_cannot_use_cloud_credentials() {
    let mut profile = local();
    for (backend, expected) in [
        (Backend::Ollama, "http://127.0.0.1:11434"),
        (Backend::LocalOpenai, "http://127.0.0.1:11434/v1"),
    ] {
        profile.backend = backend;
        let client = profile.client().unwrap();
        assert_eq!(client.base_url, expected);
        assert_eq!(client.model, "local-model");
        assert!(client.redact_secrets && client.api_key.is_none());
        assert_eq!(client.temperature, Some(0.25));
    }
    profile.key_file = Some("/unused".into());
    assert!(profile.validate().is_err());
    profile.key_file = None;
    profile.port = Some(0);
    assert!(profile.validate().is_err());
}

#[test]
fn saving_a_cloud_profile_never_serializes_key_contents_or_returns_a_path_to_the_webview() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("config/ai.json");
    std::fs::set_permissions(folder.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let key = folder.path().join("isolated.key");
    let profile = Desktop {
        backend: Backend::Anthropic,
        key_file: Some(key.clone()),
        ..Desktop::default()
    };
    // Loading the metadata of an existing profile needs no key.
    assert!(profile.validate().is_ok());
    assert!(matches!(profile.client(), Err(KEY)));
    write_atomic_private(&key, b"synthetic-fixture-key\r\n").unwrap();
    write(&path, &Desktop::default(), &profile).unwrap();
    let client = read(&path).unwrap().client().unwrap();
    assert_eq!(client.api_key.as_deref(), Some("synthetic-fixture-key"));
    assert_eq!(
        client.base_url,
        Provider::Anthropic.default_base_url().trim_end_matches('/')
    );
    assert!(client.redact_secrets);
    assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
    assert!(!std::fs::read_to_string(&path)
        .unwrap()
        .contains("synthetic-fixture"));
    let target = Active {
        source: Ok(Source::Saved(profile.clone())),
        version: Uuid::new_v4(),
    }
    .target();
    let receipt = serde_json::to_value(target).unwrap();
    assert_eq!(receipt.as_object().unwrap().len(), 2);
    assert_eq!(receipt["provider"], "Anthropic");
    assert!(receipt["provider_version"].is_string());
    for invalid in [
        b"one\ntwo\n".as_slice(),
        b"one\n\n",
        b" ",
        b" value",
        b"\0",
        b"",
    ] {
        write_atomic_private(&key, invalid).unwrap();
        assert!(matches!(profile.client(), Err(KEY)));
    }
    write_atomic_private(&key, b"test").unwrap();
    std::fs::set_permissions(&key, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(matches!(profile.client(), Err(KEY)));
    // Disabling does not require access to the old key and does not delete it.
    write(&path, &profile, &Desktop::default()).unwrap();
    assert_eq!(std::fs::read_to_string(key).unwrap(), "test");
    assert!(!std::fs::read_to_string(path)
        .unwrap()
        .contains("isolated.key"));
}

#[test]
fn bad_profiles_are_never_silently_overwritten() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("private/ai.json");
    let original = read(&path).unwrap();
    write(&path, &original, &local()).unwrap();
    assert!(matches!(write(&path, &original, &original), Err(STALE)));
    for (field, value) in [
        ("base_url", serde_json::json!("https://example.invalid")),
        ("api_key", serde_json::json!("unsuitable")),
        ("max_tokens", serde_json::json!(33)),
        ("temperature", serde_json::json!(8)),
        ("model", serde_json::json!("model\u{202e}")),
    ] {
        let mut bad = serde_json::to_value(local()).unwrap();
        bad[field] = value;
        let encoded = serde_json::to_vec(&bad).unwrap();
        write_atomic_private(&path, &encoded).unwrap();
        assert!(read(&path).is_err());
        assert!(write(&path, &original, &original).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), encoded);
    }
}
