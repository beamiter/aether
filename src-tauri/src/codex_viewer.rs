//! A window-local GTK reader. No file name, document bytes or desktop-open
//! capability crosses the WebKit IPC boundary.
use crate::{
    codex_document::{self, Content, Document},
    Attachment, LocalSessions,
};
use gtk::{gdk, glib, prelude::*};
use std::{
    cell::{Cell, RefCell},
    path::PathBuf,
    rc::Rc,
    sync::{Arc, Mutex, TryLockError},
    time::Duration,
};
use tauri::Manager;

mod image_pointer;
mod image_zoom;
mod line_numbers;
use image_zoom::{Scale, Zoom};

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
    line: LineJump,
    find: gtk::Button,
    find_row: gtk::Box,
    query: gtk::Entry,
    count: gtk::Label,
    match_case: gtk::CheckButton,
    whole_word: gtk::CheckButton,
    search: RefCell<PageSearch>,
    previous: gtk::Button,
    next: gtk::Button,
    refresh: gtk::Button,
    dismiss: gtk::Button,
    page_input: gtk::Entry,
    page_count: gtk::Label,
    open_error: gtk::Label,
    pending_open: RefCell<Option<codex_document::OpenRequest>>,
    mode: gtk::ToggleButton,
    zoom: image_zoom::Controls,
    numbers: gtk::ToggleButton,
    content: RefCell<Option<View>>,
    status: gtk::Label,
    navigation: Cell<Navigation>,
    page_edited: Cell<bool>,
    submit_on_load: Cell<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Command {
    Previous,
    Next,
    First,
    Last,
    Jump,
    GoToLine,
    ToggleNumbers,
    NextMatch,
    PreviousMatch,
    ToggleCase,
    ToggleWord,
    Find,
    HideBar,
    Reload,
    Open,
    Close,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Bar {
    Closed,
    Find,
    Line,
}

fn shortcut(
    key: gdk::keys::Key,
    modifiers: gdk::ModifierType,
    can_jump: bool,
    bar: Bar,
) -> Option<Command> {
    use gdk::keys::constants as key;
    match (key, modifiers) {
        (key::Escape, _) if bar != Bar::Closed => Some(Command::HideBar),
        (key::Escape, _) => Some(Command::Close),
        (key::F3, mods) if bar == Bar::Find && mods.is_empty() => Some(Command::NextMatch),
        (key::F3, gdk::ModifierType::SHIFT_MASK) if bar == Bar::Find => {
            Some(Command::PreviousMatch)
        }
        (key::i | key::I, gdk::ModifierType::CONTROL_MASK) if bar == Bar::Find => {
            Some(Command::ToggleCase)
        }
        (key::b | key::B, gdk::ModifierType::CONTROL_MASK) if bar == Bar::Find => {
            Some(Command::ToggleWord)
        }
        (key::l | key::L, gdk::ModifierType::CONTROL_MASK) => Some(Command::ToggleNumbers),
        (key::g | key::G, gdk::ModifierType::CONTROL_MASK) => Some(Command::GoToLine),
        (key::f | key::F, gdk::ModifierType::CONTROL_MASK) => Some(Command::Find),
        (key::o | key::O, gdk::ModifierType::CONTROL_MASK) => Some(Command::Open),
        (key::r | key::R, gdk::ModifierType::CONTROL_MASK) => Some(Command::Reload),
        (key::j | key::J, gdk::ModifierType::CONTROL_MASK) if can_jump => Some(Command::Jump),
        (key::Page_Up | key::KP_Page_Up, gdk::ModifierType::MOD1_MASK) => Some(Command::Previous),
        (key::Page_Down | key::KP_Page_Down, gdk::ModifierType::MOD1_MASK) => Some(Command::Next),
        (key::Home | key::KP_Home, gdk::ModifierType::MOD1_MASK) => Some(Command::First),
        (key::End | key::KP_End, gdk::ModifierType::MOD1_MASK) => Some(Command::Last),
        _ => None,
    }
}

// One read at a time. Each gesture moves the destination, even when the
// displayed snapshot is still several pages behind.
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
struct Navigation {
    shown: usize,
    pages: usize,
    target: Option<usize>,
}

#[derive(Debug, PartialEq, Eq)]
enum Completion {
    Display,
    Keep,
    Read(usize),
}

impl Navigation {
    fn awaiting_count(self) -> bool {
        self.pages == 0 && self.target.is_some()
    }

    fn destination(self) -> usize {
        self.target.unwrap_or(self.shown)
    }

    // Ctrl+J focuses and selects the current number without editing it.
    // Keep that selection in sync if a reload falls back to the first page.
    fn entry_replacement(self, current: &str, editing: bool) -> Option<String> {
        if editing {
            return None;
        }
        let number = (self.destination() + 1).to_string();
        (current != number).then_some(number)
    }

    fn turn(self, command: Command) -> Option<usize> {
        let from = self.destination();
        match command {
            Command::Previous if from > 0 => Some(from - 1),
            Command::Next if from + 1 < self.pages => Some(from + 1),
            Command::First if from > 0 => Some(0),
            Command::Last if from + 1 < self.pages => Some(self.pages - 1),
            _ => None,
        }
    }

    fn request(&mut self, page: usize) -> bool {
        self.target.replace(page).is_none()
    }

    fn cancel(&mut self) {
        self.target = None;
    }

    fn complete(&mut self, requested: usize, index: usize, pages: usize) -> Completion {
        let target = self.destination();
        // A reload or an automatic return to page 1 can change the whole
        // sequence. Never apply a target calculated against a different count.
        if pages == self.pages && requested == index && target != index && target < pages {
            if target != self.shown {
                return Completion::Read(target);
            }
            self.target = None;
            return Completion::Keep;
        }
        self.shown = index;
        self.pages = pages;
        self.target = None;
        Completion::Display
    }
}

#[derive(Default, Clone, Copy)]
struct FindOptions {
    ignore_case: bool,
    whole_word: bool,
}

// Keep the read-only page snapshot only while Find is open. Incremental
// queries share it and start at the same logical position as the first key.
#[derive(Default)]
struct PageSearch {
    text: Option<glib::GString>,
    origin: i32,
    hits: PageMatches,
}

// GtkTextBuffer indexes Unicode characters, while match_indices returns byte
// offsets. Convert each intervening slice once, even for dense pages.
#[derive(Default)]
struct PageMatches {
    offsets: Vec<i32>,
    width: i32,
    current: usize,
}

impl PageMatches {
    fn scan(
        text: &str,
        query: &str,
        options: FindOptions,
        origin: i32,
    ) -> Result<Self, &'static str> {
        let mut result = Self::default();
        if query.is_empty() {
            return Ok(result);
        }
        // Simple Unicode case folding maps a scalar to a single scalar,
        // even when their UTF-8 lengths differ (for example K and K).
        result.width = query.chars().count() as i32;
        let (mut last, mut offset) = (0, 0);
        let mut record = |start| {
            offset += text[last..start].chars().count() as i32;
            result.offsets.push(offset);
            last = start;
        };
        if !options.ignore_case && !options.whole_word {
            // Preserve the unbounded literal fast path for the default mode.
            for (start, _) in text.match_indices(query) {
                record(start);
            }
        } else {
            // Match the terminal's Unicode word boundaries on the original
            // text. User input is always literal, including backslashes.
            if query.len() > 8 * 1024 {
                return Err("Max 8 KiB");
            }
            let mut pattern = regex::escape(query);
            if options.whole_word {
                pattern = format!(r"\b{pattern}\b");
            }
            let regex = regex::RegexBuilder::new(&pattern)
                .case_insensitive(options.ignore_case)
                .size_limit(1 << 20)
                .dfa_size_limit(1 << 20)
                .build()
                .map_err(|_| "Shorten query")?;
            for hit in regex.find_iter(text) {
                record(hit.start());
            }
        }
        let next = result.offsets.partition_point(|&start| start < origin);
        if next < result.offsets.len() {
            result.current = next;
        }
        Ok(result)
    }

    fn locate(&mut self, step: isize) -> Option<(i32, i32)> {
        let len = self.offsets.len();
        if len == 0 {
            return None;
        }
        self.current = (self.current as isize + step).rem_euclid(len as isize) as usize;
        let start = self.offsets[self.current];
        Some((start, start + self.width))
    }
}

