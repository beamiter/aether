//! Additional conservative display filtering for opt-in command previews.
//! A preview is still untrusted and must be reviewed before sharing.
use regex::Regex;
use std::sync::LazyLock;

pub(crate) fn redact_output(text: &str) -> String {
    // Cover generic assignments without depending on a recognized provider
    // prefix or token length. Hide the remainder of the line, including quoted
    // values containing spaces. Apply the shared filter before local clipping.
    static ASSIGNMENT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?im)(^|[\s?&,{;])((?:["']?(?:[a-z0-9._-]+[_-])?(?:token|password|passwd|secret|api[_-]?key|authorization|cookie)["']?)[ \t]*[:=])[^\n]*"#)
            .expect("static preview assignment pattern")
    });
    let filtered = jterm_core::redact::redact_secrets(text);
    ASSIGNMENT
        .replace_all(&filtered, "$1$2 [redacted]")
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn masks_full_assignment_lines_without_hiding_ordinary_diagnostics() {
        for assignment in [
            "token=example",
            "export SERVICE_API_KEY='example value'",
            r#"{"password": "example value"}"#,
            "https://example.invalid/?access_token=example",
            "secret: example",
        ] {
            let filtered = redact_output(&format!("first\n{assignment}\nlast"));
            assert!(!filtered.contains("example value"));
            assert!(!filtered.contains("=example"));
            assert!(filtered.contains("[redacted]") && filtered.ends_with("\nlast"));
        }
        assert_eq!(
            redact_output("missing token in source\nfile.rs:45: error"),
            "missing token in source\nfile.rs:45: error"
        );
    }
}
