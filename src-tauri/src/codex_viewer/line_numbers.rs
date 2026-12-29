//! Logical line numbers for read-only pages. GTK scrolls the left border
//! with the document, without putting any extra characters in the buffer.
use gtk::{cairo, gdk, glib, prelude::*, TextWindowType::Left};

const PAD: i32 = 7;

pub(super) fn set_visible(view: &gtk::TextView, visible: bool) {
    let width = if visible {
        let Some(buffer) = view.buffer() else { return };
        let digits = buffer.line_count().to_string().len();
        let layout = view.create_pango_layout(Some(&"8".repeat(digits)));
        layout.pixel_size().0 + 2 * PAD
    } else {
        0
    };
    view.set_border_window_size(Left, width);
}

pub(super) fn install(view: &gtk::TextView) {
    view.connect_style_updated(|view| {
        if view.border_window_size(Left) > 0 {
            set_visible(view, true);
        }
    });
    // GtkTextView paints its border background in the default draw handler.
    // Connect after it so the theme cannot cover the numbers.
    view.connect_local("draw", true, |args| {
        let view = args[0].get::<gtk::TextView>().expect("draw widget");
        if let Some(window) = TextViewExt::window(&view, Left) {
            let cr = args[1].get::<cairo::Context>().expect("draw context");
            if gtk::cairo_should_draw_window(&cr, &window) {
                draw(&view, &cr, &window);
            }
        }
        Some(false.to_value())
    });
    if let Some(buffer) = view.buffer() {
        let weak = view.downgrade();
        buffer.connect_cursor_position_notify(move |_| {
            if let Some(window) = weak.upgrade().and_then(|v| TextViewExt::window(&v, Left)) {
                window.invalidate_rect(None, false);
            }
        });
    }
    view.connect_button_press_event(|view, event| {
        let Some(window) = TextViewExt::window(view, Left) else {
            return glib::Propagation::Proceed;
        };
        if event.window().as_ref() != Some(&window) || event.button() != 1 {
            return glib::Propagation::Proceed;
        }
        let (_, y) = view.window_to_buffer_coords(Left, 0, event.position().1 as i32);
        let (line, _) = view.line_at_y(y);
        let (top, height) = view.line_yrange(&line);
        if (top..top + height).contains(&y) {
            if let Some(buffer) = view.buffer() {
                view.grab_focus();
                select(
                    &buffer,
                    line.line(),
                    event.state().contains(gdk::ModifierType::SHIFT_MASK),
                );
            }
        }
        glib::Propagation::Stop
    });
}

// Keep the selection bound on the original line when reversing direction.
// Exclude the last separator, including both characters of CRLF.
fn select(buffer: &gtk::TextBuffer, line: i32, extend: bool) {
    let anchor = if extend {
        buffer
            .selection_bound()
            .map(|mark| buffer.iter_at_mark(&mark).line())
            .unwrap_or(line)
    } else {
        line
    };
    let begin = buffer.iter_at_line(line.min(anchor));
    let mut end = buffer.iter_at_line(line.max(anchor));
    if !end.ends_line() {
        end.forward_to_line_end();
    }
    if line < anchor {
        buffer.select_range(&begin, &end);
    } else {
        buffer.select_range(&end, &begin);
    }
}

fn draw(view: &gtk::TextView, cr: &cairo::Context, window: &gdk::Window) {
    let Some(buffer) = view.buffer() else { return };
    let (width, height) = (window.width(), window.height());
    let style = view.style_context();
    let ink = style.color(view.state_flags());
    let layout = view.create_pango_layout(None);
    let dim = gtk::pango::AttrList::new();
    dim.insert(gtk::pango::AttrInt::new_foreground_alpha(46_000));
    let current = buffer.iter_at_offset(buffer.cursor_position()).line();
    let (first, _) = view.line_at_y(view.visible_rect().y());
    let _ = cr.save();
    gtk::cairo_transform_to_window(cr, view, window);
    cr.rectangle(0., 0., width as f64, height as f64);
    cr.clip();
    cr.set_source_rgba(ink.red(), ink.green(), ink.blue(), 0.05);
    let _ = cr.paint();
    cr.set_source_rgba(ink.red(), ink.green(), ink.blue(), 0.15);
    cr.rectangle((width - 1) as f64, 0., 1., height as f64);
    let _ = cr.fill();
    // Use GTK's actual layout, including emoji and wrapped paragraphs.
    // Ask for the first character only, never scan the off-screen prefix.
    for line in first.line()..buffer.line_count() {
        let rect = view.iter_location(&buffer.iter_at_line(line));
        let (_, y) = view.buffer_to_window_coords(Left, 0, rect.y());
        if y >= height {
            break;
        }
        if y + rect.height() <= 0 {
            continue;
        }
        if line == current {
            cr.rectangle(0., y as f64, width as f64, rect.height() as f64);
            let _ = cr.fill();
        }
        layout.set_attributes((line != current).then_some(&dim));
        layout.set_text(&(line + 1).to_string());
        let (w, h) = layout.pixel_size();
        gtk::render_layout(
            &style,
            cr,
            (width - PAD - w) as f64,
            (y + (rect.height() - h) / 2) as f64,
            &layout,
        );
    }
    let _ = cr.restore();
}

#[cfg(test)]
pub(super) fn check_selection(buffer: &gtk::TextBuffer) {
    buffer.set_text("北🚉\r\n\nstation\n尾\n");
    let selected = || {
        buffer
            .selection_bounds()
            .map(|(start, end)| buffer.text(&start, &end, false).unwrap().to_string())
    };
    select(buffer, 2, false);
    assert_eq!(selected().as_deref(), Some("station"));
    select(buffer, 0, true);
    assert_eq!(selected().as_deref(), Some("北🚉\r\n\nstation"));
    select(buffer, 3, true);
    assert_eq!(selected().as_deref(), Some("station\n尾"));
    select(buffer, 0, false);
    assert_eq!(selected().as_deref(), Some("北🚉"));
    select(buffer, 1, false);
    assert!(selected().is_none());
    assert_eq!(buffer.cursor_position(), 4);
    select(buffer, 4, false);
    assert_eq!(buffer.cursor_position(), buffer.char_count());
}