fn page_index(text: &str, pages: usize) -> Option<usize> {
    let page = text.trim().parse::<usize>().ok()?;
    if page > pages {
        return None;
    }
    page.checked_sub(1)
}

fn sidebar_width(width: i32) -> i32 {
    (width / 2).clamp(360, 860).min(width)
}

fn action(icon: &str, hint: &str) -> gtk::Button {
    let button = gtk::Button::from_icon_name(Some(icon), gtk::IconSize::Button);
    button.set_tooltip_text(Some(hint));
    button
}

// Display one-based coordinates, but use GtkTextBuffer's logical lines and
// character offsets. Soft wrapping and UTF-8 byte lengths do not affect either.
fn line_position(input: &str) -> Option<(i32, i32)> {
    fn index(part: &str) -> Option<i32> {
        let part = part.trim();
        if !part.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        part.parse::<i32>().ok().filter(|&n| n > 0).map(|n| n - 1)
    }
    let (line, column) = input.split_once([':', '：']).unwrap_or((input, "1"));
    Some((index(line)?, index(column)?))
}

fn line_target(buffer: &gtk::TextBuffer, input: &str) -> Result<gtk::TextIter, String> {
    let (line, column) = line_position(input).ok_or("Use 12 or 12:5")?;
    if line >= buffer.line_count() {
        return Err(format!("Line 1–{}", buffer.line_count()));
    }
    let mut end = buffer.iter_at_line(line);
    if column == 0 {
        return Ok(end);
    }
    // On an empty line forward_to_line_end would advance to the next line.
    if !end.ends_line() {
        end.forward_to_line_end();
    }
    if column > end.line_offset() {
        return Err(format!("Col 1–{}", end.line_offset() + 1));
    }
    Ok(buffer.iter_at_line_offset(line, column))
}

struct LineJump {
    button: gtk::Button,
    row: gtk::Box,
    input: gtk::Entry,
    range: gtk::Label,
    cancel: gtk::Button,
}

