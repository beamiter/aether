//! A window-local GTK reader. No file name, document bytes or desktop-open
//! capability crosses the WebKit IPC boundary.
use crate::{
    codex_document::{self, Content, Document},
    Attachment, LocalSessions,
};
use gtk::{gdk_pixbuf, glib, prelude::*};
use std::{
    cell::{Cell, RefCell},
    path::PathBuf,
    rc::Rc,
    sync::{Arc, Mutex, TryLockError},
    time::Duration,
};
use tauri::Manager;

const PANEL: &str = "aether-codex-document";

pub(crate) fn present<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    owner: Attachment,
    path: PathBuf,
) -> Result<(), &'static str> {
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let (Ok(native), Ok(container)) = (target.gtk_window(), target.default_vbox()) else {
                if let Some(host) = crate::vim9_workbench::shell::terminal_host() {
                    host.preview_notice(owner.session, "Cannot show the native preview.");
                }
                return;
            };
            if !native.is_active() {
                return;
            }
            let sessions = target.state::<Arc<Mutex<LocalSessions>>>().inner().clone();
            // Eva already wraps this box in a GtkOverlay when enabled. Keep
            // its other children and the WebView's terminal grid unchanged.
            let overlay = match container.parent().and_downcast::<gtk::Overlay>() {
                Some(overlay) => overlay,
                None => {
                    let overlay = gtk::Overlay::new();
                    let focused = native.focused_widget();
                    native.remove(&container);
                    overlay.add(&container);
                    native.add(&overlay);
                    overlay.show();
                    if let Some(focus) = focused {
                        focus.grab_focus();
                    }
                    overlay
                }
            };
            for child in overlay.children() {
                if child.widget_name() == PANEL {
                    overlay.remove(&child);
                }
            }
            Reader::mount(&native, &overlay, owner, sessions, path);
        })
        .map_err(|_| "Cannot show the native preview.")
}

struct Reader {
    path: PathBuf,
    owner: Attachment,
    sessions: Arc<Mutex<LocalSessions>>,
    sheet: gtk::EventBox,
    previous_focus: Option<glib::WeakRef<gtk::Widget>>,
    scroll: gtk::ScrolledWindow,
    previous: gtk::Button,
    next: gtk::Button,
    refresh: gtk::Button,
    mode: gtk::ToggleButton,
    content: RefCell<Option<View>>,
    status: gtk::Label,
    page: Cell<usize>,
    pages: Cell<usize>,
}

fn sidebar_width(width: i32) -> i32 {
    (width / 2).clamp(360, 860).min(width)
}

fn action(icon: &str, hint: &str) -> gtk::Button {
    let button = gtk::Button::from_icon_name(Some(icon), gtk::IconSize::Button);
    button.set_tooltip_text(Some(hint));
    button
}

