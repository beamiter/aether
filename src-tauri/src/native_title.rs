//! Reflect the public local editor label in the desktop window switcher.
//! The page owns tab privacy and focus. No new IPC or shell actions are involved.
use crate::cli::LaunchOptions;
use gtk::prelude::*;
use webkit2gtk::{WebView, WebViewExt};

fn window_title(title: &str) -> &str {
    let Some(label) = title.strip_prefix("Aether · ") else {
        return "Aether";
    };
    if label == "JVide" || crate::jvide_title::shell(label).is_some() {
        return title;
    }
    let Some((_, name)) = crate::jvide_title::parts(label) else {
        return "Aether";
    };
    if !crate::jvide_title::public_file(name) {
        return "Aether";
    }
    title
}

pub(crate) fn install(view: &WebView, launch: &LaunchOptions) {
    if launch.safe_mode
        || launch.title.is_some()
        || launch.ide.is_some()
        || launch.execute.is_some()
    {
        return;
    }
    view.connect_title_notify(|view| {
        let Some(window) = view
            .toplevel()
            .and_then(|widget| widget.downcast::<gtk::Window>().ok())
        else {
            return;
        };
        let trusted = view
            .uri()
            .and_then(|uri| tauri::Url::parse(&uri).ok())
            .is_some_and(|uri| uri.scheme() == "tauri" && uri.host_str() == Some("localhost"));
        let title = WebViewExt::title(view).unwrap_or_default();
        let title = if trusted {
            window_title(&title)
        } else {
            "Aether"
        };
        if window.title().as_deref() != Some(title) {
            window.set_title(title);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_bounded_editor_titles_reach_the_desktop() {
        for accepted in [
            "Aether · JVide",
            "Aether · JVide [SH]",
            "Aether · JVide [SH*]",
            "Aether · JVide · 结算.py",
            "Aether · JVide [+] · 结算.py",
            "Aether · JVide [*] · 结算.py",
            "Aether · JVide [RO] · 结算.py",
            "Aether · JVide [E] · 结算.py",
            "Aether · JVide [W] · 结算.py",
            "Aether · JVide [E+] · 结算.py",
            "Aether · JVide [E*] · 结算.py",
            "Aether · JVide [W+] · 结算.py",
            "Aether · JVide [W*] · 结算.py",
        ] {
            assert_eq!(window_title(accepted), accepted);
        }
        for rejected in [
            "Aether · Shell",
            "Aether · JVide [SH] · file.rs",
            "Aether · JVide [SH*] /tmp",
            "Aether · JVide [SH*] ",
            "Aether · JVide [sh]",
            "Aether · JVide · ",
            "Aether · JVide · ../src/main.rs",
            "Aether · JVide · .env",
            "Aether · JVide [+] · id_ed25519",
            "Aether · JVide [*] · credentials",
            "Aether · JVide [RO] · client.key",
            "Aether · JVide [RO] · dir/name",
            "Aether · JVide [RO] · a\u{200b}.rs",
            "Aether · JVide [E] · .env",
            "Aether · JVide [E+] · .env",
            "Aether · JVide [W*] · cert.pem",
            "Aether · JVide [E*] · ../secret",
            "Aether · JVide [W+] · a\u{200b}.rs",
            "Aether · JVide [W**] · file.rs",
            "Aether · JVide [W] · cert.pem",
            "Aether · JVide [E] · ../secret",
            "Aether · JVide [W] · a\u{200b}.rs",
            "Aether · JVide [e] · file.rs",
            "Aether · JVide [W] [E] · file.rs",
            "Aether · JVide · work.PEM",
            "Aether · JVide · login\u{202e}txt",
            "Aether · JVide · hello\u{200b}World",
            "Aether · JVide · hello\nWorld",
            &format!("Aether · JVide · {}", "文".repeat(49)),
        ] {
            assert_eq!(window_title(rejected), "Aether");
        }
    }
}