impl LineJump {
    fn new() -> Self {
        let button = action("go-jump-symbolic", "Go to line or line:column (Ctrl+G)");
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 4);
        let input = gtk::Entry::new();
        input.set_width_chars(6);
        input.set_placeholder_text(Some("Line or line:column"));
        input.set_tooltip_text(Some("Line or line:column · Enter to go · Esc to cancel"));
        input.connect_changed(|entry| entry.style_context().remove_class("error"));
        let range = gtk::Label::new(None);
        let go = action("go-next-symbolic", "Go to position (Enter)");
        let cancel = action("window-close-symbolic", "Cancel (Esc)");
        let entry = input.clone();
        go.connect_clicked(move |_| entry.emit_activate());
        row.pack_start(&range, false, false, 0);
        row.pack_start(&input, true, true, 0);
        row.pack_start(&go, false, false, 0);
        row.pack_start(&cancel, false, false, 0);
        Self {
            button,
            row,
            input,
            range,
            cancel,
        }
    }

    fn show(&self, buffer: &gtk::TextBuffer) {
        let at = buffer.iter_at_offset(buffer.cursor_position());
        self.range
            .set_text(&format!("Line 1–{}", buffer.line_count()));
        self.input
            .set_text(&format!("{}:{}", at.line() + 1, at.line_offset() + 1));
        self.input.style_context().remove_class("error");
        self.row.show();
        self.input.grab_focus();
        self.input.select_region(0, -1);
    }

    fn submit(&self, view: &gtk::TextView) {
        let Some(buffer) = view.buffer() else { return };
        let mut target = match line_target(&buffer, &self.input.text()) {
            Ok(target) => target,
            Err(hint) => {
                self.range.set_text(&hint);
                self.input.style_context().add_class("error");
                self.input.error_bell();
                self.input.grab_focus();
                self.input.select_region(0, -1);
                return;
            }
        };
        self.row.hide();
        buffer.place_cursor(&target);
        view.grab_focus();
        view.scroll_to_iter(&mut target, 0.1, true, 0.25, 0.4);
    }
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
        let dismiss = action("window-close-symbolic", "Close preview (Esc)");
        let refresh = action("view-refresh-symbolic", "Reload file (Ctrl+R)");
        let find = action("edit-find-symbolic", "Find on this page (Ctrl+F)");
        let line = LineJump::new();
        let zoom = image_zoom::Controls::new();
        let numbers = gtk::ToggleButton::with_label("Lines");
        numbers.set_tooltip_text(Some(
            "Line numbers (Ctrl+L) · Click a number to select a line · Shift+click to extend",
        ));
        numbers.set_focus_on_click(false);
        header.pack_start(&name, true, true, 0);
        header.pack_end(&dismiss, false, false, 0);
        header.pack_end(&refresh, false, false, 0);
        header.pack_end(&find, false, false, 0);
        header.pack_end(&line.button, false, false, 0);
        header.pack_end(&numbers, false, false, 0);
        header.pack_end(&zoom.bar, false, false, 0);
        header.pack_end(&zoom.rotate, false, false, 0);
        panel.pack_start(&header, false, false, 0);

        let status = gtk::Label::new(None);
        status.set_xalign(0.);
        status.set_line_wrap(true);
        status.set_line_wrap_mode(gtk::pango::WrapMode::WordChar);
        status.set_width_chars(1);
        status.set_max_width_chars(32);
        status.style_context().add_class("dim-label");
        let info = gtk::Box::new(gtk::Orientation::Horizontal, 6);
        let page_input = gtk::Entry::new();
        page_input.set_width_chars(5);
        page_input.set_input_purpose(gtk::InputPurpose::Digits);
        page_input.set_tooltip_text(Some(
            "Jump to page (Ctrl+J, then Enter) · First (Alt+Home) · Last (Alt+End)",
        ));
        let page_count = gtk::Label::new(None);
        info.pack_start(&status, true, true, 0);
        info.pack_start(&page_input, false, false, 0);
        info.pack_start(&page_count, false, false, 0);
        panel.pack_start(&info, false, false, 0);
        let open_error = gtk::Label::new(None);
        open_error.set_xalign(0.);
        open_error.set_line_wrap(true);
        open_error.set_line_wrap_mode(gtk::pango::WrapMode::WordChar);
        open_error.set_max_width_chars(32);
        open_error.style_context().add_class("error");
        open_error.set_no_show_all(true);
        panel.pack_start(&open_error, false, false, 0);
        let find_row = gtk::Box::new(gtk::Orientation::Vertical, 4);
        let search_bar = gtk::Box::new(gtk::Orientation::Horizontal, 4);
        let filters = gtk::Box::new(gtk::Orientation::Horizontal, 8);
        let match_case = gtk::CheckButton::with_label("Match case");
        match_case.set_active(true);
        match_case.set_tooltip_text(Some("Match case (Ctrl+I)"));
        let whole_word = gtk::CheckButton::with_label("Whole word");
        whole_word.set_tooltip_text(Some("Match whole words (Ctrl+B)"));
        let query = gtk::Entry::new();
        query.set_width_chars(5);
        query.set_placeholder_text(Some("Find on page"));
        query.set_tooltip_text(Some(
            "Literal text · Enter next · Shift+Enter previous · Esc close",
        ));
        let count = gtk::Label::new(None);
        let up = action("go-up-symbolic", "Previous match (Shift+F3 or Shift+Enter)");
        let down = action("go-down-symbolic", "Next match (F3 or Enter)");
        let hide = action("window-close-symbolic", "Close find (Esc)");
        search_bar.pack_start(&query, true, true, 0);
        for button in [&up, &down, &hide] {
            search_bar.pack_start(button, false, false, 0);
        }
        for option in [&match_case, &whole_word] {
            option.set_focus_on_click(false);
            filters.pack_start(option, false, false, 0);
        }
        count.set_ellipsize(gtk::pango::EllipsizeMode::Start);
        count.set_xalign(1.);
        filters.pack_end(&count, true, true, 0);
        find_row.pack_start(&search_bar, false, false, 0);
        find_row.pack_start(&filters, false, false, 0);
        panel.pack_start(&find_row, false, false, 0);
        panel.pack_start(&line.row, false, false, 0);
        let scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
        scroll.set_shadow_type(gtk::ShadowType::In);
        panel.pack_start(&scroll, true, true, 0);

        let toolbar = gtk::Box::new(gtk::Orientation::Horizontal, 4);
        let controls = gtk::Box::new(gtk::Orientation::Horizontal, 4);
        let previous = action(
            "go-previous-symbolic",
            "Previous page (Alt+Page Up) · First (Alt+Home)",
        );
        let next = action(
            "go-next-symbolic",
            "Next page (Alt+Page Down) · Last (Alt+End)",
        );
        let mode = gtk::ToggleButton::new();
        let open = gtk::Button::with_label("Open in default app");
        open.set_tooltip_text(Some(&format!(
            "Open in default app (Ctrl+O)\n{}",
            path.display()
        )));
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
            line,
            find,
            find_row,
            query,
            count,
            match_case,
            whole_word,
            search: RefCell::default(),
            previous,
            next,
            refresh,
            dismiss,
            page_input,
            page_count,
            open_error,
            pending_open: RefCell::new(None),
            mode,
            zoom,
            numbers,
            content: RefCell::new(None),
            status,
            navigation: Cell::default(),
            page_edited: Cell::new(false),
            submit_on_load: Cell::new(false),
        });
        let weak = Rc::downgrade(&reader);
        reader.numbers.connect_toggled(move |button| {
            if let Some(reader) = weak.upgrade() {
                if let Some(View::Text(view)) = reader.content.borrow().as_ref() {
                    line_numbers::set_visible(view, button.is_active());
                }
            }
        });
        let weak = Rc::downgrade(&reader);
        reader.mode.connect_toggled(move |button| {
            if let Some(reader) = weak.upgrade() {
                let active = button.is_active();
                match reader.content.borrow().as_ref() {
                    Some(View::Image(pic)) if active != (pic.scale() == Scale::Percent(100)) => {
                        reader.zoom_image(if active { Zoom::Actual } else { Zoom::Fit });
                    }
                    Some(View::Text(view)) => set_wrap(view, active),
                    _ => {}
                }
            }
        });
        let weak = Rc::downgrade(&reader);
        reader.zoom.rotate.connect_clicked(move |_| {
            if let Some(reader) = weak.upgrade() {
                let mods = gtk::current_event_state().unwrap_or_else(gdk::ModifierType::empty);
                reader.rotate_image(image_zoom::Turn::from_modifiers(mods));
            }
        });
        for (button, zoom) in [
            (&reader.zoom.smaller, Zoom::Out),
            (&reader.zoom.larger, Zoom::In),
            (&reader.zoom.reset, Zoom::ToggleFit),
        ] {
            let weak = Rc::downgrade(&reader);
            button.connect_clicked(move |_| {
                if let Some(reader) = weak.upgrade() {
                    reader.zoom_image(zoom);
                }
            });
        }
        for (button, command) in [
            (&reader.line.button, Command::GoToLine),
            (&reader.line.cancel, Command::HideBar),
            (&reader.find, Command::Find),
            (&hide, Command::HideBar),
            (&reader.previous, Command::Previous),
            (&reader.next, Command::Next),
            (&reader.refresh, Command::Reload),
            (&reader.dismiss, Command::Close),
            (&open, Command::Open),
        ] {
            let weak = Rc::downgrade(&reader);
            button.connect_clicked(move |_| {
                if let Some(reader) = weak.upgrade() {
                    reader.command(command);
                }
            });
        }
        let weak = Rc::downgrade(&reader);
        reader.line.input.connect_activate(move |entry| {
            if let Some(reader) = weak.upgrade() {
                if entry.is_mapped() && reader.navigation.get().target.is_none() {
                    if let Some(View::Text(view)) = reader.content.borrow().as_ref() {
                        reader.line.submit(view);
                    }
                }
            }
        });
        let weak = Rc::downgrade(&reader);
        reader.query.connect_changed(move |_| {
            if let Some(reader) = weak.upgrade() {
                reader.search();
            }
        });
        for option in [&reader.match_case, &reader.whole_word] {
            let weak = Rc::downgrade(&reader);
            option.connect_toggled(move |_| {
                if let Some(reader) = weak.upgrade() {
                    reader.search();
                }
            });
        }
        let weak = Rc::downgrade(&reader);
        reader.query.connect_key_press_event(move |_, event| {
            use gdk::keys::constants as key;
            let mods = event.state() & gtk::accelerator_get_default_mod_mask();
            if matches!(event.keyval(), key::Return | key::KP_Enter)
                && (mods.is_empty() || mods == gdk::ModifierType::SHIFT_MASK)
            {
                if let Some(reader) = weak.upgrade() {
                    reader.select_match(if mods.is_empty() { 1 } else { -1 });
                    return glib::Propagation::Stop;
                }
            }
            glib::Propagation::Proceed
        });
        for (button, step) in [(&up, -1), (&down, 1)] {
            let weak = Rc::downgrade(&reader);
            button.connect_clicked(move |_| {
                if let Some(reader) = weak.upgrade() {
                    reader.select_match(step);
                }
            });
        }
        // A first click replaces the current page number. Subsequent clicks
        // keep ordinary entry selection and caret positioning.
        reader
            .page_input
            .connect_button_press_event(|entry, event| {
                if event.button() == 1 && !entry.has_focus() {
                    entry.grab_focus();
                    entry.select_region(0, -1);
                    return glib::Propagation::Stop;
                }
                glib::Propagation::Proceed
            });
        let weak = Rc::downgrade(&reader);
        reader.page_input.connect_changed(move |entry| {
            if let Some(reader) = weak.upgrade() {
                reader.page_edited.set(entry.has_focus());
                reader.submit_on_load.set(false);
            }
            entry.style_context().remove_class("error");
        });
        let weak = Rc::downgrade(&reader);
        reader.page_input.connect_activate(move |entry| {
            if let Some(reader) = weak.upgrade() {
                let navigation = reader.navigation.get();
                if navigation.awaiting_count() {
                    // Revalidate this exact edit once we know the page count.
                    reader.submit_on_load.set(true);
                } else if let Some(page) = page_index(&entry.text(), navigation.pages) {
                    reader.load(page);
                } else {
                    entry.style_context().add_class("error");
                    entry.error_bell();
                    entry.select_region(0, -1);
                }
            }
        });
        let weak = Rc::downgrade(&reader);
        reader.page_input.connect_focus_out_event(move |entry, _| {
            if let Some(reader) = weak.upgrade() {
                reader.submit_on_load.set(false);
                entry.set_text(&(reader.navigation.get().destination() + 1).to_string());
                reader.page_edited.set(false);
            }
            glib::Propagation::Proceed
        });
        let weak = Rc::downgrade(&reader);
        // Only key events from the preview and its children reach the sheet.
        // Ordinary editing, selection and scrolling stay with the focused widget.
        reader.sheet.connect_key_press_event(move |_, event| {
            let modifiers = event.state() & gtk::accelerator_get_default_mod_mask();
            let Some(reader) = weak.upgrade() else {
                return glib::Propagation::Proceed;
            };
            let navigation = reader.navigation.get();
            if reader.zoom.bar.is_mapped() {
                if !reader.page_input.has_focus() {
                    if let Some(turn) = image_zoom::Turn::shortcut(event.keyval(), modifiers) {
                        reader.rotate_image(turn);
                        return glib::Propagation::Stop;
                    }
                }
                if let Some(zoom) = image_zoom::shortcut(event.keyval(), modifiers) {
                    reader.zoom_image(zoom);
                    return glib::Propagation::Stop;
                }
            }
            let can_jump = reader.page_input.is_mapped() || navigation.awaiting_count();
            let bar = if reader.find_row.is_visible() {
                Bar::Find
            } else if reader.line.row.is_visible() {
                Bar::Line
            } else {
                Bar::Closed
            };
            if let Some(command) = shortcut(event.keyval(), modifiers, can_jump, bar) {
                reader.command(command);
                return glib::Propagation::Stop;
            }
            glib::Propagation::Proceed
        });
        overlay.add_overlay(&reader.sheet);
        // Keep the reader above Eva's resident drawing area (which can
        // overlap the toolbar in a narrow window), below the full stage.
        overlay.reorder_overlay(&reader.sheet, 1);
        reader.sheet.show_all();
        reader.line.row.hide();
        reader.line.button.hide();
        reader.find_row.hide();
        reader.find.hide();
        reader.mode.hide();
        reader.zoom.bar.hide();
        reader.zoom.rotate.hide();
        reader.numbers.hide();
        reader.previous.hide();
        reader.next.hide();
        reader.page_input.hide();
        reader.page_count.hide();
        reader.load(0);

        // Bind the lifetime to the local attachment, including its epoch.
        // Never wait for the PTY lock on GTK's main loop.
        glib::timeout_add_local(Duration::from_millis(150), move || {
            let Some(parent) = reader.sheet.parent() else {
                return glib::ControlFlow::Break;
            };
            match reader.still_attached() {
                Some(false) => {
                    reader.close(false);
                    return glib::ControlFlow::Break;
                }
                Some(true) => reader.poll_open(),
                None => {}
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

    fn command(self: &Rc<Self>, command: Command) {
        let navigation = self.navigation.get();
        match command {
            Command::ToggleNumbers if self.numbers.is_mapped() => {
                self.numbers.set_active(!self.numbers.is_active());
            }
            Command::GoToLine if navigation.target.is_none() => {
                if let Some(buffer) = self.text_buffer() {
                    if self.find_row.is_visible() {
                        self.hide_find();
                    }
                    self.line.show(&buffer);
                }
            }
            Command::HideBar if self.line.row.is_visible() => {
                self.line.row.hide();
                if let Some(View::Text(view)) = self.content.borrow().as_ref() {
                    view.grab_focus();
                }
            }
            Command::HideBar => self.hide_find(),
            Command::NextMatch => self.select_match(1),
            Command::PreviousMatch => self.select_match(-1),
            Command::ToggleCase => self.match_case.set_active(!self.match_case.is_active()),
            Command::ToggleWord => self.whole_word.set_active(!self.whole_word.is_active()),
            Command::Close => self.close(true),
            Command::Find if self.find.is_mapped() => {
                self.line.row.hide();
                if let Some(buffer) = self.text_buffer() {
                    self.search.borrow_mut().origin = buffer.cursor_position();
                }
                self.find_row.show();
                self.query.grab_focus();
                self.search();
                // GTK's entry and text view compete for the PRIMARY selection.
                // Let typing replace the old query even when it has a match.
                self.query.select_region(0, -1);
            }
            Command::Open => {
                let reader = self.clone();
                glib::MainContext::default().spawn_local(async move {
                    if reader.current().await {
                        // An older viewer may stay alive indefinitely. Only
                        // the latest explicit launch owns this reader's error.
                        reader.open_error.hide();
                        *reader.pending_open.borrow_mut() =
                            match codex_document::open_default(&reader.path) {
                                Ok(request) => Some(request),
                                Err(error) => {
                                    reader.show_open_error(&error);
                                    None
                                }
                            };
                    }
                });
            }
            Command::Reload if navigation.target.is_none() => self.load(navigation.shown),
            Command::Jump => {
                self.line.row.hide();
                self.submit_on_load.set(false);
                if navigation.pages == 0 {
                    self.page_count.set_text("/ …");
                    self.page_count.show();
                    self.page_input.show();
                }
                self.page_input.grab_focus();
                self.page_input.select_region(0, -1);
            }
            _ => {
                if let Some(page) = navigation.turn(command) {
                    self.load(page);
                }
            }
        }
    }

    fn hide_find(&self) {
        self.find_row.hide();
        // Closing an untouched, preselected query should still let Ctrl+C
        // copy the active match. Preserve any selection made in the document.
        if !self.search.borrow().hits.offsets.is_empty()
            && self
                .text_buffer()
                .is_some_and(|buffer| !buffer.has_selection())
        {
            self.select_match(0);
        }
        self.search.replace(PageSearch::default());
        if let Some(View::Text(view)) = self.content.borrow().as_ref() {
            view.grab_focus();
        }
    }

    fn search(&self) {
        let Some(buffer) = self.text_buffer() else {
            return;
        };
        let query = self.query.text();
        let options = FindOptions {
            ignore_case: !self.match_case.is_active(),
            whole_word: self.whole_word.is_active(),
        };
        let mut search = self.search.borrow_mut();
        let origin = search.origin;
        let old = !search.hits.offsets.is_empty();
        let result = if query.is_empty() {
            Ok(PageMatches::default())
        } else {
            let text = search.text.get_or_insert_with(|| {
                let (begin, end) = buffer.bounds();
                buffer.text(&begin, &end, false).unwrap_or_default()
            });
            PageMatches::scan(text, &query, options, origin)
        };
        let error = result.as_ref().err().copied();
        search.hits = result.unwrap_or_default();
        let found = !search.hits.offsets.is_empty();
        drop(search);
        if let Some(message) = error {
            self.query.style_context().add_class("error");
            self.count.set_text(message);
        } else {
            self.query.style_context().remove_class("error");
            if found {
                self.select_match(0);
                return;
            }
            self.count
                .set_text(if query.is_empty() { "" } else { "0/0" });
        }
        // Revert a previous live match, but never move the caret just for
        // opening an empty search or pressing F3 with no matches.
        if old {
            if let Some(View::Text(view)) = self.content.borrow().as_ref() {
                let mut at = buffer.iter_at_offset(origin);
                buffer.place_cursor(&at);
                view.scroll_to_iter(&mut at, 0.1, true, 0.25, 0.4);
            }
        }
    }

    fn text_buffer(&self) -> Option<gtk::TextBuffer> {
        match self.content.borrow().as_ref()? {
            View::Text(view) => view.buffer(),
            View::Image(..) => None,
        }
    }

    fn select_match(&self, step: isize) {
        let content = self.content.borrow();
        let Some(View::Text(view)) = content.as_ref() else {
            return;
        };
        let Some(buffer) = view.buffer() else { return };
        let mut search = self.search.borrow_mut();
        if let Some((start, end)) = search.hits.locate(step) {
            if step != 0 {
                search.origin = start;
            }
            let matches = &search.hits;
            let mut from = buffer.iter_at_offset(start);
            buffer.select_range(&from, &buffer.iter_at_offset(end));
            view.scroll_to_iter(&mut from, 0.1, true, 0.25, 0.4);
            self.count.set_text(&format!(
                "{}/{}",
                matches.current + 1,
                matches.offsets.len()
            ));
        }
    }

    fn poll_open(&self) {
        let result = self
            .pending_open
            .borrow()
            .as_ref()
            .and_then(|request| request.poll());
        if let Some(result) = result {
            self.pending_open.take();
            if let Err(error) = result {
                self.show_open_error(&error);
            }
        }
    }

    fn show_open_error(&self, error: &str) {
        self.open_error.set_text(error);
        self.open_error.show();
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
        self.navigation.set(Navigation::default());
        self.submit_on_load.set(false);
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

    fn update_navigation(&self) {
        let state = self.navigation.get();
        let multi = state.pages > 1;
        self.refresh.set_sensitive(state.target.is_none());
        self.line.button.set_sensitive(state.target.is_none());
        if !multi && self.page_input.has_focus() {
            self.dismiss.grab_focus();
        }
        self.page_input.set_visible(multi);
        self.page_count.set_visible(multi);
        let focused = self.page_input.has_focus();
        if let Some(number) =
            state.entry_replacement(&self.page_input.text(), focused && self.page_edited.get())
        {
            self.page_input.set_text(&number);
            self.page_edited.set(false);
            if focused {
                self.page_input.select_region(0, -1);
            }
        }
        self.page_count.set_text(&format!("/ {}", state.pages));
        self.previous.set_visible(multi);
        self.next.set_visible(multi);
        self.previous.set_sensitive(state.destination() > 0);
        self.next
            .set_sensitive(state.destination() + 1 < state.pages);
    }

    fn load(self: &Rc<Self>, page: usize) {
        let mut state = self.navigation.get();
        self.line.row.hide();
        let start = state.request(page);
        self.navigation.set(state);
        // Move focus only in response to a gesture, never when a background
        // read completes after the user has returned to the terminal.
        if self.find_row.is_visible() {
            self.query.grab_focus();
        } else {
            self.dismiss.grab_focus();
        }
        self.update_navigation();
        let previous_status = self.status.text();
        if state.pages > 1 {
            self.status.set_text(&format!("Loading page {}…", page + 1));
        } else {
            self.status.set_text("Loading preview…");
        }
        if !start {
            return;
        }
        let weak = Rc::downgrade(self);
        glib::MainContext::default().spawn_local(async move {
            let Some(reader) = weak.upgrade() else { return };
            let mut requested = page;
            while reader.current().await {
                let path = reader.path.clone();
                let result = tauri::async_runtime::spawn_blocking(move || {
                    codex_document::load_current(&path, requested)
                })
                .await
                .unwrap_or_else(|_| Err("Preview worker unavailable.".into()));
                if !reader.current().await {
                    break;
                }
                let (index, document) = match result {
                    Ok(snapshot) => snapshot,
                    Err(error) => {
                        if reader.content.borrow().is_some() {
                            reader
                                .status
                                .set_text(&format!("{error}\nShowing last preview."));
                        } else {
                            reader.status.set_text(&error);
                        }
                        break;
                    }
                };
                let mut state = reader.navigation.get();
                let same_page = state.shown == index;
                let completion = state.complete(requested, index, document.pages);
                reader.navigation.set(state);
                match completion {
                    Completion::Read(target) => {
                        requested = target;
                        continue;
                    }
                    Completion::Keep => reader.status.set_text(&previous_status),
                    Completion::Display => reader.render(document, same_page),
                }
                break;
            }
            // Failure or retirement also discards any unserved target.
            let mut state = reader.navigation.get();
            state.cancel();
            reader.navigation.set(state);
            reader.update_navigation();
            if reader.submit_on_load.replace(false)
                && reader.page_input.has_focus()
                && state.pages > 1
            {
                reader.page_input.emit_activate();
            }
        });
    }

    fn rotate_image(&self, turn: image_zoom::Turn) {
        if let Some(View::Image(pic)) = self.content.borrow().as_ref() {
            pic.rotate(turn, &self.scroll);
            self.zoom.update(pic);
        }
    }

    fn zoom_image(&self, command: Zoom) {
        self.zoom_at(command, None);
    }

    fn zoom_at(&self, command: Zoom, pointer: Option<(f64, f64)>) {
        if let Some(View::Image(pic)) = self.content.borrow().as_ref() {
            pic.apply(command, &self.scroll, pointer);
            self.zoom.update(pic);
            self.mode.set_active(pic.scale() == Scale::Percent(100));
        }
    }

    fn render(self: &Rc<Self>, doc: Document, same_page: bool) {
        let center = same_page.then(|| image_zoom::viewport_center(&self.scroll));
        if let Some(child) = self.scroll.child() {
            self.scroll.remove(&child);
        }
        self.status.set_text(&doc.label);
        let view = View::new(doc.content);
        let old = self.content.take();
        let image = matches!(view, View::Image(..));
        if old
            .as_ref()
            .is_none_or(|old| matches!(old, View::Image(..)) != image)
        {
            self.mode.set_active(false);
        }
        self.mode.set_label(if image { "1:1" } else { "Wrap" });
        self.mode.set_tooltip_text(Some(if image {
            "Snapshot pixels (Ctrl+1) / fit to width (Ctrl+2) / fit to panel (Ctrl+0)\nDouble-click to zoom or fit · Drag to pan · Ctrl+wheel to zoom here"
        } else {
            "Wrap long lines"
        }));
        self.mode.show();
        self.zoom.bar.set_visible(image);
        self.zoom.rotate.set_visible(image);
        match &view {
            View::Text(widget) => {
                self.scroll
                    .set_vscrollbar_policy(gtk::PolicyType::Automatic);
                set_wrap(widget, self.mode.is_active());
                line_numbers::set_visible(widget, self.numbers.is_active());
                self.scroll.add(widget);
            }
            View::Image(pic) => {
                if let Some(View::Image(previous)) = old {
                    pic.restore(&previous, center);
                }
                self.zoom.update(pic);
                // A narrow image can reach 400% simply by widening the panel.
                let weak = Rc::downgrade(self);
                pic.area.connect_size_allocate(move |_, _| {
                    if let Some(reader) = weak.upgrade() {
                        if let Some(View::Image(image)) = reader.content.borrow().as_ref() {
                            reader.zoom.update_limit(image);
                        }
                    }
                });
                image_pointer::bind(self, pic);
                self.scroll.add(&pic.area);
            }
        }
        self.content.replace(Some(view));
        self.scroll.show_all();
        self.scroll.vadjustment().set_value(0.);
        self.scroll.hadjustment().set_value(0.);
        self.numbers.set_visible(!image);
        self.line.button.set_visible(!image);
        self.find.set_visible(!image);
        self.search.replace(PageSearch::default());
        if image {
            if self.query.has_focus() {
                self.dismiss.grab_focus();
            }
            self.find_row.hide();
        } else if self.find_row.is_visible() {
            self.search();
        }
    }
}

enum View {
    Text(gtk::TextView),
    Image(image_zoom::Snapshot),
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
                line_numbers::install(&view);
                Self::Text(view)
            }
            Content::Image {
                width,
                height,
                rgba,
            } => Self::Image(image_zoom::Snapshot::new(width as i32, height as i32, rgba)),
        }
    }
}