impl Reader {
    fn mount(
        native: &gtk::ApplicationWindow,
        overlay: &gtk::Overlay,
        owner: Attachment,
        sessions: Arc<Mutex<LocalSessions>>,
        path: PathBuf,
    ) {
        let sheet = gtk::EventBox::new();
        sheet.set_widget_name(PANEL);
        sheet.style_context().add_class("background");
        sheet.set_halign(gtk::Align::End);
        sheet.set_width_request(sidebar_width(overlay.allocated_width()));
        let panel = gtk::Box::new(gtk::Orientation::Vertical, 8);
        panel.set_border_width(10);
        sheet.add(&panel);

        let header = gtk::Box::new(gtk::Orientation::Horizontal, 6);
        let name = gtk::Label::new(path.file_name().and_then(|name| name.to_str()));
        name.set_tooltip_text(path.to_str());
        name.set_ellipsize(gtk::pango::EllipsizeMode::Middle);
        name.set_xalign(0.);
        name.set_max_width_chars(16);
        let close = action("window-close-symbolic", "Close preview (Esc)");
        let refresh = action("view-refresh-symbolic", "Reload file");
        header.pack_start(&name, true, true, 0);
        header.pack_end(&close, false, false, 0);
        header.pack_end(&refresh, false, false, 0);
        panel.pack_start(&header, false, false, 0);

        let status = gtk::Label::new(None);
        status.set_xalign(0.);
        status.set_line_wrap(true);
        status.set_line_wrap_mode(gtk::pango::WrapMode::WordChar);
        status.set_width_chars(1);
        status.set_max_width_chars(32);
        status.style_context().add_class("dim-label");
        panel.pack_start(&status, false, false, 0);
        let scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
        scroll.set_shadow_type(gtk::ShadowType::In);
        panel.pack_start(&scroll, true, true, 0);

        let toolbar = gtk::Box::new(gtk::Orientation::Horizontal, 4);
        let controls = gtk::Box::new(gtk::Orientation::Horizontal, 4);
        let previous = action("go-previous-symbolic", "Previous page");
        let next = action("go-next-symbolic", "Next page");
        let mode = gtk::ToggleButton::new();
        let open = gtk::Button::with_label("Open in default app");
        open.set_tooltip_text(path.to_str());
        controls.pack_start(&previous, false, false, 0);
        controls.pack_start(&next, false, false, 0);
        controls.pack_start(&mode, false, false, 0);
        toolbar.pack_start(&controls, false, false, 0);
        toolbar.pack_end(&open, false, false, 0);
        panel.pack_start(&toolbar, false, false, 0);

        let reader = Rc::new(Self {
            path,
            owner,
            sessions,
            sheet,
            previous_focus: native.focused_widget().map(|w| w.downgrade()),
            scroll,
            previous,
            next,
            refresh,
            mode,
            content: RefCell::new(None),
            status,
            page: Cell::new(0),
            pages: Cell::new(0),
        });
        let weak = Rc::downgrade(&reader);
        reader.mode.connect_toggled(move |button| {
            if let Some(reader) = weak.upgrade() {
                if let Some(view) = &*reader.content.borrow() {
                    view.configure(button.is_active());
                }
            }
        });
        let weak = Rc::downgrade(&reader);
        close.connect_clicked(move |_| {
            if let Some(reader) = weak.upgrade() {
                reader.close(true);
            }
        });
        let weak = Rc::downgrade(&reader);
        open.connect_clicked(move |_| {
            if let Some(reader) = weak.upgrade() {
                glib::MainContext::default().spawn_local(async move {
                    if reader.current().await {
                        if let Err(error) = codex_document::open_default(&reader.path) {
                            reader.status.set_text(&error);
                        }
                    }
                });
            }
        });
        for (button, delta) in [
            (&reader.previous, -1),
            (&reader.next, 1),
            (&reader.refresh, 0),
        ] {
            let weak = Rc::downgrade(&reader);
            let close = close.clone();
            button.connect_clicked(move |_| {
                if let Some(reader) = weak.upgrade() {
                    if let Some(page) = reader.page.get().checked_add_signed(delta) {
                        // Loading disables the invoking button. Keep Escape
                        // in the reader even on the first or last page.
                        close.grab_focus();
                        reader.load(page);
                    }
                }
            });
        }
        let weak = Rc::downgrade(&reader);
        reader.sheet.connect_key_press_event(move |_, event| {
            if event.keyval() == gtk::gdk::keys::constants::Escape {
                if let Some(reader) = weak.upgrade() {
                    reader.close(true);
                }
                return glib::Propagation::Stop;
            }
            glib::Propagation::Proceed
        });
        overlay.add_overlay(&reader.sheet);
        // Keep the reader above Eva's resident drawing area (which can
        // overlap the toolbar in a narrow window), below the full stage.
        overlay.reorder_overlay(&reader.sheet, 1);
        reader.sheet.show_all();
        reader.mode.hide();
        reader.previous.hide();
        reader.next.hide();
        close.grab_focus();
        reader.load(0);

        // Bind the lifetime to the local attachment, including its epoch.
        // Never wait for the PTY lock on GTK's main loop.
        glib::timeout_add_local(Duration::from_millis(150), move || {
            let Some(parent) = reader.sheet.parent() else {
                return glib::ControlFlow::Break;
            };
            if reader.still_attached() == Some(false) {
                reader.close(false);
                return glib::ControlFlow::Break;
            }
            // The overlay may already be wider than its parent if GTK's
            // minimum button widths don't fit. Measure the two groups against
            // the requested width so the first page button stays reachable.
            let width = sidebar_width(parent.allocated_width());
            let needed = controls.preferred_width().0
                + toolbar.spacing()
                + open.preferred_width().0
                + 2 * panel.border_width() as i32;
            let orientation = if needed > width {
                gtk::Orientation::Vertical
            } else {
                gtk::Orientation::Horizontal
            };
            if toolbar.orientation() != orientation {
                toolbar.set_orientation(orientation);
            }
            reader.sheet.set_width_request(width);
            glib::ControlFlow::Continue
        });
    }

