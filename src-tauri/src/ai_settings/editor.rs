use super::{Backend, Desktop, INVALID};
use gtk::{prelude::*, ResponseType};
use std::{
    cell::Cell,
    path::{Path, PathBuf},
};

const BACKENDS: [Backend; 5] = [
    Backend::Disabled,
    Backend::Ollama,
    Backend::LocalOpenai,
    Backend::Openai,
    Backend::Anthropic,
];

#[derive(Clone)]
struct Inputs {
    model: gtk::Entry,
    port: gtk::Entry,
    file: KeyFile,
    tokens: gtk::Entry,
    temperature: gtk::Entry,
    note: gtk::Label,
}

// GTK 3 aborts the process while drawing the chooser's built-in icons
// without a MIME database (e.g. minimal desktops or isolated XDG roots).
// A plain native path field works there, including with keyboard-only input.
#[derive(Clone)]
enum KeyFile {
    Chooser(gtk::FileChooserButton),
    Path(gtk::Entry),
}

impl KeyFile {
    fn new() -> Self {
        if gtk::gio::content_type_guess(Some("icon.png"), b"\x89PNG\r\n\x1a\n")
            .0
            .as_str()
            != "image/png"
        {
            let entry = gtk::Entry::new();
            entry.set_placeholder_text(Some("Absolute file path"));
            return Self::Path(entry);
        }
        let button =
            gtk::FileChooserButton::new("Choose AI key file", gtk::FileChooserAction::Open);
        button.set_local_only(true);
        button.set_width_chars(22);
        Self::Chooser(button)
    }

    fn widget(&self) -> &gtk::Widget {
        match self {
            Self::Chooser(button) => button.upcast_ref(),
            Self::Path(entry) => entry.upcast_ref(),
        }
    }

    fn set(&self, path: Option<&Path>) {
        match self {
            Self::Chooser(button) => {
                button.unselect_all();
                if let Some(path) = path {
                    button.set_filename(path);
                }
            }
            Self::Path(entry) => entry.set_text(path.and_then(Path::to_str).unwrap_or_default()),
        }
    }

    fn filename(&self) -> Option<PathBuf> {
        match self {
            Self::Chooser(button) => button.filename(),
            Self::Path(entry) => Some(PathBuf::from(entry.text().as_str())),
        }
    }
}

fn label(text: &str) -> gtk::Label {
    let result = gtk::Label::new(Some(text));
    result.set_xalign(0.);
    result.set_line_wrap(true);
    result.set_max_width_chars(55);
    result
}

fn selected(combo: &gtk::ComboBoxText) -> Backend {
    combo
        .active()
        .and_then(|index| BACKENDS.get(index as usize).copied())
        .unwrap_or_default()
}

impl Inputs {
    fn select(&self, backend: Backend, saved: &Desktop) {
        let provider = backend.provider();
        let local = backend.port();
        self.model.set_sensitive(provider.is_some());
        self.tokens.set_sensitive(provider.is_some());
        self.temperature.set_sensitive(provider.is_some());
        self.port.set_sensitive(local.is_some());
        self.file
            .widget()
            .set_sensitive(local.is_none() && provider.is_some());
        self.model
            .set_placeholder_text(provider.map(|p| p.default_model()));
        // A cloud credential must never follow a change of destination.
        if backend == saved.backend {
            self.model.set_text(&saved.model);
            self.file.set(saved.key_file.as_deref());
        } else {
            self.model.set_text("");
            self.file.set(None);
        }
        let port = if backend == saved.backend {
            saved.port
        } else {
            local
        };
        self.port
            .set_text(&port.map(|p| p.to_string()).unwrap_or_default());
        self.note.set_text(&match provider {
            None => "You can still write drafts and use local command corrections.".into(),
            Some(_) if local.is_some() => "Uses 127.0.0.1 only. No API key will be sent.".into(),
            Some(provider) => format!(
                "{} · Select a private key file for this service. Aether saves only its path.",
                provider.default_base_url()
            ),
        });
    }