fn set_wrap(view: &gtk::TextView, enabled: bool) {
    view.set_wrap_mode(if enabled {
        gtk::WrapMode::WordChar
    } else {
        gtk::WrapMode::None
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_find_uses_unicode_offsets_and_cycles_in_both_directions() {
        let exact = |text: &str, query: &str| {
            PageMatches::scan(text, query, FindOptions::default(), 0).unwrap()
        };
        let mut hits = exact("北湖🚞\n湖🚞尾", "湖🚞");
        assert_eq!(hits.locate(0), Some((1, 3)));
        assert_eq!(hits.locate(1), Some((4, 6)));
        assert_eq!(hits.locate(1), Some((1, 3)));
        assert_eq!(hits.locate(-1), Some((4, 6)));
        assert_eq!(exact("ab", "").locate(1), None);
        assert_eq!(exact("ab", "AB").locate(0), None);
        assert_eq!(exact("aaa", "aa").offsets, [0]);
    }

    #[test]
    fn find_from_caret_wraps_and_preserves_original_unicode_positions() {
        let options = FindOptions {
            ignore_case: true,
            whole_word: false,
        };
        let mut hits = PageMatches::scan("🚉 K K k", "k", options, 3).unwrap();
        assert_eq!(hits.locate(0), Some((4, 5)));
        assert_eq!(hits.locate(-1), Some((2, 3)));
        assert_eq!(hits.locate(-1), Some((6, 7)));
        let exact = FindOptions::default();
        assert_eq!(
            PageMatches::scan("a a a", "a", exact, 2).unwrap().locate(0),
            Some((2, 3))
        );
        assert_eq!(
            PageMatches::scan("a a a", "a", exact, 5).unwrap().locate(0),
            Some((0, 1))
        );
        assert_eq!(
            PageMatches::scan(r".* [K] [k]", "[k]", options, 0)
                .unwrap()
                .offsets,
            [3, 7]
        );
    }

    #[test]
    fn whole_words_respect_identifiers_combining_marks_and_non_latin_neighbors() {
        let mut options = FindOptions {
            ignore_case: false,
            whole_word: true,
        };
        let text = "foo Foo foo_bar foo2 中文foo文 (foo) foo\u{301}";
        assert_eq!(
            PageMatches::scan(text, "foo", options, 0).unwrap().offsets,
            [0, 29]
        );
        options.ignore_case = true;
        assert_eq!(
            PageMatches::scan(text, "FOO", options, 0).unwrap().offsets,
            [0, 4, 29]
        );
        assert_eq!(
            PageMatches::scan("北京 北 北京", "北", options, 0)
                .unwrap()
                .offsets,
            [3]
        );
        assert!(PageMatches::scan("a", &"界".repeat(3000), options, 0).is_err());
    }

    #[test]
    fn find_filters_only_claim_their_shortcuts_while_finding() {
        use gdk::{keys::constants as key, ModifierType as Mods};
        for (key, command) in [(key::i, Command::ToggleCase), (key::B, Command::ToggleWord)] {
            let ctrl = Mods::CONTROL_MASK;
            assert_eq!(shortcut(key, ctrl, false, Bar::Find), Some(command));
            assert_eq!(shortcut(key, ctrl, false, Bar::Closed), None);
            assert_eq!(shortcut(key, ctrl, false, Bar::Line), None);
            assert_eq!(
                shortcut(key, ctrl | Mods::SHIFT_MASK, false, Bar::Find),
                None
            );
        }
    }

    #[test]
    fn page_input_is_one_based_and_cannot_leave_the_snapshot() {
        assert_eq!(page_index("1", 4), Some(0));
        assert_eq!(page_index(" 04 ", 4), Some(3));
        assert_eq!(page_index("1", 0), None);
        for input in ["", "0", "5", "-1", "1.5", "1a", "18446744073709551616"] {
            assert_eq!(page_index(input, 4), None, "{input}");
        }
    }

    #[test]
    fn reload_replaces_an_untouched_jump_selection_but_preserves_a_draft() {
        let mut nav = Navigation::default();
        nav.complete(8, 8, 9);
        assert!(nav.request(8));
        assert_eq!(nav.entry_replacement("9", false), None);
        assert_eq!(nav.complete(8, 0, 2), Completion::Display);
        assert_eq!(nav.entry_replacement("9", false).as_deref(), Some("1"));
        assert_eq!(nav.entry_replacement("2", true), None);
        assert_eq!(nav.entry_replacement("9", true), None);
    }

    #[test]
    fn burst_reads_only_the_first_request_and_the_latest_destination() {
        let mut nav = Navigation::default();
        assert!(!nav.awaiting_count());
        assert!(nav.request(0));
        assert!(nav.awaiting_count());
        assert_eq!(nav.complete(0, 0, 9), Completion::Display);
        assert!(!nav.awaiting_count());
        assert!(nav.request(nav.turn(Command::Next).unwrap()));
        for command in [
            Command::Next,
            Command::Next,
            Command::Next,
            Command::Previous,
        ] {
            assert!(!nav.request(nav.turn(command).unwrap()));
        }
        assert_eq!(nav.complete(1, 1, 9), Completion::Read(3));
        assert_eq!(nav.shown, 0);
        assert_eq!(nav.complete(3, 3, 9), Completion::Display);
        assert_eq!(nav.shown, 3);
        assert_eq!(nav.target, None);
    }

    #[test]
    fn jumps_rebase_pending_moves_and_reversal_keeps_the_current_snapshot() {
        let mut nav = Navigation::default();
        nav.complete(0, 0, 9);
        assert!(nav.request(nav.turn(Command::Last).unwrap()));
        assert_eq!(nav.turn(Command::Next), None);
        assert!(!nav.request(page_index("3", nav.pages).unwrap()));
        assert_eq!(nav.turn(Command::Previous), Some(1));
        assert!(!nav.request(nav.turn(Command::First).unwrap()));
        assert_eq!(nav.turn(Command::Previous), None);
        assert_eq!(nav.complete(8, 8, 9), Completion::Keep);
        assert_eq!(nav.target, None);
        assert_eq!(nav.shown, 0);
    }

    #[test]
    fn failure_and_page_count_changes_discard_pending_moves() {
        let mut nav = Navigation::default();
        nav.complete(0, 0, 9);
        assert!(nav.request(1));
        assert!(!nav.request(5));
        nav.cancel();
        assert_eq!(nav.turn(Command::Next), Some(1));
        assert!(nav.request(1));
        assert!(!nav.request(8));
        assert_eq!(nav.complete(1, 1, 3), Completion::Display);
        assert_eq!(nav.destination(), 1);
        assert!(nav.request(2));
        assert!(!nav.request(1));
        assert_eq!(nav.complete(2, 0, 1), Completion::Display);
        assert_eq!(nav.destination(), 0);
        assert_eq!(nav.turn(Command::Last), None);
    }

    #[test]
    fn line_jump_uses_strict_positive_coordinates() {
        assert_eq!(line_position(" 012 "), Some((11, 0)));
        assert_eq!(line_position("8:4"), Some((7, 3)));
        assert_eq!(line_position(" 8 ： 4 "), Some((7, 3)));
        for input in [
            "",
            "0",
            "1:",
            ":2",
            "+1",
            "-1",
            "1:0",
            "1:-1",
            "2:2:3",
            "2:4z",
            "2147483648",
            "1:2147483648",
        ] {
            assert_eq!(line_position(input), None, "{input}");
        }
    }

    #[test]
    fn escape_closes_the_active_bar_before_the_panel() {
        use gdk::{keys::constants as key, ModifierType as Mods};
        for jump in [true, false] {
            assert_eq!(
                shortcut(key::Escape, Mods::empty(), jump, Bar::Line),
                Some(Command::HideBar)
            );
            for (mods, command) in [
                (Mods::empty(), Command::NextMatch),
                (Mods::SHIFT_MASK, Command::PreviousMatch),
            ] {
                assert_eq!(shortcut(key::F3, mods, jump, Bar::Find), Some(command));
                assert_eq!(shortcut(key::F3, mods, jump, Bar::Closed), None);
                assert_eq!(shortcut(key::F3, mods, jump, Bar::Line), None);
            }
            assert_eq!(
                shortcut(key::Escape, Mods::empty(), jump, Bar::Find),
                Some(Command::HideBar)
            );
            assert_eq!(
                shortcut(key::Escape, Mods::empty(), jump, Bar::Closed),
                Some(Command::Close)
            );
            assert_eq!(
                shortcut(key::f, Mods::CONTROL_MASK, jump, Bar::Find),
                Some(Command::Find)
            );
        }
    }

    #[test]
    fn page_jump_only_claims_ctrl_j_when_the_entry_is_available() {
        use gdk::{keys::constants as key, ModifierType as Mods};
        for key in [key::j, key::J] {
            assert_eq!(
                shortcut(key, Mods::CONTROL_MASK, true, Bar::Closed),
                Some(Command::Jump)
            );
            assert_eq!(shortcut(key, Mods::CONTROL_MASK, false, Bar::Closed), None);
            assert_eq!(
                shortcut(
                    key,
                    Mods::CONTROL_MASK | Mods::SHIFT_MASK,
                    true,
                    Bar::Closed
                ),
                None
            );
        }
    }

    #[test]
    fn preview_shortcuts_leave_text_selection_and_plain_navigation_alone() {
        use gdk::{keys::constants as key, ModifierType as Mods};
        let alt = Mods::MOD1_MASK;
        let ctrl = Mods::CONTROL_MASK;
        for (key, mods, command) in [
            (key::Page_Up, alt, Command::Previous),
            (key::Page_Down, alt, Command::Next),
            (key::Home, alt, Command::First),
            (key::KP_End, alt, Command::Last),
            (key::o, ctrl, Command::Open),
            (key::f, ctrl, Command::Find),
            (key::l, ctrl, Command::ToggleNumbers),
            (key::g, ctrl, Command::GoToLine),
            (key::R, ctrl, Command::Reload),
            (key::Escape, Mods::empty(), Command::Close),
        ] {
            assert_eq!(shortcut(key, mods, true, Bar::Closed), Some(command));
        }
        for key in [
            key::Page_Up,
            key::Page_Down,
            key::Home,
            key::End,
            key::r,
            key::f,
            key::o,
            key::j,
            key::g,
            key::l,
        ] {
            assert_eq!(shortcut(key, Mods::empty(), true, Bar::Closed), None);
            assert_eq!(shortcut(key, Mods::SHIFT_MASK, true, Bar::Closed), None);
            assert_eq!(shortcut(key, ctrl | alt, true, Bar::Closed), None);
        }
        assert_eq!(shortcut(key::a, ctrl, true, Bar::Closed), None);
        assert_eq!(
            shortcut(key::o, ctrl | Mods::SHIFT_MASK, true, Bar::Closed),
            None
        );
    }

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
        set_wrap(view, true);
        assert_eq!(view.wrap_mode(), gtk::WrapMode::WordChar);
        buffer.set_text("甲🚞e\u{301}\r\n\n尾\n");
        let line = LineJump::new();
        line.show(&buffer);
        assert_eq!(line.input.text(), "4:1");
        for (wrong, hint) in [
            ("1:", "Use 12 or 12:5"),
            ("1:6", "Col 1–5"),
            ("2:2", "Col 1–1"),
            ("4:2", "Col 1–1"),
            ("5", "Line 1–4"),
            ("2147483647:1", "Line 1–4"),
            ("1:2147483647", "Col 1–5"),
        ] {
            line.input.set_text(wrong);
            line.submit(view);
            assert!(line.row.is_visible());
            assert_eq!(line.range.text(), hint);
            assert!(line.input.style_context().has_class("error"));
            assert_eq!(buffer.cursor_position(), 9);
        }
        for (input, offset) in [("1:3", 2), ("1:5", 4), ("2", 6), ("3：2", 8), ("4", 9)] {
            line.input.set_text(input);
            assert!(!line.input.style_context().has_class("error"));
            line.submit(view);
            assert!(!line.row.is_visible());
            assert_eq!(buffer.cursor_position(), offset);
            line.show(&buffer);
        }
        line_numbers::check_selection(&buffer);
        line_numbers::set_visible(view, true);
        assert!(view.border_window_size(gtk::TextWindowType::Left) > 0);
        line_numbers::set_visible(view, false);
        assert_eq!(view.border_window_size(gtk::TextWindowType::Left), 0);
        let image = View::new(Content::Image {
            width: 8,
            height: 4,
            rgba: vec![255; 128],
        });
        let View::Image(pic) = &image else { panic!() };
        pic.set(Scale::Percent(100), 4);
        assert_eq!(pic.area.size_request(), (8, 4));
        pic.set(Scale::Percent(125), 4);
        assert_eq!(pic.area.size_request(), (10, 5));
        pic.set(Scale::Percent(5), 4);
        assert_eq!(pic.area.size_request(), (1, 1));
        pic.set(Scale::Fit, 4);
        assert_eq!(pic.area.size_request(), (-1, -1));

        let scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
        scroll.hadjustment().set_page_size(4.);
        scroll.vadjustment().set_page_size(4.);
        pic.apply(Zoom::Actual, &scroll, None);
        pic.apply(Zoom::Fit, &scroll, None);
        pic.apply(Zoom::In, &scroll, None);
        assert_eq!(pic.scale(), Scale::Percent(67));
        pic.apply(Zoom::Fit, &scroll, None);
        pic.apply(Zoom::Out, &scroll, None);
        assert_eq!(pic.scale(), Scale::Percent(33));
        pic.apply(Zoom::DoubleClick, &scroll, None);
        assert_eq!(pic.scale(), Scale::Fit);
        pic.apply(Zoom::DoubleClick, &scroll, None);
        assert_eq!(pic.scale(), Scale::Percent(100));
        pic.rotate(image_zoom::Turn::Right, &scroll);
        assert_eq!(pic.area.size_request(), (4, 8));
        let next = image_zoom::Snapshot::new(7, 9, vec![0; 7 * 9 * 4]);
        next.restore(pic, None);
        assert_eq!(next.area.size_request(), (9, 7));
        next.rotate(image_zoom::Turn::Left, &scroll);
        assert_eq!(next.area.size_request(), (7, 9));
        next.apply(Zoom::Fit, &scroll, None);
        next.rotate(image_zoom::Turn::Left, &scroll);
        assert_eq!(next.area.size_request(), (-1, -1));
        next.apply(Zoom::Actual, &scroll, None);
        assert_eq!(next.area.size_request(), (9, 7));

        // Width follows the viewport, including after a turn, rather
        // than retaining a fixed percentage from the first image.
        next.apply(Zoom::Width, &scroll, None);
        assert_eq!(next.area.size_request(), (-1, 4));
        assert_eq!(scroll.vscrollbar_policy(), gtk::PolicyType::Always);
        next.rotate(image_zoom::Turn::Right, &scroll);
        assert_eq!(next.area.size_request(), (-1, 6));
        next.apply(Zoom::ToggleFit, &scroll, None);
        assert_eq!(next.scale(), Scale::Fit);
        assert_eq!(scroll.vscrollbar_policy(), gtk::PolicyType::Automatic);
        next.apply(Zoom::ToggleFit, &scroll, None);
        assert_eq!(next.scale(), Scale::Width);
        next.apply(Zoom::In, &scroll, None);
        assert_eq!(next.scale(), Scale::Percent(67));
        assert_eq!(scroll.vscrollbar_policy(), gtk::PolicyType::Automatic);

        let square = image_zoom::Snapshot::new(8, 8, vec![0; 8 * 8 * 4]);
        square.set(Scale::Percent(100), 4);
        square.drag.begin(&square.area, (2., 3.));
        square.rotate(image_zoom::Turn::Right, &scroll);
        assert_eq!(square.area.size_request(), (8, 8));
        assert!(!square.drag.finish(&square.area));
    }

    #[test]
    fn narrow_and_wide_windows_bound_the_native_reader() {
        assert_eq!(sidebar_width(320), 320);
        assert_eq!(sidebar_width(1080), 540);
        assert_eq!(sidebar_width(3200), 860);
    }
}