    fn still_attached(&self) -> Option<bool> {
        match self.sessions.try_lock() {
            Ok(mut local) => Some(local.check_folder_source(Some(&self.owner)).is_ok()),
            Err(TryLockError::WouldBlock) => None,
            Err(TryLockError::Poisoned(_)) => Some(false),
        }
    }

    async fn current(&self) -> bool {
        // PTY redraws and resizes can briefly hold the sessions lock. Yield
        // to GTK and retry without accepting a stale attachment or losing
        // a completed decode on the first contended frame.
        for _ in 0..40 {
            if self.sheet.parent().is_none() {
                return false;
            }
            match self.still_attached() {
                Some(true) => return true,
                Some(false) => {
                    self.close(false);
                    return false;
                }
                None => glib::timeout_future(Duration::from_millis(16)).await,
            }
        }
        self.status.set_text("Terminal busy. Please retry.");
        false
    }

    fn close(&self, restore_focus: bool) {
        if let Some(parent) = self.sheet.parent().and_downcast::<gtk::Overlay>() {
            parent.remove(&self.sheet);
            if restore_focus {
                if let Some(widget) = self
                    .previous_focus
                    .as_ref()
                    .and_then(|focus| focus.upgrade())
                {
                    widget.grab_focus();
                }
            }
        }
    }

    fn load(self: &Rc<Self>, page: usize) {
        self.previous.set_sensitive(false);
        self.next.set_sensitive(false);
        self.refresh.set_sensitive(false);
        self.status.set_text("Loading preview…");
        let weak = Rc::downgrade(self);
        glib::MainContext::default().spawn_local(async move {
            let Some(reader) = weak.upgrade() else { return };
            if reader.current().await {
                let path = reader.path.clone();
                let result =
                    tauri::async_runtime::spawn_blocking(move || codex_document::load(&path, page))
                        .await
                        .unwrap_or_else(|_| Err("Preview worker unavailable.".into()));
                if reader.current().await {
                    match result {
                        Ok(document) => reader.render(document, page),
                        Err(error) if reader.content.borrow().is_some() => reader
                            .status
                            .set_text(&format!("{error}\nShowing last preview.")),
                        Err(error) => reader.status.set_text(&error),
                    }
                }
            }
            reader.refresh.set_sensitive(true);
            reader.previous.set_sensitive(reader.page.get() > 0);
            reader
                .next
                .set_sensitive(reader.page.get() + 1 < reader.pages.get());
        });
    }