    fn values(&self, backend: Backend) -> Result<Desktop, &'static str> {
        if backend == Backend::Disabled {
            return Ok(Desktop::default());
        }
        let local = backend.port().is_some();
        let temperature = self.temperature.text();
        let values = Desktop {
            backend,
            model: self.model.text().to_string(),
            port: if local {
                Some(
                    self.port
                        .text()
                        .parse()
                        .map_err(|_| "Enter a port between 1 and 65535.")?,
                )
            } else {
                None
            },
            key_file: if local { None } else { self.file.filename() },
            max_tokens: self.tokens.text().parse().map_err(|_| INVALID)?,
            temperature: if temperature.is_empty() {
                None
            } else {
                Some(temperature.parse().map_err(|_| INVALID)?)
            },
        };
        values.validate()?;
        Ok(values)
    }
}

pub(super) async fn choose<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    saved: Desktop,
) -> Result<Option<Desktop>, String> {
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let Ok(parent) = target.gtk_window() else {
                return;
            };
            show(&parent, saved, sender);
        })
        .map_err(|_| "Cannot open AI settings.")?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "AI settings closed.".into())
}

fn show(
    parent: &gtk::ApplicationWindow,
    saved: Desktop,
    sender: tauri::async_runtime::Sender<Option<Desktop>>,
) {
    let dialog = gtk::Dialog::with_buttons(
        Some("AI provider"),
        Some(parent),
        gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT,
        &[
            ("Cancel", ResponseType::Cancel),
            ("Save", ResponseType::Accept),
        ],
    );
    dialog.set_default_response(ResponseType::Cancel);
    if let Some(button) = dialog.widget_for_response(ResponseType::Accept) {
        button.style_context().add_class("suggested-action");
    }
    let area = dialog.content_area();
    area.set_border_width(16);
    area.set_spacing(12);
    area.add(&label("Choose the destination for new requests from API chat, Shell Agent and opted-in corrections. Saving sends nothing."));
    let grid = gtk::Grid::new();
    grid.set_column_spacing(18);
    grid.set_row_spacing(10);
    let combo = gtk::ComboBoxText::new();
    for backend in BACKENDS {
        combo.append_text(backend.name());
    }
    combo.set_active(
        BACKENDS
            .iter()
            .position(|b| *b == saved.backend)
            .map(|p| p as u32),
    );
    combo.set_hexpand(true);
    let inputs = Inputs {
        model: gtk::Entry::new(),
        port: gtk::Entry::new(),
        file: KeyFile::new(),
        tokens: gtk::Entry::new(),
        temperature: gtk::Entry::new(),
        note: label(""),
    };
    inputs.tokens.set_text(&saved.max_tokens.to_string());
    inputs
        .temperature
        .set_placeholder_text(Some("Provider default"));
    if let Some(value) = saved.temperature {
        inputs.temperature.set_text(&value.to_string());
    }
    let rows: [(&str, &gtk::Widget); 6] = [
        ("Provider", combo.upcast_ref()),
        ("Model", inputs.model.upcast_ref()),
        ("Local port", inputs.port.upcast_ref()),
        ("API key file", inputs.file.widget()),
        ("Max tokens (64–32768)", inputs.tokens.upcast_ref()),
        ("Temperature (0–2)", inputs.temperature.upcast_ref()),
    ];
    for (index, (name, field)) in rows.into_iter().enumerate() {
        let caption = label(name);
        caption.set_mnemonic_widget(Some(field));
        grid.attach(&caption, 0, index as i32, 1, 1);
        grid.attach(field, 1, index as i32, 1, 1);
    }
    area.add(&grid);
    area.add(&inputs.note);
    area.add(&label(
        "Secret redaction stays on. Use AETHER_AI_PROVIDER at launch for a custom remote endpoint.",
    ));
    inputs.select(saved.backend, &saved);
    let fields = inputs.clone();
    combo.connect_changed(move |choice| fields.select(selected(choice), &saved));
    let initial_focus = combo.clone();
    let done = Cell::new(false);
    dialog.connect_response(move |dialog, response| {
        if done.get() {
            return;
        }
        let choice = if response == ResponseType::Accept {
            match inputs.values(selected(&combo)) {
                Ok(value) => Some(value),
                Err(error) => {
                    inputs.note.set_text(error);
                    return;
                }
            }
        } else {
            None
        };
        done.set(true);
        let _ = sender.try_send(choice);
        dialog.close();
    });
    dialog.show_all();
    initial_focus.grab_focus();
    dialog.present();
}