    fn render(&self, doc: Document, page: usize) {
        if let Some(child) = self.scroll.child() {
            self.scroll.remove(&child);
        }
        self.status.set_text(&if doc.pages > 1 {
            format!("{}  ·  {} / {}", doc.label, page + 1, doc.pages)
        } else {
            doc.label
        });
        self.page.set(page);
        self.pages.set(doc.pages);
        self.previous.set_visible(doc.pages > 1);
        self.next.set_visible(doc.pages > 1);
        let view = View::new(doc.content);
        let old = self.content.take();
        let image = matches!(view, View::Image(..));
        if old.is_none_or(|old| matches!(old, View::Image(..)) != image) {
            self.mode.set_active(false);
        }
        self.mode.set_label(if image { "1:1" } else { "Wrap" });
        self.mode.set_tooltip_text(Some(if image {
            "Toggle snapshot pixels / fit to panel"
        } else {
            "Wrap long lines"
        }));
        self.mode.show();
        view.configure(self.mode.is_active());
        match &view {
            View::Text(widget) => self.scroll.add(widget),
            View::Image(area, ..) => self.scroll.add(area),
        }
        self.content.replace(Some(view));
        self.scroll.show_all();
        self.scroll.vadjustment().set_value(0.);
        self.scroll.hadjustment().set_value(0.);
    }
}

enum View {
    Text(gtk::TextView),
    Image(gtk::DrawingArea, i32, i32),
}

impl View {
    fn new(content: Content) -> Self {
        match content {
            Content::Text(text) => {
                let view = gtk::TextView::new();
                view.set_editable(false);
                view.set_monospace(true);
                view.set_left_margin(8);
                view.set_right_margin(8);
                if let Some(buffer) = view.buffer() {
                    buffer.set_text(&text);
                    buffer.place_cursor(&buffer.start_iter());
                }
                Self::Text(view)
            }
            Content::Image {
                width,
                height,
                rgba,
            } => {
                let (width, height) = (width as i32, height as i32);
                let pixels = gdk_pixbuf::Pixbuf::from_mut_slice(
                    rgba,
                    gdk_pixbuf::Colorspace::Rgb,
                    true,
                    8,
                    width,
                    height,
                    4 * width,
                );
                let area = gtk::DrawingArea::new();
                area.connect_draw(move |area, cr| {
                    let (w, h) = (
                        area.allocated_width() as f64,
                        area.allocated_height() as f64,
                    );
                    let scale = (w / width as f64).min(h / height as f64).min(1.);
                    cr.translate(
                        (w - width as f64 * scale) / 2.,
                        (h - height as f64 * scale) / 2.,
                    );
                    cr.scale(scale, scale);
                    cr.set_source_pixbuf(&pixels, 0., 0.);
                    let _ = cr.paint();
                    glib::Propagation::Stop
                });
                Self::Image(area, width, height)
            }
        }
    }

    fn configure(&self, enabled: bool) {
        match self {
            Self::Text(view) => view.set_wrap_mode(if enabled {
                gtk::WrapMode::WordChar
            } else {
                gtk::WrapMode::None
            }),
            Self::Image(area, width, height) => {
                if enabled {
                    area.set_size_request(*width, *height);
                } else {
                    area.set_size_request(-1, -1);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gtk_content_is_read_only_and_sizing_stays_local_to_the_preview() {
        if gtk::init().is_err() {
            return;
        }
        let text = View::new(Content::Text("<b>plain text</b>".into()));
        let View::Text(view) = &text else { panic!() };
        let buffer = view.buffer().unwrap();
        let (start, end) = buffer.bounds();
        assert_eq!(
            buffer.text(&start, &end, false).unwrap(),
            "<b>plain text</b>"
        );
        assert!(!view.is_editable());
        text.configure(true);
        assert_eq!(view.wrap_mode(), gtk::WrapMode::WordChar);
        let image = View::new(Content::Image {
            width: 8,
            height: 4,
            rgba: vec![255; 128],
        });
        let View::Image(area, ..) = &image else {
            panic!()
        };
        image.configure(true);
        assert_eq!(area.size_request(), (8, 4));
        image.configure(false);
        assert_eq!(area.size_request(), (-1, -1));
    }

    #[test]
    fn narrow_and_wide_windows_bound_the_native_reader() {
        assert_eq!(sidebar_width(320), 320);
        assert_eq!(sidebar_width(1080), 540);
        assert_eq!(sidebar_width(3200), 860);
    }
}
